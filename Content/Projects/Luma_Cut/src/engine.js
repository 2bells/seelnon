// OMEGA-fast Magic Wand & Alpha Matte Engine.
// Uses iterative scanline flood-fill on flat typed arrays (zero recursion, zero GC pressure),
// true color-unmixing sub-pixel AA, MLAA-style staircase span smoothing, morphological
// choke/expand, separable box feather, and white-halo color defringing.

export const METRICS = {
  REDMEAN: 'redmean',
  EUCLIDEAN: 'euclidean',
  MAX_CHANNEL: 'max',
  LUMINANCE: 'luminance',
  CHROMA: 'chroma',
};

/**
 * Computes color distance normalized to roughly 0..255.
 */
export function colorDistance(r, g, b, sr, sg, sb, metric) {
  const dr = r - sr;
  const dg = g - sg;
  const db = b - sb;

  switch (metric) {
    case METRICS.EUCLIDEAN:
      return Math.sqrt((dr * dr + dg * dg + db * db) * 0.33333333);
    case METRICS.MAX_CHANNEL: {
      const ar = dr < 0 ? -dr : dr;
      const ag = dg < 0 ? -dg : dg;
      const ab = db < 0 ? -db : db;
      return ar > ag ? (ar > ab ? ar : ab) : (ag > ab ? ag : ab);
    }
    case METRICS.LUMINANCE: {
      const l1 = (r * 54 + g * 183 + b * 19) * 0.00390625;
      const l2 = (sr * 54 + sg * 183 + sb * 19) * 0.00390625;
      const d = l1 - l2;
      return d < 0 ? -d : d;
    }
    case METRICS.CHROMA: {
      const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const sat = maxC - minC;
      const smax = sr > sg ? (sr > sb ? sr : sb) : (sg > sb ? sg : sb);
      const smin = sr < sg ? (sr < sb ? sr : sb) : (sg < sb ? sg : sb);
      const ssat = smax - smin;
      const l1 = (r * 54 + g * 183 + b * 19) * 0.00390625;
      const l2 = (sr * 54 + sg * 183 + sb * 19) * 0.00390625;
      const dl = l1 > l2 ? l1 - l2 : l2 - l1;
      const ds = sat > ssat ? sat - ssat : ssat - sat;
      return dl + ds * 1.85;
    }
    default: {
      // Redmean perceptual weighted RGB
      const rmean = (r + sr) * 0.5;
      const wr = 2 + rmean / 256;
      const wb = 2 + (255 - rmean) / 256;
      return Math.sqrt((wr * dr * dr + 4 * dg * dg + wb * db * db) * 0.11111111);
    }
  }
}

/**
 * Reusable scratch buffers for zero-allocation repeated tolerance scrubs.
 */
export class WandScratch {
  constructor() {
    this.len = 0;
    this.visited = new Uint8Array(0);
    this.selection = new Uint8Array(0);
    this.stack = new Int32Array(0);
    this.tmpA = new Uint8Array(0);
    this.tmpB = new Uint8Array(0);
  }

  ensure(pixelCount) {
    if (this.len >= pixelCount) return;
    this.len = pixelCount;
    this.visited = new Uint8Array(pixelCount);
    this.selection = new Uint8Array(pixelCount);
    this.tmpA = new Uint8Array(pixelCount);
    this.tmpB = new Uint8Array(pixelCount);
    this.stack = new Int32Array(Math.max(4096, Math.min(pixelCount * 2, 1 << 21)));
  }
}

/**
 * Computes a raw removal strength map (0..255, where 255 = fully selected/matched)
 * starting from one or more seed points.
 * Supports contiguous scanline flood-fill AND global non-contiguous matching,
 * plus anti-aliased edge ramp expansion around the flooded boundary.
 */
