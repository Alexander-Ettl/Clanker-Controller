'use strict';

// lib/voice-capture.js: microphone listing and ffmpeg recording on Windows (dshow), Linux (pulse) and macOS, against fake processes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// P16-L: fake ffmpeg -- `-list_devices` prints the given devices; a recording
// either exits at once (missing device), keeps running, or dies mid-recording.
function fakeFfmpeg({ devices, recording, audioAfterMs = 30 }) {
  const { EventEmitter } = require('node:events');
  const spawned = [];
  const spawnImpl = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stdin = { write() {}, end() { if (proc.exitCode === null) setTimeout(() => { proc.exitCode = 0; proc.emit('exit', 0); proc.emit('close', 0); }, 5); }, on() {} };
    proc.exitCode = null; proc.signalCode = null; proc.kill = () => { proc.exitCode = 1; proc.emit('close', 1); };
    spawned.push(args);
    if (args.includes('-list_devices')) {
      setTimeout(() => { proc.stderr.emit('data', Buffer.from(devices.map((d) => `[in#0] "${d}" (audio)\n[in#0] "Cam" (video)\n`).join(''))); proc.emit('close', 1); }, 1);
      return proc;
    }
    const device = args[args.indexOf('-i') + 1].slice('audio='.length);
    const wav = (args.find((a) => typeof a === 'string' && a.endsWith('.wav')) || args[args.length - 1]).replace('%03d', '000'); // the segment pattern's first file
    if (!devices.includes(device) || recording === 'exit-now') {
      setTimeout(() => { proc.stderr.emit('data', Buffer.from(`Could not find audio only device with name [${device}]\n`)); proc.exitCode = 1; proc.emit('exit', 1); proc.emit('close', 1); }, 20);
    } else {
      fs.writeFileSync(wav, Buffer.alloc(2000));
      if (audioAfterMs !== null) setTimeout(() => proc.stdout.emit('data', Buffer.alloc(3200)), audioAfterMs); // the first PCM: the device is really open
      if (recording === 'crash') setTimeout(() => { proc.exitCode = 1; proc.emit('exit', 1); proc.emit('close', 1); }, (audioAfterMs ?? 0) + 60);
    }
    return proc;
  };
  return { spawnImpl, spawned };
}

// A fake `pactl` + `ffmpeg` pair for the Linux path. `state.sources` and `state.defaultSource` can change between recordings.
function fakePulse(state, { stuck = false, stuckOnStop = false, failDevices = [], killed = [] } = {}) {
  const { EventEmitter } = require('node:events');
  const spawned = [];
  const spawnImpl = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter(); proc.stdout = new EventEmitter();
    proc.stdin = { write() {}, end() { if (!stuck && !stuckOnStop && proc.exitCode === null) setTimeout(() => { proc.exitCode = 0; proc.emit('close', 0); }, 5); }, on() {} };
    proc.exitCode = null; proc.signalCode = null;
    proc.kill = (signal = 'SIGTERM') => { killed.push(signal); if ((stuck || stuckOnStop) && signal !== 'SIGKILL') return; proc.exitCode = 1; proc.emit('close', 1); };
    spawned.push({ cmd, args });
    if (cmd === 'pactl') {
      const out = args[0] === 'get-default-source' ? `${state.defaultSource}\n` : JSON.stringify(state.sources);
      setTimeout(() => { proc.stdout.emit('data', Buffer.from(out)); proc.emit('close', 0); }, 1);
      return proc;
    }
    const inputDevice = args[args.indexOf('-i') + 1];
    fs.writeFileSync(args.find((a) => typeof a === 'string' && a.endsWith('.wav')).replace('%03d', '000'), Buffer.alloc(2000));
    if (!stuck && !failDevices.includes(inputDevice)) setTimeout(() => proc.stdout.emit('data', Buffer.alloc(3200)), 10);
    return proc;
  };
  return { spawnImpl, spawned };
}

