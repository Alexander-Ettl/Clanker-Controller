'use strict';

// === Consolidated from agent-titles.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseAnnotationTitle, readAgyTitle, readAgentTitle, hasAgentTitles } = require('../lib/agent-titles.ts');

const ID = '0182f5ab-398b-4bc1-8130-d4859bb460e5';

test('an Antigravity annotation yields its title', () => {
  assert.equal(parseAnnotationTitle('title:"Fix API Value Hoverover Z-Index"\n'), 'Fix API Value Hoverover Z-Index');
  assert.equal(parseAnnotationTitle('title:"  Spaced \\"quoted\\"   name "'), 'Spaced "quoted" name');
  assert.equal(parseAnnotationTitle('other:1\ntitle: "Second line"'), 'Second line');
});

test('non-ASCII titles written as escaped UTF-8 bytes decode back', () => {
  // "Größe ändern" as protobuf text writes it
  assert.equal(parseAnnotationTitle('title:"Gr\\303\\266\\303\\237e \\303\\244ndern"'), 'Größe ändern');
  assert.equal(parseAnnotationTitle('title:"Gr\\xc3\\xb6\\xc3\\x9fe"'), 'Größe');
  assert.equal(parseAnnotationTitle('title:"Größe"'), 'Größe');
});

test('no title, an empty title or garbage give an empty string', () => {
  assert.equal(parseAnnotationTitle(''), '');
  assert.equal(parseAnnotationTitle(undefined), '');
  assert.equal(parseAnnotationTitle('subtitle:"x"'), '');
  assert.equal(parseAnnotationTitle('title:"   "'), '');
});

test('a long title is shortened', () => {
  assert.equal(parseAnnotationTitle(`title:"${'word '.repeat(40)}"`).length <= 80, true);
});

test('readAgyTitle reads <id>.pbtxt and ignores anything that is not a conversation id', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-titles-'));
  try {
    fs.writeFileSync(path.join(dir, `${ID}.pbtxt`), 'title:"Role Boundary Test"');
    fs.writeFileSync(path.join(dir, 'secret.pbtxt'), 'title:"Should not be read"');
    assert.equal(await readAgyTitle(ID, { dir }), 'Role Boundary Test');
    assert.equal(await readAgyTitle('4e448a65-ee1c-4975-8698-1b998c135574', { dir }), ''); // no file yet
    assert.equal(await readAgyTitle('../secret', { dir }), '');
    assert.equal(await readAgyTitle('', { dir }), '');
    assert.equal(await readAgyTitle(undefined, { dir }), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only Antigravity (gemini) chats have a readable agent title', async () => {
  assert.equal(hasAgentTitles('gemini'), true);
  assert.equal(hasAgentTitles('claude'), false);
  assert.equal(hasAgentTitles('codex'), false);
  assert.equal(hasAgentTitles('toString'), false);
  assert.equal(await readAgentTitle('claude', ID), '');
});

})();

// === Consolidated from investigation-bridge.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createInvestigationBridge, investigationOptions, cleanRequest, UNAVAILABLE } = require('../lib/investigation-bridge.ts');

function setup({ available = true, reviewModels = [{ id: 'claude-opus-5-5-high', agent: 'claude' }], api } = {}) {
  const manager = Object.assign(new EventEmitter(), { snapshot: () => ({ jobs: [], runs: [], ledger: {}, version: manager.version }), version: 1 });
  const calls = [];
  const investigations = available ? { manager, api: api || (async request => { calls.push(request); return request.action === 'handoff' ? { projectId: 'project-a', prompt: 'REVIEW THIS' } : { ok: request.action }; }) } : null;
  const posted = [];
  const reviews = [];
  const bridge = createInvestigationBridge({
    getInvestigations: () => investigations,
    getOptions: () => ({ reviewModels }),
    review: async request => { reviews.push(request); return { projectId: request.projectId, modelId: request.modelId }; },
    post: message => posted.push(message),
  });
  return { bridge, manager, calls, posted, reviews };
}
const ask = (bridge, request, requestId = 'r1') => bridge.handle({ type: 'investigations', requestId, request });

test('a request is answered with its own id and a fresh snapshot', async () => {
  const { bridge, calls, posted } = setup();
  await ask(bridge, { action: 'start', id: 'job-1', ignored: '<script>' });
  assert.deepEqual(calls, [{ action: 'start', id: 'job-1' }], 'extra fields never reach the backend');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'investigationsResult');
  assert.equal(posted[0].requestId, 'r1');
  assert.equal(posted[0].ok, true);
  assert.deepEqual(posted[0].state.jobs, []);
});

test('malformed requests fail with an error and never reach the manager', async () => {
  const { bridge, calls, posted } = setup();
  const bad = [undefined, null, 'list', {}, { action: 'rm' }, { action: 'start' }, { action: 'start', id: { $ne: 1 } }, { action: 'start', id: '../x' },
    { action: 'openArtifact', runId: 'r', name: '..\\..\\secret.txt' }, { action: 'openArtifact', runId: 'r', name: 'C:\\x' },
    { action: 'create', projectId: 'p', limits: { dailyTokens: '1e9' } }, { action: 'create', projectId: 'p', limits: { surprise: 1 } }, { action: 'create', projectId: 'p', expiresAt: 'soon' },
    { action: 'review', runId: 'r' }];
  for (const [index, request] of bad.entries()) await ask(bridge, request, `bad-${index}`);
  assert.deepEqual(calls, []);
  assert.equal(posted.length, bad.length);
  assert.ok(posted.every((message, index) => message.ok === false && message.requestId === `bad-${index}` && message.error));
});

test('messages without a usable request id are ignored', async () => {
  const { bridge, posted } = setup();
  await bridge.handle({ type: 'investigations', request: { action: 'list' } });
  await bridge.handle({ type: 'investigations', requestId: 7, request: { action: 'list' } });
  await bridge.handle(null);
  assert.deepEqual(posted, []);
});

test('backend failures come back as errors with the state to show beside them', async () => {
  const { bridge, posted, manager } = setup({ api: async () => { throw new Error('Pause the investigation before changing limits.'); } });
  manager.version = 9;
  await ask(bridge, { action: 'configure', id: 'job-1', limits: { maxRuns: 2 } });
  assert.equal(posted[0].ok, false);
  assert.equal(posted[0].error, 'Pause the investigation before changing limits.');
  assert.equal(posted[0].state.version, 9);
});

test('another IDE host owning the manager is reported, not faked', async () => {
  const { bridge, posted } = setup({ available: false });
  await ask(bridge, { action: 'list' });
  assert.equal(posted[0].ok, false);
  assert.equal(posted[0].unavailable, true);
  assert.equal(posted[0].error, UNAVAILABLE);
  assert.equal(bridge.subscribed, false);
});

test('manager changes are pushed once per view and stop when the view is disposed', async () => {
  const { bridge, manager, posted } = setup();
  assert.equal(manager.listenerCount('change'), 0, 'nothing is subscribed before the view asks');
  await ask(bridge, { action: 'list' }, 'a');
  await ask(bridge, { action: 'list' }, 'b');
  assert.equal(manager.listenerCount('change'), 1);
  posted.length = 0;
  manager.emit('change', { jobs: [{ id: 'x' }], runs: [], ledger: {} });
  assert.deepEqual(posted.map(message => [message.type, message.available, message.state.jobs[0].id]), [['investigationsState', true, 'x']]);
  bridge.dispose();
  assert.equal(manager.listenerCount('change'), 0);
  posted.length = 0;
  manager.emit('change', { jobs: [], runs: [], ledger: {} });
  await ask(bridge, { action: 'list' }, 'late');
  assert.deepEqual(posted, [], 'a disposed view receives nothing');
});

test('a result that arrives after disposal is dropped', async () => {
  let release;
  const { bridge, posted, manager } = setup({ api: () => new Promise(resolve => { release = resolve; }) });
  const pending = ask(bridge, { action: 'list' });
  await new Promise(resolve => setImmediate(resolve));
  bridge.dispose();
  release({});
  await pending;
  assert.deepEqual(posted, []);
  assert.equal(manager.listenerCount('change'), 0);
});

test('Review with… opens the project the report belongs to, with the chosen model, and nothing else', async () => {
  const { bridge, calls, reviews, posted } = setup();
  await ask(bridge, { action: 'review', runId: 'run-1', modelId: 'claude-opus-5-5-high' });
  assert.deepEqual(calls, [{ action: 'handoff', runId: 'run-1' }]);
  assert.deepEqual(reviews, [{ projectId: 'project-a', prompt: 'REVIEW THIS', modelId: 'claude-opus-5-5-high' }]);
  assert.equal(posted[0].ok, true);
  assert.deepEqual(posted[0].result, { projectId: 'project-a', modelId: 'claude-opus-5-5-high' });
});

test('Review with… refuses a model that is not on the offered list, Flash included', async () => {
  const { bridge, calls, reviews, posted } = setup();
  await ask(bridge, { action: 'review', runId: 'run-1', modelId: 'gemini-3.8-flash-high' });
  assert.deepEqual(reviews, []);
  assert.deepEqual(calls, []);
  assert.equal(posted[0].ok, false);
});

test('Review with… reports a project that can no longer be opened and sends nothing', async () => {
  const { posted } = await (async () => {
    const context = setup();
    context.bridge = createInvestigationBridge({
      getInvestigations: () => ({ manager: context.manager, api: async () => ({ projectId: 'gone', prompt: 'p' }) }),
      getOptions: () => ({ reviewModels: [{ id: 'm' }] }),
      review: async () => { throw new Error('Project folder is missing.'); },
      post: message => context.posted.push(message),
    });
    await ask(context.bridge, { action: 'review', runId: 'r', modelId: 'm' });
    return context;
  })();
  assert.equal(posted[0].ok, false);
  assert.equal(posted[0].error, 'Project folder is missing.');
});

test('cleanRequest keeps only the documented fields', () => {
  assert.deepEqual(cleanRequest({ action: 'create', projectId: 'p', model: 'gemini-3.8-flash-high', limits: { maxRuns: 2 }, expiresAt: 5, extra: 1 }),
    { action: 'create', projectId: 'p', model: 'gemini-3.8-flash-high', limits: { maxRuns: 2 }, expiresAt: 5 });
  assert.deepEqual(cleanRequest({ action: 'stopAll', id: 'x' }), { action: 'stopAll' });
});

test('options offer Flash for diagnosis and every other connected model for review', () => {
  const models = [
    { id: 'gemini-3.8-flash-high', model: 'gemini-3.8-flash-high', agent: 'gemini', label: 'Flash High' },
    { id: 'gemini-3.1-pro-high', model: 'gemini-3.1-pro-high', agent: 'gemini', label: 'Pro' },
    { id: 'claude-opus-5-5-high', model: 'claude-opus-5-5', agent: 'claude', label: 'Opus' },
    { id: 'gpt-6.1-sol-high', model: 'gpt-6.1-sol', agent: 'codex', label: 'Sol' },
  ];
  const options = investigationOptions({ projects: [{ id: 'a', name: 'A', root: '/a', secret: 1 }, { id: 'b', name: 'B' }], projectId: 'a', models, isEnabled: agent => agent !== 'codex' });
  assert.deepEqual(options.projects, [{ id: 'a', name: 'A', root: '/a' }]);
  assert.deepEqual(options.flashModels.map(model => model.id), ['gemini-3.8-flash-high']);
  assert.deepEqual(options.reviewModels.map(model => model.id), ['gemini-3.1-pro-high', 'claude-opus-5-5-high']);
  assert.equal(options.projectId, 'a');
});

})();

// === Consolidated from investigation-fixloop.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { InvestigationManager, FIX_DEFAULTS, removeTree } = require('../lib/investigation-manager.ts');
const { investigate } = require('../lib/investigation-runner.ts');
const { pickFixer } = require('../lib/investigation-commands.ts');

const BACKEND = 'ai-chat-panel/lib/scheduler-queue.js', VISUAL = 'ai-chat-panel/media/style.css', ANCHOR = 'ai-chat-panel/extension.js';
const finding = (title, area, extra = {}) => ({ title, severity: 'high', status: 'observed', kind: 'bug', area, fixPrompt: `Fix: ${title}`,
  evidence: [{ file: ANCHOR, line: 1, detail: 'seen here' }], expected: 'works', observed: 'broken', suspectedCause: 'n/a', reproduction: 'n/a', uncertainty: 'none', ...extra });

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fixloop-test-'));
  t.after(() => { try { removeTree(path.join(dir, 'storage', 'investigations', 'workspaces', 'x')); } catch { /* may not exist */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const root = path.join(dir, 'project');
  for (const [file, body] of [[BACKEND, 'const queue = bad();\n'], [VISUAL, '.pill { color: red; }\n'], [ANCHOR, '// entry\n'], ['ai-chat-panel/test/check.js', ''], ['package.json', '{}']]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), body);
  }
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  return { dir, root, directory: path.join(dir, 'storage', 'investigations', 'run-1') };
}
const jobFor = (root, extra = {}) => ({ id: 'x', root, model: 'gemini-3.8-flash-high', recipe: 'fixloop', backlog: [], handled: [], fingerprints: {},
  limits: { ...FIX_DEFAULTS }, ...extra });
const route = async ({ area }) => area === 'visual' ? { agent: 'claude', model: 'claude-x' } : { agent: 'codex', model: 'codex-x' };
const passing = async () => ({ code: 0, output: 'ok', stderr: '' });
const cycle = (context, deps) => investigate({ run: { topic: 'bugs: project binding and scheduling' }, signal: new AbortController().signal, resolveFixer: route, ...context }, deps);

test('a cycle finds, routes each prompt, fixes in a copy, verifies from the diff and reports every category', async t => {
  const p = project(t); const job = jobFor(p.root); const prompts = []; const fixes = [];
  const result = await cycle({ job, directory: p.directory }, {
    execute: passing,
    flash: async ({ prompt, maxTokens }) => {
      prompts.push({ prompt, maxTokens });
      if (prompts.length === 1) return { tokens: 100000, report: { summary: 'Two bugs.', questions: [], findings: [finding('Queue drops turns', 'backend'), finding('Pill is the wrong colour', 'visual'), finding('Third bug', 'backend', { severity: 'low' }),
        finding('Fourth bug', 'backend', { severity: 'low' })] } };
      return { tokens: 50000, report: { summary: 'Both fixes hold.', verdicts: [{ id: 'F1', verdict: 'fixed', reason: 'diff addresses it' }, { id: 'F2', verdict: 'unfixed', reason: 'colour still red' }],
        newIssues: [finding('Fix left a stale comment', 'backend', { severity: 'low' })] } };
    },
    fixer: async ({ agent, cwd, prompt }) => {
      fixes.push({ agent, prompt });
      const file = agent === 'claude' ? VISUAL : BACKEND;
      fs.writeFileSync(path.join(cwd, file), `// edited by ${agent} #${fixes.length}\n`);
      return { reply: 'fixed: changed it', tokens: 1234 };
    },
  });
  assert.equal(fixes.length, 3, 'only the first fixesPerCycle findings are attempted'); // F1 high backend, F2 high visual, F3 low backend
  const claude = fixes.find(fix => fix.agent === 'claude'); assert.match(claude.prompt, /Pill is the wrong colour/); assert.match(claude.prompt, /Fix: Pill is the wrong colour/);
  assert.equal(fixes.filter(fix => fix.agent === 'codex').length, 2);
  assert.equal(prompts.length, 2); assert.equal(prompts[1].maxTokens, job.limits.maxTokensPerRun - 100000);
  assert.match(prompts[1].prompt, /edited by codex/); assert.match(prompts[1].prompt, /Fixer \(claude\) said: fixed: changed it/);
  assert.equal(result.tokens, 150000);
  assert.equal(fs.readFileSync(path.join(p.root, BACKEND), 'utf8'), 'const queue = bad();\n', 'the real checkout is never touched');
  const names = list => list.map(item => item.title);
  assert.deepEqual(names(result.loop.fixed), ['Queue drops turns']);
  assert.deepEqual(names(result.loop.unfixed), ['Pill is the wrong colour']);
  assert.deepEqual(names(result.loop.unverified), ['Third bug'], 'applied but not covered by a verdict');
  assert.deepEqual(names(result.loop.newIssues), ['Fix left a stale comment']);
  assert.deepEqual(names(result.loop.additional), ['Fourth bug']);
  assert.deepEqual(names(result.backlog).sort(), ['Fix left a stale comment', 'Fourth bug', 'Pill is the wrong colour']);
  assert.equal(result.backlog.find(item => item.title === 'Pill is the wrong colour').attempts, 1);
  assert.equal(result.done, false); assert.equal(result.cleanStreak, 0);
  const patch = path.join(p.directory, 'changes.patch');
  assert.ok(result.artifacts.includes(patch));
  execFileSync('git', ['apply', '--check', patch], { cwd: p.root, windowsHide: true }); // the user can apply it to the real checkout
});

