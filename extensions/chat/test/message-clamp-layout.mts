import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const sampleMessage = [
  'Keep the filename above the preview. That is where I look first.',
  'Use the conversation’s type size for the caption. Let the title wrap instead of squeezing the image.',
  'Keep the original crop and add a screenshot to the review.',
  'One last thing: don’t move the existing Open menu. That is independent of the preview layout.',
].join('\n\n');
const sampleQuote = [
  'Put the caption below the photo so the image gets more room.',
  'A muted caption is enough. There’s no need to add a badge or a second button.',
  'At narrow widths, let the caption wrap to a second line. Leave the filename visible.',
  'Use this layout for image replies, too, so they don’t read like a different component.',
].join('\n\n');
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
const out = process.env.CLANKER_CLAMP_EVIDENCE;
const cases: unknown[] = [];
if (out) fs.mkdirSync(out, { recursive: true });
try {
  for (const dark of [true, false]) {
    for (const width of [380, 390, 420]) {
      const { page, problems } = await openChat(browser, { width, height: 980, sidebar: true, scale: 2, realTime: true });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const theme = dark ? 'dark' : 'light';
      await page.evaluate(({ dark, sampleMessage, sampleQuote }) => {
        document.body.classList.toggle('vscode-light', !dark);
        document.body.classList.toggle('vscode-dark', dark);
        const cite = `> [Assistant](#reply-0-1)\n${sampleQuote.split('\n').map(l => `> ${l}`).join('\n')}`;
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat: { id: 'clamp-proof', messages: [
          { role: 'user', text: 'Looks good.' }, { role: 'assistant', agent: 'claude', text: sampleQuote },
          { role: 'user', text: sampleMessage }, { role: 'assistant', text: 'I’ll keep the preview uncropped.' },
          { role: 'user', text: `${cite}\n\n${sampleMessage}` }, { role: 'assistant', text: 'Understood. I’ll compare both captions when they’re ready.' },
          { role: 'user', text: `${cite}\n\nYes, keep that caption.` },
        ] } } }));
      }, { dark, sampleMessage, sampleQuote });
      const groups = page.locator('.msg-group-user');
      const longBubble = groups.nth(1).locator('.msg-user');
      const nested = groups.nth(2).locator('.msg-user');
      const quoteBubble = groups.nth(3).locator('.msg-user');
      const message = longBubble.locator(':scope > .msg-user-content');
      const quote = quoteBubble.locator('.quote-card-main');
      const own = nested.locator(':scope > .msg-user-content > .msg-clamp-toggle');
      const peer = nested.locator('.quote-card-main > .msg-clamp-toggle');
      await own.waitFor(); await peer.waitFor();
      assert.equal(await groups.first().locator('.msg-clamp-toggle').count(), 0, 'short prompt stays short');
      assert.equal(await quoteBubble.locator(':scope > .msg-user-content > .msg-clamp-toggle').count(), 0, 'a quote does not clamp its short reply');
      let proof = { theme, width, states: [] };
      for (const [kind, host, component] of [['message', message, longBubble], ['quote', quote, quoteBubble]] as const) {
        const button = host.locator(':scope > .msg-clamp-toggle');
        const viewport = host.locator(':scope > .msg-clamp-viewport');
        await button.waitFor();
        assert.equal(await button.getAttribute('aria-controls'), await viewport.getAttribute('id'));
        const layout = () => host.evaluate(el => {
          const box = el.querySelector<HTMLElement>('.msg-clamp-viewport');
          const b = el.querySelector<HTMLElement>('.msg-clamp-toggle');
          const rect = box.getBoundingClientRect();
          const btn = b.getBoundingClientRect();
          const css = getComputedStyle(b);
          return { natural: box.firstElementChild.scrollHeight, shown: rect.height, actionTop: btn.top - rect.bottom,
            overflow: el.scrollWidth - el.clientWidth, backdrop: css.backdropFilter, shadow: css.boxShadow, position: css.position,
            fill: css.backgroundColor, target: btn.height, fold: b.getAttribute('aria-expanded') };
        });
        const waitStable = () => page.waitForTimeout(100);
        const frame = async (label: string) => {
          if (!out) return;
          await component.evaluate(el => {
            el.scrollIntoView({ block: 'center', behavior: 'instant' });
            const transcript = document.getElementById('transcript');
            const room = el.getBoundingClientRect().top - transcript.getBoundingClientRect().top;
            if (room < 105) transcript.scrollTop -= 105 - room;
          });
          await component.screenshot({ path: path.join(out, `${theme}-${width}-${kind}-${label}.png`), animations: 'disabled' });
        };
        const closed = await layout();
        assert(closed.shown < closed.natural && closed.actionTop >= 1 && closed.overflow <= 1, JSON.stringify(closed));
        assert.equal(closed.position, 'static'); assert.equal(closed.backdrop, 'none'); assert.equal(closed.shadow, 'none');
        assert.equal(closed.fill, 'rgba(0, 0, 0, 0)'); assert(closed.target >= 24);
        await frame('collapsed');
        await button.press('Enter');
        const opened = await layout();
        assert.equal(opened.fold, 'true'); assert(Math.abs(opened.natural - opened.shown) <= 2);
        assert.equal(closed.natural, opened.natural, 'clamp state must not change the measured inner text');
        assert.equal(await button.evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true);
        await button.evaluate(el => (el as HTMLElement).blur());
        await frame('expanded');
        await button.press('Space');
        const recollapsed = await layout();
        assert.equal(recollapsed.fold, 'false'); assert.equal(recollapsed.shown, closed.shown);
        for (const size of [width + 8, width - 7, width]) {
          await page.setViewportSize({ width: size, height: 980 }); await waitStable();
          assert.equal(await button.getAttribute('aria-expanded'), 'false', 'resize must not expand the text');
          assert.equal(await host.locator('.msg-clamp-toggle').count(), 1);
        }
        await page.locator('#transcript').evaluate(el => { (el as HTMLElement).style.overflowY = 'scroll'; });
        await waitStable();
        assert.equal(await button.getAttribute('aria-expanded'), 'false', 'a scrollbar change must not expand the text');
        await page.locator('#transcript').evaluate(el => (el as HTMLElement).style.removeProperty('overflow-y'));
        proof.states.push({ kind, closed, opened, recollapsed });
      }
      await own.press('Enter');
      assert.equal(await own.getAttribute('aria-expanded'), 'true');
      assert.equal(await peer.getAttribute('aria-expanded'), 'false');
      await peer.press('Space');
      await own.press('Space');
      assert.equal(await own.getAttribute('aria-expanded'), 'false');
      assert.equal(await peer.getAttribute('aria-expanded'), 'true');
      assert.equal(await page.locator('.quote-jump-target').count(), 0, 'disclosure never triggers reply navigation');
      if (dark && width === 390) {
        await page.evaluate(() => {
          window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat: { id: 'clamp-fit', messages: [{ role: 'user', text: 'Keep the preview title on one line if there is room. At a narrow width, let its caption wrap naturally rather than hide the most useful detail.' }] } } }));
        });
        const responsive = page.locator('.msg-user .msg-clamp-toggle');
        await responsive.waitFor();
        await responsive.press('Enter');
        assert.equal(await responsive.getAttribute('aria-expanded'), 'true');
        await page.setViewportSize({ width: 900, height: 980 });
        await responsive.waitFor({ state: 'detached' });
        await page.setViewportSize({ width, height: 980 });
        await responsive.waitFor();
        assert.equal(await responsive.getAttribute('aria-expanded'), 'true', 'a temporary fit must not reset an explicit choice');
        await responsive.press('Space');
        await page.setViewportSize({ width: 900, height: 980 });
        await responsive.waitFor({ state: 'detached' });
        await page.setViewportSize({ width, height: 980 });
        await responsive.waitFor();
        assert.equal(await responsive.getAttribute('aria-expanded'), 'false', 'a temporary fit must not expand a closed message');
      }
      assert.deepEqual(problems, []);
      cases.push(proof);
      await page.close();
    }
  }
  if (out) fs.writeFileSync(path.join(out, 'verification.json'), JSON.stringify(cases, null, 2) + '\n');
  console.log('Message disclosure: six real webview cases, both surfaces, isolated keyboard state, resize and scrollbar stability.');
} finally { await browser.close(); }
