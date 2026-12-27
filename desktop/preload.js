// Desktop-only additions to the page (the web app itself is unchanged): keeping the settings in
// a file (~/.config/fretbored/settings.json.gz) as well as localStorage, the theme colours for
// the title bar, zoom keys, themed scrollbars, a "Desktop app" settings section and a
// frame-rate overlay. The bridge below is the only way the page talks to main.js; pageMain runs
// in the page's own world, before the app's scripts.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const D = ipcRenderer.sendSync('fb:init');

contextBridge.exposeInMainWorld('fbDesktop', {
  settingsWrite: (text) => ipcRenderer.invoke('fb:settings-write', String(text)),
  colors: (c) => ipcRenderer.send('fb:colors', c),
  zoom: (level) => ipcRenderer.send('fb:zoom', level),
  option: (key, on) => ipcRenderer.send('fb:option', key, !!on),
  pageReady: () => ipcRenderer.send('fb:page-ready'),
  closedOk: () => ipcRenderer.send('fb:closed-ok'),
  renderInfo: () => ipcRenderer.invoke('fb:render-info'),
  onSettingsChanged: (cb) => ipcRenderer.on('fb:settings-changed', (e, text) => cb(text)),
  onClose: (cb) => ipcRenderer.on('fb:close', () => cb()),
  update: () => ipcRenderer.invoke('fb:update'),
  updateSet: (key, on) => ipcRenderer.send('fb:update-set', key, !!on),
  updateCheck: () => ipcRenderer.send('fb:update-check'),
  updateDismiss: () => ipcRenderer.send('fb:update-dismiss'),
  updateOpen: () => ipcRenderer.send('fb:update-open'),
  onUpdate: (cb) => ipcRenderer.on('fb:update', (e, shown) => cb(shown)),
});

