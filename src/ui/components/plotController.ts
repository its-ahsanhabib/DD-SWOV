/**
 * Imperative uPlot manager for the oscilloscope. Works on the ring buffers directly:
 *  - min/max decimation to ~2 points per horizontal pixel (bounded draw cost at any buffer size)
 *  - overlay mode: channels with independent timestamps merged onto one x axis (k-way merge)
 *  - stacked mode: one synced uPlot per channel
 *  - wheel zoom, middle-drag pan, drag-select zoom, double-click reset, A/B measurement cursors
 */
import uPlot from 'uplot';
import type { ChannelConfig } from '../store/appStore';
import { data } from '../store/dataStore';
import type { SeriesBuffer } from '../store/ringBuffer';

export interface ChannelStats {
  n: number;
  min: number;
  max: number;
  avg: number;
  rms: number;
  last: number;
}

interface Decimated {
  x: number[];
  y: number[];
  stats: ChannelStats;
}

function decimate(buf: SeriesBuffer, t0: number, t1: number, buckets: number): Decimated {
  const w0 = buf.lowerBound(t0);
  const w1 = buf.upperBound(t1);
  const i0 = Math.max(0, w0 - 1); // one point either side so lines reach the plot edges
  const i1 = Math.min(buf.length, w1 + 1);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let sq = 0;
  for (let i = w0; i < w1; i++) {
    const y = buf.yAt(i);
    if (y < min) min = y;
    if (y > max) max = y;
    sum += y;
    sq += y * y;
  }
  const n = w1 - w0;
  const stats: ChannelStats = {
    n,
    min: n ? min : NaN,
    max: n ? max : NaN,
    avg: n ? sum / n : NaN,
    rms: n ? Math.sqrt(sq / n) : NaN,
    last: buf.length ? buf.yAt(buf.length - 1) : NaN,
  };

  const x: number[] = [];
  const y: number[] = [];
  if (i1 - i0 <= buckets * 2) {
    for (let i = i0; i < i1; i++) {
      x.push(buf.xAt(i));
      y.push(buf.yAt(i));
    }
    return { x, y, stats };
  }
  const span = (t1 - t0) / buckets;
  let bucket = -2;
  let minI = -1;
  let maxI = -1;
  const emit = () => {
    if (minI < 0) return;
    const a = Math.min(minI, maxI);
    const b = Math.max(minI, maxI);
    x.push(buf.xAt(a));
    y.push(buf.yAt(a));
    if (b !== a) {
      x.push(buf.xAt(b));
      y.push(buf.yAt(b));
    }
  };
  for (let i = i0; i < i1; i++) {
    const xi = buf.xAt(i);
    const bi = Math.floor((xi - t0) / span);
    if (bi !== bucket) {
      emit();
      bucket = bi;
      minI = maxI = i;
      continue;
    }
    const yi = buf.yAt(i);
    if (yi < buf.yAt(minI)) minI = i;
    if (yi > buf.yAt(maxI)) maxI = i;
  }
  emit();
  return { x, y, stats };
}

/** Merge independently sampled series onto one shared x axis (null where a series has no point). */
function mergeSeries(series: Decimated[]): { x: number[]; ys: (number | null)[][] } {
  const k = series.length;
  const pos = new Array<number>(k).fill(0);
  const x: number[] = [];
  const ys: (number | null)[][] = series.map(() => []);
  for (;;) {
    let best = -1;
    let bx = Infinity;
    for (let s = 0; s < k; s++) {
      const p = pos[s];
      if (p < series[s].x.length && series[s].x[p] < bx) {
        bx = series[s].x[p];
        best = s;
      }
    }
    if (best < 0) break;
    x.push(bx);
    for (let s = 0; s < k; s++) {
      const p = pos[s];
      if (p < series[s].x.length && series[s].x[p] === bx) {
        ys[s].push(series[s].y[p]);
        pos[s]++;
      } else {
        ys[s].push(null);
      }
    }
  }
  return { x, ys };
}

interface PlotInstance {
  u: uPlot;
  channels: ChannelConfig[];
}

export interface Cursors {
  a: number | null;
  b: number | null;
}

const AXIS = { stroke: '#94a3b8', grid: { stroke: '#1e293b', width: 1 }, ticks: { stroke: '#334155', width: 1 }, font: '11px ui-monospace, monospace' };

export class PlotController {
  private plots: PlotInstance[] = [];
  private width = 600;
  private height = 300;
  private mode: 'overlay' | 'stacked' = 'overlay';
  private channels: ChannelConfig[] = [];
  /** current x range when paused / zoomed */
  range: [number, number] | null = null;
  live = true;
  measure = false;
  cursors: Cursors = { a: null, b: null };
  stats = new Map<string, ChannelStats>();
  /** visible time span in live mode, seconds */
  windowSec = 2;
  private guard = false;
  private nextCursor: 'a' | 'b' = 'a';
  private cleanups: (() => void)[] = [];

