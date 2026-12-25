/**
 * 中国省份点亮地图（Canvas 绘制）。
 * 边界来自公开 GeoJSON 简化压缩数据（见 chinaMapData.js），非手工描画；
 * Albers 等积投影，含台湾、海南、香港、澳门与南海诸岛示意框。
 * 样式与小程序浅色蓝紫风格搭配：浅底、未点亮浅灰蓝、点亮蓝紫渐变。
 */
const { PROVINCES, SOUTH_SEA } = require('./chinaMapData');

const COLORS = {
  bgTop: '#f8faff',
  bgBottom: '#e4ecff',
  border: '#cbd9f5',
  dim: '#c9d8f2',
  dimAlt: '#d7e2f5',
  dimStroke: '#ffffff',
  litTop: '#4f8cff',
  litBottom: '#7b61ff',
  litStroke: '#ffffff',
  label: '#4d6085',
  labelLit: '#ffffff',
  insetBg: 'rgba(255,255,255,0.9)',
  insetBorder: '#b9cbf0',
  southSea: '#6f8fc4'
};
// 未点亮省份四色交替，相邻省更容易分辨，又不抢点亮省份
const DIM_SHADES = ['#bcd0ef', '#c9daf3', '#b2c8ec', '#d2e0f5'];
// 大省字号略大、小省略小，东部密集区不打架
const LABEL_SCALE = {
  '新疆': 1.12, '西藏': 1.12, '内蒙古': 1.08, '青海': 1.05, '四川': 1.05,
  '黑龙江': 1.0, '甘肃': 1.0, '云南': 1.0, '广西': 0.98, '湖南': 0.98,
  '北京': 0.86, '天津': 0.86, '上海': 0.86, '香港': 0.82, '澳门': 0.82,
  '海南': 0.86, '宁夏': 0.86, '重庆': 0.88, '台湾': 0.88, '江苏': 0.9,
  '安徽': 0.92, '浙江': 0.92, '福建': 0.92, '江西': 0.94, '湖北': 0.94
};

// 小省标签像素偏移（相对标签锚点），避免与邻省重叠
const LABEL_OFFSET = {
  '北京': [28, -34], '天津': [42, 10], '上海': [28, 1],
  '香港': [26, 10], '澳门': [-24, 16], '海南': [27, 13],
  '宁夏': [-24, 9], '重庆': [11, 13], '台湾': [14, -9],
  '江苏': [4, -6], '安徽': [-5, 4], '河北': [-17, 23],
  '辽宁': [19, -11], '甘肃': [-12, -7], '陕西': [0, 5], '贵州': [-7, 9], '山西': [-9, 0], '山东': [9, 3]
};

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const CHAR_VALUE = {};
for (let i = 0; i < ALPHABET.length; i++) CHAR_VALUE[ALPHABET[i]] = i;

function decodeRing(text, scale) {
  const values = [];
  let current = 0;
  let shift = 0;
  for (let i = 0; i < text.length; i++) {
    const v = CHAR_VALUE[text[i]];
    current |= (v & 31) << shift;
    if (v >= 32) { shift += 5; continue; }
    values.push((current & 1) ? -((current + 1) >> 1) : (current >> 1));
    current = 0;
    shift = 0;
  }
  const points = [];
  let lon = 0;
  let lat = 0;
  for (let i = 0; i + 1 < values.length; i += 2) {
    lon += values[i];
    lat += values[i + 1];
    points.push([lon / scale, lat / scale]);
  }
  return points;
}

let provinceCache = null;
let southSeaCache = null;
function getProvinces() {
  if (!provinceCache) {
    // 解码 + 投影只做一次并缓存，后续绘制直接用投影坐标，不再逐点算三角函数
    provinceCache = PROVINCES.map((p) => {
      const rings = p[3].split(';').filter(Boolean).map((r) => decodeRing(r, 100));
      return {
        name: p[0],
        labelLon: p[1],
        labelLat: p[2],
        labelXY: project(p[1], p[2]),
        rings,
        ringsXY: rings.map((ring) => ring.map((pt) => project(pt[0], pt[1])))
      };
    });
  }
  return provinceCache;
}
function getSouthSea() {
  if (!southSeaCache) southSeaCache = SOUTH_SEA.map((r) => decodeRing(r, 1000));
  return southSeaCache;
}

// Albers 等积投影（标准纬线 25°/47°，中央经线 105°）
const RAD = Math.PI / 180;
const PHI1 = 25 * RAD;
const PHI2 = 47 * RAD;
const PHI0 = 35 * RAD;
const LAMBDA0 = 105 * RAD;
const N = 0.5 * (Math.sin(PHI1) + Math.sin(PHI2));
const C = Math.cos(PHI1) * Math.cos(PHI1) + 2 * N * Math.sin(PHI1);
function rho(phi) { return Math.sqrt(C - 2 * N * Math.sin(phi)) / N; }
const RHO0 = rho(PHI0);
function project(lon, lat) {
  const theta = N * (lon * RAD - LAMBDA0);
  const r = rho(lat * RAD);
  return [r * Math.sin(theta), RHO0 - r * Math.cos(theta)];
}

