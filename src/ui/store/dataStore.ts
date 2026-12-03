/**
 * High-rate stream data, kept outside React/Zustand in bounded ring buffers. Components poll the
 * version counters once per animation frame (see useFrameTick) and redraw only when data changed.
 */
import type { Batch, DwtDataEvent, GanttSegment, PacketNote } from '../../core/protocol';
import { RingBuffer, SeriesBuffer } from './ringBuffer';
import { useApp, type ChannelConfig, type PortConfig } from './appStore';
import { convertRaw } from '../lib/convert';

export interface ConsoleLine {
  seq: number;
  port: number;
  /** raw text including ANSI escape sequences */
  text: string;
  /** text with ANSI sequences stripped (search / export) */
  plain: string;
  /** ITM timestamp of the first character, seconds */
  t: number;
  /** host arrival time, epoch ms */
  h: number;
  /** 0 = text, 1 = marker (overflow / sync loss) */
  kind: 0 | 1;
}

export interface HexRow {
  o: number;
  bytes: Uint8Array;
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const PARTIAL_FLUSH_MS = 300;
/** At most one overflow / sync-loss console line per kind in this window. */
const MARKER_WINDOW_MS = 1000;
const MAX_LINE = 4096;

class PortTextAssembler {
  readonly decoder = new TextDecoder('utf-8');
  partial = '';
  startT = 0;
  startH = 0;
}

export interface ChannelData {
  buf: SeriesBuffer;
  /** most recent value */
  last: number;
  count: number;
}

class DataStore {
  console: RingBuffer<ConsoleLine>;
  consoleVersion = 0;
  /** Ports that have produced data (for console tabs). */
  activePorts = new Set<number>();
  private assemblers = new Map<number, PortTextAssembler>();
  private lineSeq = 0;
  /** Overflow / sync-loss markers collected into one console line per MARKER_WINDOW_MS. */
  private pendingMarkers: Partial<Record<'overflow' | 'syncLoss' | 'gap', { t: number; h: number; count: number }>> = {};

  channels = new Map<string, ChannelData>();
  plotVersion = 0;

  gantt = new RingBuffer<GanttSegment>(100_000);
  ganttVersion = 0;
  /** Latest timestamp seen in any stream (seconds), used as "now" for time windows. */
  latestT = 0;

  dwtLog = new RingBuffer<DwtDataEvent>(5_000);
  dwtVersion = 0;

  hexRows = new RingBuffer<HexRow>(16_384);
  notes = new RingBuffer<PacketNote>(32_768);
  hexVersion = 0;
  hexPaused = false;

  constructor() {
    this.console = new RingBuffer<ConsoleLine>(useApp.getState().consoleCapacity);
  }

  setConsoleCapacity(cap: number): void {
    if (cap !== this.console.capacity) {
      this.console.resize(cap);
      this.consoleVersion++;
    }
  }

  clearConsole(): void {
    this.pendingMarkers = {};
    this.console.clear();
    this.assemblers.clear();
    this.activePorts.clear();
    this.consoleVersion++;
  }

  clearPlots(): void {
    for (const c of this.channels.values()) {
      c.buf.clear();
      c.count = 0;
    }
    this.plotVersion++;
  }

  clearGantt(): void {
    this.gantt.clear();
    this.ganttVersion++;
  }

  clearHex(): void {
    this.hexRows.clear();
    this.notes.clear();
    this.hexVersion++;
  }

  channel(id: string): ChannelData {
    let c = this.channels.get(id);
    const cap = useApp.getState().plotCapacity;
    if (!c || c.buf.cap !== cap) {
      c = { buf: new SeriesBuffer(cap), last: NaN, count: 0 };
      this.channels.set(id, c);
    }
    return c;
  }

  // ---------------------------------------------------------------------------------------------

  ingest(b: Batch): void {
    const s = useApp.getState();
    const ports = s.ports;
    const routes = routeTable(s.channels);

    for (const series of b.stim) {
      const port = series.p;
      const cfg: PortConfig | undefined = ports[port];
      const mode = cfg ? cfg.mode : 'text';
      const chans = routes.itm.get(port);
      if (chans) this.pushChannelValues(chans, series.v, series.s, series.t);
      if (mode === 'text' && !chans) this.pushText(port, series.v, series.s, series.t, b.h);
      if (series.t.length) this.latestT = Math.max(this.latestT, series.t[series.t.length - 1]);
    }

    if (b.dwt.length) {
      for (const e of b.dwt) {
        this.dwtLog.push(e);
        if (e.k === 'val') {
          const chans = routes.dwt.get(e.c);
          if (chans) for (const ch of chans) this.pushChannelValue(ch, e.v, e.s ?? 4, e.t);
        }
      }
      this.dwtVersion++;
    }

    if (b.gantt.length) {
      for (const g of b.gantt) {
        this.gantt.push(g);
        if (g.b > this.latestT) this.latestT = g.b;
      }
      this.ganttVersion++;
    }

    for (const m of b.markers) {
      if (m.k === 'sync') continue;
      const p = this.pendingMarkers[m.k];
      if (p) p.count += m.count;
      else this.pendingMarkers[m.k] = { t: m.t, h: m.h, count: m.count };
    }
    this.flushMarkers(b.h, false);

    if (b.hex && !this.hexPaused) {
      for (const chunk of b.hex) {
        const bytes = base64ToBytes(chunk.b);
        for (let i = 0; i < bytes.length; i += 16) this.hexRows.push({ o: chunk.o + i, bytes: bytes.subarray(i, i + 16) });
      }
      if (b.notes) for (const n of b.notes) this.notes.push(n);
      this.hexVersion++;
    }

    this.flushStalePartials(b.h);
  }

