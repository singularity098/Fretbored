# <img src="assets/icon.svg" width="32" height="32" alt=""> Fretbored

Guitar scales, chords, circle of fifths and a precise metronome — in the browser, with no dependencies. 

![Fretbored's Scales tab: C major across the whole fretboard](docs/screenshots/desktop-scales.png)

- **Scales**: any key, ~55 scales across Common / Rare / Exotic. Click frets to add or remove notes and Fretbored works out which scale you've made; right-click or long-press to change the root.
- **Chords**: 12 core chord types plus ~25 advanced ones, generated as playable voicings for your tuning in several positions up the neck, shown as a chord diagram and as tablature (e.g. x32010). Edit the shape and the chord is re-identified (including slash chords).
- **Arpeggios**: arpeggio shapes for every chord type — the five CAGED positions or sweep-picking shapes (6/5/4/3-string) — shown on the fretboard and as tablature, with up/down playback from slow up to “max shred” (20 notes a second). Tap notes on the fretboard to build your own shape and the arpeggio is identified that follows along in the tab.
- **Circle of Fifths**: pick a key and mode to see diatonic chords with Roman numerals, key signature and related keys.
- **Trainer**: fretboard note games — name the highlighted note, or find every place a note occurs — with fret/string practice areas, naturals-only, answer timing with speed-bonus points, weak-spot focus (misses and slow notes), sound, a 60-second challenge, a daily streak (50 notes a day), and saved progress (7-day history, accuracy and speed by note and string).
- **Tuner**: traditional needle and strobe modes, instrument (per-string, using your tuning) or chromatic, adjustable A4 reference, reference tones and a microphone picker (system default unless you choose one).
- **Metronome**: tap tempo, accents, odd-meter grouping, subdivisions, step and gradual tempo trainer, gap trainer, and a visual-sync adjustment for devices with audio delay. Sample-accurate Web Audio scheduling.
- Guitar settings (in Settings, ⚙ at the top — the same for every tab): 4–8 strings (guitar and bass), preset and custom tunings, 21/22/24 frets, note or interval labels (note dot colours follow the app theme), clean or overdriven guitar tone with palm mute, reverb and delay, ebony/rosewood/maple, left-handed mode, and a sideways or vertical layout on phones (the vertical board on Chords and Arpeggios shows just the current shape, with a button for the whole neck).
- App colour themes: Dark (default), Light, AMOLED Black, Dracula, Solarized, Tokyo Night and Catppuccin Latte / Frappé / Macchiato / Mocha — pick one from the palette button at the top.
- App styles for the note dots, buttons and tabs, combined with any colour theme: Ring (default: dark dots with a coloured ring), Classic (filled dots) and Target — in the same palette menu.
- **Settings** (⚙ at the top): the guitar settings, arpeggio direction and speed, the Trainer's game, frets, quiz strings and options, the metronome's click sound — and backup: export everything (settings, custom tunings, Trainer history and streak) to a file and import it on another device.
- On phones, swipe the page left or right to move between tabs — the page follows your finger.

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

Open `index.html` in a browser — that's it. It works offline from disk; everything is bundled, and every sound (including the metronome clicks) is generated in code.

To serve it locally instead: `npx http-server .` (or any static server).

## Install it as an app

On the hosted site Fretbored can be installed like an app — its own icon, full screen, works offline:

- **Android, Chrome/Brave/Edge:** tap **Install** in the top bar (or the browser menu → *Install app*).
- **Android, Firefox:** browser menu (⋮) → *Install* / *Add to Home screen*.
- **iPhone/iPad, Safari:** Share → *Add to Home Screen*.
- **Desktop Chrome/Edge:** the install icon in the address bar, or **Install** in the top bar.

Updates install themselves: each launch quietly downloads the latest version, which is used the next
time you open the app.

## Linux desktop app

Fretbored also comes as a native Linux app (built with [Tauri](https://tauri.app)) — the same app as
the website, in its own window, no browser needed. Each build on GitHub
(**Actions → Desktop app**, or a release) produces one file, `Fretbored-<version>-linux-x86_64.AppImage`:
self-contained — `chmod +x` it and run it.

The tuner can use the microphone in the desktop app too. The window remembers its size, position,
whether it was maximised and the zoom level (**Ctrl +/−/0** or **Ctrl + mouse wheel**), in
`~/.local/state/fretbored/window.json` (on Wayland only the size, since Wayland doesn't let apps
place their windows).

**Settings → Desktop app** has:

- **Full refresh rate** (on): lets animation and scrolling follow a 120/144 Hz screen. WebKitGTK only
  syncs to the screen when it can match it to a display connector by its exact size in millimetres,
  and otherwise falls back to a 60 fps timer; it also prefers ~60 fps page updates. This switch works
  around both.
- **Show frame rate** (also **Ctrl+Shift+F**): a meter in the window's corner — frames per second, a
  graph of frame times, whether WebKit is synced to the screen's vblank or on its 60 fps timer, and
  the WebKitGTK version, display backend and screen details.
- **Native Wayland** (only on a Wayland desktop): runs the app on Wayland instead of through XWayland
  (the AppImage's default). It takes effect after a restart; if a launch on Wayland fails, the next
  launch goes back to X11 by itself.

Settings and progress are saved to `~/.config/fretbored/settings.json.gz` (the same JSON as
**Settings → Backup → Export**, gzip-compressed — `zcat` shows it, and unpacked the web app can
import it; an older uncompressed `settings.json` is converted automatically). To share them between computers,
sync that folder with Syncthing, Nextcloud, Dropbox or similar (or make it a symlink into a synced
folder). When the file changes on disk, the app picks it up the next time its window comes to the
front. The newest save wins — the app doesn't merge two computers' changes, so avoid changing
settings on two machines at the same time.

Build it yourself (needs Rust and `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev`):

```
cd src-tauri
cargo build --release            # → target/release/fretbored
cargo install tauri-cli --version "^2" --locked && cargo tauri build   # + the AppImage
```

The desktop build copies `index.html`, `css/`, `js/` and `assets/` into the binary; the web
version itself is unchanged and still needs no build step.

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
- `node tests/pwa.browser.js` — installable-app test (installability, offline, updates) over a local server.
- `node tools/screenshots.js [tab ...]` — re-captures the README screenshots in `docs/screenshots/` (default settings, desktop + phone).
- `node tools/make-icons.js` — re-renders the PNG app icons from `assets/icon.svg` / `assets/icon-maskable.svg`.
- `src-tauri/` — the Linux desktop wrapper (see *Linux desktop app*).
- `CLAUDE.md` — architecture, conventions and hard-won browser notes for AI-assisted development.

| File | Purpose |
| --- | --- |
| `js/theory.js` | Note spelling, scale & chord library, matching, voicing generator |
| `js/tunings.js` | Preset tunings |
| `js/store.js` | Settings persistence, events, helpers |
| `js/audio.js` | Web Audio context, plucked-string synth, sample playback |
| `js/fretboard.js` | Shared SVG fretboard |
| `js/fbcontrols.js` | Guitar settings fields (tuning, frets, tone, wood…) and custom tuning editor |
| `js/settings.js` | The Settings dialog (guitar, tab options, backup) |
| `js/pitch.js` | Pitch detection (McLeod pitch method) |
| `js/scales.js`, `js/chords.js`, `js/arpeggios.js`, `js/circle.js`, `js/trainer.js`, `js/metronome.js`, `js/tuner.js` | The tabs |
| `js/app.js` | Tabs, theme, startup |

See [Requirements.md](Requirements.md) for the full feature list.
