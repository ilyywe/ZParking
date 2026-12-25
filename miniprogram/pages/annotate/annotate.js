const config = require('../../config/index');
const store = require('../../utils/store');
const photosUtil = require('../../utils/photos');

/**
 * 照片标注：Canvas 2D 画笔/画圈/箭头，保存为新图片。
 * 照片未满上限时追加标注图；已满时保存前先确认，并优先替换最早的旧标注图
 * （没有旧标注图才替换正在标注的原图），被替换文件在保存成功后删除。
 * 标注图文件名带 _annotated 标记并登记到记录 annotatedPhotos，界面显示「标注图」标识。
 * 标注失败不影响原图。
 */

/** 是否标注图：文件名标记或记录 annotatedPhotos 列表命中。 */
function isAnnotatedPhoto(record, photoPath) {
  if (!photoPath) return false;
  if (/_annotated\.[a-zA-Z0-9]+(\?.*)?$/.test(String(photoPath))) return true;
  return !!(record && Array.isArray(record.annotatedPhotos) &&
    record.annotatedPhotos.indexOf(photoPath) >= 0);
}

function photoLimit() {
  return store.isPremium() ? config.PREMIUM_PHOTO_LIMIT : config.FREE_PHOTO_LIMIT;
}

/**
 * 已满时决定替换哪张：优先最早的旧标注图（不是正在标注的那张），
 * 其次正在标注的原图本身。返回 {index, path, isOldAnnotated} 或 null。
 */
