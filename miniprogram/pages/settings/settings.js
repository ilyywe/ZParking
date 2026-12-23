const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { buildBackup, parseBackup } = require('../../utils/features');

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    feeForm: { freeMinutes: '30', hourlyFee: '5', capFee: '50' },
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0,
    importText: '',
    showImport: false
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    const fee = store.getFeeSettings();
    this.setData({
      premium,
      showPremiumFeatures,
      feeForm: {
        freeMinutes: String(fee.freeMinutes),
        hourlyFee: String(fee.hourlyFee),
        capFee: String(fee.capFee)
      },
      activeCount: store.getActiveRecords().length,
      historyCount: store.getHistoryRecords().length,
      vehicleCount: store.getVehicles().length,
      favoriteCount: store.getFavorites().length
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

  onFeeInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ['feeForm.' + field]: e.detail.value });
  },

  saveFeeSettings() {
    if (!this.data.premium) {
      this.unlock();
      return;
    }
    const f = this.data.feeForm;
    const freeMinutes = Math.max(0, Math.floor(Number(f.freeMinutes) || 0));
    const hourlyFee = Math.max(0, Number(f.hourlyFee) || 0);
    const capFee = Math.max(0, Number(f.capFee) || 0);
    store.saveFeeSettings({ freeMinutes, hourlyFee, capFee });
    this.refresh();
    wx.showToast({ title: '停车费规则已保存', icon: 'success' });
  },

  clearAllData() {
    wx.showModal({
      title: '清除全部本地数据',
      content: '将删除全部停车记录、历史记录、照片（含标注图）、车辆、常用停车场和停车费规则，无法恢复，确定清除吗？',
      confirmText: '全部清除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        const records = store.clearAllData();
        records.forEach((r) => photosUtil.removePhotoFiles(r.photos || []));
        this.refresh();
        wx.showToast({ title: '已清除', icon: 'success' });
      }
    });
  },

  exportBackup() {
    const backup = buildBackup({
      records: store.loadRecords(),
      vehicles: store.getVehicles(),
      favorites: store.getFavorites(),
      feeSettings: store.getFeeSettings()
    });
    const text = JSON.stringify(backup, null, 2);
    const filePath = wx.env.USER_DATA_PATH + '/zparking-backup.json';
    try {
      wx.getFileSystemManager().writeFileSync(filePath, text, 'utf8');
    } catch (e) {
      wx.showToast({ title: '备份文件生成失败', icon: 'none' });
      return;
    }
    if (wx.shareFileMessage) {
      wx.shareFileMessage({
        filePath,
        fileName: 'ZParking备份.json',
        fail: () => wx.showToast({ title: '已生成备份，可重新导出分享', icon: 'none' })
      });
    } else {
      wx.showToast({ title: '当前微信版本不支持分享文件', icon: 'none' });
    }
  },

  toggleImport() {
    this.setData({ showImport: !this.data.showImport });
  },

  onImportInput(e) {
    this.setData({ importText: e.detail.value });
  },

  importBackup() {
    const result = parseBackup(this.data.importText);
    if (!result.ok) {
      wx.showModal({ title: '导入失败', content: result.error, showCancel: false, confirmText: '知道了' });
      return;
    }
    const d = result.data;
    wx.showModal({
      title: '确认导入恢复',
      content: '将用备份覆盖当前全部数据：' + d.records.length + ' 条记录、' + d.vehicles.length + ' 辆车、' + d.favorites.length + ' 个常用停车场。照片不在备份内，导入后记录不带照片。确定导入吗？',
      confirmText: '确认导入',
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        store.loadRecords().forEach((r) => photosUtil.removePhotoFiles(r.photos || []));
        store.saveRecords(d.records);
        store.saveVehicles(d.vehicles);
        store.saveFavorites(d.favorites);
        if (d.feeSettings && Object.keys(d.feeSettings).length) store.saveFeeSettings(d.feeSettings);
        this.setData({ importText: '', showImport: false });
        this.refresh();
        wx.showToast({ title: '导入恢复成功', icon: 'success' });
      }
    });
  },

  goGarage() {
    wx.navigateTo({ url: '/pages/garage/garage' });
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  }
});
