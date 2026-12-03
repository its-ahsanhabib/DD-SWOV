/**
 * Byte sources for the engine (Node.js only):
 *  - TcpSource: reconnecting TCP client with exponential backoff.
 *  - Recorder: streams raw incoming bytes to a .swo file.
 *  - ReplaySource: plays a .swo capture back as a virtual data source with speed control.
 */
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

export type SourceState = 'connecting' | 'connected' | 'reconnecting' | 'idle' | 'error';

export interface TcpSourceOptions {
  host: string;
  port: number;
  autoReconnect: boolean;
  connectTimeoutMs?: number;
}

export interface SourceHandlers {
  onData(chunk: Uint8Array): void;
  onStatus(state: SourceState, message?: string, attempt?: number): void;
}

const BACKOFF_MIN = 500;
const BACKOFF_MAX = 10_000;

export class TcpSource {
  private socket: net.Socket | null = null;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private backoff = BACKOFF_MIN;
  private attempt = 0;

  constructor(
    private readonly opts: TcpSourceOptions,
    private readonly h: SourceHandlers,
  ) {}

  get target(): string {
    return `${this.opts.host}:${this.opts.port}`;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.destroy();
      this.socket = null;
    }
    this.h.onStatus('idle');
  }

  private connect(): void {
    this.attempt++;
    this.h.onStatus(this.attempt > 1 ? 'reconnecting' : 'connecting', `Connecting to ${this.target}`, this.attempt);
    const sock = net.createConnection({ host: this.opts.host, port: this.opts.port });
    this.socket = sock;
    sock.setNoDelay(true);
    let lastError = '';
    const connectTimer = setTimeout(() => {
      lastError = 'connection timed out';
      sock.destroy();
    }, this.opts.connectTimeoutMs ?? 5000);

    sock.on('connect', () => {
      clearTimeout(connectTimer);
      this.backoff = BACKOFF_MIN;
      this.attempt = 0;
      this.h.onStatus('connected', `Connected to ${this.target}`);
    });
    sock.on('data', (buf: Buffer) => {
      this.h.onData(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    });
    sock.on('error', (err: NodeJS.ErrnoException) => {
      lastError = err.code ? `${err.code}: ${err.message}` : err.message;
    });
    sock.on('close', () => {
      clearTimeout(connectTimer);
      if (this.socket !== sock) return;
      this.socket = null;
      if (this.stopped) return;
      if (this.opts.autoReconnect) {
        const delay = this.backoff;
        this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX);
        this.h.onStatus(
          'reconnecting',
          `${lastError || 'connection closed'} — retrying in ${(delay / 1000).toFixed(1)} s`,
          this.attempt,
        );
        this.timer = setTimeout(() => {
          this.timer = null;
          if (!this.stopped) this.connect();
        }, delay);
      } else {
        this.stopped = true;
        this.h.onStatus(lastError ? 'error' : 'idle', lastError || 'Connection closed');
      }
    });
  }
}

export class Recorder {
  private stream: fs.WriteStream;
  bytes = 0;
  readonly path: string;

  constructor(filePath: string) {
    this.path = path.resolve(filePath);
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    this.stream = fs.createWriteStream(this.path);
  }

  write(chunk: Uint8Array): void {
    this.bytes += chunk.length;
    // Socket buffers are never reused by Node, so no copy is needed.
    this.stream.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.stream.end(() => resolve()));
  }
}

export function defaultRecordingPath(dir: string): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return path.join(dir, `swo-${stamp}.swo`);
}

export interface ReplayHandlers {
  onData(chunk: Uint8Array): void;
  onProgress(position: number, size: number, playing: boolean, done: boolean): void;
}

const TICK_MS = 10;
const INSTANT_CHUNK = 64 * 1024;

/**
 * Replays a raw .swo capture. Raw SWO captures carry no timing, so real-time (1x) pacing is derived
 * from the configured SWO baud rate (UART NRZ: 10 bits per byte).
 */
export class ReplaySource {
  private pos = 0;
  private timer: NodeJS.Timeout | null = null;
  private carry = 0;
  playing = false;

  constructor(
    readonly name: string,
    private readonly data: Uint8Array,
    public speed: number,
    private bytesPerSecond: number,
    private readonly h: ReplayHandlers,
  ) {}

  get size(): number {
    return this.data.length;
  }

  get position(): number {
    return this.pos;
  }

  setRate(bytesPerSecond: number): void {
    this.bytesPerSecond = Math.max(1, bytesPerSecond);
  }

  play(): void {
    if (this.pos >= this.data.length) this.pos = 0;
    this.playing = true;
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    this.report();
  }

  pause(): void {
    this.playing = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.report();
  }

  restart(): void {
    this.pos = 0;
    this.carry = 0;
    this.play();
  }

  stop(): void {
    this.pause();
  }

  private tick(): void {
    if (!this.playing) return;
    let n: number;
    if (this.speed <= 0) {
      n = INSTANT_CHUNK;
    } else {
      const exact = (this.bytesPerSecond * this.speed * TICK_MS) / 1000 + this.carry;
      n = Math.floor(exact);
      this.carry = exact - n;
    }
    if (n > 0) {
      const end = Math.min(this.pos + n, this.data.length);
      const chunk = this.data.subarray(this.pos, end);
      this.pos = end;
      this.h.onData(chunk);
    }
    if (this.pos >= this.data.length) {
      this.playing = false;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.report(true);
      return;
    }
    this.report();
  }

  private lastReport = 0;
  private report(done = false): void {
    const now = Date.now();
    if (!done && this.playing && now - this.lastReport < 200) return;
    this.lastReport = now;
    this.h.onProgress(this.pos, this.data.length, this.playing, done);
  }
}
