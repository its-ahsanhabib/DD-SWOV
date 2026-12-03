import { IpcTransport } from './ipcTransport';
import { WsTransport } from './wsTransport';
import type { Transport } from './types';

export type { Transport, PickFileOptions } from './types';

function bridgeUrl(): string {
  const override = import.meta.env.VITE_BRIDGE_URL as string | undefined;
  if (override) return override;
  if (location.protocol === 'file:') return 'ws://127.0.0.1:8787';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Vite dev server: the bridge runs separately on :8787. Built UI served by the bridge: same host.
  return import.meta.env.DEV ? `${proto}//${location.hostname || '127.0.0.1'}:8787` : `${proto}//${location.host}`;
}

function createTransport(): Transport {
  if (typeof window !== 'undefined' && window.swoBridge) return new IpcTransport(window.swoBridge);
  return new WsTransport(bridgeUrl());
}

/** Process-wide transport singleton (auto-selects Electron IPC or WebSocket). */
export const transport: Transport = createTransport();
