/**
 * 全局配置
 *
 * 广告说明（重要）：
 * 1. AD_UNIT_ID 是激励视频广告位 ID 的占位符，目前没有真实广告位。
 * 2. AD_TEST_MODE = true 是「开发测试模式」：点击解锁只会弹出测试说明，
 *    并模拟完整观看广告，用于本地调试高级功能，不会展示真实广告，
 *    也不会产生广告收入。
 * 3. 首发顺序（重要）：新小程序通常要先发布、积累访客后才能开通流量主，
 *    所以首发版先全功能免费开放（FIRST_RELEASE_ALL_FREE = true），
 *    不展示模拟广告、也没有点不开的解锁入口，方便过审和攒访客。
 * 4. 开通流量主后发更新版：创建激励视频广告位 -> 把真实 adUnitId 填到
 *    AD_UNIT_ID -> FIRST_RELEASE_ALL_FREE 改为 false -> AD_TEST_MODE
 *    保持 false。之后高级功能改为完整观看激励视频解锁。
 */
module.exports = {
  APP_NAME: 'MyParking',

  // 激励视频广告位 ID（占位，正式发布前替换为流量主后台创建的真实 ID）
  AD_UNIT_ID: 'REPLACE_ME_REWARDED_VIDEO_AD_UNIT_ID',

  // 开发测试模式开关：true = 模拟看完广告解锁（仅本地调试）；正式发布必须改为 false
  AD_TEST_MODE: false,

  // 首发版全功能免费开放（攒访客开通流量主后再改为 false）
  FIRST_RELEASE_ALL_FREE: true,

  // 看完一次激励视频后，高级功能解锁有效期（天）
  UNLOCK_DAYS: 7,

  // 免费版每个停车记录可保存的照片数
  FREE_PHOTO_LIMIT: 1,

  // 高级版每个停车记录可保存的照片数
  PREMIUM_PHOTO_LIMIT: 6
};
