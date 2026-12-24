import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./variants.mjs', import.meta.url));

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), '开头 预览-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = join(cwd, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  };
  write('src/index.tsx', 'export {};');
  write('public/body.mp4', 'body');
  write('timings.json', [0, 1]);
  write('a.wav', 'take 1');
  const manifest = {
    entry: 'src/index.tsx', composition: 'Demo', frames: 12, props: { product: '相机' },
    inputs: ['timings.json'],
    variants: [
      { id: 'A', props: { hook: 'a' }, inputs: ['a.wav'], seconds: 4, costFen: 10 },
      { id: 'B', props: { hook: 'b' }, seconds: 2, costFen: 0 },
    ],
  };
  const run = (cmd, arg = 'plan.json', failHook) => {
    const result = spawnSync(process.execPath, [script, cmd, arg], {
      cwd, encoding: 'utf8', env: { ...process.env, FAIL_HOOK: failHook },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { cwd, write, manifest, run, ok };
}

test('锁定素材按内容校验，拒绝被替换的文件、越界路径及锁定字段覆盖', t => {
  const { cwd, write, manifest, run, ok } = project(t);
  const body = ok('pin', 'body.mp4');
  assert.deepEqual(body, { file: 'body.mp4', sha256: createHash('sha256').update('body').digest('hex') });
  manifest.locked = { body };
  write('plan.json', manifest);
  ok('plan');
  write('outside.mp4', 'body');
  symlinkSync('../outside.mp4', join(cwd, 'public/link.mp4'));
  for (const file of ['../outside.mp4', 'link.mp4']) {
    assert.notEqual(run('pin', file).status, 0, file);
    write('plan.json', { ...manifest, locked: { body: { ...body, file } } });
    assert.notEqual(run('plan').status, 0, file);
  }
  for (const props of [manifest.props, manifest.variants[0].props]) {
    props.body = 'other.mp4';
    write('plan.json', manifest);
    assert.notEqual(run('plan').status, 0);
    delete props.body;
  }
  write('plan.json', manifest);
  write('public/body.mp4', 'edit');
  assert.notEqual(run('plan').status, 0);
});

test('计划只读，分别计算时间和费用，缺报价时保留未知值', t => {
  const { cwd, write, manifest, ok } = project(t);
  write('plan.json', manifest);
  const before = readdirSync(cwd, { recursive: true });
  const plan = ok('plan');
  assert.deepEqual(readdirSync(cwd, { recursive: true }), before);
  assert.deepEqual(plan.variants.map(v => [v.id, v.status]), [['A', 'pending'], ['B', 'pending']]);
  assert.deepEqual(plan.remaining, { count: 2, seconds: 6, costFen: 10 });
  delete manifest.variants[1].costFen;
  write('plan.json', manifest);
  assert.deepEqual(ok('plan').remaining, { count: 2, seconds: 6, costFen: null });
  write('plan.json', { entry: manifest.entry, composition: 'Demo', frames: 1, variants: [{ id: 'A', costFen: 0 }] });
  assert.deepEqual(ok('plan').remaining, { count: 1, seconds: null, costFen: 0 });
});

test('拒绝残缺清单、重复或越界编号和非法估算', t => {
  const { write, manifest, run, ok } = project(t);
  write('plan.json', manifest);
  ok('plan');
  const [a, b] = manifest.variants;
  for (const change of [
    { entry: undefined }, { composition: undefined }, { frames: 0 }, { variants: [] },
    ...[{ id: 'A' }, { id: '../B' }, { seconds: -1 }, { costFen: 1.5 }]
      .map(fields => ({ variants: [a, { ...b, ...fields }] })),
  ]) {
    write('plan.json', { ...manifest, ...change });
    assert.notEqual(run('plan').status, 0, JSON.stringify(change));
  }
});

function clip(cwd, file, frames, color = 'gray') {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${color}:s=160x90:r=30`,
    '-frames:v', String(frames), '-c:v', 'libx264', '-movflags', '+faststart', file], { cwd });
}

function previewProject(t) {
  const fixture = project(t);
  const { cwd, write, manifest, ok } = fixture;
  clip(cwd, 'public/body.mp4', 12);
  manifest.locked = { body: ok('pin', 'body.mp4') };
  write('plan.json', manifest);
  write('node_modules/@remotion/bundler/index.js', `
    const fs = require('node:fs');
    const {dirname, join, resolve} = require('node:path');
    exports.bundle = async ({rootDir, entryPoint, outDir, publicDir}) => {
      let dir = dirname(entryPoint);
      while (!fs.existsSync(join(dir, 'public')) && dirname(dir) !== dir) dir = dirname(dir);
      fs.symlinkSync(resolve(rootDir ?? dir, publicDir ?? 'public'), join(outDir, 'public'));
      return outDir;
    };
  `);
  write('node_modules/@remotion/renderer/index.js', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    exports.selectComposition = async ({id}) => {
      assert.equal(id, JSON.parse(fs.readFileSync('plan.json')).composition);
      return {width: 160, height: 90, fps: 30, durationInFrames: 30};
    };
    exports.renderMedia = async ({serveUrl, outputLocation, inputProps, frameRange}) => {
      assert.deepEqual(frameRange, [0, 11]);
      assert.equal(inputProps.product, '相机');
      assert.equal(inputProps.body, 'body.mp4');
      assert.ok(['a', 'b'].includes(inputProps.hook));
      if (inputProps.hook === process.env.FAIL_HOOK) {
        fs.writeFileSync(outputLocation, 'partial');
        throw Error('interrupted');
      }
      fs.copyFileSync(fs.existsSync('sample.mp4') ? 'sample.mp4' : serveUrl + '/public/' + inputProps.body, outputLocation);
    };
  `);
  return fixture;
}

for (const composition of ['Demo', '预览-1']) {
  test(`嵌套入口的 ${composition} 使用工程根锁定正文，忽略附近同名素材`, t => {
    const { cwd, write, manifest, ok } = previewProject(t);
    write('src/nested/index.tsx', 'export {};');
    write('src/nested/package.json', {});
    mkdirSync(join(cwd, 'src/nested/public'));
    clip(cwd, 'src/nested/public/body.mp4', 12, 'red');
    write('plan.json', { ...manifest, entry: 'src/nested/index.tsx', composition });
    const { variants } = ok('preview');
    assert.deepEqual(variants.map(v => v.status), ['rendered', 'rendered']);
    for (const { file } of variants) {
      const hash = createHash('sha256').update(readFileSync(resolve(cwd, file))).digest('hex');
      assert.equal(hash, manifest.locked.body.sha256);
    }
  });
}

test('第二段中断后只补第二段，单段输入和公共输入分别影响复用', t => {
  const { cwd, write, run, ok } = previewProject(t);
  assert.notEqual(run('preview', 'plan.json', 'b').status, 0);
  const plan = ok('plan');
  assert.deepEqual(plan.variants.map(v => v.status), ['reuse', 'pending']);
  assert.deepEqual(plan.remaining, { count: 1, seconds: 2, costFen: 0 });
  const { variants } = ok('preview', 'plan.json', 'a');
  assert.deepEqual(variants.map(v => v.status), ['reuse', 'rendered']);
  assert.match(variants[1].file, /\.mp4$/);
  assert.deepEqual(readFileSync(resolve(cwd, variants[1].file)), readFileSync(join(cwd, 'public/body.mp4')));
  assert.deepEqual(ok('plan').remaining, { count: 0, seconds: 0, costFen: 0 });
  write('a.wav', 'take 2');
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'reuse']);
  write('timings.json', [0, 2]);
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'pending']);
});

