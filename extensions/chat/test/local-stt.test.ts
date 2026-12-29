'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  DEFAULT_LOCAL_MODEL,
  LOCAL_STT_MODELS,
  LocalSttManager,
  cleanWhisperTranscript,
  modelById,
  modelDownloadUrl,
  modelFiles,
  pickWindowsReleaseAsset,
  resolveLocalSttDir,
  staysLoaded,
} = require('../lib/local-stt.ts');
const { Parakeet } = require('../lib/parakeet.ts');
const { pieces, samplesOf } = require('../lib/parakeet-worker.ts');
const { pcmToWav } = require('../lib/voice-live.ts');
const { DictationPipeline, newRecordingDir, trimSilence, withSilenceTrim } = require('../lib/voice-archive.ts');

const mkTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-local-stt-'));

function fakeSpawn({ stdout = '', stderr = '', code = 0, calls = [] } = {}) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout, 'utf8'));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr, 'utf8'));
      child.emit('close', code);
    });
    return child;
  };
}

test('model catalog offers curated NVIDIA Parakeet default plus Whisper fallbacks with ratings', () => {
  const english = LOCAL_STT_MODELS.filter((m) => m.group === 'english');
  const multilingual = LOCAL_STT_MODELS.filter((m) => m.group === 'multilingual');
  assert.equal(DEFAULT_LOCAL_MODEL, 'parakeet-tdt-0.6b-v3');
  assert.ok(english.length >= 1, 'at least one English-only model');
  assert.ok(multilingual.length >= 2, 'at least two Multilingual models');
  assert.ok(english.every((m) => m.language === 'en'));
  assert.ok(multilingual.every((m) => m.language === 'auto'));
  assert.equal(modelById('unknown-model').id, DEFAULT_LOCAL_MODEL);
  assert.equal(modelById('small.en').id, DEFAULT_LOCAL_MODEL, 'removed legacy IDs fall back to default');
  assert.equal(LOCAL_STT_MODELS[0].id, DEFAULT_LOCAL_MODEL);
  for (const model of LOCAL_STT_MODELS) {
    assert.ok(model.quality >= 1 && model.quality <= 5);
    assert.ok(model.speed >= 1 && model.speed <= 5);
    assert.ok(model.footprint >= 1 && model.footprint <= 5);
    assert.ok(typeof model.languages === 'string' && model.languages.length > 0);
  }
  for (const model of LOCAL_STT_MODELS.filter((entry) => !entry.engine)) {
    assert.match(modelDownloadUrl(model), /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/main\/ggml-.*\.bin$/);
  }
});

