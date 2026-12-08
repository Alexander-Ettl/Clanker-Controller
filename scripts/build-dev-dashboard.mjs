#!/usr/bin/env node
import { buildWiki } from './atlas-wiki.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const atlasDir = path.join(root, 'apps', 'atlas');
const deckPublic = path.join(root, 'apps', 'proposal', 'public');
const panelMedia = path.join(root, 'extensions', 'chat', 'media');

const outArg = process.argv.find((a) => a.startsWith('--out='));
const targetDir = path.resolve(outArg ? outArg.slice('--out='.length) : (process.env.CLANKER_DASHBOARD_DIR || path.resolve(root, '..', 'clanker-dev-dashboard')));
const shouldDeploy = process.argv.includes('--deploy');
const shouldPush = process.argv.includes('--push');
const includeStrategy = process.argv.includes('--include-strategy');
if (includeStrategy && (!outArg?.slice('--out='.length) || shouldDeploy || shouldPush)) {
  throw new Error('--include-strategy requires a local --out directory and cannot be pushed or deployed.');
}

function sourceCommit() {
  try {
    const env = { ...process.env };
    delete env.GIT_CONFIG_COUNT;
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', env }).trim();
  } catch {
    return 'local';
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

const builtAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const sha = sourceCommit();

const wikiFiles = buildWiki();
const publicDir = path.join(targetDir, 'public');
fs.rmSync(publicDir, { recursive: true, force: true });
fs.mkdirSync(publicDir, { recursive: true });

if (includeStrategy) {
  fs.mkdirSync(path.join(publicDir, 'strategy'));
  fs.copyFileSync(path.join(root, 'docs', 'plans', 'funding-and-business-model.html'), path.join(publicDir, 'strategy', 'index.html'));
}

// Presentation sub-site and shared static assets
fs.mkdirSync(path.join(publicDir, 'presentation'), { recursive: true });
fs.copyFileSync(path.join(deckPublic, 'index.html'), path.join(publicDir, 'presentation', 'index.html'));
for (const file of ['favicon.svg', 'scenario.json', 'v1-ui.html', 'v1-visuals.html', 'v02-mock.html']) {
  const src = path.join(deckPublic, file);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(publicDir, file));
}
copyDir(path.join(deckPublic, 'img'), path.join(publicDir, 'img'));
execFileSync(process.execPath, [path.join(root, 'scripts', 'build-deck-ui.mjs'), `--out=${path.join(publicDir, 'real-ui')}`], { stdio: 'inherit' });

// Inject the Atlas bridge into /real-ui/index.html (no-ops unless ?state= is present)
const realUiIndex = path.join(publicDir, 'real-ui', 'index.html');
if (fs.existsSync(realUiIndex)) {
  const html = fs.readFileSync(realUiIndex, 'utf8');
  if (!html.includes('/atlas-bridge.js')) {
    fs.writeFileSync(realUiIndex, html.replace('</head>', '<script src="/atlas-bridge.js"></script>\n</head>'), 'utf8');
  }
}

for (const [name, content] of wikiFiles) writeText(path.join(publicDir, 'atlas/wiki', name), content);

// Atlas sub-site and its standalone assets
fs.mkdirSync(path.join(publicDir, 'atlas'), { recursive: true });
fs.copyFileSync(path.join(atlasDir, 'index.html'), path.join(publicDir, 'atlas', 'index.html'));
for (const file of ['atlas-data.js', 'atlas-bridge.js', 'compare-composer.js', 'components.html', 'alarm-clock.html']) {
  fs.copyFileSync(path.join(atlasDir, file), path.join(publicDir, file));
}
fs.copyFileSync(path.join(root, 'docs', 'model-selector-flow.html'), path.join(publicDir, 'model-selector-flow.html'));
if (fs.existsSync(path.join(atlasDir, 'scenarios'))) {
  copyDir(path.join(atlasDir, 'scenarios'), path.join(publicDir, 'scenarios'));
}
if (fs.existsSync(path.join(atlasDir, 'assets'))) {
  copyDir(path.join(atlasDir, 'assets'), path.join(publicDir, 'assets'));
}

// Real chat styles, CAD engine, markup editor, icons, and logos referenced under /media/
fs.mkdirSync(path.join(publicDir, 'media'), { recursive: true });
for (const file of ['clanker-dark.svg', 'clanker.svg', 'style.css', 'settings.css', 'attachment-docs.css', 'glass-ui.css', 'launcher.css', 'routine-card.css', 'schedule-timer.css', 'git-tree.css', 'agent-icons.js', 'cad-parsers.js', 'cad-viewer.js', 'cad-import-worker.js', 'attachment-markup.js', 'composer-features.js']) {
  const src = path.join(panelMedia, file);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(publicDir, 'media', file));
}
for (const library of ['meshoptimizer', 'occt']) copyDir(path.join(panelMedia, 'vendor', library), path.join(publicDir, 'media', 'vendor', library));

