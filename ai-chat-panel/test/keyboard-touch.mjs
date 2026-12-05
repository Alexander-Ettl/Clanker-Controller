import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = 'out/ui-review/keyboard-touch';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const hasTouch of [false, true]) {
    const { page, problems } = await openChat(browser, { width: hasTouch ? 390 : 760, height: 780, hasTouch });
    const post = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    await post({ type: 'chatLoaded', chat: { id: 'input-test', messages: [] } });
    await post({ type: 'turnQueue', chatId: 'input-test', turns: Array.from({ length: 10 }, (_, index) => ({
      id: `prompt-${index}`, text: `Queued prompt ${index + 1}`, modelId: 'auto',
    })) });
    const rows = page.locator('.turn-queue-item');
    await rows.nth(1).waitFor();
    const prompts = rows.locator('.turn-queue-text');
    const actions = page.getByRole('menu', { name: 'Queued prompt actions' });
    if (hasTouch) {
      const strip = page.locator('.turn-queue-strip');
      await page.clock.runFor(400);
      const start = await strip.boundingBox();
      const session = await page.context().newCDPSession(page);
      const touch = (type, y) => session.send('Input.dispatchTouchEvent', {
        type, touchPoints: y == null ? [] : [{ x: Math.round(start.x + start.width / 2), y: Math.round(y) }],
      });
      const bottom = start.y + start.height - 20;
      await touch('touchStart', bottom);
      for (let distance = 15; distance <= 105; distance += 15) {
        await touch('touchMove', bottom - distance);
        await page.clock.runFor(16);
      }
      await touch('touchEnd');
      await page.waitForFunction(() => document.querySelector('.turn-queue-strip').scrollTop > 0, null, { timeout: 5000 });
      assert.equal(await prompts.first().textContent(), 'Queued prompt 1', 'swiping does not reorder prompts');
      await strip.evaluate(el => { el.scrollTop = 0; });
      await rows.first().getByRole('button', { name: 'Prompt actions' }).tap();
      await actions.getByRole('menuitem', { name: 'Select prompt', exact: true }).tap();
      await rows.nth(1).getByRole('button', { name: 'Prompt actions' }).tap();
      await actions.getByRole('menuitem', { name: 'Select prompt', exact: true }).tap();
      await rows.nth(1).getByRole('button', { name: 'Prompt actions' }).tap();
      assert.equal(await actions.getByRole('menuitem', { name: 'Move 2 to top' }).count(), 1);
      await actions.screenshot({ path: `${out}/touch-prompt-actions.png`, animations: 'disabled' });
    } else {
      await page.keyboard.press('Alt+Shift+q');
      assert.equal(await prompts.first().evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Space');
      await page.keyboard.press('Shift+ArrowDown');
      assert.equal(await prompts.nth(2).evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Shift+F10');
      await actions.waitFor();
      assert.equal(await actions.getByRole('menuitem', { name: 'Move 2 to top' }).count(), 1);
      await page.keyboard.press('End');
      assert.equal(await page.locator(':focus').textContent(), 'Deselect prompt');
      await page.keyboard.press('Escape');
      assert.equal(await prompts.nth(2).evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Alt+ArrowUp');
      assert.equal(await prompts.nth(1).textContent(), 'Queued prompt 3');
      assert.equal(await prompts.nth(1).evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Alt+Shift+/');
      const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
      await shortcuts.waitFor();
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.locator(':focus').getAttribute('aria-label'), 'Close');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.locator(':focus').textContent(), 'Rebind editor commands');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('ArrowDown');
      assert.match(await page.locator(':focus').textContent(), /Focus transcript/);
      await shortcuts.locator('.fs-modal-sheet').screenshot({ path: `${out}/shortcuts.png`, animations: 'disabled' });
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#transcript').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Alt+Shift+c');
      assert.equal(await page.locator('#promptInput').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Alt+Shift+s');
      await page.getByRole('dialog', { name: 'Settings' }).waitFor();
      await page.locator('[data-tab="chats"]').click();
      await page.getByRole('button', { name: 'View shortcuts' }).press('Enter');
      await shortcuts.waitFor();
      await page.getByRole('button', { name: 'Rebind editor commands' }).press('Enter');
      assert.ok(await page.evaluate(() => window.sent.some(message => message.type === 'openClankerKeybindings')));
      await page.keyboard.press('Escape');
    }
    const dxf = fs.readFileSync(new URL('../../tools/ui-atlas/assets/takt-r1-pcb.dxf', import.meta.url)).toString('base64');
    await page.keyboard.press('Escape');
    await page.evaluate(async uri => {
      const fixture = document.createElement('div');
      fixture.style.cssText = 'position:fixed;inset:30px 20px auto;z-index:2000';
      document.body.append(fixture);
      const viewport = window.cadViewer.createViewport({ uri, name: 'PCB', formatOverride: 'dxf', compact: true });
      fixture.append(viewport.element);
      await viewport.ready;
      window.inputTestCad = viewport;
    }, `data:application/octet-stream;base64,${dxf}`);
    const camera = page.getByRole('group', { name: /CAD preview of PCB/ });
    const readCamera = () => page.evaluate(() => {
      const { zoom, panX } = window.inputTestCad.state;
      return { zoom, panX };
    });
    if (hasTouch) {
      const session = await page.context().newCDPSession(page);
      const bounds = await camera.locator('canvas.cad-canvas').boundingBox();
      const pinch = (type, spread) => session.send('Input.dispatchTouchEvent', {
        type, touchPoints: spread == null ? [] : [-1, 1].map((sign, id) => ({
          id, x: Math.round(bounds.x + bounds.width / 2 + sign * spread),
          y: Math.round(bounds.y + bounds.height / 2),
        })),
      });
      await pinch('touchStart', 22);
      await pinch('touchMove', 45);
      await pinch('touchMove', 58);
      await pinch('touchEnd');
      assert.ok((await readCamera()).zoom > 1.5, 'two fingers zoom the CAD view');
    } else {
      await camera.focus();
      await page.keyboard.press('ArrowRight');
      assert.equal((await readCamera()).panX, 24);
      await page.keyboard.press('Equal');
      assert.ok((await readCamera()).zoom > 1);
      await page.keyboard.press('Home');
      assert.deepEqual(await readCamera(), { zoom: 1, panX: 0 });
    }
    assert.deepEqual(problems, []);
    await page.close();
  }
} finally {
  await browser.close();
}
