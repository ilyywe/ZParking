/** 停车统计：基于本地历史记录计算，兼容旧数据缺费用快照。 */
const { calcFee } = require('./time');

function monthKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function hasSnapshot(v) {
  return v !== null && v !== undefined && v !== '' && isFinite(Number(v)) && Number(v) >= 0;
}

function recordFee(r, feeSettings) {
  if (hasSnapshot(r.feeSnapshot)) return Number(r.feeSnapshot);
  if (!r.createdAt) return 0;
  // 无费用快照的旧数据：有绑定费率快照时按快照算，缺项回退全局
  const rule = r.feeRuleSnapshot || {};
  const effective = Object.assign({}, feeSettings || {});
  ['freeMinutes', 'hourlyFee', 'capFee'].forEach((field) => {
    if (rule[field] !== null && rule[field] !== undefined && rule[field] !== '' && isFinite(Number(rule[field]))) {
      effective[field] = Number(rule[field]);
    }
  });
  return calcFee(r.createdAt, r.endedAt || r.createdAt, effective).fee;
}

function recordMinutes(r) {
  if (hasSnapshot(r.durationMinutesSnapshot)) return Number(r.durationMinutesSnapshot);
  if (!r.createdAt || !r.endedAt) return 0;
  return Math.max(0, Math.floor((r.endedAt - r.createdAt) / 60000));
}

/**
 * 返回 { months: [{key,label,count,minutes,fee}], topPlaces: [{name,count,fee}] }
 * months 按时间倒序（最近月份在前）。
 */
function buildStats(historyRecords, feeSettings) {
  const monthMap = new Map();
  const placeMap = new Map();
  (historyRecords || []).forEach((r) => {
    const ts = r.endedAt || r.createdAt;
    if (!ts) return;
    const key = monthKey(ts);
    if (!monthMap.has(key)) {
      const d = new Date(ts);
      monthMap.set(key, {
        key,
        label: d.getFullYear() + '年' + (d.getMonth() + 1) + '月',
        count: 0, minutes: 0, fee: 0
      });
    }
    const fee = Math.max(0, recordFee(r, feeSettings) || 0);
    const month = monthMap.get(key);
    month.count += 1;
    month.minutes += Math.max(0, recordMinutes(r) || 0);
    month.fee += fee;

    const name = String(r.parkingName || r.locationName || '').trim() || '未命名停车场';
    if (!placeMap.has(name)) placeMap.set(name, { name, count: 0, fee: 0 });
    const place = placeMap.get(name);
    place.count += 1;
    place.fee += fee;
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
  return { months, topPlaces };
}

module.exports = { buildStats, recordFee, recordMinutes, monthKey };
