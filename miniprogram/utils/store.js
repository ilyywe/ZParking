/**
 * 本地数据存储：全部数据只保存在用户手机本地（wx.setStorageSync），
 * 不联网、不上传、不依赖任何后端。
 *
 * 存储安全口径：
 * - 读取区分「无数据」（key 不存在，getStorageSync 返回 ''/null/undefined）
 *   与「读取失败/数据损坏」（抛错，或类型不对、整表无法解析）；
 * - 读取失败后该 key 被封锁：任何普通写入都抛错并提示，绝不拿空列表
 *   覆盖旧数据。部分条目无法解析（dropped>0）同样封锁普通覆盖写入、
 *   孤儿文件清理与备份导出（导出会缺条目），只允许显式导入覆盖或清除；
 *   恢复只能走显式操作：clearAllData() 清除，或写入时传
 *   {force:true}（如用户确认导入备份覆盖时）；
 * - 写入捕获异常并归一化为带 code/userMessage 的错误，超限单独分类，
 *   同时 toast 提示用户（页面 catch 后自己的 toast 会覆盖它）；
 * - 坐标统一走 geo.normalizeLocation：空/布尔/(0,0) 一律存 null,null；
 * - 费率快照全锁定：feeRuleSnapshot 是对象即已锁定，缺项保持未设置；
 *   结束时未估算落 feeNotEstimated=true，历史永不追溯补算。
 */
const config = require('../config/index');
const { calcFee, nullableNumber, parseTimestamp, MAX_FEE_FIELD } = require('./time');
const { normalizeLocation } = require('./geo');

const RECORDS_KEY = 'parking_records_v1';
const UNLOCK_UNTIL_KEY = 'parking_unlock_until_v1';
const FEE_SETTINGS_KEY = 'parking_fee_settings_v1';
const VEHICLES_KEY = 'parking_vehicles_v1';
const FAVORITES_KEY = 'parking_favorite_places_v1';
const PLACES_KEY = 'parking_common_places_v1'; // 常用地点（家/公司等，快捷导航）
const EGGS_KEY = 'parking_eggs_v1'; // 彩蛋庆祝/徽章状态，清除全部数据时一并清除
const LAST_BACKUP_KEY = 'zparking_last_backup_at'; // 上次导出备份时间，清除全部数据时一并清除
const DATA_EPOCH_KEY = 'zparking_data_epoch_v1'; // 清除/导入后递增，跨 tab 页面据此失效旧表单
const MAX_IDLE_FREE_MINUTES = 10080;
const MIN_IDLE_FEE_RATE = 0.0001;
const STORAGE_KEYS = {
  records: RECORDS_KEY,
  unlockUntil: UNLOCK_UNTIL_KEY,
  feeSettings: FEE_SETTINGS_KEY,
  vehicles: VEHICLES_KEY,
  favorites: FAVORITES_KEY,
  places: PLACES_KEY
};

const MAX_FEE_SNAPSHOT = 1000000; // 单条费用快照上限（元）
const MAX_DURATION_MINUTES = 10 * 366 * 1440; // 单条时长快照上限（约 10 年）
const MIN_TIMESTAMP = 946684800000; // 2000-01-01
const MAX_TIMESTAMP = 4102444800000; // 2100-01-01
const STORAGE_SINGLE_KEY_LIMIT = 1048576; // 微信单 key 上限 1MB
const MAX_PHOTOS_PER_RECORD = 20;

const ERR_READ_FAILED = 'STORAGE_READ_FAILED';
const ERR_CORRUPT = 'STORAGE_DATA_CORRUPT';
const ERR_WRITE_FAILED = 'STORAGE_WRITE_FAILED';
const ERR_QUOTA = 'STORAGE_QUOTA_EXCEEDED';
const ERR_VALIDATION = 'VALIDATION_FAILED';

function uid() {
  return 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function makeError(code, message, userMessage, key, cause) {
  const err = new Error(message);
  err.code = code;
  err.userMessage = userMessage || message;
  if (key) err.storageKey = key;
  if (cause !== undefined) err.cause = cause;
  return err;
}

function validationError(message) {
  return makeError(ERR_VALIDATION, message, message);
}

/** 写入/封锁异常的用户提示；无 wx.showToast（如 node 测试）时静默。 */
function notifyStorageError(err) {
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.showToast === 'function') {
      wx.showToast({ title: (err && err.userMessage) || '保存失败，请重试', icon: 'none', duration: 2500 });
    }
  } catch (e) { /* 提示失败不掩盖原始错误 */ }
}

// ---- 底层读写：区分无数据/读取失败，失败封锁禁止覆盖 ----
const blockedKeys = {}; // key -> {code, message, at}

function markBlocked(key, err) {
  blockedKeys[key] = { code: err.code, message: err.message, at: Date.now() };
}
function clearBlocked(key) { delete blockedKeys[key]; }

function isStorageBlocked(key) {
  if (key) return !!blockedKeys[key] || !!blockedKeys[STORAGE_KEYS[key]];
  return Object.keys(blockedKeys).length > 0;
}

function getStorageStatus() {
  const errors = {};
  Object.keys(blockedKeys).forEach((k) => { errors[k] = Object.assign({}, blockedKeys[k]); });
  return { blockedKeys: Object.keys(blockedKeys), errors };
}

/**
 * 原始读取：{ok, exists, value, error}
 * exists=false 表示无数据（可正常写入）；ok=false 表示读取失败（已封锁）。
 */
function readRaw(key) {
  let value;
  try {
    if (typeof wx === 'undefined' || !wx || typeof wx.getStorageSync !== 'function') {
      throw new Error('wx.getStorageSync unavailable');
    }
    value = wx.getStorageSync(key);
  } catch (e) {
    const err = makeError(ERR_READ_FAILED,
      '读取本地数据失败（' + key + '）：' + ((e && (e.errMsg || e.message)) || e),
      '本地数据读取失败，未覆盖原数据', key, e);
    markBlocked(key, err);
    return { ok: false, exists: false, value: undefined, error: err };
  }
  if (value === '' || value === null || value === undefined) {
    clearBlocked(key);
    return { ok: true, exists: false, value: undefined, error: null };
  }
  return { ok: true, exists: true, value, error: null };
}

function corruptResult(key, detail) {
  const err = makeError(ERR_CORRUPT,
    '本地数据已损坏（' + key + '）：' + detail,
    '本地数据读取失败，未覆盖原数据', key);
  markBlocked(key, err);
  return { ok: false, exists: true, value: undefined, error: err };
}

function isQuotaError(e) {
  const msg = String((e && (e.errMsg || e.message)) || e || '').toLowerCase();
  return msg.indexOf('exceed') >= 0 || msg.indexOf('quota') >= 0 ||
    msg.indexOf('max size') >= 0 || msg.indexOf('storage limit') >= 0 ||
    msg.indexOf('上限') >= 0 || msg.indexOf('超限') >= 0 || msg.indexOf('空间不足') >= 0;
}

