import { spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, openSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../../', import.meta.url));
const resources = resolve(process.env.PROMO_RESOURCE_DIR || skills);
const ownDirectory = resolve(process.env.PROMO_SHOTS_DIR || resolve(homedir(), 'promo-video/工具/自有镜头库'));
const limit = 8;
const usage = [
  '用法：node shots.mjs [--talk] "关键词、卡名或变体名"',
  '      node shots.mjs --group "镜头组名、零件名或动作描述"',
  '      node shots.mjs --own [关键词]',
  '      node shots.mjs --check-own',
  '      node shots.mjs --brief "片型或项目名"',
].join('\n');
const ownId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function normalize(value) {
  if (Array.isArray(value)) value = value.filter(item => typeof item === 'string').join(' ');
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';
}

const descriptions = [
  [/卡片|卡牌|小卡|照片|相片/, /(?:片|卡|牌)雨(?!天|景|季|中|后|伞|衣|水)|下雨般|像下雨|雨点般|从天而降|掉下来|飘落|落满|落下来/, 'card-rain-pile-up'],
  [/霓虹|发光/, /走廊|长廊/, 'line-unfold-card-corridor'],
  [/卡片|表单|卡牌/, /倒下|后倒|倒成|变成(?:一条)?(?:公|马|道)?路(?!线|标|口|由)/, 'form-tilt-road'],
  [/开关/, /卡片|卡牌|环绕/, 'toggle-autopilot-cards'],
  [/卡片|卡牌/, /绕.{0,6}数字|数字.{0,6}转/, 'card-orbit-counter'],
  [/光圈|圆环|光环/, /问题|气泡/, 'ring-window-questions'],
  [/标签环|标签圈|标签绕/, /俯冲|穿过|声波|波形/, 'tag-ring-spin-dive'],
  [/手机/, /抛起|扔起|飞起/, 'phone-rush-toss'],
  [/老虎机/, /文字|换词|图标|滚动/, 'word-slot-icon-zoom'],
  [/高亮|选中/, /打字|重打|重写/, 'highlight-erase-retype'],
  [/发光条|光条|亮条/, /推进|推近|跑分|排名/, 'glow-bar-benchmark'],
  [/巨字|大字/, /甩出|甩入|甩进|砸下.*标志|logo砸下/, 'giant-word-whip-cut'],
  [/整页|表格|页面/, /斜身|扎进|钻进|俯冲/, 'page-tilt-dive-flicks'],
  [/图片|照片|相片/, /闪换|鼓起|鼓起来/, 'photo-flash-bulge'],
  [/按钮/, /乱飞|满屏飞|飞满|复制/, 'trash-to-dock-button-swarm'],
  [/图标/, /精灵展开|精灵效果/, 'dock-type-genie-burst-name'],
  [/大字/, /冲脸|白卡砸下/, 'word-shrink-card-slam'],
];

function describe(query) {
  if (!/\p{Script=Han}/u.test(query)) return () => 0;
  const phrase = query.replace(/[\s·，。、,→]/gu, '');
  const aliases = descriptions.filter(([thing, action]) => thing.test(phrase) && action.test(phrase))
    .map(([, , id]) => id);
  const terms = [...new Intl.Segmenter('zh-CN', {granularity: 'word'}).segment(query)]
    .filter(t => t.isWordLike && t.segment.length > 1 && !/^(想要|帮我|一个|那种|一样|效果|镜头|做个|变成)$/.test(t.segment))
    .map(t => t.segment);
  return card => {
    if (aliases.includes(card.name)) return 2.5;
    if (terms.length < 2) return 0;
    const text = [card.zh, card.summary, card.phases, card.tags].map(normalize).join(' ');
    return terms.every(word => text.includes(word)) ? 0.5 : 0;
  };
}

function styleAliases(style) {
  const key = normalize(style.key);
  const label = normalize(style.label);
  const aliases = [key, label];
  if (key && label.startsWith(`${key} `)) aliases.push(label.slice(key.length + 1));
  if (key && label.endsWith(` ${key}`)) aliases.push(label.slice(0, -key.length - 1));
  return aliases.filter(Boolean);
}

function matchCard(card, query) {
  const names = [card.name, card.zh].map(normalize).filter(Boolean);
  const [cardQuery, styleQuery] = query.includes('·') ? query.split('·').map(normalize) : [];
  const styles = Array.isArray(card.styles) ? card.styles.filter(style => style && typeof style === 'object') : [];
  let match = { rank: 0, style: styles.length === 1 ? styles[0] : undefined };
  if (names.includes(query)) return { ...match, rank: 4 };

  for (const style of styles) {
    const aliases = styleAliases(style);
    if (aliases.includes(styleQuery) && names.includes(cardQuery)) return { rank: 5, style };
    if (aliases.includes(query)) return { rank: 4, style };
    if (match.rank < 2 && aliases.some(alias => alias.includes(query))) match = { rank: 2, style };
    if (match.rank === 0 && [style.description, style.use].some(value => normalize(value).includes(query))) {
      match = { rank: 1, style };
    }
  }

  if (names.some(name => name.includes(query))) return { ...match, rank: 3 };
  const fields = [card.summary, card.use, card.category, card.tags, card.use_talk, card.narrative];
  if (card.kind === 'group') fields.push(card.phases, card.energy, card.entry_exit);
  return { ...match, rank: match.rank || Number(fields.some(value => normalize(value).includes(query))) };
}

function localPath(root, reference, allowDirectory = false) {
  if (typeof reference !== 'string' || !reference) return;
  const path = resolve(root, reference);
  if (!inside(root, path)) return;
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() || (allowDirectory && stat?.isDirectory())) {
      if (!inside(realpathSync(root), realpathSync(path))) return;
      accessSync(path, constants.R_OK);
      return path;
    }
  } catch {
  }
}

