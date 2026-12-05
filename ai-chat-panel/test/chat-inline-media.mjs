// Inline media players (audio, video, PDF preview card, CSV/TSV table peek) + tool-card audio expansion + dark/light visual proof.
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
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

// Synthesize a valid 1.5s 8kHz mono PCM WAV sine-wave tone (base64 data URI, ~24 KB) so Chromium actually loads real duration & plays!
function makeWavDataUri(seconds = 1.5, freq = 440) {
  const sampleRate = 8000;
  const numSamples = Math.floor(sampleRate * seconds);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 6000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return `data:audio/wav;base64,${buf.toString('base64')}`;
}

const wavUri = makeWavDataUri(2.0, 523.25);
const csvSample = [
  'provider,model,latency_ms,tokens_per_s,cost_usd',
  'Claude,Sonnet 4.6,340,78.4,0.012',
  'Codex,GPT-5.4,290,92.1,0.009',
  'Gemini,3.8 Flash High,185,148.0,0.004',
  'Copilot,GPT-5.2,410,64.2,0.011',
  'Local,Qwen 32B,520,41.5,0.000',
].join('\n');
const csvUri = `data:text/csv;base64,${Buffer.from(csvSample, 'utf8').toString('base64')}`;
// Tiny valid 1-page PDF for thumbnail & lightbox check.
const pdfBytes = `%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 240 320]>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000054 00000 n \n0000000109 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n173\n%%EOF\n`;
const pdfUri = `data:application/pdf;base64,${Buffer.from(pdfBytes, 'utf8').toString('base64')}`;

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      const contentType = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') || file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
      return route.fulfill({ contentType, body: fs.readFileSync(file) });
    });
    await page.addInitScript(({ wavUri, csvUri, csvSample, pdfUri, light }) => {
      window.sent = [];
      const canvas = document.createElement('canvas');
      canvas.width = 760; canvas.height = 440;
      const ctx = canvas.getContext('2d');
      const images = Array.from({ length: 6 }, (_, i) => {
        ctx.fillStyle = `hsl(${215 + i * 18} 55% 24%)`;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#fff'; ctx.font = '600 80px system-ui';
        ctx.fillText(`Photo ${i + 1}`, 64, 212);
        return canvas.toDataURL();
      });
      canvas.width = 380;
      canvas.height = 760;
      ctx.fillStyle = '#29434e';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff';
      ctx.font = '32px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Portrait preview', 190, 385);
      const portraitUri = canvas.toDataURL();
      if (light) {
        document.addEventListener('DOMContentLoaded', () => { document.body.classList.add('vscode-light'); });
      }
      window.__holdPreviews = true;
      window.__heldPreviews = [];
      window.__releasePreviews = () => {
        window.__holdPreviews = false;
        const queued = window.__heldPreviews.splice(0);
        for (const fn of queued) fn();
      };
      window.acquireVsCodeApi = () => ({
        postMessage(message) {
          window.sent.push(message);
          if (message.type === 'previewFile') {
            const respond = () => setTimeout(() => {
              const p = String(message.path || '');
              if (p.includes('missing')) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, error: 'File not found' } }));
                return;
              }
              const photo = /photo-([1-6])\.png$/.exec(p);
              if (photo) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: p.startsWith('other/') ? portraitUri : images[Number(photo[1]) - 1], mime: 'image/png', kind: 'image', name: p.split('/').pop() } }));
              } else if (/\.wav$|\.mp3$/i.test(p)) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: wavUri, mime: 'audio/wav', kind: 'audio', name: p.split('/').pop(), size: 32044 } }));
              } else if (/\.mp4$|\.webm$/i.test(p)) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: 'data:video/mp4;base64,', mime: 'video/mp4', kind: 'video', name: p.split('/').pop(), size: 1840200 } }));
              } else if (/\.pdf$/i.test(p)) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: pdfUri, mime: 'application/pdf', kind: 'pdf', name: p.split('/').pop(), size: 184320 } }));
              } else if (/\.csv$/i.test(p)) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, uri: csvUri, mime: 'text/csv', kind: 'table', name: p.split('/').pop(), size: csvSample.length, text: csvSample, truncated: false } }));
              } else if (/\.txt$/i.test(p)) {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, name: 'notes.txt', mime: 'text/plain', uri: 'data:text/plain,Gallery%20notes' } }));
              } else {
                window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: message.requestId, path: p, error: 'Preview not supported' } }));
              }
            }, message.path.endsWith('bundled.zip') ? 100 : 15);
            if (window.__holdPreviews) window.__heldPreviews.push(respond);
            else respond();
          }
        },
        getState: () => ({}),
        setState() {},
      });
    }, { wavUri, csvUri, csvSample, pdfUri, light: theme === 'light' });

    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);

    await send({
      type: 'chatLoaded',
      chat: {
        id: `media-${theme}`,
        modelId: 'auto',
        messages: [
          { role: 'user', text: 'Export the voiceover, demo clip, summary PDF, and benchmark CSV.' },
          {
            role: 'assistant',
            agent: 'gemini',
            text: [
              'Done! Here are the generated outputs:',
              '',
              '- Voiceover: [voiceover-intro.wav](out/voiceover-intro.wav)',
              '- UI walkthrough: [ui-walkthrough.mp4](out/ui-walkthrough.mp4)',
              '- Summary deck: [1796121062781_EyeDrop_Aid_Sitzungsprotokoll_2026-11-30.pdf](out/1796121062781_EyeDrop_Aid_Sitzungsprotokoll_2026-11-30.pdf)',
              '- Benchmark table: [benchmarks.csv](out/benchmarks.csv)',
              '- Missing example (auto-skipped): [ghost.mp3](out/missing-ghost.mp3)',
              ...Array.from({ length: 6 }, (_, i) => `- [photo-${i + 1}.png](out/photo-${i + 1}.png)`),
              '- [bundled.zip](out/bundled.zip)',
              '- [notes.txt](out/notes.txt)',
            ].join('\n'),
          },
        ],
      },
    });

    // All 4 media slots (audio, video, PDF, CSV) show visible skeletons before filePreview resolves.
    await page.locator('.chat-media-card.is-loading').nth(3).waitFor({ state: 'visible', timeout: 5000 });
    const skelBox = await page.evaluate(() => [...document.querySelectorAll('.chat-media-card.is-loading:not([hidden])')].map((el) => ({
      kind: el.dataset.mediaKind,
      height: Math.round(el.getBoundingClientRect().height),
    })));
    assert.equal(skelBox.length, 4, '4 media cards should render visible skeletons while loading');
    assert.ok(skelBox.every((entry) => entry.height >= 60), `media skeletons must reserve realistic card height: ${JSON.stringify(skelBox)}`);
    const previewFrames = () => page.locator('.chat-image-card:not([hidden]), .chat-media-card:not([hidden])')
      .evaluateAll(cards => cards.map(card => [card.offsetWidth, card.offsetHeight]));
    const loadingFrames = await previewFrames();
    // Clip to one row of visible loading cards for the review artifact.
    const loadingCard = page.locator('.chat-media-card.is-video');
    await loadingCard.screenshot({ path: path.join(outDir, `preview-loading-${theme}.png`) });
    await page.evaluate(() => window.__releasePreviews());

    await page.locator('.chat-media-card.is-ready').nth(3).waitFor({ timeout: 5000 });
    await page.waitForTimeout(250);

    await page.locator('.chat-image-card.is-ready').nth(3).waitFor();
    assert.deepEqual(await previewFrames(), loadingFrames, 'visible preview tiles keep their dimensions after loading');

    const firstPhoto = page.getByRole('button', { name: 'Preview photo-1.png', exact: true });
    await page.getByRole('button', { name: 'Show 2 more images', exact: true }).waitFor();
    if (theme === 'light') await page.setViewportSize({ width: 320, height: 680 });
    await firstPhoto.click();
    const gallery = page.locator('.image-lightbox.is-open');
    const next = gallery.getByRole('button', { name: 'Next attachment' });
    const previous = gallery.getByRole('button', { name: 'Previous attachment' });
    assert.equal(await previous.getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('ArrowLeft');
    const checkPhoto = async (i) => {
      const image = gallery.getByRole('img', { name: `photo-${i}.png`, exact: true });
      await image.waitFor();
      assert.equal(await image.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 760);
      assert.equal(await gallery.locator('.image-lightbox-count').textContent(), `${i} of 13`);
    };
    await checkPhoto(1);
    await page.screenshot({ path: path.join(outDir, `attachment-gallery-${theme}-photo.png`) });
    for (let i = 2; i <= 6; i++) {
      if (i === 2) await next.click();
      else await page.keyboard.press('ArrowRight');
      await checkPhoto(i);
    }
    await next.click();
    const expandedAudio = gallery.locator('audio[controls]');
    await expandedAudio.waitFor();
    await expandedAudio.evaluate(audio => audio.play());
    await page.screenshot({ path: path.join(outDir, `attachment-gallery-${theme}-audio.png`) });
    await previous.click();
    await checkPhoto(6);
    assert.equal(await expandedAudio.count(), 0);
    // Walk through video, PDF, table, missing media and a file with no inline renderer.
    for (const selector of ['audio', 'video', '.pdf-preview', '.doc-table', '.image-lightbox-status', '.image-lightbox-status']) {
      await next.click();
      await gallery.locator(selector).waitFor();
    }
    await gallery.getByText('Preview not supported', { exact: true }).waitFor();
    await gallery.getByRole('button', { name: 'Open bundled.zip in editor', exact: true }).click();
    assert.equal(await page.evaluate(() => window.sent.findLast(m => m.type === 'openFile').path), 'out/bundled.zip');
    // Move away while a preview request is in flight.
    await gallery.evaluate(box => {
      const [back, forward] = box.querySelectorAll('.image-lightbox-step');
      back.click(); forward.click(); forward.click();
    });
    await gallery.getByText('Gallery notes', { exact: true }).waitFor();
    assert.equal(await next.getAttribute('aria-disabled'), 'true');
    await page.waitForTimeout(150);
    assert.equal(await gallery.getByText('Gallery notes', { exact: true }).isVisible(), true);
    await page.keyboard.press('Escape');
    await page.locator('.image-lightbox').waitFor({ state: 'detached' });
    assert.equal(await firstPhoto.evaluate(button => document.activeElement === button), true);
    if (theme === 'light') await page.setViewportSize({ width: 760, height: 900 });

    // 4 valid cards rendered (audio, video, pdf, table); missing-ghost.mp3 silently removed.
    assert.equal(await page.locator('.chat-media-card.is-ready').count(), 4);
    assert.equal(await page.locator('.chat-media-card.is-audio').count(), 1);
    assert.equal(await page.locator('.chat-media-card.is-video').count(), 1);
    assert.equal(await page.locator('.chat-media-card.is-pdf').count(), 1);
    assert.equal(await page.locator('.chat-media-card.is-table').count(), 1);

    // Real WAV audio loaded real duration (0:02) and transport controls work.
    const audioCard = page.locator('.chat-media-card.is-audio').first();
    assert.match(await audioCard.locator('.media-time').textContent(), /0:02/);
    assert.equal(await audioCard.locator('.media-speed').evaluate(el => getComputedStyle(el).borderTopColor), 'rgba(0, 0, 0, 0)');
    await audioCard.screenshot({ path: path.join(outDir, `audio-card-${theme}.png`) });
    await audioCard.locator('.media-speed').click();
    assert.equal(await audioCard.locator('.media-speed').textContent(), '1.25×');
    await audioCard.locator('.media-loop').click();
    assert.equal(await audioCard.locator('.media-loop').getAttribute('aria-pressed'), 'true');
    // Hover mute -> vertical volume slider appears below it, adjusts Clanker volume, and syncs with Settings.
    const muteBtn = audioCard.locator('.media-mute');
    await muteBtn.hover();
    await page.waitForTimeout(220);
    const volPop = audioCard.locator('.media-vol-pop');
    assert.equal(await volPop.isVisible(), true, 'volume slider opens on mute hover');
    const muteBox = await muteBtn.boundingBox();
    const popBox = await volPop.boundingBox();
    assert.ok(popBox.y >= muteBox.y + muteBox.height - 2, 'volume slider sits below the mute button');
    // Drag volume down to ~50% -> posts setMediaVolume, updates video player too, and reflects in Settings.
    const trackBox = await audioCard.locator('.media-vol-track').boundingBox();
    await page.mouse.move(trackBox.x + trackBox.width / 2, trackBox.y + trackBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(120);
    const volSent = await page.evaluate(() => window.sent.findLast(m => m.type === 'setMediaVolume'));
    assert.ok(volSent && volSent.volume >= 40 && volSent.volume <= 60, `volume persisted (~50%, got ${volSent?.volume})`);
    assert.equal(await page.locator('.chat-media-card.is-video .media-vol-pct').textContent(), `${volSent.volume}%`, 'all players stay synced');
    assert.equal(await page.locator('[data-role="mediaVolume"]').inputValue(), String(volSent.volume), 'Settings volume slider stays synced');
    // Keep slider hovered and take a tight screenshot showing the audio card + volume popover below the mute button!
    await muteBtn.hover();
    await page.waitForTimeout(200);
    const cardBox = await audioCard.boundingBox();
    const popBox2 = await volPop.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `audio-volume-hover-${theme}.png`),
      clip: {
        x: Math.max(0, Math.floor(cardBox.x - 8)),
        y: Math.max(0, Math.floor(cardBox.y - 8)),
        width: Math.ceil(cardBox.width + 16),
        height: Math.ceil(Math.max(cardBox.y + cardBox.height, popBox2.y + popBox2.height) - cardBox.y + 18),
      },
    });
    // Host mediaVolume broadcast updates all players and Settings back to 80%.
    await send({ type: 'mediaVolume', volume: 80 });
    await page.waitForTimeout(80);
    assert.equal(await audioCard.locator('.media-vol-pct').textContent(), '80%');
    assert.equal(await page.locator('[data-role="mediaVolume"]').inputValue(), '80');
    await audioCard.locator('.media-mute').click();
    assert.equal(await audioCard.locator('.media-mute').getAttribute('aria-pressed'), 'true');

    // Waveform: drag across the middle → range bar → Answer lands an audio chip in the reply bud.
    const wave = audioCard.locator('.media-wave-wrap');
    const box = await wave.boundingBox();
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await audioCard.locator('.media-range-bar:not([hidden])').waitFor({ timeout: 2000 });
    await audioCard.locator('.media-range-answer').click();
    const chip = page.locator('.reply-quote-chip.is-audio').first();
    await chip.waitFor({ timeout: 2000 });
    assert.match(await chip.textContent(), /voiceover-intro\.wav @ \d+:\d{2}\.\d–\d+:\d{2}\.\d/);
    await audioCard.locator('.media-range-clear').click();
    assert.equal(await audioCard.locator('.media-range-bar').isHidden(), true);

    const seek = audioCard.locator('.media-seek');
    await seek.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await audioCard.locator('.media-range-bar:not([hidden])').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await audioCard.locator('.media-range-bar').isHidden(), true);

    // PDF card: Mark up opens the drawing editor on a rendered page.
    const pdfCard = page.locator('.chat-media-card.is-pdf').first();
    await pdfCard.locator('.chat-media-markup').click();
    await page.locator('.markup-editor.is-open').waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(260);

    // CSV peek renders header + 3 preview rows + "+ 2 more rows".
    const tableCard = page.locator('.chat-media-card.is-table').first();
    assert.equal(await tableCard.locator('.chat-table-mini tbody tr').count(), 3);
    assert.match(await tableCard.locator('.chat-table-more').textContent(), /\+ 2 more rows/);

    // Clicking CSV peek opens full table lightbox, Esc closes it.
    await tableCard.locator('.chat-table-peek').click();
    await page.locator('.image-lightbox.is-open .doc-table').waitFor();
    assert.equal(await page.locator('.image-lightbox .doc-table tbody tr').count(), 5);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.image-lightbox').count(), 0);

    // Pop-out on audio sends openFile.
    await audioCard.getByRole('button', { name: 'Expand voiceover-intro.wav', exact: true }).click();
    await expandedAudio.waitFor();
    assert.equal(await gallery.locator('.image-lightbox-count').textContent(), '7 of 13');
    await page.keyboard.press('Escape');
    await page.locator('.image-lightbox').waitFor({ state: 'detached' });
    await audioCard.getByRole('button', { name: 'Open voiceover-intro.wav in VS Code', exact: true }).click();
    assert.equal(await page.evaluate(() => window.sent.findLast((m) => m.type === 'openFile')?.path), 'out/voiceover-intro.wav');

    // Tool card targeting an audio file embeds an inline player when opened.
    await send({ type: 'tool_start', toolId: 't-aud', name: 'read_file', command: 'out/voiceover-intro.wav', agent: 'gemini' });
    await send({ type: 'tool_end', toolId: 't-aud', output: '', agent: 'gemini' });
    const toolCard = page.locator('.tool-card[data-peek="audio"]').first();
    await toolCard.locator('> summary').click();
    await toolCard.locator('.tool-media-wrap .chat-media-card.is-audio.is-ready').waitFor();

    await pdfCard.screenshot({ path: path.join(outDir, `pdf-card-${theme}.png`) });
    await page.screenshot({ path: path.join(outDir, `chat-inline-media-${theme}.png`) });
    if (theme === 'dark') {
      // Hold pixels while a portrait image's header arrives in the lookahead range.
      const spacer = await page.addStyleTag({ content: '#transcript > .turn:last-child { min-height: 3400px; }' });
      await page.evaluate(() => { window.__holdPreviews = true; });
      const portrait = 'other/photo-2.png';
      await send({ type: 'chatLoaded', chat: { id: 'preview-lookahead', messages: [
        { role: 'user', text: 'Show a preview' },
        { role: 'assistant', text: `![Portrait](${portrait})` },
        { role: 'user', text: 'Continue' },
        { role: 'assistant', text: 'Another turn follows the preview.' },
      ] } });
      const card = page.locator('.chat-image-card[data-path="other/photo-2.png"]');
      await card.waitFor({ state: 'attached' });
      await card.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const view = el.closest('#transcript');
        view.scrollTop += el.getBoundingClientRect().bottom - view.getBoundingClientRect().top + 1050;
      });
      const distance = await card.evaluate(el => el.closest('#transcript').getBoundingClientRect().top - el.getBoundingClientRect().bottom);
      assert.ok(distance > 600 && distance < 1800, `preview prefetches outside the previous range (${distance}px)`);
      await page.waitForFunction(path => window.sent.some(m => m.type === 'previewFile' && m.path === path && m.imageSize), portrait, { timeout: 5000 });
      const request = await page.evaluate(path => window.sent.find(m => m.type === 'previewFile' && m.path === path), portrait);
      await send({ type: 'filePreviewSize', requestId: request.requestId, width: 380, height: 760 });
      assert.equal(await card.getAttribute('data-preview-ratio'), '0.5');
      await card.scrollIntoViewIfNeeded();
      const stage = card.locator('.chat-image-stage');
      await page.mouse.move(0, 0);
      const frameSize = () => stage.evaluate(el => [el.offsetWidth, el.offsetHeight]);
      const before = await frameSize();
      await card.screenshot({ path: path.join(outDir, 'preview-portrait-loading.png') });
      await page.evaluate(() => window.__releasePreviews());
      await card.locator('img').waitFor();
      assert.deepEqual(await frameSize(), before, 'the portrait keeps its reserved frame after decode');
      await card.screenshot({ path: path.join(outDir, 'preview-portrait-ready.png'), animations: 'disabled' });
      await spacer.evaluate(el => el.remove());
    }
    assert.deepEqual(errors, [], `zero page errors in ${theme} theme`);
    await page.close();
  }
  console.log('chat-inline-media ok');
} finally {
  await browser.close();
}
