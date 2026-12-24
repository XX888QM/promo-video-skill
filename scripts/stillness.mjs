#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 一只桌子, https://github.com/duoduoler-ops/Table-VideoSOP (modified)
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const STILLNESS_DEFAULTS = Object.freeze({
  sampleFps: 30,
  width: 480,
  height: 270,
  pixelDelta: 6,
  stillAreaPct: 0.5,
  ratioMax: 0.5,
  segmentMaxSec: 2.0,
  reviewSegmentSec: 1.5,
  compFps: 10,
  compWidth: 32,
  compHeight: 18,
  compCellDelta: 8,
  compCellFrac: 0.03,
  compHoldSec: 2.0,
  compShareMax: 0.2,
  compSegmentMaxSec: 4.0,
  cutChangePct: 5,
  cutSpikeRatio: 4,
  cutMaxCandidates: 60,
  cutWidth: 240,
  cutHeight: 136,
  cutEdgeDelta: 16,
  cutBottomBand: 0.15,
  cutKeptMax: 0.3,
});

const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

function sourceFps(video, ffmpeg) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', video], {encoding: 'utf8', maxBuffer: 4 * 1024 * 1024});
  const m = String(r.stderr || '').match(/Stream #\d+:\d+[^\n]*Video:[^\n]*?([\d.]+) fps/);
  return m ? Number(m[1]) : null;
}

const ffmpegError = r => {
  if (r.error) return new Error(`无法运行 FFmpeg：${r.error.message}`);
  return new Error(`FFmpeg 退出码 ${r.status}：${String(r.stderr).split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')}`);
};

export function measureComposition(video, {ffmpeg = 'ffmpeg', gates = STILLNESS_DEFAULTS} = {}) {
  const g = {...STILLNESS_DEFAULTS, ...gates};
  const vf = `fps=${g.compFps},scale=${g.compWidth}:${g.compHeight}:flags=area,format=gray`;
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-v', 'error', '-i', video, '-map', '0:v:0', '-an', '-vf', vf, '-f', 'rawvideo', 'pipe:1'],
    {maxBuffer: 64 * 1024 * 1024});
  if (r.error || r.status !== 0) throw ffmpegError(r);
  const n = g.compWidth * g.compHeight, frames = [];
  for (let o = 0; o + n <= r.stdout.length; o += n) frames.push(r.stdout.subarray(o, o + n));
  if (!frames.length) throw new Error('没有取到构图数据。');
  return {fps: g.compFps, width: g.compWidth, height: g.compHeight, frames};
}

export function measureStillness(video, {ffmpeg = 'ffmpeg', gates = STILLNESS_DEFAULTS} = {}) {
  const g = {...STILLNESS_DEFAULTS, ...gates};
  const native = sourceFps(video, ffmpeg);
  const fps = native && native > 0 ? Math.min(g.sampleFps, native) : g.sampleFps;
  const vf = [
    `fps=${fps}`, `scale=${g.width}:${g.height}:flags=area`, 'format=gray',
    'tblend=all_mode=difference', `lut=y='if(gt(val\\,${g.pixelDelta})\\,255\\,0)'`,
    'signalstats', 'metadata=print:key=lavfi.signalstats.YAVG:file=-',
  ].join(',');
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', video, '-map', '0:v:0', '-an', '-vf', vf, '-f', 'null', '-'],
    {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  if (r.error || r.status !== 0) throw ffmpegError(r);
  const values = [...String(r.stdout).matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)].map(m => Number(m[1]) / 255 * 100);
  if (!values.length) throw new Error('没有取到逐帧变化数据。');
  const area = [0, ...values];
  const comp = measureComposition(video, {ffmpeg, gates: g});
  const cuts = measureCuts(video, {area, fps, ffmpeg, gates: g});
  return {fps, area, comp, cuts, duration: area.length / fps, method: {...g, sampleFps: fps, sourceFps: native}};
}

const median = a => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function cutCandidates(area, gates = STILLNESS_DEFAULTS) {
  const g = {...STILLNESS_DEFAULTS, ...gates}, out = [];
  for (let i = 1; i < area.length; i++) {
    const near = [...area.slice(Math.max(1, i - 4), i), ...area.slice(i + 1, i + 5)];
    if (area[i] >= g.cutChangePct && area[i] >= g.cutSpikeRatio * (median(near) + 0.5)) out.push(i);
  }
  return out;
}

