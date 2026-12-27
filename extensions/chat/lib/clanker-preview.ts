'use strict';

const STANDALONE_ENTRY_FILE = __filename;

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Modules } = require('./modules.ts');
const { runModule } = require('./module-run.ts');
const { extensionRoot, nodeModulesDirs } = require('./paths.ts');
const { codecArgs } = require('./motion-export.ts');
const { writeIfChanged, writeNodeWrappers } = require('./node-wrapper.ts');

declare const document: any;
declare const window: any;
declare const Image: any;

const LAUNCHER = 'clanker-preview.js';
const WRAPPER = process.platform === 'win32' ? 'clanker-preview.cmd' : 'clanker-preview';
// Compiled dev builds run from out/lib, where ../media does not exist; packaged builds run from lib.
const MEDIA_DIR = path.join(extensionRoot(), 'media');
const CAD_3D_EXTS = new Set(['gcode', 'gco', 'nc', 'ngc', 'cnc', 'tap', 'stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'off', 'amf', 'splat', 'spz', 'blend', 'fbx', 'usd', 'usda', 'usdc', 'usdz', 'vrm', 'tscn', 'escn', 'unity', 'prefab']);
const GERBER_EXTS = new Set(['gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr']);
const EXCELLON_EXTS = new Set(['drl', 'xln']);
const CPL_EXTS = new Set(['pos']);
const CAD_2D_EXTS = new Set(['dxf', 'dwg', ...GERBER_EXTS, ...EXCELLON_EXTS, ...CPL_EXTS]);
const ALL_EXTS = new Set([...CAD_3D_EXTS, ...CAD_2D_EXTS, 'svg']);
const PRESET_VIEWS = new Set(['auto', 'iso', 'front', 'back', 'top', 'bottom', 'right', 'left']);
const RENDER_MODES = new Set(['studio', 'clay', 'xray', 'wireframe', 'hairline', 'cartoon', 'technical', 'pbr', 'matcap']);
const PROFILES = new Set(['engineering', 'lookdev', 'print', 'spatial']);
const MACHINES = new Set(['print', 'mill', 'lathe', 'laser']);
const PROGRAM_COLORS = new Set(['kind', 'speed', 'height', 'tool', 'power']);
const MOTION_PRESETS = new Set(['load', 'explode', 'assemble', 'section', 'turntable', 'clip', 'joints', 'program']);
const CHANNELS = new Set(['lit', 'albedo', 'roughness', 'metallic', 'normals', 'uv']);
// Each check and the viewer option its limit sets.
const CHECK_LIMITS = { stress: null, displacement: null, thickness: 'minWall', draft: 'minAngle', clearance: 'gap', overhang: 'limit' };
const MIN_RENDER_W = 200;
const MIN_RENDER_H = 150;
const MAX_RENDER_DIM = 8192;
const DEFAULT_RENDER_TIMEOUT_MS = 120000;
const LOCK_STALE_MS = 180000;

const homeDir = () => process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
const extOf = (file) => path.extname(String(file || '')).replace(/^\./, '').toLowerCase();
const slug = (text) => String(text || 'preview').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'preview';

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

  writeNodeWrappers(home, 'clanker-preview', nodeBin);
  return file;
}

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
    } catch {   }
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
    try { return require(mod); } catch {   }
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
      try { return await pw.chromium.launch({ headless: true, channel, args: baseArgs }); } catch {   }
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
        } catch {   }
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
      try {
        const raw = fs.readFileSync(lockFile, 'utf8');
        const info = raw ? JSON.parse(raw) : null;
        const stat = fs.statSync(lockFile);
        const age = Date.now() - (info?.startedAt || stat.mtimeMs);
        const holderDead = info?.pid ? !isPidAlive(Number(info.pid)) : age > 5000;
        if (holderDead || age > LOCK_STALE_MS) {
          try { fs.unlinkSync(lockFile); } catch {   }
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

/** `2.7`, `al6061`, `Griff=abs,Gummi=1.2,*=steel` or a .json file with { name part: density }. The first match wins. */
function parseDensity(text: string): [string, number | string][] {
  const value = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : String(v).trim().toLowerCase());
  const rules: [string, number | string][] = /\.json$/i.test(text)
    ? Object.entries(JSON.parse(fs.readFileSync(path.resolve(text), 'utf8'))).map(([name, v]) => [name.trim(), value(v)])
    : text.split(',').filter(Boolean).map((item) => { const at = item.lastIndexOf('='); return [at < 0 ? '*' : item.slice(0, at).trim(), value(at < 0 ? item : item.slice(at + 1))]; });
  for (const [name, v] of rules) if (!name || v === '' || (typeof v === 'number' && !(v > 0 && v < 30))) throw new Error(`Invalid --density "${name}=${v}". Use g/cm³ or a material, e.g. "Griff=abs,Gummi=1.2,*=al6061".`);
  return rules;
}

/** What one picture can change against the command line. Everything it leaves out keeps the command-line value. */
const SHOT_KEYS = new Set(['out', 'view', 'yaw', 'pitch', 'mode', 'section', 'sectionPlane', 'only', 'hide', 'explode', 'size', 'margin', 'zoom', 'fit', 'lineWidth', 'noOverlay', 'cropToContent', 'cuts']);
function readShots(file: string, opts: Record<string, any>): Record<string, any>[] {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list) || !list.length || list.length > 60) throw new Error('--shots needs a JSON list of 1 to 60 pictures.');
  return list.map((shot, i) => {
    const where = `--shots picture ${i + 1}`;
    for (const key of Object.keys(shot || {})) if (!SHOT_KEYS.has(key)) throw new Error(`${where}: unknown "${key}". Use ${[...SHOT_KEYS].join(', ')}.`);
    if (typeof shot?.out !== 'string' || !/\.png$/i.test(shot.out)) throw new Error(`${where} needs "out" with a .png path.`);
    if (shot.mode && !RENDER_MODES.has(shot.mode)) throw new Error(`${where}: unknown mode "${shot.mode}".`);
    const names = (v) => (typeof v === 'string' ? v.split(',').map((n) => n.trim()).filter(Boolean) : v);
    return {
      ...opts, ...shot, only: names(shot.only ?? opts.only), hide: names(shot.hide ?? opts.hide),
      section: typeof shot.section === 'string' ? parseSection(shot.section) : shot.section === false || shot.sectionPlane ? null : opts.section,
      sectionPlane: typeof shot.sectionPlane === 'string' ? parseSectionPlane(shot.sectionPlane) : shot.section !== undefined ? null : opts.sectionPlane,
    };
  });
}

