const { parseShareQuery } = require('../../utils/features');
const { formatDateTime, formatDuration } = require('../../utils/time');

Page({
  data: { info: null, createdText: '', durationText: '' },

  onLoad(options) {
    const info = parseShareQuery(options);
    this.setData({
      info,
      createdText: info.createdAt ? formatDateTime(info.createdAt) : '',
      durationText: info.createdAt ? formatDuration(Date.now() - info.createdAt) : ''
    });
  },

  navigateToCar() {
    const info = this.data.info;
    if (!info || !info.hasLocation) {
      wx.showToast({ title: '这条分享没有定位，请按楼层/车位号找车', icon: 'none' });
      return;
    }
    wx.openLocation({
      latitude: info.latitude,
      longitude: info.longitude,
      name: info.parkingName || '停车位置',
      address: info.address || info.spotText || '',
      scale: 18,
      fail: () => wx.showToast({ title: '打开地图失败', icon: 'none' })
    });
  },

  goHome() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  onShareAppMessage() {
    const info = this.data.info || {};
    const { buildShareQuery } = require('../../utils/features');
    return {
      title: '停车位置：' + (info.parkingName || '') + (info.spotText ? ' ' + info.spotText : ''),
      path: '/pages/shared/shared?' + buildShareQuery({
        parkingName: info.parkingName, floor: info.floor, area: info.area,
        spot: info.spot, note: info.note, createdAt: info.createdAt,
        latitude: info.latitude, longitude: info.longitude, address: info.address
      })
    };
  }
});
