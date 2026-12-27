/* Android-only additions to the page (the web app itself is unchanged). MainActivity serves this
 * file and inserts it into index.html before the app's scripts; it talks to the native side only
 * through window.fbAndroid (MainActivity.Bridge). It adds: the settings file in a sync folder
 * (like the desktop app's ~/.config/fretbored/settings.json.gz), the metronome's screen-off
 * service, the theme colour behind the system bars, backup export through Android's file picker,
 * the back button, and an "Android app" section in Settings. */
(function () {
  'use strict';
  const api = window.fbAndroid;
  if (!api) return;

  /* ---------------------------------------------------------------- Settings file */

  const KEY = 'fretbored:v1'; // store.js keeps every setting in this one localStorage key
  const rawSet = Storage.prototype.setItem;
  let frozen = false; // set while reloading for settings that changed in the folder
  let lastSaved = null; // settings JSON last written to (or read from) the file
  let waiting = null; // settings synced while the metronome played, loaded when it stops

  const parseFile = (text) => {
    try {
      const obj = JSON.parse(text);
      const s = obj && obj.app === 'fretbored' ? obj.settings : obj;
      return s && typeof s === 'object' && !Array.isArray(s) ? JSON.stringify(s) : null;
    } catch (e) {
      return null;
    }
  };
  const fileDate = (text) => {
    try {
      const d = JSON.parse(text).exported;
      return d ? new Date(d).toLocaleString() : null;
    } catch (e) {
      return null;
    }
  };

  function writeFile(value) {
    if (value === lastSaved || !folder || waiting) return; // don't overwrite a sync that is waiting
    let settings;
    try {
      settings = JSON.parse(value);
    } catch (e) {
      return;
    }
    lastSaved = value;
    // Same layout as the Backup export (and the desktop app's file).
    api.settingsWrite(JSON.stringify({ app: 'fretbored', format: 1, exported: new Date().toISOString(), settings }, null, 1));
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

  let folder = api.folderName();
  // The file wins over localStorage at launch — once per run, so a reload after a sync doesn't
  // bring back the copy read at startup.
  try {
    if (folder && !sessionStorage.getItem('fb-file-loaded')) {
      sessionStorage.setItem('fb-file-loaded', '1');
      const text = api.settingsFile();
      const s = text ? parseFile(text) : null;
      if (s) {
        rawSet.call(localStorage, KEY, s);
        lastSaved = s;
      }
    }
  } catch (e) {
    /* storage unavailable: the app runs on defaults */
  }

  function applyAndReload(s, message) {
    rawSet.call(localStorage, KEY, s);
    lastSaved = s;
    frozen = true; // the page's save-on-unload must not overwrite them
    try {
      if (message) sessionStorage.setItem('fb-toast', message);
    } catch (e) {
      /* only for the toast */
    }
    location.reload();
  }

  // MainActivity calls this when the app comes back and the file changed in the folder.
  window.fbAndroidSettingsChanged = (text) => {
    const s = parseFile(text);
    if (!s || s === localStorage.getItem(KEY)) {
      lastSaved = s || lastSaved;
      if (s) waiting = null;
      return;
    }
    if (running) {
      // Don't cut the metronome off: load them when it stops (MainActivity hands a change over once).
      waiting = s;
      return;
    }
    applyAndReload(s, 'Settings updated from the sync folder');
  };

  // A folder was picked in Settings: {name, text} (text = the file already there, or null).
  window.fbAndroidFolderChosen = (r) => {
    if (r.error) {
      FS.toast('Couldn’t use that folder');
      return;
    }
    folder = r.name;
    waiting = null;
    renderFolder();
    const cur = localStorage.getItem(KEY);
    const s = r.text ? parseFile(r.text) : null;
    if (s && s !== cur) {
      const when = fileDate(r.text);
      const use = window.confirm(`This folder already has Fretbored settings${when ? ` saved ${when}` : ''}.\n\nOK: use them (replaces this phone’s settings, Trainer history and streak).\nCancel: replace them with this phone’s.`);
      if (use) {
        applyAndReload(s, 'Settings loaded from the sync folder');
        return;
      }
    }
    lastSaved = null;
    if (cur) writeFile(cur);
    FS.toast('Settings are now saved to the folder');
  };

  /* ---------------------------------------------------------------- Metronome */

  // While the metronome plays, a foreground service keeps the app running with the screen off.
  let running = false;
  api.metronome(false); // a reload while it played leaves nothing running
  document.addEventListener('DOMContentLoaded', () => {
    FS.on('metronome:running', (on) => {
      running = !!on;
      api.metronome(running);
      if (!running && waiting) applyAndReload(waiting, 'Settings updated from the sync folder');
    });
  });

  /* ---------------------------------------------------------------- Back button */

  // MainActivity asks first; true = handled here (a dialog or menu closed).
  window.fbAndroidBack = () => {
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    if (dialogs.length) {
      dialogs[dialogs.length - 1].close();
      return true;
    }
    const menu = document.querySelector('.topbar [aria-expanded="true"], .sub-btn[aria-expanded="true"]');
    if (menu) {
      menu.click(); // the menus' buttons toggle them (app.js popupMenu)
      return true;
    }
    return false;
  };

  /* ---------------------------------------------------------------- Backup export */

  // The web app downloads a blob; WebView has no downloads, so hand it to Android's "save as".
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
    if (!a || !/^(blob|data):/.test(a.href)) return;
    e.preventDefault();
    fetch(a.href)
      .then((r) => r.blob().then((b) => b.text().then((t) => api.saveFile(a.download || 'fretbored.json', b.type || 'application/json', t))))
      .catch(() => FS.toast('Couldn’t export'));
  }, true);

  /* ---------------------------------------------------------------- System bar colour */

  let lastBg = null;
  function sendColors() {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;width:0;height:0;background:var(--bg)';
    document.body.append(probe);
    const m = getComputedStyle(probe).backgroundColor.match(/\d+(\.\d+)?/g);
    probe.remove();
    if (!m) return;
    const [r, g, b] = m.map(Number);
    const argb = (0xff << 24) | (r << 16) | (g << 8) | b;
    if (argb === lastBg) return;
    lastBg = argb;
    api.colors(argb);
  }

  /* ---------------------------------------------------------------- Settings section */

  let folderLine = null;
  let forgetBtn = null;
  function renderFolder() {
    if (!folderLine) return;
    folderLine.textContent = folder ? `Sync folder: ${folder}` : 'Sync folder: none — settings are kept on this phone only.';
    forgetBtn.hidden = !folder;
  }

  window.addEventListener('load', () => {
    sendColors();
    new MutationObserver(sendColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    try {
      const t = sessionStorage.getItem('fb-toast');
      if (t) {
        sessionStorage.removeItem('fb-toast');
        setTimeout(() => FS.toast(t), 300);
      }
    } catch (e) {
      /* no toast */
    }

    const sections = document.querySelectorAll('#settings-dialog .settings-section');
    const backup = sections[sections.length - 1];
    if (!backup) return;
    const h = FS.h;
    folderLine = h('p', { class: 'small' });
    forgetBtn = h('button', {
      class: 'btn ghost',
      onclick: () => {
        api.forgetFolder();
        folder = null;
        waiting = null;
        renderFolder();
        FS.toast('Stopped syncing — settings stay on this phone');
      },
    }, 'Stop syncing');
    const sec = h('section', { class: 'settings-section', id: 'android-settings' },
      h('h3', { class: 'section-title' }, 'Android app'),
      h('div', { class: 'controls' },
        folderLine,
        h('div', { class: 'inline wrap' },
          h('button', { class: 'btn', onclick: () => api.chooseFolder() }, 'Choose sync folder…'),
          forgetBtn),
        h('p', { class: 'muted small' },
          'Settings, Trainer history and streak are also saved to settings.json.gz in this folder — the same file the Linux desktop app keeps in ~/.config/fretbored. Sync the folder between devices (Syncthing or similar); the newest save wins, and changes are picked up when the app comes back to the front.'),
        h('p', { class: 'muted small' },
          'The metronome keeps playing with the screen off or in another app; stop and start it from its notification.')));
    backup.after(sec);
    renderFolder();
  });
})();
