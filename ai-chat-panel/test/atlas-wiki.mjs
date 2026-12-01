import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

const packagedOrigin = process.argv[2];
const server = packagedOrigin ? null : spawn(process.execPath, ['scripts/ui-atlas.mjs', '--port=0'], { stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  const origin = packagedOrigin || String((await once(server.stdout, 'data'))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, colorScheme: 'dark' });
  const out = 'out/screenshots';
  await fs.mkdir(out, { recursive: true });
  await page.goto(origin + '/atlas/');
  await page.getByRole('link', { name: 'Wiki', exact: true }).click();
  const search = page.getByRole('searchbox');
  const directory = page.getByRole('region', { name: 'Workflows' });
  const contents = page.getByRole('navigation', { name: 'On this page' });
  const catalog = await page.request.get(origin + '/atlas/wiki/catalog.md');
  assert.ok(catalog.ok());
  const rawChapters = [...(await catalog.text()).matchAll(/\]\(\/atlas\/wiki\/raw\/([a-z0-9-]+(?:\/[a-z0-9-]+)+)\.md\)/g)];
  const links = await directory.getByRole('link').evaluateAll(items => items.map(item => item.getAttribute('href')));
  assert.deepEqual([...links].sort(), rawChapters.map(([, key]) => '/atlas/wiki/' + key + '/').sort());
  assert.ok(links.length >= 12);
  await contents.getByRole('link', { name: 'Providers', exact: true }).click();
  assert.match(page.url(), /#workflows-providers$/);
  assert.equal(await page.locator(':target').textContent(), 'Providers');
  if (!packagedOrigin) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => window.scrollTo(0, 0));
    const group = await directory.locator('.group').first().boundingBox();
    await page.screenshot({ path: out + '/atlas-wiki-overview.png', clip: { x: 49, y: 76, width: 1102, height: Math.ceil(group.y + group.height) - 62 } });
    await page.locator('#baseline-and-coverage').evaluate(heading => window.scrollBy(0, heading.getBoundingClientRect().top - 105));
    await page.screenshot({ path: out + '/atlas-wiki-ledger.png', clip: { x: 49, y: 94, width: 1102, height: 720 } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const entry = await directory.getByRole('link').nth(1).boundingBox();
    await page.screenshot({ path: out + '/atlas-wiki-mobile.png', clip: { x: 8, y: 68, width: 374, height: Math.ceil(entry.y + entry.height) - 68 } });
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark' });
  }
  await search.fill('aiChatPanel');
  const results = page.locator('#results');
  const firstResult = results.getByRole('link').first();
  await firstResult.waitFor();
  await search.press('ArrowDown');
  assert.equal(await firstResult.evaluate(link => link === document.activeElement), true, 'ArrowDown focuses the first result');
  for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
  assert.ok(await results.evaluate(list => list.scrollTop > 0), 'keyboard navigation scrolls the results list');
  await page.keyboard.press('Escape');
  assert.equal(await results.isVisible(), false);
  assert.equal(await search.evaluate(input => input === document.activeElement), true, 'Escape returns focus to search');
  await search.fill('aiChatPanel.voiceAutoStopSeconds');
  await firstResult.waitFor();
  assert.match(await firstResult.getAttribute('href'), /entry-point-index\/#voice-and-investigation-settings$/);
  assert.match(await firstResult.textContent(), /aiChatPanel\.voiceAutoStopSeconds/);

  for (const term of ['editor reopens mid-turn', 'SchedulerWatchdog']) {
    await search.fill(term);
    const first = page.locator('#results a').first();
    await first.waitFor();
    assert.match(await first.getAttribute('href'), /editor-handoff\/#when-the-editor-reopens-mid-turn$/);
    await first.click();
    assert.match(page.url(), /#when-the-editor-reopens-mid-turn$/);
  }
  const evidence = await page.getByRole('link', { name: 'Read the regression test' }).getAttribute('href');
  const excerpt = await page.request.get(origin + evidence);
  assert.ok(excerpt.ok());
  assert.match(await excerpt.text(), /^ai-chat-panel\/test\/turn-queue\.test\.js#L96-L150\n\n96  test\('reopening the editor mid-turn/);
  const raw = await page.getByRole('link', { name: 'Markdown' }).getAttribute('href');
  assert.match(await (await page.request.get(origin + raw)).text(), /^# Scheduled turn handoff/);
  await search.fill('no-such-wiki-entry-xyz');
  await results.getByText('No matching sections.').waitFor();
  await search.press('Escape');
  assert.equal(await page.locator('#results').isVisible(), false);
  await page.evaluate(() => window.scrollTo(0, 0));
  if (!packagedOrigin) await page.locator('article').screenshot({ path: out + '/atlas-wiki-handoff.png' });
  await page.setViewportSize({ width: 375, height: 740 });
  await page.emulateMedia({ colorScheme: 'light' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await search.fill('SchedulerWatchdog');
  await page.locator('#results a').first().waitFor();
  await search.press('Enter');
  assert.match(page.url(), /#when-the-editor-reopens-mid-turn$/);
  console.log('Atlas wiki passed search, navigation, evidence, raw Markdown and narrow-screen checks.');
} finally {
  await browser?.close();
  server?.kill();
}
