// Browser smoke test: loads the app from file:// in headless Chromium (desktop + phone sizes),
// exercises every tab and fails on any page error or wrong result.
//
// Run with: node tests/smoke.browser.js [screenshot-dir]
// Needs Playwright + Chromium. In Claude Code cloud sessions both are pre-installed; elsewhere set
// PLAYWRIGHT_MODULE (path to the playwright package) and CHROMIUM_PATH if they aren't found.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/node22/lib/node_modules/playwright'].filter(Boolean);
  for (const c of candidates) {
    try {
      return require(c);
    } catch (e) {
      /* try the next one */
    }
  }
  console.error('Playwright not found. Set PLAYWRIGHT_MODULE to the playwright package path.');
  process.exit(2);
}

const { chromium } = loadPlaywright();
const executablePath = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const url = 'file://' + path.resolve(__dirname, '..', 'index.html');
const shots = process.argv[2];

// A guitar-like A2 tone 8 cents sharp, used as a fake microphone for the tuner.
function writeToneWav(file, freq) {
  const sr = 48000;
  const n = sr * 4;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    let v = 0;
    [1, 0.6, 0.4, 0.25, 0.15].forEach((a, k) => (v += a * Math.sin(2 * Math.PI * freq * (k + 1) * (i / sr) + 0.3 * k)));
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * 0.18)) * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}

