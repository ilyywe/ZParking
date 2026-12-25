'use strict';

/**
 * 小程序版本更新提示（微信 UpdateManager）。
 *
 * 微信机制：新版在用户下次冷启动时才异步检查并下载，本次打开仍是旧版；
 * 下载完成后触发 onUpdateReady，此时提示用户重启并用 applyUpdate 应用新版，
 * 用户才能尽快切到新版；点「稍后」则下次冷启动自动生效，不反复打扰。
 *
 * 不打扰原则：
 * - onCheckForUpdate（查到/没查到新版）一律静默，不弹窗不提示；
 * - onUpdateFailed（下载失败）一律静默，下次冷启动微信会自动重试；
 * - 只有新版已下载好（onUpdateReady）才弹一次确认框，且同一进程只弹一次；
 * - 旧基础库没有 getUpdateManager、或任何一步抛错，都静默跳过，绝不影响启动。
 */

let registered = false; // 同一进程只注册一次，避免重复监听/重复弹窗
let promptShown = false; // 新版就绪提示同一进程只弹一次

function setupUpdateManager(wxApi) {
  const api = wxApi || (typeof wx !== 'undefined' ? wx : null);
  if (!api || typeof api.getUpdateManager !== 'function') return false;
  if (registered) return false;

  let manager;
  try {
    manager = api.getUpdateManager();
  } catch (e) {
    return false;
  }
  if (!manager
    || typeof manager.onCheckForUpdate !== 'function'
    || typeof manager.onUpdateReady !== 'function'
    || typeof manager.onUpdateFailed !== 'function'
    || typeof manager.applyUpdate !== 'function') {
    return false;
  }

  try {
    // 检查结果（有/无新版）静默：无新版是常态，有新版等下载好再提示。
    manager.onCheckForUpdate(function () {});

    // 下载失败静默：不打扰用户，下次冷启动微信会自动重新检查下载。
    manager.onUpdateFailed(function () {});

    manager.onUpdateReady(function () {
      if (promptShown) return;
      promptShown = true;
      try {
        api.showModal({
          title: '发现新版本',
          content: '新版本已准备好，重启后即可使用。',
          confirmText: '立即重启',
          cancelText: '稍后',
          success(res) {
            // 点「稍后」不做任何事：新版会在下次冷启动时自动生效。
            if (res && res.confirm) {
              try { manager.applyUpdate(); } catch (e) { /* 应用失败下次冷启动自动生效 */ }
            }
          },
          fail() { /* 弹窗失败静默，下次冷启动自动生效 */ }
        });
      } catch (e) { /* 静默，不影响使用 */ }
    });
  } catch (e) {
    return false;
  }

  registered = true;
  return true;
}

// 仅供测试重置模块状态，业务代码不要调用。
function _resetForTest() {
  registered = false;
  promptShown = false;
}

module.exports = { setupUpdateManager, _resetForTest };
