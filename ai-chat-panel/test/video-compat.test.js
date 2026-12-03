'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseStreams, conversionPlan, ffmpegArgs } = require('../lib/video-compat.js');

const probe = (lines) => `Input #0, matroska,webm, from 'x':\n${lines.join('\n')}\n`;

test('parseStreams reads video and audio codecs and skips cover art', () => {
  const streams = parseStreams(probe([
    '  Stream #0:0(eng): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080',
    '  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo',
    '  Stream #0:2: Video: mjpeg (Baseline), yuvj420p, 600x600 (attached pic)',
  ]));
  assert.deepEqual(streams, { video: ['h264'], audio: ['aac'] });
});

test('conversionPlan: WebM always converts; VP8 is re-encoded', () => {
  const plan = conversionPlan('.webm', { video: ['vp8'], audio: [] });
  assert.deepEqual(plan, { copyVideo: false, copyAudio: false, hasVideo: true, hasAudio: false });
});

test('conversionPlan: H.264 + AAC in MP4 keeps the picture and re-encodes sound (the editor plays AAC silently)', () => {
  assert.deepEqual(conversionPlan('.mp4', { video: ['h264'], audio: ['aac'] }), { copyVideo: true, copyAudio: false, hasVideo: true, hasAudio: true });
});

test('conversionPlan: clips the editor already plays are served as is', () => {
  assert.equal(conversionPlan('.mp4', { video: ['h264'], audio: ['mp3'] }), null);
  assert.equal(conversionPlan('.MOV', { video: ['h264'], audio: [] }), null);
  assert.equal(conversionPlan('.ogv', { video: ['theora'], audio: ['vorbis'] }), null);
  assert.equal(conversionPlan('.webm', { video: [], audio: [] }), null, 'unreadable: leave it to the player');
});

test('conversionPlan: HEVC, VP9 or AV1 in MP4 is re-encoded', () => {
  for (const codec of ['hevc', 'vp9', 'av1']) assert.equal(conversionPlan('.mp4', { video: [codec], audio: ['mp3'] }).copyVideo, false);
});

test('ffmpegArgs copies H.264 and writes a fast-start MP4', () => {
  const args = ffmpegArgs('in.mkv', 'out.part', { copyVideo: true, copyAudio: false, hasVideo: true, hasAudio: true });
  assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2), ['-c:v', 'copy']);
  assert.ok(args.includes('libmp3lame'));
  assert.deepEqual(args.slice(-5), ['-movflags', '+faststart', '-f', 'mp4', 'out.part']);
});