test('没有实际解码记录的旧版不能直接复用', t => {
  const {cwd, ok} = previewProject(t);
  const [a] = ok('preview').variants;
  const marker = join(dirname(resolve(cwd, a.file)), 'done.json');
  const done = JSON.parse(readFileSync(marker, 'utf8'));
  delete done.decodedFrames;
  writeFileSync(marker, JSON.stringify(done));
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'reuse']);
});

test('替换或清空已完成的预览只重做该版，保留原路径内容', t => {
  const { cwd, ok } = previewProject(t);
  let [a, b] = ok('preview').variants;
  clip(cwd, 'other.mp4', 12, 'red');
  for (const content of [readFileSync(join(cwd, 'other.mp4')), Buffer.alloc(0)]) {
    const old = realpathSync(resolve(cwd, a.file));
    assert.ok(old.startsWith(realpathSync(cwd) + '/'));
    writeFileSync(old, content);
    assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'reuse']);
    const { variants } = ok('preview', 'plan.json', 'b');
    assert.deepEqual(variants.map(v => v.status), ['rendered', 'reuse']);
    assert.equal(variants[1].file, b.file);
    assert.deepEqual(readFileSync(old), content);
    assert.deepEqual(ok('plan').variants.map(v => v.status), ['reuse', 'reuse']);
    a = variants[0];
  }
});

