import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { probe, readRegions } from './lib/regions.mjs';

const usage = '用法：node review-region.mjs 当前视频或图片 区域.json 新目录 [--before 旧视频或参考图]';
const readMedia = name => {
  const path = resolve(name);
  if (!statSync(path).isFile()) throw new Error('需要本地普通文件');
  const info = probe(path);
  if (!info.image && !(info.duration > 0)) throw new Error('无法确定视频时长');
  return { path, ...info };
};

function position(media, time, start = 0, end = media.duration) {
  if (media.image) return { media, time: 0, seek: 0 };
  if (time >= media.duration || end > media.duration + 1e-6) throw new Error('选定时间超出视频时长');
  const frame = Math.max(Math.ceil(start * media.fps - 1e-7), Math.floor(time * media.fps + 1e-7));
  if (frame / media.fps >= end) throw new Error('时间段内没有可取的帧');
  return { media, time, seek: Math.max(0, (frame - 0.25) / media.fps), start, end };
}

function column(i, [x, y, w, h]) {
  const fit = 'scale=640:360:force_original_aspect_ratio=decrease:reset_sar=1,pad=640:360:(ow-iw)/2:(oh-ih)/2:color=0x18202a';
  return [
    `[${i}:V:0]trim=end_frame=1,showinfo@pick${i},setpts=PTS-STARTPTS,format=rgb24,split[wide${i}][detail${i}]`,
    `[wide${i}]drawbox=x=iw*${x}:y=ih*${y}:w=iw*${w}:h=ih*${h}:color=0xffb629:t=4,${fit}[top${i}]`,
    `[detail${i}]crop=w=max(1\\,iw*${w}):h=max(1\\,ih*${h}):x=iw*${x}:y=ih*${y}:exact=1,${fit}[bottom${i}]`,
    `[top${i}][bottom${i}]vstack[col${i}]`,
  ];
}

function capture(picks) {
  const inputs = picks.flatMap(({media, seek}) => [
    ...(!seek ? [] : ['-ss', seek.toFixed(8)]), '-protocol_whitelist', 'file', '-i', media.path,
  ]);
  const filters = picks.flatMap(({box}, i) => column(i, box));
  if (picks.length === 2) filters.push('[col0][col1]hstack[pair]');
  const result = spawnSync('ffmpeg', [
    '-nostdin', '-hide_banner', '-xerror', '-copyts', '-start_at_zero', ...inputs,
    '-filter_complex', filters.join(';'), '-map', picks.length === 2 ? '[pair]' : '[col0]',
    '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
  ], { maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.length) throw new Error('提取对照图失败，请核对时间点及媒体格式');
  const samples = picks.map(({media, time, box, start, end}, i) => {
    const name = basename(media.path);
    if (media.image) return { name, box };
    const actual = Number(result.stderr.toString().match(new RegExp('showinfo@pick' + i + '[^\\n]*pts_time:\\s*([0-9.eE+-]+)'))?.[1]);
    if (!Number.isFinite(actual) || actual < start - 1e-6 || actual >= end ||
        Math.abs(actual - time) > 1 / media.fps + 1e-5) throw new Error('无法核对实际帧时间，请改用恒定帧率片段');
    return { name, box, requested: time, actual };
  });
  return { png: result.stdout, samples };
}

try {
  const { values, positionals } = parseArgs({allowPositionals: true, options: {before:{type:'string'}}});
  if (positionals.length !== 3 || values.before === '') throw new Error(usage);
  const [video, file, directory] = positionals;
  const current = readMedia(video);
  const before = values.before && readMedia(values.before);
  const jobs = readRegions(file).map(r => {
    const at = r.at ?? (r.start + r.end) / 2;
    const picks = [{...position(current, at, r.start, r.end), box:r.box}];
    if (before) {
      const first = r.beforeAt === undefined ? r.start : 0;
      picks.unshift({...position(before, r.beforeAt ?? at, first), box:r.beforeBox ?? r.box});
    }
    return { r, picks };
  });
  mkdirSync(directory);
  const report = [];
  for (const {r, picks} of jobs) {
    const {png, samples} = capture(picks);
    const image = r.id + '.png';
    writeFileSync(join(directory, image), png, {flag:'wx'});
    report.push({ id:r.id, start:r.start, end:r.end, issue:r.issue, target:r.target, image,
      before: before ? samples[0] : undefined, current:samples.at(-1) });
  }
  writeFileSync(join(directory, 'review.json'), JSON.stringify(report, null, 2) + '\n', {flag:'wx'});
  console.log(`已生成 ${report.length} 张定位图${before ? '（左侧为旧版或参考图，右侧为当前版本）' : ''}，请回放核对动作。`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
