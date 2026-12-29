'use strict';

// VS Code and Antigravity ship a trimmed libffmpeg: its demuxers are mov (MP4/MOV/M4V), ogg, mp3, wav and flac only, and
// its MP4 audio decoders stop at MP3. So a WebM or MKV fails to open ("DEMUXER_ERROR_COULD_NOT_OPEN"), VP9/HEVC/AV1 inside
// MP4 finds no stream, and an ordinary phone clip (H.264 + AAC) plays without sound. This probes a clip with ffprobe/ffmpeg
// and writes a cached webview-playable MP4 — using a fast persistent 540p/720p scrub proxy tier for large/high-res footage
// so multi-GB 4K camera clips play inline quickly without copying originals or timing out.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');

// What the editor's media stack plays, per container family. Measured in a VS Code 1.147 webview.
const PLAYABLE = {
  mp4: { video: new Set(['h264']), audio: new Set(['mp3']) },
  ogg: { video: new Set(['theora', 'vp8']), audio: new Set(['vorbis', 'opus', 'flac']) },
};
const CONTAINER = { '.mp4': 'mp4', '.m4v': 'mp4', '.mov': 'mp4', '.ogv': 'ogg', '.ogg': 'ogg' };
const PROBE_TIMEOUT_MS = 8000;
const POSTER_TIMEOUT_MS = 10000;
const CONVERT_TIMEOUT_MS = 10 * 60 * 1000;
const PROXY_THRESHOLD_BYTES = 25 * 1024 * 1024; // 25 MiB triggers persistent scrub proxy
const DEFAULT_PROXY_HEIGHT = 540;
const MAX_CONCURRENT_ENCODES = 1;
const MAX_CONCURRENT_POSTERS = 2;
const FFMPEG_ENCODE_THREADS = 2;

function createSemaphore(limit) {
  let active = 0;
  const queue = [];
  return function withSlot(fn) {
    return new Promise((resolve, reject) => {
      const runNext = () => {
        active += 1;
        Promise.resolve().then(fn).then(resolve, reject).finally(() => {
          active -= 1;
          const next = queue.shift();
          if (next) next();
        });
      };
      if (active < limit) runNext();
      else queue.push(runNext);
    });
  };
}

const withEncodeSlot = createSemaphore(MAX_CONCURRENT_ENCODES);
const withPosterSlot = createSemaphore(MAX_CONCURRENT_POSTERS);
const probeCache = new Map();
const pendingPosters = new Map();

function defaultProxyCacheDir() {
  const base = process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
  return path.join(base, 'video-proxies');
}

function parseRationalFps(raw) {
  const str = String(raw || '').trim();
  if (!str || str === '0/0') return 0;
  if (str.includes('/')) {
    const [num, den] = str.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return Number((num / den).toFixed(4));
    return 0;
  }
  const n = Number(str);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(4)) : 0;
}

