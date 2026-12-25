// Fretbored desktop app: the unchanged web app in an Electron window (Chromium), packaged as a
// Linux AppImage. It replaced the Tauri wrapper (2026-12-02): WebKitGTK would not animate or
// scroll smoothly on the owner's 120 Hz screen, and Chromium paces frames to the display itself.
//
// This file opens the window (restoring its size, position, maximised state and zoom), puts the
// title bar (titlebar.html, its own view) above the page so the page's scrollbar ends below it,
// keeps the settings in ~/.config/fretbored/settings.json.gz, sends outside links to the
// system browser and lets the tuner use the microphone. preload.js adds the page-side parts.
'use strict';

const { app, BaseWindow, WebContentsView, dialog, ipcMain, net, shell, screen, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const updateCheck = require('./update.js');

// The system-Electron package (make-single.js) runs on whatever Electron the computer has;
// contextBridge.executeInMainWorld (preload.js) needs 35.
const MIN_ELECTRON = 35;
if (parseInt(process.versions.electron, 10) < MIN_ELECTRON) {
  dialog.showErrorBox(
    'Fretbored',
    `Fretbored needs Electron ${MIN_ELECTRON} or newer; this is Electron ${process.versions.electron}. ` +
      'Update Electron, or point FRETBORED_ELECTRON at a newer one.',
  );
  app.exit(1);
  return;
}

const TITLEBAR_H = 32;
const DEFAULT_SIZE = { width: 1280, height: 860 };
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

/* ------------------------------------------------------------------------------ Paths */

const home = os.homedir();
const xdg = (v, fallback) => (process.env[v] && path.isAbsolute(process.env[v]) ? process.env[v] : path.join(home, fallback));
// The settings file lives in its own folder so it can be synced between computers; Chromium's
// profile and the window state stay out of it.
const CONFIG_DIR = path.join(xdg('XDG_CONFIG_HOME', '.config'), 'fretbored');
const SETTINGS = path.join(CONFIG_DIR, 'settings.json.gz');
const LEGACY_SETTINGS = path.join(CONFIG_DIR, 'settings.json'); // uncompressed, older versions
const STATE_DIR = path.join(xdg('XDG_STATE_HOME', '.local/state'), 'fretbored');
const WINDOW_STATE = path.join(STATE_DIR, 'window.json');
const WAYLAND_MARKER = path.join(STATE_DIR, 'wayland-starting');
const tilde = (p) => (p.startsWith(home + '/') ? '~' + p.slice(home.length) : p);

// Chromium would put its profile in ~/.config/Fretbored — next to (and on a case-insensitive
// sync target, inside) the synced settings folder. Keep it with the window state.
app.setPath('userData', path.join(STATE_DIR, 'chromium'));

function writeAtomic(file, data) {
  let target = file;
  try {
    target = fs.realpathSync(file); // a symlinked settings file stays a symlink
  } catch (e) {
    /* doesn't exist yet */
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
}

const mtimeOf = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch (e) {
    return null;
  }
};

function readSettings() {
  try {
    return zlib.gunzipSync(fs.readFileSync(SETTINGS)).toString('utf8');
  } catch (e) {
    /* none yet, or not gzip */
  }
  try {
    return fs.readFileSync(LEGACY_SETTINGS, 'utf8');
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------------------ Window state */

function loadLocal() {
  let v = {};
  try {
    v = JSON.parse(fs.readFileSync(WINDOW_STATE, 'utf8')) || {};
  } catch (e) {
    /* first launch */
  }
  const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
  const w = num(v.width);
  const h = num(v.height);
  return {
    geometry: w >= 200 && h >= 200 ? { x: num(v.x), y: num(v.y), width: w, height: h, maximized: v.maximized === true } : null,
    zoom: num(v.zoom) >= 0.3 && v.zoom <= 3 ? v.zoom : 1,
    wayland: v.wayland !== false, // native Wayland by default; off = through XWayland
    fps: v.fps === true,
    colors: v.colors && typeof v.colors === 'object' ? v.colors : null,
    update: v.update && typeof v.update === 'object' ? v.update : {},
  };
}
const local = loadLocal();

function saveLocal() {
  const g = local.geometry;
  const out = { zoom: local.zoom, wayland: local.wayland, fps: local.fps, update: local.update };
  if (g) {
    Object.assign(out, { width: g.width, height: g.height, maximized: g.maximized });
    if (g.x != null && g.y != null) Object.assign(out, { x: g.x, y: g.y });
  }
  if (local.colors) out.colors = local.colors;
  try {
    writeAtomic(WINDOW_STATE, JSON.stringify(out, null, 1));
  } catch (e) {
    console.error('Window state:', e.message);
  }
}

/* ------------------------------------------------------------------------------ Display server */

// Chromium runs natively on Wayland in a Wayland session by itself. The "Native Wayland"
// setting (on by default) can send it through XWayland instead — only a command-line flag
// chooses that (app.commandLine.appendSwitch is too late for it), so the app restarts itself
// with the flag. A flag given by hand wins. A crash guard: a marker written before a Wayland
// start and removed once the page has loaded; still there at the next launch = that start
// failed, so this one uses X11.
const waylandAvailable = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY;
let waylandFailed = false;
if (waylandAvailable && local.wayland && fs.existsSync(WAYLAND_MARKER)) {
  waylandFailed = true;
  local.wayland = false;
  try {
    fs.unlinkSync(WAYLAND_MARKER);
  } catch (e) {
    /* ignore */
  }
  saveLocal();
}
const platformArg = process.argv.find((a) => a.startsWith('--ozone-platform='));
const platform = platformArg
  ? platformArg.split('=')[1]
  : waylandAvailable && process.env.XDG_SESSION_TYPE === 'wayland' ? 'wayland' : 'x11';
const wanted = waylandAvailable && local.wayland ? 'wayland' : 'x11';
const relaunching = process.platform === 'linux' && !platformArg && platform !== wanted;
if (relaunching) {
  // From an AppImage, start the AppImage again: its mount goes away when this process exits.
  const args = [...process.argv.slice(1), `--ozone-platform=${wanted}`];
  app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE, args } : { args });
  app.exit(0);
}
const onWayland = platform === 'wayland';
if (process.platform === 'linux') {
  if (onWayland && !relaunching) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(WAYLAND_MARKER, '');
    } catch (e) {
      /* ignore */
    }
  }
}
// Sound that starts later (scheduled metronome beats, the trainer's notes) must not wait for a
// click on the page.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