function pageMain(D) {
  const api = window.fbDesktop;

  /* ---------------------------------------------------------------- Settings file */

  const KEY = 'fretbored:v1'; // store.js keeps every setting in this one localStorage key
  const rawSet = Storage.prototype.setItem;
  let frozen = false; // set while reloading for settings that changed on disk
  let lastSaved = null; // settings JSON last written to (or read from) the file
  let pending = Promise.resolve();

  const parseFile = (text) => {
    try {
      const obj = JSON.parse(text);
      const s = obj && obj.app === 'fretbored' ? obj.settings : obj;
      return s && typeof s === 'object' && !Array.isArray(s) ? JSON.stringify(s) : null;
    } catch (e) {
      return null;
    }
  };

  function writeFile(value) {
    if (value === lastSaved) return pending;
    let settings;
    try {
      settings = JSON.parse(value);
    } catch (e) {
      return pending;
    }
    lastSaved = value;
    // Same layout as the Backup export, so the file can also be imported into the web app.
    const text = JSON.stringify({ app: 'fretbored', format: 1, exported: new Date().toISOString(), settings }, null, 1);
    pending = pending.then(() => api.settingsWrite(text)).catch((e) => console.error('Settings file:', e));
    return pending;
  }

  Storage.prototype.setItem = function (k, v) {
    if (this === window.localStorage && k === KEY) {
      if (frozen) return;
      rawSet.call(this, k, v);
      writeFile(String(v));
      return;
    }
    rawSet.call(this, k, v);
  };

  // The file wins over localStorage at launch. Only once per run: a reload (after the file
  // changed on disk) must not bring back the copy read when the window opened.
  try {
    if (!sessionStorage.getItem('fb-file-loaded')) {
      sessionStorage.setItem('fb-file-loaded', '1');
      const fromFile = D.settingsFile ? parseFile(D.settingsFile) : null;
      if (fromFile) {
        rawSet.call(localStorage, KEY, fromFile);
        lastSaved = fromFile;
      }
    }
  } catch (e) {
    /* storage unavailable: the app runs on defaults */
  }
  // No file yet: copy what localStorage already had into it.
  window.addEventListener('load', () => {
    const cur = localStorage.getItem(KEY);
    if (cur && !D.settingsFile) writeFile(cur);
  });

  // main.js sends this when the window gets focus and the file changed on disk: load the
  // settings and restart the page with them.
  api.onSettingsChanged((text) => {
    const s = parseFile(text);
    if (!s || s === localStorage.getItem(KEY)) {
      lastSaved = s || lastSaved;
      return;
    }
    rawSet.call(localStorage, KEY, s);
    lastSaved = s;
    frozen = true; // the page's save-on-unload must not overwrite them
    location.reload();
  });

  // The window is closing: let the app flush a pending save (store.js saves on pagehide), wait
  // for the file write, then tell main.js to go ahead.
  api.onClose(async () => {
    window.dispatchEvent(new Event('pagehide'));
    await Promise.race([pending, new Promise((r) => setTimeout(r, 800))]);
    api.closedOk();
  });

  // Chromium gives the first link, the header logo, the keyboard focus when the window opens,
  // which draws a highlight box around it. Undo that; focus moved by a key or a click stays.
  let used = false;
  for (const ev of ['keydown', 'pointerdown']) window.addEventListener(ev, () => (used = true), true);
  window.addEventListener('focusin', (e) => {
    if (!used && e.target.matches('.brand')) e.target.blur();
  }, true);

  /* ---------------------------------------------------------------- Zoom */

  // Ctrl + / Ctrl − / Ctrl 0 and Ctrl+wheel, in the steps browsers use. main.js applies the
  // level and keeps it for the next launch.
  const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  let zoom = typeof D.zoom === 'number' ? D.zoom : 1;
  function setZoom(dir) {
    let next = 1;
    if (dir > 0) next = ZOOMS.find((z) => z > zoom + 0.001) || ZOOMS[ZOOMS.length - 1];
    else if (dir < 0) next = [...ZOOMS].reverse().find((z) => z < zoom - 0.001) || ZOOMS[0];
    if (next === zoom && dir) return;
    zoom = next;
    api.zoom(zoom);
    if (window.FS && FS.toast) FS.toast(`Zoom ${Math.round(zoom * 100)}%`);
  }
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key;
    const dir = k === '+' || k === '=' ? 1 : k === '-' || k === '_' ? -1 : k === '0' ? 0 : null;
    if (dir === null) return;
    e.preventDefault();
    setZoom(dir);
  }, true);
  let pinch = 0; // touchpad pinches arrive as many small Ctrl+wheel events
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const notch = e.deltaMode !== 0 || (e.wheelDeltaY && e.wheelDeltaY % 120 === 0);
    pinch += notch ? Math.sign(e.deltaY) * 100 : e.deltaY;
    if (Math.abs(pinch) >= 50) {
      setZoom(pinch < 0 ? 1 : -1);
      pinch = 0;
    }
  }, { passive: false, capture: true });

  /* ---------------------------------------------------------------- Styles + title bar colours */

  let lastColors = '';
  function sendColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name) => cs.getPropertyValue(name).trim();
    const colors = { bg: v('--bg'), text: v('--text'), muted: v('--text-2'), hover: v('--surface-2'), border: v('--border') };
    const key = JSON.stringify(colors);
    if (key === lastColors || !colors.bg) return;
    lastColors = key;
    api.colors(colors);
  }

  function build() {
    const css = document.createElement('style');
    css.textContent = `
      /* Classic scrollbars in the theme's colours. */
      ::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }
      ::-webkit-scrollbar-thumb { background: var(--surface-3, #444); border-radius: 6px;
        border: 3px solid transparent; background-clip: padding-box; min-height: 40px; }
      ::-webkit-scrollbar-thumb:hover { background: var(--text-3, #777); background-clip: padding-box; }
      ::-webkit-scrollbar-corner { background: transparent; }
      .tabs::-webkit-scrollbar { display: none; }
      #fb-fps { position: fixed; right: 8px; bottom: 8px; z-index: 2147483647; pointer-events: none;
        background: rgba(10,12,16,.88); color: #e6e6e6; border: 1px solid rgba(255,255,255,.15); border-radius: 8px;
        padding: 8px 10px; font: 11px/1.45 ui-monospace, 'DejaVu Sans Mono', monospace; max-width: 420px; }
      #fb-fps .fps-big { font-size: 20px; font-weight: 700; color: #7ee787; }
      #fb-fps.fps-low .fps-big { color: #ffb86b; }
      #fb-fps canvas { display: block; width: 240px; height: 48px; margin: 4px 0; background: rgba(255,255,255,.04); }
      #fb-fps .fps-text { white-space: pre-wrap; word-break: break-word; }
      .fb-check { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px; margin: 6px 0; }
      .fb-check [hidden] { display: none; }
      #fb-update { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 2147483646;
        display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 16px; border-radius: 12px;
        background: var(--surface-2, #222); color: var(--text, #eee); border: 1px solid var(--border, #444);
        box-shadow: 0 6px 24px rgba(0,0,0,.5); white-space: nowrap; max-width: calc(100vw - 24px); }
      #fb-update[hidden] { display: none; }`;
    document.head.appendChild(css);
    sendColors();
    // The theme is the data-theme attribute on <html> (app.js).
    new MutationObserver(sendColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (fpsOn) startFps();
    api.onUpdate(showUpdate);
    api.update().then(showUpdate).catch(() => {});
  }

  /* ---------------------------------------------------------------- Update notice and switches */

  let updateState = null;
  let updateControls = null; // [check, releases, dev, status, Get it] once the About dialog has them
  function button(label, act) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = label;
    b.addEventListener('click', act);
    return b;
  }
  function paintUpdate() {
    const [check, releases, dev, status, get] = updateControls;
    check.textContent = updateState.check ? 'Update check: on' : 'Update check: off';
    releases.classList.toggle('primary', !updateState.dev);
    releases.setAttribute('aria-pressed', String(!updateState.dev));
    dev.classList.toggle('primary', updateState.dev);
    dev.setAttribute('aria-pressed', String(updateState.dev));
    status.textContent = updateState.status;
    get.hidden = !updateState.newer;
  }
  // The update check, in the About dialog: on or off, which builds, and Check Now with its answer.
  function addUpdateControls() {
    const body = document.querySelector('#about-dialog .about-body');
    if (!body || updateControls) return;
    const check = button('', () => api.updateSet('check', !updateState.check));
    const releases = button('Releases', () => api.updateSet('dev', false));
    const dev = button('Dev builds', () => api.updateSet('dev', true));
    const status = document.createElement('p');
    status.className = 'muted small';
    status.setAttribute('role', 'status');
    const get = button('Get it', () => api.updateOpen());
    const row = (...children) => {
      const d = document.createElement('div');
      d.className = 'fb-check';
      d.append(...children);
      return d;
    };
    body.append(row(check, releases, dev), status, row(button('Check Now', () => api.updateCheck()), get));
    updateControls = [check, releases, dev, status, get];
    if (updateState) paintUpdate();
  }
  function showUpdate(state) {
    if (!state) return;
    updateState = state;
    if (updateControls) paintUpdate();
    let bar = document.getElementById('fb-update');
    if (!bar) {
      if (!state.notice) return;
      bar = document.createElement('div');
      bar.id = 'fb-update';
      bar.setAttribute('role', 'status');
      const text = document.createElement('span');
      bar.append(text, button('Open', () => api.updateOpen()), button('Dismiss', () => api.updateDismiss()));
      document.body.appendChild(bar);
    }
    bar.firstChild.textContent = state.notice;
    bar.hidden = !state.notice;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();

  /* ---------------------------------------------------------------- Desktop settings */

  window.addEventListener('load', () => {
    api.pageReady(); // a native-Wayland launch works (see the crash guard in main.js)
    if (D.waylandFailed && window.FS && FS.toast) FS.toast('Native Wayland didn’t start last time — back to X11.');

    addUpdateControls();
    const sections = document.querySelectorAll('#settings-dialog .settings-section');
    const backup = sections[sections.length - 1];
    if (!backup) return;
    // Say where the settings live, under Settings → Backup.
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent = `Desktop app: settings are saved to ${D.settingsPath} (gzip-compressed JSON; zcat shows it) — sync that folder to share them between computers.`;
    (backup.querySelector('.controls') || backup).appendChild(p);

    const sw = (label, on, change, text) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!on;
      box.addEventListener('change', () => change(box.checked));
      const l = document.createElement('label');
      l.className = 'field switch-field';
      l.innerHTML = '<span class="field-label"></span><span class="switch"><span class="slider"></span></span>';
      l.firstChild.textContent = label;
      l.querySelector('.switch').prepend(box);
      const note = document.createElement('p');
      note.className = 'muted small';
      note.textContent = text;
      return [l, note, box];
    };
    const sec = document.createElement('section');
    sec.className = 'settings-section';
    sec.id = 'desktop-settings';
    sec.innerHTML = '<h3 class="section-title">Desktop app</h3>';
    if (D.waylandAvailable) {
      const [l, n] = sw('Native Wayland', D.wayland, (on) => {
        api.option('wayland', on);
        if (window.FS && FS.toast) FS.toast('Restart Fretbored to apply.');
      }, 'Runs on Wayland directly (off: through XWayland). Takes effect after a restart; if it fails to start, the app goes back to X11 by itself.');
      sec.append(l, n);
    }
    const [l2, n2, fpsBox] = sw('Show frame rate', fpsOn, (on) => setFps(on), 'A frame-rate meter in the corner of the window. Ctrl+Shift+F also toggles it.');
    fpsSwitch = fpsBox;
    sec.append(l2, n2);
    backup.after(sec);
  });

  /* ---------------------------------------------------------------- Frame-rate overlay */

  // Measures requestAnimationFrame, which Chromium runs at the screen's refresh rate; page
  // animation (the metronome light, transitions, smooth scrolling) follows it.
  let fpsOn = !!D.fps;
  let fpsSwitch = null;
  let fpsEl = null;
  let fpsRaf = 0;
  let fpsTimers = [];
  const N = 240;
  const gaps = new Float32Array(N); // frame intervals, ring buffer
  let gi = 0;
  let gn = 0;
  let lastT = 0;
  let info = null;
  let gpu = '';

  function gpuName() {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      if (!gl) return 'no WebGL';
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    } catch (e) {
      return '?';
    }
  }

  function setFps(on) {
    fpsOn = on;
    if (fpsSwitch) fpsSwitch.checked = on;
    api.option('fps', on);
    on ? startFps() : stopFps();
  }
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'F' || e.key === 'f')) {
      e.preventDefault();
      setFps(!fpsOn);
    }
  }, true);

  function startFps() {
    if (fpsEl || !document.body) return;
    fpsEl = document.createElement('div');
    fpsEl.id = 'fb-fps';
    fpsEl.innerHTML = '<div class="fps-big"></div><canvas width="240" height="48"></canvas><div class="fps-text"></div>';
    document.body.appendChild(fpsEl);
    gi = gn = 0;
    lastT = 0;
    if (!gpu) gpu = gpuName();
    const loop = (t) => {
      if (lastT) {
        gaps[gi] = t - lastT;
        gi = (gi + 1) % N;
        gn = Math.min(N, gn + 1);
      }
      lastT = t;
      fpsRaf = requestAnimationFrame(loop);
    };
    fpsRaf = requestAnimationFrame(loop);
    const getInfo = () => api.renderInfo().then((i) => (info = i)).catch(() => {});
    getInfo();
    fpsTimers = [setInterval(draw, 500), setInterval(getInfo, 5000)];
  }

  function stopFps() {
    cancelAnimationFrame(fpsRaf);
    fpsTimers.forEach(clearInterval);
    fpsTimers = [];
    if (fpsEl) fpsEl.remove();
    fpsEl = null;
  }

  function draw() {
    if (!fpsEl || !gn) return;
    const hz = info && info.display.hz > 1 ? info.display.hz : 60;
    const ideal = 1000 / hz;
    let sum = 0;
    let worst = 0;
    let slow = 0;
    let count = 0;
    for (let k = 1; k <= gn && sum < 1000; k++) {
      const g = gaps[(gi - k + N) % N];
      sum += g;
      worst = Math.max(worst, g);
      if (g > ideal * 1.5) slow++;
      count++;
    }
    const fps = (count * 1000) / sum;
    fpsEl.querySelector('.fps-big').textContent = `${Math.round(fps)} fps`;
    fpsEl.classList.toggle('fps-low', fps < hz * 0.9);

    // Frame intervals, newest on the right; lines at the screen's interval and at 60 Hz.
    const cv = fpsEl.querySelector('canvas');
    const c = cv.getContext('2d');
    const H = cv.height;
    const scale = (ms) => H - Math.min(H, (ms / 34) * H);
    c.clearRect(0, 0, cv.width, H);
    c.strokeStyle = 'rgba(255,255,255,.25)';
    c.beginPath();
    for (const ms of [ideal, 1000 / 60]) {
      c.moveTo(0, scale(ms) + 0.5);
      c.lineTo(cv.width, scale(ms) + 0.5);
    }
    c.stroke();
    for (let k = 0; k < gn; k++) {
      const g = gaps[(gi - gn + k + N) % N];
      c.fillStyle = g > ideal * 1.5 ? '#ff6b6b' : '#7ee787';
      c.fillRect(cv.width - gn + k, scale(g), 1, H - scale(g));
    }

    const lines = [`frame ${(sum / count).toFixed(1)} ms · worst ${worst.toFixed(1)} ms · slow ${slow}/${count}`];
    if (info) {
      const d = info.display;
      lines.push(`screen ${d.label ? d.label + ' · ' : ''}${d.hz || '?'} Hz · scale ${d.scale} · ${d.size.width}×${d.size.height}`);
      lines.push(`Electron ${info.electron} · Chromium ${info.chrome} · ${info.platform}`);
      const f = info.features || {};
      lines.push(`GPU compositing ${f.gpu_compositing || '?'} · rasterization ${f.rasterization || '?'}`);
    }
    lines.push(`${gpu ? `GPU ${gpu} · ` : ''}dpr ${devicePixelRatio}`);
    fpsEl.querySelector('.fps-text').textContent = lines.join('\n');
  }
}

contextBridge.executeInMainWorld({ func: pageMain, args: [D] });
