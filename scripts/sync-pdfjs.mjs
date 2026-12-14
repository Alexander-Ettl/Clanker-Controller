#!/usr/bin/env node
// Syncs Mozilla pdfjs-dist runtime assets from node_modules into the chat extension's
// gitignored media/vendor/pdfjs/ folder. Keeps 200+ vendored files out of Git while
// ensuring dev links and packaged VSIX builds always carry the exact pinned runtime.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chatDir = fs.existsSync(path.join(root, 'extensions', 'chat'))
  ? path.join(root, 'extensions', 'chat')
  : path.join(root, 'ai-chat-panel');
const dest = path.join(chatDir, 'media', 'vendor', 'pdfjs');
const src = path.join(root, 'node_modules', 'pdfjs-dist');
const checkOnly = process.argv.includes('--check');

const SYNC_LAYOUT = 'modern-v1';
const EXCLUDED_WASM_FILES = new Set([
  'quickjs-eval.wasm',
  'quickjs-eval.js',
  'openjpeg_nowasm_fallback.js',
  'jbig2_nowasm_fallback.js',
]);

function requiredPresent(dir) {
  const baseOk = [
    'pdf.min.mjs',
    'pdf.worker.min.mjs',
    'LICENSE',
    'cmaps',
    'standard_fonts',
    'wasm',
  ].every((entry) => fs.existsSync(path.join(dir, entry)));
  if (!baseOk) return false;
  const wasmDir = path.join(dir, 'wasm');
  for (const excluded of EXCLUDED_WASM_FILES) {
    if (fs.existsSync(path.join(wasmDir, excluded))) return false;
  }
  return true;
}

export function readPdfjsPackageInfo() {
  const pkgFile = path.join(src, 'package.json');
  let version = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version : null;
  let resolvedUrl = null;
  const lockFile = path.join(root, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    try {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      const entry = lock?.packages?.['node_modules/pdfjs-dist'];
      if (entry) {
        if (!version && typeof entry.version === 'string') version = entry.version;
        if (typeof entry.resolved === 'string' && entry.resolved.startsWith('https://')) {
          resolvedUrl = entry.resolved;
        }
      }
    } catch { /* ignore */ }
  }
  if (!version) {
    const stampFile = path.join(dest, '.version');
    if (fs.existsSync(stampFile)) {
      version = fs.readFileSync(stampFile, 'utf8').trim().split('+')[0] || null;
    }
  }
  if (!resolvedUrl && version) {
    resolvedUrl = `https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-${version}.tgz`;
  }
  return { version, resolvedUrl };
}

export function syncPdfjs({ check = false } = {}) {
  const pkgFile = path.join(src, 'package.json');
  const pkgVersion = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version : null;
  const expectedStamp = pkgVersion ? `${pkgVersion}+${SYNC_LAYOUT}` : null;
  const stampFile = path.join(dest, '.version');
  const stamped = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, 'utf8').trim() : '';

  if (check) {
    if (!requiredPresent(dest) || (expectedStamp && stamped !== expectedStamp)) {
      throw new Error(`Missing or outdated PDF.js assets at ${path.relative(root, dest)}. Run: node scripts/sync-pdfjs.mjs`);
    }
    return { dest, version: stamped || pkgVersion || 'unknown', skipped: true };
  }

  if (expectedStamp && stamped === expectedStamp && requiredPresent(dest)) {
    return { dest, version: pkgVersion, skipped: true };
  }

  if (!pkgVersion) {
    if (requiredPresent(dest)) return { dest, version: stamped || 'pre-synced', skipped: true };
    throw new Error('node_modules/pdfjs-dist is not installed. Run `npm ci` (or `npm install`) before syncing PDF.js.');
  }

  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(src, 'build', 'pdf.min.mjs'), path.join(dest, 'pdf.min.mjs'));
  fs.copyFileSync(path.join(src, 'build', 'pdf.worker.min.mjs'), path.join(dest, 'pdf.worker.min.mjs'));
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dest, 'LICENSE'));
  for (const sub of ['cmaps', 'standard_fonts', 'wasm']) {
    fs.cpSync(path.join(src, sub), path.join(dest, sub), {
      recursive: true,
      filter: sub === 'wasm'
        ? (srcPath) => !EXCLUDED_WASM_FILES.has(path.basename(srcPath))
        : undefined,
    });
  }
  fs.writeFileSync(stampFile, `${expectedStamp}\n`, 'utf8');
  return { dest, version: pkgVersion, skipped: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = syncPdfjs({ check: checkOnly });
  if (!checkOnly) console.log(`pdfjs-dist ${res.version} ${res.skipped ? 'up to date' : 'synced'} -> ${path.relative(root, res.dest)}`);
}
