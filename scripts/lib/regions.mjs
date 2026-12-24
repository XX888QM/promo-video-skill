import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function validBox(box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return false;
  const [x, y, w, h] = box;
  return x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1 && y + h <= 1;
}

export function readRegions(file) {
  let regions;
  try {
    regions = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('区域文件不是有效的 JSON');
    throw error;
  }
  if (!Array.isArray(regions) || !regions.length) throw new Error('区域文件应为非空数组');
  const ids = new Set();
  for (const [index, r] of regions.entries()) {
    const tag = '区域 ' + (index + 1);
    if (typeof r?.id !== 'string' || !/^[\p{L}\p{N}_-]{1,64}$/u.test(r.id) || ids.has(r.id)) {
      throw new Error(tag + ' 的 id 无效或重复');
    }
    ids.add(r.id);
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end <= r.start) {
      throw new Error(r.id + ' 需要 0 ≤ start < end，单位为秒');
    }
    if (!validBox(r.box) || (r.beforeBox !== undefined && !validBox(r.beforeBox))) {
      throw new Error(r.id + ' 的区域应为画面范围内的 [x,y,宽,高] 比例，宽高须为正数');
    }
    if (r.at !== undefined && (!Number.isFinite(r.at) || r.at < r.start || r.at >= r.end)) {
      throw new Error(r.id + ' 的 at 必须在 [start,end) 内');
    }
    if (r.beforeAt !== undefined && (!Number.isFinite(r.beforeAt) || r.beforeAt < 0)) {
      throw new Error(r.id + ' 的 beforeAt 应为非负秒数');
    }
    for (const key of ['issue', 'target']) {
      if (r[key] !== undefined && (typeof r[key] !== 'string' || !r[key].trim())) {
        throw new Error(r.id + ' 的 ' + key + ' 不能为空');
      }
    }
  }
  return regions;
}

export function probe(video) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'V:0',
    '-show_entries', 'stream=avg_frame_rate,r_frame_rate,nb_frames,duration,width,height:format=format_name,duration', '-of', 'json', video], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('无法解析本地视频');
  const { streams, format } = JSON.parse(result.stdout);
  const stream = streams?.[0];
  if (!stream) throw new Error('找不到视频流');
  const rate = value => {
    const [n, d] = String(value).split('/').map(Number);
    return n / d;
  };
  const fps = rate(stream.avg_frame_rate) || rate(stream.r_frame_rate);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('无法确定视频帧率');
  const expected = Number(stream.nb_frames);
  const duration = Number(stream.duration ?? format?.duration ?? expected / fps);
  const image = /^(image2|image2pipe|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe)$/.test(format?.format_name);
  return { fps, expected, duration, image };
}
