const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');
const { formatDuration, freeTimeStatus, calcFee, formatMoney } = require('../../utils/time');

Page({
  data: {
    record: null,
    spotBig: '',
    durationText: '',
    feeText: '',
    freeText: '',
    freeState: '',
    distanceText: '',
    directionText: '',
    arrowDeg: 0,
    hasDirection: false,
    locating: false,
    locationNote: '',
    hasLocation: false
  },
  _timer: null,
  _compassHandler: null,
  _targetBearing: null,
  _recordId: '',
  _navTimer: null,
  _modalBusy: false,
  _lastCompassAt: 0,

  onLoad(options) {
    this._recordId = options && options.id ? decodeURIComponent(options.id) : '';
    this.reloadRecord();
  },

  // 每次显示/定时刷新都从本地存储重读最新记录，编辑、标注照片后立即同步
  reloadRecord() {
    const record = this._recordId ? store.getRecordById(this._recordId) : store.getActiveRecords()[0];
    if (!record || record.status !== 'active') {
      this._targetBearing = null;
      this.setData({ record: null, hasLocation: false, distanceText: '', directionText: '', hasDirection: false, locationNote: '', locating: false });
      return false;
    }
    this._recordId = record.id;
    const parts = [];
    if (record.floor) parts.push(record.floor);
    if (record.area) parts.push(record.area);
    if (record.spot) parts.push(record.spot + '号车位');
    this.setData({
      record,
      hasLocation: geo.isValidLocation(record.latitude, record.longitude),
      spotBig: parts.join(' · ') || '未填写楼层/车位号'
    });
    this.refreshTime();
    return true;
  },

  onShow() {
    this.cleanup();
    this.reloadRecord();
    this._timer = setInterval(() => {
      if (this.reloadRecord() && this.data.hasLocation) this.locate();
    }, 30000);
    if (this.data.record && this.data.hasLocation) {
      this.locate();
      this.startCompass();
    } else {
      this.setData({ locationNote: '这条记录没有定位，请按上方楼层、车位号和照片找车。' });
    }
  },

  onHide() { this.cleanup(); },
  onUnload() { this.cleanup(); },

  cleanup() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
    if (this.data.locating) this.setData({ locating: false });
    if (this._compassHandler && wx.offCompassChange) {
      try { wx.offCompassChange(this._compassHandler); } catch (e) {}
    }
    if (wx.stopCompass) { try { wx.stopCompass({ fail: () => {} }); } catch (e) {} }
    this._compassHandler = null;
  },

  refreshTime() {
    const r = this.data.record;
    if (!r) return;
    const fee = store.resolveFeeSettings(r, store.getFeeSettings());
    const free = freeTimeStatus(r.createdAt, Date.now(), fee.freeMinutes);
    this.setData({
      durationText: formatDuration(Date.now() - r.createdAt),
      feeText: formatMoney(calcFee(r.createdAt, Date.now(), fee).fee),
      freeText: free.enabled ? free.text : '',
      freeState: free.state
    });
  },

  locate() {
    const r = this.data.record;
    if (!r || this.data.locating || !this.data.hasLocation) return;
    this.setData({ locating: true });
    ensurePrivacyAuthorize()
      .then(() => {
        wx.getLocation({
          type: 'gcj02',
          success: (res) => {
            const latest = store.getRecordById(r.id);
            if (!latest || latest.status !== 'active' || latest.latitude !== r.latitude || latest.longitude !== r.longitude) {
              this.setData({ locating: false });
              this.reloadRecord();
              return;
            }
            const dist = geo.distanceMeters(res.latitude, res.longitude, r.latitude, r.longitude);
            this._targetBearing = geo.bearingDegrees(res.latitude, res.longitude, r.latitude, r.longitude);
            this.setData({
              locating: false,
              distanceText: geo.formatDistance(dist),
              directionText: geo.directionText(this._targetBearing),
              locationNote: '距离为直线距离，地下停车场定位可能偏差，请以楼层、车位号和照片为准。'
            });
          },
          fail: (err) => {
            const msg = (err && err.errMsg) || '';
            console.error('找车页定位失败：', msg);
            const kind = classifyError(err);
            this.setData({
              locating: false,
              locationNote: kind === 'auth'
                ? '定位权限未开启，请在小程序设置中开启定位，或按上方楼层、车位号和照片找车。'
                : kind === 'privacy'
                  ? '隐私指引未生效，暂时无法定位；请按上方楼层、车位号和照片找车。'
                  : '暂时获取不到你的位置，请按上方楼层、车位号和照片找车，或点下方按钮打开地图。'
            });
          }
        });
      })
      .catch((err) => {
        const msg = (err && err.errMsg) || '';
        console.error('找车页隐私授权失败：', msg);
        this.setData({
          locating: false,
          locationNote: '未同意隐私指引，无法定位；请按上方楼层、车位号和照片找车。'
        });
      });
  },

  startCompass() {
    if (!wx.onCompassChange || !wx.startCompass || this._compassHandler) return;
    this._compassHandler = (res) => {
      const now = Date.now();
      if (now - this._lastCompassAt < 100) return;
      this._lastCompassAt = now;
      if (this._targetBearing == null || !res || res.direction == null || !isFinite(res.direction)) return;
      const rel = geo.relativeBearing(this._targetBearing, res.direction);
      if (rel == null) return;
      this.setData({ arrowDeg: Math.round(rel), hasDirection: true });
    };
    try {
      wx.onCompassChange(this._compassHandler);
      wx.startCompass({ fail: () => {} });
    } catch (e) { /* 罗盘不可用时静默降级 */ }
  },

  previewPhoto(e) {
    const url = e.currentTarget.dataset.url;
    const urls = (this.data.record && this.data.record.photos) || [];
    if (url && urls.length) wx.previewImage({ current: url, urls });
  },

  goParking() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  endParking() {
    const r = this.data.record;
    if (!r || this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '结束停车',
      content: '确认已经找到车并结束这次停车？记录会移入历史记录。',
      confirmText: '结束停车',
      cancelText: '再想想',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        const ended = store.endRecord(r.id);
        if (!ended) {
          wx.showToast({ title: '记录不存在，请刷新后重试', icon: 'none' });
          this.reloadRecord();
          return;
        }
        this.cleanup();
        this.setData({ record: null });
        wx.showToast({ title: '已结束，记录移入历史', icon: 'success' });
        this._navTimer = setTimeout(() => wx.switchTab({ url: '/pages/index/index' }), 600);
      }
    });
  },
  navigateToCar() {
    const r = this.data.record;
    if (!r || !geo.isValidLocation(r.latitude, r.longitude)) {
      wx.showToast({ title: '这条记录没有定位，请按楼层/车位号找车', icon: 'none' });
      return;
    }
    wx.openLocation({
      latitude: r.latitude,
      longitude: r.longitude,
      name: r.parkingName || r.locationName || '停车位置',
      address: r.address || this.data.spotBig,
      scale: 18,
      fail: () => wx.showToast({ title: '打开地图失败', icon: 'none' })
    });
  }
});
