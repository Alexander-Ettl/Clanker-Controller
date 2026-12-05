// Rendered UI verification for Auto Skill Matcher:
// 1. Chat transcript: Auto skill chip on history load + live optimistic turn + quick exclude & Undo toggle (dark + light).
// 2. Settings > Skills: Auto Skill Matcher master switch, backend description, Auto filter pill, and per-skill Auto opt-out/opt-in (dark + light).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const send = (page, data) => page.evaluate((payload) => window.dispatchEvent(new MessageEvent('message', { data: payload })), data);
const out = path.resolve('../out/ui-review/skill-matcher');
fs.mkdirSync(out, { recursive: true });

const SAMPLE_SKILLS_PAYLOAD = {
  type: 'skills',
  autoSkillMatch: true,
  autoSkillBackend: 'local',
  showSkillNames: true,
  summary: { total: 4, global: 4, provider: 0, model: 0, workspace: 0, byProvider: {} },
  favorites: [],
  presets: [],
  extensions: { mcps: [], plugins: [] },
  skills: [
    {
      name: '2d-visual-design',
      description: 'Design, refine, and visually verify functional 2D layouts for apps, websites, slides, and diagrams.',
      scope: 'global',
      origin: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      favorite: true,
      autoMatch: true,
      autoDefaultExcluded: false,
      iconSvg: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="2.2"/><path d="M2.2 5.8h11.6M6.2 5.8v7.6"/></svg>',
      iconSource: 'default',
    },
    {
      name: 'solidcraft-modeling',
      description: 'Build a new 3D solid part, enclosure, bracket, plate, or flange in SolidCraft CAD.',
      scope: 'global',
      origin: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      favorite: false,
      autoMatch: true,
      autoDefaultExcluded: false,
      iconSvg: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="m8 2.2 5 2.8v6L8 13.8 3 11V5z"/><path d="M3 5l5 2.9L13 5M8 7.9v5.9"/></svg>',
      iconSource: 'default',
    },
    {
      name: 'council',
      description: 'Convene independent Claude, Codex and Gemini reviewers for a code or design decision.',
      scope: 'global',
      origin: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      favorite: false,
      autoMatch: false,
      autoDefaultExcluded: true,
      iconSvg: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="5.2" r="1.7"/><path d="M5 13.2v-.8a3 3 0 0 1 6 0v.8"/></svg>',
      iconSource: 'default',
    },
    {
      name: 'claude-config-sync',
      description: 'Cross-platform developer environment syncer and doctor.',
      scope: 'global',
      origin: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      favorite: false,
      autoMatch: false,
      autoDefaultExcluded: true,
      iconSvg: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 11.8h7a2.4 2.4 0 0 0 .3-4.8A3.8 3.8 0 0 0 4.7 6a2.8 2.8 0 0 0-.1 5.8z"/></svg>',
      iconSource: 'default',
    },
  ],
};

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 780, height: 680, scale: 2 });
    page.setDefaultTimeout(7000);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }

    await send(page, SAMPLE_SKILLS_PAYLOAD);
    await send(page, {
      type: 'chatLoaded',
      chat: {
        id: 'auto-skill-test',
        messages: [
          {
            role: 'user',
            text: 'Redesign the billing summary card with cleaner spacing and visual hierarchy.',
            at: '2026-12-05T03:00:00Z',
            autoSkill: { name: '2d-visual-design', confidence: 0.92 },
          },
          {
            role: 'assistant',
            text: 'Updated the card hierarchy using 2d-visual-design principles.',
            agent: 'claude',
            at: '2026-12-05T03:00:10Z',
          },
          {
            role: 'user',
            text: 'Model a 40x60 mm aluminum mounting bracket with M4 holes.',
            at: '2026-12-05T03:01:00Z',
            clientTurnId: 'turn-live-2',
          },
        ],
      },
    });
    await page.clock.runFor(80);

    const groups = page.locator('.msg-group-user');
    const firstChip = groups.first().locator('.skill-chip.is-auto');
    await firstChip.waitFor();
    assert.equal(await firstChip.locator('.attachment-name').textContent(), '2d-visual-design');
    assert.match(await firstChip.locator('.attachment-meta').textContent(), /Auto\s+Skill/);

    // Live update on an optimistic bubble (userMessage arriving after routing)
    assert.equal(await groups.nth(1).locator('.skill-chip.is-auto').count(), 0);
    await send(page, {
      type: 'userMessage',
      clientTurnId: 'turn-live-2',
      text: 'Model a 40x60 mm aluminum mounting bracket with M4 holes.',
      at: '2026-12-05T03:01:00Z',
      autoSkill: { name: 'solidcraft-modeling', confidence: 0.89 },
    });
    const secondChip = groups.nth(1).locator('.skill-chip.is-auto');
    await secondChip.waitFor();
    assert.equal(await secondChip.locator('.attachment-name').textContent(), 'solidcraft-modeling');

    // Quick exclude on second chip shows Excluded state + Undo button
    await secondChip.locator('.skill-chip-exclude').click();
    assert.ok(await secondChip.evaluate((el) => el.classList.contains('is-excluded')));
    assert.equal(await secondChip.locator('.attachment-meta').textContent(), 'Excluded from Auto');
    assert.equal(await secondChip.locator('.skill-chip-exclude').textContent(), 'Undo');
    const undoBox = await secondChip.locator('.skill-chip-exclude').boundingBox();
    assert.ok(undoBox.width >= 36 && undoBox.height <= 26, `Undo button must stay single-line (got ${undoBox.width}x${undoBox.height})`);
    assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'setSkillAutoMatch' && m.name === 'solidcraft-modeling' && m.enabled === false)));

    // Screenshot both states together (active Auto chip on turn 1, excluded+Undo on turn 2)
    const b1 = await groups.first().boundingBox();
    const b2 = await groups.nth(1).boundingBox();
    const chatClip = {
      x: Math.max(0, Math.min(b1.x, b2.x) - 16),
      y: Math.max(0, b1.y - 14),
      width: Math.min(780, Math.max(b1.width, b2.width) + 32),
      height: (b2.y + b2.height + 14) - Math.max(0, b1.y - 14),
    };
    await page.screenshot({ path: path.join(out, `chat-${theme}.png`), clip: chatClip });

    // Clicking Undo re-enables the skill
    await secondChip.locator('.skill-chip-exclude').click();
    assert.ok(await secondChip.evaluate((el) => !el.classList.contains('is-excluded')));
    assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'setSkillAutoMatch' && m.name === 'solidcraft-modeling' && m.enabled === true)));

    // Open Settings > Skills and verify master switch + per-skill Auto toggle + Auto filter
    await send(page, { type: 'openSettings', tab: 'skills' });
    await page.locator('#settingsModal').waitFor({ state: 'visible' });
    await page.locator('#settingsModal .cs-tab[data-tab="skills"]').click();
    await page.locator('[data-role="autoSkillMatch"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-role="autoSkillMatch"]').getAttribute('aria-checked'), 'true');
    assert.match(await page.locator('[data-role="autoSkillMatchDesc"]').textContent(), /local decision model/i);

    const rows = page.locator('[data-role="skillList"] .cs-skill-row');
    assert.equal(await rows.count(), 4);
    const designAutoBtn = rows.filter({ hasText: '2d-visual-design' }).locator('.cs-skill-auto');
    const councilAutoBtn = rows.filter({ hasText: 'council' }).locator('.cs-skill-auto');
    assert.equal(await designAutoBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await councilAutoBtn.getAttribute('aria-pressed'), 'false');

    // Screenshot Settings > Skills card showing Auto Skill Matcher toggle + both Auto-on and Auto-off skill cards
    await page.setViewportSize({ width: 780, height: 840 });
    const skillsCard = page.locator('#settingsModal [data-pane="skills"] [data-role="skillsCard"]');
    const sBox = await skillsCard.boundingBox();
    await page.screenshot({
      path: path.join(out, `settings-${theme}.png`),
      clip: { x: Math.max(0, sBox.x - 8), y: Math.max(0, sBox.y - 8), width: sBox.width + 16, height: Math.min(720, sBox.height + 16) },
    });

    // Toggle council ON for Auto Skill Matcher
    await councilAutoBtn.click();
    assert.equal(await councilAutoBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'setSkillAutoMatch' && m.name === 'council' && m.enabled === true)));

    // Filter to Auto-eligible skills (now 3 of 4)
    await page.locator('[data-role="skillFilters"] button', { hasText: 'Auto (3)' }).click();
    assert.equal(await rows.count(), 3);

    // Toggle master Auto Skill Matcher switch off
    await page.locator('[data-role="autoSkillMatch"]').click();
    assert.equal(await page.locator('[data-role="autoSkillMatch"]').getAttribute('aria-checked'), 'false');
    assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'setAutoSkillMatch' && m.enabled === false)));

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('skill-matcher-ui: dark + light passed');
} finally {
  await browser.close();
}
