use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use jpeg_encoder::{ColorType, Encoder as JpegEncoder, SamplingFactor};
use serde::Serialize;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DEFAULT_CAPTURE_MAX_WIDTH: u32 = 1440;
pub const MAX_CAPTURE_WIDTH: u32 = 1600;
pub const DEFAULT_CAPTURE_JPEG_QUALITY: u8 = 88;
pub const DEFAULT_ZOOM_JPEG_QUALITY: u8 = 90;

// Task 10A: Continuous 1024px JPEG DXGI Frame Ring + 48x48px Pre-Click ROI Guard
pub const DEFAULT_RING_MAX_WIDTH: u32 = 1024;
pub const DEFAULT_RING_JPEG_QUALITY: u8 = 78;
pub const FRAME_RING_CAPACITY: usize = 8;
pub const DEFAULT_ROI_BOX_SIZE: u32 = 48;
pub const DEFAULT_ROI_DRIFT_THRESHOLD_PCT: f32 = 12.0;
const RING_IDLE_KEEPALIVE_MS: u64 = 10_000;

#[derive(Debug, Clone, Serialize)]
pub struct ScreenCaptureResult {
    pub ok: bool,
    pub backend: String,
    pub changed: bool,
    pub hash: String,
    pub width: u32,
    pub height: u32,
    pub screen_width: u32,
    pub screen_height: u32,
    pub origin_x: i32,
    pub origin_y: i32,
    pub mime_type: String,
    pub base64: Option<String>,
    pub byte_size: usize,
    pub capture_ms: u64,
    pub seq: u64,
    pub age_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoiHashResult {
    pub ok: bool,
    pub x: i32,
    pub y: i32,
    pub box_size: u32,
    pub roi_hash: String,
    pub frame_hash: String,
    pub seq: u64,
    pub stale: bool,
    pub diff_pct: f32,
    pub expected_roi_hash: Option<String>,
    pub capture_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SettleResult {
    pub ok: bool,
    pub settled: bool,
    pub changed: bool,
    pub hash: String,
    pub seq: u64,
    pub waited_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FrameRingStats {
    pub active: bool,
    pub seq: u64,
    pub ring_size: usize,
    pub capacity: usize,
    pub last_hash: String,
    pub width: u32,
    pub height: u32,
    pub age_ms: u64,
}

#[allow(dead_code)]
#[derive(Clone)]
struct FrameRingSlot {
    seq: u64,
    captured_at: Instant,
    hash_val: u64,
    hash_hex: String,
    backend: String,
    width: u32,
    height: u32,
    screen_width: u32,
    screen_height: u32,
    origin_x: i32,
    origin_y: i32,
    rgb: Vec<u8>,
    jpeg_base64: String,
    byte_size: usize,
    capture_ms: u64,
}

static LAST_FRAME_HASH: AtomicU64 = AtomicU64::new(0);
static RING_SEQ: AtomicU64 = AtomicU64::new(0);
static RING_SUBSCRIBERS: AtomicUsize = AtomicUsize::new(0);
static RING_EXPLICIT_ACTIVE: AtomicBool = AtomicBool::new(false);
static RING_KEEPALIVE_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
static FRAME_RING: OnceLock<RwLock<VecDeque<FrameRingSlot>>> = OnceLock::new();

// Exact physical DesktopCoordinates of DXGI Output 0 (Per-Monitor DPI V2 physical pixels).
// Keeps `0..999` computer_use normalized coordinates locked 1:1 to the captured monitor rect.
static CAPTURE_ORIGIN_X: AtomicI32 = AtomicI32::new(0);
static CAPTURE_ORIGIN_Y: AtomicI32 = AtomicI32::new(0);
static CAPTURE_PHYS_W: AtomicI32 = AtomicI32::new(0);
static CAPTURE_PHYS_H: AtomicI32 = AtomicI32::new(0);

fn frame_ring_store() -> &'static RwLock<VecDeque<FrameRingSlot>> {
    FRAME_RING.get_or_init(|| RwLock::new(VecDeque::with_capacity(FRAME_RING_CAPACITY)))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn bump_ring_keepalive() {
    let until = now_epoch_ms().saturating_add(RING_IDLE_KEEPALIVE_MS);
    RING_KEEPALIVE_UNTIL_MS.store(until, Ordering::Relaxed);
}

pub fn is_ring_active() -> bool {
    RING_SUBSCRIBERS.load(Ordering::Relaxed) > 0
        || RING_EXPLICIT_ACTIVE.load(Ordering::Relaxed)
        || now_epoch_ms() < RING_KEEPALIVE_UNTIL_MS.load(Ordering::Relaxed)
}

pub fn set_ring_explicit_active(active: bool) -> FrameRingStats {
    RING_EXPLICIT_ACTIVE.store(active, Ordering::SeqCst);
    if active {
        bump_ring_keepalive();
        #[cfg(target_os = "windows")]
        win_capture::wake_capture_worker();
    }
    get_frame_ring_stats()
}

pub struct RingSubscriberGuard;

impl RingSubscriberGuard {
    pub fn enter() -> Self {
        RING_SUBSCRIBERS.fetch_add(1, Ordering::SeqCst);
        bump_ring_keepalive();
        #[cfg(target_os = "windows")]
        win_capture::wake_capture_worker();
        Self
    }
}

impl Drop for RingSubscriberGuard {
    fn drop(&mut self) {
        let _ = RING_SUBSCRIBERS.try_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
            Some(v.saturating_sub(1))
        });
    }
}

pub fn get_frame_ring_stats() -> FrameRingStats {
    let seq = RING_SEQ.load(Ordering::Relaxed);
    let last_hash_val = LAST_FRAME_HASH.load(Ordering::Relaxed);
    let last_hash = if last_hash_val != 0 {
        format!("{last_hash_val:016x}")
    } else {
        String::new()
    };
    if let Ok(guard) = frame_ring_store().read() {
        if let Some(latest) = guard.back() {
            return FrameRingStats {
                active: is_ring_active(),
                seq,
                ring_size: guard.len(),
                capacity: FRAME_RING_CAPACITY,
                last_hash: latest.hash_hex.clone(),
                width: latest.width,
                height: latest.height,
                age_ms: latest.captured_at.elapsed().as_millis() as u64,
            };
        }
        return FrameRingStats {
            active: is_ring_active(),
            seq,
            ring_size: guard.len(),
            capacity: FRAME_RING_CAPACITY,
            last_hash,
            width: 0,
            height: 0,
            age_ms: 0,
        };
    }
    FrameRingStats {
        active: is_ring_active(),
        seq,
        ring_size: 0,
        capacity: FRAME_RING_CAPACITY,
        last_hash,
        width: 0,
        height: 0,
        age_ms: 0,
    }
}

#[allow(dead_code)]
fn push_frame_ring_slot(slot: FrameRingSlot) {
    if let Ok(mut guard) = frame_ring_store().write() {
        while guard.len() >= FRAME_RING_CAPACITY {
            guard.pop_front();
        }
        guard.push_back(slot);
    }
}

pub fn set_primary_capture_rect(left: i32, top: i32, width: i32, height: i32) {
    if width > 0 && height > 0 {
        CAPTURE_ORIGIN_X.store(left, Ordering::SeqCst);
        CAPTURE_ORIGIN_Y.store(top, Ordering::SeqCst);
        CAPTURE_PHYS_W.store(width, Ordering::SeqCst);
        CAPTURE_PHYS_H.store(height, Ordering::SeqCst);
    }
}

/// Returns DXGI Output 0's exact physical `(left, top, width, height)` in virtual-desktop
/// pixels if DXGI/GDI capture has calibrated it, so normalized `0..999` clicks never drift
/// under 125% / 150% / 200% Windows DPI scaling.
pub fn get_primary_capture_rect() -> Option<(i32, i32, i32, i32)> {
    let w = CAPTURE_PHYS_W.load(Ordering::SeqCst);
    let h = CAPTURE_PHYS_H.load(Ordering::SeqCst);
    if w > 0 && h > 0 {
        Some((
            CAPTURE_ORIGIN_X.load(Ordering::SeqCst),
            CAPTURE_ORIGIN_Y.load(Ordering::SeqCst),
            w,
            h,
        ))
    } else {
        None
    }
}

/// Fast 64-bit FNV-1a sampled hash over RGB pixels for sub-millisecond change gating.
pub(crate) fn hash_rgb_sampled(rgb: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    let step = (rgb.len() / 8192).max(1) * 3;
    let mut i = 0;
    while i + 2 < rgb.len() {
        for b in [rgb[i], rgb[i + 1], rgb[i + 2]] {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        i += step;
    }
    hash
}

/// Fast 64-bit quantized FNV-1a hash over a 48×48px RGB ROI patch.
/// Quantizes the lower 3 bits (`& 0xF8`) to ignore 1-bit subpixel/dither jitter while
/// immediately catching any genuine UI shift, toast, or popup covering the click target.
pub(crate) fn hash_roi_rgb(patch: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in patch {
        let q = (b & 0xF8) as u64;
        hash ^= q;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Computes Mean Absolute Difference (MAD) percentage (`0.0..=100.0`) between two equal-sized
/// RGB ROI patches (runs in ~15 microseconds for a 48×48px patch).
pub(crate) fn compare_roi_rgb_diff_pct(a: &[u8], b: &[u8]) -> f32 {
    let len = a.len().min(b.len());
    if len == 0 {
        return 100.0;
    }
    let mut sum: u64 = 0;
    for i in 0..len {
        sum += (a[i] as i32 - b[i] as i32).unsigned_abs() as u64;
    }
    ((sum as f64 / (len as f64 * 255.0)) * 100.0) as f32
}

/// Computes the scaled dimensions `(out_w, out_h)` used by `downsample_bgra_to_rgb`.
pub(crate) fn scaled_dimensions(src_w: u32, src_h: u32, max_width: u32) -> (u32, u32) {
    let clamped_max = if max_width == 0 {
        DEFAULT_CAPTURE_MAX_WIDTH
    } else {
        max_width.clamp(240, MAX_CAPTURE_WIDTH)
    };
    let safe_w = src_w.max(1);
    let safe_h = src_h.max(1);
    let target_w = if safe_w > clamped_max {
        clamped_max
    } else {
        safe_w
    };
    let target_h = (((safe_h as u64) * (target_w as u64) + (safe_w as u64 / 2))
        / (safe_w as u64))
        .max(1) as u32;
    (target_w, target_h)
}

/// Extracts a `box_size × box_size` (default `48×48`) RGB patch centered at normalized
/// `(norm_x, norm_y)` (`0..999`) from an existing RGB image buffer (e.g. a ring slot).
pub(crate) fn extract_rgb_roi_patch(
    rgb: &[u8],
    img_w: u32,
    img_h: u32,
    norm_x: f64,
    norm_y: f64,
    box_size: u32,
) -> Vec<u8> {
    if img_w == 0 || img_h == 0 || rgb.is_empty() {
        return Vec::new();
    }
    let bs = box_size.clamp(8, 128);
    let bw = bs.min(img_w);
    let bh = bs.min(img_h);
    let cx = ((norm_x.clamp(0.0, 999.0) / 999.0) * (img_w.saturating_sub(1) as f64)).round() as i32;
    let cy = ((norm_y.clamp(0.0, 999.0) / 999.0) * (img_h.saturating_sub(1) as f64)).round() as i32;
    let x0 = (cx - (bw as i32 / 2)).clamp(0, (img_w as i32 - bw as i32).max(0)) as u32;
    let y0 = (cy - (bh as i32 / 2)).clamp(0, (img_h as i32 - bh as i32).max(0)) as u32;

    let mut out = vec![0u8; (bw as usize) * (bh as usize) * 3];
    let row_bytes = (img_w as usize) * 3;
    let copy_bytes = (bw as usize) * 3;
    for dy in 0..bh as usize {
        let src_off = ((y0 as usize) + dy) * row_bytes + (x0 as usize) * 3;
        let dst_off = dy * copy_bytes;
        if src_off + copy_bytes <= rgb.len() {
            out[dst_off..dst_off + copy_bytes].copy_from_slice(&rgb[src_off..src_off + copy_bytes]);
        }
    }
    out
}

/// Extracts ONLY the `box_size × box_size` (default `48×48`) RGB patch directly from a full-res
/// BGRA frame using the EXACT same 16.16 fixed-point bilinear mapping as `downsample_bgra_to_rgb`
/// at `scale_max_w` (default `1024px`). Runs in < 0.05 ms (2,304 pixels instead of 2M pixels) and
/// produces bit-for-bit identical bytes to `extract_rgb_roi_patch` on a `1024px` ring frame!
pub(crate) fn extract_bgra_roi_patch_at_scale(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    scale_max_w: u32,
    norm_x: f64,
    norm_y: f64,
    box_size: u32,
) -> Vec<u8> {
    if src_w == 0 || src_h == 0 || bgra.is_empty() {
        return Vec::new();
    }
    let (target_w, target_h) = scaled_dimensions(src_w, src_h, scale_max_w);
    let bs = box_size.clamp(8, 128);
    let bw = bs.min(target_w);
    let bh = bs.min(target_h);
    let cx =
        ((norm_x.clamp(0.0, 999.0) / 999.0) * (target_w.saturating_sub(1) as f64)).round() as i32;
    let cy =
        ((norm_y.clamp(0.0, 999.0) / 999.0) * (target_h.saturating_sub(1) as f64)).round() as i32;
    let x0 = (cx - (bw as i32 / 2)).clamp(0, (target_w as i32 - bw as i32).max(0)) as u32;
    let y0 = (cy - (bh as i32 / 2)).clamp(0, (target_h as i32 - bh as i32).max(0)) as u32;

    let mut out = vec![0u8; (bw as usize) * (bh as usize) * 3];
    let bgra_len = bgra.len();

    if target_w == src_w && target_h == src_h {
        let mut dst = 0usize;
        for dy in 0..bh as usize {
            let row = (y0 as usize + dy) * stride;
            for dx in 0..bw as usize {
                let px = row + (x0 as usize + dx) * 4;
                if px + 2 < bgra_len {
                    out[dst] = bgra[px + 2];
                    out[dst + 1] = bgra[px + 1];
                    out[dst + 2] = bgra[px];
                }
                dst += 3;
            }
        }
        return out;
    }

    let max_sx = src_w.saturating_sub(1) as usize;
    let max_sy = src_h.saturating_sub(1) as usize;
    let step_x: u64 = ((src_w as u64) << 16) / (target_w.max(1) as u64);
    let step_y: u64 = ((src_h as u64) << 16) / (target_h.max(1) as u64);
    let start_x_fp: u64 = (step_x >> 1).saturating_sub(32768);
    let start_y_fp: u64 = (step_y >> 1).saturating_sub(32768);

    let mut dst = 0usize;
    for dy in 0..bh as u64 {
        let acc_y = start_y_fp + ((y0 as u64) + dy) * step_y;
        let sy0 = ((acc_y >> 16) as usize).min(max_sy);
        let sy1 = (sy0 + 1).min(max_sy);
        let fy = ((acc_y >> 8) & 0xFF) as u32;
        let inv_fy = 256 - fy;
        let row0 = sy0 * stride;
        let row1 = sy1 * stride;

        for dx in 0..bw as u64 {
            let acc_x = start_x_fp + ((x0 as u64) + dx) * step_x;
            let sx0 = ((acc_x >> 16) as usize).min(max_sx);
            let sx1 = (sx0 + 1).min(max_sx);
            let fx = ((acc_x >> 8) & 0xFF) as u32;
            let inv_fx = 256 - fx;

            let p00 = row0 + sx0 * 4;
            let p10 = row0 + sx1 * 4;
            let p01 = row1 + sx0 * 4;
            let p11 = row1 + sx1 * 4;

            if p11 + 2 < bgra_len && p00 + 2 < bgra_len && p10 + 2 < bgra_len && p01 + 2 < bgra_len
            {
                let w00 = inv_fx * inv_fy;
                let w10 = fx * inv_fy;
                let w01 = inv_fx * fy;
                let w11 = fx * fy;

                let r = (bgra[p00 + 2] as u32 * w00
                    + bgra[p10 + 2] as u32 * w10
                    + bgra[p01 + 2] as u32 * w01
                    + bgra[p11 + 2] as u32 * w11
                    + 32768)
                    >> 16;
                let g = (bgra[p00 + 1] as u32 * w00
                    + bgra[p10 + 1] as u32 * w10
                    + bgra[p01 + 1] as u32 * w01
                    + bgra[p11 + 1] as u32 * w11
                    + 32768)
                    >> 16;
                let b = (bgra[p00] as u32 * w00
                    + bgra[p10] as u32 * w10
                    + bgra[p01] as u32 * w01
                    + bgra[p11] as u32 * w11
                    + 32768)
                    >> 16;

                out[dst] = r as u8;
                out[dst + 1] = g as u8;
                out[dst + 2] = b as u8;
            }
            dst += 3;
        }
    }
    out
}

pub(crate) fn encode_rgb_to_jpeg_base64(
    rgb: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<(String, usize), String> {
    let q = quality.clamp(50, 95);
    let mut out = Vec::with_capacity(((width * height) / 6).max(16384) as usize);
    let mut encoder = JpegEncoder::new(&mut out, q);
    // High-res / zoom captures (>= 85 quality) use 4:4:4 chroma for razor-sharp ClearType text;
    // fast 1024px streaming ring frames (q <= 84) use 4:2:0 for ~2x smaller payloads (~40-65 KB)
    // and ~1.6x faster encoding!
    if q >= 85 {
        encoder.set_sampling_factor(SamplingFactor::R_4_4_4);
    } else {
        encoder.set_sampling_factor(SamplingFactor::R_4_2_0);
    }
    encoder
        .encode(rgb, width as u16, height as u16, ColorType::Rgb)
        .map_err(|e| format!("JPEG encode error: {e}"))?;
    let byte_size = out.len();
    Ok((BASE64.encode(&out), byte_size))
}

/// Fast lossless PNG encoder required by Google Interactions API native `computer_use`
/// (`function_result` requires `mime_type: "image/png"`). Uses `Compression::Fast` +
/// `Filter::Sub` for crisp ClearType UI text in ~20–35 ms!
pub(crate) fn encode_rgb_to_png_base64(
    rgb: &[u8],
    width: u32,
    height: u32,
) -> Result<(String, usize), String> {
    let mut out = Vec::with_capacity(((width * height) / 4).max(32768) as usize);
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_filter(png::Filter::Sub);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("PNG header error: {e}"))?;
        writer
            .write_image_data(rgb)
            .map_err(|e| format!("PNG encode error: {e}"))?;
    }
    let byte_size = out.len();
    Ok((BASE64.encode(&out), byte_size))
}

/// Razor-sharp 2x2 bilinear fixed-point BGRA -> RGB downsampler (no floating-point division in
/// inner loop; exact 1:1 passthrough when no downscaling is needed). Eliminates nearest-neighbor
/// text shimmering so tiny UI labels & ClearType text stay crystal-clear at 1024px–1600px.
pub(crate) fn downsample_bgra_to_rgb(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    max_width: u32,
    rgb_out: &mut Vec<u8>,
) -> (u32, u32) {
    downsample_bgra_crop_to_rgb(
        bgra,
        src_w,
        src_h,
        stride,
        0,
        0,
        src_w,
        src_h,
        max_width,
        rgb_out,
    )
}

/// Crops a pixel rectangle `(crop_x, crop_y, crop_w, crop_h)` from a full-res BGRA buffer
/// and scales to `<= max_width` RGB via 2x2 bilinear interpolation (up to 1600px).
pub(crate) fn downsample_bgra_crop_to_rgb(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    crop_x: u32,
    crop_y: u32,
    crop_w: u32,
    crop_h: u32,
    max_width: u32,
    rgb_out: &mut Vec<u8>,
) -> (u32, u32) {
    let clamped_x = crop_x.min(src_w.saturating_sub(1));
    let clamped_y = crop_y.min(src_h.saturating_sub(1));
    let safe_w = crop_w.max(1).min(src_w.saturating_sub(clamped_x).max(1));
    let safe_h = crop_h.max(1).min(src_h.saturating_sub(clamped_y).max(1));

    let (target_w, target_h) = scaled_dimensions(safe_w, safe_h, max_width);
    let needed = (target_w as usize) * (target_h as usize) * 3;
    rgb_out.resize(needed, 0);

    let bgra_len = bgra.len();

    // Fast 1:1 direct BGRA -> RGB copy when crop fits without downscaling (zero blur!)
    if target_w == safe_w && target_h == safe_h {
        let mut dst = 0usize;
        for ty in 0..target_h as usize {
            let row = (clamped_y as usize + ty) * stride;
            for tx in 0..target_w as usize {
                let px = row + (clamped_x as usize + tx) * 4;
                if px + 2 < bgra_len {
                    rgb_out[dst] = bgra[px + 2];
                    rgb_out[dst + 1] = bgra[px + 1];
                    rgb_out[dst + 2] = bgra[px];
                }
                dst += 3;
            }
        }
        return (target_w, target_h);
    }

    // 16.16 fixed-point 2x2 bilinear interpolation centered on pixel texels
    let max_sx = (clamped_x + safe_w)
        .saturating_sub(1)
        .min(src_w.saturating_sub(1)) as usize;
    let max_sy = (clamped_y + safe_h)
        .saturating_sub(1)
        .min(src_h.saturating_sub(1)) as usize;
    let step_x: u64 = ((safe_w as u64) << 16) / (target_w.max(1) as u64);
    let step_y: u64 = ((safe_h as u64) << 16) / (target_h.max(1) as u64);
    let start_x_fp: u64 = ((clamped_x as u64) << 16) + (step_x >> 1).saturating_sub(32768);
    let start_y_fp: u64 = ((clamped_y as u64) << 16) + (step_y >> 1).saturating_sub(32768);

    let mut dst = 0usize;
    let mut acc_y = start_y_fp;
    for _ty in 0..target_h {
        let sy0 = ((acc_y >> 16) as usize).min(max_sy);
        let sy1 = (sy0 + 1).min(max_sy);
        let fy = ((acc_y >> 8) & 0xFF) as u32;
        let inv_fy = 256 - fy;
        acc_y += step_y;

        let row0 = sy0 * stride;
        let row1 = sy1 * stride;
        let mut acc_x = start_x_fp;

        for _tx in 0..target_w {
            let sx0 = ((acc_x >> 16) as usize).min(max_sx);
            let sx1 = (sx0 + 1).min(max_sx);
            let fx = ((acc_x >> 8) & 0xFF) as u32;
            let inv_fx = 256 - fx;
            acc_x += step_x;

            let p00 = row0 + sx0 * 4;
            let p10 = row0 + sx1 * 4;
            let p01 = row1 + sx0 * 4;
            let p11 = row1 + sx1 * 4;

            if p11 + 2 < bgra_len && p00 + 2 < bgra_len && p10 + 2 < bgra_len && p01 + 2 < bgra_len
            {
                let w00 = inv_fx * inv_fy;
                let w10 = fx * inv_fy;
                let w01 = inv_fx * fy;
                let w11 = fx * fy;

                let r = (bgra[p00 + 2] as u32 * w00
                    + bgra[p10 + 2] as u32 * w10
                    + bgra[p01 + 2] as u32 * w01
                    + bgra[p11 + 2] as u32 * w11
                    + 32768)
                    >> 16;
                let g = (bgra[p00 + 1] as u32 * w00
                    + bgra[p10 + 1] as u32 * w10
                    + bgra[p01 + 1] as u32 * w01
                    + bgra[p11 + 1] as u32 * w11
                    + 32768)
                    >> 16;
                let b = (bgra[p00] as u32 * w00
                    + bgra[p10] as u32 * w10
                    + bgra[p01] as u32 * w01
                    + bgra[p11] as u32 * w11
                    + 32768)
                    >> 16;

                rgb_out[dst] = r as u8;
                rgb_out[dst + 1] = g as u8;
                rgb_out[dst + 2] = b as u8;
            }
            dst += 3;
        }
    }
    (target_w, target_h)
}

#[cfg(target_os = "windows")]
mod win_capture {
    use super::*;
    use std::sync::{mpsc, OnceLock};
    use windows::core::Interface;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
    use windows::Win32::Graphics::Dxgi::*;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    enum CaptureCommand {
        Capture {
            max_width: u32,
            force_return: bool,
            quality: Option<u8>,
            as_png: bool,
            crop_norm: Option<[f64; 4]>,
            reply: mpsc::SyncSender<ScreenCaptureResult>,
        },
        RingLatest {
            max_width: u32,
            force_return: bool,
            quality: Option<u8>,
            reply: mpsc::SyncSender<ScreenCaptureResult>,
        },
        CheckRoi {
            norm_x: f64,
            norm_y: f64,
            box_size: u32,
            source_frame_seq: Option<u64>,
            expected_roi_hash: Option<String>,
            max_diff_pct: f32,
            reply: mpsc::SyncSender<RoiHashResult>,
        },
        ProbeHash {
            reply: mpsc::SyncSender<(String, u64, bool)>,
        },
        Wake,
    }

    struct PersistentDxgi {
        device: ID3D11Device,
        context: ID3D11DeviceContext,
        duplication: IDXGIOutputDuplication,
        staging: Option<ID3D11Texture2D>,
        staging_w: u32,
        staging_h: u32,
        origin_x: i32,
        origin_y: i32,
    }

    struct PersistentCaptureWorker {
        dxgi: Option<PersistentDxgi>,
        dxgi_disabled: bool,
        last_bgra: Vec<u8>,
        last_w: u32,
        last_h: u32,
        last_origin_x: i32,
        last_origin_y: i32,
        last_stride: usize,
        last_backend: String,
        rgb_scratch: Vec<u8>,
        gdi_buf: Vec<u8>,
    }

    enum DxgiGrabOutcome {
        FreshFrame,
        NoChange,
        ResetAndFallback,
    }

    impl PersistentDxgi {
        fn create() -> Result<Self, String> {
            unsafe {
                let mut device: Option<ID3D11Device> = None;
                let mut context: Option<ID3D11DeviceContext> = None;
                D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_HARDWARE,
                    windows::Win32::Foundation::HMODULE::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                )
                .map_err(|e| format!("D3D11CreateDevice failed: {e}"))?;

                let device = device.ok_or("No D3D11 device")?;
                let context = context.ok_or("No D3D11 context")?;
                let dxgi_device: IDXGIDevice = device
                    .cast()
                    .map_err(|e| format!("IDXGIDevice cast failed: {e}"))?;
                let adapter: IDXGIAdapter = dxgi_device
                    .GetAdapter()
                    .map_err(|e| format!("GetAdapter failed: {e}"))?;
                let output: IDXGIOutput = adapter
                    .EnumOutputs(0)
                    .map_err(|e| format!("EnumOutputs(0) failed: {e}"))?;

                // Calibrate exact DXGI Output 0 physical desktop rect (Per-Monitor DPI V2 exact!)
                let mut origin_x = 0i32;
                let mut origin_y = 0i32;
                if let Ok(desc) = output.GetDesc() {
                    let r = desc.DesktopCoordinates;
                    let rw = (r.right - r.left).max(1);
                    let rh = (r.bottom - r.top).max(1);
                    origin_x = r.left;
                    origin_y = r.top;
                    set_primary_capture_rect(r.left, r.top, rw, rh);
                }

                let output1: IDXGIOutput1 = output
                    .cast()
                    .map_err(|e| format!("IDXGIOutput1 cast failed: {e}"))?;
                let duplication: IDXGIOutputDuplication = output1
                    .DuplicateOutput(&device)
                    .map_err(|e| format!("DuplicateOutput failed: {e}"))?;

                Ok(Self {
                    device,
                    context,
                    duplication,
                    staging: None,
                    staging_w: 0,
                    staging_h: 0,
                    origin_x,
                    origin_y,
                })
            }
        }

        fn ensure_staging(&mut self, desc: &D3D11_TEXTURE2D_DESC) -> Result<ID3D11Texture2D, String> {
            if let Some(ref existing) = self.staging {
                if self.staging_w == desc.Width && self.staging_h == desc.Height {
                    return Ok(existing.clone());
                }
            }
            let mut staging_desc = *desc;
            staging_desc.Usage = D3D11_USAGE_STAGING;
            staging_desc.BindFlags = 0;
            staging_desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            staging_desc.MiscFlags = 0;

            let mut staging: Option<ID3D11Texture2D> = None;
            unsafe {
                self.device
                    .CreateTexture2D(&staging_desc, None, Some(&mut staging))
                    .map_err(|e| format!("CreateTexture2D staging failed: {e}"))?;
            }
            let tex = staging.ok_or("Staging texture null")?;
            self.staging = Some(tex.clone());
            self.staging_w = desc.Width;
            self.staging_h = desc.Height;
            Ok(tex)
        }

        fn grab_into(
            &mut self,
            timeout_ms: u32,
            out_bgra: &mut Vec<u8>,
            out_w: &mut u32,
            out_h: &mut u32,
            out_stride: &mut usize,
        ) -> DxgiGrabOutcome {
            unsafe {
                let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
                let mut resource: Option<IDXGIResource> = None;

                match self
                    .duplication
                    .AcquireNextFrame(timeout_ms, &mut frame_info, &mut resource)
                {
                    Ok(()) => {}
                    Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                        return DxgiGrabOutcome::NoChange;
                    }
                    Err(_) => {
                        return DxgiGrabOutcome::ResetAndFallback;
                    }
                }

                // Initial duplication compose before desktop updates can have LastPresentTime == 0.
                if frame_info.LastPresentTime == 0 {
                    let _ = self.duplication.ReleaseFrame();
                    return DxgiGrabOutcome::NoChange;
                }

                let tex: ID3D11Texture2D = match resource.and_then(|r| r.cast().ok()) {
                    Some(t) => t,
                    None => {
                        let _ = self.duplication.ReleaseFrame();
                        return DxgiGrabOutcome::ResetAndFallback;
                    }
                };

                let mut desc = D3D11_TEXTURE2D_DESC::default();
                tex.GetDesc(&mut desc);
                if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
                    let _ = self.duplication.ReleaseFrame();
                    return DxgiGrabOutcome::ResetAndFallback;
                }

                let staging = match self.ensure_staging(&desc) {
                    Ok(s) => s,
                    Err(_) => {
                        let _ = self.duplication.ReleaseFrame();
                        return DxgiGrabOutcome::ResetAndFallback;
                    }
                };

                self.context.CopyResource(&staging, &tex);

                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                if self
                    .context
                    .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                    .is_err()
                {
                    let _ = self.duplication.ReleaseFrame();
                    return DxgiGrabOutcome::ResetAndFallback;
                }

                let stride = mapped.RowPitch as usize;
                let height = desc.Height;
                let width = desc.Width;
                let total = stride * (height as usize);
                let slice = std::slice::from_raw_parts(mapped.pData as *const u8, total);

                // Quick non-black check before accepting first frame
                let mut has_non_black = false;
                let sample_step = (slice.len() / 1024).max(4) & !3;
                let mut idx = 0;
                while idx + 2 < slice.len() {
                    if slice[idx] != 0 || slice[idx + 1] != 0 || slice[idx + 2] != 0 {
                        has_non_black = true;
                        break;
                    }
                    idx += sample_step;
                }

                if has_non_black {
                    out_bgra.resize(total, 0);
                    out_bgra.copy_from_slice(slice);
                    *out_w = width;
                    *out_h = height;
                    *out_stride = stride;
                }

                self.context.Unmap(&staging, 0);
                let _ = self.duplication.ReleaseFrame();

                if has_non_black {
                    DxgiGrabOutcome::FreshFrame
                } else {
                    DxgiGrabOutcome::NoChange
                }
            }
        }
    }

