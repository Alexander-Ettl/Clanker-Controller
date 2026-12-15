'use strict';

const STANDALONE_ENTRY_FILE = require('node:path').join(__dirname, 'clanker-preview.js');
// clanker-preview: lets any AI agent running in Clanker Controller use Clanker's built-in 2D & 3D
// preview engine (cad-parsers.js + cad-viewer.js + bundled OCCT WASM) from the shell for crisp
// screenshots, multi-angle contact sheets, geometry inspection, and automated CAD validation.
//
//   node ~/.clanker/clanker-preview.js render <file> [options]
//   node ~/.clanker/clanker-preview.js sheet  <file> [options]
//   node ~/.clanker/clanker-preview.js inspect <file> [--json]
//   node ~/.clanker/clanker-preview.js validate <file> [--require-watertight] [--expect-size WxDxH] [--tolerance 0.5]
//
// Shorthand: `node ~/.clanker/clanker-preview.js <file>` runs `render`.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nodeModulesDirs } = require('./paths.ts');

declare const document: any;
declare const window: any;
declare const Image: any;

const LAUNCHER = 'clanker-preview.js';
const WRAPPER = process.platform === 'win32' ? 'clanker-preview.cmd' : 'clanker-preview';
const MEDIA_DIR = path.resolve(__dirname, '..', 'media');
const CAD_3D_EXTS = new Set(['stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'off', 'amf']);
const GERBER_EXTS = new Set(['gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr']);
const EXCELLON_EXTS = new Set(['drl', 'xln']);
const CPL_EXTS = new Set(['pos']);
const CAD_2D_EXTS = new Set(['dxf', 'dwg', ...GERBER_EXTS, ...EXCELLON_EXTS, ...CPL_EXTS]);
const ALL_EXTS = new Set([...CAD_3D_EXTS, ...CAD_2D_EXTS, 'svg']);
const PRESET_VIEWS = new Set(['auto', 'iso', 'front', 'back', 'top', 'bottom', 'right', 'left']);
const RENDER_MODES = new Set(['studio', 'clay', 'xray', 'wireframe', 'hairline', 'cartoon']);
const MIN_RENDER_W = 200;
const MIN_RENDER_H = 150;
const MAX_RENDER_DIM = 8192;
const DEFAULT_RENDER_TIMEOUT_MS = 120000;
const LOCK_STALE_MS = 180000;

const homeDir = () => process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
const extOf = (file) => path.extname(String(file || '')).replace(/^\./, '').toLowerCase();
const slug = (text) => String(text || 'preview').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'preview';

function writeIfChanged(file, content, mode = null) {
  let same = false;
  try { same = fs.readFileSync(file, 'utf8') === content; } catch { /* new file */ }
  if (!same) fs.writeFileSync(file, content, 'utf8');
  if (mode != null && process.platform !== 'win32') {
    try { fs.chmodSync(file, mode); } catch { /* ignore */ }
  }
}

/** Publishes ~/.clanker/clanker-preview.js AND a self-resolving ~/.clanker/clanker-preview wrapper script. */
function publish({ home = homeDir(), script = STANDALONE_ENTRY_FILE, nodeBin = process.execPath } = {}) {
  fs.mkdirSync(home, { recursive: true });
  const target = fs.realpathSync(script);
  const scriptBase = path.basename(target);
  const launcher = [
    '// Written by Clanker Controller; it rewrites this file at every start. Run with: node <this file> <command>',
    "'use strict';",
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    `const target = ${JSON.stringify(target)};`,
    `const scriptBase = ${JSON.stringify(scriptBase)};`,
    'function findFallback() {',
    '  const h = os.homedir();',
    '  const hits = [];',
    '  for (const root of [path.join(h, ".vscode", "extensions"), path.join(h, ".vscode-insiders", "extensions"), path.join(h, ".antigravity", "extensions"), path.join(h, ".cursor", "extensions")]) {',
    '    let entries; try { entries = fs.readdirSync(root); } catch { continue; }',
    '    for (const name of entries) {',
    '      if (!name.startsWith("clanker-controller.ai-chat-panel-")) continue;',
    '      const cand = path.join(root, name, "lib", scriptBase);',
    '      try { const st = fs.statSync(cand); if (st.isFile()) hits.push({ cand, mtime: st.mtimeMs, name }); } catch {}',
    '    }',
    '  }',
    '  hits.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name, undefined, { numeric: true }));',
    '  return hits[0]?.cand || "";',
    '}',
    'let cli;',
    'try { cli = require(target); } catch (error) {',
    "  if (error.code !== 'MODULE_NOT_FOUND') throw error;",
    '  const fallback = findFallback();',
    '  if (fallback) { cli = require(fallback); }',
    '  else { console.error(`Clanker Controller is not at ${target} any more. Open the IDE once so it rewrites this file.`); process.exit(3); }',
    '}',
    'cli.main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error?.message || String(error)); process.exitCode = 1; });',
    '',
  ].join('\n');
  const file = path.join(home, LAUNCHER);
  writeIfChanged(file, launcher);

  // Also publish an executable shell wrapper that finds Node even in non-login subshells without nvm on PATH.
  const recordedNode = nodeBin && fs.existsSync(nodeBin) ? fs.realpathSync(nodeBin) : '';
  const shEsc = (s) => `'${String(s || '').replace(/'/g, "'\\''")}'`;
  const posixWrapper = [
    '#!/usr/bin/env bash',
    '# Written by Clanker Controller; self-resolves Node even in non-login subshells.',
    'set -euo pipefail',
    'SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
    'NODE_BIN=""',
    'if command -v node >/dev/null 2>&1; then',
    '  NODE_BIN="$(command -v node)"',
    `elif [ -n ${shEsc(recordedNode)} ] && [ -x ${shEsc(recordedNode)} ]; then`,
    `  NODE_BIN=${shEsc(recordedNode)}`,
    'else',
    '  for candidate in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.fnm/node-versions/*/installation/bin/node "$HOME"/.volta/bin/node /usr/local/bin/node /usr/bin/node; do',
    '    if [ -x "$candidate" ]; then NODE_BIN="$candidate"; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ]; then',
    '  echo "clanker-preview: could not locate a node binary. Install Node.js or add it to PATH." >&2',
    '  exit 127',
    'fi',
    'exec "$NODE_BIN" "$SCRIPT_DIR/clanker-preview.js" "$@"',
    '',
  ].join('\n');
  writeIfChanged(path.join(home, 'clanker-preview'), posixWrapper, 0o755);

  if (process.platform === 'win32') {
    const winWrapper = [
      '@echo off',
      'setlocal',
      `set "NODE_BIN=${recordedNode}"`,
      'where node >nul 2>nul && set "NODE_BIN=node"',
      'if not defined NODE_BIN (',
      '  echo clanker-preview: could not locate node.exe >&2',
      '  exit /b 127',
      ')',
      '"%NODE_BIN%" "%~dp0clanker-preview.js" %*',
      '',
    ].join('\r\n');
    writeIfChanged(path.join(home, 'clanker-preview.cmd'), winWrapper);
  }
  return file;
}

/** Reads the user's CAD orientation settings from clanker-settings.json if present. */
function readCadOrientationSettings() {
  const candidates = [
    process.env.CLANKER_SETTINGS_FILE,
    path.join(os.homedir(), '.config', 'Code', 'User', 'globalStorage', 'clanker-controller-data', 'session', 'clanker-settings.json'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'Code', 'User', 'globalStorage', 'clanker-controller-data', 'session', 'clanker-settings.json'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'clanker-controller-data', 'session', 'clanker-settings.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const rawAxis = String(parsed?.['aiChatPanel.cadUpAxis'] || '').toLowerCase();
      const upAxis = rawAxis === 'x' || rawAxis === 'y' || rawAxis === 'z' ? rawAxis : 'z';
      const autoOrient = parsed?.['aiChatPanel.cadAutoOrient'] !== false;
      const programOrientations = parsed?.['aiChatPanel.cadProgramOrientations'] && typeof parsed['aiChatPanel.cadProgramOrientations'] === 'object'
        ? parsed['aiChatPanel.cadProgramOrientations']
        : {};
      return { upAxis, autoOrient, programOrientations };
    } catch { /* ignore missing/unreadable settings */ }
  }
  return { upAxis: 'z', autoOrient: true, programOrientations: {} };
}
function readDefaultUpAxis() {
  return readCadOrientationSettings().upAxis;
}

function loadPlaywright() {
  const nmDirs = nodeModulesDirs(__dirname);
  const roots = [
    ...nmDirs.map(d => path.join(d, 'playwright')),
    'playwright',
    ...nmDirs.map(d => path.join(d, 'playwright-core')),
    'playwright-core',
  ];
  for (const mod of roots) {
    try { return require(mod); } catch { /* try next */ }
  }
  throw new Error('Playwright is not installed next to Clanker Controller. Run `npm install` in the Clanker Controller repo.');
}

async function launchBrowser() {
  const pw = loadPlaywright();
  const baseArgs = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  try {
    return await pw.chromium.launch({ headless: true, args: baseArgs });
  } catch (err) {
    // Fallback to system Chrome / Edge if Playwright's bundled Chromium isn't installed.
    for (const channel of process.platform === 'win32' ? ['msedge', 'chrome'] : ['chrome', 'chromium', 'msedge']) {
      try { return await pw.chromium.launch({ headless: true, channel, args: baseArgs }); } catch { /* try next */ }
    }
    throw new Error(`Could not launch headless Chromium for clanker-preview: ${err.message}`);
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function renderLockPath() {
  try {
    const dir = homeDir();
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'render.lock');
  } catch {
    return path.join(os.tmpdir(), 'clanker-preview-render.lock');
  }
}

/** Serializes concurrent headless Chromium renders so parallel invocations queue cleanly instead of crashing. */
async function acquireRenderLock({ timeoutMs = DEFAULT_RENDER_TIMEOUT_MS } = {}) {
  const lockFile = renderLockPath();
  const started = Date.now();
  let notifiedWait = false;
  while (true) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        try {
          const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
          if (cur?.pid === process.pid) fs.unlinkSync(lockFile);
        } catch { /* already removed */ }
      };
      const onSig = () => { release(); process.exit(130); };
      process.once('SIGINT', onSig);
      process.once('SIGTERM', onSig);
      return () => {
        process.removeListener('SIGINT', onSig);
        process.removeListener('SIGTERM', onSig);
        release();
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') return () => {};
      // Recover automatically from stale or crashed lock holders.
      try {
        const raw = fs.readFileSync(lockFile, 'utf8');
        const info = raw ? JSON.parse(raw) : null;
        const stat = fs.statSync(lockFile);
        const age = Date.now() - (info?.startedAt || stat.mtimeMs);
        const holderDead = info?.pid ? !isPidAlive(Number(info.pid)) : age > 5000;
        if (holderDead || age > LOCK_STALE_MS) {
          try { fs.unlinkSync(lockFile); } catch { /* raced */ }
          continue;
        }
      } catch {
        // Lock disappeared between EEXIST and read/stat; retry immediately.
        continue;
      }
      const waited = Date.now() - started;
      if (waited >= timeoutMs) {
        throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for another clanker-preview render to finish (${lockFile}).`);
      }
      if (!notifiedWait && waited > 2500) {
        notifiedWait = true;
        console.error('clanker-preview: waiting for another render to finish...');
      }
      await new Promise((r) => setTimeout(r, 120 + Math.floor(Math.random() * 80)));
    }
  }
}

function parseSize(spec, fallbackW, fallbackH) {
  if (!spec) return { w: fallbackW, h: fallbackH, requestedW: fallbackW, requestedH: fallbackH, clamped: false, warning: null };
  const m = /^(\d+)\s*[x×,]\s*(\d+)$/i.exec(String(spec).trim());
  if (!m) throw new Error(`Invalid --size "${spec}". Use WxH, e.g. 1280x800.`);
  const requestedW = Number(m[1]);
  const requestedH = Number(m[2]);
  if (!(requestedW > 0 && requestedH > 0)) throw new Error(`Invalid --size "${spec}". Dimensions must be positive.`);
  let w = requestedW;
  let h = requestedH;
  if (w > MAX_RENDER_DIM || h > MAX_RENDER_DIM) {
    const k = Math.min(MAX_RENDER_DIM / w, MAX_RENDER_DIM / h);
    w = Math.max(MIN_RENDER_W, Math.round(w * k));
    h = Math.max(MIN_RENDER_H, Math.round(h * k));
  }
  if (w < MIN_RENDER_W) w = MIN_RENDER_W;
  if (h < MIN_RENDER_H) h = MIN_RENDER_H;
  const clamped = w !== requestedW || h !== requestedH;
  const warning = clamped
    ? `--size ${requestedW}x${requestedH} was clamped to ${w}x${h} (supported range ${MIN_RENDER_W}x${MIN_RENDER_H}..${MAX_RENDER_DIM}x${MAX_RENDER_DIM}, aspect preserved when shrinking).`
    : null;
  return { w, h, requestedW, requestedH, clamped, warning };
}

function parseSection(spec) {
  if (!spec) return null;
  const parts = String(spec).trim().toLowerCase().split(':');
  const axis = parts[0];
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new Error(`Invalid --section "${spec}". Use x|y|z[:0..1|Nmm][:flip], e.g. y:0.5 or z:12mm:flip.`);
  let frac = 0.5;
  let absolute = null;
  let sign = 1;
  for (const token of parts.slice(1)) {
    if (!token) continue;
    if (token === 'flip' || token === '-' || token === 'neg') { sign = -1; continue; }
    if (token === '+' || token === 'pos') { sign = 1; continue; }
    if (token.endsWith('mm')) {
      const v = Number(token.slice(0, -2));
      if (!Number.isFinite(v)) throw new Error(`Invalid --section offset "${token}".`);
      absolute = v;
      continue;
    }
    const v = Number(token);
    if (!Number.isFinite(v)) throw new Error(`Invalid --section value "${token}".`);
    frac = Math.max(0.01, Math.min(0.99, v));
  }
  return { axis, frac, absolute, sign };
}

/** Parses --section-plane nx,ny,nz:offset[:flip] (explicit model-space normal and offset in mm). */
function parseSectionPlane(spec) {
  if (!spec) return null;
  const parts = String(spec).trim().split(':');
  const comps = String(parts[0] || '').split(',').map((s) => Number(s.trim()));
  if (comps.length !== 3 || comps.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid --section-plane "${spec}". Use nx,ny,nz:offset[:flip], e.g. 1,0,0:25 or 0,1,1:10mm:flip.`);
  }
  const len = Math.hypot(comps[0], comps[1], comps[2]);
  if (!(len > 1e-8)) throw new Error(`Invalid --section-plane "${spec}": normal vector cannot be zero.`);
  let n = [comps[0] / len, comps[1] / len, comps[2] / len];
  let offset = 0;
  let hasOffset = false;
  let flip = false;
  for (const raw of parts.slice(1)) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === 'flip' || token === '-' || token === 'neg') { flip = true; continue; }
    if (token === '+' || token === 'pos') { flip = false; continue; }
    const cleaned = token.endsWith('mm') ? token.slice(0, -2) : token;
    const v = Number(cleaned);
    if (!Number.isFinite(v)) throw new Error(`Invalid --section-plane offset "${raw}".`);
    offset = v;
    hasOffset = true;
  }
  if (!hasOffset) throw new Error(`Invalid --section-plane "${spec}": missing offset in mm, e.g. 1,0,0:25.`);
  if (flip) {
    n = n.map((v) => (v === 0 ? 0 : -v));
    offset = offset === 0 ? 0 : -offset;
  }
  return { n, d: offset };
}

