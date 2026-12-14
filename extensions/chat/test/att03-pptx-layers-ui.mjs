import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { packStoredZip } = require('../lib/office-preview.js');

const shots = path.resolve(fileURLToPath(new URL('../../../out/ui-review/att03/', import.meta.url)));
fs.mkdirSync(shots, { recursive: true });

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

// Clean vector backdrop embedded as an SVG image inside ppt/media/hero.svg
const HERO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#172554"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
    <radialGradient id="glow" cx="78%" cy="24%" r="48%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <rect width="1280" height="720" fill="url(#glow)"/>
  <g stroke="#94a3b8" stroke-opacity="0.12" stroke-width="1">
    <line x1="0" y1="180" x2="1280" y2="180"/><line x1="0" y1="360" x2="1280" y2="360"/><line x1="0" y1="540" x2="1280" y2="540"/>
    <line x1="320" y1="0" x2="320" y2="720"/><line x1="640" y1="0" x2="640" y2="720"/><line x1="960" y1="0" x2="960" y2="720"/>
  </g>
</svg>`;

function buildDemoPptxDataUri() {
  const presXml = `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation ${NS}>
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`;

  const presRelsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`;

  const slide1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS}>
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>

      <!-- z=0: Full-bleed background image -->
      <p:pic>
        <p:nvPicPr><p:cNvPr id="2" name="Hero Backdrop" descr="Grid gradient backdrop"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId1"/></p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm>
          <a:prstGeom prst="rect"/>
        </p:spPr>
      </p:pic>

      <!-- z=1: Covered text box hidden completely behind Executive Card -->
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Hidden Revenue Note"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="1097280" y="2331720"/><a:ext cx="5120640" cy="1920240"/></a:xfrm>
          <a:prstGeom prst="rect"/>
          <a:solidFill><a:srgbClr val="1E3A5F"/></a:solidFill>
          <a:ln w="12700"><a:solidFill><a:srgbClr val="38BDF8"/></a:solidFill></a:ln>
        </p:spPr>
        <p:txBody>
          <a:p><a:r><a:rPr b="1" sz="1800"><a:solidFill><a:srgbClr val="E0F2FE"/></a:solidFill></a:rPr><a:t>Q4 Revenue: $4.2M (+28% YoY)</a:t></a:r></a:p>
          <a:p><a:r><a:rPr sz="1300"><a:solidFill><a:srgbClr val="BAE6FD"/></a:solidFill></a:rPr><a:t>Enterprise renewals drove net retention to 124%</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>

      <!-- z=2: Opaque foreground rounded card completely covering Hidden Revenue Note -->
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Executive Card"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="731520" y="1988820"/><a:ext cx="5852160" cy="2743200"/></a:xfrm>
          <a:prstGeom prst="roundRect"/>
          <a:solidFill><a:srgbClr val="1E293B"/></a:solidFill>
          <a:ln w="19050"><a:solidFill><a:srgbClr val="475569"/></a:solidFill></a:ln>
        </p:spPr>
        <p:txBody>
          <a:p><a:r><a:rPr b="1" sz="2000"><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></a:rPr><a:t>Executive Summary</a:t></a:r></a:p>
          <a:p><a:r><a:rPr sz="1300"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:rPr><a:t>All core product milestones shipped ahead of plan.</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>

      <!-- z=3: Title header -->
      <p:sp>
        <p:nvSpPr><p:cNvPr id="5" name="Title 1"/><p:cNvSpPr txBox="1"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="731520" y="480060"/><a:ext cx="10728960" cy="1097280"/></a:xfrm>
          <a:prstGeom prst="rect"/>
        </p:spPr>
        <p:txBody>
          <a:p><a:r><a:rPr b="1" sz="3000"><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></a:rPr><a:t>Q4 Board Review</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>

      <!-- z=4: Grouped callout on the right side -->
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="6" name="KPI Callout Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr>
          <a:xfrm>
            <a:off x="7315200" y="2057400"/>
            <a:ext cx="4145280" cy="2606040"/>
            <a:chOff x="0" y="0"/>
            <a:chExt cx="1000" cy="1000"/>
          </a:xfrm>
        </p:grpSpPr>
        <!-- z=5: Child status pill -->
        <p:sp>
          <p:nvSpPr><p:cNvPr id="7" name="Status Pill"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="0" y="0"/><a:ext cx="520" cy="300"/></a:xfrm>
            <a:prstGeom prst="roundRect"/>
            <a:solidFill><a:srgbClr val="059669"/></a:solidFill>
          </p:spPr>
          <p:txBody>
            <a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1" sz="1300"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>ON TRACK</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
        <!-- z=6: Child caption card -->
        <p:sp>
          <p:nvSpPr><p:cNvPr id="8" name="Growth Caption"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="0" y="390"/><a:ext cx="1000" cy="610"/></a:xfrm>
            <a:prstGeom prst="roundRect"/>
            <a:solidFill><a:srgbClr val="172554"/></a:solidFill>
            <a:ln w="12700"><a:solidFill><a:srgbClr val="3B82F6"/></a:solidFill></a:ln>
          </p:spPr>
          <p:txBody>
            <a:p><a:r><a:rPr b="1" sz="1800"><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></a:rPr><a:t>+28% QoQ ARR</a:t></a:r></a:p>
            <a:p><a:r><a:rPr sz="1200"><a:solidFill><a:srgbClr val="93C5FD"/></a:solidFill></a:rPr><a:t>32 enterprise logos closed</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
      </p:grpSp>
    </p:spTree>
  </p:cSld>
