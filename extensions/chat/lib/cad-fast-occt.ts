'use strict';

// The optimized pair is optional and staged next to the stock vendor assets at
// packaging time. Never use a partial pair or change the stock vendor source.
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

type FastOcctManifest = { jsSha256: string; wasmSha256: string };
const SHA256 = /^[0-9a-f]{64}$/;
function readFastOcctManifest(extRoot: string): FastOcctManifest | null {
  const dir = path.join(extRoot, 'media', 'vendor', 'occt-fast');
  try {
    const file = path.join(dir, 'manifest.json');
    if (fs.statSync(file).size > 4096) return null;
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (manifest.schemaVersion !== 1 || typeof manifest.jsSha256 !== 'string' || typeof manifest.wasmSha256 !== 'string'
      || !SHA256.test(manifest.jsSha256) || !SHA256.test(manifest.wasmSha256)) return null;
    if (!fs.statSync(path.join(dir, 'occt-import-js.js')).isFile()
      || !fs.statSync(path.join(dir, 'occt-import-js.wasm')).isFile()) return null;
    return { jsSha256: manifest.jsSha256, wasmSha256: manifest.wasmSha256 };
  } catch {
    return null;
  }
}
module.exports = { readFastOcctManifest };
