// High-DPI zoom/pan canvas viewport & overlay compositor.
// Renders a crisp screen-space checkerboard underneath a true hardware-composited
// alpha canvas in Alpha mode so diagonal edges never pick up checker aliasing.

import { applyDefringe } from './engine.js';

export class StudioViewport {
  constructor(stageEl, canvasEl, opts) {
    this.stage = stageEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d', { willReadFrequently: false });
    this.opts = opts;

    this.imgW = 0;
    this.imgH = 0;
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.pixelGrid = false;

    this.isPanning = false;
    this.spaceDown = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.panOrigTx = 0;
    this.panOrigTy = 0;

    this.imgData = null;
    this.defringeBuf = null;

    // Dedicated crisp backdrop element aligned strictly to the image box
    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'canvas-backdrop';
    this.stage.insertBefore(this.backdropEl, this.canvas);

    this._bindEvents();
  }

  _bindEvents() {
    this.stage.addEventListener('wheel', (e) => {
      if (!this.imgW) return;
      e.preventDefault();
      const rect = this.stage.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoomAt(mx, my, this.scale * factor);
    }, { passive: false });

    this.stage.addEventListener('pointerdown', (e) => {
      if (!this.imgW) return;
      const wantPan = e.button === 1 || this.spaceDown || this.opts.getTool() === 'pan';
      if (wantPan) {
        this.isPanning = true;
        this.panStartX = e.clientX;
        this.panStartY = e.clientY;
        this.panOrigTx = this.tx;
        this.panOrigTy = this.ty;
        this.stage.classList.add('is-panning');
        this.stage.setPointerCapture?.(e.pointerId);
        return;
      }

      if (e.button === 0) {
        const pt = this.clientToImage(e.clientX, e.clientY);
        if (pt.x >= 0 && pt.x < this.imgW && pt.y >= 0 && pt.y < this.imgH) {
          this.opts.onCanvasClick(pt.x, pt.y, e);
        }
      }
    });

    this.stage.addEventListener('pointermove', (e) => {
      if (!this.imgW) return;
      if (this.isPanning) {
        this.tx = this.panOrigTx + (e.clientX - this.panStartX);
        this.ty = this.panOrigTy + (e.clientY - this.panStartY);
        this._applyTransform();
        return;
      }
      const pt = this.clientToImage(e.clientX, e.clientY);
      if (pt.x >= 0 && pt.x < this.imgW && pt.y >= 0 && pt.y < this.imgH) {
        this.opts.onHover?.(pt.x, pt.y);
      } else {
        this.opts.onHover?.(-1, -1);
      }
    });

    const endPan = () => {
      if (this.isPanning) {
        this.isPanning = false;
        this.stage.classList.remove('is-panning');
      }
    };
    window.addEventListener('pointerup', endPan);
    this.stage.addEventListener('pointerleave', () => this.opts.onHover?.(-1, -1));
  }

  setSpacePan(down) {
    this.spaceDown = down;
    this.stage.classList.toggle('space-pan', down);
  }

  setPixelGrid(on) {
    this.pixelGrid = on;
    this._applyTransform();
  }

  setImageSize(w, h) {
    this.imgW = w;
    this.imgH = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.imgData = this.ctx.createImageData(w, h);
    this.defringeBuf = new Uint8ClampedArray(w * h * 4);
    this.backdropEl.hidden = false;
    this.fitToView();
  }

  fitToView() {
    if (!this.imgW) return;
    const rect = this.stage.getBoundingClientRect();
    const pad = 44;
    const sw = Math.max(100, rect.width - pad * 2);
    const sh = Math.max(100, rect.height - pad * 2);
    this.scale = Math.min(sw / this.imgW, sh / this.imgH, 2);
    this.tx = (rect.width - this.imgW * this.scale) * 0.5;
    this.ty = (rect.height - this.imgH * this.scale) * 0.5;
    this._applyTransform();
    this.opts.onZoomChange?.(this.scale);
  }

  setZoomCentered(newScale) {
    const rect = this.stage.getBoundingClientRect();
    this.zoomAt(rect.width * 0.5, rect.height * 0.5, newScale);
  }

  zoomAt(stageX, stageY, newScale) {
    const clamped = Math.max(0.08, Math.min(32, newScale));
    const ix = (stageX - this.tx) / this.scale;
    const iy = (stageY - this.ty) / this.scale;
    this.scale = clamped;
    this.tx = stageX - ix * clamped;
    this.ty = stageY - iy * clamped;
    this._applyTransform();
    this.opts.onZoomChange?.(this.scale);
  }

