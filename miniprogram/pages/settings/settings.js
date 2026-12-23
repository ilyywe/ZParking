const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { formatDate } = require('../../utils/time');

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    premiumStatusText: '',
    testMode: config.AD_TEST_MODE,
    adConfigured: ad.isAdConfigured(),
    firstRelease: config.FIRST_RELEASE_ALL_FREE,
    unlockDays: config.UNLOCK_DAYS,
    feeForm: { freeMinutes: '30', hourlyFee: '5', capFee: '50' },
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0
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
      premiumStatusText: config.FIRST_RELEASE_ALL_FREE
        ? '高级功能已全部开放'
        : premium ? '已解锁至 ' + formatDate(store.getUnlockUntil()) : '',
      adConfigured: ad.isAdConfigured(),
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
      title: 'MyParking：停好车记一下，找车不迷路',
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

  goGarage() {
    wx.navigateTo({ url: '/pages/garage/garage' });
  },

  goStats() {
    wx.navigateTo({ url: '/pages/stats/stats' });
  },

  goAbout() {
    wx.navigateTo({ url: '/pages/about/about' });
  }
});
