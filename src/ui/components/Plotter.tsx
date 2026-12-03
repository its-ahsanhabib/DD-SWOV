import { useEffect, useRef, useState } from 'react';
import 'uplot/dist/uPlot.min.css';
import { useApp, type ChannelConfig, type DataType } from '../store/appStore';
import { data } from '../store/dataStore';
import { useAnimationFrame } from '../lib/useFrameTick';
import { fmtDuration, fmtNum } from '../lib/format';
import { csvEscape, downloadFile } from '../lib/files';
import { PlotController, valueAt, type ChannelStats, type Cursors } from './plotController';
import { Button, Check, Input, Select } from './ui';

const TYPES: DataType[] = ['float32', 'int32', 'uint32', 'int16', 'uint16', 'int8', 'uint8'];
const WINDOWS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];

function ChannelRow({ ch }: { ch: ChannelConfig }) {
  const setChannel = useApp((s) => s.setChannel);
  const removeChannel = useApp((s) => s.removeChannel);
  const up = (patch: Partial<ChannelConfig>) => setChannel(ch.id, patch);
  return (
    <tr className="border-b border-slate-800/60 align-middle">
      <td className="px-1 py-1">
        <input type="checkbox" className="accent-sky-500" checked={ch.enabled} onChange={(e) => up({ enabled: e.target.checked })} />
      </td>
      <td className="px-1">
        <input type="color" value={ch.color} onChange={(e) => up({ color: e.target.value })} className="h-5 w-6 cursor-pointer bg-transparent" />
      </td>
      <td className="px-1">
        <Input className="w-24" value={ch.name} onChange={(e) => up({ name: e.target.value })} />
      </td>
      <td className="px-1">
        <Select
          value={ch.source.kind === 'itm' ? `itm:${ch.source.port}` : `dwt:${ch.source.comp}`}
          onChange={(e) => {
            const [k, n] = e.target.value.split(':');
            up({ source: k === 'itm' ? { kind: 'itm', port: Number(n) } : { kind: 'dwt', comp: Number(n) } });
          }}
        >
          <optgroup label="ITM stimulus port">
            {Array.from({ length: 32 }, (_, i) => (
              <option key={i} value={`itm:${i}`}>
                ITM {i}
              </option>
            ))}
          </optgroup>
          <optgroup label="DWT data trace">
            {[0, 1, 2, 3].map((c) => (
              <option key={c} value={`dwt:${c}`}>
                DWT comp {c}
              </option>
            ))}
          </optgroup>
        </Select>
      </td>
      <td className="px-1">
        <Select value={ch.type} onChange={(e) => up({ type: e.target.value as DataType })}>
          {TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </Select>
      </td>
      <td className="px-1">
        <Select value={ch.endian} onChange={(e) => up({ endian: e.target.value as 'le' | 'be' })}>
          <option value="le">LE</option>
          <option value="be">BE</option>
        </Select>
      </td>
      <td className="px-1 whitespace-nowrap">
        <Input className="w-16" type="number" step="any" value={ch.scale} onChange={(e) => up({ scale: Number(e.target.value) })} title="y = m·x + b (m)" />
        <span className="mx-0.5 text-slate-500">x+</span>
        <Input className="w-14" type="number" step="any" value={ch.offset} onChange={(e) => up({ offset: Number(e.target.value) })} title="y = m·x + b (b)" />
      </td>
      <td className="px-1">
        <Input className="w-12" value={ch.unit} onChange={(e) => up({ unit: e.target.value })} placeholder="unit" />
      </td>
      <td className="px-1">
        <Button variant="ghost" onClick={() => removeChannel(ch.id)} title="Remove channel">
          ✕
        </Button>
      </td>
    </tr>
  );
}

function StatsTable({ channels, stats, cursors }: { channels: ChannelConfig[]; stats: Map<string, ChannelStats>; cursors: Cursors }) {
  const { a, b } = cursors;
  const both = a != null && b != null;
  return (
    <table className="w-full font-mono text-[11px]">
      <thead className="text-slate-500">
        <tr className="text-left">
          <th className="px-2 font-normal">channel</th>
          <th className="px-2 text-right font-normal">last</th>
          <th className="px-2 text-right font-normal">min</th>
          <th className="px-2 text-right font-normal">max</th>
          <th className="px-2 text-right font-normal">avg</th>
          <th className="px-2 text-right font-normal">rms</th>
          <th className="px-2 text-right font-normal">pts</th>
          {a != null && <th className="px-2 text-right font-normal text-amber-400">@A</th>}
          {b != null && <th className="px-2 text-right font-normal text-cyan-400">@B</th>}
          {both && <th className="px-2 text-right font-normal">Δy</th>}
        </tr>
      </thead>
      <tbody>
        {channels
          .filter((c) => c.enabled)
          .map((c) => {
            const s = stats.get(c.id);
            const va = a != null ? valueAt(c.id, a) : NaN;
            const vb = b != null ? valueAt(c.id, b) : NaN;
            const u = c.unit ? ` ${c.unit}` : '';
            return (
              <tr key={c.id}>
                <td className="px-2" style={{ color: c.color }}>
                  {c.name}
                </td>
                <td className="px-2 text-right">{s ? fmtNum(s.last) + u : '—'}</td>
                <td className="px-2 text-right">{s ? fmtNum(s.min) : '—'}</td>
                <td className="px-2 text-right">{s ? fmtNum(s.max) : '—'}</td>
                <td className="px-2 text-right">{s ? fmtNum(s.avg) : '—'}</td>
                <td className="px-2 text-right">{s ? fmtNum(s.rms) : '—'}</td>
                <td className="px-2 text-right text-slate-500">{s ? s.n : 0}</td>
                {a != null && <td className="px-2 text-right">{fmtNum(va)}</td>}
                {b != null && <td className="px-2 text-right">{fmtNum(vb)}</td>}
                {both && <td className="px-2 text-right">{fmtNum(vb - va)}</td>}
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

export function Plotter() {
  const channels = useApp((s) => s.channels);
  const mode = useApp((s) => s.plotMode);
  const windowSec = useApp((s) => s.plotWindowSec);
  const set = useApp((s) => s.set);
  const addChannel = useApp((s) => s.addChannel);

  const hostRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<PlotController | null>(null);
  const [live, setLive] = useState(true);
  const [measure, setMeasure] = useState(false);
  const [cursors, setCursors] = useState<Cursors>({ a: null, b: null });
  const [statsTick, setStatsTick] = useState(0);
  const [showEditor, setShowEditor] = useState(false);
  const lastVersion = useRef(-1);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ctrl = new PlotController(el, () => setLive(false), (c) => setCursors({ ...c }));
    ctrlRef.current = ctrl;
    const ro = new ResizeObserver(() => ctrl.resize(el.clientWidth, el.clientHeight));
    ro.observe(el);
    ctrl.resize(el.clientWidth, el.clientHeight);
    return () => {
      ro.disconnect();
      ctrl.destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    const ctrl = ctrlRef.current;
    if (!ctrl) return;
    ctrl.windowSec = windowSec;
    ctrl.configure(mode, channels);
    lastVersion.current = -1;
  }, [mode, channels, windowSec]);

  useEffect(() => {
    const ctrl = ctrlRef.current;
    if (ctrl) ctrl.measure = measure;
  }, [measure]);

  // Live redraw: at most once per frame and only when new samples arrived.
  useAnimationFrame(() => {
    const ctrl = ctrlRef.current;
    if (!ctrl || !ctrl.live) return;
    if (data.plotVersion === lastVersion.current) return;
    lastVersion.current = data.plotVersion;
    ctrl.render();
  });

  // Stats panel refresh at 4 Hz.
  useEffect(() => {
    const t = setInterval(() => setStatsTick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, []);

  const toggleLive = () => {
    const ctrl = ctrlRef.current;
    if (!ctrl) return;
    if (ctrl.live) {
      ctrl.pause();
      setLive(false);
    } else {
      ctrl.goLive();
      setLive(true);
    }
  };

  const pan = (dir: number) => {
    const ctrl = ctrlRef.current;
    if (!ctrl) return;
    const u = ctrl.range;
    if (!u) return;
    const w = u[1] - u[0];
    ctrl.setRange(u[0] + dir * w * 0.25, u[1] + dir * w * 0.25);
  };

  const exportCsv = () => {
    const out = ['channel,time_s,value'];
    for (const c of channels) {
      const d = data.channels.get(c.id);
      if (!d) continue;
      const name = csvEscape(c.name);
      for (let i = 0; i < d.buf.length; i++) out.push(`${name},${d.buf.xAt(i).toFixed(9)},${d.buf.yAt(i)}`);
    }
    downloadFile(`swo-plot-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`, out.join('\n') + '\n', 'text/csv');
  };

  const enabled = channels.filter((c) => c.enabled);
  const dt = cursors.a != null && cursors.b != null ? cursors.b - cursors.a : null;
  void statsTick;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-2 py-1.5">
        <Button variant={live ? 'active' : 'primary'} onClick={toggleLive}>
          {live ? '⏸ Pause' : '▶ Resume live'}
        </Button>
        {!live && (
          <>
            <Button onClick={() => pan(-1)}>◀</Button>
            <Button onClick={() => pan(1)}>▶</Button>
          </>
        )}
        <Select value={windowSec} onChange={(e) => set({ plotWindowSec: Number(e.target.value) })} title="Live time window">
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              {w < 1 ? `${w * 1000} ms` : `${w} s`}
            </option>
          ))}
        </Select>
        <Select value={mode} onChange={(e) => set({ plotMode: e.target.value as 'overlay' | 'stacked' })}>
          <option value="overlay">Overlay</option>
          <option value="stacked">Stacked</option>
        </Select>
        <Check label="Measure (click = A/B cursors)" checked={measure} onChange={setMeasure} />
        {(cursors.a != null || cursors.b != null) && (
          <Button variant="ghost" onClick={() => ctrlRef.current?.clearCursors()}>
            clear cursors
          </Button>
        )}
        {dt != null && (
          <span className="font-mono text-[11px] text-slate-300">
            Δt = {fmtDuration(dt)} {dt !== 0 && <span className="text-slate-500">({fmtNum(1 / Math.abs(dt))} Hz)</span>}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-[10px] text-slate-500">wheel = zoom · drag = zoom box · middle-drag = pan · dbl-click = all</span>
          <Button onClick={() => setShowEditor(!showEditor)} variant={showEditor ? 'active' : 'default'}>
            Channels ({enabled.length}/{channels.length})
          </Button>
          <Button onClick={exportCsv}>CSV</Button>
          <Button onClick={() => data.clearPlots()}>Clear</Button>
        </div>
      </div>

      {showEditor && (
        <div className="max-h-64 overflow-auto border-b border-slate-800 bg-slate-900/60 px-2 py-1">
          <table className="text-xs">
            <thead className="text-[10px] uppercase text-slate-500">
              <tr className="text-left">
                <th className="px-1 font-normal">on</th>
                <th className="px-1 font-normal" />
                <th className="px-1 font-normal">name</th>
                <th className="px-1 font-normal">source</th>
                <th className="px-1 font-normal">type</th>
                <th className="px-1 font-normal">endian</th>
                <th className="px-1 font-normal">scale (y = m·x + b)</th>
                <th className="px-1 font-normal">unit</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => (
                <ChannelRow key={c.id} ch={c} />
              ))}
            </tbody>
          </table>
          <div className="mt-1 flex gap-2">
            <Button onClick={() => addChannel({ kind: 'itm', port: firstFreePort(channels) })}>+ ITM channel</Button>
            <Button onClick={() => addChannel({ kind: 'dwt', comp: 0 })}>+ DWT data trace channel</Button>
            <span className="self-center text-[10px] text-slate-500">
              A port used by a plot channel is decoded as numbers instead of console text.
            </span>
          </div>
        </div>
      )}

      <div className="relative min-h-0 flex-1 bg-slate-950">
        <div ref={hostRef} className="absolute inset-0" />
        {enabled.length === 0 && <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-600">No enabled channels — open “Channels” to add one.</div>}
      </div>

      <div className="max-h-40 overflow-auto border-t border-slate-800 bg-slate-900/40 py-1">
        <StatsTable channels={channels} stats={ctrlRef.current?.stats ?? new Map()} cursors={cursors} />
      </div>
    </div>
  );
}

function firstFreePort(channels: ChannelConfig[]): number {
  const used = new Set(channels.filter((c) => c.source.kind === 'itm').map((c) => (c.source.kind === 'itm' ? c.source.port : -1)));
  for (let p = 1; p < 32; p++) if (!used.has(p)) return p;
  return 1;
}
