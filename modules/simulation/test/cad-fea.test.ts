'use strict';

// Strength studies and exact collisions without cad or CalculiX: loads on a hand-made skin, face selectors, verdicts, printed tables.
const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const deck = require('../src/cad-fea-deck.ts');
const fea = require('../src/cad-fea.ts');
const collisions = require('../src/cad-collisions.ts');

type Vec = [number, number, number];
const near = (got: number[], want: number[], eps: number, what: string) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= eps, `${what}: ${got} instead of ${want}`));

/** A skin of six-node triangles over a grid; `at` places a point (u, v in 0..1) on the surface. */
function skin(faces: { ref: string; nu: number; nv: number; at: (u: number, v: number) => Vec }[]) {
  const xyz: number[] = [NaN, NaN, NaN], tris: any[] = [];
  const node = (p: Vec) => { xyz.push(...p); return xyz.length / 3 - 1; };
  faces.forEach(({ nu, nv, at }, face) => {
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const p = (a: number, b: number): [number, number] => [(i + a) / nu, (j + b) / nv];
      for (const c of [[p(0, 0), p(1, 0), p(1, 1)], [p(0, 0), p(1, 1), p(0, 1)]]) {
        const mid = (a: number[], b: number[]) => node(at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
        tris.push({ nodes: [...c.map(([u, v]) => node(at(u, v))), mid(c[0], c[1]), mid(c[1], c[2]), mid(c[2], c[0])], element: tris.length + 1, side: 1, part: face, face });
      }
    }
  });
  return { xyz: Float64Array.from(xyz), skin: tris, faces: faces.map((f) => f.ref), elements: [] };
}
const plate = { ref: 'P/face 1', nu: 2, nv: 2, at: (u: number, v: number): Vec => [u * 20, v * 10, 5] };
const bore = (ref: string, r: number, n: number, inward: boolean, turn = 0) => ({ ref, nu: n, nv: 3, at: (u: number, v: number): Vec => { const a = (inward ? 1 - u : u) * Math.PI + turn; return [r * Math.cos(a), r * Math.sin(a), v * 20]; } });

test('every load type puts exactly the asked force and moment on the face', () => {
  const mesh = skin([plate]), faces = ['P/face 1'], centre: Vec = [10, 5, 5];
  const of = (load: any) => deck.resultant(mesh, deck.loadForces(mesh, { faces, ...load }, () => 0, []), centre);
  const force = of({ type: 'force', vector_N: [3, -4, 10] });
  near(force.force, [3, -4, 10], 1e-9, 'force'); near(force.moment, [0, 0, 0], 1e-6, 'force without a moment');
  const moment = of({ type: 'moment', vector_Nmm: [100, -50, 70] });
  near(moment.force, [0, 0, 0], 1e-9, 'moment without a force'); near(moment.moment, [100, -50, 70], 1e-6, 'moment');
  const remote = of({ type: 'remote_force', vector_N: [0, 0, -10], at_mm: [110, 5, 5] });
  near(remote.force, [0, 0, -10], 1e-9, 'remote force'); near(remote.moment, [0, 1000, 0], 1e-6, 'its lever');
  near(of({ type: 'pressure', pressure_MPa: 0.5 }).force, [0, 0, -100], 1e-9, 'pressure on 200 mm²');
  assert.throws(() => of({ type: 'magnet' }), /Unknown load type/);
});

test('a bearing load presses on one side of the hole only', () => {
  const mesh = skin([bore('H/face 1', 10, 16, true)]);
  const forces = deck.loadForces(mesh, { type: 'bearing', faces: ['H/face 1'], vector_N: [0, 500, 0] }, () => 0, []);
  near(deck.resultant(mesh, forces).force, [0, 500, 0], 5, 'bearing load');
  assert.throws(() => deck.loadForces(mesh, { type: 'bearing', faces: ['H/face 1'], vector_N: [0, -500, 0] }, () => 0, []), /pushes away/);
});

test('contact surfaces are cut to what faces each other, and their meshing misfit is measured', () => {
  const mesh = skin([bore('Shaft/face 1', 10, 8, false), bore('Shaft/face 2', 10, 8, false, Math.PI), bore('Jaw/face 1', 10, 7, true)]);
  const [shaft, jaw] = deck.facing(mesh, deck.facesOnMesh(mesh, ['Shaft/face 1', 'Shaft/face 2']), deck.facesOnMesh(mesh, ['Jaw/face 1']));
  assert.equal(jaw.length, 42, 'the whole jaw is used');
  assert.ok(shaft.length >= 48 && shaft.length < 80, `the far side of the shaft is left out (${shaft.length} of 96)`);
  const miss = deck.misfitOf(mesh, shaft, jaw);
  assert.ok(miss.typical > 1e-6 && miss.worst < 0.02, `curved meshes miss by microns, not by the distance between points: ${JSON.stringify(miss)}`);
  const flat = skin([plate, { ...plate, ref: 'Q/face 1', at: (u, v) => [20 - u * 20, v * 10, 5] }]);
  assert.ok(deck.misfitOf(flat, ...deck.facing(flat, deck.facesOnMesh(flat, ['P/face 1']), deck.facesOnMesh(flat, ['Q/face 1']))).worst < 1e-9, 'flat faces fit');
});

