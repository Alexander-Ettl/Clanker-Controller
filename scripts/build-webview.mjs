#!/usr/bin/env node
// Builds extensions/chat/webview-src/entry.ts with esbuild into an external dev build root
// (~/dev/clanker-build/webview/<checkout-key>/chat-ui.js, or --out=<dir> for VSIX staging).
// Never writes dist/ or build artifacts inside the git checkout.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extRoot = path.join(root, 'extensions', 'chat');
const { externalWebviewOutDir, BUNDLE_FILE } = require(path.join(extRoot, 'lib', 'webview-assets.js'));

const args = process.argv.slice(2);
const outArg = args.find((a) => a.startsWith('--out='))?.slice('--out='.length);
const fileArg = args.find((a) => a.startsWith('--outfile='))?.slice('--outfile='.length);
const release = args.includes('--release');
const watch = args.includes('--watch');

const outDir = outArg ? path.resolve(outArg) : externalWebviewOutDir(extRoot);
const outfile = fileArg ? path.resolve(fileArg) : path.join(outDir, BUNDLE_FILE);
fs.mkdirSync(path.dirname(outfile), { recursive: true });

const GZIP_BUDGET_BYTES = 20 * 1024; // 20 KiB gzip Phase 2 budget (Preact + @preact/signals + islands)

const buildOptions = {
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
  metafile: true,
  logLevel: 'silent',
};

if (watch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log(`Watching webview-src -> ${outfile}`);
} else {
  await esbuild.build(buildOptions);
  const raw = fs.readFileSync(outfile);
  const gz = zlib.gzipSync(raw);
  const kb = (raw.length / 1024).toFixed(2);
  const gzKb = (gz.length / 1024).toFixed(2);
  let releaseGzLen = gz.length;
  if (!release) {
    const minRes = await esbuild.build({
      ...buildOptions,
      outfile: undefined,
      sourcemap: false,
      minify: true,
      write: false,
    });
    releaseGzLen = zlib.gzipSync(minRes.outputFiles[0].contents).length;
  }
  const releaseGzKb = (releaseGzLen / 1024).toFixed(2);
  console.log(
    release
      ? `Built webview bundle: ${outfile} (${kb} KiB raw, ${gzKb} KiB gzip)`
      : `Built webview bundle: ${outfile} (${kb} KiB raw, ${gzKb} KiB dev gzip, ${releaseGzKb} KiB release gzip)`,
  );
  if (releaseGzLen > GZIP_BUDGET_BYTES) {
    console.error(`Webview foundation bundle exceeded 20 KiB release gzip budget (${releaseGzKb} KiB).`);
    process.exit(1);
  }
}
