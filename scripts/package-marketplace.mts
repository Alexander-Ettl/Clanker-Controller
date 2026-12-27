#!/usr/bin/env node
// Builds the Marketplace / Open VSX packages for the extensions. See docs/publishing.md.
//   node scripts/package-marketplace.mts --publisher <id> [--target linux-x64|win32-x64|universal] [--stage <dir>] [--bin-dir <dir> | --no-bin] [--only chat|theme] [--pre-release] [--no-vendor-diet] [--fast-occt-dir <dir> | --no-fast-occt]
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
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { generateManifest, verifyManifestDir } from './build-rust-core.mts';
import { readPdfjsPackageInfo, syncPdfjs } from './sync-pdfjs.mts';
import { bundleStagedChatExtension } from './bundle-extension.mts';
import { stageFastOcct } from './stage-fast-occt.mts';
import { buildModules } from './build-modules.mts';
import { fetchFastOcct } from './fetch-fast-occt.mts';

const require = createRequire(import.meta.url);
const { releaseName } = require('../extensions/chat/lib/release-name.ts');
const { buildVendorManifest } = require('../extensions/chat/lib/vendor-asset-cache.ts');
const PLATFORM_KEY_RE = /^(linux|win32|darwin)-(x64|arm64)$/;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };

const publisher = opt('publisher', process.env.CLANKER_PUBLISHER);
if (!publisher || publisher === 'local') {
  console.error('Pass --publisher <your Marketplace publisher ID> (or set CLANKER_PUBLISHER).');
  process.exit(2);
}
const rawTarget = opt('target');
const target = rawTarget && rawTarget !== 'universal' ? rawTarget : null;
if (target && !PLATFORM_KEY_RE.test(target)) {
  console.error(`Unsupported --target "${target}". Expected "universal" or <linux|win32|darwin>-<x64|arm64>.`);
  process.exit(2);
}
const only = opt('only');
const preRelease = args.includes('--pre-release');
const noBin = args.includes('--no-bin');
const noVendorDiet = args.includes('--no-vendor-diet');
const fastOcctArg = opt('fast-occt-dir');
const noFastOcct = args.includes('--no-fast-occt');
if (args.includes('--fast-occt-dir') && (!fastOcctArg || fastOcctArg.startsWith('--'))) throw Error('Pass --fast-occt-dir <pinned artifact directory>.');
const binDirArg = opt('bin-dir');
const binDir = !noBin && binDirArg ? path.resolve(binDirArg) : null;
if (binDir && (!fs.existsSync(binDir) || !fs.statSync(binDir).isDirectory())) {
  console.error(`--bin-dir does not exist or is not a directory: ${binDir}`);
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

function readSourceBinVersion(dir) {
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (typeof parsed?.version === 'string' && parsed.version.trim()) return parsed.version.trim();
  } catch { /* ignore */ }
  return undefined;
}

/**
 * A chat can run on a computer with another system (extensions/chat/lib/remote-panel.ts). The package only has the build for
 * its own system, so the manifest names the others: files of the same release, used only when their hash fits.
 */
