// Fretbored desktop app: the web app in a native window (Tauri). All the app's code is the
// web version's own HTML/CSS/JS, embedded at build time; this file opens the window (restoring
// its size, position, maximised state and zoom), draws the title bar (a GTK widget above the
// page, so the page's scrollbar ends below it), keeps the settings in ~/.config/fretbored/
// (gzipped), sends outside links (GitHub) to the system browser and, on Linux, lets the tuner
// use the microphone; framerate.rs lets WebKit run at a 120/144 Hz screen's rate. desktop.js
// (injected into the page) adds wheel scrolling, zoom keys, a frame-rate overlay, the
// theme colours for the title bar and the settings file.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use std::{env, fs};

use serde_json::{json, Value};
use tauri::webview::NewWindowResponse;
use tauri::{LogicalPosition, LogicalSize, Manager, Url, WebviewWindow, WebviewWindowBuilder, WindowEvent};

#[cfg(target_os = "linux")]
mod framerate;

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

/// ~/.config/fretbored/settings.json.gz — the same JSON as Settings → Backup → Export,
/// gzip-compressed (the trainer's statistics grow over time), so it can be synced to other
/// computers (and a future Android app); `zcat` shows it, and once unpacked it imports into the
/// web app.
fn settings_path() -> PathBuf {
    xdg("XDG_CONFIG_HOME", ".config").join("fretbored").join("settings.json.gz")
}

/// The uncompressed settings.json earlier versions wrote; read once, then replaced by the .gz.
fn legacy_settings_path() -> PathBuf {
    settings_path().with_extension("")
}

/// ~/.local/state/fretbored/ — window size and position, zoom and the display choice belong to
/// this computer, so they stay out of the (shareable) config folder.
fn state_dir() -> PathBuf {
    xdg("XDG_STATE_HOME", ".local/state").join("fretbored")
}

fn window_state_path() -> PathBuf {
    state_dir().join("window.json")
}

/// Exists while a launch on native Wayland is starting: still there at the next launch means
/// that launch crashed, and the app goes back to X11.
fn wayland_marker() -> PathBuf {
    state_dir().join("wayland-starting")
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
/// file. A symlinked file is followed, so the link itself stays in place.
fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if let Some(dir) = target.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut name = target.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    let tmp = target.with_file_name(name);
    fs::write(&tmp, data)?;
    fs::rename(&tmp, &target)
}

/// The settings JSON: from settings.json.gz, or from an older uncompressed settings.json.
fn read_settings() -> Option<String> {
    if let Ok(bytes) = fs::read(settings_path()) {
        let mut text = String::new();
        if flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut text).is_ok() {
            return Some(text);
        }
        // Not gzip after all (unpacked by hand and renamed?): take it as plain JSON.
        return String::from_utf8(bytes).ok();
    }
    fs::read_to_string(legacy_settings_path()).ok()
}

