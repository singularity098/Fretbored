// Desktop-only additions, injected by main.rs before the page loads (the web app itself is
// unchanged): the custom title bar, faster smooth wheel scrolling, styling WebKitGTK needs, and
// keeping the settings in a plain file (~/.config/fretbored/settings.json) instead of only in
// the web view's localStorage. main.rs sets window.__FB_DESKTOP = { settingsFile, settingsPath }
// just before this script.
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

  // Our close button: let the app flush a pending save first (store.js saves on pagehide).
  async function closeWindow() {
    window.dispatchEvent(new Event('pagehide'));
    await Promise.race([pending, new Promise((r) => setTimeout(r, 800))]);
    invoke('window_control', { action: 'close' });
  }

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

  /* ---------------------------------------------------------------- Title bar + styles */

  function build() {
    const css = document.createElement('style');
    css.textContent = `
      .tb { position: fixed; top: 0; left: 0; right: 0; height: 32px; z-index: 100000; display: flex;
        align-items: center; justify-content: space-between; background: var(--bg); color: var(--muted, #9aa);
        border-bottom: 1px solid var(--border, rgba(255,255,255,.08));
        user-select: none; -webkit-user-select: none; }
      .tb-drag { flex: 1; height: 100%; }
      .tb-btns { display: flex; height: 100%; }
      .tb-btn { width: 44px; height: 100%; border: 0; background: transparent; color: inherit; cursor: pointer;
        display: grid; place-items: center; padding: 0; }
      .tb-btn:hover { background: var(--surface-2, rgba(255,255,255,.1)); color: var(--text); }
      .tb-btn.tb-close:hover { background: #e5484d; color: #fff; }
      .tb-btn svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 1.4; }
      body { padding-top: 32px; }
      .topbar { top: 32px !important; }
      .met-main { top: 116px !important; }
      @media (max-width: 400px) { .tb-btn { width: 38px; } }
      /* WebKitGTK re-blurs the page under the sticky header on every scrolled frame, which makes
         scrolling stutter; the desktop app uses the solid header the phone layout already has. */
      .topbar { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: var(--bg) !important; }
      dialog::backdrop { backdrop-filter: none !important; }
      /* Classic (non-overlay) scrollbars in the theme's colours. They take their own space, so
         the page's scrollbar ends beside the title bar instead of over the close button, and its
         track starts below the bar. */
      ::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }
      ::-webkit-scrollbar-thumb { background: var(--surface-3, #444); border-radius: 6px;
        border: 3px solid transparent; background-clip: padding-box; min-height: 40px; }
      ::-webkit-scrollbar-thumb:hover { background: var(--text-3, #777); background-clip: padding-box; }
      ::-webkit-scrollbar-corner { background: transparent; }
      html::-webkit-scrollbar-track { margin-top: 32px; }
      .tabs::-webkit-scrollbar { display: none; }`;
    document.head.appendChild(css);
    const bar = document.createElement('div');
    bar.className = 'tb';
    bar.innerHTML = `<div class="tb-drag"></div><div class="tb-btns">
      <button class="tb-btn" data-a="minimize" aria-label="Minimize"><svg viewBox="0 0 12 12"><path d="M1 6h10"/></svg></button>
      <button class="tb-btn" data-a="maximize" aria-label="Maximize"><svg viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9"/></svg></button>
      <button class="tb-btn tb-close" data-a="close" aria-label="Close"><svg viewBox="0 0 12 12"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9"/></svg></button></div>`;
    document.body.prepend(bar);
    bar.querySelector('.tb-drag').addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      invoke('window_control', { action: e.detail === 2 ? 'maximize' : 'drag' });
    });
    bar.querySelectorAll('.tb-btn').forEach((b) =>
      b.addEventListener('click', () => (b.dataset.a === 'close' ? closeWindow() : invoke('window_control', { action: b.dataset.a }))));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();

  // Say where the settings live, under Settings → Backup.
  window.addEventListener('load', () => {
    const sections = document.querySelectorAll('#settings-dialog .settings-section');
    const backup = sections[sections.length - 1];
    if (!backup || !D.settingsPath) return;
    const p = document.createElement('p');
    p.className = 'muted small';
    p.textContent = `Desktop app: settings are saved to ${D.settingsPath} — sync that folder to share them between computers.`;
    (backup.querySelector('.controls') || backup).appendChild(p);
  });
})();
