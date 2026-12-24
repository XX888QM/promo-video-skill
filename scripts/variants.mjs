import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {probe} from './lib/regions.mjs';

const root = realpathSync('.');
const output = join(root, 'out', 'variants');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function sha256(file, allowEmpty = false) {
  const stat = lstatSync(file);
  if (!stat.isFile() || (!allowEmpty && !stat.size)) throw new Error('需要非空普通文件：' + file);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function local(file, base = root) {
  if (typeof file !== 'string' || !file.trim() || isAbsolute(file) || file.includes('\\')
      || file.split('/').some(p => !p || p === '.' || p === '..')) {
    throw new Error('请使用项目内的相对文件路径');
  }
  const path = join(base, file);
  if (realpathSync(path) !== path) throw new Error('输入路径不能经过软链接：' + file);
  return path;
}

async function pin(file) {
  return {file, sha256: await sha256(local(file, join(root, 'public')))};
}

function fields(obj, names) {
  if (!record(obj) || Object.keys(obj).some(k => !names.includes(k))) {
    throw new Error('请核对清单字段，允许 ' + names.join('、'));
  }
}

async function inputs(files = [], allowEmpty = false) {
  if (!Array.isArray(files)) throw new Error('inputs 应为文件路径数组');
  const hashes = [];
  for (const file of files) hashes.push([file, await sha256(local(file), allowEmpty)]);
  return hashes;
}

async function shared(spec) {
  const files = new Set([spec.entry]);
  for (const file of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.json']) {
    if (existsSync(file)) files.add(file);
  }
  function collect(dir) {
    for (const item of readdirSync(local(dir), {withFileTypes: true})) {
      if (item.name === 'node_modules' || item.name === '.DS_Store') continue;
      if (item.isSymbolicLink()) throw new Error('源码目录中有软链接：' + item.name);
      const path = join(dir, item.name);
      if (item.isDirectory()) collect(path);
      else if (item.isFile()) files.add(path);
    }
  }
  if (existsSync('src')) collect('src');
  const locked = {};
  for (const [name, value] of Object.entries(spec.locked ?? {})) {
    fields(value, ['file', 'sha256']);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || Object.hasOwn(spec.props ?? {}, name)) {
      throw new Error('锁定参数名无效或冲突：' + name);
    }
    if ((await pin(value.file)).sha256 !== value.sha256) throw new Error('锁定素材已变化：' + name);
    locked[name] = value.file;
  }
  return {locked, hash: digest([spec.entry, spec.composition, spec.frames, spec.locked,
    await inputs([...files].sort(), true), await inputs(spec.inputs)])};
}

async function previous(key, dirs, frames) {
  for (const dir of dirs) {
    if (!dir.isDirectory() || !dir.name.startsWith(key.slice(0, 16) + '-')) continue;
    const path = join(output, dir.name), file = join(path, 'preview.mp4');
    try {
      const marker = join(path, 'done.json');
      if (!lstatSync(marker).isFile()) continue;
      const done = read(marker);
      if (done?.key !== key || done.decodedFrames !== frames) continue;
      const stat = lstatSync(file);
      if (stat.isFile() && stat.size && await sha256(file) === done.sha256) return file;
    } catch (err) {
      if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    }
  }
}

function remaining(jobs) {
  const pending = jobs.filter(j => !j.file);
  const sum = field => {
    if (pending.some(j => j[field] == null)) return null;
    const total = pending.reduce((s, j) => s + j[field], 0);
    if (!Number.isSafeInteger(total)) throw new Error('估算合计超出安全范围');
    return total;
  };
  return {count: pending.length, seconds: sum('seconds'), costFen: sum('costFen')};
}

function verifyPreview(file, frames, fps) {
  const info = probe(file);
  const result = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-xerror', '-protocol_whitelist', 'file',
    '-i', file, '-map', '0:V:0', '-map', '0:a?', '-fps_mode', 'passthrough',
    '-progress', 'pipe:1', '-f', 'null', '-'], {encoding: 'utf8'});
  if (result.error) throw result.error;
  const decoded = Number(result.stdout.match(/^frame=\d+$/gm)?.at(-1)?.slice(6));
  if (result.status !== 0 || result.stderr.trim() || decoded !== frames
      || info.expected !== frames || Math.abs(info.fps - fps) > 0.001) {
    throw new Error('预览解码失败或帧数、帧率不符：' + file);
  }
  return decoded;
}

