// Regression test: Agents panel reuses the regular chat renderer 1:1 (step-strip, tool cards,
// thought folds, streaming delta concatenation) and never hides all 42 steps when main chat
// detailLevel is 1 or 2 or when thought events interleave with tool steps.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('out/ui-review/agents-modal-steps');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 900, height: 680, sidebar: false });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (d) => page.evaluate((m) => window.dispatchEvent(new MessageEvent('message', { data: m })), d);
    const now = await page.evaluate(() => Date.now());

    // Simulate main chat set to minimal Detail Level 1 (the exact bug repro!).
    await send({ type: 'chatLoaded', chat: { id: `agents-steps-${theme}`, modelId: 'gemini:gemini-4-neon-high', messages: [] } });
    await send({ type: 'detailLevel', level: 1 });

    // Launch a 42-step agent with an early thought + 41 finished tools + 1 live running Web Search!
    await send({
      type: 'subagent_start',
      id: 'bridge:g1',
      agent: 'gemini',
      model: 'gemini-4-neon-high',
      description: 'council-mux-gemini-r1',
      subagentType: 'Cross-vendor task',
      prompt: 'Council Research & Architecture Brief: Multiplexing, Center-Stage Canvas & Phone-First Portrait Continuity for Clanker Controller.\n\nResearch Rex, Herdr, Orca, and T3 Code.',
      external: true,
      launchedAt: now - 112_000,
      at: now - 112_000,
    });
    await send({
      type: 'subagent_event',
      id: 'bridge:g1',
      agent: 'gemini',
      at: now - 110_000,
      event: { type: 'thought', text: 'Inspecting Clanker Controller foundations before searching peer multiplexers.' },
    });
    for (let i = 1; i <= 41; i++) {
      await send({
        type: 'subagent_event',
        id: 'bridge:g1',
        agent: 'gemini',
        at: now - 105_000 + i * 2000,
        event: { type: 'tool_start', toolId: `t${i}`, name: i % 3 === 0 ? 'web_search' : 'read_file', command: i % 3 === 0 ? `"T3 Code" multiplexer #${i}` : `extensions/chat/lib/file-${i}.js` },
      });
      await send({
        type: 'subagent_event',
        id: 'bridge:g1',
        agent: 'gemini',
        at: now - 104_500 + i * 2000,
        event: { type: 'tool_end', toolId: `t${i}`, output: 'ok' },
      });
    }
    await send({
      type: 'subagent_event',
      id: 'bridge:g1',
      agent: 'gemini',
      at: now - 5_000,
      event: { type: 'tool_start', toolId: 't42', name: 'web_search', command: '"workbench.action.browser.open" OR "integrated browser"' },
    });

    await page.locator('#agentsBtn').click();
    await page.waitForTimeout(200);

    // 1. Even with main chat at detailLevel=1 AND an earlier thought present, .step-strip ("42 steps") is visible!
    const modalState = await page.evaluate(() => {
      const log = document.querySelector('#agentsModal .agents-log');
      const turn = log.querySelector('.agents-turn');
      const strip = turn.querySelector(':scope > .step-strip');
      const pending = turn.querySelector(':scope > .msg-pending');
      const cards = turn.querySelectorAll(':scope > .tool-card');
      return {
        bodyLevel: document.body.dataset.detailLevel,
        logLevel: log.dataset.detailLevel,
        stepsHeader: document.querySelector('#agentsModal .agents-steps')?.textContent,
        stripVisible: Boolean(strip && getComputedStyle(strip).display !== 'none'),
        stripText: strip?.textContent?.trim() || '',
        cardCount: cards.length,
        pendingIsLast: turn.lastElementChild === pending,
      };
    });
    assert.equal(modalState.bodyLevel, '1');
    assert.equal(modalState.logLevel, '3');
    assert.equal(modalState.stepsHeader, '42 steps');
    assert.equal(modalState.stripVisible, true, `${theme}: step-strip stays visible inside Agents modal at main detailLevel=1 with thought present`);
    assert.match(modalState.stripText, /42 steps/);
    assert.equal(modalState.cardCount, 42);
    assert.equal(modalState.pendingIsLast, true, `${theme}: pending indicator stays after all tool cards`);

    // Capture collapsed state crop
    const paneBox = await page.locator('#agentsModal .agents-pane').boundingBox();
    await page.screenshot({
      path: path.join(outDir, `agents-collapsed-${theme}.png`),
      clip: { x: Math.max(0, paneBox.x - 8), y: Math.max(0, paneBox.y - 8), width: paneBox.width + 16, height: Math.min(420, paneBox.height + 16) },
    });

    // 2. Clicking "42 steps" expands all 42 tool cards cleanly inside the Agents modal!
    await page.locator('#agentsModal .agents-turn > .step-strip').click();
    await page.waitForTimeout(100);
    const visibleCards = await page.evaluate(() => [...document.querySelectorAll('#agentsModal .agents-turn > .tool-card')].filter((c) => getComputedStyle(c).display !== 'none').length);
    assert.equal(visibleCards, 42, `${theme}: clicking 42 steps reveals all 42 tool cards`);

    await page.screenshot({
      path: path.join(outDir, `agents-expanded-${theme}.png`),
      clip: { x: Math.max(0, paneBox.x - 8), y: Math.max(0, paneBox.y - 8), width: paneBox.width + 16, height: Math.min(520, paneBox.height + 16) },
    });

    // 3. Streaming delta token chunks concatenate smoothly without splitting words into separate paragraphs.
    await send({ type: 'subagent_event', id: 'bridge:g1', agent: 'gemini', at: now - 1000, event: { type: 'tool_end', toolId: 't42', output: 'done' } });
    await send({ type: 'subagent_event', id: 'bridge:g1', agent: 'gemini', at: now - 500, event: { type: 'delta', text: 'Land' } });
    await send({ type: 'subagent_event', id: 'bridge:g1', agent: 'gemini', at: now - 400, event: { type: 'delta', text: 'scape ' } });
    await send({ type: 'subagent_event', id: 'bridge:g1', agent: 'gemini', at: now - 300, event: { type: 'delta', text: 'summary.' } });
    await page.waitForTimeout(100);
    const replyText = await page.locator('#agentsModal .agents-turn .msg-assistant .msg-body').innerText();
    assert.equal(replyText.trim(), 'Landscape summary.', `${theme}: streaming delta tokens join cleanly without spurious paragraph breaks`);

    assert.deepEqual(problems, [], `${theme}: zero console/page errors`);
    await page.close();
  }
  console.log('agents-modal-steps-ui ok');
} finally {
  await browser.close();
}
