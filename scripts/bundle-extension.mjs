#!/usr/bin/env node
// Bundles a staged copy of `extensions/chat/` with esbuild into a single `extension.bundle.js`
// at the extension root so VS Code activation parses one file instead of ~200 loose lib/*.js modules.
//
// Safety rule: any module under `lib/` that references `__dirname` or `__filename` (for resolving
// sibling scripts, `bin/`, `media/`, `skills/`, or spawning itself as a child worker) is kept
// external in `lib/` along with its transitive `require()` closure, so its runtime paths remain
// identical to unbundled dev execution.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

const PATH_SENSITIVE_RE = /\b__(?:dirname|filename)\b/;
const REQUIRE_RE = /\brequire\s*\(\s*(['"])(\.[^'"]+)\1\s*\)/g;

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

function resolveLocalModule(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.js'), path.join(base, 'index.cjs')];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

/**
 * Bundles `extension.js` inside a staged `dest` folder into `extension.bundle.js`,
 * updates `dest/package.json`'s `main`, and prunes pure bundled `lib/*.js` files
 * that are not required by any external/path-sensitive file.
 *
 * @param {string} dest
 * @returns {Promise<{ bundleFile: string, bundleBytes: number, beforeJsCount: number, afterJsCount: number, prunedCount: number, keptExternalCount: number }>}
 */
export async function bundleStagedChatExtension(dest) {
  const rootDir = path.resolve(dest);
  const entryFile = path.join(rootDir, 'extension.js');
  const libDir = path.join(rootDir, 'lib');
  const bundleFile = path.join(rootDir, 'extension.bundle.js');
  if (!fs.existsSync(entryFile)) {
    throw new Error(`Missing staged entry file: ${entryFile}`);
  }

  const allLibFiles = walkFiles(libDir);
  const allLibJs = allLibFiles.filter((f) => /\.(?:c?js)$/.test(f));
  const beforeJsCount = allLibJs.length + 1;

  // 1. Identify path-sensitive lib files (those using __dirname or __filename) plus any
  //    files referenced outside `extension.js` (e.g. cloud-warmup-plan.js copied by cloud-warmup.js).
  const externalLibSet = new Set();
  for (const file of allLibJs) {
    const src = fs.readFileSync(file, 'utf8');
    if (PATH_SENSITIVE_RE.test(src)) {
      externalLibSet.add(file);
    }
  }
  // Keep explicit runtime assets copied by name from lib/
  for (const extra of ['cloud-warmup-plan.js']) {
    const p = path.join(libDir, extra);
    if (fs.existsSync(p)) externalLibSet.add(p);
  }

  // 2. Compute transitive closure of local require()s from all external lib files
  //    so none of their runtime dependencies are pruned from `lib/`.
  const keepOnDisk = new Set(externalLibSet);
  const queue = [...externalLibSet];
  while (queue.length) {
    const cur = queue.pop();
    if (!/\.(?:c?js)$/.test(cur)) continue;
    let src = '';
    try { src = fs.readFileSync(cur, 'utf8'); } catch { continue; }
    REQUIRE_RE.lastIndex = 0;
    let m;
    while ((m = REQUIRE_RE.exec(src)) !== null) {
      const resolved = resolveLocalModule(cur, m[2]);
      if (resolved && resolved.startsWith(libDir + path.sep) && !keepOnDisk.has(resolved)) {
        keepOnDisk.add(resolved);
        queue.push(resolved);
      }
    }
  }

  // 3. Bundle extension.js at the extension root with a plugin that keeps path-sensitive
  //    lib modules external using their exact `./lib/...` relative path.
  const externalPlugin = {
    name: 'clanker-keep-path-sensitive-external',
    setup(build) {
      build.onResolve({ filter: /^\./ }, (args) => {
        if (!args.importer) return null;
        const resolved = resolveLocalModule(args.importer, args.path);
        if (!resolved) return null;
        if (externalLibSet.has(resolved)) {
          const rel = `./${path.relative(rootDir, resolved).split(path.sep).join('/')}`;
          return { path: rel, external: true };
        }
        return null;
      });
    },
  };

  const result = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: bundleFile,
    metafile: true,
    external: ['vscode'],
    plugins: [externalPlugin],
    logLevel: 'warning',
  });

  // Sanity-check syntax of the generated bundle before pruning anything.
  const bundleCode = fs.readFileSync(bundleFile, 'utf8');
  new vm.Script(bundleCode, { filename: 'extension.bundle.js' });

  // 4. Prune pure bundled lib/*.js files that are neither external nor required by an external lib file.
  const bundledInputs = new Set(
    Object.keys(result.metafile?.inputs || {}).map((p) => path.resolve(p)),
  );
  let prunedCount = 0;
  for (const file of allLibJs) {
    if (bundledInputs.has(file) && !keepOnDisk.has(file)) {
      fs.rmSync(file, { force: true });
      prunedCount++;
    }
  }
  fs.rmSync(entryFile, { force: true });

  // 5. Point staged package.json `main` to `./extension.bundle.js`.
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
    beforeJsCount,
    afterJsCount,
    prunedCount,
    keptExternalCount: keepOnDisk.size,
  };
}
