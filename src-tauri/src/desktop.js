// Desktop-only additions, injected by main.rs before the page loads (the web app itself is
// unchanged): the theme colours for the native title bar, faster smooth wheel scrolling, zoom
// keys, styling WebKitGTK needs, desktop-only settings, a frame-rate overlay, and keeping the settings in a file
// (~/.config/fretbored/settings.json.gz) instead of only in the web view's localStorage.
// main.rs sets window.__FB_DESKTOP = { settingsFile, settingsPath, zoom, wayland,
// waylandAvailable, waylandFailed, fullRate, fps } just before this script.
(function () {
  'use strict';
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const D = window.__FB_DESKTOP || {};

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
    pending = pending.then(() => invoke('settings_write', { data: text })).catch((e) => console.error('Settings file:', e));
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
  // changed on disk) must not bring back the copy embedded when the window opened.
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
  // First run with this feature: copy what localStorage already had into the file.
  window.addEventListener('load', () => {
    const cur = localStorage.getItem(KEY);
    if (cur && !D.settingsFile) writeFile(cur);
  });

  // main.rs calls this when the window gets focus and the file changed on disk (e.g. a sync
  // tool brought another device's settings): load them and restart the page with them.
  window.__fbSettingsChanged = (text) => {
    const s = parseFile(text);
    if (!s || s === localStorage.getItem(KEY)) {
      lastSaved = s || lastSaved;
      return;
    }
    rawSet.call(localStorage, KEY, s);
    lastSaved = s;
    frozen = true; // the page's save-on-unload must not overwrite them
    location.reload();
  };

  // The title bar's close button (main.rs): let the app flush a pending save first (store.js
  // saves on pagehide), then close.
  window.__fbClose = async function () {
    window.dispatchEvent(new Event('pagehide'));
    await Promise.race([pending, new Promise((r) => setTimeout(r, 800))]);
    invoke('window_control', { action: 'close' });
  };

  /* ---------------------------------------------------------------- Wheel scrolling */

  // WebKitGTK moves 71 px per wheel notch. Scroll twice as far and glide there, accumulating
  // notches like browsers do. Touchpads, Ctrl+wheel and sideways scrolling keep the native
  // behaviour.
  const SPEED = 2;
  const GLIDE_MS = 60; // time constant of the easing
  const anims = new Map(); // scroller → { target, raf, last }

  const canScroll = (el, dy) => {
    const max = el.scrollHeight - el.clientHeight;
    return max > 1 && (dy > 0 ? el.scrollTop < max - 0.5 : el.scrollTop > 0.5);
  };
  function scrollerFor(node, dy) {
    for (let el = node instanceof Element ? node : node && node.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && canScroll(el, dy)) return el;
      if (el.tagName === 'DIALOG' && el.open) return null; // a modal dialog never scrolls the page
    }
    if (document.querySelector('dialog[open]')) return null;
    const root = document.scrollingElement || document.documentElement;
    return canScroll(root, dy) ? root : null;
  }

  function step(el) {
    const a = anims.get(el);
    const now = performance.now();
    const dt = Math.min(50, now - a.last);
    a.last = now;
    const cur = el.scrollTop;
    const left = a.target - cur;
    if (Math.abs(left) < 1.5) {
      el.scrollTop = a.target;
      anims.delete(el);
      return;
    }
    el.scrollTop = cur + left * (1 - Math.exp(-dt / GLIDE_MS));
    if (Math.abs(el.scrollTop - cur) < 0.01) {
      anims.delete(el); // hit an end
      return;
    }
    a.raf = requestAnimationFrame(() => step(el));
  }

  window.addEventListener('wheel', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    // A wheel notch arrives as wheelDelta ±120 (WebKitGTK: deltaY ±71); touchpads and
    // high-resolution wheels send other amounts and are already smooth.
    const notch = e.deltaMode === 1 || (e.wheelDeltaY && e.wheelDeltaY % 120 === 0);
    if (!notch) return;
    const dy = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1);
    const el = scrollerFor(e.target, dy);
    if (!el) return;
    e.preventDefault();
    const max = el.scrollHeight - el.clientHeight;
    let a = anims.get(el);
    if (!a || Math.sign(a.target - el.scrollTop) !== Math.sign(dy)) {
      if (a) cancelAnimationFrame(a.raf);
      a = { target: el.scrollTop, raf: 0, last: performance.now() };
      anims.set(el, a);
      a.raf = requestAnimationFrame(() => step(el));
    }
    a.target = Math.max(0, Math.min(max, a.target + dy * SPEED));
  }, { passive: false });
  // Any other scrolling (keys, scrollbar, the app's own scrollTo) cancels a glide in progress.
  const stopAll = () => anims.forEach((a, el) => (cancelAnimationFrame(a.raf), anims.delete(el)));
  window.addEventListener('keydown', stopAll, true);
  window.addEventListener('mousedown', stopAll, true);

  /* ---------------------------------------------------------------- Zoom */

  // Ctrl + / Ctrl − / Ctrl 0 and Ctrl+wheel, in the steps browsers use. main.rs applies the
  // level to the web view and keeps it for the next launch.
  const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  let zoom = typeof D.zoom === 'number' ? D.zoom : 1;
  function setZoom(dir) {
    let next = 1;
    if (dir > 0) next = ZOOMS.find((z) => z > zoom + 0.001) || ZOOMS[ZOOMS.length - 1];
    else if (dir < 0) next = [...ZOOMS].reverse().find((z) => z < zoom - 0.001) || ZOOMS[0];
    if (next === zoom && dir) return;
    zoom = next;
    invoke('set_zoom', { level: zoom });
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

  function build() {
    const css = document.createElement('style');
    css.textContent = `
      /* WebKitGTK re-blurs the page under the sticky header on every scrolled frame, which makes
         scrolling stutter; the desktop app uses the solid header the phone layout already has. */
      .topbar { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: var(--bg) !important; }
      dialog::backdrop { backdrop-filter: none !important; }
      /* Classic (non-overlay) scrollbars in the theme's colours. */
      ::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }
      ::-webkit-scrollbar-thumb { background: var(--surface-3, #444); border-radius: 6px;
        border: 3px solid transparent; background-clip: padding-box; min-height: 40px; }
      ::-webkit-scrollbar-thumb:hover { background: var(--text-3, #777); background-clip: padding-box; }
      ::-webkit-scrollbar-corner { background: transparent; }
      .tabs::-webkit-scrollbar { display: none; }`;
    document.head.appendChild(css);
    sendColors();
    // The theme is the data-theme attribute on <html> (app.js).
    new MutationObserver(sendColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();

  let lastColors = '';
  function sendColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name) => cs.getPropertyValue(name).trim();
    const colors = { bg: v('--bg'), text: v('--text'), muted: v('--text-2'), hover: v('--surface-2'), border: v('--border') };
    const key = JSON.stringify(colors);
    if (key === lastColors || !colors.bg) return;
    lastColors = key;
    invoke('titlebar_colors', { colors });
  }

  /* ---------------------------------------------------------------- Desktop settings */

  window.addEventListener('load', () => {
    invoke('page_ready'); // a native-Wayland launch works (see choose_backend in main.rs)
    if (D.waylandFailed && window.FS && FS.toast) FS.toast('Native Wayland didn’t start last time — back to X11.');
  });

  // Say where the settings live, under Settings → Backup.
  window.addEventListener('load', () => {
    const sections = document.querySelectorAll('#settings-dialog .settings-section');
    const backup = sections[sections.length - 1];
    if (!backup || !D.settingsPath) return;
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent = `Desktop app: settings are saved to ${D.settingsPath} (gzip-compressed JSON; zcat shows it) — sync that folder to share them between computers.`;
    (backup.querySelector('.controls') || backup).appendChild(p);

    // Desktop app section: Native Wayland (only on a Wayland desktop), full refresh rate and
    // the frame-rate overlay.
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
    sec.innerHTML = '<h3 class="section-title">Desktop app</h3>';
    if (D.waylandAvailable) {
      const [l, n] = sw('Native Wayland', D.wayland, (on) => {
        invoke('set_option', { key: 'wayland', on });
        if (window.FS && FS.toast) FS.toast('Restart Fretbored to apply.');
      }, 'Runs on Wayland instead of XWayland. Takes effect after a restart; if it fails to start, the app goes back to X11 by itself.');
      sec.append(l, n);
    }
    const [l2, n2] = sw('Full refresh rate', D.fullRate !== false, (on) => {
      invoke('set_option', { key: 'fullRate', on });
      if (window.FS && FS.toast) FS.toast('Restart Fretbored to apply fully.');
    }, 'Lets animation and scrolling follow a 120 or 144 Hz screen (WebKit otherwise often stays at 60 fps). Turn off to compare.');
    const [l3, n3, fpsBox] = sw('Show frame rate', fpsOn, (on) => setFps(on), 'A frame-rate meter in the corner of the window, with what WebKit is syncing to. Ctrl+Shift+F also toggles it.');
    fpsSwitch = fpsBox;
    sec.append(l2, n2, l3, n3);
    backup.after(sec);
  });

  /* ---------------------------------------------------------------- Frame-rate overlay */

  // Measures requestAnimationFrame: WebKit runs page animation (the metronome light, CSS
  // transitions, the wheel glide above) at that rate. "Screen sync" comes from main.rs, which
  // counts WebKit's waits for the screen's vblank — none means WebKit is on its 60 fps timer.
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
  let sync = '';
  let search = '';
  let gtkLine = '';
  let lastCounters = null;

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
    invoke('set_option', { key: 'fps', on });
    on ? startFps() : stopFps();
  }
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'F' || e.key === 'f')) {
      e.preventDefault();
      setFps(!fpsOn);
    }
  }, true);

  function startFps() {
    if (fpsEl) return;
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
    const getInfo = () => invoke('render_info').then((i) => (info = i)).catch(() => {});
    const poll = () => invoke('render_counters').then((c) => {
      const now = performance.now();
      if (c && lastCounters) {
        const s = (now - lastCounters.t) / 1000;
        const waits = (c.waits - lastCounters.c.waits) / s;
        const errs = c.waitErrors - lastCounters.c.waitErrors;
        sync = waits > 1
          ? `screen vblank (DRM), ${Math.round(waits)}/s${errs ? `, ${errs} errors (last ${c.lastWaitError})` : ''}`
          : `60 fps timer — WebKit isn't synced to the screen${c.connectorCalls ? '' : ' (it never looked for it)'}`;
        // How far WebKit's search for the screen got (framerate.rs), for when it fails.
        const sn = c.seen;
        search = `search: ${c.connectorCalls} connectors` +
          `${c.earlyCalls ? ` (${c.earlyCalls} too early)` : ''} · ${c.sizesFixed} fixed · ${c.encoderCalls} encoders` +
          `${c.encoderCalls ? `, crtc ${c.lastCrtc}` : ''}` +
          (sn ? `\nWebKit saw ${sn.name}: ${sn.connected ? 'connected' : 'NOT connected'} · encoder ${sn.encoder} · ${sn.modes} modes · ${sn.mm.join('×')} → ${sn.gave.join('×')} mm` : '');
      }
      // GTK's side (framerate.rs watch_paints): a moving page only gets a new frame after GTK
      // has drawn the last one, so these say whether GTK keeps up with the screen.
      const g = c && c.gtk;
      const lg = lastCounters && lastCounters.c.gtk;
      if (g && lg) {
        const s = (now - lastCounters.t) / 1000;
        const draws = g.draws - lg.draws;
        const avg = draws ? (g.drawUs - lg.drawUs) / draws / 1000 : 0;
        gtkLine = `GTK: ${Math.round(draws / s)} draws/s of ${Math.round((g.cycles - lg.cycles) / s)} cycles` +
          (draws ? ` · draw ${avg.toFixed(1)} ms, worst ${(g.drawMaxUs / 1000).toFixed(1)}` : '') +
          ` · refresh ${(g.refreshUs / 1000).toFixed(1)} ms` +
          (g.paced < 0 ? ' · GTK pacing fix FAILED (unexpected GTK)' : g.paced > lg.paced ? ' · pacing fixed' : '');
      }
      if (c) lastCounters = { t: now, c };
    }).catch(() => {});
    getInfo();
    poll();
    fpsTimers = [setInterval(draw, 500), setInterval(poll, 1000), setInterval(getInfo, 5000)];
  }

  function stopFps() {
    cancelAnimationFrame(fpsRaf);
    fpsTimers.forEach(clearInterval);
    fpsTimers = [];
    if (fpsEl) fpsEl.remove();
    fpsEl = null;
    lastCounters = null;
    sync = search = gtkLine = '';
  }

  function draw() {
    if (!fpsEl || !gn) return;
    const mon = info && info.monitors && info.monitors[info.currentMonitor != null ? info.currentMonitor : 0];
    const hz = mon && mon.hz > 1 ? mon.hz : 60;
    const ideal = 1000 / hz;
    // The last second (or what there is) for the numbers.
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

    const lines = [
      `frame ${(sum / count).toFixed(1)} ms · worst ${worst.toFixed(1)} ms · slow ${slow}/${count}`,
      `sync: ${sync || '…'}`,
    ];
    if (gtkLine) lines.push(gtkLine);
    if (search && !/^screen vblank/.test(sync)) lines.push(search);
    if (info) {
      lines.push(`WebKitGTK ${info.webkit} · ${info.backend || '?'} · accel ${info.hwAccel || '?'}`);
      if (mon) {
        const con = mon.connector;
        lines.push(`screen ${mon.plug || mon.model || '#' + mon.index} · ${mon.hz.toFixed(2)} Hz · scale ${mon.scale}`);
        lines.push(`size GDK ${mon.gdkMm.join('×')} mm · DRM ${con ? `${con.name} ${con.mm.join('×')} mm` : 'not found'} (${mon.matchedBy})`);
        lines.push(`stock WebKit would ${mon.webkitMatches ? 'find' : 'NOT find'} this screen`);
      }
      lines.push(`full refresh rate ${info.fullRate ? 'on' : 'off'} · 60-fps preference ${info.prefer60 == null ? 'n/a' : info.prefer60 ? 'on' : 'off'}`);
      const env = Object.entries(info.env || {}).map(([k, v]) => `${k}=${v}`);
      if (env.length) lines.push(env.join(' '));
    }
    // WebKit reports a made-up "Apple GPU" to pages; webkit://gpu has the real one.
    lines.push(`${gpu && !/apple/i.test(gpu) ? `GPU ${gpu} · ` : ''}dpr ${devicePixelRatio}`);
    fpsEl.querySelector('.fps-text').textContent = lines.join('\n');
  }

  const fpsCss = document.createElement('style');
  fpsCss.textContent = `
    #fb-fps { position: fixed; right: 8px; bottom: 8px; z-index: 2147483647; pointer-events: none;
      background: rgba(10,12,16,.88); color: #e6e6e6; border: 1px solid rgba(255,255,255,.15); border-radius: 8px;
      padding: 8px 10px; font: 11px/1.45 ui-monospace, 'DejaVu Sans Mono', monospace; max-width: 460px; }
    #fb-fps .fps-big { font-size: 20px; font-weight: 700; color: #7ee787; }
    #fb-fps.fps-low .fps-big { color: #ffb86b; }
    #fb-fps canvas { display: block; width: 240px; height: 48px; margin: 4px 0; background: rgba(255,255,255,.04); }
    #fb-fps .fps-text { white-space: pre-wrap; word-break: break-word; }`;
  const startOverlay = () => {
    document.head.appendChild(fpsCss);
    if (fpsOn) startFps();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startOverlay);
  else startOverlay();
})();
