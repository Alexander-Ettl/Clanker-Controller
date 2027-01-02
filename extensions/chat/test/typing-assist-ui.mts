import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = path.resolve(process.argv[2] || 'out/ui-review/typing-assist');
const { LOCAL_TYPING_MODELS } = createRequire(import.meta.url)('../lib/local-decision.ts');
await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [width, light] of [[680, false], [350, true]]) {
    const { page, problems } = await openChat(browser, { width, height: 640 });
    const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    if (light) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f7f7f7');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#202020');
      });
    }
    await send({ type: 'chatLoaded', chat: { id: 'typing-test', modelId: 'auto', messages: [] } });
    await send({ type: 'project', chatId: 'typing-test', project: { id: 'clanker', name: 'Clanker' }, projects: [{ id: 'clanker', name: 'Clanker' }] });
    await send({ type: 'typingPrefs', prefs: { spelling: true, prediction: 'both', model: 'off', fallback: 'off', grammar: false, grammarLanguage: 'auto' } });
    const input = page.locator('#promptInput');
    const text = 'Fix the grammer in the comp';
    await input.fill(text);
    const request = await page.waitForFunction(text => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === text), text).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: request.id, target: { start: text.length - 4, prefix: 'comp' },
      completions: ['composer', 'component'], spelling: [{ start: 8, end: 15, word: 'grammer' }] });
    await page.locator('.typing-ghost').waitFor();
    assert.equal(await page.locator('.typing-spell').innerText(), 'grammer');
    if (!light) await page.locator('.composer').screenshot({ path: path.join(out, 'suggestions.png'), animations: 'disabled' });

    // Real-time persistence: typing more characters must NEVER wipe existing underlines while waiting for the next check.
    await input.focus();
    await input.evaluate(el => { el.setSelectionRange(el.value.length, el.value.length); });
    for (const ch of ['o', 's', 'e', 'r', ' ']) {
      await input.press(ch === ' ' ? 'Space' : ch);
      assert.equal(await page.locator('.typing-spell').innerText(), 'grammer', `underline disappeared while typing "${ch}"`);
    }
    await input.evaluate(el => { el.setSelectionRange(0, 0); });
    await input.type('Now ', { delay: 10 });
    assert.equal(await page.locator('.typing-spell').innerText(), 'grammer', 'underline stayed attached after inserting prefix text');
    await input.fill('Fix the grammer ');
    const boundaryReq = await page.waitForFunction(() => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === 'Fix the grammer '), null, { timeout: 250 }).then(handle => handle.jsonValue());
    await input.evaluate(el => { el.setSelectionRange(el.value.length, el.value.length); });
    await input.type('fast', { delay: 5 });
    await send({ type: 'typingResult', id: boundaryReq.id, spelling: [{ start: 8, end: 15, word: 'grammer' }] });
    assert.equal(await page.locator('.typing-spell').innerText(), 'grammer', 'in-flight spelling result rebases and shows while still typing');

    await input.fill(text);
    const restoreReq = await page.waitForFunction(({ text, id }) => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === text && msg.id !== id), { text, id: request.id }).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: restoreReq.id, target: { start: text.length - 4, prefix: 'comp' },
      completions: ['composer', 'component'], spelling: [{ start: 8, end: 15, word: 'grammer' }] });
    await page.locator('.typing-ghost').waitFor();

    await input.press('Tab');
    assert.equal(await input.inputValue(), 'Fix the grammer in the composer ');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), text);
    const fresh = await page.waitForFunction(({ text, id }) => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === text && msg.id !== id), restoreReq).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: fresh.id, spelling: [{ start: 8, end: 15, word: 'grammer' }] });

    const markBox = await page.locator('.typing-spell').boundingBox();
    assert(markBox, 'misspelled mark is visible');
    await page.mouse.click(markBox.x + markBox.width * 0.5, markBox.y + markBox.height * 0.5);
    const clickAsk = await page.waitForFunction(() => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.suggest === 'grammer')).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: clickAsk.id, suggestions: ['grammar', 'grammars'] });
    const popup = page.getByRole('group', { name: 'Text corrections' });
    await popup.getByRole('button', { name: 'grammar', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'promptInput', 'clicking a misspelled word must not steal focus from the textarea');
    const caretBefore = await input.evaluate(el => el.selectionStart);
    await input.press('ArrowLeft');
    const caretAfterLeft = await input.evaluate(el => el.selectionStart);
    assert.equal(caretAfterLeft, caretBefore - 1, 'ArrowLeft moves the text cursor instead of navigating the popup');
    await input.press('ArrowRight');
    const caretAfterRight = await input.evaluate(el => el.selectionStart);
    assert.equal(caretAfterRight, caretBefore, 'ArrowRight moves the text cursor instead of navigating the popup');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'promptInput', 'focus remains in textarea after arrow adjustments');
    await input.press('Control+.');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'grammar', 'Ctrl+. enters popup keyboard navigation');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'grammars', 'ArrowRight navigates inside popup after explicit keyboard entry');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'promptInput', 'Escape returns focus to textarea');
    assert.equal(await popup.isVisible(), false, 'Escape closes the popup');

    await page.mouse.click(markBox.x + markBox.width * 0.5, markBox.y + markBox.height * 0.5);
    const clickAsk2 = await page.waitForFunction(prevId => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.suggest === 'grammer' && msg.id !== prevId), clickAsk.id).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: clickAsk2.id, suggestions: ['grammar', 'grammars'] });
    await popup.getByRole('button', { name: 'grammar', exact: true }).waitFor();
    for (let i = 0; i < 10; i++) await input.press('ArrowLeft');
    assert.equal(await popup.isVisible(), false, 'leaving the misspelled word with arrow keys closes the passive popup');

    await input.press('Control+.');
    const ask = await page.waitForFunction(prevId => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.suggest === 'grammer' && msg.id !== prevId), clickAsk2.id).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: ask.id, suggestions: ['grammar', 'grammars'] });
    await popup.getByRole('button', { name: 'grammar', exact: true }).waitFor();
    assert(await popup.getByRole('button', { name: 'Add to Clanker' }).isVisible());
    if (light) {
      const pop = await popup.boundingBox();
      const composer = await page.locator('.composer').boundingBox();
      const top = Math.floor(pop.y);
      await page.screenshot({ path: path.join(out, 'correction.png'), animations: 'disabled', clip: {
        x: Math.floor(composer.x), y: top, width: Math.floor(composer.width), height: Math.ceil(composer.y + composer.height - top),
      } });
    }
    await popup.getByRole('button', { name: 'grammar', exact: true }).click();
    assert.equal(await input.inputValue(), 'Fix the grammar in the comp');
    await input.press('Control+z');
    assert.equal(await input.inputValue(), text);

    await send({ type: 'typingPrefs', prefs: { prediction: 'ghost' } });
    const phrase = 'Fix the sidebar ';
    await input.fill(phrase);
    const next = await page.waitForFunction(text => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === text), phrase).then(handle => handle.jsonValue());
    await send({ type: 'typingResult', id: next.id, target: { start: phrase.length, prefix: '' }, completions: ['folder layout'] });
    const ghost = page.locator('.typing-ghost');
    await ghost.waitFor();
    assert.equal(await ghost.innerText(), 'folder layout');
    assert.deepEqual(await page.evaluate(() => {
      const node = document.querySelector('.typing-ghost');
      const style = node ? getComputedStyle(node) : null;
      return {
        italic: style?.fontStyle === 'italic',
        distinctColor: Boolean(style && style.color !== getComputedStyle(document.querySelector('#promptInput')).color),
      };
    }), { italic: true, distinctColor: true });
    assert.equal(await input.inputValue(), phrase);
    const box = await page.locator('.composer').boundingBox();
    await page.screenshot({ path: path.join(out, `ghost-${light ? 'light' : 'dark'}.png`), animations: 'disabled', clip: {
      x: Math.floor(box.x), y: Math.floor(box.y), width: Math.min(Math.floor(box.width), 370), height: 41,
    } });
    await input.press('Escape');
    assert.equal(await ghost.count(), 0);
    assert.equal(await input.inputValue(), phrase);
    if (!light) {
      // LanguageTool unavailability stays quiet in the UI (logged in the background only, never pops a user toast).
      await send({ type: 'typingPrefs', prefs: { spelling: false, prediction: 'off', grammar: true, grammarLanguage: 'auto' } });
      await input.fill('First sentence.');
      const first = await page.waitForFunction(() => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === 'First sentence.')).then(handle => handle.jsonValue());
      await send({ type: 'typingResult', id: first.id, grammar: [], grammarError: 'LanguageTool is unavailable on 127.0.0.1:8081.' });
      await page.waitForTimeout(80);
      assert.equal(await page.locator('.toast').count(), 0, 'grammar unavailability should not show an end-user toast');
      await input.fill('');
      await input.fill('Second sentence.');
      const second = await page.waitForFunction(() => window.sent.findLast(msg => msg.type === 'typingCheck' && msg.text === 'Second sentence.')).then(handle => handle.jsonValue());
      await send({ type: 'typingResult', id: second.id, grammar: [], grammarError: 'LanguageTool is unavailable on 127.0.0.1:8081.' });
      await page.waitForTimeout(60);
      assert.equal(await page.locator('.toast').count(), 0, 'repeated grammar unavailability should remain silent');

      await page.evaluate(() => window.CLANKER_OPEN_SETTINGS('typing'));
      const toggle = page.locator('[data-role="typingSuggestions"]');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
      assert(await page.evaluate(() => window.sent.some(msg => msg.type === 'typingPreference' && msg.key === 'suggestions' && msg.value === true)));
      const style = page.locator('[data-role="typingPrediction"]');
      await style.selectOption('ghost');
      assert(await page.evaluate(() => window.sent.some(msg => msg.type === 'typingPreference' && msg.key === 'prediction' && msg.value === 'ghost')));
      const picker = page.locator('[data-role="typingModel"]');
      const modelPrefs = (model, ready = false) => send({
        type: 'typingPrefs', prefs: { suggestions: true, prediction: 'ghost', model, fallback: 'off' },
        local: { models: LOCAL_TYPING_MODELS, ready },
      });
      await modelPrefs('off');
      assert.deepEqual(await picker.locator('option').evaluateAll(opts => opts.map(o => o.value)), ['off', ...LOCAL_TYPING_MODELS.map(m => m.id)]);
      await picker.selectOption('qwen3.5-9b');
      assert(await page.evaluate(() => window.sent.some(msg => msg.type === 'typingPreference' && msg.key === 'model' && msg.value === 'qwen3.5-9b')));
      await modelPrefs('qwen3.5-9b');
      assert.match(await page.locator('[data-role="typingModelHint"]').innerText(), /8 GB/);
      await page.locator('[data-role="typingInstall"]').click();
      assert(await page.evaluate(() => window.sent.some(msg => msg.type === 'typingInstall')));
      await modelPrefs('qwen3.5-4b', true);
      assert.equal(await picker.inputValue(), 'qwen3.5-4b');
      assert.equal(await page.locator('[data-role="typingInstall"]').isVisible(), false);
      await page.locator('.cs-phrase-row').screenshot({ path: path.join(out, 'phrase-model.png'), animations: 'disabled' });
      // Toggling master switch off keeps configured style/model/fallback intact
      await send({ type: 'typingPrefs', prefs: { spelling: false, suggestions: false, prediction: 'both', model: 'qwen3-0.6b', fallback: 'groq', grammar: false, grammarLanguage: 'auto' } });
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      assert.equal(await style.inputValue(), 'both');
      assert.equal(await page.locator('[data-role="typingModel"]').inputValue(), 'qwen3-0.6b');
      assert.equal(await page.locator('[data-role="typingFallback"]').inputValue(), 'groq');
    }
    assert.deepEqual(problems.filter(problem => problem.kind === 'page-error'), []);
    await page.close();
  }
} finally { await browser.close(); }
