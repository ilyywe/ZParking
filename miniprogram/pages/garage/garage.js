const store = require('../../utils/store');

function emptyFavoriteForm() {
  return { id: '', name: '', floor: '', area: '', note: '', feeFreeMinutes: '', feeHourlyFee: '', feeCapFee: '' };
}

/** 表单费率：留空=null（回退全局），填了必须是 >=0 数字，否则返回 null 表示校验失败。 */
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

function feeRuleText(rule) {
  const r = store.normalizeFeeRule(rule);
  const parts = [];
  if (r.freeMinutes !== null) parts.push('免费' + r.freeMinutes + '分钟');
  if (r.hourlyFee !== null) parts.push(r.hourlyFee + '元/小时');
  if (r.capFee !== null) parts.push(r.capFee > 0 ? '封顶' + r.capFee + '元' : '不封顶');
  return parts.length ? '停车费：' + parts.join(' · ') : '';
}

Page({
  data: {
    vehicles: [],
    favorites: [],
    vehicleForm: { id: '', name: '', plateTail: '', color: '' },
    favoriteForm: { id: '', name: '', floor: '', area: '', note: '', feeFreeMinutes: '', feeHourlyFee: '', feeCapFee: '' }
  },

  onShow() { this.refresh(); },

  refresh() {
    const favorites = store.getFavorites().map((f) => Object.assign({}, f, {
      feeRuleText: feeRuleText(f.feeRule)
    }));
    this.setData({ vehicles: store.getVehicles(), favorites });
  },

  onVehicleInput(e) {
    this.setData({ ['vehicleForm.' + e.currentTarget.dataset.field]: e.detail.value });
  },
  onFavoriteInput(e) {
    this.setData({ ['favoriteForm.' + e.currentTarget.dataset.field]: e.detail.value });
  },

  saveVehicle() {
    const f = this.data.vehicleForm;
    if (!String(f.name || '').trim()) { wx.showToast({ title: '请填写车辆名称', icon: 'none' }); return; }
    const existingV = f.id ? this.data.vehicles.find((x) => x.id === f.id) : null;
    if (f.id && !existingV) { wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' }); this.cancelVehicleEdit(); this.refresh(); return; }
    store.upsertVehicle(Object.assign({}, existingV || {}, {
      id: f.id || store.uid(),
      name: String(f.name).trim(),
      plateTail: String(f.plateTail || '').trim().slice(0, 6),
      color: String(f.color || '').trim()
    }));
    this.setData({ vehicleForm: { id: '', name: '', plateTail: '', color: '' } });
    this.refresh();
    wx.showToast({ title: '车辆已保存', icon: 'success' });
  },

  editVehicle(e) {
    const v = this.data.vehicles.find((x) => x.id === e.currentTarget.dataset.id);
    if (v) this.setData({ vehicleForm: { id: v.id, name: v.name || '', plateTail: v.plateTail || '', color: v.color || '' } });
  },

  cancelVehicleEdit() {
    this.setData({ vehicleForm: { id: '', name: '', plateTail: '', color: '' } });
  },

  cancelFavoriteEdit() {
    this.setData({ favoriteForm: emptyFavoriteForm() });
  },

  deleteVehicle(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除车辆',
      content: '删除车辆不会删除已有停车记录，记录里保留的车辆信息仍可查看。确定删除吗？',
      confirmText: '删除', confirmColor: '#d64545', cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        store.deleteVehicle(id);
        if (this.data.vehicleForm.id === id) this.cancelVehicleEdit();
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      }
    });
  },

  saveFavorite() {
    const f = this.data.favoriteForm;
    if (!String(f.name || '').trim()) { wx.showToast({ title: '请填写停车场名称', icon: 'none' }); return; }
    const dup = this.data.favorites.find((x) => x.id !== f.id &&
      String(x.name || '').trim() === String(f.name).trim());
    if (dup) { wx.showToast({ title: '已有同名常用停车场，请改名区分', icon: 'none' }); return; }
    const feeRule = parseFeeRuleForm(f);
    if (!feeRule) { wx.showToast({ title: '停车费规则请填数字，留空表示用全局规则', icon: 'none' }); return; }
    const existing = f.id ? this.data.favorites.find((x) => x.id === f.id) : null;
    if (f.id && !existing) { wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' }); this.cancelFavoriteEdit(); this.refresh(); return; }
    const base = Object.assign({}, existing || {});
    delete base.feeRuleText;
    store.upsertFavorite(Object.assign(base, {
      id: f.id || store.uid(),
      name: String(f.name).trim(),
      floor: String(f.floor || '').trim(),
      area: String(f.area || '').trim(),
      note: String(f.note || '').trim(),
      feeRule
    }));
    this.setData({ favoriteForm: emptyFavoriteForm() });
    this.refresh();
    wx.showToast({ title: '常用停车场已保存', icon: 'success' });
  },

  editFavorite(e) {
    const v = this.data.favorites.find((x) => x.id === e.currentTarget.dataset.id);
    if (v) {
      const rule = store.normalizeFeeRule(v.feeRule);
      this.setData({ favoriteForm: {
        id: v.id, name: v.name || '', floor: v.floor || '', area: v.area || '', note: v.note || '',
        feeFreeMinutes: rule.freeMinutes === null ? '' : String(rule.freeMinutes),
        feeHourlyFee: rule.hourlyFee === null ? '' : String(rule.hourlyFee),
        feeCapFee: rule.capFee === null ? '' : String(rule.capFee)
      } });
    }
  },

  deleteFavorite(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除常用停车场',
      content: '确定删除这个常用停车场吗？已有停车记录不受影响。',
      confirmText: '删除', confirmColor: '#d64545', cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        store.deleteFavorite(id);
        if (this.data.favoriteForm.id === id) this.cancelFavoriteEdit();
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      }
    });
  }
});
