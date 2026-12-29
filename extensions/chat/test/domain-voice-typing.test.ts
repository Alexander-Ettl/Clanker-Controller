'use strict';

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(__dirname, '..', 'extension.ts'), 'utf8');

test('the in-editor dictation key is contributed, registered, and leaves F9 in text editors alone', () => {
  assert.ok(pkg.contributes.commands.some((c) => c.command === 'aiChatPanel.dictateToggle'), 'the command is listed');
  assert.ok(source.includes("registerCommand('aiChatPanel.dictateToggle'"), 'the command is registered');
  const binding = pkg.contributes.keybindings.find((k) => k.command === 'aiChatPanel.dictateToggle');
  assert.equal(binding?.key, 'f9');
  assert.match(binding.when, /!editorTextFocus/, 'F9 stays Toggle Breakpoint while typing in an editor');
  assert.match(binding.when, /config\.aiChatPanel\.enableEditorShortcuts/);
  assert.equal(pkg.contributes.configuration.properties['aiChatPanel.enableEditorShortcuts'].default, false);
});

})();

(() => {

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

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
    const wav = (args.find((a) => typeof a === 'string' && a.endsWith('.wav')) || args[args.length - 1]).replace('%03d', '000');
    if (!devices.includes(device) || recording === 'exit-now') {
      setTimeout(() => { proc.stderr.emit('data', Buffer.from(`Could not find audio only device with name [${device}]\n`)); proc.exitCode = 1; proc.emit('exit', 1); proc.emit('close', 1); }, 20);
    } else {
      fs.writeFileSync(wav, Buffer.alloc(2000));
      if (audioAfterMs !== null) setTimeout(() => proc.stdout.emit('data', Buffer.alloc(3200)), audioAfterMs);
      if (recording === 'crash') setTimeout(() => { proc.exitCode = 1; proc.emit('exit', 1); proc.emit('close', 1); }, (audioAfterMs ?? 0) + 60);
    }
    return proc;
  };
  return { spawnImpl, spawned };
}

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
  const { parseDshowAudioDevices } = require('../lib/voice-capture.ts');
  assert.deepEqual(parseDshowAudioDevices('[in#0] "Anker" (video)\n[in#0] "Microphone (Anker PowerConf C200)" (audio)\n[in#0]   Alternative name "@device_cm_x"\n[in#0] "Kopfhörer (CMF)" (audio)\n'), ['Microphone (Anker PowerConf C200)', 'Kopfhörer (CMF)']);
});

test('P16-L: a configured mic missing on this workstation falls back to the first real device', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const { spawnImpl } = fakeFfmpeg({ devices: ['Mic A'], recording: 'exit-now' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: 'Mic A' }, spawnImpl });
  await assert.rejects(capture.start(), (error) => error.code === 'AUDIO_CAPTURE_FAILED' && error.device === 'Mic A' && /Could not open microphone "Mic A"/.test(error.message) && error.devices.includes('Mic A'));
  assert.equal(capture.isRecording(), false);
  await assert.rejects(capture.stop(), /Not currently recording/);
});

test('P16-L: stop() settles immediately when ffmpeg already crashed mid-recording (no dead-close deadlock)', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const { spawnImpl } = fakeFfmpeg({ devices: ['Mic A'], recording: 'crash' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: 'Mic A' }, spawnImpl });
  await capture.start();
  await new Promise((r) => setTimeout(r, 120));
  const settled = await Promise.race([capture.stop().then(() => 'resolved', () => 'rejected'), new Promise((r) => setTimeout(() => r('hung'), 300))]);
  assert.notEqual(settled, 'hung');
});

test('P16-L: no microphone at all is a clear error', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const { spawnImpl } = fakeFfmpeg({ devices: [], recording: 'ok' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl });
  await assert.rejects(capture.start(), /No microphone found/);
});

test('dictation pauses media only when enabled and restores on stop, disposal and capture failure', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const { spawnImpl } = fakeFfmpeg({ devices: ['Mic A'], recording: 'ok', audioAfterMs: null });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl, startupTimeoutMs: 120, killGraceMs: 20 });
  await assert.rejects(() => capture.start(), (error) => error?.code === 'AUDIO_CAPTURE_FAILED' && /no audio received/i.test(error.message));
  assert.equal(capture.isRecording(), false, 'failed startup leaves capture idle');
  await capture.dispose();
});

