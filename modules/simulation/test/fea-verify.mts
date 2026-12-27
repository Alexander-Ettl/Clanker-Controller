// Verification suite for `clanker-preview fea`: closed-form solutions, NAFEMS, MacNeal-Harder, contact and sliding.
// Why each case is here, its source and what it does not show: docs/verification/README.md, whose tables come from --json.
//
//   node modules/simulation/test/fea-verify.mts                    # every case, two at a time
//   node modules/simulation/test/fea-verify.mts le1 lame twist     # selected cases
//   node modules/simulation/test/fea-verify.mts --aster block ball # cross-check the sliding load with Code_Aster as well
//   node modules/simulation/test/fea-verify.mts --work /tmp/v      # keep STEP files, studies and results there
//   node modules/simulation/test/fea-verify.mts --json out.json    # what the documentation is written from
//   node modules/simulation/test/fea-verify.mts --tool other/main.ts   # judge another copy (fea-mutants.mts does)
//
// Tolerances belong to a class and were set before the cases were first run. Do not widen one to make a case pass.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const asterScript = path.resolve(here, 'fea-code-aster.mts');
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
/** The program out of the archive that users get (`npm run build:host` makes it). */
function builtTool(): string {
  const from = path.resolve(here, '../../../extensions/chat/out/modules'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fea-built-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  const archive = fs.readdirSync(from).find((name) => name.startsWith('clanker-module-simulation-'));
  if (!archive || spawnSync('tar', ['-xzf', path.join(from, archive), '-C', dir]).status !== 0) throw new Error('Run npm run build:host first.');
  return path.join(dir, 'main.js');
}
const opt = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const preview = flag('--built') ? builtTool() : path.resolve(opt('--tool') || path.join(here, '../src/main.ts')), jsonOut = opt('--json');
const withAster = flag('--aster');
const work = path.resolve(opt('--work') || path.join(os.tmpdir(), 'clanker-fea-verify'));
const selected = argv.filter((a, i) => !a.startsWith('--') && !['--work', '--json', '--tool'].includes(argv[i - 1]));

const MAKE_STEPS = `import sys
import build123d as bd
from pathlib import Path

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
wanted = set(sys.argv[2:])
MIN, C = bd.Align.MIN, bd.Align.CENTER

def save(name, **parts):
    if wanted and name not in wanted:
        return
    kids = []
    for label, s in parts.items():
        s = s.solid() if hasattr(s, 'solid') else s
        s.label = label
        kids.append(s)
    bd.export_step(kids[0] if len(kids) == 1 else bd.Compound(children=kids, label=name), str(out / f'{name}.step'))

def membrane(z0, z1):
    def quarter(a, b):
        e = bd.Plane.XY.offset(z0) * bd.Ellipse(a, b)
        return bd.extrude(e, z1 - z0) & bd.Pos(0, 0, z0) * bd.Box(9000, 9000, z1 - z0, align=(MIN, MIN, MIN))
    return quarter(3250, 2750) - quarter(2000, 1000)

save('le1', Membrane=membrane(0, 100))
low, up = membrane(-300, 0).solid(), membrane(0, 300).solid()
with bd.SkipClean():
    plate = low.fuse(up)  # keep mid-height split on the outer face where NAFEMS holds z=0
save('le10', Plate=plate)

t = 2
block = bd.Pos(0, -200, 0) * bd.Box(100, 200, t, align=(MIN, MIN, MIN))
roller = bd.Pos(0, 50, 0) * bd.Cylinder(50, t, align=(C, C, MIN)) & bd.Box(60, 50, t, align=(MIN, MIN, MIN))
save('roller', Block=block, Roller=roller)

q = bd.Box(200, 200, 400, align=(MIN, MIN, C))
found = bd.Pos(0, 0, -200) * bd.Cylinder(100, 200, align=(C, C, MIN)) & q
with bd.BuildPart() as p:
    bd.Cylinder(50, 100, align=(C, C, MIN))
    bd.fillet(p.edges().sort_by(bd.Axis.Z)[0], 10)
save('punch', Foundation=found, Punch=p.part & q)

t = 5
sheet = bd.Box(200, 100, t, align=(MIN, MIN, MIN)) + (bd.Pos(200, 0, 0) * bd.Cylinder(100, t, align=(C, C, MIN)) & bd.Box(400, 100, t, align=(MIN, MIN, MIN)))
hole = bd.Pos(200, 0, 0) * bd.Cylinder(50, t, align=(C, C, MIN))
save('pin', Sheet=sheet - hole, Pin=hole & bd.Box(400, 100, t, align=(MIN, MIN, MIN)))

save('bar', Bar=bd.Rot(0, 0, 30) * bd.Box(60, 20, 20, align=(MIN, MIN, MIN)))
save('block', Plate=bd.Pos(0, 0, -10) * bd.Box(60, 40, 10, align=(C, C, MIN)), Block=bd.Box(20, 20, 10, align=(C, C, MIN)))

ball = bd.Sphere(25) + bd.Pos(0, 0, -40) * bd.Cylinder(12, 60)
jaw_p = bd.Pos(0, 21, 0) * bd.Box(56, 40, 28) - bd.Sphere(25)
jaw_n = bd.Pos(0, -21, 0) * bd.Box(56, 40, 28) - bd.Sphere(25)
save('ball', Ball=ball, JawP=jaw_p, JawN=jaw_n)

save('patch', Block=bd.Rot(20, 35, 50) * bd.Box(40, 30, 20, align=(MIN, MIN, MIN)))
save('weight', Bar=bd.Box(20, 20, 200, align=(MIN, MIN, MIN)))
save('bend', Beam=bd.Box(100, 10, 20, align=(MIN, MIN, C)))
save('shaft', Shaft=bd.Cylinder(10, 80, align=(C, C, MIN)))
quarter = bd.Box(1000, 1000, 10, align=(MIN, MIN, MIN))
save('ring', Ring=(bd.Cylinder(90, 10, align=(C, C, MIN)) - bd.Cylinder(30, 10, align=(C, C, MIN))) & quarter)
save('eye', Eye=bd.Cylinder(90, 10, align=(C, C, MIN)) - bd.Cylinder(30, 10, align=(C, C, MIN)))
save('hole', Plate=bd.Box(100, 50, 2, align=(MIN, MIN, MIN)) - bd.Cylinder(5, 2, align=(C, C, MIN)))
save('beam', Beam=bd.Box(600, 20, 10, align=(MIN, C, C)))
arc = bd.Cylinder(432, 10) - bd.Cylinder(412, 10)
save('curved', Beam=arc & bd.Box(1000, 1000, 10, align=(MIN, MIN, C)))
if not wanted or 'twisted' in wanted:
    face = bd.Plane.XY * bd.Rectangle(110, 32)
    save('twisted', Beam=bd.Solid.extrude_linear_with_rotation(face.face(), (0, 0, 0), (0, 0, 1200), 90))
def box(x0, x1, y0, y1, z0, z1):
    return bd.Pos(x0, y0, z0) * bd.Box(x1 - x0, y1 - y0, z1 - z0, align=(MIN, MIN, MIN))
with bd.SkipClean():  # keeps the flange ends apart from the web's, and an edge at the reading point
    z = box(0, 10000, -50, 50, -950, 950).solid()
    z = z.fuse(*[box(a, b, *y, *h).solid() for a, b in ((0, 2500), (2500, 10000)) for y, h in (((-50, 1000), (950, 1050)), ((-1000, 50), (-1050, -950)))])
save('zbeam', Beam=z)
save('column', Column=box(-10, 10, -5, 5, 0, 300))
save('collar', Column=box(-100, 100, -100, 100, -100, 0) + box(-10, 10, -5, 5, 0, 300) + box(-20, 20, -15, 15, 140, 160))
save('panel', Panel=box(0, 50, 0, 50, 0, 1))
save('fin', Rail=box(0, 50, -20, 20, -30, 0) + box(0, 50, -0.5, 0.5, 0, 60))
save('stack', Lower=box(0, 20, 0, 20, 0, 10), Upper=box(0, 20, 0, 20, 10, 20))
save('sphere', Plate=box(0, 12, 0, 12, -12, 0), Ball=bd.Pos(0, 0, 20) * bd.Sphere(20) & box(0, 12, 0, 12, 0, 12))
tube = lambda z: bd.Pos(0, 0, z) * (bd.Cylinder(20, 10, align=(C, C, MIN)) - bd.Cylinder(10, 10, align=(C, C, MIN)))
save('clutch', Lower=tube(-10), Upper=tube(0))
save('half', Plate=box(-10, 10, 0, 10, -10, 0), Block=box(-10, 10, 0, 10, 0, 10))
save('corner', Bracket=box(0, 60, 0, 20, 0, 20) + box(0, 20, 0, 20, 0, 60))
save('rods', Lower=bd.Pos(0, -20, 0) * bd.Cylinder(20, 2, align=(C, C, MIN)) & box(0, 25, -20, 0, 0, 2), Upper=bd.Pos(0, 20, 0) * bd.Cylinder(20, 2, align=(C, C, MIN)) & box(0, 25, 0, 20, 0, 2))
`;

/** A: exact in the element's own space. B: closed form or published linear benchmark. C: contact as a whole. D: contact pressure at a point. S: sliding load. */
const CLASS = { A: 0.1, B: 2, C: 3, D: 5, S: 5 };
interface Check { metric: string; got: number; want: number; tolPct?: number; tolAbs?: number; unit: string; ref: string }
interface CaseSpec {
  converge?: boolean; // run with --converge
  fails?: string; // the tool has to say no, and with this finding: a solver that merely gave up is no right answer
  id: string;
  step: string;
  title: string;
  study: Record<string, unknown>;
  aster?: { solveDir: string; to: number; step: number; minHold: number; maxSlip: number };
  check: (c: any, m: any, result: any) => Check[];
}

const STEEL = { name: 'steel', E_MPa: 210000, nu: 0.3, yield_MPa: 100000 };
const ALUM = { name: 'aluminium', E_MPa: 70000, nu: 0.3, yield_MPa: 100000 };
const probe = (c: any, name: string) => { const p = (c.probes || []).find((x: any) => x.name === name); if (!p) throw new Error(`Missing probe "${name}"`); return p; };
/** One named reading against its class. */
const is = (cls: keyof typeof CLASS, metric: string, got: number, want: number, unit: string, ref: string): Check => ({ metric, got, want, tolPct: CLASS[cls], unit, ref });
const roller = (...faces: any[]) => faces.map((f) => ({ type: 'roller', faces: [typeof f === 'string' || Array.isArray(f) ? { normal: f } : f] }));
const elastic = (E_MPa: number, nu: number, more = {}) => ({ name: 'case', E_MPa, nu, yield_MPa: 1e6, ...more });
/** The three directions of the slanted block: the columns of bd.Rot(20, 35, 50), which turns about the moving x, then y, then z. */
const slant = (() => { const [a, b, c] = [20, 35, 50].map((d) => d * Math.PI / 180), M = (p: number[][], q: number[][]) => p.map((r) => q[0].map((_v, j) => r.reduce((t, v, k) => t + v * q[k][j], 0)));
  const R = M(M([[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]], [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]]), [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]]);
  return [0, 1, 2].map((j) => R.map((r) => r[j])); })();
