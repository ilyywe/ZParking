/**
 * 距离与方位计算（纯本地计算，不联网）。
 *
 * 坐标统一校验入口（全项目共用，禁止各处再用 Number() 自行转换）：
 * - 只接受有限数字或十进制数字字符串；
 * - 空值（null/undefined/''/纯空格）、布尔、数组、对象一律无效，
 *   绝不把空坐标转成 0（Number('')===0、Number(null)===0、Number(true)===1）；
 * - 纬度 [-90,90]、经度 [-180,180]；
 * - (0,0) 视为无定位（几内亚湾，停车场景不可能出现，多为缺省值误转），拒绝；
 *   单独的 0 纬度或 0 经度仍有效。
 */
function toRad(deg) { return (deg * Math.PI) / 180; }
function toDeg(rad) { return (rad * 180) / Math.PI; }

const DECIMAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** 严格解析单个坐标值，无效返回 null。 */
function parseCoordinate(value, maxAbs) {
  let n = null;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string') {
    const s = value.trim();
    if (!s || !DECIMAL_RE.test(s)) return null;
    n = Number(s);
  } else {
    return null; // null/undefined/布尔/数组/对象
  }
  if (!isFinite(n) || Math.abs(n) > maxAbs) return null;
  return n;
}

/**
 * 归一化一对坐标：有效返回 {latitude, longitude}（数字），无效返回 null。
 * 任一为空/布尔/越界，或两者同为 0，都返回 null，调用方应存 null,null。
 */
function normalizeLocation(latitude, longitude) {
  const lat = parseCoordinate(latitude, 90);
  const lng = parseCoordinate(longitude, 180);
  if (lat === null || lng === null) return null;
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

function isValidLocation(lat, lng) { return normalizeLocation(lat, lng) !== null; }

function validPair(lat1, lng1, lat2, lng2) {
  const a = normalizeLocation(lat1, lng1);
  const b = normalizeLocation(lat2, lng2);
  if (!a || !b) return null;
  return [a.latitude, a.longitude, b.latitude, b.longitude];
}

function distanceMeters(lat1, lng1, lat2, lng2) {
  const nums = validPair(lat1, lng1, lat2, lng2);
  if (!nums) return null;
  const dLat = toRad(nums[2] - nums[0]);
  const dLng = toRad(nums[3] - nums[1]);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(nums[0])) * Math.cos(toRad(nums[2])) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** 从起点指向终点的方位角：0=正北，90=正东，顺时针 0-360。 */
function bearingDegrees(lat1, lng1, lat2, lng2) {
  const nums = validPair(lat1, lng1, lat2, lng2);
  if (!nums) return null;
  const dLng = toRad(nums[3] - nums[1]);
  const y = Math.sin(dLng) * Math.cos(toRad(nums[2]));
  const x =
    Math.cos(toRad(nums[0])) * Math.sin(toRad(nums[2])) -
    Math.sin(toRad(nums[0])) * Math.cos(toRad(nums[2])) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** 只接受有限数字（布尔/字符串不算角度），无效返回 null。 */
function finiteNumber(v) {
  return typeof v === 'number' && isFinite(v) ? v : null;
}

function relativeBearing(targetBearing, heading) {
  const t = finiteNumber(targetBearing);
  const h = finiteNumber(heading);
  if (t === null || h === null) return null;
  return ((t - h) % 360 + 360) % 360;
}

function directionText(bearing) {
  const b = finiteNumber(bearing);
  if (b === null) return '';
  const names = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北'];
  return names[Math.round(((b % 360) + 360) % 360 / 45) % 8];
}

function formatDistance(meters) {
  const m = finiteNumber(meters);
  if (m === null || m < 0) return '';
  // 进位后换单位：999.6 米四舍五入是 1000 米，应显示 1.0 公里而不是「1000 米」
  const roundedMeters = Math.round(m);
  if (roundedMeters < 1000) return roundedMeters + ' 米';
  return (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' 公里';
}

/** 坐标显示统一保留 6 位小数；无效返回空字符串。 */
function formatCoordinate(value) {
  const n = parseCoordinate(value, 180);
  return n === null ? '' : n.toFixed(6);
}
/** 精度显示统一取整（米）；无效/负数返回 null。 */
function formatAccuracy(value) {
  const n = typeof value === 'number' ? value
    : (typeof value === 'string' && DECIMAL_RE.test(value.trim()) ? Number(value.trim()) : null);
  return n !== null && isFinite(n) && n >= 0 ? Math.round(n) : null;
}

module.exports = {
  distanceMeters,
  bearingDegrees,
  relativeBearing,
  directionText,
  formatDistance,
  isValidLocation,
  normalizeLocation,
  parseCoordinate,
  formatCoordinate,
  formatAccuracy
};