  private pushChannelValues(chans: ChannelConfig[], v: number[], sizes: number[], t: number[]): void {
    for (const ch of chans) {
      for (let i = 0; i < v.length; i++) this.pushChannelValue(ch, v[i], sizes[i], t[i]);
    }
  }

  private pushChannelValue(ch: ChannelConfig, raw: number, size: number, t: number): void {
    const data = this.channel(ch.id);
    const y = convertRaw(raw, size, ch.type, ch.endian) * ch.scale + ch.offset;
    const lastX = data.buf.lastX();
    // Time went backwards by more than 0.5 s: new session (reconnect / replay restart).
    if (lastX === lastX && t < lastX - 0.5) data.buf.clear();
    data.buf.push(t < lastX ? lastX : t, y);
    data.last = y;
    data.count++;
    this.plotVersion++;
  }

  private assembler(port: number): PortTextAssembler {
    let a = this.assemblers.get(port);
    if (!a) {
      a = new PortTextAssembler();
      this.assemblers.set(port, a);
    }
    return a;
  }

  private pushText(port: number, values: number[], sizes: number[], times: number[], host: number): void {
    this.activePorts.add(port);
    const a = this.assembler(port);
    const bytes = new Uint8Array(values.length * 4);
    let n = 0;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      const sz = sizes[i];
      for (let k = 0; k < sz; k++) {
        const byte = (v >>> (8 * k)) & 0xff;
        if (byte !== 0) bytes[n++] = byte; // NUL padding from 2/4-byte writes is dropped
      }
    }
    if (!a.partial) {
      a.startT = times[0] ?? 0;
      a.startH = host;
    }
    let text = a.partial + a.decoder.decode(bytes.subarray(0, n), { stream: true });
    // Normalize line endings: CRLF and lone CR become LF (a trailing CR may be the first half of CRLF).
    text = text.replace(/\r\n/g, '\n');
    const trailingCr = text.endsWith('\r');
    if (trailingCr) text = text.slice(0, -1);
    text = text.replace(/\r/g, '\n');

    let start = 0;
    let idx: number;
    let lineT = a.startT;
    let lineH = a.startH;
    while ((idx = text.indexOf('\n', start)) >= 0) {
      this.addLine(port, text.slice(start, idx), lineT, lineH);
      start = idx + 1;
      lineT = times[times.length - 1] ?? lineT;
      lineH = host;
    }
    let rest = text.slice(start);
    while (rest.length > MAX_LINE) {
      this.addLine(port, rest.slice(0, MAX_LINE), lineT, lineH);
      rest = rest.slice(MAX_LINE);
    }
    a.partial = rest + (trailingCr ? '\r' : '');
    if (start > 0) {
      a.startT = lineT;
      a.startH = lineH;
    }
  }

  private addLine(port: number, text: string, t: number, h: number): void {
    const plain = text.indexOf('\x1b') >= 0 ? text.replace(ANSI_RE, '') : text;
    this.console.push({ seq: this.lineSeq++, port, text, plain, t, h, kind: 0 });
    this.consoleVersion++;
  }

  /** Write collected markers as one summary line each, once their window has passed (or always, with force). */
  flushMarkers(now: number, force: boolean): void {
    for (const k of ['overflow', 'syncLoss', 'gap'] as const) {
      const p = this.pendingMarkers[k];
      if (!p || (!force && now - p.h < MARKER_WINDOW_MS)) continue;
      delete this.pendingMarkers[k];
      const span = Math.max(now - p.h, 0) / 1000;
      const per = p.count > 1 ? (span >= 0.05 ? ` ×${p.count} in ${span.toFixed(1)} s` : ` ×${p.count}`) : '';
      const text =
        k === 'overflow'
          ? `⚠ ITM overflow${per} — SWO bandwidth saturated, data was lost`
          : k === 'gap'
            ? `⚠ Stream gap${per} — bytes lost between the target and the viewer (probe / USB / debug server)`
            : `⚠ Sync lost${per} — invalid packet headers (noise or baud mismatch?)`;
      this.console.push({ seq: this.lineSeq++, port: -1, text, plain: text, t: p.t, h: p.h, kind: 1 });
      this.consoleVersion++;
    }
  }

  private flushStalePartials(now: number): void {
    for (const [port, a] of this.assemblers) {
      if (a.partial && a.partial !== '\r' && now - a.startH > PARTIAL_FLUSH_MS) {
        this.addLine(port, a.partial.replace(/\r$/, ''), a.startT, a.startH);
        a.partial = '';
      }
    }
  }
}

interface Routes {
  itm: Map<number, ChannelConfig[]>;
  dwt: Map<number, ChannelConfig[]>;
}

let routeCacheKey: ChannelConfig[] | null = null;
let routeCache: Routes = { itm: new Map(), dwt: new Map() };

/** port / comparator -> enabled channels (memoised on the channels array identity). */
function routeTable(channels: ChannelConfig[]): Routes {
  if (channels === routeCacheKey) return routeCache;
  const r: Routes = { itm: new Map(), dwt: new Map() };
  for (const ch of channels) {
    if (!ch.enabled) continue;
    const map = ch.source.kind === 'itm' ? r.itm : r.dwt;
    const key = ch.source.kind === 'itm' ? ch.source.port : ch.source.comp;
    const list = map.get(key);
    if (list) list.push(ch);
    else map.set(key, [ch]);
  }
  routeCacheKey = channels;
  routeCache = r;
  return r;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const data = new DataStore();
