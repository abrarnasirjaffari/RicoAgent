use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use jpeg_encoder::{ColorType, Encoder as JpegEncoder, SamplingFactor};
use serde::Serialize;
use std::sync::atomic::{AtomicI32, AtomicU64, Ordering};
use std::time::Instant;

pub const DEFAULT_CAPTURE_MAX_WIDTH: u32 = 1440;
pub const MAX_CAPTURE_WIDTH: u32 = 1600;
pub const DEFAULT_CAPTURE_JPEG_QUALITY: u8 = 88;
pub const DEFAULT_ZOOM_JPEG_QUALITY: u8 = 90;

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
    pub error: Option<String>,
}

static LAST_FRAME_HASH: AtomicU64 = AtomicU64::new(0);
// Exact physical DesktopCoordinates of DXGI Output 0 (Per-Monitor DPI V2 physical pixels).
// Keeps `0..999` computer_use normalized coordinates locked 1:1 to the captured monitor rect.
static CAPTURE_ORIGIN_X: AtomicI32 = AtomicI32::new(0);
static CAPTURE_ORIGIN_Y: AtomicI32 = AtomicI32::new(0);
static CAPTURE_PHYS_W: AtomicI32 = AtomicI32::new(0);
static CAPTURE_PHYS_H: AtomicI32 = AtomicI32::new(0);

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
fn hash_rgb_sampled(rgb: &[u8]) -> u64 {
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

pub(crate) fn encode_rgb_to_jpeg_base64(
    rgb: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<(String, usize), String> {
    let mut out = Vec::with_capacity(((width * height) / 6).max(16384) as usize);
    let mut encoder = JpegEncoder::new(&mut out, quality.clamp(50, 95));
    // 4:4:4 disables chroma subsampling so crisp ClearType UI text and small colored icons
    // stay razor-sharp for Gemini Helium computer_use!
    encoder.set_sampling_factor(SamplingFactor::R_4_4_4);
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
/// text shimmering so tiny UI labels & ClearType text stay crystal-clear at 1440px–1600px.
pub(crate) fn downsample_bgra_to_rgb(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    max_width: u32,
    rgb_out: &mut Vec<u8>,
) -> (u32, u32) {
    downsample_bgra_crop_to_rgb(bgra, src_w, src_h, stride, 0, 0, src_w, src_h, max_width, rgb_out)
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

    let clamped_max = if max_width == 0 {
        DEFAULT_CAPTURE_MAX_WIDTH
    } else {
        max_width.clamp(240, MAX_CAPTURE_WIDTH)
    };
    let target_w = if safe_w > clamped_max { clamped_max } else { safe_w };
    let target_h = (((safe_h as u64) * (target_w as u64) + (safe_w as u64 / 2))
        / (safe_w.max(1) as u64))
        .max(1) as u32;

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
    let max_sx = (clamped_x + safe_w).saturating_sub(1).min(src_w.saturating_sub(1)) as usize;
    let max_sy = (clamped_y + safe_h).saturating_sub(1).min(src_h.saturating_sub(1)) as usize;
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

    struct CaptureRequest {
        max_width: u32,
        force_return: bool,
        quality: Option<u8>,
        as_png: bool,
        crop_norm: Option<[f64; 4]>,
        reply: mpsc::SyncSender<ScreenCaptureResult>,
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

        fn capture(
            &mut self,
            max_width: u32,
            force_return: bool,
            quality: Option<u8>,
            as_png: bool,
            crop_norm: Option<[f64; 4]>,
        ) -> ScreenCaptureResult {
            let start = Instant::now();
            let mut acquired_fresh_dxgi = false;
            let force_effective = force_return || crop_norm.is_some();

            // Lazy re-init DXGI if previously lost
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
                // Non-blocking 0ms poll if we already have a cached frame, else short 16ms wait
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
                    DxgiGrabOutcome::NoChange => {
                        // Screen has not repainted since last DXGI frame!
                        if !self.last_bgra.is_empty() && !force_effective {
                            let prev_hash = LAST_FRAME_HASH.load(Ordering::SeqCst);
                            if prev_hash != 0 {
                                let clamped_max = if max_width == 0 {
                                    DEFAULT_CAPTURE_MAX_WIDTH
                                } else {
                                    max_width.clamp(240, MAX_CAPTURE_WIDTH)
                                };
                                let out_w = self.last_w.min(clamped_max);
                                let out_h = (((self.last_h as u64) * (out_w as u64)) / self.last_w.max(1) as u64).max(1) as u32;
                                return ScreenCaptureResult {
                                    ok: true,
                                    backend: "dxgi_persistent".into(),
                                    changed: false,
                                    hash: format!("{prev_hash:016x}"),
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
                                    error: None,
                                };
                            }
                        }
                    }
                    DxgiGrabOutcome::ResetAndFallback => {
                        self.dxgi = None;
                    }
                }
            }

            // If we have no cached frame yet OR DXGI isn't active, capture via fast GDI BitBlt
            if !acquired_fresh_dxgi && (self.last_bgra.is_empty() || self.dxgi.is_none()) {
                if let Err(err) = self.gdi_bitblt_into() {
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
                        mime_type: "image/jpeg".into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        error: Some(err),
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
                    mime_type: "image/jpeg".into(),
                    base64: None,
                    byte_size: 0,
                    capture_ms: start.elapsed().as_millis() as u64,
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
                Ok((b64, byte_size)) => ScreenCaptureResult {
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
                    error: None,
                },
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
                    error: Some(err),
                },
            }
        }
    }

    static CAPTURE_TX: OnceLock<mpsc::Sender<CaptureRequest>> = OnceLock::new();

    fn capture_sender() -> &'static mpsc::Sender<CaptureRequest> {
        CAPTURE_TX.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<CaptureRequest>();
            std::thread::Builder::new()
                .name("rico-dxgi-capture".into())
                .spawn(move || {
                    let mut worker = PersistentCaptureWorker::new();
                    while let Ok(req) = rx.recv() {
                        let res = worker.capture(
                            req.max_width,
                            req.force_return,
                            req.quality,
                            req.as_png,
                            req.crop_norm,
                        );
                        let _ = req.reply.send(res);
                    }
                })
                .expect("Failed to spawn rico-dxgi-capture thread");
            tx
        })
    }

    fn send_capture_request(
        max_width: u32,
        force_return: bool,
        quality: Option<u8>,
        as_png: bool,
        crop_norm: Option<[f64; 4]>,
    ) -> ScreenCaptureResult {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        let req = CaptureRequest {
            max_width,
            force_return,
            quality,
            as_png,
            crop_norm,
            reply: reply_tx,
        };
        if capture_sender().send(req).is_err() {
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
pub use win_capture::{capture_screen, capture_screen_with_options, capture_screen_zoom};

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
pub fn capture_screen_zoom(
    _ymin: f64,
    _xmin: f64,
    _ymax: f64,
    _xmax: f64,
    _max_width: u32,
) -> ScreenCaptureResult {
    capture_screen(_max_width, true)
}
