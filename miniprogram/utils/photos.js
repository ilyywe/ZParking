/**
 * 现场照片持久化：把拍照/选图的临时文件复制到小程序本地持久目录
 * （wx.env.USER_DATA_PATH），关闭小程序后照片仍然存在。
 * 照片只存在用户手机本地，不上传任何服务器。
 *
 * 孤儿照片清理：cleanupOrphanPhotoFiles(records) 扫描照片目录，
 * 只删未被任何记录引用的文件。records 不是数组、或为空且未显式
 * allowEmpty 时直接跳过不删——避免读取失败拿到空列表时误删全部照片。
 * 记录部分损坏（dropped>0）同样跳过：无法解析条目的照片会被误判孤儿。
 * 待保存文件保护：默认只删修改时间早于 24 小时的孤儿文件（表单里刚
 * 持久化、还没保存进记录的照片不会被别的页面清理掉）；调用方可传
 * protectedPaths 显式保护，或 {force:true}/{minAgeMs:0} 明确立即清理
 * （如用户确认清除全部数据/导入覆盖后的清扫）。
 */
const store = require('./store');

function fileSystem() {
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.getFileSystemManager === 'function') {
      return wx.getFileSystemManager();
    }
  } catch (e) { /* 无文件系统时返回 null，调用方降级 */ }
  return null;
}

function userDataPath() {
  return (typeof wx !== 'undefined' && wx && wx.env && wx.env.USER_DATA_PATH) || '';
}

function photoDir() {
  const base = userDataPath();
  return base ? base + '/parking-photos' : '';
}

function payQrDir() {
  const base = userDataPath();
  return base ? base + '/parking-payqr' : '';
}

function ensureDir(dirPath) {
  return new Promise((resolve) => {
    const fs = fileSystem();
    const dir = dirPath || photoDir();
    if (!fs || !dir) { resolve(false); return; }
    fs.mkdir({
      dirPath: dir,
      recursive: true,
      success: () => resolve(true),
      fail: () => resolve(true) // 目录已存在时也会 fail，忽略即可
    });
  });
}

function extOf(path) {
  const m = /\.([a-zA-Z0-9]+)(?:\?.*)?$/.exec(path || '');
  return m ? '.' + m[1].toLowerCase() : '.jpg';
}

function persistOne(tempPath, dirPath) {
  const fs = fileSystem();
  const dir = dirPath || photoDir();
  const dest =
    dir + '/' + Date.now().toString(36) + '_' +
    Math.random().toString(36).slice(2, 10) + extOf(tempPath);
  return new Promise((resolve, reject) => {
    if (!fs || !dir) { reject(new Error('file system unavailable')); return; }
    fs.copyFile({
      srcPath: tempPath,
      destPath: dest,
      success: () => resolve(dest),
      fail: (err) => reject(err)
    });
  });
}

/** 批量持久化，返回成功保存的本地路径数组（无效路径直接跳过） */
function persistPhotos(tempPaths) {
  const paths = (Array.isArray(tempPaths) ? tempPaths : [])
    .filter((p) => typeof p === 'string' && p);
  if (!paths.length) return Promise.resolve([]);
  return ensureDir().then(() => {
    const tasks = paths.map((p) => persistOne(p).catch(() => null));
    return Promise.all(tasks).then((saved) => saved.filter(Boolean));
  });
}

const ORPHAN_MIN_AGE_MS = 24 * 3600000; // 孤儿文件默认年龄宽限 24 小时

/** 是否可删的持久图片路径：只限照片/缴费码两个目录内的单层文件，拒 .. 与子目录穿越。 */
function isRemovablePhotoPath(p) {
  const base = userDataPath();
  if (typeof p !== 'string' || !p || !base) return false;
  if (p.indexOf('\\') >= 0) return false;
  const dirs = [base + '/parking-photos/', base + '/parking-payqr/'];
  const dir = dirs.find((d) => p.indexOf(d) === 0);
  if (!dir) return false;
  const name = p.slice(dir.length);
  if (!name || name.indexOf('/') >= 0) return false;
  if (name === '.' || name === '..' || name.indexOf('..') >= 0) return false;
  return true;
}

