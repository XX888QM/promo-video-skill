#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { PIX } from './lib/frames.mjs';
import { probe, readRegions } from './lib/regions.mjs';

const size = 512;
const round = n => Math.round(n * 1e6) / 1e6;

async function decode(video, fps, onFrame) {
  const filter = `settb=AVTB,setpts=PTS-STARTPTS,scale=${size}:${size}:flags=area,format=gray,` +
    "metadata=add:key=check:value=1,metadata=print:key=check:file='pipe\\:3'";
  const ff = spawn('ffmpeg', ['-v', 'error', '-nostdin', '-xerror', '-protocol_whitelist', 'file', '-i', video,
    '-map', '0:V:0', '-vf', filter, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
    { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  let count = 0, offset = 0, timestamps = 0, irregular = false;
  let previous = Buffer.alloc(size * size), current = Buffer.alloc(size * size);
  ff.stderr.resume();
  createInterface({ input: ff.stdio[3] }).on('line', line => {
    const match = /^frame:(\d+)\s+pts:\s*(-?\d+)/.exec(line);
    if (!match) return;
    const tolerance = Math.min(0.001001, 0.25 / fps);
    if (+match[1] !== timestamps || Math.abs(+match[2] / 1e6 - timestamps / fps) > tolerance) irregular = true;
    timestamps++;
  });
  ff.stdout.on('data', chunk => {
    for (let i = 0; i < chunk.length;) {
      const bytes = chunk.copy(current, offset, i);
      i += bytes;
      offset += bytes;
      if (offset !== current.length) continue;
      if (count) onFrame(count, previous, current);
      [previous, current] = [current, previous];
      count++;
      offset = 0;
    }
  });
  const [code] = await once(ff, 'close');
  if (code !== 0 || !count || offset) throw new Error('视频解码失败或画面不完整');
  if (irregular || timestamps !== count) throw new Error('帧时间戳缺失或间隔不均匀，仅支持恒定帧率视频');
  return count;
}

function measure({ id, start, end, box }, fps) {
  const [x, y, w, h] = box;
  const x0 = Math.ceil(x * size), x1 = Math.floor((x + w) * size);
  const y0 = Math.ceil(y * size), y1 = Math.floor((y + h) * size);
  const first = Math.ceil(start * fps - 1e-8), stop = Math.ceil(end * fps - 1e-8);
  const tiny = x1 - x0 < 4 || y1 - y0 < 4;
  const threshold = Math.max(3, Math.ceil((x1 - x0) * (y1 - y0) * 0.005));
  const historyIntervals = 12;
  const recent = [], candidates = [];
  let updates = 0, moving = false, previousHold = null, incomplete = false;

  function record(frame) {
    updates++;
    if (recent.length && frame - recent.at(-1) > Math.max(3, Math.ceil(fps / 8))) recent.length = 0;
    recent.push(frame);
    if (recent.length > historyIntervals + 1) recent.shift();
    if (recent.length < 8) return;
    moving = true;
    const holds = [];
    for (let i = 1; i < recent.length; i++) {
      if (recent[i] - recent[i - 1] > 1) holds.push(i);
    }
    if (holds.length < 3) return;
    const [a, b, c] = holds.slice(-3);
    const dense = a >= recent.length - 7;
    const periodic = b - a >= 4 && b - a === c - b;
    if (!dense && !periodic) return;
    const startFrame = dense ? recent.at(-8) : recent[0];
    const last = candidates.at(-1), endFrame = frame + 1;
    if (last && last.endFrame >= startFrame) {
      last.endFrame = endFrame;
    } else {
      candidates.push({ startFrame, endFrame });
    }
  }

  function step(frame, prev, curr) {
    if (tiny || frame <= first || frame >= stop) return;
    let changed = 0;
    for (let row = y0; row < y1; row++) {
      for (let i = row * size + x0; i < row * size + x1; i++) {
        if (Math.abs(curr[i] - prev[i]) > PIX && ++changed >= threshold) return record(frame);
      }
    }
    if (frame === first + 1 || recent.at(-1) === frame - 1) {
      if (previousHold !== null && frame - previousHold <= historyIntervals / 2 + 1) incomplete = true;
      previousHold = frame;
    }
  }

  function report(count) {
    const duration = count / fps;
    if (end > duration + 1e-6) throw new Error(`${id} 的结束时间超过视频时长 ${round(duration)} 秒`);
    const frames = Math.max(0, Math.min(stop, count) - first);
    const status = candidates.length ? 'suspect' : moving && !incomplete ? 'clear' : 'inconclusive';
    const reason = tiny ? '区域太小' : frames < 9 ? '窗口太短' : !moving ? '静止或连续运动不足'
      : candidates.length ? '运动中反复隔帧更新，请回放核对'
      : incomplete ? '有多次停顿，间隔证据不足以确认规律' : '未发现反复隔帧更新';
    return { id, start, end, box, status, reason, frames, updates,
      estimatedUpdatesPerSecond: status === 'inconclusive' ? null : round(updates * fps / (frames - 1)),
      candidates: candidates.map(({ startFrame, endFrame }) => ({
        startFrame, endFrame, start: round(startFrame / fps), end: Math.min(end, round(endFrame / fps)),
      })) };
  }
  return { step, report };
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 2) throw new Error('用法：node local-motion.mjs VIDEO REGIONS.json');
  const [video, file] = args.map(name => resolve(name));
  if (!statSync(video).isFile() || !statSync(file).isFile()) throw new Error('请输入本地普通文件');
  const regions = readRegions(file);
  const { fps, expected, image } = probe(video);
  if (image) throw new Error('请输入视频文件，单张图片无法测量更新频率');
  const meters = regions.map(region => measure(region, fps));
  const count = await decode(video, fps, (frame, a, b) => {
    for (const meter of meters) meter.step(frame, a, b);
  });
  if (expected > 0 && expected !== count) throw new Error('视频解码帧数与标注帧数不一致');
  console.log(JSON.stringify({ fps, regions: meters.map(meter => meter.report(count)) }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
