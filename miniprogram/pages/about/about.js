const config = require('../../config/index');

Page({
  data: {
    appName: config.APP_NAME,
    appVersion: config.APP_VERSION,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES
  },

  onShareAppMessage() {
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  }
});
