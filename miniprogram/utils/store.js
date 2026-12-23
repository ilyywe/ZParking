/**
 * 本地数据存储：全部数据只保存在用户手机本地（wx.setStorageSync），
 * 不联网、不上传、不依赖任何后端。
 */
const RECORDS_KEY = 'parking_records_v1';
const UNLOCK_UNTIL_KEY = 'parking_unlock_until_v1';
const FEE_SETTINGS_KEY = 'parking_fee_settings_v1';
const VEHICLES_KEY = 'parking_vehicles_v1';
const FAVORITES_KEY = 'parking_favorite_places_v1';

function uid() {
  return 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

function sanitizeRecord(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (!r.id || !isFinite(Number(r.createdAt)) || Number(r.createdAt) <= 0) return null;
  const out = Object.assign({}, r);
  out.id = String(r.id);
  out.createdAt = Number(r.createdAt);
  out.status = r.status === 'ended' ? 'ended' : 'active';
  out.endedAt = out.status === 'ended' && isFinite(Number(r.endedAt)) && Number(r.endedAt) >= out.createdAt
    ? Number(r.endedAt) : (out.status === 'ended' ? out.createdAt : null);
  const lat = Number(r.latitude); const lng = Number(r.longitude);
  const hasLoc = r.latitude != null && r.longitude != null && isFinite(lat) && isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  out.latitude = hasLoc ? lat : null;
  out.longitude = hasLoc ? lng : null;
  ['parkingName','locationName','address','floor','area','spot','note','vehicleId','vehicleName','vehiclePlateTail','vehicleColor']
    .forEach((k) => { out[k] = typeof r[k] === 'string' ? r[k] : ''; });
  out.photos = Array.isArray(r.photos) ? r.photos.filter((p) => typeof p === 'string' && p) : [];
  ['feeSnapshot','durationMinutesSnapshot'].forEach((k) => {
    const v = r[k];
    out[k] = v != null && v !== '' && isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
  });
  out.accuracy = r.accuracy != null && isFinite(Number(r.accuracy)) && Number(r.accuracy) >= 0 ? Number(r.accuracy) : null;
  return out;
}

function loadRecords() {
  try {
    const list = wx.getStorageSync(RECORDS_KEY);
    if (!Array.isArray(list)) return [];
    const seen = {};
    return list.map(sanitizeRecord).filter((r) => {
      if (!r || seen[r.id]) return false;
      seen[r.id] = true;
      return true;
    });
  } catch (e) {
    return [];
  }
}

function saveRecords(list) {
  wx.setStorageSync(RECORDS_KEY, list);
}

function getActiveRecords() {
  return loadRecords()
    .filter((r) => r.status === 'active')
    .sort((a, b) => b.createdAt - a.createdAt);
}

function getHistoryRecords() {
  return loadRecords()
    .filter((r) => r.status === 'ended')
    .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
}

function upsertRecord(record) {
  const list = loadRecords();
  const idx = list.findIndex((r) => r.id === record.id);
  if (idx >= 0) {
    list[idx] = record;
  } else {
    list.unshift(record);
  }
  saveRecords(list);
  return record;
}

/**
 * 结束停车：统一写入结束时间、最终时长和最终预估费用快照。
 * 首页与一键找车页共用此入口，保证两条路径结果一致；重复结束不覆盖首次快照。
 */
function endRecord(id, endedAt) {
  const list = loadRecords();
  const idx = list.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  const record = list[idx];
  if (record.status === 'ended') return record;
  const endTs = endedAt || Date.now();
  record.status = 'ended';
  record.endedAt = endTs;
  record.durationMinutesSnapshot = Math.max(0, Math.floor((endTs - record.createdAt) / 60000));
  record.feeSnapshot = calcFee(record.createdAt, endTs, resolveFeeSettings(record, getFeeSettings())).fee;
  list[idx] = record;
  saveRecords(list);
  return record;
}

function deleteRecord(id) {
  saveRecords(loadRecords().filter((r) => r.id !== id));
}

function getUnlockUntil() {
  try {
    return Number(wx.getStorageSync(UNLOCK_UNTIL_KEY)) || 0;
  } catch (e) {
    return 0;
  }
}

function setUnlockUntil(ts) {
  wx.setStorageSync(UNLOCK_UNTIL_KEY, ts);
}

const config = require('../config/index');
const { calcFee } = require('./time');

function isPremium() {
  // 当前全功能开放：免看视频直接使用高级功能
  if (config.FIRST_RELEASE_ALL_FREE) return true;
  // 以后切回广告解锁时，广告位未配置则不启用高级功能
  if (!config.SHOW_PREMIUM_FEATURES) return false;
  return getUnlockUntil() > Date.now();
}

const DEFAULT_FEE_SETTINGS = {
  freeMinutes: 30, // 免费时长（分钟）
  hourlyFee: 5, // 每小时费用（元）
  capFee: 0 // 封顶价（元），不填/0 表示不封顶
};

function getFeeSettings() {
  try {
    const saved = wx.getStorageSync(FEE_SETTINGS_KEY);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const out = Object.assign({}, DEFAULT_FEE_SETTINGS);
      ['freeMinutes','hourlyFee','capFee'].forEach((k) => {
        const n = Number(saved[k]);
        if (saved[k] != null && saved[k] !== '' && isFinite(n) && n >= 0) {
          out[k] = k === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
        }
      });
      return out;
    }
  } catch (e) {
    // ignore
  }
  return Object.assign({}, DEFAULT_FEE_SETTINGS);
}

