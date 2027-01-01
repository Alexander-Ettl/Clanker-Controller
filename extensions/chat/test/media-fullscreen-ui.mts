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

// Use a matching browser scale for the sandboxed out-of-process player frame.
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, args: ['--force-device-scale-factor=2'] });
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

  // Verify video fills 100% of the card's inner width (no right-side gap) and clips to its rounded corners.
  const checkVideoGeometry = async (label: string) => {
    const geom = await videoCard.evaluate((card: HTMLElement) => {
      const stage = card.querySelector('.chat-video-stage') as HTMLElement;
      const vid = card.querySelector('video') as HTMLElement;
      const cs = getComputedStyle(card);
      const cr = card.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      const vr = vid.getBoundingClientRect();
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      const br = parseFloat(cs.borderRightWidth) || 0;
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0;
      return {
        cardOverflow: cs.overflow,
        stageRadius: getComputedStyle(stage).borderRadius,
        leftGap: Math.abs(sr.left - (cr.left + bl)),
        rightGap: Math.abs((cr.right - br) - sr.right),
        topGap: Math.abs(sr.top - (cr.top + bt)),
        bottomGap: Math.abs((cr.bottom - bb) - sr.bottom),
        videoRightGap: Math.abs(sr.right - vr.right),
      };
    });
    assert.equal(geom.cardOverflow, 'hidden', `${label}: video card stays overflow:hidden to clip corners`);
    assert.ok(geom.rightGap <= 1.5, `${label}: zero right gap between stage and card border (got ${geom.rightGap}px)`);
    assert.ok(geom.leftGap <= 1.5, `${label}: zero left gap (got ${geom.leftGap}px)`);
    assert.ok(geom.videoRightGap <= 1.5, `${label}: video fills stage right edge (got ${geom.videoRightGap}px)`);
  };
  await checkVideoGeometry('sidebar-520');

  // Start playback so the bottom timeline bar pops in, then pause so the 2s clip stays in started state during hover checks.
  await videoCard.locator('.chat-video-overlay').click();
  await page.waitForTimeout(160);
  await videoCard.locator('.media-play-sm').click();
  await page.waitForTimeout(160);

  // Verify volume slider starts collapsed, expands horizontally inline on hover (YouTube-style),
  // scrubs left/right to adjust volume, and clicking the speaker toggles mute.
  const collapsedWidth = await videoCard.locator('.media-vol-pop').evaluate((el: HTMLElement) => el.getBoundingClientRect().width);
  assert.ok(collapsedWidth <= 1, `volume bar starts collapsed (width=${collapsedWidth})`);

  await videoCard.locator('.media-mute').hover();
  await page.waitForTimeout(260);
  await checkVideoGeometry('sidebar-520-vol-hover');
  const volGeom = await videoCard.evaluate((card: HTMLElement) => {
    const cr = card.getBoundingClientRect();
    const pop = card.querySelector('.media-vol-pop') as HTMLElement;
    const mute = card.querySelector('.media-mute') as HTMLElement;
    const pr = pop.getBoundingClientRect();
    const mr = mute.getBoundingClientRect();
    return {
      opacity: parseFloat(getComputedStyle(pop).opacity),
      popWidth: pr.width,
      popLeft: pr.left,
      popRight: pr.right,
      popMidY: (pr.top + pr.bottom) / 2,
      muteRight: mr.right,
      muteMidY: (mr.top + mr.bottom) / 2,
      cardLeft: cr.left,
      cardRight: cr.right,
      cardTop: cr.top,
      cardBottom: cr.bottom,
      orientation: card.querySelector('.media-vol-slider')?.getAttribute('aria-orientation'),
    };
  });
  assert.equal(volGeom.orientation, 'horizontal', 'volume slider uses horizontal orientation');
  assert.ok(volGeom.opacity > 0.9, `volume slider visible on hover (opacity=${volGeom.opacity})`);
  assert.ok(volGeom.popWidth >= 60, `volume slider expands horizontally (width=${volGeom.popWidth})`);
  assert.ok(volGeom.popLeft >= volGeom.muteRight - 2, `volume slider sits inline to the right of mute icon (${volGeom.popLeft} >= ${volGeom.muteRight})`);
  assert.ok(Math.abs(volGeom.popMidY - volGeom.muteMidY) <= 4, `volume slider aligns vertically with mute icon (${volGeom.popMidY} vs ${volGeom.muteMidY})`);
  assert.ok(volGeom.popRight <= volGeom.cardRight + 1, `volume slider stays unclipped inside video card (${volGeom.popRight} <= ${volGeom.cardRight})`);

  // Scrub horizontally on the track to ~30%, then verify click-to-mute and click-to-unmute.
  const trackBox = (await videoCard.locator('.media-vol-track').boundingBox())!;
  await page.mouse.click(trackBox.x + trackBox.width * 0.3, trackBox.y + trackBox.height / 2);
  await page.waitForTimeout(80);
  const scrubbedVol = Number(await videoCard.locator('.media-vol-slider').getAttribute('aria-valuenow'));
  assert.ok(scrubbedVol >= 20 && scrubbedVol <= 40, `horizontal click sets volume around 30% (got ${scrubbedVol}%)`);
  await videoCard.screenshot({ path: path.join(outDir, 'chat-video-vol-hover-dark.png') });

  await videoCard.locator('.media-mute').click();
  await page.waitForTimeout(80);
  assert.equal(await videoCard.locator('.media-mute').getAttribute('aria-pressed'), 'true', 'clicking speaker mutes audio');
  assert.equal(await videoCard.locator('.media-vol-slider').getAttribute('aria-valuenow'), '0', 'muted slider reads 0%');
  await videoCard.locator('.media-mute').click();
  await page.waitForTimeout(80);
  assert.equal(await videoCard.locator('.media-mute').getAttribute('aria-pressed'), 'false', 'clicking speaker again unmutes');
  assert.equal(Number(await videoCard.locator('.media-vol-slider').getAttribute('aria-valuenow')), scrubbedVol, 'unmuting restores prior volume');

  await page.mouse.move(4, 4);
  await page.waitForTimeout(220);

  // Also test at wide editor width (900px) where max-height: 290px previously triggered aspect-ratio width shrinking.
  await page.setViewportSize({ width: 900, height: 820 });
  await page.waitForTimeout(250);
  await checkVideoGeometry('wide-900');
  await videoCard.locator('.media-vol-wrap').hover();
  await page.waitForTimeout(260);
  await videoCard.screenshot({ path: path.join(outDir, 'chat-video-vol-hover-wide.png') });
  await page.setViewportSize({ width: 520, height: 820 });
  await page.mouse.move(4, 4);
  await page.waitForTimeout(250);

  // Verify inline video controls are streamlined: no frame-step arrows, no 1× speed, no loop, and only a single Fullscreen button.
  assert.equal(await videoCard.locator('.media-frame-step').count(), 0, 'inline video removes left/right step buttons');
  assert.equal(await videoCard.locator('.media-speed').count(), 0, 'inline video hides 1× speed (enlarged preview only)');
  assert.equal(await videoCard.locator('.media-loop').count(), 0, 'inline video hides loop (enlarged preview only)');
  assert.equal(await videoCard.locator('.media-expand').count(), 0, 'inline video removes duplicate expand button');
  const vidFsBtn = videoCard.locator('.media-fullscreen');
  await vidFsBtn.waitFor({ state: 'visible' });
  const vidFsBox = (await vidFsBtn.boundingBox())!;
  const controlsBox = (await videoCard.locator('.media-controls').boundingBox())!;
  assert.ok(vidFsBox.x + vidFsBox.width <= controlsBox.x + controlsBox.width + 2, 'video fullscreen button fits inside controls bar');

  // Inline photo card keeps zero overlay buttons; Fullscreen lives in the enlarged lightbox and context menu.
  assert.equal(await photoCard.locator('.chat-image-folio-bar').count(), 0);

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
  await emit({ type: 'mediaFullscreenClosed', requestId: fsMessages1[0].requestId, playback: { path: mp4Path, currentTime: 1.2 } });
  const syncedTime = await videoCard.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);
  assert.ok(Math.abs(syncedTime - 1.2) < 0.2, `inline video synced back to 1.2s (got ${syncedTime})`);

  // Open photo lightbox and trigger fullscreen from its toolbar.
  await photoCard.locator('.chat-image-stage').click();
  const lightboxFsBtn = page.locator('.image-lightbox.is-open .image-lightbox-fullscreen');
  await lightboxFsBtn.waitFor({ state: 'visible' });
  await lightboxFsBtn.click();
  const fsMessages2 = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'openMediaFullscreen'));
  assert.equal(fsMessages2.length, 2, 'photo fullscreen button emits openMediaFullscreen');
  assert.equal(fsMessages2[1].items[fsMessages2[1].index].kind, 'image');
  // VS Code denies the browser Fullscreen API to extension frames. Exercise
  // the in-chat player under the chat CSP with no native window available.
  const nonce = await page.evaluate(() => document.querySelector<HTMLScriptElement>('script[nonce]')!.nonce);
  const html = renderFullscreenHtml('http://127.0.0.1', { items: [], index: 0, playback: {} }, nonce);
  await page.evaluate(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true }));
  const inline = page.frameLocator('.media-viewer-dialog iframe');
  const fallback = { type: 'mediaFullscreenInline', requestId: fsMessages2[1].requestId, html };
  await page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data, source: window, origin: 'null' })), fallback);
  assert.equal(await page.locator('.media-viewer-dialog').count(), 0, 'sandboxed messages cannot install a player');
  await page.evaluate(data => window.postMessage(data, window.origin), fallback);
  await inline.locator('.fs-image').waitFor({ timeout: 5000 });
  await page.setViewportSize({ width: 864, height: 486 });
  assert.equal(await inline.locator('#root').evaluate(el => el.clientWidth), 864);
  await page.locator('.media-viewer-dialog').screenshot({ path: path.join(outDir, 'chat-fullscreen.png'), scale: 'css' });
  await inline.locator('#btnNext').click();
  await inline.locator('video').evaluate(async (video: HTMLVideoElement) => {
    if (!video.readyState) await new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }));
    video.pause();
    video.currentTime = 0.6;
  });
  await page.setViewportSize({ width: 340, height: 760 });
  const narrowControls = await inline.locator('.fs-controls').evaluate(el => ({
    viewport: window.innerWidth, width: el.clientWidth, scroll: el.scrollWidth,
    children: [...el.children].map(c => [c.className, c.getBoundingClientRect().width]),
  }));
  assert.ok(narrowControls.scroll <= narrowControls.width, JSON.stringify(narrowControls));
  await inline.locator('#btnExit').click();
  await page.setViewportSize({ width: 520, height: 820 });
  await page.locator('.media-viewer-dialog').waitFor({ state: 'detached' });
  assert.ok(Math.abs(await videoCard.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime) - 0.6) < 0.1);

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
  await emit({ type: 'mediaFullscreenInline', requestId: fsMessages3[2].requestId, html });
  await inline.locator('.fs-image').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.locator('.media-viewer-dialog').waitFor({ state: 'detached', timeout: 3000 });

  assert.deepEqual(problems, []);
  await page.close();

  // 1b. Replicate the exact 3-video layout (wide 820px grid + 340px narrow sidebar):
  //     all 3 videos must share the exact same width, Fullscreen must stay inside the pill on every card,
  //     timecode must use clean sans-serif m:ss, and frame-step + center play SVGs must be centered.
  const gridTest = await openChat(browser, { width: 820, height: 760, scale: 2, realTime: true });
  const emitGrid = (data: any) => gridTest.page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);
  const v1 = path.join(root, 'clip-a.mp4');
  const v2 = path.join(root, 'clip-b.mp4');
  const v3 = path.join(root, 'clip-c.mp4');
  // Create a bright white second video to match the screenshot where an overflowing white icon vanished.
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=30:d=58',
    '-t', '2',
    '-pix_fmt', 'yuv420p',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart',
    v2,
  ]);
  const v2DataUrl = `data:video/mp4;base64,${(await fs.readFile(v2)).toString('base64')}`;
  await fs.copyFile(mp4Path, v1);
  await fs.copyFile(mp4Path, v3);

  await gridTest.page.exposeFunction('serveGridPreview', (message: any) => {
    const isWhite = message.path.endsWith('clip-b.mp4');
    void emitGrid({
      type: 'filePreview',
      requestId: message.requestId,
      path: message.path,
      name: path.basename(message.path),
      kind: 'video',
      mime: 'video/mp4',
      uri: isWhite ? v2DataUrl : mp4DataUrl,
      posterUri: isWhite ? undefined : pngDataUrl,
      deferredVideo: !isWhite,
      size: mp4Bytes.length,
      fps: 30,
      probe: { fps: 30, duration: 67.5 },
    });
  });
  await gridTest.page.evaluate(() => {
    const push = (window as any).sent.push.bind((window as any).sent);
    (window as any).sent.push = (...messages: any[]) => {
      for (const message of messages) if (message.type === 'previewFile') void (window as any).serveGridPreview(message);
      return push(...messages);
    };
  });

  await emitGrid({
    type: 'chatLoaded',
    chat: {
      id: 'three-video-grid',
      modelId: 'auto',
      messages: [
        { role: 'assistant', text: `Three renders:\n\n[${v1}](${v1})\n[${v2}](${v2})\n[${v3}](${v3})` },
      ],
    },
  });
  const gridCards = gridTest.page.locator('.chat-media-card[data-media-kind="video"]');
  await gridCards.nth(1).locator('video').waitFor();
  await gridCards.nth(2).locator('.chat-video-poster-actions').waitFor();
  await gridTest.page.waitForTimeout(550);
  const posterFs = gridCards.first().locator('.chat-video-poster-actions .media-fullscreen');
  assert.ok(await gridTest.page.evaluate(() => (window as any).sent.some((m: any) => m.type === 'warmMediaFullscreen')), 'warm before the first click');
  await posterFs.click();
  const request = await gridTest.page.evaluate(() => (window as any).sent.find((m: any) => m.type === 'openMediaFullscreen'));
  assert.equal(request.items[request.index].path, v1);
  await gridTest.page.keyboard.press('Escape');
  assert.ok(await gridTest.page.evaluate(id => (window as any).sent.some((m: any) => m.type === 'cancelMediaFullscreen' && m.requestId === id), request.requestId));
  await emitGrid({ type: 'mediaFullscreenInline', requestId: request.requestId, html });
  assert.equal(await gridTest.page.locator('.media-viewer-dialog').count(), 0, 'late fallback cannot reopen a cancelled viewer');
  await posterFs.click();
  const reopened = await gridTest.page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'openMediaFullscreen').at(-1));
  assert.notEqual(reopened.requestId, request.requestId);
  await emitGrid({ type: 'mediaFullscreenClosed', requestId: reopened.requestId });

  const metrics = await gridCards.evaluateAll((cards: HTMLElement[]) => cards.map((card) => {
    const cr = card.getBoundingClientRect();
    const ctrl = card.querySelector('.media-controls, .chat-video-poster-actions')!.getBoundingClientRect();
    const fsBtn = card.querySelector('.media-fullscreen')!.getBoundingClientRect();
    const overlay = card.querySelector('.chat-video-overlay')!.getBoundingClientRect();
    const overlaySvg = card.querySelector('.chat-video-overlay svg')!.getBoundingClientRect();
    const timeEl = card.querySelector('.media-time, .chat-video-dur-badge') as HTMLElement;
    const timeText = timeEl.textContent?.split(' · ')[0].trim() || '';
    const timeFont = getComputedStyle(timeEl).fontFamily;
    return {
      width: Math.round(cr.width),
      height: Math.round(cr.height),
      fsRightOver: fsBtn.right - ctrl.right,
      fsVisible: fsBtn.width > 0 && fsBtn.height > 0,
      playSvgDeltaX: Math.abs((overlaySvg.left + overlaySvg.width / 2) - (overlay.left + overlay.width / 2)),
      playSvgDeltaY: Math.abs((overlaySvg.top + overlaySvg.height / 2) - (overlay.top + overlay.height / 2)),
      timeText,
      timeFont,
    };
  }));
  assert.equal(metrics.length, 3);
  assert.ok(Math.abs(metrics[0].width - metrics[1].width) <= 2 && Math.abs(metrics[0].width - metrics[2].width) <= 2,
    `all 3 video cards must have identical width: ${JSON.stringify(metrics.map((m) => m.width))}`);
  for (const [i, m] of metrics.entries()) {
    assert.equal(m.fsVisible, true, `card ${i}: fullscreen button visible`);
    assert.ok(m.fsRightOver <= 1, `card ${i}: fullscreen button inside controls pill (over=${m.fsRightOver}px)`);
    assert.ok(m.playSvgDeltaX <= 1 && m.playSvgDeltaY <= 1, `card ${i}: center play SVG centered (dx=${m.playSvgDeltaX}, dy=${m.playSvgDeltaY})`);
    assert.ok(!/\.\d/.test(m.timeText), `card ${i}: clean YouTube/Apple m:ss timecode without tenths (got "${m.timeText}")`);
  }
  const shelf = gridTest.page.locator('.attachment-tiles').first();
  await shelf.screenshot({ path: path.join(outDir, 'three-videos-grid-dark.png') });

  // Also verify narrow 340px sidebar: Fullscreen button still stays strictly inside the pill.
  await gridTest.page.setViewportSize({ width: 340, height: 760 });
  await gridTest.page.waitForTimeout(350);
  const narrowFsOver = await gridCards.first().evaluate((card: HTMLElement) => {
    const ctrl = card.querySelector('.media-controls, .chat-video-poster-actions')!.getBoundingClientRect();
    const fsBtn = card.querySelector('.media-fullscreen')!.getBoundingClientRect();
    return { w: fsBtn.width, over: fsBtn.right - ctrl.right };
  });
  assert.ok(narrowFsOver.w > 0 && narrowFsOver.over <= 1, `340px sidebar keeps fullscreen inside pill: ${JSON.stringify(narrowFsOver)}`);
  assert.deepEqual(gridTest.problems, []);
  await gridTest.page.close();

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
  assert.equal(await fsPage.locator('.fs-title-pill').count(), 0, 'top-left title header pill is removed');
  const topPillBox = (await fsPage.locator('#topHud .fs-pill').boundingBox())!;
  assert.ok(topPillBox.x > 900, `action pill stays anchored top-right (x=${topPillBox.x})`);
  await fsPage.screenshot({ path: path.join(outDir, 'fullscreen-video-viewer.png') });

  // Switch to photo via Next button, zoom in, capture screenshot, then Escape to close.
  await fsPage.locator('#btnNext').click();
  await fsPage.locator('img.fs-image').waitFor();
  await fsPage.waitForTimeout(250);
  assert.equal(await fsPage.title(), 'studio-frame.png');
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
