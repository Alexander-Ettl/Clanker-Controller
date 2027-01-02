// Atlas → Standalone app: every version opens at every moment, and the page around them works.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readStandalone } from '../../../scripts/atlas-standalone.mts';
import { startAtlasServer } from './atlas-test-server.mts';

const local = readStandalone();
assert.deepEqual(local.errors, []);
const server = process.argv[2] ? null : await startAtlasServer();
const origin = process.argv[2] || server!.origin;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
  const faults: string[] = [];
  context.on('weberror', (e) => faults.push(String(e.error())));
  // The films are optional local files outside git; the page works without them.
  context.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/standalone/films/films.json')) faults.push(`${r.status()} ${r.url()}`); });
  context.on('request', (r) => { if (!r.url().startsWith(origin) && !/^(about|data|blob):/.test(r.url())) faults.push(`outside request ${r.url()}`); });

  // Every page of every version (v1 and v2), both themes, a few tabs at a time.
  // Recycle each tab periodically so Chromium frees decoded video/image memory across 400 loads.
  const jobs = [
    ...local.sites.flatMap((s) => local.screens.map((screen) => `/standalone/sites/${s.slug}/${screen}.html`)),
    ...local.sitesV2.flatMap((s) => local.screens.map((screen) => `/standalone/sites-v2/${s.slug}/${screen}.html`)),
  ];
  const lanes = [1, 2];
  await Promise.all(lanes.map(async () => {
    let page = await context.newPage();
    let count = 0;
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      if (count && count % 25 === 0) {
        await page.close();
        page = await context.newPage();
      }
      count++;
      for (const theme of ['light', 'dark']) {
        await page.goto(`${origin}${job}?theme=${theme}`);
        const seen = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, text: document.body.innerText.trim().length, wide: document.documentElement.scrollWidth - innerWidth }));
        assert.equal(seen.theme, theme, job);
        assert.ok(seen.text > 20, `${job} is empty`);
        assert.ok(seen.wide <= 1, `${job} is wider than the window`);
      }
    }
    await page.close();
  }));

  const page = await context.newPage();
  await page.goto(`${origin}/atlas/#standalone`);
  const root = page.locator('#page-standalone');
  await root.locator('.sa-card').first().waitFor();
  assert.equal(await root.locator('.sa-card').count(), local.sites.length);
  assert.equal(await page.locator('[data-page="standalone"]').getAttribute('aria-selected'), 'true');
  await root.locator('.sa-card').first().click();
  const first = local.sites[0]!;
  const frame = () => page.frames().find((f) => f.url().includes('/standalone/sites'));
  await page.waitForURL(`**/#standalone/${first.slug}/home`);
  await page.keyboard.press('ArrowRight');
  await page.waitForURL(`**/#standalone/${first.slug}/chat`);
  await root.locator('.sa-moments [aria-selected="true"]', { hasText: 'Chat' }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.waitForURL(`**/#standalone/${local.sites[1]!.slug}/chat`);
  await page.waitForFunction((slug) => [...document.querySelectorAll<HTMLIFrameElement>('.sa-single iframe')].some((f) => f.contentWindow?.location.pathname.includes(`/${slug}/chat`) && f.contentDocument?.readyState === 'complete'), local.sites[1]!.slug);

  if (local.sitesV2.length) {
    await page.keyboard.press('v');
    await page.waitForURL(`**/#standalone/${local.sites[1]!.slug}/chat/v2`);
    await root.locator('.sa-rev [aria-selected="true"]', { hasText: 'Version 2' }).waitFor();
    await page.waitForFunction((slug) => [...document.querySelectorAll<HTMLIFrameElement>('.sa-single iframe')].some((f) => f.contentWindow?.location.pathname.includes(`/sites-v2/${slug}/chat`) && f.contentDocument?.readyState === 'complete'), local.sites[1]!.slug);
    await page.keyboard.press('v');
    await page.waitForURL(`**/#standalone/${local.sites[1]!.slug}/chat`);
    await root.locator('.sa-rev [aria-selected="true"]', { hasText: 'Version 1' }).waitFor();
    await page.waitForFunction((slug) => [...document.querySelectorAll<HTMLIFrameElement>(".sa-single iframe")].some((f) => f.contentWindow?.location.pathname.includes(`/sites/${slug}/chat`) && f.contentDocument?.readyState === "complete"), local.sites[1]!.slug);
  }

  // T flips what is on screen, also when the version's own theme differs from Atlas.
  const before = await frame()!.evaluate(() => document.documentElement.dataset.theme);
  await page.keyboard.press('t');
  await frame()!.waitForFunction((was) => document.documentElement.dataset.theme !== was, before);

  await root.locator('.sa-star').click();
  assert.equal(await root.locator('.sa-star').getAttribute('aria-pressed'), 'true');
  await page.reload();
  await root.locator('.sa-star[aria-pressed="true"]').waitFor();
  assert.match(await root.locator('button', { hasText: 'Copy picks' }).innerText(), /\(1\)/);
  await page.goto(origin + '/atlas/#standalone/table/files/v2');
  await page.reload();
  const table = page.frameLocator('.sa-single iframe');
  await table.locator('a[href="engineering.html"]').click();
  await page.waitForURL('**/#standalone/table/engineering/v2', {timeout: 5000});
  await table.getByText('The elbow hits the crossbar.').waitFor();
  await table.getByRole('button', {name:'Preview raised bar'}).click();
  await table.getByText('52.4 mm minimum clearance.').waitFor();
  for (const [label, pose] of [['Pick · 91', 'end'], ['Start · 1', 'start'], ['Highest · 43', 'peak']]) {
    await table.getByRole('button', {name:label}).click();
    await table.locator('img.revised.' + pose).waitFor();
    assert.equal(await table.locator('.poses img:visible').count(), 1);
  }
  await table.getByRole('button', {name:'Show original'}).click();
  await table.getByText('The elbow hits the crossbar.').waitFor();
  await page.keyboard.press('v');
  await page.waitForURL('**/#standalone/table/files', {timeout: 5000});
  assert.deepEqual(faults, []);
  console.log(`Standalone versions verified (${local.sites.length} v1 + ${local.sitesV2.length} v2 versions, ${(local.sites.length + local.sitesV2.length) * local.screens.length} screens, both themes).`);
} finally {
  await browser?.close();
  server?.close();
}
