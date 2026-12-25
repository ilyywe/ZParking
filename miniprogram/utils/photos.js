/**
 * 现场照片持久化：把拍照/选图的临时文件复制到小程序本地持久目录
 * （wx.env.USER_DATA_PATH），关闭小程序后照片仍然存在。
 * 照片只存在用户手机本地，不上传任何服务器。
 *
 * 孤儿照片清理：cleanupOrphanPhotoFiles(records) 扫描照片目录，
 * 只删未被任何记录引用的文件。records 不是数组、或为空且未显式
 * allowEmpty 时直接跳过不删——避免读取失败拿到空列表时误删全部照片。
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

/** 只删 USER_DATA_PATH 内的文件路径（去重），忽略不存在等错误。返回实际发起删除的路径。 */
function removePhotoFiles(paths) {
  const fs = fileSystem();
  const base = userDataPath();
  const seen = {};
  const targets = (Array.isArray(paths) ? paths : []).filter((p) => {
    if (typeof p !== 'string' || !p || !base || p.indexOf(base + '/') !== 0 || seen[p]) {
      return false;
    }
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
        const deleted = removePhotoFiles(orphans);
        resolve({
          scanned: filePaths.length,
          deleted,
          kept: filePaths.length - deleted.length,
          skipped: false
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
        resolve({ deleted: removePhotoFiles(orphans), skipped: false });
      },
      fail: () => resolve({ deleted: [], skipped: true, reason: 'readdir-failed' })
    });
  });
}

module.exports = {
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
