const store = require('../../utils/store');
const photosUtil = require('../../utils/photos');
const { buildBackup, parseBackup, BACKUP_LIMITS, BACKUP_MAX_BYTES, checkBackupTextSize } = require('../../utils/features');
const eggs = require('../../utils/eggs');
const { formatDateTime } = require('../../utils/time');
const { ensurePrivacyAuthorize, classifyError } = require('../../utils/privacy');

// 导出预检、导入文件大小、parseBackup 统一按 UTF-8 字节数把关，
// 自己导出的备份一定能导回来。
const IMPORT_FILE_MAX_BYTES = BACKUP_MAX_BYTES;

function eggsBadgeCount(state) {
  return state && state.seen && typeof state.seen === 'object'
    ? Object.keys(state.seen).length : 0;
}

function countsOf(records, vehicles, favorites, places, eggsState) {
  const list = records || [];
  return {
    total: list.length,
    active: list.filter((r) => r.status !== 'ended').length,
    history: list.filter((r) => r.status === 'ended').length,
    vehicles: (vehicles || []).length,
    favorites: (favorites || []).length,
    places: (places || []).length,
    // eggsState 为 null 表示旧备份没有徽章数据，与「徽章为空」区分
    eggs: eggsState === null || eggsState === undefined ? null : eggsBadgeCount(eggsState)
  };
}

function countsText(c) {
  return c.total + ' 条记录（正在停车 ' + c.active + ' 条、历史 ' + c.history + ' 条）、' +
    c.vehicles + ' 辆车、' + c.favorites + ' 个常用停车场、' + (c.places || 0) + ' 个常用地点' +
    (c.eggs === null || c.eggs === undefined ? '' : '、' + c.eggs + ' 个彩蛋徽章');
}

