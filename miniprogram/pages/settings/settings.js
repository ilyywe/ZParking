const config = require('../../config/index');
const store = require('../../utils/store');
const ad = require('../../utils/ad');
const photosUtil = require('../../utils/photos');
const { buildBackup, parseBackup } = require('../../utils/features');
const { formatDateTime, formatMoney } = require('../../utils/time');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');

/** 全局规则摘要：0 是已设置的值（如封顶填 0 = 不封顶），不能当作未填。 */
function feeSummary(fee) {
  const f = fee || {};
  const parts = [];
  if (f.freeMinutes != null) parts.push('免费时长 ' + f.freeMinutes + ' 分钟');
  if (f.hourlyFee != null) parts.push('每小时 ' + formatMoney(f.hourlyFee));
  if (f.capFee != null) parts.push(f.capFee > 0 ? '单次总封顶 ' + formatMoney(f.capFee) : '封顶填 0（不封顶）');
  return parts.length ? parts.join('、') : '未设置';
}

function countsOf(records, vehicles, favorites) {
  const list = records || [];
  return {
    total: list.length,
    active: list.filter((r) => r.status !== 'ended').length,
    history: list.filter((r) => r.status === 'ended').length,
    vehicles: (vehicles || []).length,
    favorites: (favorites || []).length
  };
}

function countsText(c) {
  return c.total + ' 条记录（正在停车 ' + c.active + ' 条、历史 ' + c.history + ' 条）、' +
    c.vehicles + ' 辆车、' + c.favorites + ' 个常用停车场';
}

