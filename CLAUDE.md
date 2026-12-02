# Fretbored — notes for Claude

Guitar/bass practice web app: Scales, Chords, Arpeggios, Circle of Fifths, Trainer, Tuner, Metronome (tab order).
Live at https://singularity098.github.io/fretbored/ (GitHub Pages, served from `main`).
`Requirements.md` is the owner's feature spec; `README.md` is the public overview.

## Keep this file current

Update CLAUDE.md in the same commit whenever you change something it describes: architecture,
file layout, conventions, settings, commands, deployment, or a lesson learned (especially a
browser quirk). Also keep `Requirements.md` (feature list + decisions) and `README.md` in sync
with user-visible changes — the owner asked for that.

## Hard constraints

- **No dependencies, no build step** for the web app (the optional Linux desktop wrapper in `src-tauri/`
  is the only Rust/Cargo part and never touches the web files). Plain HTML/CSS/JS. No npm packages, CDNs, fonts or network
  requests at runtime.
- **Must work when `index.html` is opened from disk (`file://`).** So scripts are classic
  `<script>` tags (no ES modules — they're blocked on file://), and there are no sound files: every
  sound (notes, reverb, metronome clicks) is generated in code.
  Exception: the tuner's microphone needs https, so it only works on the hosted site.
- Dark theme by default (other app themes from the header palette menu); must work on desktop and phones.
- Metronome timing must be sample-accurate (see Audio below).

## Installable app (PWA)

- `manifest.webmanifest` + `sw.js` (service worker) at the repo root. `app.js` links the manifest and
  registers the worker only on http(s) — on `file://` browsers refuse both (and log errors).
- `sw.js` is stale-while-revalidate: answers from cache, refreshes in the background, so a deploy
  reaches users on their **second** launch. No version number to bump. Its `FILES` list must
  include every script/stylesheet in `index.html` — when adding a JS file, add it there too
  (`tests/pwa.browser.js` fails otherwise).
- Icons: `assets/icon.svg` (any), `assets/icon-maskable.svg` (artwork inside the 80% safe zone),
  PNGs in `assets/icons/` rendered by `node tools/make-icons.js`. Regenerate after icon changes.
- Install button (`#install-app`) shows only when Chrome-family browsers fire `beforeinstallprompt`;
  Firefox/Safari install from their menus (README explains).

## Linux desktop app (Tauri)

- `src-tauri/` wraps the unchanged web app in a native window (owner's request; the web version must
  stay as it is). `build.rs` copies `index.html`, `css/`, `js/`, `assets/` into `src-tauri/web/`
  (gitignored; `beforeBuildCommand` creates it first because `cargo tauri build` checks it exists before
  build.rs runs), which `tauri.conf.json` (`frontendDist`) embeds in the binary — so a new top-level
  web folder must be added to `WEB` in `build.rs`. No JS changes are needed for the desktop: the page
  loads from `tauri://localhost`, so `setupPwa` skips the manifest/service worker like on `file://`.
- **Title bar (native, `titlebar` module in `main.rs`):** the window is `decorations: false`; a 32px GTK `EventBox`
  is packed at the top of the window's `default_vbox()`, above the web view — so the page's scrollbar ends below
  it (an in-page bar always had the page scrollbar running up past the close button, whatever the CSS). Only
  minimise/maximise/close (no app name — owner: redundant with the header), icons drawn with cairo in the CSS
  colour. Colours: a `CssProvider` fed by the `titlebar_colors` command (desktop.js sends `--bg`, `--text`,
  `--text-2`, `--surface-2`, `--border` at load and when `<html data-theme>` changes; values are filtered to plain
  colour characters) — also sets the web view's background colour; the last colours are kept in window.json so the
  next launch starts with them. Move starts after 4 px of drag (starting `begin_move_drag` on the press handed
  the pointer to the WM, and a double-click — maximise — never arrived). Its top 5 px / corners call
  `begin_resize_drag` themselves (tao's frameless-window edge resizing still covers the other edges; the old
  in-page bar started a move there instead). Close → `window.__fbClose()` in the page (flushes the save) with a
  1.5 s fallback close.
- **`src/desktop.js`** (injected via `initialization_script`, web files untouched; `main.rs` prepends
  `window.__FB_DESKTOP = { settingsFile, settingsPath, zoom, wayland, waylandAvailable, waylandFailed, fullRate, fps }`):
  - Themed classic `::-webkit-scrollbar`s. Also drops the `.topbar` backdrop-filter (WebKitGTK re-blurs
    it every scrolled frame → choppy scrolling).
  - Wheel scrolling: a wheel notch (wheelDelta multiple of 120; WebKitGTK scrolls only 71 px) is taken over and
    glides 2× as far (exponential easing, accumulates notches, picks the nearest scrollable ancestor, never the
    page behind an open dialog). Touchpads/hi-res wheels, Ctrl and Shift keep the native behaviour.
  - Zoom: Ctrl +/=/−/0 and Ctrl+wheel (touchpad pinch deltas accumulated) step through browser zoom levels and call
    `set_zoom` (WebKit zoom level, saved in window.json, re-applied at launch); a toast shows the level.
  - Settings → "Desktop app" section: Native Wayland (only when `WAYLAND_DISPLAY` is set), Full refresh rate and
    Show frame rate (see below); all go through the `set_option` command.
  - Settings file: wraps `Storage.prototype.setItem` so every write of `fretbored:v1` also goes to
    `settings_write` → `~/.config/fretbored/settings.json.gz` (`$XDG_CONFIG_HOME`; gzip via the `flate2` crate,
    already in Cargo.lock), in the Backup-export format (`{app, format, exported, settings}`), written atomically
    (symlinked file followed). An older plain `settings.json` is read when there's no .gz and deleted after the
    first .gz write. At launch the file
    overrides localStorage (once per run — `sessionStorage['fb-file-loaded']` — so a reload doesn't bring back the
    stale embedded copy); with no file, localStorage is copied into it. On window focus `main.rs` compares the
    file's mtime and calls `__fbSettingsChanged(text)`, which loads a changed file and reloads (freezing the page's
    own save-on-unload). Meant for syncing the folder between machines / a future Android app; newest save wins.
