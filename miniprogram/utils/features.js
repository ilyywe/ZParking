/** 1.0.1 实用功能纯逻辑：分享编解码、常用停车场识别、历史搜索、数据备份校验。 */
const { distanceMeters } = require('./geo');

const AUTO_RECOGNIZE_RADIUS = 300; // 米

function clip(v, n) {
  return Array.from(String(v == null ? '' : v)).slice(0, n).join('');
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
  q.ad = clip(r.address, 60);
  const la = Number(r.latitude); const lo = Number(r.longitude);
  if (r.latitude != null && r.longitude != null && isFinite(la) && isFinite(lo) &&
      Math.abs(la) <= 90 && Math.abs(lo) <= 180) {
    q.la = la.toFixed(6);
    q.lo = lo.toFixed(6);
  }
  return Object.keys(q)
    .filter((k) => q[k] !== '' && q[k] != null)
    .map((k) => k + '=' + encodeURIComponent(q[k]))
    .join('&');
}

function parseShareQuery(options) {
  const o = options || {};
  // onLoad options 已被框架解码一次，不再二次解码，避免篡改字面量 %XX
  const dec = (v) => String(v == null ? '' : v);
  const la = Number(o.la);
  const lo = Number(o.lo);
  const hasLocation = o.la !== undefined && o.lo !== undefined && o.la !== '' && o.lo !== '' &&
    isFinite(la) && isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180;
  const parts = [];
  if (dec(o.f)) parts.push(dec(o.f));
  if (dec(o.a)) parts.push(dec(o.a));
  if (dec(o.s)) parts.push(/号车位$/.test(dec(o.s)) ? dec(o.s) : dec(o.s) + '号车位');
  return {
    parkingName: dec(o.n),
    floor: dec(o.f),
    area: dec(o.a),
    spot: dec(o.s),
    note: dec(o.t),
    vehicleText: dec(o.v),
    address: dec(o.ad),
    createdAt: isFinite(Number(o.c)) && Number(o.c) > 946684800000 && Number(o.c) <= Date.now() + 86400000 ? Number(o.c) : null,
    latitude: hasLocation ? la : null,
    longitude: hasLocation ? lo : null,
    hasLocation,
    spotText: parts.join(' · ')
  };
}

