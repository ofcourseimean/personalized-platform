// Windows OCR receives only the reviewed, masked PNG. No files, clipboard,
// external service or additional language pack download is involved.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    thread,
    time::{Duration, Instant},
};
use windows::{
    Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat},
    Media::Ocr::OcrEngine,
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::{Error, HRESULT, Result},
};
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}
fn unavailable() -> Error {
    Error::from_hresult(HRESULT(0x80004005u32 as i32))
}

macro_rules! wait {
    ($operation:expr,$deadline:expr) => {{
        let operation = $operation?;
        while operation.Status()?.0 == 0 {
            if Instant::now() > $deadline {
                let _ = operation.Cancel();
                return Err(unavailable());
            }
            thread::sleep(Duration::from_millis(20));
        }
        operation.GetResults()?
    }};
}

pub(super) fn read(image: &str, width: u32, height: u32) -> Result<Value> {
    unsafe {
        RoInitialize(RO_INIT_MULTITHREADED)?;
    }
    let _apartment = Apartment;
    let deadline = Instant::now() + Duration::from_secs(15);
    if width.max(height) > OcrEngine::MaxImageDimension()? {
        return Err(unavailable());
    }
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    let bytes = STANDARD.decode(image).map_err(|_| unavailable())?;
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
    writer.WriteBytes(&bytes)?;
    if wait!(writer.StoreAsync(), deadline) as usize != bytes.len() {
        return Err(unavailable());
    }
    writer.DetachStream()?;
    stream.Seek(0)?;
    let decoder = wait!(BitmapDecoder::CreateAsync(&stream), deadline);
    if decoder.PixelWidth()? != width || decoder.PixelHeight()? != height {
        return Err(unavailable());
    }
    let bitmap = wait!(
        decoder.GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore),
        deadline
    );
    let result = wait!(engine.RecognizeAsync(&bitmap), deadline);
    let lines = result.Lines()?;
    let (width, height) = (width as f32, height as f32);
    let mut output = Vec::new();
    for i in 0..lines.Size()?.min(100) {
        let line = lines.GetAt(i)?;
        let text: String = line
            .Text()?
            .to_string()
            .chars()
            .filter(|ch| !ch.is_control())
            .take(180)
            .collect();
        if text.trim().is_empty() {
            continue;
        }
        let words = line.Words()?;
        let (mut left, mut top, mut right, mut bottom) = (width, height, 0.0_f32, 0.0_f32);
        for index in 0..words.Size()?.min(256) {
            let rect = words.GetAt(index)?.BoundingRect()?;
            left = left.min(rect.X.max(0.0));
            top = top.min(rect.Y.max(0.0));
            right = right.max((rect.X + rect.Width).min(width));
            bottom = bottom.max((rect.Y + rect.Height).min(height));
        }
        if right > left && bottom > top {
            output.push(json!({"text":text,"x":left/width,"y":top/height,
                "width":(right-left)/width,"height":(bottom-top)/height}));
        }
    }
    Ok(json!({"lines":output}))
}
