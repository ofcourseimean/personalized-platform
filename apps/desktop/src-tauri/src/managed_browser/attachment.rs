use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, time::{Duration, Instant}};
use serde_json::{Value, json};
use crate::computer::{attachment_destination, attachment_output_allowed, display_local_path, ComputerPolicy};

const ZONE: &[u8] = b"[ZoneTransfer]\r\nZoneId=3\r\n";
const INVALID: &str = "BROWSER_DOWNLOAD_FAILED:";

pub struct Receipt {
    pub id: String,
    pub epoch: u64,
    pub expires: Instant,
    name: String,
    bytes: u64,
    file: PathBuf,
}

// The worker supplies only a generated ID, a validated basename and a byte count.
pub fn verify(root: &Path, envelope: &mut Value, epoch: u64) -> Result<Receipt, String> {
    let result = &mut envelope["data"]["attachment"];
    let invalid = "BROWSER_DOWNLOAD_FAILED:";
    let id = result["id"].as_str().ok_or(invalid)?;
    let name = result["name"].as_str().ok_or(invalid)?;
    let bytes = result["bytes"].as_u64().ok_or(invalid)?;
    let directory = root.join("attachments");
    let folder = directory.join(id);
    let file = folder.join(name);
    check_file(&file, bytes)?;
    let receipt = Receipt { id:id.into(), epoch, expires:Instant::now() + Duration::from_secs(90), name:name.into(), bytes, file:file.clone() };
    *result = json!({ "name":name, "bytes":bytes, "path":file, "directory":folder, "receiptId":receipt.id });
    Ok(receipt)
}

fn zone_path(path: &Path) -> PathBuf {
    let mut zone = path.as_os_str().to_os_string();
    zone.push(":Zone.Identifier");
    zone.into()
}

fn check_file(file: &Path, bytes: u64) -> Result<(), String> {
    let folder = file.parent().ok_or(INVALID)?;
    let directory = folder.parent().ok_or(INVALID)?;
    for path in [directory, folder, file] {
        let metadata = fs::symlink_metadata(path).map_err(|_| INVALID)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 { return Err(INVALID.into()) }
        }
        if metadata.file_type().is_symlink() { return Err(INVALID.into()) }
        if path == file && (!metadata.is_file() || metadata.len() != bytes) { return Err(INVALID.into()) }
    }
    #[cfg(windows)]
    {
        if fs::read(zone_path(file)).map_err(|_| INVALID)? != ZONE { return Err(INVALID.into()); }
    }
    Ok(())
}

struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) { let _ = fs::remove_file(&self.0); }
}

pub fn deliver(receipt: &Receipt, policy: &ComputerPolicy, target: &str, authorized: impl Fn() -> bool) -> Result<Value, String> {
    let directory = attachment_destination(policy, target)?;
    let output = directory.join(&receipt.name);
    if !attachment_output_allowed(policy, &output) { return Err("FILE_SCOPE_DENIED".into()); }
    if fs::symlink_metadata(&output).is_ok() {
        return Err("FILE_DELIVERY_EXISTS:目标目录中已有同名文件".into());
    }
    check_file(&receipt.file, receipt.bytes)?;
    let scratch = directory.join(format!(".yiyu-{}.download", receipt.id));
    let mut destination = fs::File::create_new(&scratch).map_err(|_| "FILE_DELIVERY_CREATE")?;
    let temporary = Temporary(scratch);
    let source = fs::File::open(&receipt.file).map_err(|_| INVALID)?;
    let copied = std::io::copy(&mut source.take(receipt.bytes + 1), &mut destination).map_err(|_| "FILE_DELIVERY_COPY")?;
    if copied != receipt.bytes { return Err(INVALID.into()); }
    destination.flush().and_then(|_| destination.sync_all()).map_err(|_| "FILE_DELIVERY_COPY")?;
    drop(destination);
    #[cfg(windows)]
    fs::write(zone_path(&temporary.0), ZONE).map_err(|_| "FILE_DELIVERY_MARK")?;
    if !authorized() || attachment_destination(policy, target).ok().as_ref() != Some(&directory) || !attachment_output_allowed(policy, &output) {
        return Err("FILE_DELIVERY_PERMISSION_CHANGED".into());
    }
    // Atomic, non-replacing publish. No existing destination can be overwritten.
    fs::hard_link(&temporary.0, &output).map_err(|error| if error.kind() == std::io::ErrorKind::AlreadyExists {
        "FILE_DELIVERY_EXISTS:目标目录中已有同名文件"
    } else { "FILE_DELIVERY_PUBLISH" })?;
    Ok(json!({"name":receipt.name,"bytes":copied,"path":display_local_path(&output),"directory":display_local_path(&directory)}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivers_exact_bytes_without_overwriting_and_retains_web_origin() {
        let temp = tempfile::tempdir().unwrap();
        let staged = temp.path().join("attachments").join("receipt");
        let target = temp.path().join("target");
        fs::create_dir_all(&staged).unwrap();
        fs::create_dir(&target).unwrap();
        let name = "网页-讲义.pdf";
        let file = staged.join(name);
        let payload = b"%PDF-1.4 synthetic PDF fixture";
        fs::write(&file, payload).unwrap();
        #[cfg(windows)]
        fs::write(zone_path(&file), ZONE).unwrap();
        let path = display_local_path(&target);
        let mut policy: ComputerPolicy = serde_json::from_value(json!({
            "enabled":true,"profile":"standard","ffmpegPath":"","recordingDirectory":"",
            "grants":[{"capability":"file_write","targetKind":"directory","target":path,"mode":"allow"}]
        })).unwrap();
        let mut data = json!({"data":{"attachment":{"id":"receipt","name":name,"bytes":payload.len()}}});
        let receipt = verify(temp.path(), &mut data, 1).unwrap();
        assert_eq!(data["data"]["attachment"]["receiptId"], "receipt");
        assert!(deliver(&receipt, &policy, &path, || false).is_err(), "changed authority blocks publishing");
        assert!(!target.join(name).exists());
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        policy.grants[0].mode = "deny".into();
        assert!(deliver(&receipt, &policy, &path, || true).is_err());
        policy.grants[0].mode = "allow".into();
        let output = target.join(name);
        fs::write(&output, b"existing").unwrap();
        assert!(deliver(&receipt, &policy, &path, || true).unwrap_err().contains("FILE_DELIVERY_EXISTS"));
        assert_eq!(fs::read(&output).unwrap(), b"existing");
        fs::remove_file(&output).unwrap();
        let result = deliver(&receipt, &policy, &path, || true).unwrap();
        assert_eq!(result["bytes"], payload.len());
        assert_eq!(fs::read(&output).unwrap(), payload);
        assert_eq!(fs::read(&file).unwrap(), payload);
        assert_eq!(fs::read_dir(&target).unwrap().count(), 1);
        #[cfg(windows)]
        assert_eq!(fs::read(zone_path(&output)).unwrap(), ZONE);
    }
}
