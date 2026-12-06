import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('out/ui-review/attachment-gallery');
fs.mkdirSync(outDir, { recursive: true });

function makePng(color, label) {
  // Valid minimal SVG data URI for predictable crisp visual fixtures
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="380" viewBox="0 0 640 380">
    <rect width="640" height="380" rx="18" fill="#14171c"/>
    <rect x="28" y="28" width="584" height="324" rx="12" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="3"/>
    <circle cx="320" cy="170" r="56" fill="${color}" fill-opacity="0.9"/>
    <text x="320" y="280" text-anchor="middle" fill="#f4f4f5" font-family="sans-serif" font-size="28" font-weight="600">${label}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

const files = {
  'out/before.png': { name: 'before.png', mime: 'image/svg+xml', kind: 'image', uri: makePng('#f97316', 'Turn 1 · before.png') },
  'out/after.png': { name: 'after.png', mime: 'image/svg+xml', kind: 'image', uri: makePng('#38bdf8', 'Turn 2 · after.png') },
  'out/chart.png': { name: 'chart.png', mime: 'image/svg+xml', kind: 'image', uri: makePng('#a78bfa', 'Turn 2 · chart.png') },
  'out/final.png': { name: 'final.png', mime: 'image/svg+xml', kind: 'image', uri: makePng('#34d399', 'Turn 3 · final.png') },
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [theme, width] of [['dark', 900], ['light', 420]]) {
    const { page, problems } = await openChat(browser, { width, height: 760, realTime: true });
    await page.evaluate(({ map, light }) => {
      document.body.classList.toggle('vscode-light', light);
      document.body.classList.toggle('vscode-dark', !light);
      const origPush = window.sent.push.bind(window.sent);
      window.sent.push = (...items) => {
        const res = origPush(...items);
        for (const message of items) {
          if (message?.type === 'previewFile') {
            const hit = map[message.path];
            setTimeout(() => {
              window.dispatchEvent(new MessageEvent('message', {
                data: hit
                  ? { type: 'filePreview', requestId: message.requestId, path: message.path, ...hit }
                  : { type: 'filePreview', requestId: message.requestId, path: message.path, error: 'Preview not supported' },
              }));
            }, 10);
          }
        }
        return res;
      };
    }, { map: files, light: theme === 'light' });

    const userShot = { name: 'user-shot.png', path: 'attachments/user-shot.png', mime: 'image/svg+xml', size: 1024, uri: makePng('#fb7185', 'Turn 1 · user-shot.png') };
    const followup = { name: 'followup.png', path: 'attachments/followup.png', mime: 'image/svg+xml', size: 1024, uri: makePng('#facc15', 'Turn 3 · followup.png') };
    const draftOnly = { name: 'draft.png', path: 'attachments/draft.png', mime: 'image/svg+xml', size: 1024, uri: makePng('#94a3b8', 'Draft only') };

    await page.evaluate(({ userShot, followup, draftOnly }) => {
      const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
      post({
        type: 'chatLoaded',
        chat: {
          id: 'gallery-cross-msg',
          modelId: 'auto',
          messages: [
            { role: 'user', text: 'First screenshot', files: [userShot] },
            { role: 'assistant', agent: 'claude', text: 'Updated `src/app.js` and `src/style.css`.\n\n![before.png](out/before.png)' },
            { role: 'user', text: 'Try another pass' },
            { role: 'assistant', agent: 'codex', text: 'Adjusted layout in `README.md`.\n\n- [after.png](out/after.png)\n- [chart.png](out/chart.png)' },
            { role: 'user', text: 'One more check', files: [followup] },
            { role: 'assistant', agent: 'gemini', text: 'Final capture:\n\n![final.png](out/final.png)' },
          ],
        },
      });
      post({ type: 'attachmentSaved', attachment: draftOnly });
    }, { userShot, followup, draftOnly });

    await page.locator('.chat-image-card.is-ready').nth(3).waitFor({ timeout: 5000 });
    await page.waitForTimeout(120);

    // Open the LAST assistant image in Turn 3 without scrolling up.
    const finalBtn = page.getByRole('button', { name: 'Preview final.png', exact: true });
    await finalBtn.click();
    const gallery = page.locator('.image-lightbox.is-open');
    await gallery.waitFor();
    const count = gallery.locator('.image-lightbox-count');
    const caption = gallery.locator('.image-lightbox-caption');

    // Gallery spans all 6 attachments across Turns 1-3 (code links excluded).
    assert.equal(await count.textContent(), '6 of 6');
    assert.match(await caption.textContent(), /^final\.png/);

    // Step backward across messages using the literal `<` key.
    await page.keyboard.press('<');
    await gallery.getByRole('img', { name: /^followup\.png/ }).waitFor();
    assert.equal(await count.textContent(), '5 of 6');

    await page.keyboard.press('<');
    await gallery.getByRole('img', { name: /^chart\.png/ }).waitFor();
    assert.equal(await count.textContent(), '4 of 6');

    await page.keyboard.press('<');
    await gallery.getByRole('img', { name: /^after\.png/ }).waitFor();
    assert.equal(await count.textContent(), '3 of 6');

    if (theme === 'dark') {
      await gallery.screenshot({ path: path.join(outDir, 'cross-message-dark.png') });
    } else {
      await gallery.screenshot({ path: path.join(outDir, 'cross-message-light-420.png') });
    }

    await page.keyboard.press('<');
    await gallery.getByRole('img', { name: /^before\.png/ }).waitFor();
    assert.equal(await count.textContent(), '2 of 6');

    await page.keyboard.press('<');
    await gallery.getByRole('img', { name: /^user-shot\.png/ }).waitFor();
    assert.equal(await count.textContent(), '1 of 6');
    assert.equal(await gallery.getByRole('button', { name: 'Previous attachment' }).getAttribute('aria-disabled'), 'true');

    // Step forward across messages using the literal `>` key and ArrowRight.
    await page.keyboard.press('>');
    await gallery.getByRole('img', { name: /^before\.png/ }).waitFor();
    assert.equal(await count.textContent(), '2 of 6');

    await page.keyboard.press('ArrowRight');
    await gallery.getByRole('img', { name: /^after\.png/ }).waitFor();
    assert.equal(await count.textContent(), '3 of 6');

    await page.keyboard.press('ArrowLeft');
    await gallery.getByRole('img', { name: /^before\.png/ }).waitFor();
    assert.equal(await count.textContent(), '2 of 6');

    // Typing < or > inside a comment input does NOT navigate away.
    await gallery.locator('.preview-point-tool').click();
    const imgBox = await gallery.locator('img').boundingBox();
    await page.mouse.click(imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2);
    const noteInput = gallery.locator('.preview-point-note textarea, .preview-point-note input').first();
    await noteInput.waitFor();
    await noteInput.type('a < b > c');
    assert.equal(await count.textContent(), '2 of 6', 'typing < or > in comment box stays on current image');
    await page.keyboard.press('Escape'); // closes comment box
    await page.keyboard.press('Escape'); // closes lightbox
    await page.locator('.image-lightbox').waitFor({ state: 'detached' });

    // Clicking a user attachment chip also navigates into assistant attachments across messages.
    const userChip = page.locator('.msg-attachments .attachment-chip').first();
    await userChip.click();
    await gallery.waitFor();
    assert.equal(await count.textContent(), '1 of 6');
    await page.keyboard.press('>');
    await gallery.getByRole('img', { name: /^before\.png/ }).waitFor();
    assert.equal(await count.textContent(), '2 of 6');
    await page.keyboard.press('Escape');
    await page.locator('.image-lightbox').waitFor({ state: 'detached' });

    // Composer draft chip stays isolated from transcript gallery (1 draft -> no nav bar).
    const draftChip = page.locator('.attachment-strip:not(.msg-attachments) .attachment-chip').first();
    await draftChip.click();
    await gallery.waitFor();
    assert.equal(await gallery.locator('.image-lightbox-nav').count(), 0, 'single composer draft does not mix transcript attachments');
    await page.keyboard.press('Escape');
    await page.locator('.image-lightbox').waitFor({ state: 'detached' });

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('Cross-message attachment gallery ok: navigates across turns and user/assistant attachments with <, >, ArrowLeft and ArrowRight.');
} finally {
  await browser.close();
}
