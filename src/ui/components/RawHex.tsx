import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useApp } from '../store/appStore';
import { data } from '../store/dataStore';
import type { PacketNote } from '../../core/protocol';
import { useFrameTick } from '../lib/useFrameTick';
import { Button } from './ui';

const ROW_H = 18;
const CAT_STYLE: Record<string, string> = {
  stim: 'text-sky-300',
  hw: 'text-violet-300',
  ts: 'text-slate-500',
  sync: 'text-emerald-300',
  err: 'text-rose-400 bg-rose-950/60',
  ext: 'text-amber-300',
};

/** Index of the first note with o + n > offset (notes are ordered by offset). */
function firstNoteEndingAfter(offset: number): number {
  const ring = data.notes;
  let lo = 0;
  let hi = ring.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const n = ring.get(mid);
    if (n.o + n.n <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function HexRowView({ o, bytes }: { o: number; bytes: Uint8Array }) {
  const ring = data.notes;
  const cats: (string | undefined)[] = new Array(bytes.length);
  const starts: PacketNote[] = [];
  for (let i = firstNoteEndingAfter(o); i < ring.length; i++) {
    const n = ring.get(i);
    if (n.o >= o + bytes.length) break;
    for (let k = Math.max(n.o, o); k < Math.min(n.o + n.n, o + bytes.length); k++) cats[k - o] = n.c;
    if (n.o >= o) starts.push(n);
  }
  const hexCells: ReactNode[] = [];
  for (let i = 0; i < 16; i++) {
    const b = bytes[i];
    hexCells.push(
      <span key={i} className={`${i === 8 ? 'ml-2' : ''} ${b === undefined ? '' : (CAT_STYLE[cats[i] ?? ''] ?? 'text-slate-400')}`}>
        {b === undefined ? '  ' : b.toString(16).padStart(2, '0')}
      </span>,
    );
  }
  let ascii = '';
  for (let i = 0; i < bytes.length; i++) ascii += bytes[i] >= 0x20 && bytes[i] < 0x7f ? String.fromCharCode(bytes[i]) : '·';
  return (
    <div className="flex gap-4 whitespace-pre px-2 hover:bg-slate-800/40">
      <span className="text-slate-600">{o.toString(16).padStart(8, '0')}</span>
      <span className="flex gap-[0.45em]">{hexCells}</span>
      <span className="w-[16ch] text-slate-500">{ascii}</span>
      <span className="truncate text-slate-400">
        {starts.map((n, i) => (
          <span key={i} className={`mr-3 ${CAT_STYLE[n.c] ?? ''}`}>
            {n.d}
          </span>
        ))}
      </span>
    </div>
  );
}

export function RawHex() {
  const rawCapture = useApp((s) => s.rawCapture);
  const set = useApp((s) => s.set);
  const [paused, setPaused] = useState(false);
  const [follow, setFollow] = useState(true);
  useFrameTick(() => data.hexVersion, true, 50);

  const rows = data.hexRows;
  const parentRef = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => ROW_H, overscan: 20 });

  useLayoutEffect(() => {
    if (follow && parentRef.current) parentRef.current.scrollTop = parentRef.current.scrollHeight;
  });

  const togglePause = () => {
    data.hexPaused = !paused;
    setPaused(!paused);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-2 py-1.5">
        <Button variant={rawCapture ? 'active' : 'primary'} onClick={() => set({ rawCapture: !rawCapture })}>
          {rawCapture ? '● Capturing' : 'Start capture'}
        </Button>
        <Button onClick={togglePause} disabled={!rawCapture}>
          {paused ? '▶ Resume' : '⏸ Pause'}
        </Button>
        <Button variant={follow ? 'active' : 'default'} onClick={() => setFollow(!follow)}>
          Follow
        </Button>
        <Button onClick={() => data.clearHex()}>Clear</Button>
        <div className="flex gap-3 text-[11px]">
          {Object.entries({ stim: 'stimulus', hw: 'DWT', ts: 'timestamp', sync: 'sync', ext: 'extension', err: 'overflow / invalid' }).map(([k, label]) => (
            <span key={k} className={CAT_STYLE[k]}>
              ■ {label}
            </span>
          ))}
        </div>
        <span className="ml-auto text-[10px] text-slate-500">
          Shows the ITM byte stream (after TPIU deformatting) · capped at 2 KB per 16 ms batch · {rows.length.toLocaleString()} rows
        </span>
      </div>
      <div ref={parentRef} className="flex-1 overflow-auto bg-slate-950 font-mono text-[12px] leading-[18px]" onWheel={() => setFollow(false)}>
        {!rawCapture && rows.length === 0 && (
          <div className="p-6 text-center text-xs text-slate-600">Raw capture is off (it costs bandwidth between engine and UI). Click “Start capture”.</div>
        )}
        <div style={{ height: v.getTotalSize(), position: 'relative' }}>
          {v.getVirtualItems().map((it) => {
            const r = rows.get(it.index);
            return (
              <div key={it.key} style={{ position: 'absolute', top: 0, left: 0, right: 0, transform: `translateY(${it.start}px)`, height: ROW_H }}>
                <HexRowView o={r.o} bytes={r.bytes} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
