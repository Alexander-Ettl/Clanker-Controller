'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  DEFAULT_DECISION_MODEL,
  LOCAL_DECISION_MODELS,
  LocalDecisionManager,
  hfFileUrl,
  modelById,
  normalizeSystemOneImages,
  pickLlamaReleaseAsset,
  resolveLocalDecisionDir,
  validateLoopbackUrl,
} = require('../lib/local-decision.js');
const { Router, config } = require('../lib/routing.js');
const { NeuronLedger, WorkContextClassifier } = require('../lib/work-context.js');

const mkTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-local-decision-'));

test('decision model catalog lists verified GGUF models with vision projectors and HF URLs', () => {
  assert.ok(LOCAL_DECISION_MODELS.length >= 3);
  assert.equal(modelById('unknown-id').id, DEFAULT_DECISION_MODEL);
  assert.equal(DEFAULT_DECISION_MODEL, 'h2o-lightning-4b');
  for (const model of LOCAL_DECISION_MODELS) {
    assert.match(hfFileUrl(model.repo, model.file), /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/main\/.+\.gguf$/);
    assert.ok(model.mmproj && model.mmproj.endsWith('.gguf'));
    assert.ok(model.sizeMb > 500 && model.ramGb > 1);
  }
});

test('resolveLocalDecisionDir picks non-synced cache folders per platform and supports env override', () => {
  const linuxDir = resolveLocalDecisionDir({ env: { XDG_CACHE_HOME: '/home/u/.cache' }, platform: 'linux', homedir: '/home/u' });
  assert.equal(linuxDir, path.join('/home/u/.cache', 'clanker-controller', 'local-decision'));

  const winDir = resolveLocalDecisionDir({ env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, platform: 'win32', homedir: 'C:\\Users\\u' });
  assert.ok(winDir.includes('clanker-controller') && winDir.endsWith('local-decision'));

  const override = resolveLocalDecisionDir({ env: { CLANKER_LOCAL_DECISION_DIR: '/tmp/custom-dec' }, platform: 'linux', homedir: '/home/u' });
  assert.equal(override, path.resolve('/tmp/custom-dec'));
});

test('pickLlamaReleaseAsset selects matching prebuilt archive per OS and architecture', () => {
  const assets = [
    { name: 'llama-b12992-bin-ubuntu-x64.tar.gz', browser_download_url: 'https://example.invalid/ubuntu-x64.tar.gz' },
    { name: 'llama-b12992-bin-ubuntu-arm64.tar.gz', browser_download_url: 'https://example.invalid/ubuntu-arm64.tar.gz' },
    { name: 'llama-b12992-bin-macos-arm64.tar.gz', browser_download_url: 'https://example.invalid/macos-arm64.tar.gz' },
    { name: 'llama-b12992-bin-win-cpu-x64.zip', browser_download_url: 'https://example.invalid/win-x64.zip' },
    { name: 'llama-b12992-bin-win-cpu-arm64.zip', browser_download_url: 'https://example.invalid/win-arm64.zip' },
  ];
  assert.equal(pickLlamaReleaseAsset(assets, 'linux', 'x64').name, 'llama-b12992-bin-ubuntu-x64.tar.gz');
  assert.equal(pickLlamaReleaseAsset(assets, 'linux', 'arm64').name, 'llama-b12992-bin-ubuntu-arm64.tar.gz');
  assert.equal(pickLlamaReleaseAsset(assets, 'darwin', 'arm64').name, 'llama-b12992-bin-macos-arm64.tar.gz');
  assert.equal(pickLlamaReleaseAsset(assets, 'win32', 'x64').name, 'llama-b12992-bin-win-cpu-x64.zip');
  assert.equal(pickLlamaReleaseAsset(assets, 'win32', 'arm64').name, 'llama-b12992-bin-win-cpu-arm64.zip');
});

test('validateLoopbackUrl permits loopback hosts and rejects remote endpoints', () => {
  assert.equal(validateLoopbackUrl('http://127.0.0.1:8080/v1'), 'http://127.0.0.1:8080');
  assert.equal(validateLoopbackUrl('http://localhost:9931'), 'http://localhost:9931');
  assert.equal(validateLoopbackUrl('http://[::1]:8080'), 'http://[::1]:8080');
  assert.throws(() => validateLoopbackUrl('https://api.example.com'), /localhost/);
  assert.throws(() => validateLoopbackUrl('ftp://127.0.0.1:8080'), /http or https/);
});

test('normalizeSystemOneImages converts Cloudflare image objects to data URLs', () => {
  assert.deepEqual(normalizeSystemOneImages([
    { content_type: 'image/jpeg', base64: 'YWJj' },
    'data:image/png;base64,ZGVm',
  ]), ['data:image/jpeg;base64,YWJj', 'data:image/png;base64,ZGVm']);
});

