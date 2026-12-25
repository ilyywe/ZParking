const config = require('../../config/index');
const store = require('../../utils/store');

Page({
  data: {
    appName: config.APP_NAME,
    appVersion: config.APP_VERSION,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    allFree: config.FIRST_RELEASE_ALL_FREE,
    premium: false,
    photoLimit: config.FREE_PHOTO_LIMIT,
    storageWarning: ''
  },

  onShow() {
    // 功能宣称与当前可用条件一致：照片上限等按当前开放状态显示
    const premium = config.SHOW_PREMIUM_FEATURES && store.isPremium();
    this.setData({
      premium,
      photoLimit: premium ? config.PREMIUM_PHOTO_LIMIT : config.FREE_PHOTO_LIMIT,
      storageWarning: store.getDataHealth().warning
    });
  },

  onShareAppMessage() {
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  }
});