test('a long pin is refined along its length, and a fillet of the same radius is left alone', () => {
  const book = Object.create(fea.FaceBook.prototype), Pin = { ref: 'Pin' }, Jaw = { ref: 'Jaw' };
  const round = (ref: string, center_mm: Vec, area_mm2: number, min: Vec, max: Vec, surface = 'cylinder', radius_mm = 6) => ({ ref, surface, normal: null, center_mm, area_mm2, radius_mm, box: { min, max } });
  const bore = round('Jaw/face 1', [46, -16, 1.5], 1546, [40, -22, -19], [52, -10, 22]), fillet = round('Jaw/face 2', [29, -18, -21], 299, [27, -36, -25], [33, -1, -19]);
  Object.assign(book, { file: 'x.step', lists: new Map([['Pin', [round('Pin/face 1', [46, -16, 4], 2714, [40, -22, -32], [52, -10, 40])]], ['Jaw', [bore, fillet]]]) });
  const balls = fea.roundContacts(book, [{ between: [Pin, Jaw] }], { size_mm: 12 });
  assert.equal(balls.length, 7);
  assert.ok(balls.every((b: any) => b.radius_mm === 7.5 && b.size_mm === 2.4 && b.center_mm[0] === 46 && b.center_mm[1] === -16 && b.center_mm[2] > -19 && b.center_mm[2] < 22), JSON.stringify(balls));
  // A short pin keeps its one ball.
  Object.assign(book, { lists: new Map([['Pin', [round('Pin/face 1', [0, 0, 2.5], 785, [-50, -50, 0], [50, 50, 5], 'cylinder', 50)]], ['Jaw', [round('Jaw/face 1', [0, 0, 2.5], 785, [-50, -50, 0], [50, 50, 5], 'cylinder', 50)]]]) });
  assert.deepEqual(fea.roundContacts(book, [{ between: [Pin, Jaw] }], { size_mm: 40 }).map((b: any) => [b.radius_mm, b.size_mm]), [[100.03, 20]]);
});

test('faces are found by part, direction, radius and place, and never guessed', () => {
  const book = Object.create(fea.FaceBook.prototype);
  const face = (n: number, surface: string, normal: Vec | null, center_mm: Vec, area_mm2: number, radius_mm = 0) => ({ ref: `Arm/face ${n}`, surface, normal, center_mm, area_mm2, radius_mm });
  Object.assign(book, { file: 'arm.step', pairs: [], parts: [{ ref: 'Arm', name: 'Arm' }], lists: new Map([['Arm', [
    face(1, 'plane', [0, 0, 1], [0, 0, 10], 400), face(2, 'plane', [0, 0, -1], [0, 0, 0], 400), face(3, 'cylinder', null, [-20, 0, 5], 188, 3), face(4, 'cylinder', null, [20, 0, 5], 188, 3), face(5, 'cylinder', null, [0, 0, 5], 314, 5)]]]) });
  assert.deepEqual(book.resolve({ normal: '+z' }), ['Arm/face 1']);
  assert.deepEqual(book.resolve({ radius_mm: 5 }), ['Arm/face 5']);
  assert.deepEqual(book.resolve({ radius_mm: 3, near_mm: [19, 0, 0] }), ['Arm/face 4']);
  assert.deepEqual(book.resolve({ radius_mm: 3, count: 'all' }), ['Arm/face 3', 'Arm/face 4']);
  assert.throws(() => book.resolve({ radius_mm: 3 }), /matches 2 faces, expected 1/);
  assert.throws(() => book.resolve({ radius_mm: 3, near_mm: [0, 0, 5] }), /ambiguous/);
  assert.throws(() => book.resolve({ colour: 'red' }), /not "colour"/);
  assert.deepEqual(book.resolve(book.pin('Arm/face 4')), ['Arm/face 4'], 'a pinned face finds itself');
  const study = fea.mapFaces({ fixtures: [{ faces: [{ normal: '-z' }] }], cases: [{ name: 'a', loads: [{ type: 'force', faces: [{ normal: '+z' }] }] }], loads: [{ type: 'preload', between: [[{ normal: '+z' }], [{ normal: '-z' }]] }] }, (e: any) => book.resolve(e));
  assert.deepEqual([study.fixtures[0].faces, study.cases[0].loads[0].faces, study.loads[0].between], [['Arm/face 2'], ['Arm/face 1'], [['Arm/face 1'], ['Arm/face 2']]]);
});

test('vehicle cases push the right way and name what they assume', () => {
  const { cases, assumptions } = fea.vehicleCases({ mass_kg: 100, cog_mm: [0, 0, 500], faces: ['A/face 1'], forward: '+x', up: '+z', wind: { front_m2: 0.5, speed_kmh: 130, cd: 1.2 } });
  const total = (name: string) => cases.find((c: any) => c.name === name).loads.reduce((s: number[], l: any) => s.map((v, i) => v + l.vector_N[i]), [0, 0, 0]);
  const wind = 0.5 * 1.25 * 1.2 * 0.5 * (130 / 3.6) ** 2;
  near(total('braking'), [0.8 * 981, 0, -981], 0.01, 'braking throws the load forwards, and no head wind helps');
  near(total('accelerating'), [-0.5 * 981 - wind, 0, -981], 0.01, 'accelerating pulls it back, with the wind');
  near(total('cornering left'), [-wind, -0.5 * 981, -981], 0.01, 'a left curve throws it to the right');
  near(total('bump'), [-wind, 0, -3 * 981], 0.01, 'bump');
  assert.ok(assumptions.some((a: string) => /Bump 3 g/.test(a) && /assumption/.test(a)));
  assert.ok(fea.vehicleCases({ mass_kg: 1, cog_mm: [0, 0, 0], faces: ['x'] }).assumptions.some((a: string) => /No wind/.test(a)));
});

