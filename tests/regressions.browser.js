// Regression tests for bugs found by reading the code (races, keyboard handling, imports while
// playing, enharmonic names, DST). Each case gets its own page; they run at the same time.
//
// Run with: node tests/regressions.browser.js   (needs Playwright + Chromium, like smoke.browser.js)
'use strict';
const fs = require('fs');
const path = require('path');

let chromium;
for (const m of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/node22/lib/node_modules/playwright'].filter(Boolean)) {
  try {
    ({ chromium } = require(m));
    break;
  } catch (e) {
    /* try next */
  }
}
if (!chromium) {
  console.error('Playwright not found. Set PLAYWRIGHT_MODULE to the playwright package path.');
  process.exit(2);
}
const executablePath = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const url = 'file://' + path.resolve(__dirname, '..', 'index.html');

const failures = [];
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(actual)}`);
  if (!ok) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};

// name → { tab, init (runs before the app's scripts), saved (settings merged over the defaults), context, run(page) }
const cases = {
  // Two quick starts (or a stop) while start() was still waiting left two click tracks / the Android service on.
  'metronome start': {
    tab: 'metronome',
    init: () => {
      const locks = (window.locks = { held: 0, asked: 0 });
      const wakeLock = {
        request: async () => {
          locks.asked++;
          await new Promise((r) => setTimeout(r, 200));
          locks.held++;
          return { release: async () => { locks.held--; } };
        },
      };
      Object.defineProperty(navigator, 'wakeLock', { value: wakeLock, configurable: true });
    },
    run: async (page) => {
      const r = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const events = [];
        FS.on('metronome:running', (on) => events.push(on));
        FS.metronome.start();
        await wait(60); // still waiting for the wake lock
        FS.metronome.stop();
        await wait(400);
        const quick = { events: events.slice(), held: window.locks.held };
        const times = [];
        const play = FS.audio.playBuffer;
        FS.audio.playBuffer = (b, when) => (times.push(when.toFixed(3)), play(b, when));
        FS.metronome.start();
        FS.metronome.start();
        await wait(1500);
        const beats = times.length;
        const span = FS.metronome.engine.count;
        // The browser drops the lock when the page is hidden: it is asked for again on return.
        window.locks.asked = 0;
        document.dispatchEvent(new Event('visibilitychange'));
        await wait(300);
        const again = window.locks.asked;
        FS.metronome.stop();
        await wait(300);
        return { quick, doubled: beats !== span, again, held: window.locks.held };
      });
      check('metronome: stop right after start ends as stopped', r.quick.events, [true, false]);
      check('metronome: stop right after start keeps no wake lock', r.quick.held, 0);
      check('metronome: two quick starts play one click track', r.doubled, false);
      check('metronome: wake lock renewed when the page comes back', r.again, 1);
      check('metronome: wake lock released on stop', r.held, 0);
    },
  },

  // Arrow keys used by the tabs or the theme menu also changed the tempo.
  'metronome keys': {
    tab: 'tuner',
    run: async (page) => {
      const bpm = () => page.evaluate(() => FS.settings.metronome.bpm);
      await page.focus('#tab-tuner');
      await page.keyboard.press('ArrowRight');
      check('keys: arrowing to the Metronome tab keeps the tempo', [await page.evaluate(() => FS.settings.tab), await bpm()], ['metronome', 100]);
      await page.click('#theme-btn');
      await page.keyboard.press('ArrowDown');
      check('keys: arrows in the theme menu keep the tempo', await bpm(), 100);
      await page.keyboard.press('Escape');
      await page.click('#settings-btn');
      await page.evaluate(() => document.activeElement.blur());
      await page.keyboard.press('ArrowUp');
      check('keys: the tempo is left alone behind the Settings dialog', await bpm(), 100);
      await page.click('#settings-dialog .settings-head .icon-btn');
      await page.evaluate(() => document.activeElement.blur());
      await page.keyboard.press('ArrowUp');
      check('keys: arrows still change the tempo', await bpm(), 101);
      await page.click('#panel-metronome .seg button[data-v="step"]');
      await page.click('#panel-metronome [aria-label="Increase tempo by 5"]');
      check('tempo trainer: ± does not change the hidden manual tempo', await bpm(), 101);
    },
  },

  // The big number: type into it, mouse wheel (also on the slider).
  'metronome tempo': {
    tab: 'metronome',
    run: async (page) => {
      const bpm = () => page.evaluate(() => FS.settings.metronome.bpm);
      const shown = () => page.evaluate(() => +document.querySelector('.bpm-num').value);
      const focused = () => page.evaluate(() => document.activeElement.className);
      const middle = async (sel) => {
        const b = await page.locator(sel).boundingBox();
        return [b.x + b.width / 2, b.y + b.height / 2];
      };
      const [x, y] = await middle('.bpm-box');
      await page.mouse.click(x, y);
      check('tempo: a click opens the number for typing', await focused(), 'bpm-num');
      await page.keyboard.press('Delete');
      await page.keyboard.type('1x37');
      check('tempo: nothing changes while typing', await bpm(), 100);
      await page.keyboard.press('Enter');
      check('tempo: typed and applied with Enter', [await bpm(), await shown(), await focused()], [137, 137, '']);
      await page.mouse.click(x, y);
      await page.keyboard.type('90');
      await page.keyboard.press('Escape');
      check('tempo: Escape keeps the old one', [await bpm(), await shown()], [137, 137]);
      await page.mouse.click(x, y);
      await page.keyboard.type('999');
      await page.click('#panel-metronome [aria-label="Decrease tempo by 5"]');
      check('tempo: limited to 300, and applied before the −5 button', [await bpm(), await shown()], [295, 295]);
      await page.mouse.click(x, y);
      await page.keyboard.type('100');
      await page.keyboard.press('Enter');

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 40, { steps: 5 });
      await page.mouse.up();
      check('tempo: dragging does nothing', [await bpm(), await shown()], [100, 100]);
      await page.evaluate(() => document.activeElement.blur());
      check('tempo: text cursor over the number', await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]), 'text');

      await page.mouse.move(x, y);
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(80);
      check('tempo: wheel up adds 1', await bpm(), 101);
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 10);
      await page.waitForTimeout(80);
      check('tempo: small touchpad steps add up', await bpm(), 100);
      await page.keyboard.down('Shift');
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(80);
      await page.keyboard.up('Shift');
      check('tempo: Shift+wheel adds 5', await bpm(), 105);
      await page.mouse.move(...(await middle('.bpm-slider')));
      await page.mouse.wheel(0, 120);
      await page.waitForTimeout(80);
      check('tempo: wheel on the slider', [await bpm(), await page.evaluate(() => +document.querySelector('.bpm-slider').value)], [104, 104]);
      check('tempo: the wheel did not scroll the page', await page.evaluate(() => window.scrollY), 0);

      await page.click('#panel-metronome .seg button[data-v="step"]');
      await page.mouse.click(x, y);
      await page.mouse.wheel(0, -120);
      await page.waitForTimeout(80);
      check('tempo: locked while the tempo trainer is on', [await bpm(), await focused() === 'bpm-num'], [104, false]);
    },
  },

  // On a phone: a tap opens it; a swipe over it scrolls the page and never changes the tempo.
  'metronome tempo touch': {
    tab: 'metronome',
    context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    run: async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y })) });
      const middle = async () => {
        const b = await page.locator('.bpm-box').boundingBox();
        return [b.x + b.width / 2, b.y + b.height / 2];
      };
      const state = () => page.evaluate(() => [FS.settings.metronome.bpm, FS.settings.tab, window.scrollY > 0, document.activeElement.className]);
      let [x, y] = await middle();
      await touch('touchStart', [[x, y]]);
      for (let i = 1; i <= 10; i++) await touch('touchMove', [[x, y - i * 8]]);
      await touch('touchEnd', []);
      await page.waitForTimeout(300);
      check('tempo touch: a swipe scrolls the page, not the tempo', await state(), [100, 'metronome', true, '']);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(100);
      [x, y] = await middle();
      await page.touchscreen.tap(x, y);
      check('tempo touch: a tap opens it', (await state())[3], 'bpm-num');
    },
  },

  // The subdivision menu (our own, not a <select>): keyboard use must not reach the metronome's keys.
  'metronome subdivision menu': {
    tab: 'metronome',
    run: async (page) => {
      const state = () => page.evaluate(() => [FS.settings.metronome.subdivision, document.querySelector('.sub-menu').hidden, FS.settings.metronome.bpm, document.activeElement.className]);
      await page.focus('.sub-btn');
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      check('subdivision menu: chosen by keyboard', await state(), ['trip', true, 100, 'sub-btn']);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      check('subdivision menu: Escape keeps the choice', await state(), ['trip', true, 100, 'sub-btn']);
      await page.click('.sub-btn');
      await page.click('.bpm-mark');
      check('subdivision menu: closes on a click elsewhere', (await state())[1], true);
    },
  },

  'trainer keys': {
    tab: 'trainer',
    run: async (page) => {
      const answered = () => page.evaluate(() => Object.keys(FS.settings.trainer.stats.notes).length);
      await page.click('#settings-btn');
      await page.keyboard.press('c');
      check('trainer: letters behind the Settings dialog do not answer', await answered(), 0);
      await page.click('#settings-dialog .settings-head .icon-btn');
      await page.keyboard.press('c');
      check('trainer: letters answer', await answered(), 1);
    },
  },

  // In the apps the practice-time save on page hide overwrote the backup just imported.
  'import while playing': {
    tab: 'metronome',
    init: () => { window.fbDesktop = {}; },
    run: async (page) => {
      await page.click('#panel-metronome .start-btn');
      await page.waitForTimeout(1300);
      await page.evaluate(() => {
        const data = JSON.parse(JSON.stringify(FS.exportData()));
        data.settings.metronome.bpm = 177;
        FS.importData(data);
        location.reload();
      });
      await page.waitForTimeout(600);
      check('import while the metronome plays is kept', await page.evaluate(() => FS.settings.metronome.bpm), 177);
    },
  },

  // The parent key was always spelled F♯, even for E♭ minor (6 flats).
  'circle names': {
    tab: 'circle',
    run: async (page) => {
      const read = () => page.$$eval('#panel-circle .kv strong', (els) => els.map((e) => e.textContent));
      const pick = async (pc, mode) => {
        await page.click(`#panel-circle .root-pills [data-pc="${pc}"]`);
        await page.click(`#panel-circle .pills [data-i="${mode}"]`);
        return read();
      };
      check('circle: E♭ minor', await pick(3, 5), ['B♭ E♭ A♭ D♭ G♭ C♭', 'G♭ major · E♭ minor', 'C♭ (IV) · D♭ (V) of G♭']);
      check('circle: E♭ minor signature', await page.textContent('#panel-circle .cof-sigtext'), '6♭');
      check('circle: F♯ major', await pick(6, 0), ['F♯ C♯ G♯ D♯ A♯ E♯', 'F♯ major · D♯ minor', 'B (IV) · C♯ (V) of F♯']);
      check('circle: D♭ major', await pick(1, 0), ['B♭ E♭ A♭ D♭ G♭', 'D♭ major · B♭ minor', 'G♭ (IV) · A♭ (V) of D♭']);
      check('circle: C major', await pick(0, 0), ['No sharps or flats', 'C major · A minor', 'F (IV) · G (V) of C']);
      // Every key and mode: the key signature has as many accidentals as the wheel says.
      const odd = await page.evaluate(() => {
        const out = [];
        for (let pc = 0; pc < 12; pc++) for (let m = 0; m < 7; m++) {
          document.querySelector(`#panel-circle .root-pills [data-pc="${pc}"]`).click();
          document.querySelector(`#panel-circle .pills [data-i="${m}"]`).click();
          const sig = document.querySelector('#panel-circle .kv strong').textContent;
          const n = sig.startsWith('No') ? 0 : sig.split(' ').length;
          const wheel = parseInt(document.querySelector('#panel-circle .cof-sigtext').textContent, 10) || 0;
          if (n !== wheel || /♯♯|♭♭/.test(sig)) out.push(`${pc}:${m} ${sig} / ${wheel}`);
        }
        return out;
      });
      check('circle: signatures agree with the wheel in every key and mode', odd, []);
    },
  },

  // A custom chord above the last fret drew its dots at NaN after choosing fewer frets.
  'chord frets': {
    tab: 'chords',
    saved: { fretboard: { frets: 24 }, chords: { custom: [-1, -1, -1, 24, 24, 24] } },
    run: async (page) => {
      await page.evaluate(() => { FS.settings.fretboard.frets = 21; FS.emit('fretboard'); });
      const r = await page.evaluate(() => ({ nan: /NaN|undefined/.test(document.querySelector('#panel-chords .fretboard').outerHTML), custom: FS.settings.chords.custom, title: document.querySelector('#panel-chords .hero-title').textContent }));
      check('chords: no dots beyond the last fret', [r.nan, r.custom], [false, null]);
      check('chords: a named chord is shown again', /Unknown/.test(r.title), false);
    },
  },

  // C6 and Am7 share their notes: the name picked by long-press was replaced at the next launch.
  'arpeggio name': {
    tab: 'arpeggios',
    // C E G A with C lowest, read as Am7
    saved: { arpeggios: { root: 9, chordId: 'm7', custom: [[1, 3], [2, 2], [3, 0], [3, 2]] } },
    run: async (page) => {
      check('arpeggios: the chosen name survives a restart', await page.textContent('#panel-arpeggios .hero-title'), 'Am7 arpeggio');
      check('arpeggios: no "Matched" message at launch', /Matched/.test(await page.textContent('#toast')), false);
      // Notes that match nothing: the tab's tooltip still names each of them, none marked as the root.
      await page.evaluate(() => document.querySelector('#panel-arpeggios .clear-btn').click());
      for (const f of [1, 2, 3, 4]) {
        await page.evaluate((f) => document.querySelector(`#panel-arpeggios .cell[data-s="0"][data-f="${f}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true })), f);
      }
      check('arpeggios: unknown notes are named', await page.getAttribute('#panel-arpeggios .tab-host', 'title'), 'Notes: F F♯ G G♯ G F♯ F');
      check('arpeggios: unknown notes have no root', await page.$$eval('#panel-arpeggios .tab-note.root', (e) => e.length), 0);
    },
  },

  // Changing the arpeggio while it played kept playing the old one and lit the wrong notes.
  'arpeggio change': {
    tab: 'arpeggios',
    run: async (page) => {
      const r = await page.evaluate(async () => {
        const stops = [];
        const stop = FS.audio.stopNote;
        FS.audio.stopNote = (n) => (stops.push(n), stop(n));
        document.querySelector('.now-bar.show .nb-action').click();
        await new Promise((r) => setTimeout(r, 300));
        const lit = document.querySelectorAll('#panel-arpeggios .tab-note.on').length;
        document.querySelector('#panel-arpeggios .root-pills [data-pc="7"]').click();
        await new Promise((r) => setTimeout(r, 500));
        return { lit, stopped: stops.length > 0, after: document.querySelectorAll('#panel-arpeggios .tab-note.on').length };
      });
      check('arpeggios: a new arpeggio ends the one playing', r, { lit: 1, stopped: true, after: 0 });
    },
  },

  // 25-hour day: one day showed twice in "Last 7 days" and another was missing.
  'trainer DST': {
    tab: 'trainer',
    context: { timezoneId: 'America/New_York' },
    clock: '2026-11-02T23:30:00-05:00',
    run: async (page) => {
      const days = await page.$$eval('#panel-trainer .tr-day-label', (e) => e.map((x) => x.textContent));
      check('trainer: seven different days after a clock change', days, ['Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon']);
    },
  },

  // The microphone could be opened twice, or after leaving the tab, and then stayed on.
  'tuner start': {
    tab: 'tuner',
    init: () => {
      window.mics = { opened: 0, live: 0 };
      navigator.mediaDevices.getUserMedia = async () => {
        await new Promise((r) => setTimeout(r, 200));
        window.mics.opened++;
        const stream = new AudioContext().createMediaStreamDestination().stream;
        window.mics.live++;
        for (const tr of stream.getTracks()) {
          const stop = tr.stop.bind(tr);
          tr.stop = () => (window.mics.live--, stop());
        }
        return stream;
      };
    },
    run: async (page) => {
      const r = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const btn = document.querySelector('.tn-start');
        const out = {};
        btn.click();
        btn.click();
        await wait(500);
        out.opened = window.mics.opened;
        out.status = document.querySelector('.tn-status').textContent;
        btn.click();
        await wait(100);
        out.afterStop = window.mics.live;
        btn.click();
        FS.showTab('scales'); // while the permission question is open
        await wait(500);
        out.afterLeaving = window.mics.live;
        FS.showTab('tuner');
        out.label = btn.textContent;
        btn.click();
        await wait(400);
        out.restart = window.mics.live;
        return out;
      });
      check('tuner: a double tap opens one microphone', r.opened, 1);
      check('tuner: asks for a note once it listens', r.status, 'Play a note');
      check('tuner: stop releases the microphone', r.afterStop, 0);
      check('tuner: leaving during the permission question releases it', [r.afterLeaving, r.label], [0, 'Start tuner']);
      check('tuner: starts again afterwards', r.restart, 1);
    },
  },

  // A damaged custom tuning (hand-edited or half-synced file) stopped the app from starting.
  'bad tuning': {
    tab: 'scales',
    saved: { fretboard: { customTunings: [null, { id: 'custom-1', strings: 6, name: 'X' }, { id: 'custom-2', strings: 4, name: 'Mine', notes: [28, 33, 38, 43] }] } },
    run: async (page) => {
      check('store: damaged custom tunings dropped, good ones kept', await page.evaluate(() => FS.settings.fretboard.customTunings.map((t) => t.id)), ['custom-2']);
      check('store: the app starts', await page.$$eval('#panel-scales .note', (e) => e.length > 0), true);
    },
  },
};

(async () => {
  const browser = await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required'] });
  await Promise.all(Object.entries(cases).map(async ([name, c]) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', ...c.context });
    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => failures.push(`[${name}] page error: ${e.message}`));
      if (c.clock) await page.clock.setFixedTime(new Date(c.clock));
      if (c.init) await page.addInitScript(c.init);
      if (c.saved) {
        await page.addInitScript((s) => {
          if (sessionStorage.getItem('seeded')) return;
          sessionStorage.setItem('seeded', '1');
          localStorage.setItem('fretbored:v1', JSON.stringify(s));
        }, c.saved);
      }
      await page.goto(`${url}#${c.tab}`);
      await page.waitForTimeout(400);
      await c.run(page);
    } catch (e) {
      console.log(`FAIL [${name}] ${e.message.split('\n')[0]}`);
      failures.push(`[${name}] ${e.message.split('\n')[0]}`);
    }
    await ctx.close();
  }));
  await browser.close();
  if (failures.length) {
    console.error(`\n${failures.length} failure(s):\n` + failures.join('\n'));
    process.exit(1);
  }
  console.log('\nRegression tests passed');
})();