const failures = [];
const check = (label, actual, expected) => {
  const ok = expected instanceof RegExp ? expected.test(actual) : actual === expected;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${actual}`);
  if (!ok) failures.push(`${label}: expected ${expected}, got ${actual}`);
};

// Settings (gear in the header): one dialog holds the guitar settings and the tabs' moved options.
function settingsHelpers(page) {
  const openSettings = async () => {
    await page.click('#settings-btn');
    await page.waitForSelector('#settings-dialog[open]', { state: 'attached' });
  };
  const closeSettings = async () => {
    await page.click('#settings-dialog .settings-head .icon-btn');
    await page.waitForSelector('#settings-dialog:not([open])', { state: 'attached' });
  };
  const inSettings = async (fn) => {
    await openSettings();
    await fn();
    await closeSettings();
  };
  return { openSettings, closeSettings, inSettings };
}

(async () => {
  const wav = path.join(os.tmpdir(), `fretbored-a2-plus8-${process.pid}.wav`);
  writeToneWav(wav, 110 * Math.pow(2, 8 / 1200));
  const browser = await chromium.launch({
    executablePath,
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
  });

  for (const [name, viewport] of [['desktop', { width: 1366, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport, hasTouch: name === 'phone', permissions: ['microphone'] });
    // A fake e-drum module for the metronome's drum timing (Web MIDI).
    await ctx.addInitScript(() => {
      const input = { id: 'td', name: 'Fake Kit', state: 'connected', onmidimessage: null };
      window.__midi = input;
      // Starts unplugged; __midiPlug() connects it and fires statechange like a real hot-plug.
      const access = { inputs: new Map(), onstatechange: null };
      window.__midiPlug = () => { access.inputs.set('td', input); access.onstatechange && access.onstatechange({ port: input }); };
      navigator.requestMIDIAccess = () => ((window.__midiAsked = (window.__midiAsked || 0) + 1), Promise.resolve(access));
    });
    const page = await ctx.newPage();
    const { openSettings, closeSettings, inSettings } = settingsHelpers(page);
    page.on('pageerror', (e) => failures.push(`[${name}] page error: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && failures.push(`[${name}] console error: ${m.text()}`));
    // Phones choose tabs from the menu under the header's tool button.
    const goTab = async (tab) => {
      if (name === 'phone') await page.click('#tool-btn');
      await page.click(`#tab-${tab}`);
    };
    const shot = async (n) => shots && page.screenshot({ path: path.join(shots, `${name}-${n}.png`), fullPage: true });
    await page.goto(url + '#scales');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForTimeout(400);
    const P = `[${name}]`;

    // Layout: tab order, and the fretboard is the first section wherever it appears.
    check(`${P} tab order`, await page.$$eval('[role="tab"]', (t) => t.map((x) => x.dataset.tab).join(' ')), 'scales chords arpeggios circle trainer tuner metronome');
    for (const tab of ['scales', 'chords', 'arpeggios', 'trainer']) {
      await goTab(tab);
      await page.waitForTimeout(150);
      check(`${P} ${tab}: fretboard is the first section`, String(await page.$eval(`#panel-${tab}`, (p) => p.firstElementChild.classList.contains('board-card'))), 'true');
    }
    // Desktop only: the fretboard sticks under the top bar with the play bar right under it; phones keep the
    // bar pinned to the bottom of the screen and the board scrolls with the page.
    for (const tab of ['scales', 'chords', 'arpeggios', 'trainer']) {
      await goTab(tab);
      await page.waitForTimeout(150);
      await page.evaluate(() => window.scrollTo(0, 400));
      await page.waitForTimeout(150);
      const r = await page.evaluate((tab) => {
        const p = document.getElementById(`panel-${tab}`);
        const board = p.querySelector('.board-card').getBoundingClientRect();
        const topbar = document.querySelector('.topbar').getBoundingClientRect().bottom;
        const bar = document.querySelector('.now-bar.show');
        const b = bar && bar.getBoundingClientRect();
        return {
          pinned: Math.round(board.top - topbar) === 10,
          bar: !b ? 'none' : Math.round(b.top - board.bottom) === 10 ? 'under board' : Math.round(b.bottom) === innerHeight ? 'bottom' : `at ${Math.round(b.top)}`,
        };
      }, tab);
      const want = name === 'desktop'
        ? { pinned: true, bar: tab === 'trainer' ? 'none' : 'under board' }
        : { pinned: false, bar: tab === 'trainer' ? 'none' : 'bottom' };
      check(`${P} ${tab}: board pinned / play bar placement when scrolled`, JSON.stringify(r), JSON.stringify(want));
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await goTab('scales');
    await page.waitForTimeout(150);

    // App colour themes: header palette menu, remembered; Dark stays the default.
    check(`${P} default theme`, await page.$eval('html', (e) => e.dataset.theme), 'dark');
    for (const th of ['light', 'amoled', 'dracula', 'solarized', 'tokyonight', 'latte', 'frappe', 'macchiato', 'mocha', 'dark']) {
      await page.click('#theme-btn');
      await page.click(`#theme-menu [data-id="${th}"]`);
      await page.waitForTimeout(100);
      check(`${P} theme ${th} applied`, await page.$eval('html', (e) => e.dataset.theme), th);
      check(`${P} theme menu closes`, String(await page.$eval('#theme-menu', (m) => m.hidden)), 'true');
      if (th !== 'dark') await shot(`theme-${th}`);
    }
    // Note dots take their colours from the app theme (no separate dot-colour picker); in the default
    // Ring style that colour is the ring (stroke).
    const rootFill = () => page.$eval('#panel-scales .fretboard .note.root .dot', (c) => getComputedStyle(c).stroke);
    check(`${P} dark theme root dot colour`, await rootFill(), 'rgb(255, 122, 89)');
    check(`${P} no dot-colour picker`, String(await page.$$eval('#settings-dialog .swatch', (s) => s.length)), '0');
    await page.click('#theme-btn');
    await page.click('#theme-menu [data-id="dracula"]');
    await page.waitForTimeout(300);
    check(`${P} dracula theme root dot colour`, await rootFill(), 'rgb(255, 121, 198)');
    await page.reload();
    await page.waitForTimeout(300);
    check(`${P} theme remembered`, await page.$eval('html', (e) => e.dataset.theme), 'dracula');
    await page.click('#theme-btn');
    await page.click('#theme-menu [data-id="dark"]');
    await page.waitForTimeout(100);

    // App styles (palette menu, beside the colour themes): Ring is the default; each one applies
    // and is remembered; Ring draws dark dots with a ring in the theme's colour.
    check(`${P} default style`, await page.$eval('html', (e) => e.dataset.style), 'ring');
    check(`${P} style menu items`, (await page.$$eval('#theme-menu [data-style]', (b) => b.map((x) => x.dataset.style))).join(' '), 'ring classic halo');
    for (const st of ['classic', 'halo']) {
      await page.click('#theme-btn');
      await page.click(`#theme-menu [data-style="${st}"]`);
      await page.waitForTimeout(100);
      check(`${P} style ${st} applied`, await page.$eval('html', (e) => e.dataset.style), st);
      check(`${P} style ${st} checked in menu`, await page.$eval(`#theme-menu [data-style="${st}"]`, (b) => b.getAttribute('aria-checked')), 'true');
      await shot(`style-${st}`);
      if (st === 'halo') check(`${P} target style rings every note`, String(await page.$$eval('#panel-scales .fretboard .note:not(.faint) .halo', (h) => h.every((x) => getComputedStyle(x).display !== 'none'))), 'true');
    }
    await page.click('#theme-btn');
    await page.click('#theme-menu [data-style="ring"]');
    await page.waitForTimeout(300);
    check(`${P} ring style: root ring in theme colour`, await page.$eval('#panel-scales .fretboard .note.root .dot', (c) => getComputedStyle(c).stroke), 'rgb(255, 122, 89)');
    check(`${P} ring style: dark fill`, await page.$eval('#panel-scales .fretboard .note.root .dot', (c) => getComputedStyle(c).fill), 'rgb(14, 16, 20)');
    check(`${P} ring style: theme still dark`, await page.$eval('html', (e) => e.dataset.theme), 'dark');
    await page.reload();
    await page.waitForTimeout(300);
    check(`${P} style remembered`, await page.$eval('html', (e) => e.dataset.style), 'ring');
    // A removed style (e.g. Pixel) saved in storage falls back to Ring.
    await page.evaluate(() => { FS.settings.style = 'pixel'; FS.save(); });
    await page.waitForTimeout(300);
    await page.reload();
    await page.waitForTimeout(300);
    check(`${P} removed style falls back to ring`, await page.$eval('html', (e) => e.dataset.style), 'ring');

    // Settings: the guitar settings left the tabs and live in the gear's dialog (built from every tab).
    check(`${P} no guitar settings on the tabs`, String(await page.$$eval('.panel .seg[aria-label="Guitar tone"]', (x) => x.length)), '0');
    await openSettings();
    check(`${P} settings sections`, await page.$$eval('#settings-dialog .settings-section h3', (h) => h.map((x) => x.textContent).join(' | ')), 'Guitar | Arpeggios | Trainer | Metronome sound | Backup');
    check(`${P} settings: tuning shown`, (await page.$eval('#settings-dialog select[aria-label="Tuning"]', (x) => x.selectedOptions[0].textContent)).trim(), /^Standard — /);
    // About, from the bottom of Settings: Lunar Magma's logo is there, and closing it returns to Settings.
    check(`${P} no links or About in the header and footer`, String(await page.$$eval('.footer a, .footer button, header a[href*="github"]', (x) => x.length)), '0');
    check(`${P} About is last in Settings`, await page.$eval('#settings-dialog .settings-body', (b) => b.lastElementChild.textContent), 'About Fretbored');
    await page.click('#about-btn');
    check(`${P} about dialog: logo`, await page.getAttribute('#about-dialog[open] svg.lunar-magma', 'aria-label'), 'Lunar Magma');
    await page.click('#about-dialog .settings-head .icon-btn');
    check(`${P} about dialog closes`, String(await page.$eval('#about-dialog', (d) => d.open)), 'false');
    if (shots) await page.screenshot({ path: path.join(shots, `${name}-settings-bottom.png`) });
    await closeSettings();
    check(`${P} settings closes`, String(await page.$eval('#settings-dialog', (d) => d.open)), 'false');

    // Phones: swiping the page changes tab; swipes on the sideways-scrolling fretboard don't.
    if (name === 'phone') {
      const cdp = await ctx.newCDPSession(page);
      // stepMs > 0 makes a slow drag; hold leaves the finger down (call release() after).
      const swipe = async (sel, dx, { stepMs = 0, hold = false } = {}) => {
        // Scroll the target into view first: the pinned now-bar covers the bottom of a phone screen.
        const r = await page.$eval(sel, (el) => { el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: Math.max(b.top, 0) + 40 }; });
        const pt = (x) => [{ x, y: r.y, id: 1 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(r.x - dx / 2) });
        for (let k = 1; k <= 5; k++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(r.x - dx / 2 + (dx * k) / 5) });
          if (stepMs) await page.waitForTimeout(stepMs);
        }
        if (!hold) await release();
      };
      const release = async () => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(400);
      };
      const tab = () => page.$eval('[role="tab"][aria-selected="true"]', (b) => b.dataset.tab);
      const shift = (t) => page.$eval(`#panel-${t}`, (p) => { const m = getComputedStyle(p).transform; return m === 'none' ? 0 : Math.round(new DOMMatrix(m).m41); });
      // The page follows the finger while dragging, and springs back from a short, slow drag.
      await swipe('#panel-scales .hero', -100, { stepMs: 60, hold: true });
      check(`${P} swipe: page follows the finger`, String((await shift('scales')) < -60), 'true');
      await release();
      check(`${P} swipe: short slow drag springs back`, `${await tab()} ${await shift('scales')}`, 'scales 0');
      await swipe('#panel-scales .hero', -160);
      check(`${P} swipe left: next tab`, await tab(), 'chords');
      await swipe('#panel-chords .hero', 160);
      check(`${P} swipe right: previous tab`, await tab(), 'scales');
      await swipe('#panel-scales .hero', 160);
      check(`${P} swipe right on the first tab stays`, `${await tab()} ${await shift('scales')}`, 'scales 0');
      await goTab('circle');
      await swipe('#panel-circle .circle-card', 160); // right, so the Trainer isn't started early (its answer timing)
      check(`${P} swipe right from Circle → Arpeggios`, await tab(), 'arpeggios');
      await goTab('scales');
      await page.waitForTimeout(150);
      await swipe('#panel-scales .fretboard-scroll', -160);
      check(`${P} swipe on the sideways fretboard scrolls it, not the tabs`, await tab(), 'scales');
      check(`${P} page never scrolls sideways`, String(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), 'true');
      await page.evaluate(() => window.scrollTo(0, 0));

      // The header's one row: name, tool button in the space between, buttons, also with the longest name on a narrow phone.
      const size = page.viewportSize();
      await page.evaluate(() => FS.showTab('circle'));
      for (const width of [360, 390, 412]) {
        await page.setViewportSize({ width, height: size.height });
        const row = await page.evaluate(() => {
          const [brand, tool, actions] = ['.brand', '#tool-btn', '.top-actions'].map((s) => document.querySelector(s).getBoundingClientRect());
          const [fret, bored] = [...document.querySelectorAll('.wordmark svg')].map((e) => e.getBoundingClientRect());
          const stacked = fret.width > 30 && bored.top >= fret.bottom;
          const centred = Math.abs((tool.left - brand.right) - (actions.left - tool.right)) <= 1;
          return stacked && brand.right <= tool.left && tool.right <= actions.left && actions.right <= innerWidth && centred;
        });
        check(`${P} header at ${width}px: icon, centred tool button, buttons`, String(row), 'true');
      }
      await page.setViewportSize(size);
      await page.evaluate(() => FS.showTab('scales'));

      // Tool menu: tap the button then a tile, or press, slide to a tile and let go.
      const mid = (sel) => page.$eval(sel, (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ ...p, id: 1 }] : [] });
      const open = () => page.$eval('#tool-tabs', (m) => getComputedStyle(m).display !== 'none');
      const state = async () => `${await tab()} ${(await open()) ? 'open' : 'closed'}`;
      const button = await mid('#tool-btn');
      check(`${P} tool menu: closed at first, the button names the tool`, `${await state()} ${(await page.innerText('#tool-btn')).trim()}`, 'scales closed Scales');
      const tapAt = async (p) => { await page.touchscreen.tap(p.x, p.y); await page.waitForTimeout(150); };
      await tapAt(button);
      check(`${P} tool menu: a tap opens it and leaves it open`, await state(), 'scales open');
      const outside = await page.$$eval('#tool-tabs button', (bs) => bs.filter((b) => { const r = b.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || b.scrollWidth > b.clientWidth; }).length);
      check(`${P} tool menu: every row fits on the screen`, String(outside), '0');
      const columns = await page.$$eval('#tool-tabs button', (bs) => new Set(bs.map((b) => b.getBoundingClientRect().left)).size);
      check(`${P} tool menu: one column`, String(columns), '1');
      await tapAt(await mid('#tab-tuner'));
      check(`${P} tool menu: tapping a tile opens the tool`, `${await state()} ${(await page.innerText('#tool-btn')).trim()}`, 'tuner closed Tuner');
      await tapAt(button);
      await tapAt(button);
      check(`${P} tool menu: a second tap on the button closes it`, await state(), 'tuner closed');
      await tapAt(button);
      await tapAt({ x: 195, y: 500 });
      check(`${P} tool menu: a tap beside it only closes it`, await state(), 'tuner closed');
      // Holds the button, then slides to `to` without letting go.
      const slide = async (to, hold = 400) => {
        await touch('touchStart', button);
        await page.waitForTimeout(hold);
        for (let k = 1; k <= 6; k++) await touch('touchMove', { x: button.x + ((to.x - button.x) * k) / 6, y: button.y + ((to.y - button.y) * k) / 6 });
      };
      const letGo = async () => { await touch('touchEnd'); await page.waitForTimeout(300); };
      await tapAt(button); // open it to measure the tiles
      const chords = await mid('#tab-chords');
      const metronome = await mid('#tab-metronome');
      const gap = await page.evaluate(() => { const a = document.getElementById('tab-scales').getBoundingClientRect(); const b = document.getElementById('tab-chords').getBoundingClientRect(); return { x: a.left + 40, y: (a.bottom + b.top) / 2 }; });
      await tapAt(button);
      await slide(metronome);
      check(`${P} tool menu: sliding marks the row under the finger, page stays put`, `${await page.$$eval('#tool-tabs .hot', (b) => b.map((x) => x.dataset.tab).join())} ${await state()} ${await shift('tuner')}`, 'metronome tuner open 0');
      await letGo();
      check(`${P} tool menu: letting go on a tile opens the tool`, `${await state()} ${await page.$$eval('#tool-tabs .hot', (b) => b.length)}`, 'metronome closed 0');
      await slide(chords, 0);
      await letGo();
      check(`${P} tool menu: a quick slide works too`, await state(), 'chords closed');
      await slide({ x: 195, y: 600 });
      await letGo();
      check(`${P} tool menu: letting go outside chooses nothing`, await state(), 'chords closed');
      await slide(gap);
      await letGo();
      check(`${P} tool menu: letting go between tiles leaves it open`, await state(), 'chords open');
      await page.keyboard.press('Escape');
      check(`${P} tool menu: Escape closes it`, await state(), 'chords closed');
      await tapAt(button);
      await touch('touchStart', chords);
      await touch('touchMove', metronome);
      await letGo();
      check(`${P} tool menu: slides from one tile to another`, await state(), 'metronome closed');
      await goTab('chords');
      // Mouse (narrow window) and keyboard.
      await page.mouse.move(button.x, button.y);
      await page.mouse.down();
      await page.mouse.move(metronome.x, metronome.y, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(150);
      check(`${P} tool menu: slides with a mouse`, await state(), 'metronome closed');
      await page.focus('#tool-btn');
      await page.waitForTimeout(150);
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Enter');
      check(`${P} tool menu: keyboard`, `${await state()} ${await page.evaluate(() => document.activeElement.id)}`, 'tuner closed tool-btn');
      await page.setViewportSize({ width: 320, height: 600 });
      await page.click('#tool-btn');
      check(`${P} tool menu: names fit on a 320px screen`, String(await page.$$eval('#tool-tabs button', (bs) => bs.every((b) => b.scrollWidth <= b.clientWidth))), 'true');
      await page.keyboard.press('Escape');
      // A phone on its side: still a menu, nothing to scroll sideways.
      await page.setViewportSize({ width: 844, height: 390 });
      await page.click('#tool-btn');
      check(`${P} tool menu: fits a phone on its side`, String(await page.$$eval('#tool-tabs button', (bs) => bs.every((b) => b.getBoundingClientRect().bottom <= innerHeight))), 'true');
      await page.click('#tab-scales');
      await page.setViewportSize(viewport);
      await page.waitForTimeout(200);
    }

    // Scales: remove F (low E, fret 1), then make A the root (right-click / Set-root mode).
    await page.click('#panel-scales .cell[data-s="0"][data-f="1"]');
    await page.waitForTimeout(150);
    check(`${P} scales: removing F gives a custom scale`, await page.textContent('#panel-scales .hero-title'), 'C Custom scale');
    await page.click('#panel-scales .cell[data-s="0"][data-f="1"]');
    await page.click('#panel-scales .tap-row button:has-text("Set root")');
    await page.click('#panel-scales .cell[data-s="0"][data-f="5"]');
    await page.waitForTimeout(150);
    check(`${P} scales: A as root of C major notes`, await page.textContent('#panel-scales .hero-title'), 'A Natural Minor (Aeolian)');
    await shot('scales');

    // Pentatonic focus (diatonic modes only): A natural minor → A minor pentatonic; B and F dimmed,
    // the rest ringed; the chips and the now-bar follow; Play plays the five notes + the octave.
    const pent = () => page.evaluate(() => {
      const p = document.querySelector('#panel-scales');
      const notes = [...p.querySelectorAll('.fretboard .note')];
      const name = (g) => g.querySelector('text').textContent;
      return {
        seg: !p.querySelector('.pent-seg').hidden,
        spot: p.querySelector('svg.fretboard').classList.contains('spot'),
        dim: [...new Set(notes.filter((g) => g.classList.contains('dim')).map(name))].sort().join(''),
        rings: notes.filter((g) => !g.classList.contains('dim')).every((g) => getComputedStyle(g.querySelector('.halo')).display !== 'none'),
        dimOpacity: notes.filter((g) => g.classList.contains('dim')).every((g) => getComputedStyle(g).opacity < 0.5),
        chips: [...p.querySelectorAll('.chip.missing .chip-note')].map((c) => c.textContent).join(''),
        note: p.querySelector('.pent-note').hidden ? '' : p.querySelector('.pent-note').textContent,
        bar: document.querySelector('.now-bar.show .nb-notes').textContent.replace(/\s+/g, ' ').trim(),
      };
    });
    let pf = await pent();
    check(`${P} pentatonic focus: offered on a mode, off by default`, `${pf.seg} ${pf.spot} ${pf.dim}`, 'true false ');
    await page.click('#panel-scales .pent-seg button:has-text("Pentatonic")');
    await page.waitForTimeout(150);
    pf = await pent();
    check(`${P} pentatonic focus: B and F dimmed`, `${pf.spot} ${pf.dim} ${pf.dimOpacity} ${pf.chips}`, 'true BF true BF');
    check(`${P} pentatonic focus: pentatonic notes ringed`, String(pf.rings), 'true');
    check(`${P} pentatonic focus: label`, pf.note, 'Focus: A minor pentatonic');
    check(`${P} pentatonic focus: now-bar notes`, pf.bar, 'A · C · D · E · G');
    await page.evaluate(() => {
      window.__pn = [];
      const orig = FS.audio.playNote;
      window.__pnOrig = orig;
      FS.audio.playNote = (m, ...a) => (window.__pn.push(m % 12), orig(m, ...a));
    });
    await page.click('.now-bar.show .nb-action');
    await page.waitForTimeout(100);
    check(`${P} pentatonic focus: plays the pentatonic`, await page.evaluate(() => window.__pn.join(' ')), '9 0 2 4 7 9');
    await page.evaluate(() => { FS.audio.playNote = window.__pnOrig; });
    await page.selectOption('#panel-scales .scale-select', 'mixolydian');
    await page.waitForTimeout(150);
    pf = await pent();
    check(`${P} pentatonic focus: major mode → major pentatonic`, `${pf.dim} ${pf.note}`, 'DG Focus: A major pentatonic');
    await page.selectOption('#panel-scales .scale-select', 'locrian');
    await page.waitForTimeout(150);
    pf = await pent();
    check(`${P} pentatonic focus: Locrian → parent major key's pentatonic`, `${pf.dim} ${pf.note}`, 'AE♭ Focus: B♭ major pentatonic');
    await page.selectOption('#panel-scales .scale-select', 'harmonicminor');
    await page.waitForTimeout(150);
    pf = await pent();
    check(`${P} pentatonic focus: not offered off the diatonic modes`, `${pf.seg} ${pf.spot} ${pf.dim}`, 'false false ');
    await page.selectOption('#panel-scales .scale-select', 'minor');
    await page.waitForTimeout(150);
    await page.click('#panel-scales .pent-seg button:has-text("All notes")');
    await page.waitForTimeout(150);
    check(`${P} pentatonic focus: off again`, (await pent()).dim, '');

    // Clear: an empty board; the first tapped note is the root and the notes are named as you go.
    const tapIn = async (tab, s, f) => {
      await page.$eval(`#panel-${tab} .cell[data-s="${s}"][data-f="${f}"]`, (el) => el.scrollIntoView({ block: 'center' }));
      await page.click(`#panel-${tab} .cell[data-s="${s}"][data-f="${f}"]`);
      await page.waitForTimeout(120);
    };
    const boardState = (tab) => page.evaluate((tab) => ({
      title: document.querySelector(`#panel-${tab} .hero-title`).textContent.trim(),
      dots: document.querySelectorAll(`#panel-${tab} .fretboard .note`).length,
      clear: document.querySelector(`#panel-${tab} .clear-btn`).disabled,
      play: !document.querySelector('.now-bar.show .nb-action') || document.querySelector('.now-bar.show .nb-action').hidden ? 'no play' : 'play',
    }), tab);
    await page.click('#panel-scales .clear-btn');
    await page.waitForTimeout(150);
    let cb = await boardState('scales');
    check(`${P} scales clear: empty board`, `${cb.title} | ${cb.dots} | ${cb.clear} | ${cb.play}`, '? Empty board | 0 | true | no play');
    await page.click('#panel-scales .tap-row button:has-text("Add / remove")');
    for (const [s, f] of [[0, 5], [1, 3], [1, 5], [0, 0], [0, 3]]) await tapIn('scales', s, f);
    check(`${P} scales clear: drawn notes named, first tap is the root`, await page.textContent('#panel-scales .hero-title'), 'A Minor Pentatonic');
    await page.selectOption('#panel-scales .scale-select', 'minor');
    await page.waitForTimeout(150);

    // Chords: C major open shape (x32010), then move the D string to fret 3 (F) → C E F G = Cadd11.
    await goTab('chords');
    await page.waitForTimeout(250);
    check(`${P} chords: default`, await page.textContent('#panel-chords .hero-title'), 'C');
    check(`${P} chords: tab beside the diagram (top string first)`, await page.$$eval('#panel-chords .cb-tab .tab-note text', (t) => t.map((x) => x.textContent).join(' ')), '0 1 0 2 3 x');
    check(`${P} chords: tab shorthand`, (await page.textContent('#panel-chords .cb-short')).trim(), 'x32010');
    await page.click('#panel-chords .cell[data-s="2"][data-f="3"]');
    await page.waitForTimeout(150);
    check(`${P} chords: edited shape identified`, await page.textContent('#panel-chords .hero-title'), 'Cadd11');
    // Guitar settings: renamed header, tone choice (clean / overdriven) used when strumming.
    await inSettings(() => page.click('#settings-dialog .seg[aria-label="Guitar tone"] button:has-text("Overdriven")'));
    await page.click('.now-bar.show .nb-action');
    await page.waitForTimeout(300);
    check(`${P} tone saved`, await page.evaluate(() => FS.settings.fretboard.tone), 'overdrive');
    check(`${P} tone options`, await page.$$eval('#settings-dialog .seg[aria-label="Guitar tone"] button', (b) => b.map((x) => x.textContent).join(' ')), 'Clean Overdriven');
    // Driven tones stay roughly as loud as clean (rendered offline: a strummed E chord).
    const levels = await page.evaluate(async () => {
      const sr = 44100;
      const rms = {};
      for (const id of ['clean', 'overdrive']) {
        const oc = new OfflineAudioContext(1, sr, sr);
        const tone = FS.audio.buildTone(oc, id, oc.destination);
        [40, 47, 52, 56, 59, 64].forEach((m, i) => {
          const f = 440 * 2 ** ((m - 69) / 12);
          const o = oc.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = f;
          const g = oc.createGain();
          g.gain.setValueAtTime(0.3, i * 0.02);
          g.gain.exponentialRampToValueAtTime(0.01, 1);
          o.connect(g).connect(tone.input);
          o.start(i * 0.02);
        });
        const d = (await oc.startRendering()).getChannelData(0);
        rms[id] = Math.sqrt(d.reduce((a, v) => a + v * v, 0) / d.length);
      }
      return [rms.overdrive / rms.clean].map((x) => x.toFixed(2));
    });
    check(`${P} tone level vs clean (overdrive)`, String(levels.every((x) => x > 0.6 && x < 2)) + ` (${levels.join(', ')})`, /^true /);
    // Palm mute and effects: switches saved, and the sound behaves as designed (rendered offline).
    await inSettings(async () => {
      await page.click('#settings-dialog .switch-field:has-text("Palm mute")');
      await page.click('#settings-dialog .seg[aria-label="Reverb"] button:has-text("Hall")');
      await page.click('#settings-dialog .seg[aria-label="Delay"] button:has-text("Echo")');
    });
    await page.click('.now-bar.show .nb-action');
    await page.waitForTimeout(300);
    check(`${P} palm mute / reverb / delay saved`, await page.evaluate(() => { const f = FS.settings.fretboard; return `${f.palmMute} ${f.reverb} ${f.delay}`; }), 'true hall echo');
    const fx = await page.evaluate(async () => {
      const sr = 44100;
      const rms = (d, rate, a, b) => { let s = 0; for (let i = Math.floor(a * rate); i < Math.floor(b * rate); i++) s += d[i] * d[i]; return Math.sqrt(s / ((b - a) * rate)); };
      const open = FS.audio.pluck(45, false), muted = FS.audio.pluck(45, true);
      const sustain = rms(muted.getChannelData(0), muted.sampleRate, 0.5, 0.7) / rms(open.getChannelData(0), open.sampleRate, 0.5, 0.7);
      const render = async (reverb, delay) => {
        const oc = new OfflineAudioContext(1, sr * 2, sr);
        const ch = FS.audio.buildChain(oc, { tone: 'clean', reverb, delay }, oc.destination);
        const buf = oc.createBuffer(1, sr * 0.02, sr);
        buf.getChannelData(0).forEach((_, i, d) => (d[i] = Math.sin(i / 3) * (1 - i / d.length)));
        const src = oc.createBufferSource();
        src.buffer = buf;
        src.connect(ch.input);
        src.start(0);
        return (await oc.startRendering()).getChannelData(0);
      };
      const echo = await render('off', 'echo');
      let at = 0;
      for (let i = Math.floor(0.05 * sr), pk = 0; i < sr; i++) if (Math.abs(echo[i]) > pk) (pk = Math.abs(echo[i])), (at = i / sr);
      const dry = await render('off', 'off');
      const room = await render('room', 'off');
      const hall = await render('hall', 'off');
      return {
        mutedDiesFast: sustain < 0.05,
        echoAt: at.toFixed(2),
        reverbTails: rms(dry, sr, 0.3, 1) === 0 && rms(hall, sr, 0.3, 1) > rms(room, sr, 0.3, 1) && rms(room, sr, 0.3, 1) > 0,
        directLevelKept: Math.abs(rms(hall, sr, 0, 0.02) / rms(dry, sr, 0, 0.02) - 1) < 0.2,
      };
    });
    check(`${P} palm-muted note dies quickly`, String(fx.mutedDiesFast), 'true');
    check(`${P} echo repeats after 0.36 s`, fx.echoAt, '0.36');
    check(`${P} reverb: hall rings longer than room, dry has no tail`, String(fx.reverbTails), 'true');
    check(`${P} effects keep the direct sound level`, String(fx.directLevelKept), 'true');
    await inSettings(async () => {
      await page.click('#settings-dialog .switch-field:has-text("Palm mute")');
      await page.click('#settings-dialog .seg[aria-label="Reverb"] button:has-text("Off")');
      await page.click('#settings-dialog .seg[aria-label="Delay"] button:has-text("Off")');
      await page.click('#settings-dialog .seg[aria-label="Guitar tone"] button:has-text("Clean")');
    });
    await shot('chords');
    await page.click('#panel-chords .clear-btn');
    await page.waitForTimeout(150);
    cb = await boardState('chords');
    check(`${P} chords clear: empty board`, `${cb.title} | ${cb.dots} | ${cb.clear} | ${cb.play}`, '? Empty board | 0 | true | no play');
    check(`${P} chords clear: no diagram`, await page.$eval('#panel-chords .chord-box', (b) => b.innerHTML), '');
    for (const [s, f] of [[1, 0], [2, 2], [3, 2], [4, 1], [5, 0]]) await tapIn('chords', s, f);
    check(`${P} chords clear: drawn chord named`, await page.textContent('#panel-chords .hero-title'), 'Am');
    await page.click('#panel-chords .root-pills .pill[data-pc="0"]');
    await page.click('#panel-chords .pill[data-id="maj"]');
    await page.waitForTimeout(150);

    // Arpeggios: C major open position, tab in playing order, position switch, playback highlight.
    await goTab('arpeggios');
    await page.waitForTimeout(250);
    check(`${P} arpeggios: title`, (await page.textContent('#panel-arpeggios .hero-title')).trim(), 'C major arpeggio');
    const tabFrets = () => page.$$eval('#panel-arpeggios .tab-note text', (els) => els.map((e) => e.textContent).join(' '));
    // Open C: low E 0 3, A 3, D 2, G 0, B 1, high E 0 3 — up and back down.
    check(`${P} arpeggios: open-position tab (up & down)`, await tabFrets(), '0 3 3 2 0 1 0 3 0 1 0 2 3 3 0');
    check(`${P} arpeggios: dots match tab`, String(await page.$$eval('#panel-arpeggios .fretboard .note', (n) => n.length)), '8');
    // Editing: tap notes to remove/add them; the arpeggio is identified (C → C5 → Am7, also C6).
    const arpTitle = async () => (await page.textContent('#panel-arpeggios .hero-title')).trim();
    const tapArp = async (s, f) => {
      await page.$eval(`#panel-arpeggios .cell[data-s="${s}"][data-f="${f}"]`, (el) => el.scrollIntoView({ block: 'center' }));
      await page.click(`#panel-arpeggios .cell[data-s="${s}"][data-f="${f}"]`);
      await page.waitForTimeout(120);
    };
    for (const [s, f] of [[0, 0], [2, 2], [5, 0]]) await tapArp(s, f);
    check(`${P} arpeggios: removing the 3rds gives C5`, await arpTitle(), 'C5 arpeggio');
    check(`${P} arpeggios: custom shape selected`, (await page.textContent('#panel-arpeggios [aria-label="Position"] .pill.active')).trim(), 'Custom');
    for (const [s, f] of [[0, 0], [2, 2], [5, 0], [3, 2]]) await tapArp(s, f);
    check(`${P} arpeggios: adding A names it Am7`, await arpTitle(), 'Am7 arpeggio');
    check(`${P} arpeggios: alternative name offered`, (await page.textContent('#panel-arpeggios .match')).trim(), 'AlsoC6');
    await page.click('#panel-arpeggios .match .chip-btn');
    await page.waitForTimeout(120);
    check(`${P} arpeggios: alternative chosen`, await arpTitle(), 'C6 arpeggio');
    check(`${P} arpeggios: custom tab follows the notes`, await tabFrets(), /^0 3 3 2 0 2 1 0 3 /);
    await page.click('#panel-arpeggios .clear-btn');
    await page.waitForTimeout(150);
    cb = await boardState('arpeggios');
    check(`${P} arpeggios clear: empty board`, `${cb.title} | ${cb.dots} | ${cb.clear} | ${cb.play}`, '? Empty shape | 0 | true | no play');
    for (const [s, f] of [[1, 3], [2, 2], [3, 0]]) await tapArp(s, f);
    check(`${P} arpeggios clear: drawn arpeggio named`, await arpTitle(), 'C major arpeggio');
    await page.click('#panel-arpeggios .root-pills .pill[data-pc="0"]');
    await page.click('#panel-arpeggios .pill[data-id="maj"]');
    await page.waitForTimeout(120);
    check(`${P} arpeggios: picking a type leaves the custom shape`, `${await arpTitle()} ${await tabFrets()}`, /^C major arpeggio 0 3 3 2 0 1 0 3 /);
    check(`${P} arpeggios: CAGED positions`, await page.$$eval('#panel-arpeggios [aria-label="Position"] .pill', (b) => b.slice(0, 5).map((x) => x.title.split(' ·')[0]).join(' ')), 'C shape A shape G shape E shape D shape');
    // Sweep style: E major 5-string sweep from the A string (7 hammer 11, 9 9 9, 7 hammer 12).
    await page.click('#panel-arpeggios .seg[aria-label="Arpeggio style"] button:has-text("Sweep")');
    await page.click('#panel-arpeggios .root-pills .pill[data-pc="4"]');
    await page.click('#panel-arpeggios [aria-label="Position"] .pill[title^="5-string sweep · frets 7"]');
    await page.waitForTimeout(150);
    check(`${P} arpeggios: E major 5-string sweep tab`, await tabFrets(), /^7 11 9 9 9 7 12 /);
    check(`${P} arpeggios: sweep named in the subtitle`, await page.textContent('#panel-arpeggios .hero-sub'), /5-string sweep, frets 7–12/);
    await page.click('#panel-arpeggios .seg[aria-label="Arpeggio style"] button:has-text("Positions")');
    await page.click('#panel-arpeggios .root-pills .pill[data-pc="0"]');
    await page.click('#panel-arpeggios .pill[title^="G shape"]');
    await page.waitForTimeout(150);
    check(`${P} arpeggios: G shape tab`, await tabFrets(), /^8 7 5 5 5 8 8/);
    await page.click('.now-bar.show .nb-action');
    await page.waitForTimeout(700);
    check(`${P} arpeggios: playback highlights the tab`, String(await page.$$eval('#panel-arpeggios .tab-note.on', (n) => n.length)), '1');
    await page.click('.now-bar.show .nb-action');
    // Max shred: notes scheduled 50 ms apart on the audio clock.
    await page.evaluate(() => {
      window.__notes = [];
      const orig = FS.audio.playNote;
      window.__origPlayNote = orig;
      FS.audio.playNote = (midi, when, ...rest) => (window.__notes.push(when), orig(midi, when, ...rest));
    });
    await inSettings(() => page.click('#settings-dialog .seg[aria-label="Playback speed"] button:has-text("Max shred")'));
    await page.click('.now-bar.show .nb-action');
    const gaps = await page.evaluate(() => { FS.audio.playNote = window.__origPlayNote; return [...new Set(window.__notes.slice(1).map((t, i) => Math.round((t - window.__notes[i]) * 1000)))].join(','); });
    check(`${P} arpeggios: max shred spacing (ms)`, gaps, '50');
    await page.waitForTimeout(1300);
    await inSettings(() => page.click('#settings-dialog .seg[aria-label="Playback speed"] button:has-text("Medium")'));
    await shot('arpeggios');

    // Scales and arpeggios have no Stop: Play stays labelled Play, and pressing it again cuts the notes
    // still queued on the audio clock and starts over from the first note (no note that would start
    // after the press may still sound).
    await page.evaluate(() => {
      const start = AudioBufferSourceNode.prototype.start;
      const stop = AudioBufferSourceNode.prototype.stop;
      window.__starts = [];
      window.__stops = [];
      AudioBufferSourceNode.prototype.start = function (w) { window.__starts.push([this, w]); return start.apply(this, arguments); };
      AudioBufferSourceNode.prototype.stop = function (w) { window.__stops.push([this, w]); return stop.apply(this, arguments); };
    });
    for (const tab of ['scales', 'arpeggios']) {
      await goTab(tab);
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.__starts = []; window.__stops = []; });
      await page.click('.now-bar.show .nb-action'); // play
      await page.waitForTimeout(900);
      check(`${P} ${tab}: playing keeps the Play label`, (await page.textContent('.now-bar.show .nb-action')).trim(), '▶ Play');
      const oldCount = await page.evaluate(() => { window.__pressAt = FS.audio.ctx().currentTime; return window.__starts.length; });
      await page.click('.now-bar.show .nb-action'); // play again, halfway through
      await page.waitForTimeout(150);
      const restart = await page.evaluate((n) => {
        const cut = window.__pressAt;
        const old = window.__starts.slice(0, n).filter(([, w]) => w > cut + 0.1); // notes still to come
        const cutOld = old.filter(([m, w]) => window.__stops.some(([k, t]) => k === m && t !== undefined && t <= w));
        const fresh = window.__starts.slice(n).map(([, w]) => w - cut);
        return { old: old.length, cutOld: cutOld.length, fresh: fresh.length, first: fresh.length ? Math.min(...fresh) : null };
      }, oldCount);
      check(`${P} ${tab}: play again restarts`, restart.fresh > 0 && restart.first < 0.2 ? 'restarted at once' : 'no restart', 'restarted at once');
      check(`${P} ${tab}: restart cuts the old notes`, restart.old === restart.cutOld ? (restart.old ? 'all cut' : 'none queued') : `${restart.old - restart.cutOld} left`, restart.old ? 'all cut' : 'queued');
      await page.waitForTimeout(3000); // let it finish before the next tab
    }

    // Vertical board (phones): Chords and Arpeggios crop to the shape, with a whole-neck toggle.
    if (name === 'phone') {
      const setVertical = (v) => page.evaluate((v) => { FS.settings.fretboard.orientation = v ? 'vertical' : 'horizontal'; FS.emit('fretboard'); }, v);
      const board = (tab) => page.$eval(`#panel-${tab} .fretboard`, (svg) => {
        const [, y0, , h] = svg.getAttribute('viewBox').split(' ').map(Number);
        const inView = (el) => { const y = el.transform.baseVal.length ? el.transform.baseVal[0].matrix.f : +el.getAttribute('y'); return y >= y0 && y <= y0 + h; };
        return { h, notes: svg.querySelectorAll('.note').length, notesShown: [...svg.querySelectorAll('.note')].filter(inView).length, mutesShown: [...svg.querySelectorAll('.mute')].filter(inView).length };
      });
      await setVertical(true);
      await page.waitForTimeout(150);
      let b = await board('arpeggios'); // position 2: frets 5–8 → shows frets 4–9
      check(`${P} vertical arpeggio: cropped to the shape`, String(b.h < 420), 'true');
      check(`${P} vertical arpeggio: every shape note visible`, `${b.notesShown}/${b.notes}`, '7/7');
      await page.click('#panel-arpeggios .neck-toggle');
      await page.waitForTimeout(150);
      check(`${P} vertical arpeggio: whole neck on request`, String((await board('arpeggios')).h > 900), 'true');
      await page.click('#panel-arpeggios .neck-toggle');
      await page.waitForTimeout(150);
      await goTab('chords');
      await page.waitForTimeout(150);
      await page.click('#panel-chords .pill[data-id="maj"]'); // C major
      await page.click('#panel-chords [aria-label="Position"] .pill:nth-child(2)');
      await page.waitForTimeout(150);
      b = await board('chords');
      check(`${P} vertical chord: cropped`, String(b.h < 420), 'true');
      check(`${P} vertical chord: muted-string marks visible`, String(b.mutesShown >= 1 || !(await page.$$eval('#panel-chords .mute', (m) => m.length))), 'true');
      await shot('chords-vertical');
      await setVertical(false);
      await goTab('arpeggios');
      await page.waitForTimeout(100);
    }

    // Circle of fifths: D Dorian.
    await goTab('circle');
    await page.waitForTimeout(250);
    check(`${P} circle: wheel is the first section`, String(await page.$eval('#panel-circle', (p) => !!p.firstElementChild.querySelector(':scope > .circle-card'))), 'true');
    await page.click('#panel-circle .pill:has-text("Dorian")');
    await page.waitForTimeout(150);
    check(`${P} circle: C Dorian`, await page.textContent('#panel-circle .hero-title'), 'C Dorian');
    // Clicking a ring puts the tonic on that ring: inner (B°) → middle (Am) must select A minor, not A Locrian.
    const tonicRing = () => page.$eval('#panel-circle .cof-seg.tonic', (g) => g.parentNode.classList[1]);
    await page.click('#panel-circle .cof-ring.dim .cof-seg:nth-child(1)');
    await page.waitForTimeout(100);
    check(`${P} circle: inner ring → B Locrian`, `${await page.textContent('#panel-circle .hero-title')} on ${await tonicRing()}`, 'B Locrian on dim');
    await page.click('#panel-circle .cof-ring.minor .cof-seg:nth-child(1)');
    await page.waitForTimeout(100);
    check(`${P} circle: then middle ring → A minor`, `${await page.textContent('#panel-circle .hero-title')} on ${await tonicRing()}`, 'A Aeolian (Minor) on minor');
    await page.click('#panel-circle .pill:has-text("Phrygian")');
    await page.click('#panel-circle .cof-ring.minor .cof-seg:nth-child(2)');
    await page.waitForTimeout(100);
    check(`${P} circle: middle ring keeps a minor mode`, `${await page.textContent('#panel-circle .hero-title')} on ${await tonicRing()}`, 'E Phrygian on minor');
    await page.click('#panel-circle .cof-ring.major .cof-seg:nth-child(2)');
    await page.waitForTimeout(100);
    check(`${P} circle: outer ring → major`, `${await page.textContent('#panel-circle .hero-title')} on ${await tonicRing()}`, 'G Ionian (Major) on major');
    check(`${P} circle: diatonic segments in the Ring style`, await page.$eval('#panel-circle .cof-seg.on:not(.tonic) path', (p) => getComputedStyle(p).fill), 'rgb(14, 16, 20)');
    // The now-viewing bar is pinned to the bottom of the screen, whatever the scroll position.
    const barAtBottom = () => page.evaluate(() => {
      const b = document.querySelector('.now-bar.show');
      return !!b && Math.round(b.getBoundingClientRect().bottom) === innerHeight;
    });
    check(`${P} circle: play bar pinned to the bottom`, String(await barAtBottom()), 'true');
    await page.evaluate(() => window.scrollTo(0, 300));
    await page.waitForTimeout(100);
    check(`${P} circle: play bar stays put when scrolled`, String(await barAtBottom()), 'true');
    check(`${P} circle: play bar plays the scale`, await page.textContent('.now-bar.show .nb-action'), '▶ Play scale');
    await shot('circle');
    await goTab('trainer');
    await page.waitForTimeout(250);
    check(`${P} trainer: no play bar`, String(await page.$$eval('.now-bar.show', (b) => b.length)), '0');

    // Trainer: name mode scoring, fret range, strings, naturals, find mode, saved progress.
    await goTab('trainer');
    await page.waitForTimeout(250);
    const trPrompt = () => page.textContent('#panel-trainer .tr-prompt-text');
    check(`${P} trainer: default practice area`, (await page.textContent('#settings-dialog .pill.active')).trim(), 'Open – 12');
    const askedPc = () => page.evaluate(() => +document.querySelector('#panel-trainer .note').dataset.midi % 12);
    const answerRight = async () => {
      await page.click(`#panel-trainer .tr-answer[data-pc="${await askedPc()}"]`);
      await page.waitForTimeout(800);
    };
    await page.click(`#panel-trainer .tr-answer[data-pc="${await askedPc()}"]`);
    check(`${P} trainer: right answer`, await trPrompt(), /^✓ Correct — .+ · \d+\.\d s · \+\d+$/);
    await page.waitForTimeout(900);
    await page.click(`#panel-trainer .tr-answer[data-pc="${((await askedPc()) + 1) % 12}"]`);
    check(`${P} trainer: wrong answer`, await trPrompt(), /^✗ It’s/);
    const stats = await page.$$eval('#panel-trainer .tr-stat-val', (els) => els.map((e) => e.textContent).join(' '));
    check(`${P} trainer: score (points asked correct accuracy time in-a-row day-streak)`, stats, /^\d+ 2 1 50% \d+\.\d s 0 \(best 1\) 0$/);
    await page.waitForTimeout(1800);

    await inSettings(() => page.click('#settings-dialog .pill:has-text("5 – 9")'));
    const where = [];
    for (let i = 0; i < 10; i++) {
      where.push(await trPrompt());
      await answerRight();
    }
    check(`${P} trainer: questions within frets 5–9`, String(where.every((w) => { const f = +(w.match(/fret (\d+)/) || [0, -1])[1]; return f >= 5 && f <= 9; })), 'true');

    // Only string 6 (low E): turn the other five off.
    for (let n = 1; n <= 5; n++) await inSettings(() => page.click(`#settings-dialog .tr-string[title="String ${n}"]`));
    const onStrings = [];
    for (let i = 0; i < 6; i++) {
      onStrings.push(await trPrompt());
      await answerRight();
    }
    check(`${P} trainer: only string 6 asked`, String(onStrings.every((w) => w.startsWith('String 6'))), 'true');
    for (let n = 1; n <= 5; n++) await inSettings(() => page.click(`#settings-dialog .tr-string[title="String ${n}"]`));

    // Natural notes only: 7 answer buttons, natural questions.
    await inSettings(() => page.click('#settings-dialog .tr-opt:has-text("Natural notes only")'));
    const visible = await page.$$eval('#panel-trainer .tr-answer', (bs) => bs.filter((b) => !b.hidden).length);
    check(`${P} trainer: naturals shows 7 answer buttons`, String(visible), '7');
    const pcs = [];
    for (let i = 0; i < 8; i++) {
      pcs.push(await askedPc());
      await answerRight();
    }
    check(`${P} trainer: naturals only asks natural notes`, String(pcs.every((pc) => [0, 2, 4, 5, 7, 9, 11].includes(pc))), 'true');
    await inSettings(() => page.click('#settings-dialog .tr-opt:has-text("Natural notes only")'));

    // Find mode: one miss then all positions (counts as wrong), then a clean round.
    await inSettings(() => page.click('#settings-dialog .seg[aria-label="Game"] button:has-text("Find the note")'));
    await page.waitForTimeout(200);
    const findTargets = () => page.evaluate(() => {
      const txt = document.querySelector('#panel-trainer .tr-prompt-text').textContent;
      const name = txt.match(/Tap every (\S+)/)[1].split('/')[0];
      const pc = FS.theory.SHARP.findIndex((n) => FS.theory.pretty(n) === name);
      const st = FS.settings.trainer;
      const notes = FS.currentTuning().notes;
      const right = [];
      let wrong = null;
      notes.forEach((open, s) => {
        for (let f = st.from; f <= st.to; f++) {
          if ((open + f) % 12 === pc) right.push([s, f]);
          else if (!wrong) wrong = [s, f];
        }
      });
      return { right, wrong };
    });
    const tapCell = async ([s, f]) => {
      const el = await page.$(`#panel-trainer .cell[data-s="${s}"][data-f="${f}"] rect`);
      await el.scrollIntoViewIfNeeded();
      await el.click();
    };
    let tgt = await findTargets();
    await tapCell(tgt.wrong);
    check(`${P} trainer find: miss counted`, await trPrompt(), /1 miss/);
    for (const c of tgt.right) await tapCell(c);
    check(`${P} trainer find: finished with a miss`, await trPrompt(), /^✗ Here are all/);
    await page.waitForTimeout(1900);
    tgt = await findTargets();
    for (const c of tgt.right) await tapCell(c);
    check(`${P} trainer find: clean round`, await trPrompt(), /^✓ Found all/);
    await page.waitForTimeout(900);
    await inSettings(() => page.click('#settings-dialog .seg[aria-label="Game"] button:has-text("Name the note")'));

    const saved = await page.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('fretbored:v1')).trainer.stats;
      return Object.values(st.days).reduce((a, r) => a + r[0], 0);
    });
    check(`${P} trainer: progress saved (questions answered today)`, String(saved), '28');
    check(`${P} trainer: history chart shows today`, String(await page.$$eval('#panel-trainer .tr-day-count', (d) => d[6].textContent)), /^\d+$/);
    await shot('trainer');

    // Metronome: one mixed buffer per beat; sixteenths at 120 BPM.
    await goTab('metronome');
    await page.waitForTimeout(250);
    // Clicks are generated in code (NAMsayin's formulas): lengths, and edges that start and end at zero (no pops).
    const clicks = await page.evaluate(async () => {
      const S = await FS.audio.loadSamples();
      return ['high', 'low', 'digitalHigh', 'digitalLow', 'beepHigh', 'beepMid', 'beepLow'].map((k) => {
        const d = S[k].getChannelData(0);
        const peak = d.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
        return `${k}:${Math.round(S[k].duration * 1000)}${Math.abs(d[0]) < 0.01 && Math.abs(d[d.length - 1]) < 0.01 && peak > 0.4 ? '' : '!'}`;
      }).join(' ');
    });
    check(`${P} metronome: generated click sounds`, clicks, 'high:50 low:50 digitalHigh:60 digitalLow:60 beepHigh:60 beepMid:60 beepLow:50');
    await page.evaluate(() => {
      window.__beats = [];
      const orig = FS.audio.playBuffer;
      FS.audio.playBuffer = (buf, when) => (window.__beats.push(when), orig(buf, when));
      FS.settings.metronome.bpm = 120;
    });
    check(`${P} metronome: subdivisions in one menu`, String(await page.$$eval('#panel-metronome .sub-menu [data-sub] svg', (o) => o.length)), '11');
    await page.click('#panel-metronome .sub-btn');
    if (shots) await page.screenshot({ path: path.join(shots, `${P}-metronome-subdivisions.png`) });
    await page.click('#panel-metronome .sub-menu [data-sub="16"]');
    check(`${P} metronome: subdivision button shows the choice`, await page.textContent('#panel-metronome .sub-btn'), 'Sixteenths');
    check(`${P} metronome: subdivision chosen`, await page.evaluate(() => FS.settings.metronome.subdivision), '16');
    await page.click('.start-btn');
    await page.waitForTimeout(1300);
    // ± while running: the display must go straight to the new tempo, never flash the old one back.
    const beatGaps = await page.evaluate(() => window.__beats.slice(1).map((t, i) => Math.round((t - window.__beats[i]) * 1000)));
    await page.evaluate(() => {
      window.__shown = [];
      const el = document.querySelector('.bpm-num');
      const watch = () => {
        if (window.__shown[window.__shown.length - 1] !== +el.value) window.__shown.push(+el.value);
        requestAnimationFrame(watch);
      };
      watch();
    });
    const plus1 = page.locator('#panel-metronome button[aria-label="Increase tempo by 1"]');
    for (let k = 0; k < 6; k++) {
      await plus1.dispatchEvent('pointerdown');
      await plus1.dispatchEvent('pointerup');
      await page.waitForTimeout(170);
    }
    await page.waitForTimeout(600);
    const shown = await page.evaluate(() => window.__shown);
    check(`${P} metronome: ± shows only the new tempo`, String(shown.every((v, i) => i === 0 || v >= shown[i - 1]) && shown[shown.length - 1] === 126) + ` (${shown.join(' ')})`, /^true /);
    await page.click('.start-btn');
    await page.evaluate(() => { FS.settings.metronome.bpm = 120; FS.save(); });
    check(`${P} metronome: beats 500 ms apart at 120 BPM`, String([...new Set(beatGaps)]), '500');
    // Visual sync: +200 ms delays the beat lights by ~200 ms relative to the audio.
    const lightLag = async () => {
      await page.evaluate(() => {
        window.__beats = [];
        window.__lights = [];
        const dots = document.querySelector('.beat-dots');
        window.__mo = new MutationObserver(() => window.__lights.push(FS.audio.ctx().currentTime));
        window.__mo.observe(dots, { attributes: true, subtree: true, attributeFilter: ['class'] });
      });
      await page.click('.start-btn');
      await page.waitForTimeout(2600);
      await page.click('.start-btn');
      return page.evaluate(() => {
        window.__mo.disconnect();
        // One "on" toggle per beat change: keep the first record after each beat's audio time.
        const lags = window.__beats.map((when) => (window.__lights.find((t) => t >= when - 0.12) ?? NaN) - when).filter((x) => !isNaN(x));
        lags.sort((a, b) => a - b);
        return lags[Math.floor(lags.length / 2)] * 1000;
      });
    };
    const lag0 = await lightLag();
    await page.$eval('.sync-slider', (el) => { el.value = 200; el.dispatchEvent(new Event('input')); });
    check(`${P} metronome: sync readout`, (await page.textContent('.sync-val')).trim(), 'Lights 200 ms later');
    const lag200 = await lightLag();
    check(`${P} metronome: +200 ms sync delays the lights ~200 ms`, String(Math.abs(lag200 - lag0 - 200) < 50) + ` (${Math.round(lag0)} → ${Math.round(lag200)} ms)`, /^true /);
    await inSettings(() => page.click('.sync-info button:has-text("Reset")'));
    check(`${P} metronome: sync reset`, (await page.textContent('.sync-val')).trim(), 'In sync (0 ms)');
    await shot('metronome');

    // Drum timing: collapsed by default, MIDI asked for only once it's opened; hits scored against the grid.
    check(`${P} drums: collapsed by default, no MIDI request`, await page.evaluate(() => `${document.querySelector('.dt-body').hidden} ${window.__midiAsked || 0}`), 'true 0');
    await page.click('.dt-toggle');
    await page.waitForTimeout(150);
    check(`${P} drums: no device → only the message shows`, await page.evaluate(() => `${document.querySelector('.dt-body').hidden} ${document.querySelector('.dt-full').hidden} ${/No MIDI devices found/.test(document.querySelector('.dt-status').textContent)}`), 'false true true');
    await page.evaluate(() => window.__midiPlug());
    await page.waitForTimeout(150);
    check(`${P} drums: plugging a device in expands the section`, await page.evaluate(() => `${document.querySelector('.dt-full').hidden} ${document.querySelector('.dt-canvas').width > 0}`), 'false true');
    check(`${P} drums: opens and lists the device`, await page.evaluate(() => `${document.querySelector('.dt-body').hidden} ${FS.settings.metronome.drums.open} ${document.querySelector('.dt-status').textContent}`), 'false true Listening to Fake Kit');
    await page.selectOption('.dt-grid', '8');
    await page.click('.start-btn');
    // Kick on the beat 12 ms late, hi-hat on the "and" 6 ms early (sent on the audible clock).
    await page.evaluate(async () => {
      const eng = FS.metronome.engine;
      const ctx = FS.audio.ctx();
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const audible = () => { const ts = ctx.getOutputTimestamp(); return ts.contextTime + (performance.now() - ts.performanceTime) / 1000; };
      const send = (note, at) => window.__midi.onmidimessage({ data: [0x99, note, 100], timeStamp: performance.now() - (audible() - at) * 1000 });
      for (let k = 0; k < 8; k++) {
        let b;
        while (!(b = eng.log.find((x) => x.time > audible() + 0.03))) await sleep(5);
        for (const [o, err, note] of [[0, 12, 36], [0.5, -6, 42]]) {
          const at = b.time + o * b.dur + err / 1000;
          while (audible() < at) await sleep(2);
          send(note, at); // stamped with the exact time, so the score doesn't depend on timer jitter
        }
      }
      await sleep(200);
    });
    const dstats = await page.evaluate(() => {
      const st = FS.metronome.drums.stats;
      const lane = (i) => Math.round(st.lanes[i].sum / st.lanes[i].n);
      return `${st.n} ${Math.round(st.sum / st.n)} kick:${lane(4)} hh:${lane(1)} ok:${st.ok}`;
    });
    check(`${P} drums: hits scored per drum`, dstats, '16 3 kick:12 hh:-6 ok:16');
    check(`${P} drums: average readout`, await page.$eval('.dt-stat', (e) => e.innerText.replace(/\s+/g, ' ')), /^[−+]?\d+ ms LAST HIT/i);
    await page.click('.dt-card .seg button:has-text("±10")');
    check(`${P} drums: tighter window re-scores`, await page.evaluate(() => FS.metronome.drums.stats.ok), 8);
    await page.click('.dt-card button:has-text("Match my average")');
    check(`${P} drums: match average sets compensation`, await page.evaluate(() => `${FS.settings.metronome.drums.offsetMs} ${Math.round(FS.metronome.drums.stats.sum)}`), /^3 -?\d$/);
    await page.click('.start-btn');
    if (shots) await page.locator('.dt-card').screenshot({ path: path.join(shots, `${name}-drums.png`) });
    await page.evaluate(() => { const d = FS.settings.metronome.drums; d.offsetMs = 0; d.tolerance = 20; d.grid = 'click'; });
    await page.click('.dt-toggle');
    check(`${P} drums: collapses again`, await page.evaluate(() => `${document.querySelector('.dt-body').hidden} ${FS.settings.metronome.drums.open}`), 'true false');

    // Tuner: fake mic plays A2 +8 cents.
    await goTab('tuner');
    await page.waitForTimeout(250);
    check(`${P} tuner: start label (no emoji)`, (await page.textContent('.tn-start')).trim(), 'Start tuner');
    check(`${P} tuner: mic picker defaults to system`, await page.$eval('.tn-mic', (s) => `${s.value}|${s.options[0].textContent}`), '|System default');
    await page.click('.tn-start');
    await page.waitForTimeout(2000);
    check(`${P} tuner: note`, (await page.textContent('.tn-note')).trim(), 'A2');
    check(`${P} tuner: cents`, (await page.textContent('.tn-cents')).trim(), /^\+(7\.[5-9]|8\.[0-5]) ¢$/);
    check(`${P} tuner: stop label`, (await page.textContent('.tn-start')).trim(), 'Stop');
    check(`${P} tuner: mic picker lists the microphone`, await page.$eval('.tn-mic', (s) => s.options.length > 1), true);
    // Picking a microphone saves it and restarts the tuner with it.
    const micId = await page.$eval('.tn-mic', (s) => s.options[1].value);
    await page.selectOption('.tn-mic', micId);
    await page.waitForTimeout(1500);
    check(`${P} tuner: chosen mic saved`, await page.evaluate(() => FS.settings.tuner.mic), micId);
    check(`${P} tuner: still detects with chosen mic`, (await page.textContent('.tn-note')).trim(), 'A2');
    await page.selectOption('.tn-mic', '');
    await page.waitForTimeout(300);
    await shot('tuner');
    await goTab('scales');
    await page.waitForTimeout(150);
    check(`${P} tuner: mic released on leaving tab`, (await page.textContent('.tn-start')).trim(), /Start tuner/);
    // Practice calendars are for the desktop/Android apps only (tests/android.browser.js covers them).
    check(`${P} web: no practice calendars, no metronome time kept`, await page.evaluate(() => `${document.querySelectorAll('.heatmap').length} ${JSON.stringify(FS.settings.metronome.usage)}`), '0 null');

    await ctx.close();
  }

  // 60-second challenge, with a fake clock so it doesn't take a minute.
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const { openSettings, closeSettings, inSettings } = settingsHelpers(page);
    page.on('pageerror', (e) => failures.push(`[challenge] page error: ${e.message}`));
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000); // only runFor moves time on, so real delays don't leak into the timers
    await page.goto(url + '#trainer');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.clock.runFor(500);
    await page.click('#panel-trainer .tr-score-actions button:has-text("60-second challenge")');
    for (let i = 0; i < 3; i++) {
      const pc = await page.evaluate(() => +document.querySelector('#panel-trainer .note').dataset.midi % 12);
      await page.click(`#panel-trainer .tr-answer[data-pc="${pc}"]`);
      await page.clock.runFor(400);
    }
    await page.clock.runFor(61000);
    check('[challenge] result', await page.textContent('#panel-trainer .tr-prompt-text'), /^⏱ Time! 3 correct out of 3 — new best!/);
    check('[challenge] best saved', await page.evaluate(() => String(JSON.parse(localStorage.getItem('fretbored:v1')).trainer.bestTimed.name)), '3');
    await ctx.close();
  }

  // Trainer answer speed: points, average time, saved per-note times and the slow flag (fake clock).
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const { openSettings, closeSettings, inSettings } = settingsHelpers(page);
    page.on('pageerror', (e) => failures.push(`[speed] page error: ${e.message}`));
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000); // only runFor moves time on, so real delays don't leak into the timers
    await page.goto(url + '#trainer');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.clock.runFor(500);
    const prompt = () => page.textContent('#panel-trainer .tr-prompt-text');
    const answerAfter = async (ms) => {
      await page.clock.runFor(ms);
      const pc = await page.evaluate(() => +document.querySelector('#panel-trainer .note').dataset.midi % 12);
      await page.click(`#panel-trainer .tr-answer[data-pc="${pc}"]`);
      return pc;
    };
    await page.click('#panel-trainer .tr-score-actions button:has-text("Reset score")'); // a fresh question, now
    await answerAfter(1000);
    check('[speed] quick answer: full bonus', await prompt(), /· 1\.\d s · \+100$/);
    await page.clock.runFor(800);
    const pc = await answerAfter(3750);
    check('[speed] slower answer: part bonus', await prompt(), /· 3\.\d s · \+7\d$/);
    const vals = await page.$$eval('#panel-trainer .tr-stat-val', (els) => els.map((e) => e.textContent));
    check('[speed] points and average time', `${vals[0]} ${vals[4]}`, /^17\d 2\.\d s$/);
    await page.clock.runFor(500);
    const rec = await page.evaluate((pc) => JSON.parse(localStorage.getItem('fretbored:v1')).trainer.stats.notes[pc], pc);
    check('[speed] time saved with the note', String(rec.length === 4 && rec[2] >= 3750 && rec[3] >= 1), 'true');
    // Seeded history: C answered far slower than the rest is flagged slow.
    await page.evaluate(() => {
      const notes = {};
      for (let pc = 0; pc < 12; pc++) notes[pc] = pc === 0 ? [10, 10, 50000, 10] : [10, 10, 15000, 10];
      FS.settings.trainer.stats.notes = notes;
      FS.save();
    });
    await page.clock.runFor(500);
    await page.reload();
    await page.clock.runFor(500);
    const flags = await page.$$eval('#panel-trainer .tr-acc', (els) => els.slice(0, 12).map((e) => (e.querySelector('.tr-weak') || {}).textContent || '-'));
    check('[speed] slow note flagged', flags.join(' '), /^🐢 slow( -){11}$/);
    check('[speed] note time shown', (await page.textContent('#panel-trainer .tr-acc .tr-acc-val')).trim(), '100% of 10 · 5.0 s');
    await ctx.close();
  }

  // Arpeggio playback settings survive leaving the app straight after a change (saved on hide/unload,
  // not only after the 150 ms batching delay), and the Down direction plays the shape top to bottom.
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const { openSettings, closeSettings, inSettings } = settingsHelpers(page);
    page.on('pageerror', (e) => failures.push(`[arp-settings] page error: ${e.message}`));
    await page.goto(url + '#arpeggios');
    await page.waitForTimeout(300);
    await inSettings(async () => {
      await page.click('#settings-dialog .seg[aria-label="Direction"] button:has-text("Down")');
      await page.click('#settings-dialog .seg[aria-label="Playback speed"] button:has-text("Shred")');
    });
    check('[arp-settings] Down plays top to bottom', await page.$$eval('#panel-arpeggios .tab-note text', (t) => t.map((x) => x.textContent).join(' ')), '3 0 1 0 2 3 3 0');
    // Choosing another root while an arpeggio plays doesn't stop it; Play starts it over.
    await page.click('.now-bar.show .nb-action');
    await page.waitForTimeout(200);
    await page.$eval('#panel-arpeggios .root-pills .pill[data-pc="7"]', (b) => b.scrollIntoView({ block: 'center' }));
    await page.click('#panel-arpeggios .root-pills .pill[data-pc="7"]');
    await page.waitForTimeout(100);
    check('[arp-settings] changing root keeps playing', (await page.textContent('.now-bar.show .nb-action')).trim(), '▶ Play');
    await page.click('.now-bar.show .nb-action');
    await page.waitForTimeout(100);
    check('[arp-settings] play again starts over', (await page.textContent('.now-bar.show .nb-action')).trim(), '▶ Play');
    await page.reload(); // immediately — before the batched save would have run
    await page.waitForTimeout(400);
    check('[arp-settings] speed and direction kept', await page.evaluate(() => `${FS.settings.arpeggios.speed} ${FS.settings.arpeggios.order}`), 'shred down');
    check('[arp-settings] buttons show them', await page.$$eval('#settings-dialog .seg button.active', (b) => b.map((x) => x.textContent).filter((x) => ['Down', 'Shred'].includes(x)).join(' ')), 'Down Shred');
    await ctx.close();
  }

  // Backup: export everything to a file, import it back (here: an edited copy) after a confirm.
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const { openSettings, closeSettings, inSettings } = settingsHelpers(page);
    page.on('pageerror', (e) => failures.push(`[backup] page error: ${e.message}`));
    await page.goto(url + '#trainer');
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      FS.settings.trainer.stats.days['2026-01-02'] = [60, 55];
      FS.settings.trainer.stats.streak = { count: 4, last: '2026-01-02', best: 9 };
      FS.save();
    });
    await openSettings();
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#settings-dialog button:has-text("Export")')]);
    await closeSettings();
    check('[backup] file name', download.suggestedFilename(), /^fretbored-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const file = await download.path();
    const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('[backup] export has the trainer history and streak', `${backup.app} ${JSON.stringify(backup.settings.trainer.stats.days['2026-01-02'])} best ${backup.settings.trainer.stats.streak.best}`, 'fretbored [60,55] best 9');
    // Import an edited copy: different theme and streak.
    backup.settings.theme = 'dracula';
    backup.settings.trainer.stats.streak.best = 12;
    const edited = path.join(os.tmpdir(), `fretbored-backup-test-${process.pid}.json`);
    fs.writeFileSync(edited, JSON.stringify(backup));
    page.once('dialog', (d) => d.accept());
    await openSettings();
    await page.setInputFiles('#settings-dialog input[type="file"]', edited);
    await page.waitForLoadState('load');
    await page.waitForTimeout(500);
    check('[backup] imported theme', await page.$eval('html', (e) => e.dataset.theme), 'dracula');
    check('[backup] imported streak', (await page.textContent('#panel-trainer .tr-streak-best')).trim(), 'Best: 12 days');
    check('[backup] confirmation', (await page.textContent('#toast')).trim(), 'Backup imported');
    // A file that is not a backup is refused and changes nothing.
    fs.writeFileSync(edited, JSON.stringify({ hello: 1 }));
    page.once('dialog', (d) => d.accept());
    await openSettings();
    await page.setInputFiles('#settings-dialog input[type="file"]', edited);
    await page.waitForTimeout(400);
    check('[backup] wrong file refused', (await page.textContent('#settings-dialog .settings-status')).trim(), 'This file is not a Fretbored backup.');
    await closeSettings();
    check('[backup] nothing changed', await page.$eval('html', (e) => e.dataset.theme), 'dracula');
    fs.unlinkSync(edited);
    await ctx.close();
  }

  // Daily streak: 50 notes a day. History from before streaks existed is turned into a streak;
  // reaching today's 50th note extends it.
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const { openSettings, closeSettings, inSettings } = settingsHelpers(page);
    page.on('pageerror', (e) => failures.push(`[streak] page error: ${e.message}`));
    await page.goto(url + '#trainer');
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const key = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      const saved = JSON.parse(localStorage.getItem('fretbored:v1'));
      // 4 days ago 80 (then a gap), 2 days ago 55, yesterday 60, today 49 so far.
      saved.trainer.stats = { notes: {}, pos: {}, days: { [key(4)]: [80, 70], [key(2)]: [55, 50], [key(1)]: [60, 58], [key(0)]: [49, 45] } };
      saved.trainer.mode = 'name';
      localStorage.setItem('fretbored:v1', JSON.stringify(saved));
    });
    await page.reload();
    await page.waitForTimeout(400);
    check('[streak] rebuilt from history', (await page.textContent('#panel-trainer .tr-streak-num')).trim(), '🔥 2-day streak');
    check('[streak] today so far', (await page.textContent('#panel-trainer .tr-goal-text')).trim(), 'Today: 49 / 50 notes — keep the streak going');
    const pc = await page.evaluate(() => +document.querySelector('#panel-trainer .note').dataset.midi % 12);
    await page.click(`#panel-trainer .tr-answer[data-pc="${pc}"]`);
    await page.waitForTimeout(200);
    check('[streak] 50th note extends it', (await page.textContent('#panel-trainer .tr-streak-num')).trim(), '🔥 3-day streak');
    check('[streak] goal reached', (await page.textContent('#panel-trainer .tr-goal-text')).trim(), '✓ Today: 50 notes — goal reached');
    check('[streak] score card', (await page.textContent('#panel-trainer .tr-stats')).includes('🔥 3'), true);
    check('[streak] best', (await page.textContent('#panel-trainer .tr-streak-best')).trim(), 'Best: 3 days');
    check('[streak] goal days highlighted', String(await page.$$eval('#panel-trainer .tr-day.goal', (d) => d.length)), '4');
    await page.waitForTimeout(300);
    check('[streak] saved', await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('fretbored:v1')).trainer.stats.streak.count)), '3');
    await ctx.close();
  }
  await browser.close();
  fs.unlinkSync(wav);

  if (failures.length) {
    console.error(`\n${failures.length} failure(s):\n` + failures.join('\n'));
    process.exit(1);
  }
  console.log('\nBrowser smoke test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
