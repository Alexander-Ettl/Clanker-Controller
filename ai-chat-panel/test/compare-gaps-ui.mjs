import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(process.argv[2] || 'out/ui-review/compare-gaps');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 620, height: 820 });
  const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  const sent = () => page.evaluate(() => window.sent.slice());

  await send({ type: 'chatLoaded', chat: { id: 'gaps-demo', messages: [] } });
  await send({ type: 'composerLayout', layout: { pins: ['model', 'plan'], pinsRight: ['mic'], showSkillNames: false } });

  // 1. Shift+Tab navigates backward. The Plan Mode shortcut leaves focus in the composer.
  await page.locator('#promptInput').focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('#promptInput').evaluate(el => el === document.activeElement), false);
  assert.equal(await page.locator('#planBtn').getAttribute('aria-pressed'), 'false');
  await page.locator('#promptInput').focus();
  await page.keyboard.press('Alt+Shift+p');
  assert.equal(await page.locator('#planBtn').getAttribute('aria-pressed'), 'true', 'Alt+Shift+P turns Plan Mode on');
  assert.equal(await page.locator('.composer').evaluate(el => el.classList.contains('is-plan')), true);

  // 2. Render a realistic turn with: running shell, sandboxed MCP App UI, Plan review bar, and per-hunk diff drawer.
  await send({ type: 'userMessage', text: 'Plan the auth refactor and check the config', at: '2026-03-02T08:00:00.000Z' });
  await send({ type: 'routing', agentId: 'claude', modelLabel: 'Sonnet 4.6' });

  // Running shell tool with Ctrl+B support.
  await send({ type: 'tool_start', toolId: 't-shell', name: 'Bash', command: 'npm run watch:tests', done: false });
  await page.locator('.tool-card.tool-shell.is-running').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.tool-card.tool-shell.is-running .tool-bg-btn').count(), 0, 'no Background button on running shell cards');
  await page.keyboard.press('Control+b');
  assert.ok((await sent()).some(m => m.type === 'backgroundShellTool' && m.command === 'npm run watch:tests'), 'Ctrl+B still offloads shell command');
  await send({ type: 'tool_end', toolId: 't-shell', output: '' });

  // Sandboxed MCP App UI card (SEP-1865)
  const mcpPayload = JSON.stringify({
    _meta: {
      ui: {
        title: 'Release Checklist',
        height: 120,
        html: `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 4px">
          <div><strong>Staging deploy ready</strong><div style="opacity:.72;font-size:11.5px">v2.4.1 · 0 failing checks</div></div>
          <button id="go" style="padding:5px 12px;border-radius:999px;border:0;background:#3ea8ec;color:#fff;font-weight:600;cursor:pointer" onclick="parent.postMessage({type:'mcpAppSubmit',text:'Deploy v2.4.1 to staging'},'*')">Fill composer</button>
        </div>`,
      },
    },
  });
  await send({ type: 'tool_start', toolId: 't-mcp', name: 'mcp__deploy__checklist', command: 'staging', done: false });
  await send({ type: 'tool_end', toolId: 't-mcp', output: mcpPayload });
  const iframe = page.locator('.mcp-app-frame');
  await iframe.waitFor({ state: 'visible' });
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts', 'MCP App iframe is strictly sandboxed without allow-same-origin');

  // Assistant text + Plan review bar + Per-hunk diff drawer.
  await send({ type: 'delta', text: 'Proposed plan:\n1. Extract session token validation into `lib/auth.js`.\n2. Gate repo hooks behind SHA-256 trust.' });
  await send({ type: 'turn_complete' });
  await send({ type: 'planReviewOffer' });
  await send({
    type: 'undoOffer',
    count: 1,
    diff: { count: 1, add: 4, del: 2, files: [{ path: 'ai-chat-panel/lib/auth.js', status: 'M', add: 4, del: 2 }] },
  });

  await page.locator('.turn-diff > summary').click();
  await page.locator('.turn-diff-hunks-btn').click();
  assert.ok((await sent()).some(m => m.type === 'requestTurnHunks' && m.index === 0), 'clicking Hunks requests file hunks');

  await send({
    type: 'turnFileHunks',
    fileIndex: 0,
    path: 'ai-chat-panel/lib/auth.js',
    hunks: [
      {
        index: 0,
        header: '@@ -12,4 +12,6 @@ function verifySession(token)',
        lines: [
          ' function verifySession(token) {',
          '-  return Boolean(token);',
          '+  if (!token || token.length < 16) return false;',
          '+  return verifySignature(token);',
          ' }',
        ],
      },
    ],
  });
  await page.locator('.turn-hunk-card').waitFor({ state: 'visible' });

  // Expand the collapsed step so the sandboxed MCP App UI card is visible alongside Plan review, Hunks, and the Plan pill, then capture a tight crop.
  await page.locator('.turn summary', { hasText: /step/i }).first().click();
  await page.locator('.tool-card').last().evaluate(el => { el.open = true; });
  await page.evaluate(() => {
    const t = document.getElementById('transcript');
    if (t) t.scrollTop = t.scrollHeight;
  });
  await page.waitForTimeout(220);
  const topBox = await page.locator('.mcp-app-card').boundingBox();
  const compBox = await page.locator('.composer').boundingBox();
  if (topBox && compBox) {
    const y = Math.max(0, Math.floor(topBox.y - 8));
    const h = Math.min(820 - y, Math.ceil(compBox.y + compBox.height - y + 10));
    await page.screenshot({ path: path.join(outDir, 'gaps-ui-crop.png'), clip: { x: 0, y, width: 620, height: h } });
  } else {
    await page.screenshot({ path: path.join(outDir, 'gaps-ui-crop.png') });
  }

  // Verify Keep button marks hunk kept & Revert posts revertTurnHunk.
  await page.locator('.turn-hunk-btn.is-revert').click();
  assert.ok((await sent()).some(m => m.type === 'revertTurnHunk' && m.fileIndex === 0 && m.hunkIndex === 0), 'Revert posts revertTurnHunk');

  // Verify Esc+Esc checkpoint rewind triggers revertToMessage on the latest user message.
  await page.locator('#promptInput').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.ok((await sent()).some(m => m.type === 'revertToMessage' && m.index === 0), 'Esc+Esc triggers checkpoint rewind');

  // Verify Approve & build turns off Plan Mode and sends approval turn.
  await page.locator('.plan-review-btn.is-primary').click();
  assert.equal(await page.locator('#planBtn').getAttribute('aria-pressed'), 'false', 'Approve & build exits Plan Mode');
  assert.ok((await sent()).some(m => m.type === 'send' && /Proceed with the approved plan/i.test(m.text) && m.planMode === false), 'Approve & build dispatches execution turn');

  assert.deepEqual(problems, [], `unexpected browser errors: ${JSON.stringify(problems)}`);
  console.log('Compare gaps UI (Plan Mode, Plan review, Per-hunk diff, Background shell, Sandboxed MCP App, Esc+Esc rewind) passed.');
} finally {
  await browser.close();
}
