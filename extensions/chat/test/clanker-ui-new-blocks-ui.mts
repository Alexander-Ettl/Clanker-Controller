// Playwright visual & interaction verification for the 3 new clanker-ui blocks:
// slider (Before/After image comparison), sequence (Sequence diagram), and heatmap (Matrix + Calendar).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = new URL('../../../out/ui-review/new-ui-blocks/', import.meta.url);
await fs.mkdir(outDir, { recursive: true });

// Crisp synthetic before/after screenshots as base64 SVG data URIs (zero external files needed)
const beforeSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#14171d"/>
  <rect x="28" y="28" width="584" height="304" rx="16" fill="#1c2028" stroke="#303642" stroke-width="2"/>
  <rect x="64" y="132" width="380" height="92" rx="46" fill="#232833" stroke="#475061" stroke-width="2"/>
  <circle cx="110" cy="178" r="14" fill="#6b7280"/>
  <text x="142" y="170" fill="#e5e7eb" font-family="sans-serif" font-size="22" font-weight="600">Running tool · Grep  4s</text>
  <text x="142" y="200" fill="#9ca3af" font-family="monospace" font-size="18">parser.tssrc</text>
  <text x="64" y="88" fill="#9ca3af" font-family="sans-serif" font-size="16">OLD CAPSULE · 2 LINES · BUGGY PATH</text>
</svg>`;
const afterSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#14171d"/>
  <rect x="28" y="28" width="584" height="304" rx="16" fill="#1c2028" stroke="#303642" stroke-width="2"/>
  <g fill="#38bdf8">
    <circle cx="82" cy="171" r="4.5"/><circle cx="94" cy="171" r="4.5"/><circle cx="82" cy="183" r="4.5"/><circle cx="94" cy="183" r="4.5"/><circle cx="104" cy="193" r="5"/>
  </g>
  <text x="122" y="185" fill="#f3f4f6" font-family="sans-serif" font-size="23" font-weight="600">Searching</text>
  <text x="242" y="185" fill="#93c5fd" font-family="monospace" font-size="21">parser.ts</text>
  <text x="372" y="185" fill="#6b7280" font-family="sans-serif" font-size="19">4s</text>
  <text x="64" y="88" fill="#38bdf8" font-family="sans-serif" font-size="16" font-weight="600">NEW BARE LINE · 1 LINE · CLEAN FILE NAME</text>
</svg>`;
const toDataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

const sliderSpec = {
  type: 'slider',
  title: 'Status Line Redesign',
  subtitle: 'Drag the handle, switch to Side by side, or use Onion crossfade',
  before: toDataUri(beforeSvg),
  after: toDataUri(afterSvg),
  beforeLabel: 'Before (Capsule)',
  afterLabel: 'After (Bare line)',
  initial: 52,
  note: 'Single bare line aligns cleanly with finished tool steps above.',
};

const sequenceSpec = {
  type: 'sequence',
  title: 'Prompt Dispatch Flow',
  subtitle: 'How Clanker Controller routes a prompt through clankerd to an agent CLI',
  actors: [
    { id: 'webview', label: 'Webview', detail: 'Composer UI' },
    { id: 'host', label: 'Extension', detail: 'Node host' },
    { id: 'daemon', label: 'clankerd', detail: 'Rust daemon' },
    { id: 'agent', label: 'Agent CLI', detail: 'Claude / Gemini' },
  ],
  messages: [
    { from: 'webview', to: 'host', label: 'sendTurn', detail: 'Prompt, attachments, and UI deltas' },
    { from: 'host', to: 'daemon', label: 'StartTurn RPC', detail: 'Unix socket framing' },
    { from: 'daemon', to: 'daemon', label: 'Load session state', detail: 'Check warm pool & quota' },
    { divider: 'Streaming response' },
    { from: 'daemon', to: 'agent', label: 'Spawn / resume', kind: 'async', detail: 'Streams JSON events over stdio' },
    { from: 'agent', to: 'daemon', label: 'delta & tool events', kind: 'reply', status: 'info' },
    { from: 'daemon', to: 'webview', label: 'Live tokens', kind: 'reply', status: 'ok', detail: 'Batched at 60 Hz' },
  ],
};

const heatmapMatrixSpec = {
  type: 'heatmap',
  title: 'Test Suite Pass Rate',
  subtitle: 'Last 5 days · click any cell to inspect & pin',
  xLabels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  yLabels: ['Unit', 'Voice', 'UI Blocks', 'CAD', 'Bridge'],
  values: [
    [100, 100, 99, 100, 100],
    [91, 95, 100, 100, 100],
    [84, 90, 94, 98, 100],
    [78, 86, 92, 96, 100],
    [100, 82, 89, 95, 100],
  ],
  unit: '%',
  scale: 'positive',
  note: 'All five suites reached 100% pass rate on Friday.',
};

