// Verifies Settings > Voice hotkey capture refusal, real conflict diagnostics, live probe hits, and Linux portal/script fallback UI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('ai-chat-panel/out/ui-review/voice-hotkey');
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });

try {
  for (const [width, theme] of [[780, 'dark'], [380, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 860, theme });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);

    await send({ type: 'openSettings', tab: 'voice' });
    await send({
      type: 'voice',
      voice: {
        platform: 'linux',
        hotkey: 'Ctrl+Alt+Space',
        mode: 'toggle',
        sounds: true,
        pauseMedia: true,
        supported: false,
        hotkeyActive: false,
        layers: {
          editor: { enabled: true, key: 'F9' },
          windows: { available: false, active: false },
          portal: { state: 'idle', trigger: '', release: 'unknown', reason: null, portalVersion: 2 },
          socket: { listening: true, scriptPath: '/home/alex/.clanker/clanker-dictate' },
        },
        conflicts: {
          chord: 'ctrl+alt+space',
          conflicts: [
            { category: 'desktop-global', severity: 'warn', label: 'Claude · Claude shortcut: Ctrl+Alt+Space', scope: 'KDE global shortcut', source: 'KDE' },
            { category: 'editor-always', severity: 'warn', label: 'Quick Suggest', scope: 'anywhere in editor', source: 'Extension' },
            { category: 'editor-scoped', severity: 'info', label: 'Trigger Suggest', scope: 'while typing in an editor', source: 'VS Code default' },
            { category: 'editor-scoped', severity: 'info', label: 'Extra Binding', scope: 'when terminalFocus', source: 'keybindings.json' },
          ],
          uncheckedSources: ['Other VS Code profiles were not checked.'],
        },
        provider: 'groq',
        groqModel: 'whisper-large-v3-turbo',
        groq: { configured: true },
      },
    });
    await page.waitForTimeout(150);

    const card = page.locator('[data-pane="voice"] .cs-card').first();
    assert.equal(await card.locator('[data-role="hotkeyBtn"]').isVisible(), true, 'hotkey button visible on Linux');
    assert.equal(await card.locator('[data-role="hotkeyBtn"]').textContent(), 'Ctrl+Alt+Space');
    assert.match(await card.locator('[data-role="hotkeyLayer"]').textContent(), /In-editor \+ KDE\/GNOME script/);
    assert.equal(await card.locator('.cs-conflict-row').count(), 3, 'caps visible conflicts to 3 initially');
    assert.match(await card.locator('.cs-conflict-more').textContent(), /Show 1 more/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no horizontal overflow at ${width}`);
    const linuxOverflow = await page.evaluate(() => {
      const box = document.querySelector('[data-role="hotkeyLinux"]');
      if (!box || box.hidden) return false;
      const boxR = box.getBoundingClientRect().right;
      return [...box.querySelectorAll('button')].some((b) => !b.hidden && b.getBoundingClientRect().right > boxR + 1);
    });
    assert.equal(linuxOverflow, false, `no button overflow inside hotkeyLinux at ${width}`);

    // Test probe mode renders live delivery chips.
    await card.locator('[data-role="hotkeyTest"]').click();
    await send({ type: 'hotkeyProbeHit', source: 'portal', phase: 'down' });
    await send({ type: 'hotkeyProbeHit', source: 'portal', phase: 'up' });
    await page.waitForTimeout(100);
    assert.match(await card.locator('[data-role="hotkeyProbe"]').textContent(), /Desktop portal ✓ \(hold works\)/);
    await card.screenshot({ path: path.join(outDir, `voice-hotkey-${theme}-${width}.png`) });

    // Refused bare key shows clear reason instead of silently rejecting.
    await card.locator('[data-role="hotkeyBtn"]').click();
    await page.keyboard.press('KeyA');
    await page.waitForTimeout(80);
    assert.match(await card.locator('[data-role="hotkeyStatus"]').textContent(), /A alone would fire while typing/);

    assert.deepEqual(problems.filter((p) => !/favicon/i.test(String(p))), [], 'no console errors');
    await page.close();
  }
  console.log('voice-hotkey-ui ok');
} finally {
  await browser.close();
}
