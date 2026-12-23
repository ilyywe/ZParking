const config = require('../../config/index');

Page({
  data: {
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    allFeaturesOpen: config.FIRST_RELEASE_ALL_FREE
  },

  onShareAppMessage() {
    return {
      title: 'MyParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  }
});
