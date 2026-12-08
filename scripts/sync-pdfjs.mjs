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

function requiredPresent(dir) {
  return [
    'pdf.min.mjs',
    'pdf.worker.min.mjs',
    'LICENSE',
    'cmaps',
    'standard_fonts',
    'wasm',
  ].every((entry) => fs.existsSync(path.join(dir, entry)));
}

export function syncPdfjs({ check = false } = {}) {
  const pkgFile = path.join(src, 'package.json');
  const pkgVersion = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version : null;
  const stampFile = path.join(dest, '.version');
  const stamped = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, 'utf8').trim() : '';

  if (check) {
    if (!requiredPresent(dest) || (pkgVersion && stamped !== pkgVersion)) {
      throw new Error(`Missing or outdated PDF.js assets at ${path.relative(root, dest)}. Run: node scripts/sync-pdfjs.mjs`);
    }
    return { dest, version: stamped || pkgVersion || 'unknown', skipped: true };
  }

  if (pkgVersion && stamped === pkgVersion && requiredPresent(dest)) {
    return { dest, version: pkgVersion, skipped: true };
  }

  if (!pkgVersion) {
    if (requiredPresent(dest)) return { dest, version: stamped || 'pre-synced', skipped: true };
    throw new Error('node_modules/pdfjs-dist is not installed. Run `npm ci` (or `npm install`) before syncing PDF.js.');
  }

  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(src, 'legacy', 'build', 'pdf.min.mjs'), path.join(dest, 'pdf.min.mjs'));
  fs.copyFileSync(path.join(src, 'legacy', 'build', 'pdf.worker.min.mjs'), path.join(dest, 'pdf.worker.min.mjs'));
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dest, 'LICENSE'));
  for (const sub of ['cmaps', 'standard_fonts', 'wasm']) {
    fs.cpSync(path.join(src, sub), path.join(dest, sub), { recursive: true });
  }
  fs.writeFileSync(stampFile, `${pkgVersion}\n`, 'utf8');
  return { dest, version: pkgVersion, skipped: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = syncPdfjs({ check: checkOnly });
  if (!checkOnly) console.log(`pdfjs-dist ${res.version} ${res.skipped ? 'up to date' : 'synced'} -> ${path.relative(root, res.dest)}`);
}