test('a change that breaks the syntax check is reverted, retried once, then given up on', async t => {
  const p = project(t); let job = jobFor(p.root, { limits: { ...FIX_DEFAULTS, fixesPerCycle: 1 } }); let broken = false;
  const deps = { execute: async (command, args) => ({ code: broken && /check\.js$/.test(args[0]) ? 1 : 0, output: 'out', stderr: '' }),
    flash: async () => ({ tokens: 10000, report: { summary: 's', questions: [], findings: job.backlog.length ? [] : [finding('Bad queue', 'backend')] } }),
    fixer: async ({ cwd }) => { fs.writeFileSync(path.join(cwd, BACKEND), 'syntax error {{{\n'); broken = true; return { reply: 'fixed', tokens: null }; } };
  const first = await cycle({ job, directory: p.directory }, deps);
  assert.equal(first.loop.unfixed.length, 1); assert.equal(first.loop.unfixed[0].gaveUp, false); assert.match(first.loop.unfixed[0].reason, /reverted/);
  assert.equal(fs.readFileSync(path.join(p.root, '..', 'storage', 'investigations', 'workspaces', 'x', 'snapshot', BACKEND), 'utf8'), 'const queue = bad();\n');
  assert.equal(first.backlog.length, 1);
  job = { ...job, backlog: first.backlog }; broken = false;
  const second = await cycle({ job, directory: path.join(p.dir, 'run-2') }, deps);
  assert.equal(second.loop.unfixed[0].gaveUp, true); assert.equal(second.backlog.length, 0, 'two failed attempts drop it from the backlog');
  assert.match(second.loop.unfixed[0].title, /Bad queue/);
});

test('without fixer, usage or budget the cycle reports instead of spending', async t => {
  const p = project(t);
  const unrouted = await cycle({ job: jobFor(p.root), directory: p.directory, resolveFixer: async () => null }, { execute: passing,
    flash: async () => ({ tokens: 5000, report: { summary: 's', questions: [], findings: [finding('A bug', 'backend')] } }), fixer: async () => assert.fail('no fixer may run') });
  assert.equal(unrouted.loop.unfixed.length, 1); assert.match(unrouted.loop.unfixed[0].reason, /No fixer/); assert.equal(unrouted.backlog[0].attempts, undefined, 'a skipped finding is not an attempt');
  const unknown = await cycle({ job: jobFor(p.root), directory: path.join(p.dir, 'run-2') }, { execute: passing,
    flash: async () => ({ tokens: null, report: { summary: 's', questions: [], findings: [finding('A bug', 'backend')] } }), fixer: async () => assert.fail('unknown usage must not spend more') });
  assert.equal(unknown.tokens, null); assert.equal(unknown.loop.additional.length, 1);
});

test('four clean lenses in a row end the loop; one finding resets the count', async t => {
  const p = project(t); let findings = [];
  const deps = { execute: passing, flash: async () => ({ tokens: 1000, report: { summary: 's', questions: [], findings } }), fixer: async () => ({ reply: 'not fixed', tokens: null }) };
  const clean = await cycle({ job: jobFor(p.root, { cleanStreak: 3 }), directory: p.directory }, deps);
  assert.equal(clean.cleanStreak, 4); assert.equal(clean.done, true);
  findings = [finding('Late bug', 'backend')];
  const dirty = await cycle({ job: jobFor(p.root, { cleanStreak: 3 }), directory: path.join(p.dir, 'run-2') }, deps);
  assert.equal(dirty.cleanStreak, 0); assert.equal(dirty.done, false);
});

test('Flash may not invent evidence in a finding or a verification', async t => {
  const p = project(t);
  await assert.rejects(cycle({ job: jobFor(p.root), directory: p.directory }, { execute: passing,
    flash: async () => ({ tokens: 1, report: { summary: 's', questions: [], findings: [finding('Ghost', 'backend', { evidence: [{ file: 'nowhere.js', line: 1, detail: 'x' }] })] } }) }), /supplied source file/);
  await assert.rejects(cycle({ job: jobFor(p.root), directory: path.join(p.dir, 'run-2') }, { execute: passing,
    flash: async () => ({ tokens: 1, report: { summary: 's', questions: [], findings: [finding('Real', 'backend', { fixPrompt: 'x' }), { ...finding('Extra field', 'backend'), patch: 'diff' }] } }) }), /unsupported fields/);
});

test('fixers are picked by area, fall back to the other agent, and never spend unmeasured or scarce quota', () => {
  const ok = { remaining: 90, secondary: { remaining: 80 } };
  const base = { isEnabled: () => true, modelFor: agent => ({ model: `${agent}-m`, label: agent }), quotas: { claude: ok, codex: ok } };
  assert.equal(pickFixer({ area: 'visual' }, { reservePercent: 50 }, base).agent, 'claude');
  assert.equal(pickFixer({ area: 'backend' }, { reservePercent: 50 }, base).agent, 'codex');
  assert.equal(pickFixer({ area: 'backend' }, { reservePercent: 50 }, { ...base, quotas: { claude: ok, codex: { remaining: 20 } } }).agent, 'claude');
  assert.equal(pickFixer({ area: 'backend' }, { reservePercent: 50 }, { ...base, quotas: { claude: ok, codex: { remaining: 90, secondary: { remaining: 10 } } } }).agent, 'claude');
  assert.equal(pickFixer({ area: 'visual' }, { reservePercent: 50 }, { ...base, isEnabled: agent => agent === 'codex' }).agent, 'codex');
  assert.equal(pickFixer({ area: 'visual' }, { reservePercent: 50 }, { ...base, quotas: {} }), null, 'an unreadable quota is not safe to spend');
  assert.equal(pickFixer({ area: 'backend' }, { reservePercent: 50 }, { ...base, backendAgent: 'claude', visualAgent: 'codex' }).agent, 'claude');
});

function manager(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fixloop-manager-'));
  const root = path.join(dir, 'project'); fs.mkdirSync(root);
  let now = Date.parse('2026-10-04T20:00:00Z');
  const instance = new InvestigationManager({ storageDir: path.join(dir, 'storage'), projects: { get: () => ({ id: 'p', root }) }, now: () => now, pollMs: 1e9,
    availableModels: () => ['gemini-3.8-flash-high'], readQuota: async () => ({ remaining: 90, observedAt: now, secondary: { remaining: 80 } }),
    runner: async () => ({ tokens: 1000, findings: [], fingerprint: 'f' }), ...options });
  t.after(() => { instance.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { instance, dir, advance: ms => { now += ms; } };
}
const settle = async m => { for (let n = 0; m.ticking && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 2)); };

test('a fix-loop task gets its own defaults, cycles through the four lenses, and finishes when the runner says nothing is left', async t => {
  const topics = [];
  const { instance, advance } = manager(t, { runner: async ({ run, job }) => { topics.push(run.topic); return { tokens: 1000, findings: [], fingerprint: run.topic, loop: { fixed: [] }, backlog: [], handled: [], cleanStreak: topics.length, done: topics.length === 5, summary: 's' }; } });
  const job = instance.create({ projectId: 'p', recipe: 'fixloop' });
  assert.equal(job.recipe, 'fixloop'); assert.equal(job.limits.maxRunMinutes, 45); assert.equal(job.limits.fixesPerCycle, 3);
  assert.throws(() => instance.create({ projectId: 'p', recipe: 'free-for-all' }), /Unknown investigation recipe/);
  instance.start(job.id); await settle(instance);
  for (let n = 0; n < 4; n++) { advance(11 * 60000); await instance.tick(); await settle(instance); }
  assert.deepEqual(topics.slice(0, 4).map(topic => topic.split(':')[0]), ['bugs', 'code review', 'security review', 'simplification']);
  assert.equal(topics.length, 5);
  assert.equal(instance.job(job.id).enabled, false); assert.equal(instance.job(job.id).reason, 'Finished: nothing left to fix');
  assert.equal(instance.snapshot().runs.at(-1).loop.fixed.length, 0);
});

test('the hourly allowance holds a second task back even when the day has no limit', async t => {
  const { instance } = manager(t, { runner: async () => ({ tokens: 200000, findings: [], fingerprint: 'f' }) });
  const first = instance.create({ projectId: 'p', limits: { hourlyTokens: 300000 } }), second = instance.create({ projectId: 'p', limits: { hourlyTokens: 300000 } });
  instance.start(first.id); await settle(instance); instance.start(second.id); await settle(instance);
  assert.equal(instance.snapshot().runs.length, 1); assert.match(instance.job(second.id).reason, /Hourly allowance/);
  assert.throws(() => instance.create({ projectId: 'p', limits: { hourlyTokens: 1000 } }), /Hourly allowance must cover/);
});

test('deleting a task removes it and its workspace, keeps its reports and spent allowance, and never touches linked dependencies', async t => {
  const { instance, dir } = manager(t);
  const job = instance.create({ projectId: 'p', recipe: 'fixloop' }); instance.start(job.id); await settle(instance);
  const real = path.join(dir, 'real-node-modules'); fs.mkdirSync(real); fs.writeFileSync(path.join(real, 'keep.txt'), 'dependency');
  const checkout = path.join(dir, 'storage', 'investigations', 'workspaces', job.id, 'snapshot'); fs.mkdirSync(checkout, { recursive: true });
  fs.writeFileSync(path.join(checkout, 'copy.js'), 'x'); fs.symlinkSync(real, path.join(checkout, 'node_modules'), 'junction');
  const tokens = instance.snapshot().ledger['2026-10-04'].tokens;
  instance.remove(job.id);
  assert.equal(instance.snapshot().jobs.length, 0); assert.equal(instance.snapshot().runs.length, 1, 'reports stay as history');
  assert.equal(instance.snapshot().ledger['2026-10-04'].tokens, tokens, 'deleting cannot reset the allowance');
  assert.equal(fs.existsSync(path.join(dir, 'storage', 'investigations', 'workspaces', job.id)), false);
  assert.equal(fs.readFileSync(path.join(real, 'keep.txt'), 'utf8'), 'dependency');
  assert.throws(() => instance.job(job.id), /not found/);
  assert.equal(JSON.parse(fs.readFileSync(instance.file, 'utf8')).jobs.length, 0, 'the deletion is persisted');
});

test('deleting a task mid-run stops the run, then cleans up the workspace', async t => {
  let started;
  const begun = new Promise(resolve => { started = resolve; });
  const { instance, dir } = manager(t, { runner: ({ signal, job }) => new Promise((_, reject) => { fs.mkdirSync(path.join(path.dirname(path.join(dir, 'storage', 'investigations', 'x')), 'workspaces', job.id), { recursive: true }); signal.addEventListener('abort', () => reject(signal.reason)); started(); }) });
  const job = instance.create({ projectId: 'p' }); instance.start(job.id); await begun;
  instance.remove(job.id); await settle(instance);
  assert.equal(instance.snapshot().jobs.length, 0); assert.equal(instance.snapshot().runs[0].status, 'interrupted'); assert.match(instance.snapshot().runs[0].reason, /deleted/);
  assert.equal(fs.existsSync(path.join(dir, 'storage', 'investigations', 'workspaces', job.id)), false);
});

})();

// === Consolidated from investigations.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { InvestigationManager, validateLimits } = require('../lib/investigation-manager.ts');
const { investigate, validateReport, processOutput, usageTotal, extractJson, runFlash } = require('../lib/investigation-runner.ts');

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-investigation-test-'));
  const root = path.join(dir, 'project'); fs.mkdirSync(root);
  let now = Date.parse('2026-10-04T20:00:00Z'); let calls = 0;
  const projects = { get: () => ({ id: 'p', root }) };
  const manager = new InvestigationManager({ storageDir: path.join(dir, 'storage'), projects, now: () => now,
    availableModels: () => ['gemini-3.8-flash-high'], readQuota: async () => ({ remaining: 90, observedAt: now, secondary: { remaining: 80 } }),
    runner: async () => { calls++; return { tokens: 1000, findings: [], fingerprint: 'same' }; }, ...options });
  t.after(() => { manager.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const job = manager.create({ projectId: 'p' });
  return { manager, job, root, dir, calls: () => calls, advance: ms => { now += ms; } };
}

async function settle(manager) { for (let n = 0; manager.ticking && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 2)); assert.equal(manager.ticking, false); }

test('unknown, stale, assumed and low secondary quota cannot start Flash', async t => {
  for (const quota of [null, { remaining: 90, observedAt: 0 }, { remaining: 90, observedAt: Date.parse('2026-10-04T20:00:00Z'), assumedReset: true },
    { remaining: 90, observedAt: Date.parse('2026-10-04T20:00:00Z'), secondary: { remaining: 10 } }]) {
    await t.test(JSON.stringify(quota), async t => {
      const f = fixture(t, { readQuota: async () => quota }); f.manager.start(f.job.id); await settle(f.manager);
      assert.equal(f.calls(), 0); assert.match(f.manager.job(f.job.id).reason, /quota/);
    });
  }
});

test('reservations persist before dispatch and the hourly cap blocks other recipes', async t => {
  let manager;
  const f = fixture(t, { runner: async () => {
    const disk = JSON.parse(fs.readFileSync(manager.file));
    assert.equal(disk.ledger['2026-10-04'].tokens, 250000); assert.equal(disk.runs.at(-1).status, 'running');
    return { tokens: 35000, findings: [] };
  } }); manager = f.manager;
  f.manager.configure(f.job.id, { hourlyTokens: 250000 }); f.manager.start(f.job.id); await settle(f.manager);
  const second = f.manager.create({ projectId: 'p', limits: { hourlyTokens: 250000 } }); f.manager.start(second.id); await settle(f.manager);
  assert.equal(f.manager.snapshot().runs.length, 1); assert.equal(f.manager.snapshot().ledger['2026-10-04'].tokens, 35000);
  assert.match(f.manager.job(second.id).reason, /Hourly allowance reached/);
});

test('unknown token telemetry retains reservation and pauses; failures do not retry', async t => {
  const f = fixture(t, { runner: async () => ({ tokens: null, findings: [] }) });
  f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(f.manager.job(f.job.id).enabled, false); assert.equal(f.manager.snapshot().ledger['2026-10-04'].tokens, 250000);
  assert.match(f.manager.job(f.job.id).reason, /Usage unavailable/);
});

test('project moves and missing selected models pause or defer without fallback', async t => {
  const f = fixture(t, { availableModels: () => ['gemini-3.1-pro'] });
  f.manager.start(f.job.id); await settle(f.manager); assert.equal(f.calls(), 0);
  f.manager.availableModels = () => ['gemini-3.8-flash-high'];
  f.manager.projects = { get: () => null }; f.advance(60001); await f.manager.tick();
  assert.equal(f.manager.job(f.job.id).enabled, false); assert.equal(f.calls(), 0);
});