test('改估算仍复用，修改单版参数只重做该版，修改导入源码则全量失效', t => {
  const { write, manifest, ok } = previewProject(t);
  write('src/index.tsx', "import './styles.css'; export { title } from './parts/title';");
  write('src/styles.css', '');
  write('src/parts/title.ts', "export const title = '旧';");
  const first = ok('preview').variants;
  const [a, b] = manifest.variants;
  a.costFen = 30;
  b.seconds = 8;
  write('plan.json', manifest);
  const next = ok('preview').variants;
  assert.deepEqual(next.map(v => [v.status, v.file]), first.map(v => ['reuse', v.file]));
  a.props.color = 'red';
  write('plan.json', manifest);
  assert.deepEqual(ok('plan').remaining, { count: 1, seconds: 4, costFen: 30 });
  assert.deepEqual(ok('preview').variants.map(v => v.status), ['rendered', 'reuse']);
  write('src/styles.css', 'body { color: red; }');
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'pending']);
  write('src/styles.css', '');
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['reuse', 'reuse']);
  write('src/parts/title.ts', "export const title = '新';");
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'pending']);
});

test('渲染器返回成功仍须拒绝伪造和少一帧的输出，不得标为完成', t => {
  const { cwd, write, run, ok } = previewProject(t);
  write('sample.mp4', 'not a video');
  assert.notEqual(run('preview').status, 0);
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'pending']);
  clip(cwd, 'sample.mp4', 11);
  assert.notEqual(run('preview').status, 0);
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'pending']);
  clip(cwd, 'sample.mp4', 12);
  assert.deepEqual(ok('preview').variants.map(v => v.status), ['rendered', 'rendered']);
});

test('拒绝容器标称 12 帧但解码不足 12 帧的截尾视频', t => {
  const { cwd, run, ok } = previewProject(t);
  const sample = join(cwd, 'sample.mp4');
  clip(cwd, sample, 12);
  const probe = (...args) => execFileSync('ffprobe', ['-v', 'quiet', ...args, sample], { encoding: 'utf8' });
  const offsets = probe('-show_entries', 'packet=pos', '-of', 'csv=p=0').trim().split('\n');
  truncateSync(sample, Number(offsets.at(-1)));
  const [stream] = JSON.parse(probe('-count_frames', '-show_entries', 'stream=nb_frames,nb_read_frames', '-of', 'json')).streams;
  assert.equal(Number(stream.nb_frames), 12);
  assert.ok(Number(stream.nb_read_frames) < 12);
  assert.notEqual(run('preview').status, 0);
  assert.deepEqual(ok('plan').variants.map(v => v.status), ['pending', 'pending']);
});
