import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useApp } from '../store/appStore';
import { data } from '../store/dataStore';
import { useAnimationFrame } from '../lib/useFrameTick';
import { exceptionName } from '../../core/exceptions';
import { fmtDuration } from '../lib/format';
import { Button, Select } from './ui';

const WINDOWS_MS = [0.5, 1, 2, 5, 10, 20, 50, 100, 500, 1000];
const ROW_H = 18;
const LABEL_W = 150;

function excColor(exc: number): string {
  const hue = (exc * 47) % 360;
  return `hsl(${hue} 70% 58%)`;
}

/**
 * Interrupt timeline: one row per exception, bars where the handler was running (self time).
 * Gaps inside a handler's span show preemption by a higher-priority exception.
 */
export function GanttStrip() {
  const windowMs = useApp((s) => s.ganttWindowMs);
  const elf = useApp((s) => s.elf);
  const set = useApp((s) => s.set);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [size, setSize] = useState({ w: 800, h: 160 });
  const lastVer = useRef(-1);
  const frozenEnd = useRef(0);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useAnimationFrame(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    if (!paused) frozenEnd.current = data.latestT;
    const ver = data.ganttVersion * 31 + size.w + size.h + windowMs * 7 + (paused ? 1 : 0) + frozenEnd.current;
    if (ver === lastVer.current) return;
    lastVer.current = ver;

    const dpr = window.devicePixelRatio || 1;
    const W = size.w;
    const H = size.h;
    if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H * dpr)) {
      cv.width = Math.floor(W * dpr);
      cv.height = Math.floor(H * dpr);
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, W, H);

    const end = frozenEnd.current;
    const start = end - windowMs / 1000;
    const plotW = W - LABEL_W;
    const ring = data.gantt;

    // Find segments overlapping [start, end] scanning back from the newest (segments end in order).
    const rows = new Map<number, number>();
    const visible: { e: number; a: number; b: number; d: number }[] = [];
    for (let i = ring.length - 1; i >= 0; i--) {
      const s = ring.get(i);
      if (s.b < start) break;
      if (s.a > end) continue;
      visible.push(s);
    }
    const excs = [...new Set(visible.map((s) => s.e))].sort((x, y) => x - y);
    excs.forEach((e, i) => rows.set(e, i));

    // grid
    ctx.strokeStyle = '#1e293b';
    ctx.fillStyle = '#64748b';
    ctx.font = '10px ui-monospace, monospace';
    ctx.lineWidth = 1;
    const ticks = 10;
    for (let k = 0; k <= ticks; k++) {
      const x = LABEL_W + (k / ticks) * plotW;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H - 14);
      ctx.stroke();
      if (k % 2 === 0) ctx.fillText(`-${fmtDuration(((ticks - k) / ticks) * (windowMs / 1000))}`, x + 2, H - 3);
    }

    excs.forEach((e, i) => {
      const y = 4 + i * ROW_H;
      if (y > H - 20) return;
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(exceptionName(e, elf?.vectors).slice(0, 22), 6, y + 12);
    });

    for (const s of visible) {
      const row = rows.get(s.e)!;
      const y = 4 + row * ROW_H;
      if (y > H - 20) continue;
      const x0 = LABEL_W + ((Math.max(s.a, start) - start) / (end - start)) * plotW;
      const x1 = LABEL_W + ((Math.min(s.b, end) - start) / (end - start)) * plotW;
      ctx.fillStyle = excColor(s.e);
      ctx.globalAlpha = s.d > 0 ? 1 : 0.85;
      ctx.fillRect(x0, y + 2, Math.max(1, x1 - x0), ROW_H - 5);
    }
    ctx.globalAlpha = 1;
    if (visible.length === 0) {
      ctx.fillStyle = '#475569';
      ctx.fillText('No exception trace in this window (enable DWT_CTRL.EXCTRCENA + ITM_TCR.DWTENA)', LABEL_W + 10, 24);
    }
  });

  const onMove = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < LABEL_W) {
      setHover(null);
      return;
    }
    const end = frozenEnd.current;
    const t = end - windowMs / 1000 + ((x - LABEL_W) / (size.w - LABEL_W)) * (windowMs / 1000);
    setHover(`t = ${t.toFixed(6)} s`);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-2 py-1">
        <span className="text-xs font-semibold text-slate-300">Interrupt timeline</span>
        <Select value={windowMs} onChange={(e) => set({ ganttWindowMs: Number(e.target.value) })}>
          {WINDOWS_MS.map((w) => (
            <option key={w} value={w}>
              {w} ms
            </option>
          ))}
        </Select>
        <Button variant={paused ? 'primary' : 'default'} onClick={() => setPaused(!paused)}>
          {paused ? '▶ Live' : '⏸ Freeze'}
        </Button>
        <Button variant="ghost" onClick={() => data.clearGantt()}>
          Clear
        </Button>
        {hover && <span className="font-mono text-[10px] text-slate-500">{hover}</span>}
      </div>
      <div ref={wrapRef} className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} className="absolute inset-0" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      </div>
    </div>
  );
}
