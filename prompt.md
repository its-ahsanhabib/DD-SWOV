# Project Specification: Interactive TCP-Based STM32 SWO Viewer (Web & Electron)

## 1. Objective & Core Philosophy
Build a high-performance, feature-rich, interactive **STM32 SWO (Serial Wire Output) Viewer & Hardware Trace Analyzer** that connects to a raw SWO byte stream over **TCP** (e.g., from OpenOCD, `ST-LINK_gdbserver`, J-Link SWO, or Orbuculum).

### Core Engineering Principle: "Zero-Stress MCU"
The target STM32 microcontroller must experience **minimal to zero CPU overhead**:
- **All heavy lifting happens on the host:** Packet decoding, timestamp reconstruction, binary-to-float/int conversion, DWT hardware trace analysis, symbol resolution (`.elf`), plotting, filtering, and logging.
- **No intrusive firmware protocols required:** The viewer must extract maximum observability from standard ARM CoreSight hardware features (ITM Stimulus Ports, DWT Exception Trace, DWT PC Sampling, and DWT Data Watchpoint Trace).

### Dual-Target Deployment (Browser + Standalone Desktop)
Design the application with a **decoupled Frontend + Node.js Backend** so it runs seamlessly in two modes:
1. **Browser Mode (Development / Lightweight):** A local Node.js daemon bridges raw TCP (`net.Socket`) to the browser via WebSockets (`ws`).
2. **Standalone Desktop Mode (Production):** Packaged with **Electron** for **Linux** (`.AppImage`, `.deb`) and **Windows** (`.exe` NSIS & Portable), running the Node.js TCP/Parser engine in the Electron Main process (or a dedicated Node Worker Thread) and communicating with the Renderer via batched IPC.

---

## 2. Recommended Tech Stack
- **Language:** TypeScript (strict mode) across Frontend, Backend, and Electron.
- **Frontend:** React 18+ with Vite, Tailwind CSS, Zustand (state management).
- **High-Speed Plotting:** `uPlot` (canvas-based, handles 100k+ points at 60 FPS with minimal RAM) or WebGL-based charting.
- **Virtualized Log/Hex Views:** `@tanstack/react-virtual` (must handle 500,000+ lines without DOM lag).
- **Backend / Electron:** Node.js (`net`, `fs`, `worker_threads`), Electron + `electron-builder`.
- **Testing:** Vitest + a built-in **Mock SWO TCP Server** (required—see Section 8).

---

## 3. System Architecture & Data Pipeline
To sustain **2–4 Mbaud (200–400 KB/s)** without freezing the UI, strictly separate I/O, parsing, and rendering:

```text
[OpenOCD / ST-LINK_gdbserver (TCP)]
               │
               ▼ (Raw TCP Byte Stream)
┌──────────────────────────────────────────┐
│  Backend / Worker Thread (Node.js)       │
│  1. TCP Client (Auto-reconnect)          │
│  2. Optional Raw Recorder (.swo file)    │
│  3. Optional TPIU 16-byte Deformatter    │
│  4. ARM CoreSight ITM/DWT State Machine  │
│  5. Batching Queue (flush every 16ms)    │
└──────────────────────────────────────────┘
               │
               ▼ (Batched Binary/JSON Frames via IPC or WebSocket)
┌──────────────────────────────────────────┐
│  Frontend UI (React + 60 FPS Render)     │
│  - Ring Buffers (bounded memory)         │
│  - Multi-Port Console | Live Plotter     │
│  - DWT Profiler | Raw Hex Inspector      │
└──────────────────────────────────────────┘
```

**Critical Performance Rule:** Never emit one IPC/WebSocket event per ITM packet. Accumulate decoded packets in the backend and flush them to the UI in **16ms (60Hz) batches**.

---

## 4. ARM CoreSight Protocol Engine (Exact Requirements)
Implement a resilient, byte-by-byte streaming state machine in TypeScript (`src/core/itmDecoder.ts`) compliant with the **ARMv7-M / ARMv8-M CoreSight ITM & DWT** specification.

### 4.1 Optional TPIU Deformatter
- Provide a toggleable **TPIU Formatter Bypass/Strip** option. If the target has `TPI->FFCR` formatter enabled, strip the 16-byte TPIU frames (15 data bytes + 1 auxiliary LSB byte) before feeding the ITM decoder.

