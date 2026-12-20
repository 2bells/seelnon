// Loads src/wand.wasm and manages a shared growable linear memory pool
// for zero-allocation CC LUT application and histogram generation.

let wasmInstance = null;
let wasmMemory = null;
let readyPromise = null;

// Fixed header scratch layout inside linear memory
const LUT_R_OFF = 0;      // 256 bytes
const LUT_G_OFF = 256;    // 256 bytes
const LUT_B_OFF = 512;    // 256 bytes
const HIST_OFF = 1024;    // 1024 bytes (256 * u32, 4-byte aligned)
const BUF_BASE = 4096;    // start of RGBA buffers (4KB aligned)

export function initWasm() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    try {
      const wasmUrl = new URL('./wand.wasm', import.meta.url);
      const res = await fetch(wasmUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      const memory = new WebAssembly.Memory({ initial: 16, maximum: 4096 });
      const { instance } = await WebAssembly.instantiate(bytes, { env: { memory } });
      wasmMemory = memory;
      wasmInstance = instance;
      return true;
    } catch {
      wasmInstance = null;
      wasmMemory = null;
      return false;
    }
  })();
  return readyPromise;
}

export function isWasmReady() {
  return wasmInstance !== null;
}

function ensureMemory(neededBytes) {
  const current = wasmMemory.buffer.byteLength;
  if (neededBytes <= current) return;
  const deltaPages = Math.ceil((neededBytes - current) / 65536);
  wasmMemory.grow(deltaPages);
}

/**
 * Applies RGB 256-entry LUTs + saturation multiplier to `src` RGBA buffer,
 * writing into `dst` RGBA buffer and optionally filling `histOut` (Uint32Array(256)).
 * Automatically runs in compiled WebAssembly when loaded, with identical JS fallback.
 */
export function runApplyCcLut(src, dst, lutR, lutG, lutB, satFactor, histOut) {
  const pixelCount = (src.length >>> 2);
  const satFp = Math.round(satFactor * 256);

  if (wasmInstance && wasmMemory) {
    const byteLen = pixelCount * 4;
    const srcOff = BUF_BASE;
    const dstOff = srcOff + ((byteLen + 15) & ~15);
    const total = dstOff + byteLen;
    // Cap WASM memory growth to 256MB (max=4096 pages)
    if (total <= 4096 * 65536) {
      ensureMemory(total);
      const u8 = new Uint8Array(wasmMemory.buffer);
      u8.set(lutR, LUT_R_OFF);
      u8.set(lutG, LUT_G_OFF);
      u8.set(lutB, LUT_B_OFF);
      u8.set(src, srcOff);

      wasmInstance.exports.apply_cc_lut(
        srcOff,
        dstOff,
        LUT_R_OFF,
        LUT_G_OFF,
        LUT_B_OFF,
        histOut ? HIST_OFF : 0,
        pixelCount,
        satFp
      );

      dst.set(u8.subarray(dstOff, dstOff + byteLen));
      if (histOut) {
        const u32 = new Uint32Array(wasmMemory.buffer, HIST_OFF, 256);
        histOut.set(u32);
      }
      return;
    }
  }

  // Identical zero-allocation JS fallback
  const applySat = satFp !== 256;
  if (histOut) histOut.fill(0);

  for (let i = 0; i < src.length; i += 4) {
    let r = lutR[src[i]];
    let g = lutG[src[i + 1]];
    let b = lutB[src[i + 2]];

    if (applySat) {
      const lum = (r * 54 + g * 183 + b * 19) >>> 8;
      r = lum + (((r - lum) * satFp) >> 8);
      g = lum + (((g - lum) * satFp) >> 8);
      b = lum + (((b - lum) * satFp) >> 8);
      if (r < 0) r = 0; else if (r > 255) r = 255;
      if (g < 0) g = 0; else if (g > 255) g = 255;
      if (b < 0) b = 0; else if (b > 255) b = 255;
    }

    dst[i] = r;
    dst[i + 1] = g;
    dst[i + 2] = b;
    dst[i + 3] = src[i + 3];

    if (histOut) {
      const hLum = (r * 54 + g * 183 + b * 19) >>> 8;
      histOut[hLum]++;
    }
  }
}

export function computeHistogram(rgba, histOut) {
  histOut.fill(0);
  for (let i = 0; i < rgba.length; i += 4) {
    const lum = (rgba[i] * 54 + rgba[i + 1] * 183 + rgba[i + 2] * 19) >>> 8;
    histOut[lum]++;
  }
}
