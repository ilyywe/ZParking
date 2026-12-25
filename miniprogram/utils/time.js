/**
 * 时间与停车费估算（纯本地计算）。
 * 数值一律严格解析：空值/布尔/数组/对象不转成 0 或 1，费率字段设上限，
 * 与 store.normalizeFeeRule、备份校验共用同一口径（MAX_FEE_FIELD）。
 */
const MAX_FEE_FIELD = 100000; // 免费分钟/每小时/封顶单项上限，与各表单校验一致
const DECIMAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

/** 严格时间戳：只接受有限正数字（或十进制数字字符串），布尔/空值返回 null。 */
function parseTimestamp(v) {
  let n = null;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && DECIMAL_RE.test(v.trim())) n = Number(v.trim());
  else return null;
  return isFinite(n) && n > 0 ? n : null;
}

function formatDateTime(ts) {
  const t = parseTimestamp(ts);
  if (t === null) return '';
  const d = new Date(t);
  if (isNaN(d.getTime())) return '';
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

function formatDate(ts) {
  const t = parseTimestamp(ts);
  if (t === null) return '';
  const d = new Date(t);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/** 已停时长文案，如「2小时13分钟」「45分钟」「3天2小时」 */
function formatDuration(ms) {
  const v = typeof ms === 'number' && isFinite(ms) && ms > 0 ? ms : 0;
  const totalMinutes = Math.floor(v / 60000);
  if (totalMinutes < 1) return '刚刚停好';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return days + '天' + (hours > 0 ? hours + '小时' : '');
  if (hours > 0) return hours + '小时' + (minutes > 0 ? minutes + '分钟' : '');
  return minutes + '分钟';
}

/**
 * 严格非负数：null/undefined/''/纯空格/布尔/数组/对象/负数/超上限一律 null（未设置），
 * 不把空值或 true 转成 0/1。
 */
function nullableNumber(v, max) {
  let n = null;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && DECIMAL_RE.test(v.trim())) n = Number(v.trim());
  else return null;
  if (!isFinite(n) || n < 0) return null;
  if (max != null && n > max) return null;
  return n;
}

/**
 * 停车费估算：只按用户实际填写的规则计算，不回填默认值。
 * 免费时长未填按无免费时长计；每小时未填不估算，fee 返回 null；
 * 封顶价未填或填 0 表示不封顶。秒级口径：恰好到免费到期时刻不计费，
 * 超出哪怕 1 秒即进入计费（超出分钟向上取整），再按小时向上取整，
 * 与 freeTimeStatus 的到期/超出判定完全一致。
 * 开始时间无效时不估算（fee=null）。返回 { minutes, billableHours, fee }
 */
function calcFee(startTs, endTs, settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const freeRaw = nullableNumber(s.freeMinutes, MAX_FEE_FIELD);
  const freeMinutes = freeRaw === null ? 0 : Math.floor(freeRaw);
  const hourlyFee = nullableNumber(s.hourlyFee, MAX_FEE_FIELD);
  const capFee = nullableNumber(s.capFee, MAX_FEE_FIELD) || 0;
  const start = parseTimestamp(startTs);
  const end = parseTimestamp(endTs) || Date.now();
  if (start === null) return { minutes: 0, billableHours: 0, fee: null };
  const elapsedMs = Math.max(0, end - start);
  const minutes = Math.floor(elapsedMs / 60000);
  const overMs = elapsedMs - freeMinutes * 60000;
  const billableMinutes = overMs > 0 ? Math.ceil(overMs / 60000) : 0;
  const billableHours = billableMinutes > 0 ? Math.ceil(billableMinutes / 60) : 0;
  if (hourlyFee === null) return { minutes, billableHours, fee: null };
  let fee = billableHours * hourlyFee;
  if (capFee > 0 && fee > capFee) fee = capFee;
  return { minutes, billableHours, fee: Math.round(fee * 100) / 100 };
}

function formatMoney(n) {
  const v = nullableNumber(n);
  return '¥' + (v === null ? 0 : Math.round(v * 100) / 100).toFixed(2);
}

/**
 * 免费时长状态：未填写（null）或填 0 时返回 {enabled:false}，不显示倒计时。
 * state: 'free' 免费中 / 'ending' 剩余<=5分钟 / 'over' 已超免费时长
 */
function freeTimeStatus(startTs, nowTs, freeMinutes) {
  const freeValue = nullableNumber(freeMinutes, MAX_FEE_FIELD);
  const free = freeValue === null ? 0 : Math.floor(freeValue);
  const start = parseTimestamp(startTs);
  if (!free || start === null) return { enabled: false, state: 'none', remainMinutes: 0, overMinutes: 0, text: '' };
  const now = parseTimestamp(nowTs) || Date.now();
  const elapsedMs = Math.max(0, now - start);
  const freeMs = free * 60000;
  if (elapsedMs < freeMs) {
    const remain = Math.ceil((freeMs - elapsedMs) / 60000);
    if (remain > 5) return { enabled: true, state: 'free', remainMinutes: remain, overMinutes: 0, text: '免费时长还剩 ' + remain + ' 分钟' };
    return { enabled: true, state: 'ending', remainMinutes: remain, overMinutes: 0, text: '免费时长只剩 ' + remain + ' 分钟，快到期了' };
  }
  // 恰好到期：还没超出，不显示「超出 1 分钟」，与 calcFee 此刻不计费一致
  if (elapsedMs === freeMs) {
    return { enabled: true, state: 'over', remainMinutes: 0, overMinutes: 0, text: '免费时长已到期' };
  }
  const over = Math.ceil((elapsedMs - freeMs) / 60000);
  return { enabled: true, state: 'over', remainMinutes: 0, overMinutes: over, text: '已超出免费时长 ' + over + ' 分钟' };
}

module.exports = {
  formatDateTime,
  formatDate,
  formatDuration,
  calcFee,
  formatMoney,
  freeTimeStatus,
  nullableNumber,
  parseTimestamp,
  MAX_FEE_FIELD
};