test('the media pause runs beside opening the microphone, not before it', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const { spawnImpl, spawned } = fakeFfmpeg({ devices: ['Mic A'], recording: 'ok' });
  const capture = new VoiceCapture({ platform: 'win32', config: { micDevice: '' }, spawnImpl });
  const warm = capture.warm();
  await capture.start();
  await warm;
  assert.equal(spawned.filter((args) => args.includes('-list_devices')).length, 1);
  await capture.stop(); fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux: pactl sources become microphones, speaker monitors do not, and ffmpeg records through pulse', async () => {
  const { VoiceCapture, parsePulseSources } = require('../lib/voice-capture.ts');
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
  state.sources = sources.slice(0, 2); state.defaultSource = 'alsa_input.usb-Anker.mono';
  assert.equal(await capture.start(), 'Anker PowerConf C200');
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
  capture.setPreferred('Headset'); state.sources = sources; state.defaultSource = 'alsa_input.usb-Anker.mono';
  assert.equal(await capture.start(), 'Headset');
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux: a second recording asks only for the default input, not the whole device list', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const { spawnImpl, spawned } = fakePulse({ sources: [], defaultSource: '' });
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl });
  assert.equal(await capture.start(), 'default');
  assert.deepEqual(spawned.find((call) => call.cmd === 'ffmpeg').args.slice(5, 9), ['-f', 'pulse', '-i', 'default']);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('Linux falls back once to the system default input when a cached PipeWire source delivers no audio', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
  const state = { sources: [{ name: 'bluez_input.stale', description: 'Stale Headset' }], defaultSource: 'bluez_input.stale' };
  const { spawnImpl, spawned } = fakePulse(state, { failDevices: ['bluez_input.stale'] });
  const capture = new VoiceCapture({ platform: 'linux', config: {}, spawnImpl, startupTimeoutMs: 60, killGraceMs: 20 });
  assert.equal(await capture.start(), 'default');
  const ffmpegs = spawned.filter((call) => call.cmd === 'ffmpeg').map((call) => call.args[call.args.indexOf('-i') + 1]);
  assert.deepEqual(ffmpegs, ['bluez_input.stale', 'default']);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

test('macOS: AVFoundation fallback resolves Homebrew ffmpeg, explains missing ffmpeg, and handles mic permissions cleanly', async () => {
  const { parseAvfoundationAudioDevices, resolveFfmpegBinary, VoiceCapture } = require('../lib/voice-capture.ts');
  const { EventEmitter } = require('node:events');
  const output = '[AVFoundation indev @ 0x1] AVFoundation video devices:\n[AVFoundation indev @ 0x1] [0] FaceTime HD Camera\n[AVFoundation indev @ 0x1] AVFoundation audio devices:\n[AVFoundation indev @ 0x1] [0] MacBook Pro Microphone\n[AVFoundation indev @ 0x1] [1] Anker PowerConf\n';
  assert.deepEqual(parseAvfoundationAudioDevices(output), [{ id: '0', label: 'MacBook Pro Microphone' }, { id: '1', label: 'Anker PowerConf' }]);
  const capture = new VoiceCapture({ platform: 'darwin', config: {}, spawnImpl: () => { throw new Error('unused'); } });
  capture.ids = new Map([['Anker PowerConf', '1']]);
  assert.deepEqual(capture.inputArgs('Anker PowerConf'), ['-f', 'avfoundation', '-i', ':1']);
  assert.equal(resolveFfmpegBinary('ffmpeg', 'darwin', (p) => p === '/opt/homebrew/bin/ffmpeg'), '/opt/homebrew/bin/ffmpeg');
  assert.equal(resolveFfmpegBinary('ffmpeg', 'darwin', (p) => p === '/usr/local/bin/ffmpeg'), '/usr/local/bin/ffmpeg');
  assert.equal(resolveFfmpegBinary('/custom/ffmpeg', 'darwin', () => true), '/custom/ffmpeg');
  assert.equal(resolveFfmpegBinary('ffmpeg', 'linux', () => true), 'ffmpeg');

  // ENOENT produces a clear brew install message instead of raw "spawn ffmpeg ENOENT".
  const enoentSpawn = () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { write() {}, end() {}, on() {} };
    proc.exitCode = null; proc.signalCode = null; proc.kill = () => {};
    setTimeout(() => proc.emit('error', Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' })), 2);
    return proc;
  };
  const missingMac = new VoiceCapture({ platform: 'darwin', config: {}, existsSync: () => false, spawnImpl: enoentSpawn, startupTimeoutMs: 200 });
  await assert.rejects(() => missingMac.start(), (err) => err?.code === 'AUDIO_CAPTURE_FAILED' && /brew install ffmpeg/i.test(err.message));

  // AVFoundation permission denial surfaces the macOS System Settings guidance cleanly.
  const usedCmds = [];
  const deniedSpawn = (cmd, args) => {
    usedCmds.push(cmd);
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { write() {}, end() {}, on() {} };
    proc.exitCode = null; proc.signalCode = null; proc.kill = () => {};
    setTimeout(() => {
      if (args.includes('-list_devices')) {
        proc.stderr.emit('data', Buffer.from(output));
        proc.exitCode = 1; proc.emit('close', 1);
      } else {
        proc.stderr.emit('data', Buffer.from('[avfoundation @ 0x1] Audio device not authorized (Operation not permitted)\n'));
        proc.exitCode = 1; proc.emit('exit', 1); proc.emit('close', 1);
      }
    }, 2);
    return proc;
  };
  const deniedMac = new VoiceCapture({
    platform: 'darwin',
    config: {},
    existsSync: (p) => p === '/opt/homebrew/bin/ffmpeg',
    spawnImpl: deniedSpawn,
    startupTimeoutMs: 200,
  });
  await assert.rejects(() => deniedMac.start(), (err) => err?.code === 'AUDIO_CAPTURE_FAILED' && /System Settings > Privacy & Security > Microphone/i.test(err.message));
  assert.ok(usedCmds.every((cmd) => cmd === '/opt/homebrew/bin/ffmpeg'), 'auto-resolved /opt/homebrew/bin/ffmpeg');

  // macOS timeout guidance also points to System Settings > Privacy & Security > Microphone.
  const hangSpawn = (cmd, args) => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { write() {}, end() {}, on() {} };
    proc.exitCode = null; proc.signalCode = null; proc.kill = () => {};
    if (args.includes('-list_devices')) {
      setTimeout(() => { proc.stderr.emit('data', Buffer.from(output)); proc.exitCode = 1; proc.emit('close', 1); }, 2);
    }
    return proc;
  };
  const timeoutMac = new VoiceCapture({ platform: 'darwin', config: {}, existsSync: () => false, spawnImpl: hangSpawn, startupTimeoutMs: 50, killGraceMs: 10 });
  await assert.rejects(() => timeoutMac.start(), (err) => err?.code === 'AUDIO_CAPTURE_FAILED' && /System Settings > Privacy & Security > Microphone/i.test(err.message));
});

test('macOS: native clankerd capture lists devices, follows system default, records, monitors, and handles errors without ffmpeg', async () => {
  const { VoiceCapture, parseNativeAudioDevices, MONITOR_CHUNK_BYTES, MONITOR_SAMPLE_RATE } = require('../lib/voice-capture.ts');
  const { EventEmitter } = require('node:events');

  assert.deepEqual(parseNativeAudioDevices('not json'), { defaultId: '', devices: [], permission: '' });
  assert.deepEqual(
    parseNativeAudioDevices(JSON.stringify({ defaultId: 'uid-airpods', devices: [{ id: 'uid-mac', label: 'MacBook Air Microphone' }, { id: 'uid-airpods', label: 'AirPods' }], permission: 'authorized' })),
    { defaultId: 'uid-airpods', devices: [{ id: 'uid-mac', label: 'MacBook Air Microphone' }, { id: 'uid-airpods', label: 'AirPods' }], permission: 'authorized' },
  );

  const state = {
    defaultId: 'uid-airpods',
    devices: [
      { id: 'uid-mac', label: 'MacBook Air Microphone' },
      { id: 'uid-airpods', label: 'AirPods' },
    ],
    failDevice: null,
    denyPermission: false,
  };
  const spawned = [];
  const spawnImpl = (cmd, args) => {
    assert.notEqual(cmd, 'ffmpeg', 'native macOS capture must not invoke ffmpeg');
    spawned.push({ cmd, args });
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.exitCode = null;
    proc.signalCode = null;
    const stopBytes = [];
    proc.stdin = {
      write(chunk) { stopBytes.push(String(chunk)); },
      end() {
        if (proc.exitCode === null) {
          setTimeout(() => { proc.exitCode = 0; proc.emit('exit', 0); proc.emit('close', 0); }, 5);
        }
      },
      on() {},
    };
    proc.kill = () => { if (proc.exitCode === null) { proc.exitCode = 1; proc.emit('exit', 1); proc.emit('close', 1); } };

    if (args[0] === 'audio-devices') {
      const payload = JSON.stringify({ defaultId: state.defaultId, devices: state.devices, permission: state.denyPermission ? 'denied' : 'authorized' });
      setTimeout(() => { proc.stdout.emit('data', Buffer.from(payload)); proc.exitCode = 0; proc.emit('close', 0); }, 2);
      return proc;
    }

    if (args[0] === 'audio-capture') {
      if (state.denyPermission) {
        setTimeout(() => {
          proc.stderr.emit('data', Buffer.from('Microphone permission is denied on macOS. Allow Visual Studio Code under System Settings > Privacy & Security > Microphone, then try again.\n'));
          proc.exitCode = 1;
          proc.emit('exit', 1);
          proc.emit('close', 1);
        }, 2);
        return proc;
      }
      const devIdx = args.indexOf('--device');
      const devId = devIdx >= 0 ? args[devIdx + 1] : null;
      if (state.failDevice && devId === state.failDevice) {
        setTimeout(() => {
          proc.stderr.emit('data', Buffer.from(`CoreAudio could not select microphone "${devId}"\n`));
          proc.exitCode = 1;
          proc.emit('exit', 1);
          proc.emit('close', 1);
        }, 2);
        return proc;
      }
      const dirIdx = args.indexOf('--dir');
      if (dirIdx >= 0) {
        fs.writeFileSync(path.join(args[dirIdx + 1], 'seg-000.wav'), Buffer.alloc(4096));
      }
      const pcm = Buffer.alloc(MONITOR_CHUNK_BYTES * 2);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 4) * 12000), i * 2);
      setTimeout(() => proc.stdout.emit('data', pcm), 5);
      return proc;
    }

    throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
  };

  const capture = new VoiceCapture({
    platform: 'darwin',
    nativeCaptureBin: () => '/app/bin/darwin-arm64/clankerd',
    config: {},
    spawnImpl,
    startupTimeoutMs: 200,
    killGraceMs: 20,
  });

  // Picks up macOS system default (AirPods) and spawns clankerd audio-capture with its CoreAudio UID.
  assert.equal(await capture.start(), 'AirPods');
  const firstRec = spawned.find((s) => s.args[0] === 'audio-capture');
  assert.equal(firstRec.cmd, '/app/bin/darwin-arm64/clankerd');
  assert.ok(firstRec.args.includes('--dir'));
  assert.equal(firstRec.args[firstRec.args.indexOf('--device') + 1], 'uid-airpods');
  const files = await capture.stop();
  assert.equal(files.length, 1);
  fs.rmSync(capture.dir, { recursive: true, force: true });

  // Switching macOS default mic is picked up automatically on the next recording.
  state.defaultId = 'uid-mac';
  assert.equal(await capture.start(), 'MacBook Air Microphone');
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });

  // Live monitor uses --monitor with no --dir and streams 16 kHz s16le PCM.
  const monChunks = [];
  assert.equal(await capture.startMonitor({ onChunk: (c) => monChunks.push(c) }), 'MacBook Air Microphone');
  const monCall = spawned.find((s) => s.args.includes('--monitor'));
  assert.ok(monCall, 'spawned native monitor');
  assert.equal(monCall.args.includes('--dir'), false);
  assert.ok(monChunks.length >= 2 && monChunks[0].sampleRate === MONITOR_SAMPLE_RATE);
  await capture.stopMonitor();

  // Unplugged specific device falls back once to system default (no --device flag).
  state.failDevice = 'uid-mac';
  assert.equal(await capture.start(), 'default');
  const fallbackCall = spawned.filter((s) => s.args[0] === 'audio-capture' && !s.args.includes('--monitor')).at(-1);
  assert.equal(fallbackCall.args.includes('--device'), false);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
  state.failDevice = null;

  // Permission denial rejects immediately without silently retrying default.
  state.denyPermission = true;
  const beforeCount = spawned.length;
  await assert.rejects(
    () => capture.start(),
    (error) => error?.code === 'AUDIO_CAPTURE_FAILED' && /System Settings > Privacy & Security > Microphone/i.test(error.message),
  );
  const captureAttempts = spawned.slice(beforeCount).filter((s) => s.args[0] === 'audio-capture');
  assert.equal(captureAttempts.length, 1, 'permission denial does not retry default');
});

