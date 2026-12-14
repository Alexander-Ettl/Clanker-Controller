import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const { resolveMediaScriptPath } = createRequire(import.meta.url)('../lib/webview-assets.js');
const out = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'out/ui-review/suggest-active-file');
await fsp.mkdir(out, { recursive: true });
const mediaDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../media');
const readMedia = (file) => {
  const direct = path.join(mediaDir, file);
  if (fs.existsSync(direct)) return fs.readFileSync(direct, 'utf8');
  const compiled = resolveMediaScriptPath(file);
  if (compiled && fs.existsSync(compiled.file)) return fs.readFileSync(compiled.file, 'utf8');
  return fs.readFileSync(direct, 'utf8');
};
const pngData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAK0lEQVR4nO3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAAAAAAAAAAAAeAMBSgABy9X0GQAAAABJRU5ErkJggg==';

const browser = await chromium.launch({ headless: true });
try {
  // 1. Composer suggestion lifecycle in dark (420px), light (420px), and narrow (320px).
  for (const [width, light, tag] of [[420, false, 'dark'], [420, true, 'light'], [320, false, 'narrow']]) {
    const { page, problems } = await openChat(browser, { width, height: 520, realTime: true });
    if (light) await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    await send({ type: 'chatLoaded', chat: { id: 'c1', modelId: 'auto', messages: [] } });

    const strip = page.locator('.compose-row > .composer-context-strip');
    const chip = page.locator('.suggested-file-chip');

    // No open file: no recommendation and context strip stays hidden.
    await send({ type: 'activeEditorFile', enabled: true, file: null });
    assert.equal(await chip.count(), 0, 'no suggestion when no file is open');
    assert.equal(await strip.isVisible(), false, 'empty context strip stays hidden');

    // Open code file: dashed ghost recommendation appears above the composer.
    const ino = {
      uri: 'file:///repo/firmware/Blink/Blink.ino',
      fsPath: '/repo/firmware/Blink/Blink.ino',
      relPath: 'firmware/Blink/Blink.ino',
      name: 'Blink.ino',
    };
    await send({ type: 'activeEditorFile', enabled: true, file: ino });
    await chip.waitFor({ state: 'visible' });
    assert.equal(await chip.locator('.suggested-file-name').textContent(), 'Blink.ino');
    assert.equal(await chip.evaluate(el => getComputedStyle(el).borderTopStyle), 'dashed', 'recommendation uses a dashed border');
    assert.equal(await chip.evaluate(el => getComputedStyle(el).fontStyle), 'italic', 'recommendation uses italic text');

    if (tag !== 'narrow') {
      await page.waitForTimeout(360);
      await page.locator('.compose-row').screenshot({ path: path.join(out, `suggest-only-${tag}.png`) });
    }

    // Clicking the suggestion posts attachSuggestedFile and turns into an attached mention chip.
    await chip.click();
    const req = await page.evaluate(() => window.sent.filter(m => m.type === 'attachSuggestedFile').at(-1));
    assert.ok(req && req.uri === ino.uri, 'clicking posts attachSuggestedFile');
    await send({ type: 'insertMentions', chatId: 'c1', paths: [ino.relPath] });
    await send({ type: 'suggestedFileAttachDone', chatId: 'c1', uri: ino.uri, ok: true });
    assert.equal(await chip.count(), 0, 'suggestion hides once the open file is attached');
    assert.equal(await page.locator('.mention-chip').count(), 1, 'attached mention chip is rendered');

    // Switching to another open file shows the new suggestion right alongside the already-attached file.
    const pic = {
      uri: 'file:///repo/docs/wiring-diagram.png',
      fsPath: '/repo/docs/wiring-diagram.png',
      relPath: 'docs/wiring-diagram.png',
      name: 'wiring-diagram.png',
    };
    await send({ type: 'activeEditorFile', enabled: true, file: pic });
    await chip.waitFor({ state: 'visible' });
    assert.equal(await chip.locator('.suggested-file-name').textContent(), 'wiring-diagram.png');

    if (tag !== 'narrow') {
      await page.waitForTimeout(360);
      await page.locator('.compose-row').screenshot({ path: path.join(out, `attached-plus-suggest-${tag}.png`) });
    }

    // Clicking the image suggestion attaches it as a real attachment chip and hides the suggestion.
    await chip.click();
    await send({
      type: 'attachmentSaved',
      chatId: 'c1',
      attachment: {
        path: '/tmp/1234567890_wiring-diagram.png',
        name: '1234567890_wiring-diagram.png',
        size: 2048,
        mime: 'image/png',
        uri: pngData,
        sourcePath: pic.fsPath,
        sourceUri: pic.uri,
      },
    });
    await send({ type: 'suggestedFileAttachDone', chatId: 'c1', uri: pic.uri, ok: true });
    assert.equal(await chip.count(), 0, 'image suggestion hides once attached');
    assert.equal(await page.locator('.attachment-chip').count(), 1, 'image attachment chip is shown');

    // Removing the attached image restores the open-file suggestion.
    await page.locator('.attachment-chip .attachment-remove').click();
    await chip.waitFor({ state: 'visible' });
    assert.equal(await chip.locator('.suggested-file-name').textContent(), 'wiring-diagram.png');

    // Long filename at narrow 320px stays inside the composer bounds without horizontal overflow.
    if (tag === 'narrow') {
      const longFile = {
        uri: 'file:///repo/src/very-long-architecture-specification-document-v2-final.tsx',
        fsPath: '/repo/src/very-long-architecture-specification-document-v2-final.tsx',
        relPath: 'src/very-long-architecture-specification-document-v2-final.tsx',
        name: 'very-long-architecture-specification-document-v2-final.tsx',
      };
      await send({ type: 'activeEditorFile', enabled: true, file: longFile });
      await chip.waitFor({ state: 'visible' });
      const chipBox = await chip.boundingBox();
      const rowBox = await page.locator('.compose-row').boundingBox();
      assert.ok(chipBox.x >= rowBox.x && chipBox.x + chipBox.width <= rowBox.x + rowBox.width + 1, 'long suggestion stays within composer width');
      await page.waitForTimeout(260);
      await page.locator('.compose-row').screenshot({ path: path.join(out, 'narrow-long.png') });
    }

    // Disabling the setting immediately hides the suggestion.
    await send({ type: 'activeEditorFile', enabled: false, file: null });
    assert.equal(await chip.count(), 0, 'disabling the setting removes the suggestion');

    assert.deepEqual(problems, []);
    await page.close();
  }

  // 2. Settings > Chats & Sound toggle.
  {
    const html = `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(readMedia).join('\n')}</style>
<body class="vscode-dark" style="margin:0;padding:12px;width:460px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${readMedia('agent-icons.js')}</script><script>${readMedia('model-prompts.js')}</script><script>${readMedia('voice-hotkey.js')}</script><script>${readMedia('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('chats');</script>`;
    const settings = await browser.newPage({ viewport: { width: 500, height: 1100 } });
    const errors = [];
    settings.on('pageerror', (error) => errors.push(error.message));
    await settings.setContent(html);
    const sw = settings.locator('[data-role="suggestActiveFile"]');
    assert.equal(await sw.getAttribute('aria-checked'), 'true', 'on by default');
    await sw.click();
    assert.equal(await sw.getAttribute('aria-checked'), 'false');
    assert.deepEqual(await settings.evaluate(() => window.sent.filter((m) => m.type === 'setSuggestActiveFile').at(-1)), { type: 'setSuggestActiveFile', enabled: false });
    await settings.evaluate(() => window.api.fleet({ models: [], clis: {}, services: { suggestActiveFile: true } }));
    assert.equal(await sw.getAttribute('aria-checked'), 'true');
    await settings.evaluate(() => window.api.fleet({ models: [], clis: {}, services: { suggestActiveFile: false } }));
    assert.equal(await sw.getAttribute('aria-checked'), 'false');
    assert.deepEqual(errors, []);
    await settings.close();
  }
} finally {
  await browser.close();
}
console.log('suggest-active-file-ui ok');
