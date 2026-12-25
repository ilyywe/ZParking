const store = require('../../utils/store');
const { buildStats, buildAtlas, buildHeatmap, recordFee, monthKey } = require('../../utils/stats');
const { formatDate, formatDuration, formatMoney } = require('../../utils/time');
const { buildProvinceAtlas } = require('../../utils/chinaMap');
const { renderChinaCanvas, drawChinaMap } = require('../../utils/chinaMapDraw');
const eggs = require('../../utils/eggs');

const ATLAS_PAGE_SIZE = 4;

function shortDate(ts, withYear) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const md = (d.getMonth() + 1) + '月' + d.getDate() + '日';
  return withYear ? d.getFullYear() + '年' + md : md;
}

function atlasDateRange(firstAt, lastAt) {
  if (!firstAt && !lastAt) return '';
  if (!firstAt || !lastAt || firstAt === lastAt) return shortDate(firstAt || lastAt, true);
  const first = new Date(firstAt);
  const last = new Date(lastAt);
  if (isNaN(first.getTime()) || isNaN(last.getTime())) return '';
  const sameDay = first.getFullYear() === last.getFullYear()
    && first.getMonth() === last.getMonth() && first.getDate() === last.getDate();
  if (sameDay) return shortDate(firstAt, true);
  const sameYear = first.getFullYear() === last.getFullYear();
  return shortDate(firstAt, true) + ' – ' + shortDate(lastAt, !sameYear);
}

/**
 * 费用口径与历史页统一（utils/stats.recordFee）：
 * 免费停车按 ¥0 计入已估；收费有费用快照用快照，进行中只按锁定费率快照估算、无快照不估算；
 * 未填每小时费用或未选择收费类型的记为未估算，不计入费用合计，并明确标注次数。
 */
