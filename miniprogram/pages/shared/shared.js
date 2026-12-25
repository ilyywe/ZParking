const { parseShareQuery, buildShareQuery } = require('../../utils/features');
const { formatDateTime, formatDuration } = require('../../utils/time');

// 分享超过这个时长视为过期：车很可能已经开走，必须强提示先确认
const SHARE_EXPIRE_MS = 12 * 60 * 60 * 1000;
// 没有分享生成时间的旧分享，按停车开始时间超过一天强提示
const LEGACY_EXPIRE_MS = 24 * 60 * 60 * 1000;

function parseSharedAt(raw) {
  const n = Number(raw);
  if (!isFinite(n) || n <= 946684800000 || n > Date.now() + 86400000) return null;
  return n;
}

Page({
  data: {
    info: null,
    createdText: '',
    durationText: '',
    markers: [],
    sharedAtText: '',
    shareExpired: false,
    shareExpireText: '',
    shareTimeUnknown: false,
    shareConfirmVisible: false,
    isEmptyShare: false
  },

  _timer: null,
  _sharedAt: null,

  onLoad(options) {
    const info = parseShareQuery(options);
    this._sharedAt = parseSharedAt(options && options.st);
    const isEmptyShare = !info.parkingName && !info.spotText && !info.hasLocation &&
      !info.createdAt && !info.vehicleText && !info.address && !info.chargingText;
    this.setData({
      info,
      isEmptyShare,
      createdText: info.createdAt ? formatDateTime(info.createdAt) : '',
      sharedAtText: this._sharedAt ? formatDateTime(this._sharedAt) : '',
      markers: info.hasLocation
        ? [{ id: 1, latitude: info.latitude, longitude: info.longitude, title: '停车位置', width: 28, height: 36 }]
        : []
    });
    this.refreshDuration();
  },

  onShow() {
    this.refreshDuration();
    this.stopTimer();
    this._timer = setInterval(() => this.refreshDuration(), 30000);
  },

  onHide() { this.stopTimer(); },
  onUnload() { this.stopTimer(); },

  stopTimer() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  },

  refreshDuration() {
    const info = this.data.info;
    if (!info) return;
    const now = Date.now();
    const patch = {};
    if (info.createdAt) patch.durationText = formatDuration(now - info.createdAt);
    if (this._sharedAt) {
      const age = now - this._sharedAt;
      patch.shareTimeUnknown = false;
      patch.shareExpired = age > SHARE_EXPIRE_MS;
      patch.shareExpireText = patch.shareExpired
        ? '这条分享已生成 ' + formatDuration(age) + '，已经过期：车辆可能早已离开，请先向分享人确认车还在，再按这个位置找车。'
        : '';
    } else if (info.createdAt && now - info.createdAt > LEGACY_EXPIRE_MS) {
      patch.shareTimeUnknown = false;
      patch.shareExpired = true;
      patch.shareExpireText = '这条分享没有生成时间，且停车已超过一天：车辆可能早已离开，请先向分享人确认车还在，再按这个位置找车。';
    } else {
      patch.shareExpired = false;
      patch.shareExpireText = '';
      patch.shareTimeUnknown = true;
    }
    this.setData(patch);
  },

  navigateToCar() {
    const info = this.data.info;
    if (!info || !info.hasLocation) {
      wx.showToast({ title: '这条分享没有定位，请按车位信息找车', icon: 'none' });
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

  openShareConfirm() {
    if (!this.data.info || this.data.isEmptyShare) return;
    this.setData({ shareConfirmVisible: true });
  },
  closeShareConfirm() {
    this.setData({ shareConfirmVisible: false });
  },
  noop() {},

  onShareAppMessage() {
    const info = this.data.info || {};
    // 转发保留原分享生成时间，不把旧分享刷成新分享；没有原时间的也不伪造
    const query = buildShareQuery({
      parkingName: info.parkingName, floor: info.floor, area: info.area,
      spot: info.spot, note: info.note, createdAt: info.createdAt,
      vehicleName: info.vehicleText || '', chargingText: info.chargingText || '',
      latitude: info.latitude, longitude: info.longitude, address: info.address
    }) + (this._sharedAt ? '&st=' + this._sharedAt : '');
    return {
      title: '停车位置：' + (info.parkingName || '') + (info.spotText ? ' ' + info.spotText : ''),
      path: '/pages/shared/shared?' + query
    };
  }
});