    impl PersistentCaptureWorker {
        fn new() -> Self {
            let dxgi = PersistentDxgi::create().ok();
            let dxgi_disabled = dxgi.is_none();
            let (ox, oy) = dxgi.as_ref().map(|d| (d.origin_x, d.origin_y)).unwrap_or((0, 0));
            Self {
                dxgi,
                dxgi_disabled,
                last_bgra: Vec::new(),
                last_w: 0,
                last_h: 0,
                last_origin_x: ox,
                last_origin_y: oy,
                last_stride: 0,
                last_backend: "dxgi_persistent".into(),
                rgb_scratch: Vec::new(),
                gdi_buf: Vec::new(),
            }
        }

        /// Fast GDI BitBlt fallback with reused buffer (no 10MB alloc per frame).
        fn gdi_bitblt_into(&mut self) -> Result<(), String> {
            unsafe {
                let width = GetSystemMetrics(SM_CXSCREEN).max(1) as u32;
                let height = GetSystemMetrics(SM_CYSCREEN).max(1) as u32;

                let screen_dc = GetDC(None);
                if screen_dc.is_invalid() {
                    return Err("GetDC(NULL) failed".into());
                }
                let mem_dc = CreateCompatibleDC(Some(screen_dc));
                if mem_dc.is_invalid() {
                    ReleaseDC(None, screen_dc);
                    return Err("CreateCompatibleDC failed".into());
                }
                let bitmap = CreateCompatibleBitmap(screen_dc, width as i32, height as i32);
                if bitmap.is_invalid() {
                    let _ = DeleteDC(mem_dc);
                    ReleaseDC(None, screen_dc);
                    return Err("CreateCompatibleBitmap failed".into());
                }
                let old = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
                let bitblt_res = BitBlt(
                    mem_dc,
                    0,
                    0,
                    width as i32,
                    height as i32,
                    Some(screen_dc),
                    0,
                    0,
                    SRCCOPY,
                );

                let mut bmi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: width as i32,
                        biHeight: -(height as i32), // top-down DIB
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };

                let stride = (width as usize) * 4;
                let total = stride * (height as usize);
                self.gdi_buf.resize(total, 0);
                let rows = if bitblt_res.is_ok() {
                    GetDIBits(
                        mem_dc,
                        bitmap,
                        0,
                        height,
                        Some(self.gdi_buf.as_mut_ptr() as *mut core::ffi::c_void),
                        &mut bmi,
                        DIB_RGB_COLORS,
                    )
                } else {
                    0
                };

                SelectObject(mem_dc, old);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                let _ = DeleteDC(mem_dc);
                ReleaseDC(None, screen_dc);

                if rows == 0 {
                    return Err("GetDIBits returned 0 rows".into());
                }
                self.last_bgra.resize(total, 0);
                self.last_bgra.copy_from_slice(&self.gdi_buf);
                self.last_w = width;
                self.last_h = height;
                self.last_origin_x = 0;
                self.last_origin_y = 0;
                self.last_stride = stride;
                self.last_backend = "gdi_bitblt".into();
                set_primary_capture_rect(0, 0, width as i32, height as i32);
                Ok(())
            }
        }

