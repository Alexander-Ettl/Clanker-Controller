'use strict';

// Technical drawings without cad: a hand-made block answers for the geometry, and the sheet is read back from its marks.
const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawnSync }: typeof import('node:child_process') = require('node:child_process');
const drawing = require('../src/cad-drawing.ts');
const sheet = require('../src/cad-sheet.ts');

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** A 60 × 40 × 20 block with one ⌀6 through hole at (10, 12): no two views look the same. */
const HOLE = { axis: [0, 0, 1], at: [10, 12, 10], d: 6, from: 0, to: 20, through: true };
function block(request: any) {
  const view = (v: any) => {
    const n = (a: number[]) => { const l = Math.hypot(...a); return a.map((x) => x / l); }, cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const d = n(v.dir), u = n(cross(v.up, d)), w = cross(d, u), lo = [0, 0, 0], hi = [60, 40, 20], span = (a: number[]) => [lo, hi].map((_, k) => a.reduce((s, x, i) => s + x * ((x > 0) === (k === 1) ? hi[i] : lo[i]), 0));
    const [x0, x1] = span(u), [y0, y1] = span(w), c = [dot(HOLE.at, u), dot(HOLE.at, w)], edge = [['l', x0, y0, x1, y0], ['l', x1, y0, x1, y1], ['l', x0, y1, x1, y1], ['l', x0, y0, x0, y1]];
    const cuts = v.cut ? [[[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]] : [];
    return { visible: Math.abs(d[2]) > 0.99 ? [...edge, ['a', c[0], c[1], 3, 0, 360]] : edge, hidden: [], bends: [], cuts };
  };
  return { features: { box: [[0, 0, 0], [60, 40, 20]], volume: 47434.5, solids: 1, valid: true, holes: [HOLE], slots: [], bosses: [], radii: [], planes: [] }, views: Object.fromEntries((request.views || []).map((v: any) => [v.id, view(v)])) };
}
const FULL = [{ view: 'top', x: [0, 60] }, { view: 'top', y: [0, 40] }, { view: 'front', z: [0, 20] }, { view: 'top', x: [0, 10] }, { view: 'top', y: [0, 12] }, { view: 'top', hole: [10, 12] }];
const TITLE = { title: 'Block', number: 'T-1', owner: 'O', creator: 'C', approver: 'P', date: '2026-12-24', material: 'S235JR', tolerances: 'ISO 2768-m' };

async function draw(part: any, answer: any = block) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drawing-test-')), file = path.join(dir, 'a.drawing.json'), old = drawing.engine.geometry;
  fs.writeFileSync(path.join(dir, 'a.step'), ''); fs.writeFileSync(file, JSON.stringify({ source: 'a.step', title: TITLE, ...part })); drawing.engine.geometry = async (r: any) => answer(r);
  try { return await drawing.build(file); } finally { drawing.engine.geometry = old; fs.rmSync(dir, { recursive: true, force: true }); }
}
const one = (dims: any[] = FULL, more: any = {}, views: any[] = [{ id: 'front' }, { id: 'top' }, { id: 'left' }]) => ({ ...more, sheets: [{ size: 'A3', scale: '1:1', views, dims, ...more.sheet }] });
const texts = (s: any) => s.p.marks.filter((m: any) => m.t === 'text' && m.text).map((m: any) => m.text);
const rules = (r: any) => r.findings.map((f: any) => f.rule);

test('a fully dimensioned part leaves nothing to report, and values are measured', async () => {
  const r = await draw(one()); assert.deepEqual(r.findings, []);
  const t = texts(r.sheets[0]); for (const v of ['60', '40', '20', '10', '12', '⌀6']) assert.ok(t.includes(v), v);
  const typed = texts((await draw(one(FULL.map((d) => (d.x?.[1] === 60 ? { ...d, x: [0, 60.015] } : d))))).sheets[0]); assert.ok(typed.includes('60') && !typed.some((x: string) => /^60,0/.test(x)), 'a position typed slightly off still prints the size of the model');
});

test('the sheet has the ISO 5457 frame, zones, size mark and readable lettering', async () => {
  const p = (await draw(one())).sheets[0].p, frame = p.marks.filter((m: any) => m.t === 'line' && m.layer === 'FRAME' && m.w === 0.7);
  assert.deepEqual(frame[0].pts, [[20, 10], [410, 10], [410, 287], [20, 287], [20, 10]], '20 mm to bind, 10 mm elsewhere');
  assert.equal(frame.filter((m: any) => m.pts.length === 2).length, 4, 'four centring marks');
  const t = texts({ p }); for (const v of ['8', 'F', 'A3', 'Sachnummer', 'T-1', '1:1']) assert.ok(t.includes(v), v); assert.ok(!t.includes('I'), 'I and O are no zone letters');
  assert.ok(p.marks.every((m: any) => m.t !== 'text' || m.h >= 2.5), 'no lettering under 2.5 mm');
  assert.ok(p.marks.every((m: any) => m.t !== 'text' || [...m.text].every((c: string) => sheet.font().has(c))), 'every character is in the lettering font');
});