fn gzip(text: &str) -> std::io::Result<Vec<u8>> {
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    enc.write_all(text.as_bytes())?;
    enc.finish()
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

/// What window.json keeps besides the geometry.
#[derive(Clone)]
struct Local {
    geometry: Option<Geometry>,
    /// Page zoom (Ctrl +/−, Ctrl+wheel), 1.0 = 100 %.
    zoom: f64,
    /// Run on native Wayland instead of X11 (XWayland) — smoother on high-refresh screens.
    wayland: bool,
    /// "Full refresh rate": lets WebKit follow a 120/144 Hz screen (framerate.rs). On by default.
    full_rate: bool,
    /// The frame-rate overlay (Ctrl+Shift+F).
    fps: bool,
    /// The title bar's colours from the current theme, so the next launch starts with them.
    colors: Option<Value>,
}

struct AppState {
    /// Modification time of the settings file as last written or read by the app; anything else
    /// means the file was changed from outside (a sync tool) and the page should reload it.
    settings_mtime: Mutex<Option<SystemTime>>,
    local: Mutex<Local>,
    /// Bumped on every move/resize; a geometry is only recorded once things settle (see below).
    geometry_gen: AtomicU64,
}

fn load_local() -> Local {
    let v: Value = fs::read_to_string(window_state_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let num = |k: &str| v.get(k).and_then(Value::as_f64);
    let geometry = num("width").zip(num("height")).filter(|(w, h)| *w >= 200.0 && *h >= 200.0).map(|(w, h)| {
        let pos = num("x").zip(num("y"));
        Geometry {
            x: pos.map_or(0.0, |p| p.0),
            y: pos.map_or(0.0, |p| p.1),
            w,
            h,
            has_pos: pos.is_some(),
            maximized: v.get("maximized").and_then(Value::as_bool).unwrap_or(false),
        }
    });
    Local {
        geometry,
        zoom: num("zoom").filter(|z| (0.3..=3.0).contains(z)).unwrap_or(1.0),
        wayland: v.get("wayland").and_then(Value::as_bool).unwrap_or(false),
        full_rate: v.get("fullRate").and_then(Value::as_bool).unwrap_or(true),
        fps: v.get("fps").and_then(Value::as_bool).unwrap_or(false),
        colors: v.get("colors").filter(|c| c.is_object()).cloned(),
    }
}

fn write_local(local: &Local) {
    let mut v = json!({ "zoom": local.zoom, "wayland": local.wayland, "fullRate": local.full_rate, "fps": local.fps });
    if let Some(geo) = local.geometry {
        v["width"] = json!(geo.w);
        v["height"] = json!(geo.h);
        v["maximized"] = json!(geo.maximized);
        if geo.has_pos {
            v["x"] = json!(geo.x);
            v["y"] = json!(geo.y);
        }
    }
    if let Some(c) = &local.colors {
        v["colors"] = c.clone();
    }
    let _ = write_atomic(&window_state_path(), serde_json::to_string_pretty(&v).unwrap().as_bytes());
}

fn save_local(window: &WebviewWindow) {
    let state = window.state::<AppState>();
    let mut local = state.local.lock().unwrap();
    remember_geometry(window, &mut local.geometry);
    if let Some(geo) = local.geometry.as_mut() {
        geo.maximized = window.is_maximized().unwrap_or(geo.maximized);
    }
    write_local(&local);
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

/// A move or resize: record the geometry once nothing has changed for 400 ms. When the window
/// maximises, GTK reports the new (full-screen) size before it reports the maximised state, so
/// recording right away saved the maximised size as the normal one — un-maximising after the
/// next launch then stayed full size.
fn geometry_changed(window: &WebviewWindow) {
    let gen = window.state::<AppState>().geometry_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let w = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        let w2 = w.clone();
        let _ = w.run_on_main_thread(move || {
            let state = w2.state::<AppState>();
            if state.geometry_gen.load(Ordering::SeqCst) == gen {
                remember_geometry(&w2, &mut state.local.lock().unwrap().geometry);
            }
        });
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

/// The title bar's buttons call this through the page (`__fbClose`) so the app can save first.
#[tauri::command]
fn window_control(window: WebviewWindow, action: String) {
    match action.as_str() {
        "minimize" => { let _ = window.minimize(); }
        "maximize" => {
            if window.is_maximized().unwrap_or(false) { let _ = window.unmaximize(); }
            else { let _ = window.maximize(); }
        }
        "close" => { let _ = window.close(); }
        _ => {}
    }
}

/// Saves the settings file, gzipped (desktop.js sends it whenever the app saves its settings).
#[tauri::command]
fn settings_write(state: tauri::State<AppState>, data: String) -> Result<(), String> {
    serde_json::from_str::<Value>(&data).map_err(|e| e.to_string())?;
    let path = settings_path();
    let bytes = gzip(&data).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes).map_err(|e| format!("{}: {e}", tilde(&path)))?;
    *state.settings_mtime.lock().unwrap() = mtime(&fs::canonicalize(&path).unwrap_or(path));
    // The uncompressed file of earlier versions now only holds outdated settings.
    let legacy = legacy_settings_path();
    if fs::symlink_metadata(&legacy).is_ok_and(|m| m.is_file()) {
        let _ = fs::remove_file(legacy);
    }
    Ok(())
}

/// When the window comes back to the front, hands the page the settings if the file changed.
fn check_settings_file(window: &WebviewWindow) {
    let state = window.state::<AppState>();
    let path = fs::canonicalize(settings_path()).unwrap_or_else(|_| settings_path());
    let now = mtime(&path);
    let mut known = state.settings_mtime.lock().unwrap();
    if now.is_none() || now == *known {
        return;
    }
    *known = now;
    if let Some(text) = read_settings() {
        let arg = serde_json::to_string(&text).unwrap();
        let _ = window.eval(&format!("window.__fbSettingsChanged && window.__fbSettingsChanged({arg})"));
    }
}

/// Page zoom from Ctrl +/−/0 and Ctrl+wheel (desktop.js); remembered for the next launch.
#[tauri::command]
fn set_zoom(window: WebviewWindow, level: f64) {
    let level = level.clamp(0.3, 3.0);
    let _ = window.set_zoom(level);
    let state = window.state::<AppState>();
    let mut local = state.local.lock().unwrap();
    local.zoom = level;
    write_local(&local);
}

/// The switches in Settings → Desktop app: "wayland" (next launch), "fullRate" (now, fully
/// after a restart) and "fps" (the frame-rate overlay).
#[tauri::command]
fn set_option(window: WebviewWindow, key: String, on: bool) {
    let state = window.state::<AppState>();
    let mut local = state.local.lock().unwrap();
    match key.as_str() {
        "wayland" => local.wayland = on,
        "fps" => local.fps = on,
        "fullRate" => {
            local.full_rate = on;
            #[cfg(target_os = "linux")]
            {
                framerate::ENABLED.store(on, Ordering::Relaxed);
                let _ = window.with_webview(move |w| {
                    framerate::prefer_60fps(&w.inner(), Some(!on));
                });
            }
        }
        _ => return,
    }
    write_local(&local);
}

/// Frame-rate overlay: WebKit version, display backend, screens and how WebKit paces frames
/// (framerate.rs). Async so it can wait for the main thread, where GTK must be called.
#[tauri::command]
async fn render_info(window: WebviewWindow) -> Value {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = window.with_webview(move |w| {
            let _ = tx.send(framerate::info(&w.inner()));
        });
        rx.recv_timeout(Duration::from_secs(2)).unwrap_or(Value::Null)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Value::Null
    }
}

/// The overlay polls this once a second: how often WebKit waited for the screen's vblank.
#[tauri::command]
fn render_counters() -> Value {
    #[cfg(target_os = "linux")]
    return framerate::counters();
    #[cfg(not(target_os = "linux"))]
    Value::Null
}

/// The page finished loading: a native-Wayland launch got this far, so it works.
#[tauri::command]
fn page_ready() {
    let _ = fs::remove_file(wayland_marker());
}

/// The theme's colours for the title bar (desktop.js sends them at load and on theme changes).
#[tauri::command]
fn titlebar_colors(window: WebviewWindow, colors: Value) {
    let Some(obj) = colors.as_object() else { return };
    // Only plain colour values reach the GTK style sheet.
    let ok = obj.values().all(|v| {
        v.as_str().is_some_and(|s| s.len() < 48 && s.chars().all(|c| c.is_ascii_alphanumeric() || "#(),. %".contains(c)))
    });
    if !ok {
        return;
    }
    window.state::<AppState>().local.lock().unwrap().colors = Some(colors.clone());
    #[cfg(target_os = "linux")]
    {
        let _ = window.run_on_main_thread(move || titlebar::set_colors(&colors));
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

/* ------------------------------------------------------------------------------ Title bar */

/// The window has no system frame; this GTK bar sits above the web view in the window's box,
/// so the page (and its scrollbar) starts below it. Minimise / maximise / close only — the app
/// name is already in the page header. Drag to move, double-click to maximise, the top edge
/// and corners resize. Colours come from the app theme via `titlebar_colors`.
#[cfg(target_os = "linux")]
mod titlebar {
    use gtk::gdk::{EventType, WindowEdge};
    use gtk::glib::Propagation;
    use gtk::prelude::*;
    use serde_json::Value;
    use std::cell::RefCell;

    pub const HEIGHT: i32 = 32;

    thread_local! {
        static UI: RefCell<Option<(gtk::CssProvider, Option<webkit2gtk::WebView>)>> = const { RefCell::new(None) };
        /// Where the left button went down on the bar, until the drag starts or it is released.
        static PRESSED: std::cell::Cell<Option<(f64, f64)>> = const { std::cell::Cell::new(None) };
    }

    fn color(c: &Value, key: &str, fallback: &str) -> String {
        c.get(key).and_then(Value::as_str).unwrap_or(fallback).to_string()
    }

    fn css(c: &Value) -> String {
        let (bg, text, muted, hover, border) = (
            color(c, "bg", "#0c0f14"),
            color(c, "text", "#e8ecf4"),
            color(c, "muted", "#a7b0c2"),
            color(c, "hover", "#1a2130"),
            color(c, "border", "rgba(255,255,255,0.07)"),
        );
        format!(
            "window.fb-window {{ background-color: {bg}; }}
             .fb-bar {{ background-color: {bg}; background-image: none; border-bottom: 1px solid {border}; }}
             .fb-btn {{ background: none; border: none; box-shadow: none; border-radius: 0; outline: none;
                        padding: 0; margin: 0; min-width: 44px; min-height: {h}px; color: {muted}; }}
             .fb-btn:hover {{ background-color: {hover}; color: {text}; }}
             .fb-close:hover {{ background-color: #e5484d; color: #ffffff; }}",
            h = HEIGHT - 1
        )
    }

    pub fn set_colors(c: &Value) {
        UI.with(|ui| {
            if let Some((provider, view)) = ui.borrow().as_ref() {
                let _ = provider.load_from_data(css(c).as_bytes());
                // The page background while the web view catches up with a resize.
                if let (Some(view), Ok(rgba)) = (view, color(c, "bg", "").parse::<gtk::gdk::RGBA>()) {
                    webkit2gtk::WebViewExt::set_background_color(view, &rgba);
                }
            }
        });
    }

    pub fn set_webview(view: webkit2gtk::WebView) {
        UI.with(|ui| {
            if let Some(u) = ui.borrow_mut().as_mut() {
                u.1 = Some(view);
            }
        });
    }

    /// The resize edge under the pointer (5 px, like tao's border for frameless windows).
    fn edge_at(win: &gtk::Window, x_root: f64, y_root: f64) -> Option<WindowEdge> {
        if win.is_maximized() || !win.is_resizable() {
            return None;
        }
        let gdk_win = win.window()?;
        let (left, top) = gdk_win.position();
        let w = gdk_win.width();
        let b = 5.0 * gdk_win.scale_factor() as f64;
        let (x, y) = (x_root - left as f64, y_root - top as f64);
        let (at_left, at_right, at_top) = (x < b, x >= w as f64 - b, y < b);
        match (at_top, at_left, at_right) {
            (true, true, _) => Some(WindowEdge::NorthWest),
            (true, _, true) => Some(WindowEdge::NorthEast),
            (true, _, _) => Some(WindowEdge::North),
            (_, true, _) => Some(WindowEdge::West),
            (_, _, true) => Some(WindowEdge::East),
            _ => None,
        }
    }

    fn press(widget: &impl IsA<gtk::Widget>, ev: &gtk::gdk::EventButton, on_bar: bool) -> Propagation {
        let Some(win) = widget.toplevel().and_then(|t| t.downcast::<gtk::Window>().ok()) else {
            return Propagation::Proceed;
        };
        if ev.button() != 1 {
            return Propagation::Proceed;
        }
        let (xr, yr) = ev.root();
        if let Some(edge) = edge_at(&win, xr, yr) {
            win.begin_resize_drag(edge, 1, xr as i32, yr as i32, ev.time());
            return Propagation::Stop;
        }
        if !on_bar {
            return Propagation::Proceed; // a click on a button
        }
        match ev.event_type() {
            EventType::DoubleButtonPress => {
                PRESSED.with(|p| p.set(None));
                if win.is_maximized() { win.unmaximize() } else { win.maximize() }
            }
            // The move starts once the pointer has moved a little (see `motion`): starting it on
            // the press hands the pointer to the window manager, and a double-click never arrives.
            EventType::ButtonPress => PRESSED.with(|p| p.set(Some((xr, yr)))),
            _ => {}
        }
        Propagation::Stop
    }

    fn motion(widget: &gtk::EventBox, ev: &gtk::gdk::EventMotion) -> Propagation {
        let Some((x0, y0)) = PRESSED.with(|p| p.get()) else { return Propagation::Proceed };
        if !ev.state().contains(gtk::gdk::ModifierType::BUTTON1_MASK) {
            PRESSED.with(|p| p.set(None));
            return Propagation::Proceed;
        }
        let (xr, yr) = ev.root();
        if (xr - x0).abs() + (yr - y0).abs() < 4.0 {
            return Propagation::Stop;
        }
        PRESSED.with(|p| p.set(None));
        if let Some(win) = widget.toplevel().and_then(|t| t.downcast::<gtk::Window>().ok()) {
            win.begin_move_drag(1, x0 as i32, y0 as i32, ev.time());
        }
        Propagation::Stop
    }

    fn icon(kind: &'static str) -> gtk::DrawingArea {
        let area = gtk::DrawingArea::new();
        area.set_size_request(12, 12);
        area.set_halign(gtk::Align::Center);
        area.set_valign(gtk::Align::Center);
        area.connect_draw(move |a, cr| {
            let c = a.style_context().color(a.state_flags());
            cr.set_source_rgba(c.red(), c.green(), c.blue(), c.alpha());
            cr.set_line_width(1.2);
            match kind {
                "minimize" => {
                    cr.move_to(1.0, 6.5);
                    cr.line_to(11.0, 6.5);
                }
                "maximize" => cr.rectangle(1.5, 1.5, 9.0, 9.0),
                _ => {
                    cr.move_to(1.5, 1.5);
                    cr.line_to(10.5, 10.5);
                    cr.move_to(10.5, 1.5);
                    cr.line_to(1.5, 10.5);
                }
            }
            let _ = cr.stroke();
            Propagation::Proceed
        });
        area
    }

    /// Builds the bar into the window's box above the web view. `on_button` gets the action.
    pub fn build(vbox: &gtk::Box, win: &gtk::Window, colors: &Value, on_button: impl Fn(&'static str) + Clone + 'static) {
        let provider = gtk::CssProvider::new();
        if let Some(screen) = gtk::gdk::Screen::default() {
            gtk::StyleContext::add_provider_for_screen(&screen, &provider, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
        win.style_context().add_class("fb-window");
        UI.with(|ui| *ui.borrow_mut() = Some((provider, None)));
        set_colors(colors);

        let bar = gtk::EventBox::new();
        bar.style_context().add_class("fb-bar");
        bar.set_size_request(-1, HEIGHT);
        let row = gtk::Box::new(gtk::Orientation::Horizontal, 0);
        row.pack_start(&gtk::Box::new(gtk::Orientation::Horizontal, 0), true, true, 0);
        for (kind, label) in [("minimize", "Minimize"), ("maximize", "Maximize"), ("close", "Close")] {
            let btn = gtk::Button::new();
            btn.set_relief(gtk::ReliefStyle::None);
            btn.set_can_focus(false);
            btn.set_tooltip_text(Some(label));
            btn.style_context().add_class("fb-btn");
            if kind == "close" {
                btn.style_context().add_class("fb-close");
            }
            btn.add(&icon(kind));
            btn.connect_button_press_event(|b, ev| press(b, ev, false));
            let cb = on_button.clone();
            btn.connect_clicked(move |_| cb(kind));
            row.pack_start(&btn, false, false, 0);
        }
        bar.add(&row);
        bar.add_events(gtk::gdk::EventMask::BUTTON1_MOTION_MASK | gtk::gdk::EventMask::BUTTON_RELEASE_MASK);
        bar.connect_button_press_event(|b, ev| press(b, ev, true));
        bar.connect_motion_notify_event(motion);
        bar.connect_button_release_event(|_, _| {
            PRESSED.with(|p| p.set(None));
            Propagation::Proceed
        });
        vbox.pack_start(&bar, false, false, 0);
        vbox.reorder_child(&bar, 0);
        bar.show_all();
    }
}

/* ------------------------------------------------------------------------------ Wayland */

/// The AppImage's GTK hook sets GDK_BACKEND=x11 (GTK apps in AppImages used to crash on
/// Wayland), so the app runs through XWayland, where WebKitGTK draws at a fixed 60 fps and
/// resizes less cleanly. The "Native Wayland" switch (Settings, desktop only) runs it on
/// Wayland instead. If such a launch never gets as far as loading the page, the next launch
/// finds the marker file, goes back to X11 and says so. Returns (available, failed).
#[cfg(target_os = "linux")]
fn choose_backend(local: &mut Local) -> (bool, bool) {
    let available = env::var_os("WAYLAND_DISPLAY").is_some();
    let marker = wayland_marker();
    if !available || !local.wayland {
        let _ = fs::remove_file(&marker);
        return (available, false);
    }
    if marker.exists() {
        let _ = fs::remove_file(&marker);
        local.wayland = false;
        write_local(local);
        return (available, true);
    }
    let _ = fs::create_dir_all(state_dir());
    let _ = fs::write(&marker, b"");
    env::set_var("GDK_BACKEND", "wayland");
    (available, false)
}

/* ------------------------------------------------------------------------------ Main */

fn main() {
    #[cfg(target_os = "linux")]
    setup_gstreamer();

    let mut local = load_local();
    #[cfg(target_os = "linux")]
    let (wayland_available, wayland_failed) = choose_backend(&mut local);
    #[cfg(not(target_os = "linux"))]
    let (wayland_available, wayland_failed) = (false, false);

    let settings_file = settings_path();
    let init = format!(
        "window.__FB_DESKTOP = {};\n{}",
        json!({
            "settingsFile": read_settings(),
            "settingsPath": tilde(&settings_file),
            "zoom": local.zoom,
            "wayland": local.wayland,
            "waylandAvailable": wayland_available,
            "waylandFailed": wayland_failed,
            "fullRate": local.full_rate,
            "fps": local.fps,
        }),
        include_str!("desktop.js")
    );
    #[cfg(target_os = "linux")]
    framerate::ENABLED.store(local.full_rate, Ordering::Relaxed);
    let full_rate = local.full_rate;
    let geometry = local.geometry;
    let zoom = local.zoom;
    let colors = local.colors.clone().unwrap_or(Value::Null);

    tauri::Builder::default()
        .manage(AppState {
            settings_mtime: Mutex::new(mtime(&fs::canonicalize(&settings_file).unwrap_or(settings_file.clone()))),
            local: Mutex::new(local),
            geometry_gen: AtomicU64::new(0),
        })
        .invoke_handler(tauri::generate_handler![
            window_control,
            settings_write,
            set_zoom,
            set_option,
            render_info,
            render_counters,
            page_ready,
            titlebar_colors
        ])
        .setup(move |app| {
            // Before the web view exists: WebKit looks for the screen's vblank once, when it
            // first draws, and the size fixes must be in place by then (framerate.rs; its
            // drmModeGetConnector also reads the screens itself if this hasn't run yet).
            #[cfg(target_os = "linux")]
            {
                framerate::update_monitors();
                if let Some(screen) = gtk::gdk::Screen::default() {
                    screen.connect_monitors_changed(|_| {
                        framerate::update_monitors();
                    });
                }
            }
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

            #[cfg(target_os = "linux")]
            {
                use gtk::prelude::Cast;
                let w = window.clone();
                titlebar::build(&window.default_vbox()?, window.gtk_window()?.upcast_ref(), &colors, move |action| {
                    if action == "close" {
                        // Let the page save first (desktop.js), then close; close anyway if it
                        // doesn't answer.
                        let _ = w.eval("window.__fbClose ? window.__fbClose() : window.__TAURI_INTERNALS__.invoke('window_control', { action: 'close' })");
                        let w2 = w.clone();
                        gtk::glib::timeout_add_local_once(Duration::from_millis(1500), move || {
                            let _ = w2.close();
                        });
                    } else {
                        window_control(w.clone(), action.to_string());
                    }
                });
            }

            if let Some(mut g) = geometry {
                // A maximised window saved by an earlier version may have recorded its maximised
                // size as the normal one: fall back to the default size then.
                let mon = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten());
                if let Some(m) = mon.filter(|_| g.maximized) {
                    let z = m.size().to_logical::<f64>(m.scale_factor());
                    if g.w >= z.width * 0.9 && g.h >= z.height * 0.8 {
                        g.w = config.width.min(z.width * 0.85);
                        g.h = config.height.min(z.height * 0.85);
                        g.has_pos = false;
                        let _ = window.set_size(LogicalSize::new(g.w, g.h));
                        let _ = window.center();
                        window.state::<AppState>().local.lock().unwrap().geometry = Some(g);
                    }
                }
                if g.has_pos && on_a_screen(&window, g.x, g.y, g.w) {
                    let _ = window.set_position(LogicalPosition::new(g.x, g.y));
                }
                if g.maximized {
                    let _ = window.maximize();
                }
            }
            if zoom != 1.0 {
                let _ = window.set_zoom(zoom);
            }
            let _ = window.show();

            let w = window.clone();
            window.on_window_event(move |event| match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => geometry_changed(&w),
                WindowEvent::CloseRequested { .. } => save_local(&w),
                WindowEvent::Focused(true) => check_settings_file(&w),
                _ => {}
            });

            #[cfg(target_os = "linux")]
            match_desktop_cursor();

            #[cfg(target_os = "linux")]
            window.with_webview(move |webview| {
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
                // WebKit's "about 60 fps" preference halves page updates on a 120 Hz screen.
                if full_rate {
                    framerate::prefer_60fps(&view, Some(false));
                }
                // Only microphone requests (the tuner) and the list of microphones (its picker)
                // are granted; everything else is denied.
                view.connect_permission_request(|_, request| {
                    if request.dynamic_cast_ref::<webkit2gtk::UserMediaPermissionRequest>().is_some()
                        || request.dynamic_cast_ref::<webkit2gtk::DeviceInfoPermissionRequest>().is_some()
                    {
                        request.allow();
                    } else {
                        request.deny();
                    }
                    true
                });
                framerate::watch_paints(&view);
                titlebar::set_webview(view);
            })?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Fretbored");
}
