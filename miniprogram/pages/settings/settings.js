const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const eggs = require('../../utils/eggs');

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    feeForm: { freeMinutes: '', hourlyFee: '', capFee: '' },
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0,
    placeCount: 0,
    feeDirty: false,
    feeLocked: false,
    feeEditing: false,
    backupHint: '',
    eggUnlocked: 0,
    eggTotal: 0,
    storageWarning: ''
  },
  _navBusy: false,
  _modalBusy: false,

  onShow() {
    // 跨 tab 清除/导入后，旧的未保存费率草稿失效，清掉脏表单按新数据回填
    const epoch = store.getDataEpoch();
    if (this._dataEpoch !== undefined && epoch !== this._dataEpoch && (this.data.feeDirty || this.data.feeEditing)) {
      this.setData({ feeDirty: false, feeEditing: false });
      wx.showToast({ title: '数据已更新，未保存的规则草稿已清除', icon: 'none' });
    }
    this._dataEpoch = epoch;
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
      // 已保存过全局规则且未解锁编辑：输入锁定，按钮显示“已设置全局规则”
      feeLocked: !(this.data.feeDirty || this.data.feeEditing) &&
        (fee.freeMinutes != null || fee.hourlyFee != null || fee.capFee != null),
      activeCount: store.getActiveRecords().length,
      historyCount: store.getHistoryRecords().length,
      ...(() => { const a = eggs.buildEggAtlas(store.loadRecords(), store.getFavorites());
        return { eggUnlocked: a.totalUnlocked, eggTotal: a.totalAll }; })(),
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

  onFeeInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ['feeForm.' + field]: e.detail.value, feeDirty: true, feeLocked: false, feeEditing: true });
  },

  onFeeButtonTap() {
    if (this.data.feeLocked) {
      // 已设置状态点击按钮解锁编辑，按钮变回“保存规则”
      this.setData({ feeLocked: false, feeEditing: true });
      return;
    }
    this.saveFeeSettings();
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
      wx.showToast({ title: '规则请填数字（封顶不填表示不封顶）', icon: 'none' });
      return;
    }
    // 只保存实际填写的项：免费时长留空=无免费时长，每小时留空=不估算，封顶留空=不封顶
    const settings = {};
    if (nums[0] !== null) settings.freeMinutes = Math.floor(nums[0]);
    if (nums[1] !== null) settings.hourlyFee = Math.round(nums[1] * 100) / 100;
    if (nums[2] !== null) settings.capFee = Math.round(nums[2] * 100) / 100;
    try { store.saveFeeSettings(settings); }
    catch (e) { wx.showToast({ title: (e && e.userMessage) || '保存失败，请重试', icon: 'none' }); return; }
    const allEmpty = raw.every((v) => v === '');
    this.setData({ feeDirty: false, feeEditing: false });
    this.refresh();
    wx.showToast({
      title: allEmpty ? '未设置全局规则，不填不算费' : '已保存全局规则',
      icon: allEmpty ? 'none' : 'success',
      duration: allEmpty ? 2200 : 1500
    });
  },

  clearAllData() {
    if (this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '清除全部本地数据',
      content: '将删除全部停车记录、历史记录、照片（含标注图和缴费码）、车辆、常用停车场、常用地点和停车费规则，无法恢复，确定清除吗？',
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
        this.setData({ feeDirty: false, feeEditing: false });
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
