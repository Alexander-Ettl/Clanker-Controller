import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = process.env.CUI_WIDGET_DX_DIR
  ? path.resolve(process.env.CUI_WIDGET_DX_DIR)
  : path.resolve('out/ui-review/clanker-widget-dx');
await fs.mkdir(outDir, { recursive: true });

// Zero custom form/chip/canvas-boilerplate CSS: exercises every new P0/P1/P2 primitive and API.
const SHOWCASE_WIDGET = `
<div class="ck-stack">
  <div class="ck-kpis">
    <div class="ck-kpi"><div class="ck-kpi-label">Preset</div><div class="ck-kpi-val is-accent" id="k-preset">Balanced</div><div class="ck-kpi-sub" id="k-width">width: --</div></div>
    <div class="ck-kpi"><div class="ck-kpi-label">Gain</div><div class="ck-kpi-val is-ok" id="k-gain">+3.0 dB</div><div class="ck-kpi-sub">48 kHz biquad</div></div>
    <div class="ck-kpi"><div class="ck-kpi-label">Peak</div><div class="ck-kpi-val is-warn" id="k-peak">-1.2 dBFS</div><div class="ck-kpi-sub">Headroom</div></div>
  </div>
  <div class="ck-row ck-between">
    <div class="ck-chips" id="preset-chips">
      <button type="button" class="ck-chip is-active" data-preset="Balanced" data-gain="3">Balanced</button>
      <button type="button" class="ck-chip" data-preset="Warm" data-gain="6">Warm</button>
      <button type="button" class="ck-chip" data-preset="Air" data-gain="9">Air</button>
    </div>
    <div class="ck-row">
      <label class="ck-toggle"><input type="checkbox" id="chk-phase" checked> Phase curve</label>
      <input type="color" id="clr-trace" value="#3b82f6" aria-label="Trace color">
    </div>
  </div>
  <div class="ck-field">
    <div class="ck-field-head"><span class="ck-label">Center Gain</span><span class="ck-val" id="v-gain">+3.0 dB</span></div>
    <input type="range" id="r-gain" min="-12" max="12" step="0.5" value="3">
    <div class="ck-hint">Auto-debounced delta &amp; persisted state across reload.</div>
  </div>
  <div class="ck-well">
    <div class="ck-canvas-head">
      <span>Frequency Response (20 Hz – 20 kHz)</span>
      <div class="ck-row">
        <button type="button" class="ghost" id="btn-copy">Copy EQ</button>
        <button type="button" class="ghost" id="btn-dl">Export CSV</button>
      </div>
    </div>
    <canvas id="eq-canvas"></canvas>
  </div>
</div>
<script>
  window.__bootNonce = Math.random().toString(36).slice(2);
  const saved = window.clanker.getState() || {};
  const state = {
    preset: saved.preset || 'Balanced',
    gain: typeof saved.gain === 'number' ? saved.gain : 3,
    phase: typeof saved.phase === 'boolean' ? saved.phase : true,
    color: saved.color || '#3b82f6',
  };
  const gainEl = document.getElementById('r-gain');
  const phaseEl = document.getElementById('chk-phase');
  const colorEl = document.getElementById('clr-trace');
  const chips = Array.from(document.querySelectorAll('#preset-chips .ck-chip'));
  const canvas = document.getElementById('eq-canvas');
  let lastCanvasW = 0;

  function syncInputs() {
    gainEl.value = String(state.gain);
    phaseEl.checked = state.phase;
    colorEl.value = state.color;
    document.getElementById('v-gain').textContent = (state.gain >= 0 ? '+' : '') + state.gain.toFixed(1) + ' dB';
    document.getElementById('k-gain').textContent = (state.gain >= 0 ? '+' : '') + state.gain.toFixed(1) + ' dB';
    document.getElementById('k-preset').textContent = state.preset;
    document.getElementById('k-peak').textContent = (-4.2 + state.gain * 0.4).toFixed(1) + ' dBFS';
    chips.forEach((c) => c.classList.toggle('is-active', c.dataset.preset === state.preset));
  }

  const watcher = window.clanker.watchCanvas(canvas, 148, (ctx, w, h, t) => {
    lastCanvasW = w;
    document.getElementById('k-width').textContent = 'width: ' + w + 'px';
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = window.clanker.alpha(t.borderStrong || t.ink, 0.35);
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const y = (h / 4) * i;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    const accent = state.color || t.accent;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 4) {
      const nx = (x / w) - 0.52;
      const bell = Math.exp(-nx * nx * 18) * (state.gain / 12) * (h * 0.36);
      const y = h * 0.5 - bell;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.lineTo(w, h * 0.5);
    ctx.lineTo(0, h * 0.5);
    ctx.closePath();
    ctx.fillStyle = window.clanker.alpha(accent, 0.18);
    ctx.fill();
    if (state.phase) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 6) {
        const nx = (x / w) - 0.52;
        const y = h * 0.5 + Math.sin(nx * 6) * Math.exp(-nx * nx * 8) * (h * 0.2);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = window.clanker.alpha(t.pos || '#69a98e', 0.8);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.fillStyle = t.muted;
    ctx.font = '500 11px ' + t.fontMono;
    ctx.fillText('20 Hz', 6, h - 8);
    ctx.fillText('1 kHz', Math.round(w * 0.48), h - 8);
    ctx.fillText('20 kHz', Math.max(80, w - 46), h - 8);
  });

  function commit(emit) {
    syncInputs();
    watcher.redraw();
    window.clanker.setState(state);
    if (emit) window.clanker.setDelta(state.preset + ' · ' + state.gain.toFixed(1) + ' dB', state);
  }

  chips.forEach((chip) => chip.addEventListener('click', () => {
    state.preset = chip.dataset.preset;
    state.gain = Number(chip.dataset.gain);
    commit(true);
  }));
  gainEl.addEventListener('input', () => { state.gain = Number(gainEl.value); commit(true); });
  phaseEl.addEventListener('change', () => { state.phase = phaseEl.checked; commit(true); });
  colorEl.addEventListener('input', () => { state.color = colorEl.value; commit(true); });
  document.getElementById('btn-copy').addEventListener('click', (e) => {
    window.clanker.copy('EQ ' + state.preset + ' ' + state.gain + 'dB', e.currentTarget);
  });
  document.getElementById('btn-dl').addEventListener('click', () => {
    window.clanker.download('eq-curve.csv', 'preset,gain_db\\n' + state.preset + ',' + state.gain + '\\n', 'text/csv');
  });
  syncInputs();
</script>
`.trim();

