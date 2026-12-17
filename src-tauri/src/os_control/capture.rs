use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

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
    pub mime_type: String,
    pub base64: Option<String>,
    pub byte_size: usize,
    pub capture_ms: u64,
    pub error: Option<String>,
}

static LAST_FRAME_HASH: AtomicU64 = AtomicU64::new(0);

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

fn encode_rgb_to_png_base64(rgb: &[u8], width: u32, height: u32) -> Result<(String, usize), String> {
    let mut out = Vec::with_capacity((width * height / 4) as usize);
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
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

fn downsample_bgra_to_rgb(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    max_width: u32,
) -> (Vec<u8>, u32, u32) {
    let target_w = if max_width > 0 && src_w > max_width {
        max_width
    } else {
        src_w
    };
    let scale = src_w as f64 / target_w as f64;
    let target_h = ((src_h as f64 / scale).round() as u32).max(1);

    let mut rgb = vec![0u8; (target_w * target_h * 3) as usize];
    for ty in 0..target_h {
        let sy = (((ty as f64) * scale) as u32).min(src_h.saturating_sub(1));
        let row_offset = (sy as usize) * stride;
        for tx in 0..target_w {
            let sx = (((tx as f64) * scale) as u32).min(src_w.saturating_sub(1));
            let px = row_offset + (sx as usize) * 4;
            let dst = ((ty * target_w + tx) as usize) * 3;
            if px + 2 < bgra.len() {
                rgb[dst] = bgra[px + 2]; // R
                rgb[dst + 1] = bgra[px + 1]; // G
                rgb[dst + 2] = bgra[px]; // B
            }
        }
    }
    (rgb, target_w, target_h)
}

#[cfg(target_os = "windows")]
mod win_capture {
    use super::*;
    use windows::core::Interface;
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
    use windows::Win32::Graphics::Dxgi::*;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    /// Primary DXGI Desktop Duplication capture (ultra-fast GPU surface readback).
    /// Returns `Ok(Some((bgra, w, h, stride)))` on fresh frame, or `Err` so caller can
    /// fall back seamlessly to GDI BitBlt on hybrid/Optimus or RDP displays.
    fn try_dxgi_capture() -> Result<(Vec<u8>, u32, u32, usize), String> {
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
            let output1: IDXGIOutput1 = output
                .cast()
                .map_err(|e| format!("IDXGIOutput1 cast failed: {e}"))?;
            let duplication: IDXGIOutputDuplication = output1
                .DuplicateOutput(&device)
                .map_err(|e| format!("DuplicateOutput failed: {e}"))?;

            let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource: Option<IDXGIResource> = None;
            // Short 90ms acquire timeout so static screens fall back cleanly to GDI immediately
            duplication
                .AcquireNextFrame(90, &mut frame_info, &mut resource)
                .map_err(|e| format!("AcquireNextFrame failed: {e}"))?;

            // Fresh DXGI duplication sessions often return LastPresentTime == 0 (all-black frame)
            // before the next desktop compose; fall back to GDI BitBlt immediately in that case.
            if frame_info.LastPresentTime == 0 {
                let _ = duplication.ReleaseFrame();
                return Err("DXGI initial blank frame (LastPresentTime=0)".into());
            }

            let tex: ID3D11Texture2D = resource
                .ok_or("No DXGI resource")?
                .cast()
                .map_err(|e| format!("ID3D11Texture2D cast failed: {e}"))?;

            let mut desc = D3D11_TEXTURE2D_DESC::default();
            tex.GetDesc(&mut desc);
            if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
                let _ = duplication.ReleaseFrame();
                return Err("Unsupported DXGI pixel format".into());
            }

            let mut staging_desc = desc;
            staging_desc.Usage = D3D11_USAGE_STAGING;
            staging_desc.BindFlags = 0;
            staging_desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            staging_desc.MiscFlags = 0;

            let mut staging: Option<ID3D11Texture2D> = None;
            device
                .CreateTexture2D(&staging_desc, None, Some(&mut staging))
                .map_err(|e| {
                    let _ = duplication.ReleaseFrame();
                    format!("CreateTexture2D staging failed: {e}")
                })?;
            let staging = staging.ok_or("Staging texture null")?;
            context.CopyResource(&staging, &tex);

            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .map_err(|e| {
                    let _ = duplication.ReleaseFrame();
                    format!("Map staging failed: {e}")
                })?;

            let stride = mapped.RowPitch as usize;
            let height = desc.Height;
            let width = desc.Width;
            let total = stride * (height as usize);
            let slice = std::slice::from_raw_parts(mapped.pData as *const u8, total);
            let copied = slice.to_vec();

            context.Unmap(&staging, 0);
            let _ = duplication.ReleaseFrame();

            // Guard against blank black DXGI frames (e.g. first compose on hybrid GPU)
            let mut has_non_black = false;
            let sample_step = (copied.len() / 2048).max(4) & !3;
            let mut idx = 0;
            while idx + 2 < copied.len() {
                if copied[idx] != 0 || copied[idx + 1] != 0 || copied[idx + 2] != 0 {
                    has_non_black = true;
                    break;
                }
                idx += sample_step;
            }
            if !has_non_black {
                return Err("DXGI returned all-black frame".into());
            }

            Ok((copied, width, height, stride))
        }
    }

    /// Universal GDI BitBlt fallback (works on Optimus dual-GPU laptops, static frames, and RDP).
    fn gdi_bitblt_capture() -> Result<(Vec<u8>, u32, u32, usize), String> {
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
            let mut buf = vec![0u8; stride * (height as usize)];
            let rows = if bitblt_res.is_ok() {
                GetDIBits(
                    mem_dc,
                    bitmap,
                    0,
                    height,
                    Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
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
            Ok((buf, width, height, stride))
        }
    }

    pub fn capture_screen(max_width: u32, force_return: bool) -> ScreenCaptureResult {
        let start = Instant::now();
        let (backend, raw) = match try_dxgi_capture() {
            Ok(frame) => ("dxgi".to_string(), Ok(frame)),
            Err(_) => ("gdi_bitblt".to_string(), gdi_bitblt_capture()),
        };

        match raw {
            Ok((bgra, screen_w, screen_h, stride)) => {
                let (rgb, out_w, out_h) =
                    downsample_bgra_to_rgb(&bgra, screen_w, screen_h, stride, max_width);
                let hash_val = hash_rgb_sampled(&rgb);
                let prev = LAST_FRAME_HASH.swap(hash_val, Ordering::SeqCst);
                let changed = prev != hash_val || prev == 0;
                let hash_hex = format!("{hash_val:016x}");

                if !changed && !force_return {
                    return ScreenCaptureResult {
                        ok: true,
                        backend,
                        changed: false,
                        hash: hash_hex,
                        width: out_w,
                        height: out_h,
                        screen_width: screen_w,
                        screen_height: screen_h,
                        mime_type: "image/png".into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        error: None,
                    };
                }

                match encode_rgb_to_png_base64(&rgb, out_w, out_h) {
                    Ok((b64, byte_size)) => ScreenCaptureResult {
                        ok: true,
                        backend,
                        changed,
                        hash: hash_hex,
                        width: out_w,
                        height: out_h,
                        screen_width: screen_w,
                        screen_height: screen_h,
                        mime_type: "image/png".into(),
                        base64: Some(b64),
                        byte_size,
                        capture_ms: start.elapsed().as_millis() as u64,
                        error: None,
                    },
                    Err(err) => ScreenCaptureResult {
                        ok: false,
                        backend,
                        changed: false,
                        hash: hash_hex,
                        width: out_w,
                        height: out_h,
                        screen_width: screen_w,
                        screen_height: screen_h,
                        mime_type: "image/png".into(),
                        base64: None,
                        byte_size: 0,
                        capture_ms: start.elapsed().as_millis() as u64,
                        error: Some(err),
                    },
                }
            }
            Err(err) => ScreenCaptureResult {
                ok: false,
                backend,
                changed: false,
                hash: String::new(),
                width: 0,
                height: 0,
                screen_width: 0,
                screen_height: 0,
                mime_type: "image/png".into(),
                base64: None,
                byte_size: 0,
                capture_ms: start.elapsed().as_millis() as u64,
                error: Some(err),
            },
        }
    }
}

#[cfg(target_os = "windows")]
pub use win_capture::capture_screen;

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
        mime_type: "image/png".into(),
        base64: None,
        byte_size: 0,
        capture_ms: 0,
        error: Some("Native DXGI/GDI screen capture is implemented for Windows.".into()),
    }
}