function oneOf(allowed, value, flag) {
  const v = String(value).toLowerCase();
  if (!allowed.has(v)) throw new Error(`Invalid ${flag} "${value}". Use ${[...allowed].join(', ')}.`);
  return v;
}

function parseArgs(argv) {
  const args = [...argv];
  let cmd = null;
  const positional = [];
  const opts = {
    out: null,
    view: 'iso',
    viewSet: false,
    program: null,
    views: null,
    yaw: null,
    pitch: null,
    mode: null,
    profile: null,
    channel: null,
    check: null,
    controls: null,
    limit: null,
    density: null,
    meshTolerance: null,
    shots: null,
    cuts: 1,
    compare: null,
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
    clip: null,
    motion: null,
    seconds: null,
    fps: 30,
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
    if (a === '--view' || a === '-v') { opts.view = take(i++, a).toLowerCase(); opts.viewSet = true; continue; }
    if (a === '--views') { opts.views = take(i++, a).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean); continue; }
    if (a === '--yaw') { opts.yaw = Number(take(i++, a)); continue; }
    if (a === '--pitch') { opts.pitch = Number(take(i++, a)); continue; }
    if (a === '--mode' || a === '-m') { opts.mode = take(i++, a).toLowerCase(); continue; }
    if (a === '--profile') { opts.profile = oneOf(PROFILES, take(i++, a), a); continue; }
    if (a === '--machine') { opts.program = { ...opts.program, machine: oneOf(MACHINES, take(i++, a), a) }; continue; }
    if (a === '--color') { opts.program = { ...opts.program, color: oneOf(PROGRAM_COLORS, take(i++, a), a) }; continue; }
    if (a === '--layer' || a === '--line' || a === '--progress') {
      const n = Number(take(i++, a));
      if (a === '--progress' ? !(n >= 0 && n <= 1) : !(Number.isInteger(n) && n > 0)) throw new Error(`Invalid ${a}. Use ${a === '--progress' ? 'a share of the machine time from 0 to 1' : 'a whole number from 1'}.`);
      opts.program = { ...opts.program, [a.slice(2)]: n };
      continue;
    }
    if (a === '--channel') { opts.channel = oneOf(CHANNELS, take(i++, a), a); continue; }
    if (a === '--controls') { opts.controls = path.resolve(take(i++, a)); continue; }
    if (a === '--check') { opts.check = oneOf(new Set(Object.keys(CHECK_LIMITS)), take(i++, a), a); continue; }
    if (a === '--limit') {
      const limit = Number(take(i++, a));
      if (!Number.isFinite(limit) || limit <= 0) throw new Error('Invalid --limit. Use a positive number: mm for thickness and clearance, degrees for draft and overhang.');
      opts.limit = limit;
      continue;
    }
    if (a === '--density') { opts.density = [...(opts.density || []), ...parseDensity(take(i++, a))]; continue; }
    if (a === '--shots') { opts.shots = path.resolve(take(i++, a)); continue; }
    if (a === '--mesh-tolerance') {
      const mm = Number(take(i++, a));
      if (!(mm >= 0.001 && mm <= 10)) throw new Error('Invalid --mesh-tolerance. Use mm from 0.001 to 10.');
      opts.meshTolerance = mm;
      continue;
    }
    if (a === '--clip') { opts.clip = take(i++, a); continue; }
    if (a === '--turntable') { opts.clip = 'none'; continue; }
    if (a === '--motion') { opts.motion = take(i++, a); continue; }
    if (a === '--seconds' || a === '--fps') {
      const n = Number(take(i++, a)), max = 60;
      if (!Number.isFinite(n) || n <= 0 || n > max) throw new Error(`Invalid ${a}. Use a number up to ${max}.`);
      opts[a.slice(2)] = n;
      continue;
    }
    if (a === '--quarter') { opts.cuts = 2; continue; }
    if (a === '--corner') { opts.cuts = 3; continue; }
    if (a === '--compare') { opts.compare = path.resolve(take(i++, a)); continue; }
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
  const commands = new Set(['render', 'sheet', 'animate', 'inspect', 'validate', 'formats']);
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

async function convertForViewer(file) {
  const glb = CAD_3D_EXTS.has(extOf(file)) ? await require('./scene-convert.ts').toPreviewGlb(file) : null;
  return glb ? { servePath: glb.path, formatOverride: 'glb', cleanup: null } : maybeConvertDwg(file);
}

function maybeConvertDwg(file) {
  if (extOf(file) !== 'dwg') return { servePath: file, formatOverride: '', cleanup: null };
  const tmpOut = path.join(os.tmpdir(), `clanker-preview-${process.pid}-${Date.now()}.dxf`);
  try {
    const res = spawnSync('dwg2dxf', ['-o', tmpOut, file], { stdio: 'ignore', timeout: 30000, windowsHide: true });
    if (res.status === 0 && fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 32) {
      return { servePath: tmpOut, formatOverride: 'dxf', cleanup: () => { try { fs.unlinkSync(tmpOut); } catch {   } } };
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
  .cad-canvas, .cad-surface-canvas, .cad-overlay { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .cad-hud, .cad-parts-bar, .cad-status, .cad-profile, .cad-tool-drawer, .cad-surface-canvas[hidden] { display: none; }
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
      // The timer must go once the browser has closed: left running, it kept every finished render alive for 3 more seconds.
      let patience: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([browser.close(), new Promise((r) => { patience = setTimeout(r, 3000); })]); } catch { /* already gone */ }
      clearTimeout(patience);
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

/** Films a clip, a ready-made motion or a motion file frame by frame, or writes it as an animated GLB or as JSON. */
async function recordMotion({ page, crashPromise, target, w, h, opts, writeDataUrl }) {
  const ext = extOf(target);
  if (!['mp4', 'webm', 'gif', 'glb', 'json'].includes(ext)) throw new Error('animate writes .mp4, .webm, .gif, .glb or .json files.');
  const preset = MOTION_PRESETS.has(opts.motion) ? (opts.motion === 'joints' ? 'joint' : opts.motion) : null;
  let doc = null;
  if (opts.motion && !preset) {
    const file = path.resolve(opts.motion);
    if (!fs.existsSync(file)) throw new Error(`No motion "${opts.motion}". Use ${[...MOTION_PRESETS].join(', ')}, or a .clanker-motion.json file.`);
    if (fs.statSync(file).size > 2e6) throw new Error('Motion files must fit in 2 MB.');
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const inPage = (run, arg) => Promise.race([page.evaluate(run, arg), crashPromise]);
  const plan = await inPage(({ clip, view, preset, doc, seconds }) => {
    const vp = window.__vp, scene = window.__scene;
    if (scene.mode !== '3d') throw new Error('animate needs a 3D model.');
    if (typeof view === 'string') vp.animateView(view === 'auto' ? vp.getAutoView() || 'iso' : view);
    else if (view && typeof view === 'object') vp.animateView(view);
    const clips = (scene.rig?.clips || []).map((c) => ({ name: c.name, seconds: c.duration }));
    const wanted = String(clip ?? '').toLowerCase();
    let index = clip == null ? (clips.length ? 0 : -1) : wanted === 'none' ? -1 : clips.findIndex((c, i) => String(i) === wanted || c.name.toLowerCase() === wanted);
    if (index < 0 && clip != null && wanted !== 'none') throw new Error(`No clip "${clip}". Clips: ${clips.map((c) => c.name).join(', ') || 'none'}.`);
    const length = seconds ? { duration: seconds } : {};
    if (doc) {
      const clean = window.cadMotion.cleanDoc(doc, vp.getScene());
      if (seconds) window.cadMotion.setDuration(clean, seconds);
      vp.loadMotion(clean);
    } else if (preset && preset !== 'clip') { index = -1; vp.presetMotion(preset, length); }
    else if (index >= 0) vp.presetMotion('clip', { clip: index, duration: seconds || Math.min(20, Math.max(0.2, clips[index].seconds)) });
    else vp.presetMotion(scene.toolpath && wanted !== 'none' ? 'program' : 'turntable', length);
    const out = vp.motionDoc();
    return { clip: doc ? out.name : index >= 0 ? clips[index].name : out.name.toLowerCase(), clips: clips.map((c) => c.name), seconds: out.duration, tracks: out.tracks.map((t) => t.type), doc: out,
      // A film that ends where it starts skips the doubled last frame; anything else shows its end.
      loops: out.tracks.every((t) => ['clip', 'turntable'].includes(t.type)) };
  }, { clip: opts.clip, preset, doc, seconds: opts.seconds, view: Number.isFinite(opts.yaw) || Number.isFinite(opts.pitch) ? { yaw: ((opts.yaw || 0) * Math.PI) / 180, pitch: ((opts.pitch || 0) * Math.PI) / 180 } : opts.view });
  const result: any = { clip: plan.clip, clips: plan.clips, tracks: plan.tracks, seconds: plan.seconds, frames: 0, width: w - (w % 2), height: h - (h % 2) };
  if (opts.check === 'clearance') {
    const check = await inPage((limit) => window.__vp.checkMotion(limit ? { gap: limit } : {}), opts.limit);
    if (!check) throw new Error('The movement could not be checked.');
    result.check = { collisions: check.ranges, atRest: check.atRest, tightest: check.tightest, positions: check.samples };
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (ext === 'json') { fs.writeFileSync(target, `${JSON.stringify(plan.doc, null, 2)}\n`); return result; }
  if (ext === 'glb') {
    const base64 = await inPage(() => {
      const bytes = window.__vp.motionGlb();
      let text = '';
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(text);
    }, null);
    fs.writeFileSync(target, Buffer.from(base64, 'base64'));
    return result;
  }
  const { width, height } = result, frames = result.frames = Math.max(2, Math.round(plan.seconds * opts.fps));
  if (frames > 1800) throw new Error('That is more than 1800 frames. Use fewer --seconds or a lower --fps.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-motion-'));
  try {
    for (let i = 0; i < frames; i++) {
      const dataUrl = await inPage(async ({ at, width, height, capOpts }) => {
        const vp = window.__vp;
        vp.seekMotion(at);
        return (await vp.captureView(width, height, capOpts)).canvas.toDataURL('image/png');
      }, { at: plan.seconds * i / (plan.loops ? frames : frames - 1), width, height, capOpts: { film: true, labels: !opts.noOverlay, noOverlay: true, zoom: opts.zoom, keepRenderer: true } });
      writeDataUrl(dataUrl, path.join(dir, `f${String(i).padStart(5, '0')}.png`));
    }
    const res = spawnSync('ffmpeg', ['-y', '-v', 'error', '-framerate', String(opts.fps), '-i', path.join(dir, 'f%05d.png'), ...codecArgs(ext), target], { encoding: 'utf8', timeout: 180000, windowsHide: true });
    if (res.error) throw new Error('animate needs ffmpeg, which is not installed. Use --out file.glb for an animated model without it.');
    if (res.status !== 0) throw new Error(`ffmpeg could not write the video: ${String(res.stderr).trim().split('\n').at(-1)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return result;
}

async function runCadSession(cmd, file, opts) {
  if (opts.controls && fs.statSync(opts.controls).size > 65536) throw new Error('Controls must fit in 64 KB.');
  const controls = opts.controls ? JSON.parse(fs.readFileSync(opts.controls, 'utf8')) : null;
  const { servePath, formatOverride, cleanup } = await convertForViewer(file);
  const cadSettings = readCadOrientationSettings();
  const explicitUpAxis = opts.up || null;
  const upAxis = explicitUpAxis || cadSettings.upAxis;
  // Without --mode the profile picks the look, as it does in the viewer.
  const pdf = (cmd === 'sheet' || opts.sheet) && /\.pdf$/i.test(opts.out || opts.sheet || '');
  const mode = RENDER_MODES.has(opts.mode) ? opts.mode : opts.channel ? 'pbr' : pdf ? 'technical' : '';
  const older = opts.compare ? await convertForViewer(opts.compare) : null;
  const compareBytes = older ? fs.readFileSync(older.servePath) : null;
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  // Gaps between curved parts are smaller than the display mesh is accurate, so the clearance check reads the solids finer.
  const meshTolerance = opts.meshTolerance || (opts.check === 'clearance' && cmd !== 'animate' ? 0.01 : 0);
  const shots = opts.shots ? readShots(opts.shots, opts)
    : cmd === 'render' && opts.views?.length ? opts.views.map((view) => ({ ...opts, view, out: (opts.out || defaultOutPath(file, 'view')).replace(/(\.png)?$/i, `-${view}.png`) })) : null;
  const fileName = path.basename(file);
  const fileBytes = fs.readFileSync(servePath);
  const sizeSpec = parseSize(opts.size, pdf ? 2600 : cmd === 'sheet' ? 1400 : 1280, pdf ? 1600 : cmd === 'sheet' ? 920 : 800);
  const { w, h } = sizeSpec;
  const warnings = sizeSpec.warning ? [sizeSpec.warning] : [];
  if (sizeSpec.warning) console.error(`Warning: ${sizeSpec.warning}`);
  const timeoutMs = Number.isFinite(opts.timeout) ? opts.timeout * 1000 : (Number(process.env.CLANKER_PREVIEW_TIMEOUT_MS) || DEFAULT_RENDER_TIMEOUT_MS) * (cmd === 'animate' ? 4 : 1);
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
        if (pathname === '/previous' && compareBytes) return route.fulfill({ contentType: 'application/octet-stream', body: compareBytes });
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

      const report = await Promise.race([page.evaluate(async ({ fileName, formatOverride, size, explicitUpAxis, mode, only, hide, section, sectionPlane, explode, profile, program, channel, check, checkOpts, cuts, previous, controls, density, meshTolerance }) => {
        const host = document.getElementById('host');
        const vp = window.cadViewer.createViewport({ uri: '/file', name: fileName, formatOverride, size, meshTolerance });
        host.appendChild(vp.element);
        let scene = await vp.ready;
        if (!scene) {
          const errText = vp.element.querySelector('.cad-status')?.textContent || 'Could not load CAD file';
          throw new Error(errText);
        }
        if (controls != null) { vp.loadDesign(controls); scene = vp.getScene(); }
        if (program) { vp.setProgram(program); scene = vp.getScene(); }
        window.__vp = vp;
        window.__scene = scene;
        if (explicitUpAxis) vp.setUpAxis(explicitUpAxis);
        const resolvedUpAxis = vp.state.upAxis;
        if (scene.mode === '3d') {
          if (profile) vp.setProfile(profile, { persist: false });
          if (mode) vp.setRenderMode(mode);
          if (channel) vp.setLook({ channel });
        }
        // One picture's parts, cuts and spread. Also called for every further picture of the same loaded file.
        const matchesFilter = (part, idx, list) => list.some((token) => {
          if (/^\d+$/.test(token)) return Number(token) === idx;
          return String(part.name || '').toLowerCase().includes(String(token).toLowerCase());
        });
        const dress = window.__dress = ({ only, hide, section, sectionPlane, cuts }) => {
          vp.state.hiddenParts.clear();
          scene.parts.forEach((p, idx) => { if ((only?.length && !matchesFilter(p, idx, only)) || (hide?.length && matchesFilter(p, idx, hide))) vp.state.hiddenParts.add(idx); });
          if (scene.mode !== '3d') return null;
          let active = null;
          if (sectionPlane) {
            vp.setSection(true, { plane: sectionPlane });
            active = { normal: sectionPlane.n, offset: sectionPlane.d };
          } else if (section) {
            const axIdx = { x: 0, y: 1, z: 2 }[section.axis];
            const refBounds = vp.getVisibleBounds() || scene.bounds;
            const min = refBounds.min[axIdx];
            const max = refBounds.max[axIdx];
            const offset = section.absolute != null ? section.absolute : (min + (max - min) * section.frac);
            vp.setSection(true, { axis: section.axis, offset, sign: section.sign });
            const n = [0, 0, 0];
            n[axIdx] = section.sign < 0 ? -1 : 1;
            active = { axis: section.axis, normal: n, offset, sign: section.sign };
          }
          if (cuts > 1) {
            vp.setSection(true, { cuts });
            active = { ...active, cuts, planes: [vp.state.section, ...(vp.state.section.also || [])].map((s) => ({ axis: s.axis, offset: s.offset, sign: s.sign })) };
          }
          return active;
        };
        const activeSection = dress({ only, hide, section, sectionPlane, cuts });
        let finding = null;
        if (scene.mode === '3d' && previous) {
          const old = window.cadViewer.createViewport({ uri: '/previous', name: previous.name, formatOverride: previous.format, size: previous.size });
          const before = await old.ready;
          if (!before) throw new Error(`Could not load ${previous.name} for --compare.`);
          vp.setPrevious(before);
          finding = await vp.setCompare('diff');
          if (!finding) throw new Error('--compare needs two 3D models with surfaces.');
          old.dispose();
        } else if (scene.mode === '3d' && check) {
          finding = await vp.runCheck(check, checkOpts);
          if (!finding && ['stress', 'displacement'].includes(check)) throw new Error('Open the cad solve result.glb to inspect stress or displacement.');
          if (!finding) throw new Error(`--check ${check} needs a 3D model with surfaces.`);
        }
        if (scene.mode === '3d' && Number.isFinite(explode) && explode > 0) {
          vp.setExplode(true, { amount: explode, instant: true, recomputeAxis: true });
        }

        const round = (n, d = 3) => (Number.isFinite(n) ? Number(n.toFixed(d)) : null);
        let meshHealth = null;
        if (scene.mode === '3d') {
          // Counted per body, by the same code as the viewer's panel: two parts that touch share edges without being a defect.
          const pos = scene.positions, triCount = Math.floor(pos.length / 9), A = window.cadAnalysis;
          let invalidVertices = 0;
          for (let t = 0; t < triCount; t++) { let sum = 0; for (let j = 0; j < 9; j++) sum += pos[t * 9 + j]; if (!Number.isFinite(sum)) invalidVertices++; }
          const health = A.meshHealth(scene), mass = A.massProperties(scene).total, k = A.unitToMm(scene.unit);
          const watertight = triCount > 0 && !invalidVertices && health.watertight;
          const broken = health.parts.filter((p) => p.open || p.nonManifold);
          meshHealth = {
            triangles: triCount,
            uniqueEdges: health.edges,
            openBoundaryEdges: health.total.open,
            nonManifoldEdges: health.total.nonManifold,
            degenerateTriangles: health.total.degenerate,
            invalidVertices,
            watertight,
            bodies: health.parts.length,
            ...(broken.length ? { brokenBodies: broken.slice(0, 20).map((p) => ({ name: p.name, open: p.open, nonManifold: p.nonManifold })) } : {}),
            surfaceArea: round(mass.area / (k * k), scene.unit === 'm' ? 8 : 2),
            volume: watertight ? round(mass.volume / (k * k * k), scene.unit === 'm' ? 11 : 2) : null,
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
          note: scene.stats?.note || null,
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
          ...(scene.mode === '3d' ? { profile: vp.state.profile, renderMode: vp.state.renderMode } : {}),
          ...(scene.mode === '3d' && (scene.triParts.length || scene.toolpath) ? { summary: vp.report(density) } : {}),
          ...(finding ? { [previous ? 'compare' : 'check']: { kind: finding.kind, ...finding.stats, legend: finding.legend.map(([, label]) => label) } } : {}),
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
        controls,
        program: opts.program || null,
        profile: opts.profile,
        channel: opts.channel,
        density: opts.density,
        meshTolerance,
        check: opts.check,
        checkOpts: opts.check && opts.limit ? { [CHECK_LIMITS[opts.check]]: opts.limit } : {},
        cuts: opts.cuts || 1,
        previous: compareBytes ? { name: path.basename(opts.compare), format: older.formatOverride, size: compareBytes.length } : null,
      }), crashPromise]);

      // Turned parts and laser sheets have a better first angle than the general one.
      if (report.summary?.machine && !opts.viewSet) opts.view = 'auto';
      const captureOpts = {
        fit: opts.fit || 'selection',
        margin: opts.margin != null ? opts.margin : 0.08,
        zoom: opts.zoom,
        noOverlay: Boolean(opts.noOverlay || (pdf && !report.summary?.fea && !opts.check)),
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
        if (pdf && viewList.length > 9) throw new Error('An A4 sheet supports up to nine views.');
        const cols = viewList.length <= 1 ? 1 : viewList.length <= 4 ? 2 : 3;
        const rows = Math.ceil(viewList.length / cols);
        const headerH = 46;
        const gap = 10;
        const pad = 12;
        const tileW = Math.max(320, Math.floor((w - pad * 2 - gap * (cols - 1)) / cols));
        const tileH = Math.max(220, Math.floor((h - headerH - pad * 2 - gap * (rows - 1)) / rows));
        if (pdf) {
          const tiles = [];
          for (const v of viewList) {
            const shot = await captureSingle(v, tileW, tileH, { cropToContent: false });
            tiles.push({ label: v.toUpperCase(), dataUrl: shot.dataUrl });
          }
          const sheet = await browser.newPage();
          try {
            await sheet.setContent(`<!doctype html><meta charset="utf-8"><style>
              @page{size:A4 landscape;margin:0}*{box-sizing:border-box}
              body{margin:10mm 11mm;font:10pt system-ui;color:#162636}
              header,footer{display:flex;align-items:center;justify-content:space-between;gap:6mm}
              header{height:16mm;border-bottom:1pt solid #192e42}strong{font-size:17pt;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
              footer{height:11mm;border-top:1pt solid #192e42;color:#405971}
              main{height:162mm;padding:4mm 0;display:grid;gap:2mm;grid-template-columns:repeat(${cols},1fr);grid-template-rows:repeat(${rows},1fr)}
              figure{margin:0;position:relative;min-height:0;min-width:0;border:0.25mm solid #d5dee4}
              img{width:100%;height:100%;object-fit:contain}
              b{position:absolute;top:2mm;left:2mm;color:#365771;font-size:8pt;letter-spacing:1px;background:white;padding:1mm}
              span{white-space:nowrap}
            </style><header><strong></strong><span></span></header><main></main><footer><div></div><span>A4 &nbsp; / &nbsp; Not to scale</span></footer>`);
            await sheet.evaluate(async ({ tiles, report }) => {
              document.querySelector('strong').textContent = report.file;
              document.querySelector('header span').textContent = report.format + '   /   ' + report.bounds.size.slice(0, report.mode === '2d' ? 2 : 3).join(' × ') + ' ' + report.unit;
              const fea = report.summary?.fea;
              document.querySelector('footer div').textContent = fea
                ? 'Linear static estimate · Shape ×' + (fea.deformationScale ?? '?') + ' · ' + fea.peak + ' ' + fea.unit + ' peak'
                : report.parts.length + (report.mode === '2d' ? ' layer' : ' part') + (report.parts.length === 1 ? '' : 's') + '   /   ' + (report.renderMode || 'Drawing') + (report.meshHealth?.watertight ? '   /   Watertight mesh' : '');
              await Promise.all(tiles.map(async ({ dataUrl, label }) => {
                const f = document.createElement('figure'), img = new Image(), title = document.createElement('b');
                img.src = dataUrl; title.textContent = label;
                f.append(img, title); document.querySelector('main').append(f);
                await img.decode();
              }));
            }, { tiles, report });
            fs.mkdirSync(path.dirname(outFile), { recursive: true });
            await sheet.pdf({ path: outFile, preferCSSPageSize: true, printBackground: true });
            return { views: viewList, width: w, height: h };
          } finally { await sheet.close(); }
        }
        // Capture and composite PNG sheet tiles entirely inside the browser page to avoid 2x base64 CDP IPC per tile.
        const sheetRes = await Promise.race([page.evaluate(async ({ viewList, capOpts, cols, rows, tileW, tileH, headerH, gap, pad, theme, report, mode }) => {
          const vp = window.__vp;
          const scene = window.__scene;
          const totalW = pad * 2 + cols * tileW + (cols - 1) * gap;
          const totalH = headerH + pad * 2 + rows * tileH + (rows - 1) * gap;
          const canvas = document.createElement('canvas');
          canvas.width = totalW;
          canvas.height = totalH;
          const ctx = canvas.getContext('2d');
          const dark = theme === 'dark';
          ctx.fillStyle = dark ? '#111419' : '#eef0f4';
          ctx.fillRect(0, 0, totalW, totalH);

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

          for (let i = 0; i < viewList.length; i++) {
            const viewSpec = viewList[i];
            if (scene.mode === '3d') {
              if (viewSpec === 'auto') vp.animateView(vp.getAutoView() || 'iso');
              else vp.animateView(viewSpec);
            }
            const shot = await vp.captureView(tileW, tileH, capOpts);
            if (!shot?.dataUrl) throw new Error('Could not capture viewport image.');
            const col = i % cols;
            const row = Math.floor(i / cols);
            const x = pad + col * (tileW + gap);
            const y = headerH + pad + row * (tileH + gap);
            const img = new Image();
            img.src = shot.dataUrl;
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

            const label = viewSpec.toUpperCase();
            ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
            const tw = ctx.measureText(label).width;
            ctx.fillStyle = dark ? 'rgba(17,20,25,0.78)' : 'rgba(255,255,255,0.84)';
            ctx.beginPath();
            ctx.roundRect(x + 10, y + 10, tw + 16, 22, 6);
            ctx.fill();
            ctx.fillStyle = dark ? '#e5e7eb' : '#1f2937';
            ctx.fillText(label, x + 18, y + 25);
          }
          return { dataUrl: canvas.toDataURL('image/png'), width: totalW, height: totalH };
        }, { viewList, capOpts: { ...captureOpts, cropToContent: false }, cols, rows, tileW, tileH, headerH, gap, pad, theme, report, mode: report.renderMode }), crashPromise]);
        writeDataUrl(sheetRes.dataUrl, outFile);
        return { views: viewList, width: sheetRes.width, height: sheetRes.height };
      };

      let outPath = null;
      let renderedViews = [];
      let outputSize = null;
      let resolvedAngle = null;
      const pictures = [];
      for (const shot of shots || []) {
        const custom = Number.isFinite(shot.yaw) || Number.isFinite(shot.pitch);
        const view = custom ? { yaw: ((shot.yaw || 0) * Math.PI) / 180, pitch: ((shot.pitch || 0) * Math.PI) / 180 } : shot.view;
        if (typeof view === 'string' && !PRESET_VIEWS.has(view)) throw new Error(`Unknown view "${view}". Valid views: ${[...PRESET_VIEWS].join(', ')}.`);
        const size = parseSize(shot.size, 1280, 800);
        if (size.warning) warnings.push(size.warning);
        await Promise.race([page.evaluate(({ look, mode, explode }) => {
          const vp = window.__vp;
          if (window.__scene.mode === '3d') { vp.setSection(false); vp.setExplode(false); if (mode) vp.setRenderMode(mode); }
          window.__dress(look);
          if (window.__scene.mode === '3d' && explode > 0) vp.setExplode(true, { amount: explode, instant: true, recomputeAxis: true });
        }, { look: { only: shot.only, hide: shot.hide, section: shot.section, sectionPlane: shot.sectionPlane, cuts: shot.cuts || 1 }, mode: shot.mode || report.renderMode, explode: Number(shot.explode) || 0 }), crashPromise]);
        const image = await captureSingle(view, size.w, size.h, { fit: shot.fit || 'selection', margin: shot.margin ?? 0.08, zoom: shot.zoom, noOverlay: Boolean(shot.noOverlay), lineWidth: shot.lineWidth, cropToContent: Boolean(shot.cropToContent) });
        const target = path.resolve(shot.out);
        writeDataUrl(image.dataUrl, target);
        pictures.push({ output: target, view: custom ? `y${Math.round(shot.yaw || 0)}-p${Math.round(shot.pitch || 0)}` : shot.view, width: image.width, height: image.height });
      }
      if (pictures.length) return { report, outPath: pictures[0].output, pictures, views: pictures.map((p) => p.view), outputSize: null, resolvedAngle: null, warnings };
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
      if (cmd === 'animate') {
        const target = path.resolve(opts.out || defaultOutPath(file, 'motion').replace(/\.png$/, '.mp4'));
        const film = await recordMotion({ page, crashPromise, target, w, h, opts, writeDataUrl });
        outPath = target;
        renderedViews = [film.clip];
        outputSize = { width: film.width, height: film.height, requestedWidth: sizeSpec.requestedW, requestedHeight: sizeSpec.requestedH, clamped: sizeSpec.clamped, cropped: false, scale: 1 };
        report.motion = { clip: film.clip, clips: film.clips, tracks: film.tracks, seconds: film.seconds, ...(film.frames ? { fps: opts.fps, frames: film.frames } : {}), ...(film.check ? { check: film.check } : {}) };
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

/** The clearance result as text: every overlap, gap and contact by name, with the limits they were judged against. */
function clearanceLines(c): string[] {
  const mm = (v) => `${Number(v.toFixed(3))} mm`;
  const rows = (list, text) => [...list.slice(0, 40).map((r) => `  ${r.parts}: ${text(r)}`), ...(list.length > 40 ? [`  … +${list.length - 40} more (--json lists all)`] : [])];
  return [
    `clearance: ${c.interference.length} overlapping · ${c.touching.length} touching · ${c.tight.length} gaps under ${mm(c.limit)}`,
    `  up to ${mm(c.touchLimit)} counts as touching · curved faces are accurate to ±${mm(c.accuracy)}`,
    ...rows(c.interference, (r) => `overlap ${mm(r.depth)} deep`),
    ...rows(c.tight, (r) => `gap ${mm(r.gap)}${r.uncertain ? ` (within ±${mm(r.accuracy)}, may touch: use --mesh-tolerance)` : ''}`),
    ...rows(c.touching, (r) => (r.uncertain ? `touching, or up to ${mm(r.apparentDepth)} overlap (within ±${mm(r.accuracy)})` : 'touching')),
  ];
}

function runValidation(report, opts) {
  const failures = [];
  const warnings = [];
  const entityCount = (report.stats?.triangles || 0) + (report.stats?.edges || 0) + (report.stats?.fills || 0) + (report.stats?.entities || 0) + (report.stats?.points || 0) + (report.summary?.moves || 0);
  if (entityCount === 0) failures.push('File parsed with zero renderable geometry.');
  if (report.meshHealth) {
    if (report.meshHealth.invalidVertices > 0) failures.push(`Mesh contains ${report.meshHealth.invalidVertices} triangle(s) with NaN/Infinite coordinates.`);
    if (opts.requireWatertight && !report.meshHealth.watertight) {
      failures.push(`Mesh is not watertight (${report.meshHealth.openBoundaryEdges} open boundary edge(s), ${report.meshHealth.nonManifoldEdges} non-manifold edge(s)).`);
    } else if (!report.meshHealth.watertight && report.meshHealth.triangles !== 0) {
      warnings.push(`Mesh is open/non-manifold (${report.meshHealth.openBoundaryEdges} open, ${report.meshHealth.nonManifoldEdges} non-manifold).`);
    }
    if (Number.isFinite(opts.maxDegenerate) && report.meshHealth.degenerateTriangles > opts.maxDegenerate) {
      failures.push(`Degenerate triangles (${report.meshHealth.degenerateTriangles}) exceed --max-degenerate ${opts.maxDegenerate}.`);
    }
  }
  for (const f of report.summary?.findings || []) if (f.level !== 'info') (f.level === 'error' ? failures : warnings).push(`${f.line ? `Line ${f.line}: ` : ''}${f.text}${f.count > 1 ? ` (${f.count}×)` : ''}.`);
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

/** Commands that come from optional modules, and which ones could be added. */
function moduleHelp(): string[] {
  const all = new Modules().list(), on = all.filter((m) => m.status === 'on'), more = all.filter((m) => m.status === 'off' || m.status === 'available');
  return [
    ...on.flatMap((m) => [`${m.title} (optional module, installed):`, ...Object.entries(m.commands).map(([name, about]) => `  ~/.clanker/clanker-preview ${name} --help`.padEnd(54) + about), '']),
    ...(more.length ? ['Optional modules, not installed (ask with: ~/.clanker/clanker-ctl module install <id> --reason "..."):', ...more.map((m) => `  ${m.id.padEnd(12)} ${m.summary}`), ''] : []),
  ];
}

/** Puts HTML pages on paper for a module, which has no browser of its own: { pdf?: { html, out }, png?: [{ html, out, width, height }] }. */
async function printPages(jobFile: string): Promise<void> {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8')), browser = await launchBrowser();
  const load = async (html: string, options = {}) => {
    // The pages bring everything with them, so nothing they contain may reach the network.
    const page = await browser.newPage({ ...options, javaScriptEnabled: false, offline: true });
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForTimeout(100); // embedded fonts are ready one frame after load
    return page;
  };
  try {
    if (job.pdf) await (await load(job.pdf.html)).pdf({ path: job.pdf.out, preferCSSPageSize: true, printBackground: true });
    for (const { html, out, width, height } of job.png || []) await (await load(html, { viewport: { width, height }, deviceScaleFactor: 2 })).screenshot({ path: out });
  } finally { await browser.close(); }
}

function printHelp() {
  console.log([
    'clanker-preview — Render & validate 2D/3D CAD, PCB, and SVG files using Clanker Controller\'s built-in engine.',
    '',
    'Usage:',
    '  ~/.clanker/clanker-preview render <file> [options]     Render a single crisp PNG screenshot (self-resolves node)',
    '  ~/.clanker/clanker-preview sheet  <file> [options]     Render a labeled 2x2 multi-angle contact sheet (use --out sheet.pdf for A4)',
    '  ~/.clanker/clanker-preview animate <file> --out x.mp4  Film a clip, motion or turntable (mp4, webm, gif), or write .glb',
    '  ~/.clanker/clanker-preview inspect <file> [--json]     Inspect bounds, parts/layers, volume, and mesh health',
    '  ~/.clanker/clanker-preview validate <file> [checks]    Validate geometry & dimensions (exits 0/1)',
    '  ~/.clanker/clanker-preview formats                     List supported 2D & 3D extensions',
    '',
    'Shorthand: `~/.clanker/clanker-preview <file>` (or `node ~/.clanker/clanker-preview.js <file>`) runs `render`.',
    '',
    ...moduleHelp(),
    'Render / Sheet options:',
    '  --out <path.png>                  Output PNG path (default: _work/clanker/previews/<name>-<view>.png)',
    '  --view auto|iso|front|back|top|bottom|right|left   Camera preset (3D; `auto` picks a readable iso angle)',
    '  --views iso,front,top,right       Views for `sheet`; with `render` one PNG per view (<out>-<view>.png) from a single load',
    '  --shots <file.json>               Many pictures from a single load: [{"out":"a.png","view":"front","section":"y:0.5","only":"Lid"}, …]',
    '                                    Each may set view, yaw, pitch, mode, section, sectionPlane, cuts, only, hide, explode, size, zoom, margin',
    '  --yaw <deg> --pitch <deg>         Custom 3D camera angles in degrees',
    '  --profile engineering|lookdev|print|spatial  Viewer profile (default: detected from the file; sets the look)',
    '  --mode studio|clay|xray|wireframe|hairline|cartoon|technical|pbr|matcap  3D shading mode (default: from the profile; CAD and print files use studio)',
    '  --controls <file.json>            Apply local dimensions and joint positions to a static mesh before checking',
    '  --machine print|mill|lathe|laser  Read G-code for this machine (default: recognised from the file)',
    '  --layer <n> | --line <n> | --progress <0..1>  Stop a G-code program after a layer, a source line or a share of its time',
    '  --color kind|speed|height|tool|power  Colour of the G-code moves',
    '  --channel lit|albedo|roughness|metallic|normals|uv  Show one material channel (implies --mode pbr)',
    '  --check thickness|draft|clearance|overhang|stress|displacement  Colour the model by a design or print check and report the numbers',
    '  --limit <num>                     Limit for --check (mm for thickness/clearance, degrees for draft/overhang)',
    '  --mesh-tolerance <mm>             How closely STEP/IGES curves are meshed (default: display quality; 0.01 for --check clearance)',
    '  --density <rules>                 Weigh the parts: g/cm³ or a material by name, e.g. "Griff=abs,Gummi=1.2,*=al6061", or a .json file',
    '                                    Reports mass and centre of mass. Without it only the volume centroid is known',
    '  --compare <old file>              Colour what changed since an older version: new green, removed red',
    '  --line-width <num>                Hairline stroke weight; scales automatically with output resolution',
    '  --theme light|dark                Background theme (default: light)',
    '  --up x|y|z                        Model up-axis (default: cadUpAxis setting or z)',
    '  --fit selection|all               Camera framing target (default: selection — frames visible/sectioned parts)',
    '  --margin <0..0.45>                Frame margin fraction around model (default: 0.08)',
    '  --zoom <factor>                   Camera zoom multiplier on top of framing (default: 1)',
    '  --crop-to-content                 Auto-crop empty background around the rendered geometry',
    '  --no-overlay / --clean            Omit orientation cube and dimension label from the PNG',
    '  --clip <name|index> / --turntable Clip to film with `animate` (default: first clip, else a turntable)',
    '  --motion <preset|file.json>       load, explode, assemble, section, turntable, program (G-code), joints (with --controls), or a motion file',
    '                                    --out x.glb writes an animated model, --out x.clanker-motion.json an editable motion file',
    '  --check clearance                 With `animate`: report collisions and the tightest gap through the movement',
    '  --seconds <n> --fps <n>           Length and frame rate for `animate` (default: clip length or 6 s, 30 fps)',
    '  --section x|y|z[:0..1|Nmm][:flip] Model-space axis cut (e.g. y:0.5 or z:12mm:flip); re-frames remaining mesh',
    '  --quarter / --corner              Cut two or three planes at once, alone or with --section',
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
  if (argv[0] === 'print') { await printPages(argv[1]); return 0; }
  const owner = argv[0] && new Modules().forCommand(argv[0]);
  if (owner) return runModule(owner, argv, STANDALONE_ENTRY_FILE);
  const { cmd, file, opts } = parseArgs(argv);
  if (cmd === 'help') { printHelp(); return 0; }
  if (cmd === 'formats') {
    console.log(JSON.stringify({ '3d': [...CAD_3D_EXTS], '2d': [...CAD_2D_EXTS, 'svg'] }, null, 2));
    return 0;
  }
  if (cmd === 'animate' && file && extOf(file) === 'svg') throw new Error('animate needs a 3D model.');
  if (!file) throw new Error(`Missing <file> argument for "${cmd}". Run with --help for examples.`);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  if (/\.pdf$/i.test(opts.out || opts.sheet || '') && (extOf(file) === 'svg' || (cmd !== 'sheet' && !opts.sheet)))
    throw new Error('For an A4 PDF, use sheet with a CAD model or drawing.');
  if (opts.check === 'stress' || opts.check === 'displacement') {
    if (opts.limit || opts.compare) throw new Error('FEA fields use the original study limits. Omit --limit and --compare.');
  }
  if (opts.compare && !fs.existsSync(opts.compare)) throw new Error(`File not found: ${opts.compare}`);
  const ext = extOf(file);
  if (!ALL_EXTS.has(ext)) {
    throw new Error(`Unsupported file extension ".${ext}". Supported: ${[...ALL_EXTS].join(', ')}`);
  }

  const result = ext === 'svg'
    ? await runSvgAction(cmd, file, opts)
    : await runCadSession(cmd, file, opts);
  const { report, outPath, pictures = null, views, outputSize = null, resolvedAngle = null, warnings = [] } = result as any;
  const validation = cmd === 'validate' ? runValidation(report, opts) : null;

  if (opts.json) {
    console.log(JSON.stringify({
      ok: validation ? validation.ok : true,
      command: cmd,
      file,
      output: outPath,
      ...(pictures ? { pictures } : {}),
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
    if (pictures) for (const p of pictures) console.log(`image: ${p.output} (${p.width}×${p.height}, ${p.view})`);
    else if (outPath) console.log(`${report.motion ? (/\.(glb|json)$/i.test(outPath) ? 'motion file' : 'video') : /\.pdf$/i.test(outPath) ? 'PDF' : 'image'}: ${outPath}${outputSize ? ` (${outputSize.width}×${outputSize.height}${outputSize.cropped ? ', cropped' : ''})` : ''}`);
    if (resolvedAngle) console.log(`view: auto (yaw ${resolvedAngle.yawDeg}°, pitch ${resolvedAngle.pitchDeg}°)`);
    console.log(`${report.format} (${report.mode.toUpperCase()}) · ${dim} · ${report.parts.length} ${report.mode === '2d' ? 'layer(s)' : 'part(s)'}`);
    if (report.meshHealth && report.meshHealth.triangles) {
      const m = report.meshHealth;
      const status = m.watertight ? 'watertight' : `open=${m.openBoundaryEdges}, non-manifold=${m.nonManifoldEdges}`;
      console.log(`mesh: ${m.triangles} tris · ${status} · area=${m.surfaceArea}${m.volume != null ? ` · volume=${m.volume}` : ''}${m.degenerateTriangles ? ` · degenerate=${m.degenerateTriangles}` : ''}`);
    }
    if (report.motion) console.log(`motion: ${report.motion.clip} · ${report.motion.seconds} s${report.motion.frames ? ` · ${report.motion.frames} frames · ${report.motion.fps} fps` : ''}${report.motion.clips.length > 1 ? ` · clips: ${report.motion.clips.join(', ')}` : ''}`);
    if (report.meshHealth?.brokenBodies) for (const b of report.meshHealth.brokenBodies.slice(0, 5)) console.log(`  ${b.name}: ${b.open} open, ${b.nonManifold} non-manifold`);
    if (report.summary?.mass) {
      const m = report.summary.mass;
      console.log(`mass: ${(m.grams / 1000).toFixed(3)} kg${m.centerOfMass ? ` · centre of mass ${m.centerOfMass.join(', ')} ${report.unit}` : ''}`);
      if (m.unweighed) console.log(`  no density for: ${m.unweighed.join(', ')} (left out, so no centre of mass)`);
      if (m.unusedRules) console.log(`  matched no part: ${m.unusedRules.join(', ')}`);
    }
    if (report.note) console.log(`note: ${report.note}`);
    if (report.profile) console.log(`profile: ${report.profile} · ${report.renderMode}`);
    if (report.summary?.machine) {
      const s = report.summary;
      console.log(`program: ${s.machine} · ${s.slicerTime || `≈ ${s.time}`} · ${s.moves} moves${s.layers ? ` · ${s.layers} layers · ${s.filamentM} m · ${s.grams} g` : ''}${s.stock ? ` · block ${s.stock.min.map((v, i) => Number((s.stock.max[i] - v).toFixed(2))).join(' × ')} mm${s.stock.estimated ? ' (estimated)' : ''}` : ''}`);
      for (const o of (s.operations || []).slice(0, 20)) console.log(`  line ${o.line}: ${o.name}${o.tool ? ` · T${o.tool}` : ''} · ${o.seconds} s`);
      if (!validation) for (const f of s.findings) console.log(`${f.level}: ${f.line ? `line ${f.line}: ` : ''}${f.text}${f.count > 1 ? ` (${f.count}×)` : ''}`);
    }
    for (const key of ['check', 'compare']) {
      if (!report[key]) continue;
      const { kind, legend, ...stats } = report[key];
      if (kind === 'clearance') { for (const line of clearanceLines(stats)) console.log(line); continue; }
      console.log(`${key}: ${kind} · ${Object.entries(stats).filter(([, v]) => v !== undefined && typeof v !== 'object').map(([k, v]) => `${k}=${typeof v === 'number' ? Number(v.toFixed(3)) : v}`).join(' · ')}`);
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

if (require.main === module || require.main?.filename === __filename) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
}
