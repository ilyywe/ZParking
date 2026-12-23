const config = require('../../config/index');

Page({
  data: {
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES
  },

  onShareAppMessage() {
    return {
      title: 'MyParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  }
});
