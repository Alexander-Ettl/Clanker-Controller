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
const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/media-overwrite-cache', import.meta.url)));
await fs.mkdir(outDir, { recursive: true });

function makeMp4(outPath: string, color: string, seconds: number) {
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:d=${seconds}:r=24`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    outPath,
  ]);
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-media-cache-'));
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 640, height: 860, scale: 2, realTime: true });
  const { ChatWindowHost } = require('../extension.ts');
  const emit = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const sessionDir = path.join(root, 'session');
  await fs.mkdir(sessionDir);

  const servedFiles = new Map<string, string>();
  const previewCalls: Array<{ path: string; knownRevision: string }> = [];
  await page.route('http://127.0.0.1/preview-media/**', (route) => {
    const rawUrl = route.request().url();
    const cleanUrl = rawUrl.split('?')[0];
    const filePath = servedFiles.get(rawUrl) || servedFiles.get(cleanUrl);
    if (!filePath) return route.fulfill({ status: 404 });
    const ext = path.extname(filePath).toLowerCase();
    const contentType = ext === '.mp4' ? 'video/mp4' : ext === '.png' ? 'image/png' : 'application/octet-stream';
    return route.fulfill({ contentType, path: filePath });
  });

  const host = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root, sessionDir },
    panel: {
      webview: {
        postMessage: emit,
        asWebviewUri(uri) {
          const query = uri.query ? `?${uri.query}` : '';
          const url = `http://127.0.0.1/preview-media/${path.basename(uri.fsPath)}${query}`;
          servedFiles.set(url, uri.fsPath);
          return url;
        },
      },
    },
  });

  const mp4Path = path.join(root, 'table-museum.mp4');
  const pngPath = path.join(root, 'frame.png');
  const csvPath = path.join(root, 'metrics.csv');

  async function pngBytes(color: string) {
    const uri = await page.evaluate((c) => {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png');
    }, color);
    return Buffer.from(uri.split(',')[1], 'base64');
  }

  try {
    makeMp4(mp4Path, '#c0392b', 1);
    await fs.writeFile(pngPath, await pngBytes('#c0392b'));
    await fs.writeFile(csvPath, 'version,status\nv1,old\n');

    await page.exposeFunction('serveMediaPreview', (message) => {
      previewCalls.push({ path: String(message.path || ''), knownRevision: String(message.knownRevision || '') });
      return host.previewFile(
        message.path,
        message.requestId,
        message.officeLayout === true,
        message.transcodeAudio === true,
        message.fallbackPaths,
        message.imageSize === true,
        message.bare === true,
        typeof message.knownRevision === 'string' ? message.knownRevision : '',
      );
    });
    await page.evaluate(() => {
      const push = (window as any).sent.push.bind((window as any).sent);
      (window as any).sent.push = (...messages) => {
        for (const msg of messages) if (msg.type === 'previewFile') void (window as any).serveMediaPreview(msg);
        return push(...messages);
      };
    });

    // Turn 1: mention v1 video, image, and CSV table.
    await emit({
      type: 'chatLoaded',
      chat: {
        id: 'media-overwrite-cache',
        modelId: 'auto',
        messages: [
          { role: 'assistant', text: 'First pass:\n- Final output: [table-museum.mp4](./table-museum.mp4)\n- Still: [frame.png](./frame.png)\n- Table: [metrics.csv](./metrics.csv)' },
        ],
      },
    });

    const firstVideo = page.locator('.chat-media-card[data-media-kind="video"]').first();
    await firstVideo.locator('video[src]').waitFor({ state: 'attached' });
    await page.waitForFunction(() => {
      const v = document.querySelector('.chat-media-card[data-media-kind="video"] video') as HTMLVideoElement | null;
      return Boolean(v && v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0);
    });
    await page.locator('.chat-image-card[data-ext="png"] img[src]').waitFor();
    await page.locator('.chat-media-card[data-media-kind="table"]').getByText('v1').waitFor();

    const v1State = await page.evaluate(() => {
      const v = document.querySelector('.chat-media-card[data-media-kind="video"] video') as HTMLVideoElement;
      const img = document.querySelector('.chat-image-card[data-ext="png"] img') as HTMLImageElement;
      return { videoSrc: v.src, duration: v.duration, imgSrc: img.src };
    });
    assert.ok(v1State.duration >= 0.8 && v1State.duration <= 1.3, `v1 duration ~1s, got ${v1State.duration}`);
    assert.ok(host.documentPreviewWatches?.has(mp4Path), 'video file is watched for live overwrites');
    assert.ok(host.documentPreviewWatches?.has(csvPath), 'CSV table file is watched for live overwrites');

    // Disable the watcher on mp4Path before overwriting to prove a new message mention STILL sees v2 immediately (before any poll fires!).
    unwatchFile(mp4Path, host.documentPreviewWatches.get(mp4Path));
    host.documentPreviewWatches.delete(mp4Path);

    // Overwrite all three files in-place with v2!
    makeMp4(mp4Path, '#148f77', 2);
    await fs.writeFile(pngPath, await pngBytes('#148f77'));
    await fs.writeFile(csvPath, 'version,status\nv2,updated\n');

    // Turn 2: mention the overwritten MP4 again.
    await emit({ type: 'userMessage', text: 'Re-render with teal background and 2s length.' });
    await emit({ type: 'delta', text: 'Updated render:\n- Final output: [table-museum.mp4](./table-museum.mp4)', model: 'gemini' });
    await emit({ type: 'turn_complete', agent: 'gemini' });

    await page.waitForFunction((oldSrc) => {
      const cards = [...document.querySelectorAll('.chat-media-card[data-media-kind="video"] video')] as HTMLVideoElement[];
      return cards.length === 2
        && cards.every((v) => v.src && v.src !== oldSrc && v.readyState >= 1 && v.duration > 1.7);
    }, v1State.videoSrc, { timeout: 10000 }).catch(async (err) => {
      const diag = await page.evaluate(() => ({
        cards: [...document.querySelectorAll('.chat-media-card[data-media-kind="video"]')].map((c: any) => ({
          cls: c.className,
          path: c.dataset.path,
          vSrc: c.querySelector('video')?.src,
          readyState: c.querySelector('video')?.readyState,
          duration: c.querySelector('video')?.duration,
          err: c.querySelector('video')?.error?.message,
        })),
      }));
      console.error('DIAG:', JSON.stringify({ oldSrc: v1State.videoSrc, previewCalls, ...diag }, null, 2));
      throw err;
    });

    // Image & CSV cards from Turn 1 also live-refresh via documentPreviewChanged!
    await page.waitForFunction((oldImg) => {
      const img = document.querySelector('.chat-image-card[data-ext="png"] img') as HTMLImageElement | null;
      return Boolean(img && img.src && img.src !== oldImg);
    }, v1State.imgSrc, { timeout: 5000 });
    await page.locator('.chat-media-card[data-media-kind="table"]').getByText('v2').waitFor({ timeout: 5000 });

    // Verify Turn 2 actually sent knownRevision to revalidate instead of serving stale cache!
    const mp4Calls = previewCalls.filter((c) => c.path.includes('table-museum.mp4'));
    assert.ok(mp4Calls.length >= 2, `expected >=2 previewFile calls for overwritten mp4, got ${mp4Calls.length}`);
    assert.ok(mp4Calls.some((c) => c.knownRevision.length > 0), 'repeat mention revalidated with knownRevision');

    // Verify Turn 2 video's rendered pixels are actually teal (#148f77), NOT red (#c0392b)!
    const secondVideo = page.locator('.chat-media-card[data-media-kind="video"]').nth(1);
    const rgb = await secondVideo.locator('video').evaluate((v: HTMLVideoElement) => {
      const c = document.createElement('canvas');
      c.width = 16; c.height = 16;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, 16, 16);
      const d = ctx.getImageData(8, 8, 1, 1).data;
      return [d[0], d[1], d[2]];
    });
    assert.ok(rgb[1] > rgb[0] + 50 && rgb[2] > rgb[0] + 40, `expected teal v2 frame, got rgb(${rgb.join(',')})`);

    // Capture a tightly cropped screenshot of the updated v2 video card.
    const box = await secondVideo.boundingBox();
    assert.ok(box && box.width > 100 && box.height > 80);
    await page.screenshot({
      path: path.join(outDir, 'updated-video-card.png'),
      clip: {
        x: Math.max(0, Math.floor(box.x - 10)),
        y: Math.max(0, Math.floor(box.y - 10)),
        width: Math.ceil(box.width + 20),
        height: Math.ceil(box.height + 20),
      },
    });

    assert.deepEqual(problems, [], 'no console/page errors');
    console.log('media-overwrite-cache-ui: PASS', { rgb, mp4Calls: mp4Calls.length });
  } finally {
    host.panelDisposed = true;
    for (const [file, onChange] of host.documentPreviewWatches || []) unwatchFile(file, onChange);
  }
} finally {
  await browser.close();
  await fs.rm(root, { recursive: true, force: true });
}
