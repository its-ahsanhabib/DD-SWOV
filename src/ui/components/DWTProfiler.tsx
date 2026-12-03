import { useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useApp } from '../store/appStore';
import { data } from '../store/dataStore';
import { transport } from '../transport';
import { useFrameTick } from '../lib/useFrameTick';
import { exceptionName } from '../../core/exceptions';
import { EVENT_FLAGS } from '../../core/itmDecoder';
import { fmtDuration, hex32 } from '../lib/format';
import { GanttStrip } from './GanttStrip';
import { Button } from './ui';

function Panel({ title, actions, children, className = '' }: { title: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`flex min-h-0 flex-col rounded border border-slate-800 bg-slate-900/40 ${className}`}>
      <header className="flex items-center gap-2 border-b border-slate-800 px-2 py-1">
        <h3 className="text-xs font-semibold text-slate-300">{title}</h3>
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}

function ExceptionTable() {
  const profile = useApp((s) => s.profile);
  const elf = useApp((s) => s.elf);
  const rows = profile?.exc ?? [];
  const active = new Set(profile?.activeStack ?? []);
  return (
    <Panel
      title={profile?.excSource === 'markers' ? 'Interrupts / exceptions (software ISR markers)' : 'Interrupts / exceptions (DWT exception trace)'}
      actions={
        <>
          {profile?.excSource === 'markers' && (
            <span
              className="rounded border border-emerald-700 bg-emerald-950/60 px-1.5 text-[10px] text-emerald-300"
              title="Timing comes from firmware markers that wait for room in the ITM FIFO: no interrupt event is dropped."
            >
              lossless
            </span>
          )}
          {profile?.excSource === 'hardware' && profile.excOverflows > 0 && (
            <span
              className="rounded border border-amber-700 bg-amber-950/60 px-1.5 text-[10px] text-amber-300"
              title="Hardware exception trace cannot wait for the SWO link, so ITM overflows drop interrupt events and these counts and times are incomplete. Use software ISR markers (Settings › ISR markers) for lossless timing."
            >
              incomplete · {profile.excOverflows.toLocaleString()} overflows
            </span>
          )}
          {profile && profile.markerRejected > 0 && (
            <span className="rounded border border-rose-700 bg-rose-950/60 px-1.5 text-[10px] text-rose-300" title="Words on the ISR marker port that are not valid markers">
              {profile.markerRejected.toLocaleString()} bad markers
            </span>
          )}
          {profile && profile.markerGlitches > 0 && (
            <span
              className="rounded border border-rose-700 bg-rose-950/60 px-1.5 text-[10px] text-rose-300"
              title="ISR markers dropped because they were out of order or contradicted the ITM timestamps: the SWO byte stream was damaged or lost between the target and the viewer (probe / USB / debug server). Figures around these points are incomplete."
            >
              {profile.markerGlitches.toLocaleString()} stream glitches
            </span>
          )}
          {profile && <span className="text-[10px] text-slate-500">window {fmtDuration(profile.excElapsed)}</span>}
          <Button variant="ghost" onClick={() => transport.send({ cmd: 'resetStats', target: 'exc' })}>
            Reset
          </Button>
        </>
      }
    >
      <table className="w-full font-mono text-[11px]">
        <thead className="sticky top-0 bg-slate-900 text-slate-500">
          <tr className="text-left">
            <th className="px-2 py-1 font-normal">exception</th>
            <th className="px-2 text-right font-normal">#</th>
            <th className="px-2 text-right font-normal">hits</th>
            <th className="px-2 text-right font-normal">min</th>
            <th className="px-2 text-right font-normal">avg</th>
            <th className="px-2 text-right font-normal">max</th>
            <th className="px-2 text-right font-normal">CPU</th>
            <th className="w-24 px-2 font-normal" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.exc} className="border-t border-slate-800/50 hover:bg-slate-800/30">
              <td className="px-2 py-0.5">
                {active.has(r.exc) && <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400" title="active" />}
                {exceptionName(r.exc, elf?.vectors)}
              </td>
              <td className="px-2 text-right text-slate-500">{r.exc}</td>
              <td className="px-2 text-right">{r.count.toLocaleString()}</td>
              <td className="px-2 text-right">{fmtDuration(r.minDur)}</td>
              <td className="px-2 text-right">{fmtDuration(r.avgDur)}</td>
              <td className={`px-2 text-right ${r.maxDur > 5 * r.avgDur && r.count > 10 ? 'text-amber-300' : ''}`}>{fmtDuration(r.maxDur)}</td>
              <td className="px-2 text-right">{r.cpuPct.toFixed(2)}%</td>
              <td className="px-2">
                <div className="h-1.5 rounded bg-slate-800">
                  <div className="h-1.5 rounded bg-sky-500" style={{ width: `${Math.min(100, r.cpuPct * 2)}%` }} />
                </div>
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="px-2 py-4 text-center text-slate-600">
                No exception trace packets yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Panel>
  );
}

