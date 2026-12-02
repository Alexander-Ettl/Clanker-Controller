// End-to-end verification: folder-introduced bullet lists ("Files are in Folder/:\n- file.pdf\n- img.png")
// scope relative file/folder badges to the enclosing folder so clicks open in VS Code and inline PDF/image previews load automatically.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { resolveFileRef, clearFileListCache } = require('../lib/file-links');
const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showErrorMessage() {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

// Create a realistic workspace matching the user's screenshot structure.
clearFileListCache();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-folder-scope-'));
const put = (rel, content = 'x') => {
  const full = path.join(tmpRoot, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
};
const pdfFile = put('OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf', '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const pngFile = put('OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Exploded.png', 'png');
put('OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/parts/lens.png', 'png');
put('OptiAim_B_Brille_V21_SolidCraft/src/build.py', '# build');

const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: uri('/panel'), panel: {}, deps: { getModels: () => ({}), workspaceDir: tmpRoot, sessionDir: tmpRoot }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 760, height: 820 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    document.addEventListener('DOMContentLoaded', () => document.body.classList.add('vscode-light'));
    const makePng = () => {
      const c = document.createElement('canvas'); c.width = 420; c.height = 240;
      const g = c.getContext('2d');
      g.fillStyle = '#f8fafc'; g.fillRect(0, 0, 420, 240);
      g.strokeStyle = '#cbd5e1'; g.lineWidth = 2; g.strokeRect(18, 18, 384, 204);
      g.fillStyle = '#0ea5e9'; g.fillRect(54, 62, 130, 88);
      g.fillStyle = '#334155'; g.fillRect(216, 78, 148, 56);
      g.fillStyle = '#0f172a'; g.font = '600 16px sans-serif'; g.fillText('OptiAim V21 Exploded View', 54, 186);
      return c.toDataURL('image/png');
    };
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.sent.push(message);
        if (message.type === 'previewFile') {
          const p = String(message.path || '');
          setTimeout(() => {
            if (p === 'OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Exploded.png') {
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'filePreview', requestId: message.requestId, path: p, uri: makePng(), mime: 'image/png', kind: 'image', name: 'OptiAim_V21_Exploded.png', size: 84200 },
              }));
            } else if (p === 'OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf') {
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'filePreview', requestId: message.requestId, path: p, uri: 'data:application/pdf;base64,JVBERi0xLjQK', mime: 'application/pdf', kind: 'pdf', name: 'OptiAim_V21_Assembly_Manual.pdf', size: 1240000 },
              }));
            } else {
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'filePreview', requestId: message.requestId, path: p, error: 'File not found' },
              }));
            }
          }, 15);
        }
      },
      getState: () => ({}),
      setState() {},
    });
  });

  await page.goto(origin);
  await page.locator('#promptInput').waitFor();
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);

  await send({
    type: 'chatLoaded',
    chat: {
      id: 'folder-scope-test',
      modelId: 'claude-sonnet-4-6',
      messages: [
        { role: 'user', text: 'Render the V21 manual and exploded view.' },
        {
          role: 'assistant',
          agent: 'claude',
          text: [
            'Files are in `OptiAim_B_Brille_V21_SolidCraft/`:',
            '- `OptiAim_V21_Assembly_Manual.pdf` (replaces the old one)',
            '- `OptiAim_V21_Exploded.png` (replaces the old one)',
            '- `Manual_Renders/` holds the individual hi-res images, the part thumbnails in `parts/`, and the build scripts in `src/`.',
          ].join('\n'),
        },
      ],
    },
  });

  await page.locator('.chat-image-card.is-ready').first().waitFor({ timeout: 5000 });
  await page.locator('.chat-media-card').first().waitFor({ timeout: 5000 });
  await page.waitForTimeout(150);

  // Verify every badge was scoped cleanly while keeping its concise display label.
  const badges = await page.locator('.msg-assistant .file-badge').evaluateAll((els) => els.map((b) => ({
    label: b.querySelector('span')?.textContent,
    path: b.dataset.path,
    fallbacks: b.dataset.fallbackPaths ? JSON.parse(b.dataset.fallbackPaths) : [],
    title: b.title,
  })));
  assert.deepEqual(badges.map((b) => [b.label, b.path]), [
    ['OptiAim_B_Brille_V21_SolidCraft/', 'OptiAim_B_Brille_V21_SolidCraft/'],
    ['OptiAim_V21_Assembly_Manual.pdf', 'OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf'],
    ['OptiAim_V21_Exploded.png', 'OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Exploded.png'],
    ['Manual_Renders/', 'OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/'],
    ['parts/', 'OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/parts/'],
    ['src/', 'OptiAim_B_Brille_V21_SolidCraft/Manual_Renders/src/'],
  ]);

  // Verify every single badge resolves on the real filesystem via resolveFileRef + fallbackRefs!
  const pdfResolved = await resolveFileRef(badges[1].path, tmpRoot, { fallbackRefs: badges[1].fallbacks });
  const pngResolved = await resolveFileRef(badges[2].path, tmpRoot, { fallbackRefs: badges[2].fallbacks });
  const partsResolved = await resolveFileRef(badges[4].path, tmpRoot, { fallbackRefs: badges[4].fallbacks });
  const srcResolved = await resolveFileRef(badges[5].path, tmpRoot, { fallbackRefs: badges[5].fallbacks });
  assert.equal(pdfResolved, pdfFile);
  assert.equal(pngResolved, pngFile);
  assert.equal(partsResolved, path.join(tmpRoot, 'OptiAim_B_Brille_V21_SolidCraft', 'Manual_Renders', 'parts'));
  assert.equal(srcResolved, path.join(tmpRoot, 'OptiAim_B_Brille_V21_SolidCraft', 'src'));

  // Clicking the PDF badge dispatches openFile with the scoped path + fallback!
  await page.locator('.msg-assistant .file-badge[data-ext="pdf"]').click();
  const openMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'openFile'));
  assert.equal(openMsg.path, 'OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf');
  assert.deepEqual(openMsg.fallbackPaths, ['OptiAim_V21_Assembly_Manual.pdf']);

  // Inline preview shelf automatically recognized BOTH the PNG image and the PDF document!
  assert.equal(await page.locator('.chat-image-card[data-path="OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Exploded.png"]').count(), 1);
  assert.equal(await page.locator('.chat-media-card[data-path="OptiAim_B_Brille_V21_SolidCraft/OptiAim_V21_Assembly_Manual.pdf"]').count(), 1);

  const clip = await page.evaluate(() => {
    const m = document.querySelector('.msg-assistant').getBoundingClientRect();
    return {
      x: Math.max(0, Math.floor(m.left - 8)),
      y: Math.max(0, Math.floor(m.top - 8)),
      width: Math.min(760, Math.ceil(m.width + 16)),
      height: Math.min(820, Math.ceil(m.height + 16)),
    };
  });
  await page.screenshot({ path: path.join(outDir, 'folder-scoped-links.png'), clip });

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('folder-scoped-links.mjs passed');
} finally {
  await browser.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
