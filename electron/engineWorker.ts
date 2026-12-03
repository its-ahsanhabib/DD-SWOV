/**
 * Worker thread hosting the shared SWO engine (same src/core code as the browser-mode bridge).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { SwoEngine } from '../src/core/engine';
import type { EngineCommand } from '../src/core/protocol';

const port = parentPort;
if (!port) throw new Error('engineWorker must run as a worker thread');

const engine = new SwoEngine((e) => port.postMessage(e), {
  recordingsDir: (workerData as { recordingsDir?: string } | null)?.recordingsDir,
});

port.on('message', (cmd: EngineCommand) => engine.handle(cmd));