test('P16-L: parseDshowAudioDevices keeps audio devices only', () => {
  const { parseDshowAudioDevices } = require('../lib/voice-capture.js');
  assert.deepEqual(parseDshowAudioDevices('[in#0] "Anker" (video)\n[in#0] "Microphone (Anker PowerConf C200)" (audio)\n[in#0]   Alternative name "@device_cm_x"\n[in#0] "Kopfhörer (CMF)" (audio)\n'), ['Microphone (Anker PowerConf C200)', 'Kopfhörer (CMF)']);
});

test('P16-L: a configured mic missing on this workstation falls back to the first real device', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl, spawned } = fakeFfmpeg({ devices: ['Microphone (Anker PowerConf C200)', 'Headset Microphone (HyperX)'], recording: 'ok' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: 'Mikrofonarray (Realtek(R) Audio)', ffmpegPath: 'ffmpeg' }, spawnImpl });
  assert.equal(await capture.start(), 'Microphone (Anker PowerConf C200)');
  assert.ok(spawned.some((args) => args.includes('audio=Microphone (Anker PowerConf C200)')));
  const files = await capture.stop();
  assert.equal(files.length, 1);
  assert.ok(fs.existsSync(files[0]) && /seg-000.wav$/.test(files[0]));
  assert.ok(spawned.some((args) => args.includes('segment') && args.includes('300')), 'ffmpeg writes 5-minute segments, so a recording has no length limit');
  fs.rmSync(capture.dir, { recursive: true, force: true });
  assert.equal(capture.isRecording(), false);
});

test('Automatic follows the Windows default input, ahead of the configured mic, and a chosen mic still wins', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const devices = ['Mikrofon (2- Wireless microphone)', 'Mikrofonarray (Realtek(R) Audio)'];
  const make = (defaultMic, micDevice = 'Mikrofonarray (Realtek(R) Audio)') => new VoiceCapture({ platform: 'win32', config: { micDevice }, spawnImpl: fakeFfmpeg({ devices, recording: 'ok' }).spawnImpl, defaultMicImpl: async () => defaultMic });
  const windows = make('Mikrofon (2- Wireless microphone)');
  assert.equal((await windows.probe()).automatic, 'Mikrofon (2- Wireless microphone)');
  assert.equal(await windows.resolveDevice(), 'Mikrofon (2- Wireless microphone)', 'the configured Realtek no longer beats the Windows default');
  windows.setPreferred('Mikrofonarray (Realtek(R) Audio)');
  assert.equal(await windows.resolveDevice(), 'Mikrofonarray (Realtek(R) Audio)');
  assert.equal((await make('Mikrofon (2- Wireless microphone) long name cut by DirectShow').probe()).automatic, 'Mikrofon (2- Wireless microphone)', 'a cut name still matches');
  assert.equal((await make('', '').probe()).automatic, devices[0], 'no Windows answer and no config: the first device');
  assert.equal((await make('Unplugged mic').probe()).automatic, 'Mikrofonarray (Realtek(R) Audio)', 'an unknown default falls back to the configured mic');
});

test('P16-L: ffmpeg dying at startup rejects start() instead of reporting "recording"', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl } = fakeFfmpeg({ devices: ['Mic A'], recording: 'exit-now' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: 'Mic A' }, spawnImpl });
  await assert.rejects(capture.start(), (error) => error.code === 'AUDIO_CAPTURE_FAILED' && error.device === 'Mic A' && /Could not open microphone "Mic A"/.test(error.message) && error.devices.includes('Mic A'));
  assert.equal(capture.isRecording(), false);
  await assert.rejects(capture.stop(), /Not currently recording/);
});

test('P16-L: stop() settles immediately when ffmpeg already crashed mid-recording (no dead-close deadlock)', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl } = fakeFfmpeg({ devices: ['Mic A'], recording: 'crash' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: 'Mic A' }, spawnImpl });
  await capture.start();
  await new Promise((r) => setTimeout(r, 120)); // crash happens during "recording"
  const settled = await Promise.race([capture.stop().then(() => 'resolved', () => 'rejected'), new Promise((r) => setTimeout(() => r('hung'), 300))]);
  assert.notEqual(settled, 'hung');
});

test('P16-L: no microphone at all is a clear error', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl } = fakeFfmpeg({ devices: [], recording: 'ok' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl });
  await assert.rejects(capture.start(), /No microphone found/);
});

