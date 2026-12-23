/**
 * 底层加固 node 测试：存储封锁/坐标/费率锁/备份/孤儿照片。
 * 运行：node tests/utils-hardening.test.js
 */
'use strict';
const assert = require('assert');

// ---- wx mock（必须在 require utils 前装好） ----
const storage = new Map();
const failGetKeys = new Set();
let failSetQuota = false;
let setCalls = 0;
const toasts = [];
const fsFiles = new Set();
const unlinked = [];
global.wx = {
  env: { USER_DATA_PATH: '/userdata' },
  getStorageSync(key) {
    if (failGetKeys.has(key)) throw { errMsg: 'getStorageSync:fail mock' };
    return storage.has(key) ? JSON.parse(JSON.stringify(storage.get(key))) : '';
  },
  setStorageSync(key, value) {
    setCalls += 1;
    if (failSetQuota) throw { errMsg: 'setStorageSync:fail exceed storage max size' };
    storage.set(key, JSON.parse(JSON.stringify(value)));
  },
  removeStorageSync(key) { storage.delete(key); },
  showToast(opts) { toasts.push(opts.title); },
  getFileSystemManager() {
    return {
      mkdir(o) { o.success && o.success(); },
      copyFile(o) { o.success && o.success(); },
      unlink(o) { unlinked.push(o.filePath); fsFiles.delete(o.filePath.split('/').pop()); },
      readdir(o) { o.success && o.success({ files: Array.from(fsFiles) }); }
    };
  }
};

const geo = require('../miniprogram/utils/geo');
const time = require('../miniprogram/utils/time');
const store = require('../miniprogram/utils/store');
const stats = require('../miniprogram/utils/stats');
const features = require('../miniprogram/utils/features');
const photos = require('../miniprogram/utils/photos');

let passed = 0;
function ok(cond, name) { assert.ok(cond, name); passed += 1; }
function eq(a, b, name) { assert.strictEqual(a, b, name + ' (got ' + a + ', want ' + b + ')'); passed += 1; }
function throwsCode(fn, code, name) {
  try { fn(); } catch (e) { eq(e.code, code, name); return e; }
  assert.fail(name + ': 应抛错');
}
function reset() {
  failGetKeys.clear(); failSetQuota = false; toasts.length = 0;
  storage.clear();
  store.clearAllData({ silent: true });
  storage.clear();
}
const NOW = Date.now();
const HOUR = 3600000;

// ---- geo：空/布尔/0,0 拒绝 ----
eq(geo.normalizeLocation('', 121.5), null, 'geo 空纬度拒绝');
eq(geo.normalizeLocation(null, null), null, 'geo null 拒绝');
eq(geo.normalizeLocation(true, 121.5), null, 'geo 布尔拒绝');
eq(geo.normalizeLocation(0, 0), null, 'geo 0,0 拒绝');
eq(geo.normalizeLocation('  ', '121.5'), null, 'geo 空格拒绝');
eq(geo.normalizeLocation('0x10', 121.5), null, 'geo 十六进制拒绝');
eq(geo.normalizeLocation([], 121.5), null, 'geo 数组拒绝');
ok(geo.normalizeLocation(0, 121.5), 'geo 单独 0 纬度有效');
ok(geo.normalizeLocation('31.2', '121.5'), 'geo 数字字符串有效');
eq(geo.distanceMeters('', 121, 31, 121), null, 'geo 距离空坐标 null');
eq(geo.bearingDegrees(0, 0, 31, 121), null, 'geo 方位 0,0 null');
eq(geo.isValidLocation(31, 121), true, 'geo 正常坐标有效');