function referenceDemo(root, document, variant) {
  let text;
  try {
    text = readFileSync(document, 'utf8');
  } catch {
    return;
  }
  const implementation = text.split(/^## 参考实现[^\n]*\n/m)[1]?.split(/^## /m)[0] ?? '';
  const pathPattern = /(?:demos|template)\/[\w./-]+/g;
  const files = new Set();
  for (const line of implementation.split('\n')) {
    if (variant) {
      const description = normalize(line.replace(pathPattern, ' '));
      const words = description.split(/[^a-z0-9-]+/);
      if (!styleAliases(variant).some(alias => /^[a-z0-9-]+$/.test(alias) ? words.includes(alias) : description.includes(alias))) continue;
    }
    for (const reference of line.match(pathPattern) ?? []) {
      if (variant && !/\.[jt]sx?$/.test(reference)) continue;
      const path = localPath(root, reference, !variant);
      if (path) files.add(path);
    }
  }
  if (!variant || files.size === 1) return files.values().next().value;
}

function cardPaths(library, root, card, style, variant) {
  const promoOriginal = library === 'zm-promo-freedom' && ['shot', 'group'].includes(card.kind);
  if (library === 'zm-promo-freedom' && !promoOriginal) {
    return {
      document: localPath(root, card.card),
      demo: localPath(root, card.code),
      previews: [localPath(root, card.preview), localPath(root, card.sheet)],
    };
  }

  const category = typeof card.category === 'string' ? card.category : '';
  const mediaUrl = typeof style?.media?.url === 'string' ? style.media.url : '';
  if (library === 'zm-talk-visual' || promoOriginal) {
    const directory = card.kind === 'group' ? 'own/groups' : `own/cards/${category}`;
    const source = typeof style?.demo === 'string' ? style.demo.match(/demos-own\/[\w./-]+\.[jt]sx?\b/)?.[0] : undefined;
    const demo = localPath(root, source);
    const demoDirectory = localPath(root, `demos-own/${card.kind === 'group' ? 'groups' : category}/${card.name}`, true);
    const media = mediaUrl.match(/(?:demos-own\/[\w./-]+\/)?preview[\w-]*\.mp4\b/g) ?? [];
    const mediaDirectory = media[0]?.slice(0, media[0].lastIndexOf('/') + 1) ?? '';
    return {
      document: (!promoOriginal && localPath(root, `${directory}/${card.name}.md`)) || localPath(root, card.source),
      demo: demo ?? (variant ? undefined : demoDirectory),
      hint: variant && !demo ? demoDirectory : undefined,
      previews: media.map(path => localPath(root, path.includes('/') ? path : mediaDirectory + path)),
    };
  }

  const document = localPath(root, card.source);
  const demoDirectory = `demos/${category}/${card.name}`;
  const directory = localPath(root, demoDirectory, true);
  const filename = normalize(style?.key).split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join('');
  const demo = (filename && localPath(root, `${demoDirectory}/${filename}.tsx`))
    || (!variant && directory)
    || (document && referenceDemo(root, document, variant ? style : undefined));
  const media = mediaUrl.replace(/^\.\//, '').split(/[?#]/)[0];
  return {
    document,
    demo,
    hint: variant && !demo ? directory : undefined,
    previews: [media && localPath(root, `gallery/${media}`)],
  };
}

function inside(root, path) {
  const fromRoot = relative(root, path);
  return fromRoot !== '' && fromRoot !== '..' && !fromRoot.startsWith('..' + sep) && !isAbsolute(fromRoot);
}

function readableOwnFile(root, path, field) {
  if (!inside(root, path)) throw new Error(`${field} 越界，必须在视频根目录内`);
  try {
    path = realpathSync.native(path);
    if (!inside(root, path)) throw new Error(`${field} 真实路径越界，必须在视频根目录内`);
    if (!statSync(path).isFile()) throw new Error(`${field} 必须是普通文件`);
    accessSync(path, constants.R_OK);
  } catch (error) {
    if (!error.code) throw error;
    const reason = error.code === 'ENOENT' || error.code === 'ENOTDIR' ? '文件不存在' : `无法读取文件（${error.code}）`;
    throw new Error(`${field} ${reason}：${path}`);
  }
  return path;
}

function ownReference(root, reference, field) {
  if (isAbsolute(reference)) throw new Error(`${field} 必须使用相对视频根目录的路径`);
  return readableOwnFile(root, root + sep + reference, field);
}

function previewDuration(path) {
  const fd = openSync(path, 'r');
  let probe;
  try {
    probe = spawnSync('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'fd', '-fd', '3', '-select_streams', 'V:0',
      '-show_entries', 'format=duration:stream=duration', '-of', 'json', 'fd:',
    ], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe', fd] });
  } finally {
    closeSync(fd);
  }
  if (probe.error?.code === 'ENOENT') throw new Error('找不到 ffprobe，无法校验预览区间');
  if (probe.error) throw new Error(`无法运行 ffprobe（${probe.error.code}）`);
  if (probe.stderr.includes("Unrecognized option 'fd'") || probe.stderr.includes('Protocol not found')) {
    throw new Error('当前 ffprobe 不支持 fd 协议，无法校验预览区间');
  }
  if (probe.status !== 0) throw new Error(`ffprobe 无法读取预览：${path}`);
  let info;
  try {
    info = JSON.parse(probe.stdout);
  } catch {
    throw new Error(`ffprobe 返回了无效的预览信息：${path}`);
  }
  if (!info.streams?.length) throw new Error(`预览没有视频轨：${path}`);
  const durations = [info.streams[0].duration, info.format?.duration].map(Number)
    .filter(duration => Number.isFinite(duration) && duration > 0);
  if (!durations.length) throw new Error(`无法确定预览时长：${path}`);
  return Math.min(...durations);
}

function loadOwn({ explicit, check }) {
  const directory = ownDirectory;
  const errors = [];
  const entries = [];
  let root;
  let realDirectory;
  let filenames;
  try {
    realDirectory = realpathSync(directory);
    root = realpathSync(resolve(directory, '../..'));
    if (!inside(root, realDirectory)) throw new Error('镜头库的真实路径越界');
    filenames = readdirSync(realDirectory).filter(name => name.endsWith('.json')).sort();
  } catch (error) {
    if (explicit || error.code !== 'ENOENT') {
      const reason = error.code === 'ENOENT' ? '目录不存在' : error.code ?? error.message;
      errors.push(`${directory}：${reason}`);
    }
    return { entries, errors };
  }

  const seen = new Set();
  const duplicates = new Set();
  const durations = new Map();
  for (const filename of filenames) {
    try {
      const document = readableOwnFile(root, resolve(realDirectory, filename), '卡片');
      const raw = readFileSync(document, 'utf8');
      let card;
      try {
        card = JSON.parse(raw);
      } catch {
        throw new Error('卡片不是有效的 JSON');
      }
      const id = card?.id;
      if (typeof id !== 'string' || !ownId.test(id)) throw new Error('id 缺失或格式错误，须用小写字母、数字和连字符');
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
      if (filename !== `${id}.json`) throw new Error(`文件名必须为 ${id}.json`);
      for (const field of ['name', 'summary', 'source', 'preview', 'params', 'approval']) {
        if (typeof card[field] !== 'string' || !card[field].trim()) {
          throw new Error(`${field} 缺失或不是非空字符串`);
        }
      }
      if (/^(?:无(?:认可)?|暂无(?:认可)?|未认可|待认可|待确认|待补|todo|tbd|n\/?a)[。.!！]?$/i.test(card.approval.trim())) {
        throw new Error('approval 缺少有效认可出处和适用范围');
      }
      if (!Array.isArray(card.tags) || !card.tags.every(tag => typeof tag === 'string' && tag.trim())) {
        throw new Error('tags 缺失或不是非空字符串组成的数组');
      }
      if (!Number.isFinite(card.start) || !Number.isFinite(card.end) || card.start < 0 || card.start >= card.end) {
        throw new Error('start / end 缺失或区间无效（须满足 0 ≤ start < end，单位秒）');
      }
      const source = ownReference(root, card.source, 'source');
      const preview = ownReference(root, card.preview, 'preview');
      if (check) {
        if (!durations.has(preview)) durations.set(preview, previewDuration(preview));
        const duration = durations.get(preview);
        if (card.end > duration + 1e-6) {
          throw new Error(`预览区间越界：${card.start}–${card.end} 秒，视频时长 ${duration} 秒`);
        }
      }
      entries.push({ card, document, source, preview });
    } catch (error) {
      errors.push(`${filename}：${error.code ?? error.message}`);
    }
  }
  for (const id of duplicates) errors.push(`重复 id：${id}`);
  return { entries: entries.filter(({ card }) => !duplicates.has(card.id)), errors };
}

function matchOwn(card, query) {
  if (!query) return 1;
  const names = [card.name, card.id].map(normalize);
  if (names.includes(query)) return 4;
  if (names.some(name => name.includes(query))) return 3;
  return Number([card.summary, ...card.tags].some(field => normalize(field).includes(query)));
}

function printOwn({ card, document, source, preview }) {
  console.log([
    `[自有镜头] ${card.name} · ${card.id}`,
    `  ${card.summary}`,
    `  卡片：${document}`,
    `  源码：${source}`,
    `  预览：${preview}`,
    `  区间：${card.start}–${card.end} 秒`,
    `  参数：${card.params}`,
    `  认可：${card.approval}`,
  ].join('\n'));
}

function catalog(root, path, list, optional = false) {
  try {
    const cards = JSON.parse(readFileSync(resolve(root, path), 'utf8'))[list];
    return cards.filter(card => typeof card?.name === 'string' && card.name.trim());
  } catch (error) {
    if (error.code !== 'ENOENT' || !optional) {
      const message = error.code === 'ENOENT' ? '镜头库索引缺失' : '无法读取镜头库索引';
      console.error(message + '：' + resolve(root, path));
    }
    return [];
  }
}

function sourceCard(root, part, originals) {
  const document = localPath(root, part.card);
  if (document) {
    try {
      const ref = readFileSync(document, 'utf8').match(/references\/(?:groups-own|shots-own)\/[\w/-]+\.md\b/)?.[0];
      if (ref) return originals.find(card => card.source === ref);
    } catch { return; }
  }
  const named = originals.filter(card => card.name === part.source);
  if (named.length === 1) return named[0];
}

function validRange(part) {
  const r = part.range;
  return Array.isArray(r) && r.length === 2 && r.every(Number.isSafeInteger) && r[0] >= 0
    && r[1] > r[0] && (part.frames === undefined || part.frames === r[1] - r[0]);
}

function promoMatches(query, groupsOnly, describeCard) {
  const library = 'zm-promo-freedom', root = resolve(resources, library);
  const parts = catalog(root, 'gallery/api/parts-own.json', 'parts');
  const originals = catalog(root, 'gallery/api/library-own.json', 'cards', !groupsOnly)
    .filter(card => card.kind === 'shot' || card.kind === 'group');
  const results = [];
  const parents = new Map(originals.map(card => [card, {library, root, card, chain: [], ...matchCard(card, query)}]));
  for (const part of parts) {
    const parent = originals.length ? parents.get(sourceCard(root, part, originals)) : undefined;
    if (parent && validRange(part)) parent.chain.push(part);
    const match = matchCard(part, query);
    const rank = Math.max(match.rank, describeCard(part));
    if (!rank) continue;
    if (groupsOnly) {
      if (parent && (parent.rank < rank || (parent.rank === rank && normalize(part.name) === query))) {
        parent.rank = rank;
        parent.selected = part;
      }
    } else {
      results.push({library, root, card: part, ...match, rank, parent});
    }
  }
  for (const group of parents.values()) {
    if (groupsOnly && group.card.kind !== 'group') continue;
    group.chain.sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1]);
    group.rank = Math.max(group.rank, describeCard(group.card));
    if (!group.rank) continue;
    if (!groupsOnly && results.some(m => m.parent === group && m.rank >= group.rank)) continue;
    results.push(group);
  }
  return results;
}

