// @ts-nocheck
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 一只桌子, https://github.com/duoduoler-ops/Table-VideoSOP (modified)
const clamp01 = x => Math.max(0, Math.min(1, x));
function finite(n, name) {
  if (!Number.isFinite(n)) throw new TypeError(`${name} must be finite`);
  return n;
}
function cubicBezier(x1, y1, x2, y2) {
  [x1, y1, x2, y2].forEach((v, i) => finite(v, `bezier control ${i}`));
  if ([x1, x2].some(v => v < 0 || v > 1)) throw new RangeError('Bezier time controls must be in [0,1]');
  const value = (u, a, b) => 3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u ** 2 * b + u ** 3;
  return progress => {
    const p = clamp01(finite(progress, 'progress'));
    if (p === 0 || p === 1) return p;
    let lo = 0, hi = 1;
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2;
      if (value(mid, x1, x2) < p) lo = mid; else hi = mid;
    }
    return value((lo + hi) / 2, y1, y2);
  };
}

const window01 = (t, start, end) => clamp01((t - start) / (end - start));

const ease = {
  camera: cubicBezier(.3, 0, .25, 1),
  push: cubicBezier(.35, .1, .25, 1),
  reveal: cubicBezier(.16, 1, .3, 1),
  travel: cubicBezier(.22, .72, .22, 1),
  process: p => (p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
  leave: cubicBezier(.5, 0, .75, .4),
  fall: p => p * p,
};

const LAG = {near: 3 / 60, mid: 5 / 60, far: 7 / 60};

const seg = (t, start, end, e = ease.process) => e(window01(t, start, end));
const bump = (t, start, dur) => { const u = (t - start) / dur; return u > 0 && u < 1 ? Math.sin(u * Math.PI) : 0; };

function dampedStep(dt, {zeta = .55, omega = 9.5} = {}) {
  if (dt <= 0) return 0;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * dt) * (Math.cos(wd * dt) + zeta * omega / wd * Math.sin(wd * dt));
}
function sway(dt, {hz = 1.4, decay = 3.2, span = 1.4} = {}) {
  return dt > 0 && dt < span ? Math.sin(dt * 2 * Math.PI * hz) * Math.exp(-dt * decay) : 0;
}
function press(dt, {rise = .05, tau = .11, span = .5} = {}) {
  return dt > 0 && dt < span ? Math.sin(Math.min(1, dt / rise) * Math.PI / 2) * Math.exp(-dt / tau) : 0;
}
function shake(dt, {hz = 9, decay = 11, span = .34} = {}) {
  return dt > 0 && dt < span ? Math.sin(dt * 2 * Math.PI * hz) * Math.exp(-dt * decay) : 0;
}
function respond(t, events, fn, {lag = LAG.near} = {}) {
  let sum = 0;
  for (const e of events) {
    const dt = t - e.t - lag;
    if (dt > 0) sum += fn(dt, e);
  }
  return sum;
}
function actionEnvelope(t, start, {anticipation = .14, release = .16, squash = .07, stretch = .05, settle = .02} = {}) {
  const ant = seg(t, start - anticipation, start) * (1 - seg(t, start, start + .06));
  return squash * ant - stretch * bump(t, start, release) + settle * bump(t, start + release, release);
}
function drop(t, t0, t1, height) {
  if (t < t0) return {y: -height, squash: 0, contact: false, follower: 0};
  if (t < t1) {
    const u = (t - t0) / (t1 - t0);
    return {y: -height * (1 - u * u), squash: -.05 * u * u, contact: false, follower: 0};
  }
  const dt = t - t1;
  let squash = 0;
  if (dt < .05) squash = .09 * (dt / .05);
  else if (dt < .15) squash = .09 + (-.025 - .09) * ((dt - .05) / .10);
  else if (dt < .32) squash = -.025 * (1 - (dt - .15) / .17);
  const lag = dt - LAG.near;
  const follower = lag > 0 && lag < .34 ? Math.sin(Math.PI * lag / .17) * Math.exp(-lag / .16) : 0;
  return {y: 0, squash, contact: true, follower};
}
function chain(beats, {overlap = .12, lead = .1, minGap = .5} = {}) {
  const windows = [];
  for (const b of beats) {
    const start = b.at - lead;
    const prev = windows[windows.length - 1];
    if (prev && start - prev.end > -overlap && start - prev.end < minGap) prev.end = start + overlap;
    windows.push({id: b.id, start, end: start + b.dur});
  }
  return {windows, gaps: findGaps(windows, {minGap})};
}
function findGaps(windows, {minGap = .5, from = null, to = null} = {}) {
  const sorted = [...windows].sort((a, b) => a.start - b.start);
  const gaps = [];
  let cursor = from ?? (sorted[0]?.start ?? 0);
  for (const w of sorted) {
    if (w.start - cursor >= minGap) gaps.push({start: cursor, end: w.start, duration: w.start - cursor});
    cursor = Math.max(cursor, w.end);
  }
  if (to != null && to - cursor >= minGap) gaps.push({start: cursor, end: to, duration: to - cursor});
  return gaps;
}
const cameraTiming = (start, end, e = ease.camera) => t => e(window01(t, start, end));

export {ease, LAG, clamp01, window01, seg, bump, dampedStep, sway, press, shake, respond, actionEnvelope, drop, chain, findGaps, cameraTiming};
