import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('./sfx-kit.mjs', import.meta.url));
const kit = resolve(process.env.SFX_KIT_DIR || join(homedir(), 'promo-video/工具/SFX-Kit'));
const catalogue = join(kit, 'sounds.json');
const {sounds} = JSON.parse(readFileSync(catalogue, 'utf8'));
const bar = sounds.find(({id}) => id === 'data-bar-grow');
const whoosh = sounds.find(({id}) => id === 'whoosh-fast-hard');
const barWav = join(kit, bar.file);
const speechGain = 10 ** (bar.under_voiceover_db / 20);

function run(args, kitDir = kit) {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: {...process.env, SFX_KIT_DIR: kitDir},
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function results(args) {
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function tempDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sfx-kit-test-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  return directory;
}

test('aligns the hit frame at 30 and 60 fps and trims sounds placed at frame zero', () => {
  for (const [at, fpsArgs, from, trimBefore] of [
    ['5', [], 140, 0],
    ['0', [], 0, 10],
    ['5', ['--fps', '60'], 280, 0],
    ['0', ['--fps', '60'], 0, 20],
  ]) {
    const [sound] = results([bar.id, '--at', at, ...fpsArgs]);
    assert.deepEqual([sound.id, sound.from, sound.trimBefore, sound.volume], [bar.id, from, trimBefore, 1]);
  }
  const [chineseMatch] = results(['柱状图', '--duration', '0.35']);
  assert.equal(chineseMatch.id, bar.id);
});

test('ducks only when speech overlaps the body and supports both speech JSON shapes', (t) => {
  const directory = tempDirectory(t);
  const overlapping = join(directory, 'overlapping.json');
  const afterBody = join(directory, 'after-body.json');
  writeFileSync(overlapping, JSON.stringify({lines: [{start: 4.82, dur: 0.1}]}));
  writeFileSync(afterBody, JSON.stringify([{start: 5.012, dur: 0.2}]));
  for (const options of [['--voice'], ['--speech', overlapping]]) {
    const [sound] = results([bar.id, '--at', '5', ...options]);
    assert.ok(Math.abs(sound.volume - speechGain) < 1e-5, `unexpected volume ${sound.volume}`);
  }
  const [sound] = results([bar.id, '--at', '5', '--speech', afterBody]);
  assert.equal(sound.volume, 1);
});

test('excludes sounds marked as unsuitable over speech', (t) => {
  const speech = join(tempDirectory(t), 'voice.json');
  writeFileSync(speech, JSON.stringify([{start: 4, dur: 2}]));
  assert.equal(results([whoosh.id, '--at', '5'])[0].id, whoosh.id);
  for (const options of [['--voice'], ['--speech', speech]]) {
    const result = run([whoosh.id, '--at', '5', ...options]);
    if (result.status === 0) {
      assert.ok(JSON.parse(result.stdout).every(({id}) => id !== whoosh.id));
    } else {
      assert.ok(result.status > 0);
    }
  }
});

test('exports only the preferred original WAV and protects different existing data', (t) => {
  const directory = tempDirectory(t);
  const args = ['柱状图', '--at', '5', '--out', directory];
  const exported = results(args);
  assert.equal(exported.length, 1);
  const [{file, id}] = exported;
  assert.equal(id, bar.id);
  assert.ok(isAbsolute(file));
  assert.equal(realpathSync(dirname(file)), realpathSync(directory));
  assert.equal(readdirSync(directory).length, 1);
  assert.deepEqual(readFileSync(file), readFileSync(barWav));
  assert.equal(results(args)[0].file, file);

  const existing = Buffer.from('existing file');
  writeFileSync(file, existing);
  assert.ok(run(args).status > 0);
  assert.deepEqual(readFileSync(file), existing);
});

test('rejects unknown sounds, invalid options, and invalid speech JSON', (t) => {
  const speech = join(tempDirectory(t), 'invalid.json');
  writeFileSync(speech, '{"lines":');
  for (const args of [
    ['sfx-kit-unknown-id-x71z'],
    [bar.id, '--at', '-1'],
    [bar.id, '--fps', '0'],
    [bar.id, '--duration', 'Infinity'],
    [bar.id, '--out'],
    [bar.id, '--speech', speech],
  ]) {
    assert.ok(run(args).status > 0, `accepted ${args.join(' ')}`);
  }
});

test('rejects corrupted source audio without writing an export', (t) => {
  const directory = tempDirectory(t);
  const kitCopy = join(directory, 'kit');
  const corruptWav = join(kitCopy, bar.file);
  const output = join(directory, 'out');
  mkdirSync(dirname(corruptWav), {recursive: true});
  mkdirSync(output);
  copyFileSync(catalogue, join(kitCopy, 'sounds.json'));
  copyFileSync(barWav, corruptWav);
  const intact = run([bar.id], kitCopy);
  assert.equal(intact.status, 0, intact.stderr);

  const bytes = readFileSync(barWav);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(corruptWav, bytes);

  assert.ok(run([bar.id, '--out', output], kitCopy).status > 0);
  assert.deepEqual(readdirSync(output), []);
});

test('复用本地增益不同的音效时还原响度，并且不能把人声衰减算两遍', () => {
  const reuseFile = join(kit, 'reuse.json');
  const reuse = JSON.parse(readFileSync(reuseFile, 'utf8'));
  assert.equal(Object.keys(reuse).length, 18);
  const id = 'whoosh-fast-soft';
  const [base] = results([id, '--at', '2']);
  const [voice] = results([id, '--at', '2', '--voice']);
  assert.ok(Math.abs(base.volume - 0.31624) < 1e-4);
  assert.ok(Math.abs(voice.volume / base.volume - 10 ** (voice.voiceDb / 20)) < 1e-6);
});

test('按动作长度选合适的转场，排除不合时长的选项', () => {
  const short = results(['转场', '--duration', '0.2', '--voice']);
  assert.ok(short[0].id.startsWith('whoosh-fast-'));
  assert.ok(short.every(s => !s.avoid.some(note => note.startsWith('On top of speech'))));
  assert.ok(run(['data-bar-grow', '--duration', '0.9']).status > 0);
});

test('片首的短音效保留可听主体', () => {
  for (const fps of [24,30,60]) {
    for (const id of ['click-button-soft','click-hover-firm','click-tap-soft']) {
      const [cue] = results([id,'--at','0','--fps',String(fps)]);
      assert.ok(cue.trimBefore / fps < sounds.find(s => s.id === id).timing.body_end);
    }
  }
});

test('动作词不从语义无关的英文说明中回退选音', () => {
  assert.ok(run(['转场','--duration','3']).status > 0);
  assert.ok(run(['片尾','--voice']).status > 0);
  assert.ok(results(['弹出','--duration','0.11']).every(s => s.id.endsWith('-in')));
  assert.ok(results(['消失','--duration','1.17']).every(s => ['appear-dissolve','appear-poof'].includes(s.id)));
});

test('旁白时间表语法和数值都需要有效', t => {
  const file = join(tempDirectory(t), 'speech.json');
  for (const [value, message] of [['{"lines":', /无法解析/], ['[{"start":1,"dur":-1}]', /start、dur/]]) {
    writeFileSync(file, value);
    const result = run([bar.id, '--at', '5', '--speech', file]);
    assert.ok(result.status > 0);
    assert.match(result.stderr, message);
  }
});

test('共享入口按真实目录寻找音效库并尊重显式路径', t => {
  const root = tempDirectory(t);
  const source = join(root, '共享 技能', 'promo-video', 'scripts');
  const entry = join(root, 'linked');
  mkdirSync(source, {recursive: true});
  copyFileSync(join(dirname(script), 'make_sfx.sh'), join(source, 'make_sfx.sh'));
  symlinkSync(dirname(source), entry, 'dir');
  const list = (path = '') => spawnSync('bash', [join(entry, 'scripts', 'make_sfx.sh'), '--list'], {
    encoding: 'utf8', env: {...process.env, SHOTCRAFT_DIR: path},
  });
  const library = (base, name) => {
    const audio = join(base, 'assets', 'audio');
    mkdirSync(join(audio, 'sfx'), {recursive: true});
    writeFileSync(join(audio, 'ATTRIBUTION.md'), '| `' + name + '.mp3` | `sfx/ui/` | https://example.org |\n');
  };
  assert.notEqual(list().status, 0);
  const custom = join(root, '自选库');
  library(custom, 'custom');
  library(join(root, '共享 技能', 'video-shotcraft'), 'local');
  assert.equal(list().stdout.trim(), 'ui: local');
  assert.equal(list(custom).stdout.trim(), 'ui: custom');
  rmSync(join(custom, 'assets', 'audio', 'ATTRIBUTION.md'));
  assert.notEqual(list(custom).status, 0);
});