function utf8ByteLength(s) {
  try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length; }
}

/**
 * 原始写入：封锁中（且非 force）/超单 key 上限/写入抛错都归一化抛错并提示，
 * 不会静默失败。options: {force, silent}
 */
function writeRaw(key, value, options) {
  const opts = options || {};
  if (blockedKeys[key] && !opts.force) {
    const err = makeError(blockedKeys[key].code,
      '本地数据读取失败，已禁止覆盖（' + key + '）',
      '本地数据读取失败，未覆盖原数据', key);
    if (!opts.silent) notifyStorageError(err);
    throw err;
  }
  let json = null;
  try { json = JSON.stringify(value); } catch (e) { json = null; }
  if (json == null) {
    const err = makeError(ERR_WRITE_FAILED, '数据无法序列化（' + key + '）', '保存失败，请重试', key);
    if (!opts.silent) notifyStorageError(err);
    throw err;
  }
  if (utf8ByteLength(json) > STORAGE_SINGLE_KEY_LIMIT) {
    const err = makeError(ERR_QUOTA,
      '数据超过单 key 上限 1MB（' + key + '）', '本地空间不足，请先导出备份再删除旧历史', key);
    if (!opts.silent) notifyStorageError(err);
    throw err;
  }
  try {
    wx.setStorageSync(key, value);
  } catch (e) {
    const quota = isQuotaError(e);
    const err = makeError(quota ? ERR_QUOTA : ERR_WRITE_FAILED,
      '写入本地数据失败（' + key + '）：' + ((e && (e.errMsg || e.message)) || e),
      quota ? '本地空间不足，请先导出备份再删除旧历史' : '保存失败，请重试', key, e);
    if (!opts.silent) notifyStorageError(err);
    throw err;
  }
  clearBlocked(key);
  return value;
}

/**
 * 写入前确认旧数据可读：从未读过就直接覆盖时，先读一遍校验类型，
 * 读失败/类型损坏则封锁并抛错，避免盲写覆盖。force 时跳过（显式覆盖）。
 */
function ensureWritable(key, isValidValue, options) {
  const opts = options || {};
  if (opts.force) return;
  if (blockedKeys[key]) {
    const err = makeError(blockedKeys[key].code,
      '本地数据读取失败，已禁止覆盖（' + key + '）',
      '本地数据读取失败，未覆盖原数据', key);
    if (!opts.silent) notifyStorageError(err);
    throw err;
  }
  const raw = readRaw(key);
  if (!raw.ok) {
    if (!opts.silent) notifyStorageError(raw.error);
    throw raw.error;
  }
  if (raw.exists && !isValidValue(raw.value)) {
    const bad = corruptResult(key, '类型不正确');
    if (!opts.silent) notifyStorageError(bad.error);
    throw bad.error;
  }
  if (raw.exists) clearBlocked(key);
}

// ---- 字段归一化（严格数值：空/布尔/数组/对象不转 0/1） ----
function strictTimestamp(v) {
  const n = parseTimestamp(v);
  return n !== null && n >= MIN_TIMESTAMP && n <= MAX_TIMESTAMP ? Math.floor(n) : null;
}
function strField(v, max) {
  return typeof v === 'string' ? v.slice(0, max || 200) : '';
}
function idField(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    return s && s.length <= 100 ? s : null;
  }
  if (typeof v === 'number' && isFinite(v)) return String(v);
  return null;
}
function photoList(v) {
  if (!Array.isArray(v)) return [];
  const seen = {};
  const out = [];
  v.forEach((p) => {
    if (typeof p !== 'string' || !p || p.length > 1000 || seen[p]) return;
    seen[p] = true;
    if (out.length < MAX_PHOTOS_PER_RECORD) out.push(p);
  });
  return out;
}
function moneyField(v) {
  const n = nullableNumber(v, MAX_FEE_SNAPSHOT);
  return n === null ? null : Math.round(n * 100) / 100;
}

// 费率没有默认值：未填写就是未设置，不显示免费倒计时、不估算停车费。
const DEFAULT_FEE_SETTINGS = {
  freeMinutes: null, // 未填 = 无免费时长
  hourlyFee: null, // 未填 = 不估算停车费
  capFee: null // 未填 = 不封顶
};
const FEE_FIELDS = ['freeMinutes', 'hourlyFee', 'capFee'];

/** 费率规则归一化：空/布尔/负数/超上限（100000）一律未设置（null）。 */
function normalizeFeeRule(rule) {
  const out = { freeMinutes: null, hourlyFee: null, capFee: null };
  if (!isPlainObject(rule)) return out;
  FEE_FIELDS.forEach((field) => {
    const n = nullableNumber(rule[field], MAX_FEE_FIELD);
    if (n === null) return;
    out[field] = field === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
  });
  return out;
}

/** 费率快照归一化：非对象返回 null（未锁定）；对象即已锁定，哪怕三项全 null。 */
function normalizeFeeRuleSnapshot(snapshot) {
  if (!isPlainObject(snapshot)) return null;
  return Object.assign(normalizeFeeRule(snapshot), {
    favoriteId: strField(snapshot.favoriteId, 100),
    favoriteName: strField(snapshot.favoriteName, 120)
  });
}

function hasFeeRule(rule) {
  const r = normalizeFeeRule(rule);
  return FEE_FIELDS.some((field) => r[field] !== null);
}

/** 记录费率是否已全锁定（有快照对象，缺项保持未设置）。 */
function isFeeRuleLocked(record) {
  return !!record && isPlainObject(record.feeRuleSnapshot);
}

/** 收费类型：free=免费停车场，paid=收费停车场，''=未选择。旧数据有费率规则视为收费，无规则视为未选择。 */
function effectiveChargeType(obj) {
  if (!isPlainObject(obj)) return '';
  if (obj.parkingChargeType === 'free' || obj.parkingChargeType === 'paid') return obj.parkingChargeType;
  if (hasFeeRule(obj.feeRuleSnapshot) || hasFeeRule(obj.feeRule)) return 'paid';
  return '';
}

/**
 * 有效费率（只认记录自己的锁定快照）：
 * - 记录已有 feeRuleSnapshot 对象 = 全锁定，只用快照，缺项保持 null；
 * - 收费但无快照的旧记录、未选收费、免费：一律不估算（每小时为空）；
 * - 常用停车场/裸规则只用自身字段，留空保持未设置。
 */
function resolveFeeSettings(recordOrRule) {
  if (isPlainObject(recordOrRule) &&
      ('parkingChargeType' in recordOrRule || 'feeRuleSnapshot' in recordOrRule)) {
    if (effectiveChargeType(recordOrRule) !== 'paid' ||
        !isPlainObject(recordOrRule.feeRuleSnapshot)) {
      return { freeMinutes: null, hourlyFee: null, capFee: null };
    }
    return normalizeFeeRule(recordOrRule.feeRuleSnapshot);
  }
  const rule = isPlainObject(recordOrRule)
    ? (recordOrRule.feeRule || recordOrRule) : null;
  return normalizeFeeRule(rule);
}

