'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('bundleStagedChatExtension bundles pure lib modules, updates package.json main, and preserves path-sensitive externals', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bundle-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const chatSrc = path.join(repoRoot, 'extensions', 'chat');
  const staged = path.join(tmp, 'chat');
  fs.mkdirSync(staged, { recursive: true });
  fs.copyFileSync(path.join(chatSrc, 'extension.js'), path.join(staged, 'extension.js'));
  fs.copyFileSync(path.join(chatSrc, 'package.json'), path.join(staged, 'package.json'));
  fs.cpSync(path.join(chatSrc, 'lib'), path.join(staged, 'lib'), { recursive: true });
  fs.cpSync(path.join(chatSrc, 'media'), path.join(staged, 'media'), { recursive: true });

  const { bundleStagedChatExtension } = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'bundle-extension.mjs')).href);
  const stats = await bundleStagedChatExtension(staged);

  assert.ok(fs.existsSync(stats.bundleFile), 'extension.bundle.js must exist');
  assert.ok(!fs.existsSync(path.join(staged, 'extension.js')), 'unbundled extension.js should be removed');
  assert.ok(stats.prunedCount >= 40, `expected >= 40 pure lib modules pruned, got ${stats.prunedCount}`);
  assert.ok(stats.afterJsCount < stats.beforeJsCount, 'JS file count must drop');

  const manifest = JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8'));
  assert.equal(manifest.main, './extension.bundle.js');

  // Path-sensitive / self-spawning scripts must remain intact on disk under lib/.
  for (const rel of ['rust-engine.js', 'clankerd-client.js', 'clanker-agent.js', 'clanker-ctl.js', 'notify.js']) {
    assert.ok(fs.existsSync(path.join(staged, 'lib', rel)), `expected path-sensitive lib/${rel} preserved`);
  }
});
