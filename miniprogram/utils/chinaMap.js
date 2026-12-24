/**
 * 中国省份点亮（离线、简化判断）。
 * 用内置简化经纬度范围按优先级判断省份，不联网、不调用地图服务；
 * 省界附近可能有偏差，仅作图鉴示意，不是测绘地图。
 * 地图为方块示意图：每个方块代表一个省级行政区，位置按大致方位排布。
 */

// 方块示意地图排布：x 列（0-8），y 行（0-7）
const PROVINCES = [
  { name: '黑龙江', x: 8, y: 0 },
  { name: '内蒙古', x: 4, y: 0 },
  { name: '新疆', x: 0, y: 1 },
  { name: '北京', x: 5, y: 1 },
  { name: '吉林', x: 8, y: 1 },
  { name: '甘肃', x: 2, y: 2 },
  { name: '宁夏', x: 3, y: 2 },
  { name: '山西', x: 4, y: 2 },
  { name: '河北', x: 5, y: 2 },
  { name: '天津', x: 6, y: 2 },
  { name: '辽宁', x: 7, y: 2 },
  { name: '青海', x: 1, y: 3 },
  { name: '陕西', x: 3, y: 3 },
  { name: '河南', x: 5, y: 3 },
  { name: '山东', x: 6, y: 3 },
  { name: '西藏', x: 0, y: 4 },
  { name: '四川', x: 2, y: 4 },
  { name: '重庆', x: 3, y: 4 },
  { name: '湖北', x: 4, y: 4 },
  { name: '安徽', x: 5, y: 4 },
  { name: '江苏', x: 6, y: 4 },
  { name: '上海', x: 7, y: 4 },
  { name: '云南', x: 2, y: 5 },
  { name: '贵州', x: 3, y: 5 },
  { name: '湖南', x: 4, y: 5 },
  { name: '江西', x: 5, y: 5 },
  { name: '浙江', x: 6, y: 5 },
  { name: '广西', x: 3, y: 6 },
  { name: '广东', x: 4, y: 6 },
  { name: '香港', x: 5, y: 6 },
  { name: '福建', x: 6, y: 6 },
  { name: '台湾', x: 7, y: 6 },
  { name: '海南', x: 3, y: 7 },
  { name: '澳门', x: 4, y: 7 }
];
const MAP_COLS = 9;
const MAP_ROWS = 8;

// 简化经纬度范围 [名称, 最小经度, 最大经度, 最小纬度, 最大纬度]
// 顺序即优先级：直辖市/特区/小省在前，避免被周边大省范围吞掉。
const RANGES = [
  ['香港', 113.8, 114.5, 22.1, 22.52],
  ['澳门', 113.5, 113.7, 22.05, 22.25],
  ['上海', 120.85, 122.0, 30.65, 31.9],
  ['海南', 108.6, 111.1, 18.1, 20.15],
  ['台湾', 119.3, 122.1, 21.9, 25.3],
  ['宁夏', 104.3, 107.7, 35.2, 39.4],
  ['重庆', 105.3, 110.2, 28.1, 32.2],
  ['山西', 110.2, 114.4, 34.9, 40.7],
  ['山东', 114.8, 122.7, 34.4, 38.4],
  ['浙江', 118.0, 123.0, 27.0, 31.2],
  ['福建', 115.8, 120.7, 23.5, 28.3],
  ['安徽', 114.9, 118.6, 29.4, 34.7],
  ['江苏', 117.9, 121.9, 30.8, 35.2],
  ['江西', 113.6, 118.5, 24.5, 30.1],
  ['湖北', 108.4, 116.1, 29.0, 33.3],
  ['湖南', 108.8, 114.3, 24.6, 30.1],
  ['河南', 110.3, 116.7, 31.4, 36.4],
  ['陕西', 105.5, 111.2, 31.7, 39.6],
  ['贵州', 103.6, 109.6, 24.6, 29.2],
  ['广东', 109.6, 117.3, 20.2, 25.5],
  ['广西', 104.5, 112.1, 20.9, 26.4],
  ['云南', 97.5, 106.2, 21.1, 29.3],
  ['四川', 97.4, 108.5, 26.0, 34.3],
  ['辽宁', 118.8, 125.8, 38.7, 43.5],
  ['吉林', 122.0, 131.0, 40.8, 46.3],
  ['黑龙江', 121.0, 135.1, 43.4, 53.6],
  ['河北', 113.4, 119.9, 36.0, 42.7],
  ['青海', 89.4, 103.0, 31.6, 39.3],
  ['甘肃', 92.3, 108.7, 32.6, 42.8],
  ['内蒙古', 97.0, 126.0, 37.4, 53.3],
  ['新疆', 73.5, 96.4, 34.3, 49.2],
  ['西藏', 78.4, 97.1, 26.8, 36.5]
];

function validCoord(lat, lon) {
  return typeof lat === 'number' && typeof lon === 'number' &&
    isFinite(lat) && isFinite(lon) &&
    lat >= 3 && lat <= 54 && lon >= 73 && lon <= 136 &&
    !(lat === 0 && lon === 0);
}

/** 离线判断坐标所在省份（简化范围），判断不了返回 ''。 */
function detectProvince(latitude, longitude) {
  const lat = typeof latitude === 'string' && latitude.trim() ? Number(latitude) : latitude;
  const lon = typeof longitude === 'string' && longitude.trim() ? Number(longitude) : longitude;
  if (!validCoord(lat, lon)) return '';
  // 北京/天津相邻且范围重叠，单独按大致分界判断
  if (lat >= 39.4 && lat <= 41.1 && lon >= 115.4 && lon <= 117.6 &&
      !(lon > 116.9 && lat < 39.95)) return '北京';
  if (lat >= 38.5 && lat <= 40.3 && lon >= 116.7 && lon <= 118.1) return '天津';
  if (lat >= 45.3 && lon >= 121.0 && lon <= 128.5) return '黑龙江';
  for (let i = 0; i < RANGES.length; i++) {
    const r = RANGES[i];
    if (lon >= r[1] && lon <= r[2] && lat >= r[3] && lat <= r[4]) return r[0];
  }
  return '';
}

/**
 * 省份图鉴：统计去过的省份。
 * 返回 { litCount, totalCount, litNames, cells }
 * cells 为 MAP_COLS×MAP_ROWS 方块（含空格），供页面直接渲染示意地图。
 * 无坐标/坐标无效/判断不了的记录不计。
 */
function buildProvinceAtlas(records) {
  const counts = {};
  (Array.isArray(records) ? records : []).forEach((r) => {
    if (!r || typeof r !== 'object') return;
    const name = detectProvince(r.latitude, r.longitude);
    if (name) counts[name] = (counts[name] || 0) + 1;
  });
  const byPos = {};
  PROVINCES.forEach((p) => { byPos[p.x + ',' + p.y] = p; });
  const cells = [];
  for (let y = 0; y < MAP_ROWS; y++) {
    for (let x = 0; x < MAP_COLS; x++) {
      const p = byPos[x + ',' + y];
      cells.push(p
        ? { key: p.name, name: p.name, empty: false, lit: !!counts[p.name], count: counts[p.name] || 0 }
        : { key: 'empty-' + x + '-' + y, name: '', empty: true, lit: false, count: 0 });
    }
  }
  const litNames = PROVINCES.filter((p) => counts[p.name]).map((p) => p.name);
  return { litCount: litNames.length, totalCount: PROVINCES.length, litNames, cells };
}

module.exports = { PROVINCES, MAP_COLS, MAP_ROWS, detectProvince, buildProvinceAtlas };
