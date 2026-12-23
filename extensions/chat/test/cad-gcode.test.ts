const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const cad = require('../webview-src/scripts/cad-parsers.ts');
const g = require('../webview-src/scripts/cad-gcode.ts');
const stockSim = require('../webview-src/scripts/cad-stock.ts');
Object.assign(globalThis, { cadGcode: g, cadParsers: cad, cadStock: stockSim, cadAnalysis: require('../webview-src/scripts/cad-analysis.ts') });
const view = require('../webview-src/scripts/cad-toolpath.ts');
(globalThis as any).cadToolpath = view;
const motion = require('../webview-src/scripts/cad-motion.ts');
const { cleanMarkup, describeCadMoment } = require('../lib/markup.ts');
const { parseArgs } = require('../lib/clanker-preview.ts');
const samples = require('./cad-gcode-samples.ts');
const { zip64 } = require('./sample-3mf.ts');

const near = (a: number, b: number, tol = 1e-3, note = '') => assert.ok(Math.abs(a - b) <= tol, `${note} ${a} should be within ${tol} of ${b}`);
const read = (text: string, machine = '', name = 'job.nc') => cad.parseCad(Buffer.from(text), name) && g.parseGcode(Buffer.from(text), name, machine ? { machine } : {}).toolpath;
const end = (tp: any, i = tp.count) => [...tp.points.subarray(i * 3, i * 3 + 3)];
const codes = (tp: any) => tp.findings.filter((f: any) => f.level !== 'info').map((f: any) => f.code);

test('every machine is recognised from its program and keeps its own axes', () => {
  assert.equal(read(samples.plate).machine, 'mill');
  assert.equal(read(samples.sign).machine, 'laser');
  assert.equal(read(samples.tower({ layers: 4 }), '', 'tower.gcode').machine, 'print');
  const shaft = read(samples.shaft);
  assert.equal(shaft.machine, 'lathe');
  // Lathe Z runs along world X, and X words are diameters.
  assert.deepEqual([shaft.stock.min[0], shaft.stock.max[0], shaft.stock.max[2]], [-89, 1, 21]);
  assert.equal(read(samples.shaft, 'mill').machine, 'mill', 'the choice in the panel wins');
});

test('arcs, planes, inches, relative moves and work offsets land where the machine would', () => {
  const arc = read('G21 G90 G17\nG0 X10 Y0 Z0\nG3 X0 Y10 I-10 J0 F100\nG91 G1 X5\nG90 G20 X1 Y0\nM30');
  for (let i = 1; i <= arc.count; i++) { const [x, y] = end(arc, i); if (arc.lines[i - 1] === 3) near(Math.hypot(x, y), 10, 0.02, 'on the arc'); }
  near(end(arc)[0], 25.4); near(end(arc)[1], 0);
  const last = arc.lines.lastIndexOf(4);
  near(end(arc, last + 1)[0], 5, 1e-3, 'relative X');
  const side = read('G21 G90 G18\nG0 X0 Y0 Z0\nG2 X10 Z0 I5 K0 F200\nM30');
  assert.ok(Math.max(...Array.from({ length: side.count + 1 }, (_, i) => Math.abs(end(side, i)[2]))) > 4.9, 'the XZ plane bows in Z');
});

test('drilling cycles expand to pecks and stop at G80', () => {
  const tp = read('G21 G90\nT1 M6 (D5 DRILL)\nG0 X0 Y0 Z10\nG98 G83 X0 Y0 Z-9 R2 Q3 F100\nX20\nG80\nG0 X50\nM30');
  const depths = Array.from({ length: tp.count }, (_, i) => (tp.kinds[i] === g.K.DRILL ? end(tp, i + 1)[2] : 0));
  near(Math.min(...depths), -9);
  assert.ok(depths.filter((z) => z < 0).length >= 6, 'both holes are pecked');
  assert.ok(end(tp)[2] >= 2, 'the last move stays above the part');
});

