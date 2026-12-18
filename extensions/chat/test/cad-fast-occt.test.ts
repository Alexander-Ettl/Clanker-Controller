'use strict';

const { test } = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict') as typeof import('node:assert/strict');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const { join } = require('node:path') as typeof import('node:path');
const { readFastOcctManifest } = require('../lib/cad-fast-occt.ts');

test('packaged STEP accelerator is ignored unless both assets and a strict manifest are present', t => {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'clanker-fast-step-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dir = join(root, 'media', 'vendor', 'occt-fast');
  const jsSha256 = 'a'.repeat(64), wasmSha256 = 'b'.repeat(64);
  const manifest = { schemaVersion: 1, jsSha256, wasmSha256 };
  assert.equal(readFastOcctManifest(root), null);
  fs.mkdirSync(dir, { recursive: true });
  const put = (m: unknown) => fs.writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
  put(manifest);
  fs.writeFileSync(join(dir, 'occt-import-js.js'), '');
  assert.equal(readFastOcctManifest(root), null);
  fs.writeFileSync(join(dir, 'occt-import-js.wasm'), '');
  assert.deepEqual(readFastOcctManifest(root), { jsSha256, wasmSha256 });
  for (const bad of [null, { ...manifest, schemaVersion: 2 }, { ...manifest, wasmSha256: '../escaped' }, { ...manifest, jsSha256: ['a'.repeat(64)] }]) {
    put(bad);
    assert.equal(readFastOcctManifest(root), null);
  }
  put({ ...manifest, oversized: 'x'.repeat(4096) });
  assert.equal(readFastOcctManifest(root), null);
});
