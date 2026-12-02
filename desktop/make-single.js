// Builds the "system Electron" package: one executable file, dist/Fretbored-<version>-linux-any.run,
// that runs the app with the Electron installed on the computer instead of bundling Chromium (the
// AppImage, ~120 MB, brings its own; this is well under 1 MB). Owner's request for CachyOS, where
// `pacman -S electron` provides it. Run by `npm run dist:single`, after copy-web.js.
//
// The file is a shell script with the app appended as an Electron .asar archive. The script
// unpacks the archive once into ~/.cache/fretbored (Electron can't read it from inside the script)
// and runs `electron <archive>`. `--install` adds a menu entry and icon, `--uninstall` removes them.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const asar = require('@electron/asar'); // comes with electron-builder

const pkg = require('./package.json');
const out = path.join(__dirname, 'dist', `Fretbored-${pkg.version}-linux-any.run`);
const stage = path.join(__dirname, 'dist', 'single-stage');
const archive = path.join(__dirname, 'dist', 'single.asar');

if (!fs.existsSync(path.join(__dirname, 'web', 'index.html'))) {
  console.error('desktop/web/ is missing: run `node copy-web.js` first (npm run dist:single does).');
  process.exit(1);
}

// The archive holds what electron-builder packs into the AppImage, plus a minimal package.json.
// desktopName gives the window the class / Wayland app id "fretbored", matching the menu entry.
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
for (const name of pkg.build.files) {
  const src = name.replace(/\/\*\*\/\*$/, '');
  fs.cpSync(path.join(__dirname, src), path.join(stage, src), { recursive: true });
}
const appPkg = {
  name: pkg.name,
  productName: pkg.productName,
  version: pkg.version,
  description: pkg.description,
  main: pkg.main,
  desktopName: 'fretbored.desktop',
};
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(appPkg, null, 2) + '\n');

(async () => {
  await asar.createPackage(stage, archive);
  const payload = fs.readFileSync(archive);
  const id = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 12);
  const icon = fs.readFileSync(path.join(__dirname, '..', 'assets', 'icons', 'icon-512.png')).toString('base64');

  // OFFSET is padded to a fixed width so filling it in doesn't move the payload.
  const PLACEHOLDER = 'OFFSET_PLACEHOLDER';
  let script = fs
    .readFileSync(path.join(__dirname, 'single-launcher.sh'), 'utf8')
    .replaceAll('@VERSION@', pkg.version)
    .replace('@ID@', id)
    .replace('@ICON@', icon.replace(/.{76}/g, '$&\n'))
    .replace('@OFFSET@', PLACEHOLDER);
  const offset = Buffer.byteLength(script) + 1; // tail -c +N counts from 1
  script = script.replace(PLACEHOLDER, String(offset).padStart(PLACEHOLDER.length, '0'));
  if (Buffer.byteLength(script) + 1 !== offset) throw new Error('launcher length changed');

  fs.writeFileSync(out, Buffer.concat([Buffer.from(script), payload]), { mode: 0o755 });
  fs.rmSync(stage, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  console.log(`${path.relative(process.cwd(), out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