function pickReplaceTarget(record, currentPhoto) {
  const photos = (record && record.photos) || [];
  for (let i = 0; i < photos.length; i += 1) {
    if (photos[i] !== currentPhoto && isAnnotatedPhoto(record, photos[i])) {
      return { index: i, path: photos[i], isOldAnnotated: true };
    }
  }
  const idx = photos.indexOf(currentPhoto);
  return idx >= 0 ? { index: idx, path: photos[idx], isOldAnnotated: false } : null;
}
Page({
  data: {
    tool: 'pen',
    strokeCount: 0,
    saving: false,
    ready: false,
    loadFailed: false,
    photoCount: 0,
    photoLimit: config.PREMIUM_PHOTO_LIMIT,
    currentAnnotated: false,
    replaceHint: ''
  },
  _recordId: '',
  _photoPath: '',
  _canvas: null,
  _ctx: null,
  _img: null,
  _width: 0,
  _height: 0,
  _dpr: 1,
  _strokes: [],
  _current: null,
  _alive: true,
  _navTimer: null,
  _touchId: null,

  onShareTimeline() {
    // 菜单转发朋友圈只发通用入口，不带记录/坐标等页面参数
    return { title: 'ZParking：停好车记一下，找车不迷路', query: '' };
  },

  onLoad(options) {
    this._recordId = options && options.recordId ? decodeURIComponent(options.recordId) : '';
    this._photoPath = options && options.photo ? decodeURIComponent(options.photo) : '';
    if (!this._recordId || !this._photoPath) {
      wx.showToast({ title: '没有可标注的照片', icon: 'none' });
    }
    this.refreshPhotoInfo();
  },

  /** 刷新照片数量/上限/替换提示（保存前也会再校验最新记录）。 */
  refreshPhotoInfo() {
    const record = this._recordId ? store.getRecordById(this._recordId) : null;
    const photos = (record && record.photos) || [];
    const limit = photoLimit();
    let replaceHint = '';
    if (record && photos.length >= limit) {
      const target = pickReplaceTarget(record, this._photoPath);
      replaceHint = target && target.isOldAnnotated
        ? '照片已满 ' + limit + ' 张：保存时将先确认，并优先替换最早的旧标注图（第 ' + (target.index + 1) + ' 张），原图保留。'
        : '照片已满 ' + limit + ' 张：保存时将先确认，并替换你正在标注的这张原图，原图将被删除。';
    }
    this.setData({
      photoCount: photos.length,
      photoLimit: limit,
      currentAnnotated: isAnnotatedPhoto(record, this._photoPath),
      replaceHint
    });
  },

  onReady() {
    this.initCanvas();
  },

  onUnload() {
    this._alive = false;
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
  },

  retryLoad() {
    if (this.data.saving) return;
    this.setData({ loadFailed: false, ready: false });
    this.initCanvas();
  },

  initCanvas() {
    if (!this._photoPath) {
      if (this._alive) this.setData({ loadFailed: true, ready: false });
      return;
    }
    const query = wx.createSelectorQuery();
    query.select('#annotateCanvas').fields({ node: true, size: true }).exec((res) => {
      if (!this._alive) return;
      if (!res || !res[0] || !res[0].node) {
        this.setData({ loadFailed: true, ready: false });
        wx.showToast({ title: '画布初始化失败，请重试', icon: 'none' });
        return;
      }
      const canvas = res[0].node;
      const ctx = canvas.getContext('2d');
      const dpr = (wx.getSystemInfoSync && wx.getSystemInfoSync().pixelRatio) || 1;
      this._canvas = canvas;
      this._ctx = ctx;
      this._width = res[0].width;
      this._height = res[0].height;
      this._dpr = dpr;
      canvas.width = Math.round(res[0].width * dpr);
      canvas.height = Math.round(res[0].height * dpr);
      ctx.scale(dpr, dpr);

      const img = canvas.createImage();
      img.onload = () => {
        if (!this._alive) return;
        this._img = img;
        this.setData({ ready: true, loadFailed: false });
        this.redraw();
      };
      img.onerror = () => {
        if (!this._alive) return;
        this._img = null;
        this.setData({ ready: false, loadFailed: true });
        wx.showToast({ title: '照片加载失败，原图未受影响', icon: 'none' });
      };
      img.src = this._photoPath;
    });
  },

  drawBase() {
    const ctx = this._ctx;
    const w = this._width;
    const h = this._height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#eef0f5';
    ctx.fillRect(0, 0, w, h);
    if (!this._img) return;
    // contain 方式完整显示照片
    const iw = this._img.width || w;
    const ih = this._img.height || h;
    const scale = Math.min(w / iw, h / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(this._img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  },

  drawStroke(s) {
    const ctx = this._ctx;
    ctx.strokeStyle = '#ff3b30';
    ctx.fillStyle = '#ff3b30';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.type === 'pen' && s.points.length) {
      if (s.points.length === 1) {
        // 单点也画圆点，不出现点了没痕迹
        ctx.beginPath();
        ctx.arc(s.points[0].x, s.points[0].y, ctx.lineWidth / 2 + 1, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      s.points.forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.stroke();
    } else if ((s.type === 'circle' || s.type === 'arrow') &&
        Math.abs(s.end.x - s.start.x) < 2 && Math.abs(s.end.y - s.start.y) < 2) {
      ctx.beginPath();
      ctx.arc(s.start.x, s.start.y, ctx.lineWidth / 2 + 1, 0, Math.PI * 2);
      ctx.fill();
    } else if (s.type === 'circle') {
      const rx = Math.abs(s.end.x - s.start.x) / 2;
      const ry = Math.abs(s.end.y - s.start.y) / 2;
      const cx = (s.start.x + s.end.x) / 2;
      const cy = (s.start.y + s.end.y) / 2;
      ctx.beginPath();
      if (ctx.ellipse) ctx.ellipse(cx, cy, Math.max(rx, 4), Math.max(ry, 4), 0, 0, Math.PI * 2);
      else ctx.arc(cx, cy, Math.max(rx, ry, 4), 0, Math.PI * 2);
      ctx.stroke();
    } else if (s.type === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(s.start.x, s.start.y);
      ctx.lineTo(s.end.x, s.end.y);
      ctx.stroke();
      const angle = Math.atan2(s.end.y - s.start.y, s.end.x - s.start.x);
      const head = 22;
      ctx.beginPath();
      ctx.moveTo(s.end.x, s.end.y);
      ctx.lineTo(s.end.x - head * Math.cos(angle - Math.PI / 6), s.end.y - head * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(s.end.x - head * Math.cos(angle + Math.PI / 6), s.end.y - head * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    }
  },

  redraw() {
    if (!this._ctx) return;
    this.drawBase();
    this._strokes.forEach((s) => this.drawStroke(s));
    if (this._current) this.drawStroke(this._current);
  },

  touchPoint(e) {
    const list = (e.touches && e.touches.length ? e.touches : e.changedTouches) || [];
    // 只认起笔的那根手指，第二根手指的移动/抬起不串入当前笔画
    const t = this._touchId == null
      ? list[0]
      : list.find((x) => x.identifier === this._touchId);
    if (!t) return null;
    return { x: t.x, y: t.y, identifier: t.identifier };
  },

  onTouchStart(e) {
    if (!this.data.ready || this.data.saving || this._current) return;
    if (e.touches && e.touches.length > 1) return;
    const p = this.touchPoint(e);
    if (!p) return;
    this._touchId = p.identifier == null ? null : p.identifier;
    if (this.data.tool === 'pen') this._current = { type: 'pen', points: [p] };
    else this._current = { type: this.data.tool, start: p, end: p };
    this.redraw();
  },

  onTouchMove(e) {
    if (!this._current || this.data.saving) return;
    const p = this.touchPoint(e);
    if (!p) return;
    if (this._current.type === 'pen') this._current.points.push(p);
    else this._current.end = p;
    this.redraw();
  },

  onTouchEnd(e) {
    if (!this._current) return;
    // 抬起的不是起笔手指：不结束当前笔画
    const changed = (e && e.changedTouches) || [];
    if (this._touchId != null && changed.length &&
        !changed.some((x) => x.identifier === this._touchId)) return;
    this._strokes.push(this._current);
    this._current = null;
    this._touchId = null;
    this.setData({ strokeCount: this._strokes.length });
    this.redraw();
  },

  setTool(e) {
    if (this.data.saving) return;
    this.setData({ tool: e.currentTarget.dataset.tool });
  },

  undo() {
    if (this.data.saving || !this._strokes.length) return;
    this._strokes.pop();
    this.setData({ strokeCount: this._strokes.length });
    this.redraw();
  },

  clearStrokes() {
    if (this.data.saving) return;
    this._strokes = [];
    this._touchId = null;
    this._current = null;
    this.setData({ strokeCount: 0 });
    this.redraw();
  },

  cancel() {
    if (this.data.saving) return;
    wx.navigateBack({ fail: () => {} });
  },

  onTouchCancel() {
    this._current = null;
    this._touchId = null;
    this.redraw();
  },

  save() {
    if (this.data.saving) return;
    if (this.data.loadFailed) {
      wx.showToast({ title: '照片加载失败，请点重新加载', icon: 'none' });
      return;
    }
    if (!this.data.ready || !this._canvas) {
      wx.showToast({ title: '照片还没准备好，请稍候', icon: 'none' });
      return;
    }
    if (!this._strokes.length) {
      wx.showToast({ title: '先在照片上画圈或画箭头再保存', icon: 'none' });
      return;
    }
    const record = store.getRecordById(this._recordId);
    if (!record || record.status !== 'active' || (record.photos || []).indexOf(this._photoPath) < 0) {
      wx.showToast({ title: '记录或照片已变化，未保存标注', icon: 'none' });
      return;
    }
    this.refreshPhotoInfo();
    const limit = photoLimit();
    if ((record.photos || []).length >= limit) {
      // 已满：替换前必须确认，并说明优先替换旧标注图还是原图
      const target = pickReplaceTarget(record, this._photoPath);
      if (!target) {
        wx.showToast({ title: '记录或照片已变化，未保存标注', icon: 'none' });
        return;
      }
      this.setData({ saving: true });
      wx.showModal({
        title: '照片已满 ' + limit + ' 张',
        content: target.isOldAnnotated
          ? '保存标注图需要替换一张照片。将优先替换最早的旧标注图（第 ' + (target.index + 1) + ' 张），你正在标注的原图会保留。被替换的旧标注图将被删除，无法恢复。确定保存吗？'
          : '保存标注图需要替换一张照片。当前没有可替换的旧标注图，将替换你正在标注的这张原图，原图将被删除，无法恢复。确定保存吗？',
        confirmText: '替换并保存',
        confirmColor: '#d64545',
        cancelText: '取消',
        success: (res) => {
          if (!this._alive) return;
          if (!res.confirm) { this.setData({ saving: false }); return; }
          this.doSave();
        },
        fail: () => { if (this._alive) this.setData({ saving: false }); }
      });
      return;
    }
    this.setData({ saving: true });
    this.doSave();
  },

  doSave() {
    if (!this._alive) return;
    wx.canvasToTempFilePath({
      canvas: this._canvas,
      fileType: 'jpg',
      quality: 0.9,
      success: (res) => {
        if (!this._alive) return;
        photosUtil.persistPhotos([res.tempFilePath])
          .then((saved) => {
            if (!saved.length) throw new Error('persist failed');
            const annotated = saved[0];
            // 提交前重读最新记录，防止复活已删/已结束记录或覆盖期间的编辑
            const latest = store.getRecordById(this._recordId);
            if (!this._alive || !latest || latest.status !== 'active' ||
                (latest.photos || []).indexOf(this._photoPath) < 0) {
              photosUtil.removePhotoFiles([annotated]);
              if (this._alive) {
                this.setData({ saving: false });
                wx.showToast({ title: '记录或照片已变化，未保存标注', icon: 'none' });
              }
              return;
            }
            // 给标注图文件名加 _annotated 标记，界面据此显示「标注图」标识；改名失败不阻断保存
            let annotatedPath = annotated;
            const marked = annotated.replace(/(\.[a-zA-Z0-9]+)(\?.*)?$/, '_annotated$1');
            if (marked !== annotated) {
              try {
                wx.getFileSystemManager().renameSync(annotated, marked);
                annotatedPath = marked;
              } catch (e) { annotatedPath = annotated; }
            }
            const photos = (latest.photos || []).slice();
            let replaced = null;
            let replacedOldAnnotated = false;
            if (photos.length < photoLimit()) {
              photos.push(annotatedPath);
            } else {
              const target = pickReplaceTarget(latest, this._photoPath);
              if (!target) {
                photosUtil.removePhotoFiles([annotatedPath]);
                this.setData({ saving: false });
                wx.showToast({ title: '记录或照片已变化，未保存标注', icon: 'none' });
                return;
              }
              replaced = photos[target.index];
              replacedOldAnnotated = target.isOldAnnotated;
              photos[target.index] = annotatedPath;
            }
            latest.photos = photos;
            // 登记标注图路径（与文件名标记双保险），并清理已不存在的登记
            const registry = (Array.isArray(latest.annotatedPhotos) ? latest.annotatedPhotos : [])
              .filter((path) => photos.indexOf(path) >= 0 && path !== annotatedPath);
            registry.push(annotatedPath);
            latest.annotatedPhotos = registry;
            try {
              store.upsertRecord(latest);
            } catch (e) {
              photosUtil.removePhotoFiles([annotatedPath]);
              throw e;
            }
            if (replaced && replaced !== annotatedPath) {
              photosUtil.removeUnreferencedPhotoFiles([replaced], store.loadRecords());
            }
            wx.showToast({
              title: replaced ? (replacedOldAnnotated ? '已替换旧标注图' : '标注图已保存（已替换原图）') : '标注图已保存',
              icon: 'success'
            });
            this._navTimer = setTimeout(() => { if (this._alive) wx.navigateBack({ fail: () => {} }); }, 500);
          })
          .catch(() => {
            if (!this._alive) return;
            this.setData({ saving: false });
            wx.showToast({ title: '标注保存失败，原图未受影响', icon: 'none' });
          });
      },
      fail: () => {
        if (!this._alive) return;
        this.setData({ saving: false });
        wx.showToast({ title: '标注导出失败，原图未受影响', icon: 'none' });
      }
    });
  }
});
