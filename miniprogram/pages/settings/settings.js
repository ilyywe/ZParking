const config = require('../../config/index');
const store = require('../../utils/store');
const eggs = require('../../utils/eggs');
const photosUtil = require('../../utils/photos');

Page({
  data: {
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
    this._navBusy = false; // 从子页面返回后解除导航防重，避免按钮被锁住
    this.refresh();
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    this.setData({
      showPremiumFeatures,
      activeCount: store.getActiveRecords().length,
      historyCount: store.getHistoryRecords().length,
      vehicleCount: store.getVehicles().length,
      favoriteCount: store.getFavorites().length,
      placeCount: store.getPlaces().length,
      storageWarning: store.getDataHealth().warning,
      backupHint: (() => {
        // 备份提醒纳入全部可备份数据：只有车辆/停车场/地点/徽章时同样提醒
        const badgeCount = Object.keys((eggs.exportState() || {}).seen || {}).length;
        const total = store.getActiveRecords().length + store.getHistoryRecords().length +
          store.getVehicles().length + store.getFavorites().length + store.getPlaces().length + badgeCount;
        if (!total) return '';
        const last = store.getLastBackupAt();
        if (!last) return '还没有导出过备份，换机或清数据会丢这些数据，建议先备份一次。';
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

  clearAllData() {
    if (this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '清除全部本地数据',
      content: '将删除全部停车记录、历史记录、照片（含标注图和离场缴费码）、车辆、常用停车场、常用地点、彩蛋徽章与图鉴进度、备份提醒记录和已导出的备份文件，无法恢复，确定清除吗？建议先导出备份。',
      confirmText: '全部清除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        let records;
        try { records = store.clearAllData(); }
        catch (e) {
          // 清除中途失败可能已删掉一部分：刷新计数并明说，不要假装什么都没删
          this.refresh();
          wx.showModal({
            title: '清除未完全成功',
            content: '清除中途失败，部分数据可能已经被删除，页面计数已刷新为当前剩余数据。可以再点一次「清除全部本地数据」重试。',
            showCancel: false, confirmText: '知道了'
          });
          return;
        }
        this._dataEpoch = store.getDataEpoch();
        const allPhotos = [];
        records.forEach((r) => (r.photos || []).forEach((p) => allPhotos.push(p)));
        photosUtil.removePhotoFiles(allPhotos);
        // 全部清除已确认：扫描照片目录删光残留孤儿文件（含未登记的标注图）
        photosUtil.cleanupOrphanPhotoFiles([], { allowEmpty: true, force: true });
        photosUtil.cleanupOrphanPayQrFiles([], { allowEmpty: true, force: true });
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
