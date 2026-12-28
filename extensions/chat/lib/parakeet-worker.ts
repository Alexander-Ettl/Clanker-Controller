'use strict';

// Runs NVIDIA's Parakeet in a process of its own: the model takes about 1 GB, a crash must not reach the editor, and
// loaded once it answers in a fraction of a second. Started by `parakeet.ts` in the folder of the model, so every path
// that the native library sees is relative and an umlaut in the user name cannot get in the way.

const RATE = 16000;
/** Memory and time grow steeply with the length of one piece, so longer recordings are cut at pauses. */
const PIECE_SECONDS = 25;
const PAD = Math.round(0.2 * RATE);

type Span = [start: number, end: number];

/** Joins stretches of speech to pieces up to `limit` samples. The pauses inside a piece stay, which helps the punctuation. */
function pieces(speech: Span[], total: number, limit = PIECE_SECONDS * RATE): Span[] {
  const out: Span[] = [];
  for (const [start, end] of speech) {
    const last = out.at(-1);
    if (last && end - last[0] <= limit) last[1] = end;
    else out.push([start, end]);
  }
  return out.map(([start, end]) => [Math.max(0, start - PAD), Math.min(total, end + PAD)]);
}

/** 16-bit mono WAV at 16 kHz, which is what Clanker records. */
function samplesOf(wav: Buffer): Float32Array {
  const fmt = wav.indexOf('fmt '), data = wav.indexOf('data');
  if (fmt < 0 || data < 0 || wav.readUInt16LE(fmt + 10) !== 1 || wav.readUInt32LE(fmt + 12) !== RATE || wav.readUInt16LE(fmt + 22) !== 16) {
    throw new Error('Parakeet needs a 16 kHz mono recording.');
  }
  const start = data + 8;
  const count = Math.min(wav.readUInt32LE(data + 4), wav.length - start) >> 1;
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) samples[i] = wav.readInt16LE(start + 2 * i) / 32768;
  return samples;
}

function load({ addon: file, vad, threads }: { addon: string; vad: string; threads: number }): (wav: Buffer) => string {
  const addon = require(file);
  const model = addon.createOfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx' },
      tokens: 'tokens.txt', numThreads: threads, provider: 'cpu', modelType: 'nemo_transducer', debug: 0,
    },
  });
  if (!model) throw new Error('The model could not be loaded.');
  const decode = (samples: Float32Array): string => {
    const stream = addon.createOfflineStream(model);
    addon.acceptWaveformOffline(stream, { samples, sampleRate: RATE });
    addon.decodeOfflineStream(model, stream);
    return String(JSON.parse(addon.getOfflineStreamResultAsJson(stream)).text || '').trim();
  };
  const speechIn = (samples: Float32Array): Span[] => {
    const detector = addon.createVoiceActivityDetector({
      sileroVad: { model: vad, threshold: 0.4, minSilenceDuration: 0.4, minSpeechDuration: 0.2, maxSpeechDuration: 20, windowSize: 512 },
      sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: 0,
    }, 60);
    const spans: Span[] = [];
    const drain = () => {
      for (; !addon.voiceActivityDetectorIsEmpty(detector); addon.voiceActivityDetectorPop(detector)) {
        // `false`: Electron does not allow memory that belongs to the library.
        const found = addon.voiceActivityDetectorFront(detector, false);
        spans.push([found.start, found.start + found.samples.length]);
      }
    };
    for (let i = 0; i + 512 <= samples.length; i += 512) {
      addon.voiceActivityDetectorAcceptWaveform(detector, samples.subarray(i, i + 512));
      drain();
    }
    addon.voiceActivityDetectorFlush(detector);
    drain();
    return spans;
  };
  return (wav) => {
    const samples = samplesOf(wav);
    if (samples.length <= PIECE_SECONDS * RATE) return samples.length ? decode(samples) : '';
    return pieces(speechIn(samples), samples.length).map(([start, end]) => decode(samples.slice(start, end))).filter(Boolean).join(' ');
  };
}

if (process.send) {
  let transcribe: ((wav: Buffer) => string) | null = null;
  let failure = '';
  const jobs: { id: number; wav: Buffer }[] = [];
  let busy = false;
  // One job per turn of the event loop, so that a cancellation is read before the next one starts.
  const next = () => {
    const job = jobs.shift();
    busy = Boolean(job);
    if (!job) return;
    try {
      if (!transcribe) throw new Error(failure);
      process.send!({ id: job.id, text: transcribe(Buffer.from(job.wav)) });
    } catch (error) {
      process.send!({ id: job.id, error: (error as Error)?.message || String(error) });
    }
    setImmediate(next);
  };
  process.on('message', (message: any) => {
    if (message.load) {
      try { transcribe = load(message.load); } catch (error) { failure = `Parakeet could not start: ${(error as Error)?.message || error}`; }
    } else if (message.cancel) {
      const at = jobs.findIndex((job) => job.id === message.cancel);
      if (at >= 0) jobs.splice(at, 1);
    } else {
      jobs.push(message);
      if (!busy) { busy = true; setImmediate(next); }
    }
  });
  process.on('disconnect', () => process.exit(0));
}

module.exports = { pieces, samplesOf };
