import type { EngineCommand, EngineEvent } from '../../core/protocol';

export interface PickFileOptions {
  title?: string;
  save?: boolean;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}

/**
 * Unified transport between the React UI and the SWO engine. Both implementations expose the same
 * features; only the carrier differs (Electron IPC vs. WebSocket to the Node bridge).
 */
export interface Transport {
  readonly kind: 'electron' | 'websocket';
  /** True when the engine can open files by local path (native dialogs available). */
  readonly nativeFiles: boolean;
  send(cmd: EngineCommand): void;
  onEvent(cb: (e: EngineEvent) => void): () => void;
  /** Link between UI and engine (always up in Electron; WebSocket state in browser mode). */
  onLinkChange(cb: (up: boolean) => void): () => void;
  readonly linkUp: boolean;
  /** Native file dialog; resolves null when cancelled or unsupported. */
  pickFile(opts: PickFileOptions): Promise<string | null>;
}

/** Shape exposed by electron/preload.ts */
export interface SwoBridge {
  send(cmd: unknown): void;
  onEvent(cb: (e: unknown) => void): () => void;
  pickFile(opts: unknown): Promise<string | null>;
  platform: string;
}

declare global {
  interface Window {
    swoBridge?: SwoBridge;
  }
}
