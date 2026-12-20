// LumaCut — Zero-dependency WebAssembly pixel kernel (Rust source)
// Compile with:
//   rustc --target wasm32-unknown-unknown --crate-type=cdylib -O src/wand.rs -o src/wand.wasm
//
// Memory layout (shared linear memory with JS):
//   Caller allocates slices and passes byte offsets as pointers.
//   All loops operate on flat RGBA (u8x4) and single-channel alpha (u8) buffers.

#![no_std]

#[cfg(not(test))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    loop {}
}

#[inline(always)]
fn clamp_u8(v: i32) -> u8 {
    if v < 0 {
        0
    } else if v > 255 {
        255
    } else {
        v as u8
    }
}

/// Applies per-channel 256-entry LUTs plus fixed-point saturation (sat_fp: 256 == 1.0x)
/// from `src_ptr` (RGBA) to `dst_ptr` (RGBA) over `pixel_count` pixels.
/// Also fills a 256-bin luminance histogram at `hist_ptr` (u32[256]) if `hist_ptr != 0`.
#[no_mangle]
pub unsafe extern "C" fn apply_cc_lut(
    src_ptr: *const u8,
    dst_ptr: *mut u8,
    lut_r_ptr: *const u8,
    lut_g_ptr: *const u8,
    lut_b_ptr: *const u8,
    hist_ptr: *mut u32,
    pixel_count: usize,
    sat_fp: i32,
) {
    let apply_sat = sat_fp != 256;
    let write_hist = !hist_ptr.is_null();

    if write_hist {
        for i in 0..256 {
            *hist_ptr.add(i) = 0;
        }
    }

    for i in 0..pixel_count {
        let off = i * 4;
        let r0 = *src_ptr.add(off) as usize;
        let g0 = *src_ptr.add(off + 1) as usize;
        let b0 = *src_ptr.add(off + 2) as usize;
        let a0 = *src_ptr.add(off + 3);

        let mut r = *lut_r_ptr.add(r0) as i32;
        let mut g = *lut_g_ptr.add(g0) as i32;
        let mut b = *lut_b_ptr.add(b0) as i32;

        // Rec.709 integer luminance approximation (54*R + 183*G + 19*B) >> 8
        let lum = (r * 54 + g * 183 + b * 19) >> 8;

        if apply_sat {
            r = clamp_u8(lum + (((r - lum) * sat_fp) >> 8)) as i32;
            g = clamp_u8(lum + (((g - lum) * sat_fp) >> 8)) as i32;
            b = clamp_u8(lum + (((b - lum) * sat_fp) >> 8)) as i32;
        }

        if write_hist {
            let h_lum = ((r * 54 + g * 183 + b * 19) >> 8).min(255) as usize;
            let bin = hist_ptr.add(h_lum);
            *bin = (*bin).wrapping_add(1);
        }

        *dst_ptr.add(off) = r as u8;
        *dst_ptr.add(off + 1) = g as u8;
        *dst_ptr.add(off + 2) = b as u8;
        *dst_ptr.add(off + 3) = a0;
    }
}

/// Evaluates squared/scaled pixel distance for global magic wand selection.
/// metric:
///   0 = Redmean perceptual RGB
///   1 = Euclidean RGB
///   2 = Max channel diff
///   3 = Luminance diff
///   4 = Saturation-aware white/neutral diff
#[inline(always)]
fn metric_distance_q8(
    r: i32,
    g: i32,
    b: i32,
    sr: i32,
    sg: i32,
    sb: i32,
    metric: u32,
) -> i32 {
    let dr = r - sr;
    let dg = g - sg;
    let db = b - sb;
    match metric {
        1 => {
            // Euclidean distance scaled to 0..255 range (sqrt(d^2 / 3))
            let sq = dr * dr + dg * dg + db * db;
            isqrt_u32((sq / 3) as u32) as i32
        }
        2 => {
            let ar = dr.abs();
            let ag = dg.abs();
            let ab = db.abs();
            ar.max(ag).max(ab)
        }
        3 => {
            let l1 = (r * 54 + g * 183 + b * 19) >> 8;
            let l2 = (sr * 54 + sg * 183 + sb * 19) >> 8;
            (l1 - l2).abs()
        }
        4 => {
            let max_c = r.max(g).max(b);
            let min_c = r.min(g).min(b);
            let sat = max_c - min_c;
            let smax = sr.max(sg).max(sb);
            let smin = sr.min(sg).min(sb);
            let ssat = smax - smin;
            let l1 = (r * 54 + g * 183 + b * 19) >> 8;
            let l2 = (sr * 54 + sg * 183 + sb * 19) >> 8;
            let dl = (l1 - l2).abs();
            let ds = (sat - ssat).abs();
            (dl + ds * 2).min(255)
        }
        _ => {
            // Redmean perceptual weighted distance normalized to 0..255
            let rmean = (r + sr) >> 1;
            let w_r = 512 + rmean;
            let w_b = 767 - rmean;
            let d2 = ((w_r * dr * dr) >> 8) + (4 * dg * dg) + ((w_b * db * db) >> 8);
            isqrt_u32((d2 / 9) as u32) as i32
        }
    }
}

#[inline(always)]
fn isqrt_u32(n: u32) -> u32 {
    if n == 0 {
        return 0;
    }
    let mut x = n;
    let mut y = (x + 1) >> 1;
    while y < x {
        x = y;
        y = (x + n / x) >> 1;
    }
    x
}

/// Computes an anti-aliased removal strength (0 = keep, 255 = remove) for every pixel.
#[no_mangle]
pub unsafe extern "C" fn eval_global_wand(
    rgba_ptr: *const u8,
    out_ptr: *mut u8,
    pixel_count: usize,
    sr: i32,
    sg: i32,
    sb: i32,
    tol: i32,
    ramp: i32,
    metric: u32,
) {
    let limit = tol + ramp;
    for i in 0..pixel_count {
        let off = i * 4;
        let r = *rgba_ptr.add(off) as i32;
        let g = *rgba_ptr.add(off + 1) as i32;
        let b = *rgba_ptr.add(off + 2) as i32;
        let d = metric_distance_q8(r, g, b, sr, sg, sb, metric);
        let strength = if d <= tol {
            255
        } else if ramp > 0 && d < limit {
            ((limit - d) * 255) / ramp
        } else {
            0
        };
        *out_ptr.add(i) = strength as u8;
    }
}
