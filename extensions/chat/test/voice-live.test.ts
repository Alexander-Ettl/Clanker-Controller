'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BYTES_PER_MS,
  pcmToWav,
  mergeLiveText,
  LiveDictationSession,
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