  clientToImage(clientX, clientY) {
    const rect = this.stage.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: Math.floor((sx - this.tx) / this.scale),
      y: Math.floor((sy - this.ty) / this.scale),
    };
  }

  _applyTransform() {
    this.canvas.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    // Keep canvas smooth by default so anti-aliased edges look true; pixelate only when user requests Pixel View
    this.canvas.style.imageRendering = this.pixelGrid && this.scale >= 2 ? 'pixelated' : 'auto';

    // Align crisp screen-space backdrop directly behind the transformed image frame
    const bw = Math.round(this.imgW * this.scale);
    const bh = Math.round(this.imgH * this.scale);
    this.backdropEl.style.width = `${bw}px`;
    this.backdropEl.style.height = `${bh}px`;
    this.backdropEl.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0)`;
  }

  /**
   * Composites displayRgb + alpha mask + overlay mode + optional solo mask + edge contour.
   */
  renderFrame({ rgb, alpha, mode, overlayOpacity, matteColor, showEdges, defringe, compareOriginal, soloMask }) {
    if (!this.imgW || !this.imgData) return;

    const w = this.imgW;
    const h = this.imgH;
    const out = this.imgData.data;
    const n = w * h;

    // Update screen-space checkerboard theme class
    const isDarkChecker = this.opts.getCheckerTone() === 'dark';
    this.backdropEl.classList.toggle('checker-dark', mode === 'alpha' && !soloMask && isDarkChecker);
    this.backdropEl.classList.toggle('checker-light', mode === 'alpha' && !soloMask && !isDarkChecker);
    this.backdropEl.classList.toggle('checker-none', mode !== 'alpha' || Boolean(soloMask) || compareOriginal);

    if (compareOriginal) {
      out.set(rgb);
      this.ctx.putImageData(this.imgData, 0, 0);
      return;
    }

    // Solo single mask layer preview (white = kept/inactive, black = masked/removed)
    if (soloMask) {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const v = 255 - soloMask[i];
        out[p] = v;
        out[p + 1] = v;
        out[p + 2] = v;
        out[p + 3] = 255;
      }
      this.ctx.putImageData(this.imgData, 0, 0);
      return;
    }

    let src = rgb;
    if (defringe > 0 && (mode === 'alpha' || mode === 'dark' || mode === 'color')) {
      applyDefringe(rgb, alpha, w, h, defringe, this.defringeBuf);
      src = this.defringeBuf;
    }

    const op = Math.max(0, Math.min(1, overlayOpacity / 100));
    const mr = matteColor[0];
    const mg = matteColor[1];
    const mb = matteColor[2];

    if (mode === 'matteBW') {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const a = alpha[i];
        out[p] = a;
        out[p + 1] = a;
        out[p + 2] = a;
        out[p + 3] = 255;
      }
    } else if (mode === 'ruby') {
      const rubR = 235;
      const rubG = 48;
      const rubB = 72;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const rem = (255 - alpha[i]) / 255;
        const m = rem * op;
        out[p] = (src[p] * (1 - m) + rubR * m) | 0;
        out[p + 1] = (src[p + 1] * (1 - m) + rubG * m) | 0;
        out[p + 2] = (src[p + 2] * (1 - m) + rubB * m) | 0;
        out[p + 3] = 255;
      }
    } else if (mode === 'dark') {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const a = alpha[i] / 255;
        const ia = 1 - a;
        out[p] = (src[p] * a + 17 * ia) | 0;
        out[p + 1] = (src[p + 1] * a + 19 * ia) | 0;
        out[p + 2] = (src[p + 2] * a + 23 * ia) | 0;
        out[p + 3] = 255;
      }
    } else if (mode === 'color') {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const a = alpha[i] / 255;
        const ia = 1 - a;
        out[p] = (src[p] * a + mr * ia) | 0;
        out[p + 1] = (src[p + 1] * a + mg * ia) | 0;
        out[p + 2] = (src[p + 2] * a + mb * ia) | 0;
        out[p + 3] = 255;
      }
    } else {
      // 'alpha': write TRUE alpha channel directly so GPU composites smoothly over screen-space checker!
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const a = alpha[i];
        out[p] = src[p];
        out[p + 1] = src[p + 1];
        out[p + 2] = src[p + 2];
        out[p + 3] = a;
      }
    }

    // Crisp 1px boundary contour highlight for instant edge verification
    if (showEdges) {
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const i = row + x;
          if (alpha[i] < 128) {
            if (
              alpha[i - 1] >= 128 ||
              alpha[i + 1] >= 128 ||
              alpha[i - w] >= 128 ||
              alpha[i + w] >= 128
            ) {
              const p = i << 2;
              out[p] = 34;
              out[p + 1] = 211;
              out[p + 2] = 238;
              out[p + 3] = 255;
            }
          }
        }
      }
    }

    this.ctx.putImageData(this.imgData, 0, 0);
  }
}
