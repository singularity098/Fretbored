// Android app test, page side: serves the web app the way MainActivity does (the
// https://appassets.androidplatform.net origin, fb-android.js inserted before the first script) and
// stands in a fake window.fbAndroid bridge, then checks the sync-folder settings file, the metronome
// service hook, backup export, the back button, the system-bar colour and the "Android app" section.
// The native side (WebView, foreground service, Storage Access Framework) needs a phone or an
// emulator — this container has neither.
//
// Run with: node tests/android.browser.js   (needs Playwright + Chromium, like smoke.browser.js)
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
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://appassets.androidplatform.net/';

const failures = [];
const check = (label, actual, expected) => {
  const ok = expected instanceof RegExp ? expected.test(String(actual)) : actual === expected;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(actual).slice(0, 90)}`);
  if (!ok) failures.push(`${label}: expected ${expected}, got ${actual}`);
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

// The fake native side. Its state (the "folder" and its file, and a log of calls) lives in
// localStorage under its own key, so it survives the page's reloads like the real app's does.
function fakeBridge() {
  const KEY = 'test:bridge';
  const set = Storage.prototype.setItem;
  const load = () => JSON.parse(localStorage.getItem(KEY) || '{"folder":null,"file":null,"calls":[]}');
  const store = (s) => set.call(localStorage, KEY, JSON.stringify(s));
  const log = (name, ...args) => {
    const s = load();
    s.calls.push([name, ...args]);
    store(s);
  };
  window.fbAndroid = {
    settingsFile: () => load().file,
    settingsWrite: (text) => {
      const s = load();
      s.file = text;
      s.calls.push(['settingsWrite']);
      store(s);
    },
    folderName: () => load().folder,
    chooseFolder: () => log('chooseFolder'),
    forgetFolder: () => {
      const s = load();
      s.folder = null;
      s.calls.push(['forgetFolder']);
      store(s);
    },
    metronome: (on) => log('metronome', on),
    colors: (argb) => log('colors', argb),
    saveFile: (name, mime, text) => log('saveFile', name, mime, text),
    version: () => '9.9.9',
  };
}

(async () => {
  const browser = await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await ctx.route(`${ORIGIN}**`, (route) => {
    let p = new URL(route.request().url()).pathname;
    if (p === '/') p = '/index.html';
    const file = p === '/fb-android.js' ? path.join(root, 'android/app/src/main/assets/fb-android.js') : path.join(root, p);
    if (!file.startsWith(root) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(file);
    if (p === '/index.html') {
      const html = body.toString();
      const at = html.indexOf('<script');
      body = html.slice(0, at) + '<script src="fb-android.js"></script>\n  ' + html.slice(at);
    }
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body });
  });
  await ctx.addInitScript(fakeBridge);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && failures.push(`console error: ${m.text()}`));
  page.on('dialog', (d) => (page.answer === false ? d.dismiss() : d.accept()));

  const bridge = () => page.evaluate(() => JSON.parse(localStorage.getItem('test:bridge') || '{"calls":[]}'));
  const resetCalls = () => page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('test:bridge'));
    s.calls = [];
    Storage.prototype.setItem.call(localStorage, 'test:bridge', JSON.stringify(s));
  });
  const calls = async (name) => (await bridge()).calls.filter((c) => c[0] === name);
  const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem('fretbored:v1') || 'null'));
  const loaded = async () => {
    await page.waitForFunction(() => window.FS && FS.settings && document.querySelector('#android-settings'));
    await page.waitForTimeout(300);
  };

  // 1. First launch, no sync folder.
  await page.goto(ORIGIN + 'index.html');
  await loaded();
  check('page script loaded first', await page.evaluate(() => typeof window.fbAndroidBack), 'function');
  check('no service worker in the app', await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length)), 0);
  check('no manifest link in the app', await page.evaluate(() => !!document.querySelector('link[rel=manifest]')), false);
  const colors = await calls('colors');
  check('system bars get the Dark theme background', colors.length ? (colors[colors.length - 1][1] >>> 0).toString(16) : 'none', 'ff0c0f14');
  check('Android section says no folder', await page.textContent('#android-settings'), /Sync folder: none/);
  check('About shows the version', await page.textContent('#about-dialog'), /Version 9\.9\.9/);
  check('Stop syncing hidden without a folder', await page.evaluate(() => [...document.querySelectorAll('#android-settings button')].find((b) => /Stop/.test(b.textContent)).hidden), true);

  // Theme change → new bar colour.
  await resetCalls();
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(100);
  const light = await calls('colors');
  check('theme change sends the new background', light.length ? (light[light.length - 1][1] >>> 0).toString(16) : 'none', 'fff5f6fa');
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));

  // A setting change without a folder doesn't write a file.
  await resetCalls();
  await page.evaluate(() => {
    FS.settings.metronome.bpm = 101;
    FS.save();
  });
  await page.waitForTimeout(400);
  check('no file writes without a folder', (await calls('settingsWrite')).length, 0);

  // 2. Choosing an empty folder writes the current settings there.
  await page.evaluate(() => {
    document.getElementById('settings-btn').click();
  });
  await page.click('#android-settings button:has-text("Choose sync folder")');
  check('Choose sync folder asks the native side', (await calls('chooseFolder')).length, 1);
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('test:bridge'));
    s.folder = 'Sync/Fretbored';
    Storage.prototype.setItem.call(localStorage, 'test:bridge', JSON.stringify(s));
    fbAndroidFolderChosen({ name: 'Sync/Fretbored', text: null });
  });
  let b = await bridge();
  check('empty folder gets this phone’s settings', b.file ? JSON.parse(b.file).settings.metronome.bpm : null, 101);
  check('file uses the Backup layout', b.file ? JSON.parse(b.file).app : null, 'fretbored');
  check('Android section names the folder', await page.textContent('#android-settings'), /Sync folder: Sync\/Fretbored/);

  // Later changes go to the file too.
  await page.evaluate(() => {
    FS.settings.metronome.bpm = 102;
    FS.save();
  });
  await page.waitForTimeout(400);
  b = await bridge();
  check('a setting change is written to the folder', JSON.parse(b.file).settings.metronome.bpm, 102);

  // 3. Back button: closes the Settings dialog, then reports nothing to close.
  check('back closes the settings dialog', await page.evaluate(() => fbAndroidBack()), true);
  check('About stays below the Android section', await page.evaluate(() => document.getElementById('android-settings').nextElementSibling.className), 'settings-about');
  check('dialog is closed', await page.evaluate(() => document.getElementById('settings-dialog').open), false);
  check('back with nothing open is not handled', await page.evaluate(() => fbAndroidBack()), false);

  // An opened-out section (more chord types) isn't a menu: back must not fold it up.
  await page.evaluate(() => {
    FS.showTab('chords');
    document.querySelector('#panel-chords [aria-expanded]').click();
  });
  check('back leaves "Advanced" chords open', await page.evaluate(() => [fbAndroidBack(), FS.settings.chords.advanced].join()), 'false,true');
  await page.evaluate(() => document.getElementById('theme-btn').click());
  check('back closes the theme menu', await page.evaluate(() => [fbAndroidBack(), document.getElementById('theme-menu').hidden].join()), 'true,true');

  await page.tap('#tool-btn');
  check('back closes the tool menu', await page.evaluate(() => [document.getElementById('tool-tabs').classList.contains('open'), fbAndroidBack(), document.getElementById('tool-tabs').classList.contains('open')].join()), 'true,true,false');

  await page.evaluate(() => (FS.showTab('metronome'), document.querySelector('.sub-btn').click()));
  check('back closes the subdivision menu', await page.evaluate(() => [fbAndroidBack(), document.querySelector('.sub-menu').hidden].join()), 'true,true');

  // 4. Backup export goes to Android's save dialog.
  await resetCalls();
  await page.evaluate(() => document.getElementById('settings-btn').click());
  await page.click('button:has-text("Export settings")');
  await page.waitForTimeout(300);
  const saves = await calls('saveFile');
  check('export hands the file to Android', saves.length, 1);
  check('export file name', saves[0] && saves[0][1], /^fretbored-backup-\d{4}-\d\d-\d\d\.json$/);
  check('export content', saves[0] && JSON.parse(saves[0][3]).settings.metronome.bpm, 102);
  await page.evaluate(() => fbAndroidBack());

  // 5. Metronome: start → service on, notification Stop → stops it.
  await resetCalls();
  await page.evaluate(() => FS.showTab('metronome'));
  await page.click('#panel-metronome .start-btn');
  await page.waitForTimeout(500);
  check('starting the metronome starts the service', JSON.stringify((await calls('metronome')).map((c) => c[1])), '[true]');
  // A sync from another device while it plays must not reload (that would cut it off).
  await page.evaluate(() => {
    const b = JSON.parse(localStorage.getItem('test:bridge'));
    const s = JSON.parse(b.file);
    s.settings.metronome.bpm = 150;
    b.file = JSON.stringify(s);
    Storage.prototype.setItem.call(localStorage, 'test:bridge', JSON.stringify(b));
    fbAndroidSettingsChanged(b.file);
  });
  await page.waitForTimeout(300);
  check('no sync reload while the metronome plays', await page.evaluate(() => FS.settings.metronome.bpm), 102);
  // …nor may a save made meanwhile overwrite the other device's settings in the folder.
  b = await bridge();
  await page.evaluate(() => {
    FS.settings.metronome.volume = 0.5;
    FS.save();
  });
  await page.waitForTimeout(300);
  check('no file write over a waiting sync', (await bridge()).file === b.file, true);
  let nav = page.waitForNavigation({ timeout: 3000 }).catch(() => null);
  await page.evaluate(() => FS.emit('metronome:stop'));
  await nav;
  await loaded();
  check('the waiting sync is loaded once the metronome stops', await page.evaluate(() => FS.settings.metronome.bpm), 150);
  await page.evaluate(() => FS.showTab('metronome'));
  check('notification Stop stops the metronome', await page.evaluate(() => document.querySelector('#panel-metronome .start-btn').classList.contains('running')), false);
  check('stopping ends the service', JSON.stringify((await calls('metronome')).map((c) => c[1])).slice(0, 11), '[true,false');

  // The notification's Start button — also when the page was reloaded on another tab meanwhile.
  await page.evaluate(() => FS.showTab('scales'));
  await page.waitForTimeout(300);
  await page.reload();
  await loaded();
  await resetCalls();
  await page.evaluate(() => FS.emit('metronome:start'));
  await page.waitForTimeout(400);
  check('notification Start starts the metronome', JSON.stringify((await calls('metronome')).map((c) => c[1])), '[true]');
  check('…without changing the tab', await page.evaluate(() => FS.settings.tab), 'scales');
  await page.evaluate(() => FS.emit('metronome:stop'));
  await page.waitForTimeout(200);

  // 6. Settings changed in the folder by another device → reload with them.
  nav = page.waitForNavigation();
  await page.evaluate(() => {
    // As another device's sync would: the file changes, then MainActivity hands over its text.
    const b = JSON.parse(localStorage.getItem('test:bridge'));
    const s = JSON.parse(b.file);
    s.settings.metronome.bpm = 133;
    b.file = JSON.stringify(s);
    Storage.prototype.setItem.call(localStorage, 'test:bridge', JSON.stringify(b));
    fbAndroidSettingsChanged(b.file);
  });
  await nav;
  await loaded();
  check('synced settings applied after reload', await page.evaluate(() => FS.settings.metronome.bpm), 133);
  check('sync toast shown', await page.evaluate(() => new Promise((r) => setTimeout(() => r(document.body.textContent.includes('Settings updated from the sync folder')), 400))), true);
  check('the reload resets the service', JSON.stringify((await calls('metronome')).slice(-1).map((c) => c[1])), '[false]');

  // 7. A new launch with a folder: the file wins over localStorage.
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('test:bridge'));
    const f = JSON.parse(s.file);
    f.settings.metronome.bpm = 77;
    s.file = JSON.stringify(f);
    Storage.prototype.setItem.call(localStorage, 'test:bridge', JSON.stringify(s));
    sessionStorage.clear(); // a new app start
  });
  await page.reload();
  await loaded();
  check('file wins at launch', await page.evaluate(() => FS.settings.metronome.bpm), 77);

  // 8. Choosing a folder that already has different settings: OK loads them…
  nav = page.waitForNavigation();
  await page.evaluate(() => {
    const f = JSON.parse(JSON.parse(localStorage.getItem('test:bridge')).file);
    f.settings.metronome.bpm = 88;
    f.exported = '2026-11-30T10:00:00.000Z';
    fbAndroidFolderChosen({ name: 'Other', text: JSON.stringify(f) });
  });
  await nav;
  await loaded();
  check('OK loads the folder’s settings', await page.evaluate(() => FS.settings.metronome.bpm), 88);

  // …and Cancel replaces them with the phone's.
  page.answer = false;
  await page.evaluate(() => {
    const f = JSON.parse(JSON.parse(localStorage.getItem('test:bridge')).file);
    f.settings.metronome.bpm = 99;
    fbAndroidFolderChosen({ name: 'Other', text: JSON.stringify(f) });
  });
  await page.waitForTimeout(300);
  page.answer = true;
  b = await bridge();
  check('Cancel keeps the phone’s settings', await page.evaluate(() => FS.settings.metronome.bpm), 88);
  check('Cancel writes them to the folder', JSON.parse(b.file).settings.metronome.bpm, 88);

  // 9. Stop syncing.
  await page.evaluate(() => document.getElementById('settings-btn').click());
  await page.click('#android-settings button:has-text("Stop syncing")');
  check('Stop syncing tells the native side', (await calls('forgetFolder')).length, 1);
  check('Android section says no folder again', await page.textContent('#android-settings'), /Sync folder: none/);

  await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR || require('os').tmpdir(), 'android-settings.png') });

  // 10. Practice calendars (apps only): Trainer shaded by notes answered, Metronome by time played.
  await page.evaluate(() => fbAndroidBack());
  await page.evaluate(() => {
    const today = FS.dayKey(new Date());
    const old = FS.dayKey(new Date(Date.now() - 400 * 864e5)); // older than a year: dropped
    FS.settings.trainer.stats = { notes: {}, pos: {}, days: { [today]: [60, 54] } };
    FS.settings.metronome.usage = { [today]: 1200, [old]: 60 };
    FS.saveNow();
  });
  await page.reload();
  await loaded();
  const cal = (tab) => page.evaluate((tab) => {
    const p = document.querySelector(`#panel-${tab}`);
    const cell = p.querySelector('.hm-cell.today');
    return { n: p.querySelectorAll('.heatmap').length, today: cell ? cell.getAttribute('class') : 'none', caption: p.querySelector('.hm-caption').textContent, cells: p.querySelectorAll('.hm-cell').length };
  }, tab);
  await page.evaluate(() => FS.showTab('trainer'));
  await page.waitForTimeout(300);
  let c = await cal('trainer');
  check('trainer: practice calendar shown', c.n, 1);
  check('trainer calendar: today shaded (goal reached)', c.today, 'hm-cell l3 today');
  check('trainer calendar: summary', c.caption, '1 practice day · 60 notes');
  check('trainer calendar: weeks fit the phone width', String(c.cells > 7 * 12 && c.cells <= 7 * 26), 'true');
  await page.click('#panel-trainer .hm-cell.today');
  check('trainer calendar: tapping a day shows it', (await cal('trainer')).caption, /: 60 notes, 90% correct — goal reached$/);
  await page.evaluate(() => FS.showTab('metronome'));
  await page.waitForTimeout(300);
  c = await cal('metronome');
  check('metronome: practice calendar shown', c.n, 1);
  check('metronome calendar: today shaded', c.today, 'hm-cell l3 today');
  check('metronome calendar: summary', c.caption, '1 day · 20 min in total');
  await page.click('#panel-metronome .start-btn');
  await page.waitForTimeout(2300);
  await page.click('#panel-metronome .start-btn');
  await page.waitForTimeout(200);
  const usage = await page.evaluate(() => FS.settings.metronome.usage);
  const todayKey = await page.evaluate(() => FS.dayKey(new Date()));
  check('metronome: play time added to today', usage[todayKey], 1202);
  check('metronome: history older than a year dropped', Object.keys(usage).length, 1);

  await browser.close();
  if (failures.length) {
    console.log(`\n${failures.length} failure(s):\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('\nAndroid page-side checks passed.');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
