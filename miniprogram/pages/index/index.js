const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');
const geo = require('../../utils/geo');
const { formatDateTime, formatDuration, calcFee, formatMoney, freeTimeStatus } = require('../../utils/time');
const { buildShareQuery, findNearbyFavorite } = require('../../utils/features');

function spotTextOf(r) {
  const parts = [];
  if (r.floor) parts.push(r.floor);
  if (r.area) parts.push(r.area);
  if (r.spot) parts.push(r.spot + '号车位');
  return parts.join(' · ');
}

function decorate(r, premium, feeSettings) {
  const hasLocation = geo.isValidLocation(r.latitude, r.longitude);
  // 绑定常用停车场费率的记录按保存时锁定的快照算，未绑定用全局规则
  const effective = store.resolveFeeSettings(r, feeSettings);
  const fee = calcFee(r.createdAt, Date.now(), effective);
  const free = freeTimeStatus(r.createdAt, Date.now(), effective.freeMinutes);
  return Object.assign({}, r, {
    title: r.parkingName || r.locationName || '停车记录',
    spotText: spotTextOf(r),
    createdText: formatDateTime(r.createdAt),
    durationText: formatDuration(Date.now() - r.createdAt),
    feeText: formatMoney(fee.fee),
    freeText: free.enabled ? free.text : '',
    freeState: free.state,
    vehicleText: r.vehicleName ? r.vehicleName + (r.vehiclePlateTail ? ' · 车牌尾号 ' + r.vehiclePlateTail : '') + (r.vehicleColor ? ' · ' + r.vehicleColor : '') : '',
    hasLocation,
    markers: hasLocation
      ? [{ id: 1, latitude: r.latitude, longitude: r.longitude, title: '我的爱车', width: 28, height: 36 }]
      : []
  });
}

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    testMode: config.AD_TEST_MODE,
    activeRecords: [],
    selectedId: '',
    selected: null,
    formVisible: false,
    editingId: '',
    form: { parkingName: '', floor: '', area: '', spot: '', note: '' },
    formLocation: null,
    formPhotos: [],
    photoLimit: config.FREE_PHOTO_LIMIT,
    locating: false,
    choosing: false,
    addingPhotos: false,
    saving: false,
    vehicles: [],
    favorites: [],
    formVehicleId: '',
    floorOptions: ['B3', 'B2', 'B1', '1F', '2F', '3F'],
    areaOptions: ['A区', 'B区', 'C区', 'D区', 'E区', 'F区'],
    recognizedTip: '',
    formFavoriteId: '',
    showQuickChips: true,
    // GPS 弱提示：平时隐藏，定位失败或精度较差（>50 米）时才显示
    showGpsWarning: false
  },

  _timer: null,
  _formSession: 0,
  _navBusy: false,
  _modalBusy: false,
  _formOriginalPhotos: [],
  _formAddedPhotos: [],

  onLoad() {
    this.refresh();
  },

  onShow() {
    this.refresh();
    this.startTimer();
  },

  onHide() {
    this.stopTimer();
  },

  onUnload() {
    this.stopTimer();
  },

  startTimer() {
    this.stopTimer();
    this._timer = setInterval(() => { if (!this.data.formVisible) this.refresh(); }, 30000);
  },

  stopTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  },

  refresh(extra) {
    const patch = extra || {};
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    const feeSettings = store.getFeeSettings();
    const activeRecords = store.getActiveRecords().map((r) => decorate(r, premium, feeSettings));
    let selectedId = patch.selectedId !== undefined ? patch.selectedId : this.data.selectedId;
    if (!activeRecords.some((r) => r.id === selectedId)) {
      selectedId = activeRecords.length ? activeRecords[0].id : '';
    }
    const selected = activeRecords.find((r) => r.id === selectedId) || null;
    const formVisible = patch.formVisible !== undefined ? patch.formVisible : this.data.formVisible;
    this.setData(Object.assign({}, patch, {
      premium,
      showPremiumFeatures,
      activeRecords,
      selectedId,
      selected,
      photoLimit: premium ? config.PREMIUM_PHOTO_LIMIT : config.FREE_PHOTO_LIMIT,
      vehicles: store.getVehicles(),
      favorites: store.getFavorites(),
      showGpsWarning: patch.showGpsWarning !== undefined ? patch.showGpsWarning
        : (formVisible ? this.data.showGpsWarning : !!(selected && selected.accuracy > 50))
    }));
  },

  onShareAppMessage(options) {
    // 从记录卡片点「分享给家人」时，带上这条停车位置（不带本地照片）
    if (options && options.from === 'button' && this.data.selected) {
      const r = this.data.selected;
      return {
        title: '停车位置：' + r.title + (r.spotText ? ' ' + r.spotText : ''),
        path: '/pages/shared/shared?' + buildShareQuery(r)
      };
    }
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  },

  onShareTimeline() {
    return { title: 'ZParking：停好车记一下，找车不迷路' };
  },

  selectRecord(e) {
    this.setData({ selectedId: e.currentTarget.dataset.id }, () => this.refresh());
  },

  promptUnlock() {
    // 当前全功能开放，无锁定提示
    return;
  },

  unlock() {
    if (config.FIRST_RELEASE_ALL_FREE || !config.SHOW_PREMIUM_FEATURES) return;
    ad.unlockPremium().then(() => this.refresh());
  },

  startCreate() {
    this._formSession += 1;
    if (!this.data.premium && this.data.activeRecords.length >= 1) {
      this.promptUnlock();
      return;
    }
    this._formOriginalPhotos = [];
    this._formAddedPhotos = [];
    this.setData({
      formVisible: true,
      editingId: '',
      form: { parkingName: '', floor: '', area: '', spot: '', note: '' },
      formLocation: null,
      formPhotos: [],
      // 只有一辆车时默认选中，省一步点选
      recognizedTip: '',
      formFavoriteId: '',
      showQuickChips: true,
      showGpsWarning: false,
      formVehicleId: this.data.vehicles.length === 1 ? this.data.vehicles[0].id : ''
    });
  },

  startEdit() {
    const r = this.data.selected;
    if (!r) return;
    this._formSession += 1;
    this._formOriginalPhotos = (r.photos || []).slice();
    this._formAddedPhotos = [];
    this.setData({
      formVisible: true,
      editingId: r.id,
      form: {
        parkingName: r.parkingName || '',
        floor: r.floor || '',
        area: r.area || '',
        spot: r.spot || '',
        note: r.note || ''
      },
      formLocation: r.hasLocation
        ? {
            latitude: r.latitude,
            longitude: r.longitude,
            locationName: r.locationName || '',
            address: r.address || '',
            accuracy: r.accuracy || null
          }
        : null,
      formPhotos: (r.photos || []).slice(),
      recognizedTip: '',
      formFavoriteId: (r.feeRuleSnapshot && r.feeRuleSnapshot.favoriteId) || '',
      showQuickChips: !((r.feeRuleSnapshot && r.feeRuleSnapshot.favoriteId) && r.floor && r.area),
      showGpsWarning: !!(r.hasLocation && r.accuracy > 50),
      formVehicleId: r.vehicleId || ''
    });
  },

  selectFormVehicle(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ formVehicleId: this.data.formVehicleId === id ? '' : id });
  },

  applyFavorite(e) {
    const fav = this.data.favorites.find((f) => f.id === e.currentTarget.dataset.id);
    if (!fav) return;
    // 再次点击已选中的常用停车场即取消选择，快捷按钮重新显示（已填内容保留）
    if (this.data.formFavoriteId === fav.id) {
      this.setData({ formFavoriteId: '', recognizedTip: '', showQuickChips: true });
      return;
    }
    const cur = this.data.form;
    const form = Object.assign({}, cur, {
      parkingName: fav.name || cur.parkingName,
      // 已手动填写的内容不被常用停车场覆盖
      floor: cur.floor || fav.floor || '',
      area: cur.area || fav.area || '',
      note: cur.note || fav.note || ''
    });
    // 楼层和区域都已带出时隐藏快捷按钮，减少占位；缺一项则保留方便补选
    const patch = { form, formFavoriteId: fav.id, showQuickChips: !(form.floor && form.area), showGpsWarning: false };
    if (!this.data.formLocation && geo.isValidLocation(fav.latitude, fav.longitude)) {
      patch.formLocation = {
        latitude: fav.latitude, longitude: fav.longitude,
        locationName: fav.name || '', address: fav.address || '', accuracy: null
      };
    }
    this.setData(patch);
    wx.showToast({ title: '已带出常用停车场，补车位号即可', icon: 'none' });
  },

  saveAsFavorite() {
    const form = this.data.form;
    if (!form.parkingName.trim()) {
      wx.showToast({ title: '先填写停车场名称再收藏', icon: 'none' });
      return;
    }
    const loc = this.data.formLocation;
    const existingFav = this.data.favorites.find((f) => f.name === form.parkingName.trim());
    // 保留已绑定的专属费率与旧定位，只更新本次表单内容
    store.upsertFavorite(Object.assign({}, existingFav || {}, {
      id: existingFav ? existingFav.id : store.uid(),
      name: form.parkingName.trim(),
      floor: form.floor.trim(),
      area: form.area.trim(),
      note: form.note.trim(),
      latitude: loc ? loc.latitude : (existingFav ? existingFav.latitude : null),
      longitude: loc ? loc.longitude : (existingFav ? existingFav.longitude : null),
      address: loc ? loc.address || '' : (existingFav ? existingFav.address || '' : '')
    }));
    this.refresh();
    wx.showToast({ title: existingFav ? '已更新常用停车场' : '已收藏为常用停车场', icon: 'success' });
  },

  goFindCar() {
    const r = this.data.selected;
    if (!r || this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({
      url: '/pages/findcar/findcar?id=' + encodeURIComponent(r.id),
      complete: () => { setTimeout(() => { this._navBusy = false; }, 600); }
    });
  },

  goAnnotate(e) {
    const r = this.data.selected;
    const photos = (r && r.photos) || [];
    if (!r || !photos.length) {
      wx.showToast({ title: '先添加现场照片再标注', icon: 'none' });
      return;
    }
    const open = (photo) => {
      if (this._navBusy) return;
      this._navBusy = true;
      wx.navigateTo({
        url: '/pages/annotate/annotate?recordId=' + encodeURIComponent(r.id) + '&photo=' + encodeURIComponent(photo),
        complete: () => { setTimeout(() => { this._navBusy = false; }, 600); }
      });
    };
    const tapIndex = e && e.currentTarget && e.currentTarget.dataset ? Number(e.currentTarget.dataset.index) : NaN;
    if (Number.isInteger(tapIndex) && photos[tapIndex]) { open(photos[tapIndex]); return; }
    if (photos.length === 1) { open(photos[0]); return; }
    wx.showActionSheet({
      itemList: photos.map((_, i) => '标注第 ' + (i + 1) + ' 张照片'),
      success: (res) => open(photos[res.tapIndex])
    });
  },

  cancelForm() {
    this._formSession += 1;
    // 取消时删除本次新加的照片文件，原有照片保留
    photosUtil.removePhotoFiles(this._formAddedPhotos);
    this._formAddedPhotos = [];
    this._formOriginalPhotos = [];
    this.refresh({ formVisible: false, editingId: '', showGpsWarning: false });
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    const patch = { ['form.' + field]: e.detail.value };
    // 手动清空楼层或区域后，快捷按钮重新显示方便重选
    if ((field === 'floor' || field === 'area') && !String(e.detail.value || '').trim()) {
      patch.showQuickChips = true;
    }
    this.setData(patch);
  },

  pickChip(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.currentTarget.dataset.value;
    const next = this.data.form[field] === value ? '' : value;
    const patch = { ['form.' + field]: next };
    if (!next) patch.showQuickChips = true;
    this.setData(patch);
  },

  // 定位成功后自动识别附近的常用停车场，只补空字段，不覆盖手填内容
  autoRecognizeFavorite(latitude, longitude) {
    if (this.data.formFavoriteId) return; // 用户已手动选择，不覆盖
    const hit = findNearbyFavorite(latitude, longitude, store.getFavorites());
    if (!hit) return;
    const fav = hit.favorite;
    const cur = this.data.form;
    const form = Object.assign({}, cur, {
      parkingName: cur.parkingName || fav.name || '',
      floor: cur.floor || fav.floor || '',
      area: cur.area || fav.area || '',
      note: cur.note || fav.note || ''
    });
    this.setData({
      form,
      formFavoriteId: fav.id,
      showQuickChips: !(form.floor && form.area),
      recognizedTip: '已识别常用停车场「' + fav.name + '」，已自动带出，补车位号即可' +
        (store.hasFeeRule(fav.feeRule) ? '，费用按该停车场规则估算' : '')
    });
  },

  guideLocationAuth() {
    wx.showModal({
      title: '需要定位权限',
      content: '你之前拒绝了定位授权。开启后才能记录停车位置并导航找车；也可以不开启，手动填写楼层和车位号。',
      confirmText: '去开启',
      cancelText: '手动填写',
      success: (res) => {
        if (!res.confirm) return;
        wx.openSetting({
          success: (settingRes) => {
            if (settingRes.authSetting['scope.userLocation']) {
              this.getCurrentLocation();
            } else {
              wx.showToast({ title: '未开启定位，可手动填写', icon: 'none' });
            }
          },
          fail: () => wx.showToast({ title: '打开设置失败，可手动填写', icon: 'none' })
        });
      }
    });
  },

  getCurrentLocation() {
    if (this.data.locating) return;
    const session = this._formSession;
    this.setData({ locating: true });
    ensurePrivacyAuthorize()
      .then(() => {
        if (session !== this._formSession) { this.setData({ locating: false }); return; }
        this._tryGetLocation(true, session);
      })
      .catch((err) => {
        this.setData({ locating: false });
        console.error('隐私授权失败：', (err && err.errMsg) || '');
        wx.showModal({
          title: '需要同意隐私指引',
          content: '同意隐私指引后才能定位。',
          showCancel: false,
          confirmText: '知道了'
        });
      });
  },

  // 先高精度定位；失败后自动重试一次普通定位（地下/室内高精度易超时）。
  // 授权类错误不重试，直接走授权引导；两次都失败时弹窗给中文提示，errMsg 只记 console。
  _tryGetLocation(highAccuracy, session) {
    const options = { type: 'gcj02' };
    if (highAccuracy) {
      options.isHighAccuracy = true;
      options.highAccuracyExpireTime = 4000;
    }
    wx.getLocation(Object.assign(options, {
      success: (res) => {
        if (session !== this._formSession || !this.data.formVisible) { this.setData({ locating: false }); return; }
        this.setData({
          locating: false,
          showGpsWarning: !!(res.accuracy && res.accuracy > 50),
          formLocation: {
            latitude: res.latitude,
            longitude: res.longitude,
            locationName: '',
            address: '',
            accuracy: res.accuracy || null
          }
        });
        this.autoRecognizeFavorite(res.latitude, res.longitude);
        wx.showToast({ title: '已获取当前位置', icon: 'success' });
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || '';
        const kind = classifyError(err);
        if (kind === 'privacy') {
          this.setData({ locating: false });
          wx.showModal({ title: '隐私指引未生效', content: '定位暂时不可用，可先手动填写楼层、区域和车位号并拍照记录。', showCancel: false, confirmText: '知道了' });
          return;
        }
        if (kind === 'auth') {
          this.setData({ locating: false });
          this.guideLocationAuth();
          return;
        }
        if (highAccuracy) {
          console.warn('高精度定位失败，自动重试普通定位：', msg);
          this._tryGetLocation(false, session);
          return;
        }
        this.setData({ locating: false, showGpsWarning: true });
        console.error('定位失败（高精度与普通定位均失败）：', msg);
        wx.showModal({
          title: '定位失败',
          content: '地下停车场信号弱时定位容易失败或偏差较大。可以改用「地图选点」，或直接手动填写楼层、区域和车位号并拍照记录。',
          showCancel: false,
          confirmText: '知道了'
        });
      }
    }));
  },

  chooseOnMap() {
    if (this.data.choosing) return;
    const session = this._formSession;
    this.setData({ choosing: true });
    ensurePrivacyAuthorize()
      .then(() => {
        const loc = this.data.formLocation;
        const options = {};
        if (loc) {
          options.latitude = loc.latitude;
          options.longitude = loc.longitude;
        }
        wx.chooseLocation(Object.assign(options, {
          success: (res) => {
            this.setData({ choosing: false });
            if (session !== this._formSession || !this.data.formVisible) return;
            this.setData({
              showGpsWarning: false,
              formLocation: {
                latitude: res.latitude,
                longitude: res.longitude,
                locationName: res.name || '',
                address: res.address || '',
                accuracy: null
              }
            });
            this.autoRecognizeFavorite(res.latitude, res.longitude);
          },
          fail: (err) => {
            this.setData({ choosing: false });
            const kind = classifyError(err);
            if (kind === 'cancel') return;
            if (kind === 'privacy') {
              wx.showToast({ title: '隐私指引未生效，可手动填写', icon: 'none' });
            } else if (kind === 'auth') {
              this.guideLocationAuth();
            } else {
              wx.showToast({ title: '选点失败，可手动填写', icon: 'none' });
            }
          }
        }));
      })
      .catch(() => {
        this.setData({ choosing: false });
        wx.showToast({ title: '需要同意隐私指引后才能选点', icon: 'none' });
      });
  },

  clearFormLocation() {
    this.setData({ formLocation: null, showGpsWarning: false, formFavoriteId: '', recognizedTip: '', showQuickChips: true });
  },

  addPhotos() {
    if (this.data.addingPhotos) return;
    const limit = this.data.photoLimit;
    const current = this.data.formPhotos.length;
    if (current >= limit) {
      if (!this.data.premium) {
        if (!config.SHOW_PREMIUM_FEATURES) {
          wx.showToast({ title: '每个记录最多保存 ' + limit + ' 张照片', icon: 'none' });
          return;
        }
        this.promptUnlock();
      } else {
        wx.showToast({ title: '最多保存 ' + limit + ' 张照片', icon: 'none' });
      }
      return;
    }
    const session = this._formSession;
    this.setData({ addingPhotos: true });
    ensurePrivacyAuthorize()
      .then(() => {
        wx.chooseMedia({
          count: limit - current,
          mediaType: ['image'],
          sourceType: ['camera', 'album'],
          sizeType: ['compressed'],
          success: (res) => {
            const tempPaths = (res.tempFiles || []).map((f) => f.tempFilePath);
            if (!tempPaths.length) { this.setData({ addingPhotos: false }); return; }
            wx.showLoading({ title: '保存照片中' });
            photosUtil
              .persistPhotos(tempPaths)
              .then((savedPaths) => {
                wx.hideLoading();
                this.setData({ addingPhotos: false });
                if (session !== this._formSession || !this.data.formVisible) {
                  photosUtil.removePhotoFiles(savedPaths);
                  return;
                }
                const room = Math.max(0, limit - this.data.formPhotos.length);
                const accepted = savedPaths.slice(0, room);
                const excess = savedPaths.slice(room);
                if (excess.length) photosUtil.removePhotoFiles(excess);
                if (!accepted.length) {
                  wx.showToast({ title: savedPaths.length ? '照片已达上限' : '照片保存失败，请重试', icon: 'none' });
                  return;
                }
                if (accepted.length < tempPaths.length) {
                  wx.showToast({ title: '部分照片保存失败，已保存 ' + accepted.length + ' 张', icon: 'none' });
                }
                this._formAddedPhotos = this._formAddedPhotos.concat(accepted);
                this.setData({ formPhotos: this.data.formPhotos.concat(accepted) });
              })
              .catch(() => {
                wx.hideLoading();
                this.setData({ addingPhotos: false });
                wx.showToast({ title: '照片保存失败，请重试', icon: 'none' });
              });
          },
          fail: (err) => {
            this.setData({ addingPhotos: false });
            if (classifyError(err) === 'cancel') return;
            wx.showToast({ title: '未能打开相机/相册', icon: 'none' });
          }
        });
      })
      .catch(() => {
        this.setData({ addingPhotos: false });
        wx.showToast({ title: '需要同意隐私指引后才能拍照/选图', icon: 'none' });
      });
  },

  removeFormPhoto(e) {
    const index = e.currentTarget.dataset.index;
    const photos = this.data.formPhotos.slice();
    const removed = photos.splice(index, 1)[0];
    // 本次新加的照片被移除时立即删文件；原有照片等保存成功后再删，取消编辑可恢复
    if (this._formAddedPhotos.indexOf(removed) >= 0 && photos.indexOf(removed) < 0) {
      photosUtil.removeUnreferencedPhotoFiles([removed], store.loadRecords());
      this._formAddedPhotos = this._formAddedPhotos.filter((p) => p !== removed);
    }
    this.setData({ formPhotos: photos });
  },

  previewPhoto(e) {
    const url = e.currentTarget.dataset.url;
    const source = e.currentTarget.dataset.source;
    const urls =
      source === 'form'
        ? this.data.formPhotos
        : (this.data.selected && this.data.selected.photos) || [];
    if (!url || !urls.length) return;
    wx.previewImage({ current: url, urls });
  },

  saveRecord() {
    if (this.data.saving) return;
    const form = this.data.form;
    const loc = this.data.formLocation;
    const hasInfo =
      !!loc ||
      form.parkingName.trim() ||
      form.floor.trim() ||
      form.area.trim() ||
      form.spot.trim() ||
      form.note.trim() ||
      this.data.formPhotos.length > 0;
    if (!hasInfo) {
      wx.showToast({ title: '请先定位，或填写停车场/楼层/车位号', icon: 'none' });
      return;
    }

    const editingId = this.data.editingId;
    const existing = editingId
      ? store.loadRecords().find((r) => r.id === editingId)
      : null;
    if (editingId && (!existing || existing.status !== 'active')) {
      wx.showToast({ title: '这条记录已结束或不存在，请刷新后重试', icon: 'none' });
      this._formSession += 1;
      this.refresh({ formVisible: false, editingId: '' });
      return;
    }

    const record = Object.assign({}, existing || {}, {
      id: existing ? existing.id : store.uid(),
      status: 'active',
      createdAt: existing ? existing.createdAt : Date.now(),
      endedAt: null,
      latitude: loc ? loc.latitude : null,
      longitude: loc ? loc.longitude : null,
      locationName: loc ? loc.locationName || '' : '',
      address: loc ? loc.address || '' : '',
      accuracy: loc ? loc.accuracy || null : null,
      parkingName: form.parkingName.trim(),
      floor: form.floor.trim(),
      area: form.area.trim(),
      spot: form.spot.trim(),
      note: form.note.trim(),
      photos: this.data.formPhotos.slice(0, this.data.photoLimit),
      vehicleId: this.data.formVehicleId || '',
      feeRuleSnapshot: null,
      vehicleName: '',
      vehiclePlateTail: '',
      vehicleColor: ''
    });
    // 绑定停车费规则：选中/自动识别的常用停车场优先，手动填写同名也匹配；
    // 保存时锁定费率快照，之后改规则不影响这条记录。无绑定则走设置页全局规则。
    const favorites = store.getFavorites();
    const candidateNames = [record.parkingName, record.locationName];
    let boundFavorite = null;
    if (this.data.formFavoriteId) {
      const picked = favorites.find((f) => f.id === this.data.formFavoriteId);
      if (picked && store.findFavoriteByName([picked], candidateNames)) boundFavorite = picked;
    }
    if (!boundFavorite) boundFavorite = store.findFavoriteByName(favorites, candidateNames);
    if (existing && existing.feeRuleSnapshot &&
        ((boundFavorite && boundFavorite.id === existing.feeRuleSnapshot.favoriteId) ||
         (!boundFavorite && (existing.parkingName || '') === record.parkingName))) {
      // 编辑时绑定未变：保留保存时锁定的费率快照，不追溯改价
      record.feeRuleSnapshot = existing.feeRuleSnapshot;
    } else {
      record.feeRuleSnapshot = store.bindFeeRuleSnapshot(boundFavorite, store.getFeeSettings());
    }

    const vehicle = this.data.vehicles.find((v) => v.id === record.vehicleId);
    if (vehicle) {
      record.vehicleName = vehicle.name || '';
      record.vehiclePlateTail = vehicle.plateTail || '';
      record.vehicleColor = vehicle.color || '';
    } else if (existing && existing.vehicleId === record.vehicleId) {
      // 车辆已被删除时保留记录里的车辆快照
      record.vehicleName = existing.vehicleName || '';
      record.vehiclePlateTail = existing.vehiclePlateTail || '';
      record.vehicleColor = existing.vehicleColor || '';
    }

    this.setData({ saving: true });
    try {
      store.upsertRecord(record);
    } catch (e) {
      this.setData({ saving: false });
      wx.showToast({ title: '保存失败，本地空间可能不足', icon: 'none' });
      return;
    }
    // 保存成功后，删除编辑时被移除的原有照片文件
    const removedOriginals = this._formOriginalPhotos.filter(
      (p) => record.photos.indexOf(p) < 0
    );
    photosUtil.removeUnreferencedPhotoFiles(removedOriginals, store.loadRecords());
    this._formOriginalPhotos = [];
    this._formAddedPhotos = [];
    // 保存后一次 setData 同时关表单+刷新当前记录，避免回调竞态导致记录不显示
    this.refresh({ saving: false, formVisible: false, editingId: '', selectedId: record.id, showGpsWarning: !!(record.accuracy && record.accuracy > 50) });
    wx.showToast({ title: existing ? '已更新' : '停车位置已记录', icon: 'success' });
  },

  navigateToCar() {
    const r = this.data.selected;
    if (!r) return;
    if (!r.hasLocation) {
      wx.showToast({ title: '这条记录没有定位，请按楼层/车位号找车', icon: 'none' });
      return;
    }
    wx.openLocation({
      latitude: r.latitude,
      longitude: r.longitude,
      name: r.parkingName || r.locationName || '停车位置',
      address: r.address || r.spotText || '',
      scale: 18,
      fail: () => wx.showToast({ title: '打开地图失败', icon: 'none' })
    });
  },

  endParking() {
    const r = this.data.selected;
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
          this.refresh();
          return;
        }
        this.refresh({ selectedId: '', formVisible: false, editingId: '', showGpsWarning: false });
        wx.showToast({ title: '已结束，记录移入历史', icon: 'success' });
      }
    });
  },
  deleteRecord() {
    const r = this.data.selected;
    if (!r || this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '删除记录',
      content: '删除后这条停车记录和照片将无法恢复，确定删除吗？',
      confirmText: '删除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        store.deleteRecord(r.id);
        photosUtil.removeUnreferencedPhotoFiles(r.photos || [], store.loadRecords());
        this.refresh({ selectedId: '' });
        wx.showToast({ title: '已删除', icon: 'success' });
      }
    });
  }
});