test('dictation pauses media only when enabled and restores on stop, disposal and capture failure', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  for (const mode of ['stop', 'dispose', 'disabled', 'exit-now', 'crash', 'no-mic']) {
    let paused = false, pauses = 0;
    const mediaControl = { pause: async () => { paused = true; pauses++; }, resume: () => { paused = false; } };
    const { spawnImpl } = fakeFfmpeg({ devices: mode === 'no-mic' ? [] : ['Mic A'], recording: mode === 'exit-now' || mode === 'crash' ? mode : 'ok' });
    const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl, mediaControl });
    if (mode === 'exit-now' || mode === 'no-mic') {
      await assert.rejects(capture.start({ pauseMedia: true }));
    } else {
      await capture.start({ pauseMedia: mode !== 'disabled' });
      assert.equal(paused, mode !== 'disabled');
      assert.equal(pauses, mode === 'disabled' ? 0 : 1);
      if (mode === 'crash') {
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(paused, false, 'a crashed recorder restores without another hotkey press');
      }
      if (mode === 'dispose') await capture.dispose();
      else {
        let pausedAtExit;
        if (mode === 'stop') capture.process.once('exit', () => { pausedAtExit = paused; });
        const stopping = capture.stop();
        if (mode === 'stop') assert.equal(paused, true, 'playback stays paused while FFmpeg finishes recording');
        await stopping;
        if (mode === 'stop') assert.equal(pausedAtExit, true, 'playback waits for the recorder’s close event');
        fs.rmSync(capture.dir, { recursive: true, force: true });
      }
    }
    assert.equal(paused, false, mode);
  }
});

test('dictation is "recording" when the first audio arrives, not after a fixed wait, so the start cue never beats the microphone', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl, spawned } = fakeFfmpeg({ devices: ['Mic A'], recording: 'ok', audioAfterMs: 150 });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl });
  await capture.warm();
  const begun = Date.now();
  await capture.start();
  const took = Date.now() - begun;
  assert.ok(took >= 140, `start() resolved after ${took}ms, before the first audio`);
  const args = spawned.find((a) => a.some((x) => String(x).startsWith('audio=')));
  assert.equal(args[args.indexOf('-audio_buffer_size') + 1], '50', 'a small device buffer so audio flows at once');
  assert.ok(args.indexOf('-audio_buffer_size') < args.indexOf('-i'), 'input option comes before -i');
  await capture.stop(); fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('dictation rejects instead of faking recording when a device opens but delivers no audio', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl } = fakeFfmpeg({ devices: ['Mic A'], recording: 'ok', audioAfterMs: null });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl, startupTimeoutMs: 120, killGraceMs: 20 });
  await assert.rejects(() => capture.start(), (error) => error?.code === 'AUDIO_CAPTURE_FAILED' && /no audio received/i.test(error.message));
  assert.equal(capture.isRecording(), false, 'failed startup leaves capture idle');
  await capture.dispose();
});

