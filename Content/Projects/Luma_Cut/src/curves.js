// Interactive HiDPI Light Curves editor with live luminance histogram
// and monotone Fritsch-Carlson cubic spline curve manipulation.

import { evaluateCurveLUT } from './cc.js';

const CHANNEL_COLORS = {
  rgb: '#e6e8ec',
  r: '#f06464',
  g: '#4ed98b',
  b: '#4ca6ff',
};

const PAD = 10;

export class CurvesEditor {
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.getCurves = opts.getCurves;
    this.getHistogram = opts.getHistogram;
    this.onChange = opts.onChange;
    this.channel = 'rgb';
    this.dragIndex = -1;
    this.hoverIndex = -1;
    this.lut = new Float32Array(256);

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onDblClick = this._onDblClick.bind(this);
    this._onContextMenu = this._onContextMenu.bind(this);

    canvas.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('dblclick', this._onDblClick);
    canvas.addEventListener('contextmenu', this._onContextMenu);

    this.resize();
  }

  setChannel(ch) {
    this.channel = ch;
    this.dragIndex = -1;
    this.render();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(180, Math.round(rect.width || 268));
    const h = Math.max(140, Math.round(rect.height || 168));
    if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
    }
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.render();
  }

  _toCanvas(valX, valY) {
    const gw = this.w - PAD * 2;
    const gh = this.h - PAD * 2;
    return [
      PAD + (valX / 255) * gw,
      PAD + (1 - valY / 255) * gh,
    ];
  }

  _fromClient(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const gw = this.w - PAD * 2;
    const gh = this.h - PAD * 2;
    const vx = Math.max(0, Math.min(255, Math.round(((px - PAD) / gw) * 255)));
    const vy = Math.max(0, Math.min(255, Math.round((1 - (py - PAD) / gh) * 255)));
    return { px, py, vx, vy };
  }

  _findPoint(px, py) {
    const pts = this.getCurves()[this.channel];
    let bestIdx = -1;
    let bestDist = 11;
    for (let i = 0; i < pts.length; i++) {
      const [cx, cy] = this._toCanvas(pts[i][0], pts[i][1]);
      const d = Math.hypot(px - cx, py - cy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  _onPointerDown(e) {
    if (e.button === 2) return;
    const { px, py, vx, vy } = this._fromClient(e.clientX, e.clientY);
    const pts = this.getCurves()[this.channel];
    const hit = this._findPoint(px, py);

    if (hit !== -1) {
      this.dragIndex = hit;
    } else {
      // Prevent duplicating exact X coordinate
      const exists = pts.findIndex((p) => Math.abs(p[0] - vx) < 4);
      if (exists !== -1) {
        pts[exists][1] = vy;
        this.dragIndex = exists;
      } else {
        pts.push([vx, vy]);
        pts.sort((a, b) => a[0] - b[0]);
        this.dragIndex = pts.findIndex((p) => p[0] === vx && p[1] === vy);
      }
      this.onChange();
    }
    this.canvas.setPointerCapture?.(e.pointerId);
    this.render();
  }

  _onPointerMove(e) {
    const { px, py, vx, vy } = this._fromClient(e.clientX, e.clientY);
    const pts = this.getCurves()[this.channel];

    if (this.dragIndex !== -1) {
      const isFirst = this.dragIndex === 0;
      const isLast = this.dragIndex === pts.length - 1;
      let nx = vx;
      if (isFirst) {
        nx = Math.min(pts[1][0] - 2, nx);
      } else if (isLast) {
        nx = Math.max(pts[pts.length - 2][0] + 2, nx);
      } else {
        const minX = pts[this.dragIndex - 1][0] + 2;
        const maxX = pts[this.dragIndex + 1][0] - 2;
        nx = Math.max(minX, Math.min(maxX, nx));
      }
      pts[this.dragIndex][0] = Math.max(0, Math.min(255, nx));
      pts[this.dragIndex][1] = vy;
      this.onChange();
      this.render();
      return;
    }

    // Hover highlight only when cursor inside canvas
    const rect = this.canvas.getBoundingClientRect();
    if (
      e.clientX >= rect.left && e.clientX <= rect.right &&
      e.clientY >= rect.top && e.clientY <= rect.bottom
    ) {
      const hit = this._findPoint(px, py);
      if (hit !== this.hoverIndex) {
        this.hoverIndex = hit;
        this.canvas.style.cursor = hit !== -1 ? 'grab' : 'crosshair';
        this.render();
      }
    }
  }

  _onPointerUp() {
    if (this.dragIndex !== -1) {
      this.dragIndex = -1;
      this.render();
    }
  }

  _removePointAt(e) {
    const { px, py } = this._fromClient(e.clientX, e.clientY);
    const pts = this.getCurves()[this.channel];
    const hit = this._findPoint(px, py);
    if (hit > 0 && hit < pts.length - 1) {
      pts.splice(hit, 1);
      this.hoverIndex = -1;
      this.onChange();
      this.render();
    }
  }

  _onDblClick(e) {
    this._removePointAt(e);
  }

  _onContextMenu(e) {
    e.preventDefault();
    this._removePointAt(e);
  }

  render() {
    const ctx = this.ctx;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = this.w;
    const h = this.h;
    const gw = w - PAD * 2;
    const gh = h - PAD * 2;

    // Background
    ctx.fillStyle = '#121418';
    ctx.fillRect(0, 0, w, h);

    // Subtle quarter grid
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const gx = Math.round(PAD + (gw * i) / 4) + 0.5;
      const gy = Math.round(PAD + (gh * i) / 4) + 0.5;
      ctx.moveTo(gx, PAD);
      ctx.lineTo(gx, h - PAD);
      ctx.moveTo(PAD, gy);
      ctx.lineTo(w - PAD, gy);
    }
    ctx.stroke();

    // Histogram (sqrt scaled so both white background spike and subject tones stay visible)
    const hist = this.getHistogram ? this.getHistogram() : null;
    if (hist) {
      let maxVal = 1;
      for (let i = 0; i < 256; i++) {
        if (hist[i] > maxVal) maxVal = hist[i];
      }
      const norm = 1 / Math.sqrt(maxVal);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.beginPath();
      ctx.moveTo(PAD, h - PAD);
      for (let i = 0; i < 256; i++) {
        const bx = PAD + (i / 255) * gw;
        const bh = Math.sqrt(hist[i]) * norm * gh * 0.92;
        ctx.lineTo(bx, h - PAD - bh);
      }
      ctx.lineTo(PAD + gw, h - PAD);
      ctx.closePath();
      ctx.fill();
    }

    // Diagonal identity baseline
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD, h - PAD);
    ctx.lineTo(w - PAD, PAD);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw inactive channels faintly
    const curves = this.getCurves();
    for (const ch of ['rgb', 'r', 'g', 'b']) {
      if (ch === this.channel) continue;
      const pts = curves[ch];
      if (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 255 && pts[1][1] === 255) continue;
      evaluateCurveLUT(pts, this.lut);
      ctx.strokeStyle = CHANNEL_COLORS[ch];
      ctx.globalAlpha = 0.28;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let x = 0; x < 256; x += 2) {
        const [cx, cy] = this._toCanvas(x, this.lut[x]);
        if (x === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Active channel curve
    const activePts = curves[this.channel];
    evaluateCurveLUT(activePts, this.lut);
    ctx.strokeStyle = CHANNEL_COLORS[this.channel];
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x < 256; x++) {
      const [cx, cy] = this._toCanvas(x, this.lut[x]);
      if (x === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.stroke();

    // Control handles
    for (let i = 0; i < activePts.length; i++) {
      const [cx, cy] = this._toCanvas(activePts[i][0], activePts[i][1]);
      const active = i === this.dragIndex || i === this.hoverIndex;
      ctx.fillStyle = active ? '#22b8cf' : '#121418';
      ctx.strokeStyle = active ? '#ffffff' : CHANNEL_COLORS[this.channel];
      ctx.lineWidth = active ? 2 : 1.75;
      ctx.beginPath();
      ctx.arc(cx, cy, active ? 5 : 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Readout label while dragging
    if (this.dragIndex !== -1) {
      const pt = activePts[this.dragIndex];
      const txt = `${pt[0]} → ${pt[1]}`;
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(16, 18, 22, 0.85)';
      ctx.fillRect(PAD + 4, PAD + 4, 72, 18);
      ctx.fillStyle = '#f1f5f9';
      ctx.fillText(txt, PAD + 9, PAD + 16);
    }
  }
}
