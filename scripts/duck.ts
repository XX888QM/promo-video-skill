export type Line = { start: number; dur: number };
export type DuckOpts = { talk?: number; pre?: number; post?: number; merge?: number; ramp?: number };

export function duckSpans(lines: Line[] | { lines: Line[] }, o: DuckOpts = {}): [number, number][] {
  const { pre = 0.12, post = 0.25, merge = 0.6 } = o;
  const arr = (Array.isArray(lines) ? lines : lines.lines).slice().sort((a, b) => a.start - b.start);
  const spans: [number, number][] = [];
  for (const l of arr) {
    const a = l.start - pre, b = l.start + l.dur + post;
    const last = spans[spans.length - 1];
    if (last && a - last[1] < merge) last[1] = Math.max(last[1], b); else spans.push([a, b]);
  }
  return spans;
}

export function duckVolume(t: number, lines: Line[] | { lines: Line[] }, o: DuckOpts = {}): number {
  const { talk = 0.18, ramp = 0.15 } = o;
  let depth = 0;
  for (const [a, b] of duckSpans(lines, o)) {
    const d = Math.min(1, Math.max(0, (t - (a - ramp)) / ramp), Math.max(0, (b + ramp - t) / ramp));
    depth = Math.max(depth, d);
  }
  return 1 - depth * (1 - talk);
}
