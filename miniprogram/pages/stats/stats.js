const store = require('../../utils/store');
const { buildStats } = require('../../utils/stats');
const { formatDuration, formatMoney } = require('../../utils/time');

Page({
  data: { months: [], topPlaces: [], hasData: false },
  onShow() {
    const stats = buildStats(store.getHistoryRecords(), store.getFeeSettings());
    this.setData({
      hasData: stats.months.length > 0,
      months: stats.months.map((m) => Object.assign({}, m, {
        durationText: formatDuration(m.minutes * 60000),
        feeText: formatMoney(m.fee)
      })),
      topPlaces: stats.topPlaces.map((p) => Object.assign({}, p, { feeText: formatMoney(p.fee) }))
    });
  },
  goParking() {
    wx.switchTab({ url: '/pages/index/index' });
  }
});
