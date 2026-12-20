// Non-destructive Color Correction & Light Curves LUT generator.
// All adjustments compile into three 256-byte LUTs + a scalar saturation multiplier,
// so recalculating a full 4K frame takes only a few milliseconds.

import { runApplyCcLut } from './wasm-bridge.js';

export function createDefaultCurves() {
  return {
    rgb: [[0, 0], [255, 255]],
    r: [[0, 0], [255, 255]],
    g: [[0, 0], [255, 255]],
    b: [[0, 0], [255, 255]],
  };
}

export function createDefaultCC() {
  return {
    enabled: true,
    exposure: 0,     // -100 .. +100
    contrast: 0,     // -100 .. +100
    highlights: 0,   // -100 .. +100
    shadows: 0,      // -100 .. +100
    blackPoint: 0,   // 0 .. 180
    whitePoint: 255, // 100 .. 255
    gamma: 1.0,      // 0.25 .. 3.0
    saturation: 0,   // -100 .. +100
    curves: createDefaultCurves(),
  };
}

export const CC_PRESETS = {
  neutral: () => ({
    exposure: 0, contrast: 0, highlights: 0, shadows: 0,
    blackPoint: 0, whitePoint: 255, gamma: 1.0, saturation: 0,
    curves: createDefaultCurves(),
  }),
  crushWhite: () => ({
    exposure: 12, contrast: 36, highlights: 45, shadows: -20,
    blackPoint: 8, whitePoint: 228, gamma: 1.12, saturation: 25,
    curves: {
      rgb: [[0, 0], [72, 48], [190, 212], [232, 255], [255, 255]],
      r: [[0, 0], [255, 255]],
      g: [[0, 0], [255, 255]],
      b: [[0, 0], [255, 255]],
    },
  }),
  highContrast: () => ({
    exposure: 0, contrast: 62, highlights: 28, shadows: -34,
    blackPoint: 18, whitePoint: 235, gamma: 1.0, saturation: 18,
    curves: {
      rgb: [[0, 0], [64, 24], [192, 232], [255, 255]],
      r: [[0, 0], [255, 255]],
      g: [[0, 0], [255, 255]],
      b: [[0, 0], [255, 255]],
    },
  }),
  boostChroma: () => ({
    exposure: 4, contrast: 20, highlights: 20, shadows: -10,
    blackPoint: 0, whitePoint: 242, gamma: 1.05, saturation: 80,
    curves: {
      rgb: [[0, 0], [242, 255], [255, 255]],
      r: [[0, 0], [255, 255]],
      g: [[0, 0], [255, 255]],
      b: [[0, 0], [255, 255]],
    },
  }),
};

/**
 * Checks whether any CC slider or curve differs from identity.
 */
export function isCCNeutral(cc) {
  if (
    cc.exposure !== 0 ||
    cc.contrast !== 0 ||
    cc.highlights !== 0 ||
    cc.shadows !== 0 ||
    cc.blackPoint !== 0 ||
    cc.whitePoint !== 255 ||
    Math.abs(cc.gamma - 1.0) > 0.001 ||
    cc.saturation !== 0
  ) {
    return false;
  }
  for (const ch of ['rgb', 'r', 'g', 'b']) {
    const pts = cc.curves[ch];
    if (pts.length !== 2) return false;
    if (pts[0][0] !== 0 || pts[0][1] !== 0 || pts[1][0] !== 255 || pts[1][1] !== 255) {
      return false;
    }
  }
  return true;
}

/**
 * Fritsch-Carlson monotone cubic spline interpolation into a 256-entry Float32Array (0..255).
 * Prevents overshoot ringing that breaks shadow/highlight clipping.
 */
