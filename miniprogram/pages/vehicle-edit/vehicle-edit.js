const store = require('../../utils/store');

const PLATE_TAIL_MAX = 8;

Page({
  _navTimer: null,
  scheduleBack(delay) {
    if (this._navTimer) clearTimeout(this._navTimer);
    this._navTimer = setTimeout(() => { this._navTimer = null; wx.navigateBack(); }, delay);
  },
  onUnload() {
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
  },
  data: {
    vehicleForm: { id: '', name: '', plateTail: '', color: '', powerType: 'fuel' },
    saving: false
  },

  onLoad(options) {
    const id = options && options.id ? decodeURIComponent(options.id) : '';
    if (!id) {
      wx.setNavigationBarTitle({ title: '添加车辆' });
      return;
    }
    const v = store.getVehicles().find((x) => x.id === id);
    if (!v) {
      wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' });
      this.scheduleBack(600);
      return;
    }
    wx.setNavigationBarTitle({ title: '编辑车辆' });
    this.setData({ vehicleForm: { id: v.id, name: v.name || '', plateTail: v.plateTail || '', color: v.color || '', powerType: v.powerType === 'ev' ? 'ev' : 'fuel' } });
  },

  selectPowerType(e) {
    this.setData({ 'vehicleForm.powerType': e.currentTarget.dataset.type === 'ev' ? 'ev' : 'fuel' });
  },

  onVehicleInput(e) {
    this.setData({ ['vehicleForm.' + e.currentTarget.dataset.field]: e.detail.value });
  },

  goBack() {
    if (this.data.saving) return;
    wx.navigateBack();
  },

  saveVehicle() {
    if (this.data.saving) return;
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
    if (f.id && !existingV) {
      wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' });
      this.scheduleBack(600);
      return;
    }
    const dup = vehicles.find((x) => x.id !== f.id &&
      String(x.name || '').trim().toLowerCase() === name.toLowerCase());
    if (dup) { wx.showToast({ title: '已有同名车辆，请改名区分', icon: 'none' }); return; }
    try {
      store.upsertVehicle(Object.assign({}, existingV || {}, {
        id: f.id || store.uid(),
        name,
        plateTail,
        color,
        powerType: f.powerType === 'ev' ? 'ev' : 'fuel'
      }));
    } catch (e) {
      wx.showToast({ title: (e && e.userMessage) || '车辆保存失败，本地空间可能不足，请重试', icon: 'none' });
      return;
    }
    this.setData({ saving: true });
    wx.showToast({ title: '车辆已保存', icon: 'success' });
    this.scheduleBack(500);
  }
});
