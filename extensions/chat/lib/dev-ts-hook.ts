'use strict';

// Dev-only CommonJS `.ts` loader and V8 compile-cache bootstrap.
// - Enables Node's built-in V8 bytecode compile cache (Node 22.8+/24+) into an external build
//   cache directory (~/dev/clanker-build/v8-compile-cache or os.tmpdir() fallback; NEVER inside
//   the repo or synced cloud folders), cutting cold-load of extension.ts by >5x.
// - On runtimes without native TypeScript type-stripping (e.g. older Electron Node inside VS Code
//   `--link` installs), installs an mtime+size-cached esbuild `.ts` loader in
//   ~/dev/clanker-build/ts-cache while preserving module directory & file paths via `mod._compile`.

const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

let installed = false;
let compileCacheEnabled = false;
let resolvedCacheBase = null;

function hasNativeTypeStripping() {
  return Boolean(process.features && process.features.typescript);
}

function externalBuildCacheBase() {
  if (resolvedCacheBase) return resolvedCacheBase;
  const envDir = process.env.CLANKER_BUILD_CACHE_DIR;
  if (envDir && envDir.trim()) {
    resolvedCacheBase = path.resolve(envDir.trim());
    return resolvedCacheBase;
  }
  const preferred = process.platform === 'win32'
    ? path.join('C:', 'Dev', 'clanker-build')
    : path.join(os.homedir(), 'dev', 'clanker-build');
  try {
    fs.mkdirSync(preferred, { recursive: true });
    resolvedCacheBase = preferred;
    return resolvedCacheBase;
  } catch {
    resolvedCacheBase = path.join(os.tmpdir(), 'clanker-build');
    return resolvedCacheBase;
  }
}

function enableV8CompileCache() {
  if (compileCacheEnabled) return;
  compileCacheEnabled = true;
  if (typeof Module.enableCompileCache !== 'function') return;
  if (process.env.CLANKER_DISABLE_COMPILE_CACHE === '1') return;
  try {
    const cacheDir = path.join(externalBuildCacheBase(), 'v8-compile-cache');
    Module.enableCompileCache(cacheDir);
  } catch { /* best effort; never fail module loading */ }
}

function loadEsbuild() {
  const candidates = [];
  try {
    const realHere = fs.realpathSync(__dirname);
    candidates.push(path.resolve(realHere, '..', '..', '..', 'node_modules', 'esbuild'));
    candidates.push(path.resolve(realHere, '..', 'node_modules', 'esbuild'));
  } catch { /* ignore */ }
  candidates.push('esbuild');
  for (const candidate of candidates) {
    try {
      // Dynamic require keeps esbuild out of packaged VSIX bundles.
      return module.require(candidate);
    } catch { /* try next */ }
  }
  return null;
}

function installDevTsHook() {
  enableV8CompileCache();
  if (installed) return;
  installed = true;
  if (hasNativeTypeStripping()) return;
  if (Module._extensions && Module._extensions['.ts'] && Module._extensions['.cts']) return;
  const esbuild = loadEsbuild();
  if (!esbuild || typeof esbuild.transformSync !== 'function') return;
  const tsCacheDir = path.join(externalBuildCacheBase(), 'ts-cache');
  let tsCacheReady = false;
  const compileTs = function compileTs(mod, filename) {
    let stat = null;
    let cacheFile = '';
    let header = '';
    try {
      stat = fs.statSync(filename);
      const key = crypto.createHash('sha1').update(filename).digest('hex').slice(0, 20);
      cacheFile = path.join(tsCacheDir, `${key}.cjs`);
      header = `// clanker-ts-cache:${stat.mtimeMs}:${stat.size}\n`;
      if (fs.existsSync(cacheFile)) {
        const cached = fs.readFileSync(cacheFile, 'utf8');
        if (cached.startsWith(header)) {
          mod._compile(cached.slice(header.length), filename);
          return;
        }
      }
    } catch { /* cache miss or unreadable; strip normally */ }

    const source = fs.readFileSync(filename, 'utf8');
    const result = esbuild.transformSync(source, {
      loader: 'ts',
      format: 'cjs',
      target: 'node20',
      sourcefile: filename,
    });
    if (cacheFile && header) {
      try {
        if (!tsCacheReady) {
          fs.mkdirSync(tsCacheDir, { recursive: true });
          tsCacheReady = true;
        }
        const tmp = `${cacheFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, header + result.code, 'utf8');
        fs.renameSync(tmp, cacheFile);
      } catch { /* best effort cache write */ }
    }
    mod._compile(result.code, filename);
  };
  if (!Module._extensions['.ts']) Module._extensions['.ts'] = compileTs;
  if (!Module._extensions['.cts']) Module._extensions['.cts'] = compileTs;
}

installDevTsHook();

module.exports = {
  installDevTsHook,
  hasNativeTypeStripping,
  enableV8CompileCache,
  externalBuildCacheBase,
};