Page({
  data: {
    months: [],
    topPlaces: [],
    hasData: false,
    totalCount: 0,
    estimatedCount: 0,
    unestimatedCount: 0,
    totalFeeText: '',
    totalDurationText: '',
    chargingCount: 0,
    chargingDurationText: '',
    chargingFeeText: '',
    idleFeeText: '',
    byVehicle: [],
    atlasPlaces: [],
    atlasPage: 1,
    atlasTotalPages: 1,
    atlasLitCount: 0,
    atlasTotalCount: 0,
    provinceLitNames: [],
    provinceLitCount: 0,
    provinceTotalCount: 34,
    provinceLitNamesText: '',
    provinceProgress: 0,
    atlasProgress: 0,
    atlasGold: false,
    streakBadge: false,
    parkingMaster: false,
    heatmap: null,
    posterBusy: false,
    posterTotalCount: 0,
    storageWarning: ''
  },
  onShareTimeline() {
    // 菜单转发朋友圈只发通用入口，不带记录/坐标等页面参数
    return { title: 'ZParking：停好车记一下，找车不迷路', query: '' };
  },

  onHide() {
    // 离开页面作废在途海报生成，旧回调不弹分享菜单/不写 busy
    this._posterGen = (this._posterGen || 0) + 1;
    if (this.data.posterBusy) this.setData({ posterBusy: false });
  },
  onUnload() {
    this._posterGen = (this._posterGen || 0) + 1;
  },
  onShow() {
    // 回到本页时作废上一代海报并重置 busy，避免上次生成被打断后按钮永久转圈
    this._posterGen = (this._posterGen || 0) + 1;
    if (this.data.posterBusy) this.setData({ posterBusy: false });
    const history = store.getHistoryRecords();
    const allRecords = history.concat(store.getActiveRecords());
    const atlas = buildAtlas(allRecords, store.getFavorites());
    const provinceAtlas = buildProvinceAtlas(allRecords);
    const stats = buildStats(history);
    const heatmap = buildHeatmap(allRecords);

    // buildStats 只给合计，这里按同一 recordFee 口径补已估/未估次数
    const monthCounts = {};
    const placeCounts = {};
    let estimatedCount = 0;
    let countedCount = 0;
    history.forEach((r) => {
      const ts = r.endedAt || r.createdAt;
      // 与 buildStats 同口径：时间无效的记录不计入任何统计，避免总数与按月合计对不上
      if (!monthKey(ts)) return;
      countedCount += 1;
      const estimated = recordFee(r) !== null;
      if (estimated) estimatedCount += 1;
      const mk = monthKey(ts);
      if (!monthCounts[mk]) monthCounts[mk] = { estimated: 0, unestimated: 0 };
      monthCounts[mk][estimated ? 'estimated' : 'unestimated'] += 1;
      const name = String(r.parkingName || r.locationName || '').trim() || '未命名停车场';
      if (!placeCounts[name]) placeCounts[name] = { estimated: 0, unestimated: 0 };
      placeCounts[name][estimated ? 'estimated' : 'unestimated'] += 1;
    });

    const totalMinutes = stats.months.reduce((sum, m) => sum + (m.minutes || 0), 0);
    const totalFee = Math.round(stats.months.reduce((sum, m) => sum + (m.fee || 0), 0) * 100) / 100;

    const chargingCount = stats.months.reduce((sum, m) => sum + (m.chargingCount || 0), 0);
    const chargingMinutesTotal = stats.months.reduce((sum, m) => sum + (m.chargingMinutes || 0), 0);
    const chargingFeeTotal = Math.round(stats.months.reduce((sum, m) => sum + (m.chargingFee || 0), 0) * 100) / 100;
    const idleFeeTotal = Math.round(stats.months.reduce((sum, m) => sum + (m.idleFee || 0), 0) * 100) / 100;
    // 图鉴分页：保留 buildAtlas 的点亮在前、待点亮在后排序，只切当前页展示；
    // 刷新时保留当前页，数量变少时自动收回最后一页，不跳回第一页打扰查看。
    this._atlasAllPlaces = atlas.places.map((p) => Object.assign({}, p, {
      durationText: p.minutes < 1 ? '不足1分钟' : formatDuration(p.minutes * 60000),
      firstText: p.firstAt ? formatDate(p.firstAt) : '',
      lastText: p.lastAt ? formatDate(p.lastAt) : '',
      // 紧凑卡片日期行：首次与最近同日只显示一次，跨年两端都带年份，信息不丢
      dateRangeText: atlasDateRange(p.firstAt, p.lastAt)
    }));
    const atlasTotalPages = Math.max(1, Math.ceil(this._atlasAllPlaces.length / ATLAS_PAGE_SIZE));
    const atlasPage = Math.min(Math.max(1, this.data.atlasPage || 1), atlasTotalPages);
    this.setData({
      storageWarning: store.getDataHealth().warning,
      // 海报口径含正在停车（与图鉴/省份一致），总览次数仍只算已结束
      posterTotalCount: allRecords.length,
      provinceLitNames: provinceAtlas.litNames,
      provinceLitCount: provinceAtlas.litCount,
      provinceTotalCount: provinceAtlas.totalCount,
      provinceLitNamesText: provinceAtlas.litNames.join('、'),
      provinceProgress: provinceAtlas.totalCount ? Math.round(provinceAtlas.litCount / provinceAtlas.totalCount * 100) : 0,
      atlasProgress: atlas.totalCount ? Math.round(atlas.litCount / atlas.totalCount * 100) : 0,
      atlasGold: eggs.atlasGold(atlas.litCount),
      streakBadge: eggs.streakInfo(allRecords).badge,
      parkingMaster: eggs.parkingMasterBadge(allRecords),
      atlasLitCount: atlas.litCount,
      atlasTotalCount: atlas.totalCount,
      atlasPage,
      atlasTotalPages,
      atlasPlaces: this._atlasAllPlaces.slice((atlasPage - 1) * ATLAS_PAGE_SIZE, atlasPage * ATLAS_PAGE_SIZE),
      chargingCount,
      chargingDurationText: chargingMinutesTotal < 1 ? '不足1分钟' : formatDuration(chargingMinutesTotal * 60000),
      chargingFeeText: chargingFeeTotal > 0 ? formatMoney(chargingFeeTotal) : '',
      idleFeeText: idleFeeTotal > 0 ? formatMoney(idleFeeTotal) : '',
      byVehicle: (stats.byVehicle || []).map((v) => Object.assign({}, v, {
        durationText: v.minutes < 1 ? '不足1分钟' : formatDuration(v.minutes * 60000),
        chargingDurationText: v.chargingMinutes < 1 ? '不足1分钟' : formatDuration(v.chargingMinutes * 60000),
        chargingFeeText: v.chargingFee > 0 ? formatMoney(v.chargingFee) : '',
        idleFeeText: v.idleFee > 0 ? formatMoney(v.idleFee) : ''
      })),
      heatmap: heatmap.total ? heatmap : null,
      hasData: stats.months.length > 0,
      totalCount: countedCount,
      estimatedCount,
      unestimatedCount: countedCount - estimatedCount,
      totalFeeText: estimatedCount ? formatMoney(totalFee) : '',
      totalDurationText: totalMinutes < 1 ? '不足1分钟' : formatDuration(totalMinutes * 60000),
      months: stats.months.map((m) => {
        const c = monthCounts[m.key] || { estimated: 0, unestimated: 0 };
        return Object.assign({}, m, {
          durationText: m.minutes < 1 ? '不足1分钟' : formatDuration(m.minutes * 60000),
          estimatedCount: c.estimated,
          unestimatedCount: c.unestimated,
          feeText: c.estimated ? formatMoney(m.fee) : '',
          chargingText: m.chargingCount ? m.chargingCount + ' 次 · ' + (m.chargingMinutes < 1 ? '不足1分钟' : formatDuration(m.chargingMinutes * 60000)) + (m.chargingFee > 0 ? ' · 充电费 ' + formatMoney(m.chargingFee) : '') + (m.idleFee > 0 ? ' · 占位费约 ' + formatMoney(m.idleFee) : '') : '',
          feeNote: c.unestimated
            ? '已估 ' + c.estimated + ' 次，未估算 ' + c.unestimated + ' 次未计入'
            : '已估 ' + c.estimated + ' 次'
        });
      }),
      topPlaces: stats.topPlaces.map((p) => {
        const c = placeCounts[p.name] || { estimated: 0, unestimated: 0 };
        return Object.assign({}, p, {
          estimatedCount: c.estimated,
          unestimatedCount: c.unestimated,
          feeText: c.estimated ? formatMoney(p.fee) : '',
          feeNote: c.unestimated ? '未估算 ' + c.unestimated + ' 次' : ''
        });
      })
    }, () => { renderChinaCanvas(this, '#provinceCanvas', provinceAtlas.litNames, true, { force: true }); });
  },
  applyAtlasPage(page) {
    const all = this._atlasAllPlaces || [];
    const totalPages = Math.max(1, Math.ceil(all.length / ATLAS_PAGE_SIZE));
    const nextPage = Math.min(Math.max(1, page || 1), totalPages);
    if (nextPage === this.data.atlasPage && totalPages === this.data.atlasTotalPages) return;
    this.setData({
      atlasPage: nextPage,
      atlasTotalPages: totalPages,
      atlasPlaces: all.slice((nextPage - 1) * ATLAS_PAGE_SIZE, nextPage * ATLAS_PAGE_SIZE)
    });
  },
  prevAtlasPage() {
    if (this.data.atlasPage <= 1) return;
    this.applyAtlasPage(this.data.atlasPage - 1);
  },
  nextAtlasPage() {
    if (this.data.atlasPage >= this.data.atlasTotalPages) return;
    this.applyAtlasPage(this.data.atlasPage + 1);
  },
  goParking() {
    wx.switchTab({ url: '/pages/index/index' });
  },
  /**
   * 一键分享图鉴：Canvas 生成省份地图海报（只含点亮省份与数量，
   * 不含精确位置/车牌），临时图片路径传给系统分享图片菜单，
   * 发好友/朋友圈/收藏/下载都在微信自带菜单里；
   * needShowEntrance 显式 true 带小程序入口（基础库 3.8.2 起默认 true，
   * 更早版本默认 false，显式写明各版本一致；入口仅部分类目可用，
   * 不支持时微信自动不带入口），entrancePath 指定回首页，
   * 新用户点入口直接到记录停车页而不是空的统计页。
   * 不调用保存到相册接口，无需新增相册写入隐私声明。
   * 老微信不支持分享图片菜单时降级为全屏预览（长按可转发）。
   */
  shareAtlasPoster() {
    if (this.data.posterBusy) return;
    const gen = (this._posterGen = (this._posterGen || 0) + 1);
    const current = () => gen === this._posterGen;
    // 快照本代数据，生成期间页面刷新不串数据
    const snapshot = {
      atlasLitCount: this.data.atlasLitCount,
      provinceLitCount: this.data.provinceLitCount,
      provinceTotalCount: this.data.provinceTotalCount,
      posterTotalCount: this.data.posterTotalCount,
      provinceLitNames: (this.data.provinceLitNames || []).slice()
    };
    this.setData({ posterBusy: true });
    const done = () => { if (current() && this.data.posterBusy) this.setData({ posterBusy: false }); };
    try {
    const query = wx.createSelectorQuery();
    if (query.in) query.in(this);
    query.select('#posterCanvas').fields({ node: true }).exec((res) => {
      if (!current()) return;
      try {
      if (!res || !res[0] || !res[0].node) {
        done();
        wx.showToast({ title: '分享图生成失败，请重试', icon: 'none' });
        return;
      }
      const W = 900; const H = 1200;
      const canvas = res[0].node;
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext('2d');
      const d = snapshot;
      // 背景
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#eef1fe'); bg.addColorStop(0.55, '#f6f7fb'); bg.addColorStop(1, '#f1ebff');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(123,97,255,0.10)';
      ctx.beginPath(); ctx.arc(W * 0.92, H * 0.05, 190, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(79,140,255,0.10)';
      ctx.beginPath(); ctx.arc(W * 0.04, H * 0.98, 210, 0, Math.PI * 2); ctx.fill();
      // 标题
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#1d2440';
      ctx.font = 'bold 58px sans-serif';
      ctx.fillText('我的停车图鉴', 56, 104);
      ctx.fillStyle = '#7c8595';
      ctx.font = '30px sans-serif';
      ctx.fillText('去过的停车场和省份，逐个点亮', 56, 152);
      // 指标
      const metric = (x, num, label) => {
        ctx.fillStyle = '#4f6df5';
        ctx.font = 'bold 64px sans-serif';
        ctx.fillText(String(num), x, 246);
        ctx.fillStyle = '#7c8595';
        ctx.font = '27px sans-serif';
        ctx.fillText(label, x, 288);
      };
      metric(56, d.atlasLitCount, '已点亮停车场');
      metric(360, d.provinceLitCount + ' / ' + d.provinceTotalCount, '已点亮省份');
      metric(680, d.posterTotalCount, '含正在停车次数');
      // 地图
      ctx.save();
      ctx.translate(40, 326);
      drawChinaMap(ctx, W - 80, 620, d.provinceLitNames, { labels: true, progress: 1 });
      ctx.restore();
      // 已点亮省份名单：字号随名单长度缩小并完整换行，不截断、不留孤省略号
      ctx.fillStyle = '#3c4f9e';
      const names = d.provinceLitNames.length
        ? '已点亮：' + d.provinceLitNames.join('、')
        : '还没有点亮省份，带定位记录一次停车试试';
      const wrapNames = (fontSize) => {
        ctx.font = '600 ' + fontSize + 'px sans-serif';
        const out = []; let cur = '';
        for (const ch of names) {
          if (cur && ctx.measureText(cur + ch).width > W - 112) { out.push(cur); cur = ch; }
          else cur += ch;
        }
        if (cur) out.push(cur);
        return out;
      };
      let nameFont = 30; let nameLines = wrapNames(nameFont);
      while (nameLines.length > 3 && nameFont > 20) { nameFont -= 2; nameLines = wrapNames(nameFont); }
      ctx.font = '600 ' + nameFont + 'px sans-serif';
      const nameLineH = Math.round(nameFont * 1.45);
      nameLines.slice(0, 4).forEach((line, i) => {
        let text = line;
        if (i === 3 && nameLines.length > 4) {
          // 极端情况才省略，且省略号跟在末行文字后，绝不单独一行
          while (text.length > 4 && ctx.measureText(text + '…').width > W - 112) text = text.slice(0, -1);
          text += '…';
        }
        ctx.fillText(text, 56, 1006 + nameLineH * i);
      });
      // 页脚
      ctx.fillStyle = '#1d2440';
      ctx.font = 'bold 32px sans-serif';
      ctx.fillText('ZParking · 停好车记一下，找车不迷路', 56, 1146);
      ctx.fillStyle = '#a7aebc';
      ctx.font = '24px sans-serif';
      ctx.fillText('省份轮廓为示意图，非测绘地图', 56, 1184);
      wx.canvasToTempFilePath({
        canvas, fileType: 'jpg', quality: 0.92,
        success: (out) => {
          if (!current()) return;
          done();
          const path = out.tempFilePath;
          if (typeof wx.showShareImageMenu === 'function') {
            const previewFallback = () => wx.previewImage({ current: path, urls: [path] });
            wx.showShareImageMenu({
              path,
              needShowEntrance: true,
              entrancePath: '/pages/index/index',
              fail: (err) => {
                if (String((err && err.errMsg) || '').indexOf('cancel') >= 0) return;
                // 入口参数在个别类目/旧基础库上若被拒，退一步不带入口再调一次菜单，
                // 仍失败才降级全屏预览，绝不让点分享没反应
                try {
                  wx.showShareImageMenu({
                    path,
                    needShowEntrance: false,
                    fail: (err2) => {
                      if (String((err2 && err2.errMsg) || '').indexOf('cancel') >= 0) return;
                      previewFallback();
                    }
                  });
                } catch (e3) { previewFallback(); }
              }
            });
          } else {
            wx.previewImage({ current: path, urls: [path] });
            wx.showToast({ title: '长按图片可转发给朋友', icon: 'none' });
          }
        },
        fail: () => {
          if (!current()) return;
          done();
          wx.showToast({ title: '分享图生成失败，请重试', icon: 'none' });
        }
      });
      } catch (e2) {
        if (!current()) return;
        done();
        wx.showToast({ title: '分享图生成失败，请重试', icon: 'none' });
      }
    });
    } catch (e) {
      done();
      wx.showToast({ title: '分享图生成失败，请重试', icon: 'none' });
    }
  },

  tapHeatCell(e) {
    const d = e.currentTarget.dataset;
    wx.showToast({
      title: d.weekday + d.bucket + '（' + d.range + '）停过 ' + d.count + ' 次',
      icon: 'none', duration: 2200
    });
  }
});
