import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./local-motion.mjs', import.meta.url));
const left = { id: '左', start: 0, end: 2, box: [0, 0, 0.5, 0.5] };
const right = { ...left, id: '右', box: [0.5, 0, 0.5, 0.5] };

function fixture(t, rate = '60', extra = '', step = `floor(N*24/(${rate}))`) {
  const dir = mkdtempSync(join(tmpdir(), 'local-motion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const video = join(dir, '同屏 测试.mp4');
  const file = join(dir, '区域.json');
  const source = `nullsrc=s=320x180:r=${rate}:d=2,geq=lum='if(gte(Y,H/2),70,if(lt(mod(X+if(lt(X,W/2),N,${step}),32),8),200,32))':cb=128:cr=128${extra}`;
  const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', source, '-fps_mode', 'passthrough', '-c:v', 'libx264', video], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return (regions, input = video) => {
    writeFileSync(file, JSON.stringify(regions));
    return spawnSync(process.execPath, [script, input ?? file, file], { encoding: 'utf8' });
  };
}

test('60 帧同屏能区分逐帧移动、每秒更新约 24 次和静止，半开窗口不含首帧之前的变化', t => {
  const run = fixture(t);
  const result = run([left, { ...right, start: 0.5, end: 1.5 }, { ...left, id: '静止', box: [0, 0.6, 1, 0.4] }, { ...left, id: '短', end: 0.03 }]);
  assert.equal(result.status, 0, result.stderr);
  const { fps, regions } = JSON.parse(result.stdout);
  assert.equal(fps, 60);
  const [full, low, still, short] = regions;
  assert.equal(full.status, 'clear');
  assert.equal(full.estimatedUpdatesPerSecond, 60);
  assert.equal(low.status, 'suspect');
  assert.equal(low.frames, 60);
  assert.equal(low.updates, 23);
  assert.ok(Math.abs(low.estimatedUpdatesPerSecond - 24) < 1);
  assert.deepEqual(low.candidates, [{ startFrame: 33, endFrame: 89, start: 0.55, end: 1.483333 }]);
  for (const r of [still, short]) {
    assert.equal(r.status, 'inconclusive');
    assert.equal(r.estimatedUpdatesPerSecond, null);
    assert.deepEqual(r.candidates, []);
  }
});

test('只提示运动中段反复隔帧的范围，不把前后逐帧移动都算进去', t => {
  const run = fixture(t, '60', '', 'if(between(N,30,89),30+floor((N-30)*0.4),if(lt(N,30),N,N-36))');
  const result = run([right]);
  assert.equal(result.status, 0, result.stderr);
  const [region] = JSON.parse(result.stdout).regions;
  assert.equal(region.status, 'suspect');
  assert.equal(region.candidates.length, 1);
  const [c] = region.candidates;
  assert.ok(c.start > 0.4 && c.start <= 0.5 && c.end >= 1.5 && c.end < 1.6);
});

test('保留分数帧率', t => {
  const result = fixture(t, '30000/1001')([left]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.fps, 30000 / 1001);
  assert.equal(report.regions[0].status, 'clear');
});

test('30 帧片的局部每秒更新 24 次，持续每四次更新重一帧', t => {
  const result = fixture(t, '30')([left, right]);
  assert.equal(result.status, 0, result.stderr);
  const [smooth, low] = JSON.parse(result.stdout).regions;
  assert.equal(smooth.status, 'clear');
  assert.equal(low.status, 'suspect');
  assert.ok(Math.abs(low.estimatedUpdatesPerSecond - 24) < 1);
  assert.equal(low.candidates.length, 1);
  assert.ok(low.candidates[0].start < 0.2 && low.candidates[0].end > 1.8);
});

test('半秒内反复重帧但不足三个周期时报证据不足，正常移动和一次掉帧不报警', t => {
  const regions = [{ ...left, end: 0.5 }, { ...right, end: 0.5 }];
  const result = fixture(t, '30')(regions);
  assert.equal(result.status, 0, result.stderr);
  const [smooth, low] = JSON.parse(result.stdout).regions;
  assert.equal(smooth.status, 'clear');
  assert.equal(low.frames, 15);
  assert.equal(low.updates, 11);
  assert.equal(low.status, 'inconclusive');
  assert.equal(low.estimatedUpdatesPerSecond, null);
  assert.match(low.reason, /多次停顿/);
  assert.deepEqual(low.candidates, []);
  const isolated = fixture(t, '30', '', 'N-gte(N,6)')(regions);
  assert.equal(isolated.status, 0, isolated.stderr);
  assert.equal(JSON.parse(isolated.stdout).regions[1].status, 'clear');
});

test('每六帧重复一次，长窗报候选，短窗证据不足，偶发掉帧不报', t => {
  for (const [rate, cadence] of [[30, 25], [60, 50]]) {
    const windows = Array.from({ length: 6 }, (_, i) => ({
      ...right, id: '短右' + i, start: i / rate, end: (i + 18) / rate,
    }));
    const regions = [left, right, { ...left, id: '短左', end: 18 / rate }, ...windows];
    const result = fixture(t, String(rate), '', `floor(N*${cadence}/${rate})`)(regions);
    assert.equal(result.status, 0, result.stderr);
    const [smooth, low, shortSmooth, ...short] = JSON.parse(result.stdout).regions;
    assert.equal(smooth.status, 'clear');
    assert.equal(shortSmooth.status, 'clear');
    assert.equal(low.status, 'suspect');
    assert.ok(Math.abs(low.estimatedUpdatesPerSecond - cadence) < 1);
    assert.equal(short.length, 6);
    assert.equal(short[0].updates, 14);
    assert.equal(short[1].updates, 15);
    for (const window of short) {
      assert.equal(window.frames, 18);
      assert.notEqual(window.status, 'clear', rate + 'fps ' + window.id);
    }
    const occasional = fixture(t, String(rate), '', 'N-gte(N,8)-gte(N,40)')(regions);
    assert.equal(occasional.status, 0, occasional.stderr);
    assert.ok(JSON.parse(occasional.stdout).regions.every(r => r.status === 'clear'));
  }
});

test('两次相邻停顿前后有较长正常运动，仍保留局部证据不足提示', t => {
  const result = fixture(t, '30', '', 'N-gte(N,20)-gte(N,26)')([right]);
  assert.equal(result.status, 0, result.stderr);
  const [region] = JSON.parse(result.stdout).regions;
  assert.equal(region.status, 'inconclusive');
  assert.match(region.reason, /多次停顿/);
});

test('每秒更新 8 次时允许相邻间隔向上取整', t => {
  for (const rate of ['30', '60']) {
    const result = fixture(t, rate, '', `floor(N*8/${rate})`)([right]);
    assert.equal(result.status, 0, result.stderr);
    const [low] = JSON.parse(result.stdout).regions;
    assert.equal(low.status, 'suspect');
    assert.ok(Math.abs(low.estimatedUpdatesPerSecond - 8) < 1);
    assert.equal(low.candidates.length, 1);
  }
});

test('一次掉帧或一次长停顿不算周期性重复', t => {
  for (const step of ['N-gte(N,30)', 'N-clip(N-20,0,15)']) {
    const result = fixture(t, '30', '', step)([right]);
    assert.equal(result.status, 0, result.stderr);
    const [region] = JSON.parse(result.stdout).regions;
    assert.equal(region.status, 'clear');
    assert.deepEqual(region.candidates, []);
  }
});

test('越界、无效区域、非视频、非本地文件均失败，不打印不完整的报告', t => {
  const run = fixture(t);
  for (const [result, reason] of [[run([{ ...left, end: 2.01 }]), /视频时长/], [run([]), /非空数组/],
    [run([left], null), /视频/], [run([left], 'pipe:0'), /ENOENT|本地/]]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, reason);
  }
});

test('时间间隔不均匀的输入不能按恒定帧率推算', t => {
  const result = fixture(t, '60', ",select='not(eq(mod(n,5),1))'")([left]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /帧率|时间戳/);
  assert.equal(result.stdout, '');
});
