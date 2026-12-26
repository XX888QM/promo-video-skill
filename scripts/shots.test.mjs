import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

function fixture(t, independent = false) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'promo-shots-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const catalog = '视频/工具/自有镜头库';
  const script = join(root, 'promo-video/scripts/shots.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL('./shots.mjs', import.meta.url), script);

  const write = (path, content = '') => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: tmpdir(),
    encoding: 'utf8',
    env: { ...process.env, PROMO_SHOTS_DIR: join(root, catalog), PROMO_RESOURCE_DIR: independent ? join(root, 'resources') : '' },
  });
  const writeOwn = (id, fields = {}, filename = `${id}.json`) => write(`${catalog}/${filename}`, {
    id,
    name: '相纸滑入',
    tags: ['纸质运动'],
    summary: '纸张停稳时略微回弹',
    source: '工程 主组/入口.mjs',
    preview: '成片/预览.mp4',
    start: 0,
    end: 1.5,
    params: '位移 24px，第 18 帧停稳',
    approval: '分镜试片记录，认可相纸滑入用于项目开场',
    ...fields,
  });
  return { root, write, run, writeOwn };
}

test('默认联合查找，支持中英文部分匹配，精确变体优先且仅输出存在的预览', t => {
  const { write, run } = fixture(t);
  write('zm-promo-freedom/gallery/api/parts-own.json', {
    parts: [{ name: 'quick-still', zh: '定格文字', summary: '含 freeze-flash 的零件', card: 'part.md', code: 'demo.tsx' }],
  });
  write('zm-promo-freedom/part.md');
  write('zm-promo-freedom/demo.tsx');
  write('video-shotcraft/gallery/api/library.json', {
    cards: [{
      name: 'edit-moves', category: 'rhythm', source: 'card.md',
      styles: [
        { key: 'intro', label: '开场', media: { url: './media/missing.mp4' } },
        { key: 'freeze-flash', label: 'freeze-flash 连闪定格', media: { url: './media/local.mp4?v=7' } },
      ],
    }],
  });
  const document = write('video-shotcraft/card.md');
  const demo = write('video-shotcraft/demos/rhythm/edit-moves/FreezeFlash.tsx');
  const preview = write('video-shotcraft/gallery/media/local.mp4');

  for (const keyword of ['FREEZE-FLASH', 'edit-moves · 连闪定格']) {
    const { status, stdout, stderr } = run(keyword);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^\[video-shotcraft\] edit-moves/);
    for (const path of [document, demo, preview]) assert.ok(stdout.includes(path), path);
    assert.doesNotMatch(stdout, /missing\.mp4|\?v=7/);
  }
  for (const keyword of ['定格', 'reeze-fla']) {
    const { status, stdout, stderr } = run(keyword);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /\[video-shotcraft\] edit-moves/);
    assert.match(stdout, /\[zm-promo-freedom\] quick-still/);
  }
});

test('口播模式独立搜索并映射实际卡片、带注解的源码和分组预览', t => {
  const { write, run } = fixture(t);
  write('zm-talk-visual/shot-library/index/library-own.json', {
    cards: [{
      name: 'multi-shot-group', kind: 'group', source: 'references/groups-own/multi-shot-group.md',
      styles: [{ demo: 'demos-own/groups/multi/Demo.tsx（含函数）', media: { url: 'demos-own/groups/multi/preview.mp4 + preview-max.mp4（长版） + preview-missing.mp4' } }],
    }],
  });
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts: [{ name: 'multi-shot-group' }] });
  const document = write('zm-talk-visual/shot-library/own/groups/multi-shot-group.md');
  const demo = write('zm-talk-visual/shot-library/demos-own/groups/multi/Demo.tsx');
  const previews = ['preview.mp4', 'preview-max.mp4'].map(file => write(`zm-talk-visual/shot-library/demos-own/groups/multi/${file}`));

  const { status, stdout, stderr } = run('--talk', 'multi-shot-group');
  assert.equal(status, 0, stderr);
  for (const path of [document, demo, ...previews]) assert.ok(stdout.includes(path), path);
  assert.doesNotMatch(stdout + stderr, /preview-missing|zm-promo-freedom|video-shotcraft/);
  assert.doesNotMatch(run('multi-shot-group').stdout, /zm-talk-visual/);
});