// ---- time：严格数值 ----
eq(time.calcFee(NOW - HOUR, NOW, { hourlyFee: true }).fee, null, 'time 布尔费率不估算');
eq(time.calcFee(NOW - HOUR, NOW, { hourlyFee: '' }).fee, null, 'time 空费率不估算');
eq(time.calcFee(NOW - 2 * HOUR, NOW, { freeMinutes: 30, hourlyFee: 10 }).fee, 20, 'time 正常估算');
eq(time.calcFee(true, NOW, { hourlyFee: 10 }).fee, null, 'time 布尔开始时间不估算');
eq(time.calcFee(NOW - HOUR, NOW, { hourlyFee: 100001 }).fee, null, 'time 超上限费率不估算');
eq(time.formatMoney(true), '¥0.00', 'time 布尔金额不转 1');

// ---- 存储：无数据 vs 读取失败 ----
reset();
let r = store.loadRecordsResult();
ok(r.ok && !r.exists && r.records.length === 0, 'store 无数据 ok/exists=false');
store.upsertRecord({ id: 'a', createdAt: NOW - HOUR, parkingName: '甲', latitude: '', longitude: 121.5 });
let saved = store.getRecordById('a');
eq(saved.latitude, null, 'store 空坐标存 null');
eq(saved.longitude, null, 'store 空坐标经度也 null（不成对不存）');

failGetKeys.add(store.STORAGE_KEYS.records);
r = store.loadRecordsResult();
ok(!r.ok && r.error.code === 'STORAGE_READ_FAILED', 'store 读取失败区分');
eq(store.loadRecords().length, 0, 'store 读取失败展示空列表');
ok(store.isStorageBlocked('records'), 'store 读取失败已封锁');
throwsCode(() => store.upsertRecord({ id: 'b', createdAt: NOW }),
  'STORAGE_READ_FAILED', 'store 读取失败禁止 upsert 覆盖');
throwsCode(() => store.saveRecords([]), 'STORAGE_READ_FAILED', 'store 读取失败禁止 saveRecords 覆盖');
throwsCode(() => store.deleteRecord('a'), 'STORAGE_READ_FAILED', 'store 读取失败禁止删除覆盖');
ok(toasts.length > 0, 'store 封锁写入有 toast 提示');
failGetKeys.clear();
eq(store.loadRecords().length, 1, 'store 旧数据未被覆盖');
eq(store.getRecordById('a').parkingName, '甲', 'store 旧数据内容完好');
ok(!store.isStorageBlocked('records'), 'store 恢复可读后解封');

// 损坏类型封锁 + clearAllData 恢复
reset();
storage.set(store.STORAGE_KEYS.records, 'garbage');
r = store.loadRecordsResult();
ok(!r.ok && r.error.code === 'STORAGE_DATA_CORRUPT', 'store 类型损坏识别');
throwsCode(() => store.saveRecords([]), 'STORAGE_DATA_CORRUPT', 'store 损坏禁止覆盖');
eq(storage.get(store.STORAGE_KEYS.records), 'garbage', 'store 损坏数据原样保留');
store.clearAllData({ silent: true });
store.upsertRecord({ id: 'c', createdAt: NOW });
eq(store.loadRecords().length, 1, 'store 清除后可重新写入');

// 整表无法解析按损坏处理
reset();
storage.set(store.STORAGE_KEYS.vehicles, [{ nope: true }]);
ok(!store.loadVehiclesResult().ok, 'store 整表无法解析=损坏');
throwsCode(() => store.saveVehicles([]), 'STORAGE_DATA_CORRUPT', 'store 车辆损坏禁止覆盖');

// force 显式覆盖（用户确认导入等场景）
store.saveVehicles([], { force: true });
eq(store.getVehicles().length, 0, 'store force 可显式覆盖');

// 写入超限：wx 抛错归一化 + 单 key 预检
reset();
store.upsertRecord({ id: 'a', createdAt: NOW - HOUR });
failSetQuota = true;
const qErr = throwsCode(() => store.upsertRecord({ id: 'b', createdAt: NOW }),
  'STORAGE_QUOTA_EXCEEDED', 'store 写入超限分类');
