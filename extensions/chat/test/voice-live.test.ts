'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BYTES_PER_MS,
  pcmToWav,
  mergeLiveText,
  LiveDictationSession,
  HiddenDictationSession,
} = require('../lib/voice-live.ts');

function makePcm(ms: number): Buffer {
  return Buffer.alloc(Math.round(ms * BYTES_PER_MS), 0x11);
}

test('pcmToWav writes a valid 16 kHz mono 16-bit RIFF/WAVE header', () => {
  const pcm = makePcm(100);
  const wav = pcmToWav(pcm, 16000);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // mono
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), pcm.length);
});

test('mergeLiveText deduplicates overlapping boundary words and handles punctuation', () => {
  assert.equal(mergeLiveText('', 'Hello world.'), 'Hello world.');
  assert.equal(mergeLiveText('Hello world', 'world how are you?'), 'Hello world how are you?');
  assert.equal(mergeLiveText('Build the live mode', 'the live mode right now.'), 'Build the live mode right now.');
  assert.equal(mergeLiveText('Wait', ', let me check.'), 'Wait, let me check.');
});

test('LiveDictationSession emits interim text while speaking and commits punctuated phrases on pause', async () => {
  let clock = 1000;
  const updates: Array<{ committed: string; interim: string; state: string }> = [];
  const calls: Array<{ interim: boolean; bytes: number }> = [];

  const session = new LiveDictationSession({
    now: () => clock,
    interimIntervalMs: 500,
    pauseCommitMs: 600,
    minSpeechMs: 250,
    onUpdate: (u: any) => updates.push(u),
    transcribeWav: async (wav: Buffer, { interim }: { interim: boolean }) => {
      calls.push({ interim, bytes: wav.length });
      return interim ? 'Hello world' : 'Hello world.';
    },
  });

  // Pre-roll silence
  session.push(makePcm(200), { level: 0.01 });
  // Active speech triggers interim after 500 ms
  clock += 300;
  session.push(makePcm(300), { level: 0.5 });
  clock += 550;
  session.push(makePcm(350), { level: 0.5 });
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(updates.some((u) => u.state === 'streaming' && u.interim === 'Hello world'));

  // Brief pause commits the utterance with punctuation
  clock += 650;
  session.push(makePcm(650), { level: 0.01 });
  const final = await session.finish();
  assert.equal(final.text, 'Hello world.');
  assert.ok(calls.some((c) => c.interim === false));
  assert.equal(updates.at(-1)?.state, 'final');
  assert.equal(updates.at(-1)?.committed, 'Hello world.');
});

test('LiveDictationSession applies live postProcess to interim/committed text while preserving rawTranscript', async () => {
  let clock = 2000;
  const updates: Array<{ committed: string; interim: string; state: string }> = [];
  const { createLiveDictionaryCorrector } = require('../lib/voice-dictionary-correct.ts');
  const corrector = createLiveDictionaryCorrector({
    terms: [
      { term: 'Clanker UI', source: 'manual' },
      { term: 'Parakeet', source: 'manual' },
    ],
    aliases: [['nano by nano', 'Nano Banana']],
  });

  const session = new LiveDictationSession({
    now: () => clock,
    interimIntervalMs: 500,
    pauseCommitMs: 600,
    minSpeechMs: 250,
    postProcess: (text: string) => corrector.correct(text),
    onUpdate: (u: any) => updates.push(u),
    transcribeWav: async (_wav: Buffer, { interim }: { interim: boolean }) => (
      interim ? 'Use Parakit in Tanker UI' : 'Use Parakit in Tanker UI with nano by nano.'
    ),
  });

  session.push(makePcm(200), { level: 0.01 });
  clock += 300;
  session.push(makePcm(300), { level: 0.5 });
  clock += 550;
  session.push(makePcm(350), { level: 0.5 });
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(updates.some((u) => u.state === 'streaming' && u.interim === 'Use Parakeet in Clanker UI'));

  clock += 650;
  session.push(makePcm(650), { level: 0.01 });
  const final = await session.finish();
  assert.equal(final.text, 'Use Parakeet in Clanker UI with Nano Banana.');
  assert.equal(final.rawTranscript, 'Use Parakit in Tanker UI with nano by nano.');
});

test('LiveDictationSession cancel aborts in-flight work and clears state', async () => {
  let aborted = false;
  const session = new LiveDictationSession({
    interimIntervalMs: 0,
    minSpeechMs: 100,
    transcribeWav: async (_wav: Buffer, { signal }: { signal: AbortSignal }) => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    }),
  });

  session.push(makePcm(200), { level: 0.5 });
  session.push(makePcm(400), { level: 0.5 });
  session.cancel();
  assert.equal(aborted, true);
  const res = await session.finish();
  assert.equal(res.text, '');
});

