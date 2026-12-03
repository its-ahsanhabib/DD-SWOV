/**
 * Mock STM32 SWO TCP server.
 *
 * Emits a realistic ITM/DWT byte stream, as OpenOCD's `-output :3443` TCP server would:
 *   - ITM port 0: ANSI-coloured printf log lines (one ITM_SendChar per byte)
 *   - ITM ports 1/2: float32 sine / cosine at 1 kHz
 *   - ITM port 3: uint16 sawtooth at 1 kHz
 *   - DWT exception trace: SysTick @1 kHz, TIM2 @2 kHz (nested USART1 preemption now and then)
 *   - DWT PC sampling (~10 kHz) over the functions in tools/mockFirmware.ts
 *   - DWT data trace on comparator 0 (writes to g_adcValue)
 *   - local timestamps after every event, periodic sync packets, occasional 0x70 overflows
 *
 * Usage: tsx tools/mock-swo-server.ts [--port 3443] [--host 127.0.0.1] [--rate KB/s] [--cpu 72000000]
 *                                     [--tpiu] [--no-ts] [--garbage 0.001] [--write-elf file] [--no-serve]
 */
import net from 'node:net';
import fs from 'node:fs';
import * as E from '../src/core/itmEncoder';
import { MOCK_FUNCTIONS, EXC_SYSTICK, EXC_TIM2, EXC_USART1, buildMockElf } from './mockFirmware';

interface Args {
  port: number;
  host: string;
  rate: number;
  cpu: number;
  tpiu: boolean;
  timestamps: boolean;
  garbage: number;
  writeElf?: string;
  serve: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { port: 3443, host: '127.0.0.1', rate: 0, cpu: 72_000_000, tpiu: false, timestamps: true, garbage: 0, serve: true };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    switch (k) {
      case '--port': a.port = Number(v); i++; break;
      case '--host': a.host = v; i++; break;
      case '--rate': a.rate = Number(v); i++; break;
      case '--cpu': a.cpu = Number(v); i++; break;
      case '--tpiu': a.tpiu = true; break;
      case '--no-ts': a.timestamps = false; break;
      case '--garbage': a.garbage = Number(v); i++; break;
      case '--write-elf': a.writeElf = v; i++; break;
      case '--no-serve': a.serve = false; break;
      case '--help':
      case '-h':
        console.log('tsx tools/mock-swo-server.ts [--port 3443] [--host 127.0.0.1] [--rate KB/s] [--cpu Hz] [--tpiu] [--no-ts] [--garbage prob] [--write-elf file] [--no-serve]');
        process.exit(0);
    }
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));

if (args.writeElf) {
  fs.writeFileSync(args.writeElf, buildMockElf());
  console.log(`[mock] wrote mock firmware ELF to ${args.writeElf}`);
}
if (!args.serve) process.exit(0);

// -------------------------------------------------------------------------------------------------
// Simulation

type Ev = { at: number; bytes: number[] };

const TICK_MS = 10;
const CPU = args.cpu;
let simCycles = 0; // simulated CYCCNT at the start of the current tick
let lastTsCycles = 0;
let ms = 0; // simulated milliseconds since start
let logSeq = 0;
let adc = 1200;

const threadFns = MOCK_FUNCTIONS.filter((f) => f.weight > 0);
const totalWeight = threadFns.reduce((s, f) => s + f.weight, 0);
function randomThreadPc(): number {
  let r = Math.random() * totalWeight;
  for (const f of threadFns) {
    r -= f.weight;
    if (r <= 0) return (f.addr + 2 * Math.floor(Math.random() * (f.size / 2))) >>> 0;
  }
  return threadFns[0].addr;
}
function pcIn(name: string): number {
  const f = MOCK_FUNCTIONS.find((x) => x.name === name)!;
  return (f.addr + 2 * Math.floor(Math.random() * (f.size / 2))) >>> 0;
}

