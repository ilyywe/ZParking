/**
 * 1.0.1 实用功能纯逻辑：分享编解码、常用停车场识别、历史搜索、数据备份校验。
 * 坐标统一走 geo.normalizeLocation（空/布尔/(0,0) 拒绝）；
 * 备份数值严格解析（布尔不转 1），并设时间/费用/条数上限。
 */
const { distanceMeters, normalizeLocation } = require('./geo');
const { nullableNumber, parseTimestamp, MAX_FEE_FIELD, formatDuration } = require('./time');

const AUTO_RECOGNIZE_RADIUS = 300; // 米
const MAX_FEE_SNAPSHOT = 1000000;
const MAX_DURATION_MINUTES = 10 * 366 * 1440;
const MIN_TIMESTAMP = 946684800000; // 2000-01-01
const DAY_MS = 86400000;
const MAX_IDLE_FREE_MINUTES = 10080; // 免费占位上限 7 天，防误填天文数字
const MIN_IDLE_FEE_RATE = 0.0001; // 小于此值四舍五入到 4 位小数会变 0，表单直接拦截

function legacySpotText(r) {
  const o = r || {}; const parts = [];
  if (o.floor) parts.push(String(o.floor));
  if (o.area) parts.push(String(o.area));
  if (o.spot) parts.push(/号车位$/.test(String(o.spot)) ? String(o.spot) : String(o.spot) + '号车位');
  return parts.join(' · ');
}
const FLOOR_LABELS = ['B3', 'B2', 'B1', '1F', '2F', '3F'];
const AREA_LABELS = ['A区', 'B区', 'C区', 'D区', 'E区', 'F区'];
function cleanSpotNote(text) {
  return String(text || '').replace(/\s+/g, ' ')
    .replace(/^[\s，,、·]+/, '').replace(/[\s，,、·]+$/, '')
    .replace(/\s+([，,、])/g, '$1').trim();
}
function normalizeFloor(v) {
  const s = String(v || '').trim().toUpperCase();
  const m = /^(B[123]|[123]F)层?$/.exec(s);
  return m ? m[1] + '层' : String(v || '').trim();
}
function normalizeArea(v) {
  const s = String(v || '').trim().toUpperCase();
  return /^[A-F]区$/.test(s) ? s : String(v || '').trim();
}
/**
 * 楼层/区域单独保存、快捷按钮只保持选中，不写进备注；备注只放车位等手填内容。
 * 兼容旧数据：楼层/区域在字段里，或上一版被写进备注（如“B2层 C区 128号”），
 * 都解析为选中项并从备注剥离；旧车位号字段并入备注。
 */
