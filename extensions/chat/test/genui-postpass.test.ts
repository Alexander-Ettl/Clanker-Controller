'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const {
  DEFAULT_POSTPASS_MODEL,
  ALLOWED_POSTPASS_TYPES,
  POSTPASS_SYSTEM_PROMPT,
  shouldRunVisualPostPass,
  buildPostPassPrompt,
  validateUiBlockSpec,
  validatePostPassOutput,
  runVisualPostPass,
} = require('../lib/genui-postpass.ts');

const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

test('package.json defines opt-in visualUiPostPass (default false) and visualUiPostPassModel', () => {
  const props = PKG.contributes.configuration.properties;
  assert.equal(props['aiChatPanel.visualUiPostPass'].type, 'boolean');
  assert.equal(props['aiChatPanel.visualUiPostPass'].default, false);
  assert.equal(props['aiChatPanel.visualUiPostPassModel'].type, 'string');
  assert.equal(props['aiChatPanel.visualUiPostPassModel'].default, DEFAULT_POSTPASS_MODEL);
  assert.equal(DEFAULT_POSTPASS_MODEL, 'openai/gpt-oss-120b');
  assert.equal(ALLOWED_POSTPASS_TYPES.includes('secure'), false);
  assert.ok(POSTPASS_SYSTEM_PROMPT.length < 1800, `expected compact system prompt, got ${POSTPASS_SYSTEM_PROMPT.length} chars`);
});

test('shouldRunVisualPostPass skips short, errored, interrupted, already-visual, code/diff-heavy, and plain prose replies', () => {
  const numericReply = [
    'Here is our quarterly revenue summary across all four quarters of 2025:',
    '- Q1: $120k',
    '- Q2: $145k',
    '- Q3: $162k',
    '- Q4: $190k',
    'Note: all figures are approximate and exclude enterprise refunds.',
  ].join('\n');

  // Interrupted / error / compact
  assert.equal(shouldRunVisualPostPass('show revenue', numericReply, { interrupted: true }).run, false);
  assert.equal(shouldRunVisualPostPass('show revenue', numericReply, { error: true }).run, false);
  assert.equal(shouldRunVisualPostPass('show revenue', numericReply, { compact: true }).run, false);

  // Too short (< 120 chars)
  assert.equal(shouldRunVisualPostPass('show revenue', 'Q1: 120, Q2: 145, Q3: 162.').reason, 'too_short');

  // Provider error banner
  assert.equal(
    shouldRunVisualPostPass('show revenue', 'Claude error: rate limit exceeded while trying to answer your request. Please retry later once your usage window resets cleanly.').reason,
    'provider_error',
  );

  // Already contains a clanker-ui block
  const alreadyVisual = `${numericReply}\n\n\`\`\`clanker-ui\n{"type":"chart","data":[{"label":"Q1","value":120}]}\n\`\`\``;
  assert.equal(shouldRunVisualPostPass('show revenue', alreadyVisual).reason, 'already_visual');

  // Code-heavy reply (>= 45% fenced code)
  const codeReply = [
    'Here is the refactored function:',
    '```js',
    'function computeRevenue(rows) {',
    '  const q1 = rows.filter(r => r.q === 1).reduce((a, b) => a + b.v, 0);',
    '  const q2 = rows.filter(r => r.q === 2).reduce((a, b) => a + b.v, 0);',
    '  const q3 = rows.filter(r => r.q === 3).reduce((a, b) => a + b.v, 0);',
    '  return { q1, q2, q3 };',
    '}',
    '```',
  ].join('\n');
  assert.equal(shouldRunVisualPostPass('refactor computeRevenue', codeReply).reason, 'code_or_diff_heavy');

  // Diff reply
  const diffReply = [
    'Applied the fix to the calculation helper:',
    'diff --git a/src/calc.js b/src/calc.js',
    '--- a/src/calc.js',
    '+++ b/src/calc.js',
    '@@ -10,4 +10,4 @@',
    '-const total = a + b;',
    '+const total = Number(a) + Number(b);',
    'This ensures string inputs are coerced cleanly before addition.',
  ].join('\n');
  assert.equal(shouldRunVisualPostPass('fix calc.js', diffReply).reason, 'code_or_diff_heavy');

  // Plain prose with no structured visual data
  const plainProse = 'In JavaScript, async functions always return a Promise. When you await an expression inside an async function, execution pauses until that Promise settles, then resumes with the resolved value or throws the rejection reason inside a try/catch block.';
  assert.equal(shouldRunVisualPostPass('explain async/await in JavaScript', plainProse).reason, 'no_structured_visual_data');
});

