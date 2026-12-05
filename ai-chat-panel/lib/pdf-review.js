'use strict';

const REVIEW_TYPES = { highlight: 'Highlight', strike: 'StrikeOut', comment: 'Text' };
const MAX_MARKS = 100;
const position = (values, size) => Array.isArray(values) && values.length === size
  && values.every(value => Number.isFinite(value) && Math.abs(value) <= 1e7);
const plain = (value, limit) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';

function cleanReview(review) {
  return (Array.isArray(review) ? review.slice(0, MAX_MARKS) : []).flatMap(mark => {
    if (!Object.hasOwn(REVIEW_TYPES, mark?.kind) || !Number.isInteger(mark.page) || mark.page < 1) return [];
    const text = plain(mark.text, 160), comment = plain(mark.comment, 600);
    const quads = (Array.isArray(mark.quads) ? mark.quads.slice(0, 160) : []).filter(quad => position(quad, 8));
    if (mark.kind === 'comment' ? !comment || !position(mark.point, 2) : !quads.length) return [];
    return [{ kind: mark.kind, page: mark.page, ...(text && { text }), ...(comment && { comment }),
      ...(mark.kind === 'comment' ? { point: mark.point } : { quads }) }];
  });
}

async function annotatePdf(bytes, marks) {
  const { PDFDocument, PDFHexString } = require('./vendor/pdf-lib/pdf-lib.min.js');
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  for (const mark of marks) {
    const page = pages[mark.page - 1];
    if (!page) throw new Error('The review page no longer exists.');
    const { kind, point, quads } = mark;
    const comment = kind === 'comment';
    const color = kind === 'strike' ? [0.83, 0.13, 0.21] : [1, 0.75, 0.13];
    let rect, appearance;
    if (comment) {
      const [x, y] = point;
      rect = [x, y - 16, x + 16, y];
    } else {
      const xs = quads.flatMap(q => [q[0], q[2], q[4], q[6]]);
      const ys = quads.flatMap(q => [q[1], q[3], q[5], q[7]]);
      rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const [x, y, right, top] = rect;
      const commands = quads.map(q => {
        const p = i => [q[i] - x, q[i + 1] - y].map(value => Number(value.toFixed(4)));
        if (kind === 'strike') {
          const mid = (a, b) => p(a).map((value, i) => ((value + p(b)[i]) / 2).toFixed(4)).join(' ');
          return `1.2 w ${mid(0, 4)} m ${mid(2, 6)} l S`;
        }
        return `${p(0).join(' ')} m ${p(2).join(' ')} l ${p(6).join(' ')} l ${p(4).join(' ')} l h f`;
      });
      const stream = doc.context.flateStream(
        `q /Ink gs ${color.join(' ')} ${kind === 'strike' ? 'RG' : 'rg'}\n${commands.join('\n')}\nQ`,
        { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, right - x, top - y],
          Resources: { ExtGState: { Ink: { BM: kind === 'highlight' ? 'Multiply' : 'Normal', ca: kind === 'highlight' ? 0.38 : 1 } } } },
      );
      appearance = doc.context.register(stream);
    }
    const annotation = doc.context.obj({
      Type: 'Annot', Subtype: REVIEW_TYPES[kind], Rect: rect, C: color, P: page.ref, F: 4,
      T: PDFHexString.fromText('Clanker Controller'),
      Contents: PDFHexString.fromText(mark.comment || mark.text || ''),
      ...(comment ? { Name: 'Comment', Open: false } : { QuadPoints: quads.flat(), AP: { N: appearance } }),
    });
    page.node.addAnnot(doc.context.register(annotation));
  }
  return doc.save();
}

function reviewPrompt(review) {
  const ordered = [...review.filter(mark => mark.comment), ...review.filter(mark => !mark.comment)];
  const lines = ['Positions are PDF points from the page origin.'];
  let budget = 3600;
  for (const mark of ordered) {
    const point = mark.point || mark.quads[0].slice(0, 2);
    const target = point.map(value => Number(value.toFixed(2))).join(', ');
    const text = mark.text ? ` ${JSON.stringify(mark.text)}` : '';
    const line = `p${mark.page} @(${target}pt) ${mark.kind}${text}${mark.comment ? `: ${mark.comment}` : ''}`;
    if (line.length > budget) {
      lines.push('See the PDF annotations for the remaining marks.');
      break;
    }
    lines.push(line);
    budget -= line.length + 1;
  }
  return lines.join('\n');
}

module.exports = { cleanReview, annotatePdf, reviewPrompt };