test('缺库时继续查询，能定位模板示例并限制输出；无匹配返回非零', t => {
  const { write, run } = fixture(t);
  write('video-shotcraft/gallery/api/library.json', {
    cards: Array.from({ length: 9 }, (_, index) => ({ name: `opening-${index}`, source: 'card.md' })),
  });
  write('video-shotcraft/card.md', '# 开场\n\n## 参考实现\ntemplate/src/Opening.tsx（第一段）\n');
  const demo = write('video-shotcraft/template/src/Opening.tsx');
  const { status, stdout, stderr } = run('opening');
  assert.equal(status, 0, stderr);
  assert.match(stderr, /镜头库索引缺失.*zm-promo-freedom/);
  assert.equal(stdout.match(/^\[video-shotcraft\]/gm)?.length, 8);
  assert.ok(stdout.includes(demo));
  assert.match(stdout, /共 9 条，显示前 8 条/);

  const missing = run('找不到的镜头');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /没有匹配的镜头/);
});

test('变体使用卡片明确指向的源码，同卡目录只作待核对线索', t => {
  const { write, run } = fixture(t);
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts: [] });
  write('video-shotcraft/gallery/api/library.json', {
    cards: [{
      name: 'shot-transitions', category: 'transition', source: 'card.md',
      styles: [
        { key: 'flash-cut', label: '推进流白 flash-cut' },
        { key: 'shot-transitions-4', label: '穿暗场直航' },
        { key: 'whip-pan', label: 'whip-pan 甩镜' },
      ],
    }],
  });
  write('video-shotcraft/card.md', '## 参考实现\nE 式：demos/transition/shot-transitions/WhipPanReal.tsx；\nA 式：template/src/aifl/Main.tsx flash-cut 层；\nB/C/D 式暂无库内实现。\n');
  const otherDemo = write('video-shotcraft/demos/transition/shot-transitions/WhipPanReal.tsx');
  const template = write('video-shotcraft/template/src/aifl/Main.tsx');

  for (const keyword of ['flash-cut', 'shot-transitions · 推进流白']) {
    const { status, stdout, stderr } = run(keyword);
    assert.equal(status, 0, stderr);
    assert.ok(stdout.includes(`示例：${template}`), `${keyword}\n${stdout}`);
    assert.doesNotMatch(stdout, /待核对|WhipPanReal\.tsx/);
  }
  const { status, stdout, stderr } = run('shot-transitions · 穿暗场直航');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /该变体源码待核对/);
  assert.ok(stdout.includes(`同卡目录（未定位该变体）：${dirname(otherDemo)}`));
  assert.doesNotMatch(stdout, /示例：|Main\.tsx|WhipPanReal\.tsx/);
});

test('异常条目与变体字段不影响同库及其他库的正常结果', t => {
  const { write, run } = fixture(t);
  write('zm-promo-freedom/gallery/api/parts-own.json', {
    parts: [null, { name: 123 }, { name: 'unusual-part', card: {}, styles: {} }, { name: 'unusual-okay' }],
  });
  write('video-shotcraft/gallery/api/library.json', {
    cards: [{ name: 'unusual-demo', styles: [null, { key: 'unusual-cut', label: {}, media: { url: true } }] }],
  });
  const { status, stdout, stderr } = run('unusual');
  assert.equal(status, 0, stderr);
  for (const name of ['unusual-part', 'unusual-okay', 'unusual-demo']) assert.ok(stdout.includes(name), name);
});

