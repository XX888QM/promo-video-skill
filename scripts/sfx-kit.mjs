import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';

const root = resolve(process.env.SFX_KIT_DIR || join(homedir(), 'promo-video/工具/SFX-Kit'));
const usage = '用法：make_sfx.sh --kit 关键词或ID [--duration 秒] [--at 目标秒 --fps 30] [--voice | --speech 时间表.json] [--out 目录]；另有 --list、--verify';

const actions = {
  转场:'whoosh', 呼啸:'whoosh', 甩镜:'swish', 滑动:'swipe', 滑屏:'swipe', 回吸:'reverse-whoosh',
  蓄力:'riser', 下落:'faller', 弹跳:'move-bounce', 旋转:'move-spin', 推近:'move-zoom-in',
  撞击:'impact', 重击:'cinematic', 低音:'bass', 弹出:['pop-small-in','pop-medium-in','pop-large-in'], 消失:['appear-dissolve','appear-poof'], 翻转:'appear-flip',
  变形:'transform', 填充:'transform-fill', 点击:'click-button', 按钮:'click-button', 轻触:'click-tap',
  开关:'click-toggle', 键盘:'keyboard', 打字:'keyboard-typing', 签名:'writing-pen-write',
  书写:'writing', 写字:'writing-pen-write', 打勾:'writing-pen-tick', 震动:'phone-vibrate',
  快门:'mechanical-shutter', 上锁:'mechanical-lock', 纸张:'foley-paper', 翻页:'props-page-turn',
  水滴:'props-drip', 水花:'props-splash', 通知:'notification', 成功:'notification-success',
  失败:'notification-failure', 报错:'notification-error', 消息:'notification-message',
  递进:'tone-step', 高光:'shimmer', 闪光:'shimmer', 标志:'sting', 片尾:'sting', logo:'sting',
  掌声:'celebration-applause', 倒计时:'time-countdown', 时钟:'time-clock', 金币:'money-coin',
  付款:'money-card-tap', 金钱:'money', 扫描:'digital-scan', 故障:'digital-glitch',
  柱状图:'data-bar-grow', 图表:'data-chart-reveal', 进度条:'data-progress', 数字滚动:'data-countup',
  数字落定:'data-number-land', 倒数:'data-decrease', 计数:'data-countup',
};

function checked(file, hash) {
  const data = readFileSync(file);
  if (createHash('sha256').update(data).digest('hex') !== hash)
    throw new Error('校验不通过：' + file);
  return data;
}

function loadKit() {
  const kit = JSON.parse(checked(join(root, 'sounds.json'), '67f4debfc7077d15391a896bac71a5d12c5c596dc194564e6054a844a98c9726'));
  const local = join(root, 'reuse.json');
  const reuse = existsSync(local)
    ? JSON.parse(checked(local, 'ba09ed065a90d173c10fa735ccd365fea489b53475ca5865646d57d3f0dd20d9')) : {};
  return {...kit, reuse};
}

function readSpeech(file) {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  const lines = Array.isArray(value) ? value : value?.lines;
  if (!Array.isArray(lines) || lines.some(l => !Number.isFinite(l?.start) || l.start < 0 ||
    !Number.isFinite(l.dur) || l.dur <= 0)) throw new Error('时间表需要 start、dur，单位为秒');
  return lines;
}

