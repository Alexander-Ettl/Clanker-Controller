#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve('extensions/chat/out/ui-review/lightbox-redesign');
fs.mkdirSync(outDir, { recursive: true });

// Minimal uncompressed ZIP/PPTX with 3 slides so attachmentDocs.pptxViewer renders real slides.
function buildMiniPptx(): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const slideXml = (title: string, subtitle: string, metric: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr/>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="685800" y="548640"/><a:ext cx="10820400" cy="1143000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="685800" y="1828800"/><a:ext cx="10820400" cy="914400"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>${subtitle}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="4" name="Metric"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="685800" y="3100000"/><a:ext cx="10820400" cy="2400000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>${metric}</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

  const entries: Array<[string, Buffer]> = [
    ['ppt/presentation.xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`)],
    ['ppt/_rels/presentation.xml.rels', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
</Relationships>`)],
    ['ppt/slides/slide1.xml', Buffer.from(slideXml('Nordglas · Revision A', 'Display cases · Safety glass', '€31,500 · 11 units'))],
    ['ppt/slides/slide2.xml', Buffer.from(slideXml('Delivery Schedule', 'Q1 Manufacturing & QA Milestones', 'Week 6 · Final Inspection'))],
    ['ppt/slides/slide3.xml', Buffer.from(slideXml('Summary & Sign-Off', 'Ready for Production', '100% Verified'))],
  ];

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

const pptxDataUri = `data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${buildMiniPptx().toString('base64')}`;

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 1440, height: 860 });
  const imgUris = await page.evaluate(() => {
    const mk = (bg: string, title: string) => {
      const c = document.createElement('canvas');
      c.width = 1280; c.height = 720;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = bg; ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = '#ffffff'; ctx.font = 'bold 72px sans-serif';
      ctx.fillText(title, 120, 380);
      return c.toDataURL('image/png');
    };
    return [mk('#1e293b', 'Slide Photo 1'), mk('#0f4c5c', 'Slide Photo 2')];
  });

  await page.evaluate(({ imgUris, pptxDataUri }) => {
    const files: Record<string, any> = {
      'shot-1.png': { kind: 'image', name: 'shot-1.png', mime: 'image/png', uri: imgUris[0] },
      'deck.pptx': { kind: 'doc', name: 'deck.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', uri: pptxDataUri, size: 12400 },
      'shot-2.png': { kind: 'image', name: 'shot-2.png', mime: 'image/png', uri: imgUris[1] },
    };
    let seen = (window as any).sent.length;
    setInterval(() => {
      for (const msg of (window as any).sent.slice(seen)) {
        if (msg.type !== 'previewFile') continue;
        const hit = files[msg.path];
        if (!hit) continue;
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'filePreview', requestId: msg.requestId, path: msg.path, ...hit } }));
      }
      seen = (window as any).sent.length;
    }, 15);
    window.dispatchEvent(new MessageEvent('message', {
      data: {
        type: 'chatLoaded',
        chat: {
          id: 'lightbox-redesign',
          messages: [{
            role: 'assistant',
            text: 'Here are the files: shot-1.png, deck.pptx, and shot-2.png.',
          }],
        },
      },
    }));
  }, { imgUris, pptxDataUri });

  await page.clock.runFor(160);
  const badges = page.locator('.msg-body .file-badge');
  await badges.getByText('shot-1.png', { exact: true }).click();
  const lb = page.locator('.image-lightbox');
  await lb.locator('.image-zoom-viewport img').waitFor({ state: 'visible' });
  await page.clock.runFor(240);

  // 1. No orange focus highlight on close button; floating arrows hug frame cleanly; no duplicate header arrows.
  const imgState = await page.evaluate(() => {
    const closeBtn = document.querySelector('.image-lightbox-close') as HTMLElement;
    const prevBtn = document.querySelector('.image-lightbox-edge.is-prev') as HTMLElement;
    const nextBtn = document.querySelector('.image-lightbox-edge.is-next') as HTMLElement;
    const frame = document.querySelector('.image-lightbox-frame') as HTMLElement;
    const closeCss = getComputedStyle(closeBtn);
    const prevCss = getComputedStyle(prevBtn);
    const fr = frame.getBoundingClientRect();
    const pr = prevBtn.getBoundingClientRect();
    const nr = nextBtn.getBoundingClientRect();
    return {
      closeFocused: document.activeElement === closeBtn,
      closeBg: closeCss.backgroundColor,
      closeBorder: closeCss.borderTopWidth,
      prevBg: prevCss.backgroundColor,
      prevBorder: prevCss.borderTopWidth,
      leftGap: Math.round(fr.left - pr.right),
      rightGap: Math.round(nr.left - fr.right),
      dupHeaderSteps: document.querySelectorAll('.image-lightbox-top .image-lightbox-step').length,
      frameW: Math.round(fr.width),
      frameH: Math.round(fr.height),
    };
  });
  assert.equal(imgState.closeFocused, false, 'close button must NOT steal focus / show orange ring on open');
  assert.equal(imgState.closeBg, 'rgba(0, 0, 0, 0)', 'close glyph must float without button background');
  assert.equal(imgState.closeBorder, '0px', 'close glyph must have no border');
  assert.equal(imgState.prevBg, 'rgba(0, 0, 0, 0)', 'arrow must float without circular button background');
  assert.equal(imgState.prevBorder, '0px', 'arrow must have no border');
  assert.ok(imgState.leftGap <= 20 && imgState.rightGap <= 20, `floating arrows must hug preview frame: ${JSON.stringify(imgState)}`);
  assert.equal(imgState.dupHeaderSteps, 0, 'no duplicate top-left step buttons');

  await page.screenshot({ path: path.join(outDir, 'gallery-image-floating-controls.png') });

  // 2. Pressing ArrowRight on shot-1.png switches to shot-2.png (2/3), then ArrowRight again opens deck.pptx (3/3).
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(200);
  assert.equal(await lb.locator('.image-lightbox-count').textContent(), '2 / 3');
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(260);
  await lb.locator('.pptx-slide-card').waitFor({ state: 'visible' });
  await page.clock.runFor(240);

  const deckState = await page.evaluate(() => {
    const frame = document.querySelector('.image-lightbox-frame')!.getBoundingClientRect();
    const slide = document.querySelector('.pptx-slide-card')!.getBoundingClientRect();
    const status = document.querySelector('.pptx-slide-status')?.textContent?.trim() || '';
    const count = document.querySelector('.image-lightbox-count')?.textContent?.trim() || '';
    return {
      frameW: Math.round(frame.width),
      frameH: Math.round(frame.height),
      slideW: Math.round(slide.width),
      slideH: Math.round(slide.height),
      status,
      count,
    };
  });
  assert.ok(deckState.frameW >= 1200, `PPTX lightbox must scale generously on 1440px screen: ${JSON.stringify(deckState)}`);
  assert.ok(deckState.slideW >= 950, `PPTX slide card must scale large (up from old 660px cap): ${JSON.stringify(deckState)}`);
  assert.match(deckState.status, /1\s+(?:of|\/)\s+3/);
  assert.equal(deckState.count, '3 / 3');

  await page.screenshot({ path: path.join(outDir, 'pptx-large-floating-controls.png') });

  // 3. Pressing ArrowRight while viewing PowerPoint advances Slide 1 -> Slide 2 (does NOT jump away from deck.pptx!).
  await page.keyboard.press('ArrowRight');
  await page.clock.runFor(160);
  const slide2Status = await lb.locator('.pptx-slide-status').textContent();
  assert.match(slide2Status || '', /2\s+(?:of|\/)\s+3/, `ArrowRight must advance to Slide 2 inside PPTX, got ${slide2Status}`);
  assert.equal(await lb.locator('.image-lightbox-count').textContent(), '3 / 3', 'gallery stays on deck.pptx');

  // ArrowLeft returns to Slide 1.
  await page.keyboard.press('ArrowLeft');
  await page.clock.runFor(160);
  assert.match(await lb.locator('.pptx-slide-status').textContent() || '', /1\s+(?:of|\/)\s+3/);

  // Clicking the floating left chevron steps back to gallery item 2/3 (shot-2.png).
  await lb.locator('.image-lightbox-edge.is-prev').click();
  await page.clock.runFor(200);
  await lb.locator('.image-zoom-viewport img').waitFor({ state: 'visible' });
  await page.clock.runFor(180);
  assert.equal(await lb.locator('.image-lightbox-count').textContent(), '2 / 3');

  assert.deepEqual(problems, [], `Unexpected errors: ${JSON.stringify(problems)}`);
  console.log('lightbox-redesign-ui.mts PASS', JSON.stringify({ imgState, deckState }));
  await page.close();
} finally {
  await browser.close();
}
