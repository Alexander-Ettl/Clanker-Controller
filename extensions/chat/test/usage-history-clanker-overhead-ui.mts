import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { readPromptInjectionsSnapshot, measureTurnClankerOverhead } = require('../lib/prompt-injections.ts');
const { extractChatRecords, summarizeRecords } = require('../lib/usage-history.ts');

const outDir = path.resolve(process.argv[2] || 'out/ui-review/usage-history-overhead');
fs.mkdirSync(outDir, { recursive: true });

const snap = readPromptInjectionsSnapshot({
  get: <T>(_k: string, fallback: T): T => fallback,
  skillPath: '/workspace/skills/clanker-controller/SKILL.md',
  defaultSettingsHint: 'Clanker settings: ~/.config/Code/User/globalStorage/clanker-controller-data/session/clanker-settings.json holds settings.',
  defaultPreviewHint: 'Clanker 2D/3D preview: run "~/.clanker/clanker-preview" render|sheet|animate|inspect|validate <file>.',
});

const now = Date.parse('2026-12-25T14:00:00Z');
const freshOv = measureTurnClankerOverhead({
  snapshot: snap,
  agent: 'claude',
  freshSession: true,
  generativeUiParts: [snap.capabilitiesDefault, snap.visualCueDefault, snap.visualShapesDefault],
  reactionsEnabled: true,
});
const resumedOv = measureTurnClankerOverhead({
  snapshot: snap,
  agent: 'claude',
  freshSession: false,
  generativeUiParts: [snap.visualCueDefault],
  reactionsEnabled: true,
});

const messages: any[] = [];
for (let i = 0; i < 12; i++) {
  messages.push({
    role: 'assistant',
    agent: 'claude',
    model: 'claude-sonnet-4-6',
    at: new Date(now - (15 - i) * 3600_000).toISOString(),
    usage: {
      fresh: i === 0 ? 4200 : 1600,
      cachedInput: i === 0 ? 0 : 48000 + i * 3200,
      cacheWrite: i === 0 ? 12000 : 0,
      output: 950,
    },
    clankerOverhead: i === 0 ? freshOv : resumedOv,
  });
}
// Include 2 older untracked turns to verify transparent separation.
for (let j = 0; j < 2; j++) {
  messages.push({
    role: 'assistant',
    agent: 'claude',
    model: 'claude-sonnet-4-6',
    at: new Date(now - (24 + j) * 3600_000).toISOString(),
    usage: { fresh: 1200, cachedInput: 22000, cacheWrite: 0, output: 600 },
  });
}

const sampleSummary = summarizeRecords(
  extractChatRecords({ id: 'demo-chat', agent: 'claude', modelId: 'claude-sonnet-4-6', projectId: 'clanker', messages }, {}, now),
  { range: '30d', now, projects: [{ id: 'clanker', name: 'Clanker Controller' }] },
);
sampleSummary.clankerOverhead.currentConfig = {
  pure: false,
  freshTokens: snap.preview.freshTokens,
  resumedTokens: snap.preview.resumedTokens,
  mcpTokens: snap.preview.mcpTokens,
  freshTotalTokens: snap.preview.freshTotalTokens,
  resumedTotalTokens: snap.preview.resumedTotalTokens,
};

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--disable-gpu'],
});

try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 860, height: 960, scale: 2, realTime: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data: Record<string, unknown>) =>
      page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

    await send({ type: 'openSettings', tab: 'usageHistory' });
    await send({ type: 'usageHistory', data: sampleSummary });
    await page.waitForTimeout(100);

    const card = page.locator('[data-role="uhOverheadCard"]');
    await card.waitFor({ state: 'visible' });
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(60);

    const exactTotalStr = Math.round(sampleSummary.clankerOverhead.totalTokens).toLocaleString('en-US');
    assert.equal((await page.locator('[data-role="uhOvTotal"]').textContent())?.trim(), exactTotalStr);
    assert.match((await page.locator('[data-role="uhOverheadPill"]').textContent()) || '', /12 tracked turns/);
    assert.match((await page.locator('[data-role="uhOverheadFoot"]').textContent()) || '', /2 older turns predate tracking/);
    assert.ok((await card.locator('.cs-uh-overhead-row').count()) >= 5, 'per-source breakdown rows rendered');

    await card.screenshot({ path: path.join(outDir, `clanker-overhead-${theme}.png`), animations: 'disabled' });

    // Clicking "Configure Agent Guidance" jumps directly to the Models tab.
    await page.locator('[data-role="uhOverheadConfigure"]').click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('[data-role="systemPromptCard"]').isVisible(), true, `${theme}: Configure button navigates to Agent Guidance`);

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${theme}: zero horizontal overflow`);
    assert.deepEqual(problems, [], `${theme}: zero console/page errors: ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log(`usage-history-clanker-overhead-ui: PASS (screenshots in ${outDir})`);
} finally {
  await browser.close();
}
