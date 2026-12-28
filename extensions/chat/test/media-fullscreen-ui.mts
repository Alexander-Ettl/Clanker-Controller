import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { renderFullscreenHtml } = require('../lib/media-fullscreen.ts');

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-media-fs-ui-'));
const outDir = path.resolve('out/ui-review/media-fullscreen');
await fs.mkdir(outDir, { recursive: true });

// Generate a tiny real 2-second H.264 MP4 with colorful test pattern so Chromium renders real video frames.
const mp4Path = path.join(root, 'demo-reel.mp4');
execFileSync('ffmpeg', [
  '-y', '-v', 'error',
  '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2',
  '-pix_fmt', 'yuv420p',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart',
  mp4Path,
]);
const mp4Bytes = await fs.readFile(mp4Path);
const mp4DataUrl = `data:video/mp4;base64,${mp4Bytes.toString('base64')}`;

let viewerHtml = '';
// Serve the real MP4 and viewer HTML over loopback so <video> range requests and init scripts work cleanly in Playwright.
const server = http.createServer((req, res) => {
  if (req.url === '/viewer.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(viewerHtml);
    return;
  }
  if (req.url?.startsWith('/demo-reel.mp4')) {
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(mp4Bytes.length - 1, Number(m[2])) : mp4Bytes.length - 1;
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Range': `bytes ${start}-${end}/${mp4Bytes.length}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(mp4Bytes.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(mp4Bytes.length),
      'Access-Control-Allow-Origin': '*',
    });
    res.end(mp4Bytes);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address() as { port: number };
const videoUrl = `http://127.0.0.1:${port}/demo-reel.mp4`;

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  // 1. Test real chat webview: video card fullscreen button, photo card fullscreen button, lightbox fullscreen + F hotkey, playback sync.
  const { page, problems } = await openChat(browser, { width: 520, height: 820, scale: 2, realTime: true });
  const emit = (data: any) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);

  const pngDataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 640, 360);
    grad.addColorStop(0, '#102542');
    grad.addColorStop(0.5, '#2b5876');
    grad.addColorStop(1, '#4e4376');
    g.fillStyle = grad; g.fillRect(0, 0, 640, 360);
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.font = '600 28px system-ui, sans-serif';
    g.fillText('Studio Frame · 1920×1080', 44, 190);
    return c.toDataURL('image/png');
  });
  const pngPath = path.join(root, 'studio-frame.png');
  await fs.writeFile(pngPath, Buffer.from(pngDataUrl.split(',')[1], 'base64'));

  await page.exposeFunction('servePreview', (message: any) => {
    const isVideo = /\.mp4$/i.test(message.path);
    void emit({
      type: 'filePreview',
      requestId: message.requestId,
      path: isVideo ? mp4Path : pngPath,
      name: isVideo ? 'demo-reel.mp4' : 'studio-frame.png',
      kind: isVideo ? 'video' : 'image',
      mime: isVideo ? 'video/mp4' : 'image/png',
      uri: isVideo ? mp4DataUrl : pngDataUrl,
      size: isVideo ? mp4Bytes.length : 12345,
      ...(isVideo ? { fps: 30, probe: { fps: 30, duration: 2 } } : { width: 640, height: 360 }),
    });
  });
  await page.evaluate(() => {
    const push = (window as any).sent.push.bind((window as any).sent);
    (window as any).sent.push = (...messages: any[]) => {
      for (const message of messages) if (message.type === 'previewFile') void (window as any).servePreview(message);
      return push(...messages);
    };
  });

  await emit({
    type: 'chatLoaded',
    chat: {
      id: 'media-fs-test',
      modelId: 'auto',
      messages: [
        {
          role: 'assistant',
          text: `Rendered both the video clip and a reference still:\n\n![studio-frame.png](${pngPath})\n\n[${mp4Path}](${mp4Path})`,
        },
      ],
    },
  });

  const videoCard = page.locator('.chat-media-card[data-media-kind="video"]');
  const photoCard = page.locator('.chat-image-card[data-ext="png"]');
  await videoCard.locator('video').waitFor();
  await photoCard.locator('.chat-image-stage img').waitFor();
  await page.waitForTimeout(450);

  // Verify video fullscreen button is visible & non-overlapping in controls bar.
  const vidFsBtn = videoCard.locator('.media-fullscreen');
  await vidFsBtn.waitFor({ state: 'visible' });
  const vidFsBox = (await vidFsBtn.boundingBox())!;
  const controlsBox = (await videoCard.locator('.media-controls').boundingBox())!;
  assert.ok(vidFsBox.x + vidFsBox.width <= controlsBox.x + controlsBox.width + 2, 'video fullscreen button fits inside controls bar');

  // Verify photo fullscreen button is visible inside the folio pill.
  const photoFsBtn = photoCard.locator('.chat-image-folio-bar .chat-image-fullscreen');
  await photoFsBtn.waitFor({ state: 'visible' });

  await videoCard.screenshot({ path: path.join(outDir, 'chat-video-card-dark.png') });
  await photoCard.screenshot({ path: path.join(outDir, 'chat-photo-card-dark.png') });

  // Click video fullscreen button and verify message + playback handoff.
  await videoCard.locator('video').evaluate((v: HTMLVideoElement) => { v.currentTime = 0.75; });
  await vidFsBtn.click();
  const fsMessages1 = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'openMediaFullscreen'));
  assert.equal(fsMessages1.length, 1, 'video fullscreen button emits openMediaFullscreen');
  assert.equal(fsMessages1[0].items.length, 2, 'gallery includes both photo and video');
  assert.equal(fsMessages1[0].items[fsMessages1[0].index].kind, 'video');
  assert.ok(Math.abs((fsMessages1[0].playback?.currentTime || 0) - 0.75) < 0.25, 'handoff includes currentTime');

  // Simulate closing fullscreen at t=1.2s and verify inline video syncs its timestamp back.
  await emit({ type: 'mediaFullscreenClosed', playback: { path: mp4Path, currentTime: 1.2 } });
  const syncedTime = await videoCard.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);
  assert.ok(Math.abs(syncedTime - 1.2) < 0.2, `inline video synced back to 1.2s (got ${syncedTime})`);

  // Click photo fullscreen button directly.
  await photoFsBtn.click();
  const fsMessages2 = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'openMediaFullscreen'));
  assert.equal(fsMessages2.length, 2, 'photo fullscreen button emits openMediaFullscreen');
  assert.equal(fsMessages2[1].items[fsMessages2[1].index].kind, 'image');

  // Open photo lightbox, verify Fullscreen button, press F hotkey -> closes lightbox and launches fullscreen.
  await photoCard.locator('.chat-image-stage').click();
  const lightbox = page.locator('.image-lightbox.is-open');
  await lightbox.waitFor();
  await lightbox.locator('.image-lightbox-fullscreen').waitFor({ state: 'visible' });
  await page.keyboard.press('f');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.image-lightbox.is-open').count(), 0, 'pressing F closes sidebar lightbox');
  const fsMessages3 = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'openMediaFullscreen'));
  assert.equal(fsMessages3.length, 3, 'pressing F in lightbox emits openMediaFullscreen');

  assert.deepEqual(problems, []);
  await page.close();

  // 2. Test the actual Fullscreen Media Viewer HTML in a 1280x720 viewport.
  const fsPage = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
  const posted: any[] = [];
  await fsPage.addInitScript(() => {
    (window as any).__fsSent = [];
    (window as any).acquireVsCodeApi = () => ({
      postMessage: (msg: any) => (window as any).__fsSent.push(msg),
    });
  });
  viewerHtml = renderFullscreenHtml(`http://127.0.0.1:${port}`, {
    items: [
      { kind: 'video', uri: videoUrl, path: mp4Path, name: 'demo-reel.mp4', ext: 'mp4', fps: 30, size: mp4Bytes.length },
      { kind: 'image', uri: pngDataUrl, path: pngPath, name: 'studio-frame.png', ext: 'png', width: 640, height: 360, size: 12345 },
    ],
    index: 0,
    playback: { path: mp4Path, currentTime: 0.5, playing: false },
  });
  await fsPage.goto(`http://127.0.0.1:${port}/viewer.html`, { waitUntil: 'load' });
  await fsPage.locator('video.fs-video').waitFor();
  await fsPage.waitForTimeout(400);
  await fsPage.screenshot({ path: path.join(outDir, 'fullscreen-video-viewer.png') });

  // Switch to photo via Next button, zoom in, capture screenshot, then Escape to close.
  await fsPage.locator('#btnNext').click();
  await fsPage.locator('img.fs-image').waitFor();
  await fsPage.waitForTimeout(250);
  assert.equal((await fsPage.locator('#titleCounter').textContent())?.trim(), '2 / 2');
  await fsPage.screenshot({ path: path.join(outDir, 'fullscreen-photo-viewer.png') });

  await fsPage.keyboard.press('+');
  const zoomText = (await fsPage.locator('#controls button', { hasText: '%' }).textContent())?.trim();
  assert.equal(zoomText, '135%');

  await fsPage.keyboard.press('Escape');
  const sentFromFs = await fsPage.evaluate(() => (window as any).__fsSent);
  assert.ok(sentFromFs.some((m: any) => m.type === 'mounted'), 'viewer emits mounted handshake');
  assert.ok(sentFromFs.some((m: any) => m.type === 'close'), 'Escape emits close');
  await fsPage.close();

  console.log('media-fullscreen-ui: chat cards, lightbox F hotkey, playback sync, and fullscreen video/photo viewer passed.');
} finally {
  await browser.close();
  server.close();
  await fs.rm(root, { recursive: true, force: true });
}
