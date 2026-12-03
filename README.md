# STM32 SWO Viewer

Interactive SWO (Serial Wire Output) viewer and ARM CoreSight ITM/DWT trace analyzer for STM32. Connects to a raw SWO byte stream over **TCP** (OpenOCD, ST-LINK_gdbserver, J-Link SWO, Orbuculum) and runs either in the **browser** (Node WebSocket bridge) or as a **desktop app** (Electron, Linux and Windows).

**Zero-stress MCU:** everything is decoded on the host. Exception trace, PC sampling and data trace come from the DWT hardware with no firmware code, and the only optional firmware cost is the `ITM_SendChar` / stimulus-port writes you choose to make.

## Features

| Area | What you get |
| --- | --- |
| Protocol engine | Byte-by-byte ITM/DWT state machine: sync, overflow, LTS1/LTS2, GTS1/GTS2, extension (port pages), stimulus ports 0–31 (1/2/4 B), DWT event counter, exception trace, PC sampling, data trace (comparators 0–3: PC / address / value). Survives arbitrary TCP chunking. Lenient or strict resync. Optional TPIU 16-byte deformatter. |
| Console | Virtualized (500k+ lines in a ring buffer), ANSI colours, per-port tabs or interleaved view, regex/substring filter, host/ITM/Δ timestamps, CRLF normalization, auto-scroll lock, `.txt` / `.csv` export. |
| Plotter | uPlot oscilloscope for ITM ports (`uint8…int32`, `float32`, LE/BE, `y = m·x + b`, units) and DWT data trace. Overlay or stacked, pause, wheel/box zoom, pan, A/B cursors (Δt, 1/Δt, Δy), live min/max/avg/RMS, CSV export. Min/max decimation keeps draw cost bounded. |
| DWT profiler | Interrupt table (hits, min/avg/max duration, self-time CPU %), interrupt Gantt timeline showing nesting/preemption, PC-sampling hotspots by function, DWT event-counter overflows, data-trace log. |
| ELF | Pure-TypeScript ELF32 parser (`.symtab`/`.strtab`, `.isr_vector` handler names), watched and reloaded on rebuild. |
| Diagnostics | Raw hex/ASCII inspector with colour-coded packet annotations, and a health bar showing KB/s, pkt/s, link load, overflows, sync losses, invalid bytes and a baud-mismatch heuristic. |
| Sessions | Record raw bytes to `.swo`; replay at 0.25×/1×/4×/Instant. Connection profiles (save/load/import/export JSON). |
| Command generator | Computes the TPIU prescaler for a given HCLK and baud, then generates OpenOCD (0.12+ and legacy), ST-LINK_gdbserver, `mww` register writes and a C init snippet, including PC-sampling rate settings. |

## Quick start

Requires **Node.js 20+**.

```bash
npm install
npm test                 # protocol / TPIU / ELF / profiler unit tests

# Terminal 1: simulated STM32 SWO stream on :3443
npm run mock
# Terminal 2: browser mode (WebSocket bridge :8787 + Vite UI :5173)
npm run dev:web          # open http://localhost:5173 and click Connect

# or desktop mode
npm run dev:electron
```

Optional: `npm run mock:elf` writes `mock-firmware.elf`. Load it via **ELF…** to see function names in the hotspot view and IRQ names in the profiler.

### Mock server options

```
tsx tools/mock-swo-server.ts [--port 3443] [--rate 200] [--cpu 72000000] [--tpiu] [--no-ts] [--garbage 0.001]
```

* `--rate N` pads the stream to N KB/s (stress test: `npm run mock:stress`).
* `--tpiu` wraps the stream in TPIU frames (enable *TPIU formatter* in Settings).
* `--garbage p` corrupts bytes with probability p, which exercises resync and the baud-mismatch warning.

## Connecting to real hardware

1. Open **Command generator**, pick the family, HCLK and baud, then copy the OpenOCD or ST-LINK_gdbserver command.
2. In the viewer, set host/port (OpenOCD `:3443`, ST-LINK_gdbserver SWO port, e.g. `61235`) and click **Connect**.
3. In **Settings**, set the CPU clock so ITM timestamps convert to seconds. Mark ports as `text` (console) or `data` (plotter). In **Plotter › Channels**, set each data port's type.
4. Load your `.elf` for symbol names.

## Lossless capture

Nothing was lost when the health bar shows **Overflows = 0** and **Stream gaps = 0**, with no **UI drops** stat. Overflows cover losses on the target; Stream gaps cover losses on the way to the viewer and need ISR markers. To get there:

1. **Write ITM with [`firmware/swo_trace.h`](firmware/swo_trace.h).** The usual "wait until the port is ready, then write" pattern, used by CMSIS `ITM_SendChar`, drops bytes when more than one interrupt priority prints. An interrupt can fill the FIFO between the check and the store. `swo_write()` checks and stores with interrupts masked for a few cycles. Measured on an STM32F722: 3–4 lost bytes per second before the change, 0 after.
2. **Time interrupts with software markers, not hardware exception trace.** Hardware trace (`DWT_CTRL.EXCTRCENA`) cannot wait for the SWO link. At 2 Mbaud it lost about 20% of interrupt events when several interrupts fired together. Put `SWO_ISR_ENTER()` / `SWO_ISR_EXIT()` in the handlers. Turn on *Settings › ISR markers* with the same port as `SWO_TRACE_ISR_PORT` (default 31), and clear `EXCTRCENA`. The profiler then shows **lossless**.
3. **Keep hardware sources light.** PC sampling and DWT data trace cannot wait either. If Overflows is not 0, lower the PC sampling rate (`POSTPRESET`, `CYCTAP`) or turn it off. On the F722 at 2 Mbaud, 977 Hz PC sampling with markers gave 0 overflows.
4. **Watch Stream gaps.** Bytes can also be lost between the target and the viewer: in the debug probe, on USB or in the debug server. The target cannot report these; on the STM32F722 with the built-in ST-LINK/V2-1 and OpenOCD, about one loss of roughly 2 ms happened every few minutes, with no error anywhere. With ISR markers on, the viewer finds these losses. Markers carry `DWT_CYCCNT`, which never loses time, while ITM time loses the deltas in any dropped bytes. Each step over 0.5 ms is counted under **Stream gaps** in the health bar and logged in the console. Without markers the health bar shows `n/a`, because such losses can't be seen.
5. **Record** (*Record* button) for the archive. The recording holds every byte received, and can be replayed and decoded again later.

**Timestamp correction.** On the Cortex-M7, each ITM local-timestamp delta was exactly one cycle short of the real interval. Measured against `DWT_CYCCNT` over 340,000 packets, the error was 1.0000 cycle per packet, which made ITM time run slow by about 0.05%. *Settings › Timestamp correction* adds the missing cycle (default +1). With ISR markers on, the viewer measures any remaining drift, and the health bar shows **Timestamp drift** if the setting doesn't match your core.

Costs and limits:

* **Writes wait for the link.** Each blocked write waits for the SWO pin. At 2 Mbaud a 32-bit word takes 25 µs, so instrumented handlers run longer while the link is busy. Send less from interrupts, or use a faster probe.
* **A higher CPU clock does not add bandwidth.** The SWO pin speed is the limit, and the Nucleo's built-in ST-LINK/V2-1 caps it at 2 Mbaud. A faster core packs hardware trace into tighter bursts, and PC sampling scales with the clock. A higher clock only helps with a faster probe (ST-LINK V3, J-Link), since baud = HCLK / (ACPR + 1).
* **Keep ITM timestamps on at high clocks.** Markers carry 24 bits of `DWT_CYCCNT`. The viewer extends them to the full count using ITM local timestamps (`ITM_TCR.TSENA`).

## Building packages

```bash
npm run dist:linux       # release/*.AppImage, *.deb
npm run dist:win         # release/*-setup.exe (NSIS), *-portable.exe
```

Browser mode without the dev server: `npm run build:web && npm run start:web`, then open http://127.0.0.1:8787.

## Architecture

```
[OpenOCD / ST-LINK_gdbserver / mock]  ──TCP──►  SwoEngine (src/core, Node)
                                                 TcpSource (auto-reconnect) → Recorder (.swo)
                                                 → TpiuDeformatter → ItmDecoder → profilers
                                                 → batch builder (flush every 16 ms)
                         ┌────────────────────────────┴───────────────────────────┐
              server/index.ts (WebSocket)                         electron/engineWorker.ts (worker thread)
                         │                                                        │ IPC via electron/main.ts
                         └──────────────► src/ui/transport (same interface) ◄─────┘
                                           React UI: dataStore ring buffers → rAF-throttled views
```

* `src/core/` contains no DOM code. The decoder, TPIU stripper, ELF parser, profilers and command generator are pure TypeScript. Only `engine.ts` and `tcpClient.ts` use Node APIs.
* Decoded packets are never forwarded one by one. The engine sends one batch per 16 ms.
* High-rate data lives in bounded ring buffers outside React state (`src/ui/store/dataStore.ts`). Components poll a version counter once per animation frame.
* The WebSocket bridge binds to `127.0.0.1` and accepts only local origins, because it can read files (ELF/replay) on the host.

### Timestamps

ITM emits a local-timestamp packet *after* the packet(s) it applies to. The decoder holds packets until the next timestamp and stamps them with the reconstructed cycle count, giving exact per-packet times. Seconds = cycles × TSPrescale / CPU clock. Without timestamps, host arrival time is used.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev:web` | Bridge + Vite dev server (browser mode) |
| `npm run dev:electron` | Vite + esbuild watch + Electron (desktop mode) |
| `npm run mock` / `mock:stress` / `mock:elf` | Mock SWO server / 200 KB/s stress / write matching ELF |
| `npm test` | Vitest unit tests |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Typecheck + UI build + Electron bundles |
| `npm run dist[:linux|:win]` | electron-builder packages |
