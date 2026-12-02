// Frame rate on high-refresh screens (Linux / WebKitGTK), and the data behind the page's
// frame-rate overlay (Settings → Desktop app → Show frame rate, or Ctrl+Shift+F).
//
// WebKitGTK paces page updates (requestAnimationFrame, CSS animations, smooth scrolling) with a
// "vblank monitor" in this process (UIProcess/glib/DisplayVBlankMonitor*.cpp, 2.52):
//   • DRM monitor: waits for the screen's real vblank with drmWaitVBlank — follows 120/144 Hz.
//     To find the screen it compares the GdkMonitor's size in millimetres with every connected
//     DRM connector's, and wants them EXACTLY equal (no connector name, no tolerance).
//   • Otherwise a timer at a fixed 60 fps.
// GDK and the kernel often disagree by a few mm (the compositor or XWayland rounds or derives
// the size differently), and then WebKit silently runs at 60 fps. On top of that WebKit has a
// feature flag, PreferPageRenderingUpdatesNear60FPS (on by default), that halves page
// updates on a 120 Hz screen to stay near 60.
//
// So, while "Full refresh rate" is on (the default):
//   1. drmModeGetConnector is interposed (this executable exports it, see build.rs, and the
//      dynamic linker binds libwebkit's call to it): for the connector that belongs to a GDK
//      monitor — matched by connector name (DP-1, HDMI-A-1…), else the only one, else the
//      nearest size — the reported size is replaced by GDK's, so WebKit's exact match succeeds.
//   2. The 60-fps preference is turned off.
// WebKit looks for the screen once, when it first draws for a display, and keeps a 60 fps timer
// for good if that fails. That can happen before main.rs gets to read the screens, so the
// interposed drmModeGetConnector reads them itself if they haven't been read yet.
// drmModeGetEncoder and drmWaitVBlank are interposed only to count calls and
// record what WebKit saw (the overlay shows it): if drmWaitVBlank runs ~refresh-rate times a
// second, WebKit is synced to the screen; if it never runs, WebKit is on its 60 fps timer.
// The real libdrm functions are reached with dlsym(RTLD_NEXT).

use std::ffi::{c_char, c_int, c_void, CStr};
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}
const RTLD_DEFAULT: *mut c_void = std::ptr::null_mut();
const RTLD_NEXT: *mut c_void = -1isize as *mut c_void;

fn lookup(cache: &AtomicUsize, handle: *mut c_void, name: &CStr) -> usize {
    let mut p = cache.load(Ordering::Relaxed);
    if p == 0 {
        p = unsafe { dlsym(handle, name.as_ptr()) } as usize;
        cache.store(p, Ordering::Relaxed);
    }
    p
}

/* ---------------------------------------------------------------- libdrm (stable C ABI) */

/// The start of libdrm's drmModeConnector (only these fields are used).
#[repr(C)]
pub struct DrmConnector {
    connector_id: u32,
    encoder_id: u32,
    connector_type: u32,
    connector_type_id: u32,
    connection: c_int, // 1 = connected
    mm_width: u32,
    mm_height: u32,
    subpixel: c_int,
    count_modes: c_int,
}

/// The start of libdrm's drmModeEncoder.
#[repr(C)]
pub struct DrmEncoder {
    encoder_id: u32,
    encoder_type: u32,
    crtc_id: u32,
}

/// The start of libdrm's drmModeRes.
#[repr(C)]
struct DrmRes {
    count_fbs: c_int,
    fbs: *mut u32,
    count_crtcs: c_int,
    crtcs: *mut u32,
    count_connectors: c_int,
    connectors: *mut u32,
}

type GetConnectorFn = unsafe extern "C" fn(c_int, u32) -> *mut DrmConnector;
type WaitVBlankFn = unsafe extern "C" fn(c_int, *mut c_void) -> c_int;

static REAL_GET_CONNECTOR: AtomicUsize = AtomicUsize::new(0);
static REAL_WAIT_VBLANK: AtomicUsize = AtomicUsize::new(0);

