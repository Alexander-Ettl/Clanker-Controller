import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { CodexAppServer } = createRequire(import.meta.url)('../ai-chat-panel/lib/codex-app-server.js');
const goal = 'Prepare the release handoff. Preserve the approved interface and do not deploy.';
const directive = [
  'Write a concise execution brief for a fresh agent. Include current state, confirmed decisions,',
  'rejected alternatives, pending work, and exact file/line pointers. Preserve identifiers exactly.',
  'Separate verified facts from proposals. Do not solve the next task. Keep the brief under 500 words.',
].join(' ');
const query = [
  'Return a single JSON object with keys route, retryLimit, artifact, verifier, deploy.',
  'Use the final approved values. Recheck the cited evidence where needed. deploy is a boolean.',
].join(' ');

function fixture(index, length) {
  const expected = {
    route: ['/v3/orbit', '/v5/kestrel'][index],
    retryLimit: [7, 11][index],
    artifact: ['dist/orbit-17.tgz', 'dist/kestrel-23.tgz'][index],
    verifier: ['check-signature-omega', 'validate-digest-sigma'][index],
    deploy: false,
  };
  const observations = Array.from({ length }, (_, row) =>
    `Inspection ${index}-${row}: examined build components, package assets, staging configuration and archived diagnostics. Unrelated to the release approval.`);
  const evidence = [
    goal,
    `Rejected proposal: route /draft, retry limit 3, artifact dist/old.tgz.`,
    ...observations.slice(0, length / 2),
    `Final approved decision: route ${expected.route}, retry limit ${expected.retryLimit}, artifact ${expected.artifact}.`,
    ...observations.slice(length / 2),
    `Verification evidence: use ${expected.verifier}. No deployment was authorized.`,
  ];
  return { expected, evidence, approvalLine: 3 + Math.floor(length / 2), verificationLine: evidence.length };
}

const item = (role, text) => ({
  type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }],
});
function formatBrief(summary, source) {
  return `## User goal and constraints\n${goal}\n\n## Execution brief\n${summary.trim()}\n\n## Evidence\n${source}`;
}
function score(text, expected) {
  let answer;
  try { answer = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
  catch { return { correct: 0, total: Object.keys(expected).length }; }
  const fields = Object.keys(expected);
  return { correct: fields.filter(key => answer?.[key] === expected[key]).length, total: fields.length };
}

function runTurn(server, threadId, method, params = {}) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    let output = '', usage = null, compacted = false;
    const cleanup = () => {
      clearTimeout(timer);
      server.off('notification', onEvent);
      server.off('close', fail);
    };
    const fail = error => { cleanup(); reject(error); };
    const onEvent = ({ method: event, params: data }) => {
      if (data?.threadId !== threadId) return;
      if (event === 'thread/tokenUsage/updated') usage = data.tokenUsage?.total ?? null;
      if (event === 'thread/compacted' || data.item?.type === 'contextCompaction') compacted = true;
      if (event === 'item/completed' && data.item?.type === 'agentMessage') output = data.item.text;
      if (event !== 'turn/completed') return;
      cleanup();
      if (data.turn.status !== 'completed') { reject(new Error(`${method}: ${data.turn.error?.message || data.turn.status}`)); return; }
      resolve({ output, usage, compacted, ms: Math.round(performance.now() - start) });
    };
    const timer = setTimeout(() => fail(new Error(`${method} exceeded 150s`)), 150_000);
    server.on('notification', onEvent);
    server.on('close', fail);
    server.request(method, { threadId, ...params }).catch(fail);
  });
}

function usageDelta(before, after) {
  if (!after) return null;
  const delta = key => (after[key] ?? 0) - (before?.[key] ?? 0);
  return { freshInput: delta('inputTokens') - delta('cachedInputTokens'), cachedInput: delta('cachedInputTokens'), output: delta('outputTokens'), reasoning: delta('reasoningOutputTokens') };
}