const patchStress = [100, -50, 30], patchTensor = (i: number, j: number) => slant.reduce((t, e, k) => t + patchStress[k] * e[i] * e[j], 0);
const at3 = (l: number[]) => [0, 1, 2].map((k) => slant.reduce((t, e, j) => t + l[j] * e[k], 0));
const lameU = (nu: number, r = 30, a = 30, b = 90, p = 100, E = 1000) => ((1 + nu) / E) * p * a * a / (b * b - a * a) * ((1 - 2 * nu) * r + b * b / r);
const lameStudy = (nu: number, size: number) => ({
  material: elastic(1000, nu), fixtures: roller('-x', '-y', '-z', '+z'),
  loads: [{ type: 'pressure', faces: [{ surface: 'cylinder', radius_mm: 30 }], pressure_MPa: 100 }],
  probes: [{ name: 'bore', at_mm: [30, 0, 0] }], mesh: { size_mm: size },
});
/**
 * Lévy's solution for a plate pressed along x: held against sideways movement at both ends a apart, clamped along z = 0, free at z = b.
 * Returns k in stress = k π² D / (b² t). Timoshenko's table gives 1.33 for nu 0.25 at a/b = 1.64.
 */
function finFactor(a: number, b: number, nu: number): number {
  const w = Math.PI / a, miss = (k: number) => {
    const g = w * Math.sqrt(k) * Math.PI / b, p = Math.sqrt(g + w * w), q = Math.sqrt(g - w * w), [C, S, c, s] = [Math.cosh(p * b), Math.sinh(p * b), Math.cos(q * b), Math.sin(q * b)], n = nu * w * w, m = (2 - nu) * w * w;
    const bend = [p * p * C + q * q * c - n * (C - c), p * p * S + p * q * s - n * (S - p / q * s)], shear = [p ** 3 * S - q ** 3 * s - m * (p * S + q * s), p ** 3 * C + p * q * q * c - m * p * (C - c)];
    return bend[0] * shear[1] - bend[1] * shear[0];
  };
  let lo = (w * b / Math.PI) ** 2 * 1.0001, hi = lo; while (Math.sign(miss(hi)) === Math.sign(miss(lo))) hi += 0.001;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (Math.sign(miss(mid)) === Math.sign(miss(lo))) lo = mid; else hi = mid; }
  return lo;
}
/**
 * Share of Euler's load that the column of `collar` carries: 20 × 10 mm and 300 mm high, with 40 × 30 mm from 140 to 160 mm. Every piece
 * bends by y'' = k² (top - y), so deflection and slope are carried up piece by piece until the moment at the free end is zero.
 * The block and the ends of the collar are taken as rigid, which they are not quite: hence class C, set before the first run.
 */
function collarFactor(): number {
  const thin = 20 * 10 ** 3 / 12, thick = 40 * 30 ** 3 / 12, pieces = [[140, thin], [20, thick], [140, thin]];
  const left = (load: number) => { let [y, slope] = [1, 0]; for (const [L, I] of pieces) { const k = Math.sqrt(load / (210000 * I)), [c, s] = [Math.cos(k * L), Math.sin(k * L)]; [y, slope] = [y * c + slope / k * s, -y * k * s + slope * c]; } return y; };
  let lo = 0.5 * EULER, hi = 1.6 * EULER; for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (left(mid) > 0) lo = mid; else hi = mid; }
  return lo / EULER;
}
const EULER = Math.PI ** 2 * 210000 * (20 * 10 ** 3 / 12) / (4 * 300 ** 2);
const column = (force: number, more = {}) => ({ material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ normal: '-z' }] }], loads: [{ type: 'force', faces: [{ normal: '+z' }], vector_N: [0, 0, -force] }], mesh: { size_mm: 8 }, ...more });
/**
 * Exact field of a ring, plane strain, held still at its rim r = b, with the pressure p0 cos(t) of a pin on the half |t| < 90° of its bore
 * r = a. The pressure is split into its Fourier parts and every part solved by the powers of r (and one logarithm) that satisfy Navier's
 * equations. Returns the radial, hoop and shear stress and the radial and tangential movement at (r, t).
 */
