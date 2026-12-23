// The desktop app's update check (desktop/update.js), with a fake fetch.
'use strict';
const assert = require('assert');
const { create, parseBuild } = require('../desktop/update.js');

const answer = (json) => async () => ({ ok: true, json: async () => json });

(async () => {
  assert.deepStrictEqual(parseBuild('window.FS_BUILD = {"version":"1.0.0","build":30,"channel":"dev"};\n'), {
    version: '1.0.0', build: 30, channel: 'dev',
  });
  assert.strictEqual(parseBuild('nonsense').build, 0);

  // A local build doesn't check unless asked to, and then only offers a higher version.
  let asked = 0;
  const local = create({
    state: {}, own: { version: '', build: 0, channel: '' }, version: '1.0.0',
    fetch: async (url) => { asked++; return answer({ version: '1.0.0', build: 99 })(url); },
    save() {}, changed() {},
  });
  await local.check();
  assert.strictEqual(asked, 0);
  await local.set('check', true);
  assert.strictEqual(asked, 1);
  assert.strictEqual(local.shown().notice, '');

  // A dev build follows dev builds, asks once a day, and dismissing hides that build only.
  const state = {};
  let time = 1e12;
  let build = 31;
  const urls = [];
  const dev = create({
    state, own: { version: '1.0.0', build: 30, channel: 'dev' }, version: '1.0.0',
    fetch: async (url) => { urls.push(url); return answer({ version: '1.0.0', build })(); },
    save() {}, changed() {}, now: () => time,
  });
  await dev.check();
  await dev.check();
  assert.strictEqual(urls.length, 1);
  assert.match(urls[0], /download\/dev\/build\.json$/);
  assert.strictEqual(dev.shown().notice, 'Fretbored 1.0.0 build 31 is out');
  dev.dismiss();
  assert.strictEqual(dev.shown().notice, '');
  build = 32;
  time += 25 * 60 * 60 * 1000;
  await dev.check();
  assert.strictEqual(dev.shown().notice, 'Fretbored 1.0.0 build 32 is out');
  // Never an older one.
  build = 29;
  time += 25 * 60 * 60 * 1000;
  await dev.check();
  assert.strictEqual(dev.shown().notice, '');
  await dev.set('dev', false);
  assert.match(urls[urls.length - 1], /latest\/download\/build\.json$/);
  console.log('update check: ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
