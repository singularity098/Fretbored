// Copies the web app (index.html, css/, js/, assets/) into desktop/web/ for packaging; the
// packaged app loads it from there. Run by `npm run dist`; web/ is not committed.
'use strict';
const fs = require('fs');
const path = require('path');

const repo = path.join(__dirname, '..');
const out = path.join(__dirname, 'web');
fs.rmSync(out, { recursive: true, force: true });
for (const name of ['index.html', 'css', 'js', 'assets']) {
  fs.cpSync(path.join(repo, name), path.join(out, name), { recursive: true });
}
require('../tools/write-version.js')(out);
console.log('Web files copied to', path.relative(process.cwd(), out) || '.');