const LOG_TEMPLATES: (() => string)[] = [
  () => `\x1b[32mINFO \x1b[0m adc ch0=${adc} mV  vbat=${(3.28 + Math.random() * 0.04).toFixed(3)} V`,
  () => `\x1b[32mINFO \x1b[0m control: setpoint=${(Math.sin(ms / 900) * 100).toFixed(1)} out=${(Math.random() * 100).toFixed(1)}%`,
  () => `\x1b[36mDEBUG\x1b[0m fir: taps=64 block=32 cycles=${2900 + Math.floor(Math.random() * 300)}`,
  () => `\x1b[33mWARN \x1b[0m uart1: rx fifo ${70 + Math.floor(Math.random() * 30)}% full`,
  () => `\x1b[1;31mERROR\x1b[0m i2c2: NACK from 0x${(0x48 + Math.floor(Math.random() * 4)).toString(16)} (retry ${1 + Math.floor(Math.random() * 3)})`,
  () => `\x1b[35mTRACE\x1b[0m task switch -> \x1b[1m${['idle', 'comms', 'ctrl', 'ui'][Math.floor(Math.random() * 4)]}\x1b[0m`,
];

function logLine(): string {
  const r = Math.random();
  const tpl = r < 0.55 ? LOG_TEMPLATES[0] : r < 0.75 ? LOG_TEMPLATES[1] : r < 0.87 ? LOG_TEMPLATES[2] : r < 0.93 ? LOG_TEMPLATES[5] : r < 0.98 ? LOG_TEMPLATES[3] : LOG_TEMPLATES[4];
  const t = (ms / 1000).toFixed(3).padStart(9);
  return `[${t}] #${String(logSeq++).padStart(5, '0')} ${tpl()}\r\n`;
}

/** Generate one millisecond of target activity as time-ordered events (cycle offsets within the ms). */
function simulateMs(base: number, out: Ev[]): void {
  const cpms = CPU / 1000;
  const t = ms / 1000;

  // 1 kHz data streams (ITM ports 1, 2, 3)
  out.push({ at: base + cpms * 0.1, bytes: E.stim(1, 4, E.f32bits(Math.sin(2 * Math.PI * 5 * t) + (Math.random() - 0.5) * 0.02)) });
  out.push({ at: base + cpms * 0.1 + 40, bytes: E.stim(2, 4, E.f32bits(0.6 * Math.cos(2 * Math.PI * 2 * t))) });
  out.push({ at: base + cpms * 0.1 + 80, bytes: E.stim(3, 2, (ms * 37) & 0xffff) });

  // SysTick every ms (~3 us)
  out.push({ at: base + 10, bytes: E.exception(EXC_SYSTICK, 1) });
  out.push({ at: base + 10 + 220, bytes: E.exception(EXC_SYSTICK, 2) });
  out.push({ at: base + 10 + 226, bytes: E.exception(0, 3) });

  // TIM2 at 2 kHz, 5-15 us; USART1 preempts ~10% of the time
  for (const off of [0.3, 0.8]) {
    const start = base + cpms * off;
    const dur = Math.floor(cpms * (0.005 + Math.random() * 0.01));
    out.push({ at: start, bytes: E.exception(EXC_TIM2, 1) });
    if (Math.random() < 0.1) {
      const ps = start + Math.floor(dur * 0.3);
      const pd = Math.floor(cpms * 0.003);
      out.push({ at: ps, bytes: E.exception(EXC_USART1, 1) });
      out.push({ at: ps + pd, bytes: E.exception(EXC_USART1, 2) });
      out.push({ at: ps + pd + 6, bytes: E.exception(EXC_TIM2, 3) });
      out.push({ at: start + dur + pd, bytes: E.exception(EXC_TIM2, 2) });
      out.push({ at: start + dur + pd + 6, bytes: E.exception(0, 3) });
    } else {
      out.push({ at: start + dur, bytes: E.exception(EXC_TIM2, 2) });
      out.push({ at: start + dur + 6, bytes: E.exception(0, 3) });
    }
  }

  // PC sampling ~10 kHz
  for (let i = 0; i < 10; i++) {
    const at = base + cpms * (i + Math.random() * 0.5) / 10;
    const r = Math.random();
    const bytes = r < 0.08 ? E.pcSleep() : r < 0.11 ? E.pcSample(pcIn('TIM2_IRQHandler')) : r < 0.12 ? E.pcSample(pcIn('SysTick_Handler')) : E.pcSample(randomThreadPc());
    out.push({ at, bytes });
  }

  // DWT data trace: comparator 0 watching writes to g_adcValue (1 kHz)
  adc = Math.max(0, Math.min(3300, adc + Math.round((Math.random() - 0.5) * 40)));
  out.push({ at: base + cpms * 0.55, bytes: E.dataValue(0, true, 4, adc) });
  if (ms % 50 === 0) out.push({ at: base + cpms * 0.55 + 2, bytes: E.dataAddr(0, 0x0010) });

  // Log line every 100 ms (each char = one ITM_SendChar on port 0, ~2 us apart)
  if (ms % 100 === 0) {
    const line = logLine();
    for (let i = 0; i < line.length; i++) out.push({ at: base + cpms * 0.6 + i * 150, bytes: E.stim(0, 1, line.charCodeAt(i) & 0xff) });
  }

  // DWT event counter (CYCCNT overflow flag) now and then
  if (ms % 250 === 0) out.push({ at: base + 5, bytes: E.eventCounter(0x20) });
}

