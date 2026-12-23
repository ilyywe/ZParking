/** 1.0.1 实用功能纯逻辑：分享编解码、常用停车场识别、历史搜索、数据备份校验。 */
const { distanceMeters } = require('./geo');

const AUTO_RECOGNIZE_RADIUS = 300; // 米

function clip(v, n) {
  return String(v == null ? '' : v).slice(0, n);
}

/** 把停车记录编码成分享 path 参数（不带本地照片）。 */
function buildShareQuery(r) {
  const q = {
    n: clip(r.parkingName || r.locationName || '', 40),
    f: clip(r.floor, 12),
    a: clip(r.area, 12),
    s: clip(r.spot, 12),
    t: clip(r.note, 80),
    v: clip([r.vehicleName, r.vehiclePlateTail ? '尾号' + r.vehiclePlateTail : '', r.vehicleColor].filter(Boolean).join(' '), 40),
    c: r.createdAt || ''
  };
  if (typeof r.latitude === 'number' && typeof r.longitude === 'number') {
    q.la = r.latitude.toFixed(6);
    q.lo = r.longitude.toFixed(6);
    q.ad = clip(r.address, 60);
  }
  return Object.keys(q)
    .filter((k) => q[k] !== '' && q[k] != null)
    .map((k) => k + '=' + encodeURIComponent(q[k]))
    .join('&');
}

function parseShareQuery(options) {
  const o = options || {};
  const dec = (v) => {
    try { return decodeURIComponent(v || ''); } catch (e) { return v || ''; }
  };
  const la = Number(o.la);
  const lo = Number(o.lo);
  const hasLocation = isFinite(la) && isFinite(lo) && o.la !== undefined && o.lo !== undefined;
  const parts = [];
  if (dec(o.f)) parts.push(dec(o.f));
  if (dec(o.a)) parts.push(dec(o.a));
  if (dec(o.s)) parts.push(dec(o.s) + '号车位');
  return {
    parkingName: dec(o.n),
    floor: dec(o.f),
    area: dec(o.a),
    spot: dec(o.s),
    note: dec(o.t),
    vehicleText: dec(o.v),
    address: dec(o.ad),
    createdAt: Number(o.c) || null,
    latitude: hasLocation ? la : null,
    longitude: hasLocation ? lo : null,
    hasLocation,
    spotText: parts.join(' · ')
  };
}

/** 在阈值内找最近的常用停车场，返回 {favorite, distance} 或 null。 */
function findNearbyFavorite(latitude, longitude, favorites, radius) {
  const limit = radius || AUTO_RECOGNIZE_RADIUS;
  let best = null;
  (favorites || []).forEach((fav) => {
    if (typeof fav.latitude !== 'number' || typeof fav.longitude !== 'number') return;
    const d = distanceMeters(latitude, longitude, fav.latitude, fav.longitude);
    if (d == null || d > limit) return;
    if (!best || d < best.distance) best = { favorite: fav, distance: d };
  });
  return best;
}

/** 历史搜索：按停车场/楼层/区域/车位/备注/车辆过滤，空格分词全部命中。 */
function filterHistory(records, keyword) {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return (records || []).slice();
  const terms = kw.split(/\s+/).filter(Boolean);
  return (records || []).filter((r) => {
    const hay = [r.parkingName, r.locationName, r.floor, r.area, r.spot, r.note, r.address, r.vehicleName, r.vehiclePlateTail]
      .filter(Boolean).join(' ').toLowerCase();
    return terms.every((t) => hay.indexOf(t) >= 0);
  });
}

const BACKUP_APP = 'ZParking';
const BACKUP_VERSION = 1;

function buildBackup(data) {
  return {
    app: BACKUP_APP,
    backupVersion: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    note: '照片仅保存在原手机本地，备份不含照片文件，导入后记录不带照片。',
    records: (data.records || []).map((r) => Object.assign({}, r, { photoCount: (r.photos || []).length, photos: [] })),
    vehicles: data.vehicles || [],
    favorites: data.favorites || [],
    feeSettings: data.feeSettings || {}
  };
}

/** 校验备份 JSON 文本，返回 {ok, error, data}。 */
function parseBackup(text) {
  let obj;
  try {
    obj = JSON.parse(String(text || '').trim());
  } catch (e) {
    return { ok: false, error: '内容不是有效的备份数据，请粘贴完整的备份文本' };
  }
  if (!obj || typeof obj !== 'object' || obj.app !== BACKUP_APP) {
    return { ok: false, error: '这不是 ZParking 的备份数据' };
  }
  if (!Array.isArray(obj.records) || !Array.isArray(obj.vehicles) || !Array.isArray(obj.favorites)) {
    return { ok: false, error: '备份数据不完整（缺少记录/车辆/常用停车场）' };
  }
  const records = obj.records.filter((r) => r && typeof r === 'object' && r.id && r.createdAt)
    .map((r) => Object.assign({}, r, { photos: [] }));
  return {
    ok: true,
    data: {
      records,
      vehicles: obj.vehicles.filter((v) => v && v.id),
      favorites: obj.favorites.filter((f) => f && f.id),
      feeSettings: obj.feeSettings && typeof obj.feeSettings === 'object' ? obj.feeSettings : {}
    }
  };
}

module.exports = {
  AUTO_RECOGNIZE_RADIUS,
  buildShareQuery,
  parseShareQuery,
  findNearbyFavorite,
  filterHistory,
  buildBackup,
  parseBackup
};
