import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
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
const server = spawn(process.execPath, [path.join(root, 'scripts', 'ui-atlas.mjs'), `--port=${port}`], {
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

  // Open via Walkthrough tab button -> must use page-screens with Today + Target Clanker frames
  await page.goto(`${origin}/#screens/active`, { waitUntil: 'networkidle' });
  await page.locator('button[data-page="walkthrough"]').click();
  await page.locator('#page-screens').waitFor({ state: 'visible' });
  await page.locator('#screenTitle', { hasText: 'Build a radio' }).waitFor();

  const targetFrame = page.frameLocator('#targetFrame');
  await targetFrame.locator('.turn-user').nth(9).waitFor({ timeout: 6000 });
  assert.equal(await targetFrame.locator('.turn-user').count(), 10, 'radio story has 10 user turns');
  assert.equal(await targetFrame.locator('.turn-ai').count(), 10, 'radio story has 10 AI turns');
  assert.match(await targetFrame.locator('#threadCol').textContent(), /takt-r1-housing-print\.stl/);
  assert.match(await targetFrame.locator('#threadCol').textContent(), /takt-r1-jlcpcb-gerbers\.zip/);
  assert.match(await targetFrame.locator('#threadCol').textContent(), /takt-r1-fw\.bin/);

  // Wait for real v0.2 bridge to hydrate the same 10-turn chat on the left pane
  const todayFrame = page.frameLocator('#todayFrame');
  await todayFrame.locator('.msg-user').nth(9).waitFor({ timeout: 6000 });

  // 1. Scroll both panes through PCB DXF (Turn 3) and Enclosure OBJ (Turn 5) so real lazy hydration runs
  await todayFrame.locator('.msg-assistant', { hasText: 'takt-r1-pcb.dxf' }).scrollIntoViewIfNeeded();
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-pcb.dxf"]').scrollIntoViewIfNeeded();
  await todayFrame.locator('.chat-media-card[data-path*="takt-r1-pcb.dxf"] .cad-canvas').waitFor({ timeout: 8000 });
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-pcb.dxf"] .cad-canvas').waitFor({ timeout: 8000 });

  await todayFrame.locator('.msg-assistant', { hasText: 'takt-r1-enclosure.obj' }).scrollIntoViewIfNeeded();
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-enclosure.obj"]').scrollIntoViewIfNeeded();
  await todayFrame.locator('.chat-media-card[data-path*="takt-r1-enclosure.obj"] .cad-canvas').waitFor({ timeout: 8000 });
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-enclosure.obj"] .cad-canvas').waitFor({ timeout: 8000 });

  // Also verify Turn 6 STL + STEP previews hydrate and render in BOTH panes.
  const todayTurn6 = todayFrame.locator('.msg-assistant', { hasText: 'takt-r1-enclosure-rev2.step' }).first();
  await todayTurn6.scrollIntoViewIfNeeded();
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-housing-print.stl"]').scrollIntoViewIfNeeded();
  await todayTurn6.locator('.chat-media-card[data-path*="takt-r1-housing-print.stl"] .cad-canvas').waitFor({ timeout: 8000 });
  await todayTurn6.locator('.chat-media-card[data-path*="takt-r1-enclosure-rev2.step"] .cad-canvas').waitFor({ timeout: 8000 });
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-housing-print.stl"] .cad-canvas').waitFor({ timeout: 8000 });
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-enclosure-rev2.step"] .cad-canvas').waitFor({ timeout: 8000 });
  await page.waitForTimeout(250);

  assert.equal(await targetFrame.locator('.cad-viewport .cad-canvas').count(), 4, 'Target v0.3 renders 4 real CAD viewports (DXF + OBJ + STL + STEP)');
  assert.ok(await todayFrame.locator('.cad-viewport .cad-canvas').count() >= 4, 'Today v0.2 renders at least 4 real CAD viewports (DXF + OBJ + STL + STEP)');

  // Confirm Turn 6 STL & STEP canvases actually drew geometry (not empty/error states).
  for (const [label, loc] of [
    ['Today STL', todayTurn6.locator('.chat-media-card[data-path*="takt-r1-housing-print.stl"]')],
    ['Today STEP', todayTurn6.locator('.chat-media-card[data-path*="takt-r1-enclosure-rev2.step"]')],
    ['Target STL', targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-housing-print.stl"]')],
    ['Target STEP', targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-enclosure-rev2.step"]')],
  ]) {
    await loc.locator('.cad-status').waitFor({ state: 'hidden', timeout: 8000 });
    const drawn = await loc.locator('.cad-canvas').evaluate((canvas) => canvas.width > 100 && canvas.height > 100 && canvas.toDataURL('image/png').length > 2000);
    assert.equal(drawn, true, `${label} canvas rendered non-empty 3D geometry`);
  }

  // Tight screenshot of Turn 6 STL + STEP previews in both panes.
  await todayTurn6.locator('.chat-media-card[data-path*="takt-r1-enclosure-rev2.step"]').scrollIntoViewIfNeeded();
  await targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-enclosure-rev2.step"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const stlStepBox = await page.locator('.panes').boundingBox();
  if (stlStepBox) {
    await page.screenshot({
      path: path.join(outDir, 'radio-stl-step-crop.png'),
      clip: { x: Math.max(0, Math.floor(stlStepBox.x)), y: Math.max(0, Math.floor(stlStepBox.y)), width: Math.ceil(stlStepBox.width), height: Math.min(720, Math.ceil(stlStepBox.height)) },
    });
  }

  // Verify identical 5 OBJ parts in BOTH Today (v0.2) and Target (v0.3) via the assembly dropdown.
  const targetObjVp = targetFrame.locator('.story-cad-card[data-cad-file*="takt-r1-enclosure.obj"] .cad-viewport');
  const todayObjVp = todayFrame.locator('.chat-media-card[data-path*="takt-r1-enclosure.obj"] .cad-viewport');
  await todayObjVp.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await targetObjVp.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(180);

  await todayObjVp.locator('.cad-assembly-btn').click();
  await todayObjVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).waitFor({ state: 'visible', timeout: 6000 });
  const todayParts = await todayObjVp.locator('.cad-part-chip .cad-part-name').allTextContents();
  await todayObjVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).click();
  assert.equal(await todayObjVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).getAttribute('aria-pressed'), 'true');
  await todayObjVp.locator('.cad-assembly-btn').click();

  await targetObjVp.locator('.cad-assembly-btn').click();
  await targetObjVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).waitFor({ state: 'visible', timeout: 6000 });
  const targetParts = await targetObjVp.locator('.cad-part-chip .cad-part-name').allTextContents();
  assert.deepEqual(targetParts, todayParts, 'Today (v0.2) and Target (v0.3) show identical OBJ parts from the same file');
  await targetObjVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).click();
  assert.equal(await targetObjVp.locator('.cad-part-chip', { hasText: 'Tuning_Knob' }).getAttribute('aria-pressed'), 'true');
  await targetObjVp.locator('.cad-assembly-btn').click();

  for (const vp of [todayObjVp, targetObjVp]) {
    const box = await vp.locator('.cad-canvas').boundingBox();
    assert.ok(box && box.width > 120 && box.height > 100, 'CAD canvas has real dimensions');
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.42, { steps: 6 });
    await page.mouse.up();
  }

  // Verify Paint button opens real markup editor in Target v0.3, then close it
  await targetObjVp.locator('.cad-hud-btn[data-action="markup"]').click();
  await targetFrame.locator('.markup-editor').waitFor({ state: 'visible', timeout: 4000 });
  await targetFrame.locator('.markup-editor button:has-text("Cancel"), .markup-editor .markup-cancel, .markup-editor .markup-close').first().click();

  // 2. Test interactive "+" button & "Sonnet High" model picker in BOTH panes
  await todayFrame.locator('#attachBtn').click();
  await todayFrame.locator('#plusMenu').waitFor({ state: 'visible', timeout: 4000 });
  assert.match(await todayFrame.locator('#plusMenu').textContent(), /web-frontend-design/);
  await todayFrame.locator('#attachBtn').click();

  await todayFrame.locator('#modelPill').click();
  await todayFrame.locator('#modelMenu').waitFor({ state: 'visible', timeout: 4000 });
  await todayFrame.locator('#modelPill').click();

  await targetFrame.locator('#plusBtn').click();
  await targetFrame.locator('#plusPop').waitFor({ state: 'visible', timeout: 4000 });
  assert.match(await targetFrame.locator('#plusPop').textContent(), /web-frontend-design/);
  await targetFrame.locator('#plusPop button', { hasText: 'Attach takt-r1-enclosure.obj' }).click();
  await targetFrame.locator('#composerChips .comp-chip', { hasText: 'takt-r1-enclosure.obj' }).waitFor({ state: 'visible', timeout: 3000 });

  await targetFrame.locator('#modelPick').click();
  await targetFrame.locator('#modelPop').waitFor({ state: 'visible', timeout: 4000 });
  await targetFrame.locator('#modelPop [data-model-id="claude-opus-5-5-medium"]').click();
  assert.match(await targetFrame.locator('#modelPickLabel').textContent(), /Claude Opus 5\.5 Medium/);

  // Re-open the + menu on the left pane & model picker on the right pane for visual proof alongside both identical 3D OBJ viewports
  await todayFrame.locator('#attachBtn').click();
  await todayFrame.locator('#plusMenu').waitFor({ state: 'visible', timeout: 4000 });
  await targetFrame.locator('#modelPick').click();
  await targetFrame.locator('#modelPop').waitFor({ state: 'visible', timeout: 4000 });
  await page.waitForTimeout(220);

  const panesBox = await page.locator('.panes').boundingBox();
  assert.ok(panesBox, 'side-by-side panes visible');
  await page.screenshot({
    path: path.join(outDir, 'atlas-interactive-cad-crop.png'),
    clip: { x: Math.max(0, Math.floor(panesBox.x - 4)), y: Math.max(0, Math.floor(panesBox.y - 2)), width: Math.ceil(panesBox.width + 8), height: Math.ceil(panesBox.height + 2) },
  });
  await page.screenshot({ path: path.join(outDir, 'radio-story-full.png') });

  // Close menus before switching screen
  await todayFrame.locator('#attachBtn').click();
  await targetFrame.locator('#modelPick').click();

  // Switch to Consultant brief right inside Screens sidebar
  await page.locator('#screenList button[data-id="consultant"]').click();
  await page.locator('#screenTitle', { hasText: 'Consultant brief' }).waitFor();
  await targetFrame.locator('.turn-user').nth(5).waitFor({ timeout: 6000 });
  assert.equal(await targetFrame.locator('.turn-user').count(), 6, 'consultant story has 6 user turns');
  await todayFrame.locator('.msg-user').nth(5).waitFor({ timeout: 6000 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, 'consultant-story-full.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [mode, other] of [['target', 'today'], ['today', 'target']]) {
    await page.locator(`[data-compare="${mode}"]`).click();
    assert.equal(await page.locator(`#${mode}Frame`).isVisible(), true);
    assert.equal(await page.locator(`#${other}Frame`).isVisible(), false);
    assert.equal(await page.locator(`[data-compare="${mode}"]`).getAttribute('aria-checked'), 'true');
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('link', { name: 'Workflow guide' }).click();
  await page.getByRole('heading', { name: 'Consultant brief', exact: true }).waitFor();

  assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
  console.log('atlas-stories ok (identical interactive 3D OBJ + 2D DXF + working + menu & model picker in Today v0.2 and Target v0.3)');
} finally {
  await browser?.close();
  server.kill();
}
