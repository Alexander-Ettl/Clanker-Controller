'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../../..');
// import() needs a file:// URL; a bare absolute path fails on Windows (D:\...).
const load = () => import(pathToFileURL(path.join(root, 'scripts/owner-lane.mts')).href);
const CODEOWNERS = fs.readFileSync(path.join(root, '.github/CODEOWNERS'), 'utf8');

test('owner paths from the real CODEOWNERS route a PR to the owner lane; ordinary code stays in the auto lane', async () => {
  const { classify } = await load();
  const lane = (files, additions = 10, deletions = 0) => classify({ files, additions, deletions, codeowners: CODEOWNERS });
  for (const file of ['.github/workflows/ci.yml', '.github/CODEOWNERS', 'scripts/package-marketplace.mts', 'scripts/build-host.mts', 'scripts/stage-fast-occt.mts',
    'scripts/patches/occt-fast-artifacts.json', 'extensions/chat/media/vendor/occt/occt-import-js.wasm', 'extensions/chat/package.json',
    'core/clanker-protocol/src/lib.rs', 'core/protocol/schema.json', 'AGENTS.md', 'docs/agent-rules.md']) {
    assert.equal(lane([file]).ownerLane, true, file);
  }
  for (const file of ['extensions/chat/lib/investigation-fixer.ts', 'extensions/chat/media/style.css', 'core/clanker-core/src/lib.rs',
    'scripts/ui-atlas.mts', 'docs/publishing.md', 'extensions/chat/test/owner-lane.test.ts', 'extensions/chat/package-lock.json', 'notAGENTS.md']) {
    assert.equal(lane([file]).ownerLane, false, file);
  }
});

test('size limits route large PRs to the owner lane with a readable reason', async () => {
  const { classify, MAX_CHANGED_LINES, MAX_CHANGED_FILES } = await load();
  const files = (n) => Array.from({ length: n }, (_, i) => `extensions/chat/lib/f${i}.ts`);
  assert.equal(classify({ files: files(3), additions: MAX_CHANGED_LINES, deletions: 0, codeowners: CODEOWNERS }).ownerLane, false);
  const big = classify({ files: files(3), additions: MAX_CHANGED_LINES, deletions: 1, codeowners: CODEOWNERS });
  assert.equal(big.ownerLane, true);
  assert.match(big.reasons[0], /1501 changed lines in 3 files/);
  assert.equal(classify({ files: files(MAX_CHANGED_FILES + 1), additions: 1, deletions: 0, codeowners: CODEOWNERS }).ownerLane, true);
});

test('AI authorship is read from the compact callout and the earlier header, but not from a hidden one', async () => {
  const { isAiAuthored } = await load();
  assert.equal(isAiAuthored('> [!NOTE]\n> 🤖 **GPT 6.3 Astra via Dot** for @Alexander-Ettl · AI-authored\n\nFixes it.'), true);
  assert.equal(isAiAuthored('> *Posted by **Claude Opus 5.5** on behalf of @Alexander-Ettl (AI-authored — not written directly by Alexander).*'), true);
  assert.equal(isAiAuthored('<details>\n🤖 **Claude Opus 5.5** for @Alexander-Ettl\n</details>'), false);
  assert.equal(isAiAuthored('A change written by hand.'), false);
  assert.equal(isAiAuthored(null), false);
});