test('自有镜头可按名称、标签、ID、摘要和空查询检索，展示原始路径及复用信息', t => {
  const { write, run, writeOwn } = fixture(t);
  const source = write('视频/工程 主组/入口.mjs', 'throw new Error("该源码仅用于引用")');
  const preview = write('视频/成片/预览.mp4');
  const document = writeOwn('photo-slide');
  for (const keyword of ['相纸', '纸质运动', 'PHOTO-SLIDE', '回弹', '']) {
    const { status, stdout, stderr } = run('--own', ...[keyword].filter(Boolean));
    assert.equal(status, 0, stderr);
    assert.equal(stderr, '');
    assert.match(stdout, /^\[自有镜头\] 相纸滑入 · photo-slide/);
    for (const line of [document, source, preview, '0–1.5 秒', '第 18 帧停稳', '认可相纸滑入用于项目开场']) {
      assert.ok(stdout.includes(line), line);
    }
  }
  for (let index = 0; index < 9; index++) writeOwn(`photo-slide-${index}`);
  assert.equal(run('--own').stdout.match(/^\[自有镜头\]/gm)?.length, 10);
});

test('同等匹配优先自有镜头，外部精确卡名优先于自有模糊命中，口播独立', t => {
  const { write, run, writeOwn } = fixture(t);
  write('视频/工程 主组/入口.mjs');
  write('视频/成片/预览.mp4');
  writeOwn('photo-slide', { name: '纸张定格效果' });
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts: [{ name: '纸张定格' }, { name: '纸张展开' }] });
  write('video-shotcraft/gallery/api/library.json', { cards: [] });
  write('zm-talk-visual/shot-library/index/library-own.json', { cards: [{ name: '纸张定格' }] });

  assert.match(run('纸张').stdout, /^\[自有镜头\]/);
  assert.match(run('纸张定格').stdout, /^\[zm-promo-freedom\]/);
  const talk = run('--talk', '纸张定格');
  assert.equal(talk.status, 0, talk.stderr);
  assert.match(talk.stdout, /^\[zm-talk-visual\]/);
  assert.doesNotMatch(talk.stdout + talk.stderr, /自有镜头|zm-promo-freedom|video-shotcraft/);
});

test('检查汇报缺字段、缺认可、坏 JSON、重复 ID、越界、文件丢失及无效时间', t => {
  const { root, write, run, writeOwn } = fixture(t);
  write('视频/工程 主组/入口.mjs');
  write('视频/成片/预览.mp4');
  const outside = write('外部/入口.mjs');
  write('外部/目录/文件');
  symlinkSync(outside, join(root, '视频/工程 主组/外链.mjs'));
  symlinkSync(join(root, '外部/目录'), join(root, '视频/工程 主组/外链目录'));
  write('视频/工具/自有镜头库/bad-json.json', '{');
  writeOwn('no-name', { name: undefined });
  writeOwn('no-approval', { approval: '' });
  writeOwn('pending-approval', { approval: '待确认' });
  writeOwn('duplicate', { source: '工程 主组/外链.mjs' });
  writeOwn('duplicate', {}, 'other.json');
  writeOwn('traversal', { source: '../外部/入口.mjs' });
  writeOwn('real-traversal', { source: '工程 主组/外链目录/../入口.mjs' });
  writeOwn('absolute', { source: outside });
  writeOwn('absent', { preview: '成片/没有.mp4' });
  writeOwn('bad-interval', { start: 2 });

  const { status, stderr } = run('--check-own');
  assert.equal(status, 1);
  for (const message of [
    /bad-json\.json.*有效的 JSON/,
    /no-name\.json.*name 缺失/,
    /no-approval\.json.*approval 缺失/,
    /pending-approval\.json.*缺少有效认可/,
    /duplicate\.json.*source 真实路径越界/,
    /other\.json.*文件名必须为 duplicate\.json/,
    /重复 id：duplicate/,
    /traversal\.json.*source 越界/,
    /real-traversal\.json.*source 真实路径越界/,
    /absolute\.json.*source 必须使用相对/,
    /absent\.json.*preview 文件不存在/,
    /bad-interval\.json.*start \/ end.*区间无效/,
  ]) assert.match(stderr, message);
  assert.doesNotMatch(run('--own').stdout, /duplicate|other/);
});

test('自有库未创建时默认搜索继续，专用命令明确提示', t => {
  const { write, run } = fixture(t);
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts: [{ name: 'legacy-card' }] });
  write('video-shotcraft/gallery/api/library.json', { cards: [] });
  const result = run('legacy-card');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^\[zm-promo-freedom\]/);
  for (const flag of ['--own', '--check-own']) {
    const missing = run(flag);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /自有镜头库.*目录不存在/);
  }
});

