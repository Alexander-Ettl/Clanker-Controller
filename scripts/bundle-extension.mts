#!/usr/bin/env node
// Bundles a staged copy of `extensions/chat/` with esbuild into:
//   - `extension.bundle.js` (extension-only code at the extension root)
//   - `lib/_shared.bundle.js` (lazy CJS module table shared by the extension and standalone CLIs,
//     placed in `lib/` so any top-level `lib/*.js` using `__dirname` keeps `__dirname === <ext>/lib`)
//   - In-place bundled standalone CLI / worker entrypoints under `lib/` (preserving exact `__filename`
//     and `require.main === module` behavior)
//   - Untouched verbatim assets (`cloud-warmup-plan.ts`, pre-minified `vendor/` bundles)
//
// Zero `lib/` modules are duplicated between `extension.bundle.js` and `lib/`.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

const DIRNAME_RE = /\b__dirname\b/;
const FILENAME_RE = /\b__filename\b/;
const REQUIRE_RE = /\brequire\s*\(\s*(['"])(\.[^'"]+)\1\s*\)/g;
const REQUIRE_RESOLVE_RE = /\brequire\.resolve\s*\(\s*(['"])(\.[^'"]+)\1\s*\)/g;

const SHARED_BUNDLE_NAME = '_shared.bundle.js';
const BUNDLED_STANDALONES = [
  'clanker-agent.ts',
  'clanker-ctl.ts',
  'clanker-preview.ts',
  'clanker-secret.ts',
  'command-guard.ts',
  'loop-workspace.ts',
  'reaction-mcp.ts',
  'run-due-cli.ts',
  'spell-worker.ts',
];
const VERBATIM_LIB_FILES = [
  path.join('vendor', 'hunspell', 'index.js'),
  path.join('vendor', 'pdf-lib', 'pdf-lib.min.js'),
];
// Source files that are bundled for Electron runtime AND preserved on disk (e.g. copied verbatim into Docker builds).
const KEEP_ON_DISK_LIB_FILES = [
  'cloud-warmup-plan.ts',
];
const EXTERNAL_ASSET_DIRS = ['media', 'cloud-warmup'];

function standaloneOutPath(file) {
  return file.endsWith('.ts') ? `${file.slice(0, -3)}.js` : file;
}

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function pruneEmptyDirs(dir, stopAt) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const child = path.join(dir, entry.name);
    pruneEmptyDirs(child, stopAt);
    try {
      if (child !== stopAt && fs.readdirSync(child).length === 0) {
        fs.rmdirSync(child);
      }
    } catch { /* ignore */ }
  }
}

const CODE_EXT_RE = /\.(?:c?js|ts)$/;

function resolveLocalModule(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.ts`,
    `${base}.cjs`,
    `${base}.json`,
    path.join(base, 'index.js'),
    path.join(base, 'index.ts'),
    path.join(base, 'index.cjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

function toRelImport(fromDir, targetFile) {
  const rel = path.relative(fromDir, targetFile).split(path.sep).join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function collectLibReachable(startFile, libDir, stopSet) {
  const seen = new Set();
  const queue = [startFile];
  while (queue.length) {
    const cur = queue.pop();
    if (!CODE_EXT_RE.test(cur)) continue;
    let src = '';
    try { src = fs.readFileSync(cur, 'utf8'); } catch { continue; }
    REQUIRE_RE.lastIndex = 0;
    let m;
    while ((m = REQUIRE_RE.exec(src)) !== null) {
      const resolved = resolveLocalModule(cur, m[2]);
      if (!resolved || !CODE_EXT_RE.test(resolved)) continue;
      if (!resolved.startsWith(libDir + path.sep)) continue;
      if (stopSet.has(resolved) || seen.has(resolved)) continue;
      seen.add(resolved);
      queue.push(resolved);
    }
  }
  return seen;
}

/**
 * Bundles `extension.js` inside a staged `dest` folder into `extension.bundle.js` plus a
 * deduplicated `lib/_shared.bundle.js` and thin bundled standalone entrypoints under `lib/`,
 * updates `dest/package.json`'s `main`, and prunes all absorbed `lib/*.js` files.
 *
 * @param {string} dest
 * @returns {Promise<{ bundleFile: string, bundleBytes: number, sharedBundleFile: string | null, sharedBundleBytes: number, sharedModuleCount: number, beforeJsCount: number, afterJsCount: number, prunedCount: number, keptExternalCount: number }>}
 */
export async function bundleStagedChatExtension(dest) {
  const rootDir = path.resolve(dest);
  const entryFile = fs.existsSync(path.join(rootDir, 'extension.ts'))
    ? path.join(rootDir, 'extension.ts')
    : path.join(rootDir, 'extension.js');
  const libDir = path.join(rootDir, 'lib');
  const bundleFile = path.join(rootDir, 'extension.bundle.js');
  const sharedBundleFile = path.join(libDir, SHARED_BUNDLE_NAME);
  if (!fs.existsSync(entryFile)) {
    throw new Error(`Missing staged entry file: ${entryFile}`);
  }

  const allLibFiles = walkFiles(libDir);
  const allLibJs = allLibFiles.filter((f) => CODE_EXT_RE.test(f) && !f.endsWith('.d.ts'));
  const beforeJsCount = allLibJs.length + 1;

  // 1. Classify files that must remain at their exact path under `lib/`.
  const bundledStandaloneSet = new Set();
  for (const rel of BUNDLED_STANDALONES) {
    const pTs = path.join(libDir, rel);
    const pJs = path.join(libDir, rel.replace(/\.ts$/, '.js'));
    if (fs.existsSync(pTs)) bundledStandaloneSet.add(pTs);
    else if (fs.existsSync(pJs)) bundledStandaloneSet.add(pJs);
  }
  const verbatimSet = new Set();
  for (const rel of VERBATIM_LIB_FILES) {
    const p = path.join(libDir, rel);
    if (fs.existsSync(p)) verbatimSet.add(p);
  }
  const keepOnDiskSet = new Set();
  for (const rel of KEEP_ON_DISK_LIB_FILES) {
    const p = path.join(libDir, rel);
    if (fs.existsSync(p)) keepOnDiskSet.add(p);
  }

  // Any JS `lib/` target referenced via `require.resolve('./...')` is kept at its exact path as a
  // bundled in-place module so `require.resolve()` never throws MODULE_NOT_FOUND.
  // Never emit an in-place `.ts` standalone bundle into the staged extension.
  for (const file of [entryFile, ...allLibJs]) {
    const src = fs.readFileSync(file, 'utf8');
    REQUIRE_RESOLVE_RE.lastIndex = 0;
    let rm;
    while ((rm = REQUIRE_RESOLVE_RE.exec(src)) !== null) {
      const target = resolveLocalModule(file, rm[2]);
      if (target && CODE_EXT_RE.test(target) && !target.endsWith('.ts') && target.startsWith(libDir + path.sep) && !verbatimSet.has(target)) {
        bundledStandaloneSet.add(target);
      }
    }
  }

  // Safety net: any additional lib file referencing `__filename`, or any nested `lib/sub/*.js`
  // referencing `__dirname`, stays verbatim at its exact path so its runtime paths never shift.
  const dirnameTopLevelSet = new Set();
  const pathsHelperFile = path.join(libDir, 'paths.ts');
  for (const file of allLibJs) {
    if (bundledStandaloneSet.has(file) || verbatimSet.has(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    if (FILENAME_RE.test(src)) {
      verbatimSet.add(file);
    } else if (DIRNAME_RE.test(src)) {
      if (path.dirname(file) !== libDir) {
        verbatimSet.add(file);
      } else if (file !== pathsHelperFile) {
        dirnameTopLevelSet.add(file);
      }
    }
  }

  // Transitive closure of verbatim files (in case any verbatim file requires sibling lib files).
  const verbatimClosure = new Set(verbatimSet);
  for (const file of verbatimSet) {
    for (const dep of collectLibReachable(file, libDir, verbatimClosure)) {
      verbatimClosure.add(dep);
    }
  }

  const keepExactFileSet = new Set([...bundledStandaloneSet, ...verbatimClosure]);

  // 2. Compute reachability from `extension.js` and every bundled standalone entrypoint
  //    (stopping at `keepExactFileSet`, which remain external across entrypoints).
  const entrypoints = [entryFile, ...bundledStandaloneSet];
  const reachCount = new Map();
  for (const ep of entrypoints) {
    for (const dep of collectLibReachable(ep, libDir, keepExactFileSet)) {
      let owners = reachCount.get(dep);
      if (!owners) { owners = new Set(); reachCount.set(dep, owners); }
      owners.add(ep);
    }
  }

  // 3. Build `sharedSet`: every `lib/` module needed by 2+ entrypoints, plus top-level `lib/*.js`
  //    modules using `__dirname` (which need `__dirname === <ext>/lib`), closed under local requires.
  const sharedSet = new Set();
  const sharedQueue = [];
  const addShared = (file) => {
    if (keepExactFileSet.has(file) || sharedSet.has(file)) return;
    sharedSet.add(file);
    sharedQueue.push(file);
  };
  for (const [file, owners] of reachCount) {
    if (owners.size >= 2) addShared(file);
  }
  for (const file of dirnameTopLevelSet) {
    addShared(file);
  }
  while (sharedQueue.length) {
    const cur = sharedQueue.pop();
    for (const dep of collectLibReachable(cur, libDir, keepExactFileSet)) {
      addShared(dep);
    }
  }

  const sharedIdOf = (file) => path.relative(libDir, file).split(path.sep).join('/');
  const externalAssetPrefixes = EXTERNAL_ASSET_DIRS.map((d) => path.join(rootDir, d) + path.sep);

  const resolveExternalAsset = (importer, spec) => {
    const base = path.resolve(path.dirname(importer), spec);
    if (!externalAssetPrefixes.some((prefix) => base.startsWith(prefix))) return null;
    const resolved = resolveLocalModule(importer, spec);
    if (resolved) return resolved;
    return /\.[a-z0-9]+$/i.test(base) ? base : `${base}.js`;
  };

  const bundledInputs = new Set();

  // 4. Build `lib/_shared.bundle.js` once with lazy __commonJS getters per shared module.
  let sharedBundleBytes = 0;
  if (sharedSet.size > 0) {
    const sharedIds = [...sharedSet].map(sharedIdOf).sort();
    const entryLines = [
      "'use strict';",
      'module.exports = {',
      ...sharedIds.map((id) => `  ${JSON.stringify(id)}: () => require(${JSON.stringify(`./${id}`)}),`),
      '};',
    ];
    const sharedPlugin = {
      name: 'clanker-shared-externals',
      setup(build) {
        build.onResolve({ filter: /^\./ }, (args) => {
          if (!args.importer) return null;
          const asset = resolveExternalAsset(args.importer, args.path);
          if (asset) return { path: toRelImport(libDir, asset), external: true };
          const resolved = resolveLocalModule(args.importer, args.path);
          if (!resolved) return null;
          if (keepExactFileSet.has(resolved)) {
            const target = bundledStandaloneSet.has(resolved) ? standaloneOutPath(resolved) : resolved;
            return { path: toRelImport(libDir, target), external: true };
          }
          return null;
        });
      },
    };
    const sharedResult = await esbuild.build({
      stdin: {
        contents: entryLines.join('\n'),
        resolveDir: libDir,
        sourcefile: '_shared-entry.js',
        loader: 'js',
      },
      bundle: true,
      minify: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      outfile: sharedBundleFile,
      metafile: true,
      external: ['vscode', 'esbuild'],
      plugins: [sharedPlugin],
      logLevel: 'warning',
    });
    const sharedCode = fs.readFileSync(sharedBundleFile, 'utf8');
    new vm.Script(sharedCode, { filename: SHARED_BUNDLE_NAME });
    sharedBundleBytes = Buffer.byteLength(sharedCode, 'utf8');
    for (const input of Object.keys(sharedResult.metafile?.inputs || {})) {
      if (!input.startsWith('<')) bundledInputs.add(path.resolve(input));
    }
  }

  // Helper plugin for `extension.bundle.js` and every bundled standalone CLI:
  // routes `sharedSet` imports through `lib/_shared.bundle.js` and keeps exact-path files & sibling assets external.
  const createConsumerPlugin = ({ outDir, selfEntry }) => {
    const sharedRel = toRelImport(outDir, sharedBundleFile);
    return {
      name: 'clanker-consumer-externals',
      setup(build) {
        build.onResolve({ filter: /^\./ }, (args) => {
          if (args.namespace === 'clanker-shared-shim') {
            return { path: args.path, external: true };
          }
          if (!args.importer) return null;
          const asset = resolveExternalAsset(args.importer, args.path);
          if (asset) return { path: toRelImport(outDir, asset), external: true };
          const resolved = resolveLocalModule(args.importer, args.path);
          if (!resolved || resolved === selfEntry) return null;
          if (keepExactFileSet.has(resolved)) {
            const target = bundledStandaloneSet.has(resolved) ? standaloneOutPath(resolved) : resolved;
            return { path: toRelImport(outDir, target), external: true };
          }
          if (sharedSet.has(resolved)) {
            return { path: sharedIdOf(resolved), namespace: 'clanker-shared-shim' };
          }
          return null;
        });
        build.onLoad({ filter: /.*/, namespace: 'clanker-shared-shim' }, (args) => ({
          contents: `module.exports = require(${JSON.stringify(sharedRel)})[${JSON.stringify(args.path)}]();`,
          loader: 'js',
          resolveDir: outDir,
        }));
      },
    };
  };

  // 5. Bundle `extension.js` -> `extension.bundle.js`.
  const extResult = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: bundleFile,
    metafile: true,
    external: ['vscode', 'esbuild'],
    plugins: [createConsumerPlugin({ outDir: rootDir, selfEntry: entryFile })],
    logLevel: 'warning',
  });
  const bundleCode = fs.readFileSync(bundleFile, 'utf8');
  new vm.Script(bundleCode, { filename: 'extension.bundle.js' });
  for (const input of Object.keys(extResult.metafile?.inputs || {})) {
    if (!input.startsWith('<')) bundledInputs.add(path.resolve(input));
  }

  // 6. Bundle standalone CLI / worker entrypoints under `lib/` (emitting `.js` and pruning `.ts`,
  //    preserving shebangs, permissions, `__filename`, and `require.main === module`).
  const standaloneOutputs = [];
  for (const file of bundledStandaloneSet) {
    const outDir = path.dirname(file);
    const outFile = standaloneOutPath(file);
    const mode = fs.statSync(file).mode;
    const saResult = await esbuild.build({
      entryPoints: [file],
      bundle: true,
      minify: true,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
      write: false,
      metafile: true,
      external: ['vscode', 'esbuild'],
      plugins: [createConsumerPlugin({ outDir, selfEntry: file })],
      logLevel: 'warning',
    });
    const code = saResult.outputFiles[0].text;
    new vm.Script(code, { filename: path.basename(outFile) });
    standaloneOutputs.push({ srcFile: file, outFile, code, mode });
    for (const input of Object.keys(saResult.metafile?.inputs || {})) {
      if (!input.startsWith('<')) bundledInputs.add(path.resolve(input));
    }
  }
  for (const { srcFile, outFile, code, mode } of standaloneOutputs) {
    fs.writeFileSync(outFile, code, 'utf8');
    if (srcFile !== outFile) fs.rmSync(srcFile, { force: true });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(outFile, mode); } catch { /* ignore */ }
    }
  }

  // 7. Prune absorbed `lib/*.{js,ts}` files that are not exact-path externals, preserved assets, or `_shared.bundle.js`.
  let prunedCount = 0;
  for (const file of allLibJs) {
    if (bundledInputs.has(file) && !keepExactFileSet.has(file) && !keepOnDiskSet.has(file) && file !== sharedBundleFile) {
      fs.rmSync(file, { force: true });
      prunedCount++;
    }
  }
  for (const file of allLibFiles) {
    if (file.endsWith('.d.ts')) {
      fs.rmSync(file, { force: true });
      prunedCount++;
    }
  }
  fs.rmSync(entryFile, { force: true });
  const entryTsFile = path.join(rootDir, 'extension.ts');
  if (fs.existsSync(entryTsFile)) fs.rmSync(entryTsFile, { force: true });
  pruneEmptyDirs(libDir, libDir);

  // 8. Point staged package.json `main` to `./extension.bundle.js`.
  const manifestPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.main = './extension.bundle.js';
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const afterJsCount = walkFiles(libDir).filter((f) => /\.(?:c?js)$/.test(f)).length + 1;
  return {
    bundleFile,
    bundleBytes: Buffer.byteLength(bundleCode, 'utf8'),
    sharedBundleFile: sharedSet.size > 0 ? sharedBundleFile : null,
    sharedBundleBytes,
    sharedModuleCount: sharedSet.size,
    beforeJsCount,
    afterJsCount,
    prunedCount,
    keptExternalCount: keepExactFileSet.size + (sharedSet.size > 0 ? 1 : 0),
  };
}