test('shouldRunVisualPostPass triggers for structured tables, numeric series, KPIs, formulas, coordinates, and UI-intent prompts', () => {
  const tableReply = [
    'Here is how the three embedded databases stack up for local desktop workloads:',
    '',
    '| Database | Storage | Analytics | License |',
    '|---|---|---|---|',
    '| SQLite | Row | Basic | Public Domain |',
    '| DuckDB | Columnar | Excellent | MIT |',
    '| Postgres | Row | Good | PostgreSQL |',
  ].join('\n');
  const tRes = shouldRunVisualPostPass('which database fits best?', tableReply);
  assert.equal(tRes.run, true);
  assert.equal(tRes.suggestedType, 'compare');

  const kpiReply = [
    'Release v0.5.10 health summary across our main stability indicators:',
    '- Unit tests: 540 (+28%)',
    '- Cold start latency: 142 ms (-19%)',
    '- Crash rate: 0.02% (-50%)',
    '- Weekly active installs: 12400 (+14%)',
  ].join('\n');
  const mRes = shouldRunVisualPostPass('summarize release health', kpiReply);
  assert.equal(mRes.run, true);
  assert.equal(mRes.suggestedType, 'metric');

  const mathReply = 'The damped harmonic oscillator is modeled by f(x) = exp(-0.2*x) * cos(2*x), where the exponential envelope decays monotonically while the cosine factor oscillates between +1 and -1 with period pi.';
  const pRes = shouldRunVisualPostPass('describe damped oscillation', mathReply);
  assert.equal(pRes.run, true);
  assert.equal(pRes.suggestedType, 'plot');

  const mapReply = 'Key stops along the Munich sprint route with their exact WGS84 coordinates: Marienplatz (48.1371, 11.5754), TUM Main Campus (48.1497, 11.5679), and Englischer Garten (48.1642, 11.6056). Total route distance is approximately 4.1 km.';
  const mapRes = shouldRunVisualPostPass('list the Munich stops', mapReply);
  assert.equal(mapRes.run, true);
  assert.equal(mapRes.suggestedType, 'map');
});

test('runVisualPostPass is strictly no-op when disabled (default off)', async () => {
  let called = 0;
  const reply = 'Quarterly revenue breakdown for 2025:\n- Q1: $120k\n- Q2: $145k\n- Q3: $162k\n- Q4: $190k\nGrowth accelerated steadily every quarter.';
  const res = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply,
    // enabled defaults to false
    complete: async () => {
      called += 1;
      return '{"enhance":true,"blocks":[]}';
    },
  });
  assert.equal(called, 0);
  assert.equal(res.applied, false);
  assert.equal(res.text, reply);
  assert.equal(res.reason, 'disabled');
  assert.ok(Number.isFinite(res.latencyMs));
});