// Bare Dev Dashboard home page at /
writeText(path.join(publicDir, 'index.html'), `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Clanker Controller - Dev Dashboard</title>
  <link rel="icon" href="/favicon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #0f1014; --surface: #13151c; --surface-hover: #191c26; --surface-sunk: #0b0c0f;
      --ink: #ecebe7; --ink-body: #d9d8d2; --ink-soft: #9c9b94; --mute: #6d6c67;
      --hairline: rgba(255, 255, 255, 0.08); --hairline-strong: rgba(255, 255, 255, 0.14);
      --accent: #ffa66b; --accent-soft: rgba(255, 166, 107, 0.12); --ok: #3fcf8e;
      --sans: "Inter", system-ui, sans-serif; --mono: "JetBrains Mono", ui-monospace, monospace;
      --ease: cubic-bezier(0.22, 1, 0.36, 1);
      color-scheme: dark;
    }
    html.paper {
      --bg: #f4f2ec; --surface: #fbfaf7; --surface-hover: #ffffff; --surface-sunk: #ebe8e0;
      --ink: #16161a; --ink-body: #2c2c30; --ink-soft: #5f5e5a; --mute: #7c7a74;
      --hairline: rgba(11, 11, 12, 0.08); --hairline-strong: rgba(11, 11, 12, 0.15);
      --accent: #c4552a; --accent-soft: rgba(196, 85, 42, 0.1); --ok: #18864b;
      color-scheme: light;
    }
    * { box-sizing: border-box; }
    html, body { min-height: 100%; margin: 0; }
    body { background: var(--bg); color: var(--ink); font: 400 14px/1.55 var(--sans); -webkit-font-smoothing: antialiased; font-variant-numeric: tabular-nums; }
    a { color: inherit; text-decoration: none; }
    button { font: inherit; color: inherit; }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }

    .top { height: 56px; display: flex; align-items: center; gap: 12px; padding: 0 24px; border-bottom: 1px solid var(--hairline); }
    .brand { display: inline-flex; align-items: center; gap: 9px; font-weight: 700; font-size: 16px; letter-spacing: -0.02em; white-space: nowrap; }
    .brand img { width: 24px; height: 24px; }
    .tag { font: 500 11.5px var(--mono); color: var(--ink-soft); padding: 2px 8px; border-radius: 999px; border: 1px solid var(--hairline-strong); background: var(--surface); }
    .spacer { flex: 1; }
    .seg { display: inline-flex; padding: 3px; gap: 2px; border-radius: 10px; background: var(--surface-sunk); border: 1px solid var(--hairline); }
    .seg button { border: 0; background: transparent; padding: 5px 12px; border-radius: 7px; font-size: 12.5px; font-weight: 500; color: var(--ink-soft); cursor: pointer; transition: background-color 160ms var(--ease), color 160ms var(--ease); }
    .seg button:hover { color: var(--ink); }
    .seg button[aria-selected="true"] { background: var(--surface-hover); color: var(--ink); box-shadow: inset 0 0 0 1px var(--hairline); }

    main { max-width: 960px; margin: 0 auto; padding: 56px 24px 72px; }
    .eyebrow { display: inline-flex; align-items: center; gap: 8px; font: 500 12px var(--mono); color: var(--ink-soft); margin-bottom: 12px; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); }
    h1 { margin: 0; font-size: clamp(28px, 4vw, 38px); font-weight: 650; letter-spacing: -0.03em; line-height: 1.1; }
    .lede { margin: 12px 0 0; max-width: 58ch; font-size: 15px; color: var(--ink-soft); }

    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 34px; }
    .card { display: flex; flex-direction: column; gap: 10px; padding: 22px; border-radius: 14px; border: 1px solid var(--hairline-strong); background: var(--surface); transition: background-color 160ms var(--ease), border-color 160ms var(--ease), transform 160ms var(--ease); }
    .card:hover { background: var(--surface-hover); border-color: var(--accent); transform: translateY(-1px); }
    .card-kicker { font: 500 11.5px var(--mono); color: var(--mute); display: flex; justify-content: space-between; align-items: center; }
    .card h2 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
    .card p { margin: 0; color: var(--ink-soft); font-size: 13.5px; line-height: 1.5; flex: 1; }
    .links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .chip { font: 500 12px var(--mono); color: var(--ink-body); padding: 4px 10px; border-radius: 7px; border: 1px solid var(--hairline-strong); background: var(--bg); transition: border-color 140ms var(--ease), color 140ms var(--ease); }
    .chip:hover { border-color: var(--accent); color: var(--ink); }

    .blank { margin-top: 28px; padding: 18px 20px; border-radius: 12px; border: 1px dashed var(--hairline-strong); color: var(--mute); font-size: 13px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .blank code { font: 400 12px var(--mono); color: var(--ink-soft); }

    @media (max-width: 720px) {
      .grid { grid-template-columns: 1fr; }
      main { padding: 36px 16px 56px; }
      .top { padding: 0 14px; }
    }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  </style>
</head>
<body>
  <header class="top">
    <a class="brand" href="/"><img src="/img/projects/clanker.svg" alt="" />Clanker Controller</a>
    <span class="tag">dev</span>
    <span class="spacer"></span>
    <div class="seg" role="radiogroup" aria-label="Theme">
      <button role="radio" data-theme="ink" aria-selected="true">Ink</button>
      <button role="radio" data-theme="paper" aria-selected="false">Paper</button>
    </div>
  </header>

  <main>
    <div class="eyebrow"><span class="dot"></span><span>Synced ${builtAt} · ${sha}</span></div>
    <h1>Development dashboard</h1>
    <p class="lede">Shareable staging hub for Clanker Controller UI progress, style comparisons, and decks. Intentionally minimal while the workspace takes shape.</p>

    <section class="grid" aria-label="Sub-sites">
      <div class="card">
        <div class="card-kicker"><span>/atlas/</span><span>UI &amp; Design System</span></div>
        <h2><a href="/atlas/">Clanker Atlas</a></h2>
        <p>Browse every Clanker Controller 0.5.2 screen, inspect host integrations, walk through Takt 01, compare providers, read the style guide and search the field-guide wiki.</p>
        <div class="links">
          <a class="chip" href="/atlas/">Screens</a>
          <a class="chip" href="/atlas/wiki/">Wiki (0.5.2)</a>
          <a class="chip" href="/atlas/#compare">Competitor Compare</a>
          <a class="chip" href="/atlas/#auto">How Auto picks a model</a>
          <a class="chip" href="/real-ui/?state=auth-hold">Try the sign-in warning fix</a>
          <a class="chip" href="/atlas/#style">Style guide</a>
          <a class="chip" href="/atlas/#screens/radio">Build a radio (10 turns)</a>
          <a class="chip" href="/atlas/#screens/consultant">Consultant brief</a>
          <a class="chip" href="/atlas/#hosts/blender">In other apps</a>
        </div>
      </div>

      <div class="card">
        <div class="card-kicker"><span>/presentation/</span><span>Interactive Deck</span></div>
        <h2><a href="/presentation/">v1.0 Proposal Presentation</a></h2>
        <p>The full interactive Clanker Controller v1.0 presentation with embedded live UI mockups and synchronized presenter view.</p>
        <div class="links">
          <a class="chip" href="/presentation/">Open presentation</a>
        </div>
      </div>
      ${includeStrategy ? `
      <div class="card">
        <div class="card-kicker"><span>/strategy/</span><span>Local founder brief</span></div>
        <h2><a href="/strategy/">Funding &amp; business strategy</a></h2>
        <p>Funding plan, business model canvas and workspace break-even calculator.</p>
        <div class="links"><a class="chip" href="/strategy/#economics">Open calculator</a></div>
      </div>` : ''}
    </section>

    <div class="blank">
      <span>Dashboard modules coming later.</span>
      <code>npm run sync:dashboard -- --push --deploy</code>
    </div>
  </main>

  <script>
    const setTheme = (paper) => {
      document.documentElement.classList.toggle('paper', paper);
      document.querySelectorAll('[data-theme]').forEach((b) => b.setAttribute('aria-selected', String((b.dataset.theme === 'paper') === paper)));
      try { localStorage.setItem('clanker-dash-theme', paper ? 'paper' : 'ink'); } catch {}
    };
    document.querySelectorAll('[data-theme]').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.theme === 'paper')));
    try { if (localStorage.getItem('clanker-dash-theme') === 'paper') setTheme(true); } catch {}
  </script>
</body>
</html>
`);