/** 只返回用户实际保存过的费率项；未保存项不回填默认值，输入框保持空白占位。 */
function getSavedFeeSettings() {
  const out = {};
  try {
    const saved = wx.getStorageSync(FEE_SETTINGS_KEY);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      ['freeMinutes','hourlyFee','capFee'].forEach((k) => {
        const n = Number(saved[k]);
        if (saved[k] != null && saved[k] !== '' && isFinite(n) && n >= 0) {
          out[k] = k === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
        }
      });
    }
  } catch (e) {}
  return out;
}

function saveFeeSettings(settings) {
  const out = {};
  ['freeMinutes','hourlyFee','capFee'].forEach((k) => {
    const v = settings ? settings[k] : null;
    if (v === null || v === undefined || v === '') return;
    const n = Number(v);
    if (!isFinite(n) || n < 0) return;
    out[k] = k === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
  });
  wx.setStorageSync(FEE_SETTINGS_KEY, out);
}

/**
 * 常用停车场专属费率：favorite.feeRule = {freeMinutes, hourlyFee, capFee}，
 * 任一字段留空（null）表示该项回退设置页全局规则。旧数据无 feeRule 时全部回退全局。
 */
const FEE_FIELDS = ['freeMinutes', 'hourlyFee', 'capFee'];

function normalizeFeeRule(rule) {
  const out = { freeMinutes: null, hourlyFee: null, capFee: null };
  if (!rule || typeof rule !== 'object') return out;
  FEE_FIELDS.forEach((field) => {
    const v = rule[field];
    if (v === null || v === undefined || v === '') return;
    const n = Number(v);
    if (!isFinite(n) || n < 0) return;
    out[field] = field === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
  });
  return out;
}

function hasFeeRule(rule) {
  const r = normalizeFeeRule(rule);
  return FEE_FIELDS.some((field) => r[field] !== null);
}

/** 有效费率：记录的 feeRuleSnapshot 优先，缺项回退全局规则，再缺回退默认值。 */
function resolveFeeSettings(recordOrRule, globalSettings) {
  const global = Object.assign({}, DEFAULT_FEE_SETTINGS, globalSettings || {});
  let rule = null;
  if (recordOrRule && typeof recordOrRule === 'object') {
    rule = recordOrRule.feeRuleSnapshot || recordOrRule.feeRule || recordOrRule;
  }
  const own = normalizeFeeRule(rule);
  const out = {};
  FEE_FIELDS.forEach((field) => {
    out[field] = own[field] !== null ? own[field] : Math.max(0, Number(global[field]) || 0);
  });
  return out;
}