test('runVisualPostPass enhances chart, compare, and calc replies cleanly while preserving all facts and links', async () => {
  // 1. Chart enhancement via { enhance: true, blocks: [...] }
  const chartReply = [
    'Quarterly revenue grew steadily across 2025 (see https://example.com/q4-report and file:///tmp/report.csv):',
    '- Q1: 120',
    '- Q2: 145',
    '- Q3: 162',
    '- Q4: 190',
    'Note: figures are approximate and exclude refunds.',
  ].join('\n');

  const chartRes = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply: chartReply,
    enabled: true,
    complete: async (payload) => {
      assert.equal(payload.model, DEFAULT_POSTPASS_MODEL);
      assert.equal(payload.messages.length, 2);
      return JSON.stringify({
        enhance: true,
        position: 'append',
        blocks: [
          {
            type: 'chart',
            variant: 'bar',
            title: '2025 Quarterly Revenue',
            data: [
              { label: 'Q1', value: 120 },
              { label: 'Q2', value: 145 },
              { label: 'Q3', value: 162 },
              { label: 'Q4', value: 190 },
            ],
          },
        ],
      });
    },
  });

  assert.equal(chartRes.applied, true);
  assert.equal(chartRes.reason, 'enhanced');
  assert.deepEqual(chartRes.blockTypes, ['chart']);
  assert.ok(chartRes.text.includes('https://example.com/q4-report'));
  assert.ok(chartRes.text.includes('file:///tmp/report.csv'));
  assert.ok(chartRes.text.includes('```clanker-ui'));

  // 2. Compare enhancement via { enhance: true, markdown: "..." }
  const compareReply = [
    'Comparison of SQLite vs DuckDB for local storage (docs: https://duckdb.org/docs):',
    '',
    '| Engine | Model | Compression | Max file |',
    '|---|---|---|---|',
    '| SQLite | Row-store | Minimal | 281 TB |',
    '| DuckDB | Columnar | High | 281 TB |',
    '',
    'However, SQLite remains simpler for high-concurrency OLTP writes.',
  ].join('\n');

  const compareRes = await runVisualPostPass({
    prompt: 'compare SQLite vs DuckDB on storage and performance',
    reply: compareReply,
    enabled: true,
    complete: async () => JSON.stringify({
      enhance: true,
      markdown: [
        'DuckDB excels at columnar analytics while SQLite leads for OLTP writes (docs: https://duckdb.org/docs). However, SQLite remains simpler for high-concurrency writes, with both supporting up to 281 TB.',
        '',
        '```clanker-ui',
        JSON.stringify({
          type: 'compare',
          title: 'SQLite vs DuckDB',
          columns: [
            { label: 'SQLite' },
            { label: 'DuckDB', highlight: true, badge: 'Analytics' },
          ],
          rows: [
            { feature: 'Model', values: ['Row-store', 'Columnar'] },
            { feature: 'Compression', values: ['Minimal', 'High'] },
            { feature: 'Max file', values: ['281 TB', '281 TB'] },
          ],
        }),
        '```',
      ].join('\n'),
    }),
  });
  assert.equal(compareRes.applied, true);
  assert.deepEqual(compareRes.blockTypes, ['compare']);

  // 3. Calc enhancement via { enhance: true, blocks: [...] }
  const calcReply = [
    'At 10M input tokens per day and $3 per 1M tokens, your daily spend is $30 and monthly spend (30 days) is $900.',
    'You can scale this linearly as daily volume or unit pricing changes.',
  ].join('\n');

  const calcRes = await runVisualPostPass({
    prompt: 'how much would it cost per month at 10M tokens a day?',
    reply: calcReply,
    enabled: true,
    complete: async () => JSON.stringify({
      enhance: true,
      blocks: [
        {
          type: 'calc',
          title: 'Monthly LLM Spend',
          inputs: [
            { name: 'mtok', label: 'M tokens / day', min: 1, max: 50, step: 1, value: 10 },
            { name: 'price', label: 'Price / 1M', min: 0.5, max: 15, step: 0.5, value: 3, prefix: '$' },
          ],
          outputs: [
            { label: 'Monthly spend', expr: 'mtok * price * 30', prefix: '$', decimals: 0, highlight: true },
            { label: 'Daily spend', expr: 'mtok * price', prefix: '$', decimals: 2 },
          ],
        },
      ],
    }),
  });
  assert.equal(calcRes.applied, true);
  assert.deepEqual(calcRes.blockTypes, ['calc']);

  // 4. Model declines ({ enhance: false }) -> verbatim fallback
  const declined = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply: chartReply,
    enabled: true,
    complete: async () => '{"enhance": false}',
  });
  assert.equal(declined.applied, false);
  assert.equal(declined.text, chartReply);
  assert.equal(declined.reason, 'model_declined');
});

