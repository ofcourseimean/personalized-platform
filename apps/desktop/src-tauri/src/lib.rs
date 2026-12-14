mod commands;
mod save_exit;
mod device_sync;
mod device_link;
mod config_handoff;
mod config_handoff_grants;
mod heart_rate;
mod music_companion;
mod lyrics_lookup;
mod companion_asset_protocol;
mod companion_pointer;
mod pixel_desktop;
mod companion_feedback;
mod companion_lyrics;
mod computer;
mod local_voice;
mod repositories;
mod services;
mod web_search;
mod public_web;
mod browser_bridge;
mod managed_browser;
mod experience_covers;
#[cfg(test)]
mod spikes;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager, State,
};

struct BackgroundWakeRuntime {
    enabled: AtomicBool,
}

impl BackgroundWakeRuntime {
    fn new() -> Self {
        Self { enabled: AtomicBool::new(false) }
    }
}

struct DeviceLinkBackgroundRuntime {
    enabled: AtomicBool,
}

impl DeviceLinkBackgroundRuntime {
    fn new() -> Self {
        Self { enabled: AtomicBool::new(false) }
    }
}

#[tauri::command]
fn set_background_wake_runtime(enabled: bool, runtime: State<'_, BackgroundWakeRuntime>) {
    runtime.enabled.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
fn device_link_set_background(enabled: bool, runtime: State<'_, DeviceLinkBackgroundRuntime>) {
    runtime.enabled.store(enabled, Ordering::SeqCst);
}

fn install_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let interact = MenuItem::with_id(app, "companion-interactive", "显示伙伴并交谈", true, None::<&str>)?;
    let quiet = MenuItem::with_id(app, "companion-quiet", "安静显示（鼠标穿透）", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "companion-hide", "隐藏伙伴", true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "computer-stop", "立即停止伙伴操作", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open-main", "打开一隅", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出一隅", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&interact, &quiet, &hide, &stop, &open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("yiyu-main")
        .menu(&menu)
        .tooltip("一隅")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "companion-interactive" => { let _ = app.emit_to("main", "companion:tray-action", "interactive"); }
            "companion-quiet" => { let _ = app.emit_to("main", "companion:tray-action", "quiet"); }
            "companion-hide" => { let _ = app.emit_to("main", "companion:tray-action", "hide"); }
            "computer-stop" => {
                browser_bridge::cancel_all(&app.state::<browser_bridge::BrowserRuntime>());
                managed_browser::cancel_all(&app.state::<managed_browser::ManagedBrowserRuntime>());
                let stopped = computer::emergency_stop(&app.state::<computer::ComputerRuntime>());
                let _ = app.emit_to("main", "computer:emergency-stop", stopped);
            }
            "open-main" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => { if !save_exit::request(app) { app.exit(0); } },
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(commands::CompanionAssetScope::default())
        .manage(local_voice::LocalVoiceState::default())
        .manage(heart_rate::HeartRateRuntime::default())
        .manage(music_companion::MusicRuntime::default())
        .manage(lyrics_lookup::LyricsRuntime::default())
        .manage(experience_covers::CoverRuntime::default())
        .manage(companion_feedback::CompanionFeedbackRuntime::default())
        .manage(pixel_desktop::PixelDesktopRuntime::default())
        .manage(companion_lyrics::CompanionLyricsRuntime::default())
        .register_asynchronous_uri_scheme_protocol("yiyu-companion", |context, request, responder| {
            let app = context.app_handle().clone();
            let webview_label = context.webview_label().to_string();
            std::thread::spawn(move || {
                responder.respond(companion_asset_protocol::respond(&app, &webview_label, request));
            });
        })
        .manage(BackgroundWakeRuntime::new())
        .manage(save_exit::ExitGuard::default())
        .manage(DeviceLinkBackgroundRuntime::new())
        .manage(device_link::DeviceLinkRuntime::default())
        .manage(computer::ComputerRuntime::default())
        .manage(browser_bridge::BrowserRuntime::default())
        .manage(managed_browser::ManagedBrowserRuntime::default())
        .setup(|app| {
            repositories::install_panic_marker(app.handle())?;
            install_tray(app)?;
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_exit::library_exit_state,
            device_sync::device_sync_request,
            device_link::device_link_open_app,
            device_link::device_link_open_url,
            device_link::device_link_default_receive_dir,
            device_link::device_link_stage_file,
            device_link::device_link_commit_file,
            device_link::device_link_discard_file,
            device_link::device_link_open_saved_file,
            device_link::device_link_read_file_chunk,
            device_link_set_background,
            config_handoff::device_config_native,
            managed_browser::managed_browser_configure,
            managed_browser::managed_browser_status,
            managed_browser::managed_browser_cancel,
            managed_browser::managed_browser_request,
            managed_browser::workflow::managed_browser_workflow,
            managed_browser::forms::managed_browser_form,
            managed_browser::managed_browser_deliver_attachment,
            managed_browser::managed_browser_creator_activity,
            managed_browser::managed_browser_login,
            managed_browser::managed_browser_finish_login,
            managed_browser::recording::managed_browser_record,
            managed_browser::managed_browser_clear_session,
            browser_bridge::browser_bridge_configure,
            browser_bridge::browser_bridge_status,
            browser_bridge::browser_bridge_connect,
            browser_bridge::browser_bridge_disconnect,
            browser_bridge::browser_bridge_cancel,
            browser_bridge::browser_bridge_request,
            browser_bridge::browser_bridge_export,
            browser_bridge::browser_bridge_record_begin,
            browser_bridge::browser_bridge_record_status,
            browser_bridge::browser_bridge_record_control,
            browser_bridge::browser_bridge_setup,
            companion_pointer::companion_primary_button_down,
            companion_feedback::companion_feedback_publish,
            companion_feedback::companion_feedback_subscribe,
            companion_feedback::companion_feedback_unsubscribe,
            companion_feedback::companion_feedback_request,
            companion_lyrics::companion_lyrics_publish,
            companion_lyrics::companion_lyrics_subscribe,
            companion_lyrics::companion_lyrics_unsubscribe,
            companion_lyrics::companion_lyrics_request,
            heart_rate::heart_rate_scan,
            heart_rate::heart_rate_connect,
            heart_rate::heart_rate_disconnect,
            heart_rate::heart_rate_status,
            music_companion::music_companion_enable,
            music_companion::music_companion_snapshot,
            music_companion::music_companion_control,
            lyrics_lookup::lyrics_lookup_enable,
            lyrics_lookup::lyrics_lookup,
            commands::health_check,
            commands::get_storage_status,
            commands::configure_storage,
            commands::create_diagnostic_bundle,
            commands::load_library,
            commands::save_library,
            commands::save_recovery_draft,
            commands::load_recovery_drafts,
            commands::clear_recovery_draft,
            commands::search_library,
            commands::import_image_asset,
            commands::import_companion_video_asset,
            commands::read_image_asset,
            commands::set_companion_asset_scope,
            commands::read_companion_image_asset,
            commands::delete_image_asset,
            commands::import_audio_track,
            commands::read_audio_track,
            commands::delete_audio_track,
            commands::store_secret,
            commands::has_secret,
            commands::delete_secret,
            commands::companion_chat_completion,
            commands::companion_chat_completion_stream,
            web_search::web_search,
            public_web::public_web_read,
            public_web::public_web_live_status,
            experience_covers::experience_cover_search,
            experience_covers::experience_cover_link,
            experience_covers::experience_cover_image,
            commands::elevenlabs_text_to_speech,
            commands::elevenlabs_speech_to_text,
            commands::elevenlabs_realtime_scribe_token,
            local_voice::local_voice_status,
            local_voice::local_voice_install_models,
            local_voice::local_voice_cancel_install,
            local_voice::local_voice_enroll,
            local_voice::local_voice_delete_profile,
            local_voice::local_voice_start,
            local_voice::local_voice_process_pcm,
            local_voice::local_voice_stop,
            set_background_wake_runtime,
            computer::computer_execute,
            computer::reply_links::open_reply_link,
            pixel_desktop::pixel_desktop_watch,
            pixel_desktop::pixel_pet_activation,
            pixel_desktop::pixel_pet_activation_subscribe,
            pixel_desktop::pixel_pet_activation_unsubscribe,
            computer::computer_takeover,
            computer::computer_status,
            computer::computer_emergency_stop,
            computer::computer_detect_ffmpeg,
            commands::create_backup,
            commands::ensure_daily_backup,
            commands::list_backups,
            commands::preview_backup,
            commands::restore_backup,
            commands::preview_saved_backup,
            commands::restore_saved_backup,
            commands::write_export_bundle,
            commands::create_vault,
            commands::unlock_vault,
            commands::save_vault,
            commands::vault_unlocked,
            commands::lock_vault,
            commands::lock_all_vaults,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let background_enabled = window
                    .app_handle()
                    .state::<BackgroundWakeRuntime>()
                    .enabled
                    .load(Ordering::SeqCst)
                    || window
                        .app_handle()
                        .state::<DeviceLinkBackgroundRuntime>()
                        .enabled
                        .load(Ordering::SeqCst);
                let computer_active = window.app_handle().state::<computer::ComputerRuntime>().is_active();
                if should_hide_with_window(window.label(), background_enabled || computer_active) {
                    api.prevent_close();
                    let _ = window.hide();
                } else if should_exit_with_window(window.label(), background_enabled) {
                    if save_exit::request(window.app_handle()) { api.prevent_close(); }
                    else { window.app_handle().exit(0); }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run Yiyu desktop application");
}

fn should_hide_with_window(label: &str, background_enabled: bool) -> bool {
    label == "main" && background_enabled
}

fn should_exit_with_window(label: &str, background_enabled: bool) -> bool {
    label == "main" && !background_enabled
}

#[cfg(test)]
mod lifecycle_tests {
    use super::{should_exit_with_window, should_hide_with_window};

    #[test]
    fn closing_main_hides_for_background_wake_and_otherwise_exits() {
        assert!(should_hide_with_window("main", true));
        assert!(!should_exit_with_window("main", true));
        assert!(!should_hide_with_window("main", false));
        assert!(should_exit_with_window("main", false));
        assert!(!should_hide_with_window("companion", true));
        assert!(!should_exit_with_window("companion", false));
    }
}