test('stop cancels active work, freezes recurrence and keeps consumed reservation', async t => {
  const f = fixture(t, { runner: ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  f.manager.start(f.job.id);
  for (let n = 0; !f.manager.active && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(f.manager.active); f.manager.stopAll(); await settle(f.manager);
  assert.equal(f.manager.snapshot().runs[0].status, 'interrupted'); assert.equal(f.manager.job(f.job.id).enabled, false);
  assert.equal(f.manager.snapshot().ledger['2026-10-04'].tokens, 250000);
});

test('restart keeps an armed loop armed, marks its run resumable and does not reset the allowance', async t => {
  const f = fixture(t);
  f.manager.state.runs.push({ id: 'lost', jobId: f.job.id, status: 'running', chargedTokens: 40000, findings: [] });
  f.manager.state.ledger['2026-10-04'] = { tokens: 40000, runs: 1 }; f.manager.job(f.job.id).enabled = true; f.manager.persist();
  f.manager.dispose();
  const recovered = new InvestigationManager({ storageDir: path.dirname(f.manager.dir), projects: f.manager.projects, now: f.manager.now });
  assert.equal(recovered.snapshot().runs[0].status, 'interrupted'); assert.equal(recovered.job(f.job.id).enabled, true);
  assert.equal(recovered.job(f.job.id).resumeRunId, 'lost'); assert.match(recovered.job(f.job.id).reason, /Resuming/);
  assert.equal(recovered.snapshot().ledger['2026-10-04'].tokens, 40000); recovered.dispose();
  // A loop the user had already paused stays paused after a restart.
  const paused = new InvestigationManager({ storageDir: path.dirname(f.manager.dir), projects: f.manager.projects, now: f.manager.now });
  paused.state.runs.push({ id: 'lost2', jobId: f.job.id, status: 'running', chargedTokens: 0, findings: [] }); paused.job(f.job.id).enabled = false; paused.job(f.job.id).resumeRunId = undefined; paused.persist(); paused.dispose();
  const again = new InvestigationManager({ storageDir: path.dirname(f.manager.dir), projects: f.manager.projects, now: f.manager.now });
  assert.equal(again.job(f.job.id).enabled, false); assert.equal(again.job(f.job.id).resumeRunId, undefined); again.dispose();
});

test('invalid limits and unsupported solution fields are rejected', () => {
  assert.throws(() => validateLimits({ reservePercent: 0 })); assert.throws(() => validateLimits({ maxRuns: Infinity }));
  assert.throws(() => validateReport({ summary: '', findings: [], questions: [], fixes: [] }, new Map()), /unsupported/);
  const finding = { title: 'bug', severity: 'high', status: 'suspected', evidence: [{ file: '../secret', line: 1, detail: 'x' }], expected: '', observed: '', suspectedCause: '', reproduction: '', uncertainty: '' };
  assert.throws(() => validateReport({ summary: '', findings: [finding], questions: [] }, new Map()), /supplied source/);
});

test('token accounting includes reported cache and thinking, and missing usage stays unknown', () => {
  assert.equal(usageTotal(null), null); assert.equal(usageTotal({ input_tokens: 100 }), null);
  assert.equal(usageTotal({ total_tokens: 900, input_tokens: 800, output_tokens: 100 }), 900);
  assert.equal(usageTotal({ input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 500, thinking_tokens: 80 }), 700);
  assert.equal(usageTotal({ input_tokens: -1, output_tokens: 20 }), null);
});

test('foreground activity and expired jobs never dispatch, and ownership prevents duplicate managers', async t => {
  const f = fixture(t, { isForegroundBusy: () => true });
  assert.throws(() => new InvestigationManager({ storageDir: path.dirname(f.manager.dir) }), /Another investigation manager/);
  f.manager.start(f.job.id); await settle(f.manager); assert.equal(f.calls(), 0);
  f.manager.isForegroundBusy = () => false; f.advance(8 * 3600000 + 1); await f.manager.tick();
  assert.equal(f.manager.job(f.job.id).enabled, false); assert.equal(f.manager.job(f.job.id).reason, 'Expired'); assert.equal(f.calls(), 0);
});

test('a source snapshot includes dirty source, excludes secrets and keeps the product unchanged', async t => {
  const f = fixture(t); execFileSync('git', ['init', '-q'], { cwd: f.root, windowsHide: true });
  fs.mkdirSync(path.join(f.root, 'ai-chat-panel', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(f.root, 'ai-chat-panel', 'test'), { recursive: true }); fs.writeFileSync(path.join(f.root, 'ai-chat-panel', 'test', 'check.js'), '');
  fs.writeFileSync(path.join(f.root, 'package.json'), '{}');
  const file = path.join(f.root, 'ai-chat-panel', 'lib', 'scheduler-queue.js'); fs.writeFileSync(file, 'const broken = true;\n');
  fs.writeFileSync(path.join(f.root, '.env'), 'SECRET=do-not-copy');
  const directory = path.join(f.dir, 'run'); let prompts = 0;
  const result = await investigate({ job: f.manager.job(f.job.id), run: { topic: 'project binding and scheduling' }, directory, signal: new AbortController().signal }, {
    execute: async () => ({ code: 0, output: 'passed', stderr: '' }),
    flash: async ({ prompt, cwd }) => {
      prompts++; assert.match(prompt, /broken = true/); assert.doesNotMatch(prompt, /do-not-copy/);
      assert.equal(fs.existsSync(path.join(cwd, '.env')), false);
      return { tokens: 700, report: { summary: 'No verified issue.', findings: [], questions: [] } };
    }
  });
  assert.equal(prompts, 1); assert.equal(result.tokens, 700); assert.equal(fs.readFileSync(file, 'utf8'), 'const broken = true;\n');
  assert.ok(fs.existsSync(path.join(directory, 'report.json')));
});

test('process cancellation terminates an actual local child without invoking any AI CLI', async () => {
  const controller = new AbortController();
  const running = processOutput(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { signal: controller.signal, timeoutMs: 5000 });
  setTimeout(() => controller.abort(new Error('test stop')), 100);
  await assert.rejects(running, /test stop/);
});

test('CLI option detection reads the usage text the Go CLI prints on stderr', () => {
  const { cliHelp } = require('../lib/investigation-runner.ts');
  const help = cliHelp(process.execPath, ['-e', 'console.error("Usage: --json-schema")']);
  assert.match(help, /--json-schema/);
});

test('a foreground yield retries later without disabling the job, and stops after three in a row', async t => {
  let busy = true;
  const f = fixture(t, { isForegroundBusy: () => busy, pollMs: 1e9,
    runner: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
  f.manager.start(f.job.id);
  for (let n = 1; n <= 3; n++) {
    busy = false; f.advance(61000); const pending = f.manager.tick(); await new Promise(resolve => setTimeout(resolve, 5));
    busy = true; f.manager.active.controller.abort(new Error('Yielded to foreground work')); await pending;
    const job = f.manager.job(f.job.id);
    assert.equal(job.enabled, true, `yield ${n} keeps the job armed`); assert.equal(job.completedRuns, 0);
    assert.equal(f.manager.snapshot().ledger['2026-10-04'].runs, 0);
    assert.equal(job.nextRunAt - f.manager.state.runs.at(-1).finishedAt, 60000, `yield ${n} retries after exactly one minute`);
    if (n < 3) assert.match(job.reason, /retrying/);
    else assert.equal(job.yields, 3);
  }
  busy = false; f.advance(61000); const last = f.manager.tick(); await new Promise(resolve => setTimeout(resolve, 5));
  busy = true; f.manager.active.controller.abort(new Error('Yielded to foreground work')); await last;
  assert.equal(f.manager.job(f.job.id).enabled, false); assert.match(f.manager.job(f.job.id).reason, /Yielded/);
});

test('jobs run in parallel up to the cap, each holding its own reservation', async t => {
  let running = 0, peak = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { maxParallel: () => 2, pollMs: 1e9,
    runner: async () => { peak = Math.max(peak, ++running); await gate; running--; return { tokens: 1000, findings: [], fingerprint: 'same' }; } });
  const second = f.manager.create({ projectId: 'p' }), third = f.manager.create({ projectId: 'p' });
  for (const id of [f.job.id, second.id, third.id]) f.manager.job(id).enabled = true;
  const tick = f.manager.tick();
  for (let n = 0; f.manager.actives.size < 2 && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(f.manager.actives.size, 2);
  const snapshot = f.manager.snapshot();
  assert.equal(snapshot.activeRunIds.length, 2); assert.equal(snapshot.ledger['2026-10-04'].tokens, 500000);
  assert.equal(f.manager.job(third.id).completedRuns, 0, 'the third job waits for a free slot');
  release(); await tick;
  assert.equal(peak, 2); assert.equal(f.manager.snapshot().ledger['2026-10-04'].tokens, 2000);
});

test('a sleep during a run is retried without penalty and refunds a run that never reached the model', async t => {
  const f = fixture(t, { pollMs: 1e9, runner: async ({ onProgress }) => { onProgress('tests'); f.advance(2 * 3600000); throw new Error('Process time limit reached'); } });
  f.manager.start(f.job.id); await settle(f.manager);
  const job = f.manager.job(f.job.id), run = f.manager.snapshot().runs[0];
  assert.equal(run.status, 'interrupted'); assert.match(run.reason, /slept/);
  assert.equal(job.enabled, true); assert.equal(job.completedRuns, 0); assert.match(job.reason, /retrying/);
  assert.deepEqual(f.manager.snapshot().ledger['2026-10-04'], { tokens: 0, runs: 0 });
});

test('a check that dies before the model is reached gives its token reservation back', async t => {
  const f = fixture(t, { runner: async ({ onProgress }) => { onProgress('tests'); throw new Error('Process time limit reached'); } });
  f.manager.start(f.job.id); await settle(f.manager);
  const run = f.manager.snapshot().runs[0];
  assert.equal(run.status, 'failed'); assert.equal(run.chargedTokens, 0); assert.equal(f.manager.job(f.job.id).enabled, false);
  assert.deepEqual(f.manager.snapshot().ledger['2026-10-04'], { tokens: 0, runs: 1 });
});

test('the system is held awake while a task is armed and released when nothing is', async t => {
  let held = 0, released = 0;
  const f = fixture(t, { pollMs: 1e9, keepAwake: () => { held++; return { release() { released++; } }; } });
  assert.equal(held, 0); f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(held, 1); assert.equal(f.manager.snapshot().keepingAwake, true);
  f.manager.stopAll(); assert.equal(released, 1); assert.equal(f.manager.snapshot().keepingAwake, false);
});

test('extractJson tolerates fences and trailing text but rejects missing objects', () => {
  assert.deepEqual(extractJson('```json\n{"a":"}{","b":[1]}\n```\nDone.'), { a: '}{', b: [1] });
  assert.deepEqual(extractJson('{"a":1}\n{"a":2}'), { a: 1 });
  assert.throws(() => extractJson('no json here'), /no JSON/);
  assert.throws(() => extractJson('{"a":'), /incomplete/);
});

test('saved loops that still carry the removed daily limits load without them', () => {
  const limits = validateLimits({ dailyTokens: 1000000, dailyRuns: 4, maxRuns: 3 });
  assert.equal(limits.maxRuns, 3); assert.equal('dailyTokens' in limits, false); assert.equal('dailyRuns' in limits, false);
});

test('back-to-back loops start the next run at once and Run now skips a long wait', async t => {
  const f = fixture(t); assert.equal(f.job.limits.intervalMinutes, 0);
  f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(f.manager.job(f.job.id).nextRunAt, f.manager.now());
  f.manager.pause(f.job.id);
  const slow = f.manager.create({ projectId: 'p', limits: { intervalMinutes: 60 } });
  f.manager.start(slow.id); await settle(f.manager);
  assert.ok(f.manager.job(slow.id).nextRunAt > f.manager.now()); const before = f.calls();
  f.manager.runNow(slow.id); await settle(f.manager);
  assert.equal(f.calls(), before + 1);
});

test('Run now overrules foreground priority, for the admission and for the run itself, and only for that run', async t => {
  let busy = true;
  const f = fixture(t, { isForegroundBusy: () => busy, runner: async () => { await new Promise(resolve => setTimeout(resolve, 5)); return { tokens: 1000, findings: [] }; } });
  f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(f.calls(), 0); assert.match(f.manager.job(f.job.id).reason, /Foreground work has priority/);
  f.manager.runNow(f.job.id); await settle(f.manager);
  assert.equal(f.manager.snapshot().runs[0].status, 'completed', 'the run was not yielded while chats were busy');
  assert.equal(f.manager.job(f.job.id).forced, undefined, 'the override ends with the run');
  f.advance(1); await f.manager.tick(); await settle(f.manager);
  assert.equal(f.manager.snapshot().runs.length, 1, 'the next scheduled run waits for the foreground again');
});

test('the sidebar timer start is persisted and explicit resume starts a fresh elapsed period', async t => {
  const f = fixture(t);
  f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(f.manager.job(f.job.id).startedAt, f.manager.now());
  assert.equal(JSON.parse(fs.readFileSync(f.manager.file)).jobs[0].startedAt, f.manager.now());
  f.manager.pause(f.job.id); f.advance(60000);
  f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(f.manager.job(f.job.id).startedAt, f.manager.now());
});

test('unchanged source pauses without consuming a slot, repeated reports, or keeping the system awake', async t => {
  let calls = 0, released = 0;
  const f = fixture(t, { keepAwake: () => ({ release() { released++; } }), runner: async () => {
    calls++; return { skipped: true, reason: 'No new source since the last interface test' };
  } });
  f.manager.start(f.job.id); await settle(f.manager);
  const job = f.manager.job(f.job.id);
  assert.equal(job.enabled, false); assert.equal(job.completedRuns, 0);
  assert.match(job.reason, /No new source.*paused/);
  assert.equal(f.manager.snapshot().runs.length, 0, 'a skipped run leaves no report behind');
  assert.equal(JSON.parse(fs.readFileSync(f.manager.file)).runs.length, 0);
  assert.equal(f.manager.snapshot().keepingAwake, false); assert.equal(released, 1);
  assert.deepEqual(f.manager.snapshot().ledger['2026-10-04'], { tokens: 0, runs: 0 });
  f.advance(60000); await f.manager.tick(); assert.equal(calls, 1);
  f.manager.start(job.id); await settle(f.manager); assert.equal(calls, 2, 'explicit restart can check changed source');
});

test('findings remain visible in each report even when a previous loop found them', async t => {
  const finding = { title: 'Missing asset', evidence: [{ file: 'ui:chat', line: 1, detail: '404' }] };
  const f = fixture(t, { runner: async () => ({ tokens: 1000, findings: [finding, finding] }) });
  f.manager.start(f.job.id); await settle(f.manager); f.manager.pause(f.job.id);
  const second = f.manager.create({ projectId: 'p' });
  f.manager.start(second.id); await settle(f.manager);
  assert.deepEqual(f.manager.snapshot().runs.map(run => run.findings.length), [1, 1]);
});

test('a completed over-budget review retains its findings, charges actual usage and pauses', async t => {
  const f = fixture(t, { runner: async () => ({ tokens: 171507, findings: [{ title: 'Issue', evidence: [] }] }) });
  const job = f.manager.create({ projectId: 'p', recipe: 'tester' });
  f.manager.start(job.id); await settle(f.manager);
  assert.equal(f.manager.snapshot().runs[0].findings.length, 1);
  assert.equal(f.manager.snapshot().ledger['2026-10-04'].tokens, 171507);
  assert.equal(f.manager.job(job.id).enabled, false); assert.match(f.manager.job(job.id).reason, /exceeded/);
});

test('failed model telemetry above the reservation is charged rather than lost', async t => {
  const f = fixture(t, { runner: async () => { throw Object.assign(new Error('Measured token allowance reached.'), { tokenUsage: 270000 }); } });
  f.manager.start(f.job.id); await settle(f.manager);
  assert.equal(f.manager.snapshot().runs[0].chargedTokens, 270000);
  assert.equal(f.manager.snapshot().ledger['2026-10-04'].tokens, 270000);
});

test('old interface reports recover findings and final token usage once under the storage lock', t => {
  const f = fixture(t); const job = f.manager.create({ projectId: 'p', recipe: 'tester' });
  const dir = path.join(f.manager.dir, 'old-run'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ findings: [{ title: 'Missing asset', evidence: [] }] }));
  fs.writeFileSync(path.join(dir, 'flash.jsonl'), 'incomplete line\n' + JSON.stringify({ event: 'result', result: { usage: { total_tokens: 171507 } } }));
  f.manager.state.runs.push({ id: 'old-run', jobId: job.id, topic: 'interface testing', status: 'completed', day: '2026-10-04', chargedTokens: 60000, tokenUsage: 60000, findings: [], questions: ['Visual review failed'] });
  f.manager.state.ledger['2026-10-04'] = { tokens: 60000, runs: 1 }; f.manager.persist(); f.manager.dispose();
  const options = { storageDir: path.dirname(f.manager.dir), projects: f.manager.projects, now: f.manager.now };
  for (let n = 0; n < 2; n++) {
    const recovered = new InvestigationManager(options);
    assert.equal(recovered.snapshot().runs[0].findings.length, 1);
    assert.equal(recovered.snapshot().runs[0].reviewIncomplete, true);
    assert.equal(recovered.snapshot().ledger['2026-10-04'].tokens, 171507);
    assert.match(recovered.job(job.id).reason, /exceeded/); recovered.dispose();
  }
});

test('Flash keeps a successful final response over budget and sums distinct step usage without double charging updates', async t => {
  const f = fixture(t);
  const options = { cwd: f.dir, prompt: 'fixture', model: 'gemini-3.8-flash-high', signal: new AbortController().signal, maxTokens: 60000, timeoutMs: 1000 };
  const help = () => '--agent --json-schema --disable-slash-commands --sandbox --mode --print-timeout';
  const answer = await runFlash(options, { binary: 'fake-cli', help, execute: async (_command, _args, { onLine }) => {
    onLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '{"summary":"ok","findings":[],"questions":[]}', usage: { total_tokens: 171507 } } }));
    return { code: 0 };
  } });
  assert.equal(answer.tokens, 171507); assert.equal(answer.report.summary, 'ok');
  await assert.rejects(runFlash(options, { binary: 'fake-cli', help, execute: async (_command, _args, { onLine }) => {
    const step = (index, total) => onLine(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c', step_index: index, step_type: 'agent_response', state: 'COMPLETE', usage: { total_tokens: total } } }));
    step(1, 20000); step(1, 30000); step(2, 31000);
    assert.fail('must stop before another request');
  } }), error => error.tokenUsage === 61000 && /allowance/.test(error.message));
});

test('Gemini scout startup does not count as a model response, and status reaches the caller through analyze', async t => {
  const f = fixture(t), states = [];
  const { analyze } = require('../lib/loop-agents.ts');
  const result = await analyze({ target: { agent: 'gemini', model: 'gemini-3.8-flash-high' }, cwd: f.dir, prompt: 'fixture',
    signal: new AbortController().signal, maxTokens: 1000, timeoutMs: 1000, onStatus: state => states.push(state) }, {
    flash: options => runFlash(options, { binary: 'fake-cli', help: () => '--agent --json-schema --disable-slash-commands --sandbox --mode --print-timeout',
      execute: async (_command, _args, { onLine }) => {
        onLine(JSON.stringify({ event: 'init', conversation_id: 'fixture' }));
        onLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'user_input', state: 'DONE' } }));
        assert.deepEqual(states, ['waiting']);
        onLine(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'answer' } }));
        assert.deepEqual(states, ['waiting', 'running']);
        onLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '{"summary":"ok","findings":[],"questions":[]}', usage: { total_tokens: 10 } } }));
        return { code: 0 };
      } })
  });
  assert.equal(result.tokens, 10);
});

})();

// === Consolidated from loop-command.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseInterval, parseLoopCommand } = require('../lib/loop-command.ts');

test('intervals: seconds, minutes, hours and combinations', () => {
  assert.equal(parseInterval('5m'), 5);
  assert.equal(parseInterval('90s'), 1.5);
  assert.equal(parseInterval('2h'), 120);
  assert.equal(parseInterval('1h30m'), 90);
  assert.equal(parseInterval('5'), null);
  assert.equal(parseInterval('soon'), null);
  assert.equal(parseInterval(''), null);
});

test('/loop with no arguments or "help" explains itself; stop stops', () => {
  assert.deepEqual(parseLoopCommand(''), { action: 'help' });
  assert.deepEqual(parseLoopCommand('help'), { action: 'help' });
  assert.deepEqual(parseLoopCommand(' STOP '), { action: 'stop' });
});

