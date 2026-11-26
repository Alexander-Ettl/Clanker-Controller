#!/usr/bin/env node
// Local-only Clanker Controller UI Atlas & Style Guide server.
// Binds strictly to 127.0.0.1 so it is NEVER exposed to the network or deployed publicly.
// Usage: npm run ui:atlas   (or: node scripts/ui-atlas.mjs [--port=4173])
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const atlasDir = path.join(root, 'tools', 'ui-atlas');
const deckPublic = path.join(root, 'site-v1-proposal', 'public');
const panelMedia = path.join(root, 'ai-chat-panel', 'media');

const portArg = process.argv.find((a) => a.startsWith('--port='));
const PORT = portArg ? Number(portArg.split('=')[1]) : Number(process.env.ATLAS_PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

function safeJoin(base, rel) {
  const clean = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.join(base, clean);
  if (!full.startsWith(base)) return null;
  return full;
}

function serveFile(res, filePath, transform) {
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  if (transform) {
    res.end(transform(fs.readFileSync(filePath, 'utf8')));
  } else {
    fs.createReadStream(filePath).pipe(res);
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const p = decodeURIComponent(url.pathname);

  // 1. Atlas UI files
  if (p === '/' || p === '/index.html') {
    return serveFile(res, path.join(atlasDir, 'index.html'));
  }
  if (p === '/v03-views.html' || p === '/atlas-v02-bridge.js') {
    return serveFile(res, safeJoin(atlasDir, p.slice(1)));
  }

  // 2. Real v0.2 UI (served directly from site-v1-proposal/public/real-ui with local bridge injected in memory)
  if (p === '/real-ui/' || p === '/real-ui/index.html') {
    const htmlPath = path.join(deckPublic, 'real-ui', 'index.html');
    return serveFile(res, htmlPath, (html) =>
      html.replace('</head>', '<script src="/atlas-v02-bridge.js"></script>\n</head>')
    );
  }
  if (p.startsWith('/real-ui/')) {
    return serveFile(res, safeJoin(deckPublic, p.slice(1)));
  }

  // 3. Direct access to v0.3 interactive chat mockup + shared scenario & project icons
  if (p === '/v1-ui.html' || p === '/scenario.json' || p === '/favicon.svg' || p.startsWith('/img/')) {
    return serveFile(res, safeJoin(deckPublic, p.slice(1)));
  }

  // 4. Direct read-only access to ai-chat-panel/media (for real icon/logo inspection in Style Guide)
  if (p.startsWith('/media/')) {
    return serveFile(res, safeJoin(panelMedia, p.slice('/media/'.length)));
  }

  // 5. Fallback inside tools/ui-atlas
  const localFile = safeJoin(atlasDir, p.slice(1));
  if (localFile && fs.existsSync(localFile) && !fs.statSync(localFile).isDirectory()) {
    return serveFile(res, localFile);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Clanker UI Atlas (local-only, read-only) running at http://127.0.0.1:${PORT}`);
});
