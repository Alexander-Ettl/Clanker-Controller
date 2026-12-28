// Real Playwright visual & interaction test for Clanker Controller's Live 3D / CAD Preview card.
// Exercises:
// 1. Live building shimmer state (before v1 arrives) in light & dark themes
// 2. Interactive 3D WebGL model mount (v1) + floating live update pill while v2 is building
// 3. Camera-preserving hot-swap to v2 + 3D | Render mode switcher + collapse/expand + 360px narrow width
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve('out/ui-review/cad-live-preview');
fs.mkdirSync(outDir, { recursive: true });

function boxTris(x0, y0, z0, x1, y1, z1) {
  const faces = [
    [[0, 0, -1], [x0, y0, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
    [[0, 0, 1],  [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[0, -1, 0], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[0, 1, 0],  [x0, y1, z0], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    [[-1, 0, 0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y0, z0], [x0, y1, z1], [x0, y1, z0]],
    [[1, 0, 0],  [x1, y0, z0], [x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
  ];
  let s = '';
  for (const [n, a, b, c, d, e, f] of faces) {
    s += `facet normal ${n.join(' ')}\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet\n`;
    s += `facet normal ${n.join(' ')}\nouter loop\nvertex ${d.join(' ')}\nvertex ${e.join(' ')}\nvertex ${f.join(' ')}\nendloop\nendfacet\n`;
  }
  return s;
}

function cylinderTris(cx, cy, z0, z1, r, segs = 28) {
  let s = '';
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r;
    const x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
    const nx = Math.cos((a0 + a1) / 2), ny = Math.sin((a0 + a1) / 2);
    s += `facet normal 0 0 1\nouter loop\nvertex ${cx} ${cy} ${z1}\nvertex ${x0} ${y0} ${z1}\nvertex ${x1} ${y1} ${z1}\nendloop\nendfacet\n`;
    s += `facet normal ${nx} ${ny} 0\nouter loop\nvertex ${x0} ${y0} ${z0}\nvertex ${x1} ${y1} ${z0}\nvertex ${x1} ${y1} ${z1}\nendloop\nendfacet\n`;
    s += `facet normal ${nx} ${ny} 0\nouter loop\nvertex ${x0} ${y0} ${z0}\nvertex ${x1} ${y1} ${z1}\nvertex ${x0} ${y0} ${z1}\nendloop\nendfacet\n`;
  }
  return s;
}

const stlV1 = `solid chassis\n${boxTris(-42, -52, 0, 42, 52, 16)}endsolid chassis\n`;
const stlV2 = `solid chassis\n${boxTris(-42, -52, 0, 42, 52, 16)}endsolid chassis\nsolid dial\n${cylinderTris(0, -10, 16, 31, 24, 32)}endsolid dial\nsolid knob\n${cylinderTris(20, 30, 16, 26, 9, 24)}endsolid knob\n`;
const stlV1Uri = `data:model/stl;base64,${Buffer.from(stlV1, 'utf8').toString('base64')}`;
const stlV2Uri = `data:model/stl;base64,${Buffer.from(stlV2, 'utf8').toString('base64')}`;

// Use our freshly rendered studio-dial PNG if present, otherwise a crisp SVG data URI.
const sampleRenderPath = path.resolve('out/ui-review/blender-preview/blender-render-dark.png');
const renderDataUri = fs.existsSync(sampleRenderPath)
  ? `data:image/png;base64,${fs.readFileSync(sampleRenderPath).toString('base64')}`
  : `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="100%" height="100%" fill="#181c24"/><circle cx="320" cy="210" r="110" fill="#38bdf8" opacity="0.7"/></svg>').toString('base64')}`;

// Set CLANKER_BENCH_CAD=1 for real-clock smoke samples, not a performance threshold.
const realTime = process.env.CLANKER_BENCH_CAD === '1';
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 640, height: 820, realTime });
  const send = (data) => page.evaluate((msg) => {
    if (msg.type === 'liveCadUpdate' && msg.kind === '3d') window._cadUpdateAt = performance.now();
    window.dispatchEvent(new MessageEvent('message', { data: msg }));
  }, data);
  await page.evaluate(() => {
    window.CLANKER_CAD_FRAME_TIMING = true;
    window._cadFrameSamples = [];
    document.addEventListener('clanker:cad-first-frame-submitted', (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('.live-cad-viewport-wrap')) return;
      window._cadFrameSamples.push({ ...event.detail, updateToSubmitMs: performance.now() - window._cadUpdateAt });
    });
  });
  const waitForFrame = async (count: number) => {
    await page.waitForFunction((wanted) => window._cadFrameSamples.length >= wanted, count);
    const samples = await page.evaluate(() => window._cadFrameSamples);
    assert.equal(samples.length, count, 'a visible viewport reports its first submission exactly once');
    const sample = samples.at(-1);
    assert.match(sample.renderer, /WebGL|WebGPU/);
    assert.ok(sample.widthCssPx > 0 && sample.heightCssPx > 0 && sample.triangles > 0);
    assert.ok(sample.sceneAvailableMs >= 0);
    assert.ok(sample.viewportReadyMs >= sample.sceneAvailableMs);
    assert.ok(sample.frameStartMs >= sample.viewportReadyMs);
    assert.ok(sample.firstSubmissionMs >= sample.frameStartMs);
    assert.ok(Math.abs(sample.frameWorkMs - (sample.firstSubmissionMs - sample.frameStartMs)) < 0.01);
    assert.ok(sample.updateToSubmitMs >= sample.firstSubmissionMs);
    return sample;
  };

  await page.evaluate(({ v1Uri, v2Uri, v1Size, v2Size }) => {
    window._cadRev = 1;
    const origPush = window.sent.push.bind(window.sent);
    window.sent.push = (...items) => {
      const res = origPush(...items);
      for (const msg of items) {
        if (msg?.type === 'previewFile') {
          if (msg.path.endsWith('.png')) continue; // Static image requests are released explicitly below.
          const rev = window._cadRev;
          const answer = () => {
            window.dispatchEvent(new MessageEvent('message', {
              data: {
                type: 'filePreview',
                requestId: msg.requestId,
                path: msg.path,
                name: 'studio-dial.stl',
                mime: 'model/stl',
                size: rev === 1 ? v1Size : v2Size,
                uri: rev === 1 ? v1Uri : v2Uri,
              },
            }));
          };
          if (window._cadHold) window._cadHold.push(answer); else queueMicrotask(answer);
        }
      }
      return res;
    };
  }, { v1Uri: stlV1Uri, v2Uri: stlV2Uri, v1Size: stlV1.length, v2Size: stlV2.length });

  await send({ type: 'user_echo', text: 'Design a desk dial controller enclosure in CAD' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });

  await send({ type: 'liveCadProgress', active: true, engine: 'solidcraft', stepLabel: 'SolidCraft batch' });
  const card = page.locator('.live-cad-card');
  const release = () => page.evaluate(() => { const held = window._cadHold; window._cadHold = null; for (const answer of held) answer(); });
  // A command alone shows no card: running, finishing without a model, or failing.
  assert.equal(await card.count(), 0, 'no loading screen before a model exists');
  await send({ type: 'liveCadProgress', active: false });
  await send({ type: 'liveCadProgress', active: true, engine: 'blender', stepLabel: 'Running Blender' });
  await send({ type: 'liveCadProgress', active: false, error: true, errorText: 'exit 1' });
  assert.equal(await card.count(), 0, 'nothing is left behind by steps without a model');
  await page.evaluate(() => { window._cadHold = []; });

  await send({
    type: 'liveCadUpdate',
    kind: '3d',
    engine: 'solidcraft',
    filePath: '/workspace/studio-dial.stl',
    name: 'studio-dial.stl',
    ext: 'stl',
    size: stlV1.length,
    mtimeMs: Date.now(),
    revision: 1,
    stepLabel: 'SolidCraft export',
  });
  // The file is still being read when the turn ends and a render arrives. Neither may cost the model.
  await card.locator('.live-cad-canvas').waitFor({ state: 'visible' });
  assert.equal(await card.locator('.live-cad-pill').isVisible(), true);
  await card.screenshot({ path: path.join(outDir, 'live-cad-loading-dark.png') });
  await send({ type: 'liveCadUpdate', kind: 'image', engine: 'solidcraft', filePath: '/workspace/early.stl', name: 'early.png', ext: 'png', revision: 1 });
  await send({ type: 'liveCadProgress', active: false, settled: true });
  assert.equal(await card.count(), 1, 'a model still loading outlives the end of the turn');
  assert.equal(await card.locator('.live-cad-pill').isVisible(), true);
  await release();
  await card.locator('[data-mode="3d"]').click();
  await page.locator('.live-cad-viewport-wrap .cad-canvas').waitFor({ state: 'visible' });
  const firstFrame = await waitForFrame(1);
  assert.equal(firstFrame.scenePromiseReused, false);
  await page.waitForTimeout(350);
  assert.equal(await card.locator('.live-cad-rev').textContent(), 'v1');

  await page.evaluate(() => {
    const vp = document.querySelector('.live-cad-viewport-wrap .cad-viewport')?._cadViewport;
    if (vp) {
      vp.state.yaw = 1.05;
      vp.state.pitch = 0.48;
      vp.state.zoom = 1.18;
      vp.resize();
    }
  });
  await page.waitForTimeout(120);

  await send({ type: 'liveCadProgress', active: true, engine: 'solidcraft', stepLabel: 'Adding dial & knobs' });
  await page.evaluate(() => {
    const t = document.querySelector('.live-cad-time');
    if (t) t.textContent = '6s';
  });
  await page.waitForTimeout(120);
  assert.equal(await card.locator('.live-cad-pill').isVisible(), true);
  await card.screenshot({ path: path.join(outDir, 'live-cad-updating-dark.png') });

  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(80);
  await card.screenshot({ path: path.join(outDir, 'live-cad-updating-light.png') });
  await page.evaluate(() => document.body.classList.remove('vscode-light'));

  await page.evaluate(() => { window._cadRev = 2; });
  await send({
    type: 'liveCadUpdate',
    kind: '3d',
    engine: 'solidcraft',
    filePath: '/workspace/studio-dial.stl',
    name: 'studio-dial.stl',
    ext: 'stl',
    size: stlV2.length,
    mtimeMs: Date.now() + 3000,
    revision: 2,
    stepLabel: 'SolidCraft export',
  });
  const revisionFrame = await waitForFrame(2);
  assert.ok(revisionFrame.triangles > firstFrame.triangles, 'submission is for the new model, not the stale canvas');
  assert.equal(revisionFrame.scenePromiseReused, false);
  if (realTime) console.log('cad first submission (ms, live fixture):', JSON.stringify({ firstFrame, revisionFrame }));
  await page.waitForTimeout(380);
  assert.equal(await card.locator('.live-cad-rev').textContent(), 'v2');
  const camAfter = await page.evaluate(() => document.querySelector('.live-cad-viewport-wrap .cad-viewport')?._cadViewport?.getCamera?.());
  assert.ok(camAfter && Math.abs(camAfter.yaw - 1.05) < 0.02 && Math.abs(camAfter.pitch - 0.48) < 0.02, `expected preserved camera, got ${JSON.stringify(camAfter)}`);

  await send({
    type: 'liveCadUpdate',
    kind: 'image',
    engine: 'blender',
    filePath: '',
    name: 'studio-dial-hero.png',
    ext: 'png',
    revision: 3,
    stepLabel: 'Blender render',
    imageDataUri: renderDataUri,
  });
  await page.waitForTimeout(150);
  assert.equal(await card.locator('.live-cad-switch').isVisible(), true);
  assert.equal(await card.locator('.live-cad-rev').textContent(), 'v3');
  await card.locator('[data-mode="3d"]').click();
  await send({ type: 'liveCadProgress', active: false, settled: true });
  await page.waitForTimeout(250);
  assert.equal(await card.locator('.live-cad-pill').isVisible(), false);

  // Regression check: .cad-stage must fill 100% of .live-cad-stage with zero bottom chin.
  const chinCheck = await page.evaluate(() => {
    const outer = document.querySelector('.live-cad-stage')?.getBoundingClientRect();
    const inner = document.querySelector('.live-cad-viewport-wrap .cad-stage')?.getBoundingClientRect();
    const canvas = document.querySelector('.live-cad-viewport-wrap .cad-canvas')?.getBoundingClientRect();
    return {
      outerH: outer?.height ?? 0,
      innerH: inner?.height ?? 0,
      canvasH: canvas?.height ?? 0,
      bottomGap: outer && inner ? Math.abs((outer.y + outer.height) - (inner.y + inner.height)) : 999,
    };
  });
  assert.ok(chinCheck.bottomGap < 1 && Math.abs(chinCheck.outerH - chinCheck.innerH) < 1 && Math.abs(chinCheck.outerH - chinCheck.canvasH) < 1,
    `expected zero bottom chin in .live-cad-card, got ${JSON.stringify(chinCheck)}`);

  await card.screenshot({ path: path.join(outDir, 'live-cad-ready-dark.png') });

  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(80);
  await card.screenshot({ path: path.join(outDir, 'live-cad-ready-light.png') });

  await card.locator('.cad-view-btn[data-action="settings"]').click();
  await page.waitForTimeout(120);
  const drawerText = await card.locator('.cad-tool-drawer').textContent();
  assert.match(drawerText || '', /SolidCraft/, 'viewer settings drawer displays detected source program');
  await card.screenshot({ path: path.join(outDir, 'live-cad-orient-drawer-light.png') });
  await card.locator('.cad-tool-drawer [data-action="save-program-orientation"]').click();
  await page.waitForTimeout(80);
  const savedProgMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'setCadProgramOrientation'));
  assert.equal(savedProgMsg?.programId, 'solidcraft', 'Save for SolidCraft persists per-program orientation');
  await card.locator('.cad-view-btn[data-action="settings"]').click();
  await page.evaluate(() => document.body.classList.remove('vscode-light'));

  // Test collapse & expand + narrow 360px layout
  await card.locator('.live-cad-collapse').click();
  assert.equal(await card.locator('.live-cad-stage').isVisible(), false);
  await card.locator('.live-cad-collapse').click();
  assert.equal(await card.locator('.live-cad-stage').isVisible(), true);

  await page.setViewportSize({ width: 360, height: 760 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const narrowChin = await page.evaluate(() => {
    const outer = document.querySelector('.live-cad-stage')?.getBoundingClientRect();
    const inner = document.querySelector('.live-cad-viewport-wrap .cad-stage')?.getBoundingClientRect();
    return { outerH: outer?.height ?? 0, innerH: inner?.height ?? 0 };
  });
  assert.ok(Math.abs(narrowChin.outerH - narrowChin.innerH) < 1, `narrow 360px .live-cad-card must have zero bottom chin, got ${JSON.stringify(narrowChin)}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, 'narrow 360px layout must not overflow');

  // The current model remains visible while an unrelated finished PNG loads.
  const staticFile = '/workspace/release-collage.png';
  const shell = { toolId: 'render-fixture', name: 'bash', command: 'clanker-preview render a.step --out release-collage.png' };
  await send({ type: 'tool_start', ...shell });
  assert.equal(await page.locator('.tool-shell.is-running').count(), 1);
  assert.equal(await page.locator('.live-cad-card').count(), 1);
  await send({ type: 'tool_end', ...shell, output: 'image: release-collage.png' });
  assert.equal(await page.locator('.tool-shell.is-running').count(), 0);
  await send({ type: 'liveCadUpdate', kind: 'image', staticImage: true, filePath: staticFile, name: 'release-collage.png', ext: 'png', revision: 1 });
  await page.waitForFunction((file) => window.sent.some((msg) => msg.type === 'previewFile' && msg.path === file), staticFile);
  assert.equal(await page.getByLabel('Rendered image', { exact: true }).count(), 0, 'no static placeholder while reading finished PNG');
  assert.equal(await card.locator('.cad-canvas').isVisible(), true);
  await page.evaluate(({ file, uri }) => {
    const { requestId } = window.sent.findLast((msg) => msg.type === 'previewFile' && msg.path === file);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId, path: file, uri } }));
  }, { file: staticFile, uri: renderDataUri });
  const imageCard = page.getByLabel('Rendered image', { exact: true });
  await imageCard.locator('.live-cad-render-img').waitFor({ state: 'visible' });
  assert.equal(await imageCard.locator('.live-cad-head').count(), 0, 'a finished picture has no header');
  assert.equal(await imageCard.locator('.live-cad-render-btn').getAttribute('title'), 'release-collage.png');
  assert.equal(await card.first().locator('.live-cad-head').isVisible(), true, 'the 3D model keeps its header');
  await imageCard.screenshot({ path: path.join(outDir, 'static-image-dark.png') });
  assert.equal(await imageCard.locator('.live-cad-canvas').isVisible(), false);
  assert.equal(await imageCard.locator('.live-cad-pill').isVisible(), false);
  assert.equal(await page.getByLabel('Live 3D and CAD preview', { exact: true }).locator('.cad-canvas').isVisible(), true);
  const unreadable = '/workspace/unreadable.png';
  await send({ type: 'liveCadUpdate', kind: 'image', staticImage: true, filePath: unreadable, name: 'unreadable.png', ext: 'png' });
  await page.waitForFunction((file) => window.sent.some((msg) => msg.type === 'previewFile' && msg.path === file), unreadable);
  await page.evaluate((file) => {
    const { requestId } = window.sent.findLast((msg) => msg.type === 'previewFile' && msg.path === file);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId, path: file, error: 'Test failure' } }));
  }, unreadable);
  await send({ type: 'turn_complete' });
  assert.equal(await page.getByLabel('Rendered image', { exact: true }).count(), 1, 'failed lookup never leaves a card');
  assert.equal(await page.locator('.live-cad-card.is-busy').count(), 0);

  assert.deepEqual(problems, []);
  assert.equal(await page.evaluate(() => window._cadFrameSamples.length), 2, 'orbit, redraw and Render mode toggles do not emit extra first frames');
  console.log('cad-live-preview-ui: shimmer, live v1->v2 first submissions with camera preservation, 3D|Render toggle, static output isolation, and dark/light passed.');
} finally {
  await browser.close();
}
