#!/usr/bin/env node
// Run locally on consented or synthetic 16 kHz mono WAV clips. Only --groq uploads audio.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { LOCAL_STT_MODELS, LocalSttManager } from '../extensions/chat/lib/local-stt.js';
import { withSilenceTrim } from '../extensions/chat/lib/voice-archive.js';
import { transcribeAudio } from '../packages/voice-router/lib/groq-client.mjs';

const manifest = process.argv[2];
const useGroq = process.argv.includes('--groq');
const option = name => process.argv.find(arg => arg.startsWith(name + '='))?.slice(name.length + 1);
const speakerConfig = option('--speaker-config');
const localModel = option('--local-model');
const speakerFilter = fileURLToPath(new URL('./dictation-speaker-filter.py', import.meta.url));
const runProcess = promisify(execFile);
if (!manifest) {
  console.error('Usage: node scripts/compare-dictation.mjs clips.json [--groq | --local-model=base.en] [--speaker-config=models.json]');
  console.error('Manifest: [{ "file": "speech.wav", "condition": "footsteps-after", "reference": "Expected words." }]');
  process.exit(1);
}
if (useGroq && !process.env.GROQ_API_KEY) throw new Error('Set GROQ_API_KEY in this shell before using --groq.');

if (useGroq && localModel) throw new Error('Choose a single transcription backend.');
if (localModel && !LOCAL_STT_MODELS.some(model => model.id === localModel)) {
  throw new Error(`Unknown local Whisper model: ${localModel}`);
}
const detector = new LocalSttManager();
const trimOptions = { tailOnly: true, minBytes: 12000, format: 'wav', detectSpeechEnd: file => detector.speechEnd(file) };
const clips = JSON.parse(await readFile(manifest, 'utf8'));
const words = text => String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

// Minimum word edit distance together with the separate kinds of errors.
function wordErrors(reference, output) {
  const expected = words(reference), actual = words(output);
  const score = row => row.insertions + row.deletions + row.substitutions;
  let previous = Array.from({ length: actual.length + 1 }, (_, insertions) => ({ insertions, deletions: 0, substitutions: 0 }));
  for (const [i, word] of expected.entries()) {
    const current = [{ insertions: 0, deletions: i + 1, substitutions: 0 }];
    for (const [j, heard] of actual.entries()) {
      const match = previous[j];
      const deletion = previous[j + 1];
      const insertion = current[j];
      current.push(word === heard ? match : [
        { ...match, substitutions: match.substitutions + 1 },
        { ...deletion, deletions: deletion.deletions + 1 },
        { ...insertion, insertions: insertion.insertions + 1 },
      ].reduce((best, candidate) => score(candidate) < score(best) ? candidate : best));
    }
    previous = current;
  }
  return previous.at(-1);
}

async function compareSpeakerFilters(file, label, reference) {
  const temp = await mkdtemp(resolve(tmpdir(), 'clanker-speaker-benchmark-'));
  try {
    for (const method of ['baseline', 'verify', 'voxlock']) {
      const start = performance.now();
      let filter = null, input = file;
      if (method !== 'baseline') {
        input = resolve(temp, method + '.wav');
        const { stdout } = await runProcess(process.env.CLANKER_SPEAKER_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
          [speakerFilter, resolve(speakerConfig), file, input, method], { timeout: 120_000, windowsHide: true });
        filter = JSON.parse(stdout);
      }
      const model = useGroq ? 'whisper-large-v3' : localModel;
      let sentToRecognizer = false;
      const transcript = model && filter?.confirmed !== false ? await withSilenceTrim(async audio => {
        sentToRecognizer = true;
        if (useGroq) return await transcribeAudio(audio, { model });
        return await detector.transcribe(audio, { modelId: model });
      }, trimOptions)(input) : null;
      const measured = model ? transcript ?? '' : null;
      const expectedTail = words(reference).slice(-4);
      const heard = words(measured ?? '');
      console.log(JSON.stringify({ ...label, method, filter, model, sentToRecognizer,
        elapsedMs: Math.round(performance.now() - start),
        ...(measured !== null && typeof reference === 'string' ? {
          ...wordErrors(reference, measured),
          ...(expectedTail.length ? {
            finalWordsPreserved: heard.some((_, start) => expectedTail.every((word, i) => heard[start + i] === word)),
          } : {}),
        } : {}), transcript: measured }));
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

for (const clip of clips) {
  const file = resolve(dirname(manifest), clip.file);
  const speechEnd = await detector.speechEnd(file);
  const label = { file: clip.file, condition: clip.condition, speechEnd };
  if (speakerConfig) { await compareSpeakerFilters(file, label, clip.reference); continue; }
  if (localModel) {
    const start = performance.now();
    const transcript = await withSilenceTrim(input => detector.transcribe(input, { modelId: localModel }), trimOptions)(file);
    console.log(JSON.stringify({ ...label, model: localModel, transcript, elapsedMs: Math.round(performance.now() - start),
      ...(typeof clip.reference === 'string' ? wordErrors(clip.reference, transcript) : {}) }));
    continue;
  }
  if (!useGroq) { console.log(JSON.stringify(label)); continue; }
  for (const model of ['whisper-large-v3-turbo', 'whisper-large-v3']) {
    for (const trimmed of [false, true]) {
      const start = performance.now();
      let segments = [];
      const run = async input => {
        const response = await transcribeAudio(input, { model, verbose: true });
        segments = (response.segments || []).map(({ start, end, text, avg_logprob, no_speech_prob }) => ({ start, end, text, avg_logprob, no_speech_prob }));
        return response.text || '';
      };
      const transcript = await (trimmed ? withSilenceTrim(run, { tailOnly: true, minBytes: 12000, detectSpeechEnd: () => detector.speechEnd(file) }) : run)(file);
      const tail = words(clip.reference).slice(-2).join(' ');
      console.log(JSON.stringify({ ...label, model, trimmed, elapsedMs: Math.round(performance.now() - start),
        ...(typeof clip.reference === 'string' ? { ...wordErrors(clip.reference, transcript), ...(tail ? { finalWordsPreserved: words(transcript).join(' ').includes(tail) } : {}) } : {}),
        transcript, segments }));
    }
  }
}
