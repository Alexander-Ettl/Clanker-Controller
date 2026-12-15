'use strict';

// Scripted fake-CLI differential test suite.
// Exercises Claude, Copilot, Codex (app-server), and Gemini (including warm agy reuse),
// bidirectional approvals & questions, Stop / process-tree kill (child + grandchild reaping),
// and stderr + non-zero exit handling through `engine-adapter.js`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('../model-fixture.ts').seedModels();
const {
  selectedEngineKind,
  createFakeCliBins,
  createDifferentialEngine,
  isPidAlive,
  waitUntil,
} = require('./engine-adapter.ts');

const EVENTS_SCHEMA = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'core', 'protocol', 'schema', 'events.schema.json'), 'utf8'),
);
const ALLOWED_EVENT_TYPES = new Set(
  Object.values(EVENTS_SCHEMA.$defs)
    .map((def) => def?.properties?.type?.const)
    .filter(Boolean),
);

function assertEventsInSchema(events, label) {
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    assert.ok(ev && typeof ev.type === 'string', `${label}[${i}] missing event.type`);
    assert.ok(ALLOWED_EVENT_TYPES.has(ev.type), `${label}[${i}] emitted unknown event type "${ev.type}"`);
  }
}

function makeTestEnv(t, engineOverrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fake-cli-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'workspace');
  const agyHome = path.join(root, 'agy-home');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(agyHome, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);
  const engine = createDifferentialEngine({
    binaryPaths,
    cwd,
    agyHome,
    chatId: 'chat-diff-1',
    ...engineOverrides,
  });
  const diagnostics = [];
  engine.on('diagnostic', (d) => diagnostics.push(d));
  t.after(async () => {
    const pids = typeof engine.activeChildPids === 'function' ? engine.activeChildPids() : [];
    engine.dispose();
    for (const pid of pids) {
      await waitUntil(() => !isPidAlive(pid), { timeoutMs: 2000, label: `cleanup pid ${pid}` }).catch(() => {});
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });
  return { root, cwd, binaryPaths, engine, diagnostics };
}

function runTurn(engine, startOptions, { onEvent = null, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const timer = setTimeout(() => {
      engine.off('event', listener);
      reject(new Error(`Turn timed out (${startOptions.agent}); saw: ${JSON.stringify(events)}`));
    }, timeoutMs);
    const listener = (event) => {
      const cloned = JSON.parse(JSON.stringify(event));
      events.push(cloned);
      if (onEvent) onEvent(cloned, events);
      if (cloned.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', listener);
        resolve(events);
      }
    };
    engine.on('event', listener);
    engine.start(startOptions);
  });
}

test(`engine-adapter reports active engine (${selectedEngineKind()}) and refuses silent fallback to Node`, () => {
  assert.ok(['node', 'rust'].includes(selectedEngineKind()));
  const rustEnginePath = path.resolve(__dirname, '..', '..', 'lib', 'rust-engine.ts');
  if (!fs.existsSync(rustEnginePath)) {
    assert.throws(
      () => createDifferentialEngine({ engineKind: 'rust', binaryPaths: {}, cwd: process.cwd() }),
      /Refusing silent fallback to Node/,
    );
  }
});

test('Claude: streaming turn emits session, thought, reaction, tool lifecycle, usage, delta, and turn_complete', async (t) => {
  const { engine } = makeTestEnv(t, { interactive: false, permissionMode: 'fullAccess' });
  const events = await runTurn(engine, { agent: 'claude', prompt: 'Inspect workspace', model: 'claude-sonnet-5-5' });
  assertEventsInSchema(events, 'claude-stream');

  assert.equal(events.find((e) => e.type === 'session')?.sessionId, 'claude-fake-session-0001');
  assert.equal(events.find((e) => e.type === 'thought')?.text, 'Checking the workspace.');
  assert.equal(events.find((e) => e.type === 'reaction')?.emoji, '👍');
  assert.equal(events.filter((e) => e.type === 'tool_end' && e.toolId === 'react-1').length, 0, 'reaction tool_end is suppressed');
  assert.equal(events.find((e) => e.type === 'tool_start')?.command, 'echo hi');
  assert.equal(events.find((e) => e.type === 'tool_end')?.output, 'hi\n');
  assert.match(events.find((e) => e.type === 'delta')?.text || '', /Claude reply \(pid=\d+\): Inspect workspace/);
  assert.ok(events.some((e) => e.type === 'usage' && e.contextWindow === 200000));
  assert.ok(events.some((e) => e.type === 'token_usage' && e.totalTokens > 0));
  const done = events.at(-1);
  assert.equal(done.type, 'turn_complete');
  assert.equal(done.costUsd, 0.0042);
});