ok(/空间不足/.test(qErr.userMessage), 'store 超限用户提示');
failSetQuota = false;
eq(store.loadRecords().length, 1, 'store 超限写入未落盘');
const beforeSetCalls = setCalls;
const huge = [];
for (let i = 0; i < 2000; i++) huge.push({ id: 'h' + i, createdAt: NOW, note: 'x'.repeat(1000) });
throwsCode(() => store.saveRecords(huge), 'STORAGE_QUOTA_EXCEEDED', 'store 单 key 超 1MB 预检');
eq(setCalls, beforeSetCalls, 'store 预检超限不调用 setStorageSync');

// 费率设置：损坏封锁、布尔/超上限丢弃
reset();
storage.set(store.STORAGE_KEYS.feeSettings, 42);
eq(Object.keys(store.getSavedFeeSettings()).length, 0, 'store 费率损坏返回空');
throwsCode(() => store.saveFeeSettings({ hourlyFee: 5 }),
  'STORAGE_DATA_CORRUPT', 'store 费率损坏禁止覆盖');
store.clearAllData({ silent: true });
store.saveFeeSettings({ freeMinutes: true, hourlyFee: 100001, capFee: 50 });
const feeSaved = store.getSavedFeeSettings();
eq(feeSaved.freeMinutes, undefined, 'store 布尔免费时长丢弃');
eq(feeSaved.hourlyFee, undefined, 'store 超上限每小时丢弃');
eq(feeSaved.capFee, 50, 'store 正常封顶保存');

// 车辆/常用：空名、重名、坐标归一化
reset();
throwsCode(() => store.upsertVehicle({ id: 'v1', name: '  ' }), 'VALIDATION_FAILED', 'store 车辆空名拒绝');
throwsCode(() => store.upsertFavorite({ id: 'f1', name: '' }), 'VALIDATION_FAILED', 'store 常用空名拒绝');
store.upsertFavorite({ id: 'f1', name: '万达', latitude: 0, longitude: 0 });
eq(store.getFavorites()[0].latitude, null, 'store 常用 0,0 存 null');
throwsCode(() => store.upsertFavorite({ id: 'f2', name: ' 万达 ' }),
  'VALIDATION_FAILED', 'store 常用重名拒绝');

// ---- 费率快照全锁定 ----
reset();
const fav = { id: 'f1', name: '万达', feeRule: { freeMinutes: null, hourlyFee: 10, capFee: null } };
const snap = store.bindFeeRuleSnapshot(fav, { freeMinutes: 30, hourlyFee: 99, capFee: 80 });
eq(snap.freeMinutes, 30, 'lock bind 补齐免费时长并锁定');
eq(snap.hourlyFee, 10, 'lock bind 专属每小时优先');
eq(snap.capFee, 80, 'lock bind 补齐封顶并锁定');
const resolved = store.resolveFeeSettings(
  { parkingChargeType: 'paid', feeRuleSnapshot: snap },
  { freeMinutes: 0, hourlyFee: 1, capFee: 1 });
eq(resolved.hourlyFee, 10, 'lock 改全局不影响已锁定记录');
const resolvedNull = store.resolveFeeSettings(
  { parkingChargeType: 'paid', feeRuleSnapshot: { freeMinutes: null, hourlyFee: null, capFee: null } },
  { hourlyFee: 10 });
eq(resolvedNull.hourlyFee, null, 'lock 快照空项不回退全局');

