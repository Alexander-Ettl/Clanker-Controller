'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pcmToWav, BYTES_PER_MS } = require('../lib/voice-live.ts');
const {
  is16kMonoPcmWav,
  verifyBearerToken,
  createVoiceServer,
} = require('../lib/voice-server.ts');

function sampleWav(ms = 120): Buffer {
  return pcmToWav(Buffer.alloc(Math.round(ms * BYTES_PER_MS), 0x12), 16000);
}

test('is16kMonoPcmWav recognizes Clanker 16 kHz mono WAV and rejects non-WAV bytes', () => {
  assert.equal(is16kMonoPcmWav(sampleWav(50)), true);
  assert.equal(is16kMonoPcmWav(Buffer.from('not a wav file')), false);
  assert.equal(is16kMonoPcmWav(pcmToWav(Buffer.alloc(640), 48000)), false);
});

test('verifyBearerToken enforces exact constant-time Bearer matching', () => {
  assert.equal(verifyBearerToken(undefined, ''), true);
  assert.equal(verifyBearerToken(undefined, 'secret-123'), false);
  assert.equal(verifyBearerToken('Bearer wrong', 'secret-123'), false);
  assert.equal(verifyBearerToken('Bearer secret-123', 'secret-123'), true);
  assert.equal(verifyBearerToken('bearer secret-123', 'secret-123'), true);
});

test('createVoiceServer serves /health, /v1/models, and /v1/audio/transcriptions end-to-end with Clanker custom provider', async () => {
  const received: Array<{ bytes: number; model: string }> = [];
  const srv = await createVoiceServer({
    host: '127.0.0.1',
    port: 0,
    modelId: 'parakeet-tdt-0.6b-v3',
    modelLabel: 'NVIDIA Parakeet v3',
    token: 'unraid-secret-token',
    maxUploadBytes: 64 * 1024,
    transcribeWav: async (wav: Buffer, { model }: { model: string }) => {
      received.push({ bytes: wav.length, model });
      return 'Hello from Unraid Parakeet.';
    },
  });

  const prevUrl = process.env.OPENAI_COMPAT_BASE_URL;
  const prevKey = process.env.OPENAI_COMPAT_API_KEY;
  const prevModel = process.env.OPENAI_COMPAT_WHISPER_MODEL;

  try {
    // 1. Unauthenticated /health works for Docker/Unraid healthchecks
    const healthRes = await fetch(`http://127.0.0.1:${srv.port}/health`);
    assert.equal(healthRes.status, 200);
    const health: any = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.engine, 'parakeet');
    assert.equal(health.model, 'parakeet-tdt-0.6b-v3');
    assert.equal(health.authRequired, true);

    // 2. /v1/models rejects missing/bad Bearer token and accepts valid token
    const unauthRes = await fetch(`${srv.baseUrl}/models`);
    assert.equal(unauthRes.status, 401);

    const modelsRes = await fetch(`${srv.baseUrl}/models`, {
      headers: { Authorization: 'Bearer unraid-secret-token' },
    });
    assert.equal(modelsRes.status, 200);
    const modelsJson: any = await modelsRes.json();
    assert.equal(modelsJson.data[0].id, 'parakeet-tdt-0.6b-v3');

    // 3. Raw audio/wav upload works directly
    const wav = sampleWav(100);
    const rawRes = await fetch(`${srv.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unraid-secret-token',
        'Content-Type': 'audio/wav',
      },
      body: wav,
    });
    assert.equal(rawRes.status, 200);
    assert.deepEqual(await rawRes.json(), { text: 'Hello from Unraid Parakeet.' });

    // 4. Real Clanker voice-router custom provider (`transcribeBuffer`) talks to the server cleanly
    process.env.OPENAI_COMPAT_BASE_URL = srv.baseUrl;
    process.env.OPENAI_COMPAT_API_KEY = 'unraid-secret-token';
    process.env.OPENAI_COMPAT_WHISPER_MODEL = 'parakeet-tdt-0.6b-v3';
    const { transcribeBuffer } = await import('../../../packages/voice-router/lib/groq-client.mts');
    const text = await transcribeBuffer(wav, { provider: 'custom', filename: 'live-chunk.wav' });
    assert.equal(text, 'Hello from Unraid Parakeet.');
    assert.equal(received.length, 2);
    assert.equal(received[1].bytes, wav.length);
    assert.equal(received[1].model, 'parakeet-tdt-0.6b-v3');

    // 5. Oversized upload returns 413
    const hugeRes = await fetch(`${srv.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unraid-secret-token',
        'Content-Type': 'audio/wav',
      },
      body: Buffer.alloc(80 * 1024),
    });
    assert.equal(hugeRes.status, 413);
  } finally {
    if (prevUrl === undefined) delete process.env.OPENAI_COMPAT_BASE_URL; else process.env.OPENAI_COMPAT_BASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.OPENAI_COMPAT_API_KEY; else process.env.OPENAI_COMPAT_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.OPENAI_COMPAT_WHISPER_MODEL; else process.env.OPENAI_COMPAT_WHISPER_MODEL = prevModel;
    await srv.close();
  }
});