function Hotspots() {
  const profile = useApp((s) => s.profile);
  const elf = useApp((s) => s.elf);
  const set = useApp((s) => s.set);
  const pc = profile?.pc;
  const max = pc?.rows[0]?.pct ?? 1;
  return (
    <Panel
      title="CPU hotspots (DWT PC sampling)"
      actions={
        <>
          {pc && (
            <span className="text-[10px] text-slate-500">
              {pc.total.toLocaleString()} samples · sleep {pc.sleepPct.toFixed(1)}%
              {pc.total > 0 && pc.unresolved > 0 ? ` · unresolved ${((100 * pc.unresolved) / pc.total).toFixed(1)}%` : ''}
            </span>
          )}
          <Button variant="ghost" onClick={() => transport.send({ cmd: 'resetStats', target: 'pc' })}>
            Reset
          </Button>
        </>
      }
    >
      {!elf && (
        <div className="m-2 rounded border border-amber-900/60 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-200">
          Load your firmware <b>.elf</b> to resolve PC samples to function names.{' '}
          <button className="underline" onClick={() => set({ modal: 'elf' })}>
            Load ELF…
          </button>
        </div>
      )}
      <table className="w-full font-mono text-[11px]">
        <tbody>
          {(pc?.rows ?? []).map((r) => (
            <tr key={r.name} className="border-t border-slate-800/50">
              <td className="w-1/2 truncate px-2 py-0.5" title={hex32(r.addr)}>
                {r.name}
              </td>
              <td className="px-2">
                <div className="h-2.5 rounded bg-slate-800">
                  <div className="h-2.5 rounded bg-gradient-to-r from-orange-500 to-rose-500" style={{ width: `${(100 * r.pct) / max}%` }} />
                </div>
              </td>
              <td className="w-16 px-2 text-right">{r.pct.toFixed(1)}%</td>
              <td className="w-20 px-2 text-right text-slate-500">{r.count.toLocaleString()}</td>
            </tr>
          ))}
          {(!pc || pc.rows.length === 0) && (
            <tr>
              <td className="px-2 py-4 text-center text-slate-600">No PC samples yet (enable DWT_CTRL.PCSAMPLENA).</td>
            </tr>
          )}
        </tbody>
      </table>
    </Panel>
  );
}

function EventCounters() {
  const profile = useApp((s) => s.profile);
  const ev = profile?.events ?? [0, 0, 0, 0, 0, 0];
  return (
    <div className="flex flex-wrap gap-3 px-2 py-1 font-mono text-[11px]">
      <span className="text-slate-500">DWT counter overflows:</span>
      {EVENT_FLAGS.map((f, i) => (
        <span key={f} title={`${f}CNT wrapped (each packet = 256 events)`}>
          <span className="text-slate-500">{f}</span> {ev[i].toLocaleString()}
        </span>
      ))}
    </div>
  );
}

function DataTraceLog() {
  useFrameTick(() => data.dwtVersion, true, 100);
  const ring = data.dwtLog;
  const parentRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const count = ring.length;
  const v = useVirtualizer({ count, getScrollElement: () => parentRef.current, estimateSize: () => 17, overscan: 10 });
  if (follow && parentRef.current) {
    const el = parentRef.current;
    queueMicrotask(() => (el.scrollTop = el.scrollHeight));
  }
  return (
    <Panel
      title="DWT data trace"
      actions={
        <>
          <Button variant={follow ? 'active' : 'ghost'} onClick={() => setFollow(!follow)}>
            Follow
          </Button>
          <Button variant="ghost" onClick={() => (data.dwtLog.clear(), data.dwtVersion++)}>
            Clear
          </Button>
        </>
      }
    >
      <div ref={parentRef} className="h-full overflow-auto font-mono text-[11px]">
        <div style={{ height: v.getTotalSize(), position: 'relative' }}>
          {v.getVirtualItems().map((it) => {
            const e = ring.get(it.index);
            const kind = e.k === 'val' ? (e.w ? 'WRITE' : 'READ ') : e.k === 'pc' ? 'PC   ' : 'ADDR ';
            return (
              <div key={it.key} className="absolute left-0 right-0 flex gap-3 px-2" style={{ transform: `translateY(${it.start}px)`, height: 17 }}>
                <span className="w-24 text-right text-slate-500">{e.t.toFixed(6)}</span>
                <span className="text-violet-300">CMP{e.c}</span>
                <span className={e.w ? 'text-rose-300' : 'text-sky-300'}>{kind}</span>
                <span>{e.k === 'addr' ? `+0x${e.v.toString(16).padStart(4, '0')}` : hex32(e.v)}</span>
                {e.k === 'val' && <span className="text-slate-400">({e.v})</span>}
                {e.sym && <span className="text-emerald-300">{e.sym}</span>}
              </div>
            );
          })}
        </div>
        {count === 0 && <div className="p-4 text-center text-slate-600">No data trace packets (configure DWT comparators / FUNCTION).</div>}
      </div>
    </Panel>
  );
}

export function DWTProfiler() {
  return (
    <div className="grid h-full grid-cols-2 grid-rows-[minmax(180px,38%)_1fr_auto] gap-2 p-2">
      <div className="col-span-2 min-h-0 rounded border border-slate-800 bg-slate-900/40">
        <GanttStrip />
      </div>
      <ExceptionTable />
      <div className="grid min-h-0 grid-rows-2 gap-2">
        <Hotspots />
        <DataTraceLog />
      </div>
      <div className="col-span-2 rounded border border-slate-800 bg-slate-900/40">
        <EventCounters />
      </div>
    </div>
  );
}
