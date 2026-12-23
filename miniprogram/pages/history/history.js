const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { formatDateTime, formatDuration, calcFee, formatMoney } = require('../../utils/time');
const { filterHistory } = require('../../utils/features');

function decorate(r, feeSettings) {
  const hasLocation = typeof r.latitude === 'number' && typeof r.longitude === 'number';
  const parts = [];
  if (r.floor) parts.push(r.floor);
  if (r.area) parts.push(r.area);
  if (r.spot) parts.push(r.spot + '号车位');
  const hasFeeSnapshot = r.feeSnapshot !== null && r.feeSnapshot !== undefined && r.feeSnapshot !== '' && isFinite(Number(r.feeSnapshot));
  const fee = hasFeeSnapshot ? { fee: Number(r.feeSnapshot) } : calcFee(r.createdAt, r.endedAt || Date.now(), feeSettings);
  const hasDurationSnapshot = r.durationMinutesSnapshot !== null && r.durationMinutesSnapshot !== undefined && r.durationMinutesSnapshot !== '' && isFinite(Number(r.durationMinutesSnapshot));
  return Object.assign({}, r, {
    title: r.parkingName || r.locationName || '停车记录',
    spotText: parts.join(' · '),
    createdText: formatDateTime(r.createdAt),
    endedText: formatDateTime(r.endedAt),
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
    keyword: ''
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    const feeSettings = store.getFeeSettings();
    const allRecords = premium
      ? store.getHistoryRecords().map((r) => decorate(r, feeSettings))
      : [];
    this.setData({
      premium,
      showPremiumFeatures,
      allRecords,
      records: filterHistory(allRecords, this.data.keyword)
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
    wx.navigateTo({ url: '/pages/stats/stats' });
  },

  unlock() {
    if (!config.SHOW_PREMIUM_FEATURES) return;
    ad.unlockPremium().then(() => this.refresh());
  },

  previewPhoto(e) {
    const url = e.currentTarget.dataset.url;
    const id = e.currentTarget.dataset.id;
    const record = this.data.records.find((r) => r.id === id);
    const urls = (record && record.photos) || [];
    if (!url || !urls.length) return;
    wx.previewImage({ current: url, urls });
  },

  navigateTo(e) {
    const id = e.currentTarget.dataset.id;
    const r = this.data.records.find((x) => x.id === id);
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
        photosUtil.removePhotoFiles(r.photos || []);
        store.deleteRecord(r.id);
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
        this.data.allRecords.forEach((r) => {
          photosUtil.removePhotoFiles(r.photos || []);
          store.deleteRecord(r.id);
        });
        this.refresh();
        wx.showToast({ title: '已清空', icon: 'success' });
      }
    });
  }
});
