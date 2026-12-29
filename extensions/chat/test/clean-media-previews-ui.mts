import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { unwatchFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { PDFDocument, StandardFonts, rgb } = require('../lib/vendor/pdf-lib/pdf-lib.min.js');
const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/clean-media-previews', import.meta.url)));
await fs.mkdir(outDir, { recursive: true });

function makeMp4(outPath: string) {
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    outPath,
  ]);
}

async function makeA4Pdf(outPath: string) {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [
    { title: 'Architecture Spec', sub: 'Page 1 — Structural Overview', accent: rgb(0.11, 0.36, 0.62), bullets: ['A4 portrait sheet rendered at retina resolution', 'Swipe left or right inline to browse pages', 'Click to open full viewer on current page'] },
    { title: 'Thermal Budget', sub: 'Page 2 — Heat Sink & Airflow', accent: rgb(0.10, 0.48, 0.38), bullets: ['Passive aluminum fin stack: 24 W continuous', 'Intake duct velocity: 1.8 m/s at 28 dBA', 'Peak die junction margin: +19 C headroom'] },
    { title: 'BOM & Tolerances', sub: 'Page 3 — Manufacturing Notes', accent: rgb(0.62, 0.28, 0.12), bullets: ['6061-T6 CNC milled housing (+/- 0.05 mm)', 'M3 stainless captive inserts on base plate', 'Bead-blast + Type II matte clear anodize'] },
  ];
  for (let i = 0; i < pages.length; i++) {
    const p = doc.addPage([595.28, 841.89]); // ISO A4 portrait
    const spec = pages[i];
    p.drawRectangle({ x: 0, y: 745, width: 595.28, height: 96.89, color: spec.accent });
    p.drawText(spec.title, { x: 48, y: 792, size: 26, font: bold, color: rgb(1, 1, 1) });
    p.drawText(spec.sub, { x: 48, y: 766, size: 13, font: body, color: rgb(0.88, 0.93, 0.98) });
    let y = 685;
    for (const line of spec.bullets) {
      p.drawCircle({ x: 56, y: y + 4, size: 3.5, color: spec.accent });
      p.drawText(line, { x: 70, y, size: 14, font: body, color: rgb(0.14, 0.16, 0.2) });
      y -= 36;
    }
    p.drawRectangle({ x: 48, y: 240, width: 499, height: 280, color: rgb(0.95, 0.96, 0.98), borderColor: rgb(0.82, 0.85, 0.9), borderWidth: 1 });
    p.drawText(`Diagram Figure ${i + 1}.1`, { x: 72, y: 486, size: 14, font: bold, color: spec.accent });
    p.drawRectangle({ x: 96, y: 300, width: 160, height: 140, color: spec.accent, opacity: 0.18, borderColor: spec.accent, borderWidth: 2 });
    p.drawRectangle({ x: 296, y: 330, width: 210, height: 95, color: spec.accent, opacity: 0.12, borderColor: spec.accent, borderWidth: 1.5 });
    p.drawText(`Page ${i + 1} of ${pages.length}`, { x: 265, y: 42, size: 11, font: body, color: rgb(0.45, 0.48, 0.54) });
  }
  await fs.writeFile(outPath, await doc.save());
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-clean-media-'));
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 640, height: 1120, scale: 2, realTime: true, hasTouch: true });
  const { ChatWindowHost } = require('../extension.ts');
  const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const sessionDir = path.join(root, 'session');
  await fs.mkdir(sessionDir);

  const servedFiles = new Map<string, string>();
  await page.route('http://127.0.0.1/preview-clean/**', (route) => {
    const cleanUrl = route.request().url().split('?')[0];
    const filePath = servedFiles.get(route.request().url()) || servedFiles.get(cleanUrl);
    if (!filePath) return route.fulfill({ status: 404 });
    const ext = path.extname(filePath).toLowerCase();
    const contentType = ext === '.mp4' ? 'video/mp4' : ext === '.pdf' ? 'application/pdf' : 'image/png';
    return route.fulfill({ contentType, path: filePath });
  });

  const host = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root, sessionDir },
    panel: {
      webview: {
        postMessage: emit,
        asWebviewUri(uri) {
          const q = uri.query ? `?${uri.query}` : '';
          const url = `http://127.0.0.1/preview-clean/${path.basename(uri.fsPath)}${q}`;
          servedFiles.set(url, uri.fsPath);
          return url;
        },
      },
    },
  });

  const pngPath = path.join(root, 'studio-shot.png');
  const mp4Path = path.join(root, 'turntable.mp4');
  const pdfPath = path.join(root, 'spec-sheet.pdf');

  const pngData = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 360;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 640, 360);
    g.addColorStop(0, '#1e293b');
    g.addColorStop(1, '#0f766e');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 32px sans-serif';
    ctx.fillText('Clean Photo Preview', 44, 190);
    return c.toDataURL('image/png');
  });
  await fs.writeFile(pngPath, Buffer.from(pngData.split(',')[1], 'base64'));
  makeMp4(mp4Path);
  await makeA4Pdf(pdfPath);

  await page.exposeFunction('serveCleanPreview', (message) =>
    host.previewFile(message.path, message.requestId, false, false, message.fallbackPaths, message.imageSize === true, message.bare === true, typeof message.knownRevision === 'string' ? message.knownRevision : ''));
  await page.evaluate(() => {
    const push = (window as any).sent.push.bind((window as any).sent);
    (window as any).sent.push = (...messages) => {
      for (const msg of messages) if (msg.type === 'previewFile') void (window as any).serveCleanPreview(msg);
      return push(...messages);
    };
  });

  try {
    await emit({
      type: 'chatLoaded',
      chat: {
        id: 'clean-media',
        modelId: 'auto',
        messages: [
          { role: 'user', text: 'Show the photo, video, and PDF spec.' },
          { role: 'assistant', text: 'Here are all three outputs:\n- [studio-shot.png](./studio-shot.png)\n- [turntable.mp4](./turntable.mp4)\n- [spec-sheet.pdf](./spec-sheet.pdf)' },
        ],
      },
    });

    const photoCard = page.locator('.chat-image-card').first();
    const videoCard = page.locator('.chat-media-card.is-video').first();
    const pdfCard = page.locator('.chat-media-card.is-pdf').first();

    await photoCard.locator('img[src]').waitFor({ state: 'visible' });
    await videoCard.locator('video[src]').waitFor({ state: 'attached' });
    await page.waitForFunction(() => {
      const v = document.querySelector('.chat-media-card.is-video video') as HTMLVideoElement | null;
      return Boolean(v && v.readyState >= 1);
    });
    await pdfCard.locator('.chat-pdf-sheet.has-page img[src]').waitFor({ state: 'visible' });
    await page.waitForTimeout(200);

    // 1. Photo card: ZERO overlay buttons!
    const photoBtns = await photoCard.locator('button:not(.chat-image-stage)').count();
    assert.equal(photoBtns, 0, 'photo preview must have zero overlay buttons');
    const photoBox = (await photoCard.boundingBox())!;
    await page.screenshot({
      path: path.join(outDir, 'photo-clean.png'),
      clip: { x: Math.max(0, Math.floor(photoBox.x - 10)), y: Math.max(0, Math.floor(photoBox.y - 10)), width: Math.ceil(photoBox.width + 20), height: Math.ceil(photoBox.height + 20) },
    });

    // Right-click on photo shows Download + Fullscreen + Mark up + Open in VS Code!
    await photoCard.click({ button: 'right' });
    const ctxMenu = page.locator('.image-context-menu');
    await ctxMenu.waitFor({ state: 'visible' });
    const menuText = await ctxMenu.textContent();
    assert.match(menuText || '', /Download/);
    assert.match(menuText || '', /Fullscreen/);
    assert.match(menuText || '', /Mark up/);
    await page.keyboard.press('Escape');
    await ctxMenu.waitFor({ state: 'detached' });

    // 2. Video card at rest: ONLY play button visible, ZERO top-right buttons, bottom timeline hidden!
    assert.equal(await videoCard.locator('.chat-media-head').count(), 0, 'video preview has no top-right action bar');
    const restVideoState = await videoCard.evaluate((el) => {
      const play = el.querySelector('.chat-video-overlay') as HTMLElement;
      const controls = el.querySelector('.media-controls') as HTMLElement;
      return {
        playOpacity: parseFloat(getComputedStyle(play).opacity),
        controlsOpacity: parseFloat(getComputedStyle(controls).opacity),
        controlsPE: getComputedStyle(controls).pointerEvents,
      };
    });
    assert.equal(restVideoState.playOpacity, 1, 'center play button visible at rest');
    assert.equal(restVideoState.controlsOpacity, 0, 'timeline bar hidden at rest');
    assert.equal(restVideoState.controlsPE, 'none', 'timeline bar non-interactive at rest');
    const vidBox = (await videoCard.boundingBox())!;
    await page.screenshot({
      path: path.join(outDir, 'video-rest.png'),
      clip: { x: Math.max(0, Math.floor(vidBox.x - 10)), y: Math.max(0, Math.floor(vidBox.y - 10)), width: Math.ceil(vidBox.width + 20), height: Math.ceil(vidBox.height + 20) },
    });

    // Click Play -> timeline pops in!
    await videoCard.locator('.chat-video-overlay').click();
    await page.waitForTimeout(300);
    const playingState = await videoCard.evaluate((el) => ({
      hasStarted: el.classList.contains('has-started'),
      controlsOpacity: parseFloat(getComputedStyle(el.querySelector('.media-controls')).opacity),
    }));
    assert.equal(playingState.hasStarted, true, 'video enters has-started on play');
    assert.ok(playingState.controlsOpacity > 0.9, 'timeline bar pops in when playing');
    await page.screenshot({
      path: path.join(outDir, 'video-playing.png'),
      clip: { x: Math.max(0, Math.floor(vidBox.x - 10)), y: Math.max(0, Math.floor(vidBox.y - 10)), width: Math.ceil(vidBox.width + 20), height: Math.ceil(vidBox.height + 20) },
    });
    await videoCard.locator('.media-play-sm').click(); // pause cleanly

    // 3. PDF A4 sheet: crisp standalone sheet, ONLY enlarge button visible at rest, swipe left -> Page 2, click -> lightbox opens on Page 2!
    const pdfState1 = await pdfCard.evaluate((el) => {
      const sheet = el.querySelector('.chat-pdf-sheet') as HTMLElement;
      const expand = el.querySelector('.chat-pdf-expand') as HTMLElement;
      const navs = [...el.querySelectorAll('.chat-pdf-nav')] as HTMLElement[];
      const pill = el.querySelector('.chat-pdf-page-pill') as HTMLElement;
      const r = sheet.getBoundingClientRect();
      return {
        ratio: +(r.width / r.height).toFixed(3),
        pages: el.getAttribute('data-pages'),
        page: el.getAttribute('data-page'),
        pillText: pill?.textContent?.trim(),
        expandVisible: expand && parseFloat(getComputedStyle(expand).opacity) > 0.9,
        navsHiddenAtRest: navs.every((n) => parseFloat(getComputedStyle(n).opacity) === 0),
        paddingLeft: getComputedStyle(el).paddingLeft,
      };
    });
    assert.equal(pdfState1.pages, '3');
    assert.equal(pdfState1.page, '1');
    assert.equal(pdfState1.pillText, '1 / 3');
    assert.equal(pdfState1.expandVisible, true, 'PDF enlarge button visible');
    assert.equal(pdfState1.navsHiddenAtRest, true, 'PDF prev/next chevrons hidden at rest');
    assert.equal(pdfState1.paddingLeft, '0px', 'PDF sheet has no outer container padding');
    assert.ok(Math.abs(pdfState1.ratio - 210 / 297) < 0.04, `PDF sheet matches A4 ratio (~0.707), got ${pdfState1.ratio}`);

    const pdfBox = (await pdfCard.boundingBox())!;
    await page.screenshot({
      path: path.join(outDir, 'pdf-sheet-page1.png'),
      clip: { x: Math.max(0, Math.floor(pdfBox.x - 12)), y: Math.max(0, Math.floor(pdfBox.y - 12)), width: Math.ceil(pdfBox.width + 24), height: Math.ceil(pdfBox.height + 24) },
    });

    // Swipe left across the PDF sheet to flip inline to Page 2!
    const sheetBox = (await pdfCard.locator('.chat-pdf-sheet').boundingBox())!;
    const cx = sheetBox.x + sheetBox.width * 0.72;
    const cy = sheetBox.y + sheetBox.height * 0.5;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 80, cy, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('.chat-media-card.is-pdf')?.getAttribute('data-page') === '2');
    await page.waitForTimeout(260);
    await page.mouse.move(4, 4); // unhover so screenshot shows calm rest state on Page 2
    await page.waitForTimeout(180);
    await page.screenshot({
      path: path.join(outDir, 'pdf-sheet-page2.png'),
      clip: { x: Math.max(0, Math.floor(pdfBox.x - 12)), y: Math.max(0, Math.floor(pdfBox.y - 12)), width: Math.ceil(pdfBox.width + 24), height: Math.ceil(pdfBox.height + 24) },
    });

    // Click the PDF sheet on Page 2 -> lightbox must open directly on Page 2 of 3!
    await pdfCard.locator('.chat-pdf-sheet').click({ position: { x: 40, y: 120 } });
    const preview = page.locator('.image-lightbox.is-open .pdf-preview');
    await preview.locator('.pdf-page-status', { hasText: 'Page 2 of 3' }).waitFor({ timeout: 5000 });
    await page.locator('.image-lightbox.is-open .image-lightbox-download').waitFor({ state: 'visible' });
    await page.locator('.image-lightbox.is-open .image-lightbox-open').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');

    assert.deepEqual(problems, [], 'no console/page errors');
    console.log('clean-media-previews-ui: PASS', pdfState1);
  } finally {
    host.panelDisposed = true;
    for (const [file, onChange] of host.documentPreviewWatches || []) unwatchFile(file, onChange);
  }
} finally {
  await browser.close();
  await fs.rm(root, { recursive: true, force: true });
}