function pinInRing(a: number, b: number, p0: number, E: number, nu: number, r: number, t: number, terms = 200): number[] {
  const mu = E / (2 * (1 + nu)), la = E * nu / ((1 + nu) * (1 - 2 * nu)), K = (la + 2 * mu) / mu, sum = [0, 0, 0, 0, 0];
  type Field = (r: number) => number[]; // u, v, du/dr, dv/dr
  const power = (s: number, U: number, V: number, at: number): Field => (x) => { const y = (x / at) ** s; return [U * y, V * y, s * U * y / x, s * V * y / x]; };
  for (const n of [0, 1, ...Array.from({ length: terms }, (_v, k) => 2 * k + 2)]) {
    const p = n === 0 ? p0 / Math.PI : n === 1 ? p0 / 2 : 2 * p0 / Math.PI * (n / 2 % 2 ? 1 : -1) / (n * n - 1);
    const bulk = (s: number, at: number) => { const W = K * (s - 1) / n, d = (s + 1) ** 2 - n * n; return power(s, ((s + 1) - n * W) / d, ((s + 1) * W - n) / d, at); }, slide = (s: number, at: number) => power(s, 1, -(s + 1) / n, at);
    const B = (1 - K) / (1 + K), log: Field = (x) => [Math.log(x / b) + B, -Math.log(x / b), 1 / x, -1 / x];
    const own: Field[] = n === 0 ? [power(1, 1, 0, b), power(-1, 1, 0, a)] : [bulk(1 + n, b), n === 1 ? log : bulk(1 - n, a), slide(n - 1, b), slide(-1 - n, a)];
    const stress = ([u, v, du, dv]: number[], x: number) => { const e = du + (u + n * v) / x; return [la * e + 2 * mu * du, la * e + 2 * mu * (u + n * v) / x, mu * (dv - (v + n * u) / x)]; };
    const rows = [own.map((f) => stress(f(a), a)[0] / mu), own.map((f) => f(b)[0]), own.map((f) => stress(f(a), a)[2] / mu), own.map((f) => f(b)[1])].slice(0, own.length), right = [-p / mu, 0, 0, 0];
    for (let i = 0; i < own.length; i++) { // elimination with the largest pivot
      const top = rows.map((row, k) => [k < i ? -1 : Math.abs(row[i]), k]).sort((x, y) => y[0] - x[0])[0][1]; [rows[i], rows[top]] = [rows[top], rows[i]]; [right[i], right[top]] = [right[top], right[i]];
      for (let k = 0; k < own.length; k++) if (k !== i) { const q = rows[k][i] / rows[i][i]; rows[k] = rows[k].map((v, j) => v - q * rows[i][j]); right[k] -= q * right[i]; }
    }
    const field = own.map((f, i) => f(r).map((v) => v * right[i] / rows[i][i])).reduce((x, y) => x.map((v, i) => v + y[i])), s = stress(field, r), [c, z] = [Math.cos(n * t), Math.sin(n * t)];
    [s[0] * c, s[1] * c, s[2] * z, field[0] * c, field[1] * z].forEach((v, i) => { sum[i] += v; });
  }
  return sum;
}
/** The pin presses at 30° to x, so that no axis of the ring or the mesh is special. */
const pinWay = (r: number, turn: number) => [r * Math.cos((30 + turn) * Math.PI / 180), r * Math.sin((30 + turn) * Math.PI / 180), 5];
const tip = (name: string, at_mm: number[]) => [{ name, at_mm }];
const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6);
const punchStudy = (mu: number) => ({
  parts: { Punch: { material: STEEL }, Foundation: { material: ALUM } },
  fixtures: [
    { type: 'fixed', faces: [{ part: 'Foundation', normal: '-z' }] },
    { type: 'roller', faces: [{ part: 'Foundation', normal: '-x' }, { part: 'Punch', normal: '-x' }] },
    { type: 'roller', faces: [{ part: 'Foundation', normal: '-y' }, { part: 'Punch', normal: '-y' }] },
  ],
  contacts: [{ between: ['Punch', 'Foundation'], friction: mu }],
  loads: [{ type: 'pressure', faces: [{ part: 'Punch', normal: '+z' }], pressure_MPa: 100 }],
  probes: [{ name: 'M', part: 'Foundation', at_mm: [0, 0, 0] }],
  mesh: {
    size_mm: 25,
    refine: [
      { center_mm: [0, 0, 0], radius_mm: 35, size_mm: 7 },
      ...Array.from({ length: 10 }, (_, k) => {
        const a = (k * 10 * Math.PI) / 180;
        return { center_mm: [Number((41 * Math.cos(a)).toFixed(2)), Number((41 * Math.sin(a)).toFixed(2)), 0], radius_mm: 5, size_mm: 3.5 };
      }),
    ],
  },
  slip_margin: 1.1,
});
const pinStudy = (mu: number) => ({
  parts: { Pin: { material: STEEL }, Sheet: { material: ALUM } },
  fixtures: [
    { type: 'fixed', faces: [{ part: 'Sheet', normal: '-x' }] },
    { type: 'roller', faces: [{ part: 'Sheet', normal: '-y', count: 2 }, { part: 'Pin', normal: '-y' }] },
    { type: 'roller', faces: [{ part: 'Sheet', normal: '-z' }, { part: 'Pin', normal: '-z' }] },
    { type: 'roller', faces: [{ part: 'Sheet', normal: '+z' }, { part: 'Pin', normal: '+z' }] },
  ],
  contacts: [{ between: ['Pin', 'Sheet'], friction: mu, faces: [[{ part: 'Pin', surface: 'cylinder' }], [{ part: 'Sheet', surface: 'cylinder', radius_mm: 50 }]] }],
  loads: [{ type: 'force', faces: [{ part: 'Pin', normal: '+z' }, { part: 'Pin', normal: '-z' }], vector_N: [25000, 0, 0] }],
  probes: [
    { name: 'front', part: 'Sheet', at_mm: [250, 0, 0] },
    { name: 'back', part: 'Sheet', at_mm: [150, 0, 0] },
  ],
  mesh: { size_mm: 12, refine: [{ center_mm: [200, 0, 2.5], radius_mm: 60, size_mm: 4 }] },
  slip_margin: 1.1,
});