/** 只删照片/缴费码目录内的文件路径（去重），忽略不存在等错误。返回实际发起删除的路径。 */
function removePhotoFiles(paths) {
  const fs = fileSystem();
  const seen = {};
  const targets = (Array.isArray(paths) ? paths : []).filter((p) => {
    if (!isRemovablePhotoPath(p) || seen[p]) return false;
    seen[p] = true;
    return true;
  });
  if (fs) {
    targets.forEach((p) => { fs.unlink({ filePath: p, fail: () => {} }); });
  }
  return targets;
}

/** 只删除未被任何记录引用的照片文件，避免共享路径被误删。records 为删除后剩余记录。 */
function removeUnreferencedPhotoFiles(paths, records) {
  return removePhotoFiles(store.findOrphanPhotoPaths(paths, records));
}

/** 文件修改时间（ms）：fs.stat 的 lastModifiedTime 可能是秒，统一换算；拿不到返回 null。 */
function fileModifiedAt(fs, filePath) {
  return new Promise((resolve) => {
    if (!fs || typeof fs.stat !== 'function') { resolve(null); return; }
    try {
      fs.stat({
        path: filePath,
        success: (res) => {
          const stats = res && (Array.isArray(res.stats) ? res.stats[0] : res.stats);
          let t = stats ? Number(stats.lastModifiedTime) : NaN;
          if (!isFinite(t) || t <= 0) { resolve(null); return; }
          if (t < 1e12) t *= 1000; // 秒 -> 毫秒
          resolve(t);
        },
        fail: () => resolve(null)
      });
    } catch (e) { resolve(null); }
  });
}

/**
 * 从孤儿候选里挑可删的：protectedPaths 永不删；默认只删早于
 * ORPHAN_MIN_AGE_MS 的（拿不到修改时间按待保存保护，不删）；
 * options.force 或 minAgeMs:0 时不看年龄（显式清除/导入清扫）。
 * options: {protectedPaths, minAgeMs, now, force}
 * 返回 Promise<{eligible, keptProtected, keptRecent}>
 */
function eligibleOrphans(fs, orphans, options) {
  const opts = options || {};
  const protectedSet = {};
  (Array.isArray(opts.protectedPaths) ? opts.protectedPaths : []).forEach((p) => {
    if (typeof p === 'string' && p) protectedSet[p] = true;
  });
  const minAgeMs = opts.force ? 0
    : typeof opts.minAgeMs === 'number' && isFinite(opts.minAgeMs) && opts.minAgeMs >= 0
      ? opts.minAgeMs : ORPHAN_MIN_AGE_MS;
  const now = typeof opts.now === 'number' && isFinite(opts.now) ? opts.now : Date.now();
  const candidates = orphans.filter((p) => !protectedSet[p]);
  const keptProtected = orphans.length - candidates.length;
  if (minAgeMs === 0) {
    return Promise.resolve({ eligible: candidates, keptProtected, keptRecent: 0 });
  }
  return Promise.all(candidates.map((p) =>
    fileModifiedAt(fs, p).then((mtime) => ({ p, old: mtime !== null && now - mtime >= minAgeMs }))
  )).then((rows) => ({
    eligible: rows.filter((r) => r.old).map((r) => r.p),
    keptProtected,
    keptRecent: rows.filter((r) => !r.old).length
  }));
}

/** 存储部分损坏/读取失败时禁止孤儿清理（残缺列表会误判孤儿）。 */
function cleanupBlockedByStore(kind) {
  try {
    const result = kind === 'favorites' ? store.loadFavoritesResult() : store.loadRecordsResult();
    return !result.ok || result.dropped > 0;
  } catch (e) { return true; }
}

/**
 * 孤儿照片清理工具：扫描 parking-photos 目录，删除未被 records 引用的文件。
 * 返回 Promise<{scanned, deleted, kept, skipped, reason?}>，永不 reject。
 * 安全闸：records 非数组跳过；records 为空且未传 {allowEmpty:true} 跳过
 * （空列表可能来自读取失败，此时删文件会误删全部照片）。
 */
