import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { PRESET_LIST, presetIcons } = require('../lib/skill-prefs.js');

const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      env: { language: 'en' },
      Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) },
      workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: '/panel',
  panel: { sidebar: true },
  deps: { getModels: () => ({}) },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'claude',
});
const html = host.renderHtml({
  cspSource: origin,
  asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/'),
});
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review/plus-menu', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const presetsMap = presetIcons();
const presets = PRESET_LIST.map(([id, label]) => ({ id, label, svg: presetsMap[id] || '' }));

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 860, height: 780 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    const ct = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
    return route.fulfill({ contentType: ct, body: fs.readFileSync(file) });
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
  await page.locator('#attachBtn').waitFor({ state: 'visible' });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  await send({ type: 'chatLoaded', chat: { id: 'skills-test', messages: [] } });

  const sampleSkills = [
    {
      name: 'web-frontend-design',
      description: 'Design and build polished web interfaces and landing pages.',
      scope: 'global',
      origin: 'user',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      calls: [{ command: '/web-frontend-design', note: 'Claude · Antigravity · Copilot' }, { command: '$web-frontend-design', note: 'Codex' }],
      insert: '/web-frontend-design ',
      insertByAgent: { codex: '$web-frontend-design ' },
      favorite: true,
      icon: { kind: 'preset', id: 'frontend' },
      iconSvg: presetsMap.frontend,
    },
    {
      name: 'ship-check',
      description: 'Investigate, fix, and verify consequential issues before release.',
      scope: 'global',
      origin: 'user',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      calls: [{ command: '/ship-check', note: 'Claude · Antigravity · Copilot' }],
      insert: '/ship-check ',
      insertByAgent: { codex: '$ship-check ' },
      favorite: true,
      icon: { kind: 'preset', id: 'testing' },
      iconSvg: presetsMap.testing,
    },
    {
      name: 'anki-deck-builder',
      description: 'Build exam-ready Anki flashcard decks from lecture notes.',
      scope: 'global',
      origin: 'user',
      providers: ['claude', 'codex', 'gemini', 'copilot'],
      calls: [{ command: '/anki-deck-builder', note: 'Claude · Antigravity · Copilot' }],
      insert: '/anki-deck-builder ',
      insertByAgent: { codex: '$anki-deck-builder ' },
      favorite: false,
      icon: null,
      iconSvg: '',
    },
  ];
  await send({
    type: 'skills',
    skills: sampleSkills,
    favorites: sampleSkills.filter((s) => s.favorite),
    presets,
    summary: { total: 3, global: 3, model: 0, provider: 0, byProvider: {} },
    extensions: {
      mcps: [{ name: 'figma', provider: 'workspace', transport: 'http' }, { name: 'github', provider: 'claude', transport: 'stdio' }],
      plugins: [{ name: 'figma@official', provider: 'claude' }],
    },
  });

  // 1. Open upward Liquid Glass + menu from #attachBtn
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu.is-open').waitFor({ state: 'visible' });
  await page.waitForTimeout(280);
  const composerBox = await page.locator('.composer').boundingBox();
  const menuBox = await page.locator('#plusMenu').boundingBox();
  assert.ok(menuBox.y < composerBox.y - 120, `plus menu opens upward above the composer (menu.y=${menuBox.y}, composer.y=${composerBox.y})`);
  assert.equal(await page.locator('#plusMenu [data-skill]').count(), 3, 'lists every skill');
  assert.deepEqual(await page.locator('#plusMenu [data-skill]').evaluateAll(rows => rows.map(row => row.dataset.skill)), ['web-frontend-design', 'ship-check', 'anki-deck-builder'], 'pinned skills first');
  assert.match(await page.locator('#plusMenu [data-plus-action="extensions"]').textContent(), /2 MCP · 1 plugins/);
  await page.screenshot({ path: path.join(outDir, '01-plus-menu-open.png') });

  // A picked skill stays separate from the draft.
  await page.locator('#promptInput').click();
  await page.locator('#promptInput').fill('Build the pricing section');
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu.is-open').waitFor({ state: 'visible' });
  await page.locator('#plusMenu [data-skill="web-frontend-design"]').click();
  const prompt = page.locator('#promptInput');
  const chips = page.locator('.compose-row .skill-chip');
  assert.equal(await prompt.inputValue(), 'Build the pricing section');
  assert.equal(await chips.locator('.attachment-name').textContent(), 'web-frontend-design');
  await page.waitForTimeout(650);
  await chips.first().screenshot({ path: path.join(outDir, 'attached-skill.png'), animations: 'disabled' });
  await prompt.fill('$ship-check /web-frontend-design Build the pricing section');
  assert.equal(await prompt.inputValue(), 'Build the pricing section');
  assert.equal(await chips.count(), 2);
  await chips.getByRole('button', { name: 'Remove skill ship-check' }).click();
  await prompt.press('Enter');
  const turn = await page.evaluate(() => window.sent.findLast(msg => msg.type === 'send'));
  assert.equal(turn.text, 'use skill web-frontend-design\n\nBuild the pricing section');
  assert.deepEqual(turn.attachments, []);
  assert.equal(await chips.count(), 0);
  assert.equal(await page.locator('.msg-attachments .skill-chip .attachment-name').textContent(), 'web-frontend-design');
  const iconOffset = await page.locator('.msg-attachments .skill-chip-mark svg').evaluate(svg => {
    const icon = svg.getBoundingClientRect();
    const tile = svg.parentElement.getBoundingClientRect();
    return Math.hypot(icon.x - tile.x + (icon.width - tile.width) / 2, icon.y - tile.y + (icon.height - tile.height) / 2);
  });
  assert.ok(iconOffset < 0.1, `sent skill icon is centered within its tile (offset ${iconOffset}px)`);

  await prompt.fill('/ship-check');
  await prompt.press('Enter');
  const queued = await page.evaluate(() => window.sent.findLast(msg => msg.type === 'queueTurn').turn);
  assert.equal(queued.text, 'use skill ship-check');
  await page.locator('.turn-queue-item').first().locator('.turn-queue-text').dblclick();
  assert.equal(await chips.locator('.attachment-name').textContent(), 'ship-check');
  assert.equal(await prompt.inputValue(), '');
  await prompt.press('Enter');
  await send({ type: 'chatLoaded', chat: { id: 'saved-skills', messages: [], draft: turn.text } });
  assert.equal(await chips.locator('.attachment-name').textContent(), 'web-frontend-design');
  assert.equal(await prompt.inputValue(), 'Build the pricing section');

  // 3. Test MCP action dispatches addMcpServerFlow
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu [data-plus-action="addMcp"]').click();
  assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'addMcpServerFlow')));

  // 4. Open Skills browser via + menu -> star a skill and open icon picker + AI generate
  await page.locator('#attachBtn').click();
  await page.locator('#plusMenu [data-plus-action="manageSkills"]').click();
  await page.locator('#settingsModal .fs-modal-sheet').waitFor({ state: 'visible' });
  await page.locator('.cs-skill-row[data-skill="anki-deck-builder"] .cs-skill-fav').click();
  assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'toggleFavoriteSkill' && m.name === 'anki-deck-builder')));
  await page.locator('.cs-skill-row[data-skill="anki-deck-builder"] .cs-skill-icon-btn').click();
  await page.locator('.cs-skill-icon-tray').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.cs-skill-preset-btn').count(), 96, '96 preset icons available');
  await page.screenshot({ path: path.join(outDir, '02-skills-browser-icon-picker.png') });
  await page.locator('.cs-skill-ai-btn').click();
  assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'generateSkillIcon' && m.name === 'anki-deck-builder')));

  assert.deepEqual(errors, [], `zero page errors: ${errors.join('; ')}`);
  console.log('plus-menu-skills ok');
} finally {
  await browser.close();
}