test('a slicer file brings layers, line types, bead size, filament and its own clock', () => {
  const tp = read(samples.tower({ layers: 8 }).replace('12m 30s', '1m 40s'), '', 'tower.gcode');
  assert.equal(tp.layerStart.length, 8);
  near(tp.layerZ[7], 1.6, 1e-3);
  assert.equal(tp.stats.source, 'PrusaSlicer 2.9.0');
  const wall = Array.from(tp.kinds as Uint8Array).findIndex((k) => g.KINDS[k].label === 'Outer wall');
  near(tp.sizes[wall * 2], 0.45, 0.02, 'width'); near(tp.sizes[wall * 2 + 1], 0.2, 1e-3, 'height');
  assert.ok(tp.stats.filamentMm > 0 && tp.stats.grams > 0);
  near(tp.times[tp.count], tp.stats.slicerSeconds, 0.1, 'the clock ends on the slicer time');
  assert.ok(Math.abs(tp.stats.seconds - tp.times[tp.count]) > 1, 'the own estimate stays separate');
  for (let i = 1; i <= tp.count; i++) assert.ok(tp.times[i] >= tp.times[i - 1], 'time only runs forward');
});

test('time, position and source line convert into each other', () => {
  const tp = read(samples.plate);
  for (const share of [0, 0.2, 0.55, 0.9, 1]) { const t = tp.times[tp.count] * share; near(g.timeOf(tp, g.moveAt(tp, t)), t, 1e-6); }
  const move = g.moveOfLine(tp, 69);
  assert.equal(tp.lines[move], 69);
  assert.match(g.lineText(tp, 69), /X5/);
  assert.equal(g.clock(3 * 3600 + 120), '3 h 2 min');
});

test('milling removes the pocket and finds the rapid move that runs through the plate', () => {
  const tp = read(samples.plate), sim = stockSim.create(tp);
  assert.deepEqual(tp.toolTable.map((t: any) => [t.id, t.diameter, t.type]), [[1, 12, 'flat'], [2, 6, 'flat'], [3, 5, 'drill']]);
  assert.deepEqual(tp.operations.map((o: any) => o.name), ['FACE TOP', 'POCKET', 'OUTSIDE CONTOUR', 'DRILL HOLES', 'MOVE BACK TOO LOW'].slice(0, tp.operations.length));
  sim.finish(); sim.seek(tp.count);
  assert.deepEqual([...new Set(sim.crashes.map((c: any) => c.line))], [84, 85], 'only the deliberate crash');
  const { stock } = sim, at = (x: number, y: number) => stock.data[(Math.round((y - stock.min[1]) / stock.cell) * stock.nx + Math.round((x - stock.min[0]) / stock.cell)) * 2];
  near(at(31, 30), -6, 0.01, 'pocket floor'); near(at(20, 30), -1, 0.01, 'faced top'); near(at(90, 50), -12, 0.6, 'through hole');
  // Going back in time puts the material back.
  sim.seek(0);
  near(at(31, 30), 0, 0.01, 'raw block');
});

test('cut walls stand exactly on the cutter edge, ramps cut to full depth and a plain retract is no crash', () => {
  const head = 'G21 G90\n(STOCK X0 Y0 Z-10 X60 Y40 Z0)\n(T1 D=8. CR=0. - flat end mill)\nT1 M6\nS6000 M3\n';
  const run = (code: string) => { const tp = read(`${head}${code}\nM30`, 'mill'), sim = stockSim.create(tp); sim.finish(); sim.seek(tp.count); return sim; };
  const { stock } = run('G0 X10 Y20 Z2\nG1 Z-5 F200\nX50 F800\nG0 Z5');
  // Across the slot at X 30: the corners around the wall sit at Y 24, one high and one low.
  const col = Math.round((30 - stock.min[0]) / stock.cell), corner = (y: number) => { const at = (y * stock.nx + col) * 2, rest = stock.data[at + 1] % 65536; return [stock.min[1] + (y + (rest % 256 - 128) / 127) * stock.cell, stock.data[at]]; };
  const wall = Array.from({ length: stock.ny }, (_, y) => corner(y)).filter(([y]) => Math.abs(y - 24) < stock.cell / 100);
  assert.deepEqual([...new Set(wall.map(([, z]) => Math.round(z)))].sort((a, b) => a - b), [-5, 0], 'a straight wall, not a slope');
  const ramp = run('G0 X10 Y20 Z0\nG1 X50 Z-6 F800\nG0 Z10');
  assert.equal(ramp.crashes.length, 0, 'lifting out of a ramp is safe');
  near(ramp.stock.data[(Math.round(20 / ramp.stock.cell) * ramp.stock.nx + Math.round(30 / ramp.stock.cell)) * 2], -3.6, 0.05, 'the leading edge cuts deepest');
});

