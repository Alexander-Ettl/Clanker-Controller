'use strict';

// Program of the Google Colab GPU module (`clanker-preview colab ...`). See modules/README.md.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const accounts = require('./accounts.ts');
const render = require('./blender-render.ts');
const cadBuild = require('./cad-build.ts');

const HELP = `clanker-preview colab accounts [--usage] [--json]
  List configured Google Colab accounts (add --usage for live compute-unit balances)

clanker-preview colab login <name>
  Sign in a Google account and save isolated credentials under ~/.clanker/colab/accounts/<name>/

clanker-preview colab logout <name>
  Remove a stored Colab account

clanker-preview colab usage [--account <name>] [--json]
  Check compute-unit balance, burn rate, and active runtimes across one or all accounts

clanker-preview colab exec [--account <name>] [--gpu T4|L4|G4|A100|H100] [--tpu V5E1|V6E1] [--high-mem] [--timeout <sec>] [--keep] [--session <name>] <script.py> [-- <args...>]
  Run a Python script on a Colab GPU/TPU runtime using an isolated account profile

clanker-preview colab cad <script.py> [--out <model.step|model.3mf|model.stl|dir>] [options]
  Run a build123d CAD script on Google Colab (zero local Python/OCP install) and download .step/.3mf/.stl locally
  --out, -o <path>            Output file (.step/.3mf/.stl/.glb) or folder (default: current folder)
  --formats <step,3mf,stl>    Auto-export formats when script exposes result/part/assembly (default: from --out or step,3mf,stl)
  --include <file>            Upload helper file beside the script (repeatable)
  --pip <pkg1,pkg2>           Extra pip packages installed alongside build123d
  --account <name>            Colab account name (default: first configured account)
  --session, -s <name>        Named Colab session to reuse across fast CAD iterations
  --keep                      Keep the Colab CPU session warm for ~3s follow-up rebuilds
  --gpu <T4|L4|G4|A100|H100>  Optional GPU (default: CPU runtime — build123d needs no GPU)
  --high-mem                  Request high-RAM runtime shape
  --timeout <sec>             Build timeout in seconds (default: 600)
  --json                      Machine-readable JSON output with absolute exported file paths

clanker-preview colab render <scene.blend> --out <video.mp4|frames-dir> [options]
  Shard a Blender animation across multiple Colab GPU accounts in parallel
  --frames <1-240|1..240:2>   Frame range (auto-detected from .blend if local blender is installed)
  --gpu <T4|L4|G4|A100|H100>  GPU type per account (default: L4)
  --high-mem                  Request high-RAM runtime shape (Pro/Pro+)
  --accounts <a,b,c|N>        Account names or max parallel accounts (default: all configured)
  --blender-version <5.0.1>   Blender Linux version for Colab VMs (auto-detects local version)
  --blender-url <https://...> Override Blender Linux .tar.xz download URL
  --engine <CYCLES|EEVEE>     Render engine (default: CYCLES with OPTIX -> CUDA fallback)
  --samples <n>               Override Cycles sample count
  --fps <n>                   Output video FPS (auto-detected from .blend or 24)
  --no-pack                   Do not pack external textures into a temporary .blend copy
  --keep-frames               Keep PNG frames beside the stitched video
  --background                Detach so the agent can keep working; poll with \`colab status <jobId>\`
  --json                      Machine-readable JSON output

clanker-preview colab jobs [--json]
  List recent and running background Colab render jobs

clanker-preview colab status <job-id> [--wait] [--json]
  Show per-account shard progress and output path for a background render job

clanker-preview colab stop [--account <name>] [--session <name>] [--all]
  Stop active Colab sessions to avoid idle compute-unit burn`;

function takeValue(args: string[], i: number, flag: string): string {
  const v = args[i + 1];
  if (v === undefined) throw new Error(`Missing value for ${flag}`);
  return v;
}

