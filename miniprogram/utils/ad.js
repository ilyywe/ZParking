/**
 * 激励视频广告解锁高级功能。
 *
 * - 完整观看（onClose 且 isEnded === true）才解锁，解锁有效期见 config.UNLOCK_DAYS。
 * - 开发测试模式（config.AD_TEST_MODE = true）：不展示真实广告，
 *   弹窗说明后模拟完整观看，仅用于本地调试。
 * - 当前全功能开放时直接返回已开放，不展示广告；以后关闭全开放开关后才走激励视频。
 */
const config = require('../config/index');
const store = require('./store');
const { formatDate } = require('./time');

let rewardedVideoAd = null;

function isAdConfigured() {
  return config.isAdConfigured();
}

function grantUnlock() {
  const until = Date.now() + config.UNLOCK_DAYS * 24 * 60 * 60 * 1000;
  store.setUnlockUntil(until);
  return until;
}

function showUnlockedToast(until) {
  wx.showToast({
    title: '高级功能已解锁至' + formatDate(until),
    icon: 'none',
    duration: 2500
  });
}

/**
 * 发起解锁。返回 Promise<boolean>：true 表示已解锁（含原本就已解锁）。
 */
function unlockPremium() {
  // 当前高级功能全部开放，免看视频
  if (config.FIRST_RELEASE_ALL_FREE) {
    return Promise.resolve(true);
  }
  // 以后切回广告解锁且广告位未配置时，防御性静默返回
  if (!config.SHOW_PREMIUM_FEATURES) {
    return Promise.resolve(false);
  }
  if (store.isPremium()) {
    return Promise.resolve(true);
  }

  // 开发测试模式：明确告知是模拟，不伪装成真实广告
  if (config.AD_TEST_MODE) {
    return new Promise((resolve) => {
      wx.showModal({
        title: '开发测试模式',
        content:
          '当前未接入真实广告位。点击「模拟看完」将模拟完整观看激励视频并解锁高级功能 ' +
          config.UNLOCK_DAYS +
          ' 天，仅用于本地调试，不产生广告收入。正式发布前必须在 config 中填入真实广告位 ID 并关闭测试模式。',
        confirmText: '模拟看完',
        cancelText: '取消',
        success: (res) => {
          if (res.confirm) {
            showUnlockedToast(grantUnlock());
            resolve(true);
          } else {
            resolve(false);
          }
        },
        fail: () => resolve(false)
      });
    });
  }

  // 理论上 SHOW_PREMIUM_FEATURES 已拦截未配置状态；此处再静默兜底
  if (!isAdConfigured()) {
    return Promise.resolve(false);
  }

  if (typeof wx.createRewardedVideoAd !== 'function') {
    wx.showToast({ title: '当前微信版本不支持激励视频广告', icon: 'none' });
    return Promise.resolve(false);
  }

  if (!rewardedVideoAd) {
    rewardedVideoAd = wx.createRewardedVideoAd({ adUnitId: config.AD_UNIT_ID });
  }
  const ad = rewardedVideoAd;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (typeof ad.offClose === 'function') ad.offClose(onClose);
      if (typeof ad.offError === 'function') ad.offError(onError);
      resolve(value);
    };
    const onClose = (res) => {
      if (res && res.isEnded) {
        showUnlockedToast(grantUnlock());
        finish(true);
      } else {
        wx.showToast({ title: '完整看完广告才能解锁哦', icon: 'none' });
        finish(false);
      }
    };
    const onError = () => {
      wx.showToast({ title: '广告加载失败，请稍后再试', icon: 'none' });
      finish(false);
    };
    ad.onClose(onClose);
    ad.onError(onError);
    ad.show().catch(() => {
      ad.load()
        .then(() => ad.show())
        .catch(() => onError());
    });
  });
}

module.exports = {
  unlockPremium,
  isAdConfigured
};