function parseSpotSelection(r) {
  const o = r || {};
  let floor = normalizeFloor(o.floor);
  let area = normalizeArea(o.area);
  let note = String(o.note || '').trim();
  if (!floor) {
    const m = /(B[123]|[123]F)层/.exec(note.toUpperCase());
    if (m) floor = m[1] + '层';
  }
  if (!area) {
    const m = /[A-F]区/.exec(note.toUpperCase());
    if (m) area = m[0];
  }
  // 备注里与选中项重复的楼层/区域片段剥离，避免保存/展示重复
  if (floor && FLOOR_LABELS.indexOf(floor.replace(/层$/, '')) >= 0) {
    note = note.replace(new RegExp(floor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  }
  if (area && AREA_LABELS.indexOf(area) >= 0) {
    note = note.replace(new RegExp(area, 'i'), ' ');
  }
  note = cleanSpotNote(note);
  const spot = (typeof o.spot === 'number' && isFinite(o.spot) ? String(o.spot) : String(o.spot || '')).trim();
  if (spot) {
    const spotText = /号车位$/.test(spot) ? spot : spot + '号车位';
    // 数字边界：车位 28 不能被备注「128号」吞掉、888 不能被「1888」吞掉，
    // 只有独立出现（前后非数字）或完整车位文案出现才算备注已含车位
    const esc = spot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const present = note.indexOf(spotText) >= 0 ||
      new RegExp('(^|[^0-9])' + esc + '([^0-9]|$)').test(note);
    if (!present) note = cleanSpotNote(spotText + (note ? '，' + note : ''));
  }
  return { floor, area, note };
}
/** 展示组合：选中楼层 + 区域 + 备注（车位），去重。 */
function mergedSpotNote(r) {
  const s = parseSpotSelection(r);
  return [s.floor, s.area, s.note].filter(Boolean).join(' ');
}
function spotDisplayText(r) { return mergedSpotNote(r); }
/** spotText 已组合展示全部车位信息，备注行不再单独重复显示。 */
function separateNoteText() { return ''; }

/** 占位费估算：费率不预填；unit minute/hour，免费占位分钟不填按0。充满后到结束/现在。 */
function idleFeeInfo(r, now) {
  const o=r||{}; const rate=nullableNumber(o.idleFeeRate,100000);
  if(rate===null||rate<MIN_IDLE_FEE_RATE||o.chargingStatus!=='full'||o.vehiclePowerType==='fuel') return {fee:null,feeText:'',minutes:0,billMinutes:0,freeMinutes:0,freeRemainingMinutes:0,inFreePeriod:false};
  const fullAt=parseTimestamp(o.chargingFullAt); if(fullAt===null) return {fee:null,feeText:'',minutes:0,billMinutes:0,freeMinutes:0,freeRemainingMinutes:0,inFreePeriod:false};
  // 占位结束取 min(当前, 充电结束, 停车结束)：任一时刻被篡改到未来都不能把占位费算过头
  const ends=[typeof now==='number'&&isFinite(now)?now:Date.now()];
  const chargeEnded=parseTimestamp(o.chargingEndedAt); if(chargeEnded!==null) ends.push(chargeEnded);
  if(o.status==='ended'){ const parkEnded=parseTimestamp(o.endedAt); if(parkEnded!==null) ends.push(parkEnded); }
  const end=Math.min.apply(null,ends);
  const waitMin=Math.max(0,Math.floor((end-fullAt)/60000));
  const freeRaw=nullableNumber(o.idleFeeFreeMinutes,MAX_IDLE_FREE_MINUTES);
  const freeMin=freeRaw===null?0:Math.min(MAX_IDLE_FREE_MINUTES,Math.floor(freeRaw));
  const billMin=Math.max(0,waitMin-freeMin);
  const perMin=o.idleFeeUnit==='hour'?rate/60:rate;
  const fee=Math.round(billMin*perMin*100)/100;
  const inFreePeriod=billMin===0&&freeMin>waitMin;
  // 免费占位期内不显示「占位费约 ¥0.00」，避免与占位费警告自相矛盾
  const feeText=inFreePeriod?'免费占位期内（还剩约 '+(freeMin-waitMin)+' 分钟）':(billMin===0?'':'占位费约 ¥'+fee.toFixed(2));
  return {fee,feeText,minutes:waitMin,billMinutes:billMin,freeMinutes:freeMin,freeRemainingMinutes:Math.max(0,freeMin-waitMin),inFreePeriod};
}
function normalizeIdleFee(o){const rate=nullableNumber(o&&o.idleFeeRate,100000);const free=nullableNumber(o&&o.idleFeeFreeMinutes,MAX_IDLE_FREE_MINUTES);const rounded=rate===null?null:Math.round(rate*10000)/10000;return {idleFeeRate:rounded!==null&&rounded>=MIN_IDLE_FEE_RATE?rounded:null,idleFeeUnit:o&&o.idleFeeUnit==='hour'?'hour':'minute',idleFeeFreeMinutes:free!==null&&free>0?Math.min(MAX_IDLE_FREE_MINUTES,Math.floor(free)):null};}
/** 表单占位费校验：返回 {ok,error,idleFeeRate,idleFeeFreeMinutes}，极小费率/免费时长超上限拦截。 */
function validateIdleFeeForm(rateRaw, freeRaw) {
  const rateText=String(rateRaw==null?'':rateRaw).trim(); const freeText=String(freeRaw==null?'':freeRaw).trim();
  let idleFeeRate=null; let idleFeeFreeMinutes=null;
  if(rateText!==''){ idleFeeRate=Number(rateText);
    if(!isFinite(idleFeeRate)||idleFeeRate<=0||idleFeeRate>100000) return {ok:false,error:'占位费率请填大于0的数字，不填不估算'};
    if(idleFeeRate<MIN_IDLE_FEE_RATE||Math.round(idleFeeRate*10000)/10000<MIN_IDLE_FEE_RATE) return {ok:false,error:'占位费率太小，请填至少 0.0001 元'};
    idleFeeRate=Math.round(idleFeeRate*10000)/10000; }
  if(freeText!==''){ const n=Number(freeText);
    if(!isFinite(n)||n<0) return {ok:false,error:'免费占位时长请填分钟数'};
    if(Math.floor(n)>MAX_IDLE_FREE_MINUTES) return {ok:false,error:'免费占位时长最多 '+MAX_IDLE_FREE_MINUTES+' 分钟（7天）'};
    idleFeeFreeMinutes=Math.floor(n); }
  return {ok:true,error:'',idleFeeRate,idleFeeFreeMinutes};
}
/** 充电桩标记：状态 ''/charging/full，手动切换；已充时长到充满/结束时刻为止，不随时间继续涨。 */
function chargingInfo(r, now) {
  const o = r || {};
  const status = o.vehiclePowerType === 'fuel' ? ''
    : ['waiting','charging','full'].indexOf(o.chargingStatus) >= 0 ? o.chargingStatus : '';
  if (!status) return { enabled: false, status: '', statusText: '', text: '', pileNote: '', startedAt: null, durationText: '', warningText: '' };
  const nowTs = typeof now === 'number' && isFinite(now) ? now : Date.now();
  // 充电时刻不晚于停车结束/当前：未来时刻（篡改/时钟回拨）钳到上限再展示与计时
  const parkEndedAt = o.status === 'ended' ? parseTimestamp(o.endedAt) : null;
  const chargeCap = Math.min(nowTs, parkEndedAt !== null ? parkEndedAt : Infinity);
  const clampTs = (ts) => ts === null ? null : Math.min(ts, chargeCap);
  const startedAt = clampTs(parseTimestamp(o.chargingStartedAt));
  const fullAt = clampTs(parseTimestamp(o.chargingFullAt));
  const endedCandidates = [parseTimestamp(o.chargingEndedAt), parkEndedAt].filter((t) => t !== null);
  const endedAt = endedCandidates.length ? Math.min.apply(null, endedCandidates.concat([chargeCap])) : null;
  // 充电结束点：已充满取充满时刻，已结束停车取结束时刻（两者取早），进行中取现在
  let end = nowTs;
  if (status === 'full' && fullAt !== null) end = Math.min(end, fullAt);
  if (endedAt !== null) end = Math.min(end, endedAt);
  if (startedAt !== null && end < startedAt) end = startedAt;
  const pileNote = typeof o.chargingPileNote === 'string' ? o.chargingPileNote.trim() : '';
  const isEnded = endedAt !== null;
  const statusText = status === 'full' ? '已充满' : status === 'waiting' ? (isEnded ? '排队结束' : '排队等桩') : (isEnded ? '充电结束' : '充电中');
  const duration = startedAt !== null && end > startedAt ? formatDuration(end - startedAt) : '';
  const speedText = o.chargingSpeed === 'fast' ? '快充' : o.chargingSpeed === 'slow' ? '慢充' : '';
  const feeNum = nullableNumber(o.chargingFee, 100000);
  const chargingFeeText = feeNum === null ? '' : '充电费 ¥' + feeNum.toFixed(2);
  // 充满后仍停着：显示充满后已停时长，超过 30 分钟提示占位费风险
  let waitText = '';
  let warningText = '';
  const idle = idleFeeInfo(o, nowTs);
  if (status === 'full' && fullAt !== null && nowTs > fullAt) {
    const waitMs = Math.min(nowTs, endedAt !== null ? endedAt : nowTs) - fullAt;
    if (waitMs > 0) waitText = (isEnded ? '充满后占位 ' : '充满后已停 ') + formatDuration(waitMs) + (idle.feeText ? ' · ' + idle.feeText : '');
    if (!isEnded && waitMs >= 30 * 60000) {
      warningText = idle.inFreePeriod
        ? '已充满超过30分钟，还在免费占位期内（还剩约 ' + idle.freeRemainingMinutes + ' 分钟），请在免费期结束前挪车。'
        : '已充满超过30分钟，可能产生占位费' + (idle.fee !== null && idle.fee > 0 ? '（已估算 ¥' + idle.fee.toFixed(2) + '）' : '') + '，请尽快挪车。';
    }
  }
  const text = statusText + (speedText ? ' · ' + speedText : '') + (duration ? (status === 'waiting' ? ' · 已等 ' : ' · 已充 ') + duration : '') +
    (waitText ? ' · ' + waitText : '') + (pileNote ? ' · ' + pileNote : '');
  return { enabled: true, status, statusText, text, pileNote, startedAt, durationText: duration, warningText, speedText, chargingFeeText, idleFee: idle.fee, idleFeeText: idle.feeText, idleMinutes: idle.minutes };
}

/** 单条充电时长（分钟）：统计用；无状态/无开始时间记 0，结束点同 chargingInfo 口径。 */
function chargingMinutes(r) {
  const o = r || {};
  const status = o.vehiclePowerType === 'fuel' ? ''
    : ['waiting','charging','full'].indexOf(o.chargingStatus) >= 0 ? o.chargingStatus : '';
  if (!status || status === 'waiting') return 0;
  const startedAt = parseTimestamp(o.chargingStartedAt);
  if (startedAt === null) return 0;
  const fullAt = parseTimestamp(o.chargingFullAt);
  // 结束取 min(当前, 充电结束, 停车结束, 充满)：未来时刻不把已充时长算过头
  const ends = [Date.now()];
  const chargeEnded = parseTimestamp(o.chargingEndedAt); if (chargeEnded !== null) ends.push(chargeEnded);
  if (o.status === 'ended') { const parkEnded = parseTimestamp(o.endedAt); if (parkEnded !== null) ends.push(parkEnded); }
  if (status === 'full' && fullAt !== null) ends.push(fullAt);
  const end = Math.min.apply(null, ends);
  return Math.max(0, Math.floor((end - Math.min(startedAt, end)) / 60000));
}

/** 只截字符串/数字，布尔/对象/数组按空处理，避免分享出 "true"/"[object Object]"。 */
function clip(v, n) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return Array.from(String(v)).slice(0, n).join('');
}

function shareTimestamp(v) {
  const n = parseTimestamp(v);
  return n !== null && n > MIN_TIMESTAMP && n <= Date.now() + DAY_MS ? Math.floor(n) : null;
}

/** 把停车记录编码成分享 path 参数（不带本地照片）。无有效定位时不带坐标。 */
function buildShareQuery(r) {
  const rec = r && typeof r === 'object' ? r : {};
  const createdAt = shareTimestamp(rec.createdAt);
  const q = {
    n: clip(rec.parkingName || rec.locationName || '', 40),
    f: clip(rec.floor, 12),
    a: clip(rec.area, 12),
    s: clip(rec.spot, 12),
    t: clip(rec.note, 160),
    v: clip([rec.vehicleName, rec.vehiclePlateTail ? '尾号' + rec.vehiclePlateTail : '', rec.vehicleColor]
      .filter((x) => typeof x === 'string' && x).join(' '), 40),
    c: createdAt === null ? '' : createdAt,
    ad: clip(rec.address, 60),
    ch: clip(rec.chargingText || chargingInfo(rec).text, 80)
  };
  const loc = normalizeLocation(rec.latitude, rec.longitude);
  if (loc) {
    q.la = loc.latitude.toFixed(6);
    q.lo = loc.longitude.toFixed(6);
  }
  return Object.keys(q)
    .filter((k) => q[k] !== '' && q[k] != null)
    .map((k) => k + '=' + encodeURIComponent(q[k]))
    .join('&');
}

function parseShareQuery(options) {
  const o = options && typeof options === 'object' ? options : {};
  // onLoad options 已被框架解码一次，不再二次解码，避免篡改字面量 %XX
  const dec = (v) => (typeof v === 'string' ? v : (typeof v === 'number' && isFinite(v) ? String(v) : ''));
  // 空/布尔/(0,0)/越界坐标一律无定位，绝不转成 0,0
  const loc = normalizeLocation(o.la, o.lo);
  const legacy = { floor: dec(o.f), area: dec(o.a), spot: dec(o.s), note: dec(o.t) };
  return {
    parkingName: dec(o.n),
    floor: dec(o.f),
    area: dec(o.a),
    spot: dec(o.s),
    note: dec(o.t),
    vehicleText: dec(o.v),
    chargingText: dec(o.ch),
    address: dec(o.ad),
    createdAt: shareTimestamp(o.c),
    latitude: loc ? loc.latitude : null,
    longitude: loc ? loc.longitude : null,
    hasLocation: !!loc,
    spotText: spotDisplayText(legacy),
    noteText: separateNoteText(legacy)
  };
}

/** 在阈值内找最近的常用停车场，返回 {favorite, distance} 或 null。 */
/** 空位记忆提示文本：好停楼层/区域/备注，任一为空不显示该段，全空返回 ''。 */
function easySpotText(fav) {
  if (!fav || typeof fav !== 'object') return '';
  const spot = [fav.easyFloor, fav.easyArea].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
  const note = String(fav.easyNote || '').trim();
  if (!spot && !note) return '';
  return '空位记忆：' + (spot ? spot + '好停' : '') + (spot && note ? ' · ' : '') + note;
}

/** 关门时间只接受 HH:MM（00:00 表示午夜关门），不合法返回 ''，不预填默认值。 */
function normalizeClosingTime(v) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || '').trim());
  return m ? m[1] + ':' + m[2] : '';
}

