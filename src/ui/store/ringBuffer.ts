/** Fixed-capacity FIFO: O(1) push, oldest entries are overwritten. Memory stays bounded. */
export class RingBuffer<T> {
  private buf: (T | undefined)[];
  private head = 0; // index of oldest
  private len = 0;
  /** Total number of items ever pushed (sequence number of the next item). */
  total = 0;

  constructor(private cap: number) {
    this.buf = new Array<T | undefined>(cap);
  }

  get capacity(): number {
    return this.cap;
  }

  get length(): number {
    return this.len;
  }

  /** Sequence number of the oldest retained item. */
  get firstSeq(): number {
    return this.total - this.len;
  }

  push(item: T): void {
    const idx = (this.head + this.len) % this.cap;
    this.buf[idx] = item;
    if (this.len < this.cap) this.len++;
    else this.head = (this.head + 1) % this.cap;
    this.total++;
  }

  /** i = 0 is the oldest retained item. */
  get(i: number): T {
    return this.buf[(this.head + i) % this.cap] as T;
  }

  /** Item by absolute sequence number, or undefined if evicted / not yet written. */
  getSeq(seq: number): T | undefined {
    const i = seq - this.firstSeq;
    if (i < 0 || i >= this.len) return undefined;
    return this.get(i);
  }

  last(): T | undefined {
    return this.len ? this.get(this.len - 1) : undefined;
  }

  clear(): void {
    this.buf = new Array<T | undefined>(this.cap);
    this.head = 0;
    this.len = 0;
  }

  resize(cap: number): void {
    const items = this.toArray().slice(-cap);
    this.cap = cap;
    this.buf = new Array<T | undefined>(cap);
    this.head = 0;
    this.len = 0;
    const total = this.total;
    for (const it of items) this.push(it);
    this.total = total;
  }

  toArray(): T[] {
    const out: T[] = new Array(this.len);
    for (let i = 0; i < this.len; i++) out[i] = this.get(i);
    return out;
  }
}

/** Ring buffer of (x, y) samples in typed arrays — no per-sample object allocation. */
export class SeriesBuffer {
  readonly x: Float64Array;
  readonly y: Float64Array;
  private head = 0;
  private len = 0;

  constructor(readonly cap: number) {
    this.x = new Float64Array(cap);
    this.y = new Float64Array(cap);
  }

  get length(): number {
    return this.len;
  }

  push(x: number, y: number): void {
    const idx = (this.head + this.len) % this.cap;
    this.x[idx] = x;
    this.y[idx] = y;
    if (this.len < this.cap) this.len++;
    else this.head = (this.head + 1) % this.cap;
  }

  xAt(i: number): number {
    return this.x[(this.head + i) % this.cap];
  }

  yAt(i: number): number {
    return this.y[(this.head + i) % this.cap];
  }

  lastX(): number {
    return this.len ? this.xAt(this.len - 1) : NaN;
  }

  firstX(): number {
    return this.len ? this.xAt(0) : NaN;
  }

  /** First logical index with x >= t (x is non-decreasing). */
  lowerBound(t: number): number {
    let lo = 0;
    let hi = this.len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.xAt(mid) < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** First logical index with x > t. */
  upperBound(t: number): number {
    let lo = 0;
    let hi = this.len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.xAt(mid) <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  clear(): void {
    this.head = 0;
    this.len = 0;
  }
}
