import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.SLICE_AC_OUT || 'out/ui-review/sliceAC-emote');
fs.mkdirSync(outDir, { recursive: true });

async function applyTheme(page: any, theme: 'dark' | 'light') {
  if (theme !== 'light') return;
  await page.evaluate(() => {
    document.body.classList.remove('vscode-dark');
    document.body.classList.add('vscode-light');
    document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
    document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
    document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
    document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
    document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
  });
}

const browser = await chromium.launch({
  headless: true,
  channel: process.platform === 'win32' ? 'msedge' : undefined,
  args: ['--disable-dev-shm-usage', '--disable-gpu'],
});
try {
  for (const theme of ['dark', 'light'] as const) {
    // 1. 3-Card Welcome Experience Preset inside .empty-state
    const { page, problems } = await openChat(browser, { width: 760, height: 680 });
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await applyTheme(page, theme);

    // By default (when WELCOME_PRESET_DONE is undefined), existing empty state stays undisturbed.
    assert.equal(await page.locator('.welcome-presets').count(), 0, 'welcome presets stay hidden unless first-run flag is false');

    // Host signals first-run state -> 3-card picker renders inside .empty-state.
    await send({ type: 'welcomePresetState', done: false });
    await page.clock.runFor(120);
    const welcome = page.locator('.welcome-presets');
    await welcome.waitFor({ state: 'visible' });
    assert.equal(await welcome.locator('.welcome-preset-card').count(), 3, 'three preset cards rendered');
    assert.equal(await welcome.locator('[data-preset="balanced"] .welcome-preset-badge').textContent(), 'Default');

    const emptyBox = await page.locator('.empty-state').boundingBox();
    assert.ok(emptyBox, 'empty-state bounding box present');
    await page.screenshot({
      path: path.join(outDir, `welcome-presets-${theme}.png`),
      clip: {
        x: Math.max(0, emptyBox.x - 16),
        y: Math.max(0, emptyBox.y - 14),
        width: Math.min(760, emptyBox.width + 32),
        height: Math.min(680 - Math.max(0, emptyBox.y - 14), emptyBox.height + 28),
      },
    });

    // Clicking "Simple & Visual" applies Level 1 + Emote, removes picker, and posts applyExperiencePreset.
    await welcome.locator('[data-preset="simple"]').click();
    await page.clock.runFor(100);
    assert.equal(await page.locator('.welcome-presets').count(), 0, 'welcome presets removed after selection');
    assert.equal(await page.evaluate(() => document.body.dataset.detailLevel), '1', 'detail level set to 1');
    assert.deepEqual(
      await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'applyExperiencePreset')),
      { type: 'applyExperiencePreset', preset: 'simple' },
    );

    // 2. Active turn at Level 1 + Emote: rounded activity pill (💡 -> 🚀 -> 🧪) + user tapback reaction (👍)
    const now = await page.evaluate(() => Date.now());
    await send({
      type: 'chatLoaded',
      chat: {
        id: `slice-ac-emote-${theme}`,
        modelId: 'gemini-4-neon-high',
        messages: [{ role: 'user', text: 'Run the test suite and show a quick chart.' }],
      },
      running: { agentId: 'gemini', startedAt: now - 500 },
    });
    await page.clock.runFor(120);

    const pill = page.locator('.msg-pending');
    await pill.waitFor({ state: 'visible' });
    assert.equal(await pill.evaluate((el) => el.classList.contains('is-emote')), true, 'pill has .is-emote');
    assert.equal(await pill.evaluate((el) => el.classList.contains('is-emote-only')), true, 'Level 1 + Emote has .is-emote-only');
    assert.equal(await pill.locator('.pending-emote').textContent(), '💡', 'initial idle DOTS bubble shows 💡');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Working', 'screen reader keeps truthful verb');

    // Pin user bubble tapback reaction via promptReaction
    await send({ type: 'promptReaction', userIndex: 0, reaction: { emoji: '👍', agent: 'gemini' } });
    await page.clock.runFor(100);
    assert.equal(await page.locator('.msg-group-user .msg-reaction').textContent(), '👍');

    // Live turn_emote swaps emoji cleanly: 💡 -> 🚀 -> 🧪
    await send({ type: 'turn_emote', emoji: '🚀' });
    await page.clock.runFor(100);
    assert.equal(await pill.locator('.pending-emote').textContent(), '🚀');

    await send({ type: 'turn_emote', emoji: '🧪' });
    await page.clock.runFor(100);
    assert.equal(await pill.locator('.pending-emote').textContent(), '🧪');

    const turnBox = await page.locator('.turn').first().boundingBox();
    assert.ok(turnBox, 'turn bounding box present');
    await page.screenshot({
      path: path.join(outDir, `dots-emote-bubble-${theme}.png`),
      clip: {
        x: Math.max(0, turnBox.x - 12),
        y: Math.max(0, turnBox.y - 12),
        width: Math.min(760, turnBox.width + 24),
        height: Math.min(680 - Math.max(0, turnBox.y - 12), turnBox.height + 28),
      },
    });

    // 3. Active turn at Level 2 + Emote: emoji + short human verb (⚙️ Running tool)
    await send({ type: 'detailLevel', level: 2 });
    await send({ type: 'turn_emote', emoji: '🚀' });
    await send({
      type: 'tool_start',
      toolId: 't-mcp',
      name: 'custom_runner',
      command: 'check',
      startedAt: (await page.evaluate(() => Date.now())) - 3000,
    });
    await page.clock.runFor(1100);
    assert.equal(await pill.evaluate((el) => el.classList.contains('is-emote')), true);
    assert.equal(await pill.evaluate((el) => el.classList.contains('is-emote-only')), false, 'Level 2 shows emoji + short verb');
    // A tool's emoji follows its label: a leftover live emoji (🚀) must not sit beside "Running tool".
    assert.equal(await pill.locator('.pending-emote').textContent(), '⚙️');
    assert.equal(await pill.locator('.pending-label').textContent(), 'Running tool');
    // The host's tool emoji (source: deterministic) never reaches the pill; the shell's ⚡ stuck to every later phase.
    await send({ type: 'turn_emote', emoji: '⚡', source: 'deterministic' });
    await page.clock.runFor(100);
    assert.equal(await pill.locator('.pending-emote').textContent(), '⚙️');

    // 4. Inline clanker-ui react block pins to latest user bubble without rendering a broken box
    await send({ type: 'delta', text: '```clanker-ui\n{"type":"react","emoji":"🔥"}\n```\nAll tests passed.', model: 'gemini' });
    await page.clock.runFor(200);
    assert.equal(await page.locator('.msg-group-user .msg-reaction').textContent(), '🔥');
    assert.equal(await page.locator('.cui-react-applied').count(), 1);
    assert.equal(await page.locator('.cui-react-applied').isVisible(), false);

    // 5. Settings 4-stop Running status wording slider includes Expressive (Dot Matrix) at 0 and Emote at stop 1
    await send({ type: 'openSettings', tab: 'look' });
    const row = page.locator('[data-role="statusWordingRow"]');
    await row.waitFor({ state: 'visible' });
    assert.equal(await row.locator('.status-wording-stop').count(), 4, '4 slider stops rendered');
    await row.locator('[data-status-wording="emote"]').click();
    await page.clock.runFor(120);
    assert.equal(await row.getAttribute('data-level'), '1');
    assert.equal(await row.locator('[data-role="statusWordingRange"]').inputValue(), '1');
    assert.deepEqual(
      await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setStatusWording')),
      { type: 'setStatusWording', mode: 'emote' },
    );

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('sliceAC-emote-welcome-ui ok');
} finally {
  await browser.close();
}
