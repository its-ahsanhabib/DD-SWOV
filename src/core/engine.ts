/**
 * SwoEngine: the host-side pipeline shared by the WebSocket bridge (browser mode) and the Electron
 * engine worker (desktop mode).
 *
 *   TCP / replay bytes ─► recorder ─► TPIU deformatter ─► ITM decoder ─► batch builder ─► emit()
 *                                                           │
 *                                                           ├─► exception profiler ─► Gantt segments
 *                                                           └─► PC sample profiler (ELF symbols)
 *
 * Decoded packets are never emitted one by one: they are accumulated and flushed every 16 ms.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ItmDecoder, describePacket, packetCategory, type ItmPacket } from './itmDecoder';
import { TpiuDeformatter } from './tpiuDeformatter';
import { parseElf, type ParsedElf } from './elfParser';
import { ExceptionProfiler, PcProfiler, type GanttSegment } from './profiler';
import { IsrMarkerDecoder, decodeMarkerWord } from './isrMarkers';
import { exceptionName } from './exceptions';
import { TcpSource, Recorder, ReplaySource, defaultRecordingPath, type SourceState } from './tcpClient';
import {
  DEFAULT_ENGINE_CONFIG,
  type Batch,
  type ConnState,
  type DwtDataEvent,
  type ElfSummary,
  type EngineCommand,
  type EngineConfig,
  type EngineEvent,
  type HealthStats,
  type HexChunk,
  type Marker,
  type PacketNote,
  type ReplayState,
  type StatusEvent,
  type StimSeries,
} from './protocol';

export interface EngineOptions {
  /** Directory for recordings when no explicit path is given. */
  recordingsDir?: string;
  /** Batch flush interval in ms (default 16 = 60 Hz). */
  flushMs?: number;
}

const FLUSH_MS = 16;
const STATS_MS = 500;
const IDLE_BATCH_MS = 250;
const MAX_GANTT_PER_BATCH = 4000;
const MAX_DWT_PER_BATCH = 4000;
const MAX_HEX_BYTES_PER_BATCH = 2048;
const MAX_NOTES_PER_BATCH = 400;
const MAX_STIM_PER_BATCH = 200_000;
/** How far ITM timestamps may lag DWT_CYCCNT before an ISR marker is treated as damaged. */
const MARKER_TOLERANCE_ITM_SEC = 0.02;

export class SwoEngine {
  private config: EngineConfig = { ...DEFAULT_ENGINE_CONFIG };
  private readonly recordingsDir: string;
  private status: StatusEvent = { kind: 'status', state: 'idle', source: null };

  private tcp: TcpSource | null = null;
  private replay: ReplaySource | null = null;
  private recorder: Recorder | null = null;
  private tpiu: TpiuDeformatter | null = null;
  private decoder!: ItmDecoder;

  private elf: ParsedElf | null = null;
  private elfSummary: ElfSummary | null = null;
  private elfWatchPath: string | null = null;

  private readonly excProf: ExceptionProfiler;
  private readonly pcProf = new PcProfiler();
  private readonly isrMarkers = new IsrMarkerDecoder();
  private markerRejectWarned = false;
  private excOverflows = 0;
  private events = [0, 0, 0, 0, 0, 0];
  private eventsDirty = false;

  // batch under construction
  private stim = new Map<number, StimSeries>();
  private stimCount = 0;
  private dwt: DwtDataEvent[] = [];
  private gantt: GanttSegment[] = [];
  private markers: Marker[] = [];
  private hex: HexChunk[] = [];
  private hexBytes = 0;
  private notes: PacketNote[] = [];
  private lastFlush = 0;

  // health
  private health: HealthStats = SwoEngine.emptyHealth();
  private winBytes = 0;
  private winPackets = 0;
  private winInvalid = 0;
  private winValidSource = 0;
  private winStart = Date.now();
  private badWindows = 0;
  private packetsTotalBase = 0;
  private syncLossBase = 0;
  private lastTsHost = 0;
  private chunkHostSec = 0;
  private readonly sessionStart = performance.now();
  private droppedBatches = 0;