function closingText(fav) {
  const t = normalizeClosingTime(fav && fav.closingTime);
  return t ? '关门时间 ' + t : '';
}

/**
 * 正在停车的关门提醒：关门前 60 分钟内、以及停车期间刚过关门时间时提醒。
 * 按「最近一次关门」判定而非停车后第一次关门：长停跨多天时，过了当次关门
 * 12 小时后不再永久误报「已过」，等下一次关门前 60 分钟再提醒快关门。
 * 跨午夜自然成立：23:30 停车、02:00 关门，次日 01:30 提醒快关门，
 * 02:10 提醒已过；停车时已经关门（如 23:00 停、22:00 关门）不误报已过，
 * 只等次日关门前再提醒。
 * 匹配优先级：费率快照绑定的 favoriteId > 停车场名 > 定位名；
 * 收藏被删时回退记录保存时的 closingTime 快照，收藏改了时间立即生效。
 */
const CLOSING_PAST_GRACE_MS = 12 * 3600000;
function favoriteForRecord(record, favorites) {
  const list = Array.isArray(favorites) ? favorites : [];
  const snapId = record && record.feeRuleSnapshot && record.feeRuleSnapshot.favoriteId;
  if (snapId) { const byId = list.find((x) => x && x.id === snapId); if (byId) return byId; }
  const names = [record && record.parkingName, record && record.locationName]
    .map((n) => String(n || '').trim()).filter(Boolean);
  for (const name of names) {
    const hit = list.find((x) => x && String(x.name || '').trim() === name);
    if (hit) return hit;
  }
  return null;
}
function closingWarning(record, favorites, nowTs) {
  if (!record || record.status === 'ended') return '';
  const fav = favoriteForRecord(record, favorites);
  const closingTime = normalizeClosingTime(fav ? fav.closingTime : record.closingTime);
  if (!closingTime) return '';
  const start = Number(record.createdAt);
  const now = Number(nowTs === undefined ? Date.now() : nowTs);
  if (!isFinite(start) || !isFinite(now) || now < start) return '';
  const hour = Number(closingTime.slice(0, 2));
  const minute = Number(closingTime.slice(3, 5));
  const atDay = (base, addDays) => {
    const d = new Date(base); d.setDate(d.getDate() + addDays); d.setHours(hour, minute, 0, 0); return d.getTime();
  };
  // 下一次关门（严格晚于现在）与最近一次已过的关门
  let next = atDay(now, 0); if (next <= now) next = atDay(now, 1);
  const last = atDay(now, 0) <= now ? atDay(now, 0) : atDay(now, -1);
  if (next - now <= 60 * 60000 && next > start) {
    const mins = Math.max(1, Math.ceil((next - now) / 60000));
    return '停车场快关门了：' + closingTime + ' 关门，还剩约 ' + mins + ' 分钟，请尽快取车';
  }
  if (last >= start && now - last <= CLOSING_PAST_GRACE_MS) { // 恰好关门时刻（含停车时刻恰为关门）也要提醒
    return '已过关门时间（' + closingTime + '），请尽快取车';
  }
  return '';
}
/** 表单关门提示：选中/识别/编辑回填时明示关门时间，不等停好后才提醒。 */
function closingFormTip(fav) {
  const t = normalizeClosingTime(fav && fav.closingTime);
  return t ? '关门时间 ' + t + '，快关门时首页和一键找车会提醒取车' : '';
}