export function keptStructure(prev, next, {width, height, edgeDelta = STILLNESS_DEFAULTS.cutEdgeDelta, bottomBand = STILLNESS_DEFAULTS.cutBottomBand}) {
  const rows = Math.max(2, Math.floor(height * (1 - bottomBand)));
  const edges = f => {
    const e = new Uint8Array(width * rows);
    for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) {
      const o = y * width + x, v = f[o];
      if ((x + 1 < width && Math.abs(f[o + 1] - v) > edgeDelta) || (y + 1 < rows && Math.abs(f[o + width] - v) > edgeDelta)) e[o] = 1;
    }
    return e;
  };
  const a = edges(prev), b = edges(next);
  let total = 0, kept = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) {
    const o = y * width + x;
    if (!a[o]) continue;
    total++;
    if (b[o] || (x > 0 && b[o - 1]) || (x + 1 < width && b[o + 1]) || (y > 0 && b[o - width]) || (y + 1 < rows && b[o + width])) kept++;
  }
  return total < width * rows * 0.002 ? 1 : kept / total;
}

export function measureCuts(video, {area, fps, ffmpeg = 'ffmpeg', gates = STILLNESS_DEFAULTS}) {
  const g = {...STILLNESS_DEFAULTS, ...gates};
  const picked = cutCandidates(area, g).sort((a, b) => area[b] - area[a]).slice(0, g.cutMaxCandidates).sort((a, b) => a - b);
  if (!picked.length) return [];
  const want = [...new Set(picked.flatMap(i => [i - 1, i]))].sort((a, b) => a - b);
  const vf = `fps=${fps},scale=${g.cutWidth}:${g.cutHeight}:flags=area,format=gray,select='${want.map(n => `eq(n\\,${n})`).join('+')}'`;
  const run = sync => spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-v', 'error', '-i', video, '-map', '0:v:0', '-an', '-vf', vf, ...sync, '-f', 'rawvideo', 'pipe:1'],
    {maxBuffer: 64 * 1024 * 1024});
  let r = run(['-fps_mode', 'passthrough']);
  if (r.status !== 0 && /fps_mode/.test(String(r.stderr))) r = run(['-vsync', 'passthrough']);
  if (r.error || r.status !== 0) throw ffmpegError(r);
  const n = g.cutWidth * g.cutHeight, frames = new Map();
  want.forEach((idx, k) => { if ((k + 1) * n <= r.stdout.length) frames.set(idx, r.stdout.subarray(k * n, (k + 1) * n)); });
  return picked.filter(i => frames.has(i - 1) && frames.has(i)).map(i => ({
    t: round(i / fps), changedPct: round(area[i], 1),
    keptPct: Math.round(100 * keptStructure(frames.get(i - 1), frames.get(i), {width: g.cutWidth, height: g.cutHeight, edgeDelta: g.cutEdgeDelta, bottomBand: g.cutBottomBand})),
  }));
}

function scoreCuts(cuts, allowedCuts, fps, g) {
  const list = cuts.filter(c => c.keptPct < g.cutKeptMax * 100)
    .map(c => ({...c, registered: allowedCuts.some(t => Math.abs(t - c.t) <= 2 / fps + 1e-9)}));
  const reasons = list.filter(c => !c.registered).map(c => `${c.t} 秒一帧换场：上一帧的画面只留下 ${c.keptPct}%。同一章里连着讲的内容要连着做，用镜头移动或物体变化过渡，前面的东西留下来当后面的起点；只有章与章之间或用户确认的断点才登记为切点。`);
  return {list, reasons};
}

function compositionRuns({frames, fps}, exempt, g) {
  const runs = [];
  let anchor = null, start = -1, counted = 0;
  const close = i => { if (start >= 0) runs.push({start: round(start / fps), end: round(i / fps), duration: round((i - start) / fps)}); start = -1; anchor = null; };
  for (let i = 0; i < frames.length; i++) {
    if (exempt(i / fps)) { close(i); continue; }
    counted++;
    const f = frames[i];
    if (anchor) {
      let changed = 0;
      for (let k = 0; k < f.length; k++) if (Math.abs(f[k] - anchor[k]) > g.compCellDelta) changed++;
      if (changed < g.compCellFrac * f.length) continue;
      close(i);
    }
    anchor = f;
    start = i;
  }
  close(frames.length);
  return {runs, countedSec: counted / fps};
}

