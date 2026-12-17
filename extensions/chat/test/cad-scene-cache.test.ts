'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cad = require('../webview-src/scripts/cad-parsers.ts');
const { createCadSceneCache } = require('../lib/cad-scene-cache.ts');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-scene-cache-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const key = (c) => c.repeat(64);

test('scene codec round-trips a real parsed scene losslessly', () => {
  const stl = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nfacet normal 0 0 1\nouter loop\nvertex 1 0 0\nvertex 1 1 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n';
  const scene = cad.parseCad(new TextEncoder().encode(stl), 'part.stl');
  const back = cad.decodeScene(cad.encodeScene(scene));
  assert.deepEqual(back, scene);
  assert.ok(back.positions instanceof Float32Array);
  assert.equal(back.positions.length, scene.positions.length);
});

test('scene codec keeps typed arrays, Map, Set, non-finite numbers and holes', () => {
  const scene = {
    mode: '3d',
    positions: new Float32Array([1.5, -2, 3e-7]),
    triParts: new Uint16Array([7, 8]),
    triFaces: new Int32Array([-1, 4]),
    offsetView: new Float64Array(new Float64Array([9, 1.25, 2.5]).buffer, 8, 2),
    edges: [{ points: [[0, 0, 0], [1, 2, 3]], part: 0 }],
    bounds: { min: [Infinity, -Infinity, NaN], max: [1, 2, 3] },
    lookup: new Map([['a', new Int32Array([1])], [2, 'b']]),
    tags: new Set(['x', 1]),
    sparse: [1, undefined, 3],
    nothing: null,
  };
  const bytes = cad.encodeScene(scene);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x43, 0x43, 0x53, 0x31]);
  const back = cad.decodeScene(bytes);
  assert.deepEqual(back, scene);
  assert.deepEqual([...back.offsetView], [1.25, 2.5]);
  // Misaligned input (a view at an odd offset) still decodes, via a copy.
  const shifted = new Uint8Array(bytes.length + 3);
  shifted.set(bytes, 3);
  assert.deepEqual(cad.decodeScene(shifted.subarray(3)), scene);
});

test('scene codec rejects garbage and out-of-range arrays', () => {
  assert.throws(() => cad.decodeScene(new Uint8Array([1, 2, 3, 4, 0, 0, 0, 0])), /bad magic/);
  const bytes = cad.encodeScene({ a: new Float32Array(4) });
  assert.throws(() => cad.decodeScene(bytes.subarray(0, bytes.length - 4)), /bad array/);
});

test('cache stores, looks up and refuses unsafe keys or non-scene bytes', async (t) => {
  const dir = tmp(t);
  const cache = createCadSceneCache({ dir });
  const bytes = cad.encodeScene({ positions: new Float32Array(32) });
  assert.equal(await cache.lookup(key('a')), null);
  assert.equal(await cache.store(key('a'), bytes), true);
  assert.equal(await cache.lookup(key('a')), path.join(dir, `${key('a')}.ccs`));
  assert.deepEqual(fs.readFileSync(path.join(dir, `${key('a')}.ccs`)), Buffer.from(bytes));
  assert.equal(await cache.store('../escape', bytes), false);
  assert.equal(await cache.store(key('A'), bytes), false);
  assert.equal(await cache.lookup('../../etc/passwd'), null);
  assert.equal(await cache.store(key('b'), new Uint8Array(64)), false, 'no CCS1 magic');
  assert.deepEqual(fs.readdirSync(dir), [`${key('a')}.ccs`]);
  // Pruning touches only files the cache names.
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');
  const staleTemp = path.join(dir, `${key('e')}.abc123.tmp`);
  fs.writeFileSync(staleTemp, 'x');
  const old = new Date(Date.now() - 2 * 3600_000);
  fs.utimesSync(staleTemp, old, old);
  await cache.prune();
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${key('a')}.ccs`, 'notes.txt']);
});

test('cache evicts least recently used entries over the size cap', async (t) => {
  const dir = tmp(t);
  const entry = cad.encodeScene({ positions: new Float32Array(1000) });
  const cache = createCadSceneCache({ dir, maxTotalBytes: entry.length * 2 + 10 });
  await cache.store(key('1'), entry);
  await cache.store(key('2'), entry);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(dir, `${key('1')}.ccs`), old, old);
  fs.utimesSync(path.join(dir, `${key('2')}.ccs`), old, old);
  assert.ok(await cache.lookup(key('1')), 'touching 1 makes 2 the oldest');
  await cache.store(key('3'), entry);
  assert.ok(await cache.lookup(key('1')));
  assert.equal(await cache.lookup(key('2')), null);
  assert.ok(await cache.lookup(key('3')));
});

test('webview messages: get replies with a webview URI, put stores', async (t) => {
  const dir = tmp(t);
  const cache = createCadSceneCache({ dir });
  const posted = [];
  const ctx = {
    webview: { asWebviewUri: (u) => ({ toString: () => `vscode-resource:${u}` }), postMessage: (m) => posted.push(m) },
    vscodeApi: { Uri: { file: (p) => p } },
  };
  assert.equal(cache.handleWebviewMessage({ type: 'other' }, ctx), false);
  assert.equal(cache.handleWebviewMessage({ type: 'cadSceneCachePut', key: key('c'), bytes: cad.encodeScene({ a: 1 }) }, ctx), true);
  for (let i = 0; i < 50 && !(await cache.lookup(key('c'))); i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(cache.handleWebviewMessage({ type: 'cadSceneCacheGet', requestId: 'r1', key: key('c') }, ctx), true);
  assert.equal(cache.handleWebviewMessage({ type: 'cadSceneCacheGet', requestId: 'r2', key: key('d') }, ctx), true);
  for (let i = 0; i < 50 && posted.length < 2; i++) await new Promise(r => setTimeout(r, 10));
  const byId = Object.fromEntries(posted.map(m => [m.requestId, m]));
  assert.equal(byId.r1.uri, `vscode-resource:${path.join(dir, `${key('c')}.ccs`)}`);
  assert.equal(byId.r2.uri, null);
});

test('buildMeshData yields GPU arrays sized to the scene and survives the cache codec', () => {
  const stl = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nfacet normal 0 0 1\nouter loop\nvertex 1 0 0\nvertex 1 1 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n';
  const scene = cad.parseCad(new TextEncoder().encode(stl), 'quad.stl');
  const mesh = cad.buildMeshData(scene);
  assert.equal(mesh.triCount, 2);
  assert.equal(mesh.vNormals.length, 18);
  assert.equal(mesh.vAo.length, 6);
  // A flat quad: smoothed normals stay +Z, and its four boundary edges (not the shared diagonal) are outlined.
  for (let i = 0; i < 18; i += 3) assert.deepEqual([...mesh.vNormals.subarray(i, i + 3)], [0, 0, 1]);
  assert.equal(mesh.edgeVertCount, 8);
  scene.meshData = mesh;
  assert.deepEqual(cad.decodeScene(cad.encodeScene(scene)).meshData, mesh);
});
