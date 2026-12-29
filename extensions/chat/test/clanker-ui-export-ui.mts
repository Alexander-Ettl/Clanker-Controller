import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { exportUiBlockToFile } = require('../lib/clanker-ui-export.ts');

const outDir = process.env.CUI_EXPORT_SCREENSHOT_DIR
  ? path.resolve(process.env.CUI_EXPORT_SCREENSHOT_DIR)
  : path.resolve('out/ui-review/clanker-ui-export');
await fs.mkdir(outDir, { recursive: true });

const UNIT_ECON_GROUP = {
  type: 'group',
  layout: 'grid',
  title: 'Hardware Unit Economics Simulator',
  subtitle: 'Adjust ASP, BOM & volume to model gross margin and break-even',
  state: { asp: 249, bom: 78, units: 12000 },
  items: [
    {
      type: 'calc',
      title: 'Deal Parameters',
      inputs: [
        { name: 'asp', label: 'Unit Price (ASP)', min: 99, max: 499, step: 10, value: 249, prefix: '$' },
        { name: 'bom', label: 'Landed BOM', min: 30, max: 180, step: 2, value: 78, prefix: '$' },
        { name: 'units', label: 'Annual Volume', min: 1000, max: 30000, step: 1000, value: 12000 },
      ],
      outputs: [
        { label: 'Gross Margin', expr: '(asp - bom) / asp * 100', unit: '%', decimals: 1, highlight: true },
        { label: 'Annual Gross Profit', expr: '(asp - bom) * units / 1000', prefix: '$', unit: 'k', decimals: 0 },
      ],
    },
    {
      type: 'plot',
      title: 'Cumulative Profit vs Volume (k units)',
      domain: [0, 20],
      range: [-400, 2600],
      curves: [
        { label: 'Net profit ($k)', expr: '(asp - bom) * x - 350' },
        { label: 'Break-even', expr: '0' },
      ],
    },
    {
      type: 'metric',
      title: 'Key Figures',
      items: [
        { label: 'Unit Contribution', expr: 'asp - bom', prefix: '$', decimals: 0 },
        { label: 'Break-Even Units', expr: '350000 / (asp - bom)', decimals: 0 },
      ],
    },
  ],
};

