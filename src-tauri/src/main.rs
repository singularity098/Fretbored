// Fretbored desktop app: the web app in a native window (Tauri). All the app's code is the
// web version's own HTML/CSS/JS, embedded at build time; this file only opens the window,
// sends outside links (GitHub) to the system browser and, on Linux, lets the tuner use the
// microphone (WebKitGTK refuses it unless the app allows it).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::webview::NewWindowResponse;
use tauri::{Url, WebviewWindowBuilder};

/// Links that leave the app open in the default browser instead of replacing the app.
fn is_external(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto") && url.host_str() != Some("tauri.localhost")
}

fn open_in_browser(url: &Url) {
    #[cfg(target_os = "linux")]
    let cmd = "xdg-open";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    let _ = std::process::Command::new(cmd).arg(url.as_str()).spawn();
}

/// Buttons and dragging of the custom title bar (`titlebar.js`): the window has no system frame.
#[tauri::command]
fn window_control(window: tauri::WebviewWindow, action: String) {
    match action.as_str() {
        "minimize" => { let _ = window.minimize(); }
        "maximize" => {
            if window.is_maximized().unwrap_or(false) { let _ = window.unmaximize(); }
            else { let _ = window.maximize(); }
        }
        "close" => { let _ = window.close(); }
        "drag" => { let _ = window.start_dragging(); }
        _ => {}
    }
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![window_control])
        .setup(|app| {
            let config = app.config().app.windows[0].clone();
            let window = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .initialization_script(include_str!("titlebar.js"))
                .on_navigation(|url| {
                    if is_external(url) {
                        open_in_browser(url);
                        return false;
                    }
                    true
                })
                .on_new_window(|url, _| {
                    open_in_browser(&url);
                    NewWindowResponse::Deny
                })
                .build()?;

            #[cfg(target_os = "linux")]
            window.with_webview(|webview| {
                use webkit2gtk::glib::Cast;
                use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};
                let view = webview.inner();
                if let Some(settings) = view.settings() {
                    settings.set_enable_media_stream(true);
                    settings.set_enable_webaudio(true);
                    // The metronome starts from a click, but sound that begins later (the
                    // trainer's notes, scheduled beats) must not be held back by autoplay rules.
                    settings.set_media_playback_requires_user_gesture(false);
                }
                // Only microphone/camera requests (the tuner) are granted; others are denied.
                view.connect_permission_request(|_, request| {
                    if request.dynamic_cast_ref::<webkit2gtk::UserMediaPermissionRequest>().is_some() {
                        request.allow();
                    } else {
                        request.deny();
                    }
                    true
                });
            })?;
            #[cfg(not(target_os = "linux"))]
            let _ = window;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Fretbored");
}
