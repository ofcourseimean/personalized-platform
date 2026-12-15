// The user chooses the scope. No path or dialog text is accepted from the model.
use windows::{
    Win32::{
        Foundation::ERROR_CANCELLED,
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        },
        UI::Shell::{
            FOS_DONTADDTORECENT, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PICKFOLDERS,
            FileOpenDialog, IFileOpenDialog, SIGDN_FILESYSPATH,
        },
    },
    core::{Result as WinResult, w},
};

fn choose() -> WinResult<Option<String>> {
    // The dialog and returned COM objects live on this dedicated STA thread.
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()?
                | FOS_PICKFOLDERS
                | FOS_FORCEFILESYSTEM
                | FOS_DONTADDTORECENT
                | FOS_NOCHANGEDIR,
        )?;
        dialog.SetTitle(w!(
            "一隅 · 选择待发送文件所在的文件夹（仅本次查找，发送前仍需确认）"
        ))?;
        dialog.SetOkButtonLabel(w!("仅本次查找"))?;
        if let Err(error) = dialog.Show(None) {
            if error.code() == ERROR_CANCELLED.to_hresult() {
                return Ok(None);
            }
            return Err(error);
        }
        let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let value = path.to_string();
        CoTaskMemFree(Some(path.0.cast()));
        Ok(Some(value?))
    }
}

#[tauri::command]
pub async fn choose_transfer_directory(
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("仅主窗口可选择本次查找范围".into());
    }
    tauri::async_runtime::spawn_blocking(|| {
        std::thread::spawn(|| {
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
                .ok()
                .map_err(|_| "无法初始化文件夹选择器")?;
            let result = choose();
            unsafe { CoUninitialize() };
            let Some(path) = result.map_err(|_| "无法打开文件夹选择器")? else {
                return Ok(None);
            };
            let folder = std::path::Path::new(&path)
                .canonicalize()
                .map_err(|_| "无法读取所选目录")?;
            if folder.parent().is_none() || !folder.is_dir() {
                return Err("请选择具体文件夹，不能选择整个磁盘");
            }
            Ok(Some(crate::computer::display_local_path(&folder)))
        })
        .join()
        .map_err(|_| "文件夹选择中断")?
    })
    .await
    .map_err(|_| "文件夹选择失败".to_string())?
    .map_err(str::to_string)
}
