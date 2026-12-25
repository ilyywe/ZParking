const store = require('../../utils/store');
const geo = require('../../utils/geo');
const { mergedSpotNote, easySpotText, closingText } = require('../../utils/features');
const photosUtil = require('../../utils/photos');

function feeRuleText(favorite) {
  if (store.effectiveChargeType(favorite) === 'free') return '免费停车场';
  if (store.effectiveChargeType(favorite) !== 'paid') return '';
  const r = store.normalizeFeeRule(favorite && favorite.feeRule);
  const parts = [];
  if (r.freeMinutes !== null) parts.push('免费' + r.freeMinutes + '分钟');
  if (r.hourlyFee !== null) parts.push(r.hourlyFee + '元/小时');
  if (r.capFee !== null) parts.push(r.capFee > 0 ? '封顶' + r.capFee + '元' : '不封顶');
  // 部分费率：没填每小时就不估算，明说而不是只列已填项让用户以为会算
  if (r.hourlyFee === null) {
    return parts.length
      ? '收费停车场 · 停车费：' + parts.join(' · ') + '（未填每小时，不估算停车费）'
      : '收费停车场（未填每小时，不估算停车费）';
  }
  return '收费停车场 · 停车费：' + parts.join(' · ');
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

const PLACE_KIND_TEXT = { home: '家', company: '公司', school: '学校', other: '常用地点' };

Page({
  data: {
    vehicles: [],
    favorites: [],
    places: [],
    storageWarning: ''
  },

  _modalBusy: false,
  _navBusy: false,
  _openLocBusy: false,

  onShow() {
    this._navBusy = false; // 从编辑页/地图返回后解除防重
    this._openLocBusy = false;
    this.refresh();
  },

  refresh() {
    const favorites = store.getFavorites().map((f) => Object.assign({}, f, {
      noteText: mergedSpotNote(f),
      feeRuleText: feeRuleText(f),
      easySpotText: easySpotText(f),
      closingText: closingText(f),
      idleFeeText: f.idleFeeRate!=null ? '充电占位费 ' + f.idleFeeRate + '元/' + (f.idleFeeUnit==='hour'?'小时':'分钟') + (f.idleFeeFreeMinutes ? '，免费占位' + f.idleFeeFreeMinutes + '分钟' : '') : '',
      locationText: locationTextOf(f),
      hasBoundLocation: geo.isValidLocation(f.latitude, f.longitude),
      payQrText: f.payQrPhoto ? '已存离场缴费码，正在停车时打开大图长按识别' : ''
    }));
    const places = store.getPlaces().map((p) => Object.assign({}, p, {
      // 名称已是「家/公司/学校」时不再重复显示同名徽标
      kindText: (PLACE_KIND_TEXT[p.kind] || '常用地点') === String(p.name || '').trim() ? '' : (PLACE_KIND_TEXT[p.kind] || '常用地点'),
      locationText: geo.isValidLocation(p.latitude, p.longitude)
        ? (String(p.address || '').trim() ||
          ('坐标 ' + geo.formatCoordinate(p.latitude) + ', ' + geo.formatCoordinate(p.longitude)))
        : '位置无效，请编辑重新选点'
    }));
    this.setData({
      vehicles: store.getVehicles(),
      favorites,
      places,
      storageWarning: store.getDataHealth().warning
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
    if (store.getVehicles().length >= 500) {
      wx.showToast({ title: '车辆已达上限500辆，请先删除一些', icon: 'none', duration: 2500 });
      return;
    }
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

  addPlace() {
    if (store.getPlaces().length >= 200) {
      wx.showToast({ title: '常用地点已达上限200个，请先删除一些', icon: 'none', duration: 2500 });
      return;
    }
    this.goEditPage('/pages/place-edit/place-edit');
  },

  editPlace(e) {
    const id = e.currentTarget.dataset.id;
    if (!store.getPlaces().some((x) => x.id === id)) {
      wx.showToast({ title: '常用地点已不存在，请刷新后重试', icon: 'none' });
      this.refresh();
      return;
    }
    this.goEditPage('/pages/place-edit/place-edit?id=' + encodeURIComponent(id));
  },

  navigatePlace(e) {
    if (this._openLocBusy) return;
    const id = e.currentTarget.dataset.id;
    const place = store.getPlaces().find((x) => x.id === id);
    if (!place || !geo.isValidLocation(place.latitude, place.longitude)) {
      wx.showToast({ title: '这个地点没有位置，请编辑后重新选点', icon: 'none' });
      this.refresh();
      return;
    }
    this._openLocBusy = true;
    wx.openLocation({
      latitude: Number(place.latitude),
      longitude: Number(place.longitude),
      name: place.name || '常用地点',
      address: place.address || '',
      scale: 16,
      fail: () => wx.showToast({ title: '打开地图失败，请重试', icon: 'none' }),
      complete: () => { setTimeout(() => { this._openLocBusy = false; }, 600); }
    });
  },

  deletePlace(e) {
    const id = e.currentTarget.dataset.id;
    if (this._modalBusy) return;
    if (!store.getPlaces().some((x) => x.id === id)) {
      wx.showToast({ title: '常用地点已不存在，请刷新后重试', icon: 'none' });
      this.refresh();
      return;
    }
    this._modalBusy = true;
    wx.showModal({
      title: '删除常用地点',
      content: '确定删除这个常用地点吗？停车记录不受影响。',
      confirmText: '删除', confirmColor: '#d64545', cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        let removedPlace = false;
        try { removedPlace = store.deletePlace(id); }
        catch (err) {
          wx.showToast({ title: (err && err.userMessage) || '删除常用地点失败，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (!removedPlace) {
          wx.showToast({ title: '常用地点已不存在，请刷新后重试', icon: 'none' });
          this.refresh();
          return;
        }
        this.refresh();
        wx.showToast({ title: '已删除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  addFavorite() {
    if (store.getFavorites().length >= 1000) {
      wx.showToast({ title: '常用停车场已达上限1000个，请先删除一些', icon: 'none', duration: 2500 });
      return;
    }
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
        let removedVehicle = false;
        try {
          removedVehicle = store.deleteVehicle(id);
        } catch (err) {
          wx.showToast({ title: (err && err.userMessage) || '删除车辆失败，本地空间可能不足，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (!removedVehicle) {
          wx.showToast({ title: '车辆已不存在，请刷新后重试', icon: 'none' });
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
        const target = store.getFavorites().find((x) => x.id === id);
        let removedFavorite = false;
        try {
          removedFavorite = store.deleteFavorite(id);
          if (removedFavorite && target && target.payQrPhoto) photosUtil.removePhotoFiles([target.payQrPhoto]);
        } catch (err) {
          wx.showToast({ title: (err && err.userMessage) || '删除常用停车场失败，本地空间可能不足，请重试', icon: 'none' });
          this.refresh();
          return;
        }
        if (!removedFavorite) {
          wx.showToast({ title: '常用停车场已不存在，请刷新后重试', icon: 'none' });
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
