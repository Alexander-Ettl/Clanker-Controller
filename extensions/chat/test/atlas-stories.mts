import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const outDir = path.join(root, 'out', 'ui-review', 'atlas-stories');
fs.mkdirSync(outDir, { recursive: true });

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Atlas server timeout at ${url}`);
}

const port = await getFreePort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [path.join(root, 'scripts', 'ui-atlas.mts'), `--port=${port}`], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
});

let browser;
try {
  await waitForServer(`${origin}/scenarios/radio.json`);
  browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });

  // Open via the Walkthrough tab: the Screens page shows one frame with the real chat UI.
  await page.goto(`${origin}/#screens/active`, { waitUntil: 'networkidle' });
  await page.locator('button[data-page="walkthrough"]').click();
  await page.locator('#page-screens').waitFor({ state: 'visible' });
  await page.locator('#screenTitle', { hasText: 'Build a radio' }).waitFor();
  assert.equal(await page.locator('#page-screens iframe').count(), 1, 'Screens shows a single chat frame');

  const chat = page.frameLocator('#chatFrame');
  await chat.locator('.msg-user').nth(9).waitFor({ timeout: 6000 });
  assert.equal(await chat.locator('.msg-user').count(), 10, 'radio story has 10 user turns');
  await page.screenshot({ path: path.join(outDir, 'radio-story-full.png') });

  // 1. Scroll through the PCB DXF (turn 3), enclosure OBJ (turn 5) and STL + STEP (turn 6) so real lazy hydration runs.
  await chat.locator('.msg-assistant', { hasText: 'takt-r1-pcb.dxf' }).scrollIntoViewIfNeeded();
  await chat.locator('.chat-media-card[data-path*="takt-r1-pcb.dxf"] .cad-canvas').waitFor({ timeout: 8000 });
  await chat.locator('.msg-assistant', { hasText: 'takt-r1-enclosure.obj' }).scrollIntoViewIfNeeded();
  await chat.locator('.chat-media-card[data-path*="takt-r1-enclosure.obj"] .cad-canvas').waitFor({ timeout: 8000 });
  const turn6 = chat.locator('.msg-assistant', { hasText: 'takt-r1-enclosure-rev2.step' }).first();
  await turn6.scrollIntoViewIfNeeded();
  await turn6.locator('.chat-media-card[data-path*="takt-r1-housing-print.stl"] .cad-canvas').waitFor({ timeout: 8000 });
  await turn6.locator('.chat-media-card[data-path*="takt-r1-enclosure-rev2.step"] .cad-canvas').waitFor({ timeout: 8000 });
  await page.waitForTimeout(250);
  assert.ok(await chat.locator('.cad-viewport .cad-canvas').count() >= 4, 'the chat renders at least 4 real CAD viewports (DXF + OBJ + STL + STEP)');

  // The STL and STEP canvases must have drawn geometry, not an empty or error state.
  for (const [label, loc] of [
    ['STL', turn6.locator('.chat-media-card[data-path*="takt-r1-housing-print.stl"]')],
    ['STEP', turn6.locator('.chat-media-card[data-path*="takt-r1-enclosure-rev2.step"]')],
  ]) {
    await loc.locator('.cad-status').waitFor({ state: 'hidden', timeout: 8000 });
    const drawn = await loc.locator('.cad-canvas').evaluate((canvas) => canvas.width > 100 && canvas.height > 100 && canvas.toDataURL('image/png').length > 2000);
    assert.equal(drawn, true, `${label} canvas rendered non-empty 3D geometry`);
  }
  await turn6.locator('.chat-media-card[data-path*="takt-r1-enclosure-rev2.step"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const stlStepBox = await page.locator('.panes').boundingBox();
  if (stlStepBox) {
    await page.screenshot({
      path: path.join(outDir, 'radio-stl-step-crop.png'),
      clip: { x: Math.max(0, Math.floor(stlStepBox.x)), y: Math.max(0, Math.floor(stlStepBox.y)), width: Math.ceil(stlStepBox.width), height: Math.min(720, Math.ceil(stlStepBox.height)) },
    });
  }

  // The OBJ assembly lists its parts and lets you pick one; the viewport orbits with the mouse.
  const objVp = chat.locator('.chat-media-card[data-path*="takt-r1-enclosure.obj"] .cad-viewport');
  await objVp.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(180);
  await objVp.locator('.cad-assembly-btn').click();
  await objVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).waitFor({ state: 'visible', timeout: 6000 });
  assert.equal((await objVp.locator('.cad-part-chip .cad-part-name').allTextContents()).length, 5, 'the OBJ lists its 5 parts');
  await objVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).click();
  assert.equal(await objVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).getAttribute('aria-pressed'), 'true');
  await objVp.locator('.cad-assembly-btn').click();
  const box = await objVp.locator('.cad-canvas').boundingBox();
  assert.ok(box && box.width > 120 && box.height > 100, 'CAD canvas has real dimensions');
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.42, { steps: 6 });
  await page.mouse.up();

  // 2. The + menu lists skills and the model picker opens.
  await chat.locator('#attachBtn').click();
  await chat.locator('#plusMenu').waitFor({ state: 'visible', timeout: 4000 });
  assert.match(await chat.locator('#plusMenu').textContent(), /web-frontend-design/);
  await chat.locator('#attachBtn').click();
  await chat.locator('#modelPill').click();
  await chat.locator('#modelMenu').waitFor({ state: 'visible', timeout: 4000 });
  await page.waitForTimeout(220);
  const panesBox = await page.locator('.panes').boundingBox();
  assert.ok(panesBox, 'chat frame visible');
  await page.screenshot({
    path: path.join(outDir, 'atlas-interactive-cad-crop.png'),
    clip: { x: Math.max(0, Math.floor(panesBox.x - 4)), y: Math.max(0, Math.floor(panesBox.y - 2)), width: Math.ceil(panesBox.width + 8), height: Math.ceil(panesBox.height + 2) },
  });
  await chat.locator('#modelPill').click();

  // Switch to Consultant brief right inside the Screens sidebar.
  await page.locator('#screenList button[data-id="consultant"]').click();
  await page.locator('#screenTitle', { hasText: 'Consultant brief' }).waitFor();
  await chat.locator('.msg-user').nth(5).waitFor({ timeout: 6000 });
  assert.equal(await chat.locator('.msg-user').count(), 6, 'consultant story has 6 user turns');
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, 'consultant-story-full.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('#chatFrame').isVisible(), true, 'the chat frame stays visible on a narrow screen');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', { name: 'Open Atlas menu' }).click();
  await page.getByRole('link', { name: 'Workflow guide' }).click();
  await page.getByRole('heading', { name: 'Consultant brief', exact: true }).waitFor();

  assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
  console.log('atlas-stories ok (interactive 3D OBJ, 2D DXF, STL and STEP previews, + menu and model picker in the real chat UI)');
} finally {
  await browser?.close();
  server.kill();
}