test('LiveDictationSession streams natively over WebSocket when Cloudflare Deepgram Nova-3 connects', async () => {
  const sent: any[] = [];
  const updates: any[] = [];
  class FakeWs {
    listeners: Record<string, Array<(ev: any) => void>> = {};
    constructor() {
      queueMicrotask(() => this.emit('open', {}));
    }
    addEventListener(type: string, fn: (ev: any) => void) {
      (this.listeners[type] ||= []).push(fn);
    }
    emit(type: string, ev: any) {
      for (const fn of this.listeners[type] || []) fn(ev);
    }
    send(data: any) {
      sent.push(data);
      if (typeof data === 'string' && data.includes('CloseStream')) {
        queueMicrotask(() => this.emit('close', {}));
      } else if (sent.length === 1) {
        queueMicrotask(() => {
          this.emit('message', { data: JSON.stringify({ channel: { alternatives: [{ transcript: 'streamed' }] }, is_final: false }) });
          this.emit('message', { data: JSON.stringify({ channel: { alternatives: [{ transcript: 'Streamed live.' }] }, is_final: true }) });
        });
      }
    }
    close() { this.emit('close', {}); }
  }

  const session = new LiveDictationSession({
    transcribeWav: async () => { throw new Error('should not use chunk fallback when ws is open'); },
    cloudflareWs: { accountId: 'acc', apiToken: 'tok', model: '@cf/deepgram/nova-3', WebSocketImpl: FakeWs },
    onUpdate: (u: any) => updates.push(u),
  });

  await new Promise((r) => setTimeout(r, 10));
  session.push(makePcm(100), { level: 0.5 });
  await new Promise((r) => setTimeout(r, 10));
  const res = await session.finish();
  assert.equal(res.text, 'Streamed live.');
  assert.ok(updates.some((u) => u.state === 'streaming' && u.interim === 'streamed'));
  assert.ok(updates.some((u) => u.state === 'committed' && u.committed === 'Streamed live.'));
});

test('LiveDictationSession takes a short breath as the end once an utterance is long, before the limit cuts a word', () => {
  const commits: number[] = [];
  const session = new LiveDictationSession({
    now: () => 0, isLocal: true, interimIntervalMs: 1e9, pauseCommitMs: 650, maxUtteranceMs: 20000, eagerPauseMs: 250,
    transcribeWav: async (wav: Buffer) => { commits.push(Math.round((wav.length - 44) / BYTES_PER_MS)); return 'x'; },
  });
  const say = (ms: number, level: number) => { for (let t = 0; t < ms; t += 50) session.push(makePcm(50), { level }); };
  say(5000, 0.5); say(300, 0.01); say(6000, 0.5);
  assert.equal(session.utteranceBytes / BYTES_PER_MS, 11300, 'the early breath did not end it');
  say(300, 0.01);
  assert.equal(session.utteranceBytes, 0, 'the breath after ten seconds did');
  return session.commitQueue.then(() => assert.deepEqual(commits, [11550]));
});

test('HiddenDictationSession keeps short recordings (<15 s) on the whole-recording path with zero calls', async () => {
  let calls = 0;
  const session = new HiddenDictationSession({
    transcribeWav: async () => { calls++; return 'should not run'; },
  });
  for (let t = 0; t < 12000; t += 200) session.push(makePcm(200), { level: 0.4 });
  const res = await session.finish();
  assert.equal(res.used, false);
  assert.equal(res.chunkCount, 0);
  assert.equal(calls, 0);
});

test('HiddenDictationSession cuts midway through natural pauses after 15 s, carries context, and force-cuts at 28 s', async () => {
  const calls: Array<{ ms: number; prompt: string }> = [];
  const session = new HiddenDictationSession({
    vocabularyPrompt: 'Clanker Controller',
    transcribeWav: async (wav: Buffer, { prompt }: { prompt: string }) => {
      const ms = Math.round((wav.length - 44) / BYTES_PER_MS);
      calls.push({ ms, prompt });
      if (calls.length === 1) return 'First long segment ended cleanly.';
      if (calls.length === 2) return 'Second continuous segment hit the cap.';
      return 'Final trailing phrase.';
    },
  });
  const feed = (ms: number, level: number) => {
    for (let t = 0; t < ms; t += 100) session.push(makePcm(100), { level });
  };

  // 15.2 s speech + 400 ms pause -> cuts midway through pause (leaves ~200 ms quiet for next chunk)
  feed(15200, 0.5);
  feed(400, 0.01);
  assert.equal(session.chunkCount, 1);

  // 28 s continuous speech without pause -> force-cuts at 28 s
  feed(28000, 0.5);
  assert.equal(session.chunkCount, 2);

  // 2.2 s speech tail -> transcribed as normal final tail
  feed(2200, 0.5);
  const res = await session.finish();
  assert.equal(res.used, true);
  assert.equal(res.chunkCount, 2);
  assert.equal(res.reprocessedTail, false);
  assert.equal(res.droppedSilentTail, false);
  assert.equal(calls.length, 3);
  assert.ok(calls[0].ms >= 15300 && calls[0].ms <= 15500, `cut midway through 400 ms pause, got ${calls[0].ms} ms`);
  assert.equal(calls[0].prompt, 'Clanker Controller');
  assert.match(calls[1].prompt, /First long segment ended cleanly\./);
  assert.match(calls[2].prompt, /Second continuous segment hit the cap\./);
  assert.equal(res.text, 'First long segment ended cleanly. Second continuous segment hit the cap. Final trailing phrase.');
});

