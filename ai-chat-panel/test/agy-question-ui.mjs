import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review/question-answer', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'gemini' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    for (const width of theme === 'light' ? [900, 380] : [900]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route(`${origin}/**`, route => {
        const pathname = new URL(route.request().url()).pathname;
        const file = path.resolve(media, '.' + pathname);
        if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html.replace('<body', `<body class="${theme === 'light' ? 'vscode-light' : 'vscode-dark'}"`) });
        if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
        return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
      });
      await page.addInitScript(() => {
        window.sent = [];
        window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => ({}), setState() {} });
      });
      await page.goto(origin);
      const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);

      // 1. Live deferred AGY question -> answered -> resumed inside the SAME unbroken turn spine.
      const q1 = 'Der Standard-Bildgenerator (`gemini-3.1-flash-image`) meldet aktuell HTTP 503 für Konzepte 02, 03 und 05. Wie soll ich weitermachen?';
      const opt1 = '(Recommended) Fehlende 3 Bilder (02, 03, 05) über gflow / Google Flow erzeugen und direkt das 3-Seiten-PDF bauen';
      const event = {
        type: 'question_required',
        agent: 'gemini',
        actionId: 'step-2',
        deferred: true,
        modelId: 'gemini-4-neon-high',
        questions: [
          { question: q1, options: [{ label: opt1 }, { label: 'Auf Kapazität warten und erneut versuchen' }] },
          { question: 'Extras?', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] },
        ],
      };
      const chat = {
        id: `agy-question-${theme}-${width}`,
        messages: [
          { role: 'user', text: 'Baue alle 5 Konzeptbilder und das PDF.' },
          { role: 'assistant', text: '', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', at: new Date().toISOString() },
          { role: 'tool', event, offset: 0, done: true },
        ],
      };
      await send({ type: 'chatLoaded', chat: { id: chat.id, messages: [] } });
      await send({ type: 'userMessage', text: chat.messages[0].text, clientTurnId: 'u1' });
      await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
      await send({ type: 'thought', text: 'Initial hypothesis pointed toward standard image generation routing, but persistent capacity errors indicate fallback is needed.', agent: 'gemini' });
      await send(event);
      await send({ type: 'turn_complete', agent: 'gemini' });
      assert.equal(await page.locator('.question-card.resolved').count(), 0, 'ending the AGY turn leaves its question answerable');
      assert.equal(await page.locator('.turn.is-waiting-question').count(), 1, 'turn rail waits calmly while question is open');
      await page.locator('.question-submit').waitFor({ state: 'visible' });

      await send({ type: 'chatLoaded', chat });
      const card = page.locator('.question-card');
      await card.waitFor({ state: 'visible' });
      assert.equal(await card.locator('.question-text').count(), 2);
      await send({ type: 'setActive', modelId: 'gpt-6.1-sol-high' });
      await card.locator(`[data-label="${opt1}"]`).click();
      await card.locator('[data-label="X"]').click();
      await card.locator('[data-label="Y"]').click();
      await card.locator('.question-submit').click();

      const sent = await page.evaluate(() => window.sent);
      const settlement = sent.findLast(message => message.type === 'deferredQuestionSettled');
      assert.ok(settlement);
      assert.deepEqual(settlement.answers, { [q1]: opt1, 'Extras?': 'X, Y' });
      assert.equal(sent.filter(message => message.type === 'send' || message.type === 'queueTurn').length, 0, 'the host dispatches the answer atomically');

      // Summary row strips raw "(Recommended)" tag for cleaner reading.
      const summaryAnswer = await card.locator('.question-answer').textContent();
      assert.ok(!summaryAnswer.includes('(Recommended)'), `summary strips raw (Recommended): ${summaryAnswer}`);
      assert.match(summaryAnswer, /Fehlende 3 Bilder.*X, Y/);

      // Host dispatches the continuation turn tagged with questionAnswer: spine stays unbroken!
      await send({ type: 'userMessage', text: `${q1}\n${opt1}\n\nExtras?\nX, Y`, questionAnswer: 'step-2' });
      await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
      await send({ type: 'thought', text: 'Switching to gflow for concepts 02, 03, and 05 now.', agent: 'gemini' });
      assert.equal(await page.locator('.turn').count(), 1, 'answering a deferred question does NOT split the turn spine');
      assert.equal(await page.locator('.msg-group-user').count(), 1, 'answering a deferred question does NOT render a new user prompt bubble');
      assert.equal(await page.locator('.turn > .msg-role').count(), 1, 'no duplicate model header on the same turn');
      assert.equal(await page.locator('.turn.is-waiting-question').count(), 0, 'rail resumes flowing once answered');

      if (width === 900) {
        await page.locator('.turn').first().screenshot({ path: path.join(outDir, `spine-live-${theme}.png`) });
      }

      await send({ type: 'delta', text: 'Alles klar — ich erzeuge die fehlenden 3 Bilder über gflow und baue danach direkt das 3-Seiten-PDF.', agent: 'gemini' });
      await send({ type: 'turn_complete', agent: 'gemini' });
      assert.equal(await page.locator('.turn').count(), 1, 'completed turn remains one continuous spine');
      assert.equal(await page.locator('.question-card.resolved').count(), 1, 'Question tool card stays visible on the spine');

      // Expand the resolved Question card: clean Q&A view, no dead Send/Skip buttons.
      await card.locator('.question-summary').click();
      assert.equal(await card.evaluate(el => el.open), true);
      assert.equal(await card.locator('.question-resolved-item').count(), 2);
      assert.equal(await card.locator('.question-resolved-q code').textContent(), 'gemini-3.1-flash-image');
      assert.equal(await card.locator('.approval-actions').isVisible(), false, 'resolved Question card hides dead Send/Skip buttons');

      if (width === 900) {
        await page.locator('.turn').first().screenshot({ path: path.join(outDir, `spine-expanded-${theme}.png`) });
      } else {
        await page.locator('.turn').first().screenshot({ path: path.join(outDir, `spine-narrow-${width}.png`) });
      }

      // 2. Reload check: both tagged questionAnswer AND legacy saved chats (no questionAnswer flag) keep one unbroken spine.
      event.settled = settlement.settled;
      const legacyReloadChat = {
        id: `agy-legacy-${theme}-${width}`,
        messages: [
          { role: 'user', text: 'Baue alle 5 Konzeptbilder und das PDF.', at: '2026-12-07T09:00:00Z' },
          { role: 'assistant', text: '', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', at: '2026-12-07T09:00:10Z' },
          { role: 'tool', event, offset: 0, done: true },
          // Legacy saved answer message (no questionAnswer property)
          { role: 'user', text: `${q1}\n${opt1}\n\nExtras?\nX, Y`, at: '2026-12-07T09:00:25Z' },
          { role: 'assistant', text: 'Erledigt — alle 3 fehlenden Bilder wurden erzeugt und im PDF eingebunden.', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', at: '2026-12-07T09:00:50Z' },
          // Real follow-up user turn must start a new .turn with aligned user index 2.
          { role: 'user', text: 'Perfekt, exportiere jetzt die Druckversion.', at: '2026-12-07T09:01:00Z' },
          { role: 'assistant', text: 'Druckversion gespeichert.', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', at: '2026-12-07T09:01:10Z' },
        ],
      };
      await send({ type: 'chatLoaded', chat: legacyReloadChat });
      assert.equal(await page.locator('.turn').count(), 2, 'legacy saved question answer merges into the first turn, while real follow-up starts turn 2');
      assert.equal(await page.locator('.msg-group-user').count(), 2, 'no duplicate user bubble for legacy saved question answer');
      assert.equal(await page.locator('.msg-group-user').nth(1).getAttribute('data-user-index'), '2', 'user revert indices stay aligned with chat.messages');
      assert.equal(await page.locator('.question-card.resolved').count(), 1, 'resolved card survives reload');
      await page.locator('.question-card.resolved .question-summary').click();
      assert.equal(await page.locator('.question-card.resolved .question-resolved-a').first().textContent(), 'Fehlende 3 Bilder (02, 03, 05) über gflow / Google Flow erzeugen und direkt das 3-Seiten-PDF bauen');

      assert.deepEqual(errors, [], `No runtime errors (${theme} ${width}px)`);
      await page.close();
    }
  }
  console.log('AGY question UI: unbroken spine (live + legacy reload), integrated Q&A card, light/dark & 900/380px passed.');
} finally { await browser.close(); }
