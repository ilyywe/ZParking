const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { formatDateTime, formatDuration, calcFee, formatMoney } = require('../../utils/time');
const { filterHistory } = require('../../utils/features');

function decorate(r, feeSettings) {
  const hasLocation = r.latitude != null && r.longitude != null && isFinite(Number(r.latitude)) && isFinite(Number(r.longitude)) && Math.abs(Number(r.latitude)) <= 90 && Math.abs(Number(r.longitude)) <= 180;
  const parts = [];
  if (r.floor) parts.push(r.floor);
  if (r.area) parts.push(r.area);
  if (r.spot) parts.push(r.spot + '号车位');
  const hasFeeSnapshot = r.feeSnapshot !== null && r.feeSnapshot !== undefined && r.feeSnapshot !== '' && isFinite(Number(r.feeSnapshot)) && Number(r.feeSnapshot) >= 0;
  const fee = hasFeeSnapshot ? { fee: Number(r.feeSnapshot) } : calcFee(r.createdAt, r.endedAt || Date.now(), store.resolveFeeSettings(r, feeSettings));
  const hasDurationSnapshot = r.durationMinutesSnapshot !== null && r.durationMinutesSnapshot !== undefined && r.durationMinutesSnapshot !== '' && isFinite(Number(r.durationMinutesSnapshot)) && Number(r.durationMinutesSnapshot) >= 0;
  return Object.assign({}, r, {
    title: r.parkingName || r.locationName || '停车记录',
    spotText: parts.join(' · '),
    createdText: formatDateTime(r.createdAt),
    durationText: hasDurationSnapshot ? formatDuration(Number(r.durationMinutesSnapshot) * 60000) : formatDuration((r.endedAt || Date.now()) - r.createdAt),
    feeText: formatMoney(fee.fee),
    vehicleText: r.vehicleName ? r.vehicleName + (r.vehiclePlateTail ? ' · 车牌尾号 ' + r.vehiclePlateTail : '') + (r.vehicleColor ? ' · ' + r.vehicleColor : '') : '',
    hasLocation
  });
}

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    records: [],
    allRecords: [],
    activeRecords: [],
    keyword: ''
  },

  onShow() {
    this.refresh();
    this.stopTimer();
    this._timer = setInterval(() => this.refresh(), 30000);
  },

  onHide() { this.stopTimer(); },
  onUnload() { this.stopTimer(); },
  stopTimer() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    const feeSettings = store.getFeeSettings();
    const allRecords = premium
      ? store.getHistoryRecords().map((r) => decorate(r, feeSettings))
      : [];
    const keyword = allRecords.length ? this.data.keyword : '';
    // 未结束的当前停车也显示在历史页顶部，结束前一直可见
    const activeRecords = store.getActiveRecords().map((r) => decorate(r, feeSettings));
    this.setData({
      premium,
      showPremiumFeatures,
      activeRecords,
      allRecords,
      keyword,
      records: filterHistory(allRecords, keyword)
    });
  },

  onShareAppMessage() {
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  },

  onSearchInput(e) {
    const keyword = e.detail.value;
    this.setData({ keyword, records: filterHistory(this.data.allRecords, keyword) });
  },

  clearSearch() {
    this.setData({ keyword: '', records: this.data.allRecords });
  },

  goParking() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  goStats() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/stats/stats', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  unlock() {
    if (!config.SHOW_PREMIUM_FEATURES) return;
    ad.unlockPremium().then(() => this.refresh());
  },

  previewPhoto(e) {
    const url = e.currentTarget.dataset.url;
    const id = e.currentTarget.dataset.id;
    const record = this.data.records.concat(this.data.activeRecords).find((r) => r.id === id);
    const urls = (record && record.photos) || [];
    if (!url || !urls.length) return;
    wx.previewImage({ current: url, urls });
  },

  navigateTo(e) {
    const id = e.currentTarget.dataset.id;
    const r = this.data.records.concat(this.data.activeRecords).find((x) => x.id === id);
    if (!r || !r.hasLocation) {
      wx.showToast({ title: '这条记录没有定位信息', icon: 'none' });
      return;
    }
    wx.openLocation({
      latitude: r.latitude,
      longitude: r.longitude,
      name: r.parkingName || r.locationName || '停车位置',
      address: r.address || r.spotText || '',
      scale: 18,
      fail: () => wx.showToast({ title: '打开地图失败', icon: 'none' })
    });
  },

  deleteOne(e) {
    const id = e.currentTarget.dataset.id;
    const r = this.data.records.find((x) => x.id === id);
    if (!r) return;
    wx.showModal({
      title: '删除历史记录',
      content: '删除后这条历史记录和照片将无法恢复，确定删除吗？',
      confirmText: '删除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        store.deleteRecord(r.id);
        photosUtil.removeUnreferencedPhotoFiles(r.photos || [], store.loadRecords());
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      }
    });
  },

  clearAll() {
    if (!this.data.allRecords.length) return;
    wx.showModal({
      title: '清空历史记录',
      content: '将删除全部 ' + this.data.allRecords.length + ' 条历史记录和照片，无法恢复，确定清空吗？',
      confirmText: '清空',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        const historyPhotos = [];
        this.data.allRecords.forEach((r) => (r.photos || []).forEach((p) => historyPhotos.push(p)));
        store.saveRecords(store.loadRecords().filter((r) => r.status !== 'ended'));
        photosUtil.removeUnreferencedPhotoFiles(historyPhotos, store.loadRecords());
        this.refresh();
        wx.showToast({ title: '已清空', icon: 'success' });
      }
    });
  }
});
