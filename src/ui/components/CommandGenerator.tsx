import { useMemo, useState } from 'react';
import { FAMILIES, generateCommands, type GenInput } from '../../core/commandGen';
import { useApp } from '../store/appStore';
import { Button, Check, CopyBlock, Field, Input, Modal, Select } from './ui';

type Tab = 'openocd' | 'openocdLegacy' | 'stlink' | 'mww' | 'c';

export function CommandGenerator({ onClose }: { onClose: () => void }) {
  const set = useApp((s) => s.set);
  const cpu = useApp((s) => s.cpuClockHz);
  const port = useApp((s) => s.port);
  const [input, setInput] = useState<GenInput>({
    familyId: 'f4',
    hclkMHz: cpu / 1e6,
    baud: 2_000_000,
    tcpPort: port || 3443,
    formatter: false,
    timestamps: true,
    tsPrescale: 0,
    excTrace: true,
    pcSampling: true,
    pcRateHz: 5000,
    syncPackets: true,
    portMask: 0xffffffff,
  });
  const [traceClk, setTraceClk] = useState('');
  const [tab, setTab] = useState<Tab>('openocd');
  const up = (p: Partial<GenInput>) => setInput((s) => ({ ...s, ...p }));
  const out = useMemo(() => generateCommands({ ...input, traceClkMHz: traceClk ? Number(traceClk) : undefined }), [input, traceClk]);

  const apply = () => {
    set({
      cpuClockHz: Math.round(input.hclkMHz * 1e6),
      swoBaud: Math.round(out.actualBaud),
      port: input.tcpPort,
      tpiu: input.formatter,
      tsPrescale: [1, 4, 16, 64][input.tsPrescale],
    });
    onClose();
  };

  const tabs: [Tab, string][] = [
    ['openocd', 'OpenOCD ≥ 0.12'],
    ['openocdLegacy', 'OpenOCD ≤ 0.11'],
    ['stlink', 'ST-LINK_gdbserver'],
    ['mww', 'Register writes'],
    ['c', 'C init snippet'],
  ];
  const text = { openocd: out.openocd, openocdLegacy: out.openocdLegacy, stlink: out.stlink, mww: out.mww, c: out.cSnippet }[tab];

  return (
    <Modal title="Debug server command generator" onClose={onClose} width="max-w-5xl">
      <div className="grid gap-4 md:grid-cols-[300px_1fr]">
        <div className="flex flex-col gap-3">
          <Field label="STM32 family">
            <Select className="w-full" value={input.familyId} onChange={(e) => up({ familyId: e.target.value })}>
              {FAMILIES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label} ({f.core})
                </option>
              ))}
            </Select>
          </Field>
          <div className="text-[10px] text-slate-500">Cortex-M0/M0+ parts (F0, G0, L0, C0) have no ITM/SWO.</div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="HCLK (MHz)">
              <Input className="w-full" type="number" step="any" value={input.hclkMHz} onChange={(e) => up({ hclkMHz: Number(e.target.value) })} />
            </Field>
            <Field label="Trace clk (MHz)" hint="Leave empty when TRACECLK = HCLK">
              <Input className="w-full" type="number" step="any" placeholder="= HCLK" value={traceClk} onChange={(e) => setTraceClk(e.target.value)} />
            </Field>
            <Field label="SWO baud">
              <Input className="w-full" type="number" value={input.baud} onChange={(e) => up({ baud: Number(e.target.value) })} />
            </Field>
            <Field label="TCP port">
              <Input className="w-full" type="number" value={input.tcpPort} onChange={(e) => up({ tcpPort: Number(e.target.value) })} />
            </Field>
          </div>
          <div className="rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] leading-relaxed">
            <div>
              prescaler (ACPR) = <span className="text-emerald-300">{out.prescaler}</span> · divider = {out.divider}
            </div>
            <div>
              actual baud = <span className="text-emerald-300">{Math.round(out.actualBaud).toLocaleString()}</span>{' '}
              <span className={Math.abs(out.errorPct) > 3 ? 'text-rose-400' : 'text-slate-500'}>({out.errorPct >= 0 ? '+' : ''}{out.errorPct.toFixed(2)}%)</span>
            </div>
            {out.pc && (
              <div>
                PC sampling ≈ <span className="text-emerald-300">{Math.round(out.pc.actualHz).toLocaleString()} Hz</span> (CYCTAP={out.pc.cyctap}, POSTPRESET={out.pc.postpreset})
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Check label="ITM local timestamps" checked={input.timestamps} onChange={(v) => up({ timestamps: v })} />
            <Check label="Periodic sync packets" checked={input.syncPackets} onChange={(v) => up({ syncPackets: v })} />
            <Check label="DWT exception trace" checked={input.excTrace} onChange={(v) => up({ excTrace: v })} />
            <div className="flex items-center gap-2">
              <Check label="DWT PC sampling" checked={input.pcSampling} onChange={(v) => up({ pcSampling: v })} />
              <Input className="w-20" type="number" value={input.pcRateHz} disabled={!input.pcSampling} onChange={(e) => up({ pcRateHz: Number(e.target.value) })} />
              <span className="text-[10px] text-slate-500">Hz</span>
            </div>
            <Check label="TPIU formatter (usually off)" checked={input.formatter} onChange={(v) => up({ formatter: v })} />
            <Field label="ITM_TER port mask">
              <Input
                className="w-full font-mono"
                value={'0x' + (input.portMask >>> 0).toString(16).toUpperCase()}
                onChange={(e) => {
                  const v = parseInt(e.target.value.replace(/^0x/i, ''), 16);
                  if (!Number.isNaN(v)) up({ portMask: v >>> 0 });
                }}
              />
            </Field>
          </div>
          <Button variant="primary" onClick={apply}>
            Apply clock / baud / port to this session
          </Button>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap gap-1">
            {tabs.map(([k, label]) => (
              <Button key={k} variant={tab === k ? 'active' : 'ghost'} onClick={() => setTab(k)}>
                {label}
              </Button>
            ))}
          </div>
          <CopyBlock text={text} />
          {out.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-[11px] text-amber-300">
              {out.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          <p className="text-[11px] leading-relaxed text-slate-500">
            All trace configuration is one-time register setup: once enabled, the ITM/DWT hardware streams on its own with no CPU involvement
            beyond the <code>ITM_SendChar</code>/stimulus writes you choose to make. Exception trace and PC sampling need no firmware code at all.
            Flags for ST-LINK_gdbserver vary between STM32CubeIDE releases — check <code>ST-LINK_gdbserver --help</code>.
          </p>
        </div>
      </div>
    </Modal>
  );
}
