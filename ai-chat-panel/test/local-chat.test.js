'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { GROQ_MODEL, Router } = require('../lib/routing');
const { checkLocalModel } = require('../lib/local-chat');

const localModel = 'qwen3.8:27b';
const show = { model_info: { 'general.parameter_count': 27000000000 } };
const messages = [{ role: 'user', content: 'Keep report-v2.md and 12 mm unchanged.' }];

test('all auxiliary tiers use the local model without credentials or cloud quota', async () => {
  const requests = [];
  const router = new Router({
    getLocalModel: () => localModel,
    secrets: { get: () => assert.fail('local inference does not read cloud credentials') },
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).origin, 'http://127.0.0.1:11434');
      assert.equal(options.redirect, 'error');
      assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
      requests.push(JSON.parse(options.body));
      return Response.json(url.endsWith('/show') ? show : { message: { content: '{"ok":true}' } });
    },
  });
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
  assert.equal(await router.call('groq', { messages, response_format: { type: 'json_schema', json_schema: { schema } } }), '{"ok":true}');
  assert.deepEqual(await router.callTier('cloudflare', { task: 'Return ok' }, false, { lease: () => assert.fail('no Neurons charged') }), { ok: true });
  assert.deepEqual(requests[0], { model: `${localModel}:local` });
  assert.equal(requests[1].model, `${localModel}:local`);
  assert.deepEqual(requests[1].messages, messages);
  assert.deepEqual(requests[1].format, schema);
  assert.equal(requests[3].format, 'json');
  assert.equal(router.usage().groq_requests, 0);
  assert.equal(router.usage().neurons, 0);
});

test('local auto routing accepts an image and falls back to built-in rules on failure', async () => {
  const models = [{ id: 'coder', label: 'Coder', agent: 'codex', vision: true }];
  const state = { prompt: 'Explain this screenshot', screenshot: true };
  let broken = false;
  const router = new Router({
    getLocalModel: () => localModel,
    getConfig: () => ({ router_mode: 'auto', logging: false }),
    image: async () => 'screenshot-base64',
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).hostname, '127.0.0.1');
      if (url.endsWith('/show')) return Response.json(show);
      if (broken) return new Response(null, { status: 503 });
      const request = JSON.parse(options.body);
      assert.deepEqual(request.messages[1].images, ['screenshot-base64']);
      assert.deepEqual(request.format.properties.pick.enum, ['coder']);
      const decision = { pick: 'coder', confidence: 0.9, complexity: 0.4, needs_vision: true, needs_long_context: false, continuation: false };
      return Response.json({ message: { content: JSON.stringify(decision) } });
    },
  });
  assert.equal((await router.route(state, models)).tier, 'local');
  broken = true;
  assert.equal((await router.route(state, models)).tier, 'deterministic');
  await assert.rejects(router.call('groq', { messages }), /Ollama returned 503/);
});

test('rejects cloud aliases and unfinished responses without trying a cloud fallback', async () => {
  await assert.rejects(checkLocalModel('gpt-oss:120b-cloud', () => assert.fail('no request')), /supported local/);
  let alias = true;
  const requests = [];
  const router = new Router({
    getLocalModel: () => localModel,
    fetchImpl: async url => {
      requests.push(new URL(url).pathname);
      if (url.endsWith('/show')) return Response.json({ ...show, ...(alias ? { remote_model: 'qwen:cloud' } : {}) });
      return Response.json({ done_reason: 'length', message: { content: 'partial' } });
    },
  });
  await assert.rejects(router.call('groq', { messages }), /downloaded Ollama model/);
  assert.deepEqual(requests, ['/api/show']);
  alias = false;
  await assert.rejects(router.call('groq', { messages }), /complete response/);
  assert.deepEqual(requests, ['/api/show', '/api/show', '/api/chat']);
});

test('a local screenshot route never sends content to the cloud when settings change mid-request', async () => {
  let fetches = 0;
  let model = localModel;
  const router = new Router({
    getLocalModel: () => model,
    getConfig: () => ({ router_mode: 'auto', logging: false }),
    image: async () => { model = ''; return 'screenshot-base64'; },
    secrets: { get: async () => 'fake-groq-key' },
    fetchImpl: async () => { fetches++; throw Error('unexpected hosted request'); },
  });
  const result = await router.route({ prompt: 'Explain this screenshot', screenshot: true }, [{ id: 'coder', agent: 'codex', vision: true }]);
  assert.equal(result.tier, 'deterministic');
  assert.equal(fetches, 0);
});

test('exhausted CLI quotas can use Ollama even without a hosted connection', async () => {
  const router = new Router({ getLocalModel: () => localModel, getConfig: () => ({ groq_destination: true, logging: false }) });
  const result = await router.route({ prompt: 'Translate this brief note' }, [{ id: 'coder', agent: 'codex' }], {
    codex: { remaining: 0 }, groq: { remaining: 0 },
  });
  assert.equal(result.pick, GROQ_MODEL.id);
  assert.equal(result.text_destination.label, `Ollama · ${localModel}`);
});

test('Groq uses the selected model for both plain text and strict JSON', async () => {
  const model = 'qwen/qwen3.8-27b';
  const router = new Router({
    getGroqModel: () => model,
    secrets: { get: async () => 'fake-groq-key' },
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).hostname, 'api.groq.com');
      assert.equal(JSON.parse(options.body).model, model);
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    },
  });
  await router.call('groq', { messages });
  await router.callTier('groq', { messages, response_format: { type: 'json_schema', json_schema: { schema: {} } } });
});
