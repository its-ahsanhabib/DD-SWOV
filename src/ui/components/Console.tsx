import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useApp, type ConsoleTs, type PortConfig } from '../store/appStore';
import { data, type ConsoleLine } from '../store/dataStore';
import type { RingBuffer } from '../store/ringBuffer';
import { useFrameTick } from '../lib/useFrameTick';
import { parseAnsi } from '../lib/ansi';
import { fmtDuration, fmtHostTime } from '../lib/format';
import { csvEscape, downloadFile } from '../lib/files';
import { Button, Check, Input, Select } from './ui';

const ROW_H = 18;

type Matcher = ((l: ConsoleLine) => boolean) | null;

/**
 * Filtered view over the console ring buffer. Keeps an incrementally maintained list of matching
 * sequence numbers so filtering 500k+ lines costs O(new lines) per frame, not O(all lines).
 */
class ConsoleView {
  private port: number | 'all' = 'all';
  private fn: Matcher = null;
  private matches: number[] = [];
  private head = 0;
  private scanned = 0;
  private prevFirst = 0;
  private configured = false;

  get filtered(): boolean {
    return this.port !== 'all' || this.fn !== null;
  }

  configure(port: number | 'all', fn: Matcher, ring: RingBuffer<ConsoleLine>): void {
    if (this.configured && port === this.port && fn === this.fn) return;
    this.configured = true;
    this.port = port;
    this.fn = fn;
    this.matches = [];
    this.head = 0;
    this.scanned = ring.firstSeq;
    this.prevFirst = ring.firstSeq;
  }

  private pass(l: ConsoleLine): boolean {
    if (this.port !== 'all' && l.port !== this.port && l.kind === 0) return false;
    return this.fn ? this.fn(l) : true;
  }

  /** Bring the view up to date; returns how many rows disappeared from the top (evicted). */
  sync(ring: RingBuffer<ConsoleLine>): number {
    const first = ring.firstSeq;
    if (!this.filtered) {
      const evicted = Math.max(0, first - this.prevFirst);
      this.prevFirst = first;
      return evicted;
    }
    if (ring.total < this.scanned) {
      this.matches = [];
      this.head = 0;
      this.scanned = first;
    }
    for (let seq = Math.max(this.scanned, first); seq < ring.total; seq++) {
      const l = ring.getSeq(seq);
      if (l && this.pass(l)) this.matches.push(seq);
    }
    this.scanned = ring.total;
    const before = this.head;
    while (this.head < this.matches.length && this.matches[this.head] < first) this.head++;
    const evicted = this.head - before;
    if (this.head > 65536) {
      this.matches = this.matches.slice(this.head);
      this.head = 0;
    }
    this.prevFirst = first;
    return evicted;
  }

  length(ring: RingBuffer<ConsoleLine>): number {
    return this.filtered ? this.matches.length - this.head : ring.length;
  }

  at(ring: RingBuffer<ConsoleLine>, i: number): ConsoleLine | undefined {
    if (!this.filtered) return ring.get(i);
    return ring.getSeq(this.matches[this.head + i]);
  }
}

function buildMatcher(query: string, regex: boolean, caseSensitive: boolean): { fn: Matcher; error?: string } {
  if (!query) return { fn: null };
  if (regex) {
    try {
      const re = new RegExp(query, caseSensitive ? '' : 'i');
      return { fn: (l) => re.test(l.plain) };
    } catch (e) {
      return { fn: null, error: (e as Error).message };
    }
  }
  if (caseSensitive) return { fn: (l) => l.plain.includes(query) };
  const q = query.toLowerCase();
  return { fn: (l) => l.plain.toLowerCase().includes(q) };
}

function tsText(mode: ConsoleTs, line: ConsoleLine, prev: ConsoleLine | undefined): string {
  switch (mode) {
    case 'none':
      return '';
    case 'host':
      return fmtHostTime(line.h);
    case 'itm':
      return `${line.t.toFixed(6)}s`;
    case 'delta':
      return prev ? `+${fmtDuration(line.t - prev.t)}` : '';
  }
}

const Row = memo(function Row({
  line,
  ts,
  port,
  showPort,
}: {
  line: ConsoleLine;
  ts: string;
  port: PortConfig | undefined;
  showPort: boolean;
}) {
  if (line.kind === 1) {
    return <div className="bg-amber-950/50 px-2 text-amber-300">{ts && <span className="mr-2 text-amber-700">{ts}</span>}{line.text}</div>;
  }
  const spans = parseAnsi(line.text);
  return (
    <div className="px-2 hover:bg-slate-800/40">
      {ts && <span className="mr-2 select-none text-slate-500">{ts}</span>}
      {showPort && (
        <span className="mr-2 select-none font-semibold" style={{ color: port?.color }}>
          {`P${line.port}`.padEnd(3)}
        </span>
      )}
      {spans.map((s, i) => (
        <span
          key={i}
          style={{
            color: s.fg,
            backgroundColor: s.bg,
            fontWeight: s.bold ? 700 : undefined,
            opacity: s.dim ? 0.6 : undefined,
            fontStyle: s.italic ? 'italic' : undefined,
            textDecoration: s.underline ? 'underline' : undefined,
          }}
        >
          {s.text}
        </span>
      ))}
    </div>
  );
});

