use std::ffi::c_void;
use base64::{engine::general_purpose::STANDARD, Engine};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, RECT, WPARAM},
        Graphics::Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject,
            BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
        },
        UI::WindowsAndMessaging::{GetClientRect, IsIconic, IsWindowVisible, SendMessageTimeoutW, SMTO_ABORTIFHUNG, SMTO_BLOCK, WM_PRINT},
    },
};

const UNAVAILABLE: &str = "TAKEOVER_VISUAL_UNAVAILABLE";
const PRF_CLIENT_AND_CHILDREN: usize = 0x0000_0004 | 0x0000_0008 | 0x0000_0010;

struct Surface { dc: HDC, bitmap: HBITMAP }
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.dc);
            let _ = DeleteObject(self.bitmap.into());
        }
    }
}

pub fn read(hwnd: HWND) -> Result<String, String> {
    // Ask the exact window to paint its client surface. Never capture the desktop
    // or sample a screen rectangle that can be occupied by another app.
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() { return Err(UNAVAILABLE.into()); }
        let mut rect = RECT::default();
        GetClientRect(hwnd, &mut rect).map_err(|_| UNAVAILABLE)?;
        let (width, height) = (rect.right, rect.bottom);
        if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) || i64::from(width) * i64::from(height) > 8_000_000 {
            return Err(UNAVAILABLE.into());
        }
        let size = (width * height * 4) as usize;
        let mut bitmap_info = BITMAPINFO::default();
        bitmap_info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32,
            biCompression: BI_RGB.0, ..Default::default()
        };
        let mut surface = Surface { dc: CreateCompatibleDC(None), bitmap: HBITMAP::default() };
        if surface.dc.is_invalid() { return Err(UNAVAILABLE.into()); }
        let mut pixels: *mut c_void = std::ptr::null_mut();
        surface.bitmap = CreateDIBSection(Some(surface.dc), &bitmap_info, DIB_RGB_COLORS, &mut pixels, None, 0).map_err(|_| UNAVAILABLE)?;
        if pixels.is_null() || SelectObject(surface.dc, surface.bitmap.into()).is_invalid() { return Err(UNAVAILABLE.into()); }
        std::ptr::write_bytes(pixels.cast::<u8>(), 0, size);
        let dispatched = SendMessageTimeoutW(hwnd, WM_PRINT, WPARAM(surface.dc.0 as usize), LPARAM(PRF_CLIENT_AND_CHILDREN as isize), SMTO_ABORTIFHUNG | SMTO_BLOCK, 1000, None);
        if dispatched.0 == 0 { return Err(UNAVAILABLE.into()); }
        let bitmap = std::slice::from_raw_parts(pixels.cast::<u8>(), size);
        let first = bitmap.get(..3).ok_or(UNAVAILABLE)?;
        if bitmap.chunks_exact(4).all(|pixel| &pixel[..3] == first) { return Err(UNAVAILABLE.into()); }
        Ok(encoded_preview(bitmap, width, height))
    }
}

fn encoded_preview(pixels: &[u8], width: i32, height: i32) -> String {
    let scale = f64::max(f64::from(width) / 1000.0, f64::from(height) / 650.0).max(1.0);
    let preview_width = (f64::from(width) / scale).max(1.0) as i32;
    let preview_height = (f64::from(height) / scale).max(1.0) as i32;
    let length = (preview_width * preview_height * 4) as usize;
    let mut bmp = Vec::with_capacity(54 + length);
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&((54 + length) as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 4]);
    bmp.extend_from_slice(&54u32.to_le_bytes());
    bmp.extend_from_slice(&40u32.to_le_bytes());
    bmp.extend_from_slice(&preview_width.to_le_bytes());
    bmp.extend_from_slice(&(-preview_height).to_le_bytes());
    bmp.extend_from_slice(&1u16.to_le_bytes());
    bmp.extend_from_slice(&32u16.to_le_bytes());
    bmp.extend_from_slice(&0u32.to_le_bytes());
    bmp.extend_from_slice(&(length as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 16]);
    for y in 0..preview_height {
        let row = y * height / preview_height;
        for x in 0..preview_width {
            let column = x * width / preview_width;
            let offset = ((row * width + column) * 4) as usize;
            bmp.extend_from_slice(&pixels[offset..offset + 4]);
        }
    }
    format!("data:image/bmp;base64,{}", STANDARD.encode(bmp))
}
