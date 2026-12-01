// Real-time 5-level Content Detail Slider: verifies pointer drag, keyboard steps, live CSS filtering across L1..L5,
// auto-unfold/re-fold of work summaries at L4 -> L3, Settings pill sync, and captures visual proof.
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
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 820, height: 760 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({
      postMessage(message) { window.sent.push(message); },
      getState: () => ({}),
      setState() {},
    });
  });

  await page.goto(origin);
  await page.locator('#detailSlider').waitFor({ state: 'visible' });
  const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);

  // Build a rich turn with thoughts, Update Steps, tools, answer, and an unrendered diagnostic flag.
  await send({ type: 'chatLoaded', chat: { id: 'detail-test', modelId: 'auto', messages: [] } });
  await send({ type: 'userMessage', text: 'Audit the retry backoff ceiling and verify tests.' });
  await send({ type: 'thought', text: 'Checking backoff.ts and retry caps.', agent: 'claude' });
  await send({ type: 'tool_start', toolId: 't1', name: 'read_file', command: 'src/sync/backoff.ts', agent: 'claude' });
  await send({ type: 'tool_end', toolId: 't1', output: '1: const CAP = 30000;', agent: 'claude' });
  await send({ type: 'tool_start', toolId: 't2', name: 'update_steps', command: 'Verify backoff cap (2/2)', agent: 'claude' });
  await send({ type: 'tool_end', toolId: 't2', output: '✓ Read backoff.ts\n✓ Run regression tests', agent: 'claude' });
  await send({ type: 'delta', text: 'The retry ceiling is cleanly capped at **30 seconds** and all tests pass.', agent: 'claude' });
  await send({ type: 'unrendered', agent: 'claude', kind: 'unmapped_event', signature: 'system:new_probe', keys: ['probe'] });
  await send({ type: 'turn_complete', agent: 'claude' });
  await page.waitForTimeout(300);

  const slider = page.locator('#detailSlider');
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '3');
  const sb = await slider.boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await page.mouse.wheel(0, -120);
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '3', 'wheel up over the detail slider must not change the level');
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '3', 'wheel down over the detail slider must not change the level');
  assert.equal(await page.locator('.work-summary:not(.is-empty)').first().isVisible(), true, 'L3 shows collapsed step summary once the answer has arrived');
  assert.equal(await page.locator('.work-summary:not(.is-empty)').first().evaluate((el) => el.open), false, 'L3 keeps the step summary collapsed');
  assert.equal(await page.locator('.tool-card:not(.tool-todo)').first().isVisible(), false, 'L3 hides expired tool cards');
  assert.equal(await page.locator('.unrendered-flag').first().isVisible(), false, 'L3 hides diagnostic unrendered flags');

  // Drag slider down to Level 1 (Minimal) -> hides work summary, keeps answer!
  const track = await slider.locator('.detail-track').boundingBox();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height - 1, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '1');
  assert.equal(await page.locator('.work-summary').first().isVisible(), false, 'L1 Minimal hides work summaries');
  assert.equal(await page.locator('.msg-assistant').first().isVisible(), true, 'L1 Minimal keeps assistant answers');
  assert.equal(await page.evaluate(() => window.sent.findLast((m) => m.type === 'setDetailLevel')?.level), 1);

  // Drag slider up to Level 4 (Detailed) -> auto-unfolds work summary!
  await page.mouse.move(track.x + track.width / 2, track.y + track.height - 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height * 0.25, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '4');
  assert.equal(await page.locator('.work-summary').first().evaluate((el) => el.open), true, 'L4 Detailed auto-unfolds work summary');

  // ArrowUp to Level 5 (Everything) -> reveals diagnostic unrendered flag!
  await slider.focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '5');
  assert.equal(await page.locator('.unrendered-flag').first().isVisible(), true, 'L5 Everything reveals diagnostic flags');

  // L2 keeps the latest thought even when there is no checklist, and only supersedes it on a newer thought or checklist.
  await send({ type: 'detailLevel', level: 2 });
  await send({ type: 'userMessage', text: 'Second pass.' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
  await send({ type: 'thought', text: 'First thought before tools.', agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 't0', name: 'read_file', command: 'ai-chat-panel/media/style.css', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 't0', output: 'ok', agent: 'gemini' });
  await send({ type: 'thought', text: 'Checking how Detail Level 2 renders the latest thought without a checklist.', agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 't1', name: 'read_file', command: 'ai-chat-panel/media/main.js', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 't1', output: 'ok', agent: 'gemini' });
  const turn2 = page.locator('.turn').last();
  assert.equal(await turn2.locator(':scope > .thought-fold:visible').count(), 1, 'L2 shows the latest thought when no checklist exists');
  assert.match(await turn2.locator(':scope > .thought-fold:visible').textContent(), /without a checklist/);
  await turn2.locator(':scope > .msg-role').evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.waitForTimeout(80);
  const roleBox2 = await turn2.locator(':scope > .msg-role').boundingBox();
  const thoughtBox2 = await turn2.locator(':scope > .thought-fold:visible').boundingBox();
  const pendingBox2 = await turn2.locator(':scope > .msg-pending').boundingBox();
  const l2Clip = {
    x: Math.max(0, Math.floor(roleBox2.x - 24)),
    y: Math.max(0, Math.floor(roleBox2.y - 8)),
    width: Math.ceil(Math.max(roleBox2.width, thoughtBox2.width) + 48),
    height: Math.ceil((pendingBox2.y + pendingBox2.height) - roleBox2.y + 18),
  };
  await page.screenshot({ path: path.join(outDir, 'detail-level-2-latest-thought-dark.png'), clip: l2Clip });
  await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
  await page.waitForTimeout(80);
  await page.screenshot({ path: path.join(outDir, 'detail-level-2-latest-thought-light.png'), clip: l2Clip });
  await page.evaluate(() => { document.body.classList.remove('vscode-light'); document.body.classList.add('vscode-dark'); });
  await send({ type: 'tool_start', toolId: 'g1', name: 'update_steps', command: 'Plan (1/2)', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'g1', output: '✓ Plan', agent: 'gemini' });
  assert.equal(await turn2.locator(':scope > .tool-todo').isVisible(), true, 'L2 shows Update Steps');
  assert.equal(await turn2.locator(':scope > .thought-fold:visible').count(), 0, 'L2 hides a thought older than the steps update');
  await send({ type: 'thought', text: 'Fresh thought after the steps.', agent: 'gemini' });
  assert.equal(await turn2.locator(':scope > .thought-fold:visible').count(), 1, 'L2 shows the newest thought after the steps update');
  await send({ type: 'tool_start', toolId: 'g2', name: 'update_steps', command: 'Plan (2/2)', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'g2', output: '✓ Plan\n✓ Do', agent: 'gemini' });
  assert.equal(await turn2.locator(':scope > .thought-fold:visible').count(), 0, 'L2 hides the thought once a newer steps update arrives');
  const checklists = turn2.locator(':scope > .tool-todo');
  assert.equal(await checklists.count(), 2);
  assert.equal(await checklists.first().isVisible(), false, 'L2 hides the previous checklist');
  assert.equal(await checklists.last().isVisible(), true, 'L2 keeps the latest checklist');
  assert.ok(await turn2.locator(':scope > .work-summary:visible').count(), 'L2 keeps step bundles');
  await checklists.last().evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const checklistBox = await checklists.last().boundingBox();
  const summaryBox = await turn2.locator(':scope > .work-summary:visible').first().boundingBox();
  const y = Math.min(checklistBox.y, summaryBox.y) - 5;
  await page.screenshot({
    path: path.join(outDir, 'detail-level-2-latest-checklist.png'),
    clip: { x: checklistBox.x - 5, y, width: checklistBox.width + 10,
      height: Math.max(checklistBox.y + checklistBox.height, summaryBox.y + summaryBox.height) - y + 5 },
  });
  await send({ type: 'detailLevel', level: 5 });
  await page.waitForTimeout(400); // the superseded checklist finishes folding to its one-line row
  assert.equal(await checklists.first().isVisible(), true, 'L5 still shows older checklists');

  // Hover slider and capture screenshot showing the right-rail vertical 5-level Detail slider + Liquid Glass flyout!
  await slider.hover();
  await page.waitForTimeout(220);
  const measureConcentric = async (end) => {
    await page.waitForTimeout(180);
    const pill = await slider.boundingBox();
    const thumb = await slider.locator('.detail-thumb').boundingBox();
    const left = thumb.x - pill.x;
    const right = (pill.x + pill.width) - (thumb.x + thumb.width);
    const edge = end === 'top' ? thumb.y - pill.y : (pill.y + pill.height) - (thumb.y + thumb.height);
    assert.ok(Math.abs(left - right) <= 0.6, `L${end === 'top' ? 5 : 1} thumb horizontally centered (${left.toFixed(2)} vs ${right.toFixed(2)})`);
    assert.ok(Math.abs(edge - left) <= 0.6, `L${end === 'top' ? 5 : 1} thumb concentric in pill (${edge.toFixed(2)} vs ${left.toFixed(2)})`);
  };
  await measureConcentric('top');
  await page.screenshot({ path: path.join(outDir, 'detail-level-rail.png') });
  await send({ type: 'detailLevel', level: 1 });
  await measureConcentric('bottom');
  await page.screenshot({ path: path.join(outDir, 'detail-level-rail-l1.png') });
  await send({ type: 'detailLevel', level: 2 });
  await page.evaluate(() => document.body.classList.add('lg-on'));
  await slider.hover();
  await page.waitForTimeout(220);
  const flyoutCheck = await page.evaluate(() => {
    const rail = document.querySelector('.rail');
    const flyout = document.querySelector('.detail-flyout');
    const r = flyout.getBoundingClientRect();
    const cs = getComputedStyle(flyout);
    const alphaMatch = /(?:,\s*|\/\s*)([0-9.]+)\s*\)$/.exec(cs.backgroundColor);
    const alpha = alphaMatch ? Number(alphaMatch[1]) : (/^(?:rgb|color)\(/.test(cs.backgroundColor) ? 1 : 0);
    return { railZ: getComputedStyle(rail).zIndex, bg: cs.backgroundColor, alpha, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
  });
  assert.equal(flyoutCheck.railZ, '55', `rail rises to z-index 55 on detail slider hover (got ${flyoutCheck.railZ})`);
  assert.ok(flyoutCheck.alpha >= 0.8, `detail flyout matches opaque Liquid Glass hover fill (alpha=${flyoutCheck.alpha}, bg=${flyoutCheck.bg})`);
  const sBox = await slider.boundingBox();
  const fBox = flyoutCheck.rect;
  await page.screenshot({
    path: path.join(outDir, 'detail-flyout-hover-crop.png'),
    clip: {
      x: Math.max(0, Math.floor(fBox.x - 24)),
      y: Math.max(0, Math.floor(Math.min(sBox.y, fBox.y) - 14)),
      width: Math.ceil((sBox.x + sBox.width) - fBox.x + 38),
      height: Math.ceil(Math.max(sBox.height, fBox.h) + 28),
    },
  });
  await send({ type: 'detailLevel', level: 5 });
  await slider.focus();

  // Return to L3 via keyboard -> re-folds auto-opened work summary!
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '3');
  assert.equal(await page.locator('.work-summary').first().evaluate((el) => el.open), false, 'returning to L3 re-folds auto-opened bundles');

  // At L1 while a turn is running, only the latest update_steps checklist stays visible alongside text; failed tools stay hidden.
  await send({ type: 'detailLevel', level: 1 });
  await send({ type: 'userMessage', text: 'Run live Gemini steps.' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
  await send({ type: 'tool_start', toolId: 'g1', name: 'read_file', command: 'README.md', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'g1', output: 'ok', agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 'g-err', name: 'edit_file', command: 'ai-chat-panel/extension.js', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'g-err', output: 'target not found', error: true, agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 'g2', name: 'read_file', command: 'ai-chat-panel/extension.js', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'g2', output: 'ok', agent: 'gemini' });
  const failedCard = page.locator('.turn:last-of-type > .tool-card.is-error');
  assert.equal(await failedCard.isVisible(), false, 'L1 hides failed tool calls');
  await send({ type: 'detailLevel', level: 2 });
  assert.equal(await failedCard.isVisible(), true, 'L2 shows standalone failed tool call');
  const style = await failedCard.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      mt: cs.marginTop,
      border: cs.borderTopWidth,
      bg: cs.backgroundColor,
    };
  });
  assert.equal(style.mt, '0px', 'standalone L2 failed tool does not pull into model label');
  assert.equal(style.border, '0px', 'a failed step is a flat row, not a boxed card');
  assert.equal(style.bg, 'rgba(0, 0, 0, 0)', 'a failed step has no fill');
  const roleBox = await page.locator('.turn:last-of-type > .msg-role').boundingBox();
  const cardBox = await failedCard.boundingBox();
  assert.ok(cardBox.y >= roleBox.y + roleBox.height, 'standalone L2 failed tool does not overlap model name');
  await page.screenshot({ path: path.join(outDir, 'detail-level-l2-failed-card.png') });

  await send({ type: 'detailLevel', level: 1 });
  await send({ type: 'tool_start', toolId: 'u1', name: 'update_steps', command: 'Step 1 (1/2)', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'u1', output: '▸ Step 1\n○ Step 2', agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 'u2', name: 'update_steps', command: 'Step 2 (2/2)', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'u2', output: '✓ Step 1\n▸ Step 2', agent: 'gemini' });
  const liveTodos = page.locator('.turn:last-of-type > .tool-card.tool-todo');
  assert.equal(await liveTodos.count(), 2);
  assert.equal(await liveTodos.nth(0).isVisible(), false, 'L1 hides superseded update_steps');
  assert.equal(await liveTodos.nth(1).isVisible(), true, 'L1 shows only the latest update_steps');
  await page.screenshot({ path: path.join(outDir, 'detail-level-l1-update-steps.png') });

  // Compaction visibility: auto-compaction shows only at L4–L5; manual compaction shows at L3–L5.
  await send({ type: 'chatLoaded', chat: { id: 'compact-detail', modelId: 'auto', messages: [
    { role: 'user', text: 'Continue building the feature.' },
    { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'Done.', contextResets: [{ kind: 'native', title: 'Context auto-compacted by Gemini', detail: 'Gemini ran out of room and summarised its own session; it carries on from that summary. It held 15k tokens.' }] },
    { role: 'user', text: '', compact: true, auto: true },
    { role: 'assistant', agent: 'gemini', text: 'Auto summary.' },
    { role: 'user', text: '', compact: true, auto: false },
    { role: 'assistant', agent: 'gemini', text: 'Manual summary.' },
    { role: 'user', text: 'Next step please.' },
    { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'Ready to continue.' },
  ] } });
  await page.waitForTimeout(200);
  const autoDividers = page.locator('.compact-divider.is-auto');
  const manualDividers = page.locator('.compact-divider.is-manual');
  assert.equal(await autoDividers.count(), 2, 'renders both CLI auto-reset and Clanker auto-compact dividers');
  assert.equal(await manualDividers.count(), 1, 'renders manual compact divider');

  for (const [level, wantAuto, wantManual] of [[1, false, false], [2, false, false], [3, false, true], [4, true, true], [5, true, true]]) {
    await send({ type: 'detailLevel', level });
    assert.equal(await autoDividers.nth(0).isVisible(), wantAuto, `L${level} CLI auto-compact visibility=${wantAuto}`);
    assert.equal(await autoDividers.nth(1).isVisible(), wantAuto, `L${level} auto-compact visibility=${wantAuto}`);
    assert.equal(await manualDividers.first().isVisible(), wantManual, `L${level} manual compact visibility=${wantManual}`);
  }
  await page.mouse.move(10, 10);
  await page.waitForTimeout(160);
  const clipTurns = async () => {
    const first = await page.locator('#transcript .turn').first().boundingBox();
    const last = await page.locator('#transcript .turn').last().boundingBox();
    const trBox = await page.locator('#transcript').boundingBox();
    const top = Math.max(0, Math.floor(first.y - 10));
    const bottom = Math.min(760, Math.ceil(last.y + last.height + 10));
    return { x: 0, y: top, width: Math.floor(trBox.width), height: Math.max(120, bottom - top) };
  };
  await send({ type: 'detailLevel', level: 3 });
  const l3Shot = await page.screenshot({ clip: await clipTurns() });
  await send({ type: 'detailLevel', level: 4 });
  const l4Shot = await page.screenshot({ clip: await clipTurns() });
  const comparePage = await browser.newPage({ viewport: { width: 1200, height: 500 }, deviceScaleFactor: 2 });
  await comparePage.setContent(`
    <style>*{box-sizing:border-box;margin:0}body{background:#0e1014;color:#e5e7eb;font:600 13px system-ui,sans-serif;padding:10px}.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}.card{background:#14171e;border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px}img{width:100%;border-radius:6px;display:block}</style>
    <div class="row">
      <div class="card"><span>Level 3 · Manual compaction only (auto hidden)</span><img src="data:image/png;base64,${l3Shot.toString('base64')}"></div>
      <div class="card"><span>Level 4 · Both auto &amp; manual compaction shown</span><img src="data:image/png;base64,${l4Shot.toString('base64')}"></div>
    </div>
  `);
  const rowBox = await comparePage.locator('.row').boundingBox();
  await comparePage.screenshot({ path: path.join(outDir, 'compaction-detail-levels-crop.png'), clip: { x: 0, y: 0, width: Math.ceil(rowBox.width + 20), height: Math.ceil(rowBox.height + 20) } });
  await comparePage.close();

  // At L3 during a live turn, previous thoughts and step bundles roll into one collapsed "N steps" row before the active thought.
  await send({ type: 'chatLoaded', chat: { id: 'l3-prior-thoughts', modelId: 'auto', messages: [] } });
  await send({ type: 'detailLevel', level: 3 });
  await send({ type: 'userMessage', text: 'Investigate the lower slab rendering divergence.' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon' });
  const runTools = async (prefix, count, name = 'read_file') => {
    for (let i = 1; i <= count; i++) {
      await send({ type: 'tool_start', toolId: `${prefix}-${i}`, name, command: `ai-chat-panel/media/file-${prefix}-${i}.css`, agent: 'gemini' });
      await send({ type: 'tool_end', toolId: `${prefix}-${i}`, output: 'ok', agent: 'gemini' });
    }
  };
  await runTools('a', 4);
  await send({ type: 'thought', text: 'Examining the middle section of the diff yields unexpected changes.', agent: 'gemini' });
  await runTools('b', 2);
  await send({ type: 'thought', text: 'Git history reveals a divergence in slab rendering logic between upper and lower states.', agent: 'gemini' });
  await runTools('c', 7);
  await send({ type: 'thought', text: 'Initial inspection of the proof sheet reveals structural inconsistencies across overlay states.', agent: 'gemini' });
  await runTools('d', 2);
  await send({ type: 'thought', text: 'Evaluating styling configurations across stylesheet definitions reveals multiple transparency tokens.', agent: 'gemini' });
  await runTools('e', 3);
  await send({ type: 'thought', text: 'Lower slab rendering logic requires the inclusion of the composer and all internal buds to prevent visual clipping. Validating component containment resolves potential depth sorting failures before implementation.', agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 'v1', name: 'view_file', command: 'ai-chat-panel/media/style.css', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'v1', output: 'line 1\nline 2', agent: 'gemini' });
  await send({ type: 'tool_start', toolId: 'v2', name: 'view_file', command: 'ai-chat-panel/media/glass-ui.css', agent: 'gemini' });
  await send({ type: 'tool_end', toolId: 'v2', output: 'line 1\nline 2', agent: 'gemini' });
  await page.waitForTimeout(250);

  const liveTurn = page.locator('.turn').last();
  const topSummaries = liveTurn.locator(':scope > .work-summary:not(.is-empty)');
  const topThoughts = liveTurn.locator(':scope > .thought-fold');
  assert.equal(await topSummaries.count(), 1, 'L3 folds all prior steps and thoughts into one summary');
  assert.equal(await topSummaries.first().locator('> summary .work-label').textContent(), '22 steps', '4 + 1 + 2 + 1 + 7 + 1 + 2 + 1 + 3 = 22 steps');
  assert.equal(await topSummaries.first().isVisible(), true, 'L3 displays the 22 steps summary above the current thought');
  assert.equal(await topSummaries.first().evaluate((el) => el.open), false, '22 steps summary stays collapsed at L3');
  assert.equal(await topThoughts.count(), 1, 'only the active thought sits at top level in L3');
  assert.equal(await topThoughts.first().evaluate((el) => el.open), true, 'active thought stays open');
  assert.equal(await liveTurn.locator(':scope > .tool-card').count(), 2, 'current tools sit below the active thought');
  assert.equal(await liveTurn.locator(':scope > .step-strip .step-count').textContent(), '2 steps', 'L3 folds the current stack into one strip');
  assert.equal(await liveTurn.locator(':scope > .tool-card:visible').count(), 0, 'the folded strip hides its finished steps');

  const liveRoleBox = await liveTurn.locator(':scope > .msg-role').boundingBox();
  const liveLastToolBox = await liveTurn.locator(':scope > .step-strip').boundingBox();
  const liveTrBox = await page.locator('#transcript').boundingBox();
  await page.screenshot({
    path: path.join(outDir, 'detail-level-3-prior-thoughts.png'),
    clip: {
      x: Math.max(0, Math.floor(liveRoleBox.x - 18)),
      y: Math.max(0, Math.floor(liveRoleBox.y - 8)),
      width: Math.min(820, Math.ceil(liveTrBox.width - Math.max(0, liveRoleBox.x - 18) + 8)),
      height: Math.min(760, Math.ceil((liveLastToolBox.y + liveLastToolBox.height) - liveRoleBox.y + 18)),
    },
  });

  // Expanding 22 steps at L3 reveals all 4 prior thoughts and 5 tool step bundles inside.
  await topSummaries.first().locator('> summary').click();
  assert.equal(await topSummaries.first().evaluate((el) => el.open), true);
  assert.equal(await topSummaries.first().locator('> .work-steps > .thought-fold').count(), 4);
  assert.deepEqual(await topSummaries.first().locator('> .work-steps > .work-summary.is-thought-steps > summary .work-label').allTextContents(), ['4 steps', '2 steps', '7 steps', '2 steps', '3 steps']);
  await topSummaries.first().locator('> summary').click();

  // Switching live to L4 unwraps the rolling fold; returning to L3 restores the single 22 steps summary.
  await send({ type: 'detailLevel', level: 4 });
  assert.equal(await liveTurn.locator(':scope > .work-summary.is-prior-steps').count(), 0, 'L4 unwraps the L3 rolling prior-steps wrapper');
  assert.equal(await topThoughts.count(), 5, 'L4 shows all 5 thoughts directly');
  await send({ type: 'detailLevel', level: 3 });
  assert.equal(await topSummaries.count(), 1, 'returning to L3 re-rolls prior thoughts and steps');
  assert.equal(await topSummaries.first().locator('> summary .work-label').textContent(), '22 steps');
  assert.equal(await topThoughts.count(), 1);

  // When reply text arrives, prior-steps flattens cleanly into one 25-step summary above the answer.
  await send({ type: 'delta', text: 'Updated the lower slab hierarchy.', agent: 'gemini' });
  await send({ type: 'turn_complete', agent: 'gemini' });
  await page.waitForTimeout(200);
  assert.equal(await liveTurn.locator('.work-summary.is-prior-steps').count(), 0, 'final fold removes intermediate prior-steps wrapper');
  assert.equal(await liveTurn.locator(':scope > .work-summary:not(.is-empty)').count(), 1);
  assert.equal(await liveTurn.locator(':scope > .work-summary:not(.is-empty) > summary .work-label').textContent(), '25 steps', '22 + 1 active thought + 2 tools = 25 steps');

  // A window without the rail (pop-out, editor tab) carries no slider of its own, yet follows the sidebar's level.
  const bare = await browser.newPage({ viewport: { width: 820, height: 760 } });
  await bare.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html.replace(/<div class="rail-scroll"/g, '<div class="no-rail-scroll"') });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await bare.addInitScript(() => { window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} }); });
  await bare.goto(origin);
  await bare.locator('#stopBtn').waitFor({ state: 'attached' });
  assert.equal(await bare.locator('.detail-slider').count(), 0, 'no slider outside the sidebar rail');
  await bare.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'detailLevel', level: 5 } })));
  assert.equal(await bare.evaluate(() => document.body.dataset.detailLevel), '5', 'a rail-less window follows the global level');
  await bare.close();

  assert.deepEqual(errors, [], 'zero page errors');
  console.log('detail-level ok');
} finally {
  await browser.close();
}
