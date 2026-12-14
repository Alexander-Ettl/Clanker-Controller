#!/usr/bin/env node
// Builds the Marketplace / Open VSX packages for the extensions. See docs/publishing.md.
//   node scripts/package-marketplace.mjs --publisher <id> [--target win32-x64] [--stage <dir>] [--bin-dir <dir>] [--only chat|usage|theme] [--store ovsx|marketplace]
//
// Why a staging copy: the repo keeps `publisher: "local"` so the installed dev junctions keep their extension ID
// and chat storage. The published build needs a real publisher, the shared voice-router/lib bundled in, optional
// staged `clanker-core` binaries under `bin/`, and the root README with absolute image links. All of that is done
// in a copy, so the repo itself is never rewritten.
// The staging folder and the npm cache live outside the synced folders (C:\Dev by default).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { verifyManifestDir } from './build-rust-core.mjs';
import { syncPdfjs } from './sync-pdfjs.mjs';
import { bundleStagedChatExtension } from './bundle-extension.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };

const publisher = opt('publisher', process.env.CLANKER_PUBLISHER);
if (!publisher || publisher === 'local') {
  console.error('Pass --publisher <your Marketplace publisher ID> (or set CLANKER_PUBLISHER).');
  process.exit(2);
}
const target = opt('target');
const only = opt('only');
const binDirArg = opt('bin-dir');
const binDir = binDirArg ? path.resolve(binDirArg) : null;
if (binDir && (!fs.existsSync(binDir) || !fs.statSync(binDir).isDirectory())) {
  console.error(`--bin-dir does not exist or is not a directory: ${binDir}`);
  process.exit(2);
}
const store = opt('store', 'ovsx');
if (store !== 'ovsx' && store !== 'marketplace') {
  console.error(`Unknown --store "${store}". Expected "ovsx" or "marketplace".`);
  process.exit(2);
}
const noBundle = args.includes('--no-bundle');
const stage = path.resolve(opt('stage', process.platform === 'win32' ? 'C:/Dev/clanker-publish' : path.join(os.tmpdir(), 'clanker-publish')));
if (/[\\/](Nextcloud|OneDrive)[\\/]/i.test(stage)) {
  console.error(`Refusing to stage inside a synced folder: ${stage}`);
  process.exit(2);
}
const outDir = path.join(stage, 'out');

const REPO = 'Alexander-Ettl/Clanker-Controller';
const raw = (p) => `https://raw.githubusercontent.com/${REPO}/main/${p}`;
const blob = (p) => `https://github.com/${REPO}/${/\/$/.test(p) ? 'tree' : 'blob'}/main/${p}`;

