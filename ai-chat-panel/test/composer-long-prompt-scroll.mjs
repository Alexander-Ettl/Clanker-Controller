// Verifies long-prompt composer sizing, 0ms shared-scrollport alignment of spelling/grammar highlights,
// and chronological ordering guards when prepending earlier history pages.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = path.resolve(process.argv[2] || 'out/ui-review/composer-long-prompt');
await fs.mkdir(out, { recursive: true });

const LONG_PROMPT = [
  'We are starting Clanker Controller v0.4.0 using Option A (StreamEngine mechanism in Rust; ChatRun, storage, and clankerd stay in Node).',
  '',
  'Your role: Phase 0 Architect. Do NOT write any Rust code yet.',
  '',
  'Read first:',
  '- docs/rust-discovery.md',
  '- ai-chat-panel/lib/stream-engine.js',
  '- ai-chat-panel/lib/codex-app-server.js',
  '- ai-chat-panel/test/provider-fixtures.test.js',
  '',
  'I am trying to understand the difference between branches and worktrees and why worktrees help parallel runs.',
  '',
  'Deliverables:',
  '1. Record deterministic bidirectional Codex app-server JSON-RPC fixtures under ai-chat-panel/test/fixtures/codex-app-server/.',
  '2. Build a scripted fake-CLI differential test harness under ai-chat-panel/test/fake-cli/ exercising Claude, Copilot, Codex, and Gemini.',
  '3. Freeze the Option A stdio NDJSON wire contract in rust/protocol/schema/ covering multiplexed per-chat commands and ACP-ready shapes.',
  '4. Fix .github/workflows/ci.yml so TS_TOOLS is provisioned and npm run typecheck runs cleanly on Ubuntu and Windows.',
  '5. Hand-author one synthetic ACP v1 fixture under ai-chat-panel/test/fixtures/acp/ with expected frozen-schema events.',
  '',
  'Exit gate:',
  '- npm run check, npm run typecheck, npm test, and fake-cli suite all pass against Node StreamEngine.',
  '- Every message in the ACP fixture maps to a frozen command, event or capability.',
  '- Do not push. Summarize the frozen schema files and test commands when done.',
].join('\n');

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 680, height: 860, sidebar: true });
    const send = (data) => page.evaluate((payload) => window.dispatchEvent(new MessageEvent('message', { data: payload })), data);
    await page.evaluate((t) => {
      document.body.classList.remove('vscode-light', 'vscode-dark');
      document.body.classList.add(t === 'light' ? 'vscode-light' : 'vscode-dark');
      if (t === 'light') {
        document.documentElement.style.setProperty('--vscode-editor-background', '#f7f7f7');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#202020');
      }
    }, theme);

    await send({
      type: 'chatLoaded',
      chat: {
        id: 'long-prompt-test',
        modelId: 'gemini-4-neon-high',
        historyStart: 2,
        historyEnd: 4,
        historyUserStart: 1,
        messages: [
          { role: 'user', text: 'Run phase zero', at: '2026-12-07T17:00:54.709Z' },
          { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: Array.from({ length: 24 }, (_, i) => `Phase 0 verification line ${i + 1}: all checks passed cleanly.`).join('\n\n'), at: '2026-12-07T17:19:37.243Z' },
        ],
      },
    });
    await send({ type: 'project', chatId: 'long-prompt-test', project: { id: 'clanker', name: 'Clanker Controller' }, projects: [{ id: 'clanker', name: 'Clanker Controller' }] });
    await send({ type: 'typingPrefs', prefs: { spelling: true, grammar: true, prediction: 'off', model: 'off', fallback: 'off', grammarLanguage: 'auto' } });

    const input = page.locator('#promptInput');
    await input.fill(LONG_PROMPT);
    const req = await page.waitForFunction(
      (txt) => window.sent.findLast((m) => m.type === 'typingCheck' && m.text === txt),
      LONG_PROMPT,
    ).then((h) => h.jsonValue());

    const wt1 = LONG_PROMPT.indexOf('worktrees');
    const wt2 = LONG_PROMPT.indexOf('worktrees', wt1 + 1);
    const se = LONG_PROMPT.indexOf('StreamEngine');
    const seEnd = LONG_PROMPT.lastIndexOf('StreamEngine');
    await send({
      type: 'typingResult',
      id: req.id,
      spelling: [
        { start: se, end: se + 'StreamEngine'.length, word: 'StreamEngine' },
        { start: wt1, end: wt1 + 'worktrees'.length, word: 'worktrees' },
        { start: wt2, end: wt2 + 'worktrees'.length, word: 'worktrees' },
        { start: seEnd, end: seEnd + 'StreamEngine'.length, word: 'StreamEngine' },
      ],
      grammar: [],
    });
    await page.locator('.typing-spell').first().waitFor();

    // 1. Composer stays compact & bounded (never explodes to fill the viewport with a blank void),
    //    and filling a long prompt automatically keeps the caret visible at the bottom.
    const initialScrollTop = await page.evaluate(() => document.querySelector('.composer-input-scroll').scrollTop);
    assert.ok(initialScrollTop > 100, `${theme}: ensureCaretVisible scrolled to end of long prompt (scrollTop=${initialScrollTop})`);

    // Reset to top (scrollTop = 0) before measuring baseline coordinates and testing exact scroll delta.
    const geom0 = await page.evaluate(() => {
      const composer = document.querySelector('.composer').getBoundingClientRect();
      const scroll = document.querySelector('.composer-input-scroll');
      scroll.scrollTop = 0;
      const scrollBox = scroll.getBoundingClientRect();
      const ta = document.querySelector('#promptInput');
      const taBox = ta.getBoundingClientRect();
      const mirror = document.querySelector('.typing-mirror');
      const mirrorBox = mirror.getBoundingClientRect();
      const marks = [...document.querySelectorAll('.typing-spell')].map((el) => ({
        text: el.textContent,
        top: el.getBoundingClientRect().top,
        bottom: el.getBoundingClientRect().bottom,
        left: el.getBoundingClientRect().left,
      }));
      return {
        composerH: composer.height,
        scrollClientH: scroll.clientHeight,
        scrollH: scroll.scrollHeight,
        scrollBoxTop: scrollBox.top,
        scrollBoxBottom: scrollBox.bottom,
        taTop: taBox.top,
        taLeft: taBox.left,
        taW: taBox.width,
        taH: taBox.height,
        taScrollTop: ta.scrollTop,
        mirrorTop: mirrorBox.top,
        mirrorLeft: mirrorBox.left,
        mirrorW: mirrorBox.width,
        mirrorH: mirrorBox.height,
        marks,
      };
    });

    assert.ok(geom0.composerH <= 340, `${theme}: composer height stays bounded (${geom0.composerH}px)`);
    assert.ok(geom0.scrollH > geom0.scrollClientH + 100, `${theme}: long prompt overflows shared scrollport cleanly`);
    assert.ok(Math.abs(geom0.taTop - geom0.mirrorTop) <= 0.5, `${theme}: textarea & mirror top lock (${geom0.taTop} vs ${geom0.mirrorTop})`);
    assert.ok(Math.abs(geom0.taLeft - geom0.mirrorLeft) <= 0.5, `${theme}: textarea & mirror left lock`);
    assert.ok(Math.abs(geom0.taW - geom0.mirrorW) <= 0.5, `${theme}: textarea & mirror width lock (${geom0.taW} vs ${geom0.mirrorW})`);
    assert.ok(Math.abs(geom0.taH - geom0.mirrorH) <= 2, `${theme}: textarea & mirror full content height lock (${geom0.taH} vs ${geom0.mirrorH})`);
    assert.equal(geom0.taScrollTop, 0, `${theme}: textarea itself does not scroll independently`);

    // 2. Scroll the shared container down synchronously -> highlights MUST move by the EXACT scrollTop delta with 0ms lag!
    const scrollDelta = 150;
    const geom1 = await page.evaluate((delta) => {
      const scroll = document.querySelector('.composer-input-scroll');
      scroll.scrollTop = delta;
      // Read immediately in the exact same turn (0ms — no rAF / no scroll event wait!).
      const taBox = document.querySelector('#promptInput').getBoundingClientRect();
      const mirrorBox = document.querySelector('.typing-mirror').getBoundingClientRect();
      const marks = [...document.querySelectorAll('.typing-spell')].map((el) => ({
        text: el.textContent,
        top: el.getBoundingClientRect().top,
      }));
      return { actualScroll: scroll.scrollTop, taTop: taBox.top, mirrorTop: mirrorBox.top, marks };
    }, scrollDelta);

    assert.ok(Math.abs(geom1.actualScroll - scrollDelta) <= 1, `${theme}: shared scrollport scrolled to ${scrollDelta}`);
    assert.ok(Math.abs(geom1.taTop - geom1.mirrorTop) <= 0.5, `${theme}: 0ms lock between textarea and mirror after scroll`);
    for (let i = 0; i < geom0.marks.length; i++) {
      const expectedTop = geom0.marks[i].top - geom1.actualScroll;
      assert.ok(
        Math.abs(geom1.marks[i].top - expectedTop) <= 0.5,
        `${theme}: mark[${i}] (${geom0.marks[i].text}) shifted by exact scroll delta with 0ms lag (got ${geom1.marks[i].top}, expected ${expectedTop})`,
      );
    }

    // Tightly cropped visual screenshot of the scrolled composer showing crisp inline red squiggles on "worktrees".
    const composerBox = await page.locator('.composer').boundingBox();
    await page.screenshot({
      path: path.join(out, `composer-${theme}.png`),
      animations: 'disabled',
      clip: {
        x: Math.max(0, Math.floor(composerBox.x - 8)),
        y: Math.max(0, Math.floor(composerBox.y - 8)),
        width: Math.min(680 - Math.max(0, Math.floor(composerBox.x - 8)), Math.ceil(composerBox.width + 16)),
        height: Math.min(860 - Math.max(0, Math.floor(composerBox.y - 8)), Math.ceil(composerBox.height + 16)),
      },
    });

    // 3. Clicking a scrolled-into-view spelling highlight opens the correction popup.
    const wtMark = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.typing-spell')].find((n) => n.textContent === 'worktrees');
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(wtMark.x, wtMark.y);
    await page.getByRole('group', { name: 'Text corrections' }).waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');

    // 4. Chronological history prepend guard: earlier 15:57 turn prepends BEFORE 18:19 turn, and out-of-range page is rejected.
    await page.evaluate(() => {
      const transcript = document.querySelector('#transcript');
      transcript.scrollTop = 0;
      transcript.dispatchEvent(new Event('scroll'));
    });
    const histReq = await page.waitForFunction(
      () => window.sent.findLast((m) => m.type === 'requestChatHistory' && m.chatId === 'long-prompt-test'),
    ).then((h) => h.jsonValue());
    // Out-of-order stale page (historyEnd > historyStart) must be ignored without appending at bottom.
    await send({
      type: 'chatHistory',
      chatId: 'long-prompt-test',
      requestId: histReq.requestId,
      rangeStart: 0,
      rangeEnd: 2,
      historyStart: 2,
      historyEnd: 4,
      historyUserStart: 1,
      historyUserEnd: 2,
      messages: [
        { role: 'user', text: 'STALE_OUT_OF_ORDER', at: '2026-12-07T17:30:00.000Z' },
      ],
    });
    assert.equal(await page.locator('.msg-user', { hasText: 'STALE_OUT_OF_ORDER' }).count(), 0, `${theme}: out-of-range history page rejected`);

    // Valid earlier page (15:57) prepends cleanly ABOVE 18:19.
    await page.evaluate(() => {
      const t = document.querySelector('#transcript');
      t.scrollTop = 60;
      t.dispatchEvent(new Event('scroll'));
      t.scrollTop = 0;
      t.dispatchEvent(new Event('scroll'));
    });
    const histReq2 = await page.waitForFunction(
      (prevId) => window.sent.findLast((m) => m.type === 'requestChatHistory' && m.chatId === 'long-prompt-test' && m.requestId !== prevId),
      histReq.requestId,
    ).then((h) => h.jsonValue());
    await send({
      type: 'chatHistory',
      chatId: 'long-prompt-test',
      requestId: histReq2.requestId,
      rangeStart: 0,
      rangeEnd: 2,
      historyStart: 0,
      historyEnd: 2,
      historyUserStart: 0,
      historyUserEnd: 1,
      messages: [
        { role: 'user', text: 'use skill ship-check', at: '2026-12-07T14:57:39.487Z' },
        { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'Ship-check completed.', at: '2026-12-07T15:11:33.293Z' },
      ],
    });
    const turnTexts = await page.locator('.turn .msg-user').allInnerTexts();
    assert.equal(turnTexts.length, 2, `${theme}: both turns present`);
    assert.match(turnTexts[0], /ship-check/, `${theme}: earlier 15:57 turn is strictly FIRST`);
    assert.match(turnTexts[1], /Run phase zero/, `${theme}: later 18:19 turn is strictly SECOND`);

    // 5. Clicking Send clears the typing mirror immediately and shrinks the composer back to 1 line without clicking #promptInput.
    const beforeSendH = await page.evaluate(() => document.querySelector('.composer-input-scroll').getBoundingClientRect().height);
    assert.ok(beforeSendH > 120, `${theme}: composer is tall before Send (${beforeSendH}px)`);
    await page.locator('#sendBtn').click();
    await page.waitForTimeout(450); // allow 380ms settle animation to complete without touching #promptInput
    const afterSend = await page.evaluate(() => ({
      value: document.querySelector('#promptInput').value,
      mirrorText: (document.querySelector('.typing-mirror-ink')?.textContent || '').replace(/\u200b/g, ''),
      scrollH: document.querySelector('.composer-input-scroll').getBoundingClientRect().height,
      mirrorH: document.querySelector('.typing-mirror').getBoundingClientRect().height,
    }));
    assert.equal(afterSend.value, '', `${theme}: input cleared on Send`);
    assert.equal(afterSend.mirrorText, '', `${theme}: typing mirror cleared immediately on Send`);
    assert.ok(afterSend.scrollH <= 36, `${theme}: composer shrunk back to 1 line after Send without clicking input (got ${afterSend.scrollH}px)`);
    assert.ok(afterSend.mirrorH <= 36, `${theme}: typing mirror shrunk back to 1 line after Send (got ${afterSend.mirrorH}px)`);
    const postBox = await page.locator('.composer').boundingBox();
    await page.screenshot({
      path: path.join(out, `composer-after-send-${theme}.png`),
      animations: 'disabled',
      clip: {
        x: Math.max(0, Math.floor(postBox.x - 8)),
        y: Math.max(0, Math.floor(postBox.y - 8)),
        width: Math.min(680 - Math.max(0, Math.floor(postBox.x - 8)), Math.ceil(postBox.width + 16)),
        height: Math.min(860 - Math.max(0, Math.floor(postBox.y - 8)), Math.ceil(postBox.height + 16)),
      },
    });

    assert.deepEqual(problems.filter((p) => p.kind === 'page-error'), [], `${theme}: zero page errors`);
    await page.close();
  }
  console.log('composer-long-prompt-scroll ok (light & dark verified)');
} finally {
  await browser.close();
}