  private flushTimer: NodeJS.Timeout;
  private statsTimer: NodeJS.Timeout;

  constructor(
    private readonly emit: (e: EngineEvent) => void,
    opts: EngineOptions = {},
  ) {
    this.recordingsDir = opts.recordingsDir ?? path.resolve('recordings');
    this.excProf = new ExceptionProfiler((seg) => {
      if (this.gantt.length < MAX_GANTT_PER_BATCH) this.gantt.push(seg);
    });
    this.createDecoder();
    this.flushTimer = setInterval(() => this.flush(), opts.flushMs ?? FLUSH_MS);
    this.statsTimer = setInterval(() => this.tickStats(), STATS_MS);
  }

  private static emptyHealth(): HealthStats {
    return {
      bytesTotal: 0,
      packetsTotal: 0,
      kbps: 0,
      pps: 0,
      overflows: 0,
      syncs: 0,
      syncLosses: 0,
      invalid: 0,
      inSync: true,
      baudWarning: false,
      timeSource: 'host',
      linkLoad: 0,
      droppedBatches: 0,
      streamGaps: 0,
      streamLostMs: 0,
      gapDetection: false,
      tsResidualPerLts: null,
    };
  }

  /** Called by transports when they had to drop a batch because a client could not keep up. */
  noteDroppedBatch(): void {
    this.droppedBatches++;
  }

  dispose(): void {
    clearInterval(this.flushTimer);
    clearInterval(this.statsTimer);
    this.tcp?.stop();
    this.replay?.stop();
    void this.recorder?.close();
    if (this.elfWatchPath) fs.unwatchFile(this.elfWatchPath);
  }

  /** Events that fully describe the current state (sent to newly attached UIs). */
  snapshot(): EngineEvent[] {
    const out: EngineEvent[] = [
      { kind: 'config', config: this.config },
      this.status,
      { kind: 'elf', elf: this.elfSummary },
      { kind: 'recording', state: { active: !!this.recorder, path: this.recorder?.path, bytes: this.recorder?.bytes ?? 0 } },
      { kind: 'replay', state: this.replayState() },
    ];
    out.push({ kind: 'profile', profile: this.profileSnapshot() });
    return out;
  }

