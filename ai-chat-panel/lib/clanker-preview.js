'use strict';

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

const LAUNCHER = 'clanker-preview.js';
const MEDIA_DIR = path.resolve(__dirname, '..', 'media');
const CAD_3D_EXTS = new Set(['stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'off', 'amf']);
const GERBER_EXTS = new Set(['gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr']);
const EXCELLON_EXTS = new Set(['drl', 'xln']);
const CPL_EXTS = new Set(['pos']);
const CAD_2D_EXTS = new Set(['dxf', 'dwg', ...GERBER_EXTS, ...EXCELLON_EXTS, ...CPL_EXTS]);
const ALL_EXTS = new Set([...CAD_3D_EXTS, ...CAD_2D_EXTS, 'svg']);
const PRESET_VIEWS = new Set(['iso', 'front', 'back', 'top', 'bottom', 'right', 'left']);
const RENDER_MODES = new Set(['studio', 'clay', 'xray', 'wireframe', 'hairline']);

const homeDir = () => process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
const extOf = (file) => path.extname(String(file || '')).replace(/^\./, '').toLowerCase();
const slug = (text) => String(text || 'preview').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'preview';

/** Publishes a fixed-path launcher at ~/.clanker/clanker-preview.js so agents can invoke it from any project. */
function publish({ home = homeDir(), script = __filename } = {}) {
  fs.mkdirSync(home, { recursive: true });
  const target = fs.realpathSync(script);
  const launcher = [
    '// Written by Clanker Controller; it rewrites this file at every start. Run with: node <this file> <command>',
    "'use strict';",
    `const target = ${JSON.stringify(target)};`,
    'let cli;',
    "try { cli = require(target); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; console.error(`Clanker Controller is not at ${target} any more. Open the IDE once so it rewrites this file.`); process.exit(3); }",
    'cli.main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error?.message || String(error)); process.exitCode = 1; });',
    '',
  ].join('\n');
  const file = path.join(home, LAUNCHER);
  try { if (fs.readFileSync(file, 'utf8') === launcher) return file; } catch { /* new file */ }
  fs.writeFileSync(file, launcher, 'utf8');
  return file;
}

/** Reads the user's preferred CAD up-axis from clanker-settings.json if present. */
function readDefaultUpAxis() {
  const candidates = [
    process.env.CLANKER_SETTINGS_FILE,
    path.join(os.homedir(), '.config', 'Code', 'User', 'globalStorage', 'clanker-controller-data', 'session', 'clanker-settings.json'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'Code', 'User', 'globalStorage', 'clanker-controller-data', 'session', 'clanker-settings.json'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'clanker-controller-data', 'session', 'clanker-settings.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const axis = String(parsed?.['aiChatPanel.cadUpAxis'] || '').toLowerCase();
      if (axis === 'x' || axis === 'y' || axis === 'z') return axis;
    } catch { /* ignore missing/unreadable settings */ }
  }
  return 'z';
}

function loadPlaywright() {
  const roots = [
    path.resolve(__dirname, '..', '..', 'node_modules', 'playwright'),
    path.resolve(__dirname, '..', 'node_modules', 'playwright'),
    'playwright',
    path.resolve(__dirname, '..', '..', 'node_modules', 'playwright-core'),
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

function parseSize(spec, fallbackW, fallbackH) {
  if (!spec) return { w: fallbackW, h: fallbackH };
  const m = /^(\d+)\s*[x×,]\s*(\d+)$/i.exec(String(spec).trim());
  if (!m) throw new Error(`Invalid --size "${spec}". Use WxH, e.g. 1280x800.`);
  return {
    w: Math.max(200, Math.min(4096, Number(m[1]))),
    h: Math.max(150, Math.min(4096, Number(m[2]))),
  };
}

function parseSection(spec) {
  if (!spec) return null;
  const parts = String(spec).trim().toLowerCase().split(':');
  const axis = parts[0];
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new Error(`Invalid --section "${spec}". Use x|y|z[:0..1][:flip], e.g. y:0.5 or z:0.5:flip.`);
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
    explode: null,
    only: null,
    hide: null,
    size: null,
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
    if (a === '--out' || a === '-o') { opts.out = take(i++, a); continue; }
    if (a === '--view' || a === '-v') { opts.view = take(i++, a).toLowerCase(); continue; }
    if (a === '--views') { opts.views = take(i++, a).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean); continue; }
    if (a === '--yaw') { opts.yaw = Number(take(i++, a)); continue; }
    if (a === '--pitch') { opts.pitch = Number(take(i++, a)); continue; }
    if (a === '--mode' || a === '-m') { opts.mode = take(i++, a).toLowerCase(); continue; }
    if (a === '--theme' || a === '-t') { opts.theme = take(i++, a).toLowerCase(); continue; }
    if (a === '--up') { opts.up = take(i++, a).toLowerCase(); continue; }
    if (a === '--section') { opts.section = parseSection(take(i++, a)); continue; }
    if (a === '--explode') { opts.explode = Number(take(i++, a)); continue; }
    if (a === '--only') { opts.only = take(i++, a).split(',').map((s) => s.trim()).filter(Boolean); continue; }
    if (a === '--hide') { opts.hide = take(i++, a).split(',').map((s) => s.trim()).filter(Boolean); continue; }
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

async function runSvgAction(cmd, file, opts) {
  const svgText = fs.readFileSync(file, 'utf8');
  const { w, h } = parseSize(opts.size, 1280, 800);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: Math.min(w, 1280), height: Math.min(h, 800) }, deviceScaleFactor: 1 });
    const bg = opts.theme === 'dark' ? '#14171c' : '#f8f9fb';
    const wantPng = cmd === 'render' || cmd === 'sheet' || Boolean(opts.screenshot || opts.sheet);
    await page.setContent(`<!doctype html><html><body style="margin:0;width:100vw;height:100vh;display:grid;place-items:center;background:${bg};overflow:hidden"><div id="wrap" style="width:92vw;height:92vh;display:grid;place-items:center">${svgText}</div></body></html>`, { waitUntil: 'load' });
    const { info, dataUrl } = await page.evaluate(async ({ svgText, w, h, bg, wantPng }) => {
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
          const pad = Math.round(Math.min(w, h) * 0.05);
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
    }, { svgText, w, h, bg, wantPng });
    if (!info) throw new Error('File does not contain a valid <svg> root element.');
    let outPath = null;
    if (wantPng && dataUrl) {
      outPath = path.resolve(opts.out || opts.screenshot || opts.sheet || defaultOutPath(file, 'svg'));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
    }
    return { report: info, outPath, views: outPath ? ['2d'] : [] };
  } finally {
    await browser.close();
  }
}

