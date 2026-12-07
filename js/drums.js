/* Fretbored — Drum timing (Metronome tab, collapsed by default).
 *
 * Listens to a MIDI input (an e-drum module over USB) through the Web MIDI API and scores every
 * hit against the metronome's grid: a scrolling timeline of the last few seconds, one lane per
 * drum, with the perfect positions as lines and each hit drawn where it really landed.
 *
 * Clocks: beats are scheduled on the audio clock. A MIDI event's timeStamp is on the
 * performance.now() clock, so a hit is converted to "the audio time that was coming out of the
 * speakers when it was played" (the metronome's audibleNow, minus how long ago the hit was). That
 * compares the hit with the click as the drummer heard it. What the browser can't know (the
 * module's own delay, Bluetooth speakers) is covered by the latency compensation setting.
 */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const h = (...a) => FS.h(...a);

  // General MIDI drum map (Roland/Alesis/Yamaha modules use it, plus 22/26 for hi-hat edge/bow).
  const LANES = [
    { id: 'cym', name: 'Cymbals', notes: [49, 57, 52, 55, 51, 59, 53] },
    { id: 'hh', name: 'Hi-hat', notes: [42, 44, 46, 22, 26] },
    { id: 'tom', name: 'Toms', notes: [41, 43, 45, 47, 48, 50, 58] },
    { id: 'sn', name: 'Snare', notes: [38, 40, 37, 39] },
    { id: 'kick', name: 'Kick', notes: [35, 36] },
    { id: 'other', name: 'Other', notes: [] },
  ];
  const LANE_OF = {};
  LANES.forEach((l, i) => l.notes.forEach((n) => (LANE_OF[n] = i)));
  const OTHER = LANES.length - 1;
  const laneOf = (note) => (LANE_OF[note] === undefined ? OTHER : LANE_OF[note]);

  // Grid lines inside one beat. 'click' follows the metronome's subdivision.
  const GRIDS = [
    ['click', 'Same as click', null],
    ['4', 'Beats', [0]],
    ['8', '8ths', [0, 1 / 2]],
    ['trip', 'Triplets', [0, 1 / 3, 2 / 3]],
    ['16', '16ths', [0, 1 / 4, 2 / 4, 3 / 4]],
    ['6', 'Sextuplets', [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6]],
  ];
  const GRID_BY_ID = Object.fromEntries(GRIDS.map((g) => [g[0], g[2]]));
  const WINDOWS = [2, 4, 8];
  const TOLERANCES = [10, 20, 35];
  const OFFSET_MIN = -150;
  const OFFSET_MAX = 300;
  const KEEP = 20; // seconds of hits kept for drawing

  /** Signed error as text: "+12 ms late", "−5 ms early", "on the grid". */
  function fmtErr(ms) {
    const r = Math.round(ms);
    if (r === 0) return '0 ms';
    return `${r > 0 ? '+' : '−'}${Math.abs(r)} ms ${r > 0 ? 'late' : 'early'}`;
  }

  /** Signed milliseconds: "+12 ms", "−5 ms". */
  function fmtMs(ms) {
    const r = Math.round(ms);
    return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r)} ms`;
  }

  /** Nearest grid line to time t among beats [{time, dur, beat, silent}] (sorted). */
  function nearestLine(t, beats, offs) {
    let best = null;
    for (const b of beats) {
      if (b.time > t + b.dur) break;
      if (b.time + b.dur < t - b.dur) continue;
      for (let i = 0; i <= offs.length; i++) {
        // i === offs.length: the next beat's downbeat, in case it isn't scheduled yet
        const line = b.time + (i < offs.length ? offs[i] : 1) * b.dur;
        const d = Math.abs(t - line);
        if (!best || d < best.d) best = { d, line, beat: b };
      }
    }
    return best;
  }

  /**
   * opts: { host, settings (metronome.drums), beats() → scheduled beats, running() → bool,
   *         audibleNow() → context seconds now audible, subdivision() → offsets of the click }
   */
  FS.drumTiming = function (opts) {
    const d = opts.settings;
    if (!GRID_BY_ID.hasOwnProperty(d.grid)) d.grid = 'click';
    if (!WINDOWS.includes(d.window)) d.window = 4;
    if (!TOLERANCES.includes(d.tolerance)) d.tolerance = 20;

    let access = null; // MIDIAccess
    let asking = false;
    let hits = []; // { t, note, vel, lane, err, line, cls } — t in audible context seconds
    let pending = []; // hits waiting for the grid line after them to be scheduled
    let stats = null;
    let flip = false;
    const resetStats = () => {
      stats = { n: 0, sum: 0, sumSq: 0, ok: 0, lanes: LANES.map(() => ({ n: 0, sum: 0 })) };
    };
    resetStats();

    /* ---- UI ---- */

    const chevron = h('span', { class: 'dt-chev', 'aria-hidden': 'true' }, '▸');
    const toggle = h('button', { class: 'dt-toggle', 'aria-expanded': 'false', onclick: () => setOpen(!d.open) },
      h('span', { class: 'section-title' }, 'Drum timing (MIDI)'), chevron);
    const led = h('span', { class: 'dt-led', title: 'MIDI activity' });
    const status = h('div', { class: 'muted small dt-status' });
    const inputSel = h('select', { 'aria-label': 'MIDI input', class: 'dt-input' });
    inputSel.addEventListener('change', () => { d.input = inputSel.value; FS.save(); listen(); });
    const gridSel = h('select', { 'aria-label': 'Timing grid', class: 'dt-grid' });
    GRIDS.forEach(([id, label]) => gridSel.append(h('option', { value: id }, label)));
    gridSel.addEventListener('change', () => { d.grid = gridSel.value; FS.save(); rescore(); });
    const seg = (label, values, key, fmt) => {
      const s = h('div', { class: 'seg', role: 'group', 'aria-label': label });
      values.forEach((v) => s.append(h('button', { dataset: { v }, onclick: () => { d[key] = v; FS.save(); if (key === 'tolerance') rescore(); render(); } }, fmt(v))));
      return s;
    };
    const windowSeg = seg('Timeline length', WINDOWS, 'window', (v) => `${v} s`);
    const tolSeg = seg('On-time window', TOLERANCES, 'tolerance', (v) => `±${v}`);
    const offsetInput = h('input', { type: 'number', min: OFFSET_MIN, max: OFFSET_MAX, step: 1, inputmode: 'numeric', class: 'dt-offset', 'aria-label': 'Latency compensation in milliseconds' });
    offsetInput.addEventListener('change', () => {
      const v = parseInt(offsetInput.value, 10);
      setOffset(isNaN(v) ? d.offsetMs : v);
    });
    const matchBtn = h('button', { class: 'btn ghost small', onclick: () => matchOffset(), title: 'Shift the compensation by your current average, so that average becomes 0' }, 'Match my average');

    const canvas = h('canvas', { class: 'dt-canvas', role: 'img', 'aria-label': 'Timeline of drum hits against the beat grid' });
    const statEls = {};
    const statLabels = {};
    const stat = (key, label) => h('div', { class: 'dt-stat' }, (statEls[key] = h('div', { class: 'dt-stat-val' }, '–')), (statLabels[key] = h('div', { class: 'dt-stat-label' }, label)));
    const resetBtn = h('button', { class: 'btn ghost small', onclick: () => { resetStats(); hits = []; pending = []; render(); drawOnce(); } }, 'Reset');
    const field = (label, ...ctl) => h('div', { class: 'field' }, h('span', { class: 'field-label' }, label), ...ctl);

    // Everything below the connection line; hidden while no MIDI device is there to use (only the
    // message shows), and shown by itself as soon as one is connected (onstatechange → listen).
    const full = h('div', { class: 'dt-full' },
      canvas,
      h('div', { class: 'dt-stats' }, stat('last', 'Last hit'), stat('avg', 'Average'), stat('spread', 'Spread'), stat('ok', 'On time'), stat('n', 'Hits')),
      h('div', { class: 'inline wrap gap-lg dt-fields' },
        field('MIDI input', inputSel),
        field('Grid', gridSel),
        field('Timeline', windowSeg),
        field('On time (ms)', tolSeg)
      ),
      h('div', { class: 'inline wrap gap-lg dt-fields' },
        field('Latency compensation', h('span', { class: 'inline' }, offsetInput, h('span', { class: 'muted small' }, 'ms'), matchBtn)),
        h('div', { class: 'spacer' }),
        resetBtn
      ),
      h('p', { class: 'hint' }, 'Plug your e-drum module in by USB and start the metronome. Lines show the perfect timing; each dot is a hit, coloured by how close it landed. If every hit reads late by about the same amount, that\'s your module\'s delay: play steady quarter notes for a few bars and press "Match my average".')
    );
    const body = h('div', { class: 'dt-body' }, h('div', { class: 'inline dt-conn' }, led, status), full);
    let ready = false; // a MIDI input is connected
    const el = h('div', { class: 'card dt-card' }, toggle, body);
    opts.host.append(el);

    function setOpen(on) {
      d.open = on;
      FS.save();
      render();
      if (on) {
        connect();
        loop();
      }
    }

    function setOffset(v) {
      d.offsetMs = Math.min(OFFSET_MAX, Math.max(OFFSET_MIN, Math.round(v)));
      FS.save();
      rescore();
      render();
    }

    function matchOffset() {
      if (stats.n < 4) {
        FS.toast('Play a few bars first');
        return;
      }
      setOffset(d.offsetMs + stats.sum / stats.n);
      FS.toast(`Latency compensation set to ${d.offsetMs} ms`);
    }

    /* ---- MIDI ---- */

    function setStatus(text, ok = false) {
      if (status.textContent !== text) status.textContent = text;
      if (ok === ready) return;
      ready = ok;
      render();
      if (ok && d.open) {
        drawOnce(); // the canvas had no width while hidden
        if (opts.running()) loop();
      }
    }

    function connect() {
      if (access || asking) return;
      if (!navigator.requestMIDIAccess) {
        setStatus(window.fbAndroid
          ? 'MIDI input isn\'t available in the Android app yet. Open the website in Chrome on this phone instead.'
          : 'This browser has no MIDI support. Use Chrome, Edge, Brave or Firefox.');
        return;
      }
      asking = true;
      setStatus('Asking for MIDI access…');
      navigator.requestMIDIAccess({ sysex: false }).then((a) => {
        asking = false;
        access = a;
        access.onstatechange = () => listen();
        listen();
      }, (err) => {
        asking = false;
        setStatus(err && err.name === 'SecurityError' || err && err.name === 'NotAllowedError'
          ? 'MIDI access was refused. Allow it in the browser\'s site settings, then reopen this section.'
          : `MIDI is unavailable (${(err && err.message) || err}).`);
      });
    }

    function listen() {
      if (!access) return;
      const inputs = [...access.inputs.values()].filter((i) => i.state !== 'disconnected');
      inputSel.innerHTML = '';
      inputSel.append(h('option', { value: '' }, inputs.length ? 'All inputs' : 'No devices'));
      inputs.forEach((i) => inputSel.append(h('option', { value: i.id }, i.name || i.id)));
      if (d.input && !inputs.some((i) => i.id === d.input)) inputSel.append(h('option', { value: d.input }, 'Saved device (not connected)'));
      inputSel.value = d.input;
      for (const i of access.inputs.values()) i.onmidimessage = !d.input || i.id === d.input ? onMessage : null;
      const used = inputs.filter((i) => !d.input || i.id === d.input);
      setStatus(used.length
        ? `Listening to ${used.map((i) => i.name || 'MIDI input').join(', ')}`
        : inputs.length ? 'The chosen device isn\'t connected.' : 'No MIDI devices found. Connect your e-drum module by USB — the rest of this section appears when it\'s connected.',
      inputs.length > 0);
    }

    function onMessage(e) {
      const [st, note, vel] = e.data;
      if ((st & 0xf0) !== 0x90 || !vel) return; // note-ons only (a velocity of 0 is a note-off)
      const pnow = performance.now();
      // Chrome stamps the event with the time it arrived from the OS; fall back to now if the
      // stamp is missing or odd.
      const stamp = e.timeStamp > 0 && e.timeStamp <= pnow + 1 && pnow - e.timeStamp < 1000 ? e.timeStamp : pnow;
      flip = !flip; // alternate two identical animations to restart the flash without a reflow
      led.classList.remove('on-a', 'on-b');
      led.classList.add(flip ? 'on-a' : 'on-b');
      if (!opts.running()) return;
      const t = opts.audibleNow() - (pnow - stamp) / 1000 - d.offsetMs / 1000;
      const hit = { t, raw: t + d.offsetMs / 1000, note, vel, lane: laneOf(note), err: null, line: null, cls: '' };
      hits.push(hit);
      pending.push(hit);
      score();
    }

    /* ---- Scoring ---- */

    const offsets = () => GRID_BY_ID[d.grid] || opts.subdivision();

    function judge(hit, beats) {
      const n = nearestLine(hit.t, beats, offsets());
      if (!n) return false;
      hit.line = n.line;
      hit.err = (hit.t - n.line) * 1000;
      const a = Math.abs(hit.err);
      hit.cls = a <= d.tolerance ? 'ok' : a <= d.tolerance * 2 ? 'near' : 'off';
      return true;
    }

    function add(hit) {
      stats.n++;
      stats.sum += hit.err;
      stats.sumSq += hit.err * hit.err;
      if (hit.cls === 'ok') stats.ok++;
      const l = stats.lanes[hit.lane];
      l.n++;
      l.sum += hit.err;
    }

    // A hit is scored once the grid is known past it (the next beat is scheduled), so a late hit at
    // a slow tempo can't be matched to the previous line just because the next isn't queued yet.
    function score() {
      if (!pending.length) return;
      const beats = opts.beats();
      if (!beats.length) return;
      const last = beats[beats.length - 1];
      const known = last.time + last.dur / 2;
      const first = beats[0];
      const rest = [];
      for (const hit of pending) {
        if (hit.t < first.time - first.dur) continue; // long before the first click: ignore
        if (hit.t > known) rest.push(hit);
        else if (judge(hit, beats)) add(hit);
      }
      pending = rest;
      render();
    }

    // Settings that change the score (grid, tolerance, compensation) re-score this run's hits.
    function rescore() {
      const beats = opts.beats();
      resetStats();
      const shift = d.offsetMs / 1000;
      for (const hit of hits) {
        hit.t = hit.raw - shift;
        if (hit.err !== null && judge(hit, beats)) add(hit);
      }
      render();
      drawOnce();
    }

    /* ---- Rendering ---- */

    function render() {
      el.classList.toggle('open', d.open);
      body.hidden = !d.open;
      full.hidden = !ready;
      el.classList.toggle('dt-waiting', !ready);
      toggle.setAttribute('aria-expanded', String(d.open));
      gridSel.value = d.grid;
      windowSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', +b.dataset.v === d.window));
      tolSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', +b.dataset.v === d.tolerance));
      if (document.activeElement !== offsetInput) offsetInput.value = d.offsetMs;
      const last = [...hits].reverse().find((x) => x.err !== null);
      const txt = (k, v, cls, label) => {
        if (statEls[k].textContent !== v) statEls[k].textContent = v;
        statEls[k].dataset.cls = cls || '';
        if (label && statLabels[k].textContent !== label) statLabels[k].textContent = label;
      };
      const side = (ms) => (Math.round(ms) > 0 ? ' · late' : Math.round(ms) < 0 ? ' · early' : '');
      txt('last', last ? fmtMs(last.err) : '–', last ? last.cls : '', `Last hit${last ? side(last.err) : ''}`);
      if (stats.n) {
        const mean = stats.sum / stats.n;
        const sd = Math.sqrt(Math.max(0, stats.sumSq / stats.n - mean * mean));
        txt('avg', fmtMs(mean), Math.abs(mean) <= d.tolerance / 2 ? 'ok' : '', `Average${side(mean)}`);
        txt('spread', `±${Math.round(sd)} ms`);
        txt('ok', `${Math.round((stats.ok / stats.n) * 100)}%`);
      } else {
        txt('avg', '–', '', 'Average');
        txt('spread', '–');
        txt('ok', '–');
      }
      txt('n', String(stats.n));
    }

    let colors = null;
    const readColors = () => {
      const cs = getComputedStyle(document.documentElement);
      const v = (n, f) => cs.getPropertyValue(n).trim() || f;
      colors = {
        bg: v('--surface-2', '#1a2130'), label: v('--surface-3', '#232b3d'), text: v('--text-2', '#a7b0c2'),
        faint: v('--border-strong', 'rgba(255,255,255,.14)'), beat: v('--text-3', '#6f7a8f'), bar: v('--accent-2', '#7c6cff'),
        ok: v('--good', '#3dd6c3'), off: v('--danger', '#ff5c7a'), near: '#f5b942', now: v('--text', '#e8ecf4'),
      };
    };
    new MutationObserver(() => { colors = null; drawOnce(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    let nowT = 0; // the timeline's right edge (audible context seconds), frozen when stopped
    function draw() {
      const w = canvas.clientWidth;
      if (!w) return;
      if (!colors) readColors();
      const usedOther = hits.some((x) => x.lane === OTHER);
      const lanes = usedOther ? LANES : LANES.slice(0, OTHER);
      const laneH = w < 500 ? 28 : 32;
      const H = lanes.length * laneH;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(H * dpr);
        canvas.style.height = `${H}px`;
      }
      const g = canvas.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, H);
      const labelW = w < 500 ? 62 : 84;
      const x0 = labelW;
      const x1 = w - 10;
      const span = d.window;
      const t1 = nowT;
      const t0 = t1 - span;
      const X = (t) => x0 + ((t - t0) / span) * (x1 - x0);
      g.fillStyle = colors.bg;
      g.fillRect(x0, 0, w - x0, H);
      for (let i = 1; i < lanes.length; i++) {
        g.fillStyle = colors.faint;
        g.fillRect(x0, i * laneH, w - x0, 1);
      }
      // Grid
      const beats = opts.beats();
      const offs = offsets();
      const tol = d.tolerance / 1000;
      g.save();
      g.beginPath();
      g.rect(x0, 0, w - x0, H);
      g.clip();
      for (const b of beats) {
        if (b.time + b.dur < t0 || b.time > t1) continue;
        offs.forEach((o, i) => {
          const t = b.time + o * b.dur;
          if (t < t0 - tol || t > t1 + tol) return;
          const x = X(t);
          g.globalAlpha = 0.1;
          g.fillStyle = colors.ok;
          g.fillRect(X(t - tol), 0, Math.max(1, X(t + tol) - X(t - tol)), H);
          g.globalAlpha = 1;
          const isBar = i === 0 && b.beat === 0;
          g.strokeStyle = isBar ? colors.bar : i === 0 ? colors.beat : colors.faint;
          g.lineWidth = isBar ? 2 : 1;
          g.setLineDash(b.silent ? [3, 3] : []);
          g.beginPath();
          g.moveTo(Math.round(x) + 0.5, 0);
          g.lineTo(Math.round(x) + 0.5, H);
          g.stroke();
        });
      }
      g.setLineDash([]);
      // Hits: a dot where it landed, joined to its grid line
      const cut = t1 - KEEP;
      if (hits.length && hits[0].t < cut) hits = hits.filter((x) => x.t >= cut);
      for (const hit of hits) {
        if (hit.t < t0 - 0.05 || hit.t > t1 + 0.05) continue;
        const li = lanes.indexOf(LANES[hit.lane]);
        const y = li * laneH + laneH / 2;
        const x = X(hit.t);
        const c = hit.cls ? colors[hit.cls] : colors.text;
        if (hit.line !== null) {
          g.strokeStyle = c;
          g.lineWidth = 2;
          g.beginPath();
          g.moveTo(X(hit.line), y);
          g.lineTo(x, y);
          g.stroke();
        }
        g.fillStyle = c;
        g.beginPath();
        g.arc(x, y, 2.5 + (hit.vel / 127) * laneH * 0.14, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
      // Lane labels with each drum's average
      g.fillStyle = colors.label;
      g.fillRect(0, 0, labelW, H);
      g.textBaseline = 'middle';
      lanes.forEach((l, i) => {
        const y = i * laneH + laneH / 2;
        const s = stats.lanes[LANES.indexOf(l)];
        g.fillStyle = colors.text;
        g.font = `600 ${w < 500 ? 11 : 12}px system-ui, sans-serif`;
        g.fillText(l.name, 8, s.n ? y - 6 : y);
        if (s.n) {
          const mean = Math.round(s.sum / s.n);
          g.font = `${w < 500 ? 10 : 11}px system-ui, sans-serif`;
          g.fillStyle = Math.abs(mean) <= d.tolerance ? colors.ok : Math.abs(mean) <= d.tolerance * 2 ? colors.near : colors.off;
          g.fillText(`${mean > 0 ? '+' : mean < 0 ? '−' : ''}${Math.abs(mean)} ms`, 8, y + 7);
        }
      });
    }

    function drawOnce() {
      if (d.open) draw();
    }

    let looping = false;
    function loop() {
      if (looping) return;
      looping = true;
      const frame = () => {
        if (!d.open || !opts.running()) {
          looping = false;
          drawOnce();
          return;
        }
        nowT = opts.audibleNow();
        score();
        draw();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }

    // The metronome calls this when it starts: a new run starts a new score.
    function started() {
      hits = [];
      pending = [];
      resetStats();
      render();
      if (d.open) loop();
    }

    // Ask for MIDI only when the section is open and the Metronome tab is on screen (initMetronome
    // also runs when the Settings dialog opens, and a permission prompt there would be confusing).
    const maybeConnect = () => d.open && FS.settings.tab === 'metronome' && connect();
    FS.on('tab', maybeConnect);
    maybeConnect();
    window.addEventListener('resize', drawOnce);
    render();
    requestAnimationFrame(drawOnce);

    return { el, started, stopped: () => drawOnce(), get hits() { return hits; }, get stats() { return stats; } };
  };

  // Exposed for tests.
  FS.drumHelpers = { laneOf, nearestLine, fmtErr, fmtMs, LANES };
})();
