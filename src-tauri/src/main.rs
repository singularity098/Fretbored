// Fretbored desktop app: the web app in a native window (Tauri). All the app's code is the
// web version's own HTML/CSS/JS, embedded at build time; this file opens the window (restoring
// its size, position and maximised state), keeps the settings in ~/.config/fretbored/, sends
// outside links (GitHub) to the system browser and, on Linux, lets the tuner use the microphone.
// desktop.js (injected into the page) adds the title bar, wheel scrolling and the settings file.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use std::{env, fs};

use serde_json::{json, Value};
use tauri::webview::NewWindowResponse;
use tauri::{LogicalPosition, Manager, Url, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/* ------------------------------------------------------------------------------ Paths */

fn home() -> PathBuf {
    env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

/// An XDG base directory: the variable when it holds an absolute path, otherwise ~/<fallback>.
fn xdg(var: &str, fallback: &str) -> PathBuf {
    match env::var_os(var).map(PathBuf::from) {
        Some(p) if p.is_absolute() => p,
        _ => home().join(fallback),
    }
}

/// ~/.config/fretbored/settings.json — the same JSON as Settings → Backup → Export, so it can
/// be synced to other computers (and a future Android app) or imported into the web app.
fn settings_path() -> PathBuf {
    xdg("XDG_CONFIG_HOME", ".config").join("fretbored").join("settings.json")
}

/// ~/.local/state/fretbored/window.json — window size and position belong to this computer,
/// so they stay out of the (shareable) config folder.
fn window_state_path() -> PathBuf {
    xdg("XDG_STATE_HOME", ".local/state").join("fretbored").join("window.json")
}

/// Shows a path with ~ for the home folder.
fn tilde(p: &Path) -> String {
    match p.strip_prefix(home()) {
        Ok(rest) if !home().as_os_str().is_empty() => format!("~/{}", rest.display()),
        _ => p.display().to_string(),
    }
}

fn mtime(p: &Path) -> Option<SystemTime> {
    fs::metadata(p).and_then(|m| m.modified()).ok()
}

/// Writes through a temporary file and a rename, so a sync tool or a crash never sees half a
/// file. A symlinked settings.json is followed, so the link itself stays in place.
fn write_atomic(path: &Path, data: &str) -> std::io::Result<()> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if let Some(dir) = target.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = target.with_extension("json.tmp");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, &target)
}

/* ------------------------------------------------------------------------------ State */

#[derive(Clone, Copy)]
struct Geometry {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    has_pos: bool,
    maximized: bool,
}

struct AppState {
    /// Modification time of settings.json as last written or read by the app; anything else
    /// means the file was changed from outside (a sync tool) and the page should reload it.
    settings_mtime: Mutex<Option<SystemTime>>,
    /// The last normal (not maximised or minimised) size and position, and the maximised flag.
    geometry: Mutex<Option<Geometry>>,
}

