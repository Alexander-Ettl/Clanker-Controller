#!/usr/bin/env node
// Local-only Clanker Controller UI Atlas & Style Guide server.
// Binds strictly to 127.0.0.1 so it is NEVER exposed to the network or deployed publicly.
// Usage: npm run ui:atlas   (or: node scripts/ui-atlas.mts [--port=4173])
import { readVariants } from './atlas-variants.mts';
import { readStandalone } from './atlas-standalone.mts';
import { buildWiki } from './atlas-wiki.mts';
import { buildAtlasIconCatalog } from './atlas-icons.mts';
import { buildAgentContextInventory } from './atlas-agent-context.mts';
import { atlasSpecimenPage } from './atlas-specimen-page.mts';
import { createRequire } from 'node:module';
import { compareStream } from './atlas-compare-stream.mts';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const atlasDir = path.join(root, 'apps', 'atlas');
const deckPublic = path.join(root, 'apps', 'proposal', 'public');
const panelMedia = path.join(root, 'extensions', 'chat', 'media');

// Build both layers from this checkout; Atlas cannot rely on stale VSIX or dev output.
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-atlas-ui-'));
const realUi = path.join(staging, 'real-ui');
const webviewBuild = path.join(staging, 'webview');
process.on('exit', () => fs.rmSync(staging, { recursive: true, force: true }));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
execFileSync(process.execPath, [path.join(root, 'scripts', 'build-webview.mts'), `--out=${webviewBuild}`], { stdio: ['ignore', 'ignore', 'inherit'] });
execFileSync(process.execPath, [path.join(root, 'scripts', 'build-deck-ui.mts'), `--out=${realUi}`], {
  env: { ...process.env, CLANKER_WEBVIEW_OUT: webviewBuild }, stdio: ['ignore', 'ignore', 'inherit'],
});
// The proposal deck intentionally omits PDF.js. Atlas previews real documents from the pinned
// development dependency, copied to this temporary fixture only (no clean-checkout side effects).
const pdfPackage = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const pdfRuntime = path.join(realUi, 'vendor', 'pdfjs');
fs.mkdirSync(pdfRuntime, { recursive: true });
for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.copyFileSync(path.join(pdfPackage, 'build', name), path.join(pdfRuntime, name));
for (const name of ['standard_fonts', 'cmaps']) fs.cpSync(path.join(pdfPackage, name), path.join(pdfRuntime, name), { recursive: true });


const portArg = process.argv.find((a) => a.startsWith('--port='));
const PORT = portArg ? Number(portArg.split('=')[1]) : Number(process.env.ATLAS_PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.obj': 'text/plain; charset=utf-8',
  '.stl': 'application/octet-stream',
  '.step': 'text/plain; charset=utf-8',
  '.dxf': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
};

function safeJoin(base, rel) {
  const clean = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.join(base, clean);
  if (!full.startsWith(base)) return null;
  return full;
}

