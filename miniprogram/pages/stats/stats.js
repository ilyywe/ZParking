const store = require('../../utils/store');
const { buildStats, buildAtlas, recordFee, monthKey } = require('../../utils/stats');
const { formatDate, formatDuration, formatMoney } = require('../../utils/time');
const { buildProvinceAtlas } = require('../../utils/chinaMap');
const { renderChinaCanvas } = require('../../utils/chinaMapDraw');
const eggs = require('../../utils/eggs');

const ATLAS_PAGE_SIZE = 4;

function shortDate(ts, withYear) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
  return withYear ? d.getFullYear() + '年' + md : md;
}

function atlasDateRange(firstAt, lastAt) {
  if (!firstAt && !lastAt) return '';
  if (!firstAt || !lastAt || firstAt === lastAt) return shortDate(firstAt || lastAt, true);
  const first = new Date(firstAt);
  const last = new Date(lastAt);
  if (isNaN(first.getTime()) || isNaN(last.getTime())) return '';
  const sameDay = first.getFullYear() === last.getFullYear()
    && first.getMonth() === last.getMonth() && first.getDate() === last.getDate();
  if (sameDay) return shortDate(firstAt, true);
  const sameYear = first.getFullYear() === last.getFullYear();
  return shortDate(firstAt, true) + ' – ' + shortDate(lastAt, !sameYear);
}

/**
 * 费用口径与历史页统一（utils/stats.recordFee）：
 * 免费停车按 ¥0 计入已估；收费有费用快照用快照、无快照按规则估算；
 * 未填每小时费用或未选择收费类型的记为未估算，不计入费用合计，并明确标注次数。
 */