  constructor(
    private readonly el: HTMLElement,
    private readonly onUserInteract: () => void,
    private readonly onCursors: (c: Cursors) => void,
  ) {}

  destroy(): void {
    for (const c of this.cleanups) c();
    this.cleanups = [];
    for (const p of this.plots) p.u.destroy();
    this.plots = [];
  }

  configure(mode: 'overlay' | 'stacked', channels: ChannelConfig[]): void {
    this.mode = mode;
    this.channels = channels.filter((c) => c.enabled);
    this.rebuild();
  }

  resize(width: number, height: number): void {
    this.width = Math.max(200, width);
    this.height = Math.max(120, height);
    const h = this.plotHeight();
    for (const p of this.plots) p.u.setSize({ width: this.width, height: h });
  }

  private plotHeight(): number {
    const n = Math.max(1, this.plots.length || (this.mode === 'stacked' ? this.channels.length : 1));
    return Math.floor(this.height / n);
  }

  private rebuild(): void {
    this.destroy();
    this.el.innerHTML = '';
    if (this.channels.length === 0) return;
    const groups = this.mode === 'stacked' ? this.channels.map((c) => [c]) : [this.channels];
    const h = Math.floor(this.height / groups.length);
    for (const chs of groups) {
      const div = document.createElement('div');
      this.el.appendChild(div);
      const opts: uPlot.Options = {
        width: this.width,
        height: h,
        pxAlign: 0,
        legend: { show: false },
        scales: { x: { time: false, auto: false }, y: { auto: false } },
        axes: [
          { ...AXIS, size: 34 },
          { ...AXIS, size: 64, label: chs.length === 1 ? `${chs[0].name}${chs[0].unit ? ` [${chs[0].unit}]` : ''}` : undefined, labelSize: 14, labelFont: '11px sans-serif' },
        ],
        series: [{ label: 't (s)' }, ...chs.map((c) => ({ label: c.name, stroke: c.color, width: 1.25, spanGaps: true, points: { show: false } }))],
        cursor: {
          sync: { key: 'swo-plot' },
          drag: { x: true, y: false, setScale: true },
          // Disable uPlot's built-in double-click autoscale; we handle it (full buffer range).
          bind: { dblclick: () => null },
          points: { size: 6 },
        },
        hooks: {
          setScale: [(u, key) => this.onSetScale(u, key)],
          draw: [(u) => this.drawCursors(u)],
        },
      };
      const u = new uPlot(opts, [[], ...chs.map(() => [])] as unknown as uPlot.AlignedData, div);
      this.attachInteractions(u);
      this.plots.push({ u, channels: chs });
    }
    this.render(true);
  }