function formatStatusLines(status: any): string[] {
  const pct = status.totalFrames > 0 ? Math.round((status.completedFrames / status.totalFrames) * 100) : 0;
  const lines = [
    `Job ${status.jobId}  [${status.state}]  ${status.completedFrames}/${status.totalFrames} frames (${pct}%)  GPU: ${status.gpu}`,
    `  Scene:  ${status.scene}`,
    `  Output: ${status.out}`,
  ];
  for (const s of status.shards || []) {
    const acct = s.retriedOn ? `${s.account} -> ${s.retriedOn}` : s.account;
    const range = s.frames.length > 1 ? `${s.frames[0]}-${s.frames[s.frames.length - 1]}` : String(s.frames[0] ?? '');
    const extra = s.error ? ` — ${s.error}` : s.stage ? ` (${s.stage})` : '';
    lines.push(`  Shard ${s.id} [${acct}] frames ${range}: ${s.state} ${s.completedFrames}/${s.frames.length}${extra}`);
  }
  if (status.error) lines.push(`  Error: ${status.error}`);
  return lines;
}

async function cmdAccounts(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const withUsage = rest.includes('--usage');
  const json = rest.includes('--json');
  const configured = accounts.listAccounts(env);
  if (!withUsage) {
    if (json) {
      console.log(JSON.stringify({ accounts: configured.map((a: any) => ({ name: a.name, email: a.email || '', adcPath: a.adcPath })) }, null, 2));
    } else if (!configured.length) {
      console.log('No named Colab accounts configured yet.\nAdd your accounts with: clanker-preview colab login acct1');
    } else {
      for (const a of configured) console.log(`${a.name.padEnd(16)} ${a.email || '(email not probed yet — pass --usage)'}`);
    }
    return 0;
  }
  const pool = configured.length ? configured : [accounts.defaultKeyringAccount(env)];
  const results = await Promise.all(pool.map((a: any) => accounts.probeAccount(a, { withUsage: true, env })));
  if (json) {
    console.log(JSON.stringify({ accounts: results }, null, 2));
  } else {
    for (const r of results) {
      if (!r.ok) {
        console.log(`${r.name.padEnd(16)} ERROR: ${r.error}`);
      } else {
        const bal = r.usage?.balance !== null && r.usage?.balance !== undefined ? `${r.usage.balance.toFixed(2)} CU` : '? CU';
        const rate = r.usage?.ratePerHour !== null && r.usage?.ratePerHour !== undefined ? `${r.usage.ratePerHour.toFixed(2)}/hr` : '';
        const active = r.usage?.activeAssignments ?? 0;
        console.log(`${r.name.padEnd(16)} ${(r.email || r.auth).padEnd(32)} ${bal.padStart(10)}  ${rate.padStart(9)}  active=${active}`);
      }
    }
  }
  return results.some((r) => r.ok) ? 0 : 1;
}

async function cmdLogin(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const name = rest.find((a) => !a.startsWith('-'));
  if (!name) throw new Error('Usage: clanker-preview colab login <account-name>');
  const acct = accounts.loginAccount(name, { env });
  const probed = await accounts.probeAccount(acct, { withUsage: true, env });
  if (rest.includes('--json')) {
    console.log(JSON.stringify(probed, null, 2));
  } else if (probed.ok) {
    const bal = probed.usage?.balance !== null && probed.usage?.balance !== undefined ? ` (${probed.usage.balance.toFixed(2)} compute units)` : '';
    console.log(`Signed in "${probed.name}" as ${probed.email || 'Google account'}${bal}.`);
  } else {
    console.log(`Saved credentials for "${acct.name}", but verification returned: ${probed.error}`);
  }
  return probed.ok ? 0 : 1;
}

async function cmdLogout(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const name = rest.find((a) => !a.startsWith('-'));
  if (!name) throw new Error('Usage: clanker-preview colab logout <account-name>');
  const removed = accounts.removeAccount(name, env);
  if (!removed) {
    console.error(`Account "${name}" was not found.`);
    return 1;
  }
  console.log(`Removed Colab account "${name}".`);
  return 0;
}

async function cmdUsage(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const json = rest.includes('--json');
  let acctSpec: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--account' || rest[i] === '--accounts') {
      acctSpec = takeValue(rest, i, rest[i]);
      i++;
    }
  }
  const pool = accounts.selectAccounts(acctSpec, env);
  const results = await Promise.all(pool.map((a: any) => accounts.probeAccount(a, { withUsage: true, env })));
  if (json) {
    console.log(JSON.stringify({ accounts: results }, null, 2));
  } else {
    for (const r of results) {
      if (!r.ok) console.log(`${r.name.padEnd(16)} ERROR: ${r.error}`);
      else console.log(`${r.name.padEnd(16)} ${(r.email || '').padEnd(32)} balance=${r.usage?.balance ?? '?'} CU  rate=${r.usage?.ratePerHour ?? '?'}/hr  active=${r.usage?.activeAssignments ?? '?'}`);
    }
  }
  return results.some((r) => r.ok) ? 0 : 1;
}

