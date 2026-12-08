'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const paths = require('../lib/paths');

test('Atlas field-guide wiki builds cleanly with all source evidence line ranges valid', async () => {
  const wikiMod = await import(pathToFileURL(path.join(paths.repoRoot(), 'scripts', 'atlas-wiki.mjs')).href);
  const files = wikiMod.buildWiki();
  assert.ok(files.size >= 500, `expected >= 500 built wiki files, got ${files.size}`);
  assert.ok(files.has('index.html'), 'wiki home page generated');
  assert.ok(files.has('catalog.md'), 'wiki catalog generated');
  assert.ok(files.has('search.json'), 'wiki search index generated');
});

test('monorepo path helper resolves repoRoot, voiceRouterDir, and coreTargetDirs cleanly', () => {
  const root = paths.repoRoot();
  assert.equal(path.basename(paths.extensionRoot()), 'chat');
  assert.ok(paths.voiceRouterDir().endsWith(path.join('packages', 'voice-router')));
  const targets = paths.coreTargetDirs({ env: {} });
  assert.ok(targets.some((d) => d.endsWith(path.join('core', 'target', 'release'))));
  assert.ok(paths.nodeModulesDirs().includes(path.join(root, 'node_modules')));
});
