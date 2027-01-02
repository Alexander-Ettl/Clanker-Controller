#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');

const media = path.resolve(import.meta.dirname, '../media');
const outDir = path.resolve(import.meta.dirname, '../out/ui-review/cad-compact');
fs.mkdirSync(outDir, { recursive: true });

// Multi-part GLB fixture with 10 named parts so assembly dropdown has scrollable content.
function multiPartGlb(): Buffer {
  const meshes: any[] = [];
  const nodes: any[] = [];
  const accessors: any[] = [];
  const bufferViews: any[] = [];
  const chunks: Buffer[] = [];
  let byteOffset = 0;

  const pushBox = (name: string, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, matIdx: number) => {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
    const v = new Float32Array([
      x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
      x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
    ]);
    const idx = new Uint16Array([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
      1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7,
    ]);
    const vBuf = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    const iBuf = Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength);
    const vView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: vBuf.length });
    chunks.push(vBuf);
    byteOffset += vBuf.length;
    const iView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: iBuf.length });
    chunks.push(iBuf);
    byteOffset += iBuf.length;
    const pad = (4 - (byteOffset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); byteOffset += pad; }

    const posAcc = accessors.length;
    accessors.push({ bufferView: vView, componentType: 5126, count: 8, type: 'VEC3', min: [x0, y0, z0], max: [x1, y1, z1] });
    const idxAcc = accessors.length;
    accessors.push({ bufferView: iView, componentType: 5123, count: idx.length, type: 'SCALAR' });

    const meshIdx = meshes.length;
    meshes.push({ name, primitives: [{ attributes: { POSITION: posAcc }, indices: idxAcc, material: matIdx }] });
    nodes.push({ name, mesh: meshIdx });
  };

  pushBox('Chassis_Body', 0, 0.36, 0, 0.58, 0.72, 0.42, 0);
  pushBox('Display_Bezel', -0.06, 0.48, 0.22, 0.34, 0.26, 0.03, 1);
  pushBox('Encoder_Dial', 0.17, 0.46, 0.23, 0.14, 0.14, 0.08, 2);
  pushBox('Top_Acoustic_Ring', 0, 0.75, 0, 0.28, 0.06, 0.28, 3);
  pushBox('Foot_Front_Left', -0.22, 0.02, 0.15, 0.06, 0.04, 0.06, 3);
  pushBox('Foot_Front_Right', 0.22, 0.02, 0.15, 0.06, 0.04, 0.06, 3);
  pushBox('Foot_Back_Left', -0.22, 0.02, -0.15, 0.06, 0.04, 0.06, 3);
  pushBox('Foot_Back_Right', 0.22, 0.02, -0.15, 0.06, 0.04, 0.06, 3);
  pushBox('Side_Switch_A', -0.30, 0.45, 0.05, 0.03, 0.08, 0.05, 2);
  pushBox('Side_Switch_B', -0.30, 0.32, 0.05, 0.03, 0.08, 0.05, 2);

  const json = {
    asset: { version: '2.0', generator: 'Blender 5.0.1' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials: [
      { name: 'Aluminum', pbrMetallicRoughness: { baseColorFactor: [0.76, 0.78, 0.82, 1], metallicFactor: 0.7, roughnessFactor: 0.3 } },
      { name: 'Screen', pbrMetallicRoughness: { baseColorFactor: [0.16, 0.56, 0.78, 1], metallicFactor: 0.1, roughnessFactor: 0.2 } },
      { name: 'Orange', pbrMetallicRoughness: { baseColorFactor: [0.95, 0.38, 0.16, 1], metallicFactor: 0.05, roughnessFactor: 0.35 } },
      { name: 'Charcoal', pbrMetallicRoughness: { baseColorFactor: [0.18, 0.2, 0.24, 1], metallicFactor: 0.2, roughnessFactor: 0.5 } },
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };
  const headText = JSON.stringify(json);
  const head = Buffer.from(headText.padEnd(Math.ceil(headText.length / 4) * 4, ' '));
  const bin = Buffer.concat(chunks);
  const u32 = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((val, i) => b.writeUInt32LE(val, i * 4)); return b; };
  return Buffer.concat([u32(0x46546c67, 2, 28 + head.length + bin.length), u32(head.length, 0x4e4f534a), head, u32(bin.length, 0x004e4942), bin]);
}

