'use strict';

// Zero-local-install build123d CAD execution on Google Colab via `google-colab-cli`.
// Provisions a lightweight Colab CPU (or optional GPU) runtime, installs build123d once per session,
// executes the user's Python script, downloads exported .step/.3mf/.stl files, and tears down cleanly.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const { runColab, selectAccounts } = require('./accounts.ts');
const { extractTar, normalizeGpu } = require('./blender-render.ts');

const CAD_OUT_EXTS = new Set(['.step', '.stp', '.3mf', '.stl', '.glb', '.gltf', '.obj', '.brep', '.svg', '.dxf']);
const FORMAT_PRIORITY = ['.step', '.stp', '.3mf', '.stl', '.glb', '.gltf', '.obj', '.brep', '.dxf', '.svg'];

interface ColabCadOptions {
  script: string;
  out?: string;
  formats?: string[];
  account?: string;
  session?: string;
  keep?: boolean;
  gpu?: string;
  highMem?: boolean;
  extraPip?: string[];
  include?: string[];
  scriptArgs?: string[];
  timeoutSec?: number;
}

interface ColabCadDeps {
  env?: NodeJS.ProcessEnv;
  colabBin?: string;
  spawnImpl?: typeof spawn;
  workerScript?: string;
  onStage?: (msg: string) => void;
  onLog?: (line: string) => void;
}

interface ColabCadResult {
  ok: boolean;
  account: string;
  session: string;
  keptSession: boolean;
  script: string;
  primaryFile: string;
  files: Array<{ path: string; name: string; ext: string; size: number }>;
  boundsMm?: { min: number[]; max: number[]; size: number[] };
  solids?: number;
  volumeMm3?: number;
  elapsedSec: number;
}

/** Infers auto-export formats from `--formats` or the `--out` file extension. */
function resolveCadFormats(outPath: string, explicitFormats?: string[]): {
  isSingleFile: boolean;
  outDir: string;
  stem: string;
  formats: string[];
  requestedExt: string;
} {
  const cleanOut = outPath ? path.resolve(outPath) : process.cwd();
  const ext = path.extname(cleanOut).toLowerCase();
  const isSingleFile = Boolean(ext && CAD_OUT_EXTS.has(ext));
  const outDir = isSingleFile ? path.dirname(cleanOut) : cleanOut;
  const stem = isSingleFile
    ? path.basename(cleanOut, ext)
    : 'model';
  const normFmt = (f: string) => {
    const clean = String(f || '').trim().toLowerCase().replace(/^\./, '');
    return clean === 'stp' ? 'step' : clean;
  };
  let formats = (explicitFormats || []).map(normFmt).filter(Boolean);
  if (!formats.length) {
    formats = isSingleFile ? [normFmt(ext)] : ['step', '3mf', 'stl'];
  }
  formats = [...new Set(formats)];
  return { isSingleFile, outDir, stem, formats, requestedExt: ext === '.stp' ? '.step' : ext };
}

function pickPrimaryFile(files: Array<{ path: string; ext: string }>, requestedExt = ''): string {
  if (!files.length) return '';
  if (requestedExt) {
    const exact = files.find((f) => (f.ext === '.stp' ? '.step' : f.ext) === requestedExt);
    if (exact) return exact.path;
  }
  for (const ext of FORMAT_PRIORITY) {
    const hit = files.find((f) => f.ext === ext);
    if (hit) return hit.path;
  }
  return files[0].path;
}

/** Checks whether a named Colab session already exists and is running (for fast warm `--keep` iterations). */
async function sessionIsAlive(session: string, colabOpts: Record<string, any>): Promise<boolean> {
  try {
    const res = await runColab(['exec', '-s', session, '--timeout', '15', '-c', 'print("CLANKER_ALIVE")'], {
      ...colabOpts,
      timeoutMs: 25_000,
    });
    return res.code === 0 && res.stdout.includes('CLANKER_ALIVE');
  } catch {
    return false;
  }
}