test('Claude: bidirectional interactive approvals (allow always, deny) and AskUserQuestion round-trip over stdio', async (t) => {
  const { engine } = makeTestEnv(t, { interactive: true, permissionMode: 'ask' });
  const events = await runTurn(engine, { agent: 'claude', prompt: 'APPROVAL_AND_QUESTION', model: 'claude-sonnet-5-5' }, {
    onEvent: (event) => {
      if (event.type === 'approval_required' && event.actionId === 'req-allow-always') {
        assert.equal(event.file, 'notes.txt', 'approval card paths are workspace-relative');
        assert.equal(event.canAlwaysAllow, true);
        assert.equal(engine.respondToApproval(event.actionId, true, { always: true }), true);
      } else if (event.type === 'approval_required' && event.actionId === 'req-deny-bash') {
        assert.equal(event.command, 'rm notes.txt');
        assert.equal(engine.respondToApproval(event.actionId, false), true);
      } else if (event.type === 'question_required' && event.actionId === 'req-question') {
        assert.equal(event.questions[0].question, 'Which format?');
        assert.equal(engine.respondToQuestion(event.actionId, { 'Which format?': 'Markdown' }), true);
      }
    },
  });
  assertEventsInSchema(events, 'claude-interactive');

  const delta = events.find((e) => e.type === 'delta')?.text || '';
  assert.match(delta, /^INTERACTIVE_OK:/);
  const parsed = JSON.parse(delta.replace(/^INTERACTIVE_OK:/, ''));
  assert.deepEqual(parsed, { allowAlways: true, deniedBash: true, answer: 'Markdown' });
});

test('Copilot: streaming turn and signed-out exitCode 1 stderr handling', async (t) => {
  const { engine, diagnostics } = makeTestEnv(t, { permissionMode: 'fullAccess' });

  const okEvents = await runTurn(engine, { agent: 'copilot', prompt: 'Read hello.txt', model: 'gpt-4.1' });
  assertEventsInSchema(okEvents, 'copilot-stream');
  assert.equal(okEvents.find((e) => e.type === 'session')?.sessionId, 'copilot-fake-session-0001');
  assert.equal(okEvents.find((e) => e.type === 'thought')?.text, 'Inspecting project files.');
  assert.equal(okEvents.find((e) => e.type === 'tool_start')?.file, 'hello.txt');
  assert.equal(okEvents.find((e) => e.type === 'tool_progress')?.output, 'reading line 1\n');
  assert.equal(okEvents.find((e) => e.type === 'tool_end')?.output, 'hello from workspace');
  assert.ok(okEvents.some((e) => e.type === 'usage' && e.contextTokens === 1450 && e.contextWindow === 128000));
  assert.ok(okEvents.some((e) => e.type === 'token_usage' && e.totalTokens === 1450));
  assert.equal(okEvents.find((e) => e.type === 'delta')?.text, 'Copilot reply: Read hello.txt');
  assert.equal(okEvents.at(-1).type, 'turn_complete');

  const signedOutEvents = await runTurn(engine, { agent: 'copilot', prompt: 'SIGNED_OUT', model: 'gpt-4.1' });
  assertEventsInSchema(signedOutEvents, 'copilot-signed-out');
  assert.match(signedOutEvents.find((e) => e.type === 'delta')?.text || '', /GitHub Copilot error: Not signed in/i);
  assert.equal(signedOutEvents.at(-1).type, 'turn_complete');
  await waitUntil(
    () => diagnostics.some((d) => d.agent === 'copilot' && /No authentication information found/i.test(d.text)),
    { timeoutMs: 2000, label: 'copilot signed-out stderr diagnostic' },
  );
});