function scoreComposition(comp, exempt, g) {
  const {runs, countedSec} = compositionRuns(comp, exempt, g);
  const holds = runs.filter(r => r.duration > g.compHoldSec + 1e-9);
  const share = countedSec ? holds.reduce((s, r) => s + r.duration, 0) / countedSec : 0;
  const reasons = [], review = [];
  if (share > g.compShareMax + 1e-9) reasons.push(`读字窗口之外，构图 ${g.compHoldSec} 秒以上没变的时间占 ${(share * 100).toFixed(1)}%，超过 ${(g.compShareMax * 100).toFixed(0)}%：这是一张图在放小动作，回到看点和事件改，补小动作过不了这一项。`);
  for (const r of holds) {
    if (r.duration > g.compSegmentMaxSec + 1e-9) reasons.push(`${r.start}–${r.end} 秒构图 ${r.duration} 秒没变，超过 ${g.compSegmentMaxSec} 秒，而且不在读字窗口里。`);
    else review.push(`${r.start}–${r.end} 秒构图 ${r.duration} 秒没变：不是读字就换构图或取景。`);
  }
  return {
    reasons, review,
    measured: {
      holdShare: round(share, 4), longestHoldSec: round(runs.reduce((m, r) => Math.max(m, r.duration), 0)), holds, countedSec: round(countedSec),
      method: `${comp.fps}fps 取样，${comp.width ?? g.compWidth}×${comp.height ?? g.compHeight} 灰度；从一段的第一帧算起，变化 >${g.compCellDelta}/255 的格子不到 ${g.compCellFrac * 100}% 记为构图没变`,
    },
  };
}

export function scoreStillness({area, fps = 30, comp = null, cuts = null, allowedCuts = [], readings = [], exceptions = [], gates = STILLNESS_DEFAULTS}) {
  const g = {...STILLNESS_DEFAULTS, ...gates};
  if (!Array.isArray(area) || area.length < 2) return {status: '无法测量', reasons: ['没有逐帧变化数据。'], review: [], measured: {}};
  const windows = [...readings, ...exceptions].filter(w => w && Number.isFinite(w.t0) && Number.isFinite(w.t1) && w.t1 > w.t0 && w.valid !== false);
  const exempt = t => windows.some(w => t > w.t0 + 1e-9 && t <= w.t1 + 1e-9);
  let counted = 0, still = 0, run = 0, runStart = 0;
  const runs = [];
  const close = i => { if (run) runs.push({start: round(runStart / fps), end: round(i / fps), duration: round(run / fps)}); run = 0; };
  for (let i = 1; i < area.length; i++) {
    const t = i / fps;
    if (exempt(t)) { close(i - 1); continue; }
    counted++;
    if (area[i] < g.stillAreaPct) { still++; if (!run) runStart = i - 1; run++; }
    else close(i - 1);
  }
  close(area.length - 1);
  const ratio = counted ? still / counted : 0;
  const longest = runs.reduce((m, r) => Math.max(m, r.duration), 0);
  const reasons = [];
  if (ratio > g.ratioMax + 1e-9) reasons.push(`读字窗口之外，几乎不动的帧占 ${(ratio * 100).toFixed(1)}%，超过 ${(g.ratioMax * 100).toFixed(0)}%。`);
  for (const r of runs.filter(r => r.duration > g.segmentMaxSec + 1e-9)) reasons.push(`${r.start}–${r.end} 秒连续 ${r.duration} 秒几乎不动，超过 ${g.segmentMaxSec} 秒，而且不在读字窗口里。`);
  const review = runs.filter(r => r.duration > g.reviewSegmentSec + 1e-9 && r.duration <= g.segmentMaxSec + 1e-9)
    .map(r => `${r.start}–${r.end} 秒连续 ${r.duration} 秒几乎不动：确认这里主对象确实不需要变化。`);
  const composition = comp?.frames?.length ? scoreComposition(comp, exempt, g) : null;
  if (composition) { reasons.push(...composition.reasons); review.push(...composition.review); }
  const cutScore = Array.isArray(cuts) ? scoreCuts(cuts, allowedCuts, fps, g) : null;
  if (cutScore) reasons.push(...cutScore.reasons);
  return {
    status: reasons.length ? '未通过' : '通过',
    judgment: 'hard-gate',
    reasons,
    review,
    measured: {
      ratio: round(ratio, 4), longestSec: round(longest), countedFrames: counted, exemptFrames: area.length - 1 - counted,
      stillRuns: runs.filter(r => r.duration >= 0.5), exemptWindows: windows.map(w => ({t0: w.t0, t1: w.t1})),
      method: `${fps}fps 取样，${g.width}×${g.height} 灰度，像素差 >${g.pixelDelta}/255，变化面积 <${g.stillAreaPct}% 记为几乎不动`,
      composition: composition ? composition.measured : null,
      cuts: cutScore ? cutScore.list : null,
      cutMethod: cutScore ? `变化像素 ≥${g.cutChangePct}% 且是前后各 4 帧中位数的 ${g.cutSpikeRatio} 倍以上的帧，缩到 ${g.cutWidth}×${g.cutHeight} 灰度比轮廓（相邻差 >${g.cutEdgeDelta}/255，不看底部 ${g.cutBottomBand * 100}%）；上一帧轮廓留下不到 ${g.cutKeptMax * 100}% 记为一帧换场` : null,
      registeredCuts: allowedCuts,
    },
  };
}

