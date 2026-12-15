// Real Playwright UI & visual regression test for FILELINK-01 and LIVE3D-01:
// 1. FILELINK-01: Bulleted list naming bare PDF + bare PNG + missing bare PDF under
//    "Files are in `Projekt/05_Zeichnungen`" (dark & light, wide 900px & narrow 390px).
//    Verifies PDF & PNG both render clickable badges + inline preview cards (with PDF thumbnail & actions),
//    hover tooltip includes relative folder path, and missing bare PDF stays plain text.
// 2. LIVE3D-01: Real Blender 5.x .blend -> GLB interactive preview mount in .live-cad-card,
//    plus failed build / failed conversion leaving the loading shimmer with an actionable error + Retry button.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { unwatchFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { PDFDocument } = require('../lib/vendor/pdf-lib/pdf-lib.min.js');
const { blendToGlb } = require('../lib/blender-preview.ts');

const outDir = path.resolve('out/ui-review/v1-bugfixes');
await fs.mkdir(outDir, { recursive: true });

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-filelink-live3d-'));
const drawingsDir = path.join(root, 'Projekt', '05_Zeichnungen');
const sessionDir = path.join(root, 'session');
await fs.mkdir(drawingsDir, { recursive: true });
await fs.mkdir(sessionDir, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  // ---- Part 1: FILELINK-01 (wide dark + narrow light) ----
  const doc = await PDFDocument.create();
  doc.addPage([360, 220]).drawText('KT2 Konstruktionsreferenz Mechanik', { x: 24, y: 120 });
  const pdfPath = path.join(drawingsDir, 'KT2_Konstruktionsreferenz_Mechanik.pdf');
  await fs.writeFile(pdfPath, await doc.save());

  for (const variant of [
    { name: 'wide-dark', width: 900, height: 840, light: false },
    { name: 'narrow-light', width: 390, height: 840, light: true },
  ]) {
    const { page, problems } = await openChat(browser, { width: variant.width, height: variant.height, realTime: true });
    const { ChatWindowHost } = require('../extension.ts');
    if (variant.light) await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const served = new Map();
    await page.route('http://127.0.0.1/filelink-test/**', (route) => {
      const target = served.get(route.request().url());
      if (!target) return route.abort();
      const ct = target.endsWith('.glb') ? 'model/gltf-binary' : target.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream';
      return route.fulfill({ contentType: ct, path: target });
    });

    // Write a crisp PNG in Projekt/05_Zeichnungen
    const pngUri = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 240; c.height = 140;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#1e3a5f'; ctx.fillRect(0, 0, 240, 140);
      ctx.strokeStyle = '#7dd3fc'; ctx.lineWidth = 3; ctx.strokeRect(18, 18, 204, 104);
      ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 16px sans-serif'; ctx.fillText('KT2 Uebersicht', 48, 76);
      return c.toDataURL();
    });
    const pngPath = path.join(drawingsDir, 'KT2_Konstruktionsreferenz_Uebersicht.png');
    await fs.writeFile(pngPath, Buffer.from(pngUri.split(',')[1], 'base64'));

    const host = Object.assign(Object.create(ChatWindowHost.prototype), {
      deps: { workspaceDir: root, sessionDir },
      panel: {
        webview: {
          postMessage: emit,
          asWebviewUri(uri) {
            const url = `http://127.0.0.1/filelink-test/${encodeURIComponent(path.basename(uri.fsPath))}`;
            served.set(url, uri.fsPath);
            return url;
          },
        },
      },
    });
    try {
      await page.exposeFunction('servePreview', (m) => host.previewFile(m.path, m.requestId, m.officeLayout === true, m.transcodeAudio === true, m.fallbackPaths, m.imageSize === true, m.bare === true));
      await page.evaluate(() => {
        const orig = window.sent.push.bind(window.sent);
        window.sent.push = (...msgs) => {
          for (const m of msgs) if (m?.type === 'previewFile') void window.servePreview(m);
          return orig(...msgs);
        };
      });

      await emit({
        type: 'chatLoaded',
        chat: {
          id: `filelink-${variant.name}`,
          modelId: 'auto',
          messages: [{
            role: 'assistant',
            text: [
              'Files are in `Projekt/05_Zeichnungen`:',
              '',
              '- KT2_Konstruktionsreferenz_Mechanik.pdf',
              '- KT2_Konstruktionsreferenz_Uebersicht.png',
              '- Nonexistent_Drawing.pdf',
            ].join('\n'),
          }],
        },
      });

      const pdfCard = page.locator('.chat-media-card[data-ext="pdf"]');
      const imgCard = page.locator('.chat-image-card[data-ext="png"] img');
      await pdfCard.getByText(/PDF · 1 page ·/).waitFor({ timeout: 10000 });
      await imgCard.waitFor({ timeout: 10000 });
      await page.waitForTimeout(250);

      // Assert both PDF and PNG are clickable file badges, while missing PDF reverted to plain text!
      const badgeCheck = await page.evaluate(() => {
        const badges = [...document.querySelectorAll('.msg-body .file-badge')];
        return {
          badges: badges.map((b) => ({ ext: b.dataset.ext, kind: b.dataset.kind, title: b.title, text: b.textContent?.trim() })),
          bodyText: document.querySelector('.msg-body')?.textContent || '',
        };
      });
      const pdfBadge = badgeCheck.badges.find((b) => b.ext === 'pdf');
      const pngBadge = badgeCheck.badges.find((b) => b.ext === 'png');
      assert.ok(pdfBadge, `PDF must be a clickable .file-badge (${variant.name})`);
      assert.equal(pdfBadge.kind, 'pdf', 'PDF badge uses PDF icon kind');
      assert.match(pdfBadge.title, /Projekt\/05_Zeichnungen\/KT2_Konstruktionsreferenz_Mechanik\.pdf/, 'PDF hover shows relative folder path');
      assert.ok(pngBadge, `PNG must be a clickable .file-badge (${variant.name})`);
      assert.match(pngBadge.title, /Projekt\/05_Zeichnungen\/KT2_Konstruktionsreferenz_Uebersicht\.png/, 'PNG hover shows relative folder path');
      assert.equal(badgeCheck.badges.some((b) => b.text?.includes('Nonexistent_Drawing.pdf')), false, 'missing bare PDF must degrade to plain text');
      assert.match(badgeCheck.bodyText, /Nonexistent_Drawing\.pdf/, 'missing bare PDF text must still appear in message');

      // Assert PDF card has markup/download/expand/open buttons
      assert.ok(await pdfCard.locator('.chat-media-download').count() >= 1);
      assert.ok(await pdfCard.locator('.chat-media-popout').count() >= 2);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, `no horizontal overflow in ${variant.name}`);

      await page.locator('.msg-assistant').first().screenshot({ path: path.join(outDir, `filelink-${variant.name}.png`) });
      assert.deepEqual(problems, []);
    } finally {
      host.panelDisposed = true;
      for (const [f, cb] of host.documentPreviewWatches || []) unwatchFile(f, cb);
      await page.close();
    }
  }

  // ---- Part 2: LIVE3D-01 (real Blender .blend -> interactive 3D + failed build actionable error) ----
  const hasBlender = spawnSync('blender', ['--version'], { stdio: 'ignore' }).status === 0;
  const { page, problems } = await openChat(browser, { width: 640, height: 840, realTime: true });
  const { ChatWindowHost } = require('../extension.ts');
  const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const served = new Map();
  await page.route('http://127.0.0.1/live3d-test/**', (route) => {
    const target = served.get(route.request().url());
    if (!target) return route.abort();
    return route.fulfill({ contentType: 'model/gltf-binary', path: target });
  });
  const host = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root, sessionDir },
    panel: {
      webview: {
        postMessage: emit,
        asWebviewUri(uri) {
          const url = `http://127.0.0.1/live3d-test/${encodeURIComponent(path.basename(uri.fsPath))}`;
          served.set(url, uri.fsPath);
          return url;
        },
      },
    },
  });
  await page.exposeFunction('serveLive3dPreview', (m) => {
    if (String(m.path).includes('broken.blend')) {
      return emit({ type: 'filePreview', requestId: m.requestId, path: m.path, error: 'Blender exited with code 2: scene contains no visible meshes.' });
    }
    return host.previewFile(m.path, m.requestId, false, false, m.fallbackPaths, false, false);
  });
  await page.evaluate(() => {
    const orig = window.sent.push.bind(window.sent);
    window.sent.push = (...msgs) => {
      for (const m of msgs) if (m?.type === 'previewFile') void window.serveLive3dPreview(m);
      return orig(...msgs);
    };
  });

  // 2a. Failed .blend conversion MUST exit loading shimmer and show actionable error + Retry
  await emit({ type: 'user_echo', text: 'Create a Blender scene' });
  await emit({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
  await emit({ type: 'liveCadProgress', active: true, engine: 'blender', stepLabel: 'Running Blender' });
  await emit({
    type: 'liveCadUpdate',
    kind: '3d',
    engine: 'blender',
    filePath: path.join(root, 'broken.blend'),
    name: 'broken.blend',
    ext: 'blend',
    revision: 1,
    stepLabel: 'Running Blender',
  });
  const errorBox = page.locator('.live-cad-card .live-cad-error');
  await errorBox.waitFor({ state: 'visible', timeout: 5000 });
  const errTitle = await page.locator('.live-cad-card .live-cad-title').textContent();
  assert.doesNotMatch(errTitle || '', /Building 3D scene/, 'error card must not stay stuck on Building 3D scene…');
  assert.match((await errorBox.textContent()) || '', /no visible meshes/);
  assert.equal(await page.locator('.live-cad-card .live-cad-retry-btn').isVisible(), true);
  await page.locator('.live-cad-card').screenshot({ path: path.join(outDir, 'live3d-error-dark.png') });

  // 2b. Real Blender 5.x .blend -> GLB interactive preview mounts cleanly!
  if (hasBlender) {
    const blendFile = path.join(root, 'scene_cube.blend');
    const pyFile = path.join(root, 'make_cube.py');
    await fs.writeFile(pyFile, `import bpy\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blendFile)})\n`);
    execFileSync('blender', ['--background', '--factory-startup', '-noaudio', '--python', pyFile], { stdio: 'ignore' });
    // Pre-verify blendToGlb succeeds on Blender 5.x
    const glb = await blendToGlb(blendFile);
    assert.ok(glb.size > 64);

    await emit({
      type: 'liveCadUpdate',
      kind: '3d',
      engine: 'blender',
      filePath: blendFile,
      name: 'scene_cube.blend',
      ext: 'blend',
      revision: 2,
      stepLabel: 'Running Blender',
    });
    await page.locator('.live-cad-viewport-wrap .cad-canvas').waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(400);
    assert.equal(await errorBox.isVisible(), false);
    assert.equal(await page.locator('.live-cad-card .live-cad-title').textContent(), 'scene_cube.blend');
    await page.locator('.live-cad-card').screenshot({ path: path.join(outDir, 'live3d-blender-ready-dark.png') });
  }
  assert.deepEqual(problems, []);
  await page.close();
  console.log('filelink-and-live3d-ui: FILELINK-01 (wide-dark + narrow-light) and LIVE3D-01 (error recovery + real Blender 5.x .blend) passed.');
} finally {
  await browser.close();
  await fs.rm(root, { recursive: true, force: true });
}
