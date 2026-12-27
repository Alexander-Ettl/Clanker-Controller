'use strict';

// Program of the Simulation module. `clanker-preview fea|collisions` starts it as its own process; see modules/README.md.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');

const HELP: Record<string, string> = {
  fea: `clanker-preview fea <part.step> [--occurrence name]   List parts and faces (JSON)
clanker-preview fea <part.step> --study study.json --out folder   Solve: forces, moments, bearing loads, preload, friction, vehicle load cases, fatigue
  --converge               Refine around the peak until the stress settles, so a coarse mesh cannot hide it
  --pin-faces <file.json>  Remember what each named face looks like. After a geometry change the same file finds the faces again
                           Or select faces in the study by {"part","normal","surface","radius_mm","near_mm","area_mm2","count"}`,
  collisions: `clanker-preview collisions <file.step>   Shared volume between the exact solids, as built or through a movement (exits 0/1)
  --controls <file.json>   Move each joint of a controls file from end to end and check every step
  --steps <n>              Steps per joint (default: 12)
  --allow-overlap <A,B>    A press fit or thread that may overlap; repeat for more pairs
  --min-volume <mm³>       Ignore smaller overlaps
  --json                   Print the full result`,
};

type Options = { json: boolean; study?: string; out?: string; occurrence?: string; converge?: boolean; pinFaces?: string; controls?: string; allow?: string[][]; steps?: number; minVolume?: number };
const FLAGS: Record<string, string[]> = {
  fea: ['--study', '--out', '--occurrence', '--converge', '--pin-faces', '--controls', '--json'],
  collisions: ['--controls', '--allow-overlap', '--steps', '--min-volume', '--json'],
};

function parseArgs(argv: string[]): { cmd: string; file: string; opts: Options } {
  const [cmd, ...rest] = argv, opts: Options = { json: false };
  if (!FLAGS[cmd]) throw new Error(`The Simulation module has no command "${cmd || ''}". Use ${Object.keys(FLAGS).join(' or ')}.`);
  let file = '';
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] === '-o' ? '--out' : rest[i];
    if (!a.startsWith('-')) { if (file) throw new Error(`Unexpected argument "${a}".`); file = path.resolve(a); continue; }
    if (!FLAGS[cmd].includes(a)) throw new Error(`${cmd} does not take ${a}. It takes ${FLAGS[cmd].join(', ')}.`);
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--converge') { opts.converge = true; continue; }
    const value = rest[++i];
    if (value === undefined) throw new Error(`Missing value for ${a}`);
    if (a === '--occurrence') opts.occurrence = value;
    else if (a === '--allow-overlap') {
      const pair = value.split(',').map((v) => v.trim()).filter(Boolean);
      if (pair.length !== 2) throw new Error('Invalid --allow-overlap. Name two parts, e.g. "Pin,Hub".');
      (opts.allow ||= []).push(pair);
    } else if (a === '--steps' || a === '--min-volume') {
      const n = Number(value), whole = a === '--steps';
      if (!(n > 0) || (whole && !Number.isInteger(n))) throw new Error(`Invalid ${a}. Use a positive ${whole ? 'whole number' : 'volume in mm³'}.`);
      if (whole) opts.steps = n; else opts.minVolume = n;
    } else opts[({ '--study': 'study', '--out': 'out', '--pin-faces': 'pinFaces', '--controls': 'controls' } as const)[a as '--study']] = path.resolve(value);
  }
  return { cmd, file, opts };
}

async function main(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h') || !argv.length) { console.log(HELP[argv[0]] || Object.values(HELP).join('\n\n')); return 0; }
  const { cmd, file, opts } = parseArgs(argv);
  if (!file) throw new Error(`Missing <file> argument for "${cmd}". Run with --help for examples.`);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  if (cmd === 'collisions') {
    const { runCollisions, describeCollisions } = require('./cad-collisions.ts');
    const found = runCollisions(file, { controls: opts.controls, allow: opts.allow, steps: opts.steps, minVolume: opts.minVolume });
    console.log(opts.json ? JSON.stringify(found, null, 2) : describeCollisions(found).join('\n'));
    return found.ok ? 0 : 1;
  }
  if (opts.controls) throw new Error('FEA uses source geometry. Rebuild the STEP model before solving.');
  if (!/\.(?:stp|step|xbf)$/i.test(file)) throw new Error('fea needs a STEP or XBF file.');
  if (Boolean(opts.study) !== Boolean(opts.out)) throw new Error('List faces without options or supply both --study study.json and --out folder.');
  if (!opts.study) {
    const listed = spawnSync('cad', ['step', 'solve', file, '--json', ...(opts.occurrence ? ['--occurrence', opts.occurrence] : [])], { stdio: 'inherit', windowsHide: true });
    if (listed.error) throw new Error('Install text-to-cad and run cad server start. ' + listed.error.message);
    return listed.status ?? 1;
  }
  const { runFea, describeResult } = require('./cad-fea.ts');
  const solved = await runFea(file, { study: opts.study, out: opts.out, converge: opts.converge, pinFaces: opts.pinFaces });
  process.stderr.write(`${describeResult(solved).join('\n')}\n`);
  console.log(JSON.stringify(solved));
  return solved.ok ? 0 : 1; // a failed check still wrote a usable result.glb
}

module.exports = { main, parseArgs };

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