test('用 ffprobe 检查真实视频区间和视频轨', t => {
  for (const command of ['ffmpeg', 'ffprobe']) {
    if (spawnSync(command, ['-version']).error?.code === 'ENOENT') {
      t.skip(`需要本地 ${command}`);
      return;
    }
  }
  const { write, run, writeOwn } = fixture(t);
  write('视频/工程 主组/入口.mjs');
  const preview = write('视频/成片/预览.mp4');
  const generate = (...args) => {
    const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  generate('-f', 'lavfi', '-i', 'color=size=32x32:rate=10:duration=2', '-c:v', 'mpeg4', preview);
  writeOwn('photo-slide', { end: 2 });
  const fractionalPreview = '成片/31 帧预览.mp4';
  generate('-f', 'lavfi', '-i', 'color=size=32x32:rate=30', '-frames:v', '31', '-c:v', 'mpeg4',
    write(`视频/${fractionalPreview}`));
  writeOwn('full-frames', { preview: fractionalPreview, end: 31 / 30 });
  const valid = run('--check-own');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /校验通过，共 2 条/);

  writeOwn('too-long', { end: 2.001 });
  writeOwn('past-last-frame', { preview: fractionalPreview, end: 31 / 30 + 0.001 });
  const audio = write('视频/成片/只有音频.wav');
  generate('-f', 'lavfi', '-i', 'anullsrc', '-t', '2', audio);
  writeOwn('audio-only', { preview: '成片/只有音频.wav' });
  const invalid = run('--check-own');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /past-last-frame\.json.*预览区间越界/);
  assert.match(invalid.stderr, /too-long\.json.*预览区间越界.*视频时长 2 秒/);
  assert.match(invalid.stderr, /audio-only\.json.*预览没有视频轨/);
});

test('中文描述能联查零件和完整镜头，缺少零件索引时仍可直接查组', t => {
  const { write, run } = fixture(t);
  const rain = 'card-rain-pixel-word';
  const hallway = 'line-unfold-card-corridor';
  const road = 'form-tilt-road';
  const cards = [
    [rain, '许多小卡从天而降，铺满画面'],
    [hallway, '霓虹像素卡向两边展开，排成一条走廊'],
    [road, '表单卡片向后倒下，延伸成公路'],
  ].map(([name, summary]) => ({ name, summary, kind: 'group', source: `references/groups-own/${name}.md` }));
  write('zm-promo-freedom/gallery/api/library-own.json', { cards });
  const documents = cards.map(card => write(`zm-promo-freedom/${card.source}`));
  const group = run('--group', '霓虹走廊');
  assert.equal(group.status, 0, group.stderr);
  assert.ok(group.stdout.includes(documents[1]), group.stdout);

  write('zm-promo-freedom/gallery/api/parts-own.json', {
    parts: [{ name: 'card-rain-pile-up', zh: '小卡纷纷落地', source: rain, range: [30, 94] }],
  });
  for (const unrelated of ['雨天拍照片', '照片里下着雨', '照片雨天拍摄', '卡片，雨天的天气图标', '让卡片变成路线图', '卡片变成路标']) {
    assert.equal(run(unrelated).status, 1, unrelated);
  }
  for (const [key, expected] of [
    ['卡片雨', 'card-rain-pile-up'], ['霓虹走廊', documents[1]], ['卡片倒下', documents[2]],
    ['我想让卡片像下雨一样落下来', documents[0]], ['做个霓虹灯卡片长廊', documents[1]],
    ['让表单卡片往后倒变成一条路', documents[2]],
  ]) {
    const result = run(key);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(expected), result.stdout);
  }
});

