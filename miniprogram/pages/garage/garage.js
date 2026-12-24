const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');
const { mergedSpotNote, parseSpotSelection } = require('../../utils/features');

const PLATE_TAIL_MAX = 8;

const FLOOR_QUICK = ['B3', 'B2', 'B1', '1F', '2F', '3F'];
const AREA_QUICK = ['A区', 'B区', 'C区', 'D区', 'E区', 'F区'];
function quickChipsOf(form) {
  const f = form || {};
  return {
    floorQuickChips: FLOOR_QUICK.map((label) => ({ label, value: label + '层', active: f.floor === label + '层' })),
    areaQuickChips: AREA_QUICK.map((label) => ({ label, value: label, active: f.area === label }))
  };
}
function emptyFavoriteForm() {
  return {
    id: '', name: '', floor: '', area: '', note: '', parkingChargeType: '',
    feeFreeMinutes: '', feeHourlyFee: '', feeCapFee: '',
    latitude: null, longitude: null, address: ''
  };
}

/** 表单费率：留空=null（回退已填的全局值，全局未填则未设置），填了必须是 >=0 数字，否则返回 null 表示校验失败。 */
function parseFeeRuleForm(f) {
  const fields = [['feeFreeMinutes', 'freeMinutes'], ['feeHourlyFee', 'hourlyFee'], ['feeCapFee', 'capFee']];
  const rule = { freeMinutes: null, hourlyFee: null, capFee: null };
  for (const [formField, ruleField] of fields) {
    const raw = String(f[formField] === undefined || f[formField] === null ? '' : f[formField]).trim();
    if (!raw) continue;
    const n = Number(raw);
    if (!isFinite(n) || n < 0 || n > 100000) return null;
    rule[ruleField] = ruleField === 'freeMinutes' ? Math.floor(n) : Math.round(n * 100) / 100;
  }
  return rule;
}

function feeRuleText(favorite) {
  if (store.effectiveChargeType(favorite) === 'free') return '免费停车场';
  if (store.effectiveChargeType(favorite) !== 'paid') return '';
  const r = store.normalizeFeeRule(favorite && favorite.feeRule);
  const parts = [];
  if (r.freeMinutes !== null) parts.push('免费' + r.freeMinutes + '分钟');
  if (r.hourlyFee !== null) parts.push(r.hourlyFee + '元/小时');
  if (r.capFee !== null) parts.push(r.capFee > 0 ? '封顶' + r.capFee + '元' : '不封顶');
  return parts.length ? '收费停车场 · 停车费：' + parts.join(' · ') : '收费停车场';
}

/** 已绑定位置展示；无定位明说不会自动识别，避免用户以为收藏了就会自动带出。 */
function locationTextOf(favorite) {
  if (geo.isValidLocation(favorite.latitude, favorite.longitude)) {
    const place = String(favorite.address || '').trim() ||
      ('坐标 ' + geo.formatCoordinate(favorite.latitude) + ', ' + geo.formatCoordinate(favorite.longitude));
    return '已绑定位置：' + place + '（记录时靠近这里可自动识别）';
  }
  return '未绑定位置：记录时不会自动识别，只能手动点选带出';
}

function formLocationTextOf(form) {
  if (geo.isValidLocation(form.latitude, form.longitude)) {
    const place = String(form.address || '').trim() ||
      ('坐标 ' + geo.formatCoordinate(form.latitude) + ', ' + geo.formatCoordinate(form.longitude));
    return '已绑定位置：' + place;
  }
  return '未绑定位置：保存后记录时不会自动识别，只能手动点选带出';
}

