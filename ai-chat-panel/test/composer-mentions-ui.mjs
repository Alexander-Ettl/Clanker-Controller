// End-to-end Playwright UI & visual verification for Slices 1-4:
// - Slice 1: Sectioned @ menu (Files + Models & Council + Context + People), $ skill menu, / isPathWord guard,
//   metric-neutral .typing-mirror pills, >= 32 KiB paste folding, rich sent-bubble chips
// - Slice 2: # GitHub PR/Issue menu, PR URL paste -> chip, Liquid Glass popover="manual" hover card,
//   click-to-inspect #refInspectModal diff viewer
// - Slice 3: Voice "add ..." -> suggestion pills
// - Slice 4: @person + "share with @Sam" action chip + post-turn redacted Share Confirmation Bar
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 860, sidebar: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

    await send({ type: 'chatLoaded', chat: { id: `mentions-${theme}`, modelId: 'gemini:gemini-4-neon-high', messages: [] } });
    await send({ type: 'workspaceFiles', root: '/repo', files: ['ai-chat-panel/media/main.js', 'ai-chat-panel/media/style.css', 'ai-chat-panel/lib/github-refs.js'] });
    await send({
      type: 'skills',
      skills: [
        { name: 'council', description: 'Convene Claude, Codex and Gemini reviewers' },
        { name: 'ponytail', description: 'Minimal senior-dev changes' },
      ],
    });
    await send({ type: 'contactsList', contacts: [{ id: 'c1', handle: 'Sam', name: 'Sam M.', email: 'sam@example.org' }] });
    await send({
      type: 'githubRefs',
      chatId: `mentions-${theme}`,
      items: [
        { kind: 'pr', number: 142, token: '#142', title: 'Add typed composer mentions & PR inspect', state: 'OPEN', author: 'dev', headRefName: 'feat/mentions', baseRefName: 'main', additions: 420, deletions: 38, changedFiles: 7, url: 'https://github.com/acme/clanker/pull/142' },
        { kind: 'issue', number: 88, token: '#88', title: 'Slash menu should ignore Unix paths', state: 'OPEN', author: 'sam', url: 'https://github.com/acme/clanker/issues/88' },
        { kind: 'branch', token: '#main', label: 'main', title: 'Latest main branch', state: 'LOCAL' },
      ],
      offline: false,
    });

    const input = page.locator('#promptInput');
    await input.focus();

    // 1. Verify / isPathWord guard: "/home/user/file.ts" must NOT open slashMenu
    await send({ type: 'slashCommands', commands: [{ name: 'plan', panel: true, description: 'Toggle plan mode' }] });
    await input.fill('/home/user/file.ts');
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.slash-list.is-open').count(), 0, `${theme}: / isPathWord prevents slash menu on Unix paths`);
    await input.fill('');

    // 2. Sectioned @ menu with Models & Council (>= 2 chars)
    await input.type('@cl');
    await page.waitForTimeout(120);
    const mentionOpen = await page.locator('.mention-list.is-open').count();
    assert.equal(mentionOpen, 1, `${theme}: @cl opens sectioned mention menu`);
    const sectionTitles = await page.locator('.mention-list .mention-section').allInnerTexts();
    assert.ok(sectionTitles.some((t) => /MODELS/i.test(t)), `${theme}: @cl shows Models & Council section (${sectionTitles})`);

    if (theme === 'dark') {
      const box = await page.evaluate(() => {
        const menu = document.querySelector('.mention-list').getBoundingClientRect();
        const comp = document.querySelector('.composer').getBoundingClientRect();
        return { x: Math.min(menu.left, comp.left) - 10, y: menu.top - 10, width: Math.max(menu.right, comp.right) - Math.min(menu.left, comp.left) + 20, height: comp.bottom - menu.top + 20 };
      });
      await page.screenshot({
        path: path.join(outDir, 'composer-mentions-menu-dark.png'),
        clip: { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(820 - Math.max(0, box.x), box.width), height: Math.min(860 - Math.max(0, box.y), box.height) },
      });
    }

    // Pick first model hit with Enter
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);

    // 3. Test # GitHub PR menu and pick #142
    await input.type('review #14');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.mention-list.is-open').count(), 1, `${theme}: #14 opens GitHub PR menu`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);

    // 4. Test $ skill menu
    await input.type('$coun');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.mention-list.is-open').count(), 1, `${theme}: $coun opens Skills menu`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
    assert.ok((await page.locator('.skill-chip').count()) >= 1, `${theme}: $council attached skill chip`);

    // 5. Type @selection and "share with @Sam" (trailing space closes menu) -> verify metric-neutral .typing-mirror pills & host Share action chip!
    await input.type('with @selection and share with @Sam ');
    await page.waitForTimeout(120);
    const mirrorCheck = await page.evaluate(() => {
      const ta = document.getElementById('promptInput');
      const mirror = document.querySelector('.typing-mirror');
      const pills = [...document.querySelectorAll('.typing-mirror .typing-mention')].map((el) => el.dataset.kind);
      const shareChip = document.querySelector('.mention-entity-badge.is-share-intent')?.textContent || '';
      return {
        taHeight: Math.round(ta.getBoundingClientRect().height),
        mirrorHeight: Math.round(mirror.getBoundingClientRect().height),
        pills,
        shareChip,
      };
    });
    assert.ok(Math.abs(mirrorCheck.taHeight - mirrorCheck.mirrorHeight) <= 2, `${theme}: metric-neutral mirror matches textarea height (${mirrorCheck.taHeight} vs ${mirrorCheck.mirrorHeight})`);
    assert.ok(mirrorCheck.pills.includes('pr') && mirrorCheck.pills.includes('context'), `${theme}: mirror highlights PR and context mentions (${mirrorCheck.pills})`);
    assert.match(mirrorCheck.shareChip, /Share after reply → @Sam/, `${theme}: host-owned share action chip visible`);

    // 6. Hover #142 chip -> verify Liquid Glass popover="manual" hover card + click Inspect -> #refInspectModal!
    await page.locator('.mention-entity-badge.is-pr').hover();
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => document.querySelector('.gh-hover-card')?.matches(':popover-open')), true, `${theme}: hover card opens as popover="manual"`);

    if (theme === 'dark') {
      const hoverBox = await page.evaluate(() => {
        const card = document.querySelector('.gh-hover-card').getBoundingClientRect();
        const comp = document.querySelector('.composer').getBoundingClientRect();
        const top = Math.min(card.top, comp.top) - 10;
        const left = Math.min(card.left, comp.left) - 10;
        const right = Math.max(card.right, comp.right) + 10;
        const bottom = comp.bottom + 10;
        return { x: Math.max(0, left), y: Math.max(0, top), width: Math.min(820 - Math.max(0, left), right - left), height: Math.min(860 - Math.max(0, top), bottom - top) };
      });
      await page.screenshot({ path: path.join(outDir, 'composer-mentions-hover-dark.png'), clip: hoverBox });
    }

    await page.locator('.gh-hover-card [data-gh-act="inspect"]').click();
    await page.waitForTimeout(100);
    const reqId = await page.evaluate(() => window.sent.findLast((m) => m.type === 'inspectGithubRef')?.requestId);
    await send({
      type: 'githubRefDetail',
      requestId: reqId,
      chatId: `mentions-${theme}`,
      detail: {
        kind: 'pr', number: 142, title: 'Add typed composer mentions & PR inspect', state: 'OPEN', author: 'alex',
        headRefName: 'feat/mentions', baseRefName: 'main', url: 'https://github.com/acme/clanker/pull/142',
        body: 'Implements typed `@model`, `#PR` lookup, and post-turn share confirmation.',
        files: [{ path: 'ai-chat-panel/media/composer-mentions.js', additions: 310, deletions: 0 }],
        diff: '--- a/ai-chat-panel/media/main.js\n+++ b/ai-chat-panel/media/main.js\n@@ -1,2 +1,3 @@\n+const CM = window.ComposerMentions;\n',
      },
    });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#refInspectModal').isHidden(), false, `${theme}: PR inspect modal opens`);
    assert.match(await page.locator('#refInspectModal .ref-inspect-diff').innerText(), /\+const CM = window\.ComposerMentions;/);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);

    // 7. Submit prompt -> verify rich sent-bubble chips AND post-turn redacted Share Confirmation Bar!
    await page.locator('#sendBtn').click();
    await page.waitForTimeout(100);
    await send({ type: 'delta', text: 'Here is the clean synthesis of PR #142 with Claude and Codex.', model: 'gemini' });
    await send({ type: 'turn_complete' });
    await send({
      type: 'postTurnShareOffer',
      chatId: `mentions-${theme}`,
      turnIndex: 0,
      recipient: 'Sam',
      preview: 'Here is the clean synthesis of PR #142 with Claude and Codex.\n(Redacted [workspace] and [lan-ip])',
      redactedCount: 2,
      replyOnly: true,
    });
    await page.waitForTimeout(140);

    const sentCheck = await page.evaluate(() => ({
      sentChips: [...document.querySelectorAll('.msg-user .sent-mention')].map((el) => el.textContent),
      shareBar: document.querySelector('.post-turn-share-bar')?.textContent || '',
      replyOnlyChecked: document.querySelector('.post-turn-share-bar input[type="checkbox"]')?.checked,
    }));
    assert.ok(sentCheck.sentChips.includes('#142'), `${theme}: sent user bubble renders clickable #142 chip`);
    assert.ok(sentCheck.sentChips.includes('@selection'), `${theme}: sent user bubble renders @selection chip`);
    assert.ok(sentCheck.sentChips.includes('@Sam'), `${theme}: sent user bubble renders @Sam person chip`);
    assert.match(sentCheck.shareBar, /Share reply with @Sam/, `${theme}: post-turn share confirmation bar rendered`);
    assert.equal(sentCheck.replyOnlyChecked, true, `${theme}: Reply only checked by default`);

    // 8. Voice dictation "add style.css" -> suggestion pill!
    await send({ type: 'voiceResult', output: { cleanedPrompt: 'Please check add style.css' } });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.voice-mention-pill').count(), 1, `${theme}: voice dictation shows suggestion pill for "add style.css"`);

    // 9. >= 32 KiB paste folding -> folds into .txt attachment chip
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'A'.repeat(34 * 1024));
      document.getElementById('promptInput').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, cancelable: true }));
    });
    await page.waitForTimeout(120);
    assert.ok((await page.locator('.attachment-chip').count()) >= 1, `${theme}: >= 32 KiB paste folded into attachment chip`);

    if (theme === 'dark' || theme === 'light') {
      const turnBox = await page.locator('#transcript > .turn').boundingBox();
      await page.screenshot({
        path: path.join(outDir, `composer-mentions-turn-${theme}.png`),
        clip: {
          x: Math.max(0, turnBox.x - 10),
          y: Math.max(0, turnBox.y - 8),
          width: Math.min(820 - Math.max(0, turnBox.x - 10), turnBox.width + 20),
          height: Math.min(860 - Math.max(0, turnBox.y - 8), turnBox.height + 16),
        },
      });
    }

    assert.deepEqual(problems, [], `${theme}: zero page/console errors`);
    await page.close();
  }

  console.log('Composer mentions Slices 1-4 UI verification passed (dark & light).');
} finally {
  await browser.close();
}
