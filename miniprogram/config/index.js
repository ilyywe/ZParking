/**
 * 全局配置
 *
 * 广告说明（重要）：
 * 1. AD_UNIT_ID 是激励视频广告位 ID 的占位符，目前没有真实广告位。
 * 2. AD_TEST_MODE = true 是「开发测试模式」：点击解锁只会弹出测试说明，
 *    并模拟完整观看广告，用于本地调试高级功能，不会展示真实广告，
 *    也不会产生广告收入。
 * 3. 当前版本已取消首版全功能免费：基础功能免费，高级功能需完整观看
 *    激励视频解锁。正式发布前必须开通流量主、创建激励视频广告位，
 *    并把真实 adUnitId 填到 AD_UNIT_ID；AD_TEST_MODE 保持 false。
 */
module.exports = {
  APP_NAME: 'MyParking',

  // 激励视频广告位 ID（占位，正式发布前替换为流量主后台创建的真实 ID）
  AD_UNIT_ID: 'REPLACE_ME_REWARDED_VIDEO_AD_UNIT_ID',

  // 开发测试模式开关：true = 模拟看完广告解锁（仅本地调试）；正式发布必须改为 false
  AD_TEST_MODE: false,

  // 已取消首版全功能免费：高级功能改为激励视频解锁
  FIRST_RELEASE_ALL_FREE: false,

  // 看完一次激励视频后，高级功能解锁有效期（天）
  UNLOCK_DAYS: 7,

  // 免费版每个停车记录可保存的照片数
  FREE_PHOTO_LIMIT: 1,

  // 高级版每个停车记录可保存的照片数
  PREMIUM_PHOTO_LIMIT: 6
};
