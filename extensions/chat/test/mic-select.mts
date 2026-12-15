import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture.ts').seedModels();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension.ts');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const shotDir = fileURLToPath(new URL('../../../out/screenshots/', import.meta.url));
fs.mkdirSync(shotDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${origin}/**`, route => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.audioPlayStarts = 0;
    window.audioPlayStops = 0;
    window.audioSuspends = 0;
    window.AudioContext = class FakeAudioContext {
      constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
      resume() { this.state = 'running'; return Promise.resolve(); }
      suspend() { this.state = 'suspended'; window.audioSuspends++; return Promise.resolve(); }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBuffer(_ch, len, sr) {
        const data = new Float32Array(len);
        return { duration: len / sr, getChannelData: () => data };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null,
          connect() {},
          start() { window.audioPlayStarts++; },
          stop() { window.audioPlayStops++; },
        };
      }
    };
    window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => ({}), setState() {} });
  });
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
  const groq = { source: 'account', masked: 'gsk_…abcd', limits: {}, today: { calls: 3 } };
  const voice = { hotkey: 'Ctrl+Alt+Space', mode: 'toggle', sounds: true, micDevice: '', hotkeyActive: true, supported: true, groq };
  await send({ type: 'openSettings', tab: 'voice' });
  await send({ type: 'fleet', models: [], clis: {}, services: { voice } });
  const pauseMedia = page.getByRole('switch', { name: 'Pause background media', exact: true });
  assert.equal(await pauseMedia.getAttribute('aria-checked'), 'true', 'media pause defaults to on');
  await pauseMedia.click();
  assert.equal(await pauseMedia.getAttribute('aria-checked'), 'false');
  assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'setVoicePauseMedia')), [{ type: 'setVoicePauseMedia', enabled: false }]);
  await send({ type: 'voice', voice: { ...voice, pauseMedia: false } });
  assert.equal(await pauseMedia.getAttribute('aria-checked'), 'false', 'saved setting survives refresh');
  await pauseMedia.click();
  assert.equal(await pauseMedia.getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => window.sent.some(m => m.type === 'requestMicDevices')), true, 'the voice tab asks for devices');
  await send({ type: 'micDevices', devices: ['Microphone (Yeti Stereo)', 'Headset (WH-1000XM5 Hands-Free)'], automatic: 'Microphone (Yeti Stereo)' });
  const root = page.locator('[data-role="micSelect"]');
  const trigger = root.locator('.cs-dd-trigger');
  const options = root.locator('.cs-dd-option');
  const testBtn = page.locator('[data-role="micTestBtn"]');
  const testPanel = page.locator('[data-role="micTestPanel"]');
  const testStatus = page.locator('[data-role="micTestStatus"]');
  assert.equal(await trigger.innerText(), 'Automatic (Microphone (Yeti Stereo))', 'Automatic names the microphone Windows picked');
  assert.equal(await testBtn.innerText(), 'Test mic');
  assert.equal(await testPanel.isVisible(), false, 'mic test panel stays hidden when idle');

  // Test mic loopback flow: click -> starting -> running -> live PCM chunks -> switch mic restarts -> stop.
  await testBtn.click();
  assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'startMicTest')), [{ type: 'startMicTest', device: '' }]);
  assert.equal(await testBtn.innerText(), 'Starting…');
  await send({ type: 'micTestState', state: 'running', device: 'Microphone (Yeti Stereo)' });
  assert.equal(await testBtn.innerText(), 'Stop test');
  assert.equal(await testBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await testPanel.isVisible(), true);
  assert.match(await testStatus.innerText(), /Listening on Microphone \(Yeti Stereo\)/);
  const samplePcm = Buffer.alloc(1280, 0x20).toString('base64');
  await send({ type: 'micTestChunk', pcm: samplePcm, level: 0.64, sampleRate: 16000 });
  assert.equal(await page.evaluate(() => window.audioPlayStarts), 1, 'PCM loopback chunk scheduled on Web Audio');
  // Tightly cropped screenshot of the Recording card while live testing.
  const recordingCard = page.locator('.cs-mic-row').locator('xpath=ancestor::section[1]');
  await recordingCard.screenshot({ path: path.join(shotDir, 'mic-test-active-dark.png'), animations: 'disabled' });
  // Switching microphones while testing restarts the test on the newly selected mic.
  await trigger.click();
  await options.nth(2).click();
  assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'startMicTest').at(-1)), { type: 'startMicTest', device: 'Headset (WH-1000XM5 Hands-Free)' });
  await send({ type: 'micTestState', state: 'running', device: 'Headset (WH-1000XM5 Hands-Free)' });
  await testBtn.click();
  assert.equal(await testBtn.innerText(), 'Test mic');
  assert.equal(await testPanel.isVisible(), false);
  assert.equal(await page.evaluate(() => window.sent.some(m => m.type === 'stopMicTest')), true);
  assert.ok(await page.evaluate(() => window.audioSuspends >= 1), 'stopping mic test suspends AudioContext to release OS audio stream');
  // Error state shows clearly without a live meter bar.
  await send({ type: 'micTestState', state: 'error', error: 'Could not open microphone: device busy' });
  assert.equal(await testPanel.isVisible(), true);
  assert.equal(await page.locator('[data-role="micTestMeterTrack"]').isVisible(), false);
  assert.match(await testStatus.innerText(), /device busy/);
  await send({ type: 'micTestState', state: 'idle', reason: 'stopped' });

  // Reset to Automatic and continue dropdown keyboard/disconnect assertions.
  await trigger.click();
  await options.nth(0).click();
  await trigger.click();
  assert.deepEqual(await options.allInnerTexts(), ['Automatic (Microphone (Yeti Stereo))', 'Microphone (Yeti Stereo)', 'Headset (WH-1000XM5 Hands-Free)']);
  assert.equal(await root.locator('.cs-dd-menu').isVisible(), true);
  await page.screenshot({ path: process.env.SHOT || path.join(shotDir, 'mic-select.png') });
  await options.nth(1).click();
  assert.equal(await root.locator('.cs-dd-menu').isVisible(), false);
  assert.equal(await trigger.innerText(), 'Microphone (Yeti Stereo)');
  assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'setVoiceMic').at(-1)), { type: 'setVoiceMic', device: 'Microphone (Yeti Stereo)' });
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await trigger.innerText(), 'Headset (WH-1000XM5 Hands-Free)');
  await trigger.click();
  await page.keyboard.press('Escape');
  assert.equal(await root.locator('.cs-dd-menu').isVisible(), false);
  await send({ type: 'voice', voice: { ...voice, micDevice: 'Old USB Mic' } });
  assert.equal(await trigger.innerText(), 'Old USB Mic (not connected)');
  assert.match(await page.locator('[data-role="micDesc"]').innerText(), /not connected/);
  await send({ type: 'micDevices', devices: [] });
  await send({ type: 'voice', voice });
  assert.match(await page.locator('[data-role="micDesc"]').innerText(), /No microphone found/);
  assert.equal(await testBtn.isDisabled(), true, 'Test mic disables when no microphone is available');
  assert.deepEqual(errors, []);
  console.log('mic select ok');
} finally { await browser.close(); }