        /// Polls DXGI non-blockingly (or initializes / falls back to GDI if no frame cached yet).
        /// Returns `Ok(true)` if a brand-new desktop frame was acquired into `self.last_bgra`.
        fn poll_live_bgra(&mut self, allow_gdi_refresh: bool) -> Result<bool, String> {
            let mut acquired_fresh_dxgi = false;

            if self.dxgi.is_none() && !self.dxgi_disabled {
                if let Ok(session) = PersistentDxgi::create() {
                    self.last_origin_x = session.origin_x;
                    self.last_origin_y = session.origin_y;
                    self.dxgi = Some(session);
                } else {
                    self.dxgi_disabled = true;
                }
            }

            if let Some(ref mut dxgi) = self.dxgi {
                let timeout = if self.last_bgra.is_empty() { 16 } else { 0 };
                match dxgi.grab_into(
                    timeout,
                    &mut self.last_bgra,
                    &mut self.last_w,
                    &mut self.last_h,
                    &mut self.last_stride,
                ) {
                    DxgiGrabOutcome::FreshFrame => {
                        acquired_fresh_dxgi = true;
                        self.last_origin_x = dxgi.origin_x;
                        self.last_origin_y = dxgi.origin_y;
                        self.last_backend = "dxgi_persistent".into();
                        set_primary_capture_rect(
                            dxgi.origin_x,
                            dxgi.origin_y,
                            self.last_w as i32,
                            self.last_h as i32,
                        );
                    }
                    DxgiGrabOutcome::NoChange => {}
                    DxgiGrabOutcome::ResetAndFallback => {
                        self.dxgi = None;
                    }
                }
            }

            if !acquired_fresh_dxgi
                && (self.last_bgra.is_empty() || (allow_gdi_refresh && self.dxgi.is_none()))
            {
                self.gdi_bitblt_into()?;
                return Ok(true);
            }

            Ok(acquired_fresh_dxgi)
        }

