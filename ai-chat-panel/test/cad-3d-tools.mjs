import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/screenshots', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

// Build an ASCII STL alarm-clock enclosure (120x56x54 mm) with chamfered top-front edge, top snooze bar, and right cylindrical dial knob (Ø 22 mm).
function buildClockStl() {
  const tris = [];
  const pushTri = (a, b, c) => tris.push([a, b, c]);
  const pushQuad = (a, b, c, d) => { pushTri(a, b, c); pushTri(a, c, d); };
  const addBox = (x0, y0, z0, x1, y1, z1) => {
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // top
    pushQuad([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]); // bottom
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]); // front (-Y)
    pushQuad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]); // back (+Y)
    pushQuad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]); // right (+X)
    pushQuad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]); // left (-X)
  };

  // Chamfered enclosure cross-section in (Y, Z), extruded along X in [-60, +60] (width = 120 mm)
  const ch = 6;
  const prof = [
    [-28, 0], [28, 0], [28, 54 - ch], [28 - ch, 54], [-28 + ch, 54], [-28, 54 - ch],
  ];
  const xL = -60, xR = 60;
  for (let i = 0; i < prof.length; i++) {
    const p0 = prof[i], p1 = prof[(i + 1) % prof.length];
    pushQuad([xL, p0[0], p0[1]], [xR, p0[0], p0[1]], [xR, p1[0], p1[1]], [xL, p1[0], p1[1]]);
  }
  // End caps at xL and xR
  for (let i = 1; i + 1 < prof.length; i++) {
    pushTri([xR, prof[0][0], prof[0][1]], [xR, prof[i][0], prof[i][1]], [xR, prof[i + 1][0], prof[i + 1][1]]);
    pushTri([xL, prof[0][0], prof[0][1]], [xL, prof[i + 1][0], prof[i + 1][1]], [xL, prof[i][0], prof[i][1]]);
  }

  // Top snooze button
  addBox(-24, -7, 54, 24, 7, 59);

  // Right cylindrical rotary dial knob (axis along +X, radius 11 mm => Ø 22 mm, x in [60, 74])
  const segs = 24, r = 11, cy = 0, cz = 24, x0 = 60, x1 = 74;
  for (let i = 0; i < segs; i++) {
    const a0 = (Math.PI * 2 * i) / segs, a1 = (Math.PI * 2 * (i + 1)) / segs;
    const y0 = cy + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r;
    const y1 = cy + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1]);
    pushTri([x1, cy, cz], [x1, y0, z0], [x1, y1, z1]);
  }

  // Front circular lens ring / bezel (axis along -Y, radius 13 mm => Ø 26 mm)
  const r2 = 13, bx = 26, bz = 21, yf0 = -28, yf1 = -32;
  for (let i = 0; i < segs; i++) {
    const a0 = (Math.PI * 2 * i) / segs, a1 = (Math.PI * 2 * (i + 1)) / segs;
    const vx0 = bx + Math.cos(a0) * r2, vz0 = bz + Math.sin(a0) * r2;
    const vx1 = bx + Math.cos(a1) * r2, vz1 = bz + Math.sin(a1) * r2;
    pushQuad([vx0, yf0, vz0], [vx1, yf0, vz1], [vx1, yf1, vz1], [vx0, yf1, vz0]);
    pushTri([bx, yf1, bz], [vx0, yf1, vz0], [vx1, yf1, vz1]);
  }

  const lines = ['solid takt_clock'];
  for (const [a, b, c] of tris) {
    lines.push('facet normal 0 0 1', 'outer loop',
      `vertex ${a[0].toFixed(3)} ${a[1].toFixed(3)} ${a[2].toFixed(3)}`,
      `vertex ${b[0].toFixed(3)} ${b[1].toFixed(3)} ${b[2].toFixed(3)}`,
      `vertex ${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`,
      'endloop', 'endfacet');
  }
  lines.push('endsolid takt_clock');
  return lines.join('\n');
}

