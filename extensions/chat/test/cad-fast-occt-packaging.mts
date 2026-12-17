import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stageFastOcct } from '../../../scripts/stage-fast-occt.mts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'clanker-fast-step-stage-'));
try {
  const stage=path.join(root,'stage');
  const stock=path.join(stage,'media','vendor','occt');
  const fast=path.join(stage,'media','vendor','occt-fast');
  const source=path.join(root,'external');
  const sources=['license.occt-import-js.txt','license.occt.txt'];
  fs.mkdirSync(stock,{recursive:true});
  fs.mkdirSync(source);
  for (const name of sources) fs.writeFileSync(path.join(stock,name),'notice');
  fs.writeFileSync(path.join(stock,'occt-import-js.wasm'),'original');
  const js=Buffer.from('fixture JS'), wasm=Buffer.from([0,97,115,109,1,0,0,0]);
  const sha=(b: Buffer)=>createHash('sha256').update(b).digest('hex');
  fs.writeFileSync(path.join(source,'occt-import-js.js'),js);
  fs.writeFileSync(path.join(source,'occt-import-js.wasm'),wasm);
  fs.writeFileSync(path.join(source,'OCCT_LGPL_EXCEPTION.txt'),'notice');
  const pin={jsSha256:sha(js),wasmSha256:sha(wasm)};
  assert.throws(()=>stageFastOcct(source,stage,{...pin,wasmSha256:'a'.repeat(64)}),/pinned artifact check/);
  assert(!fs.existsSync(fast));
  stageFastOcct(source,stage,pin);
  assert.deepEqual(fs.readFileSync(path.join(fast,'occt-import-js.js')),js);
  assert.deepEqual(fs.readFileSync(path.join(fast,'occt-import-js.wasm')),wasm);
  assert.equal(fs.readFileSync(path.join(stock,'occt-import-js.wasm'),'utf8'),'original');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fast,'manifest.json'),'utf8')),{schemaVersion:1,...pin});
  assert(fs.existsSync(path.join(fast,'SOURCE.txt')));
  assert(fs.existsSync(path.join(fast,'occt-fast-step.patch')));
  assert(fs.existsSync(path.join(fast,'occt-step-mesh-groups.patch')));
  console.log('verified package staging, hash refusal, manifest, and untouched original');
} finally {fs.rmSync(root,{force:true,recursive:true});}