test('Codex (app-server): persistent thread across turns, bidirectional approvals/questions, interrupt barrier, and retired-turn filtering', async (t) => {
  const { engine } = makeTestEnv(t, { interactive: true, permissionMode: 'ask', codexIdleMs: 60000 });

  // Turn 1 & Turn 2 reuse one live Codex app-server OS process & thread.
  const turn1 = await runTurn(engine, { agent: 'codex', prompt: 'First codex turn', model: 'gpt-6.1-sol', effort: 'high' });
  assertEventsInSchema(turn1, 'codex-turn-1');
  const threadId = turn1.find((e) => e.type === 'session')?.sessionId;
  assert.ok(threadId);
  const delta1 = turn1.find((e) => e.type === 'delta')?.text || '';
  const pid1 = /pid=(\d+)/.exec(delta1)?.[1];
  assert.ok(pid1, `expected PID in ${delta1}`);
  assert.equal(turn1.find((e) => e.type === 'thought')?.text, 'Planning Codex step.');
  assert.equal(turn1.find((e) => e.type === 'tool_progress')?.output, 'ok\n');
  assert.ok(turn1.some((e) => e.type === 'token_usage' && e.totalTokens > 0));

  const turn2 = await runTurn(engine, { agent: 'codex', prompt: 'Second codex turn', model: 'gpt-6.1-sol', resume: threadId });
  assertEventsInSchema(turn2, 'codex-turn-2');
  const delta2 = turn2.find((e) => e.type === 'delta')?.text || '';
  const pid2 = /pid=(\d+)/.exec(delta2)?.[1];
  assert.equal(pid2, pid1, 'Codex app-server reused the same OS process across turns');
  assert.match(delta2, /turn=2/);

  // Bidirectional approvals & question over real stdio JSONL.
  const interactiveEvents = await runTurn(engine, { agent: 'codex', prompt: 'APPROVAL_AND_QUESTION', model: 'gpt-6.1-sol', resume: threadId }, {
    onEvent: (event) => {
      if (event.type === 'approval_required' && event.tool === 'bash') {
        assert.equal(engine.respondToApproval(event.actionId, true, { always: true }), true);
      } else if (event.type === 'approval_required' && event.tool === 'edit') {
        assert.equal(engine.respondToApproval(event.actionId, false), true);
      } else if (event.type === 'question_required') {
        assert.equal(engine.respondToQuestion(event.actionId, { 'Pick a mode': 'Thorough' }), true);
      }
    },
  });
  assertEventsInSchema(interactiveEvents, 'codex-interactive');
  const interactiveDelta = interactiveEvents.find((e) => e.type === 'delta')?.text || '';
  assert.deepEqual(JSON.parse(interactiveDelta.replace(/^CODEX_INTERACTIVE_OK:/, '')), {
    cmdDecision: 'acceptForSession',
    fileDecision: 'decline',
    modeAnswer: ['Thorough'],
  });

  // Interrupt barrier + retired-turn stale delta/completion filtering over real stdio pipe.
  const slowEvents = [];
  const sawSlowDelta = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for slow codex delta')), 5000);
    const onEv = (ev) => {
      slowEvents.push(ev);
      if (ev.type === 'delta' && ev.text.includes('Working on slow turn')) {
        clearTimeout(timer);
        engine.off('event', onEv);
        resolve();
      }
    };
    engine.on('event', onEv);
  });
  engine.start({ agent: 'codex', prompt: 'WAIT_FOR_INTERRUPT', model: 'gpt-6.1-sol', resume: threadId });
  await sawSlowDelta;
  assert.equal(engine.interrupt(), true);
  // Start replacement turn immediately while turn/interrupt is still in flight (60ms server delay).
  const afterEvents = await runTurn(engine, { agent: 'codex', prompt: 'AFTER_INTERRUPT', model: 'gpt-6.1-sol', resume: threadId });
  assertEventsInSchema(afterEvents, 'codex-after-interrupt');
  assert.equal(afterEvents.some((e) => e.type === 'delta' && e.text.includes('STALE_TURN_DELTA')), false, 'retired turn delta must be filtered out');
  assert.match(afterEvents.find((e) => e.type === 'delta')?.text || '', /AFTER_INTERRUPT/);
  assert.equal(afterEvents.at(-1).type, 'turn_complete');
  assert.equal(Boolean(afterEvents.at(-1).interrupted), false);
});