### 4.2 ITM & DWT Packet Decoding
Handle all packet types cleanly and recover gracefully from mid-stream connections:
1. **Synchronization Packets:** Sequence of at least 47 zero bits (`0x00` x 5+) followed by `0x80`. Use this to reset parser state and track sync health.
2. **Overflow Packet (`0x70`):** Increment the UI overflow counter and log an overflow marker so the user knows the SWO baud rate was saturated.
3. **Local Timestamps (LTS1 / LTS2) & Global Timestamps (GTS1 / GTS2):** Parse variable-length continuation bytes (up to 4 bytes where bit 7 = `1`) to reconstruct relative/absolute cycle timestamps.
4. **Software Source Packets (ITM Stimulus Ports `0–31`):**
   - Header: bit `2` == `0`, bits `[7:3]` = Port (`0–31`), bits `[1:0]` = Payload size (`01` = 1B, `10` = 2B, `11` = 4B).
5. **Hardware Source Packets (DWT):**
   - Header: bit `2` == `1`, bits `[7:3]` = Discriminator (`DWT` packet type), bits `[1:0]` = Payload size.
   - **Event Counter (`Discrim = 0`):** 1-byte payload (CPI, EXC, SLEEP, LSU, FOLD, CYC overflow flags).
   - **Exception Trace (`Discrim = 1`):** 2-byte payload -> `ExceptionNumber` (bits `[8:0]`) and `Function` (`1` = Enter, `2` = Exit, `3` = Return).
   - **PC Sampling (`Discrim = 2`):** 1-byte (`0x00` = Sleep) or 4-byte (`PC` address).
   - **Data Trace (`Discrim = 8..23`):** Comparator `0–3` matched PC, Address offset, or Data Value (Read/Write).

---

## 5. Feature Requirements (Maximum Observability)

### 5.1 Connection Manager & Debug Server Helper
- **TCP Client:** Configurable Host (default `127.0.0.1`), Port (default `3443` / `61235`), auto-reconnect with backoff, connect/disconnect toggle, and connection status indicator.
- **Connection Profiles:** Save/load JSON profiles (Host, Port, CPU Clock, SWO Baud, Port mappings, ELF path).
- **Command Generator Modal:** User enters STM32 family, HCLK (MHz), and target SWO Baud -> app generates ready-to-copy CLI commands for **OpenOCD** and **ST-LINK_gdbserver** (auto-calculating the `-b` prescaler).

### 5.2 Multi-Port Console (ITM Ports 0–31)
- **Port 0 (Default `printf` Terminal):** Virtualized scrolling, ANSI escape color code rendering, auto-scroll lock, timestamps (host arrival or ITM delta), line-ending normalization (`\r\n` / `\n`).
- **Port Routing:** Filter, color-code, or split Ports `0–31` into separate tabs or unified interleaved log view.
- **Search & Export:** Real-time regex/substring filtering, clear buffer, export to `.txt` or `.csv`.

### 5.3 Real-Time Oscilloscope / Variable Plotter
- **Data Sources:**
  - Any ITM Stimulus Port (`1–31`) configured with a data type (`uint8`, `int8`, `uint16`, `int16`, `uint32`, `int32`, `float32`), endianness (default little-endian), and optional linear scaling (`y = mx + b`) + unit label.
  - **DWT Data Trace** comparators (`0–3`) for plotting memory reads/writes with zero firmware code.
- **Oscilloscope Controls:** Multi-channel overlay or stacked subplots, pause/resume, zoom/pan, delta measurement cursors (`Δt`, `Δy`), min/max/avg/RMS live stats, and CSV export.

### 5.4 Zero-Overhead Hardware Profiler (DWT + ELF Symbol Resolver)
- **ELF Loader:** Allow the user to select their compiled `.elf` file (with file-watcher auto-reload on rebuild). Parse the ELF symbol table (`.symtab` / `.strtab`) directly in Node.js (no external `arm-none-eabi-nm` required) to map 32-bit addresses to function/variable names.
- **Interrupt / Exception Profiler (from DWT Exception Trace):**
  - Live table of active IRQs/Exceptions (SysTick, PendSV, HardFault, IRQ0..N) with hit count, min/avg/max execution time, and estimated CPU %.
  - Timeline/Gantt strip showing interrupt nesting and preemption.