/* ------------------------------------------------------------------------------ Window */

let win = null;
let titleView = null;
let pageView = null;
let settingsMtime = mtimeOf(SETTINGS);
let closing = false; // the page has saved; let the window close
let geometryTimer = 0;

function webRoot() {
  // Packaged: the web files are copied into the app (copy-web.js). Running from the repo
  // (npm start): the repo's own files, so edits show up without copying.
  const packaged = path.join(__dirname, 'web', 'index.html');
  return app.isPackaged || !fs.existsSync(path.join(__dirname, '..', 'index.html')) ? packaged : path.join(__dirname, '..', 'index.html');
}

function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  titleView.setBounds({ x: 0, y: 0, width, height: TITLEBAR_H });
  pageView.setBounds({ x: 0, y: TITLEBAR_H, width, height: Math.max(0, height - TITLEBAR_H) });
}

// layout() now and again over the next second, for window managers that settle the size late
// or never send 'resize' for it.
function relayoutSoon() {
  layout();
  for (const ms of [50, 200, 600, 1200]) setTimeout(layout, ms);
}

// The normal (not maximised) size and place, recorded a moment after moves and resizes settle.
function rememberGeometry() {
  if (!win || win.isDestroyed() || win.isMinimized()) return;
  const b = win.getNormalBounds();
  if (b.width < 200 || b.height < 200) return;
  const keepPos = !onWayland; // Wayland never tells an app where its window is
  local.geometry = { x: keepPos ? b.x : null, y: keepPos ? b.y : null, width: b.width, height: b.height, maximized: win.isMaximized() };
}
function geometryChanged() {
  clearTimeout(geometryTimer);
  geometryTimer = setTimeout(rememberGeometry, 400);
  if (titleView) titleView.webContents.send('fb:maximized', win.isMaximized());
}

const onAScreen = (g) =>
  g.x != null &&
  screen.getAllDisplays().some(({ workArea: a }) => g.x + g.width - 60 > a.x && g.x + 60 < a.x + a.width && g.y >= a.y - 10 && g.y + 20 < a.y + a.height);

function isExternal(url) {
  return /^(https?|mailto):/i.test(url);
}