Page({
  data: {
    activeCount: 0,
    historyCount: 0,
    vehicleCount: 0,
    favoriteCount: 0,
    placeCount: 0,
    badgeCount: 0,
    exportBusy: false,
    importBusy: false,
    storageWarning: ''
  },
  _exportBusy: false,
  _importBusy: false,

  onShow() {
    this.refresh();
  },

  refresh() {
    this.setData({
      activeCount: store.getActiveRecords().length,
      historyCount: store.getHistoryRecords().length,
      vehicleCount: store.getVehicles().length,
      favoriteCount: store.getFavorites().length,
      placeCount: store.getPlaces().length,
      badgeCount: eggsBadgeCount(eggs.exportState()),
      storageWarning: store.getDataHealth().warning
    });
  },

  exportBackup() {
    if (this._exportBusy || this._importBusy) return;
    // 数据损坏/读取失败时拦截导出，避免导出空/残缺备份覆盖好备份
    const health = store.getDataHealth();
    if (health.blocked) {
      wx.showModal({
        title: '暂时不能导出备份',
        content: '本地数据读取异常，现在导出只会得到空的或不完整的备份，已拦截以免覆盖你之前的好备份。可先导入一份好备份恢复，或清除全部数据后重新开始。',
        showCancel: false, confirmText: '知道了'
      });
      return;
    }
    const records = store.loadRecords();
    const vehicles = store.getVehicles();
    const favorites = store.getFavorites();
    const places = store.getPlaces();
    const eggsState = eggs.exportState();
    const badgeCount = eggsBadgeCount(eggsState);
    // 只有彩蛋徽章也算有数据：换机只想带走徽章时也能导出
    const isEmpty = !records.length && !vehicles.length && !favorites.length && !places.length && !badgeCount;
    if (isEmpty) {
      wx.showModal({
        title: '还没有可备份的数据',
        content: '当前没有停车记录、车辆、常用停车场、常用地点和彩蛋徽章，导出只会得到空备份，已拦截。先记录一次停车再来备份。',
        showCancel: false, confirmText: '知道了'
      });
      return;
    }
    // 超限按类别逐项提示，告诉用户到底删哪一类
    const overLimits = [
      ['停车记录', records.length, BACKUP_LIMITS.records, '删掉一些旧历史记录'],
      ['车辆', vehicles.length, BACKUP_LIMITS.vehicles, '删掉不再用的车辆'],
      ['常用停车场', favorites.length, BACKUP_LIMITS.favorites, '删掉不再用的常用停车场'],
      ['常用地点', places.length, BACKUP_LIMITS.places, '删掉不再用的常用地点']
    ].filter((item) => item[1] > item[2]);
    if (overLimits.length) {
      wx.showModal({
        title: '数据条数超过备份上限',
        content: '以下数据超过备份可导入的上限，现在导出导入时会失败，已拦截：\n' +
          overLimits.map((item) => '· ' + item[0] + ' ' + item[1] + ' 条（上限 ' + item[2] + ' 条），请先' + item[3]).join('\n'),
        showCancel: false, confirmText: '知道了'
      });
      return;
    }
    this._exportBusy = true;
    this.setData({ exportBusy: true });
    const finishExport = () => {
      this._exportBusy = false;
      this.setData({ exportBusy: false });
    };
    let handedOff = false; // 已交给系统分享面板时，busy 由分享回调释放
    try {
      const backup = buildBackup({
        records, vehicles, favorites, places,
        eggs: eggsState,
        lastBackupAt: store.getLastBackupAt() || null
      });
      const text = JSON.stringify(backup, null, 2);
      // 大小预检（按 UTF-8 字节数，与导入/parseBackup 同口径）
      if (!checkBackupTextSize(text).ok) {
        const counts = countsOf(records, vehicles, favorites, places, eggsState);
        wx.showModal({
          title: '备份文件过大',
          content: '当前数据生成的备份超过可导入的大小上限，现在导出导入时会失败，已拦截。当前数据：' +
            countsText(counts) + '。请先删掉一些旧历史记录（备注较长的记录优先）再导出。',
          showCancel: false, confirmText: '知道了'
        });
        return;
      }
      const filePath = wx.env.USER_DATA_PATH + '/zparking-backup.json';
      wx.getFileSystemManager().writeFileSync(filePath, text, 'utf8');
      if (!wx.shareFileMessage) {
        wx.showToast({ title: '当前微信版本不支持分享文件', icon: 'none' });
        return;
      }
      handedOff = true;
      wx.shareFileMessage({
        filePath,
        fileName: 'ZParking备份.json',
        success: () => { try { store.setLastBackupAt(Date.now()); } finally { finishExport(); } },
        fail: (err) => {
          try {
            if (String((err && err.errMsg) || '').indexOf('cancel') < 0) {
              wx.showToast({ title: '分享备份失败，可重新导出', icon: 'none' });
            }
          } finally { finishExport(); }
        }
      });
    } catch (e) {
      handedOff = false;
      wx.showToast({ title: '备份文件生成失败，请重试', icon: 'none' });
    } finally {
      if (!handedOff) finishExport();
    }
  },

  /** 从聊天选择备份文件导入。 */
  chooseBackupFile() {
    if (this._importBusy || this._exportBusy) return;
    if (typeof wx.chooseMessageFile !== 'function') {
      wx.showModal({
        title: '当前微信版本不支持选文件',
        content: '请升级微信到最新版本后再试。',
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
              wx.showToast({ title: '没有选到文件', icon: 'none', duration: 2500 });
              return;
            }
            if (file.size && file.size > IMPORT_FILE_MAX_BYTES) {
              done();
              wx.showModal({
                title: '文件过大',
                content: '所选文件超过备份大小上限（约 2MB），请确认选的是 ZParking 导出的备份文件（.json）。',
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
                  content: '无法读取所选文件，请确认选的是 ZParking 导出的备份文件后重试。',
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
                content: '隐私指引尚未包含「从聊天选择文件」，暂时不能导入。指引更新生效后即可从聊天选文件导入。',
                showCancel: false,
                confirmText: '知道了'
              });
            } else if (kind === 'auth') {
              wx.showModal({
                title: '未获得文件访问权限',
                content: '没有权限读取聊天文件，请在微信设置中允许后重试。',
                showCancel: false,
                confirmText: '知道了'
              });
            } else {
              wx.showToast({ title: '选择文件失败，请重试', icon: 'none', duration: 2500 });
            }
          }
        });
      })
      .catch((err) => {
        done();
        if (classifyError(err) === 'cancel') return;
        wx.showModal({
          title: '未同意隐私指引',
          content: '未同意隐私指引，无法从聊天选择文件。同意指引后再试。',
          showCancel: false,
          confirmText: '知道了'
        });
      });
  },

  /** 校验备份并弹出确认：备份时间、当前 vs 备份数量、整体覆盖说明、空备份强警告。 */
  confirmImport(text, sourceLabel) {
    const result = parseBackup(text);
    if (!result.ok) {
      wx.showModal({ title: '导入失败', content: result.error, showCancel: false, confirmText: '知道了' });
      return;
    }
    const d = result.data;
    const backupCounts = countsOf(d.records, d.vehicles, d.favorites, d.places, d.eggs);
    const currentCounts = countsOf(store.loadRecords(), store.getVehicles(), store.getFavorites(), store.getPlaces(), eggs.exportState());
    const exportedTs = result.exportedAt ? Date.parse(result.exportedAt) : NaN;
    const backupTimeText = isFinite(exportedTs)
      ? formatDateTime(exportedTs)
      : '备份未记录导出时间（请确认这是你自己导出的备份）';
    const isEmptyBackup = backupCounts.total === 0 && backupCounts.vehicles === 0 &&
      backupCounts.favorites === 0 && backupCounts.places === 0 && !backupCounts.eggs;
    const lines = [];
    if (isEmptyBackup) {
      lines.push(d.eggs
        ? '⚠️ 这是一份空备份：0 条记录、0 辆车、0 个常用停车场、0 个常用地点、0 个彩蛋徽章。导入后当前全部数据和彩蛋徽章将被清空，且无法恢复！如果这不是你想要的，请点取消。'
        : '⚠️ 这是一份空备份：0 条记录、0 辆车、0 个常用停车场、0 个常用地点。导入后当前记录、车辆、常用停车场和常用地点将被清空，且无法恢复（这份旧备份没有彩蛋徽章数据，当前徽章会保留）。如果这不是你想要的，请点取消。');
    }
    lines.push('来源：' + sourceLabel);
    lines.push('备份时间：' + backupTimeText);
    lines.push('当前数据：' + countsText(currentCounts));
    lines.push('备份数据：' + countsText(backupCounts));
    lines.push('导入将用备份整体覆盖当前数据（不是合并），当前多出的记录、车辆、常用停车场和常用地点会被删除。');
    if (result.dropped) lines.push('备份中有 ' + result.dropped + ' 条无效数据将被跳过。');
    lines.push('照片和离场缴费码不在备份内（只含照片数量），导入后记录不带照片、常用停车场不带缴费码，原有图片文件会被删除。');
    if (d.eggs) {
      lines.push(backupCounts.eggs
        ? '彩蛋徽章会随备份一起恢复（备份含 ' + backupCounts.eggs + ' 个），当前徽章将被覆盖。'
        : '备份的彩蛋徽章为空，导入后当前彩蛋徽章将被清空。');
    } else {
      lines.push('这份旧备份没有彩蛋徽章数据，导入后当前彩蛋徽章会保留，不会清空。');
    }
    lines.push('备份包含停车记录的精确位置与地址、停车场名、楼层/区域/车位与备注、车辆名称/车牌尾号/颜色/动力类型、充电与占位费信息、停车费规则与费用快照、常用停车场的位置/空位记忆/关门时间/收费规则、常用地点位置、彩蛋徽章和备份时间，请只导入你自己导出的备份。');
    wx.showModal({
      title: isEmptyBackup ? '⚠️ 空备份警告' : '确认导入恢复',
      content: lines.join('\n'),
      confirmText: isEmptyBackup ? '仍要清空导入' : '确认导入',
      confirmColor: isEmptyBackup ? '#d64545' : undefined,
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return;
        this.applyImport(d, result.exportedAt);
      }
    });
  },

  applyImport(d, exportedAt) {
    const old = {
      records: store.loadRecords(), vehicles: store.getVehicles(),
      favorites: store.getFavorites(), places: store.getPlaces(),
      eggs: eggs.exportState(), lastBackupAt: store.getLastBackupAt()
    };
    let importError = null;
    try {
      // 用户已确认导入覆盖：force 允许覆盖读取失败/损坏被封锁的旧数据
      store.saveRecords(d.records, { force: true });
      store.saveVehicles(d.vehicles, { force: true });
      store.saveFavorites(d.favorites, { force: true });
      store.savePlaces(d.places || [], { force: true });
      // 旧备份的旧版费率字段已下线，导入时忽略，不写入
      // 徽章写入失败不能假装成功：抛错走整体回滚
      if (d.eggs && !eggs.importState(d.eggs)) throw new Error('eggs import failed');
      // 上次备份时间以这份备份的导出时间为准；无导出时间才退回备份内记录的旧时间
      const exportedTs = exportedAt ? Date.parse(exportedAt) : NaN;
      if (isFinite(exportedTs) && exportedTs > 0 && exportedTs <= Date.now() + 86400000) {
        store.setLastBackupAt(Math.min(exportedTs, Date.now()));
      } else if (d.lastBackupAt) {
        store.setLastBackupAt(d.lastBackupAt);
      }
      // 写后回读核对数量，防止只写入一部分却误报成功
      if (store.loadRecords().length !== d.records.length ||
          store.getVehicles().length !== d.vehicles.length ||
          store.getFavorites().length !== d.favorites.length ||
          store.getPlaces().length !== (d.places || []).length ||
          (d.eggs && eggsBadgeCount(eggs.exportState()) !== eggsBadgeCount(d.eggs))) {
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
        ['常用地点', () => store.savePlaces(old.places, { force: true, silent: true })],
        ['彩蛋状态', () => { if (d.eggs && !eggs.importState(old.eggs)) throw new Error('eggs rollback'); }],
        ['备份时间', () => store.setLastBackupAt(old.lastBackupAt)]
      ];
      rollback.forEach(([label, fn]) => { try { fn(); } catch (e2) { failed.push(label); } });
      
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
            '。当前数据可能不完整，请先不要清除数据；可以重新导入同一份备份，或通过设置页意见反馈邮箱联系。',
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
    photosUtil.cleanupOrphanPhotoFiles(importedRecords, { allowEmpty: true, force: true });
    // 缴费码不在备份内：导入后旧缴费码文件已无引用，清掉避免残留
    photosUtil.cleanupOrphanPayQrFiles(store.getFavorites(), { allowEmpty: true, force: true });
    store.bumpDataEpoch(); // 通知其他 tab 页失效旧表单/脏设置
    this.refresh();
    wx.showToast({ title: '导入恢复成功', icon: 'success' });
  },

});
