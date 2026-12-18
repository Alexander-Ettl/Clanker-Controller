#!/usr/bin/env node
// Build one portable, single-threaded STEP WASM pair from pinned public inputs.
// node scripts/build-fast-occt.mts --work ~/dev/clanker-fast-occt --jobs 8 [--archive-cache <dir>]
// Run on Linux x64; the result is architecture-neutral. No files are generated in the checkout.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (key: string) => {
  const idx = args.indexOf(key);
  return idx < 0 ? undefined : args[idx + 1];
};
const workArg = flag('--work');
if (!workArg || process.platform !== 'linux' || process.arch !== 'x64') throw Error('Run on Linux x64 with --work <new directory outside the checkout>.');
const work = path.resolve(workArg);
const archiveCache = flag('--archive-cache');
const jobs = Number(flag('--jobs') || 8);
if (!Number.isInteger(jobs) || jobs < 1 || jobs > 32) throw Error('--jobs must be an integer from 1 to 32.');
function assertOutsideRepo(dir: string) {
  const rel = path.relative(root, dir);
  if (!rel.startsWith('..'+path.sep)) throw Error('The OCCT build directory must be outside the Clanker checkout.');
}
assertOutsideRepo(work);
fs.mkdirSync(work, { recursive: false });
assertOutsideRepo(fs.realpathSync(work));
const env: NodeJS.ProcessEnv = { ...process.env, TZ: 'UTC', LC_ALL: 'C', SOURCE_DATE_EPOCH: '1728950400' };
function cmd(exe: string, argv: string[], cwd = work) {
  const r = spawnSync(exe, argv, { cwd, env, stdio: 'inherit' });
  if (r.error || r.status !== 0) throw Error(`${exe} failed (${r.error?.message || r.signal || r.status})`);
}
const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const checkedPatch = path.join(root,'scripts','patches','occt-fast-step.patch');
if (digest(checkedPatch) !== '0e62189b5ed857c627d65ae200d19736a45146b3ad968960eafb071c5ecd84c1') throw Error('The indexed STEP patch digest has changed.');
const releases = [
  ['sdk.tar.xz','https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/8fe01288bc35668c13316324336ea00195dfb814/wasm-binaries.tar.xz','24a786666e6f48ed3c3944b44df5cf146c45cf4faece4cb2686312a3d052a00c','sdk','-xJf'],
  ['cmake.tar.gz','https://cmake.org/files/v3.31/cmake-3.31.6-linux-x86_64.tar.gz','5a1133ff103c71eb5120e2cc3de922733e7d8a26a98ae716397e8676adb367bf','cmake','-xzf'],
  ['importer.tar.gz','https://codeload.github.com/kovacsv/occt-import-js/tar.gz/refs/tags/0.0.23','89d1b75def80be77cec271da46cefced9614add5448d3408c705f2f440083dde','src','-xzf'],
  ['occt.tar.gz','https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/d2abb6d844231cb8f29be6894440874a4700e4a5','2715d89a1bc44dfd34dab88f729c445ea93f6b57d6539b0c89614a80ae144a6c','src/occt','-xzf'],
] as const;
for (const [file,url,sha,into,tarMode] of releases) {
  const archive = archiveCache ? path.resolve(archiveCache,file) : path.join(work,file);
  if (!archiveCache) cmd('curl',['--fail','--silent','--show-error','--location','--retry','2','--max-time','250','--output',archive,url]);
  if (digest(archive) !== sha) throw Error(`Hash mismatch for ${file}`);
  const dest = path.resolve(work,into);
  fs.mkdirSync(dest,{recursive:true});
  cmd('tar',[tarMode,archive,'--strip-components=1','-C',dest]);
}
const src = path.join(work,'src');
cmd('patch',['--batch','--forward','--fuzz=0','-p1','-i',checkedPatch],src);
const meshPatch=path.join(root,'scripts','patches','occt-step-mesh-groups.patch');
if(digest(meshPatch)!=='5c3e9f48e5671bc9d463b7b97ed6af37704567c1ca056d8d590bc0a975612f80') throw Error('The mesh-group patch digest has changed.');
cmd('patch',['--batch','--forward','--fuzz=0','-p1','-i',meshPatch],src);
const cmakeSource = path.join(src,'CMakeLists.txt');
const old = fs.readFileSync(cmakeSource,'utf8');
const needle = 'target_compile_options (OcctImportJS PUBLIC "$<$<CONFIG:Release>:-Oz>")';
const link = 'target_link_options (OcctImportJS PUBLIC --bind)';
if (old.split(needle).length !== 2 || old.split(link).length !== 2) throw Error('Unexpected upstream CMake definition.');
fs.writeFileSync(cmakeSource,old.replace(needle,[
  needle.replace(':-Oz',':-O3'),
  'target_compile_options (OcctImportJS PUBLIC "-ffile-prefix-map=${CMAKE_CURRENT_SOURCE_DIR}=/src/occt-import-js")',
].join('\n\t')).replace(link,`target_link_options (OcctImportJS PUBLIC -sDYNAMIC_EXECUTION=0)\n\t${link}`));
const sdk = path.join(work,'sdk');
const pystr = (val: string) => JSON.stringify(val);
const emConfig = path.join(work,'emscripten.cfg');
fs.writeFileSync(emConfig,`LLVM_ROOT = ${pystr(path.join(sdk,'bin'))}\nBINARYEN_ROOT = ${pystr(sdk)}\nNODE_JS = ${pystr(process.execPath)}\n`);
const tmpDir = path.join(work,'tmp');
Object.assign(env,{
  EM_CONFIG:emConfig,
  EM_CACHE:path.join(sdk,'emscripten','cache'),
  PATH:[path.join(sdk,'emscripten'),path.join(sdk,'bin'),path.join(work,'cmake','bin'),process.env.PATH || ''].join(path.delimiter),
  TMPDIR:tmpDir,
});
fs.mkdirSync(tmpDir);
cmd('emcc',['--version']);
cmd('emcmake',['cmake','-S','src','-B','build','-G','Unix Makefiles','-DEMSCRIPTEN=1','-DCMAKE_BUILD_TYPE=Release','-DCMAKE_EXPORT_COMPILE_COMMANDS=ON']);
cmd('cmake',['--build','build','--parallel',String(jobs)]);
const out = path.join(work,'artifact');
fs.mkdirSync(out);
for (const name of ['occt-import-js.js','occt-import-js.wasm']) fs.copyFileSync(path.join(work,'build','Release',name),path.join(out,name));
const wasm = fs.readFileSync(path.join(out,'occt-import-js.wasm'));
if (wasm.includes(Buffer.from(work))) throw Error('The build leaked its absolute working directory into the kernel.');
const manifest = {
  schemaVersion: 1, jsSha256: digest(path.join(out,'occt-import-js.js')), wasmSha256: digest(path.join(out,'occt-import-js.wasm')),
};
fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
fs.copyFileSync(path.join(src,'occt','OCCT_LGPL_EXCEPTION.txt'),path.join(out,'OCCT_LGPL_EXCEPTION.txt'));
console.log(JSON.stringify({artifact:out,...manifest,wasmBytes:wasm.length}));