/**
 * 正在停车记录对应的离场缴费码：优先按费率快照绑定的常用停车场 id，
 * 其次按停车场名称精确匹配；没有收藏缴费码返回 ''。
 */
function payQrForRecord(record, favorites) {
  if (!record) return '';
  const fav = favoriteForRecord(record, favorites);
  return fav && typeof fav.payQrPhoto === 'string' ? fav.payQrPhoto : '';
}

function findNearbyFavorite(latitude, longitude, favorites, radius) {
  const here = normalizeLocation(latitude, longitude);
  if (!here) return null;
  const limit = radius === undefined || radius === null
    ? AUTO_RECOGNIZE_RADIUS
    : nullableNumber(radius, 100000);
  if (limit === null) return null;
  let best = null;
  (Array.isArray(favorites) ? favorites : []).forEach((fav) => {
    if (!fav || typeof fav !== 'object') return;
    const loc = normalizeLocation(fav.latitude, fav.longitude);
    if (!loc) return;
    const d = distanceMeters(here.latitude, here.longitude, loc.latitude, loc.longitude);
    if (d === null || d > limit) return;
    if (!best || d < best.distance) best = { favorite: fav, distance: d };
  });
  return best;
}

/** Damerau 编辑距离（错字/漏字/多字/相邻换位），有界。 */
const MAX_FUZZY_TERM_LENGTH = 32; // 超长词只精确匹配，防粘贴长文本把编辑距离算爆
const MAX_FUZZY_HAY_LENGTH = 256; // 单字段模糊扫描上限，精确子串不受影响
const MAX_SEARCH_TERMS = 8; // 超出部分只精确匹配
function fuzzyDistance(a, b, limit) {
  const la = a.length; const lb = b.length;
  if (la > MAX_FUZZY_TERM_LENGTH + 2 || lb > MAX_FUZZY_TERM_LENGTH + 2) return limit + 1;
  if (Math.abs(la - lb) > limit) return limit + 1;
  const d = [];
  for (let i = 0; i <= la; i += 1) { d.push([i]); }
  for (let j = 1; j <= lb; j += 1) d[0].push(j);
  for (let i = 1; i <= la; i += 1) {
    let rowMin = d[i][0];
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, d[i - 2][j - 2] + 1);
      }
      d[i][j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > limit) return limit + 1;
  }
  return d[la][lb];
}