// 结束未估算落标记、历史不追溯
reset();
store.upsertRecord({
  id: 'u1', createdAt: NOW - 2 * HOUR, parkingChargeType: 'paid',
  feeRuleSnapshot: { freeMinutes: null, hourlyFee: null, capFee: null, favoriteId: '', favoriteName: '' }
});
store.saveFeeSettings({ hourlyFee: 10 }); // 之后才填全局
const endedU = store.endRecord('u1', NOW);
eq(endedU.feeSnapshot, null, 'lock 未估算费用快照空');
eq(endedU.feeNotEstimated, true, 'lock 结束落未估算标记');
eq(stats.recordFee(endedU, { hourlyFee: 10 }), null, 'lock 历史不追溯补算');
const st = stats.buildStats([endedU], { hourlyFee: 10 });
eq(st.months[0].hasFee, false, 'lock 统计未估算无费用');
eq(store.endRecord('u1', NOW + HOUR).endedAt, NOW, 'lock 重复结束不覆盖');

// 结束按锁定快照算、免费/未选口径
reset();
store.saveFeeSettings({ hourlyFee: 99 });
store.upsertRecord({
  id: 'p1', createdAt: NOW - 2 * HOUR, parkingChargeType: 'paid',
  feeRuleSnapshot: { freeMinutes: 30, hourlyFee: 10, capFee: null }
});
eq(store.endRecord('p1', NOW).feeSnapshot, 20, 'lock 结束按锁定快照算费');
store.upsertRecord({ id: 'fr', createdAt: NOW - HOUR, parkingChargeType: 'free' });
const endedFree = store.endRecord('fr', NOW);
eq(endedFree.feeSnapshot, 0, 'lock 免费结束费用 0');
eq(endedFree.feeNotEstimated, false, 'lock 免费非未估算');
store.upsertRecord({ id: 'un', createdAt: NOW - HOUR, parkingChargeType: '' });
eq(store.endRecord('un', NOW).feeNotEstimated, true, 'lock 未选收费结束未估算');

// 历史旧数据：无快照/布尔快照不追溯，有快照认快照
eq(stats.recordFee({ status: 'ended', createdAt: NOW - HOUR, endedAt: NOW, parkingChargeType: 'paid' },
  { hourlyFee: 10 }), null, 'stats 旧历史无快照不追溯');
eq(stats.recordFee({ status: 'ended', feeSnapshot: true, parkingChargeType: 'paid' }, {}),
  null, 'stats 布尔费用快照拒绝');
eq(stats.recordFee({ status: 'ended', feeSnapshot: 12.3, parkingChargeType: 'paid' }, {}),
  12.3, 'stats 认费用快照');
eq(stats.recordMinutes({ durationMinutesSnapshot: true, createdAt: NOW - HOUR, endedAt: NOW }),
  60, 'stats 布尔时长快照回退起止计算');

// 编辑只改备注不重锁；明确改费率才接受
reset();
store.upsertRecord({
  id: 'e1', createdAt: NOW - HOUR, parkingChargeType: 'paid', note: '旧备注',
  feeRuleSnapshot: { freeMinutes: null, hourlyFee: null, capFee: null, favoriteId: 'f1', favoriteName: '万达' }
});
store.saveFeeSettings({ hourlyFee: 99 });
const edited = store.upsertRecord({
  id: 'e1', createdAt: NOW - HOUR, parkingChargeType: 'paid', note: '新备注',
  feeRuleSnapshot: { freeMinutes: 30, hourlyFee: 99, capFee: 80, favoriteId: 'f1', favoriteName: '万达' }
});
eq(edited.note, '新备注', 'lock 编辑备注生效');
eq(edited.feeRuleSnapshot.hourlyFee, null, 'lock 只改备注补空项不重锁');
const noted = store.updateRecordNote('e1', '再改备注');
eq(noted.feeRuleSnapshot.hourlyFee, null, 'lock updateRecordNote 不动快照');
store.upsertRecord({
  id: 'e2', createdAt: NOW - HOUR, parkingChargeType: 'paid',
  feeRuleSnapshot: { freeMinutes: 0, hourlyFee: 10, capFee: null }
});
eq(store.upsertRecord({
  id: 'e2', createdAt: NOW - HOUR, parkingChargeType: 'paid',
  feeRuleSnapshot: { freeMinutes: 0, hourlyFee: 20, capFee: null }
}).feeRuleSnapshot.hourlyFee, 20, 'lock 明确改已有费率接受');
// 已结束记录编辑不重锁
store.endRecord('e2', NOW);
const histEdited = store.upsertRecord({
  id: 'e2', createdAt: NOW - HOUR, status: 'ended', endedAt: NOW + HOUR,
  note: '历史备注', parkingChargeType: 'paid', feeSnapshot: 999,
  feeRuleSnapshot: { freeMinutes: 0, hourlyFee: 50, capFee: null }
});
eq(histEdited.note, '历史备注', 'lock 历史改备注生效');
eq(histEdited.feeSnapshot, 20, 'lock 历史费用快照不被编辑覆盖');
eq(histEdited.endedAt, NOW, 'lock 历史结束时间不被编辑覆盖');

