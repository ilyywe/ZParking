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
  const spot = String(o.spot || '').trim();
  if (spot) {
    const spotText = /号车位$/.test(spot) ? spot : spot + '号车位';
    if (note.indexOf(spot) < 0) note = cleanSpotNote(spotText + (note ? '，' + note : ''));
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

/** 充电桩标记：状态 ''/charging/full，手动切换；已充时长到充满/结束时刻为止，不随时间继续涨。 */
function chargingInfo(r, now) {
  const o = r || {};
  const status = ['waiting','charging','full'].indexOf(o.chargingStatus) >= 0 ? o.chargingStatus : '';
  if (!status) return { enabled: false, status: '', statusText: '', text: '', pileNote: '', startedAt: null, durationText: '', warningText: '' };
  const startedAt = parseTimestamp(o.chargingStartedAt);
  const fullAt = parseTimestamp(o.chargingFullAt);
  const endedAt = parseTimestamp(o.chargingEndedAt) || (o.status === 'ended' ? parseTimestamp(o.endedAt) : null);
  const nowTs = typeof now === 'number' ? now : Date.now();
  // 充电结束点：已充满取充满时刻，已结束停车取结束时刻（两者取早），进行中取现在
  let end = nowTs;
  if (status === 'full' && fullAt !== null) end = Math.min(end, fullAt);
  if (endedAt !== null) end = Math.min(end, endedAt);
  if (startedAt !== null && end < startedAt) end = startedAt;
  const pileNote = typeof o.chargingPileNote === 'string' ? o.chargingPileNote.trim() : '';
  const isEnded = endedAt !== null;
  const statusText = status === 'full' ? '已充满' : status === 'waiting' ? (isEnded ? '排队结束' : '排队等桩') : (isEnded ? '充电结束' : '充电中');
  const duration = startedAt !== null && end >= startedAt ? formatDuration(end - startedAt) : '';
  const speedText = o.chargingSpeed === 'fast' ? '快充' : o.chargingSpeed === 'slow' ? '慢充' : '';
  const feeNum = nullableNumber(o.chargingFee, 100000);
  const chargingFeeText = feeNum === null ? '' : '充电费 ¥' + feeNum.toFixed(2);
  // 充满后仍停着：显示充满后已停时长，超过 30 分钟提示占位费风险
  let waitText = '';
  let warningText = '';
  if (status === 'full' && fullAt !== null && !isEnded && nowTs > fullAt) {
    const waitMs = nowTs - fullAt;
    waitText = '充满后已停 ' + formatDuration(waitMs);
    if (waitMs >= 30 * 60000) warningText = '已充满超过30分钟，可能产生占位费，请尽快挪车。';
  }
  const text = statusText + (speedText ? ' · ' + speedText : '') + (duration ? (status === 'waiting' ? ' · 已等 ' : ' · 已充 ') + duration : '') +
    (waitText ? ' · ' + waitText : '') + (pileNote ? ' · ' + pileNote : '');
  return { enabled: true, status, statusText, text, pileNote, startedAt, durationText: duration, warningText, speedText, chargingFeeText };
}

/** 单条充电时长（分钟）：统计用；无状态/无开始时间记 0，结束点同 chargingInfo 口径。 */
function chargingMinutes(r) {
  const o = r || {};
  const status = ['waiting','charging','full'].indexOf(o.chargingStatus) >= 0 ? o.chargingStatus : '';
  if (!status || status === 'waiting') return 0;
  const startedAt = parseTimestamp(o.chargingStartedAt);
  if (startedAt === null) return 0;
  const fullAt = parseTimestamp(o.chargingFullAt);
  const endedAt = parseTimestamp(o.chargingEndedAt) || (o.status === 'ended' ? parseTimestamp(o.endedAt) : null);
  let end = endedAt !== null ? endedAt : Date.now();
  if (status === 'full' && fullAt !== null) end = Math.min(end, fullAt);
  return Math.max(0, Math.floor((end - startedAt) / 60000));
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
function fuzzyDistance(a, b, limit) {
  const la = a.length; const lb = b.length;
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
  if (t.length < 3 || /\d/.test(term)) return false;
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
  const terms = kw.split(/\s+/).filter(Boolean);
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
    const ok = terms.every((t) => {
      if (hay.indexOf(t) >= 0) { exactCount += 1; return true; }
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
const BACKUP_LIMITS = {
  textLength: 2000000,
  records: 10000,
  vehicles: 500,
  favorites: 1000
};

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
    favorites: Array.isArray(d.favorites) ? d.favorites : [],
    feeSettings: d.feeSettings && typeof d.feeSettings === 'object' ? d.feeSettings : {}
  };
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
  const raw = String(text || '').trim();
  if (raw.length > BACKUP_LIMITS.textLength) {
    return { ok: false, error: '备份文件过大，请确认选的是 ZParking 备份文件' };
  }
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
  if (!Array.isArray(obj.records) || !Array.isArray(obj.vehicles) || !Array.isArray(obj.favorites)) {
    return { ok: false, error: '备份数据不完整（缺少记录/车辆/常用停车场）' };
  }
  if (obj.records.length > BACKUP_LIMITS.records ||
      obj.vehicles.length > BACKUP_LIMITS.vehicles ||
      obj.favorites.length > BACKUP_LIMITS.favorites) {
    return { ok: false, error: '备份条数过多（记录/车辆/常用停车场超上限），已拒绝导入以免覆盖现有数据' };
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
    records.push({
      id, status, createdAt, endedAt,
      latitude: loc ? loc.latitude : null,
      longitude: loc ? loc.longitude : null,
      locationName: str(r.locationName, 60), address: str(r.address, 120),
      accuracy: nullableNumber(r.accuracy, 100000),
      parkingName: str(r.parkingName, 60), floor: str(r.floor, 20), area: str(r.area, 20),
      spot: str(r.spot, 20), note: str(r.note, 300), photos: [], annotatedPhotos: [],
      vehicleId: str(r.vehicleId, 60), vehicleName: str(r.vehicleName, 40),
      vehiclePlateTail: str(r.vehiclePlateTail, 12), vehicleColor: str(r.vehicleColor, 20),
      parkingChargeType: r.parkingChargeType === 'free' || r.parkingChargeType === 'paid'
        ? r.parkingChargeType : '',
      vehiclePowerType: r.vehiclePowerType === 'ev' ? 'ev' : 'fuel',
      chargingStatus: ['waiting','charging','full'].indexOf(r.chargingStatus) >= 0 ? r.chargingStatus : '',
      chargingSpeed: r.chargingSpeed === 'fast' || r.chargingSpeed === 'slow' ? r.chargingSpeed : '',
      chargingFee: nullableNumber(r.chargingFee, 100000),
      chargingPileNote: str(r.chargingPileNote, 60),
      chargingStartedAt: backupTimestamp(r.chargingStartedAt),
      chargingFullAt: backupTimestamp(r.chargingFullAt),
      chargingEndedAt: backupTimestamp(r.chargingEndedAt),
      feeSnapshot,
      feeNotEstimated: status === 'ended' ? feeSnapshot === null : false,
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
          favoriteId: str(snap.favoriteId, 60),
          favoriteName: str(snap.favoriteName, 60)
        })
        : null
    });
  });
  // 车辆/常用：id 去重 + 空名跳过 + 同名只留第一条
  const dedupeNamed = (list, mapFn) => {
    const seenId = {};
    const seenName = {};
    const out = [];
    list.forEach((v) => {
      const id = v && typeof v === 'object' && !Array.isArray(v) ? idOf(v.id) : null;
      const name = id ? str(v.name, 120).trim() : '';
      const nameKey = name.toLowerCase();
      if (!id || !name || seenId[id] || seenName[nameKey]) { dropped += 1; return; }
      seenId[id] = true;
      seenName[nameKey] = true;
      out.push(mapFn(v, id, name));
    });
    return out;
  };
  const vehicles = dedupeNamed(obj.vehicles, (v, id, name) => ({
    id, name: name.slice(0, 40), plateTail: str(v.plateTail, 12), color: str(v.color, 20), powerType: v.powerType === 'ev' ? 'ev' : 'fuel'
  }));
  const favorites = dedupeNamed(obj.favorites, (f, id, name) => {
    const loc = normalizeLocation(f.latitude, f.longitude);
    return {
      id, name: name.slice(0, 60), floor: str(f.floor, 20), area: str(f.area, 20),
      note: str(f.note, 300),
      latitude: loc ? loc.latitude : null,
      longitude: loc ? loc.longitude : null,
      address: str(f.address, 120),
      parkingChargeType: f.parkingChargeType === 'free' || f.parkingChargeType === 'paid'
        ? f.parkingChargeType : '',
      feeRule: feeRuleOf(f.feeRule)
    };
  });
  const feeSettings = {};
  const fsRule = feeRuleOf(obj.feeSettings);
  ['freeMinutes', 'hourlyFee', 'capFee'].forEach((k) => {
    if (fsRule[k] !== null) feeSettings[k] = fsRule[k];
  });
  const exportedAt = typeof obj.exportedAt === 'string' &&
    !isNaN(Date.parse(obj.exportedAt)) ? obj.exportedAt : '';
  return {
    ok: true,
    dropped,
    exportedAt,
    data: { records, vehicles, favorites, feeSettings }
  };
}

module.exports = {
  AUTO_RECOGNIZE_RADIUS,
  BACKUP_VERSION,
  BACKUP_LIMITS,
  buildShareQuery,
  parseShareQuery,
  findNearbyFavorite,
  filterHistory,
  buildBackup,
  parseBackup,
  legacySpotText,
  mergedSpotNote,
  spotDisplayText,
  separateNoteText,
  parseSpotSelection,
  chargingInfo,
  chargingMinutes
};
