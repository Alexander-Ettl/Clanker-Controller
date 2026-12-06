// The image preview's colour bar: fill and background for an SVG, background for a PNG, none for JPEG, all on the markup colour wheel.
// Usage: node ai-chat-panel/test/image-preview-colors.mjs [outDir] [file.svg] [file.png]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const [outArg, svgArg, pngArg] = process.argv.slice(2);
const out = path.resolve(outArg || 'out/ui-review/image-preview-colors');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-preview-colors-'));
await fs.mkdir(out, { recursive: true });
const svgFile = path.join(root, 'mark.svg');
const lineSvgFile = path.join(root, 'rule.svg');
const pngFile = path.join(root, 'mark.png');
const jpgFile = path.join(root, 'photo.jpg');
await fs.writeFile(svgFile, svgArg ? await fs.readFile(svgArg) : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="400" height="240">
  <path d="M20 90 C 60 10, 100 10, 120 60 S 170 110, 185 30" fill="none" stroke="#000" stroke-width="14" stroke-linecap="round"/>
  <circle cx="40" cy="40" r="18" fill="#111"/>
</svg>`);
await fs.writeFile(lineSvgFile, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" width="240" height="80">
  <line x1="10" y1="20" x2="110" y2="20" stroke="#000" stroke-width="10" stroke-linecap="round"/>
</svg>`);

async function uniqueOpaqueColors(img) {
  return img.evaluate(async (image) => {
    await image.decode();
    const c = document.createElement('canvas'); c.width = image.naturalWidth; c.height = image.naturalHeight;
    const g = c.getContext('2d'); g.drawImage(image, 0, 0);
    const data = g.getImageData(0, 0, c.width, c.height).data, colors = new Set();
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    return [...colors];
  });
}

async function wirePreviewHost(page, host) {
  await page.exposeFunction('requestFilePreview', message => host.previewFile(message.path, message.requestId, false, false, message.fallbackPaths, message.imageSize));
  await page.evaluate(() => {
    const push = window.sent.push.bind(window.sent);
    window.sent.push = (...items) => {
      for (const message of items) if (message.type === 'previewFile') void window.requestFilePreview(message);
      return push(...items);
    };
  });
}

async function frameClip(lightbox) {
  const b = await lightbox.locator('.image-lightbox-frame').boundingBox();
  return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: b.width + 16, height: b.height + 16 };
}