fn real_get_connector() -> Option<GetConnectorFn> {
    let p = lookup(&REAL_GET_CONNECTOR, RTLD_NEXT, c"drmModeGetConnector");
    (p != 0).then(|| unsafe { std::mem::transmute::<usize, GetConnectorFn>(p) })
}

/// Kernel connector type names (drm_connector_enum_list), as compositors name outputs.
fn type_name(t: u32) -> &'static str {
    const NAMES: [&str; 21] = [
        "Unknown", "VGA", "DVI-I", "DVI-D", "DVI-A", "Composite", "SVIDEO", "LVDS", "Component", "DIN", "DP",
        "HDMI-A", "HDMI-B", "TV", "eDP", "Virtual", "DSI", "DPI", "Writeback", "SPI", "USB",
    ];
    NAMES.get(t as usize).copied().unwrap_or("Unknown")
}

/* ---------------------------------------------------------------- State */

/// "Full refresh rate" (window.json `fullRate`): the size fix and the 60-fps preference.
pub static ENABLED: AtomicBool = AtomicBool::new(true);
static WAITS: AtomicU64 = AtomicU64::new(0);
static WAIT_ERRORS: AtomicU64 = AtomicU64::new(0);
static LAST_WAIT_ERROR: AtomicI64 = AtomicI64::new(0);
static CONNECTOR_CALLS: AtomicU64 = AtomicU64::new(0);
static SIZES_FIXED: AtomicU64 = AtomicU64::new(0);
static ENCODER_CALLS: AtomicU64 = AtomicU64::new(0);
static LAST_CRTC: AtomicI64 = AtomicI64::new(-1);
/// Connector lookups by WebKit before the screens had been read (no size fix possible).
static EARLY_CALLS: AtomicU64 = AtomicU64::new(0);
/// The screens have been read (update_monitors ran), so FIXES is valid.
static READY: AtomicBool = AtomicBool::new(false);
/// What WebKit last got for a connector paired with a GDK monitor (the overlay shows it):
/// WebKit wants connected, an encoder, modes, and the size equal to GDK's.
static SEEN: Mutex<Option<Value>> = Mutex::new(None);

struct Fix {
    connector_id: u32,
    ctype: u32,
    ctype_id: u32,
    w: u32,
    h: u32,
}
static FIXES: Mutex<Vec<Fix>> = Mutex::new(Vec::new());

/* ---------------------------------------------------------------- Interposed libdrm calls */

/// libwebkit's drmModeGetConnector. Passes through, but gives a connector matched to a GDK
/// monitor that monitor's size in mm (see the top of this file).
#[no_mangle]
pub unsafe extern "C" fn drmModeGetConnector(fd: c_int, connector_id: u32) -> *mut DrmConnector {
    let Some(real) = real_get_connector() else { return std::ptr::null_mut() };
    let c = real(fd, connector_id);
    CONNECTOR_CALLS.fetch_add(1, Ordering::Relaxed);
    if c.is_null() || !ENABLED.load(Ordering::Relaxed) {
        return c;
    }
    // WebKit searches from the main thread; GDK can be asked there.
    if !READY.load(Ordering::Relaxed) && gtk::is_initialized_main_thread() {
        update_monitors();
    }
    if !READY.load(Ordering::Relaxed) {
        EARLY_CALLS.fetch_add(1, Ordering::Relaxed);
    }
    if let Ok(fixes) = FIXES.try_lock() {
        let conn = &mut *c;
        if let Some(f) = fixes
            .iter()
            .find(|f| f.connector_id == conn.connector_id && f.ctype == conn.connector_type && f.ctype_id == conn.connector_type_id)
        {
            let before = [conn.mm_width, conn.mm_height];
            if conn.mm_width != f.w || conn.mm_height != f.h {
                conn.mm_width = f.w;
                conn.mm_height = f.h;
                SIZES_FIXED.fetch_add(1, Ordering::Relaxed);
            }
            if let Ok(mut seen) = SEEN.try_lock() {
                *seen = Some(json!({
                    "name": format!("{}-{}", type_name(conn.connector_type), conn.connector_type_id),
                    "connected": conn.connection == 1,
                    "encoder": conn.encoder_id,
                    "modes": conn.count_modes,
                    "mm": before,
                    "gave": [conn.mm_width, conn.mm_height],
                }));
            }
        }
    }
    c
}