test('the higher of both stress readings sets the safety factor and warns below the margin', () => {
  const { safety, findings } = fea.judge([{ name: 'Backe', yield_MPa: 390, peak_MPa: 153.9, peak_gauss_MPa: 214 }], 2);
  assert.equal(safety.safety_factor, 1.822); assert.equal(safety.governed_by, 'integration points');
  assert.equal(findings[0].code, 'gauss_below_margin'); assert.match(findings[0].message, /1\.822.*2\.534/);
  assert.equal(fea.judge([{ name: 'ok', yield_MPa: 390, peak_MPa: 100, peak_gauss_MPa: 120 }], 2).findings.length, 0);
  const inside = fea.judge([{ name: 'Notch', yield_MPa: 250, peak_MPa: 210, peak_gauss_MPa: 310 }], 2);
  assert.deepEqual(inside.findings.map((f: any) => [f.severity, f.code]), [['error', 'yields']], 'yielding that only the raw stress shows is an error, also when the averaged one is already under the margin');
  assert.deepEqual(fea.judge([{ name: 'Edge', yield_MPa: 149.95, peak_MPa: 150, peak_gauss_MPa: 140 }], 1).findings.map((f: any) => f.code), ['yields'], 'a factor of 0.9997 is below 1, whatever it rounds to');
  assert.deepEqual([true, false].map((known) => fea.judge([{ name: 'P', yield_MPa: 100, peak_MPa: 60, peak_gauss_MPa: 55 }], 2, known).findings.length), [0, 1], 'what cad has already reported is not repeated');
  assert.deepEqual(fea.judge([{ name: 'Insert', peak_MPa: 50, peak_gauss_MPa: 60 }], 2).findings.map((f: any) => f.code), ['no_yield'], 'a part that cannot be judged is named');
});

test('"holds" needs every margin kept and nothing left open', () => {
  const warn = (code: string) => ({ severity: 'warning', code }), of = (...f: any[]) => fea.verdictOf(f);
  assert.deepEqual(of(), { verdict: 'holds', open: [] });
  assert.equal(of(warn('probe_off')).verdict, 'holds');
  assert.deepEqual(of(warn('mesh_not_checked')), { verdict: 'not_proven', open: ['mesh_not_checked'] });
  assert.deepEqual(of(warn('mesh_not_checked'), warn('slip_margin_low')), { verdict: 'below_margin', open: ['slip_margin_low', 'mesh_not_checked'] });
  assert.deepEqual(of({ severity: 'warning', type: 'mesh_not_converged' }).verdict, 'not_proven', "cad's own findings count too");
  assert.equal(of(warn('low_margin'), { severity: 'error', code: 'slips' }).verdict, 'fails');
});

test('the mesh check follows every spot that can decide, in every case', async () => {
  const part = (name: string, yield_MPa: number, peak: number, gauss: number, x: number) => ({ name, yield_MPa, peak_MPa: peak, peak_gauss_MPa: gauss, peak_at_mm: [x, 0, 0], peak_gauss_at_mm: [x + 1, 0, 0] });
  const hot = (m: any) => fea.hotSpots(m).filter((s: any) => s.hot).map((s: any) => s.key);
  assert.deepEqual(hot({ cases: [{ case: 'a', parts: [part('Shaft', 600, 220, 210, 0), part('Housing', 240, 110, 130, 50)] }, { case: 'b', slip: {} }] }), ['Housing', 'Shaft']);
  assert.deepEqual(hot({ parts: [part('Strong', 900, 220, 210, 0), part('Weak', 100, 80, 85, 50)] }), ['Weak'], 'a part far from its limit is left alone');
  // Case a has the higher peak and is settled; the fillet of case b still climbs.
  const climb = [110, 150, 200, 240, 252, 255], seen: any[] = [];
  const at = (turn: number) => ({ measurements: { mesh: { size_mm: 10, elements: 1 }, cases: [{ case: 'a', parts: [part('Arm', 250, 120, 100, 0)] }, { case: 'b', parts: [part('Arm', 250, climb[turn], 100, 80)] }] } });
  const { settled, history } = await fea.converge({}, at(0), (study: any) => { seen.push(study.mesh.refine); return at(seen.length); });
  assert.deepEqual(seen[0].map((r: any) => r.center_mm[0]), [0, 80], 'both cases are refined');
  assert.deepEqual([settled, history.length], [true, 5]); assert.equal(history.at(-1).error_estimate_pct, 1.67);
});

test('a peak has settled only when its changes shrink', () => {
  assert.equal(fea.errorLeft([0.02]), Infinity, 'one change proves nothing');
  assert.ok(fea.errorLeft([0.0269, 0.0255]) > 0.4, 'a creeping peak has not');
  assert.equal(fea.errorLeft([0.002, 0.009]), Infinity, 'nor has one that moves faster and faster, however little');
  near([fea.errorLeft([0.08, 0.02]), fea.errorLeft([0.04, 0.02]), fea.errorLeft([0.004, 0.003, 0.006])], [0.02 / 3, 0.02, 0.006], 1e-12, 'what is left');
});

test('a ball between two jaws leads both contacts', () => {
  const face = (element: number) => ({ element, side: 1 }), ball = [face(1), face(2)], pairs = [{ slave: ball, master: [face(10)] }, { slave: [face(2), face(3)], master: [face(20)] }];
  fea.ownFaces(pairs);
  assert.deepEqual(pairs.map((p) => p.slave[0].element), [10, 20]); assert.equal(pairs[0].master, ball);
  const apart = [{ slave: [face(1)], master: [face(10)] }, { slave: [face(2)], master: [face(10)] }]; fea.ownFaces(apart);
  assert.deepEqual(apart.map((p) => p.slave[0].element), [1, 2], 'left alone when nothing is shared');
  assert.throws(() => fea.ownFaces([1, 2, 3].map(() => ({ slave: [face(1)], master: [face(2)] }))), /share the same faces/);
});