/** Video and audio codec names from `ffmpeg -i` (stderr), e.g. { video: ['vp8'], audio: ['opus'] }. */
function parseStreams(stderr) {
  const streams = { video: [], audio: [] };
  for (const match of String(stderr || '').matchAll(/Stream #\d+:\d+[^:]*: (Video|Audio): ([\w-]+)/g)) {
    const codec = match[2].toLowerCase();
    // Cover art in an MP4/MP3 shows up as an mjpeg/png "video" stream; it is not a picture track.
    if (match[1] === 'Video' && /^(mjpeg|png|bmp|gif)$/.test(codec)) continue;
    streams[match[1] === 'Video' ? 'video' : 'audio'].push(codec);
  }
  return streams;
}

/** Parses `ffprobe -print_format json -show_format -show_streams` output into a structured media summary. */
function parseFfprobeJson(stdout) {
  let data;
  try { data = JSON.parse(String(stdout || '')); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const rawStreams = Array.isArray(data.streams) ? data.streams : [];
  const video = [];
  const audio = [];
  let primaryVideo = null;
  for (const s of rawStreams) {
    const codec = String(s?.codec_name || '').toLowerCase();
    if (!codec) continue;
    if (s.codec_type === 'video') {
      if (/^(mjpeg|png|bmp|gif)$/.test(codec) || s.disposition?.attached_pic) continue;
      video.push(codec);
      if (!primaryVideo) primaryVideo = s;
    } else if (s.codec_type === 'audio') {
      audio.push(codec);
    }
  }
  const rFps = parseRationalFps(primaryVideo?.r_frame_rate);
  const avgFps = parseRationalFps(primaryVideo?.avg_frame_rate);
  const fps = avgFps || rFps || 0;
  const vfr = Boolean(rFps > 0 && avgFps > 0 && Math.abs(rFps - avgFps) / Math.max(rFps, avgFps) > 0.02);
  const duration = Number(data.format?.duration ?? primaryVideo?.duration ?? 0);
  const bitRate = Number(data.format?.bit_rate ?? 0);
  return {
    video,
    audio,
    width: Number(primaryVideo?.width) || 0,
    height: Number(primaryVideo?.height) || 0,
    fps,
    rFps,
    avgFps,
    vfr,
    duration: Number.isFinite(duration) && duration > 0 ? Number(duration.toFixed(3)) : 0,
    bitRate: Number.isFinite(bitRate) && bitRate > 0 ? bitRate : 0,
    formatName: String(data.format?.format_name || ''),
  };
}

/** What has to change for the editor to play a clip: null when it plays as is, else which tracks to re-encode. */
function conversionPlan(ext, streams, { size = 0, proxy = false, maxHeight = DEFAULT_PROXY_HEIGHT } = {}) {
  if (!streams.video.length && !streams.audio.length) return null; // ffmpeg could not read it either; let the player say so
  const support = PLAYABLE[CONTAINER[String(ext).toLowerCase()]];
  const videoOk = (codec) => PLAYABLE.mp4.video.has(codec);
  const audioOk = (codec) => PLAYABLE.mp4.audio.has(codec);
  const height = Number(streams.height) || 0;
  const wantProxy = Boolean(
    streams.video.length > 0 && (
      proxy === true
      || (proxy !== false && (size >= PROXY_THRESHOLD_BYTES || height > 720))
    ),
  );
  if (!wantProxy
    && support
    && streams.video.every(codec => support.video.has(codec))
    && streams.audio.every(codec => support.audio.has(codec))) return null;
  const scaleHeight = wantProxy ? Math.max(240, Math.min(1080, Number(maxHeight) || DEFAULT_PROXY_HEIGHT)) : 0;
  return {
    copyVideo: !wantProxy && streams.video.length > 0 && streams.video.every(videoOk),
    copyAudio: !wantProxy && streams.audio.length > 0 && streams.audio.every(audioOk),
    hasVideo: streams.video.length > 0,
    hasAudio: streams.audio.length > 0,
    ...(wantProxy ? { proxy: true, maxHeight: scaleHeight } : {}),
  };
}

function ffmpegArgs(input, output, plan) {
  const args = ['-y', '-v', 'error', '-i', input, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn'];
  if (plan.hasVideo) {
    if (plan.copyVideo) {
      args.push('-c:v', 'copy');
    } else if (plan.proxy && plan.maxHeight) {
      // Fast, seekable persistent scrub proxy (540p/720p H.264) with capped threads so the desktop stays responsive.
      args.push(
        '-threads', String(FFMPEG_ENCODE_THREADS),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-vf', `scale=-2:'min(ih,${plan.maxHeight})',scale=trunc(iw/2)*2:trunc(ih/2)*2`,
      );
    } else {
      // Even dimensions for yuv420p; capped threads prevent full-machine stalls on large clips.
      args.push(
        '-threads', String(FFMPEG_ENCODE_THREADS),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      );
    }
  }
  if (plan.hasAudio) {
    args.push(...(plan.copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'libmp3lame', '-b:a', plan.proxy ? '128k' : '192k']));
  }
  args.push('-movflags', '+faststart', '-f', 'mp4', output);
  return args;
}

function probe(file, { ffmpeg, execImpl }) {
  return new Promise<any>((resolve) => {
    execImpl(ffmpeg, ['-hide_banner', '-i', file], { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      // ffmpeg exits 1 without an output file; the stream list is on stderr either way.
      (error, _stdout, stderr) => resolve(error?.code === 'ENOENT' ? null : parseStreams(stderr)));
  });
}

function probeDetailed(file, { ffprobe = 'ffprobe', ffmpeg = 'ffmpeg', execImpl = execFile } = {}) {
  return new Promise((resolve) => {
    execImpl(
      ffprobe,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      async (error, stdout) => {
        if (!error && stdout) {
          const parsed = parseFfprobeJson(stdout);
          if (parsed) { resolve(parsed); return; }
        }
        const basic = await probe(file, { ffmpeg, execImpl });
        resolve(basic ? { ...basic, width: 0, height: 0, fps: 0, rFps: 0, avgFps: 0, vfr: false, duration: 0, bitRate: 0, formatName: '' } : null);
      },
    );
  });
}

function run(ffmpeg, args, spawnImpl, timeoutMs = CONVERT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnImpl(ffmpeg, args, { stdio: 'ignore', windowsHide: true }); } catch { resolve(false); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(false); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

function statKey(file, stat) {
  return `${file}:${stat?.ino || 0}:${stat?.mtimeMs || 0}:${stat?.ctimeMs || 0}:${Number(stat?.size) || 0}`;
}

async function probeCached(file, stat, { ffprobe = 'ffprobe', ffmpeg = 'ffmpeg', execImpl = execFile } = {}) {
  const key = statKey(file, stat);
  if (probeCache.has(key)) return probeCache.get(key);
  const res = await probeDetailed(file, { ffprobe, ffmpeg, execImpl });
  if (res) {
    probeCache.set(key, res);
    if (probeCache.size > 256) probeCache.delete(probeCache.keys().next().value);
  }
  return res;
}

/**
 * Extracts a tiny cached JPEG poster frame (~15 KB, 640px wide) so inline chat video cards never
 * have to transcode 100 MB MP4s or open hardware <video> decoders until the user clicks Play.
 */
async function extractVideoPoster(file, stat, {
  ffmpeg = 'ffmpeg',
  cacheDir = defaultProxyCacheDir(),
  spawnImpl = spawn,
} = {}) {
  const tag = crypto.createHash('sha1').update(`${statKey(file, stat)}:poster640`).digest('hex').slice(0, 16);
  const out = path.join(cacheDir, `${tag}.jpg`);
  try {
    if (fs.statSync(out).size > 0) return out;
  } catch {}
  if (pendingPosters.has(out)) return pendingPosters.get(out);
  const job = withPosterSlot(async () => {
    try {
      if (fs.statSync(out).size > 0) return out;
    } catch {}
    fs.mkdirSync(cacheDir, { recursive: true });
    const partial = `${out}.${process.pid}.part.jpg`;
    const vf = "scale='min(640,iw)':-2";
    let ok = await run(ffmpeg, ['-y', '-v', 'error', '-ss', '0.5', '-i', file, '-frames:v', '1', '-vf', vf, '-q:v', '5', partial], spawnImpl, POSTER_TIMEOUT_MS);
    try {
      if (!ok || fs.statSync(partial).size === 0) {
        ok = await run(ffmpeg, ['-y', '-v', 'error', '-ss', '0', '-i', file, '-frames:v', '1', '-vf', vf, '-q:v', '5', partial], spawnImpl, POSTER_TIMEOUT_MS);
      }
      if (ok && fs.statSync(partial).size > 0) {
        fs.renameSync(partial, out);
        return out;
      }
    } catch {}
    try { fs.rmSync(partial, { force: true }); } catch {}
    return null;
  }).finally(() => pendingPosters.delete(out));
  pendingPosters.set(out, job);
  return job;
}

/** Fast non-blocking inline video preview: cached JPEG poster + cached ffprobe metadata, zero transcoding. */
async function videoPosterPreview(file, stat, {
  ffmpeg = 'ffmpeg',
  ffprobe = 'ffprobe',
  cacheDir = defaultProxyCacheDir(),
  execImpl = execFile,
  spawnImpl = spawn,
} = {}) {
  const [probeInfo, posterPath] = await Promise.all([
    probeCached(file, stat, { ffprobe, ffmpeg, execImpl }),
    extractVideoPoster(file, stat, { ffmpeg, cacheDir, spawnImpl }),
  ]);
  return {
    posterPath,
    probe: probeInfo || null,
    missingFfmpeg: !probeInfo && !posterPath,
  };
}

const pending = new Map();

/**
 * A path the editor's webview can play for `file`: the file itself when it already plays, else a cached MP4 / scrub proxy.
 * Returns { path, converted, proxy?, probe?, missingFfmpeg? }. Never throws; on any failure the original path comes back.
 */
async function playableVideo(file, stat, {
  ffmpeg = 'ffmpeg',
  ffprobe = 'ffprobe',
  cacheDir = defaultProxyCacheDir(),
  proxy = undefined,
  maxHeight = DEFAULT_PROXY_HEIGHT,
  execImpl = execFile,
  spawnImpl = spawn,
} = {}) {
  const ext = path.extname(file).toLowerCase();
  const size = Number(stat?.size) || 0;
  const proxyTag = proxy === true ? `p${maxHeight}` : proxy === false ? 'full' : (size >= PROXY_THRESHOLD_BYTES ? `p${maxHeight}` : 'auto');
  const tag = crypto.createHash('sha1').update(`${file}:${stat.ino || 0}:${stat.mtimeMs}:${stat.ctimeMs || 0}:${size}:${proxyTag}`).digest('hex').slice(0, 16);
  const out = path.join(cacheDir, `${tag}.mp4`);
  try {
    if (fs.statSync(out).size > 0) {
      const cachedProbe = probeCache.get(statKey(file, stat)) || null;
      return { path: out, converted: true, proxy: proxyTag.startsWith('p'), ...(cachedProbe ? { probe: cachedProbe } : {}) };
    }
  } catch {}
  if (pending.has(out)) return pending.get(out);
  const job = (async () => {
    const detailed = await probeCached(file, stat, { ffprobe, ffmpeg, execImpl });
    if (!detailed) return { path: file, converted: false, missingFfmpeg: true };
    const plan = conversionPlan(ext, detailed, { size, proxy, maxHeight });
    if (!plan) return { path: file, converted: false, proxy: false, probe: detailed };
    return withEncodeSlot(async () => {
      try {
        if (fs.statSync(out).size > 0) {
          return { path: out, converted: true, proxy: plan.proxy, probe: detailed };
        }
      } catch {}
      fs.mkdirSync(cacheDir, { recursive: true });
      const partial = `${out}.${process.pid}.part`;
      const ok = await run(ffmpeg, ffmpegArgs(file, partial, plan), spawnImpl);
      try {
        if (ok && fs.statSync(partial).size > 0) {
          fs.renameSync(partial, out);
          return { path: out, converted: true, proxy: plan.proxy, probe: detailed };
        }
      } catch {}
      try { fs.rmSync(partial, { force: true }); } catch {}
      return { path: file, converted: false, proxy: false, probe: detailed };
    });
  })().finally(() => pending.delete(out));
  pending.set(out, job);
  return job;
}

module.exports = {
  playableVideo,
  extractVideoPoster,
  videoPosterPreview,
  parseStreams,
  parseFfprobeJson,
  parseRationalFps,
  probeDetailed,
  conversionPlan,
  ffmpegArgs,
  defaultProxyCacheDir,
  PROXY_THRESHOLD_BYTES,
  DEFAULT_PROXY_HEIGHT,
};