/**
 * 单词模糊命中：子串优先；含数字的词（B2、128、尾号）只精确匹配防误报；
 * 纯文字词长 >=3 时允许错一字/漏字/相邻换位（长词 >=7 允许错两字），
 * 以及子序列命中（中间多隔至多 2 字，如“万达广场”对“万达地下广场”）。
 */
function termFuzzyMatch(term, compactHay) {
  const t = Array.from(term);
  if (t.length < 3 || t.length > MAX_FUZZY_TERM_LENGTH || /\d/.test(term)) return false;
  if (Array.from(compactHay).length > MAX_FUZZY_HAY_LENGTH) {
    compactHay = Array.from(compactHay).slice(0, MAX_FUZZY_HAY_LENGTH).join('');
  }
  const limit = t.length >= 7 ? 2 : 1;
  const hay = Array.from(compactHay);
  // 滑动窗口编辑距离
  for (let len = Math.max(2, t.length - limit); len <= t.length + limit; len += 1) {
    for (let i = 0; i + len <= hay.length; i += 1) {
      const win = hay.slice(i, i + len).join('');
      if (fuzzyDistance(term, win, limit) <= limit) return true;
    }
  }
  // 子序列：词的字按顺序出现，跨度不超过词长+2
  let ti = 0; let start = -1;
  for (let i = 0; i < hay.length && ti < t.length; i += 1) {
    if (hay[i] === t[ti]) {
      if (ti === 0) start = i;
      ti += 1;
      if (ti === t.length && i - start + 1 <= t.length + 2) return true;
    }
  }
  return false;
}

/**
 * 历史搜索：按停车场/楼层/区域/车位/备注/车辆过滤，空格分词全部命中。
 * 子串精确命中优先排序，其次模糊容错命中（错一字/漏字/顺序小差）。
 */