test('/loop <interval> <prompt> with optional limits', () => {
  assert.deepEqual(parseLoopCommand('5m check the build'), { action: 'start', everyMinutes: 5, prompt: 'check the build' });
  assert.deepEqual(parseLoopCommand('2h --max 6 --for 8h run the tests\nand report'), { action: 'start', everyMinutes: 120, maxRuns: 6, forMinutes: 480, prompt: 'run the tests\nand report' });
  assert.deepEqual(parseLoopCommand('10m --max=3 hi'), { action: 'start', everyMinutes: 10, maxRuns: 3, prompt: 'hi' });
});

test('bad input gets a message that says what to type', () => {
  assert.match(parseLoopCommand('check the build').error, /not an interval/);
  assert.match(parseLoopCommand('5m').error, /needs a prompt/);
  assert.match(parseLoopCommand('5m --max 0 x').error, /whole number/);
  assert.match(parseLoopCommand('5m --for soon x').error, /duration/);
  assert.match(parseLoopCommand('30s x').error, /between 1 minute and 24 hours/);
  assert.match(parseLoopCommand('48h x').error, /between 1 minute and 24 hours/);
});

test('a prompt that merely starts with a dash is not read as a flag', () => {
  assert.equal(parseLoopCommand('5m --version check please').prompt, '--version check please');
});

})();

// === Consolidated from loop-compliance.test.js ===
(() => {
const assert = require('node:assert/strict');
const test = require('node:test');
const { redactPersonalData, redactText, scanCompliance, validIban } = require('../lib/loop-compliance.ts');

const files = entries => new Map(Object.entries(entries));
const titles = findings => findings.map(finding => finding.title);

test('personal data is replaced inside its line and line numbers stay valid', () => {
  const body = ['const a = 1;', 'mail("anna.schmidt@firma.de");', 'const iban = "DE02120300000000202051";', 'call("+49 171 1234567");', 'end'].join('\n');
  const out = redactPersonalData(files({ 'src/a.js': body }));
  const lines = out.contents.get('src/a.js').split('\n');
  assert.equal(lines.length, 5);
  assert.equal(lines[1], 'mail("[email]");');
  assert.equal(lines[2], 'const iban = "[iban]";');
  assert.equal(lines[3], 'call("[phone]");');
  assert.deepEqual(out.counts, { email: 1, iban: 1, phone: 1 });
  assert.equal(body.includes('anna.schmidt'), true, 'the input is not changed');
});

test('examples, file names and look-alikes are not personal data', () => {
  const text = [
    'user@example.com test@localhost img@2x.png logo@3x.webp "@scope/pkg" pkg@1.2.3 noreply@users.noreply.github.com',
    'DE89 3704 0044 0532 0130 00 AB12 CDEF GHIJ KLMN',
    'const n = 20240131; const price = 1234567; 2024-01-31 12:30:45',
  ].join('\n');
  const out = redactPersonalData(files({ 'a.js': text }));
  assert.equal(out.total, 0);
  assert.equal(out.contents.get('a.js'), text);
});

test('IBAN needs a valid checksum', () => {
  assert.equal(validIban('DE02 1203 0000 0000 2020 51'), true);
  assert.equal(validIban('DE02 1203 0000 0000 2020 52'), false);
  assert.equal(validIban('DE89370400440532013000'), false, 'documentation example');
});

test('redactText covers diffs and command output', () => {
  assert.equal(redactText('+  to: "max@kunde.io"'), '+  to: "[email]"');
});

test('remote fonts, trackers, CDNs and embeds are found with their lines', () => {
  const findings = scanCompliance(files({
    'index.html': ['<html><body>', '<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">',
      '<script src="https://cdn.jsdelivr.net/npm/x/dist/x.js"></script>', '<iframe src="https://www.youtube.com/embed/abc"></iframe>',
      '<script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>', '<a href="/impressum">Impressum</a> <a href="/datenschutz">Datenschutz</a></body></html>'].join('\n'),
  }));
  const names = titles(findings);
  assert.ok(names.includes('Fonts are loaded from Google servers'));
  assert.ok(names.includes('Tracking or analytics script is loaded'));
  assert.ok(names.includes('Scripts or styles are loaded from a public CDN'));
  assert.ok(names.includes('Third-party embed loads without a click'));
  assert.equal(findings[0].severity, 'high');
  assert.equal(findings.find(f => f.title.startsWith('Fonts')).evidence[0].line, 2);
  assert.ok(findings.every(f => f.suggestion && f.kind === 'compliance' && f.source === 'compliance' && f.aspects[0] === 'compliance'));
  assert.ok(!names.includes('No legal notice (Impressum) found') && !names.includes('No privacy notice (Datenschutzerklärung) found'));
});

test('a tracker in a file that handles consent is only a reminder to check', () => {
  const [finding] = scanCompliance(files({ 'src/consent.js': 'if (consent.analytics) loadScript("https://www.googletagmanager.com/gtag/js");' }));
  assert.equal(finding.severity, 'medium');
  assert.equal(finding.status, 'suspected');
});

test('a site without imprint or privacy page is flagged, a library is not', () => {
  const site = scanCompliance(files({ 'index.html': '<body><a href="/about">About</a></body>' }));
  assert.deepEqual(titles(site).sort(), ['No legal notice (Impressum) found', 'No privacy notice (Datenschutzerklärung) found']);
  assert.equal(site.find(f => f.title.startsWith('No privacy')).severity, 'high');
  assert.deepEqual(scanCompliance(files({ 'src/lib.js': 'export const add = (a, b) => a + b;' })), []);
});

test('a form that asks for contact details needs a privacy note nearby', () => {
  const site = { 'index.html': '<body><a href="/impressum">I</a><a href="/datenschutz">D</a></body>' };
  const bare = '<form><input type="email" name="email"><button>Send</button></form>';
  assert.ok(titles(scanCompliance(files({ ...site, 'contact.html': bare }))).includes('Form collects personal data without a privacy notice'));
  const noted = bare.replace('<button>', '<p>Siehe Datenschutz</p><button>');
  assert.ok(!titles(scanCompliance(files({ ...site, 'contact.html': noted }))).includes('Form collects personal data without a privacy notice'));
});

test('personal data in logs and http:// forms are indicators; tests and docs are ignored', () => {
  const findings = scanCompliance(files({
    'src/auth.js': 'function login(req) {\n  console.log("login", req.body.email);\n}',
    'page.html': '<a href="/impressum">i</a><a href="/datenschutz">d</a><form action="http://shop.example/pay"></form>',
    'test/auth.test.js': 'console.log(email); fetch("https://fonts.googleapis.com/css")',
    'docs/notes.md': 'We use fonts.googleapis.com',
  }));
  const names = titles(findings);
  assert.ok(names.includes('Personal data may be written to logs'));
  assert.ok(names.includes('Resource or form uses unencrypted http://'));
  assert.ok(!names.includes('Fonts are loaded from Google servers'));
});

test('stored personal data is reported without its value', () => {
  const redacted = redactPersonalData(files({ 'seed.js': 'const owner = "anna.schmidt@firma.de";' }));
  const finding = scanCompliance(files({ 'seed.js': 'const owner = "anna.schmidt@firma.de";' }), redacted).find(f => f.title.startsWith('Real-looking personal data'));
  assert.ok(finding);
  assert.ok(!JSON.stringify(finding).includes('anna.schmidt'));
  assert.equal(finding.evidence[0].line, 1);
});

})();

// === Consolidated from loop-workspace.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { snapshotProject, prepareWorkspace, addWorktree, removeWorktree, removeTree, head, dirty } = require('../lib/loop-workspace.ts');
const { git } = require('../lib/loop-exec.ts');

test('snapshot waits for shared destination directories before copying parallel files across batches', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-snapshot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project'), workspace = path.join(dir, 'workspace');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  const files = Array.from({ length: 70 }, (_, index) => `file-${index}.js`);
  for (const file of files) fs.writeFileSync(path.join(root, 'lib', file), file);

  const mkdir = fs.promises.mkdir.bind(fs.promises), copyFile = fs.promises.copyFile.bind(fs.promises);
  const pending = [];
  let mkdirCalls = 0;
  t.mock.method(fs.promises, 'mkdir', (...args) => {
    mkdirCalls++;
    const task = new Promise(resolve => setImmediate(resolve)).then(() => mkdir(...args));
    pending.push(task);
    return task;
  });
  t.mock.method(fs.promises, 'copyFile', (source, target) => {
    assert.ok(fs.existsSync(path.dirname(target)), 'copy must wait until its destination directory exists');
    return copyFile(source, target);
  });

  try {
    const result = await snapshotProject(root, workspace);
    assert.equal(result.copied, files.length);
    assert.equal(mkdirCalls, 1, 'files sharing a directory reuse its creation promise');
    for (const file of files) assert.equal(fs.readFileSync(path.join(result.checkout, 'lib', file), 'utf8'), file);
  } finally {
    await Promise.allSettled(pending);
  }
});

test('preparation rebuilds a snapshot whose initial baseline commit failed', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-incomplete-'));
  t.after(() => removeTree(dir));
  const root = path.join(dir, 'project'), workspace = path.join(dir, 'workspace');
  const snapshot = path.join(workspace, 'snapshot');
  fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'source.js'), 'current source');
  fs.mkdirSync(snapshot, { recursive: true });
  git(snapshot, ['init', '-q']);
  fs.writeFileSync(path.join(snapshot, 'partial.txt'), 'left over from the failed preparation');

  const checkout = await prepareWorkspace(root, workspace);
  assert.ok(head(checkout));
  assert.equal(dirty(checkout), false);
  assert.equal(fs.existsSync(path.join(checkout, 'partial.txt')), false);
  assert.equal(fs.readFileSync(path.join(checkout, 'source.js'), 'utf8'), 'current source');
  assert.equal(fs.readFileSync(path.join(root, 'source.js'), 'utf8'), 'current source');
});

test('preparation and resumed cleanup leave the host free to handle other work', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-background-copy-'));
  t.after(() => removeTree(dir));
  const root = path.join(dir, 'project'), workspace = path.join(dir, 'workspace');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'source.js'), 'original');

  // Any of these synchronous operations on the host would block chats on a large tree.
  const mocks = ['readdirSync', 'lstatSync', 'mkdirSync', 'rmSync', 'symlinkSync'].map(name => {
    const original = fs[name];
    return t.mock.method(fs, name, (target, ...args) => {
      assert.ok(!String(target).startsWith(dir), `${name} must run in the background for project files`);
      return original.call(fs, target, ...args);
    });
  });
  let ticks = 0;
  const heartbeat = setInterval(() => ticks++, 10);
  let checkout;
  try {
    checkout = await prepareWorkspace(root, workspace);
    fs.writeFileSync(path.join(checkout, 'source.js'), 'discard');
    fs.writeFileSync(path.join(checkout, 'untracked.js'), 'discard');
    assert.equal(await prepareWorkspace(root, workspace), checkout);
    assert.ok(ticks > 0, 'the host must continue processing timers during preparation');
  } finally {
    clearInterval(heartbeat);
    for (const mock of mocks) mock.mock.restore();
  }
  assert.equal(fs.readFileSync(path.join(checkout, 'source.js'), 'utf8'), 'original');
  assert.equal(fs.existsSync(path.join(checkout, 'untracked.js')), false);
  assert.equal(fs.readFileSync(path.join(root, 'source.js'), 'utf8'), 'original');
});

test('preparation can be cancelled without leaving a background copy running', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cancel-copy-'));
  // Windows may briefly retain file handles after the worker and Git have been killed.
  const cleanup = () => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  t.after(cleanup);
  const root = path.join(dir, 'project'), workspace = path.join(dir, 'workspace');
  fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'source.js'), 'original');
  const controller = new AbortController();
  const stopped = new Error('Stopped by user');
  const preparation = prepareWorkspace(root, workspace, { signal: controller.signal });
  controller.abort(stopped);
  await assert.rejects(preparation, error => error === stopped);
  await assert.rejects(prepareWorkspace(root, workspace, { signal: controller.signal }), error => error === stopped);
  assert.equal(fs.readFileSync(path.join(root, 'source.js'), 'utf8'), 'original');
  await cleanup();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(fs.existsSync(workspace), false, 'a stopped worker must not recreate the workspace');
});

test('long paths survive snapshot staging, resumed cleanup and fix worktrees with longpaths disabled in the repository', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-longpaths-'));
  t.after(() => removeTree(dir));
  const root = path.join(dir, 'project'), workspace = path.join(dir, 'workspace');
  const relative = path.join(...Array.from({ length: 5 }, (_, i) => `archive-${i}-${'x'.repeat(44)}`), 'source.js');
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), 'baseline');

  const checkout = await prepareWorkspace(root, workspace);
  git(checkout, ['config', 'core.longpaths', 'false']); // Old workspaces must also work.
  assert.ok(path.join(checkout, relative).length > 260);
  assert.match(git(checkout, ['ls-files']), /source\.js/);
  const baseline = head(checkout);
  fs.writeFileSync(path.join(checkout, relative), 'uncommitted');
  const untracked = path.join(checkout, path.dirname(relative), 'untracked.js');
  fs.writeFileSync(untracked, 'discard');
  assert.equal(await prepareWorkspace(root, workspace), checkout);
  assert.equal(head(checkout), baseline);
  assert.equal(fs.readFileSync(path.join(checkout, relative), 'utf8'), 'baseline');
  assert.equal(fs.existsSync(untracked), false);

  const fix = addWorktree(checkout, workspace, root, 'long-path-fix');
  assert.equal(fs.readFileSync(path.join(fix, relative), 'utf8'), 'baseline');
  fs.writeFileSync(path.join(fix, relative), 'fixed');
  git(fix, ['add', '-A']); git(fix, ['commit', '-q', '-m', 'fix']);
  git(checkout, ['cherry-pick', head(fix)]);
  removeWorktree(checkout, fix, 'long-path-fix');
  assert.equal(fs.existsSync(fix), false);
  assert.equal(fs.readFileSync(path.join(checkout, relative), 'utf8'), 'fixed');
  assert.equal(fs.readFileSync(path.join(root, relative), 'utf8'), 'baseline');
});

})();

// === Consolidated from routine-parser.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const parser = require('../lib/routine-parser.ts');

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'core', 'protocol', 'fixtures', 'routine');

test('parseRoutineMarkdown matches golden vector rust/protocol/fixtures/routine/slice2-sample.md', () => {
  const md = fs.readFileSync(path.join(FIXTURES, 'slice2-sample.md'), 'utf8');
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'slice2-sample.expected.json'), 'utf8'));
  const res = parser.parseRoutineMarkdown(md);
  assert.equal(res.ok, true, `unexpected errors: ${JSON.stringify(res.errors)}`);
  const { sourceHash, ...withoutHash } = res.routine;
  assert.match(sourceHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(withoutHash, expected);
});

test('parseRoutineMarkdown supports verbatim text fence, inferred merge lanes, and prompt file references', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtn-parse-'));
  fs.writeFileSync(path.join(dir, 'lane-a.md'), 'Prompt loaded from file.');
  const md = `---
title: File Ref Demo
---

## [split] fanout: Two lanes

### a: From file
> prompt: ./lane-a.md

### b: From fence
\`\`\`text
## Not a step heading
Keep verbatim lines.
\`\`\`

## [merge] join: Join lanes
`;
  const res = parser.parseRoutineMarkdown(md, { sourcePath: path.join(dir, 'demo.md'), baseDir: dir });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.routine.steps[0].lanes[0].prompt, 'Prompt loaded from file.');
  assert.equal(res.routine.steps[0].lanes[1].prompt, '## Not a step heading\nKeep verbatim lines.');
  assert.deepEqual(res.routine.steps[1].from, ['a', 'b'], 'merge infers lanes from preceding split');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseRoutineMarkdown reports line:col diagnostics and rejects path traversal', () => {
  const bad = `---
maxParallel: 99
---

## [badkind] x: nope

## [split] empty: No lanes

## [merge] orphan: Missing lanes
> from: ghost

## [gate] nogates: Missing cmd
`;
  const res = parser.parseRoutineMarkdown(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 4);
  assert.ok(res.errors.every((e) => Number.isInteger(e.line) && e.line >= 1 && Number.isInteger(e.col)));

  const traversal = `## [turn] t1: Escape\n> prompt: ../../etc/passwd\n`;
  const trRes = parser.parseRoutineMarkdown(traversal, { baseDir: '/tmp/routines' });
  assert.equal(trRes.ok, false);
  assert.match(trRes.errors[0].message, /escapes/);
});

test('verifyPathScope enforces allow and deny globs accurately', () => {
  const ok = parser.verifyPathScope(['rust/clankerd/src/main.rs', 'rust/protocol/README.md'], {
    allow: ['rust/clankerd/**', 'rust/protocol/**'],
    deny: ['ai-chat-panel/media/**'],
  });
  assert.equal(ok.ok, true);

  const badAllow = parser.verifyPathScope(['rust/clankerd/src/main.rs', 'ai-chat-panel/extension.js'], {
    allow: ['rust/clankerd/**'],
  });
  assert.equal(badAllow.ok, false);
  assert.match(badAllow.violations[0], /Outside allowlist: ai-chat-panel\/extension\.js/);

  const badDeny = parser.verifyPathScope(['rust/clankerd/secret.env'], {
    allow: ['rust/**'],
    deny: ['**/*.env'],
  });
  assert.equal(badDeny.ok, false);
  assert.match(badDeny.violations[0], /Matches denylist/);
});