test('machine parts are clean meshes and cutters keep their real diameter', () => {
  (globalThis as any).cadStock = stockSim;
  const parts = require('../webview-src/scripts/cad-tools.ts'), S = parts.STRIDE, make = (machine: string, tool: any = {}) => parts.tool({ machine, toolTable: [{ id: 1, color: '#35a7ff', ...tool }] }, 1, 60, 8);
  const models: [string, any][] = [['print', make('print')], ['laser', make('laser')], ['chuck', parts.chuck(20, 12)], ...['flat', 'ball', 'vbit', 'drill'].map((type): [string, any] => [type, make('mill', { type, diameter: 6, angle: 90 })]), ...['turn', 'bore', 'groove', 'thread', 'drill'].map((type): [string, any] => [`lathe ${type}`, make('lathe', { type, diameter: 10 })])];
  for (const [name, m] of models) for (const data of [m.still, m.spin, m.beam] as Float32Array[]) {
    assert.equal(data.length % (S * 3), 0, name);
    for (let i = 0; i < data.length; i += S) near(Math.hypot(data[i + 3], data[i + 4], data[i + 5]), 1, 1e-3, `${name}: normal`);
  }
  for (const type of ['flat', 'ball', 'drill']) {
    const d = make('mill', { type, diameter: 6, angle: 118 }).spin as Float32Array;
    let wide = 0, low = Infinity;
    for (let i = 0; i < d.length; i += S) { low = Math.min(low, d[i + 2]); if (d[i + 2] < 8) wide = Math.max(wide, Math.hypot(d[i], d[i + 1])); }
    near(wide, 3, 0.02, `${type}: radius`); near(low, 0, 1e-6, `${type}: tip`);
  }
});

test('turning follows the roughing cycle, the finishing pass, the groove and the bore', () => {
  const tp = read(samples.shaft), sim = stockSim.create(tp);
  sim.finish(); sim.seek(tp.count);
  assert.equal(sim.crashes.length, 0);
  const { stock } = sim, at = (z: number) => [0, 1].map((k) => stock.data[Math.round((z - stock.min[0]) / stock.cell) * 2 + k]);
  near(at(-20)[0], 10, 0.2, 'Ø20'); near(at(-40)[0], 13, 0.2, 'groove Ø26'); near(at(-46)[0], 17, 0.2, 'Ø34'); near(at(-80)[0], 21, 0.2, 'bar');
  near(at(-15)[1], 5, 0.2, 'bore Ø10'); near(at(-60)[1], 0, 0.01, 'solid behind the bore');
});

test('checks name the line: cut order, cold extrusion, missing feed; a clean program has none', () => {
  const sign = read(samples.sign);
  assert.deepEqual(sign.findings.filter((f: any) => f.level === 'warn').map((f: any) => f.line), [11]);
  assert.deepEqual(codes(read(samples.shaft)), []);
  assert.deepEqual(codes(read(samples.tower({ layers: 4 }), '', 'tower.gcode')), []);
  assert.ok(codes(read(samples.tower({ layers: 4 }).replace('M104 S215\n', ''), '', 'tower.gcode')).includes('cold'));
  // Whatever cannot be drawn is named, so an incomplete preview never looks complete.
  const start = 'G21 G90\n(T1 D6)\nT1 M6\nS500 M3\nG0 X0 Y0 Z5\nG1 Z1 F100\n';
  for (const [line, code] of [['G1 X10 A90', 'axes'], ['G68 X0 Y0 R45', 'rotation'], ['G0 X#1', 'macro']]) assert.ok(codes(read(`${start}${line}\nM30`, 'mill')).includes(code), code);
  assert.ok(codes(read('G21 G99\nT0101\nS500 M3\nG0 X42 Z2\nG0 Z1\nG72 W2 R0.5\nM30', 'lathe')).includes('g72'));
  assert.ok(codes(read('G21 G90\nT1 M6\nS5000 M3\nG0 X0 Y0 Z2\nG1 Z-1\nX20\nM30')).includes('no-feed'));
});