// ---- 分享编解码 ----
ok(features.buildShareQuery({ parkingName: 'x', latitude: '', longitude: 121 }).indexOf('la=') < 0,
  'share 空坐标不编码');
ok(features.buildShareQuery({ parkingName: 'x', latitude: true, longitude: 121 }).indexOf('la=') < 0,
  'share 布尔坐标不编码');
ok(features.buildShareQuery({ parkingName: 'x', latitude: 0, longitude: 0 }).indexOf('la=') < 0,
  'share 0,0 不编码');
ok(features.buildShareQuery({ parkingName: 'x', latitude: 31.2, longitude: 121.5 }).indexOf('la=31.200000') >= 0,
  'share 正常坐标编码');
eq(features.parseShareQuery({ la: '', lo: '121.5' }).hasLocation, false, 'share 解析空坐标拒绝');
eq(features.parseShareQuery({ la: true, lo: 121.5 }).hasLocation, false, 'share 解析布尔拒绝');
eq(features.parseShareQuery({ la: '0', lo: '0' }).hasLocation, false, 'share 解析 0,0 拒绝');
eq(features.parseShareQuery({ la: '31.2', lo: '121.5' }).latitude, 31.2, 'share 解析正常坐标');
eq(features.parseShareQuery({ c: true }).createdAt, null, 'share 布尔时间拒绝');
eq(features.findNearbyFavorite('', 121, [{ latitude: 31, longitude: 121 }]), null,
  'share 附近识别空坐标拒绝');

// ---- 备份校验 ----
function backupText(patch) {
  return JSON.stringify(Object.assign({
    app: 'ZParking', backupVersion: 1, exportedAt: new Date().toISOString(),
    records: [], vehicles: [], favorites: [], feeSettings: {}
  }, patch || {}));
}
let bp = features.parseBackup(backupText({
  records: [{
    id: 'r1', createdAt: NOW - HOUR, status: 'ended', endedAt: NOW,
    latitude: true, longitude: 121, parkingChargeType: 'paid',
    feeSnapshot: 2000000, durationMinutesSnapshot: 99999,
    feeRuleSnapshot: { freeMinutes: true, hourlyFee: 100001, capFee: 50 }
  }, {
    id: 'r2', createdAt: NOW + 10 * 86400000, status: 'active' // 未来时间跳过
  }, {
    id: 'r3', createdAt: NOW, status: 'ended', endedAt: NOW - HOUR // 结束早于开始跳过
  }],
  vehicles: [
    { id: 'v1', name: '小白' }, { id: 'v2', name: '  ' }, { id: 'v3', name: ' 小白 ' }
  ],
  favorites: [
    { id: 'f1', name: 'Wanda', latitude: 0, longitude: 0 },
    { id: 'f2', name: 'wanda' }, { id: 'f3', name: '' }
  ],
  feeSettings: { hourlyFee: true, capFee: 60 }
}));
ok(bp.ok, 'backup 基本解析 ok');
eq(bp.data.records.length, 1, 'backup 时间不合规记录跳过');
eq(bp.data.records[0].latitude, null, 'backup 布尔坐标归一化 null');
eq(bp.data.records[0].feeSnapshot, null, 'backup 费用超上限按未设置');
eq(bp.data.records[0].feeNotEstimated, true, 'backup 已结束无费用落未估算');
eq(bp.data.records[0].durationMinutesSnapshot, 60, 'backup 时长不一致按起止重算');
eq(bp.data.records[0].feeRuleSnapshot.hourlyFee, null, 'backup 费率超上限丢弃');
eq(bp.data.records[0].feeRuleSnapshot.capFee, 50, 'backup 正常费率保留');
eq(bp.data.vehicles.length, 1, 'backup 车辆空名/重名跳过');
eq(bp.data.favorites.length, 1, 'backup 常用空名/重名跳过');
eq(bp.data.favorites[0].latitude, null, 'backup 常用 0,0 归一化 null');
eq(bp.data.feeSettings.hourlyFee, undefined, 'backup 布尔全局费率丢弃');
eq(bp.data.feeSettings.capFee, 60, 'backup 正常全局费率保留');
ok(bp.dropped >= 6, 'backup dropped 计数');

