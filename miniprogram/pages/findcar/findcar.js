const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');
const { formatDuration, freeTimeStatus, calcFee, formatMoney } = require('../../utils/time');
const { spotDisplayText, chargingInfo, closingWarning, payQrForRecord } = require('../../utils/features');
const eggs = require('../../utils/eggs');

/** 标注图标识：文件名带 _annotated 标记，或记录 annotatedPhotos 列表命中（旧标注图靠后者）。 */
function isAnnotatedPhoto(record, photoPath) {
  if (!photoPath) return false;
  if (/_annotated\.[a-zA-Z0-9]+(\?.*)?$/.test(String(photoPath))) return true;
  return Array.isArray(record && record.annotatedPhotos) && record.annotatedPhotos.indexOf(photoPath) >= 0;
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function clockTextOf(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
const NEAR_DISTANCE_METERS = 50;
const STARS = eggs.starField(54); // 固定星位，刷新不跳动

Page({
  data: {
    record: null,
    spotBig: '',
    durationText: '',
    feeText: '',
    chargeText: '',
    freeText: '',
    freeState: '',
    chargingText: '',
    chargingWarningText: '',
    closingWarningText: '',
    payQrPhoto: '',
    chargingFeeText: '',
    chargingStatus: '',
    canCopySpot: false,
    distanceText: '',
    directionText: '',
    arrowDeg: 0,
    hasDirection: false,
    compassUnavailable: false,
    locating: false,
    locationNote: '',
    locationAccuracyText: '',
    locationUpdatedText: '',
    nearTip: '',
    hasLocation: false,
    heartText: '',
    luckySpot: '',
    crossYearText: '',
    arrowZoom: false,
    nightMode: false,
    stars: []
  },
  _timer: null,
  _compassHandler: null,
  _targetBearing: null,
  _recordId: '',
  _navTimer: null,
  _modalBusy: false,
  _lastCompassAt: 0,
  _compassTimer: null,

  onLoad(options) {
    this._recordId = options && options.id ? decodeURIComponent(options.id) : '';
    this.reloadRecord();
  },

  // 每次显示/定时刷新都从本地存储重读最新记录，编辑、标注照片后立即同步
  reloadRecord() {
    const record = this._recordId ? store.getRecordById(this._recordId) : store.getActiveRecords()[0];
    if (!record || record.status !== 'active') {
      this._targetBearing = null;
      this.setData({
        record: null, hasLocation: false, distanceText: '', directionText: '',
        hasDirection: false, compassUnavailable: false, locationNote: '', locating: false,
        locationAccuracyText: '', locationUpdatedText: '', nearTip: '', heartText: '', luckySpot: '', crossYearText: '', closingWarningText: '', payQrPhoto: '', nightMode: eggs.isNight(), stars: eggs.isNight() ? STARS : []
      });
      return false;
    }
    this._recordId = record.id;
    this.setData({
      record: Object.assign({}, record, {
        photoItems: (record.photos || []).map((photo) => ({
          path: photo, annotated: isAnnotatedPhoto(record, photo)
        }))
      }),
      hasLocation: geo.isValidLocation(record.latitude, record.longitude),
      spotBig: spotDisplayText(record) || '未填写车位信息',
      canCopySpot: !!spotDisplayText(record),
      luckySpot: eggs.luckySpotOf(record),
      crossYearText: eggs.crossYearText(record),
      payQrPhoto: payQrForRecord(record, store.getFavorites())
    });
    this.refreshTime();
    return true;
  },

  onShow() {
    this._findEnteredAt = Date.now();
    this.cleanup();
    // 重新进入时旧箭头方向已过期，先隐藏，等罗盘新数据再显示
    this.setData({ hasDirection: false, compassUnavailable: false, arrowZoom: false });
    this._lastCompassAt = 0;
    this.reloadRecord();
    this._timer = setInterval(() => {
      // 罗盘长时间没新数据时隐藏箭头，不拿旧方向误导
      if (this.data.hasDirection && Date.now() - this._lastCompassAt > 10000) {
        this.setData({ hasDirection: false, arrowZoom: false });
      }
      if (this.reloadRecord() && this.data.hasLocation) this.locate();
    }, 30000);
    if (this.data.record) eggs.noteNightFind();
    if (this.data.record && this.data.hasLocation) {
      this.locate();
      this.startCompass();
    } else {
      this.setData({ locationNote: '这条记录没有定位，请按上方车位信息和照片找车。' });
    }
  },

  onHide() { this.cleanup(); },
  onUnload() { this.cleanup(); },

  cleanup() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    if (this._compassTimer) { clearTimeout(this._compassTimer); this._compassTimer = null; }
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
    if (this.data.locating) this.setData({ locating: false });
    if (this._compassHandler && wx.offCompassChange) {
      try { wx.offCompassChange(this._compassHandler); } catch (e) {}
    }
    if (wx.stopCompass) { try { wx.stopCompass({ fail: () => {} }); } catch (e) {} }
    this._compassHandler = null;
    if (this.data.arrowZoom) this.setData({ arrowZoom: false });
  },

  refreshTime() {
    const r = this.data.record;
    if (!r) return;
    const fee = store.resolveFeeSettings(r, store.getFeeSettings());
    const estimated = calcFee(r.createdAt, Date.now(), fee);
    const free = freeTimeStatus(r.createdAt, Date.now(), fee.freeMinutes);
    const chargeType = store.effectiveChargeType(r);
    this.setData({
      chargeText: chargeType === 'free' ? '免费停车' : chargeType === 'paid' ? '收费停车' : '',
      durationText: formatDuration(Date.now() - r.createdAt),
      feeText: estimated.fee === null ? '' : formatMoney(estimated.fee),
      freeText: free.enabled ? free.text : '',
      freeState: free.state,
      chargingText: chargingInfo(r).text,
      chargingWarningText: chargingInfo(r).warningText,
      closingWarningText: closingWarning(r, store.getFavorites()),
      chargingFeeText: chargingInfo(r).chargingFeeText,
      chargingStatus: chargingInfo(r).status,
      heartText: (() => { const h = eggs.heartEgg(r.createdAt); if (h) eggs.markSeen('heart:' + h.minutes); return h ? h.text : ''; })(),
      crossYearText: eggs.crossYearText(r),
      nightMode: eggs.isNight(),
      stars: eggs.isNight() ? STARS : []
    });
    if (eggs.isNight()) eggs.markSeen('night');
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
            const accuracy = geo.formatAccuracy(res.accuracy);
            const hasPhotos = !!(r.photos && r.photos.length);
            this.setData({
              locating: false,
              distanceText: geo.formatDistance(dist),
              directionText: geo.directionText(this._targetBearing),
              locationAccuracyText: accuracy === null ? '定位精度未知' : '定位精度约 ' + accuracy + ' 米',
              locationUpdatedText: '更新于 ' + clockTextOf(Date.now()),
              nearTip: dist !== null && dist <= NEAR_DISTANCE_METERS
                ? (hasPhotos
                  ? '已经很近了，定位误差可能比距离还大，请看下方现场照片和柱号找车。'
                  : '已经很近了，定位误差可能比距离还大，请按上方车位信息找车。')
                : '',
              locationNote: '距离为直线距离，地下停车场定位可能偏差，请以车位信息和照片为准。'
            });
          },
          fail: (err) => {
            const msg = (err && err.errMsg) || '';
            console.error('找车页定位失败：', msg);
            const kind = classifyError(err);
            this.setData({
              locating: false,
              nearTip: '',
              locationNote: (this.data.distanceText ? '本次定位失败，上方距离是上次定位的结果。' : '') + (kind === 'auth'
                ? '定位权限未开启，请在小程序设置中开启定位，或按上方车位信息和照片找车。'
                : kind === 'privacy'
                  ? '隐私指引未生效，暂时无法定位；请按上方车位信息和照片找车。'
                  : '暂时获取不到你的位置，请按上方车位信息和照片找车，或点下方按钮打开地图。')
            });
          }
        });
      })
      .catch((err) => {
        const msg = (err && err.errMsg) || '';
        console.error('找车页隐私授权失败：', msg);
        this.setData({
          locating: false,
          nearTip: '',
          locationNote: (this.data.distanceText ? '本次定位失败，上方距离是上次定位的结果。' : '') +
            '未同意隐私指引，无法定位；请按上方车位信息和照片找车。'
        });
      });
  },

  startCompass() {
    if (!wx.onCompassChange || !wx.startCompass) {
      this.setData({ hasDirection: false, compassUnavailable: true, arrowZoom: false });
      return;
    }
    if (this._compassHandler) return;
    this._compassHandler = (res) => {
      const now = Date.now();
      if (now - this._lastCompassAt < 100) return;
      this._lastCompassAt = now;
      if (this._targetBearing == null || !res || res.direction == null || !isFinite(res.direction)) return;
      const rel = geo.relativeBearing(this._targetBearing, res.direction);
      if (rel == null) return;
      this.setData({ arrowDeg: Math.round(rel), hasDirection: true, compassUnavailable: false });
    };
    try {
      wx.onCompassChange(this._compassHandler);
      wx.startCompass({
        fail: () => {
          // 无罗盘/罗盘不可用：隐藏箭头并明说，不显示指向正北的假箭头
          this.setData({ hasDirection: false, compassUnavailable: true, arrowZoom: false });
        }
      });
    } catch (e) {
      this.setData({ hasDirection: false, compassUnavailable: true, arrowZoom: false });
      return;
    }
    // 罗盘接口没报错但一直没数据（无传感器等）也按不可用处理，箭头保持隐藏
    if (this._compassTimer) clearTimeout(this._compassTimer);
    this._compassTimer = setTimeout(() => {
      this._compassTimer = null;
      if (!this.data.hasDirection && !this._lastCompassAt) {
        this.setData({ compassUnavailable: true });
      }
    }, 4000);
  },


  // 点击方向标放大/恢复（不用传感器）：放大后保持，再点恢复；罗盘方向照常转动
  toggleArrowZoom() {
    if (!this.data.hasDirection) return;
    const zoom = !this.data.arrowZoom;
    if (zoom) {
      eggs.markSeen('arrowzoom');
      if (wx.vibrateShort) { try { wx.vibrateShort({ type: 'light', fail: () => {} }); } catch (e) {} }
    }
    this.setData({ arrowZoom: zoom });
  },

  copySpot() {
    const text = this.data.canCopySpot ? this.data.spotBig : '';
    if (!text) { wx.showToast({ title: '这条记录还没有车位信息', icon: 'none' }); return; }
    ensurePrivacyAuthorize()
      .then(() => {
        wx.setClipboardData({
          data: text,
          success: () => wx.showToast({ title: '车位已复制', icon: 'success' }),
          fail: (err) => {
            console.error('复制车位失败：', (err && err.errMsg) || '');
            wx.showToast({ title: '复制失败，请长按车位信息手动复制', icon: 'none' });
          }
        });
      })
      .catch(() => wx.showToast({ title: '未同意隐私指引，暂时无法复制', icon: 'none' }));
  },

  toggleRecordChargingStatus() {
    if (this._chargingBusy) return;
    const r = this.data.record;
    if (!r || !this.data.chargingStatus) return;
    this._chargingBusy = true;
    const latest = store.getRecordById(r.id);
    if (!latest || latest.status !== 'active') { this.reloadRecord(); return; }
    const wasWaiting = latest.chargingStatus === 'waiting';
    const toFull = latest.chargingStatus === 'charging';
    latest.chargingStatus = toFull ? 'full' : 'charging';
    if (wasWaiting) latest.chargingStartedAt = Date.now();
    latest.chargingFullAt = toFull ? Date.now() : null;
    try {
      store.upsertRecord(latest);
    } catch (e) {
      this._chargingBusy = false;
      wx.showToast({ title: (e && e.userMessage) || '保存失败，本地空间可能不足', icon: 'none' });
      return;
    }
    this._chargingBusy = false;
    this.reloadRecord();
    wx.showToast({ title: wasWaiting ? '已开始充电' : toFull ? '已标为已充满' : '已恢复充电中', icon: 'success' });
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
      content: (r.chargingStatus === 'charging' ? '车辆还在充电中，结束停车将停止充电计时。' : r.chargingStatus === 'waiting' ? '车辆还在排队等桩，结束停车将停止排队计时。' : '') + '确认已经找到车并结束这次停车？记录会移入历史记录。',
      confirmText: '结束停车',
      cancelText: '再想想',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        let ended = null;
        try {
          ended = store.endRecord(r.id);
        } catch (e) {
          wx.showToast({ title: (e && e.userMessage) || '结束停车失败，本地空间可能不足，请重试', icon: 'none' });
          this.reloadRecord();
          return;
        }
        if (!ended) {
          wx.showToast({ title: '记录不存在，请刷新后重试', icon: 'none' });
          this.reloadRecord();
          return;
        }
        const speedFind = eggs.isSpeedFind(this._findEnteredAt, Date.now(), r.createdAt);
        wx.showModal({
          title: speedFind ? '找车神速！' : '已结束停车',
          content: (speedFind ? '1 分钟内找到车，彩蛋「找车神速」解锁。' : '') + '记录已移入历史。点错了可以撤销，恢复为正在停车。',
          confirmText: '知道了',
          cancelText: '撤销结束',
          success: (m) => {
            if (m.cancel) {
              try { store.reopenRecord(r.id); } catch (e) { wx.showToast({ title: (e && e.userMessage) || '撤销失败，请重试', icon: 'none' }); return; }
              wx.showToast({ title: '已恢复正在停车', icon: 'success' });
              this.reloadRecord();
              return;
            }
            if (speedFind) eggs.markSeen('speedfind');
            this.cleanup();
            this.setData({ record: null });
            this._navTimer = setTimeout(() => wx.switchTab({ url: '/pages/index/index' }), 300);
          },
          fail: () => {
            this.cleanup();
            this.setData({ record: null });
            this._navTimer = setTimeout(() => wx.switchTab({ url: '/pages/index/index' }), 300);
          }
        });
      },
      fail: () => { this._modalBusy = false; }
    });
  },
  openPayQr() {
    const url = this.data.payQrPhoto;
    if (!url) return;
    wx.previewImage({
      current: url, urls: [url],
      fail: () => wx.showToast({ title: '缴费码图片打开失败，可能已被删除，请重新收藏', icon: 'none' })
    });
  },

  navigateToCar() {
    const r = this.data.record;
    if (!r || !geo.isValidLocation(r.latitude, r.longitude)) {
      wx.showToast({ title: '这条记录没有定位，请按车位信息找车', icon: 'none' });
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