test('the media pause runs beside opening the microphone, not before it', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const events = [];
  const mediaControl = { pause: () => { events.push('pause'); return new Promise((resolve) => setTimeout(() => { events.push('paused'); resolve(); }, 60)); }, resume: () => {} };
  const base = fakeFfmpeg({ devices: ['Mic A'], recording: 'ok', audioAfterMs: 10 });
  const spawnImpl = (cmd, args, opts) => { if (!args.includes('-list_devices')) events.push('ffmpeg'); return base.spawnImpl(cmd, args, opts); };
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl, mediaControl });
  await capture.warm();
  await capture.start({ pauseMedia: true });
  assert.deepEqual(events.slice(0, 2), ['pause', 'ffmpeg'], 'ffmpeg does not wait for the pause helper');
  await capture.stop(); fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('warm() probes the microphone once and a start right after reuses it', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl, spawned } = fakeFfmpeg({ devices: ['Mic A'], recording: 'ok' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl });
  const warm = capture.warm();
  await capture.start();
  await warm;
  assert.equal(spawned.filter((args) => args.includes('-list_devices')).length, 1);
  await capture.stop(); fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux: pactl sources become microphones, speaker monitors do not, and ffmpeg records through pulse', async () => {
  const { VoiceCapture, parsePulseSources } = require('../lib/voice-capture.js');
  const sources = [
    { name: 'alsa_output.pci.analog-stereo.monitor', description: 'Monitor of Built-in Audio', monitor_of_sink: 'alsa_output.pci.analog-stereo' },
    { name: 'alsa_input.usb-Anker.mono', description: 'Anker PowerConf C200' },
    { name: 'bluez_input.AA', description: 'Headset' },
  ];
  assert.deepEqual(parsePulseSources(JSON.stringify(sources)).map((s) => s.label), ['Anker PowerConf C200', 'Headset']);
  assert.deepEqual(parsePulseSources('not json'), []);
  const state = { sources, defaultSource: 'bluez_input.AA' };
  const { spawnImpl, spawned } = fakePulse(state);
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl, defaultMicImpl: undefined });
  assert.equal(await capture.start(), 'Headset', 'Automatic is the PipeWire default input');
  const record = spawned.find((call) => call.cmd === 'ffmpeg');
  assert.deepEqual(record.args.slice(5, 9), ['-f', 'pulse', '-i', 'bluez_input.AA']);
  assert.ok(!record.args.includes('dshow') && !record.args.some((arg) => String(arg).startsWith('audio=')));
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
  // The headset is unplugged and the system default changes: the next recording follows it without a reload.
  state.sources = sources.slice(0, 2); state.defaultSource = 'alsa_input.usb-Anker.mono';
  assert.equal(await capture.start(), 'Anker PowerConf C200');
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
  // A mic chosen in Settings still wins over the system default.
  capture.setPreferred('Headset'); state.sources = sources; state.defaultSource = 'alsa_input.usb-Anker.mono';
  assert.equal(await capture.start(), 'Headset');
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux: a second recording asks only for the default input, not the whole device list', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const sources = [{ name: 'alsa_input.usb-Anker.mono', description: 'Anker', monitor_source: '' }];
  const { spawnImpl, spawned } = fakePulse({ sources, defaultSource: 'alsa_input.usb-Anker.mono' });
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl });
  const lists = () => spawned.filter((call) => call.cmd === 'pactl' && call.args.includes('list')).length;
  assert.equal(await capture.start(), 'Anker');
  assert.equal(lists(), 1);
  await capture.stop();
  assert.equal(await capture.start(), 'Anker');
  assert.equal(lists(), 1, 'the device list is not read again while the default is one that is already known');
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux without pactl still records from the system default input', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const { spawnImpl, spawned } = fakePulse({ sources: [], defaultSource: '' });
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl });
  assert.equal(await capture.start(), 'default');
  assert.deepEqual(spawned.find((call) => call.cmd === 'ffmpeg').args.slice(5, 9), ['-f', 'pulse', '-i', 'default']);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux falls back once to the system default input when a cached PipeWire source delivers no audio', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const state = { sources: [{ name: 'bluez_input.stale', description: 'Stale Headset' }], defaultSource: 'bluez_input.stale' };
  const { spawnImpl, spawned } = fakePulse(state, { failDevices: ['bluez_input.stale'] });
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl, startupTimeoutMs: 60, killGraceMs: 20 });
  assert.equal(await capture.start(), 'default');
  const ffmpegs = spawned.filter((call) => call.cmd === 'ffmpeg').map((call) => call.args[call.args.indexOf('-i') + 1]);
  assert.deepEqual(ffmpegs, ['bluez_input.stale', 'default']);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('macOS: AVFoundation devices are listed and opened by index', async () => {
  const { parseAvfoundationAudioDevices, VoiceCapture } = require('../lib/voice-capture.js');
  const output = '[AVFoundation indev @ 0x1] AVFoundation video devices:\n[AVFoundation indev @ 0x1] [0] FaceTime HD Camera\n[AVFoundation indev @ 0x1] AVFoundation audio devices:\n[AVFoundation indev @ 0x1] [0] MacBook Pro Microphone\n[AVFoundation indev @ 0x1] [1] Anker PowerConf\n';
  assert.deepEqual(parseAvfoundationAudioDevices(output), [{ id: '0', label: 'MacBook Pro Microphone' }, { id: '1', label: 'Anker PowerConf' }]);
  const capture = new VoiceCapture({ platform: 'darwin', config: {}, spawnImpl: () => { throw new Error('unused'); } });
  capture.ids = new Map([['Anker PowerConf', '1']]);
  assert.deepEqual(capture.inputArgs('Anker PowerConf'), ['-f', 'avfoundation', '-i', ':1']);
});