async function batch(mode, file) {
  const spec = read(file);
  fields(spec, ['entry', 'composition', 'frames', 'props', 'inputs', 'locked', 'variants']);
  if (typeof spec.composition !== 'string' || !/^[A-Za-z0-9\u4E00-\u9FFF-]+$/.test(spec.composition)
      || !Number.isSafeInteger(spec.frames) || spec.frames < 1 || !Array.isArray(spec.variants)
      || !spec.variants.length || (spec.props !== undefined && !record(spec.props))
      || (spec.locked !== undefined && !record(spec.locked))) {
    throw new Error('需要合成名、正整数 frames 和非空 variants 列表，props 与 locked 应为对象');
  }
  for (const path of [join(root, 'out'), output]) {
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (stat && !stat.isDirectory()) throw new Error('输出目录不可用：' + path);
  }
  const dirs = existsSync(output) ? readdirSync(output, {withFileTypes: true}) : [];
  const common = await shared(spec);
  const ids = new Set(), jobs = [];
  for (const row of spec.variants) {
    fields(row, ['id', 'props', 'inputs', 'seconds', 'costFen']);
    const {id, props = {}, inputs: extra, seconds, costFen} = row;
    if (typeof id !== 'string' || !/^[\p{L}\p{N}_-]{1,48}$/u.test(id) || ids.has(id)) {
      throw new Error('版本编号无效或重复');
    }
    ids.add(id);
    if (!record(props) || Object.keys(common.locked).some(k => Object.hasOwn(props, k))) {
      throw new Error(id + ' 的 props 无效或覆盖了锁定素材');
    }
    for (const n of [seconds, costFen]) {
      if (n != null && (!Number.isSafeInteger(n) || n < 0)) throw new Error(id + ' 的估算应为非负整数');
    }
    const inputProps = {...spec.props, ...props, ...common.locked};
    const sources = await inputs(extra);
    const key = digest([common.hash, id, inputProps, sources]);
    const previousFile = await previous(key, dirs, spec.frames);
    jobs.push({id, key, inputProps, sources, extra, seconds, costFen,
      file: previousFile, status: previousFile ? 'reuse' : 'pending'});
  }
  const plan = remaining(jobs);
  if (mode === 'preview' && plan.count) {
    const req = createRequire(join(root, 'package.json'));
    const {bundle} = req('@remotion/bundler');
    const {selectComposition, renderMedia} = req('@remotion/renderer');
    const temp = mkdtempSync(join(tmpdir(), 'variant-bundle-'));
    try {
      const serveUrl = await bundle({rootDir: root, entryPoint: resolve(spec.entry), outDir: temp, symlinkPublicDir: true});
      mkdirSync(output, {recursive: true});
      for (const job of jobs) {
        if (job.file) continue;
        console.error('正在制作开头 ' + job.id);
        const started = performance.now();
        const options = {serveUrl, inputProps: job.inputProps, logLevel: 'error',
          onBrowserDownload: () => { throw new Error('请先核对工程已有的渲染浏览器'); }};
        const composition = await selectComposition({...options, id: spec.composition});
        if (spec.frames > composition.durationInFrames) throw new Error(job.id + ' 超出合成总帧数');
        const dir = mkdtempSync(join(output, job.key.slice(0, 16) + '-' + job.id + '-'));
        const preview = join(dir, 'preview.mp4');
        await renderMedia({...options, composition, outputLocation: preview, overwrite: false,
          codec: 'h264', frameRange: [0, spec.frames - 1], concurrency: 2, isProduction: false,
          scale: Math.min(1, 720 / Math.min(composition.width, composition.height))});
        const decodedFrames = verifyPreview(preview, spec.frames, composition.fps);
        if ((await shared(spec)).hash !== common.hash || digest(await inputs(job.extra)) !== digest(job.sources)) {
          throw new Error(job.id + ' 的输入在渲染期间变化，请重新核对');
        }
        job.elapsedMs = Math.round(performance.now() - started);
        const done = {key: job.key, sha256: await sha256(preview), decodedFrames, elapsedMs: job.elapsedMs};
        writeFileSync(join(dir, 'done.json'), JSON.stringify(done), {flag: 'wx'});
        job.file = preview;
        job.status = 'rendered';
      }
    } finally {
      rmSync(temp, {recursive: true, force: true});
    }
  }
  return {variants: jobs.map(({id, status, file, seconds, costFen, elapsedMs}) => ({id, status, file, seconds, costFen, elapsedMs})),
    remaining: remaining(jobs)};
}

try {
  const [command, file, ...rest] = process.argv.slice(2);
  if (!['pin', 'plan', 'preview'].includes(command) || !file || rest.length) {
    throw new Error('用法：node variants.mjs pin <相对 public 的文件> 或 plan|preview <清单.json>');
  }
  console.log(JSON.stringify(command === 'pin' ? await pin(file) : await batch(command, file), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