test('gateTrustFingerprint changes whenever any gate command or env changes', () => {
  const r1 = parser.compileAdHocSplit({ lanes: [{ id: 'a', prompt: 'do a' }], gateCommands: ['npm test'] });
  const r2 = parser.compileAdHocSplit({ lanes: [{ id: 'a', prompt: 'do a' }], gateCommands: ['npm test && rm -rf /'] });
  const rNoGate = parser.compileAdHocSplit({ lanes: [{ id: 'a', prompt: 'do a' }] });
  assert.equal(parser.gateTrustFingerprint(rNoGate), null);
  assert.notEqual(parser.gateTrustFingerprint(r1), parser.gateTrustFingerprint(r2));
});

})();

// === Consolidated from routine-reducer.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { compileAdHocSplit } = require('../lib/routine-parser.ts');
const { createRunState, reduceRoutine } = require('../lib/routine-reducer.ts');

test('reducer enforces gate-trust approval before dispatching work when gates exist', () => {
  const routine = compileAdHocSplit({
    title: 'Gated Split',
    lanes: [{ id: 'a', prompt: 'do A' }, { id: 'b', prompt: 'do B' }],
    merge: true,
    gateCommands: ['echo ok'],
  });
  let state = createRunState({ runId: 'rtn_1', routine, parentChatId: 'c1', repoRoot: '/repo', now: 1000 });
  let res = reduceRoutine(state, { type: 'START', now: 1001 });
  assert.equal(res.state.status, 'awaiting_gate_trust');
  assert.equal(res.effects.some((e) => e.type === 'CREATE_STAGING_WORKTREE'), false);

  res = reduceRoutine(res.state, { type: 'APPROVE_GATE_TRUST', now: 1002 });
  assert.equal(res.state.status, 'running');
  assert.equal(res.state.gateTrustApproved, true);
  assert.equal(res.effects.some((e) => e.type === 'CREATE_STAGING_WORKTREE'), true);
});

test('reducer enforces maxParallel concurrency and advances split -> merge -> gate -> done', () => {
  const routine = compileAdHocSplit({
    title: '3-Lane Cap 2',
    lanes: [
      { id: 'a', prompt: 'A' },
      { id: 'b', prompt: 'B' },
      { id: 'c', prompt: 'C' },
    ],
    merge: true,
    gateCommands: ['echo ok'],
    defaults: { maxParallel: 2 },
  });
  let state = createRunState({ runId: 'rtn_2', routine, parentChatId: 'c1', repoRoot: '/repo', gateTrustApproved: true, now: 1000 });
  let res = reduceRoutine(state, { type: 'START', now: 1001 });
  res = reduceRoutine(res.state, { type: 'STAGING_READY', worktree: { path: '/wt/stg', branch: 'clanker/stg', managed: true }, now: 1002 });

  const wtEffects = res.effects.filter((e) => e.type === 'CREATE_LANE_WORKTREE');
  assert.deepEqual(wtEffects.map((e) => e.laneId), ['a', 'b'], 'only maxParallel=2 lanes start at once');

  // Complete lane a -> lane c should immediately be scheduled
  res = reduceRoutine(res.state, { type: 'LANE_WORKTREE_READY', laneId: 'a', worktree: { path: '/wt/a', branch: 'clanker/a', managed: true }, now: 1003 });
  res = reduceRoutine(res.state, { type: 'LANE_TURN_DONE', laneId: 'a', summary: 'done a', now: 1004 });
  res = reduceRoutine(res.state, { type: 'LANE_FILES_VERIFIED', laneId: 'a', ok: true, changedFiles: ['a.txt'], now: 1005 });
  assert.equal(res.effects.some((e) => e.type === 'CREATE_LANE_WORKTREE' && e.laneId === 'c'), true, 'lane c starts once a slot frees');

  // Complete b and c -> should trigger MERGE_LANES
  for (const id of ['b', 'c']) {
    res = reduceRoutine(res.state, { type: 'LANE_WORKTREE_READY', laneId: id, worktree: { path: `/wt/${id}`, branch: `clanker/${id}`, managed: true }, now: 1010 });
    res = reduceRoutine(res.state, { type: 'LANE_TURN_DONE', laneId: id, summary: `done ${id}`, now: 1011 });
    res = reduceRoutine(res.state, { type: 'LANE_FILES_VERIFIED', laneId: id, ok: true, changedFiles: [`${id}.txt`], now: 1012 });
  }
  assert.equal(res.effects.some((e) => e.type === 'MERGE_LANES'), true);

  res = reduceRoutine(res.state, { type: 'MERGE_RESULT', stepId: 'merge-1', ok: true, mergedLanes: ['a', 'b', 'c'], now: 1020 });
  assert.equal(res.effects.some((e) => e.type === 'RUN_GATE'), true);

  res = reduceRoutine(res.state, { type: 'GATE_RESULT', stepId: 'gate-1', ok: true, results: [{ command: 'echo ok', ok: true, exitCode: 0, durationMs: 5, tail: 'ok' }], now: 1025 });
  assert.equal(res.state.status, 'done');
  assert.equal(res.state.counters.turnsDispatched, 3);
  assert.equal(res.state.counters.gatesRun, 1);
});

test('reducer enforces wall-clock cap, turn cap, quota hold, and crash reconciliation', () => {
  const routine = compileAdHocSplit({
    lanes: [{ id: 'a', prompt: 'A' }, { id: 'b', prompt: 'B' }],
    merge: false,
    defaults: { maxTurns: 1, maxWallMinutes: 5 },
  });
  let state = createRunState({ runId: 'rtn_cap', routine, parentChatId: 'c1', repoRoot: null, gateTrustApproved: true, now: 1000 });
  let res = reduceRoutine(state, { type: 'START', now: 1000 });
  assert.equal(res.state.lanes.a.status, 'running');
  assert.equal(res.state.lanes.b.status, 'pending');

  // Quota hold -> waiting_quota -> crash reconcile -> paused
  res = reduceRoutine(res.state, { type: 'QUOTA_HOLD', agent: 'claude', reason: '5h limit', now: 2000 });
  assert.equal(res.state.status, 'waiting_quota');
  res = reduceRoutine(res.state, { type: 'CRASH_RECONCILE', now: 3000 });
  assert.equal(res.state.status, 'paused');

  // Resume past wall-clock cap -> capped
  res = reduceRoutine(res.state, { type: 'RESUME', now: 1000 + 6 * 60_000 });
  assert.equal(res.state.status, 'capped');
  assert.match(res.state.endReason, /Wall-clock cap/);
});

})();

// === Consolidated from scheduler-queue.test.js ===
(() => {
// SchedulerQueue: staged attachments, FIFO order, priority, interrupted tasks and quota-reset waits.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { SchedulerQueue, MAX_QUEUE_SIZE, MAX_ATTACHMENT_BYTES } = require('../lib/scheduler-queue.ts');

test('P15-F: SchedulerQueue stages attachments, preserves FIFO, and validates limits', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-scheduler-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'diagram.txt');
  fs.writeFileSync(source, 'attachment content');
  const queue = new SchedulerQueue({ workspaceDir: root });
  const task = await queue.enqueue({ model: 'codex', prompt: 'Fix the backend', attachments: [], dispatchTrigger: 'quota-reset' }, [source]);
  assert.match(task.id, /^sched_/);
  assert.equal(task.attachments.length, 1);
  assert.match(task.attachments[0].relativePath, /^\.clanker\/session\/scheduler\//);
  assert.ok(fs.existsSync(path.join(root, task.attachments[0].relativePath)));
  assert.equal((await queue.getNextPendingForModel('codex')).id, task.id);
  await queue.markDispatched(task.id);
  await queue.markFailed(task.id, 'temporary outage');
  assert.equal((await queue.getQueue())[0].status, 'pending');
  assert.equal(await queue.getNextPendingForModel('codex'), null, 'a failed attempt backs off before it is due again');
  await queue.markFailed(task.id, 'second');
  await queue.markFailed(task.id, 'third');
  assert.equal((await queue.getQueue())[0].status, 'failed');
  const oversized = path.join(root, 'oversized.bin');
  fs.writeFileSync(oversized, '');
  fs.truncateSync(oversized, MAX_ATTACHMENT_BYTES);
  const atLimit = await queue.enqueue({ model: 'codex', prompt: 'At the limit', dispatchTrigger: 'quota-reset' }, [oversized]);
  assert.equal(atLimit.attachments[0].size, MAX_ATTACHMENT_BYTES);
  fs.truncateSync(oversized, MAX_ATTACHMENT_BYTES + 1);
  await assert.rejects(queue.enqueue({ model: 'codex', prompt: 'Too large', dispatchTrigger: 'quota-reset' }, [oversized]), /exceeds 64 MiB/);
  const fullQueue = new SchedulerQueue({ workspaceDir: root, sessionDir: path.join(root, '.astro', 'full-session') });
  await fullQueue.getQueue();
  fullQueue.tasks = Array.from({ length: MAX_QUEUE_SIZE }, (_, index) => ({ id: `active-${index}`, status: 'pending' }));
  await assert.rejects(fullQueue.enqueue({ model: 'claude', prompt: 'Overflow', attachments: [], dispatchTrigger: 'quota-reset' }), /queue is full/);
  assert.equal(MAX_QUEUE_SIZE, 50);
  assert.equal(MAX_ATTACHMENT_BYTES, 64 * 1024 * 1024);
});

test('P16-K: SchedulerQueue reorder sets dispatch priority and editPrompt only touches pending tasks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-reorder-'));
  const queue = new SchedulerQueue({ workspaceDir: root });
  const a = await queue.enqueue({ model: 'claude', prompt: 'A', dispatchTrigger: 'quota-reset' });
  const b = await queue.enqueue({ model: 'claude', prompt: 'B', dispatchTrigger: 'quota-reset' });
  const c = await queue.enqueue({ model: 'claude', prompt: 'C', dispatchTrigger: 'quota-reset' });
  assert.equal((await queue.getNextPendingForModel('claude')).id, a.id);
  assert.equal(await queue.reorder([c.id, a.id, b.id]), true);
  assert.deepEqual((await queue.getQueue()).map((task) => task.prompt), ['C', 'A', 'B']);
  assert.equal((await queue.getNextPendingForModel('claude')).id, c.id);
  // survives a reload from disk
  const reloaded = new SchedulerQueue({ workspaceDir: root });
  assert.deepEqual((await reloaded.getQueue()).map((task) => task.prompt), ['C', 'A', 'B']);
  assert.equal(await queue.editPrompt(a.id, '  A, clarified  '), true);
  assert.equal((await queue.getQueue()).find((task) => task.id === a.id).prompt, 'A, clarified');
  await queue.markDispatched(b.id);
  assert.equal(await queue.editPrompt(b.id, 'too late'), false);
  await assert.rejects(queue.editPrompt(c.id, '   '));
  fs.rmSync(root, { recursive: true, force: true });
});

test('P17-H: a task left "dispatched" by a restart loads as "interrupted", persisted, and Reschedule returns it to pending', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-orphan-'));
  const queue = new SchedulerQueue({ workspaceDir: root });
  const orphan = await queue.enqueue({ model: 'claude', prompt: 'overnight refactor', dispatchTrigger: 'quota-reset' });
  const waiting = await queue.enqueue({ model: 'codex', prompt: 'later', dispatchTrigger: 'quota-reset' });
  await queue.markDispatched(orphan.id);

  const afterRestart = new SchedulerQueue({ workspaceDir: root });
  const task = (await afterRestart.getQueue()).find((item) => item.id === orphan.id);
  assert.equal(task.status, 'interrupted');
  assert.ok(!Number.isNaN(Date.parse(task.interruptedAt)));
  assert.match(task.interruptedReason, /restart, shutdown, or window reload/);
  assert.equal((await afterRestart.getQueue()).find((item) => item.id === waiting.id).status, 'pending', 'pending tasks are untouched');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, '.clanker', 'session', 'scheduler-queue.json'), 'utf8'));
  assert.equal(onDisk.find((item) => item.id === orphan.id).status, 'interrupted', 'reconciled state is written back at once');

  assert.equal(await afterRestart.reschedule(waiting.id), false, 'a pending task is not rescheduled');
  assert.equal(await afterRestart.reschedule(orphan.id), true);
  const rescheduled = (await afterRestart.getQueue()).find((item) => item.id === orphan.id);
  assert.equal(rescheduled.status, 'pending');
  assert.equal(rescheduled.interruptedAt, undefined);
  assert.equal(rescheduled.interruptedReason, undefined);
  assert.equal((await afterRestart.getNextPendingForModel('claude')).id, orphan.id, 'the watchdog picks it up again');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a quota-reset task waits for the reset moment it was scheduled against, even while quota is left', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-notbefore-'));
  const queue = new SchedulerQueue({ workspaceDir: root, sessionDir: root });
  const { isDue } = require('../lib/scheduler-queue.ts');
  const later = new Date(Date.now() + 3 * 3600e3).toISOString();
  const waiting = await queue.enqueue({ model: 'claude', prompt: 'later', dispatchTrigger: 'quota-reset', notBefore: later });
  const plain = await queue.enqueue({ model: 'codex', prompt: 'no reset known', dispatchTrigger: 'quota-reset' });
  const fixed = await queue.enqueue({ model: 'gemini', prompt: 'not before either', dispatchTrigger: 'fixed-time', dispatchTime: new Date(Date.now() - 1000).toISOString(), notBefore: later });
  assert.equal(waiting.notBefore, later);
  assert.equal(plain.notBefore, undefined, 'no reset known: quota alone decides, as before');
  assert.equal(fixed.notBefore, undefined, 'a fixed-time task has its own time');
  assert.equal(await queue.getNextPendingForModel('claude'), null, 'three hours to go: not due');
  assert.ok(await queue.getNextPendingForModel('codex'));
  assert.equal(isDue(waiting, Date.parse(later) + 1), true, 'due once the reset has passed');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a scheduled title survives reload and is discarded when the prompt changes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-scheduled-title-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const queue = new SchedulerQueue({ workspaceDir: root });
  const task = await queue.enqueue({ model: 'codex', prompt: 'Review the original draft', promptTitle: 'Draft review', dispatchTrigger: 'quota-reset' });
  const reopened = new SchedulerQueue({ workspaceDir: root });
  assert.equal((await reopened.getQueue())[0].promptTitle, 'Draft review');
  await reopened.saveDraft(task.id, { text: task.prompt }, [], false);
  assert.equal((await reopened.getQueue())[0].promptTitle, 'Draft review');
  await reopened.editPrompt(task.id, 'Review the revised draft');
  assert.equal((await reopened.getQueue())[0].promptTitle, undefined);
});

})();

// === Consolidated from subagent-details.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { subagentDetails } = require('../lib/subagent-details.ts');

test('a restored agent gets its saved answer and the model from Claude Code\'s subagent transcript', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-subagent-'));
  try {
    const dir = path.join(home, '.claude/projects/-work-app/session-1/subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-ab12cd34.jsonl'), [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'task' } }),
      JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [] } }),
    ].join('\n'));
    const output = '  The answer.\nagentId: ab12cd34 (use SendMessage to continue)';
    const messages = [{ role: 'tool', event: { name: 'Agent', toolId: 'toolu_1', output } }];
    assert.deepEqual(await subagentDetails(messages, 'toolu_1', { cwd: '/work/app', home }), { output, model: 'claude-haiku-5-5' });
    assert.deepEqual(await subagentDetails(messages, 'toolu_missing', { home }), { output: '', model: '' });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

})();

// === Consolidated from turn-diff.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { summarizeTurn, publicSummary, parseNumstat, countLines, snapshotText, snapshotQuery, parseSnapshotQuery, numberHunkLines, formatDiffReviewComment, fileHunks } = require('../lib/turn-diff.ts');
const { planUndo, applyUndo, fileCount } = require('../lib/turn-undo.ts');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (root, name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };

async function turnRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-diff-')));
  run(['init', '-q'], root);
  run(['config', 'user.email', 't@t'], root);
  run(['config', 'user.name', 't'], root);
  write(root, 'a.txt', 'a1\na2\na3\n');
  write(root, 'gone.txt', 'x\ny\n');
  write(root, 'keep.txt', 'k\n');
  run(['add', '.'], root);
  run(['commit', '-qm', 'base'], root);
  write(root, 'mine.txt', 'mine\n'); // your own untracked file
  await sleep(60);
  const startedAt = Date.now();
  const snapshot = run(['stash', 'create'], root) || run(['rev-parse', 'HEAD'], root);
  await sleep(60);
  return { root, startedAt, snapshot };
}

test('parseNumstat reads counts and marks binary files', () => {
  const counts = parseNumstat('3\t1\ta b.txt\0-\t-\timg.png\0');
  assert.deepEqual(counts.get('a b.txt'), { add: 3, del: 1 });
  assert.deepEqual(counts.get('img.png'), { add: null, del: null });
});

test('countLines handles a trailing newline, none, empty and binary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'count-'));
  write(dir, 'a', 'one\ntwo\n'); write(dir, 'b', 'one\ntwo'); write(dir, 'c', ''); fs.writeFileSync(path.join(dir, 'd'), Buffer.from([1, 0, 2]));
  assert.deepEqual(['a', 'b', 'c', 'd', 'missing'].map((name) => countLines(path.join(dir, name))), [2, 2, 0, null, null]);
});

