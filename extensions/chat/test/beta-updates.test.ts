'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { compareVersions, isBeta } = require('../lib/release-version.ts');
const { BetaUpdates, pickUpdate, CHECK_EVERY_MS } = require('../lib/beta-updates.ts');

const PLATFORM = 'linux-x64';
const bytesOf = (version) => Buffer.from(`package ${version}`);
const release = (version, { platforms = [PLATFORM], ...extra }: Record<string, any> = {}) => ({
  tag_name: `v${version}`, draft: false, prerelease: isBeta(version), ...extra,
  assets: ['', ...platforms.map((name) => `-${name}`)].map((suffix) => `ai-chat-panel-${version}${suffix}.vsix`).map((name) => ({
    name, state: 'uploaded', size: 10, digest: `sha256:${crypto.createHash('sha256').update(bytesOf(version)).digest('hex')}`,
    browser_download_url: `https://github.com/Alexander-Ettl/Clanker-Controller/releases/download/v${version}/${name}`,
  })),
});

/** One computer: what is published, what is installed there, and its windows. */
function computer(t, published) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-beta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = { dir, published, on: true, clock: 1e12, asked: 0, installed: [] as string[], told: [] as string[], spoil: false };
  const open = (current, extra = {}) => new BetaUpdates({
    current, platform: PLATFORM, file: path.join(dir, 'state.json'), dir: path.join(dir, 'files'), enabled: () => world.on, now: () => world.clock,
    releases: async () => { world.asked++; return world.published; },
    download: async (url, { destFile }) => {
      const bytes = world.spoil ? Buffer.from('something else') : bytesOf(/\/v([^/]+)\//.exec(url)![1]);
      fs.writeFileSync(destFile, bytes);
      return { sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    },
    install: async (file) => { assert.ok(fs.existsSync(file)); world.installed.push(path.basename(file)); },
    onInstalled: (version) => world.told.push(version), ...extra,
  });
  return { world, open };
}

test('betas count up, and the finished release is newer than all of them', () => {
  const sorted = ['0.6.6', '0.7.1', '0.8.0-beta.1', '0.8.0-beta.2', '0.8.0-beta.10', '0.8.0', '0.8.1', '0.10.0'];
  assert.deepEqual([...sorted].reverse().sort(compareVersions), sorted);
  assert.equal(compareVersions('0.8.0-beta.1', '0.8.0-beta.1'), 0);
  assert.equal(compareVersions('', '0.5.7'), -1);
});

test('the newest release with a file for this computer is taken, and betas only when wanted', () => {
  const all = [release('0.7.1', { prerelease: true }), release('0.8.0-beta.10'), release('0.8.0-beta.9'), release('0.6.7'), release('0.9.0', { draft: true }), { tag_name: 'occt-fast-480f5c47', assets: [] }];
  const pick = (current, betas, releases = all, platform = PLATFORM) => pickUpdate(releases, { current, betas, platform })?.file;
  assert.equal(pick('0.7.1', true), 'ai-chat-panel-0.8.0-beta.10-linux-x64.vsix');
  assert.equal(pick('0.6.6', false), 'ai-chat-panel-0.6.7-linux-x64.vsix');
  assert.equal(pick('0.8.0-beta.10', true), undefined);
  assert.equal(pick('0.7.1', true, all, 'linux-arm64'), 'ai-chat-panel-0.8.0-beta.10.vsix', 'other systems get the package without a service');
  assert.equal(pick('0.7.1', true, [{ ...release('0.8.0-beta.2'), assets: [] }]), undefined, 'a release that is still being uploaded');
  assert.equal(pick('0.7.1', true, [{ ...release('0.8.0-beta.2'), assets: [{ ...release('0.8.0-beta.2').assets[1], browser_download_url: 'https://example.com/x.vsix' }] }]), undefined);
});

test('a beta moves on to the next one and then to the release, also with the switch off', async (t) => {
  const { world, open } = computer(t, [release('0.8.0-beta.1'), release('0.8.0-beta.2')]);
  const first = open('0.8.0-beta.1');
  await first.check();
  assert.deepEqual([world.installed, world.told, first.view().state, first.view().next], [['ai-chat-panel-0.8.0-beta.2-linux-x64.vsix'], ['0.8.0-beta.2'], 'ready', '0.8.0-beta.2']);
  assert.deepEqual(fs.readdirSync(path.join(world.dir, 'files')), []);
  world.on = false;
  world.clock += CHECK_EVERY_MS;
  world.published = [release('0.8.0'), release('0.9.0-beta.1')];
  await open('0.8.0-beta.2').check();
  world.clock += CHECK_EVERY_MS;
  world.published = [release('0.8.1'), release('0.9.0-beta.1')];
  await open('0.8.0').check();
  assert.deepEqual(world.told, ['0.8.0-beta.2', '0.8.0', '0.8.1'], 'the editor does not update what came from a file');
});

test('a copy from the store is left alone until the switch is on', async (t) => {
  const { world, open } = computer(t, [release('0.8.0-beta.1'), release('0.8.0')]);
  world.on = false;
  await open('0.6.6').check();
  await open('0.6.6').check({ force: true });
  assert.equal(world.asked, 0);
  await open('0.6.6', { enabled: () => true, blocked: () => 'It runs from its source folder.' }).check({ force: true });
  assert.equal(world.asked, 0);
});

test('several windows look once and install once', async (t) => {
  const { world, open } = computer(t, [release('0.8.0-beta.2')]);
  const [one, two] = [open('0.8.0-beta.1'), open('0.8.0-beta.1')];
  await Promise.all([one.check(), two.check(), one.check({ force: true })]);
  await two.check({ force: true });
  assert.equal(world.installed.length, 1);
  assert.equal(two.view().state, 'ready');
});

test('a wrong file is not installed, and the next look tries again', async (t) => {
  const { world, open } = computer(t, [release('0.8.0-beta.2')]);
  const updates = open('0.8.0-beta.1');
  world.spoil = true;
  await updates.check();
  assert.deepEqual([world.installed, updates.view().state], [[], 'error']);
  assert.match(updates.view().error, /not the file/);
  world.spoil = false;
  await updates.check();
  assert.equal(world.installed.length, 0, 'not before the next turn');
  await updates.check({ force: true });
  assert.equal(world.installed.length, 1);
});