async function runCadSession(cmd, file, opts) {
  const { servePath, formatOverride, cleanup } = maybeConvertDwg(file);
  const upAxis = opts.up || readDefaultUpAxis();
  const mode = RENDER_MODES.has(opts.mode) ? opts.mode : 'studio';
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const fileName = path.basename(file);
  const fileBytes = fs.readFileSync(servePath);
  const browser = await launchBrowser();
  try {
    const { w, h } = parseSize(opts.size, cmd === 'sheet' ? 1400 : 1280, cmd === 'sheet' ? 920 : 800);
    const page = await browser.newPage({ viewport: { width: Math.min(w, 1280), height: Math.min(h, 800) }, deviceScaleFactor: 1 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const origin = 'http://127.0.0.1';
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: STANDALONE_HTML });
      if (pathname === '/file') return route.fulfill({ contentType: 'application/octet-stream', body: fileBytes });
      if (pathname.startsWith('/media/')) {
        const rel = pathname.slice('/media/'.length);
        const resolved = path.resolve(MEDIA_DIR, rel);
        if (!resolved.startsWith(MEDIA_DIR + path.sep) || !fs.existsSync(resolved)) return route.fulfill({ status: 404 });
        return route.fulfill({ contentType: mimeFor(resolved), body: fs.readFileSync(resolved) });
      }
      return route.fulfill({ status: 404 });
    });
    await page.goto(`${origin}/`, { waitUntil: 'load' });
    await page.evaluate(({ theme, upAxis }) => {
      document.body.classList.toggle('vscode-light', theme === 'light');
      document.body.classList.toggle('vscode-dark', theme === 'dark');
      window.CAD_UP_AXIS = upAxis;
    }, { theme, upAxis });

    // Load the CAD scene through Clanker's exact cad-viewer.js + cad-parsers.js + OCCT WASM worker.
    const report = await page.evaluate(async ({ fileName, formatOverride, size, upAxis, mode, only, hide, section, explode }) => {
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
      vp.setUpAxis(upAxis);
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
      if (scene.mode === '3d' && section) {
        const axIdx = { x: 0, y: 1, z: 2 }[section.axis];
        const min = scene.bounds.min[axIdx];
        const max = scene.bounds.max[axIdx];
        const offset = section.absolute != null ? section.absolute : (min + (max - min) * section.frac);
        vp.setSection(true, { axis: section.axis, offset, sign: section.sign });
      }
      if (scene.mode === '3d' && Number.isFinite(explode) && explode > 0) {
        vp.setExplode(true, { amount: explode, instant: true });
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
        note: scene.note || null,
        bounds: {
          min: scene.bounds.min.map((n) => round(n, 3)),
          max: scene.bounds.max.map((n) => round(n, 3)),
          size: scene.bounds.size.map((n) => round(n, 3)),
          center: scene.bounds.center.map((n) => round(n, 3)),
        },
        stats: scene.stats || {},
        meshHealth,
        parts,
      };
    }, {
      fileName,
      formatOverride,
      size: fileBytes.length,
      upAxis,
      mode,
      only: opts.only,
      hide: opts.hide,
      section: opts.section,
      explode: opts.explode,
    });

    const captureSingle = async (viewSpec, capW, capH) => {
      return page.evaluate(async ({ viewSpec, capW, capH }) => {
        const vp = window.__vp;
        const scene = window.__scene;
        if (scene.mode === '3d') {
          if (typeof viewSpec === 'string') vp.animateView(viewSpec);
          else if (viewSpec && typeof viewSpec === 'object') vp.animateView(viewSpec);
        }
        const shot = await vp.captureView(capW, capH);
        if (!shot?.dataUrl) throw new Error('Could not capture viewport image.');
        return shot.dataUrl;
      }, { viewSpec, capW, capH });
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
        tiles.push({ label: v.toUpperCase(), dataUrl: await captureSingle(v, tileW, tileH) });
      }
      const sheetDataUrl = await page.evaluate(async ({ tiles, cols, rows, tileW, tileH, headerH, gap, pad, theme, report, mode }) => {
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
        return canvas.toDataURL('image/png');
      }, { tiles, cols, rows, tileW, tileH, headerH, gap, pad, theme, report, mode });
      writeDataUrl(sheetDataUrl, outFile);
      return viewList;
    };

    let outPath = null;
    let renderedViews = [];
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
      const dataUrl = await captureSingle(viewSpec, w, h);
      writeDataUrl(dataUrl, outPath);
      renderedViews = [tag];
    }
    if (cmd === 'sheet' || opts.sheet) {
      outPath = path.resolve(opts.out || opts.sheet || defaultOutPath(file, 'sheet'));
      renderedViews = await renderSheet(outPath);
    }
    return { report, outPath, views: renderedViews };
  } finally {
    await browser.close();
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
    '  node ~/.clanker/clanker-preview.js render <file> [options]     Render a single crisp PNG screenshot',
    '  node ~/.clanker/clanker-preview.js sheet  <file> [options]     Render a labeled 2x2 multi-angle contact sheet',
    '  node ~/.clanker/clanker-preview.js inspect <file> [--json]     Inspect bounds, parts/layers, volume, and mesh health',
    '  node ~/.clanker/clanker-preview.js validate <file> [checks]    Validate geometry & dimensions (exits 0/1)',
    '  node ~/.clanker/clanker-preview.js formats                     List supported 2D & 3D extensions',
    '',
    'Shorthand: `node ~/.clanker/clanker-preview.js <file>` runs `render`.',
    '',
    'Render / Sheet options:',
    '  --out <path.png>                Output PNG path (default: _work/clanker/previews/<name>-<view>.png)',
    '  --view iso|front|back|top|bottom|right|left   Camera preset (3D)',
    '  --views iso,front,top,right     Comma-separated views for `sheet`',
    '  --yaw <deg> --pitch <deg>       Custom 3D camera angles in degrees',
    '  --mode studio|clay|xray|wireframe|hairline    3D shading mode (default: studio)',
    '  --theme light|dark              Background theme (default: light)',
    '  --up x|y|z                      Model up-axis (default: cadUpAxis setting or z)',
    '  --section x|y|z[:0..1][:flip]   Cross-section slice (e.g. y:0.5 or z:12mm:flip)',
    '  --explode <0..1.5>              Explode multi-part 3D assembly (e.g. 0.6)',
    '  --only <a,b> / --hide <a,b>     Filter parts or 2D layers by name or index',
    '  --size <WxH>                    Output pixels (default: 1280x800 render, 1400x920 sheet)',
    '  --json                          Print machine-readable JSON summary',
    '',
    'Validation flags (for `validate`):',
    '  --require-watertight            Fail if mesh has open boundary or non-manifold edges',
    '  --expect-size <WxDxH | WxH>     Assert bounding-box dimensions',
    '  --tolerance <num>               Allowed dimension delta (default: 0.5)',
    '  --min-parts <N> --max-parts <N> Assert part/layer count',
    '  --max-degenerate <N>            Fail if degenerate triangles exceed N',
    '  --screenshot <path.png>         Also save a single render while validating',
    '  --sheet <path.png>              Also save a multi-view contact sheet while validating',
  ].join('\n'));
}

async function main(argv) {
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
  const { report, outPath, views } = result;
  const validation = cmd === 'validate' ? runValidation(report, opts) : null;

  if (opts.json) {
    console.log(JSON.stringify({
      ok: validation ? validation.ok : true,
      command: cmd,
      file,
      output: outPath,
      views,
      ...report,
      ...(validation ? { validation } : {}),
    }, null, 2));
  } else {
    const dim = report.mode === '2d'
      ? `${report.bounds.size[0]} × ${report.bounds.size[1]} ${report.unit}`
      : `${report.bounds.size[0]} × ${report.bounds.size[1]} × ${report.bounds.size[2]} ${report.unit}`;
    if (outPath) console.log(`image: ${outPath}`);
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
  CAD_3D_EXTS,
  CAD_2D_EXTS,
  ALL_EXTS,
  publish,
  parseArgs,
  parseSection,
  parseExpectedSize,
  runValidation,
  main,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
}
