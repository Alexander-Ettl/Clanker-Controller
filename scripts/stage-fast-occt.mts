import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

type PairPin = { jsSha256: string; wasmSha256: string };
const root = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Package the already-built, known pair. No network or toolchain use from the marketplace packager. */
export function stageFastOcct(source: string, stagedExtension: string, pin?: PairPin): void {
  const resolvedPin = pin || JSON.parse(fs.readFileSync(path.join(root,'patches','occt-fast-artifacts.json'),'utf8'));
  if (!SHA256_RE.test(resolvedPin.jsSha256) || !SHA256_RE.test(resolvedPin.wasmSha256)) throw Error('Invalid fast OCCT artifact pins.');
  const js = fs.readFileSync(path.join(source,'occt-import-js.js'));
  const wasm = fs.readFileSync(path.join(source,'occt-import-js.wasm'));
  // Copy the same bytes we verify, not a second read of mutable inputs.
  if (!js.length || js.length > 1048576 || wasm.length > 32*1048576
    || wasm.subarray(0,8).compare(Buffer.from([0,97,115,109,1,0,0,0])) !== 0
    || sha256(js) !== resolvedPin.jsSha256 || sha256(wasm) !== resolvedPin.wasmSha256) {
    throw Error('Optimized OCCT pair failed its pinned artifact check. Original vendor remains unchanged.');
  }
  const vendor = path.join(stagedExtension,'media','vendor');
  const target = path.join(vendor,'occt-fast');
  const tmp = fs.mkdtempSync(path.join(vendor,'.occt-fast-'));
  try {
    fs.writeFileSync(path.join(tmp,'occt-import-js.js'),js);
    fs.writeFileSync(path.join(tmp,'occt-import-js.wasm'),wasm);
    fs.writeFileSync(path.join(tmp,'manifest.json'),JSON.stringify({
      schemaVersion: 1, jsSha256: resolvedPin.jsSha256, wasmSha256: resolvedPin.wasmSha256,
    })+'\n');
    for (const notice of ['license.occt-import-js.txt','license.occt.txt']) fs.copyFileSync(path.join(vendor,'occt',notice),path.join(tmp,notice));
    fs.copyFileSync(path.join(source,'OCCT_LGPL_EXCEPTION.txt'),path.join(tmp,'OCCT_LGPL_EXCEPTION.txt'));
    fs.copyFileSync(path.join(root,'patches','occt-fast-step.patch'),path.join(tmp,'occt-fast-step.patch'));
    fs.copyFileSync(path.join(root,'patches','occt-step-mesh-groups.patch'),path.join(tmp,'occt-step-mesh-groups.patch'));
    fs.copyFileSync(path.join(root,'patches','occt-fast-source.txt'),path.join(tmp,'SOURCE.txt'));
    fs.renameSync(tmp,target);
  } finally { fs.rmSync(tmp,{force:true,recursive:true}); }
}
