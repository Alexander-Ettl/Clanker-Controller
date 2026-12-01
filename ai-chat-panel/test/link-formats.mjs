// Every way an assistant writes a link, address, file or e-mail must come out clickable in a reply (and keep its punctuation).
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
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

// [markdown, expected link target (data-external-url) or null when it is a file badge, label of what must be clickable]
const CASES = [
  ['The Atlas is running at **http://127.0.0.1:4173**.', 'http://127.0.0.1:4173'],
  ['Open *http://localhost:3000/app* now', 'http://localhost:3000/app'],
  ['Open __https://example.com/a_b__ now', 'https://example.com/a_b'],
  ['Open ~~https://example.com/old~~ now', 'https://example.com/old'],
  ['Open ***https://example.com/x***', 'https://example.com/x'],
  ['See <https://example.com/docs>.', 'https://example.com/docs'],
  ['See [the docs](https://example.com/docs "Docs title").', 'https://example.com/docs'],
  ['See [the docs](<https://example.com/a b>).', null],
  ['See **[the docs](https://example.com/docs)** first', 'https://example.com/docs'],
  ['See [**docs**](https://example.com/docs) first', 'https://example.com/docs'],
  ['Wiki: https://en.wikipedia.org/wiki/Rust_(programming_language) is long', 'https://en.wikipedia.org/wiki/Rust_(programming_language)'],
  ['(see https://example.com/x)', 'https://example.com/x'],
  ['Link: https://example.com/x, then more', 'https://example.com/x'],
  ['Link: https://example.com/x?a=1&b=2.', 'https://example.com/x?a=1&b=2'],
  ['"https://example.com/quoted"', 'https://example.com/quoted'],
  ['- **URL:** https://example.com/list', 'https://example.com/list'],
  ['Visit www.example.com/page today', 'https://www.example.com/page'],
  ['Open **localhost:5173** in the browser', 'http://localhost:5173'],
  ['Open `localhost:5173` in the browser', 'http://localhost:5173'],
  ['Open 127.0.0.1:4173 in the browser', 'http://127.0.0.1:4173'],
  ['Mail **Alice.Smith@example.org** please', 'mailto:Alice.Smith@example.org'],
  ['Mail Alice.Smith@example.org, please', 'mailto:Alice.Smith@example.org'],
  ['Mail <alex@example.com>', 'mailto:alex@example.com'],
  ['Use [Alice.Smith@example.org](Alice.Smith@example.org).', 'mailto:Alice.Smith@example.org'],
  ['Ask [**Support**](<team+feedback@example.org>).', 'mailto:team+feedback@example.org'],
  ['Mail `mailto:team@example.org` when ready', 'mailto:team@example.org'],
  ['Mail **mailto:team@example.org?subject=Review%20notes&body=Hello**.', 'mailto:team@example.org?subject=Review%20notes&body=Hello'],
  ['[Compose](mailto:team@example.org?subject=Review%20notes&body=Hello)', 'mailto:team@example.org?subject=Review%20notes&body=Hello'],
  ['See [the docs][1] now.\n\n[1]: https://example.com/ref', 'https://example.com/ref'],
  ['Done: https://example.com/a\nand\nhttps://example.com/b', 'https://example.com/a'],
];

