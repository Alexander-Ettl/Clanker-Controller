'use strict';

// VS Code and Antigravity ship a trimmed libffmpeg: its demuxers are mov (MP4/MOV/M4V), ogg, mp3, wav and flac only, and
// its MP4 audio decoders stop at MP3. So a WebM or MKV fails to open ("DEMUXER_ERROR_COULD_NOT_OPEN"), VP9/HEVC/AV1 inside
// MP4 finds no stream, and an ordinary phone clip (H.264 + AAC) plays without sound. This probes a clip with ffmpeg and, when
// the webview cannot play it as is, writes a cached MP4 it can: H.264 copied when it already is H.264, MP3 audio.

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
const CONVERT_TIMEOUT_MS = 5 * 60 * 1000;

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

/** What has to change for the editor to play a clip: null when it plays as is, else which tracks to re-encode. */
function conversionPlan(ext, streams) {
  if (!streams.video.length && !streams.audio.length) return null; // ffmpeg could not read it either; let the player say so
  const support = PLAYABLE[CONTAINER[String(ext).toLowerCase()]];
  const videoOk = (codec) => PLAYABLE.mp4.video.has(codec);
  const audioOk = (codec) => PLAYABLE.mp4.audio.has(codec);
  if (support
    && streams.video.every(codec => support.video.has(codec))
    && streams.audio.every(codec => support.audio.has(codec))) return null;
  return {
    copyVideo: streams.video.length > 0 && streams.video.every(videoOk),
    copyAudio: streams.audio.length > 0 && streams.audio.every(audioOk),
    hasVideo: streams.video.length > 0,
    hasAudio: streams.audio.length > 0,
  };
}

function ffmpegArgs(input, output, plan) {
  const args = ['-y', '-v', 'error', '-i', input, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn'];
  if (plan.hasVideo) {
    args.push(...(plan.copyVideo ? ['-c:v', 'copy']
      // Even dimensions for yuv420p; veryfast keeps a minute of 1080p to a few seconds.
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2']));
  }
  if (plan.hasAudio) args.push(...(plan.copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'libmp3lame', '-b:a', '192k']));
  args.push('-movflags', '+faststart', '-f', 'mp4', output);
  return args;
}

function probe(file, { ffmpeg, execImpl }) {
  return new Promise((resolve) => {
    execImpl(ffmpeg, ['-hide_banner', '-i', file], { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      // ffmpeg exits 1 without an output file; the stream list is on stderr either way.
      (error, _stdout, stderr) => resolve(error?.code === 'ENOENT' ? null : parseStreams(stderr)));
  });
}

function run(ffmpeg, args, spawnImpl) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnImpl(ffmpeg, args, { stdio: 'ignore', windowsHide: true }); } catch { resolve(false); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve(false); }, CONVERT_TIMEOUT_MS);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

const pending = new Map();

/**
 * A path the editor's webview can play for `file`: the file itself when it already plays, else a cached MP4.
 * Returns { path, converted, missingFfmpeg? }. Never throws; on any failure the original path comes back.
 */
async function playableVideo(file, stat, { ffmpeg = 'ffmpeg', cacheDir = path.join(os.tmpdir(), 'clanker-video-cache'), execImpl = execFile, spawnImpl = spawn } = {}) {
  const ext = path.extname(file).toLowerCase();
  const tag = crypto.createHash('sha1').update(`${file}:${stat.mtimeMs}:${stat.size}`).digest('hex').slice(0, 16);
  const out = path.join(cacheDir, `${tag}.mp4`);
  try { if (fs.statSync(out).size > 0) return { path: out, converted: true }; } catch {}
  if (pending.has(out)) return pending.get(out);
  const job = (async () => {
    const streams = await probe(file, { ffmpeg, execImpl });
    if (!streams) return { path: file, converted: false, missingFfmpeg: true };
    const plan = conversionPlan(ext, streams);
    if (!plan) return { path: file, converted: false };
    fs.mkdirSync(cacheDir, { recursive: true });
    const partial = `${out}.${process.pid}.part`;
    const ok = await run(ffmpeg, ffmpegArgs(file, partial, plan), spawnImpl);
    try {
      if (ok && fs.statSync(partial).size > 0) { fs.renameSync(partial, out); return { path: out, converted: true }; }
    } catch {}
    try { fs.rmSync(partial, { force: true }); } catch {}
    return { path: file, converted: false };
  })().finally(() => pending.delete(out));
  pending.set(out, job);
  return job;
}

module.exports = { playableVideo, parseStreams, conversionPlan, ffmpegArgs };