/// libwebkit's drmModeGetEncoder: passes through and records the CRTC it leads to.
#[no_mangle]
pub unsafe extern "C" fn drmModeGetEncoder(fd: c_int, encoder_id: u32) -> *mut DrmEncoder {
    static REAL: AtomicUsize = AtomicUsize::new(0);
    let p = lookup(&REAL, RTLD_NEXT, c"drmModeGetEncoder");
    if p == 0 {
        return std::ptr::null_mut();
    }
    let f: unsafe extern "C" fn(c_int, u32) -> *mut DrmEncoder = std::mem::transmute(p);
    let e = f(fd, encoder_id);
    ENCODER_CALLS.fetch_add(1, Ordering::Relaxed);
    LAST_CRTC.store(if e.is_null() { -2 } else { (*e).crtc_id as i64 }, Ordering::Relaxed);
    e
}

/// libwebkit's drmWaitVBlank: passes through and counts (the overlay shows the rate).
#[no_mangle]
pub unsafe extern "C" fn drmWaitVBlank(fd: c_int, vbl: *mut c_void) -> c_int {
    let p = lookup(&REAL_WAIT_VBLANK, RTLD_NEXT, c"drmWaitVBlank");
    if p == 0 {
        return -38; // -ENOSYS
    }
    let ret = std::mem::transmute::<usize, WaitVBlankFn>(p)(fd, vbl);
    WAITS.fetch_add(1, Ordering::Relaxed);
    if ret != 0 {
        WAIT_ERRORS.fetch_add(1, Ordering::Relaxed);
        LAST_WAIT_ERROR.store(ret as i64, Ordering::Relaxed);
    }
    ret
}

/* ---------------------------------------------------------------- Reading the screens */

struct Conn {
    card: String,
    name: String,
    id: u32,
    ctype: u32,
    ctype_id: u32,
    w: u32,
    h: u32,
}

/// Every connected DRM connector, with the size the kernel reports (the real, unfixed one).
fn drm_connectors() -> Vec<Conn> {
    static GET_RES: AtomicUsize = AtomicUsize::new(0);
    static FREE_RES: AtomicUsize = AtomicUsize::new(0);
    static FREE_CONN: AtomicUsize = AtomicUsize::new(0);
    let (gr, fr, fc) = (
        lookup(&GET_RES, RTLD_DEFAULT, c"drmModeGetResources"),
        lookup(&FREE_RES, RTLD_DEFAULT, c"drmModeFreeResources"),
        lookup(&FREE_CONN, RTLD_DEFAULT, c"drmModeFreeConnector"),
    );
    let Some(get_conn) = real_get_connector() else { return vec![] };
    if gr == 0 || fr == 0 || fc == 0 {
        return vec![];
    }
    let get_res: unsafe extern "C" fn(c_int) -> *mut DrmRes = unsafe { std::mem::transmute(gr) };
    let free_res: unsafe extern "C" fn(*mut DrmRes) = unsafe { std::mem::transmute(fr) };
    let free_conn: unsafe extern "C" fn(*mut DrmConnector) = unsafe { std::mem::transmute(fc) };

    let mut out = vec![];
    let Ok(dir) = std::fs::read_dir("/dev/dri") else { return out };
    let mut cards: Vec<_> = dir
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("card"))
        .collect();
    cards.sort();
    for card in cards {
        let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(format!("/dev/dri/{card}")) else { continue };
        let fd = file.as_raw_fd();
        unsafe {
            let res = get_res(fd);
            if res.is_null() {
                continue;
            }
            let ids = if (*res).connectors.is_null() || (*res).count_connectors <= 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts((*res).connectors, (*res).count_connectors as usize)
            };
            for &id in ids {
                let c = get_conn(fd, id);
                if c.is_null() {
                    continue;
                }
                let k = &*c;
                if k.connection == 1 {
                    out.push(Conn {
                        card: card.clone(),
                        name: format!("{}-{}", type_name(k.connector_type), k.connector_type_id),
                        id: k.connector_id,
                        ctype: k.connector_type,
                        ctype_id: k.connector_type_id,
                        w: k.mm_width,
                        h: k.mm_height,
                    });
                }
                free_conn(c);
            }
            free_res(res);
        }
    }
    out
}