function cleanupOrphanPhotoFiles(records, options) {
  const opts = options || {};
  const skipped = (reason) =>
    Promise.resolve({ scanned: 0, deleted: [], kept: 0, skipped: true, reason });
  if (!Array.isArray(records)) return skipped('records-not-array');
  if (records.length === 0 && !opts.allowEmpty) return skipped('empty-records');
  if (!opts.force && cleanupBlockedByStore('records')) return skipped('records-partial-corrupt');
  const fs = fileSystem();
  const dir = photoDir();
  if (!fs || !dir || typeof fs.readdir !== 'function') return skipped('no-file-system');
  return new Promise((resolve) => {
    fs.readdir({
      dirPath: dir,
      success: (res) => {
        const names = res && Array.isArray(res.files) ? res.files : [];
        const filePaths = names
          .filter((n) => typeof n === 'string' && n && n.indexOf('/') < 0)
          .map((n) => dir + '/' + n);
        const orphans = store.findOrphanPhotoPaths(filePaths, records);
        eligibleOrphans(fs, orphans, opts).then((picked) => {
          const deleted = removePhotoFiles(picked.eligible);
          resolve({
            scanned: filePaths.length,
            deleted,
            kept: filePaths.length - deleted.length,
            keptProtected: picked.keptProtected,
            keptRecent: picked.keptRecent,
            skipped: false
          });
        });
      },
      fail: () => resolve({ scanned: 0, deleted: [], kept: 0, skipped: true, reason: 'readdir-failed' })
    });
  });
}

/**
 * 离场缴费码图片持久化：单独目录 parking-payqr，与现场照片分开，
 * 避免现场照片孤儿清理误删缴费码。返回持久路径，失败 reject。
 */
function persistPayQr(tempPath) {
  if (typeof tempPath !== 'string' || !tempPath) return Promise.reject(new Error('no path'));
  return ensureDir(payQrDir()).then(() => persistOne(tempPath, payQrDir()));
}

/** 清理未被任何常用停车场引用的缴费码文件（导入/清除数据后调用）。永不 reject。 */
function cleanupOrphanPayQrFiles(favorites, options) {
  const opts = options || {};
  // 安全闸同现场照片：非数组、或为空且未显式 allowEmpty 时跳过，
  // 避免读取失败拿到空列表时误删全部缴费码
  if (!Array.isArray(favorites)) return Promise.resolve({ deleted: [], skipped: true, reason: 'favorites-not-array' });
  if (favorites.length === 0 && !opts.allowEmpty) return Promise.resolve({ deleted: [], skipped: true, reason: 'empty-favorites' });
  if (!opts.force && cleanupBlockedByStore('favorites')) return Promise.resolve({ deleted: [], skipped: true, reason: 'favorites-partial-corrupt' });
  const fs = fileSystem();
  const dir = payQrDir();
  if (!fs || !dir || typeof fs.readdir !== 'function') return Promise.resolve({ deleted: [], skipped: true, reason: 'no-file-system' });
  const used = {};
  (Array.isArray(favorites) ? favorites : []).forEach((f) => {
    if (f && typeof f.payQrPhoto === 'string' && f.payQrPhoto) used[f.payQrPhoto] = true;
  });
  return new Promise((resolve) => {
    fs.readdir({
      dirPath: dir,
      success: (res) => {
        const names = res && Array.isArray(res.files) ? res.files : [];
        const orphans = names
          .filter((n) => typeof n === 'string' && n && n.indexOf('/') < 0)
          .map((n) => dir + '/' + n)
          .filter((p) => !used[p]);
        eligibleOrphans(fs, orphans, opts).then((picked) => {
          resolve({
            deleted: removePhotoFiles(picked.eligible),
            keptProtected: picked.keptProtected,
            keptRecent: picked.keptRecent,
            skipped: false
          });
        });
      },
      fail: () => resolve({ deleted: [], skipped: true, reason: 'readdir-failed' })
    });
  });
}

module.exports = {
  ORPHAN_MIN_AGE_MS,
  isRemovablePhotoPath,
  persistPhotos,
  persistPayQr,
  cleanupOrphanPayQrFiles,
  removePhotoFiles,
  removeUnreferencedPhotoFiles,
  cleanupOrphanPhotoFiles,
  // 纯逻辑转发，方便页面只引 photos 时也能算孤儿
  findOrphanPhotoPaths: store.findOrphanPhotoPaths,
  collectReferencedPhotoPaths: store.collectReferencedPhotoPaths
};