function generateTick(): Uint8Array {
  const evs: Ev[] = [];
  for (let i = 0; i < TICK_MS; i++) {
    simulateMs(simCycles + (i * CPU) / 1000, evs);
    ms++;
  }
  evs.sort((a, b) => a.at - b.at);

  const out: number[] = [];
  if (ms % 1000 < TICK_MS) out.push(...E.sync());
  for (const ev of evs) {
    out.push(...ev.bytes);
    if (args.timestamps) {
      const at = Math.floor(ev.at);
      const delta = at - lastTsCycles;
      if (delta > 0) {
        out.push(...E.localTs(delta));
        lastTsCycles = at;
      }
    }
  }
  simCycles += (CPU * TICK_MS) / 1000;

  // Optional load padding to reach --rate KB/s (ITM port 4 uint32 bursts + extra PC samples)
  if (args.rate > 0) {
    const target = (args.rate * 1024 * TICK_MS) / 1000;
    let k = 0;
    while (out.length < target) {
      if (k++ % 2) out.push(...E.stim(4, 4, (ms * 1000 + k) >>> 0));
      else out.push(...E.pcSample(randomThreadPc()));
    }
  }

  // Occasional ITM overflow (SWO saturated) about every 3 s
  if (ms % 3000 < TICK_MS) out.push(...E.overflow());

  // Optional line noise for testing resync / baud-mismatch detection
  if (args.garbage > 0) {
    for (let i = 0; i < out.length; i++) if (Math.random() < args.garbage) out[i] = Math.floor(Math.random() * 256);
  }
  return Uint8Array.from(out);
}

// -------------------------------------------------------------------------------------------------
// TCP server

const clients = new Set<net.Socket>();
const framer = new E.TpiuFramer(1, 32);
let sentBytes = 0;

const server = net.createServer((sock) => {
  sock.setNoDelay(true);
  clients.add(sock);
  console.log(`[mock] client connected ${sock.remoteAddress}:${sock.remotePort} (${clients.size} total)`);
  sock.on('close', () => {
    clients.delete(sock);
    console.log(`[mock] client disconnected (${clients.size} total)`);
  });
  sock.on('error', () => clients.delete(sock));
});

let next = Date.now();
function loop(): void {
  const now = Date.now();
  // Catch up if the event loop was delayed, but never generate more than 100 ms in one go.
  let budget = 10;
  while (next <= now && budget-- > 0) {
    next += TICK_MS;
    if (clients.size === 0) continue;
    let data = generateTick();
    if (args.tpiu) data = Uint8Array.from(framer.frame(data));
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    for (const c of clients) {
      // Drop data for clients that cannot keep up, like a real SWO probe would (overflow).
      if (c.writableLength < 4 * 1024 * 1024) c.write(buf);
    }
    sentBytes += buf.length;
  }
  if (next < now - 1000) next = now;
  setTimeout(loop, Math.max(1, next - Date.now()));
}

server.listen(args.port, args.host, () => {
  console.log(`[mock] SWO mock server listening on ${args.host}:${args.port}`);
  console.log(
    `[mock] cpu=${CPU} Hz  timestamps=${args.timestamps}  tpiu=${args.tpiu}  extra-load=${args.rate ? args.rate + ' KB/s' : 'off'}  garbage=${args.garbage}`,
  );
  loop();
  setInterval(() => {
    if (clients.size > 0) console.log(`[mock] ${(sentBytes / 1024 / 5).toFixed(1)} KB/s to ${clients.size} client(s)`);
    sentBytes = 0;
  }, 5000);
});