const compText = c => c ? `；构图 2 秒以上没变 ${(c.holdShare * 100).toFixed(0)}%，最长 ${c.longestHoldSec} 秒` : '';
const cutText = cuts => Array.isArray(cuts) ? `；一帧换场 ${cuts.length} 处${cuts.some(c => c.registered) ? `（登记过的 ${cuts.filter(c => c.registered).length} 处）` : ''}` : '';

export function stillnessSvg({area, fps = 30, comp = null, cuts = null, allowedCuts = [], readings = [], title = '本片', benchmark = null, gates = STILLNESS_DEFAULTS}) {
  const g = {...STILLNESS_DEFAULTS, ...gates};
  const rows = [{title, area, comp, readings, cuts, allowedCuts}];
  if (benchmark?.area?.length) rows.push({title: benchmark.title || '对标片', area: benchmark.area.slice(0, area.length), readings: [], composition: benchmark.composition});
  const seconds = (area.length - 1) / fps, W = 1200, rowH = 150, pad = 46, cap = 12;
  const x = t => pad + (W - pad - 20) * Math.min(t, seconds) / Math.max(seconds, 1e-6);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  let body = '';
  rows.forEach((row, k) => {
    const y0 = 30 + k * (rowH + 50), h = rowH;
    const scored = scoreStillness({area: row.area, fps, comp: row.comp, cuts: row.cuts ?? null, allowedCuts: row.allowedCuts ?? [], readings: row.readings, gates: g});
    const c = row.comp ? scored.measured.composition : row.composition;
    body += `<text x="${pad}" y="${y0 - 8}" font-size="15" fill="#222">${esc(row.title)}：几乎不动 ${(scored.measured.ratio * 100).toFixed(0)}%，最长连续 ${scored.measured.longestSec} 秒${compText(c)}${cutText(scored.measured.cuts)}</text>`;
    body += `<rect x="${pad}" y="${y0}" width="${W - pad - 20}" height="${h}" fill="#fafafa" stroke="#ccc"/>`;
    for (const w of row.readings) body += `<rect x="${x(w.t0)}" y="${y0}" width="${Math.max(1, x(w.t1) - x(w.t0))}" height="${h}" fill="#e8f2e8"/>`;
    const bw = Math.max(1, (W - pad - 20) / Math.max(1, row.area.length - 1));
    for (let i = 1; i < row.area.length; i++) {
      const v = Math.min(row.area[i], cap) / cap, still = row.area[i] < g.stillAreaPct;
      body += `<rect x="${x((i - 1) / fps).toFixed(1)}" y="${(y0 + h - v * h).toFixed(1)}" width="${bw.toFixed(2)}" height="${(v * h).toFixed(1)}" fill="${k ? '#c8742c' : '#3a6fbe'}"/>`;
      if (still) body += `<rect x="${x((i - 1) / fps).toFixed(1)}" y="${y0 + h + 2}" width="${bw.toFixed(2)}" height="4" fill="#d33"/>`;
    }
    for (const hold of (c?.holds ?? []).filter(h => h.start < seconds)) body += `<rect x="${x(hold.start).toFixed(1)}" y="${y0 + h + 8}" width="${Math.max(1, x(hold.end) - x(hold.start)).toFixed(1)}" height="4" fill="#8a4fbf"/>`;
    for (const cut of scored.measured.cuts ?? []) body += `<rect x="${(x(cut.t) - 1).toFixed(1)}" y="${y0}" width="2" height="${h}" fill="${cut.registered ? '#999' : '#111'}"/>`;
    for (let s = 0; s <= Math.floor(seconds); s++) body += `<text x="${x(s) - 4}" y="${y0 + h + 24}" font-size="11" fill="#666">${s}s</text>`;
  });
  const H = 30 + rows.length * (rowH + 50) + 10;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Microsoft YaHei, sans-serif">`
    + `<rect width="${W}" height="${H}" fill="#fff"/>${body}`
    + `<text x="${pad}" y="${H - 4}" font-size="11" fill="#666">柱高＝这一帧画面在变的比例（封顶 ${cap}%）；红线＝几乎不动的帧；紫线＝构图 2 秒以上没变；黑竖线＝一帧换场（灰＝登记过的章节切点）；浅绿底＝登记的读字窗口</text></svg>`;
}