test('a load that is not a number is refused', () => {
  assert.throws(() => deck.loadForces(null, { type: 'force', faces: [], vector_N: [1, NaN, 0] }, () => 0), /not a number/);
});

test('the constants in the code are the ones the Lean proofs are about', () => {
  const lean = fs.readFileSync(path.join(__dirname, '../../../docs/verification/lean/ClankerFea.lean'), 'utf8');
  for (const name of ['triRule_exact', 'tet_mixed', 'extrapolation_exact', 'spread_moment', 'moment_exact']) assert.match(lean, new RegExp(`theorem ${name}\\b`));
  const q = Math.sqrt(15), s1 = (6 - q) / 21, s2 = (6 + q) / 21, w1 = (155 - q) / 2400, w2 = (155 + q) / 2400;
  near(deck.TRI_RULE.flat(), [1 / 3, 1 / 3, 9 / 80, s1, s1, w1, 1 - 2 * s1, s1, w1, s1, 1 - 2 * s1, w1, s2, s2, w2, 1 - 2 * s2, s2, w2, s2, 1 - 2 * s2, w2], 1e-15, 'triangle rule');
  const r = Math.sqrt(5);
  near([deck.TET_A, deck.TET_B, deck.EX_NEAR, deck.EX_FAR], [(5 + 3 * r) / 20, (5 - r) / 20, (1 + 3 * r) / 4, (1 - r) / 4], 1e-15, 'tetrahedron rule and extrapolation');
});

const round3 = (v: number) => Number(v.toFixed(3));
test('fatigue is a Goodman estimate that says so', () => {
  const reversing = fea.fatigueOf({ ultimate_MPa: 500, kind: 'steel' }, 90) as any;
  assert.equal(reversing.endurance_MPa, 160); assert.equal(reversing.safety_factor, round3(160 / 90));
  const pulsating = fea.fatigueOf({ ultimate_MPa: 500, kind: 'steel', load_ratio: 0 }, 90) as any;
  assert.equal(pulsating.safety_factor, round3(1 / (45 / 160 + 45 / 500)));
  assert.match(pulsating.note, /Estimate only/);
  assert.throws(() => fea.fatigueOf({}, 90), /ultimate_MPa/);
});

test('sliding is told apart from tightening, from a loose preload and from an unfinished solve', () => {
  const pairs = [{ label: 'A ↔ B', friction: 0.2 }], body = (rate: number, load: number) => [{ nodes: [1], joints: [0], rate, load }], opts = { bodies: body(1, 100), first: 1, top: 2, squeeze: 1000 };
  const block = (time: number, used: number, spring: number) => [
    { title: `displacements (vx,vy,vz) for set NSOFT and time ${time}`, time, rows: [[1, spring, 0, 0]] },
    { title: `contact stress for time ${time}`, time, rows: [[1, 1, 10, used * 2, 0], [2, 1, 10, used * 2, 0]] }];
  const holds = fea.slipTrack([block(1, 0.4, 0.01), block(1.5, 0.3, 0.01), block(2, 0.6, 0.02), block(3, 0.6, 0.02), block(3.5, 0.9, 0.03), block(3.75, 1, 5), block(4, 1, 50)].flat(), pairs, opts);
  assert.equal(holds.slipsAt, 1.75); assert.equal(holds.holdsTo, 1.5); assert.equal(holds.seated, true);
  // 100 N clamp, 200 N push, friction 0.2: slides at 0.1 times the load. The springs take the rest from the first step on, at a steady pace.
  const swift = fea.slipTrack([block(1, 0.1, 0.01), block(1.2, 1, 9), block(1.4, 1, 18), block(2, 1, 45), block(3, 1, 45), block(4, 1, 120)].flat(), pairs, { ...opts, bodies: body(0.05 * 200, 200) });
  assert.deepEqual([swift.slipsAt, swift.holdsTo], [0.2, 0], 'a joint that slides from the first step on');
  const tightened = fea.slipTrack([block(1, 0.1, 5), block(1.2, 0.2, 5.001), block(1.6, 0.6, 5.003), block(2, 1, 5.3), block(3, 1, 5.3), block(4, 1, 9)].flat(), pairs, { ...opts, squeeze: 1e6, bodies: body(1, 20) });
  assert.equal(tightened.slipsAt, 1, 'what tightening moved does not count as pace');
  const adrift = fea.slipTrack([block(1, 0.1, 0), block(2, 0.1, 20), block(3, 0.1, 20)].flat(), pairs, { ...opts, bodies: body(0.5, 100) });
  near([adrift.sprung], [0.1], 1e-9, 'the share the helper springs carry');
  // Two bodies: the first slides, the second only stretches. A look at the sum of both would miss it.
  const two = (time: number, a: number, b: number) => [{ title: 'displacements for set NSOFT', time, rows: [[1, a, 0, 0], [2, b, 0, 0]] }, { title: 'contact stress', time, rows: [[1, 1, 10, 2, 0]] }, { title: 'contact stress', time, rows: [[2, 1, 10, 0.5, 0]] }];
  const other = fea.slipTrack([two(1, 0, 0), two(1.2, 9, 1), two(2, 45, 5), two(3, 45, 5), two(4, 120, 11)].flat(), [{ label: 'a', friction: 0.2 }, { label: 'b', friction: 0.2 }], { bodies: [{ nodes: [1], joints: [0], rate: 10, load: 200 }, { nodes: [2], joints: [1], rate: 1, load: 20000 }], first: 1, top: 2, squeeze: 1e6 });
  assert.equal(other.slipsAt, 0.2, 'each body is judged by its own load');
  assert.equal(fea.slipTrack(block(1, 1, 400), pairs, opts).seated, false, 'the preload threw the part away');
  const early = fea.slipTrack([], pairs, opts);
  assert.deepEqual([early.slipsAt, early.nearly, early.seated], [null, false, true], 'nothing printed is no verdict');
  const formFit = fea.slipTrack([block(1, 0.5, 0.01), block(1.5, 1, 0.015), block(2, 1, 0.02), block(3, 1, 0.02), block(4, 1, 0.03)].flat(), pairs, opts);
  assert.equal(formFit.slipsAt, null, 'used-up friction without runaway movement is carried by shape, not sliding');
  assert.equal(formFit.holdsTo, 2);
});

