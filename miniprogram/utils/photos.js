/**
 * 现场照片持久化：把拍照/选图的临时文件复制到小程序本地持久目录
 * （wx.env.USER_DATA_PATH），关闭小程序后照片仍然存在。
 * 照片只存在用户手机本地，不上传任何服务器。
 */
const fs = wx.getFileSystemManager();
const PHOTO_DIR = wx.env.USER_DATA_PATH + '/parking-photos';

function ensureDir() {
  return new Promise((resolve) => {
    fs.mkdir({
      dirPath: PHOTO_DIR,
      recursive: true,
      success: () => resolve(),
      fail: () => resolve() // 目录已存在时也会 fail，忽略即可
    });
  });
}

function extOf(path) {
  const m = /\.([a-zA-Z0-9]+)(?:\?.*)?$/.exec(path || '');
  return m ? '.' + m[1].toLowerCase() : '.jpg';
}

function persistOne(tempPath) {
  const dest =
    PHOTO_DIR + '/' + Date.now().toString(36) + '_' +
    Math.random().toString(36).slice(2, 10) + extOf(tempPath);
  return new Promise((resolve, reject) => {
    fs.copyFile({
      srcPath: tempPath,
      destPath: dest,
      success: () => resolve(dest),
      fail: (err) => reject(err)
    });
  });
}

/** 批量持久化，返回成功保存的本地路径数组 */
function persistPhotos(tempPaths) {
  return ensureDir().then(() => {
    const tasks = (tempPaths || []).map((p) =>
      persistOne(p).catch(() => null)
    );
    return Promise.all(tasks).then((paths) => paths.filter(Boolean));
  });
}

/** 删除本地照片文件（忽略不存在等错误） */
function removePhotoFiles(paths) {
  (paths || []).forEach((p) => {
    if (p && p.indexOf(wx.env.USER_DATA_PATH) === 0) {
      fs.unlink({ filePath: p, fail: () => {} });
    }
  });
}

/** 只删除未被任何记录引用的照片文件，避免共享路径被误删。records 为删除后剩余记录。 */
function removeUnreferencedPhotoFiles(paths, records) {
  const used = {};
  (records || []).forEach((r) => (r.photos || []).forEach((p) => { used[p] = true; }));
  removePhotoFiles((paths || []).filter((p) => p && !used[p]));
}

module.exports = {
  persistPhotos,
  removePhotoFiles,
  removeUnreferencedPhotoFiles
};
