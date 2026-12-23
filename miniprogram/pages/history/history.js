const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const geo = require('../../utils/geo');
const { formatDateTime, formatDuration, calcFee, formatMoney } = require('../../utils/time');
const { filterHistory, spotDisplayText, separateNoteText } = require('../../utils/features');
const { recordFee } = require('../../utils/stats');

/** 标注图标识：文件名带 _annotated 标记，或记录 annotatedPhotos 列表命中（旧标注图靠后者）。 */
function isAnnotatedPhoto(record, photoPath) {
  if (!photoPath) return false;
  if (/_annotated\.[a-zA-Z0-9]+(\?.*)?$/.test(String(photoPath))) return true;
  return Array.isArray(record && record.annotatedPhotos) && record.annotatedPhotos.indexOf(photoPath) >= 0;
}

function decorate(r, feeSettings) {
  const hasLocation = geo.isValidLocation(r.latitude, r.longitude);
  const ended = r.status === 'ended';
  const chargeType = store.effectiveChargeType(r);
  // 费用口径与统计页统一（utils/stats.recordFee）：免费按 ¥0 已估，
  // 收费有快照用快照、无快照按规则估算，未填每小时/未选收费类型为未估算。
  // 正在停车尚未结束，按当前时刻实时估算（口径同找车页）。
  let feeValue = null;
  if (ended) {
    feeValue = recordFee(r, feeSettings);
  } else if (chargeType === 'paid') {
    feeValue = calcFee(r.createdAt, Date.now(), store.resolveFeeSettings(r, feeSettings)).fee;
  }
  const feeEstimated = feeValue !== null && feeValue !== undefined;
  const hasDurationSnapshot = r.durationMinutesSnapshot !== null && r.durationMinutesSnapshot !== undefined && r.durationMinutesSnapshot !== '' && isFinite(Number(r.durationMinutesSnapshot)) && Number(r.durationMinutesSnapshot) >= 0;
  const durationMinutes = hasDurationSnapshot
    ? Number(r.durationMinutesSnapshot)
    : Math.max(0, Math.floor(((r.endedAt || Date.now()) - r.createdAt) / 60000));
  return Object.assign({}, r, {
    title: r.parkingName || r.locationName || '停车记录',
    spotText: spotDisplayText(r),
    noteText: separateNoteText(r),
    createdText: formatDateTime(r.createdAt),
    endedText: ended && r.endedAt ? formatDateTime(r.endedAt) : '',
    durationText: ended && durationMinutes < 1 ? '不足1分钟' : formatDuration(durationMinutes * 60000),
    // 已结束记录始终显示费用行：已估显示金额，未估明确标注（与统计页一致）
    feeEstimated,
    feeText: feeEstimated ? formatMoney(feeValue) : (ended || chargeType === 'paid' ? '未估算' : ''),
    chargeText: chargeType === 'free' ? '免费停车' : chargeType === 'paid' ? '收费停车' : '',
    vehicleText: r.vehicleName ? r.vehicleName + (r.vehiclePlateTail ? ' · 车牌尾号 ' + r.vehiclePlateTail : '') + (r.vehicleColor ? ' · ' + r.vehicleColor : '') : '',
    photoItems: (r.photos || []).map((photo) => ({ path: photo, annotated: isAnnotatedPhoto(r, photo) })),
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
    filteredActiveRecords: [],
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
    // 未结束的当前停车也显示在历史页顶部，结束前一直可见；搜索同时覆盖正在停车
    const activeRecords = store.getActiveRecords().map((r) => decorate(r, feeSettings));
    const keyword = (allRecords.length || activeRecords.length) ? this.data.keyword : '';
    this.setData({
      premium,
      showPremiumFeatures,
      activeRecords,
      filteredActiveRecords: filterHistory(activeRecords, keyword),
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
    this.setData({
      keyword,
      records: filterHistory(this.data.allRecords, keyword),
      filteredActiveRecords: filterHistory(this.data.activeRecords, keyword)
    });
  },

  clearSearch() {
    this.setData({ keyword: '', records: this.data.allRecords, filteredActiveRecords: this.data.activeRecords });
  },

  /** 正在停车点击进入对应记录的一键找车（传记录 ID，多车不串）。 */
  goFindCar(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : '';
    if (!id || this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({
      url: '/pages/findcar/findcar?id=' + encodeURIComponent(id),
      fail: () => wx.showToast({ title: '打开找车页失败，请重试', icon: 'none' }),
      complete: () => { setTimeout(() => { this._navBusy = false; }, 600); }
    });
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
        photosUtil.cleanupOrphanPhotoFiles(store.loadRecords());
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
        photosUtil.cleanupOrphanPhotoFiles(store.loadRecords());
        this.refresh();
        wx.showToast({ title: '已清空', icon: 'success' });
      }
    });
  }
});