test('validatePostPassOutput & runVisualPostPass reject invalid schemas, fabricated secure blocks, prototype keys, dropped URLs/numbers/caveats, malformed JSON, and timeouts', async () => {
  const orig = [
    'Quarterly revenue breakdown (source: https://metrics.example.com/2025 and file:///data/q4.json):',
    '- Q1: 120',
    '- Q2: 145',
    '- Q3: 162',
    '- Q4: 190',
    'However, Q4 figures are approximate pending final audit sign-off.',
  ].join('\n');

  // 1. Fabricated top-level secure block -> rejected
  const secRes = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply: orig,
    enabled: true,
    complete: async () => JSON.stringify({ enhance: true, blocks: [{ type: 'secure', note: 'Paste secret' }] }),
  });
  assert.equal(secRes.applied, false);
  assert.equal(secRes.text, orig);
  assert.match(secRes.reason, /forbidden_secure_block/);

  // 2. Fabricated secure block nested inside a group -> rejected
  assert.equal(
    validateUiBlockSpec({
      type: 'group',
      layout: 'stack',
      items: [
        { type: 'chart', data: [{ label: 'Q1', value: 120 }] },
        { type: 'secure' },
      ],
    }).ok,
    false,
  );

  // 3. Prototype-pollution key in JSON -> rejected
  const protoCandidate = `${orig}\n\n\`\`\`clanker-ui\n{"type":"chart","__proto__":{"polluted":true},"data":[{"label":"Q1","value":120}]}\n\`\`\``;
  const protoCheck = validatePostPassOutput(orig, protoCandidate);
  assert.equal(protoCheck.ok, false);
  assert.equal(protoCheck.reason, 'forbidden_prototype_key');

  // 4. Unsafe JS code in calc/plot expression -> rejected
  assert.equal(
    validateUiBlockSpec({
      type: 'calc',
      inputs: [{ name: 'x', min: 0, max: 10, step: 1, value: 2 }],
      outputs: [{ label: 'Evil', expr: 'eval("process.exit(1)")' }],
    }).ok,
    false,
  );
  assert.equal(
    validateUiBlockSpec({
      type: 'plot',
      domain: [0, 10],
      curves: [{ label: 'Bad var', expr: 'sin(unknownVar)' }],
    }).ok,
    false,
  );

  // 5. Compare column/row length mismatch -> rejected
  assert.equal(
    validateUiBlockSpec({
      type: 'compare',
      columns: [{ label: 'A' }, { label: 'B' }],
      rows: [{ feature: 'Speed', values: ['Fast'] }],
    }).ok,
    false,
  );

  // 6. Dropped https:// or file:// URL -> rejected
  const droppedUrlCandidate = [
    'Quarterly revenue grew from 120 in Q1, 145 in Q2, 162 in Q3 to 190 in Q4. However, Q4 figures are approximate.',
    '```clanker-ui',
    JSON.stringify({ type: 'chart', data: [{ label: 'Q1', value: 120 }, { label: 'Q2', value: 145 }, { label: 'Q3', value: 162 }, { label: 'Q4', value: 190 }] }),
    '```',
  ].join('\n');
  const urlCheck = validatePostPassOutput(orig, droppedUrlCandidate);
  assert.equal(urlCheck.ok, false);
  assert.equal(urlCheck.reason, 'dropped_url');

  // 7. Dropped caveat prose -> rejected
  const droppedCaveatCandidate = [
    'Quarterly revenue breakdown (source: https://metrics.example.com/2025 and file:///data/q4.json): Q1 120, Q2 145, Q3 162, Q4 190.',
    '```clanker-ui',
    JSON.stringify({ type: 'chart', data: [{ label: 'Q1', value: 120 }, { label: 'Q2', value: 145 }, { label: 'Q3', value: 162 }, { label: 'Q4', value: 190 }] }),
    '```',
  ].join('\n');
  const caveatCheck = validatePostPassOutput(orig, droppedCaveatCandidate);
  assert.equal(caveatCheck.ok, false);
  assert.equal(caveatCheck.reason, 'dropped_caveats');

  // 8. Dropped numbers -> rejected
  const droppedNumCandidate = [
    'Quarterly revenue grew nicely (source: https://metrics.example.com/2025 and file:///data/q4.json). However, figures are approximate.',
    '```clanker-ui',
    JSON.stringify({ type: 'chart', data: [{ label: 'Q1', value: 10 }, { label: 'Q2', value: 20 }] }),
    '```',
  ].join('\n');
  const numCheck = validatePostPassOutput(orig, droppedNumCandidate);
  assert.equal(numCheck.ok, false);
  assert.equal(numCheck.reason, 'dropped_numbers');

  // 9. Malformed JSON response -> verbatim fallback
  const badJson = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply: orig,
    enabled: true,
    complete: async () => 'not json at all {{{',
  });
  assert.equal(badJson.applied, false);
  assert.equal(badJson.text, orig);
  assert.equal(badJson.reason, 'malformed_json');

  // 10. Timeout -> verbatim fallback quickly
  const t0 = performance.now();
  const timedOut = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply: orig,
    enabled: true,
    timeoutMs: 40,
    complete: () => new Promise(() => {}),
  });
  const elapsed = performance.now() - t0;
  assert.equal(timedOut.applied, false);
  assert.equal(timedOut.text, orig);
  assert.equal(timedOut.reason, 'timeout');
  assert.ok(elapsed < 500, `expected quick timeout fallback, took ${elapsed.toFixed(1)}ms`);

  // 11. Thrown completer error -> verbatim fallback
  const errored = await runVisualPostPass({
    prompt: 'show quarterly revenue',
    reply: orig,
    enabled: true,
    complete: async () => { throw new Error('Groq 503 unavailable'); },
  });
  assert.equal(errored.applied, false);
  assert.equal(errored.text, orig);
  assert.equal(errored.reason, 'completion_error');
});