/// Pairs each GDK monitor with its DRM connector and records the size fixes. Main thread only
/// (GDK). Returns the pairing for the overlay.
pub fn update_monitors() -> Vec<Value> {
    use gtk::gdk;
    use gtk::gdk::prelude::*;
    let Some(display) = gdk::Display::default() else { return vec![] };
    let screen = display.default_screen();
    let conns = drm_connectors();
    let n = display.n_monitors();
    let mut fixes = vec![];
    let mut list = vec![];
    for i in 0..n {
        let Some(m) = display.monitor(i) else { continue };
        let plug = unsafe {
            use gtk::glib::translate::ToGlibPtr;
            let p = gdk::ffi::gdk_screen_get_monitor_plug_name(screen.to_glib_none().0, i);
            if p.is_null() {
                None
            } else {
                let s = CStr::from_ptr(p).to_string_lossy().into_owned();
                gtk::glib::ffi::g_free(p as *mut c_void);
                Some(s)
            }
        };
        let (gw, gh) = (m.width_mm().max(0) as u32, m.height_mm().max(0) as u32);
        let near = |c: &&Conn| {
            let tol = |a: u32, b: u32| a.abs_diff(b) <= 3.max(b / 50);
            tol(c.w, gw) && tol(c.h, gh)
        };
        let by_name = plug.as_ref().and_then(|p| conns.iter().find(|c| &c.name == p));
        let how;
        let conn = if by_name.is_some() {
            how = "name";
            by_name
        } else if n == 1 && conns.len() == 1 {
            how = "only screen";
            conns.first()
        } else if conns.iter().filter(near).count() == 1 {
            how = "size";
            conns.iter().find(near)
        } else {
            how = "none";
            None
        };
        if let Some(c) = conn {
            fixes.push(Fix { connector_id: c.id, ctype: c.ctype, ctype_id: c.ctype_id, w: gw, h: gh });
        }
        list.push(json!({
            "index": i,
            "plug": plug,
            "model": m.model().map(|s| s.to_string()),
            "gdkMm": [gw, gh],
            "hz": m.refresh_rate() as f64 / 1000.0,
            "scale": m.scale_factor(),
            "connector": conn.map(|c| json!({ "name": c.name, "card": c.card, "mm": [c.w, c.h] })),
            "matchedBy": how,
            // What stock WebKit would decide for this screen: exact size equality with some connector.
            "webkitMatches": conns.iter().any(|c| c.w == gw && c.h == gh),
        }));
    }
    *FIXES.lock().unwrap() = fixes;
    READY.store(true, Ordering::Relaxed);
    list
}

/* ---------------------------------------------------------------- WebKit settings */