async function benchmark(model) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'clanker-compaction-'));
  const server = new CodexAppServer({ cwd });
  server.on('request', request => server.reject(request.id, 'Benchmark runs without approval or changes'));
  const config = {
    cwd, model, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true,
    config: { mcp_servers: {}, model_reasoning_effort: 'low' },
    developerInstructions: 'This is a synthetic benchmark. Only read release-evidence-*.txt from the working directory when needed. Do not read other files, change files, or use the network.',
  };
  const start = () => server.request('thread/start', config).then(result => result.thread.id);
  const inject = (threadId, items) => server.request('thread/inject_items', { threadId, items });
  const turn = (threadId, text) => runTurn(server, threadId, 'turn/start', { input: [{ type: 'text', text, text_elements: [] }] });
  const results = [];
  try {
    for (const [index, length] of [1500, 3000].entries()) {
      const { expected, evidence, approvalLine, verificationLine } = fixture(index, length);
      const filename = `release-evidence-${index}.txt`;
      await writeFile(path.join(cwd, filename), evidence.join('\n') + '\n');
      const source = `${filename}, lines ${approvalLine} and ${verificationLine}. The full evidence is available in the working directory.`;
      const history = [item('user', goal), item('assistant', `Inspection record from ${filename}:\n${evidence.map((line, i) => `${i + 1} ${line}`).join('\n')}`)];
      const target = index ? '80k' : '40k';
      for (const mode of index ? ['brief', 'native', 'default'] : ['default', 'native', 'brief']) {
        let threadId = await start();
        await inject(threadId, history);
        let compact;
        if (mode === 'native') {
          compact = await runTurn(server, threadId, 'thread/compact/start');
          assert.ok(compact.compacted, 'native protocol must confirm compaction');
        } else if (mode === 'brief') {
          compact = await turn(threadId, directive + '\n' + source);
          assert.ok(compact.output.trim(), 'brief generation returned no text');
          threadId = await start();
          await inject(threadId, [item('user', formatBrief(compact.output, source))]);
        }
        const resumed = await turn(threadId, query);
        const row = {
          target, mode, sizeBytes: Buffer.byteLength(history[1].content[0].text),
          ...score(resumed.output, expected),
          compactionMs: compact?.ms ?? 0, continuationMs: resumed.ms,
          compactionUsage: usageDelta(null, compact?.usage),
          continuationUsage: usageDelta(mode === 'native' ? compact?.usage : null, resumed.usage),
          briefBytes: mode === 'brief' ? Buffer.byteLength(compact.output) : null,
          defaultCompacted: mode === 'default' ? resumed.compacted : null,
        };
        results.push(row);
        console.log(JSON.stringify(row));
        await mkdir('out/compaction-benchmark', { recursive: true });
        await writeFile('out/compaction-benchmark/results.json', JSON.stringify({ model, results }, null, 2));
      }
    }
  } finally {
    server.dispose();
    await rm(cwd, { force: true, recursive: true });
  }
}

async function selfCheck() {
  for (const [index, length] of [1500, 3000].entries()) {
    const { expected, evidence, approvalLine, verificationLine } = fixture(index, length);
    const brief = formatBrief(evidence[approvalLine - 1], `release-evidence-${index}.txt:${verificationLine}`);
    assert.ok(brief.includes(goal));
    assert.ok(brief.includes(expected.artifact));
    assert.ok(evidence[verificationLine - 1].includes(expected.verifier));
    assert.deepEqual(score(JSON.stringify(expected), expected), { correct: 5, total: 5 });
    assert.equal(score(JSON.stringify({ ...expected, route: '/draft', deploy: true }), expected).correct, 3);
    assert.equal(score('invalid JSON', expected).correct, 0);
    console.log(`Fixture ${index + 1}: ${length} inspection lines, ${Buffer.byteLength(evidence.join('\n'))} bytes. Brief and scoring checks passed.`);
  }
  const mock = new EventEmitter();
  mock.request = async (method, { threadId }) => {
    assert.equal(method, 'thread/compact/start');
    const emit = (method, fields) => mock.emit('notification', { method, params: { threadId, ...fields } });
    emit('item/completed', { item: { type: 'contextCompaction' } });
    emit('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 7 } } });
    emit('turn/completed', { turn: { status: 'completed' } });
  };
  const simulated = await runTurn(mock, 'fixture', 'thread/compact/start');
  assert.ok(simulated.compacted);
  assert.deepEqual(usageDelta(null, simulated.usage), { freshInput: 100, cachedInput: 20, output: 7, reasoning: 0 });
  assert.equal(usageDelta(null, null), null);
}
await selfCheck();
const model = process.argv[2]?.startsWith('--live=') && process.argv[2].slice('--live='.length);
if (model) await benchmark(model);
else console.log('Offline checks only. Provider quality, tokens and latency require an authorized --live=<model> run.');