function nameRemoteDaemons(sourceRoot, destBin) {
  const source = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'manifest.json'), 'utf8'));
  const manifestPath = path.join(destBin, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.release = releaseName(JSON.parse(fs.readFileSync(path.join(path.dirname(destBin), 'package.json'), 'utf8')).version);
  manifest.remoteDaemons = Object.fromEntries(Object.entries<any>(source.daemons || {}).filter(([platform]) => platform !== target)
    .map(([platform, daemon]) => [platform, { file: `clankerd-${platform}${platform.startsWith('win32') ? '.exe' : ''}`, sha256: daemon.sha256, size: daemon.size }]));
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function prepareRustBinaries(dest) {
  const destBin = path.join(dest, 'bin');
  if (noBin) {
    fs.rmSync(destBin, { recursive: true, force: true });
    return;
  }

  if (target) {
    const sourceRoot = binDir || (fs.existsSync(destBin) ? destBin : null);
    if (!sourceRoot) return;
    const sourceVersion = readSourceBinVersion(sourceRoot);
    const targetSrcDir = path.join(sourceRoot, target);
    if (!fs.existsSync(targetSrcDir) || !fs.statSync(targetSrcDir).isDirectory()) {
      throw new Error(`Missing binaries for --target "${target}" under ${sourceRoot}`);
    }
    if (binDir) {
      fs.rmSync(destBin, { recursive: true, force: true });
      fs.mkdirSync(destBin, { recursive: true });
      copyTree(targetSrcDir, path.join(destBin, target));
    } else {
      for (const entry of fs.readdirSync(destBin, { withFileTypes: true })) {
        if (entry.name !== target) {
          fs.rmSync(path.join(destBin, entry.name), { recursive: true, force: true });
        }
      }
    }
    preserveUnixBinPermissions(destBin);
    generateManifest(destBin, { ...(sourceVersion ? { version: sourceVersion } : {}), fixUnixPermissions: true });
    if (binDir && fs.existsSync(path.join(sourceRoot, 'manifest.json'))) nameRemoteDaemons(sourceRoot, destBin);
    const result = verifyManifestDir(destBin, {
      requirePlatforms: [target],
      verifyHostBinary: false,
      checkUnixExecutableBit: true,
    });
    console.log(`[package] Verified target bin/manifest.json (${result.verified.map((v) => `${v.platformKey}:${v.size}B`).join(', ')})`);
    return;
  }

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

function measureTree(targetPath) {
  if (!fs.existsSync(targetPath)) return { files: 0, bytes: 0 };
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return { files: 1, bytes: stat.size };
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const sub = measureTree(path.join(targetPath, entry.name));
    files += sub.files;
    bytes += sub.bytes;
  }
  return { files, bytes };
}

function applyVendorDiet(dest) {
  const { version: pdfjsVersion, resolvedUrl: pdfjsResolvedUrl } = readPdfjsPackageInfo();
  const vendorManifest = buildVendorManifest(dest, {
    ...(pdfjsVersion ? { pdfjsVersion } : {}),
    ...(pdfjsResolvedUrl ? { pdfjsUrls: [pdfjsResolvedUrl] } : {}),
    stripped: !noVendorDiet,
  });
  const manifestOut = path.join(dest, 'media', 'vendor', 'vendor-manifest.json');
  fs.writeFileSync(manifestOut, `${JSON.stringify(vendorManifest)}\n`, 'utf8');

  if (noVendorDiet) {
    console.log('[package] Vendor asset diet disabled (--no-vendor-diet); wrote vendor-manifest.json');
    return;
  }

  const stripPaths = [
    path.join(dest, 'media', 'vendor', 'occt', 'occt-import-js.wasm'),
    path.join(dest, 'media', 'vendor', 'pdfjs', 'cmaps'),
    path.join(dest, 'media', 'vendor', 'pdfjs', 'standard_fonts'),
  ];
  let strippedFiles = 0;
  let strippedBytes = 0;
  for (const p of stripPaths) {
    const m = measureTree(p);
    strippedFiles += m.files;
    strippedBytes += m.bytes;
    fs.rmSync(p, { recursive: true, force: true });
  }
  console.log(
    `[package] Vendor asset diet: stripped ${strippedFiles} files (${Math.round(strippedBytes / 1024)} KB raw) -> on-demand SHA-256 cache (vendor-manifest.json)`,
  );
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

async function compileStagedVoiceRouter(dest: string) {
  const vrLib = path.join(dest, 'voice-router', 'lib');
  if (!fs.existsSync(vrLib)) return;
  for (const name of fs.readdirSync(vrLib)) {
    if (!/\.(?:mts|cts)$/.test(name)) continue;
    const srcFile = path.join(vrLib, name);
    const isEsm = name.endsWith('.mts');
    const outFile = path.join(vrLib, name.replace(/\.mts$/, '.mjs').replace(/\.cts$/, '.cjs'));
    const raw = fs.readFileSync(srcFile, 'utf8')
      .replace(/(from\s+['"]\.[^'"]+)\.mts(['"])/g, '$1.mjs$2')
      .replace(/(from\s+['"]\.[^'"]+)\.cts(['"])/g, '$1.cjs$2')
      .replace(/(require\s*\(\s*['"]\.[^'"]+)\.cts(['"]\s*\))/g, '$1.cjs$2')
      .replace(/(import\s*\(\s*['"]\.[^'"]+)\.mts(['"]\s*\))/g, '$1.mjs$2');
    const result = await esbuild.transform(raw, {
      loader: 'ts',
      format: isEsm ? 'esm' : 'cjs',
      target: 'node20',
      minify: false,
      sourcefile: srcFile,
    });
    fs.writeFileSync(outFile, result.code, 'utf8');
    fs.unlinkSync(srcFile);
  }
}

const EXTENSIONS = [
  {
    key: 'chat', dir: 'extensions/chat',
    async prepare(dest) {
      copyTree(path.join(root, 'packages', 'voice-router', 'lib'), path.join(dest, 'voice-router', 'lib')); // lib/voice-capture.ts prefers this copy
      await compileStagedVoiceRouter(dest);
      for (const reqFile of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
        const p = path.join(dest, 'media', 'vendor', 'pdfjs', reqFile);
        if (!fs.existsSync(p)) throw new Error(`Missing required PDF.js asset in staged package: ${p}`);
      }
      // A linked/development checkout cannot silently add an unverified runtime to a release.
      fs.rmSync(path.join(dest, 'media', 'vendor', 'occt-fast'), { recursive: true, force: true });
      // By default every package (CI, release, laptop) stages the same CI-built, hash-pinned kernel; a mismatch fails.
      if (!noFastOcct) stageFastOcct(fastOcctArg ? path.resolve(fastOcctArg) : await fetchFastOcct(), dest);
      applyVendorDiet(dest);
      // The package names the optional modules and their hashes; the archives themselves belong to the GitHub release.
      const { version } = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8'));
      const modules = await buildModules({ out: outDir, baseUrl: `https://github.com/${REPO}/releases/download/v${releaseName(version)}` });
      fs.mkdirSync(path.join(dest, 'modules'), { recursive: true });
      fs.renameSync(path.join(outDir, 'catalog.json'), path.join(dest, 'modules', 'catalog.json'));
      console.log(`[package] Built ${modules.length} module archives (${modules.map((m) => `${m.id}: ${Math.round(m.size / 1024)} KB`).join(', ')})`);
      const webviewOut = path.join(dest, 'media', 'webview-bundle.js');
      const webviewBuild = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-webview.mts'), '--release', `--outfile=${webviewOut}`], { cwd: root, stdio: 'inherit' });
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
  { key: 'theme', dir: 'extensions/theme', prepare() {} },
];

syncPdfjs();
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const env = { ...process.env, npm_config_cache: process.env.npm_config_cache || path.join(path.dirname(stage), 'tools', 'npm-cache') };

fs.mkdirSync(outDir, { recursive: true });
for (const ext of EXTENSIONS) {
  if (only && only !== ext.key) continue;
  const extTarget = ext.key === 'chat' ? target : null;
  const dest = path.join(stage, `${ext.key}${extTarget ? `-${extTarget}` : ''}`);
  fs.rmSync(dest, { recursive: true, force: true });
  copyTree(path.join(root, ext.dir), dest);
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dest, 'LICENSE'));
  await ext.prepare(dest);

  const manifestPath = path.join(dest, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.publisher = publisher;
  delete manifest.private; // vsce refuses to publish a private package
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  if (preRelease && !/^\d+\.\d+\.\d+$/.test(String(manifest.version || ''))) {
    console.error(`Pre-release versions must use numeric major.minor.patch (odd minor, e.g. 0.7.3), got "${manifest.version}".`);
    process.exit(2);
  }

  const file = path.join(outDir, `${manifest.name}-${manifest.version}${extTarget ? `-${extTarget}` : ''}.vsix`);
  const cmd = [
    '--yes', '@vscode/vsce', 'package',
    '--no-dependencies', '--allow-star-activation',
    ...(preRelease ? ['--pre-release'] : []),
    '--out', file,
    ...(extTarget ? ['--target', extTarget] : []),
  ];
  console.log(`\n== ${manifest.displayName} (${publisher}.${manifest.name}@${manifest.version}${extTarget ? ` [${extTarget}]` : ''}${preRelease ? ' [pre-release]' : ''})`);
  const r = spawnSync(npx, cmd, { cwd: dest, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status || 1);
  const vsixMb = (fs.statSync(file).size / (1024 * 1024)).toFixed(2);
  console.log(`-> ${file} (${vsixMb} MB)`);
}
