const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');
const geo = require('../../utils/geo');
const { formatDateTime, formatDuration, calcFee, formatMoney, freeTimeStatus } = require('../../utils/time');
const { buildShareQuery, findNearbyFavorite, parseSpotSelection, spotDisplayText, chargingInfo, easySpotText, closingWarning, closingFormTip, favoriteForRecord, validateIdleFeeForm, payQrForRecord } = require('../../utils/features');
const { buildAtlas } = require('../../utils/stats');
const { buildProvinceAtlas } = require('../../utils/chinaMap');
const { renderChinaCanvas } = require('../../utils/chinaMapDraw');
const eggs = require('../../utils/eggs');

function spotTextOf(r) { return spotDisplayText(r); }

// 楼层/区域快捷：只保持选中状态，单独保存到 form.floor/form.area，不写进备注；
// 备注只写车位等手填内容。展示时再组合楼层+区域+备注。
const FLOOR_QUICK = ['B3', 'B2', 'B1', '1F', '2F', '3F'];
const AREA_QUICK = ['A区', 'B区', 'C区', 'D区', 'E区', 'F区'];
function floorValue(label) { return label + '层'; }
function quickChipsOf(form) {
  const f = form || {};
  return {
    floorQuickChips: FLOOR_QUICK.map((label) => ({ label, value: floorValue(label), active: f.floor === floorValue(label) })),
    areaQuickChips: AREA_QUICK.map((label) => ({ label, value: label, active: f.area === label }))
  };
}
function isFavoriteSaved(parkingName, favorites) {
  const name = String(parkingName || '').trim();
  return !!name && (favorites || []).some((f) => String(f.name || '').trim() === name);
}
/** 定位展示文本：坐标保留 6 位小数，精度取整。 */
function withLocationText(loc) {
  if (!loc) return null;
  return Object.assign({}, loc, {
    latitudeText: geo.formatCoordinate(loc.latitude),
    longitudeText: geo.formatCoordinate(loc.longitude),
    accuracyText: geo.formatAccuracy(loc.accuracy)
  });
}

/** 标注图标识：文件名带 _annotated 标记，或记录 annotatedPhotos 列表命中（旧标注图靠后者）。 */
function isAnnotatedPhoto(annotatedPhotos, photoPath) {
  if (!photoPath) return false;
  if (/_annotated\.[a-zA-Z0-9]+(\?.*)?$/.test(String(photoPath))) return true;
  return Array.isArray(annotatedPhotos) && annotatedPhotos.indexOf(photoPath) >= 0;
}
function photoItemsOf(photos, annotatedPhotos) {
  return (photos || []).map((photo) => ({ path: photo, annotated: isAnnotatedPhoto(annotatedPhotos, photo) }));
}

function decorate(r, premium, favorites) {
  const hasLocation = geo.isValidLocation(r.latitude, r.longitude);
  // 只按保存时锁定的费率快照估算，没绑规则不估算
  const effective = store.resolveFeeSettings(r);
  const fee = calcFee(r.createdAt, Date.now(), effective);
  const free = freeTimeStatus(r.createdAt, Date.now(), effective.freeMinutes);
  const chargeType = store.effectiveChargeType(r);
  return Object.assign({}, r, {
    chargeType,
    chargeText: chargeType === 'free' ? '免费停车' : chargeType === 'paid' ? '收费停车' : '',
    title: r.parkingName || r.locationName || '停车记录',
    spotText: spotTextOf(r),
    luckySpot: eggs.luckySpotOf(r),
    heartText: (() => { const h = eggs.heartEgg(r.createdAt); if (h) eggs.markSeen('heart:' + h.minutes); return h ? h.text : ''; })(),
    crossYearText: eggs.crossYearText(r),
    createdText: formatDateTime(r.createdAt),
    durationText: formatDuration(Date.now() - r.createdAt),
    feeText: fee.fee === null ? '' : formatMoney(fee.fee),
    freeText: free.enabled ? free.text : '',
    freeState: free.state,
    chargingText: chargingInfo(r).text,
    chargingWarningText: chargingInfo(r).warningText,
    closingWarningText: closingWarning(r, favorites),
    payQrPhoto: payQrForRecord(r, favorites),
    chargingFeeText: chargingInfo(r).chargingFeeText,
    chargingStatus: chargingInfo(r).status,
    vehicleText: r.vehicleName ? r.vehicleName + (r.vehiclePlateTail ? ' · 车牌尾号 ' + r.vehiclePlateTail : '') + (r.vehicleColor ? ' · ' + r.vehicleColor : '') : '',
    hasLocation,
    accuracyText: geo.formatAccuracy(r.accuracy),
    photoItems: photoItemsOf(r.photos, r.annotatedPhotos),
    markers: hasLocation
      ? [{ id: 1, latitude: r.latitude, longitude: r.longitude, title: '我的爱车', width: 28, height: 36 }]
      : []
  });
}

