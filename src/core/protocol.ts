/**
 * Messages exchanged between the engine (Node main process / worker / WS bridge) and the UI.
 * The same shapes travel over Electron IPC and WebSocket (JSON), so keep them plain data.
 */
import type { ExcStatRow, GanttSegment, PcSummary } from './profiler';

export type TimeSource = 'auto' | 'itm' | 'host';

export interface EngineConfig {
  host: string;
  port: number;
  autoReconnect: boolean;
  /** Strip TPIU 16-byte formatter frames before ITM decoding. */
  tpiu: boolean;
  tpiuStreamId: number;
  tpiuAssumeAligned: boolean;
  /** Drop data after an invalid header until a sync packet (see ItmDecoderOptions.strictSync). */
  strictSync: boolean;
  /** Target core clock (Hz): converts ITM timestamp cycles to seconds. */
  cpuClockHz: number;
  /** SWO pin baud rate: used for replay pacing and saturation estimates. */
  swoBaud: number;
  /** ITM local timestamps prescaler (ITM_TCR.TSPrescale: 1, 4, 16 or 64). */
  tsPrescale: number;
  timeSource: TimeSource;
  /** Send raw bytes + packet annotations for the hex inspector. */
  rawCapture: boolean;
  /**
   * Stimulus port carrying software ISR markers (firmware/swo_trace.h), or -1 for none. When set,
   * interrupt timing comes from these lossless markers and hardware exception packets are ignored.
   */
  isrMarkerPort: number;
  /** Ticks added per ITM local timestamp packet (1 on Cortex-M7, measured; see ItmDecoderOptions.ltsBias). */
  ltsBias: number;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  host: '127.0.0.1',
  port: 3443,
  autoReconnect: true,
  tpiu: false,
  tpiuStreamId: 1,
  tpiuAssumeAligned: false,
  strictSync: false,
  cpuClockHz: 72_000_000,
  swoBaud: 2_000_000,
  tsPrescale: 1,
  timeSource: 'auto',
  rawCapture: false,
  isrMarkerPort: -1,
  ltsBias: 1,
};

export type ConnState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'replaying' | 'error';

/** Speed multiplier for replay; 0 = as fast as possible ("Instant"). */
export type ReplaySpeed = number;

export type EngineCommand =
  | { cmd: 'hello' }
  | { cmd: 'connect'; host?: string; port?: number }
  | { cmd: 'disconnect' }
  | { cmd: 'setConfig'; config: Partial<EngineConfig> }
  | { cmd: 'startRecording'; path?: string }
  | { cmd: 'stopRecording' }
  | { cmd: 'openReplay'; path?: string; data?: string; name?: string; speed?: ReplaySpeed }
  | { cmd: 'replay'; action: 'play' | 'pause' | 'stop' | 'restart'; speed?: ReplaySpeed }
  | { cmd: 'loadElf'; path?: string; data?: string; name?: string; watch?: boolean }
  | { cmd: 'unloadElf' }
  | { cmd: 'resetStats'; target: 'exc' | 'pc' | 'health' | 'all' };

/** Values of one ITM stimulus port within a batch (parallel arrays). */
export interface StimSeries {
  p: number;
  /** payload sizes (1, 2, 4) */
  s: number[];
  /** raw unsigned payload values, little-endian assembled */
  v: number[];
  /** timestamps, seconds */
  t: number[];
}

export interface DwtDataEvent {
  /** comparator 0-3 */
  c: number;
  k: 'val' | 'pc' | 'addr';
  w?: boolean;
  s?: number;
  v: number;
  t: number;
  /** resolved symbol (function for PC, variable for value/address when known) */
  sym?: string;
}

export interface Marker {
  k: 'overflow' | 'syncLoss' | 'sync' | 'gap';
  t: number;
  /** host epoch ms */
  h: number;
  count: number;
}

export interface HexChunk {
  /** offset of the first byte in the decoder's input stream */
  o: number;
  /** base64 bytes */
  b: string;
}

export interface PacketNote {
  o: number;
  n: number;
  d: string;
  c: string;
}

export interface HealthStats {
  bytesTotal: number;
  packetsTotal: number;
  kbps: number;
  pps: number;
  overflows: number;
  syncs: number;
  syncLosses: number;
  invalid: number;
  inSync: boolean;
  baudWarning: boolean;
  baudWarningReason?: string;
  timeSource: 'itm' | 'host';
  tpiuAligned?: boolean;
  /** SWO link utilisation estimate (bytes/s vs. baud/10), 0..1+ */
  linkLoad: number;
  droppedBatches: number;
  /**
   * Gaps in the byte stream between target and viewer (probe / USB / debug server), found by
   * comparing ISR marker cycle counts with ITM time. Only measured while gapDetection is true.
   */
  streamGaps: number;
  streamLostMs: number;
  gapDetection: boolean;
  /** Remaining ITM timestamp drift vs DWT_CYCCNT in cycles per timestamp packet (~0 when ltsBias is right). */
  tsResidualPerLts: number | null;
}

export interface Batch {
  /** host epoch ms at flush */
  h: number;
  stim: StimSeries[];
  dwt: DwtDataEvent[];
  gantt: GanttSegment[];
  markers: Marker[];
  hex?: HexChunk[];
  notes?: PacketNote[];
  health: HealthStats;
}

export interface ProfileSnapshot {
  exc: ExcStatRow[];
  excElapsed: number;
  activeStack: number[];
  pc: PcSummary;
  /** DWT event-counter overflow packet counts: CPI, EXC, SLEEP, LSU, FOLD, CYC */
  events: number[];
  /** Where interrupt timing comes from: lossless software markers, or hardware exception trace. */
  excSource: 'markers' | 'hardware';
  /** ITM overflows since the interrupt statistics were reset (hardware trace: events may be missing). */
  excOverflows: number;
  /** Words on the ISR marker port that were not valid markers. */
  markerRejected: number;
  /** ISR markers dropped as damaged: out of order, or contradicting the ITM timestamps (stream corruption or bytes lost upstream). */
  markerGlitches: number;
}

export interface ElfSummary {
  name: string;
  path?: string;
  watching: boolean;
  functions: number;
  objects: number;
  loadedAt: number;
  vectors: Record<number, string>;
}

export interface RecordingState {
  active: boolean;
  path?: string;
  bytes: number;
}

export interface ReplayState {
  name: string;
  size: number;
  position: number;
  playing: boolean;
  speed: ReplaySpeed;
  done: boolean;
}

export interface StatusEvent {
  kind: 'status';
  state: ConnState;
  source: 'tcp' | 'replay' | null;
  target?: string;
  message?: string;
  attempt?: number;
}

export type EngineEvent =
  | StatusEvent
  | { kind: 'config'; config: EngineConfig }
  | { kind: 'batch'; batch: Batch }
  | { kind: 'profile'; profile: ProfileSnapshot }
  | { kind: 'elf'; elf: ElfSummary | null; error?: string }
  | { kind: 'recording'; state: RecordingState }
  | { kind: 'replay'; state: ReplayState | null }
  | { kind: 'log'; level: 'info' | 'warn' | 'error'; message: string };

export type { ExcStatRow, GanttSegment, PcSummary, HotspotRow } from './profiler';
