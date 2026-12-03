/**
 * Browser-mode bridge: runs the SWO engine (TCP client, decoder, profilers) in Node.js and exposes it
 * to the browser UI over a WebSocket. Optionally serves the built UI (`--serve dist`).
 *
 * Security: the bridge can read files (ELF, replays) and write recordings on this machine, so it
 * binds to 127.0.0.1 by default and only accepts WebSocket connections from local origins.
 *
 * Usage: tsx server/index.ts [--port 8787] [--host 127.0.0.1] [--serve dist] [--recordings dir]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { SwoEngine } from '../src/core/engine';
import type { EngineCommand, EngineEvent } from '../src/core/protocol';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const PORT = Number(arg('--port') ?? process.env.SWO_BRIDGE_PORT ?? 8787);
const HOST = arg('--host') ?? process.env.SWO_BRIDGE_HOST ?? '127.0.0.1';
const SERVE_DIR = arg('--serve') ? path.resolve(arg('--serve')!) : undefined;
const RECORDINGS = path.resolve(arg('--recordings') ?? 'recordings');
const MAX_BUFFERED = 8 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  if (!SERVE_DIR) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('STM32 SWO bridge is running. Open the UI (npm run dev:ui) and it will connect here.\n');
    return;
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(SERVE_DIR, '.' + rel);
  if (!file.startsWith(SERVE_DIR + path.sep) && file !== SERVE_DIR) {
    res.writeHead(403).end();
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  });
});

function isLocalOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null' || origin.startsWith('file://')) return true;
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

const wss = new WebSocketServer({
  server,
  maxPayload: 256 * 1024 * 1024, // ELF / replay uploads
  verifyClient: (info: { origin: string; req: http.IncomingMessage }) => {
    // Local pages, or the UI served by this bridge itself (same origin).
    let sameOrigin = false;
    try {
      sameOrigin = !!info.origin && new URL(info.origin).host === info.req.headers.host;
    } catch {
      sameOrigin = false;
    }
    const ok = sameOrigin || isLocalOrigin(info.origin);
    if (!ok) console.warn(`[bridge] rejected WebSocket from origin ${info.origin}`);
    return ok;
  },
});

const clients = new Set<WebSocket>();

const engine = new SwoEngine(broadcast, { recordingsDir: RECORDINGS });

function broadcast(e: EngineEvent): void {
  if (clients.size === 0) return;
  const msg = JSON.stringify(e);
  for (const c of clients) {
    if (c.readyState !== WebSocket.OPEN) continue;
    // Never let a slow tab grow memory without bound: drop data batches, keep control events.
    if (e.kind === 'batch' && c.bufferedAmount > MAX_BUFFERED) {
      engine.noteDroppedBatch();
      continue;
    }
    c.send(msg);
  }
}

wss.on('connection', (ws, req) => {
  clients.add(ws);
  console.log(`[bridge] UI connected from ${req.socket.remoteAddress} (${clients.size} client(s))`);
  for (const e of engine.snapshot()) ws.send(JSON.stringify(e));
  ws.on('message', (data) => {
    let cmd: EngineCommand;
    try {
      cmd = JSON.parse(data.toString()) as EngineCommand;
    } catch {
      return;
    }
    engine.handle(cmd);
  });
  ws.on('close', () => {
    clients.delete(ws);
    console.log(`[bridge] UI disconnected (${clients.size} client(s))`);
  });
  ws.on('error', () => clients.delete(ws));
});

server.listen(PORT, HOST, () => {
  console.log(`[bridge] SWO WebSocket bridge on ws://${HOST}:${PORT}`);
  if (SERVE_DIR) console.log(`[bridge] serving UI from ${SERVE_DIR} at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    console.warn('[bridge] WARNING: listening on a non-loopback address; anyone who can reach this port can read files via ELF/replay commands.');
  }
  console.log(`[bridge] recordings directory: ${RECORDINGS}`);
});

function shutdown(): void {
  engine.dispose();
  wss.close();
  server.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