export function computeWandSelection(rgba, w, h, seeds, opts, scratch, outBuf) {
  const n = w * h;
  scratch.ensure(n);
  const sel = outBuf || scratch.selection;
  sel.fill(0, 0, n);

  const tol = opts.tolerance;
  const ramp = opts.ramp;
  const metric = opts.metric;
  const contiguous = opts.contiguous;
  const limit = tol + ramp;
  const invRamp = ramp > 0 ? 255 / ramp : 0;

  if (!seeds || seeds.length === 0) return sel;

  if (!contiguous) {
    for (let i = 0; i < n; i++) {
      const off = i << 2;
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      let best = 0;
      for (let s = 0; s < seeds.length; s++) {
        const sd = seeds[s];
        const d = colorDistance(r, g, b, sd.r, sd.g, sd.b, metric);
        if (d <= tol) {
          best = 255;
          break;
        } else if (ramp > 0 && d < limit) {
          const st = ((limit - d) * invRamp) | 0;
          if (st > best) best = st;
        }
      }
      sel[i] = best;
    }
    return sel;
  }

  // Contiguous iterative scanline flood-fill (4-connected core + AA ramp halo)
  const visited = scratch.visited;
  visited.fill(0, 0, n);
  let stack = scratch.stack;
  let sp = 0;

  const push = (x, y) => {
    if (sp + 2 >= stack.length) {
      const bigger = new Int32Array(stack.length * 2);
      bigger.set(stack);
      stack = bigger;
      scratch.stack = bigger;
    }
    stack[sp++] = x;
    stack[sp++] = y;
  };

  for (let s = 0; s < seeds.length; s++) {
    const sd = seeds[s];
    const sr = sd.r;
    const sg = sd.g;
    const sb = sd.b;
    const sx = sd.x | 0;
    const sy = sd.y | 0;
    if (sx < 0 || sx >= w || sy < 0 || sy >= h) continue;

    const startIdx = sy * w + sx;
    if (visited[startIdx] === 2) continue;

    push(sx, sy);

    while (sp > 0) {
      const y = stack[--sp];
      let x = stack[--sp];
      let rowOff = y * w;
      let idx = rowOff + x;

      if (visited[idx] === 2) continue;

      let xLeft = x;
      while (xLeft >= 0) {
        const i = rowOff + xLeft;
        const off = i << 2;
        const d = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], sr, sg, sb, metric);
        if (d <= tol) {
          visited[i] = 2;
          sel[i] = 255;
          xLeft--;
        } else {
          if (ramp > 0 && d < limit) {
            const st = ((limit - d) * invRamp) | 0;
            if (st > sel[i]) sel[i] = st;
          }
          break;
        }
      }
      xLeft++;

      let xRight = x + 1;
      while (xRight < w) {
        const i = rowOff + xRight;
        const off = i << 2;
        const d = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], sr, sg, sb, metric);
        if (d <= tol) {
          visited[i] = 2;
          sel[i] = 255;
          xRight++;
        } else {
          if (ramp > 0 && d < limit) {
            const st = ((limit - d) * invRamp) | 0;
            if (st > sel[i]) sel[i] = st;
          }
          break;
        }
      }
      xRight--;

      if (xLeft > xRight) continue;

      for (let dir = -1; dir <= 1; dir += 2) {
        const ny = y + dir;
        if (ny < 0 || ny >= h) continue;
        const nRowOff = ny * w;
        let inSpan = false;
        for (let cx = xLeft; cx <= xRight; cx++) {
          const ni = nRowOff + cx;
          if (visited[ni] === 2) {
            inSpan = false;
            continue;
          }
          const off = ni << 2;
          const d = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], sr, sg, sb, metric);
          if (d <= tol) {
            if (!inSpan) {
              push(cx, ny);
              inSpan = true;
            }
          } else {
            inSpan = false;
            if (ramp > 0 && d < limit) {
              const st = ((limit - d) * invRamp) | 0;
              if (st > sel[ni]) sel[ni] = st;
            }
          }
        }
      }
    }
  }

  return sel;
}

/**
 * True Color-Unmixing Edge Anti-Aliasing.
 * Solves I = alpha * F + (1 - alpha) * B along the 1–2px cut boundary using
 * the seed background color B and local solid interior color F.
 * Recovers original sub-pixel AA even across harsh navy-on-white transitions!
 */
