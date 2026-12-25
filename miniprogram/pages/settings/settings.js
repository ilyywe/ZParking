const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0,
    placeCount: 0,
    backupHint: '',
    storageWarning: ''
  },
  _navBusy: false,
  _modalBusy: false,

  onShow() {
    this.refresh();
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    this.setData({
      premium,
      showPremiumFeatures,
      activeCount: store.getActiveRecords().length,
      historyCount: store.getHistoryRecords().length,
      vehicleCount: store.getVehicles().length,
      favoriteCount: store.getFavorites().length,
      placeCount: store.getPlaces().length,
      storageWarning: store.getDataHealth().warning,
      backupHint: (() => {
        const total = store.getActiveRecords().length + store.getHistoryRecords().length;
        if (!total) return '';
        let last = 0;
        last = store.getLastBackupAt();
        if (!last) return '还没有导出过备份，换机或清数据会丢记录，建议先备份一次。';
        const days = Math.floor((Date.now() - last) / 86400000);
        return days >= 30 ? '上次备份已超过30天，建议再导出一次。' : '';
      })()
    });
  },

  onShareAppMessage() {
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  },

  unlock() {
    if (config.FIRST_RELEASE_ALL_FREE || !config.SHOW_PREMIUM_FEATURES) return;
    ad.unlockPremium().then(() => this.refresh());
  },

  clearAllData() {
    if (this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '清除全部本地数据',
      content: '将删除全部停车记录、历史记录、照片（含标注图和缴费码）、车辆、常用停车场、常用地点，无法恢复，确定清除吗？',
      confirmText: '全部清除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        let records;
        try { records = store.clearAllData(); }
        catch (e) { wx.showToast({ title: (e && e.userMessage) || '清除失败，请重试', icon: 'none' }); return; }
        this._dataEpoch = store.getDataEpoch();
        const allPhotos = [];
        records.forEach((r) => (r.photos || []).forEach((p) => allPhotos.push(p)));
        photosUtil.removePhotoFiles(allPhotos);
        // 全部清除已确认：扫描照片目录删光残留孤儿文件（含未登记的标注图）
        photosUtil.cleanupOrphanPhotoFiles([], { allowEmpty: true });
        photosUtil.cleanupOrphanPayQrFiles([], { allowEmpty: true });
        try { wx.getFileSystemManager().unlinkSync(wx.env.USER_DATA_PATH + '/zparking-backup.json'); } catch (e) {}
        this.refresh();
        wx.showToast({ title: '已清除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  goBackup() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/backup/backup', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  goGarage() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/garage/garage', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  goEggs() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/eggs/eggs', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  goAbout() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/about/about', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  }
});