test('Gemini (agy): warm process reuse, activeChildPids, releaseIdleWarm, recycle on model change, and trajectory callbacks', async (t) => {
  const thoughtCalls = [];
  const contextCalls = [];
  const questionCalls = [];
  const { engine } = makeTestEnv(t, {
    interactive: true,
    permissionMode: 'fullAccess',
    keepAgyWarm: true,
    agyIdleMs: 60000,
    agyThoughtReader: (convId, after, before) => {
      thoughtCalls.push({ convId, after, before });
      return after < 1 ? [{ idx: 1, text: 'Gemini thought from trajectory callback.' }] : [];
    },
    agyContextReader: (convId) => {
      contextCalls.push(convId);
      return { tokens: 42000, limit: 512000 };
    },
    agyQuestionReader: (convId, stepIndex) => {
      questionCalls.push({ convId, stepIndex });
      return [{ question: 'Continue deployment?', options: [{ label: 'Yes' }, { label: 'No' }] }];
    },
  });

  // Turn 1 starts warm agy process and invokes thought/context trajectory callbacks.
  const t1 = await runTurn(engine, { agent: 'gemini', prompt: 'First Gemini turn', model: 'gemini-4-neon' });
  assertEventsInSchema(t1, 'gemini-turn-1');
  const convId = t1.find((e) => e.type === 'session')?.sessionId;
  assert.equal(convId, '00000000-0000-4000-8000-000000000042');
  const d1 = t1.find((e) => e.type === 'delta')?.text || '';
  const pid1 = Number(/pid=(\d+)/.exec(d1)?.[1]);
  assert.ok(pid1 > 1);
  assert.ok(t1.some((e) => e.type === 'thought' && e.text.includes('trajectory callback')));
  assert.ok(t1.some((e) => e.type === 'usage' && e.contextTokens === 42000 && e.contextWindow === 512000));
  assert.ok(thoughtCalls.length >= 1 && contextCalls.length >= 1);
  assert.ok(engine.activeChildPids().includes(pid1), 'warm agy PID is reported by activeChildPids()');

  // Turn 2 reuses the exact same warm OS process.
  const t2 = await runTurn(engine, { agent: 'gemini', prompt: 'Second Gemini turn', model: 'gemini-4-neon', resume: convId });
  assertEventsInSchema(t2, 'gemini-turn-2');
  const d2 = t2.find((e) => e.type === 'delta')?.text || '';
  const pid2 = Number(/pid=(\d+)/.exec(d2)?.[1]);
  assert.equal(pid2, pid1, 'warm agy process was reused across turns');
  assert.match(d2, /turn=2/);

  // Model change recycles the warm process to a new PID.
  const t3 = await runTurn(engine, { agent: 'gemini', prompt: 'Switch model', model: 'gemini-3.8-flash', resume: convId });
  assertEventsInSchema(t3, 'gemini-turn-3');
  const d3 = t3.find((e) => e.type === 'delta')?.text || '';
  const pid3 = Number(/pid=(\d+)/.exec(d3)?.[1]);
  assert.notEqual(pid3, pid1, 'model switch spawned a new warm agy process');
  await waitUntil(() => !isPidAlive(pid1), { timeoutMs: 4000, label: `previous warm agy pid ${pid1} to exit` });

  // releaseIdleWarm() closes the idle warm agy process and reaps its PID.
  assert.equal(engine.releaseIdleWarm(), true);
  await waitUntil(() => !isPidAlive(pid3), { timeoutMs: 4000, label: `released warm agy pid ${pid3} to exit` });
  assert.equal(engine.releaseIdleWarm(), false);

  // Hidden ask_question triggers agyQuestionReader callback and closes turn cleanly.
  const qEvents = await runTurn(engine, { agent: 'gemini', prompt: 'HIDDEN_QUESTION', model: 'gemini-4-neon' });
  assertEventsInSchema(qEvents, 'gemini-hidden-question');
  const qCard = qEvents.find((e) => e.type === 'question_required');
  assert.ok(qCard && qCard.deferred === true);
  assert.equal(qCard.questions[0].question, 'Continue deployment?');
  assert.equal(questionCalls.length, 1);
  assert.equal(qEvents.at(-1).type, 'turn_complete');
});

