#!/usr/bin/env node
// Renders the PNG app icons in assets/icons/ from assets/icon.svg and assets/icon-maskable.svg,
// and the Android launcher icon's foreground layer (android/app/src/main/res/mipmap-*/).
// Usage: node tools/make-icons.js   (needs Playwright + Chromium; dev-time only)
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
  console.error('Playwright not found (set PLAYWRIGHT_MODULE).');
  process.exit(2);
}

const root = path.join(__dirname, '..');
const OUT = [
  // [source svg, size, file]
  ['icon.svg', 192, 'icon-192.png'],
  ['icon.svg', 512, 'icon-512.png'],
  ['icon-maskable.svg', 512, 'icon-maskable-512.png'],
  ['icon-maskable.svg', 180, 'apple-touch-icon.png'], // iOS rounds the corners itself
];

// Android adaptive icon: the maskable artwork on a transparent layer, scaled into the 66/108
// safe circle (the background colour is in res/values/themes.xml, icon_bg = the maskable's).
const ANDROID = [['mdpi', 108], ['hdpi', 162], ['xhdpi', 216], ['xxhdpi', 324], ['xxxhdpi', 432]];
const androidSvg = () => fs.readFileSync(path.join(root, 'assets', 'icon-maskable.svg'), 'utf8')
  .replace(/<rect [^>]*\/>/, '')
  .replace('scale(0.78)', 'scale(0.6)');

(async () => {
  const exe = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch({ executablePath: exe });
  const page = await browser.newPage();
  for (const [src, size, file] of OUT) {
    const svg = fs.readFileSync(path.join(root, 'assets', src), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" `);
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    await page.screenshot({ path: path.join(root, 'assets', 'icons', file), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    console.log('wrote assets/icons/' + file);
  }
  for (const [dpi, size] of ANDROID) {
    const svg = androidSvg().replace('<svg ', `<svg width="${size}" height="${size}" `);
    const dir = path.join(root, 'android', 'app', 'src', 'main', 'res', `mipmap-${dpi}`);
    fs.mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    await page.screenshot({ path: path.join(dir, 'ic_launcher_foreground.png'), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    console.log(`wrote android mipmap-${dpi}/ic_launcher_foreground.png`);
  }
  await browser.close();
})();