Page({
  data: {
    premium: false,
    showPremiumFeatures: config.SHOW_PREMIUM_FEATURES,
    feeForm: { freeMinutes: '', hourlyFee: '', capFee: '' },
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0,
    importText: '',
    showImport: false,
    importBusy: false,
    feeDirty: false,
    feeSaved: false
  },
  _navBusy: false,
  _exportBusy: false,
  _modalBusy: false,
  _importBusy: false,

  onShow() {
    this.refresh();
  },

  refresh() {
    const showPremiumFeatures = config.SHOW_PREMIUM_FEATURES;
    const premium = showPremiumFeatures && store.isPremium();
    const fee = store.getSavedFeeSettings();
    this.setData({
      premium,
      showPremiumFeatures,
      feeForm: this.data.feeDirty ? this.data.feeForm : {
        freeMinutes: fee.freeMinutes == null ? '' : String(fee.freeMinutes),
        hourlyFee: fee.hourlyFee == null ? '' : String(fee.hourlyFee),
        capFee: fee.capFee == null ? '' : String(fee.capFee)
      },
      // 已保存过全局规则且未再修改：按钮持续显示“已设置全局规则”
      feeSaved: this.data.feeDirty ? false : (fee.freeMinutes != null || fee.hourlyFee != null || fee.capFee != null),
      activeCount: store.getActiveRecords().length,
      historyCount: store.getHistoryRecords().length,
      vehicleCount: store.getVehicles().length,
      favoriteCount: store.getFavorites().length
    });
  },

  onShareAppMessage() {
    return {
      title: 'ZParking：停好车记一下，找车不迷路',
      path: '/pages/index/index'
    };
  },

  unlock() {
    if (config.FIRST_RELEASE_ALL_FREE || !config.SHOW_PREMIUM_FEATURES) return;
    ad.unlockPremium().then(() => this.refresh());
  },

  onFeeInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ['feeForm.' + field]: e.detail.value, feeDirty: true, feeSaved: false });
  },

  saveFeeSettings() {
    if (!this.data.premium) {
      this.unlock();
      return;
    }
    const f = this.data.feeForm;
    const raw = [f.freeMinutes, f.hourlyFee, f.capFee].map((v) => String(v == null ? '' : v).trim());
    const nums = raw.map((v) => (v === '' ? null : Number(v)));
    if (nums.some((n) => n !== null && (!isFinite(n) || n < 0 || n > 100000))) {
      wx.showToast({ title: '规则请填数字（封顶不填表示不封顶）', icon: 'none' });
      return;
    }
    // 只保存实际填写的项：免费时长留空=无免费时长，每小时留空=不估算，封顶留空=不封顶
    const settings = {};
    if (nums[0] !== null) settings.freeMinutes = Math.floor(nums[0]);
    if (nums[1] !== null) settings.hourlyFee = Math.round(nums[1] * 100) / 100;
    if (nums[2] !== null) settings.capFee = Math.round(nums[2] * 100) / 100;
    try { store.saveFeeSettings(settings); }
    catch (e) { wx.showToast({ title: '保存失败，请重试', icon: 'none' }); return; }
    const allEmpty = raw.every((v) => v === '');
    this.setData({ feeDirty: false });
    this.refresh();
    wx.showToast({
      title: allEmpty ? '已清除全局规则，不填不算费' : '已保存全局规则',
      icon: allEmpty ? 'none' : 'success',
      duration: allEmpty ? 2200 : 1500
    });
  },

  clearFeeSettings() {
    if (this._modalBusy) return;
    const saved = store.getSavedFeeSettings();
    const hasSaved = saved.freeMinutes != null || saved.hourlyFee != null || saved.capFee != null;
    const hasForm = ['freeMinutes', 'hourlyFee', 'capFee']
      .some((k) => String(this.data.feeForm[k] == null ? '' : this.data.feeForm[k]).trim() !== '');
    if (!hasSaved && !hasForm) {
      wx.showToast({ title: '当前没有已设置的全局规则', icon: 'none' });
      return;
    }
    this._modalBusy = true;
    wx.showModal({
      title: '清除全局规则',
      content: '将清除设置页的全局停车费规则（' + feeSummary(saved) + '）。清除后，没有单独规则的收费记录不再估算停车费、不再显示免费倒计时；记录和常用停车场里已单独填写的规则不受影响。确定清除吗？',
      confirmText: '清除规则',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        try { store.saveFeeSettings({}); }
        catch (e) { wx.showToast({ title: '清除失败，请重试', icon: 'none' }); return; }
        this.setData({ feeDirty: false, feeForm: { freeMinutes: '', hourlyFee: '', capFee: '' } });
        this.refresh();
        wx.showToast({ title: '已清除全局规则', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  clearAllData() {
    if (this._modalBusy) return;
    this._modalBusy = true;
    wx.showModal({
      title: '清除全部本地数据',
      content: '将删除全部停车记录、历史记录、照片（含标注图）、车辆、常用停车场和停车费规则，无法恢复，确定清除吗？',
      confirmText: '全部清除',
      confirmColor: '#d64545',
      cancelText: '取消',
      success: (res) => {
        this._modalBusy = false;
        if (!res.confirm) return;
        let records;
        try { records = store.clearAllData(); }
        catch (e) { wx.showToast({ title: '清除失败，请重试', icon: 'none' }); return; }
        const allPhotos = [];
        records.forEach((r) => (r.photos || []).forEach((p) => allPhotos.push(p)));
        photosUtil.removePhotoFiles(allPhotos);
        // 全部清除已确认：扫描照片目录删光残留孤儿文件（含未登记的标注图）
        photosUtil.cleanupOrphanPhotoFiles([], { allowEmpty: true });
        try { wx.getFileSystemManager().unlinkSync(wx.env.USER_DATA_PATH + '/zparking-backup.json'); } catch (e) {}
        this.setData({ importText: '', showImport: false, feeDirty: false });
        this.refresh();
        wx.showToast({ title: '已清除', icon: 'success' });
      },
      fail: () => { this._modalBusy = false; }
    });
  },

  exportBackup() {
    if (this._exportBusy) return;
    this._exportBusy = true;
    const backup = buildBackup({
      records: store.loadRecords(),
      vehicles: store.getVehicles(),
      favorites: store.getFavorites(),
      feeSettings: store.getSavedFeeSettings()
    });
    const text = JSON.stringify(backup, null, 2);
    const filePath = wx.env.USER_DATA_PATH + '/zparking-backup.json';
    try {
      wx.getFileSystemManager().writeFileSync(filePath, text, 'utf8');
    } catch (e) {
      this._exportBusy = false;
      wx.showToast({ title: '备份文件生成失败', icon: 'none' });
      return;
    }
    if (wx.shareFileMessage) {
      wx.shareFileMessage({
        filePath,
        fileName: 'ZParking备份.json',
        success: () => { this._exportBusy = false; },
        fail: (err) => {
          this._exportBusy = false;
          if (String((err && err.errMsg) || '').indexOf('cancel') < 0) {
            wx.showToast({ title: '分享备份失败，可重新导出', icon: 'none' });
          }
        }
      });
    } else {
      this._exportBusy = false;
      wx.showToast({ title: '当前微信版本不支持分享文件', icon: 'none' });
    }
  },

  toggleImport() {
    this.setData({ showImport: !this.data.showImport });
  },

  onImportInput(e) {
    this.setData({ importText: e.detail.value });
  },

  importBackup() {
    const text = String(this.data.importText || '').trim();
    if (!text) {
      wx.showToast({ title: '请先粘贴备份内容，或从聊天选择备份文件', icon: 'none', duration: 2500 });
      return;
    }
    this.confirmImport(text, '粘贴的内容');
  },

  /** 从聊天选择备份文件导入（首选方式）；失败时提示改用下方粘贴兜底。 */
  chooseBackupFile() {
    if (this._importBusy) return;
    if (typeof wx.chooseMessageFile !== 'function') {
      wx.showModal({
        title: '当前微信版本不支持选文件',
        content: '请把备份文件内容复制后，粘贴到下方输入框再导入。',
        showCancel: false,
        confirmText: '知道了'
      });
      return;
    }
    this._importBusy = true;
    this.setData({ importBusy: true });
    const done = () => { this._importBusy = false; this.setData({ importBusy: false }); };
    ensurePrivacyAuthorize()
      .then(() => {
        wx.chooseMessageFile({
          count: 1,
          type: 'file',
          extension: ['json', 'txt'],
          success: (res) => {
            const file = res && res.tempFiles && res.tempFiles[0];
            if (!file || !file.path) {
              done();
              wx.showToast({ title: '没有选到文件，可改用下方粘贴方式导入', icon: 'none', duration: 2500 });
              return;
            }
            if (file.size && file.size > 2000000) {
              done();
              wx.showModal({
                title: '文件过大',
                content: '所选文件超过备份大小上限，请确认选的是 ZParking 导出的备份文件（.json）。',
                showCancel: false,
                confirmText: '知道了'
              });
              return;
            }
            wx.getFileSystemManager().readFile({
              filePath: file.path,
              encoding: 'utf8',
              success: (readRes) => {
                done();
                this.confirmImport(String(readRes.data || ''), '文件「' + (file.name || '备份文件') + '」');
              },
              fail: () => {
                done();
                wx.showModal({
                  title: '读取文件失败',
                  content: '无法读取所选文件，可把备份内容复制后粘贴到下方输入框再导入。',
                  showCancel: false,
                  confirmText: '知道了'
                });
              }
            });
          },
          fail: (err) => {
            done();
            const kind = classifyError(err);
            if (kind === 'cancel') return;
            if (kind === 'privacy') {
              wx.showModal({
                title: '暂时无法从聊天选文件',
                content: '隐私指引尚未包含「从聊天选择文件」，暂时不能用这种方式导入。请先把备份内容粘贴到下方输入框导入；指引更新生效后即可从聊天选文件。',
                showCancel: false,
                confirmText: '知道了'
              });
            } else if (kind === 'auth') {
              wx.showModal({
                title: '未获得文件访问权限',
                content: '没有权限读取聊天文件，可把备份内容复制后粘贴到下方输入框再导入。',
                showCancel: false,
                confirmText: '知道了'
              });
            } else {
              wx.showToast({ title: '选择文件失败，可改用下方粘贴方式导入', icon: 'none', duration: 2500 });
            }
          }
        });
      })
      .catch((err) => {
        done();
        if (classifyError(err) === 'cancel') return;
        wx.showModal({
          title: '未同意隐私指引',
          content: '未同意隐私指引，无法从聊天选择文件。可把备份内容粘贴到下方输入框导入，或同意指引后再试。',
          showCancel: false,
          confirmText: '知道了'
        });
      });
  },

  /** 校验备份并弹出确认：备份时间、当前 vs 备份数量、费率覆盖、空备份强警告。 */
  confirmImport(text, sourceLabel) {
    const result = parseBackup(text);
    if (!result.ok) {
      wx.showModal({ title: '导入失败', content: result.error, showCancel: false, confirmText: '知道了' });
      return;
    }
    const d = result.data;
    const backupCounts = countsOf(d.records, d.vehicles, d.favorites);
    const currentCounts = countsOf(store.loadRecords(), store.getVehicles(), store.getFavorites());
    const exportedTs = result.exportedAt ? Date.parse(result.exportedAt) : NaN;
    const backupTimeText = isFinite(exportedTs)
      ? formatDateTime(exportedTs)
      : '备份未记录导出时间（请确认这是你自己导出的备份）';
    const isEmptyBackup = backupCounts.total === 0 && backupCounts.vehicles === 0 && backupCounts.favorites === 0;
    const currentFee = store.getSavedFeeSettings();
    const backupFee = d.feeSettings || {};
    const backupFeeEmpty = backupFee.freeMinutes == null && backupFee.hourlyFee == null && backupFee.capFee == null;
    const lines = [];
    if (isEmptyBackup) {
      lines.push('⚠️ 这是一份空备份：0 条记录、0 辆车、0 个常用停车场。导入后当前全部数据将被清空，且无法恢复！如果这不是你想要的，请点取消。');
    }
    lines.push('来源：' + sourceLabel);
    lines.push('备份时间：' + backupTimeText);
    lines.push('当前数据：' + countsText(currentCounts));
    lines.push('备份数据：' + countsText(backupCounts));
    lines.push('导入将用备份整体覆盖当前数据（不是合并），当前多出的记录、车辆和常用停车场会被删除。');
    lines.push('全局停车费规则也会被覆盖：当前（' + feeSummary(currentFee) + '）→ 备份（' + feeSummary(backupFee) + '）。' +
      (backupFeeEmpty
        ? '备份里没有全局规则，导入后当前全局规则将被清空。'
        : '备份里没填的规则项导入后变为空，不保留当前值。'));
    if (result.dropped) lines.push('备份中有 ' + result.dropped + ' 条无效数据将被跳过。');
    lines.push('照片不在备份内，导入后记录不带照片，原有照片文件会被删除。');
    lines.push('备份包含精确停车位置等信息，请只导入你自己导出的备份。');
    wx.showModal({
      title: isEmptyBackup ? '⚠️ 空备份警告' : '确认导入恢复',
      content: lines.join('\n'),
      confirmText: isEmptyBackup ? '仍要清空导入' : '确认导入',
      confirmColor: isEmptyBackup ? '#d64545' : undefined,
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        this.applyImport(d);
      }
    });
  },

  applyImport(d) {
    const old = {
      records: store.loadRecords(), vehicles: store.getVehicles(),
      favorites: store.getFavorites(), feeSettings: store.getSavedFeeSettings()
    };
    let importError = null;
    try {
      // 用户已确认导入覆盖：force 允许覆盖读取失败/损坏被封锁的旧数据
      store.saveRecords(d.records, { force: true });
      store.saveVehicles(d.vehicles, { force: true });
      store.saveFavorites(d.favorites, { force: true });
      store.saveFeeSettings(d.feeSettings || {}, { force: true });
      // 写后回读核对数量，防止只写入一部分却误报成功
      if (store.loadRecords().length !== d.records.length ||
          store.getVehicles().length !== d.vehicles.length ||
          store.getFavorites().length !== d.favorites.length) {
        throw new Error('verify failed');
      }
    } catch (e) {
      importError = e;
    }
    if (importError) {
      // 逐项回滚并如实报告：回滚也可能失败，不能假装已保留原数据
      const failed = [];
      const rollback = [
        ['停车记录', () => store.saveRecords(old.records, { force: true, silent: true })],
        ['车辆', () => store.saveVehicles(old.vehicles, { force: true, silent: true })],
        ['常用停车场', () => store.saveFavorites(old.favorites, { force: true, silent: true })],
        ['全局停车费规则', () => store.saveFeeSettings(old.feeSettings, { force: true, silent: true })]
      ];
      rollback.forEach(([label, fn]) => { try { fn(); } catch (e2) { failed.push(label); } });
      this.setData({ feeDirty: false });
      this.refresh();
      if (!failed.length) {
        wx.showModal({
          title: '导入失败',
          content: '导入未完成，已恢复为导入前的数据，原数据未受影响。可以重新导入，或换一份备份再试。',
          showCancel: false,
          confirmText: '知道了'
        });
      } else {
        wx.showModal({
          title: '导入失败，恢复也未完全成功',
          content: '导入未完成，且以下数据恢复失败：' + failed.join('、') +
            '。当前数据可能不完整，请先不要清除数据；可以重新导入同一份备份，或通过设置页邮箱反馈。',
          showCancel: false,
          confirmText: '知道了'
        });
      }
      return;
    }
    const oldPhotos = [];
    old.records.forEach((r) => (r.photos || []).forEach((p) => oldPhotos.push(p)));
    const importedRecords = store.loadRecords();
    photosUtil.removeUnreferencedPhotoFiles(oldPhotos, importedRecords);
    // 导入已回读核对数量，空记录是确认过的真实结果，可 allowEmpty 删光旧照片孤儿
    photosUtil.cleanupOrphanPhotoFiles(importedRecords, { allowEmpty: true });
    this.setData({ importText: '', showImport: false, feeDirty: false });
    this.refresh();
    wx.showToast({ title: '导入恢复成功', icon: 'success' });
  },

  goGarage() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/garage/garage', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  },

  goAbout() {
    if (this._navBusy) return;
    this._navBusy = true;
    wx.navigateTo({ url: '/pages/about/about', complete: () => { setTimeout(() => { this._navBusy = false; }, 600); } });
  }
});
