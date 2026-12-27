'use strict';

// Program of the Technical drawings module. `clanker-preview drawing` starts it as its own process; see modules/README.md.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');

const HELP = `clanker-preview drawing <part.step> --init part.drawing.json   Start a drawing file with views, sizes and holes
clanker-preview drawing <part.drawing.json> [--out x.pdf] [--png] [--dxf]   Draw it to ISO/DIN and check it (exits 0/1)
  --png    Also write a picture of every sheet
  --dxf    Also write a DXF of every sheet
  --json   Print the full result`;

/** HTML pages to paper: the core has the browser, so it does the printing (`clanker-preview print`). */
function print(job: object): void {
  const tool = process.env.CLANKER_PREVIEW || path.join(process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker'), 'clanker-preview.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-print-')), file = path.join(dir, 'job.json');
  try {
    fs.writeFileSync(file, JSON.stringify(job));
    const run = spawnSync(process.execPath, [tool, 'print', file], { encoding: 'utf8', windowsHide: true });
    if (run.status !== 0) throw new Error((run.stderr || run.error?.message || 'The sheets could not be printed.').trim());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function main(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h') || !argv.length) { console.log(HELP); return 0; }
  const [cmd, ...rest] = argv, opts: { init?: string; out?: string; png?: boolean; dxf?: boolean } = {};
  if (cmd !== 'drawing') throw new Error(`The Technical drawings module has no command "${cmd}". Use drawing.`);
  let file = '', json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] === '-o' ? '--out' : rest[i];
    if (a === '--json') json = true;
    else if (a === '--png' || a === '--dxf') opts[a.slice(2) as 'png' | 'dxf'] = true;
    else if (a === '--init' || a === '--out') {
      if (rest[++i] === undefined) throw new Error(`Missing value for ${a}`);
      opts[a.slice(2) as 'init' | 'out'] = path.resolve(rest[i]);
    } else if (a.startsWith('-')) throw new Error(`drawing does not take ${a}. It takes --init, --out, --png, --dxf, --json.`);
    else if (file) throw new Error(`Unexpected argument "${a}".`);
    else file = path.resolve(a);
  }
  if (!file) throw new Error('Missing <file> argument for "drawing". Run with --help for examples.');
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const { runDrawing, describeDrawing } = require('./cad-drawing.ts');
  const drawn = await runDrawing(file, opts, print);
  console.log(json ? JSON.stringify(drawn, null, 2) : describeDrawing(drawn).join('\n'));
  return drawn.ok === false ? 1 : 0; // the PDF is written either way; the findings say what is missing on it
}

module.exports = { main };

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