test('resolveLocalSttDir uses non-synced local user cache paths per platform and supports override', () => {
  const linuxDir = resolveLocalSttDir({ env: { XDG_CACHE_HOME: '/home/user/.cache' }, platform: 'linux', homedir: '/home/user' });
  assert.equal(linuxDir, path.join('/home/user/.cache', 'clanker-controller', 'local-stt'));

  const winDir = resolveLocalSttDir({ env: { LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local' }, platform: 'win32', homedir: 'C:\\Users\\user' });
  assert.ok(winDir.includes('clanker-controller') && winDir.endsWith('local-stt'));

  const override = resolveLocalSttDir({ env: { CLANKER_LOCAL_STT_DIR: '/tmp/custom-stt' }, platform: 'linux', homedir: '/home/user' });
  assert.equal(override, path.resolve('/tmp/custom-stt'));
});

test('pickWindowsReleaseAsset selects matching architecture zip', () => {
  const assets = [
    { name: 'whisper-bin-Win32.zip', browser_download_url: 'https://example.test/win32.zip' },
    { name: 'whisper-bin-x64.zip', browser_download_url: 'https://example.test/x64.zip' },
    { name: 'whisper-bin-arm64.zip', browser_download_url: 'https://example.test/arm64.zip' },
  ];
  assert.equal(pickWindowsReleaseAsset(assets, 'x64')?.name, 'whisper-bin-x64.zip');
  assert.equal(pickWindowsReleaseAsset(assets, 'arm64')?.name, 'whisper-bin-arm64.zip');
});

test('cleanWhisperTranscript strips non-speech markers and normalizes spacing', () => {
  assert.equal(cleanWhisperTranscript('  [BLANK_AUDIO] Hello   world. (silence)\n\n\nSecond line.  '), 'Hello world.\n\nSecond line.');
  assert.equal(cleanWhisperTranscript('[BLANK_AUDIO]'), '');
});

test('LocalSttManager downloads model atomically, reports progress, transcribes with prompt/language, and removes model', async () => {
  const root = mkTempDir();
  const fakeRuntime = path.join(root, 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli');
  fs.mkdirSync(path.dirname(fakeRuntime), { recursive: true });
  fs.writeFileSync(fakeRuntime, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const progressEvents = [];
  const spawnCalls = [];
  const fakeModelBytes = Buffer.from('GGML-FAKE-WEIGHTS-DATA');
  const fetchImpl = async (url) => {
    assert.equal(url, modelDownloadUrl(modelById('small')));
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(fakeModelBytes.length) : null) },
      async arrayBuffer() { return fakeModelBytes; },
    };
  };

  const manager = new LocalSttManager({
    rootDir: root,
    fetchImpl,
    spawnImpl: fakeSpawn({ stdout: '  Fix Clanker Controller cursor insertion. [BLANK_AUDIO]\n', calls: spawnCalls }),
    onChange: () => {
      if (manager.progress) progressEvents.push(manager.progress);
    },
  });

  try {
    assert.equal(manager.snapshot('small').ready, false);
    assert.equal(manager.snapshot('small').runtime.installed, true);

    const installed = await manager.install('small');
    assert.deepEqual(installed, { ok: true, model: 'small' });
    assert.equal(manager.snapshot('small').ready, true);
    assert.ok(progressEvents.length >= 1, 'emitted install progress');
    assert.equal(fs.existsSync(`${manager.modelPath('small')}.tmp`), false, 'no leftover .tmp file');

    const wav = path.join(root, 'sample.wav');
    fs.writeFileSync(wav, Buffer.alloc(64));
    const text = await manager.transcribe(wav, { modelId: 'small', language: 'en', vocabularyPrompt: 'Clanker, Visor' });
    assert.equal(text, 'Fix Clanker Controller cursor insertion.');
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].command, fakeRuntime);
    assert.ok(spawnCalls[0].args.includes('-l'));
    assert.equal(spawnCalls[0].args[spawnCalls[0].args.indexOf('-l') + 1], 'en');
    assert.equal(spawnCalls[0].args[spawnCalls[0].args.indexOf('--prompt') + 1], 'Clanker, Visor');

    manager.removeModel('small');
    assert.equal(manager.snapshot('small').ready, false);
    await assert.rejects(() => manager.transcribe(wav, { modelId: 'small' }), /not downloaded yet/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('LocalSttManager uses language=auto for multilingual models and reports actionable error when Unix build tools are missing', async () => {
  const root = mkTempDir();
  const calls = [];
  try {
    const unixMissingTools = new LocalSttManager({
      rootDir: root,
      platform: 'linux',
      env: { PATH: '' },
      fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('x') }),
    });
    const res = await unixMissingTools.install('small');
    assert.equal(res.ok, false);
    assert.match(res.error, /Missing build tools to compile whisper-cli/i);

    const fakeRuntime = path.join(root, 'bin', 'whisper-cli');
    fs.mkdirSync(path.dirname(fakeRuntime), { recursive: true });
    fs.writeFileSync(fakeRuntime, 'stub');
    const manager = new LocalSttManager({
      rootDir: root,
      platform: 'linux',
      env: { PATH: '' },
      spawnImpl: fakeSpawn({ stdout: 'Hallo Welt\n', calls }),
    });
    fs.mkdirSync(path.dirname(manager.modelPath('small')), { recursive: true });
    fs.writeFileSync(manager.modelPath('small'), Buffer.from('weights'));
    const wav = path.join(root, 'de.wav');
    fs.writeFileSync(wav, Buffer.alloc(64));

    const out = await manager.transcribe(wav, { modelId: 'small' });
    assert.equal(out, 'Hallo Welt');
    assert.equal(calls[0].args[calls[0].args.indexOf('-l') + 1], 'auto');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('local dictation pipeline runs completely offline without GROQ_API_KEY and supports WAV silence trimming', async () => {
  const root = mkTempDir();
  const prevGroq = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    const fakeRuntime = path.join(root, 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli');
    fs.mkdirSync(path.dirname(fakeRuntime), { recursive: true });
    fs.writeFileSync(fakeRuntime, 'stub');
    const manager = new LocalSttManager({
      rootDir: root,
      spawnImpl: fakeSpawn({ stdout: 'Fully local dictation works without Groq.' }),
    });
    fs.mkdirSync(path.dirname(manager.modelPath('small')), { recursive: true });
    fs.writeFileSync(manager.modelPath('small'), Buffer.from('weights'));

    const recDir = newRecordingDir(path.join(root, 'voice'));
    fs.writeFileSync(path.join(recDir, 'seg-000.wav'), Buffer.alloc(128));

    const pipeline = new DictationPipeline(recDir, {
      transcribe: withSilenceTrim((file) => manager.transcribe(file, { modelId: 'small' }), { format: 'wav' }),
      clean: async (text) => text,
      split: (text) => [text],
    });
    const result = await pipeline.finish();
    assert.equal(result.failed.length, 0);
    assert.equal(result.cleaned, 'Fully local dictation works without Groq.');

    // Verify trimSilence(..., { format: 'wav' }) requests PCM WAV output rather than FLAC when triggered.
    const bigWav = path.join(root, 'big.wav');
    fs.writeFileSync(bigWav, Buffer.alloc(256));
    const trimCalls = [];
    const trimmed = await trimSilence(bigWav, {
      minBytes: 100,
      format: 'wav',
      spawnImpl: (cmd, args) => {
        trimCalls.push({ cmd, args });
        const outFile = args[args.length - 1];
        fs.writeFileSync(outFile, Buffer.alloc(128));
        const child = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        process.nextTick(() => {
          child.stderr.emit('data', Buffer.from('size=1kB time=00:00:02.00 bitrate=256kbits/s'));
          child.emit('close', 0);
        });
        return child;
      },
    });
    assert.equal(trimmed.temp, true);
    assert.ok(trimmed.file.endsWith('.wav'));
    assert.ok(trimCalls[0].args.includes('pcm_s16le'));
    fs.rmSync(trimmed.file, { force: true });
  } finally {
    if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('settings offer every on-device model', () => {
  const properties = Object.assign({}, ...[require('../package.json').contributes.configuration].flat().map((entry) => entry.properties));
  assert.deepEqual([...properties['aiChatPanel.voiceLocalModel'].enum].sort(), LOCAL_STT_MODELS.map((model) => model.id).sort());
});

test('Parakeet models come from fixed revisions with a size and checksum for every file', () => {
  const parakeet = LOCAL_STT_MODELS.filter((model) => model.engine === 'sherpa');
  assert.deepEqual(parakeet.map((model) => [model.id, model.group]), [['parakeet-tdt-0.6b-v3', 'multilingual'], ['parakeet-unified-en-0.6b', 'english']]);
  for (const part of parakeet.flatMap(modelFiles)) {
    assert.match(part.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
    assert.match(part.sha256, /^[0-9a-f]{64}$/);
    assert.ok(part.bytes > 0);
  }
});

test('Parakeet cuts long recordings at pauses and keeps the pauses inside a piece', () => {
  const second = 16000, pad = 3200;
  assert.deepEqual(pieces([[second, 5 * second], [6 * second, 20 * second], [21 * second, 30 * second]], 31 * second),
    [[second - pad, 20 * second + pad], [21 * second - pad, 30 * second + pad]]);
  assert.deepEqual(pieces([[0, second]], second), [[0, second]], 'never reaches past the recording');
  assert.deepEqual(pieces([], second), []);
});

test('Parakeet reads what the recorder writes and refuses other sound files', () => {
  const pcm = Buffer.alloc(4); pcm.writeInt16LE(16384, 0); pcm.writeInt16LE(-32768, 2);
  assert.deepEqual([...samplesOf(pcmToWav(pcm))], [0.5, -1]);
  assert.throws(() => samplesOf(pcmToWav(pcm, 48000)), /16 kHz mono/);
  assert.throws(() => samplesOf(Buffer.from('no sound')), /16 kHz mono/);
  const open = pcmToWav(pcm); open.writeUInt32LE(0xffffffff, 40); // the size a recorder writes when it is cut off
  assert.equal(samplesOf(open).length, 2);
});

function fakeFork(log) {
  return (file, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, { options, sent: [], killed: false, ref() {}, unref() {}, channel: { ref() {}, unref() {} }, send(message) { child.sent.push(message); }, kill() { child.killed = true; } });
    log.push(child);
    return child;
  };
}

test('Parakeet stays loaded between recordings, drops cancelled ones and lets go after a while', async () => {
  const children = [];
  const parakeet = new Parakeet({ forkImpl: fakeFork(children), idleMs: 30 });
  const model = { addon: '/stt/sherpa/sherpa-onnx.node', vad: '/stt/sherpa/silero_vad.onnx', modelDir: '/stt/models/a' };
  parakeet.warm(model);
  const first = parakeet.transcribe(model, Buffer.from('1'));
  const stop = new AbortController();
  const dropped = parakeet.transcribe(model, Buffer.from('2'), stop.signal);
  stop.abort();
  await assert.rejects(dropped, { name: 'AbortError' });
  assert.equal(children.length, 1, 'one process for all of them');
  const [child] = children;
  assert.equal(child.options.cwd, model.modelDir);
  assert.equal(child.sent[0].load.vad, path.join('..', '..', 'sherpa', 'silero_vad.onnx'));
  assert.deepEqual(child.sent.at(-1), { cancel: 2 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(child.killed, false, 'not while something is still being transcribed');
  child.emit('message', { id: 1, text: 'Hello.' });
  assert.equal(await first, 'Hello.');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(child.killed, true);

  const failing = parakeet.transcribe(model, Buffer.from('3'));
  assert.equal(children.length, 2, 'starts again when it is needed');
  children[1].emit('message', { id: 3, error: 'Parakeet could not start: x' });
  await assert.rejects(failing, /could not start/);
  const lost = parakeet.transcribe(model, Buffer.from('4'));
  children[1].emit('exit', 1);
  await assert.rejects(lost, /stopped unexpectedly/);
  const switched = parakeet.transcribe({ ...model, modelDir: '/stt/models/b' }, Buffer.from('5'));
  assert.equal(children.length, 3);
  parakeet.stop();
  await assert.rejects(switched, /was stopped/);
});

test('Parakeet needs its own runtime and every file of the model', async () => {
  const root = mkTempDir();
  const calls = [];
  const parakeet = { key: '', warm: (model) => calls.push(['warm', model]), stop: () => calls.push(['stop']), transcribe: async (model, wav) => { calls.push(['transcribe', model, wav]); return 'Thank you.'; } };
  try {
    const manager = new LocalSttManager({ rootDir: root, platform: 'linux', arch: 'x64', parakeet });
    const id = 'parakeet-tdt-0.6b-v3';
    manager.warm(id);
    await assert.rejects(() => manager.transcribe('a.wav', { modelId: id }), /sherpa-onnx\) is not installed/);
    fs.mkdirSync(manager.sherpaDir(), { recursive: true });
    fs.writeFileSync(manager.sherpaAddon(), '');
    await assert.rejects(() => manager.transcribe('a.wav', { modelId: id }), /not downloaded yet/);
    for (const part of manager.modelParts(modelById(id))) {
      fs.mkdirSync(path.dirname(part.file), { recursive: true });
      fs.closeSync(fs.openSync(part.file, 'w'));
      assert.equal(manager.isModelInstalled(id), false);
      fs.truncateSync(part.file, part.bytes); // sparse, takes no space
    }
    assert.equal(manager.snapshot(id).ready, true);
    assert.equal(manager.snapshot(id).runtime.name, 'sherpa-onnx');
    assert.equal(manager.snapshot('small').ready, false, 'whisper.cpp is a separate install');
    assert.deepEqual([staysLoaded(id), staysLoaded('small'), staysLoaded('')], [true, false, true]);
    assert.deepEqual(calls, []);
    manager.warm('small');
    manager.warm(id);
    assert.deepEqual(calls.map(([name, model]) => [name, model.modelDir]), [['warm', manager.modelPath(id)]]);

    const wav = path.join(root, 'take.wav');
    fs.writeFileSync(wav, 'from a file');
    assert.equal(await manager.transcribe(wav, { modelId: id, vocabularyPrompt: 'Clanker' }), 'Thank you.');
    assert.equal(await manager.transcribe(Buffer.from('from memory'), { modelId: id }), 'Thank you.');
    assert.deepEqual(calls.slice(1).map((call) => String(call[2])), ['from a file', 'from memory']);

    parakeet.key = manager.modelPath(id);
    manager.removeModel(id);
    assert.equal(calls.at(-1)[0], 'stop');
    assert.equal(fs.existsSync(manager.modelPath(id)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a damaged Parakeet download is refused and leaves nothing behind', async () => {
  const root = mkTempDir();
  try {
    const fetchImpl = async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from('not the file') });
    const manager = new LocalSttManager({ rootDir: root, platform: 'linux', arch: 'x64', fetchImpl });
    const result = await manager.install('parakeet-tdt-0.6b-v3');
    assert.equal(result.ok, false);
    assert.match(result.error, /damaged/);
    assert.deepEqual(fs.readdirSync(root), []);
    const other = await new LocalSttManager({ rootDir: root, platform: 'linux', arch: 'arm', fetchImpl }).install('parakeet-tdt-0.6b-v3');
    assert.match(other.error, /not available for this computer/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