export function evaluateCurveLUT(points, out) {
  const pts = points.slice().sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  if (n < 2) {
    for (let i = 0; i < 256; i++) out[i] = i;
    return out;
  }

  // Handle single-point extension at ends
  const dx = new Float32Array(n - 1);
  const dy = new Float32Array(n - 1);
  const m = new Float32Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-4, pts[i + 1][0] - pts[i][0]);
    dy[i] = pts[i + 1][1] - pts[i][1];
    m[i] = dy[i] / dx[i];
  }

  const c1 = new Float32Array(n);
  c1[0] = m[0];
  c1[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      c1[i] = 0;
    } else {
      c1[i] = (m[i - 1] + m[i]) * 0.5;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(m[i]) < 1e-6) {
      c1[i] = 0;
      c1[i + 1] = 0;
    } else {
      const a = c1[i] / m[i];
      const b = c1[i + 1] / m[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        c1[i] = t * a * m[i];
        c1[i + 1] = t * b * m[i];
      }
    }
  }

  let seg = 0;
  for (let x = 0; x < 256; x++) {
    if (x <= pts[0][0]) {
      out[x] = Math.max(0, Math.min(255, pts[0][1]));
      continue;
    }
    if (x >= pts[n - 1][0]) {
      out[x] = Math.max(0, Math.min(255, pts[n - 1][1]));
      continue;
    }
    while (seg < n - 2 && x > pts[seg + 1][0]) seg++;
    const h = dx[seg];
    const t = (x - pts[seg][0]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const y = h00 * pts[seg][1] + h10 * h * c1[seg] + h01 * pts[seg + 1][1] + h11 * h * c1[seg + 1];
    out[x] = Math.max(0, Math.min(255, y));
  }
  return out;
}

const tmpRgbCurve = new Float32Array(256);
const tmpChCurve = new Float32Array(256);

/**
 * Builds final Uint8Array(256) LUTs for R, G, B from CC parameters.
 */
export function buildCCLuts(cc, lutR, lutG, lutB) {
  evaluateCurveLUT(cc.curves.rgb, tmpRgbCurve);

  const expMul = Math.pow(2, cc.exposure / 50); // +/-2 stops
  const cNorm = cc.contrast / 100;
  // Smooth S-curve contrast factor
  const contrastFactor = Math.pow((1 + cNorm) / Math.max(0.15, 1 - cNorm * 0.65), 1.15);
  const black = cc.blackPoint;
  const white = Math.max(black + 1, cc.whitePoint);
  const invRange = 255 / (white - black);
  const invGamma = 1 / Math.max(0.1, cc.gamma);
  const hi = cc.highlights / 100;
  const sh = cc.shadows / 100;

  const baseLut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    // 1. Levels (black/white point)
    let v = (i - black) * invRange;
    if (v < 0) v = 0;
    else if (v > 255) v = 255;

    // 2. Exposure
    v *= expMul;

    // 3. Normalized 0..1 domain for gamma, shadows/highlights, contrast
    let n = Math.max(0, Math.min(1, v / 255));

    // Gamma
    if (Math.abs(invGamma - 1) > 0.001) {
      n = Math.pow(n, invGamma);
    }

    // Shadows (targets low tones via smooth falloff)
    if (sh !== 0) {
      const wSh = (1 - n) * (1 - n);
      n = Math.max(0, Math.min(1, n + sh * 0.38 * wSh * n * 2.5));
    }

    // Highlights (targets upper tones via smooth falloff)
    if (hi !== 0) {
      const wHi = n * n;
      n = Math.max(0, Math.min(1, n + hi * 0.42 * wHi));
    }

    // Contrast around mid-gray (0.5)
    if (cNorm !== 0) {
      n = Math.max(0, Math.min(1, (n - 0.5) * contrastFactor + 0.5));
    }

    // 4. Master RGB curve
    const idx = Math.max(0, Math.min(255, Math.round(n * 255)));
    baseLut[i] = Math.max(0, Math.min(255, Math.round(tmpRgbCurve[idx])));
  }

  // Per-channel curves composed on top of baseLut
  const applyChannel = (pts, target) => {
    evaluateCurveLUT(pts, tmpChCurve);
    for (let i = 0; i < 256; i++) {
      target[i] = Math.max(0, Math.min(255, Math.round(tmpChCurve[baseLut[i]])));
    }
  };

  applyChannel(cc.curves.r, lutR);
  applyChannel(cc.curves.g, lutG);
  applyChannel(cc.curves.b, lutB);
}

/**
 * Applies CC to srcData -> dstData and outputs luminance histogram.
 */
export function applyCC(srcData, dstData, cc, lutR, lutG, lutB, histOut) {
  if (!cc.enabled || isCCNeutral(cc)) {
    dstData.set(srcData);
    if (histOut) {
      histOut.fill(0);
      for (let i = 0; i < srcData.length; i += 4) {
        const lum = (srcData[i] * 54 + srcData[i + 1] * 183 + srcData[i + 2] * 19) >>> 8;
        histOut[lum]++;
      }
    }
    return;
  }

  buildCCLuts(cc, lutR, lutG, lutB);
  const satFactor = Math.max(0, 1 + cc.saturation / 100);
  runApplyCcLut(srcData, dstData, lutR, lutG, lutB, satFactor, histOut);
}