export function Console() {
  const ports = useApp((s) => s.ports);
  const tsMode = useApp((s) => s.consoleTs);
  const wrap = useApp((s) => s.consoleWrap);
  const set = useApp((s) => s.set);
  const [portFilter, setPortFilter] = useState<number | 'all'>('all');
  const [query, setQuery] = useState('');
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);

  // The console stays mounted while hidden (keeps scroll state) but only re-renders when visible.
  const visible = useApp((s) => s.tab === 'console');
  useFrameTick(() => data.consoleVersion, visible);

  const matcher = useMemo(() => buildMatcher(query, regex, caseSensitive), [query, regex, caseSensitive]);
  const viewRef = useRef(new ConsoleView());
  const view = viewRef.current;
  const ring = data.console;
  view.configure(portFilter, matcher.fn, ring);
  const evicted = view.sync(ring);
  const count = view.length(ring);

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_H,
    overscan: 30,
  });

  // Keep the viewport anchored on the same lines when old lines are evicted while scrolled up.
  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    if (autoScroll) el.scrollTop = el.scrollHeight;
    else if (evicted > 0) el.scrollTop = Math.max(0, el.scrollTop - evicted * ROW_H);
  });

  useEffect(() => {
    if (autoScroll && parentRef.current) parentRef.current.scrollTop = parentRef.current.scrollHeight;
  }, [autoScroll]);

  const onScroll = () => {
    const el = parentRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    if (!atBottom && autoScroll) setAutoScroll(false);
    else if (atBottom && !autoScroll) setAutoScroll(true);
  };

  const portTabs = [...data.activePorts].sort((a, b) => a - b);

  const exportAs = (fmt: 'txt' | 'csv') => {
    const n = view.length(ring);
    const out: string[] = [];
    if (fmt === 'csv') out.push('seq,host_time,itm_time_s,port,text');
    for (let i = 0; i < n; i++) {
      const l = view.at(ring, i);
      if (!l) continue;
      if (fmt === 'csv') {
        out.push([l.seq, new Date(l.h).toISOString(), l.t.toFixed(9), l.kind ? 'marker' : l.port, csvEscape(l.plain)].join(','));
      } else {
        const ts = tsText(tsMode, l, i > 0 ? view.at(ring, i - 1) : undefined);
        out.push(`${ts ? ts + ' ' : ''}${l.kind ? '' : `[P${l.port}] `}${l.plain}`);
      }
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadFile(`swo-console-${stamp}.${fmt}`, out.join('\n') + '\n', fmt === 'csv' ? 'text/csv' : 'text/plain');
  };

  const items = virtualizer.getVirtualItems();

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <Button variant={portFilter === 'all' ? 'active' : 'ghost'} onClick={() => setPortFilter('all')}>
            All ports
          </Button>
          {portTabs.map((p) => (
            <Button key={p} variant={portFilter === p ? 'active' : 'ghost'} onClick={() => setPortFilter(p)} title={ports[p]?.label}>
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: ports[p]?.color }} />P{p}
              {ports[p] && ports[p].label !== `Port ${p}` ? ` ${ports[p].label}` : ''}
            </Button>
          ))}
        </div>
        <div className="mx-1 h-5 w-px bg-slate-800" />
        <Input
          className={`w-56 ${matcher.error ? 'border-rose-600' : ''}`}
          placeholder={regex ? 'regex filter…' : 'filter…'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          title={matcher.error}
        />
        <Check label=".*" checked={regex} onChange={setRegex} title="Regular expression" />
        <Check label="Aa" checked={caseSensitive} onChange={setCaseSensitive} title="Case sensitive" />
        <Select value={tsMode} onChange={(e) => set({ consoleTs: e.target.value as ConsoleTs })} title="Timestamp column">
          <option value="none">No time</option>
          <option value="host">Host time</option>
          <option value="itm">ITM time</option>
          <option value="delta">ITM Δ</option>
        </Select>
        <Check label="Wrap" checked={wrap} onChange={(v) => set({ consoleWrap: v })} />
        <div className="ml-auto flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-slate-500">
            {count.toLocaleString()}
            {view.filtered ? ` / ${ring.length.toLocaleString()}` : ''} lines
          </span>
          <Button variant={autoScroll ? 'active' : 'default'} onClick={() => setAutoScroll(!autoScroll)} title="Auto-scroll lock">
            {autoScroll ? '⤓ Follow' : '⏸ Paused'}
          </Button>
          <Button onClick={() => exportAs('txt')}>.txt</Button>
          <Button onClick={() => exportAs('csv')}>.csv</Button>
          <Button onClick={() => data.clearConsole()}>Clear</Button>
        </div>
      </div>
      <div ref={parentRef} onScroll={onScroll} className="relative flex-1 overflow-auto bg-slate-950 font-mono text-[12px] leading-[18px] text-slate-200">
        {count === 0 && (
          <div className="p-6 text-center text-xs text-slate-600">
            Waiting for ITM text… (stimulus ports set to <b>text</b> mode appear here; port 0 is the usual printf channel)
          </div>
        )}
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative', minWidth: '100%', width: wrap ? '100%' : 'max-content' }}>
          {items.map((vi) => {
            const line = view.at(ring, vi.index);
            if (!line) return null;
            const prev = tsMode === 'delta' && vi.index > 0 ? view.at(ring, vi.index - 1) : undefined;
            return (
              <div
                key={line.seq}
                data-index={vi.index}
                ref={wrap ? virtualizer.measureElement : undefined}
                className={wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}
                style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vi.start}px)`, minHeight: ROW_H }}
              >
                <Row line={line} ts={tsText(tsMode, line, prev)} port={ports[line.port]} showPort={portFilter === 'all'} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