function parseExpectedSize(spec) {
  const nums = String(spec || '').trim().split(/[x×,]/i).map((s) => Number(s.trim()));
  if ((nums.length !== 2 && nums.length !== 3) || nums.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`Invalid --expect-size "${spec}". Use WxDxH (3D) or WxH (2D), e.g. 120x56x54.`);
  }
  return nums;
}

function parseArgs(argv) {
  const args = [...argv];
  let cmd = null;
  const positional = [];
  const opts = {
    out: null,
    view: 'iso',
    views: null,
    yaw: null,
    pitch: null,
    mode: 'studio',
    theme: 'light',
    up: null,
    section: null,
    sectionPlane: null,
    explode: null,
    only: null,
    hide: null,
    fit: 'selection',
    margin: null,
    zoom: null,
    cropToContent: false,
    lineWidth: null,
    noOverlay: false,
    scale: 1,
    size: null,
    timeout: null,
    json: false,
    requireWatertight: false,
    maxDegenerate: null,
    minParts: null,
    maxParts: null,
    expectSize: null,
    tolerance: 0.5,
    screenshot: null,
    sheet: null,
  };
  const take = (i, flag) => {
    if (i + 1 >= args.length) throw new Error(`Missing value for ${flag}`);
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help' || a === 'help') return { cmd: 'help', opts, file: null };
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--require-watertight' || a === '--watertight') { opts.requireWatertight = true; continue; }
    if (a === '--no-overlay' || a === '--clean') { opts.noOverlay = true; continue; }
    if (a === '--crop-to-content' || a === '--crop') { opts.cropToContent = true; continue; }
    if (a === '--out' || a === '-o') { opts.out = take(i++, a); continue; }
    if (a === '--view' || a === '-v') { opts.view = take(i++, a).toLowerCase(); continue; }
    if (a === '--views') { opts.views = take(i++, a).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean); continue; }
    if (a === '--yaw') { opts.yaw = Number(take(i++, a)); continue; }
    if (a === '--pitch') { opts.pitch = Number(take(i++, a)); continue; }
    if (a === '--mode' || a === '-m') { opts.mode = take(i++, a).toLowerCase(); continue; }
    if (a === '--theme' || a === '-t') { opts.theme = take(i++, a).toLowerCase(); continue; }
    if (a === '--up') { opts.up = take(i++, a).toLowerCase(); continue; }
    if (a === '--section') { opts.section = parseSection(take(i++, a)); opts.sectionPlane = null; continue; }
    if (a === '--section-plane') { opts.sectionPlane = parseSectionPlane(take(i++, a)); opts.section = null; continue; }
    if (a === '--explode') { opts.explode = Number(take(i++, a)); continue; }
    if (a === '--only') { opts.only = take(i++, a).split(',').map((s) => s.trim()).filter(Boolean); continue; }
    if (a === '--hide') { opts.hide = take(i++, a).split(',').map((s) => s.trim()).filter(Boolean); continue; }
    if (a === '--fit') {
      const f = take(i++, a).toLowerCase();
      if (f !== 'selection' && f !== 'all') throw new Error(`Invalid --fit "${f}". Use selection or all.`);
      opts.fit = f;
      continue;
    }
    if (a === '--margin') {
      const m = Number(take(i++, a));
      if (!Number.isFinite(m) || m < 0 || m >= 0.5) throw new Error(`Invalid --margin "${m}". Use a number in [0, 0.45], e.g. 0.06.`);
      opts.margin = m;
      continue;
    }
    if (a === '--zoom') {
      const z = Number(take(i++, a));
      if (!Number.isFinite(z) || z <= 0) throw new Error(`Invalid --zoom "${z}". Use a positive number, e.g. 1.5.`);
      opts.zoom = z;
      continue;
    }
    if (a === '--line-width') {
      const lw = Number(take(i++, a));
      if (!Number.isFinite(lw) || lw <= 0) throw new Error(`Invalid --line-width "${lw}". Use a positive number, e.g. 2 or 3.`);
      opts.lineWidth = lw;
      continue;
    }
    if (a === '--scale') {
      const sc = Number(take(i++, a));
      if (!Number.isFinite(sc) || sc < 1 || sc > 4) throw new Error(`Invalid --scale "${sc}". Use a factor between 1 and 4.`);
      opts.scale = sc;
      continue;
    }
    if (a === '--timeout') {
      const sec = Number(take(i++, a));
      if (!Number.isFinite(sec) || sec <= 0) throw new Error(`Invalid --timeout "${sec}". Use positive seconds.`);
      opts.timeout = sec;
      continue;
    }
    if (a === '--size') { opts.size = take(i++, a); continue; }
    if (a === '--expect-size') { opts.expectSize = parseExpectedSize(take(i++, a)); continue; }
    if (a === '--tolerance') { opts.tolerance = Number(take(i++, a)); continue; }
    if (a === '--max-degenerate') { opts.maxDegenerate = Number(take(i++, a)); continue; }
    if (a === '--min-parts') { opts.minParts = Number(take(i++, a)); continue; }
    if (a === '--max-parts') { opts.maxParts = Number(take(i++, a)); continue; }
    if (a === '--screenshot') { opts.screenshot = take(i++, a); continue; }
    if (a === '--sheet') { opts.sheet = take(i++, a); continue; }
    if (a.startsWith('-')) throw new Error(`Unknown option: ${a}. Run with --help to see options.`);
    positional.push(a);
  }
  const commands = new Set(['render', 'sheet', 'inspect', 'validate', 'formats']);
  if (positional.length && commands.has(positional[0])) {
    cmd = positional.shift();
  } else if (positional.length) {
    cmd = 'render';
  } else {
    cmd = 'help';
  }
  const file = positional[0] ? path.resolve(positional[0]) : null;
  return { cmd, file, opts };
}