async function cmdExec(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let accountName: string | undefined;
  let gpu: string | undefined;
  let tpu: string | undefined;
  let highMem = false;
  let keep = false;
  let timeout = '0';
  let session: string | undefined;
  let script = '';
  const forwarded: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--') { forwarded.push(...rest.slice(i + 1)); break; }
    if (a === '--account') { accountName = takeValue(rest, i, a); i++; continue; }
    if (a === '--gpu') { gpu = render.normalizeGpu(takeValue(rest, i, a)); i++; continue; }
    if (a === '--tpu') { tpu = takeValue(rest, i, a).toUpperCase(); i++; continue; }
    if (a === '--high-mem') { highMem = true; continue; }
    if (a === '--keep') { keep = true; continue; }
    if (a === '--timeout') { timeout = takeValue(rest, i, a); i++; continue; }
    if (a === '--session' || a === '-s') { session = takeValue(rest, i, a); i++; continue; }
    if (!a.startsWith('-') && !script) { script = path.resolve(a); continue; }
    forwarded.push(a);
  }
  if (!script) throw new Error('Usage: clanker-preview colab exec [--account <name>] [--gpu L4] <script.py> [-- args...]');
  if (!fs.existsSync(script)) throw new Error(`Script not found: ${script}`);

  const chosen = accounts.selectAccounts(accountName, env)[0];
  const subArgs = ['run', '--timeout', timeout];
  if (gpu) subArgs.push('--gpu', gpu);
  if (tpu) subArgs.push('--tpu', tpu);
  if (highMem) subArgs.push('--high-mem');
  if (keep) subArgs.push('--keep');
  if (session) subArgs.push('-s', session);
  subArgs.push(script, ...forwarded);

  const res = await accounts.runColab(subArgs, {
    account: chosen,
    env,
    onStdoutLine: (line: string) => console.log(line),
    onStderrLine: (line: string) => console.error(line),
  });
  return res.code;
}

