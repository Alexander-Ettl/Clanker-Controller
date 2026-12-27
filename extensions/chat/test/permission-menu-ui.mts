// What "Auto" says about itself: Copilot and Grok have no automatic review, so there it is Full Access.
//   PERMISSION_OUT=<dir> node extensions/chat/test/permission-menu-ui.mts   also saves cropped pictures
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const { models } = createRequire(import.meta.url)('./model-fixture.ts');
const out = process.env.PERMISSION_OUT;
if (out) await fs.mkdir(out, { recursive: true });
const claude = models.find((model: { agent: string }) => model.agent === 'claude');
const copilot = { id: 'copilot-auto', agent: 'copilot', model: 'auto', label: 'Copilot Auto' };

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  await Promise.all(([['dark', 720], ['light', 720], ['dark', 320], ['light', 320]] as const).map(async ([theme, width]) => {
    const { page, problems } = await openChat(browser, { width, height: 900, scale: 2, realTime: true });
    page.setDefaultTimeout(8000);
    const send = (data: object) => page.evaluate((msg) => { window.dispatchEvent(new MessageEvent('message', { data: msg })); }, data);
    const shot = async (name: string, target: ReturnType<typeof page.locator>) => { if (out) await target.screenshot({ path: path.join(out, `${name}-${theme}-${width}.png`) }); };
    await page.evaluate((t) => { document.body.classList.remove('vscode-light', 'vscode-dark'); document.body.classList.add('vscode-' + t); }, theme);
    await send({ type: 'cliConnections', providers: { claude: { enabled: true }, copilot: { enabled: true } } });
    await send({ type: 'permission', mode: 'auto', models: {} });

    const menu = page.locator('.perm-menu');
    const autoHint = async () => {
      await page.locator('#permBtn').click();
      const row = menu.locator('.perm-option[data-mode="auto"]');
      await row.waitFor({ state: 'visible' });
      await page.waitForTimeout(350);
      const hint = row.locator('.model-option-hint');
      assert.equal(await hint.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1), false, `the text is readable in full at ${width}`);
      return (await hint.textContent()) || '';
    };
    const close = () => page.keyboard.press('Escape');

    assert.match(await autoHint(), /Copilot and Grok have none: there it is the same as Full Access/, 'no model chosen yet: names the ones it does not protect');
    await shot('auto-model', menu); await close();

    const choose = async (model: { id: string }) => { await send({ type: 'modelCatalog', catalog: [claude, copilot], available: [claude, copilot] }); await send({ type: 'setActive', modelId: model.id }); };
    await choose(copilot);
    assert.match(await autoHint(), /Copilot.* has no safety check\. Auto approves everything there, the same as Full Access/);
    await shot('copilot', menu); await close();
    await choose(claude);
    assert.equal(await autoHint(), 'An automated safety check approves routine actions.', 'Claude does have one');
    await close();

    await send({ type: 'openSettings', tab: 'safety' });
    const card = page.locator('#settingsModal [data-pane="safety"] .cs-card').first();
    await card.waitFor({ state: 'visible' });
    await card.locator('.permission-pill[data-mode="auto"]').click();
    assert.match(await card.locator('[data-role="permissionDesc"]').innerText(), /Copilot and Grok have no review: there, Auto means Full Access/);
    for (const agent of ['copilot', 'grok']) assert.match(await card.locator(`[data-role="${agent}Perm"]`).innerText(), /^Same as Full Access/);
    assert.equal(await card.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false, `nothing sticks out at ${width}`);
    await page.waitForTimeout(400); await shot('settings', card);
    assert.deepEqual(problems, []);
    await page.close();
  }));
  console.log('permission-menu-ui: ok');
} finally { await browser.close(); }
