import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.argv[2] || 'out/ui-review/viewed-images');
fs.mkdirSync(outDir, { recursive: true });

const svgUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

// Three clean test renders matching the mixed aspect ratios (1:1, 1:1, 16:9) of real Blender/CAD previews.
const IMG_CHEESE = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
  <rect width="240" height="240" fill="#1e2026"/>
  <defs><radialGradient id="g1" cx="42%" cy="38%" r="60%"><stop offset="0%" stop-color="#ffe066"/><stop offset="70%" stop-color="#f5a623"/><stop offset="100%" stop-color="#d47a0a"/></radialGradient></defs>
  <ellipse cx="122" cy="126" rx="74" ry="74" fill="#c76e06"/>
  <ellipse cx="116" cy="118" rx="74" ry="74" fill="url(#g1)"/>
  <circle cx="96" cy="92" r="14" fill="#d9820b"/><circle cx="136" cy="108" r="18" fill="#d9820b"/>
  <circle cx="102" cy="144" r="12" fill="#d9820b"/><circle cx="144" cy="150" r="10" fill="#d9820b"/>
  <circle cx="78" cy="120" r="8" fill="#d9820b"/>
</svg>`);

const IMG_MOUSE = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
  <rect width="240" height="240" fill="#9fb0b7"/>
  <circle cx="70" cy="84" r="42" fill="#d4d2d5"/><circle cx="70" cy="84" r="28" fill="#f3b6c6"/>
  <circle cx="170" cy="84" r="42" fill="#d4d2d5"/><circle cx="170" cy="84" r="28" fill="#f3b6c6"/>
  <ellipse cx="120" cy="136" rx="58" ry="52" fill="#d4d2d5"/>
  <circle cx="98" cy="130" r="13" fill="#232530"/><circle cx="94" cy="125" r="4.5" fill="#fff"/>
  <circle cx="142" cy="130" r="13" fill="#232530"/><circle cx="138" cy="125" r="4.5" fill="#fff"/>
  <ellipse cx="120" cy="152" rx="11" ry="8" fill="#ea8aa6"/>
</svg>`);

const IMG_COURSE = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="420" height="240" viewBox="0 0 420 240">
  <rect width="420" height="240" fill="#b4d0d6"/>
  <polygon points="88,78 332,78 420,240 0,240" fill="#d9c6a3"/>
  <line x1="120" y1="78" x2="60" y2="240" stroke="#c8b28e" stroke-width="2"/>
  <line x1="210" y1="78" x2="210" y2="240" stroke="#c8b28e" stroke-width="2"/>
  <line x1="300" y1="78" x2="360" y2="240" stroke="#c8b28e" stroke-width="2"/>
  <rect x="112" y="128" width="136" height="26" rx="4" fill="#59c3aa"/>
  <rect x="182" y="100" width="118" height="22" rx="4" fill="#59c3aa"/>
  <rect x="150" y="76" width="66" height="14" rx="3" fill="#e26d5c"/>
  <rect x="242" y="76" width="54" height="14" rx="3" fill="#e26d5c"/>
  <line x1="164" y1="44" x2="164" y2="76" stroke="#666" stroke-width="2.5"/>
  <polygon points="164,44 184,51 164,58" fill="#e26d5c"/>
  <line x1="268" y1="44" x2="268" y2="76" stroke="#666" stroke-width="2.5"/>
  <polygon points="268,44 288,51 268,58" fill="#59c3aa"/>
</svg>`);

const IMG_OVERVIEW = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="380" height="240" viewBox="0 0 380 240">
  <rect width="380" height="240" fill="#181b22"/>
  <rect x="24" y="24" width="156" height="90" rx="10" fill="#252a36" stroke="#3b82f6" stroke-width="2"/>
  <rect x="200" y="24" width="156" height="90" rx="10" fill="#252a36" stroke="#374151" stroke-width="2"/>
  <rect x="24" y="128" width="332" height="88" rx="10" fill="#202531" stroke="#374151" stroke-width="2"/>
  <circle cx="102" cy="69" r="22" fill="#3b82f6"/>
  <circle cx="278" cy="69" r="22" fill="#10b981"/>
</svg>`);