/** 收费记录保存时锁定规则快照：只用表单/常用停车场规则，缺项保持未设置。 */
function makeFeeRuleSnapshot(rule, favorite) {
  // 兼容旧调用多传的中间参数：直接忽略，只认本条/常用停车场规则
  const fav = arguments.length >= 3 ? arguments[2] : favorite;
  return Object.assign(normalizeFeeRule(rule), {
    favoriteId: fav ? strField(fav.id, 100) : '',
    favoriteName: fav ? strField(fav.name, 120) : ''
  });
}

/**
 * 把常用停车场费率锁定为记录快照。无专属费率返回 null（不估算）。
 * 兼容旧调用多传的参数并忽略，只锁定常用停车场自己的规则。
 */
function bindFeeRuleSnapshot(favorite) {
  if (!favorite || !hasFeeRule(favorite.feeRule)) return null;
  return makeFeeRuleSnapshot(favorite.feeRule, favorite);
}

/** 按名称精确匹配常用停车场（手动填写同名也绑定），names 可传字符串或数组。 */
function findFavoriteByName(favorites, names) {
  const list = (Array.isArray(names) ? names : [names])
    .map((n) => String(n || '').trim()).filter(Boolean);
  if (!list.length) return null;
  return (favorites || []).find((f) => f && list.indexOf(String(f.name || '').trim()) >= 0) || null;
}

// ---- 记录/车辆/常用停车场归一化 ----
// 页面装饰字段不落盘；其余未知字段保留，避免新功能字段被底层吞掉。
const TRANSIENT_FIELDS = ['title', 'spotText', 'noteText', 'createdText', 'endedText', 'durationText',
  'feeText', 'feeEstimated', 'freeText', 'freeState', 'chargeText', 'chargeType', 'vehicleText',
  'chargingText', 'chargingStatusText', 'chargingWarningText', 'chargingFeeText', 'chargingDurationText',
  'luckySpot', 'heartText', 'crossYearText', 'accuracyText', 'photoItems', 'distanceText', 'directionText',
  'locationAccuracyText', 'locationUpdatedText', 'nearTip', 'hasLocation', 'markers', 'feeRuleText',
  'photoCount', 'easySpotText', 'closingText', 'closingWarningText', 'locationText', 'hasBoundLocation',
  'payQrText', 'kindText', 'navText', 'idleFeeText', 'storageWarning'];

function closingTimeField(v) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || '').trim());
  return m ? m[1] + ':' + m[2] : '';
}

function sanitizeIdleFee(o, out) {
  const rate = nullableNumber(o.idleFeeRate, 100000);
  const free = nullableNumber(o.idleFeeFreeMinutes, MAX_IDLE_FREE_MINUTES);
  const rounded = rate === null ? null : Math.round(rate * 10000) / 10000;
  out.idleFeeRate = rounded !== null && rounded >= MIN_IDLE_FEE_RATE ? rounded : null;
  out.idleFeeUnit = o.idleFeeUnit === 'hour' ? 'hour' : 'minute';
  out.idleFeeFreeMinutes = free !== null && free > 0 ? Math.min(MAX_IDLE_FREE_MINUTES, Math.floor(free)) : null;
}

function sanitizeRecord(r) {
  if (!isPlainObject(r)) return null;
  const id = idField(r.id);
  const createdAt = strictTimestamp(r.createdAt);
  if (!id || createdAt === null) return null;
  const out = Object.assign({}, r);
  TRANSIENT_FIELDS.forEach((k) => { delete out[k]; });
  out.id = id;
  out.createdAt = createdAt;
  out.status = r.status === 'ended' ? 'ended' : 'active';
  const endedAt = strictTimestamp(r.endedAt);
  out.endedAt = out.status === 'ended'
    ? (endedAt !== null && endedAt >= createdAt ? endedAt : createdAt)
    : null;
  const loc = normalizeLocation(r.latitude, r.longitude);
  out.latitude = loc ? loc.latitude : null;
  out.longitude = loc ? loc.longitude : null;
  out.parkingName = strField(r.parkingName, 120);
  out.locationName = strField(r.locationName, 120);
  out.address = strField(r.address, 300);
  out.floor = strField(r.floor, 40);
  out.area = strField(r.area, 40);
  out.spot = typeof r.spot === 'number' && isFinite(r.spot) ? String(r.spot).slice(0, 40) : strField(r.spot, 40);
  out.note = strField(r.note, 1000);
  out.vehicleId = strField(r.vehicleId, 100);
  out.vehicleName = strField(r.vehicleName, 80);
  out.vehiclePlateTail = strField(r.vehiclePlateTail, 20);
  out.vehicleColor = strField(r.vehicleColor, 40);
  out.photos = photoList(r.photos);
  out.annotatedPhotos = photoList(r.annotatedPhotos)
    .filter((p) => out.photos.indexOf(p) >= 0);
  // 进行中记录不带费用/时长快照，结束时统一落；避免旧快照冒充实时估算
  out.feeSnapshot = out.status === 'ended' ? moneyField(r.feeSnapshot) : null;
  const duration = nullableNumber(r.durationMinutesSnapshot, MAX_DURATION_MINUTES);
  // 时长快照与起止时间核对：差 >1 分钟视为篡改/不一致，按起止重算
  const computedDuration = out.status === 'ended'
    ? Math.min(MAX_DURATION_MINUTES, Math.max(0, Math.floor((out.endedAt - createdAt) / 60000))) : null;
  out.durationMinutesSnapshot = out.status === 'ended'
    ? (duration !== null && Math.abs(Math.floor(duration) - computedDuration) <= 1
      ? Math.floor(duration) : computedDuration)
    : null;
  out.accuracy = nullableNumber(r.accuracy, 100000);
  out.parkingChargeType = r.parkingChargeType === 'free' || r.parkingChargeType === 'paid'
    ? r.parkingChargeType : '';
  out.closingTime = closingTimeField(r.closingTime);
  sanitizeIdleFee(r, out);
  out.feeRuleSnapshot = normalizeFeeRuleSnapshot(r.feeRuleSnapshot);
  // 动力类型：明确燃油清全部充电字段；旧数据无动力字段但有充电状态时推断新能源不误删
  const rawChargingStatus = ['waiting','charging','full'].indexOf(r.chargingStatus) >= 0 ? r.chargingStatus : '';
  out.vehiclePowerType = r.vehiclePowerType === 'ev' ? 'ev'
    : r.vehiclePowerType === 'fuel' ? 'fuel'
    : rawChargingStatus ? 'ev' : 'fuel';
  const isEv = out.vehiclePowerType === 'ev';
  out.chargingStatus = isEv ? rawChargingStatus : '';
  out.chargingSpeed = out.chargingStatus && (r.chargingSpeed === 'fast' || r.chargingSpeed === 'slow') ? r.chargingSpeed : '';
  out.chargingFee = out.chargingStatus ? moneyField(r.chargingFee) : null;
  out.chargingPileNote = out.chargingStatus ? strField(r.chargingPileNote, 120).trim() : '';
  out.chargingStartedAt = out.chargingStatus ? strictTimestamp(r.chargingStartedAt) : null;
  out.chargingFullAt = out.chargingStatus === 'full' ? strictTimestamp(r.chargingFullAt) : null;
  out.chargingEndedAt = out.chargingStatus && out.status === 'ended'
    ? (strictTimestamp(r.chargingEndedAt) || out.endedAt) : null;
  if (!isEv) {
    // 燃油车不带充电占位费规则，避免切回新能源/统计时冒出旧估算
    out.idleFeeRate = null; out.idleFeeUnit = 'minute'; out.idleFeeFreeMinutes = null;
  }
  // 充电时刻钳制：不早于停车开始、不晚于停车结束与当前时刻（取早者），
  // 充满不早于充电开始，充电结束不早于充电开始（旧/篡改/时钟回拨数据）
  const chargeCap = Math.min(Date.now(), out.status === 'ended' ? out.endedAt : Infinity);
  const clampCharge = (ts) => ts === null ? null : Math.min(Math.max(ts, Math.min(createdAt, chargeCap)), chargeCap);
  out.chargingStartedAt = clampCharge(out.chargingStartedAt);
  out.chargingFullAt = clampCharge(out.chargingFullAt);
  if (out.chargingFullAt !== null && out.chargingStartedAt !== null && out.chargingFullAt < out.chargingStartedAt) out.chargingFullAt = out.chargingStartedAt;
  out.chargingEndedAt = clampCharge(out.chargingEndedAt);
  if (out.chargingEndedAt !== null && out.chargingStartedAt !== null && out.chargingEndedAt < out.chargingStartedAt) out.chargingEndedAt = out.chargingStartedAt;
  if (out.chargingEndedAt !== null && out.chargingFullAt !== null && out.chargingEndedAt < out.chargingFullAt) out.chargingEndedAt = out.chargingFullAt;
  // 结束未估算标记：已结束且无费用快照 = 当时未估算，历史/统计永不追溯补算。
  // 旧数据无此标记也按此归一化，避免之后被追溯补算。
  if (out.parkingChargeType === 'free' && out.status === 'ended') out.feeSnapshot = 0;
  out.feeNotEstimated = out.status === 'ended' ? out.feeSnapshot === null : false;
  out.feeLockedAt = out.status === 'ended' ? strictTimestamp(r.feeLockedAt) : null;
  return out;
}