  private attachInteractions(u: uPlot): void {
    const over = u.over;
    over.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const r = this.currentRange();
        if (!r) return;
        const factor = e.deltaY < 0 ? 0.8 : 1.25;
        const xv = u.posToVal(e.offsetX, 'x');
        this.pauseForInteraction();
        this.setRange(xv - (xv - r[0]) * factor, xv + (r[1] - xv) * factor);
      },
      { passive: false },
    );
    let pan: { x: number; r: [number, number] } | null = null;
    let downX = NaN;
    over.addEventListener('mousedown', (e: MouseEvent) => {
      downX = e.clientX;
      if (e.button === 1) {
        e.preventDefault();
        this.pauseForInteraction();
        const r = this.currentRange();
        if (r) pan = { x: e.clientX, r };
      }
    });
    const onMove = (e: MouseEvent) => {
      if (!pan) return;
      const dx = e.clientX - pan.x;
      const dv = (dx / u.over.clientWidth) * (pan.r[1] - pan.r[0]);
      this.setRange(pan.r[0] - dv, pan.r[1] - dv);
    };
    const onUp = () => {
      pan = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    this.cleanups.push(() => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    });
    over.addEventListener('click', (e: MouseEvent) => {
      if (!this.measure) return;
      if (!(Math.abs(e.clientX - downX) <= 3)) return; // it was a drag-select, not a click
      const xv = u.posToVal(e.offsetX, 'x');
      this.cursors = { ...this.cursors, [this.nextCursor]: xv };
      this.nextCursor = this.nextCursor === 'a' ? 'b' : 'a';
      this.onCursors(this.cursors);
      for (const p of this.plots) p.u.redraw(false);
    });
    over.addEventListener('dblclick', () => {
      this.pauseForInteraction();
      const full = this.fullRange();
      if (full) this.setRange(full[0], full[1]);
    });
  }

  private pauseForInteraction(): void {
    if (this.live) {
      this.range = this.currentRange();
      this.live = false;
      this.onUserInteract();
    }
  }

  clearCursors(): void {
    this.cursors = { a: null, b: null };
    this.nextCursor = 'a';
    this.onCursors(this.cursors);
    for (const p of this.plots) p.u.redraw(false);
  }

  private onSetScale(u: uPlot, key: string): void {
    if (this.guard || key !== 'x') return;
    // User drag-selected a region (uPlot set the x scale itself).
    const min = u.scales.x.min;
    const max = u.scales.x.max;
    if (min == null || max == null) return;
    if (this.live) {
      this.live = false;
      this.onUserInteract();
    }
    this.setRange(min, max);
  }

  private currentRange(): [number, number] | null {
    if (!this.live && this.range) return this.range;
    const u = this.plots[0]?.u;
    if (u && u.scales.x.min != null && u.scales.x.max != null) return [u.scales.x.min, u.scales.x.max];
    return null;
  }

  private fullRange(): [number, number] | null {
    let lo = Infinity;
    let hi = -Infinity;
    for (const c of this.channels) {
      const d = data.channels.get(c.id);
      if (!d || d.buf.length === 0) continue;
      lo = Math.min(lo, d.buf.firstX());
      hi = Math.max(hi, d.buf.lastX());
    }
    return isFinite(lo) && hi > lo ? [lo, hi] : null;
  }

  setRange(min: number, max: number): void {
    if (!(max > min)) return;
    this.range = [min, max];
    this.render(true);
  }

  /** Freeze the view on the currently displayed range. */
  pause(): void {
    if (!this.live) return;
    this.range = this.currentRange();
    this.live = false;
  }

  goLive(): void {
    this.live = true;
    this.range = null;
    this.render(true);
  }

  /** Recompute and push data for the current range. */
  render(force = false): void {
    const windowSec = this.windowSec;
    if (this.plots.length === 0) return;
    let t0: number;
    let t1: number;
    if (this.live) {
      let end = -Infinity;
      for (const c of this.channels) {
        const d = data.channels.get(c.id);
        if (d && d.buf.length) end = Math.max(end, d.buf.lastX());
      }
      if (!isFinite(end)) return;
      t1 = end;
      t0 = end - windowSec;
    } else {
      if (!this.range) return;
      if (!force) return;
      [t0, t1] = this.range;
    }
    const buckets = Math.max(100, Math.floor(this.width));
    this.guard = true;
    try {
      for (const p of this.plots) {
        const dec = p.channels.map((c) => {
          const d = data.channels.get(c.id);
          const res = d ? decimate(d.buf, t0, t1, buckets) : { x: [], y: [], stats: { n: 0, min: NaN, max: NaN, avg: NaN, rms: NaN, last: NaN } };
          this.stats.set(c.id, res.stats);
          return res;
        });
        let aligned: uPlot.AlignedData;
        if (dec.length === 1) aligned = [dec[0].x, dec[0].y] as unknown as uPlot.AlignedData;
        else {
          const m = mergeSeries(dec);
          aligned = [m.x, ...m.ys] as unknown as uPlot.AlignedData;
        }
        let lo = Infinity;
        let hi = -Infinity;
        for (const d of dec) {
          for (const v of d.y) {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        if (!isFinite(lo)) {
          lo = -1;
          hi = 1;
        }
        if (hi - lo < 1e-12) {
          const pad = Math.abs(hi) * 0.1 || 1;
          lo -= pad;
          hi += pad;
        } else {
          const pad = (hi - lo) * 0.08;
          lo -= pad;
          hi += pad;
        }
        p.u.batch(() => {
          p.u.setData(aligned, false);
          p.u.setScale('x', { min: t0, max: t1 });
          p.u.setScale('y', { min: lo, max: hi });
        });
      }
    } finally {
      this.guard = false;
    }
  }

  private drawCursors(u: uPlot): void {
    const { a, b } = this.cursors;
    if (a == null && b == null) return;
    const ctx = u.ctx;
    const { top, height } = u.bbox;
    ctx.save();
    ctx.lineWidth = 1 * devicePixelRatio;
    ctx.setLineDash([5 * devicePixelRatio, 4 * devicePixelRatio]);
    for (const [v, col, label] of [
      [a, '#fbbf24', 'A'],
      [b, '#22d3ee', 'B'],
    ] as [number | null, string, string][]) {
      if (v == null) continue;
      const px = u.valToPos(v, 'x', true);
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, top + height);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = `${11 * devicePixelRatio}px monospace`;
      ctx.fillText(label, px + 3 * devicePixelRatio, top + 12 * devicePixelRatio);
    }
    ctx.restore();
  }
}

/** Value of a channel at time t (nearest sample). */
export function valueAt(id: string, t: number): number {
  const d = data.channels.get(id);
  if (!d || d.buf.length === 0) return NaN;
  const i = d.buf.lowerBound(t);
  if (i <= 0) return d.buf.yAt(0);
  if (i >= d.buf.length) return d.buf.yAt(d.buf.length - 1);
  return Math.abs(d.buf.xAt(i) - t) < Math.abs(d.buf.xAt(i - 1) - t) ? d.buf.yAt(i) : d.buf.yAt(i - 1);
}
