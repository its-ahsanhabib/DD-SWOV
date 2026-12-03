export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function fmtRate(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return n.toFixed(0);
}

/** Seconds -> engineering string (s / ms / µs / ns). */
export function fmtDuration(sec: number): string {
  const a = Math.abs(sec);
  if (!isFinite(sec)) return '—';
  if (a === 0) return '0';
  if (a >= 1) return `${sec.toFixed(3)} s`;
  if (a >= 1e-3) return `${(sec * 1e3).toFixed(3)} ms`;
  if (a >= 1e-6) return `${(sec * 1e6).toFixed(2)} µs`;
  return `${(sec * 1e9).toFixed(0)} ns`;
}

export function fmtHostTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function fmtNum(v: number, digits = 4): string {
  if (!isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(3);
  return Number(v.toPrecision(digits + 2)).toString();
}

export function hex32(v: number): string {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function parseNumber(s: string): number {
  const t = s.trim().toLowerCase();
  if (t.startsWith('0x')) return parseInt(t, 16);
  const m = /^([0-9.]+)\s*([kmg]?)(hz)?$/.exec(t);
  if (m) {
    const mul = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : m[2] === 'g' ? 1e9 : 1;
    return parseFloat(m[1]) * mul;
  }
  return Number(t);
}