export function stillnessPng({area, fps = 30, comp = null, cuts = null, allowedCuts = [], readings = [], benchmark = null, file, ffmpeg = 'ffmpeg', gates = STILLNESS_DEFAULTS}) {
  const g = {...STILLNESS_DEFAULTS, ...gates};
  const ownScore = scoreStillness({area, fps, comp, cuts, allowedCuts, readings, gates: g}).measured;
  const own = comp?.frames?.length ? ownScore.composition : null;
  const rows = [{area, readings, holds: own?.holds ?? [], cuts: ownScore.cuts ?? [], color: [58, 111, 190]}];
  if (benchmark?.area?.length) rows.push({area: benchmark.area.slice(0, area.length), readings: [], holds: benchmark.composition?.holds ?? [], cuts: [], color: [200, 116, 44]});
  const W = 1200, rowH = 150, gap = 24, H = rows.length * (rowH + gap) + gap, buf = Buffer.alloc(W * H * 3, 255);
  const put = (x, y, [r, gg, b]) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 3; buf[o] = r; buf[o + 1] = gg; buf[o + 2] = b; };
  const fill = (x0, y0, x1, y1, c) => { for (let y = Math.max(0, y0 | 0); y < Math.min(H, y1 | 0); y++) for (let x = Math.max(0, x0 | 0); x < Math.min(W, x1 | 0); x++) put(x, y, c); };
  const seconds = Math.max((area.length - 1) / fps, 1e-6), x = t => 10 + (W - 20) * Math.min(t, seconds) / seconds, cap = 12;
  rows.forEach((row, k) => {
    const y0 = gap + k * (rowH + gap);
    fill(10, y0, W - 10, y0 + rowH, [248, 248, 248]);
    for (const w of row.readings) fill(x(w.t0), y0, x(w.t1) + 1, y0 + rowH, [226, 241, 226]);
    for (let s = 0; s <= Math.floor(seconds); s++) fill(x(s), y0, x(s) + 1, y0 + rowH, [215, 215, 215]);
    for (let i = 1; i < row.area.length; i++) {
      const v = Math.min(row.area[i], cap) / cap, xa = x((i - 1) / fps), xb = Math.max(xa + 1, x(i / fps));
      fill(xa, y0 + rowH - v * rowH, xb, y0 + rowH, row.color);
      if (row.area[i] < g.stillAreaPct) fill(xa, y0 + rowH + 3, xb, y0 + rowH + 9, [210, 40, 40]);
    }
    for (const hold of row.holds.filter(h => h.start < seconds)) fill(x(hold.start), y0 + rowH + 11, Math.max(x(hold.start) + 1, x(hold.end)), y0 + rowH + 17, [138, 79, 191]);
    for (const cut of row.cuts) fill(x(cut.t) - 1, y0, x(cut.t) + 2, y0 + rowH, cut.registered ? [150, 150, 150] : [20, 20, 20]);
  });
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-frames:v', '1', file], {input: buf});
  if (r.status !== 0) throw new Error(`运动量条 PNG 编码失败：${String(r.stderr).slice(0, 200)}`);
  return file;
}

