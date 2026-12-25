const store = require('./utils/store');
const photosUtil = require('./utils/photos');
const updateUtil = require('./utils/update');

App({
  onLaunch() {
    // 纯前端工具：无登录、无后端、无云开发，数据仅存本地。
    // 启动清理孤儿照片/缴费码（上次未保存就被杀掉留下的文件）：
    // 安全闸——记录/常用停车场读取失败、损坏或部分条目无法解析
    // （dropped>0，无法解析条目的照片会被误判孤儿）时绝不清理，
    // 避免拿残缺列表误删图片；读取确认完整后才允许空列表清理。
    // 清理本身还有 24 小时年龄宽限，保护待保存文件（见 utils/photos）。
    try {
      const recordsResult = store.loadRecordsResult();
      const favoritesResult = store.loadFavoritesResult();
      if (recordsResult.ok && !recordsResult.dropped && !recordsResult.blocked) {
        photosUtil.cleanupOrphanPhotoFiles(recordsResult.records, { allowEmpty: true });
      }
      if (favoritesResult.ok && !favoritesResult.dropped && !favoritesResult.blocked) {
        photosUtil.cleanupOrphanPayQrFiles(favoritesResult.favorites, { allowEmpty: true });
      }
    } catch (e) { /* 清理失败不影响启动 */ }
    // 版本更新：新版下载好后提示重启应用（检查/失败静默，不打扰）。
    try { updateUtil.setupUpdateManager(); } catch (e) { /* 更新提示失败不影响启动 */ }
  },
  globalData: {}
});
