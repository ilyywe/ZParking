/**
 * 隐私授权：调用定位、选点、拍照/选图等隐私接口前，
 * 先走微信隐私授权（官方弹窗）。用户拒绝时抛出错误，由页面提示。
 */
function ensurePrivacyAuthorize() {
  return new Promise((resolve, reject) => {
    if (typeof wx.requirePrivacyAuthorize !== 'function') {
      resolve();
      return;
    }
    wx.requirePrivacyAuthorize({
      success: () => resolve(),
      fail: (err) => reject(err)
    });
  });
}

/** 错误分类：privacy=隐私指引未声明/未生效，auth=用户拒绝权限，cancel=用户取消，other=其他 */
function classifyError(err) {
  const msg = String((err && err.errMsg) || err || '').toLowerCase();
  if (msg.indexOf('cancel') >= 0) return 'cancel';
  if (msg.indexOf('privacy') >= 0 || msg.indexOf('not declared') >= 0 || msg.indexOf('scope is not') >= 0) return 'privacy';
  if (msg.indexOf('auth') >= 0 || msg.indexOf('authorize') >= 0 || msg.indexOf('permission') >= 0 || msg.indexOf('denied') >= 0) return 'auth';
  return 'other';
}

module.exports = { ensurePrivacyAuthorize, classifyError };
