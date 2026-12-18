'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.resolve(__dirname, '../../../scripts/fetch-fast-occt.mts')).href);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const JS = Buffer.from('kernel js');
const WASM = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 7]);
const pinFor = (js, wasm) => ({ schemaVersion: 1, release: `occt-fast-${sha(wasm).slice(0, 8)}`, jsSha256: sha(js), wasmSha256: sha(wasm) });
// Stand-in for GitHub release downloads: no network, records each requested URL.
const fakeFetch = (files, urls) => async (url) => {
  urls.push(url);
  const body = files[url.split('/').pop()];
  return body ? { ok: true, status: 200, arrayBuffer: async () => body } : { ok: false, status: 404 };
};

test('the pinned kernel is downloaded once from its occt-fast release, verified and reused from the cache', async (t) => {
  const { fetchFastOcct } = await load();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'occt-fast-cache-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  process.env.CLANKER_FAST_OCCT_CACHE = cache;
  const pin = pinFor(JS, WASM);
  const urls = [];
  const files = { 'occt-import-js.js': JS, 'occt-import-js.wasm': WASM, 'OCCT_LGPL_EXCEPTION.txt': Buffer.from('notice') };
  const dir = await fetchFastOcct(pin, fakeFetch(files, urls));
  assert.equal(dir, path.join(cache, pin.release));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'occt-import-js.wasm')), WASM);
  assert.equal(urls.length, 3);
  assert.ok(urls.every((url) => url.startsWith(`https://github.com/Alexander-Ettl/Clanker-Controller/releases/download/${pin.release}/`)));
  await fetchFastOcct(pin, fakeFetch(files, urls));
  assert.equal(urls.length, 3, 'a verified cache is not downloaded again');
});

test('mismatched bytes, a missing asset or a pin without a release fail closed and leave nothing behind', async (t) => {
  const { fetchFastOcct } = await load();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'occt-fast-cache-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  process.env.CLANKER_FAST_OCCT_CACHE = cache;
  const pin = pinFor(JS, WASM);
  const tampered = { 'occt-import-js.js': JS, 'occt-import-js.wasm': Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 8]), 'OCCT_LGPL_EXCEPTION.txt': Buffer.from('n') };
  await assert.rejects(fetchFastOcct(pin, fakeFetch(tampered, [])), /do not match the pinned SHA-256/);
  await assert.rejects(fetchFastOcct(pin, fakeFetch({ 'occt-import-js.js': JS }, [])), /Download failed \(404\)/);
  await assert.rejects(fetchFastOcct({ ...pin, release: undefined }, fakeFetch({}, [])), /names no occt-fast-\* release/);
  await assert.rejects(fetchFastOcct({ ...pin, release: 'occt-fast-00000000' }, fakeFetch({}, [])), /does not match the pinned WASM hash/);
  assert.deepEqual(fs.readdirSync(cache), [], 'no partial or unverified folder is left in the cache');
});
