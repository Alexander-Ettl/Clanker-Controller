'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const videoCompat = require('../lib/video-compat.js');
const mediaBin = require('../lib/media-bin.js');
const otioSummary = require('../lib/otio-summary.js');
const markup = require('../lib/markup.js');
const livePreview = require('../lib/live-preview.js');
const composerMentions = require('../media/composer-mentions.js');
const videoRoutines = require('../lib/video-routines.js');
const routineParser = require('../lib/routine-parser.js');
const { RoutineRunner } = require('../lib/routine-runner.js');
const videoPresets = require('../lib/video-presets.js');
const videoCli = require('../lib/video-cli.js');

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

test('video-compat: parseFfprobeJson detects VFR, fps, resolution, and proxy conversionPlan', () => {
  const sample = JSON.stringify({
    format: { duration: '42.5', size: String(45 * 1048576), format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 3840, height: 2160, r_frame_rate: '60000/1001', avg_frame_rate: '54000/1001' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  });
  const parsed = videoCompat.parseFfprobeJson(sample);
  assert.deepEqual(parsed.video, ['h264']);
  assert.deepEqual(parsed.audio, ['aac']);
  assert.equal(parsed.width, 3840);
  assert.equal(parsed.height, 2160);
  assert.equal(parsed.vfr, true);
  assert.ok(Math.abs(parsed.fps - 53.95) < 0.1);

  const plan = videoCompat.conversionPlan('.mp4', parsed, { size: 45 * 1048576, proxy: 'auto' });
  assert.ok(plan);
  assert.equal(plan.proxy, true);
  assert.equal(plan.maxHeight, videoCompat.DEFAULT_PROXY_HEIGHT);

  const args = videoCompat.ffmpegArgs('/tmp/huge.mp4', '/tmp/out.mp4', plan);
  assert.ok(args.includes('-vf'));
  assert.ok(args.some((a) => a.includes(`min(ih,${videoCompat.DEFAULT_PROXY_HEIGHT})`)));

  const smallCfr = videoCompat.parseFfprobeJson(JSON.stringify({
    format: { duration: '5.0', size: String(2 * 1048576) },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, r_frame_rate: '30/1', avg_frame_rate: '30/1' },
      { codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2 },
    ],
  }));
  assert.equal(smallCfr.vfr, false);
  const smallPlan = videoCompat.conversionPlan('.mp4', smallCfr, { size: 2 * 1048576, proxy: 'auto' });
  assert.equal(smallPlan, null);
});

