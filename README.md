# <img src="assets/icon.svg" width="32" height="32" alt=""> Fretbored

Guitar and bass practice in the browser: scales, chords, arpeggios, circle of fifths, a fretboard trainer, a tuner and a precise metronome — plain HTML/CSS/JS with no dependencies. Also available as an installable web app, a Linux desktop app and an Android app.

![Fretbored's Scales tab: C major across the whole fretboard](docs/screenshots/desktop-scales.png)

- **Scales**: any key, ~55 scales across Common / Rare / Exotic. Click frets to add or remove notes and Fretbored works out which scale you've made; right-click or long-press (or the *Tap to: Set root* switch) to change the root. *Clear* empties the board so you can tap in any set of notes (the first one becomes the root) and have it named. Scales that share the same notes are listed (C Major = D Dorian = A Natural Minor …). On the diatonic modes, *◎ Pentatonic* highlights the matching pentatonic inside the scale and dims the other two notes.
- **Chords**: 12 core chord types plus ~25 advanced ones, generated as playable voicings for your tuning in several positions up the neck, shown as a chord diagram and as tablature (e.g. x32010). Edit the shape — or *Clear* the board and draw one from scratch — and the chord is re-identified (including slash chords and alternative names); *All chord tones* shows every chord tone on the neck.
- **Arpeggios**: arpeggio shapes for every chord type — the five CAGED positions or sweep-picking shapes (6/5/4/3-string) — shown on the fretboard and as tablature, with up/down playback from slow up to “max shred” (20 notes a second). Tap notes on the fretboard (or *Clear* it first) to build your own shape: the arpeggio is identified from its notes, and the tab and playback follow it.
- **Circle of Fifths**: pick a key and mode (or tap a segment of the wheel) to see the diatonic chords with Roman numerals (tap to hear them), key signature, relative keys and the mode's character; *Show on fretboard* opens the scale on the Scales tab.
- **Trainer**: fretboard note games — name the highlighted note, or find every place a note occurs — with fret/string practice areas, naturals-only, answer timing with speed-bonus points, weak-spot focus (misses and slow notes), sound, a 60-second challenge, a daily streak (50 notes a day), and saved progress (7-day history, accuracy and speed by note and string; in the desktop and Android apps also a year-long practice calendar).
- **Tuner**: traditional needle and strobe modes, instrument (per-string, using your tuning) or chromatic, adjustable A4 reference, reference tones and a microphone picker (system default unless you choose one).
- **Metronome**: 20–300 BPM (click the big number to type, or use the mouse wheel over it), tap tempo, keyboard control (Space, ↑/↓, T), accents, odd-meter grouping, subdivisions, step and gradual tempo trainer, gap trainer, Classic/Digital/Beep click sounds, and a visual-sync adjustment for devices with audio delay. Sample-accurate Web Audio scheduling. For drummers, an optional **Drum timing** section reads an e-drum kit over MIDI (USB) and shows every hit on a scrolling timeline against the beat grid, with early/late averages per drum (Chrome, Edge, Brave, Firefox and the desktop app). In the desktop and Android apps it also keeps a practice calendar of the minutes played each day.
- A slim bar on Scales, Chords, Arpeggios and Circle of Fifths always shows what you're looking at (name and notes) with its play button — at the bottom of the screen on phones; on desktop it sits under the fretboard, which stays pinned below the top bar while you scroll.
- Guitar settings (in Settings, ⚙ at the top — the same for every tab): 4–8 strings (guitar and bass), preset and custom tunings, 21/22/24 frets, note or interval labels (note dot colours follow the app theme), clean or overdriven guitar tone with palm mute, reverb and delay, ebony/rosewood/maple, left-handed mode, and a sideways or vertical layout on phones (the vertical board on Chords and Arpeggios shows just the current shape, with a button for the whole neck).
- App colour themes: Dark (default), Light, AMOLED Black, Dracula, Solarized, Tokyo Night and Catppuccin Latte / Frappé / Macchiato / Mocha — pick one from the palette button at the top.
- App styles for the note dots, buttons and tabs, combined with any colour theme: Ring (default: dark dots with a coloured ring), Classic (filled dots) and Target — in the same palette menu.
- **Settings** (⚙ at the top): the guitar settings, arpeggio direction and speed, the Trainer's game, frets, quiz strings and options, the metronome's click sound, volumes and visual sync — and backup: export everything (settings, custom tunings, Trainer history and streak) to a file and import it on another device.
- On phones, the name of the current tool at the top (between the name and the buttons) opens a menu of all seven: tap it and then a tool, or press, slide to a tool and let go.
- On phones, swipe the page left or right to move between tabs — the page follows your finger.

## Downloads

No GitHub account needed:

- [Latest release](https://github.com/singularity098/fretbored/releases/latest)
- [Development build](https://github.com/singularity098/fretbored/releases/tag/dev): the newest code, less tested

Once a day the desktop app looks whether there's a newer build and shows a notice that opens its
release page; turn that off or pick development builds in Settings → Desktop app. It never downloads
or installs anything. The Android app has no network access, so it doesn't check: look at the pages
above. The website is always the newest.

## Screenshots

| Chords | Arpeggios |
| --- | --- |
| ![Chords tab](docs/screenshots/desktop-chords.png) | ![Arpeggios tab](docs/screenshots/desktop-arpeggios.png) |
| **Circle of Fifths** | **Trainer** |
| ![Circle of Fifths tab](docs/screenshots/desktop-circle.png) | ![Trainer tab](docs/screenshots/desktop-trainer.png) |
| **Tuner** | **Metronome** |
| ![Tuner tab](docs/screenshots/desktop-tuner.png) | ![Metronome tab](docs/screenshots/desktop-metronome.png) |

On a phone (vertical fretboard layout):

<p>
  <img src="docs/screenshots/phone-scales.png" width="190" alt="Scales on a phone">
  <img src="docs/screenshots/phone-chords.png" width="190" alt="Chords on a phone">
  <img src="docs/screenshots/phone-arpeggios.png" width="190" alt="Arpeggios on a phone">
  <img src="docs/screenshots/phone-metronome.png" width="190" alt="Metronome on a phone">
</p>

## Running it

Open `index.html` in a browser — that's it. It works offline from disk; everything is bundled, and every sound (including the metronome clicks) is generated in code. The one exception is the tuner: browsers may refuse the microphone on a page opened from disk (it needs a secure page — https or `localhost`), so use the hosted site or a local server for it.

To serve it locally instead: `python3 -m http.server` or `npx http-server .` (any static server works).

## Install it as an app

On the hosted site Fretbored can be installed like an app — its own icon, full screen, works offline:

- **Android, Chrome/Brave/Edge:** tap **Install** in the top bar (or the browser menu → *Install app*).
- **Android, Firefox:** browser menu (⋮) → *Install* / *Add to Home screen*.
- **iPhone/iPad, Safari:** Share → *Add to Home Screen*.
- **Desktop Chrome/Edge:** the install icon in the address bar, or **Install** in the top bar.

Updates install themselves: each launch quietly downloads the latest version, which is used the next
time you open the app.

## Linux desktop app

Fretbored also comes as a native Linux app (built with [Electron](https://www.electronjs.org), so it
runs on the same Chromium engine as Chrome) — the same app as the website, in its own window, no
browser needed. Each build on GitHub (**Actions → Desktop app**, or a release) produces two packages,
each its own download (in Actions, its own zip):

- `Fretbored-<version>-linux-x86_64.AppImage` — self-contained (brings its own Electron, ~120 MB):
  `chmod +x` it and run it.
- `fretbored` (on releases: `Fretbored-<version>-linux-any.run`; the name doesn't matter) — a single
  small file (under 1 MB) that uses the Electron installed on your system (version 35 or newer;
  Arch / CachyOS: `sudo pacman -S electron`, which pacman keeps up to date). `chmod +x` it and run
  it — e.g. put it in `~/.local/bin`; `--install` adds Fretbored to your application
  menu (and `--uninstall` removes it). It unpacks the app into `~/.cache/fretbored` on first start.
  Set `FRETBORED_ELECTRON=/path/to/electron` to choose a particular Electron; without it the file
  uses `electron`, else the newest versioned one (`electron45`, …).

The tuner can use the microphone in the desktop app too. Animation and scrolling follow the
screen's refresh rate (120/144 Hz included). The window remembers its size, position, whether it
was maximised and the zoom level (**Ctrl +/−/0** or **Ctrl + mouse wheel**), in
`~/.local/state/fretbored/window.json` (on Wayland only the size, since Wayland doesn't let apps
place their windows). **Ctrl+Shift+I** opens the developer tools.

Like the Android app, the desktop app shows a GitHub-style **practice calendar** on the Trainer
(notes answered per day) and Metronome (minutes played per day) tabs: a square per day for the last
year, darker for more practice; hover or tap a day to read it. The website doesn't have it, because a
browser may clear its storage — the apps keep it in their settings file.

**Settings → Desktop app** has:

- **Native Wayland** (on; only shown on a Wayland desktop): runs the app on Wayland directly. Turn it
  off to run it through XWayland instead. It takes effect after a restart; if a launch on Wayland
  fails, the next launch goes back to X11 by itself.
- **Show frame rate** (also **Ctrl+Shift+F**): a meter in the window's corner — frames per second, a
  graph of frame times, the screen's refresh rate, and whether Chromium draws with the GPU.

Settings and progress are saved to `~/.config/fretbored/settings.json.gz` (the same JSON as
**Settings → Backup → Export**, gzip-compressed — `zcat` shows it, and unpacked the web app can
import it; an older uncompressed `settings.json` is converted automatically). To share them between computers,
sync that folder with Syncthing, Nextcloud, Dropbox or similar (or make it a symlink into a synced
folder). When the file changes on disk, the app picks it up the next time its window comes to the
front. The newest save wins — the app doesn't merge two computers' changes, so avoid changing
settings on two machines at the same time.

Build it yourself (needs Node.js 22):

```
cd desktop
npm ci
npm start          # run it from the repository's files
npm run dist       # → dist/Fretbored-<version>-linux-x86_64.AppImage
npm run dist:single  # → dist/Fretbored-<version>-linux-any.run (uses the system's Electron)
```

The desktop build copies `index.html`, `css/`, `js/` and `assets/` into the app; the web
version itself is unchanged and still needs no build step.

## Android app

Fretbored also comes as an Android app (Android 8 or newer). It doesn't bundle a browser: it shows
the app in Android's own built-in WebView (the Chromium engine that Google Play keeps up to date), so
the APK is only about 250 KB. Each build on GitHub (**Actions → Android app**, or a release) produces
`Fretbored-<version>-android-universal.apk`. Install it by opening the file on the phone (allow
"Install unknown apps" for your browser or file manager when Android asks). Later builds install
over the old one and keep your settings.

What the app adds over the website:

- **Metronome with the screen off.** The metronome keeps playing with the screen locked or another
  app in front. While it plays, a notification shows with a **Stop** button (allow notifications
  when asked the first time); after stopping there, the button becomes **Start**, until you close the
  notification or open the app. The back button leaves the app without stopping it.
- **Sync folder** (**Settings → Android app → Choose sync folder…**). Settings, Trainer history and
  streak are also saved to `settings.json.gz` in that folder, the same file the Linux desktop app
  keeps in `~/.config/fretbored`. Sync the folder with Syncthing or similar to share settings with
  your computers. Changes from other devices are loaded when the app comes back to the front, and the
  newest save wins. If the folder already has settings when you choose it, the app asks which copy to keep.
- **Practice calendars** on the Trainer and Metronome tabs (notes answered / minutes played per day,
  for the last year), as in the desktop app.
- The tuner's microphone works offline. **Export** saves backups through Android's "save as" dialog.

Build it yourself (needs JDK 17+ and the Android SDK with platform 35):

```
cd android
./gradlew assembleRelease   # → app/build/outputs/apk/release/Fretbored-<version>-android-universal.apk
```

Without the signing variables (`ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) a local build is signed with the debug key. It installs,
but it can't update an APK from GitHub (or the other way round) without uninstalling first.

## Hosting on GitHub Pages

The site is static, so GitHub Pages can serve it straight from the repository:

1. Repository **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**, pick the branch (e.g. `main`) and the `/ (root)` folder, then **Save**.
3. After a minute the site is live at `https://<user>.github.io/fretbored/`.

Live site: **https://singularity098.github.io/fretbored/**

(The `.nojekyll` file tells Pages to serve the files as-is.)

## Development

- No build step. Scripts are plain (non-module) JavaScript so the page works from `file://`.
- `node tests/theory.test.js` — tests for spelling, scale/chord matching and voicing generation.
- `node tests/pitch.test.js` — pitch detector accuracy tests.
- `node tests/smoke.browser.js` — headless-Chromium smoke test of every tab (desktop + phone); needs Playwright.
- `node tests/regressions.browser.js` — one check per bug fixed earlier (races, keyboard, imports, key names); needs Playwright.
- `node tests/pwa.browser.js` — installable-app test (installability, offline, updates) over a local server.
- `node tests/android.browser.js` — the Android app's page side in headless Chromium, with a fake native bridge.
- `node tools/screenshots.js [tab ...]` — re-captures the README screenshots in `docs/screenshots/` (default settings, desktop + phone).
- `node tools/make-icons.js` — re-renders the PNG app icons from `assets/icon.svg` / `assets/icon-maskable.svg`.
- `desktop/` — the Linux desktop wrapper (see *Linux desktop app*); `xvfb-run -a -s "-screen 0 1600x1000x24" node tests/desktop.electron.js` and `… node tests/desktop.single.js` (the system-Electron package) test it, after `npm ci` there.
- `android/` — the Android wrapper (see *Android app*); `./gradlew assembleRelease lintRelease` there builds and checks it.
- `CLAUDE.md` — architecture, conventions and hard-won browser notes for AI-assisted development.

| File | Purpose |
| --- | --- |
| `js/theory.js` | Note spelling, scale & chord library, matching, voicing generator |
| `js/tunings.js` | Preset tunings |
| `js/store.js` | Settings persistence, events, helpers |
| `js/audio.js` | Web Audio context, plucked-string synth, tone / reverb / delay chain, generated metronome clicks |
| `js/fretboard.js` | Shared SVG fretboard |
| `js/nowbar.js` | The pinned "now viewing" bar with the play button, and the pinned fretboard on desktop |
| `js/fbcontrols.js` | Guitar settings fields (tuning, frets, tone, wood…) and custom tuning editor |
| `js/settings.js` | The Settings dialog (guitar, tab options, backup) |
| `js/drums.js` | Metronome drum timing: Web MIDI input, scrolling hit timeline, accuracy stats |
| `js/heatmap.js` | Practice calendar (Trainer and Metronome, desktop and Android apps only) |
| `js/pitch.js` | Pitch detection (McLeod pitch method) |
| `js/scales.js`, `js/chords.js`, `js/arpeggios.js`, `js/circle.js`, `js/trainer.js`, `js/metronome.js`, `js/tuner.js` | The tabs |
| `js/app.js` | Tabs, phone tool menu, themes and styles, phone swipe, install/service-worker setup, startup |
| `css/style.css` | All styles, one block of colour variables per theme |
| `sw.js`, `manifest.webmanifest` | Offline cache and install manifest for the installable app |

See [Requirements.md](Requirements.md) for the full feature list.

## License

[MIT](LICENSE).

<p align="center">
  <sub>Fretbored is free software by</sub><br><br>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/lunar-magma/lunar-magma-dark.svg">
    <img src="docs/lunar-magma/lunar-magma-light.svg" alt="Lunar Magma" width="200">
  </picture>
</p>
