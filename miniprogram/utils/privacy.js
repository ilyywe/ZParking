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

module.exports = { ensurePrivacyAuthorize };
