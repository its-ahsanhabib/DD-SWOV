/**
 * UI state (Zustand). Only low-frequency state lives here: settings (persisted to localStorage),
 * connection status and periodically refreshed summaries. High-rate stream data lives in
 * dataStore.ts (mutable ring buffers) so 60 Hz batches never trigger React re-render storms.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  ElfSummary,
  EngineConfig,
  HealthStats,
  ProfileSnapshot,
  RecordingState,
  ReplayState,
  StatusEvent,
  TimeSource,
} from '../../core/protocol';

export type PortMode = 'text' | 'data' | 'off';
export type DataType = 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float32';
export type Endian = 'le' | 'be';
export type ConsoleTs = 'none' | 'host' | 'itm' | 'delta';
export type Tab = 'console' | 'plot' | 'profiler' | 'hex' | 'settings';

export interface PortConfig {
  label: string;
  color: string;
  mode: PortMode;
}

export type ChannelSource = { kind: 'itm'; port: number } | { kind: 'dwt'; comp: number };

export interface ChannelConfig {
  id: string;
  name: string;
  source: ChannelSource;
  type: DataType;
  endian: Endian;
  /** y = scale * raw + offset */
  scale: number;
  offset: number;
  unit: string;
  color: string;
  enabled: boolean;
}

export interface ConnectionProfile {
  name: string;
  host: string;
  port: number;
  cpuClockHz: number;
  swoBaud: number;
  tpiu: boolean;
  tpiuStreamId: number;
  tsPrescale: number;
  ports: PortConfig[];
  channels: ChannelConfig[];
  elfPath: string;
  isrMarkerPort?: number;
}

export interface LogEntry {
  id: number;
  level: 'info' | 'warn' | 'error';
  message: string;
  time: number;
}

