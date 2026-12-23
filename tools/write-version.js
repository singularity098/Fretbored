// Writes <dir>/js/version.js for a build: the version from desktop/package.json, the build number
// and channel from APP_BUILD and APP_CHANNEL (both unset in a local build).
'use strict';
const fs = require('fs');
const path = require('path');

function writeVersion(dir) {
  const build = {
    version: require('../desktop/package.json').version,
    build: Number(process.env.APP_BUILD) || 0,
    channel: process.env.APP_CHANNEL || '',
  };
  const file = path.join(dir, 'js', 'version.js');
  fs.writeFileSync(file, `window.FS_BUILD = ${JSON.stringify(build)};\n`);
}

module.exports = writeVersion;
if (require.main === module) writeVersion(process.argv[2]);