  handle(cmd: EngineCommand): void {
    try {
      switch (cmd.cmd) {
        case 'hello':
          for (const e of this.snapshot()) this.emit(e);
          return;
        case 'connect':
          this.connect(cmd.host, cmd.port);
          return;
        case 'disconnect':
          this.disconnect();
          return;
        case 'setConfig':
          this.setConfig(cmd.config);
          return;
        case 'startRecording':
          this.startRecording(cmd.path);
          return;
        case 'stopRecording':
          void this.stopRecording();
          return;
        case 'openReplay':
          this.openReplay(cmd.path, cmd.data, cmd.name, cmd.speed);
          return;
        case 'replay':
          this.replayControl(cmd.action, cmd.speed);
          return;
        case 'loadElf':
          this.loadElf(cmd.path, cmd.data, cmd.name, cmd.watch ?? true);
          return;
        case 'unloadElf':
          this.unloadElf();
          return;
        case 'resetStats':
          this.resetStats(cmd.target);
          return;
      }
    } catch (err) {
      this.log('error', err instanceof Error ? err.message : String(err));
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Configuration & sources

  private setConfig(partial: Partial<EngineConfig>): void {
    const prev = this.config;
    this.config = { ...prev, ...partial };
    const c = this.config;
    if (prev.tpiu !== c.tpiu || prev.tpiuStreamId !== c.tpiuStreamId || prev.tpiuAssumeAligned !== c.tpiuAssumeAligned) {
      this.tpiu = c.tpiu ? new TpiuDeformatter({ streamId: c.tpiuStreamId, assumeAligned: c.tpiuAssumeAligned }) : null;
      this.createDecoder();
    }
    if (prev.strictSync !== c.strictSync || prev.ltsBias !== c.ltsBias) this.createDecoder();
    if (prev.isrMarkerPort !== c.isrMarkerPort) {
      // Switching the interrupt timing source: don't mix the two in one set of statistics.
      this.isrMarkers.reset();
      this.excProf.reset();
      this.excOverflows = 0;
      this.isrMarkers.rejected = 0;
      this.isrMarkers.glitches = 0;
      this.markerRejectWarned = false;
    }
    if (prev.swoBaud !== c.swoBaud) this.replay?.setRate(c.swoBaud / 10);
    this.emit({ kind: 'config', config: this.config });
  }

  private createDecoder(): void {
    // Carry totals over from the previous decoder instance.
    if (this.decoder) {
      this.packetsTotalBase += this.decoder.stats.packets;
      this.syncLossBase += this.decoder.stats.syncLosses;
    }
    this.decoder = new ItmDecoder((p) => this.onPacket(p), { strictSync: this.config.strictSync, ltsBias: this.config.ltsBias });
    this.isrMarkers.reset(); // the timestamp count restarts with the decoder
    if (this.config.tpiu && !this.tpiu) {
      this.tpiu = new TpiuDeformatter({ streamId: this.config.tpiuStreamId, assumeAligned: this.config.tpiuAssumeAligned });
    }
  }

  private setStatus(state: ConnState, source: 'tcp' | 'replay' | null, message?: string, attempt?: number): void {
    this.status = { kind: 'status', state, source, message, attempt, target: source === 'tcp' ? this.tcp?.target : this.replay?.name };
    this.emit(this.status);
  }

  private connect(host?: string, port?: number): void {
    this.stopSources();
    if (host !== undefined || port !== undefined) {
      this.config = { ...this.config, host: host ?? this.config.host, port: port ?? this.config.port };
      this.emit({ kind: 'config', config: this.config });
    }
    this.resetStream();
    const tcp = new TcpSource(
      { host: this.config.host, port: this.config.port, autoReconnect: this.config.autoReconnect },
      {
        onData: (chunk) => this.onChunk(chunk, true),
        onStatus: (state: SourceState, message?: string, attempt?: number) => {
          if (this.tcp !== tcp) return;
          if (state === 'connected') this.resetStream();
          this.setStatus(state, state === 'idle' ? null : 'tcp', message, attempt);
        },
      },
    );
    this.tcp = tcp;
    tcp.start();
  }

  private disconnect(): void {
    this.stopSources();
    this.setStatus('idle', null, 'Disconnected');
  }

  private stopSources(): void {
    if (this.tcp) {
      const t = this.tcp;
      this.tcp = null;
      t.stop();
    }
    if (this.replay) {
      this.replay.stop();
      this.replay = null;
      this.emit({ kind: 'replay', state: null });
    }
  }

  /** New stream: re-create parser state so a mid-stream connect starts cleanly. */
  private resetStream(): void {
    this.decoder.flush();
    this.createDecoder();
    this.tpiu?.reset();
    this.excProf.resync();
    this.isrMarkers.reset();
  }

  // ---------------------------------------------------------------------------------------------
  // Data path

  private onChunk(chunk: Uint8Array, live: boolean): void {
    this.chunkHostSec = (performance.now() - this.sessionStart) / 1000;
    this.winBytes += chunk.length;
    this.health.bytesTotal += chunk.length;
    if (live && this.recorder) this.recorder.write(chunk);

    const itm = this.tpiu ? this.tpiu.feed(chunk) : chunk;
    if (itm.length === 0) return;

    if (this.config.rawCapture && this.hexBytes < MAX_HEX_BYTES_PER_BATCH) {
      const take = Math.min(itm.length, MAX_HEX_BYTES_PER_BATCH - this.hexBytes);
      this.hex.push({ o: this.decoder.position, b: Buffer.from(itm.buffer, itm.byteOffset, take).toString('base64') });
      this.hexBytes += take;
    }
    this.decoder.feed(itm);
  }

  private useItmTime(): boolean {
    const ts = this.config.timeSource;
    return ts === 'itm' || (ts === 'auto' && this.decoder.tsSeen);
  }

  private toSec(cycles: number): number {
    if (this.useItmTime()) return (cycles * this.config.tsPrescale) / this.config.cpuClockHz;
    return this.chunkHostSec;
  }

  private onPacket(p: ItmPacket): void {
    this.winPackets++;
    switch (p.type) {
      case 'stim': {
        this.winValidSource++;
        if (p.port === this.config.isrMarkerPort) {
          this.onIsrMarker(p.value, p.size, this.toSec(p.time));
          break;
        }
        if (this.stimCount >= MAX_STIM_PER_BATCH) break;
        let s = this.stim.get(p.port);
        if (!s) {
          s = { p: p.port, s: [], v: [], t: [] };
          this.stim.set(p.port, s);
        }
        s.s.push(p.size);
        s.v.push(p.value);
        s.t.push(this.toSec(p.time));
        this.stimCount++;
        break;
      }
      case 'exc':
        this.winValidSource++;
        // With software markers, they alone drive interrupt timing (hardware trace may be lossy).
        if (this.config.isrMarkerPort < 0) this.excProf.event(p.exc, p.fn, this.toSec(p.time));
        break;
      case 'pc':
        this.winValidSource++;
        if (p.sleep) this.pcProf.addSleep();
        else this.pcProf.add(p.pc);
        break;
      case 'dataVal':
      case 'dataPc':
      case 'dataAddr': {
        this.winValidSource++;
        if (this.dwt.length >= MAX_DWT_PER_BATCH) break;
        const t = this.toSec(p.time);
        if (p.type === 'dataVal') {
          this.dwt.push({ c: p.comp, k: 'val', w: p.write, s: p.size, v: p.value, t });
        } else if (p.type === 'dataPc') {
          this.dwt.push({ c: p.comp, k: 'pc', v: p.pc, t, sym: this.elf?.symbols.describe(p.pc) });
        } else {
          this.dwt.push({ c: p.comp, k: 'addr', v: p.addr, t });
        }
        break;
      }
      case 'event':
        this.winValidSource++;
        for (let i = 0; i < 6; i++) if (p.flags & (1 << i)) this.events[i]++;
        this.eventsDirty = true;
        break;
      case 'overflow':
        this.health.overflows++;
        this.excOverflows++;
        this.excProf.dirty = true;
        // An overflow loses hardware packets only; software markers wait for room, so keep their pairing.
        if (this.config.isrMarkerPort < 0) this.excProf.resync();
        this.addMarker('overflow', this.toSec(this.decoder.time));
        break;
      case 'sync':
        this.health.syncs++;
        break;
      case 'invalid': {
        const wasInSync = this.health.inSync;
        this.winInvalid += p.n;
        if (wasInSync) this.addMarker('syncLoss', this.toSec(this.decoder.time));
        this.health.inSync = false;
        break;
      }
      case 'lts':
        this.lastTsHost = Date.now();
        break;
      default:
        break;
    }
    if (this.config.rawCapture && this.notes.length < MAX_NOTES_PER_BATCH) {
      const vec = this.elfSummary?.vectors;
      let d = describePacket(p, (n) => exceptionName(n, vec));
      if (p.type === 'stim' && p.port === this.config.isrMarkerPort) {
        const m = decodeMarkerWord(p.value);
        d += m && p.size === 4 ? ` → ISR marker ${exceptionName(m.exc, vec)} ${m.exit ? 'EXIT' : 'ENTER'} cyc[23:0]=${m.cycles}` : ' → not a valid ISR marker';
      }
      if (p.type === 'pc' && !p.sleep && this.elf) {
        const sym = this.elf.symbols.describe(p.pc);
        if (sym) d += ` ${sym}`;
      }
      this.notes.push({ o: p.o, n: p.n, d, c: packetCategory(p) });
    }
  }

  private onIsrMarker(word: number, size: number, coarse: number): void {
    // ITM timestamps track DWT_CYCCNT to within a few ms; host arrival time is much looser.
    const itm = this.useItmTime();
    const tol = itm ? MARKER_TOLERANCE_ITM_SEC : Infinity;
    const m = this.isrMarkers.decode(word, size, coarse, this.config.cpuClockHz, tol, itm ? this.decoder.stats.timestamps : undefined);
    if (m) {
      if (this.isrMarkers.lastGapSec > 0) this.onStreamGap(this.isrMarkers.lastGapSec, coarse);
      this.excProf.event(m.exc, m.exit ? 2 : 1, m.time);
      return;
    }
    if (this.isrMarkers.lastReject === 'inconsistent') {
      // A damaged or missing marker breaks enter/exit pairing: start nesting afresh.
      this.excProf.resync();
      this.excProf.dirty = true;
      return;
    }
    if (!this.markerRejectWarned) {
      this.markerRejectWarned = true;
      this.log(
        'warn',
        `Stimulus port ${this.config.isrMarkerPort} carries data that is not an ISR marker. Is something else writing to that port? (Settings › ISR markers)`,
      );
    }
  }

  /** Bytes were lost between the target and the viewer (probe / USB / debug server). */
  private onStreamGap(lostSec: number, t: number): void {
    this.health.streamGaps++;
    this.health.streamLostMs += lostSec * 1000;
    this.excProf.resync(); // packets in the gap are gone: enter/exit pairing restarts
    this.excProf.dirty = true;
    this.addMarker('gap', t);
  }

  private addMarker(k: Marker['k'], t: number): void {
    const last = this.markers[this.markers.length - 1];
    if (last && last.k === k) {
      last.count++;
      return;
    }
    this.markers.push({ k, t, h: Date.now(), count: 1 });
  }

  private flush(): void {
    // Release packets waiting for a timestamp when the target stopped sending timestamps.
    if (this.decoder.pendingCount > 0 && Date.now() - this.lastTsHost > 100) this.decoder.flush();

    const now = Date.now();
    const hasData =
      this.stim.size > 0 || this.dwt.length > 0 || this.gantt.length > 0 || this.markers.length > 0 || this.hex.length > 0;
    if (!hasData && now - this.lastFlush < IDLE_BATCH_MS) return;
    this.lastFlush = now;

    this.health.packetsTotal = this.packetsTotalBase + this.decoder.stats.packets;
    this.health.timeSource = this.useItmTime() ? 'itm' : 'host';
    this.health.tpiuAligned = this.tpiu ? this.tpiu.isAligned : undefined;
    this.health.droppedBatches = this.droppedBatches;

    const batch: Batch = {
      h: now,
      stim: [...this.stim.values()],
      dwt: this.dwt,
      gantt: this.gantt,
      markers: this.markers,
      health: { ...this.health },
    };
    if (this.config.rawCapture) {
      batch.hex = this.hex;
      batch.notes = this.notes;
    }
    this.stim = new Map();
    this.stimCount = 0;
    this.dwt = [];
    this.gantt = [];
    this.markers = [];
    this.hex = [];
    this.hexBytes = 0;
    this.notes = [];
    this.emit({ kind: 'batch', batch });
  }

  private tickStats(): void {
    const now = Date.now();
    const dt = Math.max(0.001, (now - this.winStart) / 1000);
    const h = this.health;
    h.kbps = this.winBytes / 1024 / dt;
    h.pps = this.winPackets / dt;
    h.invalid += this.winInvalid;
    h.inSync = this.decoder.inSync;
    h.linkLoad = this.config.swoBaud > 0 ? this.winBytes / dt / (this.config.swoBaud / 10) : 0;
    // Sync losses accumulate across decoder re-creations.
    h.syncLosses = this.syncLossBase + this.decoder.stats.syncLosses;
    h.gapDetection = this.config.isrMarkerPort >= 0 && this.useItmTime();
    h.tsResidualPerLts = h.gapDetection ? this.isrMarkers.residualPerLts(this.config.cpuClockHz) : null;

    // Baud-rate mismatch heuristic: sustained invalid headers / noise without valid source packets.
    const noisy =
      this.winBytes >= 64 &&
      (this.winInvalid / this.winBytes > 0.15 || (this.winValidSource === 0 && this.winBytes > 256 && this.winInvalid > 8));
    this.badWindows = noisy ? this.badWindows + 1 : 0;
    h.baudWarning = this.badWindows >= 3;
    h.baudWarningReason = h.baudWarning
      ? `${((100 * this.winInvalid) / Math.max(1, this.winBytes)).toFixed(0)}% invalid bytes, ${this.winValidSource} valid source packets in the last ${dt.toFixed(1)} s — check SWO baud / prescaler, TPIU formatter setting and CPU clock`
      : undefined;

    this.winBytes = 0;
    this.winPackets = 0;
    this.winInvalid = 0;
    this.winValidSource = 0;
    this.winStart = now;

    if (this.excProf.dirty || this.pcProf.dirty || this.eventsDirty) {
      this.excProf.dirty = false;
      this.pcProf.dirty = false;
      this.eventsDirty = false;
      this.emit({ kind: 'profile', profile: this.profileSnapshot() });
    }
    if (this.recorder) {
      this.emit({ kind: 'recording', state: { active: true, path: this.recorder.path, bytes: this.recorder.bytes } });
    }
  }

  private profileSnapshot() {
    return {
      exc: this.excProf.summary(),
      excElapsed: this.excProf.elapsed,
      activeStack: this.excProf.activeStack,
      pc: this.pcProf.summary(this.elf?.symbols ?? null),
      events: [...this.events],
      excSource: this.config.isrMarkerPort >= 0 ? ('markers' as const) : ('hardware' as const),
      excOverflows: this.excOverflows,
      markerRejected: this.isrMarkers.rejected,
      markerGlitches: this.isrMarkers.glitches,
    };
  }

  private resetStats(target: 'exc' | 'pc' | 'health' | 'all'): void {
    if (target === 'exc' || target === 'all') {
      this.excProf.reset();
      this.excOverflows = 0;
      this.isrMarkers.rejected = 0;
      this.isrMarkers.glitches = 0;
    }
    if (target === 'pc' || target === 'all') {
      this.pcProf.reset();
      this.events = [0, 0, 0, 0, 0, 0];
      this.eventsDirty = true;
    }
    if (target === 'health' || target === 'all') {
      this.health = SwoEngine.emptyHealth();
      this.syncLossBase = -this.decoder.stats.syncLosses;
      this.packetsTotalBase = -this.decoder.stats.packets;
      this.droppedBatches = 0;
    }
    this.emit({ kind: 'profile', profile: this.profileSnapshot() });
  }

  // ---------------------------------------------------------------------------------------------
  // Recording / replay

  private startRecording(filePath?: string): void {
    if (this.recorder) return;
    const p = filePath && filePath.trim() ? filePath : defaultRecordingPath(this.recordingsDir);
    this.recorder = new Recorder(p);
    this.log('info', `Recording raw SWO bytes to ${this.recorder.path}`);
    this.emit({ kind: 'recording', state: { active: true, path: this.recorder.path, bytes: 0 } });
  }

  private async stopRecording(): Promise<void> {
    const r = this.recorder;
    if (!r) return;
    this.recorder = null;
    await r.close();
    this.log('info', `Recording saved: ${r.path} (${r.bytes} bytes)`);
    this.emit({ kind: 'recording', state: { active: false, path: r.path, bytes: r.bytes } });
  }

  private openReplay(filePath?: string, data?: string, name?: string, speed = 1): void {
    let bytes: Uint8Array;
    let label: string;
    if (data) {
      bytes = new Uint8Array(Buffer.from(data, 'base64'));
      label = name ?? 'upload.swo';
    } else if (filePath) {
      bytes = new Uint8Array(fs.readFileSync(filePath));
      label = path.basename(filePath);
    } else {
      throw new Error('openReplay: no file path or data');
    }
    this.stopSources();
    this.resetStream();
    const rs = new ReplaySource(label, bytes, speed, this.config.swoBaud / 10, {
      onData: (chunk) => this.onChunk(chunk, false),
      onProgress: (position, size, playing, done) => {
        if (this.replay !== rs) return;
        this.emit({ kind: 'replay', state: { name: label, size, position, playing, speed: rs.speed, done } });
        if (done) this.setStatus('idle', 'replay', `Replay of ${label} finished`);
      },
    });
    this.replay = rs;
    this.setStatus('replaying', 'replay', `Replaying ${label} (${bytes.length} bytes)`);
    rs.play();
  }

  private replayControl(action: 'play' | 'pause' | 'stop' | 'restart', speed?: number): void {
    const rs = this.replay;
    if (!rs) return;
    if (speed !== undefined) rs.speed = speed;
    switch (action) {
      case 'play':
        if (rs.position >= rs.size) this.resetStream();
        rs.play();
        this.setStatus('replaying', 'replay', `Replaying ${rs.name}`);
        break;
      case 'pause':
        rs.pause();
        this.setStatus('idle', 'replay', `Replay paused`);
        break;
      case 'restart':
        this.resetStream();
        rs.restart();
        this.setStatus('replaying', 'replay', `Replaying ${rs.name}`);
        break;
      case 'stop':
        this.stopSources();
        this.setStatus('idle', null, 'Replay stopped');
        break;
    }
  }

  private replayState(): ReplayState | null {
    const rs = this.replay;
    if (!rs) return null;
    return { name: rs.name, size: rs.size, position: rs.position, playing: rs.playing, speed: rs.speed, done: rs.position >= rs.size };
  }

  // ---------------------------------------------------------------------------------------------
  // ELF symbols

  private loadElf(filePath?: string, data?: string, name?: string, watch = true): void {
    let bytes: Uint8Array;
    let label: string;
    if (data) {
      bytes = new Uint8Array(Buffer.from(data, 'base64'));
      label = name ?? 'firmware.elf';
    } else if (filePath) {
      bytes = new Uint8Array(fs.readFileSync(filePath));
      label = path.basename(filePath);
    } else {
      throw new Error('loadElf: no file path or data');
    }
    try {
      this.elf = parseElf(bytes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ kind: 'elf', elf: this.elfSummary, error: `${label}: ${msg}` });
      return;
    }
    if (this.elfWatchPath) {
      fs.unwatchFile(this.elfWatchPath);
      this.elfWatchPath = null;
    }
    const watching = !!filePath && watch;
    if (watching && filePath) {
      const p = path.resolve(filePath);
      this.elfWatchPath = p;
      let debounce: NodeJS.Timeout | null = null;
      // watchFile (stat polling) survives linkers that replace the file instead of rewriting it.
      fs.watchFile(p, { interval: 1000 }, (curr, prev) => {
        if (curr.mtimeMs === prev.mtimeMs || curr.size === 0) return;
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          try {
            this.loadElf(p, undefined, undefined, true);
            this.log('info', `ELF reloaded after rebuild: ${path.basename(p)}`);
          } catch (e) {
            this.log('warn', `ELF reload failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }, 400);
      });
    }
    const vectors: Record<number, string> = {};
    for (const [k, v] of this.elf.vectors) vectors[k] = v;
    this.elfSummary = {
      name: label,
      path: filePath ? path.resolve(filePath) : undefined,
      watching,
      functions: this.elf.symbols.functions.length,
      objects: this.elf.symbols.objects.length,
      loadedAt: Date.now(),
      vectors,
    };
    this.pcProf.dirty = true;
    this.emit({ kind: 'elf', elf: this.elfSummary });
  }

  private unloadElf(): void {
    if (this.elfWatchPath) fs.unwatchFile(this.elfWatchPath);
    this.elfWatchPath = null;
    this.elf = null;
    this.elfSummary = null;
    this.pcProf.dirty = true;
    this.emit({ kind: 'elf', elf: null });
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.emit({ kind: 'log', level, message });
  }
}
