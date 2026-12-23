const config = require('../../config/index');
const store = require('../../utils/store');
const photosUtil = require('../../utils/photos');

/**
 * 照片标注：Canvas 2D 画笔/画圈/箭头，保存为新图片。
 * 照片未满 6 张时追加标注图；已满时替换原图（原图文件在保存成功后删除）。
 * 标注失败不影响原图。
 */
Page({
  data: {
    tool: 'pen',
    strokeCount: 0,
    saving: false,
    ready: false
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

  onLoad(options) {
    this._recordId = options && options.recordId ? decodeURIComponent(options.recordId) : '';
    this._photoPath = options && options.photo ? decodeURIComponent(options.photo) : '';
    if (!this._recordId || !this._photoPath) {
      wx.showToast({ title: '没有可标注的照片', icon: 'none' });
    }
  },

  onReady() {
    this.initCanvas();
  },

  onUnload() {
    this._alive = false;
    if (this._navTimer) { clearTimeout(this._navTimer); this._navTimer = null; }
  },

  initCanvas() {
    if (!this._photoPath) return;
    const query = wx.createSelectorQuery();
    query.select('#annotateCanvas').fields({ node: true, size: true }).exec((res) => {
      if (!res || !res[0] || !res[0].node) {
        wx.showToast({ title: '画布初始化失败，请返回重试', icon: 'none' });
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
        this._img = img;
        this.setData({ ready: true });
        this.redraw();
      };
      img.onerror = () => {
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
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      s.points.forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.stroke();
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
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return null;
    return { x: t.x, y: t.y };
  },

  onTouchStart(e) {
    if (!this.data.ready) return;
    const p = this.touchPoint(e);
    if (!p) return;
    if (this.data.tool === 'pen') this._current = { type: 'pen', points: [p] };
    else this._current = { type: this.data.tool, start: p, end: p };
    this.redraw();
  },

  onTouchMove(e) {
    if (!this._current) return;
    const p = this.touchPoint(e);
    if (!p) return;
    if (this._current.type === 'pen') this._current.points.push(p);
    else this._current.end = p;
    this.redraw();
  },

  onTouchEnd() {
    if (!this._current) return;
    this._strokes.push(this._current);
    this._current = null;
    this.setData({ strokeCount: this._strokes.length });
    this.redraw();
  },

  setTool(e) {
    this.setData({ tool: e.currentTarget.dataset.tool });
  },

  undo() {
    this._strokes.pop();
    this.setData({ strokeCount: this._strokes.length });
    this.redraw();
  },

  clearStrokes() {
    this._strokes = [];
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
    this.redraw();
  },

  save() {
    if (this.data.saving) return;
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
    this.setData({ saving: true });
    wx.canvasToTempFilePath({
      canvas: this._canvas,
      fileType: 'jpg',
      quality: 0.9,
      success: (res) => {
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
            const photos = (latest.photos || []).slice();
            let replaced = null;
            if (photos.length < config.PREMIUM_PHOTO_LIMIT) {
              photos.push(annotated);
            } else {
              const idx = photos.indexOf(this._photoPath);
              replaced = photos[idx];
              photos[idx] = annotated;
            }
            latest.photos = photos;
            try {
              store.upsertRecord(latest);
            } catch (e) {
              photosUtil.removePhotoFiles([annotated]);
              throw e;
            }
            if (replaced && replaced !== annotated) {
              photosUtil.removeUnreferencedPhotoFiles([replaced], store.loadRecords());
            }
            wx.showToast({ title: '标注已保存', icon: 'success' });
            this._navTimer = setTimeout(() => wx.navigateBack({ fail: () => {} }), 500);
          })
          .catch(() => {
            this.setData({ saving: false });
            wx.showToast({ title: '标注保存失败，原图未受影响', icon: 'none' });
          });
      },
      fail: () => {
        this.setData({ saving: false });
        wx.showToast({ title: '标注导出失败，原图未受影响', icon: 'none' });
      }
    });
  }
});