/**
 * 记录保存时把常用停车场费率解析为完整快照锁定在记录上，
 * 之后改常用停车场/全局规则都不影响这条记录。无专属费率返回 null（走全局规则）。
 */
function bindFeeRuleSnapshot(favorite, globalSettings) {
  if (!favorite || !hasFeeRule(favorite.feeRule)) return null;
  // 只锁定专属字段，留空项始终动态回退全局规则（与界面承诺一致）
  return Object.assign(normalizeFeeRule(favorite.feeRule), {
    favoriteId: favorite.id || '',
    favoriteName: favorite.name || ''
  });
}

/** 按名称精确匹配常用停车场（手动填写同名也绑定），names 可传字符串或数组。 */
function findFavoriteByName(favorites, names) {
  const list = (Array.isArray(names) ? names : [names])
    .map((n) => String(n || '').trim()).filter(Boolean);
  if (!list.length) return null;
  return (favorites || []).find((f) => list.indexOf(String(f.name || '').trim()) >= 0) || null;
}

function loadList(key) {
  try {
    const list = wx.getStorageSync(key);
    if (!Array.isArray(list)) return [];
    const seen = {};
    return list.filter((v) => v && typeof v === 'object' && !Array.isArray(v) && v.id)
      .map((v) => Object.assign({}, v, { id: String(v.id),
        name: typeof v.name === 'string' ? v.name : '' }))
      .filter((v) => { if (seen[v.id]) return false; seen[v.id] = true; return true; });
  } catch (e) { return []; }
}

function getVehicles() { return loadList(VEHICLES_KEY); }
function saveVehicles(list) { wx.setStorageSync(VEHICLES_KEY, list || []); }
function upsertVehicle(vehicle) {
  const list = getVehicles();
  const idx = list.findIndex((v) => v.id === vehicle.id);
  if (idx >= 0) list[idx] = vehicle; else list.unshift(vehicle);
  saveVehicles(list);
  return vehicle;
}
function deleteVehicle(id) { saveVehicles(getVehicles().filter((v) => v.id !== id)); }

function getFavorites() { return loadList(FAVORITES_KEY); }
function saveFavorites(list) { wx.setStorageSync(FAVORITES_KEY, list || []); }
function upsertFavorite(place) {
  const list = getFavorites();
  const idx = list.findIndex((v) => v.id === place.id);
  if (idx >= 0) list[idx] = place; else list.unshift(place);
  saveFavorites(list);
  return place;
}
function deleteFavorite(id) { saveFavorites(getFavorites().filter((v) => v.id !== id)); }

function getRecordById(id) {
  return loadRecords().find((r) => r.id === id) || null;
}

function clearAllData() {
  const records = loadRecords();
  wx.removeStorageSync(RECORDS_KEY);
  wx.removeStorageSync(UNLOCK_UNTIL_KEY);
  wx.removeStorageSync(FEE_SETTINGS_KEY);
  wx.removeStorageSync(VEHICLES_KEY);
  wx.removeStorageSync(FAVORITES_KEY);
  return records;
}

module.exports = {
  uid,
  sanitizeRecord,
  loadRecords,
  saveRecords,
  getActiveRecords,
  getHistoryRecords,
  upsertRecord,
  endRecord,
  deleteRecord,
  getUnlockUntil,
  setUnlockUntil,
  isPremium,
  getFeeSettings,
  getSavedFeeSettings,
  saveFeeSettings,
  normalizeFeeRule,
  hasFeeRule,
  resolveFeeSettings,
  bindFeeRuleSnapshot,
  findFavoriteByName,
  clearAllData,
  getRecordById,
  getVehicles,
  saveVehicles,
  upsertVehicle,
  deleteVehicle,
  getFavorites,
  saveFavorites,
  upsertFavorite,
  deleteFavorite,
  DEFAULT_FEE_SETTINGS
};
