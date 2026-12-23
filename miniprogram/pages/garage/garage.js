const store = require('../../utils/store');

Page({
  data: {
    vehicles: [],
    favorites: [],
    vehicleForm: { id: '', name: '', plateTail: '', color: '' },
    favoriteForm: { id: '', name: '', floor: '', area: '', note: '' }
  },

  onShow() { this.refresh(); },

  refresh() {
    this.setData({ vehicles: store.getVehicles(), favorites: store.getFavorites() });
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
    this.setData({ favoriteForm: { id: '', name: '', floor: '', area: '', note: '' } });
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
    const existing = f.id ? this.data.favorites.find((x) => x.id === f.id) : null;
    store.upsertFavorite(Object.assign({}, existing || {}, {
      id: f.id || store.uid(),
      name: f.name.trim(),
      floor: f.floor.trim(),
      area: f.area.trim(),
      note: f.note.trim()
    }));
    this.setData({ favoriteForm: { id: '', name: '', floor: '', area: '', note: '' } });
    this.refresh();
    wx.showToast({ title: '常用停车场已保存', icon: 'success' });
  },

  editFavorite(e) {
    const v = this.data.favorites.find((x) => x.id === e.currentTarget.dataset.id);
    if (v) this.setData({ favoriteForm: { id: v.id, name: v.name || '', floor: v.floor || '', area: v.area || '', note: v.note || '' } });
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
