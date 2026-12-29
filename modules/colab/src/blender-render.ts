'use strict';

// Parallel multi-account Blender Cycles GPU rendering orchestrated over `google-colab-cli`.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawn, spawnSync } = require('node:child_process') as typeof import('node:child_process');
const {
  jobsRoot,
  listAccounts,
  defaultKeyringAccount,
  runColab,
} = require('./accounts.ts');

interface ColabAccount {
  name: string;
  dir: string;
  adcPath: string;
  sessionsPath: string;
  metaPath: string;
  email?: string;
  updatedAt?: string;
  isDefaultKeyring?: boolean;
}

const VALID_GPUS = new Set(['T4', 'L4', 'G4', 'A100', 'H100']);
const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv)$/i;
const DEFAULT_BLENDER_VERSION = '5.0.1';

interface RenderJobSpec {
  jobId: string;
  createdAt: string;
  scene: string;
  packedScene: string;
  out: string;
  isVideo: boolean;
  frames: number[];
  fps: number;
  gpu: string;
  highMem: boolean;
  engine: 'CYCLES' | 'EEVEE';
  samples: number | null;
  blenderVersion: string;
  blenderUrl: string;
  keepFrames: boolean;
  accounts: string[];
}

interface ShardStatus {
  id: number;
  account: string;
  retriedOn?: string;
  frames: number[];
  completedFrames: number;
  state: 'queued' | 'provisioning' | 'uploading' | 'rendering' | 'downloading' | 'done' | 'failed';
  gpuDetected?: string;
  stage?: string;
  session?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

interface RenderJobStatus {
  jobId: string;
  state: 'queued' | 'running' | 'stitching' | 'done' | 'failed';
  scene: string;
  out: string;
  framesDir: string;
  gpu: string;
  fps: number;
  totalFrames: number;
  completedFrames: number;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  pid?: number;
  shards: ShardStatus[];
  error?: string;
}

interface SceneProbeResult {
  blenderVersion: string | null;
  frameStart: number | null;
  frameEnd: number | null;
  fps: number | null;
  packedPath: string;
  packed: boolean;
}

interface RenderDeps {
  env?: NodeJS.ProcessEnv;
  colabBin?: string;
  blenderBin?: string;
  ffmpegBin?: string;
  spawnImpl?: typeof spawn;
  spawnSyncImpl?: typeof spawnSync;
  workerScript?: string;
}

/** Parses frame expressions like `1-240`, `1..240`, `1-100:2`, `1,10,20-25` into sorted unique integers. */
function parseFrameSpec(raw: string): number[] {
  const clean = String(raw || '').trim();
  if (!clean) throw new Error('Frame specification cannot be empty.');
  const set = new Set<number>();
  for (const token of clean.split(',')) {
    const part = token.trim();
    if (!part) continue;
    const rangeMatch = /^(-?\d+)\s*(?:-|\.\.)\s*(-?\d+)(?::(\d+))?$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      const step = rangeMatch[3] ? Number(rangeMatch[3]) : 1;
      if (!Number.isInteger(start) || !Number.isInteger(end) || !Number.isInteger(step) || step <= 0) {
        throw new Error(`Invalid frame range "${part}".`);
      }
      if (end < start) throw new Error(`Invalid frame range "${part}": end is before start.`);
      for (let f = start; f <= end; f += step) set.add(f);
      continue;
    }
    if (/^-?\d+$/.test(part)) {
      set.add(Number(part));
      continue;
    }
    throw new Error(`Invalid frame token "${part}". Use e.g. "1-120", "1..120:2", or "1,25,50".`);
  }
  const sorted = [...set].sort((a, b) => a - b);
  if (!sorted.length) throw new Error('Frame specification produced no frames.');
  return sorted;
}

/** Splits frames into up to `workerCount` balanced contiguous chunks (ideal for Blender physics/BVH caches). */
function shardFrames(frames: number[], workerCount: number): number[][] {
  if (!frames.length) return [];
  const n = Math.max(1, Math.min(Math.floor(workerCount), frames.length));
  const base = Math.floor(frames.length / n);
  const rem = frames.length % n;
  const shards: number[][] = [];
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const size = base + (i < rem ? 1 : 0);
    shards.push(frames.slice(cursor, cursor + size));
    cursor += size;
  }
  return shards;
}

