/* Fretbored — Metronome tab.
 *
 * Timing: every click is scheduled on the Web Audio clock (sample-accurate) a little
 * ahead of time by a lookahead loop, so JavaScript timer jitter never reaches the audio.
 * The loop is driven from a Web Worker so it keeps running smoothly in background tabs.
 */
(function () {
  'use strict';
  const FS = (window.FS = window.FS || {});
  const h = (...a) => FS.h(...a);

  const MIN_BPM = 20;
  const MAX_BPM = 300;
  const LOOKAHEAD = 0.15; // seconds of audio scheduled ahead
  const STALL = 0.25; // if scheduling falls this far behind (e.g. a suspended tab), skip missed beats
  const TICK_MS = 25;

  const SUBDIVISIONS = [
    ['none', 'Quarter', [0]],
    ['8', 'Eighths', [0, 1 / 2]],
    ['trip', 'Triplets', [0, 1 / 3, 2 / 3]],
    ['16', 'Sixteenths', [0, 1 / 4, 2 / 4, 3 / 4]],
    ['5', 'Quintuplets', [0, 1 / 5, 2 / 5, 3 / 5, 4 / 5]],
    ['6', 'Sextuplets', [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6]],
    ['swing', 'Swing', [0, 2 / 3]],
    ['dotted', 'Dotted 8th + 16th', [0, 3 / 4]],
    ['8-16-16', '8th + two 16ths', [0, 1 / 2, 3 / 4]],
    ['16-16-8', 'Two 16ths + 8th', [0, 1 / 4, 1 / 2]],
    ['16-8-16', '16th + 8th + 16th', [0, 1 / 4, 3 / 4]],
  ];
  const SUB_BY_ID = Object.fromEntries(SUBDIVISIONS.map((s) => [s[0], s[2]]));

  /*
   * The figures as drawn notes (music fonts can't be relied on): x = where each note stands, beam =
   * how many beams it has, dot = dotted, tuplet = the number above. A beam level joins neighbours
   * that both have it; a note alone at a level gets a short stub, towards the note it belongs with.
   */
  const FIGURES = {
    none: { x: [0], beam: [0] },
    8: { x: [0, 16], beam: [1, 1] },
    trip: { x: [0, 13, 26], beam: [1, 1, 1], tuplet: 3 },
    16: { x: [0, 11, 22, 33], beam: [2, 2, 2, 2] },
    5: { x: [0, 11, 22, 33, 44], beam: [2, 2, 2, 2, 2], tuplet: 5 },
    6: { x: [0, 10, 20, 30, 40, 50], beam: [2, 2, 2, 2, 2, 2], tuplet: 6 },
    swing: { x: [0, 19], beam: [0, 1], tuplet: 3, flag: true },
    dotted: { x: [0, 21], beam: [1, 2], dot: 0 },
    '8-16-16': { x: [0, 15, 26], beam: [1, 2, 2] },
    '16-16-8': { x: [0, 11, 26], beam: [2, 2, 1] },
    '16-8-16': { x: [0, 14, 28], beam: [2, 1, 2] },
  };

  function noteIcon(id) {
    const f = FIGURES[id];
    const HEAD = 28; // y of the note heads
    const TOP = 11; // y of the first beam's upper edge
    const stem = (i) => f.x[i] + 8.6; // x of the stem's middle
    let s = '';
    f.x.forEach((x, i) => {
      s += `<ellipse cx="${x + 5}" cy="${HEAD}" rx="4.4" ry="3.2" transform="rotate(-22 ${x + 5} ${HEAD})"/>`;
      s += `<rect x="${stem(i) - 0.7}" y="${TOP}" width="1.4" height="${HEAD - TOP - 1}"/>`;
    });
    if (f.dot !== undefined) s += `<circle cx="${f.x[f.dot] + 13}" cy="${HEAD - 1.5}" r="1.5"/>`;
    const last = f.x.length - 1;
    if (f.flag) {
      const x = stem(last) - 0.7;
      s += `<path d="M${x} ${TOP}c.6 4.2 6.6 5.6 4.4 12.2c.4-4.6-2.4-6-4.4-6.6z"/>`;
    } else {
      const beam = (x1, x2, level) => `<rect x="${x1 - 0.7}" y="${TOP + (level - 1) * 4.4}" width="${x2 - x1 + 1.4}" height="2.8"/>`;
      for (let level = 1; level <= 2; level++) {
        const has = (i) => f.beam[i] >= level;
        f.x.forEach((_, i) => {
          if (!has(i)) return;
          if (has(i + 1)) s += beam(stem(i), stem(i + 1), level);
          else if (!has(i - 1)) s += i === 0 ? beam(stem(0), stem(0) + 5.5, level) : beam(stem(i) - 5.5, stem(i), level);
        });
      }
    }
    if (f.tuplet) {
      const mid = (stem(0) + stem(last)) / 2;
      s += `<text x="${mid}" y="8.5" text-anchor="middle">${f.tuplet}</text>`;
      // Notes that aren't beamed together need a bracket to show the group.
      if (f.flag) s += `<path class="bracket" d="M1 8.5v-3H${mid - 5}M${mid + 5} 5.5H${stem(last) + 4}v3"/>`;
    }
    return h('span', { class: 'sub-icon', 'aria-hidden': 'true', html: `<svg viewBox="0 0 62 33" width="62" height="33">${s}</svg>` });
  }

  const SOUND_SETS = {
    classic: { name: 'Classic', accent: 'high', beat: 'low', sub: 'low' },
    digital: { name: 'Digital', accent: 'digitalHigh', beat: 'digitalLow', sub: 'digitalLow' },
    beep: { name: 'Beep', accent: 'beepHigh', beat: 'beepMid', sub: 'beepLow' },
  };
  const LEVEL_GAIN = [0, 0.4, 0.8, 1.0];
  const LEVEL_NAMES = ['Muted', 'Soft', 'Normal', 'Accent'];

  const clampBpm = (v) => Math.min(MAX_BPM, Math.max(MIN_BPM, v));

  function tempoMarking(bpm) {
    const marks = [[40, 'Grave'], [60, 'Largo'], [66, 'Larghetto'], [76, 'Adagio'], [108, 'Andante'], [120, 'Moderato'], [156, 'Allegro'], [176, 'Vivace'], [200, 'Presto']];
    for (const [lim, name] of marks) if (bpm < lim) return name;
    return 'Prestissimo';
  }

  function defaultGrouping(beats, noteValue) {
    if (noteValue < 8 || beats < 5) return '';
    if (beats % 3 === 0) return Array(beats / 3).fill(3).join('+');
    if (beats === 5) return '3+2';
    if (beats === 7) return '2+2+3';
    const groups = [];
    let left = beats;
    while (left > 4) {
      groups.push(3);
      left -= 3;
    }
    if (left === 4) groups.push(2, 2);
    else if (left) groups.push(left);
    return groups.join('+');
  }

  function levelsFromGrouping(beats, grouping) {
    const levels = Array(beats).fill(2);
    levels[0] = 3;
    const groups = parseGrouping(grouping);
    if (!groups || groups.reduce((a, b) => a + b, 0) !== beats) return levels;
    let i = 0;
    groups.forEach((g, gi) => {
      for (let k = 0; k < g; k++) levels[i + k] = k === 0 ? (gi === 0 ? 3 : 2) : 1;
      i += g;
    });
    return levels;
  }

  function parseGrouping(str) {
    if (!str || !/^\s*\d+(\s*\+\s*\d+)*\s*$/.test(str)) return null;
    return str.split('+').map((x) => parseInt(x, 10)).filter((x) => x > 0);
  }

  FS.initMetronome = function (panel) {
    const m = FS.settings.metronome;
    m.bpm = clampBpm(m.bpm);
    if (!SUB_BY_ID[m.subdivision]) m.subdivision = 'none';
    if (!SOUND_SETS[m.sound]) m.sound = 'classic';
    const fixLevels = () => {
      while (m.levels.length < m.beats) m.levels.push(2);
      m.levels.length = m.beats;
    };
    fixLevels();

    /* ================================================================ Engine */

    const eng = {
      running: false,
      nextTime: 0,
      beat: 0,
      bar: 0,
      count: 0,
      liveBpm: m.bpm,
      barsSinceStep: 0,
      startTime: 0,
      sources: [],
      queue: [],
      log: [], // every scheduled beat of this run, kept ~20 s (the drum timeline's grid)
      current: null,
      wake: null,
    };

    let worker = null;
    let fallbackTimer = null;
    try {
      const src = 'let id=null;onmessage=e=>{if(e.data==="start"){clearInterval(id);id=setInterval(()=>postMessage(0),' + TICK_MS + ')}else{clearInterval(id);id=null}}';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = () => schedule();
    } catch (e) {
      worker = null; // e.g. blocked on file:// in some browsers — fall back to setInterval
    }
    const startTicker = () => (worker ? worker.postMessage('start') : (fallbackTimer = setInterval(schedule, TICK_MS)));
    const stopTicker = () => (worker ? worker.postMessage('stop') : clearInterval(fallbackTimer));

    const trainerOn = () => m.trainer.mode !== 'off';

    /*
     * Practice time (apps only — see heatmap.js): while playing, whole seconds are added to today's
     * entry in m.usage every 30 s, when it stops and when the page is hidden or closed.
     */
    let usageFrom = 0; // Date.now() up to which play time has been counted; 0 = not playing
    let usageTimer = null;
    function trackUsage() {
      if (!usageFrom) return;
      const now = Date.now();
      const secs = Math.floor((now - usageFrom) / 1000);
      usageFrom = eng.running ? usageFrom + secs * 1000 : 0;
      if (secs <= 0 || secs > 600) return; // nothing yet, or the clock jumped
      const u = m.usage && typeof m.usage === 'object' ? m.usage : (m.usage = {});
      const key = FS.dayKey(new Date());
      u[key] = (+u[key] || 0) + secs;
      FS.pruneDays(u);
    }
    function usageStart() {
      if (!FS.standalone) return;
      usageFrom = Date.now();
      clearInterval(usageTimer);
      usageTimer = setInterval(() => {
        trackUsage();
        FS.save();
      }, 30000);
    }
    function usageStop() {
      if (!usageFrom) return;
      clearInterval(usageTimer);
      trackUsage();
      usageFrom = 0;
      FS.save();
      if (calendar) calendar.render();
    }
    const usageFlush = () => {
      if (!usageFrom) return;
      trackUsage();
      FS.saveNow(); // a pending (debounced) save wouldn't run once the page is gone
    };
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && usageFlush());
    window.addEventListener('pagehide', usageFlush);

    // Keep the screen on while playing. The browser drops the lock whenever the page is hidden, so
    // it is asked for again on return; one that arrives after Stop is given straight back.
    let askingWake = false;
    async function holdScreen() {
      if (!navigator.wakeLock || askingWake) return;
      askingWake = true;
      let lock = null;
      try {
        lock = await navigator.wakeLock.request('screen');
      } catch (e) {
        /* refused (battery saver, page hidden): the screen may turn off */
      }
      askingWake = false;
      if (!lock) return;
      releaseScreen();
      if (eng.running) eng.wake = lock;
      else lock.release().catch(() => {});
    }
    function releaseScreen() {
      if (eng.wake) eng.wake.release().catch(() => {});
      eng.wake = null;
    }
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && eng.running && holdScreen());

    let starting = false; // waiting for the audio: a second Start must not begin a second click track
    async function start() {
      if (eng.running || starting) return;
      starting = true;
      const ctx = FS.audio.ctx();
      try {
        await FS.audio.loadSamples();
        if (ctx.state !== 'running') await ctx.resume();
      } finally {
        starting = false;
      }
      fixLevels();
      eng.running = true;
      eng.beat = 0;
      eng.bar = 0;
      eng.count = 0;
      eng.barsSinceStep = 0;
      eng.rampFrom = 0;
      eng.liveBpm = trainerOn() ? clampBpm(m.trainer.start) : m.bpm;
      eng.nextTime = ctx.currentTime + 0.1;
      eng.startTime = eng.nextTime;
      eng.queue = [];
      eng.log = [];
      eng.current = null;
      drums.started();
      schedule();
      startTicker();
      requestAnimationFrame(draw);
      holdScreen(); // not awaited: Stop may come first, and what follows must not run after it
      usageStart();
      renderRunning();
      FS.emit('metronome:running', true); // the Android app keeps playing with the screen off while this is on
    }

    function stop() {
      if (!eng.running) return;
      eng.running = false;
      stopTicker();
      // Cancel beats that haven't started. For the beat that is playing, stop just before its
      // next subdivision click, so the click currently sounding isn't cut off (which pops).
      const now = FS.audio.ctx().currentTime;
      for (const s of eng.sources) {
        const next = s.onsets.find((t) => t > now);
        if (next === undefined) continue;
        try {
          s.src.stop(next);
        } catch (e) {
          /* already finished */
        }
      }
      eng.sources = [];
      eng.queue = [];
      eng.current = null;
      releaseScreen();
      renderRunning();
      resetVisuals();
      drums.stopped();
      usageStop();
      FS.emit('metronome:running', false);
    }
    FS.on('metronome:stop', stop); // e.g. the Stop button in the Android app's notification

    function schedule() {
      if (!eng.running) return;
      const ctx = FS.audio.ctx();
      const now = ctx.currentTime;
      // If we fell far behind (e.g. the tab was suspended), skip the missed beats silently and
      // stay on the grid instead of firing a burst of overdue clicks.
      while (eng.nextTime < now - STALL) advance();
      const horizon = now + LOOKAHEAD;
      while (eng.nextTime < horizon) {
        scheduleBeat(eng.nextTime, 60 / eng.liveBpm);
        advance();
      }
      const cutoff = ctx.currentTime - 4; // a beat buffer can last 3 s at 20 BPM
      if (eng.sources.length > 64) eng.sources = eng.sources.filter((s) => s.time > cutoff);
    }

    /*
     * Each beat — its click plus all subdivision clicks — is mixed into one buffer and played
     * with a single source node. Creating a node per click is cheap in Chromium but heavy in
     * Firefox on Android, where it causes crackles. Click positions are rounded to the nearest
     * sample, so timing stays sample-accurate.
     */
    const beatCache = new Map();
    function beatBuffer(lvl, dur) {
      const set = SOUND_SETS[m.sound];
      const offs = SUB_BY_ID[m.subdivision];
      const key = [m.sound, lvl, m.subdivision, dur.toFixed(6), m.volume, m.subVolume].join('|');
      if (beatCache.has(key)) return beatCache.get(key);
      const ctx = FS.audio.ctx();
      const sr = ctx.sampleRate;
      const S = FS.audio.samples;
      const parts = [];
      if (lvl > 0) parts.push([S[lvl === 3 ? set.accent : set.beat], 0, LEVEL_GAIN[lvl] * m.volume]);
      for (let i = 1; i < offs.length; i++) parts.push([S[set.sub], Math.round(offs[i] * dur * sr), m.subVolume * m.volume * 0.75]);
      const live = parts.filter((p) => p[0] && p[2] > 0);
      let buf = null;
      if (live.length) {
        const len = Math.max(...live.map(([b, at]) => at + b.length));
        buf = ctx.createBuffer(1, len, sr);
        const out = buf.getChannelData(0);
        for (const [b, at, gain] of live) {
          const d = b.getChannelData(0);
          for (let j = 0; j < d.length; j++) out[at + j] += d[j] * gain;
        }
      }
      if (beatCache.size > 48) beatCache.clear(); // the gradual trainer makes a new length every beat
      beatCache.set(key, buf);
      return buf;
    }

    function scheduleBeat(time, dur) {
      const cycle = Math.max(1, m.gap.play) + Math.max(0, m.gap.mute);
      const silent = m.gap.on && m.gap.mute > 0 && eng.bar % cycle >= Math.max(1, m.gap.play);
      const lvl = m.levels[eng.beat] === undefined ? 2 : m.levels[eng.beat];
      if (!silent) {
        const buf = beatBuffer(lvl, dur);
        if (buf) {
          const offs = SUB_BY_ID[m.subdivision];
          eng.sources.push({ src: FS.audio.playBuffer(buf, time), time, onsets: offs.map((o) => time + o * dur) });
        }
      }
      const b = { time, dur, beat: eng.beat, bar: eng.bar, n: eng.count, silent, lvl, bpm: eng.liveBpm };
      eng.queue.push(b);
      eng.log.push(b);
      if (eng.log.length > 32 && eng.log[0].time < time - 20) eng.log = eng.log.filter((x) => x.time >= time - 20);
    }

    function advance() {
      eng.nextTime += 60 / eng.liveBpm;
      eng.count++;
      eng.beat++;
      if (eng.beat >= m.beats) {
        eng.beat = 0;
        eng.bar++;
        if (m.trainer.mode === 'step') {
          eng.barsSinceStep++;
          if (eng.barsSinceStep >= Math.max(1, m.trainer.every)) {
            eng.barsSinceStep = 0;
            const { end, step } = m.trainer;
            const dir = Math.sign(end - eng.liveBpm);
            eng.liveBpm = dir > 0 ? Math.min(end, eng.liveBpm + Math.abs(step)) : dir < 0 ? Math.max(end, eng.liveBpm - Math.abs(step)) : eng.liveBpm;
          }
        }
      }
      if (m.trainer.mode === 'ramp') {
        const total = Math.max(1, m.trainer.rampBars) * m.beats;
        const p = Math.min(1, (eng.count - eng.rampFrom) / total);
        eng.liveBpm = m.trainer.start + (m.trainer.end - m.trainer.start) * p;
      } else if (!trainerOn()) {
        eng.liveBpm = m.bpm;
      }
      eng.liveBpm = clampBpm(eng.liveBpm);
    }

    // Context time at which audio is currently reaching the speakers.
    function audibleNow(ctx) {
      if (ctx.getOutputTimestamp) {
        const ts = ctx.getOutputTimestamp();
        const pnow = performance.now();
        if (ts && ts.contextTime > 0 && ts.performanceTime > 0 && ts.performanceTime <= pnow + 1) {
          const t = ts.contextTime + (pnow - ts.performanceTime) / 1000;
          // WebKitGTK (the Linux desktop app) reports a performanceTime that runs at twice the
          // real rate (ahead of performance.now()), which put "now" ever further in the past and the
          // lights never lit. Only trust a timestamp from the past that lands just behind the
          // context clock.
          const lag = ctx.currentTime - t;
          if (lag > -0.05 && lag < 0.5) return t;
        }
      }
      return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    }

    /* ================================================================ UI */

    // The big number is a text field that looks like plain text. Until it is being edited it lets
    // the pointer through to bpmBox, which takes the mouse wheel and the click to edit (so a click
    // always selects the whole number).
    const bpmNum = h('input', { type: 'text', inputmode: 'numeric', maxlength: 3, autocomplete: 'off', enterkeyhint: 'done', class: 'bpm-num', 'aria-label': 'Tempo in BPM' });
    const bpmBox = h('div', { class: 'bpm-box', title: 'Click to type · scroll to change' }, bpmNum);
    const bpmMark = h('div', { class: 'bpm-mark' });
    const slider = h('input', { type: 'range', min: MIN_BPM, max: MAX_BPM, step: 1, class: 'bpm-slider', 'aria-label': 'Tempo' });
    const startBtn = h('button', { class: 'btn primary start-btn', onclick: () => { commitTempo(); eng.running ? stop() : start(); } });
    const tapBtn = h('button', { class: 'btn tap-btn', onclick: () => tap() }, 'Tap');
    const dots = h('div', { class: 'beat-dots', role: 'group', 'aria-label': 'Beats — tap to change accent' });
    const sweep = h('div', { class: 'sweep' }, h('div', { class: 'sweep-ball' }));
    const status = h('div', { class: 'met-status' });

    const stepBtn = (label, delta) => {
      const b = h('button', { class: 'btn round', 'aria-label': `${delta > 0 ? 'Increase' : 'Decrease'} tempo by ${Math.abs(delta)}` }, label);
      let timer = null;
      let rep = null;
      const fire = () => setBpm(m.bpm + delta);
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        commitTempo();
        fire();
        timer = setTimeout(() => (rep = setInterval(fire, 70)), 400);
      });
      const end = () => {
        clearTimeout(timer);
        clearInterval(rep);
      };
      ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, end));
      b.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fire();
        }
      });
      return b;
    };

    // Meter
    const beatsVal = h('span', { class: 'stepper-val' });
    const beatsStepper = h('div', { class: 'stepper' },
      h('button', { class: 'btn round small', 'aria-label': 'Fewer beats', onclick: () => setBeats(m.beats - 1) }, '−'),
      beatsVal,
      h('button', { class: 'btn round small', 'aria-label': 'More beats', onclick: () => setBeats(m.beats + 1) }, '+')
    );
    const noteSel = h('select', { 'aria-label': 'Beat note value' });
    [2, 4, 8, 16].forEach((v) => noteSel.append(h('option', { value: v }, String(v))));
    noteSel.addEventListener('change', () => {
      m.noteValue = +noteSel.value;
      applyDefaultAccents();
    });
    const groupInput = h('input', { type: 'text', placeholder: 'e.g. 2+2+3', 'aria-label': 'Beat grouping', class: 'group-input' });
    groupInput.addEventListener('change', () => {
      const g = parseGrouping(groupInput.value);
      if (!g || g.reduce((a, b) => a + b, 0) !== m.beats) {
        FS.toast(`Grouping must add up to ${m.beats}`);
        groupInput.value = m.grouping;
        return;
      }
      m.grouping = g.join('+');
      m.levels = levelsFromGrouping(m.beats, m.grouping);
      FS.save();
      renderAll();
    });
    const groupField = h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Grouping'), groupInput);
    // Subdivision: a menu of our own, because a <select> can't show drawings.
    const subBtn = h('button', { class: 'sub-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    const subMenu = h('div', { class: 'theme-menu sub-menu', role: 'menu', 'aria-label': 'Subdivision', hidden: true });
    for (const [id, label] of SUBDIVISIONS) {
      subMenu.append(h('button', {
        role: 'menuitemradio', class: 'theme-item', dataset: { sub: id },
        onclick: () => {
          m.subdivision = id;
          FS.save();
          renderSubdivision();
        },
      }, noteIcon(id), label));
    }
    const closeSubMenu = FS.popupMenu(subBtn, subMenu, () => subMenu.querySelector('[aria-checked="true"]'));
    subMenu.addEventListener('keydown', (e) => {
      e.stopPropagation(); // the metronome's own keys (tempo, tap) stay quiet while choosing
      if (e.key === 'Tab') {
        closeSubMenu();
        subBtn.focus(); // Tab then moves on from the button
      }
    });
    function renderSubdivision() {
      const [id, label] = SUBDIVISIONS.find((s) => s[0] === m.subdivision);
      subBtn.replaceChildren(noteIcon(id), label);
      subBtn.setAttribute('aria-label', `Subdivision: ${label}`);
      subMenu.querySelectorAll('[data-sub]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.sub === id)));
    }

    // Sound
    const soundSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Click sound' });
    for (const [id, s] of Object.entries(SOUND_SETS)) {
      soundSeg.append(h('button', { dataset: { v: id }, onclick: () => { m.sound = id; FS.save(); renderAll(); preview(); } }, s.name));
    }
    const volSlider = h('input', { type: 'range', min: 0, max: 1, step: 0.01, 'aria-label': 'Volume' });
    volSlider.addEventListener('input', () => { m.volume = +volSlider.value; FS.save(); });
    const subVolSlider = h('input', { type: 'range', min: 0, max: 1, step: 0.01, 'aria-label': 'Subdivision volume' });
    subVolSlider.addEventListener('input', () => { m.subVolume = +subVolSlider.value; FS.save(); });

    // Visual sync: shifts only the lights/sweep, never the audio. Earlier is limited by how far
    // ahead beats are scheduled (LOOKAHEAD), so the range is lopsided.
    const SYNC_MIN = -100;
    const SYNC_MAX = 300;
    const syncSlider = h('input', { type: 'range', min: SYNC_MIN, max: SYNC_MAX, step: 5, class: 'sync-slider', 'aria-label': 'Visual sync in milliseconds' });
    const syncVal = h('span', { class: 'sync-val' });
    const setSync = (v) => {
      m.syncMs = Math.min(SYNC_MAX, Math.max(SYNC_MIN, Math.round(v / 5) * 5));
      FS.save();
      renderSync();
    };
    syncSlider.addEventListener('input', () => setSync(+syncSlider.value));
    const syncStep = (label, d, aria) => h('button', { class: 'btn round small', 'aria-label': aria, onclick: () => setSync(m.syncMs + d) }, label);
    const syncReset = h('button', { class: 'btn ghost small', onclick: () => setSync(0) }, 'Reset');
    function renderSync() {
      syncSlider.value = m.syncMs;
      syncVal.textContent = m.syncMs === 0 ? 'In sync (0 ms)' : m.syncMs > 0 ? `Lights ${m.syncMs} ms later` : `Lights ${-m.syncMs} ms earlier`;
      syncReset.hidden = m.syncMs === 0;
    }

    // Trainer
    const trainerSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Trainer mode' });
    for (const [id, label] of [['off', 'Off'], ['step', 'Step'], ['ramp', 'Gradual']]) {
      trainerSeg.append(h('button', { dataset: { v: id }, onclick: () => { m.trainer.mode = id; FS.save(); restartIfRunning(); renderAll(); } }, label));
    }
    const numField = (label, key, min, max, suffix) => {
      const inp = h('input', { type: 'number', min, max, inputmode: 'numeric', 'aria-label': label });
      inp.addEventListener('change', () => {
        let v = parseInt(inp.value, 10);
        if (isNaN(v)) v = m.trainer[key];
        v = Math.min(max, Math.max(min, v));
        m.trainer[key] = v;
        inp.value = v;
        FS.save();
        renderAll();
      });
      const f = h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('span', { class: 'inline' }, inp, suffix ? h('span', { class: 'muted small' }, suffix) : null));
      f.input = inp;
      f.key = key;
      return f;
    };
    const tStart = numField('Start', 'start', MIN_BPM, MAX_BPM, 'BPM');
    const tEnd = numField('End', 'end', MIN_BPM, MAX_BPM, 'BPM');
    const tStep = numField('Change by', 'step', 1, 50, 'BPM');
    const tEvery = numField('Every', 'every', 1, 64, 'bars');
    const tRamp = numField('Over', 'rampBars', 1, 512, 'bars');
    const trainerFields = [tStart, tEnd, tStep, tEvery, tRamp];
    const progress = h('div', { class: 'progress' }, h('div', { class: 'progress-bar' }));
    const trainerStatus = h('div', { class: 'muted small trainer-status' });

    // Gap
    const gapToggle = h('input', { type: 'checkbox', role: 'switch' });
    gapToggle.addEventListener('change', () => { m.gap.on = gapToggle.checked; FS.save(); renderAll(); });
    const gapNum = (label, key) => {
      const inp = h('input', { type: 'number', min: key === 'play' ? 1 : 0, max: 32, inputmode: 'numeric', 'aria-label': label });
      inp.addEventListener('change', () => {
        let v = parseInt(inp.value, 10);
        if (isNaN(v)) v = m.gap[key];
        m.gap[key] = Math.min(32, Math.max(key === 'play' ? 1 : 0, v));
        inp.value = m.gap[key];
        FS.save();
      });
      const f = h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('span', { class: 'inline' }, inp, h('span', { class: 'muted small' }, 'bars')));
      f.input = inp;
      return f;
    };
    const gapPlay = gapNum('Play', 'play');
    const gapMute = gapNum('Then mute', 'mute');

    const field = (label, ...ctl) => h('div', { class: 'field' }, h('span', { class: 'field-label' }, label), ...ctl);

    // Click sound, volumes and visual sync live in Settings.
    FS.settingsHost('metronome').append(
      soundSeg,
      h('div', { class: 'inline wrap gap-lg' }, field('Volume', volSlider), field('Subdivision volume', subVolSlider)),
      h('div', { class: 'field sync-field' },
        h('span', { class: 'field-label' }, 'Visual sync'),
        h('div', { class: 'inline sync-row' }, syncStep('−', -5, 'Lights 5 ms earlier'), syncSlider, syncStep('+', 5, 'Lights 5 ms later')),
        h('div', { class: 'inline sync-info' }, syncVal, syncReset),
        h('p', { class: 'hint' }, 'If the clicks sound after the lights flash (common with Bluetooth speakers), move right; if before, move left.'))
    );

    // Apps only: a year of days, shaded by minutes played.
    const usageOf = (k) => (m.usage && +m.usage[k]) || 0;
    const calendar = FS.standalone
      ? FS.heatmap({
          label: 'Metronome practice calendar: minutes played per day',
          value: usageOf,
          level: (secs) => (secs >= 1800 ? 4 : secs >= 900 ? 3 : secs >= 300 ? 2 : 1),
          tip: (d, secs) => `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}: ${secs ? FS.fmtMinutes(secs) : 'not used'}`,
          summary: (keys) => {
            const days = keys.filter(usageOf);
            const total = days.reduce((a, k) => a + usageOf(k), 0);
            return days.length ? `${days.length} day${days.length === 1 ? '' : 's'} · ${FS.fmtMinutes(total)} in total` : 'Nothing yet — days you play the metronome fill a square';
          },
        })
      : null;

    // Drum timing (MIDI e-drums against the grid) — collapsed by default; see drums.js.
    const drumHost = h('div', { class: 'dt-host' });
    const drums = FS.drumTiming({
      host: drumHost,
      settings: m.drums,
      beats: () => eng.log,
      running: () => eng.running,
      audibleNow: () => audibleNow(FS.audio.ctx()),
      subdivision: () => SUB_BY_ID[m.subdivision],
    });

    panel.append(
      h('div', { class: 'met-layout' },
        h('div', { class: 'card met-main' },
          h('div', { class: 'tempo-display' }, bpmBox, h('div', { class: 'bpm-unit' }, 'BPM'), bpmMark),
          sweep,
          dots,
          h('p', { class: 'hint center' }, 'Tap a beat to cycle accent · normal · soft · mute'),
          h('div', { class: 'tempo-row' }, stepBtn('−5', -5), stepBtn('−1', -1), slider, stepBtn('+1', 1), stepBtn('+5', 5)),
          h('div', { class: 'tempo-row' }, tapBtn, startBtn),
          status,
          h('p', { class: 'hint center kbd-hint' }, 'Space start/stop · ↑/↓ or mouse wheel tempo (Shift ×5) · T tap')
        ),
        h('div', { class: 'met-side' },
          drumHost,
          h('div', { class: 'card' },
            h('h3', { class: 'section-title' }, 'Meter'),
            h('div', { class: 'inline wrap gap-lg' },
              field('Beats per bar', h('span', { class: 'inline' }, beatsStepper, h('span', { class: 'slash' }, '/'), noteSel)),
              groupField,
              field('Subdivision', h('div', { class: 'sub-picker' }, subBtn, subMenu)),
              h('button', { class: 'btn ghost small', onclick: () => applyDefaultAccents() }, 'Reset accents')
            )
          ),
          h('div', { class: 'card' },
            h('h3', { class: 'section-title' }, 'Tempo trainer'),
            trainerSeg,
            h('div', { class: 'inline wrap gap-lg trainer-fields' }, ...trainerFields),
            progress,
            trainerStatus
          ),
          h('div', { class: 'card' },
            h('div', { class: 'section-head' },
              h('h3', { class: 'section-title' }, 'Gap trainer'),
              h('label', { class: 'switch' }, gapToggle, h('span', { class: 'slider' }))
            ),
            h('p', { class: 'muted small' }, 'Mute the click for a few bars to test your internal time.'),
            h('div', { class: 'inline wrap gap-lg' }, gapPlay, gapMute)
          ),
          calendar && h('div', { class: 'card met-calendar' }, h('h3', { class: 'section-title' }, 'Practice calendar'), calendar.el)
        )
      )
    );

    slider.addEventListener('input', () => setBpm(+slider.value));

    /* ---- The big number: type, mouse wheel ---- */

    const editing = () => document.activeElement === bpmNum;
    // For controls that can be pressed without taking the focus away from the number.
    function commitTempo() {
      if (editing()) bpmNum.blur();
    }
    bpmNum.addEventListener('focus', () => bpmNum.select());
    bpmNum.addEventListener('input', () => {
      const digits = bpmNum.value.replace(/\D/g, '');
      if (digits !== bpmNum.value) bpmNum.value = digits;
    });
    bpmNum.addEventListener('blur', () => {
      const v = parseInt(bpmNum.value, 10);
      if (!isNaN(v)) setBpm(v);
      renderTempo(); // left empty (or locked meanwhile): back to the current tempo
    });
    bpmNum.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        bpmNum.blur();
      } else if (e.key === 'Escape') {
        bpmNum.value = '';
        bpmNum.blur();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const v = parseInt(bpmNum.value, 10);
        setBpm((isNaN(v) ? m.bpm : v) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1));
        bpmNum.value = m.bpm;
        bpmNum.select();
      }
    });

    bpmBox.addEventListener('click', () => {
      if (!editing()) bpmNum.focus();
    });

    // Mouse wheel: one notch = 1 BPM (Shift: 5); a touchpad's small steps are added up. Ctrl+wheel
    // stays zoom, and a page scroll that carries the pointer onto the control goes on scrolling.
    let scrolledAt = -1000;
    window.addEventListener('scroll', () => (scrolledAt = performance.now()), { passive: true });
    let wheelSum = 0;
    const onWheel = (e) => {
      if (e.ctrlKey || trainerOn() || performance.now() - scrolledAt < 200) return;
      const lines = e.deltaMode !== 0; // read before the deltas: Firefox then reports lines
      const d = -(e.deltaY || e.deltaX) * (lines ? 40 : 1); // Shift turns the wheel sideways
      if (!d) return;
      e.preventDefault();
      commitTempo();
      let steps;
      if (Math.abs(d) >= 40) {
        steps = Math.sign(d) * Math.max(1, Math.round(Math.abs(d) / 120));
        wheelSum = 0;
      } else {
        if (d * wheelSum < 0) wheelSum = 0;
        wheelSum += d;
        steps = Math.trunc(wheelSum / 40);
        wheelSum -= steps * 40;
      }
      if (steps) setBpm(m.bpm + steps * (e.shiftKey ? 5 : 1));
    };
    [bpmBox, slider].forEach((el) => el.addEventListener('wheel', onWheel, { passive: false }));

    /* ---- Actions ---- */

    function setBpm(v) {
      if (trainerOn()) return; // the tempo trainer sets the tempo; the manual one is locked
      m.bpm = clampBpm(Math.round(v));
      if (!trainerOn()) eng.liveBpm = m.bpm;
      FS.save();
      renderTempo();
    }

    function setBeats(n) {
      n = Math.min(16, Math.max(1, n));
      if (n === m.beats) return;
      m.beats = n;
      applyDefaultAccents();
    }

    function applyDefaultAccents() {
      m.grouping = defaultGrouping(m.beats, m.noteValue);
      m.levels = levelsFromGrouping(m.beats, m.grouping);
      FS.save();
      renderAll();
    }

    function cycleLevel(i) {
      fixLevels();
      m.levels[i] = (m.levels[i] + 3) % 4; // 3 → 2 → 1 → 0 → 3
      FS.save();
      renderDots();
    }

    let taps = [];
    function tap() {
      const now = performance.now();
      if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
      taps.push(now);
      if (taps.length > 8) taps.shift();
      tapBtn.classList.remove('flash');
      void tapBtn.offsetWidth;
      tapBtn.classList.add('flash');
      if (taps.length >= 2) {
        const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
        setBpm(60000 / avg);
      }
    }

    // Switching trainer mode while running restarts the trainer from the next beat without
    // stopping the click, so there is no gap or doubled click.
    function restartIfRunning() {
      if (!eng.running) return;
      eng.barsSinceStep = 0;
      eng.rampFrom = eng.count;
      eng.liveBpm = trainerOn() ? clampBpm(m.trainer.start) : m.bpm;
    }

    function preview() {
      if (eng.running) return; // you'll hear the new sound on the next beat
      FS.audio.loadSamples().then(() => {
        const ctx = FS.audio.ctx();
        FS.audio.playSample(SOUND_SETS[m.sound].accent, ctx.currentTime + 0.02, m.volume);
      });
    }

    /* ---- Rendering ---- */

    function renderTempo() {
      // Trainer running: the tempo being heard (scheduling runs ahead of the audio).
      const shown = !trainerOn() ? m.bpm : eng.running ? (eng.current ? eng.current.bpm : eng.liveBpm) : m.trainer.start;
      showBpm(shown);
      slider.value = m.bpm;
      const locked = trainerOn();
      bpmBox.classList.toggle('locked', locked);
      [slider, bpmNum].forEach((el) => (el.disabled = locked));
      slider.parentElement.classList.toggle('locked', locked);
    }

    function renderDots() {
      fixLevels();
      if (dots.children.length !== m.beats) {
        dots.innerHTML = '';
        for (let i = 0; i < m.beats; i++) {
          dots.append(h('button', { class: 'beat-dot', dataset: { i }, onclick: () => cycleLevel(i) }, h('span', null, String(i + 1))));
        }
      }
      [...dots.children].forEach((d, i) => {
        d.dataset.level = m.levels[i];
        d.setAttribute('aria-label', `Beat ${i + 1}: ${LEVEL_NAMES[m.levels[i]]}`);
      });
    }

    function renderRunning() {
      startBtn.innerHTML = eng.running ? '■ Stop' : '▶ Start';
      startBtn.classList.toggle('running', eng.running);
      renderTempo();
      renderStatus();
    }

    function renderStatus() {
      if (!eng.running || !eng.current) {
        status.textContent = eng.running ? 'Starting…' : 'Stopped';
        return;
      }
      const c = eng.current;
      const ctx = FS.audio.ctx();
      const el = Math.max(0, ctx.currentTime - eng.startTime);
      const mm = Math.floor(el / 60);
      const ss = String(Math.floor(el % 60)).padStart(2, '0');
      setText(status, `Bar ${c.bar + 1} · Beat ${c.beat + 1} · ${mm}:${ss}${c.silent ? ' · (muted)' : ''}`);
    }

    function renderTrainer() {
      const tr = m.trainer;
      trainerSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === tr.mode));
      trainerFields.forEach((f) => {
        f.input.value = tr[f.key];
        const show = tr.mode !== 'off' && (f === tStep || f === tEvery ? tr.mode === 'step' : f === tRamp ? tr.mode === 'ramp' : true);
        f.hidden = !show;
      });
      progress.hidden = tr.mode === 'off';
      trainerStatus.hidden = tr.mode === 'off';
      updateTrainerProgress();
    }

    function updateTrainerProgress() {
      const tr = m.trainer;
      if (tr.mode === 'off') return;
      const cur = eng.running ? eng.liveBpm : tr.start;
      const span = tr.end - tr.start;
      const p = span === 0 ? 1 : Math.min(1, Math.max(0, (cur - tr.start) / span));
      progress.firstChild.style.width = `${p * 100}%`;
      const dir = '→';
      if (tr.mode === 'step') {
        trainerStatus.textContent = eng.running
          ? `${Math.round(cur)} BPM ${dir} ${tr.end} · ${p >= 1 ? 'target reached' : `next change in ${Math.max(1, tr.every) - eng.barsSinceStep} bar(s)`}`
          : `${tr.start} ${dir} ${tr.end} BPM, ${span >= 0 ? '+' : '−'}${tr.step} every ${tr.every} bar(s)`;
      } else {
        trainerStatus.textContent = eng.running
          ? `${cur.toFixed(1)} BPM ${dir} ${tr.end} · ${Math.round(p * 100)}%`
          : `${tr.start} ${dir} ${tr.end} BPM smoothly over ${tr.rampBars} bars`;
      }
    }

    function renderAll() {
      fixLevels();
      beatsVal.textContent = m.beats;
      noteSel.value = m.noteValue;
      groupField.hidden = m.noteValue < 8;
      groupInput.value = m.grouping;
      renderSubdivision();
      soundSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === m.sound));
      volSlider.value = m.volume;
      subVolSlider.value = m.subVolume;
      renderSync();
      gapToggle.checked = m.gap.on;
      gapPlay.input.value = m.gap.play;
      gapMute.input.value = m.gap.mute;
      [gapPlay, gapMute].forEach((f) => f.classList.toggle('disabled', !m.gap.on));
      renderDots();
      renderTrainer();
      renderRunning();
    }

    function resetVisuals() {
      [...dots.children].forEach((d) => d.classList.remove('on'));
      sweep.firstChild.style.transform = 'translateX(0)';
      sweep.classList.remove('silent');
    }

    // Writing unchanged text still costs a re-layout in some browsers.
    function setText(el, v) {
      v = String(v);
      if (el.textContent !== v) el.textContent = v;
    }

    function showBpm(bpm) {
      const v = String(Math.round(bpm));
      if (!editing() && bpmNum.value !== v) bpmNum.value = v;
      setText(bpmMark, tempoMarking(bpm));
    }

    let lastStatus = 0;
    function draw() {
      if (!eng.running) return;
      const ctx = FS.audio.ctx();
      const now = audibleNow(ctx) - m.syncMs / 1000; // the user's visual sync offset
      let changed = false;
      while (eng.queue.length && eng.queue[0].time <= now) {
        eng.current = eng.queue.shift();
        changed = true;
      }
      const c = eng.current;
      if (c) {
        if (changed) {
          [...dots.children].forEach((d, i) => d.classList.toggle('on', i === c.beat));
          sweep.classList.toggle('silent', c.silent);
          // Only the tempo trainer changes tempo by itself; follow it as the beats are heard.
          // Otherwise the display shows the chosen tempo — beats queued before a ± tap still
          // carry the old tempo and would flash it back for a moment.
          if (trainerOn()) {
            showBpm(c.bpm);
          }
          // Alternate between two identical animations to restart the pulse without
          // forcing a layout on every beat.
          const pulse = dots.children[c.beat];
          if (pulse) {
            const cls = c.n % 2 ? 'hit-a' : 'hit-b';
            pulse.classList.remove('hit-a', 'hit-b');
            pulse.classList.add(cls);
          }
          updateTrainerProgress();
        }
        const phase = Math.min(1, Math.max(0, (now - c.time) / c.dur));
        const eased = (1 - Math.cos(Math.PI * phase)) / 2;
        const pos = c.n % 2 === 0 ? eased : 1 - eased;
        const w = sweep.clientWidth - sweep.firstChild.clientWidth;
        sweep.firstChild.style.transform = `translateX(${pos * w}px)`;
      }
      if (performance.now() - lastStatus > 200) {
        lastStatus = performance.now();
        renderStatus();
      }
      requestAnimationFrame(draw);
    }

    /* ---- Keyboard ---- */
    document.addEventListener('keydown', (e) => {
      // defaultPrevented: the tabs or the theme menu already used this key.
      if (FS.settings.tab !== 'metronome' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (['input', 'select', 'textarea'].includes(tag) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (tag === 'button' && (e.code === 'Space' || e.key === 'Enter')) return; // let the focused button handle it
      if (e.code === 'Space') {
        e.preventDefault();
        eng.running ? stop() : start();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        setBpm(m.bpm + (e.shiftKey ? 5 : 1));
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        setBpm(m.bpm - (e.shiftKey ? 5 : 1));
      } else if (e.key === 't' || e.key === 'T') {
        tap();
      }
    });

    renderAll();
    FS.metronome = { start, stop, engine: eng, drums };
  };

  // Exposed for tests.
  FS.metronomeHelpers = { defaultGrouping, levelsFromGrouping, parseGrouping, tempoMarking };
})();
