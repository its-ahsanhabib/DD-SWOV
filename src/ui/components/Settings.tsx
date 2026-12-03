import { useApp, type PortMode, defaultPorts } from '../store/appStore';
import { data } from '../store/dataStore';
import type { TimeSource } from '../../core/protocol';
import { parseNumber } from '../lib/format';
import { Button, Check, Field, Input, Select } from './ui';
import { FrequencyInput } from './FrequencyInput';

export function Settings() {
  const s = useApp();
  const set = s.set;

  return (
    <div className="h-full overflow-auto p-4">
      <div className="grid max-w-6xl gap-6 lg:grid-cols-[380px_1fr]">
        <div className="flex flex-col gap-6">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">Target & link</h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <Field label="CPU clock (HCLK)" hint="Converts ITM timestamp cycles to seconds. Type a number, then pick its unit.">
                  <FrequencyInput valueHz={s.cpuClockHz} onChange={(hz) => set({ cpuClockHz: hz })} />
                </Field>
              </div>
              <Field label="SWO baud" hint="Used for link-load estimate and real-time replay pacing">
                <Input
                  key={s.swoBaud}
                  defaultValue={s.swoBaud}
                  onBlur={(e) => {
                    const v = parseNumber(e.target.value);
                    if (v > 0) set({ swoBaud: v });
                  }}
                  className="w-full"
                />
              </Field>
              <Field label="Timestamp prescaler" hint="ITM_TCR.TSPrescale (1, 4, 16, 64)">
                <Select value={s.tsPrescale} onChange={(e) => set({ tsPrescale: Number(e.target.value) })} className="w-full">
                  {[1, 4, 16, 64].map((p) => (
                    <option key={p} value={p}>
                      ÷{p}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Timestamp correction" hint="Cycles added per ITM timestamp packet. Cortex-M7: 1 (measured against DWT_CYCCNT). With ISR markers on, the health bar warns if this is off.">
                <Select value={s.ltsBias} onChange={(e) => set({ ltsBias: Number(e.target.value) })} className="w-full">
                  <option value={0}>+0 (raw)</option>
                  <option value={1}>+1 per packet (Cortex-M7)</option>
                </Select>
              </Field>
              <Field label="Time base">
                <Select value={s.timeSource} onChange={(e) => set({ timeSource: e.target.value as TimeSource })} className="w-full">
                  <option value="auto">Auto (ITM if present)</option>
                  <option value="itm">ITM local timestamps</option>
                  <option value="host">Host arrival time</option>
                </Select>
              </Field>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">Protocol</h3>
            <div className="flex flex-col gap-2">
              <Check
                label="TPIU formatter enabled on target (strip 16-byte frames)"
                checked={s.tpiu}
                onChange={(v) => set({ tpiu: v })}
                title="Enable when TPI->FFCR.EnFCont = 1 (FFCR = 0x102). Most SWO setups bypass the formatter (FFCR = 0x100)."
              />
              <div className="ml-6 flex items-center gap-3">
                <Field label="ITM trace ID">
                  <Input type="number" className="w-16" value={s.tpiuStreamId} min={1} max={126} onChange={(e) => set({ tpiuStreamId: Number(e.target.value) })} disabled={!s.tpiu} />
                </Field>
                <Check label="Assume aligned (no sync packets)" checked={s.tpiuAssumeAligned} onChange={(v) => set({ tpiuAssumeAligned: v })} />
              </div>
              <Check
                label="Strict sync (drop data after an invalid header until a sync packet)"
                checked={s.strictSync}
                onChange={(v) => set({ strictSync: v })}
                title="Needs periodic sync packets (DWT_CTRL.SYNCTAP + ITM_TCR.SYNCENA). Lenient mode re-locks after 8 valid packets."
              />
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">ISR markers (lossless interrupt timing)</h3>
            <div className="flex flex-col gap-2">
              <Check
                label="Interrupt timing from software markers"
                checked={s.isrMarkerPort >= 0}
                onChange={(v) => set({ isrMarkerPort: v ? 31 : -1 })}
                title="Firmware calls SWO_ISR_ENTER() / SWO_ISR_EXIT() from firmware/swo_trace.h. Unlike hardware exception trace, markers wait for room in the ITM FIFO, so no interrupt event is ever lost."
              />
              <div className="ml-6 flex items-center gap-3">
                <Field label="Marker stimulus port">
                  <Select
                    value={s.isrMarkerPort >= 0 ? s.isrMarkerPort : 31}
                    onChange={(e) => set({ isrMarkerPort: Number(e.target.value) })}
                    disabled={s.isrMarkerPort < 0}
                    className="w-20"
                  >
                    {Array.from({ length: 32 }, (_, i) => (
                      <option key={i} value={i}>
                        P{i}
                      </option>
                    ))}
                  </Select>
                </Field>
                <span className="text-[11px] leading-snug text-slate-500">
                  Must match SWO_TRACE_ISR_PORT in the firmware. This port is reserved for markers: its data is not shown in the console or plots.
                </span>
              </div>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">Buffers (bounded memory)</h3>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Console lines">
                <Select
                  value={s.consoleCapacity}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    set({ consoleCapacity: v });
                    data.setConsoleCapacity(v);
                  }}
                  className="w-full"
                >
                  {[50_000, 100_000, 250_000, 500_000, 1_000_000].map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString()}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Points per plot channel">
                <Select
                  value={s.plotCapacity}
                  onChange={(e) => {
                    set({ plotCapacity: Number(e.target.value) });
                    data.channels.clear();
                  }}
                  className="w-full"
                >
                  {[65_536, 131_072, 262_144, 524_288, 1_048_576].map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString()}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </section>
        </div>

        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-200">ITM stimulus ports</h3>
            <span className="text-[11px] text-slate-500">text → console · data → plotter (configure type in Plotter › Channels) · off → ignored</span>
            <Button className="ml-auto" variant="ghost" onClick={() => set({ ports: defaultPorts() })}>
              Reset
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-x-6 xl:grid-cols-2">
            {s.ports.map((p, i) => (
              <div key={i} className="flex items-center gap-2 border-b border-slate-800/60 py-1">
                <span className="w-8 font-mono text-[11px] text-slate-500">P{i}</span>
                <input type="color" value={p.color} onChange={(e) => s.setPort(i, { color: e.target.value })} className="h-5 w-6 cursor-pointer bg-transparent" />
                <Input className="flex-1" value={p.label} onChange={(e) => s.setPort(i, { label: e.target.value })} />
                <Select value={p.mode} onChange={(e) => s.setPort(i, { mode: e.target.value as PortMode })}>
                  <option value="text">text</option>
                  <option value="data">data</option>
                  <option value="off">off</option>
                </Select>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