let browser, host;
try {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
  const { page, problems } = await openChat(browser, { width: 900, height: 820, realTime: true, scale: 2 });
  if (pngArg) await fs.copyFile(pngArg, pngFile);
  else {
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 360; c.height = 220;
      const g = c.getContext('2d');
      g.lineWidth = 18; g.lineCap = 'round'; g.strokeStyle = '#000';
      g.beginPath(); g.moveTo(30, 170); g.bezierCurveTo(120, 10, 220, 10, 330, 150); g.stroke();
      return c.toDataURL('image/png').split(',')[1];
    });
    await fs.writeFile(pngFile, Buffer.from(png, 'base64'));
  }
  const jpg = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 240; c.height = 160;
    const g = c.getContext('2d');
    g.fillStyle = '#334155'; g.fillRect(0, 0, 240, 160);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  await fs.writeFile(jpgFile, Buffer.from(jpg, 'base64'));

  const { ChatWindowHost } = createRequire(import.meta.url)('../extension');
  const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  host = Object.assign(Object.create(ChatWindowHost.prototype), { deps: { workspaceDir: root }, panel: { webview: { postMessage: send } } });
  await wirePreviewHost(page, host);
  await send({ type: 'chatLoaded', chat: { id: 'preview-colors', messages: [
    { role: 'user', text: 'Show all.' },
    { role: 'assistant', agent: 'codex', text: '![mark.svg](mark.svg)\n\n![mark.png](mark.png)\n\n![photo.jpg](photo.jpg)\n\n![rule.svg](rule.svg)' },
  ] } });

  const lightbox = page.locator('.image-lightbox.is-open');
  const bar = lightbox.locator('.image-color-bar');
  const img = lightbox.locator('.image-zoom-viewport img');
  const pop = page.locator('.image-lightbox .markup-wheel-pop');

  // 1. SVG preview: Fill + Background + Reset.
  await page.locator('.chat-image-card.is-svg .chat-image-stage').first().click();
  await bar.waitFor();
  assert.deepEqual(await bar.locator('.image-color-label').allTextContents(), ['Fill', 'Background']);
  assert.equal(await bar.getByRole('button', { name: 'Reset preview colors' }).isDisabled(), true);
  const originalSrc = await img.getAttribute('src');
  assert.match(originalSrc, /^data:image\/svg\+xml/);

  // Clicking the Fill wheel opens it; switching straight to Background keeps it open and repositions above the pill.
  await bar.getByRole('button', { name: 'Fill color wheel' }).click();
  await pop.waitFor();
  await pop.getByRole('button', { name: 'Coral' }).click();
  await page.waitForFunction(() => document.querySelector('.image-lightbox .image-zoom-viewport img')?.src.startsWith('blob:'));
  assert.equal(await bar.getByLabel('Fill hex color').inputValue(), '#FF6B6B');
  await bar.getByRole('button', { name: 'Background color wheel' }).click();
  assert.equal(await pop.isVisible(), true, 'switching wheels keeps the popover open');
  assert.equal(await bar.getByRole('button', { name: 'Background color wheel' }).getAttribute('aria-expanded'), 'true');
  assert.equal(await bar.getByRole('button', { name: 'Fill color wheel' }).getAttribute('aria-expanded'), 'false');
  await pop.getByRole('button', { name: 'White' }).click();
  assert.equal(await bar.getByLabel('Background hex color').inputValue(), '#FFFFFF');

  // Focusing inside the wheel and pressing Escape closes the wheel and restores focus to its trigger button.
  await pop.locator('.markup-wheel-hex').focus();
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden' });
  assert.equal(await lightbox.count(), 1, 'Escape closes the wheel before the preview');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Background color wheel');

  // Typed hex works too, and the tinted pixels carry exactly that colour.
  await bar.getByLabel('Fill hex color').fill('#d9480f');
  await bar.getByLabel('Background hex color').fill('#fff4e6');
  await page.waitForFunction(() => {
    const image = document.querySelector('.image-lightbox .image-zoom-viewport img');
    return image.complete && image.naturalWidth && image.style.backgroundColor === 'rgb(255, 244, 230)';
  });
  await page.waitForTimeout(150);
  assert.deepEqual(await uniqueOpaqueColors(img), ['217,72,15'], 'every opaque pixel takes the fill');

  await bar.getByRole('button', { name: 'Background color wheel' }).click();
  await pop.waitFor();
  await page.waitForTimeout(250);
  const popBox = await pop.boundingBox();
  const barBox = await bar.boundingBox();
  assert.ok(barBox.y - (popBox.y + popBox.height) >= 10, `wheel sits cleanly above pill (gap=${Math.round(barBox.y - (popBox.y + popBox.height))}px)`);
  await page.screenshot({ path: path.join(out, 'svg-wheel.png'), clip: await frameClip(lightbox) });
  await page.mouse.click(8, 8);
  await pop.waitFor({ state: 'hidden' });
  assert.equal(await lightbox.count(), 1, 'a click that dismisses the wheel leaves the preview open');
  await page.screenshot({ path: path.join(out, 'svg-tinted.png'), clip: await frameClip(lightbox) });

  await bar.getByRole('button', { name: 'Reset preview colors' }).click();
  assert.equal(await img.getAttribute('src'), originalSrc);
  assert.equal(await img.evaluate(image => image.style.background), '');
  assert.equal(await bar.getByLabel('Fill hex color').inputValue(), '');
  assert.equal(await bar.getByRole('button', { name: 'Reset preview colors' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  await page.locator('.image-lightbox').waitFor({ state: 'detached' });

  // 2. 1D horizontal SVG line still tints cleanly (userSpaceOnUse filter bounds).
  await page.locator('.chat-image-card.is-svg .chat-image-stage').nth(1).click();
  await bar.waitFor();
  await bar.getByLabel('Fill hex color').fill('#0a84ff');
  await page.waitForFunction(() => document.querySelector('.image-lightbox .image-zoom-viewport img')?.src.startsWith('blob:'));
  await page.waitForTimeout(100);
  assert.deepEqual(await uniqueOpaqueColors(img), ['10,132,255'], '1D horizontal line tints without clipping');
  await page.keyboard.press('Escape');
  await page.locator('.image-lightbox').waitFor({ state: 'detached' });

  // 3. PNG gets Background only, with White preset and hex field.
  await page.locator('.chat-image-card:not(.is-svg) .chat-image-stage').first().click();
  await bar.waitFor();
  assert.deepEqual(await bar.locator('.image-color-label').allTextContents(), ['Background']);
  await bar.getByLabel('Background hex color').fill('#ffffff');
  await bar.getByLabel('Background hex color').blur();
  await page.waitForFunction(() => document.querySelector('.image-lightbox .image-zoom-viewport img')?.style.backgroundColor === 'rgb(255, 255, 255)');
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(out, 'png-background.png'), clip: await frameClip(lightbox) });
  await page.keyboard.press('Escape');
  await page.locator('.image-lightbox').waitFor({ state: 'detached' });

  // 4. Non-PNG raster (JPEG) does not show the color bar.
  await page.locator('.chat-image-card:not(.is-svg) .chat-image-stage').nth(1).click();
  await lightbox.waitFor();
  assert.equal(await bar.count(), 0, 'JPEG preview omits the colour bar');
  await page.keyboard.press('Escape');
  await page.locator('.image-lightbox').waitFor({ state: 'detached' });

  // 5. Light theme + narrow width (440px) visual check.
  const light = await openChat(browser, { width: 440, height: 760, realTime: true, scale: 2 });
  await light.page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
  const lightHost = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root },
    panel: { webview: { postMessage: data => light.page.evaluate(d => window.dispatchEvent(new MessageEvent('message', { data: d })), data) } },
  });
  await wirePreviewHost(light.page, lightHost);
  await light.page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), {
    type: 'chatLoaded',
    chat: { id: 'preview-colors-light', messages: [{ role: 'assistant', agent: 'codex', text: '![mark.svg](mark.svg)' }] },
  });
  await light.page.locator('.chat-image-card.is-svg .chat-image-stage').click();
  const lightBox = light.page.locator('.image-lightbox.is-open');
  const lightBar = lightBox.locator('.image-color-bar');
  await lightBar.waitFor();
  await lightBar.getByLabel('Fill hex color').fill('#1e293b');
  await lightBar.getByLabel('Background hex color').fill('#f8fafc');
  await lightBar.getByLabel('Background hex color').blur();
  await lightBar.getByRole('button', { name: 'Background color wheel' }).click();
  await lightBox.locator('.markup-wheel-pop').waitFor();
  await light.page.waitForTimeout(250);
  await light.page.screenshot({ path: path.join(out, 'svg-light-narrow.png'), clip: await frameClip(lightBox) });
  assert.deepEqual(light.problems, []);
  lightHost.closeSvgPreviews?.();

  // 6. The markup editor still drives the same wheel.
  await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 200; c.height = 120;
    window.attachmentMarkup.open({ src: c.toDataURL(), name: 'blank.png', items: [] });
  });
  await page.locator('.markup-editor.is-open').waitFor();
  await page.locator('.markup-editor').getByRole('button', { name: 'Color wheel', exact: true }).click();
  await page.locator('.markup-editor .markup-wheel-pop .markup-wheel-hex').fill('#123456');
  await page.waitForFunction(() => document.querySelector('.markup-editor .markup-wheel-btn')?.style.getPropertyValue('--custom-color') === '#123456');

  assert.deepEqual(problems, []);
  console.log(`image preview colours OK → ${out}`);
} finally {
  host?.closeSvgPreviews?.();
  await browser?.close();
  await fs.rm(root, { recursive: true, force: true });
}
