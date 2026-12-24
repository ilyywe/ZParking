/**
 * 全局配置
 *
 * 当前版本：高级功能全部开放，免看视频即可直接使用。
 * 1. FIRST_RELEASE_ALL_FREE=true 时，SHOW_PREMIUM_FEATURES=true，
 *    store.isPremium() 直接返回 true，不展示看广告解锁入口。
 * 2. 以后开通流量主、填入真实激励视频广告位 ID 后，
 *    将 FIRST_RELEASE_ALL_FREE 改为 false，即可切回完整观看激励视频解锁。
 * 3. AD_TEST_MODE=true 仅供本地调试模拟解锁，正式发布必须保持 false。
 */
const AD_UNIT_ID = 'REPLACE_ME_REWARDED_VIDEO_AD_UNIT_ID';
const AD_TEST_MODE = false;
const FIRST_RELEASE_ALL_FREE = true;

function isAdConfigured() {
  return !!AD_UNIT_ID && AD_UNIT_ID.indexOf('REPLACE_ME') !== 0;
}

function shouldShowPremiumFeatures() {
  return FIRST_RELEASE_ALL_FREE || AD_TEST_MODE || isAdConfigured();
}

module.exports = {
  APP_NAME: 'ZParking',
  APP_VERSION: '1.0.5',

  // 激励视频广告位 ID（当前全开放版未接入；以后切回广告解锁时填真实 ID）
  AD_UNIT_ID,

  // 开发测试模式开关：true = 模拟看完广告解锁（仅本地调试）；正式发布必须为 false
  AD_TEST_MODE,

  // 当前全功能开放：高级功能免看视频直接使用
  FIRST_RELEASE_ALL_FREE,

  // 全开放时为 true；以后关闭全开放后，广告位或测试模式可用时才显示高级入口
  SHOW_PREMIUM_FEATURES: shouldShowPremiumFeatures(),
  isAdConfigured,
  shouldShowPremiumFeatures,

  // 以后切回激励视频后，看完一次的解锁有效期（天）
  UNLOCK_DAYS: 7,

  // 非高级状态下每个停车记录可保存的照片数（以后切回广告解锁时生效）
  FREE_PHOTO_LIMIT: 1,

  // 高级功能开放时每个停车记录可保存的照片数
  PREMIUM_PHOTO_LIMIT: 6
};