function parseWindows(text) {
  if (!text) return [];
  return String(text).split(',').filter(Boolean).map(part => {
    const [a, b] = part.split(':').map(Number);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) throw new Error(`读字窗口格式应为 起秒:止秒，收到 ${part}`);
    return {t0: a, t1: b};
  });
}

function parseTimes(text) {
  if (!text) return [];
  return String(text).split(',').filter(Boolean).map(part => {
    const t = Number(part);
    if (!Number.isFinite(t) || t < 0) throw new Error(`切点格式应为 秒,秒，收到 ${part}`);
    return t;
  });
}

export function loadBenchmark(name, root = path.dirname(fileURLToPath(import.meta.url))) {
  if (!name) return null;
  const file = fs.existsSync(name) ? name : path.join(root, 'stillness-profiles.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(data.area)) return data;
  const hit = (data.profiles || []).find(p => p.id === name);
  if (!hit) throw new Error(`没有名为 ${name} 的对标曲线；可选：${(data.profiles || []).map(p => p.id).join('、')}`);
  return hit;
}

const HELP = `node scripts/stillness.mjs --video <preview.mp4> --out <新的输出目录> [--reading 起秒:止秒,…] [--cut 秒,…] [--benchmark ep08-d07-v04|ep05-d03-b-v4|<曲线.json>] [--ffmpeg ffmpeg]
同时量逐帧静止、构图多久没变和一帧换场。输出 stillness.json，以及运动量条 stillness.png／stillness.svg（加 --benchmark 时同图对照）。退出码：0 通过；2 未通过；1 无法测量或参数错误。
读字窗口只登记画面上真有字要读的时段，每秒约 5 个字、至少 1 秒；“方便比较”不算读字。构图项未通过时回到看点和事件改，补小动作过不了。
--cut 只登记章与章之间或用户确认的断点；同一章里的一帧换场要改成连续过渡，不能靠登记放行。`;

export function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--help' || k === '-h') { console.log(HELP); return 0; }
    if (!k.startsWith('--')) throw new Error(`无法识别参数 ${k}\n${HELP}`);
    args[k.slice(2)] = argv[++i];
  }
  if (!args.video || !args.out) { console.error(HELP); return 1; }
  if (fs.existsSync(args.out) && fs.readdirSync(args.out).length) { console.error(`输出目录已存在且不为空，拒绝覆盖：${args.out}`); return 1; }
  let measured;
  try { measured = measureStillness(args.video, {ffmpeg: args.ffmpeg || 'ffmpeg'}); }
  catch (err) { console.error(String(err.message || err)); return 1; }
  const readings = parseWindows(args.reading);
  const allowedCuts = parseTimes(args.cut);
  const result = scoreStillness({area: measured.area, fps: measured.fps, comp: measured.comp, cuts: measured.cuts, allowedCuts, readings});
  const benchmark = loadBenchmark(args.benchmark);
  fs.mkdirSync(args.out, {recursive: true});
  const report = {
    video: path.resolve(args.video), duration: round(measured.duration), ...result,
    benchmark: benchmark ? {id: benchmark.id, title: benchmark.title, ratio: benchmark.stats?.ratio, longestSec: benchmark.stats?.longestSec,
      compositionHoldShare: benchmark.composition?.holdShare ?? null, compositionLongestHoldSec: benchmark.composition?.longestHoldSec ?? null} : null,
    area: measured.area.map(v => round(v, 3)),
  };
  fs.writeFileSync(path.join(args.out, 'stillness.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(args.out, 'stillness.svg'), stillnessSvg({area: measured.area, fps: measured.fps, comp: measured.comp, cuts: measured.cuts, allowedCuts, readings, title: path.basename(args.video), benchmark}));
  stillnessPng({area: measured.area, fps: measured.fps, comp: measured.comp, cuts: measured.cuts, allowedCuts, readings, benchmark, file: path.join(args.out, 'stillness.png'), ffmpeg: args.ffmpeg || 'ffmpeg'});
  console.log(`${result.status}：几乎不动 ${(result.measured.ratio * 100).toFixed(1)}%，最长连续 ${result.measured.longestSec} 秒${compText(result.measured.composition)}${cutText(result.measured.cuts)}。${[...result.reasons, ...result.review].join(' ')}`);
  return result.status === '通过' ? 0 : result.status === '未通过' ? 2 : 1;
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try { process.exitCode = main(); } catch (err) { console.error(String(err.message || err)); process.exitCode = 1; }
}
