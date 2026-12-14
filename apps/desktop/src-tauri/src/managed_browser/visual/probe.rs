// A capability check has no browser ticket, input URL for an image, user
// prompt, or custom payload. Build a fresh test image entirely in memory.
use super::{
    ARGUMENT,
    contract::valid_model,
    main_only,
    model::{Endpoint, identify},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::aead::rand_core::{OsRng, RngCore};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{
    AppHandle, WebviewWindow,
    ipc::{InvokeBody, Request},
};

const GOAL: &str = "请仅定位白色背景中唯一的黑色实心正方形，返回一个目标，坐标为这个方块的中心。";
const SIDE: usize = 256;
const SQUARE: usize = 40;
const STRIDE: usize = 1 + SIDE / 8;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Probe {
    endpoint: String,
    model: String,
    confirmed: bool,
    #[serde(default)]
    reuse_companion_key: bool,
}

impl Probe {
    fn parse(value: &Value) -> Result<Self, String> {
        let probe = Self::deserialize(value).map_err(|_| ARGUMENT)?;
        if !probe.confirmed || !valid_model(&probe.model) {
            return Err(ARGUMENT.into());
        }
        Ok(probe)
    }
}

// One-bit, 256x256 grayscale PNG. A single uncompressed zlib block suffices
// for the 8,448 bytes, keeping the probe independent of image codecs.
fn chunk(png: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    png.extend_from_slice(&(data.len() as u32).to_be_bytes());
    png.extend_from_slice(kind);
    png.extend_from_slice(data);
    let mut crc = !0u32;
    for &byte in kind.iter().chain(data) {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 == 1 { 0xedb88320 } else { 0 }
        }
    }
    png.extend_from_slice(&(!crc).to_be_bytes());
}

struct Square {
    x: usize,
    y: usize,
}
impl Square {
    fn from_random(byte: u8) -> Self {
        // Leave a white margin around each possible square. Neither the
        // canvas center nor the example point in the system prompt can pass.
        let positions = [8, 72, 144, 208];
        Self {
            x: positions[usize::from(byte & 3)],
            y: positions[usize::from((byte >> 2) & 3)],
        }
    }

    fn png(&self) -> String {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        chunk(&mut png, b"IHDR", &[0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0]);
        let mut pixels = vec![255u8; STRIDE * SIDE];
        for (y, row) in pixels.chunks_exact_mut(STRIDE).enumerate() {
            row[0] = 0;
            if (self.y..self.y + SQUARE).contains(&y) {
                row[1 + self.x / 8..1 + (self.x + SQUARE) / 8].fill(0);
            }
        }
        let len = pixels.len() as u16;
        let mut zlib = vec![0x78, 0x01, 0x01];
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&pixels);
        let (mut a, mut b) = (1u32, 0u32);
        for byte in pixels {
            a = (a + u32::from(byte)) % 65521;
            b = (b + a) % 65521;
        }
        zlib.extend_from_slice(&(b << 16 | a).to_be_bytes());
        chunk(&mut png, b"IDAT", &zlib);
        chunk(&mut png, b"IEND", &[]);
        STANDARD.encode(png)
    }

    fn matches(&self, report: &Value) -> bool {
        let Some([target]) = report["targets"].as_array().map(Vec::as_slice) else {
            return false;
        };
        let inside = |position: usize, coord: &Value| {
            coord.as_f64().is_some_and(|v| {
                (position as f64..(position + SQUARE) as f64).contains(&(v * SIDE as f64))
            })
        };
        inside(self.x, &target["x"]) && inside(self.y, &target["y"])
    }
}

#[tauri::command]
pub async fn managed_browser_vision_probe(
    window: WebviewWindow,
    app: AppHandle,
    request: Request<'_>,
) -> Result<Value, String> {
    main_only(&window)?;
    let InvokeBody::Json(body) = request.body() else {
        return Err(ARGUMENT.into());
    };
    let probe = Probe::parse(body)?;
    let endpoint = Endpoint::new(&probe.endpoint)?;
    let key = endpoint.load_key(&app, probe.reuse_companion_key)?;
    let mut random = [0u8; 1];
    OsRng
        .try_fill_bytes(&mut random)
        .map_err(|_| "BROWSER_STATE:")?;
    let square = Square::from_random(random[0]);
    let report = identify(endpoint, &probe.model, GOAL, &square.png(), key, || Ok(())).await?;
    Ok(json!({"matched":square.matches(&report)}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_requires_confirmation_and_has_no_caller_image_or_prompt() {
        let mut input = json!({"model":"deepseek-flash","endpoint":"https://api.deepseek.com/chat/completions","confirmed":false});
        assert!(Probe::parse(&input).is_err());
        input["confirmed"] = json!(true);
        assert!(!Probe::parse(&input).unwrap().reuse_companion_key);
        input["reuseCompanionKey"] = json!(true);
        assert!(Probe::parse(&input).unwrap().reuse_companion_key);
        for field in ["image", "goal", "messages", "imageBase64", "text", "key"] {
            let mut extra = input.clone();
            extra[field] = json!("unexpected");
            assert!(Probe::parse(&extra).is_err());
        }
    }

    #[test]
    fn checks_exactly_one_coordinate_inside_the_generated_square() {
        for position in 0..16 {
            let shape = Square::from_random(position);
            let bytes = STANDARD.decode(shape.png()).unwrap();
            assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
            // PNG signature + IHDR chunk + IDAT prefix + zlib/stored header.
            let rows = &bytes[48..48 + SIDE * STRIDE];
            for (y, row) in rows.chunks_exact(STRIDE).enumerate() {
                assert_eq!(row[0], 0);
                for (x, &byte) in row[1..].iter().enumerate() {
                    assert_eq!(
                        byte == 0,
                        (shape.x..shape.x + SQUARE).contains(&(x * 8))
                            && (shape.y..shape.y + SQUARE).contains(&y)
                    );
                }
            }
            let center = json!({"x":(shape.x+SQUARE/2) as f64/SIDE as f64,"y":(shape.y+SQUARE/2) as f64/SIDE as f64});
            assert!(shape.matches(&json!({"targets":[center]})));
            assert!(!shape.matches(&json!({"targets":[center,center]})));
            assert!(!shape.matches(&json!({"targets":[{"x":0.5,"y":0.5}]})));
            assert!(!shape.matches(&json!({"targets":[{"x":0.45,"y":0.32}]})));
            assert!(!shape.matches(&json!({"targets":[]})));
        }
    }
}
