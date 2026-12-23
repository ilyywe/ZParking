/**
 * 全局配置
 *
 * 广告与高级功能显示规则：
 * 1. AD_UNIT_ID 仍是占位符且 AD_TEST_MODE=false 时，SHOW_PREMIUM_FEATURES=false，
 *    界面完全隐藏高级功能入口，只呈现可正常使用的基础版，适合送审。
 * 2. 填入真实激励视频广告位 ID 后，SHOW_PREMIUM_FEATURES 自动变为 true，
 *    高级功能入口恢复，仍需完整观看激励视频解锁，不恢复全功能免费。
 * 3. AD_TEST_MODE=true 仅供本地调试模拟解锁，正式发布必须保持 false。
 */
const AD_UNIT_ID = 'REPLACE_ME_REWARDED_VIDEO_AD_UNIT_ID';
const AD_TEST_MODE = false;

function isAdConfigured() {
  return !!AD_UNIT_ID && AD_UNIT_ID.indexOf('REPLACE_ME') !== 0;
}

function shouldShowPremiumFeatures() {
  return AD_TEST_MODE || isAdConfigured();
}

module.exports = {
  APP_NAME: 'MyParking',

  // 激励视频广告位 ID（占位；填入真实 ID 后高级入口自动显示）
  AD_UNIT_ID,

  // 开发测试模式开关：true = 模拟看完广告解锁（仅本地调试）；正式发布必须为 false
  AD_TEST_MODE,

  // 广告位未配置且非测试模式时为 false：隐藏全部高级功能入口
  SHOW_PREMIUM_FEATURES: shouldShowPremiumFeatures(),
  isAdConfigured,
  shouldShowPremiumFeatures,

  // 已取消首版全功能免费
  FIRST_RELEASE_ALL_FREE: false,

  // 看完一次激励视频后，高级功能解锁有效期（天）
  UNLOCK_DAYS: 7,

  // 基础版每个停车记录可保存的照片数
  FREE_PHOTO_LIMIT: 1,

  // 高级版每个停车记录可保存的照片数
  PREMIUM_PHOTO_LIMIT: 6
};