function defaultOutPath(file, tag) {
  const base = slug(path.basename(file, path.extname(file)));
  const dir = path.resolve(process.cwd(), '_work', 'clanker', 'previews');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${base}-${tag}.png`);
}

function maybeConvertDwg(file) {
  if (extOf(file) !== 'dwg') return { servePath: file, formatOverride: '', cleanup: null };
  const tmpOut = path.join(os.tmpdir(), `clanker-preview-${process.pid}-${Date.now()}.dxf`);
  try {
    const res = spawnSync('dwg2dxf', ['-o', tmpOut, file], { stdio: 'ignore', timeout: 30000, windowsHide: true });
    if (res.status === 0 && fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 32) {
      return { servePath: tmpOut, formatOverride: 'dxf', cleanup: () => { try { fs.unlinkSync(tmpOut); } catch { /* ignore */ } } };
    }
  } catch { /* dwg2dxf unavailable; cad-parsers will fall back to embedded DWG preview */ }
  return { servePath: file, formatOverride: '', cleanup: null };
}

function mimeFor(file) {
  const ext = extOf(file);
  if (ext === 'js' || ext === 'mjs') return 'text/javascript; charset=utf-8';
  if (ext === 'css') return 'text/css; charset=utf-8';
  if (ext === 'wasm') return 'application/wasm';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'png') return 'image/png';
  return 'application/octet-stream';
}

const STANDALONE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8"/>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #f4f5f7; }
  body.vscode-dark { background: #14171c; }
  #host { position: fixed; inset: 0; }
  .cad-viewport { width: 100%; height: 100%; position: relative; }
  .cad-stage { width: 100%; height: 100%; position: relative; }
  .cad-canvas, .cad-overlay { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .cad-hud, .cad-parts-bar, .cad-status { display: none; }
</style>
</head>
<body class="vscode-light">
<div id="host"></div>
<script src="/media/cad-parsers.js"></script>
<script src="/media/cad-viewer.js"></script>
</body>
</html>`;

async function withBrowserWatchdog(timeoutMs, fn, sharedBrowser = null) {
  const ownsBrowser = !sharedBrowser;
  const browser = sharedBrowser || await launchBrowser();
  let timer = null;
  let onDisconnected = null;
  try {
    const abortPromise = new Promise((_, reject) => {
      onDisconnected = () => reject(new Error('Headless browser disconnected unexpectedly during render (possible OOM or crash). Try a smaller --size or fewer concurrent jobs.'));
      browser.once('disconnected', onDisconnected);
      timer = setTimeout(() => {
        reject(new Error(`Render timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      timer.unref?.();
    });
    const runWithPage = async () => {
      return await fn(browser, (page) => new Promise((_, reject) => {
        page.once('crash', () => reject(new Error('Headless browser page crashed during render (possible GPU/memory exhaustion). Try a smaller --size.')));
      }));
    };
    return await Promise.race([runWithPage(), abortPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onDisconnected) browser.off?.('disconnected', onDisconnected);
    if (ownsBrowser) {
      try { await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ }
    }
  }
}

async function runSvgAction(cmd, file, opts) {
  const svgText = fs.readFileSync(file, 'utf8');
  const sizeSpec = parseSize(opts.size, 1280, 800);
  const { w, h } = sizeSpec;
  const warnings = sizeSpec.warning ? [sizeSpec.warning] : [];
  if (sizeSpec.warning) console.error(`Warning: ${sizeSpec.warning}`);
  const timeoutMs = Number.isFinite(opts.timeout) ? opts.timeout * 1000 : Number(process.env.CLANKER_PREVIEW_TIMEOUT_MS) || DEFAULT_RENDER_TIMEOUT_MS;
  const release = opts.skipLock ? () => {} : await acquireRenderLock({ timeoutMs });
  try {
    return await withBrowserWatchdog(timeoutMs, async (browser, onCrash) => {
      const page = await browser.newPage({ viewport: { width: Math.min(w, 1280), height: Math.min(h, 800) }, deviceScaleFactor: 1 });
      try {
      const bg = opts.theme === 'dark' ? '#14171c' : '#f8f9fb';
      const wantPng = cmd === 'render' || cmd === 'sheet' || Boolean(opts.screenshot || opts.sheet);
      await page.setContent(`<!doctype html><html><body style="margin:0;width:100vw;height:100vh;display:grid;place-items:center;background:${bg};overflow:hidden"><div id="wrap" style="width:92vw;height:92vh;display:grid;place-items:center">${svgText}</div></body></html>`, { waitUntil: 'load' });
      const evalPromise = page.evaluate(async ({ svgText, w, h, bg, wantPng, margin }) => {
        const svg = document.querySelector('#wrap svg');
        if (!svg) return { info: null, dataUrl: null };
        const vb = svg.viewBox?.baseVal;
        const bb = svg.getBoundingClientRect();
        const elements = svg.querySelectorAll('path,rect,circle,ellipse,line,polyline,polygon,text,image,use').length;
        const width = vb && vb.width > 0 ? vb.width : Number(svg.getAttribute('width')) || bb.width || 100;
        const height = vb && vb.height > 0 ? vb.height : Number(svg.getAttribute('height')) || bb.height || 100;
        let pngUrl = null;
        if (wantPng) {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, w, h);
          const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          try {
            const img = new Image();
            img.src = url;
            await img.decode();
            const m = Number.isFinite(margin) ? margin : 0.05;
            const pad = Math.round(Math.min(w, h) * m);
            const scale = Math.min((w - pad * 2) / Math.max(1, width), (h - pad * 2) / Math.max(1, height));
            const dw = width * scale;
            const dh = height * scale;
            ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
          } finally {
            URL.revokeObjectURL(url);
          }
          pngUrl = canvas.toDataURL('image/png');
        }
        return {
          info: {
            format: 'SVG',
            mode: '2d',
            unit: 'px',
            bounds: { min: [0, 0, 0], max: [width, height, 0], size: [width, height, 0] },
            stats: { entities: elements, parts: 1 },
            parts: [{ index: 0, name: 'SVG', entityCount: elements }],
          },
          dataUrl: pngUrl,
        };
      }, { svgText, w, h, bg, wantPng, margin: opts.margin });
      const { info, dataUrl } = await Promise.race([evalPromise, onCrash(page)]);
      if (!info) throw new Error('File does not contain a valid <svg> root element.');
      let outPath = null;
      if (wantPng && dataUrl) {
        outPath = path.resolve(opts.out || opts.screenshot || opts.sheet || defaultOutPath(file, 'svg'));
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
      }
      return {
        report: info,
        outPath,
        views: outPath ? ['2d'] : [],
        outputSize: outPath ? { width: w, height: h, requestedWidth: sizeSpec.requestedW, requestedHeight: sizeSpec.requestedH, clamped: sizeSpec.clamped, cropped: false, scale: 1 } : null,
        warnings,
      };
      } finally {
        await page.close().catch(() => {});
      }
    }, opts.browser || null);
  } finally {
    release();
  }
}

async function runCadSession(cmd, file, opts) {
  const { servePath, formatOverride, cleanup } = maybeConvertDwg(file);
  const cadSettings = readCadOrientationSettings();
  const explicitUpAxis = opts.up || null;
  const upAxis = explicitUpAxis || cadSettings.upAxis;
  const mode = RENDER_MODES.has(opts.mode) ? opts.mode : 'studio';
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const fileName = path.basename(file);
  const fileBytes = fs.readFileSync(servePath);
  const sizeSpec = parseSize(opts.size, cmd === 'sheet' ? 1400 : 1280, cmd === 'sheet' ? 920 : 800);
  const { w, h } = sizeSpec;
  const warnings = sizeSpec.warning ? [sizeSpec.warning] : [];
  if (sizeSpec.warning) console.error(`Warning: ${sizeSpec.warning}`);
  const timeoutMs = Number.isFinite(opts.timeout) ? opts.timeout * 1000 : Number(process.env.CLANKER_PREVIEW_TIMEOUT_MS) || DEFAULT_RENDER_TIMEOUT_MS;
  const release = opts.skipLock ? () => {} : await acquireRenderLock({ timeoutMs });
  try {
    return await withBrowserWatchdog(timeoutMs, async (browser, onCrash) => {
      const page = await browser.newPage({ viewport: { width: Math.min(w, 1280), height: Math.min(h, 800) }, deviceScaleFactor: 1 });
      try {
      const crashPromise = onCrash(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const origin = 'http://127.0.0.1';
      await page.route(`${origin}/**`, (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: STANDALONE_HTML });
        if (pathname === '/file') return route.fulfill({ contentType: 'application/octet-stream', body: fileBytes });
        if (pathname.startsWith('/media/')) {
          const rel = pathname.slice('/media/'.length);
          const resolved = path.resolve(MEDIA_DIR, rel);
          if (resolved.startsWith(MEDIA_DIR + path.sep) && fs.existsSync(resolved)) {
            return route.fulfill({ contentType: mimeFor(resolved), body: fs.readFileSync(resolved) });
          }
          if (!rel.includes('/') && rel.endsWith('.js')) {
            const { resolveMediaScriptPath } = require('./webview-assets.ts');
            const compiled = resolveMediaScriptPath(rel);
            if (compiled && fs.existsSync(compiled.file)) {
              return route.fulfill({ contentType: mimeFor(compiled.file), body: fs.readFileSync(compiled.file) });
            }
          }
          return route.fulfill({ status: 404 });
        }
        return route.fulfill({ status: 404 });
      });
      await Promise.race([page.goto(`${origin}/`, { waitUntil: 'load' }), crashPromise]);
      await Promise.race([page.evaluate(({ theme, upAxis, autoOrient, programOrientations }) => {
        document.body.classList.toggle('vscode-light', theme === 'light');
        document.body.classList.toggle('vscode-dark', theme === 'dark');
        window.CAD_UP_AXIS = upAxis;
        window.CAD_AUTO_ORIENT = autoOrient;
        window.CAD_PROGRAM_ORIENTATIONS = programOrientations;
      }, { theme, upAxis, autoOrient: cadSettings.autoOrient, programOrientations: cadSettings.programOrientations }), crashPromise]);

      // Load the CAD scene through Clanker's exact cad-viewer.js + cad-parsers.js + OCCT WASM worker.
      const report = await Promise.race([page.evaluate(async ({ fileName, formatOverride, size, explicitUpAxis, mode, only, hide, section, sectionPlane, explode }) => {
        const host = document.getElementById('host');
        const vp = window.cadViewer.createViewport({ uri: '/file', name: fileName, format: formatOverride, size });
        host.appendChild(vp.element);
        const scene = await vp.ready;
        if (!scene) {
          const errText = vp.element.querySelector('.cad-status')?.textContent || 'Could not load CAD file';
          throw new Error(errText);
        }
        window.__vp = vp;
        window.__scene = scene;
        if (explicitUpAxis) vp.setUpAxis(explicitUpAxis);
        const resolvedUpAxis = vp.state.upAxis;
        if (scene.mode === '3d') {
          vp.setRenderMode(mode);
        }
        // Part / layer filtering (--only / --hide by name substring or 0-based index).
        const matchesFilter = (part, idx, list) => list.some((token) => {
          if (/^\d+$/.test(token)) return Number(token) === idx;
          return String(part.name || '').toLowerCase().includes(token.toLowerCase());
        });
        if (Array.isArray(only) && only.length) {
          vp.state.hiddenParts.clear();
          scene.parts.forEach((p, idx) => { if (!matchesFilter(p, idx, only)) vp.state.hiddenParts.add(idx); });
        }
        if (Array.isArray(hide) && hide.length) {
          scene.parts.forEach((p, idx) => { if (matchesFilter(p, idx, hide)) vp.state.hiddenParts.add(idx); });
        }
        let activeSection = null;
        if (scene.mode === '3d' && sectionPlane) {
          vp.setSection(true, { plane: sectionPlane });
          activeSection = { normal: sectionPlane.n, offset: sectionPlane.d };
        } else if (scene.mode === '3d' && section) {
          const axIdx = { x: 0, y: 1, z: 2 }[section.axis];
          const refBounds = vp.getVisibleBounds() || scene.bounds;
          const min = refBounds.min[axIdx];
          const max = refBounds.max[axIdx];
          const offset = section.absolute != null ? section.absolute : (min + (max - min) * section.frac);
          vp.setSection(true, { axis: section.axis, offset, sign: section.sign });
          const n = [0, 0, 0];
          n[axIdx] = section.sign < 0 ? -1 : 1;
          activeSection = { axis: section.axis, normal: n, offset, sign: section.sign };
        }
        if (scene.mode === '3d' && Number.isFinite(explode) && explode > 0) {
          vp.setExplode(true, { amount: explode, instant: true, recomputeAxis: true });
        }

        // Compute thorough 3D mesh health (watertight, manifold, volume, area, degenerate triangles, NaN vertices).
        const round = (n, d = 3) => (Number.isFinite(n) ? Number(n.toFixed(d)) : null);
        let meshHealth = null;
        if (scene.mode === '3d') {
          const pos = scene.positions;
          const triCount = Math.floor(pos.length / 9);
          const span = Math.max(1e-3, ...scene.bounds.size);
          const quant = 1e4 / span;
          const vKey = (x, y, z) => `${Math.round(x * quant)},${Math.round(y * quant)},${Math.round(z * quant)}`;
          const edgeCounts = new Map();
          let degenerate = 0;
          let invalidVertices = 0;
          let areaSum = 0;
          let signedVol6 = 0;
          for (let t = 0; t < triCount; t++) {
            const o = t * 9;
            const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
            const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
            const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
            if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) { invalidVertices++; continue; }
            const ux = bx - ax, uy = by - ay, uz = bz - az;
            const vx = cx - ax, vy = cy - ay, vz = cz - az;
            const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const dblArea = Math.hypot(nx, ny, nz);
            if (dblArea < 1e-10) { degenerate++; continue; }
            areaSum += 0.5 * dblArea;
            signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
            const ka = vKey(ax, ay, az), kb = vKey(bx, by, bz), kc = vKey(cx, cy, cz);
            if (ka === kb || kb === kc || kc === ka) { degenerate++; continue; }
            for (const [u, v] of [[ka, kb], [kb, kc], [kc, ka]]) {
              const ek = u < v ? `${u}|${v}` : `${v}|${u}`;
              edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);
            }
          }
          let openBoundaryEdges = 0;
          let nonManifoldEdges = 0;
          for (const count of edgeCounts.values()) {
            if (count === 1) openBoundaryEdges++;
            else if (count > 2) nonManifoldEdges++;
          }
          const watertight = triCount > 0 && invalidVertices === 0 && openBoundaryEdges === 0 && nonManifoldEdges === 0;
          meshHealth = {
            triangles: triCount,
            uniqueEdges: edgeCounts.size,
            openBoundaryEdges,
            nonManifoldEdges,
            degenerateTriangles: degenerate,
            invalidVertices,
            watertight,
            surfaceArea: round(areaSum, 2),
            volume: watertight ? round(Math.abs(signedVol6) / 6, 2) : null,
          };
        }

        const visBounds = scene.mode === '3d' ? vp.getVisibleBounds() : null;
        const parts = (scene.parts || []).map((p, index) => ({
          index,
          name: p.name || `Part ${index + 1}`,
          visible: !vp.state.hiddenParts.has(index),
          triangles: p.triCount || 0,
          edges: p.edgeCount || 0,
          fills: p.fillCount || 0,
          texts: p.textCount || 0,
          points: p.pointCount || 0,
          bounds: p.bounds ? {
            min: p.bounds.min.map((n) => round(n, 3)),
            max: p.bounds.max.map((n) => round(n, 3)),
            size: p.bounds.size.map((n) => round(n, 3)),
          } : null,
        }));

        return {
          file: fileName,
          format: scene.format,
          mode: scene.mode,
          unit: scene.unit || 'mm',
          upAxis: resolvedUpAxis,
          ...(scene.sourceProgram ? { sourceProgram: { id: scene.sourceProgram.id, label: scene.sourceProgram.label } } : {}),
          ...(vp.state.orientation ? { orientation: { source: vp.state.orientation.source, reason: vp.state.orientation.reason || '' } } : {}),
          note: scene.note || null,
          bounds: {
            min: scene.bounds.min.map((n) => round(n, 3)),
            max: scene.bounds.max.map((n) => round(n, 3)),
            size: scene.bounds.size.map((n) => round(n, 3)),
            center: scene.bounds.center.map((n) => round(n, 3)),
          },
          ...(visBounds ? {
            visibleBounds: {
              min: visBounds.min.map((n) => round(n, 3)),
              max: visBounds.max.map((n) => round(n, 3)),
              size: visBounds.size.map((n) => round(n, 3)),
              center: visBounds.center.map((n) => round(n, 3)),
            },
          } : {}),
          ...(activeSection ? { section: activeSection } : {}),
          stats: scene.stats || {},
          meshHealth,
          parts,
        };
      }, {
        fileName,
        formatOverride,
        size: fileBytes.length,
        explicitUpAxis,
        mode,
        only: opts.only,
        hide: opts.hide,
        section: opts.section,
        sectionPlane: opts.sectionPlane,
        explode: opts.explode,
      }), crashPromise]);

      const captureOpts = {
        fit: opts.fit || 'selection',
        margin: opts.margin != null ? opts.margin : 0.08,
        zoom: opts.zoom,
        noOverlay: Boolean(opts.noOverlay),
        lineWidth: opts.lineWidth,
        scale: opts.scale || 1,
        cropToContent: Boolean(opts.cropToContent),
      };

      const captureSingle = async (viewSpec, capW, capH, extraOpts = {}) => {
        return Promise.race([page.evaluate(async ({ viewSpec, capW, capH, capOpts }) => {
          const vp = window.__vp;
          const scene = window.__scene;
          let resolvedAngle = null;
          if (scene.mode === '3d') {
            if (viewSpec === 'auto') {
              const auto = vp.getAutoView();
              if (auto) {
                vp.animateView(auto);
                resolvedAngle = {
                  yawDeg: Math.round((auto.yaw * 180) / Math.PI),
                  pitchDeg: Math.round((auto.pitch * 180) / Math.PI),
                };
              } else {
                vp.animateView('iso');
              }
            } else if (typeof viewSpec === 'string') {
              vp.animateView(viewSpec);
            } else if (viewSpec && typeof viewSpec === 'object') {
              vp.animateView(viewSpec);
            }
          }
          const shot = await vp.captureView(capW, capH, capOpts);
          if (!shot?.dataUrl) throw new Error('Could not capture viewport image.');
          return {
            dataUrl: shot.dataUrl,
            width: shot.width,
            height: shot.height,
            cropped: Boolean(shot.cropped),
            contentBounds: shot.contentBounds || null,
            resolvedAngle,
          };
        }, { viewSpec, capW, capH, capOpts: { ...captureOpts, ...extraOpts } }), crashPromise]);
      };

      const writeDataUrl = (dataUrl, outFile) => {
        const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, Buffer.from(b64, 'base64'));
      };

      const renderSheet = async (outFile) => {
        const viewList = report.mode === '2d'
          ? ['2d']
          : (opts.views && opts.views.length ? opts.views : ['iso', 'front', 'top', 'right']);
        for (const v of viewList) {
          if (v !== '2d' && !PRESET_VIEWS.has(v)) throw new Error(`Unknown view "${v}". Valid views: ${[...PRESET_VIEWS].join(', ')}.`);
        }
        const cols = viewList.length <= 1 ? 1 : viewList.length <= 4 ? 2 : 3;
        const rows = Math.ceil(viewList.length / cols);
        const headerH = 46;
        const gap = 10;
        const pad = 12;
        const tileW = Math.max(320, Math.floor((w - pad * 2 - gap * (cols - 1)) / cols));
        const tileH = Math.max(220, Math.floor((h - headerH - pad * 2 - gap * (rows - 1)) / rows));
        const tiles = [];
        for (const v of viewList) {
          const shot = await captureSingle(v, tileW, tileH, { cropToContent: false });
          tiles.push({ label: v.toUpperCase(), dataUrl: shot.dataUrl });
        }
        const sheetRes = await Promise.race([page.evaluate(async ({ tiles, cols, rows, tileW, tileH, headerH, gap, pad, theme, report, mode }) => {
          const totalW = pad * 2 + cols * tileW + (cols - 1) * gap;
          const totalH = headerH + pad * 2 + rows * tileH + (rows - 1) * gap;
          const canvas = document.createElement('canvas');
          canvas.width = totalW;
          canvas.height = totalH;
          const ctx = canvas.getContext('2d');
          const dark = theme === 'dark';
          ctx.fillStyle = dark ? '#111419' : '#eef0f4';
          ctx.fillRect(0, 0, totalW, totalH);

          // Header bar
          ctx.fillStyle = dark ? '#f3f4f6' : '#151820';
          ctx.font = '600 16px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
          ctx.fillText(report.file, pad, 29);
          const dim = report.mode === '2d'
            ? `${report.bounds.size[0]} × ${report.bounds.size[1]} ${report.unit}`
            : `${report.bounds.size[0]} × ${report.bounds.size[1]} × ${report.bounds.size[2]} ${report.unit}`;
          const health = report.meshHealth ? (report.meshHealth.watertight ? 'Watertight' : `${report.meshHealth.openBoundaryEdges} open / ${report.meshHealth.nonManifoldEdges} non-manifold`) : '';
          const meta = [report.format, report.mode === '3d' ? mode : '2D', dim, `${report.parts.length} ${report.mode === '2d' ? 'layers' : 'parts'}`, health].filter(Boolean).join('  ·  ');
          ctx.fillStyle = dark ? '#9ca3af' : '#566070';
          ctx.font = '500 12.5px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
          const mw = ctx.measureText(meta).width;
          ctx.fillText(meta, Math.max(pad + 220, totalW - pad - mw), 29);

          for (let i = 0; i < tiles.length; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = pad + col * (tileW + gap);
            const y = headerH + pad + row * (tileH + gap);
            const img = new Image();
            img.src = tiles[i].dataUrl;
            await img.decode();
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(x, y, tileW, tileH, 10);
            ctx.clip();
            ctx.drawImage(img, x, y, tileW, tileH);
            ctx.restore();
            ctx.strokeStyle = dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(x + 0.5, y + 0.5, tileW - 1, tileH - 1, 10);
            ctx.stroke();

            // View badge in top-left corner of each tile
            ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
            const tw = ctx.measureText(tiles[i].label).width;
            ctx.fillStyle = dark ? 'rgba(17,20,25,0.78)' : 'rgba(255,255,255,0.84)';
            ctx.beginPath();
            ctx.roundRect(x + 10, y + 10, tw + 16, 22, 6);
            ctx.fill();
            ctx.fillStyle = dark ? '#e5e7eb' : '#1f2937';
            ctx.fillText(tiles[i].label, x + 18, y + 25);
          }
          return { dataUrl: canvas.toDataURL('image/png'), width: totalW, height: totalH };
        }, { tiles, cols, rows, tileW, tileH, headerH, gap, pad, theme, report, mode }), crashPromise]);
        writeDataUrl(sheetRes.dataUrl, outFile);
        return { views: viewList, width: sheetRes.width, height: sheetRes.height };
      };

      let outPath = null;
      let renderedViews = [];
      let outputSize = null;
      let resolvedAngle = null;
      if (cmd === 'render' || opts.screenshot) {
        const hasCustomAngle = Number.isFinite(opts.yaw) || Number.isFinite(opts.pitch);
        const viewSpec = hasCustomAngle
          ? { yaw: ((opts.yaw || 0) * Math.PI) / 180, pitch: ((opts.pitch || 0) * Math.PI) / 180 }
          : opts.view;
        if (typeof viewSpec === 'string' && !PRESET_VIEWS.has(viewSpec)) {
          throw new Error(`Unknown --view "${viewSpec}". Valid views: ${[...PRESET_VIEWS].join(', ')}.`);
        }
        const tag = report.mode === '2d' ? '2d' : (typeof viewSpec === 'string' ? viewSpec : `y${Math.round(opts.yaw || 0)}-p${Math.round(opts.pitch || 0)}`);
        outPath = path.resolve(opts.out || opts.screenshot || defaultOutPath(file, tag));
        const shot = await captureSingle(viewSpec, w, h);
        writeDataUrl(shot.dataUrl, outPath);
        renderedViews = [tag];
        resolvedAngle = shot.resolvedAngle || null;
        outputSize = {
          width: shot.width,
          height: shot.height,
          requestedWidth: sizeSpec.requestedW,
          requestedHeight: sizeSpec.requestedH,
          clamped: sizeSpec.clamped,
          cropped: shot.cropped,
          scale: opts.scale || 1,
        };
      }
      if (cmd === 'sheet' || opts.sheet) {
        outPath = path.resolve(opts.out || opts.sheet || defaultOutPath(file, 'sheet'));
        const sh = await renderSheet(outPath);
        renderedViews = sh.views;
        outputSize = {
          width: sh.width,
          height: sh.height,
          requestedWidth: sizeSpec.requestedW,
          requestedHeight: sizeSpec.requestedH,
          clamped: sizeSpec.clamped,
          cropped: false,
          scale: opts.scale || 1,
        };
      }
      return { report, outPath, views: renderedViews, outputSize, resolvedAngle, warnings };
      } finally {
        await page.close().catch(() => {});
      }
    }, opts.browser || null);
  } finally {
    release();
    if (cleanup) cleanup();
  }
}

function runValidation(report, opts) {
  const failures = [];
  const warnings = [];
  const entityCount = (report.stats?.triangles || 0) + (report.stats?.edges || 0) + (report.stats?.fills || 0) + (report.stats?.entities || 0) + (report.stats?.points || 0);
  if (entityCount === 0) failures.push('File parsed with zero renderable geometry.');
  if (report.meshHealth) {
    if (report.meshHealth.invalidVertices > 0) failures.push(`Mesh contains ${report.meshHealth.invalidVertices} triangle(s) with NaN/Infinite coordinates.`);
    if (opts.requireWatertight && !report.meshHealth.watertight) {
      failures.push(`Mesh is not watertight (${report.meshHealth.openBoundaryEdges} open boundary edge(s), ${report.meshHealth.nonManifoldEdges} non-manifold edge(s)).`);
    } else if (!report.meshHealth.watertight) {
      warnings.push(`Mesh is open/non-manifold (${report.meshHealth.openBoundaryEdges} open, ${report.meshHealth.nonManifoldEdges} non-manifold).`);
    }
    if (Number.isFinite(opts.maxDegenerate) && report.meshHealth.degenerateTriangles > opts.maxDegenerate) {
      failures.push(`Degenerate triangles (${report.meshHealth.degenerateTriangles}) exceed --max-degenerate ${opts.maxDegenerate}.`);
    }
  }
  const partCount = report.parts?.length || 0;
  if (Number.isFinite(opts.minParts) && partCount < opts.minParts) failures.push(`Expected at least ${opts.minParts} part(s)/layer(s), found ${partCount}.`);
  if (Number.isFinite(opts.maxParts) && partCount > opts.maxParts) failures.push(`Expected at most ${opts.maxParts} part(s)/layer(s), found ${partCount}.`);
  if (opts.expectSize) {
    const tol = Number.isFinite(opts.tolerance) ? opts.tolerance : 0.5;
    const labels = ['X', 'Y', 'Z'];
    for (let i = 0; i < opts.expectSize.length; i++) {
      const actual = report.bounds.size[i];
      const expected = opts.expectSize[i];
      const diff = Math.abs(actual - expected);
      if (diff > tol) {
        failures.push(`Dimension ${labels[i]} is ${actual} ${report.unit}, expected ${expected} ± ${tol} ${report.unit} (delta ${diff.toFixed(3)}).`);
      }
    }
  }
  return { ok: failures.length === 0, failures, warnings };
}

function printHelp() {
  console.log([
    'clanker-preview — Render & validate 2D/3D CAD, PCB, and SVG files using Clanker Controller\'s built-in engine.',
    '',
    'Usage:',
    '  ~/.clanker/clanker-preview render <file> [options]     Render a single crisp PNG screenshot (self-resolves node)',
    '  ~/.clanker/clanker-preview sheet  <file> [options]     Render a labeled 2x2 multi-angle contact sheet',
    '  ~/.clanker/clanker-preview inspect <file> [--json]     Inspect bounds, parts/layers, volume, and mesh health',
    '  ~/.clanker/clanker-preview validate <file> [checks]    Validate geometry & dimensions (exits 0/1)',
    '  ~/.clanker/clanker-preview formats                     List supported 2D & 3D extensions',
    '',
    'Shorthand: `~/.clanker/clanker-preview <file>` (or `node ~/.clanker/clanker-preview.js <file>`) runs `render`.',
    '',
    'Render / Sheet options:',
    '  --out <path.png>                  Output PNG path (default: _work/clanker/previews/<name>-<view>.png)',
    '  --view auto|iso|front|back|top|bottom|right|left   Camera preset (3D; `auto` picks a readable iso angle)',
    '  --views iso,front,top,right       Comma-separated views for `sheet`',
    '  --yaw <deg> --pitch <deg>         Custom 3D camera angles in degrees',
    '  --mode studio|clay|xray|wireframe|hairline|cartoon  3D shading mode (default: studio; cartoon = flat hairline + bold outer contour)',
    '  --line-width <num>                Hairline stroke weight; scales automatically with output resolution',
    '  --theme light|dark                Background theme (default: light)',
    '  --up x|y|z                        Model up-axis (default: cadUpAxis setting or z)',
    '  --fit selection|all               Camera framing target (default: selection — frames visible/sectioned parts)',
    '  --margin <0..0.45>                Frame margin fraction around model (default: 0.08)',
    '  --zoom <factor>                   Camera zoom multiplier on top of framing (default: 1)',
    '  --crop-to-content                 Auto-crop empty background around the rendered geometry',
    '  --no-overlay / --clean            Omit orientation cube and dimension label from the PNG',
    '  --section x|y|z[:0..1|Nmm][:flip] Model-space axis cut (e.g. y:0.5 or z:12mm:flip); re-frames remaining mesh',
    '  --section-plane nx,ny,nz:mm[:flip] Arbitrary model-space plane; keeps dot(n_hat, p) <= offset (mm)',
    '  --explode <0..1.5>                Explode visible multi-part 3D assembly (computed from visible subset)',
    '  --only <a,b> / --hide <a,b>       Filter parts or 2D layers by name substring or 0-based index',
    '  --size <WxH>                      Output pixels (up to 8192x8192 via tiled render; warns if clamped)',
    '  --scale <1..4>                    Supersampling factor for extra anti-aliasing (default: 1)',
    '  --timeout <sec>                   Hard render/queue timeout in seconds (default: 120)',
    '  --json                            Print machine-readable JSON summary (includes real outputSize & warnings)',
    '',
    'Axis, --up & --section conventions:',
    '  • Display frame (right, depth, up) is a right-handed cyclic permutation of model (X, Y, Z):',
    '      --up z (default CAD): right = +X, depth = +Y, up = +Z',
    '      --up y (glTF/OBJ):    right = +Z, depth = +X, up = +Y',
    '      --up x:               right = +Y, depth = +Z, up = +X',
    '  • --section and --section-plane always operate in MODEL coordinates (X, Y, Z), independent of --up.',
    '  • --section axis:t keeps coordinates <= offset (removing the +axis side). Add :flip to keep >= offset.',
    '  • Fractional offsets (0..1) span the visible subset min..max along that model axis; Nmm is an absolute coordinate.',
    '  • --section-plane nx,ny,nz:offset normalizes (nx,ny,nz) and keeps dot(n_hat, p) <= offset (cuts away dot > offset).',
    '  • Concurrent renders are serialized automatically through ~/.clanker/render.lock.',
    '',
    'Validation flags (for `validate`):',
    '  --require-watertight              Fail if mesh has open boundary or non-manifold edges',
    '  --expect-size <WxDxH | WxH>       Assert bounding-box dimensions',
    '  --tolerance <num>                 Allowed dimension delta (default: 0.5)',
    '  --min-parts <N> --max-parts <N>   Assert part/layer count',
    '  --max-degenerate <N>              Fail if degenerate triangles exceed N',
    '  --screenshot <path.png>           Also save a single render while validating',
    '  --sheet <path.png>                Also save a multi-view contact sheet while validating',
  ].join('\n'));
}

async function main(argv) {
  if (argv[0] === 'video') {
    const { runVideoCli } = require('./video-cli.ts');
    return runVideoCli(argv.slice(1));
  }
  const { cmd, file, opts } = parseArgs(argv);
  if (cmd === 'help') { printHelp(); return 0; }
  if (cmd === 'formats') {
    console.log(JSON.stringify({ '3d': [...CAD_3D_EXTS], '2d': [...CAD_2D_EXTS, 'svg'] }, null, 2));
    return 0;
  }
  if (!file) throw new Error(`Missing <file> argument for "${cmd}". Run with --help for examples.`);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const ext = extOf(file);
  if (!ALL_EXTS.has(ext)) {
    throw new Error(`Unsupported file extension ".${ext}". Supported: ${[...ALL_EXTS].join(', ')}`);
  }

  const result = ext === 'svg'
    ? await runSvgAction(cmd, file, opts)
    : await runCadSession(cmd, file, opts);
  const { report, outPath, views, outputSize = null, resolvedAngle = null, warnings = [] } = result;
  const validation = cmd === 'validate' ? runValidation(report, opts) : null;

  if (opts.json) {
    console.log(JSON.stringify({
      ok: validation ? validation.ok : true,
      command: cmd,
      file,
      output: outPath,
      ...(outputSize ? { outputSize } : {}),
      ...(resolvedAngle ? { resolvedAngle } : {}),
      ...(warnings.length ? { warnings } : {}),
      views,
      ...report,
      ...(validation ? { validation } : {}),
    }, null, 2));
  } else {
    const dim = report.mode === '2d'
      ? `${report.bounds.size[0]} × ${report.bounds.size[1]} ${report.unit}`
      : `${report.bounds.size[0]} × ${report.bounds.size[1]} × ${report.bounds.size[2]} ${report.unit}`;
    if (outPath) console.log(`image: ${outPath}${outputSize ? ` (${outputSize.width}×${outputSize.height}${outputSize.cropped ? ', cropped' : ''})` : ''}`);
    if (resolvedAngle) console.log(`view: auto (yaw ${resolvedAngle.yawDeg}°, pitch ${resolvedAngle.pitchDeg}°)`);
    console.log(`${report.format} (${report.mode.toUpperCase()}) · ${dim} · ${report.parts.length} ${report.mode === '2d' ? 'layer(s)' : 'part(s)'}`);
    if (report.meshHealth) {
      const m = report.meshHealth;
      const status = m.watertight ? 'watertight' : `open=${m.openBoundaryEdges}, non-manifold=${m.nonManifoldEdges}`;
      console.log(`mesh: ${m.triangles} tris · ${status} · area=${m.surfaceArea}${m.volume != null ? ` · volume=${m.volume}` : ''}${m.degenerateTriangles ? ` · degenerate=${m.degenerateTriangles}` : ''}`);
    }
    if (report.parts.length > 1) {
      for (const p of report.parts.slice(0, 12)) {
        const pb = p.bounds ? `${p.bounds.size[0]}×${p.bounds.size[1]}${report.mode === '3d' ? `×${p.bounds.size[2]}` : ''}` : '';
        console.log(`  [${p.index}] ${p.name}${pb ? ` (${pb})` : ''}${p.triangles ? ` · ${p.triangles} tris` : ''}${p.edges ? ` · ${p.edges} edges` : ''}`);
      }
      if (report.parts.length > 12) console.log(`  … +${report.parts.length - 12} more`);
    }
    if (validation) {
      if (validation.ok) console.log('validation: PASS');
      else {
        console.log('validation: FAIL');
        for (const f of validation.failures) console.log(`  - ${f}`);
      }
      for (const w of validation.warnings) console.log(`  note: ${w}`);
    }
  }
  return validation && !validation.ok ? 1 : 0;
}

module.exports = {
  LAUNCHER,
  WRAPPER,
  CAD_3D_EXTS,
  CAD_2D_EXTS,
  ALL_EXTS,
  MAX_RENDER_DIM,
  publish,
  parseArgs,
  parseSize,
  parseSection,
  parseSectionPlane,
  parseExpectedSize,
  acquireRenderLock,
  runValidation,
  launchBrowser,
  runCadSession,
  runSvgAction,
  main,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
}