export function applyColorUnmixAA(rgba, mask, w, h, seedRgb, strength, scratch) {
  if (strength <= 0) return mask;
  const n = w * h;
  scratch.ensure(n);
  const srcMask = scratch.tmpA;
  srcMask.set(mask.subarray(0, n));

  const br = seedRgb.r;
  const bg = seedRgb.g;
  const bb = seedRgb.b;
  const mix = Math.max(0, Math.min(1, strength / 100));

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const cur = srcMask[i];
      if (cur >= 250) continue; // already fully removed

      // Only touch pixels right along the boundary (4- or 8-neighbor touching removed region)
      const touchesCut =
        srcMask[i - 1] >= 220 ||
        srcMask[i + 1] >= 220 ||
        srcMask[i - w] >= 220 ||
        srcMask[i + w] >= 220;
      if (!touchesCut) continue;

      // Sample solid interior foreground pixels within radius 3 (not touching cut)
      let fr = 0, fg = 0, fb = 0, count = 0;
      const y0 = Math.max(1, y - 3);
      const y1 = Math.min(h - 2, y + 3);
      const x0 = Math.max(1, x - 3);
      const x1 = Math.min(w - 2, x + 3);
      for (let ny = y0; ny <= y1; ny++) {
        const nr = ny * w;
        for (let nx = x0; nx <= x1; nx++) {
          const ni = nr + nx;
          if (srcMask[ni] <= 12) {
            const inner =
              srcMask[ni - 1] <= 24 &&
              srcMask[ni + 1] <= 24 &&
              srcMask[ni - w] <= 24 &&
              srcMask[ni + w] <= 24;
            if (inner) {
              const noff = ni << 2;
              fr += rgba[noff];
              fg += rgba[noff + 1];
              fb += rgba[noff + 2];
              count++;
            }
          }
        }
      }
      if (count === 0) continue;

      fr /= count;
      fg /= count;
      fb /= count;

      const vr = fr - br;
      const vg = fg - bg;
      const vb = fb - bb;
      const denom = vr * vr + vg * vg + vb * vb;
      if (denom < 400) continue; // foreground ≈ background, skip projection

      const off = i << 2;
      const pr = rgba[off] - br;
      const pg = rgba[off + 1] - bg;
      const pb = rgba[off + 2] - bb;

      // Foreground coverage t in [0..1] (0 = pure bg, 1 = pure fg)
      let t = (pr * vr + pg * vg + pb * vb) / denom;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;

      const removeVal = ((1 - t) * 255) | 0;
      // Only increase softness toward real background blending; never punch holes inside solid interior
      if (removeVal > cur) {
        mask[i] = Math.min(255, Math.round(cur + (removeVal - cur) * mix));
      }
    }
  }
  return mask;
}

/**
 * MLAA-inspired Staircase Span Anti-Aliasing.
 * Detects jagged horizontal & vertical binary step runs (e.g., tilted banners / logos)
 * and interpolates a smooth linear sub-pixel alpha ramp across each step run!
 * Eliminates staircasing WITHOUT blurring interior corners or edges.
 */
