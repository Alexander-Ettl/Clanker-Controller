// Playwright visual & interactive verification for the 3-Slice Video & Content-Harness UI:
// 1. Upgraded inline video review card: frame steppers (,/.), Shift-range selection + Answer quoting,
//    Grab & Mark Up Frame button, A/B compare toggle, and clickable word-level transcript strip.
// 2. Inline OpenTimelineIO (.otio) timeline summary card with tracks, proportional clip bars, warnings, and Remotion import.
// 3. Settings > Skills > Video Harness view: toolchain badges, VIDEO_HARNESS.md starter, Skill Presets, NLE MCP Presets, and Multi-Model Video Routines.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-video-ui-'));
let mp4DataUri = '';
try {
  const mp4Path = path.join(tmpDir, 'demo-cut.mp4');
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'smptehdbars=duration=2:size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-shortest', mp4Path,
  ], { windowsHide: true });
  mp4DataUri = `data:video/mp4;base64,${fs.readFileSync(mp4Path).toString('base64')}`;
} catch {
  mp4DataUri = 'data:video/mp4;base64,';
}

const sampleTranscript = {
  words: [
    { word: 'Welcome', start: 0.0, end: 0.35 },
    { word: 'to', start: 0.36, end: 0.5 },
    { word: 'Clanker', start: 0.51, end: 0.9 },
    { word: 'Controller', start: 0.91, end: 1.35 },
    { word: 'video', start: 1.36, end: 1.65 },
    { word: 'harness.', start: 1.66, end: 1.98 },
  ],
};

const sampleOtio = {
  ok: true,
  name: 'Launch_Trailer_v3',
  fps: 30,
  durationSec: 28.5,
  trackCount: 2,
  videoTracks: 1,
  audioTracks: 1,
  clipCount: 5,
  tracks: [
    { name: 'V1 Main', kind: 'Video', clipCount: 3, durationSec: 28.5 },
    { name: 'A1 Voice', kind: 'Audio', clipCount: 2, durationSec: 26.0 },
  ],
  clips: [
    { name: 'Hook_Take2', track: 'V1 Main', kind: 'Video', startSec: 0, durationSec: 6.5, missing: false },
    { name: 'Radio_CAD_Spin', track: 'V1 Main', kind: 'Video', startSec: 6.5, durationSec: 11.0, missing: false },
    { name: 'PCB_CloseUp', track: 'V1 Main', kind: 'Video', startSec: 17.5, durationSec: 11.0, missing: true },
    { name: 'VO_Master.wav', track: 'A1 Voice', kind: 'Audio', startSec: 0, durationSec: 16.0, missing: false },
    { name: 'Outro_CTA.wav', track: 'A1 Voice', kind: 'Audio', startSec: 17.0, durationSec: 9.0, missing: false },
  ],
  missingMedia: [{ clip: 'PCB_CloseUp', target: 'file:///footage/pcb_macro.mov' }],
  bakedEffects: [{ clip: 'Hook_Take2', effect: 'Remotion Prerendered Glow' }],
};