function filterHistory(records, keyword) {
  const list = (Array.isArray(records) ? records : []).filter((r) => r && typeof r === 'object');
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return list.slice();
  const terms = kw.split(/\s+/).filter(Boolean).slice(0, 32); // 词数上限，防粘贴长文本逐词扫全表
  const scored = [];
  list.forEach((r, idx) => {
    const fields = [r.parkingName, r.locationName, r.floor, r.area, r.spot,
      r.spot ? r.spot + '号车位' : '', r.spotText, r.note, r.address,
      r.vehicleName, r.vehiclePlateTail, r.chargingPileNote,
      r.vehiclePlateTail ? '尾号' + r.vehiclePlateTail : '', r.vehicleColor, r.createdText]
      .filter(Boolean).map((v) => String(v).toLowerCase());
    const hay = fields.join(' ');
    // 模糊按单字段比，避免跨字段拼接出假命中（如车位88+88号车位拼出888）
    const compactFields = fields.map((f) =>
      f.replace(/[\s·，,、;；:：/\\|()（）【】\[\]{}<>《》"'“”‘’_-]+/g, ''));
    let exactCount = 0;
    const ok = terms.every((t, termIdx) => {
      if (hay.indexOf(t) >= 0) { exactCount += 1; return true; }
      if (termIdx >= MAX_SEARCH_TERMS) return false; // 长查询尾部词只认精确，控性能
      return compactFields.some((f) => termFuzzyMatch(t, f));
    });
    if (ok) scored.push({ r, idx, exactCount });
  });
  // 精确命中多的排前面，同分保持原顺序
  scored.sort((a, b) => (b.exactCount - a.exactCount) || (a.idx - b.idx));
  return scored.map((s) => s.r);
}

// ---- 数据备份 ----
const BACKUP_APP = 'ZParking';
const BACKUP_VERSION = 1;
// 备份大小统一按 UTF-8 字节计（中文一字 3 字节）：导出预检、导入文件
// 大小、parseBackup 三处共用同一上限，避免导得出却导不回来。
const BACKUP_MAX_BYTES = 2000000;
const BACKUP_LIMITS = {
  maxBytes: BACKUP_MAX_BYTES,
  bytes: BACKUP_MAX_BYTES,
  textLength: BACKUP_MAX_BYTES, // 兼容旧字段名，口径已改为字节，勿再拿 text.length 比
  records: 10000,
  vehicles: 500,
  favorites: 1000,
  places: 200
};

/** UTF-8 字节数（代理对按 4 字节，孤代理按替换字符 3 字节，与写文件口径一致）。 */
function utf8ByteLength(text) {
  const str = String(text == null ? '' : text);
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length &&
        str.charCodeAt(i + 1) >= 0xdc00 && str.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4; i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** 备份文本大小预检：导出/导入共用。返回 {ok, bytes, limit, error}。 */
function checkBackupTextSize(text) {
  const bytes = utf8ByteLength(text);
  const ok = bytes <= BACKUP_MAX_BYTES;
  return {
    ok, bytes, limit: BACKUP_MAX_BYTES,
    error: ok ? '' : '备份文件过大，请确认选的是 ZParking 备份文件'
  };
}
function isBackupTextTooLarge(text) { return !checkBackupTextSize(text).ok; }

/**
 * 彩蛋 seen 修剪策略（上限 500）：
 * - 徽章/一次性键（parking100、atlas10、honk、egg:*、province:* 等）优先保留，
 *   修剪不能把已解锁徽章剪掉导致重复庆祝/徽章消失；
 * - 节日键 festival:<节日>:<年> 每节日只保留最近一年（图鉴只需知道遇见过）；
 * - 夜行者 nightfind:<ts> 只保留最近 5 次（解锁需 5 次、去重只需最后一次）；
 * - 其余累积键（lucky:<记录id>、streak7:<日期> 等）按时间保留最近的，
 *   填满剩余名额。先过滤无效键/时间，再保留最近 500。
 */
const MAX_EGG_SEEN = 500;
function pruneSeen(seen, limit) {
  const cap = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : MAX_EGG_SEEN;
  const raw = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {};
  const entries = Object.keys(raw)
    .filter((k) => k && k.length <= 100)
    .map((k) => ({ key: k, ts: typeof raw[k] === 'number' ? raw[k] : Number(raw[k]) }))
    .filter((e) => isFinite(e.ts) && e.ts > 0)
    .sort((a, b) => b.ts - a.ts); // 最近在前
  if (entries.length <= cap) {
    const out = {};
    entries.forEach((e) => { out[e.key] = e.ts; });
    return out;
  }
  const kept = {};
  let keptCount = 0;
  const keep = (e) => { if (!kept[e.key] && keptCount < cap) { kept[e.key] = e.ts; keptCount += 1; } };
  const isAccumulative = (k) => /^(lucky:|streak7:|nightfind:|festival:)/.test(k);
  // 1) 非累积（徽章/一次性/省份）全保留（本身有界，远小于 500）
  entries.forEach((e) => { if (!isAccumulative(e.key)) keep(e); });
  // 2) 节日每节日保留最近一年、夜行者保留最近 5 次
  const festivalKept = {};
  const excluded = {};
  let nightKept = 0;
  entries.forEach((e) => {
    const m = /^festival:([^:]+):/.exec(e.key);
    if (m) {
      if (!festivalKept[m[1]]) { festivalKept[m[1]] = true; keep(e); }
      else excluded[e.key] = true; // 同节日旧年份不占名额
    }
    if (e.key.indexOf('nightfind:') === 0) {
      if (nightKept < 5) { nightKept += 1; keep(e); }
      else excluded[e.key] = true;
    }
  });
  // 3) 其余累积键按最近填满（被节日/夜行者策略排除的不回填）
  entries.forEach((e) => { if (keptCount < cap && !excluded[e.key]) keep(e); });
  return kept;
}

/** 彩蛋状态白名单：先过滤无效键/时间，再按 pruneSeen 策略保留最近 500 条。 */
function sanitizeEggsState(v) {
  const seen = {};
  const raw = v && typeof v === 'object' && !Array.isArray(v) &&
    v.seen && typeof v.seen === 'object' && !Array.isArray(v.seen) ? v.seen : {};
  Object.keys(raw).forEach((k) => {
    const ts = backupTimestamp(raw[k]);
    if (k && k.length <= 100 && ts !== null) seen[k] = ts;
  });
  return { seen: pruneSeen(seen) };
}

function buildBackup(data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    app: BACKUP_APP,
    backupVersion: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    note: '照片仅保存在原手机本地，备份不含照片文件，导入后记录不带照片。',
    records: (Array.isArray(d.records) ? d.records : []).map((r) =>
      Object.assign({}, r, {
        photoCount: (r && Array.isArray(r.photos) ? r.photos : []).length,
        photos: [],
        annotatedPhotos: []
      })),
    vehicles: Array.isArray(d.vehicles) ? d.vehicles : [],
    // 缴费码图片只存原手机本地，备份不带路径（换机后重新收藏）
    favorites: (Array.isArray(d.favorites) ? d.favorites : []).map((f) =>
      Object.assign({}, f, { payQrPhoto: '' })),
    places: Array.isArray(d.places) ? d.places : [],
    // 彩蛋庆祝/徽章状态与上次备份时间随备份同步，换机不丢徽章、备份提示不误报
    eggs: sanitizeEggsState(d.eggs),
    lastBackupAt: backupTimestamp(d.lastBackupAt)
  };
}

/** 导出预检同口径：生成备份文本并按 UTF-8 字节查上限，超限 ok=false 不产出文件。 */
function buildBackupText(data) {
  const backup = buildBackup(data);
  const text = JSON.stringify(backup, null, 2);
  const size = checkBackupTextSize(text);
  return { ok: size.ok, backup, text: size.ok ? text : '', bytes: size.bytes, limit: size.limit, error: size.error };
}

function backupTimestamp(v) {
  const n = parseTimestamp(v);
  return n !== null && n >= MIN_TIMESTAMP && n <= Date.now() + DAY_MS ? Math.floor(n) : null;
}

/**
 * 校验备份 JSON 文本，返回 {ok, error, data, dropped}。白名单归一化，坏数据不覆盖。
 * - 版本兼容：当前 v1；缺失/0 视为早期 v1 兼容导入；高于当前版本拒绝
 *   （请升级小程序后再导入）；布尔/非数字版本拒绝；
 * - 条数上限：记录 10000 / 车辆 500 / 常用 1000，超限整份拒绝（不截断）；
 * - 时间：2000 年至未来 1 天内，结束不早于开始、时长不超约 10 年，
 *   不合规记录跳过计数；
 * - 费用：单项费率 ≤100000、费用快照 ≤1000000，超限/布尔按未设置处理，
 *   已结束无费用快照落 feeNotEstimated=true 不追溯；
 * - 车辆/常用停车场：空名跳过，同名（去空格、不分大小写）只保留第一条；
 * - 坐标空/布尔/(0,0) 归一化为 null,null。
 */
function parseBackup(text) {
  const rawText = String(text || '');
  if (!checkBackupTextSize(rawText).ok) {
    return { ok: false, error: '备份文件过大，请确认选的是 ZParking 备份文件' };
  }
  const raw = rawText.trim();
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: '所选文件不是有效的备份数据，请确认选的是 ZParking 导出的备份文件' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.app !== BACKUP_APP) {
    return { ok: false, error: '这不是 ZParking 的备份数据' };
  }
  const version = obj.backupVersion === undefined || obj.backupVersion === null
    ? BACKUP_VERSION
    : nullableNumber(obj.backupVersion, 1000);
  if (version === null || version < 0 || Math.floor(version) !== version) {
    return { ok: false, error: '备份版本不兼容，请用当前版本重新导出' };
  }
  if (version > BACKUP_VERSION) {
    return { ok: false, error: '备份来自更新版本，请先升级小程序再导入' };
  }
  // version 0/1 均按 v1 结构兼容解析
  if (!Array.isArray(obj.records) || !Array.isArray(obj.vehicles) || !Array.isArray(obj.favorites) ||
      (obj.places !== undefined && !Array.isArray(obj.places))) {
    return { ok: false, error: '备份数据不完整（缺少记录/车辆/常用停车场）' };
  }
  if (obj.records.length > BACKUP_LIMITS.records ||
      obj.vehicles.length > BACKUP_LIMITS.vehicles ||
      obj.favorites.length > BACKUP_LIMITS.favorites ||
      (obj.places || []).length > BACKUP_LIMITS.places) {
    return { ok: false, error: '备份条数过多（记录/车辆/常用停车场/常用地点超上限），已拒绝导入以免覆盖现有数据' };
  }
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n || 200) : '');
  const idOf = (v) => {
    if (typeof v === 'string' && v.trim() && v.trim().length <= 100) return v.trim();
    if (typeof v === 'number' && isFinite(v)) return String(v);
    return null;
  };
  const feeField = (v) => {
    const n = nullableNumber(v, MAX_FEE_FIELD);
    return n === null ? null : Math.round(n * 100) / 100;
  };
  const feeRuleOf = (rule) => {
    const r = rule && typeof rule === 'object' && !Array.isArray(rule) ? rule : {};
    const free = nullableNumber(r.freeMinutes, MAX_FEE_FIELD);
    return {
      freeMinutes: free === null ? null : Math.floor(free),
      hourlyFee: feeField(r.hourlyFee),
      capFee: feeField(r.capFee)
    };
  };
  let dropped = 0;
  const seenR = {};
  const records = [];
  obj.records.forEach((r) => {
    const id = r && typeof r === 'object' && !Array.isArray(r) ? idOf(r.id) : null;
    const createdAt = id ? backupTimestamp(r.createdAt) : null;
    if (!id || createdAt === null || seenR[id]) { dropped += 1; return; }
    const status = r.status === 'ended' ? 'ended' : 'active';
    let endedAt = null;
    if (status === 'ended') {
      endedAt = backupTimestamp(r.endedAt);
      if (endedAt === null || endedAt < createdAt ||
          endedAt - createdAt > MAX_DURATION_MINUTES * 60000) {
        dropped += 1;
        return;
      }
    }
    seenR[id] = true;
    const loc = normalizeLocation(r.latitude, r.longitude);
    const feeRaw = status === 'ended' ? nullableNumber(r.feeSnapshot, MAX_FEE_SNAPSHOT) : null;
    const feeSnapshot = feeRaw === null ? null : Math.round(feeRaw * 100) / 100;
    const durationRaw = nullableNumber(r.durationMinutesSnapshot, MAX_DURATION_MINUTES);
    const snap = r.feeRuleSnapshot && typeof r.feeRuleSnapshot === 'object' &&
      !Array.isArray(r.feeRuleSnapshot) ? r.feeRuleSnapshot : null;
    const chargeType = r.parkingChargeType === 'free' || r.parkingChargeType === 'paid'
      ? r.parkingChargeType : '';
    const finalFeeSnapshot = chargeType === 'free' && status === 'ended' ? 0 : feeSnapshot;
    // 燃油清充电字段；旧备份无动力字段但有充电状态推断新能源
    const rawCharging = ['waiting','charging','full'].indexOf(r.chargingStatus) >= 0 ? r.chargingStatus : '';
    const powerType = r.vehiclePowerType === 'ev' ? 'ev'
      : r.vehiclePowerType === 'fuel' ? 'fuel' : rawCharging ? 'ev' : 'fuel';
    const chargingStatus = powerType === 'ev' ? rawCharging : '';
    // 充电时刻钳制：不早于停车开始、不晚于停车结束/当前（取早者）
    const chargeCap = Math.min(Date.now(), status === 'ended' ? endedAt : Infinity);
    const clampCharge = (ts) => ts === null ? null
      : Math.min(Math.max(ts, Math.min(createdAt, chargeCap)), chargeCap);
    let chargingStartedAt = chargingStatus ? clampCharge(backupTimestamp(r.chargingStartedAt)) : null;
    let chargingFullAt = chargingStatus === 'full' ? clampCharge(backupTimestamp(r.chargingFullAt)) : null;
    if (chargingFullAt !== null && chargingStartedAt !== null && chargingFullAt < chargingStartedAt) chargingFullAt = chargingStartedAt;
    let chargingEndedAt = chargingStatus && status === 'ended'
      ? clampCharge(backupTimestamp(r.chargingEndedAt) || endedAt) : null;
    if (chargingEndedAt !== null && chargingStartedAt !== null && chargingEndedAt < chargingStartedAt) chargingEndedAt = chargingStartedAt;
    if (chargingEndedAt !== null && chargingFullAt !== null && chargingEndedAt < chargingFullAt) chargingEndedAt = chargingFullAt;
    const idleFee = powerType === 'ev' ? normalizeIdleFee(r)
      : { idleFeeRate: null, idleFeeUnit: 'minute', idleFeeFreeMinutes: null };
    records.push({
      id, status, createdAt, endedAt,
      latitude: loc ? loc.latitude : null,
      longitude: loc ? loc.longitude : null,
      // 截断长度与 store 落盘上限对齐，导出再导入不二次截断丢字
      locationName: str(r.locationName, 120), address: str(r.address, 300),
      accuracy: nullableNumber(r.accuracy, 100000),
      parkingName: str(r.parkingName, 120), floor: str(r.floor, 40), area: str(r.area, 40),
      spot: typeof r.spot === 'number' && isFinite(r.spot) ? String(r.spot).slice(0, 40) : str(r.spot, 40),
      note: str(r.note, 1000), photos: [], annotatedPhotos: [],
      vehicleId: str(r.vehicleId, 100), vehicleName: str(r.vehicleName, 80),
      vehiclePlateTail: str(r.vehiclePlateTail, 20), vehicleColor: str(r.vehicleColor, 40),
      parkingChargeType: chargeType,
      closingTime: normalizeClosingTime(r.closingTime),
      ...idleFee,
      vehiclePowerType: powerType,
      chargingStatus,
      chargingSpeed: chargingStatus && (r.chargingSpeed === 'fast' || r.chargingSpeed === 'slow') ? r.chargingSpeed : '',
      chargingFee: chargingStatus ? nullableNumber(r.chargingFee, 100000) : null,
      chargingPileNote: chargingStatus ? str(r.chargingPileNote, 120) : '',
      chargingStartedAt,
      chargingFullAt,
      chargingEndedAt,
      feeSnapshot: finalFeeSnapshot,
      feeNotEstimated: status === 'ended' ? finalFeeSnapshot === null : false,
      feeLockedAt: status === 'ended' ? backupTimestamp(r.feeLockedAt) : null,
      // 时长快照与起止时间明显不一致（差 >1 分钟）时按起止重算，不信任篡改值
      durationMinutesSnapshot: status === 'ended'
        ? (durationRaw === null ||
            Math.abs(Math.floor(durationRaw) - Math.floor((endedAt - createdAt) / 60000)) > 1
          ? Math.floor((endedAt - createdAt) / 60000)
          : Math.floor(durationRaw))
        : null,
      feeRuleSnapshot: snap
        ? Object.assign(feeRuleOf(snap), {
          favoriteId: str(snap.favoriteId, 100),
          favoriteName: str(snap.favoriteName, 120)
        })
        : null
    });
  });
  // 车辆/常用：id 去重 + 空名跳过 + 同名只留第一条
  const dedupeNamed = (list, mapFn, maxNameLength) => {
    const seenId = {};
    const seenName = {};
    const out = [];
    list.forEach((v) => {
      const id = v && typeof v === 'object' && !Array.isArray(v) ? idOf(v.id) : null;
      // 先按落盘上限截断再去重：只在截断后才同名的两条不能都导入成同名
      const name = id ? str(v.name, maxNameLength || 120).trim() : '';
      const nameKey = name.toLowerCase();
      if (!id || !name || seenId[id] || seenName[nameKey]) { dropped += 1; return; }
      const mapped = mapFn(v, id, name);
      if (!mapped) { dropped += 1; return; }
      seenId[id] = true;
      seenName[nameKey] = true;
      out.push(mapped);
    });
    return out;
  };
  const vehicles = dedupeNamed(obj.vehicles, (v, id, name) => ({
    id, name, plateTail: str(v.plateTail, 20), color: str(v.color, 40), powerType: v.powerType === 'ev' ? 'ev' : 'fuel'
  }), 80);
  const favorites = dedupeNamed(obj.favorites, (f, id, name) => {
    const loc = normalizeLocation(f.latitude, f.longitude);
    return {
      id, name, floor: str(f.floor, 40), area: str(f.area, 40),
      note: str(f.note, 1000),
      easyFloor: str(f.easyFloor, 40), easyArea: str(f.easyArea, 40), easyNote: str(f.easyNote, 200),
      closingTime: normalizeClosingTime(f.closingTime),
      ...normalizeIdleFee(f),
      latitude: loc ? loc.latitude : null,
      longitude: loc ? loc.longitude : null,
      address: str(f.address, 300),
      parkingChargeType: f.parkingChargeType === 'free' || f.parkingChargeType === 'paid'
        ? f.parkingChargeType : '',
      feeRule: feeRuleOf(f.feeRule),
      payQrPhoto: '' // 缴费码图片不在备份内，导入后重新收藏
    };
  }, 120);
  // 常用地点：旧备份没有该字段时兼容为空；无坐标的地点无法导航，跳过计数
  const places = dedupeNamed(Array.isArray(obj.places) ? obj.places : [], (p, id, name) => {
    const loc = normalizeLocation(p.latitude, p.longitude);
    if (!loc) return null;
    return {
      id, name,
      kind: ['home', 'company', 'school', 'other'].indexOf(p.kind) >= 0 ? p.kind : 'other',
      latitude: loc.latitude, longitude: loc.longitude,
      address: str(p.address, 300)
    };
  }, 80).filter(Boolean);
  // 旧备份可能带 feeSettings（旧版费率字段，已下线）：兼容解析但忽略，不恢复旧规则
  const feeSettings = {};
  const exportedAt = typeof obj.exportedAt === 'string' &&
    !isNaN(Date.parse(obj.exportedAt)) ? obj.exportedAt : '';
  return {
    ok: true,
    dropped,
    exportedAt,
    data: {
      records, vehicles, favorites, places, feeSettings,
      // 旧备份没有这两项时为 null：导入保留当前彩蛋/备份时间，不清掉
      eggs: obj.eggs === undefined ? null : sanitizeEggsState(obj.eggs),
      lastBackupAt: obj.lastBackupAt === undefined ? null : backupTimestamp(obj.lastBackupAt)
    }
  };
}

module.exports = {
  AUTO_RECOGNIZE_RADIUS,
  BACKUP_VERSION,
  BACKUP_LIMITS,
  BACKUP_MAX_BYTES,
  utf8ByteLength,
  checkBackupTextSize,
  isBackupTextTooLarge,
  buildBackupText,
  pruneSeen,
  MAX_EGG_SEEN,
  MAX_FUZZY_TERM_LENGTH,
  MAX_FUZZY_HAY_LENGTH,
  MAX_SEARCH_TERMS,
  buildShareQuery,
  parseShareQuery,
  findNearbyFavorite,
  payQrForRecord,
  easySpotText,
  normalizeClosingTime,
  closingText,
  closingWarning,
  closingFormTip,
  favoriteForRecord,
  validateIdleFeeForm,
  MAX_IDLE_FREE_MINUTES,
  MIN_IDLE_FEE_RATE,
  filterHistory,
  buildBackup,
  parseBackup,
  sanitizeEggsState,
  legacySpotText,
  mergedSpotNote,
  spotDisplayText,
  separateNoteText,
  parseSpotSelection,
  chargingInfo,
  chargingMinutes,
  idleFeeInfo,
  normalizeIdleFee
};
