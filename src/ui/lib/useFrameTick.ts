import { useEffect, useReducer, useRef } from 'react';

/**
 * Re-render the calling component at most once per animation frame, and only when `getVersion()`
 * changed. Decouples 60 Hz data ingestion from React rendering.
 */
export function useFrameTick(getVersion: () => number, enabled = true, minIntervalMs = 0): number {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const last = useRef(-1);
  const lastRender = useRef(0);
  const getter = useRef(getVersion);
  getter.current = getVersion;

  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    const loop = (now: number) => {
      const v = getter.current();
      if (v !== last.current && now - lastRender.current >= minIntervalMs) {
        last.current = v;
        lastRender.current = now;
        force();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [enabled, minIntervalMs]);

  return last.current;
}

/** Calls `fn` on every animation frame while mounted (imperative canvas / uPlot updates). */
export function useAnimationFrame(fn: (now: number) => void, enabled = true): void {
  const cb = useRef(fn);
  cb.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    const loop = (now: number) => {
      cb.current(now);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);
}