test('contact pressures are sorted by joint, so a smooth pin does not hide how much friction the others use', () => {
  const slaves = [[{ element: 1, side: 1 }], [{ element: 2, side: 3 }]];
  const all = { title: 'contact stress for all contact elements and time 1', time: 1, rows: [[1, 1, 10, 1.5, 0], [2, 3, 90, 0, 0]] };
  const [a, b] = deck.jointTables([all], slaves);
  assert.deepEqual([a.rows, b.rows], [[all.rows[0]], [all.rows[1]]]);
  const at = (time: number) => deck.jointTables([{ ...all, time }], slaves), pairs = [{ friction: 0.15, label: 'jaw' }, { friction: 0, label: 'pin' }];
  const { joints, nearly, spent } = fea.slipTrack([at(1), at(1.5), at(2), at(3.5)].flat(), pairs, { bodies: [{ nodes: [], joints: [0, 1], rate: 1, load: 1000 }], first: 1, squeeze: 1000, top: 2.25 });
  assert.deepEqual(joints.map((j: any) => [j.joint, j.used]), [['jaw', 1], ['pin', 0]]);
  assert.equal(nearly, true); assert.equal(spent, 0.5, 'the smooth pin does not hold the verdict back');
});

test('nodal forces are rotated into local *TRANSFORM frames when writing a deck', () => {
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const cards = [
    { head: '*NSET, NSET=T1', lines: ['1'] },
    { head: '*TRANSFORM, NSET=T1, TYPE=R', lines: [`${c}, ${s}, 0, ${-s}, ${c}, 0`] },
    { head: '*NSET, NSET=T2', lines: ['2'] },
    { head: '*TRANSFORM, NSET=T2, TYPE=C', lines: ['0, 0, 0, 0, 0, 10'] },
  ];
  const xyz = Float64Array.from([NaN, NaN, NaN, 0, 0, 0, 0, 10, 5]);
  const tr = deck.parseTransforms(cards, xyz);
  near(tr.get(1)![0], [c, s, 0], 1e-12, 'rect e1');
  near(tr.get(1)![1], [-s, c, 0], 1e-12, 'rect e2');
  near(tr.get(2)![0], [0, 1, 0], 1e-12, 'cyl radial e1 at +y');
  near(tr.get(2)![1], [-1, 0, 0], 1e-12, 'cyl tangent e2 at +y');
  const mesh = { xyz, elements: [{ id: 1, nodes: [1, 2, 1, 2, 1, 2, 1, 2, 1, 2], part: 0 }], skin: [], faces: [], model: '', boundary: [], forces: new Map(), held: new Set(), transforms: tr, glb: null };
  const text = deck.writeDeck(mesh, { steps: [{ forces: new Map([[1, [100 * c, 100 * s, 0]], [2, [0, 50, 0]]]), full: false, increment: 1 }], boundary: ['2, 3, 3'] });
  const cload = text.slice(text.indexOf('*CLOAD')).split('\n').slice(1, 3);
  assert.equal(cload.length, 2, 'each force aligns purely with local axis 1');
  assert.match(cload[0], /^1, 1, 1\.000000000e\+2$/);
  assert.match(cload[1], /^2, 1, 5\.000000000e\+1$/);
});

const joint = (name: string, type: string, bodies: (number | string)[], more = {}) => ({ name, type, axis: 'x', bodies, value: 0, min: 0, max: 10, pivot: [0, 0, 0], ...more });
test('joints of a controls file become links that move together and one pose per step', () => {
  const lid = joint('Lid', 'hinge', [1, 2]), slide = joint('Slide', 'slide', [2], { value: 5 });
  assert.deepEqual(collisions.linksOf([lid, slide]), [{ bodies: [1], chain: [0] }, { bodies: [2], chain: [0, 1] }]);
  const poses = collisions.posesOf([lid, slide], 2);
  assert.deepEqual(poses.map((p: any) => p.label), ['Lid 5°', 'Lid 10°', 'Slide 0 mm', 'Slide 10 mm'], 'the pose as built is not repeated');
  assert.deepEqual(poses[1].values, { j0_0: 10, j0_1: 10, j1_1: 0 });
  assert.deepEqual(poses[2].values, { j0_0: 0, j0_1: 0, j1_1: -5 });
});

test('a solver ended from outside is told apart from one that gave up', () => {
  // 241 and 247 are what `cad run ccx` returned after SIGTERM and SIGKILL.
  assert.deepEqual([[241, null], [247, null], [143, null], [null, 'SIGTERM']].map(([c, s]: any) => fea.endedFromOutside(c, s)), [true, true, true, true]);
  assert.deepEqual([0, 1, 201].map((c) => fea.endedFromOutside(c, null)), [false, false, false]);
});

