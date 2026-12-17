// Real webview with its fake host; no CLI, metered model, or live quota call.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const output = process.env.CLANKER_CODEX_WAIT_SHOTS;
if (output) await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CLANKER_TEST_CHROMIUM ? { executablePath: process.env.CLANKER_TEST_CHROMIUM }
    : process.platform === 'win32' ? { channel: 'msedge' } : {}),
});
const viewport = { width: 390, height: 720 };
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, viewport);
    const send = (data: Record<string, any>) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const getSent = () => page.evaluate(() => [...(window as any).sent]);
    const resetSent = () => page.evaluate(() => { (window as any).sent.length = 0; });
    const themePage = async (target: typeof page) => target.evaluate(light => {
      document.body.classList.toggle('vscode-light', light);
      document.body.classList.toggle('vscode-dark', !light);
      document.documentElement.style.setProperty('--vscode-editor-background', light ? '#f2f1ed' : '#171717');
      document.documentElement.style.setProperty('--vscode-sideBar-background', light ? '#f2f1ed' : '#171717');
      document.documentElement.style.setProperty('--vscode-editor-foreground', light ? '#1f1f1f' : '#ededed');
      document.documentElement.style.setProperty('--vscode-foreground', light ? '#1f1f1f' : '#ededed');
    }, theme === 'light');
    await themePage(page);
    const now = await page.evaluate(() => Date.now());
    const chatId = 'synthetic-codex-lock-' + theme;
    const chat = { id: chatId, modelId: 'auto', messages: [{ role: 'user', text: 'Review the sample project.' }] };
    const locked = { since: now - 1700, retryAt: now + 3800 };
    await send({ type: 'chatLoaded', chat, running: { agentId: 'codex' }, writerWait: locked });
    await page.clock.runFor(250);
    const wait = page.locator('.msg-pending[data-stage="codex-lock"]');
    await wait.waitFor({ timeout: 5000 });
    assert.equal(await wait.locator('.pending-label').textContent(), 'Waiting for Codex lock');
    assert.equal(await wait.locator('[role=status]').textContent(), 'Waiting for Codex lock');
    assert.match(await wait.locator('.pending-detail').textContent() || '', /Retry in [1-4]s/);
    assert.doesNotMatch(await wait.textContent() || '', /Thinking/);
    await send({ type: 'codexWriterWait', chatId: 'unrelated', wait: null });
    assert.equal(await wait.count(), 1);
    if (output) {
      const area = await wait.boundingBox();
      assert.ok(area);
      const clip = { x: 0, width: 390, y: Math.max(0, Math.floor(area.y - 20)), height: 72 };
      await page.screenshot({ path: path.join(output, 'codex-wait-' + theme + '.png'), clip, animations: 'disabled' });
      if (theme === 'dark') for (let frame = 0; frame < 5; frame++) {
        await page.screenshot({ path: path.join(output, 'motion-' + frame + '.png'), clip });
        await page.clock.fastForward(1000);
      }
    }
    await send({ type: 'codexWriterWait', chatId, wait: { since: now - 61_000, retryAt: now + 15_000 } });
    assert.equal(await wait.locator('.pending-label').textContent(), 'Codex lock still held');

    const prompt = page.locator('#promptInput');
    const button = page.locator('#sendBtn');
    await prompt.fill('Continue the review with the test fixtures.');
    await button.focus();
    await button.press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'Send options' });
    const action = menu.getByRole('menuitem', { name: /Interrupt & send now/ });
    await action.waitFor({ timeout: 5000 });
    assert.equal(await menu.count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await button.evaluate(el => document.activeElement === el), true);
    assert.equal(await prompt.inputValue(), 'Continue the review with the test fixtures.');
    await button.click({ button: 'right' });
    await action.waitFor();
    if (output) await menu.screenshot({ path: path.join(output, 'codex-interrupt-menu-' + theme + '.png'), animations: 'disabled' });

    // A changed draft must not be sent through a menu opened for different text.
    await resetSent();
    await prompt.evaluate((el: HTMLTextAreaElement) => { el.value = 'Keep this newer unsent draft.'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await action.evaluate((el: HTMLButtonElement) => el.click());
    assert.equal((await getSent()).some(msg => msg.type === 'send' || msg.type === 'stop'), false);
    assert.equal(await prompt.inputValue(), 'Keep this newer unsent draft.');

    await button.focus();
    await button.press('ContextMenu');
    await action.waitFor();
    await resetSent();
    await action.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
    const mutating = (await getSent()).filter(msg => msg.type === 'send' || msg.type === 'stop' || msg.type === 'steerWithoutInterrupt');
    assert.equal(mutating.length, 1, 'one atomic steer send, not Stop plus Send or a duplicate');
    assert.equal(mutating[0].type, 'send');
    assert.equal(mutating[0].steer, true);
    assert.equal(mutating[0].text, 'Keep this newer unsent draft.');
    assert.equal(await wait.count(), 0);

    // Noninterrupting and ordinary sends retain their existing wire routes.
    await send({ type: 'chatLoaded', chat, running: { agentId: 'codex' } });
    await prompt.fill('Noninterrupting follow-up');
    await resetSent();
    await prompt.press('Control+Enter');
    assert.equal((await getSent()).filter(msg => msg.type === 'steerWithoutInterrupt').length, 1);
    assert.equal((await getSent()).some(msg => msg.type === 'stop' || msg.type === 'send'), false);
    await prompt.fill('Queue this prompt');
    await resetSent();
    await button.click();
    assert.equal((await getSent()).filter(msg => msg.type === 'queueTurn').length, 1);
    assert.equal((await getSent()).some(msg => msg.type === 'stop' || msg.type === 'send'), false);
    assert.deepEqual(problems.filter(problem => problem.kind === 'page-error'), []);

    const rail = await openChat(browser, { ...viewport, sidebar: true });
    const railSend = (data: Record<string, any>) => rail.page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await themePage(rail.page);
    await railSend({ type: 'cliConnections', providers: { codex: { enabled: true, installed: true, auth: 'connected' } } });
    const deck = rail.page.locator('#modelCards');
    const ring = deck.locator('.model-card[data-agent="codex"]');
    await rail.page.clock.fastForward(20_100);
    assert.equal(await deck.getAttribute('aria-busy'), null);
    await ring.waitFor({ timeout: 5000 });
    assert.match(await ring.getAttribute('title') || '', /Codex.*Quota unavailable/);
    assert.match(await ring.locator('.model-card-reset').textContent() || '', /No quota/);
    if (output) await ring.screenshot({ path: path.join(output, 'codex-usage-unavailable-' + theme + '.png'), animations: 'disabled' });
    await railSend({ type: 'quotas', quotas: { codex: { remaining: 72, windowMinutes: 300, resetsAt: Math.floor(now / 1000) + 3600 } } });
    assert.equal(await ring.locator('.model-card-5h').textContent(), '72%');
    assert.doesNotMatch(await ring.getAttribute('class') || '', /is-quota-unavailable/);
    assert.deepEqual(rail.problems.filter(problem => problem.kind === 'page-error'), []);
  }
  console.log('390px Codex lock, usage timeout/recovery, menu keyboard/pointer, stale draft and exactly-once send passed in dark/light.');
} finally {
  await browser.close();
}
