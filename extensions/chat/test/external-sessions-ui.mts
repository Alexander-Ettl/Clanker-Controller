// External CLI sessions UI test: Manage Chats inline panel + Settings > Developer shortcut, in dark & light themes.
// Run: node extensions/chat/test/external-sessions-ui.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.EXT_SESSIONS_OUT || 'out/ui-review/external-sessions');
fs.mkdirSync(outDir, { recursive: true });

function buildMockSessions(now: number) {
  return [
  {
    agent: 'claude',
    sessionId: 'claude-live-01',
    path: '/home/dev/.claude/projects/-repo/claude-live-01.jsonl',
    cwd: '/home/dev/Clanker-Controller',
    gitBranch: 'feat/external-import',
    title: 'Investigate streaming reconnect backoff and retry jitter',
    preview: 'Let us tighten the exponential backoff ceiling.',
    model: 'claude-opus-4-6',
    createdAtMs: now - 25 * 60_000,
    updatedAtMs: now - 2_000,
    sizeBytes: 184320,
    turnCountHint: 9,
    activeExternal: true,
    alreadyImported: false,
    existingChatId: null,
  },
  {
    agent: 'codex',
    sessionId: 'codex-02',
    path: '/home/dev/.codex/sessions/2026/04/rollout-codex-02.jsonl',
    cwd: '/home/dev/Clanker-Controller',
    gitBranch: 'main',
    title: 'Benchmark Rust JSONL head/tail scanner against 60 MB logs',
    preview: 'Median scan time dropped to 18 ms.',
    model: 'gpt-5.4-codex',
    createdAtMs: now - 2 * 3600_000,
    updatedAtMs: now - 42 * 60_000,
    sizeBytes: 94200,
    turnCountHint: 6,
    activeExternal: false,
    alreadyImported: false,
    existingChatId: null,
  },
  {
    agent: 'gemini',
    sessionId: 'agy-03',
    path: '/home/dev/.gemini/antigravity-cli/brain/agy-03/.system_generated/logs/transcript.jsonl',
    cwd: '/home/dev/Clanker-Controller',
    gitBranch: null,
    title: 'Redesign Manage Chats toolbar and glass contrast tokens',
    preview: 'Updated light and dark surface ratios.',
    model: 'gemini-4-neon-high',
    createdAtMs: now - 5 * 3600_000,
    updatedAtMs: now - 3 * 3600_000,
    sizeBytes: 51200,
    turnCountHint: 4,
    activeExternal: false,
    alreadyImported: false,
    existingChatId: null,
  },
  {
    agent: 'copilot',
    sessionId: 'cop-04',
    path: '/home/dev/.copilot/session-store.db',
    cwd: '/home/dev/Clanker-Controller',
    gitBranch: 'fix/ci-cache',
    title: 'Fix GitHub Actions cargo cache key invalidation',
    preview: 'Pinned Cargo.lock hash in workflow.',
    model: null,
    createdAtMs: now - 26 * 3600_000,
    updatedAtMs: now - 24 * 3600_000,
    sizeBytes: 12288,
    turnCountHint: 3,
    activeExternal: false,
    alreadyImported: false,
    existingChatId: null,
  },
  {
    agent: 'opencode',
    sessionId: 'ses_oc05',
    path: '/home/dev/.local/share/opencode/opencode.db',
    cwd: '/home/dev/Clanker-Controller',
    gitBranch: null,
    title: 'Verify ACP session/load handshake with OpenCode',
    preview: 'Session resumes cleanly.',
    model: 'deepseek-v4.1',
    createdAtMs: now - 50 * 3600_000,
    updatedAtMs: now - 48 * 3600_000,
    sizeBytes: 24576,
    turnCountHint: 5,
    activeExternal: false,
    alreadyImported: true,
    existingChatId: 'chat-already-imported',
  },
  ];
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 880, height: 740 });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data: unknown) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

    // 1. Open Manage Chats and click External CLI sessions toolbar button
    await send({ type: 'openHistory' });
    await page.locator('#historyModal').waitFor({ state: 'visible' });
    await page.locator('#historyExternalBtn').click();
    await page.locator('#historyExternalPanel').waitFor({ state: 'visible' });

    const scanAsk = await page.evaluate(() => (window as any).sent.find((m: any) => m.type === 'scanExternalSessions'));
    assert.ok(scanAsk, 'clicking External CLI sessions sends scanExternalSessions');
    assert.equal(scanAsk.includeAllFolders, false);

    // Deliver mock multi-vendor sessions anchored to the webview's clock
    const pageNow = await page.evaluate(() => Date.now());
    const MOCK_SESSIONS = buildMockSessions(pageNow);
    await send({
      type: 'externalSessionsResult',
      requestId: scanAsk.requestId,
      cwd: '/home/dev/Clanker-Controller',
      includeAllFolders: false,
      sessions: MOCK_SESSIONS,
      scannedFiles: 42,
      durationMs: 19,
    });

    await page.locator('.history-external-row').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('.history-external-row').count(), 5, 'renders all 5 vendor sessions');
    assert.ok(await page.locator('.history-external-pill.is-active').isVisible(), 'shows Active in terminal pill');
    assert.equal(await page.locator('.history-external-cta.is-imported').innerText(), 'Open chat', 'marks already-imported session');

    // Capture tightly cropped screenshot of the Manage Chats toolbar + external sessions drawer
    const sheet = page.locator('#historyModal .fs-modal-sheet');
    const panel = page.locator('#historyExternalPanel');
    const sheetBox = await sheet.boundingBox();
    const panelBox = await panel.boundingBox();
    assert.ok(sheetBox && panelBox, 'modal and external panel bounding boxes');
    const clipHeight = Math.min(740, Math.ceil((panelBox.y + panelBox.height) - sheetBox.y) + 24);
    await page.screenshot({
      path: path.join(outDir, `panel-${theme}.png`),
      clip: {
        x: Math.max(0, Math.floor(sheetBox.x) - 8),
        y: Math.max(0, Math.floor(sheetBox.y) - 8),
        width: Math.min(880, Math.ceil(sheetBox.width) + 16),
        height: clipHeight,
      },
    });

    // 2. Test provider filter chip
    await page.locator('.history-external-chips [data-agent-filter="claude"]').click();
    assert.equal(await page.locator('.history-external-row').count(), 1, 'filters down to Claude sessions');
    await page.locator('.history-external-chips [data-agent-filter="all"]').click();
    assert.equal(await page.locator('.history-external-row').count(), 5, 'restores all sessions');

    // 3. Test All folders toggle
    await page.locator('.history-external-scope-btn', { hasText: 'All folders' }).click();
    const allAsk = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'scanExternalSessions').at(-1));
    assert.equal(allAsk.includeAllFolders, true, 'All folders toggle requests includeAllFolders: true');
    await send({
      type: 'externalSessionsResult',
      requestId: allAsk.requestId,
      cwd: '/home/dev/Clanker-Controller',
      includeAllFolders: true,
      sessions: MOCK_SESSIONS,
      scannedFiles: 88,
      durationMs: 24,
    });

    // 4. Test Import & open click on Codex row
    await page.locator('.history-external-row[data-agent="codex"] .history-external-cta').click();
    const importAsk = await page.evaluate(() => (window as any).sent.find((m: any) => m.type === 'importExternalSession'));
    assert.ok(importAsk, 'sends importExternalSession');
    assert.equal(importAsk.agent, 'codex');
    assert.equal(importAsk.sessionId, 'codex-02');
    await send({ type: 'externalSessionImported', requestId: importAsk.requestId, chatId: 'new-codex-chat', title: importAsk.title, agent: 'codex', messageCount: 12 });
    await page.locator('#historyModal').waitFor({ state: 'hidden' });

    // 5. Verify Settings > Developer > Scan & import… posts openExternalSessions
    await send({ type: 'openSettings', tab: 'developer' });
    await page.locator('#settingsModal').waitFor({ state: 'visible' });
    const devBtn = page.locator('[data-role="openExternalSessions"]');
    await devBtn.waitFor({ state: 'visible' });
    await devBtn.click();
    const openExtAsk = await page.evaluate(() => (window as any).sent.find((m: any) => m.type === 'openExternalSessions'));
    assert.ok(openExtAsk, 'Settings > Developer Scan & import button posts openExternalSessions');

    assert.deepEqual(problems, [], `no console/page errors in ${theme} theme`);
    await page.close();
  }
  console.log('external-sessions-ui: PASS (dark + light)');
} finally {
  await browser.close();
}