test('按零件反查整组，保留原帧空档和重叠，只列有效区间及存在的文件', t => {
  const { write, run } = fixture(t);
  const name = 'card-rain-pixel-word';
  const source = `references/groups-own/${name}.md`;
  const demo = `demos-own/groups/${name}/Rain.tsx`;
  const preview = `demos-own/groups/${name}/preview.mp4`;
  const files = [source, demo, preview].map(path => write(`zm-promo-freedom/${path}`));
  write('zm-promo-freedom/gallery/api/library-own.json', {
    cards: [null, { name, kind: 'group', source, styles: [
      { key: name, demo: `${demo}（含入口）`, media: { url: `${preview} + preview-missing.mp4` } },
    ] }],
  });
  const parts = [
    ['word-out', [91, 132]], ['card-rain-pile-up', [30, 94]], ['phone-in', [0, 22]],
    ['negative', [-3, 12]], ['reversed', [73, 72]], ['empty', [6, 6]], ['broken', null],
  ].map(([part, range]) => ({ name: part, source: name, range, code: 'missing.tsx' }));
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts });
  const { status, stdout, stderr } = run('--group', 'card-rain-pile-up');
  assert.equal(status, 0, stderr);
  for (const file of files) assert.ok(stdout.includes(file), stdout);
  assert.deepEqual(stdout.match(/\[-?\d+,\s*\d+\)/g)?.map(s => s.replaceAll(' ', '')), ['[0,22)', '[30,94)', '[91,132)']);
  assert.match(stdout, /phone-in[\s\S]*card-rain-pile-up[\s\S]*word-out/);
  assert.match(stdout, /空档\s*8\s*帧[\s\S]*重叠\s*3\s*帧/);
  assert.doesNotMatch(stdout, /missing\.tsx|preview-missing\.mp4/);
});

test('零件卡引用区分同名组和单镜头，来源名过期时以文档为准', t => {
  const { write, run } = fixture(t);
  const group = 'references/groups-own/twin.md';
  const shot = 'references/shots-own/opening/twin.md';
  const old = 'references/groups-own/old-name.md';
  const paths = [group, shot, old].map(path => write(`zm-promo-freedom/${path}`));
  write('zm-promo-freedom/gallery/api/library-own.json', { cards: [
    { name: 'twin', kind: 'shot', source: shot }, { name: 'twin', kind: 'group', source: group },
    { name: 'old-name', kind: 'group', source: old },
  ] });
  const parts = [['first-beat', 'twin', shot], ['last-beat', 'old-name', group]].map(([name, source, ref]) => {
    const card = `references/parts-own/${name}.md`;
    write(`zm-promo-freedom/${card}`, `原镜头的卡 \`${ref}\`\n`);
    return { name, source, card, range: [0, 15] };
  });
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts });
  for (const [args, index] of [[['--group', 'twin'], 0], [['--group', 'last-beat'], 0], [['first-beat'], 1]]) {
    const { status, stdout, stderr } = run(...args);
    assert.equal(status, 0, stderr);
    paths.forEach((path, i) => assert.equal(stdout.includes(path), i === index, stdout));
  }
  assert.equal(run('--group', 'first-beat').status, 1);
  const card = 'references/parts-own/unsure.md';
  const file = write(`zm-promo-freedom/${card}`, '来源镜头: twin');
  parts.push({ name: 'unsure', source: 'twin', card, range: [80, 88] });
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts });
  const unsure = run('unsure');
  assert.equal(unsure.status, 0, unsure.stderr);
  assert.ok(unsure.stdout.includes(file), unsure.stdout);
  assert.doesNotMatch(unsure.stdout, /groups-own|shots-own/);
  assert.equal(run('--group', 'unsure').status, 1);
  assert.doesNotMatch(run('twin').stdout, /unsure/);
});

test('损坏的整组索引不影响旧零件查询，组模式不会回退到零件或其他库', t => {
  const { write, run } = fixture(t);
  write('zm-promo-freedom/gallery/api/library-own.json', '{');
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts: [{ name: 'solo-cut' }] });
  write('video-shotcraft/gallery/api/library.json', { cards: [{ name: 'solo-cut' }] });
  const legacy = run('solo-cut');
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stdout, /\[zm-promo-freedom\] solo-cut/);
  assert.match(legacy.stdout, /\[video-shotcraft\] solo-cut/);
  const groups = run('--group', 'solo-cut');
  assert.equal(groups.status, 1, groups.stderr);
  assert.equal(groups.stdout, '');
  assert.equal(run('--group').status, 2);
});

