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
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review/cad-viewer', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

// Multi-part OBJ enclosure (Housing + Bezel + Dial Knob)
function boxObj(name, x0, y0, z0, x1, y1, z1, offset) {
  const verts = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ].map(([x, y, z]) => `v ${x} ${y} ${z}`).join('\n');
  const o = offset;
  const faces = [
    [1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 8, 4], [4, 8, 5, 1],
  ].map((f) => `f ${f.map((n) => n + o).join(' ')}`).join('\n');
  return `o ${name}\n${verts}\n${faces}`;
}
const objSample = [
  boxObj('Housing_Body', -32, -20, 0, 32, 20, 28, 0),
  boxObj('Top_Bezel', -30, -18, 28, 30, 18, 33, 8),
  boxObj('Snooze_Knob', -9, -9, 33, 9, 9, 41, 16),
  boxObj('Speaker_Rib', -24, 18, 6, 24, 23, 22, 24),
].join('\n');

// Rich 2D DXF panel layout with multiple named layers
const dxfSample = [
  '0', 'SECTION', '2', 'TABLES',
  '0', 'LAYER', '2', 'BOARD_OUTLINE', '62', '4',
  '0', 'LAYER', '2', 'MOUNT_HOLES', '62', '1',
  '0', 'LAYER', '2', 'DISPLAY_CUTOUT', '62', '2',
  '0', 'LAYER', '2', 'DIMENSIONS', '62', '3',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'BOARD_OUTLINE', '70', '1', '10', '0', '20', '0', '10', '120', '20', '0', '10', '120', '20', '68', '10', '0', '20', '68',
  '0', 'LWPOLYLINE', '8', 'DISPLAY_CUTOUT', '70', '1', '10', '22', '20', '18', '10', '98', '20', '18', '10', '98', '20', '52', '10', '22', '20', '52',
  '0', 'CIRCLE', '8', 'MOUNT_HOLES', '10', '10', '20', '10', '40', '3.5',
  '0', 'CIRCLE', '8', 'MOUNT_HOLES', '10', '110', '20', '10', '40', '3.5',
  '0', 'CIRCLE', '8', 'MOUNT_HOLES', '10', '10', '20', '58', '40', '3.5',
  '0', 'CIRCLE', '8', 'MOUNT_HOLES', '10', '110', '20', '58', '40', '3.5',
  '0', 'LINE', '8', 'DIMENSIONS', '10', '0', '20', '-8', '11', '120', '21', '-8',
  '0', 'TEXT', '8', 'DIMENSIONS', '10', '46', '20', '-14', '40', '3', '1', '120.0 mm',
  '0', 'TEXT', '8', 'DISPLAY_CUTOUT', '10', '42', '20', '34', '40', '3', '1', 'OLED 76x34',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

const stepSample = `ISO-10303-21;
HEADER;
FILE_NAME('bracket.step','2026-11-28',(''),(''),'','','');
ENDSEC;
DATA;
#1 = CARTESIAN_POINT('',(0.,0.,0.));
#2 = CARTESIAN_POINT('',(36.,0.,0.));
#3 = CARTESIAN_POINT('',(36.,24.,0.));
#4 = CARTESIAN_POINT('',(0.,24.,0.));
#5 = CARTESIAN_POINT('',(0.,0.,12.));
#6 = CARTESIAN_POINT('',(36.,0.,12.));
#7 = CARTESIAN_POINT('',(36.,24.,12.));
#8 = CARTESIAN_POINT('',(0.,24.,12.));
#11 = VERTEX_POINT('',#1); #12 = VERTEX_POINT('',#2); #13 = VERTEX_POINT('',#3); #14 = VERTEX_POINT('',#4);
#15 = VERTEX_POINT('',#5); #16 = VERTEX_POINT('',#6); #17 = VERTEX_POINT('',#7); #18 = VERTEX_POINT('',#8);
#21 = EDGE_CURVE('',#11,#12,#0,.T.); #22 = EDGE_CURVE('',#12,#13,#0,.T.); #23 = EDGE_CURVE('',#13,#14,#0,.T.); #24 = EDGE_CURVE('',#14,#11,#0,.T.);
#25 = EDGE_CURVE('',#15,#16,#0,.T.); #26 = EDGE_CURVE('',#16,#17,#0,.T.); #27 = EDGE_CURVE('',#17,#18,#0,.T.); #28 = EDGE_CURVE('',#18,#15,#0,.T.);
#31 = ORIENTED_EDGE('',*,*,#21,.T.); #32 = ORIENTED_EDGE('',*,*,#22,.T.); #33 = ORIENTED_EDGE('',*,*,#23,.T.); #34 = ORIENTED_EDGE('',*,*,#24,.T.);
#35 = ORIENTED_EDGE('',*,*,#25,.T.); #36 = ORIENTED_EDGE('',*,*,#26,.T.); #37 = ORIENTED_EDGE('',*,*,#27,.T.); #38 = ORIENTED_EDGE('',*,*,#28,.T.);
#41 = EDGE_LOOP('',(#31,#32,#33,#34)); #42 = EDGE_LOOP('',(#35,#36,#37,#38));
#51 = FACE_OUTER_BOUND('',#41,.T.); #52 = FACE_OUTER_BOUND('',#42,.T.);
#61 = ADVANCED_FACE('Base_Flange',(#51),#0,.T.);
#62 = ADVANCED_FACE('Top_Flange',(#52),#0,.T.);
#70 = CLOSED_SHELL('',(#61,#62));
#80 = MANIFOLD_SOLID_BREP('Mount_Bracket',#70);
ENDSEC;
END-ISO-10303-21;`;

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const objUri = `data:model/obj;base64,${b64(objSample)}`;
const dxfUri = `data:image/vnd.dxf;base64,${b64(dxfSample)}`;
const stepUri = `data:model/step;base64,${b64(stepSample)}`;
const pcbDxfPath = path.resolve(fileURLToPath(new URL('../../tools/ui-atlas/assets/takt-r1-pcb.dxf', import.meta.url)));
const pcbDxfBytes = fs.readFileSync(pcbDxfPath);
const pcbDxfUri = `data:image/vnd.dxf;base64,${pcbDxfBytes.toString('base64')}`;
const gerberSample = [
  '%TF.FileFunction,Copper,L1,Top*%',
  '%FSLAX46Y46*%', '%MOMM*%', '%LPD*%',
  '%TA.AperFunction,SMDPad,CuDef*%', '%ADD10R,1.600000X0.900000*%', '%TD*%',
  '%TA.AperFunction,ViaPad*%', '%ADD11C,0.700000X0.300000*%', '%TD*%',
  '%TA.AperFunction,Conductor*%', '%ADD12C,0.350000*%', '%TD*%',
  'G36*X0Y0D02*G01*X36000000Y0D01*X36000000Y18000000D01*X0Y18000000D01*X0Y0D01*G37*',
  'D10*X6000000Y9000000D03*X30000000Y9000000D03*',
  'D11*X18000000Y9000000D03*',
  'D12*X6000000Y9000000D02*G01*X18000000Y9000000D01*X30000000Y9000000D01*',
  'M02*',
].join('\n');
const drillSample = [
  'M48', 'FMAT,2', 'METRIC',
  '; #@! TA.AperFunction,Plated,PTH,ViaDrill', 'T1C0.300',
  '; #@! TA.AperFunction,NonPlated,NPTH,ComponentDrill', 'T2C3.000', '%',
  'G90', 'T1', 'X10.0Y5.0', 'X20.0Y5.0', 'T2', 'X4.0Y4.0', 'X32.0Y14.0', 'M30',
].join('\n');
const posSample = [
  '## Unit = mm, Angle = deg.',
  '# Ref Val Package PosX PosY Rot Side',
  'U1 ESP32 ESP32-S3-WROOM-1 14.0 -12.0 0.0 top',
  'R1 10k R_0603 32.0 -10.0 90.0 top',
  'C1 100nF C_0603 32.0 -15.0 180.0 bottom',
].join('\n');
const gerberUri = `data:application/vnd.gerber;base64,${b64(gerberSample)}`;
const drillUri = `data:application/x-excellon;base64,${b64(drillSample)}`;
const posUri = `data:application/x-pick-and-place;base64,${b64(posSample)}`;

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 820, height: 1140 }, deviceScaleFactor: 2 });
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

  await page.addInitScript(({ objUri, dxfUri, stepUri, pcbDxfUri, pcbDxfSize, gerberUri, drillUri, posUri }) => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.sent.push(message);
        if (message.type === 'previewFile') {
          setTimeout(() => {
            const p = String(message.path || '');
            const unique = /part\d/.test(p) ? p : '';
            if (/\.obj$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: objUri, mime: 'model/obj', kind: 'cad', name: p.split('/').pop(), size: 2480, hash: unique || 'objhash123456789' } }));
            else if (/takt-r1-pcb\.dxf$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: pcbDxfUri, mime: 'image/vnd.dxf', kind: 'cad', name: 'takt-r1-pcb.dxf', size: pcbDxfSize, hash: 'pcbdxfhash12345' } }));
            else if (/\.dxf$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: dxfUri, mime: 'image/vnd.dxf', kind: 'cad', name: p.split('/').pop(), size: 1620, hash: unique || 'dxfhash123456789' } }));
            else if (/\.gtl$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: gerberUri, mime: 'application/vnd.gerber', kind: 'cad', name: p.split('/').pop(), size: 512, hash: 'gerberhash12345' } }));
            else if (/\.drl$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: drillUri, mime: 'application/x-excellon', kind: 'cad', name: p.split('/').pop(), size: 256, hash: 'drillhash12345' } }));
            else if (/\.pos$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: posUri, mime: 'application/x-pick-and-place', kind: 'cad', name: p.split('/').pop(), size: 256, hash: 'poshash12345' } }));
            else if (/\.step$/i.test(p)) window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: stepUri, mime: 'model/step', kind: 'cad', name: p.split('/').pop(), size: 1940, hash: unique || 'stphash123456789' } }));
            else window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, error: 'Not found' } }));
          }, 10);
        }
      },
      getState: () => ({}),
      setState() {},
    });
  }, { objUri, dxfUri, stepUri, pcbDxfUri, pcbDxfSize: pcbDxfBytes.length, gerberUri, drillUri, posUri });

  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: {
      type: 'chatLoaded',
      chat: {
        id: 'cad-demo',
        modelId: 'auto',
        messages: [
          { role: 'user', text: 'Render the enclosure OBJ, mounting STEP, and 2D panel DXF so I can inspect and mark up changes.' },
          {
            role: 'assistant',
            agent: 'gemini',
            text: 'Here are the latest CAD exports:\n\n- 3D housing assembly: [enclosure.obj](cad/enclosure.obj) (also referenced at [enclosure.obj](enclosure.obj) and byte-identical copy [enclosure.obj](exports/enclosure.obj))\n- 2D front panel drawing: [front-panel.dxf](cad/front-panel.dxf)\n- Mounting bracket: [bracket.step](cad/bracket.step)',
          },
        ],
      },
    },
  })));

  await page.locator('.chat-media-card.is-cad.is-ready').nth(2).waitFor({ timeout: 5000 });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.chat-media-card.is-cad').count(), 3, 'byte-identical OBJ mentioned 3 times must render only once');

  const objCard = page.locator('.chat-media-card.is-cad').nth(0);
  const dxfCard = page.locator('.chat-media-card.is-cad').nth(1);
  await page.evaluate(() => { document.getElementById('transcript').scrollTop = 70; });
  await page.waitForTimeout(100);
  const objCanvas = objCard.locator('.cad-canvas');

  // Verify uniform icon-only HUD with tooltips and no separate top-left view bar in 3D mode
  const hudCheck = await objCard.evaluate((card) => {
    const btns = [...card.querySelectorAll('.cad-hud-btn')];
    return {
      count: btns.length,
      nonEmptyText: btns.filter((b) => b.textContent.trim().length > 0).map((b) => b.textContent.trim()),
      missingTitle: btns.filter((b) => !b.title?.trim()).length,
      leftHidden: card.querySelector('.cad-hud > .cad-hud-group:first-child')?.hidden === true,
    };
  });
  assert.ok(hudCheck.count >= 6, '3D icon HUD buttons present');
  assert.deepEqual(hudCheck.nonEmptyText, [], 'editing HUD buttons must be icon-only');
  assert.equal(hudCheck.missingTitle, 0, 'every icon HUD button must have a hover tooltip');
  assert.equal(hudCheck.leftHidden, true, 'old top-left Iso/Front/Top/Right bar merged into ViewCube');

  // Verify 1-click download button on CAD attachment card
  await objCard.locator('.chat-media-download').click();
  const dlMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'downloadAttachment'));
  assert.ok(dlMsg && dlMsg.name === 'enclosure.obj', 'CAD card download button triggers downloadAttachment');

  // Verify orbit drag changes rendered canvas pixels
  const canvasScreenshot = (canvas) => canvas.screenshot({ style: '.cad-overlay { visibility: hidden; }' });
  const beforeDrag = await canvasScreenshot(objCanvas);
  const box = await objCanvas.boundingBox();
  assert.ok(box && box.y >= 0, `objCanvas must be in viewport (y=${box?.y})`);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5 - 48, box.y + box.height * 0.5 + 14, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  const afterDrag = await canvasScreenshot(objCanvas);
  assert.ok(!beforeDrag.equals(afterDrag), 'dragging 3D CAD canvas orbits the model');

  // Verify clicking the bottom-left 3D ViewCube snaps the camera view
  const beforeCube = await canvasScreenshot(objCanvas);
  const cubeBox = await objCanvas.boundingBox();
  await page.mouse.click(cubeBox.x + 48, cubeBox.y + cubeBox.height - 48);
  await page.waitForTimeout(650);
  const afterCube = await canvasScreenshot(objCanvas);
  assert.ok(!beforeCube.equals(afterCube), 'clicking 3D ViewCube animates to the clicked view');
  // Snap back to Iso for the visual screenshot
  await objCard.evaluate((card) => card.querySelector('.cad-viewport')._cadViewport.animateView('iso'));
  await page.waitForTimeout(300);

  // Parts are collapsed into an Assembly dropdown by default
  assert.equal(await objCard.locator('.cad-assembly-menu').isVisible(), false, 'assembly menu starts collapsed');
  await objCard.locator('.cad-assembly-btn').click();
  assert.equal(await objCard.locator('.cad-assembly-menu').isVisible(), true, 'clicking Assembly opens parts dropdown');
  await objCard.locator('.cad-part-chip', { hasText: 'Snooze_Knob' }).click();
  await dxfCard.locator('.cad-assembly-btn').click();
  await dxfCard.locator('.cad-part-chip', { hasText: 'DISPLAY_CUTOUT' }).click();
  await dxfCard.locator('.cad-assembly-btn').click();
  await objCard.locator('.cad-assembly-btn').click();
  await page.waitForTimeout(120);
  assert.ok(await objCard.locator('.cad-ask-btn').isVisible(), 'selection action pill visible');
  assert.equal(await objCard.locator('.cad-status').isVisible(), false, 'loading status hidden once rendered');

  // Tightly cropped screenshot showing single deduped card, download button, icon HUD, 3D ViewCube, and open Assembly dropdown
  await page.evaluate(() => {
    const tr = document.getElementById('transcript');
    const card = document.querySelector('.chat-media-card.is-cad');
    if (tr && card) tr.scrollTop += card.getBoundingClientRect().top - 28;
  });
  await page.waitForTimeout(80);
  const objBox = await objCard.boundingBox();
  const dxfBox = await dxfCard.boundingBox();
  const cropTop = Math.max(0, Math.floor(objBox.y - 8));
  const cropBottom = Math.min(1140, Math.ceil(dxfBox.y + dxfBox.height + 8));
  await page.screenshot({
    path: path.join(outDir, 'cad-ui-polish.png'),
    clip: { x: Math.max(0, Math.floor(objBox.x - 8)), y: cropTop, width: Math.ceil(objBox.width + 16), height: Math.ceil(objBox.height + 16) },
  });
  await objCard.locator('.cad-assembly-btn').click();
  await page.screenshot({
    path: path.join(outDir, 'cad-inline-crop.png'),
    clip: { x: Math.max(0, Math.floor(objBox.x - 8)), y: cropTop, width: Math.ceil(objBox.width + 16), height: cropBottom - cropTop },
  });

  // Test Ask about selection -> reply quote in composer
  await objCard.locator('.cad-ask-btn').click();
  assert.match(await page.locator('.reply-strip').textContent(), /Snooze_Knob/);

  // Test Paint -> opens attachmentMarkup on current 3D angle, draws red stroke, attaches with CAD metadata
  await objCard.locator('.cad-hud-btn.is-primary').click();
  await page.locator('.markup-editor.is-open').waitFor({ timeout: 4000 });
  const drawCanvas = page.locator('.markup-stage canvas');
  const dBox = await drawCanvas.boundingBox();
  await page.mouse.move(dBox.x + dBox.width * 0.42, dBox.y + dBox.height * 0.28);
  await page.mouse.down();
  await page.mouse.move(dBox.x + dBox.width * 0.58, dBox.y + dBox.height * 0.42, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  await page.locator('.markup-download').click();
  await page.waitForTimeout(80);
  const markupDl = await page.evaluate(() => window.sent.findLast((m) => m.type === 'downloadAttachment'));
  assert.ok(markupDl?.dataUrl?.startsWith('data:image/png;base64,'), 'picture editor download exports PNG data URL');
  assert.equal(markupDl.name, 'enclosure.png', 'picture editor download uses clean PNG filename');
  assert.equal(await page.locator('.markup-editor.is-open').isVisible(), true, 'downloading from picture editor keeps editor open');
  await page.locator('.markup-bar').screenshot({ path: path.join(outDir, 'markup-toolbar-download.png') });
  await page.screenshot({ path: path.join(outDir, 'cad-paint-markup.png') });

  await page.locator('.markup-done').click();
  await page.waitForTimeout(120);
  const saveMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'saveMarkup'));
  assert.ok(saveMsg, 'saveMarkup sent after painting CAD view');
  assert.ok(saveMsg.data?.startsWith('data:image/png;base64,'), 'flattened PNG sent');
  assert.equal(saveMsg.cad?.format, 'OBJ');
  assert.deepEqual(saveMsg.cad?.selectedParts, ['Snooze_Knob']);
  assert.ok(saveMsg.markup?.items?.length >= 1, 'painted vector stroke saved');

  // Light theme check
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(120);
  await page.screenshot({
    path: path.join(outDir, 'cad-inline-light.png'),
    clip: { x: Math.max(0, Math.floor(objBox.x - 8)), y: cropTop, width: Math.ceil(objBox.width + 16), height: cropBottom - cropTop },
  });

  const manyParts = Array.from({ length: 34 }, (_, i) => boxObj(`Block ${i + 1}`, i * 3, 0, 0, i * 3 + 2, 2, 2, i * 8)).join('\n');
  await page.evaluate(async uri => {
    const viewport = window.cadViewer.createViewport({ uri, name: 'blocks.obj' });
    viewport.element.id = 'large-assembly-test';
    Object.assign(viewport.element.style, { position: 'fixed', inset: '20px 20px auto', zIndex: '2000' });
    document.body.append(viewport.element);
    await viewport.ready;
  }, `data:model/obj;base64,${b64(manyParts)}`);
  const assembly = page.locator('#large-assembly-test');
  const assemblyCanvas = assembly.locator('.cad-canvas');
  async function highlight(part) {
    await assembly.locator('.cad-assembly-btn').click();
    await assembly.getByRole('menuitemcheckbox', { name: part, exact: true }).click();
    await assembly.locator('.cad-assembly-btn').click();
    await page.waitForTimeout(100);
    const image = await canvasScreenshot(assemblyCanvas);
    await assembly.locator('.cad-clear-btn').click();
    return image;
  }
  const block33 = await highlight('Block 33');
  const block34 = await highlight('Block 34');
  assert.ok(!block33.equals(block34), 'different parts above index 31 highlight independently');

  // 3MF (ZIP64 archive, production-extension components) renders in the 3D viewer
  await page.evaluate(async uri => {
    const viewport = window.cadViewer.createViewport({ uri, name: 'frame.3mf' });
    viewport.element.id = 'mf3-test';
    Object.assign(viewport.element.style, { position: 'fixed', inset: '20px 20px auto', zIndex: '2000' });
    document.body.append(viewport.element);
    await viewport.ready;
  }, `data:model/3mf;base64,${require('./sample-3mf.js').sample3mf().toString('base64')}`);
  const mf3 = page.locator('#mf3-test');
  assert.equal(await mf3.locator('.cad-error').count(), 0, '3MF loads without a viewer error');
  assert.match(await mf3.innerText(), /Assembly\s*3/, '3MF shows its three component instances');
  await mf3.screenshot({ path: path.join(outDir, 'cad-3mf.png') });
  await mf3.evaluate((el) => { el._cadViewport.dispose(); el.remove(); });

  // Section view + exploded view on the 4-part enclosure
  await page.evaluate(() => document.body.classList.remove('vscode-light'));
  await assembly.evaluate((el) => { el._cadViewport.dispose(); el.remove(); });
  const vpHandle = objCard.locator('.cad-viewport');
  const sectionBtn = objCard.locator('.cad-view-btn[data-action="section"]');
  const explodeBtn = objCard.locator('.cad-view-btn[data-action="explode"]');
  assert.equal(await sectionBtn.getAttribute('aria-pressed'), 'false');
  const beforeSection = await canvasScreenshot(objCanvas);
  await sectionBtn.click();
  await page.waitForTimeout(150);
  assert.equal(await sectionBtn.getAttribute('aria-pressed'), 'true', 'section button toggles on');
  assert.match(await objCard.locator('.cad-tool-drawer').textContent(), /Section view/);
  const sectioned = await canvasScreenshot(objCanvas);
  assert.ok(!beforeSection.equals(sectioned), 'section cut changes the render');
  await objCard.locator('.cad-tool-drawer [data-action="section-flip"]').click();
  await page.waitForTimeout(150);
  assert.ok(!sectioned.equals(await canvasScreenshot(objCanvas)), 'flipping the cut side changes the render');
  await objCard.locator('.cad-axis-pill[data-axis="z"]').click();
  const sectionMeta = await vpHandle.evaluate((el) => el._cadViewport.metadata());
  assert.match(sectionMeta.section, /^Z = /, 'metadata reports the section plane');

  await explodeBtn.click();
  await page.waitForTimeout(1400);
  const explodeState = await vpHandle.evaluate((el) => {
    const vp = el._cadViewport;
    const names = ['Housing_Body', 'Top_Bezel', 'Snooze_Knob'];
    return { axis: vp.state.explode.axis, meta: vp.metadata(), dz: names.map((_, i) => vp.state.explodeOffsets?.[i * 3 + 2] ?? null) };
  });
  assert.equal(explodeState.axis, 'z', 'stacked enclosure explodes along Z by default');
  assert.match(explodeState.meta.exploded, /along Z at 100%/);
  assert.equal(explodeState.dz[0], 0, 'bottom part stays on the floor');
  assert.ok(explodeState.dz[1] > 0 && explodeState.dz[2] > explodeState.dz[1], `upper parts lift in stacking order: ${explodeState.dz}`);
  const spread = objCard.getByRole('slider', { name: 'Explode distance' });
  await spread.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.equal(await spread.getAttribute('aria-valuetext'), '102%', 'spread retains keyboard focus across input events');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(100);
  await objCard.locator('.cad-stage').screenshot({ path: path.join(outDir, 'cad-section-explode.png') });
  const exportedView = await vpHandle.evaluate(async (el) => {
    const { dataUrl, cad } = await el._cadViewport.captureView();
    return { hasPng: dataUrl.startsWith('data:image/png;base64,'), section: cad.section, exploded: cad.exploded };
  });
  assert.equal(exportedView.hasPng, true);
  assert.match(exportedView.section, /^Z = /);
  assert.match(exportedView.exploded, /along Z at 100%/);

  // Picking follows exploded parts and ignores geometry cut away by the section plane.
  const picks = await page.evaluate(async (uri) => {
    const { _internal } = window.cadViewer;
    const vp = window.cadViewer.createViewport({ uri, name: 'enclosure-pick.obj' });
    const scene = await vp.ready;
    vp.dispose();
    const offsets = _internal.explodeOffsetsFor(scene, 'z', 1);
    const sideways = _internal.explodeOffsetsFor(scene, 'x', 1);
    const knob = scene.parts.findIndex((p) => p.name === 'Snooze_Knob');
    const lift = offsets[knob * 3 + 2];
    const ray = (o, opts) => _internal.raycastMesh(scene, o, [0, 0, -1], opts);
    const shifted = ray([0, 0, 41 + lift + 50], { offsets, offsetVersion: 1 });
    const cut = ray([0, 21.5, 500], { clip: { n: [0, 0, 1], d: 15 } });
    return { lift, sideways: [sideways[0], sideways[3], sideways[6]], shifted: { part: scene.parts[shifted.part].name, z: shifted.point[2] }, cut: { part: scene.parts[cut.part].name, z: cut.point[2] } };
  }, objUri);
  assert.ok(picks.lift > 0);
  assert.equal(new Set(picks.sideways).size, 3, 'parts with identical X centers still separate along X');
  assert.deepEqual(picks.shifted, { part: 'Snooze_Knob', z: 41 }, 'ray hits the lifted knob and reports model-space coordinates');
  assert.deepEqual(picks.cut, { part: 'Speaker_Rib', z: 6 }, 'ray skips faces removed by the section plane');

  await objCard.locator('.cad-tool-drawer').getByRole('button', { name: 'Collapse' }).click();
  await page.waitForTimeout(1000);
  assert.equal(await vpHandle.evaluate((el) => el._cadViewport.state.explodeOffsets), null, 'collapse animation returns to the assembly');
  assert.equal(await explodeBtn.getAttribute('aria-pressed'), 'false');
  await sectionBtn.click();
  await objCard.locator('.cad-tool-drawer').getByRole('button', { name: 'Off' }).click();
  assert.equal(await sectionBtn.getAttribute('aria-pressed'), 'false', 'section turns off from its panel');

  // 3D part hide eye button, raycast pass-through, and right-click Isolate / Show all parts
  const hiddenPick = await page.evaluate(async (uri) => {
    const { _internal } = window.cadViewer;
    const vp = window.cadViewer.createViewport({ uri, name: 'enclosure-hide.obj' });
    const scene = await vp.ready;
    vp.dispose();
    const knob = scene.parts.findIndex((p) => p.name === 'Snooze_Knob');
    const hit = _internal.raycastMesh(scene, [0, 0, 100], [0, 0, -1], { hidden: new Set([knob]) });
    return hit ? scene.parts[hit.part].name : null;
  }, objUri);
  assert.equal(hiddenPick, 'Top_Bezel', '3D raycast passes through hidden Snooze_Knob to Top_Bezel underneath');

  await objCard.locator('.cad-assembly-btn').click();
  await page.waitForTimeout(80);
  assert.equal(await objCard.locator('.cad-layer-eye').count(), 4, 'every 3D assembly part has a hide/show eye button');
  const before3dHide = await canvasScreenshot(objCanvas);
  await objCard.locator('.cad-layer-eye[aria-label="Toggle visibility of Snooze_Knob"]').click();
  await page.waitForTimeout(120);
  assert.ok(!before3dHide.equals(await canvasScreenshot(objCanvas)), 'clicking 3D eye button hides Snooze_Knob in the 3D render');
  await objCard.locator('.cad-layer-eye[aria-label="Toggle visibility of Snooze_Knob"]').click();
  await page.waitForTimeout(100);

  // Right-click 3D part in dropdown -> Hide part + Isolate part -> right-click again -> Show all parts
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(80);
  await objCard.locator('.cad-layer-row', { hasText: 'Snooze_Knob' }).click({ button: 'right' });
  const ctx3d = page.locator('.cad-part-ctx');
  await ctx3d.waitFor({ state: 'visible', timeout: 3000 });
  assert.deepEqual(await ctx3d.locator('[role="menuitem"]').allTextContents(), ['Hide part', 'Isolate part']);
  await objCard.screenshot({ path: path.join(outDir, 'part-ctx-3d-before-isolate.png') });
  await ctx3d.locator('[data-action="isolate"]').click();
  await page.waitForTimeout(140);
  assert.equal(await vpHandle.evaluate((el) => el._cadViewport.state.hiddenParts.size), 3, 'Isolate hides all other 3D parts');
  await objCard.locator('.cad-layer-row', { hasText: 'Snooze_Knob' }).click({ button: 'right' });
  await ctx3d.waitFor({ state: 'visible', timeout: 3000 });
  assert.deepEqual(await ctx3d.locator('[role="menuitem"]').allTextContents(), ['Hide part', 'Show all parts']);
  await objCard.screenshot({ path: path.join(outDir, 'part-ctx-3d-after-isolate.png') });
  await ctx3d.locator('[data-action="show-all"]').click();
  await page.waitForTimeout(100);
  assert.equal(await vpHandle.evaluate((el) => el._cadViewport.state.hiddenParts.size), 0, 'Show all parts restores all 3D parts');
  await objCard.locator('.cad-assembly-btn').click();
  await page.evaluate(() => document.body.classList.remove('vscode-light'));

  // Viewer settings drawer: switch height axis (up) + save default + open Clanker settings
  const settingsBtn = objCard.locator('.cad-view-btn[data-action="settings"]');
  assert.equal(await settingsBtn.getAttribute('aria-pressed'), 'false');
  const beforeUp = await canvasScreenshot(objCanvas);
  await settingsBtn.click();
  await page.waitForTimeout(100);
  assert.equal(await settingsBtn.getAttribute('aria-pressed'), 'true', 'settings button toggles on');
  assert.match(await objCard.locator('.cad-tool-drawer').textContent(), /Viewer settings/);
  await objCard.locator('.cad-tool-drawer [data-render-mode="hairline"]').click();
  await page.waitForTimeout(150);
  assert.equal(await vpHandle.evaluate((el) => el._cadViewport.state.renderMode), 'hairline', 'Render style switches to Hairline');
  const hairlineShot = await canvasScreenshot(objCanvas);
  assert.ok(!beforeUp.equals(hairlineShot), 'Hairline rendering produces white-paper line drawing');
  await objCard.locator('.cad-tool-drawer [data-render-mode="studio"]').click();
  await page.waitForTimeout(100);
  await objCard.locator('.cad-tool-drawer .cad-axis-pill[data-axis="y"]').click();
  await page.waitForTimeout(150);
  assert.equal(await vpHandle.evaluate((el) => el._cadViewport.state.upAxis), 'y', 'height axis switches to Y');
  const yUpShot = await canvasScreenshot(objCanvas);
  assert.ok(!beforeUp.equals(yUpShot), 'switching height axis rotates the rendered model and floor');
  await objCard.locator('.cad-tool-drawer [data-action="save-up-axis"]').click();
  await page.waitForTimeout(80);
  const saveUpMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'setCadUpAxis'));
  assert.deepEqual(saveUpMsg, { type: 'setCadUpAxis', axis: 'y' }, 'Set default saves aiChatPanel.cadUpAxis');
  assert.equal(await objCard.locator('.cad-tool-drawer [data-action="save-up-axis"]').isDisabled(), true, 'Set default disables once matching default');

  // Open Clanker Controller settings directly from the 3D viewer settings drawer and switch back to Z
  await objCard.locator('.cad-tool-drawer [data-action="open-settings"]').click();
  await page.locator('#settingsModal:not([hidden]) .cad-axis-picker').waitFor({ timeout: 3000 });
  assert.equal(await page.locator('#settingsModal .cad-up-pill[data-axis="y"]').getAttribute('aria-checked'), 'true', 'Clanker settings reflects saved Y height axis');
  await page.locator('#settingsModal .cad-up-pill[data-axis="z"]').click();
  await page.waitForTimeout(150);
  assert.equal(await vpHandle.evaluate((el) => el._cadViewport.state.upAxis), 'z', 'changing height axis in Clanker settings updates live 3D viewports');
  const saveZMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'setCadUpAxis'));
  assert.deepEqual(saveZMsg, { type: 'setCadUpAxis', axis: 'z' }, 'Clanker settings persists Z height axis');
  await page.locator('#settingsModal .fs-modal-close').click();

  // Clicking "Show N more media files" must expand overflow cards and Expand must preserve file format when link label has no extension
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: {
      type: 'chatLoaded',
      chat: {
        id: 'cad-overflow-demo',
        modelId: 'auto',
        messages: [
          {
            role: 'assistant',
            agent: 'codex',
            text: [
              '- [OBJ](cad/part1.obj) · [OBJ](cad/part2.obj)',
              '- [STEP](cad/part3.step) · [STEP](cad/part4.step)',
              '- [OBJ](cad/part5.obj) · [DXF](cad/part6.dxf)',
            ].join('\n'),
          },
        ],
      },
    },
  })));
  const moreBtn = page.locator('.chat-media-more');
  await moreBtn.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await moreBtn.textContent(), /Show 2 more media files/);
  assert.equal(await page.locator('.chat-media-card.is-cad').count(), 4, 'first 4 CAD cards rendered before expanding overflow');
  await moreBtn.click();
  await page.locator('.chat-media-card.is-cad.is-ready').nth(5).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.chat-media-card.is-cad').count(), 6, 'clicking Show 2 more media files reveals all 6 CAD cards');
  assert.equal(await moreBtn.count(), 0, 'overflow button removed once expanded');
  await page.locator('.chat-media-card.is-cad').nth(2).locator('.chat-media-expand').click();
  await page.locator('.image-lightbox .cad-viewport .cad-canvas').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.image-lightbox .image-lightbox-close').click();

  // Verify cyclic right-handed basis for X, Y, Z up axes
  const basisCheck = await page.evaluate(() => {
    const { displayToModel } = window.cadViewer._internal;
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return ['x', 'y', 'z'].map((axis) => {
      const u = displayToModel([1, 0, 0], axis);
      const v = displayToModel([0, 1, 0], axis);
      const w = displayToModel([0, 0, 1], axis);
      return { axis, det: dot(cross(u, v), w), up: w };
    });
  });
  for (const b of basisCheck) assert.equal(b.det, 1, `${b.axis}-up frame must be right-handed`);
  assert.deepEqual(basisCheck.map((b) => b.up), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);

  // Real PCB DXF (takt-r1-pcb.dxf): 10 layers incl. text-only RF_ANTENNA, layer visibility eye toggle, cursor zoom, dblclick fit, 2D measure, dark & light crops
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: {
      type: 'chatLoaded',
      chat: {
        id: 'dxf-pcb-demo',
        modelId: 'auto',
        messages: [
          { role: 'assistant', agent: 'gemini', text: 'Board layout: [takt-r1-pcb.dxf](tools/ui-atlas/assets/takt-r1-pcb.dxf)' },
        ],
      },
    },
  })));
  const pcbCard = page.locator('.chat-media-card.is-cad.is-ready').first();
  await pcbCard.waitFor({ timeout: 5000 });
  await page.waitForTimeout(200);
  const pcbMeta = await pcbCard.locator('.chat-media-meta').textContent();
  assert.match(pcbMeta, /762 entities · 10 layers/, `DXF meta should report 762 entities and 10 layers, got: ${pcbMeta}`);
  await pcbCard.screenshot({ path: path.join(outDir, 'dxf-pcb-dark.png') });

  // Open Layers dropdown -> verify 10 layers incl. RF_ANTENNA and eye toggle hides layer
  await pcbCard.locator('.cad-assembly-btn').click();
  await page.waitForTimeout(100);
  assert.equal(await pcbCard.locator('.cad-layer-row').count(), 10, 'Layers menu lists all 10 layers including text-only RF_ANTENNA');
  assert.ok(await pcbCard.getByRole('menuitemcheckbox', { name: 'RF_ANTENNA', exact: true }).isVisible());
  await pcbCard.screenshot({ path: path.join(outDir, 'dxf-pcb-layers.png') });
  const pcbCanvas = pcbCard.locator('.cad-canvas');
  const beforeHide = await pcbCanvas.screenshot();
  await pcbCard.locator('.cad-layer-eye[aria-label="Toggle visibility of COPPER_INNER"]').click();
  await page.waitForTimeout(120);
  const afterHide = await pcbCanvas.screenshot();
  assert.ok(!beforeHide.equals(afterHide), 'toggling layer visibility eye hides layer geometry');
  await pcbCard.locator('.cad-layers-showall').click();

  // Right-click 2D layer in dropdown -> Hide layer + Isolate layer -> right-click again -> Show all layers
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(80);
  await pcbCard.locator('.cad-layer-row', { hasText: 'COPPER_TOP' }).click({ button: 'right' });
  const ctx2d = page.locator('.cad-part-ctx');
  await ctx2d.waitFor({ state: 'visible', timeout: 3000 });
  assert.deepEqual(await ctx2d.locator('[role="menuitem"]').allTextContents(), ['Hide layer', 'Isolate layer']);
  await ctx2d.locator('[data-action="isolate"]').click();
  await page.waitForTimeout(140);
  assert.equal(await pcbCard.locator('.cad-viewport').evaluate((el) => el._cadViewport.state.hiddenParts.size), 9, 'Isolate layer hides all other 9 layers');
  await pcbCard.locator('.cad-layer-row', { hasText: 'COPPER_TOP' }).click({ button: 'right' });
  await ctx2d.waitFor({ state: 'visible', timeout: 3000 });
  assert.deepEqual(await ctx2d.locator('[role="menuitem"]').allTextContents(), ['Hide layer', 'Show all layers']);
  await pcbCard.screenshot({ path: path.join(outDir, 'layer-ctx-2d-isolate.png') });
  await ctx2d.locator('[data-action="show-all"]').click();
  await page.waitForTimeout(100);
  assert.equal(await pcbCard.locator('.cad-viewport').evaluate((el) => el._cadViewport.state.hiddenParts.size), 0, 'Show all layers restores all 10 layers');
  await page.evaluate(() => document.body.classList.remove('vscode-light'));
  await pcbCard.locator('.cad-assembly-btn').click();

  // Cursor-anchored scroll zoom + double-click fit
  const pcbBox = await pcbCanvas.boundingBox();
  await page.mouse.move(pcbBox.x + pcbBox.width * 0.72, pcbBox.y + pcbBox.height * 0.48);
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(120);
  const zoomedState = await pcbCard.locator('.cad-viewport').evaluate((el) => ({ zoom: el._cadViewport.state.zoom, panX: el._cadViewport.state.panX }));
  assert.ok(zoomedState.zoom > 1.05 && zoomedState.panX < 0, `cursor-anchored zoom should zoom in and pan toward cursor, got ${JSON.stringify(zoomedState)}`);
  await page.mouse.dblclick(pcbBox.x + pcbBox.width * 0.5, pcbBox.y + pcbBox.height * 0.5);
  await page.waitForTimeout(120);
  const fitState = await pcbCard.locator('.cad-viewport').evaluate((el) => ({ zoom: el._cadViewport.state.zoom, panX: el._cadViewport.state.panX, panY: el._cadViewport.state.panY }));
  assert.deepEqual(fitState, { zoom: 1, panX: 0, panY: 0 }, 'double-click fits 2D drawing back to view');

  // 2D Measure tool -> click two points -> measurement pill & drawer entry
  await pcbCard.locator('.cad-hud-btn[data-tool="measure"]').click();
  await page.waitForTimeout(80);
  await page.mouse.click(pcbBox.x + pcbBox.width * 0.25, pcbBox.y + pcbBox.height * 0.5);
  await page.mouse.click(pcbBox.x + pcbBox.width * 0.75, pcbBox.y + pcbBox.height * 0.5);
  await page.waitForTimeout(120);
  assert.match(await pcbCard.locator('.cad-tool-drawer').textContent(), /2D Distance/);
  await pcbCard.screenshot({ path: path.join(outDir, 'dxf-pcb-measure.png') });
  await pcbCard.locator('.cad-clear-btn').click();
  await pcbCard.locator('.cad-hud-btn[data-tool="measure"]').click();

  // Light mode screenshot of PCB DXF
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(120);
  await pcbCard.screenshot({ path: path.join(outDir, 'dxf-pcb-light.png') });
  await page.evaluate(() => document.body.classList.remove('vscode-light'));

  // Gerber (.gtl), Excellon NC Drill (.drl), and Pick-and-Place (.pos) inline preview cards
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: {
      type: 'chatLoaded',
      chat: {
        id: 'pcb-fab-demo',
        modelId: 'auto',
        messages: [
          { role: 'assistant', agent: 'gemini', text: 'Fab exports: [top-copper.gtl](fab/top-copper.gtl), [board-PTH.drl](fab/board-PTH.drl), [board-all.pos](fab/board-all.pos)' },
        ],
      },
    },
  })));
  await page.locator('.chat-media-card.is-cad.is-ready').nth(2).waitFor({ timeout: 5000 });
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.chat-media-card.is-cad .cad-format-badge').nth(0).textContent(), 'GERBER');
  assert.equal(await page.locator('.chat-media-card.is-cad .cad-format-badge').nth(1).textContent(), 'DRILL');
  assert.equal(await page.locator('.chat-media-card.is-cad .cad-format-badge').nth(2).textContent(), 'CPL');

  assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
  console.log('chat-cad-viewer ok (OBJ 3D + DXF/Gerber/Drill/CPL 2D + STEP 3D, orbit, part/layer highlight, 2D layers/zoom/measure, quote, paint markup, light theme, section, explode, height axis settings)');
} finally {
  await browser.close();
}