function sanitizeVehicle(v) {
  if (!isPlainObject(v)) return null;
  const id = idField(v.id);
  if (!id) return null;
  const out = Object.assign({}, v);
  TRANSIENT_FIELDS.forEach((k) => { delete out[k]; });
  out.id = id;
  out.name = strField(v.name, 80).trim();
  out.plateTail = strField(v.plateTail, 20);
  out.color = strField(v.color, 40);
  out.powerType = v.powerType === 'ev' ? 'ev' : 'fuel'; // 旧车辆默认燃油，可编辑改新能源
  return out;
}

function sanitizeFavorite(f) {
  if (!isPlainObject(f)) return null;
  const id = idField(f.id);
  if (!id) return null;
  const out = Object.assign({}, f);
  TRANSIENT_FIELDS.forEach((k) => { delete out[k]; });
  out.id = id;
  out.name = strField(f.name, 120).trim();
  out.floor = strField(f.floor, 40);
  out.area = strField(f.area, 40);
  out.note = strField(f.note, 1000);
  out.easyFloor = strField(f.easyFloor, 40).trim();
  out.easyArea = strField(f.easyArea, 40).trim();
  out.easyNote = strField(f.easyNote, 200).trim();
  out.closingTime = closingTimeField(f.closingTime);
  sanitizeIdleFee(f, out);
  out.address = strField(f.address, 300);
  const loc = normalizeLocation(f.latitude, f.longitude);
  out.latitude = loc ? loc.latitude : null;
  out.longitude = loc ? loc.longitude : null;
  out.parkingChargeType = f.parkingChargeType === 'free' || f.parkingChargeType === 'paid'
    ? f.parkingChargeType : '';
  out.feeRule = normalizeFeeRule(f.feeRule);
  // 离场缴费码图片（本地持久路径，只存本机，备份不带）
  out.payQrPhoto = typeof f.payQrPhoto === 'string' && f.payQrPhoto.length <= 1000 ? f.payQrPhoto : '';
  return out;
}

const PLACE_KINDS = ['home', 'company', 'school', 'other'];
function sanitizePlace(p) {
  if (!isPlainObject(p)) return null;
  const id = idField(p.id);
  if (!id) return null;
  const out = Object.assign({}, p);
  TRANSIENT_FIELDS.forEach((k) => { delete out[k]; });
  out.id = id;
  out.name = strField(p.name, 80).trim();
  out.kind = PLACE_KINDS.indexOf(p.kind) >= 0 ? p.kind : 'other';
  out.address = strField(p.address, 300);
  const loc = normalizeLocation(p.latitude, p.longitude);
  out.latitude = loc ? loc.latitude : null;
  out.longitude = loc ? loc.longitude : null;
  return out;
}

/** 列表归一化+按 id 去重，返回 {list, dropped}。 */
function sanitizeList(rawList, sanitizer) {
  const seen = {};
  const list = [];
  let dropped = 0;
  rawList.forEach((item) => {
    const clean = sanitizer(item);
    if (!clean || seen[clean.id]) { dropped += 1; return; }
    seen[clean.id] = true;
    list.push(clean);
  });
  return { list, dropped };
}

// ---- 列表读写（records / vehicles / favorites 共用口径） ----
function loadListResult(key, sanitizer) {
  const raw = readRaw(key);
  if (!raw.ok) return { ok: false, exists: false, list: [], dropped: 0, blocked: true, partial: false, error: raw.error };
  if (!raw.exists) return { ok: true, exists: false, list: [], dropped: 0, blocked: false, partial: false, error: null };
  if (!Array.isArray(raw.value)) {
    const bad = corruptResult(key, '应为数组');
    return { ok: false, exists: true, list: [], dropped: 0, blocked: true, partial: false, error: bad.error };
  }
  const { list, dropped } = sanitizeList(raw.value, sanitizer);
  if (raw.value.length > 0 && list.length === 0) {
    // 整表一条都解析不了：按损坏处理并封锁，避免下一次保存把旧数据清掉
    const bad = corruptResult(key, '全部条目无法解析');
    return { ok: false, exists: true, list: [], dropped, blocked: true, partial: false, error: bad.error };
  }
  if (dropped > 0) {
    // 部分损坏：可读条目照常展示，但封锁普通覆盖写入——否则一次普通保存
    // 就把无法解析的条目永久抹掉；孤儿清理/导出同样必须拦截（见 health）。
    // 只允许显式导入覆盖（force）或清除全部数据恢复。
    const err = makeError(ERR_CORRUPT,
      '本地数据部分损坏（' + key + '）：' + dropped + ' 条无法解析',
      '本地数据部分损坏，未覆盖原数据', key);
    markBlocked(key, err);
    return { ok: true, exists: true, list, dropped, blocked: true, partial: true, error: err };
  }
  clearBlocked(key);
  return { ok: true, exists: true, list, dropped, blocked: false, partial: false, error: null };
}