fn load_geometry() -> Option<Geometry> {
    let v: Value = serde_json::from_str(&fs::read_to_string(window_state_path()).ok()?).ok()?;
    let num = |k: &str| v.get(k).and_then(Value::as_f64);
    let (w, h) = (num("width")?, num("height")?);
    if !(w >= 200.0 && h >= 200.0) {
        return None;
    }
    let pos = num("x").zip(num("y"));
    Some(Geometry {
        x: pos.map_or(0.0, |p| p.0),
        y: pos.map_or(0.0, |p| p.1),
        w,
        h,
        has_pos: pos.is_some(),
        maximized: v.get("maximized").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn save_geometry(window: &WebviewWindow) {
    let state = window.state::<AppState>();
    let mut g = state.geometry.lock().unwrap();
    remember_geometry(window, &mut g);
    if let Some(mut geo) = *g {
        geo.maximized = window.is_maximized().unwrap_or(geo.maximized);
        let mut v = json!({ "width": geo.w, "height": geo.h, "maximized": geo.maximized });
        if geo.has_pos {
            v["x"] = json!(geo.x);
            v["y"] = json!(geo.y);
        }
        let _ = write_atomic(&window_state_path(), &serde_json::to_string_pretty(&v).unwrap());
    }
}

/// Records the window's normal size and position (skipped while maximised or minimised, so
/// un-maximising after the next launch returns to the size it had before).
fn remember_geometry(window: &WebviewWindow, g: &mut Option<Geometry>) {
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        if let Some(geo) = g.as_mut() {
            geo.maximized = window.is_maximized().unwrap_or(false);
        }
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let Ok(size) = window.inner_size() else { return };
    let size = size.to_logical::<f64>(scale);
    if size.width < 200.0 || size.height < 200.0 {
        return;
    }
    // Wayland never tells an app where its window is (always 0,0): keep only the size there.
    let pos = window.outer_position().ok().map(|p| p.to_logical::<f64>(scale));
    let pos = pos.filter(|p| !(p.x == 0.0 && p.y == 0.0 && is_wayland()));
    *g = Some(Geometry {
        x: pos.map_or(0.0, |p| p.x),
        y: pos.map_or(0.0, |p| p.y),
        w: size.width,
        h: size.height,
        has_pos: pos.is_some(),
        maximized: false,
    });
}

fn is_wayland() -> bool {
    cfg!(target_os = "linux")
        && env::var("GDK_BACKEND").map_or(true, |b| !b.starts_with("x11"))
        && env::var_os("WAYLAND_DISPLAY").is_some()
}

/// True when the title-bar end of a window at (x, y) would be on one of the screens.
fn on_a_screen(window: &WebviewWindow, x: f64, y: f64, w: f64) -> bool {
    window.available_monitors().unwrap_or_default().iter().any(|m| {
        let s = m.scale_factor();
        let p = m.position().to_logical::<f64>(s);
        let z = m.size().to_logical::<f64>(s);
        let (cx, cy) = (x + w.min(400.0) / 2.0, y + 16.0);
        cx >= p.x && cx < p.x + z.width && cy >= p.y && cy < p.y + z.height
    })
}

/* ------------------------------------------------------------------------------ Commands */

/// Buttons and dragging of the custom title bar (`desktop.js`): the window has no system frame.
#[tauri::command]
fn window_control(window: WebviewWindow, action: String) {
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

/// Saves the settings file (desktop.js sends it whenever the app saves its settings).
#[tauri::command]
fn settings_write(state: tauri::State<AppState>, data: String) -> Result<(), String> {
    serde_json::from_str::<Value>(&data).map_err(|e| e.to_string())?;
    let path = settings_path();
    write_atomic(&path, &data).map_err(|e| format!("{}: {e}", tilde(&path)))?;
    *state.settings_mtime.lock().unwrap() = mtime(&fs::canonicalize(&path).unwrap_or(path));
    Ok(())
}

/// When the window comes back to the front, hands the page settings.json if it changed on disk.
fn check_settings_file(window: &WebviewWindow) {
    let state = window.state::<AppState>();
    let path = fs::canonicalize(settings_path()).unwrap_or_else(|_| settings_path());
    let now = mtime(&path);
    let mut known = state.settings_mtime.lock().unwrap();
    if now.is_none() || now == *known {
        return;
    }
    *known = now;
    if let Ok(text) = fs::read_to_string(&path) {
        let arg = serde_json::to_string(&text).unwrap();
        let _ = window.eval(&format!("window.__fbSettingsChanged && window.__fbSettingsChanged({arg})"));
    }
}

/* ------------------------------------------------------------------------------ Links */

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

/* ------------------------------------------------------------------------------ GStreamer */

/// WebKitGTK plays sound through GStreamer. Inside the AppImage the bundled plugins sit under a
/// mount point that changes on every launch, so GStreamer re-checks every plugin the first time
/// the app makes a sound — one helper process per plugin, several seconds of silence and
/// crackling. Keep the AppImage's plugin cache in its own file (so it no longer fights with the
/// system's cache) and let one helper process check all plugins.
#[cfg(target_os = "linux")]
fn setup_gstreamer() {
    if env::var_os("APPIMAGE").is_none() {
        return;
    }
    let cache = xdg("XDG_CACHE_HOME", ".cache").join("fretbored");
    let _ = fs::create_dir_all(&cache);
    env::set_var("GST_REGISTRY_1_0", cache.join("gstreamer-registry.bin"));
    env::set_var("GST_REGISTRY_REUSE_PLUGIN_SCANNER", "yes");
}

/* ------------------------------------------------------------------------------ Cursor */

/// The AppImage's GTK setup can leave GTK on its default cursor (Adwaita, 24 px) when the
/// desktop announces its own only through XCURSOR_THEME / XCURSOR_SIZE (KDE Plasma does), which
/// made the pointer shrink inside the window. Use those when GTK has nothing better.
#[cfg(target_os = "linux")]
fn match_desktop_cursor() {
    use gtk::prelude::*;
    let Some(s) = gtk::Settings::default() else { return };
    let current = s.gtk_cursor_theme_name().map(|t| t.to_string()).unwrap_or_default();
    if let Ok(theme) = env::var("XCURSOR_THEME") {
        if !theme.is_empty() && (current.is_empty() || current == "Adwaita" || current == "default") {
            s.set_gtk_cursor_theme_name(Some(&theme));
        }
    }
    let size = env::var("XCURSOR_SIZE").ok().and_then(|v| v.trim().parse::<i32>().ok());
    if let Some(size) = size.filter(|&n| (8..=256).contains(&n)) {
        let cur = s.gtk_cursor_theme_size();
        if cur == 0 || cur == 24 {
            s.set_gtk_cursor_theme_size(size);
        }
    }
}

/* ------------------------------------------------------------------------------ Main */

fn main() {
    #[cfg(target_os = "linux")]
    setup_gstreamer();

    let settings_file = settings_path();
    let settings_text = fs::read_to_string(&settings_file).ok();
    let init = format!(
        "window.__FB_DESKTOP = {{ settingsFile: {}, settingsPath: {} }};\n{}",
        serde_json::to_string(&settings_text).unwrap(),
        serde_json::to_string(&tilde(&settings_file)).unwrap(),
        include_str!("desktop.js")
    );
    let geometry = load_geometry();

    tauri::Builder::default()
        .manage(AppState {
            settings_mtime: Mutex::new(mtime(&fs::canonicalize(&settings_file).unwrap_or(settings_file.clone()))),
            geometry: Mutex::new(geometry),
        })
        .invoke_handler(tauri::generate_handler![window_control, settings_write])
        .setup(move |app| {
            let mut config = app.config().app.windows[0].clone();
            config.visible = false; // shown once its size and place are restored
            if let Some(g) = geometry {
                config.width = g.w;
                config.height = g.h;
            }
            config.center = true; // until a saved position is applied below
            let window = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .initialization_script(&init)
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

            if let Some(g) = geometry.filter(|g| g.has_pos && on_a_screen(&window, g.x, g.y, g.w)) {
                let _ = window.set_position(LogicalPosition::new(g.x, g.y));
            }
            if geometry.is_some_and(|g| g.maximized) {
                let _ = window.maximize();
            }
            let _ = window.show();

            let w = window.clone();
            window.on_window_event(move |event| match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    let state = w.state::<AppState>();
                    remember_geometry(&w, &mut state.geometry.lock().unwrap());
                }
                WindowEvent::CloseRequested { .. } => save_geometry(&w),
                WindowEvent::Focused(true) => check_settings_file(&w),
                _ => {}
            });

            #[cfg(target_os = "linux")]
            match_desktop_cursor();

            #[cfg(target_os = "linux")]
            window.with_webview(|webview| {
                use webkit2gtk::glib::Cast;
                use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};
                let view = webview.inner();
                if let Some(settings) = view.settings() {
                    settings.set_enable_media_stream(true);
                    settings.set_enable_webaudio(true);
                    settings.set_enable_smooth_scrolling(true);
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
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Fretbored");
}
