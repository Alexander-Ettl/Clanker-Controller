'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parsePptxSlide,
  parsePptxBytes,
  orderLayersForPanel,
  hitTestLayers,
  cycleLayerAtPoint,
  findOverlappingStack,
} = require('../webview-src/scripts/office-parsers.ts');
const { packStoredZip } = require('../lib/office-preview.ts');

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

// 1x1 blue PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==',
  'base64',
);

function buildSyntheticPptxBuffer() {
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
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>

      <!-- z=0: Full-bleed background image -->
      <p:pic>
        <p:nvPicPr><p:cNvPr id="2" name="Hero Backdrop" descr="Quarterly office backdrop"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId1"/></p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm>
          <a:prstGeom prst="rect"/>
        </p:spPr>
      </p:pic>

      <!-- z=1: Covered text box sitting directly behind the foreground Summary Card -->
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Secret KPI Note"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="1828800" y="2057400"/><a:ext cx="4876800" cy="1714500"/></a:xfrm>
          <a:prstGeom prst="rect"/>
        </p:spPr>
        <p:txBody>
          <a:p><a:r><a:rPr b="1" sz="2400"><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></a:rPr><a:t>Q4 Revenue: $4.2M (+28% YoY)</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>

      <!-- z=2: Opaque foreground rounded card completely covering Secret KPI Note -->
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Summary Card"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="1219200" y="1714500"/><a:ext cx="6096000" cy="2743200"/></a:xfrm>
          <a:prstGeom prst="roundRect"/>
          <a:solidFill><a:srgbClr val="1E293B"/></a:solidFill>
          <a:ln w="19050"><a:solidFill><a:srgbClr val="38BDF8"/></a:solidFill></a:ln>
        </p:spPr>
        <p:txBody>
          <a:p><a:r><a:rPr b="1" sz="2200"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Executive Overview</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>

      <!-- z=3: Grouped callout with scaled child coordinate space (chOff/chExt -> off/ext) -->
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="5" name="Callout Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr>
          <a:xfrm>
            <a:off x="7924800" y="1371600"/>
            <a:ext cx="3657600" cy="2743200"/>
            <a:chOff x="1000" y="2000"/>
            <a:chExt cx="1000" cy="1000"/>
          </a:xfrm>
        </p:grpSpPr>
        <!-- z=4: Child shape occupying top half of group -->
        <p:sp>
          <p:nvSpPr><p:cNvPr id="6" name="Badge Pill"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="1000" y="2000"/><a:ext cx="500" cy="400"/></a:xfrm>
            <a:prstGeom prst="roundRect"/>
            <a:solidFill><a:srgbClr val="3B82F6"/></a:solidFill>
          </p:spPr>
          <p:txBody>
            <a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>LIVE</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
        <!-- z=5: Child text box occupying bottom half of group -->
        <p:sp>
          <p:nvSpPr><p:cNvPr id="7" name="Callout Caption"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr>
            <a:xfrm><a:off x="1000" y="2500"/><a:ext cx="1000" cy="500"/></a:xfrm>
            <a:prstGeom prst="rect"/>
          </p:spPr>
          <p:txBody>
            <a:p><a:r><a:t>Updated weekly</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
      </p:grpSp>

      <!-- z=6: Table graphicFrame -->
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="8" name="Metrics Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="1219200" y="4800600"/><a:ext cx="9753600" cy="1508760"/></p:xfrm>
        <a:graphic><a:graphicData><a:tbl>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Metric</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Value</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>ARR</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>$12M</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        </a:tbl></a:graphicData></a:graphic>
      </p:graphicFrame>

      <!-- Empty slide number placeholder: must be skipped -->
      <p:sp>
        <p:nvSpPr><p:cNvPr id="99" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:p/></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;

  const slide1RelsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/hero.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`;

  const notes1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:notes ${NS}>
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Mention the hidden KPI box behind the summary card.</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;

  // Slide 2: layout placeholders without explicit xfrm (tests automatic fallback bounds & legacy items compat)
  const slide2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS}>
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="10" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Next Quarter Roadmap</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="11" name="Content Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:pPr lvl="0"><a:buChar char="•"/></a:pPr><a:r><a:t>Ship ATT-03 layer selector</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  return packStoredZip([
    { name: 'ppt/presentation.xml', data: Buffer.from(presXml, 'utf8') },
    { name: 'ppt/_rels/presentation.xml.rels', data: Buffer.from(presRelsXml, 'utf8') },
    { name: 'ppt/slides/slide1.xml', data: Buffer.from(slide1Xml, 'utf8') },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: Buffer.from(slide1RelsXml, 'utf8') },
    { name: 'ppt/media/hero.png', data: TINY_PNG },
    { name: 'ppt/notesSlides/notesSlide1.xml', data: Buffer.from(notes1Xml, 'utf8') },
    { name: 'ppt/slides/slide2.xml', data: Buffer.from(slide2Xml, 'utf8') },
  ]);
}

test('parsePptxBytes preserves stacking order, nested groups, images, shapes, tables, and notes', async () => {
  const bytes = buildSyntheticPptxBuffer();
  const parsed = await parsePptxBytes(bytes);

  assert.equal(parsed.slides.length, 2);
  assert.ok(Math.abs(parsed.slideSize.aspectRatio - 16 / 9) < 0.01);

  const s1 = parsed.slides[0];
  assert.equal(s1.background, '#0f172a');
  assert.equal(s1.notes, 'Mention the hidden KPI box behind the summary card.');
  assert.equal(s1.layers.length, 7, 'should extract image + covered text + card + group + 2 group children + table (skipping empty sldNum)');

  // Exact stacking order 0..6
  assert.deepEqual(
    s1.layers.map((l) => [l.zIndex, l.kind, l.rawName]),
    [
      [0, 'image', 'Hero Backdrop'],
      [1, 'text', 'Secret KPI Note'],
      [2, 'shape', 'Summary Card'],
      [3, 'group', 'Callout Group'],
      [4, 'shape', 'Badge Pill'],
      [5, 'text', 'Callout Caption'],
      [6, 'table', 'Metrics Table'],
    ],
  );

  // Stable unique layerIds
  const ids = new Set(s1.layers.map((l) => l.layerId));
  assert.equal(ids.size, 7);

  // Human-readable names include concise text preview when available
  const coveredText = s1.layers[1];
  assert.equal(coveredText.name, 'Secret KPI Note — Q4 Revenue: $4.2M (+28% YoY)');
  assert.equal(coveredText.textPreview, 'Q4 Revenue: $4.2M (+28% YoY)');
  assert.equal(coveredText.isCovered, true);
  assert.ok(coveredText.coveredBy.includes(s1.layers[2].layerId), 'Summary Card covers Secret KPI Note');

  // Image media path resolved cleanly through slide .rels
  const hero = s1.layers[0];
  assert.equal(hero.rId, 'rId1');
  assert.equal(hero.mediaPath, 'ppt/media/hero.png');
  assert.equal(hero.isCovered, true);

  // Group child transform composition (chOff/chExt -> off/ext)
  const group = s1.layers[3];
  const badge = s1.layers[4];
  const caption = s1.layers[5];
  assert.deepEqual(group.childIds, [badge.layerId, caption.layerId]);
  assert.equal(badge.parentGroupId, group.layerId);
  assert.equal(caption.parentGroupId, group.layerId);
  assert.equal(badge.depth, 1);
  assert.equal(caption.depth, 1);

  // Group is at x=65%, y=20%, w=30%, h=40%. Badge is local (0..50%, 0..40%) -> slide x=65%, y=20%, w=15%, h=16%
  assert.equal(group.bounds.x, 65);
  assert.equal(group.bounds.y, 20);
  assert.equal(group.bounds.w, 30);
  assert.equal(group.bounds.h, 40);
  assert.equal(badge.bounds.x, 65);
  assert.equal(badge.bounds.y, 20);
  assert.equal(badge.bounds.w, 15);
  assert.equal(badge.bounds.h, 16);
  // Caption is local (0..100%, 50..100%) -> slide x=65%, y=40%, w=30%, h=20%
  assert.equal(caption.bounds.x, 65);
  assert.equal(caption.bounds.y, 40);
  assert.equal(caption.bounds.w, 30);
  assert.equal(caption.bounds.h, 20);

  // Table rows & preview
  const tbl = s1.layers[6];
  assert.deepEqual(tbl.rows, [['Metric', 'Value'], ['ARR', '$12M']]);
  assert.equal(tbl.isCovered, false);

  // Backwards-compatible items array on Slide 2 (boundless placeholders receive fallback bounds)
  const s2 = parsed.slides[1];
  assert.equal(s2.items.length, 2);
  assert.equal(s2.items[0].role, 'title');
  assert.equal(s2.items[1].paragraphs[0].bullet, true);
  assert.equal(s2.layers.length, 2);
  assert.ok(s2.layers[0].bounds.w > 0 && s2.layers[0].bounds.h > 0);
  assert.ok(s2.layers[1].bounds.y > s2.layers[0].bounds.y, 'fallback bounds stack vertically without collapsing');
});

test('orderLayersForPanel orders front-to-back while keeping group children indented under their group', async () => {
  const { slides } = await parsePptxBytes(buildSyntheticPptxBuffer());
  const panelOrder = orderLayersForPanel(slides[0].layers);

  assert.deepEqual(
    panelOrder.map((l) => [l.rawName, l.depth, l.zIndex]),
    [
      ['Metrics Table', 0, 6],
      ['Callout Group', 0, 3],
      ['Callout Caption', 1, 5],
      ['Badge Pill', 1, 4],
      ['Summary Card', 0, 2],
      ['Secret KPI Note', 0, 1],
      ['Hero Backdrop', 0, 0],
    ],
  );
});

test('hitTestLayers, cycleLayerAtPoint, and findOverlappingStack select covered layers behind opaque shapes', async () => {
  const { slides } = await parsePptxBytes(buildSyntheticPptxBuffer());
  const layers = slides[0].layers;

  // Point (30%, 40%) is inside Summary Card (z=2), Secret KPI Note (z=1), and Hero Backdrop (z=0)
  const hits = hitTestLayers(layers, 30, 40);
  assert.deepEqual(hits.map((l) => l.rawName), ['Summary Card', 'Secret KPI Note', 'Hero Backdrop']);

  // Alt+Click / Cycle underneath steps cleanly through all three layers and wraps around
  const step1 = cycleLayerAtPoint(layers, 30, 40, null);
  assert.equal(step1.layer.rawName, 'Summary Card');
  const step2 = cycleLayerAtPoint(layers, 30, 40, step1.layer.layerId);
  assert.equal(step2.layer.rawName, 'Secret KPI Note');
  const step3 = cycleLayerAtPoint(layers, 30, 40, step2.layer.layerId);
  assert.equal(step3.layer.rawName, 'Hero Backdrop');
  const step4 = cycleLayerAtPoint(layers, 30, 40, step3.layer.layerId);
  assert.equal(step4.layer.rawName, 'Summary Card');

  // findOverlappingStack on the covered text box returns the full overlapping stack
  const secretId = layers[1].layerId;
  const overlap = findOverlappingStack(layers, secretId);
  assert.deepEqual(overlap.map((l) => l.rawName), ['Summary Card', 'Secret KPI Note', 'Hero Backdrop']);

  // Point inside Callout Group -> Badge Pill (70%, 28%) hits Badge Pill then Hero Backdrop (skips group container by default)
  const groupChildHits = hitTestLayers(layers, 70, 28);
  assert.deepEqual(groupChildHits.map((l) => l.rawName), ['Badge Pill', 'Hero Backdrop']);
});

test('parsePptxSlide handles nested groups inside groups and XML entities cleanly', () => {
  const nestedXml = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS}>
  <p:cSld><p:spTree>
    <p:grpSp>
      <p:nvGrpSpPr><p:cNvPr id="1" name="Outer Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="6858000"/><a:chOff x="0" y="0"/><a:chExt cx="100" cy="100"/></a:xfrm></p:grpSpPr>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="2" name="Inner Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="50" y="50"/><a:ext cx="50" cy="50"/><a:chOff x="0" y="0"/><a:chExt cx="10" cy="10"/></a:xfrm></p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="3" name="Deep Leaf"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:t>R&amp;D &lt;Q4&gt;</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
    </p:grpSp>
  </p:spTree></p:cSld>
</p:sld>`;

  const parsed = parsePptxSlide(nestedXml);
  assert.equal(parsed.layers.length, 3);
  const [outer, inner, leaf] = parsed.layers;
  assert.equal(outer.depth, 0);
  assert.equal(inner.depth, 1);
  assert.equal(leaf.depth, 2);
  assert.equal(leaf.parentGroupId, inner.layerId);
  assert.equal(leaf.text, 'R&D <Q4>');
  // Outer occupies x: 0..50%, y: 0..100%; inner occupies bottom-right quarter -> x: 25..50%, y: 50..100%
  assert.equal(leaf.bounds.x, 25);
  assert.equal(leaf.bounds.y, 50);
  assert.equal(leaf.bounds.w, 25);
  assert.equal(leaf.bounds.h, 50);
});