// Cloudflare Worker entry (free static assets + /sync live presentation room + clean subpath redirects)
writeText(path.join(targetDir, 'src', 'worker.js'), `const MAX_SLIDE = 99;

export class PresentationRoom {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  open() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1);
  }

  broadcast(message, except) {
    const text = JSON.stringify(message);
    for (const ws of this.open()) {
      if (ws !== except) {
        try { ws.send(text); } catch {}
      }
    }
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const others = this.open().length;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const slide = (await this.ctx.storage.get('slide')) ?? null;
    server.send(JSON.stringify({ type: 'state', slide, others }));
    this.broadcast({ type: 'peers', n: others + 1 });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 200) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg && msg.type === 'go' && Number.isInteger(msg.slide) && msg.slide >= 0 && msg.slide <= MAX_SLIDE) {
      await this.ctx.storage.put('slide', msg.slide);
      this.broadcast({ type: 'go', slide: msg.slide }, ws);
    }
  }

  webSocketClose(ws) {
    try { ws.close(); } catch {}
    this.broadcast({ type: 'peers', n: this.open().length });
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/atlas' || url.pathname === '/presentation') {
      return Response.redirect(new URL(url.pathname + '/' + url.search, url.origin), 308);
    }
    if (url.pathname === '/sync') {
      const origin = request.headers.get('Origin');
      if (origin && new URL(origin).host !== url.host) return new Response('Forbidden', { status: 403 });
      return env.ROOM.get(env.ROOM.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
`);