// STEP block with exact Ø 16 mm bore hole to verify exact B-Rep CAD measurement in browser
const stepHoleSample = `ISO-10303-21;
DATA;
#1 = CARTESIAN_POINT('',(0.,0.,0.)); #2 = CARTESIAN_POINT('',(50.,0.,0.));
#3 = CARTESIAN_POINT('',(50.,40.,0.)); #4 = CARTESIAN_POINT('',(0.,40.,0.));
#5 = CARTESIAN_POINT('',(25.,20.,0.)); #500 = CARTESIAN_POINT('',(25.,20.,18.));
#6 = CARTESIAN_POINT('',(33.,20.,0.)); #7 = CARTESIAN_POINT('',(33.,20.,18.));
#8 = DIRECTION('',(0.,0.,1.)); #9 = DIRECTION('',(1.,0.,0.));
#10 = AXIS2_PLACEMENT_3D('',#5,#8,#9); #100 = AXIS2_PLACEMENT_3D('',#500,#8,#9);
#11 = VERTEX_POINT('',#1); #12 = VERTEX_POINT('',#2); #13 = VERTEX_POINT('',#3); #14 = VERTEX_POINT('',#4);
#15 = VERTEX_POINT('',#6); #16 = VERTEX_POINT('',#7);
#20 = CIRCLE('',#10,8.); #200 = CIRCLE('',#100,8.);
#21 = EDGE_CURVE('',#11,#12,#0,.T.); #22 = EDGE_CURVE('',#12,#13,#0,.T.); #23 = EDGE_CURVE('',#13,#14,#0,.T.); #24 = EDGE_CURVE('',#14,#11,#0,.T.);
#25 = EDGE_CURVE('',#15,#15,#20,.T.); #26 = EDGE_CURVE('',#16,#16,#200,.T.);
#31 = ORIENTED_EDGE('',*,*,#21,.T.); #32 = ORIENTED_EDGE('',*,*,#22,.T.); #33 = ORIENTED_EDGE('',*,*,#23,.T.); #34 = ORIENTED_EDGE('',*,*,#24,.T.);
#35 = ORIENTED_EDGE('',*,*,#25,.T.); #36 = ORIENTED_EDGE('',*,*,#26,.T.);
#40 = EDGE_LOOP('',(#31,#32,#33,#34)); #41 = EDGE_LOOP('',(#35)); #42 = EDGE_LOOP('',(#36));
#50 = FACE_OUTER_BOUND('',#40,.T.); #51 = FACE_BOUND('',#41,.T.); #52 = FACE_OUTER_BOUND('',#42,.T.);
#60 = PLANE('',#10); #61 = CYLINDRICAL_SURFACE('',#10,8.);
#62 = ADVANCED_FACE('Top_Plate',(#50,#51),#60,.T.);
#63 = ADVANCED_FACE('Bore_Wall',(#51,#52),#61,.F.);
#80 = CLOSED_SHELL('',(#62,#63));
#90 = MANIFOLD_SOLID_BREP('Plate_With_Bore',#80);
ENDSEC;
END-ISO-10303-21;`;

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const stlUri = `data:model/stl;base64,${b64(buildClockStl())}`;
const stepUri = `data:model/step;base64,${b64(stepHoleSample)}`;

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 860, height: 1020 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });

  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    const contentType = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') || file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
    return route.fulfill({ contentType, body: fs.readFileSync(file) });
  });

  await page.addInitScript(({ stlUri, stepUri }) => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.sent.push(message);
        if (message.type === 'previewFile') {
          setTimeout(() => {
            const p = String(message.path || '');
            if (/\.stl$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: stlUri, mime: 'model/stl', kind: 'cad', name: 'takt-r1-enclosure.stl', size: 18420 } }));
            else if (/\.step$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: stepUri, mime: 'model/step', kind: 'cad', name: 'bore-plate.step', size: 2240 } }));
          }, 10);
        }
      },
      getState: () => ({}),
      setState() {},
    });
  }, { stlUri, stepUri });

  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: {
      type: 'chatLoaded',
      chat: {
        id: 'cad-tools-demo',
        modelId: 'auto',
        messages: [
          { role: 'user', text: 'Load the enclosure STL and STEP bore plate so I can 3D-paint and measure them.' },
          { role: 'assistant', agent: 'gemini', text: 'Loaded:\n\n- [takt-r1-enclosure.stl](cad/takt-r1-enclosure.stl)\n- [bore-plate.step](cad/bore-plate.step)' },
        ],
      },
    },
  })));

  await page.locator('.chat-media-card.is-cad.is-ready').nth(1).waitFor({ timeout: 5000 });
  await page.waitForTimeout(250);

  // Expand the STL enclosure into the larger full-height stage by resizing its compact stage for crisp visual proof
  const stlCard = page.locator('.chat-media-card.is-cad').nth(0);
  await page.evaluate(() => {
    const tr = document.getElementById('transcript');
    const card = document.querySelector('.chat-media-card.is-cad');
    const st = card?.querySelector('.cad-stage');
    if (st) st.style.height = '380px';
    if (tr && card) tr.scrollTop += card.getBoundingClientRect().top - 56;
  });
  await page.waitForTimeout(160);

  // Switch render mode to Clay (clean light gray Bambu Studio look!)
  await stlCard.locator('.cad-hud-btn[data-action="render-mode"]').click();
  await page.waitForTimeout(100);

  const canvas = stlCard.locator('.cad-canvas');
  // Measure the canvas at every click: the transcript re-anchors its scroll while the card settles, so a box taken once goes stale.
  const pt = async (fx, fy) => { const box = await canvas.boundingBox(); return [box.x + box.width * fx, box.y + box.height * fy]; };

  // 1. Activate Smart Fill -> paint right side face Teal (#1f9d97)
  await stlCard.locator('.cad-tool-btn[data-tool="fill"]').click();
  await stlCard.locator('.cad-swatch[title="teal"]').click();
  const viewport = stlCard.locator('.cad-viewport');
  const previewRegion = () => viewport.evaluate(({ _cadViewport: { state } }) => {
    if (!state.fillPreview) return null;
    return Array.from({ length: state.fillPaint.length / 12 }, (_, tri) => tri)
      .filter(tri => state.fillPreview[tri * 12 + 3] && !state.fillPaint[tri * 12 + 3]);
  });
  const capture = () => viewport.evaluate(async ({ _cadViewport }) => (await _cadViewport.captureView()).dataUrl);
  const before = await canvas.screenshot({ animations: 'disabled' });
  const exportBefore = await capture();
  const [rx, ry] = await pt(0.67, 0.71);
  await page.mouse.move(rx, ry);
  await expectPreview(true);
  const region = await previewRegion();
  assert.ok(region.length > 0, 'hover finds a fill region before the click');
  assert.deepEqual(await viewport.evaluate(el => el._cadViewport.metadata().paintedRegions), []);
  assert.equal(await capture(), exportBefore, 'export omits the hover tint');
  assert.ok(!(await canvas.screenshot({ animations: 'disabled' })).equals(before), 'the viewport visibly tints the hovered region');
  await stlCard.locator('.cad-swatch[title="teal"]').hover();
  await expectPreview(false);
  assert.ok((await canvas.screenshot({ animations: 'disabled' })).equals(before), 'leaving the canvas restores its appearance');
  await page.mouse.move(rx, ry);
  await expectPreview(true);
  await stlCard.locator('.cad-stage').screenshot({ path: path.join(outDir, 'cad-smart-fill-hover.png') });
  await page.mouse.click(rx, ry);
  await expectPreview(false);
  const committed = await viewport.evaluate(({ _cadViewport: { state } }) =>
    Array.from({ length: state.fillPaint.length / 12 }, (_, tri) => tri).filter(tri => state.fillPaint[tri * 12 + 3]));
  assert.deepEqual(committed, region, 'the click commits exactly the previewed triangles');

  async function expectPreview(active) {
    await page.waitForFunction(active => Boolean(document.querySelector('.cad-viewport')._cadViewport.state.fillPreview) === active, active);
  }

  // Smart Fill -> paint top snooze bar Charcoal (#3d434d)
  await stlCard.locator('.cad-swatch[title="charcoal"]').click();
  const [sx, sy] = await pt(0.46, 0.35);
  await page.mouse.click(sx, sy);
  await page.waitForTimeout(100);

  // 2. Activate 3D Brush -> paint "11:33" + corner-wrapping vertical stripe in Yellow (#d8c61c)
  await stlCard.locator('.cad-tool-btn[data-tool="brush"]').click();
  await stlCard.locator('.cad-swatch[title="yellow"]').click();
  const drawStroke = async (pts) => {
    const [x0, y0] = await pt(pts[0][0], pts[0][1]);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i < pts.length; i++) {
      const [xi, yi] = await pt(pts[i][0], pts[i][1]);
      await page.mouse.move(xi, yi, { steps: 6 });
    }
    await page.mouse.up();
  };
  await drawStroke([[0.27, 0.52], [0.30, 0.45], [0.30, 0.62]]);
  await drawStroke([[0.33, 0.54], [0.36, 0.47], [0.36, 0.64]]);
  await drawStroke([[0.39, 0.54], [0.392, 0.545]]);
  await drawStroke([[0.39, 0.61], [0.392, 0.615]]);
  await drawStroke([[0.415, 0.51], [0.445, 0.53], [0.422, 0.575], [0.45, 0.615], [0.415, 0.645]]);
  // Corner-wrapping stripe from front face UP across the chamfer onto the top face
  await drawStroke([[0.50, 0.51], [0.515, 0.44], [0.53, 0.38], [0.545, 0.33]]);
  await page.waitForTimeout(120);

  // 3. Activate Measure tool -> measure cylindrical knob diameter (Ø 22 mm) + Center-Center distance
  await stlCard.locator('.cad-tool-btn[data-tool="measure"]').click();
  await page.waitForTimeout(80);
  const [kx, ky] = await pt(0.80, 0.62); // the knob's curved side
  await page.mouse.click(kx, ky);
  await page.waitForTimeout(120);
  const [fx1, fy1] = await pt(0.54, 0.62);
  await page.mouse.click(fx1, fy1);
  await page.waitForTimeout(120);

  const metaAfter = await stlCard.evaluate((c) => c.querySelector('.cad-viewport')._cadViewport.metadata());
  assert.ok(metaAfter.paintedRegions.filter((p) => p.tool === 'fill').length >= 2, `expected >= 2 Smart Fill regions, got ${JSON.stringify(metaAfter.paintedRegions)}`);
  assert.ok(metaAfter.paintedRegions.filter((p) => p.tool === 'brush').length >= 5, `expected >= 5 3D brush strokes`);
  assert.ok(metaAfter.measurements.length >= 1, `expected at least 1 3D measurement`);
  const diamM = metaAfter.measurements.find((m) => m.kind === 'diameter');
  assert.ok(diamM && Math.abs(diamM.value - 22) < 1.0, `expected detected STL cylinder Ø ~22mm, got ${JSON.stringify(metaAfter.measurements)}`);

  // Verify Attach 3D view sends saveMarkup with 3D paint & measurement metadata directly to host
  await stlCard.locator('.cad-attach-btn').click();
  await page.waitForTimeout(100);
  const attachMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'saveMarkup'));
  assert.ok(attachMsg && attachMsg.data.startsWith('data:image/png;base64,'), 'Attach 3D view sent flattened PNG');
  assert.ok(attachMsg.cad?.measurements?.length >= 1, 'Attach 3D view included 3D measurements');
  assert.ok(attachMsg.cad?.paintedRegions?.length >= 6, 'Attach 3D view included 3D painted regions');

  // Capture tightly cropped screenshot of the 3D painted + measured enclosure card
  const cBox = await stlCard.boundingBox();
  await page.screenshot({
    path: path.join(outDir, 'cad-3d-paint-measure.png'),
    clip: { x: Math.max(0, Math.floor(cBox.x - 4)), y: Math.max(0, Math.floor(cBox.y - 4)), width: Math.ceil(cBox.width + 8), height: Math.ceil(cBox.height + 8) },
  });

  // Verify exact STEP B-Rep bore hole Ø 16 mm measurement via the internal feature analyzer on the 2nd card
  const stepCard = page.locator('.chat-media-card.is-cad').nth(1);
  const stepDiam = await stepCard.evaluate((card) => {
    const vp = card.querySelector('.cad-viewport')._cadViewport;
    return vp.ready.then((scene) => {
      const cyl = scene.cadFeatures.faces.find((f) => f.kind === 'cylinder');
      return cyl ? { diameter: cyl.diameter, isHole: cyl.isHole, exact: cyl.exact } : null;
    });
  });
  assert.deepEqual(stepDiam, { diameter: 16, isHole: true, exact: true }, 'STEP B-Rep bore hole has exact Ø 16mm metadata');

  // Verify Ctrl+Z / Ctrl+Shift+Z across Measure, 3D Brush, Smart Fill, and focus isolation from #promptInput.
  const stlStats = () => viewport.evaluate(({ _cadViewport: { state } }) => ({
    strokes: state.brushStrokes.length,
    fills: state.filledFaces.length,
    measurements: state.measurements.length,
    pickA: Boolean(state.measurePickA),
    undoLen: state.undoStack.length,
    redoLen: state.redoStack.length,
  }));
  const beforeUndo = await stlStats();
  assert.ok(beforeUndo.measurements >= 1 && beforeUndo.strokes >= 5 && beforeUndo.fills >= 2);
  // 1. Ctrl+Z in composer (after Attach 3D view focused #promptInput) must NOT undo CAD actions.
  await page.locator('#promptInput').fill('keep my 3D annotations');
  await page.keyboard.press('Control+z');
  const afterInputUndo = await stlStats();
  assert.equal(afterInputUndo.measurements, beforeUndo.measurements, 'Ctrl+Z in composer must not undo CAD actions');
  // 2. Focus back on the CAD viewer: Ctrl+Z undoes the latest measure action, Ctrl+Shift+Z redoes it.
  await stlCard.locator('.cad-tool-btn[data-tool="measure"]').click();
  await page.keyboard.press('Control+z');
  const afterMeasureUndo = await stlStats();
  assert.ok(afterMeasureUndo.measurements < beforeUndo.measurements || afterMeasureUndo.pickA !== beforeUndo.pickA, 'Ctrl+Z undid the latest measure action');
  await page.keyboard.press('Control+Shift+z');
  const afterMeasureRedo = await stlStats();
  assert.equal(afterMeasureRedo.measurements, beforeUndo.measurements, 'Ctrl+Shift+Z redid the measure action');
  // 3. Painting on the CAD canvas while #promptInput was focused moves focus so Ctrl+Z immediately undoes the brush stroke.
  await stlCard.locator('.cad-tool-btn[data-tool="brush"]').click();
  await page.locator('#promptInput').focus();
  await drawStroke([[0.25, 0.48], [0.28, 0.56]]);
  const afterExtraStroke = await stlStats();
  assert.equal(afterExtraStroke.strokes, beforeUndo.strokes + 1, 'extra brush stroke added');
  await page.keyboard.press('Control+z');
  const afterBrushUndo = await stlStats();
  assert.equal(afterBrushUndo.strokes, beforeUndo.strokes, 'Ctrl+Z immediately undoes the 3D brush stroke even if composer held focus before painting');
  // 4. Smart Fill undo via Ctrl+Z.
  await stlCard.locator('.cad-tool-btn[data-tool="fill"]').click();
  await stlCard.locator('.cad-swatch[title="yellow"]').click();
  await page.mouse.click(rx, ry);
  const afterExtraFill = await stlStats();
  assert.equal(afterExtraFill.fills, beforeUndo.fills + 1, 'extra smart fill added');
  await page.keyboard.press('Control+z');
  const afterFillUndo = await stlStats();
  assert.equal(afterFillUndo.fills, beforeUndo.fills, 'Ctrl+Z immediately undoes 3D smart fill');

  assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
  console.log('cad-3d-tools ok:', {
    stlPaintedRegions: metaAfter.paintedRegions.length,
    stlMeasurements: metaAfter.measurements.map((m) => `${m.label} ${m.text}`),
    stepBore: stepDiam,
  });
} finally {
  await browser.close();
}