- **Window state:** `~/.local/state/fretbored/window.json` (`$XDG_STATE_HOME`, kept out of the synced config
  folder) — logical size, position, maximised flag, zoom, the Wayland choice and title-bar colours. Geometry is
  recorded 400 ms after the last move/resize (debounced) and only while not maximised/minimised: GTK reports the
  maximised size before the maximised state, so recording at once saved the full-screen size as the normal size
  (un-maximising after a relaunch stayed full size). A saved maximised window whose "normal" size covers the
  monitor (written by that bug) falls back to the default size. Saved on close. The window is built hidden,
  restored, then shown; a position off every monitor is ignored. Wayland never gives apps their position, so there
  only size + maximised are restored. Minimised is not restored.
- **120 Hz (`src/framerate.rs`):** WebKitGTK paces rAF/animation with a vblank monitor in the UI process
  (`UIProcess/glib/DisplayVBlankMonitor*.cpp`): the DRM one (`drmWaitVBlank`, follows the screen) only if a connected
  DRM connector's `mmWidth/mmHeight` EXACTLY equals `gdk_monitor_get_width_mm/height_mm`; otherwise a fixed 60 fps
  timer (`WEBKIT_FORCE_VBLANK_TIMER` forces it; nothing raises it). Also the WebKit feature
  `PreferPageRenderingUpdatesNear60FPS` (identifier without "Enabled"; default on) halves updates on 120 Hz. "Full refresh
  rate" (window.json `fullRate`, default on): the binary defines and exports (`build.rs`:
  `--export-dynamic-symbol`) `drmModeGetConnector` — libwebkit binds to it, the real one comes via `dlsym(RTLD_NEXT)` —
  and rewrites the size of the connector paired with each GDK monitor (by plug name like `DP-1`, else the only screen,
  else nearest size; `update_monitors()` before the window is shown and on `monitors-changed`) to GDK's, and turns the
  feature off through the WebKitFeature API (looked up with dlsym). WebKit searches **once per display, when it first
  draws**, and keeps the 60 fps timer for good if that fails — so `update_monitors()` runs at the start of `setup`, before
  the web view is built, and the interposed `drmModeGetConnector` also reads the screens itself (main thread) if that
  hasn't happened yet (suspected cause of the owner's Wayland run showing connector calls but no vblank waits, unconfirmed). A
  toggled setting needs a restart. `drmModeGetEncoder` and `drmWaitVBlank` are interposed only to count calls and record
  what WebKit saw (0 waits/s = WebKit on its timer); not `drmGetDevices2`, which Mesa calls too. libgstgl also binds
  to the connector/encoder hooks (GBM path only). Check bindings with `LD_BIND_NOW=1 LD_DEBUG=bindings`. Upstream fixes (match by
  connector name, timer at the monitor's rate: WebKit PRs 78602/78603) aren't in Ubuntu 22.04's WebKit yet.
  Not verified on real hardware (the container has no /dev/dri) — the owner checks with the overlay.
- **Frame-rate overlay** (Settings → Desktop app → Show frame rate, Ctrl+Shift+F, window.json `fps`): desktop.js
  measures rAF intervals (fps, worst, slow frames, graph), polls `render_counters` (vblank waits/s; while not synced,
  how far WebKit's search got: connector lookups, too-early ones, sizes fixed, encoder/CRTC, and the matched connector's
  connected/encoder/modes/size as WebKit saw it) and
  `render_info` (WebKit version, backend, screens with GDK vs DRM sizes, the 60-fps preference, WEBKIT_* env),
  plus a "GTK:" line (`watch_paints` in framerate.rs: web-view draws/s vs frame-clock cycles/s, draw-cycle time,
  GTK's refresh interval). Why it matters: WebKit hands each page frame to the UI process and only renders the
  next after GTK3 has painted it (`AcceleratedBackingStore::paint` → `frameDone`), so vblank waits can run at
  120/s while a *moving* page shows 60 (owner, Wayland 4K-ish scale 2: 120 fps idle, 60 when scrolling/metronome).
  The overlay then showed GTK at 59 cycles/s, 2 ms draws, refresh 16.7 ms on both Wayland and X11: GTK 3's idle frame
  clock waits one "refresh interval" between cycles, taken from the previous frame's `GdkFrameTimings`, which the
  backend only fills when the compositor reports the frame shown — never for a GL-drawn window on Wayland
  (eglSwapBuffers commits itself, no frame callback), so it stays at the built-in 16.7 ms. `pace_gtk` (after-paint,
  "Full refresh rate" only) writes the window's monitor interval into the current timings (opaque struct: offset 56,
  checked against the public getters first; overlay says "pacing fixed" or "FAILED"). If a backend later fills the
  timings itself (shm path / X11 frame sync), its value wins — tested: Xvfb with a fake 120 Hz went 60 → 120 cycles/s;
  weston headless (shm path) overwrote it with its own 60 Hz as expected. Real GL-on-Wayland: owner to verify. The
  page's WebGL GPU name is a fake "Apple GPU" in WebKit; `webkit://gpu` shows the real one.
- **X11 vs Wayland:** the AppImage's GTK hook (linuxdeploy-plugin-gtk) exports `GDK_BACKEND=x11`, so by default the
  app runs through XWayland, where WebKitGTK animates on a ~60 fps timer (owner on a 120 Hz screen: scrolling and
  the metronome's moving light looked 60 Hz) and vertical resizes flicker. The opt-in "Native Wayland" setting
  (`set_option` key `wayland`, window.json `wayland`) makes `choose_backend()` set `GDK_BACKEND=wayland` before GTK starts.
  Crash guard: it writes `wayland-starting` in the state folder first and the page's `page_ready` call deletes it;
  if the marker is still there at the next launch, that launch goes back to X11, turns the setting off and the page
  shows a toast. Untested on a real Wayland session here (only the fallback was tested, with a bogus
  `WAYLAND_DISPLAY`) — ask the owner. Making it the default needs their confirmation that it works.
- Microphone list for the tuner's picker: WebKitGTK asks permission for `enumerateDevices` labels
  (`DeviceInfoPermissionRequest`) — granted along with `UserMediaPermissionRequest`.
- Testing the window under Xvfb: run `openbox` too (apt) or maximise/move/resize do nothing; `xdotool` drags need
  small `mousemove_relative` steps with short sleeps, a single jump doesn't start a drag.
- **Cursor:** the AppImage's GTK hook can leave GTK on Adwaita 24 px; `match_desktop_cursor` applies
  `XCURSOR_THEME` / `XCURSOR_SIZE` when GTK still has the default (owner saw a smaller pointer; not verified here).
- **Sound in the AppImage:** WebKitGTK's Web Audio needs GStreamer, which an AppImage doesn't carry unless `bundle.linux.appimage.bundleMediaFramework` is true (set) — the CI workflow installs the gstreamer packages for that. `main.rs` also turns off the media-playback user-gesture requirement. Not testable on real hardware in the cloud container — ask the owner to verify on device (a pulseaudio null sink + `module-sine-source` under Xvfb does exercise playback and the tuner).
- **First-sound delay (fixed):** Tauri's GStreamer AppRun hook sets `GST_REGISTRY_REUSE_PLUGIN_SCANNER=no` and the
  plugins live under the AppImage mount, whose path changes every launch, so GStreamer re-checked every bundled
  plugin (one helper process each) on the first sound — seconds of silence and crackle. `setup_gstreamer()` in
  `main.rs` (only when `$APPIMAGE` is set) sets `GST_REGISTRY_REUSE_PLUGIN_SCANNER=yes` and a private registry
  (`~/.cache/fretbored/gstreamer-registry.bin`), and CI bundles only plugins-base/good + pulseaudio/alsa (no
  plugins-bad/libav — the app needs no codecs). Testing the AppDir by running `AppRun` directly: set `APPDIR`
  yourself (the AppImage runtime does), or the hook's scanner path is wrong.
- `src/main.rs` creates the window from the config (`"create": false`), sends http(s) links to
  `xdg-open` (`on_navigation` / `on_new_window`), and on Linux enables WebKitGTK media streams and
  grants only user-media permission requests — otherwise the tuner's `getUserMedia` is refused.
- Build: `cd src-tauri && cargo build --release` (the `custom-protocol` feature is on by default, so a
  plain cargo build embeds the files) or `cargo tauri build` for the AppImage (the only package — owner dropped
  the .deb and the bare binary). Needs
  `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev` (+ `patchelf file` for bundles; in cloud sessions
  `apt-get update` first). `.github/workflows/desktop.yml` builds on Ubuntu 22.04 and uploads
  `Fretbored-<version>-linux-x86_64.AppImage` as the artifact `Fretbored-<version>-linux-x86_64` (owner's naming:
  `<App>-<version>-<platform>-<arch>.<ext>`, AppImages included since 2026-12-01; version from `tauri.conf.json`);
  release on a `v*` tag.
- **Version trap:** `Cargo.lock` pins tauri-macros 2.6.3 / tauri-build+codegen 2.7.6 — tauri-macros 2.8
  emits `Error::UnexpectedMenuKind`, which tauri 2.11.x doesn't have, so `cargo update` breaks the build.
- Smoke-check under Xvfb: `xvfb-run -a ./target/release/fretbored`, screenshot with ImageMagick
  `import -window root`, click with `xdotool`.

## Architecture

Everything hangs off one global namespace, `window.FS`. Each file is an IIFE that adds to it.
Script order in `index.html` matters:

| File | Provides |
| --- | --- |
| `js/theory.js` | `FS.theory` — pitch classes as 12-bit masks, note spelling, scale library (~55, Common/Rare/Exotic), chord library (12 basic + ~25 advanced), `matchScale`, `identifyChord`, `generateVoicings`, `generateArpeggioShapes`, modes |
| `js/tunings.js` | `FS.TUNINGS` presets (MIDI notes, lowest string first; `flats` flag for label spelling), string/fret options |
| `js/store.js` | `FS.settings` (persisted in localStorage key `fretbored:v1` — the only thing the app stores; `FS.exportData()` / `FS.importData(obj)` back it up to / restore it from a JSON file via the Settings dialog's Backup section), `FS.save()`, event bus `FS.on/emit`, tuning helpers, `FS.toast`, DOM helper `FS.h(tag, attrs, ...children)` |
| `js/audio.js` | Shared AudioContext (`FS.audio.ctx()`), Karplus–Strong pluck synth (`playNote(midi, when, dur, gain, {clean}?)` → a handle for `stopNote(note)`, which cuts a note already queued (notes are scheduled on the audio clock ahead of time, so a Stop button must call it, not only clear its highlight timers), `prepare`) through one shared guitar chain (`buildChain(ctx, {tone, reverb, delay}, dest)`, rebuilt when `fretboard.tone/reverb/delay` change, old chain freed after 6 s): `buildTone` = highpass → pre-gain → WaveShaper → peaking EQ → cabinet low-pass → level (`FS.TONES`: Clean, Overdriven — Distortion was removed by the owner as too messy; a saved one is reset to Clean in `store.js`), then delay (`FS.DELAYS`, feedback loop with a low-pass) and reverb (`FS.REVERBS`, ConvolverNode with a generated noise impulse) on parallel sends — nothing built while they're off. Palm mute (`fretboard.palmMute`) = a separate damped Karplus–Strong buffer (`makePluck(midi, muted)`, cached per note+mute, ×1.8 gain). `{clean:true}` (tuner) skips all of it. The smoke test renders offline to check tone levels, palm-mute decay, echo timing and reverb tails; metronome clicks (`loadSamples`, `playSample`, `playBuffer`) — see Audio below |
| `js/fretboard.js` | `FS.Fretboard` SVG component (shared by Scales/Chords/Arpeggios/Trainer), woods (`FS.WOODS`), horizontal/vertical layout, tap / long-press / right-click handling. Dot colours come from the app theme, their look from the app style (see below). Model: `{ notes: [{s, f, kind: 'root'|'note'|'faint', label, iv?, color?}], muted, isActive?(s, f), focus?: {lo, hi} }` — `color` overrides the theme (dark label), `isActive` shades other cells, `focus` (Chords/Arpeggios) crops a vertical board to those frets via the SVG viewBox (`cropRange`) unless `fretboard.wholeNeck`; the toggle button is added after the host |
| `js/fbcontrols.js` | The guitar settings fields (strings, tuning, frets, labels, layout, tone, palm mute, reverb, delay, wood, left-handed), built into the Settings dialog's Guitar section (never onto a tab), + custom tuning editor dialog |
| `js/settings.js` | The Settings dialog (header gear): sections Guitar (`fbcontrols`), Arpeggios, Trainer, Metronome sound, Backup (export/import, status text inline). `FS.setupSettings(prepareTab)` builds it at startup; `FS.settingsHost(id)` is where a tab appends its own settings controls (`arpeggios`, `trainer`, `metronome`). Opening it first builds those tabs (`ensureInit`), so the controls exist even if the tab was never shown |
| `js/nowbar.js` | Permanent "now viewing" bar on every tab with a play button (Scales, Chords, Arpeggios, Circle of Fifths): the name, notes and play action. Its ↑/↓ button jumps to the title and is shown only while the title is off screen. Phones (and Circle everywhere): fixed to the bottom of the screen, a child of `body`; `body.has-now-bar` pads the page end so it never covers content. Desktop (`min-width: 761px`, owner): `FS.pinBoard(panel, bar?)` (also used by the Trainer, without a bar) makes the `.board-card` `position: sticky` (`.pinned`) under the top bar and moves the bar into the panel right after it (`.docked`, sticky below the board); `top`s are set from JS because the board's height varies. A board taller than 60% of the window isn't pinned (only the bar is). `.pin-stuck` on the panel adds `--bg` bands over the 10px gaps; a pinned board gets an opaque base colour because `.card`'s gradient is slightly see-through |
| `js/scales.js`, `chords.js`, `arpeggios.js`, `circle.js`, `trainer.js`, `metronome.js`, `tuner.js` | One `FS.init<Tab>(panel)` per tab; a tab's options that live in Settings are appended to `FS.settingsHost(tab)` in its init (the trainer's game/frets/strings/options, arpeggio direction/speed, metronome sound). Adding a tab: button + panel in `index.html`, script tag, `TABS` and the init map in `app.js`, defaults in `store.js`, a section in `tests/smoke.browser.js` |
| `js/pitch.js` | `FS.pitch` — McLeod pitch detector with FFT autocorrelation (pure, unit-tested) |
| `js/app.js` | Tabs (`FS.showTab(tab, from?)`), theme, startup, header pop-up menus (`popupMenu`: colour theme + style picker), `FS.setupSettings(ensureInit)` at startup, phone swipe between tabs (`setupSwipe`: the panel follows the finger once the move is clearly sideways — a non-passive `touchmove` then cancels page scroll — and on release slides off (past 30% width or a quick flick) or springs back; rubber-band at the first/last tab; ignores gestures starting on sideways-scrolling elements, inputs, dialogs or `[data-noswipe]`). Tabs are initialised lazily on first view |
| `css/style.css` | All styles; colours are CSS variables on `:root` (Dark) and one `:root[data-theme='…']` block per app theme |

Events: `fretboard` (any fretboard setting or tuning changed → re-render), `tab` (tab switched),
`scales:set` (Circle → Scales hand-off).
The guitar settings and the moved tab options are in the Settings dialog (`#settings-dialog`, opened by `#settings-btn`). It is modal: open it to change them and close it (`.settings-head .icon-btn`) before clicking the tabs.

Layout rule (owner): wherever a fretboard appears, its card (`.board-card`) is the first section of
the tab — each tab does `panel.prepend(panel.querySelector('.board-card'))`. Same for the circle of
fifths: the wheel comes first (Key/Mode controls and info sit beside it on desktop, below on phones).

Settings: add new keys to `DEFAULTS` in `store.js`. `merge()` drops unknown keys and replaces
values whose type doesn't match the default (a default of `null` accepts anything). A nested
object default only keeps the keys it lists, so free-form maps (e.g. `trainer.stats`) must default
to `null` and be initialised in code (`trainer.stats` = `{ notes, pos, days, streak }`; each `notes`/`pos`/`days`
record is `[asked, correct, msSum, timedN]` — the last two (answer times of right answers, added later, so may be
missing) drive the speed points, "🐢 slow" flags and the slow-note weighting of "Focus on weak spots"; `streak` =
`{ count, last, best }` for the 50-notes-a-day streak, rebuilt from `days` by `initStreak` when missing). To change a default for people who already have the old one
saved, bump a version key and migrate once in `store.js` (see `trainer.version`).

The app icon (`assets/icon.svg`, owner's pick from a set of mock-ups) is a fretboard tile whose note
dots spell an F — dark dots with violet rings and a coral root ring top-left (the Ring style and the Dark theme's dot colours). It is duplicated
inline in `index.html` as the favicon data URI and the header `.logo` SVG, and as
`assets/icon-maskable.svg` (same artwork scaled 0.78 into the safe zone) + the PNGs in `assets/icons/` —
keep them all in sync. The header name is the `.wordmark` SVG: "Fret" + "bored" set in Audiowide (SIL OFL)
and converted to two paths (`.wm-fret` → `--text`, `.wm-bored` → `--accent-2`) because the app can't
load fonts; `tools/make-wordmark.py` regenerates the paths (dev-time only, needs fontTools + the TTF).

App colour themes: `THEMES` in `app.js` (id, name, swatch colours; the first swatch colour is the
browser `theme-color`) + a `:root[data-theme='id']` block of variables in `style.css`. Each theme sets its own
`--accent`/`--accent-2` pair (active buttons, pills, tabs) and `--on-accent` (text on them — dark for
light accents like cyan or yellow). Named themes (Dracula, Solarized, Tokyo Night, Catppuccin) use their official
palettes; Catppuccin maps mantle → `--bg`, base → `--surface`, surface0/1 → `--surface-2/3`. Adding one
needs both, plus the smoke test's theme list. Keep the palette selectors scoped to `:root` — an
unscoped `[data-theme='light']` also matched a menu button carrying that attribute.

Note dot colours belong to the app theme: `--dot-root`, `--dot-note` and their label colours
`--dot-root-ink` / `--dot-note-ink` in each `:root[data-theme]` block (the fretboard and the chord
diagram use them via `style="fill:var(--…)"`). The owner removed the separate dot-colour picker.
Dark keeps the circle-of-fifths colours (coral root, violet notes, white labels); each other theme
has its own pair from its palette — keep pairs distinct between themes and root vs notes clearly
different. A note's `color` (trainer feedback) still overrides the theme.

App styles (owner asked for them): Ring (**default** — owner's pick, listed first), Classic (the original look)
and Target (id `halo`). Glass, Flat, Pixel, Sticker, Pearl and Neon were tried and removed by the owner; a saved
removed style falls back to Ring (`applyStyle`), and `styleVersion` moved everyone to Ring once (`store.js`).
`STYLES` in `app.js` (`settings.style`, `<html data-style>`), picked in the "Style" column of the palette menu (the menu has a
"Colours" column and a "Style" column — stacked and scrollable on phones; each style item has a drawn
preview, `stylePreview`). Style is independent of the colour theme: a style only changes shapes,
fills, rings, glows and shadows, and takes every colour from the theme. Classic has no rules; each other
style is a `:root[data-style='id']` block at the end of `style.css` covering note dots (fretboard + chord
diagram `.cb-dot`, which carries `--dot`), active tabs, pills, primary buttons, segmented buttons,
switches and metronome beat lights. Ring/Target use `--ring-fill` (a fixed near-black) for dots; Ring's metronome beat lights take it for their centre too.
The tabs have no play buttons of their own: the pinned now-bar's action is the only one (the Strum/Play/Play scale hero buttons were removed).
In `fretboard.js` every non-faint note gets a `.halo` ring (shown only on the root, or on all notes in
Target, which also shrinks the dot to 0.78 r so rings on neighbouring strings don't touch). A style
change emits `fretboard` to redraw. Theme-colour tests read the dot's `stroke` (Ring's fill is dark).
The circle of fifths follows the same rules: diatonic segments take the dot colours (tonic = root colour), and Ring draws them as dark tiles with coloured rings (the `.cof-seg` rules in style.css).
Ring and Target borrow Classic's accent gradient for active buttons/tabs/pills: a gradient ring drawn by a masked
`::after` (`--ring-w`; Target's is the page-coloured gap between its two rings) — box-shadows can't be gradients.
Adding a style: `STYLES` + `stylePreview` case + CSS block + the smoke test's style list.

### Music-theory conventions

- Pitch classes 0–11 (C=0); sets are 12-bit masks (`bit`, `rotate`, `pcsOf`).
- Spelling goes through `FS.theory.spell(rootPc, intervals, labels)`, which picks the root name
  with the fewest accidentals. Labels like `b3`, `#11` decide letter names. Display text goes
  through `FS.theory.pretty()` (♯/♭).
- Scale and chord interval sets must stay unique (tests enforce this).
- Voicings: root in the bass, contiguous strings, ≤4 fingers or a barre, 4-fret span; scored and
  clustered into positions. Changing the scoring? Re-run the theory tests (they pin the standard
  open shapes x32010, 022100, 320003, x02210, x32310).
- Arpeggio positions (`generateArpeggioShapes`): CAGED — a 5-fret window anchored on each root
  (E [R-1,R+3] and G [R-4,R] on the 6th string, A [R,R+4] and C [R-3,R+1] on the 5th, D [R-1,R+3]
  on the 4th; strings counted from the top six so 7/8-strings work), filled by `boxNotes` (every chord
  tone once; duplicates keep the fret nearest the centre, ties to the lower fret). Names only when
  `isStandardLike`. Sliding boxes are the fallback. Theory tests pin standard charts (open E/C, A shape
  at 7, Am E shape at 5) — re-run them after changing windows.
- Sweep shapes (`generateSweepShapes`): DFS up the chord tones string by string, ≤2 notes per string,
  ≤6-fret span, ≤5-fret stretch on one string; root sweeps from strings with ≥3 above end on a root,
  3-string sweeps end on the start tone an octave up. Scoring avoids doubles on middle strings (and on
  the first string for 3-string). Tests pin the owner's E major 5-string (A 7·11, 9 9 9, e 7·12).
- Arpeggios tab editing: `arpeggios.custom` = `[[string, fret], …]` (null = generated shape); `currentShape()` returns it as a shape (`kind: 'custom'`), `identify(preferRoot?)` names it with `identifyChord` (lowest note as bass), long-press = `rootNote`. Root/type/style/position clear it; a tuning change drops it (like Chords).
- Tablature is drawn in `arpeggios.js` (SVG, highest string on top, wraps to width).

### Audio — read before touching the metronome

- **Scheduling:** a Web Worker ticks every 25 ms; `schedule()` queues beats whose time is within
  `LOOKAHEAD` (150 ms) of `ctx.currentTime`, using `start(when)` on the audio clock. Visuals follow
  the audio via `getOutputTimestamp()`. After a long stall (> 250 ms) missed beats are skipped
  silently to stay on the grid.
- **One buffer per beat:** each beat's click plus its subdivision clicks are mixed in JS into a
  single cached AudioBuffer and played with one node (`FS.audio.playBuffer`). Do not go back to a
  node per click — see Firefox below.
- The owner tried a 300 ms lookahead and asked for it to be reverted (it delays setting changes).
- Click sounds are generated in `audio.js` (`classicClick`, `digitalClick`, `beep`) with the exact formulas of
  the NAMsayin plugin's metronome (`src/engine/metronome/Metronome.cpp` in singularity098/namsayin), so the
  two sound identical (verified bit-for-bit against the compiled C++ at 44.1 kHz). Classic was fitted from the
  WAVs the app used to embed (zero residual); Digital replaced its WAV with NAMsayin's band-limited square.
  Change a sound in both projects, or they drift apart. Gains (`LEVEL_GAIN`, subdivisions × 0.75) match too.
- `latencyHint: 'playback'` on the AudioContext.
- Visual sync (`metronome.syncMs`, −100…+300 ms): `draw()` uses `audibleNow() - syncMs`, so only the
  visuals shift. The earliest setting is bounded by `LOOKAHEAD` — beats must already be queued to be
  drawn early. The smoke test measures the light-vs-audio lag at 0 and +200 ms.
- Tempo display: queued beats carry the tempo they were scheduled at, which can be behind a ± tap.
  `draw()` only shows a beat's tempo while the tempo trainer is on (it changes tempo itself); otherwise
  the display shows `m.bpm`, or the old tempo would flash back for a beat or two.

### Browser quirks learned the hard way

- **Firefox for Android** (owner's phone is a OnePlus 11): Web Audio crackles when the page is
  busy, especially right after a setting change — it settles after a while. Brave/Chrome on the
  same phone and Firefox desktop are fine. Mitigations in place: one node per beat, no forced
  reflows per beat (pulse/flash animations alternate between two identical keyframes instead of
  `void el.offsetWidth`), only write text when it changes, and on phones no backdrop-filter, fixed
  backgrounds or animated glows. Some crackle on setting changes remains (owner may revisit).
- **Firefox for Android long-press:** it runs its own long-press gesture and can send
  `pointercancel` mid-press. Long-press therefore tracks touch events too, survives
  `pointercancel`, and only aborts on real movement; `contextmenu` also sets the root. There is
  also a gesture-free "Tap to: Set root" switch on the Scales tab.
- Inline SVGs share one ID space: gradient IDs are per-instance (`fb1wood`, …). A hidden panel
  defining the first copy of an ID breaks the visible one.
- Use `style="stop-color:var(--x)"`, not `stop-color="var(--x)"` attributes.
- **WebKitGTK `getOutputTimestamp()`** returns a `performanceTime` ahead of `performance.now()` and running at
  twice real speed, which pushed the metronome's "audible now" ever further back — no beat lights at all in the
  desktop app. `audibleNow()` only trusts a timestamp from the past within 0.5 s of `currentTime`, else falls back.
  WebKitGTK also reports a missing microphone as `OverconstrainedError` (tuner says "No microphone was found").
- Horizontal swipes can trigger the browser's history back/forward gesture (seen in headless Chromium,
  which left the page mid-test); `html { overscroll-behavior-x: none }` stops it.

## Testing

```
node tests/theory.test.js      # spelling, matching, voicings
node tests/pitch.test.js       # tuner pitch-detector accuracy
node tests/smoke.browser.js [screenshot-dir]   # headless Chromium, desktop + phone, every tab
node tests/pwa.browser.js      # installable app: installability, precache list, offline, updates
```

- Run all four before pushing; also `node --check js/*.js sw.js`.
- The PWA test needs a non-incognito profile (`launchPersistentContext`) — Chrome reports
  `in-incognito` and never allows installs in Playwright's default context.
- The smoke test drives the app from `file://`, fakes the microphone with a generated A2 tone
  (Chrome `--use-file-for-fake-audio-capture`), and checks metronome beat spacing by hooking
  `FS.audio.playBuffer`. Extend it when adding features.
- In cloud sessions Playwright and Chromium are pre-installed (`/opt/node22/lib/node_modules/playwright`,
  `/opt/pw-browsers/chromium`); never run `playwright install`. Only Chromium is available, so
  Firefox-specific bugs can't be reproduced here — say so and ask the owner to verify on device.
- For touch long-press and swipe tests use CDP `Input.dispatchTouchEvent`, and scroll the target into view
  first (the fretboard is below the fold on phones).
- `FS.save()` batches writes (150 ms) but also flushes a pending save on `visibilitychange`→hidden and
  `pagehide` — phones freeze backgrounded pages and drop pending timers (lost the arpeggio speed).
  `FS.importData` clears the pending save so the reload's flush can't overwrite an import.
- Seeding localStorage in a test: wait for the page's debounced save (150 ms) first, and `reload()`
  afterwards — `goto` to the same page with a different `#hash` does not reload it.
- Long timers (the 60-second challenge) are tested with Playwright's fake clock (`page.clock`).
- Look at screenshots after UI changes (phone 390×844 and desktop).
- README screenshots live in `docs/screenshots/` and come from `node tools/screenshots.js [tab ...]`
  (default settings from a cleared localStorage; desktop 1280×860 every tab, phone 390×844 @2x with the
  vertical board for Scales/Chords/Arpeggios/Metronome). Re-run it after visible UI changes and look at
  the results before committing.

## Workflow and deployment

- **Commit and push directly to `main`.** Don't create feature branches or open pull requests
  unless the owner asks for one.
- Claude Code setups (the web version especially) may create their own working branch for the
  session. Even then, don't use that branch: commit on `main` and push `main`
  (`git push origin HEAD:main`). Don't push the session branch.
- This is a solo project: branches and PRs add very little here and create unwanted overhead.
- Pushing to `main` triggers the GitHub Pages rebuild (about a minute).
- Commit messages explain why, not just what.
- The owner tests on a phone; after UI or audio changes tell them what to check and remind them
  to hard-refresh.