        /// Encodes `self.last_bgra` into a 1024px q=78 ring slot and pushes it to `FRAME_RING`.
        fn commit_ring_slot(
            &mut self,
            max_width: u32,
            quality: u8,
            started: Instant,
        ) -> Result<(FrameRingSlot, bool), String> {
            let (out_w, out_h) = downsample_bgra_to_rgb(
                &self.last_bgra,
                self.last_w,
                self.last_h,
                self.last_stride,
                max_width,
                &mut self.rgb_scratch,
            );
            let hash_val = hash_rgb_sampled(&self.rgb_scratch);
            let prev = LAST_FRAME_HASH.swap(hash_val, Ordering::SeqCst);
            let changed = prev != hash_val || prev == 0;
            let hash_hex = format!("{hash_val:016x}");
            let (jpeg_base64, byte_size) =
                encode_rgb_to_jpeg_base64(&self.rgb_scratch, out_w, out_h, quality)?;
            let seq = RING_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
            let slot = FrameRingSlot {
                seq,
                captured_at: Instant::now(),
                hash_val,
                hash_hex,
                backend: format!("{}_ring", self.last_backend),
                width: out_w,
                height: out_h,
                screen_width: self.last_w,
                screen_height: self.last_h,
                origin_x: self.last_origin_x,
                origin_y: self.last_origin_y,
                rgb: self.rgb_scratch.clone(),
                jpeg_base64,
                byte_size,
                capture_ms: started.elapsed().as_millis() as u64,
            };
            push_frame_ring_slot(slot.clone());
            Ok((slot, changed))
        }