export function applyStaircaseAA(mask, w, h, strength, scratch) {
  if (strength <= 0) return mask;
  const n = w * h;
  scratch.ensure(n);
  const src = scratch.tmpA;
  src.set(mask.subarray(0, n));

  const amt = Math.max(0, Math.min(1, strength / 100));
  const MAX_SPAN = 28; // handles shallow slopes down to ~2 degrees

  // Helper: evaluate if pixel is on foreground (<128) or removed (>=128)
  const isCut = (idx) => src[idx] >= 128;

  // 1. Horizontal staircase runs (shallow near-horizontal diagonals)
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    let x = 1;
    while (x < w - 1) {
      const i = row + x;
      const curCut = isCut(i);
      const upCut = isCut(i - w);
      const dnCut = isCut(i + w);

      // Candidate edge pixel where top and bottom differ
      if (upCut === dnCut || (curCut !== upCut && curCut !== dnCut)) {
        x++;
        continue;
      }

      // Measure horizontal run where the same edge orientation persists
      const edgeUp = curCut === upCut; // true = cut above, solid below
      let xEnd = x;
      while (xEnd + 1 < w - 1 && xEnd - x < MAX_SPAN) {
        const ni = row + xEnd + 1;
        const nc = isCut(ni);
        const nu = isCut(ni - w);
        const nd = isCut(ni + w);
        if (nc === curCut && nu === upCut && nd === dnCut) {
          xEnd++;
        } else {
          break;
        }
      }

      const len = xEnd - x + 1;
      if (len >= 2 && len <= MAX_SPAN) {
        // Check end transitions to detect whether this is a step (staircase) rather than a flat plateau
        const leftUp = isCut(row + x - 1 - w);
        const leftDn = isCut(row + x - 1 + w);
        const rightUp = isCut(row + xEnd + 1 - w);
        const rightDn = isCut(row + xEnd + 1 + w);

        const leftStep = edgeUp ? (leftDn !== curCut && leftUp === curCut && !isCut(row + x - 1)) : (leftUp !== curCut && leftDn === curCut && !isCut(row + x - 1));
        const rightStep = edgeUp ? (rightDn !== curCut && rightUp === curCut && !isCut(row + xEnd + 1)) : (rightUp !== curCut && rightDn === curCut && !isCut(row + xEnd + 1));

        const lSolidMove = isCut(row + x - 1);
        const rSolidMove = isCut(row + xEnd + 1);
        const leftRises = !curCut ? lSolidMove : !lSolidMove;
        const rightRises = !curCut ? rSolidMove : !rSolidMove;

        if ((leftRises || rightRises) && (leftStep || rightStep || leftRises !== rightRises)) {
          for (let k = 0; k < len; k++) {
            const px = x + k;
            const pi = row + px;
            // Fractional position across the step [0..1]
            let ramp = 0;
            if (leftRises && !rightRises) {
              ramp = (len - k) / (len + 1) * 0.5;
            } else if (!leftRises && rightRises) {
              ramp = (k + 1) / (len + 1) * 0.5;
            } else {
              // Bridge valley/peak gently
              ramp = Math.min(k + 1, len - k) / (len * 0.5 + 1) * 0.4;
            }

            if (curCut) {
              // Remove pixel becomes slightly kept near the step edge
              const target = Math.round((1 - ramp) * 255);
              if (target < mask[pi]) {
                mask[pi] = Math.round(mask[pi] + (target - mask[pi]) * amt);
              }
            } else {
              // Solid pixel becomes slightly transparent near the step edge
              const target = Math.round(ramp * 255);
              if (target > mask[pi]) {
                mask[pi] = Math.round(mask[pi] + (target - mask[pi]) * amt);
              }
            }
          }
        }
      }
      x = xEnd + 1;
    }
  }

  // 2. Vertical staircase runs (steep near-vertical diagonals)
  for (let x = 1; x < w - 1; x++) {
    let y = 1;
    while (y < h - 1) {
      const i = y * w + x;
      const curCut = isCut(i);
      const lCut = isCut(i - 1);
      const rCut = isCut(i + 1);

      if (lCut === rCut || (curCut !== lCut && curCut !== rCut)) {
        y++;
        continue;
      }

      let yEnd = y;
      while (yEnd + 1 < h - 1 && yEnd - y < MAX_SPAN) {
        const ni = (yEnd + 1) * w + x;
        if (isCut(ni) === curCut && isCut(ni - 1) === lCut && isCut(ni + 1) === rCut) {
          yEnd++;
        } else {
          break;
        }
      }

      const len = yEnd - y + 1;
      if (len >= 2 && len <= MAX_SPAN) {
        const topSame = isCut((y - 1) * w + x) === curCut;
        const botSame = isCut((yEnd + 1) * w + x) === curCut;
        if (topSame !== botSame) {
          const topRises = !topSame;
          for (let k = 0; k < len; k++) {
            const pi = (y + k) * w + x;
            const ramp = topRises
              ? ((len - k) / (len + 1)) * 0.5
              : ((k + 1) / (len + 1)) * 0.5;
            if (curCut) {
              const target = Math.round((1 - ramp) * 255);
              if (target < mask[pi]) {
                mask[pi] = Math.round(mask[pi] + (target - mask[pi]) * amt);
              }
            } else {
              const target = Math.round(ramp * 255);
              if (target > mask[pi]) {
                mask[pi] = Math.round(mask[pi] + (target - mask[pi]) * amt);
              }
            }
          }
        }
      }
      y = yEnd + 1;
    }
  }

  return mask;
}