Page({
  data: {
    months: [],
    topPlaces: [],
    hasData: false,
    totalCount: 0,
    estimatedCount: 0,
    unestimatedCount: 0,
    totalFeeText: '',
    totalDurationText: '',
    chargingCount: 0,
    chargingDurationText: '',
    chargingFeeText: '',
    byVehicle: [],
    atlasPlaces: [],
    atlasPage: 1,
    atlasTotalPages: 1,
    atlasLitCount: 0,
    atlasTotalCount: 0,
    provinceLitNames: [],
    provinceLitCount: 0,
    provinceTotalCount: 34,
    provinceLitNamesText: '',
    provinceProgress: 0,
    atlasProgress: 0,
    atlasGold: false,
    streakBadge: false,
    parkingMaster: false
  },
  onShow() {
    const history = store.getHistoryRecords();
    const allRecords = history.concat(store.getActiveRecords());
    const atlas = buildAtlas(allRecords, store.getFavorites());
    const provinceAtlas = buildProvinceAtlas(allRecords);
    const feeSettings = store.getFeeSettings();
    const stats = buildStats(history, feeSettings);

    // buildStats 只给合计，这里按同一 recordFee 口径补已估/未估次数
    const monthCounts = {};
    const placeCounts = {};
    let estimatedCount = 0;
    let countedCount = 0;
    history.forEach((r) => {
      const ts = r.endedAt || r.createdAt;
      // 与 buildStats 同口径：时间无效的记录不计入任何统计，避免总数与按月合计对不上
      if (!monthKey(ts)) return;
      countedCount += 1;
      const estimated = recordFee(r, feeSettings) !== null;
      if (estimated) estimatedCount += 1;
      const mk = monthKey(ts);
      if (!monthCounts[mk]) monthCounts[mk] = { estimated: 0, unestimated: 0 };
      monthCounts[mk][estimated ? 'estimated' : 'unestimated'] += 1;
      const name = String(r.parkingName || r.locationName || '').trim() || '未命名停车场';
      if (!placeCounts[name]) placeCounts[name] = { estimated: 0, unestimated: 0 };
      placeCounts[name][estimated ? 'estimated' : 'unestimated'] += 1;
    });

    const totalMinutes = stats.months.reduce((sum, m) => sum + (m.minutes || 0), 0);
    const totalFee = Math.round(stats.months.reduce((sum, m) => sum + (m.fee || 0), 0) * 100) / 100;

    const chargingCount = stats.months.reduce((sum, m) => sum + (m.chargingCount || 0), 0);
    const chargingMinutesTotal = stats.months.reduce((sum, m) => sum + (m.chargingMinutes || 0), 0);
    const chargingFeeTotal = Math.round(stats.months.reduce((sum, m) => sum + (m.chargingFee || 0), 0) * 100) / 100;
    // 图鉴分页：保留 buildAtlas 的点亮在前、待点亮在后排序，只切当前页展示；
    // 刷新时保留当前页，数量变少时自动收回最后一页，不跳回第一页打扰查看。
    this._atlasAllPlaces = atlas.places.map((p) => Object.assign({}, p, {
      durationText: p.minutes < 1 ? '不足1分钟' : formatDuration(p.minutes * 60000),
      firstText: p.firstAt ? formatDate(p.firstAt) : '',
      lastText: p.lastAt ? formatDate(p.lastAt) : '',
      // 紧凑卡片日期行：首次与最近同日只显示一次，跨年两端都带年份，信息不丢
      dateRangeText: atlasDateRange(p.firstAt, p.lastAt)
    }));
    const atlasTotalPages = Math.max(1, Math.ceil(this._atlasAllPlaces.length / ATLAS_PAGE_SIZE));
    const atlasPage = Math.min(Math.max(1, this.data.atlasPage || 1), atlasTotalPages);
    this.setData({
      provinceLitNames: provinceAtlas.litNames,
      provinceLitCount: provinceAtlas.litCount,
      provinceTotalCount: provinceAtlas.totalCount,
      provinceLitNamesText: provinceAtlas.litNames.join('、'),
      provinceProgress: provinceAtlas.totalCount ? Math.round(provinceAtlas.litCount / provinceAtlas.totalCount * 100) : 0,
      atlasProgress: atlas.totalCount ? Math.round(atlas.litCount / atlas.totalCount * 100) : 0,
      atlasGold: eggs.atlasGold(atlas.litCount),
      streakBadge: eggs.streakInfo(allRecords).badge,
      parkingMaster: eggs.parkingMasterBadge(allRecords),
      atlasLitCount: atlas.litCount,
      atlasTotalCount: atlas.totalCount,
      atlasPage,
      atlasTotalPages,
      atlasPlaces: this._atlasAllPlaces.slice((atlasPage - 1) * ATLAS_PAGE_SIZE, atlasPage * ATLAS_PAGE_SIZE),
      chargingCount,
      chargingDurationText: chargingMinutesTotal < 1 ? '不足1分钟' : formatDuration(chargingMinutesTotal * 60000),
      chargingFeeText: chargingFeeTotal > 0 ? formatMoney(chargingFeeTotal) : '',
      byVehicle: (stats.byVehicle || []).map((v) => Object.assign({}, v, {
        durationText: v.minutes < 1 ? '不足1分钟' : formatDuration(v.minutes * 60000),
        chargingDurationText: v.chargingMinutes < 1 ? '不足1分钟' : formatDuration(v.chargingMinutes * 60000),
        chargingFeeText: v.chargingFee > 0 ? formatMoney(v.chargingFee) : ''
      })),
      hasData: stats.months.length > 0,
      totalCount: countedCount,
      estimatedCount,
      unestimatedCount: countedCount - estimatedCount,
      totalFeeText: estimatedCount ? formatMoney(totalFee) : '',
      totalDurationText: totalMinutes < 1 ? '不足1分钟' : formatDuration(totalMinutes * 60000),
      months: stats.months.map((m) => {
        const c = monthCounts[m.key] || { estimated: 0, unestimated: 0 };
        return Object.assign({}, m, {
          durationText: m.minutes < 1 ? '不足1分钟' : formatDuration(m.minutes * 60000),
          estimatedCount: c.estimated,
          unestimatedCount: c.unestimated,
          feeText: c.estimated ? formatMoney(m.fee) : '',
          chargingText: m.chargingCount ? m.chargingCount + ' 次 · ' + (m.chargingMinutes < 1 ? '不足1分钟' : formatDuration(m.chargingMinutes * 60000)) + (m.chargingFee > 0 ? ' · 充电费 ' + formatMoney(m.chargingFee) : '') : '',
          feeNote: c.unestimated
            ? '已估 ' + c.estimated + ' 次，未估算 ' + c.unestimated + ' 次未计入'
            : '已估 ' + c.estimated + ' 次'
        });
      }),
      topPlaces: stats.topPlaces.map((p) => {
        const c = placeCounts[p.name] || { estimated: 0, unestimated: 0 };
        return Object.assign({}, p, {
          estimatedCount: c.estimated,
          unestimatedCount: c.unestimated,
          feeText: c.estimated ? formatMoney(p.fee) : '',
          feeNote: c.unestimated ? '未估算 ' + c.unestimated + ' 次' : ''
        });
      })
    }, () => { renderChinaCanvas(this, '#provinceCanvas', provinceAtlas.litNames, true); });
  },
  applyAtlasPage(page) {
    const all = this._atlasAllPlaces || [];
    const totalPages = Math.max(1, Math.ceil(all.length / ATLAS_PAGE_SIZE));
    const nextPage = Math.min(Math.max(1, page || 1), totalPages);
    if (nextPage === this.data.atlasPage && totalPages === this.data.atlasTotalPages) return;
    this.setData({
      atlasPage: nextPage,
      atlasTotalPages: totalPages,
      atlasPlaces: all.slice((nextPage - 1) * ATLAS_PAGE_SIZE, nextPage * ATLAS_PAGE_SIZE)
    });
  },
  prevAtlasPage() {
    if (this.data.atlasPage <= 1) return;
    this.applyAtlasPage(this.data.atlasPage - 1);
  },
  nextAtlasPage() {
    if (this.data.atlasPage >= this.data.atlasTotalPages) return;
    this.applyAtlasPage(this.data.atlasPage + 1);
  },
  goParking() {
    wx.switchTab({ url: '/pages/index/index' });
  }
});