test('views stand where first-angle projection puts them', async () => {
  const s = (await draw(one())).sheets[0], at = (id: string) => { const v = s.views.find((o: any) => o.id === id), [x, y, X, Y] = v.box; return { x: v.ox + (x + X) / 2 * v.scale, y: v.oy - (y + Y) / 2 * v.scale, v }; }, front = at('front'), top = at('top'), left = at('left');
  assert.ok(Math.abs(top.x - front.x) < 1e-6 && top.y > front.y, 'top view below'); assert.ok(Math.abs(left.y - front.y) < 1e-6 && left.x > front.x, 'view from the left on the right');
  const hole = top.v.oy - 12 * top.v.scale; assert.ok(hole > top.y, 'the hole near the front face lies away from the front view');
});

test('from the rear as main view, the top view turns with it', async () => {
  const s = (await draw(one(FULL.map((d) => (d.view === 'front' ? { ...d, view: 'back' } : d)), {}, [{ id: 'back' }, { id: 'top' }]))).sheets[0], top = s.views.find((v: any) => v.id === 'top');
  assert.deepEqual(top.axes[0].map((x: number) => x + 0), [-1, 0, 0]); assert.equal(top.slot, 'top');
});

test('what is missing, double or not on the part is reported', async () => {
  const less = await draw(one(FULL.filter((d) => !d.hole && !(d.y && d.y[1] === 12)))); const said = less.findings.map((f: any) => f.text).join('\n');
  assert.match(said, /Hole ⌀6 at \(10 \/ 12 \/ 10\) has no size/); assert.match(said, /has no position in y/);
  assert.match((await draw(one(FULL.filter((d) => !d.z)))).findings[0].text, /overall size in z \(20\)/);
  assert.ok(rules(await draw(one([...FULL, { view: 'front', x: [0, 60] }]))).includes('double-dimension'));
  assert.match((await draw(one([...FULL, { view: 'top', x: [0, 33] }]))).findings[0].text, /nothing at x = 33\. Nearest: 60|nothing at x = 33\. Nearest: 13/);
  assert.ok(rules(await draw(one([...FULL, { view: 'top', x: [10, 60] }]))).includes('closed-chain')); assert.ok(!rules(await draw(one([...FULL, { view: 'top', x: [10, 60], ref: true }]))).includes('closed-chain'));
  assert.ok(rules(await draw(one(FULL, { title: { ...TITLE, tolerances: 'ISO 2768-mK' } }))).includes('tolerances'));
  assert.equal((await draw(one(FULL, { title: { ...TITLE, creator: '' } }))).findings[0].rule, 'title-block');
  await assert.rejects(draw(one([{ view: 'nope', x: [0, 1] }])), /names view "nope"/);
});

test('coordinates count from the origin, tolerances and references are written as asked', async () => {
  const r = await draw(one([{ view: 'top', x: [-10, 50] }, { view: 'top', y: [0, 40], tol: '±0.1' }, { view: 'front', z: [0, 20], ref: true }, { view: 'top', x: [-10, 0] }, { view: 'top', y: [0, 12], tol: '+0.2/0' }, { view: 'top', hole: [0, 12], thread: 'M8', note: 'Kernloch' }], { origin: [10, 0, 0] })), t = texts(r.sheets[0]);
  assert.deepEqual(r.findings, []); for (const v of ['60', '40 ±0,1', '(20)', '10', '+0,2', 'M8', 'Kernloch']) assert.ok(t.includes(v), v);
});

test('a section is hatched, named and marked where it is cut', async () => {
  const s = (await draw(one([...FULL, { view: 'A', datum: 'A', point: [30, 0] }], {}, [{ id: 'front' }, { id: 'top' }, { id: 'A', cut: { x: 10 } }]))).sheets[0], t = texts(s);
  assert.equal(t.filter((x: string) => x === 'A').length, 2 + 2 + 1, 'two letters at the cutting line, two zone letters, one datum'); assert.ok(t.includes('A–A')); assert.ok(s.p.marks.some((m: any) => m.layer === 'HATCH'));
  assert.equal(s.views.find((v: any) => v.id === 'A').slot, 'left');
  const datum = s.p.marks.find((m: any) => m.t === 'text' && m.layer === 'GPS'), v = s.views.find((o: any) => o.id === 'A'); assert.ok(datum.at[1] > v.oy - v.box[1] * v.scale, 'the datum letter stands outside the material');
});

test('nothing fits: one clear error instead of a list of consequences', async () => {
  const r = await draw(one(FULL, { sheet: { scale: '10:1' } })); assert.ok(rules(r).includes('no-room')); assert.ok(!rules(r).includes('text-overlap'));
  const free = await draw({ sheets: [{ views: [{ id: 'front' }, { id: 'top' }], dims: FULL }] }); assert.ok(free.sheets[0].scale >= 1); assert.deepEqual(free.findings, []);
});

test('hatching stays inside the outline and out of holes', () => {
  const lines = drawing.hatch([[[0, 0], [20, 0], [20, 20], [0, 20]], [[5, 5], [15, 5], [15, 15], [5, 15]]], 2); assert.ok(lines.length > 10);
  for (const l of lines) { const m = [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2]; assert.ok(m.every((x) => x > -1e-6 && x < 20 + 1e-6) && !(m[0] > 5.001 && m[0] < 14.999 && m[1] > 5.001 && m[1] < 14.999), String(m)); }
});

