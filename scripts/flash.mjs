#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { diffProfile, bursts } from './lib/frames.mjs';

const [video, allowArg = ''] = process.argv.slice(2);
if (!video) { console.error('用法：node flash.mjs <成片.mp4> [允许的秒数,逗号分隔]'); process.exit(2); }
const allow = allowArg.split(',').filter(Boolean).map(Number);

const [w, h, rate] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'csv=p=0', video]).toString().trim().split(',');
const [a, b] = rate.split('/').map(Number), fps = a / (b || 1);
const prof = await diffProfile(video, { w: +w, h: +h });
const flashes = prof.flashes.map(k => k / fps).filter(t => !allow.some(x => Math.abs(x - t) <= 2 / fps));
const runs = bursts(prof, fps);

const s = t => t.toFixed(2) + 's';
console.log(`单帧闪：${flashes.length ? flashes.map(s).join(' ') : '没有'}`);
console.log(`连闪（纹理/笔触在抖）：${runs.length ? runs.map(r => `${s(r.t0)}~${s(r.t1)} 共${r.n}次`).join('；') : '没有'}`);
process.exit(flashes.length || runs.length ? 1 : 0);