test('stop() escalates to SIGKILL when ffmpeg is stuck waiting for samples and ignores both "q" and SIGTERM', async () => {
  const { VoiceCapture } = require('../lib/voice-capture.ts');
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
  const { VoiceCapture, MONITOR_CHUNK_BYTES, MONITOR_SAMPLE_RATE } = require('../lib/voice-capture.ts');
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

  assert.equal(await capture.start(), 'Yeti Stereo');
  assert.equal(capture.isMonitoring(), false);
  assert.equal(capture.isRecording(), true);
  await assert.rejects(() => capture.startMonitor(), /Stop dictation before testing/);
  await capture.stop();
  fs.rmSync(capture.dir, { recursive: true, force: true });
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dictionary = require('../lib/voice-dictionary.ts');

const withDictionary = async (run) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-dictionary-'));
  try { await run({ dictionaryFile: path.join(dir, 'words.json') }, path.join(dir, 'missing.db')); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const termsOf = (paths) => dictionary.listTerms(paths).map((entry) => entry.term);

test('words can be renamed, switched off and deleted', () => withDictionary((paths) => {
  dictionary.addTerm(paths, 'Tecnomatix');
  dictionary.addTerm(paths, 'SimTalk');
  dictionary.updateTerm(paths, 'simtalk', { next: 'SimTalk 2.0' });
  dictionary.updateTerm(paths, 'Tecnomatix', { enabled: false });
  assert.deepEqual(dictionary.listEnabledTerms(paths), ['SimTalk 2.0']);
  assert.throws(() => dictionary.updateTerm(paths, 'SimTalk 2.0', { next: 'tecnomatix' }), /already in the dictionary/);
  assert.throws(() => dictionary.updateTerm(paths, 'missing', { next: 'x' }), /no longer/);
  dictionary.removeTerm(paths, 'Tecnomatix');
  assert.deepEqual(termsOf(paths), ['SimTalk 2.0']);
}));

test('a hand-edited or AI-edited file is read forgivingly', () => withDictionary((paths) => {
  fs.writeFileSync(paths.dictionaryFile, JSON.stringify({ terms: ['Astro', { term: 'astro' }, { term: '' }, { term: 'x'.repeat(61) }, { term: 'Visor', enabled: false }, null, 7] }));
  assert.deepEqual(dictionary.listTerms(paths).map((entry) => [entry.term, entry.enabled]), [['Astro', true], ['Visor', false]]);
  fs.writeFileSync(paths.dictionaryFile, '{ not json');
  assert.deepEqual(dictionary.listTerms(paths), [], 'a broken file never blocks dictation');
}));

test('a scan stays inside its per-scan, per-project and total limits, and deleted words do not come back', () => withDictionary((paths) => {
  const { LIMITS } = dictionary;
  const many = Array.from({ length: LIMITS.scannedPerProject + 200 }, (_, index) => ({ term: `Word${index}x`, weight: 3 - index / 1000 }));
  const first = dictionary.applyScan(paths, 'p1', many, { projectName: 'Demo' });
  assert.equal(first.added, LIMITS.perScan);
  assert.equal(first.full, true);
  assert.equal(dictionary.applyScan(paths, 'p1', many.slice(0, LIMITS.perScan), { projectName: 'Demo' }).added, 0, 'a rescan finds the same words and adds none twice');
  assert.equal(dictionary.applyScan(paths, 'p1', many, { projectName: 'Demo' }).added, LIMITS.scannedPerProject - LIMITS.perScan, 'a project holds at most its own share of scanned words');
  assert.equal(dictionary.applyScan(paths, 'p1', many, { projectName: 'Demo' }).added, 0, 'and then no more');
  assert.equal(dictionary.listTerms(paths).length, LIMITS.scannedPerProject);
  dictionary.addTerm(paths, 'Hand picked', { projectId: 'p1' });
  dictionary.removeTerm(paths, 'Word0x', { projectId: 'p1' });
  assert.equal(dictionary.applyScan(paths, 'p1', many, { projectName: 'Demo' }).added, 1, 'the freed place goes to the next best word, not the deleted one');
  assert.ok(!dictionary.listEnabledTerms(paths, 'p1').includes('Word0x'), 'a deleted scanned word is not re-added');
  assert.equal(dictionary.removeScanned(paths, { projectId: 'p2' }), 0, 'another project is left alone');
  assert.equal(dictionary.removeScanned(paths, { projectId: 'p1' }), LIMITS.scannedPerProject);
  assert.deepEqual(dictionary.listEnabledTerms(paths, 'p1'), ['Hand picked']);
}));

test('the dictionary refuses to grow past its limit', () => withDictionary((paths) => {
  fs.writeFileSync(paths.dictionaryFile, JSON.stringify({ terms: Array.from({ length: dictionary.LIMITS.entries }, (_, index) => `term${index}`) }));
  assert.throws(() => dictionary.addTerm(paths, 'one more'), /full/);
  assert.equal(dictionary.applyScan(paths, 'p1', [{ term: 'Another' }]).added, 0);
}));

test('the dictionary keeps well over a thousand words', () => withDictionary((paths) => {
  assert.ok(dictionary.LIMITS.entries >= 5000);
  fs.writeFileSync(paths.dictionaryFile, JSON.stringify({ terms: Array.from({ length: 1500 }, (_, index) => `term${index}`) }));
  dictionary.addTerm(paths, 'ChatGPT');
  assert.equal(dictionary.listTerms(paths).length, 1501);
  assert.equal(dictionary.usage(paths).total, 1501);
}));

test('the words sent to the models are ranked per recording and capped', () => withDictionary(async (paths, noDatabase) => {
  dictionary.applyScan(paths, 'p1', Array.from({ length: 50 }, (_, index) => ({ term: `Scanned${index}`, weight: 2 })), { projectName: 'Demo' });
  dictionary.addTerm(paths, 'Mine', { projectId: 'p1' });
  const words = await dictionary.vocabulary(paths, noDatabase, { projectId: 'p1' });
  assert.equal(words[0], 'Mine', 'a word someone chose beats scanned words nobody has used');
  const prompt = dictionary.promptTerms(words);
  assert.ok(prompt.length <= dictionary.LIMITS.promptTerms);
  assert.ok(prompt.join(', ').length <= dictionary.LIMITS.promptChars);
  assert.deepEqual(dictionary.promptTerms(['a'.repeat(500), 'b']), [], 'a long term cannot push the prompt past its budget');
  assert.deepEqual(Object.keys(await dictionary.usage(paths)).sort(), ['byProject', 'enabled', 'limits', 'scanned', 'shared', 'total'], 'nothing about the selection is exposed');
  assert.equal(dictionary.usage(paths).total, 51);
}));

test('recent and used words win, and the order is the same every time', () => withDictionary(async (paths, noDatabase) => {
  const now = Date.UTC(2026, 9, 13);
  const day = 86400000;
  const entry = (term, extra = {}) => ({ term, enabled: true, addedAt: now - 400 * day, ...extra });
  fs.writeFileSync(paths.dictionaryFile, JSON.stringify({ version: 2, terms: [
    ...Array.from({ length: 300 }, (_, index) => entry(`Idle${index}`, { projectId: 'plant', source: 'scan', weight: 0.6 })),
    entry('ChatGPT', { uses: 9, lastUsedAt: now - 2 * day, usedIn: { plant: 9, other: 9 } }),
    entry('Tecnomatix', { projectId: 'plant', uses: 4, lastUsedAt: now - 20 * day, usedIn: { plant: 4 } }),
    entry('Ancient', { projectId: 'plant', uses: 1, lastUsedAt: now - 365 * day }),
    entry('PlantBridge', { projectId: 'plant', source: 'scan', weight: 3 }),
    entry('VisorBridge', { projectId: 'visor', source: 'scan', weight: 3 }),
  ] }));
  const rank = (context) => dictionary.vocabulary(paths, noDatabase, { now, ...context });
  const plant = await rank({ projectId: 'plant' });
  assert.equal(plant[0], 'ChatGPT', 'a word used two days ago leads');
  assert.ok(plant.indexOf('Tecnomatix') < plant.indexOf('Ancient'), 'a word untouched for a year falls behind');
  assert.ok(plant.indexOf('PlantBridge') < plant.indexOf('Idle0'), 'a heavier scan word beats a lighter one');
  assert.ok(!plant.includes('VisorBridge'), 'another project own words never appear');
  assert.deepEqual(await rank({ projectId: 'plant' }), plant, 'no randomness: the same input gives the same list');
  assert.deepEqual(await rank({ projectId: 'plant' }), await rank({ projectId: 'plant' }));
  assert.deepEqual(await rank({}), ['ChatGPT'], 'with no project only shared words are offered');
}));

test('dictated and sent words are remembered per project', () => withDictionary((paths) => {
  dictionary.addTerm(paths, 'ChatGPT');
  dictionary.addTerm(paths, 'SimTalk 2.0');
  dictionary.addTerm(paths, 'Off', {});
  dictionary.updateTerm(paths, 'Off', { enabled: false });
  assert.equal(dictionary.recordUse(paths, 'Ask chatgpt, then run the simtalk 2.0 method. Off. Nothing else', { projectId: 'p1', now: 1000 }), 2);
  assert.equal(dictionary.recordUse(paths, 'Ask ChatGPT again.', { projectId: 'p2', now: 2000 }), 1);
  assert.equal(dictionary.recordUse(paths, 'Nothing to see in ChatGPTs or pre-ChatGPT-ish text', { now: 3000 }), 0, 'only whole words count');
  const [chat, sim, off] = dictionary.listTerms(paths);
  assert.deepEqual([chat.uses, chat.lastUsedAt, chat.usedIn], [2, 2000, { p1: 1, p2: 1 }]);
  assert.deepEqual([sim.uses, sim.usedIn], [1, { p1: 1 }]);
  assert.equal(off.uses, undefined, 'a switched-off word is not tracked');
  assert.equal(dictionary.mentionedTerms([{ term: 'code-review' }, { term: 'Node.js' }], 'run Code-Review on node.js.').length, 2);
}));

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dictionary = require('../lib/voice-dictionary.ts');
const { scanProject, looksLikeTerm } = require('../lib/voice-scan.ts');

const PROJECTS = [{ id: 'visor', name: 'Visor' }, { id: 'plant', name: 'Plant Sim' }, { id: 'site', name: 'Website' }];
const withDictionary = async (run, projects = PROJECTS) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-dictionary-'));
  try { await run({ dictionaryFile: path.join(dir, 'words.json'), projects: () => projects }, path.join(dir, 'missing.db'), dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
const entry = (term, extra = {}) => ({ term, enabled: true, addedAt: 1, ...extra });
const read = (paths) => JSON.parse(fs.readFileSync(paths.dictionaryFile, 'utf8'));

test('an old single dictionary is split by project where the evidence is clear, and keeps working everywhere else', () => withDictionary((paths) => {
  fs.writeFileSync(paths.dictionaryFile, JSON.stringify({ terms: [
    entry('VisorBridge', { source: 'scan', project: 'visor' }),
    entry('Orphan', { source: 'scan', project: 'Some folder nobody registered' }),
    entry('Tecnomatix', { uses: 5, usedIn: { plant: 5 } }),
    entry('ChatGPT', { uses: 8, usedIn: { plant: 4, visor: 4 } }),
    entry('Once', { uses: 1, usedIn: { plant: 1 } }),
    entry('Handpicked'),
  ], ignored: ['gone'] }));
  const byTerm = Object.fromEntries(dictionary.listTerms(paths).map((item) => [item.term, item.projectId || '']));
  assert.deepEqual(byTerm, { VisorBridge: 'visor', Orphan: '', Tecnomatix: 'plant', ChatGPT: '', Once: '', Handpicked: '' });
  assert.equal(read(paths).version, 2, 'the file is saved in the new shape');
  assert.ok(fs.existsSync(`${paths.dictionaryFile}.v1.bak`), 'the old file is kept once');
  assert.deepEqual(read(paths).ignored, ['gone']);
}));

test('a project is offered its own words and the shared ones, never another project\'s', () => withDictionary(async (paths, noDatabase) => {
  dictionary.addTerm(paths, 'Tecnomatix', { projectId: 'plant' });
  dictionary.addTerm(paths, 'Astro', { projectId: 'site' });
  dictionary.addTerm(paths, 'ChatGPT');
  assert.deepEqual((await dictionary.vocabulary(paths, noDatabase, { projectId: 'plant' })).sort(), ['ChatGPT', 'Tecnomatix']);
  assert.deepEqual((await dictionary.vocabulary(paths, noDatabase, { projectId: 'site' })).sort(), ['Astro', 'ChatGPT']);
  assert.deepEqual(await dictionary.vocabulary(paths, noDatabase, { projectId: 'visor' }), ['ChatGPT'], 'a project with no words still gets the shared ones');
  assert.deepEqual(dictionary.listEnabledTerms(paths, 'plant').sort(), ['ChatGPT', 'Tecnomatix']);
  dictionary.addTerm(paths, 'plantbridge', { projectId: 'plant' });
  dictionary.addTerm(paths, 'PlantBridge');
  const words = await dictionary.vocabulary(paths, noDatabase, { projectId: 'plant' });
  assert.equal(words.filter((word) => word.toLowerCase() === 'plantbridge').length, 1);
  assert.ok(words.includes('plantbridge'));
}));

test('shared words never take more than their share of the slots', () => withDictionary(async (paths, noDatabase) => {
  const now = Date.UTC(2026, 9, 13);
  fs.writeFileSync(paths.dictionaryFile, JSON.stringify({ version: 2, terms: [
    ...Array.from({ length: 60 }, (_, index) => entry(`Shared${index}`, { uses: 50, lastUsedAt: now, addedAt: 0 })),
    ...Array.from({ length: 60 }, (_, index) => entry(`Own${index}`, { projectId: 'plant', source: 'scan', weight: 0.6, addedAt: 0 })),
  ] }));
  const words = await dictionary.vocabulary(paths, noDatabase, { projectId: 'plant', now });
  const head = words.slice(0, dictionary.LIMITS.promptTerms);
  const shared = head.filter((word) => word.startsWith('Shared')).length;
  const maxShared = Math.ceil(dictionary.LIMITS.sharedShare * dictionary.LIMITS.promptTerms);
  assert.ok(shared <= maxShared, `shared words in the prompt: ${shared}`);
  assert.ok(shared >= Math.max(1, Math.floor(dictionary.LIMITS.sharedShare * dictionary.LIMITS.promptTerms) - 1), 'but strong shared words do take their share');
  assert.ok(head.filter((word) => word.startsWith('Own')).length >= dictionary.LIMITS.promptTerms - maxShared, 'the project fills the rest');
  const alone = await dictionary.vocabulary({ ...paths, dictionaryFile: paths.dictionaryFile }, noDatabase, { projectId: 'empty', now });
  assert.equal(alone.length, 60, 'a project without words of its own still gets every shared word, in order');
}));

test('learning is per project: corrections and typed words go to the project, and use lifts them there', () => withDictionary(async (paths, noDatabase) => {
  dictionary.addTerm(paths, 'SimTalk', { projectId: 'plant', source: 'learned', replaceSpelling: true });
  assert.equal(dictionary.listTerms(paths)[0].projectId, 'plant');
  assert.deepEqual(await dictionary.vocabulary(paths, noDatabase, { projectId: 'visor' }), []);
  dictionary.addTerm(paths, 'Method', { projectId: 'plant' });
  assert.equal(dictionary.recordUse(paths, 'Run the simtalk method. SimTalk again, simtalk once more', { projectId: 'plant', now: 10 }), 2);
  const [sim] = dictionary.listTerms(paths);
  assert.deepEqual([sim.uses, sim.lastUsedAt], [1, 10], 'a word counts once per message however often it is said');
}));

test('a project word used in other projects is offered for sharing, and an unfamiliar term typed in several messages is offered for adding', () => withDictionary((paths) => {
  dictionary.addTerm(paths, 'Tecnomatix', { projectId: 'plant' });
  dictionary.addTerm(paths, 'Quiet', { projectId: 'plant' });
  dictionary.recordUse(paths, 'Tecnomatix model', { projectId: 'plant' });
  dictionary.recordUse(paths, 'Tecnomatix report', { projectId: 'site' });
  assert.deepEqual(dictionary.suggestions(paths).share, [], 'two uses are not a pattern yet');
  dictionary.recordUse(paths, 'More Tecnomatix', { projectId: 'site' });
  assert.deepEqual(dictionary.suggestions(paths).share, [{ term: 'Tecnomatix', projectId: 'plant', projects: 2 }]);
  assert.equal(dictionary.listTerms(paths).find((item) => item.term === 'Tecnomatix').uses, 1, 'a use elsewhere does not rank the word up in its own project');
  dictionary.acceptSuggestion(paths, 'share', 'Tecnomatix', 'plant');
  assert.equal(dictionary.listTerms(paths).find((item) => item.term === 'Tecnomatix').projectId, undefined, 'now shared');
  assert.deepEqual(dictionary.suggestions(paths).share, []);

  for (const text of ['Check the NeuronLedger', 'neuronLedger fails', 'NeuronLedger again NeuronLedger']) dictionary.recordUse(paths, text, { projectId: 'visor' });
  dictionary.recordUse(paths, 'Look at ```js\nconst CodeOnlyThing = HiddenHelperName;\n``` and C:/some/path/PathyThing.js https://x.io/LinkThing', { projectId: 'visor' });
  dictionary.recordUse(paths, 'x', { projectId: 'visor' });
  const found = dictionary.suggestions(paths).add;
  assert.deepEqual(found.map((item) => [item.term, item.projectId, item.count]), [['NeuronLedger', 'visor', 3]], 'counted once per message; pasted code, paths and links teach nothing');
  dictionary.dismissSuggestion(paths, 'add', 'NeuronLedger', 'visor');
  dictionary.recordUse(paths, 'NeuronLedger NeuronLedger', { projectId: 'visor' });
  assert.deepEqual(dictionary.suggestions(paths).add, [], 'a dismissed term stays dismissed');
  dictionary.recordUse(paths, 'WidgetFactory one', { projectId: 'plant' });
  dictionary.recordUse(paths, 'WidgetFactory two', { projectId: 'plant' });
  dictionary.recordUse(paths, 'WidgetFactory three', { projectId: 'plant' });
  dictionary.acceptSuggestion(paths, 'add', 'WidgetFactory', 'plant');
  assert.deepEqual(dictionary.suggestions(paths).add, []);
  assert.equal(dictionary.listTerms(paths).find((item) => item.term === 'WidgetFactory').projectId, 'plant');
}));

test('a rescan refreshes a project\'s scanned words and never touches the ones people chose', () => withDictionary((paths) => {
  const first = dictionary.applyScan(paths, 'plant', [{ term: 'Alpha', weight: 3 }, { term: 'Beta', weight: 2 }, { term: 'Gamma', weight: 1 }], { projectName: 'Plant Sim' });
  assert.deepEqual([first.added, first.removed], [3, 0]);
  dictionary.addTerm(paths, 'Beta', { projectId: 'plant' });
  dictionary.recordUse(paths, 'Gamma works', { projectId: 'plant' });
  const second = dictionary.applyScan(paths, 'plant', [{ term: 'Alpha', weight: 1.5 }, { term: 'Delta', weight: 2 }], { projectName: 'Plant Sim' });
  assert.deepEqual([second.added, second.updated, second.removed, second.kept], [1, 1, 0, 1]);
  const words = Object.fromEntries(dictionary.listTerms(paths).map((item) => [item.term, item]));
  assert.equal(words.Alpha.weight, 1.5, 'a word the scan still finds is re-weighted');
  assert.ok(words.Gamma, 'a stale word that was used stays');
  assert.equal(words.Beta.source, undefined, 'a word the user chose is theirs');
  assert.ok(words.Delta);
  dictionary.removeTerm(paths, 'Delta', { projectId: 'plant' });
  dictionary.applyScan(paths, 'plant', [{ term: 'Delta' }, { term: 'Epsilon' }]);
  assert.ok(!dictionary.listTerms(paths).some((item) => item.term === 'Delta'), 'a deleted scanned word stays gone for that project');
  assert.ok(!dictionary.listTerms(paths).some((item) => item.term === 'Alpha'), 'and a word the scan no longer finds is dropped');
  assert.throws(() => dictionary.applyScan(paths, '', []), /project/);
}));

test('words move between a project and the shared dictionary', () => withDictionary((paths) => {
  dictionary.addTerm(paths, 'Astro', { projectId: 'site' });
  dictionary.moveTerm(paths, 'Astro', { from: 'site', to: '' });
  assert.equal(dictionary.listTerms(paths)[0].projectId, undefined);
  dictionary.moveTerm(paths, 'Astro', { from: '', to: 'visor' });
  assert.equal(dictionary.listTerms(paths)[0].projectId, 'visor');
  dictionary.addTerm(paths, 'Astro');
  dictionary.moveTerm(paths, 'Astro', { from: 'visor', to: '' });
  assert.equal(dictionary.listTerms(paths).length, 1, 'moving onto an existing word merges them');
  assert.throws(() => dictionary.moveTerm(paths, 'Nothing', { from: 'visor', to: '' }), /no longer/);
}));

test('a scan ranks by how many files use a word and reads docs, glossaries, manifests and .gitignore', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-scan-'));
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  try {
    write('.gitignore', 'generated/\n*.log\n');
    write('generated/GeneratedThing.js', 'class GeneratedThing {}\nGeneratedThing; GeneratedThing;');
    write('Cargo.toml', '[package]\nname = "plantkit"\nversion = "0.1.0"\n');
    write('GLOSSARY.md', '# Glossary\n\n- **Tecnomatix** - the simulation suite\n- `SimTalk`: its scripting language\n');
    write('voice-router/index.js', 'const x = 1;');
    write('src/helpers/util.js', 'function createdAt() {}');
    for (let index = 0; index < 6; index++) write(`src/Spread${index}.js`, 'class SpreadWidget {}\nnew SpreadWidget();');
    write('src/Heavy.js', `class HeavyLocal {}\n${'HeavyLocal(); '.repeat(300)}`);
    write('docs/a.md', '# Dynamic Island Composer\n\nWe use the Dynamic Island for status. Speech goes through Whisper and Groq.\n');
    write('docs/b.md', 'The Dynamic Island shows progress. Then we ask Whisper to transcribe it, and sync with Nextcloud.\n');
    write('docs/c.md', 'Open the Dynamic Island. Dictation is powered by Whisper. Files sync via Nextcloud nightly.\n');
    write('docs/d.md', 'Our dictation uses Whisper, which is fast. Our storage uses Nextcloud, which is slow.\nBoth Whisper and Nextcloud matter.');
    write('docs/e.md', 'Dictation in Whisper and storage in Nextcloud. Plus more Whisper and Nextcloud.\n');
    const { terms, entries } = await scanProject(root, { name: 'Plant Sim' });
    assert.equal(terms[0], 'Plant Sim', 'the project name leads');
    for (const wanted of ['plantkit', 'Tecnomatix', 'SimTalk', 'voice-router', 'SpreadWidget', 'Dynamic Island', 'Dynamic Island Composer', 'Whisper', 'Nextcloud']) assert.ok(terms.includes(wanted), `${wanted} in ${terms}`);
    for (const unwanted of ['GeneratedThing', 'createdAt', 'Groq']) assert.ok(!terms.includes(unwanted), `${unwanted} not in ${terms}`);
    assert.ok(terms.indexOf('SpreadWidget') < terms.indexOf('HeavyLocal') || !terms.includes('HeavyLocal'), 'six files beat three hundred mentions in one');
    assert.ok(entries.every((item) => item.weight >= 0.6 && item.weight <= 3), 'weights stay in the scale the dictionary expects');
    assert.deepEqual((await scanProject(root, { name: 'Plant Sim' })).terms, terms, 'the same folder gives the same list');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('only name-like tokens are learned from what people type', () => {
  for (const good of ['NeuronLedger', 'neuronLedger', 'GPT5', 'LLM', 'OpenAI']) assert.ok(looksLikeTerm(good), good);
  for (const bad of ['the', 'Hello', 'JSON', 'README', 'getElementById', 'hello-world', 'x', 'abc123def456ghi']) assert.ok(!looksLikeTerm(bad), bad);
});

test('scan all projects scans each folder in turn, reports per project, and survives a missing folder or a failure', () => withDictionary(async (paths, _db, dir) => {
  const { scanProjects } = require('../lib/voice-scan-projects.ts');
  const folder = (name, files) => {
    const root = path.join(dir, name);
    for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); }
    return root;
  };
  const projects = [
    { id: 'visor', name: 'Visor', root: folder('visor', { 'src/ClankerBridge.js': 'class ClankerBridge {}\nnew ClankerBridge();', 'src/b.js': 'ClankerBridge;' }) },
    { id: 'plant', name: 'Plant Sim', root: folder('plant', { 'src/PlantModel.js': 'class PlantModel {}\nPlantModel;', 'src/b.js': 'PlantModel;' }) },
    { id: 'site', name: 'Website', root: path.join(dir, 'moved-away') },
    { id: 'plan', name: 'Planning', root: null },
  ];
  const progress = [];
  const first = await scanProjects(projects, { paths, onProgress: (text) => progress.push(text) });
  assert.deepEqual(progress, ['Scanning Visor (1 of 4)…', 'Scanning Plant Sim (2 of 4)…']);
  assert.deepEqual(first.report.map((item) => [item.name, item.status]), [['Visor', 'ok'], ['Plant Sim', 'ok'], ['Website', 'no-folder'], ['Planning', 'no-folder']]);
  assert.match(first.notice, /^Scanned 2 projects: added \d+ words, refreshed 0\. 2 had no folder\.$/);
  assert.equal(first.error, '');
  const visorWords = dictionary.listEnabledTerms(paths, 'visor');
  assert.ok(visorWords.includes('ClankerBridge') && visorWords.includes('Visor') && !visorWords.includes('PlantModel'), `each project gets its own words: ${visorWords}`);
  assert.ok(dictionary.listEnabledTerms(paths, 'plant').includes('PlantModel'));
  const again = await scanProjects(projects.slice(0, 2), { paths });
  assert.match(again.notice, /refreshed [1-9]/, 'a second scan refreshes instead of duplicating');
  assert.equal(dictionary.listTerms(paths).filter((item) => item.term === 'ClankerBridge').length, 1);
  const single = await scanProjects([projects[0]], { paths });
  assert.match(single.notice, /^Visor: read 2 files, added 0 words, refreshed \d+\.$/);
  const partial = await scanProjects([projects[0]], { paths, scan: async () => ({ entries: [], stats: { files: 0, truncated: true } }) });
  assert.equal(partial.report[0].removed, 0);
  assert.ok(dictionary.listEnabledTerms(paths, 'visor').includes('ClankerBridge'));
  assert.equal((await scanProjects([projects[2]], { paths })).error, 'That project has no folder to scan.');
  assert.equal((await scanProjects(projects.slice(2), { paths })).error, 'None of the projects has a folder to scan.');
  const broken = await scanProjects(projects.slice(0, 2), { paths, scan: async (root) => { if (root.endsWith('visor')) throw new Error('disk on fire'); return { entries: [{ term: 'Fine', weight: 2 }], stats: { files: 1, truncated: false } }; } });
  assert.deepEqual(broken.report.map((item) => item.status), ['error', 'ok'], 'one failure does not stop the others');
  assert.match(broken.notice, /1 could not be read/);
  assert.match((await scanProjects([projects[0]], { paths, scan: async () => { throw new Error('nope'); } })).error, /Could not scan Visor: nope/);
}));

test('voice scan applies the source read budget to manifests', () => withDictionary(async (_paths, _db, dir) => {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'OversizedManifest', description: 'x'.repeat(512) }));
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/AllowedManifest\n');
  const { terms, stats } = await scanProject(dir, { limits: { fileBytes: 128, totalBytes: 128 } });
  assert.ok(terms.includes('AllowedManifest'));
  assert.ok(!terms.includes('OversizedManifest'));
  assert.equal(stats.files, 1);
  assert.ok(stats.bytes <= 128);
}));

test('recurring terms stay unlearned, correction aliases persist, and project scans respect the refresh interval', () => withDictionary(async (paths, noDatabase, dir) => {
  const cold = await dictionary.vocabulary(paths, noDatabase, { projectId: 'clanker', projectName: 'Clanker Controller' });
  assert.deepEqual(cold.slice(0, 2), ['Clanker Controller', 'Clanker']);
  const prompt = dictionary.whisperPrompt(cold, { projectName: 'Clanker Controller' });
  assert.match(prompt, /^Clanker Controller, Clanker/);
  assert.ok(prompt.length <= dictionary.LIMITS.promptChars);

  const now = Date.UTC(2026, 10, 29);
  for (let i = 0; i < 3; i++) dictionary.recordUse(paths, 'use skill web-frontend-design\nReview the layout', { projectId: 'visor', now });
  assert.ok(!dictionary.listEnabledTerms(paths, 'visor').includes('web-frontend-design'));

  assert.ok(!dictionary.suggestions(paths).add.some(item => item.term === 'web-frontend-design'));

  dictionary.addTerm(paths, 'Clanker Controller', { projectId: 'visor' });
  dictionary.recordCorrection(paths, { term: 'Clanker Controller', misheard: 'Clinker Controller', projectId: 'visor', now: now + 2000 });
  assert.deepEqual(dictionary.learnedAliases(paths, 'visor', { now: now + 2000 }), [['Clinker Controller', 'Clanker Controller']]);

  const dirA = path.join(dir, 'a'); const dirB = path.join(dir, 'b');
  fs.mkdirSync(dirA); fs.mkdirSync(dirB);
  const reg = [{ id: 'a', name: 'Alpha', root: dirA }, { id: 'b', name: 'Beta', root: dirB }, { id: 'c', name: 'None', root: '' }];
  assert.deepEqual(dictionary.projectsNeedingScan(paths, reg, { now, priorityId: 'b' }).map((p) => p.id), ['b', 'a']);
  dictionary.applyScan(paths, 'b', [{ term: 'Beta', weight: 3 }]);
  assert.deepEqual(dictionary.projectsNeedingScan(paths, reg, { now: Date.now() + 1000, priorityId: 'b' }).map((p) => p.id), ['a']);
  assert.deepEqual(dictionary.projectsNeedingScan(paths, reg, { now: Date.now() + dictionary.AUTO_SCAN_INTERVAL_MS + 5000, priorityId: 'b' }).map((p) => p.id), ['b', 'a']);
}));

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { classify, parse, toXdgTrigger } = require('../webview-src/scripts/voice-hotkey.ts');
const { scanConflicts, parseKdeShortcuts, normalizeClankerHotkey } = require('../lib/hotkey-conflicts.ts');
const { createHotkeyDispatcher } = require('../lib/hotkey-dispatch.ts');
const { DictateSocket } = require('../lib/dictate-socket.ts');
const { ensureDesktopEntry } = require('../lib/linux-portal-shortcuts.ts');

test('voice-hotkey classify gives clear reasons and converts to XDG GlobalShortcuts triggers', () => {
  assert.equal(classify({ code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }).reason, 'bare-key');
  assert.equal(classify({ code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }).reason, 'shift-letter');
  assert.equal(classify({ code: 'ControlLeft', ctrlKey: true }).reason, 'modifier-only');
  assert.equal(classify({ code: 'Tab', ctrlKey: true }).reason, 'unsupported-key');
  const ok = classify({ code: 'Space', ctrlKey: true, altKey: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.combo, 'Ctrl+Alt+Space');
  assert.equal(toXdgTrigger('Ctrl+Alt+Space'), 'CTRL+ALT+space');
  assert.equal(toXdgTrigger('Win+F9'), 'LOGO+F9');
  assert.equal(parse('F9').xdg, 'F9');
});

test('hotkey-conflicts parses KDE kglobalshortcutsrc, user keybindings.json removals, extensions and VS Code defaults', () => {
  const kdeIni = [
    '[com.anthropic.Claude]',
    '_k_friendly_name=Claude',
    'toggle=Ctrl+Alt+Space,Ctrl+Alt+Space,Claude shortcut: Ctrl+Alt+Space',
    '[kwin]',
    '_k_friendly_name=KWin',
    'zoom=Meta++\\tMeta+=,none,Zoom In',
    'other=none,F9,Unassigned',
    '[dev.clanker.Controller]',
    '_k_friendly_name=Clanker Controller',
    'dictate=Ctrl+Alt+Space,none,Dictate',
  ].join('\n');

  const kde = parseKdeShortcuts(kdeIni);
  assert.ok(kde.some((e) => e.stroke === 'ctrl+alt+space' && e.owner === 'Claude'));
  assert.ok(kde.some((e) => e.stroke === 'meta++' && e.owner === 'KWin'));
  assert.ok(!kde.some((e) => e.owner === 'Clanker Controller'), 'skips own app-ID group');
  assert.ok(!kde.some((e) => e.stroke === 'f9'), 'ignores inactive default column when active is none');

  assert.equal(normalizeClankerHotkey('Ctrl+Alt+Space'), 'ctrl+alt+space');

  const claudeHit = scanConflicts({
    hotkey: 'Ctrl+Alt+Space',
    platform: 'linux',
    layers: { portalActive: true },
    sources: { kdeIniText: kdeIni, userJsonText: '[]', extensions: [] },
  });
  assert.equal(claudeHit.conflicts[0].source, 'KDE');
  assert.equal(claudeHit.conflicts[0].category, 'desktop-global');
  assert.match(claudeHit.conflicts[0].label, /Claude/);

  const f9EditorOnly = scanConflicts({
    hotkey: 'F9',
    platform: 'linux',
    layers: { editorOnly: true },
    sources: { kdeIniText: kdeIni, userJsonText: '[]', extensions: [] },
  });
  assert.equal(f9EditorOnly.conflicts.length, 0);

  const f9Win = scanConflicts({
    hotkey: 'F9',
    platform: 'win32',
    layers: { windowsGlobal: true },
    sources: { userJsonText: '[]', extensions: [] },
  });
  assert.ok(f9Win.conflicts.some((c) => c.label === 'Toggle Breakpoint' && c.category === 'editor-scoped'));
  assert.ok(f9Win.uncheckedSources.some((s) => /Other Windows apps/.test(s)));

  const f9Removed = scanConflicts({
    hotkey: 'F9',
    platform: 'win32',
    layers: { windowsGlobal: true },
    sources: {
      userJsonText: '// user removed F9\n[{ "key": "f9", "command": "-editor.debug.action.toggleBreakpoint" }]',
      extensions: [{ id: 'acme.ext', name: 'Acme', keybindings: { key: 'ctrl+k', command: 'acme.run' } }],
    },
  });
  assert.ok(!f9Removed.conflicts.some((c) => c.label === 'Toggle Breakpoint'));

  const ctrlK = scanConflicts({
    hotkey: 'Ctrl+K',
    platform: 'linux',
    layers: { editorOnly: true },
    sources: {
      kdeIniText: '',
      extensions: [{ id: 'acme.ext', name: 'Acme', keybindings: [{ key: 'ctrl+k ctrl+s', command: 'acme.save' }] }],
    },
  });
  assert.ok(ctrlK.conflicts.some((c) => c.category === 'chord-prefix'));
});

test('hotkey-dispatch deduplicates across sources within 250ms and probe swallows hits without recording', () => {
  let t = 1000;
  let recording = false;
  let begins = 0;
  let finishes = 0;
  const disp = createHotkeyDispatcher({
    mode: () => 'toggle',
    isRecording: () => recording,
    begin: () => { begins++; recording = true; },
    finish: () => { finishes++; recording = false; },
    cancel: () => { recording = false; },
    now: () => t,
  });

  // Same press arriving via windows + editor within 50ms only triggers once.
  assert.equal(disp.dispatch('windows', 'down').handled, 'action');
  assert.equal(begins, 1);
  t += 50;
  assert.equal(disp.dispatch('editor', 'down').handled, 'deduped');
  assert.equal(begins, 1);

  assert.equal(disp.armProbe().ok, false);
  t += 400;
  disp.dispatch('editor', 'down');
  assert.equal(finishes, 1);
  assert.equal(recording, false);

  // Arm probe: hits report source/phase and never start recording; trailing up after expiry is swallowed.
  const hits = [];
  const armed = disp.armProbe({ ttlMs: 15000, onHit: (h) => hits.push(h) });
  assert.equal(armed.ok, true);
  assert.equal(disp.dispatch('portal', 'down').handled, 'probe');
  assert.equal(begins, 1, 'probe never starts microphone');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, 'portal');
  t += 20000;
  assert.equal(disp.dispatch('portal', 'up').handled, 'swallowed-up');
  assert.equal(finishes, 1);
  disp.dispose();
});

test('hotkey-dispatch supports webview Hold to talk and upgrades editor-first down within dedupe window', async () => {
  let t = 1000;
  let recording = false;
  let begins = 0;
  let finishes = 0;
  let cancels = 0;
  const disp = createHotkeyDispatcher({
    mode: () => 'hold',
    isRecording: () => recording,
    begin: () => { begins++; recording = true; },
    finish: () => { finishes++; recording = false; },
    cancel: () => { cancels++; recording = false; },
    now: () => t,
  });

  // 1. Direct webview hold: down -> hold 600ms -> up finishes recording
  assert.equal(disp.dispatch('webview', 'down').handled, 'action');
  assert.equal(begins, 1);
  assert.equal(recording, true);
  t += 600;
  assert.equal(disp.dispatch('webview', 'up').handled, 'action');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(finishes, 1);
  assert.equal(recording, false);

  // 2. Editor keybinding fires 5ms before webview keydown: upgraded to Hold so keyup stops it
  t += 500;
  assert.equal(disp.dispatch('editor', 'down', { supportsHold: false }).handled, 'action');
  assert.equal(begins, 2);
  t += 5;
  assert.equal(disp.dispatch('webview', 'down', { supportsHold: true }).handled, 'deduped');
  assert.equal(begins, 2);
  t += 600;
  assert.equal(disp.dispatch('webview', 'up', { supportsHold: true }).handled, 'action');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(finishes, 2);
  assert.equal(cancels, 0);
  assert.equal(recording, false);
  disp.dispose();
});

test('DictateSocket relays portal down/up edges and ensureDesktopEntry writes valid desktop file', async (t) => {
  if (process.platform !== 'linux') return t.skip('Linux socket test');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-portal-sock-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const events = [];
  const sockFile = path.join(tmp, 'test.sock');
  const sock = new DictateSocket({
    file: sockFile,
    commands: {
      toggle: () => events.push('toggle'),
      portalDown: () => events.push('portalDown'),
      portalUp: () => events.push('portalUp'),
    },
  });
  assert.equal(sock.start(), true);
  t.after(() => sock.stop());

  const net = require('node:net');
  const sendLine = (line) => new Promise((resolve, reject) => {
    const c = net.createConnection(sockFile, () => c.write(`${line}\n`));
    let out = '';
    c.on('data', (d) => { out += d.toString(); });
    c.on('end', () => resolve(out.trim()));
    c.on('error', reject);
  });

  assert.equal(await sendLine('down portal'), 'ok');
  assert.equal(await sendLine('up portal'), 'ok');
  assert.equal(await sendLine('toggle'), 'ok');
  assert.deepEqual(events, ['portalDown', 'portalUp', 'toggle']);

  const desktop = ensureDesktopEntry({ scriptPath: '/home/u/.clanker/clanker-dictate', env: { XDG_DATA_HOME: tmp }, platform: 'linux' });
  const text = fs.readFileSync(desktop, 'utf8');
  assert.match(text, /Name=Clanker Controller/);
  assert.match(text, /NoDisplay=true/);
  assert.match(text, /Exec=\/home\/u\/\.clanker\/clanker-dictate/);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { learnedTerms, learnedCorrections } = require('../lib/voice-learn.ts');
const { pcmLevels, perceptualMicLevel, createMicMeter } = require('../lib/voice-capture.ts');

test('learnedTerms: a respelled mishearing is learned', () => {
  assert.deepEqual(learnedTerms('open the tech no matrix model', 'open the Tecnomatix model'), ['Tecnomatix']);
});

test('learnedTerms: a casing fix is learned', () => {
  assert.deepEqual(learnedTerms('write the simtalk method', 'write the SimTalk method'), ['SimTalk']);
});

test('learnedTerms: rephrasing and plain additions are not', () => {
  assert.deepEqual(learnedTerms('this looks fine to me', 'this looks great to me'), []);
  assert.deepEqual(learnedTerms('fix the bug', 'fix the bug in the router please'), []);
});

test('learnedTerms: inserted jargon and skills are ignored', () => {
  assert.deepEqual(learnedTerms('check the panel', 'check the chat-panel and useQuotaBridge'), ['chat-panel']);
});

test('learnedTerms: no change, no terms', () => {
  assert.deepEqual(learnedTerms('review the layout', 'review the layout web-frontend-design'), []);
  assert.deepEqual(learnedTerms('review the layout', 'use skill web-frontend-design\nreview the layout'), []);
  assert.deepEqual(learnedTerms('same text here', 'same text here'), []);
  assert.deepEqual(learnedTerms('', 'anything'), []);
});

test('learnedCorrections: captures multi-word proper names and phonetic mishearing aliases', () => {
  assert.deepEqual(learnedCorrections('open Clinker Controller now', 'open Clanker Controller now'), [
    { term: 'Clanker Controller', misheard: 'Clinker Controller' },
  ]);
  assert.deepEqual(learnedCorrections('run cloud code on this', 'run Claude Code on this'), [
    { term: 'Claude Code', misheard: 'cloud code' },
  ]);
  assert.deepEqual(learnedCorrections('switch to anti gravity', 'switch to Antigravity'), [
    { term: 'Antigravity', misheard: 'anti gravity' },
  ]);
});

test('pcmLevels: RMS and peak of 16-bit PCM', () => {
  const buffer = Buffer.alloc(8);
  [16384, -16384, 16384, -16384].forEach((v, i) => buffer.writeInt16LE(v, i * 2));
  assert.deepEqual(pcmLevels(buffer), { rms: 0.5, peak: 0.5 });
  assert.deepEqual(pcmLevels(Buffer.alloc(1)), { rms: 0, peak: 0 });
});

test('perceptualMicLevel: suppresses room noise but keeps ordinary speech visible', () => {
  assert.equal(perceptualMicLevel({ rms: 0.002, peak: 0.01 }), 0);
  const quietSpeech = perceptualMicLevel({ rms: 0.01, peak: 0.04 });
  const normalSpeech = perceptualMicLevel({ rms: 0.03, peak: 0.1 });
  assert.ok(quietSpeech > 0.25 && quietSpeech < 0.45);
  assert.ok(normalSpeech > quietSpeech && normalSpeech < 0.8);
  assert.equal(perceptualMicLevel({ rms: 0.08, peak: 0.4 }), 1);
});

test('perceptualMicLevel: rejects an isolated peak without RMS energy', () => {
  assert.equal(perceptualMicLevel({ rms: 0.002, peak: 1 }), 0);
});

test('createMicMeter: stays at 0 on hot-mic room noise and tracks voice dynamics cleanly', () => {
  const makeChunk = (amp, freq = 600, dc = 0) => {
    const buf = Buffer.alloc(512);
    for (let i = 0; i < 256; i++) {
      const sample = Math.max(-1, Math.min(1, dc + amp * Math.sin((2 * Math.PI * freq * i) / 16000)));
      buf.writeInt16LE(Math.round(sample * 32767), i * 2);
    }
    return buf;
  };
  // Hot wireless mic: steady 0.14 ambient room tone + 0.10 DC offset must settle to 0 in silence.
  const hot = createMicMeter();
  for (let i = 0; i < 12; i++) hot(makeChunk(0.14, 500, 0.1));
  const silent = hot(makeChunk(0.14, 500, 0.1));
  assert.equal(silent.level, 0, 'hot-mic silence settles to 0');
  assert.equal(silent.displayLevel, 0);
  const spoken = hot(makeChunk(0.55, 650, 0.1));
  assert.ok(spoken.level > 0.5, `hot-mic speech rises clearly (got ${spoken.level})`);
  const held = Array.from({ length: 60 }, () => hot(makeChunk(0.55, 650, 0.1))).at(-1);
  const accented = hot(makeChunk(0.83, 650, 0.1));
  assert.ok(held.displayLevel > 0.35, 'a sustained syllable does not become room noise');
  assert.ok(accented.displayLevel > held.displayLevel + 0.08 && accented.displayLevel < 1, 'loud accents keep visible headroom');
  const paused = hot(makeChunk(0.14, 500, 0.1));
  assert.equal(paused.level, 0, 'pausing after speech drops back to 0');

  const quiet = createMicMeter();
  for (let i = 0; i < 6; i++) quiet(makeChunk(0.002, 500, 0));
  assert.equal(quiet(makeChunk(0.002, 500, 0)).level, 0);
  const quietSpoken = quiet(makeChunk(0.04, 650, 0));
  assert.ok(quietSpoken.level > 0.3 && quietSpoken.level < 0.9, `quiet-mic speech visible (got ${quietSpoken.level})`);
});


test('learnedCorrections: only words dictation or Polish wrote can be learned', () => {
  const dictated = 'open the technomatrix model';
  assert.deepEqual(learnedTerms('the technomatrix model', 'the Tecnomatix model', dictated), ['Tecnomatix']);
  assert.deepEqual(learnedTerms('check Controls now', 'check Auto now', dictated), []);
  assert.deepEqual(learnedTerms('the technomatrix model', 'the Tecnomatix model', ''), []);
});

test('learnedCorrections: editing the anchor of a pasted link is not a correction', () => {
  const link = 'https://clanker-dev-dashboard.example.workers.dev/atlas/';
  assert.deepEqual(learnedTerms(`update ${link}#controls so`, `update ${link}#auto so`), []);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanProject } = require('../lib/voice-scan.ts');

const project = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-scan-'));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
};

test('a scan finds the project name, packages and its own identifiers, not ordinary words or API calls', async () => {
  const root = project({
    'package.json': JSON.stringify({ name: 'visor-app', dependencies: { astro: '^5', '@astrojs/tailwind': '^6', 'left-pad': '1' } }),
    'src/PlantSimulator.ts': 'export class PlantSimulator { runTick() { document.getElementById("x").addEventListener("click", handleBufferDeadlock); } }\nfunction handleBufferDeadlock() {}',
    'src/other.js': 'import { PlantSimulator } from "./PlantSimulator"; const sim = new PlantSimulator(); handleBufferDeadlock(sim); oneOffLocalName();',
    'node_modules/dep/index.js': 'class ShouldNeverAppear {} ShouldNeverAppear; ShouldNeverAppear;',
    '.env': 'SecretToken=abc',
  });
  try {
    const { terms, stats } = await scanProject(root, { name: 'Visor' });
    assert.equal(terms[0], 'Visor');
    for (const wanted of ['astro', 'astrojs', 'tailwind', 'PlantSimulator', 'handleBufferDeadlock']) assert.ok(terms.includes(wanted), `${wanted} in ${terms}`);
    for (const unwanted of ['getElementById', 'addEventListener', 'ShouldNeverAppear', 'oneOffLocalName', 'SecretToken', 'left']) assert.ok(!terms.includes(unwanted), `${unwanted} not in ${terms}`);
    assert.equal(stats.truncated, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a scan stops at its limits on a big project', async () => {
  const files = {};
  for (let index = 0; index < 40; index++) files[`src/file${index}.js`] = `class SharedWidgetThing {}\nSharedWidgetThing; helperThing${index}Value();\n`;
  const root = project(files);
  try {
    const capped = await scanProject(root, { limits: { files: 10, terms: 5 } });
    assert.equal(capped.stats.truncated, true);
    assert.ok(capped.stats.files <= 10);
    assert.ok(capped.terms.length <= 5);
    assert.ok(capped.terms.includes('SharedWidgetThing'));
    assert.equal((await scanProject(root, { limits: { fileBytes: 10 } })).stats.files, 0, 'files over the size cap are skipped');
    assert.deepEqual((await scanProject(path.join(root, 'missing'))).terms, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a scan keeps doc proper nouns even when code uses them in lowercase, extracts project brand words, and skips noise', async () => {
  const root = project({
    'src/app.js': 'const clanker = 1; const antigravity = 2; const codex = 3; const cpu = 4; const dom = 5; console.log(clanker, antigravity, codex, cpu, dom);',
    'src/more.js': 'const x = { clanker: 1, antigravity: 2, codex: 3 }; const CPU = 1; const DOM = 2; const UTC = 3; SyntaxError; ResizeObserver;',
    'docs/a.md': 'We build Clanker Controller to drive Codex and Antigravity inside Dynamic Island.\nUses CPU and DOM metrics.\n',
    'docs/b.md': 'Inside Clanker Controller, both Codex and Antigravity run in Dynamic Island.\nChecking CPU and DOM stats.\n',
    'docs/c.md': 'Users open Clanker Controller for Codex and Antigravity with Dynamic Island.\nLogs CPU and DOM.\n',
    'docs/d.md': 'Switch between Codex and Antigravity directly in Clanker.\nAlso Clanker works offline.\n',
  });
  try {
    const { terms } = await scanProject(root, { name: 'Clanker Controller' });
    assert.equal(terms[0], 'Clanker Controller');
    for (const wanted of ['Clanker', 'Codex', 'Antigravity', 'Dynamic Island']) assert.ok(terms.includes(wanted), `${wanted} in ${terms}`);
    for (const unwanted of ['Controller', 'Island', 'CPU', 'DOM', 'UTC', 'SyntaxError', 'ResizeObserver']) assert.ok(!terms.includes(unwanted), `${unwanted} not in ${terms}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { DictateSocket, socketPath } = require('../lib/dictate-socket.ts');

const send = (file, text) => new Promise((resolve, reject) => {
  const client = net.createConnection(file, () => client.write(text));
  let out = '';
  client.setEncoding('utf8');
  client.on('data', (chunk) => { out += chunk; });
  client.on('end', () => resolve(out));
  client.on('error', reject);
});
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dictate-'));
const linux = process.platform === 'linux';

test('socketPath is per user and per window, and can be overridden', () => {
  assert.equal(socketPath({ CLANKER_DICTATE_SOCKET: '/x/y.sock' }), '/x/y.sock');
  assert.match(path.basename(socketPath({ XDG_RUNTIME_DIR: os.tmpdir() })), new RegExp(`^clanker-dictate-.+-${process.pid}\\.sock$`));
});

test('a toggle line runs the command and an unknown line does not', { skip: !linux && 'Linux only (Unix socket and bash script)' }, async () => {
  const dir = tmp();
  const file = path.join(dir, 'clanker-dictate-1-1.sock');
  let toggles = 0;
  const socket = new DictateSocket({ file, commands: { toggle: () => { toggles++; } } });
  assert.equal(socket.start(), true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await send(file, 'toggle\n'), 'ok\n');
  assert.equal(await send(file, 'delete everything\n'), 'unknown\n');
  assert.equal(toggles, 1);
  socket.stop();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.existsSync(file), false, 'closing the window removes its socket');
});

test('a failing command is reported, not thrown', { skip: !linux && 'Linux only (Unix socket and bash script)' }, async () => {
  const file = path.join(tmp(), 'clanker-dictate-1-2.sock');
  const errors = [];
  const socket = new DictateSocket({ file, commands: { toggle: () => Promise.reject(new Error('mic busy')) }, onError: (reason) => errors.push(reason) });
  socket.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await send(file, 'toggle\n'), 'ok\n');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(errors, ['mic busy']);
  socket.stop();
});

test('sockets of dead windows are swept, live ones are kept', { skip: !linux && 'Linux only (Unix socket and bash script)' }, () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'clanker-dictate-1-999999999.sock'), '');
  fs.writeFileSync(path.join(dir, `clanker-dictate-1-${process.ppid}.sock`), '');
  fs.writeFileSync(path.join(dir, 'clanker-dictate-2-999999998.sock'), '');
  const socket = new DictateSocket({ file: path.join(dir, 'clanker-dictate-1-5.sock'), commands: {} });
  socket.start();
  assert.deepEqual(fs.readdirSync(dir).filter((name) => !name.endsWith('-5.sock')).sort(), [`clanker-dictate-1-${process.ppid}.sock`, 'clanker-dictate-2-999999998.sock'].sort());
  socket.stop();
});

test('it does nothing off Linux', () => {
  const socket = new DictateSocket({ file: path.join(tmp(), 'x.sock'), commands: {}, platform: 'win32' });
  assert.equal(socket.start(), false);
});

test('the shortcut script reaches the window used last and skips dead sockets', { skip: !linux && 'Linux only (Unix socket and bash script)' }, async () => {
  const dir = tmp();
  const script = path.join(__dirname, '..', 'lib', 'clanker-dictate');
  const uid = process.getuid();
  const hits = [];
  // Real pids, because a socket whose pid is gone is swept when another window starts.
  const older = new DictateSocket({ file: path.join(dir, `clanker-dictate-${uid}-${process.ppid}.sock`), commands: { toggle: () => hits.push('older') } });
  const newer = new DictateSocket({ file: path.join(dir, `clanker-dictate-${uid}-${process.pid}.sock`), commands: { toggle: () => hits.push('newer') } });
  const run = () => new Promise((resolve) => execFile('bash', [script], { env: { ...process.env, XDG_RUNTIME_DIR: dir, CLANKER_DICTATE_SOCKET: '' } }, (error) => resolve(error ? error.code : 0)));
  try {
    older.start(); newer.start();
    await new Promise((resolve) => setTimeout(resolve, 80));
    fs.writeFileSync(path.join(dir, `clanker-dictate-${uid}-1.sock`), ''); // not a socket
    await new Promise((resolve) => setTimeout(resolve, 20));
    older.touch();
    assert.equal(await run(), 0);
    assert.deepEqual(hits, ['older']);
  } finally { older.stop(); newer.stop(); }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await run(), 1, 'with no window listening the script fails');
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /notify-send/, 'never shows a desktop popup when no window is listening');
});

test('the shortcut script is published to a fixed path, executable, and left alone when unchanged', { skip: !linux && 'Linux only' }, () => {
  const home = tmp();
  const file = require('../lib/dictate-socket.ts').publishScript({ home });
  assert.equal(file, path.join(home, 'clanker-dictate'));
  assert.ok(fs.statSync(file).mode & 0o100, 'executable');
  const before = fs.statSync(file).mtimeMs;
  require('../lib/dictate-socket.ts').publishScript({ home });
  assert.equal(fs.statSync(file).mtimeMs, before);
  assert.equal(require('../lib/dictate-socket.ts').publishScript({ home, platform: 'win32' }), null);
});

})();