/// The WebKitFeature API (WebKitGTK 2.42+), looked up at run time so an older WebKit still
/// starts. Sets PreferPageRenderingUpdatesNear60FPS to `prefer60` when given; returns
/// its state afterwards (None: not available).
pub fn prefer_60fps(view: &webkit2gtk::WebView, prefer60: Option<bool>) -> Option<bool> {
    use gtk::glib::translate::ToGlibPtr;
    use webkit2gtk::WebViewExt;
    static ALL: AtomicUsize = AtomicUsize::new(0);
    static LEN: AtomicUsize = AtomicUsize::new(0);
    static GET: AtomicUsize = AtomicUsize::new(0);
    static ID: AtomicUsize = AtomicUsize::new(0);
    static IS_ON: AtomicUsize = AtomicUsize::new(0);
    static SET: AtomicUsize = AtomicUsize::new(0);
    static UNREF: AtomicUsize = AtomicUsize::new(0);
    let f = [
        lookup(&ALL, RTLD_DEFAULT, c"webkit_settings_get_all_features"),
        lookup(&LEN, RTLD_DEFAULT, c"webkit_feature_list_get_length"),
        lookup(&GET, RTLD_DEFAULT, c"webkit_feature_list_get"),
        lookup(&ID, RTLD_DEFAULT, c"webkit_feature_get_identifier"),
        lookup(&IS_ON, RTLD_DEFAULT, c"webkit_settings_get_feature_enabled"),
        lookup(&SET, RTLD_DEFAULT, c"webkit_settings_set_feature_enabled"),
        lookup(&UNREF, RTLD_DEFAULT, c"webkit_feature_list_unref"),
    ];
    if f.contains(&0) {
        return None;
    }
    let settings = view.settings()?;
    let sp: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
    let sp = sp as *mut c_void;
    unsafe {
        let all: unsafe extern "C" fn() -> *mut c_void = std::mem::transmute(f[0]);
        let len: unsafe extern "C" fn(*mut c_void) -> usize = std::mem::transmute(f[1]);
        let get: unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void = std::mem::transmute(f[2]);
        let id: unsafe extern "C" fn(*mut c_void) -> *const c_char = std::mem::transmute(f[3]);
        let is_on: unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int = std::mem::transmute(f[4]);
        let set: unsafe extern "C" fn(*mut c_void, *mut c_void, c_int) = std::mem::transmute(f[5]);
        let unref: unsafe extern "C" fn(*mut c_void) = std::mem::transmute(f[6]);
        let list = all();
        if list.is_null() {
            return None;
        }
        let mut state = None;
        for i in 0..len(list) {
            let feat = get(list, i);
            let name = id(feat);
            if !name.is_null() && CStr::from_ptr(name).to_bytes().starts_with(b"PreferPageRenderingUpdatesNear60FPS") {
                if let Some(on) = prefer60 {
                    if (is_on(sp, feat) != 0) != on {
                        set(sp, feat, on as c_int);
                        // Hand the settings to the view again so the page picks the change up.
                        view.set_settings(&settings);
                    }
                }
                state = Some(is_on(sp, feat) != 0);
                break;
            }
        }
        unref(list);
        state
    }
}

fn webkit_version() -> String {
    unsafe {
        format!(
            "{}.{}.{}",
            webkit2gtk::ffi::webkit_get_major_version(),
            webkit2gtk::ffi::webkit_get_minor_version(),
            webkit2gtk::ffi::webkit_get_micro_version()
        )
    }
}

/// Everything the overlay shows besides its own frame timing. Main thread (GTK).
pub fn info(view: &webkit2gtk::WebView) -> Value {
    use gtk::prelude::*;
    use webkit2gtk::{SettingsExt, WebViewExt};
    let monitors = update_monitors();
    let display = gtk::gdk::Display::default();
    let current = display.as_ref().zip(view.toplevel().and_then(|t| t.window())).and_then(|(d, w)| d.monitor_at_window(&w)).and_then(|m| {
        let d = display.as_ref()?;
        (0..d.n_monitors()).find(|&i| d.monitor(i).as_ref() == Some(&m))
    });
    let backend = display.as_ref().map(|d| {
        let t = d.type_().name().to_string();
        if t.contains("Wayland") {
            "Wayland (native)".to_string()
        } else if t.contains("X11") {
            if std::env::var_os("WAYLAND_DISPLAY").is_some() { "X11 (XWayland)".into() } else { "X11".into() }
        } else {
            t
        }
    });
    let policy = WebViewExt::settings(view).map(|s| format!("{:?}", SettingsExt::hardware_acceleration_policy(&s)));
    let env: serde_json::Map<String, Value> = std::env::vars()
        .filter(|(k, _)| k.starts_with("WEBKIT_") || k == "GDK_BACKEND" || k.starts_with("LIBGL_") || k.starts_with("MESA_"))
        .map(|(k, v)| (k, Value::String(v)))
        .collect();
    json!({
        "webkit": webkit_version(),
        "backend": backend,
        "monitors": monitors,
        "currentMonitor": current,
        "fullRate": ENABLED.load(Ordering::Relaxed),
        "prefer60": prefer_60fps(view, None),
        "hwAccel": policy,
        "env": env,
        "counters": counters(),
        "forcedTimer": std::env::var("WEBKIT_FORCE_VBLANK_TIMER").is_ok_and(|v| v != "0"),
    })
}