// The Marketplace needs absolute https links. Relative ones in the root README are resolved against the repo root.
function absolutise(markdown) {
  const clean = (p) => p.replace(/^\.\//, '');
  return markdown
    .replace(/(src=")(?!https?:|data:|#)([^"]+)"/g, (_, a, p) => `${a}${raw(clean(p))}"`)
    .replace(/(!\[[^\]]*\]\()(?!https?:|data:|#)([^)\s]+)\)/g, (_, a, p) => `${a}${raw(clean(p))})`)
    .replace(/(?<!!)(\[[^\]]*\]\()(?!https?:|mailto:|#)([^)\s]+)\)/g, (_, a, p) => `${a}${blob(clean(p))})`);
}

const SKIP = new Set(['node_modules', '.git', 'out']);
function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) && !src.endsWith('.vsix') });
}

function preserveUnixBinPermissions(destBinDir) {
  if (process.platform === 'win32' || !fs.existsSync(destBinDir)) return;
  for (const entry of fs.readdirSync(destBinDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('win32-')) continue;
    for (const name of ['clanker-core', 'clankerd']) {
      const candidate = path.join(destBinDir, entry.name, name);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        fs.chmodSync(candidate, 0o755);
      }
    }
  }
}

function prepareRustBinaries(dest) {
  const destBin = path.join(dest, 'bin');
  if (binDir) {
    fs.rmSync(destBin, { recursive: true, force: true });
    copyTree(binDir, destBin);
  }
  if (!fs.existsSync(destBin)) return;

  preserveUnixBinPermissions(destBin);
  const manifestPath = path.join(destBin, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const result = verifyManifestDir(destBin, {
      verifyHostBinary: false,
      checkUnixExecutableBit: true,
    });
    console.log(`[package] Verified bin/manifest.json (${result.verified.map((v) => `${v.platformKey}:${v.size}B`).join(', ')})`);
  } else if (binDir) {
    throw new Error(`Staged --bin-dir is missing manifest.json: ${manifestPath}`);
  }
}

async function minifyStagedMedia(dest) {
  const mediaDir = path.join(dest, 'media');
  if (!fs.existsSync(mediaDir)) return { count: 0, beforeBytes: 0, afterBytes: 0 };

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (dir === mediaDir && entry.name === 'vendor') continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext !== '.js' && ext !== '.css') continue;
        if (dir === mediaDir && entry.name === 'webview-bundle.js') continue;
        files.push(path.join(dir, entry.name));
      }
    }
  };
  walk(mediaDir);

  let beforeBytes = 0;
  let afterBytes = 0;
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const loader = ext === '.css' ? 'css' : 'js';
    const source = fs.readFileSync(file, 'utf8');
    beforeBytes += Buffer.byteLength(source, 'utf8');
    const result = await esbuild.transform(source, {
      loader,
      minify: true,
      charset: 'utf8',
      target: ['chrome114'],
      sourcefile: path.relative(mediaDir, file),
    });
    if (loader === 'js') {
      new vm.Script(result.code, { filename: path.basename(file) });
    }
    fs.writeFileSync(file, result.code, 'utf8');
    afterBytes += Buffer.byteLength(result.code, 'utf8');
  }
  return { count: files.length, beforeBytes, afterBytes };
}

const EXTENSIONS = [
  {
    key: 'chat', dir: 'extensions/chat',
    async prepare(dest) {
      copyTree(path.join(root, 'packages', 'voice-router', 'lib'), path.join(dest, 'voice-router', 'lib')); // lib/voice-capture.js prefers this copy
      for (const reqFile of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
        const p = path.join(dest, 'media', 'vendor', 'pdfjs', reqFile);
        if (!fs.existsSync(p)) throw new Error(`Missing required PDF.js asset in staged package: ${p}`);
      }
      const webviewOut = path.join(dest, 'media', 'webview-bundle.js');
      const webviewBuild = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-webview.mjs'), '--release', `--outfile=${webviewOut}`], { cwd: root, stdio: 'inherit' });
      if (webviewBuild.status !== 0 || !fs.existsSync(webviewOut)) {
        throw new Error(`Failed to build staged webview bundle: ${webviewOut}`);
      }
      const mediaStats = await minifyStagedMedia(dest);
      console.log(`[package] Minified ${mediaStats.count} staged media assets (${Math.round(mediaStats.beforeBytes / 1024)} KB -> ${Math.round(mediaStats.afterBytes / 1024)} KB)`);
      fs.writeFileSync(path.join(dest, 'README.md'), absolutise(fs.readFileSync(path.join(root, 'README.md'), 'utf8')));
      prepareRustBinaries(dest);
      if (!noBundle) {
        const stats = await bundleStagedChatExtension(dest);
        console.log(`[package] Bundled extension.bundle.js (${Math.round(stats.bundleBytes / 1024)} KB; JS files ${stats.beforeJsCount} -> ${stats.afterJsCount}, pruned ${stats.prunedCount})`);
      }
    },
  },
  // VS Code Marketplace already has an unrelated/retired listing under `antigravity-usage-statusbar`,
  // so the Marketplace package uses `clanker-usage-statusbar` while Open VSX and local dev keep the original ID.
  { key: 'usage', dir: 'extensions/usage', marketplaceName: 'clanker-usage-statusbar', prepare() {} },
  { key: 'theme', dir: 'extensions/theme', prepare() {} },
];

syncPdfjs();
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const env = { ...process.env, npm_config_cache: process.env.npm_config_cache || path.join(path.dirname(stage), 'tools', 'npm-cache') };

fs.mkdirSync(outDir, { recursive: true });
for (const ext of EXTENSIONS) {
  if (only && only !== ext.key) continue;
  const dest = path.join(stage, ext.key);
  fs.rmSync(dest, { recursive: true, force: true });
  copyTree(path.join(root, ext.dir), dest);
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dest, 'LICENSE'));
  await ext.prepare(dest);

  const manifestPath = path.join(dest, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.publisher = publisher;
  if (store === 'marketplace' && ext.marketplaceName) manifest.name = ext.marketplaceName;
  delete manifest.private; // vsce refuses to publish a private package
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const file = path.join(outDir, `${manifest.name}-${manifest.version}${target ? `-${target}` : ''}.vsix`);
  const cmd = ['--yes', '@vscode/vsce', 'package', '--no-dependencies', '--allow-star-activation', '--out', file, ...(target ? ['--target', target] : [])];
  console.log(`\n== ${manifest.displayName} (${publisher}.${manifest.name}@${manifest.version})`);
  const r = spawnSync(npx, cmd, { cwd: dest, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status || 1);
  console.log(`-> ${file}`);
}