/** 在阈值内找最近的常用停车场，返回 {favorite, distance} 或 null。 */
function findNearbyFavorite(latitude, longitude, favorites, radius) {
  const limit = radius == null ? AUTO_RECOGNIZE_RADIUS : radius;
  if (latitude == null || longitude == null || !isFinite(Number(latitude)) || !isFinite(Number(longitude)) ||
      Math.abs(Number(latitude)) > 90 || Math.abs(Number(longitude)) > 180) return null;
  let best = null;
  (favorites || []).forEach((fav) => {
    if (fav.latitude == null || fav.longitude == null || !isFinite(Number(fav.latitude)) ||
        !isFinite(Number(fav.longitude)) || Math.abs(Number(fav.latitude)) > 90 ||
        Math.abs(Number(fav.longitude)) > 180) return;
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
    const hay = [r.parkingName, r.locationName, r.floor, r.area, r.spot,
      r.spot ? r.spot + '号车位' : '', r.spotText, r.note, r.address,
      r.vehicleName, r.vehiclePlateTail,
      r.vehiclePlateTail ? '尾号' + r.vehiclePlateTail : '', r.vehicleColor, r.createdText]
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

/** 校验备份 JSON 文本，返回 {ok, error, data, dropped}。白名单归一化，坏数据不覆盖。 */
function parseBackup(text) {
  const raw = String(text || '').trim();
  if (raw.length > 2000000) return { ok: false, error: '备份内容过大，请确认粘贴的是 ZParking 备份' };
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: '内容不是有效的备份数据，请粘贴完整的备份文本' };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.app !== BACKUP_APP) {
    return { ok: false, error: '这不是 ZParking 的备份数据' };
  }
  if (Number(obj.backupVersion) !== BACKUP_VERSION) {
    return { ok: false, error: '备份版本不兼容，请用当前版本重新导出' };
  }
  if (!Array.isArray(obj.records) || !Array.isArray(obj.vehicles) || !Array.isArray(obj.favorites)) {
    return { ok: false, error: '备份数据不完整（缺少记录/车辆/常用停车场）' };
  }
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n || 200) : '');
  const numOrNull = (v) => (v != null && v !== '' && isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
  let dropped = 0;
  const seenR = {};
  const records = [];
  obj.records.forEach((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r) || !r.id ||
        !isFinite(Number(r.createdAt)) || Number(r.createdAt) <= 0 || seenR[String(r.id)]) { dropped += 1; return; }
    seenR[String(r.id)] = true;
    const createdAt = Number(r.createdAt);
    const status = r.status === 'ended' ? 'ended' : 'active';
    const lat = Number(r.latitude); const lng = Number(r.longitude);
    const hasLoc = r.latitude != null && r.longitude != null && isFinite(lat) && isFinite(lng) &&
      Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    records.push({
      id: String(r.id), status, createdAt,
      endedAt: status === 'ended'
        ? (isFinite(Number(r.endedAt)) && Number(r.endedAt) >= createdAt ? Number(r.endedAt) : createdAt)
        : null,
      latitude: hasLoc ? lat : null, longitude: hasLoc ? lng : null,
      locationName: str(r.locationName, 60), address: str(r.address, 120),
      accuracy: numOrNull(r.accuracy),
      parkingName: str(r.parkingName, 60), floor: str(r.floor, 20), area: str(r.area, 20),
      spot: str(r.spot, 20), note: str(r.note, 200), photos: [],
      vehicleId: str(r.vehicleId, 60), vehicleName: str(r.vehicleName, 40),
      vehiclePlateTail: str(r.vehiclePlateTail, 12), vehicleColor: str(r.vehicleColor, 20),
      feeSnapshot: numOrNull(r.feeSnapshot),
      durationMinutesSnapshot: numOrNull(r.durationMinutesSnapshot),
      feeRuleSnapshot: r.feeRuleSnapshot && typeof r.feeRuleSnapshot === 'object' && !Array.isArray(r.feeRuleSnapshot)
        ? { freeMinutes: numOrNull(r.feeRuleSnapshot.freeMinutes),
            hourlyFee: numOrNull(r.feeRuleSnapshot.hourlyFee),
            capFee: numOrNull(r.feeRuleSnapshot.capFee),
            favoriteId: str(r.feeRuleSnapshot.favoriteId, 60),
            favoriteName: str(r.feeRuleSnapshot.favoriteName, 60) }
        : null
    });
  });
  const dedupe = (list, mapFn) => {
    const seen = {}; const out = [];
    (list || []).forEach((v) => {
      const m = v && typeof v === 'object' && !Array.isArray(v) && v.id ? mapFn(v) : null;
      if (!m || seen[m.id]) { dropped += 1; return; }
      seen[m.id] = true; out.push(m);
    });
    return out;
  };
  const vehicles = dedupe(obj.vehicles, (v) => ({
    id: String(v.id), name: str(v.name, 40), plateTail: str(v.plateTail, 12), color: str(v.color, 20)
  }));
  const favorites = dedupe(obj.favorites, (f) => {
    const lat = Number(f.latitude); const lng = Number(f.longitude);
    const hasLoc = f.latitude != null && f.longitude != null && isFinite(lat) && isFinite(lng) &&
      Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    const rule = f.feeRule && typeof f.feeRule === 'object' && !Array.isArray(f.feeRule) ? f.feeRule : {};
    return {
      id: String(f.id), name: str(f.name, 60), floor: str(f.floor, 20), area: str(f.area, 20),
      note: str(f.note, 200), latitude: hasLoc ? lat : null, longitude: hasLoc ? lng : null,
      address: str(f.address, 120),
      feeRule: { freeMinutes: numOrNull(rule.freeMinutes), hourlyFee: numOrNull(rule.hourlyFee), capFee: numOrNull(rule.capFee) }
    };
  });
  const fsIn = obj.feeSettings && typeof obj.feeSettings === 'object' && !Array.isArray(obj.feeSettings) ? obj.feeSettings : {};
  const feeSettings = {};
  ['freeMinutes', 'hourlyFee', 'capFee'].forEach((k) => {
    const n = numOrNull(fsIn[k]);
    if (n !== null) feeSettings[k] = k === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
  });
  return { ok: true, dropped, exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
    data: { records, vehicles, favorites, feeSettings } };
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