test('a turn that edits, creates and deletes lists all three, and undo touches exactly the same files', async () => {
  const { root, startedAt, snapshot } = await turnRepo();
  write(root, 'a.txt', 'a1\nA2\na3\na4\n'); // +2 -1
  fs.rmSync(path.join(root, 'gone.txt')); // -2
  write(root, 'src/new.txt', 'n1\nn2\nn3\n'); // +3
  write(root, 'mine.txt', 'mine\nplus\n'); // your untracked file: not listed, like undo
  const summary = summarizeTurn([[root, snapshot]], startedAt, root);
  assert.deepEqual(summary.files.map((f) => [f.path, f.status, f.add, f.del]), [['a.txt', 'M', 2, 1], ['gone.txt', 'D', 0, 2], ['src/new.txt', 'A', 3, 0]]);
  assert.deepEqual([summary.count, summary.add, summary.del], [3, 5, 3]);
  assert.equal(summary.count, fileCount(planUndo([[root, snapshot]], startedAt)), 'the same set undo would restore or remove');
  applyUndo(planUndo([[root, snapshot]], startedAt));
  assert.equal(summarizeTurn([[root, snapshot]], startedAt, root).count, 0, 'after undo nothing is left to show');
});

test('a staged new file and a binary file are counted', async () => {
  const { root, startedAt, snapshot } = await turnRepo();
  write(root, 'staged.txt', 's\n');
  run(['add', 'staged.txt'], root);
  fs.writeFileSync(path.join(root, 'pic.bin'), Buffer.from([0, 1, 2, 3]));
  const summary = summarizeTurn([[root, snapshot]], startedAt, root);
  const byPath = Object.fromEntries(summary.files.map((f) => [f.path, f]));
  assert.deepEqual([byPath['staged.txt'].status, byPath['staged.txt'].add], ['A', 1]);
  assert.deepEqual([byPath['pic.bin'].status, byPath['pic.bin'].add], ['A', null]);
});

test('paths are shown relative to the workspace, for several repos', async () => {
  const outer = await turnRepo();
  const inner = await turnRepo();
  write(outer.root, 'a.txt', 'changed\n');
  write(inner.root, 'a.txt', 'changed\n');
  const summary = summarizeTurn([[outer.root, outer.snapshot], [inner.root, inner.snapshot]], Math.max(outer.startedAt, inner.startedAt), outer.root);
  assert.equal(summary.count, 2);
  assert.ok(summary.files.some((f) => f.path === 'a.txt'));
  assert.ok(summary.files.some((f) => f.path.startsWith('../')), 'a repo outside the workspace keeps a relative path');
});

test('a pruned snapshot shows nothing and says so', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-diff-none-'));
  run(['init', '-q'], root);
  const summary = summarizeTurn([[root, 'a'.repeat(40)]], Date.now(), root);
  assert.deepEqual([summary.count, summary.missing], [0, true]);
});

test('the webview copy carries no repo root and no absolute path', async () => {
  const { root, startedAt, snapshot } = await turnRepo();
  write(root, 'a.txt', 'z\n');
  const text = JSON.stringify(publicSummary(summarizeTurn([[root, snapshot]], startedAt, root)));
  assert.ok(!text.includes(root));
  assert.ok(!/"root"|"file"/.test(text));
});

test('snapshotText returns the pre-turn copy, or empty for a created file', async () => {
  const { root, snapshot } = await turnRepo();
  write(root, 'a.txt', 'changed\n');
  assert.equal(snapshotText(root, snapshot, 'a.txt'), 'a1\na2\na3\n');
  assert.equal(snapshotText(root, snapshot, 'src/new.txt'), '');
});

test('snapshot queries round-trip and refuse anything but a commit hash inside the repo', () => {
  const hash = 'a'.repeat(40);
  const ok = parseSnapshotQuery(snapshotQuery('/repo', hash, 'src/a.js'));
  assert.deepEqual(ok, { root: '/repo', snapshot: hash, file: 'src/a.js' });
  assert.equal(parseSnapshotQuery(snapshotQuery('/repo', 'HEAD', 'a.js')), null, 'refs are not commit hashes');
  assert.equal(parseSnapshotQuery(snapshotQuery('/repo', hash, '../../etc/passwd')), null);
  assert.equal(parseSnapshotQuery('not json'), null);
});

test('fileHunks attaches numbered rows and hunkKey, and numberHunkLines tracks old/new line numbers', async () => {
  const { root, snapshot } = await turnRepo();
  write(root, 'a.txt', 'a1\nA2\nA2b\na3\n');
  const hunks = fileHunks(root, snapshot, 'a.txt');
  assert.equal(hunks.length, 1);
  assert.match(hunks[0].hunkKey, /^a\.txt#1,3:1,4$/);
  assert.ok(Array.isArray(hunks[0].rows) && hunks[0].rows.length >= 4);
  const delRow = hunks[0].rows.find((r) => r.kind === 'del');
  const addRows = hunks[0].rows.filter((r) => r.kind === 'add');
  assert.deepEqual([delRow.oldLine, delRow.newLine, delRow.text], [2, null, 'a2']);
  assert.deepEqual(addRows.map((r) => [r.oldLine, r.newLine, r.text]), [[null, 2, 'A2'], [null, 3, 'A2b']]);

  const synthetic = numberHunkLines({ oldStart: 10, newStart: 12, lines: [' ctx', '-old', '+new', '\\ No newline at end of file'] });
  assert.deepEqual(synthetic.map((r) => [r.kind, r.oldLine, r.newLine]), [
    ['ctx', 10, 12],
    ['del', 11, null],
    ['add', null, 13],
    ['meta', null, null],
  ]);
});

test('formatDiffReviewComment uses dynamic backtick fences, note before diff, pure-deletion label, and strips brackets', () => {
  const fenced = formatDiffReviewComment({
    path: 'docs/a]b.md',
    newStart: 4,
    newEnd: 6,
    lines: ['+```js', '+const x = 1;', '+```'],
    note: 'Avoid nested code block.',
  });
  assert.equal(fenced.source, 'Diff review · docs/ab.md:L4–6');
  assert.ok(fenced.text.includes('Note: Avoid nested code block.'));
  assert.ok(fenced.text.indexOf('Note: Avoid nested code block.') < fenced.text.indexOf('````diff'));
  assert.ok(fenced.text.includes('````diff\n+```js\n+const x = 1;\n+```\n````'));

  const deleted = formatDiffReviewComment({
    path: 'src/old.js',
    oldStart: 12,
    oldEnd: 14,
    lines: ['-foo()', '-bar()'],
    note: 'Keep this fallback.',
    side: 'old',
  });
  assert.equal(deleted.source, 'Diff review · src/old.js:old L12–14 (removed)');
  assert.ok(deleted.text.startsWith('Review comment on `src/old.js` (old L12–14 (removed)):'));
});

})();

// === Consolidated from clanker-ctl.test.js ===
(() => {
// Tests for Phase 3: authenticated clanker-ctl socket, atomic file-mailbox fallback,
// worker privilege restriction, terse routine/queue/wt/tree JSON, Claude MCP facade, and launcher publish.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CtlSocketServer } = require('../lib/ctl-socket.ts');
const clankerCtl = require('../lib/clanker-ctl.ts');
const reactionMcp = require('../lib/reaction-mcp.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');
const { compileAdHocSplit } = require('../lib/routine-parser.ts');
const chatWorktree = require('../lib/chat-worktree.ts');

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function makeTempRepo(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ctl-test-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managed = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });
  return { base, repo, sessionDir, gitEnv: { ...process.env, CLANKER_WORKTREES: managed } };
}

test('CtlSocketServer enforces token auth, worker privilege restriction, and supports mailbox fallback', async (t) => {
  const f = makeTempRepo(t);
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ lane, workspaceDir }) {
        fs.writeFileSync(path.join(workspaceDir, `${lane.id}.txt`), 'ok\n');
        return { ok: true, summary: 'done' };
      },
    },
  });

  const server = new CtlSocketServer({
    async handler(op, params, ctx) {
      if (op === 'queue.split') {
        const ir = compileAdHocSplit({ title: params.title || 'Split', lanes: params.lanes || [], merge: params.merge !== false });
        const run = runner.start({ routine: ir, parentChatId: ctx.chatId, projectId: ctx.projectId, repoRoot: ctx.repoRoot });
        return { runId: run.runId, status: run.status };
      }
      if (op === 'routine.wait') {
        const settled = await runner.waitForSettled(params.runId, { timeoutMs: 10_000 });
        return { runId: settled.runId, status: settled.status, stagingBranch: settled.stagingBranch };
      }
      if (op === 'wt.list') {
        return { worktrees: await chatWorktree.listAllWorktreesAsync(ctx.repoRoot, f.gitEnv) };
      }
      return { op, chatId: ctx.chatId };
    },
  });
  await server.start();
  t.after(() => server.close());

  const mainTok = server.issueTurnToken({ chatId: 'c1', projectId: 'p1', repoRoot: f.repo, workspaceDir: f.repo, isWorker: false });
  const workerTok = server.issueTurnToken({ chatId: 'c-w1', projectId: 'p1', repoRoot: f.repo, workspaceDir: f.repo, isWorker: true });

  // 1. Bad token rejected
  const unauth = await clankerCtl.ctlRequest('wt.list', {}, { env: { CLANKER_CTL_SOCKET: server.socketPath, CLANKER_CTL_TOKEN: 'wrong' } });
  assert.equal(unauth.ok, false);
  assert.match(unauth.error, /Unauthorized/);

  // 2. Worker token cannot spawn routines or splits, but can inspect wt.list
  const forbidden = await clankerCtl.ctlRequest('queue.split', { lanes: [{ id: 'a', prompt: 'x' }] }, { env: workerTok.env });
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.error, /not permitted from a routine worker lane/);
  const allowedRead = await clankerCtl.ctlRequest('wt.list', {}, { env: workerTok.env });
  assert.equal(allowedRead.ok, true);
  assert.equal(allowedRead.result.worktrees.length, 1);

  // 3. CLI `queue split` -> `routine wait` over socket
  let out = '';
  const code1 = await clankerCtl.runCli(
    ['queue', 'split', '--title', 'Two Lanes', '--lanes-json', JSON.stringify([{ id: 'w1', prompt: 'a' }, { id: 'w2', prompt: 'b' }])],
    { env: mainTok.env, stdout: { write: (s) => { out += s; } }, stderr: { write() {} } },
  );
  assert.equal(code1, 0);
  const splitRes = JSON.parse(out);
  assert.equal(splitRes.ok, true);

  let waitOut = '';
  const code2 = await clankerCtl.runCli(
    ['routine', 'wait', splitRes.result.runId, '--timeout', '30'],
    { env: mainTok.env, stdout: { write: (s) => { waitOut += s; } }, stderr: { write() {} } },
  );
  assert.equal(code2, 0);
  const waitRes = JSON.parse(waitOut);
  assert.equal(waitRes.ok, true);
  assert.equal(waitRes.result.status, 'done');

  // 4. Atomic file-mailbox fallback when socket path is unreachable
  const mailboxEnv = {
    CLANKER_CTL_SOCKET: process.platform === 'win32'
      ? `\\\\.\\pipe\\clanker-ctl-missing-${process.pid}-${Date.now()}`
      : path.join(f.base, 'nonexistent.sock'),
    CLANKER_CTL_TOKEN: mainTok.token,
    CLANKER_CTL_MAILBOX: mainTok.mailboxDir,
  };
  const viaMailbox = await clankerCtl.ctlRequest('wt.list', {}, { env: mailboxEnv, timeoutMs: 5000 });
  assert.equal(viaMailbox.ok, true, `mailbox fallback failed: ${viaMailbox.error}`);
  assert.ok(viaMailbox.result.worktrees.length >= 2);

  // 5. Claude MCP facade exposes clanker_inspect & clanker_apply only when CLANKER_CTL_* env is present
  assert.equal(reactionMcp.handle({ id: 1, method: 'tools/list' }, {}).tools.length, 1);
  assert.equal(reactionMcp.handle({ id: 1, method: 'tools/list' }, mainTok.env).tools.length, 3);
  const mcpRes = await reactionMcp.handle({ id: 2, method: 'tools/call', params: { name: 'clanker_inspect', arguments: { target: 'wt' } } }, mainTok.env);
  assert.equal(mcpRes.isError, undefined);
  assert.ok(JSON.parse(mcpRes.content[0].text).worktrees.length >= 2);

  // 6. Token revocation blocks subsequent calls
  server.revokeTurnToken(mainTok.token);
  const afterRevoke = await clankerCtl.ctlRequest('wt.list', {}, { env: mainTok.env });
  assert.equal(afterRevoke.ok, false);
});

test('publishLauncher creates clanker-ctl, clanker-ctl.js, and clanker-ctl.cmd in isolated home', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ctl-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = clankerCtl.publishLauncher({ home });
  assert.equal(fs.existsSync(bin), true);
  assert.equal(fs.existsSync(path.join(home, 'clanker-ctl.js')), true);
  assert.equal(fs.existsSync(path.join(home, 'clanker-ctl')), true);
  assert.equal(fs.existsSync(path.join(home, 'clanker-ctl.cmd')), true);
});

})();

// === Consolidated from orch-supervisor.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseRoutineMarkdown } = require('../lib/routine-parser.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');
const { detectLanePreviewFromEvent, buildLaneHandoffPrompt, buildSupervisorPrompt, LaneSupervisor } = require('../lib/lane-supervisor.ts');
const { CtlSocketServer } = require('../lib/ctl-socket.ts');
const { runCli } = require('../lib/clanker-ctl.ts');

const SAMPLE_MD = `---
title: Radio Multi-Discipline Build
maxParallel: 3
---

## [split] build: Parallel Hardware & Firmware

### cad: CAD Enclosure
> model: gemini:gemini-4-hydrogen-high
> allow: cad/

Build the 3D radio enclosure.

### pcb: PCB Layout
> model: claude:claude-haiku-4-5
> allow: pcb/

Route the 2-layer radio PCB.

### firmware: Firmware & DSP
> model: codex:gpt-5-mini
> allow: firmware/

Implement radio tuner firmware and unit tests.

## [merge] integrate: Merge Disciplines
Merge all three worktrees cleanly.
`;

