import { useApp } from '../store/appStore';
import { transport } from '../transport';
import { fmtBytes, fmtRate } from '../lib/format';
import { Stat } from './ui';

export function HealthBar() {
  const h = useApp((s) => s.health);
  const rawCapture = useApp((s) => s.rawCapture);
  if (!h) {
    return <div className="border-b border-slate-800 bg-slate-950 px-3 py-1 text-[11px] text-slate-500">No data yet — connect to a SWO TCP server or open a replay.</div>;
  }
  const load = h.linkLoad;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-slate-800 bg-slate-950 px-3 py-1">
      <Stat label="Throughput" value={`${h.kbps.toFixed(1)} KB/s`} />
      <Stat label="Packets" value={`${fmtRate(h.pps)}/s`} />
      <Stat label="Total" value={fmtBytes(h.bytesTotal)} />
      <Stat
        label="Link load"
        value={`${(load * 100).toFixed(0)}%`}
        tone={load > 0.9 ? 'bad' : load > 0.7 ? 'warn' : 'normal'}
        title="Received bytes/s relative to the configured SWO baud (baud/10 bytes/s)"
      />
      <Stat label="Overflows" value={h.overflows} tone={h.overflows ? 'warn' : 'normal'} title="ITM overflow packets: the SWO link could not keep up and data was dropped on the target" />
      {h.gapDetection ? (
        <Stat
          label="Stream gaps"
          value={h.streamGaps ? `${h.streamGaps} (~${h.streamLostMs.toFixed(1)} ms)` : 0}
          tone={h.streamGaps ? 'bad' : 'good'}
          title="Bytes lost between the target and the viewer (debug probe, USB, debug server). The target cannot report these. Found by comparing ISR marker cycle counts with ITM time; steps under 0.5 ms are not detected."
        />
      ) : (
        <Stat label="Stream gaps" value="n/a" title="Needs ISR markers (Settings › ISR markers) and ITM timestamps: losses between the probe and the viewer are otherwise invisible." />
      )}
      {h.tsResidualPerLts !== null && Math.abs(h.tsResidualPerLts) > 0.05 && (
        <Stat
          label="Timestamp drift"
          value={`${h.tsResidualPerLts.toFixed(2)} cyc/pkt`}
          tone="warn"
          title="ITM time drifts against DWT_CYCCNT by this many cycles per timestamp packet. Set Settings › Timestamp correction to the rounded value."
        />
      )}
      <Stat label="Sync loss" value={h.syncLosses} tone={h.syncLosses ? 'warn' : 'normal'} />
      <Stat label="Invalid" value={h.invalid} tone={h.invalid ? 'warn' : 'normal'} title="Bytes that did not form valid ITM packet headers" />
      <Stat label="Sync" value={h.inSync ? 'OK' : 'LOST'} tone={h.inSync ? 'good' : 'bad'} />
      <Stat label="Time" value={h.timeSource === 'itm' ? 'ITM timestamps' : 'host clock'} />
      {h.tpiuAligned !== undefined && <Stat label="TPIU" value={h.tpiuAligned ? 'aligned' : 'waiting for sync'} tone={h.tpiuAligned ? 'good' : 'warn'} />}
      {h.droppedBatches > 0 && <Stat label="UI drops" value={h.droppedBatches} tone="warn" title="Batches dropped because the UI could not keep up" />}
      {h.baudWarning && (
        <span className="rounded bg-amber-900/60 px-2 py-0.5 text-[11px] text-amber-200" title={h.baudWarningReason}>
          ⚠ Possible baud-rate mismatch
        </span>
      )}
      <button className="ml-auto text-[10px] text-slate-500 hover:text-slate-300" onClick={() => transport.send({ cmd: 'resetStats', target: 'health' })}>
        reset counters
      </button>
      {rawCapture && <span className="text-[10px] text-sky-400">● raw capture</span>}
    </div>
  );
}