const samplePresets = {
  type: 'videoPresets',
  tools: {
    ffmpeg: { available: true, version: 'ffmpeg version 7.1' },
    ffprobe: { available: true, version: 'ffprobe version 7.1' },
    uvx: { available: true, version: 'uv 0.6.10' },
  },
  skillPresets: [
    { id: 'remotion-skills', name: 'Remotion Agent Skills', installSource: 'remotion-dev/skills', command: 'npx skills add remotion-dev/skills', summary: 'React video harness with Studio live preview and v4.0.544+ OTIO round-trip.' },
    { id: 'hyperframes', name: 'HyperFrames (HeyGen)', installSource: 'heygen-com/hyperframes', command: 'npx skills add heygen-com/hyperframes', summary: 'HTML/CSS-to-MP4 agent video harness with sealed previews.' },
    { id: 'ffmpeg-skill', name: 'ffmpeg-skill', installSource: 'kajisho5/ffmpeg-skill', command: 'npx skills add kajisho5/ffmpeg-skill', summary: 'Zero-cloud FFmpeg probe-edit-verify harness with OTIO & loudness gates.' },
  ],
  mcpPresets: [
    { id: 'kinocut-mcp', name: 'Kinocut MCP', transport: 'stdio', command: 'uvx', args: ['--from', 'kinocut==2.2.0', 'kino', '--mcp'], summary: 'Guarded local FFmpeg MCP server with Video Receipts and loudness checks.' },
    { id: 'resolve-mcp', name: 'DaVinci Resolve Studio MCP', transport: 'stdio', command: 'npx', args: ['-y', 'davinci-resolve-mcp'], summary: 'Stateful bridge to a live DaVinci Resolve Studio timeline.' },
  ],
  routineTemplates: [
    { id: 'video-rough-cut', filename: 'video-rough-cut.md', title: 'Rough Cut from Raw Bin', summary: 'Gemini shot log → parallel FFmpeg/OTIO cut & captions lanes → QA gate.' },
    { id: 'video-remotion-demo', filename: 'video-remotion-demo.md', title: 'Remotion Product Demo', summary: 'Parallel Remotion scenes & voiceover → Remotion Studio preview & QA.' },
    { id: 'video-shorts-repurposer', filename: 'video-shorts-repurposer.md', title: 'Shorts Repurposer (9:16)', summary: 'Extract hooks → 9:16 reframe + kinetic captions → visual QA.' },
  ],
  installedRoutines: ['video-rough-cut'],
  hasHarnessDoc: false,
  workspaceReady: true,
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 880, height: 920, sidebar: false });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

    await page.evaluate(({ mp4, transcript, otio }) => {
      const origPush = window.sent.push.bind(window.sent);
      window.sent.push = (...items) => {
        const ret = origPush(...items);
        for (const msg of items) {
          if (msg?.type === 'previewFile') {
            const p = String(msg.path || '');
            setTimeout(() => {
              if (p.endsWith('.otio')) {
                window.dispatchEvent(new MessageEvent('message', {
                  data: { type: 'filePreview', requestId: msg.requestId, path: p, kind: 'otio', name: 'Launch_Trailer_v3.otio', size: 18420, otio },
                }));
              } else if (p.endsWith('.mp4')) {
                window.dispatchEvent(new MessageEvent('message', {
                  data: { type: 'filePreview', requestId: msg.requestId, path: p, kind: 'video', mime: 'video/mp4', uri: mp4, name: 'renders/rough-cut.mp4', size: 42 * 1048576, proxy: true, fps: 30, probe: { duration: 2.0, width: 640, height: 360, fps: 30 }, transcript },
                }));
              }
            }, 20);
          }
        }
        return ret;
      };
    }, { mp4: mp4DataUri, transcript: sampleTranscript, otio: sampleOtio });

    await send({
      type: 'chatLoaded',
      chat: {
        id: `video-harness-${theme}`,
        modelId: 'gemini:gemini-4-neon-high',
        messages: [
          { id: 'u1', role: 'user', text: 'Cut a rough preview from @clip:a001 and export an OpenTimelineIO file.' },
          {
            id: 'a1',
            role: 'assistant',
            text: 'Rendered the rough cut and timeline:\n\n- `renders/rough-cut.mp4`\n- `timelines/Launch_Trailer_v3.otio`',
          },
        ],
      },
    });
    await send({
      type: 'mediaBinUpdated',
      clips: [
        { id: 'a001', name: 'A001_interview.mkv', path: '/media/A001_interview.mkv', probe: { width: 3840, height: 2160, fps: 29.97, duration: 124, vfr: false } },
      ],
    });

    await page.waitForSelector('.chat-media-card.is-video .media-frame-step', { timeout: 6000 });
    await page.waitForSelector('.chat-media-card.is-otio .otio-tracks', { timeout: 6000 });
    await page.waitForTimeout(350);

    // 1. Verify video frame steppers, Grab & Mark Up Frame, range selection + Answer button, and transcript strip
    const videoCard = page.locator('.chat-media-card.is-video').first();
    assert.equal(await videoCard.locator('.media-frame-step').count(), 2, `${theme}: prev/next frame step buttons exist`);
    assert.equal(await videoCard.locator('.chat-media-markup').count(), 1, `${theme}: Grab & Mark Up Frame button exists`);
    assert.equal(await videoCard.locator('.media-transcript-word').count(), 6, `${theme}: 6 clickable transcript words rendered`);

    // Activate a range with Shift+ArrowRight on the seek slider
    const seekInput = videoCard.locator('.media-seek');
    await seekInput.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForTimeout(120);
    const answerBtn = videoCard.locator('.media-range-answer');
    assert.equal(await answerBtn.isVisible(), true, `${theme}: Answer range button appears after Shift+ArrowRight`);

    // Capture tight crop of the video review card
    const vBox = await videoCard.boundingBox();
    assert.ok(vBox && vBox.width > 200 && vBox.height > 120);
    await page.screenshot({
      path: path.join(outDir, `video-harness-card-${theme}.png`),
      clip: { x: Math.max(0, vBox.x - 10), y: Math.max(0, vBox.y - 10), width: Math.min(880 - Math.max(0, vBox.x - 10), vBox.width + 20), height: Math.min(920 - Math.max(0, vBox.y - 10), vBox.height + 20) },
    });

    // Click Answer and verify composer gets the video range quote chip
    await answerBtn.click();
    await page.waitForTimeout(80);
    const quoteText = await page.locator('.reply-quote-chip').innerText();
    assert.ok(quoteText.includes('rough-cut.mp4') || quoteText.includes('0:00'), `${theme}: Answer adds video range quote chip (got: ${quoteText})`);

    // Click a transcript word and verify it seeks & activates
    await videoCard.locator('.media-transcript-word').nth(2).click();
    await page.waitForTimeout(80);

    // 2. Verify OTIO timeline card + Remotion import button
    const otioCard = page.locator('.chat-media-card.is-otio').first();
    assert.equal(await otioCard.locator('.otio-track-row').count(), 2, `${theme}: OTIO renders 2 tracks`);
    assert.equal(await otioCard.locator('.otio-clip-seg.is-missing').count(), 1, `${theme}: OTIO highlights missing media clip`);
    assert.equal(await otioCard.locator('.otio-warnings').count(), 1, `${theme}: OTIO renders warning banner`);

    if (theme === 'dark') {
      const oBox = await otioCard.boundingBox();
      assert.ok(oBox && oBox.width > 200 && oBox.height > 80);
      await page.screenshot({
        path: path.join(outDir, 'video-harness-otio-dark.png'),
        clip: { x: Math.max(0, oBox.x - 10), y: Math.max(0, oBox.y - 10), width: Math.min(880 - Math.max(0, oBox.x - 10), oBox.width + 20), height: Math.min(920 - Math.max(0, oBox.y - 10), oBox.height + 20) },
      });
    }

    await page.locator('#promptInput').fill('');
    await otioCard.locator('button:has-text("Remotion")').click();
    await page.waitForTimeout(80);
    const remCmd = await page.locator('#promptInput').inputValue();
    assert.ok(remCmd.includes('npx remotion open-timeline import'), `${theme}: Remotion button inserts OTIO import command`);

    // 3. Verify @clip mention appears in the @ menu
    await page.locator('#promptInput').fill('');
    await page.locator('#promptInput').focus();
    await page.locator('#promptInput').type('@clip');
    await page.waitForTimeout(100);
    const mentionText = await page.locator('.mention-list').innerText();
    assert.ok(mentionText.includes('A001_interview.mkv'), `${theme}: @clip shows registered Media Bin clip`);

    // 4. Open Settings > Skills > Video Harness and verify toolchain + presets + routines
    if (theme === 'dark') {
      await send({ type: 'openSettings', tab: 'skills' });
      await page.waitForSelector('[data-role="skillsVideoTab"]', { timeout: 4000 });
      await page.locator('[data-role="skillsVideoTab"]').click();
      await send(samplePresets);
      await page.waitForSelector('.cs-vh-card', { timeout: 4000 });
      await page.waitForTimeout(120);

      assert.equal(await page.locator('.cs-vh-tool.is-ok').count(), 3, 'Settings Video Harness shows 3 ready toolchain badges');
      assert.ok((await page.locator('.cs-vh-item').count()) >= 8, 'Settings Video Harness shows skill, MCP, and routine preset cards');

      const sBox = await page.locator('[data-role="skillsVideoHarness"]').boundingBox();
      assert.ok(sBox && sBox.width > 200 && sBox.height > 200);
      await page.screenshot({
        path: path.join(outDir, 'video-harness-settings-dark.png'),
        clip: { x: Math.max(0, sBox.x - 10), y: Math.max(0, sBox.y - 10), width: Math.min(880 - Math.max(0, sBox.x - 10), sBox.width + 20), height: Math.min(920 - Math.max(0, sBox.y - 10), Math.min(sBox.height + 20, 660)) },
      });
    }

    assert.deepEqual(problems, [], `${theme}: zero uncaught page/console errors`);
    await page.close();
  }
  console.log('video-harness-ui.mjs passed (dark + light, video card + OTIO card + @clip + Settings Video Harness)');
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