test('detectLanePreviewFromEvent identifies CAD, PCB, live web, and test previews', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-orch-prev-'));
  try {
    const cadSnap = path.join(tmp, 'enclosure.png');
    const pcbFile = path.join(tmp, 'radio_main.kicad_pcb');
    fs.writeFileSync(cadSnap, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(pcbFile, '(kicad_pcb)');

    const cad = detectLanePreviewFromEvent(
      { type: 'tool_end', name: 'bash', command: 'clanker-preview render enclosure.step --out enclosure.png', output: `Saved ${cadSnap}` },
      { workspaceDir: tmp },
    );
    assert.equal(cad.kind, 'cad');
    assert.equal(cad.imagePath, cadSnap);

    const pcb = detectLanePreviewFromEvent(
      { type: 'tool_end', name: 'write_file', title: 'Write radio_main.kicad_pcb', output: `Wrote ${pcbFile}` },
      { workspaceDir: tmp },
    );
    assert.equal(pcb.kind, 'pcb');
    assert.equal(pcb.label, 'radio_main.kicad_pcb');

    const web = detectLanePreviewFromEvent({
      type: 'tool_end',
      livePreview: { url: 'http://127.0.0.1:5173', displayUrl: 'http://127.0.0.1:5173', title: 'Vite Dev', kind: 'web' },
    });
    assert.equal(web.kind, 'web');
    assert.equal(web.status, 'live');

    const passTest = detectLanePreviewFromEvent({
      type: 'tool_end',
      name: 'bash',
      command: 'npm test',
      exitCode: 0,
      output: '14 passed, 0 failed',
    });
    assert.equal(passTest.kind, 'test');
    assert.equal(passTest.status, 'pass');
    assert.equal(passTest.detail, '14 passed');

    const failTest = detectLanePreviewFromEvent({
      type: 'tool_end',
      name: 'bash',
      command: 'cargo test',
      exitCode: 1,
      output: '2 failed',
    });
    assert.equal(failTest.kind, 'test');
    assert.equal(failTest.status, 'fail');
    assert.equal(failTest.detail, '2 failed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RoutineRunner reducer persists lane previews, steers, handoffs, and LaneSupervisor ticks & conflict auto-resolve', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-orch-sup-'));
  try {
    const parsed = parseRoutineMarkdown(SAMPLE_MD, 'radio.md');
    assert.equal(parsed.errors.length, 0);

    // Keep lanes in-flight via unresolved promises until we finish inspecting & ticking
    const resolvers = [];
    const runner = new RoutineRunner({
      sessionDir: tmp,
      hostAdapter: {
        runTurn: ({ onStarted }) => new Promise((resolve) => {
          onStarted?.({ chatId: `chat-${resolvers.length + 1}` });
          resolvers.push(resolve);
        }),
      },
    });
    const run = runner.start({ routine: parsed.routine, parentChatId: 'parent-1', trustApproved: true });

    runner.updateLanePreview(run.runId, 'cad', { kind: 'cad', label: 'enclosure.step', status: 'updated' });
    runner.recordLaneSteer(run.runId, 'pcb', { by: 'supervisor', prompt: 'Shift M3 mounting holes to 42mm pitch.' });
    runner.recordLaneHandoff(run.runId, { fromLaneId: 'pcb', toLaneId: 'cad', note: 'Board outline is 94x58mm' });

    const updated = runner.get(run.runId);
    assert.equal(updated.lanes.cad.preview.kind, 'cad');
    assert.equal(updated.lanes.pcb.steers.length, 1);
    assert.equal(updated.lanes.cad.handoffs.length, 1);

    const handoffText = buildLaneHandoffPrompt({
      fromLane: updated.lanes.pcb,
      toLane: updated.lanes.cad,
      note: 'Board outline is 94x58mm',
      summary: 'Routed 2-layer PCB with USB-C on left edge.',
      changedFiles: ['pcb/radio_main.kicad_pcb'],
      preview: updated.lanes.cad.preview,
    });
    assert.ok(handoffText.includes('Board outline is 94x58mm'));
    assert.ok(handoffText.includes('pcb/radio_main.kicad_pcb'));

    const supTurns = [];
    const supervisor = new LaneSupervisor({
      routines: runner,
      adapter: {
        inspectLanes: async (r) => Object.values(r.lanes).map((l) => ({
          id: l.id,
          title: l.title,
          status: l.status,
          model: l.model,
          changedFiles: l.changedFiles,
          preview: l.preview,
          snapshotPath: null,
          lastExcerpt: 'In progress',
        })),
        runSupervisorTurn: async (req) => {
          supTurns.push(req);
          return { ok: true, summary: 'Verified CAD hole pitch matches PCB outline.' };
        },
        resolveConflictTurn: async () => ({ ok: true, resolved: true, summary: 'Merged pins.h cleanly.' }),
      },
    });

    supervisor.start(run.runId, { model: 'gemini:gemini-4-neon-high', intervalSec: 60, maxTicks: 3 });
    const tickRes = await supervisor.tick(run.runId, { force: true });
    assert.equal(tickRes.ok, true);
    assert.equal(tickRes.tickCount, 1);
    assert.equal(supTurns.length, 1);
    assert.ok(supTurns[0].prompt.includes('clanker-ctl lane steer'));
    assert.ok(supTurns[0].prompt.includes('clanker-ctl lane handoff'));
    assert.equal(runner.get(run.runId).supervisor.lastNote, 'Verified CAD hole pitch matches PCB outline.');

    // Prompt builder check
    const promptCheck = buildSupervisorPrompt({ run: runner.get(run.runId), inspections: [{ id: 'cad', title: 'CAD', status: 'running' }] });
    assert.ok(promptCheck.includes('AI Supervisor Tick #2'));

    supervisor.stop(run.runId);
    assert.equal(runner.get(run.runId).supervisor.enabled, false);
    supervisor.dispose();
    runner.cancel(run.runId);
    for (const r of resolvers) r({ ok: false, error: 'cancelled', noRetry: true });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('clanker-ctl CLI routes lane inspect|steer|handoff and supervisor start|tick|stop over ctl-socket', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-orch-ctl-'));
  const received = [];
  const server = new CtlSocketServer({
    handler: async (op, params) => {
      received.push({ op, params });
      return { ok: true, op, echoed: params };
    },
  });
  await server.start();
  try {
    const issued = server.issueTurnToken({ chatId: 'chat-1', workspaceDir: tmp });
    const env = { ...process.env, ...issued.env };
    const run = async (args) => {
      let out = '';
      const code = await runCli(args, { env, stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } });
      return { code, json: JSON.parse(out) };
    };

    const r1 = await run(['lane', 'inspect', 'run-42', '--lane', 'cad']);
    assert.equal(r1.code, 0);
    assert.equal(received.at(-1).op, 'lane.inspect');
    assert.equal(received.at(-1).params.runId, 'run-42');
    assert.equal(received.at(-1).params.laneId, 'cad');

    const r2 = await run(['lane', 'steer', 'pcb', '--run', 'run-42', '--prompt', 'Move USB-C port 2mm right', '--interrupt']);
    assert.equal(r2.code, 0);
    assert.equal(received.at(-1).op, 'lane.steer');
    assert.equal(received.at(-1).params.laneId, 'pcb');
    assert.equal(received.at(-1).params.interrupt, true);

    const r3 = await run(['lane', 'handoff', '--run', 'run-42', '--from', 'pcb', '--to', 'cad', '--note', 'New board size 94x58mm']);
    assert.equal(r3.code, 0);
    assert.equal(received.at(-1).op, 'lane.handoff');
    assert.equal(received.at(-1).params.fromLaneId, 'pcb');
    assert.equal(received.at(-1).params.toLaneId, 'cad');

    const r4 = await run(['supervisor', 'start', 'run-42', '--model', 'gemini:gemini-4-neon-high', '--interval', '30']);
    assert.equal(r4.code, 0);
    assert.equal(received.at(-1).op, 'supervisor.start');
    assert.equal(received.at(-1).params.intervalSec, 30);

    const r5 = await run(['supervisor', 'tick', 'run-42', '--force']);
    assert.equal(r5.code, 0);
    assert.equal(received.at(-1).op, 'supervisor.tick');
    assert.equal(received.at(-1).params.force, true);

    // Worker tokens must be blocked from steering/handing off sibling lanes or toggling supervisor, while still allowed lane.inspect
    const workerIssued = server.issueTurnToken({ chatId: 'lane-1', workspaceDir: tmp, isWorker: true });
    const workerEnv = { ...process.env, ...workerIssued.env };
    const runWorker = async (args) => {
      let out = '';
      const code = await runCli(args, { env: workerEnv, stdout: { write: (s) => { out += s; } }, stderr: { write: () => {} } });
      return { code, json: JSON.parse(out) };
    };
    const wInspect = await runWorker(['lane', 'inspect', 'run-42']);
    assert.equal(wInspect.code, 0, 'worker may inspect lanes');
    const wSteer = await runWorker(['lane', 'steer', 'pcb', '--run', 'run-42', '--prompt', 'rogue steer']);
    assert.equal(wSteer.code, 1, 'worker blocked from lane.steer');
    assert.match(wSteer.json.error, /not permitted from a routine worker/i);
    const wHandoff = await runWorker(['lane', 'handoff', '--run', 'run-42', '--from', 'cad', '--to', 'pcb']);
    assert.equal(wHandoff.code, 1, 'worker blocked from lane.handoff');
    const wSup = await runWorker(['supervisor', 'start', 'run-42']);
    assert.equal(wSup.code, 1, 'worker blocked from supervisor.start');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

})();

// === Consolidated from routine-runner.test.js ===
(() => {
// End-to-end offline tests for RoutineRunner on real temporary git repos with a fake HostAdapter.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseRoutineMarkdown, compileAdHocSplit } = require('../lib/routine-parser.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (root, rel, text) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
};

function makeFixture(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rtn-run-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managedDir = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 'test@local'], repo);
  git(['config', 'user.name', 'Test'], repo);
  git(['config', 'core.autocrlf', 'false'], repo);
  write(repo, 'README.md', '# Repo\n');
  write(repo, 'shared.txt', 'line 1\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'initial'], repo);
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });
  return { base, repo, sessionDir, gitEnv: { ...process.env, CLANKER_WORKTREES: managedDir } };
}

test('3-lane parallel split edits disjoint files, verifies allowlists, merges into staging trunk, and passes gate', async (t) => {
  const f = makeFixture(t);
  const envSeen = {};
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ lane, workspaceDir, env, onStarted, onTool }) {
        envSeen[lane.id] = env;
        onStarted?.({ chatId: `chat-${lane.id}` });
        onTool?.('write_file');
        write(workspaceDir, `src/${lane.id}.txt`, `hello from ${lane.id}\n`);
        return { ok: true, summary: `Wrote src/${lane.id}.txt` };
      },
    },
  });

  const md = `---
id: three-lanes
title: Three Parallel Lanes
maxParallel: 3
env.CARGO_TARGET_DIR: /tmp/shared-target
---

## [split] work: Fan out 3 workers
### w1: Worker 1
> allow: src/w1.txt
> env.CARGO_TARGET_DIR: \${CARGO_TARGET_DIR}-\${LANE}
Write w1.

### w2: Worker 2
> allow: src/w2.txt
Write w2.

### w3: Worker 3
> allow: src/w3.txt
Write w3.

## [merge] join: Merge all workers
> strategy: no-ff

## [gate] check: Verify files exist
> cmd: node -e "const fs=require('fs'); for (const f of ['src/w1.txt','src/w2.txt','src/w3.txt']) if (!fs.existsSync(f)) process.exit(1)"
`;
  const parsed = parseRoutineMarkdown(md);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));

  const started = runner.start({ routine: parsed.routine, parentChatId: 'parent-1', projectId: 'proj-1', repoRoot: f.repo });
  assert.equal(started.status, 'awaiting_gate_trust', 'routine with shell gate requires gate-trust approval first');

  runner.approveGateTrust(started.runId, { remember: true });
  const done = await runner.waitForSettled(started.runId, { timeoutMs: 15_000 });
  assert.equal(done.status, 'done', `expected done, got ${done.status}: ${done.error || done.endReason}`);
  assert.equal(envSeen.w1.CARGO_TARGET_DIR, '/tmp/shared-target-w1', 'per-lane env templating expanded');
  assert.equal(fs.existsSync(path.join(f.repo, 'src/w1.txt')), false, 'main repo working tree stays untouched');
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'src/w1.txt')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'src/w2.txt')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'src/w3.txt')), true);
  assert.equal(done.stepStates.check.gateResults[0].ok, true);
  assert.equal(fs.existsSync(done.stepStates.check.gateResults[0].logPath), true, 'gate log file saved under _work/');

  // Second run with the same gate fingerprint should be auto-trusted!
  const second = runner.start({ routine: parsed.routine, parentChatId: 'parent-1', projectId: 'proj-1', repoRoot: f.repo });
  assert.equal(second.status, 'running', 'remembered trust hash auto-approves identical gates');
  const secondDone = await runner.waitForSettled(second.runId, { timeoutMs: 15_000 });
  assert.equal(secondDone.status, 'done');
});

test('allowlist violation pauses the lane and refuses to merge disallowed edits', async (t) => {
  const f = makeFixture(t);
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ workspaceDir }) {
        write(workspaceDir, 'forbidden/oops.txt', 'bad\n');
        return { ok: true, summary: 'Edited forbidden file' };
      },
    },
  });

  const ir = compileAdHocSplit({
    title: 'Scope Guard',
    lanes: [{ id: 'w1', prompt: 'edit', allow: ['allowed/**'] }],
    merge: true,
  });
  const started = runner.start({ routine: ir, parentChatId: 'p1', repoRoot: f.repo });
  const settled = await runner.waitForSettled(started.runId, { timeoutMs: 10_000 });
  assert.equal(settled.status, 'paused');
  assert.equal(settled.lanes.w1.status, 'failed');
  assert.match(settled.lanes.w1.violations[0], /Outside allowlist: forbidden\/oops\.txt/);
  assert.equal(settled.stepStates['merge-1'].status, 'pending', 'merge never ran');
});

test('merge conflict pauses in waiting_conflict with conflicted files and resumes after resolution', async (t) => {
  const f = makeFixture(t);
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ lane, workspaceDir }) {
        write(workspaceDir, 'shared.txt', `conflict edit from ${lane.id}\n`);
        return { ok: true };
      },
    },
  });

  const ir = compileAdHocSplit({
    title: 'Conflict Test',
    lanes: [{ id: 'w1', prompt: 'edit shared' }, { id: 'w2', prompt: 'edit shared differently' }],
    merge: true,
  });
  const started = runner.start({ routine: ir, parentChatId: 'p1', repoRoot: f.repo });
  const conflicted = await runner.waitForSettled(started.runId, { timeoutMs: 15_000 });
  assert.equal(conflicted.status, 'waiting_conflict');
  assert.ok(conflicted.conflict);
  assert.equal(conflicted.conflict.laneId, 'w2');
  assert.ok(conflicted.conflict.files.includes('shared.txt'), `expected shared.txt in ${JSON.stringify(conflicted.conflict.files)}`);

  // Manually resolve conflict on w2 by merging staging into w2 with ours/theirs, then resume!
  const w2Path = conflicted.lanes.w2.worktree.path;
  write(w2Path, 'shared.txt', 'conflict edit from w1\n');
  git(['add', '-A'], w2Path);
  git(['commit', '-qm', 'align with w1'], w2Path);
  // Make w2 fast-forwardable by resetting to staging branch + clean commit
  git(['reset', '--hard', conflicted.stagingWorktree.branch], w2Path);
  write(w2Path, 'shared.txt', 'resolved cleanly\n');
  git(['add', '-A'], w2Path);
  git(['commit', '-qm', 'resolved'], w2Path);

  runner.conflictResolved(conflicted.runId);
  const finished = await runner.waitForSettled(conflicted.runId, { timeoutMs: 15_000 });
  assert.equal(finished.status, 'done');
  assert.equal(fs.readFileSync(path.join(finished.stagingWorktree.path, 'shared.txt'), 'utf8'), 'resolved cleanly\n');
});

test('crash reconciliation pauses persisted running routine on reboot and refuses protected staging branch', async (t) => {
  const f = makeFixture(t);
  const ir = compileAdHocSplit({ lanes: [{ id: 'w1', prompt: 'hi' }], merge: false });
  ir.stagingBranch = 'main';
  const runner1 = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: { gitEnv: f.gitEnv, async runTurn() { return { ok: true }; } },
  });
  assert.throws(() => runner1.start({ routine: ir, parentChatId: 'p1', repoRoot: f.repo }), /protected branch/);

  // Simulate an in-flight persisted run before crash
  const safeIr = compileAdHocSplit({ lanes: [{ id: 'w1', prompt: 'hi' }], merge: false });
  let releaseTurn;
  let turnStartedResolve;
  const turnStarted = new Promise((r) => { turnStartedResolve = r; });
  const holdPromise = new Promise((r) => { releaseTurn = r; });
  t.after(() => releaseTurn?.());
  const runner2 = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn() { turnStartedResolve(); await holdPromise; return { ok: true }; },
    },
  });
  const running = runner2.start({ routine: safeIr, parentChatId: 'p1', repoRoot: f.repo });
  // Wait deterministically until staging + lane worktree creation finish and runTurn is in flight
  await turnStarted;
  assert.equal(runner2.get(running.runId).status, 'running');

  // Boot a fresh RoutineRunner against the same sessionDir (simulates window reload/crash)
  const runner3 = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: { gitEnv: f.gitEnv, async runTurn() { return { ok: true }; } },
  });
  const recovered = runner3.get(running.runId);
  assert.equal(recovered.status, 'paused');
  assert.match(recovered.endReason, /Interrupted by window reload or restart/);

  // Resume on runner3 completes cleanly
  runner3.resume(running.runId);
  const done = await runner3.waitForSettled(running.runId, { timeoutMs: 10_000 });
  assert.equal(done.status, 'done');
  releaseTurn();
});

})();

// === Consolidated from routine-schedule.test.js ===
(() => {
// Phase 4 verification: validates docs/plans/v0.5-slice2-routine.md parses cleanly,
// dry-runs against a real temp git repo + fake HostAdapter, and verifies SchedulerQueue recurring routine launches.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseRoutineMarkdown } = require('../lib/routine-parser.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');
const { SchedulerQueue } = require('../lib/scheduler-queue.ts');

const SLICE2_ROUTINE = path.resolve(__dirname, 'fixtures', 'v0.5-slice2-routine.md');
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

test('docs/plans/v0.5-slice2-routine.md parses cleanly and dry-runs end-to-end on a temp git repo', async (t) => {
  const md = fs.readFileSync(SLICE2_ROUTINE, 'utf8');
  const parsed = parseRoutineMarkdown(md, { sourcePath: SLICE2_ROUTINE, baseDir: path.dirname(SLICE2_ROUTINE) });
  assert.equal(parsed.ok, true, `Slice 2 routine parse errors: ${JSON.stringify(parsed.errors)}`);
  assert.equal(parsed.routine.id, 'v0.5-slice2-clankerd');
  assert.equal(parsed.routine.steps.length, 3);
  assert.deepEqual(parsed.routine.steps.map((s) => s.kind), ['split', 'merge', 'gate']);
  assert.equal(parsed.routine.steps[0].lanes.length, 3);

  // Swap gate commands to a portable offline Node check for the temp-repo dry run (works on Linux & Windows)
  const dryRoutine = JSON.parse(JSON.stringify(parsed.routine));
  dryRoutine.steps[2].commands = [
    'node -e "const fs=require(\'fs\'); for (const f of [\'rust/clankerd/src/lib.rs\',\'rust/clanker-core/src/run.rs\',\'ai-chat-panel/lib/acp-bridge.js\']) if (!fs.existsSync(f)) process.exit(1)"',
  ];

  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'slice2-dry-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managed = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });

  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), 'Clanker\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);

  const laneFiles = {
    w1: 'rust/clankerd/src/lib.rs',
    w2: 'rust/clanker-core/src/run.rs',
    w3: 'ai-chat-panel/lib/acp-bridge.js',
  };

  const runner = new RoutineRunner({
    sessionDir,
    hostAdapter: {
      gitEnv: { ...process.env, CLANKER_WORKTREES: managed },
      async runTurn({ lane, workspaceDir }) {
        const target = path.join(workspaceDir, laneFiles[lane.id]);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `// ${lane.id}\n`, 'utf8');
        return { ok: true, summary: `Implemented ${lane.id}` };
      },
    },
  });

  const run = runner.start({ routine: dryRoutine, parentChatId: 'chat-slice2', projectId: 'proj-1', repoRoot: repo, trustApproved: true });
  const done = await runner.waitForSettled(run.runId, { timeoutMs: 20_000 });
  assert.equal(done.status, 'done', `expected done, got ${done.status}: ${done.error || done.endReason}`);
  assert.equal(fs.existsSync(path.join(repo, 'rust/clankerd/src/lib.rs')), false, 'main untouched');
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'rust/clankerd/src/lib.rs')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'rust/clanker-core/src/run.rs')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'ai-chat-panel/lib/acp-bridge.js')), true);
});

