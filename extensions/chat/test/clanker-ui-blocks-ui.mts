import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.CUI_SCREENSHOT_DIR
  ? path.resolve(process.env.CUI_SCREENSHOT_DIR)
  : path.resolve('out/ui-review/clanker-ui-blocks');
await fs.mkdir(out, { recursive: true });

function fence(obj) {
  return '```clanker-ui\n' + JSON.stringify(obj, null, 2) + '\n```';
}

const FULL_MESSAGE = [
  'Here is a live summary across all six fenced ```` ```clanker-ui ```` block types:',
  '',
  fence({
    type: 'metric',
    title: 'Engine Health <img src=x onerror=alert(1)>',
    subtitle: 'Local Rust core · last 24h',
    items: [
      { label: 'p95 Latency', value: '27 ms', delta: '-19%', trend: 'up', sparkline: [42, 39, 36, 33, 30, 27] },
      { label: 'Unit Tests', value: '518', delta: '+24', trend: 'up', sparkline: [460, 475, 490, 502, 518] },
      { label: 'CSP Errors', value: '0', delta: 'strict', trend: 'flat', note: 'Zero CDN calls' },
    ],
  }),
  '',
  fence({
    type: 'chart',
    variant: 'bar',
    title: 'Startup Time by Engine',
    unit: ' ms',
    labels: ['Jan', 'Feb', 'Mar', 'Apr'],
    series: [
      { name: 'Rust core', values: [44, 38, 31, 27] },
      { name: 'Legacy', values: [96, 91, 88, 84] },
    ],
  }),
  '',
  fence({
    type: 'chart',
    variant: 'donut',
    title: 'Token Budget Split',
    unit: 'k',
    data: [
      { label: 'Context', value: 42 },
      { label: 'Output', value: 18 },
      { label: 'Tools', value: 12 },
    ],
  }),
  '',
  fence({
    type: 'plot',
    title: 'Damped Oscillation',
    subtitle: 'Drag sliders to update curves live',
    domain: [0, 12],
    range: [-1.2, 1.2],
    curves: [
      { label: 'exp(-d*x) * cos(w*x)', expr: 'exp(-d*x) * cos(w*x)' },
      { label: 'envelope', expr: 'exp(-d*x)' },
    ],
    params: [
      { name: 'd', label: 'Damping (d)', min: 0.05, max: 0.8, step: 0.05, value: 0.2 },
      { name: 'w', label: 'Frequency (w)', min: 0.5, max: 5, step: 0.1, value: 2.2 },
    ],
  }),
  '',
  fence({
    type: 'calc',
    title: 'API Monthly Spend',
    inputs: [
      { name: 'mtok', label: 'Input / day', min: 1, max: 50, step: 1, value: 10, unit: 'M' },
      { name: 'price', label: 'Price / 1M', min: 0.5, max: 15, step: 0.5, value: 3, prefix: '$' },
    ],
    outputs: [
      { label: 'Monthly total', expr: 'mtok * price * 30', prefix: '$', decimals: 0, highlight: true },
      { label: 'Daily cost', expr: 'mtok * price', prefix: '$', decimals: 2 },
    ],
  }),
  '',
  fence({
    type: 'compare',
    title: 'Renderer Trade-offs',
    featureLabel: 'Property',
    columns: [
      { label: 'Vanilla SVG', badge: 'Phase 1', highlight: true },
      { label: 'External CDN' },
    ],
    rows: [
      { feature: 'Strict CSP safe', values: [true, false] },
      { feature: 'Offline-first', values: [true, false] },
      { feature: 'Bundle size', values: ['~15 KB', '> 500 KB'] },
    ],
  }),
  '',
  fence({
    type: 'map',
    title: 'Munich Engineering Walk',
    subtitle: 'Offline SVG projection + keyless map handoff',
    route: true,
    pins: [
      { label: 'Marienplatz', lat: 48.1371, lng: 11.5754, note: 'Start' },
      { label: 'TUM Main Campus', lat: 48.1497, lng: 11.5679, note: 'Midpoint' },
      { label: 'Englischer Garten', lat: 48.1642, lng: 11.6056, note: 'Finish' },
    ],
  }),
  '',
  '```clanker-ui\n{ malformed json should fall back cleanly }\n```',
].join('\n');

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[820, 'dark'], [420, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 860, scale: 2, realTime: true });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add('vscode-' + t);
    }, theme);

    await send({ type: 'userMessage', text: 'Show me all Clanker UI blocks.' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });

    await send({ type: 'delta', text: 'Working...\n\n```clanker-ui\n{"type":"metric","title":"Streaming Health","items":[' });
    await page.locator('.cui-pending').waitFor();
    assert.match(await page.locator('.cui-pending-text').textContent(), /Rendering metric · Streaming Health/);

    await send({ type: 'delta', text: '{"label":"Status","value":"OK","trend":"up"},{"label":"Next","val' });
    const liveCard = page.locator('.cui-card.is-streaming');
    await liveCard.waitFor();
    assert.equal(await liveCard.locator('.cui-metric-item').count(), 1, 'progressive render shows completed item while skipping trailing incomplete item');
    assert.match(await liveCard.locator('.cui-stream-pill').textContent(), /Live/);
    if (theme === 'dark') {
      await liveCard.screenshot({ path: path.join(out, 'streaming-live-dark.png'), animations: 'disabled' });
    }

    // 2. Finish the streaming card + stream all 6 block types + 1 per-item recovery plot + 1 malformed fallback
    const recoveryPlot = fence({
      type: 'plot',
      title: 'Per-Item Recovery Plot',
      subtitle: 'Valid curve renders while malformed curve is skipped',
      domain: [0, 6.28],
      curves: [
        { label: 'sin(x)', expr: 'sin(x)' },
        { label: 'bad curve', expr: 'eval(1) + *' },
      ],
    });
    await send({ type: 'delta', text: 'ue":"Ready"}]}\n```\n\n' + FULL_MESSAGE + '\n\n' + recoveryPlot });
    await send({ type: 'turn_complete' });
    await page.locator('.cui-card').nth(8).waitFor();

    assert.equal(await page.locator('.cui-card.is-streaming').count(), 0, 'all cards settled after fence close');
    assert.equal(await page.locator('.cui-card').count(), 9, '1 streamed metric + 7 full blocks + 1 recovery plot');
    assert.equal(await page.locator('.cui-type-metric').count(), 2);
    assert.equal(await page.locator('.cui-type-chart').count(), 2);
    assert.equal(await page.locator('.cui-type-plot').count(), 2);
    assert.equal(await page.locator('.cui-type-calc').count(), 1);
    assert.equal(await page.locator('.cui-type-compare').count(), 1);
    assert.equal(await page.locator('.cui-type-map').count(), 1);

    const recCard = page.locator('.cui-type-plot').nth(1);
    assert.equal(await recCard.locator('path.cui-plot-curve').count(), 1, 'only valid curve plotted');
    assert.equal(await recCard.locator('.cui-warn').textContent(), '1 skipped');
    if (theme === 'light') {
      await recCard.screenshot({ path: path.join(out, 'recovery-light.png'), animations: 'disabled' });
    }

    // Unclosed truncated fence at turn_complete resolves cleanly to a raw code block (never stuck on pending)
    await send({ type: 'userMessage', text: 'Truncated fence check' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({ type: 'delta', text: '```clanker-ui\n{"type":"metric","title":"Cut off' });
    await page.locator('.cui-pending').waitFor();
    await send({ type: 'turn_complete' });
    await page.waitForFunction(() => document.querySelectorAll('.cui-pending').length === 0);
    assert.equal(await page.locator('.code-block code[data-lang="clanker-ui"]').count(), 2, 'malformed + cut-off unclosed fence both fell back to code blocks');

    assert.equal(await page.locator('.cui-card img, .cui-card script, .cui-card iframe').count(), 0);
    assert.match(await page.locator('.cui-type-metric').nth(1).locator('.cui-title').textContent(), /<img src=x onerror=alert\(1\)>/);

    const plotCard = page.locator('.cui-type-plot').first();
    const pathBefore = await plotCard.locator('path.cui-plot-curve').first().getAttribute('d');
    const freqSlider = plotCard.locator('input[data-param="w"]');
    await freqSlider.fill('4.5');
    await freqSlider.dispatchEvent('input');
    const pathAfter = await plotCard.locator('path.cui-plot-curve').first().getAttribute('d');
    assert.notEqual(pathAfter, pathBefore, 'plot SVG path must update when slider moves');

    const calcCard = page.locator('.cui-card.cui-type-calc').first();
    assert.equal(await calcCard.locator('.cui-calc-out-val').first().textContent(), '$900');
    const mtokSlider = calcCard.locator('input[data-input="mtok"]');
    await mtokSlider.fill('20');
    await mtokSlider.dispatchEvent('input');
    assert.equal(await calcCard.locator('.cui-calc-out-val').first().textContent(), '$1,800');

    const mapCard = page.locator('.cui-type-map');
    assert.equal(await mapCard.locator('.cui-map-link').count(), 3);
    await mapCard.locator('.cui-map-link[data-map-provider="google"]').click();
    const opened = await page.evaluate(() => window.sent.findLast((m) => m.type === 'openUrl'));
    assert.ok(opened, 'clicking Google Maps handoff should post openUrl');
    assert.match(opened.url, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=48\.137100%2C11\.575400&destination=48\.164200%2C11\.605600/);

    assert.equal(await page.locator('.cui-json-btn').count(), 0);
    await plotCard.focus();
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Inspect JSON' }).click();
    const inspector = page.getByRole('dialog', { name: 'Inspect JSON' });
    assert.equal(JSON.parse(await inspector.locator('pre').textContent()).title, 'Damped Oscillation');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async text => { window.copiedJson = text; },
      } });
    });
    await inspector.getByText('Copy code block').click();
    const copied = await page.evaluate(() => window.copiedJson);
    assert.match(copied, /^`{3,}clanker-ui\n/, 'it pastes as a block');
    assert.equal(JSON.parse(copied.replace(/^`+clanker-ui\n|\n`+\s*$/g, '')).type, 'plot');
    await page.evaluate(() => { delete navigator.clipboard; });
    await inspector.getByText('Close').click();
    await plotCard.locator('.cui-plot-svg').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Download SVG' }).click();
    await page.waitForFunction(() => window.sent.some(m => m.type === 'downloadAttachment'));
    const saved = await page.evaluate(() => window.sent.findLast(m => m.type === 'downloadAttachment'));
    assert.equal(saved.name, 'Damped Oscillation.svg');
    assert.match(saved.dataUrl, /^data:image\/svg\+xml;base64,/);
    const xml = Buffer.from(saved.dataUrl.split(',')[1], 'base64').toString('utf8');
    assert.ok(xml.includes(pathAfter), 'SVG uses the curve after slider edits');
    assert.match(xml, /Damped Oscillation/);
    assert.doesNotMatch(xml, /var\(|<script|foreignObject|tabindex|<image/);

    const donut = page.locator('.cui-variant-donut').first();
    await donut.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Download SVG' }).click();
    await page.waitForFunction(() => window.sent.some(m => m.name === 'Token Budget Split.svg'));
    const ring = await page.evaluate(() => {
      const url = window.sent.findLast(m => m.type === 'downloadAttachment').dataUrl;
      const doc = new DOMParser().parseFromString(atob(url.split(',')[1]), 'image/svg+xml');
      return { slices: doc.querySelectorAll('path[d*="A "]').length, text: doc.documentElement.textContent };
    });
    assert.equal(ring.slices, 3);
    assert.match(ring.text, /Context.*Output.*Tools/);

    const overflows = await page.evaluate(() => [...document.querySelectorAll('.cui-card')].some((c) => c.scrollWidth > c.clientWidth + 2));
    assert.equal(overflows, false, `no card overflow in ${theme} (${width}px)`);

    const phase2Message = [
      fence({
        type: 'group',
        layout: 'grid',
        title: 'Damped Filter Explorer',
        subtitle: 'Drag sliders to update curve, KPI, and action prompt live',
        state: { d: 0.2, w: 2.2 },
        items: [
          {
            type: 'calc',
            title: 'Parameters',
            inputs: [
              { name: 'd', label: 'Damping (d)', min: 0.05, max: 0.8, step: 0.05, value: 0.2 },
              { name: 'w', label: 'Frequency (w)', min: 0.5, max: 5, step: 0.1, value: 2.2 },
            ],
            outputs: [
              { label: 'Decay @ t=5', expr: 'exp(-d*5)', decimals: 3, highlight: true },
              { label: 'Period', expr: '2*pi/w', unit: ' s', decimals: 2 },
            ],
          },
          {
            type: 'plot',
            title: 'Impulse Response',
            domain: [0, 10],
            range: [-1.2, 1.2],
            curves: [
              { label: 'y(t)', expr: 'exp(-d*x) * cos(w*x)' },
              { label: 'envelope', expr: 'exp(-d*x)' },
            ],
          },
          {
            type: 'metric',
            title: 'Derived KPIs',
            items: [
              { label: 'Q-factor', expr: 'w / (2 * d)', decimals: 2 },
              { label: 'Half-life', expr: 'ln(2) / d', unit: ' s', decimals: 2 },
            ],
          },
        ],
        actions: [
          { label: 'Use these parameters', prompt: 'Tune filter with d={{d}} and w={{w}}.', variant: 'primary' },
          { label: 'Export coefficients', prompt: 'Export biquad for d={{d}}, w={{w}}.' },
        ],
      }),
      '',
      fence({
        type: 'group',
        layout: 'tabs',
        title: 'Engine Views',
        items: [
          { type: 'metric', tabLabel: 'Metrics', items: [{ label: 'Binary', value: '2.3 MB', delta: '-39%', trend: 'up' }] },
          {
            type: 'compare',
            tabLabel: 'Matrix',
            columns: [{ label: 'Rust', highlight: true }, 'Legacy'],
            rows: [
              { feature: 'Cold start', values: ['8 ms', '125 ms'] },
              { feature: 'Binary', values: ['2.3 MB', '85 MB'] },
            ],
          },
        ],
      }),
    ].join('\n');

    await send({ type: 'userMessage', text: 'Phase 2 group and sorting check' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({ type: 'delta', text: phase2Message });
    await send({ type: 'turn_complete' });
    await page.locator('.cui-type-group').nth(1).waitFor();

    const gridGroup = page.locator('.cui-type-group').first();
    const grpPathBefore = await gridGroup.locator('path.cui-plot-curve').first().getAttribute('d');
    const qBefore = await gridGroup.locator('.cui-metric-val').first().textContent();
    assert.equal(qBefore, '5.50');
    const dSlider = gridGroup.locator('input[data-input="d"]');
    await dSlider.fill('0.5');
    await dSlider.dispatchEvent('input');
    const grpPathAfter = await gridGroup.locator('path.cui-plot-curve').first().getAttribute('d');
    const qAfter = await gridGroup.locator('.cui-metric-val').first().textContent();
    assert.notEqual(grpPathAfter, grpPathBefore, 'group calc slider must repaint sibling plot curve');
    assert.equal(qAfter, '2.20', 'group calc slider must recompute sibling metric expr live');

    const sentBeforeAction = await page.evaluate(() => window.sent.filter((m) => m.type === 'send').length);
    await gridGroup.locator('.cui-action-btn.is-primary').click();
    await page.waitForFunction((prev) => window.sent.filter((m) => m.type === 'send').length > prev, sentBeforeAction);
    const lastActionSent = await page.evaluate(() => window.sent.findLast((m) => m.type === 'send'));
    assert.ok(lastActionSent?.text?.startsWith('Tune filter with d=0.5 and w=2.2.'), 'action button sends interpolated prompt');
    await send({ type: 'turn_complete' });

    const tabsGroup = page.locator('.cui-type-group').nth(1);
    assert.equal(await tabsGroup.locator('.cui-tab').nth(0).getAttribute('aria-selected'), 'true');
    await tabsGroup.locator('.cui-tab').nth(0).focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await tabsGroup.locator('.cui-tab').nth(1).getAttribute('aria-selected'), 'true');
    assert.equal(await tabsGroup.locator('.cui-tab-panel').nth(1).isVisible(), true);

    const compareCard = page.locator('.cui-type-compare').first();
    const firstRowTexts = () => compareCard.locator('tbody tr td.cui-td-feature').allTextContents();
    const origRows = await firstRowTexts();
    const featSortBtn = compareCard.locator('.cui-sort-btn[data-sort-col="-1"]');
    await featSortBtn.click();
    assert.equal(await compareCard.locator('th[aria-sort="ascending"]').count(), 1);
    const ascRows = await firstRowTexts();
    assert.deepEqual(ascRows, [...origRows].sort((a, b) => a.localeCompare(b)));
    await featSortBtn.click();
    assert.equal(await compareCard.locator('th[aria-sort="descending"]').count(), 1);
    await featSortBtn.click();
    assert.deepEqual(await firstRowTexts(), origRows);

    const overflowsAll = await page.evaluate(() => [...document.querySelectorAll('.cui-card')].some((c) => c.scrollWidth > c.clientWidth + 2));
    assert.equal(overflowsAll, false, `no card overflow after Phase 2 in ${theme} (${width}px)`);

    if (theme === 'dark') {
      await plotCard.screenshot({ path: path.join(out, 'plot-dark.png'), animations: 'disabled' });
      await mapCard.screenshot({ path: path.join(out, 'map-dark.png'), animations: 'disabled' });
      await page.locator('.cui-type-chart').first().screenshot({ path: path.join(out, 'chart-dark.png'), animations: 'disabled' });
      await calcCard.screenshot({ path: path.join(out, 'calc-dark.png'), animations: 'disabled' });
      await gridGroup.screenshot({ path: path.join(out, 'group-grid-dark.png'), animations: 'disabled' });
      await tabsGroup.screenshot({ path: path.join(out, 'group-tabs-dark.png'), animations: 'disabled' });
    } else {
      await page.locator('.cui-type-metric').nth(1).screenshot({ path: path.join(out, 'metric-light.png'), animations: 'disabled' });
      await compareCard.screenshot({ path: path.join(out, 'compare-light.png'), animations: 'disabled' });
      await mapCard.screenshot({ path: path.join(out, 'map-light.png'), animations: 'disabled' });
      await gridGroup.screenshot({ path: path.join(out, 'group-grid-light.png'), animations: 'disabled' });
    }

    assert.deepEqual(problems, [], `zero console/page errors in ${theme}: ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log('clanker-ui-blocks-ui: PASS (dark 820px + light 420px)');
} finally {
  await browser.close();
}