        /// Background continuous pump tick (~30 Hz while ring is active):
        /// Returns in < 0.1 ms on NoChange (zero GPU copy, zero JPEG encode!).
        fn pump_ring_tick(&mut self) {
            let started = Instant::now();
            let ring_empty = frame_ring_store()
                .read()
                .map(|g| g.is_empty())
                .unwrap_or(true);
            let fresh = match self.poll_live_bgra(ring_empty) {
                Ok(f) => f,
                Err(_) => return,
            };
            if !fresh && !ring_empty {
                return;
            }
            if self.last_bgra.is_empty() {
                return;
            }
            let _ = self.commit_ring_slot(
                DEFAULT_RING_MAX_WIDTH,
                DEFAULT_RING_JPEG_QUALITY,
                started,
            );
        }

        /// Ultra-fast ring read: returns the cached 1024px q=78 JPEG in < 1 ms if the desktop
        /// hasn't repainted since the last pump tick, or encodes & pushes a fresh slot in ~9 ms!
        fn capture_ring_latest(
            &mut self,
            max_width: u32,
            force_return: bool,
            quality: Option<u8>,
        ) -> ScreenCaptureResult {
            let start = Instant::now();
            let target_max_w = if max_width == 0 {
                DEFAULT_RING_MAX_WIDTH
            } else {
                max_width.clamp(240, MAX_CAPTURE_WIDTH)
            };
            let target_q = quality.unwrap_or(DEFAULT_RING_JPEG_QUALITY);
            if target_max_w != DEFAULT_RING_MAX_WIDTH {
                return self.capture(target_max_w, force_return, Some(target_q), false, None);
            }

            let fresh = match self.poll_live_bgra(true) {
                Ok(f) => f,
                Err(err) => {
                    return ScreenCaptureResult {
                        ok: false,
                        backend: "dxgi_ring".into(),
                        changed: false,
                        hash: String::new(),
                        width: 0,
                        height: 0,
                        screen_width: 0,
                        screen_height: 0,
                        origin_x: 0,
                        origin_y: 0,
                        mime_type: "image/jpeg".into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        seq: RING_SEQ.load(Ordering::Relaxed),
                        age_ms: 0,
                        error: Some(err),
                    };
                }
            };

            if !fresh {
                if let Ok(guard) = frame_ring_store().read() {
                    if let Some(latest) = guard.back() {
                        if latest.width <= target_max_w
                            && (target_max_w == DEFAULT_RING_MAX_WIDTH
                                || latest.width == target_max_w)
                        {
                            return ScreenCaptureResult {
                                ok: true,
                                backend: latest.backend.clone(),
                                changed: false,
                                hash: latest.hash_hex.clone(),
                                width: latest.width,
                                height: latest.height,
                                screen_width: latest.screen_width,
                                screen_height: latest.screen_height,
                                origin_x: latest.origin_x,
                                origin_y: latest.origin_y,
                                mime_type: "image/jpeg".into(),
                                base64: if force_return {
                                    Some(latest.jpeg_base64.clone())
                                } else {
                                    None
                                },
                                byte_size: if force_return { latest.byte_size } else { 0 },
                                capture_ms: start.elapsed().as_millis() as u64,
                                seq: latest.seq,
                                age_ms: latest.captured_at.elapsed().as_millis() as u64,
                                error: None,
                            };
                        }
                    }
                }
            }

            match self.commit_ring_slot(target_max_w, target_q, start) {
                Ok((slot, changed)) => ScreenCaptureResult {
                    ok: true,
                    backend: slot.backend,
                    changed,
                    hash: slot.hash_hex,
                    width: slot.width,
                    height: slot.height,
                    screen_width: slot.screen_width,
                    screen_height: slot.screen_height,
                    origin_x: slot.origin_x,
                    origin_y: slot.origin_y,
                    mime_type: "image/jpeg".into(),
                    base64: if changed || force_return {
                        Some(slot.jpeg_base64)
                    } else {
                        None
                    },
                    byte_size: if changed || force_return {
                        slot.byte_size
                    } else {
                        0
                    },
                    capture_ms: start.elapsed().as_millis() as u64,
                    seq: slot.seq,
                    age_ms: 0,
                    error: None,
                },
                Err(err) => ScreenCaptureResult {
                    ok: false,
                    backend: "dxgi_ring".into(),
                    changed: false,
                    hash: String::new(),
                    width: 0,
                    height: 0,
                    screen_width: self.last_w,
                    screen_height: self.last_h,
                    origin_x: self.last_origin_x,
                    origin_y: self.last_origin_y,
                    mime_type: "image/jpeg".into(),
                    base64: None,
                    byte_size: 0,
                    capture_ms: start.elapsed().as_millis() as u64,
                    seq: RING_SEQ.load(Ordering::Relaxed),
                    age_ms: 0,
                    error: Some(err),
                },
            }
        }

        /// Ultra-fast 0 ms DXGI hash probe (no JPEG/PNG encode — used by native `/capture/settle`).
        fn probe_hash(&mut self) -> (String, u64, bool) {
            let fresh = self.poll_live_bgra(true).unwrap_or(false);
            if !fresh {
                let prev = LAST_FRAME_HASH.load(Ordering::SeqCst);
                let seq = RING_SEQ.load(Ordering::Relaxed);
                if prev != 0 {
                    return (format!("{prev:016x}"), seq, false);
                }
            }
            if self.last_bgra.is_empty() {
                return (String::new(), RING_SEQ.load(Ordering::Relaxed), false);
            }
            let (_w, _h) = downsample_bgra_to_rgb(
                &self.last_bgra,
                self.last_w,
                self.last_h,
                self.last_stride,
                480,
                &mut self.rgb_scratch,
            );
            let hash_val = hash_rgb_sampled(&self.rgb_scratch);
            let prev = LAST_FRAME_HASH.swap(hash_val, Ordering::SeqCst);
            let changed = prev != hash_val || prev == 0;
            let seq = RING_SEQ.load(Ordering::Relaxed);
            (format!("{hash_val:016x}"), seq, changed)
        }