/**
 * Edge-only contour smoothing (smooths jagged 1–2px transition pixels without blurring interiors).
 */
export function applyEdgeSmooth(mask, w, h, passes, scratch) {
  const count = Math.round(passes);
  if (count <= 0) return mask;
  const n = w * h;
  scratch.ensure(n);
  const tmp = scratch.tmpA;

  for (let p = 0; p < count; p++) {
    tmp.set(mask.subarray(0, n));
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        const c = tmp[i];
        const minN = Math.min(c, tmp[i - 1], tmp[i + 1], tmp[i - w], tmp[i + w]);
        const maxN = Math.max(c, tmp[i - 1], tmp[i + 1], tmp[i - w], tmp[i + w]);
        // Only smooth pixels strictly near an edge transition!
        if (maxN - minN < 16) continue;

        // Weighted 3x3 Gaussian-like kernel (center 4, cross 2, diagonals 1 -> /16)
        const sum =
          c * 4 +
          (tmp[i - 1] + tmp[i + 1] + tmp[i - w] + tmp[i + w]) * 2 +
          tmp[i - w - 1] + tmp[i - w + 1] + tmp[i + w - 1] + tmp[i + w + 1];
        mask[i] = (sum + 8) >> 4;
      }
    }
  }
  return mask;
}

/**
 * Separable 1D morphological erode (radius < 0) or dilate (radius > 0).
 */
export function applyChoke(mask, w, h, radius, scratch) {
  const r = Math.round(radius);
  if (r === 0) return mask;
  const n = w * h;
  scratch.ensure(n);
  const absR = Math.abs(r);
  const isDilate = r > 0;
  const tmp = scratch.tmpA;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = x - absR < 0 ? 0 : x - absR;
      const x1 = x + absR >= w ? w - 1 : x + absR;
      let val = mask[row + x0];
      if (isDilate) {
        for (let k = x0 + 1; k <= x1; k++) {
          const v = mask[row + k];
          if (v > val) { val = v; if (val === 255) break; }
        }
      } else {
        for (let k = x0 + 1; k <= x1; k++) {
          const v = mask[row + k];
          if (v < val) { val = v; if (val === 0) break; }
        }
      }
      tmp[row + x] = val;
    }
  }

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const y0 = y - absR < 0 ? 0 : y - absR;
      const y1 = y + absR >= h ? h - 1 : y + absR;
      let val = tmp[y0 * w + x];
      if (isDilate) {
        for (let k = y0 + 1; k <= y1; k++) {
          const v = tmp[k * w + x];
          if (v > val) { val = v; if (val === 255) break; }
        }
      } else {
        for (let k = y0 + 1; k <= y1; k++) {
          const v = tmp[k * w + x];
          if (v < val) { val = v; if (val === 0) break; }
        }
      }
      mask[y * w + x] = val;
    }
  }
  return mask;
}

/**
 * Fast O(W*H) separable sliding-window box blur for edge feathering.
 */
export function applyFeather(mask, w, h, radius, scratch) {
  const r = Math.round(radius);
  if (r <= 0) return mask;
  const n = w * h;
  scratch.ensure(n);
  const tmp = scratch.tmpA;
  const win = r * 2 + 1;

  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let k = -r; k <= r; k++) {
        const cx = k < 0 ? 0 : (k >= w ? w - 1 : k);
        sum += mask[row + cx];
      }
      for (let x = 0; x < w; x++) {
        tmp[row + x] = (sum / win) | 0;
        const removeX = x - r < 0 ? 0 : x - r;
        const addX = x + r + 1 >= w ? w - 1 : x + r + 1;
        sum += mask[row + addX] - mask[row + removeX];
      }
    }

    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) {
        const cy = k < 0 ? 0 : (k >= h ? h - 1 : k);
        sum += tmp[cy * w + x];
      }
      for (let y = 0; y < h; y++) {
        mask[y * w + x] = (sum / win) | 0;
        const removeY = y - r < 0 ? 0 : y - r;
        const addY = y + r + 1 >= h ? h - 1 : y + r + 1;
        sum += tmp[addY * w + x] - tmp[removeY * w + x];
      }
    }
  }
  return mask;
}