function normalizeGpu(raw?: string): string {
  const value = String(raw || 'L4').trim().toUpperCase();
  if (!VALID_GPUS.has(value)) {
    throw new Error(`Unsupported --gpu "${raw}". Supported: ${[...VALID_GPUS].join(', ')}.`);
  }
  return value;
}

/** Pure-Node safe ustar extractor for downloaded frame archives (zero external `tar` dependency). */
function extractTar(tarPath: string, destDir: string): string[] {
  const buf = fs.readFileSync(tarPath);
  fs.mkdirSync(destDir, { recursive: true });
  const rootAbs = path.resolve(destDir);
  const extracted: string[] = [];
  let offset = 0;

  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    // Two zero blocks mark end-of-archive.
    if (header.every((b) => b === 0)) break;

    const readStr = (start: number, len: number): string => {
      const slice = header.subarray(start, start + len);
      const nul = slice.indexOf(0);
      return slice.subarray(0, nul >= 0 ? nul : len).toString('utf8').trim();
    };

    const name = readStr(0, 100);
    const prefix = readStr(345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const sizeOct = readStr(124, 12).replace(/[^0-7]/g, '');
    const size = sizeOct ? parseInt(sizeOct, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 48);

    offset += 512;
    const dataEnd = offset + size;
    if (dataEnd > buf.length) throw new Error(`Truncated tar entry "${fullName}" in ${tarPath}`);

    if ((typeFlag === '0' || typeFlag === '\0') && fullName) {
      const safeName = path.basename(fullName.replace(/\\/g, '/'));
      if (safeName && safeName !== '.' && safeName !== '..') {
        const target = path.resolve(rootAbs, safeName);
        if (!target.startsWith(rootAbs + path.sep)) {
          throw new Error(`Refusing unsafe tar path "${fullName}".`);
        }
        fs.writeFileSync(target, buf.subarray(offset, dataEnd));
        extracted.push(target);
      }
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return extracted;
}

function writeStatusAtomic(statusPath: string, status: RenderJobStatus): void {
  status.updatedAt = new Date().toISOString();
  const tmp = `${statusPath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`;
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`);
  fs.renameSync(tmp, statusPath);
}

function findLocalBlender(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CLANKER_BLENDER_BIN && fs.existsSync(env.CLANKER_BLENDER_BIN)) return env.CLANKER_BLENDER_BIN;
  const candidates = process.platform === 'win32'
    ? ['blender.exe', 'C:\\Program Files\\Blender Foundation\\Blender 5.0\\blender.exe', 'C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe']
    : process.platform === 'darwin'
      ? ['/Applications/Blender.app/Contents/MacOS/Blender', '/opt/homebrew/bin/blender', 'blender']
      : ['/usr/bin/blender', '/usr/local/bin/blender', 'blender'];
  for (const cand of candidates) {
    if (path.isAbsolute(cand)) {
      if (fs.existsSync(cand)) return cand;
    } else {
      const res = spawnSync(cand, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (!res.error && res.status === 0) return cand;
    }
  }
  return null;
}

function parseBlenderVersion(text: string): string | null {
  const m = /Blender\s+(\d+\.\d+\.\d+)/i.exec(text);
  return m ? m[1] : null;
}

/**
 * Probes scene frame range / FPS and packs external textures into a temporary `.blend` copy
 * when local Blender is available (so remote Colab VMs never render pink missing textures).
 */
function prepareBlendScene(
  blendPath: string,
  jobDir: string,
  { noPack = false, deps = {} }: { noPack?: boolean; deps?: RenderDeps } = {},
): SceneProbeResult {
  const syncRun = deps.spawnSyncImpl || spawnSync;
  const blender = deps.blenderBin || findLocalBlender(deps.env);
  const packedPath = path.join(jobDir, 'scene.packed.blend');
  if (!blender) {
    return { blenderVersion: null, frameStart: null, frameEnd: null, fps: null, packedPath: blendPath, packed: false };
  }

  let blenderVersion: string | null = null;
  const ver = syncRun(blender, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (!ver.error && ver.status === 0) blenderVersion = parseBlenderVersion(String(ver.stdout || ''));

  const expr = [
    'import bpy, json',
    's = bpy.context.scene',
    `pack = ${noPack ? 'False' : 'True'}`,
    `out = ${JSON.stringify(packedPath)}`,
    'packed_ok = False',
    'if pack:',
    '  try:',
    '    bpy.ops.file.pack_all()',
    '  except Exception:',
    '    pass',
    '  bpy.ops.wm.save_as_mainfile(filepath=out, copy=True)',
    '  packed_ok = True',
    'fps = float(s.render.fps) / max(1e-6, float(s.render.fps_base or 1.0))',
    'print("CLANKER_SCENE_META " + json.dumps({"frameStart": int(s.frame_start), "frameEnd": int(s.frame_end), "fps": round(fps, 4), "packed": packed_ok}))',
  ].join('\n');

  const res = syncRun(blender, ['-b', blendPath, '--python-expr', expr], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 90_000,
  });
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  const m = /CLANKER_SCENE_META\s+(\{[^\n]+\})/.exec(combined);
  if (m) {
    try {
      const parsed = JSON.parse(m[1]);
      const packed = Boolean(parsed.packed) && fs.existsSync(packedPath);
      return {
        blenderVersion,
        frameStart: Number.isInteger(parsed.frameStart) ? parsed.frameStart : null,
        frameEnd: Number.isInteger(parsed.frameEnd) ? parsed.frameEnd : null,
        fps: Number.isFinite(parsed.fps) && parsed.fps > 0 ? parsed.fps : null,
        packedPath: packed ? packedPath : blendPath,
        packed,
      };
    } catch { /* fallback below */ }
  }
  return { blenderVersion, frameStart: null, frameEnd: null, fps: null, packedPath: blendPath, packed: false };
}

function frameFilename(frame: number): string {
  const neg = frame < 0 ? '-' : '';
  return `frame_${neg}${String(Math.abs(frame)).padStart(4, '0')}.png`;
}

function stitchVideo(
  framesDir: string,
  frames: number[],
  outPath: string,
  fps: number,
  deps: RenderDeps = {},
): void {
  const syncRun = deps.spawnSyncImpl || spawnSync;
  const ffmpeg = deps.ffmpegBin || 'ffmpeg';
  const missing: number[] = [];
  const listLines: string[] = [];
  const dur = (1 / Math.max(1, fps)).toFixed(6);
  for (const f of frames) {
    const file = path.join(framesDir, frameFilename(f));
    if (!fs.existsSync(file)) {
      missing.push(f);
      continue;
    }
    const escaped = file.replace(/\\/g, '/').replace(/'/g, "'\\''");
    listLines.push(`file '${escaped}'`, `duration ${dur}`);
  }
  if (missing.length) {
    throw new Error(`Cannot stitch video: missing ${missing.length} frame(s): ${missing.slice(0, 8).join(', ')}`);
  }
  if (listLines.length >= 2) {
    // Repeat final file line per ffmpeg concat demuxer spec so the last frame holds its duration.
    listLines.push(listLines[listLines.length - 2]);
  }
  const concatFile = path.join(framesDir, 'concat.txt');
  fs.writeFileSync(concatFile, `${listLines.join('\n')}\n`);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });

  const ext = path.extname(outPath).toLowerCase();
  const codecArgs = ext === '.webm'
    ? ['-c:v', 'libvpx-vp9', '-crf', '24', '-b:v', '0', '-pix_fmt', 'yuv420p']
    : ['-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];

  const res = syncRun(
    ffmpeg,
    ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concatFile, '-r', String(fps), ...codecArgs, outPath],
    { encoding: 'utf8', windowsHide: true, timeout: 180_000 },
  );
  if (res.error) throw new Error(`ffmpeg failed to stitch "${outPath}": ${res.error.message}`);
  if (res.status !== 0) throw new Error(`ffmpeg exited ${res.status}: ${(res.stderr || '').trim()}`);
}

function resolveAccountByName(name: string, env: NodeJS.ProcessEnv = process.env): ColabAccount {
  if (name === 'default') return defaultKeyringAccount(env);
  const found = listAccounts(env).find((a: ColabAccount) => a.name === name);
  if (!found) throw new Error(`Colab account "${name}" is not configured.`);
  return found;
}

async function runSingleShard(
  shard: ShardStatus,
  account: ColabAccount,
  spec: RenderJobSpec,
  jobDir: string,
  framesDir: string,
  onProgress: () => void,
  deps: RenderDeps,
): Promise<void> {
  const session = `clanker-${spec.jobId.slice(-6)}-s${shard.id}`;
  const shardDir = path.join(jobDir, `shard-${shard.id}`);
  fs.mkdirSync(shardDir, { recursive: true });
  const workerScript = deps.workerScript || path.join(__dirname, 'blender-worker.py');
  if (!fs.existsSync(workerScript)) throw new Error(`Missing Blender worker script: ${workerScript}`);

  shard.session = session;
  shard.startedAt = new Date().toISOString();
  shard.state = 'provisioning';
  shard.stage = `Allocating ${spec.gpu} GPU on ${account.name}`;
  shard.error = undefined;
  onProgress();

  const colabOpts = { account, colabBin: deps.colabBin, env: deps.env, spawnImpl: deps.spawnImpl };
  const newArgs = ['new', '-s', session, '--gpu', spec.gpu, ...(spec.highMem ? ['--high-mem'] : [])];
  const created = await runColab(newArgs, { ...colabOpts, timeoutMs: 180_000 });
  if (created.code !== 0) {
    throw new Error(`colab new (${account.name}, ${spec.gpu}) failed: ${(created.stderr || created.stdout || `exit ${created.code}`).trim()}`);
  }

  try {
    shard.state = 'uploading';
    shard.stage = 'Uploading .blend scene';
    onProgress();
    const uploaded = await runColab(['upload', '-s', session, spec.packedScene, '/content/scene.blend'], {
      ...colabOpts,
      timeoutMs: 300_000,
    });
    if (uploaded.code !== 0) {
      throw new Error(`colab upload failed: ${(uploaded.stderr || uploaded.stdout || `exit ${uploaded.code}`).trim()}`);
    }

    shard.state = 'rendering';
    shard.stage = 'Starting remote Blender worker';
    shard.completedFrames = 0;
    onProgress();

    const envArgs: string[] = [
      '--env', 'CLANKER_SCENE=/content/scene.blend',
      '--env', `CLANKER_FRAMES=${shard.frames.join(',')}`,
      '--env', `CLANKER_BLENDER_VER=${spec.blenderVersion}`,
      '--env', `CLANKER_ENGINE=${spec.engine}`,
      '--env', 'CLANKER_OUT_TAR=/content/frames.tar',
    ];
    if (spec.samples && spec.samples > 0) envArgs.push('--env', `CLANKER_SAMPLES=${spec.samples}`);
    if (spec.blenderUrl) envArgs.push('--env', `CLANKER_BLENDER_URL=${spec.blenderUrl}`);

    const execRes = await runColab(
      ['exec', '-s', session, '--timeout', '0', ...envArgs, '-f', workerScript],
      {
        ...colabOpts,
        onStdoutLine: (line: string) => {
          const gpuMatch = /^CLANKER_GPU\s+(.+)$/.exec(line);
          if (gpuMatch) {
            shard.gpuDetected = gpuMatch[1].trim();
            onProgress();
            return;
          }
          const stageMatch = /^CLANKER_STAGE\s+(.+)$/.exec(line);
          if (stageMatch) {
            shard.stage = stageMatch[1].trim();
            onProgress();
            return;
          }
          const doneMatch = /^CLANKER_FRAME_DONE\s+(-?\d+)\s+(\d+)\/(\d+)/.exec(line);
          if (doneMatch) {
            shard.completedFrames = Math.max(shard.completedFrames, Number(doneMatch[2]));
            shard.stage = `Rendered frame ${doneMatch[1]} (${doneMatch[2]}/${doneMatch[3]})`;
            onProgress();
          }
        },
      },
    );
    if (execRes.code !== 0) {
      throw new Error(`remote Blender render failed: ${(execRes.stderr || execRes.stdout.slice(-600) || `exit ${execRes.code}`).trim()}`);
    }

    shard.state = 'downloading';
    shard.stage = 'Downloading rendered frames';
    onProgress();
    const localTar = path.join(shardDir, 'frames.tar');
    const dl = await runColab(['download', '-s', session, '/content/frames.tar', localTar], {
      ...colabOpts,
      timeoutMs: 300_000,
    });
    if (dl.code !== 0 || !fs.existsSync(localTar)) {
      throw new Error(`colab download failed: ${(dl.stderr || dl.stdout || `exit ${dl.code}`).trim()}`);
    }

    const files = extractTar(localTar, framesDir);
    if (!files.length) throw new Error('Downloaded frames archive was empty.');
    shard.completedFrames = shard.frames.length;
    shard.state = 'done';
    shard.stage = `Done (${files.length} frames)`;
    shard.finishedAt = new Date().toISOString();
    onProgress();
  } finally {
    // Always stop the VM so a crash or error never burns idle Compute Units.
    await runColab(['stop', '-s', session], { ...colabOpts, timeoutMs: 30_000 }).catch(() => {});
  }
}

function createJob(
  opts: {
    scene: string;
    out: string;
    framesSpec?: string;
    fps?: number;
    gpu?: string;
    highMem?: boolean;
    engine?: 'CYCLES' | 'EEVEE';
    samples?: number | null;
    blenderVersion?: string;
    blenderUrl?: string;
    noPack?: boolean;
    keepFrames?: boolean;
    accounts: ColabAccount[];
  },
  deps: RenderDeps = {},
): { jobDir: string; spec: RenderJobSpec; status: RenderJobStatus } {
  const env = deps.env || process.env;
  const sceneAbs = path.resolve(opts.scene);
  if (!fs.existsSync(sceneAbs)) throw new Error(`Scene file not found: ${sceneAbs}`);
  const outAbs = path.resolve(opts.out);
  const jobId = `render-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
  const jobDir = path.join(jobsRoot(env), jobId);
  const framesDir = path.join(jobDir, 'frames');
  fs.mkdirSync(framesDir, { recursive: true });

  const probed = prepareBlendScene(sceneAbs, jobDir, { noPack: opts.noPack, deps });
  let frames: number[];
  if (opts.framesSpec) {
    frames = parseFrameSpec(opts.framesSpec);
  } else if (probed.frameStart !== null && probed.frameEnd !== null) {
    frames = parseFrameSpec(`${probed.frameStart}-${probed.frameEnd}`);
  } else {
    throw new Error('Could not detect frame range from .blend (local blender not found). Pass --frames <start-end>.');
  }

  const gpu = normalizeGpu(opts.gpu);
  const fps = opts.fps && opts.fps > 0 ? opts.fps : (probed.fps || 24);
  const blenderVersion = opts.blenderVersion || probed.blenderVersion || DEFAULT_BLENDER_VERSION;
  const sharded = shardFrames(frames, opts.accounts.length);
  const usedAccounts = opts.accounts.slice(0, sharded.length);
  const now = new Date().toISOString();

  const spec: RenderJobSpec = {
    jobId,
    createdAt: now,
    scene: sceneAbs,
    packedScene: probed.packedPath,
    out: outAbs,
    isVideo: VIDEO_EXT_RE.test(outAbs),
    frames,
    fps,
    gpu,
    highMem: Boolean(opts.highMem),
    engine: opts.engine || 'CYCLES',
    samples: opts.samples ?? null,
    blenderVersion,
    blenderUrl: opts.blenderUrl || '',
    keepFrames: Boolean(opts.keepFrames),
    accounts: usedAccounts.map((a) => a.name),
  };

  const status: RenderJobStatus = {
    jobId,
    state: 'queued',
    scene: sceneAbs,
    out: outAbs,
    framesDir,
    gpu,
    fps,
    totalFrames: frames.length,
    completedFrames: 0,
    startedAt: now,
    updatedAt: now,
    shards: sharded.map((chunk, i) => ({
      id: i,
      account: usedAccounts[i].name,
      frames: chunk,
      completedFrames: 0,
      state: 'queued',
    })),
  };

  fs.writeFileSync(path.join(jobDir, 'spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  writeStatusAtomic(path.join(jobDir, 'status.json'), status);
  return { jobDir, spec, status };
}

async function executeJob(jobDir: string, deps: RenderDeps = {}): Promise<RenderJobStatus> {
  const env = deps.env || process.env;
  const specPath = path.join(jobDir, 'spec.json');
  const statusPath = path.join(jobDir, 'status.json');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8')) as RenderJobSpec;
  const status = JSON.parse(fs.readFileSync(statusPath, 'utf8')) as RenderJobStatus;
  const framesDir = status.framesDir || path.join(jobDir, 'frames');
  fs.mkdirSync(framesDir, { recursive: true });

  status.state = 'running';
  status.pid = process.pid;
  const syncProgress = () => {
    status.completedFrames = status.shards.reduce((sum, s) => sum + s.completedFrames, 0);
    writeStatusAtomic(statusPath, status);
  };
  syncProgress();

  const healthyAccounts: ColabAccount[] = [];
  const failedShards: ShardStatus[] = [];

  await Promise.all(status.shards.map(async (shard) => {
    const account = resolveAccountByName(shard.account, env);
    try {
      await runSingleShard(shard, account, spec, jobDir, framesDir, syncProgress, deps);
      healthyAccounts.push(account);
    } catch (err: any) {
      shard.state = 'failed';
      shard.error = err?.message || String(err);
      shard.finishedAt = new Date().toISOString();
      failedShards.push(shard);
      syncProgress();
    }
  }));

  // Work-stealing recovery: if some accounts hit quota/capacity while others succeeded,
  // reassign each failed shard once across the accounts that proved healthy.
  if (failedShards.length > 0 && healthyAccounts.length > 0) {
    let cursor = 0;
    const retries = failedShards.map(async (shard) => {
      const donor = healthyAccounts[cursor++ % healthyAccounts.length];
      shard.retriedOn = donor.name;
      shard.completedFrames = 0;
      try {
        await runSingleShard(shard, donor, spec, jobDir, framesDir, syncProgress, deps);
      } catch (err: any) {
        shard.state = 'failed';
        shard.error = `${shard.error || ''} | retry on ${donor.name}: ${err?.message || String(err)}`.trim();
        shard.finishedAt = new Date().toISOString();
        syncProgress();
      }
    });
    await Promise.all(retries);
  }

  const stillFailed = status.shards.filter((s) => s.state !== 'done');
  if (stillFailed.length > 0) {
    status.state = 'failed';
    status.error = `${stillFailed.length}/${status.shards.length} shard(s) failed: ${stillFailed.map((s) => `shard ${s.id} (${s.retriedOn || s.account}): ${s.error}`).join('; ')}`;
    status.finishedAt = new Date().toISOString();
    syncProgress();
    return status;
  }

  try {
    status.state = 'stitching';
    syncProgress();
    if (spec.isVideo) {
      stitchVideo(framesDir, spec.frames, spec.out, spec.fps, deps);
      if (spec.keepFrames) {
        const keepDir = `${spec.out}.frames`;
        fs.mkdirSync(keepDir, { recursive: true });
        for (const f of spec.frames) {
          const name = frameFilename(f);
          fs.copyFileSync(path.join(framesDir, name), path.join(keepDir, name));
        }
      }
    } else {
      fs.mkdirSync(spec.out, { recursive: true });
      for (const f of spec.frames) {
        const name = frameFilename(f);
        fs.copyFileSync(path.join(framesDir, name), path.join(spec.out, name));
      }
    }
    status.state = 'done';
    status.completedFrames = status.totalFrames;
    status.finishedAt = new Date().toISOString();
    syncProgress();
  } catch (err: any) {
    status.state = 'failed';
    status.error = err?.message || String(err);
    status.finishedAt = new Date().toISOString();
    syncProgress();
  }
  return status;
}

function listJobs(env: NodeJS.ProcessEnv = process.env): RenderJobStatus[] {
  const root = jobsRoot(env);
  if (!fs.existsSync(root)) return [];
  const jobs: RenderJobStatus[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(root, entry.name, 'status.json');
    if (!fs.existsSync(file)) continue;
    try {
      jobs.push(JSON.parse(fs.readFileSync(file, 'utf8')) as RenderJobStatus);
    } catch { /* skip unreadable */ }
  }
  return jobs.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}

function readJobStatus(jobId: string, env: NodeJS.ProcessEnv = process.env): RenderJobStatus {
  const file = path.join(jobsRoot(env), jobId, 'status.json');
  if (!fs.existsSync(file)) throw new Error(`Colab job "${jobId}" not found.`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as RenderJobStatus;
}

module.exports = {
  VALID_GPUS,
  DEFAULT_BLENDER_VERSION,
  parseFrameSpec,
  shardFrames,
  normalizeGpu,
  extractTar,
  findLocalBlender,
  parseBlenderVersion,
  prepareBlendScene,
  frameFilename,
  stitchVideo,
  createJob,
  executeJob,
  listJobs,
  readJobStatus,
};