test('media-bin: reference-only registration copies zero raw bytes and resolves clips & VIDEO_HARNESS.md', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-media-bin-'));
  try {
    const rawDir = path.join(tmp, 'footage');
    fs.mkdirSync(rawDir, { recursive: true });
    const fakeClip = path.join(rawDir, 'A001_interview.mkv');
    fs.writeFileSync(fakeClip, Buffer.alloc(4096, 7));

    const binDir = path.join(tmp, 'bins');
    const store = new mediaBin.MediaBinStore({
      storageDir: binDir,
      probeImpl: async () => ({ width: 1920, height: 1080, fps: 29.97, duration: 125.4, vfr: false, video: ['h264'], audio: ['aac'] }),
    });
    const { added, clips } = await store.add('proj-video', [fakeClip]);
    assert.equal(added.length, 1);
    assert.equal(clips.length, 1);
    assert.equal(clips[0].path, fakeClip);
    assert.equal(clips[0].kind, 'video');
    assert.equal(store.mediaRootFor('proj-video'), rawDir);

    // Ensure no raw video copy exists inside binDir (only small JSON manifest)
    const filesInBin = fs.readdirSync(binDir);
    assert.ok(filesInBin.every((f) => f.endsWith('.json')));
    assert.ok(store.get('proj-video', clips[0].id));
    assert.ok(store.get('proj-video', 'A001_interview.mkv'));

    // Timecode round-trip
    assert.equal(mediaBin.formatTimecode(72.5), '01:12.5');
    assert.equal(mediaBin.parseTimecode('01:12.5'), 72.5);
    assert.equal(mediaBin.parseTimecode('00:01:02.25'), 62.25);

    // Starter VIDEO_HARNESS.md
    const ws = path.join(tmp, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    const written = videoPresets.writeStarterVideoHarness(ws, { projectName: 'Demo Launch' });
    assert.equal(written.created, true);
    const read = mediaBin.readVideoHarnessDoc(ws);
    assert.ok(read && read.text.includes('Demo Launch'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('otio-summary: parses tracks, clips, missing media, and prerendered effect warnings', () => {
  const sampleOtio = JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    name: 'Launch_Cut_v3',
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      children: [
        {
          OTIO_SCHEMA: 'Track.1',
          name: 'V1 Main',
          kind: 'Video',
          children: [
            {
              OTIO_SCHEMA: 'Clip.1',
              name: 'Hook_Take2',
              source_range: { duration: { value: 90, rate: 30 } },
              media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///nonexistent/hook.mp4' },
              effects: [{ OTIO_SCHEMA: 'Effect.1', name: 'Remotion Prerendered Glow' }],
            },
            {
              OTIO_SCHEMA: 'Gap.1',
              source_range: { duration: { value: 15, rate: 30 } },
            },
            {
              OTIO_SCHEMA: 'Clip.1',
              name: 'Product_Demo',
              source_range: { duration: { value: 150, rate: 30 } },
              media_reference: { OTIO_SCHEMA: 'MissingReference.1' },
            },
          ],
        },
        {
          OTIO_SCHEMA: 'Track.1',
          name: 'A1 Voice',
          kind: 'Audio',
          children: [
            {
              OTIO_SCHEMA: 'Clip.1',
              name: 'VO_Master.wav',
              source_range: { duration: { value: 240, rate: 30 } },
              media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///nonexistent/vo.wav' },
            },
          ],
        },
      ],
    },
  });
  const summary = otioSummary.summarizeOtioText(sampleOtio, { filePath: path.join(os.tmpdir(), 'test.otio') });
  assert.equal(summary.ok, true);
  assert.equal(summary.name, 'Launch_Cut_v3');
  assert.equal(summary.fps, 30);
  assert.equal(summary.tracks.length, 2);
  assert.equal(summary.clipCount, 3);
  assert.ok(Math.abs(summary.durationSec - 8.5) < 0.05);
  assert.ok(summary.missingMedia.length >= 1);
  assert.ok(summary.bakedEffects.length >= 1);
});

test('markup: cleanVideo and markupPrompt format video frame annotations accurately', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-video-markup-'));
  try {
    const outPng = path.join(tmp, 'annotated-frame.png');
    fs.writeFileSync(outPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const clean = markup.writeMarkup(outPng, '/raw/demo.mp4', {
      width: 1280,
      height: 720,
      items: [
        { kind: 'arrow', color: '#ff3b30', size: 6, points: [[200, 200], [500, 400]] },
        { kind: 'text', color: '#ff3b30', size: 20, x: 510, y: 400, text: 'Trim lower-third' },
      ],
      video: { clipPath: '/raw/demo.mp4', clipName: 'demo.mp4', timecode: '0:12.4', timeSec: 12.4, frame: 372, fps: 30, range: '[0:10.0–0:15.0]' },
    });
    assert.ok(clean && clean.video);
    assert.equal(clean.video.frame, 372);
    const prompt = markup.markupPrompt(outPng);
    assert.ok(prompt.includes('Video frame markup:'));
    assert.ok(prompt.includes('frame 372'));
    assert.ok(prompt.includes('30 fps'));
    assert.ok(prompt.includes('[0:10.0–0:15.0]'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('live-preview: auto-opens Remotion Studio, HyperFrames Studio, and AgentCut loopback servers', () => {
  const rem = livePreview.detectLivePreview({
    name: 'bash',
    command: 'npx remotion studio',
    output: 'Remotion Studio running at http://localhost:3000',
  });
  assert.ok(rem);
  assert.equal(rem.kind, 'video-studio');
  assert.equal(rem.autoOpen, true);
  assert.ok(rem.title.includes('Remotion Studio'));

  const hf = livePreview.detectLivePreview({
    name: 'bash',
    command: 'npx hyperframes studio',
    output: 'HyperFrames Studio listening on http://127.0.0.1:4173',
  });
  assert.ok(hf);
  assert.equal(hf.kind, 'video-studio');
  assert.equal(hf.autoOpen, true);
  assert.ok(hf.title.includes('HyperFrames Studio'));
});

test('composer-mentions: builds @clip, @tc, @shot, and VIDEO_HARNESS.md directives', () => {
  const prefix = composerMentions.buildMentionDirectives({
    text: 'Tighten @clip:a001 at @tc:00:12.4-00:18.0 for @shot:s02',
    resolvedClips: [{ id: 'a001', name: 'A001.mov', path: '/media/A001.mov', probe: { width: 1920, height: 1080, fps: 24, duration: 95, vfr: false } }],
    resolvedTimecodes: ['00:12.4-00:18.0'],
    resolvedShots: [{ id: 's02', clipName: 'A001.mov', start: 12.4, end: 18.0, label: 'Hero reveal' }],
    videoHarness: { name: 'VIDEO_HARNESS.md', text: '# Video Harness\nUse 16:9 1080p.' },
  });
  assert.ok(prefix.includes('REFERENCED MEDIA BIN CLIPS'));
  assert.ok(prefix.includes('/media/A001.mov'));
  assert.ok(prefix.includes('00:12.4-00:18.0'));
  assert.ok(prefix.includes('s02'));
  assert.ok(prefix.includes('VIDEO_HARNESS.md'));
});

test('video-routines: all 3 built-in Markdown templates parse cleanly and RoutineRunner injects CLANKER_MEDIA_DIR', () => {
  assert.equal(videoRoutines.VIDEO_ROUTINE_TEMPLATES.length, 3);
  for (const tpl of videoRoutines.VIDEO_ROUTINE_TEMPLATES) {
    const parsed = routineParser.parseRoutineMarkdown(tpl.markdown, tpl.filename);
    assert.equal(parsed.errors.length, 0, `${tpl.id} parsed with errors: ${JSON.stringify(parsed.errors)}`);
    assert.ok(parsed.routine.steps.length >= 3, `${tpl.id} has steps`);
  }

  const runner = new RoutineRunner({
    sessionDir: os.tmpdir(),
    hostAdapter: {
      runTurn: async () => ({ ok: true }),
      getMediaBinEnv: () => ({
        CLANKER_MEDIA_DIR: '/mnt/footage/raw',
        CLANKER_MEDIA_MANIFEST: '/tmp/media-bin.json',
      }),
    },
  });
  const env = runner.buildEnv(
    { runId: 'run-1', projectId: 'proj-1', workspaceDir: '/ws', routine: { defaults: {} } },
    { id: 'cut' },
    { id: 'cut', branch: 'clanker/cut' },
    '/ws',
  );
  assert.equal(env.CLANKER_MEDIA_DIR, '/mnt/footage/raw');
  assert.equal(env.CLANKER_MEDIA_MANIFEST, '/tmp/media-bin.json');
});

test('video-cli: end-to-end inspect, frame, sheet, diff, and validate on a real synthetic MP4', { skip: !hasFfmpeg() }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-video-cli-'));
  try {
    const clipA = path.join(tmp, 'clip-a.mp4');
    const clipB = path.join(tmp, 'clip-b.mp4');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clipA,
    ], { windowsHide: true });
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clipB,
    ], { windowsHide: true });

    const info = await videoCli.inspectVideo(clipA);
    assert.equal(info.ok, true);
    assert.equal(info.probe.width, 320);
    assert.equal(info.probe.height, 180);
    assert.ok(info.probe.duration >= 1.8 && info.probe.duration <= 2.3);

    const frameOut = path.join(tmp, 'frame.png');
    const frameRes = videoCli.extractVideoFrame(clipA, { at: '0.5', out: frameOut });
    assert.equal(fs.existsSync(frameRes.out), true);
    assert.ok(fs.statSync(frameRes.out).size > 500);

    const sheetOut = path.join(tmp, 'sheet.png');
    const sheetRes = await videoCli.renderContactSheet(clipA, { cols: 2, rows: 2, width: 160, out: sheetOut });
    assert.equal(fs.existsSync(sheetRes.out), true);
    assert.ok(fs.statSync(sheetRes.out).size > 500);

    const diffOut = path.join(tmp, 'diff.png');
    const diffRes = await videoCli.renderDiffStrip(clipA, clipB, { at: '0.5', out: diffOut });
    assert.equal(fs.existsSync(diffRes.out), true);
    assert.ok(fs.statSync(diffRes.out).size > 500);

    const val = await videoCli.validateVideo(clipA, { maxBlack: 1.5, targetLufs: -14 });
    assert.equal(typeof val.ok, 'boolean');
    assert.equal(val.probe.duration >= 1.8, true);
    assert.ok(Array.isArray(val.checks) && val.checks.length >= 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