/** Runs a build123d Python script on Google Colab and places exported `.step`/`.3mf`/`.stl` locally. */
async function runColabCad(opts: ColabCadOptions, deps: ColabCadDeps = {}): Promise<ColabCadResult> {
  const startedAt = Date.now();
  const env = deps.env || process.env;
  const scriptAbs = path.resolve(opts.script);
  if (!fs.existsSync(scriptAbs)) throw new Error(`CAD script not found: ${scriptAbs}`);

  const workerScript = deps.workerScript || path.join(__dirname, 'cad-worker.py');
  if (!fs.existsSync(workerScript)) throw new Error(`Missing Colab CAD worker script: ${workerScript}`);

  const account = selectAccounts(opts.account, env)[0];
  const resolvedOut = resolveCadFormats(opts.out || '', opts.formats);
  const stem = resolvedOut.isSingleFile
    ? resolvedOut.stem
    : (path.basename(scriptAbs, path.extname(scriptAbs)) || 'model');

  const keepSession = Boolean(opts.keep);
  const session = opts.session
    ? opts.session.trim()
    : keepSession
      ? `clanker-cad-${account.name.replace(/[^a-zA-Z0-9_-]/g, '') || 'default'}`
      : `clanker-cad-${crypto.randomBytes(3).toString('hex')}`;

  const gpu = opts.gpu ? normalizeGpu(opts.gpu) : '';
  const colabOpts = { account, colabBin: deps.colabBin, env, spawnImpl: deps.spawnImpl };
  const logStage = (msg: string) => deps.onStage?.(msg);

  let createdNew = false;
  const reuseWarm = Boolean(opts.session || keepSession) && await sessionIsAlive(session, colabOpts);
  if (!reuseWarm) {
    logStage(`Provisioning Colab ${gpu || 'CPU'} runtime on ${account.name}`);
    const newArgs = ['new', '-s', session];
    if (gpu) newArgs.push('--gpu', gpu);
    if (opts.highMem) newArgs.push('--high-mem');
    const created = await runColab(newArgs, { ...colabOpts, timeoutMs: 180_000 });
    if (created.code !== 0) {
      throw new Error(`colab new (${account.name}) failed: ${(created.stderr || created.stdout || `exit ${created.code}`).trim()}`);
    }
    createdNew = true;
  } else {
    logStage(`Reusing warm Colab session "${session}" on ${account.name}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-colab-cad-'));
  try {
    // Ensure remote working directory exists and upload the user script (+ any extra include files).
    const prep = await runColab(
      ['exec', '-s', session, '--timeout', '30', '-c', 'import os; os.makedirs("/content/work", exist_ok=True); os.makedirs("/content/out", exist_ok=True)'],
      { ...colabOpts, timeoutMs: 45_000 },
    );
    if (prep.code !== 0) {
      throw new Error(`Failed to initialize Colab workdir: ${(prep.stderr || prep.stdout || `exit ${prep.code}`).trim()}`);
    }

    const remoteScript = `/content/work/${path.basename(scriptAbs)}`;
    logStage(`Uploading ${path.basename(scriptAbs)}`);
    const up = await runColab(['upload', '-s', session, scriptAbs, remoteScript], { ...colabOpts, timeoutMs: 120_000 });
    if (up.code !== 0) {
      throw new Error(`colab upload failed: ${(up.stderr || up.stdout || `exit ${up.code}`).trim()}`);
    }

    for (const extra of opts.include || []) {
      const extraAbs = path.resolve(extra);
      if (!fs.existsSync(extraAbs)) throw new Error(`Included file not found: ${extraAbs}`);
      const upExtra = await runColab(['upload', '-s', session, extraAbs, `/content/work/${path.basename(extraAbs)}`], {
        ...colabOpts,
        timeoutMs: 120_000,
      });
      if (upExtra.code !== 0) {
        throw new Error(`colab upload (${path.basename(extraAbs)}) failed: ${(upExtra.stderr || upExtra.stdout || `exit ${upExtra.code}`).trim()}`);
      }
    }

    const envArgs: string[] = [
      '--env', `CLANKER_CAD_SCRIPT=${remoteScript}`,
      '--env', 'CLANKER_CAD_WORKDIR=/content/work',
      '--env', 'CLANKER_CAD_OUT_DIR=/content/out',
      '--env', 'CLANKER_CAD_OUT_TAR=/content/cad-out.tar',
      '--env', `CLANKER_CAD_STEM=${stem}`,
      '--env', `CLANKER_CAD_FORMATS=${resolvedOut.formats.join(',')}`,
      '--env', `CLANKER_CAD_ARGS_JSON=${JSON.stringify(opts.scriptArgs || [])}`,
    ];
    if (opts.extraPip?.length) {
      envArgs.push('--env', `CLANKER_CAD_EXTRA_PIP=${opts.extraPip.join(',')}`);
    }

    const timeoutSec = opts.timeoutSec && opts.timeoutSec > 0 ? opts.timeoutSec : 600;
    const execRes = await runColab(
      ['exec', '-s', session, '--timeout', String(timeoutSec), ...envArgs, '-f', workerScript],
      {
        ...colabOpts,
        timeoutMs: (timeoutSec + 60) * 1000,
        onStdoutLine: (line: string) => {
          const st = /^CLANKER_STAGE\s+(.+)$/.exec(line);
          if (st) { logStage(st[1].trim()); return; }
          if (!/^CLANKER_CAD_OUT\s+/.test(line)) deps.onLog?.(line);
        },
        onStderrLine: (line: string) => deps.onLog?.(line),
      },
    );
    if (execRes.code !== 0) {
      const tail = (execRes.stderr || execRes.stdout).trim().split(/\r?\n/).slice(-12).join('\n');
      throw new Error(`Remote build123d failed (exit ${execRes.code}):\n${tail}`);
    }

    logStage('Downloading exported CAD artifacts');
    const localTar = path.join(tmpDir, 'cad-out.tar');
    const dl = await runColab(['download', '-s', session, '/content/cad-out.tar', localTar], {
      ...colabOpts,
      timeoutMs: 300_000,
    });
    if (dl.code !== 0 || !fs.existsSync(localTar)) {
      throw new Error(`colab download failed: ${(dl.stderr || dl.stdout || `exit ${dl.code}`).trim()}`);
    }

    const stageDir = path.join(tmpDir, 'extracted');
    const extracted = extractTar(localTar, stageDir);
    let manifest: Record<string, any> = {};
    const manifestFile = path.join(stageDir, '_clanker_cad_manifest.json');
    if (fs.existsSync(manifestFile)) {
      try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) || {}; } catch { manifest = {}; }
    }

    const modelFiles = extracted.filter((p: string) => path.basename(p) !== '_clanker_cad_manifest.json' && CAD_OUT_EXTS.has(path.extname(p).toLowerCase()));
    if (!modelFiles.length) throw new Error('Colab build produced no CAD output files.');

    fs.mkdirSync(resolvedOut.outDir, { recursive: true });
    const finalFiles: Array<{ path: string; name: string; ext: string; size: number }> = [];

    if (resolvedOut.isSingleFile && modelFiles.length === 1) {
      const dst = path.resolve(opts.out!);
      fs.copyFileSync(modelFiles[0], dst);
      finalFiles.push({ path: dst, name: path.basename(dst), ext: path.extname(dst).toLowerCase(), size: fs.statSync(dst).size });
    } else {
      for (const src of modelFiles) {
        const srcExt = path.extname(src).toLowerCase();
        const normSrcExt = srcExt === '.stp' ? '.step' : srcExt;
        const targetName = resolvedOut.isSingleFile && normSrcExt === resolvedOut.requestedExt
          ? path.basename(path.resolve(opts.out!))
          : path.basename(src);
        const dst = path.join(resolvedOut.outDir, targetName);
        fs.copyFileSync(src, dst);
        finalFiles.push({ path: dst, name: path.basename(dst), ext: path.extname(dst).toLowerCase(), size: fs.statSync(dst).size });
      }
    }

    const primaryFile = pickPrimaryFile(finalFiles, resolvedOut.requestedExt);
    return {
      ok: true,
      account: account.name,
      session,
      keptSession: keepSession,
      script: scriptAbs,
      primaryFile,
      files: finalFiles,
      ...(manifest.boundsMm ? { boundsMm: manifest.boundsMm } : {}),
      ...(manifest.solids !== undefined ? { solids: manifest.solids } : {}),
      ...(manifest.volumeMm3 !== undefined ? { volumeMm3: manifest.volumeMm3 } : {}),
      elapsedSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (!keepSession && (createdNew || !opts.session)) {
      await runColab(['stop', '-s', session], { ...colabOpts, timeoutMs: 30_000 }).catch(() => {});
    }
  }
}

module.exports = {
  CAD_OUT_EXTS,
  resolveCadFormats,
  pickPrimaryFile,
  runColabCad,
};