function createWindow() {
  const g = local.geometry;
  const bg = (local.colors && local.colors.bg) || '#0e1014';
  const size = g ? { width: g.width, height: g.height } : DEFAULT_SIZE;
  // A saved size that covers the whole screen (from a maximised window) is no use as the
  // normal size.
  const work = screen.getPrimaryDisplay().workAreaSize;
  if (g && g.maximized && size.width >= work.width * 0.9 && size.height >= work.height * 0.8) {
    size.width = Math.min(DEFAULT_SIZE.width, Math.round(work.width * 0.85));
    size.height = Math.min(DEFAULT_SIZE.height, Math.round(work.height * 0.85));
  }
  const pos = g && onAScreen({ ...g, ...size }) ? { x: g.x, y: g.y } : {};

  win = new BaseWindow({
    title: 'Fretbored',
    ...size,
    ...pos,
    minWidth: 360,
    minHeight: 480,
    frame: false,
    show: false,
    backgroundColor: bg,
    icon: path.join(path.dirname(webRoot()), 'assets', 'icons', 'icon-512.png'),
  });

  titleView = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'titlebar-preload.js'), sandbox: true, contextIsolation: true },
  });
  pageView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false, // the metronome keeps time while the window is behind others
      spellcheck: false,
    },
  });
  titleView.setBackgroundColor(bg);
  pageView.setBackgroundColor(bg);
  win.contentView.addChildView(pageView);
  win.contentView.addChildView(titleView);
  layout();

  const wc = pageView.webContents;
  // Outside links (GitHub) open in the system browser; the app never leaves its own files.
  wc.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) {
      e.preventDefault();
      if (isExternal(url)) shell.openExternal(url);
    }
  });
  titleView.webContents.on('will-navigate', (e) => e.preventDefault());
  wc.on('did-finish-load', () => wc.setZoomFactor(local.zoom));
  wc.on('before-input-event', (e, input) => {
    // Developer tools, for checking what the page does on this machine.
    if (input.type === 'keyDown' && input.control && input.shift && input.code === 'KeyI') {
      wc.toggleDevTools();
      e.preventDefault();
    }
  });
  wc.on('render-process-gone', (e, d) => console.error('Page process gone:', d.reason));

  titleView.webContents.loadFile(path.join(__dirname, 'titlebar.html'));
  wc.loadFile(webRoot());

  if (g && g.maximized) win.maximize();
  wc.once('did-finish-load', () => {
    win.show();
    relayoutSoon();
  });
  setTimeout(() => win && !win.isDestroyed() && !win.isVisible() && win.show(), 3000);

  win.on('resize', () => {
    layout();
    geometryChanged();
  });
  win.on('move', geometryChanged);
  // Lay the views out again on every state change, and once more a moment later: on some
  // Wayland compositors (KDE) a window maximised before it was shown gets no 'resize' event, and
  // the views stayed at the old normal size in a corner of the maximised window.
  for (const ev of ['maximize', 'unmaximize', 'restore', 'show', 'enter-full-screen', 'leave-full-screen']) {
    win.on(ev, () => {
      relayoutSoon();
      geometryChanged();
    });
  }
  win.on('focus', checkSettingsFile);

  // Closing (title-bar button, Alt+F4, the window manager): let the page flush a pending save
  // first (store.js saves on pagehide), then close; close anyway if it doesn't answer.
  win.on('close', (e) => {
    clearTimeout(geometryTimer);
    rememberGeometry();
    saveLocal();
    if (closing || wc.isDestroyed() || wc.isCrashed()) return;
    e.preventDefault();
    wc.send('fb:close');
    setTimeout(finishClose, 1500);
  });
  win.on('closed', () => {
    win = titleView = pageView = null;
  });
}

function finishClose() {
  if (closing || !win || win.isDestroyed()) return;
  closing = true;
  win.close();
}

// When the window comes back to the front, hand the page the settings if the file changed on
// disk (a sync tool brought another computer's).
function checkSettingsFile() {
  const m = mtimeOf(SETTINGS);
  if (m == null || m === settingsMtime || !pageView) return;
  settingsMtime = m;
  const text = readSettings();
  if (text) pageView.webContents.send('fb:settings-changed', text);
}

/* ------------------------------------------------------------------------------ IPC */

const fromPage = (e) => pageView && e.sender === pageView.webContents;
const fromTitle = (e) => titleView && e.sender === titleView.webContents;

ipcMain.on('fb:init', (e) => {
  e.returnValue = fromPage(e)
    ? {
        settingsFile: readSettings(),
        settingsPath: tilde(SETTINGS),
        zoom: local.zoom,
        wayland: local.wayland,
        waylandAvailable,
        waylandFailed,
        fps: local.fps,
      }
    : { colors: local.colors, maximized: !!(win && win.isMaximized()) };
});

// Every save of the app's settings (preload.js), gzipped, in the Backup-export format.
ipcMain.handle('fb:settings-write', (e, text) => {
  if (!fromPage(e) || typeof text !== 'string') return;
  writeAtomic(SETTINGS, zlib.gzipSync(Buffer.from(text, 'utf8')));
  settingsMtime = mtimeOf(SETTINGS);
  // The uncompressed file of earlier versions now only holds outdated settings.
  try {
    fs.unlinkSync(LEGACY_SETTINGS);
  } catch (err) {
    /* not there */
  }
});