// [markdown, file path the badge must carry]
const FILE_CASES = [
  ['Edited **ai-chat-panel/media/main.js** today', 'ai-chat-panel/media/main.js'],
  ['Edited *ai-chat-panel/media/main.js* today', 'ai-chat-panel/media/main.js'],
  ['Edited `ai-chat-panel/media/main.js` today', 'ai-chat-panel/media/main.js'],
  ['Edited **`ai-chat-panel/media/main.js`** today', 'ai-chat-panel/media/main.js'],
  ['See ai-chat-panel/extension.js:1549 for it', 'ai-chat-panel/extension.js'],
  ['See **ai-chat-panel/extension.js:1549**.', 'ai-chat-panel/extension.js'],
  ['See `ai-chat-panel/extension.js:1549-1568`', 'ai-chat-panel/extension.js'],
  ['See `extension.js` line 12', 'extension.js'],
  ['See [extension.js](ai-chat-panel/extension.js#L12) now', 'ai-chat-panel/extension.js'],
  ['See [extension.js:12](ai-chat-panel/extension.js:12) now', 'ai-chat-panel/extension.js'],
  ['See **[extension.js](ai-chat-panel/extension.js)** now', 'ai-chat-panel/extension.js'],
  ['Wrote /home/user/projects/example-app/TODO.md.', '/home/user/projects/example-app/TODO.md'],
  ['Wrote **/home/user/projects/example-app/TODO.md**.', '/home/user/projects/example-app/TODO.md'],
  ['Wrote ~/projects/example-app/TODO.md,', '~/projects/example-app/TODO.md'],
  ['Wrote "docs/README.md" and more', 'docs/README.md'],
  ['- **File:** docs/README.md', 'docs/README.md'],
  ['Wrote <docs/README.md>', 'docs/README.md'],
  ['Wrote (docs/README.md)', 'docs/README.md'],
  ['Open file:///home/user/projects/example-app/TODO.md', '/home/user/projects/example-app/TODO.md'],
  ['Open team-review.ics.', 'team-review.ics'],
  ['Open [Team review](<out/team review.ics>)', 'out/team review.ics'],
];

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => { window.sent = []; window.acquireVsCodeApi = () => ({ postMessage(m) { window.sent.push(m); }, getState: () => ({}), setState() {} }); });
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);
  await send({ type: 'chatLoaded', chat: { id: 'links', modelId: 'auto', messages: [...CASES, ...FILE_CASES].map(([text]) => ({ role: 'assistant', agent: 'claude', text })) } });
  await page.waitForTimeout(400);
  const rows = await page.locator('.msg-assistant, .assistant, [data-role="assistant"]').evaluateAll((nodes) => nodes.map((n) => ({ html: n.innerHTML, text: n.textContent, links: [...n.querySelectorAll('a[data-external-url]')].map((a) => a.dataset.externalUrl), files: [...n.querySelectorAll('.file-badge')].map((b) => b.dataset.path) })));
  const failures = [];
  CASES.forEach(([text, expected], i) => {
    const row = rows[i];
    if (!row) { failures.push(`${JSON.stringify(text)}: not rendered`); return; }
    if (expected && !row.links.includes(expected)) failures.push(`${JSON.stringify(text)}\n    expected link ${expected}, got ${JSON.stringify(row.links)}`);
    if (expected?.startsWith('mailto:') && row.files.length) failures.push(`${JSON.stringify(text)}: email rendered as a file`);
    if (expected && /[*_~]{2}/.test(row.links.join(''))) failures.push(`${JSON.stringify(text)}: markup leaked into the link`);
  });
  FILE_CASES.forEach(([text, expected], i) => {
    const row = rows[CASES.length + i];
    if (!row) { failures.push(`${JSON.stringify(text)}: not rendered`); return; }
    if (!row.files.some((f) => f === expected || f.endsWith(expected.replace(/^~/, '')))) failures.push(`${JSON.stringify(text)}\n    expected a file badge for ${expected}, got ${JSON.stringify(row.files)}`);
  });
  await page.evaluate(() => { const t = document.querySelector('#transcript, .transcript'); if (t) t.scrollTop = 0; });
  await page.waitForTimeout(200);
  fs.mkdirSync(path.resolve(fileURLToPath(new URL('../../out/ui-review/', import.meta.url))), { recursive: true });
  await page.screenshot({ path: path.resolve(fileURLToPath(new URL('../../out/ui-review/link-formats.png', import.meta.url))) });
  assert.equal(failures.length, 0, `${failures.length} of ${CASES.length + FILE_CASES.length} formats are not clickable:\n  ${failures.join('\n  ')}`);
  assert.deepEqual(errors, [], 'zero page errors');
  console.log('link-formats ok');
} finally { await browser.close(); }