const FIXTURES: Record<string, { uri?: string; error?: string; mime?: string }> = {
  'renders/cheese.png': { uri: IMG_CHEESE, mime: 'image/png' },
  'renders/mouse.png': { uri: IMG_MOUSE, mime: 'image/png' },
  'renders/course.png': { uri: IMG_COURSE, mime: 'image/png' },
  'renders/overview.png': { uri: IMG_OVERVIEW, mime: 'image/png' },
  'renders/missing.png': { error: 'File not found' },
};

const send = (page: any, data: Record<string, unknown>) =>
  page.evaluate((msg: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

async function installPreviewMock(page: any) {
  await page.evaluate((fixtures: typeof FIXTURES) => {
    const win = window as any;
    const origPush = win.sent.push.bind(win.sent);
    win.sent.push = (...args: any[]) => {
      const res = origPush(...args);
      for (const m of args) {
        if (m?.type === 'previewFile' && m.requestId) {
          const hit = fixtures[m.path] || { error: 'Not found' };
          setTimeout(() => {
            window.dispatchEvent(new MessageEvent('message', {
              data: {
                type: 'filePreview',
                requestId: m.requestId,
                path: m.path,
                name: String(m.path).split('/').pop(),
                ...(hit.uri ? { uri: hit.uri, mime: hit.mime || 'image/png', kind: 'image' } : { error: hit.error }),
              },
            }));
          }, 10);
        }
      }
      return res;
    };
  }, FIXTURES);
}

async function openImageSteps(page) {
  const parents = page.locator('details.work-summary:not([open])').filter({ has: page.locator('.tool-viewed-images') });
  while (await parents.count()) await parents.first().locator(':scope > summary').click({ timeout: 3000 });
  await page.locator('.tool-viewed-images > summary').click({ timeout: 3000 });
}

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--disable-gpu'],
});
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 620, height: 700, scale: 2, realTime: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    await installPreviewMock(page);
    await page.evaluate(() => { document.body.dataset.detailLevel = '3'; });

    await send(page, { type: 'userMessage', text: 'Build the mouse course prototype in Blender and verify the renders.' });
    await send(page, { type: 'routing', agentId: 'codex', modelLabel: 'Codex' });
    await send(page, { type: 'thought', text: 'Building mouse course prototype', agent: 'codex' });
    await send(page, { type: 'tool_start', toolId: 'sh1', name: 'bash', command: 'blender -b scene.blend -P render.py', agent: 'codex' });
    await send(page, { type: 'tool_end', toolId: 'sh1', output: 'Rendered 3 views', agent: 'codex' });

    // Three consecutive image views (Codex view_file / Claude Read / Gemini read_file) should coalesce into one strip.
    await send(page, { type: 'tool_start', toolId: 'iv1', name: 'view_file', command: 'renders/cheese.png', file: 'renders/cheese.png', agent: 'codex' });
    assert.equal(await page.locator('.tool-viewed-images .viewed-images-title').textContent(), 'Viewing image');

    await send(page, { type: 'tool_start', toolId: 'iv2', name: 'Read', command: 'renders/mouse.png', file: 'renders/mouse.png', agent: 'codex' });
    await send(page, { type: 'tool_start', toolId: 'iv3', name: 'read_file', command: 'renders/course.png', file: 'renders/course.png', agent: 'codex' });
    assert.equal(await page.locator('.tool-viewed-images').count(), 1, 'consecutive image views coalesce into one card');
    assert.equal(await page.locator('.tool-viewed-images .viewed-images-title').textContent(), 'Viewing 3 images');

    await send(page, { type: 'tool_end', toolId: 'iv1', output: '', agent: 'codex' });
    await send(page, { type: 'tool_end', toolId: 'iv2', output: '', agent: 'codex' });
    await send(page, { type: 'tool_end', toolId: 'iv3', output: '', agent: 'codex' });
    assert.equal(await page.locator('.tool-viewed-images .viewed-images-title').textContent(), 'Viewed 3 images');

    await send(page, {
      type: 'delta',
      text: 'The Blender models now have a first pass. The cheese has recessed holes, the mouse head proportions are clean, and the course track has aligned obstacles.',
      model: 'codex',
    });
    await send(page, { type: 'turn_complete', durationMs: 4200 });

    // Wait for all 3 thumbnails to load.
    await page.waitForFunction(() => document.querySelectorAll('.viewed-images-tile.is-loaded img').length === 3);
    await page.waitForTimeout(120);

    // The completed turn folds its older images. Open them as a reader would.
    const group = page.locator('.tool-viewed-images');
    assert.equal(await group.count(), 1);
    assert.equal(await group.evaluate((el) => (el as HTMLDetailsElement).open), false, 'folded after the final answer');
    await openImageSteps(page);
    assert.equal(await group.isVisible(), true, 'visible at detail level 3 after turnComplete');

    // Verify natural aspect ratios: tile 1 & 2 square (~88x88), tile 3 wide (~154x88).
    const boxes = await page.locator('.viewed-images-tile').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      }),
    );
    assert.equal(boxes.length, 3);
    assert.ok(Math.abs(boxes[0].w - boxes[0].h) <= 4, `tile 0 should be square, got ${JSON.stringify(boxes[0])}`);
    assert.ok(Math.abs(boxes[1].w - boxes[1].h) <= 4, `tile 1 should be square, got ${JSON.stringify(boxes[1])}`);
    assert.ok(boxes[2].w > boxes[2].h * 1.4, `tile 2 should preserve wide aspect ratio, got ${JSON.stringify(boxes[2])}`);
    assert.equal(boxes[0].h, boxes[2].h, 'all tiles share uniform height');

    // Tight crop around the viewed-images block + surrounding step & reply.
    const turnBox = await page.locator('.turn').last().boundingBox();
    const groupBox = await group.boundingBox();
    assert.ok(turnBox && groupBox);
    const clipY = Math.max(0, groupBox.y - 44);
    const clipH = Math.min(700 - clipY, groupBox.height + 112);
    await page.screenshot({
      path: path.join(outDir, `viewed-images-${theme}.png`),
      clip: { x: Math.max(0, turnBox.x - 4), y: clipY, width: Math.min(620, turnBox.width + 8), height: clipH },
      animations: 'disabled',
    });

    // Clicking a thumbnail opens a turn-wide gallery lightbox with left/right edge arrows, top counter, and ArrowLeft/ArrowRight navigation.
    await page.locator('.viewed-images-tile').nth(1).click();
    const lb = page.locator('.image-lightbox.is-gallery').first();
    await lb.waitFor({ state: 'visible', timeout: 3000 });
    assert.equal((await lb.locator('.image-lightbox-count').textContent())?.trim(), '2 / 3');
    assert.match((await lb.locator('.image-lightbox-caption').textContent()) || '', /mouse\.png/);
    assert.equal(await lb.locator('.image-lightbox-edge.is-prev').isVisible(), true, 'left edge arrow visible');
    assert.equal(await lb.locator('.image-lightbox-edge.is-next').isVisible(), true, 'right edge arrow visible');
    assert.equal(await lb.locator('.image-lightbox-edge.is-prev').getAttribute('aria-disabled'), 'false');
    assert.equal(await lb.locator('.image-lightbox-edge.is-next').getAttribute('aria-disabled'), 'false');

    await page.waitForTimeout(160);
    await lb.screenshot({ path: path.join(outDir, `viewed-images-gallery-${theme}.png`), animations: 'disabled' });

    // Right edge arrow -> 3 / 3 (course.png), next disabled at end.
    await lb.locator('.image-lightbox-edge.is-next').click();
    assert.equal((await lb.locator('.image-lightbox-count').textContent())?.trim(), '3 / 3');
    assert.match((await lb.locator('.image-lightbox-caption').textContent()) || '', /course\.png/);
    assert.equal(await lb.locator('.image-lightbox-edge.is-next').getAttribute('aria-disabled'), 'true');

    // Keyboard ArrowLeft twice -> 2 / 3 -> 1 / 3 (cheese.png), prev disabled at start.
    await page.keyboard.press('ArrowLeft');
    assert.equal((await lb.locator('.image-lightbox-count').textContent())?.trim(), '2 / 3');
    await page.keyboard.press('ArrowLeft');
    assert.equal((await lb.locator('.image-lightbox-count').textContent())?.trim(), '1 / 3');
    assert.match((await lb.locator('.image-lightbox-caption').textContent()) || '', /cheese\.png/);
    assert.equal(await lb.locator('.image-lightbox-edge.is-prev').getAttribute('aria-disabled'), 'true');

    // Keyboard ArrowRight -> 2 / 3.
    await page.keyboard.press('ArrowRight');
    assert.equal((await lb.locator('.image-lightbox-count').textContent())?.trim(), '2 / 3');

    await page.keyboard.press('Escape');
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.image-lightbox').count(), 0, 'Escape closes gallery lightbox');

    // Clicking the summary collapses and re-expands cleanly.
    await group.locator('> summary').click();
    assert.equal(await group.evaluate((el) => (el as HTMLDetailsElement).open), false, 'collapses on click');
    if (theme === 'dark') {
      const collapsedBox = await group.boundingBox();
      assert.ok(collapsedBox && collapsedBox.height < 42, `collapsed height should be compact, got ${collapsedBox?.height}`);
    }
    await group.locator('> summary').click();
    assert.equal(await group.evaluate((el) => (el as HTMLDetailsElement).open), true, 're-expands on click');

    // Detail level 1 ("answers only") hides the strip; level 2 & 5 show it.
    await page.evaluate(() => { document.body.dataset.detailLevel = '1'; });
    assert.equal(await group.isVisible(), false, 'hidden at detail level 1');
    await page.evaluate(() => { document.body.dataset.detailLevel = '2'; });
    assert.equal(await group.isVisible(), true, 'visible at detail level 2');
    await page.evaluate(() => { document.body.dataset.detailLevel = '5'; });
    assert.equal(await group.isVisible(), true, 'visible at detail level 5');

    assert.deepEqual(problems, [], `Unexpected webview errors (${theme}): ${JSON.stringify(problems)}`);
    await page.close();
  }

  // Narrow sidebar (360px) + missing image graceful fallback test.
  {
    const { page, problems } = await openChat(browser, { width: 360, height: 520, scale: 2, realTime: true });
    await installPreviewMock(page);
    await page.evaluate(() => { document.body.dataset.detailLevel = '3'; });
    await send(page, { type: 'userMessage', text: 'Check the renders' });
    await send(page, { type: 'routing', agentId: 'codex', modelLabel: 'Codex' });
    await send(page, { type: 'tool_start', toolId: 'n1', name: 'view_file', command: 'renders/cheese.png', file: 'renders/cheese.png', agent: 'codex' });
    await send(page, { type: 'tool_end', toolId: 'n1', output: '', agent: 'codex' });
    await send(page, { type: 'tool_start', toolId: 'n2', name: 'view_file', command: 'renders/course.png', file: 'renders/course.png', agent: 'codex' });
    await send(page, { type: 'tool_end', toolId: 'n2', output: '', agent: 'codex' });
    await send(page, { type: 'tool_start', toolId: 'n3', name: 'view_file', command: 'renders/missing.png', file: 'renders/missing.png', agent: 'codex' });
    await send(page, { type: 'tool_end', toolId: 'n3', output: '', agent: 'codex' });
    await send(page, { type: 'delta', text: 'Checked two renders; one file was missing.', model: 'codex' });
    await send(page, { type: 'turn_complete', durationMs: 1800 });

    await page.waitForFunction(() =>
      document.querySelectorAll('.viewed-images-tile.is-loaded img').length === 2
      && document.querySelectorAll('.viewed-images-tile.is-missing').length === 1,
    );
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no page horizontal overflow at 360px');

    await openImageSteps(page);
    await page.locator('.viewed-images-tile.is-missing').waitFor();
    const groupBox = await page.locator('.tool-viewed-images').boundingBox();
    assert.ok(groupBox);
    await page.screenshot({
      path: path.join(outDir, 'viewed-images-narrow.png'),
      clip: { x: 0, y: Math.max(0, groupBox.y - 14), width: 360, height: Math.min(520, groupBox.height + 64) },
      animations: 'disabled',
    });
    assert.deepEqual(problems, []);
    await page.close();
  }

  console.log(`viewed-images-ui: PASS (screenshots in ${outDir})`);
} finally {
  await browser.close();
}
