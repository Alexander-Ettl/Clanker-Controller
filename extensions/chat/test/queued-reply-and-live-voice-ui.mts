// Verifies (1) right-clicking a queued prompt -> Answer -> referencing it in the next queued prompt,
// and (2) Direct live transcription mode in Settings > Voice and live composer streaming.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.UI_REVIEW_OUT || '';
if (out) fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 700, height: 760, scale: 2 });
  const send = (data: object) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const posted = () => page.evaluate(() => ((window as any).sent || []) as any[]);

  await send({
    type: 'chatLoaded',
    chat: {
      id: 'queued-reply-test',
      modelId: 'gemini-4-neon-high',
      messages: [{ role: 'user', text: 'Inspect voice latency.' }],
    },
    running: { agentId: 'gemini', startedAt: Date.now() - 8000 },
  });

  await send({
    type: 'turnQueue',
    chatId: 'queued-reply-test',
    paused: false,
    turns: [
      {
        id: 'prompt-a-1',
        text: 'Hey, do this research on streaming speech-to-text models.',
        promptTitle: 'Research STT Models',
        modelId: 'gemini-4-neon-high',
        queued: true,
        files: [],
      },
      {
        id: 'prompt-c-2',
        text: 'Update the changelog afterwards.',
        promptTitle: 'Update Changelog',
        modelId: 'gemini-4-neon-high',
        queued: true,
        files: [],
      },
    ],
  });

  // 1. Right-click queued prompt A and click "Answer"
  const firstRow = page.locator('.turn-queue-item[data-queue-key="turn:prompt-a-1"]');
  await firstRow.waitFor({ state: 'visible' });
  await firstRow.click({ button: 'right' });

  const answerItem = page.locator('.image-context-menu button', { hasText: 'Answer' });
  await answerItem.waitFor({ state: 'visible' });
  await answerItem.click();

  const quoteChip = page.locator('.reply-strip .reply-quote-chip.is-queued');
  await quoteChip.waitFor({ state: 'visible' });
  assert.match((await quoteChip.textContent()) || '', /Queued prompt/);
  assert.match((await quoteChip.textContent()) || '', /Research STT Models/);

  await page.locator('#promptInput').fill('Now build whatever you found.');

  if (out) {
    const composeRow = page.locator('.compose-row');
    const box = (await composeRow.boundingBox())!;
    await page.screenshot({
      path: path.join(out, 'queued-prompt-answer.png'),
      clip: { x: Math.max(0, box.x - 6), y: Math.max(0, box.y - 6), width: Math.min(700 - Math.max(0, box.x - 6), box.width + 12), height: box.height + 12 },
    });
  }

  // Click the quote chip to verify jump-to-queued-row pulse
  await quoteChip.click();
  await page.waitForFunction(() => document.querySelector('.turn-queue-item[data-queue-key="turn:prompt-a-1"]')?.classList.contains('quote-jump-target'));

  // Submit Prompt B into the queue and verify `#queued-turn-prompt-a-1` is preserved in queueTurn payload
  await page.locator('#promptInput').press('Enter');
  await page.waitForFunction(() => (document.querySelector('#promptInput') as HTMLTextAreaElement)?.value === '');
  const queuedCall = (await posted()).find((m: any) => m.type === 'queueTurn');
  assert.ok(queuedCall, 'expected queueTurn message');
  assert.match(queuedCall.turn.text, /^> \[Queued: Research STT Models\]\(#queued-turn-prompt-a-1\)/);
  assert.match(queuedCall.turn.text, /Now build whatever you found\./);

  // 2. Test direct live transcription streaming inside the composer
  await send({
    type: 'voice',
    voice: {
      provider: 'groq',
      groqModel: 'whisper-large-v3-turbo',
      cloudflareModel: '@cf/deepgram/nova-3',
      transcriptionMode: 'live',
      cloudflareConnected: true,
      sounds: true,
      pauseMedia: true,
      hotkey: '',
      mode: 'toggle',
      micDevice: '',
      platform: 'linux',
      groq: { source: '' },
    },
  });

  await send({ type: 'micState', state: 'recording', device: 'Test Mic', live: true, cue: false });
  await send({ type: 'micVolume', level: 0.72 });
  await send({ type: 'voiceLiveDelta', committed: 'Build the live transcription mode.', interim: 'Make it super responsive', state: 'streaming' });

  const liveVal = await page.locator('#promptInput').inputValue();
  assert.equal(liveVal, 'Build the live transcription mode. Make it super responsive');
  // No bottom "Live · ..." status bar; interim text renders muted gray inline inside .typing-mirror and waves live in the mic pill.
  assert.equal(await page.locator('#composerVoiceOverlay').isVisible(), false, 'voice overlay must stay hidden in live mode');
  assert.equal(await page.locator('.composer').evaluate((el) => el.classList.contains('has-voice-row')), false, 'no extra voice row under live text');
  const interimText = (await page.locator('.typing-voice-interim').textContent()) || '';
  assert.equal(interimText, 'Make it super responsive', 'only the newest interim portion is grayed out');
  assert.equal(await page.locator('#micBtn .mic-live-waves').isVisible(), true, 'live waveform bars appear inside the recording mic pill');
  assert.equal(await page.locator('#micBtn > svg').isVisible(), false, 'mic icon hides while live waves are showing');
  assert.equal(await page.locator('#micBtn .mic-wave-bar').count(), 9);
  for (const level of [0.5, 0.9, 0.35, 0.8, 0.45, 0.95, 0.7]) {
    await send({ type: 'micVolume', level });
    await page.waitForTimeout(60);
  }
  const centreScale = await page.locator('#micBtn .mic-wave-bar').nth(4).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).d);
  assert.ok(centreScale > 0.4, `the waves follow the voice level (got ${centreScale})`);

  if (out) {
    const composer = page.locator('.composer');
    const box = (await composer.boundingBox())!;
    await page.screenshot({
      path: path.join(out, 'live-voice-streaming.png'),
      clip: { x: Math.max(0, box.x - 6), y: Math.max(0, box.y - 6), width: Math.min(700 - Math.max(0, box.x - 6), box.width + 12), height: box.height + 12 },
    });
  }

  // Committing the same words changes no text, only their colour.
  await send({ type: 'voiceLiveDelta', committed: 'Build the live transcription mode. Make it super responsive', interim: '', state: 'committed' });
  assert.equal(await page.locator('.typing-voice-interim').count(), 0, 'committed words lose the gray');
  await send({ type: 'voiceLiveDelta', committed: 'Build the live transcription mode.', interim: 'Make it super responsive', state: 'streaming' });
  await send({ type: 'voiceLiveComplete', text: 'Build the live transcription mode. Make it super responsive.' });
  await send({ type: 'micState', state: 'idle' });
  assert.equal(await page.locator('#promptInput').inputValue(), 'Build the live transcription mode. Make it super responsive.');
  assert.equal(await page.locator('.typing-voice-interim').count(), 0, 'interim gray span clears once committed/completed');
  assert.equal(await page.locator('#micBtn .mic-live-waves').isVisible(), false, 'mic pill collapses back to circle when idle');
  assert.equal(await page.locator('#micBtn > svg').isVisible(), true, 'mic icon returns when recording ends');

  // 3. Test right-clicking the mic button toggles dictation mode
  await page.locator('#micBtn').click({ button: 'right' });
  const fmtOption = page.locator('.image-context-menu button', { hasText: 'Format with LLM' });
  await fmtOption.waitFor({ state: 'visible' });
  await fmtOption.click();
  assert.ok((await posted()).some((m: any) => m.type === 'setVoiceTranscriptionMode' && m.mode === 'formatted'));

  // 4. Open Settings > Voice and verify Dictation mode & Cloudflare Nova-3 controls
  await send({ type: 'openSettings', tab: 'voice' });
  await page.waitForSelector('.cs-tab[data-tab="voice"]', { state: 'visible', timeout: 8000 });
  await page.locator('.cs-tab[data-tab="voice"]').click();
  await send({
    type: 'voice',
    voice: {
      provider: 'cloudflare',
      groqModel: 'whisper-large-v3-turbo',
      cloudflareModel: '@cf/deepgram/nova-3',
      transcriptionMode: 'live',
      cloudflareConnected: true,
      sounds: true,
      pauseMedia: true,
      hotkey: '',
      mode: 'toggle',
      micDevice: '',
      platform: 'linux',
      groq: { source: '' },
    },
  });

  const livePill = page.locator('.delivery-pill[data-delivery="live"]');
  await livePill.waitFor({ state: 'visible' });
  assert.ok(await livePill.evaluate((el) => el.classList.contains('active')));
  const cfSelect = page.locator('[data-role="voiceCloudflareModel"]');
  await cfSelect.waitFor({ state: 'visible' });
  assert.equal(await cfSelect.inputValue(), '@cf/deepgram/nova-3');

  if (out) {
    await page.waitForTimeout(150);
    const card = page.locator('[data-role="voiceEngine"]');
    await card.scrollIntoViewIfNeeded();
    const box = (await card.boundingBox())!;
    await page.screenshot({
      path: path.join(out, 'voice-settings-live.png'),
      clip: { x: Math.max(0, box.x - 6), y: Math.max(0, box.y - 6), width: Math.min(700 - Math.max(0, box.x - 6), box.width + 12), height: Math.min(760 - Math.max(0, box.y - 6), box.height + 12) },
    });
  }

  assert.equal(problems.length, 0, `unexpected console/page errors: ${JSON.stringify(problems)}`);
  console.log('queued-reply-and-live-voice-ui: PASS');
} finally {
  await browser.close();
}