// Pass `req` to let the browser reuse a file until it changes on disk. Every Atlas preview frame
// loads the same webview bundle, so revalidating with a 304 beats re-sending it, and unlike a max-age
// it never shows a stale build after `npm run build:webview`.
function serveFile(res, filePath, transform, contentTypeOverride, req?: http.IncomingMessage) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers: Record<string, string> = {
    'Content-Type': contentTypeOverride || MIME[ext] || 'application/octet-stream',
    'Cache-Control': req ? 'no-cache' : 'no-store',
  };
  if (req) {
    const stat = fs.statSync(filePath);
    if (!transform && req.headers.range && ext === '.mp4') {
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
        res.writeHead(206, {
          'Content-Type': headers['Content-Type'],
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
    headers['Accept-Ranges'] = 'bytes';
    headers.ETag = `W/"${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`;
    if (req.headers['if-none-match'] === headers.ETag) { res.writeHead(304, headers); res.end(); return; }
  }
  res.writeHead(200, headers);
  if (transform) {
    res.end(transform(fs.readFileSync(filePath, 'utf8')));
  } else {
    fs.createReadStream(filePath).pipe(res);
  }
}

let wikiFiles;
let iconCatalogJson: string | undefined;
const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (compareStream(req, res, url)) return;
  const p = decodeURIComponent(url.pathname);
  if (p === '/atlas/variants.json') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(readVariants()));
  }
  if (p === '/atlas/standalone.json') {
    res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(readStandalone()));
  }
  if (p.startsWith('/standalone/films/')) {
    const filmsDir = path.join(root, '_work', 'DirectorsCut', 'Atlas-V2', 'WebFilms');
    return serveFile(res, safeJoin(filmsDir, p.slice('/standalone/films/'.length)), undefined, undefined, req);
  }
  if (p === '/atlas/icon-sources.txt') {
    const file = path.join(root, 'apps/atlas/redesign/icons/SOURCES.md');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(file));
  }
  // Serve static drafts only through the sandboxed viewer, never as same-origin pages.
  if (p.startsWith('/variants/')) { res.writeHead(404); return res.end(); }
  if (p === '/atlas/icon-catalog.json') {
    try {
      iconCatalogJson ??= JSON.stringify(buildAtlasIconCatalog(root));
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(iconCatalogJson);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (p === '/atlas/agent-context.json') {
    try {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(buildAgentContextInventory(root)));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(error instanceof Error ? error.message : String(error));
    }
    return;
  }

  // 1. Atlas UI files
  if (p === '/atlas/wiki' || p.startsWith('/atlas/wiki/')) {
    if (!p.endsWith('/') && !path.extname(p)) {
      res.writeHead(308, { Location: p + '/' }); return res.end();
    }
    try {
      const key = p.slice('/atlas/wiki/'.length) + (p.endsWith('/') ? 'index.html' : '');
      if (!wikiFiles || key.endsWith('index.html')) wikiFiles = buildWiki();
      const data = wikiFiles.get(key);
      res.writeHead(data === undefined ? 404 : 200, { 'Content-Type': MIME[path.extname(key)] || 'text/plain', 'Cache-Control': 'no-store' });
      return res.end(data ?? 'Not found');
    } catch (error) { res.writeHead(500); return res.end(error.message); }
  }
  if (p === '/' || p === '/atlas/' || p === '/index.html') {
    return serveFile(res, path.join(atlasDir, 'index.html'));
  }
  // Auto routing flowchart (source of truth lives in docs/).
  if (p === '/model-selector-flow.html') {
    return serveFile(res, path.join(root, 'docs', 'model-selector-flow.html'));
  }
  if (p === '/atlas-bridge.js') {
    const tsFile = safeJoin(atlasDir, 'atlas-bridge.ts');
    return serveFile(res, tsFile, (src) => esbuild.transformSync(src, { loader: 'ts', target: 'es2022', sourcefile: 'atlas-bridge.ts' }).code, 'application/javascript; charset=utf-8', req);
  }

  // 2. The real chat UI (built above, with the local bridge injected in memory)
  if (p === '/real-ui/' || p === '/real-ui/index.html' || p === '/real-ui/specimen.html') {
    const htmlPath = path.join(realUi, 'index.html');
    return serveFile(res, htmlPath, (html) => {
      const bridged = html.replace('</head>', '<script src="/atlas-bridge.js"></script>\n</head>');
      return p === '/real-ui/specimen.html' ? atlasSpecimenPage(bridged) : bridged;
    });
  }
  if (p.startsWith('/real-ui/')) {
    return serveFile(res, safeJoin(realUi, p.slice('/real-ui/'.length)), undefined, undefined, req);
  }

  // 3. Shared scenario data & project icons
  if (p === '/landscape.json' || p === '/scenario.json' || p === '/favicon.svg' || p.startsWith('/img/')) {
    return serveFile(res, safeJoin(deckPublic, p.slice(1)), undefined, undefined, req);
  }

  // 4. Published media and generated webview scripts used by the Style Guide and Compare.
  if (p.startsWith('/media/')) {
    const name = p.slice('/media/'.length);
    const mediaFile = safeJoin(panelMedia, name);
    if (mediaFile && fs.existsSync(mediaFile)) return serveFile(res, mediaFile, undefined, undefined, req);
    return serveFile(res, safeJoin(webviewBuild, name), undefined, undefined, req);
  }

  // 5. Atlas route source (transpile .ts when a .js asset is requested)
  const localFile = safeJoin(atlasDir, p.slice(1));
  if (localFile && fs.existsSync(localFile) && !fs.statSync(localFile).isDirectory()) {
    return serveFile(res, localFile);
  }
  if (p.endsWith('.js')) {
    const tsFallback = safeJoin(atlasDir, p.slice(1, -3) + '.ts');
    if (tsFallback && fs.existsSync(tsFallback) && !fs.statSync(tsFallback).isDirectory()) {
      return serveFile(res, tsFallback, (src) => esbuild.transformSync(src, { loader: 'ts', target: 'es2022', sourcefile: path.basename(tsFallback) }).code, 'application/javascript; charset=utf-8');
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Clanker UI Atlas (local only) running at http://127.0.0.1:${server.address().port}`);
});
