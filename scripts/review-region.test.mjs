import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readRegions } from './lib/regions.mjs';

const cli = fileURLToPath(new URL('./review-region.mjs', import.meta.url));
const mark = { id:'手部-1', start:0.5, end:1.5, at:1, box:[0.5,0,0.5,1], issue:'落点偏左', target:'对准右半屏' };

function work(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shot-check-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const input = join(dir, '两种 颜色.mp4');
  const file = join(dir, '区域.json');
  const encode = args => execFileSync('ffmpeg', ['-v','error','-nostdin', ...args], {maxBuffer:4 * 1024 * 1024});
  encode(['-f','lavfi','-i', "color=red:s=320x180:r=30:d=2,drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill:enable='gte(n,30)'", input]);
  function run(regions, output, ...args) {
    writeFileSync(file, JSON.stringify(regions));
    return spawnSync(process.execPath, [cli,input,file,join(dir,output),...args], {encoding:'utf8'});
  }
  return {dir,input,file,encode,run};
}

test('时码与框越界、重复编号和空意见不接受', t => {
  const {file} = work(t);
  for (const extra of [{id:'../1'}, {box:[0,0,2,1]}, {at:1.5}, {start:2}, {beforeAt:-1},
    {beforeBox:[0,0,-1,1]}, {issue:' '}, {target:8}, {}]) {
    writeFileSync(file, JSON.stringify([mark,{...mark, id: Object.keys(extra).length ? 'next' : mark.id, ...extra}]));
    assert.throws(() => readRegions(file));
  }
});

test('跨版时码不同，按指定帧对照，新目录防止覆盖', t => {
  const {dir,input,run,encode} = work(t);
  const result = run([{...mark,beforeAt:0.5}], '对照', '--before',input);
  assert.equal(result.status,0,result.stderr);
  const [report] = JSON.parse(readFileSync(join(dir,'对照/review.json')));
  assert.equal(report.before.actual,0.5);
  assert.equal(report.current.actual,1);
  assert.equal(report.issue,mark.issue);
  const png = join(dir,'对照',report.image);
  const pixels = encode(['-i',png,'-pix_fmt','rgb24','-f','rawvideo','-']);
  const rgb = (x,y) => pixels.subarray((y*1280+x)*3,(y*1280+x)*3+3);
  assert.ok(rgb(320,540)[0]>240 && rgb(320,540)[2]<15);
  assert.ok(rgb(960,540)[0]<15 && rgb(960,540)[2]>240);
  const original = readFileSync(png);
  assert.notEqual(run([mark],'对照').status,0);
  assert.deepEqual(readFileSync(png),original);
});

test('区间起点夹在两帧中间时，默认新旧对照必须选到同一帧', t => {
  const {dir,input,run,encode} = work(t);
  const result = run([{...mark,start:0.99,at:0.99}],'同帧','--before',input);
  assert.equal(result.status, 0, result.stderr);
  const [row] = JSON.parse(readFileSync(join(dir,'同帧/review.json')));
  assert.equal(row.current.actual, 1);
  assert.equal(row.before.actual, row.current.actual);
  const rgb = encode(['-i',join(dir,'同帧',row.image),'-pix_fmt','rgb24','-f','rawvideo','-']);
  for (const x of [320,960]) assert.ok(rgb[(540 * 1280 + x)*3 + 2] > 240);
});

test('可拿静帧作参考，独立取框；错误时间不落报告', t => {
  const {dir,input,run,encode} = work(t);
  const still = join(dir,'ref.png');
  encode(['-i',input,'-frames:v','1',still]);
  const beforeBox = [0,0,0.5,1];
  const r = run([{...mark,beforeBox}],'检查','--before',still);
  assert.equal(r.status,0,r.stderr);
  const [row] = JSON.parse(readFileSync(join(dir,'检查/review.json')));
  assert.deepEqual(row.before,{name:'ref.png', box:beforeBox});
  assert.equal(row.current.actual,1);
  assert.notEqual(run([{...mark,end:3}],'越界').status,0);
  assert.ok(!existsSync(join(dir,'越界/review.json')));
});
