const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { buildBackup, parseBackup } = require('../../utils/features');

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    feeForm: { freeMinutes: '', hourlyFee: '', capFee: '' },
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0,
    importText: '',
    showImport: false,
    feeDirty: false
  },
  _navBusy: false,
  _exportBusy: false,
  _modalBusy: false,

  onShow() {
    this.refresh();
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    const fee = store.getSavedFeeSettings();
    this.setData({
      premium,
      showPremiumFeatures,
      feeForm: this.data.feeDirty ? this.data.feeForm : {
        freeMinutes: fee.freeMinutes == null ? '' : String(fee.freeMinutes),
        hourlyFee: fee.hourlyFee == null ? '' : String(fee.hourlyFee),
        capFee: fee.capFee == null ? '' : String(fee.capFee)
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
    this.setData({ ['feeForm.' + field]: e.detail.value, feeDirty: true });
  },

  saveFeeSettings() {
    if (!this.data.premium) {
      this.unlock();
      return;
    }
    const f = this.data.feeForm;
    const raw = [f.freeMinutes, f.hourlyFee, f.capFee].map((v) => String(v == null ? '' : v).trim());
    const nums = raw.map((v) => (v === '' ? null : Number(v)));
    if (nums.some((n) => n !== null && (!isFinite(n) || n < 0 || n > 100000))) {
      wx.showToast({ title: '规则请填数字，留空按默认（封顶填0表示不封顶）', icon: 'none' });
      return;
    }
    // 留空不保存该项，计算时按默认 30/5/50；输入框保持空白只显示占位提示
    const settings = {};
    if (nums[0] !== null) settings.freeMinutes = Math.floor(nums[0]);
    if (nums[1] !== null) settings.hourlyFee = Math.round(nums[1] * 100) / 100;
    if (nums[2] !== null) settings.capFee = Math.round(nums[2] * 100) / 100;
    try { store.saveFeeSettings(settings); }
    catch (e) { wx.showToast({ title: '保存失败，请重试', icon: 'none' }); return; }
    this.setData({ feeDirty: false });
    this.refresh();
    wx.showToast({ title: '停车费规则已保存', icon: 'success' });
  },

  clearAllData() {
    if (this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '清除全部本地数据',
      content: '将删除全部停车记录、历史记录、照片（含标注图）、车辆、常用停车场和停车费规则，无法恢复，确定清除吗？',
      confirmText: '全部清除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        const records = store.clearAllData();
        const allPhotos = [];
        records.forEach((r) => (r.photos || []).forEach((p) => allPhotos.push(p)));
        photosUtil.removePhotoFiles(allPhotos);
        try { wx.getFileSystemManager().unlinkSync(wx.env.USER_DATA_PATH + '/zparking-backup.json'); } catch (e) {}
        this.setData({ importText: '', showImport: false, feeDirty: false });
        this.refresh();
        wx.showToast({ title: '已清除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  exportBackup() {
    if (this._exportBusy) return;
    this._exportBusy = true;
    const backup = buildBackup({
      records: store.loadRecords(),
      vehicles: store.getVehicles(),
      favorites: store.getFavorites(),
      feeSettings: store.getSavedFeeSettings()
    });
    const text = JSON.stringify(backup, null, 2);
    const filePath = wx.env.USER_DATA_PATH + '/zparking-backup.json';
    try {
      wx.getFileSystemManager().writeFileSync(filePath, text, 'utf8');
    } catch (e) {
      this._exportBusy = false;
      wx.showToast({ title: '备份文件生成失败', icon: 'none' });
      return;
    }
    if (wx.shareFileMessage) {
      wx.shareFileMessage({
        filePath,
        fileName: 'ZParking备份.json',
        success: () => { this._exportBusy = false; },
        fail: (err) => {
          this._exportBusy = false;
          if (String((err && err.errMsg) || '').indexOf('cancel') < 0) {
            wx.showToast({ title: '分享备份失败，可重新导出', icon: 'none' });
          }
        }
      });
    } else {
      this._exportBusy = false;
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
      content: '将用备份覆盖当前全部数据：' + d.records.length + ' 条记录、' + d.vehicles.length + ' 辆车、' + d.favorites.length + ' 个常用停车场。' +
        (result.dropped ? '备份中有 ' + result.dropped + ' 条无效数据将被跳过。' : '') +
        '照片不在备份内，导入后记录不带照片。确定导入吗？',
      confirmText: '确认导入',
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        const old = {
          records: store.loadRecords(), vehicles: store.getVehicles(),
          favorites: store.getFavorites(), feeSettings: store.getSavedFeeSettings()
        };
        try {
          store.saveRecords(d.records);
          store.saveVehicles(d.vehicles);
          store.saveFavorites(d.favorites);
          store.saveFeeSettings(d.feeSettings || {});
        } catch (e) {
          try {
            store.saveRecords(old.records); store.saveVehicles(old.vehicles);
            store.saveFavorites(old.favorites); store.saveFeeSettings(old.feeSettings);
          } catch (e2) {}
          wx.showToast({ title: '导入失败，已保留原数据', icon: 'none' });
          return;
        }
        const oldPhotos = [];
        old.records.forEach((r) => (r.photos || []).forEach((p) => oldPhotos.push(p)));
        photosUtil.removeUnreferencedPhotoFiles(oldPhotos, store.loadRecords());
        this.setData({ importText: '', showImport: false, feeDirty: false });
        this.refresh();
        wx.showToast({ title: '导入恢复成功', icon: 'success' });
      }
    });
  },

  goGarage() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/garage/garage', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  goAbout() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/about/about', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  }
});
