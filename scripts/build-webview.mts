#!/usr/bin/env node
// Builds extensions/chat/webview-src/entry.ts (foundation bundle) and all classic webview
// scripts under extensions/chat/webview-src/scripts/*.ts with esbuild into an external dev
// build root (~/dev/clanker-build/webview/<checkout-key>/, or --out=<dir> / --outfile=<path>
// for VSIX staging). Never writes dist/ or build artifacts inside the git checkout.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extRoot = path.join(root, 'extensions', 'chat');
const { externalWebviewOutDir, BUNDLE_FILE } = require(path.join(extRoot, 'lib', 'webview-assets.ts'));

const args = process.argv.slice(2);
const outArg = args.find((a) => a.startsWith('--out='))?.slice('--out='.length);
const fileArg = args.find((a) => a.startsWith('--outfile='))?.slice('--outfile='.length);
const release = args.includes('--release');
const watch = args.includes('--watch');

const outDir = outArg ? path.resolve(outArg) : (fileArg ? path.dirname(path.resolve(fileArg)) : externalWebviewOutDir(extRoot));
const outfile = fileArg ? path.resolve(fileArg) : path.join(outDir, BUNDLE_FILE);
fs.mkdirSync(path.dirname(outfile), { recursive: true });

const GZIP_BUDGET_BYTES = 20 * 1024; // 20 KiB gzip Phase 2 budget (Preact + @preact/signals + islands)

const foundationOptions = {
  entryPoints: [path.join(extRoot, 'webview-src', 'entry.ts')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['chrome114'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  outfile,
  sourcemap: release ? false : 'linked',
  minify: release,
  ...(release ? {} : { minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false }),
  metafile: true,
  logLevel: 'silent',
};

// Islands only Settings needs. The bundle becomes part of settings.js, which loads when Settings opens first.
const SETTINGS_PARTS = ['api-value', 'model-prompts', 'voice-hotkey', 'settings-computers'];
const settingsIslandOptions = {
  ...foundationOptions,
  entryPoints: [path.join(extRoot, 'webview-src', 'islands', 'settings-computers.tsx')],
  globalName: 'ClankerSettingsComputers',
  outfile: path.join(outDir, 'settings-computers.js'),
  sourcemap: false,
};

const scriptsSrcDir = path.join(extRoot, 'webview-src', 'scripts');

const STARTUP_CHAT_SCRIPTS = [
  'error-report',
  'theme-palette',
  'ui-effects',
  'liquid-glass',
  'copy-targets',
  'acp-tools',
  'tool-targets',
  'tool-format',
  'agent-icons',
  'chat-time',
  'limit-notice',
  'drop-zone',
  'bubble-shape',
  'clanker-mascot',
  'dot-matrix',
  'modules-ui',
  'place-menu',
  'status-words',
  'composer-features',
  'composer-mentions',
  'composer-markdown',
  'typing-assist',
];

const STARTUP_RAIL_SCRIPTS = [
  'error-report',
  'theme-palette',
  'ui-effects',
  'liquid-glass',
  'copy-targets',
  'acp-tools',
  'tool-targets',
  'tool-format',
  'agent-icons',
  'chat-time',
  'burn-rate',
  'ring-segments',
  'limit-notice',
  'drop-zone',
  'bubble-shape',
  'clanker-mascot',
  'dot-matrix',
  'modules-ui',
  'place-menu',
  'status-words',
  'composer-features',
  'composer-mentions',
  'composer-markdown',
  'typing-assist',
  'rail-drag',
];

const STARTUP_BUNDLES = [
  { file: 'startup-chat.bundle.js', scripts: STARTUP_CHAT_SCRIPTS },
  { file: 'startup-rail.bundle.js', scripts: STARTUP_RAIL_SCRIPTS },
];

function emitStartupBundles() {
  const cache = new Map();
  const readScript = (name) => {
    let code = cache.get(name);
    if (code !== undefined) return code;
    const file = path.join(outDir, `${name}.js`);
    code = fs.readFileSync(file, 'utf8')
      .replace(/\/\/# sourceMappingURL=[^\r\n]*\s*$/u, '')
      .trim();
    cache.set(name, code);
    return code;
  };
  for (const { file, scripts } of STARTUP_BUNDLES) {
    const joined = `${scripts.map(readScript).join(';\n')};\n`;
    fs.writeFileSync(path.join(outDir, file), joined, 'utf8');
  }
}

// The 3D viewer's helper modules ship inside cad-viewer.js, so every page that loads the viewer
// (chat, stage, CLI, proposal site) gets them without a longer script list.
const CAD_VIEWER_PARTS = ['dot-matrix', 'cad-analysis', 'cad-lookdev', 'cad-panels', 'cad-motion', 'cad-motion-glb', 'cad-stock', 'cad-tools', 'cad-toolpath-gl', 'cad-toolpath', 'cad-timeline', 'cad-build', 'cad-physics'];
// The import worker is a blob made from cad-parsers.js, so the G-code reader has to be inside that file.
const CAD_PARSER_PARTS = ['cad-gcode'];
const CAD_PARTS_MARK = '/* cad-viewer parts */';

function appendCadParts(target, names) {
  const file = path.join(outDir, `${target}.js`);
  if (!fs.existsSync(file)) return;
  const strip = (code) => code.replace(/\/\/# sourceMappingURL=[^\r\n]*\s*$/u, '').trim();
  // esbuild's watch mode skips files whose output is unchanged, so cut off the previous copy first.
  const own = strip(fs.readFileSync(file, 'utf8').split(CAD_PARTS_MARK)[0]);
  const parts = names.map((name) => strip(fs.readFileSync(path.join(outDir, `${name}.js`), 'utf8')));
  const map = release ? '' : `\n//# sourceMappingURL=${target}.js.map\n`;
  fs.writeFileSync(file, `${own}\n${CAD_PARTS_MARK}\n;${parts.join(';\n')};${map}`, 'utf8');
}

function appendCadViewerParts() {
  appendCadParts('cad-viewer', CAD_VIEWER_PARTS);
  appendCadParts('cad-parsers', CAD_PARSER_PARTS);
  appendCadParts('settings', SETTINGS_PARTS);
}

function listClassicScripts() {
  if (!fs.existsSync(scriptsSrcDir)) return [];
  return fs.readdirSync(scriptsSrcDir)
    .filter((name) => /\.ts$/.test(name) && !name.endsWith('.d.ts'))
    .sort()
    .map((name) => path.join(scriptsSrcDir, name));
}

function classicScriptsOptions(entryPoints) {
  return {
    entryPoints,
    bundle: false,
    platform: 'browser',
    target: ['chrome114'],
    outdir: outDir,
    outExtension: { '.js': '.js' },
    sourcemap: release ? false : 'linked',
    minify: release,
    ...(release ? {} : { minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false }),
    charset: 'utf8',
    logLevel: 'silent',
    plugins: [{
      name: 'emit-startup-bundles',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length) return;
          emitStartupBundles();
          appendCadViewerParts();
        });
      },
    }],
  };
}