        /// 6 ms 48×48px Pre-Click ROI Guard:
        /// Polls live DXGI frame (< 5 ms), extracts ONLY the 48×48px patch around `(norm_x, norm_y)`
        /// (< 0.05 ms), and compares against `source_frame_seq` in the ring and/or `expected_roi_hash`.
        fn check_roi(
            &mut self,
            norm_x: f64,
            norm_y: f64,
            box_size: u32,
            source_frame_seq: Option<u64>,
            expected_roi_hash: Option<String>,
            max_diff_pct: f32,
        ) -> RoiHashResult {
            let start = Instant::now();
            let bs = box_size.clamp(8, 128);
            if let Err(err) = self.poll_live_bgra(true) {
                return RoiHashResult {
                    ok: false,
                    x: norm_x.round() as i32,
                    y: norm_y.round() as i32,
                    box_size: bs,
                    roi_hash: String::new(),
                    frame_hash: String::new(),
                    seq: RING_SEQ.load(Ordering::Relaxed),
                    stale: false,
                    diff_pct: 0.0,
                    expected_roi_hash,
                    capture_ms: start.elapsed().as_millis() as u64,
                    error: Some(err),
                };
            }

            let live_patch = extract_bgra_roi_patch_at_scale(
                &self.last_bgra,
                self.last_w,
                self.last_h,
                self.last_stride,
                DEFAULT_RING_MAX_WIDTH,
                norm_x,
                norm_y,
                bs,
            );
            let live_roi_hash = format!("{:016x}", hash_roi_rgb(&live_patch));
            let frame_hash_val = LAST_FRAME_HASH.load(Ordering::Relaxed);
            let frame_hash = if frame_hash_val != 0 {
                format!("{frame_hash_val:016x}")
            } else {
                String::new()
            };
            let current_seq = RING_SEQ.load(Ordering::Relaxed);

            let mut stale = false;
            let mut diff_pct: f32 = 0.0;
            let mut resolved_expected = expected_roi_hash.clone();
            let mut compared_slot = false;

            if let Some(target_seq) = source_frame_seq {
                if let Ok(guard) = frame_ring_store().read() {
                    if let Some(slot) = guard.iter().find(|s| s.seq == target_seq) {
                        let hist_patch = extract_rgb_roi_patch(
                            &slot.rgb,
                            slot.width,
                            slot.height,
                            norm_x,
                            norm_y,
                            bs,
                        );
                        if !hist_patch.is_empty() && hist_patch.len() == live_patch.len() {
                            compared_slot = true;
                            let hist_hash = format!("{:016x}", hash_roi_rgb(&hist_patch));
                            if resolved_expected.is_none() {
                                resolved_expected = Some(hist_hash);
                            }
                            diff_pct = compare_roi_rgb_diff_pct(&hist_patch, &live_patch);
                            if diff_pct > max_diff_pct {
                                stale = true;
                            }
                        }
                    }
                }
            }

            if let Some(ref exp) = expected_roi_hash {
                if !exp.is_empty() && !exp.eq_ignore_ascii_case(&live_roi_hash) {
                    if !compared_slot {
                        // Caller passed an explicit hash without a ring slot -> hash mismatch means stale
                        stale = true;
                        diff_pct = 100.0;
                    } else if diff_pct > (max_diff_pct * 0.5).max(3.0) {
                        stale = true;
                    }
                }
            }

            RoiHashResult {
                ok: true,
                x: norm_x.round() as i32,
                y: norm_y.round() as i32,
                box_size: bs,
                roi_hash: live_roi_hash,
                frame_hash,
                seq: current_seq,
                stale,
                diff_pct,
                expected_roi_hash: resolved_expected,
                capture_ms: start.elapsed().as_millis() as u64,
                error: None,
            }
        }

