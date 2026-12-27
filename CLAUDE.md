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

- **No dependencies, no build step** for the web app (the optional Linux desktop wrapper in `desktop/`
  is the only npm/Electron part, and the Android wrapper in `android/` the only Gradle part; neither touches the web files). Plain HTML/CSS/JS. No npm packages, CDNs, fonts or network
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

## Linux desktop app (Electron)

- `desktop/` wraps the unchanged web app in an Electron window (owner's request; the web version must
  stay as it is). It replaced a Tauri/WebKitGTK wrapper on 2026-12-02: after many attempts WebKitGTK still
  animated and scrolled at 60 fps on the owner's 120 Hz screen (its rAF pacing, GTK 3's frame clock), so the
  owner asked for Chromium instead. The Tauri code (`src-tauri/`, incl. the DRM/vblank interposing) is in git
  history before that date if ever needed. Electron is the only npm dependency in the repo, and only here.
- Files: `main.js` (main process), `preload.js` (page bridge + page-side code), `titlebar.html` +
  `titlebar-preload.js`, `make-single.js` + `single-launcher.sh` (the .run package, below), `copy-web.js` (copies `index.html`, `css/`, `js/`, `assets/` into `desktop/web/`,
  gitignored, for packaging — a new top-level web folder must be added there). Unpackaged (`npm start`) it
  loads the repo's own `../index.html`, so web edits show without copying. The page loads from `file://`, so
  `setupPwa` skips the manifest/service worker.
- **Window:** a frameless `BaseWindow` with two `WebContentsView`s: the 32px title bar on top and the page below
  it — so the page's scrollbar ends below the bar (owner's requirement; an in-page bar had the scrollbar running
  past the close button). Bar: buttons only (no app name — owner: redundant with the header), `-webkit-app-region:
  drag` (double-click maximises), coloured from the theme: `preload.js` sends `--bg`, `--text`, `--text-2`,
  `--surface-2`, `--border` at load and when `<html data-theme>` changes (main.js filters them to plain colour
  characters), kept in window.json for the next launch's first paint. Chromium's frameless window resizes from its
  edges itself, the bar's top edge included. The views are laid out by `layout()` on `resize` **and** on maximize/unmaximize/restore/show plus a
  few delayed re-runs (`relayoutSoon`): on the owner's 1440p Wayland desktop a window maximised before it was shown got no
  `resize`, and the views stayed at the old normal size in the top-left corner of the maximised window.
- **Page code** (`pageMain` in preload.js) runs in the page's world via `contextBridge.executeInMainWorld`, before
  the app's scripts; it talks to main.js only through `window.fbDesktop` (contextIsolation + sandbox on, no Node in
  the page). It: wraps `Storage.prototype.setItem` so every write of `fretbored:v1` also goes to the settings file;
  blurs the header logo, which Chromium focuses when the window opens (a box round it);
  zoom keys (Ctrl +/=/−/0, Ctrl+wheel with touchpad pinch accumulated; main.js applies `setZoomFactor`, saves it);
  themed `::-webkit-scrollbar`s; Settings → Backup note with the file path and a "Desktop app" section (Native
  Wayland, Show frame rate); the frame-rate overlay (Ctrl+Shift+F: rAF fps/worst/graph + screen Hz, Electron/Chromium
  versions, platform and GPU feature status from `fb:render-info`); the close handshake. Ctrl+Shift+I = devtools.
