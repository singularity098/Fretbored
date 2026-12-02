// Tests the system-Electron package (desktop/make-single.js): builds the .run, then runs it with
// a throwaway HOME and desktop/node_modules' Electron on PATH under a versioned name (as Arch's
// electron45), checks the app window loads from the unpacked archive, --install / --uninstall, and
// the message when no Electron is found. Run after `npm ci` in desktop/:
//   xvfb-run -a -s "-screen 0 1600x1000x24" node tests/desktop.single.js
'use strict';
const { execFileSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const desktop = path.join(__dirname, '..', 'desktop');
const version = require(path.join(desktop, 'package.json')).version;
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};

(async () => {
  execFileSync('npm', ['run', '-s', 'dist:single'], { cwd: desktop, stdio: 'inherit' });
  const run = path.join(desktop, 'dist', `Fretbored-${version}-linux-any.run`);
  check(fs.statSync(run).size < 2e6, `package is small (${(fs.statSync(run).size / 1024).toFixed(0)} KB)`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-single-'));
  const home = path.join(tmp, 'home');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.symlinkSync(path.join(desktop, 'node_modules', 'electron', 'dist', 'electron'), path.join(bin, 'electron45'));
  const env = { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` };
  delete env.NODE_OPTIONS;
  delete env.XDG_CACHE_HOME;
  delete env.XDG_DATA_HOME;
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_STATE_HOME;

  const child = spawn(run, ['--no-sandbox', '--remote-debugging-port=9337'], { env, stdio: 'ignore' });
  let browser = null;
  for (let i = 0; i < 60 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500));
    browser = await chromium.connectOverCDP('http://127.0.0.1:9337').catch(() => null);
  }
  check(!!browser, 'the app starts with the system Electron');
  if (browser) {
    let page = null;
    for (let i = 0; i < 40 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('/web/index.html'));
      if (!page) await new Promise((r) => setTimeout(r, 250));
    }
    check(!!page && /\.cache\/fretbored\/fretbored-.*\.asar\/web\/index\.html/.test(page.url()), 'page loads from the unpacked archive');
    if (page) {
      await page.waitForFunction(() => window.FS && window.FS.settings && window.fbDesktop, null, { timeout: 15000 }).catch(() => {});
      check(await page.evaluate(() => !!(window.FS && window.FS.settings && window.fbDesktop)), 'app and desktop bridge are running');
    }
    await browser.close().catch(() => {});
  }
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
  const cached = fs.readdirSync(path.join(home, '.cache', 'fretbored'));
  check(cached.length === 1 && cached[0].startsWith(`fretbored-${version}-`), `archive cached (${cached.join(', ')})`);
  check(fs.existsSync(path.join(home, '.config', 'fretbored', 'settings.json.gz')), 'settings file written');

  const install = spawnSync(run, ['--install'], { env, encoding: 'utf8' });
  const entry = path.join(home, '.local', 'share', 'applications', 'fretbored.desktop');
  const icon = path.join(home, '.local', 'share', 'icons', 'hicolor', '512x512', 'apps', 'fretbored.png');
  check(install.status === 0 && fs.existsSync(entry) && fs.readFileSync(entry, 'utf8').includes(`Exec="${run}"`), '--install adds the menu entry');
  check(fs.existsSync(icon) && fs.readFileSync(icon).equals(fs.readFileSync(path.join(__dirname, '..', 'assets', 'icons', 'icon-512.png'))), '--install adds the icon');
  const uninstall = spawnSync(run, ['--uninstall'], { env, encoding: 'utf8' });
  check(uninstall.status === 0 && !fs.existsSync(entry) && !fs.existsSync(icon), '--uninstall removes them');

  const none = spawnSync(run, [], { env: { ...env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  check(none.status === 1 && /Electron is not installed/.test(none.stderr), 'clear message without Electron');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\n${failed} check(s) failed` : '\nall single-package checks passed');
  process.exit(failed ? 1 : 0);
})();