export const PALETTE = ['#60a5fa', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#f87171', '#22d3ee', '#a3e635', '#fb923c', '#e879f9'];

export function defaultPorts(): PortConfig[] {
  return Array.from({ length: 32 }, (_, i) => ({
    label: i === 0 ? 'printf' : `Port ${i}`,
    color: i === 0 ? '#cbd5e1' : PALETTE[i % PALETTE.length],
    mode: (i >= 1 && i <= 4 ? 'data' : 'text') as PortMode,
  }));
}

export function defaultChannels(): ChannelConfig[] {
  return [
    { id: 'ch-1', name: 'sine', source: { kind: 'itm', port: 1 }, type: 'float32', endian: 'le', scale: 1, offset: 0, unit: '', color: PALETTE[0], enabled: true },
    { id: 'ch-2', name: 'cosine', source: { kind: 'itm', port: 2 }, type: 'float32', endian: 'le', scale: 1, offset: 0, unit: '', color: PALETTE[1], enabled: true },
    { id: 'ch-3', name: 'sawtooth', source: { kind: 'itm', port: 3 }, type: 'uint16', endian: 'le', scale: 1, offset: 0, unit: '', color: PALETTE[2], enabled: false },
    { id: 'ch-4', name: 'g_adcValue', source: { kind: 'dwt', comp: 0 }, type: 'uint32', endian: 'le', scale: 0.001, offset: 0, unit: 'V', color: PALETTE[3], enabled: false },
  ];
}

interface Settings {
  host: string;
  port: number;
  autoReconnect: boolean;
  cpuClockHz: number;
  swoBaud: number;
  tsPrescale: number;
  tpiu: boolean;
  tpiuStreamId: number;
  tpiuAssumeAligned: boolean;
  strictSync: boolean;
  timeSource: TimeSource;
  /** Stimulus port with software ISR markers, -1 = off (interrupt timing from hardware trace). */
  isrMarkerPort: number;
  /** Ticks added per ITM timestamp packet (see EngineConfig.ltsBias). */
  ltsBias: number;
  elfPath: string;
  elfWatch: boolean;
  ports: PortConfig[];
  channels: ChannelConfig[];
  profiles: ConnectionProfile[];
  consoleTs: ConsoleTs;
  consoleWrap: boolean;
  consoleCapacity: number;
  plotMode: 'overlay' | 'stacked';
  plotWindowSec: number;
  plotCapacity: number;
  ganttWindowMs: number;
  tab: Tab;
}

interface Runtime {
  linkUp: boolean;
  status: StatusEvent;
  engineConfig: EngineConfig | null;
  health: HealthStats | null;
  elf: ElfSummary | null;
  elfError: string | null;
  recording: RecordingState;
  replay: ReplayState | null;
  profile: ProfileSnapshot | null;
  logs: LogEntry[];
  rawCapture: boolean;
  modal: null | 'commands' | 'elf' | 'replay' | 'profiles';
}

interface Actions {
  set: (partial: Partial<Settings & Runtime>) => void;
  setPort: (i: number, patch: Partial<PortConfig>) => void;
  setChannel: (id: string, patch: Partial<ChannelConfig>) => void;
  addChannel: (source: ChannelSource) => void;
  removeChannel: (id: string) => void;
  pushLog: (level: LogEntry['level'], message: string) => void;
  dismissLog: (id: number) => void;
  saveProfile: (name: string) => void;
  loadProfile: (name: string) => void;
  deleteProfile: (name: string) => void;
  importProfiles: (list: ConnectionProfile[]) => void;
}

export type AppState = Settings & Runtime & Actions;

let logId = 0;

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      // settings
      host: '127.0.0.1',
      port: 3443,
      autoReconnect: true,
      cpuClockHz: 72_000_000,
      swoBaud: 2_000_000,
      tsPrescale: 1,
      tpiu: false,
      tpiuStreamId: 1,
      tpiuAssumeAligned: false,
      strictSync: false,
      timeSource: 'auto',
      isrMarkerPort: -1,
      ltsBias: 1,
      elfPath: '',
      elfWatch: true,
      ports: defaultPorts(),
      channels: defaultChannels(),
      profiles: [],
      consoleTs: 'host',
      consoleWrap: false,
      consoleCapacity: 500_000,
      plotMode: 'overlay',
      plotWindowSec: 2,
      plotCapacity: 262_144,
      ganttWindowMs: 10,
      tab: 'console',

      // runtime
      linkUp: false,
      status: { kind: 'status', state: 'idle', source: null },
      engineConfig: null,
      health: null,
      elf: null,
      elfError: null,
      recording: { active: false, bytes: 0 },
      replay: null,
      profile: null,
      logs: [],
      rawCapture: false,
      modal: null,

      set: (partial) => set(partial),
      setPort: (i, patch) => set({ ports: get().ports.map((p, k) => (k === i ? { ...p, ...patch } : p)) }),
      setChannel: (id, patch) => set({ channels: get().channels.map((c) => (c.id === id ? { ...c, ...patch } : c)) }),
      addChannel: (source) => {
        const n = get().channels.length;
        const ch: ChannelConfig = {
          id: `ch-${Date.now().toString(36)}-${n}`,
          name: source.kind === 'itm' ? `port${source.port}` : `dwt${source.comp}`,
          source,
          type: source.kind === 'itm' ? 'float32' : 'uint32',
          endian: 'le',
          scale: 1,
          offset: 0,
          unit: '',
          color: PALETTE[n % PALETTE.length],
          enabled: true,
        };
        const patch: Partial<Settings> = { channels: [...get().channels, ch] };
        if (source.kind === 'itm' && get().ports[source.port]?.mode === 'text') {
          patch.ports = get().ports.map((p, k) => (k === source.port ? { ...p, mode: 'data' } : p));
        }
        set(patch);
      },
      removeChannel: (id) => set({ channels: get().channels.filter((c) => c.id !== id) }),
      pushLog: (level, message) => {
        const entry: LogEntry = { id: ++logId, level, message, time: Date.now() };
        set({ logs: [...get().logs.slice(-49), entry] });
      },
      dismissLog: (id) => set({ logs: get().logs.filter((l) => l.id !== id) }),
      saveProfile: (name) => {
        const s = get();
        const p: ConnectionProfile = {
          name,
          host: s.host,
          port: s.port,
          cpuClockHz: s.cpuClockHz,
          swoBaud: s.swoBaud,
          tpiu: s.tpiu,
          tpiuStreamId: s.tpiuStreamId,
          tsPrescale: s.tsPrescale,
          ports: s.ports,
          channels: s.channels,
          elfPath: s.elfPath,
          isrMarkerPort: s.isrMarkerPort,
        };
        set({ profiles: [...s.profiles.filter((x) => x.name !== name), p].sort((a, b) => a.name.localeCompare(b.name)) });
      },
      loadProfile: (name) => {
        const p = get().profiles.find((x) => x.name === name);
        if (!p) return;
        set({
          host: p.host,
          port: p.port,
          cpuClockHz: p.cpuClockHz,
          swoBaud: p.swoBaud,
          tpiu: p.tpiu,
          tpiuStreamId: p.tpiuStreamId ?? 1,
          tsPrescale: p.tsPrescale ?? 1,
          ports: p.ports?.length === 32 ? p.ports : defaultPorts(),
          channels: p.channels ?? [],
          elfPath: p.elfPath ?? '',
          isrMarkerPort: p.isrMarkerPort ?? -1,
        });
      },
      deleteProfile: (name) => set({ profiles: get().profiles.filter((x) => x.name !== name) }),
      importProfiles: (list) => {
        const valid = list.filter((p) => p && typeof p.name === 'string' && typeof p.host === 'string' && typeof p.port === 'number');
        const names = new Set(valid.map((p) => p.name));
        set({ profiles: [...get().profiles.filter((p) => !names.has(p.name)), ...valid] });
      },
    }),
    {
      name: 'swo-viewer-settings',
      version: 1,
      partialize: (s): Settings => ({
        host: s.host,
        port: s.port,
        autoReconnect: s.autoReconnect,
        cpuClockHz: s.cpuClockHz,
        swoBaud: s.swoBaud,
        tsPrescale: s.tsPrescale,
        tpiu: s.tpiu,
        tpiuStreamId: s.tpiuStreamId,
        tpiuAssumeAligned: s.tpiuAssumeAligned,
        strictSync: s.strictSync,
        timeSource: s.timeSource,
        isrMarkerPort: s.isrMarkerPort,
        ltsBias: s.ltsBias,
        elfPath: s.elfPath,
        elfWatch: s.elfWatch,
        ports: s.ports,
        channels: s.channels,
        profiles: s.profiles,
        consoleTs: s.consoleTs,
        consoleWrap: s.consoleWrap,
        consoleCapacity: s.consoleCapacity,
        plotMode: s.plotMode,
        plotWindowSec: s.plotWindowSec,
        plotCapacity: s.plotCapacity,
        ganttWindowMs: s.ganttWindowMs,
        tab: s.tab,
      }),
    },
  ),
);

/** Engine-relevant subset of the settings. */
export function engineConfigFrom(s: AppState): Partial<EngineConfig> {
  return {
    host: s.host,
    port: s.port,
    autoReconnect: s.autoReconnect,
    cpuClockHz: s.cpuClockHz,
    swoBaud: s.swoBaud,
    tsPrescale: s.tsPrescale,
    tpiu: s.tpiu,
    tpiuStreamId: s.tpiuStreamId,
    tpiuAssumeAligned: s.tpiuAssumeAligned,
    strictSync: s.strictSync,
    timeSource: s.timeSource,
    rawCapture: s.rawCapture,
    isrMarkerPort: s.isrMarkerPort,
    ltsBias: s.ltsBias,
  };
}