function select(kit, query, opts) {
  const {at, fps, duration, voice, lines} = opts;
  const mapped = Object.hasOwn(actions, query);
  const term = mapped ? actions[query] : query;
  const exact = kit.sounds.some(s => s.id === term);
  const matches = [];
  for (const s of kit.sounds) {
    const priority = Array.isArray(term) ? (term.includes(s.id) ? 0 : 4) :
      s.id === term ? 0 : s.category === term || s.id.startsWith(term + '-') ? 1 : mapped ? 4 :
      s.tags.includes(term) ? 2 : [s.name, s.id, ...s.use_for].some(t => t.toLowerCase().includes(term)) ? 3 : 4;
    if (priority === 4 || (exact && priority !== 0)) continue;
    const range = s.fits_seconds;
    if (duration && range && (duration < range[0] || duration > range[1])) continue;
    const frame = at === undefined ? null : Math.max(Math.round((at - s.sync.at) * fps),
      1 - Math.ceil(s.timing.body_end * fps));
    const overlap = voice || lines.some(l => l.start < frame / fps + s.timing.body_end &&
      l.start + l.dur > frame / fps + s.timing.onset);
    if (overlap && s.avoid_for.some(t => /^on top of speech/i.test(t))) continue;
    const gain = kit.reuse[s.id]?.gain ?? 1;
    const db = overlap ? s.under_voiceover_db : 0;
    const event = {
      id: s.id, file: join(root, s.file), duration: s.duration,
      sync: s.sync, from: frame === null ? null : Math.max(0, frame),
      trimBefore: frame < 0 ? -frame : 0, volume: gain * 10 ** (db / 20), voiceDb: db,
      fits: range, use: s.use_for, avoid: s.avoid_for,
    };
    const distance = duration ? Math.abs((s.span_seconds ?? s.duration) - duration) : 0;
    matches.push({event, priority, distance});
  }
  if (!matches.length) throw new Error('没有符合动作、时长及旁白条件的音效：' + query);
  matches.sort((a, b) => a.priority - b.priority || a.distance - b.distance);
  return matches.slice(0, opts.out ? 1 : 5).map(m => m.event);
}

function run() {
  const {values: v, positionals} = parseArgs({allowPositionals:true, options: {
    list:{type:'boolean'}, verify:{type:'boolean'}, help:{type:'boolean'}, voice:{type:'boolean'},
    at:{type:'string'}, fps:{type:'string'}, duration:{type:'string'}, out:{type:'string'}, speech:{type:'string'},
  }});
  if (v.help) return usage;
  const kit = loadKit();
  const byId = new Map(kit.sounds.map(s => [s.id, s]));
  const hash = id => kit.reuse[id]?.sha256 ?? byId.get(id).sha256;
  if (v.verify || v.list) {
    if (positionals.length || Object.keys(v).length !== 1) throw new Error(usage);
    if (v.list) return kit.categories.map(c => ({category:c.id, ids:kit.sounds.filter(s => s.category === c.id).map(s => s.id)}));
    for (const s of kit.sounds) checked(join(root, s.file), hash(s.id));
    return {version:kit.version, license:kit.license, verified:byId.size, reused:Object.keys(kit.reuse).length};
  }
  const query = positionals[0]?.trim().toLowerCase();
  const at = v.at === undefined ? undefined : Number(v.at);
  const fps = Number(v.fps ?? 30);
  const duration = v.duration === undefined ? undefined : Number(v.duration);
  if (!query || positionals.length !== 1 || !Number.isFinite(fps) || fps <= 0 ||
    (v.at !== undefined && (!v.at.trim() || !Number.isFinite(at) || at < 0 || !Number.isSafeInteger(Math.round(at * fps)))) ||
    (v.duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) ||
    (v.speech !== undefined && (v.voice || !v.speech.trim() || at === undefined)) ||
    (v.out !== undefined && !v.out.trim())) throw new Error(usage);
  const result = select(kit, query, {at, fps, duration, voice:v.voice, lines:v.speech ? readSpeech(v.speech) : [], out:v.out});
  for (const item of result) {
    const digest = hash(item.id);
    const wav = checked(item.file, digest);
    if (!v.out) continue;
    const target = resolve(v.out, 'kit-' + item.id + '.wav');
    mkdirSync(v.out, {recursive:true});
    try {
      writeFileSync(target, wav, {flag:'wx'});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      checked(target, digest);
    }
    item.file = target;
  }
  return result;
}

try {
  const result = run();
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof SyntaxError ? '无法解析音效索引或旁白时间表' : error.message);
  process.exitCode = 1;
}
