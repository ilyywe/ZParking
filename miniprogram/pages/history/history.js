const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const geo = require('../../utils/geo');
const { formatDateTime, formatDuration, calcFee, formatMoney } = require('../../utils/time');
const { filterHistory, spotDisplayText, chargingInfo } = require('../../utils/features');
const { recordFee } = require('../../utils/stats');
const eggs = require('../../utils/eggs');

const PAGE_SIZE = 10;

/** 标注图标识：文件名带 _annotated 标记，或记录 annotatedPhotos 列表命中（旧标注图靠后者）。 */
function isAnnotatedPhoto(record, photoPath) {
  if (!photoPath) return false;
  if (/_annotated\.[a-zA-Z0-9]+(\?.*)?$/.test(String(photoPath))) return true;
  return Array.isArray(record && record.annotatedPhotos) && record.annotatedPhotos.indexOf(photoPath) >= 0;
}

function decorate(r) {
  const hasLocation = geo.isValidLocation(r.latitude, r.longitude);
  const ended = r.status === 'ended';
  const chargeType = store.effectiveChargeType(r);
  // 费用口径与统计页统一（utils/stats.recordFee）：免费按 ¥0 已估，
  // 收费只按保存时锁定的费率快照估算，无快照、未填每小时或未选收费类型为未估算。
  // 正在停车尚未结束，按当前时刻实时估算（口径同找车页）。
  let feeValue = null;
  if (ended) {
    feeValue = recordFee(r);
  } else if (chargeType === 'paid') {
    feeValue = calcFee(r.createdAt, Date.now(), store.resolveFeeSettings(r)).fee;
  }
  const feeEstimated = feeValue !== null && feeValue !== undefined;
  const hasDurationSnapshot = r.durationMinutesSnapshot !== null && r.durationMinutesSnapshot !== undefined && r.durationMinutesSnapshot !== '' && isFinite(Number(r.durationMinutesSnapshot)) && Number(r.durationMinutesSnapshot) >= 0;
  const durationMinutes = hasDurationSnapshot
    ? Number(r.durationMinutesSnapshot)
    : Math.max(0, Math.floor(((r.endedAt || Date.now()) - r.createdAt) / 60000));
  return Object.assign({}, r, {
    title: r.parkingName || r.locationName || '停车记录',
    spotText: spotDisplayText(r),
    createdText: formatDateTime(r.createdAt),
    endedText: ended && r.endedAt ? formatDateTime(r.endedAt) : '',
    durationText: ended && durationMinutes < 1 ? '不足1分钟' : formatDuration(durationMinutes * 60000),
    // 已结束记录始终显示费用行：已估显示金额，未估明确标注（与统计页一致）
    feeEstimated,
    feeText: feeEstimated ? formatMoney(feeValue) : (ended || chargeType === 'paid' ? '未估算' : ''),
    chargeText: chargeType === 'free' ? '免费停车' : chargeType === 'paid' ? '收费停车' : '',
    chargingText: chargingInfo(r).text,
    chargingFeeText: chargingInfo(r).chargingFeeText,
    crossYearText: eggs.crossYearText(r),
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
    filteredRecords: [],
    allRecords: [],
    activeRecords: [],
    filteredActiveRecords: [],
    keyword: '',
    hasKeyword: false,
    page: 1,
    totalPages: 1,
    totalCount: 0,
    expandedIds: {},
    activeExpandedIds: {},
    storageWarning: ''
  },

  onShareTimeline() {
    // 菜单转发朋友圈只发通用入口，不带记录/坐标等页面参数
    return { title: 'ZParking：停好车记一下，找车不迷路', query: '' };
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
    const allRecords = premium
      ? store.getHistoryRecords().map((r) => decorate(r))
      : [];
    // 未结束的当前停车也显示在历史页顶部，结束前一直可见；搜索同时覆盖正在停车
    const activeRecords = store.getActiveRecords().map((r) => decorate(r));
    // 搜索词存内部字段：定时 refresh 不回写 input 的 value，避免打字/拼音组词被打断
    let keyword = this._keyword != null ? this._keyword : this.data.keyword;
    const syncKeyword = !(allRecords.length || activeRecords.length) && !!keyword;
    if (syncKeyword) { keyword = ''; this._keyword = ''; }
    const filteredRecords = filterHistory(allRecords, keyword);
    const totalPages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
    const page = Math.min(Math.max(1, this.data.page || 1), totalPages);
    this.setData(Object.assign({
      premium,
      showPremiumFeatures,
      activeRecords,
      filteredActiveRecords: this.withActiveExpanded(filterHistory(activeRecords, keyword)),
      allRecords,
      hasKeyword: !!keyword,
      filteredRecords,
      totalCount: filteredRecords.length,
      totalPages,
      page,
      records: this.pageSlice(filteredRecords, page),
      storageWarning: store.getDataHealth().warning
    }, syncKeyword ? { keyword: '' } : {}));
  },

  /** 当前页记录（每页 10 条），并带上折叠展开状态。 */
  pageSlice(filteredRecords, page) {
    const start = (page - 1) * PAGE_SIZE;
    return filteredRecords.slice(start, start + PAGE_SIZE).map((r) =>
      Object.assign({}, r, { expanded: !!this.data.expandedIds[r.id] }));
  },

  /** 正在停车与历史记录一样默认折叠，轻点展开。 */
  withActiveExpanded(list) {
    return list.map((r) =>
      Object.assign({}, r, { expanded: !!this.data.activeExpandedIds[r.id] }));
  },

  /** 搜索/分页变化后统一刷新列表状态。keyword 只存内部，不回写 input（清除时才同步）。 */
  applyList(keyword, page, syncKeyword) {
    this._keyword = keyword || '';
    const filteredRecords = filterHistory(this.data.allRecords, this._keyword);
    const totalPages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
    const nextPage = Math.min(Math.max(1, page || 1), totalPages);
    this.setData(Object.assign({
      hasKeyword: !!this._keyword,
      filteredRecords,
      totalCount: filteredRecords.length,
      totalPages,
      page: nextPage,
      records: this.pageSlice(filteredRecords, nextPage),
      filteredActiveRecords: this.withActiveExpanded(filterHistory(this.data.activeRecords, this._keyword))
    }, syncKeyword ? { keyword: this._keyword } : {}));
  },

  /** 轻点标题展开/收起一条历史记录。 */
  toggleRecord(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const expandedIds = Object.assign({}, this.data.expandedIds);
    expandedIds[id] = !expandedIds[id];
    this.setData({
      expandedIds,
      records: this.data.records.map((r) =>
        r.id === id ? Object.assign({}, r, { expanded: !!expandedIds[id] }) : r)
    });
  },

  toggleActive(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const activeExpandedIds = Object.assign({}, this.data.activeExpandedIds);
    activeExpandedIds[id] = !activeExpandedIds[id];
    this.setData({
      activeExpandedIds,
      filteredActiveRecords: this.data.filteredActiveRecords.map((r) =>
        r.id === id ? Object.assign({}, r, { expanded: !!activeExpandedIds[id] }) : r)
    });
  },

  prevPage() {
    if (this.data.page <= 1) return;
    this.applyList(this._keyword || '', this.data.page - 1);
    this.scrollToHistoryAnchor();
  },

  nextPage() {
    if (this.data.page >= this.data.totalPages) return;
    this.applyList(this._keyword || '', this.data.page + 1);
    this.scrollToHistoryAnchor();
  },

  /** 翻页后滚到历史列表顶部锚点，不跳回页面最顶（搜索框/正在停车处）。 */
  scrollToHistoryAnchor() {
    wx.pageScrollTo({
      selector: '#historyListAnchor',
      duration: 200,
      fail: () => wx.pageScrollTo({ scrollTop: 0, duration: 200 })
    });
  },

  onShareAppMessage() {
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  },

  onSearchInput(e) {
    // 搜索后重置到第一页并恢复默认折叠（正在停车和历史都收起）
    this.setData({ expandedIds: {}, activeExpandedIds: {} }, () => {
      this.applyList(e.detail.value, 1);
    });
  },

  clearSearch() {
    this.setData({ expandedIds: {}, activeExpandedIds: {} }, () => {
      this.applyList('', 1, true);
    });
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
    if (config.FIRST_RELEASE_ALL_FREE) {
      wx.showToast({ title: '当前版本高级功能已全部开放', icon: 'none' });
      this.refresh();
      return;
    }
    if (!config.SHOW_PREMIUM_FEATURES) {
      wx.showToast({ title: '该功能暂未开放', icon: 'none' });
      return;
    }
    ad.unlockPremium().then(() => this.refresh());
  },

  previewPhoto(e) {
    if (this._previewBusy) return;
    const url = e.currentTarget.dataset.url;
    const id = e.currentTarget.dataset.id;
    const record = this.data.filteredRecords.concat(this.data.activeRecords).find((r) => r.id === id);
    const urls = (record && record.photos) || [];
    if (!url || !urls.length || urls.indexOf(url) < 0) return;
    this._previewBusy = true;
    wx.previewImage({
      current: url, urls,
      complete: () => { setTimeout(() => { this._previewBusy = false; }, 400); }
    });
  },

  navigateTo(e) {
    if (this._openLocBusy) return;
    const id = e.currentTarget.dataset.id;
    const r = this.data.filteredRecords.concat(this.data.activeRecords).find((x) => x.id === id);
    if (!r || !r.hasLocation) {
      wx.showToast({ title: '这条记录没有定位信息', icon: 'none' });
      return;
    }
    this._openLocBusy = true;
    wx.openLocation({
      latitude: r.latitude,
      longitude: r.longitude,
      name: r.parkingName || r.locationName || '停车位置',
      address: r.address || r.spotText || '',
      scale: 18,
      fail: () => wx.showToast({ title: '打开地图失败', icon: 'none' }),
      complete: () => { setTimeout(() => { this._openLocBusy = false; }, 500); }
    });
  },

  deleteOne(e) {
    if (this._modalBusy) return;
    const id = e.currentTarget.dataset.id;
    const r = this.data.filteredRecords.find((x) => x.id === id);
    if (!r) return;
    this._modalBusy = true;
    wx.showModal({
      title: '删除历史记录',
      content: '删除后这条历史记录和照片将无法恢复，确定删除吗？',
      confirmText: '删除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        let removed = false;
        try {
          removed = store.deleteRecord(r.id);
        } catch (err) {
          wx.showToast({ title: (err && err.userMessage) || '删除失败，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (!removed) {
          wx.showToast({ title: '记录已不存在，请刷新后重试', icon: 'none' });
          this.refresh();
          return;
        }
        photosUtil.removeUnreferencedPhotoFiles(r.photos || [], store.loadRecords());
        photosUtil.cleanupOrphanPhotoFiles(store.loadRecords());
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  clearAll() {
    if (this._modalBusy || !this.data.allRecords.length) return;
    this._modalBusy = true;
    wx.showModal({
      title: '清空历史记录',
      content: '将删除全部 ' + this.data.allRecords.length + ' 条历史记录和照片，无法恢复，确定清空吗？',
      confirmText: '清空',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        const historyPhotos = [];
        this.data.allRecords.forEach((r) => (r.photos || []).forEach((p) => historyPhotos.push(p)));
        try {
          store.saveRecords(store.loadRecords().filter((r) => r.status !== 'ended'));
        } catch (err) {
          wx.showToast({ title: (err && err.userMessage) || '清空失败，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        photosUtil.removeUnreferencedPhotoFiles(historyPhotos, store.loadRecords());
        photosUtil.cleanupOrphanPhotoFiles(store.loadRecords());
        this.refresh();
        wx.showToast({ title: '已清空', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  }
});
