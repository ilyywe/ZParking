/**
 * 激励视频广告解锁高级功能。
 *
 * - 完整观看（onClose 且 isEnded === true）才解锁，解锁有效期见 config.UNLOCK_DAYS。
 * - 开发测试模式（config.AD_TEST_MODE = true）：不展示真实广告，
 *   弹窗说明后模拟完整观看，仅用于本地调试。
 * - 正式模式但广告位 ID 仍是占位符：明确提示未配置，不解锁、不伪造广告。
 */
const config = require('../config/index');
const store = require('./store');
const { formatDate } = require('./time');

let rewardedVideoAd = null;

function isAdConfigured() {
  return (
    !!config.AD_UNIT_ID &&
    config.AD_UNIT_ID.indexOf('REPLACE_ME') !== 0
  );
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

  // 正式模式但没填广告位：如实提示，不解锁
  if (!isAdConfigured()) {
    wx.showModal({
      title: '广告位未配置',
      content:
        '激励视频广告位 ID 尚未配置，高级功能暂时无法解锁。开发者需开通流量主、创建激励视频广告位，并把真实 adUnitId 填入 miniprogram/config/index.js。',
      showCancel: false,
      confirmText: '知道了'
    });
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
