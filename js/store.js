/* Fretbored — settings persistence and a tiny event bus. */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const KEY = 'fretbored:v1';

  // Running inside the desktop (Electron) or Android app, whose settings are also kept in a file.
  // Practice history (the calendars) is only tracked there: a browser may clear its storage.
  FS.standalone = !!(window.fbDesktop || window.fbAndroid);

  const DEFAULTS = {
    tab: 'scales',
    theme: 'dark',
    style: 'ring', // look of note dots, buttons and tabs (FS.STYLES in app.js)
    styleVersion: 0, // bumped to migrate the saved style once
    fretboard: {
      strings: 6,
      tuning: 'std6',
      frets: 22,
      labels: 'notes',
      wood: 'ebony',
      tone: 'clean', // guitar sound: clean | overdrive (a saved 'distortion' plays clean)
      palmMute: false,
      reverb: 'off', // off | room | hall
      delay: 'off', // off | slap | echo
      orientation: 'horizontal',
      lefty: false,
      wholeNeck: false, // vertical Chords/Arpeggios boards: whole neck instead of just the shape
      customTunings: [],
    },
    scales: { root: 0, scaleId: 'major', pcs: null, category: 'common', lastScale: null, pentFocus: false },
    chords: { root: 0, chordId: 'maj', position: 0, advanced: false, showAll: false, custom: null },
    arpeggios: { root: 0, chordId: 'maj', style: 'positions', position: 0, custom: null, advanced: false, showAll: false, order: 'updown', speed: 'medium' },
    circle: { tonic: 0, mode: 0 },
    trainer: {
      version: 0, // bumped to migrate saved trainer settings once
      from: 0,
      to: 12,
      mode: 'name',
      strings: null, // per-string on/off for the current tuning; null = all
      naturals: false,
      dim: true,
      adaptive: true,
      sound: false,
      bestTimed: null, // { name, find } best 60-second scores
      stats: null, // { notes: {pc: [asked, correct]}, pos: {'openMidi:fret': [...]}, days: {'YYYY-MM-DD': [...]} }
    },
    tuner: { mode: 'needle', target: 'instrument', a4: 440, lock: -1, sensitivity: 0.5, mic: '' },
    metronome: {
      bpm: 100,
      beats: 4,
      noteValue: 4,
      levels: [3, 2, 2, 2],
      grouping: '',
      subdivision: 'none',
      sound: 'classic',
      volume: 0.8,
      subVolume: 0.5,
      syncMs: 0, // visual offset: + delays the lights (for devices whose audio comes out late)
      gap: { on: false, play: 2, mute: 2 },
      trainer: { mode: 'off', start: 80, end: 120, step: 5, every: 4, rampBars: 32 },
      drums: { open: false, input: '', grid: 'click', window: 4, tolerance: 20, offsetMs: 0 }, // MIDI drum timing (drums.js)
      usage: null, // apps only: seconds played per day, { 'YYYY-MM-DD': secs } (practice calendar)
    },
  };

  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

  // Merge saved values over defaults, keeping only keys whose type matches.
  function merge(def, saved) {
    if (!isObj(saved)) return structuredClone(def);
    const out = {};
    for (const k of Object.keys(def)) {
      const d = def[k];
      const v = saved[k];
      if (isObj(d)) out[k] = merge(d, v);
      else if (v === null && d === null) out[k] = null;
      else if (d === null) out[k] = v === undefined ? null : v;
      else if (Array.isArray(d)) out[k] = Array.isArray(v) ? v : structuredClone(d);
      else out[k] = typeof v === typeof d ? v : d;
    }
    return out;
  }

  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || 'null');
  } catch (e) {
    saved = null;
  }
  FS.settings = merge(DEFAULTS, saved);
  // A damaged custom tuning (a hand-edited or half-synced file) would stop the app from starting.
  FS.settings.fretboard.customTunings = FS.settings.fretboard.customTunings.filter(
    (t) => isObj(t) && typeof t.id === 'string' && typeof t.name === 'string' && Array.isArray(t.notes) && t.notes.length === t.strings && t.notes.every(Number.isInteger)
  );
  // Style v1: Ring became the default; switch everyone over once (Classic stays one tap away).
  if (FS.settings.styleVersion < 1) {
    FS.settings.style = 'ring';
    FS.settings.styleVersion = 1;
  }
  // Trainer v1: the default practice area is Open–12; reset ranges saved before that existed.
  if (FS.settings.trainer.version < 1) {
    FS.settings.trainer.from = 0;
    FS.settings.trainer.to = 12;
    FS.settings.trainer.version = 1;
  }
  // The Distortion tone was removed; anyone who had it picked gets Clean.
  if (!['clean', 'overdrive'].includes(FS.settings.fretboard.tone)) FS.settings.fretboard.tone = 'clean';
  FS.DEFAULTS = DEFAULTS;

  // Saves are batched (150 ms) — but phones pause or close a backgrounded app without running
  // pending timers, which lost changes made just before leaving (e.g. the arpeggio speed). So a
  // pending save is also written at once when the page is hidden or unloaded.
  let timer = null;
  let imported = false; // a backup was just imported: nothing may overwrite it before the reload
  function writeNow() {
    clearTimeout(timer);
    timer = null;
    if (imported) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(FS.settings));
    } catch (e) {
      /* storage unavailable (private mode etc.) — settings just won't persist */
    }
  }
  FS.save = function () {
    clearTimeout(timer);
    timer = setTimeout(writeNow, 150);
  };
  FS.saveNow = writeNow; // for code that changes settings while the page is being hidden
  const flush = () => timer && writeNow();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
  window.addEventListener('pagehide', flush);

  /* ---- Backup: export / import everything stored in the browser ---- */

  // Everything the app keeps is in FS.settings (one localStorage key), including the Trainer's
  // history and daily streak.
  FS.exportData = () => ({ app: 'fretbored', format: 1, exported: new Date().toISOString(), settings: FS.settings });

  // Replaces the saved settings with a backup (checked against DEFAULTS like any saved data).
  // Returns an error message, or null — the caller then reloads so every tab starts fresh.
  FS.importData = function (data) {
    const settings = isObj(data) && data.app === 'fretbored' ? data.settings : isObj(data) && isObj(data.fretboard) ? data : null;
    if (!isObj(settings)) return 'This file is not a Fretbored backup.';
    clearTimeout(timer); // a pending save of the current settings must not overwrite the import
    timer = null; // …nor the save-on-hide when the page reloads
    try {
      localStorage.setItem(KEY, JSON.stringify(merge(DEFAULTS, settings)));
    } catch (e) {
      return 'The browser would not let the app save (storage unavailable).';
    }
    imported = true;
    return null;
  };

  const listeners = {};
  FS.on = (evt, fn) => (listeners[evt] = listeners[evt] || []).push(fn);
  FS.emit = (evt, data) => (listeners[evt] || []).forEach((fn) => fn(data));

  /* ---- Tuning helpers ---- */

  FS.allTunings = function () {
    return FS.TUNINGS.concat(FS.settings.fretboard.customTunings || []);
  };

  FS.currentTuning = function () {
    const fb = FS.settings.fretboard;
    const all = FS.allTunings();
    let t = all.find((x) => x.id === fb.tuning && x.strings === fb.strings);
    if (!t) {
      t = all.find((x) => x.strings === fb.strings) || FS.TUNINGS[0];
      fb.tuning = t.id;
      fb.strings = t.strings;
    }
    return t;
  };

  FS.tuningLabel = function (t) {
    const names = t.flats ? FS.theory.FLAT : FS.theory.SHARP;
    return t.notes.map((m) => FS.theory.pretty(names[m % 12])).join(' ');
  };

  /* ---- Toast ---- */

  let toastTimer = null;
  FS.toast = function (msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  };

  /* ---- Small DOM helper ---- */

  FS.h = function (tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  };
})();
