import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const outDir = path.join(root, 'out', 'ui-review', 'atlas-alarm-clock');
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
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Atlas server did not become ready at ${url}`);
}

const port = await getFreePort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [path.join(root, 'scripts', 'ui-atlas.mjs'), `--port=${port}`], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverStderr = '';
server.stderr.on('data', (chunk) => { serverStderr += chunk.toString(); });

let browser;
try {
  await waitForServer(`${origin}/alarm-clock.html`);
  browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  async function openStages(theme) {
    await page.goto(`${origin}/#screens/radio`, { waitUntil: 'networkidle' });
    await page.locator(`button[data-theme="${theme}"]`).click();
    await page.getByRole('link', { name: 'Explore design stages' }).click();
    await page.locator('#wsTitle').waitFor();
  }
  await openStages('ink');

  const assertNoOverflow = async (label) => {
    const metrics = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(metrics.sw <= metrics.iw + 1, `${label} overflow: ${metrics.sw} > ${metrics.iw}`);
  };

  // Stage 1: Figma Industrial Design
  await page.locator('#wsTitle', { hasText: /Figma Prototype/i }).waitFor();
  await assertNoOverflow('desktop-figma');
  await page.screenshot({ path: path.join(outDir, '01-figma-ink.png') });
  await page.getByRole('button', { name: 'Warm Sand' }).click();
  await page.locator('#stageAction').click();
  assert.match(await page.locator('#wsStage').textContent(), /58 mm brass/);
  assert.match(await page.locator('#wsStage').textContent(), /R3\.0 mm/);

  // Stage 2: KiCad PCB
  await page.locator('#stageTabs button').nth(1).click();
  await page.locator('#wsTitle', { hasText: /KiCad/i }).waitFor();
  await assertNoOverflow('desktop-pcb');
  await page.screenshot({ path: path.join(outDir, '02-pcb-ink.png') });
  await page.locator('[data-part="U2 · MAX98357A I2S Amp"]').click();
  assert.match(await page.locator('#wsStage').textContent(), /MAX98357A/);
  await page.locator('#stageAction').click();
  assert.match(await page.locator('#wsStage').textContent(), /0 errors · 0 warnings/);

  // Stage 3: 3D CAD Enclosure
  await page.locator('#stageTabs button').nth(2).click();
  await page.locator('#wsTitle', { hasText: /Enclosure/i }).waitFor();
  await assertNoOverflow('desktop-cad');
  await page.screenshot({ path: path.join(outDir, '03-cad-ink.png') });
  const canvasBox = await page.locator('#cadCanvas').boundingBox();
  assert.ok(canvasBox && canvasBox.width > 100, 'CAD canvas visible');
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + canvasBox.width / 2 + 80, canvasBox.y + canvasBox.height / 2 - 30, { steps: 6 });
  await page.mouse.up();
  await page.locator('#stageAction').click();
  assert.match(await page.locator('#wsStage').textContent(), /2\.4 mm \(updated\)/);

  // Stage 4: Firmware Code
  await page.locator('#stageTabs button').nth(3).click();
  await page.locator('#wsTitle', { hasText: /Firmware/i }).waitFor();
  await assertNoOverflow('desktop-code');
  await page.locator('#stageAction').click();
  assert.match(await page.locator('#wsStage').textContent(), /perceptual_gain_q15/);
  await page.screenshot({ path: path.join(outDir, '04-code-ink.png') });

  // Stage 5: Audio Design
  await page.locator('#stageTabs button').nth(4).click();
  await page.locator('#wsTitle', { hasText: /Alarm Ringtones/i }).waitFor();
  await assertNoOverflow('desktop-audio');
  await page.screenshot({ path: path.join(outDir, '05-audio-ink.png') });
  await page.locator('#stageAction').click();
  assert.match(await page.locator('#wsStage').textContent(), /2\.40 s \(trimmed\)/);
  await page.screenshot({ path: path.join(outDir, '05-audio-trimmed-ink.png') });

  await openStages('paper');
  await page.waitForTimeout(150);
  const isLight = await page.locator('html').evaluate((el) => el.classList.contains('theme-light'));
  assert.equal(isLight, true, 'Stages open in Paper');
  await page.locator('#stageTabs button').nth(0).click();
  await page.locator('#wsTitle', { hasText: /Figma Prototype/i }).waitFor();
  await page.screenshot({ path: path.join(outDir, '06-figma-paper.png') });
  await page.locator('#stageTabs button').nth(2).click();
  await page.locator('#wsTitle', { hasText: /Enclosure/i }).waitFor();
  await page.screenshot({ path: path.join(outDir, '07-cad-paper.png') });

  // Narrow viewport 390x844
  await page.setViewportSize({ width: 390, height: 844 });
  await openStages('ink');
  await page.locator('#stageTabs button').nth(0).click();
  await page.locator('#wsTitle', { hasText: /Figma Prototype/i }).waitFor();
  await page.waitForTimeout(150);
  await assertNoOverflow('mobile-figma');
  await page.screenshot({ path: path.join(outDir, '08-mobile-figma.png') });

  await page.locator('#stageTabs button').nth(4).click();
  await page.locator('#wsTitle', { hasText: /Alarm Ringtones/i }).waitFor();
  await page.waitForTimeout(150);
  await assertNoOverflow('mobile-audio');
  await page.screenshot({ path: path.join(outDir, '09-mobile-audio.png') });

  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
  console.log('atlas-alarm-clock: PASS (all 5 stages, Ink + Paper themes, desktop + 390x844 mobile)');
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  if (serverStderr.trim()) console.error(serverStderr);
}