/**
 * 落盘瘦身：去掉 null/空字符串/false/空数组字段。
 * 微信本地存储单 key 上限 1MB、总量 10MB；记录是唯一会长期增长的 key，
 * 归一化后一条记录有 38 个字段、多数是空值，原样落盘约 800 字节/条，
 * 约 1300 条就顶到单 key 上限。空字段不落盘后约减半，容量翻倍；
 * 读取时 sanitizer 会把所有已知字段的默认值补齐，往返无损
 * （feeRuleSnapshot 等对象字段原样保留，费率锁语义不受影响）。
 */
function compactForStorage(item) {
  const out = {};
  Object.keys(item).forEach((k) => {
    const v = item[k];
    if (v === null || v === undefined || v === '' || v === false) return;
    if (Array.isArray(v) && v.length === 0) return;
    out[k] = v;
  });
  return out;
}

function saveList(key, list, sanitizer, options) {
  if (!Array.isArray(list)) throw validationError('保存失败：数据格式不正确');
  if (!options || !options.force) {
    // 先查现有数据是否部分损坏（dropped>0）：普通写入禁止覆盖，
    // 只有显式导入（force）/清除能恢复；不能靠 ensureWritable 的数组校验放行
    const existing = loadListResult(key, sanitizer);
    if (!existing.ok || existing.dropped > 0) {
      const err = existing.error || makeError(ERR_CORRUPT,
        '本地数据部分损坏（' + key + '）', '本地数据部分损坏，未覆盖原数据', key);
      if (!options || !options.silent) notifyStorageError(err);
      throw err;
    }
  }
  ensureWritable(key, Array.isArray, options);
  const clean = sanitizeList(list, sanitizer).list;
  writeRaw(key, clean.map(compactForStorage), options);
  return clean;
}

function loadRecordsResult() {
  const r = loadListResult(RECORDS_KEY, sanitizeRecord);
  return { ok: r.ok, exists: r.exists, records: r.list, dropped: r.dropped, blocked: !!r.blocked, partial: !!r.partial, error: r.error };
}

/** 读取失败返回 [] 供页面展示，但该 key 已封锁，后续写入会抛错不覆盖。 */
function loadRecords() { return loadRecordsResult().records; }

/** 普通写操作前拦截：读取失败或部分损坏（dropped>0）都抛错不覆盖（force 除外）。 */
function assertListWritable(loaded, options) {
  if (options && options.force) return;
  if (!loaded.ok || loaded.dropped > 0) {
    const err = loaded.error || makeError(ERR_CORRUPT,
      '本地数据部分损坏', '本地数据部分损坏，未覆盖原数据');
    if (!options || !options.silent) notifyStorageError(err);
    throw err;
  }
}

