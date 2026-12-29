import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.IMG_BG_OUT || 'extensions/chat/out/ui-review/image-bg');
fs.mkdirSync(outDir, { recursive: true });

async function applyTheme(page: any, theme: 'dark' | 'light') {
  if (theme !== 'light') return;
  await page.evaluate(() => {
    document.body.classList.remove('vscode-dark');
    document.body.classList.add('vscode-light');
    document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
    document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
    document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
    document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
    document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
  });
}

async function makeFixtures(page: any) {
  return page.evaluate(() => {
    // 1. Transparent PNG: crisp geometric badge centered on fully transparent canvas.
    const tCanvas = document.createElement('canvas');
    tCanvas.width = 360;
    tCanvas.height = 240;
    const tCtx = tCanvas.getContext('2d')!;
    tCtx.clearRect(0, 0, 360, 240);
    const grad = tCtx.createLinearGradient(90, 40, 270, 200);
    grad.addColorStop(0, '#38bdf8');
    grad.addColorStop(1, '#6366f1');
    tCtx.fillStyle = grad;
    tCtx.beginPath();
    tCtx.roundRect(100, 40, 160, 160, 34);
    tCtx.fill();
    tCtx.fillStyle = '#ffffff';
    tCtx.beginPath();
    tCtx.arc(180, 120, 40, 0, Math.PI * 2);
    tCtx.fill();
    tCtx.fillStyle = '#0f172a';
    tCtx.beginPath();
    tCtx.moveTo(168, 102);
    tCtx.lineTo(202, 120);
    tCtx.lineTo(168, 138);
    tCtx.closePath();
    tCtx.fill();
    const transparentPng = tCanvas.toDataURL('image/png');

    // 2. Opaque PNG: solid full-bleed screenshot card with zero transparent pixels.
    const oCanvas = document.createElement('canvas');
    oCanvas.width = 360;
    oCanvas.height = 240;
    const oCtx = oCanvas.getContext('2d')!;
    oCtx.fillStyle = '#181b22';
    oCtx.fillRect(0, 0, 360, 240);
    oCtx.fillStyle = '#252a36';
    oCtx.fillRect(20, 20, 320, 36);
    oCtx.fillStyle = '#38bdf8';
    oCtx.fillRect(20, 74, 150, 140);
    oCtx.fillStyle = '#334155';
    oCtx.fillRect(184, 74, 156, 64);
    oCtx.fillRect(184, 150, 156, 64);
    const opaquePng = oCanvas.toDataURL('image/png');

    // 3. SVG icon.
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="22" fill="#0f172a"/><path d="M26 22l18 10-18 10z" fill="#fff"/></svg>';
    const svgUri = `data:image/svg+xml;base64,${btoa(svg)}`;

    return { transparentPng, opaquePng, svgUri };
  });
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 720, height: 640 });
    await applyTheme(page, theme);
    const { transparentPng, opaquePng, svgUri } = await makeFixtures(page);

    await page.evaluate(({ transparentPng, opaquePng, svgUri, theme }) => {
      const files: Record<string, { mime: string; uri: string }> = {
        'logo-transparent.png': { mime: 'image/png', uri: transparentPng },
        'screenshot-opaque.png': { mime: 'image/png', uri: opaquePng },
        'icon.svg': { mime: 'image/svg+xml', uri: svgUri },
      };
      let seen = (window as any).sent.length;
      setInterval(() => {
        for (const msg of (window as any).sent.slice(seen)) {
          if (msg.type !== 'previewFile') continue;
          const hit = files[msg.path];
          if (!hit) continue;
          window.dispatchEvent(new MessageEvent('message', {
            data: { type: 'filePreview', requestId: msg.requestId, path: msg.path, kind: 'image', name: msg.path, mime: hit.mime, uri: hit.uri },
          }));
        }
        seen = (window as any).sent.length;
      }, 15);
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'chatLoaded',
          chat: {
            id: `img-bg-${theme}`,
            messages: [{
              role: 'assistant',
              text: 'Rendered assets: logo-transparent.png, screenshot-opaque.png, and icon.svg.',
            }],
          },
        },
      }));
    }, { transparentPng, opaquePng, svgUri, theme });

    await page.clock.runFor(120);
    const badges = page.locator('.msg-body .file-badge');
    await badges.getByText('screenshot-opaque.png', { exact: true }).waitFor();

    // 1. Opaque PNG must NOT show checkerboard or background color bar.
    await badges.getByText('screenshot-opaque.png', { exact: true }).click();
    const lightbox = page.locator('.image-lightbox');
    const previewImg = lightbox.locator('.image-zoom-viewport img');
    await previewImg.waitFor({ state: 'visible' });
    await previewImg.evaluate((el: HTMLImageElement) => el.decode());
    await page.clock.runFor(220);

    assert.equal(await lightbox.locator('.image-color-bar').count(), 0, `opaque PNG must not mount image-color-bar (${theme})`);
    assert.equal(await previewImg.evaluate((el: Element) => el.classList.contains('has-transparency-checker')), false, 'opaque PNG must not have checker class');

    if (theme === 'dark') {
      const fBox = await lightbox.locator('.image-lightbox-frame').boundingBox();
      assert.ok(fBox);
      await page.screenshot({
        path: path.join(outDir, 'opaque-png-no-bar-dark.png'),
        clip: { x: Math.max(0, fBox.x - 16), y: Math.max(0, fBox.y - 16), width: Math.min(720, fBox.width + 32), height: Math.min(640, fBox.height + 32) },
      });
    }
    await page.keyboard.press('Escape');
    await lightbox.waitFor({ state: 'detached' });

    // 2. Transparent PNG shows checker background by default + checker swatch button at bottom.
    await badges.getByText('logo-transparent.png', { exact: true }).click();
    await previewImg.waitFor({ state: 'visible' });
    await previewImg.evaluate((el: HTMLImageElement) => el.decode());
    const colorBar = lightbox.locator('.image-color-bar');
    await colorBar.waitFor({ state: 'visible' });
    await page.clock.runFor(220);

    assert.equal(await previewImg.evaluate((el: Element) => el.classList.contains('has-transparency-checker')), true, 'transparent PNG defaults to checker background');
    const bgBtn = colorBar.locator('.image-bg-swatch-btn');
    await bgBtn.waitFor({ state: 'visible' });
    assert.equal(await bgBtn.evaluate((el: Element) => el.classList.contains('has-custom')), false, 'swatch starts checkered');
    const hexInput = colorBar.locator('#image-color-background-hex');
    assert.equal(await hexInput.getAttribute('placeholder'), 'Checker');
    assert.equal(await colorBar.locator('.markup-cancel').isDisabled(), true, 'Reset disabled while on default checker');

    const fBox = await lightbox.locator('.image-lightbox-frame').boundingBox();
    assert.ok(fBox);
    await page.screenshot({
      path: path.join(outDir, `transparent-checker-${theme}.png`),
      clip: { x: Math.max(0, fBox.x - 16), y: Math.max(0, fBox.y - 16), width: Math.min(720, fBox.width + 32), height: Math.min(640, fBox.height + 32) },
    });

    // 3. Open the color wheel popover: Checker preset is visible & pressed, preview tile is checkered.
    await bgBtn.click();
    await page.clock.runFor(220);
    const wheelPop = lightbox.locator('.markup-wheel-pop');
    await wheelPop.waitFor({ state: 'visible' });
    const checkerPreset = wheelPop.locator('.markup-wheel-preset.is-checker');
    await checkerPreset.waitFor({ state: 'visible' });
    assert.equal(await checkerPreset.getAttribute('aria-pressed'), 'true');
    assert.equal(await wheelPop.locator('.markup-wheel-preview').evaluate((el: Element) => el.classList.contains('is-checker')), true);

    if (theme === 'dark') {
      await page.screenshot({ path: path.join(outDir, 'transparent-wheel-open-dark.png') });
    }

    // 4. Pick Coral preset -> PNG background & bottom swatch switch from checker to solid color.
    await wheelPop.locator('.markup-wheel-preset[data-color="#ff6b6b"]').click();
    await page.clock.runFor(160);
    assert.equal(await bgBtn.evaluate((el: Element) => el.classList.contains('has-custom')), true, 'swatch switches to solid color');
    assert.equal(await hexInput.inputValue(), '#FF6B6B');
    assert.equal(await colorBar.locator('.markup-cancel').isDisabled(), false, 'Reset enabled once colored');
    const appliedBg = await previewImg.evaluate((el: HTMLElement) => el.style.background);
    assert.match(appliedBg, /255,\s*107,\s*107|#ff6b6b/i);

    await page.screenshot({ path: path.join(outDir, `transparent-colored-${theme}.png`) });
    if (theme === 'dark') {
      await page.keyboard.press('Escape'); // close popover to capture clean colored state
      await page.clock.runFor(200);
      const cBox = await lightbox.locator('.image-lightbox-frame').boundingBox();
      assert.ok(cBox);
      await page.screenshot({
        path: path.join(outDir, 'transparent-colored-clean-dark.png'),
        clip: { x: Math.max(0, cBox.x - 16), y: Math.max(0, cBox.y - 16), width: Math.min(720, cBox.width + 32), height: Math.min(640, cBox.height + 32) },
      });
      await bgBtn.click(); // reopen popover so step 5 clicks Checker preset
      await page.clock.runFor(200);
      await checkerPreset.waitFor({ state: 'visible' });
    }

    // 5. Click Checker preset inside popover -> snaps back to checkerboard.
    await checkerPreset.click();
    await page.clock.runFor(160);
    assert.equal(await bgBtn.evaluate((el: Element) => el.classList.contains('has-custom')), false, 'swatch returns to checker');
    assert.equal(await hexInput.inputValue(), '');
    assert.equal(await previewImg.evaluate((el: HTMLElement) => el.style.background), '');
    assert.equal(await colorBar.locator('.markup-cancel').isDisabled(), true);

    await page.keyboard.press('Escape'); // closes wheel
    await page.clock.runFor(180);
    await page.keyboard.press('Escape'); // closes lightbox
    await lightbox.waitFor({ state: 'detached' });

    // 6. SVG keeps exact class 'attachment-svg-preview', shows Fill + Background checker swatch, and hides Checker preset on Fill.
    await badges.getByText('icon.svg', { exact: true }).click();
    await previewImg.waitFor({ state: 'visible' });
    await previewImg.evaluate((el: HTMLImageElement) => el.decode());
    await colorBar.waitFor({ state: 'visible' });
    await page.clock.runFor(160);
    assert.equal(await previewImg.getAttribute('class'), 'attachment-svg-preview');
    assert.equal(await colorBar.locator('.markup-wheel-btn').count(), 1, 'SVG Fill keeps wheel button');
    assert.equal(await colorBar.locator('.image-bg-swatch-btn').count(), 1, 'SVG Background uses checker swatch button');

    await colorBar.locator('.markup-wheel-btn').click();
    await page.clock.runFor(180);
    assert.equal(await wheelPop.locator('.markup-wheel-preset.is-checker').isVisible(), false, 'Fill picker hides Checker preset');

    await page.keyboard.press('Escape');
    await page.clock.runFor(180);
    await page.keyboard.press('Escape');
    await lightbox.waitFor({ state: 'detached' });

    assert.deepEqual(problems, [], `Unexpected console/page errors (${theme}): ${JSON.stringify(problems)}`);
    await page.close();
  }

  // Narrow sidebar check (420px wide) to verify zero crowding/overflow on the new pill.
  const { page: narrow, problems: narrowProblems } = await openChat(browser, { width: 420, height: 620 });
  const { transparentPng } = await makeFixtures(narrow);
  await narrow.evaluate((transparentPng) => {
    let seen = (window as any).sent.length;
    setInterval(() => {
      for (const msg of (window as any).sent.slice(seen)) {
        if (msg.type !== 'previewFile') continue;
        window.dispatchEvent(new MessageEvent('message', {
          data: { type: 'filePreview', requestId: msg.requestId, path: msg.path, kind: 'image', name: msg.path, mime: 'image/png', uri: transparentPng },
        }));
      }
      seen = (window as any).sent.length;
    }, 15);
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'chatLoaded', chat: { id: 'img-bg-narrow', messages: [{ role: 'assistant', text: 'Preview logo-transparent.png.' }] } },
    }));
  }, transparentPng);
  await narrow.clock.runFor(120);
  await narrow.locator('.msg-body .file-badge').getByText('logo-transparent.png', { exact: true }).click();
  const nBar = narrow.locator('.image-lightbox .image-color-bar');
  await nBar.waitFor({ state: 'visible' });
  await narrow.clock.runFor(220);
  const overflow = await nBar.evaluate((el: HTMLElement) => el.scrollWidth > el.clientWidth + 2);
  assert.equal(overflow, false, 'narrow 420px sidebar must not overflow image-color-bar');
  await narrow.screenshot({ path: path.join(outDir, 'transparent-narrow-dark.png') });
  assert.deepEqual(narrowProblems, [], `Unexpected console/page errors (narrow): ${JSON.stringify(narrowProblems)}`);
  await narrow.close();

  console.log('image-transparency-bg-ui.mts PASS');
} finally {
  await browser.close();
}
