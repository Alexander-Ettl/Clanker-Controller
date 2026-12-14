'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
  sha256Buffer,
  buildVendorManifest,
  createVendorAssetCache,
} = require('../lib/vendor-asset-cache.js');

/**
 * Builds a valid POSIX ustar `.tar.gz` buffer from `{ name, content }` entries.
 * @param {Array<{ name: string, content: Buffer | string }>} entries
 */
function makeTarGz(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(0x20, 148, 156); // checksum field spaces before computing
    header.write('0', 156, 1, 'ascii'); // regular file
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

async function startMockServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function makeTempWorkspace(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-vendor-cache-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const extRoot = path.join(tmp, 'ext');
  const storageDir = path.join(tmp, 'global-storage');
  fs.mkdirSync(path.join(extRoot, 'media', 'vendor', 'occt'), { recursive: true });
  fs.mkdirSync(path.join(extRoot, 'media', 'vendor', 'pdfjs'), { recursive: true });
  fs.mkdirSync(storageDir, { recursive: true });
  return { tmp, extRoot, storageDir };
}

test('local-first hit serves bundled/dev occt and pdfjs-extras with zero network calls', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  let hits = 0;
  const server = await startMockServer((_req, res) => {
    hits += 1;
    res.writeHead(500);
    res.end('should not be called');
  });
  t.after(() => server.close());

  const localWasm = path.join(extRoot, 'media', 'vendor', 'occt', 'occt-import-js.wasm');
  fs.writeFileSync(localWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  fs.mkdirSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'cmaps'), { recursive: true });
  fs.mkdirSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'standard_fonts'), { recursive: true });
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'cmaps', 'test.bcmap'), 'cmap');
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'standard_fonts', 'test.pfb'), 'font');

  const cache = createVendorAssetCache({
    extensionRoot: extRoot,
    globalStorageDir: storageDir,
    manifest: {
      schemaVersion: 1,
      assets: {
        occt: { version: '0.0.23', file: 'occt-import-js.wasm', sha256: '0'.repeat(64), urls: [`${server.baseUrl}/occt.wasm`] },
        'pdfjs-extras': { version: '6.4.299', urls: [`${server.baseUrl}/pdfjs.tgz`], files: {} },
      },
    },
  });

  const occt = await cache.ensureAsset('occt');
  assert.equal(occt.source, 'local');
  assert.equal(occt.filePath, localWasm);

  const pdf = await cache.ensureAsset('pdfjs-extras');
  assert.equal(pdf.source, 'local');
  assert.equal(pdf.cmapsDir, path.join(extRoot, 'media', 'vendor', 'pdfjs', 'cmaps'));
  assert.equal(pdf.standardFontsDir, path.join(extRoot, 'media', 'vendor', 'pdfjs', 'standard_fonts'));
  assert.equal(hits, 0, 'local-first hits must never contact network');
});

test('downloads occt wasm from mock HTTP server, verifies SHA-256, reuses cache, and recovers from corrupted cache', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]);
  const expectedSha = sha256Buffer(wasmBytes);

  let hits = 0;
  const server = await startMockServer((req, res) => {
    hits += 1;
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/occt-import-js.wasm' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/wasm', 'Content-Length': String(wasmBytes.length) });
    res.end(wasmBytes);
  });
  t.after(() => server.close());

  const manifest = {
    schemaVersion: 1,
    assets: {
      occt: {
        version: '0.0.23',
        file: 'occt-import-js.wasm',
        sha256: expectedSha,
        urls: [`${server.baseUrl}/redirect`],
      },
    },
  };

  const cache1 = createVendorAssetCache({ extensionRoot: extRoot, globalStorageDir: storageDir, manifest });
  const first = await cache1.ensureAsset('occt');
  assert.equal(first.source, 'downloaded');
  assert.equal(hits, 2, 'redirect + final download');
  assert.ok(fs.existsSync(first.filePath));
  assert.deepEqual(fs.readFileSync(first.filePath), wasmBytes);

  // Fresh cache instance verifies SHA-256 on disk and reuses without hitting network.
  const cache2 = createVendorAssetCache({ extensionRoot: extRoot, globalStorageDir: storageDir, manifest });
  const second = await cache2.ensureAsset('occt');
  assert.equal(second.source, 'cache');
  assert.equal(second.filePath, first.filePath);
  assert.equal(hits, 2, 'verified cache hit must not trigger network download');

  // Tamper with cached file -> fresh cache instance must reject corrupt copy and re-download cleanly.
  fs.writeFileSync(first.filePath, Buffer.from('corrupted-bytes'));
  const cache3 = createVendorAssetCache({ extensionRoot: extRoot, globalStorageDir: storageDir, manifest });
  const recovered = await cache3.ensureAsset('occt');
  assert.equal(recovered.source, 'downloaded');
  assert.deepEqual(fs.readFileSync(recovered.filePath), wasmBytes);
  assert.equal(hits, 4);
});