Page({
  data: {
    vehicles: [],
    favorites: [],
    vehicleForm: { id: '', name: '', plateTail: '', color: '' },
    favoriteForm: emptyFavoriteForm(),
    floorQuickChips: quickChipsOf(null).floorQuickChips,
    areaQuickChips: quickChipsOf(null).areaQuickChips,
    favoriteFormLocationText: formLocationTextOf(emptyFavoriteForm()),
    favoriteLocating: false,
    favoriteChoosing: false
  },

  _modalBusy: false,

  onShow() { this.refresh(); },

  refresh() {
    const favorites = store.getFavorites().map((f) => Object.assign({}, f, {
      noteText: mergedSpotNote(f),
      feeRuleText: feeRuleText(f),
      locationText: locationTextOf(f),
      hasBoundLocation: geo.isValidLocation(f.latitude, f.longitude)
    }));
    this.setData(Object.assign({
      vehicles: store.getVehicles(),
      favorites,
      favoriteFormLocationText: formLocationTextOf(this.data.favoriteForm)
    }, quickChipsOf(this.data.favoriteForm)));
  },

  onVehicleInput(e) {
    this.setData({ ['vehicleForm.' + e.currentTarget.dataset.field]: e.detail.value });
  },
  onFavoriteInput(e) {
    this.setData({ ['favoriteForm.' + e.currentTarget.dataset.field]: e.detail.value });
  },
  // 快捷按钮只切换选中状态，单独保存楼层/区域，不写进备注
  toggleFavoriteQuick(e) {
    const kind = e.currentTarget.dataset.kind;
    const value = e.currentTarget.dataset.value;
    const favoriteForm = Object.assign({}, this.data.favoriteForm);
    favoriteForm[kind] = favoriteForm[kind] === value ? '' : value;
    this.setData(Object.assign({ favoriteForm }, quickChipsOf(favoriteForm)));
  },
  selectFavoriteChargeType(e) {
    const type = e.currentTarget.dataset.type;
    this.setData({ 'favoriteForm.parkingChargeType': this.data.favoriteForm.parkingChargeType === type ? '' : type });
  },

  setFavoriteFormLocation(latitude, longitude, address) {
    const favoriteForm = Object.assign({}, this.data.favoriteForm, {
      latitude, longitude, address: address || ''
    });
    this.setData({ favoriteForm, favoriteFormLocationText: formLocationTextOf(favoriteForm) });
  },

  guideLocationAuth() {
    wx.showModal({
      title: '需要定位权限',
      content: '你之前拒绝了定位授权。开启后才能给常用停车场绑定位置；也可以不开启，手动填写名称和备注。',
      confirmText: '去开启',
      cancelText: '手动填写',
      success: (res) => {
        if (!res.confirm) return;
        wx.openSetting({
          success: (settingRes) => {
            if (settingRes.authSetting['scope.userLocation']) {
              this.locateFavorite();
            } else {
              wx.showToast({ title: '未开启定位，可手动填写', icon: 'none' });
            }
          },
          fail: () => wx.showToast({ title: '打开设置失败，可手动填写', icon: 'none' })
        });
      }
    });
  },

  locateFavorite() {
    if (this.data.favoriteLocating) return;
    this.setData({ favoriteLocating: true });
    ensurePrivacyAuthorize()
      .then(() => {
        wx.getLocation({
          type: 'gcj02',
          success: (res) => {
            this.setData({ favoriteLocating: false });
            if (!geo.isValidLocation(res.latitude, res.longitude)) {
              wx.showToast({ title: '定位结果不正确，请重试或地图选点', icon: 'none' });
              return;
            }
            // 新坐标配旧地址会误导，定位绑定只存坐标，地址清空
            this.setFavoriteFormLocation(res.latitude, res.longitude, '');
            const accuracy = geo.formatAccuracy(res.accuracy);
            wx.showToast({
              title: accuracy !== null && accuracy > 50
                ? '已绑定当前位置，但精度约 ' + accuracy + ' 米，自动识别可能不准，记得保存'
                : '已绑定当前位置，记得保存',
              icon: 'none', duration: 2600
            });
          },
          fail: (err) => {
            this.setData({ favoriteLocating: false });
            console.error('常用停车场定位失败：', (err && err.errMsg) || '');
            const kind = classifyError(err);
            if (kind === 'auth') this.guideLocationAuth();
            else if (kind === 'privacy') wx.showToast({ title: '隐私指引未生效，可手动填写', icon: 'none' });
            else wx.showToast({ title: '定位失败，可改用地图选点', icon: 'none' });
          }
        });
      })
      .catch(() => {
        this.setData({ favoriteLocating: false });
        wx.showToast({ title: '需要同意隐私指引后才能定位', icon: 'none' });
      });
  },

  chooseFavoriteOnMap() {
    if (this.data.favoriteChoosing) return;
    this.setData({ favoriteChoosing: true });
    ensurePrivacyAuthorize()
      .then(() => {
        const form = this.data.favoriteForm;
        const options = {};
        if (geo.isValidLocation(form.latitude, form.longitude)) {
          options.latitude = form.latitude;
          options.longitude = form.longitude;
        }
        wx.chooseLocation(Object.assign(options, {
          success: (res) => {
            this.setData({ favoriteChoosing: false });
            if (!geo.isValidLocation(res.latitude, res.longitude)) {
              wx.showToast({ title: '选点结果不正确，请重试', icon: 'none' });
              return;
            }
            const favoriteForm = Object.assign({}, this.data.favoriteForm, {
              latitude: res.latitude,
              longitude: res.longitude,
              address: res.address || '',
              // 名称还没填时用选点名称补上，已填的不覆盖
              name: String(this.data.favoriteForm.name || '').trim() ? this.data.favoriteForm.name : (res.name || '')
            });
            this.setData({ favoriteForm, favoriteFormLocationText: formLocationTextOf(favoriteForm) });
            wx.showToast({ title: '已绑定选点位置，记得保存', icon: 'none' });
          },
          fail: (err) => {
            this.setData({ favoriteChoosing: false });
            const kind = classifyError(err);
            if (kind === 'cancel') return;
            if (kind === 'auth') this.guideLocationAuth();
            else if (kind === 'privacy') wx.showToast({ title: '隐私指引未生效，可手动填写', icon: 'none' });
            else wx.showToast({ title: '选点失败，可手动填写', icon: 'none' });
          }
        }));
      })
      .catch(() => {
        this.setData({ favoriteChoosing: false });
        wx.showToast({ title: '需要同意隐私指引后才能选点', icon: 'none' });
      });
  },

  clearFavoriteLocation() {
    this.setFavoriteFormLocation(null, null, '');
    wx.showToast({ title: '已清除绑定位置，记得保存', icon: 'none' });
  },

  saveVehicle() {
    const f = this.data.vehicleForm;
    const name = String(f.name || '').trim();
    if (!name) { wx.showToast({ title: '请填写车辆名称', icon: 'none' }); return; }
    if (name.length > 20) { wx.showToast({ title: '车辆名称最多20个字', icon: 'none' }); return; }
    const plateTail = String(f.plateTail || '').trim();
    if (plateTail.length > PLATE_TAIL_MAX) {
      wx.showToast({ title: '车牌尾号最多' + PLATE_TAIL_MAX + '位，请缩短后再保存', icon: 'none' });
      return;
    }
    const color = String(f.color || '').trim();
    if (color.length > 10) { wx.showToast({ title: '颜色最多10个字', icon: 'none' }); return; }
    const vehicles = store.getVehicles();
    const existingV = f.id ? vehicles.find((x) => x.id === f.id) : null;
    if (f.id && !existingV) { wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' }); this.cancelVehicleEdit(); this.refresh(); return; }
    const dup = vehicles.find((x) => x.id !== f.id &&
      String(x.name || '').trim().toLowerCase() === name.toLowerCase());
    if (dup) { wx.showToast({ title: '已有同名车辆，请改名区分', icon: 'none' }); return; }
    try {
      store.upsertVehicle(Object.assign({}, existingV || {}, {
        id: f.id || store.uid(),
        name,
        plateTail,
        color
      }));
    } catch (e) {
      wx.showToast({ title: '车辆保存失败，本地空间可能不足，请重试', icon: 'none' });
      this.refresh();
      return;
    }
    this.setData({ vehicleForm: { id: '', name: '', plateTail: '', color: '' } });
    this.refresh();
    wx.showToast({ title: '车辆已保存', icon: 'success' });
  },

  editVehicle(e) {
    const v = store.getVehicles().find((x) => x.id === e.currentTarget.dataset.id);
    if (!v) { wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' }); this.refresh(); return; }
    this.setData({ vehicleForm: { id: v.id, name: v.name || '', plateTail: v.plateTail || '', color: v.color || '' } });
  },

  cancelVehicleEdit() {
    this.setData({ vehicleForm: { id: '', name: '', plateTail: '', color: '' } });
  },

  cancelFavoriteEdit() {
    const favoriteForm = emptyFavoriteForm();
    this.setData(Object.assign({ favoriteForm, favoriteFormLocationText: formLocationTextOf(favoriteForm) }, quickChipsOf(favoriteForm)));
  },

  deleteVehicle(e) {
    const id = e.currentTarget.dataset.id;
    if (this._modalBusy) return;
    if (!store.getVehicles().some((x) => x.id === id)) {
      wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' });
      this.refresh();
      return;
    }
    this._modalBusy = true;
    wx.showModal({
      title: '删除车辆',
      content: '删除车辆不会删除已有停车记录，记录里保留的车辆信息仍可查看。确定删除吗？',
      confirmText: '删除', confirmColor: '#d64545', cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        if (!store.getVehicles().some((x) => x.id === id)) {
          wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' });
          this.refresh();
          return;
        }
        try {
          store.deleteVehicle(id);
        } catch (err) {
          wx.showToast({ title: '删除车辆失败，本地空间可能不足，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (this.data.vehicleForm.id === id) this.cancelVehicleEdit();
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  saveFavorite() {
    const f = this.data.favoriteForm;
    const name = String(f.name || '').trim();
    if (!name) { wx.showToast({ title: '请填写停车场名称', icon: 'none' }); return; }
    if (name.length > 40) { wx.showToast({ title: '停车场名称最多40个字', icon: 'none' }); return; }
    const note = String(f.note || '').trim();
    if (note.length > 200) { wx.showToast({ title: '车位与备注最多200个字', icon: 'none' }); return; }
    const favorites = store.getFavorites();
    const dup = favorites.find((x) => x.id !== f.id &&
      String(x.name || '').trim() === name);
    if (dup) { wx.showToast({ title: '已有同名常用停车场，请改名区分', icon: 'none' }); return; }
    const feeRule = f.parkingChargeType === 'paid' ? parseFeeRuleForm(f) : { freeMinutes: null, hourlyFee: null, capFee: null };
    if (!feeRule) { wx.showToast({ title: '停车费规则请填数字，留空用已填的全局规则', icon: 'none' }); return; }
    const existing = f.id ? favorites.find((x) => x.id === f.id) : null;
    if (f.id && !existing) { wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' }); this.cancelFavoriteEdit(); this.refresh(); return; }
    const base = Object.assign({}, existing || {});
    delete base.feeRuleText;
    delete base.noteText;
    delete base.locationText;
    delete base.hasBoundLocation;
    const hasLocation = geo.isValidLocation(f.latitude, f.longitude);
    try {
      store.upsertFavorite(Object.assign(base, {
        id: f.id || store.uid(),
        name,
        floor: f.floor || '',
        area: f.area || '',
        note,
        parkingChargeType: f.parkingChargeType || '',
        feeRule,
        latitude: hasLocation ? Number(f.latitude) : null,
        longitude: hasLocation ? Number(f.longitude) : null,
        address: hasLocation ? String(f.address || '').trim() : ''
      }));
    } catch (e) {
      wx.showToast({ title: '常用停车场保存失败，本地空间可能不足，请重试', icon: 'none' });
      this.refresh();
      return;
    }
    this.cancelFavoriteEdit();
    this.refresh();
    wx.showToast({ title: '常用停车场已保存', icon: 'success' });
  },

  editFavorite(e) {
    const v = store.getFavorites().find((x) => x.id === e.currentTarget.dataset.id);
    if (!v) { wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' }); this.refresh(); return; }
    const rule = store.normalizeFeeRule(v.feeRule);
    const hasLocation = geo.isValidLocation(v.latitude, v.longitude);
    const favoriteForm = {
      id: v.id, name: v.name || '', floor: parseSpotSelection(v).floor, area: parseSpotSelection(v).area, note: parseSpotSelection(v).note, parkingChargeType: store.effectiveChargeType(v),
      feeFreeMinutes: rule.freeMinutes === null ? '' : String(rule.freeMinutes),
      feeHourlyFee: rule.hourlyFee === null ? '' : String(rule.hourlyFee),
      feeCapFee: rule.capFee === null ? '' : String(rule.capFee),
      latitude: hasLocation ? Number(v.latitude) : null,
      longitude: hasLocation ? Number(v.longitude) : null,
      address: hasLocation ? String(v.address || '') : ''
    };
    this.setData(Object.assign({ favoriteForm, favoriteFormLocationText: formLocationTextOf(favoriteForm) }, quickChipsOf(favoriteForm)));
  },

  deleteFavorite(e) {
    const id = e.currentTarget.dataset.id;
    if (this._modalBusy) return;
    if (!store.getFavorites().some((x) => x.id === id)) {
      wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
      this.refresh();
      return;
    }
    this._modalBusy = true;
    wx.showModal({
      title: '删除常用停车场',
      content: '确定删除这个常用停车场吗？已有停车记录不受影响。',
      confirmText: '删除', confirmColor: '#d64545', cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        if (!store.getFavorites().some((x) => x.id === id)) {
          wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
          this.refresh();
          return;
        }
        try {
          store.deleteFavorite(id);
        } catch (err) {
          wx.showToast({ title: '删除常用停车场失败，本地空间可能不足，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (this.data.favoriteForm.id === id) this.cancelFavoriteEdit();
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  }
});
