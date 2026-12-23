/**
 * 本地数据存储：全部数据只保存在用户手机本地（wx.setStorageSync），
 * 不联网、不上传、不依赖任何后端。
 */
const RECORDS_KEY = 'parking_records_v1';
const UNLOCK_UNTIL_KEY = 'parking_unlock_until_v1';
const FEE_SETTINGS_KEY = 'parking_fee_settings_v1';

function uid() {
  return 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

function loadRecords() {
  try {
    const list = wx.getStorageSync(RECORDS_KEY);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function saveRecords(list) {
  wx.setStorageSync(RECORDS_KEY, list);
}

function getActiveRecords() {
  return loadRecords()
    .filter((r) => r.status === 'active')
    .sort((a, b) => b.createdAt - a.createdAt);
}

function getHistoryRecords() {
  return loadRecords()
    .filter((r) => r.status === 'ended')
    .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0));
}

function upsertRecord(record) {
  const list = loadRecords();
  const idx = list.findIndex((r) => r.id === record.id);
  if (idx >= 0) {
    list[idx] = record;
  } else {
    list.unshift(record);
  }
  saveRecords(list);
  return record;
}

function deleteRecord(id) {
  saveRecords(loadRecords().filter((r) => r.id !== id));
}

function getUnlockUntil() {
  try {
    return Number(wx.getStorageSync(UNLOCK_UNTIL_KEY)) || 0;
  } catch (e) {
    return 0;
  }
}

function setUnlockUntil(ts) {
  wx.setStorageSync(UNLOCK_UNTIL_KEY, ts);
}

const config = require('../config/index');

function isPremium() {
  // 广告位未配置时隐藏高级功能，即使本地留有旧解锁状态也不启用
  if (!config.SHOW_PREMIUM_FEATURES) return false;
  if (config.FIRST_RELEASE_ALL_FREE) return true;
  return getUnlockUntil() > Date.now();
}

const DEFAULT_FEE_SETTINGS = {
  freeMinutes: 30, // 免费时长（分钟）
  hourlyFee: 5, // 每小时费用（元）
  capFee: 50 // 封顶价（元），0 表示不封顶
};

function getFeeSettings() {
  try {
    const saved = wx.getStorageSync(FEE_SETTINGS_KEY);
    if (saved && typeof saved === 'object') {
      return Object.assign({}, DEFAULT_FEE_SETTINGS, saved);
    }
  } catch (e) {
    // ignore
  }
  return Object.assign({}, DEFAULT_FEE_SETTINGS);
}

function saveFeeSettings(settings) {
  wx.setStorageSync(FEE_SETTINGS_KEY, settings);
}

function clearAllData() {
  const records = loadRecords();
  wx.removeStorageSync(RECORDS_KEY);
  wx.removeStorageSync(UNLOCK_UNTIL_KEY);
  wx.removeStorageSync(FEE_SETTINGS_KEY);
  return records;
}

module.exports = {
  uid,
  loadRecords,
  saveRecords,
  getActiveRecords,
  getHistoryRecords,
  upsertRecord,
  deleteRecord,
  getUnlockUntil,
  setUnlockUntil,
  isPremium,
  getFeeSettings,
  saveFeeSettings,
  clearAllData,
  DEFAULT_FEE_SETTINGS
};
