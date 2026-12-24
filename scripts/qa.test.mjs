import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('.', import.meta.url));
const env = { ...process.env, LC_ALL: 'zh_CN.UTF-8', QA_FPS: undefined, QA_REGIONS: undefined, QA_FLASH_OK: undefined };

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), '成片 测试-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const fps of [30, 60]) {
  test(`${fps} 帧成片按项目帧率核对，默认只认 30 帧`, t => {
    const dir = workspace(t);
    const video = join(dir, '样片.mp4');
    const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=gray:s=1280x720:r=${fps}:d=1`,
      '-f', 'lavfi', '-i', 'sine=f=1000:d=1,volume=5dB', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', video],
    { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const qa = (out, overrides) => spawnSync('bash', ['qa.sh', video, '', join(dir, out)],
      { cwd, encoding: 'utf8', env: { ...env, ...overrides } });
    const base = qa('默认');
    assert.equal(base.status, fps === 30 ? 0 : 1, base.stderr + base.stdout);
    assert.match(base.stdout, fps === 30 ? /过 +帧率 30\/1（要 30）/ : /不过 +帧率 60\/1（要 30）/);
    if (fps === 30) return;

    const regions = join(dir, '区域.json');
    writeFileSync(regions, JSON.stringify([{ id: '画面', start: 0, end: 1, box: [0, 0, 1, 1] }]));
    const options = { QA_FPS: '60', QA_REGIONS: regions };
    const ok = qa('指定', options);
    assert.equal(ok.status, 0, ok.stderr + ok.stdout);
    assert.match(ok.stdout, /过 +帧率 60\/1（要 60）/);
    assert.equal(JSON.parse(readFileSync(join(dir, '指定', 'local-motion.json'), 'utf8')).fps, 60);
    const reused = qa('指定', options);
    assert.equal(reused.status, 1, reused.stderr + reused.stdout);
    assert.match(reused.stdout, /不过 +局部检查未完成/);
  });

  test(`${fps} 帧探针保留刚好 0.4 秒的遮挡，剔除少一次采样的遮挡`, t => {
    const file = join(workspace(t), '探针.txt');
    const count = fps * 0.4 / 3;
    const lines = Array.from({ length: count }, (_, i) =>
      `PROBE ${fps + 3 * i} [挡]标题@1${i ? ' | [卡]短暂@2' : ''}`);
    writeFileSync(file, lines.join('\n'));
    const result = spawnSync('python3', ['probe_sum.py', file, '0.4'],
      { cwd, encoding: 'utf8', env: { ...env, QA_FPS: fps === 30 ? undefined : '60' } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '1.0-   1.4 ( 0.4s) [挡]标题');
  });
}

test('两处都拒绝空值、非指定帧率和表达式', () => {
  for (const QA_FPS of ['', '29.97', '48', '30+30']) {
    for (const [cmd, script] of [['bash', 'qa.sh'], ['python3', 'probe_sum.py']]) {
      const result = spawnSync(cmd, [script, '/dev/null'], { cwd, encoding: 'utf8', env: { ...env, QA_FPS } });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /QA_FPS/);
    }
  }
});
