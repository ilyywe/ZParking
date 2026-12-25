/**
 * 停车统计：基于本地历史记录计算。
 * 费用口径（不追溯）：已结束记录只认结束时落下的 feeSnapshot；
 * feeNotEstimated=true 或无费用快照的历史记录一律不补算，
 * 旧历史不会被追溯补算。
 * 进行中记录只按已锁定快照实时估算，无快照不估算。
 */
const { calcFee, nullableNumber, parseTimestamp } = require('./time');
const { chargingMinutes, idleFeeInfo } = require('./features');

const MAX_FEE_SNAPSHOT = 1000000;
const MAX_DURATION_MINUTES = 10 * 366 * 1440;
const MIN_TIMESTAMP = 946684800000; // 2000-01-01
const MAX_TIMESTAMP = 4102444800000; // 2100-01-01
const FEE_FIELDS = ['freeMinutes', 'hourlyFee', 'capFee'];

function validTimestamp(v) {
  const n = parseTimestamp(v);
  return n !== null && n >= MIN_TIMESTAMP && n <= MAX_TIMESTAMP ? n : null;
}

function monthKey(ts) {
  const t = validTimestamp(ts);
  if (t === null) return '';
  const d = new Date(t);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

/** 严格费用快照：布尔/空/负数/超上限不算快照（true 不转 1）。 */
function feeSnapshotOf(r) {
  if (!r || typeof r !== 'object') return null;
  const n = nullableNumber(r.feeSnapshot, MAX_FEE_SNAPSHOT);
  return n === null ? null : Math.round(n * 100) / 100;
}

function chargeTypeOf(r) {
  if (r.parkingChargeType === 'free' || r.parkingChargeType === 'paid') {
    return r.parkingChargeType;
  }
  const snap = r.feeRuleSnapshot;
  if (snap && typeof snap === 'object' && !Array.isArray(snap) &&
      FEE_FIELDS.some((k) => nullableNumber(snap[k], 100000) !== null)) return 'paid';
  const rule = r.feeRule;
  if (rule && typeof rule === 'object' && !Array.isArray(rule) &&
      FEE_FIELDS.some((k) => nullableNumber(rule[k], 100000) !== null)) return 'paid';
  return '';
}

function isEnded(r) {
  return r.status === 'ended' || validTimestamp(r.endedAt) !== null;
}

/**
 * 单条记录费用：免费=0；有费用快照=快照；已结束无快照/未估算=null（不追溯）；
 * 进行中只按锁定快照估算，缺项保持未设置，无快照不估算。
 */
function recordFee(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const type = chargeTypeOf(r);
  if (type === 'free') return 0;
  const snapshot = feeSnapshotOf(r);
  if (snapshot !== null) return snapshot;
  if (r.feeNotEstimated === true) return null;
  if (isEnded(r)) return null; // 历史不追溯补算
  if (type !== 'paid') return null;
  const createdAt = validTimestamp(r.createdAt);
  if (createdAt === null) return null;
  const snap = r.feeRuleSnapshot;
  const locked = snap && typeof snap === 'object' && !Array.isArray(snap);
  const effective = {};
  FEE_FIELDS.forEach((field) => {
    effective[field] = locked ? nullableNumber(snap[field], 100000) : null;
  });
  return calcFee(createdAt, Date.now(), effective).fee;
}

function recordMinutes(r) {
  if (!r || typeof r !== 'object') return 0;
  const snapshot = nullableNumber(r.durationMinutesSnapshot, MAX_DURATION_MINUTES);
  const createdAt = validTimestamp(r.createdAt);
  const endedAt = validTimestamp(r.endedAt);
  if (createdAt !== null && endedAt !== null && endedAt >= createdAt) {
    const computed = Math.min(MAX_DURATION_MINUTES, Math.floor((endedAt - createdAt) / 60000));
    // 时长快照与起止核对：差 >1 分钟不信任快照，按起止重算
    if (snapshot !== null && Math.abs(Math.floor(snapshot) - computed) <= 1) return Math.floor(snapshot);
    return computed;
  }
  if (snapshot !== null && r.status === 'ended') return Math.floor(snapshot);
  return 0;
}

/**
 * 返回 { months: [{key,label,count,minutes,fee,hasFee}], topPlaces: [{name,count,fee,hasFee}] }
 * months 按时间倒序（最近月份在前）。时间无效的记录跳过。
 */
function buildStats(historyRecords) {
  const monthMap = new Map();
  const placeMap = new Map();
  const vehicleMap = new Map();
  (Array.isArray(historyRecords) ? historyRecords : []).forEach((r) => {
    if (!r || typeof r !== 'object') return;
    const ts = validTimestamp(r.endedAt) || validTimestamp(r.createdAt);
    if (ts === null) return;
    const key = monthKey(ts);
    if (!monthMap.has(key)) {
      const d = new Date(ts);
      monthMap.set(key, {
        key,
        label: d.getFullYear() + '年' + (d.getMonth() + 1) + '月',
        count: 0, minutes: 0, fee: 0, hasFee: false, chargingCount: 0, chargingMinutes: 0, chargingFee: 0, idleFee: 0
      });
    }
    const rawFee = recordFee(r);
    const fee = rawFee === null ? 0 : Math.max(0, rawFee || 0);
    const month = monthMap.get(key);
    month.count += 1;
    month.minutes += Math.max(0, recordMinutes(r) || 0);
    const isCharging = r.vehiclePowerType !== 'fuel' && (r.chargingStatus === 'charging' || r.chargingStatus === 'full');
    if (isCharging) {
      month.chargingCount += 1;
      month.chargingMinutes += chargingMinutes(r);
      const cf = nullableNumber(r.chargingFee, 100000);
      if (cf !== null) month.chargingFee += cf;
      const idle=idleFeeInfo(r); if(idle.fee!==null) month.idleFee+=idle.fee;
    }
    if (rawFee !== null) { month.fee += fee; month.hasFee = true; }

    const name = String(r.parkingName || r.locationName || '').trim() || '未命名停车场';
    if (!placeMap.has(name)) placeMap.set(name, { name, count: 0, fee: 0, hasFee: false });
    const place = placeMap.get(name);
    place.count += 1;
    const vName = String(r.vehicleName || '').trim() || '未选车辆';
    if (!vehicleMap.has(vName)) vehicleMap.set(vName, { name: vName, count: 0, minutes: 0, chargingCount: 0, chargingMinutes: 0, chargingFee: 0, idleFee: 0 });
    const veh = vehicleMap.get(vName);
    veh.count += 1;
    veh.minutes += Math.max(0, recordMinutes(r) || 0);
    if (isCharging) {
      veh.chargingCount += 1;
      veh.chargingMinutes += chargingMinutes(r);
      const cf2 = nullableNumber(r.chargingFee, 100000);
      if (cf2 !== null) veh.chargingFee += cf2;
      const idle2=idleFeeInfo(r); if(idle2.fee!==null) veh.idleFee+=idle2.fee;
    }
    if (rawFee !== null) { place.fee += fee; place.hasFee = true; }
  });
  const months = Array.from(monthMap.keys()).sort().reverse().map((k) => {
    const m = monthMap.get(k);
    m.fee = Math.round(m.fee * 100) / 100;
    return m;
  });
  const topPlaces = Array.from(placeMap.values())
    .map((p) => {
      p.fee = Math.round(p.fee * 100) / 100;
      return p;
    })
    .sort((a, b) => b.count - a.count || b.fee - a.fee)
    .slice(0, 5);
  months.forEach((m) => { m.chargingFee = Math.round(m.chargingFee * 100) / 100; m.idleFee=Math.round((m.idleFee||0)*100)/100; });
  const byVehicle = Array.from(vehicleMap.values())
    .map((v) => { v.chargingFee = Math.round(v.chargingFee * 100) / 100; v.idleFee=Math.round((v.idleFee||0)*100)/100; return v; })
    .sort((a, b) => b.count - a.count);
  return { months, topPlaces, byVehicle };
}

/**
 * 停车场图鉴：去过的逐个点亮，未去过的常用停车场灰色待点亮。
 * 数据来自历史 + 正在停车记录（按停车场名称归组，同名合并）与常用停车场。
 * 返回 { litCount, totalCount, places: [{name, lit, isFavorite, count,
 *   firstAt, lastAt, minutes, activeCount}] }
 * 点亮在前（次数多、最近去过优先），待点亮在后（按名称）。
 * 正在停车的时长按 now 实时计入总时长；时间无效的记录不点亮。
 */
function placeNameOf(obj) {
  return String((obj && (obj.parkingName || obj.locationName || obj.name)) || '').trim();
}

function buildAtlas(records, favorites, nowTs) {
  const now = validTimestamp(nowTs) || Date.now();
  const map = new Map();
  const ensure = (name) => {
    if (!map.has(name)) {
      map.set(name, {
        name, lit: false, isFavorite: false, count: 0,
        firstAt: null, lastAt: null, minutes: 0, activeCount: 0
      });
    }
    return map.get(name);
  };
  const favoriteNames = {};
  (Array.isArray(favorites) ? favorites : []).forEach((f) => {
    const name = placeNameOf(f);
    if (name) { ensure(name).isFavorite = true; favoriteNames[name] = true; }
  });
  (Array.isArray(records) ? records : []).forEach((r) => {
    if (!r || typeof r !== 'object') return;
    const createdAt = validTimestamp(r.createdAt);
    if (createdAt === null) return;
    // 同一停车场归组：parkingName 或 locationName 任一匹配常用名，
    // 就归到常用名下（定位名常是常用名、停车场名是手填全称，反之亦然），
    // 不再拆成一个已点亮 + 一个待点亮两个图鉴格
    const candidates = [String(r.parkingName || '').trim(), String(r.locationName || '').trim()].filter(Boolean);
    const favoriteHit = candidates.find((n) => favoriteNames[n]);
    const place = ensure(favoriteHit || placeNameOf(r) || '未命名停车场');
    if (favoriteHit) place.isFavorite = true;
    place.lit = true;
    place.count += 1;
    if (place.firstAt === null || createdAt < place.firstAt) place.firstAt = createdAt;
    if (place.lastAt === null || createdAt > place.lastAt) place.lastAt = createdAt;
    if (isEnded(r)) {
      place.minutes += Math.max(0, recordMinutes(r) || 0);
    } else {
      place.activeCount += 1;
      place.minutes += Math.min(MAX_DURATION_MINUTES,
        Math.max(0, Math.floor((now - createdAt) / 60000)));
    }
  });
  const places = Array.from(map.values()).sort((a, b) => {
    if (a.lit !== b.lit) return a.lit ? -1 : 1;
    if (a.lit) return b.count - a.count || (b.lastAt || 0) - (a.lastAt || 0);
    return a.name.localeCompare(b.name, 'zh');
  });
  return {
    litCount: places.filter((p) => p.lit).length,
    totalCount: places.length,
    places
  };
}

/**
 * 历史停车热力图：按停车开始时间统计 星期（周一至周日）× 时段。
 * 时段：凌晨0-6 / 上午6-11 / 中午11-14 / 下午14-18 / 晚上18-22 / 深夜22-24。
 * 返回 { total, max, buckets:[{label,range,total}], rows:[{label,total,cells:[{count,level}]}],
 *        peak:{weekday,bucket,count}|null, peakWeekday, peakBucket }
 * level 0-4 按占最大值比例分档；时间无效记录不计。
 */
const HEAT_BUCKETS = [
  { label: '凌晨', range: '0-6点', from: 0, to: 6 },
  { label: '上午', range: '6-11点', from: 6, to: 11 },
  { label: '中午', range: '11-14点', from: 11, to: 14 },
  { label: '下午', range: '14-18点', from: 14, to: 18 },
  { label: '晚上', range: '18-22点', from: 18, to: 22 },
  { label: '深夜', range: '22-24点', from: 22, to: 24 }
];
const HEAT_WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function buildHeatmap(records) {
  const grid = HEAT_WEEKDAYS.map(() => HEAT_BUCKETS.map(() => 0));
  let total = 0;
  (Array.isArray(records) ? records : []).forEach((r) => {
    if (!r || typeof r !== 'object') return;
    const ts = validTimestamp(r.createdAt);
    if (ts === null) return;
    const d = new Date(ts);
    const row = (d.getDay() + 6) % 7; // 周一=0
    const hour = d.getHours();
    const col = HEAT_BUCKETS.findIndex((b) => hour >= b.from && hour < b.to);
    if (col < 0) return;
    grid[row][col] += 1;
    total += 1;
  });
  let max = 0;
  grid.forEach((row) => row.forEach((c) => { if (c > max) max = c; }));
  const levelOf = (c) => {
    if (!c || !max) return 0;
    const ratio = c / max;
    let level = ratio >= 0.85 ? 4 : ratio >= 0.6 ? 3 : ratio >= 0.35 ? 2 : 1;
    // 色阶不夸大：只停过 1 次不染最深色，2 次最高 3 档；最大值本身仍为最深档（max>=3 时）
    if (c === 1) level = Math.min(level, 2);
    else if (c === 2) level = Math.min(level, 3);
    if (c === max && max >= 3) level = 4;
    return level;
  };
  const peaks = [];
  const rows = HEAT_WEEKDAYS.map((label, i) => {
    const cells = grid[i].map((count, j) => {
      if (count > 0 && count === max) {
        peaks.push({ weekday: label, bucket: HEAT_BUCKETS[j].label, range: HEAT_BUCKETS[j].range, count });
      }
      return { count, level: levelOf(count), weekday: label, bucket: HEAT_BUCKETS[j].label, range: HEAT_BUCKETS[j].range };
    });
    return { label, total: cells.reduce((s, c) => s + c.count, 0), cells };
  });
  const buckets = HEAT_BUCKETS.map((b, j) => ({
    label: b.label, range: b.range,
    total: grid.reduce((s, row) => s + row[j], 0)
  }));
  const peak = peaks.length ? peaks[0] : null;
  const maxRowTotal = total ? Math.max.apply(null, rows.map((r) => r.total)) : 0;
  const maxBucketTotal = total ? Math.max.apply(null, buckets.map((b) => b.total)) : 0;
  const peakWeekdays = total ? rows.filter((r) => r.total === maxRowTotal) : [];
  const peakBuckets = total ? buckets.filter((b) => b.total === maxBucketTotal) : [];
  const peakWeekday = peakWeekdays.length ? peakWeekdays[0] : null;
  const peakBucket = peakBuckets.length ? peakBuckets[0] : null;
  // 并列峰值如实列出（最多列 4 个，其余用「等 N 处」），不冒充唯一最常停
  const peakText = !peaks.length ? '' : peaks.length === 1
    ? '最常停：' + peaks[0].weekday + peaks[0].bucket + '（' + peaks[0].range + '），' + peaks[0].count + ' 次。'
    : '并列最常停：' + peaks.slice(0, 4).map((p) => p.weekday + p.bucket).join('、') +
      (peaks.length > 4 ? ' 等 ' + peaks.length + ' 处' : '') + '，各 ' + max + ' 次。';
  const peakSummaryText = !total ? '' :
    '· ' + peakWeekdays.map((r) => r.label).join('、') + (peakWeekdays.length > 1 ? '并列' : '') +
    '停最多（' + maxRowTotal + '次）· ' + peakBuckets.map((b) => b.label).join('、') +
    (peakBuckets.length > 1 ? '并列' : '') + '最常停（' + maxBucketTotal + '次）';
  return { total, max, buckets, rows, peak, peaks, peakText, peakWeekday, peakWeekdays, peakBucket, peakBuckets, peakSummaryText };
}

module.exports = { buildStats, buildAtlas, buildHeatmap, recordFee, recordMinutes, monthKey };