test('零件与所属镜头组同名时默认只返回一项，保留两张卡的真实路径', t => {
  const { write, run } = fixture(t);
  const name = 'form-tilt-road';
  const source = `references/groups-own/${name}.md`;
  const card = `references/parts-own/${name}.md`;
  const groupPath = write(`zm-promo-freedom/${source}`);
  const partPath = write(`zm-promo-freedom/${card}`, `原镜头的卡 \`${source}\``);
  write('zm-promo-freedom/gallery/api/library-own.json', { cards: [{ name, kind: 'group', source }] });
  write('zm-promo-freedom/gallery/api/parts-own.json', { parts: [{ name, source: name, range: [0, 93], card }] });
  for (const args of [[name], ['让表单卡片往后倒变成一条路'], ['--group', name]]) {
    const { status, stdout, stderr } = run(...args);
    assert.equal(status, 0, stderr);
    assert.equal(stdout.match(/^\[zm-promo-freedom\]/gm)?.length, 1, stdout);
    assert.ok(stdout.includes(groupPath), stdout);
    assert.equal(stdout.includes(partPath), args[0] !== '--group', stdout);
    assert.ok(stdout.includes('★' + name + ' [0,93)'), stdout);
  }
});

test('被较长动作包含的零件只计算实际重叠，不报虚假空档', t => {
  const {write, run} = fixture(t);
  write('zm-promo-freedom/gallery/api/library-own.json', {cards: [{kind: 'group', name: 'nested'}]});
  write('zm-promo-freedom/gallery/api/parts-own.json', {parts:
    [[0,100], [20,30], [50,60]].map((range, i) => ({name: 'part-' + i, source: 'nested', range})),
  });
  const result = run('--group', 'nested');
  assert.equal(result.status, 0);
  assert.equal(result.stdout.match(/重叠10帧/g)?.length, 2);
  assert.doesNotMatch(result.stdout, /空档/);
});

test('索引时长与零件冲突时保留区间并提醒复核', t => {
  const {write, run} = fixture(t);
  write('zm-promo-freedom/gallery/api/library-own.json', {cards: [
    {kind: 'shot', name: 'short', duration: '约 1.0s（30f@30fps）'},
  ]});
  write('zm-promo-freedom/gallery/api/parts-own.json', {parts: [
    {name: 'long-piece', source: 'short', range: [12, 39]},
  ]});
  const result = run('long-piece');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /时长.*冲突/);
  assert.match(result.stdout, /\[12,39\)/);
});

test('镜头组与口播、自有库及检查模式互斥，关键词后也不能混入模式参数', t => {
  const { run } = fixture(t);
  for (const mode of ['--talk', '--own', '--check-own']) {
    for (const args of [['--group', mode, '卡片雨'], [mode, '--group', '卡片雨'], ['--group', '卡片雨', mode], [mode, '卡片雨', '--group']]) {
      const result = run(...args);
      assert.equal(result.status, 2, args.join(' '));
      assert.equal(result.stdout, '');
    }
  }
});

function carFixture(t) {
  const { root, write, run } = fixture(t);
  const path = '参考/宣传片分镜与节奏.md';
  const text = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const document = write('promo-video/' + path, text);
  return { root, run, document, text };
}

const carMethods = {
  第一人称手势选车: ['悬浮手势选车', '第一人称挥手切到户外', '手势 AR', 'AR手势'],
  微缩场景穿越: ['桌面微缩世界'],
  汽车零件拆解重组: ['汽车零件爆炸分解', '分解发动机再组装'],
  车模对齐实车: ['车模变实车', '桌上的车变成真实的车', '模型与外景对位', '车模接外景'],
  车身局部嵌套转场: ['轮毂穿越', '车灯嵌套', '车窗转场'],
  车漆改色与灯光: ['喷漆改色', '车身扫描', '尾灯点亮', '给车换个颜色', '车漆改成红色', '改色扫描点灯'],
};