function sequenceInfo(match, groupsOnly) {
  const original = match.parent ?? match;
  const {card, root, library, style, chain} = original;
  if (!chain) return [];
  const selected = match.parent ? match.card : match.selected;
  const lines = [];
  if (match.parent) {
    const files = cardPaths(library, root, card, style, false);
    lines.push('  来源' + (card.kind === 'group' ? '镜头组' : '单镜头') + '：' + card.name);
    if (files.document) lines.push('  原卡：' + files.document);
    if (files.demo) lines.push('  原镜头示例：' + files.demo);
    const preview = files.previews.find(Boolean);
    if (preview) lines.push('  原镜头预览：' + preview);
  }
  if (typeof card.duration === 'string') {
    const frames = Number(card.duration.match(/(\d+)\s*(?:f|帧)\s*@/i)?.[1]);
    lines.push(frames && chain.some(p => p.range[1] > frames)
      ? '  索引时长与零件区间冲突，请按原镜头源码和预览复核'
      : '  时长：' + card.duration);
  }
  if (typeof card.phases === 'string' && card.phases) lines.push('  动作：' + card.phases);
  const at = chain.indexOf(selected);
  if (selected && at < 0) lines.push('  零件帧区间待核对');
  if (chain.length) {
    const visible = match.parent && at >= 0 ? chain.slice(Math.max(0, at - 1), at + 2) : chain;
    let end = visible[0].range[0];
    const steps = visible.map(part => {
      const gap = part.range[0] - Math.min(end, part.range[1]);
      end = Math.max(end, part.range[1]);
      const spacing = gap ? (gap > 0 ? '空档' : '重叠') + Math.abs(gap) + '帧 → ' : '';
      return spacing + (part === selected ? '★' : '') + part.name + ' [' + part.range.join(',') + ')' +
        (typeof part.zh === 'string' ? ' ' + part.zh : '');
    });
    lines.push('  原帧顺序：' + steps.join(' → '));
  }
  if (groupsOnly) {
    for (const [key, label] of [['motion', '原速动作'], ['holds', '可停留'], ['landmarks', '原版落点']]) {
      if (typeof card[key] === 'string' && card[key]) lines.push('  ' + label + '：' + card[key]);
    }
  }
  if (typeof card.entry_exit === 'string' && card.entry_exit) lines.push('  衔接：' + card.entry_exit);
  return lines;
}