test('install downloads llama-server runtime, GGUF weights and vision projector, and removeModel preserves shared mmproj', async () => {
  const dir = mkTempDir();
  const stages = [];
  const downloads = [];
  const fetchImpl = async (url) => {
    downloads.push(url);
    if (url.includes('api.github.com')) {
      return Response.json([
        { tag_name: 'v1.1.1', assets: [] },
        {
          tag_name: 'b12992',
          assets: [{ name: 'llama-b12992-bin-ubuntu-x64.tar.gz', browser_download_url: 'https://downloads.invalid/llama.tar.gz' }],
        },
      ]);
    }
    const buf = Buffer.from('fake-gguf-or-archive-bytes');
    return new Response(buf, { status: 200, headers: { 'content-length': String(buf.length) } });
  };
  const spawnImpl = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      assert.equal(cmd, 'tar');
      const stageDir = args[args.indexOf('-C') + 1];
      const extracted = path.join(stageDir, 'llama-b12992');
      fs.mkdirSync(extracted, { recursive: true });
      fs.writeFileSync(path.join(extracted, 'llama-server'), '#!/bin/sh\n');
      fs.writeFileSync(path.join(extracted, 'libllama.so.0'), 'so');
      fs.symlinkSync('libllama.so.0', path.join(extracted, 'libllama.so'));
      child.emit('close', 0);
    });
    return child;
  };
  const mgr = new LocalDecisionManager({
    rootDir: dir,
    env: {},
    platform: 'linux',
    arch: 'x64',
    fetchImpl,
    spawnImpl,
    onChange: () => { if (mgr.progress) stages.push(mgr.progress.stage); },
  });

  try {
    assert.equal(mgr.isReady('h2o-lightning-4b'), false);
    const res = await mgr.install('h2o-lightning-4b');
    assert.equal(res.ok, true);
    assert.equal(mgr.isReady('h2o-lightning-4b'), true);
    assert.equal(mgr.hasVisionProjector('h2o-lightning-4b'), true);
    assert.ok(fs.existsSync(path.join(dir, 'bin', 'llama-server')));
    assert.ok(fs.lstatSync(path.join(dir, 'bin', 'libllama.so')).isSymbolicLink());
    assert.ok(stages.includes('runtime') && stages.includes('model') && stages.includes('vision'));

    // Installing Q8 shares the same mmproj-lightning-f16.gguf (not re-downloaded).
    const beforeCount = downloads.length;
    const resQ8 = await mgr.install('h2o-lightning-4b-q8');
    assert.equal(resQ8.ok, true);
    assert.equal(downloads.length - beforeCount, 1);

    // Removing Q4 keeps the shared mmproj while Q8 is installed.
    mgr.removeModel('h2o-lightning-4b');
    assert.equal(mgr.isModelInstalled('h2o-lightning-4b'), false);
    assert.equal(mgr.hasVisionProjector('h2o-lightning-4b-q8'), true);

    // Removing Q8 removes the now-unreferenced mmproj too.
    mgr.removeModel('h2o-lightning-4b-q8');
    assert.equal(mgr.hasVisionProjector('h2o-lightning-4b-q8'), false);
  } finally {
    mgr.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LocalDecisionManager lazily launches llama-server, answers /v1/systemone, and stops cleanly', async () => {
  const dir = mkTempDir();
  const received = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/systemone') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        received.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: 'h2o-lightning-4b',
          answers: {
            pick: { type: 'choice', choice: 'coder', probabilities: { coder: 0.91, fast: 0.09 }, confidence: 0.91 },
            complexity: { type: 'score', score: 2.1 },
            needs_vision: { type: 'noul', noul: 0.95 },
            needs_long_context: { type: 'noul', noul: 0.1 },
            continuation: { type: 'noul', noul: 0.8 },
          },
          usage: { input_tokens: 180, output_tokens: 0 },
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const binDir = path.join(dir, 'bin');
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'llama-server'), '');
  fs.writeFileSync(path.join(modelsDir, 'h2o-lightning-4b-Q4_K_M.gguf'), 'weights');
  fs.writeFileSync(path.join(modelsDir, 'mmproj-lightning-f16.gguf'), 'vision');

  const spawned = [];
  let killed = false;
  const spawnImpl = (cmd, args) => {
    spawned.push({ cmd, args });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.kill = () => {
      killed = true;
      child.exitCode = 0;
      child.emit('close', 0);
    };
    return child;
  };

  const mgr = new LocalDecisionManager({
    rootDir: dir,
    env: {},
    platform: 'linux',
    spawnImpl,
    pickPortImpl: async () => port,
    idleTimeoutMs: 60000,
  });

  try {
    const data = await mgr.decide({
      state: { latest_request: 'Inspect this UI bug' },
      questions: { pick: { type: 'choice', instructions: 'Pick', criteria: { coder: 'Coder', fast: 'Fast' } } },
      images: [{ content_type: 'image/jpeg', base64: 'aW1hZ2U=' }],
    }, { modelId: 'h2o-lightning-4b' });

    assert.equal(spawned.length, 1);
    assert.ok(spawned[0].args.includes('--mmproj'));
    assert.equal(received.length, 1);
    assert.deepEqual(received[0].images, ['data:image/jpeg;base64,aW1hZ2U=']);
    assert.equal(data.answers.pick.choice, 'coder');
    assert.equal(mgr.snapshot('h2o-lightning-4b').running, true);

    // Second call reuses the running server without respawning.
    await mgr.decide({ state: 'Again', questions: { ok: { type: 'noul', instructions: 'OK?' } } }, { modelId: 'h2o-lightning-4b' });
    assert.equal(spawned.length, 1);

    mgr.stop();
    assert.equal(killed, true);
    assert.equal(mgr.snapshot('h2o-lightning-4b').running, false);
  } finally {
    mgr.stop();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Router and WorkContextClassifier use local-decision with zero cloud requests or Neurons', async () => {
  const models = [
    { id: 'coder', label: 'Coder', agent: 'codex', vision: true },
    { id: 'fast', label: 'Fast', agent: 'gemini', vision: true },
  ];
  const calls = [];
  let failLocal = false;
  const localDecision = {
    isReady: () => true,
    decide: async (payload) => {
      calls.push(payload);
      if (failLocal) throw new Error('Local decision server returned 503: loading');
      if (payload.questions?.context) {
        return { answers: { context: { choice: 'debugging', probabilities: { debugging: 0.94, general: 0.06 } } } };
      }
      return {
        answers: {
          pick: { choice: 'coder', probabilities: { coder: 0.88, fast: 0.12 }, confidence: 0.88 },
          complexity: { score: 2.2 },
          needs_vision: { noul: 0.9 },
          needs_long_context: { noul: 0.1 },
          continuation: { noul: 0.95 },
        },
      };
    },
  };

  assert.deepEqual(config({ primary: 'local-decision', tiers: ['local-decision', 'deterministic'] }).tiers, ['local-decision', 'deterministic']);

  const router = new Router({
    getDecisionBackend: () => 'local',
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision,
    getConfig: () => ({ router_mode: 'auto', logging: false }),
    secrets: { get: async () => '' },
    fetchImpl: () => assert.fail('local decision must not make cloud fetches'),
    image: async () => 'c2NyZWVuc2hvdA==',
  });

  // Direct callTier('cloudflare', ...) routes to local-decision without reading cloud secrets or spending Neurons.
  const directRouter = new Router({
    getDecisionBackend: () => 'local',
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision,
    secrets: { get: () => assert.fail('local decision callTier must not read cloud credentials') },
    fetchImpl: () => assert.fail('local decision must not make cloud fetches'),
  });
  const direct = await directRouter.callTier('cloudflare', { state: 'test', questions: { ok: { type: 'noul', instructions: 'ok?' } } }, false, { lease: () => assert.fail('no Neurons charged') });
  assert.ok(direct.answers);
  calls.length = 0;

  const decision = await router.route({ prompt: 'Fix this broken layout screenshot', screenshot: true }, models);
  assert.equal(decision.tier, 'local-decision');
  assert.equal(decision.pick, 'coder');
  assert.equal(decision.task_hint, null, 'local-decision classifies from full benchmarks like Clef');
  assert.equal(calls[0].images[0].base64, 'c2NyZWVuc2hvdA==');
  assert.equal(router.usage().neurons, 0);

  // Work-context classification routes to local-decision without charging Neurons.
  const dir = mkTempDir();
  try {
    const ledger = new NeuronLedger(path.join(dir, 'ledger.json'));
    let changed = false;
    const classifier = new WorkContextClassifier({ router, ledger, onChange: () => { changed = true; } });
    const run = {
      chat: { id: 'c1', messages: [{ role: 'user', text: 'Investigate why the test suite crashes on startup' }] },
      save: () => {},
    };
    await classifier.classify({ run, project: '', aliases: [], initial: true, busy: false, dirty: true, doneRevision: -1 });
    assert.equal(changed, true);
    assert.equal(run.chat.workContext.categoryId, 'debugging');
    assert.equal(ledger.spent(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // On failure, local-decision falls back strictly to deterministic (never leaks to Cloudflare/Groq).
  failLocal = true;
  const fallback = await router.route({ prompt: 'Debug crash' }, models);
  assert.equal(fallback.tier, 'deterministic');
  assert.equal(fallback.attempts[0].tier, 'local-decision');
});