test('汽车特效列出六种手法，逐项展示参考原文和路径', t => {
  const { run, document, text } = carFixture(t);
  const { status, stdout, stderr } = run('汽车特效');
  assert.equal(status, 0, stderr);
  const section = text.split('\n## 汽车特效\n')[1].split('\n## ')[0];
  const cards = stdout.split(/(?=^\[)/m).filter(card => card.startsWith('[汽车手法] '));
  assert.equal(cards.length, 6, stdout);
  for (const title of Object.keys(carMethods)) {
    const card = cards.find(item => item.startsWith(`[汽车手法] ${title}\n`));
    assert.ok(card, title);
    const step = section.split(`### ${title}\n`)[1].trim().split('\n\n')[0];
    assert.ok(step && card.includes(step), card);
    assert.ok(card.includes(document), card);
    assert.doesNotMatch(card, /示例：|预览：|源码：/);
  }
});

test('汽车手法可按标题和自然动作查到对应方向', t => {
  const { run } = carFixture(t);
  for (const [title, aliases] of Object.entries(carMethods)) {
    for (const query of [title, ...aliases]) {
      const { status, stdout, stderr } = run(query);
      assert.equal(status, 0, stderr);
      assert.match(stdout, /对照 \d{2} /, query);
      assert.deepEqual(stdout.match(/^\[汽车手法\].*$/gm), [`[汽车手法] ${title}`], query);
    }
  }
});

test('普通查询和专用模式不混入汽车手法', t => {
  const { root, run } = carFixture(t);
  mkdirSync(join(root, '视频/工具/自有镜头库'), { recursive: true });
  for (const args of [
    ['快递状态'], ['扫描文件'], ['普通按钮点亮'], ['手势密码'], ['车辆保险'], ['navbar交互'], ['轮毂价格'],
    ['App手势交互'], ['手机零件组装'], ['arrow交互'], ['手机爆炸图'],
    ['--own', '汽车特效'], ['--group', '汽车特效'], ['--talk', '汽车特效'],
  ]) {
    const { status, stdout, stderr } = run(...args);
    assert.equal(status, 1, args.join(' '));
    assert.match(stderr, /没有匹配的镜头/);
    assert.doesNotMatch(stdout, /\[汽车手法\]/);
  }
  const check = run('--check-own');
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /校验通过，共 0 条/);
});

test('按项目名优先查经验，区分本地记录、通用建议和不存在的文件', t => {
  const { run, write } = fixture(t);
  const table = readFileSync(new URL('../参考/工具与范例.md', import.meta.url), 'utf8');
  write('promo-video/参考/工具与范例.md', table.replace('## 脚本速查',
    '| 产品、试片 | 产品展示 | 测试片段 | `创作/试片.mp4`、`创作/无.mp4` |\n\n## 脚本速查').replace('待登记 |\n\n| 产品、试片', '待登记 |\n| 产品、试片'));
  write('promo-video/经验记录.md', '# 经验记录\n## 产品展示\n');
  const preview = write('视频/创作/试片.mp4');
  const result = run('--brief', '产品·展示 3D 卡通车');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.split('[标杆]')[1].startsWith(' 产品展示'));
  assert.match(result.stdout, /经验记录.md 第 2 行/);
  assert.ok(result.stdout.includes('可读 ' + preview));
  assert.match(result.stdout, /未找到或不可读 创作/);
  assert.match(run('--brief', '功能演示').stdout, /仅供选镜参考/);
  assert.match(run('--brief', '其他新题材').stdout, /没有匹配标杆/);
  assert.equal(run('--brief').status, 2);
  assert.equal(run('--brief', '--own').status, 2);
});

test('外置资源目录只接管零件和口播，原有同级镜头仍可查', t => {
  const { run, write } = fixture(t, true);
  write('resources/zm-promo-freedom/gallery/api/parts-own.json', { parts: [{name: 'pulse-fx'}] });
  write('resources/zm-promo-freedom/gallery/api/library-own.json', { cards: [] });
  write('resources/zm-talk-visual/shot-library/index/library-own.json', { cards: [{name: 'speech-fx'}] });
  write('video-shotcraft/gallery/api/library.json', { cards: [{name: 'side-fx'}] });
  assert.match(run('pulse-fx').stdout, /pulse-fx/);
  assert.match(run('--talk', 'speech-fx').stdout, /speech-fx/);
  assert.match(run('side-fx').stdout, /side-fx/);
});