const carQueries = {
  第一人称手势选车: /(?:手势|手指|隔空|悬浮|挥手|手柄|\bar\b).{0,8}(?:选车|挑车|控车|切换车型|换景|切到户外)|(?:选车|车标).{0,6}(?:手势|悬浮)|\bar\b.{0,5}(?:手势|交互)|手势\bar\b|^手势$/,
  微缩场景穿越: /微缩(?:世界|场景|城市|沙盘|车景)|(?:桌面|沙盘).{0,8}(?:穿越|树林|森林|微缩|变外景)|(?:穿进|冲进|穿越).{0,6}(?:沙盘|模型世界)/,
  汽车零件拆解重组: /(?:车身|车模|汽车|整车|车架|发动机|^(?:三维|3d)?(?:零件|部件)).{0,8}(?:拆解|分解|拆开|重组|组装|装配|合体|爆炸图)|(?:拆解|分解|重组|组装|装配).{0,4}(?:汽车|整车|车模|发动机)|^爆炸(?:分解|图|视图)$/,
  车模对齐实车: /(?:车模|模型|小车|虚拟车|迷你车|桌上的车).{0,10}(?:实车|实拍|真车|现实|真实的车|外景)|(?:实车|真车).{0,8}(?:模型|车模|手心)|(?:车头|车尾|车身|车模).{0,6}(?:对齐|匹配切换)|虚实(?:转换|切换|穿越)/,
  车身局部嵌套转场: /^(?:轮毂|轮圈|车灯)$|(?:轮毂|轮圈|车灯|尾灯|大灯|车窗|后视镜|车轮|轮胎|灯罩).{0,7}(?:嵌套|转场|穿越|遮罩|穿过|画中画)|(?:穿过|穿进|钻进|嵌入|藏进).{0,6}(?:轮毂|轮圈|车灯|大灯|尾灯|车窗|后视镜|车轮|轮胎)/,
  车漆改色与灯光: /喷漆|改色.{0,4}扫描.{0,4}点灯|(?:车漆|车身|整车|汽车|车模|车子|给车).{0,5}(?:改色|变色|喷涂|扫描|换色|换个?颜色|改成.{1,4}色)|(?:车灯|大灯|尾灯|灯带).{0,5}(?:点亮|亮起|通电|发光)|(?:点亮|亮起|打开).{0,4}(?:车灯|大灯|尾灯|灯带)|扫描(?:车身|整车|汽车|车模)/,
};

