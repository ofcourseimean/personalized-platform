use std::{env, os::windows::process::CommandExt, path::{Path, PathBuf}, process::Command};
use tauri::{Manager, WebviewWindow};
use crate::computer::ComputerRuntime;

#[derive(serde::Deserialize)]
#[serde(rename_all = "PascalCase")]
struct StartApp { name: String, #[serde(rename = "AppID")] app_id: String }

fn application_id(name: &str, apps: Vec<StartApp>) -> Result<String, String> {
    let name = name.trim().to_lowercase();
    if name.is_empty() || name.len() > 400 || name.chars().any(char::is_control) {
        return Err("请填写开始菜单里显示的应用名称。".into());
    }
    let mut matches = apps.into_iter().filter(|app| app.name.to_lowercase() == name);
    let first = matches.next().ok_or("开始菜单里没有找到这个应用，请核对显示名称。")?;
    if matches.any(|app| app.app_id != first.app_id) { return Err("开始菜单里有同名应用。请在目标电脑上手动选择。".into()); }
    let id = first.app_id;
    if id.is_empty() || id.len() > 512 || !id.chars().all(|ch| ch.is_alphanumeric() || ".!_{}-".contains(ch)) {
        return Err("这个开始菜单项无法安全打开。".into());
    }
    Ok(id)
}

fn system_executable(system: &Path, relative: &str) -> PathBuf { system.join("System32").join(relative) }

#[tauri::command]
pub async fn device_link_open_app(window: WebviewWindow, name: String) -> Result<(), String> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) { return Err("请在目标电脑的一隅主窗口确认。".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let system = PathBuf::from(env::var_os("SystemRoot").ok_or("系统目录不可用。")?);
        let output = Command::new(system_executable(&system, "WindowsPowerShell/v1.0/powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; ConvertTo-Json -InputObject @(Get-StartApps | Select-Object Name,AppID) -Compress"])
            .creation_flags(0x0800_0000)
            .output().map_err(|_| "无法读取 Windows 开始菜单。")?;
        if !output.status.success() || output.stdout.len() > 2_000_000 { return Err("无法读取 Windows 开始菜单。".into()); }
        let apps = serde_json::from_slice(&output.stdout).map_err(|_| "开始菜单数据无效。")?;
        let id = application_id(&name, apps)?;
        let runtime = window.state::<ComputerRuntime>();
        let _gate = runtime.desktop_operation.lock().map_err(|_| "当前电脑正在处理另一个操作。")?;
        if runtime.takeover.lock().map_err(|_| "当前电脑正在接管。")?.as_ref()
            .is_some_and(|session| session.expires > std::time::Instant::now()) { return Err("请先结束当前电脑接管。".into()); }
        if !window.is_focused().unwrap_or(false) { return Err("一隅主窗口已离开前台，请重新确认。".into()); }
        Command::new(system.join("explorer.exe")).arg(format!("shell:AppsFolder\\{id}")).spawn()
            .map_err(|_| "Windows 未能接收应用打开请求。")?;
        Ok(())
    }).await.map_err(|_| "启动任务已中断。")?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn app(name: &str, id: &str) -> StartApp { StartApp { name: name.into(), app_id: id.into() } }
    #[test]
    fn only_resolves_exact_local_start_menu_entries() {
        assert_eq!(application_id("  记事本 ", vec![app("记事本", "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App")]).unwrap(), "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App");
        assert!(application_id("记事", vec![app("记事本", "notepad")]).is_err());
        assert!(application_id("记事本", vec![app("记事本", "one"), app("记事本", "two")]).is_err());
        assert!(application_id("记事本", vec![app("记事本", "\" /c whoami")]).is_err());
    }
}