test('downloads and extracts pdfjs-extras tarball, verifies per-file SHA-256s, skips unrelated files, and reuses cache', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  const cmapBuf = Buffer.from('BCMAP-DATA-1234');
  const fontBuf = Buffer.from('PFB-FONT-DATA-5678');
  const tgz = makeTarGz([
    { name: 'package/cmaps/UniJIS-UTF16-H.bcmap', content: cmapBuf },
    { name: 'package/standard_fonts/FoxitFixed.pfb', content: fontBuf },
    { name: 'package/build/pdf.min.mjs', content: 'ignored-build-file' },
  ]);

  let hits = 0;
  const server = await startMockServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { 'Content-Type': 'application/gzip' });
    res.end(tgz);
  });
  t.after(() => server.close());

  const manifest = {
    schemaVersion: 1,
    assets: {
      'pdfjs-extras': {
        version: '6.4.299',
        stripPrefix: 'package/',
        includePrefixes: ['cmaps/', 'standard_fonts/'],
        urls: [`${server.baseUrl}/pdfjs-dist-6.4.299.tgz`],
        files: {
          'cmaps/UniJIS-UTF16-H.bcmap': sha256Buffer(cmapBuf),
          'standard_fonts/FoxitFixed.pfb': sha256Buffer(fontBuf),
        },
      },
    },
  };

  const cache1 = createVendorAssetCache({ extensionRoot: extRoot, globalStorageDir: storageDir, manifest });
  const res1 = await cache1.ensureAsset('pdfjs-extras');
  assert.equal(res1.source, 'downloaded');
  assert.equal(hits, 1);
  assert.deepEqual(fs.readFileSync(path.join(res1.cmapsDir, 'UniJIS-UTF16-H.bcmap')), cmapBuf);
  assert.deepEqual(fs.readFileSync(path.join(res1.standardFontsDir, 'FoxitFixed.pfb')), fontBuf);
  assert.ok(!fs.existsSync(path.join(res1.rootDir, 'build')), 'non-included tarball entries must not be extracted');

  const cache2 = createVendorAssetCache({ extensionRoot: extRoot, globalStorageDir: storageDir, manifest });
  const res2 = await cache2.ensureAsset('pdfjs-extras');
  assert.equal(res2.source, 'cache');
  assert.equal(hits, 1, 'second call reuses verified pdfjs-extras cache');
});