async function cmdCad(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let script = '';
  let out = '';
  let formats: string[] | undefined;
  let account: string | undefined;
  let session: string | undefined;
  let keep = false;
  let gpu: string | undefined;
  let highMem = false;
  let timeoutSec = 600;
  let json = false;
  const extraPip: string[] = [];
  const include: string[] = [];
  const scriptArgs: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] === '-o' ? '--out' : rest[i];
    if (a === '--') { scriptArgs.push(...rest.slice(i + 1)); break; }
    if (a === '--out') { out = takeValue(rest, i, a); i++; continue; }
    if (a === '--formats' || a === '--format') {
      formats = takeValue(rest, i, a).split(',').map((s) => s.trim()).filter(Boolean);
      i++;
      continue;
    }
    if (a === '--account') { account = takeValue(rest, i, a); i++; continue; }
    if (a === '--session' || a === '-s') { session = takeValue(rest, i, a); i++; continue; }
    if (a === '--keep') { keep = true; continue; }
    if (a === '--gpu') { gpu = render.normalizeGpu(takeValue(rest, i, a)); i++; continue; }
    if (a === '--high-mem') { highMem = true; continue; }
    if (a === '--pip') {
      extraPip.push(...takeValue(rest, i, a).split(',').map((s) => s.trim()).filter(Boolean));
      i++;
      continue;
    }
    if (a === '--include') { include.push(takeValue(rest, i, a)); i++; continue; }
    if (a === '--timeout') {
      const n = Number(takeValue(rest, i, a));
      if (!(n > 0)) throw new Error('--timeout must be a positive number of seconds.');
      timeoutSec = n;
      i++;
      continue;
    }
    if (a === '--json') { json = true; continue; }
    if (a.startsWith('-')) throw new Error(`Unknown cad option "${a}". Run \`clanker-preview colab --help\`.`);
    if (script) throw new Error(`Unexpected argument "${a}". Pass script arguments after \`--\`.`);
    script = a;
  }

  if (!script) throw new Error('Usage: clanker-preview colab cad <script.py> [--out <model.step|model.3mf|model.stl|dir>] [--keep] [--json]');

  const result = await cadBuild.runColabCad(
    { script, out, formats, account, session, keep, gpu, highMem, extraPip, include, scriptArgs, timeoutSec },
    {
      env,
      onStage: (msg: string) => { if (!json) console.error(`[colab-cad] ${msg}`); },
      onLog: (line: string) => { if (!json) console.error(line); },
    },
  );

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const dims = result.boundsMm?.size ? ` (${result.boundsMm.size.join(' × ')} mm)` : '';
    console.log(`Built on Colab (${result.account}${result.keptSession ? `, warm session ${result.session}` : ''}) in ${result.elapsedSec}s${dims}:`);
    for (const f of result.files) {
      const kb = f.size >= 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`;
      console.log(`  ${f.path} (${kb})`);
    }
  }
  return 0;
}

async function cmdRender(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let scene = '';
  let out = '';
  let framesSpec: string | undefined;
  let gpu = 'L4';
  let highMem = false;
  let accountsSpec: string | undefined;
  let blenderVersion: string | undefined;
  let blenderUrl = '';
  let engine: 'CYCLES' | 'EEVEE' = 'CYCLES';
  let samples: number | null = null;
  let fps: number | undefined;
  let noPack = false;
  let keepFrames = false;
  let background = false;
  let json = false;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] === '-o' ? '--out' : rest[i];
    if (a === '--out') { out = takeValue(rest, i, a); i++; continue; }
    if (a === '--frames') { framesSpec = takeValue(rest, i, a); i++; continue; }
    if (a === '--gpu') { gpu = render.normalizeGpu(takeValue(rest, i, a)); i++; continue; }
    if (a === '--high-mem') { highMem = true; continue; }
    if (a === '--accounts' || a === '--account') { accountsSpec = takeValue(rest, i, a); i++; continue; }
    if (a === '--blender-version') { blenderVersion = takeValue(rest, i, a); i++; continue; }
    if (a === '--blender-url') { blenderUrl = takeValue(rest, i, a); i++; continue; }
    if (a === '--engine') {
      const val = takeValue(rest, i, a).toUpperCase();
      if (val !== 'CYCLES' && val !== 'EEVEE') throw new Error('--engine must be CYCLES or EEVEE.');
      engine = val;
      i++;
      continue;
    }
    if (a === '--samples') {
      const n = Number(takeValue(rest, i, a));
      if (!Number.isInteger(n) || n <= 0) throw new Error('--samples must be a positive integer.');
      samples = n;
      i++;
      continue;
    }
    if (a === '--fps') {
      const n = Number(takeValue(rest, i, a));
      if (!(n > 0)) throw new Error('--fps must be a positive number.');
      fps = n;
      i++;
      continue;
    }
    if (a === '--no-pack') { noPack = true; continue; }
    if (a === '--keep-frames') { keepFrames = true; continue; }
    if (a === '--background' || a === '--bg') { background = true; continue; }
    if (a === '--json') { json = true; continue; }
    if (a.startsWith('-')) throw new Error(`Unknown render option "${a}". Run with --help.`);
    if (scene) throw new Error(`Unexpected argument "${a}".`);
    scene = a;
  }

  if (!scene) throw new Error('Missing <scene.blend> argument. Run `clanker-preview colab --help`.');
  if (!out) throw new Error('Missing --out <video.mp4|frames-dir> argument.');

  const pool = accounts.selectAccounts(accountsSpec, env);
  const { jobDir, status } = render.createJob(
    { scene, out, framesSpec, fps, gpu, highMem, engine, samples, blenderVersion, blenderUrl, noPack, keepFrames, accounts: pool },
    { env },
  );

  if (background) {
    const entry = process.argv[1] || __filename;
    const child = spawn(process.execPath, [entry, 'colab', '_run-job', jobDir], {
      env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    const result = {
      ok: true,
      background: true,
      jobId: status.jobId,
      pid: child.pid,
      statusFile: path.join(jobDir, 'status.json'),
      out: status.out,
      totalFrames: status.totalFrames,
      shards: status.shards.map((s: any) => ({ id: s.id, account: s.account, frames: `${s.frames[0]}-${s.frames[s.frames.length - 1]}`, count: s.frames.length })),
    };
    if (json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`Started background Colab render ${status.jobId} across ${status.shards.length} account(s) (${status.totalFrames} frames on ${gpu}).`);
      console.log(`Poll progress: clanker-preview colab status ${status.jobId}`);
    }
    return 0;
  }

  const done = await render.executeJob(jobDir, { env });
  if (json) console.log(JSON.stringify(done, null, 2));
  else console.log(formatStatusLines(done).join('\n'));
  return done.state === 'done' ? 0 : 1;
}

async function cmdStatus(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const json = rest.includes('--json');
  const wait = rest.includes('--wait');
  const jobId = rest.find((a) => !a.startsWith('-'));
  if (!jobId) throw new Error('Usage: clanker-preview colab status <job-id> [--wait] [--json]');

  let status = render.readJobStatus(jobId, env);
  while (wait && (status.state === 'queued' || status.state === 'running' || status.state === 'stitching')) {
    await new Promise((r) => setTimeout(r, 2000));
    status = render.readJobStatus(jobId, env);
  }
  if (json) console.log(JSON.stringify(status, null, 2));
  else console.log(formatStatusLines(status).join('\n'));
  return status.state === 'failed' ? 1 : 0;
}

async function cmdJobs(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const json = rest.includes('--json');
  const jobs = render.listJobs(env);
  if (json) {
    console.log(JSON.stringify({ jobs }, null, 2));
  } else if (!jobs.length) {
    console.log('No Colab render jobs recorded yet.');
  } else {
    for (const j of jobs.slice(0, 20)) {
      const pct = j.totalFrames > 0 ? Math.round((j.completedFrames / j.totalFrames) * 100) : 0;
      console.log(`${j.jobId}  [${j.state.padEnd(9)}]  ${String(j.completedFrames).padStart(4)}/${j.totalFrames} (${pct}%)  ${j.gpu}  -> ${j.out}`);
    }
  }
  return 0;
}

async function cmdStop(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let acctSpec: string | undefined;
  let session: string | undefined;
  let all = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--account' || rest[i] === '--accounts') { acctSpec = takeValue(rest, i, rest[i]); i++; continue; }
    if (rest[i] === '--session' || rest[i] === '-s') { session = takeValue(rest, i, rest[i]); i++; continue; }
    if (rest[i] === '--all') { all = true; continue; }
  }
  const pool = accounts.selectAccounts(acctSpec, env);
  const args = session ? ['stop', '-s', session] : ['stop', '--all'];
  if (!session && !all && pool.length === 1) {
    // Still default to --all for clean teardown when no session name is passed.
  }
  const results = await Promise.all(pool.map(async (acct: any) => {
    const res = await accounts.runColab(args, { account: acct, env, timeoutMs: 30_000 });
    return { account: acct.name, code: res.code, text: (res.stdout || res.stderr).trim() };
  }));
  for (const r of results) console.log(`${r.account.padEnd(16)} ${r.code === 0 ? 'stopped' : `exit ${r.code}`}${r.text ? ` — ${r.text}` : ''}`);
  return results.every((r) => r.code === 0) ? 0 : 1;
}

async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [cmd, sub, ...rest] = argv;
  if (!argv.length || argv.includes('--help') || argv.includes('-h') || !sub || sub === 'help') {
    console.log(HELP);
    return 0;
  }
  if (cmd !== 'colab') {
    throw new Error(`The Google Colab module has no command "${cmd}". Use colab.`);
  }
  switch (sub) {
    case 'accounts': return cmdAccounts(rest, env);
    case 'login': return cmdLogin(rest, env);
    case 'logout': return cmdLogout(rest, env);
    case 'usage': return cmdUsage(rest, env);
    case 'exec': return cmdExec(rest, env);
    case 'cad': return cmdCad(rest, env);
    case 'render': return cmdRender(rest, env);
    case 'jobs': return cmdJobs(rest, env);
    case 'status': return cmdStatus(rest, env);
    case 'stop': return cmdStop(rest, env);
    case '_run-job': {
      const jobDir = rest[0];
      if (!jobDir) throw new Error('Missing jobDir for _run-job');
      const done = await render.executeJob(jobDir, { env });
      return done.state === 'done' ? 0 : 1;
    }
    default:
      throw new Error(`Unknown colab subcommand "${sub}". Run \`clanker-preview colab --help\`.`);
  }
}

module.exports = { main };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { console.error(err?.message || String(err)); process.exitCode = 1; },
  );
}