const heatmapCalendarSpec = {
  type: 'heatmap',
  title: 'Daily Verified Runs',
  subtitle: 'Activity over the last 4 weeks',
  scale: 'blue',
  unit: ' runs',
  cells: [
    { date: '2026-11-30', value: 3 }, { date: '2026-12-01', value: 7 }, { date: '2026-12-02', value: 12 },
    { date: '2026-12-03', value: 5 }, { date: '2026-12-04', value: 9 }, { date: '2026-12-06', value: 2 },
    { date: '2026-12-07', value: 14 }, { date: '2026-12-08', value: 8 }, { date: '2026-12-09', value: 16 },
    { date: '2026-12-10', value: 11 }, { date: '2026-12-11', value: 6 }, { date: '2026-12-14', value: 10 },
    { date: '2026-12-15', value: 18 }, { date: '2026-12-16', value: 15 }, { date: '2026-12-17', value: 9 },
    { date: '2026-12-18', value: 13 }, { date: '2026-12-21', value: 17 }, { date: '2026-12-22', value: 21, note: 'Peak verification day' },
  ],
};

const fence = (spec: object) => '```clanker-ui\n' + JSON.stringify(spec) + '\n```';

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 780, height: 1100, scale: 2, realTime: true });
    const send = (data: object) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);

    await send({ type: 'userMessage', text: 'Render slider, sequence, and heatmaps' });
    await send({
      type: 'delta',
      text: [
        fence(sliderSpec),
        fence(sequenceSpec),
        fence(heatmapMatrixSpec),
        fence(heatmapCalendarSpec),
      ].join('\n\n'),
    });
    await send({ type: 'turn_complete' });

    // 1. Slider verification
    const sliderCard = page.locator('.cui-type-slider').first();
    await sliderCard.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('.cui-type-slider .cui-slider-stage')?.classList.contains('is-loaded'));
    assert.equal(await sliderCard.locator('.cui-slider-foot').count(), 0, 'redundant bottom slider bar is removed');
    const handle = sliderCard.locator('.cui-slider-handle');
    assert.equal(await handle.getAttribute('aria-valuenow'), '52');
    await handle.focus();
    await handle.press('Shift+ArrowRight');
    assert.equal(await handle.getAttribute('aria-valuenow'), '62');
    await handle.press('Home');
    assert.equal(await handle.getAttribute('aria-valuenow'), '0');
    await handle.press('Space');
    assert.equal(await handle.getAttribute('aria-valuenow'), '50');
    await handle.evaluate((el) => (el as HTMLElement).blur());
    await sliderCard.screenshot({ path: fileURLToPath(new URL(`slider-${theme}.png`, outDir)), animations: 'disabled' });

    // Switch to Side by side and Onion modes (scrubbing works directly on the stage in Onion mode too)
    await sliderCard.locator('.cui-slider-mode[data-mode="side-by-side"]').click();
    assert.equal(await sliderCard.locator('.cui-slider-pair').isVisible(), true);
    await sliderCard.locator('.cui-slider-mode[data-mode="onion"]').click();
    assert.equal(await sliderCard.locator('.cui-slider-stage').isVisible(), true);
    const stageBox = await sliderCard.locator('.cui-slider-stage').boundingBox();
    assert.ok(stageBox);
    await page.mouse.click(stageBox.x + stageBox.width * 0.25, stageBox.y + stageBox.height / 2);
    const onionVal = Number(await handle.getAttribute('aria-valuenow'));
    assert.ok(onionVal >= 20 && onionVal <= 30, `onion stage scrub updates blend (${onionVal})`);
    await sliderCard.locator('.cui-slider-mode[data-mode="split"]').click();

    // 2. Sequence diagram verification
    const seqCard = page.locator('.cui-type-sequence').first();
    await seqCard.waitFor({ state: 'visible' });
    assert.equal(await seqCard.locator('.cui-seq-actor:not(.is-footer)').count(), 4);
    assert.equal(await seqCard.locator('.cui-seq-msg').count(), 6);
    assert.equal(await seqCard.locator('.cui-seq-divider').count(), 1);
    await seqCard.screenshot({ path: fileURLToPath(new URL(`sequence-${theme}.png`, outDir)), animations: 'disabled' });

    // Interactive actor filter & message readout
    await seqCard.locator('.cui-seq-actor[data-actor="daemon"]').first().click();
    assert.match((await seqCard.locator('.cui-seq-readout').textContent()) || '', /clankerd/);
    assert.ok((await seqCard.locator('.cui-seq-msg.is-muted').count()) >= 1);
    await seqCard.locator('.cui-seq-msg').first().click();
    assert.match((await seqCard.locator('.cui-seq-readout').textContent()) || '', /sendTurn/);
    await seqCard.press('Escape');
    assert.equal(await seqCard.locator('.cui-seq-msg.is-muted').count(), 0);

    // 3. Heatmap (matrix + calendar) verification
    const heatMatrix = page.locator('.cui-type-heatmap').nth(0);
    await heatMatrix.waitFor({ state: 'visible' });
    assert.equal(await heatMatrix.locator('.cui-heat-cell').count(), 25);
    await heatMatrix.locator('.cui-heat-cell[data-row="3"][data-col="0"]').click();
    assert.match((await heatMatrix.locator('.cui-heat-readout').textContent()) || '', /CAD · Mon: 78%/);
    await heatMatrix.screenshot({ path: fileURLToPath(new URL(`heatmap-matrix-${theme}.png`, outDir)), animations: 'disabled' });

    const heatCal = page.locator('.cui-type-heatmap').nth(1);
    await heatCal.waitFor({ state: 'visible' });
    await heatCal.screenshot({ path: fileURLToPath(new URL(`heatmap-calendar-${theme}.png`, outDir)), animations: 'disabled' });

    // Wide viewport check (1360 px): slider fits its image aspect width with no dead sidebars,
    // and focusing the card or mode button draws zero orange outline even with Clanker Ink's #ff5a1f accent.
    if (theme === 'dark') {
      await page.setViewportSize({ width: 1360, height: 1100 });
      await page.waitForTimeout(120);
      await page.evaluate(() => {
        document.body.style.setProperty('--accent', '#ff5a1f');
        document.body.style.setProperty('--vscode-focusBorder', '#ff5a1f');
      });
      await sliderCard.focus();
      const wideMetrics = await sliderCard.evaluate((card) => {
        const stage = card.querySelector<HTMLElement>('.cui-slider-stage')!;
        const img = card.querySelector<HTMLImageElement>('.cui-slider-img.is-after')!;
        const cr = card.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        const cardCs = getComputedStyle(card);
        const modeBtn = card.querySelector<HTMLElement>('.cui-slider-mode.is-active')!;
        modeBtn.focus();
        const btnCs = getComputedStyle(modeBtn);
        return {
          cardWidth: cr.width,
          stageWidth: sr.width,
          stageHeight: sr.height,
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
          cardOutline: cardCs.outlineStyle,
          btnOutline: btnCs.outlineStyle,
        };
      });
      const expectedRatio = wideMetrics.naturalW / wideMetrics.naturalH;
      const actualRatio = wideMetrics.stageWidth / wideMetrics.stageHeight;
      assert.ok(Math.abs(actualRatio - expectedRatio) < 0.04, `slider stage matches image aspect with zero pillarbox sidebars (got ${actualRatio.toFixed(3)} vs ${expectedRatio.toFixed(3)})`);
      assert.ok(wideMetrics.cardWidth < 900, `slider card shrinks to image width instead of stretching full 1360px (got ${wideMetrics.cardWidth}px)`);
      assert.equal(wideMetrics.cardOutline, 'none', 'focused slider card draws no outline');
      assert.equal(wideMetrics.btnOutline, 'none', 'focused button draws no outline');

      await sliderCard.screenshot({ path: fileURLToPath(new URL('slider-dark-wide.png', outDir)), animations: 'disabled' });

      // Narrow viewport check (380 px)
      await page.setViewportSize({ width: 380, height: 1100 });
      await page.waitForTimeout(120);
      await sliderCard.screenshot({ path: fileURLToPath(new URL('slider-dark-narrow.png', outDir)), animations: 'disabled' });
      await seqCard.screenshot({ path: fileURLToPath(new URL('sequence-dark-narrow.png', outDir)), animations: 'disabled' });
      await heatMatrix.screenshot({ path: fileURLToPath(new URL('heatmap-matrix-dark-narrow.png', outDir)), animations: 'disabled' });
    }

    assert.deepEqual(problems.filter((p) => p.kind === 'page-error'), []);
    await page.close();
  }
  console.log('clanker-ui-new-blocks-ui: PASS');
} finally {
  await browser.close();
}
