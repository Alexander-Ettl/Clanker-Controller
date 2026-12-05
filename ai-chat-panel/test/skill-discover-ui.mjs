// Skills Browser > Discover: ranking, sorting, filtering and the numbers on each card (installs, stars, trend, freshness).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('out/ui-review/skill-discover');
fs.mkdirSync(outDir, { recursive: true });
const found = (name, repo, installs, extra = {}) => ({ name, repo, source: `https://skills.sh/${repo}/${name}`, installs, ...extra });
const results = [
  found('frontend-design', 'anthropics/skills', 1208102, { official: true, weekly: [96000, 99000, 101000, 103000, 99000, 104000, 105500, 101900] }),
  found('design-taste-frontend', 'leonxlnx/taste-skill', 863920, { weekly: [30000, 41000, 52000, 66000, 80000, 99000, 120000, 151000] }),
  found('web-quality-audit', 'acme/web-quality', 48700, { weekly: [5200, 5100, 4800, 4300, 4100, 3900, 3500, 3100] }),
  found('react-patterns', 'sample/ui', 9100),
  found('tiny-helper', 'solo/tiny', 2),
];
const ago = days => new Date(Date.UTC(2026, 2, 2) - days * 86400000).toISOString(); // the harness pins its clock to 2026-03-02
const stats = {
  'anthropics/skills': { stars: 204331, pushed: ago(1), license: 'Apache-2.0' },
  'leonxlnx/taste-skill': { stars: 12480, pushed: ago(6) },
  'acme/web-quality': { stars: 1840, pushed: ago(140), archived: true },
  'sample/ui': { stars: 310, pushed: ago(400) },
  'solo/tiny': { stars: 2, pushed: '2026-01-10T00:00:00Z' },
};
const browser = await chromium.launch({ headless: true });
try {
  for (const [label, viewport, colorScheme] of [['dark', { width: 900, height: 900 }, 'dark'], ['light', { width: 900, height: 900 }, 'light'], ['narrow', { width: 390, height: 844 }, 'dark']]) {
    const { page } = await openChat(browser, { ...viewport, colorScheme });
    const send = data => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await send({ type: 'openSettings', tab: 'skills' });
    await send({ type: 'skills', skills: [{ name: 'react-patterns', description: 'x', origin: 'user', providers: ['claude'], scope: 'global', file: '/h/react-patterns/SKILL.md', calls: [] }], summary: {} });
    const pane = page.locator('#settingsModal [data-pane="skills"]');
    await pane.getByRole('button', { name: 'Discover', exact: true }).click();
    const request = await page.evaluate(() => window.sent.findLast(m => m.type === 'discoverSkills'));
    assert.deepEqual([request.list, request.query, request.page], ['all-time', '', 0], 'opening Discover loads the all-time ranking');
    await send({ type: 'skillImportResult', request: 'discoverSkills', requestId: request.requestId, results, hasMore: true, page: 0 });
    const asked = await page.evaluate(() => window.sent.findLast(m => m.type === 'skillRepoStats'));
    assert.ok(asked.repos.includes('anthropics/skills'), 'stars are requested for the cards on screen');
    await send({ type: 'skillImportResult', request: 'skillRepoStats', requestId: request.requestId, asked: asked.repos, stats });
    const names = () => pane.locator('.cs-skill-find .cs-skill-name').allInnerTexts();
    assert.deepEqual(await names(), results.map(item => item.name));
    assert.equal(await pane.locator('.cs-skill-find[data-skill="react-patterns"] .is-installed').count(), 1, 'installed skills are marked');
    const sort = pane.getByRole('combobox', { name: 'Sort skills' });
    await sort.selectOption('rising');
    assert.equal((await names())[0], 'design-taste-frontend');
    await sort.selectOption('updated');
    assert.equal((await names())[0], 'frontend-design');
    await sort.selectOption('installs');
    await pane.getByRole('combobox', { name: 'Minimum installs' }).selectOption('10000');
    assert.equal((await names()).length, 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `${label}: horizontal overflow`);
    await pane.getByRole('button', { name: 'Trending today' }).click();
    assert.equal((await page.evaluate(() => window.sent.findLast(m => m.type === 'discoverSkills'))).list, 'trending');
    await pane.getByRole('button', { name: 'All time' }).click();
    await send({ type: 'skillImportResult', request: 'discoverSkills', requestId: (await page.evaluate(() => window.sent.findLast(m => m.type === 'discoverSkills'))).requestId, results, hasMore: true, page: 0 });
    await send({ type: 'skillImportResult', request: 'skillRepoStats', requestId: (await page.evaluate(() => window.sent.findLast(m => m.type === 'discoverSkills'))).requestId, asked: Object.keys(stats), stats });
    await pane.locator('[data-role="skillsDiscover"]').screenshot({ path: path.join(outDir, `${label}.png`) });
    await page.close();
  }
} finally { await browser.close(); }
console.log('skill-discover: passed');