test('a sliced .gcode.3mf shows its program, not its empty model', () => {
  const zip = zip64([['3D/3dmodel.model', '<model/>'], ['Metadata/plate_1.gcode', samples.tower({ layers: 3 })]]);
  const scene = cad.parseCad(new Uint8Array(zip), 'part.gcode.3mf');
  assert.equal(scene.toolpath.machine, 'print');
  assert.equal(scene.toolpath.layerStart.length, 3);
});

test('unreadable files say why', () => {
  assert.throws(() => read('GCDE\u0001binary'), /binary G-code/i);
  assert.throws(() => read('CDF\u0001\u0000\u0000data'), /not G-code/);
  assert.throws(() => read('just a note\n'), /no moves/);
});

test('the viewer treats a program as its own kind of file', () => {
  const scene = cad.parseCad(Buffer.from(samples.shaft), 'shaft.nc');
  assert.equal(scene.format, 'GCODE');
  assert.equal((globalThis as any).cadAnalysis.detectProfile(scene, 'shaft.nc'), 'machine');
  assert.equal(cad.resolveSceneOrientation(scene).upAxis, 'z');
  const doc = motion.defaultDoc(scene);
  assert.deepEqual(doc.tracks, [{ type: 'program' }]);
  assert.equal(doc.duration, 24, 'long programs play as a time lapse');
  near(motion.evaluate(doc, 6, scene).program, 0.25);
  const held = motion.cleanDoc({ duration: 10, tracks: [{ type: 'program', keys: [{ t: 0, v: 0.5 }, { t: 10, v: 0.7, ease: 'linear' }] }] }, scene);
  near(motion.evaluate(held, 5, scene).program, 0.6);
  assert.match(motion.caption(scene, motion.evaluate(doc, 17, scene)), /T\d/);
  assert.equal(motion.available(cad.parseSTL('solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a', 'a.stl')).program, false);
});

test('colours carry the kind for the show and hide mask, and a click finds the move', () => {
  const tp = read(samples.sign), kind = view.colorsFor(tp, 'kind'), power = view.colorsFor(tp, 'power');
  for (let i = 0; i < tp.count; i++) { assert.equal(kind[i * 4 + 3], tp.kinds[i]); assert.equal(power[i * 4 + 3], tp.kinds[i]); }
  // A plain top view: 1 mm is 1 px, X right, Y up, over a 200 px square.
  const vp = Float32Array.from([0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 0.01, 0, 0, 0, 0, 1]);
  const i = view.pick(tp, { show: ~0 }, vp, 100 + 60, 100 - 10, 200, 200);
  assert.equal(tp.lines[i], 6);
  assert.equal(view.pick(tp, { show: 0 }, vp, 160, 90, 200, 200), -1, 'hidden moves cannot be picked');
});

test('the assistant gets the line, the position and the findings, cleaned', () => {
  const cadView = cleanMarkup({ width: 10, height: 10, items: [], cad: { format: 'GCODE', mode: '3d', program: { machine: 'mill', line: 84, code: 'G0 X50 Y5 Z3', now: 'Rapid', position: [50, 5, 3], complete: false, findings: ['line 84: Rapid move runs through material'], evil: 'x' } } }).cad;
  assert.equal(cadView.program.evil, undefined);
  assert.match(describeCadMoment(cadView).join('\n'), /line 84: "G0 X50 Y5 Z3".*\n.*runs through material/);
  assert.equal(cleanMarkup({ width: 10, height: 10, items: [], cad: { format: 'GCODE', mode: '3d', program: { machine: 'rm -rf', line: 1 } } }).cad.program, undefined);
});

test('the preview command takes a machine, a colour and a stopping point', () => {
  const { opts } = parseArgs(['render', 'x.nc', '--machine', 'lathe', '--line', '29', '--color', 'tool']);
  assert.deepEqual(opts.program, { machine: 'lathe', line: 29, color: 'tool' });
  assert.throws(() => parseArgs(['render', 'x.nc', '--progress', '3']), /0 to 1/);
  assert.throws(() => parseArgs(['render', 'x.nc', '--machine', 'router']), /mill/);
});