/// The interposed calls' counters; the overlay polls them to work out vblank waits per second.
pub fn counters() -> Value {
    json!({
        "waits": WAITS.load(Ordering::Relaxed),
        "waitErrors": WAIT_ERRORS.load(Ordering::Relaxed),
        "lastWaitError": LAST_WAIT_ERROR.load(Ordering::Relaxed),
        "connectorCalls": CONNECTOR_CALLS.load(Ordering::Relaxed),
        "sizesFixed": SIZES_FIXED.load(Ordering::Relaxed),
        "earlyCalls": EARLY_CALLS.load(Ordering::Relaxed),
        "encoderCalls": ENCODER_CALLS.load(Ordering::Relaxed),
        "lastCrtc": LAST_CRTC.load(Ordering::Relaxed),
        "seen": SEEN.lock().ok().and_then(|s| s.clone()),
        "gtk": gtk_counters(),
    })
}

// ---- The GTK side of a frame ----
// WebKit renders a page frame in the web process and hands it to this process; GTK draws it at
// its next frame-clock cycle, and only then is WebKit told it may render the next one
// (AcceleratedBackingStore::paint → frameDone). So while the page moves, a frame needs the whole
// trip (render, hand over, GTK paint) inside one refresh to keep 120 fps — WebKit's vblank waits
// can run at 120/s while the page only shows 60. An idle page has nothing to hand over, so it
// reaches 120. These counters show what GTK does: how many cycles drew the web view and how
// long they took (layout + paint + buffer swap), and the refresh interval GTK believes in.
static GTK_CYCLES: AtomicU64 = AtomicU64::new(0);
static GTK_DRAWS: AtomicU64 = AtomicU64::new(0);
static GTK_DRAW_US: AtomicU64 = AtomicU64::new(0);
static GTK_DRAW_MAX_US: AtomicU64 = AtomicU64::new(0);
static GTK_REFRESH_US: AtomicI64 = AtomicI64::new(0);
/// Frames whose refresh interval pace_gtk corrected; -1 = the struct didn't look as expected.
static GTK_PACED: AtomicI64 = AtomicI64::new(0);

/// Hooks the web view's frame clock (once it has one). Main thread.
pub fn watch_paints(view: &webkit2gtk::WebView) {
    use gtk::prelude::*;
    use std::cell::Cell;
    thread_local! {
        static START: Cell<i64> = const { Cell::new(0) };
        static DREW: Cell<bool> = const { Cell::new(false) };
    }
    fn hook(view: &webkit2gtk::WebView) {
        let Some(clock) = view.frame_clock() else { return };
        clock.connect_before_paint(|_| {
            START.with(|s| s.set(gtk::glib::monotonic_time()));
            DREW.with(|d| d.set(false));
        });
        let view2 = view.clone();
        clock.connect_after_paint(move |clock| {
            GTK_CYCLES.fetch_add(1, Ordering::Relaxed);
            if ENABLED.load(Ordering::Relaxed) {
                pace_gtk(clock, &view2);
            }
            let (refresh, _) = clock.refresh_info(clock.frame_time());
            GTK_REFRESH_US.store(refresh, Ordering::Relaxed);
            if DREW.with(|d| d.get()) {
                let us = (gtk::glib::monotonic_time() - START.with(|s| s.get())).max(0) as u64;
                GTK_DRAWS.fetch_add(1, Ordering::Relaxed);
                GTK_DRAW_US.fetch_add(us, Ordering::Relaxed);
                GTK_DRAW_MAX_US.fetch_max(us, Ordering::Relaxed);
            }
        });
    }
    view.connect_draw(|_, _| {
        DREW.with(|d| d.set(true));
        gtk::glib::Propagation::Proceed
    });
    if view.is_realized() {
        hook(view);
    }
    view.connect_realize(hook);
}