- **Settings file:** `~/.config/fretbored/settings.json.gz` (`$XDG_CONFIG_HOME`), the Backup-export format
  (`{app, format, exported, settings}`), gzip, written atomically (symlinked file followed). An older plain
  `settings.json` is read when there's no .gz and deleted after the first .gz write. At launch the file overrides
  localStorage (once per run — `sessionStorage['fb-file-loaded']` — so a reload doesn't bring back the stale copy);
  with no file, localStorage is copied into it. On window focus main.js compares the file's mtime and sends
  `fb:settings-changed`; the page loads it and reloads (freezing its own save-on-unload). Meant for syncing the folder
  between machines / the Android app (same file and format); newest save wins.
- **Closing** (any way — button, Alt+F4, WM): main.js cancels the first `close`, sends `fb:close`; the page fires
  `pagehide` (store.js flushes its debounced save), waits for the file write, answers `fb:closed-ok`; 1.5 s fallback.
- **Paths:** Chromium's profile goes to `~/.local/state/fretbored/chromium` (`app.setPath('userData')`) — by default
  it would land in `~/.config/Fretbored`, next to the synced folder. Window state: `~/.local/state/fretbored/window.json`
  (`$XDG_STATE_HOME`) — normal bounds (`getNormalBounds`, recorded 400 ms after moves settle), maximised, zoom,
  `wayland`, `fps`, title-bar colours. A position off every screen is ignored; on Wayland no position is kept (apps
  never get one). A saved maximised window whose normal size covers the screen falls back to the default size.
- **Wayland:** Electron 45 / Chromium runs natively on Wayland by itself when `XDG_SESSION_TYPE=wayland`. Only the
  `--ozone-platform=` command-line flag changes that — `app.commandLine.appendSwitch('ozone-platform')` in main.js is
  **too late** (tested: ignored). So the "Native Wayland" setting (window.json `wayland`, default on) relaunches the
  app with `--ozone-platform=x11|wayland` when the running platform differs (`app.relaunch`, from `$APPIMAGE` when
  set — the AppImage's mount disappears when the first process exits). A flag given by hand wins. Crash guard:
  `wayland-starting` marker in the state folder before a Wayland start, deleted by `fb:page-ready`; still there at the
  next launch → X11, setting off, toast.
- Permissions: only `media` without video (tuner microphone + its device list) and `midi` (drum timing; Electron asks for it as `midiSysex` even for `{ sysex: false }`, so that name is allowed too — the page never asks for sysex); `autoplay-policy=no-user-gesture-required`
  (that switch does work from main.js); `backgroundThrottling: false` so the metronome keeps time behind other windows.
  Outside links (`setWindowOpenHandler`, `will-navigate`) go to `shell.openExternal`.
- **Packaging:** electron-builder (`npm run dist` → `desktop/dist/Fretbored-<version>-linux-x86_64.AppImage`, owner's
  naming `<App>-<version>-<platform>-<arch>.<ext>`; version from `desktop/package.json`). `publish: null` (otherwise it
  fails computing update info). `desktopName`/`syncDesktopName` make WM_CLASS `fretbored` match the .desktop file.
  Chromium's sandbox inside an AppImage: electron-builder 26's AppRun probes `unshare -Ur true` and adds `--no-sandbox`
  only when user namespaces are blocked (Ubuntu 24.04 AppArmor) — no custom launcher needed. No GStreamer, no system
  WebKit: audio and media are Chromium's own. ~120 MB. `.github/workflows/desktop.yml` builds on Ubuntu 22.04
  (`npm ci && npm run dist`) and uploads the artifact `Fretbored-<version>-linux-x86_64` (publishing: "Versions, builds and updates").
- **System-Electron package** (owner, 2026-12-02, CachyOS): `npm run dist:single` → `desktop/dist/Fretbored-<version>-linux-any.run`
  (~500 KB). `make-single.js` packs the same files as electron-builder (`build.files`) plus a minimal package.json
  (`desktopName` → WM_CLASS/app id `fretbored`) into an asar with `@electron/asar` (electron-builder's dependency) and
  appends it to `single-launcher.sh` (template: `@VERSION@`, `@ID@` = archive hash, `@ICON@` = base64 icon-512,
  `@OFFSET@` = payload byte offset, zero-padded so filling it in doesn't move the payload). The script unpacks it once to
  `~/.cache/fretbored/fretbored-<version>-<id>.asar` (deleting older ones) and `exec`s `$FRETBORED_ELECTRON`, else
  `electron`, else the newest executable `electronNN` on PATH or `/usr/lib/electronNN/electron` (Arch's versioned packages),
  found with shell globs only (the first version piped `ls` through sed and failed on the owner's CachyOS machine, cause
  unknown). `--install`/`--uninstall` write/remove
  `~/.local/share/applications/fretbored.desktop` + the hicolor icon. `app.isPackaged` is false there; `webRoot()` still
  picks `web/` because no `../index.html` sits next to the archive. main.js refuses Electron < 35 with a dialog
  (`MIN_ELECTRON`; `contextBridge.executeInMainWorld` needs it). The Wayland relaunch reuses `process.argv` (archive path
  included). Tested by `tests/desktop.single.js` (same xvfb-run command as below), with desktop/node_modules' Electron on
  PATH as `electron45`. CI uploads the AppImage and the .run as **separate artifacts** (owner: separate zips); inside its zip the .run
  is renamed plain `fretbored` (owner; the zip name has the version), release assets keep the versioned name. A zip
  drops the executable bit.
- Versions are pinned exactly (`electron` 45.5.0, `electron-builder` 26.18.0) with `package-lock.json` committed.
- **Testing:** `tests/desktop.electron.js` (Playwright's `_electron`, throwaway HOME): title bar, settings file,
  theme colours, zoom, overlay, mic permission, audio, links, close-flush, restore, sync-on-focus, and with `openbox`
  + `xdotool` installed (apt) drag/resize/double-click/maximise. Run `xvfb-run -a -s "-screen 0 1600x1000x24" node
  tests/desktop.electron.js` after `npm ci` in `desktop/` (`node node_modules/electron/install.js` if the Electron
  binary is missing). `xdotool` drags need small `mousemove_relative` steps with short sleeps. Unset `NODE_OPTIONS`
  for Electron (it rejects `--use-openssl-ca`). Wayland can be tried with `weston --backend=headless
  --socket=wl-test` + `WAYLAND_DISPLAY=wl-test XDG_SESSION_TYPE=wayland` (no GPU there: software compositing).
  Real 120 Hz and GPU behaviour can't be checked in the cloud container — ask the owner (Show frame rate).

## Android app (WebView)

- `android/` wraps the unchanged web app for Android (owner's request, 2026-12-02), **without bundling a browser**:
  Android's system WebView (Chromium, updated by Google Play) draws it, so the APK is ~250 KB. Plain Java, no
  libraries (no AndroidX, no Capacitor) — only the Android Gradle Plugin (8.13.2, Gradle 8.14.3 wrapper committed),
  compileSdk/targetSdk 35, minSdk 26. Sideloaded for now (owner), not on the Play Store.
- Files (`app/src/main/`): `MainActivity.java` (WebView, asset serving, bridge, pickers, permissions, system bars,
  back), `MetronomeService.java`, `SyncFolder.java`, `assets/fb-android.js` (page side), `res/` (theme, adaptive
  icon — foreground PNGs from `node tools/make-icons.js`, background `icon_bg` = the maskable icon's colour — and
  the notification's vector icon). `app/build.gradle`'s `copyWeb` task copies `index.html`, `css/`, `js/`, `assets/`
  into the APK's `assets/web/` at build time (a new top-level web folder must be added there, as in `desktop/copy-web.js`).
- **Serving:** `shouldInterceptRequest` answers `https://appassets.androidplatform.net/…` (the host reserved for this)
  from `assets/web/` — a secure origin, so `getUserMedia` (tuner) works with no network; localStorage persists per
  origin, so **never change that host** (it would lose everyone's settings). `index.html` gets
  `<script src="fb-android.js">` inserted before its first script as it is served. `app.js` `setupPwa` skips the
  manifest and service worker when `window.fbAndroid` exists (a service worker's fetches would bypass the interception).
- **Bridge:** `window.fbAndroid` (`@JavascriptInterface`, called on a WebView thread; UI work via `runOnUiThread`, file
  IO on a single-thread executor). Native → page by `evaluateJavascript` of `fbAndroidSettingsChanged(text)`,
  `fbAndroidFolderChosen({name, text|error})`, `fbAndroidBack()` (true = it closed a dialog/menu) and `FS.emit('metronome:stop' | 'metronome:start')` (start is handled in `app.js`, which builds the tab first if needed).
- **Metronome with the screen off** (owner's must-have): `metronome.js` emits `metronome:running` (true/false) and
  listens for `metronome:stop`. While running, `MetronomeService` is a `mediaPlayback` foreground service (notification
  with Stop, low-importance channel, POST_NOTIFICATIONS asked once) holding a partial wake lock. Stopped **from the notification** it stays in
  the foreground on standby (no wake lock; buttons Start and Close) — without it Android freezes the cached app and Start would reach nothing;
  `onStart`, Close or a swipe (Android 14+) ends standby, and a stop inside the app ends the service at once. While it exists, update it with
  `notify()`, never a second `startForegroundService` (may be refused from the background); the WebView's renderer
  keeps `RENDERER_PRIORITY_IMPORTANT` even when invisible (`setRendererPriorityPolicy(…, false)`); `onStop` only calls
  `web.onPause()` when the metronome isn't playing; `FLAG_KEEP_SCREEN_ON` while it plays (WebView has no Wake Lock
  API; the power button still turns the screen off). Back with it playing = `moveTaskToBack`. `configChanges` keeps
  the activity (and WebView) on rotation. The beat timing itself is the page's (worker ticks + audio clock) — unchanged.
- **Sync folder** (owner's must-have): Settings → Android app → Choose sync folder (Storage Access Framework tree,
  persisted permission). `settings.json.gz` there = the desktop app's file (Backup-export layout, gzip). Page side
  mirrors desktop `preload.js`: `setItem` of `fretbored:v1` is wrapped → `settingsWrite`; at launch the file wins once
  per run (`sessionStorage['fb-file-loaded']`); `onResume` compares the file's last-modified and hands a changed file
  over (`fbAndroidSettingsChanged`; while the metronome plays the change is kept in `waiting`, file writes pause, and it is loaded when the metronome stops — the native side hands a change over only once; reload with `frozen` set).
  Choosing a folder that already holds different settings asks (confirm): OK loads them, Cancel overwrites them. No
  folder = localStorage only. SAF writes use mode `"wt"` (not atomic — a provider has no rename-over).
- Also: `<input type=file>` → `onShowFileChooser` (`*/*`, phones mislabel .json); Backup export's blob download is
  caught by a capturing click handler on `a[download]` → `saveFile` → `ACTION_CREATE_DOCUMENT`; `confirm`/`alert`
  as plain AlertDialogs; outside links → the browser; edge-to-edge (API 30+) with the root padded by system bars,
  cutout and keyboard, its background = the theme's `--bg` (sent by the page, kept in prefs for the next start).
- **Building:** `cd android && ./gradlew assembleRelease` (needs `ANDROID_HOME`/`local.properties` and JDK 17+) →
  `app/build/outputs/apk/release/Fretbored-<version>-android-universal.apk`. versionName = `desktop/package.json`'s
  version; versionCode = `GITHUB_RUN_NUMBER` (1 locally) so CI builds always update. Release signing from env
  (`ANDROID_KEYSTORE_FILE` + the three secrets), else the debug key. `desktop.yml` runs `.github/workflows/android.yml`, which uploads the artifact
  `Fretbored-<version>-android-universal`. The keystore must never
  change, or installed apps refuse updates.
- **Testing:** `node tests/android.browser.js` drives the page side in headless Chromium with the same serving and a
  fake bridge (sync folder, metronome hook, export, back, bar colour). The native side can't run in the cloud
  container (no KVM → no emulator): `./gradlew assembleRelease lintRelease` must pass, and the owner checks on the
  phone (screen-off metronome, notification Stop, folder sync, tuner). In a fresh container the SDK installs with
  the command-line tools from dl.google.com (`sdkmanager "platforms;android-35" "build-tools;35.0.0"`).

## Architecture

Everything hangs off one global namespace, `window.FS`. Each file is an IIFE that adds to it.
Script order in `index.html` matters:

| File | Provides |
| --- | --- |
| `js/theory.js` | `FS.theory` — pitch classes as 12-bit masks, note spelling, scale library (~55, Common/Rare/Exotic), chord library (12 basic + ~25 advanced), `matchScale`, `identifyChord`, `generateVoicings`, `generateArpeggioShapes`, modes |
| `js/tunings.js` | `FS.TUNINGS` presets (MIDI notes, lowest string first; `flats` flag for label spelling), string/fret options |
| `js/store.js` | `FS.standalone` (desktop/Android app), `FS.saveNow()` (immediate write, for pagehide handlers that change settings), `FS.settings` (persisted in localStorage key `fretbored:v1` — the only thing the app stores; `FS.exportData()` / `FS.importData(obj)` back it up to / restore it from a JSON file via the Settings dialog's Backup section), `FS.save()`, event bus `FS.on/emit`, tuning helpers, `FS.toast`, DOM helper `FS.h(tag, attrs, ...children)` |
| `js/audio.js` | Shared AudioContext (`FS.audio.ctx()`), Karplus–Strong pluck synth (`playNote(midi, when, dur, gain, {clean}?)` → a handle for `stopNote(note)`, which cuts a note already queued (notes are scheduled on the audio clock ahead of time, so a Stop button must call it, not only clear its highlight timers), `prepare`) through one shared guitar chain (`buildChain(ctx, {tone, reverb, delay}, dest)`, rebuilt when `fretboard.tone/reverb/delay` change, old chain freed after 6 s): `buildTone` = highpass → pre-gain → WaveShaper → peaking EQ → cabinet low-pass → level (`FS.TONES`: Clean, Overdriven — Distortion was removed by the owner as too messy; a saved one is reset to Clean in `store.js`), then delay (`FS.DELAYS`, feedback loop with a low-pass) and reverb (`FS.REVERBS`, ConvolverNode with a generated noise impulse) on parallel sends — nothing built while they're off. Palm mute (`fretboard.palmMute`) = a separate damped Karplus–Strong buffer (`makePluck(midi, muted)`, cached per note+mute, ×1.8 gain). `{clean:true}` (tuner) skips all of it. The smoke test renders offline to check tone levels, palm-mute decay, echo timing and reverb tails; metronome clicks (`loadSamples`, `playSample`, `playBuffer`) — see Audio below |
| `js/fretboard.js` | `FS.Fretboard` SVG component (shared by Scales/Chords/Arpeggios/Trainer), woods (`FS.WOODS`), horizontal/vertical layout, tap / long-press / right-click handling. Dot colours come from the app theme, their look from the app style (see below). Model: `{ notes: [{s, f, kind: 'root'|'note'|'faint', label, iv?, color?, dim?}], muted, isActive?(s, f), focus?: {lo, hi}, spotlight? }` — `color` overrides the theme (dark label), `dim` fades a note (class `.dim`) and `spotlight` (svg class `.spot`) rings + glows every non-dim note (Scales' pentatonic focus), `isActive` shades other cells, `focus` (Chords/Arpeggios) crops a vertical board to those frets via the SVG viewBox (`cropRange`) unless `fretboard.wholeNeck`; the toggle button is added after the host |
| `js/fbcontrols.js` | The guitar settings fields (strings, tuning, frets, labels, layout, tone, palm mute, reverb, delay, wood, left-handed), built into the Settings dialog's Guitar section (never onto a tab), + custom tuning editor dialog |
| `js/settings.js` | The Settings dialog (header gear): sections Guitar (`fbcontrols`), Arpeggios, Trainer, Metronome sound, Backup (export/import, status text inline), then the About link (`.settings-about`, deliberately not a `.settings-section`: the desktop and Android apps insert theirs after the last section, so About stays last). `FS.setupSettings(prepareTab)` builds it at startup; `FS.settingsHost(id)` is where a tab appends its own settings controls (`arpeggios`, `trainer`, `metronome`). Opening it first builds those tabs (`ensureInit`), so the controls exist even if the tab was never shown |
| `js/nowbar.js` | Permanent "now viewing" bar on every tab with a play button (Scales, Chords, Arpeggios, Circle of Fifths): the name, notes and play action. Its ↑/↓ button jumps to the title and is shown only while the title is off screen. Phones (and Circle everywhere): fixed to the bottom of the screen, a child of `body`; `body.has-now-bar` pads the page end so it never covers content. Desktop (`min-width: 761px`, owner): `FS.pinBoard(panel, bar?)` (also used by the Trainer, without a bar) makes the `.board-card` `position: sticky` (`.pinned`) under the top bar and moves the bar into the panel right after it (`.docked`, sticky below the board); `top`s are set from JS because the board's height varies. A board taller than 60% of the window isn't pinned (only the bar is). `.pin-stuck` on the panel adds `--bg` bands over the 10px gaps; a pinned board gets an opaque base colour because `.card`'s gradient is slightly see-through |
| `js/scales.js`, `chords.js`, `arpeggios.js`, `circle.js`, `trainer.js`, `metronome.js`, `tuner.js` | One `FS.init<Tab>(panel)` per tab; a tab's options that live in Settings are appended to `FS.settingsHost(tab)` in its init (the trainer's game/frets/strings/options, arpeggio direction/speed, metronome sound). Adding a tab: button + panel in `index.html`, script tag, `TABS` and the init map in `app.js`, defaults in `store.js`, a section in `tests/smoke.browser.js` |
| `js/drums.js` | `FS.drumTiming(opts)` — the Metronome's collapsible "Drum timing (MIDI)" card (`metronome.drums`, collapsed by default, first in `.met-side`): Web MIDI note-ons (asked for only when open **and** on the Metronome tab — `initMetronome` also runs when Settings opens) scored against the metronome's beats (`eng.log`, every scheduled beat of the run, ~20 s kept). A hit's time = `audibleNow()` − (now − `event.timeStamp`) − `offsetMs`, i.e. compared with the click as heard. A hit is scored only once a beat after it is scheduled (`pending`), so a late hit at a slow tempo isn't matched to the previous line. Canvas timeline (own rAF loop while running and open; colours read from CSS variables, re-read on `data-theme` change), lanes by GM drum map. Grid/tolerance/offset changes re-score the run. Until a MIDI input is connected (`ready`, set via `setStatus(text, ok)` from `listen()`, which `onstatechange` re-runs on hot-plug) the open card shows only the status line — `.dt-full` (canvas, stats, fields) is hidden; owner's request. Not in the Android app (WebView has no Web MIDI); the desktop app allows the `midi`/`midiSysex` permission (Electron uses the latter name even without sysex) |
| `js/heatmap.js` | `FS.heatmap(opts)` → `{ el, render() }`: GitHub-style practice calendar (SVG, Sunday on top, weeks fitted to the width — 12…53, ResizeObserver; tap a day to show it in the caption). Also `FS.dayKey(date)`, `FS.pruneDays(obj)` (keeps `FS.HISTORY_DAYS` = 371), `FS.fmtMinutes(secs)`. Used by the Trainer (`stats.days`, notes answered) and Metronome (`metronome.usage`, seconds played) **only when `FS.standalone`** (store.js: `window.fbDesktop` or `window.fbAndroid` exists) — owner: the website's storage isn't durable enough, so it neither shows nor tracks it |
| `js/about.js` | `FS.setupAbout()`: the About dialog (version-free: what it is, Lunar Magma's logo, the license, the repository — the only GitHub link in the app, owner), opened from `#about-btn` at the bottom of Settings |
| `js/pitch.js` | `FS.pitch` — McLeod pitch detector with FFT autocorrelation (pure, unit-tested) |
| `js/app.js` | Tabs (`FS.showTab(tab, from?)`), theme, startup, header pop-up menus (`popupMenu`, also `FS.popupMenu` for the metronome's subdivisions: colour theme + style picker), `FS.setupSettings(ensureInit)` at startup, the phone tool menu (`setupToolMenu`, see "Phone tool menu"), phone swipe between tabs (`setupSwipe`: the panel follows the finger once the move is clearly sideways — a non-passive `touchmove` then cancels page scroll — and on release slides off (past 30% width or a quick flick) or springs back; rubber-band at the first/last tab; ignores gestures starting on sideways-scrolling elements, inputs, dialogs or `[data-noswipe]`). Tabs are initialised lazily on first view |
| `css/style.css` | All styles; colours are CSS variables on `:root` (Dark) and one `:root[data-theme='…']` block per app theme |

Events: `fretboard` (any fretboard setting or tuning changed → re-render), `tab` (tab switched),
`scales:set` (Circle → Scales hand-off).
The guitar settings and the moved tab options are in the Settings dialog (`#settings-dialog`, opened by `#settings-btn`). It is modal: open it to change them and close it (`.settings-head .icon-btn`) before clicking the tabs.

Phone tool menu (owner, 2026-12-27; no sideways-scrolling tab bar): at `max-width: 1020px` — where the seven tabs stop
fitting, so also a phone on its side; not the 760px of the other phone rules — the header is `.brand` (38px icon with the name stacked, "Fret"
centred over "bored", owner's pick from five mock-ups), `#tool-btn` centred in the space between the name and the right-hand buttons (owner: not on
the screen width), actions. `#tool-btn` looks exactly like a selected tab in every style (owner: no effect of its own — it is in
the selected-tab selectors in style.css; a glow of its own was rejected) and shows the current
tool's name (copied from its tab button by `showTab`), and the same `.tabs` nav becomes a one-column list
(`.open`, placed under the button by `setOpen`; the desktop bar's look, pill on the current tool, no icons, button and rows both 16px — owner, who replaced a
grid of icon tiles), with `#tool-shade` over the page. Both ways to choose must keep working (owner): tap then tap, and
press–slide–release. It opens on press; touch events (not pointer events, see the Firefox quirk) drive the button and the
rows with `preventDefault`, so no click follows; mouse/pen use captured pointer events; a bare click (keyboard, screen
reader, Android's back button) toggles it. Chrome drops the click of a tap made while the page still coasts from a swipe,
another reason the rows act on touch. Tests on a narrow page must open `#tool-btn` before clicking `#tab-…`. A new tab
must still fit: the list can't scroll under a finger
(shorter rows under 480px of height, for a phone on its side).

Layout rule (owner): wherever a fretboard appears, its card (`.board-card`) is the first section of
the tab — each tab does `panel.prepend(panel.querySelector('.board-card'))`. Same for the circle of
fifths: the wheel comes first (Key/Mode controls and info sit beside it on desktop, below on phones).

Settings: add new keys to `DEFAULTS` in `store.js`. `merge()` drops unknown keys and replaces
values whose type doesn't match the default (a default of `null` accepts anything). A nested
object default only keeps the keys it lists, so free-form maps (e.g. `trainer.stats`) must default
to `null` and be initialised in code (`trainer.stats` = `{ notes, pos, days, streak }`; each `notes`/`pos`/`days`
record is `[asked, correct, msSum, timedN]` (`days` kept for a year, `FS.pruneDays`) — the last two (answer times of right answers, added later, so may be
missing) drive the speed points, "🐢 slow" flags and the slow-note weighting of "Focus on weak spots"; `streak` =
`{ count, last, best }` for the 50-notes-a-day streak, rebuilt from `days` by `initStreak` when missing). To change a default for people who already have the old one
saved, bump a version key and migrate once in `store.js` (see `trainer.version`).

The app icon (`assets/icon.svg`, owner's pick from a set of mock-ups) is a fretboard tile whose note
dots spell an F — dark dots with violet rings and a coral root ring top-left (the Ring style and the Dark theme's dot colours). It is duplicated
inline in `index.html` as the favicon data URI and the header `.logo` SVG, and as
`assets/icon-maskable.svg` (same artwork scaled 0.78 into the safe zone) + the PNGs in `assets/icons/` —
keep them all in sync. The header name is the `.wordmark` SVG: "Fret" + "bored" set in Audiowide (SIL OFL)
and converted to two paths (`.wm-fret` → `--text`, `.wm-bored` → `--accent-2`) because the app can't
load fonts; `tools/make-wordmark.py` regenerates the paths (dev-time only, needs fontTools + the TTF). Each word is its own SVG inside `.wordmark`: side by side on desktop, stacked under 1020px (owner).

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
- Scales pentatonic focus (`scales.pentFocus`): only for the seven diatonic modes (`DIATONIC` in `scales.js`) — major-3rd modes → major pentatonic, minor-3rd → minor, Locrian → its parent major key's pentatonic (intervals 1 3 5 8 10, root dimmed; owner's choice). Notes outside get `dim`, the board `spotlight`; chips get `.missing`; Play and the now-bar use the five notes.
- Clear buttons (`.clear-btn`, under the board on Scales/Chords/Arpeggios): Scales sets `pcs = 0` (empty board; the next tap becomes the root via `makeRoot`, Play is guarded), Chords sets `custom` to all −1 (`isEmpty`, no diagram/Strum/crop; a saved custom shape is named at init by `nameShape`), Arpeggios sets `custom = []` (its existing "Empty shape" state).
- Metronome practice time (apps only): `usageStart/usageStop/trackUsage` in `metronome.js` add whole seconds of play to `metronome.usage[dayKey]` every 30 s, on stop, and on hide/pagehide (with `FS.saveNow()`, since a debounced save wouldn't run). Chunks over 10 min are ignored as clock jumps.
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
- Async starts (metronome `start()`, tuner `openMic()`): guard with a `starting` flag, never await the wake
  lock (Stop may come first, and the code after it would then run on a stopped metronome — it left the Android
  service on), and check after the await that the tab is still shown. Browsers drop a wake lock when the page is
  hidden: `holdScreen()` asks again on return.
- Document-level key handlers (metronome, trainer) must skip keys already used (`e.defaultPrevented`: tab arrows,
  theme menu) and stay quiet while a `dialog[open]` covers the page.
- Visual sync (`metronome.syncMs`, −100…+300 ms): `draw()` uses `audibleNow() - syncMs`, so only the
  visuals shift. The earliest setting is bounded by `LOOKAHEAD` — beats must already be queued to be
  drawn early. The smoke test measures the light-vs-audio lag at 0 and +200 ms.
- Tempo entry: the big number (`.bpm-num`) is an `<input>` styled as text (read `.value`, not `textContent`). It has `pointer-events: none` until focused; its
  wrapper `.bpm-box` takes click-to-edit (text cursor) and wheel (also on the slider). Dragging it to change the tempo was removed by the owner; don't bring it back. Typing applies on blur/Enter; `showBpm()` never
  writes while it's being edited; controls that may not take focus call `commitTempo()` first. The wheel is ignored within 200 ms of a page scroll.
- Subdivision menu: `.sub-btn` + `.sub-menu` through `FS.popupMenu` (app.js), not a `<select>` (options can't hold drawings). `noteIcon(id)` draws each figure as SVG from `FIGURES`
  (note positions, beams, dot, tuplet) — a new subdivision needs an entry there too. Android's back button closes it (`fb-android.js`).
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
- **WebKitGTK `getOutputTimestamp()`** (seen in the old Tauri desktop build; Safari/Epiphany share the engine) returns a `performanceTime` ahead of `performance.now()` and running at
  twice real speed, which pushed the metronome's "audible now" ever further back — no beat lights at all in the
  desktop app. `audibleNow()` only trusts a timestamp from the past within 0.5 s of `currentTime`, else falls back.
  WebKitGTK also reports a missing microphone as `OverconstrainedError` (tuner says "No microphone was found").
- **Web MIDI:** Chrome asks permission even without sysex; Firefox (108+) installs a "site permission add-on" when asked; Safari and Android WebView have none. A `MIDIMessageEvent.timeStamp` is on the `performance.now()` clock (the OS arrival time in Chrome); `drums.js` falls back to now when it's 0 or odd. Only Chromium is here: the smoke test fakes `navigator.requestMIDIAccess` — real devices and Firefox need the owner.
- Horizontal swipes can trigger the browser's history back/forward gesture (seen in headless Chromium,
  which left the page mid-test); `html { overscroll-behavior-x: none }` stops it.

## Testing

```
node tests/theory.test.js      # spelling, matching, voicings
node tests/pitch.test.js       # tuner pitch-detector accuracy
node tests/smoke.browser.js [screenshot-dir]   # headless Chromium, desktop + phone, every tab
node tests/regressions.browser.js              # one case per fixed bug, each on its own page, in parallel
node tests/pwa.browser.js      # installable app: installability, precache list, offline, updates
node tests/android.browser.js  # Android app, page side (fake native bridge)
xvfb-run -a -s "-screen 0 1600x1000x24" node tests/desktop.electron.js   # desktop app (needs desktop/ npm ci)
xvfb-run -a -s "-screen 0 1600x1000x24" node tests/desktop.single.js     # system-Electron .run package (same)
```

- Run all six before pushing (they don't depend on each other, so they can run at the same time); also `node --check js/*.js sw.js`. Run the desktop tests too when `desktop/` changed, and `./gradlew assembleRelease lintRelease` in `android/` when it changed.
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

## Versions, builds and updates

(owner, 2026-12-23) The version is in `desktop/package.json` (all platforms), the build is the
`desktop.yml` run number (never rename the file: that restarts the count), the channel release, dev or
local. `desktop.yml` starts every build: it calls `android.yml` (so the versionCode is the shared
number), deploys the website, and publishes a passing main to the rolling `dev` pre-release and a
`v<version>` tag as a release (`.github/scripts/publish-release.sh`). About reads `js/version.js`
(empty in the repo = "Local build"), which the builds overwrite (`tools/write-version.js`; the Gradle
`copyWeb` task). The website shows version and build, no channel; it needs Settings → Pages → Source
"GitHub Actions". The **desktop app** checks once a day for a newer build (`desktop/update.js`, in the
main process, so the web app still makes no network requests; off by default in local builds; choices
in window.json): it only notifies and links, never downloads or installs. **The Android app has no
update check** (owner: no network permission). Keep Actions artifact names (Yoink follows them). Never
create a version tag or release without asking. Test: `node tests/update.test.js`.

(owner, 2026-12-25) Everything about the update check (on/off, Releases/Dev builds, Check Now
with its answer, Get it) is in the About dialog, not in the settings, in every one of the owner's
desktop apps. Check Now checks at once, whatever the daily limit and the on/off say.

## Lunar Magma, About and the license

- Lunar Magma is the name the owner publishes this software under (owner, 2026-12-21). The About dialog (`js/about.js`, `FS.setupAbout()`; the About link at the bottom of Settings) shows its logo, coloured from the theme by CSS. The desktop and Android apps get it from the web files. The README uses `docs/lunar-magma/`.
- Fretbored is MIT.