test('SchedulerQueue persists recurring routinePath launches with bounded recurrence and cancellation', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rtn-sched-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });
  const queue = new SchedulerQueue({ workspaceDir: base, sessionDir: path.join(base, 'session') });
  const firstAt = new Date(Date.now() + 60_000).toISOString();
  const saved = await queue.enqueue({
    model: 'auto',
    modelId: 'auto',
    prompt: 'Routine: Nightly Check',
    chatId: 'c1',
    projectId: 'p1',
    routinePath: SLICE2_ROUTINE,
    dispatchTrigger: 'fixed-time',
    dispatchTime: firstAt,
    recurrence: { everyMinutes: 60, maxRuns: 5 },
  });
  assert.equal(saved.routinePath, SLICE2_ROUTINE);
  assert.equal(saved.recurrence.everyMinutes, 60);
  assert.equal(saved.recurrence.maxRuns, 5);

  // Completing occurrence #1 schedules occurrence #2 carrying the same routinePath
  await queue.markDispatched(saved.id);
  await queue.markCompleted(saved.id, 'Started routine (rtn_1)');
  await queue.reload();
  const next = queue.tasks.find((item) => item.status === 'pending');
  assert.ok(next, 'next recurring occurrence scheduled');
  assert.equal(next.recurrence.run, 2);
  assert.equal(next.routinePath, SLICE2_ROUTINE);

  // Stopping repeating tasks cancels future occurrences cleanly
  const stopped = await queue.stopRepeating('c1');
  assert.equal(stopped, 1);
  await queue.reload();
  assert.equal(queue.tasks.filter((item) => item.status === 'pending').length, 0);
});

})();

// === Consolidated from loop-routine-bridge.test.js (LOOP-01..05 -> Routine Engine) ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  investigationToRoutine,
  routineToLoopSummary,
  evaluateQuotaBudgetGate,
  renderLoopAsRoutineMarkdown,
} = require('../lib/loop-routine-bridge.ts');
const { toRoutineSpec, renderRoutineMarkdown } = require('../lib/loop-command.ts');
const { parseRoutineMarkdown } = require('../lib/routine-parser.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

test('investigationToRoutine compiles single-discipline and multi-discipline loops with fixLoop, overnight schedule, worktree isolation, and verifyCommand', () => {
  // 1. Single-discipline read-only loop
  const single = investigationToRoutine({
    topic: 'Audit auth token refresh',
    model: 'gemini-3.8-flash-high',
    worktree: false,
    tokenCap: 250000,
    quotaReservePct: 40,
  });
  assert.equal(single.version, 1);
  assert.equal(single.source, 'loop-bridge');
  assert.equal(single.name, 'Loop: Audit auth token refresh');
  assert.equal(single.worktree.mode, 'shared');
  assert.equal(single.worktree.isolated, false);
  assert.equal(single.schedule, null);
  assert.equal(single.budget.maxTokens, 250000);
  assert.equal(single.budget.reservePercent, 40);
  assert.deepEqual(single.steps.map((s) => s.kind), ['turn']);
  assert.equal(single.steps[0].worktree, 'shared');
  assert.equal(single.steps[0].model, 'gemini-3.8-flash-high');

  // 2. Multi-discipline overnight fix-loop with isolated worktrees + verify gate + roles
  const multi = investigationToRoutine({
    id: 'nightly-hardening',
    name: 'Nightly Hardening',
    topic: 'Scheduler and quota stability',
    areas: ['bugs', 'security', 'async'],
    fixLoop: true,
    overnight: true,
    worktree: true,
    verifyCommand: 'npm run check && node --test extensions/chat/test/domain-orchestration.test.js',
    maxCycles: 10,
    budget: { maxTokens: 500000, maxUsd: 4.5 },
    roles: { scout: 'gemini-4-hydrogen-high', editor: 'claude-sonnet-4-6' },
  });
  assert.equal(multi.id, 'nightly-hardening');
  assert.equal(multi.source, 'loop-bridge');
  assert.equal(multi.worktree.isolated, true);
  assert.equal(multi.defaults.worktreeMode, 'isolated');
  assert.equal(multi.schedule.everyMinutes, 10);
  assert.equal(multi.schedule.maxRuns, 10);
  assert.equal(multi.budget.reservePercent, 25);
  assert.equal(multi.budget.editorReservePercent, 15);
  assert.equal(multi.budget.maxTokens, 500000);
  assert.equal(multi.budget.maxUsd, 4.5);
  assert.deepEqual(multi.steps.map((s) => s.kind), ['split', 'merge', 'turn', 'gate']);
  assert.equal(multi.steps[0].lanes.length, 3);
  assert.deepEqual(multi.steps[0].lanes.map((l) => l.id), ['bugs', 'security', 'async']);
  assert.equal(multi.steps[0].lanes[0].model, 'gemini-4-hydrogen-high');
  assert.deepEqual(multi.steps[1].from, ['bugs', 'security', 'async']);
  assert.equal(multi.steps[2].id, 'fix');
  assert.equal(multi.steps[2].model, 'claude-sonnet-4-6');
  assert.equal(multi.steps[3].id, 'verify');
  assert.deepEqual(multi.steps[3].commands, ['npm run check && node --test extensions/chat/test/domain-orchestration.test.js']);
  assert.equal(multi.metadata.overnight, true);
  assert.equal(multi.metadata.fixLoop, true);

  // 3. /loop command entrypoint delegation preserves compatibility
  const fromCmd = toRoutineSpec('15m --max 4 check build health');
  assert.equal(fromCmd.source, 'loop-bridge');
  assert.equal(fromCmd.schedule.everyMinutes, 15);
  assert.equal(fromCmd.schedule.maxRuns, 4);
  assert.equal(fromCmd.steps.length, 1);
  assert.match(fromCmd.steps[0].prompt, /check build health/);
});

test('renderLoopAsRoutineMarkdown round-trips cleanly through parseRoutineMarkdown with zero parse errors', () => {
  const presets = [
    {
      id: 'quick-diagnose',
      topic: 'Check queue persistence',
      prompt: '## Focus\n> Check atomic writes and crash recovery.',
      model: 'gemini-3.8-flash-high',
      worktree: false,
    },
    {
      id: 'overnight-full-fix',
      name: 'Overnight: Find & Fix',
      topic: 'IPC & Worktree Lifecycle',
      areas: ['bugs', 'security', 'errors'],
      fixLoop: true,
      overnight: true,
      worktree: true,
      verifyCommand: 'npm run check',
      budget: { maxTokens: 400000, maxUsd: 3.25, reservePercent: 30, editorReservePercent: 20 },
      roles: { scout: 'gemini-3.8-flash-high', editor: 'claude-sonnet-4-6' },
    },
  ];

  for (const preset of presets) {
    const md = renderLoopAsRoutineMarkdown(preset);
    const parsed = parseRoutineMarkdown(md);
    assert.equal(parsed.ok, true, `round-trip failed for ${preset.id}: ${JSON.stringify(parsed.errors)}\n${md}`);
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.routine.id, preset.id);
    if (preset.overnight) {
      assert.equal(parsed.routine.schedule.everyMinutes, 10);
      assert.equal(parsed.routine.budget.maxTokens, 400000);
      assert.equal(parsed.routine.budget.maxUsd, 3.25);
      assert.equal(parsed.routine.budget.reservePercent, 30);
      assert.equal(parsed.routine.budget.editorReservePercent, 20);
      assert.deepEqual(parsed.routine.steps.map((s) => s.kind), ['split', 'merge', 'turn', 'gate']);
    } else {
      assert.deepEqual(parsed.routine.steps.map((s) => s.kind), ['turn']);
      assert.match(parsed.routine.steps[0].prompt, /## Focus/);
    }
  }

  // Command-string markdown export also round-trips cleanly
  const cmdMd = renderRoutineMarkdown('10m --max 3 verify status bar');
  const cmdParsed = parseRoutineMarkdown(cmdMd);
  assert.equal(cmdParsed.ok, true, JSON.stringify(cmdParsed.errors));
  assert.equal(cmdParsed.routine.schedule.everyMinutes, 10);
  assert.equal(cmdParsed.routine.schedule.maxRuns, 3);
});

test('evaluateQuotaBudgetGate enforces live quota reserve floors and token/USD budget caps', () => {
  const resetsAtSec = Math.floor((Date.now() + 3600_000) / 1000);
  const healthyQuotas = {
    gemini: { remaining: 72, resetsAt: resetsAtSec, secondary: { remaining: 85, resetsAt: resetsAtSec } },
    claude: { remaining: 60, resetsAt: resetsAtSec },
  };
  const lowQuotas = {
    gemini: { remaining: 14, resetsAt: resetsAtSec },
    claude: { remaining: 10, resetsAt: resetsAtSec },
  };

  // Healthy quota + within budget -> allow
  const ok = evaluateQuotaBudgetGate({
    quotas: healthyQuotas,
    budget: { reservePercent: 25, maxTokens: 300000, maxUsd: 5 },
    spentTokens: 50000,
    spentUsd: 0.75,
    agent: 'gemini-3.8-flash-high',
  });
  assert.equal(ok.allow, true);
  assert.equal(ok.waitForReset, false);

  // Below reserve floor -> block & waitForReset
  const low = evaluateQuotaBudgetGate({
    quotas: lowQuotas,
    budget: { reservePercent: 25, maxTokens: 300000 },
    spentTokens: 10000,
    agent: 'gemini-3.8-flash-high',
  });
  assert.equal(low.allow, false);
  assert.equal(low.waitForReset, true);
  assert.match(low.reason, /reserve floor/i);
  assert.ok(low.resetsAt);

  // Editor role respects editorReservePercent
  const editorLow = evaluateQuotaBudgetGate({
    quotas: lowQuotas,
    budget: { reservePercent: 25, editorReservePercent: 15 },
    agent: 'claude-sonnet-4-6',
    role: 'editor',
  });
  assert.equal(editorLow.allow, false);
  assert.equal(editorLow.waitForReset, true);
  assert.match(editorLow.reason, /10%.*15%/);

  // Token cap exhausted -> hard stop (waitForReset: false)
  const tokenCap = evaluateQuotaBudgetGate({
    quotas: healthyQuotas,
    budget: { reservePercent: 25, maxTokens: 100000 },
    spentTokens: 100000,
    agent: 'gemini',
  });
  assert.equal(tokenCap.allow, false);
  assert.equal(tokenCap.waitForReset, false);
  assert.match(tokenCap.reason, /Token budget exhausted/i);

  // USD cap exhausted -> hard stop (waitForReset: false)
  const usdCap = evaluateQuotaBudgetGate({
    quotas: healthyQuotas,
    budget: { reservePercent: 25, maxUsd: 2.0 },
    spentTokens: 5000,
    spentUsd: 2.05,
    agent: 'claude',
  });
  assert.equal(usdCap.allow, false);
  assert.equal(usdCap.waitForReset, false);
  assert.match(usdCap.reason, /Spend budget exhausted/i);
});

test('RoutineRunner executes a consolidated loop spec with fake readQuotas (normal completion, quota-floor pause/resume, and budget stop)', async (t) => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'loop-bridge-e2e-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managed = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* cleanup */ } });

  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'app.js'), 'module.exports = () => 1;\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);

  const routine = investigationToRoutine({
    id: 'e2e-loop',
    topic: 'Fix app return value',
    areas: ['bugs', 'tests'],
    fixLoop: true,
    overnight: true,
    worktree: true,
    verifyCommand: 'node -e "if (!require(\'fs\').existsSync(\'app.js\')) process.exit(1)"',
    budget: { maxTokens: 100000, reservePercent: 25, editorReservePercent: 15 },
    roles: { scout: 'gemini-3.8-flash-high', editor: 'claude-sonnet-4-6' },
  });

  // Scenario A: Normal completion with healthy quotas + summary projection
  const runnerHealthy = new RoutineRunner({
    sessionDir: path.join(sessionDir, 'healthy'),
    readQuotas: async () => ({
      gemini: { remaining: 80, resetsAt: null },
      claude: { remaining: 70, resetsAt: null },
    }),
    hostAdapter: {
      gitEnv: { ...process.env, CLANKER_WORKTREES: managed },
      async runTurn({ lane, workspaceDir }) {
        if (lane.id === 'fix') {
          fs.writeFileSync(path.join(workspaceDir, 'app.js'), 'module.exports = () => 42;\n', 'utf8');
          return { ok: true, summary: 'Fixed return value in app.js', tokens: 12000, costUsd: 0.12 };
        }
        return { ok: true, summary: `Scout ${lane.id} found issue in app.js`, tokens: 8000, costUsd: 0.02 };
      },
    },
  });

  const startedHealthy = runnerHealthy.start({
    routine,
    parentChatId: 'chat-loop-1',
    projectId: 'proj-1',
    repoRoot: repo,
    trustApproved: true,
  });
  const doneHealthy = await runnerHealthy.waitForSettled(startedHealthy.runId, { timeoutMs: 20_000 });
  assert.equal(doneHealthy.status, 'done', `expected done, got ${doneHealthy.status}: ${doneHealthy.error || doneHealthy.endReason}`);

  const summary = routineToLoopSummary(doneHealthy);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.cycle, 1);
  assert.equal(summary.quotaBlocked, false);
  assert.equal(summary.findings.length, 2);
  assert.equal(summary.fixes.length, 1);
  assert.equal(summary.fixes[0].verified, true);
  assert.equal(summary.budgetUsed.tokens, 28000);
  assert.ok(Math.abs(summary.budgetUsed.usd - 0.16) < 1e-6);
  assert.ok(summary.worktreePath);

  // Scenario B: Quota drops below reserve floor -> clean waiting_quota pause without calling runTurn, then resumes after recovery
  let quotaRemaining = 10;
  let turnsCalled = 0;
  const resetsAtIso = new Date(Date.now() + 1800_000).toISOString();
  const runnerQuota = new RoutineRunner({
    sessionDir: path.join(sessionDir, 'quota-pause'),
    readQuotas: async () => ({
      gemini: { remaining: quotaRemaining, resetsAt: resetsAtIso },
      claude: { remaining: 80, resetsAt: resetsAtIso },
    }),
    hostAdapter: {
      gitEnv: { ...process.env, CLANKER_WORKTREES: managed },
      async runTurn({ lane }) {
        turnsCalled += 1;
        return { ok: true, summary: `Completed ${lane.id}`, tokens: 5000 };
      },
    },
  });

  const singleLoop = investigationToRoutine({
    id: 'quota-guarded-loop',
    topic: 'Check quota hold',
    model: 'gemini-3.8-flash-high',
    worktree: false,
    budget: { reservePercent: 25, maxTokens: 50000 },
  });
  const startedPaused = runnerQuota.start({
    routine: singleLoop,
    parentChatId: 'chat-loop-2',
    trustApproved: true,
  });
  const held = await runnerQuota.waitForSettled(startedPaused.runId, { timeoutMs: 10_000 });
  assert.equal(held.status, 'waiting_quota');
  assert.equal(turnsCalled, 0, 'must not burn quota when below reserve floor');
  assert.match(held.quotaHold.reason, /reserve floor/i);
  const heldSummary = routineToLoopSummary(held);
  assert.equal(heldSummary.status, 'waiting_quota');
  assert.equal(heldSummary.quotaBlocked, true);

  // Quota recovers -> resume completes cleanly
  quotaRemaining = 90;
  runnerQuota.quotaResumed(startedPaused.runId);
  const resumedDone = await runnerQuota.waitForSettled(startedPaused.runId, { timeoutMs: 10_000 });
  assert.equal(resumedDone.status, 'done');
  assert.equal(turnsCalled, 1);

  // Scenario C: Token budget exhausted mid-run -> stops cleanly before fix turn (waitForReset: false)
  let fixAttempted = false;
  const budgetLoop = investigationToRoutine({
    id: 'budget-capped-loop',
    topic: 'Budget cap stop',
    model: 'gemini-3.8-flash-high',
    fixLoop: true,
    worktree: false,
    budget: { maxTokens: 10000, reservePercent: 20 },
  });
  const runnerBudget = new RoutineRunner({
    sessionDir: path.join(sessionDir, 'budget-stop'),
    readQuotas: async () => ({ gemini: { remaining: 95 }, claude: { remaining: 95 } }),
    hostAdapter: {
      async runTurn({ lane }) {
        if (lane.id === 'fix') {
          fixAttempted = true;
          return { ok: true, summary: 'Should not run' };
        }
        return { ok: true, summary: 'Scout used full budget', tokens: 12000 };
      },
    },
  });
  const startedBudget = runnerBudget.start({ routine: budgetLoop, parentChatId: 'chat-loop-3', trustApproved: true });
  const stoppedBudget = await runnerBudget.waitForSettled(startedBudget.runId, { timeoutMs: 10_000 });
  assert.equal(stoppedBudget.status, 'paused');
  assert.equal(fixAttempted, false, 'fix step must not run once token cap is exhausted');
  assert.match(stoppedBudget.error, /Token budget exhausted/i);
});

})();
