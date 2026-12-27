// Linux desktop app (desktop/, Electron) end to end, under X11:
//   cd desktop && npm ci && cd .. && xvfb-run -a -s "-screen 0 1600x1000x24" node tests/desktop.electron.js
// Needs openbox and xdotool (apt) for the window-manager checks; without them those are skipped.
// Uses a throwaway HOME, so the real settings and window state are never touched.
'use strict';

const { _electron: electron } = require('playwright');
const { execSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'desktop');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-desktop-'));
const SETTINGS = path.join(HOME, '.config/fretbored/settings.json.gz');
const STATE = path.join(HOME, '.local/state/fretbored/window.json');

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (cmd) => {
  try {
    execSync(`command -v ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
};
const sh = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const readSettings = () => JSON.parse(zlib.gunzipSync(fs.readFileSync(SETTINGS)).toString());
const readState = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));

async function launch() {
  const env = { ...process.env, HOME, XDG_CONFIG_HOME: '', XDG_STATE_HOME: '' };
  delete env.WAYLAND_DISPLAY; // always X11 here
  delete env.NODE_OPTIONS;
  const executablePath = require(path.join(APP, 'node_modules', 'electron'));
  const app = await electron.launch({ executablePath, cwd: APP, args: ['.', '--no-sandbox'], env });
  // Two views: the title bar and the page.
  let page = null;
  let bar = null;
  for (let i = 0; i < 50 && !(page && bar); i++) {
    for (const p of app.windows()) {
      if (p.url().endsWith('/titlebar.html')) bar = p;
      else if (/\/index\.html(#|$)/.test(p.url())) page = p;
    }
    if (!(page && bar)) await sleep(200);
  }
  await page.waitForFunction(() => window.FS && document.querySelector('#settings-dialog'));
  await sleep(500);
  return { app, page, bar };
}

const winId = () => sh('xdotool search --sync --name "^Fretbored$" | head -1');
const geometry = (id) => {
  const out = sh(`xdotool getwindowgeometry --shell ${id}`);
  const g = {};
  for (const line of out.split('\n')) {
    const [k, v] = line.split('=');
    g[k] = Number(v);
  }
  return g;
};

(async () => {
  const wm = has('openbox') && has('xdotool') ? spawn('openbox', [], { stdio: 'ignore' }) : null;
  if (wm) await sleep(800);
  else console.log('skip window-manager checks (needs openbox + xdotool)');

  /* ---------------- First launch */
  let { app, page, bar } = await launch();

  ok(await bar.evaluate(() => document.querySelectorAll('button').length === 3), 'title bar has minimise, maximise and close');
  const viewTop = await page.evaluate(() => window.screenY !== undefined && innerHeight);
  ok(viewTop > 0, 'page view is laid out');
  ok(await page.evaluate(() => typeof window.require === 'undefined' && typeof window.process === 'undefined'), 'page has no Node access');

  await sleep(500);
  ok(await page.evaluate(() => !document.activeElement.matches('.brand')), 'the logo has no focus box at launch');

  // Settings go to the gzipped file.
  await page.evaluate(() => {
    FS.settings.theme = 'light';
    FS.save();
    document.documentElement.dataset.theme = 'light';
  });
  await sleep(600);
  ok(fs.existsSync(SETTINGS), 'settings file written');
  const s1 = readSettings();
  ok(s1.app === 'fretbored' && s1.settings && s1.settings.theme === 'light', 'settings file holds the saved settings (Backup format)');

  // Theme colours reach the title bar.
  const pageBg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
  await sleep(300);
  const barBg = await bar.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
  ok(pageBg && barBg === pageBg, `title bar follows the theme (${barBg} = ${pageBg})`);

  // Desktop section in Settings.
  ok(await page.evaluate(() => !!document.querySelector('#desktop-settings')), 'Settings has a Desktop app section');
  ok(await page.evaluate(() => /settings\.json\.gz/.test(document.querySelector('#settings-dialog').textContent)), 'Backup says where the settings file is');

  // Zoom keys.
  await page.keyboard.press('Control+Equal');
  await sleep(300);
  const zoomed = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getZoomFactor()));
  ok(zoomed.includes(1.1), `Ctrl+= zooms to 110% (${zoomed})`);
  await page.keyboard.press('Control+0');
  await sleep(300);

  // Frame-rate overlay.
  await page.keyboard.press('Control+Shift+F');
  await sleep(1300);
  const fpsText = await page.evaluate(() => document.querySelector('#fb-fps') && document.querySelector('#fb-fps').textContent);
  ok(/fps/.test(fpsText || '') && /Chromium/.test(fpsText || ''), 'Ctrl+Shift+F shows the frame-rate overlay');
  await page.keyboard.press('Control+Shift+F');

  // Microphone for the tuner.
  const perm = await page.evaluate(() => navigator.permissions.query({ name: 'microphone' }).then((p) => p.state).catch((e) => String(e)));
  ok(perm === 'granted', `microphone permission granted (${perm})`);
  // MIDI for drum timing: Electron asks for it as 'midiSysex' even with sysex: false. Without MIDI
  // hardware/ALSA the request may still fail, but never as a refusal.
  const midi = await page.evaluate(() => Promise.race([
    navigator.requestMIDIAccess({ sysex: false }).then(() => 'ok', (e) => e.name),
    new Promise((r) => setTimeout(() => r('timeout'), 5000)),
  ]));
  ok(midi !== 'NotAllowedError' && midi !== 'SecurityError', `MIDI access not refused (${midi})`);
  // Web Audio runs without a click (autoplay policy).
  const audio = await page.evaluate(async () => {
    const ctx = FS.audio.ctx();
    await ctx.resume().catch(() => {});
    return ctx.state;
  });
  ok(audio === 'running', `audio context running (${audio})`);

  // Outside links don't navigate the app.
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.href = 'https://example.com/';
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
  });
  await sleep(300);
  ok(/\/index\.html(#|$)/.test(page.url()) && app.windows().length === 2, 'outside links open elsewhere, not in the app');

  if (wm) {
    const id = winId();
    const g0 = geometry(id);
    // Drag the title bar.
    sh(`xdotool mousemove ${g0.X + 300} ${g0.Y + 15} mousedown 1`);
    for (let i = 0; i < 10; i++) {
      sh('xdotool mousemove_relative 10 6');
      await sleep(30);
    }
    sh('xdotool mouseup 1');
    await sleep(500);
    const g1 = geometry(id);
    ok(Math.abs(g1.X - g0.X - 100) < 15 && Math.abs(g1.Y - g0.Y - 60) < 15, `dragging the title bar moves the window (${g0.X},${g0.Y} → ${g1.X},${g1.Y})`);

    // Resize from the bottom-right corner.
    sh(`xdotool mousemove ${g1.X + g1.WIDTH - 2} ${g1.Y + g1.HEIGHT - 2} mousedown 1`);
    for (let i = 0; i < 10; i++) {
      sh('xdotool mousemove_relative 8 5');
      await sleep(30);
    }
    sh('xdotool mouseup 1');
    await sleep(500);
    const g2 = geometry(id);
    ok(g2.WIDTH > g1.WIDTH + 40 && g2.HEIGHT > g1.HEIGHT + 10, `the corner resizes the window (${g1.WIDTH}×${g1.HEIGHT} → ${g2.WIDTH}×${g2.HEIGHT})`);

    // The top edge of the title bar resizes too (it isn't part of the drag area).
    sh(`xdotool mousemove ${g2.X + 400} ${g2.Y + 1} mousedown 1`);
    for (let i = 0; i < 10; i++) {
      sh('xdotool mousemove_relative 0 -5');
      await sleep(30);
    }
    sh('xdotool mouseup 1');
    await sleep(500);
    const g3 = geometry(id);
    ok(g3.HEIGHT > g2.HEIGHT + 20 && g3.Y < g2.Y - 20, `the top edge resizes the window (${g2.HEIGHT} → ${g3.HEIGHT} high)`);

    // Double-click the title bar maximises; the maximise button restores.
    sh(`xdotool mousemove ${g3.X + 300} ${g3.Y + 15} click --repeat 2 --delay 80 1`);
    await sleep(700);
    ok(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isMaximized()), 'double-clicking the title bar maximises');
    ok(await bar.evaluate(() => document.body.classList.contains('max')), 'maximise button shows the restore icon');
    await bar.click('button[data-a="maximize"]');
    await sleep(700);
    ok(!(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isMaximized())), 'maximise button restores');
    await bar.click('button[data-a="maximize"]');
    await sleep(700);
  }

  // A pending save is flushed when the title bar's close button closes the window.
  await page.evaluate(() => {
    FS.settings.theme = 'dracula';
    FS.save(); // debounced 150 ms — the close must not lose it
  });
  const closed = app.waitForEvent('close');
  await bar.click('button[data-a="close"]');
  await closed;
  ok(readSettings().settings.theme === 'dracula', 'closing saves a pending change');
  const st = readState();
  ok(st.width >= 200 && st.height >= 200, `window state saved (${st.width}×${st.height}${st.maximized ? ', maximised' : ''})`);
  if (wm) ok(st.maximized === true, 'maximised state saved');

  /* ---------------- Second launch: restores and reads the file */
  // Change the file on disk as a sync tool would; the app must take it at launch.
  const s2 = readSettings();
  s2.settings.theme = 'solarized';
  fs.writeFileSync(SETTINGS, zlib.gzipSync(JSON.stringify(s2)));
  ({ app, page, bar } = await launch());
  ok(await page.evaluate(() => FS.settings.theme === 'solarized'), 'the settings file wins over localStorage at launch');
  if (wm) ok(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isMaximized()), 'maximised state restored');
  if (wm) {
    // The views must fill the maximised window, even if the 'resize' never came (KDE Wayland).
    const fill = await app.evaluate(({ BaseWindow }) => {
      const w = BaseWindow.getAllWindows()[0];
      const c = w.getContentBounds();
      return w.contentView.children.every((v) => v.getBounds().width === c.width) &&
        w.contentView.children.reduce((h, v) => h + v.getBounds().height, 0) === c.height;
    });
    ok(fill, 'title bar and page fill the restored maximised window');
  }

  // A change synced in while running is loaded when the window gets focus.
  const s3 = readSettings();
  s3.settings.theme = 'dracula';
  await sleep(50);
  fs.writeFileSync(SETTINGS, zlib.gzipSync(JSON.stringify(s3)));
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].emit('focus'));
  await page.waitForLoadState('load');
  await sleep(1500);
  const p2 = app.windows().find((p) => /\/index\.html(#|$)/.test(p.url()));
  ok(await p2.evaluate(() => window.FS && FS.settings.theme === 'dracula'), 'a synced change is loaded on focus');

  await app.close();
  if (wm) wm.kill();
  fs.rmSync(HOME, { recursive: true, force: true });
  console.log(failures ? `\n${failures} failure(s)` : '\nall desktop checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
