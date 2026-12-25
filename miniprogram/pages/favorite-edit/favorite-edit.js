const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');
const { parseSpotSelection, validateIdleFeeForm } = require('../../utils/features');
const photosUtil = require('../../utils/photos');

const FLOOR_QUICK = ['B3', 'B2', 'B1', '1F', '2F', '3F'];
const AREA_QUICK = ['A区', 'B区', 'C区', 'D区', 'E区', 'F区'];
function quickChipsOf(form) {
  const f = form || {};
  return {
    floorQuickChips: FLOOR_QUICK.map((label) => ({ label, value: label + '层', active: f.floor === label + '层' })),
    areaQuickChips: AREA_QUICK.map((label) => ({ label, value: label, active: f.area === label })),
    easyFloorQuickChips: FLOOR_QUICK.map((label) => ({ label, value: label + '层', active: f.easyFloor === label + '层' })),
    easyAreaQuickChips: AREA_QUICK.map((label) => ({ label, value: label, active: f.easyArea === label }))
  };
}
function emptyFavoriteForm() {
  return {
    id: '', name: '', floor: '', area: '', note: '', easyFloor: '', easyArea: '', easyNote: '', closingTime: '', idleFeeRate: '', idleFeeUnit: 'minute', idleFeeFreeMinutes: '', parkingChargeType: '',
    feeFreeMinutes: '', feeHourlyFee: '', feeCapFee: '',
    latitude: null, longitude: null, address: '', payQrPhoto: ''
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
    favoriteForm: emptyFavoriteForm(),
    floorQuickChips: quickChipsOf(null).floorQuickChips,
    areaQuickChips: quickChipsOf(null).areaQuickChips,
    easyFloorQuickChips: quickChipsOf(null).easyFloorQuickChips,
    easyAreaQuickChips: quickChipsOf(null).easyAreaQuickChips,
    favoriteFormLocationText: formLocationTextOf(emptyFavoriteForm()),
    favoriteLocating: false,
    favoriteChoosing: false,
    choosingPayQr: false,
    saving: false
  },
  _originalPayQr: '',
  _pendingPayQr: '',
  _navTimer: null,
  scheduleBack(delay) {
    if (this._navTimer) clearTimeout(this._navTimer);
    this._navTimer = setTimeout(() => { this._navTimer = null; wx.navigateBack(); }, delay);
  },

  onLoad(options) {
    const id = options && options.id ? decodeURIComponent(options.id) : '';
    if (!id) {
      wx.setNavigationBarTitle({ title: '添加停车场' });
      return;
    }
    const v = store.getFavorites().find((x) => x.id === id);
    if (!v) {
      wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
      this.scheduleBack(600);
      return;
    }
    wx.setNavigationBarTitle({ title: '编辑停车场' });
    const rule = store.normalizeFeeRule(v.feeRule);
    const hasLocation = geo.isValidLocation(v.latitude, v.longitude);
    const spot = parseSpotSelection(v);
    const favoriteForm = {
      id: v.id, name: v.name || '', floor: spot.floor, area: spot.area, note: spot.note,
      easyFloor: v.easyFloor || '', easyArea: v.easyArea || '', easyNote: v.easyNote || '', closingTime: v.closingTime || '', idleFeeRate: v.idleFeeRate==null?'':String(v.idleFeeRate), idleFeeUnit: v.idleFeeUnit==='hour'?'hour':'minute', idleFeeFreeMinutes: v.idleFeeFreeMinutes==null?'':String(v.idleFeeFreeMinutes),
      parkingChargeType: store.effectiveChargeType(v),
      feeFreeMinutes: rule.freeMinutes === null ? '' : String(rule.freeMinutes),
      feeHourlyFee: rule.hourlyFee === null ? '' : String(rule.hourlyFee),
      feeCapFee: rule.capFee === null ? '' : String(rule.capFee),
      latitude: hasLocation ? Number(v.latitude) : null,
      longitude: hasLocation ? Number(v.longitude) : null,
      address: hasLocation ? String(v.address || '') : '',
      payQrPhoto: v.payQrPhoto || ''
    };
    this._originalPayQr = favoriteForm.payQrPhoto;
    this.setData(Object.assign({ favoriteForm, favoriteFormLocationText: formLocationTextOf(favoriteForm) }, quickChipsOf(favoriteForm)));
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
  onClosingTimeChange(e) {
    this.setData({ 'favoriteForm.closingTime': e.detail.value || '' });
  },
  clearClosingTime() {
    this.setData({ 'favoriteForm.closingTime': '' });
  },
  selectIdleFeeUnit(e){ this.setData({'favoriteForm.idleFeeUnit':e.currentTarget.dataset.unit}); },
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
              name: String(this.data.favoriteForm.name || '').trim() ? this.data.favoriteForm.name : Array.from(String(res.name || '')).slice(0, 40).join('')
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

  choosePayQr() {
    if (this.data.choosingPayQr) return;
    this.setData({ choosingPayQr: true });
    ensurePrivacyAuthorize()
      .then(() => {
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['camera', 'album'],
          sizeType: ['compressed'], // 缴费码压缩图足够扫码识别，省本地空间
          success: (res) => {
            const temp = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
            if (!temp) { this.setData({ choosingPayQr: false }); return; }
            photosUtil.persistPayQr(temp)
              .then((saved) => {
                this.setData({ choosingPayQr: false });
                // 本次新选的码先记为待定，取消编辑时删掉、不动旧码
                if (this._pendingPayQr && this._pendingPayQr !== saved) {
                  photosUtil.removePhotoFiles([this._pendingPayQr]);
                }
                this._pendingPayQr = saved;
                this.setData({ 'favoriteForm.payQrPhoto': saved });
                wx.showToast({ title: '缴费码已选好，记得保存', icon: 'none' });
              })
              .catch(() => {
                this.setData({ choosingPayQr: false });
                wx.showToast({ title: '缴费码保存失败，请重试', icon: 'none' });
              });
          },
          fail: (err) => {
            this.setData({ choosingPayQr: false });
            if (classifyError(err) === 'cancel') return;
            wx.showToast({ title: '未能打开相机/相册', icon: 'none' });
          }
        });
      })
      .catch(() => {
        this.setData({ choosingPayQr: false });
        wx.showToast({ title: '需要同意隐私指引后才能拍照/选图', icon: 'none' });
      });
  },

  previewPayQr() {
    const url = this.data.favoriteForm.payQrPhoto;
    if (url) wx.previewImage({ current: url, urls: [url] });
  },

  clearPayQr() {
    const current = this.data.favoriteForm.payQrPhoto;
    if (current && current === this._pendingPayQr) {
      photosUtil.removePhotoFiles([current]);
      this._pendingPayQr = '';
    }
    this.setData({ 'favoriteForm.payQrPhoto': '' });
    wx.showToast({ title: '已清除缴费码，记得保存', icon: 'none' });
  },

  clearFavoriteLocation() {
    this.setFavoriteFormLocation(null, null, '');
    wx.showToast({ title: '已清除绑定位置，记得保存', icon: 'none' });
  },

  goBack() {
    if (this.data.saving) return;
    wx.navigateBack();
  },

  onUnload() {
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
    // 没保存就离开：删掉本次新选的缴费码文件，旧码保留不动
    if (!this._payQrSaved && this._pendingPayQr) {
      photosUtil.removePhotoFiles([this._pendingPayQr]);
      this._pendingPayQr = '';
    }
  },

  saveFavorite() {
    if (this.data.saving) return;
    if (this.data.favoriteLocating || this.data.favoriteChoosing || this.data.choosingPayQr) {
      wx.showToast({ title: '正在处理，请稍后再保存', icon: 'none' });
      return;
    }
    const f = this.data.favoriteForm;
    const name = String(f.name || '').trim();
    if (!name) { wx.showToast({ title: '请填写停车场名称', icon: 'none' }); return; }
    if (name.length > 40) { wx.showToast({ title: '停车场名称最多40个字', icon: 'none' }); return; }
    const note = String(f.note || '').trim();
    if (note.length > 200) { wx.showToast({ title: '车位与备注最多200个字', icon: 'none' }); return; }
    const easyNote = String(f.easyNote || '').trim();
    if (easyNote.length > 100) { wx.showToast({ title: '空位记忆备注最多100个字', icon: 'none' }); return; }
    const favorites = store.getFavorites();
    const dup = favorites.find((x) => x.id !== f.id &&
      String(x.name || '').trim().toLowerCase() === name.toLowerCase());
    if (dup) { wx.showToast({ title: '已有同名常用停车场，请改名区分', icon: 'none' }); return; }
    const idleCheck=validateIdleFeeForm(f.idleFeeRate,f.idleFeeFreeMinutes);
    if(!idleCheck.ok){wx.showToast({title:idleCheck.error,icon:'none'});return;}
    const idleFeeRate=idleCheck.idleFeeRate; const idleFeeFreeMinutes=idleCheck.idleFeeFreeMinutes;
    const feeRule = f.parkingChargeType === 'paid' ? parseFeeRuleForm(f) : { freeMinutes: null, hourlyFee: null, capFee: null };
    if (!feeRule) { wx.showToast({ title: '停车费规则请填数字，留空用已填的全局规则', icon: 'none' }); return; }
    const existing = f.id ? favorites.find((x) => x.id === f.id) : null;
    if (f.id && !existing) {
      wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
      this.scheduleBack(600);
      return;
    }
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
        easyFloor: f.easyFloor || '',
        easyArea: f.easyArea || '',
        easyNote,
        closingTime: f.closingTime || '', idleFeeRate, idleFeeUnit: f.idleFeeUnit==='hour'?'hour':'minute', idleFeeFreeMinutes,
        parkingChargeType: f.parkingChargeType || '',
        feeRule,
        latitude: hasLocation ? Number(f.latitude) : null,
        longitude: hasLocation ? Number(f.longitude) : null,
        address: hasLocation ? String(f.address || '').trim() : '',
        payQrPhoto: f.payQrPhoto || ''
      }));
      this._payQrSaved = true;
      // 保存成功后才删被替换/清除的旧缴费码文件
      if (this._originalPayQr && this._originalPayQr !== (f.payQrPhoto || '')) {
        photosUtil.removePhotoFiles([this._originalPayQr]);
      }
      this._pendingPayQr = '';
    } catch (e) {
      wx.showToast({ title: (e && e.userMessage) || '常用停车场保存失败，本地空间可能不足，请重试', icon: 'none' });
      return;
    }
    this.setData({ saving: true });
    wx.showToast({ title: '常用停车场已保存', icon: 'success' });
    this.scheduleBack(500);
  }
});
