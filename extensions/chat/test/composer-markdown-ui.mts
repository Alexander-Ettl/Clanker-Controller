import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = path.resolve(process.argv[2] || 'out/ui-review/composer-markdown');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch();
try {
  // 1. Interactive live-typing, caret-aware reveal, GitHub badge, and Ctrl+Click link open
  {
    const { page, problems } = await openChat(browser, { width: 640, height: 640, scale: 2, realTime: true });
    const send = (data: Record<string, unknown>) =>
      page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await send({ type: 'chatLoaded', chat: { id: 'md-test', modelId: 'auto', messages: [] } });

    const input = page.locator('#promptInput');
    await input.focus();

    // Type *hello (unclosed) -> stays plain text
    await input.type('*hello', { delay: 10 });
    assert.equal(await page.locator('.typing-mirror .cm-italic').count(), 0, 'unclosed *hello must not format');

    // Type closing * -> immediately formats as italic AND reveals stars because caret touches it
    await input.type('*', { delay: 10 });
    const em = page.locator('.typing-mirror .cm-italic');
    await em.waitFor({ state: 'visible' });
    assert.equal(await em.evaluate((el) => el.classList.contains('is-active')), true, 'caret at closing * keeps delimiters active');
    const activeOpacity = await em.locator('.cm-delim').first().evaluate((el) => parseFloat(getComputedStyle(el).opacity));
    assert.ok(activeOpacity >= 0.7, `active delimiter should be clearly visible, got ${activeOpacity}`);

    // Type space + plain text -> caret leaves *hello*, formatting stays while stars dim quietly
    await input.type(' world', { delay: 10 });
    await page.waitForTimeout(160);
    assert.equal(await em.evaluate((el) => el.classList.contains('is-active')), false, 'leaving span deactivates delimiters');
    const quietOpacity = await em.locator('.cm-delim').first().evaluate((el) => parseFloat(getComputedStyle(el).opacity));
    assert.ok(quietOpacity <= 0.35, `outside delimiter should dim quietly, got ${quietOpacity}`);

    // Move caret back inside *hello* -> stars light up again for easy editing
    await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
    await input.dispatchEvent('keyup', { key: 'ArrowLeft' });
    await page.waitForTimeout(160);
    assert.equal(await em.evaluate((el) => el.classList.contains('is-active')), true, 're-entering span reveals delimiters');

    // Capture a focused "editing inside formatted span" shot in Dark mode
    const editPrompt = [
      '# Refactor auth retry',
      'Make sure *exponential backoff* is **strictly capped** at `30s` and check:',
      '- https://github.com/Alexander-Ettl/Clanker-Controller/pull/42',
      '- Docs at https://docs.astro.build/en/guides',
      '> Keep ~~legacy polling~~ out of the hot path.',
    ].join('\n');
    await input.fill(editPrompt);
    // Place caret inside *exponential backoff* so the screenshot shows BOTH active stars (inside) and quiet symbols + GitHub badge (outside)!
    const insideIdx = editPrompt.indexOf('exponential') + 4;
    await input.focus();
    await input.evaluate((el: HTMLTextAreaElement, idx: number) => {
      el.setSelectionRange(idx, idx);
      el.dispatchEvent(new Event('select', { bubbles: true }));
    }, insideIdx);
    await page.waitForTimeout(180);

    // Verify GitHub link badge with Octocat SVG is visible when caret is outside the link
    const ghLink = page.locator('.typing-mirror .cm-link.is-github');
    await ghLink.waitFor({ state: 'visible' });
    assert.equal(await ghLink.locator('.cm-gh-ico').count(), 1, 'GitHub link must render Octocat icon');
    const badgeOpacity = await ghLink.locator('.cm-gh-badge').evaluate((el) => parseFloat(getComputedStyle(el).opacity));
    assert.ok(badgeOpacity > 0.9, `GitHub badge should be visible outside caret, got ${badgeOpacity}`);

    // Verify metric lock: textarea scrollHeight === mirror height (<= 1px)
    const metricDelta = await page.evaluate(() => {
      const ta = document.getElementById('promptInput') as HTMLTextAreaElement;
      const mirror = document.querySelector('.typing-mirror') as HTMLElement;
      return Math.abs(ta.getBoundingClientRect().height - mirror.getBoundingClientRect().height);
    });
    assert.ok(metricDelta <= 1.5, `textarea and mirror height must stay metric-locked (delta=${metricDelta}px)`);

    // Screenshot dark composer (caret inside *exponential backoff*, GitHub badge visible)
    await page.locator('.composer').screenshot({ path: path.join(out, 'composer-dark-hybrid.png'), animations: 'disabled' });

    // Move caret INSIDE the GitHub link -> badge fades out so raw https://github.com/... is 100% editable
    const ghIdx = editPrompt.indexOf('Clanker-Controller');
    await input.evaluate((el: HTMLTextAreaElement, idx: number) => {
      el.setSelectionRange(idx, idx);
      el.dispatchEvent(new Event('select', { bubbles: true }));
    }, ghIdx);
    await page.waitForTimeout(180);
    assert.equal(await ghLink.evaluate((el) => el.classList.contains('is-active')), true, 'caret inside GitHub link activates raw edit view');
    const activeBadgeOpacity = await ghLink.locator('.cm-gh-badge').evaluate((el) => parseFloat(getComputedStyle(el).opacity));
    assert.ok(activeBadgeOpacity < 0.05, `GitHub badge hides when editing inside URL, got ${activeBadgeOpacity}`);

    // Ctrl+Click on the GitHub link posts openUrl
    const ghBox = await ghLink.boundingBox();
    assert.ok(ghBox, 'GitHub link has bounding box');
    await page.keyboard.down('Control');
    await page.mouse.click(ghBox.x + ghBox.width * 0.65, ghBox.y + ghBox.height * 0.5);
    await page.keyboard.up('Control');
    const opened = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'openUrl'));
    assert.equal(opened?.url, 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/42');

    // Light theme screenshot at 460px width (caret outside so all formatted states + GitHub badge shine)
    await page.setViewportSize({ width: 460, height: 640 });
    await page.evaluate(() => {
      document.body.classList.remove('vscode-dark');
      document.body.classList.add('vscode-light');
      document.documentElement.style.setProperty('--vscode-editor-background', '#f7f7f7');
      document.documentElement.style.setProperty('--vscode-editor-foreground', '#202020');
    });
    await input.evaluate((el: HTMLTextAreaElement, idx: number) => {
      el.setSelectionRange(idx, idx);
      el.dispatchEvent(new Event('select', { bubbles: true }));
    }, insideIdx);
    await page.waitForTimeout(180);
    await page.locator('.composer').screenshot({ path: path.join(out, 'composer-light-hybrid.png'), animations: 'disabled' });

    assert.deepEqual(problems, [], `Unexpected page errors: ${JSON.stringify(problems)}`);
    console.log('composer-markdown-ui: PASS (live *italic*, caret-aware symbols, GitHub icon badge, Ctrl+Click, dark + light, metric-locked)');
  }
} finally {
  await browser.close();
}
