// Visual & behavioral verification of rich file/folder badge rendering (including Makefile, .qml, .wav, .gitignore,
// folders, and README.md from the reported screenshot) and the right-click "Reveal in Dolphin" context menu.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: '/panel',
  panel: { sidebar: false },
  deps: { getModels: () => ({}) },
  run: null,
  activeModelId: 'gemini-4-neon-high',
  activeAgent: 'gemini',
  lastRoutedAgent: 'gemini',
});
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 780, height: 560 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage(msg) { window.sent.push(msg); }, getState: () => ({}), setState() {} });
  });
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.evaluate(() => { window.FILE_MANAGER_LABEL = 'Reveal in Dolphin'; });

  const reply = [
    'Committed and pushed to `origin/main` as `bfb7e7d`:',
    '- **Shipped files:** `example-gui/hud-c/` ([hud_main.c](file:///home/user/projects/Example%20App%20Linux/example-gui/hud-c/hud_main.c), [Makefile](file:///home/user/projects/Example%20App%20Linux/example-gui/hud-c/Makefile), [wlr-layer-shell-unstable-v1.xml](file:///home/user/projects/Example%20App%20Linux/example-gui/hud-c/wlr-layer-shell-unstable-v1.xml), [StatusPill.qml](file:///home/user/projects/Example%20App%20Linux/example-gui/lockscreen/StatusPill.qml), [chime-success.wav](file:///home/user/projects/Example%20App%20Linux/example-gui/sounds/chime-success.wav), [oled-fillet.html](file:///home/user/projects/Example%20App%20Linux/oled-fillet.html), and [.gitignore](file:///home/user/projects/Example%20App%20Linux/.gitignore)).',
    '- **Left untouched:** `release-v4.2`, `dual-reader/`, `README.md`, `docs/`, and `report.pdf` (plus `console.log` stays code).',
  ].join('\n');

  await page.evaluate((text) => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'chatLoaded', chat: { id: 'rich-files', messages: [{ role: 'user', text: 'commit and ship' }, { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text }] } },
    }));
  }, reply);

  const visibleText = await page.locator('.msg-assistant .msg-body').innerText();
  assert.equal(visibleText.includes(']('), false, 'no raw markdown file links remain unrendered');
  assert.equal(visibleText.includes('file:///'), false, 'no raw file:/// URLs leak into visible text');

  // Verify every file & folder became a clickable badge, while origin/main, release-v4.2, and console.log stayed inline code.
  const badges = await page.locator('.msg-assistant .file-badge').evaluateAll((els) => els.map((el) => ({ text: el.innerText.trim(), path: el.dataset.path, ext: el.dataset.ext, dir: el.dataset.dir || '' })));
  const names = badges.map((b) => b.text);
  for (const expected of ['hud-c/', 'hud_main.c', 'Makefile', 'wlr-layer-shell-unstable-v1.xml', 'StatusPill.qml', 'chime-success.wav', 'oled-fillet.html', '.gitignore', 'dual-reader/', 'README.md', 'docs/', 'report.pdf']) {
    assert.ok(names.includes(expected), `expected clickable badge for ${expected}; got ${names.join(', ')}`);
  }
  const codes = await page.locator('.msg-assistant code').evaluateAll((els) => els.map((el) => el.textContent.trim()));
  assert.deepEqual(codes, ['origin/main', 'bfb7e7d', 'release-v4.2', 'console.log'], 'non-file tokens stay inline code');

  // Right-click the PDF badge -> "Reveal in Dolphin" shows and posts revealFile!
  const pdfBadge = page.locator('.msg-assistant .file-badge', { hasText: 'report.pdf' });
  await pdfBadge.click({ button: 'right' });
  const menu = page.locator('.image-context-menu');
  await menu.waitFor({ state: 'visible' });
  const revealBtn = menu.locator('button[data-action="reveal"]');
  assert.equal(await revealBtn.innerText(), 'Reveal in Dolphin');

  await page.screenshot({ path: path.join(outDir, 'file-links-reveal-menu.png') });

  await revealBtn.click();
  // Folder-scoped links: report.pdf listed next to dual-reader/ resolves there first, with the bare name as fallback.
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'revealFile')), {
    type: 'revealFile',
    path: 'dual-reader/report.pdf',
    fallbackPaths: ['report.pdf'],
  });
  // Right-click a source file badge -> "Answer" comes first and quotes the file into the reply bud.
  const sourceBadge = page.locator('.msg-assistant .file-badge', { hasText: 'hud_main.c' });
  await sourceBadge.click({ button: 'right' });
  await menu.waitFor({ state: 'visible' });
  const actions = await menu.locator('button').evaluateAll((els) => els.map((el) => el.dataset.action));
  assert.equal(actions[0], 'answer', `Answer leads the file menu; got ${actions.join(', ')}`);
  const box = await menu.boundingBox();
  const badgeBox = await sourceBadge.boundingBox();
  const left = Math.max(0, Math.min(box.x, badgeBox.x) - 12), top = Math.max(0, Math.min(box.y, badgeBox.y) - 12);
  await page.screenshot({ path: path.join(outDir, 'file-links-answer-menu.png'), clip: { x: left, y: top, width: Math.max(box.x + box.width, badgeBox.x + badgeBox.width) + 12 - left, height: Math.max(box.y + box.height, badgeBox.y + badgeBox.height) + 12 - top } });
  await menu.locator('button[data-action="answer"]').click();
  const chip = page.locator('.reply-quote-chip').first();
  await chip.waitFor({ state: 'visible' });
  assert.match(await chip.innerText(), /hud_main\.c/);

  assert.deepEqual(errors, []);
  console.log('file-links-rich browser test: ok');
} finally {
  await browser.close();
}
