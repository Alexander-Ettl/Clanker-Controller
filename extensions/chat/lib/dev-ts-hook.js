'use strict';

// Dev-only CommonJS `.ts` loader for runtimes without native TypeScript type-stripping
// (e.g. Electron's embedded Node inside VS Code `--link` installs).
// Node 24+ strips types natively, and packaged VSIXs pre-bundle `.ts` via esbuild so this
// hook is a zero-cost no-op in both environments.

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

let installed = false;

function hasNativeTypeStripping() {
  return Boolean(process.features && process.features.typescript);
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
  if (installed) return;
  installed = true;
  if (hasNativeTypeStripping()) return;
  if (Module._extensions && Module._extensions['.ts']) return;
  const esbuild = loadEsbuild();
  if (!esbuild || typeof esbuild.transformSync !== 'function') return;
  Module._extensions['.ts'] = function compileTs(mod, filename) {
    const source = fs.readFileSync(filename, 'utf8');
    const result = esbuild.transformSync(source, {
      loader: 'ts',
      format: 'cjs',
      target: 'node20',
      sourcefile: filename,
    });
    mod._compile(result.code, filename);
  };
}

installDevTsHook();

module.exports = { installDevTsHook, hasNativeTypeStripping };