        fn capture(
            &mut self,
            max_width: u32,
            force_return: bool,
            quality: Option<u8>,
            as_png: bool,
            crop_norm: Option<[f64; 4]>,
        ) -> ScreenCaptureResult {
            let start = Instant::now();
            let force_effective = force_return || crop_norm.is_some();

            let acquired_fresh_dxgi = match self.poll_live_bgra(true) {
                Ok(f) => f,
                Err(err) => {
                    return ScreenCaptureResult {
                        ok: false,
                        backend: "gdi_bitblt".into(),
                        changed: false,
                        hash: String::new(),
                        width: 0,
                        height: 0,
                        screen_width: 0,
                        screen_height: 0,
                        origin_x: 0,
                        origin_y: 0,
                        mime_type: if as_png { "image/png" } else { "image/jpeg" }.into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        seq: RING_SEQ.load(Ordering::Relaxed),
                        age_ms: 0,
                        error: Some(err),
                    };
                }
            };

            // Fast unchanged short-circuit when DXGI reported NoChange and caller doesn't force return
            if !acquired_fresh_dxgi && !self.last_bgra.is_empty() && !force_effective {
                let prev_hash = LAST_FRAME_HASH.load(Ordering::SeqCst);
                if prev_hash != 0 {
                    let (out_w, out_h) = scaled_dimensions(self.last_w, self.last_h, max_width);
                    return ScreenCaptureResult {
                        ok: true,
                        backend: self.last_backend.clone(),
                        changed: false,
                        hash: format!("{prev_hash:016x}"),
                        width: out_w,
                        height: out_h,
                        screen_width: self.last_w,
                        screen_height: self.last_h,
                        origin_x: self.last_origin_x,
                        origin_y: self.last_origin_y,
                        mime_type: if as_png { "image/png" } else { "image/jpeg" }.into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        seq: RING_SEQ.load(Ordering::Relaxed),
                        age_ms: 0,
                        error: None,
                    };
                }
            }

            // High-res zoomed crop mode (`screenshot_zoom`): crop normalized [ymin, xmin, ymax, xmax]
            if let Some([ymin, xmin, ymax, xmax]) = crop_norm {
                let y0 = ((ymin.clamp(0.0, 999.0) / 1000.0) * self.last_h as f64).floor() as u32;
                let x0 = ((xmin.clamp(0.0, 999.0) / 1000.0) * self.last_w as f64).floor() as u32;
                let y1 = ((ymax.clamp(1.0, 1000.0) / 1000.0) * self.last_h as f64).ceil() as u32;
                let x1 = ((xmax.clamp(1.0, 1000.0) / 1000.0) * self.last_w as f64).ceil() as u32;
                let cw = x1.saturating_sub(x0).max(32);
                let ch = y1.saturating_sub(y0).max(32);
                let (out_w, out_h) = downsample_bgra_crop_to_rgb(
                    &self.last_bgra,
                    self.last_w,
                    self.last_h,
                    self.last_stride,
                    x0,
                    y0,
                    cw,
                    ch,
                    max_width,
                    &mut self.rgb_scratch,
                );
                let hash_hex = format!("{:016x}", hash_rgb_sampled(&self.rgb_scratch));
                let zoom_q = quality.unwrap_or(DEFAULT_ZOOM_JPEG_QUALITY);
                return match encode_rgb_to_jpeg_base64(&self.rgb_scratch, out_w, out_h, zoom_q) {
                    Ok((b64, byte_size)) => ScreenCaptureResult {
                        ok: true,
                        backend: format!("{}_zoom", self.last_backend),
                        changed: true,
                        hash: hash_hex,
                        width: out_w,
                        height: out_h,
                        screen_width: self.last_w,
                        screen_height: self.last_h,
                        origin_x: self.last_origin_x,
                        origin_y: self.last_origin_y,
                        mime_type: "image/jpeg".into(),
                        base64: Some(b64),
                        byte_size,
                        capture_ms: start.elapsed().as_millis() as u64,
                        seq: RING_SEQ.load(Ordering::Relaxed),
                        age_ms: 0,
                        error: None,
                    },
                    Err(err) => ScreenCaptureResult {
                        ok: false,
                        backend: format!("{}_zoom", self.last_backend),
                        changed: false,
                        hash: hash_hex,
                        width: out_w,
                        height: out_h,
                        screen_width: self.last_w,
                        screen_height: self.last_h,
                        origin_x: self.last_origin_x,
                        origin_y: self.last_origin_y,
                        mime_type: "image/jpeg".into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        seq: RING_SEQ.load(Ordering::Relaxed),
                        age_ms: 0,
                        error: Some(err),
                    },
                };
            }

            let (out_w, out_h) = downsample_bgra_to_rgb(
                &self.last_bgra,
                self.last_w,
                self.last_h,
                self.last_stride,
                max_width,
                &mut self.rgb_scratch,
            );

            let hash_val = hash_rgb_sampled(&self.rgb_scratch);
            let prev = LAST_FRAME_HASH.swap(hash_val, Ordering::SeqCst);
            let changed = prev != hash_val || prev == 0;
            let hash_hex = format!("{hash_val:016x}");

            if !changed && !force_return {
                return ScreenCaptureResult {
                    ok: true,
                    backend: self.last_backend.clone(),
                    changed: false,
                    hash: hash_hex,
                    width: out_w,
                    height: out_h,
                    screen_width: self.last_w,
                    screen_height: self.last_h,
                    origin_x: self.last_origin_x,
                    origin_y: self.last_origin_y,
                    mime_type: if as_png { "image/png" } else { "image/jpeg" }.into(),
                    base64: None,
                    byte_size: 0,
                    capture_ms: start.elapsed().as_millis() as u64,
                    seq: RING_SEQ.load(Ordering::Relaxed),
                    age_ms: 0,
                    error: None,
                };
            }

            let jpeg_q = quality.unwrap_or(DEFAULT_CAPTURE_JPEG_QUALITY);
            let mime = if as_png { "image/png" } else { "image/jpeg" };
            let encoded = if as_png {
                encode_rgb_to_png_base64(&self.rgb_scratch, out_w, out_h)
            } else {
                encode_rgb_to_jpeg_base64(&self.rgb_scratch, out_w, out_h, jpeg_q)
            };
            match encoded {
                Ok((b64, byte_size)) => {
                    let (ring_w, _ring_h) = scaled_dimensions(
                        self.last_w,
                        self.last_h,
                        DEFAULT_RING_MAX_WIDTH,
                    );
                    // Only commit to FRAME_RING (and emit a non-zero `seq`) when this exact frame
                    // matches the canonical 1024px ring scale so `check_pre_click_roi` ALWAYS compares
                    // bit-exact 48×48px patches at identical resolution and never against an older slot!
                    let seq = if !as_png && out_w == ring_w {
                        let new_seq = RING_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
                        push_frame_ring_slot(FrameRingSlot {
                            seq: new_seq,
                            captured_at: Instant::now(),
                            hash_val,
                            hash_hex: hash_hex.clone(),
                            backend: self.last_backend.clone(),
                            width: out_w,
                            height: out_h,
                            screen_width: self.last_w,
                            screen_height: self.last_h,
                            origin_x: self.last_origin_x,
                            origin_y: self.last_origin_y,
                            rgb: self.rgb_scratch.clone(),
                            jpeg_base64: b64.clone(),
                            byte_size,
                            capture_ms: start.elapsed().as_millis() as u64,
                        });
                        new_seq
                    } else {
                        0
                    };

                    ScreenCaptureResult {
                        ok: true,
                        backend: self.last_backend.clone(),
                        changed,
                        hash: hash_hex,
                        width: out_w,
                        height: out_h,
                        screen_width: self.last_w,
                        screen_height: self.last_h,
                        origin_x: self.last_origin_x,
                        origin_y: self.last_origin_y,
                        mime_type: mime.into(),
                        base64: Some(b64),
                        byte_size,
                        capture_ms: start.elapsed().as_millis() as u64,
                        seq,
                        age_ms: 0,
                        error: None,
                    }
                }
                Err(err) => ScreenCaptureResult {
                    ok: false,
                    backend: self.last_backend.clone(),
                    changed: false,
                    hash: hash_hex,
                    width: out_w,
                    height: out_h,
                    screen_width: self.last_w,
                    screen_height: self.last_h,
                    origin_x: self.last_origin_x,
                    origin_y: self.last_origin_y,
                    mime_type: mime.into(),
                    base64: None,
                    byte_size: 0,
                    capture_ms: start.elapsed().as_millis() as u64,
                    seq: RING_SEQ.load(Ordering::Relaxed),
                    age_ms: 0,
                    error: Some(err),
                },
            }
        }
    }

    static CAPTURE_TX: OnceLock<mpsc::Sender<CaptureCommand>> = OnceLock::new();

    fn capture_sender() -> &'static mpsc::Sender<CaptureCommand> {
        CAPTURE_TX.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<CaptureCommand>();
            std::thread::Builder::new()
                .name("rico-dxgi-capture".into())
                .spawn(move || {
                    let mut worker = PersistentCaptureWorker::new();
                    loop {
                        let cmd = if is_ring_active() {
                            match rx.recv_timeout(Duration::from_millis(30)) {
                                Ok(c) => c,
                                Err(mpsc::RecvTimeoutError::Timeout) => {
                                    worker.pump_ring_tick();
                                    continue;
                                }
                                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                            }
                        } else {
                            match rx.recv() {
                                Ok(c) => c,
                                Err(_) => break,
                            }
                        };

                        match cmd {
                            CaptureCommand::Capture {
                                max_width,
                                force_return,
                                quality,
                                as_png,
                                crop_norm,
                                reply,
                            } => {
                                let res = worker.capture(
                                    max_width,
                                    force_return,
                                    quality,
                                    as_png,
                                    crop_norm,
                                );
                                let _ = reply.send(res);
                            }
                            CaptureCommand::RingLatest {
                                max_width,
                                force_return,
                                quality,
                                reply,
                            } => {
                                let res =
                                    worker.capture_ring_latest(max_width, force_return, quality);
                                let _ = reply.send(res);
                            }
                            CaptureCommand::CheckRoi {
                                norm_x,
                                norm_y,
                                box_size,
                                source_frame_seq,
                                expected_roi_hash,
                                max_diff_pct,
                                reply,
                            } => {
                                let res = worker.check_roi(
                                    norm_x,
                                    norm_y,
                                    box_size,
                                    source_frame_seq,
                                    expected_roi_hash,
                                    max_diff_pct,
                                );
                                let _ = reply.send(res);
                            }
                            CaptureCommand::ProbeHash { reply } => {
                                let res = worker.probe_hash();
                                let _ = reply.send(res);
                            }
                            CaptureCommand::Wake => {
                                worker.pump_ring_tick();
                            }
                        }
                    }
                })
                .expect("Failed to spawn rico-dxgi-capture thread");
            tx
        })
    }

    pub fn wake_capture_worker() {
        let _ = capture_sender().send(CaptureCommand::Wake);
    }

    fn send_capture_request(
        max_width: u32,
        force_return: bool,
        quality: Option<u8>,
        as_png: bool,
        crop_norm: Option<[f64; 4]>,
    ) -> ScreenCaptureResult {
        bump_ring_keepalive();
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        let cmd = CaptureCommand::Capture {
            max_width,
            force_return,
            quality,
            as_png,
            crop_norm,
            reply: reply_tx,
        };
        if capture_sender().send(cmd).is_err() {
            return ScreenCaptureResult {
                ok: false,
                backend: "dxgi_persistent".into(),
                changed: false,
                hash: String::new(),
                width: 0,
                height: 0,
                screen_width: 0,
                screen_height: 0,
                origin_x: 0,
                origin_y: 0,
                mime_type: if as_png { "image/png" } else { "image/jpeg" }.into(),
                base64: None,
                byte_size: 0,
                capture_ms: 0,
                seq: 0,
                age_ms: 0,
                error: Some("Capture worker thread unavailable.".into()),
            };
        }
        reply_rx.recv().unwrap_or_else(|_| ScreenCaptureResult {
            ok: false,
            backend: "dxgi_persistent".into(),
            changed: false,
            hash: String::new(),
            width: 0,
            height: 0,
            screen_width: 0,
            screen_height: 0,
            origin_x: 0,
            origin_y: 0,
            mime_type: if as_png { "image/png" } else { "image/jpeg" }.into(),
            base64: None,
            byte_size: 0,
            capture_ms: 0,
            seq: 0,
            age_ms: 0,
            error: Some("Capture worker dropped response.".into()),
        })
    }

    pub fn capture_screen(max_width: u32, force_return: bool) -> ScreenCaptureResult {
        send_capture_request(max_width, force_return, None, false, None)
    }

    pub fn capture_screen_with_options(
        max_width: u32,
        force_return: bool,
        quality: Option<u8>,
        as_png: bool,
    ) -> ScreenCaptureResult {
        send_capture_request(max_width, force_return, quality, as_png, None)
    }

    pub fn capture_ring_latest(
        max_width: u32,
        force_return: bool,
        quality: Option<u8>,
    ) -> ScreenCaptureResult {
        bump_ring_keepalive();
        let target_max_w = if max_width == 0 {
            DEFAULT_RING_MAX_WIDTH
        } else {
            max_width.clamp(240, MAX_CAPTURE_WIDTH)
        };
        // Zero-hop 0ms ring hit if the continuous DXGI pump already pushed a frame within 25 ms!
        if quality.is_none() && target_max_w == DEFAULT_RING_MAX_WIDTH {
            if let Ok(guard) = frame_ring_store().read() {
                if let Some(latest) = guard.back() {
                    let age = latest.captured_at.elapsed().as_millis() as u64;
                    if age <= 25 && latest.width <= DEFAULT_RING_MAX_WIDTH {
                        return ScreenCaptureResult {
                            ok: true,
                            backend: latest.backend.clone(),
                            changed: false,
                            hash: latest.hash_hex.clone(),
                            width: latest.width,
                            height: latest.height,
                            screen_width: latest.screen_width,
                            screen_height: latest.screen_height,
                            origin_x: latest.origin_x,
                            origin_y: latest.origin_y,
                            mime_type: "image/jpeg".into(),
                            base64: if force_return {
                                Some(latest.jpeg_base64.clone())
                            } else {
                                None
                            },
                            byte_size: if force_return { latest.byte_size } else { 0 },
                            capture_ms: 0,
                            seq: latest.seq,
                            age_ms: age,
                            error: None,
                        };
                    }
                }
            }
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        let cmd = CaptureCommand::RingLatest {
            max_width,
            force_return,
            quality,
            reply: reply_tx,
        };
        if capture_sender().send(cmd).is_err() {
            return capture_screen(max_width, force_return);
        }
        reply_rx.recv().unwrap_or_else(|_| capture_screen(max_width, force_return))
    }

    pub fn check_pre_click_roi(
        norm_x: f64,
        norm_y: f64,
        box_size: u32,
        source_frame_seq: Option<u64>,
        expected_roi_hash: Option<String>,
        max_diff_pct: f32,
    ) -> RoiHashResult {
        bump_ring_keepalive();
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        let cmd = CaptureCommand::CheckRoi {
            norm_x,
            norm_y,
            box_size,
            source_frame_seq,
            expected_roi_hash: expected_roi_hash.clone(),
            max_diff_pct,
            reply: reply_tx,
        };
        if capture_sender().send(cmd).is_err() {
            return RoiHashResult {
                ok: false,
                x: norm_x.round() as i32,
                y: norm_y.round() as i32,
                box_size,
                roi_hash: String::new(),
                frame_hash: String::new(),
                seq: 0,
                stale: false,
                diff_pct: 0.0,
                expected_roi_hash,
                capture_ms: 0,
                error: Some("Capture worker thread unavailable.".into()),
            };
        }
        reply_rx.recv().unwrap_or_else(|_| RoiHashResult {
            ok: false,
            x: norm_x.round() as i32,
            y: norm_y.round() as i32,
            box_size,
            roi_hash: String::new(),
            frame_hash: String::new(),
            seq: 0,
            stale: false,
            diff_pct: 0.0,
            expected_roi_hash,
            capture_ms: 0,
            error: Some("Capture worker dropped ROI response.".into()),
        })
    }

    fn probe_live_hash() -> Option<(String, u64, bool)> {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        capture_sender()
            .send(CaptureCommand::ProbeHash { reply: reply_tx })
            .ok()?;
        reply_rx.recv().ok()
    }

    /// Native change-gated UI settle (replaces hardcoded `sleep(120..800)` delays!):
    /// Polls DXGI every 15 ms with zero JPEG/PNG encoding and returns immediately once the
    /// screen updates from `prev_hash` and stays settled for `settle_ms` (default 40 ms).
    pub fn wait_for_screen_settle(
        prev_hash: Option<&str>,
        min_wait_ms: u64,
        max_wait_ms: u64,
        settle_ms: u64,
    ) -> SettleResult {
        bump_ring_keepalive();
        let started = Instant::now();
        let min_wait = min_wait_ms.min(500);
        let max_wait = max_wait_ms.clamp(min_wait.max(20), 10_000);
        let settle = settle_ms.clamp(15, 1000);

        let initial_hash = prev_hash
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                let h = LAST_FRAME_HASH.load(Ordering::Relaxed);
                if h != 0 {
                    Some(format!("{h:016x}"))
                } else {
                    None
                }
            })
            .unwrap_or_default();

        let mut last_hash = initial_hash.clone();
        let mut last_seq = RING_SEQ.load(Ordering::Relaxed);
        let mut saw_change = false;
        let mut last_change_at = started;

        if min_wait > 0 {
            std::thread::sleep(Duration::from_millis(min_wait));
        }

        loop {
            if crate::os_control::safety::is_emergency_stopped() {
                return SettleResult {
                    ok: true,
                    settled: false,
                    changed: saw_change,
                    hash: last_hash,
                    seq: last_seq,
                    waited_ms: started.elapsed().as_millis() as u64,
                };
            }

            if let Some((cur_hash, cur_seq, _)) = probe_live_hash() {
                last_seq = cur_seq;
                if !cur_hash.is_empty() && cur_hash != last_hash {
                    last_hash = cur_hash;
                    saw_change = true;
                    last_change_at = Instant::now();
                } else if saw_change && last_change_at.elapsed().as_millis() as u64 >= settle {
                    return SettleResult {
                        ok: true,
                        settled: true,
                        changed: true,
                        hash: last_hash,
                        seq: last_seq,
                        waited_ms: started.elapsed().as_millis() as u64,
                    };
                }
            }

            let elapsed = started.elapsed().as_millis() as u64;
            if elapsed >= max_wait {
                return SettleResult {
                    ok: true,
                    settled: true,
                    changed: saw_change,
                    hash: last_hash,
                    seq: last_seq,
                    waited_ms: elapsed,
                };
            }
            std::thread::sleep(Duration::from_millis(15.min(max_wait - elapsed)));
        }
    }

    pub fn capture_screen_zoom(
        ymin: f64,
        xmin: f64,
        ymax: f64,
        xmax: f64,
        max_width: u32,
    ) -> ScreenCaptureResult {
        let y0 = ymin.min(ymax).clamp(0.0, 999.0);
        let x0 = xmin.min(xmax).clamp(0.0, 999.0);
        let y1 = ymin.max(ymax).clamp((y0 + 10.0).min(1000.0), 1000.0);
        let x1 = xmin.max(xmax).clamp((x0 + 10.0).min(1000.0), 1000.0);
        send_capture_request(
            max_width,
            true,
            Some(DEFAULT_ZOOM_JPEG_QUALITY),
            false,
            Some([y0, x0, y1, x1]),
        )
    }
}

