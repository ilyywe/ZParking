const store = require('../../utils/store');
const eggs = require('../../utils/eggs');

Page({
  data: {
    items: [],
    festivalItems: [],
    unlockedCount: 0,
    totalCount: 0,
    festivalUnlocked: 0,
    festivalTotal: 0,
    totalUnlocked: 0,
    totalAll: 0,
    progress: 0,
    allUnlocked: false,
    storageWarning: ''
  },

  onShow() {
    this.refresh();
  },

  refresh() {
    const atlas = eggs.buildEggAtlas(store.loadRecords(), store.getFavorites());
    this.setData(Object.assign({}, atlas, {
      allUnlocked: atlas.totalAll > 0 && atlas.totalUnlocked >= atlas.totalAll,
      storageWarning: store.getDataHealth().warning
    }));
  },

  onShareAppMessage() {
    return {
      title: 'ZParking 彩蛋图鉴：我已解锁 ' + this.data.totalUnlocked + ' / ' + this.data.totalAll + ' 个停车彩蛋',
      path: '/pages/index/index'
    };
  }
});