/// GTK 3's frame clock waits at least one "refresh interval" between cycles, and takes that
/// interval from the last frame's timings, which the backend fills in when the compositor says
/// the frame was shown. A window drawn with GL (WebKit's is) never gets that on Wayland in
/// GTK 3.24 — eglSwapBuffers commits on its own, no frame callback, so the interval stays 0 and
/// the clock uses its built-in 16.7 ms: GTK paints at most 60 times a second, and WebKit, which
/// waits for each paint, follows (owner's overlay: 59 GTK cycles/s at 2 ms each, refresh 16.7).
/// So after each cycle the screen's real interval is written into that frame's timings
/// (GdkFrameTimings is opaque; the field offset is checked against the public getters first).
fn pace_gtk(clock: &gtk::gdk::FrameClock, view: &webkit2gtk::WebView) {
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    thread_local! {
        static HZ: std::cell::Cell<(u64, i64)> = const { std::cell::Cell::new((0, 0)) };
    }
    let Some(t) = clock.current_timings() else { return };
    // The window's screen, looked up again every 120 cycles (it may move to another screen).
    let n = GTK_CYCLES.load(Ordering::Relaxed);
    let (at, mut interval) = HZ.with(|h| h.get());
    if interval == 0 || n.wrapping_sub(at) >= 120 {
        interval = view
            .toplevel()
            .and_then(|w| w.window())
            .zip(gtk::gdk::Display::default())
            .and_then(|(w, d)| d.monitor_at_window(&w))
            .map(|m| m.refresh_rate())
            .filter(|&mhz| mhz > 30_000)
            .map(|mhz| 1_000_000_000 / mhz as i64)
            .unwrap_or(-1);
        HZ.with(|h| h.set((n, interval)));
    }
    if interval <= 0 {
        return;
    }
    let ptr: *mut gtk::gdk::ffi::GdkFrameTimings = t.to_glib_none().0;
    // struct _GdkFrameTimings (3.24): guint ref_count; gint64 frame_counter; guint64 cookie;
    // gint64 frame_time, smoothed_frame_time, drawn_time, presentation_time, refresh_interval…
    let base = ptr as *mut i64;
    let ri = t.refresh_interval().map_or(0, |v| v.get() as i64);
    let fits = unsafe { *base.add(1) == t.frame_counter() && *base.add(3) == t.frame_time() && *base.add(7) == ri };
    if !fits {
        GTK_PACED.store(-1, Ordering::Relaxed);
        return;
    }
    if ri == 0 || ri > interval + interval / 8 {
        unsafe { *base.add(7) = interval };
        GTK_PACED.fetch_add(1, Ordering::Relaxed);
    }
}

/// GTK's counters for the overlay; the worst draw time restarts at each read.
fn gtk_counters() -> Value {
    json!({
        "cycles": GTK_CYCLES.load(Ordering::Relaxed),
        "draws": GTK_DRAWS.load(Ordering::Relaxed),
        "drawUs": GTK_DRAW_US.load(Ordering::Relaxed),
        "drawMaxUs": GTK_DRAW_MAX_US.swap(0, Ordering::Relaxed),
        "refreshUs": GTK_REFRESH_US.load(Ordering::Relaxed),
        "paced": GTK_PACED.load(Ordering::Relaxed),
    })
}
