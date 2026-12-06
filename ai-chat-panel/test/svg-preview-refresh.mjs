import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-svg-refresh-'));
const file = path.join(root, 'figure.svg');
const out = path.resolve('out/ui-review/svg-preview-refresh');
await fs.mkdir(out, { recursive: true });
const svg = (color, version) => `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="200">
  <rect width="360" height="200" fill="#161820"/>
  <circle cx="180" cy="82" r="44" fill="#${color}"/>
  <text x="180" y="160" fill="#fff" font-size="24" font-family="sans-serif" text-anchor="middle">${version}</text>
</svg>`;
const revisions = [
  svg('ea884c', 'Revision 1'),
  svg('48acd8', 'Revision 2'),
  svg('7dcca3', 'Revision 3'),
];
let browser, host;
try {
  await fs.writeFile(file, revisions[0]);
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const { page, problems } = await openChat(browser, { width: 720, height: 760, realTime: true });
  const { ChatWindowHost } = createRequire(import.meta.url)('../extension');
  const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  host = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root },
    panel: { webview: { postMessage: send } },
  });
  await page.exposeFunction('requestFilePreview', message => host.previewFile(message.path, message.requestId, false, false, message.fallbackPaths, message.imageSize));
  await page.evaluate(() => {
    const push = window.sent.push.bind(window.sent);
    window.sent.push = (...items) => {
      for (const message of items) if (message.type === 'previewFile') void window.requestFilePreview(message);
      return push(...items);
    };
  });

  const message = (file) => ({ role: 'assistant', agent: 'codex', text: `![figure.svg](${file})` });
  const chat = { id: 'svg-revisions', messages: [
    { role: 'user', text: 'Draw the figure.' }, message('figure.svg'),
    { role: 'user', text: 'Show the latest figure.' }, message('./figure.svg'),
  ] };
  await send({ type: 'chatLoaded', chat });
  const cards = page.locator('.chat-image-card.is-svg');
  const image = '.chat-image-card.is-svg img';
  const lightbox = '.image-lightbox.is-open img';
  const waitForRevision = async (version, count, viewer = false) => {
    const src = `data:image/svg+xml;base64,${Buffer.from(version).toString('base64')}`;
    await page.waitForFunction(({ src, image, lightbox, count, viewer }) => {
      const imgs = [...document.querySelectorAll(image)];
      const open = document.querySelector(lightbox);
      return imgs.length === count && [...imgs, ...(viewer ? [open] : [])]
        .every(img => img?.src === src && img.complete && img.naturalWidth > 0);
    }, { src, image, lightbox, count, viewer });
  };
  await waitForRevision(revisions[0], 2);
  assert.equal(host.svgPreviews.size, 1, 'both references share the file watcher');
  await cards.last().screenshot({ path: path.join(out, 'before.png') });
  await cards.last().locator('.chat-image-stage').click();

  await fs.writeFile(file, revisions[1]);
  await waitForRevision(revisions[1], 2, true);
  const replacement = path.join(root, 'replacement.svg');
  await fs.writeFile(replacement, revisions[2]);
  await fs.rename(replacement, file);
  await waitForRevision(revisions[2], 2, true);
  await page.keyboard.press('Escape');
  await page.locator('.image-lightbox').waitFor({ state: 'detached' });
  await page.evaluate(() => document.activeElement?.blur());
  await cards.last().screenshot({ path: path.join(out, 'updated.png') });

  // A later reference with the same filename also uses the refreshed cache.
  await send({ type: 'chatSynced', chat: { ...chat, messages: [...chat.messages, { role: 'user', text: 'Show it again.' }, message('figure.svg')] } });
  await waitForRevision(revisions[2], 3);
  assert.deepEqual(problems, []);
} finally {
  host?.closeSvgPreviews();
  await browser?.close();
  await fs.rm(root, { recursive: true, force: true });
}