let boundsCache = null;
function getBounds() {
  if (boundsCache) return boundsCache;
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  getProvinces().forEach((p) => p.ringsXY.forEach((ring) => ring.forEach((xy) => {
    if (xy[0] < minX) minX = xy[0];
    if (xy[0] > maxX) maxX = xy[0];
    if (xy[1] < minY) minY = xy[1];
    if (xy[1] > maxY) maxY = xy[1];
  })));
  boundsCache = { minX, maxX, minY, maxY };
  return boundsCache;
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function traceRing(ctx, ringXY, px, py) {
  ctx.beginPath();
  ringXY.forEach((xy, i) => {
    if (i === 0) ctx.moveTo(px(xy[0]), py(xy[1]));
    else ctx.lineTo(px(xy[0]), py(xy[1]));
  });
  ctx.closePath();
}

/**
 * 在 ctx 上绘制省份点亮地图。
 * width/height 为逻辑像素；litNames 为已点亮省份名数组；
 * options.labels 是否标省名（详情页 true，首页预览 false）。
 */
function drawChinaMap(ctx, width, height, litNames, options) {
  const opts = options || {};
  const lit = {};
  (Array.isArray(litNames) ? litNames : []).forEach((n) => { lit[n] = true; });
  const provinces = getProvinces();
  const progress = Math.max(0, Math.min(1, opts.progress === undefined ? 1 : opts.progress));
  const radius = Math.min(18, height * 0.055);

  // 浅色卡面底 + 柔和装饰光晕 + 细边框
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, COLORS.bgTop);
  bg.addColorStop(1, COLORS.bgBottom);
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, radius);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.save();
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, radius);
  ctx.clip();
  ctx.fillStyle = 'rgba(139,92,246,0.05)';
  ctx.beginPath(); ctx.arc(width * 0.88, height * 0.08, width * 0.24, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(91,140,255,0.06)';
  ctx.beginPath(); ctx.arc(width * 0.06, height * 0.96, width * 0.26, 0, Math.PI * 2); ctx.fill();

  // 投影适配：等比缩放居中
  const b = getBounds();
  const padX = width * 0.035;
  const padY = height * 0.045;
  const scale = Math.min((width - padX * 2) / (b.maxX - b.minX), (height - padY * 2) / (b.maxY - b.minY));
  const offsetX = (width - (b.maxX - b.minX) * scale) / 2;
  const offsetY = (height - (b.maxY - b.minY) * scale) / 2;
  const px = (x) => offsetX + (x - b.minX) * scale;
  const py = (y) => offsetY + (b.maxY - y) * scale;

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 未点亮省份：浅灰蓝交替填充，白色细描边分隔省界
  provinces.forEach((p, index) => {
    if (lit[p.name]) return;
    p.ringsXY.forEach((ring) => {
      traceRing(ctx, ring, px, py);
      ctx.fillStyle = DIM_SHADES[index % DIM_SHADES.length];
      ctx.fill();
      ctx.strokeStyle = COLORS.dimStroke;
      ctx.lineWidth = Math.max(1, width * 0.0024);
      ctx.stroke();
    });
  });

  // 点亮省份：蓝紫渐变 + 柔和投影
  const litGradient = ctx.createLinearGradient(0, 0, width, height);
  litGradient.addColorStop(0, COLORS.litTop);
  litGradient.addColorStop(1, COLORS.litBottom);
  provinces.forEach((p) => {
    if (!lit[p.name]) return;
    p.ringsXY.forEach((ring) => {
      traceRing(ctx, ring, px, py);
      ctx.save();
      ctx.shadowColor = 'rgba(99,102,241,' + (0.28 + 0.3 * Math.sin(progress * Math.PI)).toFixed(3) + ')';
      ctx.shadowBlur = Math.max(5, width * 0.014) * (0.7 + 0.7 * Math.sin(progress * Math.PI));
      ctx.globalAlpha = 0.3 + 0.7 * progress;
      ctx.fillStyle = litGradient;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.restore();
      ctx.strokeStyle = COLORS.litStroke;
      ctx.lineWidth = Math.max(1.1, width * 0.0026);
      ctx.stroke();
    });
  });

  // 南海诸岛示意框（右下）：海南 + 九段线
  const boxW = width * 0.115;
  const boxH = height * 0.27;
  const boxX = width - width * 0.025 - boxW;
  const boxY = height - height * 0.035 - boxH;
  roundRectPath(ctx, boxX, boxY, boxW, boxH, Math.min(8, boxW * 0.12));
  ctx.fillStyle = COLORS.insetBg;
  ctx.fill();
  ctx.strokeStyle = COLORS.insetBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
  const insetPad = boxW * 0.10;
  const ix = (lon) => boxX + insetPad + ((lon - 107.5) / (123.5 - 107.5)) * (boxW - insetPad * 2);
  const iy = (lat) => boxY + boxH * 0.16 + ((25.5 - lat) / (25.5 - 2.5)) * (boxH * 0.78);
  const hainan = provinces.find((p) => p.name === '海南');
  if (hainan) {
    hainan.rings.forEach((ring) => {
      ctx.beginPath();
      ring.forEach((pt, i) => { if (i === 0) ctx.moveTo(ix(pt[0]), iy(pt[1])); else ctx.lineTo(ix(pt[0]), iy(pt[1])); });
      ctx.closePath();
      ctx.fillStyle = lit['海南'] ? litGradient : COLORS.dim;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    });
  }
  ctx.fillStyle = COLORS.southSea;
  getSouthSea().forEach((ring) => {
    ctx.beginPath();
    ring.forEach((pt, i) => { if (i === 0) ctx.moveTo(ix(pt[0]), iy(pt[1])); else ctx.lineTo(ix(pt[0]), iy(pt[1])); });
    ctx.closePath();
    ctx.fill();
  });
  ctx.font = Math.max(7, width * 0.016) + 'px sans-serif';
  ctx.fillStyle = COLORS.label;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('南海诸岛', boxX + boxW / 2, boxY + boxH * 0.085);

  // 省名标注
  if (opts.labels) {
    const fontSize = Math.max(9, width * 0.027);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    provinces.forEach((p) => {
      const xy = p.labelXY;
      const off = LABEL_OFFSET[p.name] || [0, 0];
      const scaleOff = Math.max(0.65, width / 650);
      const lx = px(xy[0]) + off[0] * scaleOff;
      const ly = py(xy[1]) + off[1] * scaleOff;
      if (off[0] || off[1]) {
        // 引线 + 锚点，小省名移到省外也不丢位置
        ctx.beginPath();
        ctx.moveTo(px(xy[0]), py(xy[1]));
        ctx.lineTo(lx, ly);
        ctx.strokeStyle = lit[p.name] ? 'rgba(91,75,196,0.55)' : 'rgba(120,140,175,0.45)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px(xy[0]), py(xy[1]), Math.max(1.6, width * 0.0032), 0, Math.PI * 2);
        ctx.fillStyle = lit[p.name] ? COLORS.litBottom : '#8fa5c8';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      const size = fontSize * (LABEL_SCALE[p.name] || 0.96);
      ctx.font = (lit[p.name] ? 'bold ' : '600 ') + size + 'px sans-serif';
      const onLit = lit[p.name] && ((Math.abs(off[0]) <= 14 && Math.abs(off[1]) <= 12) || p.name === '山东');
      // 文字描边光晕，压在省界上也读得清
      ctx.lineWidth = Math.max(1.4, size * 0.16);
      ctx.strokeStyle = onLit ? 'rgba(79,109,245,0.28)' : 'rgba(255,255,255,0.55)';
      ctx.strokeText(p.name, lx, ly);
      ctx.fillStyle = onLit ? COLORS.labelLit : (lit[p.name] ? '#5b4bc4' : COLORS.label);
      ctx.fillText(p.name, lx, ly);
    });
  }

  ctx.restore();
  roundRectPath(ctx, 0.5, 0.5, width - 1, height - 1, radius);
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** 页面里调用：按 selector 找 canvas 并绘制（处理 DPR）。 */
function renderChinaCanvas(page, selector, litNames, labels) {
  if (!page || typeof wx === 'undefined' || !wx.createSelectorQuery) return;
  const query = wx.createSelectorQuery();
  if (query.in) query.in(page);
  query.select(selector).fields({ node: true, size: true }).exec((res) => {
    if (!res || !res[0] || !res[0].node || !res[0].width) return;
    const canvas = res[0].node;
    const ctx = canvas.getContext('2d');
    const dpr = (wx.getSystemInfoSync && wx.getSystemInfoSync().pixelRatio) || 1;
    canvas.width = Math.round(res[0].width * dpr);
    canvas.height = Math.round(res[0].height * dpr);
    const draw = (progress) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, res[0].width, res[0].height);
      drawChinaMap(ctx, res[0].width, res[0].height, litNames, { labels: !!labels, progress });
    };
    // 首次绘制直接绘满（冷启动不播渐亮，避免地图慢半拍出现）；
    // 之后点亮集合变了才播一次渐亮；同一 canvas 同状态不重绘（30 秒刷新零开销）
    const key = selector + '|' + res[0].width + 'x' + res[0].height + '|' + (labels ? '1' : '0') + '|' + (Array.isArray(litNames) ? litNames.join(',') : '');
    const seenKey = '_atlasAnim_' + selector.replace(/[^a-zA-Z0-9]/g, '');
    const prevKey = page[seenKey];
    if (prevKey === key && page[seenKey + '_node'] === canvas) return;
    page[seenKey] = key;
    page[seenKey + '_node'] = canvas;
    if (!prevKey || !litNames || !litNames.length) { draw(1); return; }
    const start = Date.now();
    const frame = () => {
      const t = Math.min(1, (Date.now() - start) / 650);
      draw(1 - Math.pow(1 - t, 3));
      if (t < 1) {
        if (canvas.requestAnimationFrame) canvas.requestAnimationFrame(frame);
        else setTimeout(frame, 16);
      }
    };
    frame();
  });
}

module.exports = { COLORS, drawChinaMap, renderChinaCanvas, getProvinces, getSouthSea };