function saveRecords(list, options) {
  return saveList(RECORDS_KEY, list, sanitizeRecord, options);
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

function getRecordById(id) {
  return loadRecords().find((r) => r.id === id) || null;
}

/**
 * 费率锁保护（编辑保存时）：
 * - 已结束记录：状态/结束时间/时长/费用快照/未估算标记/费率快照/收费类型
 *   全部以已存版本为准，编辑（如只改备注）绝不重锁、不追溯；
 * - 进行中记录：收费类型与绑定停车场未变、且新快照只是把旧快照的空项
 *   用当前常用规则补上（典型的只改备注时页面重算）时，保留旧快照；
 *   用户明确改了已有费率值/收费类型/绑定对象，或传 allowFeeRuleChange，
 *   才接受新快照；传 preserveFeeLock 则无条件保留旧锁。
 */
function applyFeeLock(existing, incoming, options) {
  const opts = options || {};
  if (!existing) return incoming;
  incoming.createdAt = existing.createdAt;
  if (existing.status === 'ended') {
    incoming.status = 'ended';
    incoming.endedAt = existing.endedAt;
    incoming.durationMinutesSnapshot = existing.durationMinutesSnapshot;
    incoming.feeSnapshot = existing.feeSnapshot;
    incoming.feeNotEstimated = existing.feeNotEstimated;
    incoming.feeLockedAt = existing.feeLockedAt;
    incoming.feeRuleSnapshot = existing.feeRuleSnapshot;
    incoming.parkingChargeType = existing.parkingChargeType;
    return incoming;
  }
  if (incoming.status === 'ended') return incoming; // 交给 endRecord 统一落快照
  const oldSnap = existing.feeRuleSnapshot;
  if (opts.preserveFeeLock) {
    incoming.feeRuleSnapshot = isPlainObject(oldSnap) ? oldSnap : null;
    incoming.parkingChargeType = existing.parkingChargeType;
    return incoming;
  }
  if (!isPlainObject(oldSnap) || opts.allowFeeRuleChange) return incoming;
  const newSnap = incoming.feeRuleSnapshot;
  const sameType = effectiveChargeType(existing) === effectiveChargeType(incoming);
  if (!isPlainObject(newSnap)) {
    if (sameType) incoming.feeRuleSnapshot = oldSnap;
    return incoming;
  }
  const sameFavorite = (oldSnap.favoriteId || '') === (newSnap.favoriteId || '');
  // 绑定停车场被删/改名后新快照 favoriteId 变空：只要费率没被用户改动，
  // 仍保留旧锁（含原绑定 id），不因绑定消失而悄悄换一套规则
  const bindingDisappeared = !!(oldSnap.favoriteId && !newSnap.favoriteId);
  const onlyFillsBlanks = FEE_FIELDS.every((f) =>
    oldSnap[f] === null || oldSnap[f] === undefined || oldSnap[f] === newSnap[f]);
  if (sameType && (sameFavorite || bindingDisappeared) && onlyFillsBlanks) {
    incoming.feeRuleSnapshot = oldSnap;
  }
  return incoming;
}

/** 结束落快照（原地修改 record）：时长、费用或未估算标记、锁定时间一次落齐。 */
function finalizeEndedRecord(record, endedAt) {
  const parsedEnd = strictTimestamp(endedAt);
  const endTs = Math.max(record.createdAt, parsedEnd === null ? Date.now() : parsedEnd);
  record.status = 'ended';
  record.endedAt = endTs;
  record.durationMinutesSnapshot = Math.min(
    MAX_DURATION_MINUTES, Math.max(0, Math.floor((endTs - record.createdAt) / 60000)));
  if (effectiveChargeType(record) === 'free') {
    record.feeSnapshot = 0;
    record.feeNotEstimated = false;
  } else {
    const fee = calcFee(record.createdAt, endTs,
      resolveFeeSettings(record)).fee;
    record.feeSnapshot = fee === null ? null
      : Math.min(MAX_FEE_SNAPSHOT, Math.round(fee * 100) / 100);
    record.feeNotEstimated = record.feeSnapshot === null;
  }
  record.feeLockedAt = endTs;
  // 结束停车即结束充电：落充电结束时刻，历史已充时长不再随时间涨
  if (record.chargingStatus) record.chargingEndedAt = endTs;
  return record;
}

/**
 * 新增/更新记录。读取失败抛错不覆盖；记录无效抛错。
 * 进行中记录被直接写成 ended 时保留本次编辑字段，并统一落结束快照
 * （不信任传入的 feeSnapshot）。options: {preserveFeeLock, allowFeeRuleChange, force, silent}
 */
function upsertRecord(record, options) {
  const clean = sanitizeRecord(record);
  if (!clean) throw validationError('保存失败：记录数据不完整');
  const loaded = loadRecordsResult();
  assertListWritable(loaded, options);
  const list = loaded.records;
  const idx = list.findIndex((r) => r.id === clean.id);
  const existing = idx >= 0 ? list[idx] : null;
  if (existing && existing.status === 'active' && clean.status === 'ended') {
    const endedAt = clean.endedAt;
    clean.status = 'active'; // 先按进行中口径套费率锁，再统一结束
    applyFeeLock(existing, clean, options);
    finalizeEndedRecord(clean, endedAt);
  } else {
    applyFeeLock(existing, clean, options);
  }
  if (idx >= 0) list[idx] = clean;
  else list.unshift(clean);
  saveRecords(list, options);
  return clean;
}

/** 只改备注：不触碰费率快照/费用快照/状态，进行中与历史记录都可用。 */
function updateRecordNote(id, note, options) {
  const loaded = loadRecordsResult();
  assertListWritable(loaded, options);
  const idx = loaded.records.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  loaded.records[idx].note = strField(note, 1000);
  saveRecords(loaded.records, options);
  return loaded.records[idx];
}

/**
 * 结束停车：统一写入结束时间、最终时长和最终费用快照。
 * 费用只按已锁定快照算（无快照旧记录不估算）；
 * 未估算（未选收费/每小时未填）落 feeNotEstimated=true，之后永不追溯。
 * 重复结束不覆盖首次快照；读取失败抛错不覆盖。
 */
function endRecord(id, endedAt, options) {
  const loaded = loadRecordsResult();
  assertListWritable(loaded, options);
  const list = loaded.records;
  const idx = list.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  const record = list[idx];
  if (record.status === 'ended') return record;
  finalizeEndedRecord(record, endedAt);
  list[idx] = record;
  saveRecords(list, options);
  return record;
}

/** 撤销结束停车（误操作恢复）：清结束快照与充电结束时刻，回到进行中。 */
function reopenRecord(id, options) {
  const loaded = loadRecordsResult();
  assertListWritable(loaded, options);
  const list = loaded.records;
  const idx = list.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  const record = list[idx];
  if (record.status !== 'ended') return record;
  record.status = 'active';
  record.endedAt = null;
  record.durationMinutesSnapshot = null;
  record.feeSnapshot = null;
  record.feeNotEstimated = false;
  record.feeLockedAt = null;
  record.chargingEndedAt = null;
  list[idx] = record;
  saveRecords(list, options);
  return record;
}

function deleteRecord(id, options) {
  const loaded = loadRecordsResult();
  assertListWritable(loaded, options);
  const next = loaded.records.filter((r) => r.id !== id);
  if (next.length === loaded.records.length) return false;
  saveRecords(next, options);
  return true;
}

// ---- 照片引用（孤儿清理的纯逻辑，实际删文件在 utils/photos） ----
function collectReferencedPhotoPaths(records) {
  const used = {};
  (Array.isArray(records) ? records : []).forEach((r) => {
    if (!r) return;
    photoList(r.photos).forEach((p) => { used[p] = true; });
    photoList(r.annotatedPhotos).forEach((p) => { used[p] = true; });
  });
  return Object.keys(used);
}

/** filePaths 中未被任何记录引用的路径（去重、只留字符串）。 */
function findOrphanPhotoPaths(filePaths, records) {
  const used = {};
  collectReferencedPhotoPaths(records).forEach((p) => { used[p] = true; });
  const seen = {};
  return (Array.isArray(filePaths) ? filePaths : []).filter((p) => {
    if (typeof p !== 'string' || !p || used[p] || seen[p]) return false;
    seen[p] = true;
    return true;
  });
}

// ---- 解锁时间 ----
function getUnlockUntilResult() {
  const raw = readRaw(UNLOCK_UNTIL_KEY);
  if (!raw.ok) return { ok: false, exists: false, unlockUntil: 0, error: raw.error };
  if (!raw.exists) return { ok: true, exists: false, unlockUntil: 0, error: null };
  const ts = strictTimestamp(raw.value);
  if (ts === null) {
    const bad = corruptResult(UNLOCK_UNTIL_KEY, '应为时间戳');
    return { ok: false, exists: true, unlockUntil: 0, error: bad.error };
  }
  clearBlocked(UNLOCK_UNTIL_KEY);
  return { ok: true, exists: true, unlockUntil: ts, error: null };
}

function getUnlockUntil() { return getUnlockUntilResult().unlockUntil; }

function setUnlockUntil(ts, options) {
  const clean = strictTimestamp(ts);
  if (clean === null) throw validationError('保存失败：解锁时间不正确');
  ensureWritable(UNLOCK_UNTIL_KEY, (v) => strictTimestamp(v) !== null, options);
  writeRaw(UNLOCK_UNTIL_KEY, clean, options);
  return clean;
}

function isPremium() {
  // 当前全功能开放：免看视频直接使用高级功能
  if (config.FIRST_RELEASE_ALL_FREE) return true;
  // 以后切回广告解锁时，广告位未配置则不启用高级功能
  if (!config.SHOW_PREMIUM_FEATURES) return false;
  return getUnlockUntil() > Date.now();
}

// ---- 旧版费率存储（已下线，仅保留兼容清理/旧备份忽略） ----
function getFeeSettingsResult() {
  const raw = readRaw(FEE_SETTINGS_KEY);
  if (!raw.ok) return { ok: false, exists: false, settings: {}, error: raw.error };
  if (!raw.exists) return { ok: true, exists: false, settings: {}, error: null };
  if (!isPlainObject(raw.value)) {
    const bad = corruptResult(FEE_SETTINGS_KEY, '应为对象');
    return { ok: false, exists: true, settings: {}, error: bad.error };
  }
  clearBlocked(FEE_SETTINGS_KEY);
  const rule = normalizeFeeRule(raw.value);
  const settings = {};
  FEE_FIELDS.forEach((k) => { if (rule[k] !== null) settings[k] = rule[k]; });
  return { ok: true, exists: true, settings, error: null };
}

/** 只返回用户实际保存过的费率项；未保存项不回填默认值，输入框保持空白占位。读取失败返回 {} 并封锁写入。 */
function getSavedFeeSettings() { return getFeeSettingsResult().settings; }

/** 旧版兼容读取：新版不再使用旧版费率估算。 */
function getFeeSettings() { return getSavedFeeSettings(); }

function saveFeeSettings(settings, options) {
  if (settings !== undefined && settings !== null && !isPlainObject(settings)) {
    throw validationError('保存失败：费率规则格式不正确');
  }
  ensureWritable(FEE_SETTINGS_KEY, isPlainObject, options);
  const rule = normalizeFeeRule(settings);
  const out = {};
  FEE_FIELDS.forEach((k) => { if (rule[k] !== null) out[k] = rule[k]; });
  writeRaw(FEE_SETTINGS_KEY, out, options);
  return out;
}

// ---- 车辆 / 常用停车场 ----
function loadVehiclesResult() {
  const r = loadListResult(VEHICLES_KEY, sanitizeVehicle);
  return { ok: r.ok, exists: r.exists, vehicles: r.list, dropped: r.dropped, blocked: !!r.blocked, partial: !!r.partial, error: r.error };
}
function loadFavoritesResult() {
  const r = loadListResult(FAVORITES_KEY, sanitizeFavorite);
  return { ok: r.ok, exists: r.exists, favorites: r.list, dropped: r.dropped, blocked: !!r.blocked, partial: !!r.partial, error: r.error };
}

function getVehicles() { return loadVehiclesResult().vehicles; }
function getFavorites() { return loadFavoritesResult().favorites; }

function saveVehicles(list, options) {
  return saveList(VEHICLES_KEY, list, sanitizeVehicle, options);
}
function saveFavorites(list, options) {
  return saveList(FAVORITES_KEY, list, sanitizeFavorite, options);
}

function upsertVehicle(vehicle, options) {
  const clean = sanitizeVehicle(vehicle);
  if (!clean) throw validationError('保存失败：车辆数据不完整');
  if (!clean.name) throw validationError('请填写车辆名称');
  const loaded = loadVehiclesResult();
  assertListWritable(loaded, options);
  const dup = loaded.vehicles.find((v) => v.id !== clean.id &&
    v.name.trim().toLowerCase() === clean.name.trim().toLowerCase());
  if (dup) throw validationError('已有同名车辆，请改名区分');
  const idx = loaded.vehicles.findIndex((v) => v.id === clean.id);
  const previous = idx >= 0 ? loaded.vehicles[idx] : null;
  const nextVehicles = loaded.vehicles.slice();
  if (idx >= 0) nextVehicles[idx] = clean;
  else nextVehicles.unshift(clean);
  // 改名/尾号/颜色/动力同步到进行中记录的车辆快照（历史记录保留当时快照）
  let nextRecords = null;
  if (previous && (previous.name !== clean.name || previous.plateTail !== clean.plateTail ||
      previous.color !== clean.color || previous.powerType !== clean.powerType)) {
    const recLoaded = loadRecordsResult();
    assertListWritable(recLoaded, options);
    if (recLoaded.records.some((r) => r.status === 'active' && r.vehicleId === clean.id)) {
      nextRecords = recLoaded.records.map((r) => (r.status === 'active' && r.vehicleId === clean.id)
        ? Object.assign({}, r, {
          vehicleName: clean.name, vehiclePlateTail: clean.plateTail,
          vehicleColor: clean.color, vehiclePowerType: clean.powerType
        }) : r);
    }
  }
  saveVehicles(nextVehicles, options);
  if (nextRecords) {
    try { saveRecords(nextRecords, options); } catch (e) {
      try { saveVehicles(loaded.vehicles, Object.assign({}, options, { force: true, silent: true })); } catch (e2) {}
      throw e;
    }
  }
  return clean;
}

function deleteVehicle(id, options) {
  const loaded = loadVehiclesResult();
  assertListWritable(loaded, options);
  const next = loaded.vehicles.filter((v) => v.id !== id);
  if (next.length === loaded.vehicles.length) return false;
  saveVehicles(next, options);
  return true;
}

function upsertFavorite(place, options) {
  const clean = sanitizeFavorite(place);
  if (!clean) throw validationError('保存失败：常用停车场数据不完整');
  if (!clean.name) throw validationError('请填写停车场名称');
  const loaded = loadFavoritesResult();
  assertListWritable(loaded, options);
  const dup = loaded.favorites.find((f) =>
    f.id !== clean.id && f.name.trim().toLowerCase() === clean.name.trim().toLowerCase());
  if (dup) throw validationError('已有同名常用停车场，请改名区分');
  const idx = loaded.favorites.findIndex((v) => v.id === clean.id);
  if (idx >= 0) loaded.favorites[idx] = clean;
  else loaded.favorites.unshift(clean);
  saveFavorites(loaded.favorites, options);
  return clean;
}

function deleteFavorite(id, options) {
  const loaded = loadFavoritesResult();
  assertListWritable(loaded, options);
  const next = loaded.favorites.filter((v) => v.id !== id);
  if (next.length === loaded.favorites.length) return false;
  saveFavorites(next, options);
  return true;
}

// ---- 常用地点（家/公司等，首页一键导航） ----
function loadPlacesResult() {
  const r = loadListResult(PLACES_KEY, sanitizePlace);
  return { ok: r.ok, exists: r.exists, places: r.list, dropped: r.dropped, blocked: !!r.blocked, partial: !!r.partial, error: r.error };
}
function getPlaces() { return loadPlacesResult().places; }
function savePlaces(list, options) {
  return saveList(PLACES_KEY, list, sanitizePlace, options);
}
function upsertPlace(place, options) {
  const clean = sanitizePlace(place);
  if (!clean) throw validationError('保存失败：常用地点数据不完整');
  if (!clean.name) throw validationError('请填写地点名称');
  if (clean.latitude === null || clean.longitude === null) throw validationError('请先在地图上选点');
  const loaded = loadPlacesResult();
  assertListWritable(loaded, options);
  const dup = loaded.places.find((f) =>
    f.id !== clean.id && f.name.trim().toLowerCase() === clean.name.trim().toLowerCase());
  if (dup) throw validationError('已有同名常用地点，请改名区分');
  const idx = loaded.places.findIndex((v) => v.id === clean.id);
  if (idx >= 0) loaded.places[idx] = clean;
  else loaded.places.unshift(clean);
  savePlaces(loaded.places, options);
  return clean;
}
function deletePlace(id, options) {
  const loaded = loadPlacesResult();
  assertListWritable(loaded, options);
  const next = loaded.places.filter((v) => v.id !== id);
  if (next.length === loaded.places.length) return false;
  savePlaces(next, options);
  return true;
}

function getDataEpoch() {
  try {
    const v = wx.getStorageSync(DATA_EPOCH_KEY);
    const n = Number(v);
    return isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch (e) { return 0; }
}
function bumpDataEpoch() {
  const next = getDataEpoch() + 1;
  try { wx.setStorageSync(DATA_EPOCH_KEY, next); } catch (e) {}
  return next;
}
function getLastBackupAt() {
  try { const n = Number(wx.getStorageSync(LAST_BACKUP_KEY)); return isFinite(n) && n > 0 ? n : 0; }
  catch (e) { return 0; }
}
function setLastBackupAt(ts) {
  try {
    if (ts) wx.setStorageSync(LAST_BACKUP_KEY, ts);
    else wx.removeStorageSync(LAST_BACKUP_KEY);
  } catch (e) {}
}
/**
 * 数据健康检查：页面横幅/导出拦截用。blocked=有 key 读取失败/损坏已封锁；
 * dropped=单条无法解析被跳过的条数（原数据未覆盖）。warning 为用户文案。
 */
function getDataHealth() {
  const results = [loadRecordsResult(), loadVehiclesResult(), loadFavoritesResult(),
    loadPlacesResult()];
  const dropped = results.reduce((s, r) => s + (r.dropped || 0), 0);
  const partial = dropped > 0;
  // blocked 含部分损坏：普通写入、孤儿清理、备份导出都以此拦截，
  // 导出残缺数据会覆盖好备份；恢复只走导入备份覆盖或清除全部数据
  const blocked = results.some((r) => !r.ok) || partial;
  let warning = '';
  if (partial && results.every((r) => r.ok)) {
    warning = '有 ' + dropped + ' 条本地数据无法读取，已跳过显示；为保护原数据，已暂停覆盖写入、图片清理与备份导出（现在导出会缺条目）。可到「数据备份与恢复」导入备份恢复，或清除全部数据后重新开始。';
  } else if (blocked) {
    warning = '本地数据读取异常：为保护原数据，已暂停覆盖写入、图片清理与备份导出，页面可能显示不完整。可到「数据备份与恢复」导入备份恢复，或清除全部数据后重新开始。';
  }
  // 存储用量：记录 key 是唯一长期增长项，接近微信单 key 1MB 上限时
  // 提前提醒备份+删旧历史，避免保存时才失败（其余 key 都有条数/字段
  // 上限且各自远小于 1MB，总量距 10MB 上限很远，不单独提醒）。
  let recordsBytes = 0;
  try {
    const raw = readRaw(RECORDS_KEY);
    if (raw.ok && raw.exists) recordsBytes = utf8ByteLength(JSON.stringify(raw.value) || '');
  } catch (e) { recordsBytes = 0; }
  const recordsRatio = recordsBytes / STORAGE_SINGLE_KEY_LIMIT;
  if (!warning && recordsRatio >= 0.8) {
    warning = '停车记录较多，本地空间接近上限。建议先到「数据备份与恢复」导出备份，再删除一些旧历史记录。';
  }
  return {
    ok: !blocked, blocked, dropped, partial,
    writeBlocked: blocked, exportBlocked: blocked, cleanupBlocked: blocked,
    recordsBytes, recordsRatio,
    warning
  };
}

/**
 * 显式清除全部本地数据（用户确认后调用）：即使某 key 读取失败也照常移除，
 * 这是读取封锁的恢复路径之一。返回清除前的记录（供页面删照片文件）；
 * 任一 key 移除失败时尝试完其余 key 后抛错提示。
 */
function clearAllData(options) {
  // 先 bump epoch：即使清除中途失败/被杀，其他 tab 的旧表单也已失效；
  // finally 再 bump 一次：部分 key 已删的中间状态同样不能被旧表单写回
  bumpDataEpoch();
  try {
    const records = loadRecords();
    const keys = [RECORDS_KEY, UNLOCK_UNTIL_KEY, FEE_SETTINGS_KEY, VEHICLES_KEY, FAVORITES_KEY, PLACES_KEY, EGGS_KEY, LAST_BACKUP_KEY];
    let firstError = null;
    keys.forEach((key) => {
      try {
        wx.removeStorageSync(key);
        clearBlocked(key);
      } catch (e) {
        if (!firstError) {
          firstError = makeError(ERR_WRITE_FAILED,
            '清除本地数据失败（' + key + '）：' + ((e && (e.errMsg || e.message)) || e),
            '清除失败，请重试', key, e);
        }
      }
    });
    if (firstError) {
      if (!options || !options.silent) notifyStorageError(firstError);
      throw firstError;
    }
    return records;
  } finally {
    bumpDataEpoch();
  }
}

module.exports = {
  uid,
  sanitizeRecord,
  sanitizeVehicle,
  sanitizeFavorite,
  sanitizePlace,
  loadRecords,
  loadRecordsResult,
  saveRecords,
  getActiveRecords,
  getHistoryRecords,
  upsertRecord,
  updateRecordNote,
  endRecord,
  reopenRecord,
  deleteRecord,
  getRecordById,
  getUnlockUntil,
  getUnlockUntilResult,
  setUnlockUntil,
  isPremium,
  getFeeSettings,
  getSavedFeeSettings,
  getFeeSettingsResult,
  saveFeeSettings,
  normalizeFeeRule,
  normalizeFeeRuleSnapshot,
  hasFeeRule,
  isFeeRuleLocked,
  resolveFeeSettings,
  bindFeeRuleSnapshot,
  makeFeeRuleSnapshot,
  effectiveChargeType,
  findFavoriteByName,
  clearAllData,
  getVehicles,
  loadVehiclesResult,
  saveVehicles,
  upsertVehicle,
  deleteVehicle,
  getFavorites,
  loadFavoritesResult,
  saveFavorites,
  upsertFavorite,
  deleteFavorite,
  getPlaces,
  loadPlacesResult,
  savePlaces,
  upsertPlace,
  deletePlace,
  collectReferencedPhotoPaths,
  findOrphanPhotoPaths,
  getStorageStatus,
  getDataHealth,
  compactForStorage,
  STORAGE_SINGLE_KEY_LIMIT,
  getDataEpoch,
  bumpDataEpoch,
  getLastBackupAt,
  setLastBackupAt,
  LAST_BACKUP_KEY,
  isStorageBlocked,
  notifyStorageError,
  STORAGE_KEYS,
  MAX_FEE_SNAPSHOT,
  MAX_DURATION_MINUTES,
  DEFAULT_FEE_SETTINGS,
  TRANSIENT_FIELDS
};
