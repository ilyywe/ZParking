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
    if (!isFinite(n) || n < 0) return null;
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
    if (!f.name.trim()) { wx.showToast({ title: '请填写车辆名称', icon: 'none' }); return; }
    store.upsertVehicle({
      id: f.id || store.uid(),
      name: f.name.trim(),
      plateTail: f.plateTail.trim(),
      color: f.color.trim()
    });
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
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      }
    });
  },

  saveFavorite() {
    const f = this.data.favoriteForm;
    if (!f.name.trim()) { wx.showToast({ title: '请填写停车场名称', icon: 'none' }); return; }
    const feeRule = parseFeeRuleForm(f);
    if (!feeRule) { wx.showToast({ title: '停车费规则请填数字，留空表示用全局规则', icon: 'none' }); return; }
    const existing = f.id ? this.data.favorites.find((x) => x.id === f.id) : null;
    store.upsertFavorite(Object.assign({}, existing || {}, {
      id: f.id || store.uid(),
      name: f.name.trim(),
      floor: f.floor.trim(),
      area: f.area.trim(),
      note: f.note.trim(),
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
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      }
    });
  }
});
