/**
 * 停车彩蛋（1.0.6）：全部与停车相关、克制触发、不打扰正常使用。
 * - 点亮新省份：烟花 + 提示，每个省份只庆祝一次
 * - 连续记录 7 天：小车动画 + 徽章，同一轮连续只庆祝一次，徽章保留
 * - 停车 520 / 1314 分钟：时长旁小爱心，只在那一分钟出现
 * - 车位 888 / 666：金色「好车位」，同一条记录只庆祝一次
 * - 深夜找车（23:00–05:00）：星空模式
 * - 集齐 10 个停车场：图鉴金边徽章，只庆祝一次，金边保留
 * - 节日（元旦/情人节/元宵/妇女/植树/愚人/清明/劳动/青年/母亲/儿童/端午/父亲/七夕/教师/国庆/万圣/双11/冬至/平安夜/圣诞/除夕/春节/中秋）：只在节日当天首页克制出现
 * - 第 100 次停车：停车达人金色徽章，只庆祝一次，徽章保留
 * - 凌晨新记录：夜深了注意休息；跨年停车：记录徽标
 * - 长按小车按喇叭、点击方向标放大方向（页面层实现，不用传感器）
 * 庆祝状态只存本机一个小 key；读写失败时静默降级，绝不影响保存停车记录。
 */
const { buildProvinceAtlas, detectProvince } = require('./chinaMap');
const { buildAtlas } = require('./stats');
const { pruneSeen } = require('./features');

const EGGS_KEY = 'parking_eggs_v1';
const DATA_EPOCH_KEY = 'zparking_data_epoch_v1'; // 与 store 同 key：清除/导入后内存状态失效
let memoryState = null; // 存储写失败/不可用时的内存兜底（本次运行内去重，只庆祝一次）
let memoryEpoch = null;
let memoryDirty = false; // 内存里有未成功落盘的 seen，读到空 key 不能当已清除

function currentEpoch() {
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function') {
      const n = Number(wx.getStorageSync(DATA_EPOCH_KEY));
      return isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }
  } catch (e) { /* 读不到按 0 */ }
  return 0;
}

function validSeen(seen) {
  if (!seen || typeof seen !== 'object' || Array.isArray(seen)) return null;
  const out = {};
  Object.keys(seen).forEach((k) => {
    const ts = Number(seen[k]);
    if (k && k.length <= 100 && isFinite(ts) && ts > 0) out[k] = ts;
  });
  return out;
}

/** 内存与落盘合并：写失败的 seen 不丢，同一键保留较早时间（首次庆祝日期）。 */
function mergeSeen(a, b) {
  const out = Object.assign({}, a || {});
  Object.keys(b || {}).forEach((k) => {
    if (!out[k] || b[k] < out[k]) out[k] = b[k];
  });
  return pruneSeen(out);
}

function memorySeen() {
  // epoch 变了（清除全部数据/导入）后内存作废，不靠内存复活已清状态
  if (memoryState && memoryEpoch !== null && memoryEpoch !== currentEpoch()) {
    memoryState = null; memoryDirty = false; memoryEpoch = null;
  }
  return memoryState && memoryState.seen ? memoryState.seen : {};
}

function loadState() {
  const mem = memorySeen();
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function') {
      const v = wx.getStorageSync(EGGS_KEY);
      const stored = v && typeof v === 'object' && !Array.isArray(v) ? validSeen(v.seen) : null;
      if (stored) return { seen: mergeSeen(stored, mem) };
      if (v === '' || v === null || v === undefined) {
        if (memoryDirty && Object.keys(mem).length) return { seen: mergeSeen({}, mem) }; // 写失败未落盘，不是被清除
        memoryState = null; memoryDirty = false;
        return { seen: {} }; // key 被清除后不靠内存复活
      }
      return { seen: mergeSeen({}, mem), blocked: true }; // 数据异常不覆盖原 key、本次不重复庆祝
    }
  } catch (e) { /* 静默降级到内存 */ }
  return { seen: mergeSeen({}, mem) };
}

function saveState(state) {
  const clean = { seen: pruneSeen(state.seen || {}) };
  memoryState = clean;
  memoryEpoch = currentEpoch();
  if (state.blocked) { memoryDirty = true; return false; }
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.setStorageSync === 'function') {
      wx.setStorageSync(EGGS_KEY, clean);
      memoryDirty = false;
      return true;
    }
  } catch (e) { /* 写失败保留内存合并，下次读/写不丢、不重复庆祝 */ }
  memoryDirty = true;
  return false;
}

/** 第一次见到返回 true 并记下；之后（包括落盘失败靠内存）只返回 false。 */
function markSeen(key) {
  if (!key || typeof key !== 'string' || key.length > 100) return false;
  const state = loadState();
  if (state.seen[key]) return false;
  state.seen[key] = Date.now();
  state.seen = pruneSeen(state.seen);
  if (!state.seen[key]) state.seen[key] = Date.now(); // 刚解锁的键不能被修剪掉
  saveState(state);
  return true;
}

function hasSeen(key) {
  return !!loadState().seen[key];
}

function hasSeenPrefix(prefix) {
  const seen = loadState().seen;
  return Object.keys(seen).some((k) => k.indexOf(prefix) === 0);
}

// ---- 1. 新省份 ----
function provinceNamesOf(records) {
  return buildProvinceAtlas(records || []).litNames;
}

/** 保存前后对比：这次新点亮的省份（旧省份不重复庆祝）。 */
function newProvinces(beforeRecords, afterRecords) {
  const before = {};
  provinceNamesOf(beforeRecords).forEach((n) => { before[n] = true; });
  return provinceNamesOf(afterRecords).filter((n) => !before[n]);
}