if (watch) {
  const ctx = await esbuild.context(foundationOptions);
  await ctx.watch();
  await esbuild.build(settingsIslandOptions);
  const scripts = listClassicScripts();
  if (scripts.length) {
    const sCtx = await esbuild.context(classicScriptsOptions(scripts));
    await sCtx.watch();
  }
  console.log(`Watching webview-src (${scripts.length} scripts + entry.ts) -> ${outDir}`);
} else {
  const scripts = listClassicScripts();
  await esbuild.build(settingsIslandOptions); // first: it goes into settings.js
  await Promise.all([
    esbuild.build(foundationOptions),
    scripts.length ? esbuild.build(classicScriptsOptions(scripts)) : Promise.resolve(),
  ]);
  const raw = fs.readFileSync(outfile);
  const gz = zlib.gzipSync(raw);
  const kb = (raw.length / 1024).toFixed(2);
  const gzKb = (gz.length / 1024).toFixed(2);
  let releaseGzLen = gz.length;
  if (!release) {
    const minRes = await esbuild.build({
      ...foundationOptions,
      outfile: undefined,
      sourcemap: false,
      minify: true,
      write: false,
    });
    releaseGzLen = zlib.gzipSync(minRes.outputFiles[0].contents).length;
  }
  const releaseGzKb = (releaseGzLen / 1024).toFixed(2);
  const scriptNote = scripts.length ? ` + ${scripts.length} classic script${scripts.length === 1 ? '' : 's'}` : '';
  console.log(
    release
      ? `Built webview bundle: ${outfile} (${kb} KiB raw, ${gzKb} KiB gzip)${scriptNote}`
      : `Built webview bundle: ${outfile} (${kb} KiB raw, ${gzKb} KiB dev gzip, ${releaseGzKb} KiB release gzip)${scriptNote}`,
  );
  if (releaseGzLen > GZIP_BUDGET_BYTES) {
    console.error(`Webview foundation bundle exceeded 20 KiB release gzip budget (${releaseGzKb} KiB).`);
    process.exit(1);
  }
}