test('parts list, item numbers and assembly steps are checked against the model', async () => {
  const labels = ['Base', 'Screw_1', 'Screw_2', 'Lid'], asked: any[] = [];
  const answer = (r: any) => { asked.push(r); if (r.kind === 'parts') return { parts: labels.map((label) => ({ label, size: [1, 1, 1] })) }; if (r.kind === 'paths') return { steps: r.steps.map((s: any) => s.moves.filter((m: any) => m.item === 3).map((m: any) => ({ item: 3, dir: m.dir, by: [0], free: ['+x'] }))) };
    return { views: Object.fromEntries(r.views.map((v: any) => [v.id, { box: [0, 0, 100, 60], image: '', imageBox: [0, 0, 100, 60], wide: [[[0, 0], [100, 0]]], thin: [], anchors: Object.fromEntries(v.parts.filter(Boolean).map((p: any) => [p.item, [p.item * 20, 30, 3]])), centres: {} }])) }; };
  const items = [{ pos: 1, name: 'Base', parts: ['Base'], group: 'A' }, { pos: 2, name: 'Screw', qty: 2, parts: ['Screw_*'], group: 'A' }, { pos: 3, name: 'Lid', parts: ['Lid'], group: 'B' }], groups = [{ id: 'A', name: 'Body' }, { id: 'B', name: 'Cover' }], base = { assembly: true, groups, items };
  const good = await draw({ ...base, sheets: [{ size: 'A3', views: [{ id: 'iso', explode: true }], list: true }] }, answer); assert.deepEqual(good.findings, []); const t = texts(good.sheets[0]); for (const v of ['Screw', 'Pos.', 'Baugruppen', 'B  Cover']) assert.ok(t.includes(v), v);
  const bad = await draw({ ...base, items: [items[0], { ...items[1], qty: 3 }], sheets: [{ size: 'A3', views: [{ id: 'iso' }] }] }, answer), said = bad.findings.map((f: any) => f.text).join('\n'); assert.match(said, /list says 3, the model has 2/); assert.match(said, /1 part has no item number: Lid/);
  asked.length = 0; const steps = await draw({ ...base, sheets: [{ size: 'A3', steps: [{ title: 'a', items: [1, '2:*_1'] }, { title: 'b', items: [3], from: [0, 0, 10] }] }] }, answer), text = steps.findings.map((f: any) => f.text).join('\n');
  assert.match(text, /No step adds 1 of item 2/); assert.match(text, /Step 2: item 3 \(Lid\) cannot come straight in from \[0,0,10\]: item 1 is in the way\. Free from \+x/); assert.deepEqual(asked.find((r) => r.kind === 'paths').steps[1].fixed, [0, 1]);
});

test('every character comes from the ISO 3098 font, or is reported', async () => {
  const r = await draw(one(FULL, { sheet: { notes: ['Kanten −0,3 … „gratfrei“', '漢'] } })), found: any[] = []; drawing.checkLettering(r.sheets, found);
  assert.ok(texts(r.sheets[0]).some((t: string) => t.includes('–0,3 ... "gratfrei"'))); assert.deepEqual(found.map((f) => f.rule), ['lettering']); assert.match(found[0].text, /漢/);
});

test('SVG and DXF carry the sheet in millimetres', async () => {
  const p = (await draw(one())).sheets[0].p, svg = sheet.toSvg(p), dxf = sheet.toDxf(p);
  assert.match(svg, /^<svg [^>]*width="420mm" height="297mm" viewBox="0 0 420 297"/); assert.match(svg, /font-family:osifont/); assert.match(dxf, /AC1009/); assert.match(dxf, /%%c6/); assert.ok(dxf.trim().endsWith('EOF'));
  assert.equal(new Set(dxf.split('\n').filter((l, i, a) => a[i - 1] === '8')).has('VISIBLE'), true);
});

test('the geometry script reads a real STEP', { skip: process.env.CLANKER_CAD_TESTS !== '1' && 'needs text-to-cad: set CLANKER_CAD_TESTS=1' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drawing-cad-')); try {
    fs.writeFileSync(path.join(dir, 'm.py'), 'import build123d as bd\nwith bd.BuildPart() as p:\n    bd.Box(60, 40, 20, align=(bd.Align.MIN,) * 3)\n    with bd.Locations((10, 12, 20)):\n        bd.CounterBoreHole(3, 5, 4)\nbd.export_step(p.part, "a.step")\n'); assert.equal(spawnSync('cad', ['run', 'm.py'], { cwd: dir }).status, 0);
    const r = await drawing.engine.geometry({ kind: 'part', file: path.join(dir, 'a.step'), views: [{ id: 'top', dir: [0, 0, 1], up: [0, 1, 0] }] }); assert.equal(r.features.holes.length, 1); assert.deepEqual(r.features.holes[0].bore, { d: 10, depth: 4 }); assert.equal(r.views.top.visible.filter((c: any) => c[0] === 'a').length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
