// Can the verification suite fail? Plants one fault at a time in a copy of the FEA code and expects `fea-verify.mts` to notice.
// A fault that goes unnoticed means a missing benchmark. The project's own files are only read.
//
//   node modules/simulation/test/fea-mutants.mts                 # every fault, two at a time
//   node modules/simulation/test/fea-mutants.mts --json out.json
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), lib = path.resolve(here, '../src'), jsonAt = process.argv.indexOf('--json');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fea-mutants-'));
const DECK = 'cad-fea-deck.ts', FEA = 'cad-fea.ts';
/** What is broken, in which file, the text and its faulty replacement, and the case that has to fail. */
const FAULTS: [string, string, string, string, string][] = [
  ['Surface rule: one weight 1 % too high', DECK, 'W1 = 0.12593918054482717 / 2', 'W1 = 0.12719857 / 2', 'patch'],
  ['Shear stresses xz and yz swapped', FEA, "['xx', 'yy', 'zz', 'xy', 'xz', 'yz']", "['xx', 'yy', 'zz', 'xy', 'yz', 'xz']", 'patch'],
  ['Pressure pulls instead of pushing', DECK, 'mul(n, -load.pressure_MPa)', 'mul(n, load.pressure_MPa)', 'lame'],
  ['Mid-side nodes of a turned face mixed up', DECK, '[0, 2, 1, 5, 4, 3]', '[0, 2, 1, 3, 4, 5]', 'lame'],
  ['Moment turns the wrong way', DECK, 'cross(a, sub(p, centre))', 'cross(sub(p, centre), a)', 'bend'],
  ['Stress extrapolated 4 % too weakly', DECK, 'EX_NEAR = 1.9270509831248424', 'EX_NEAR = 1.85', 'bend'],
  ['Remote force without its lever arm', DECK, "if (load.type === 'remote_force')", "if (load.type === 'never')", 'offset'],
  ['Weight 4 % too low', DECK, 'cross(J[1], J[2]))) / 24', 'cross(J[1], J[2]))) / 25', 'weight'],
  ['Acceleration acts like gravity', DECK, "load.type === 'gravity' ? 1 : -1", "load.type === 'gravity' ? 1 : 1", 'weight'],
  ['Load on a held node counted as reaction', FEA, 'sub(f as Vec, a.forces.get(n) || [0, 0, 0])', 'f as Vec', 'weight'],
  ['Shear weighs too little in von Mises', DECK, '+ 3 * (s[3] ** 2', '+ 2.8 * (s[3] ** 2', 'twist'],
  ['Mesh check stops at one small change', FEA, 'settled = left < 0.02', 'settled = change < 0.03', 'hole'],
  ['Friction 10 % too high', DECK, '`${c.friction}, ${0.3 * c.stiffness}`', '`${1.1 * c.friction}, ${0.3 * c.stiffness}`', 'clutch'],
  ['Preload 10 % too high', FEA, 'mul(axis, p.force_N) }, { type: \'force\', faces: b.faces, vector_N: mul(axis, -p.force_N)', 'mul(axis, 1.1 * p.force_N) }, { type: \'force\', faces: b.faces, vector_N: mul(axis, -1.1 * p.force_N)', 'clutch'],
  ['Sliding from the first step overlooked', FEA, 'adrift = full > 0 && share >', 'adrift = full > 9 && share >', 'loose'],
  ['Loads on other parts count for a loose body', FEA, 'filter(([n]: any) => b.parts.includes(owner.get(n)))', 'filter(() => true)', 'hidden'],
  ['Stress from tightening not judged', FEA, 'if (tight.size && !order) answers.push', 'if (!tight.size && !order) answers.push', 'tighten'],
  ['Two bulging faces treated as a fit', FEA, 'if (bulge(ta) * bulge(tb) >= 0) continue;', '', 'rods'],
  ['Bearing pressure 4 % too high', DECK, 'Math.max(0, -dot(n, dir)) * size / share', 'Math.max(0, -dot(n, dir)) * 1.04 * size / share', 'pinload'],
  ['Thin wall on a thick part overlooked', FEA, 'if (depths.length) note(', 'if (depths.length > 999) note(', 'fin'],
  ['Buckling length taken wall by wall', FEA, 'note(part, depths[Math.floor(depths.length / 4)], [...nodes]);', '{ const keep = long; long = span(nodes); note(part, depths[Math.floor(depths.length / 4)], [...nodes]); long = keep; }', 'collar'],
  ['Buckling searched only near the given load', FEA, 'let scale = 1e-3, found', 'let scale = 1, found', 'crushed'],
  ['Buckling forgets the preload', FEA, '...(tight.size ? [{ forces: tight, full: false, increment: 1 }] : []), { forces', '{ forces', 'squeezed'],
  ['Gap beside a line contact closed', FEA, 'flat ? 0.001 : 0 };', 'flat ? 0.001 : 0.02 };', 'roller'],
];

function plant([, file, from, to]: (typeof FAULTS)[number], dir: string): string {
  // Only the code itself is copied; anything heavy stays where it is.
  fs.cpSync(lib, dir, { recursive: true, filter: (f) => fs.statSync(f).isDirectory() || /\.(ts|json|py)$/.test(f) });
  const at = path.join(dir, file), text = fs.readFileSync(at, 'utf8'), hits = text.split(from).length - 1;
  if (hits !== 1) throw new Error(`"${from}" stands ${hits} times in ${file}. Adapt the fault to the code.`);
  fs.writeFileSync(at, text.replace(from, () => to));
  return path.join(dir, 'main.ts');
}
const run = (tool: string, id: string, dir: string) => new Promise<{ status: number | null; out: string }>((done) => {
  const child = spawn(process.execPath, [path.join(here, 'fea-verify.mts'), id, '--tool', tool, '--work', dir]); let out = '';
  child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { out += b; }); child.on('close', (status) => done({ status, out }));
});
const rows: { fault: string; case: string; noticed: boolean; how: string }[] = [];
const queue = FAULTS.map((fault, i) => ({ fault, i })), lane = async () => {
  for (let job; (job = queue.shift());) {
    const dir = path.join(work, String(job.i)), tool = plant(job.fault, path.join(dir, 'lib')), { status, out } = await run(tool, job.fault[4], path.join(dir, 'run'));
    const how = out.split('\n').find((l) => /^\s+FAIL/.test(l))?.trim().replace(/\s+/g, ' ') || out.trim().split('\n').at(-1)!;
    // A copy that cannot even start would "fail" as well, so the reason has to be a check or a verdict.
    const noticed = status === 1 && /^FAIL .*(limit|\[|ok is)/.test(how); rows.push({ fault: job.fault[0], case: job.fault[4], noticed, how });
    console.log(`${noticed ? 'noticed' : 'MISSED '} ${job.fault[0]} → ${job.fault[4]}: ${how}`);
  }
};
await Promise.all([lane(), lane()]);
fs.rmSync(work, { recursive: true, force: true });
rows.sort((a, b) => FAULTS.findIndex((f) => f[0] === a.fault) - FAULTS.findIndex((f) => f[0] === b.fault));
if (jsonAt > 0) fs.writeFileSync(process.argv[jsonAt + 1], `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), faults: rows }, null, 1)}\n`);
const missed = rows.filter((r) => !r.noticed).length;
console.log(`\n${missed ? `${missed} of ${rows.length} faults went unnoticed` : `All ${rows.length} planted faults were noticed`}.`);
if (missed) process.exit(1);