ipcMain.on('fb:page-ready', (e) => {
  if (!fromPage(e)) return;
  try {
    fs.unlinkSync(WAYLAND_MARKER); // the Wayland start worked
  } catch (err) {
    /* not there */
  }
});

// The theme's colours (preload.js) for the title bar, kept for the next launch's first paint.
const COLOR_KEYS = ['bg', 'text', 'muted', 'hover', 'border'];
ipcMain.on('fb:colors', (e, colors) => {
  if (!fromPage(e) || !colors || typeof colors !== 'object') return;
  const clean = {};
  for (const k of COLOR_KEYS) {
    const v = String(colors[k] || '');
    if (/^[#\w\s(),.%-]{1,64}$/.test(v)) clean[k] = v.trim();
  }
  if (!clean.bg) return;
  local.colors = clean;
  if (titleView) {
    titleView.webContents.send('fb:colors', clean);
    titleView.setBackgroundColor(clean.bg);
  }
  if (pageView) pageView.setBackgroundColor(clean.bg);
  if (win) win.setBackgroundColor(clean.bg);
});

ipcMain.on('fb:zoom', (e, level) => {
  if (!fromPage(e) || !ZOOMS.includes(level)) return;
  local.zoom = level;
  pageView.webContents.setZoomFactor(level);
  saveLocal();
});

ipcMain.on('fb:option', (e, key, on) => {
  if (!fromPage(e) || !['wayland', 'fps'].includes(key)) return;
  local[key] = !!on;
  saveLocal();
});

// The update check (update.js): the web app itself makes no network requests.
let updates = null;
function startUpdates() {
  let text = '';
  try {
    text = fs.readFileSync(path.join(path.dirname(webRoot()), 'js', 'version.js'), 'utf8');
  } catch (e) {
    /* a local build */
  }
  updates = updateCheck.create({
    state: local.update,
    own: updateCheck.parseBuild(text),
    version: app.getVersion(),
    fetch: (url, options) => net.fetch(url, options),
    save: saveLocal,
    changed: () => pageView && pageView.webContents.send('fb:update', updates.shown()),
  });
  updates.check();
  setInterval(() => updates.check(), 60 * 60 * 1000);
}
ipcMain.handle('fb:update', (e) => (fromPage(e) && updates ? updates.shown() : null));
ipcMain.on('fb:update-set', (e, key, on) => fromPage(e) && updates && updates.set(key, on));
ipcMain.on('fb:update-check', (e) => fromPage(e) && updates && updates.checkNow());
ipcMain.on('fb:update-dismiss', (e) => fromPage(e) && updates && updates.dismiss());
ipcMain.on('fb:update-open', (e) => fromPage(e) && updates && shell.openExternal(updates.page()));

ipcMain.on('fb:closed-ok', (e) => fromPage(e) && finishClose());

ipcMain.on('fb:window', (e, action) => {
  if (!fromTitle(e) || !win) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === 'close') win.close();
});

// For the frame-rate overlay: what Chromium runs on and the screen's refresh rate.
ipcMain.handle('fb:render-info', async (e) => {
  if (!fromPage(e) || !win) return null;
  const d = screen.getDisplayMatching(win.getBounds());
  let gpu = null;
  try {
    const info = await app.getGPUInfo('basic');
    const dev = (info.gpuDevice || []).find((x) => x.active) || (info.gpuDevice || [])[0];
    if (dev) gpu = { vendorId: dev.vendorId, deviceId: dev.deviceId, driver: dev.driverVendor || '' };
  } catch (err) {
    /* not available */
  }
  return {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform === 'linux' ? (onWayland ? 'Wayland' : 'X11') : process.platform,
    display: { hz: d.displayFrequency, scale: d.scaleFactor, size: d.size, label: d.label || '' },
    features: app.getGPUFeatureStatus(),
    gpu,
  };
});

/* ------------------------------------------------------------------------------ Start */

app.whenReady().then(() => {
  if (relaunching) return;
  // Only the microphone (the tuner), the list of microphones (its picker) and MIDI input without
  // sysex (the metronome's drum timing) are allowed. Electron asks for MIDI as 'midiSysex' even when
  // the page calls requestMIDIAccess({ sysex: false }) (tested on 45), so both names must pass; the
  // page itself never asks for sysex.
  const ses = session.defaultSession;
  const midi = (p) => p === 'midi' || p === 'midiSysex';
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb((permission === 'media' && !(details.mediaTypes || []).includes('video')) || midi(permission));
  });
  ses.setPermissionCheckHandler((wc, permission) => permission === 'media' || midi(permission));
  createWindow();
  startUpdates();
});

app.on('window-all-closed', () => app.quit());
