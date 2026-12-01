// Desktop-only additions, injected by main.rs before the page loads (the web app itself is
// unchanged): the theme colours for the native title bar, faster smooth wheel scrolling, zoom
// keys, styling WebKitGTK needs, desktop-only settings, and keeping the settings in a file
// (~/.config/fretbored/settings.json.gz) instead of only in the web view's localStorage.
// main.rs sets window.__FB_DESKTOP = { settingsFile, settingsPath, zoom, wayland,
// waylandAvailable, waylandFailed } just before this script.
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

    // Native Wayland (only offered on a Wayland desktop): smoother, follows the screen's
    // refresh rate. The AppImage starts on X11 unless this is on.
    if (!D.waylandAvailable) return;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!D.wayland;
    box.addEventListener('change', () => {
      invoke('set_wayland', { on: box.checked });
      if (window.FS && FS.toast) FS.toast('Restart Fretbored to apply.');
    });
    const label = document.createElement('label');
    label.className = 'field switch-field';
    label.innerHTML = '<span class="field-label">Native Wayland</span><span class="switch"><span class="slider"></span></span>';
    label.querySelector('.switch').prepend(box);
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = 'Smoother animation and scrolling at your screen’s full refresh rate. Takes effect after a restart; if it fails to start, the app goes back to X11 by itself.';
    const sec = document.createElement('section');
    sec.className = 'settings-section';
    sec.innerHTML = '<h3 class="section-title">Desktop app</h3>';
    sec.append(label, note);
    backup.after(sec);
  });
})();