</p:sld>`;

  const slide1RelsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/hero.svg"/>
</Relationships>`;

  const slide2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS}>
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="20" name="Title 2"/><p:cNvSpPr txBox="1"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="731520" y="685800"/><a:ext cx="10728960" cy="1200000"/></a:xfrm></p:spPr>
      <p:txBody><a:p><a:r><a:rPr b="1" sz="2800"><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></a:rPr><a:t>2027 Product Priorities</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  const zipBuf = packStoredZip([
    { name: 'ppt/presentation.xml', data: Buffer.from(presXml, 'utf8') },
    { name: 'ppt/_rels/presentation.xml.rels', data: Buffer.from(presRelsXml, 'utf8') },
    { name: 'ppt/slides/slide1.xml', data: Buffer.from(slide1Xml, 'utf8') },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: Buffer.from(slide1RelsXml, 'utf8') },
    { name: 'ppt/media/hero.svg', data: Buffer.from(HERO_SVG, 'utf8') },
    { name: 'ppt/slides/slide2.xml', data: Buffer.from(slide2Xml, 'utf8') },
  ]);

  return {
    size: zipBuf.length,
    uri: `data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${zipBuf.toString('base64')}`,
  };
}

const demoPptx = buildDemoPptxDataUri();

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 1024, height: 820 });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }

    await page.evaluate(({ uri, size }) => {
      const file = { name: 'q4-board-review.pptx', path: 'q4-board-review.pptx', size, uri };
      const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
      post({ type: 'userMessage', text: 'Inspect deck layers', files: [file] });
      post({ type: 'attachmentSaved', attachment: file });
    }, demoPptx);

    await page.locator('.msg-attachments .attachment-chip').first().click();
    await page.waitForSelector('.pptx-layers-list .pptx-layer-row');

    // Verify top-to-bottom stacking order with indented group children
    const rowsMeta = await page.locator('.pptx-layer-row').evaluateAll((rows) =>
      rows.map((r) => ({
        name: r.querySelector('.pptx-row-name')?.textContent || '',
        kind: r.dataset.layerKind,
        z: Number(r.dataset.zIndex),
        nested: r.classList.contains('is-nested'),
        covered: Boolean(r.querySelector('.pptx-row-covered')),
      })),
    );
    assert.equal(rowsMeta.length, 7);
    assert.deepEqual(
      rowsMeta.map((r) => [r.kind, r.z, r.nested]),
      [
        ['group', 4, false],
        ['text', 6, true],
        ['shape', 5, true],
        ['text', 3, false],
        ['shape', 2, false],
        ['text', 1, false],
        ['image', 0, false],
      ],
    );
    const coveredRowMeta = rowsMeta.find((r) => r.z === 1);
    assert.equal(coveredRowMeta.covered, true, 'Hidden Revenue Note must be flagged as covered');

    // 1. Select the covered text box from the Layers list and confirm it highlights above the covering card
    await page.locator('.pptx-layer-row[data-z-index="1"]').click();
    await page.waitForSelector('.pptx-selection-box');
    const tagText = await page.locator('.pptx-selection-tag').textContent();
    assert.match(tagText, /Hidden Revenue Note.*z=1/);
    const selBarText = await page.locator('.pptx-selection-bar').textContent();
    assert.match(selBarText, /Q4 Revenue: \$4\.2M/);
    assert.equal(await page.locator('.pptx-sel-btn[data-action="copy-layer-text"]').count(), 1);
    assert.equal(await page.locator('.pptx-sel-btn[data-action="quote-layer-text"]').count(), 1);

    if (theme === 'dark') {
      await page.locator('.doc-preview').first().screenshot({ path: path.join(shots, 'pptx-layers-selected-dark.png') });
    }

    // 2. Verify direct click + Alt+Click cycling underneath on the slide
    const canvasBox = await page.locator('.pptx-canvas').boundingBox();
    assert.ok(canvasBox && canvasBox.width > 300);
    // Point at (28%, 48%) hits Executive Card (z=2), Hidden Revenue Note (z=1), Hero Backdrop (z=0)
    const hitX = canvasBox.x + canvasBox.width * 0.28;
    const hitY = canvasBox.y + canvasBox.height * 0.48;
    await page.mouse.click(hitX, hitY);
    assert.match(await page.locator('.pptx-selection-tag').textContent(), /Executive Card.*z=2/);

    await page.keyboard.down('Alt');
    await page.mouse.click(hitX, hitY);
    await page.keyboard.up('Alt');
    assert.match(await page.locator('.pptx-selection-tag').textContent(), /Hidden Revenue Note.*z=1/);

    await page.locator('.pptx-cycle-btn').click();
    assert.match(await page.locator('.pptx-selection-tag').textContent(), /Hero Backdrop.*z=0/);

    // 3. Verify ArrowUp / ArrowDown keyboard navigation + Escape clears selection
    await page.locator('.pptx-layers-list').focus();
    await page.keyboard.press('ArrowUp');
    assert.match(await page.locator('.pptx-selection-tag').textContent(), /Hidden Revenue Note.*z=1/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.pptx-selection-box').count(), 0);
    assert.equal(await page.locator('.pptx-selection-bar').isHidden(), true);

    // 4. Toggle Fan out: verify layers separate cleanly and covered layer is directly clickable!
    await page.locator('.pptx-ctrl-btn[data-action="toggle-fanout"]').click();
    await page.waitForSelector('.doc-slides.is-fanned');
    // Wait for CSS fan-out transform to settle
    await page.waitForTimeout(420);

    const rects = await page.evaluate(() => {
      const box = (z) => {
        const el = document.querySelector(`.pptx-layer[data-z-index="${z}"]`);
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      };
      return { z0: box(0), z1: box(1), z2: box(2) };
    });
    const dx = Math.abs(rects.z2.x - rects.z1.x);
    const dy = Math.abs(rects.z2.y - rects.z1.y);
    assert.ok(dx > 12 || dy > 10, `expected fanned layers to separate visually, got dx=${dx.toFixed(1)}, dy=${dy.toFixed(1)}`);

    // Click the covered layer (z=1) directly in fanned-out view via its visually exposed corner/region
    const coveredClickPt = await page.evaluate(() => {
      const target = document.querySelector('.pptx-layer[data-z-index="1"]');
      const r = target.getBoundingClientRect();
      // Sample a grid across z=1's bounding box to find a point directly hitting z=1 (proving it is unobstructed and clickable!)
      for (let fy = 0.85; fy >= 0.15; fy -= 0.1) {
        for (let fx = 0.12; fx <= 0.88; fx += 0.08) {
          const x = r.left + r.width * fx;
          const y = r.top + r.height * fy;
          const hit = document.elementFromPoint(x, y);
          if (hit && target.contains(hit)) return { x, y };
        }
      }
      return null;
    });
    assert.ok(coveredClickPt, 'covered text layer (z=1) must have a directly clickable exposed area in Fan out view');
    await page.mouse.click(coveredClickPt.x, coveredClickPt.y);
    await page.waitForTimeout(260);

    const selectedZ = await page.locator('.pptx-layer.is-selected').getAttribute('data-z-index');
    assert.equal(selectedZ, '1', 'clicking exposed covered layer in Fan out view must select z=1');
    const dimmedOpacity = await page.locator('.pptx-layer[data-z-index="2"]').evaluate((n) => Number(getComputedStyle(n).opacity));
    const activeOpacity = await page.locator('.pptx-layer[data-z-index="1"]').evaluate((n) => Number(getComputedStyle(n).opacity));
    assert.ok(activeOpacity > 0.95 && dimmedOpacity < 0.6, `selected layer should pop (${activeOpacity}) while non-selected dims (${dimmedOpacity})`);

    await page.locator('.doc-preview').first().screenshot({ path: path.join(shots, `pptx-layers-fanned-${theme}.png`) });

    // 5. Verify reduced-effects fallback (flat diagonal offsets, no 3D perspective, no transition)
    if (theme === 'dark') {
      await page.evaluate(() => document.body.classList.add('reduced-effects'));
      const reducedCheck = await page.evaluate(() => {
        const stage = document.querySelector('.pptx-stage');
        const layer = document.querySelector('.pptx-layer[data-z-index="1"]');
        return {
          perspective: getComputedStyle(stage).perspective,
          transform: getComputedStyle(layer).transform,
          transitionDuration: getComputedStyle(layer).transitionDuration,
        };
      });
      assert.equal(reducedCheck.perspective, 'none', 'reduced-effects must disable 3D perspective');
      assert.ok(!reducedCheck.transform.startsWith('matrix3d('), `reduced-effects must use flat 2D offset, got ${reducedCheck.transform}`);
      assert.equal(reducedCheck.transitionDuration, '0s', 'reduced-effects must disable transitions');
      await page.evaluate(() => document.body.classList.remove('reduced-effects'));

      // 6. Verify Layers panel toggle collapses and expands cleanly
      await page.locator('.pptx-ctrl-btn[data-action="toggle-layers"]').click();
      assert.equal(await page.locator('.pptx-layers-panel').isHidden(), true);
      await page.locator('.pptx-ctrl-btn[data-action="toggle-layers"]').click();
      assert.equal(await page.locator('.pptx-layers-panel').isHidden(), false);

      // 7. Verify Quote in chat inserts selected text into composer
      await page.locator('.pptx-sel-btn[data-action="quote-layer-text"]').click();
      const composerVal = await page.locator('#promptInput').inputValue();
      assert.match(composerVal, /q4-board-review\.pptx.*Slide 1.*Hidden Revenue Note.*z=1/);
      assert.match(composerVal, /Q4 Revenue: \$4\.2M/);
    }

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('att03-pptx-layers-ui ok');
} finally {
  await browser.close();
}
