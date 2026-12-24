/**
 * 停车统计：基于本地历史记录计算。
 * 费用口径（不追溯）：已结束记录只认结束时落下的 feeSnapshot；
 * feeNotEstimated=true 或无费用快照的历史记录一律不补算，
 * 之后填/改全局费率都不会让旧历史冒出费用。
 * 进行中记录才按已锁定快照（无快照旧记录按已保存全局）实时估算。
 */
const { calcFee, nullableNumber, parseTimestamp } = require('./time');
const { chargingMinutes } = require('./features');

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
 * 进行中按锁定快照估算（快照对象缺项不回退全局），无快照才回退已保存全局。
 */
function recordFee(r, feeSettings) {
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
    const own = locked ? nullableNumber(snap[field], 100000) : null;
    const global = feeSettings ? nullableNumber(feeSettings[field], 100000) : null;
    effective[field] = locked ? own : global;
  });
  return calcFee(createdAt, Date.now(), effective).fee;
}

function recordMinutes(r) {
  if (!r || typeof r !== 'object') return 0;
  const snapshot = nullableNumber(r.durationMinutesSnapshot, MAX_DURATION_MINUTES);
  if (snapshot !== null) return Math.floor(snapshot);
  const createdAt = validTimestamp(r.createdAt);
  const endedAt = validTimestamp(r.endedAt);
  if (createdAt === null || endedAt === null || endedAt < createdAt) return 0;
  return Math.min(MAX_DURATION_MINUTES, Math.floor((endedAt - createdAt) / 60000));
}

/**
 * 返回 { months: [{key,label,count,minutes,fee,hasFee}], topPlaces: [{name,count,fee,hasFee}] }
 * months 按时间倒序（最近月份在前）。时间无效的记录跳过。
 */
function buildStats(historyRecords, feeSettings) {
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
        count: 0, minutes: 0, fee: 0, hasFee: false, chargingCount: 0, chargingMinutes: 0, chargingFee: 0
      });
    }
    const rawFee = recordFee(r, feeSettings);
    const fee = rawFee === null ? 0 : Math.max(0, rawFee || 0);
    const month = monthMap.get(key);
    month.count += 1;
    month.minutes += Math.max(0, recordMinutes(r) || 0);
    const isCharging = r.chargingStatus === 'charging' || r.chargingStatus === 'full';
    if (isCharging) {
      month.chargingCount += 1;
      month.chargingMinutes += chargingMinutes(r);
      const cf = nullableNumber(r.chargingFee, 100000);
      if (cf !== null) month.chargingFee += cf;
    }
    if (rawFee !== null) { month.fee += fee; month.hasFee = true; }

    const name = String(r.parkingName || r.locationName || '').trim() || '未命名停车场';
    if (!placeMap.has(name)) placeMap.set(name, { name, count: 0, fee: 0, hasFee: false });
    const place = placeMap.get(name);
    place.count += 1;
    const vName = String(r.vehicleName || '').trim() || '未选车辆';
    if (!vehicleMap.has(vName)) vehicleMap.set(vName, { name: vName, count: 0, minutes: 0, chargingCount: 0, chargingMinutes: 0, chargingFee: 0 });
    const veh = vehicleMap.get(vName);
    veh.count += 1;
    veh.minutes += Math.max(0, recordMinutes(r) || 0);
    if (isCharging) {
      veh.chargingCount += 1;
      veh.chargingMinutes += chargingMinutes(r);
      const cf2 = nullableNumber(r.chargingFee, 100000);
      if (cf2 !== null) veh.chargingFee += cf2;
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
  months.forEach((m) => { m.chargingFee = Math.round(m.chargingFee * 100) / 100; });
  const byVehicle = Array.from(vehicleMap.values())
    .map((v) => { v.chargingFee = Math.round(v.chargingFee * 100) / 100; return v; })
    .sort((a, b) => b.count - a.count);
  return { months, topPlaces, byVehicle };
}

module.exports = { buildStats, recordFee, recordMinutes, monthKey };
