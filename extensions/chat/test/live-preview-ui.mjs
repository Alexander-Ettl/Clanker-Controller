import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(process.env.LIVE_PREVIEW_OUT || 'out/ui-live-preview');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 680, height: 640 });
    const getSent = () => page.evaluate(() => window.sent.slice());
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.replace('vscode-dark', 'vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
      });
    }

    const url = 'http://localhost:57321';
    await send({
      type: 'chatLoaded',
      chat: {
        id: 'lp-demo',
        modelId: 'gemini-4-neon-high',
        messages: [
          { role: 'user', text: 'Start the local preview server so I can inspect the layout.' },
          { role: 'assistant', text: 'Started the local dev server on port 57321.' },
        ],
      },
    });
    await page.clock.runFor(80);

    // 1. Server is live -> card renders full Live Preview bar.
    await send({
      type: 'livePreview',
      chatId: 'lp-demo',
      url,
      displayUrl: 'localhost:57321',
      title: 'Live Preview · :57321',
      kind: 'web',
      live: true,
    });
    const card = page.locator('.live-preview-card');
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.evaluate((el) => el.classList.contains('is-stopped')), false, 'live preview starts expanded');
    assert.equal(await card.locator('.live-preview-btn.is-primary').isVisible(), true, 'Open on Stage visible while live');

    const liveBox = await card.boundingBox();
    assert.ok(liveBox && liveBox.height >= 44, `live card should have full height, got ${liveBox?.height}`);
    await page.screenshot({
      path: path.join(outDir, `live-${theme}.png`),
      clip: { x: Math.max(0, liveBox.x - 10), y: Math.max(0, liveBox.y - 10), width: Math.min(680, liveBox.width + 20), height: liveBox.height + 20 },
    });

    // Open inline preview, then stop server -> must auto-collapse and close iframe.
    await card.locator('.live-preview-inline-btn').click();
    assert.equal(await card.locator('.live-preview-stage').isHidden(), false, 'inline stage opens');

    // 2. Server stops -> auto-collapses to quiet single-line row and tears down iframe.
    await send({ type: 'livePreviewState', chatId: 'lp-demo', url, live: false });
    await page.clock.runFor(60);

    const stoppedState = await card.evaluate((el) => ({
      stopped: el.classList.contains('is-stopped'),
      expanded: el.classList.contains('is-expanded'),
      stageHidden: el.querySelector('.live-preview-stage')?.hidden,
      frameSrc: el.querySelector('.live-preview-frame')?.src,
      stateText: el.querySelector('.live-preview-state')?.textContent,
    }));
    assert.equal(stoppedState.stopped, true, 'card auto-collapses with .is-stopped');
    assert.equal(stoppedState.expanded, false, 'inline expansion cleared on stop');
    assert.equal(stoppedState.stageHidden, true, 'inline stage hidden on stop');
    assert.equal(stoppedState.frameSrc, 'about:blank', 'iframe reset to about:blank on stop');
    assert.equal(stoppedState.stateText, 'Stopped');
    assert.equal(await card.locator('.live-preview-btn.is-primary').isVisible(), false, 'Open on Stage hidden when stopped');

    const stoppedBox = await card.boundingBox();
    assert.ok(stoppedBox && stoppedBox.height <= 34, `stopped card should collapse to compact row, got ${stoppedBox?.height}`);
    await page.screenshot({
      path: path.join(outDir, `stopped-${theme}.png`),
      clip: { x: Math.max(0, stoppedBox.x - 10), y: Math.max(0, stoppedBox.y - 10), width: Math.min(680, stoppedBox.width + 20), height: stoppedBox.height + 20 },
    });

    // 3. Clicking Check re-probes host and live:true re-expands cleanly.
    const sentBefore = (await getSent()).length;
    await card.locator('.live-preview-check-btn').click();
    const probeMsg = (await getSent()).slice(sentBefore).find((m) => m.type === 'probeLivePreview');
    assert.deepEqual(probeMsg, { type: 'probeLivePreview', url }, 'Check posts probeLivePreview');

    await send({ type: 'livePreviewState', chatId: 'lp-demo', url, live: true });
    assert.equal(await card.evaluate((el) => el.classList.contains('is-stopped')), false, 'live:true expands card back');
    assert.equal(await card.locator('.live-preview-btn.is-primary').isVisible(), true);

    // 4. Historical restored preview defaults collapsed and probes asynchronously.
    const sentBeforeRestore = (await getSent()).length;
    await send({
      type: 'chatLoaded',
      chat: {
        id: 'lp-history',
        modelId: 'gemini-4-neon-high',
        messages: [
          { role: 'user', text: 'Run preview' },
          {
            role: 'tool',
            done: true,
            event: {
              toolId: 't-1',
              name: 'run_command',
              command: 'npm run dev',
              output: 'Local: http://localhost:57321',
              livePreview: { url, displayUrl: 'localhost:57321', title: 'Live Preview · :57321', kind: 'web' },
            },
          },
        ],
      },
    });
    await page.clock.runFor(80);
    const restoredCard = page.locator('.live-preview-card');
    await restoredCard.waitFor({ state: 'visible' });
    assert.equal(await restoredCard.evaluate((el) => el.classList.contains('is-stopped')), true, 'restored preview starts collapsed until probed live');
    const restoreProbe = (await getSent()).slice(sentBeforeRestore).find((m) => m.type === 'probeLivePreview' && m.url === url);
    assert.ok(restoreProbe, 'restored preview asks host to probe liveness');

    assert.deepEqual(problems, [], `unexpected console/page errors (${theme})`);
    await page.close();
  }
  console.log('live-preview-ui: PASS');
} finally {
  await browser.close();
}
