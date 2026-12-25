import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { sanitizeApp, migrateOldFilter } from '../app/appsettings.js';
import { startBackground } from '../app/background-host.js';
import { fixScriptlets } from '../app/scriptlets.js';

test('sanitizeApp fills defaults and drops junk', () => {
  assert.deepEqual(sanitizeApp({ skipAds: false, x: 1, hideShorts: 'no' }), {
    skipAds: false,
    skipSponsors: true,
    hideShorts: true,
    hidePlayables: true,
  });
});

test('migrateOldFilter carries channels, keywords and player size', () => {
  const m = migrateOldFilter({
    blockedChannels: [{ key: '@x', name: 'X' }],
    customKeywords: ['foo'],
    hideShorts: false,
    playerSize: 'fit',
  });
  assert.equal(m.aiFilterSettings.blockedChannels[0].key, '@x');
  assert.ok(m.aiFilterSettings.customKeywords.includes('foo'));
  assert.equal(m.app.hideShorts, false);
  assert.equal(m.focus.forced_theater_mode, true);
  assert.equal(m.focus.player_size, 'fit_to_window');
});

test('background host runs the real Focus background', async () => {
  const data = {};
  const storage = {
    get: async (k) => {
      const keys = typeof k === 'string' ? [k] : Array.isArray(k) ? k : Object.keys(k || data);
      return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]]));
    },
    set: async (o) => void Object.assign(data, o),
    remove: async () => {},
    onChanged: { addListener() {} },
  };
  const bg = startBackground({ source: readFileSync(new URL('../focus/background.js', import.meta.url), 'utf8'), storage });
  const res = await bg.dispatch({ type: 'aif:update', op: { op: 'add', list: 'aiChannels', channel: { handle: '@a', id: 'UCabcdefghijklmnopqrstuv', name: 'A' } } });
  assert.equal(res?.ok, true);
});

test('ad blocker page scripts cannot break each other, and run in the frame they are for', async () => {
  // The part of uBlock Origin's shared helper that broke YouTube: every script defines it under
  // the same name, and the hook it installs looks it up again by that name.
  const scriptlet = `
    function proxyApplyFn() {}
    class JSONPath {}
    proxyApplyFn.nativeToString = Function.prototype.toString;
    Function.prototype.toString = function () { return proxyApplyFn.nativeToString.call(this); };
    globalThis.ran = (globalThis.ran || 0) + 1;`;
  const world = (parent) => {
    const context = vm.createContext({});
    const run = (code) => vm.runInContext(code, context);
    return { parent, run, executeJavaScript: async (code) => run(code) };
  };
  const page = world(); // the window's webContents
  const mainFrame = { parent: null };
  const chatFrame = world(mainFrame);
  // Like @ghostery/adblocker-electron, which hands every script to event.sender.
  const blocker = fixScriptlets({
    onInjectCosmeticFilters: async (event) => {
      for (const script of [scriptlet, scriptlet, scriptlet]) event.sender.executeJavaScript(script, true);
    },
  });
  const inject = (senderFrame) =>
    blocker.onInjectCosmeticFilters({ sender: page, senderFrame }, 'https://www.youtube.com/');

  await inject(mainFrame);
  assert.equal(page.run('ran'), 3);
  assert.equal(page.run('(function player() {}).toString()'), 'function player() {}');
  assert.equal(page.run('typeof proxyApplyFn'), 'undefined');

  await inject(chatFrame);
  assert.equal(chatFrame.run('ran'), 3);
  assert.equal(page.run('ran'), 3, 'an embedded frame adds nothing to the main page');

  await inject(null); // the frame closed before the message arrived
  assert.equal(page.run('ran'), 3);
});
