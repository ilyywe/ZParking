/** 距离与方位计算（纯本地计算，不联网）。 */
function toRad(deg) { return (deg * Math.PI) / 180; }
function toDeg(rad) { return (rad * 180) / Math.PI; }

function distanceMeters(lat1, lng1, lat2, lng2) {
  const nums = [lat1, lng1, lat2, lng2].map(Number);
  if (nums.some((n) => !isFinite(n))) return null;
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
  const nums = [lat1, lng1, lat2, lng2].map(Number);
  if (nums.some((n) => !isFinite(n))) return null;
  const dLng = toRad(nums[3] - nums[1]);
  const y = Math.sin(dLng) * Math.cos(toRad(nums[2]));
  const x =
    Math.cos(toRad(nums[0])) * Math.sin(toRad(nums[2])) -
    Math.sin(toRad(nums[0])) * Math.cos(toRad(nums[2])) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function relativeBearing(targetBearing, heading) {
  if (!isFinite(targetBearing) || !isFinite(heading)) return null;
  return ((targetBearing - heading) % 360 + 360) % 360;
}

function directionText(bearing) {
  if (!isFinite(bearing)) return '';
  const names = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北'];
  return names[Math.round(((bearing % 360) + 360) % 360 / 45) % 8];
}

function formatDistance(meters) {
  if (!isFinite(meters) || meters == null) return '';
  if (meters < 1000) return Math.round(meters) + ' 米';
  return (meters / 1000).toFixed(meters < 10000 ? 1 : 0) + ' 公里';
}

module.exports = { distanceMeters, bearingDegrees, relativeBearing, directionText, formatDistance };
