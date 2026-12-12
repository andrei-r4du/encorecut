//! Hot loops of `src/lib/pipeline/audio-sync.ts`, ported 1:1.
//!
//! Every arithmetic step mirrors the TypeScript reference *in the same order and precision*
//! (f64 math, f32 storage where the JS code stores into a Float32Array), so the WebAssembly
//! kernel returns bit-identical features and correlation sums. The JS side keeps all the
//! decision logic (ranking, tie-breaks, lock criteria); only the number crunching lives here.
//!
//! ABI: plain `extern "C"` exports over linear memory (no wasm-bindgen, no imports).

use std::alloc::{alloc_zeroed, dealloc, Layout};

pub const WIN_SAMPLES: usize = 1600;
pub const HOP_SAMPLES: usize = 400;
pub const CHROMA_BINS: usize = 36; // MIDI 48..=83
const BIN_GROUP: usize = 4; // Goertzel chains interleaved for instruction-level parallelism

/// Allocate `bytes` zeroed bytes, 16-byte aligned (safe for Float64Array views).
#[no_mangle]
pub extern "C" fn dsp_alloc(bytes: usize) -> *mut u8 {
    if bytes == 0 {
        return std::ptr::null_mut();
    }
    match Layout::from_size_align(bytes, 16) {
        Ok(layout) => unsafe { alloc_zeroed(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn dsp_free(ptr: *mut u8, bytes: usize) {
    if ptr.is_null() || bytes == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(bytes, 16) {
        dealloc(ptr, layout);
    }
}

/// Number of analysis frames for `n` samples (same formula as the TS code).
pub fn frame_count(n: usize) -> usize {
    if n < WIN_SAMPLES {
        return 0;
    }
    (n - WIN_SAMPLES) / HOP_SAMPLES + 1
}

/// Per-frame zero-mean unit-norm chromagram and log energy.
///
/// * `pcm` — mono 8 kHz samples
/// * `hann` — the Float32 Hann window built by the TS module
/// * `coeffs` — the f64 Goertzel coefficients (36 bins, MIDI 48..83)
/// * `chroma` — out, `frames * 12` (must be zeroed)
/// * `log_energy` — out, `frames`
pub fn extract_features(
    pcm: &[f32],
    hann: &[f32],
    coeffs: &[f64],
    chroma: &mut [f32],
    log_energy: &mut [f32],
) -> usize {
    let frames = frame_count(pcm.len());
    let mut windowed = [0f32; WIN_SAMPLES];

    for f in 0..frames {
        let start = f * HOP_SAMPLES;
        let frame = &pcm[start..start + WIN_SAMPLES];
        let mut energy_sum = 0f64;
        for i in 0..WIN_SAMPLES {
            let sample = frame[i] as f64;
            energy_sum += sample * sample;
            windowed[i] = (sample * hann[i] as f64) as f32;
        }
        log_energy[f] = ln_1p((energy_sum / WIN_SAMPLES as f64).sqrt() * 50.0) as f32;

        let base = f * 12;
        // Bins are processed in groups of 4 independent recurrences; each bin keeps its own
        // exact operation order, the interleaving only hides floating-point latency.
        let mut b = 0;
        while b < CHROMA_BINS {
            let n = BIN_GROUP.min(CHROMA_BINS - b);
            let mut c = [0f64; BIN_GROUP];
            c[..n].copy_from_slice(&coeffs[b..b + n]);
            let (mut s1, mut s2) = ([0f64; BIN_GROUP], [0f64; BIN_GROUP]);
            for &w in windowed.iter() {
                let w = w as f64;
                for k in 0..BIN_GROUP {
                    let s0 = w + c[k] * s1[k] - s2[k];
                    s2[k] = s1[k];
                    s1[k] = s0;
                }
            }
            for k in 0..n {
                let power = s1[k] * s1[k] + s2[k] * s2[k] - c[k] * s1[k] * s2[k];
                let pc = (48 + b + k) % 12;
                let idx = base + pc;
                chroma[idx] = (chroma[idx] as f64 + ln_1p(power.max(0.0))) as f32;
            }
            b += n;
        }

        let mut mean = 0f64;
        for pc in 0..12 {
            mean += chroma[base + pc] as f64;
        }
        mean /= 12.0;
        let mut norm_sq = 0f64;
        for pc in 0..12 {
            let centered = chroma[base + pc] as f64 - mean;
            chroma[base + pc] = centered as f32;
            norm_sq += centered * centered;
        }
        let mut norm = norm_sq.sqrt();
        if norm == 0.0 || norm.is_nan() {
            norm = 1.0; // JS: `Math.sqrt(normSq) || 1`
        }
        for pc in 0..12 {
            chroma[base + pc] = (chroma[base + pc] as f64 / norm) as f32;
        }
    }
    frames
}

/// `Math.round` semantics: nearest integer, ties toward +infinity.
#[inline]
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// Raw sums of `evaluateLag`: returns `count` and writes (chromaSum, fluxSum).
#[allow(clippy::too_many_arguments)]
pub fn lag_sums(
    raw_chroma: &[f32],
    raw_flux: &[f32],
    studio_chroma: &[f32],
    studio_flux: &[f32],
    lag_frames: f64,
    semi: i32,
    tempo_ratio: f64,
) -> (i64, f64, f64) {
    let r_len = raw_flux.len() as f64;
    let s_len = studio_flux.len() as i64;
    let r_min = 0f64.max((lag_frames / tempo_ratio).ceil());
    let r_max = r_len.min(((s_len as f64 - 1.0 + lag_frames) / tempo_ratio).floor() + 1.0);
    let count = (r_max - r_min) as i64;
    if count <= 0 {
        return (count, 0.0, 0.0);
    }
    let semi_offset = (semi + 12).rem_euclid(12) as usize;
    let mut rot = [0usize; 12];
    for (pc, slot) in rot.iter_mut().enumerate() {
        *slot = (pc + semi_offset) % 12;
    }

    let (mut chroma_sum, mut flux_sum) = (0f64, 0f64);
    let mut r = r_min as i64;
    let r_end = r_max as i64;
    while r < r_end {
        let s = js_round(r as f64 * tempo_ratio - lag_frames) as i64;
        if s >= 0 && s < s_len {
            let rb = r as usize * 12;
            let sb = s as usize * 12;
            let rc = &raw_chroma[rb..rb + 12];
            let sc = &studio_chroma[sb..sb + 12];
            let mut dot = 0f64;
            for pc in 0..12 {
                dot += rc[pc] as f64 * sc[rot[pc]] as f64;
            }
            chroma_sum += dot;
            flux_sum += raw_flux[r as usize] as f64 * studio_flux[s as usize] as f64;
        }
        r += 1;
    }
    (count, chroma_sum, flux_sum)
}

#[inline]
fn ln_1p(x: f64) -> f64 {
    x.ln_1p()
}

// ------------------------------------------------------------------ C ABI

/// Returns the number of frames written. `chroma` must hold `frames*12` zeroed f32,
/// `log_energy` `frames` f32, `coeffs` 36 f64, `hann` 1600 f32.
#[no_mangle]
pub unsafe extern "C" fn dsp_extract_features(
    pcm: *const f32,
    n: usize,
    hann: *const f32,
    coeffs: *const f64,
    chroma: *mut f32,
    log_energy: *mut f32,
) -> usize {
    let frames = frame_count(n);
    if frames == 0 {
        return 0;
    }
    extract_features(
        std::slice::from_raw_parts(pcm, n),
        std::slice::from_raw_parts(hann, WIN_SAMPLES),
        std::slice::from_raw_parts(coeffs, CHROMA_BINS),
        std::slice::from_raw_parts_mut(chroma, frames * 12),
        std::slice::from_raw_parts_mut(log_energy, frames),
    )
}

/// Writes `[chromaSum, fluxSum]` to `out` and returns `count` (`rMax - rMin`).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn dsp_lag_sums(
    raw_chroma: *const f32,
    raw_flux: *const f32,
    raw_frames: usize,
    studio_chroma: *const f32,
    studio_flux: *const f32,
    studio_frames: usize,
    lag_frames: f64,
    semi: i32,
    tempo_ratio: f64,
    out: *mut f64,
) -> i32 {
    let (count, c, f) = lag_sums(
        std::slice::from_raw_parts(raw_chroma, raw_frames * 12),
        std::slice::from_raw_parts(raw_flux, raw_frames),
        std::slice::from_raw_parts(studio_chroma, studio_frames * 12),
        std::slice::from_raw_parts(studio_flux, studio_frames),
        lag_frames,
        semi,
        tempo_ratio,
    );
    *out = c;
    *out.add(1) = f;
    count as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_round_matches_math_round() {
        assert_eq!(js_round(-0.5), 0.0);
        assert_eq!(js_round(-1.5), -1.0);
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.4), -2.0);
    }

    #[test]
    fn frames_formula() {
        assert_eq!(frame_count(1599), 0);
        assert_eq!(frame_count(1600), 1);
        assert_eq!(frame_count(1999), 1);
        assert_eq!(frame_count(2000), 2);
    }
}