test('stop() escalates to SIGKILL when ffmpeg is stuck waiting for samples and ignores both "q" and SIGTERM', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.js');
  const killed = [];
  const state = { sources: [{ name: 'alsa_input.x', description: 'Mic' }], defaultSource: 'alsa_input.x' };
  const { spawnImpl } = fakePulse(state, { stuckOnStop: true, killed });
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl, stopGraceMs: 30, killGraceMs: 30 });
  await capture.start();
  const settled = await Promise.race([capture.stop().then(() => 'resolved', () => 'rejected'), new Promise((r) => setTimeout(() => r('hung'), 1000))]);
  assert.notEqual(settled, 'hung');
  assert.deepEqual(killed, ['SIGTERM', 'SIGKILL']);
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('startMonitor() streams 40 ms s16le PCM frames without writing WAV files and stops cleanly on dictation start', async () => {
  const { VoiceCapture, MONITOR_CHUNK_BYTES, MONITOR_SAMPLE_RATE } = require('../lib/voice-capture.js');
  const { EventEmitter } = require('node:events');
  const spawned = [];
  const spawnImpl = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stdin = { write() {}, end() { if (proc.exitCode === null) setTimeout(() => { proc.exitCode = 0; proc.emit('exit', 0); proc.emit('close', 0); }, 5); }, on() {} };
    proc.exitCode = null; proc.signalCode = null;
    proc.kill = () => { if (proc.exitCode === null) { proc.exitCode = 1; proc.emit('close', 1); } };
    spawned.push({ cmd, args });
    if (cmd === 'pactl') {
      const out = args[0] === 'get-default-source' ? 'alsa_input.yeti\n' : JSON.stringify([{ name: 'alsa_input.yeti', description: 'Yeti Stereo' }]);
      setTimeout(() => { proc.stdout.emit('data', Buffer.from(out)); proc.emit('close', 0); }, 1);
      return proc;
    }
    const wavArg = args.find((a) => typeof a === 'string' && a.endsWith('.wav'));
    if (wavArg) fs.writeFileSync(wavArg.replace('%03d', '000'), Buffer.alloc(2000));
    const tone = Buffer.alloc(MONITOR_CHUNK_BYTES * 2);
    for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(Math.sin(i / 4) * 14000), i * 2);
    setTimeout(() => proc.stdout.emit('data', tone), 10);
    return proc;
  };
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl });
  const chunks = [];
  const opened = await capture.startMonitor({ device: '', onChunk: (chunk) => chunks.push(chunk) });
  assert.equal(opened, 'Yeti Stereo');
  assert.equal(capture.isMonitoring(), true);
  assert.equal(capture.isRecording(), false);
  const monitorArgs = spawned.find((call) => call.cmd === 'ffmpeg').args;
  assert.equal(monitorArgs.some((arg) => String(arg).endsWith('.wav')), false, 'monitor does not write WAV files');
  assert.equal(chunks.length >= 2, true);
  assert.equal(chunks[0].pcm.length, MONITOR_CHUNK_BYTES);
  assert.equal(chunks[0].sampleRate, MONITOR_SAMPLE_RATE);

  // Starting real dictation automatically stops the active monitor first.
  assert.equal(await capture.start(), 'Yeti Stereo');
  assert.equal(capture.isMonitoring(), false);
  assert.equal(capture.isRecording(), true);
  // Attempting to monitor during dictation rejects cleanly.
  await assert.rejects(() => capture.startMonitor(), /Stop dictation before testing/);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});
