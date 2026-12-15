import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { PDFDocument, PDFArray, PDFDict, PDFName, StandardFonts } = require('../lib/vendor/pdf-lib/pdf-lib.min.js');
const { attachmentPrompt } = require('../lib/attachments.ts');
const { officePdf, packStoredZip } = require('../lib/office-preview.ts');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-review-'));
const out = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'out/ui-review/preview-review');
await fs.mkdir(out, { recursive: true });

const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const sheet = doc.addPage([580, 250]);
sheet.drawText('Orbit illustration review', { x: 32, y: 198, font, size: 23 });
sheet.drawText('Keep the Earth at the center.', { x: 32, y: 143, font, size: 17 });
sheet.drawText('Replace the old background.', { x: 32, y: 107, font, size: 17 });
sheet.drawCircle({ x: 451, y: 120, size: 38, color: { type: 'RGB', red: .17, green: .42, blue: .76 } });
doc.addPage([580, 250]).drawText('Second page', { x: 32, y: 180, font, size: 20 });
const bytes = Buffer.from(await doc.save());
const original = path.join(dir, 'orbit.pdf');
await fs.writeFile(original, bytes);

const uri = (mime, data) => `data:${mime};base64,${Buffer.from(data).toString('base64')}`;
const attachment = (name, mime, data) => ({ name, path: path.join(dir, name), uri: uri(mime, data), mime, size: data.length });
const model = attachment('pyramid.obj', 'model/obj', 'v -30 -30 0\nv 30 -30 0\nv 30 30 0\nv -30 30 0\nv 0 0 45\nf 1 4 3\nf 1 3 2\nf 1 2 5\nf 2 3 5\nf 3 4 5\nf 4 1 5\n');
const picture = attachment('orbit.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="180"><rect width="360" height="180" fill="#192649"/><circle cx="105" cy="90" r="44" fill="#5792ef"/><circle cx="254" cy="90" r="24" fill="#dcbd9b"/></svg>');
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, light] of [[760, false], [350, true]]) {
    const { page, problems } = await openChat(browser, { width, height: 780 });
    if (light) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f7f7f7');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#202020');
      });
    }
    const emit = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    await emit({ type: 'chatLoaded', chat: { id: 'preview-review', modelId: 'auto', messages: [] } });
    async function open(item) {
      await emit({ type: 'attachmentSaved', chatId: 'preview-review', attachment: item });
      await page.locator('.attachment-chip').last().click();
      await page.locator('.image-lightbox.is-open').waitFor();
    }
    const preview = page.locator('.image-lightbox.is-open');
    const pdf = preview.locator('.pdf-preview');
    const pdfFile = attachment('orbit.pdf', 'application/pdf', bytes);
    if (light) await open(pdfFile);
    else {
      await emit({ type: 'chatLoaded', chat: { id: 'preview-review', modelId: 'auto', messages: [{ role: 'assistant', text: 'Here is [orbit.pdf](orbit.pdf).' }] } });
      await page.locator('#transcript .file-badge[data-ext="pdf"]').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Review in preview' }).click();
      const request = await page.waitForFunction(() => window.sent.findLast(item => item.type === 'previewFile' && item.path === 'orbit.pdf')).then(handle => handle.jsonValue());
      await emit({ type: 'filePreview', requestId: request.requestId, ...pdfFile, kind: 'pdf' });
    }
    const select = async phrase => {
      // PDF.js spans have no child wrapper. Select their text directly to exercise the exact Range geometry.
      await pdf.locator('.pdf-review-text').getByText(phrase, { exact: true }).evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
    };
    await select('Keep the Earth at the center.');
    await pdf.getByRole('button', { name: 'Highlight', exact: true }).click();
    await select('Replace the old background.');
    await pdf.getByRole('button', { name: 'Strike through', exact: true }).click();
    await pdf.getByRole('button', { name: 'Comment', exact: true }).click();
    const canvas = pdf.locator('canvas');
    const rect = await canvas.boundingBox();
    await page.mouse.click(rect.x + rect.width * 451 / 580, rect.y + rect.height * 130 / 250);
    await pdf.getByRole('textbox', { name: 'Comment' }).fill('Change the Earth to the Moon.');
    await pdf.getByRole('button', { name: 'Add comment' }).click();
    await pdf.getByRole('button', { name: 'Next page' }).click();
    await pdf.getByText('Second page', { exact: true }).waitFor();
    await pdf.getByRole('button', { name: 'Previous page' }).click();
    await pdf.locator('.preview-review-pin').waitFor();
    await pdf.locator('.preview-review-pin').click();
    const shot = await pdf.locator('.preview-review').boundingBox();
    const finalCanvas = await canvas.boundingBox();
    await page.screenshot({ path: path.join(out, light ? 'pdf-light.png' : 'pdf.png'), animations: 'disabled', clip: {
      x: Math.floor(shot.x), y: Math.floor(shot.y), width: Math.floor(shot.width),
      height: Math.floor(finalCanvas.y + finalCanvas.height - shot.y),
    } });
    await pdf.getByRole('button', { name: 'Attach reviewed PDF' }).click();
    const message = await page.waitForFunction(() => window.sent.find(item => item.type === 'savePdfReview')).then(handle => handle.jsonValue());
    assert.deepEqual(message.review.map(mark => mark.kind), ['highlight', 'strike', 'comment']);
    assert(Math.abs(message.review[2].point[0] - 451) < 3);
    assert(Math.abs(message.review[2].point[1] - 120) < 3);
    assert(Math.abs(message.review[0].quads[0][0] - 32) < 3);
    assert(Math.abs(message.review[0].quads[0][1] - 157) < 7);
    const { ChatWindowHost } = require('../extension.ts');
    const stage = path.join(dir, light ? 'light' : 'dark');
    const host = Object.assign(Object.create(ChatWindowHost.prototype), {
      deps: { chatWindowManager: { runFor: () => ({ chat: { id: 'preview-review' }, deps: { workspaceDir: dir, attachmentsDir: stage } }) } },
      panel: { webview: { postMessage: emit } },
      safeReadableAttachmentPath: file => file === original ? file : null,
      attachmentMetadata: file => ({ path: file, name: path.basename(file), mime: 'application/pdf' }),
    });
    await host.savePdfReview(message);
    await pdf.getByText('Reviewed PDF attached to your draft.').waitFor();
    const target = path.join(stage, (await fs.readdir(stage)).find(file => file.endsWith('.pdf')));
    const exported = await fs.readFile(target);
    const reopened = await PDFDocument.load(exported);
    assert.equal(reopened.getPageCount(), 2);
    const objects = reopened.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    const anns = objects.asArray().map(ref => reopened.context.lookup(ref, PDFDict));
    assert.deepEqual(anns.map(ann => ann.get(PDFName.of('Subtype')).toString()), ['/Highlight', '/StrikeOut', '/Text']);
    assert.match(attachmentPrompt('Apply the review', [target]), /p1 @\(.*pt\) comment: Change the Earth to the Moon\./);
    assert.deepEqual(await fs.readFile(original), bytes);
    if (!light) await fs.writeFile(path.join(out, 'orbit-review.pdf'), exported);
    await preview.getByRole('button', { name: 'Close preview' }).click();
    await open(picture);
    await preview.getByRole('button', { name: 'Comment on a spot' }).click();
    const image = preview.locator('.image-zoom-viewport img');
    const imageBounds = await image.boundingBox();
    // The rectangular SVG is letterboxed inside a square preview with 24px of padding.
    await page.mouse.click(imageBounds.x + 30, imageBounds.y + 30);
    assert.equal(await preview.locator('.preview-point-note').count(), 0, 'letterbox clicks do not create a pin');
    const paintedWidth = imageBounds.width - 48, paintedHeight = paintedWidth / 2;
    const paintedTop = imageBounds.y + (imageBounds.height - paintedHeight) / 2;
    await page.mouse.click(imageBounds.x + 24 + paintedWidth * 105.5 / 360, paintedTop + paintedHeight * 82.5 / 180);
    await preview.getByRole('textbox', { name: 'Comment' }).fill('ChangeToMoon');
    const pixel = /pixel \((\d+), (\d+)\) of 360×180/.exec(await preview.locator('.preview-note-label').innerText());
    assert(pixel && Math.abs(Number(pixel[1]) - 105) <= 1 && Math.abs(Number(pixel[2]) - 82) <= 1);
    if (!light) {
      const frame = await preview.locator('.image-lightbox-frame').boundingBox();
      await page.screenshot({ path: path.join(out, 'image.png'), animations: 'disabled', clip: {
        x: Math.floor(frame.x), y: Math.floor(frame.y), width: Math.floor(frame.width),
        height: Math.ceil(paintedTop + paintedHeight + 8 - frame.y),
      } });
    }
    await preview.getByRole('button', { name: 'Add to draft' }).click();
    assert.match(await page.locator('.reply-quote-chip').last().getAttribute('title') || await page.locator('.reply-quote-chip').last().innerText(), /orbit\.svg|ChangeToMoon/);
    if (!light) {
      await open(model);
      const canvas = preview.locator('.cad-canvas');
      await canvas.waitFor();
      await page.waitForFunction(() => document.querySelector('.image-lightbox.is-open .doc-preview-head').textContent.includes('tris'));
      await preview.getByRole('button', { name: 'Comment on a spot' }).click();
      const bounds = await canvas.boundingBox();
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await preview.getByRole('textbox', { name: 'Comment' }).fill('Round this edge');
      const location = await preview.locator('.preview-note-label').innerText();
      assert.match(location, /XYZ \(-?[\d.]+, -?[\d.]+, -?[\d.]+\) /);
      const form = await preview.locator('.preview-point-note').boundingBox();
      const x = Math.floor(Math.min(form.x, bounds.x + bounds.width / 2 - 88));
      const y = Math.floor(form.y);
      await page.screenshot({ path: path.join(out, 'cad.png'), animations: 'disabled', clip: {
        x, y, width: Math.floor(form.x + form.width - x), height: Math.ceil(Math.max(form.height, bounds.y + bounds.height / 2 + 60 - y)),
      } });
      await preview.getByRole('button', { name: 'Add to draft' }).click();
      assert.match(await page.locator('.reply-quote-chip').last().locator('.reply-quote-text').getAttribute('title'), /XYZ .*Round this edge/s);
    }
    if (light && process.argv.includes('--office')) {
      const ooxml = {
        '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word preview reviewed here.</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
      };
      const word = attachment('review.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', packStoredZip(Object.entries(ooxml).map(([name, text]) => ({ name, data: Buffer.from(text) }))));
      await fs.writeFile(word.path, Buffer.from(word.uri.split(',')[1], 'base64'));
      const plain = attachment('review.txt', 'text/plain', 'Plain text reviewed here.');
      await fs.writeFile(plain.path, 'Plain text reviewed here.');
      for (const [source, phrase] of [[word, 'Word preview reviewed here.'], [plain, 'Plain text reviewed here.']]) {
        await open(source);
        await preview.getByRole('button', { name: 'Page layout' }).click();
        const layout = await page.waitForFunction(file => window.sent.findLast(item => item.type === 'previewFile' && item.officeLayout && item.path === file), source.path).then(handle => handle.jsonValue());
        const rendered = await officePdf(source.path, 25 * 1024 * 1024, source === plain);
        const stat = await fs.stat(source.path);
        const revision = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        host.reviewLayout = { file: source.path, revision, pdf: rendered };
        await emit({ type: 'filePreview', requestId: layout.requestId, uri: uri('application/pdf', rendered), revision });
        await select(phrase);
        await pdf.getByRole('button', { name: 'Highlight', exact: true }).click();
        await pdf.getByRole('button', { name: 'Attach reviewed PDF' }).click();
        const save = await page.waitForFunction(file => window.sent.findLast(item => item.type === 'savePdfReview' && item.path === file), source.path).then(handle => handle.jsonValue());
        await host.savePdfReview(save);
        await pdf.getByText('Reviewed PDF attached to your draft.').waitFor();
        await preview.getByRole('button', { name: 'Close preview' }).click();
      }
    }
    assert.deepEqual(problems.filter(problem => problem.kind === 'page-error'), []);
    await page.close();
  }
} finally {
  await browser.close();
  await fs.rm(dir, { recursive: true, force: true });
}