eq(features.parseBackup(backupText({ backupVersion: undefined })).ok, true, 'backup 缺版本兼容');
eq(features.parseBackup(backupText({ backupVersion: 0 })).ok, true, 'backup v0 兼容');
eq(features.parseBackup(backupText({ backupVersion: 2 })).ok, false, 'backup 未来版本拒绝');
eq(features.parseBackup(backupText({ backupVersion: true })).ok, false, 'backup 布尔版本拒绝');
const many = [];
for (let i = 0; i < features.BACKUP_LIMITS.records + 1; i++) {
  many.push({ id: 'm' + i, createdAt: NOW });
}
eq(features.parseBackup(backupText({ records: many })).ok, false, 'backup 条数超上限整份拒绝');
// 往返：未估算标记保留
const rt = features.parseBackup(JSON.stringify(features.buildBackup({
  records: [{ id: 'x', createdAt: NOW - HOUR, status: 'ended', endedAt: NOW, feeNotEstimated: true, photos: ['/userdata/parking-photos/a.jpg'] }],
  vehicles: [], favorites: [], feeSettings: {}
})));
eq(rt.data.records[0].feeNotEstimated, true, 'backup 往返未估算保留');
eq(rt.data.records[0].photos.length, 0, 'backup 不带照片');

// ---- 孤儿照片 ----
eq(store.findOrphanPhotoPaths(['/a.jpg', '/b.jpg', '/b.jpg', true],
  [{ photos: ['/a.jpg'] }]).join(','), '/b.jpg', 'orphan 纯逻辑去重/过滤');
async function photoTests() {
  fsFiles.clear(); unlinked.length = 0;
  ['a.jpg', 'b.jpg', 'c.jpg'].forEach((f) => fsFiles.add(f));
  let res = await photos.cleanupOrphanPhotoFiles([]);
  ok(res.skipped && unlinked.length === 0, 'orphan 空记录默认跳过不删');
  res = await photos.cleanupOrphanPhotoFiles(null);
  ok(res.skipped && unlinked.length === 0, 'orphan 非数组跳过不删');
  res = await photos.cleanupOrphanPhotoFiles([
    { photos: ['/userdata/parking-photos/a.jpg'], annotatedPhotos: ['/userdata/parking-photos/c.jpg'] }
  ]);
  eq(res.deleted.join(','), '/userdata/parking-photos/b.jpg', 'orphan 只删未引用');
  eq(res.kept, 2, 'orphan 保留引用文件');
  res = await photos.cleanupOrphanPhotoFiles([], { allowEmpty: true });
  eq(res.deleted.length, 2, 'orphan allowEmpty 显式全清');
}

photoTests().then(() => {
  console.log('PASS ' + passed + ' assertions');
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
