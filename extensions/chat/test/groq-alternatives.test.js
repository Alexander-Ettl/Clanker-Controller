const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadGroqClient() {
  const file = path.resolve(__dirname, '../../../packages/voice-router/lib/groq-client.mjs');
  return import(pathToFileURL(file).href);
}

function withEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test('normalizeCustomBaseUrl validates http/https and rejects unsafe schemes or inline credentials', async () => {
  const { normalizeCustomBaseUrl } = await loadGroqClient();
  assert.equal(normalizeCustomBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.equal(normalizeCustomBaseUrl('http://127.0.0.1:11434/v1///'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeCustomBaseUrl(''), '');
  assert.equal(normalizeCustomBaseUrl('file:///etc/passwd'), '');
  assert.equal(normalizeCustomBaseUrl('javascript:alert(1)'), '');
  assert.equal(normalizeCustomBaseUrl('https://user:pass@api.example.com/v1'), '');
});

test('transcribeAudio: direct Cloudflare Workers AI Whisper and automatic Groq 429 fallback', async () => {
  const { transcribeAudio } = await loadGroqClient();
  const tmpFile = path.join(os.tmpdir(), `clanker-stt-${Date.now()}.flac`);
  fs.writeFileSync(tmpFile, Buffer.from('fake-audio-bytes'));
  const origFetch = global.fetch;

  try {
    // 1) Direct Cloudflare provider
    const calls = [];
    global.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ success: true, result: { text: 'Hello from Cloudflare Whisper' } }),
      };
    };

    await withEnv({
      GROQ_API_KEY: undefined,
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CLOUDFLARE_API_TOKEN: 'cf-test-token',
      OPENAI_COMPAT_BASE_URL: undefined,
    }, async () => {
      const text = await transcribeAudio(tmpFile, { provider: 'cloudflare', vocabularyPrompt: 'Clanker Controller' });
      assert.equal(text, 'Hello from Cloudflare Whisper');
      assert.equal(calls.length, 1);
      assert.match(calls[0].url, /api\.cloudflare\.com\/client\/v4\/accounts\/0123456789abcdef0123456789abcdef\/ai\/run\/@cf\/openai\/whisper-large-v3-turbo$/);
      const body = JSON.parse(calls[0].init.body);
      assert.equal(body.audio, Buffer.from('fake-audio-bytes').toString('base64'));
      assert.equal(body.initial_prompt, 'Clanker Controller');
    });

    // 2) Groq 429 -> automatically falls back to Cloudflare Whisper
    const fallbackCalls = [];
    global.fetch = async (url, init) => {
      fallbackCalls.push(String(url));
      if (String(url).includes('api.groq.com')) {
        return { ok: false, status: 429, headers: new Headers(), text: async () => 'rate limited' };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ result: { text: 'Saved by Cloudflare fallback' } }),
      };
    };

    await withEnv({
      GROQ_API_KEY: 'gsk-test-key',
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CLOUDFLARE_API_TOKEN: 'cf-test-token',
      OPENAI_COMPAT_BASE_URL: undefined,
    }, async () => {
      const text = await transcribeAudio(tmpFile, { provider: 'groq' });
      assert.equal(text, 'Saved by Cloudflare fallback');
      assert.equal(fallbackCalls.length, 2);
      assert.match(fallbackCalls[0], /api\.groq\.com/);
      assert.match(fallbackCalls[1], /api\.cloudflare\.com/);
    });
  } finally {
    global.fetch = origFetch;
    fs.rmSync(tmpFile, { force: true });
  }
});

test('transcribeAudio & cleanDictation: Custom OpenAI-compatible provider (STT + chat)', async () => {
  const { transcribeAudio, cleanDictation, setChatSpill } = await loadGroqClient();
  const tmpFile = path.join(os.tmpdir(), `clanker-custom-${Date.now()}.flac`);
  fs.writeFileSync(tmpFile, Buffer.from('custom-audio'));
  const origFetch = global.fetch;

  try {
    setChatSpill({ callChat: null, shouldSpill: () => false });
    const seen = [];
    global.fetch = async (url, init) => {
      seen.push({ url: String(url), headers: init.headers, body: init.body });
      if (String(url).endsWith('/audio/transcriptions')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ text: 'Transcribed by custom server' }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ choices: [{ message: { content: 'Cleaned by custom LLM.' } }] }),
      };
    };

    await withEnv({
      GROQ_API_KEY: undefined,
      CLOUDFLARE_ACCOUNT_ID: undefined,
      CLOUDFLARE_API_TOKEN: undefined,
      OPENAI_COMPAT_BASE_URL: 'https://api.mistral.ai/v1/',
      OPENAI_COMPAT_API_KEY: 'custom-secret',
      OPENAI_COMPAT_WHISPER_MODEL: 'voxtral-mini-latest',
      OPENAI_COMPAT_CHAT_MODEL: 'mistral-small-latest',
      CHAT_PROVIDER: 'custom',
    }, async () => {
      const stt = await transcribeAudio(tmpFile, { provider: 'custom' });
      assert.equal(stt, 'Transcribed by custom server');
      assert.equal(seen[0].url, 'https://api.mistral.ai/v1/audio/transcriptions');
      assert.equal(seen[0].headers.Authorization, 'Bearer custom-secret');
      assert.equal(seen[0].body.get('model'), 'voxtral-mini-latest');

      const cleaned = await cleanDictation('uh test cleanup');
      assert.equal(cleaned, 'Cleaned by custom LLM.');
      assert.equal(seen[1].url, 'https://api.mistral.ai/v1/chat/completions');
      assert.equal(seen[1].headers.Authorization, 'Bearer custom-secret');
      assert.equal(JSON.parse(seen[1].body).model, 'mistral-small-latest');
    });
  } finally {
    global.fetch = origFetch;
    fs.rmSync(tmpFile, { force: true });
  }
});
