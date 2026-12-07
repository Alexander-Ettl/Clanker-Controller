// The Voice settings pane on Linux, where the hotkey card carries the most state: no empty boxes may show, the typing
// options live in their own Typing tab, and the hotkey card renders cleanly in dark and light at wide and narrow widths.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = path.resolve(process.argv[2] || 'out/ui-review/voice-settings');
await fs.mkdir(out, { recursive: true });
const voice = {
  platform: 'linux', hotkey: 'F9', mode: 'toggle', sounds: true, pauseMedia: true, micDevice: '', hotkeyActive: false, supported: false,
  layers: { editor: { enabled: true }, socket: { listening: true, scriptPath: '/home/user/.clanker/clanker-dictate' }, portal: { state: 'idle' } },
  groq: { source: 'account', masked: 'gsk_…abcd', limits: {}, today: { calls: 3 } },
};
const browser = await chromium.launch();
try {
  for (const [width, light] of [[760, false], [760, true], [380, false]]) {
    const { page, problems } = await openChat(browser, { width, height: 1100 });
    const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    if (light) {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f7f7f7');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#202020');
      });
    }
    await page.evaluate(() => window.CLANKER_OPEN_SETTINGS('voice'));
    await send({ type: 'fleet', models: [], clis: {}, services: { voice } });
    await send({ type: 'voice', voice });
    const pane = page.locator('[data-pane="voice"]');
    await pane.waitFor();
    // Hidden diagnostics must not leave empty bordered boxes behind.
    for (const role of ['hotkeyProbe', 'hotkeyConflicts']) assert.equal(await pane.locator(`[data-role="${role}"]`).isVisible(), false, `${role} stays hidden while empty`);
    assert.equal(await pane.locator('[data-role="typingPrediction"]').count(), 0, 'typing options left the Voice pane');
    const card = pane.locator('.cs-hotkey-card');
    const tag = light ? 'light' : 'dark';
    await card.screenshot({ path: path.join(out, `hotkey-${tag}-${width}.png`), animations: 'disabled' });
    if (width === 760 && !light) await pane.screenshot({ path: path.join(out, 'voice-pane-dark.png'), animations: 'disabled' });

    await page.evaluate(() => window.CLANKER_OPEN_SETTINGS('typing'));
    await send({ type: 'typingPrefs', prefs: { spelling: true, prediction: 'both', model: 'qwen3-0.6b', fallback: 'off', grammar: true, grammarLanguage: 'auto' }, local: { ready: false } });
    const typing = page.locator('[data-pane="typing"]');
    await typing.waitFor();
    const spelling = typing.getByRole('switch', { name: 'Spelling', exact: true });
    assert.equal(await spelling.getAttribute('aria-checked'), 'true');
    await spelling.click();
    assert(await page.evaluate(() => window.sent.some(m => m.type === 'typingPreference' && m.key === 'spelling' && m.value === false)), 'switch saves the preference');
    assert.equal(await spelling.getAttribute('aria-checked'), 'false');
    assert(await typing.locator('[data-role="typingLanguageRow"]').isVisible(), 'grammar language shows while grammar is on');
    await typing.screenshot({ path: path.join(out, `typing-${tag}-${width}.png`), animations: 'disabled' });
    assert.deepEqual(problems.filter(p => p.kind === 'page-error'), []);
    await page.close();
  }
} finally { await browser.close(); }
console.log('voice-settings-layout: ok');
