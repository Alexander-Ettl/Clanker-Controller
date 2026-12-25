import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { readPromptInjectionsSnapshot } = require('../lib/prompt-injections.ts');

const outDir = path.resolve(process.argv[2] || 'out/ui-review/prompt-injections');
fs.mkdirSync(outDir, { recursive: true });

const SAMPLE_SNAPSHOT = readPromptInjectionsSnapshot({
  get: <T>(_key: string, fallback: T): T => fallback,
  skillPath: '/workspace/skills/clanker-controller/SKILL.md',
  defaultSettingsHint:
    'Clanker settings: ~/.config/Code/User/globalStorage/clanker-controller-data/session/clanker-settings.json holds Clanker Controller\'s settings as JSON ("aiChatPanel.*" keys).',
  defaultPreviewHint:
    'Clanker 2D/3D preview: run "~/.clanker/clanker-preview" render|sheet|animate|inspect|validate <file> to screenshot or validate CAD, scenes, and drawings.',
});

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--disable-gpu'],
});
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 820, height: 1280, scale: 2, realTime: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (msg: Record<string, unknown>) =>
      page.evaluate((data: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', { data })), msg);

    await send({ type: 'openSettings', tab: 'models' });
    await send({
      type: 'fleet',
      models: [],
      clis: {},
      services: {
        systemPrompt: SAMPLE_SNAPSHOT.items.systemPrompt,
        promptInjections: SAMPLE_SNAPSHOT,
      },
    });
    await page.waitForTimeout(120);

    const card = page.locator('[data-role="systemPromptCard"]');
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(80);

    // Verify top token transparency banner shows real Turn 1, Per resumed turn, and 20-turn estimates.
    const budgetBanner = page.locator('[data-role="injBudgetBanner"]');
    await budgetBanner.waitFor();
    assert.match((await page.locator('[data-role="injMetricFresh"]').textContent()) || '', /^~[\d,]+ tok$/);
    assert.match((await page.locator('[data-role="injMetricResumed"]').textContent()) || '', /^~[\d,]+ tok$/);
    assert.match((await page.locator('[data-role="injMetricSession"]').textContent()) || '', /^~[\d.,]+k? tok$/);
    assert.match((await page.locator('[data-role="injBudgetPill"]').textContent()) || '', /Text ~[\d,]+ · MCP ~[\d,]+/);
    assert.match(
      (await page.locator('[data-role="injBudgetCopy"]').textContent()) || '',
      /potentially save up to ~[\d,]+ tokens\/turn/,
    );

    // Verify all 5 injection rows exist and live preview shows Fresh turn verbatim text.
    assert.equal(await card.locator('.cs-inj-row').count(), 5);
    const previewCode = page.locator('[data-role="injPreviewCode"]');
    const freshText = (await previewCode.textContent()) || '';
    assert.ok(freshText.includes('You run in Clanker Controller.'), 'Fresh preview includes capabilities index');
    assert.ok(freshText.includes('Visual reply cue:'), 'Fresh preview includes visual reply cue');
    assert.ok(freshText.includes('[Your message]'), 'Fresh preview includes user message anchor');
    assert.ok(freshText.includes('clanker-settings.json'), 'Fresh preview includes settings self-edit hint');
    assert.ok(freshText.includes('clanker-preview'), 'Fresh preview includes 2D/3D preview hint');
    assert.match((await page.locator('[data-role="injPreviewMcp"]').textContent()) || '', /MCP tools attached.*with react/);

    // Capture crisp full card + tightly cropped top token banner screenshots.
    await card.screenshot({ path: path.join(outDir, `prompt-injections-${theme}.png`), animations: 'disabled' });
    await budgetBanner.screenshot({ path: path.join(outDir, `token-budget-banner-${theme}.png`), animations: 'disabled' });

    // Switch preview to Resumed turn and verify fresh-only index disappears.
    await page.locator('[data-role="injPreviewResumed"]').click();
    const resumedText = (await previewCode.textContent()) || '';
    assert.ok(!resumedText.includes('You run in Clanker Controller.'), 'Resumed preview omits fresh-only capabilities index');
    assert.ok(resumedText.includes('Visual reply cue:'), 'Resumed preview keeps per-turn visual reply cue');
    await page.locator('[data-role="injPreviewFresh"]').click();

    // Edit Settings Self-Edit Hint and verify live preview updates immediately and Save posts setPromptInjection.
    await card.locator('.cs-inj-row[data-inj="settingsHint"] > summary').click();
    const settingsArea = page.locator('[data-role="injSettingsHintText"]');
    await settingsArea.fill('Custom settings hint only.');
    assert.ok(((await previewCode.textContent()) || '').includes('Custom settings hint only.'), 'Live preview reflects draft edits');
    await page.locator('[data-role="injSettingsHintSave"]').click();
    assert.deepEqual(
      await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setPromptInjection')),
      { type: 'setPromptInjection', id: 'settingsHint', text: 'Custom settings hint only.' },
    );
    assert.equal(await page.locator('[data-role="injBadgeSettingsHint"]').isVisible(), true, 'Custom badge shown after save');

    // Reset default restores default hint and hides Custom badge.
    await page.locator('[data-role="injSettingsHintReset"]').click();
    assert.deepEqual(
      await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setPromptInjection')),
      { type: 'setPromptInjection', id: 'settingsHint', text: '' },
    );
    assert.equal(await page.locator('[data-role="injBadgeSettingsHint"]').isVisible(), false, 'Custom badge hidden after reset');
    // Collapse settingsHint row again so the pure-defaults capture shows the full live preview cleanly.
    await card.locator('.cs-inj-row[data-inj="settingsHint"] > summary').click();

    // Toggle master switch: Use pure agent defaults -> confirmation dialog appears first; cancel keeps it OFF.
    const pureSwitch = page.locator('[data-role="pureAgentDefaults"]');
    await pureSwitch.click();
    const confirmDialog = page.locator('[data-role="pureDefaultsDialog"]');
    await confirmDialog.waitFor();
    assert.equal(await pureSwitch.getAttribute('aria-checked'), 'false', 'switch stays off until confirmed');
    assert.equal(
      await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'setPureAgentDefaults').length),
      0,
      'setPureAgentDefaults not posted before confirmation',
    );
    assert.match((await confirmDialog.textContent()) || '', /Are you sure you really want to turn this on\?/);
    assert.equal(await confirmDialog.locator('.cs-pure-loss-list li').count(), 5);

    await confirmDialog.screenshot({ path: path.join(outDir, `pure-defaults-popup-${theme}.png`), animations: 'disabled' });

    await confirmDialog.locator('[data-role="pureDefaultsCancel"]').click();
    assert.equal(await confirmDialog.count(), 0, 'cancel closes confirmation dialog');
    assert.equal(await pureSwitch.getAttribute('aria-checked'), 'false', 'cancel leaves pure defaults off');

    // Open again and confirm -> preview drops to ONLY [Your message] + 0 guidance + 0 Clanker tokens in banner.
    await pureSwitch.click();
    await confirmDialog.waitFor();
    await confirmDialog.locator('[data-role="pureDefaultsConfirm"]').click();
    assert.equal(await confirmDialog.count(), 0, 'confirm closes confirmation dialog');
    assert.equal(await pureSwitch.getAttribute('aria-checked'), 'true');
    assert.equal((await previewCode.textContent())?.trim(), '[Your message]');
    assert.match((await page.locator('[data-role="injPreviewTokens"]').textContent()) || '', /0 guidance/);
    assert.match((await page.locator('[data-role="injPreviewMcp"]').textContent()) || '', /MCP tools: none/);
    assert.equal((await page.locator('[data-role="injMetricResumed"]').textContent())?.trim(), '0 tok');
    assert.match((await page.locator('[data-role="injBudgetCopy"]').textContent()) || '', /Saving up to ~[\d,]+ tokens\/turn/);
    assert.deepEqual(
      await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setPureAgentDefaults')),
      { type: 'setPureAgentDefaults', enabled: true },
    );

    if (theme === 'dark') {
      await card.screenshot({ path: path.join(outDir, 'prompt-injections-pure-dark.png'), animations: 'disabled' });
    }

    // Turning Pure Agent Defaults OFF restores immediately without a confirmation dialog.
    await pureSwitch.click();
    assert.equal(await confirmDialog.count(), 0, 'disabling pure defaults needs no confirmation popup');
    assert.equal(await pureSwitch.getAttribute('aria-checked'), 'false');
    assert.deepEqual(
      await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setPureAgentDefaults')),
      { type: 'setPureAgentDefaults', enabled: false },
    );

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${theme}: no horizontal overflow`);
    assert.deepEqual(problems, [], `Unexpected webview errors (${theme}): ${JSON.stringify(problems)}`);
    await page.close();
  }

  console.log(`prompt-injections-ui: PASS (screenshots in ${outDir})`);
} finally {
  await browser.close();
}
