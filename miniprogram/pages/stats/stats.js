const store = require('../../utils/store');
const { buildStats, recordFee, monthKey } = require('../../utils/stats');
const { formatDuration, formatMoney } = require('../../utils/time');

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
    byVehicle: []
  },
  onShow() {
    const history = store.getHistoryRecords();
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
    this.setData({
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
    });
  },
  goParking() {
    wx.switchTab({ url: '/pages/index/index' });
  }
});
