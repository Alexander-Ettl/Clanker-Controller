import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve('out/ui-review/models-system-skills');
fs.mkdirSync(outDir, { recursive: true });

const SAMPLE_SKILLS = {
  type: 'skills',
  skills: [
    {
      name: 'clanker-ui',
      author: 'Alexander Ettl',
      description: 'Implement or visually verify Clanker Controller chat panel UI using its design rules and browser harness.',
      argumentHint: '',
      disableSlashCommand: false,
      file: '/workspace/.agents/skills/clanker-ui/SKILL.md',
      origin: 'workspace',
      scope: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      models: [],
      calls: [
        { command: '/clanker-ui', note: 'Every agent' },
      ],
      insert: '/clanker-ui ',
    },
    {
      name: 'council',
      author: 'Alex Rivera (example.dev)',
      authorUrl: 'https://example.com/skills/council',
      description: 'Convene independent Claude, Codex and Gemini reviewers through Clanker Controller.',
      argumentHint: '',
      disableSlashCommand: false,
      file: '/home/user/.agents/skills/council/SKILL.md',
      origin: 'user',
      scope: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      models: [],
      calls: [
        { command: '/council', note: 'Every agent' },
      ],
      insert: '/council ',
    },
    {
      name: 'web-frontend-design',
      author: 'Google Gemini (adapted by Alexander Ettl)',
      authorUrl: 'https://github.com/google-gemini/demolab/blob/dbb8bb4/skills/gemini-frontend-design/SKILL.md',
      description: 'Design and build polished web interfaces tailored to the brief across any model.',
      argumentHint: '',
      disableSlashCommand: false,
      file: '/home/user/.agents/skills/web-frontend-design/SKILL.md',
      origin: 'user',
      scope: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      models: [],
      calls: [
        { command: '/web-frontend-design', note: 'Every agent' },
      ],
      insert: '/web-frontend-design ',
    },
    {
      name: 'ponytail',
      author: 'Dietrich Gebert',
      authorUrl: 'https://github.com/DietrichGebert/ponytail',
      description: 'Lazy senior dev mode: the smallest change that fully solves the task.',
      argumentHint: '[lite|full|ultra|off]',
      disableSlashCommand: false,
      file: '/home/user/.agents/skills/ponytail/SKILL.md',
      origin: 'user',
      scope: 'global',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      models: [],
      calls: [
        { command: '/ponytail [lite|full|ultra|off]', note: 'Every agent' },
      ],
      insert: '/ponytail ',
    },
    {
      name: 'tesler',
      author: 'Alexander Ettl',
      description: 'Token-frugal architecture and visual excellence tailored to Gemini 3.8 Flash High.',
      argumentHint: '[spec|plan|audit]',
      disableSlashCommand: false,
      file: '/home/user/.agents/skills/tesler/SKILL.md',
      origin: 'user',
      scope: 'model',
      providers: ['gemini'],
      models: ['gemini-3.8-flash-high'],
      calls: [{ command: '/tesler [spec|plan|audit]', note: 'Antigravity' }],
      insert: '/tesler ',
    },
    {
      name: 'openai-docs',
      author: 'OpenAI',
      description: 'Codex and ChatGPT Work capabilities, official OpenAI API documentation and migrations.',
      argumentHint: '',
      disableSlashCommand: false,
      file: '/home/user/.codex/skills/.system/openai-docs/SKILL.md',
      origin: 'builtin',
      scope: 'provider',
      providers: ['codex'],
      models: [],
      calls: [{ command: '/openai-docs', note: 'Codex' }],
      insert: '/openai-docs ',
    },
    {
      name: 'imagegen',
      author: 'OpenAI',
      description: 'Generate or edit raster images for UI mockups, assets, and illustrations.',
      argumentHint: '',
      disableSlashCommand: false,
      file: '/home/user/.codex/skills/.system/imagegen/SKILL.md',
      origin: 'builtin',
      scope: 'provider',
      providers: ['codex'],
      models: [],
      calls: [{ command: '/imagegen', note: 'Codex' }],
      insert: '/imagegen ',
    },
    {
      name: 'agy-customizations',
      author: 'Google Antigravity',
      description: 'Guide for Antigravity skills, rules, plugins, hooks, and MCP servers.',
      argumentHint: '',
      disableSlashCommand: false,
      file: '/home/user/.gemini/antigravity-cli/builtin/skills/agy-customizations/SKILL.md',
      origin: 'builtin',
      scope: 'provider',
      providers: ['gemini'],
      models: [],
      calls: [{ command: '/agy-customizations', note: 'Antigravity' }],
      insert: '/agy-customizations ',
    },
    {
      name: 'conversations',
      author: 'Google Antigravity',
      description: 'Manage local Antigravity conversations programmatically over HTTP+JSON.',
      argumentHint: '',
      disableSlashCommand: true,
      file: '/home/user/.gemini/antigravity-cli/builtin/skills/conversations/SKILL.md',
      origin: 'builtin',
      scope: 'provider',
      providers: ['gemini'],
      models: [],
      calls: [{ command: 'use the conversations skill', note: 'Mention in prompt' }],
      insert: 'Use the conversations skill: ',
    },
  ],
  summary: { total: 9, global: 4, model: 1, provider: 4, workspace: 1, byProvider: { claude: 0, codex: 2, gemini: 2, copilot: 0 } },
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [label, viewport, colorScheme] of [
    ['desktop-dark', { width: 900, height: 900 }, 'dark'],
    ['narrow-dark', { width: 390, height: 844 }, 'dark'],
    ['desktop-light', { width: 900, height: 900 }, 'light'],
  ]) {
    const { page, problems } = await openChat(browser, { ...viewport, colorScheme });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (label === 'desktop-dark') {
      const input = page.locator('#promptInput');
      await input.fill('/imageg');
      await send(SAMPLE_SKILLS); // The catalog can arrive after the user starts typing.
      await page.locator('.slash-list .mention-name').getByText('/imagegen', { exact: true }).waitFor({ timeout: 3000 });
      await input.fill('/conversations');
      assert.equal(await page.locator('.slash-list .mention-name').getByText('/conversations', { exact: true }).count(), 0);
      await input.fill('/conversations ');
      assert.equal(await input.inputValue(), '/conversations ', 'mention-only skills cannot consume slash commands');
      await input.fill('');
    }
    await send({ type: 'openSettings', tab: 'models' });
    await send({ type: 'fleet', models: [], clis: {}, services: { systemPrompt: { enabled: true, text: '' } } });
    await send(SAMPLE_SKILLS);
    assert.equal(await page.locator('#settingsModal [data-pane="models"] [data-role="skillsCard"]').count(), 0, 'skills left the Models tab');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `${label}: horizontal overflow detected`);

    const modal = page.locator('#settingsModal .fs-modal-sheet');
    await modal.screenshot({ path: path.join(outDir, `${label}-top.png`) });

    await page.locator('#settingsModal .cs-tab[data-tab="skills"]').click();
    await page.locator('[data-role="skillList"] .cs-skill-row').first().waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => window.sent.findLast((m) => m.type === 'requestSkills') != null), true);
    assert.equal(await page.locator('[data-role="tabMetaSkills"]').textContent(), '9 installed');
    const skillsCard = page.locator('#settingsModal [data-pane="skills"] [data-role="skillsCard"]');
    await skillsCard.waitFor();
    await modal.screenshot({ path: path.join(outDir, `${label}-skills.png`) });
    await skillsCard.screenshot({ path: path.join(outDir, `${label}-skills-crop.png`) });

    if (label === 'desktop-dark') {
      await send({ type: 'openSettings', tab: 'models' });
      const sw = page.locator('[data-role="systemPromptEnabled"]');
      assert.equal(await sw.getAttribute('aria-checked'), 'true');
      const area = page.locator('[data-role="systemPromptText"]');
      assert.match(await area.inputValue(), /tightly cropped screenshot/i);

      await area.fill('Always attach tightly cropped visual diffs.');
      await page.locator('[data-role="systemPromptSave"]').click();
      assert.deepEqual(
        await page.evaluate(() => window.sent.findLast((m) => m.type === 'setSystemPrompt')),
        { type: 'setSystemPrompt', text: 'Always attach tightly cropped visual diffs.' },
      );

      await sw.click();
      assert.equal(await sw.getAttribute('aria-checked'), 'false');
      assert.equal(await area.isDisabled(), true);
      assert.deepEqual(
        await page.evaluate(() => window.sent.findLast((m) => m.type === 'setSystemPromptEnabled')),
        { type: 'setSystemPromptEnabled', enabled: false },
      );

      await sw.click();
      assert.equal(await sw.getAttribute('aria-checked'), 'true');
      await page.locator('[data-role="systemPromptReset"]').click();
      assert.deepEqual(
        await page.evaluate(() => window.sent.findLast((m) => m.type === 'setSystemPrompt')),
        { type: 'setSystemPrompt', text: '' },
      );

      await page.locator('#settingsModal .cs-tab[data-tab="skills"]').click();
      assert.equal(await page.locator('[data-role="skillList"] .cs-skill-row').count(), 9);
      assert.equal(await page.locator('[data-role="skillList"] .cs-skill-author').count(), 9);
      await page.locator('[data-role="skillSearch"]').fill('Rivera');
      assert.equal(await page.locator('[data-role="skillList"] .cs-skill-row').count(), 1);
      await page.locator('[data-role="skillList"] .cs-skill-author.is-link').click();
      assert.deepEqual(
        await page.evaluate(() => window.sent.findLast((m) => m.type === 'openUrl')),
        { type: 'openUrl', url: 'https://example.com/skills/council' },
      );
      await page.locator('[data-role="skillSearch"]').fill('');

      await page.locator('[data-role="skillFilters"]').getByRole('button', { name: /Codex/ }).click();
      assert.equal(await page.locator('[data-role="skillList"] .cs-skill-row').count(), 2);

      await page.locator('[data-role="skillFilters"]').getByRole('button', { name: /All/ }).click();
      await page.locator('[data-role="skillSearch"]').fill('conversations');
      assert.equal(await page.locator('[data-role="skillList"] .cs-skill-row').count(), 1);
      assert.match(await page.locator('[data-role="skillList"] .cs-skill-cmd').textContent(), /use the conversations skill/);

      await page.locator('[data-role="skillSearch"]').fill('');
      await page.getByRole('button', { name: 'Use ponytail in chat' }).click();
      assert.deepEqual(
        await page.evaluate(() => window.sent.findLast((m) => m.type === 'useSkillInChat')),
        { type: 'useSkillInChat', name: 'ponytail' },
      );

      await send({ type: 'attachSkill', name: 'ponytail' });
      assert.equal(await page.locator('#settingsModal').isHidden(), true);
      assert.equal(await page.locator('.skill-chip .attachment-name').textContent(), 'ponytail');
    }

    assert.deepEqual(problems, [], `${label}: console/page errors`);
    await page.close();
  }
  console.log('Models settings UI: system prompt toggle/edit/reset, skills grouping/filter/search/use, and responsive captures passed.');
} finally {
  await browser.close();
}
