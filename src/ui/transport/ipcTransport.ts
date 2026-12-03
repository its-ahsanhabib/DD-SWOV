import type { EngineCommand, EngineEvent } from '../../core/protocol';
import type { PickFileOptions, SwoBridge, Transport } from './types';

export class IpcTransport implements Transport {
  readonly kind = 'electron' as const;
  readonly nativeFiles = true;
  readonly linkUp = true;

  constructor(private readonly bridge: SwoBridge) {}

  send(cmd: EngineCommand): void {
    this.bridge.send(cmd);
  }

  onEvent(cb: (e: EngineEvent) => void): () => void {
    return this.bridge.onEvent((e) => cb(e as EngineEvent));
  }

  onLinkChange(cb: (up: boolean) => void): () => void {
    cb(true);
    return () => {};
  }

  pickFile(opts: PickFileOptions): Promise<string | null> {
    return this.bridge.pickFile(opts);
  }
}