- **CPU Hotspot Profiler (from DWT PC Sampling):**
  - Aggregates periodic PC samples against ELF function ranges to display a live "Top Functions by CPU %" bar chart and table—**zero instrumentation code on the STM32**.

### 5.5 Link & Protocol Diagnostics (Debugging SWO Itself)
- **Raw Hex / ASCII Inspector:** Toggleable live hex dump of incoming TCP bytes alongside decoded packet annotations.
- **Health Metrics Bar:** Live throughput (`KB/s`), packet rate (`pkt/s`), **ITM Overflow count**, **Sync loss count**, and a heuristic **Baud Rate Mismatch Warning** (triggers if sustained invalid headers / high noise without valid ITM frames are detected).

### 5.6 Session Recording & Offline Replay
- **Record:** Stream raw incoming TCP bytes directly to a `.swo` binary file on disk.
- **Replay:** Open any `.swo` file as a virtual data source with playback speed controls (`0.25x`, `1x`, `4x`, `Instant`) so users can analyze captures offline.

---

## 6. Project Directory Structure
```text
stm32-swo-viewer/
├── electron/                 # Electron Main & Preload scripts
│   ├── main.ts
│   ├── preload.ts
│   └── electron-builder.yml  # Linux (AppImage/deb) & Windows (NSIS/portable) config
├── server/                   # Standalone Node.js WebSocket-to-TCP bridge (Browser mode)
│   └── index.ts
├── src/
│   ├── core/                 # Shared, zero-DOM protocol & ELF logic (runs in Node/Worker)
│   │   ├── itmDecoder.ts     # ARM CoreSight ITM/DWT state machine
│   │   ├── tpiuDeformatter.ts
│   │   ├── elfParser.ts      # Pure TS ELF32 symbol table parser
│   │   └── tcpClient.ts      # Reconnecting TCP client + file recorder/replayer
│   ├── ui/                   # React Frontend
│   │   ├── components/       # Console, Plotter, DWTProfiler, RawHex, ConnectionBar
│   │   ├── store/            # Zustand stores + bounded ring buffers
│   │   └── transport/        # Unified adapter (auto-selects Electron IPC or WebSocket)
│   └── App.tsx
├── tools/
│   └── mock-swo-server.ts    # Simulated STM32 SWO TCP server for testing
└── package.json
```

---

## 7. Phased Implementation Plan
Execute the build in the following order, verifying each phase before moving to the next:

- **Phase 1 (Foundation & Mock Server):**
  - Scaffold Vite + React + TypeScript + Tailwind + Node.js WS bridge.
  - Implement `tools/mock-swo-server.ts` (TCP server on `:3443` emitting realistic ITM Port 0 ANSI logs, ITM Port 1/2 `float32` sine/cosine waves at 1 kHz, DWT Exception Enter/Exit events, DWT PC samples, and occasional `0x70` overflows).
  - Implement `itmDecoder.ts` + unit tests covering all packet types, split-chunk boundaries, and resync recovery.
- **Phase 2 (Core UI & Diagnostics):**
  - Build the Connection Bar, Command Generator modal, Virtualized Multi-Port Console, and Raw Hex Inspector with health metrics.
- **Phase 3 (Plotter, DWT Profiler & ELF):**
  - Integrate `uPlot` real-time oscilloscope for ITM Ports 1–31 & DWT Data Trace.
  - Implement `elfParser.ts` + DWT Interrupt Profiler & PC Sampling Hotspot view.
  - Add `.swo` binary Record & Replay.
- **Phase 4 (Electron Packaging):**
  - Wire Electron Main/Preload IPC to the same `src/core` engine.
  - Configure `electron-builder` for Linux (`AppImage`, `deb`) and Windows (`nsis`, `portable`).

---

## 8. Verification & Acceptance Criteria
1. **Mock Server Stress Test:** Running `mock-swo-server.ts` at 200 KB/s must maintain >= 55 FPS in the UI with stable memory usage (no unbounded array growth).
2. **Protocol Unit Tests:** `itmDecoder.ts` must pass Vitest suites testing: 1/2/4-byte stimulus packets, packets split across arbitrary TCP chunk boundaries, sync recovery after garbage bytes, overflow detection, and DWT exception/PC/data packets.
3. **Dual-Mode Parity:** `npm run dev:web` (browser via WebSocket) and `npm run dev:electron` (desktop via IPC) must expose identical features through the unified `src/ui/transport/` interface.