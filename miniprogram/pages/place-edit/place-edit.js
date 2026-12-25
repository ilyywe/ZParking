const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');

const KINDS = [
  { kind: 'home', label: '家' },
  { kind: 'company', label: '公司' },
  { kind: 'school', label: '学校' },
  { kind: 'other', label: '其他' }
];

function emptyForm() {
  return { id: '', name: '', kind: 'home', latitude: null, longitude: null, address: '' };
}
function locationTextOf(form) {
  if (geo.isValidLocation(form.latitude, form.longitude)) {
    return '已选位置：' + (String(form.address || '').trim() ||
      ('坐标 ' + geo.formatCoordinate(form.latitude) + ', ' + geo.formatCoordinate(form.longitude)));
  }
  return '还没选位置，点下面「地图选点」选好后保存，首页就能一键导航过去。';
}

Page({
  _navTimer: null,
  _autoName: '', // 类型自动填入的名称，切类型时跟随改名；手填后不再跟随
  _originalName: '',
  _unloaded: false,
  _savingLock: false,
  locked() { return this._savingLock || this.data.saving; },
  scheduleBack(delay) {
    if (this._navTimer) clearTimeout(this._navTimer);
    this._navTimer = setTimeout(() => { this._navTimer = null; wx.navigateBack(); }, delay);
  },
  onUnload() {
    this._unloaded = true;
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
  },
  data: {
    form: emptyForm(),
    kinds: KINDS,
    locationText: locationTextOf(emptyForm()),
    choosing: false,
    saving: false,
    nameMaxLength: 20
  },

  onLoad(options) {
    const id = options && options.id ? decodeURIComponent(options.id) : '';
    if (!id) { wx.setNavigationBarTitle({ title: '添加常用地点' }); return; }
    const v = store.getPlaces().find((x) => x.id === id);
    if (!v) {
      wx.showToast({ title: '常用地点已不存在，请刷新后重试', icon: 'none' });
      this.scheduleBack(600);
      return;
    }
    wx.setNavigationBarTitle({ title: '编辑常用地点' });
    const form = {
      id: v.id, name: v.name || '', kind: v.kind || 'other',
      latitude: geo.isValidLocation(v.latitude, v.longitude) ? Number(v.latitude) : null,
      longitude: geo.isValidLocation(v.latitude, v.longitude) ? Number(v.longitude) : null,
      address: String(v.address || '')
    };
    this._originalName = String(form.name || '').trim();
    const kindLabel = (KINDS.find((k) => k.kind === form.kind) || {}).label;
    this._autoName = kindLabel && this._originalName === kindLabel ? kindLabel : '';
    this.setData({
      form,
      locationText: locationTextOf(form),
      nameMaxLength: Math.min(80, Math.max(20, this._originalName.length))
    });
  },

  onNameInput(e) {
    if (this.locked()) return;
    if (String(e.detail.value || '').trim() !== this._autoName) this._autoName = '';
    this.setData({ 'form.name': e.detail.value });
  },

  selectKind(e) {
    if (this.locked()) return;
    const kind = e.currentTarget.dataset.kind;
    const patch = { 'form.kind': kind };
    // 名称未填或仍是上次类型自动填的名时，跟随新类型改名；手填的名称不覆盖
    const label = (KINDS.find((k) => k.kind === kind) || {}).label;
    const currentName = String(this.data.form.name || '').trim();
    if (!currentName || currentName === this._autoName) {
      if (label && kind !== 'other') {
        patch['form.name'] = label;
        this._autoName = label;
      } else if (currentName === this._autoName) {
        patch['form.name'] = '';
        this._autoName = '';
      }
    }
    this.setData(patch);
  },

  chooseOnMap() {
    if (this.locked() || this.data.choosing) return;
    this.setData({ choosing: true });
    ensurePrivacyAuthorize()
      .then(() => {
        const form = this.data.form;
        const options = {};
        if (geo.isValidLocation(form.latitude, form.longitude)) {
          options.latitude = form.latitude;
          options.longitude = form.longitude;
        }
        wx.chooseLocation(Object.assign(options, {
          success: (res) => {
            if (this._unloaded) return;
            this.setData({ choosing: false });
            if (!geo.isValidLocation(res.latitude, res.longitude)) {
              wx.showToast({ title: '选点结果不正确，请重试', icon: 'none' });
              return;
            }
            const next = Object.assign({}, this.data.form, {
              latitude: res.latitude,
              longitude: res.longitude,
              address: res.address || res.name || '',
              // 自动填名截到名称上限 20 字，避免选点长名保存时才被拦
              name: String(this.data.form.name || '').trim()
                ? this.data.form.name
                : (Array.from(String(res.name || '')).slice(0, 20).join('') || this.data.form.name)
            });
            if (next.name !== this.data.form.name) this._autoName = '';
            this.setData({ form: next, locationText: locationTextOf(next) });
            wx.showToast({ title: '已选好位置，记得保存', icon: 'none' });
          },
          fail: (err) => {
            if (this._unloaded) return;
            this.setData({ choosing: false });
            const kind = classifyError(err);
            if (kind === 'cancel') return;
            if (kind === 'privacy') wx.showToast({ title: '隐私指引未生效，暂时不能选点', icon: 'none' });
            else if (kind === 'auth') wx.showToast({ title: '未获得定位权限，可在微信设置中开启后重试', icon: 'none' });
            else wx.showToast({ title: '选点失败，请重试', icon: 'none' });
          }
        }));
      })
      .catch(() => {
        if (this._unloaded) return;
        this.setData({ choosing: false });
        wx.showToast({ title: '需要同意隐私指引后才能选点', icon: 'none' });
      });
  },

  goBack() { if (!this.locked()) wx.navigateBack(); },

  savePlace() {
    if (this.locked()) return;
    if (this.data.choosing) { wx.showToast({ title: '正在选点，请稍后再保存', icon: 'none' }); return; }
    const f = this.data.form;
    const name = String(f.name || '').trim();
    if (!name) { wx.showToast({ title: '请填写地点名称，如：家、公司', icon: 'none' }); return; }
    if (name.length > 80 || (name.length > 20 && name !== this._originalName)) {
      wx.showToast({ title: '地点名称最多20个字', icon: 'none' }); return;
    }
    if (!geo.isValidLocation(f.latitude, f.longitude)) {
      wx.showToast({ title: '请先在地图上选点', icon: 'none' });
      return;
    }
    const places = store.getPlaces();
    if (places.some((x) => x.id !== f.id && String(x.name || '').trim().toLowerCase() === name.toLowerCase())) {
      wx.showToast({ title: '已有同名常用地点，请改名区分', icon: 'none' });
      return;
    }
    if (!f.id && places.length >= 200) {
      wx.showToast({ title: '常用地点已达上限200个，请先删除一些', icon: 'none', duration: 2500 });
      return;
    }
    if (f.id && !places.some((x) => x.id === f.id)) {
      wx.showToast({ title: '常用地点已不存在，请刷新后重试', icon: 'none' });
      this.scheduleBack(600);
      return;
    }
    this._savingLock = true;
    this.setData({ saving: true });
    try {
      store.upsertPlace({
        id: f.id || store.uid(), name, kind: f.kind || 'other',
        latitude: Number(f.latitude), longitude: Number(f.longitude),
        address: String(f.address || '').trim()
      });
    } catch (e) {
      this._savingLock = false;
      this.setData({ saving: false });
      wx.showToast({ title: (e && e.userMessage) || '保存失败，请重试', icon: 'none' });
      return;
    }
    wx.showToast({ title: '常用地点已保存', icon: 'success' });
    this.scheduleBack(500);
  }
});