const CASES: CaseSpec[] = [
  {
    id: 'patch', step: 'patch', title: 'Patch test: one state of stress in a block turned to no axis',
    study: {
      material: elastic(1e6, 0.25), fixtures: roller(...slant.map((e) => e.map((v) => -v))),
      loads: slant.map((e, k) => ({ type: 'force', faces: [{ normal: e }], vector_N: e.map((v) => v * patchStress[k] * [600, 800, 1200][k]) })),
      probes: [tip('corner', at3([40, 30, 20])), tip('edge', at3([20, 30, 0])), tip('origin', [0, 0, 0])].flat(), mesh: { size_mm: 9 },
    },
    check: (c) => [
      ...['corner', 'edge', 'origin'].flatMap((n) => [['xx', 0, 0], ['yy', 1, 1], ['zz', 2, 2], ['xy', 0, 1], ['xz', 0, 2], ['yz', 1, 2]].map(([k, i, j]) => is('A', `σ_${k}(${n})`, probe(c, n).stress_MPa[k], patchTensor(i as number, j as number), 'MPa', 'uniform stress'))),
      is('A', '|u(corner)|', Math.hypot(...probe(c, 'corner').displacement_mm), Math.hypot(...[40, 30, 20].map((l, k) => l * (patchStress[k] - 0.25 * (80 - patchStress[k])) / 1e6)), 'mm', "Hooke's law"),
    ],
  },
  {
    id: 'weight', step: 'weight', title: 'Bar hanging under its own weight',
    study: {
      material: elastic(210000, 0, { density_t_per_mm3: 1e-5 }), fixtures: roller('+z', '-x', '-y'), loads: [{ type: 'gravity', vector_g: [0, 0, -0.6] }, { type: 'acceleration', vector_g: [0, 0, 0.4] }], // speeding up by 0.4 g weighs like 0.4 g more
      probes: [{ name: 'top', at_mm: [0, 0, 200] }, { name: 'end', at_mm: [0, 0, 0] }], mesh: { size_mm: 20 },
    },
    check: (c) => [
      is('A', 'σ_zz(top)', probe(c, 'top').stress_MPa.zz, 1e-5 * 9810 * 200, 'MPa', 'ρgL'), is('A', 'u_z(end)', probe(c, 'end').displacement_mm[2], -1e-5 * 9810 * 200 ** 2 / 2 / 210000, 'mm', 'ρgL²/2E'),
      is('A', 'reaction', c.fixtures[0].reaction_N[2], 1e-5 * 9810 * 80000, 'N', 'weight'),
    ],
  },
  {
    id: 'bend', step: 'bend', title: 'Pure bending by a moment load',
    study: {
      material: elastic(210000, 0), fixtures: [...roller('-x', '-y'), { type: 'edge', axes: 'z', faces: [{ normal: '-x' }, { normal: '-z' }] }],
      loads: [{ type: 'moment', faces: [{ normal: '+x' }], vector_Nmm: [0, -100000, 0] }],
      probes: [{ name: 'fibre', at_mm: [50, 0, 10] }, { name: 'end', at_mm: [100, 0, -10] }], mesh: { size_mm: 10 },
    },
    check: (c) => { const I = 10 * 20 ** 3 / 12; return [
      is('A', 'σ_xx(fibre)', probe(c, 'fibre').stress_MPa.xx, -100000 * 10 / I, 'MPa', 'Mc/I'), is('A', 'u_z(end)', probe(c, 'end').displacement_mm[2], 100000 * 100 ** 2 / (2 * 210000 * I), 'mm', 'ML²/2EI'),
      is('A', 'reaction M', c.fixtures[0].reaction_moment_Nmm[1], 100000, 'N·mm', 'the applied moment')]; },
  },
  {
    id: 'sound', step: 'bend', title: 'A sound part, checked to the end, earns "holds"', converge: true,
    study: {
      material: elastic(210000, 0, { yield_MPa: 250 }), fixtures: [...roller('-x', '-y'), { type: 'edge', axes: 'z', faces: [{ normal: '-x' }, { normal: '-z' }] }],
      loads: [{ type: 'moment', faces: [{ normal: '+x' }], vector_Nmm: [0, -50000, 0] }], mesh: { size_mm: 10 },
    },
    check: (_c, m, r) => [{ metric: 'verdict holds', got: r.verdict === 'holds' ? 1 : 0, want: 1, tolAbs: 0, unit: '', ref: 'nothing left open' }, is('A', 'safety factor', m.safety.safety_factor, 250 / 75, '×', 'yield / (Mc/I)')],
  },
  {
    id: 'pinload', step: 'eye', title: 'Pin pressing on one side of a hole (bearing load)',
    study: {
      material: elastic(210000, 0.3), fixtures: [...roller('-z', '+z'), { type: 'hold', axes: 'xy', faces: [{ surface: 'cylinder', radius_mm: 90 }] }],
      loads: [{ type: 'bearing', faces: [{ surface: 'cylinder', radius_mm: 30 }], vector_N: [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0].map((v) => v * 100 * 30 * 10 * Math.PI / 2) }],
      probes: [tip('front', pinWay(30, 0)), tip('before 90°', pinWay(30, 70)), tip('past 90°', pinWay(30, 110)), tip('middle', pinWay(60, 45))].flat(), mesh: { size_mm: 8, refine: [{ center_mm: [0, 0, 5], radius_mm: 38, size_mm: 2.5 }] },
    },
    // Each against the exact field where its nearest node lies. At 90° itself the pressure ends in a kink and the hoop stress in a sharp
    // peak: this mesh read it 5 % too low, one twice as fine 2 %. That is mesh error, so the readings stand 20° to either side.
    check: (c) => ['front', 'before 90°', 'past 90°', 'middle'].flatMap((n) => {
      const p = probe(c, n), [x, y] = p.node_mm, R = Math.hypot(x, y), [ex, ey] = [x / R, y / R], t = p.stress_MPa, want = pinInRing(30, 90, 100, 210000, 0.3, R, Math.atan2(y, x) - Math.PI / 6);
      const sr = t.xx * ex * ex + t.yy * ey * ey + 2 * t.xy * ex * ey, sq = t.xx * ey * ey + t.yy * ex * ex - 2 * t.xy * ex * ey, ref = 'exact series, cosine pressure';
      return n.includes('90') ? [is('B', `σ_hoop(${n})`, sq, want[1], 'MPa', ref)] : [is('B', `σ_radial(${n})`, sr, want[0], 'MPa', ref), ...(n === 'front' ? [is('B', 'σ_hoop(front)', sq, want[1], 'MPa', ref), is('B', 'u_radial(front)', p.displacement_mm[0] * ex + p.displacement_mm[1] * ey, want[3], 'mm', ref)] : [])];
    }),
  },
  {
    id: 'euler', step: 'column', title: 'Column buckling, found without being asked', study: column(EULER / 2),
    check: (_c, m) => [is('B', 'buckling factor', m.buckling.factor, 2, '×', "Euler's column, π²EI/4L²"), { metric: 'asks for more', got: m.buckling.required, want: 3, tolAbs: 0, unit: '×', ref: 'the margin unless told otherwise' }],
  },
  {
    id: 'crushed', step: 'column', title: 'The same column under 100 times too much load', fails: 'buckles', study: column(100 * EULER),
    check: (_c, m) => [is('B', 'buckling factor', m.buckling.factor, 0.01, '×', "Euler's column, π²EI/4L²")],
  },
  {
    id: 'pulled', step: 'column', title: 'The same column pulled: nothing buckles', study: column(-EULER),
    check: (_c, m, r) => [{ metric: 'no factor', got: m.buckling.factor === null ? 1 : 0, want: 1, tolAbs: 0, unit: '', ref: 'tension' }, { metric: 'nothing left open', got: r.open.some((o: string) => /buckl/.test(o)) ? 1 : 0, want: 0, tolAbs: 0, unit: '', ref: 'tension' }],
  },
  {
    id: 'squeezed', step: 'column', title: 'Constant preload uses up part of the column',
    study: column(EULER / 4, { loads: [{ type: 'preload', between: [[{ normal: '+z' }], [{ normal: '-z' }]], axis: '-z', force_N: EULER / 2 }], cases: [{ name: 'push', loads: [{ type: 'force', faces: [{ normal: '+z' }], vector_N: [0, 0, -EULER / 4] }] }] }),
    check: (_c, m) => [is('B', 'factor on the load', m.buckling.cases.find((c: any) => c.case === 'push').factor, 2, '×', '(Euler − preload) / load'), is('B', 'factor of preload', m.buckling.cases.find((c: any) => c.case === 'preload alone').factor, 2, '×', 'Euler / preload')],
  },
  {
    id: 'collar', step: 'collar', title: 'Column with a collar halfway up, on a block', // each half by itself is short enough for this load
    study: column(EULER / 2, { fixtures: [{ type: 'fixed', faces: [{ normal: '-z', near_mm: [0, 0, -100] }] }], loads: [{ type: 'force', faces: [{ normal: '+z', near_mm: [0, 0, 300] }], vector_N: [0, 0, -EULER / 2] }], mesh: { size_mm: 25, refine: [{ center_mm: [0, 0, 150], radius_mm: 155, size_mm: 7 }] } }),
    check: (_c, m) => [is('C', 'buckling factor', m.buckling?.factor ?? NaN, collarFactor() * 2, '×', 'stepped column, exact stiffness of each piece')],
  },
  {
    id: 'panel', step: 'panel', title: 'Square plate held at its four edges, pressed from two',
    study: {
      material: elastic(210000, 0), fixtures: [...roller('-x', '-y'), { type: 'hold', axes: 'yz', faces: [{ normal: '+x' }] }, { type: 'hold', axes: 'z', faces: [{ normal: '+y' }] }],
      loads: [{ type: 'pressure', faces: [{ normal: '+x' }], pressure_MPa: 20 }], mesh: { size_mm: 3 }, buckling: { margin: 2 },
    },
    check: (_c, m) => [is('B', 'buckling factor', m.buckling.factor, 4 * Math.PI ** 2 * 210000 / (12 * 100 ** 2) / 20, '×', 'Bryan 1891, k = 4')],
  },
  {
    id: 'fin', step: 'fin', title: 'Thin fin on a thick rail, found without being asked',
    study: {
      material: elastic(210000, 0), fixtures: [...roller('-x'), { type: 'hold', axes: 'yz', faces: [{ normal: '+x' }] }],
      loads: [{ type: 'pressure', faces: [{ normal: '+x' }], pressure_MPa: 40 }], mesh: { size_mm: 6, refine: [{ center_mm: [25, 0, 32], radius_mm: 42, size_mm: 3 }] }, // the rail is so stout that only the fin itself looks slender
    },
    check: (_c, m) => [is('B', 'buckling factor', m.buckling?.factor ?? NaN, finFactor(100, 60, 0) * Math.PI ** 2 * 210000 / (12 * 60 ** 2) / 40, '×', 'Lévy, one edge clamped, one free'), { metric: 'near the free edge', got: m.buckling?.at_mm[2] ?? NaN, want: 60, tolAbs: 3, unit: 'mm', ref: 'mode shape' }],
  },
  {
    id: 'offset', step: 'bend', title: 'Pull beside the axis by a remote force',
    study: {
      material: elastic(210000, 0), fixtures: [...roller('-x', '-y'), { type: 'edge', axes: 'z', faces: [{ normal: '-x' }, { normal: '-z' }] }],
      loads: [{ type: 'remote_force', faces: [{ normal: '+x' }], at_mm: [150, 5, 4], vector_N: [20000, 0, 0] }],
      probes: [{ name: 'top', at_mm: [50, 0, 10] }, { name: 'bottom', at_mm: [50, 0, -10] }], mesh: { size_mm: 10 },
    },
    check: (c) => [is('A', 'σ_xx(top)', probe(c, 'top').stress_MPa.xx, 220, 'MPa', 'F/A + Mc/I'), is('A', 'σ_xx(bottom)', probe(c, 'bottom').stress_MPa.xx, -20, 'MPa', 'F/A − Mc/I'), is('A', 'reaction', c.fixtures[0].reaction_N[0], -20000, 'N', 'statics')],
  },
  {
    id: 'twist', step: 'shaft', title: 'Round shaft under torque',
    study: {
      material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ normal: '-z' }] }], loads: [{ type: 'moment', faces: [{ normal: '+z' }], vector_Nmm: [0, 0, 100000] }],
      probes: [{ name: 'side', at_mm: [10, 0, 40] }, { name: 'end', at_mm: [10, 0, 80] }], mesh: { size_mm: 4 },
    },
    check: (c) => { const J = Math.PI * 10 ** 4 / 2, G = 210000 / 2.6, q = probe(c, 'side'), s = q.stress_MPa; return [
      is('B', 'τ(surface)', Math.hypot(s.xz, s.yz), 100000 * Math.hypot(...q.node_mm.slice(0, 2)) / J, 'MPa', 'Tr/J'), is('B', 'von Mises', q.von_mises_MPa, Math.sqrt(3) * 100000 * Math.hypot(...q.node_mm.slice(0, 2)) / J, 'MPa', '√3·Tr/J'), is('B', 'r·θ(end)', Math.hypot(...probe(c, 'end').displacement_mm), 10 * 100000 * 80 / (G * J), 'mm', 'TLr/GJ')]; },
  },
  ...([[0.3, 5], [0.49, 5], [0.499, 5], [0.4999, 5]] as const).map(([nu, size]): CaseSpec => ({
    id: `lame${nu === 0.3 ? '' : nu}`, step: 'ring', title: `Thick cylinder under inner pressure (ν = ${nu}${nu > 0.4 ? ', MacNeal-Harder' : ''})`, study: lameStudy(nu, size),
    check: (c) => [is('B', 'u_r(bore)', probe(c, 'bore').displacement_mm[0], lameU(nu), 'mm', 'Lamé'), ...(nu < 0.4 ? [is('B', 'σ_θ(bore)', probe(c, 'bore').stress_MPa.yy, 125, 'MPa', 'Lamé'), is('B', 'σ_r(bore)', probe(c, 'bore').stress_MPa.xx, -100, 'MPa', 'Lamé')] : [])],
  })),
  ...[20, 10, 5, 2.5, 1.8].map((size): CaseSpec => ({ id: `h${size}`, step: 'ring', title: `Mesh study, ${size} mm`, check: () => [], // judged together, see `order`
    study: { ...lameStudy(0.3, size), probes: [35, 45, 55, 65, 75, 85].flatMap((r) => [12, 34, 56, 78].map((d) => ({ name: `${r}/${d}`, at_mm: [r * Math.cos(d * Math.PI / 180), r * Math.sin(d * Math.PI / 180), 5] }))) } })),
  {
    id: 'plain', step: 'ring', title: 'Thick cylinder, solved by cad and judged by Clanker',
    study: { ...lameStudy(0.3, 5), probes: undefined },
    check: (_c, m) => { const [a, b, z] = [125, -100, 7.5], mises = Math.sqrt(((a - b) ** 2 + (b - z) ** 2 + (z - a) ** 2) / 2); return [is('B', 'max von Mises', m.max_von_mises_MPa, mises, 'MPa', 'Lamé'), is('B', 'safety factor', m.safety.safety_factor, 1e6 / mises, '×', 'yield / stress'), is('B', 'max u', m.max_displacement_mm, lameU(0.3), 'mm', 'Lamé')]; },
  },
  {
    id: 'hole', step: 'hole', title: 'Plate with a hole in tension', converge: true,
    study: {
      material: elastic(210000, 0.3), fixtures: roller('-x', '-y', '-z', '+z'), loads: [{ type: 'pressure', faces: [{ normal: '+x' }], pressure_MPa: -100 }],
      probes: [{ name: 'edge', at_mm: [0, 5, 0] }], mesh: { size_mm: 6 },
    },
    check: (c, m) => [is('B', 'σ_xx(edge)', probe(c, 'edge').stress_MPa.xx, 303, 'MPa', 'Howland, d/W = 0.1'), { metric: 'settled', got: m.convergence.settled ? 1 : 0, want: 1, tolAbs: 0, unit: '', ref: '--converge finds the peak' }, is('B', 'max von Mises', m.max_von_mises_MPa, 303 * Math.sqrt(1 - 0.3 + 0.09), 'MPa', 'Howland, plane strain')],
  },
  {
    id: 'beam', step: 'beam', title: 'MacNeal-Harder straight cantilever',
    study: {
      material: elastic(1e7, 0.3), fixtures: [{ type: 'fixed', faces: [{ normal: '-x' }] }], probes: tip('tip', [600, 0, 0]), mesh: { size_mm: 10 },
      loads: [{ type: 'force', faces: [{ normal: '+x' }], vector_N: [1e5, 1e5, 1e5] }],
    },
    check: (c) => { const u = probe(c, 'tip').displacement_mm, f = c.fixtures[0]; return [
      is('B', 'extension', u[0], 0.03, 'mm', 'MacNeal-Harder ×1000'), is('B', 'in plane', u[1], 108.1, 'mm', 'MacNeal-Harder ×1000'), is('B', 'out of plane', u[2], 432.1, 'mm', 'MacNeal-Harder ×1000'),
      is('A', 'reaction', f.reaction_N[2], -1e5, 'N', 'statics'), is('A', 'reaction M', f.reaction_moment_Nmm[1], 6e7, 'N·mm', 'statics')]; },
  },
  {
    id: 'curved', step: 'curved', title: 'MacNeal-Harder curved cantilever',
    study: {
      material: elastic(1e7, 0.25), fixtures: [{ type: 'fixed', faces: [{ normal: '-y' }] }], probes: tip('tip', [0, 422, 0]), mesh: { size_mm: 5 },
      loads: [{ type: 'force', faces: [{ normal: '-x' }], vector_N: [0, 1e5, 1e5] }],
    },
    check: (c) => { const u = probe(c, 'tip').displacement_mm; return [is('B', 'in plane', u[1], 87.34, 'mm', 'MacNeal-Harder ×1000'), is('B', 'out of plane', u[2], 502.2, 'mm', 'MacNeal-Harder ×1000')]; },
  },
  {
    id: 'twisted', step: 'twisted', title: 'MacNeal-Harder twisted cantilever',
    study: {
      material: elastic(29e6, 0.22), fixtures: [{ type: 'fixed', faces: [{ normal: '-z' }] }], probes: tip('tip', [0, 0, 1200]), mesh: { size_mm: 30 },
      cases: [[1e5, 0, 0], [0, 1e5, 0]].map((vector_N, i) => ({ name: 'xy'[i], loads: [{ type: 'force', faces: [{ normal: '+z' }], vector_N }] })), // apart: the twist couples both directions
    },
    check: (_c, m) => ['along root', 'across root'].map((name, i) => is('B', name, probe(m.cases[i], 'tip').displacement_mm[i], [1.754, 5.424][i], 'mm', 'MacNeal-Harder ×1000')),
  },
  {
    id: 'le5', step: 'zbeam', title: 'NAFEMS LE5 Z-section cantilever',
    study: {
      material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ normal: '-x', count: 3 }] }],
      loads: [{ type: 'force', faces: [{ normal: '+x', near_mm: [10000, 500, 1000] }], vector_N: [0, 600000, 0] }, { type: 'force', faces: [{ normal: '+x', near_mm: [10000, -500, -1000] }], vector_N: [0, -600000, 0] }],
      probes: tip('A', [2500, 1000, 1000]), mesh: { size_mm: 200, refine: [{ center_mm: [2500, 1000, 1000], radius_mm: 120, size_mm: 50 }] },
    },
    check: (c) => [is('B', 'σ_xx(A)', probe(c, 'A').stress_MPa.xx, -108, 'MPa', 'NAFEMS TNSB LE5 (107.9 by Vlasov)')],
  },
  {
    id: 'stack', step: 'stack', title: 'Contact patch test: even pressure across a joint',
    study: {
      parts: { Lower: { material: ALUM }, Upper: { material: STEEL } }, contacts: [{ between: ['Upper', 'Lower'], friction: 0 }],
      fixtures: [...roller({ part: 'Lower', normal: '-z' }), ...['-x', '-y'].map((n) => ({ type: 'roller', faces: [{ part: 'Lower', normal: n }, { part: 'Upper', normal: n }] }))],
      loads: [{ type: 'pressure', faces: [{ part: 'Upper', normal: '+z' }], pressure_MPa: 100 }],
      probes: [{ name: 'above', part: 'Upper', at_mm: [20, 20, 10] }, { name: 'below', part: 'Lower', at_mm: [0, 0, 10] }], mesh: { size_mm: 4 },
    },
    check: (c) => [is('C', 'σ_zz(above)', probe(c, 'above').stress_MPa.zz, -100, 'MPa', 'uniform stress'), is('C', 'σ_zz(below)', probe(c, 'below').stress_MPa.zz, -100, 'MPa', 'uniform stress'), is('D', 'peak pressure', c.contact[0].peak_pressure_MPa, 100, 'MPa', 'uniform pressure'), is('C', 'force', c.contact[0].normal_N, 40000, 'N', 'applied force')],
  },
  {
    id: 'sphere', step: 'sphere', title: 'Hertz: ball on a plate',
    study: {
      material: elastic(210000, 0.3), contacts: [{ between: ['Ball', 'Plate'], friction: 0, faces: [[{ part: 'Ball', surface: 'sphere' }], [{ part: 'Plate', normal: '+z' }]] }],
      fixtures: [...roller({ part: 'Plate', normal: '-z' }), ...['-x', '-y'].map((n) => ({ type: 'roller', faces: [{ part: 'Plate', normal: n }, { part: 'Ball', normal: n }] }))],
      loads: [{ type: 'force', faces: [{ part: 'Ball', normal: '+z' }], vector_N: [0, 0, -2500] }], mesh: { size_mm: 4, refine: [{ center_mm: [0, 0, 0], radius_mm: 1.6, size_mm: 0.22 }] },
    },
    check: (c) => { const E = 210000 / (2 * 0.91), a = Math.cbrt(3 * 10000 * 20 / (4 * E)); return [is('C', 'force', c.contact[0].normal_N, 2500, 'N', 'applied force'), is('D', 'radius', Math.sqrt(4 * c.contact[0].area_mm2 / Math.PI), a, 'mm', 'Hertz a'), is('D', 'peak pressure', c.contact[0].peak_pressure_MPa, 1.5 * 10000 / (Math.PI * a * a), 'MPa', 'Hertz p₀')]; },
  },
  {
    id: 'clutch', step: 'clutch', title: 'Ring clutch: torque a clamped face holds',
    study: {
      material: elastic(210000, 0.3), contacts: [{ between: ['Upper', 'Lower'], friction: 0.2 }], fixtures: [{ type: 'fixed', faces: [{ part: 'Lower', normal: '-z' }] }],
      loads: [{ type: 'preload', between: [[{ part: 'Upper', normal: '+z' }], [{ part: 'Lower', normal: '-z' }]], force_N: 10000 }],
      cases: [{ name: 'torque', loads: [{ type: 'moment', faces: [{ part: 'Upper', normal: '+z' }], vector_Nmm: [0, 0, 0.5 * 0.2 * 10000 * (2 / 3) * (20 ** 3 - 10 ** 3) / (20 ** 2 - 10 ** 2)] }] }], mesh: { size_mm: 5 },
    },
    check: (c) => [is('S', 'slip factor', Number(c.slip.slip_factor), 2, '×', 'µF·⅔(R³−r³)/(R²−r²)')],
  },
  {
    id: 'loose', step: 'block', title: 'A block that slides from the start must be refused', fails: 'slips',
    study: {
      material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ part: 'Plate', normal: '-z' }] }], contacts: [{ between: ['Block', 'Plate'], friction: 0.2 }],
      loads: [{ type: 'preload', between: [[{ part: 'Block', normal: '+z' }], [{ part: 'Plate', normal: '-z' }]], force_N: 100 }],
      cases: [{ name: 'push', loads: [{ type: 'force', faces: [{ part: 'Block', normal: '-x' }], vector_N: [200, 0, 0] }] }], mesh: { size_mm: 5 },
    },
    check: (c) => [{ metric: 'slides at once', got: c.slip.slips_at, want: 0.2, tolAbs: 0, unit: '×', ref: 'exact µN/F = 0.1, first step 0.2' }],
  },
  {
    id: 'hidden', step: 'block', title: 'The same block beside a large load on the plate', fails: 'slips',
    study: {
      material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ part: 'Plate', normal: '-z' }] }], contacts: [{ between: ['Block', 'Plate'], friction: 0.2 }],
      loads: [{ type: 'preload', between: [[{ part: 'Block', normal: '+z' }], [{ part: 'Plate', normal: '-z' }]], force_N: 100 }],
      cases: [{ name: 'push', loads: [{ type: 'force', faces: [{ part: 'Block', normal: '-x' }], vector_N: [200, 0, 0] }, { type: 'force', faces: [{ part: 'Plate', normal: '+y' }], vector_N: [0, 30000, 0] }] }], mesh: { size_mm: 5 },
    },
    check: (c) => [{ metric: 'slides at once', got: c.slip.slips_at, want: 0.2, tolAbs: 0, unit: '×', ref: 'exact µN/F = 0.1, first step 0.2' }],
  },
  {
    id: 'guided', step: 'half', title: 'Half a block guided by its symmetry plane',
    study: {
      material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ part: 'Plate', normal: '-z' }] }, { type: 'roller', faces: [{ part: 'Block', normal: '-y' }] }], contacts: [{ between: ['Block', 'Plate'], friction: 0.2 }],
      loads: [{ type: 'preload', between: [[{ part: 'Block', normal: '+z' }], [{ part: 'Plate', normal: '-z' }]], force_N: 1000 }],
      cases: [{ name: 'push', loads: [{ type: 'force', faces: [{ part: 'Block', normal: '-x' }], vector_N: [100, 0, 0] }] }], mesh: { size_mm: 5 },
    },
    check: (c) => [is('S', 'slip factor', Number(c.slip.slip_factor), 2, '×', 'exact µN/F')],
  },
  {
    id: 'tighten', step: 'stack', title: 'A part that yields while the bolt is tightened, relieved by the load', fails: 'yields',
    study: {
      material: elastic(210000, 0, { yield_MPa: 250 }), fixtures: [{ type: 'fixed', faces: [{ part: 'Lower', normal: '-z' }] }], contacts: [{ between: ['Upper', 'Lower'], friction: 0.2 }],
      loads: [{ type: 'preload', between: [[{ part: 'Upper', normal: '+z' }], [{ part: 'Lower', normal: '-z' }]], force_N: 120000 }],
      cases: [{ name: 'pull', loads: [{ type: 'force', faces: [{ part: 'Upper', normal: '+z' }], vector_N: [0, 0, 60000] }] }], mesh: { size_mm: 5 }, slip_margin: 1.1,
    },
    check: (_c, m) => { const t = m.cases.find((r: any) => r.case === 'tightening only'); return [is('C', 'peak, tightening', t.parts.find((p: any) => p.name === 'Upper').peak_MPa, 300, 'MPa', 'F/A'), is('C', 'contact force', m.cases[0].contact[0].normal_N, 60000, 'N', 'statics')]; },
  },
  {
    id: 'corner', step: 'corner', title: 'A sharp inside corner must not be called settled', converge: true,
    study: { material: elastic(210000, 0.3), fixtures: [{ type: 'fixed', faces: [{ normal: '-z' }] }], loads: [{ type: 'force', faces: [{ normal: '+z', near_mm: [10, 10, 60] }], vector_N: [2000, 0, 0] }], mesh: { size_mm: 8 }, probes: [{ name: 'corner', at_mm: [20, 10, 20] }] },
    check: (_c, m) => [{ metric: 'settled', got: m.convergence.settled ? 1 : 0, want: 0, tolAbs: 0, unit: '', ref: 'the stress there has no limit' }],
  },
  {
    id: 'rods', step: 'rods', title: 'Hertz: two equal cylinders side by side',
    study: {
      material: elastic(210000, 0.3), contacts: [{ between: ['Upper', 'Lower'], friction: 0, faces: [[{ part: 'Upper', surface: 'cylinder' }], [{ part: 'Lower', surface: 'cylinder' }]] }],
      fixtures: [...roller({ part: 'Lower', normal: '-y' }), ...['-x', '-z', '+z'].map((n) => ({ type: 'roller', faces: [{ part: 'Lower', normal: n }, { part: 'Upper', normal: n }] }))],
      loads: [{ type: 'force', faces: [{ part: 'Upper', normal: '+y' }], vector_N: [0, -20000, 0] }], mesh: { size_mm: 5, refine: [{ center_mm: [0, 0, 1], radius_mm: 3.5, size_mm: 0.35 }] },
    },
    check: (c) => { const E = 210000 / (2 * 0.91), F = 20000, b = Math.sqrt(4 * F * 10 / (Math.PI * E)); return [is('C', 'force', c.contact[0].normal_N, F, 'N', 'applied force'), is('D', 'half width', c.contact[0].area_mm2 / 2, b, 'mm', 'Hertz b'), is('D', 'peak pressure', c.contact[0].peak_pressure_MPa, 2 * F / (Math.PI * b), 'MPa', 'Hertz p₀')]; },
  },
  {
    id: 'le1', step: 'le1', title: 'NAFEMS LE1 elliptic membrane',
    study: {
      material: { name: 'NAFEMS', E_MPa: 210000, nu: 0.3, yield_MPa: 1000 },
      fixtures: [{ type: 'roller', faces: [{ normal: '-x' }] }, { type: 'roller', faces: [{ normal: '-y' }] }, { type: 'roller', faces: [{ normal: '-z' }] }],
      loads: [{ type: 'pressure', faces: [{ near_mm: [2298, 1945, 50] }], pressure_MPa: -10 }],
      probes: [{ name: 'D', at_mm: [2000, 0, 0] }],
      mesh: { size_mm: 150, refine: [{ center_mm: [2000, 0, 50], radius_mm: 300, size_mm: 40 }] },
    },
    check: (c) => [
      { metric: 'σ_yy(D)', got: probe(c, 'D').stress_MPa.yy, want: 92.7, tolPct: 2, unit: 'MPa', ref: 'NAFEMS TNSB LE1' },
    ],
  },
  {
    id: 'le10', step: 'le10', title: 'NAFEMS LE10 thick elliptic plate',
    study: {
      material: { name: 'NAFEMS', E_MPa: 210000, nu: 0.3, yield_MPa: 1000 },
      fixtures: [
        { type: 'roller', faces: [{ normal: '-x', count: 2 }] },
        { type: 'roller', faces: [{ normal: '-y', count: 2 }] },
        { type: 'hold', axes: 'xy', faces: [{ near_mm: [2298, 1945, -150] }, { near_mm: [2298, 1945, 150] }] },
        { type: 'edge', axes: 'z', faces: [{ near_mm: [2298, 1945, -150] }, { near_mm: [2298, 1945, 150] }] },
      ],
      loads: [{ type: 'pressure', faces: [{ normal: '+z' }], pressure_MPa: 1 }],
      probes: [{ name: 'D', at_mm: [2000, 0, 300] }],
      mesh: { size_mm: 200, refine: [{ center_mm: [2000, 0, 300], radius_mm: 400, size_mm: 60 }] },
    },
    check: (c) => [
      { metric: 'σ_yy(D)', got: probe(c, 'D').stress_MPa.yy, want: -5.38, tolPct: 2, unit: 'MPa', ref: 'NAFEMS TNSB LE10' },
    ],
  },
  {
    id: 'bar', step: 'bar', title: 'Slanted roller bar (*TRANSFORM + *CLOAD)',
    study: {
      material: { name: 'steel', E_MPa: 210000, nu: 0.3, yield_MPa: 1000 },
      fixtures: [
        { type: 'roller', faces: [{ normal: [-c30, -s30, 0] }] },
        { type: 'roller', faces: [{ normal: [s30, -c30, 0] }] },
        { type: 'roller', faces: [{ normal: '-z' }] },
      ],
      loads: [{ type: 'force', faces: [{ normal: [c30, s30, 0] }], vector_N: [40000 * c30, 40000 * s30, 0] }],
      probes: [
        { name: 'middle', at_mm: [30 * c30, 30 * s30, 0] },
        { name: 'end', at_mm: [60 * c30, 60 * s30, 0] },
      ],
      mesh: { size_mm: 10 },
    },
    check: (c) => [
      { metric: 'σ_xx(end)', got: probe(c, 'end').stress_MPa.xx, want: 75, tolPct: 0.5, unit: 'MPa', ref: 'exact 100·cos²30°' },
      { metric: 'σ_xy(end)', got: probe(c, 'end').stress_MPa.xy, want: 43.3013, tolPct: 0.5, unit: 'MPa', ref: 'exact 100·sin30°cos30°' },
      { metric: '|u(end)|', got: Math.hypot(...probe(c, 'end').displacement_mm), want: 60 / 2100, tolPct: 0.5, unit: 'mm', ref: 'exact FL/EA' },
    ],
  },
  {
    id: 'block', step: 'block', title: 'Flat block Coulomb slip (1 kN, µ=0.2)',
    study: {
      material: { name: 'steel', E_MPa: 210000, nu: 0.3, yield_MPa: 1000 },
      fixtures: [{ type: 'fixed', faces: [{ part: 'Plate', normal: '-z' }] }],
      contacts: [{ between: ['Block', 'Plate'], friction: 0.2 }],
      loads: [{ type: 'preload', between: [[{ part: 'Block', normal: '+z' }], [{ part: 'Plate', normal: '-z' }]], force_N: 1000 }],
      cases: [{ name: 'push', loads: [{ type: 'force', faces: [{ part: 'Block', normal: '-x' }], vector_N: [100, 0, 0] }] }],
      slip_margin: 1.5,
      mesh: { size_mm: 5 },
    },
    aster: { solveDir: 'solve-push', to: 2.4, step: 0.2, minHold: 1.9, maxSlip: 2.1 },
    check: (c) => [
      { metric: 'normal_N', got: c.contact[0].normal_N, want: 1000, tolPct: 1, unit: 'N', ref: 'exact preload' },
      { metric: 'slip_factor', got: Number(c.slip.slip_factor), want: 2.0, tolPct: CLASS.S, unit: '×', ref: 'exact µN/F = 2.0' },
    ],
  },
  {
    id: 'roller', step: 'roller', title: 'NAFEMS Contact 1 cylinder roller (Hertz)',
    study: {
      parts: { Roller: { material: STEEL }, Block: { material: ALUM } },
      fixtures: [
        { type: 'fixed', faces: [{ part: 'Block', normal: '-y' }] },
        { type: 'roller', faces: [{ part: 'Block', normal: '-x' }, { part: 'Roller', normal: '-x' }] },
        { type: 'roller', faces: [{ part: 'Block', normal: '-z' }, { part: 'Roller', normal: '-z' }] },
        { type: 'roller', faces: [{ part: 'Block', normal: '+z' }, { part: 'Roller', normal: '+z' }] },
      ],
      contacts: [{ between: ['Roller', 'Block'], friction: 0, faces: [[{ part: 'Roller', surface: 'cylinder' }], [{ part: 'Block', normal: '+y' }]] }],
      loads: [{ type: 'force', faces: [{ part: 'Roller', normal: '+y' }], vector_N: [0, -35000, 0] }],
      mesh: { size_mm: 10, refine: [{ center_mm: [0, 0, 1], radius_mm: 10, size_mm: 0.8 }] },
    },
    check: (c) => [
      { metric: 'normal_N', got: c.contact[0].normal_N, want: 35000, tolPct: 1, unit: 'N', ref: 'applied 35 kN' },
      { metric: 'area_mm2', got: c.contact[0].area_mm2, want: 12.42, tolPct: 5, unit: 'mm²', ref: 'Hertz b·t' },
      { metric: 'peak_p', got: c.contact[0].peak_pressure_MPa, want: 3585.4, tolPct: CLASS.D, unit: 'MPa', ref: 'Hertz p0' },
    ],
  },
  {
    id: 'punch0', step: 'punch', title: 'NAFEMS Contact 2 rounded punch (µ=0)',
    study: punchStudy(0),
    check: (c) => [
      { metric: 'u_z(M)', got: probe(c, 'M').displacement_mm[2], want: -0.132941, tolPct: CLASS.C, unit: 'mm', ref: 'NAFEMS contact 2, SSNA122 B' },
      { metric: 'σ_zz(M)', got: probe(c, 'M').stress_MPa.zz, want: -87.28, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D AXIS' },
      { metric: 'σ_xx(M)', got: probe(c, 'M').stress_MPa.xx, want: -58.64, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D AXIS' },
    ],
  },
  {
    id: 'punch0.1', step: 'punch', title: 'NAFEMS Contact 2 rounded punch (µ=0.1)',
    study: punchStudy(0.1),
    check: (c) => [
      { metric: 'u_z(M)', got: probe(c, 'M').displacement_mm[2], want: -0.130794, tolPct: CLASS.C, unit: 'mm', ref: 'NAFEMS contact 2, SSNA122 B' },
      { metric: 'σ_zz(M)', got: probe(c, 'M').stress_MPa.zz, want: -88.71, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D AXIS' },
      { metric: 'σ_xx(M)', got: probe(c, 'M').stress_MPa.xx, want: -35.42, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D AXIS' },
    ],
  },
  {
    id: 'pin0', step: 'pin', title: 'NAFEMS Contact 4 loaded pin (µ=0)',
    study: pinStudy(0),
    check: (c) => [
      { metric: 'u_x(front)', got: probe(c, 'front').displacement_mm[0], want: 0.3793, tolPct: 2, unit: 'mm', ref: 'Code_Aster 2D D_PLAN' },
      { metric: 'σ_xx(front)', got: probe(c, 'front').stress_MPa.xx, want: -95.59, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D D_PLAN' },
      { metric: 'σ_yy(back)', got: probe(c, 'back').stress_MPa.yy, want: -53.64, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D D_PLAN' },
    ],
  },
  {
    id: 'pin0.1', step: 'pin', title: 'NAFEMS Contact 4 loaded pin (µ=0.1)',
    study: pinStudy(0.1),
    check: (c) => [
      { metric: 'u_x(front)', got: probe(c, 'front').displacement_mm[0], want: 0.3693, tolPct: 2, unit: 'mm', ref: 'Code_Aster 2D D_PLAN' },
      { metric: 'σ_xx(front)', got: probe(c, 'front').stress_MPa.xx, want: -78.52, tolPct: 3, unit: 'MPa', ref: 'Code_Aster 2D D_PLAN' },
      { metric: 'holds', got: c.slip?.holds ? 1 : 0, want: 1, tolAbs: 0, unit: 'bool', ref: 'form-fit must not false-slip' },
    ],
  },
  // No closed solution. The reference is the torque at which every contact point slides round the axis, µ·Σ p·A·r over the pressures of
  // the solve: it checks how sliding is recognised, not the pressures. A cosine pressure gives 1.77 to 1.91 by hand. Code_Aster holds to
  // 1.61 with 94 % of the friction in use and does not converge beyond, so it only bounds the load from below.
  {
    id: 'ball', step: 'ball', title: 'Ø50 ball clamp (10 kN, µ=0.15, 50 Nm)',
    study: {
      material: { name: 'S355', E_MPa: 210000, nu: 0.3, yield_MPa: 355 },
      fixtures: [{ faces: [{ part: 'Ball', normal: '-z' }] }],
      contacts: [{ between: ['JawP', 'Ball'], friction: 0.15 }, { between: ['JawN', 'Ball'], friction: 0.15 }],
      loads: [{ type: 'preload', between: [[{ part: 'JawP', normal: '+y' }], [{ part: 'JawN', normal: '-y' }]], force_N: 10000 }],
      cases: [{ name: 'twist', loads: [{ type: 'moment', faces: [{ part: 'JawP', normal: '+x' }, { part: 'JawN', normal: '+x' }], vector_Nmm: [0, 0, 50000] }] }],
      slip_margin: 1.5,
    },
    aster: { solveDir: 'solve-twist', to: 2.0, step: 0.1, minHold: 1.5, maxSlip: 1.85 },
    check: (c) => [
      { metric: 'slip_factor', got: Number(c.slip.slip_factor), want: 1.75, tolPct: CLASS.S, unit: '×', ref: 'limit torque of the contact pressures' },
    ],
  },
];

const todo = selected.length ? CASES.filter((c) => selected.includes(c.id)) : CASES;
if (!todo.length) { console.error(`Unknown case(s): ${selected.join(', ')}. Available: ${CASES.map((c) => c.id).join(', ')}`); process.exit(2); }

const stepDir = path.join(work, 'step'), studyDir = path.join(work, 'study'), outDir = path.join(work, 'out');
fs.mkdirSync(stepDir, { recursive: true }); fs.mkdirSync(studyDir, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
const missingSteps = [...new Set(todo.map((c) => c.step))].filter((name) => !fs.existsSync(path.join(stepDir, `${name}.step`)));
if (missingSteps.length) {
  const mk = path.join(work, 'make.py');
  fs.writeFileSync(mk, MAKE_STEPS);
  const gen = spawnSync('cad', ['run', mk, stepDir, ...missingSteps], { encoding: 'utf8' });
  if (gen.status !== 0) { console.error(gen.stderr || gen.stdout); process.exit(1); }
}

interface Row { id: string; title: string; elements: number; seconds: number; verdict: string; checks: (Check & { error_pct: number | null; pass: boolean })[]; aster?: string; error?: string; convergence?: unknown }
const text = (args: string[]) => new Promise<{ status: number | null; out: string; err: string }>((done) => {
  const child = spawn(process.execPath, args); let out = '', err = '';
  child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { err += b; }); child.on('close', (status) => done({ status, out, err }));
});
async function runCase(spec: CaseSpec): Promise<Row> {
  const studyPath = path.join(studyDir, `${spec.id}.json`), caseOut = path.join(outDir, spec.id), t0 = Date.now();
  fs.writeFileSync(studyPath, `${JSON.stringify(spec.study, null, 2)}\n`);
  fs.rmSync(caseOut, { recursive: true, force: true });
  const run = await text([preview, 'fea', path.join(stepDir, `${spec.step}.step`), '--study', studyPath, '--out', caseOut, ...(spec.converge ? ['--converge'] : [])]);
  const row: Row = { id: spec.id, title: spec.title, elements: 0, seconds: Math.round((Date.now() - t0) / 1000), verdict: '', checks: [] };
  // What the tool printed at its end, not the file: a run that broke off may have left an earlier one.
  let result: any; try { result = JSON.parse(run.out); } catch { return { ...row, error: run.err.trim().split('\n').slice(-3).join(' ') || 'no result' }; }
  const m = result.measurements, c = m.cases?.[0];
  row.elements = m.mesh?.elements ?? 0; row.verdict = result.verdict; if (m.convergence) row.convergence = m.convergence;
  // A right number in a study the tool itself calls failed is not a pass, and the other way round.
  const errors = result.findings.filter((f: any) => f.severity === 'error').map((f: any) => f.code || f.type);
  if (spec.fails ? !errors.includes(spec.fails) : !result.ok) row.error = `ok is ${result.ok}: ${errors.join(', ') || 'no error'}${spec.fails ? `, expected ${spec.fails}` : ''}`;
  try {
    row.checks = spec.check(c, m, result).map((ch) => {
      const pct = ch.want ? (100 * (ch.got - ch.want)) / Math.abs(ch.want) : null;
      return { ...ch, error_pct: pct, pass: ch.tolAbs !== undefined ? Math.abs(ch.got - ch.want) <= ch.tolAbs : pct !== null && Math.abs(pct) <= ch.tolPct! };
    });
  } catch (error) { row.error = `${row.error ? `${row.error}; ` : ''}${(error as Error).message}`; }
  if (withAster && spec.aster) {
    const a = await text([asterScript, path.join(caseOut, spec.aster.solveDir), '--to', String(spec.aster.to), '--step', String(spec.aster.step), '--work', path.join(work, `aster-${spec.id}`)]);
    if (a.status !== 0) row.error = `Code_Aster: ${(a.err || a.out).trim()}`;
    else {
      const rows = a.out.split('\n').filter((l) => /^\s*\d+\.\d+\s+\|/.test(l)).map((l) => { const p = l.split('|'); return { f: Number(p[0]), move: Number(p[2]) }; });
      const base = rows.find((r) => r.f === 0)?.move ?? 0, lastHold = rows.filter((r) => r.move <= Math.max(0.5, base * 5)).at(-1)?.f ?? 0;
      row.aster = `holds to ${lastHold.toFixed(2)} × (expected ${spec.aster.minHold} to ${spec.aster.maxSlip})`;
      if (!(lastHold >= spec.aster.minHold && lastHold <= spec.aster.maxSlip)) row.error = `Code_Aster ${row.aster}`;
    }
  }
  return row;
}

console.log(`FEM verification suite (${todo.length} case${todo.length === 1 ? '' : 's'}) in ${work}\n`);
const show = (r: Row) => {
  console.log(`${r.error || r.checks.some((c) => !c.pass) ? 'FAIL' : 'pass'} ${r.id} · ${r.title} (${r.elements} elements, ${r.seconds} s, verdict ${r.verdict || 'none'})`);
  if (r.error) console.log(`  FAIL ${r.error}`);
  for (const c of r.checks) console.log(`  ${c.pass ? 'pass' : 'FAIL'} ${c.metric.padEnd(16)} ${String(Number(c.got.toPrecision(6))).padStart(10)} ${c.unit.padEnd(4)} vs ${String(Number(c.want.toPrecision(6))).padStart(9)}  ${c.tolAbs !== undefined ? '' : `${c.error_pct! >= 0 ? '+' : ''}${c.error_pct!.toFixed(2)} % (limit ${c.tolPct} %)`} [${c.ref}]`);
  if (r.aster) console.log(`       Code_Aster ${r.aster}`);
};
// Two at a time: each solve takes up to four cores and a gigabyte, and a full memory would end the run.
const rows: Row[] = [], queue = [...todo], lane = async () => { for (let spec; (spec = queue.shift());) { const r = await runCase(spec); rows.push(r); show(r); } };
await Promise.all([lane(), lane()]);
rows.sort((a, b) => CASES.findIndex((c) => c.id === a.id) - CASES.findIndex((c) => c.id === b.id));

/**
 * The error has to fall with the mesh, and as fast as theory says: displacements by h³, stresses by h². One point can hit by chance,
 * so it is the root mean square over 24 nodes inside the wall, each against the exact field where it lies.
 * Sizes are (volume / elements)^(1/3), as usual for free meshes: the ring is thinner than the coarse sizes asked for.
 */
const study = rows.filter((r) => /^h\d/.test(r.id) && !r.error).map((r) => {
  const c = JSON.parse(fs.readFileSync(path.join(outDir, r.id, 'result.json'), 'utf8')).measurements.cases[0]; let u = 0, st = 0;
  for (const q of c.probes) {
    const [x, y] = q.node_mm, R = Math.hypot(x, y), [ex, ey] = [x / R, y / R], t = q.stress_MPa, [ux, uy] = q.displacement_mm, k = 100 / 8 * (90 / R) ** 2;
    const sr = t.xx * ex * ex + t.yy * ey * ey + 2 * t.xy * ex * ey, sq = t.xx * ey * ey + t.yy * ex * ex - 2 * t.xy * ex * ey;
    u += ((ux * ex + uy * ey - lameU(0.3, R)) / lameU(0.3)) ** 2; st += (((sr - (12.5 - k)) / 100) ** 2 + ((sq - (12.5 + k)) / 100) ** 2) / 2;
  }
  return { h: Math.cbrt(Math.PI / 4 * (90 ** 2 - 30 ** 2) * 10 / r.elements), u: Math.sqrt(u / c.probes.length), s: Math.sqrt(st / c.probes.length) };
});
let order: unknown;
if (study.length === 5) {
  const slope = (key: 'u' | 's') => { const x = study.map((r) => Math.log(r.h)), y = study.map((r) => Math.log(Math.max(1e-9, r[key]))), mx = x.reduce((a, b) => a + b) / 5, my = y.reduce((a, b) => a + b) / 5; return x.reduce((t, v, i) => t + (v - mx) * (y[i] - my), 0) / x.reduce((t, v) => t + (v - mx) ** 2, 0); };
  const found = { displacement: slope('u'), stress: slope('s') }; order = { ...found, study };
  const at = (metric: string, got: number, want: number): Row['checks'][number] => ({ metric, got, want, tolAbs: Infinity, unit: '', ref: 'theory, at least 0.5 below', error_pct: null, pass: got >= want - 0.5 });
  const row: Row = { id: 'order', title: 'Error falls with the mesh (thick cylinder, five meshes)', elements: Math.max(...rows.filter((r) => /^h\d/.test(r.id)).map((r) => r.elements)), seconds: 0, verdict: '', checks: [at('order of u', found.displacement, 3), at('order of σ', found.stress, 2)] };
  rows.push(row); show(row); console.log(study.map((r) => `       ${r.h.toFixed(2)} mm: u ${(100 * r.u).toFixed(4)} %, σ ${(100 * r.s).toFixed(4)} %`).join('\n'));
}
const checks = rows.flatMap((r) => r.checks), failures = checks.filter((c) => !c.pass).length + rows.filter((r) => r.error).length;
if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), tolerances_pct: CLASS, ...(order ? { order } : {}), cases: rows }, null, 1)}\n`);
console.log(`\n${failures ? `${failures} check(s) FAILED` : `All ${checks.length} checks in ${rows.length} cases passed`}.`);
if (failures) process.exit(1);
