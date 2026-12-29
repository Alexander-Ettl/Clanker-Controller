#!/usr/bin/env node
// Syncs Dimforge @dimforge/rapier3d-compat runtime assets from node_modules into the chat extension's
// gitignored media/vendor/rapier/ folder so offline 3D physics runs with zero network calls.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chatDir = fs.existsSync(path.join(root, 'extensions', 'chat'))
  ? path.join(root, 'extensions', 'chat')
  : path.join(root, 'ai-chat-panel');
const dest = path.join(chatDir, 'media', 'vendor', 'rapier');
const src = path.join(root, 'node_modules', '@dimforge', 'rapier3d-compat');
const checkOnly = process.argv.includes('--check');

const SYNC_LAYOUT = 'compat-esm-v1';

function requiredPresent(dir: string): boolean {
  return ['rapier.mjs', 'LICENSE'].every((entry) => fs.existsSync(path.join(dir, entry)));
}

export function syncRapier({ check = false } = {}) {
  const pkgFile = path.join(src, 'package.json');
  const pkgVersion = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version : null;
  const expectedStamp = pkgVersion ? `${pkgVersion}+${SYNC_LAYOUT}` : null;
  const stampFile = path.join(dest, '.version');
  const stamped = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, 'utf8').trim() : '';

  if (check) {
    if (!requiredPresent(dest) || (expectedStamp && stamped !== expectedStamp)) {
      throw new Error(`Missing or outdated Rapier3D assets at ${path.relative(root, dest)}. Run: node scripts/sync-rapier.mts`);
    }
    return { dest, version: stamped || pkgVersion || 'unknown', skipped: true };
  }

  if (expectedStamp && stamped === expectedStamp && requiredPresent(dest)) {
    return { dest, version: pkgVersion, skipped: true };
  }

  if (!pkgVersion) {
    if (requiredPresent(dest)) return { dest, version: stamped || 'pre-synced', skipped: true };
    throw new Error('node_modules/@dimforge/rapier3d-compat is not installed. Run `npm ci` (or `npm install`) before syncing Rapier3D.');
  }

  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(src, 'dist', 'rapier.mjs'), path.join(dest, 'rapier.mjs'));
  fs.copyFileSync(path.join(src, 'LICENSE'), path.join(dest, 'LICENSE'));
  fs.writeFileSync(stampFile, `${expectedStamp}\n`, 'utf8');
  return { dest, version: pkgVersion, skipped: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = syncRapier({ check: checkOnly });
  if (!checkOnly) console.log(`rapier3d-compat ${res.version} ${res.skipped ? 'up to date' : 'synced'} -> ${path.relative(root, res.dest)}`);
}
