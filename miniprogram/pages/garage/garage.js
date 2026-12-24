const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { mergedSpotNote } = require('../../utils/features');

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

Page({
  data: {
    vehicles: [],
    favorites: []
  },

  _modalBusy: false,
  _navBusy: false,

  onShow() { this.refresh(); },

  refresh() {
    const favorites = store.getFavorites().map((f) => Object.assign({}, f, {
      noteText: mergedSpotNote(f),
      feeRuleText: feeRuleText(f),
      locationText: locationTextOf(f),
      hasBoundLocation: geo.isValidLocation(f.latitude, f.longitude)
    }));
    this.setData({
      vehicles: store.getVehicles(),
      favorites
    });
  },

  goEditPage(url) {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({
      url,
      complete: () => { setTimeout(() => { this._navBusy = false; }, 600); }
    });
  },

  addVehicle() {
    this.goEditPage('/pages/vehicle-edit/vehicle-edit');
  },

  editVehicle(e) {
    const id = e.currentTarget.dataset.id;
    if (!store.getVehicles().some((x) => x.id === id)) {
      wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' });
      this.refresh();
      return;
    }
    this.goEditPage('/pages/vehicle-edit/vehicle-edit?id=' + encodeURIComponent(id));
  },

  addFavorite() {
    this.goEditPage('/pages/favorite-edit/favorite-edit');
  },

  editFavorite(e) {
    const id = e.currentTarget.dataset.id;
    if (!store.getFavorites().some((x) => x.id === id)) {
      wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
      this.refresh();
      return;
    }
    this.goEditPage('/pages/favorite-edit/favorite-edit?id=' + encodeURIComponent(id));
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
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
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
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  }
});