for (const agent of ['claude', 'copilot', 'gemini']) {
  test(`Stop / process-tree kill (${agent}): interrupt() emits interrupted turn_complete and reaps both child and grandchild`, async (t) => {
    const { root, engine } = makeTestEnv(t, { interactive: false, permissionMode: 'fullAccess' });
    const pidFile = path.join(root, `grandchild-${agent}.pid`);
    let grandchildPid = null;
    t.after(() => {
      if (grandchildPid && isPidAlive(grandchildPid)) {
        try { process.kill(grandchildPid, 'SIGKILL'); } catch { /* already gone */ }
      }
    });

    const events = [];
    const sawToolStart = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${agent} tool_start`)), 5000);
      const onEv = (ev) => {
        events.push(ev);
        if (ev.type === 'tool_start') {
          clearTimeout(timer);
          engine.off('event', onEv);
          resolve();
        }
      };
      engine.on('event', onEv);
    });

    const sawComplete = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${agent} turn_complete`)), 5000);
      const onEv = (ev) => {
        if (ev.type === 'turn_complete') {
          clearTimeout(timer);
          engine.off('event', onEv);
          resolve(ev);
        }
      };
      engine.on('event', onEv);
    });

    engine.start({
      agent,
      prompt: `SPAWN_GRANDCHILD:${pidFile}`,
      model: agent === 'claude' ? 'claude-sonnet-5-5' : agent === 'copilot' ? 'gpt-4.1' : 'gemini-4-neon',
    });

    await sawToolStart;
    grandchildPid = await waitUntil(() => {
      if (!fs.existsSync(pidFile)) return null;
      const n = Number(fs.readFileSync(pidFile, 'utf8').trim());
      return Number.isInteger(n) && n > 1 ? n : null;
    }, { timeoutMs: 5000, label: `${agent} grandchild pid file` });

    const childPids = engine.activeChildPids();
    assert.ok(childPids.length >= 1, 'expected at least one active child PID before interrupt');
    assert.equal(isPidAlive(grandchildPid), true, 'grandchild must be alive before interrupt');

    assert.equal(engine.interrupt(), true);
    const done = await sawComplete;
    assert.equal(done.type, 'turn_complete');
    assert.equal(done.interrupted, true);

    for (const pid of childPids) {
      await waitUntil(() => !isPidAlive(pid), { timeoutMs: 5000, label: `${agent} child pid ${pid} to be reaped` });
    }
    await waitUntil(() => !isPidAlive(grandchildPid), { timeoutMs: 5000, label: `${agent} grandchild pid ${grandchildPid} to be reaped` });
  });
}

test('Stderr isolation & non-zero exit handling across providers', async (t) => {
  const { engine, diagnostics } = makeTestEnv(t, { interactive: false, permissionMode: 'fullAccess' });

  // 1. Normal turn with noisy stderr: stderr must NEVER leak into delta events.
  const noisy = await runTurn(engine, { agent: 'claude', prompt: 'NOISY_STDERR hello', model: 'claude-sonnet-5-5' });
  assertEventsInSchema(noisy, 'claude-noisy-stderr');
  assert.equal(noisy.some((e) => e.type === 'delta' && /internal telemetry/.test(e.text)), false, 'stderr chatter must never become delta');
  await waitUntil(
    () => diagnostics.some((d) => d.agent === 'claude' && /internal telemetry line 1/.test(d.text)),
    { timeoutMs: 2000, label: 'claude stderr diagnostic' },
  );

  // 2. Non-zero exit with stderr and no stdout surfaces stderr diagnostic cleanly.
  const failClaude = await runTurn(engine, { agent: 'claude', prompt: 'STDERR_FAIL_ONLY', model: 'claude-sonnet-5-5' });
  assertEventsInSchema(failClaude, 'claude-stderr-fail');
  assert.match(failClaude.find((e) => e.type === 'delta')?.text || '', /invalid session state/);
  assert.equal(failClaude.at(-1).type, 'turn_complete');

  const failAgy = await runTurn(engine, { agent: 'gemini', prompt: 'STDERR_FAIL_ONLY', model: 'gemini-4-neon' });
  assertEventsInSchema(failAgy, 'gemini-stderr-fail');
  assert.match(failAgy.find((e) => e.type === 'delta')?.text || '', /unexpected CLI failure/);
  assert.equal(failAgy.at(-1).type, 'turn_complete');

  const failCodex = await runTurn(engine, { agent: 'codex', prompt: 'CRASH_STDERR', model: 'gpt-6.1-sol' });
  assertEventsInSchema(failCodex, 'codex-stderr-fail');
  assert.match(failCodex.find((e) => e.type === 'delta')?.text || '', /simulated crash|exited with code 2/i);
  assert.equal(failCodex.at(-1).type, 'turn_complete');

  // 3. Gemini quota failure on stderr after partial output emits agyQuotaError delta + turn_complete.
  const quotaAgy = await runTurn(engine, { agent: 'gemini', prompt: 'TRIGGER_QUOTA_EXIT', model: 'gemini-4-neon' });
  assertEventsInSchema(quotaAgy, 'gemini-quota-exit');
  const deltas = quotaAgy.filter((e) => e.type === 'delta');
  assert.equal(deltas.length, 2);
  assert.equal(deltas[0].text, 'Partial Gemini work.');
  assert.equal(deltas[1].agyQuotaError, 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 15m0s.');
  assert.equal(quotaAgy.at(-1).type, 'turn_complete');
});