test('rejects corrupted SHA-256 download and cleans up temporary files without caching', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  const badWasm = Buffer.from('not-the-expected-wasm');
  const badTgz = makeTarGz([
    { name: 'package/cmaps/a.bcmap', content: 'tampered' },
    { name: 'package/standard_fonts/b.pfb', content: 'font' },
  ]);

  const server = await startMockServer((req, res) => {
    res.writeHead(200);
    res.end(req.url === '/pdfjs.tgz' ? badTgz : badWasm);
  });
  t.after(() => server.close());

  const cache = createVendorAssetCache({
    extensionRoot: extRoot,
    globalStorageDir: storageDir,
    manifest: {
      schemaVersion: 1,
      assets: {
        occt: {
          version: '0.0.23',
          file: 'occt-import-js.wasm',
          sha256: 'a'.repeat(64),
          urls: [`${server.baseUrl}/occt.wasm`],
        },
        'pdfjs-extras': {
          version: '6.4.299',
          stripPrefix: 'package/',
          includePrefixes: ['cmaps/', 'standard_fonts/'],
          urls: [`${server.baseUrl}/pdfjs.tgz`],
          files: {
            'cmaps/a.bcmap': sha256Buffer(Buffer.from('expected-original')),
            'standard_fonts/b.pfb': sha256Buffer(Buffer.from('font')),
          },
        },
      },
    },
  });

  await assert.rejects(
    () => cache.ensureAsset('occt'),
    (err) => err && err.code === 'HASH_MISMATCH' && /SHA-256/i.test(err.message),
  );
  const occtCacheDir = path.join(cache.cacheRootDir, 'occt', '0.0.23');
  const leftoverOcct = fs.existsSync(occtCacheDir) ? fs.readdirSync(occtCacheDir) : [];
  assert.deepEqual(leftoverOcct, [], 'corrupt occt download and temp files must be deleted');

  await assert.rejects(
    () => cache.ensureAsset('pdfjs-extras'),
    (err) => err && err.code === 'HASH_MISMATCH' && /SHA-256/i.test(err.message),
  );
  const pdfCacheParent = path.join(cache.cacheRootDir, 'pdfjs-extras');
  const leftoverPdf = fs.existsSync(pdfCacheParent) ? fs.readdirSync(pdfCacheParent) : [];
  assert.deepEqual(leftoverPdf, [], 'corrupt pdfjs-extras temp dir must be cleaned up');
});

test('deduplicates concurrent requests via single-flight download', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x42]);
  const expectedSha = sha256Buffer(wasmBytes);

  let hits = 0;
  const server = await startMockServer((_req, res) => {
    hits += 1;
    setTimeout(() => {
      res.writeHead(200);
      res.end(wasmBytes);
    }, 60);
  });
  t.after(() => server.close());

  const cache = createVendorAssetCache({
    extensionRoot: extRoot,
    globalStorageDir: storageDir,
    manifest: {
      schemaVersion: 1,
      assets: {
        occt: {
          version: '0.0.23',
          file: 'occt-import-js.wasm',
          sha256: expectedSha,
          urls: [`${server.baseUrl}/occt.wasm`],
        },
      },
    },
  });

  const results = await Promise.all([
    cache.ensureAsset('occt'),
    cache.ensureAsset('occt'),
    cache.ensureAsset('occt'),
    cache.ensureAsset('occt'),
    cache.ensureAsset('occt'),
  ]);

  assert.equal(hits, 1, 'concurrent ensureAsset calls must share a single download');
  for (const r of results) {
    assert.equal(r.filePath, results[0].filePath);
    assert.equal(r.source, 'downloaded');
  }
});

test('returns clean OFFLINE error when host is unreachable', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);

  // Reserve and immediately close an ephemeral port so connections fail deterministically with ECONNREFUSED.
  const closedServer = await startMockServer((_req, res) => res.end());
  const deadUrl = `${closedServer.baseUrl}/occt.wasm`;
  await closedServer.close();

  const cache = createVendorAssetCache({
    extensionRoot: extRoot,
    globalStorageDir: storageDir,
    requestTimeoutMs: 2000,
    manifest: {
      schemaVersion: 1,
      assets: {
        occt: {
          version: '0.0.23',
          file: 'occt-import-js.wasm',
          sha256: 'b'.repeat(64),
          urls: [deadUrl],
        },
      },
    },
  });

  await assert.rejects(
    () => cache.ensureAsset('occt'),
    (err) => err && err.code === 'OFFLINE' && /offline|unreachable/i.test(err.message),
  );
});