function carMethods(query) {
  const phrase = query.replace(/\s+/g, '');
  const all = /^(汽车|车辆|汽车宣传片)(特效|动效|转场|手法)$/.test(phrase);
  const names = Object.keys(carQueries).filter(name => all || phrase.includes(name) || carQueries[name].test(phrase));
  if (!names.length) return [];
  const file = localPath(fileURLToPath(new URL('../', import.meta.url)), '参考/宣传片分镜与节奏.md');
  if (!file) return [];
  try {
    const section = readFileSync(file, 'utf8').split(/^## 汽车特效\r?$/m)[1]?.split(/^## /m)[0];
    if (!section) return [];
    const matches = [];
    for (const item of section.split(/^### /m).slice(1)) {
      const [title, step, check] = item.trim().split(/\r?\n\r?\n/);
      if (!names.includes(title) || !step) continue;
      const lines = ['[汽车手法] ' + title, step];
      if (!all && check) lines.push(check);
      lines.push('分镜：' + file + '#' + title);
      matches.push({ rank: 2.5, method: lines.join('\n  ') });
    }
    return matches;
  } catch {
    return [];
  }
}

function brief(query) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const text = name => readFileSync(resolve(root, name), 'utf8');
  const table = text('参考/工具与范例.md').split(/^## 标杆索引\r?$/m)[1]?.split(/^##+ /m)[0] ?? '';
  const history = text('经验记录.md').split(/\r?\n/);
  const rows = table.split(/\r?\n/).filter(line => line.startsWith('| ')).slice(1)
    .map(line => line.slice(1, -1).split('|').map(cell => cell.trim()));
  if (!rows.length || rows.some(row => row.length !== 4 || !row.every(Boolean))) {
    throw new Error('标杆索引缺失或格式不完整，请核对参考/工具与范例.md');
  }
  const compact = value => normalize(value).replace(/[\s·《》「」_-]/g, '');
  const input = compact(query);
  const rank = ([tags, title]) => {
    const project = compact(title);
    if (project && input.includes(project)) return 1000 + project.length;
    return Math.max(...tags.split('、').map(tag => {
      const name = compact(tag);
      return name && input.includes(name) ? name.length : 0;
    }));
  };
  const ordered = rows.filter(rank).sort((a, b) => rank(b) - rank(a));
  console.log('主目录', root);
  const scopeKey = value => normalize(value).replace(/\s/g, '').replace(/^[。.!！,，;；]+|[。.!！,，;；]+$/g, '');
  const recent = [];
  let current;
  for (const [line, value] of history.entries()) {
    if (value.startsWith('## ')) {
      current = undefined;
      const match = /^## 复盘 · (.+?) · (.+)$/.exec(value);
      if (match) {
        current = {title: match[1], version: match[2], line, tags: '', approved: new Map()};
        recent.push(current);
      }
    } else if (current) {
      if (value.startsWith('- 关键词：')) current.tags = value.slice(6);
      if (value.startsWith('- 认可范围：')) current.approved.set(scopeKey(value.slice(7)), value.slice(7));
      if (value.startsWith('- 已撤销：')) current.approved.delete(scopeKey(value.slice(6)));
    }
  }
  const score = item => rank([item.tags, item.title]);
  const lookup = query.replace(/\s+/g, ' ');
  const exact = recent.filter(item => [item.title + ' ' + item.version, item.title + ' · ' + item.version].map(normalize).includes(lookup));
  if (!exact.length && / · |\sv\d+(?:\.\d+)*$/i.test(lookup)) {
    console.log('未找到指定版本的复盘，请核对项目名和版本，不沿用其他版本的认可。');
    return 0;
  }
  const found = exact.length ? exact : recent.filter(score).sort((a, b) => score(b) - score(a));
  for (const item of [...found.filter(d => d.approved.size).slice(0, 3), ...found.filter(d => !d.approved.size).slice(0, 3)]) {
    console.log(item.approved.size ? '[已认可标杆]' : '[复盘]', item.title, item.version, [...item.approved.values()].join('、'));
    console.log('经验记录.md 第 ' + (item.line + 1) + ' 行，先读到下一节');
  }
  if (!ordered.length && !found.length) {
    console.log('没有匹配标杆。沿用指定参考或先做短样，不套用旧项目。可查', rows.map(([s]) => s.split('、')[0]).join('、'));
  }
  const base = resolve(ownDirectory, '../..');
  for (const [, title, focus, refs] of ordered.slice(0, exact.length ? 0 : 3)) {
    const line = history.findIndex(s => s.startsWith('## ') && !s.startsWith('## 复盘 · ') && s.includes(title));
    console.log('[标杆]', title, focus);
    console.log(line < 0 ? '没有匹配的项目记录，仅供选镜参考' : '经验记录.md 第 ' + (line + 1) + ' 行，先读到下一节');
    for (const [, path] of refs.matchAll(/`([^`]+)`/g)) {
      const file = localPath(base, path, true);
      console.log(file ? '可读 ' + file : '未找到或不可读 ' + path);
    }
  }
  console.log('先读用户偏好.md 和参考/画面与手法.md 的审美禁忌。简报写明借鉴、改法、避坑和验收动作。文件可读不代表看过或获准上传。');
  return 0;
}

function run(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    console.log(usage);
    return 0;
  }

  if (args[0] === '--brief') {
    const query = normalize(args.slice(1).join(' '));
    if (!query || args.slice(1).some(s => s.startsWith('--'))) {
      console.error(usage);
      return 2;
    }
    return brief(query);
  }
  const groupsOnly = args[0] === '--group';
  const talk = args[0] === '--talk';
  const own = args[0] === '--own';
  const check = args[0] === '--check-own';
  const query = normalize(args.slice(Number(talk || own || check || groupsOnly)).join(' '));
  if (/(^|\s)--/.test(query) || (check && args.length !== 1) || (!query && !own && !check)) {
    console.error(usage);
    return 2;
  }

  const matches = [];
  if (!talk && !groupsOnly) {
    const { entries, errors } = loadOwn({ explicit: own || check, check });
    for (const error of errors) console.error(`自有镜头库：${error}`);
    if (check) {
      if (errors.length) return 1;
      console.log(`自有镜头库校验通过，共 ${entries.length} 条。`);
      return 0;
    }
    for (const entry of entries) {
      const rank = matchOwn(entry.card, query);
      if (rank) matches.push({ ...entry, rank, own: true });
    }
  }
  if (!own) {
    if (!talk) matches.push(...promoMatches(query, groupsOnly, describe(query)));
    if (!talk && !groupsOnly) matches.push(...carMethods(query));
    if (!groupsOnly) {
      const library = talk ? 'zm-talk-visual' : 'video-shotcraft';
      const root = resolve(talk ? resources : skills, library, talk ? 'shot-library' : '');
      const index = talk ? 'index/library-own.json' : 'gallery/api/library.json';
      for (const card of catalog(root, index, 'cards')) {
        const match = matchCard(card, query);
        if (match.rank) matches.push({library, root, card, ...match});
      }
    }
  }

  if (!matches.length) {
    console.error(query ? `没有匹配的镜头：${query}` : '自有镜头库没有可用卡片');
    return 1;
  }

  matches.sort((a, b) => b.rank - a.rank);
  for (const match of own ? matches : matches.slice(0, limit)) {
    if (match.method) {
      console.log(match.method);
      continue;
    }
    if (match.own) {
      printOwn(match);
      continue;
    }
    const { library, root, card, style } = match;
    const variantName = normalize(style?.key) || normalize(style?.label);
    const variant = Boolean(variantName && variantName !== normalize(card.name));
    const { document, demo, hint, previews } = cardPaths(library, root, card, style, variant);
    const lines = [`[${library}] ${card.name}${typeof card.zh === 'string' && card.zh ? ` · ${card.zh}` : ''}`];
    if (match.chain) lines[0] += card.kind === 'group' ? ' · 镜头组' : ' · 单镜头';
    if (variant) lines.push(`  变体：${typeof style.label === 'string' ? style.label : style.key}`);
    if (typeof card.summary === 'string' && card.summary) lines.push(`  ${card.summary}`);
    lines.push(document ? `  卡片：${document}` : '  卡片文档未找到');
    lines.push(demo ? `  示例：${demo}` : variant ? '  该变体源码待核对' : '  本地示例未找到');
    if (hint) lines.push(`  同卡目录（未定位该变体）：${hint}`);
    for (const preview of new Set(previews.filter(Boolean))) lines.push(`  预览：${preview}`);
    lines.push(...sequenceInfo(match, groupsOnly));
    console.log(lines.join('\n'));
  }
  if (!own && matches.length > limit) console.log(`共 ${matches.length} 条，显示前 ${limit} 条。`);
  return 0;
}

process.exitCode = run(process.argv.slice(2));