#[cfg(target_os = "windows")]
pub use win_capture::{
    capture_ring_latest, capture_screen, capture_screen_with_options, capture_screen_zoom,
    check_pre_click_roi, wait_for_screen_settle,
};

#[cfg(not(target_os = "windows"))]
pub fn capture_screen(_max_width: u32, _force_return: bool) -> ScreenCaptureResult {
    ScreenCaptureResult {
        ok: false,
        backend: "unsupported".into(),
        changed: false,
        hash: String::new(),
        width: 0,
        height: 0,
        screen_width: 0,
        screen_height: 0,
        origin_x: 0,
        origin_y: 0,
        mime_type: "image/jpeg".into(),
        base64: None,
        byte_size: 0,
        capture_ms: 0,
        seq: 0,
        age_ms: 0,
        error: Some("Native DXGI/GDI screen capture is implemented for Windows.".into()),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn capture_screen_with_options(
    max_width: u32,
    force_return: bool,
    _quality: Option<u8>,
    _as_png: bool,
) -> ScreenCaptureResult {
    capture_screen(max_width, force_return)
}

#[cfg(not(target_os = "windows"))]
pub fn capture_ring_latest(
    max_width: u32,
    force_return: bool,
    _quality: Option<u8>,
) -> ScreenCaptureResult {
    capture_screen(max_width, force_return)
}

#[cfg(not(target_os = "windows"))]
pub fn check_pre_click_roi(
    norm_x: f64,
    norm_y: f64,
    box_size: u32,
    _source_frame_seq: Option<u64>,
    expected_roi_hash: Option<String>,
    _max_diff_pct: f32,
) -> RoiHashResult {
    RoiHashResult {
        ok: false,
        x: norm_x.round() as i32,
        y: norm_y.round() as i32,
        box_size,
        roi_hash: String::new(),
        frame_hash: String::new(),
        seq: 0,
        stale: false,
        diff_pct: 0.0,
        expected_roi_hash,
        capture_ms: 0,
        error: Some("Native DXGI ROI guard is implemented for Windows.".into()),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn wait_for_screen_settle(
    _prev_hash: Option<&str>,
    min_wait_ms: u64,
    _max_wait_ms: u64,
    _settle_ms: u64,
) -> SettleResult {
    let wait = min_wait_ms.min(100);
    if wait > 0 {
        std::thread::sleep(Duration::from_millis(wait));
    }
    SettleResult {
        ok: true,
        settled: true,
        changed: false,
        hash: String::new(),
        seq: 0,
        waited_ms: wait,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn capture_screen_zoom(
    _ymin: f64,
    _xmin: f64,
    _ymax: f64,
    _xmax: f64,
    _max_width: u32,
) -> ScreenCaptureResult {
    capture_screen(_max_width, true)
}