test('HiddenDictationSession drops silent subsecond tails via VAD to prevent Whisper hallucinations', async () => {
  const calls: number[] = [];
  let vadCalls = 0;
  const session = new HiddenDictationSession({
    detectSpeechEnd: async () => { vadCalls++; return 0; },
    transcribeWav: async (wav: Buffer) => {
      calls.push(Math.round((wav.length - 44) / BYTES_PER_MS));
      return 'Main dictation body.';
    },
  });
  const feed = (ms: number, level: number) => {
    for (let t = 0; t < ms; t += 100) session.push(makePcm(100), { level });
  };

  feed(15000, 0.5);
  feed(500, 0.01);
  assert.equal(session.chunkCount, 1);
  // 0.36 s noisy click/tail that VAD identifies as silence (0)
  feed(360, 0.25);

  const res = await session.finish();
  assert.equal(res.used, true);
  assert.equal(res.droppedSilentTail, true);
  assert.equal(res.reprocessedTail, false);
  assert.equal(vadCalls, 1);
  assert.equal(calls.length, 1, 'silent tail must not trigger a Whisper call');
  assert.equal(res.text, 'Main dictation body.');
});

test('HiddenDictationSession reprocesses short uncertain speech endings with the preceding chunk', async () => {
  const calls: Array<{ ms: number; prompt: string }> = [];
  const session = new HiddenDictationSession({
    vocabularyPrompt: 'Vocab',
    detectSpeechEnd: async () => 0.55,
    transcribeWav: async (wav: Buffer, { prompt }: { prompt: string }) => {
      const ms = Math.round((wav.length - 44) / BYTES_PER_MS);
      calls.push({ ms, prompt });
      if (calls.length === 1) return 'Check the deployment';
      return 'Check the deployment please.';
    },
  });
  const feed = (ms: number, level: number) => {
    for (let t = 0; t < ms; t += 100) session.push(makePcm(100), { level });
  };

  feed(15000, 0.5);
  feed(400, 0.01);
  assert.equal(session.chunkCount, 1);
  // 600 ms short speech tail ("please.")
  feed(600, 0.5);

  const res = await session.finish();
  assert.equal(res.used, true);
  assert.equal(res.reprocessedTail, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].ms > calls[0].ms, 'second call combines preceding chunk + short tail');
  assert.equal(calls[1].prompt, 'Vocab', 'reprocessed chunk reuses the base prompt before that chunk');
  assert.equal(res.text, 'Check the deployment please.');
});

test('HiddenDictationSession falls back cleanly when a background chunk fails or session is cancelled', async () => {
  let aborted = false;
  const failing = new HiddenDictationSession({
    transcribeWav: async () => { throw new Error('Groq 429'); },
  });
  for (let t = 0; t < 15200; t += 200) failing.push(makePcm(200), { level: 0.5 });
  for (let t = 0; t < 600; t += 200) failing.push(makePcm(200), { level: 0.01 });
  const failRes = await failing.finish();
  assert.equal(failRes.used, false);
  assert.match(String(failRes.error?.message), /Groq 429/);

  const cancelling = new HiddenDictationSession({
    transcribeWav: async (_wav: Buffer, { signal }: { signal: AbortSignal }) => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    }),
  });
  for (let t = 0; t < 15200; t += 200) cancelling.push(makePcm(200), { level: 0.5 });
  for (let t = 0; t < 600; t += 200) cancelling.push(makePcm(200), { level: 0.01 });
  await new Promise((r) => setTimeout(r, 10));
  cancelling.cancel();
  assert.equal(aborted, true);
  const cancelRes = await cancelling.finish();
  assert.equal(cancelRes.used, false);
});

test('LiveDictationSession snapshot() and setCommitted() carry live user edits across chats and subsequent phrases', async () => {
  let clock = 1000;
  let call = 0;
  const session = new LiveDictationSession({
    now: () => clock,
    interimIntervalMs: 500,
    pauseCommitMs: 600,
    minSpeechMs: 250,
    transcribeWav: async (_wav: Buffer, { interim }: { interim: boolean }) => {
      call += 1;
      if (call === 1 && !interim) return 'Fix the flowchart';
      if (interim) return 'on Windows';
      return 'on Windows now.';
    },
  });

  // Phrase 1 commits
  session.push(makePcm(300), { level: 0.5 });
  clock += 650;
  session.push(makePcm(650), { level: 0.01 });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(session.snapshot(), { committed: 'Fix the flowchart', interim: '' });

  // Phrase 2 starts streaming (gray interim) while user live-edits the committed white text
  clock += 300;
  session.push(makePcm(300), { level: 0.5 });
  clock += 550;
  session.push(makePcm(350), { level: 0.5 });
  await new Promise((r) => setTimeout(r, 15));
  session.setCommitted('Fix the diagram');
  assert.deepEqual(session.snapshot(), { committed: 'Fix the diagram', interim: 'on Windows' });

  // Phrase 2 finishes and appends onto the user's edited text
  const final = await session.finish();
  assert.equal(final.text, 'Fix the diagram on Windows now.');
});