// ---- 2. 连续记录 7 天 ----
function dayStart(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return null;
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function dayKey(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/**
 * 连续记录天数：按停车开始日期去重。
 * current = 以今天（或昨天，容忍今天还没记）结尾的连续天数；
 * longest = 历史最长连续；endKey = current 这轮的最后一天（去重键）。
 */
function streakInfo(records, nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const ordinal = (ts) => { const d = new Date(ts); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
  const days = {};
  (Array.isArray(records) ? records : []).forEach((r) => {
    if (!r || typeof r !== 'object') return;
    const t = typeof r.createdAt === 'number' ? r.createdAt : Number(r.createdAt);
    if (!isFinite(t) || t <= 0 || t > now + 86400000) return;
    const o = ordinal(t);
    if (o <= ordinal(now)) days[o] = true;
  });
  const sorted = Object.keys(days).map(Number).sort((a, b) => a - b);
  let longest = 0;
  let run = 0;
  let prev = null;
  sorted.forEach((d) => {
    run = prev !== null && d - prev === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = d;
  });
  const today = ordinal(now);
  let cursor = days[today] ? today : (days[today - 1] ? today - 1 : null);
  let current = 0;
  const endKey = cursor === null ? '' : dayKey(now - (today - cursor) * 86400000);
  while (cursor !== null && days[cursor]) {
    current += 1;
    cursor -= 1;
  }
  return { current, longest, endKey, badge: longest >= 7 || hasSeenPrefix('streak7:') };
}

// ---- 3. 520 / 1314 分钟爱心 ----
function heartEgg(createdAt, nowTs) {
  const start = typeof createdAt === 'number' ? createdAt : Number(createdAt);
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  if (!isFinite(start) || start <= 0 || now < start) return null;
  const minutes = Math.floor((now - start) / 60000);
  if (minutes === 520) return { minutes, text: '520 分钟' };
  if (minutes === 1314) return { minutes, text: '1314 分钟' };
  return null;
}

// ---- 4. 好车位 888 / 666 ----
/** 只认独立出现的 888/666（C-888、888号算；1888、8888、电话号不算）。 */
function luckySpotOf(recordOrText) {
  let text = '';
  if (typeof recordOrText === 'string') text = recordOrText;
  else if (recordOrText && typeof recordOrText === 'object') {
    text = [recordOrText.note, recordOrText.spot].filter(Boolean).join(' ');
  }
  const m = /(^|[^\d])(888|666)([^\d]|$)/.exec(text);
  return m ? m[2] : '';
}

// ---- 5. 深夜星空 ----
function isNight(nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const hour = new Date(now).getHours();
  return hour >= 23 || hour < 5;
}

/** 确定性星星位置（不闪烁乱跳）：圆星/十字星、冷暖色、大小与呼吸节奏错开。 */
function starField(count) {
  const n = count || 54;
  const colors = ['#ffffff', '#dbeafe', '#bfdbfe', '#fde68a', '#e9d5ff'];
  const stars = [];
  let seed = 20261224;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < n; i++) {
    const size = i % 11 === 0 ? 9 : 3 + Math.floor(rnd() * 4); // 少量大星作视觉锚点，其余细密
    const color = colors[Math.floor(rnd() * colors.length)];
    stars.push({
      key: 'star-' + i,
      className: i % 9 === 0 ? 'star star-cross' : 'star',
      style: 'left:' + (2 + rnd() * 94).toFixed(1) + '%;top:' + (2 + rnd() * 90).toFixed(1) +
        '%;width:' + size + 'rpx;height:' + size + 'rpx;background:' + color + ';color:' + color +
        ';animation-delay:' + (rnd() * 3.2).toFixed(2) + 's;animation-duration:' + (2.2 + rnd() * 2.4).toFixed(2) +
        's;--star-opacity:' + (0.42 + rnd() * 0.58).toFixed(2)
    });
  }
  return stars;
}

// ---- 6. 图鉴金边 ----
function atlasGold(litCount) {
  return Number(litCount) >= 10;
}

/**
 * 烟花粒子（确定性）：三束错峰绽放，每束含中心闪光、放射光束与尾端火花。
 * 光束带渐变拖尾，火花后段受“重力”下坠；颜色与小程序蓝紫主色同系，
 * 金色只作点缀，避免五颜六色显得廉价。
 */
function fireworkParticles() {
  const palettes = [
    ['#5b8cff', '#38bdf8', '#c7d2fe', '#ffffff'],
    ['#8b7cff', '#c084fc', '#f9a8d4', '#ffffff'],
    ['#fbbf24', '#f59e0b', '#fde68a', '#ffffff']
  ];
  const centers = [[24, 34], [53, 22], [79, 38]];
  const parts = [];
  for (let burst = 0; burst < 3; burst++) {
    const cx = centers[burst][0];
    const cy = centers[burst][1];
    const delay = burst * 0.3;
    const colors = palettes[burst];
    parts.push({
      key: 'fw-core-' + burst,
      className: 'firework-core',
      style: 'left:' + cx + '%;top:' + cy + '%;border-color:' + colors[0] +
        ';box-shadow:0 0 34rpx ' + colors[0] + ',inset 0 0 18rpx ' + colors[1] +
        ';animation-delay:' + delay.toFixed(2) + 's'
    });
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * 360 + burst * 11 + (i % 2 ? 4 : -3);
      const dist = 104 + (i % 4) * 22;
      const color = colors[i % colors.length];
      parts.push({
        key: 'fw-ray-' + burst + '-' + i,
        className: 'firework-ray',
        style: 'left:' + cx + '%;top:' + cy + '%;background:linear-gradient(90deg,rgba(255,255,255,0),' + color + ' 72%,#ffffff)' +
          ';box-shadow:0 0 12rpx ' + color + ';--rot:' + angle + 'deg;--dist:' + dist + 'rpx' +
          ';animation-delay:' + (delay + (i % 3) * 0.025).toFixed(3) + 's'
      });
    }
    for (let i = 0; i < 10; i++) {
      const angle = ((i + 0.5) / 10) * Math.PI * 2 + burst * 0.42;
      const dist = 126 + (i % 3) * 30;
      const dx = Math.round(Math.cos(angle) * dist);
      const dy = Math.round(Math.sin(angle) * dist * 0.92);
      const color = colors[(i + 1) % colors.length];
      const size = 7 + (i % 3) * 3;
      parts.push({
        key: 'fw-spark-' + burst + '-' + i,
        className: 'firework-spark',
        style: 'left:' + cx + '%;top:' + cy + '%;width:' + size + 'rpx;height:' + size + 'rpx;background:' + color +
          ';box-shadow:0 0 16rpx ' + color + ',0 0 4rpx #ffffff;--dx:' + dx + 'rpx;--dy:' + dy +
          'rpx;--dx2:' + Math.round(dx * 1.06) + 'rpx;--dy2:' + (dy + 52) + 'rpx' +
          ';animation-delay:' + (delay + 0.08 + (i % 4) * 0.03).toFixed(3) + 's'
      });
    }
  }
  return parts;
}

// ---- 7. 节日彩蛋（只在节日当天，克制显示）----
// 农历节日与清明/冬至节气内置 2026–2035 年公历日期表；表外年份农历/节气不误触发，
// 公历固定节日与母亲节/父亲节（按星期推算）不受年份限制。
const LUNAR_FESTIVALS = {
  // 除夕（春节前一天）
  newyearseve: { 2026: '02-16', 2027: '02-05', 2028: '01-25', 2029: '02-12', 2030: '02-02', 2031: '01-22', 2032: '02-10', 2033: '01-30', 2034: '02-18', 2035: '02-07' },
  spring: { 2026: '02-17', 2027: '02-06', 2028: '01-26', 2029: '02-13', 2030: '02-03', 2031: '01-23', 2032: '02-11', 2033: '01-31', 2034: '02-19', 2035: '02-08' },
  lantern: { 2026: '03-03', 2027: '02-20', 2028: '02-09', 2029: '02-27', 2030: '02-17', 2031: '02-06', 2032: '02-25', 2033: '02-14', 2034: '03-05', 2035: '02-22' },
  qingming: { 2026: '04-05', 2027: '04-05', 2028: '04-04', 2029: '04-04', 2030: '04-05', 2031: '04-05', 2032: '04-04', 2033: '04-04', 2034: '04-05', 2035: '04-05' },
  dragonboat: { 2026: '06-19', 2027: '06-09', 2028: '05-28', 2029: '06-16', 2030: '06-05', 2031: '06-24', 2032: '06-12', 2033: '06-01', 2034: '06-20', 2035: '06-10' },
  qixi: { 2026: '08-19', 2027: '08-08', 2028: '08-26', 2029: '08-16', 2030: '08-05', 2031: '08-24', 2032: '08-12', 2033: '08-01', 2034: '08-20', 2035: '08-10' },
  midautumn: { 2026: '09-25', 2027: '09-15', 2028: '10-03', 2029: '09-22', 2030: '09-12', 2031: '10-01', 2032: '09-19', 2033: '09-08', 2034: '09-27', 2035: '09-16' },
  wintersolstice: { 2026: '12-22', 2027: '12-22', 2028: '12-21', 2029: '12-21', 2030: '12-22', 2031: '12-22', 2032: '12-21', 2033: '12-21', 2034: '12-22', 2035: '12-22' }
};

const FESTIVAL_DEFS = [
  // 农历/节气优先：与公历节日同日时只显示一个，不叠加打扰
  { key: 'newyearseve', name: '除夕', greeting: '除夕快乐', icon: '福', theme: 'packet', lunar: true },
  { key: 'spring', name: '春节', greeting: '春节快乐', icon: '福', theme: 'packet', lunar: true },
  { key: 'lantern', name: '元宵', greeting: '元宵快乐', icon: '灯', theme: 'lantern', lunar: true },
  { key: 'qingming', name: '清明', greeting: '清明安康', icon: '☂', theme: 'rain', lunar: true },
  { key: 'dragonboat', name: '端午', greeting: '端午安康', icon: '粽', theme: 'leaf', lunar: true },
  { key: 'qixi', name: '七夕', greeting: '七夕快乐', icon: '♥', theme: 'heart', lunar: true },
  { key: 'midautumn', name: '中秋', greeting: '中秋快乐', icon: '月', theme: 'moon', lunar: true },
  { key: 'wintersolstice', name: '冬至', greeting: '冬至安康', icon: '雪', theme: 'snow', lunar: true },
  { key: 'mother', name: '母亲节', greeting: '母亲节快乐', icon: '✿', theme: 'flower', weekday: { month: 5, nth: 2 } },
  { key: 'father', name: '父亲节', greeting: '父亲节快乐', icon: '★', theme: 'star', weekday: { month: 6, nth: 3 } },
  { key: 'newyear', name: '元旦', greeting: '元旦快乐', icon: '★', theme: 'confetti', md: '01-01' },
  { key: 'valentine', name: '情人节', greeting: '情人节快乐', icon: '♥', theme: 'heart', md: '02-14' },
  { key: 'womens', name: '妇女节', greeting: '妇女节快乐', icon: '✿', theme: 'flower', md: '03-08' },
  { key: 'arbor', name: '植树节', greeting: '植树节快乐', icon: '♧', theme: 'leaf', md: '03-12' },
  { key: 'fool', name: '愚人节', greeting: '愚人节快乐', icon: '★', theme: 'confetti', md: '04-01' },
  { key: 'labor', name: '劳动节', greeting: '劳动节快乐', icon: '★', theme: 'confetti', md: '05-01' },
  { key: 'youth', name: '青年节', greeting: '青年节快乐', icon: '★', theme: 'star', md: '05-04' },
  { key: 'children', name: '儿童节', greeting: '儿童节快乐', icon: '★', theme: 'balloon', md: '06-01' },
  { key: 'teacher', name: '教师节', greeting: '教师节快乐', icon: '✿', theme: 'flower', md: '09-10' },
  { key: 'national', name: '国庆', greeting: '国庆快乐', icon: '★', theme: 'confetti', md: '10-01' },
  { key: 'halloween', name: '万圣节', greeting: '万圣节快乐', icon: '月', theme: 'pumpkin', md: '10-31' },
  { key: 'double11', name: '双11', greeting: '双11快乐', icon: '¥', theme: 'coin', md: '11-11' },
  { key: 'christmaseve', name: '平安夜', greeting: '平安夜快乐', icon: '月', theme: 'snow', md: '12-24' },
  { key: 'christmas', name: '圣诞', greeting: '圣诞快乐', icon: '雪', theme: 'snow', md: '12-25' }
];

function nthSunday(year, month, nth) {
  const first = new Date(year, month - 1, 1);
  const offset = (7 - first.getDay()) % 7;
  return 1 + offset + (nth - 1) * 7;
}

function festivalEgg(nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const d = new Date(now);
  if (isNaN(d.getTime())) return null;
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  const md = p(d.getMonth() + 1) + '-' + p(d.getDate());
  const year = d.getFullYear();
  for (let i = 0; i < FESTIVAL_DEFS.length; i++) {
    const def = FESTIVAL_DEFS[i];
    let hit = false;
    if (def.lunar) hit = !!(LUNAR_FESTIVALS[def.key] && LUNAR_FESTIVALS[def.key][year] === md);
    else if (def.weekday) hit = d.getMonth() + 1 === def.weekday.month && d.getDate() === nthSunday(year, def.weekday.month, def.weekday.nth);
    else hit = def.md === md;
    if (hit) return { key: def.key, name: def.name, greeting: def.greeting, icon: def.icon, theme: def.theme };
  }
  return null;
}

/**
 * 平时天气感小图标（无节日时首页状态卡右上角）：只按本机时段与季节换图标和问候，
 * 不联网、不读位置、不报真实天气，文案只是时段问候，避免误导成天气预报。
 * 节日当天由调用方优先显示节日标签，本函数不参与节日判定。
 */
function weatherMood(nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const d = new Date(now);
  if (isNaN(d.getTime())) return null;
  const h = d.getHours();
  const m = d.getMonth() + 1;
  const winter = m === 12 || m <= 2;
  const spring = m >= 3 && m <= 5;
  const autumn = m >= 9 && m <= 11;
  if (h >= 23 || h < 5) return { icon: '月', greeting: '夜深了', theme: 'night' };
  if (h >= 20) return { icon: '月', greeting: '晚上好', theme: 'night' };
  if (h >= 18) return { icon: '☀', greeting: '傍晚好', theme: 'sunset' };
  if (h < 8) return { icon: '☀', greeting: '早上好', theme: 'dawn' };
  if (h < 12) {
    if (winter) return { icon: '雪', greeting: '上午好', theme: 'snowmood' };
    if (spring) return { icon: '✿', greeting: '上午好', theme: 'blossom' };
    return { icon: '☀', greeting: '上午好', theme: 'sunny' };
  }
  if (h < 14) {
    if (winter) return { icon: '雪', greeting: '中午好', theme: 'snowmood' };
    return { icon: '☀', greeting: '中午好', theme: 'sunny' };
  }
  if (winter) return { icon: '雪', greeting: '下午好', theme: 'snowmood' };
  if (autumn) return { icon: '♧', greeting: '下午好', theme: 'leafmood' };
  return { icon: '☁', greeting: '下午好', theme: 'cloud' };
}

/**
 * 首页天气/节日标签点击特效的昼夜判定：6:00–18:59 白天太阳从卡片后升起，
 * 19:00–次日 5:59 夜晚月亮升起且小车开车灯；17:00 起太阳带夕阳色。
 * 只看本机时间，不联网、不读位置。
 */
function tapScene(nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const d = new Date(now);
  if (isNaN(d.getTime())) return { night: false, dusk: false };
  const h = d.getHours();
  const night = h >= 19 || h < 6;
  return { night, dusk: !night && h >= 17 };
}

const FESTIVAL_THEMES = {
  packet: { count: 18, texts: ['福', '¥', '福'], colors: ['#dc2626', '#b91c1c', '#ef4444'] },
  lantern: { count: 16, texts: ['灯', '福', '圆'], colors: ['#f97316', '#dc2626', '#f59e0b'] },
  snow: { count: 30, texts: ['★', '•', '•', '★'], colors: ['#ffffff', '#e0f2fe', '#ffffff'] },
  moon: { count: 22, texts: [''], colors: ['#fde68a'] },
  heart: { count: 20, texts: ['♥', '♥', '♡'], colors: ['#f43f5e', '#ec4899', '#fb7185', '#e11d63'] },
  flower: { count: 20, texts: ['✿', '✿', '✿'], colors: ['#ec4899', '#a855f7', '#f472b6', '#f59e0b'] },
  leaf: { count: 18, texts: ['♧', '♧', '♣'], colors: ['#16a34a', '#22c55e', '#65a30d', '#0d9488'] },
  rain: { count: 24, texts: [''], colors: ['#7dd3fc', '#a5b4fc', '#99f6e4'] },
  confetti: { count: 26, texts: [''], colors: ['#4f6df5', '#7b61ff', '#f59e0b', '#ec4899', '#22c55e'] },
  star: { count: 20, texts: ['★', '★', '★'], colors: ['#f59e0b', '#4f6df5', '#7b61ff', '#fbbf24'] },
  balloon: { count: 16, texts: [''], colors: ['#f43f5e', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7'] },
  pumpkin: { count: 16, texts: [''], colors: ['#f97316', '#ea580c', '#a855f7'] },
  coin: { count: 18, texts: ['¥', '11', '¥'], colors: ['#f59e0b', '#eab308', '#dc2626'] }
};

/** 节日粒子（确定性）：下落一次后淡出不循环；中秋为月光星点。入参可传 theme 或旧 key。 */
function festivalParticles(themeOrKey) {
  const keyTheme = { spring: 'packet', newyearseve: 'packet', christmas: 'snow', christmaseve: 'snow', midautumn: 'moon' };
  const theme = FESTIVAL_THEMES[themeOrKey] ? themeOrKey : (keyTheme[themeOrKey] || 'confetti');
  const conf = FESTIVAL_THEMES[theme];
  let seed = 20261224;
  for (let i = 0; i < theme.length; i++) seed += theme.charCodeAt(i) * (i + 7) * 131;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const parts = [];
  for (let i = 0; i < conf.count; i++) {
    const left = (3 + rnd() * 92).toFixed(1);
    const delay = (rnd() * 2.6).toFixed(2);
    const duration = (3.8 + rnd() * 2.4).toFixed(2);
    const sway = Math.round((rnd() - 0.5) * 110);
    const spin = Math.round((rnd() - 0.5) * 260);
    const color = conf.colors[i % conf.colors.length];
    const text = conf.texts[i % conf.texts.length];
    let style = 'left:' + left + '%;animation-delay:' + delay + 's;animation-duration:' + duration +
      's;--sway:' + sway + 'rpx;--spin:' + spin + 'deg;color:' + color;
    if (theme === 'moon') {
      const size = 5 + Math.floor(rnd() * 7);
      style = 'left:' + left + '%;top:' + (4 + rnd() * 42).toFixed(1) + '%;width:' + size + 'rpx;height:' + size +
        'rpx;animation-delay:' + delay + 's;animation-duration:' + (2.4 + rnd() * 2).toFixed(2) + 's';
    } else if (theme === 'confetti' || theme === 'balloon' || theme === 'pumpkin') {
      style += ';background:' + color;
    } else if (theme === 'rain') {
      style += ';background:linear-gradient(180deg,rgba(125,211,252,0),' + color + ')';
    } else if (theme !== 'packet' && theme !== 'lantern' && theme !== 'coin') {
      style += ';font-size:' + (24 + Math.floor(rnd() * 22)) + 'rpx;opacity:' + (0.62 + rnd() * 0.38).toFixed(2);
    }
    parts.push({ key: 'fest-' + i, className: 'festival-piece festival-' + theme, text, style });
  }
  return parts;
}

// ---- 8. 第 100 次停车 ----
function parkingRecordCount(records) {
  const ids = {};
  let count = 0;
  (Array.isArray(records) ? records : []).forEach((r) => {
    if (!r || typeof r !== 'object') return;
    const t = typeof r.createdAt === 'number' ? r.createdAt : Number(r.createdAt);
    if (!isFinite(t) || t <= 0) return;
    if (r.id) {
      if (ids[r.id]) return;
      ids[r.id] = true;
    }
    count += 1;
  });
  return count;
}
function parkingMasterBadge(records) {
  return parkingRecordCount(records) >= 100 || hasSeen('parking100');
}

// ---- 9. 凌晨 / 跨年 ----
function isLateNightParking(ts) {
  const t = typeof ts === 'number' ? ts : Number(ts);
  if (!isFinite(t) || t <= 0) return false;
  const hour = new Date(t).getHours();
  return hour >= 0 && hour < 5;
}

function crossYearText(record, nowTs) {
  if (!record || typeof record !== 'object') return '';
  const start = typeof record.createdAt === 'number' ? record.createdAt : Number(record.createdAt);
  const ended = typeof record.endedAt === 'number' ? record.endedAt : Number(record.endedAt);
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const end = isFinite(ended) && ended > 0 ? ended : now;
  if (!isFinite(start) || start <= 0 || end < start) return '';
  const y1 = new Date(start).getFullYear();
  const y2 = new Date(end).getFullYear();
  return y2 > y1 ? '跨年停车 ' + y1 + '→' + y2 : '';
}

// ---- 10. 点击方向标放大（页面层实现，见 findcar）----

// ---- 11. 彩蛋图鉴（提示页）：已解锁亮起，未解锁只给线索不剧透 ----
// 解锁判定 = 庆祝记录（seen）+ 从停车记录推导，老用户已有成就自动点亮；
// 日期优先用庆祝记录时间，推导的用达成那条记录的时间估算。
function seenTimes(prefix) {
  const seen = loadState().seen;
  return Object.keys(seen)
    .filter((k) => k.indexOf(prefix) === 0)
    .map((k) => Number(seen[k]))
    .filter((t) => isFinite(t) && t > 0)
    .sort((a, b) => a - b);
}
function seenTimeOf(key) {
  const t = Number(loadState().seen[key]);
  return isFinite(t) && t > 0 ? t : null;
}
function fmtEggDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function recordStart(r) {
  const t = r && (typeof r.createdAt === 'number' ? r.createdAt : Number(r.createdAt));
  return isFinite(t) && t > 0 ? t : null;
}
function recordEnd(r, now) {
  const e = r && (typeof r.endedAt === 'number' ? r.endedAt : Number(r.endedAt));
  return isFinite(e) && e > 0 ? e : now;
}

/** 首次连续满 7 天的那一天（第 7 天零点），没有返回 null。 */
function streakSevenDate(records, now) {
  const ordinal = (ts) => { const d = new Date(ts); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
  const days = {};
  (Array.isArray(records) ? records : []).forEach((r) => {
    const t = recordStart(r);
    if (t && t <= now + 86400000) days[ordinal(t)] = t;
  });
  const sorted = Object.keys(days).map(Number).sort((a, b) => a - b);
  let run = 0; let prev = null;
  for (let i = 0; i < sorted.length; i++) {
    run = prev !== null && sorted[i] - prev === 1 ? run + 1 : 1;
    prev = sorted[i];
    if (run >= 7) return days[sorted[i]];
  }
  return null;
}

const EGG_CATALOG = [
  { key: 'province', icon: '省', theme: 'blue', name: '新省份点亮', clue: '去一个没去过的省份停车试试' },
  { key: 'streak7', icon: '7', theme: 'violet', name: '连续记录徽章', clue: '天天记一下，坚持一周有惊喜' },
  { key: 'heart', icon: '♥', theme: 'pink', name: '心动时长', clue: '有一种停车时长，藏着表白的数字' },
  { key: 'lucky', icon: '888', theme: 'gold', name: '好车位', clue: '停到一个数字很吉利的车位看看' },
  { key: 'night', icon: '月', theme: 'night', name: '深夜星空', clue: '夜深人静时打开一键找车' },
  { key: 'atlas10', icon: '图', theme: 'gold', name: '图鉴金边', clue: '多去几个不同的停车场，图鉴会变样' },
  { key: 'festival', icon: '福', theme: 'red', name: '节日惊喜', clue: '在特别的日子打开首页' },
  { key: 'parking100', icon: '100', theme: 'gold', name: '停车达人', clue: '坚持记录，次数多了有徽章' },
  { key: 'latenight', icon: '夜', theme: 'night', name: '凌晨的问候', clue: '凌晨停车时，有人惦记你' },
  { key: 'honk', icon: '滴', theme: 'blue', name: '小车喇叭', clue: '长按首页小车看看' },
  { key: 'arrowzoom', icon: '标', theme: 'violet', name: '方向标放大', clue: '一键找车页里，点一点方向标' },
  { key: 'crossyear', icon: '年', theme: 'red', name: '跨年停车', clue: '让一次停车跨过新年零点' },
  { key: 'speedfind', icon: '速', theme: 'blue', name: '找车神速', clue: '打开一键找车后，手脚麻利一点' },
  { key: 'fullcharge', icon: '电', theme: 'green', name: '满电出发', clue: '新能源车充到满格再出发' },
  { key: 'freestreak', icon: '省', theme: 'green', name: '省钱达人', clue: '连续几次都停到免费停车场' },
  { key: 'photo6', icon: '拍', theme: 'violet', name: '照片达人', clue: '一条记录，把现场拍个够' },
  { key: 'hours100', icon: '时', theme: 'gold', name: '老司机', clue: '停车总时长攒够一个大数字' },
  { key: 'nightowl', icon: '夜', theme: 'night', name: '夜行者', clue: '深夜找车，多来几次' },
  { key: 'twocars', icon: '双', theme: 'pink', name: '双车同框', clue: '同一天，让两辆车都出场' }
];

function festivalSeasonClue(def, now) {
  let month = null;
  if (def.md) month = Number(def.md.slice(0, 2));
  else if (def.weekday) month = def.weekday.month;
  else {
    const table = LUNAR_FESTIVALS[def.key] || {};
    const years = Object.keys(table).map(Number).sort((a, b) => a - b);
    const y = new Date(now).getFullYear();
    const pick = table[y] || table[years[0]];
    if (pick) month = Number(pick.slice(0, 2));
  }
  if (!month) return '某个特别的日子';
  const season = month >= 3 && month <= 5 ? '春天' : month >= 6 && month <= 8 ? '夏天'
    : month >= 9 && month <= 11 ? '秋天' : '冬天';
  return season + '里的特别日子';
}


/** 找车神速：一键找车页进入后 60 秒内结束停车，且这次停车已满 5 分钟（防误触/刷）。 */
function isSpeedFind(enteredAt, endedAt, recordCreatedAt) {
  const a = Number(enteredAt); const b = Number(endedAt); const c = Number(recordCreatedAt);
  if (!isFinite(a) || !isFinite(b) || !isFinite(c)) return false;
  return b >= a && b - a <= 60000 && b - c >= 5 * 60000;
}

/** 深夜找车计数：进入一键找车且在深夜时记一次，30 分钟内重复进入不重复计。 */
function nightFindTimes() {
  return Object.keys(loadState().seen)
    .filter((k) => k.indexOf('nightfind:') === 0)
    .map((k) => Number(k.slice('nightfind:'.length)))
    .filter((t) => isFinite(t) && t > 0)
    .sort((a, b) => a - b);
}
function noteNightFind(nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  if (!isNight(now)) return nightFindTimes().length;
  const times = nightFindTimes();
  if (times.length && now - times[times.length - 1] < 30 * 60000) return times.length;
  markSeen('nightfind:' + now);
  return nightFindTimes().length;
}

/**
 * 彩蛋图鉴数据：主彩蛋 19 + 节日 24。
 * 未解锁项不带名称（节日）/只带线索，页面据此渲染问号卡，不剧透。
 */
function buildEggAtlas(records, favorites, nowTs) {
  const now = typeof nowTs === 'number' && isFinite(nowTs) ? nowTs : Date.now();
  const recs = (Array.isArray(records) ? records : []).filter((r) => r && typeof r === 'object');
  const sorted = recs.filter((r) => recordStart(r)).sort((a, b) => recordStart(a) - recordStart(b));
  const provinceAtlas = buildProvinceAtlas(recs);
  const atlas = buildAtlas(recs, favorites, now);
  const streak = streakInfo(recs, now);
  const parkingCount = parkingRecordCount(recs);

  const firstProvinceAt = (() => {
    const seen = seenTimes('province:');
    if (seen.length) return seen[0];
    const hit = sorted.find((r) => detectProvince(r.latitude, r.longitude));
    return hit ? recordStart(hit) : null;
  })();
  const heartHit = (() => {
    const seen = seenTimes('heart:');
    if (seen.length) return { at: seen[0], minutes: hasSeen('heart:1314') ? 1314 : 520 };
    for (let i = 0; i < sorted.length; i++) {
      const start = recordStart(sorted[i]);
      const span = Math.floor((recordEnd(sorted[i], now) - start) / 60000);
      if (span >= 1314) return { at: start + 1314 * 60000, minutes: 1314 };
      if (span >= 520) return { at: start + 520 * 60000, minutes: 520 };
    }
    return null;
  })();
  const luckyHit = (() => {
    const seen = seenTimes('lucky:');
    const rec = sorted.find((r) => luckySpotOf(r));
    if (!seen.length && !rec) return null;
    return { at: seen.length ? seen[0] : recordStart(rec), spot: rec ? luckySpotOf(rec) : '' };
  })();
  const atlas10At = (() => {
    const t = seenTimeOf('atlas10');
    if (t) return t;
    const firsts = atlas.places.filter((x) => x.lit && x.firstAt).map((x) => x.firstAt).sort((a, b) => a - b);
    return firsts.length >= 10 ? firsts[9] : null;
  })();
  const festivalItems = FESTIVAL_DEFS.map((def) => {
    const seen = seenTimes('festival:' + def.key + ':');
    const unlocked = seen.length > 0;
    return {
      key: 'festival-' + def.key,
      unlocked,
      icon: unlocked ? def.icon : '?',
      theme: def.theme,
      name: unlocked ? def.name : '神秘节日',
      clue: unlocked ? def.greeting : festivalSeasonClue(def, now),
      dateText: unlocked ? fmtEggDate(seen[0]) : ''
    };
  });
  const festivalUnlocked = festivalItems.filter((x) => x.unlocked).length;
  const festivalFirstAt = (() => {
    const seen = seenTimes('festival:');
    return seen.length ? seen[0] : null;
  })();
  const lateRec = sorted.find((r) => isLateNightParking(recordStart(r)));
  const crossRec = sorted.find((r) => crossYearText(r, now));
  const crossAt = crossRec
    ? new Date(new Date(recordEnd(crossRec, now)).getFullYear(), 0, 1).getTime() : null;

  const state = {
    province: { unlocked: provinceAtlas.litCount > 0 || !!firstProvinceAt, at: firstProvinceAt,
      detail: '点亮 ' + provinceAtlas.litCount + '/' + provinceAtlas.totalCount + ' 省',
      ratio: provinceAtlas.totalCount ? provinceAtlas.litCount / provinceAtlas.totalCount : 0 },
    streak7: { unlocked: streak.badge, at: seenTimes('streak7:')[0] || streakSevenDate(recs, now),
      detail: '最长连续 ' + Math.max(streak.longest, streak.current) + ' 天',
      ratio: Math.min(1, Math.max(streak.longest, streak.current) / 7) },
    heart: { unlocked: !!heartHit, at: heartHit && heartHit.at,
      detail: heartHit ? '已遇见 ' + heartHit.minutes + ' 分钟' : '', ratio: heartHit ? 1 : 0 },
    lucky: { unlocked: !!luckyHit, at: luckyHit && luckyHit.at,
      detail: luckyHit && luckyHit.spot ? '停过 ' + luckyHit.spot + ' 号车位' : '好车位已遇见', ratio: luckyHit ? 1 : 0 },
    night: { unlocked: hasSeen('night'), at: seenTimeOf('night'), detail: '深夜找车星空已开启', ratio: hasSeen('night') ? 1 : 0 },
    atlas10: { unlocked: atlasGold(atlas.litCount) || !!seenTimeOf('atlas10'), at: atlas10At,
      detail: '点亮 ' + atlas.litCount + ' 个停车场', ratio: Math.min(1, atlas.litCount / 10) },
    festival: { unlocked: festivalUnlocked > 0, at: festivalFirstAt,
      detail: '遇见 ' + festivalUnlocked + '/' + festivalItems.length + ' 个节日',
      ratio: festivalItems.length ? festivalUnlocked / festivalItems.length : 0 },
    parking100: { unlocked: parkingMasterBadge(recs), at: seenTimeOf('parking100') ||
        (sorted.length >= 100 ? recordStart(sorted[99]) : null),
      detail: '记录 ' + parkingCount + ' 次停车', ratio: Math.min(1, parkingCount / 100) },
    latenight: { unlocked: !!lateRec || hasSeen('latenight'),
      at: seenTimeOf('latenight') || (lateRec ? recordStart(lateRec) : null),
      detail: '凌晨停车收到过问候', ratio: lateRec || hasSeen('latenight') ? 1 : 0 },
    honk: { unlocked: hasSeen('honk'), at: seenTimeOf('honk'), detail: '小车滴滴响过啦', ratio: hasSeen('honk') ? 1 : 0 },
    arrowzoom: { unlocked: hasSeen('arrowzoom') || hasSeen('shake'), at: seenTimeOf('arrowzoom') || seenTimeOf('shake'), detail: '点方向标放大过方向', ratio: (hasSeen('arrowzoom') || hasSeen('shake')) ? 1 : 0 },
    crossyear: { unlocked: !!crossRec || !!seenTimeOf('crossyear') || !!seenTimeOf('egg:crossyear'),
      at: seenTimeOf('egg:crossyear') || seenTimeOf('crossyear') || crossAt,
      detail: crossRec ? crossYearText(crossRec, now) : '跨年停车已达成',
      ratio: crossRec || seenTimeOf('egg:crossyear') || seenTimeOf('crossyear') ? 1 : 0 },
    speedfind: { unlocked: hasSeen('speedfind'), at: seenTimeOf('speedfind'),
      detail: '1 分钟内找到车并结束停车', ratio: hasSeen('speedfind') ? 1 : 0 },
    fullcharge: (() => {
      const rec = sorted.find((r) => r.vehiclePowerType !== 'fuel' &&
        (r.chargingStatus === 'full' || Number(r.chargingFullAt) > 0));
      const at = seenTimeOf('fullcharge') || (rec ? (Number(rec.chargingFullAt) > 0 ? Number(rec.chargingFullAt) : recordStart(rec)) : null);
      return { unlocked: !!rec || !!at, at, detail: '新能源已充满，满电出发', ratio: rec || at ? 1 : 0 };
    })(),
    freestreak: (() => {
      let run = 0; let best = 0; let at = null;
      sorted.forEach((r) => {
        run = r.parkingChargeType === 'free' ? run + 1 : 0;
        if (run > best) best = run;
        if (run >= 3 && !at) at = recordStart(r);
      });
      return { unlocked: best >= 3 || !!seenTimeOf('egg:freestreak'), at: seenTimeOf('egg:freestreak') || at,
        detail: '连续 3 次免费停车', ratio: seenTimeOf('egg:freestreak') ? 1 : Math.min(1, best / 3) };
    })(),
    photo6: (() => {
      const rec = sorted.find((r) => Array.isArray(r.photos) && r.photos.length >= 6);
      const maxPhotos = recs.reduce((m, r) => Math.max(m, Array.isArray(r.photos) ? r.photos.length : 0), 0);
      return { unlocked: !!rec || !!seenTimeOf('egg:photo6'), at: seenTimeOf('egg:photo6') || (rec ? recordStart(rec) : null),
        detail: '一条记录拍满 6 张照片', ratio: seenTimeOf('egg:photo6') ? 1 : Math.min(1, maxPhotos / 6) };
    })(),
    hours100: (() => {
      let totalMin = 0; let at = null;
      sorted.forEach((r) => {
        const start = recordStart(r);
        const mins = Math.max(0, Math.floor((recordEnd(r, now) - start) / 60000));
        if (!at && totalMin + mins >= 6000) at = start + (6000 - totalMin) * 60000;
        totalMin += mins;
      });
      const hours = Math.floor(totalMin / 60);
      return { unlocked: totalMin >= 6000 || !!seenTimeOf('egg:hours100'), at: seenTimeOf('egg:hours100') || at,
        detail: '累计停车 ' + hours + ' 小时', ratio: seenTimeOf('egg:hours100') ? 1 : Math.min(1, totalMin / 6000) };
    })(),
    nightowl: (() => {
      const times = nightFindTimes();
      const count = times.length || (hasSeen('night') ? 1 : 0);
      return { unlocked: count >= 5 || !!seenTimeOf('egg:nightowl'),
        at: seenTimeOf('egg:nightowl') || (times.length >= 5 ? times[4] : null),
        detail: '深夜找车 ' + count + ' 次',
        ratio: seenTimeOf('egg:nightowl') ? 1 : Math.min(1, count / 5) };
    })(),
    twocars: (() => {
      const byDay = {};
      let at = null; let maxCars = 0;
      sorted.forEach((r) => {
        const car = r.vehicleId || r.vehicleName || '';
        if (!car) return;
        const day = dayKey(recordStart(r));
        byDay[day] = byDay[day] || {};
        if (!byDay[day][car]) {
          byDay[day][car] = true;
          const n = Object.keys(byDay[day]).length;
          if (n > maxCars) maxCars = n;
          if (n >= 2 && !at) at = recordStart(r);
        }
      });
      return { unlocked: !!at || !!seenTimeOf('egg:twocars'), at: seenTimeOf('egg:twocars') || at,
        detail: '同一天两辆车都停过', ratio: seenTimeOf('egg:twocars') ? 1 : Math.min(1, maxCars / 2) };
    })()
  };

  // seen 即解锁：庆祝过就保留徽章，记录被删/推导条件消失也不回退未解锁
  EGG_CATALOG.forEach((def) => {
    const st = state[def.key];
    const seenAt = seenTimeOf('egg:' + def.key);
    if (st && seenAt && !st.unlocked) {
      st.unlocked = true;
      st.at = st.at || seenAt;
      st.ratio = 1;
      if (!st.detail) st.detail = '已解锁';
    }
  });

  const items = EGG_CATALOG.map((def, i) => {
    const st = state[def.key];
    return {
      key: def.key,
      unlocked: st.unlocked,
      icon: st.unlocked ? def.icon : '?',
      theme: def.theme,
      name: st.unlocked ? def.name : '神秘彩蛋',
      clue: def.clue,
      detail: st.unlocked ? st.detail : '',
      dateText: st.unlocked ? fmtEggDate(st.at) : '',
      progress: Math.round(Math.max(0, Math.min(1, st.ratio || 0)) * 100),
      showProgress: !st.unlocked && st.ratio > 0,
      delay: (i % 6) * 60
    };
  });
  const unlockedCount = items.filter((x) => x.unlocked).length;
  const totalUnlocked = unlockedCount + festivalUnlocked;
  const totalAll = items.length + festivalItems.length;
  return {
    items, unlockedCount, totalCount: items.length,
    festivalItems, festivalUnlocked, festivalTotal: festivalItems.length,
    totalUnlocked, totalAll,
    progress: totalAll ? Math.round(totalUnlocked / totalAll * 100) : 0
  };
}


/** 备份同步：导出当前彩蛋状态（内存合并后修剪，只含 seen 时间表）。 */
function exportState() {
  const state = loadState();
  return { seen: pruneSeen(state.seen || {}) };
}
/** 备份导入：用备份的彩蛋状态覆盖（调用方已做白名单校验）；null 表示旧备份无此项，保留当前。落盘失败返回 false 但内存保留导入值，调用方回滚时再 importState 旧值即可。 */
function importState(state) {
  const seen = state && typeof state === 'object' ? validSeen(state.seen) : null;
  if (!seen) return false;
  return saveState({ seen });
}

module.exports = {
  EGGS_KEY,
  exportState,
  importState,
  markSeen,
  hasSeen,
  hasSeenPrefix,
  provinceNamesOf,
  newProvinces,
  streakInfo,
  heartEgg,
  luckySpotOf,
  isNight,
  starField,
  atlasGold,
  fireworkParticles,
  festivalEgg,
  weatherMood,
  tapScene,
  festivalParticles,
  parkingRecordCount,
  parkingMasterBadge,
  isLateNightParking,
  crossYearText,
  buildEggAtlas,
  isSpeedFind,
  noteNightFind,
  EGG_CATALOG,
  FESTIVAL_DEFS
};