const WIDGET_CODE = `
<style>
  .sim-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: center; }
  .sim-slider { display: grid; grid-template-columns: 92px 1fr 56px; gap: 10px; align-items: center; font-size: 12.2px; }
  .sim-slider output { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--ink); }
</style>
<div class="ck-stack">
  <div class="ck-kpis">
    <div class="ck-kpi"><div class="ck-kpi-label">Gross Margin</div><div class="ck-kpi-val" id="k-margin">68.7%</div><div class="ck-kpi-sub" id="k-contrib">$171 / unit</div></div>
    <div class="ck-kpi"><div class="ck-kpi-label">Annual Profit</div><div class="ck-kpi-val" id="k-profit">$1.70M</div><div class="ck-kpi-sub">After $350k NRE</div></div>
    <div class="ck-kpi"><div class="ck-kpi-label">Break-even</div><div class="ck-kpi-val" id="k-be">2,047</div><div class="ck-kpi-sub">Units shipped</div></div>
  </div>
  <div class="sim-grid">
    <div class="ck-stack-sm">
      <label class="sim-slider"><span class="ck-muted">ASP ($)</span><input id="s-asp" type="range" min="120" max="420" step="5" value="249"><output id="o-asp">$249</output></label>
      <label class="sim-slider"><span class="ck-muted">BOM ($)</span><input id="s-bom" type="range" min="35" max="160" step="1" value="78"><output id="o-bom">$78</output></label>
      <label class="sim-slider"><span class="ck-muted">Units</span><input id="s-units" type="range" min="1000" max="25000" step="500" value="12000"><output id="o-units">12k</output></label>
    </div>
    <div class="ck-well">
      <svg id="curve-svg" viewBox="0 0 320 130" width="320" height="130">
        <line x1="24" y1="95" x2="306" y2="95" stroke="var(--border-strong)" stroke-dasharray="3 3"/>
        <path id="profit-line" d="M24 114 L306 24" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round"/>
        <circle id="be-dot" cx="80" cy="95" r="4.5" fill="var(--pos)"/>
        <text x="28" y="18" fill="var(--muted)" font-size="11">Cumulative Profit Curve</text>
      </svg>
    </div>
  </div>
  <canvas id="mix-canvas"></canvas>
</div>
<script>
  const aspEl = document.getElementById('s-asp');
  const bomEl = document.getElementById('s-bom');
  const unitsEl = document.getElementById('s-units');
  const canvas = document.getElementById('mix-canvas');
  function draw() {
    const asp = Number(aspEl.value);
    const bom = Number(bomEl.value);
    const units = Number(unitsEl.value);
    const contrib = Math.max(1, asp - bom);
    const margin = ((asp - bom) / asp) * 100;
    const profit = contrib * units - 350000;
    const be = Math.ceil(350000 / contrib);
    document.getElementById('o-asp').textContent = '$' + asp;
    document.getElementById('o-bom').textContent = '$' + bom;
    document.getElementById('o-units').textContent = (units / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
    document.getElementById('k-margin').textContent = margin.toFixed(1) + '%';
    document.getElementById('k-contrib').textContent = '$' + contrib + ' / unit';
    document.getElementById('k-profit').textContent = '$' + (profit / 1e6).toFixed(2) + 'M';
    document.getElementById('k-be').textContent = be.toLocaleString();
    const yEnd = Math.max(16, Math.min(115, 95 - (profit / 3500000) * 78));
    document.getElementById('profit-line').setAttribute('d', 'M24 114 L306 ' + yEnd.toFixed(1));
    const xBe = Math.max(28, Math.min(300, 24 + (be / units) * 282));
    document.getElementById('be-dot').setAttribute('cx', xBe.toFixed(1));
    const fit = window.clanker.fitCanvas(canvas, 44);
    if (fit && fit.ctx) {
      const t = window.clanker.tokens();
      const ctx = fit.ctx;
      ctx.clearRect(0, 0, fit.width, fit.height);
      const bomW = Math.max(12, (bom / asp) * (fit.width - 20));
      ctx.fillStyle = t.amber || '#e2a052';
      ctx.fillRect(10, 14, bomW, 14);
      ctx.fillStyle = t.pos || '#69a98e';
      ctx.fillRect(10 + bomW + 4, 14, Math.max(12, fit.width - 24 - bomW), 14);
    }
  }
  aspEl.addEventListener('input', draw);
  bomEl.addEventListener('input', draw);
  unitsEl.addEventListener('input', draw);
  window.clanker.onTheme(draw);
  draw();
</script>
`.trim();

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'chrome' : undefined });
const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-export-e2e-'));

