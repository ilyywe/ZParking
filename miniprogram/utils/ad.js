/**
 * 激励视频广告解锁高级功能。
 *
 * - 完整观看（onClose 且 isEnded === true）才解锁，解锁有效期见 config.UNLOCK_DAYS。
 * - 开发测试模式（config.AD_TEST_MODE = true）：不展示真实广告，
 *   弹窗说明后模拟完整观看，仅用于本地调试。
 * - 当前全功能开放时直接返回已开放，不展示广告；以后关闭全开放开关后才走激励视频。
 * - 单飞：解锁进行中重复调用返回同一个 Promise，不叠弹窗/广告、不重复发解锁；
 * - 解锁落盘失败（存储封锁/超限）也必须 finish(false) 并提示，Promise 不悬挂。
 */
const config = require('../config/index');
const store = require('./store');
const { formatDate } = require('./time');

let rewardedVideoAd = null;
let pendingUnlock = null; // 单飞中的解锁 Promise

function isAdConfigured() {
  // 以 config 当前广告位 ID 为准（与 config.isAdConfigured 同口径）
  if (typeof config.AD_UNIT_ID === 'string') {
    return !!config.AD_UNIT_ID && config.AD_UNIT_ID.indexOf('REPLACE_ME') !== 0;
  }
  return config.isAdConfigured();
}

function grantUnlock() {
  const until = Date.now() + config.UNLOCK_DAYS * 24 * 60 * 60 * 1000;
  store.setUnlockUntil(until); // 落盘失败抛错，由调用方 finish(false)
  return until;
}

function showToastSafe(opts) {
  try { wx.showToast(opts); } catch (e) { /* 提示失败不影响解锁结果 */ }
}

function showUnlockedToast(until) {
  showToastSafe({
    title: '高级功能已解锁至' + formatDate(until),
    icon: 'none',
    duration: 2500
  });
}

/** 发放解锁：成功 toast+true；落盘失败提示+false，绝不抛错悬挂。 */
function grantAndReport() {
  try {
    showUnlockedToast(grantUnlock());
    return true;
  } catch (e) {
    showToastSafe({ title: '解锁保存失败，请重试', icon: 'none', duration: 2500 });
    return false;
  }
}

function unlockPremiumOnce() {
  // 开发测试模式：明确告知是模拟，不伪装成真实广告
  if (config.AD_TEST_MODE) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
      try {
        wx.showModal({
          title: '开发测试模式',
          content:
            '当前未接入真实广告位。点击「模拟看完」将模拟完整观看激励视频并解锁高级功能 ' +
            config.UNLOCK_DAYS +
            ' 天，仅用于本地调试，不产生广告收入。正式发布前必须在 config 中填入真实广告位 ID 并关闭测试模式。',
          confirmText: '模拟看完',
          cancelText: '取消',
          success: (res) => finish(res && res.confirm ? grantAndReport() : false),
          fail: () => finish(false)
        });
      } catch (e) { finish(false); }
    });
  }

  // 理论上 SHOW_PREMIUM_FEATURES 已拦截未配置状态；此处再静默兜底
  if (!isAdConfigured()) {
    return Promise.resolve(false);
  }

  if (typeof wx === 'undefined' || typeof wx.createRewardedVideoAd !== 'function') {
    showToastSafe({ title: '当前微信版本不支持激励视频广告', icon: 'none' });
    return Promise.resolve(false);
  }

  let ad;
  try {
    if (!rewardedVideoAd) {
      rewardedVideoAd = wx.createRewardedVideoAd({ adUnitId: config.AD_UNIT_ID });
    }
    ad = rewardedVideoAd;
  } catch (e) {
    showToastSafe({ title: '广告加载失败，请稍后再试', icon: 'none' });
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { if (typeof ad.offClose === 'function') ad.offClose(onClose); } catch (e) { /* 忽略 */ }
      try { if (typeof ad.offError === 'function') ad.offError(onError); } catch (e) { /* 忽略 */ }
      resolve(value);
    };
    const onClose = (res) => {
      if (res && res.isEnded) {
        finish(grantAndReport()); // 落盘失败也 finish(false)，不悬挂
      } else {
        showToastSafe({ title: '完整看完广告才能解锁哦', icon: 'none' });
        finish(false);
      }
    };
    const onError = () => {
      showToastSafe({ title: '广告加载失败，请稍后再试', icon: 'none' });
      finish(false);
    };
    try {
      ad.onClose(onClose);
      ad.onError(onError);
      const showResult = ad.show();
      if (showResult && typeof showResult.catch === 'function') {
        showResult.catch(() => {
          let loadResult;
          try { loadResult = ad.load(); } catch (e) { onError(); return; }
          if (loadResult && typeof loadResult.then === 'function') {
            loadResult.then(() => {
              const retry = ad.show();
              if (retry && typeof retry.catch === 'function') retry.catch(() => onError());
            }).catch(() => onError());
          }
        });
      }
    } catch (e) {
      onError();
    }
  });
}

/**
 * 发起解锁。返回 Promise<boolean>：true 表示已解锁（含原本就已解锁）。
 * 进行中重复调用单飞返回同一 Promise。
 */
function unlockPremium() {
  // 当前高级功能全部开放，免看视频
  if (config.FIRST_RELEASE_ALL_FREE) {
    return Promise.resolve(true);
  }
  // 以后切回广告解锁且广告位未配置时，防御性静默返回
  if (!config.SHOW_PREMIUM_FEATURES && !config.AD_TEST_MODE) {
    return Promise.resolve(false);
  }
  if (store.isPremium()) {
    return Promise.resolve(true);
  }
  if (pendingUnlock) return pendingUnlock;
  pendingUnlock = unlockPremiumOnce().then(
    (value) => { pendingUnlock = null; return value; },
    () => { pendingUnlock = null; return false; }
  );
  return pendingUnlock;
}

module.exports = {
  unlockPremium,
  isAdConfigured
};
