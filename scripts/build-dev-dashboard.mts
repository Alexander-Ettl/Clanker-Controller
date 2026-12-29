#!/usr/bin/env node
import { readVariants } from './atlas-variants.mts';
import { readStandalone, standaloneDir } from './atlas-standalone.mts';
import { buildWiki } from './atlas-wiki.mts';
import { buildAtlasIconCatalog } from './atlas-icons.mts';
import { buildAgentContextInventory } from './atlas-agent-context.mts';
import { atlasSpecimenPage } from './atlas-specimen-page.mts';
import { createRequire } from 'node:module';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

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

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_CONFIG_COUNT;
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key];
  }
  return env;
}

function sourceCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', env: cleanGitEnv() }).trim();
  } catch {
    return 'local';
  }
}

function recentCommits(limit = 12) {
  try {
    const raw = execFileSync('git', ['log', `-n`, String(limit), '--pretty=format:%h\t%cs\t%s'], { cwd: root, encoding: 'utf8', env: cleanGitEnv() }).trim();
    if (!raw) return [];
    return raw.split('\n').map(line => {
      const [hash, date, ...rest] = line.split('\t');
      return { hash, date, subject: rest.join('\t') };
    });
  } catch {
    return [];
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function parseTodoBacklog() {
  const text = fs.existsSync(path.join(root, 'TODO.md')) ? fs.readFileSync(path.join(root, 'TODO.md'), 'utf8') : '';
  const sections = { priority: [], deferred: [] };
  let bucket = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^##\s+Priority/i.test(line)) { bucket = 'priority'; continue; }
    if (/^##\s+V1 Feature Targets/i.test(line)) { bucket = 'deferred'; continue; }
    if (/^##\s+/.test(line)) { bucket = null; continue; }
    if (!bucket) continue;
    const match = line.match(/^- \*\*([^*]+?)\*\*\s*(?:—|--|-)\s*(.+)$/);
    if (match) {
      const cleanDesc = match[2].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`([^`]+)`/g, '$1');
      sections[bucket].push({ id: match[1].trim(), desc: cleanDesc.trim() });
    }
  }
  return sections;
}

function parseV1Milestones() {
  const archPath = path.join(root, 'docs', 'architecture-v1-gpui.md');
  if (!fs.existsSync(archPath)) return [];
  const rows = [];
  for (const line of fs.readFileSync(archPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\|\s*\*\*(M\d+[^*]*)\*\*\s*\|\s*([^|]+)\|\s*([^|]+)\|/);
    if (match) {
      rows.push({
        name: match[1].trim(),
        scope: match[2].trim().replace(/`([^`]+)`/g, '$1'),
        gate: match[3].trim().replace(/`([^`]+)`/g, '$1'),
      });
    }
  }
  return rows;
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
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'extensions', 'chat', 'package.json'), 'utf8')).version;
const todoBacklog = parseTodoBacklog();
const v1Milestones = parseV1Milestones();
const commits = recentCommits(12);

const drafts = readVariants();
if (drafts.errors.length) throw Error('Atlas variants:\n' + drafts.errors.join('\n'));
const standalone = readStandalone();
if (standalone.errors.length) throw Error('Standalone versions:\n' + standalone.errors.join('\n'));
const wikiFiles = buildWiki();
const publicDir = path.join(targetDir, 'public');
fs.rmSync(publicDir, { recursive: true, force: true });
fs.mkdirSync(publicDir, { recursive: true });

if (includeStrategy) {
  fs.mkdirSync(path.join(publicDir, 'strategy'));
  fs.copyFileSync(path.join(root, 'docs', 'plans', 'funding-and-business-model.html'), path.join(publicDir, 'strategy', 'index.html'));
}

fs.mkdirSync(path.join(publicDir, 'presentation'), { recursive: true });
fs.copyFileSync(path.join(deckPublic, 'index.html'), path.join(publicDir, 'presentation', 'index.html'));
for (const file of ['favicon.svg', 'landscape.json', 'scenario.json', 'v1-ui.html', 'v1-visuals.html', 'v02-mock.html']) {
  const src = path.join(deckPublic, file);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(publicDir, file));
}
copyDir(path.join(deckPublic, 'img'), path.join(publicDir, 'img'));
// Build from source rather than relying on an installed extension or stale developer bundle.
const webviewBuild = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-dashboard-view-'));
const realUi = path.join(publicDir, 'real-ui');
try {
  execFileSync(process.execPath, [path.join(root,'scripts','build-webview.mts'), '--release', '--out='+webviewBuild], { stdio:'inherit' });
  execFileSync(process.execPath, [path.join(root,'scripts','build-deck-ui.mts'), '--out='+realUi], {
    stdio:'inherit', env:{...process.env, CLANKER_WEBVIEW_OUT:webviewBuild},
  });
  for (const name of fs.readdirSync(webviewBuild).filter(name=>name.endsWith('.js'))) {
    fs.copyFileSync(path.join(webviewBuild,name),path.join(realUi,name));
  }
} finally { fs.rmSync(webviewBuild, {recursive:true,force:true}); }
const pdfPackage = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const pdfRuntime = path.join(realUi,'vendor','pdfjs');
fs.mkdirSync(pdfRuntime,{recursive:true});
for (const name of ['pdf.min.mjs','pdf.worker.min.mjs']) fs.copyFileSync(path.join(pdfPackage,'build',name),path.join(pdfRuntime,name));
for (const name of ['standard_fonts','cmaps']) fs.cpSync(path.join(pdfPackage,name),path.join(pdfRuntime,name),{recursive:true});

// Inject the Atlas bridge into /real-ui/index.html (no-ops unless ?state= is present)
const realUiIndex = path.join(publicDir, 'real-ui', 'index.html');
if (fs.existsSync(realUiIndex)) {
  const html = fs.readFileSync(realUiIndex, 'utf8');
  fs.writeFileSync(realUiIndex, html.includes('/atlas-bridge.js') ? html : html.replace('</head>', '<script src="/atlas-bridge.js"></script>\n</head>'), 'utf8');
  writeText(path.join(realUi, 'specimen.html'), atlasSpecimenPage(fs.readFileSync(realUiIndex, 'utf8')));
}
writeText(path.join(publicDir, '_headers'), `/real-ui/*.js
  Cache-Control: public, max-age=300, stale-while-revalidate=86400
/real-ui/*.css
  Cache-Control: public, max-age=300, stale-while-revalidate=86400
/real-ui/vendor/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/scenario.json
  Cache-Control: public, max-age=300, stale-while-revalidate=86400
/img/*
  Cache-Control: public, max-age=3600, stale-while-revalidate=86400
/standalone/films/*.mp4
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/standalone/films/*.jpg
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
`);

for (const [name, content] of wikiFiles) writeText(path.join(publicDir, 'atlas/wiki', name), content);

fs.mkdirSync(path.join(publicDir, 'atlas'), { recursive: true });
fs.copyFileSync(path.join(atlasDir, 'index.html'), path.join(publicDir, 'atlas', 'index.html'));
writeText(path.join(publicDir, 'atlas', 'icon-catalog.json'), JSON.stringify(buildAtlasIconCatalog(root)));
writeText(path.join(publicDir, 'atlas', 'agent-context.json'), JSON.stringify(buildAgentContextInventory(root)));
writeText(path.join(publicDir, 'atlas', 'variants.json'), JSON.stringify(drafts));
writeText(path.join(publicDir, 'atlas', 'standalone.json'), JSON.stringify(standalone));
for (const part of ['sites', 'sites-v2', 'assets', 'kit']) {
  const src = path.join(standaloneDir, part);
  if (fs.existsSync(src)) copyDir(src, path.join(publicDir, 'standalone', part));
}
fs.rmSync(path.join(publicDir, 'standalone', 'kit', 'frame.ts'), { force: true });
writeText(
  path.join(publicDir, 'standalone', 'kit', 'frame.js'),
  esbuild.transformSync(fs.readFileSync(path.join(standaloneDir, 'kit', 'frame.ts'), 'utf8'), { loader: 'ts', target: 'es2022' }).code,
);
const webFilmsDir = path.join(root, '_work', 'DirectorsCut', 'Atlas-V2', 'WebFilms');
if (fs.existsSync(webFilmsDir)) copyDir(webFilmsDir, path.join(publicDir, 'standalone', 'films'));
// Third-party icon artwork (brand marks, Octicons, Codicons CC BY 4.0) must ship with its attribution.
const iconStudies = path.join(atlasDir, 'redesign', 'icons');
copyDir(iconStudies, path.join(publicDir, 'redesign', 'icons'));
const iconSources = fs.readFileSync(path.join(iconStudies, 'SOURCES.md'), 'utf8');
writeText(path.join(publicDir, 'atlas', 'icon-sources.txt'), iconSources
  .replaceAll('](licenses/', '](/redesign/icons/licenses/')
  .replace('](index.html)', '](/redesign/icons/index.html)'));
for (const tsName of ['atlas-app', 'landscape', 'alarm-clock', 'component-variants', 'atlas-data', 'atlas-bridge', 'baseline-manifest', 'compare-composer', 'component-map', 'component-search', 'component-specimens', 'dot-matrix-catalog', 'dot-matrix-page', 'agent-context-page', 'standalone-page', 'screen-resize', 'icon-catalog']) {
  const src = fs.readFileSync(path.join(atlasDir, `${tsName}.ts`), 'utf8');
  const js = esbuild.transformSync(src, { loader: 'ts', target: 'es2022', sourcefile: `${tsName}.ts` }).code;
  fs.writeFileSync(path.join(publicDir, `${tsName}.js`), js, 'utf8');
}
for (const file of ['components.html', 'component-map.css', 'dot-matrix-page.css', 'agent-context-page.css', 'standalone-page.css', 'alarm-clock.html']) {
  fs.copyFileSync(path.join(atlasDir, file), path.join(publicDir, file));
}
fs.copyFileSync(path.join(root, 'docs', 'model-selector-flow.html'), path.join(publicDir, 'model-selector-flow.html'));
if (fs.existsSync(path.join(atlasDir, 'scenarios'))) {
  copyDir(path.join(atlasDir, 'scenarios'), path.join(publicDir, 'scenarios'));
}
if (fs.existsSync(path.join(atlasDir, 'assets'))) {
  copyDir(path.join(atlasDir, 'assets'), path.join(publicDir, 'assets'));
}

fs.mkdirSync(path.join(publicDir, 'media'), { recursive: true });
for (const file of ['clanker-dark.svg', 'clanker.svg', 'style.css', 'settings.css', 'place-menu.css', 'attachment-docs.css', 'glass-ui.css', 'launcher.css', 'routine-card.css', 'schedule-timer.css', 'git-tree.css', 'agent-icons.js', 'cad-parsers.js', 'cad-viewer.js', 'cad-import-worker.js', 'attachment-markup.js', 'composer-features.js']) {
  const src = fs.existsSync(path.join(panelMedia, file)) ? path.join(panelMedia, file) : path.join(realUi, file);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(publicDir, 'media', file));
}
for (const library of ['meshoptimizer', 'occt', 'rapier']) {
  const libSrc = path.join(panelMedia, 'vendor', library);
  if (fs.existsSync(libSrc)) copyDir(libSrc, path.join(publicDir, 'media', 'vendor', library));
}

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
        <p>Explore the Clanker Controller ${pkgVersion} renderer, host integrations, the style guide and the field-guide wiki.</p>
        <div class="links">
          <a class="chip" href="/atlas/">Screens</a>
          <a class="chip" href="/atlas/#standalone/all/home/v2">Standalone concepts (10 × v1/v2)</a>
          <a class="chip" href="/atlas/#films">Concept films (40 scenarios)</a>
          <a class="chip" href="/atlas/wiki/">Wiki</a>
          <a class="chip" href="/atlas/#compare">Competitor Compare</a>
          <a class="chip" href="/atlas/#auto">How Auto picks a model</a>
          <a class="chip" href="/real-ui/?state=auth-hold">Try the sign-in warning fix</a>
          <a class="chip" href="/atlas/#style">Style guide</a>
          <a class="chip" href="/atlas/#dot-matrix">Dot matrix glyphs</a>
          <a class="chip" href="/atlas/#context">Agent context &amp; skills</a>
          <a class="chip" href="/atlas/#screens/radio">Build a radio (10 turns)</a>
          <a class="chip" href="/atlas/#screens/consultant">Consultant brief</a>
          <a class="chip" href="/atlas/#hosts/blender">In other apps</a>
        </div>
      </div>

      <div class="card">
        <div class="card-kicker"><span>/progress/</span><span>Live v1.0 Tracker</span></div>
        <h2><a href="/progress/">v1.0 Progress &amp; Decisions</a></h2>
        <p>Live roadmap tracker for Alex &amp; Jonas: architecture decisions (GPUI + clankerd + Hybrid 3D), 5-milestone critical path, open V1 backlog, and recent commits.</p>
        <div class="links">
          <a class="chip" href="/progress/">Open tracker</a>
          <a class="chip" href="/progress/#milestones">Milestones</a>
          <a class="chip" href="/progress/#backlog">Backlog (${todoBacklog.priority.length} priority)</a>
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

writeText(path.join(publicDir, 'progress', 'index.html'), `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Clanker Controller — v1.0 Progress Tracker</title>
  <link rel="icon" href="/favicon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #0f1014; --surface: #13151c; --surface-hover: #191c26; --surface-sunk: #0b0c0f;
      --ink: #ecebe7; --ink-body: #d9d8d2; --ink-soft: #9c9b94; --mute: #6d6c67;
      --hairline: rgba(255, 255, 255, 0.08); --hairline-strong: rgba(255, 255, 255, 0.14);
      --accent: #ffa66b; --accent-soft: rgba(255, 166, 107, 0.12); --ok: #3fcf8e; --ok-soft: rgba(63, 207, 142, 0.14);
      --sans: "Inter", system-ui, sans-serif; --mono: "JetBrains Mono", ui-monospace, monospace;
      color-scheme: dark;
    }
    html.paper {
      --bg: #f4f2ec; --surface: #fbfaf7; --surface-hover: #ffffff; --surface-sunk: #ebe8e0;
      --ink: #16161a; --ink-body: #2c2c30; --ink-soft: #5f5e5a; --mute: #7c7a74;
      --hairline: rgba(11, 11, 12, 0.08); --hairline-strong: rgba(11, 11, 12, 0.15);
      --accent: #c4552a; --accent-soft: rgba(196, 85, 42, 0.1); --ok: #18864b; --ok-soft: rgba(24, 134, 75, 0.12);
      color-scheme: light;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--ink); font: 400 14px/1.6 var(--sans); -webkit-font-smoothing: antialiased; font-variant-numeric: tabular-nums; }
    a { color: inherit; text-decoration: none; }
    .top { height: 56px; display: flex; align-items: center; gap: 12px; padding: 0 24px; border-bottom: 1px solid var(--hairline); position: sticky; top: 0; background: var(--bg); z-index: 10; }
    .brand { display: inline-flex; align-items: center; gap: 9px; font-weight: 700; font-size: 15px; letter-spacing: -0.02em; }
    .brand img { width: 22px; height: 22px; }
    .nav { display: inline-flex; gap: 14px; font-size: 13px; color: var(--ink-soft); margin-left: 8px; }
    .nav a:hover { color: var(--ink); }
    .spacer { flex: 1; }
    .seg { display: inline-flex; padding: 3px; gap: 2px; border-radius: 10px; background: var(--surface-sunk); border: 1px solid var(--hairline); }
    .seg button { border: 0; background: transparent; padding: 5px 11px; border-radius: 7px; font-size: 12px; font-weight: 500; color: var(--ink-soft); cursor: pointer; }
    .seg button[aria-selected="true"] { background: var(--surface-hover); color: var(--ink); box-shadow: inset 0 0 0 1px var(--hairline); }
    main { max-width: 1020px; margin: 0 auto; padding: 42px 24px 80px; }
    .eyebrow { display: inline-flex; align-items: center; gap: 8px; font: 500 12px var(--mono); color: var(--ink-soft); margin-bottom: 10px; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); }
    h1 { margin: 0; font-size: clamp(26px, 3.6vw, 36px); font-weight: 650; letter-spacing: -0.03em; line-height: 1.15; }
    .lede { margin: 10px 0 0; max-width: 68ch; font-size: 14.5px; color: var(--ink-soft); }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 26px; }
    .kpi { padding: 16px 18px; border-radius: 12px; border: 1px solid var(--hairline-strong); background: var(--surface); }
    .kpi-label { font: 500 11px var(--mono); text-transform: uppercase; letter-spacing: 0.06em; color: var(--mute); }
    .kpi-val { margin-top: 4px; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
    .kpi-sub { margin-top: 2px; font-size: 12px; color: var(--ink-soft); }
    section { margin-top: 38px; }
    h2 { margin: 0 0 14px; font-size: 18px; font-weight: 650; letter-spacing: -0.02em; display: flex; align-items: center; gap: 10px; }
    .badge { font: 500 11px var(--mono); padding: 2px 8px; border-radius: 999px; border: 1px solid var(--hairline-strong); color: var(--ink-soft); }
    .badge.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-soft); }
    .badge.accent { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
    .decisions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .card { padding: 18px; border-radius: 12px; border: 1px solid var(--hairline-strong); background: var(--surface); }
    .card h3 { margin: 6px 0 6px; font-size: 15px; font-weight: 650; }
    .card p { margin: 0; font-size: 13px; color: var(--ink-soft); }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .row { padding: 14px 16px; border-radius: 12px; border: 1px solid var(--hairline); background: var(--surface); display: grid; grid-template-columns: 230px 1fr; gap: 14px; align-items: start; }
    .row-title { font-weight: 600; font-size: 13.5px; }
    .row-meta { font: 400 12px var(--mono); color: var(--mute); margin-top: 3px; }
    .row-body { font-size: 13px; color: var(--ink-body); }
    .row-gate { margin-top: 6px; font-size: 12px; color: var(--ink-soft); }
    .commits { border: 1px solid var(--hairline); border-radius: 12px; overflow: hidden; background: var(--surface); }
    .commit { display: grid; grid-template-columns: 78px 92px 1fr; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--hairline); font-size: 13px; align-items: baseline; }
    .commit:last-child { border-bottom: 0; }
    .commit code { font: 500 12px var(--mono); color: var(--accent); }
    .commit time { font: 400 12px var(--mono); color: var(--mute); }
    @media (max-width: 780px) {
      .kpis { grid-template-columns: repeat(2, 1fr); }
      .decisions { grid-template-columns: 1fr; }
      .row { grid-template-columns: 1fr; gap: 6px; }
      .commit { grid-template-columns: 70px 1fr; }
      .commit time { display: none; }
      .nav { display: none; }
    }
  </style>
</head>
<body>
  <header class="top">
    <a class="brand" href="/"><img src="/img/projects/clanker.svg" alt="" />Clanker Controller</a>
    <nav class="nav" aria-label="Dashboard sections">
      <a href="/">Home</a>
      <a href="/atlas/">Atlas</a>
      <a href="/atlas/wiki/">Wiki</a>
      <a href="/presentation/">Presentation</a>
    </nav>
    <span class="spacer"></span>
    <div class="seg" role="radiogroup" aria-label="Theme">
      <button role="radio" data-theme="ink" aria-selected="true">Ink</button>
      <button role="radio" data-theme="paper" aria-selected="false">Paper</button>
    </div>
  </header>

  <main>
    <div class="eyebrow"><span class="dot"></span><span>Live build ${escapeHtml(builtAt)} · commit ${escapeHtml(sha)} · extension v${escapeHtml(pkgVersion)}</span></div>
    <h1>v1.0 Progress &amp; Architecture Tracker</h1>
    <p class="lede">Auto-generated directly from <code>TODO.md</code>, <code>docs/architecture-v1-gpui.md</code>, and <code>git log</code> so Alex &amp; Jonas share one live view of every milestone to v1.0.</p>

    <div class="kpis">
      <div class="kpi"><div class="kpi-label">Current Release</div><div class="kpi-val">v${escapeHtml(pkgVersion)}</div><div class="kpi-sub">Live on Marketplace &amp; Open VSX</div></div>
      <div class="kpi"><div class="kpi-label">Desktop Shell</div><div class="kpi-val">GPUI (Rust)</div><div class="kpi-sub">Isolated workspace + clankerd IPC</div></div>
      <div class="kpi"><div class="kpi-label">3D / CAD Strategy</div><div class="kpi-val">Hybrid</div><div class="kpi-sub">WebGPU/OCCT/Cycles + PreviewSurface</div></div>
      <div class="kpi"><div class="kpi-label">Open Backlog</div><div class="kpi-val">${todoBacklog.priority.length} / ${todoBacklog.deferred.length}</div><div class="kpi-sub">V1 Priority / Deferred targets</div></div>
    </div>

    <section id="decisions">
      <h2>Locked Architecture Decisions <span class="badge ok">Decided</span></h2>
      <div class="decisions">
        <div class="card">
          <span class="badge accent">Core Runtime</span>
          <h3>Zero-C Static <code>clankerd</code></h3>
          <p><code>core/</code> stays pure Rust (musl + Windows static) for universal VSIX packaging while serving both IDE webviews and the native desktop client over UDS / Named Pipe.</p>
        </div>
        <div class="card">
          <span class="badge accent">Desktop Client</span>
          <h3>Standalone GPUI Workspace</h3>
          <p><code>apps/desktop/</code> lives in its own Cargo workspace importing <code>clanker-protocol</code> + <code>clanker-client</code> so GPU crates never bloat or break VSIX CI builds.</p>
        </div>
        <div class="card">
          <span class="badge accent">3D &amp; Sharing</span>
          <h3>Hybrid 3D + Inert HTML Share</h3>
          <p>Keep our 14k-LOC WebGPU/WebGL2 + OCCT WASM + Cycles viewer behind <code>PreviewSurface</code> for v1.0 (native wgpu turntable in v1.1). Export chats as standalone inert HTML or <code>.clanker-share</code>.</p>
        </div>
      </div>
    </section>

    <section id="milestones">
      <h2>5-Milestone Critical Path to v1.0 <span class="badge">${v1Milestones.length} milestones</span></h2>
      <div class="list">
        ${v1Milestones.map((m, idx) => `<div class="row">
          <div>
            <div class="row-title">${escapeHtml(m.name)}</div>
            <div class="row-meta">${idx === 0 ? 'Active / Hardening' : idx === 1 ? 'Next Up' : 'Queued'}</div>
          </div>
          <div>
            <div class="row-body">${escapeHtml(m.scope)}</div>
            <div class="row-gate"><strong>Exit gate:</strong> ${escapeHtml(m.gate)}</div>
          </div>
        </div>`).join('\n        ')}
      </div>
    </section>

    <section id="backlog">
      <h2>V1 Priority Backlog <span class="badge">${todoBacklog.priority.length} items</span></h2>
      <div class="list">
        ${todoBacklog.priority.map(item => `<div class="row">
          <div class="row-title">${escapeHtml(item.id)}</div>
          <div class="row-body">${escapeHtml(item.desc)}</div>
        </div>`).join('\n        ')}
      </div>
    </section>

    <section id="commits">
      <h2>Recent Commits on <code>main</code> <span class="badge">${commits.length} latest</span></h2>
      <div class="commits">
        ${commits.map(c => `<div class="commit"><code>${escapeHtml(c.hash)}</code><time>${escapeHtml(c.date)}</time><span>${escapeHtml(c.subject)}</span></div>`).join('\n        ')}
      </div>
    </section>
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
    if (url.pathname === '/atlas' || url.pathname === '/presentation' || url.pathname === '/progress') {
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

// Everything under public/ is published. Refuse to build if this machine's home directory leaked into it.
const home = os.homedir();
const homePaths = [home, home.replaceAll('\\', '/'), JSON.stringify(home).slice(1, -1), encodeURIComponent(home)];
const leaks: string[] = [];
const scan = (dir: string) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) scan(file);
    else if (/\.(?:html|js|mjs|css|json|md|txt|svg)$/i.test(entry.name)) {
      const content = fs.readFileSync(file, 'utf8');
      if (homePaths.some(value => content.includes(value))) leaks.push(path.relative(publicDir, file));
    }
  }
};
if (home.length > 3) scan(publicDir);
if (leaks.length) throw new Error(`Local home path found in published files: ${leaks.slice(0, 8).join(', ')}`);

writeText(path.join(targetDir, 'wrangler.jsonc'), `{
  "name": "clanker-dev-dashboard",
  "main": "src/worker.js",
  "compatibility_date": "2026-11-01",
  "workers_dev": true,
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "run_worker_first": ["/sync", "/atlas", "/presentation", "/progress"]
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
public/standalone/films/*.mp4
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
- \`/progress/\` — Live v1.0 Progress &amp; Architecture Tracker (for Alex &amp; Jonas)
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
  const env = cleanGitEnv();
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
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const res = spawnSync(cmd, ['wrangler', 'deploy'], { cwd: targetDir, stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (res.status !== 0) process.exit(res.status || 1);
}