// 表单费率只带出该停车场/记录自己的规则。
function feeFormFromRule(rule) {
  const own = store.normalizeFeeRule(rule);
  return {
    freeMinutes: own.freeMinutes === null ? '' : String(own.freeMinutes),
    hourlyFee: own.hourlyFee === null ? '' : String(own.hourlyFee),
    capFee: own.capFee === null ? '' : String(own.capFee)
  };
}
function cloneJson(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function formStateOf(data) {
  return {
    form: cloneJson(data.form),
    formChargeType: data.formChargeType || '',
    formFee: cloneJson(data.formFee),
    formLocation: cloneJson(data.formLocation || null),
    formFavoriteId: data.formFavoriteId || '',
    recognizedTip: data.recognizedTip || '',
    easySpotTip: data.easySpotTip || '',
    formClosingTip: data.formClosingTip || '',
    formIdleFeeRate: data.formIdleFeeRate||'', formIdleFeeUnit: data.formIdleFeeUnit||'minute', formIdleFeeFreeMinutes: data.formIdleFeeFreeMinutes||''
  };
}
// 取消带出：只恢复带出后用户没再改过的字段，用户后来手填的内容保留。
function restoredFormState(before, after, current) {
  const out = {
    form: cloneJson(current.form),
    formChargeType: current.formChargeType || '',
    formFee: cloneJson(current.formFee),
    formLocation: cloneJson(current.formLocation || null),
    formFavoriteId: before.formFavoriteId || '',
    recognizedTip: before.recognizedTip || '',
    easySpotTip: before.easySpotTip || '',
    formClosingTip: before.formClosingTip || '',
    formIdleFeeRate: current.formIdleFeeRate||'', formIdleFeeUnit: current.formIdleFeeUnit||'minute', formIdleFeeFreeMinutes: current.formIdleFeeFreeMinutes||''
  };
  ['parkingName', 'floor', 'area', 'note'].forEach((k) => {
    if (current.form[k] === after.form[k]) out.form[k] = before.form[k];
  });
  if ((current.formChargeType || '') === (after.formChargeType || '')) out.formChargeType = before.formChargeType || '';
  ['freeMinutes', 'hourlyFee', 'capFee'].forEach((k) => {
    if (String(current.formFee[k] || '') === String(after.formFee[k] || '')) out.formFee[k] = before.formFee[k];
  });
  ['formIdleFeeRate','formIdleFeeUnit','formIdleFeeFreeMinutes'].forEach((k)=>{ if(String(current[k]||'')===String(after[k]||'')) out[k]=before[k]; });
  if (JSON.stringify(current.formLocation || null) === JSON.stringify(after.formLocation || null)) {
    out.formLocation = cloneJson(before.formLocation || null);
  }
  return out;
}
// 自动识别只补空字段：已手选的收费类型、已填的费率项一律不覆盖。
function chargePatchOnlyEmpty(fav, data) {
  const type = store.effectiveChargeType(fav);
  const patch = {};
  if (!type) return patch;
  if (data.formChargeType && data.formChargeType !== type) return patch;
  if (!data.formChargeType) patch.formChargeType = type;
  if (type === 'paid') {
    const favFee = feeFormFromRule(fav.feeRule);
    const formFee = Object.assign({}, data.formFee);
    let changed = false;
    ['freeMinutes', 'hourlyFee', 'capFee'].forEach((k) => {
      if (!String(formFee[k] || '').trim() && favFee[k]) { formFee[k] = favFee[k]; changed = true; }
    });
    if (changed) patch.formFee = formFee;
  }
  return patch;
}
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function dateValueOf(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function timeValueOf(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function parseStartDateTime(dateStr, timeStr) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(timeStr || ''));
  if (!dm || !tm) return null;
  const y = Number(dm[1]); const mo = Number(dm[2]); const da = Number(dm[3]);
  const hh = Number(tm[1]); const mi = Number(tm[2]);
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || hh > 23 || mi > 59) return null;
  const d = new Date(y, mo - 1, da, hh, mi, 0, 0);
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null;
  return d.getTime();
}
function parseFormFee(formFee) {
  const rule = { freeMinutes: null, hourlyFee: null, capFee: null };
  for (const field of ['freeMinutes', 'hourlyFee', 'capFee']) {
    const raw = String(formFee && formFee[field] != null ? formFee[field] : '').trim();
    if (!raw) continue;
    const n = Number(raw);
    if (!isFinite(n) || n < 0 || n > 100000) return null;
    rule[field] = field === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
  }
  return rule;
}
function chargePatchFromFavorite(fav) {
  const type = store.effectiveChargeType(fav);
  if (type === 'free') return { formChargeType: 'free', formFee: { freeMinutes: '', hourlyFee: '', capFee: '' } };
  if (type === 'paid') return { formChargeType: 'paid', formFee: feeFormFromRule(fav.feeRule) };
  return {};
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
    form: { parkingName: '', floor: '', area: '', note: '' },
    floorQuickChips: quickChipsOf(null).floorQuickChips,
    areaQuickChips: quickChipsOf(null).areaQuickChips,
    formLocation: null,
    formPhotos: [],
    formPhotoItems: [],
    photoLimit: config.FREE_PHOTO_LIMIT,
    locating: false,
    choosing: false,
    addingPhotos: false,
    saving: false,
    vehicles: [],
    favorites: [],
    places: [],
    placesMoreCount: 0,
    navFavorites: [],
    navFavoritesMoreCount: 0,
    storageWarning: '',
    formVehicleId: '',
    recognizedTip: '',
    easySpotTip: '',
    formClosingTip: '',
    formFavoriteId: '',
    formFavoriteSaved: false,
    formChargeType: '',
    formCharging: false,
    formChargingStatus: 'charging',
    formChargingPileNote: '',
    formChargingDate: '',
    formChargingTime: '',
    formChargingSpeed: '',
    formChargingFee: '',
    formIdleFeeRate: '', formIdleFeeUnit: 'minute', formIdleFeeFreeMinutes: '',
    formTempEv: false,
    formIsEv: false,
    formFee: { freeMinutes: '', hourlyFee: '', capFee: '' },
    // 停车开始时间（可调整）：日期 + 时间两个 picker
    formStartDate: '',
    formStartTime: '',
    formStartMaxDate: '',
    // 同车已有进行中记录时的表单内提醒
    vehicleConflictText: '',
    shareConfirmVisible: false,
    atlasLitCount: 0,
    atlasTotalCount: 0,
    atlasLitNamesText: '',
    provinceLitCount: 0,
    provinceLitNames: [],
    provinceChips: [],
    provinceMoreCount: 0,
    provinceProgress: 0,
    atlasProgress: 0,
    // 彩蛋：庆祝横幅/烟花/徽章（克制触发，见 utils/eggs）
    eggBanner: null,
    eggClosing: false,
    fireworksVisible: false,
    fireworksParticles: [],
    streakBadge: false,
    streakDays: 0,
    atlasGold: false,
    parkingMaster: false,
    festival: null,
    festivalParticles: [],
    weatherMood: null,
    tapScene: null,
    carHonking: false
    // 定位提示不存状态：详情/表单按当前定位三态（无定位/精度差/正常）互斥派生，
    // 定位失败只弹一次窗，不再叠加横幅，避免重复与过期误报。
  },

  _timer: null,
  _formSession: 0,
  _navBusy: false,
  _modalBusy: false,
  _formOriginalPhotos: [],
  _formAddedPhotos: [],
  _favoriteBring: null,
  _autoDismissedFavoriteId: '',
  _vehicleConflictConfirmedKey: '',
  _eggTimer: null,
  _honkTimer: null,
  _locGen: 0,
  _photoGen: 0,
  _pageVisible: true,
  _unloaded: false,
  _favoriteTapGuardUntil: 0,
  _deletedVehicleNotifiedId: '',
  _tapSceneTimer: null,
  _suppressEggDismissUntil: 0,

  onLoad() {
    this._dataEpoch = store.getDataEpoch();
    this._coldStart = true;
    this.refresh();
  },

  onShow() {
    this._pageVisible = true;
    // 跨 tab 清除/导入后旧表单失效：关掉表单清干净，避免把已删数据存回去
    const epoch = store.getDataEpoch();
    if (this._dataEpoch !== undefined && epoch !== this._dataEpoch && this.data.formVisible) {
      this._formSession += 1;
      photosUtil.removePhotoFiles(this._formAddedPhotos);
      this._formAddedPhotos = [];
      this._formOriginalPhotos = [];
      this._favoriteBring = null;
      this.resetFormState();
      wx.showToast({ title: '数据已更新，旧表单已关闭', icon: 'none' });
    } else if (this.data.formVisible) {
      this.validateFormReferences();
    }
    this._dataEpoch = epoch;
    // 跨午夜后 picker 上限跟到今天（表单开着过夜也不卡在昨天）
    if (this.data.formVisible && this.data.formStartMaxDate !== dateValueOf(Date.now())) {
      this.setData({ formStartMaxDate: dateValueOf(Date.now()) });
    }
    // 冷启动 onLoad 刚刷新过，紧接着的首次 onShow 不再重复全量刷新+重绘地图
    if (this._coldStart) this._coldStart = false;
    else {
      // 从图鉴等页面回退：原生 canvas 位图可能已被丢弃，强制重绘一帧（状态没变也要画）
      this._atlasForceRedraw = true;
      this.refresh();
    }
    this.startTimer();
  },

  /** 表单引用的记录/车辆/常用停车场已不存在时，清掉失效引用（编辑中的记录没了则关表单）。 */
  validateFormReferences() {
    if (this.data.editingId) {
      const rec = store.getRecordById(this.data.editingId);
      if (!rec || rec.status !== 'active') {
        this._formSession += 1;
        photosUtil.removePhotoFiles(this._formAddedPhotos);
        this._formAddedPhotos = [];
        this._favoriteBring = null;
        this.resetFormState();
        wx.showToast({ title: '这条记录已不存在，表单已关闭', icon: 'none' });
        return;
      }
    }
    const patch = {};
    if (this.data.formVehicleId && !store.getVehicles().some((v) => v.id === this.data.formVehicleId)) {
      const editingRec = this.data.editingId ? store.getRecordById(this.data.editingId) : null;
      if (editingRec && editingRec.vehicleId === this.data.formVehicleId) {
        // 编辑中的车辆已被删：保留车辆 id 与充电状态，保存时沿用记录里的车辆快照，不悄悄丢充电
        patch.formIsEv = editingRec.vehiclePowerType === 'ev' || !!this.data.formIsEv;
      } else {
        // 新建时选的车被删：清掉失效 id，但新能源/充电填写转临时新能源保留
        patch.formVehicleId = '';
        patch.formTempEv = !!this.data.formIsEv;
        patch.formIsEv = !!this.data.formIsEv;
      }
      if (this._deletedVehicleNotifiedId !== this.data.formVehicleId) {
        this._deletedVehicleNotifiedId = this.data.formVehicleId;
        wx.showToast({ title: '原车辆已被删除，已保留车辆与充电信息', icon: 'none', duration: 2600 });
      }
    }
    if (this.data.formFavoriteId && !store.getFavorites().some((x) => x.id === this.data.formFavoriteId)) {
      patch.formFavoriteId = '';
      patch.easySpotTip = '';
      patch.formClosingTip = '';
      patch.recognizedTip = '';
      this._favoriteBring = null;
    }
    if (Object.keys(patch).length) this.setData(patch);
  },

  /** 保存/取消/失效后把表单清回空白，不留上一条的残留。 */
  resetFormState() {
    // 作废所有在途定位/选点/加照片回调，旧回调不得写回或清新标志
    this._locGen += 1;
    this._photoGen += 1;
    // 表单关闭后图鉴 canvas 会重建，下一次 refresh 强制重绘地图
    if (this.data.formVisible) this._atlasForceRedraw = true;
    const now = Date.now();
    this.setData({
      formVisible: false, editingId: '', saving: false,
      locating: false, choosing: false, addingPhotos: false,
      formStartDate: dateValueOf(now), formStartTime: timeValueOf(now),
      formStartMaxDate: dateValueOf(now),
      formChargingDate: dateValueOf(now), formChargingTime: timeValueOf(now),
      form: { parkingName: '', floor: '', area: '', note: '' },
      formLocation: null, formPhotos: [], formPhotoItems: [],
      recognizedTip: '', easySpotTip: '', formClosingTip: '',
      formFavoriteId: '', formFavoriteSaved: false, formChargeType: '',
      formCharging: false, formChargingStatus: 'charging', formChargingPileNote: '',
      formChargingSpeed: '', formChargingFee: '',
      formIdleFeeRate: '', formIdleFeeUnit: 'minute', formIdleFeeFreeMinutes: '',
      formTempEv: false, formIsEv: false,
      formFee: { freeMinutes: '', hourlyFee: '', capFee: '' },
      formVehicleId: '', vehicleConflictText: '', shareConfirmVisible: false,
      floorQuickChips: quickChipsOf(null).floorQuickChips,
      areaQuickChips: quickChipsOf(null).areaQuickChips
    });
  },

  onHide() {
    this._pageVisible = false;
    // 注意：地图选点/拍照选图会打开微信原生页面，同样触发 onHide，
    // 不能在这里作废在途回调，否则选完回来结果被丢弃、看起来没反应。
    // 回调只由表单关闭/清除/卸载作废（resetFormState/clearFormLocation/onUnload），
    // busy 标志也留给回调自己清。
    this.stopTimer();
    this.clearEggTimer();
    this.clearTapScene();
    if (this._honkTimer) { clearTimeout(this._honkTimer); this._honkTimer = null; }
    if (this.data.eggBanner || this.data.carHonking) this.setData({ eggBanner: null, eggClosing: false, fireworksVisible: false, carHonking: false });
  },

  onUnload() {
    this._unloaded = true;
    this._pageVisible = false;
    this._locGen += 1;
    this._photoGen += 1;
    this.stopTimer();
    this.clearEggTimer();
    this.clearTapScene();
    if (this._honkTimer) { clearTimeout(this._honkTimer); this._honkTimer = null; }
  },

  clearTapScene() {
    if (this._tapSceneTimer) { clearTimeout(this._tapSceneTimer); this._tapSceneTimer = null; }
    if (this.data.tapScene) this.setData({ tapScene: null });
  },

  /**
   * 点天气/节日小标签：无背景实心小车驶入停车位 + 小太阳/小月亮从状态卡后升起，约 4.6 秒自动消失。
   * 动画层 pointer-events:none 全程穿透点击，不挡任何操作；连点从头重播。
   */
  playTapScene() {
    if (this._tapSceneTimer) { clearTimeout(this._tapSceneTimer); this._tapSceneTimer = null; }
    const base = eggs.tapScene();
    const scene = { night: base.night, dusk: base.dusk };
    // 先卸载再挂载，保证连点时 CSS 动画从头播放
    this.setData({ tapScene: null }, () => {
      if (this._unloaded || !this._pageVisible) return;
      this.setData({ tapScene: scene });
      this._tapSceneTimer = setTimeout(() => {
        this._tapSceneTimer = null;
        if (!this._unloaded && this._pageVisible) this.setData({ tapScene: null });
      }, 4650);
    });
  },

  clearEggTimer() {
    if (this._eggTimer) { clearTimeout(this._eggTimer); this._eggTimer = null; }
  },
  dismissEgg() {
    if (Date.now() < this._suppressEggDismissUntil) return;
    this.clearEggTimer();
    if (!this.data.eggBanner || this.data.eggClosing) return;
    // 先播放离场动画再卸载，避免横幅生硬消失
    this.setData({ eggClosing: true });
    this._eggTimer = setTimeout(() => {
      this._eggTimer = null;
      if (!this._unloaded && this._pageVisible) this.setData({ eggBanner: null, eggClosing: false, fireworksVisible: false });
    }, 280);
  },
  showEggCelebration(lines, withFireworks, withCar) {
    if (!lines.length) return;
    this.clearEggTimer();
    const title = lines[0];
    let kind = 'celebrate';
    let icon = '★';
    if (title.indexOf('新省份') === 0) { kind = 'province'; icon = '★'; }
    else if (title.indexOf('集齐') === 0) { kind = 'atlas'; icon = '★'; }
    else if (title.indexOf('连续记录') === 0) { kind = 'streak'; icon = '★'; }
    else if (title.indexOf('好车位') === 0) { kind = 'lucky'; icon = '★'; }
    else if (title.indexOf('第 100 次') === 0) { kind = 'master'; icon = '★'; }
    else if (title.indexOf('夜深了') === 0) { kind = 'night'; icon = '月'; }
    this.setData({
      eggBanner: { title, lines: lines.slice(1), showCar: !!withCar, kind, icon },
      eggClosing: false,
      fireworksVisible: !!withFireworks,
      fireworksParticles: withFireworks ? eggs.fireworkParticles() : []
    });
    this._eggTimer = setTimeout(() => {
      this._eggTimer = null;
      if (!this._unloaded && this._pageVisible) this.dismissEgg();
    }, 4600);
  },

  honkCar() {
    eggs.markSeen('honk');
    this._suppressEggDismissUntil = Date.now() + 700;
    this._suppressAtlasUntil = Date.now() + 700;
    if (this._honkTimer) clearTimeout(this._honkTimer);
    this.setData({ carHonking: false }, () => {
      if (this._unloaded || !this._pageVisible) return;
      this.setData({ carHonking: true });
      if (wx.vibrateShort) { try { wx.vibrateShort({ type: 'light', fail: () => {} }); } catch (e) {} }
      this._honkTimer = setTimeout(() => { this._honkTimer = null; if (!this._unloaded && this._pageVisible) this.setData({ carHonking: false }); }, 1050);
    });
  },

  startTimer() {
    this.stopTimer();
    this._timer = setInterval(() => {
      if (!this.data.formVisible) this.refresh();
      else if (this.data.formStartMaxDate !== dateValueOf(Date.now())) {
        this.setData({ formStartMaxDate: dateValueOf(Date.now()) });
      }
    }, 30000);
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
    const favorites = store.getFavorites();
    const allPlaces = store.getPlaces().filter((p) => geo.isValidLocation(p.latitude, p.longitude));
    const allNavFavorites = favorites.filter((f) => geo.isValidLocation(f.latitude, f.longitude));
    // 快捷导航 chip 上限：每组最多 6 个，其余收进「+N 更多」去管理页，避免首页被 chip 淹没
    const places = allPlaces.slice(0, 6);
    const navFavorites = allNavFavorites.slice(0, 6);
    const activeRecords = store.getActiveRecords().map((r) => decorate(r, premium, favorites));
    let selectedId = patch.selectedId !== undefined ? patch.selectedId : this.data.selectedId;
    if (!activeRecords.some((r) => r.id === selectedId)) {
      selectedId = activeRecords.length ? activeRecords[0].id : '';
    }
    const selected = activeRecords.find((r) => r.id === selectedId) || null;
    // 选中记录变化/消失/打开表单时，旧分享确认面板必须清掉，避免确认的是另一条
    if (patch.shareConfirmVisible === undefined &&
        (selectedId !== this.data.selectedId || !selected || patch.formVisible === true)) {
      patch.shareConfirmVisible = false;
    }
    const formVisible = patch.formVisible !== undefined ? patch.formVisible : this.data.formVisible;
    const formJustClosed = !!this.data.formVisible && formVisible === false;
    // 快捷导航与图鉴只在未停车且表单关闭时显示；图鉴从隐藏变回显示时 canvas 是重建的，必须强制重绘
    const atlasWasHidden = !!this.data.formVisible || this.data.activeRecords.length > 0;
    const atlasVisible = !formVisible && activeRecords.length === 0;
    const atlasJustShown = atlasWasHidden && atlasVisible;
    const effVehicleId = patch.formVehicleId !== undefined ? patch.formVehicleId : this.data.formVehicleId;
    const effEditingId = patch.editingId !== undefined ? patch.editingId : this.data.editingId;
    const effForm = patch.form !== undefined ? patch.form : this.data.form;
    const vehiclesNow = store.getVehicles();
    const effTempEv = patch.formTempEv !== undefined ? patch.formTempEv : this.data.formTempEv;
    const effVehicle = vehiclesNow.find((v) => v.id === effVehicleId);
    const editingRecForEv = effEditingId ? store.getRecordById(effEditingId) : null;
    const formIsEv = !!(effVehicle && effVehicle.powerType === 'ev') || (!effVehicleId && !!effTempEv) ||
      (!effVehicle && !!effVehicleId && !!editingRecForEv && editingRecForEv.vehicleId === effVehicleId && editingRecForEv.vehiclePowerType === 'ev');
    const quickChips = quickChipsOf(effForm);
    const allRecords = store.getHistoryRecords().concat(store.getActiveRecords());
    const atlas = buildAtlas(allRecords, favorites);
    const provinceAtlas = buildProvinceAtlas(allRecords);
    const streak = eggs.streakInfo(allRecords);
    const festival = eggs.festivalEgg();
    if (festival) eggs.markSeen('festival:' + festival.key + ':' + new Date().getFullYear());
    this.setData(Object.assign({}, patch, {
      premium,
      showPremiumFeatures,
      activeRecords,
      selectedId,
      selected,
      photoLimit: premium ? config.PREMIUM_PHOTO_LIMIT : config.FREE_PHOTO_LIMIT,
      vehicles: vehiclesNow,
      formIsEv,
      favorites,
      places,
      placesMoreCount: Math.max(0, allPlaces.length - places.length),
      navFavorites,
      navFavoritesMoreCount: Math.max(0, allNavFavorites.length - navFavorites.length),
      storageWarning: store.getDataHealth().warning,
      formFavoriteSaved: isFavoriteSaved(effForm && effForm.parkingName, favorites),
      vehicleConflictText: formVisible ? this.vehicleConflictTextFor(effVehicleId, effEditingId) : '',
      atlasLitCount: atlas.litCount,
      atlasTotalCount: atlas.totalCount,
      atlasLitNamesText: atlas.places.filter((x) => x.lit).slice(0, 4).map((x) => x.name).join('、'),
      provinceLitCount: provinceAtlas.litCount,
      provinceLitNames: provinceAtlas.litNames,
      provinceChips: provinceAtlas.litNames.slice(0, 6),
      provinceMoreCount: Math.max(0, provinceAtlas.litCount - 6),
      provinceProgress: provinceAtlas.totalCount ? Math.round(provinceAtlas.litCount / provinceAtlas.totalCount * 100) : 0,
      atlasProgress: atlas.totalCount ? Math.round(atlas.litCount / atlas.totalCount * 100) : 0,
      streakBadge: streak.badge,
      streakDays: streak.current,
      atlasGold: eggs.atlasGold(atlas.litCount),
      parkingMaster: eggs.parkingMasterBadge(allRecords),
      festival,
      festivalParticles: festival ? eggs.festivalParticles(festival.theme) : [],
      // 无节日时同一位置显示天气感小图标，节日当天节日标签优先
      weatherMood: festival ? null : eggs.weatherMood(),
      floorQuickChips: quickChips.floorQuickChips,
      areaQuickChips: quickChips.areaQuickChips
    }), () => {
      // 表单打开或正在停车时图鉴卡片不在页面上，不查不存在的 canvas（也不清掉待重绘标记）
      if (!atlasVisible) return;
      // 表单关闭/结束停车后图鉴卡片（含 canvas）是 wx:if 重建的，节点可能被复用但位图已清，强制重绘
      const force = !!this._atlasForceRedraw || formJustClosed || atlasJustShown;
      this._atlasForceRedraw = false;
      renderChinaCanvas(this, '#provinceCanvasMini', provinceAtlas.litNames, false, { force });
    });
  },

  onShareAppMessage(options) {
    // 从记录卡片点「分享给家人」时，带上这条停车位置（不带本地照片）
    if (options && options.from === 'button' && this.data.selected) {
      const r = this.data.selected;
      return {
        title: '停车位置：' + r.title + (r.spotText ? ' ' + r.spotText : ''),
        // st=分享生成时间，接收页据此提示分享是否已过期
        path: '/pages/shared/shared?' + buildShareQuery(r) + '&st=' + Date.now()
      };
    }
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  },

  // 分享前先提示含精确位置，确认后才出现真正的分享按钮（open-type=share 无法拦截）
  openShareConfirm() {
    if (!this.data.selected) return;
    this.setData({ shareConfirmVisible: true });
  },
  closeShareConfirm() {
    this.setData({ shareConfirmVisible: false });
  },
  noop() {},
  goAtlas() {
    if (this._navBusy || Date.now() < (this._suppressAtlasUntil || 0)) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/stats/stats', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  vehicleConflictFor(vehicleId, editingId) {
    if (!vehicleId) return null;
    return store.getActiveRecords().find((r) => r.id !== editingId && r.vehicleId === vehicleId) || null;
  },
  vehicleConflictTextFor(vehicleId, editingId) {
    const conflict = this.vehicleConflictFor(vehicleId, editingId);
    if (!conflict) return '';
    const vehicle = (this.data.vehicles || []).find((v) => v.id === vehicleId);
    return '提醒：' + (vehicle ? vehicle.name : '这辆车') + '已有一条进行中记录「' +
      (conflict.parkingName || conflict.locationName || '停车记录') + '」（' +
      formatDateTime(conflict.createdAt) + ' 开始），保存前请确认不是重复记录。';
  },

  onShareTimeline() {
    return { title: 'ZParking：停好车记一下，找车不迷路' };
  },

  selectRecord(e) {
    this.setData({ selectedId: e.currentTarget.dataset.id, shareConfirmVisible: false }, () => this.refresh());
  },

  promptUnlock() {
    if (this._unlockModalBusy) return;
    if (config.FIRST_RELEASE_ALL_FREE) {
      wx.showToast({ title: '当前版本高级功能已全部开放', icon: 'none' });
      return;
    }
    if (!config.SHOW_PREMIUM_FEATURES) {
      wx.showToast({ title: '该功能暂未开放', icon: 'none' });
      return;
    }
    this._unlockModalBusy = true;
    wx.showModal({
      title: '功能未解锁',
      content: '完整看完激励视频后可解锁多条停车记录和更多照片。',
      confirmText: '看视频解锁',
      cancelText: '暂不',
      success: (res) => { this._unlockModalBusy = false; if (res.confirm) this.unlock(); },
      fail: () => { this._unlockModalBusy = false; }
    });
  },

  unlock() {
    if (config.FIRST_RELEASE_ALL_FREE || !config.SHOW_PREMIUM_FEATURES) { this.promptUnlock(); return; }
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
    this._formAnnotatedPhotos = [];
    this._favoriteBring = null;
    this._autoDismissedFavoriteId = '';
    this._vehicleConflictConfirmedKey = '';
    this._watermarkPrompted = false;
    this._locGen += 1; this._photoGen += 1;
    const now = Date.now();
    const defaultVehicleId = this.data.vehicles.length === 1 ? this.data.vehicles[0].id : '';
    this.setData({
      formVisible: true,
      locating: false, choosing: false, addingPhotos: false, saving: false,
      editingId: '',
      form: { parkingName: '', floor: '', area: '', note: '' },
      formLocation: null,
      formPhotos: [],
      formPhotoItems: [],
      // 只有一辆车时默认选中，省一步点选
      recognizedTip: '',
      easySpotTip: '',
      formClosingTip: '',
      formFavoriteId: '',
      formFavoriteSaved: false,
      formChargeType: '',
      formCharging: false,
      formChargingStatus: 'charging',
      formChargingPileNote: '',
      formChargingDate: dateValueOf(now),
      formChargingTime: timeValueOf(now),
      formChargingSpeed: '',
      formChargingFee: '', formIdleFeeRate: '', formIdleFeeUnit: 'minute', formIdleFeeFreeMinutes: '',
    formIdleFeeRate: '', formIdleFeeUnit: 'minute', formIdleFeeFreeMinutes: '',
      formTempEv: false,
      formIsEv: !!(this.data.vehicles.find((v) => v.id === defaultVehicleId) || {}).powerType && (this.data.vehicles.find((v) => v.id === defaultVehicleId) || {}).powerType === 'ev',
      formFee: { freeMinutes: '', hourlyFee: '', capFee: '' },
      formStartDate: dateValueOf(now),
      formStartTime: timeValueOf(now),
      formStartMaxDate: dateValueOf(now),
      shareConfirmVisible: false,
      formVehicleId: defaultVehicleId,
      vehicleConflictText: this.vehicleConflictTextFor(defaultVehicleId, ''),
      floorQuickChips: quickChipsOf(null).floorQuickChips,
      areaQuickChips: quickChipsOf(null).areaQuickChips
    });
  },

  startEdit() {
    const r = this.data.selected;
    if (!r) return;
    this._formSession += 1;
    this._formOriginalPhotos = (r.photos || []).slice();
    this._formAddedPhotos = [];
    this._formAnnotatedPhotos = (r.annotatedPhotos || []).slice();
    this._favoriteBring = null;
    this._autoDismissedFavoriteId = '';
    this._vehicleConflictConfirmedKey = '';
    this._watermarkPrompted = false;
    const chargeType = store.effectiveChargeType(r);
    const editFee = chargeType === 'paid' ? feeFormFromRule(r.feeRuleSnapshot) : { freeMinutes: '', hourlyFee: '', capFee: '' };
    const boundFav = favoriteForRecord(r, this.data.favorites);
    this._locGen += 1; this._photoGen += 1;
    if (r.vehicleId && !this.data.vehicles.some((v) => v.id === r.vehicleId)) {
      this._deletedVehicleNotifiedId = r.vehicleId;
      wx.showToast({ title: '原车辆已被删除，已保留车辆与充电信息', icon: 'none', duration: 2600 });
    }
    this.setData({
      formVisible: true,
      locating: false, choosing: false, addingPhotos: false, saving: false,
      editingId: r.id,
      form: Object.assign({ parkingName: r.parkingName || '' }, parseSpotSelection(r)),
      formLocation: r.hasLocation
        ? withLocationText({
            latitude: r.latitude,
            longitude: r.longitude,
            locationName: r.locationName || '',
            address: r.address || '',
            accuracy: r.accuracy || null
          })
        : null,
      formPhotos: (r.photos || []).slice(),
      formPhotoItems: photoItemsOf(r.photos, r.annotatedPhotos),
      recognizedTip: '',
      // 编辑回填空位/关门提示（按绑定 id 优先、名称其次找常用停车场）
      easySpotTip: boundFav ? easySpotText(boundFav) : '',
      formClosingTip: boundFav ? closingFormTip(boundFav) : (r.closingTime ? '关门时间 ' + r.closingTime + '，快关门时首页和一键找车会提醒取车' : ''),
      formFavoriteId: boundFav ? boundFav.id : ((r.feeRuleSnapshot && r.feeRuleSnapshot.favoriteId) || ''),
      formFavoriteSaved: isFavoriteSaved(r.parkingName, this.data.favorites),
      formChargeType: chargeType,
      formCharging: !!chargingInfo(r).enabled,
      formChargingStatus: chargingInfo(r).status || 'charging',
      formChargingPileNote: r.chargingPileNote || '',
      formChargingDate: dateValueOf(r.chargingStartedAt || r.createdAt),
      formChargingTime: timeValueOf(r.chargingStartedAt || r.createdAt),
      formChargingSpeed: r.chargingSpeed || '',
      formChargingFee: r.chargingFee === null || r.chargingFee === undefined ? '' : String(r.chargingFee),
      formIdleFeeRate: r.idleFeeRate==null?'':String(r.idleFeeRate), formIdleFeeUnit: r.idleFeeUnit==='hour'?'hour':'minute', formIdleFeeFreeMinutes: r.idleFeeFreeMinutes==null?'':String(r.idleFeeFreeMinutes),
      formTempEv: !r.vehicleId && r.vehiclePowerType === 'ev',
      formIsEv: r.vehiclePowerType === 'ev' || !!((this.data.vehicles.find((v) => v.id === r.vehicleId) || {}).powerType === 'ev'),
      formFee: editFee,
      formStartDate: dateValueOf(r.createdAt),
      formStartTime: timeValueOf(r.createdAt),
      formStartMaxDate: dateValueOf(Date.now()),
      shareConfirmVisible: false,
      formVehicleId: r.vehicleId || '',
      vehicleConflictText: this.vehicleConflictTextFor(r.vehicleId || '', r.id),
      floorQuickChips: quickChipsOf(parseSpotSelection(r)).floorQuickChips,
      areaQuickChips: quickChipsOf(parseSpotSelection(r)).areaQuickChips
    });
  },

  selectFormVehicle(e) {
    const id = e.currentTarget.dataset.id;
    const nextId = this.data.formVehicleId === id ? '' : id;
    this._vehicleConflictConfirmedKey = '';
    const veh = this.data.vehicles.find((v) => v.id === nextId);
    this.setData({
      formVehicleId: nextId,
      formIsEv: !!(veh && veh.powerType === 'ev') || (!nextId && this.data.formTempEv),
      vehicleConflictText: this.vehicleConflictTextFor(nextId, this.data.editingId)
    });
  },

  onStartDateChange(e) {
    this.setData({ formStartDate: e.detail.value });
  },
  onStartTimeChange(e) {
    this.setData({ formStartTime: e.detail.value });
  },

  applyFavorite(e) {
    if (this.data.addingPhotos) { wx.showToast({ title: '照片保存中，稍后再改停车场信息', icon: 'none' }); return; }
    const fav = this.data.favorites.find((f) => f.id === e.currentTarget.dataset.id);
    if (!fav) return;
    // 带出信息与坐标必须同源：作废在途定位/选点，避免旧坐标配上新带出
    this._locGen += 1;
    if (this.data.locating || this.data.choosing) this.setData({ locating: false, choosing: false });
    if (this.data.formFavoriteId === fav.id) {
      this.cancelFavoriteBring(fav.id);
      return;
    }
    // 切换常用停车场：先把上一个带出的内容恢复干净，再带出新的，避免叠加污染
    let baseData = this.data;
    if (this._favoriteBring) {
      baseData = Object.assign({}, this.data,
        restoredFormState(this._favoriteBring.before, this._favoriteBring.after, this.data));
    }
    const before = formStateOf(baseData);
    const cur = baseData.form;
    const favSpot = parseSpotSelection(fav);
    const form = Object.assign({}, cur, {
      parkingName: fav.name || cur.parkingName,
      floor: favSpot.floor || cur.floor || '',
      area: favSpot.area || cur.area || '',
      note: cur.note || favSpot.note
    });
    const patch = Object.assign({ form, formFavoriteId: fav.id, formFavoriteSaved: true, recognizedTip: '', easySpotTip: easySpotText(fav), formClosingTip: closingFormTip(fav) }, quickChipsOf(form), chargePatchFromFavorite(fav));
    if (patch.formChargeType === undefined) patch.formChargeType = baseData.formChargeType;
    if (patch.formFee === undefined) patch.formFee = cloneJson(baseData.formFee);
    // 手动带出以该停车场为准：没填占位费就覆盖为空，不残留上一个停车场的费率
    patch.formIdleFeeRate = fav.idleFeeRate==null ? '' : String(fav.idleFeeRate);
    patch.formIdleFeeUnit = fav.idleFeeUnit==='hour'?'hour':'minute';
    patch.formIdleFeeFreeMinutes = fav.idleFeeFreeMinutes==null?'':String(fav.idleFeeFreeMinutes);
    if (!baseData.formLocation && geo.isValidLocation(fav.latitude, fav.longitude)) {
      patch.formLocation = withLocationText({
        latitude: fav.latitude, longitude: fav.longitude,
        locationName: fav.name || '', address: fav.address || '', accuracy: null
      });
    } else {
      patch.formLocation = cloneJson(baseData.formLocation || null);
    }
    this._favoriteBring = {
      id: fav.id, source: 'manual', before,
      after: formStateOf(Object.assign({}, baseData, patch))
    };
    if (this._autoDismissedFavoriteId === fav.id) this._autoDismissedFavoriteId = '';
    this.setData(patch);
    wx.showToast({ title: '已带出常用停车场，补车位信息即可', icon: 'none' });
  },

  // 取消选择：恢复到带出前状态（带出后手填改过的内容保留）
  cancelFavoriteBring(favId) {
    if (this.data.addingPhotos) { wx.showToast({ title: '照片保存中，稍后再改停车场信息', icon: 'none' }); return; }
    this._locGen += 1;
    if (this.data.locating || this.data.choosing) this.setData({ locating: false, choosing: false });
    const bring = this._favoriteBring;
    if (bring && bring.id === favId) {
      const restored = restoredFormState(bring.before, bring.after, this.data);
      if (bring.source === 'auto') this._autoDismissedFavoriteId = favId;
      this._favoriteBring = null;
      this.setData(Object.assign({}, restored, quickChipsOf(restored.form), { formFavoriteSaved: isFavoriteSaved(restored.form.parkingName, this.data.favorites) }));
    } else {
      // 编辑已有记录时绑定的常用停车场没有带出快照，只解除绑定，不动记录本身字段
      this._favoriteBring = null;
      this.setData({ formFavoriteId: '', formFavoriteSaved: isFavoriteSaved(this.data.form.parkingName, this.data.favorites), recognizedTip: '', easySpotTip: '', formClosingTip: '' });
    }
    wx.showToast({ title: '已取消常用停车场带出', icon: 'none' });
  },

  saveAsFavorite() {
    if (this._favoriteSaveBusy) return;
    // 双击隔离：刚收藏/取消成功后 600ms 内的连点不弹取消确认、不重复操作
    if (Date.now() < this._favoriteTapGuardUntil) return;
    if (this.data.formFavoriteSaved) {
      // 已收藏可点：先确认，确认后取消收藏（删除该常用停车场），点取消保持已收藏
      if (this._favoriteConfirmBusy) return;
      const savedName = this.data.form.parkingName.trim();
      const fav = store.getFavorites().find((f) => f.id === this.data.formFavoriteId && String(f.name || '').trim() === savedName) ||
        store.getFavorites().find((f) => String(f.name || '').trim() === savedName);
      if (!fav) {
        this.refresh({});
        return;
      }
      this._favoriteConfirmBusy = true;
      wx.showModal({
        title: '取消收藏',
        content: '取消收藏该常用停车场？',
        confirmText: '确认',
        cancelText: '取消',
        success: (res) => {
          if (!res.confirm) return;
          let removed = false;
          try {
            removed = store.deleteFavorite(fav.id);
            if (removed && fav.payQrPhoto) photosUtil.removePhotoFiles([fav.payQrPhoto]);
          } catch (e) {
            wx.showToast({ title: (e && e.userMessage) || '取消收藏失败，请重试', icon: 'none' });
            return;
          }
          if (!removed) {
            wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
            this.refresh({ formFavoriteId: '', easySpotTip: '', formClosingTip: '', recognizedTip: '' });
            return;
          }
          this._favoriteTapGuardUntil = Date.now() + 600;
          if (this._favoriteBring && this._favoriteBring.id === fav.id) this._favoriteBring = null;
          if (this._autoDismissedFavoriteId === fav.id) this._autoDismissedFavoriteId = '';
          this.refresh({
            formFavoriteId: this.data.formFavoriteId === fav.id ? '' : this.data.formFavoriteId,
            recognizedTip: '',
            easySpotTip: this.data.formFavoriteId === fav.id ? '' : this.data.easySpotTip,
            formClosingTip: this.data.formFavoriteId === fav.id ? '' : this.data.formClosingTip
          });
          wx.showToast({ title: '已取消收藏', icon: 'none' });
        },
        complete: () => { this._favoriteConfirmBusy = false; }
      });
      return;
    }
    const form = this.data.form;
    const name = form.parkingName.trim();
    if (!name) {
      wx.showToast({ title: '先填写停车场名称再收藏', icon: 'none' });
      return;
    }
    const existingFav = store.getFavorites().find((f) => String(f.name || '').trim() === name);
    if (existingFav) {
      // 已收藏过：本次记录的车位备注/费率/坐标地址一律不覆盖常用停车场原有内容，
      // 要改常用停车场请到车库里明确编辑。
      // 有别的常用停车场带出进行中时不抢绑定，避免取消带出时对不上快照；
      // 名称相同，保存记录时仍会按名称绑定这个常用停车场的费率。
      if (this.data.formFavoriteId !== existingFav.id &&
          !(this._favoriteBring && this._favoriteBring.id !== existingFav.id)) {
        this.setData({ formFavoriteId: existingFav.id, formFavoriteSaved: true, easySpotTip: easySpotText(existingFav), formClosingTip: closingFormTip(existingFav) });
      }
      wx.showToast({
        title: '已是常用停车场，未覆盖原备注/费率/位置；修改请到车库编辑',
        icon: 'none', duration: 2600
      });
      return;
    }
    const loc = this.data.formLocation;
    const parsedFee = this.data.formChargeType === 'paid' ? parseFormFee(this.data.formFee) : { freeMinutes: null, hourlyFee: null, capFee: null };
    if (!parsedFee) { wx.showToast({ title: '停车费规则请填数字', icon: 'none' }); return; }
    // 收藏新停车场带上表单里已填的占位费，下次带出不用重填
    const idle = validateIdleFeeForm(this.data.formIdleFeeRate, this.data.formIdleFeeFreeMinutes);
    if (!idle.ok) { wx.showToast({ title: idle.error, icon: 'none' }); return; }
    const newId = store.uid();
    this._favoriteSaveBusy = true;
    try {
      store.upsertFavorite({
        id: newId,
        name,
        // 常用楼层/区域选中项带上；不带本次车位备注，避免下次带出旧车位误导
        floor: form.floor || '',
        area: form.area || '',
        note: '',
        parkingChargeType: this.data.formChargeType || '',
        feeRule: parsedFee,
        idleFeeRate: idle.idleFeeRate,
        idleFeeUnit: this.data.formIdleFeeUnit === 'hour' ? 'hour' : 'minute',
        idleFeeFreeMinutes: idle.idleFeeFreeMinutes,
        latitude: loc ? loc.latitude : null,
        longitude: loc ? loc.longitude : null,
        address: loc ? loc.address || '' : ''
      });
    } catch (e) {
      wx.showToast({ title: (e && e.userMessage) || '收藏失败，本地空间可能不足，请重试', icon: 'none' });
      return;
    } finally {
      this._favoriteSaveBusy = false;
    }
    this._favoriteTapGuardUntil = Date.now() + 600;
    this.refresh(this._favoriteBring ? {} : { formFavoriteId: newId, formClosingTip: '' });
    wx.showToast({ title: '已收藏为常用停车场', icon: 'success' });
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
    this._favoriteBring = null;
    this._autoDismissedFavoriteId = '';
    this._vehicleConflictConfirmedKey = '';
    this.resetFormState();
    this.refresh({ formVisible: false, editingId: '', shareConfirmVisible: false });
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    // 加照片期间禁改水印相关字段，避免水印与最终表单不一致
    if (this.data.addingPhotos && (field === 'parkingName' || field === 'note')) return;
    const patch = { ['form.' + field]: e.detail.value };
    if (field === 'parkingName') {
      patch.formFavoriteSaved = isFavoriteSaved(e.detail.value, this.data.favorites);
      // 改名后与绑定的常用停车场对不上：清掉空位/关门提示和绑定，
      // 避免按旧停车场的空位记忆、关门时间误导（保存时按新名重新匹配）
      const bound = this.data.formFavoriteId
        ? this.data.favorites.find((x) => x.id === this.data.formFavoriteId) : null;
      if (bound && String(bound.name || '').trim() !== String(e.detail.value || '').trim()) {
        patch.formFavoriteId = '';
        patch.easySpotTip = '';
        patch.formClosingTip = '';
        patch.recognizedTip = '';
        if (this._favoriteBring && this._favoriteBring.id === bound.id) this._favoriteBring = null;
      } else if (!bound && this.data.formFavoriteId) {
        patch.formFavoriteId = '';
        patch.easySpotTip = '';
        patch.formClosingTip = '';
      }
      // 改名后正好与某个常用停车场同名（且无带出进行中）：重新绑定并回填提示
      if (!this._favoriteBring && !patch.formFavoriteId) {
        const match = this.data.favorites.find((x) =>
          String(x.name || '').trim() === String(e.detail.value || '').trim() && String(e.detail.value || '').trim());
        if (match) {
          patch.formFavoriteId = match.id;
          patch.easySpotTip = easySpotText(match);
          patch.formClosingTip = closingFormTip(match);
        }
      }
    }
    this.setData(patch);
  },

  // 快捷按钮只切换选中状态，不往备注里写任何内容
  toggleQuickNote(e) {
    if (this.data.addingPhotos) { wx.showToast({ title: '照片保存中，稍后再改楼层/区域', icon: 'none' }); return; }
    const kind = e.currentTarget.dataset.kind;
    const value = e.currentTarget.dataset.value;
    const form = Object.assign({}, this.data.form);
    form[kind] = form[kind] === value ? '' : value;
    this.setData(Object.assign({ form }, quickChipsOf(form)));
  },

  selectChargeType(e) {
    const type = e.currentTarget.dataset.type;
    if (this.data.formChargeType === type) {
      this.setData({ formChargeType: '' });
      return;
    }
    if (type === 'paid') {
      const fav = this.data.favorites.find((f) => f.id === this.data.formFavoriteId);
      const hasManual = ['freeMinutes','hourlyFee','capFee'].some((k) => String(this.data.formFee[k] || '').trim());
      this.setData({
        formChargeType: 'paid',
        formFee: hasManual ? this.data.formFee : feeFormFromRule(fav ? fav.feeRule : null)
      });
    } else {
      this.setData({ formChargeType: 'free' });
    }
  },

  toggleCharging() {
    const on = !this.data.formCharging;
    this.setData({
      formCharging: on,
      formChargingStatus: on ? (this.data.formChargingStatus || 'charging') : this.data.formChargingStatus,
      formChargingDate: on && !this.data.formChargingDate ? this.data.formStartDate : this.data.formChargingDate,
      formChargingTime: on && !this.data.formChargingTime ? this.data.formStartTime : this.data.formChargingTime
    });
  },
  toggleTempEv() {
    const on = !this.data.formTempEv;
    this.setData({ formTempEv: on, formIsEv: on && !this.data.formVehicleId });
  },
  selectChargingSpeed(e) {
    const v = e.currentTarget.dataset.speed;
    this.setData({ formChargingSpeed: this.data.formChargingSpeed === v ? '' : v });
  },
  onChargingFeeInput(e) { this.setData({ formChargingFee: e.detail.value }); },
  onIdleFeeInput(e){ this.setData({[e.currentTarget.dataset.field]:e.detail.value}); },
  selectIdleFeeUnit(e){ this.setData({formIdleFeeUnit:e.currentTarget.dataset.unit}); },
  selectChargingStatus(e) {
    this.setData({ formChargingStatus: e.currentTarget.dataset.status });
  },
  onChargingPileInput(e) {
    this.setData({ formChargingPileNote: e.detail.value });
  },
  onChargingDateChange(e) { this.setData({ formChargingDate: e.detail.value }); },
  onChargingTimeChange(e) { this.setData({ formChargingTime: e.detail.value }); },

  // 一键复制车位组合文本（如 B2层 C区 128号），走剪贴板接口
  copySpot() {
    if (this._copyBusy) return;
    const r = this.data.selected;
    const text = r ? (r.spotText || '') : '';
    if (!text) { wx.showToast({ title: '这条记录还没有车位信息', icon: 'none' }); return; }
    this._copyBusy = true;
    ensurePrivacyAuthorize()
      .then(() => {
        wx.setClipboardData({
          data: text,
          success: () => wx.showToast({ title: '车位已复制', icon: 'success' }),
          fail: (err) => {
            console.error('复制车位失败：', (err && err.errMsg) || '');
            wx.showToast({ title: '复制失败，请长按车位信息手动复制', icon: 'none' });
          },
          complete: () => { this._copyBusy = false; }
        });
      })
      .catch(() => { this._copyBusy = false; wx.showToast({ title: '未同意隐私指引，暂时无法复制', icon: 'none' }); });
  },

  // 首页手动切换充电状态：充电中 <-> 已充满
  toggleRecordChargingStatus() {
    if (this._chargingBusy) return;
    const sel = this.data.selected;
    if (!sel || !sel.chargingStatus) return;
    this._chargingBusy = true;
    let latest = null;
    try { latest = store.loadRecords().find((x) => x.id === sel.id); }
    catch (e) { this._chargingBusy = false; wx.showToast({ title: '保存失败，请重试', icon: 'none' }); return; }
    if (!latest || latest.status !== 'active') { this._chargingBusy = false; this.refresh(); return; }
    const wasWaiting = latest.chargingStatus === 'waiting';
    const toFull = latest.chargingStatus === 'charging';
    latest.chargingStatus = toFull ? 'full' : 'charging';
    if (wasWaiting) latest.chargingStartedAt = Date.now(); // 排队结束，充电计时从现在开始
    latest.chargingFullAt = toFull ? Date.now() : null;
    try {
      store.upsertRecord(latest);
    } catch (e) {
      this._chargingBusy = false;
      wx.showToast({ title: (e && e.userMessage) || '保存失败，本地空间可能不足', icon: 'none' });
      return;
    }
    this._chargingBusy = false;
    this.refresh();
    const firstFull = toFull && eggs.markSeen('fullcharge');
    wx.showToast({ title: wasWaiting ? '已开始充电' : firstFull ? '满电出发 ⚡' : toFull ? '已标为已充满' : '已恢复充电中', icon: 'success' });
  },

  onFormFeeInput(e) {
    this.setData({ ['formFee.' + e.currentTarget.dataset.field]: e.detail.value });
  },

  // 定位成功后自动识别附近的常用停车场：只补空字段，不覆盖手填名称/备注/收费类型/费率
  autoRecognizeFavorite(latitude, longitude) {
    if (this.data.formFavoriteId) return; // 用户已手动选择，不覆盖
    const hit = findNearbyFavorite(latitude, longitude, store.getFavorites());
    if (!hit) return;
    const fav = hit.favorite;
    if (fav.id === this._autoDismissedFavoriteId) return; // 用户刚取消过这次识别，不再自动带出
    const before = formStateOf(this.data);
    const cur = this.data.form;
    const favSpot = parseSpotSelection(fav);
    const form = Object.assign({}, cur, {
      parkingName: cur.parkingName || fav.name || '',
      floor: cur.floor || favSpot.floor,
      area: cur.area || favSpot.area,
      note: cur.note || favSpot.note
    });
    const patch = Object.assign({
      form,
      formFavoriteId: fav.id,
      formFavoriteSaved: isFavoriteSaved(form.parkingName, this.data.favorites),
      recognizedTip: '已识别常用停车场「' + fav.name + '」，只补了空着的名称/备注/收费信息；不对就点上方「' + fav.name + '」取消带出',
      easySpotTip: easySpotText(fav),
      formClosingTip: closingFormTip(fav)
    }, quickChipsOf(form), chargePatchOnlyEmpty(fav, this.data));
    if (!String(this.data.formIdleFeeRate||'').trim() && fav.idleFeeRate!=null) { patch.formIdleFeeRate=String(fav.idleFeeRate); patch.formIdleFeeUnit=fav.idleFeeUnit==='hour'?'hour':'minute'; patch.formIdleFeeFreeMinutes=fav.idleFeeFreeMinutes==null?'':String(fav.idleFeeFreeMinutes); }
    this._favoriteBring = {
      id: fav.id, source: 'auto', before,
      after: formStateOf(Object.assign({}, this.data, patch))
    };
    this.setData(patch);
  },

  guideLocationAuth() {
    wx.showModal({
      title: '需要定位权限',
      content: '你之前拒绝了定位授权。开启后才能记录停车位置并导航找车；也可以不开启，手动填写车位信息。',
      confirmText: '去开启',
      cancelText: '手动填写',
      success: (res) => {
        if (!res.confirm) return;
        wx.openSetting({
          success: (settingRes) => {
            if (!this.data.formVisible || this._unloaded) return;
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

  // 定位/选点互斥 + 代次令牌：新操作、清除、关表单、隐藏都会作废旧回调，
  // 旧回调既不写坐标/带出信息，也不清新操作的 locating/choosing 标志。
  _locCurrent(gen, session) {
    return gen === this._locGen && session === this._formSession && this.data.formVisible && !this._unloaded;
  },

  // 新坐标落地前：若旧坐标曾自动识别带出，先恢复带出前状态再识别，
  // 避免新坐标配上旧停车场的名称/费率串位。手动带出保留（用户明确选的）。
  _applyFormLocation(gen, session, loc) {
    if (!this._locCurrent(gen, session)) return false;
    const bring = this._favoriteBring;
    if (bring && bring.source === 'auto') {
      const restored = restoredFormState(bring.before, bring.after, this.data);
      this._favoriteBring = null;
      this.setData(Object.assign({}, restored, quickChipsOf(restored.form), {
        formFavoriteSaved: isFavoriteSaved(restored.form.parkingName, this.data.favorites),
        locating: false, choosing: false, formLocation: loc
      }));
    } else {
      this.setData({ locating: false, choosing: false, formLocation: loc });
    }
    this.autoRecognizeFavorite(loc.latitude, loc.longitude);
    return true;
  },

  getCurrentLocation() {
    if (this.data.locating || this.data.choosing || !this.data.formVisible) return;
    const session = this._formSession;
    const gen = ++this._locGen;
    this.setData({ locating: true });
    ensurePrivacyAuthorize()
      .then(() => {
        if (!this._locCurrent(gen, session)) return;
        this._tryGetLocation(true, session, gen);
      })
      .catch((err) => {
        if (!this._locCurrent(gen, session)) return;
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
  _tryGetLocation(highAccuracy, session, gen) {
    const options = { type: 'gcj02' };
    if (highAccuracy) {
      options.isHighAccuracy = true;
      options.highAccuracyExpireTime = 4000;
    }
    wx.getLocation(Object.assign(options, {
      success: (res) => {
        const applied = this._applyFormLocation(gen, session, withLocationText({
          latitude: res.latitude,
          longitude: res.longitude,
          locationName: '',
          address: '',
          accuracy: res.accuracy || null
        }));
        if (applied) wx.showToast({ title: '已获取当前位置', icon: 'success' });
      },
      fail: (err) => {
        if (!this._locCurrent(gen, session)) return;
        const msg = (err && err.errMsg) || '';
        const kind = classifyError(err);
        if (kind === 'privacy') {
          this.setData({ locating: false });
          wx.showModal({ title: '隐私指引未生效', content: '定位暂时不可用，可先手动填写车位信息并拍照记录。', showCancel: false, confirmText: '知道了' });
          return;
        }
        if (kind === 'auth') {
          this.setData({ locating: false });
          this.guideLocationAuth();
          return;
        }
        if (highAccuracy) {
          console.warn('高精度定位失败，自动重试普通定位：', msg);
          this._tryGetLocation(false, session, gen);
          return;
        }
        // 失败只弹这一次窗，不再叠加横幅提示
        this.setData({ locating: false });
        console.error('定位失败（高精度与普通定位均失败）：', msg);
        wx.showModal({
          title: '定位失败',
          content: '地下停车场信号弱时定位容易失败或偏差较大。可以改用「地图选点」，或直接手动填写车位信息并拍照记录。',
          showCancel: false,
          confirmText: '知道了'
        });
      }
    }));
  },

  chooseOnMap() {
    if (this.data.choosing || this.data.locating || !this.data.formVisible) return;
    const session = this._formSession;
    const gen = ++this._locGen;
    this.setData({ choosing: true });
    ensurePrivacyAuthorize()
      .then(() => {
        if (!this._locCurrent(gen, session)) return;
        const loc = this.data.formLocation;
        const options = {};
        if (loc) {
          options.latitude = loc.latitude;
          options.longitude = loc.longitude;
        }
        wx.chooseLocation(Object.assign(options, {
          success: (res) => {
            const applied = this._applyFormLocation(gen, session, withLocationText({
              latitude: res.latitude,
              longitude: res.longitude,
              locationName: res.name || '',
              address: res.address || '',
              accuracy: null
            }));
            if (applied) wx.showToast({ title: '已选好位置', icon: 'success' });
          },
          fail: (err) => {
            if (!this._locCurrent(gen, session)) return;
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
        if (!this._locCurrent(gen, session)) return;
        this.setData({ choosing: false });
        wx.showToast({ title: '需要同意隐私指引后才能选点', icon: 'none' });
      });
  },

  clearFormLocation() {
    // 清除定位同时作废在途定位/选点，pending 回调不得把坐标写回来
    this._locGen += 1;
    const bring = this._favoriteBring;
    if (bring && bring.source === 'auto') {
      // 自动识别是靠这次定位触发的：清除定位同时恢复带出前状态，
      // 之后重新定位到别处还能重新识别。
      const restored = restoredFormState(bring.before, bring.after, this.data);
      restored.formLocation = null;
      this._favoriteBring = null;
      this.setData(Object.assign({}, restored, quickChipsOf(restored.form), { formFavoriteSaved: isFavoriteSaved(restored.form.parkingName, this.data.favorites), locating: false, choosing: false }));
      return;
    }
    // 手动选的常用停车场只清坐标，名称/收费带出保留；取消带出点上方常用停车场
    this.setData({ formLocation: null, locating: false, choosing: false });
  },

  watermarkLines() {
    const f=this.data.form||{}; const d=new Date(); const pad=(n)=>String(n).padStart(2,'0');
    const time=d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes());
    const spot=[f.floor,f.area,f.note].filter(Boolean).join(' ');
    return [time+(f.parkingName?' · '+f.parkingName:''), spot].filter(Boolean);
  },
  watermarkOne(srcPath, lines) {
    return new Promise((resolve)=>{
      const fail=()=>resolve({ path: srcPath, watermarked: false });
      try{
        wx.getImageInfo({src:srcPath,success:(info)=>{
          const query=wx.createSelectorQuery(); query.select('#watermarkCanvas').fields({node:true}).exec((res)=>{
            if(!res||!res[0]||!res[0].node){fail();return;}
            const canvas=res[0].node; const ctx=canvas.getContext('2d');
            const scale=Math.min(1,1600/Math.max(info.width,info.height));
            const w=Math.max(1,Math.round(info.width*scale)); const h=Math.max(1,Math.round(info.height*scale));
            canvas.width=w; canvas.height=h;
            const img=canvas.createImage();
            img.onload=()=>{
              try{
                ctx.drawImage(img,0,0,w,h);
                // 小图水印按比例缩小：字号随宽高缩放且水印条不超过图高 38%，不遮满小图
                let fontSize=Math.round(Math.min(w*0.032, h*0.09));
                fontSize=Math.max(8, Math.min(64, fontSize));
                let lineH=Math.round(fontSize*1.45); const padX=Math.round(fontSize*0.7);
                let barH=lineH*lines.length+Math.round(fontSize*0.8);
                if (barH > h*0.38) {
                  const scale=(h*0.38)/barH;
                  fontSize=Math.max(6, Math.floor(fontSize*scale));
                  lineH=Math.round(fontSize*1.45);
                  barH=lineH*lines.length+Math.round(fontSize*0.8);
                }
                ctx.fillStyle='rgba(18,24,48,0.72)'; ctx.fillRect(0,h-barH,w,barH);
                ctx.fillStyle='#ffffff'; ctx.font='600 '+fontSize+'px sans-serif'; ctx.textBaseline='middle';
                lines.forEach((line,i)=>{ let text=line; while(text.length>4&&ctx.measureText(text).width>w-padX*2) text=text.slice(0,-2); if(text!==line) text+='…'; ctx.fillText(text,padX,h-barH+lineH*i+lineH/2+Math.round(fontSize*0.2)); });
                wx.canvasToTempFilePath({canvas,fileType:'jpg',quality:0.92,success:(out)=>{
                  photosUtil.persistPhotos([out.tempFilePath]).then((saved)=>{
                    if(saved.length){ photosUtil.removePhotoFiles([srcPath]); resolve({ path: saved[0], watermarked: true }); } else fail();
                  }).catch(fail);
                },fail});
              }catch(e){fail();}
            };
            img.onerror=fail; img.src=srcPath;
          });
        },fail});
      }catch(e){fail();}
    });
  },
  watermarkPhotos(paths) {
    const lines=this.watermarkLines();
    return paths.reduce((chain,p)=>chain.then((acc)=>this.watermarkOne(p,lines).then((out)=>acc.concat([out]))),Promise.resolve([]))
      .then((results)=>({
        paths: results.map((r)=>r.path),
        failedCount: results.filter((r)=>!r.watermarked).length
      }));
  },

  addPhotos() {
    if (this.data.addingPhotos) return;
    // 水印先填再拍 + 不可逆告知：名称/车位还没填时先提醒，填了也明示水印直接写进照片
    const formNow = this.data.form || {};
    const hasWatermarkInfo = !!(String(formNow.parkingName || '').trim() || formNow.floor || formNow.area || String(formNow.note || '').trim());
    if (!hasWatermarkInfo && !this._watermarkPrompted) {
      if (this._modalBusy) return;
      this._modalBusy = true;
      wx.showModal({
        title: '先填停车场/车位再拍照',
        content: '照片会把时间、停车场和车位水印直接写进图片，保存后不可去除。现在还没填停车场名称和车位，建议先填好再拍，水印才完整。',
        confirmText: '先去填写',
        cancelText: '直接拍照',
        success: (res) => {
          this._modalBusy = false;
          if (res.confirm) return;
          this._watermarkPrompted = true;
          this.addPhotos();
        },
        fail: () => { this._modalBusy = false; }
      });
      return;
    }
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
    const photoGen = ++this._photoGen;
    const photoCurrent = () => photoGen === this._photoGen && session === this._formSession && this.data.formVisible && !this._unloaded;
    this.setData({ addingPhotos: true });
    ensurePrivacyAuthorize()
      .then(() => {
        if (!photoCurrent()) return;
        wx.chooseMedia({
          count: limit - current,
          mediaType: ['image'],
          sourceType: ['camera', 'album'],
          sizeType: ['compressed'],
          success: (res) => {
            const tempPaths = (res.tempFiles || []).map((f) => f.tempFilePath);
            if (!tempPaths.length) { if (photoCurrent()) this.setData({ addingPhotos: false }); return; }
            wx.showLoading({ title: '保存照片中' });
            photosUtil
              .persistPhotos(tempPaths)
              .then((persisted) => this.watermarkPhotos(persisted))
              .then((wm) => {
                const savedPaths = wm.paths;
                if (!photoCurrent()) {
                  // 旧回调：只清理自己保存的文件，不清新操作的标志/loading
                  photosUtil.removePhotoFiles(savedPaths);
                  return;
                }
                wx.hideLoading();
                this.setData({ addingPhotos: false });
                const room = Math.max(0, limit - this.data.formPhotos.length);
                const accepted = savedPaths.slice(0, room);
                const excess = savedPaths.slice(room);
                if (excess.length) photosUtil.removePhotoFiles(excess);
                if (!accepted.length) {
                  wx.showToast({ title: savedPaths.length ? '照片已达上限' : '照片保存失败，请重试', icon: 'none' });
                  return;
                }
                if (wm.failedCount > 0) {
                  wx.showToast({ title: wm.failedCount + ' 张照片水印添加失败，已保存原图', icon: 'none', duration: 2600 });
                } else if (accepted.length < tempPaths.length) {
                  wx.showToast({ title: '部分照片保存失败，已保存 ' + accepted.length + ' 张', icon: 'none' });
                }
                this._formAddedPhotos = this._formAddedPhotos.concat(accepted);
                const nextPhotos = this.data.formPhotos.concat(accepted);
                this.setData({
                  formPhotos: nextPhotos,
                  formPhotoItems: photoItemsOf(nextPhotos, this._formAnnotatedPhotos)
                });
              })
              .catch(() => {
                if (!photoCurrent()) return;
                wx.hideLoading();
                this.setData({ addingPhotos: false });
                wx.showToast({ title: '照片保存失败，请重试', icon: 'none' });
              });
          },
          fail: (err) => {
            if (!photoCurrent()) return;
            this.setData({ addingPhotos: false });
            if (classifyError(err) === 'cancel') return;
            wx.showToast({ title: '未能打开相机/相册', icon: 'none' });
          }
        });
      })
      .catch(() => {
        if (!photoCurrent()) return;
        this.setData({ addingPhotos: false });
        wx.showToast({ title: '需要同意隐私指引后才能拍照/选图', icon: 'none' });
      });
  },

  removeFormPhoto(e) {
    // 按 path 删除：双击第二下 path 已不存在直接忽略，不会误删顶上来的下一张
    const path = e.currentTarget.dataset.path;
    const photos = this.data.formPhotos.slice();
    const index = path ? photos.indexOf(path) : -1;
    if (index < 0) return;
    const removed = photos.splice(index, 1)[0];
    // 本次新加的照片被移除时立即删文件；原有照片等保存成功后再删，取消编辑可恢复
    if (this._formAddedPhotos.indexOf(removed) >= 0 && photos.indexOf(removed) < 0) {
      photosUtil.removeUnreferencedPhotoFiles([removed], store.loadRecords());
      this._formAddedPhotos = this._formAddedPhotos.filter((p) => p !== removed);
    }
    this.setData({
      formPhotos: photos,
      formPhotoItems: photoItemsOf(photos, this._formAnnotatedPhotos)
    });
  },

  previewPhoto(e) {
    if (this._previewBusy) return;
    const url = e.currentTarget.dataset.url;
    const source = e.currentTarget.dataset.source;
    const urls =
      source === 'form'
        ? this.data.formPhotos
        : (this.data.selected && this.data.selected.photos) || [];
    if (!url || !urls.length || urls.indexOf(url) < 0) return;
    this._previewBusy = true;
    wx.previewImage({
      current: url, urls,
      complete: () => { setTimeout(() => { this._previewBusy = false; }, 400); }
    });
  },

  saveRecord() {
    if (!this.data.formVisible) return;
    if (this._saveBusy) return;
    if (this.data.addingPhotos) {
      wx.showToast({ title: '照片还在保存中，请稍后再保存停车位置', icon: 'none' });
      return;
    }
    this._saveBusy = true;
    try {
      this._saveRecordImpl();
    } catch (e) {
      console.error('saveRecord failed', e);
      this._modalBusy = false;
      this.setData({ saving: false });
      wx.showToast({ title: (e && e.userMessage) || '保存失败，请重试', icon: 'none' });
    } finally {
      // 同步校验失败/保存完成都释放；冲突确认弹窗期间由 _modalBusy 继续防重
      if (!this._modalBusy) this._saveBusy = false;
      else this._saveBusy = false;
    }
  },

  _saveRecordImpl() {
    if (!this.data.formVisible || this.data.saving) return;
    const form = this.data.form;
    const loc = this.data.formLocation;
    const hasInfo =
      !!loc ||
      form.parkingName.trim() ||
      form.floor || form.area ||
      form.note.trim() ||
      this.data.formPhotos.length > 0;
    if (!hasInfo) {
      wx.showToast({ title: '请先定位，或填写停车场/车位信息', icon: 'none' });
      return;
    }

    const startTs = parseStartDateTime(this.data.formStartDate, this.data.formStartTime);
    if (startTs === null) {
      wx.showToast({ title: '停车开始时间不正确，请重新选择', icon: 'none' });
      return;
    }
    if (startTs > Date.now()) {
      wx.showToast({ title: '停车开始时间不能晚于现在', icon: 'none' });
      return;
    }

    const chargeType = this.data.formChargeType || '';
    const parsedFee = chargeType === 'paid' ? parseFormFee(this.data.formFee) : null;
    if (chargeType === 'paid' && !parsedFee) {
      wx.showToast({ title: '停车费规则请填数字，留空不估算', icon: 'none' });
      return;
    }
    let chargingStartedAt = null;
    const chargingOn = this.data.formCharging && this.data.formIsEv;
    let chargingFee = null;
    if (chargingOn && String(this.data.formChargingFee || '').trim() !== '') {
      chargingFee = Number(this.data.formChargingFee);
      if (!isFinite(chargingFee) || chargingFee < 0 || chargingFee > 100000) {
        wx.showToast({ title: '充电费用请填不小于0的数字', icon: 'none' });
        return;
      }
      chargingFee = Math.round(chargingFee * 100) / 100;
    }
    let idleFeeRate=null, idleFeeFreeMinutes=null;
    if(chargingOn){ const idle=validateIdleFeeForm(this.data.formIdleFeeRate,this.data.formIdleFeeFreeMinutes);
      if(!idle.ok){wx.showToast({title:idle.error,icon:'none'});return;}
      idleFeeRate=idle.idleFeeRate; idleFeeFreeMinutes=idle.idleFeeFreeMinutes; }
    if (chargingOn) {
      chargingStartedAt = parseStartDateTime(this.data.formChargingDate, this.data.formChargingTime);
      if (chargingStartedAt === null) {
        wx.showToast({ title: '充电开始时间不正确，请重新选择', icon: 'none' });
        return;
      }
      if (chargingStartedAt > Date.now()) {
        wx.showToast({ title: '充电开始时间不能晚于现在', icon: 'none' });
        return;
      }
      if (chargingStartedAt < startTs - 60000) {
        wx.showToast({ title: '充电开始时间不能早于停车开始时间', icon: 'none' });
        return;
      }
    }
    const editingId = this.data.editingId;
    const existing = editingId
      ? store.loadRecords().find((r) => r.id === editingId)
      : null;
    if (editingId && (!existing || existing.status !== 'active')) {
      wx.showToast({ title: '这条记录已结束或不存在，请刷新后重试', icon: 'none' });
      this._formSession += 1;
      this._favoriteBring = null;
      this.refresh({ formVisible: false, editingId: '' });
      return;
    }

    // 编辑时没改停车时间就保留原始秒数，不因 picker 只到分钟而悄悄挪动开始时间
    const effectiveStartTs = existing &&
      Math.floor(startTs / 60000) === Math.floor(existing.createdAt / 60000)
      ? existing.createdAt : startTs;

    if (chargingOn && existing && existing.chargingStartedAt &&
        Math.floor(chargingStartedAt / 60000) === Math.floor(existing.chargingStartedAt / 60000)) {
      chargingStartedAt = existing.chargingStartedAt;
    }
    if (chargingStartedAt !== null && chargingStartedAt < effectiveStartTs) chargingStartedAt = effectiveStartTs;

    // 同一辆车已有进行中记录：保存前明确提醒，确认后才继续
    const conflict = this.vehicleConflictFor(this.data.formVehicleId, editingId);
    const conflictKey = conflict ? this.data.formVehicleId + ':' + conflict.id + ':' + editingId : '';
    if (conflict && this._vehicleConflictConfirmedKey !== conflictKey) {
      if (this._modalBusy) return;
      this._modalBusy = true;
      const vehicle = this.data.vehicles.find((v) => v.id === this.data.formVehicleId);
      wx.showModal({
        title: '这辆车已有进行中记录',
        content: (vehicle ? vehicle.name : '这辆车') + '已有一条进行中记录「' +
          (conflict.parkingName || conflict.locationName || '停车记录') + '」（' +
          formatDateTime(conflict.createdAt) + ' 开始）。如果刚才已经记过，请取消并先结束旧记录；确定还要再保存一条吗？',
        confirmText: '仍要保存',
        cancelText: '取消',
        success: (res) => {
          this._modalBusy = false;
          if (!res.confirm) return;
          this._vehicleConflictConfirmedKey = conflictKey;
          if (this.data.formVisible) this.saveRecord();
        },
        fail: () => { this._modalBusy = false; }
      });
      return;
    }

    const record = Object.assign({}, existing || {}, {
      id: existing ? existing.id : store.uid(),
      status: 'active',
      createdAt: effectiveStartTs,
      endedAt: null,
      latitude: loc ? loc.latitude : null,
      longitude: loc ? loc.longitude : null,
      locationName: loc ? loc.locationName || '' : '',
      address: loc ? loc.address || '' : '',
      accuracy: loc ? loc.accuracy || null : null,
      parkingName: form.parkingName.trim(),
      floor: form.floor || '',
      area: form.area || '',
      spot: '',
      note: form.note.trim(),
      photos: this.data.formPhotos.slice(0, this.data.photoLimit),
      vehicleId: this.data.formVehicleId || '',
      parkingChargeType: chargeType,
      vehiclePowerType: this.data.formIsEv ? 'ev' : 'fuel',
      chargingStatus: chargingOn ? this.data.formChargingStatus : '',
      chargingSpeed: chargingOn ? this.data.formChargingSpeed : '',
      chargingFee: chargingOn ? chargingFee : null,
      idleFeeRate: chargingOn ? idleFeeRate : null, idleFeeUnit: this.data.formIdleFeeUnit==='hour'?'hour':'minute', idleFeeFreeMinutes: chargingOn ? idleFeeFreeMinutes : null,
      chargingPileNote: chargingOn ? String(this.data.formChargingPileNote || '').trim() : '',
      chargingStartedAt: chargingOn ? chargingStartedAt : null,
      chargingEndedAt: null,
      chargingFullAt: chargingOn && this.data.formChargingStatus === 'full'
        ? Math.max(chargingStartedAt || 0, (existing && existing.chargingStatus === 'full' && existing.chargingFullAt) || Date.now())
        : null,
      feeSnapshot: null,
      feeRuleSnapshot: null,
      vehicleName: '',
      vehiclePlateTail: '',
      vehicleColor: ''
    });
    // 绑定停车费规则：选中/自动识别的常用停车场优先，手动填写同名也匹配；
    // 保存时锁定费率快照，之后改规则不影响这条记录。
    const favorites = store.getFavorites();
    // 绑定优先级：formFavoriteId > 停车场名 > 定位名（改名时 id 已在输入时清除）
    let boundFavorite = this.data.formFavoriteId
      ? favorites.find((x) => x.id === this.data.formFavoriteId) || null : null;
    if (!boundFavorite && record.parkingName) boundFavorite = favorites.find((x) => String(x.name || '').trim() === record.parkingName) || null;
    if (!boundFavorite && record.locationName) boundFavorite = favorites.find((x) => String(x.name || '').trim() === record.locationName) || null;
    // 绑定停车场消失时保留记录原关门快照，不悄悄清掉提醒
    record.closingTime = boundFavorite ? (boundFavorite.closingTime || '') : ((existing && existing.closingTime) || '');
    if (chargeType === 'paid') {
      // 保存规则快照：表单填写优先，缺项用常用停车场规则；都没填不估算
      const favRule = boundFavorite ? store.normalizeFeeRule(boundFavorite.feeRule) : { freeMinutes: null, hourlyFee: null, capFee: null };
      const merged = {};
      ['freeMinutes', 'hourlyFee', 'capFee'].forEach((k) => {
        merged[k] = parsedFee[k] !== null ? parsedFee[k] : favRule[k];
      });
      record.feeRuleSnapshot = store.makeFeeRuleSnapshot(merged, boundFavorite);
    } else {
      record.feeRuleSnapshot = null;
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

    // 彩蛋判定用保存前快照对比，避免旧省份/旧图鉴在升级后被误庆祝
    const beforeRecords = store.loadRecords();
    const beforeAtlasLit = buildAtlas(beforeRecords, favorites).litCount;
    const beforeParkingCount = eggs.parkingRecordCount(beforeRecords);
    this.setData({ saving: true });
    try {
      store.upsertRecord(record);
    } catch (e) {
      this.setData({ saving: false });
      wx.showToast({ title: (e && e.userMessage) || '保存失败，本地空间可能不足', icon: 'none' });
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
    this._favoriteBring = null;
    this._autoDismissedFavoriteId = '';
    this._vehicleConflictConfirmedKey = '';
    this._watermarkPrompted = false;
    this.resetFormState();
    this.refresh({ saving: false, formVisible: false, editingId: '', selectedId: record.id, shareConfirmVisible: false });
    // 彩蛋庆祝（合并成一条横幅，不叠弹窗）：新省份/图鉴10个带烟花
    const afterRecords = store.loadRecords();
    const eggLines = [];
    let eggFireworks = false;
    eggs.newProvinces(beforeRecords, afterRecords).forEach((name) => {
      if (eggs.markSeen('province:' + name)) {
        eggLines.push('新省份点亮：' + name);
        eggFireworks = true;
      }
    });
    const afterAtlasLit = buildAtlas(afterRecords, favorites).litCount;
    if (beforeAtlasLit < 10 && afterAtlasLit >= 10 && eggs.markSeen('atlas10')) {
      eggLines.push('集齐 10 个停车场，图鉴金边徽章');
      eggFireworks = true;
    }
    const streakNow = eggs.streakInfo(afterRecords);
    let eggCar = false;
    if (streakNow.current >= 7 && streakNow.endKey && eggs.markSeen('streak7:' + streakNow.endKey)) {
      eggLines.push('连续记录 ' + streakNow.current + ' 天，徽章到手');
      eggCar = true;
    }
    const lucky = eggs.luckySpotOf(record);
    if (lucky && eggs.markSeen('lucky:' + record.id + ':' + lucky)) {
      eggLines.push('好车位 ' + lucky + '，今天运气不错');
    }
    const afterParkingCount = eggs.parkingRecordCount(afterRecords);
    if (beforeParkingCount < 100 && afterParkingCount >= 100 && eggs.markSeen('parking100')) {
      eggLines.push('第 100 次停车，停车达人徽章到手');
      eggFireworks = true;
    }
    // 新增彩蛋（保存前后图鉴对比，首次解锁才庆祝）
    const eggNames = { freestreak: '省钱达人：连续 3 次免费停车', photo6: '照片达人：一条记录拍满 6 张',
      hours100: '老司机：累计停车 100 小时', twocars: '双车同框：同一天两辆车都停过',
      fullcharge: '满电出发 ⚡' };
    const beforeEggs = {};
    eggs.buildEggAtlas(beforeRecords, favorites).items.forEach((x) => { beforeEggs[x.key] = x.unlocked; });
    eggs.buildEggAtlas(afterRecords, favorites).items.forEach((x) => {
      if (x.unlocked && !beforeEggs[x.key] && eggNames[x.key] && eggs.markSeen('egg:' + x.key)) {
        eggLines.push(eggNames[x.key]);
        eggFireworks = true;
      }
    });
    if (!existing && eggs.isLateNightParking(record.createdAt)) {
      eggs.markSeen('latenight');
      eggLines.push('夜深了，注意休息');
    }
    if (eggLines.length) {
      this.refresh();
      this.showEggCelebration(eggLines, eggFireworks, eggCar);
    } else {
      wx.showToast({ title: existing ? '已更新' : '停车位置已记录', icon: 'success' });
    }
  },

  navigateToPlace(e) {
    if (this._openLocBusy) return;
    const id = e.currentTarget.dataset.id;
    const place = store.getPlaces().find((x) => x.id === id);
    if (!place || !geo.isValidLocation(place.latitude, place.longitude)) {
      wx.showToast({ title: '这个地点没有位置，请到设置里重新选点', icon: 'none' });
      this.refresh();
      return;
    }
    this._openLocBusy = true;
    wx.openLocation({
      latitude: Number(place.latitude), longitude: Number(place.longitude),
      name: place.name || '常用地点', address: place.address || '', scale: 16,
      fail: () => wx.showToast({ title: '打开地图失败，请重试', icon: 'none' }),
      complete: () => { setTimeout(() => { this._openLocBusy = false; }, 500); }
    });
  },

  navigateToFavorite(e) {
    if (this._openLocBusy) return;
    const id = e.currentTarget.dataset.id;
    const fav = store.getFavorites().find((x) => x.id === id);
    if (!fav || !geo.isValidLocation(fav.latitude, fav.longitude)) {
      wx.showToast({ title: '这个停车场还没绑定位置，请到设置里绑定', icon: 'none' });
      this.refresh();
      return;
    }
    this._openLocBusy = true;
    wx.openLocation({
      latitude: Number(fav.latitude), longitude: Number(fav.longitude),
      name: fav.name || '常用停车场', address: fav.address || '', scale: 16,
      fail: () => wx.showToast({ title: '打开地图失败，请重试', icon: 'none' }),
      complete: () => { setTimeout(() => { this._openLocBusy = false; }, 500); }
    });
  },

  goAddPlace() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/place-edit/place-edit', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  goGarage() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/garage/garage', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  openPayQr() {
    if (this._previewBusy) return;
    const url = this.data.selected && this.data.selected.payQrPhoto;
    if (!url) {
      wx.showToast({ title: '这个停车场还没存缴费码，可到常用停车场里添加', icon: 'none' });
      return;
    }
    this._previewBusy = true;
    wx.previewImage({
      current: url, urls: [url],
      fail: () => wx.showToast({ title: '缴费码图片打开失败，可能已被删除，请重新收藏', icon: 'none' }),
      complete: () => { setTimeout(() => { this._previewBusy = false; }, 400); }
    });
  },

  navigateToCar() {
    if (this._openLocBusy) return;
    const r = this.data.selected;
    if (!r) return;
    if (!r.hasLocation) {
      wx.showToast({ title: '这条记录没有定位，请按车位信息找车', icon: 'none' });
      return;
    }
    this._openLocBusy = true;
    wx.openLocation({
      latitude: r.latitude,
      longitude: r.longitude,
      name: r.parkingName || r.locationName || '停车位置',
      address: r.address || r.spotText || '',
      scale: 18,
      fail: () => wx.showToast({ title: '打开地图失败', icon: 'none' }),
      complete: () => { setTimeout(() => { this._openLocBusy = false; }, 500); }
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
        let ended = null;
        try {
          ended = store.endRecord(r.id);
        } catch (e) {
          wx.showToast({ title: (e && e.userMessage) || '结束停车失败，本地空间可能不足，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (!ended) {
          wx.showToast({ title: '记录不存在，请刷新后重试', icon: 'none' });
          this.refresh();
          return;
        }
        this.refresh({ selectedId: '', formVisible: false, editingId: '', shareConfirmVisible: false });
        wx.showModal({
          title: '已结束停车',
          content: '记录已移入历史。点错了可以撤销，恢复为正在停车。',
          confirmText: '知道了',
          cancelText: '撤销结束',
          success: (m) => {
            if (m.cancel) {
              try { store.reopenRecord(r.id); } catch (e) { wx.showToast({ title: (e && e.userMessage) || '撤销失败，请重试', icon: 'none' }); return; }
              this.refresh({ selectedId: r.id });
              wx.showToast({ title: '已恢复正在停车', icon: 'success' });
            }
          }
        });
      },
      fail: () => { this._modalBusy = false; }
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
        if (!store.getRecordById(r.id)) {
          wx.showToast({ title: '记录已不存在，请刷新后重试', icon: 'none' });
          this.refresh({ selectedId: '' });
          return;
        }
        let removed = false;
        try {
          removed = store.deleteRecord(r.id);
        } catch (e) {
          wx.showToast({ title: (e && e.userMessage) || '删除失败，本地空间可能不足，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (!removed) {
          wx.showToast({ title: '记录已不存在，请刷新后重试', icon: 'none' });
          this.refresh({ selectedId: '' });
          return;
        }
        photosUtil.removeUnreferencedPhotoFiles(r.photos || [], store.loadRecords());
        photosUtil.cleanupOrphanPhotoFiles(store.loadRecords());
        this.refresh({ selectedId: '' });
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  }
});
