'use strict';

// `clanker-preview video <inspect|frame|sheet|diff|validate> <file> [options]`
// Pure local ffmpeg/ffprobe visual verification loop for every provider (Claude, Codex, Gemini)
// — zero headless browser overhead, deterministic JSON + PNG outputs for visual QA gates.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { probeDetailed } = require('./video-compat.ts');
const { parseTimecode, formatTimecode } = require('./media-bin.ts');

const EXEC_TIMEOUT_MS = 120_000;

function runFfmpegSync(ffmpeg, args, timeoutMs = EXEC_TIMEOUT_MS) {
  return spawnSync(ffmpeg, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}

function parseLoudnessStderr(stderr) {
  const text = String(stderr || '');
  const iMatch = /\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS\b/i.exec(text);
  const tpMatch = /\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS\b/i.exec(text) || /\bTrue peak[^:\n]*:\s*(-?\d+(?:\.\d+)?)/i.exec(text);
  const lraMatch = /\bLRA:\s*(-?\d+(?:\.\d+)?)\s*LU\b/i.exec(text);
  if (!iMatch && !tpMatch) return null;
  return {
    integratedLufs: iMatch ? Number(iMatch[1]) : null,
    truePeakDb: tpMatch ? Number(tpMatch[1]) : null,
    loudnessRangeLu: lraMatch ? Number(lraMatch[1]) : null,
  };
}

function parseSilenceStderr(stderr) {
  const segments = [];
  let start = null;
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const sm = /silence_start:\s*(\d+(?:\.\d+)?)/.exec(line);
    if (sm) { start = Number(sm[1]); continue; }
    const em = /silence_end:\s*(\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*(\d+(?:\.\d+)?)/.exec(line);
    if (em) {
      const end = Number(em[1]);
      const duration = Number(em[2]);
      segments.push({ start: start ?? Math.max(0, Number((end - duration).toFixed(3))), end, duration });
      start = null;
    }
  }
  return segments;
}

function parseBlackDetectStderr(stderr) {
  const segments = [];
  for (const match of String(stderr || '').matchAll(/black_start:(\d+(?:\.\d+)?)\s+black_end:(\d+(?:\.\d+)?)\s+black_duration:(\d+(?:\.\d+)?)/g)) {
    segments.push({ start: Number(match[1]), end: Number(match[2]), duration: Number(match[3]) });
  }
  return segments;
}

function defaultOutPath(inputFile, suffix) {
  const dir = path.join(os.tmpdir(), 'clanker-video-preview');
  fs.mkdirSync(dir, { recursive: true });
  const stem = path.basename(inputFile, path.extname(inputFile)).replace(/[^a-z0-9._-]+/gi, '-').slice(0, 48) || 'video';
  return path.join(dir, `${stem}-${suffix}.png`);
}

function parseVideoFlags(argv) {
  const pos = [];
  const flags: Record<string, any> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

async function inspectVideo(file, { ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', loudness = false, silence = false, execImpl = execFile } = {}) {
  const stat = fs.statSync(file);
  const probe = await probeDetailed(file, { ffprobe, ffmpeg, execImpl });
  if (!probe) throw new Error('ffprobe/ffmpeg not available or could not read video.');
  const result: Record<string, any> = {
    ok: true,
    file: path.resolve(file),
    size: stat.size,
    probe,
  };
  if (loudness && probe.audio.length) {
    const res = runFfmpegSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
    result.loudness = parseLoudnessStderr(res.stderr);
  }
  if (silence && probe.audio.length) {
    const res = runFfmpegSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-35dB:d=0.5', '-f', 'null', '-']);
    result.silences = parseSilenceStderr(res.stderr);
  }
  return result;
}

function extractVideoFrame(file, { at = 0, out = '', width = 0, ffmpeg = 'ffmpeg' } = {}) {
  const sec = typeof at === 'number' ? at : (parseTimecode(at) ?? 0);
  const target = out ? path.resolve(out) : defaultOutPath(file, `frame-${Math.round(sec * 10)}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const args = ['-y', '-v', 'error', '-ss', String(Math.max(0, sec)), '-i', file, '-frames:v', '1'];
  if (width > 0) args.push('-vf', `scale=${Math.round(width)}:-2`);
  args.push(target);
  const res = runFfmpegSync(ffmpeg, args);
  if (res.status !== 0 || !fs.existsSync(target)) {
    throw new Error(`ffmpeg frame extraction failed: ${(res.stderr || res.error?.message || '').trim()}`);
  }
  return { ok: true, file: path.resolve(file), at: sec, timecode: formatTimecode(sec), out: target };
}

async function renderContactSheet(file, { cols = 4, rows = 3, fps = 0, scenes = false, width = 360, out = '', ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', execImpl = execFile } = {}) {
  const probe = await probeDetailed(file, { ffprobe, ffmpeg, execImpl });
  const totalSlots = Math.max(1, Math.min(36, Math.round(cols) * Math.round(rows)));
  const duration = probe?.duration || 10;
  const target = out ? path.resolve(out) : defaultOutPath(file, `sheet-${cols}x${rows}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const sampleFps = fps > 0 ? fps : Number(Math.max(0.05, totalSlots / Math.max(1, duration)).toFixed(4));
  const selectExpr = scenes
    ? `select='gt(scene,0.3)+eq(n,0)'`
    : `fps=${sampleFps}`;
  const vf = `${selectExpr},scale=${Math.max(160, Math.round(width))}:-2,tile=${cols}x${rows}:padding=6:margin=6:color=0x16181d`;
  const res = runFfmpegSync(ffmpeg, ['-y', '-v', 'error', '-i', file, '-vf', vf, '-frames:v', '1', target]);
  if (res.status !== 0 || !fs.existsSync(target)) {
    throw new Error(`ffmpeg contact sheet failed: ${(res.stderr || res.error?.message || '').trim()}`);
  }
  return { ok: true, file: path.resolve(file), cols, rows, duration, scenes: Boolean(scenes), out: target };
}

async function renderDiffStrip(beforeFile, afterFile, { samples = 4, at = '', width = 420, out = '', ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', execImpl = execFile } = {}) {
  const [pA, pB] = await Promise.all([
    probeDetailed(beforeFile, { ffprobe, ffmpeg, execImpl }),
    probeDetailed(afterFile, { ffprobe, ffmpeg, execImpl }),
  ]);
  const maxDur = Math.max(0.5, Math.min(pA?.duration || 10, pB?.duration || 10));
  let times = [];
  if (at) {
    times = String(at).split(',').map((s) => parseTimecode(s)).filter((n) => n !== null);
  }
  if (!times.length) {
    const count = Math.max(1, Math.min(8, Math.round(samples) || 4));
    for (let i = 0; i < count; i++) times.push(Number((((i + 0.5) / count) * maxDur).toFixed(2)));
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-vdiff-'));
  const target = out ? path.resolve(out) : defaultOutPath(afterFile, `diff-${times.length}x`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    const pairFiles = [];
    const w = Math.max(180, Math.round(width));
    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      const fA = path.join(tmpDir, `a-${i}.png`);
      const fB = path.join(tmpDir, `b-${i}.png`);
      const pair = path.join(tmpDir, `pair-${i}.png`);
      extractVideoFrame(beforeFile, { at: t, out: fA, width: w, ffmpeg });
      extractVideoFrame(afterFile, { at: t, out: fB, width: w, ffmpeg });
      const res = runFfmpegSync(ffmpeg, [
        '-y', '-v', 'error', '-i', fA, '-i', fB,
        '-filter_complex', `[0:v]scale=${w}:-2[a];[1:v]scale=${w}:-2[b];[a][b]hstack=inputs=2`,
        pair,
      ]);
      if (res.status === 0 && fs.existsSync(pair)) pairFiles.push(pair);
    }
    if (!pairFiles.length) throw new Error('Could not generate any A/B frame pairs.');
    if (pairFiles.length === 1) {
      fs.copyFileSync(pairFiles[0], target);
    } else {
      const args = ['-y', '-v', 'error'];
      for (const pf of pairFiles) args.push('-i', pf);
      args.push('-filter_complex', `${pairFiles.map((_, i) => `[${i}:v]`).join('')}vstack=inputs=${pairFiles.length}`, target);
      const res = runFfmpegSync(ffmpeg, args);
      if (res.status !== 0 || !fs.existsSync(target)) {
        throw new Error(`ffmpeg diff stack failed: ${(res.stderr || '').trim()}`);
      }
    }
    return { ok: true, before: path.resolve(beforeFile), after: path.resolve(afterFile), times, out: target };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function validateVideo(file, {
  expectDuration = 0,
  tolerance = 2,
  maxBlack = 1.5,
  targetLufs = null,
  lufsTolerance = 2.5,
  ffmpeg = 'ffmpeg',
  ffprobe = 'ffprobe',
  execImpl = execFile,
} = {}) {
  const probe = await probeDetailed(file, { ffprobe, ffmpeg, execImpl });
  if (!probe) throw new Error('ffprobe/ffmpeg not available or could not read video.');
  const checks = [];
  checks.push({ name: 'has-video-stream', ok: probe.video.length > 0, detail: probe.video.join(', ') || 'none' });
  if (expectDuration > 0) {
    const delta = Math.abs((probe.duration || 0) - expectDuration);
    checks.push({
      name: 'duration',
      ok: delta <= tolerance,
      detail: `${probe.duration}s (expected ${expectDuration}s ± ${tolerance}s)`,
    });
  }
  const blackRes = runFfmpegSync(ffmpeg, ['-hide_banner', '-i', file, '-vf', `blackdetect=d=${Math.max(0.2, maxBlack)}:pix_th=0.10`, '-an', '-f', 'null', '-']);
  const blackSegments = parseBlackDetectStderr(blackRes.stderr);
  checks.push({
    name: 'no-long-black-frames',
    ok: blackSegments.length === 0,
    detail: blackSegments.length ? `${blackSegments.length} black segment(s) >= ${maxBlack}s` : 'clean',
  });
  let loudness = null;
  if (probe.audio.length && targetLufs !== null && Number.isFinite(Number(targetLufs))) {
    const lRes = runFfmpegSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
    loudness = parseLoudnessStderr(lRes.stderr);
    const lufsOk = loudness?.integratedLufs !== null && Math.abs(loudness.integratedLufs - Number(targetLufs)) <= lufsTolerance;
    checks.push({
      name: 'loudness',
      ok: Boolean(lufsOk),
      detail: loudness?.integratedLufs !== null ? `${loudness.integratedLufs} LUFS (target ${targetLufs} ± ${lufsTolerance})` : 'unmeasured',
    });
  }
  const ok = checks.every((c) => c.ok);
  return { ok, file: path.resolve(file), probe, checks, blackSegments, loudness };
}

async function runVideoCli(argv, { stdout = process.stdout, stderr = process.stderr, ffmpeg = 'ffmpeg', ffprobe = 'ffprobe' } = {}) {
  const { pos, flags } = parseVideoFlags(argv);
  const [sub = 'help', file = '', file2 = ''] = pos;
  const print = (obj) => stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  if (!sub || sub === 'help' || flags.help) {
    print({
      ok: true,
      usage: [
        'clanker-preview video inspect <file> [--loudness] [--silence] [--json]',
        'clanker-preview video frame <file> --at <sec|MM:SS.s> [--width 960] [--out <png>]',
        'clanker-preview video sheet <file> [--cols 4 --rows 3|--fps 0.5|--scenes] [--width 360] [--out <png>]',
        'clanker-preview video diff <before> <after> [--samples 4|--at 2,6,12] [--width 420] [--out <png>]',
        'clanker-preview video validate <file> [--expect-duration 30 --tolerance 2] [--max-black 1.5] [--target-lufs -14] [--json]',
      ],
    });
    return 0;
  }
  try {
    if (!file || !fs.existsSync(file)) {
      stderr.write(`clanker-preview video: file not found: ${file || '(missing)'}\n`);
      return 2;
    }
    if (sub === 'inspect') {
      const res = await inspectVideo(file, { ffmpeg, ffprobe, loudness: Boolean(flags.loudness), silence: Boolean(flags.silence) });
      print(res);
      return 0;
    }
    if (sub === 'frame') {
      const res = extractVideoFrame(file, { at: flags.at ?? 0, out: flags.out || '', width: Number(flags.width) || 0, ffmpeg });
      print(res);
      return 0;
    }
    if (sub === 'sheet') {
      const res = await renderContactSheet(file, {
        cols: Number(flags.cols) || 4,
        rows: Number(flags.rows) || 3,
        fps: Number(flags.fps) || 0,
        scenes: Boolean(flags.scenes),
        width: Number(flags.width) || 360,
        out: flags.out || '',
        ffmpeg,
        ffprobe,
      });
      print(res);
      return 0;
    }
    if (sub === 'diff') {
      if (!file2 || !fs.existsSync(file2)) {
        stderr.write(`clanker-preview video diff: second file not found: ${file2 || '(missing)'}\n`);
        return 2;
      }
      const res = await renderDiffStrip(file, file2, {
        samples: Number(flags.samples) || 4,
        at: flags.at || '',
        width: Number(flags.width) || 420,
        out: flags.out || '',
        ffmpeg,
        ffprobe,
      });
      print(res);
      return 0;
    }
    if (sub === 'validate') {
      const res = await validateVideo(file, {
        expectDuration: Number(flags['expect-duration']) || 0,
        tolerance: Number(flags.tolerance) || 2,
        maxBlack: Number(flags['max-black']) || 1.5,
        targetLufs: flags['target-lufs'] !== undefined ? Number(flags['target-lufs']) : null,
        lufsTolerance: Number(flags['lufs-tolerance']) || 2.5,
        ffmpeg,
        ffprobe,
      });
      print(res);
      return res.ok ? 0 : 1;
    }
    stderr.write(`Unknown video subcommand "${sub}". Run "clanker-preview video help".\n`);
    return 2;
  } catch (error) {
    stderr.write(`clanker-preview video ${sub}: ${error?.message || error}\n`);
    return 1;
  }
}

module.exports = {
  runVideoCli,
  inspectVideo,
  extractVideoFrame,
  renderContactSheet,
  renderDiffStrip,
  validateVideo,
  parseLoudnessStderr,
  parseSilenceStderr,
  parseBlackDetectStderr,
};