test('buildPostPassPrompt includes suggested block type and stays compact', () => {
  const { messages } = buildPostPassPrompt('plot sin(x)', 'The sine wave f(x) = sin(x) oscillates between -1 and 1.', { suggestedType: 'plot' });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[1].content, /Suggested block type.*"plot"/);
});

test('end-to-end ChatRun: deterministic targeted UI hint (no cloud LLM), 0-token on code prompts, opt-out respected, and opt-in post-pass wiring', async (t) => {
  const { ChatStore } = require('../lib/chat-store.ts');
  const { ProjectRegistry } = require('../lib/projects.ts');
  require('./model-fixture.ts').seedModels();
  process.env.GROQ_API_KEY = '';

  class FakeEngine extends EventEmitter {
    constructor(options = {}) { super(); this.cwd = options.cwd; }
    runs = [];
    start(run) { this.runs.push(run); this.running = true; }
    interrupt() { if (this.running) this.complete(true); }
    complete(interrupted = false) { this.running = false; this.emit('event', { type: 'turn_complete', interrupted }); }
    dispose() { this.disposed = true; }
  }

  let visualPostPassFlag = false;
  let capabilitiesHintFlag = false;
  const load = Module._load;
  const vscodeStub = {
    env: { language: 'en' },
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) => ({
          capabilitiesHint: capabilitiesHintFlag,
          visualUiPostPass: visualPostPassFlag,
          visualUiPostPassModel: DEFAULT_POSTPASS_MODEL,
          autoSkillMatch: false,
          chatNames: 'agent',
          continueAfterCrash: false,
        })[key] ?? fallback,
      }),
    },
    Uri: {
      file: (f) => ({ scheme: 'file', fsPath: f, toString: () => f }),
      joinPath: (base, ...parts) => ({ scheme: 'file', fsPath: path.join(String(base), ...parts), toString: () => path.join(String(base), ...parts) }),
    },
  };

  // Freshly load extension.js with stubbed vscode and FakeEngine
  const extPath = require.resolve('../extension.ts');
  const prevCache = require.cache[extPath];
  delete require.cache[extPath];
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    if (request === './lib/stream-engine.ts') return { StreamEngine: FakeEngine };
    if (request === './lib/quota-bridge.ts') {
      return {
        readQuotas: async () => ({ claude: { remaining: 100 }, codex: { remaining: 100 }, gemini: { remaining: 100 } }),
        cachedQuotas: () => ({ claude: { remaining: 100 }, codex: { remaining: 100 }, gemini: { remaining: 100 } }),
        claudeUsageAge: () => 0,
        recordClaudeUsage() {},
        recordUsageLimit() {},
        recordAntigravityLimit() {},
      };
    }
    return load.call(this, request, parent, isMain);
  };
  let ChatWindowManager;
  let setStreamEngineForTests;
  try {
    ({ ChatWindowManager, setStreamEngineForTests } = require('../extension.ts'));
  } finally {
    Module._load = load;
    if (prevCache) require.cache[extPath] = prevCache;
    else delete require.cache[extPath];
  }
  setStreamEngineForTests(FakeEngine);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-genui02-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceDir = path.join(root, 'repo');
  const sessionDir = path.join(root, 'session');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });

  let skillPrefs = { favorites: [], icons: {}, autoMatch: {} };
  let postPassCalls = 0;
  let postPassMock = async () => '{"enhance":false}';

  const chatStore = new ChatStore(sessionDir);
  const projects = new ProjectRegistry(sessionDir);
  const project = projects.add('GenUI', workspaceDir);
  const deps = {
    workspaceDir,
    sessionDir,
    attachmentsDir: path.join(sessionDir, 'attachments'),
    chatStore,
    projects,
    getSkillPrefs: () => skillPrefs,
    getSystemPrompt: () => '',
    getModelPrompts: () => ({}),
    getModels: () => ({}),
    getModelSettings: () => ({}),
    getPermissionMode: () => 'fullAccess',
    notify: () => {},
    notifyHistory: () => {},
    visualUiPostPassEnabled: () => visualPostPassFlag,
    visualUiPostPassComplete: async (payload) => {
      postPassCalls += 1;
      return postPassMock(payload);
    },
  };
  const manager = new ChatWindowManager('/panel', deps);
  deps.chatWindowManager = manager;
  t.after(() => {
    clearTimeout(manager.openTimer);
    for (const r of manager.runs.values()) r.streamEngine.dispose();
    chatStore.flush();
  });

  const newChat = () => manager.runFor(chatStore.save({ ...chatStore.create(), projectId: project.id }).id);

  // 1. Short high-confidence visual prompt ("plot sin(x)") triggers deterministic targeted hint with ZERO cloud/local LLM!
  const run1 = newChat();
  await run1.startTurn({ text: 'plot sin(x)', modelId: 'gpt-6.1-sol-high' });
  const p1 = run1.streamEngine.runs[0].prompt;
  assert.match(p1, /Visual UI hint:.*type "plot"/, 'short visual prompt must receive compact inline plot schema hint');
  assert.match(p1, /"curves"/, 'plot hint should include minimal required keys');
  assert.ok(p1.endsWith('plot sin(x)'));

  // 2. Follow-up visual prompt on a resumed session (clanker-ui-blocks already used!) STILL gets targeted inline hint for the new type!
  run1.streamEngine.emit('event', { type: 'session', sessionId: 'sess-1', agent: 'codex' });
  run1.streamEngine.emit('event', { type: 'delta', text: 'Here is the sine wave plot.' });
  run1.streamEngine.complete(false);
  await run1.startTurn({ text: 'Zinseszinsrechner', modelId: 'gpt-6.1-sol-high' });
  const p2 = run1.streamEngine.runs[1].prompt;
  assert.match(p2, /Visual UI hint:.*type "calc"/, 'follow-up short German calc prompt on resumed session must receive compact calc hint');
  run1.streamEngine.complete(false);

  capabilitiesHintFlag = true;
  await run1.startTurn({ text: 'Draw a flowchart of the review workflow', modelId: 'gpt-6.1-sol-high' });
  const flowPrompt = run1.streamEngine.runs[2].prompt;
  assert.match(flowPrompt, /Visual UI hint:.*type "flowchart".*"nodes".*"edges"/);
  assert.equal(run1.lastTurnSteering, null, 'a schema hint never gets a second reminder');
  run1.streamEngine.complete(false);
  await run1.startTurn({ text: 'Help me decide between Postgres, SQLite, and DuckDB', modelId: 'gpt-6.1-sol-high' });
  const [rule] = run1.lastTurnSteering.evaluated;
  assert.equal(rule.rule_id, 'ui-block-inline-schema');
  assert.equal(run1.streamEngine.runs[3].prompt.includes('clanker-ui'), rule.included);
  run1.streamEngine.emit('event', { type: 'delta', text: '```clanker-ui\n{"type":"flowchart","nodes":[]}\n```' });
  run1.streamEngine.complete(false);
  const outcome = JSON.parse(fs.readFileSync(path.join(run1.deps.sessionDir, 'scaffolding-telemetry.jsonl'), 'utf8').trim());
  assert.equal(outcome.rule_id, rule.rule_id);
  assert.equal(outcome.adopted, true);
  assert.equal(outcome.schema_valid, false);
  capabilitiesHintFlag = false;

  // 3. Ordinary coding / debugging prompt -> ZERO extra tokens!
  const runCode = newChat();
  await runCode.startTurn({ text: 'fix the chart component CSS alignment bug', modelId: 'gpt-6.1-sol-high' });
  const pCode = runCode.streamEngine.runs[0].prompt;
  assert.doesNotMatch(pCode, /Visual UI hint|clanker-ui/);
  assert.equal(pCode, 'PROJECT: GenUI\n\nfix the chart component CSS alignment bug');
  runCode.streamEngine.complete(false);

  // 4. Explicit opt-out autoMatch['clanker-ui-blocks'] === false -> ZERO extra tokens even on explicit chart prompt!
  skillPrefs = { favorites: [], icons: {}, autoMatch: { 'clanker-ui-blocks': false } };
  const runOptOut = newChat();
  await runOptOut.startTurn({ text: 'show a bar chart of Q1: 120, Q2: 145, Q3: 162, Q4: 190', modelId: 'gpt-6.1-sol-high' });
  const pOptOut = runOptOut.streamEngine.runs[0].prompt;
  assert.doesNotMatch(pOptOut, /Visual UI hint|clanker-ui/);
  assert.equal(pOptOut, 'PROJECT: GenUI\n\nshow a bar chart of Q1: 120, Q2: 145, Q3: 162, Q4: 190');
  runOptOut.streamEngine.complete(false);

  // 5. Post-pass OFF by default -> zero calls on completed numeric reply
  const numericReply = [
    'Quarterly revenue summary for 2025:',
    '- Q1: $120k',
    '- Q2: $145k',
    '- Q3: $162k',
    '- Q4: $190k',
    'Growth accelerated in every quarter of the year.',
  ].join('\n');
  const runOff = newChat();
  await runOff.startTurn({ text: 'summarize our 2025 quarterly numbers', modelId: 'gpt-6.1-sol-high' });
  runOff.streamEngine.emit('event', { type: 'delta', text: numericReply });
  runOff.streamEngine.complete(false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(postPassCalls, 0, 'post-pass must never run when visualUiPostPass is false');

  // 6. Post-pass ON -> enhances reply, updates saved message, posts webview visualUiPostPass event
  visualPostPassFlag = true;
  postPassMock = async () => JSON.stringify({
    enhance: true,
    blocks: [
      {
        type: 'chart',
        variant: 'bar',
        title: '2025 Quarterly Revenue',
        unit: 'k',
        prefix: '$',
        data: [
          { label: 'Q1', value: 120 },
          { label: 'Q2', value: 145 },
          { label: 'Q3', value: 162 },
          { label: 'Q4', value: 190 },
        ],
      },
    ],
  });
  const posted = [];
  const runOn = newChat();
  const makeHost = (arr) => ({ panel: { webview: { postMessage: (msg) => arr.push(msg) } }, webviewFiles: () => [], selectModel() {}, replay() {} });
  runOn.hosts.add(makeHost(posted));
  await runOn.startTurn({ text: 'summarize our 2025 quarterly numbers', modelId: 'gpt-6.1-sol-high' });
  runOn.streamEngine.emit('event', { type: 'delta', text: numericReply });
  runOn.streamEngine.complete(false);
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(postPassCalls, 1);
  const assistantMsg = runOn.chat.messages.findLast((m) => m.role === 'assistant');
  assert.match(assistantMsg.text, /```clanker-ui/);
  assert.ok(assistantMsg.text.includes('Q4: $190k'));
  assert.equal(assistantMsg.visualUiPostPass?.applied, true);
  assert.deepEqual(assistantMsg.visualUiPostPass?.blockTypes, ['chart']);
  const webviewEvent = posted.find((m) => m.type === 'visualUiPostPass');
  assert.ok(webviewEvent, 'webview should receive live visualUiPostPass update');
  assert.equal(webviewEvent.text, assistantMsg.text);

  // 7. Post-pass ON + fabricated secure block -> strictly rejected, original reply stays verbatim
  postPassMock = async () => JSON.stringify({ enhance: true, blocks: [{ type: 'secure' }] });
  const posted2 = [];
  const runReject = newChat();
  runReject.hosts.add(makeHost(posted2));
  await runReject.startTurn({ text: 'summarize our 2025 quarterly numbers', modelId: 'gpt-6.1-sol-high' });
  runReject.streamEngine.emit('event', { type: 'delta', text: numericReply });
  runReject.streamEngine.complete(false);
  await new Promise((r) => setTimeout(r, 50));

  const rejectMsg = runReject.chat.messages.findLast((m) => m.role === 'assistant');
  assert.equal(rejectMsg.text, numericReply, 'invalid post-pass must leave original reply verbatim');
  assert.equal(posted2.some((m) => m.type === 'visualUiPostPass'), false);
});