writeText(path.join(targetDir, 'wrangler.jsonc'), `{
  "name": "clanker-dev-dashboard",
  "main": "src/worker.js",
  "compatibility_date": "2026-11-01",
  "workers_dev": true,
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "run_worker_first": ["/sync", "/atlas", "/presentation"]
  },
  "durable_objects": {
    "bindings": [{ "name": "ROOM", "class_name": "PresentationRoom" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["PresentationRoom"] }]
}
`);

writeText(path.join(targetDir, '.gitignore'), `.wrangler/
node_modules/
.DS_Store
`);

writeText(path.join(targetDir, '.github', 'workflows', 'deploy.yml'), `name: Deploy Dashboard Worker

on:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Check Cloudflare credentials
        id: creds
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: |
          if [ -n "$CLOUDFLARE_API_TOKEN" ] && [ -n "$CLOUDFLARE_ACCOUNT_ID" ]; then
            echo "ready=true" >> "$GITHUB_OUTPUT"
          else
            echo "ready=false" >> "$GITHUB_OUTPUT"
            echo "Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID repo secrets (or connect this repo in Cloudflare Workers Builds) for automatic deploys."
          fi
      - name: Deploy with Wrangler
        if: steps.creds.outputs.ready == 'true'
        uses: cloudflare/wrangler-action@v3
        with:
          apiToken: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          accountId: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
`);

writeText(path.join(targetDir, 'README.md'), `# Clanker Controller - Dev Dashboard

Cloudflare Worker hosting the Clanker Controller development dashboard and shareable sub-sites:

- \`/\` — Minimal Dev Dashboard
- \`/atlas/\` — Clanker Atlas (screens, hosts, Takt 01 walkthrough, provider comparison, style guide)
- \`/presentation/\` — Clanker Controller v1.0 Proposal Presentation (with live \`/sync\` room)

## Updating

Generated from the main \`Clanker-Controller\` repository:

\`\`\`bash
cd ~/dev/Clanker-Controller
npm run sync:dashboard -- --push --deploy
\`\`\`

Manual deploy from this folder:

\`\`\`bash
npx wrangler deploy
\`\`\`
`);

console.log(`Built clanker-dev-dashboard at ${targetDir} (source ${sha})`);

if (shouldPush) {
  const env = { ...process.env };
  delete env.GIT_CONFIG_COUNT;
  const runGit = (args) => {
    const res = spawnSync('git', args, { cwd: targetDir, stdio: 'inherit', env });
    if (res.status !== 0) process.exit(res.status || 1);
  };
  runGit(['add', '-A']);
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: targetDir, encoding: 'utf8', env }).trim();
  if (status) {
    runGit(['commit', '-m', `Sync dashboard from Clanker-Controller (${sha})`]);
    runGit(['push']);
  } else {
    console.log('Dashboard repository already up to date.');
  }
}

if (shouldDeploy) {
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
  delete env.CLOUDFLARE_API_TOKEN;
  const res = spawnSync('wrangler', ['deploy'], { cwd: targetDir, stdio: 'inherit', env });
  if (res.status !== 0) process.exit(res.status || 1);
}