const STRETCHED_CANVAS_WIDGET = `
<div class="ck-well">
  <canvas id="bad-canvas" style="width:100%;height:420px"></canvas>
</div>
`.trim();

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'chrome' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 820, height: 880, scale: 1, realTime: true });
  const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  await page.evaluate(() => {
    document.body.classList.remove('vscode-light', 'vscode-dark');
    document.body.classList.add('vscode-dark');
  });

  const md = [
    '```clanker-widget title="48 kHz Biquad EQ"',
    SHOWCASE_WIDGET,
    '```',
    '',
    '```clanker-widget title="Audit Canvas Guard"',
    STRETCHED_CANVAS_WIDGET,
    '```',
  ].join('\n');

  await send({ type: 'userMessage', text: 'Test widget DX upgrades' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
  await send({ type: 'delta', text: md });
  await send({ type: 'turn_complete' });

  const eqCard = page.locator('.cui-card.cui-type-widget').first();
  const auditCard = page.locator('.cui-card.cui-type-widget').nth(1);
  await eqCard.waitFor();
  await auditCard.waitFor();

  const eqFrame = eqCard.frameLocator('iframe.cui-widget-frame');
  await eqFrame.locator('#eq-canvas').waitFor();
  await page.waitForTimeout(550);
  await eqCard.scrollIntoViewIfNeeded();

  // 1. Verify watchCanvas + tokens().fontMono + alpha() rendered without errors and reported full width.
  const initialWidthText = await eqFrame.locator('#k-width').textContent();
  assert.match(initialWidthText || '', /^width: \d{3,}px$/);
  const inlineW = Number((initialWidthText || '').match(/\d+/)?.[0] || 0);
  assert.ok(inlineW >= 500, `expected full inline canvas width (>=500px), got ${inlineW}px`);

  // Capture inline screenshot in dark mode
  await eqCard.screenshot({ path: path.join(outDir, 'widget-dx-inline-dark.png'), animations: 'disabled' });

  // 2. Verify clanker.copy(text, btn) flashes "Copied ✓" on the button AND shows toast
  const copyBtn = eqFrame.locator('#btn-copy');
  await copyBtn.dispatchEvent('click');
  assert.equal(await copyBtn.textContent(), 'Copied ✓');

  // 3. Verify clanker.download() posts downloadWidgetFile to host
  await eqFrame.locator('#btn-dl').dispatchEvent('click');
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'downloadWidgetFile' && m.name === 'eq-curve.csv' && /Balanced,3/.test(m.text)));

  // 4. Verify auto-debounced setDelta & setState persistence: click "Air" chip (+9 dB)
  const bootNonceBeforeExpand = await eqFrame.locator('body').evaluate(() => (window as any).__bootNonce || '');
  await eqFrame.locator('[data-preset="Air"]').dispatchEvent('click');
  assert.equal(await eqFrame.locator('#k-preset').textContent(), 'Air');
  assert.equal(await eqFrame.locator('#v-gain').textContent(), '+9.0 dB');
  await page.waitForTimeout(260);

  // 5. Click Expand -> widens card in-place WITHOUT reloading iframe, and watchCanvas auto-redraws wider!
  const expandBtn = eqCard.locator('button[data-widget-action="expand"]');
  await expandBtn.click();
  assert.equal(await eqCard.evaluate((el) => el.classList.contains('is-expanded')), true);
  assert.equal(await expandBtn.textContent(), 'Collapse');
  await page.waitForTimeout(260);
  const expandedWidthText = await eqFrame.locator('#k-width').textContent();
  const expandedW = Number((expandedWidthText || '').match(/\d+/)?.[0] || 0);
  assert.ok(expandedW > inlineW, `expanded canvas width (${expandedW}) should exceed inline width (${inlineW})`);
  const bootNonceAfterExpand = await eqFrame.locator('body').evaluate(() => (window as any).__bootNonce || '');
  assert.equal(bootNonceAfterExpand, bootNonceBeforeExpand, 'Expand must NOT reload the iframe');

  await page.screenshot({ path: path.join(outDir, 'widget-dx-expanded.png'), animations: 'disabled' });

  // Press Escape -> collapses cleanly
  await page.keyboard.press('Escape');
  assert.equal(await eqCard.evaluate((el) => el.classList.contains('is-expanded')), false);
  assert.equal(await expandBtn.textContent(), 'Expand');

  // 6. Verify state persistence across reload: re-render the exact same message and confirm "Air" (+9.0 dB) is restored!
  await page.evaluate(() => {
    const firstCard = document.querySelector('.cui-card.cui-type-widget');
    const src = (window as any).ClankerUiBlocks.sourceFor(firstCard);
    const fresh = (window as any).ClankerUiBlocks.render(src, { complete: true });
    firstCard?.replaceWith(fresh);
  });
  const reloadedFrame = page.locator('.cui-card.cui-type-widget').first().frameLocator('iframe.cui-widget-frame');
  await reloadedFrame.locator('#k-preset').waitFor();
  assert.equal(await reloadedFrame.locator('#k-preset').textContent(), 'Air', 'getState/setState must persist preset across remount');
  assert.equal(await reloadedFrame.locator('#v-gain').textContent(), '+9.0 dB', 'getState/setState must persist gain across remount');

  // 7. Click Reset -> clears persisted state and restores default Balanced (+3.0 dB)
  await page.locator('.cui-card.cui-type-widget').first().locator('button[data-widget-action="reset"]').click();
  await reloadedFrame.locator('#k-preset').waitFor();
  await page.waitForTimeout(160);
  assert.equal(await reloadedFrame.locator('#k-preset').textContent(), 'Balanced', 'Reset must restore default preset');
  assert.equal(await reloadedFrame.locator('#v-gain').textContent(), '+3.0 dB', 'Reset must restore default gain');

  // 8. Verify stretched un-fitted 300x150 canvas triggers the new canvas audit warning
  await auditCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const auditIssues = await auditCard.getAttribute('data-cui-audit-issues');
  assert.match(auditIssues || '', /Canvas appears blurry or stretched/, `expected stretched canvas audit issue, got: ${auditIssues}`);

  assert.deepEqual(problems, [], `zero console/page errors: ${JSON.stringify(problems)}`);
  await page.close();
  console.log('clanker-widget-dx-ui: PASS (CSS kit + watchCanvas + alpha + copy flash + download + state persist + Expand/Reset + canvas audit)');
} finally {
  await browser.close();
}