/**
 * Full per-layer mask computation pipeline:
 *   1. Flood-fill / global distance with AA Ramp
 *   2. Choke / Expand morphological adjustment
 *   3. Color-Unmixing Sub-pixel AA (extracts true JPEG edge coverage)
 *   4. Staircase Span AA (kills binary jagged steps along tilted edges)
 *   5. Edge-only Contour Smooth
 *   6. Optional Feather blur
 */
export function computeLayerMask(rgba, w, h, layer, scratch, targetBuf) {
  const n = w * h;
  const mask = targetBuf || new Uint8Array(n);
  computeWandSelection(rgba, w, h, layer.seeds, layer, scratch, mask);

  if (layer.choke) {
    applyChoke(mask, w, h, layer.choke, scratch);
  }
  if (layer.edgeAA > 0 && layer.seeds && layer.seeds.length > 0) {
    applyColorUnmixAA(rgba, mask, w, h, layer.seeds[0], layer.edgeAA, scratch);
    applyStaircaseAA(mask, w, h, layer.edgeAA, scratch);
  }
  if (layer.smooth > 0) {
    applyEdgeSmooth(mask, w, h, layer.smooth, scratch);
  }
  if (layer.feather > 0) {
    applyFeather(mask, w, h, layer.feather, scratch);
  }
  return mask;
}

/**
 * Composites an ordered stack of non-destructive mask layers onto a pure white master alpha (255).
 * Each 'cut' layer subtracts from alpha; each 'restore' layer restores pixels toward 255.
 */
export function compositeMaskStack(layers, outAlpha) {
  outAlpha.fill(255);
  const n = outAlpha.length;
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    if (!layer.enabled || !layer.cachedMask) continue;
    const m = layer.cachedMask;
    if (layer.mode === 'restore') {
      for (let i = 0; i < n; i++) {
        const v = outAlpha[i] + m[i];
        outAlpha[i] = v > 255 ? 255 : v;
      }
    } else {
      for (let i = 0; i < n; i++) {
        const v = outAlpha[i] - m[i];
        outAlpha[i] = v < 0 ? 0 : v;
      }
    }
  }
  return outAlpha;
}

/**
 * Defringe / White Halo Spill Removal.
 */
export function applyDefringe(srcRgba, alpha, w, h, strength, outRgba) {
  outRgba.set(srcRgba);
  if (strength <= 0) return;

  const t = Math.max(0, Math.min(1, strength / 100));
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const a = alpha[i];
      if (a === 0 || a === 255) {
        if (a === 255) {
          const touchesEmpty =
            (x > 0 && alpha[i - 1] < 180) ||
            (x < w - 1 && alpha[i + 1] < 180) ||
            (y > 0 && alpha[i - w] < 180) ||
            (y < h - 1 && alpha[i + w] < 180);
          if (!touchesEmpty) continue;
        } else {
          continue;
        }
      }

      let sr = 0, sg = 0, sb = 0, count = 0;
      const y0 = Math.max(0, y - 2);
      const y1 = Math.min(h - 1, y + 2);
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(w - 1, x + 2);

      for (let ny = y0; ny <= y1; ny++) {
        const nr = ny * w;
        for (let nx = x0; nx <= x1; nx++) {
          const ni = nr + nx;
          if (alpha[ni] >= 245) {
            const isBoundary =
              (nx > 0 && alpha[ni - 1] < 128) ||
              (nx < w - 1 && alpha[ni + 1] < 128) ||
              (ny > 0 && alpha[ni - w] < 128) ||
              (ny < h - 1 && alpha[ni + w] < 128);
            const weight = isBoundary ? 1 : 3;
            const noff = ni << 2;
            sr += srcRgba[noff] * weight;
            sg += srcRgba[noff + 1] * weight;
            sb += srcRgba[noff + 2] * weight;
            count += weight;
          }
        }
      }

      const off = i << 2;
      if (count > 0) {
        const br = sr / count;
        const bg = sg / count;
        const bb = sb / count;
        const r = srcRgba[off];
        const g = srcRgba[off + 1];
        const b = srcRgba[off + 2];
        const lum = (r * 54 + g * 183 + b * 19) / 256;
        const targetLum = (br * 54 + bg * 183 + bb * 19) / 256;
        const mix = lum > targetLum ? t * (a < 255 ? 1.0 : 0.65) : t * 0.25;
        outRgba[off] = (r + (br - r) * mix) | 0;
        outRgba[off + 1] = (g + (bg - g) * mix) | 0;
        outRgba[off + 2] = (b + (bb - b) * mix) | 0;
      } else if (a < 255 && a > 8) {
        const invA = 255 / a;
        const r = (srcRgba[off] - (255 - a)) * invA;
        const g = (srcRgba[off + 1] - (255 - a)) * invA;
        const b = (srcRgba[off + 2] - (255 - a)) * invA;
        outRgba[off] = Math.max(0, Math.min(255, srcRgba[off] + (r - srcRgba[off]) * t)) | 0;
        outRgba[off + 1] = Math.max(0, Math.min(255, srcRgba[off + 1] + (g - srcRgba[off + 1]) * t)) | 0;
        outRgba[off + 2] = Math.max(0, Math.min(255, srcRgba[off + 2] + (b - srcRgba[off + 2]) * t)) | 0;
      }
    }
  }
}

