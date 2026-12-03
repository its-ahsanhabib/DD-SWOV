import type { EngineCommand, EngineEvent } from '../../core/protocol';
import type { PickFileOptions, Transport } from './types';

/** WebSocket transport to the Node bridge (server/index.ts), with automatic reconnection. */
export class WsTransport implements Transport {
  readonly kind = 'websocket' as const;
  readonly nativeFiles = false;
  private ws: WebSocket | null = null;
  private listeners = new Set<(e: EngineEvent) => void>();
  private linkListeners = new Set<(up: boolean) => void>();
  private queue: string[] = [];
  private up = false;
  private retry = 500;

  constructor(private readonly url: string) {
    this.open();
  }

  get linkUp(): boolean {
    return this.up;
  }

  private open(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 500;
      this.setUp(true);
      for (const m of this.queue) ws.send(m);
      this.queue = [];
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let e: EngineEvent;
      try {
        e = JSON.parse(ev.data) as EngineEvent;
      } catch {
        return;
      }
      for (const l of this.listeners) l(e);
    };
    ws.onclose = () => {
      this.ws = null;
      this.setUp(false);
      setTimeout(() => this.open(), this.retry);
      this.retry = Math.min(this.retry * 2, 5000);
    };
    ws.onerror = () => ws.close();
  }

  private setUp(up: boolean): void {
    if (this.up === up) return;
    this.up = up;
    for (const l of this.linkListeners) l(up);
  }

  send(cmd: EngineCommand): void {
    const msg = JSON.stringify(cmd);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg);
    else if (cmd.cmd !== 'hello') this.queue.push(msg);
    if (this.queue.length > 100) this.queue.shift();
  }

  onEvent(cb: (e: EngineEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  onLinkChange(cb: (up: boolean) => void): () => void {
    this.linkListeners.add(cb);
    cb(this.up);
    return () => this.linkListeners.delete(cb);
  }

  pickFile(_opts: PickFileOptions): Promise<string | null> {
    return Promise.resolve(null);
  }
}
