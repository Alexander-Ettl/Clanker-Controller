// Chat image cards show only the image: no file-name/actions strip. Name, Download, Mark up and
// Open in VS Code are in the right-click menu (also Shift+F10 on the focused image) and the enlarged view.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { unwatchFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-image-card-'));
const outDir = path.resolve('out/ui-review/chat-image-card');
await fs.mkdir(outDir, { recursive: true });
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 620, height: 700, scale: 2, realTime: true });
    if (theme === 'light') await page.evaluate(() => document.body.classList.replace('vscode-dark', 'vscode-light'));
    const { ChatWindowHost } = require('../extension.ts');
    const emit = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    const host = Object.assign(Object.create(ChatWindowHost.prototype), {
      deps: { workspaceDir: root, sessionDir: root },
      panel: { webview: { postMessage: emit, asWebviewUri: (uri) => `http://127.0.0.1/image-card/${path.basename(uri.fsPath)}` } },
    });
    const pngPath = path.join(root, 'inbox-dark.png');
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 480; c.height = 270;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 480, 270); grad.addColorStop(0, '#2b3a55'); grad.addColorStop(1, '#6b4f9a');
      g.fillStyle = grad; g.fillRect(0, 0, 480, 270);
      g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(28, 28, 140, 214); g.fillRect(186, 28, 266, 40);
      return c.toDataURL().split(',')[1];
    });
    await fs.writeFile(pngPath, Buffer.from(png, 'base64'));
    await page.exposeFunction('serveImagePreview', message => host.previewFile(message.path, message.requestId, false, false, message.fallbackPaths, message.imageSize));
    await page.evaluate(() => {
      const push = window.sent.push.bind(window.sent);
      window.sent.push = (...messages) => {
        for (const message of messages) if (message.type === 'previewFile') void window.serveImagePreview(message);
        return push(...messages);
      };
    });
    await emit({ type: 'chatLoaded', chat: { id: 'image-card', modelId: 'auto', messages: [
      { role: 'assistant', text: 'Here is the new inbox:\n\n![inbox-dark.png](./inbox-dark.png)' },
    ] } });

    const card = page.locator('.chat-image-card[data-ext="png"]');
    const img = card.locator('.chat-image-stage img');
    await img.waitFor();
    await page.waitForTimeout(700);
    assert.equal(await card.locator('.chat-image-head').isVisible(), false, 'no header strip above the image');
    const [cardBox, stageBox] = await Promise.all([card.boundingBox(), card.locator('.chat-image-stage').boundingBox()]);
    assert.ok(Math.abs(cardBox.y - stageBox.y) <= 1.5, `image starts at the card's top edge (${cardBox.y} vs ${stageBox.y})`);
    assert.equal(await card.locator('.chat-image-stage').getAttribute('title'), 'inbox-dark.png', 'file name stays available as a tooltip');
    await card.screenshot({ path: path.join(outDir, `card-${theme}.png`) });

    // Right-click: name heading plus the actions the header used to carry.
    const box = await img.boundingBox();
    await page.mouse.click(box.x + 60, box.y + 40, { button: 'right' });
    const menu = page.locator('.image-context-menu');
    await menu.waitFor();
    assert.equal((await menu.locator('.image-context-heading').textContent())?.trim(), 'inbox-dark.png');
    const actions = await menu.locator('.image-context-item').evaluateAll(items => items.map(i => i.dataset.action));
    for (const action of ['download', 'open', 'markup', 'copy', 'answer']) assert.ok(actions.includes(action), `menu has ${action}: ${actions}`);
    const menuBox = await menu.boundingBox();
    await page.screenshot({ path: path.join(outDir, `menu-${theme}.png`), clip: {
      x: Math.max(0, box.x - 4), y: Math.max(0, box.y - 4), width: Math.min(620 - box.x + 4, Math.max(box.width, menuBox.x + menuBox.width - box.x) + 12),
      height: Math.max(box.height, menuBox.y + menuBox.height - box.y) + 12,
    } });
    await menu.locator('[data-action="open"]').click();
    const opened = await page.evaluate(() => window.sent.filter(m => m.type === 'openFile').map(m => m.path));
    assert.ok(opened.some(p => p.endsWith('inbox-dark.png')), `Open in VS Code posts openFile: ${opened}`);

    // Keyboard: Shift+F10 on the focused image opens the same menu; Escape returns focus.
    await card.locator('.chat-image-stage').focus();
    await page.keyboard.press('Shift+F10');
    await menu.waitFor();
    assert.ok((await menu.locator('[data-action="markup"]').count()) === 1, 'keyboard menu offers Mark up');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });

    // Enlarged view still opens on click.
    await card.locator('.chat-image-stage').click();
    await page.locator('.image-lightbox.is-open').waitFor();
    await page.keyboard.press('Escape');
    assert.deepEqual(problems, []);
    host.panelDisposed = true;
    for (const [file, onChange] of host.documentPreviewWatches || []) unwatchFile(file, onChange);
    await page.close();
  }
  console.log('chat-image-card-ui: header-free image cards, right-click/Shift+F10 actions and enlarged view passed (dark + light).');
} finally {
  await browser.close();
  await fs.rm(root, { recursive: true, force: true });
}
