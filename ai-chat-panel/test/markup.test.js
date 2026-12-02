'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanMarkup, writeMarkup, markupPrompt } = require('../lib/markup');
const { attachmentPrompt } = require('../lib/attachments');

test('markup validates input and dispatches region hints while preserving the source', () => {
  assert.equal(cleanMarkup({ width: Infinity, height: 20 }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    writeMarkup(composite, original, { width: 100, height: 100, items: [{ kind: 'pen', color: '#ff3b30', size: 4, points: [[10, 10], [20, 20]] }, { kind: 'invalid' }] });
    assert.match(markupPrompt(composite), /red pen marks around/);
    assert.match(attachmentPrompt('Fix here', [composite]), /look at those regions first/);
    assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('markup preserves extended canvas bounds and multi-line notes outside the image', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-ext-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    const saved = writeMarkup(composite, original, {
      width: 640,
      height: 400,
      canvas: { left: 0, top: -120, right: 760, bottom: 400 },
      items: [
        { kind: 'pen', color: '#ff3b30', size: 6, points: [[300, 40], [340, -60]] },
        { kind: 'text', color: '#000000', size: 22, x: 40, y: -96, text: 'Header clearance\nAdd 4mm chamfer' },
      ],
    });
    assert.deepEqual(saved.canvas, { left: 0, top: -120, right: 760, bottom: 400 });
    assert.equal(saved.items[1].text, 'Header clearance\nAdd 4mm chamfer');
    const prompt = markupPrompt(composite);
    assert.match(prompt, /Header clearance \/ Add 4mm chamfer/);
    assert.match(prompt, /above the image \(extended canvas\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('markup validates arrows, rectangles, and ellipses and describes them clearly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-shapes-'));
  try {
    const original = path.join(dir, 'source.png'), composite = path.join(dir, 'marked.png');
    fs.writeFileSync(original, 'original'); fs.writeFileSync(composite, 'composite');
    const saved = writeMarkup(composite, original, {
      width: 400,
      height: 300,
      items: [
        { kind: 'arrow', color: '#ff3b30', size: 4, points: [[100, -40], [115, 25], [140, 80], [160, 120]] },
        { kind: 'rect', color: '#ffd60a', size: 4, points: [[40, 60], [180, 140]] },
        { kind: 'ellipse', color: '#30d158', size: 4, points: [[220, 120], [340, 240]] },
      ],
    });
    assert.equal(saved.items.length, 3);
    assert.equal(saved.items[0].points.length, 4, 'curved arrow preserves smoothed multi-point path');
    const prompt = markupPrompt(composite);
    assert.match(prompt, /red arrow pointing to x 40%, y 40%/);
    assert.match(prompt, /yellow rectangle around/);
    assert.match(prompt, /green circle\/oval around/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('sketch markup preserves sketch flag and formats sketch prompt cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-sketch-'));
  try {
    const blank = path.join(dir, 'sketch-canvas.png'), sketch = path.join(dir, 'sketch.png');
    fs.writeFileSync(blank, 'blank'); fs.writeFileSync(sketch, 'sketch');
    const saved = writeMarkup(sketch, blank, {
      width: 1600,
      height: 1200,
      sketch: true,
      items: [
        { kind: 'pen', color: '#000000', size: 6, points: [[200, 200], [800, 500]] },
        { kind: 'text', color: '#0a84ff', size: 32, x: 400, y: 600, text: 'Main layout' },
      ],
    });
    assert.equal(saved.sketch, true);
    const prompt = markupPrompt(sketch);
    assert.match(prompt, /^Sketch: .*freehand sketch drawn by the user \(1600×1200px\)/);
    assert.match(prompt, /black pen marks around/);
    assert.match(prompt, /text "Main layout" in blue/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