test('incremental .dat stream parser matches full readDat across arbitrary chunk boundaries', () => {
  const sample = [
    '',
    ' displacements (vx,vy,vz) for set NSOFT and time  0.1200000E+01',
    '',
    '         1  1.250000E-03 -2.500000E-04  0.000000E+00',
    '         2  1.300000E-03 -2.400000E-04  1.000000E-06',
    '',
    ' contact stress for all contact elements and time  0.1200000E+01',
    '',
    '         1   1   1.000000E+01  1.500000E+00  0.000000E+00',
    '',
  ].join('\n');
  const full = deck.readDat(sample);
  const stream = new deck.DatStreamParser();
  for (let i = 0; i < sample.length; i += 17) stream.push(sample.slice(i, i + 17), false);
  stream.push('', true);
  assert.deepEqual(stream.tables, full);
  assert.equal(full.length, 2);
  assert.equal(full[0].rows.length, 2);
});

test('writeDeck clears inherited EL/NODE PRINT in non-full steps and writes restart decks cleanly', () => {
  const xyz = Float64Array.from([NaN, NaN, NaN, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const mesh = { xyz, elements: [{ id: 1, nodes: [1, 2, 3, 4, 1, 2, 3, 4, 1, 2], part: 0 }], skin: [], faces: [], model: '*MATERIAL, NAME=M0\n*ELASTIC\n210000, 0.3', boundary: ['1, 1, 3'], forces: new Map(), held: new Set([1]), glb: null };
  const f = new Map([[2, [10, 0, 0]]]);
  const fullDeck = deck.writeDeck(mesh, {
    steps: [
      { forces: f, full: true, increment: 1, restartWrite: true },
      { forces: f, full: false, increment: 0.2 },
    ],
    boundary: ['1, 1, 3'],
    springs: [{ nodes: [2], rate: 1 }],
  });
  assert.match(fullDeck, /\*RESTART, WRITE, FREQUENCY=1/);
  assert.match(fullDeck, /\*EL PRINT, ELSET=PART0, FREQUENCY=0\nS/);
  assert.match(fullDeck, /\*NODE PRINT, NSET=NALL, FREQUENCY=0\nU/);
  const restart = deck.writeRestartDeck(mesh, {
    readStep: 3,
    steps: [{ forces: f, increment: 1 }, { forces: f, increment: 0.2 }],
    springs: [{ nodes: [2], rate: 1 }],
  });
  assert.match(restart, /^\*RESTART, READ, STEP=3\n/);
  for (const text of [fullDeck, restart]) assert.equal(text.match(/\*RESTART, WRITE, FREQUENCY=0/g)?.length, 1, 'only the one checkpoint is written');
  assert.match(restart, /\*EL PRINT, ELSET=PART0, FREQUENCY=0\nS/);
});

test('writeResultGlb builds a valid glTF 2.0 binary without a template GLB and slipTrack closes at settledTime', () => {
  const m = { ...skin([plate]), meta: { bboxDiagonal: 25, occurrenceRef: 'P', documentRef: 'p.step', connections: null, isAssembly: false } };
  const n = m.xyz.length / 3;
  const von = [new Float64Array(n).fill(50)], move = new Float64Array(n * 3);
  const glb = deck.writeResultGlb(m, von, move, { safety_factor: 2.5 }, 'P von Mises');
  assert.equal(glb.readUInt32LE(0), 0x46546c67, 'glTF magic');
  const patched = deck.patchGlbExtras(glb, { verdict: 'holds' });
  const json = JSON.parse(patched.subarray(20, 20 + patched.readUInt32LE(12)).toString('utf8'));
  assert.equal(json.meshes[0].extras.verdict, 'holds');
  assert.equal(json.meshes[0].extras.safety_factor, 2.5);
  assert.ok(json.meshes[0].primitives[0].attributes._VON_MISES !== undefined);
  // slipTrack closes the latest increment immediately when .sta confirms settledTime.
  const pairs = [{ label: 'A ↔ B', friction: 0.2 }];
  const block = (time: number, used: number, spring: number) => [
    { title: `displacements (vx,vy,vz) for set NSOFT and time ${time}`, time, rows: [[1, spring, 0, 0]] },
    { title: `contact stress for time ${time}`, time, rows: [[1, 1, 10, used * 2, 0]] },
  ];
  const tables = [block(1, 0.2, 0.01), block(1.2, 0.3, 0.015), block(2, 0.5, 0.02), block(3, 0.5, 0.02), block(3.8, 1, 5)].flat();
  const opts = { bodies: [{ nodes: [1], joints: [0], rate: 1, load: 100 }], first: 1, top: 2.25, squeeze: 1000 };
  assert.equal(fea.slipTrack(tables, pairs, opts).slipsAt, null, 'unsettled last block waits without settledTime');
  assert.equal(fea.slipTrack(tables, pairs, { ...opts, settledTime: 3.8 }).slipsAt, 2, 'settledTime closes immediately');
});

test('a helper that dies ends the study with its own last words, not with a broken pipe', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fea-test-')), old = process.env.PATH, study = path.join(dir, 's.json');
  try {
    fs.writeFileSync(study, '{"loads":[]}'); fs.writeFileSync(path.join(dir, 'cad'), '#!/bin/sh\necho "no kernel" >&2\nexit 3\n', { mode: 0o755 });
    process.env.PATH = `${dir}${path.delimiter}${old}`;
    await assert.rejects(fea.runFea(path.join(dir, 'a.step'), { study, out: path.join(dir, 'out') }), /no kernel/);
  } finally { process.env.PATH = old; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('collisions reports volumes, allowed fits and an incomplete check from cad\'s answer', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-coll-test-')), old = process.env.PATH, file = path.join(dir, 'a.step');
  const answer = (m: object) => fs.writeFileSync(path.join(dir, 'cad'), `#!/bin/sh\necho "$@" > "${dir}/args"\ncat <<'X'\n${JSON.stringify({ ok: true, measurements: { poses: ['as built'], overlaps: [], fits: [], unmeasured: [], partial: false, ...m } })}\nX\n`, { mode: 0o755 });
  try {
    fs.writeFileSync(file, ''); process.env.PATH = `${dir}${path.delimiter}${old}`;
    answer({ overlaps: [{ between: ['asm/Pin', 'asm/Hub'], volume_mm3: 63.46021, poses: ['as built'] }] });
    const hit = collisions.runCollisions(file, { allow: [['Lid', 'Box']] });
    assert.equal(hit.ok, false); assert.deepEqual(hit.overlaps, [{ parts: ['Pin', 'Hub'], volume_mm3: 63.4602, poses: ['as built'] }]);
    assert.match(fs.readFileSync(path.join(dir, 'args'), 'utf8'), /step interference .*a\.step --fit Lid Box --json/);
    assert.match(collisions.describeCollisions(hit).join('\n'), /Pin ↔ Hub: 63\.4602 mm³/);
    answer({}); assert.equal(collisions.runCollisions(file, {}).ok, true);
    answer({ unmeasured: [{}] }); assert.equal(collisions.runCollisions(file, {}).ok, false, 'a pair that could not be measured is no pass');
    const stretch = path.join(dir, 'c.json'); fs.writeFileSync(stretch, JSON.stringify({ controls: [joint('Width', 'stretch', [0])] }));
    assert.throws(() => collisions.runCollisions(file, { controls: stretch }), /stretches the mesh/);
    assert.throws(() => collisions.runCollisions('part.stl', {}), /exact solids/);
  } finally { process.env.PATH = old; fs.rmSync(dir, { recursive: true, force: true }); }
});

/** A mesh of blocks `[x0, x1, y0, y1, z0, z1]` on a 1 mm grid, six tetrahedra to a cube, all in one part. */
function blocks(...list: number[][]) {
  const ids = new Map<string, number>(), xyz: number[] = [NaN, NaN, NaN], elements: any[] = [], open = new Map<string, any>();
  const node = (p: number[]) => { const k = p.join(); if (!ids.has(k)) { ids.set(k, xyz.length / 3); xyz.push(...p); } return ids.get(k)!; };
  for (const [x0, x1, y0, y1, z0, z1] of list) for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) for (let z = z0; z < z1; z++) for (const way of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const p = [x, y, z], corners = [node(p)]; for (const k of way) { p[k] += 1; corners.push(node(p)); }
    elements.push({ id: elements.length + 1, nodes: corners, part: 0 });
    for (let skip = 0; skip < 4; skip++) {
      const nodes = corners.filter((_n, i) => i !== skip), key = [...nodes].sort((a, b) => a - b).join(), at = (n: number) => xyz.slice(n * 3, n * 3 + 3) as Vec;
      if (open.delete(key)) continue;
      const [a, b, c] = nodes.map(at), outward = deck.vec.dot(deck.vec.cross(deck.vec.sub(b, a), deck.vec.sub(c, a)), deck.vec.sub(at(corners[skip]), a)) < 0;
      open.set(key, { nodes: outward ? nodes : [nodes[0], nodes[2], nodes[1]], part: 0 });
    }
  }
  return { xyz: Float64Array.from(xyz), elements, skin: [...open.values()], model: '*MATERIAL, NAME=M\n*ELASTIC\n210000, 0.3' };
}

test('a thin web on a thick block is judged by its own thickness and its own stress', () => {
  const mesh = blocks([0, 20, 0, 14, 0, 10], [0, 20, 7, 8, 10, 30]), walls = fea.thinWalls(mesh), web = walls.filter((w: any) => w.nodes && w.thick < 1.01);
  near([walls[0].thick], [2 * (2800 + 400) / (2 * 140 + 2 * 200 + 2 * 280 + 2 * 400 + 2 * 20)], 1e-9, 'whole part: twice the volume over the surface');
  assert.equal(web.length, 2, 'both faces of the web'); near([web[0].thick, web[0].long], [1, Math.hypot(20, 14, 30)], 1e-9, 'web: its own thickness, the length of the whole structure');
  const von = new Float64Array(mesh.xyz.length / 3).fill(0.001), stress = web[0].limit * 0.35; // could keep less than the factor of 3
  assert.deepEqual(fea.slender(walls, 3, [{ name: 'Rail', stress, von }]), [], 'the peak sits in the block, not in the web');
  for (const n of web[0].nodes) von[n] = stress;
  const [found] = fea.slender(walls, 3, [{ name: 'Rail', stress, von }]); near([found.thick, found.stress], [1, stress], 1e-9, 'the web itself');
  assert.equal(fea.slender(walls, 3, [{ name: 'Rail', stress }]).length, 1, 'without stresses at the nodes the peak of the part counts');
});

test('the buckling step scales its load, keeps the preload, and is read back by its lowest factor above 0', () => {
  const mesh = blocks([0, 1, 0, 1, 0, 1]), text = deck.writeDeck(mesh, { steps: [{ forces: new Map([[1, [0, 0, -7]]]), full: false, increment: 1 }, { forces: new Map([[2, [0, 0, -1000]]]), full: false, increment: 1, buckle: 1e-3 }], boundary: ['3, 1, 3'] });
  assert.match(text, /\*STATIC\n\*BOUNDARY\n3, 1, 3\n\*CLOAD, OP=NEW\n1, 3, -7\.0+e\+0\n[\s\S]*\*STEP, PERTURBATION\n\*BUCKLE\n5, 0\.0001\n\*CLOAD, OP=NEW\n2, 3, -1\.0+e\+0\n/);
  assert.equal(text.match(/\*BOUNDARY/g)!.length, 1);
  const mode = (n: number, z: number) => `\n                    E I G E N V A L U E    N U M B E R     ${n}\n\n displacements (vx,vy,vz) for set NALL and time  0.0000000E+00\n\n         1  0.000000E+00  0.000000E+00  0.000000E+00\n         2  0.000000E+00  0.000000E+00  ${z.toExponential(6)}\n`;
  const dat = `\n                        S T E P       1\n\n     B U C K L I N G   F A C T O R   O U T P U T\n\n MODE NO       BUCKLING\n                FACTOR\n\n      1  -0.9106471E+08\n      2   0.4080203E+05\n      3   0.1016673E+05\n${mode(1, 1)}${mode(2, 2)}${mode(3, 3)}`;
  assert.deepEqual(deck.readBuckling(dat), { factors: [-91064710, 40802.03, 10166.73], shape: [[1, 0, 0, 0], [2, 0, 0, 3]] });
  assert.deepEqual(deck.readBuckling('nothing solved'), { factors: [], shape: [] });
});

test('buckling in a study is on, off or a margin, and not for friction contacts', () => {
  assert.deepEqual(fea.bucklingAsked({}), { always: false, never: false, margin: 3 });
  assert.deepEqual(fea.bucklingAsked({ buckling: { margin: 4 } }), { always: true, never: false, margin: 4 });
  assert.equal(fea.bucklingAsked({ buckling: false, contacts: [{}] }).never, true);
  for (const buckling of ['yes', null, [], { factor: 2 }, { margin: 0.5 }]) assert.throws(() => fea.bucklingAsked({ buckling }), /buckling/);
  assert.throws(() => fea.bucklingAsked({ buckling: true, contacts: [{}] }), /friction contacts/);
  const low = fea.verdictOf([{ severity: 'warning', code: 'buckling_margin_low' }]); assert.equal(low.verdict, 'below_margin');
});

test('a linear solve that memory ended is tried once more on one core', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fea-test-')), ccx = path.join(dir, 'ccx');
  try {
    fs.writeFileSync(ccx, '#!/bin/sh\necho "$OMP_NUM_THREADS" >> threads\n[ "$OMP_NUM_THREADS" = 1 ] || kill -9 $$\necho " Job finished"\n', { mode: 0o755 });
    const old = process.env.OMP_NUM_THREADS; process.env.OMP_NUM_THREADS = '4';
    try { assert.equal((await fea.runLinear(dir, ccx)).finished, true); } finally { if (old === undefined) delete process.env.OMP_NUM_THREADS; else process.env.OMP_NUM_THREADS = old; }
    assert.equal(fs.readFileSync(path.join(dir, 'threads'), 'utf8'), '4\n1\n');
    fs.writeFileSync(ccx, '#!/bin/sh\necho x >> tries\necho "*ERROR: singular"\nexit 1\n', { mode: 0o755 });
    assert.equal((await fea.runLinear(dir, ccx)).finished, false);
    assert.equal(fs.readFileSync(path.join(dir, 'tries'), 'utf8'), 'x\n', 'an error of its own is not tried again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two cases of one name are refused, since the second would go unchecked for buckling', async () => {
  const names = (...list: string[]) => fea.runOwn('a.step', { cases: list.map((name) => ({ name, loads: [] })) }, '', null, null);
  await assert.rejects(names('push', 'push'), /"push" is taken/);
  await assert.rejects(names('preload alone'), /"preload alone" is taken/, 'the name of the case that the tool adds itself');
});

test('the command line tells a setup from a study and cannot silently solve an edited mesh', async () => {
  const { main, parseArgs } = require('../src/main.ts');
  const c = parseArgs(['collisions', 'asm.step', '--controls', 'c.json', '--allow-overlap', 'Pin, Hub', '--allow-overlap', 'A,B', '--steps', '20', '--min-volume', '0.5']);
  assert.deepEqual([c.cmd, c.opts.allow, c.opts.steps, c.opts.minVolume], ['collisions', [['Pin', 'Hub'], ['A', 'B']], 20, 0.5]);
  assert.throws(() => parseArgs(['collisions', 'a.step', '--allow-overlap', 'Pin']), /two parts/);
  assert.throws(() => parseArgs(['collisions', 'a.step', '--steps', '1.5']), /whole number/);
  assert.equal(parseArgs(['fea', 'a.step', '--converge']).opts.converge, true);
  const study = parseArgs(['fea', 'beam.step', '--study', 'beam.json', '--out', 'result', '--occurrence', 'pin']);
  assert.deepEqual([study.cmd, study.opts.study, study.opts.occurrence], ['fea', path.resolve('beam.json'), 'pin']);
  await assert.rejects(main(['fea', __filename, '--controls', 'size.json']), /source geometry/);
  await assert.rejects(main(['fea', __filename]), /STEP or XBF/);
});