try {
  // ---- PART A: Real Clanker Webview right-click export flow ----
  const { page, problems } = await openChat(browser, { width: 900, height: 920, scale: 2, realTime: true });
  const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  await page.evaluate(() => {
    document.body.classList.remove('vscode-light', 'vscode-dark');
    document.body.classList.add('vscode-dark');
  });

  const md = [
    'Here is your hardware unit economics simulator:',
    '',
    '```clanker-ui',
    JSON.stringify(UNIT_ECON_GROUP, null, 2),
    '```',
    '',
    '```clanker-widget title="Margin & Break-Even Lab"',
    WIDGET_CODE,
    '```',
    '',
    '```clanker-ui',
    JSON.stringify({ type: 'secure', title: 'Private Key Transfer' }),
    '```',
  ].join('\n');

  await send({ type: 'userMessage', text: 'Build a hardware unit economics simulator' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
  await send({ type: 'delta', text: md });
  await send({ type: 'turn_complete' });

  const groupCard = page.locator('.cui-card.cui-type-group');
  const widgetCard = page.locator('.cui-card.cui-type-widget');
  const secureCard = page.locator('.cui-card.cui-type-secure');
  await groupCard.waitFor();
  await widgetCard.waitFor();
  await secureCard.waitFor();

  // Wait for widget iframe to finish rendering and reporting mediaCaps.
  const widgetFrame = widgetCard.frameLocator('iframe.cui-widget-frame');
  await widgetFrame.locator('#curve-svg').waitFor();
  await page.waitForTimeout(250);

  // 1. Right-click clanker-ui group block and verify Visual actions menu
  await groupCard.locator('.cui-title').click({ button: 'right' });
  const menu = page.locator('.copy-menu, .context-menu, [role="menu"]').first();
  await menu.waitFor();
  const uiActions = await menu.locator('[data-action]').evaluateAll((els) => els.map((e) => e.getAttribute('data-action')));
  assert.ok(uiActions.includes('export-html'), `expected export-html in ${JSON.stringify(uiActions)}`);
  assert.ok(uiActions.includes('download-svg'), `expected download-svg in ${JSON.stringify(uiActions)}`);
  assert.ok(uiActions.includes('export-json'), `expected export-json in ${JSON.stringify(uiActions)}`);
  assert.ok(uiActions.includes('copy-code-block'), `expected copy-code-block in ${JSON.stringify(uiActions)}`);
  assert.ok(uiActions.includes('inspect-json'), `expected inspect-json in ${JSON.stringify(uiActions)}`);

  // Tightly cropped screenshot of the right-click export menu on the clanker-ui simulator
  const groupBox = await groupCard.boundingBox();
  const menuBox = await menu.boundingBox();
  if (groupBox && menuBox) {
    const clipX = Math.max(0, Math.floor(Math.min(groupBox.x, menuBox.x) - 12));
    const clipY = Math.max(0, Math.floor(Math.min(groupBox.y, menuBox.y) - 12));
    const clipR = Math.min(900, Math.ceil(Math.max(groupBox.x + groupBox.width, menuBox.x + menuBox.width) + 12));
    const clipB = Math.min(920, Math.ceil(Math.max(groupBox.y + 340, menuBox.y + menuBox.height) + 12));
    await page.screenshot({
      path: path.join(outDir, 'context-menu-ui.png'),
      clip: { x: clipX, y: clipY, width: Math.max(200, clipR - clipX), height: Math.max(180, clipB - clipY) },
      animations: 'disabled',
    });
  }

  // Click Export standalone HTML…
  await menu.locator('[data-action="export-html"]').click();
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'exportUiBlock' && m.format === 'html' && m.kind === 'ui'));

  // Click Export JSON…
  await groupCard.locator('.cui-title').click({ button: 'right' });
  await menu.waitFor();
  await menu.locator('[data-action="export-json"]').click();
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'exportUiBlock' && m.format === 'json' && m.kind === 'ui'));

  // Click Download SVG…
  await groupCard.locator('.cui-type-plot').click({ button: 'right' });
  await menu.waitFor();
  await menu.locator('[data-action="download-svg"]').click();
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'downloadAttachment' && /\.svg$/i.test(m.name) && /^data:image\/svg\+xml;base64,/.test(m.dataUrl)));

  // 2. Right-click INSIDE the sandboxed clanker-widget iframe!
  await widgetCard.scrollIntoViewIfNeeded();
  await widgetFrame.locator('#curve-svg').click({ button: 'right' });
  await menu.waitFor();
  const widgetActions = await menu.locator('[data-action]').evaluateAll((els) => els.map((e) => e.getAttribute('data-action')));
  assert.ok(widgetActions.includes('export-html'), `widget export-html missing: ${JSON.stringify(widgetActions)}`);
  assert.ok(widgetActions.includes('download-svg'), `widget download-svg missing: ${JSON.stringify(widgetActions)}`);
  assert.ok(widgetActions.includes('download-png'), `widget download-png missing: ${JSON.stringify(widgetActions)}`);
  assert.ok(widgetActions.includes('export-code'), `widget export-code missing: ${JSON.stringify(widgetActions)}`);
  assert.ok(widgetActions.includes('copy-code-block'), `widget copy-code-block missing: ${JSON.stringify(widgetActions)}`);

  // Tightly cropped screenshot of right-click menu over the sandboxed widget iframe
  const wBox = await widgetCard.boundingBox();
  const wMenuBox = await menu.boundingBox();
  if (wBox && wMenuBox) {
    const clipX = Math.max(0, Math.floor(Math.min(wBox.x, wMenuBox.x) - 12));
    const clipY = Math.max(0, Math.floor(Math.min(wBox.y, wMenuBox.y) - 12));
    const clipR = Math.min(900, Math.ceil(Math.max(wBox.x + wBox.width, wMenuBox.x + wMenuBox.width) + 12));
    const clipB = Math.min(920, Math.ceil(Math.max(wBox.y + wBox.height, wMenuBox.y + wMenuBox.height) + 12));
    await page.screenshot({
      path: path.join(outDir, 'context-menu-widget.png'),
      clip: { x: clipX, y: clipY, width: Math.max(200, clipR - clipX), height: Math.max(180, clipB - clipY) },
      animations: 'disabled',
    });
  }

  // Trigger Download SVG from inside the widget iframe!
  const beforeDl = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'downloadAttachment').length);
  await menu.locator('[data-action="download-svg"]').click();
  await page.waitForFunction((prev) => (window as any).sent.filter((m: any) => m.type === 'downloadAttachment').length > prev, beforeDl);
  const lastWidgetSvg = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'downloadAttachment'));
  assert.match(lastWidgetSvg.name, /\.svg$/i);
  assert.match(lastWidgetSvg.dataUrl, /^data:image\/svg\+xml;base64,/);

  // Trigger Download PNG from widget canvas!
  await widgetFrame.locator('#mix-canvas').click({ button: 'right' });
  await menu.waitFor();
  const beforePng = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'downloadAttachment').length);
  await menu.locator('[data-action="download-png"]').click();
  await page.waitForFunction((prev) => (window as any).sent.filter((m: any) => m.type === 'downloadAttachment').length > prev, beforePng);
  const lastWidgetPng = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'downloadAttachment'));
  assert.match(lastWidgetPng.name, /\.png$/i);
  assert.match(lastWidgetPng.dataUrl, /^data:image\/png;base64,/);

  // 3. Verify Secure block NEVER shows export actions
  await secureCard.scrollIntoViewIfNeeded();
  await secureCard.click({ button: 'right' });
  await page.waitForTimeout(120);
  const secureHasExport = await page.locator('[data-action="export-html"], [data-action="export-json"], [data-action="copy-code-block"]').count();
  assert.equal(secureHasExport, 0, 'Secure Transfer blocks must never offer export actions');

  assert.deepEqual(problems, [], `zero webview console/page errors: ${JSON.stringify(problems)}`);
  await page.close();

  // ---- PART B: Open exported standalone single-file HTMLs directly in Chrome ----
  const uiHtmlFile = path.join(tmpDir, 'unit-econ-ui.html');
  const widgetHtmlFile = path.join(tmpDir, 'unit-econ-widget.html');
  exportUiBlockToFile(JSON.stringify(UNIT_ECON_GROUP), uiHtmlFile, { theme: 'dark' });
  exportUiBlockToFile(WIDGET_CODE, widgetHtmlFile, { kind: 'widget', title: 'Margin & Break-Even Lab', theme: 'dark' });

  for (const [label, filePath, isWidget] of [
    ['standalone-ui', uiHtmlFile, false],
    ['standalone-widget', widgetHtmlFile, true],
  ] as const) {
    const p = await browser.newPage({ viewport: { width: 920, height: 680 }, deviceScaleFactor: 2 });
    const errs: string[] = [];
    const externalReqs: string[] = [];
    p.on('pageerror', (e) => errs.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    p.on('request', (req) => {
      const u = req.url();
      if (!u.startsWith('file://') && !u.startsWith('data:') && !u.startsWith('blob:')) externalReqs.push(u);
    });

    await p.goto(pathToFileURL(filePath).href, { waitUntil: 'load' });
    if (isWidget) {
      await p.locator('#k-margin').waitFor();
      const beforeMargin = await p.locator('#k-margin').textContent();
      await p.locator('#s-asp').fill('320');
      await p.locator('#s-asp').dispatchEvent('input');
      const afterMargin = await p.locator('#k-margin').textContent();
      assert.notEqual(afterMargin, beforeMargin, 'exported widget slider updates live offline');
      assert.equal(await p.locator('#clanker-download-svg').isVisible(), true);
      assert.equal(await p.locator('#clanker-download-png').isVisible(), true);
    } else {
      await p.locator('.cui-card.cui-type-group').waitFor();
      const valBefore = await p.locator('.cui-metric-val').first().textContent();
      await p.locator('input[data-input="asp"]').fill('329');
      await p.locator('input[data-input="asp"]').dispatchEvent('input');
      const valAfter = await p.locator('.cui-metric-val').first().textContent();
      assert.notEqual(valAfter, valBefore, 'exported clanker-ui group slider updates sibling metrics & plot live offline');
      assert.equal(await p.locator('#clanker-download-svg').isVisible(), true);
    }

    await p.screenshot({ path: path.join(outDir, `${label}-dark.png`), fullPage: false, animations: 'disabled' });
    await p.locator('#clanker-toggle-theme').click();
    assert.equal(await p.evaluate(() => document.body.classList.contains('vscode-light')), true, `${label} switches to light theme`);
    await p.screenshot({ path: path.join(outDir, `${label}-light.png`), fullPage: false, animations: 'disabled' });

    assert.deepEqual(externalReqs, [], `${label} must make zero external network requests`);
    assert.deepEqual(errs, [], `${label} must have zero console/page errors: ${JSON.stringify(errs)}`);
    await p.close();
  }

  console.log('clanker-ui-export-ui: PASS (webview context menus + widget iframe capture + standalone HTML dark/light)');
} finally {
  await browser.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
}