const glb = multiPartGlb();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 420 } });
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.stack || e.message));
  await page.route('https://cad.test/**', (route: any) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/media/style.css"><link rel="stylesheet" href="/media/attachment-docs.css"><style>body{margin:0;padding:12px;background:#15171d;display:flex;justify-content:center}.wrap{width:580px;border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,0.1)}</style><body class="vscode-dark"><div class="wrap" id="host"></div><script>window.OBJ_PREVIEW_LIMIT=window.ATTACHMENT_UPLOAD_LIMIT=2e8;window.CAD_UP_AXIS='z';window.CAD_AUTO_ORIENT=false</script><script src="/media/cad-parsers.js"></script><script src="/media/cad-lookdev.js"></script><script src="/media/cad-analysis.js"></script><script src="/media/cad-motion.js"></script><script src="/media/cad-panels.js"></script><script src="/media/cad-timeline.js"></script><script src="/media/cad-viewer.js"></script>`,
      });
    }
    if (p === '/f/scene.glb') return route.fulfill({ contentType: 'model/gltf-binary', body: glb });
    const rel = p.replace('/media/', ''), file = path.join(media, rel);
    const hit = fs.existsSync(file) && fs.statSync(file).isFile() ? file : rel.endsWith('.js') ? resolveMediaScriptPath(path.basename(rel))?.file : null;
    return hit ? route.fulfill({ path: hit }) : route.fulfill({ status: 404 });
  });
  await page.goto('https://cad.test/');

  // 1. Compact inline preview: max 5 buttons, symmetrical pill, assembly opens directly below top-left button.
  await page.evaluate(async () => {
    const w = window as any;
    w.vp = w.cadViewer.createViewport({
      uri: 'https://cad.test/f/scene.glb',
      name: 'product.blend',
      formatOverride: 'glb',
      sourceHint: 'blender',
      compact: true,
      onMarkup() {},
      onBlenderRender: async () => ({ uri: '' }),
    });
    document.getElementById('host')!.replaceChildren(w.vp.element);
    await w.vp.ready;
  });
  await page.waitForTimeout(260);

  const compactMetrics = await page.evaluate(() => {
    const bar = document.querySelector('.cad-hud > .cad-hud-group:last-child') as HTMLElement;
    const btns = [...bar.querySelectorAll<HTMLButtonElement>('.cad-hud-btn')].filter((b) => b.offsetParent !== null);
    const br = bar.getBoundingClientRect();
    const rects = btns.map((b) => {
      const r = b.getBoundingClientRect();
      return { key: b.dataset.action || b.dataset.tool, w: Math.round(r.width), h: Math.round(r.height), l: r.left, r: r.right };
    });
    return {
      count: btns.length,
      keys: rects.map((x) => x.key),
      widths: rects.map((x) => x.w),
      leftPad: Math.round(rects[0].l - br.left),
      rightPad: Math.round(br.right - rects[rects.length - 1].r),
      overflow: bar.scrollWidth - bar.clientWidth,
    };
  });
  assert.ok(compactMetrics.count <= 5 && compactMetrics.count >= 4, `Compact toolbar must show <= 5 buttons, got ${JSON.stringify(compactMetrics)}`);
  assert.ok(compactMetrics.widths.every((w: number) => w === 28), `All compact buttons must be uniform 28px: ${JSON.stringify(compactMetrics)}`);
  assert.ok(Math.abs(compactMetrics.leftPad - compactMetrics.rightPad) <= 1, `Pill left/right padding must be symmetrical: ${JSON.stringify(compactMetrics)}`);
  assert.ok(compactMetrics.overflow <= 1, `Compact pill must not scroll/overflow: ${JSON.stringify(compactMetrics)}`);

  await page.locator('#host').screenshot({ path: path.join(outDir, 'compact-clean-bar.png') });

  // Verify profile button is anchored cleanly in the top-right (aligned with Assembly), and its menu opens downward.
  const profileTopLayout = await page.evaluate(() => {
    const stage = document.querySelector('.cad-stage')!.getBoundingClientRect();
    const asm = document.querySelector('.cad-assembly-btn')!.getBoundingClientRect();
    const pill = document.querySelector('.cad-profile-pill')!.getBoundingClientRect();
    return {
      asmTop: Math.round(asm.top - stage.top),
      pillTop: Math.round(pill.top - stage.top),
      pillRightGap: Math.round(stage.right - pill.right),
      pillHeight: Math.round(pill.height),
    };
  });
  assert.ok(Math.abs(profileTopLayout.pillTop - profileTopLayout.asmTop) <= 1, `Profile button should align with top-left Assembly baseline: ${JSON.stringify(profileTopLayout)}`);
  assert.ok(profileTopLayout.pillRightGap >= 8 && profileTopLayout.pillRightGap <= 12, `Profile button should hug top-right corner: ${JSON.stringify(profileTopLayout)}`);
  await page.locator('.cad-profile-pill').click();
  await page.waitForTimeout(120);
  const profileMenuLayout = await page.evaluate(() => {
    const stage = document.querySelector('.cad-stage')!.getBoundingClientRect();
    const pill = document.querySelector('.cad-profile-pill')!.getBoundingClientRect();
    const menu = document.querySelector('.cad-profile-menu')!.getBoundingClientRect();
    return { pillBottom: Math.round(pill.bottom - stage.top), menuTop: Math.round(menu.top - stage.top), menuBottom: Math.round(menu.bottom - stage.top), stageHeight: Math.round(stage.height) };
  });
  assert.ok(profileMenuLayout.menuTop >= profileMenuLayout.pillBottom + 4, `Compact profile menu should open downward below button: ${JSON.stringify(profileMenuLayout)}`);
  assert.ok(profileMenuLayout.menuBottom <= profileMenuLayout.stageHeight, `Compact profile menu must fit inside stage: ${JSON.stringify(profileMenuLayout)}`);
  await page.locator('#host').screenshot({ path: path.join(outDir, 'compact-profile-open.png') });
  await page.locator('.cad-profile-pill').click();
  await page.waitForTimeout(100);

  // Click top-left assembly button and verify dropdown opens right underneath it, clear of bottom bar.
  const asmBtn = page.locator('.cad-assembly-btn');
  await asmBtn.click();
  await page.waitForTimeout(160);
  const asmLayout = await page.evaluate(() => {
    const stage = document.querySelector('.cad-stage')!.getBoundingClientRect();
    const btn = document.querySelector('.cad-assembly-btn')!.getBoundingClientRect();
    const menu = document.querySelector('.cad-assembly-menu')!.getBoundingClientRect();
    const bar = document.querySelector('.cad-hud > .cad-hud-group:last-child')!.getBoundingClientRect();
    return {
      btnBottom: Math.round(btn.bottom - stage.top),
      menuTop: Math.round(menu.top - stage.top),
      menuBottom: Math.round(menu.bottom - stage.top),
      menuWidth: Math.round(menu.width),
      menuHeight: Math.round(menu.height),
      barTop: Math.round(bar.top - stage.top),
      stageWidth: Math.round(stage.width),
      stageHeight: Math.round(stage.height),
    };
  });
  assert.ok(asmLayout.menuTop >= asmLayout.btnBottom + 4 && asmLayout.menuTop <= asmLayout.btnBottom + 10, `Assembly menu must open directly below top-left button: ${JSON.stringify(asmLayout)}`);
  assert.ok(asmLayout.menuBottom <= asmLayout.barTop - 2, `Assembly menu must stay above bottom toolbar: ${JSON.stringify(asmLayout)}`);
  assert.ok(asmLayout.menuHeight >= 110, `Assembly menu must be tall enough to read & click items: ${JSON.stringify(asmLayout)}`);
  assert.ok(asmLayout.menuWidth <= asmLayout.stageWidth * 0.5, `Assembly menu must not cover the whole preview: ${JSON.stringify(asmLayout)}`);

  await page.locator('#host').screenshot({ path: path.join(outDir, 'compact-assembly-open.png') });

  // Clicking a part inside the opened assembly menu selects it cleanly.
  await page.locator('.cad-assembly-menu .cad-part-chip').first().click();
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => (window as any).vp.state.selectedParts.size), 1);

  // Keep the export drawer open while moving the same viewport from the inline card to the full viewer.
  await asmBtn.click();
  await page.locator('.cad-clear-btn').click();
  await page.locator('.cad-hud [data-action="motion"]').click();
  await page.locator('.cad-timeline [data-motion="export"]').click();
  const exportButton = page.locator('[data-action="motion-export"]');
  await exportButton.click({ trial: true });

  // 2. Enlarge to full viewer (compact = false): full tools appear, including reworked Orbit icon!
  await page.setViewportSize({ width: 820, height: 540 });
  await page.evaluate(() => {
    const host = document.getElementById('host') as HTMLElement;
    host.style.width = '780px';
    (window as any).vp.setCompact(false);
  });
  await page.waitForTimeout(260);
  const fullMetrics = await page.evaluate(() => {
    const bar = document.querySelector('.cad-hud > .cad-hud-group:last-child') as HTMLElement;
    const btns = [...bar.querySelectorAll<HTMLButtonElement>('.cad-hud-btn')].filter((b) => b.offsetParent !== null);
    return { count: btns.length, keys: btns.map((b) => b.dataset.action || b.dataset.tool) };
  });
  assert.ok(fullMetrics.count >= 8, `Enlarged viewer must restore full toolbar: ${JSON.stringify(fullMetrics)}`);
  assert.ok(fullMetrics.keys.includes('orbit') && fullMetrics.keys.includes('brush') && fullMetrics.keys.includes('markup'), JSON.stringify(fullMetrics));
  await exportButton.click({ trial: true });
  await page.locator('.cad-timeline [data-motion="close"]').click();

  // Tight crop of the enlarged top toolbar showing the reworked Orbit icon (selected state).
  const hudBox = await page.locator('.cad-hud > .cad-hud-group:last-child').boundingBox();
  assert.ok(hudBox);
  await page.screenshot({
    path: path.join(outDir, 'enlarged-toolbar-orbit-icon.png'),
    clip: { x: Math.max(0, hudBox.x - 10), y: Math.max(0, hudBox.y - 8), width: hudBox.width + 20, height: hudBox.height + 16 },
  });

  assert.deepEqual(errors, [], `Unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('cad-compact-ui.mts PASS', JSON.stringify({ compactMetrics, asmLayout, fullCount: fullMetrics.count }));
} finally {
  await browser.close();
}
