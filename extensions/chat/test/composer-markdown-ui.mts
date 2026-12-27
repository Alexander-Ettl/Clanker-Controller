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
    assert.equal(await ghLink.locator('.cm-site-ico').count(), 1, 'GitHub link must render Octocat icon');
    const badgeOpacity = await ghLink.locator('.cm-site-badge').evaluate((el) => parseFloat(getComputedStyle(el).opacity));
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
    const activeBadgeOpacity = await ghLink.locator('.cm-site-badge').evaluate((el) => parseFloat(getComputedStyle(el).opacity));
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
  // 2. The icon of any site: asked for once, only after the caret has left the link, and drawn where the plain text stands.
  await Promise.all((['dark', 'light'] as const).map(async (theme) => {
    const { page, problems } = await openChat(browser, { width: 640, height: 640, scale: 3, realTime: true });
    const send = (data: Record<string, unknown>) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const asked = () => page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'linkIcon').map((m: any) => m.host));
    await page.evaluate((t) => { document.body.classList.remove('vscode-light', 'vscode-dark'); document.body.classList.add('vscode-' + t); }, theme);
    await send({ type: 'chatLoaded', chat: { id: 'icons', modelId: 'auto', messages: [] } });
    const input = page.locator('#promptInput');
    await input.focus();
    await input.pressSequentially('Watch youtube.com');
    assert.deepEqual(await asked(), [], 'nobody is asked while the name is being written');
    await input.pressSequentially(' or https://docs.astro.build/en, youtube.com/a, x.com, x.ai and http://localhost:3000 ');
    assert.deepEqual(await asked(), ['youtube.com', 'docs.astro.build', 'x.com', 'localhost'], 'each site once; the host refuses localhost');
    const marks = page.locator('.typing-mirror .cm-link');
    assert.equal(await marks.locator('svg.cm-site-ico').count(), 5, 'a globe until the icon is there, none where it does not fit');
    const real = process.env.LINK_ICONS ? JSON.parse(await fs.readFile(process.env.LINK_ICONS, 'utf8')) : {};
    const square = (fill: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M1 1h6v3H1z" fill="${fill}"/></svg>`).toString('base64')}`;
    await send({ type: 'linkIcon', host: 'youtube.com', icon: real['youtube.com'] || square('#f00') });
    await send({ type: 'linkIcon', host: 'docs.astro.build', icon: real['docs.astro.build'] || square('#fff') });
    await send({ type: 'linkIcon', host: 'x.com', icon: real['x.com'] || square('#000') });
    await page.waitForFunction(() => document.querySelectorAll('.typing-mirror img.cm-site-ico').length === 4);
    if (!process.env.LINK_ICONS) assert.equal(await marks.locator('img.is-dark').count(), 1, 'the black icon gets a light plate');
    const fit = await marks.evaluateAll((all) => all.map((el) => {
      const raw = el.querySelector('.cm-site-raw')!.getBoundingClientRect(), badge = el.querySelector('.cm-site-badge > span')?.getBoundingClientRect();
      return { text: el.textContent, over: badge ? badge.right - raw.right : 0 };
    }));
    for (const f of fit) assert.ok(f.over <= 1, `icon and name stay in their place: ${JSON.stringify(fit)}`);
    const heights = await page.evaluate(() => [document.getElementById('promptInput')!, document.querySelector('.typing-mirror')!].map((el) => el.getBoundingClientRect().height));
    assert.ok(Math.abs(heights[0] - heights[1]) <= 1.5);
    await page.locator('.composer-input-scroll').screenshot({ path: path.join(out, `site-icons-${theme}.png`) });
    await send({ type: 'linkIcon' });
    assert.equal((await asked()).length, 8, 'after the setting changed, icons are looked up again');
    assert.deepEqual(problems, []);
  }));
  console.log('site icons: PASS');
} finally {
  await browser.close();
}