test('handleWebviewMessage updates frozen localResourceRoots and posts vendorAssetReady', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const server = await startMockServer((_req, res) => {
    res.writeHead(200);
    res.end(wasmBytes);
  });
  t.after(() => server.close());

  const cache = createVendorAssetCache({
    extensionRoot: extRoot,
    globalStorageDir: storageDir,
    manifest: {
      schemaVersion: 1,
      assets: {
        occt: {
          version: '0.0.23',
          file: 'occt-import-js.wasm',
          sha256: sha256Buffer(wasmBytes),
          urls: [`${server.baseUrl}/occt.wasm`],
        },
      },
    },
  });

  const posted = [];
  const frozenRoots = Object.freeze([{ fsPath: path.join(extRoot, 'media') }]);
  const webview = {
    options: { enableScripts: true, localResourceRoots: frozenRoots },
    asWebviewUri: (u) => ({ toString: () => `vscode-webview://test${u.fsPath.replace(/\\/g, '/')}` }),
    postMessage: (m) => { posted.push(m); },
  };
  const vscodeApi = {
    Uri: { file: (p) => ({ fsPath: p }) },
  };

  assert.equal(cache.handleWebviewMessage({ type: 'unrelated' }, { webview, vscodeApi }), false);
  assert.equal(cache.handleWebviewMessage({ type: 'ensureVendorAsset', requestId: 'req-1', asset: 'occt' }, { webview, vscodeApi }), true);

  await new Promise((resolve) => {
    const check = () => (posted.length > 0 ? resolve() : setTimeout(check, 10));
    check();
  });

  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'vendorAssetReady');
  assert.equal(posted[0].requestId, 'req-1');
  assert.equal(posted[0].ok, true);
  assert.equal(posted[0].source, 'downloaded');
  assert.match(posted[0].uri, /occt-import-js\.wasm$/);
  assert.equal(webview.options.localResourceRoots.length, 2, 'must append vendor cache root without mutating frozen original');
  assert.equal(frozenRoots.length, 1);
});

test('buildVendorManifest hashes local occt wasm and pdfjs cmaps/standard_fonts', (t) => {
  const { extRoot } = makeTempWorkspace(t);
  const wasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x99]);
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'occt', 'occt-import-js.wasm'), wasm);
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'occt', 'README.md'), 'occt-import-js 0.0.23 from npm.\n');
  fs.mkdirSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'cmaps'), { recursive: true });
  fs.mkdirSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'standard_fonts'), { recursive: true });
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', '.version'), '6.4.299+modern-v1\n');
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'cmaps', 'a.bcmap'), 'abc');
  fs.writeFileSync(path.join(extRoot, 'media', 'vendor', 'pdfjs', 'standard_fonts', 'b.pfb'), 'xyz');

  const manifest = buildVendorManifest(extRoot);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.stripped, true);
  assert.equal(manifest.assets.occt.version, '0.0.23');
  assert.equal(manifest.assets.occt.sha256, sha256Buffer(wasm));
  assert.equal(manifest.assets['pdfjs-extras'].version, '6.4.299');
  assert.equal(manifest.assets['pdfjs-extras'].fileCount, 2);
  assert.equal(manifest.assets['pdfjs-extras'].files['cmaps/a.bcmap'], sha256Buffer(Buffer.from('abc')));
  assert.equal(manifest.assets['pdfjs-extras'].files['standard_fonts/b.pfb'], sha256Buffer(Buffer.from('xyz')));
});

test('VendorAssetCache rejects insecure http:// URLs for non-loopback hosts', async (t) => {
  const { extRoot, storageDir } = makeTempWorkspace(t);
  const manifest = {
    schemaVersion: 1,
    assets: {
      occt: {
        version: '0.0.23',
        file: 'occt-import-js.wasm',
        sha256: sha256Buffer(Buffer.from('dummy')),
        urls: ['http://example.invalid/occt-import-js.wasm'],
      },
    },
  };
  const cache = createVendorAssetCache({ extensionRoot: extRoot, globalStorageDir: storageDir, manifest });
  await assert.rejects(
    () => cache.ensureAsset('occt'),
    (err) => err?.code === 'INVALID_URL' && /non-loopback/i.test(err.message),
  );
});