/**
 * Generates corner/edge white seed coordinates for one-click studio background removal.
 */
export function buildBorderSeeds(rgba, w, h, tol) {
  const candidates = [
    [0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1],
    [w >> 1, 0], [w >> 1, h - 1], [0, h >> 1], [w - 1, h >> 1],
  ];
  const seeds = [];
  for (const [x, y] of candidates) {
    const off = (y * w + x) << 2;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const lum = (r * 54 + g * 183 + b * 19) >> 8;
    if (lum >= Math.max(150, 245 - tol * 1.4)) {
      seeds.push({ x, y, r, g, b });
    }
  }
  if (seeds.length === 0) {
    const off = 0;
    seeds.push({ x: 0, y: 0, r: rgba[off], g: rgba[off + 1], b: rgba[off + 2] });
  }
  return seeds;
}

/**
 * Finds tight bounding box around non-transparent pixels for auto-trim export.
 */
export function findAlphaBounds(alpha, w, h, threshold = 4) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (alpha[row + x] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { x: 0, y: 0, w, h, empty: true };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, empty: false };
}

/**
 * Renders the final PNG canvas using pristine original RGBA (or CC RGBA if requested),
 * applies defringe, combines alpha mask, and optionally trims transparent margins.
 */
export function buildExportCanvas(srcRgba, alpha, w, h, opts) {
  const defringe = opts.defringe || 0;
  const trim = Boolean(opts.trim);
  const pad = Math.max(0, Math.round(opts.trimPadding || 0));

  let rgbBuf = srcRgba;
  if (defringe > 0) {
    rgbBuf = new Uint8ClampedArray(srcRgba.length);
    applyDefringe(srcRgba, alpha, w, h, defringe, rgbBuf);
  }

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = w;
  fullCanvas.height = h;
  const ctx = fullCanvas.getContext('2d');
  const imgData = ctx.createImageData(w, h);
  const out = imgData.data;

  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    const a = alpha[i];
    if (a === 0) {
      out[p] = 0;
      out[p + 1] = 0;
      out[p + 2] = 0;
      out[p + 3] = 0;
    } else {
      out[p] = rgbBuf[p];
      out[p + 1] = rgbBuf[p + 1];
      out[p + 2] = rgbBuf[p + 2];
      out[p + 3] = a;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  if (!trim) return fullCanvas;

  const bounds = findAlphaBounds(alpha, w, h, 2);
  if (bounds.empty) return fullCanvas;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = bounds.w + pad * 2;
  outCanvas.height = bounds.h + pad * 2;
  const octx = outCanvas.getContext('2d');
  octx.drawImage(fullCanvas, bounds.x, bounds.y, bounds.w, bounds.h, pad, pad, bounds.w, bounds.h);
  return outCanvas;
}
