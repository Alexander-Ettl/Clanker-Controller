'use strict';

// === Consolidated from active-editor-file.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractTabFileUri,
  isClankerWebviewTab,
  formatActiveFile,
  resolveActiveFileUri,
  createActiveEditorTracker,
} = require('../lib/active-editor-file.ts');

const fileUri = (fsPath) => ({ scheme: 'file', fsPath, toString: () => `file://${fsPath}` });

test('extractTabFileUri handles text, custom viewer, notebook, and diff tabs', () => {
  const ino = fileUri('/repo/firmware/Blink/Blink.ino');
  const png = fileUri('/repo/docs/diagram.png');
  const diffMod = fileUri('/repo/src/app.js');
  const gitOrig = { scheme: 'git', fsPath: '/repo/src/app.js' };

  assert.equal(extractTabFileUri({ input: { uri: ino } }), ino);
  assert.equal(extractTabFileUri({ input: { uri: png, viewType: 'imagePreview.previewEditor' } }), png);
  assert.equal(extractTabFileUri({ input: { original: gitOrig, modified: diffMod } }), diffMod);
  assert.equal(extractTabFileUri({ input: { viewType: 'mainThreadWebview-aiChatPanel.chatWindow' } }), null);
  assert.equal(extractTabFileUri({ input: { uri: { scheme: 'untitled', fsPath: 'Untitled-1' } } }), null);
  assert.equal(extractTabFileUri({ input: undefined }), null);
});

test('formatActiveFile relativizes inside workspace and preserves absolute path outside', () => {
  const inside = formatActiveFile(fileUri('/repo/firmware/Blink/Blink.ino'), '/repo');
  assert.deepEqual(inside, {
    uri: 'file:///repo/firmware/Blink/Blink.ino',
    fsPath: '/repo/firmware/Blink/Blink.ino',
    relPath: 'firmware/Blink/Blink.ino',
    name: 'Blink.ino',
  });

  const outside = formatActiveFile(fileUri('/other/notes.md'), '/repo');
  assert.deepEqual(outside, {
    uri: 'file:///other/notes.md',
    fsPath: '/other/notes.md',
    relPath: '/other/notes.md',
    name: 'notes.md',
  });

  assert.equal(formatActiveFile({ scheme: 'untitled', fsPath: 'Untitled-1' }, '/repo'), null);
});

test('resolveActiveFileUri returns null when no files are open or a non-file tab is active', () => {
  assert.equal(resolveActiveFileUri({ tabGroups: { activeTabGroup: { activeTab: undefined }, all: [{ activeTab: undefined }] } }), null);
  assert.equal(resolveActiveFileUri({ tabGroups: { activeTabGroup: { activeTab: { input: undefined } }, all: [{ activeTab: { input: undefined } }] } }), null);
  assert.equal(resolveActiveFileUri({ tabGroups: { activeTabGroup: { activeTab: { input: { uri: { scheme: 'untitled', fsPath: 'Untitled-1' } } } }, all: [] } }), null);
});

test('createActiveEditorTracker preserves last active file when focusing a popped-out Clanker chat tab', () => {
  const ino = fileUri('/repo/firmware/Blink/Blink.ino');
  const other = fileUri('/repo/README.md');
  const clankerTab = { input: { viewType: 'mainThreadWebview-aiChatPanel.chatWindow' } };
  assert.equal(isClankerWebviewTab(clankerTab), true);
  assert.equal(isClankerWebviewTab({ input: { uri: ino, viewType: 'aiChatPanel.custom' } }), false);

  const group1 = { activeTab: { input: { uri: ino } } };
  const group2 = { activeTab: { input: { uri: other } } };
  const groupChat = { activeTab: clankerTab };

  const win = {
    activeTextEditor: { document: { uri: ino } },
    tabGroups: { activeTabGroup: group1, all: [group1, group2, groupChat] },
  };
  const tracker = createActiveEditorTracker(win);
  assert.equal(tracker.forWorkspace('/repo')?.relPath, 'firmware/Blink/Blink.ino');

  // Focus moves to Clanker's popped-out chat tab: should keep recommending Blink.ino (the last focused open file).
  win.activeTextEditor = undefined;
  win.tabGroups.activeTabGroup = groupChat;
  assert.equal(tracker.forWorkspace('/repo')?.relPath, 'firmware/Blink/Blink.ino');

  // User closes Blink.ino in group1: falls back to the remaining visible open file (README.md).
  group1.activeTab = undefined;
  assert.equal(tracker.forWorkspace('/repo')?.relPath, 'README.md');

  // User closes README.md too: no open files remain -> null.
  group2.activeTab = undefined;
  assert.equal(tracker.forWorkspace('/repo'), null);
});

})();

// === Consolidated from bundled-voice-router.test.js ===
(() => {
// Installed packages bundle voice-router/lib inside the extension (scripts/install-extension.mjs,
// scripts/package-marketplace.mjs), so its imports must resolve without the sibling ai-chat-panel/ folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', '..', '..');

test('bundled voice-router/lib loads from the packaged extension layout', async () => {
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bundle-'));
  try {
    fs.cpSync(path.join(root, 'packages', 'voice-router', 'lib'), path.join(ext, 'voice-router', 'lib'), { recursive: true });
    fs.cpSync(path.join(root, 'extensions', 'chat', 'lib'), path.join(ext, 'lib'), { recursive: true });
    const groq = await import(pathToFileURL(path.join(ext, 'voice-router', 'lib', 'groq-client.mts')).href);
    assert.equal(typeof groq.transcribeAudio, 'function');
    const quota = await import(pathToFileURL(path.join(ext, 'voice-router', 'lib', 'quota-reader.mts')).href);
    assert.equal(typeof quota.readQuotas, 'function');
  } finally {
    fs.rmSync(ext, { recursive: true, force: true });
  }
});

})();

// === Consolidated from burn-rate.test.js ===
(() => {
const assert = require('node:assert/strict');
const test = require('node:test');
const { estimate, describe } = require('../webview-src/scripts/burn-rate.ts');
const now = Date.UTC(2026, 9, 1, 12);
const window = (remaining, elapsedMinutes = 10) => ({
  remaining, windowMinutes: 300, resetsAt: now / 1000 + (300 - elapsedMinutes) * 60,
});

test('projects exhaustion from ten minutes of consumption', () => {
  const burn = estimate(window(92), now);
  assert.equal(burn.perHour, 48);
  assert.equal(burn.minutesLeft, 115);
  assert.equal(burn.resetsFirst, false);
  assert.equal(describe(window(92), now), '≈ 1h 55m left · 48%/h');
});

test('reports when the allowance lasts until its reset', () => {
  assert.equal(describe(window(99), now), 'Lasts until reset · 6%/h');
  assert.equal(estimate(window(80, 60), now).resetsFirst, true, 'exhaustion exactly at reset');
});

test('waits for measurable consumption and discards expired or assumed windows', () => {
  for (const quota of [null, {}, window(100), window(90, 0), window(90, 0.5),
    window(90, 301), { ...window(90), resetsAt: null },
    { ...window(90), stale: true }, { ...window(90), assumedReset: true }]) {
    assert.equal(estimate(quota, now), null);
    assert.equal(describe(quota, now), 'Measuring burn rate…');
  }
  assert.equal(describe(window(0), now), 'Usage exhausted');
});

test('new reset windows immediately use their own pace', () => {
  assert.equal(estimate(window(50, 120), now).perHour, 25);
  assert.equal(estimate(window(95, 10), now).perHour, 30);
});

test('formats the time left for the rail chip', () => {
  const { duration } = require('../webview-src/scripts/burn-rate.ts');
  assert.deepEqual([0.2, 40, 95, 120, 3000].map(duration), ['1m', '40m', '1h 35m', '2h', '2d 2h']);
});

})();

// === Consolidated from cloud-warmup.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { defaults, plan, due, slots, estimate, credential, HOUR } = require('../lib/cloud-warmup-plan.ts');
const { execute, bucketStore, invoke } = require('../cloud-warmup/runner.ts');
const { CloudWarmup } = require('../lib/cloud-warmup.ts');

const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
function store(initial = {}) {
  const objects = new Map(Object.entries(initial).map(([k, v]) => [k, { value: clone(v), generation: '1' }]));
  return {
    async get(name) { return clone(objects.get(name) || { value: null, generation: '0' }); },
    async put(name, value, generation) {
      const old = objects.get(name) || { value: null, generation: '0' };
      if (generation != null && old.generation !== generation) { const error = Error('Generation conflict'); error.status = 412; throw error; }
      objects.set(name, { value: clone(value), generation: String(Number(old.generation) + 1) });
    },
  };
}
const monday = Date.parse('2026-10-19T06:00:00Z');
const config = () => ({ enabled: true, revision: 'a', expiresAt: monday + 30 * 24 * HOUR, schedule: { ...defaults(), timezone: 'UTC' }, providers: { codex: { model: 'gpt-mini' } } });
const token = { auth_mode: 'chatgpt', tokens: { access_token: 'test-access', refresh_token: 'test-refresh' } };

test('cloud object reads return an atomic generation and writes carry CAS preconditions', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, headers: { get: () => '42' }, json: async () => ({ status: 'ready' }) };
  };
  const s = bucketStore('private-bucket', async () => 'workload-token', fetchImpl);
  const record = await s.get('state/codex.json');
  assert.equal(record.generation, '42'); assert.equal(calls.length, 1);
  await s.put('state/codex.json', { status: 'starting' }, record.generation);
  assert.match(calls[1].url, /ifGenerationMatch=42/);
  assert.match(calls[1].url, /state%2Fcodex.json/);
  assert.equal(calls[1].options.headers.Authorization, 'Bearer workload-token');
  assert.equal(calls[1].options.body, '{"status":"starting"}');
});

test('a weekly calendar anchors the 9am example and rests overnight/weekends', () => {
  const p = plan({ ...defaults(), timezone: 'Europe/Berlin' });
  assert.deepEqual(slots(p, 1), [6, 11, 16]);
  assert.deepEqual(slots(p, 0), []);
  assert.equal(due(p, Date.parse('2026-10-19T04:00:00Z')), '2026-10-19/6');
  assert.equal(due(p, Date.parse('2026-10-19T19:00:00Z')), null);
  assert.equal(due(p, Date.parse('2026-10-19T04:16:00Z')), null, 'late delivery is not replayed');
  assert.equal(due(p, Date.parse('2026-10-18T04:00:00Z')), null);
  assert.equal(estimate(p, 2).callsPerWeek, 30);
  assert.ok(estimate(p, 2).cpuSeconds < 240000);
});

test('timezone decisions follow daylight saving without a drifting five-hour chain', () => {
  const p = plan({ ...defaults(), timezone: 'Europe/Berlin' });
  assert.equal(due(p, Date.parse('2026-10-23T04:00:00Z')), '2026-10-23/6');
  assert.equal(due(p, Date.parse('2026-10-26T05:00:00Z')), '2026-10-26/6');
  assert.equal(due(p, Date.parse('2026-10-26T04:00:00Z')), null);
});

test('invalid calendars and API-billed credentials fail closed', () => {
  assert.throws(() => plan({ ...defaults(), timezone: 'not/a/timezone' }), /timezone/);
  assert.throws(() => plan({ ...defaults(), leadHours: 5 }), /four/);
  assert.throws(() => plan({ ...defaults(), days: [] }), /seven/);
  const p = defaults(); p.days[1].start = 2;
  assert.throws(() => plan(p), /Overnight/);
  assert.throws(() => credential('codex', { auth_mode: 'apikey', OPENAI_API_KEY: 'secret' }), /subscription/);
  assert.throws(() => credential('claude', 'sk-ant-api03-secret'), /subscription/);
  assert.throws(() => credential('claude', 'sk-ant-oat01-test'), /subscription/);
});

test('cloud sends one prompt and duplicate executions never send it again', async () => {
  const s = store({ 'config.json': config(), 'auth/codex.json': token }); let calls = 0;
  const invokeCli = async () => { calls++; return { status: 'done' }; };
  await execute({ store: s, now: () => monday, invokeCli });
  await execute({ store: s, now: () => monday + 1000, invokeCli });
  assert.equal(calls, 1);
  assert.equal((await s.get('state/codex.json')).value.status, 'done');
  assert.equal((await s.get('state/codex.json')).value.next, monday + 5 * HOUR);
  assert.equal((await s.get('lease.json')).value.until, 0);
});

test('a reservation survives a lost response and prevents automatic request retries', async () => {
  const s = store({ 'config.json': config(), 'auth/codex.json': token }); let calls = 0;
  const invokeCli = async () => { calls++; throw Error('lost response'); };
  await execute({ store: s, now: () => monday, invokeCli });
  await execute({ store: s, now: () => monday + 1000, invokeCli });
  assert.equal(calls, 1);
  assert.equal((await s.get('state/codex.json')).value.status, 'failed');
});

test('concurrent duplicate deliveries are serialized by the generation lease', async () => {
  const s = store({ 'config.json': config(), 'auth/codex.json': token }); let calls = 0;
  const invokeCli = async () => { calls++; return { status: 'done' }; };
  await Promise.all([execute({ store: s, now: () => monday, invokeCli }), execute({ store: s, now: () => monday, invokeCli })]);
  assert.equal(calls, 1);
});

test('paused, expired, quiet-hour, and known active windows send no prompt', async () => {
  for (const patch of [{ enabled: false }, { expiresAt: monday - 1 }]) {
    await execute({ store: store({ 'config.json': { ...config(), ...patch } }), now: () => monday, invokeCli: () => assert.fail('no prompt') });
  }
  await execute({ store: store({ 'config.json': config() }), now: () => monday + HOUR, invokeCli: () => assert.fail('no prompt') });
  await execute({ store: store({ 'config.json': config(), 'state/codex.json': { next: monday + HOUR } }), now: () => monday, invokeCli: () => assert.fail('active window') });
});

test('missing credentials require reconnect and do not keep retrying', async () => {
  const s = store({ 'config.json': config() });
  await execute({ store: s, now: () => monday, invokeCli: () => assert.fail('no credentials') });
  assert.equal((await s.get('state/codex.json')).value.status, 'reconnect');
  await execute({ store: s, now: () => monday + 5 * HOUR, invokeCli: () => assert.fail('reconnect blocks subsequent slots') });
});

test('the kill switch is checked after obtaining the lease', async () => {
  const s = store({ 'config.json': config(), 'auth/codex.json': token });
  const get = s.get.bind(s); let reads = 0;
  s.get = async name => {
    const record = await get(name);
    if (name === 'config.json' && ++reads === 2) record.value.enabled = false;
    return record;
  };
  await execute({ store: s, now: () => monday, invokeCli: () => assert.fail('paused during dispatch') });
});

test('refreshed Codex credentials persist and concurrent reconnect wins', async () => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const auth = { auth_mode: 'chatgpt', tokens: { access_token: 'old', refresh_token: 'refresh' } };
  for (const reconnect of [false, true]) {
    const cfg = config(); cfg.providers = { codex: { model: 'test-model', effort: 'low' } };
    const s = store({ 'config.json': cfg, 'auth/codex.json': auth });
    await execute({ store: s, now: () => monday, invokeCli: async (_agent, _entry, home) => {
      await fs.writeFile(path.join(home, '.codex/auth.json'), JSON.stringify({ ...auth, tokens: { ...auth.tokens, access_token: 'rotated' } }));
      if (reconnect) await s.put('auth/codex.json', { ...auth, tokens: { ...auth.tokens, access_token: 'new-login' } });
      return { status: 'done' };
    } });
    assert.equal((await s.get('auth/codex.json')).value.tokens.access_token, reconnect ? 'new-login' : 'rotated');
  }
});

function host(saved = {}) {
  const notices = [], writes = [];
  const context = { globalState: { get: () => saved, update: async (_key, value) => writes.push(clone(value)) } };
  const vscode = { window: { showErrorMessage: text => notices.push(text), showWarningMessage: text => notices.push(text) } };
  const h = new CloudWarmup({ context, vscode, models: () => [], locate: () => '', enabledAgents: () => [], subscription: () => false, readQuotas: async () => ({}) });
  return { h, notices, writes };
}

test('opt-in defaults off and unprovisioned opt-in creates no cloud resources', async () => {
  const { h } = host();
  h.gcloud = () => assert.fail('no cloud calls');
  assert.equal(h.snapshot().enabled, false);
  assert.equal(h.owns('codex'), false);
  await h.handle({ action: 'enable', enabled: true });
  assert.equal(h.snapshot().enabled, true);
  assert.equal(h.owns('codex'), false);
});

test('pausing writes the cloud kill switch before stopping the timer', async () => {
  const { h } = host({ enabled: true, deployed: true, provisioned: true, project: 'test-project', expiresAt: Date.now() + HOUR, providers: { codex: {} } });
  const steps = [];
  h.config = async enabled => steps.push(['config', enabled]);
  h.gcloud = async args => steps.push(['gcloud', ...args.slice(0, 3)]);
  assert.equal(h.owns('codex'), true);
  await h.handle({ action: 'enable', enabled: false });
  assert.deepEqual(steps[0], ['config', false]);
  assert.deepEqual(steps[1], ['gcloud', 'scheduler', 'jobs', 'pause']);
  assert.equal(h.owns('codex'), false);
});

test('a failed pause does not falsely report cloud disabled', async () => {
  const { h, notices } = host({ enabled: true, provisioned: true });
  h.config = async () => { throw Error('offline'); };
  await h.handle({ action: 'enable', enabled: false });
  assert.equal(h.snapshot().enabled, true);
  assert.match(h.snapshot().status, /offline/);
  assert.equal(notices.length, 1);
});

test('re-enabling resumes the timer and does not extend expiry', async () => {
  const expiresAt = Date.now() + HOUR;
  const { h } = host({ enabled: false, deployed: true, project: 'test-project', expiresAt });
  const steps = []; h.config = async value => steps.push(value); h.gcloud = async args => steps.push(args[2]);
  await h.handle({ action: 'enable', enabled: true });
  assert.deepEqual(steps, [true, 'resume']);
  assert.equal(h.saved.expiresAt, expiresAt);
});

test('failed removals retain resource identities for cleanup; absent resources are idempotent', async () => {
  const saved = { enabled: true, deployed: true, provisioned: true, project: 'test-project', bucket: 'test-bucket' };
  const { h } = host(saved); h.config = async () => {};
  h.gcloud = async () => { throw Error('permission denied'); };
  await h.handle({ action: 'remove' });
  assert.equal(h.saved.bucket, 'test-bucket');
  assert.equal(h.saved.enabled, false);
  h.gcloud = async () => { const e = Error('gone'); e.notFound = true; throw e; };
  await h.handle({ action: 'remove' });
  assert.equal(h.saved.deployed, false);
  assert.equal(h.saved.bucket, null);
});

test('deployment builds only the runner sources and never runs a model prompt', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const { h } = host({ enabled: true, project: 'test-project', schedule: { ...defaults(), timezone: 'UTC' } });
  h.models = () => [{ agent: 'claude', model: 'claude-haiku', label: 'Haiku' }, { agent: 'codex', model: 'gpt-mini', label: 'Mini' }];
  h.enabledAgents = () => ['claude', 'codex', 'gemini', 'extra-provider'];
  h.subscription = () => true;
  h.vscode.window.showWarningMessage = async () => 'Deploy to my Google Cloud project';
  h.fetchImpl = async () => ({ ok: true, json: async () => ({ version: '1.2.3' }) });
  const commands = [], uploaded = [], s = store();
  h.store = () => s;
  h.gcloud = async args => {
    commands.push(args);
    if (args[0] === 'projects') return JSON.stringify({ projectNumber: '123456' });
    if (args[0] === 'builds') {
      const dir = args[2];
      const files = fs.readdirSync(dir).sort();
      assert.deepEqual(files, ['Dockerfile', 'build.json', 'cloud-warmup-plan.ts', 'runner.ts']);
      const build = JSON.parse(fs.readFileSync(path.join(dir, 'build.json'), 'utf8'));
      assert.equal(build.options.logging, 'GCS_ONLY');
      assert.ok(args.some(a => a.startsWith('--service-account=')));
      assert.ok(args.some(a => a.includes('/source')));
      uploaded.push(dir);
    }
    return '{}';
  };
  await h.handle({ action: 'deploy' });
  assert.equal(h.saved.deployed, true);
  assert.deepEqual(Object.keys(h.saved.providers).sort(), ['codex']);
  assert.equal((await s.get('config.json')).value.enabled, true);
  assert.equal(commands.some(a => a.includes('--execute-now') || a.includes('execute')), false);
  const run = commands.find(a => a[0] === 'run' && a.includes('deploy'));
  assert.ok(run.includes('--max-retries=0')); assert.ok(run.includes('--tasks=1'));
  assert.equal(uploaded.every(dir => !fs.existsSync(dir)), true, 'build scratch removed');
  assert.equal(h.saved.auth, undefined, 'no desktop credentials uploaded');
});

test('declining deployment creates no resources and a failed deployment keeps cleanup information', async () => {
  const { h } = host({ enabled: true, project: 'test-project' });
  h.models = () => [{ agent: 'codex', model: 'gpt-mini' }]; h.enabledAgents = () => ['codex']; h.subscription = () => true;
  h.vscode.window.showWarningMessage = async () => undefined;
  h.gcloud = () => assert.fail('declined deploy cannot create resources');
  await h.handle({ action: 'deploy' });
  assert.equal(h.saved.provisioned, undefined);
  h.vscode.window.showWarningMessage = async () => 'Deploy to my Google Cloud project';
  h.gcloud = async args => {
    if (args[0] === 'projects') return JSON.stringify({ projectNumber: '123' });
    if (args[0] === 'iam') throw Error('organization policy');
    return '{}';
  };
  await h.handle({ action: 'deploy' });
  assert.equal(h.saved.provisioned, true);
  assert.equal(h.saved.deployed, undefined);
  assert.equal(h.saved.bucket, 'test-project-clanker-123');
  assert.match(h.status, /organization policy/);
});

test('a timezone change updates the timer, and a cloud refresh adopts the saved remote calendar', async () => {
  const { h } = host({ enabled: true, deployed: true, project: 'test-project' });
  const steps = [];
  h.gcloud = async args => steps.push(args);
  h.config = async () => steps.push('config');
  const next = { ...defaults(), timezone: 'Asia/Kathmandu' };
  await h.handle({ action: 'save', schedule: next });
  assert.ok(steps[0].includes('--time-zone=Asia/Kathmandu'));
  assert.equal(steps[1], 'config');
  const remote = config(); remote.schedule.timezone = 'America/New_York'; remote.expiresAt = Date.now() + 30 * 24 * HOUR; // the status line compares with the real clock, so a fixed date would expire
  h.store = () => store({ 'config.json': remote });
  h.api = async () => ({ state: 'PAUSED' });
  await h.handle({ action: 'refresh' });
  assert.equal(h.snapshot().schedule.timezone, 'America/New_York');
  assert.match(h.snapshot().status, /timer is paused/);
});

test('partial removal remains retryable after the runtime bucket was already deleted', async () => {
  const { h } = host({ provisioned: true, deployed: true, enabled: true, project: 'test-project', bucket: 'test-bucket' });
  h.config = async () => { const e = Error('missing bucket'); e.status = 404; throw e; };
  let deletions = 0; h.gcloud = async () => { deletions++; };
  await h.handle({ action: 'remove' });
  assert.ok(deletions > 0); assert.equal(h.saved.provisioned, false);
});

test('cloud invocation isolates its environment and requires a completed answer', async () => {
  const { EventEmitter } = require('node:events');
  const fakeSpawn = (events, code = 0, check = () => {}) => (binary, args, options) => {
    check(binary, args, options);
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = new EventEmitter(); child.stdin.end = prompt => {
      assert.equal(prompt, 'respond with 1\n');
      process.nextTick(() => { child.stdout.emit('data', events.map(JSON.stringify).join('\n')); child.emit('close', code); });
    };
    child.kill = () => {};
    return child;
  };
  const done = [{ type: 'item.completed', item: { type: 'agent_message', text: '1' } }, { type: 'turn.completed' }];
  const result = await invoke('codex', { model: 'gpt-mini', effort: 'low' }, 'temporary-home', {}, fakeSpawn(done, 0, (binary, args, { env, cwd }) => {
    assert.equal(binary, 'codex'); assert.equal(cwd, 'temporary-home');
    assert.ok(args.includes('features.shell_tool=false')); assert.ok(args.includes('web_search="disabled"'));
    assert.equal(env.OPENAI_API_KEY, undefined); assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
    assert.equal(env.HOME, 'temporary-home');
  }));
  assert.equal(result.status, 'done');
  assert.equal((await invoke('codex', { model: 'gpt-mini' }, 'tmp', {}, fakeSpawn([{ type: 'turn.completed' }]))).status, 'failed');
});

test('Google connection uses official sign-in, selects a billing-enabled project, and saves the account', async () => {
  const { h } = host();
  const commands = [];
  h.gcloud = async args => {
    commands.push(args);
    if (args[0] === 'config') return 'person@example.com';
    if (args[0] === 'projects') return JSON.stringify([{ projectId: 'test-project', name: 'Personal test' }]);
    return '';
  };
  h.api = async () => ({ billingEnabled: true });
  h.vscode.window.showQuickPick = async entries => entries[0];
  await h.handle({ action: 'connect' });
  assert.deepEqual(commands[0], ['auth', 'login', '--quiet']);
  assert.equal(h.saved.project, 'test-project'); assert.equal(h.saved.account, 'person@example.com');
  assert.equal(h.saved.provisioned, undefined); assert.equal(h.connecting, false);
});

test('legacy Claude deployments remain removable and cannot reconnect or renew', async () => {
  const { h } = host({ enabled: false, deployed: true, provisioned: true, project: 'test-project', providers: { claude: {} } });
  h.store = () => assert.fail('must not write or read credentials');
  assert.equal(h.owns('claude'), false);
  await assert.rejects(h.authenticate('claude'), /supported subscription/);
  await h.handle({ action: 'renew' });
  assert.match(h.status, /Remove the legacy Claude/);
  const legacy = store({ 'config.json': { ...config(), providers: { claude: { model: 'haiku' } } } });
  await execute({ store: legacy, now: () => monday, invokeCli: () => assert.fail('legacy Claude must not run') });
});

})();

// === Consolidated from composer-layout.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeComposerLayout, togglePin, pinnedSkills, reconcileSkillPins, DEFAULT_PINS } = require('../lib/composer-layout.ts');
const { discoverSkills } = require('../lib/skills-catalog.ts');

test('a first layout is the default bar plus the old + menu favorites', () => {
  assert.deepEqual(normalizeComposerLayout(null, { favorites: ['ponytail'] }), { pins: [...DEFAULT_PINS, 'skill:ponytail'], pinsRight: ['mic'], showSkillNames: true });
});

test('a stored layout keeps its order, drops unknown ids and duplicates, and ignores favorites', () => {
  const layout = normalizeComposerLayout({ pins: ['mic', 'bogus', 'skill:a', 'mic', 'skill:has space', 'perm'], showSkillNames: true }, { favorites: ['b'] });
  assert.deepEqual(layout, { pins: ['skill:a', 'perm'], pinsRight: ['mic'], showSkillNames: true }, 'an old layout moves dictate next to send');
  assert.deepEqual(normalizeComposerLayout({ pins: ['mic', 'model'], pinsRight: ['model', 'perm'] }), { pins: ['mic'], pinsRight: ['model', 'perm'], showSkillNames: true }, 'two ends, no item on both');
  assert.deepEqual(normalizeComposerLayout({ pins: [] }).pins, [], 'an empty bar is a valid choice');
});

test('togglePin appends, removes, honours an explicit state and refuses unknown ids', () => {
  let layout = normalizeComposerLayout({ pins: ['model'], pinsRight: ['mic'] });
  assert.deepEqual(togglePin(layout, 'mic', true), layout, 'pinning a pinned item keeps its end');
  assert.deepEqual(togglePin(layout, 'mic').pinsRight, []);
  layout = togglePin(layout, 'skill:x');
  assert.deepEqual(layout.pins, ['model', 'skill:x']);
  assert.deepEqual(togglePin(layout, 'skill:x', true).pins, ['model', 'skill:x']);
  assert.deepEqual(togglePin(layout, 'model').pins, ['skill:x']);
  assert.equal(togglePin(layout, 'nope'), layout);
  assert.deepEqual(pinnedSkills(layout), ['x']);
});

test('reconcileSkillPins drops deleted/unknown skills from both ends of the bar', () => {
  const layout = normalizeComposerLayout({
    pins: ['model', 'skill:ship-check', 'skill:web-frontend-design', 'skill:council'],
    pinsRight: ['skill:gone-skill', 'mic'],
    showSkillNames: false,
  });
  const skills = [
    { name: 'ship-check', file: '/tmp/skills/ship-check/SKILL.md', origin: 'user' },
    { name: 'council', file: '/tmp/skills/council/SKILL.md', origin: 'user' },
  ];
  const res = reconcileSkillPins({ layout, skills });
  assert.equal(res.layoutChanged, true);
  assert.deepEqual(res.layout, {
    pins: ['model', 'skill:ship-check', 'skill:council'],
    pinsRight: ['mic'],
    showSkillNames: false,
  });
  assert.deepEqual(res.renames, {});
});

test('reconcileSkillPins follows a real folder rename (mv) through symlinks and migrates custom icons', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-pin-rename-'));
  try {
    const home = path.join(tmp, 'home');
    const source = path.join(tmp, 'synced');
    const empty = path.join(tmp, 'empty');
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.mkdirSync(path.join(source, 'web-frontend-design'), { recursive: true });
    fs.writeFileSync(path.join(source, 'web-frontend-design', 'SKILL.md'), '---\nname: web-frontend-design\ndescription: Old\n---\n', 'utf8');
    fs.mkdirSync(path.join(source, 'ship-check'), { recursive: true });
    fs.writeFileSync(path.join(source, 'ship-check', 'SKILL.md'), '---\nname: ship-check\ndescription: Check\n---\n', 'utf8');
    fs.symlinkSync(path.join(source, 'web-frontend-design'), path.join(agentsDir, 'web-frontend-design'), 'dir');
    fs.symlinkSync(path.join(source, 'ship-check'), path.join(agentsDir, 'ship-check'), 'dir');

    const initialCatalog = discoverSkills({ home, env: {}, bundledDir: empty });
    const initialLayout = normalizeComposerLayout({ pins: ['model', 'skill:web-frontend-design', 'skill:ship-check'], pinsRight: ['mic'] });
    const initialPrefs = { favorites: [], icons: { 'web-frontend-design': { kind: 'preset', id: 'design' } } };
    const snap = reconcileSkillPins({ layout: initialLayout, skills: initialCatalog.skills, pinMeta: {}, skillPrefs: initialPrefs });
    assert.equal(snap.layoutChanged, false);
    assert.ok(snap.pinMeta['web-frontend-design'].dirId, 'recorded filesystem identity');

    // Rename the real folder and update the symlink and frontmatter name.
    fs.renameSync(path.join(source, 'web-frontend-design'), path.join(source, '2d-visual-design'));
    fs.unlinkSync(path.join(agentsDir, 'web-frontend-design'));
    fs.symlinkSync(path.join(source, '2d-visual-design'), path.join(agentsDir, '2d-visual-design'), 'dir');
    fs.writeFileSync(path.join(source, '2d-visual-design', 'SKILL.md'), '---\nname: 2d-visual-design\ndescription: New\n---\n', 'utf8');

    const renamedCatalog = discoverSkills({ home, env: {}, bundledDir: empty });
    const after = reconcileSkillPins({
      layout: snap.layout,
      skills: renamedCatalog.skills,
      pinMeta: snap.pinMeta,
      skillPrefs: initialPrefs,
    });
    assert.equal(after.layoutChanged, true);
    assert.deepEqual(after.layout.pins, ['model', 'skill:2d-visual-design', 'skill:ship-check'], 'new skill appears in the exact same slot');
    assert.deepEqual(after.renames, { 'web-frontend-design': '2d-visual-design' });
    assert.equal(after.skillPrefsChanged, true);
    assert.deepEqual(after.skillPrefs.icons, { '2d-visual-design': { kind: 'preset', id: 'design' } });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('reconcileSkillPins matches in-place frontmatter rename, explicit replaces, unique origin URL, and avoids duplicates', () => {
  const layout = normalizeComposerLayout({
    pins: ['model', 'skill:old-path', 'skill:old-alias', 'skill:old-origin', 'skill:stale-dup', 'skill:already-pinned'],
    pinsRight: ['mic'],
  });
  const pinMeta = {
    'old-path': { file: '/s/folder/SKILL.md', realFile: '/s/folder/SKILL.md', realDir: '/s/folder', dirId: '', fileId: '', authorUrl: '', origin: 'user', workspaceDir: '' },
    'old-origin': { file: '/s/a/SKILL.md', realFile: '/s/a/SKILL.md', realDir: '/s/a', dirId: '', fileId: '', authorUrl: 'https://example.com/origin/SKILL.md', origin: 'user', workspaceDir: '' },
    'stale-dup': { file: '/s/dup/SKILL.md', realFile: '/s/dup/SKILL.md', realDir: '/s/dup', dirId: '', fileId: '', authorUrl: 'https://example.com/dup/SKILL.md', origin: 'user', workspaceDir: '' },
  };
  const skills = [
    { name: 'new-path', file: '/s/folder/SKILL.md', origin: 'user' },
    { name: 'new-alias', file: '/s/b/SKILL.md', origin: 'user', replaces: ['old-alias'] },
    { name: 'new-origin', file: '/s/c/SKILL.md', origin: 'user', authorUrl: 'https://example.com/origin/SKILL.md' },
    { name: 'already-pinned', file: '/s/d/SKILL.md', origin: 'user', authorUrl: 'https://example.com/dup/SKILL.md' },
  ];
  const res = reconcileSkillPins({ layout, skills, pinMeta });
  assert.deepEqual(res.layout.pins, ['model', 'skill:new-path', 'skill:new-alias', 'skill:new-origin', 'skill:already-pinned']);
  assert.deepEqual(res.renames, {
    'old-path': 'new-path',
    'old-alias': 'new-alias',
    'old-origin': 'new-origin',
    'stale-dup': 'already-pinned',
  });
});

test('reconcileSkillPins keeps a workspace skill when viewing another workspace if its file still exists', () => {
  const layout = normalizeComposerLayout({ pins: ['model', 'skill:proj-a-skill', 'skill:deleted-ws-skill'], pinsRight: ['mic'] });
  const pinMeta = {
    'proj-a-skill': { file: '/work/a/.agents/skills/proj-a-skill/SKILL.md', origin: 'workspace', workspaceDir: '/work/a' },
    'deleted-ws-skill': { file: '/work/a/.agents/skills/deleted-ws-skill/SKILL.md', origin: 'workspace', workspaceDir: '/work/a' },
  };
  const res = reconcileSkillPins({
    layout,
    skills: [],
    pinMeta,
    workspaceDir: '/work/b',
    fileExists: (p) => p === '/work/a/.agents/skills/proj-a-skill/SKILL.md',
  });
  assert.deepEqual(res.layout.pins, ['model', 'skill:proj-a-skill']);
});

})();

// === Consolidated from composer-mentions.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CM = require('../webview-src/scripts/composer-mentions.ts');
const { GithubRefService, parseGitHubUrl } = require('../lib/github-refs.ts');
const contacts = require('../lib/contacts.ts');
const { scrubWithStats } = require('../lib/share-redact.ts');
const { buildShare, buildPostTurnPreview } = require('../lib/chat-share.ts');
const voiceDictionary = require('../lib/voice-dictionary.ts');
const { CtlSocketServer, WORKER_FORBIDDEN_OPS } = require('../lib/ctl-socket.ts');

const SAMPLE_MODELS = [
  { id: 'claude-opus-5-5-high', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus 5.5 High' },
  { id: 'gpt-6.2-sol-high', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', label: 'GPT 6.2 Sol High' },
  { id: 'gemini:gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon', effort: 'high', label: 'Gemini 4 Neon High' },
];

test('Slice 1: isPathWord blocks Unix/file paths while allowing real slash commands', () => {
  assert.equal(CM.isPathWord('/home/user/dev'), true);
  assert.equal(CM.isPathWord('/src/app.ts'), true);
  assert.equal(CM.isPathWord('/README.md'), true);
  assert.equal(CM.isPathWord('/../secret'), true);
  assert.equal(CM.isPathWord('/plan'), false);
  assert.equal(CM.isPathWord('/worktree'), false);
  assert.equal(CM.isPathWord('/'), false);
});

test('@sonnet offers the same model from every provider, not only the first five efforts', () => {
  const efforts = ['Low', 'Medium', 'High', 'Xhigh', 'Max'];
  const models = [
    ...efforts.map((e) => ({ id: `claude-sonnet-5-5-${e.toLowerCase()}`, agent: 'claude', model: 'claude-sonnet-5-5', effort: e.toLowerCase(), label: `Claude Sonnet ${e}` })),
    ...['Low', 'Medium', 'High'].map((e) => ({ id: `gemini:claude-sonnet-5-5-${e.toLowerCase()}`, agent: 'gemini', model: `claude-sonnet-5-5-${e.toLowerCase()}`, effort: null, label: `Claude Sonnet 5.5 ${e}` })),
    { id: 'gpt-6.2-sol-high', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', label: 'GPT 6.2 Sol High' },
  ];
  const hits = CM.matchModels('sonne', models);
  assert.equal(hits.length, 8);
  assert.equal(hits.slice(0, 5).every((m) => m.agent === 'claude'), true, 'the old slice(0, 5) saw only Claude Code');
  const shown = CM.limitModelMatches(hits);
  assert.deepEqual([...new Set(shown.map((m) => m.agent))].sort(), ['claude', 'gemini']);
  assert.equal(shown.length, 8);
  // One provider with many hits cannot crowd the others out, and the whole list stays bounded.
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, agent: 'claude' })).concat([{ id: 'b0', agent: 'gemini' }]);
  const capped = CM.limitModelMatches(many);
  assert.equal(capped.filter((m) => m.agent === 'claude').length, 5);
  assert.equal(capped.some((m) => m.agent === 'gemini'), true);
  assert.ok(CM.limitModelMatches(Array.from({ length: 40 }, (_, i) => ({ id: String(i), agent: `p${i}` }))).length <= 12);
  // The two providers keep distinct tokens, so a typed or picked @mention resolves to the provider you meant.
  assert.notEqual(CM.modelTokenFor(models[2]), CM.modelTokenFor(models[7]));
});

test('Slice 1: MentionStore tracks typed spans across edits and atomic Backspace', () => {
  const store = CM.createMentionStore();
  store.add({ kind: 'file', token: '@src/app.js', label: 'app.js', meta: { path: 'src/app.js' } });
  store.add({ kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } });
  const text = 'Check @src/app.js with @Claude-Opus-5.5-High and #142 plus @selection';
  const synced = store.syncWithText(text);
  assert.equal(synced.entities.length, 2);
  assert.deepEqual(synced.spans.map((s) => [s.kind, s.token]), [
    ['file', '@src/app.js'],
    ['model', '@Claude-Opus-5.5-High'],
    ['pr', '#142'],
    ['context', '@selection'],
  ]);
  const bs = store.entityBeforeCaret('Check @src/app.js ', 'Check @src/app.js '.length);
  assert.equal(bs.span.token, '@src/app.js');
  assert.equal(bs.start, 6);
});

test('A dollar amount is never a skill: `$` opens no picker and draws no pill', () => {
  const text = 'Raise $1M at a $12m cap';
  assert.equal(CM.triggerAtCaret(text, 'Raise $1M'.length), null);
  assert.equal(CM.triggerAtCaret('$ponytail', 9), null);
  assert.deepEqual(CM.createMentionStore().syncWithText(text).spans, []);
});

test('Slice 1: buildMentionDirectives compiles single @model, multi-model fan-out, and @council', () => {
  const single = CM.buildMentionDirectives({
    text: 'Ask @Claude-Opus-5.5-High about the architecture',
    entities: [{ kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } }],
    models: SAMPLE_MODELS,
  });
  assert.match(single, /MODEL CONSULTATION DIRECTIVE/);
  assert.match(single, /claude:claude-opus-5-5/);

  const multi = CM.buildMentionDirectives({
    text: 'Compare @Claude-Opus-5.5-High and @GPT-6.2-Sol-High',
    entities: [
      { kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } },
      { kind: 'model', token: '@GPT-6.2-Sol-High', label: 'GPT 6.2 Sol High', meta: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' } },
    ],
    models: SAMPLE_MODELS,
  });
  assert.match(multi, /PARALLEL MODEL DELEGATION DIRECTIVE/);

  const council = CM.buildMentionDirectives({ text: 'Run @council on this design', entities: [], models: SAMPLE_MODELS });
  assert.match(council, /MULTI-MODEL COUNCIL DIRECTIVE/);
  assert.match(council, /Claude, Codex, and Gemini defaults/);
  assert.doesNotMatch(council, /selected these council seats/);

  const override = CM.buildMentionDirectives({
    text: 'use skill council\n\nReview this with @Claude-Opus-5.5-High and @GPT-6.2-Sol-High',
    entities: [{ kind: 'model', token: '@Claude-Opus-5.5-High', label: 'Claude Opus 5.5 High', meta: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' } }],
    models: SAMPLE_MODELS,
  });
  assert.match(override, /selected these council seats: .*claude:claude-opus-5-5.*codex:gpt-6.2-sol/);
  assert.match(override, /Use only that roster/);
  assert.doesNotMatch(override, /PARALLEL MODEL DELEGATION DIRECTIVE/);

  const oneSeat = CM.buildMentionDirectives({
    text: '@council with @Claude-Opus-5.5-High', entities: [], models: SAMPLE_MODELS,
  });
  assert.match(oneSeat, /selected these council seats: "claude:claude-opus-5-5"/);
});

test('Slice 2: GithubRefService supports gh lookup, SWR disk cache, offline local git fallback, and PR inspect', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gh-refs-'));
  try {
    const cacheFile = path.join(tmp, 'github-refs-cache.json');
    let offline = false;
    const fakeExec = async (cmd, args) => {
      if (cmd === 'gh') {
        if (offline) throw new Error('network unreachable');
        if (args[0] === 'pr' && args[1] === 'list') {
          return JSON.stringify([{ number: 142, title: 'Add typed mentions', state: 'OPEN', author: { login: 'dev' }, headRefName: 'feat/mentions', baseRefName: 'main', additions: 420, deletions: 30, changedFiles: 6, url: 'https://github.com/acme/repo/pull/142' }]);
        }
        if (args[0] === 'issue' && args[1] === 'list') {
          return JSON.stringify([{ number: 88, title: 'Slash menu hijacks paths', state: 'OPEN', author: { login: 'sam' }, url: 'https://github.com/acme/repo/issues/88' }]);
        }
        if (args[0] === 'pr' && args[1] === 'view') {
          return JSON.stringify({ number: 142, title: 'Add typed mentions', state: 'OPEN', author: { login: 'dev' }, headRefName: 'feat/mentions', baseRefName: 'main', body: 'Implements Slices 1-4.', files: [{ path: 'main.js', additions: 120, deletions: 10 }], url: 'https://github.com/acme/repo/pull/142' });
        }
        if (args[0] === 'pr' && args[1] === 'diff') {
          return '--- a/main.js\n+++ b/main.js\n@@ -1,2 +1,3 @@\n+const mentions = true;\n';
        }
      }
      if (cmd === 'git' && args[0] === 'for-each-ref') return 'main\tabc1234\tInitial commit\n';
      if (cmd === 'git' && args[0] === 'log') return 'abc1234\tInitial commit\tAlex\t2026-12-08T10:00:00Z\n';
      return '';
    };

    const svc = new GithubRefService({ cacheFile, exec: fakeExec });
    const first = await svc.query(tmp, '');
    assert.equal(first.offline, false);
    assert.equal(first.items.some((i) => i.kind === 'pr' && i.number === 142), true);
    assert.equal(first.items.some((i) => i.kind === 'issue' && i.number === 88), true);
    assert.equal(first.items.some((i) => i.kind === 'branch' && i.label === 'main'), true);

    const detail = await svc.inspect(tmp, { kind: 'pr', number: 142 });
    assert.equal(detail.number, 142);
    assert.match(detail.diff, /\+const mentions = true;/);

    // Offline reload from disk cache + local git fallback
    offline = true;
    const svc2 = new GithubRefService({ cacheFile, exec: fakeExec });
    const cached = await svc2.query(tmp, '142');
    assert.equal(cached.items[0].number, 142);
    const offlineDetail = await svc2.inspect(tmp, { kind: 'pr', number: 142 });
    assert.equal(offlineDetail.stale, true);
    assert.match(offlineDetail.diff, /mentions/);

    assert.deepEqual(parseGitHubUrl('https://github.com/acme/repo/pull/142/files'), {
      kind: 'pr', owner: 'acme', repo: 'repo', number: 142, url: 'https://github.com/acme/repo/pull/142',
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Slice 3: voice "add ..." resolver, voiceDictionary.seedEntityTerms, and ctl-socket agent.delegate guard', async () => {
  const cands = CM.extractVoiceMentionCandidates(
    'Please add style.css and add Claude Opus 5.5 and share with add Sam',
    {
      files: ['ai-chat-panel/media/style.css'],
      models: SAMPLE_MODELS,
      contacts: [{ handle: 'Sam', name: 'Sam' }],
      skills: [{ name: 'council' }],
      worktrees: [{ branch: 'feat/voice', path: '/tmp/wt' }],
    },
  );
  assert.deepEqual(cands.map((c) => [c.kind, c.token]), [
    ['file', '@ai-chat-panel/media/style.css'],
    ['model', '@Claude-Opus-5.5-High'],
    ['person', '@Sam'],
  ]);

  const seeded = voiceDictionary.seedEntityTerms(['Clanker'], {
    models: SAMPLE_MODELS,
    contacts: [{ handle: 'Sam', name: 'Sam' }],
  });
  assert.equal(seeded.includes('Sam'), true);
  assert.equal(seeded.includes('Claude Opus 5.5 High'), true);

  assert.equal(WORKER_FORBIDDEN_OPS.has('agent.delegate'), true);
  const srv = new CtlSocketServer({ handler: async (op, params) => ({ op, to: params.to }) });
  const workerTok = srv.issueTurnToken({ chatId: 'c1', isWorker: true });
  const parentTok = srv.issueTurnToken({ chatId: 'c1', isWorker: false });
  const blocked = await srv.dispatchRequest({ token: workerTok.token, op: 'agent.delegate', params: { to: 'claude', prompt: 'hi' } });
  assert.equal(blocked.ok, false);
  const allowed = await srv.dispatchRequest({ token: parentTok.token, op: 'agent.delegate', params: { to: 'claude', prompt: 'hi' } });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.result.op, 'agent.delegate');
  srv.close();
});

test('Slice 4: contacts registry, share-with detector, extra redaction rules, and replyOnly share', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-contacts-'));
  try {
    const file = path.join(tmp, 'contacts.json');
    contacts.add(file, { handle: 'Sam', name: 'Sam M.', email: 'sam@example.org' });
    assert.equal(contacts.list(file).length, 1);
    assert.equal(contacts.findByHandle(file, '@sam')?.name, 'Sam M.');

    const intent = CM.detectShareDirective('Analyze this diff and share with @Sam', contacts.list(file));
    assert.equal(intent.handle, 'Sam');
    assert.equal(intent.contact.name, 'Sam M.');
    assert.equal(intent.autoSend, false);

    // Natural-language handoff: DOTS auto-sends by default; human contacts stay confirm-first.
    const allContacts = [
      ...contacts.list(file),
      { id: 'dot-1', handle: 'Research-Dot', name: 'Research Dot', kind: 'agent', vendor: 'openai-dots' },
      { id: 'jonas-1', handle: 'Jonas', name: 'Jonas', kind: 'person', email: 'jonas@example.com' },
    ];
    const dotAsk = CM.detectShareDirective("Refactor this and when you're done, ask DOTS about it.", allContacts);
    assert.equal(dotAsk.contact.kind, 'agent');
    assert.equal(dotAsk.name, 'Research Dot');
    assert.equal(dotAsk.mode, 'ask');
    assert.equal(dotAsk.autoSend, true);

    const jonasSend = CM.detectShareDirective('When the pull request is done, send a message to Jonas via ClankerController.', allContacts);
    assert.equal(jonasSend.contact.name, 'Jonas');
    assert.equal(jonasSend.kind, 'person');
    assert.equal(jonasSend.mode, 'send');
    assert.equal(jonasSend.autoSend, false);

    assert.equal(CM.detectShareDirective('```js\n// ask DOTS about it\n```', allContacts), null);
    assert.equal(CM.detectShareDirective('Can you ask dot notation how this works?', allContacts), null);

    const scrubbed = scrubWithStats(
      'Host 192.168.1.42 file:///home/user/secret.txt https://hooks.slack.com/services/T000/B000/XXXX ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKeyDataHere1234567890 user@host',
      { extraRules: true },
    );
    assert.equal(scrubbed.text.includes('192.168.1.42'), false);
    assert.equal(scrubbed.text.includes('hooks.slack.com'), false);
    assert.equal(scrubbed.text.includes('ssh-ed25519'), false);
    assert.equal(scrubbed.text.includes('file:///home'), false);
    assert.ok(scrubbed.total >= 4);

    const chat = {
      title: 'Test Share',
      messages: [
        { role: 'user', text: 'Private prompt with 10.0.0.5' },
        { role: 'assistant', text: 'Clean answer referencing /work/repo/file.js and 192.168.0.10' },
      ],
    };
    const { bundle } = await buildShare(chat, [0], { replyOnly: true, extraRules: true }, { workspaceDir: '/work/repo' });
    assert.equal(bundle.turns[0][0].text, 'Shared reply');
    assert.match(bundle.turns[0][1].text, /\[workspace\]\/file\.js/);
    assert.match(bundle.turns[0][1].text, /\[lan-ip\]/);

    const prev = buildPostTurnPreview('Answer at /work/repo/a.js with 10.1.2.3', { workspaceDir: '/work/repo' });
    assert.match(prev.text, /\[workspace\]\/a\.js/);
    assert.match(prev.text, /\[lan-ip\]/);
    assert.ok(prev.total >= 2);

    assert.equal(contacts.remove(file, 'Sam'), true);
    assert.equal(contacts.list(file).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

})();

// === Consolidated from context-reset.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
require('./model-fixture.ts').seedModels();
const { StreamEngine, normalizeEvent } = require('../lib/stream-engine.ts');
const { describeContextReset, isContextDrop } = require('../lib/context-reset.ts');

test("Claude's own compaction is announced with its size, not as a plain notice", () => {
  const raw = { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 962000 } };
  assert.deepEqual(normalizeEvent(raw, 'claude'), { type: 'context_reset', kind: 'native', agent: 'claude', trigger: 'auto', preTokens: 962000 });
  assert.equal(normalizeEvent({ type: 'system', subtype: 'compact_boundary' }, 'claude').trigger, 'auto');
  assert.match(describeContextReset(normalizeEvent(raw, 'claude')).detail, /962k tokens/);
});

test('every reset the user did not ask for has words; their own choices have none', () => {
  const session = (reason) => describeContextReset({ kind: 'session', agent: 'claude', reason, tokens: 850000, limit: 1000000 });
  assert.match(session('target context threshold').detail, /85% of Claude's window \(850k of 1\.0M\)/);
  assert.match(session('provider changed').detail, /changed vendor/);
  assert.match(session('unrelated task').detail, /unrelated/);
  assert.equal(session('user requested'), null);
  assert.equal(session('always new'), null);
  assert.equal(describeContextReset({ kind: 'resume', agent: 'codex' }).title, 'New session · context reset');
  assert.match(describeContextReset({ kind: 'drop', agent: 'gemini', before: 420000, after: 90000 }).detail, /90k tokens, down from 420k/);
  assert.equal(describeContextReset({ kind: 'nonsense' }), null);
});

test('only a sharp fall of a large context counts as a drop', () => {
  assert.equal(isContextDrop(400000, 120000), true);
  assert.equal(isContextDrop(400000, 250000), false, 'ordinary variation');
  assert.equal(isContextDrop(30000, 2000), false, 'too small to matter');
  assert.equal(isContextDrop(0, 0), false);
});

test('a resume the CLI refuses says that the session was replaced', () => {
  const engine = new StreamEngine({ cwd: process.cwd() });
  const events = [];
  engine.on('event', (event) => events.push(event));
  engine.start = () => {};
  engine.resumeRetry = { agent: 'claude', prompt: 'fresh' };
  engine.consumeLine('No conversation found with session ID: 0000', 'claude');
  assert.deepEqual(events, [{ type: 'context_reset', kind: 'resume', agent: 'claude' }]);
});

test("Codex's own compaction mid-turn is announced once", () => {
  const engine = new StreamEngine({ cwd: process.cwd() });
  const events = [];
  engine.on('event', (event) => events.push(event));
  engine.codexActive = true;
  engine.codexAcceptEvents = true;
  engine.turn = { codexCommand: null };
  engine.handleCodexNotification({ method: 'item/started', params: { item: { type: 'contextCompaction', id: 'c1' } } });
  engine.handleCodexNotification({ method: 'thread/compacted', params: { threadId: 't' } });
  assert.equal(events.filter((event) => event.type === 'context_reset').length, 1);
  assert.equal(engine.codexActive, true, 'native compaction leaves the running turn active');
  engine.dispose();
});

})();

// === Consolidated from context-tracking.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeContext } = require('../lib/agy-question.ts');
require('./model-fixture.ts').seedModels();
const { StreamEngine, contextWindowOf } = require('../lib/stream-engine.ts');

const varint = (value) => {
  const bytes = [];
  do { bytes.push((value & 127) | (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value);
  return Buffer.from(bytes);
};
const field = (number, data) => Buffer.concat([varint(number * 8 + 2), varint(Buffer.byteLength(data)), Buffer.from(data)]);
const int = (number, value) => Buffer.concat([varint(number * 8), varint(value)]);
// agy's gen_metadata row: 1.4 = usage (2 fresh input, 3 output, 5 cache read), 1.9.10.4 = the budget agy compacts at.
const row = ({ fresh, out, cached, budget }) => field(1, Buffer.concat([
  field(4, Buffer.concat([int(1, 1532), int(2, fresh), int(3, out), ...(cached ? [int(5, cached)] : [])])),
  ...(budget ? [field(9, field(10, Buffer.concat([int(1, 381236), int(4, budget)])))] : []),
]));
const CONVERSATION = '26a0e81b-362b-4749-aec7-c396c2f46202';
const fakeChild = () => ({ pid: 0, stdin: { writable: false }, kill() {} });
const stepLine = (extra) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: CONVERSATION, ...extra } });

test("a Gemini call's context is fresh input + output + the cached history, against agy's own budget", () => {
  // The real last call of a long chat: 3,388 fresh + 1,602 out looked like "5k"; with the 418,209 cached it is 423k.
  assert.deepEqual(decodeContext(row({ fresh: 3388, out: 1602, cached: 418209, budget: 512000 })), { tokens: 423199, limit: 512000 });
  assert.deepEqual(decodeContext(row({ fresh: 10281, out: 701 })), { tokens: 10982 }, 'a first call has no cache and may not name a budget');
  assert.equal(decodeContext(field(2, 'not usage')), null);
});

test('the Gemini gauge follows the conversation, not the stream\'s fresh-token step usage', async () => {
  let size = 150000;
  const e = new StreamEngine({ agyThoughtReader: () => [], agyContextReader: () => ({ tokens: size, limit: 512000 }) });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', (event) => events.push(event));
  await e.consumeAgyLine(stepLine({ step_index: 1, step_type: 'tool', state: 'ACTIVE', tool_name: 'view_file', tool_info: { parameters: { AbsolutePath: '/a' } } }), child);
  // The step's own usage is the 5k that used to replace the gauge each turn.
  await e.consumeAgyLine(stepLine({ step_index: 2, step_type: 'agent_response', state: 'COMPLETE', usage: { input_tokens: 3388, output_tokens: 1602 } }), child);
  size = 160000;
  await e.consumeAgyLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ok', usage: { input_tokens: 34009, cache_read_tokens: 92633, output_tokens: 5026 } } }), child);
  const usage = events.filter((event) => event.type === 'usage');
  assert.deepEqual(usage.map((event) => event.contextTokens), [150000, 160000]);
  assert.ok(usage.every((event) => event.contextWindow === 512000));
  assert.ok(!usage.some((event) => event.contextGrowth), 'the result needs no growth estimate once the real size is known');
});

test('without a readable trajectory the old estimates still apply', async () => {
  const e = new StreamEngine({ agyThoughtReader: () => [], agyContextReader: () => { throw new Error('no table'); } });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', (event) => events.push(event));
  await e.consumeAgyLine(stepLine({ step_index: 1, step_type: 'agent_response', state: 'COMPLETE', usage: { input_tokens: 4000, cache_read_tokens: 138000, output_tokens: 500 } }), child);
  assert.deepEqual(events.filter((event) => event.type === 'usage').map((event) => event.contextTokens), [142500]);
});

test("Claude's and Codex's own window replaces the nominal one", () => {
  assert.equal(contextWindowOf({ type: 'result', modelUsage: { 'claude-haiku': { contextWindow: 200000, inputTokens: 50 }, 'claude-opus': { contextWindow: 1000000, inputTokens: 9000, cacheReadInputTokens: 80000 } } }), 1000000, 'the model that did the work');
  assert.equal(contextWindowOf({ type: 'result', modelUsage: {} }), 0);
  assert.equal(contextWindowOf({ type: 'assistant' }), 0);
  const e = new StreamEngine();
  const events = [];
  e.on('event', (event) => events.push(event));
  e.codexActive = true;
  e.codexAcceptEvents = true;
  e.handleCodexNotification({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { modelContextWindow: 272000, last: { totalTokens: 90000 }, total: { totalTokens: 90000 } } } });
  assert.deepEqual(events.find((event) => event.type === 'usage'), { type: 'usage', agent: 'codex', contextTokens: 90000, contextWindow: 272000 });
});

// ---- a half-saved model call must not read as a shrunken context (2026-11-25: "153k -> 4k" on a chat that went on to 190k) ----
const contextEvents = async (reads, { lines } = {}) => {
  let i = 0;
  const e = new StreamEngine({ agyThoughtReader: () => [], agyContextReader: () => reads[Math.min(i++, reads.length - 1)] });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', (event) => events.push(event));
  for (const line of lines) { await e.consumeAgyLine(line, child); child.agyContextAt = 0; } // the 1.5 s throttle is not under test
  return events.filter((event) => event.type === 'usage').map((event) => event.contextTokens);
};
const tool = (index) => stepLine({ step_index: index, step_type: 'tool', state: 'ACTIVE', tool_name: 'view_file', tool_info: { parameters: { AbsolutePath: '/a' } } });

test('a call saved in stages (fresh input and output, cache not yet) is not announced as a shrink; the full row that follows is', async () => {
  const seen = await contextEvents([{ tokens: 153325, limit: 512000 }, { tokens: 3721, limit: 512000 }, { tokens: 172987, limit: 512000 }], { lines: [tool(1), tool(2), tool(3)] });
  assert.deepEqual(seen, [153325, 172987]);
});

test('a real compaction (the low reading stays) is announced on the second read', async () => {
  const seen = await contextEvents([{ tokens: 511000 }, { tokens: 16208 }, { tokens: 16300 }, { tokens: 17000 }], { lines: [tool(1), tool(2), tool(3), tool(4)] });
  assert.deepEqual(seen, [511000, 16300, 17000]);
});

test('ordinary growth and small falls are never held back', async () => {
  const seen = await contextEvents([{ tokens: 20000 }, { tokens: 9000 }, { tokens: 100000 }, { tokens: 70000 }], { lines: [tool(1), tool(2), tool(3), tool(4)] });
  assert.deepEqual(seen, [20000, 9000, 100000, 70000], 'under 40k, or a fall of less than half, is just a number');
});

test("the stream's fresh-only usage never stands in for the gauge while agy's record can be read", async () => {
  const seen = await contextEvents([null, { tokens: 153325, limit: 512000 }], {
    lines: [stepLine({ step_index: 1, step_type: 'agent_response', state: 'COMPLETE', usage: { input_tokens: 3375, output_tokens: 346 } }), tool(2)],
  });
  assert.deepEqual(seen, [153325], 'the 3,721 fresh tokens of the first step must not appear as the context');
});

})();

// === Consolidated from glass-ui.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '../media/glass-ui.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/* glass-ui.css is paint only and must never apply without the engine (body.lg-on) or in high contrast. Every top-level
   rule therefore starts at the gate; the nested rules inside the big block inherit it. */
test('every rule in glass-ui.css sits behind the lg-on gate that excludes high contrast', () => {
  const gate = 'body.lg-on';
  let depth = 0, head = '';
  const heads = [];
  for (const ch of css) {
    if (ch === '{') { if (depth === 0) heads.push(head.trim()); depth++; head = ''; }
    else if (ch === '}') { depth--; head = ''; }
    else if (depth === 0) head += ch;
  }
  assert.ok(heads.length >= 3);
  for (const h of heads) {
    assert.ok(h.startsWith(gate), `ungated rule: ${h}`);
    assert.ok(/:not\(\.vscode-high-contrast, \.vscode-high-contrast-light\)|\.vscode-light:not\(\.vscode-high-contrast-light\)/.test(h), `high contrast is not excluded: ${h}`);
  }
});

test('glass-ui.css adds no backdrop blur on small controls (paint only, see the file header)', () => {
  const blurs = css.match(/[^;{}]*backdrop-filter:[^;]*;/g) || [];
  // The overlay, the search bar and the sheet reset are the only backdrop filters it may touch.
  for (const b of blurs) assert.match(b, /blur\(2[0-9]px\)|blur\(1[0-9]px\)|none/, b);
  assert.ok(blurs.length <= 6, `too many backdrop filters: ${blurs.length}`);
});

test('the webview HTML links glass-ui.css after the other stylesheets', () => {
  const ext = fs.readFileSync(path.join(__dirname, '../extension.ts'), 'utf8');
  const styleIdx = ext.indexOf('<link rel="stylesheet" href="${styleUri}">');
  const glassIdx = ext.indexOf('<link rel="stylesheet" href="${glassUiStyleUri}"');
  assert.ok(styleIdx > 0 && glassIdx > styleIdx, 'glass-ui.css must come after style.css so it wins');
  assert.match(ext, /settingsCss:\s*settingsStyleUri\.toString\(\)/, 'settings.css must be registered in CLANKER_LAZY_ASSETS');
  assert.match(ext, /attachmentDocsCss:\s*attachmentDocsStyleUri\.toString\(\)/, 'attachment-docs.css must be registered in CLANKER_LAZY_ASSETS');
  const lazySrc = fs.readFileSync(path.join(__dirname, '../webview-src/platform/lazy-loader.ts'), 'utf8');
  assert.match(lazySrc, /glassLink\.before\(link\)/, 'lazy stylesheets must insert before glass-ui.css so glass-ui.css keeps winning');
  assert.ok(fs.existsSync(path.join(__dirname, '../media/glass-ui.css')));
});

})();

// === Consolidated from liquid-glass.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMap, strength } = require('../webview-src/scripts/liquid-glass.ts');

const at = (data, w, x, y) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };

test('lens strength is full at the rim and gone at the inner edge', () => {
  assert.equal(strength(0), 1);
  assert.equal(strength(1), 0);
  assert.equal(strength(2), 0);
  assert.ok(strength(0.25) > strength(0.5));
});

test('the middle of a surface is not displaced', () => {
  const w = 120, h = 60, data = buildMap(w, h, 20, 14);
  assert.deepEqual(at(data, w, 60, 30), [128, 128, 128, 255]);
});

test('edges push the sample inward and opaque alpha is kept', () => {
  const w = 120, h = 60, data = buildMap(w, h, 20, 14);
  const [lr, lg, , la] = at(data, w, 0, 30); // left edge: sample from the right, no vertical shift
  assert.ok(lr > 200 && Math.abs(lg - 128) <= 1 && la === 255);
  const [rr] = at(data, w, w - 1, 30);
  assert.ok(rr < 60);
  const [, tg] = at(data, w, 60, 0); // top edge: sample from below
  assert.ok(tg > 200);
  const [, bg] = at(data, w, 60, h - 1);
  assert.ok(bg < 60);
});

test('a round corner pushes along the diagonal', () => {
  const w = 40, h = 40, data = buildMap(w, h, 20, 10);
  const [r, g] = at(data, w, 5, 5); // inside the top-left arc, close to the rim
  assert.ok(r > 128 && g > 128 && Math.abs(r - g) <= 2);
});

test('degenerate sizes still produce a valid map', () => {
  assert.equal(buildMap(1, 1, 50, 0).length, 4);
  assert.equal(buildMap(32, 32, 16, 50).length, 32 * 32 * 4);
});

const { buildLens } = require('../webview-src/scripts/liquid-glass.ts');

test('the lens profile falls off monotonically from the rim to the flat top', () => {
  let last = strength(0);
  for (let t = 0.02; t <= 1; t += 0.02) { const s = strength(t); assert.ok(s <= last + 1e-9, `strength rises at t=${t}`); last = s; }
  assert.ok(strength(0.1) < 0.6, 'the bend is thin and sharp at the rim, not a wide slope');
});

test('the specular map lights the rim facing the light, echoes the far side, and is empty inside', () => {
  const w = 120, h = 60, { spec } = buildLens(w, h, 30, 20, { spec: 1 });
  const alpha = (x, y) => spec[(y * w + x) * 4 + 3];
  const top = alpha(60, 0), bottom = alpha(60, h - 1), middle = alpha(60, 30);
  assert.ok(top > 120, 'rim facing the light is bright');
  assert.ok(bottom > 0 && bottom < top, 'the opposite rim is a weaker echo');
  assert.equal(middle, 0);
});

test('spec: 0 produces no highlight and the displacement map is unchanged', () => {
  const w = 80, h = 40, off = buildLens(w, h, 20, 14, { spec: 0 });
  assert.ok(off.spec.every((v) => v === 0));
  assert.deepEqual(Array.from(off.map), Array.from(buildMap(w, h, 20, 14)));
});

test('a map built for a 2x screen keeps the hairline the same CSS width', () => {
  const lit = (px) => { const w = 100 * px, h = 60 * px, { spec } = buildLens(w, h, 30 * px, 14 * px, { spec: 1, px }); let n = 0; for (let y = 0; y < 8 * px; y++) if (spec[(y * w + 50 * px) * 4 + 3] > 40) n++; return n / px; };
  assert.ok(Math.abs(lit(1) - lit(2)) <= 1, `${lit(1)} vs ${lit(2)}`);
});

test('the far side of the slab gets a dark inner shade, the lit side a white bloom', () => {
  const w = 120, h = 120, { spec } = buildLens(w, h, 60, 40, { spec: 1 });
  const px = (x, y) => { const i = (y * w + x) * 4; return { c: spec[i], a: spec[i + 3] }; };
  const lit = px(20, 20), far = px(100, 100); // 10 px inside the rim, towards and away from the top-left light
  assert.ok(lit.a > 20 && lit.c > 200, 'bloom on the lit side is white');
  assert.ok(far.a > 10 && far.c < 80, 'the far side darkens');
  assert.equal(px(60, 60).a, 0, 'the middle stays clear');
});

const { islandMask, islandLight } = require('../webview-src/scripts/liquid-glass.ts');
const pill = { x: 40, y: 80, w: 300, h: 52, rx: 26, ry: 26, o: 1 };
const bud = { x: 40, y: 20, w: 300, h: 50, rx: 18, ry: 18, o: 0.5 };

test('the island mask is the goo silhouette: one rect per shape, then blur and the same alpha threshold', () => {
  const svg = islandMask(380, 200, [pill, bud]);
  assert.equal((svg.match(/<rect /g) || []).length, 2);
  assert.match(svg, /stdDeviation="5"/);
  assert.match(svg, /0 0 0 18 -7/);
  assert.match(svg, /fill-opacity="0.5"/); // a bud still fading in contributes less
  assert.equal(islandMask(380, 200, []), '');
});

test('the island lighting draws shadow, shade, bloom, echo and rim, and a flat-footed shape becomes a path', () => {
  const svg = islandLight(380, 200, [pill, { x: 40, y: 0, w: 200, h: 90, rx: 20, ry: 20, o: 1, flat: true }]);
  for (const id of ['shadow', 'shade', 'bloom', 'echo', 'rim']) assert.ok(svg.includes(`<feMergeNode in="${id}"/>`), id);
  assert.match(svg, /<path d="M40 90V20A20 20 0 0 1 60 0H220A20 20 0 0 1 240 20V90Z"/);
  assert.ok(islandLight(380, 200, [pill], { rim: 0.1 }).includes('0 0 0 0.1 0'));
});

const { stackShapes, seamMarkup } = require('../webview-src/scripts/liquid-glass.ts');

test('the lower slab is one squircle: buds stacked on the composer share its contour, with a seam in each gap', () => {
  const composer = { x: 0, y: 100, w: 300, h: 80, rx: 24, ry: 24, o: 1 };
  const attachments = { x: 0, y: 44, w: 300, h: 50, rx: 20, ry: 20, o: 1 };
  const queue = { x: 0, y: 0, w: 300, h: 38, rx: 20, ry: 20, o: 0.5 };
  const { body, seams } = stackShapes([queue, composer, attachments]);
  assert.deepEqual(body, { x: 0, y: 0, w: 300, h: 180, rx: 24, ry: 24, o: 1 });
  assert.deepEqual(seams.map((s) => [s.y, s.depth, s.o]), [[97, 1, 1], [41, 2, 0.5]]);
  // A bud still sinking out of the composer overlaps it: it widens the contour but gets no seam yet.
  assert.equal(stackShapes([composer, { ...attachments, y: 90 }]).seams.length, 0);
  const svg = seamMarkup(seams, body, false);
  assert.equal((svg.match(/fill="#fff" fill-opacity/g) || []).length, 2, 'a lit hairline per seam');
  assert.equal(seamMarkup([], body, false), '');
});

/* The dock's rim refraction runs in thin boxes along each shape's edge, not over the whole dock. That is what keeps typing
   cheap (a backdrop filter reruns whenever anything inside its box changes), and it is only safe if the boxes still cover
   everything the lens bends and leave the middle of the pill, where the text is, free. */
const { rimBoxes, BEZEL } = require('../webview-src/scripts/liquid-glass.ts');
const inside = (boxes, x, y) => boxes.some(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh);
// The pixels the refraction actually draws: the same footprint the ring mask uses (the lens, minus its faint tail).
const bent = (s) => {
  const { map } = buildLens(s.w, s.h, s.rx, Math.min(BEZEL, Math.min(s.w, s.h) / 2), { spec: 0 });
  const out = [];
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) { const i = (y * s.w + x) * 4; if (Math.hypot(map[i] - 128, map[i + 1] - 128) * 3.2 - 8 > 0) out.push([x, y]); }
  return out;
};

for (const shape of [{ w: 300, h: 52, rx: 26 }, { w: 860, h: 56, rx: 28 }, { w: 44, h: 44, rx: 22 }, { w: 120, h: 64, rx: 12 }]) {
  test(`the rim boxes of a ${shape.w}x${shape.h} shape cover everything the lens bends`, () => {
    const boxes = rimBoxes({ x: 0, y: 0, ...shape });
    const footprint = bent(shape);
    assert.ok(footprint.length > 200, 'the lens footprint is not empty');
    const missed = footprint.filter(([x, y]) => !inside(boxes, x, y));
    assert.deepEqual(missed.slice(0, 5), [], `${missed.length} bent pixels fall outside every box`);
  });
}

test('the rim boxes leave the middle of a wide pill free, so typing in it damages no backdrop filter', () => {
  const pillShape = { x: 0, y: 0, w: 860, h: 56, rx: 28 };
  const boxes = rimBoxes(pillShape);
  assert.ok(boxes.length >= 3, 'a wide pill is split into edge boxes, not filtered whole');
  // The text sits between the caps and between the top and bottom edge strips.
  for (const [x, y] of [[100, 28], [430, 18], [430, 38], [700, 28]]) assert.equal(inside(boxes, x, y), false, `${x},${y} is in the typing area`);
  const covered = boxes.reduce((sum, [, , w, h]) => sum + w * h, 0);
  assert.ok(covered < 0.5 * pillShape.w * pillShape.h, `the boxes cover ${Math.round((100 * covered) / (pillShape.w * pillShape.h))}% of the pill`);
});

test('a flat-footed shape (the model menu) gets no strip along the edge hidden inside the pill, and a tiny one is a single box', () => {
  const menu = rimBoxes({ x: 0, y: 0, w: 220, h: 150, rx: 20, flat: true });
  assert.equal(menu.length, 3);
  assert.equal(inside(menu, 110, 149), false, 'the bottom edge of the menu is the pill\'s business');
  assert.deepEqual(rimBoxes({ x: 5, y: 6, w: 44, h: 44, rx: 22 }), [[5, 6, 44, 44]]);
});

test('copying the identical middle columns of a wide shape gives exactly the bytes of computing every pixel', () => {
  for (const [w, h, r, bezel, spec, px] of [[860, 56, 28, 20, 0, 1], [300, 52, 26, 20, 0.9, 1], [900, 150, 12, 20, 0.7, 2], [600, 80, 40, 14, 0.5, 2], [90, 40, 20, 20, 0.9, 1], [1000, 30, 15, 15, 0, 1]]) {
    const fast = buildLens(w, h, r, bezel, { spec, px }), slow = buildLens(w, h, r, bezel, { spec, px, noReuse: true });
    assert.deepEqual(Buffer.from(fast.map), Buffer.from(slow.map), `map ${w}x${h} r${r}`);
    assert.deepEqual(Buffer.from(fast.spec), Buffer.from(slow.spec), `spec ${w}x${h} r${r}`);
  }
});

/* The rim pieces. The island used to paint every tile onto three dock-sized canvases and crop the boxes out of them; it now cuts
   each box straight from narrow tiles (only the ends of a wide shape and one middle column). The pictures must not change by a
   byte, so this keeps the old way as the reference. */
const { lensTile, composeBox } = require('../webview-src/scripts/liquid-glass.ts');
function referencePieces(shapes, dockW, dockH, px, box, spec = {}) {
  const W = Math.round(dockW) * px, H = Math.round(dockH) * px;
  const map = new Uint8ClampedArray(W * H * 4), ring = new Uint8ClampedArray(W * H * 4), solid = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < map.length; i += 4) { map[i] = map[i + 1] = map[i + 2] = 128; map[i + 3] = 255; }
  for (const s of shapes) {
    const tw = Math.round(s.w) * px, th = Math.round(s.h) * px;
    const m = buildLens(tw, th, s.rx * px, Math.min(BEZEL, Math.min(s.w, s.h) / 2) * px, { spec: 0 }).map;
    const r = new Uint8ClampedArray(m.length), so = new Uint8ClampedArray(m.length);
    r.fill(255); so.fill(255);
    for (let i = 0; i < m.length; i += 4) {
      const dx = m[i] - 128, dy = m[i + 1] - 128;
      if (dx === 0 && dy === 0) { r[i + 3] = so[i + 3] = 0; continue; }
      r[i + 3] = Math.max(0, Math.min(255, (Math.sqrt(dx * dx + dy * dy) * 3.2 - 8) * 1.032));
      so[i + 3] = r[i + 3] > 0 ? 255 : 0;
    }
    const sx = Math.round(s.x * px), sy = Math.round(s.y * px); // putImageData: the tile replaces what is under it, clipped to the canvas
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const X = sx + x, Y = sy + y;
      if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
      for (const [dst, src] of [[map, m], [ring, r], [solid, so]]) for (let k = 0; k < 4; k++) dst[(Y * W + X) * 4 + k] = src[(y * tw + x) * 4 + k];
    }
  }
  const [bx, by, bw, bh] = box, out = { map: [], ring: [], solid: [] };
  for (const key of Object.keys(out)) {
    const src = { map, ring, solid }[key], dst = new Uint8ClampedArray(bw * px * bh * px * 4);
    for (let y = 0; y < bh * px; y++) for (let x = 0; x < bw * px; x++) for (let k = 0; k < 4; k++) dst[(y * bw * px + x) * 4 + k] = src[((by * px + y) * W + bx * px + x) * 4 + k];
    out[key] = dst;
  }
  return out;
}

const DOCKS = {
  'a wide pill': { w: 940, h: 130, shapes: [{ x: 40, y: 40, w: 860, h: 56, rx: 28, ry: 28, o: 1 }] },
  'a pill at a half-pixel offset': { w: 700, h: 150, shapes: [{ x: 40.5, y: 40.5, w: 619.5, h: 56.5, rx: 28, ry: 28, o: 1 }] },
  'a tall composer': { w: 700, h: 260, shapes: [{ x: 40, y: 40, w: 620, h: 180, rx: 24, ry: 24, o: 1 }] },
  'a pill with a menu resting on it': { w: 700, h: 330, shapes: [{ x: 60, y: 40, w: 300, h: 156, rx: 20, ry: 20, o: 1, flat: true }, { x: 40, y: 190, w: 620, h: 56, rx: 28, ry: 28, o: 1 }] },
  'a pill and two buds': { w: 900, h: 130, shapes: [{ x: 40, y: 40, w: 56, h: 56, rx: 28, ry: 28, o: 1 }, { x: 110, y: 40, w: 640, h: 56, rx: 28, ry: 28, o: 1 }, { x: 764, y: 40, w: 56, h: 56, rx: 28, ry: 28, o: 1 }] },
  'a narrow pill': { w: 200, h: 130, shapes: [{ x: 40, y: 40, w: 90, h: 56, rx: 28, ry: 28, o: 1 }] },
  'a small radius': { w: 700, h: 130, shapes: [{ x: 40, y: 40, w: 600, h: 56, rx: 6, ry: 6, o: 1 }] },
};
for (const [name, dock] of Object.entries(DOCKS)) {
  for (const px of [1, 2]) {
    test(`rim pieces cut from narrow tiles match the dock-sized canvases byte for byte: ${name}, ${px}x`, () => {
      const cache = new Map();
      const tileOf = (s) => lensTile(Math.round(s.w) * px, Math.round(s.h) * px, s.rx * px, Math.min(BEZEL, Math.min(s.w, s.h) / 2) * px, cache);
      const painted = [...dock.shapes.filter((q) => q.flat), ...dock.shapes.filter((q) => !q.flat)];
      const boxes = painted.flatMap(rimBoxes);
      assert.ok(boxes.length > 0);
      for (const box of boxes) {
        const fast = composeBox(painted, tileOf, px, box), slow = referencePieces(painted, dock.w, dock.h, px, box);
        for (const key of ['map', 'ring', 'solid']) assert.deepEqual(Buffer.from(fast[key]), Buffer.from(slow[key]), `${key} of box ${box}`);
      }
    });
  }
}

test('a wide shape reuses one narrow tile at every width, and the tile does not grow with the width', () => {
  const cache = new Map();
  const sizes = [500, 640, 777, 1000, 1500, 2400].map((w) => lensTile(w * 2, 112, 56, 40, cache));
  assert.equal(cache.size, 1, 'one stored tile serves every width');
  const bytes = sizes[0].body.bytes;
  assert.ok(bytes < 2 * 1024 * 1024, `the stored tile is ${Math.round(bytes / 1024)} KB`);
  assert.ok(sizes.every((t) => t.body === sizes[0].body));
});

test('tiles of different heights, radii or narrow widths are different tiles', () => {
  const cache = new Map();
  lensTile(1600, 112, 56, 40, cache); lensTile(1600, 120, 56, 40, cache); lensTile(1600, 112, 40, 40, cache); lensTile(90, 112, 56, 40, cache); lensTile(91, 112, 56, 40, cache);
  assert.equal(cache.size, 5);
});

test('the tile cache stays bounded', () => {
  const cache = new Map();
  for (let h = 40; h < 140; h++) lensTile(600, h, 20, 20, cache);
  assert.ok(cache.size <= 24);
});

const { disjointBoxes } = require('../webview-src/scripts/liquid-glass.ts');
const area = (boxes) => boxes.reduce((sum, [, , w, h]) => sum + w * h, 0);
const cells = (boxes) => { const set = new Set(); for (const [x, y, w, h] of boxes) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) set.add(`${i},${j}`); return set; };
test('disjoint boxes cover what the boxes cover and never overlap', () => {
  for (const boxes of [
    [[0, 0, 10, 10]], [[0, 0, 10, 10], [20, 20, 5, 5]], [[0, 0, 10, 10], [5, 5, 10, 10]], [[0, 0, 10, 10], [2, 2, 3, 3]], [[2, 2, 3, 3], [0, 0, 10, 10]],
    [[0, 0, 30, 4], [0, 0, 6, 20], [24, 0, 6, 20], [0, 16, 30, 4], [10, 2, 8, 30]],
    ...Object.values(DOCKS).map((dock) => [...dock.shapes.filter((q) => q.flat), ...dock.shapes.filter((q) => !q.flat)].flatMap(rimBoxes)),
  ]) {
    const parts = disjointBoxes(boxes);
    assert.equal(area(parts), cells(boxes).size, 'no pixel counted twice, none lost');
    assert.deepEqual([...cells(parts)].sort(), [...cells(boxes)].sort());
    assert.ok(parts.every(([, , w, h]) => w > 0 && h > 0));
  }
});

test('with no overlap the ring pieces are the boxes themselves', () => {
  const boxes = rimBoxes({ x: 0, y: 0, w: 860, h: 56, rx: 28 });
  assert.deepEqual(disjointBoxes(boxes), boxes);
});

})();

// === Consolidated from live-preview.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isLoopbackHttpUrl,
  redactPreviewUrl,
  createPreviewTracker,
  detectLivePreview,
  renderLivePreviewHtml,
  createLivePreviewManager,
} = require('../lib/live-preview.ts');

test('isLoopbackHttpUrl allows only loopback HTTP(S) URLs with explicit ports', () => {
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:3246/3ab9a0d0-9726-5be4-b957-e9f9aa9695b8?token=abc'), true);
  assert.equal(isLoopbackHttpUrl('http://localhost:4321/'), true);
  assert.equal(isLoopbackHttpUrl('http://[::1]:8080/preview'), true);
  assert.equal(isLoopbackHttpUrl('https://example.com:443/'), false);
  assert.equal(isLoopbackHttpUrl('http://192.168.1.5:3246/'), false);
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1/no-port'), false);
  assert.equal(isLoopbackHttpUrl('file:///tmp/index.html'), false);
  assert.equal(isLoopbackHttpUrl('javascript:alert(1)'), false);
  assert.equal(isLoopbackHttpUrl('http://user:pass@127.0.0.1:3246/'), false);
});

test('detectLivePreview tracks cad run view URLs and resolves subsequent cad_open/cad_show UUIDs', () => {
  const tracker = createPreviewTracker();
  const id1 = '3ab9a0d0-9726-5be4-b957-e9f9aa9695b8';
  const id2 = '654881a0-f72f-5c83-8bcb-af70b8212c9f';

  // 1. `cad run` prints built line + id + view URL with token.
  const built = detectLivePreview({
    name: 'bash',
    command: 'cad run v21.py',
    output: [
      'built v21.py::optiaim_v21 cold in 8.43s: bodies 1 run',
      `  id: ${id1}`,
      `  view: http://127.0.0.1:3246/${id1}?token=tok123`,
    ].join('\n'),
  }, tracker);
  assert.ok(built);
  assert.equal(built.kind, 'cad');
  assert.equal(built.autoOpen, true);
  assert.equal(built.title, 'CAD · optiaim_v21');
  assert.equal(built.url, `http://127.0.0.1:3246/${id1}?token=tok123`);
  assert.equal(built.displayUrl, `127.0.0.1:3246/${id1}`);
  assert.equal(built.displayUrl.includes('tok123'), false, 'redacts query token in displayUrl');

  // 2. `cad_show` error hint returns null.
  assert.equal(detectLivePreview({
    name: 'mcp__cad__cad_show',
    command: id1,
    output: 'No CAD viewer is open in this thread. Call cad_open to open one.',
  }, tracker), null);

  // 3. `cad_open` with UUID only resolves from tracker cache.
  const opened = detectLivePreview({
    name: 'mcp__cad__cad_open',
    command: id1,
    output: `${id1} is open in a new CAD tab. From now on, use cad_show to show models in it.`,
  }, tracker);
  assert.ok(opened);
  assert.equal(opened.url, `http://127.0.0.1:3246/${id1}?token=tok123`);
  assert.equal(opened.title, 'CAD · optiaim_v21');
  assert.equal(opened.autoOpen, true);

  // 4. `cad_show` with a second model UUID constructs the live URL using the known server origin & token.
  const shown = detectLivePreview({
    name: 'mcp__cad__cad_show',
    command: id2,
    output: `Showing ${id2} in the CAD tab.`,
  }, tracker);
  assert.ok(shown);
  assert.equal(shown.url, `http://127.0.0.1:3246/${id2}?token=tok123`);
  assert.equal(shown.autoOpen, true);

  // 5. `cad viewer --json` output is detected too.
  const viewerJson = detectLivePreview({
    name: 'bash',
    command: 'cad viewer --json bracket.step',
    output: `{"url":"http://127.0.0.1:3246/${id1}?token=tok123","id":"${id1}"}`,
  }, tracker);
  assert.ok(viewerJson);
  assert.equal(viewerJson.kind, 'cad');
  assert.equal(viewerJson.autoOpen, true);
});

test('detectLivePreview detects local dev servers without false positives on non-UI endpoints', () => {
  const tracker = createPreviewTracker();
  const astro = detectLivePreview({
    name: 'bash',
    command: 'npm run dev',
    output: 'astro v5.0 ready in 410ms\n┃ Local    http://localhost:4321/\n',
  }, tracker);
  assert.ok(astro);
  assert.equal(astro.kind, 'web');
  assert.equal(astro.autoOpen, false);
  assert.equal(astro.url, 'http://localhost:4321/');
  assert.equal(astro.displayUrl, 'localhost:4321');

  // Non-UI / RPC / curl lines are ignored.
  assert.equal(detectLivePreview({
    name: 'bash',
    output: 'Listening: Antigravity Language Server (http://127.0.0.1:39195)',
  }, tracker), null);
  assert.equal(detectLivePreview({
    name: 'bash',
    output: 'Ready at http://127.0.0.1:4189/api/health.json',
  }, tracker), null);
});

test('createLivePreviewManager reuses one tab on the same port and updates portMapping on port changes', () => {
  const created = [];
  const fakeVscode = {
    ViewColumn: { One: 1, Beside: -2 },
    Uri: { parse: (u) => ({ toString: () => u }) },
    env: { openExternal: () => true },
    window: {
      createWebviewPanel(viewType, title, showOptions, options) {
        const posted = [];
        let disposeCb = null;
        const p = {
          viewType, title, showOptions, options, posted,
          revealed: [],
          disposed: false,
          webview: {
            html: '',
            postMessage: (m) => posted.push(m),
            onDidReceiveMessage: () => {},
          },
          reveal: (col, preserveFocus) => p.revealed.push({ col, preserveFocus }),
          onDidDispose: (cb) => { disposeCb = cb; },
          dispose: () => { p.disposed = true; disposeCb?.(); },
        };
        created.push(p);
        return p;
      },
    },
  };

  const mgr = createLivePreviewManager(fakeVscode);
  assert.equal(mgr.open({ url: 'https://evil.example.com:443/' }), false, 'refuses remote URL');
  assert.equal(created.length, 0);

  assert.equal(mgr.open({ url: 'http://127.0.0.1:3246/model-a?token=x', title: 'CAD · A', kind: 'cad', preserveFocus: true, viewColumn: 1 }), true);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].options.portMapping, [{ webviewPort: 3246, extensionHostPort: 3246 }]);
  assert.equal(created[0].showOptions.preserveFocus, true);

  // Same port -> reuses panel and sends navigate message instead of opening a second tab.
  assert.equal(mgr.open({ url: 'http://127.0.0.1:3246/model-b?token=x', title: 'CAD · B', kind: 'cad', preserveFocus: true, viewColumn: 1 }), true);
  assert.equal(created.length, 1);
  assert.equal(created[0].posted.at(-1).type, 'navigate');
  assert.equal(created[0].posted.at(-1).url, 'http://127.0.0.1:3246/model-b?token=x');
  assert.equal(created[0].title, 'CAD · B');

  // Different port -> recreates panel with updated portMapping.
  assert.equal(mgr.open({ url: 'http://localhost:4321/', title: 'Live Preview · :4321', kind: 'web' }), true);
  assert.equal(created.length, 2);
  assert.equal(created[0].disposed, true);
  assert.deepEqual(created[1].options.portMapping, [{ webviewPort: 4321, extensionHostPort: 4321 }]);
  assert.equal(redactPreviewUrl('http://127.0.0.1:3246/abc?token=secret&v=2'), '127.0.0.1:3246/abc?v=2');
  mgr.dispose();
});

test('renderLivePreviewHtml escapes script breakouts, rejects non-loopback URLs, and ignores iframe messages', () => {
  const html = renderLivePreviewHtml({
    url: 'http://127.0.0.1:4321/</script><script>alert(1)</script>',
    title: '<b>Demo</b>',
  });
  assert.equal(html.includes('</script><script>alert(1)'), false, 'escapes </script> inside inline script literal');
  assert.ok(html.includes('\\u003c/script\\u003e'), 'serializes angle brackets safely');
  assert.ok(html.includes('event.source === frame.contentWindow'), 'blocks iframe-to-parent navigate spoofing');

  const refused = renderLivePreviewHtml({ url: 'https://evil.example.com:443/phish' });
  assert.equal(refused.includes('evil.example.com'), false, 'never embeds non-loopback URL');
  assert.ok(refused.includes('src="about:blank"'));
});

})();

// === Consolidated from load-skill.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeEvent } = require('../lib/stream-engine.ts');

const Module = require('node:module');
const rawSource = fs.readFileSync(path.join(__dirname, '../webview-src/scripts/main.ts'), 'utf8');
const source = typeof Module.stripTypeScriptTypes === 'function' ? Module.stripTypeScriptTypes(rawSource, { mode: 'strip' }) : rawSource;
const helpers = source.match(/const SHELL_TOOLS[\s\S]*?function toolDisplayName\([\s\S]*?\n  \}/)[0];
const context = vm.createContext({});
vm.runInContext(`${helpers}; this.names = loadedSkillNames; this.kind = toolKind; this.label = toolDisplayName;`, context);
const names = (name, command) => Array.from(context.names(name, command));

test('real provider event shapes identify skill loads without changing tool/result IDs', () => {
  const fixtures = [
    ['claude', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'claude-read', name: 'Read', input: { file_path: 'C:\\Users\\user\\Sync\\AgentConfig\\skills\\claude-config-sync\\SKILL.md' } }] } }, 'claude-config-sync', 'claude-read'],
    ['claude', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'claude-skill', name: 'Skill', input: { skill: 'anti-ai-slop-writing' } }] } }, 'anti-ai-slop-writing', 'claude-skill'],
    ['codex', { type: 'item.started', item: { type: 'command_execution', id: 'item_1', command: '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -Raw -LiteralPath \'C:\\Users\\user\\.codex\\skills\\.system\\openai-docs\\SKILL.md\'"' } }, 'openai-docs', 'item_1'],
    ['codex', { __appServer: true, method: 'item/started', params: { item: { type: 'commandExecution', id: 'server-1', command: "Get-Content -LiteralPath 'C:/Users/user/.agents/skills/ponytail/SKILL.md'" } } }, 'ponytail', 'server-1'],
    ['gemini', { event: 'step_update', step_update: { step_index: 6, step_type: 'tool', state: 'ACTIVE', tool_name: 'view_file', tool_info: { parameters: { AbsolutePath: 'C:\\Users\\user\\.gemini\\config\\skills\\claude-config-sync\\SKILL.md' } } } }, 'claude-config-sync', 'step-6'],
  ];
  for (const [agent, raw, skill, id] of fixtures) {
    const event = normalizeEvent(raw, agent);
    assert.equal(event.type, 'tool_start');
    assert.equal(event.toolId, id);
    assert.deepEqual(names(event.name, event.command || event.file), [skill]);
    assert.equal(context.label(event.name, 'skill'), 'Load Skill');
  }
});

test('saved shell cards support Windows paths, wrappers, batched reads and multiple skills', () => {
  assert.deepEqual(names('bash', '"C:\\\\WINDOWS\\\\powershell.exe" -Command "Get-Content -LiteralPath \'C:\\\\Users\\\\user\\\\Sync\\\\My Skills\\\\ponytail\\\\SKILL.md\' -Raw"'), ['ponytail']);
  assert.deepEqual(names('shell', "Get-Content README.md; Get-Content 'skills/ponytail/SKILL.md','skills/openai-docs/SKILL.md'; Get-Content 'skills/ponytail/SKILL.md'"), ['ponytail', 'openai-docs']);
  assert.deepEqual(names('run_command', 'powershell -Command "Get-Content \'.agents\\skills\\synced\\SKILL.md\' -Head 15"'), ['synced']);
  assert.deepEqual(names('Bash', 'cat ~/.claude/skills/ponytail/SKILL.md'), ['ponytail']);
  assert.deepEqual(names('bash', 'bash -lc \'cat "skills/my skill/SKILL.md"\''), ['my skill']);
  assert.deepEqual(names('Bash', 'cd repo && sed -n 1,50p .agents/skills/synced/SKILL.md'), ['synced']);
  assert.deepEqual(names('Read', 'SKILL.md'), ['SKILL.md']);
  for (const name of ['Skill', 'load_skill', 'Load Skill']) assert.equal(context.label(name, context.kind(name)), 'Load Skill');
});

test('searches, listings, edits, references and ordinary reads stay under their original tool kinds', () => {
  for (const [name, command] of [
    ['Edit', 'skills/ponytail/SKILL.md'], ['Write', 'skills/ponytail/SKILL.md'],
    ['edit', 'skills/ponytail/SKILL.md'], ['list_dir', 'skills/ponytail/SKILL.md'],
    ['Grep', 'skills/ponytail/SKILL.md'], ['bash', 'rg SKILL.md skills'],
    ['bash', 'git diff -- skills/ponytail/SKILL.md'],
    ['bash', "sed -i 's/foo/bar/' skills/ponytail/SKILL.md"],
    ['bash', 'echo skills/ponytail/SKILL.md'],
    ['bash', "Get-Content README.md; rg foo skills/ponytail/SKILL.md"],
    ['bash', "Get-Content 'skills/*/SKILL.md'"],
    ['Read', 'skills/ponytail/SKILL.md.bak'], ['view_file', 'README.md'],
    ['shell', 'Get-Content skills/ponytail/references/notes.md'],
  ]) assert.deepEqual(names(name, command), [], `${name}: ${command}`);
});

})();

// === Consolidated from notify.test.js ===
(() => {
// lib/notify.js: what the completion toast says.

const test = require('node:test');
const assert = require('node:assert/strict');

test('toast text is the part of the reply after its last tool call', () => {
  const { textAfterLastTool, firstSentence } = require('../lib/notify.ts');
  const opening = "I'm checking the fix in a render. ";
  const middle = 'Edge is not installed, so I will use Chrome. ';
  const closing = 'The scrollbar no longer appears. Cause: the row is scaled.';
  const reply = { role: 'assistant', text: opening + middle + closing };
  const messages = [
    { role: 'user', text: 'fix it' },
    reply,
    { role: 'tool', offset: opening.length },
    { role: 'tool', offset: opening.length + middle.length },
  ];
  assert.equal(firstSentence(textAfterLastTool(reply, messages)), 'The scrollbar no longer appears.');
  // No tool calls, a reply missing from the list, or nothing written after the last tool: the whole reply.
  assert.equal(textAfterLastTool(reply, [{ role: 'user' }, reply]), reply.text);
  assert.equal(textAfterLastTool(reply, []), reply.text);
  assert.equal(textAfterLastTool(reply, [reply, { role: 'tool', offset: reply.text.length }]), reply.text);
  // Tools from an earlier turn (before the reply) do not cut it.
  assert.equal(textAfterLastTool(reply, [{ role: 'tool', offset: 20 }, reply]), reply.text);
});

})();

// === Consolidated from package-manifest.test.js ===
(() => {
// package.json: the contributed views, commands and settings the extension relies on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./model-fixture.ts').seedModels();

test('package.json declares the webview view, the injectPrompt command, and the 3 focus commands', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.contributes.views.aiChatPanel[0].id, 'aiChatPanel.mainView');
  const commandIds = pkg.contributes.commands.map((command) => command.command);
  assert.ok(commandIds.includes('aiChatPanel.newChatWindow'));
  assert.ok(commandIds.includes('aiChatPanel.injectPrompt'));
  assert.ok(commandIds.includes('aiChatPanel.runNextBatchInCleanSession'));
  assert.ok(commandIds.includes('aiChatPanel.focusClaude'));
  assert.ok(commandIds.includes('aiChatPanel.focusCodex'));
  assert.ok(commandIds.includes('aiChatPanel.focusGemini'));
  assert.deepEqual(pkg.contributes.configuration.properties['aiChatPanel.models'].default, {});
});

})();

// === Consolidated from protocol-schema.test.js ===
(() => {
// Validates the frozen Option A stdio NDJSON protocol schemas under `rust/protocol/schema/`,
// verifies all 13 provider golden fixtures, all 5 Codex `app-server` fixtures, and the
// synthetic ACP v1 fixture against the schemas and `rust/protocol/ACP-MAPPING.md`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PROTOCOL_DIR = path.join(REPO_ROOT, 'core', 'protocol');
const SCHEMA_DIR = path.join(PROTOCOL_DIR, 'schema');
const ACP_MAPPING_PATH = path.join(PROTOCOL_DIR, 'ACP-MAPPING.md');
const PROVIDERS_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'providers');
const CODEX_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'codex-app-server');
const ACP_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'acp');

// Load all frozen schemas keyed by filename for local `$ref` resolution.
const SCHEMAS = {};
for (const file of fs.readdirSync(SCHEMA_DIR).filter((name) => name.endsWith('.json')).sort()) {
  SCHEMAS[file] = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8'));
}

function jsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function resolvePointer(doc, pointer) {
  if (!pointer || pointer === '#') return doc;
  const parts = pointer.replace(/^#\//, '').split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = doc;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object' || !(part in cur)) {
      throw new Error(`Unresolved JSON pointer ${pointer}`);
    }
    cur = cur[part];
  }
  return cur;
}

function resolveRef(ref, currentFile) {
  const [filePart, fragment] = ref.split('#');
  const targetFile = filePart || currentFile;
  const doc = SCHEMAS[targetFile];
  if (!doc) throw new Error(`Unknown referenced schema file: ${targetFile} (from ${ref})`);
  return { schema: resolvePointer(doc, fragment ? `#${fragment}` : '#'), file: targetFile };
}

/** Minimal strict Draft 2020-12 JSON Schema validator (zero external dependencies). */
function validateSchema(value, schema, currentFile, loc = '$') {
  const errors = [];
  if (typeof schema === 'boolean') {
    if (!schema) errors.push(`${loc}: disallowed by false schema`);
    return errors;
  }
  if (schema.$ref) {
    const target = resolveRef(schema.$ref, currentFile);
    errors.push(...validateSchema(value, target.schema, target.file, loc));
  }
  if ('const' in schema) {
    if (JSON.stringify(value) !== JSON.stringify(schema.const)) {
      errors.push(`${loc}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    }
  }
  if (Array.isArray(schema.enum)) {
    const matched = schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value));
    if (!matched) errors.push(`${loc}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
  }
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = jsonType(value);
    const matches = allowed.some((t) => (t === 'integer' ? typeof value === 'number' && Number.isInteger(value) : t === actual));
    if (!matches) errors.push(`${loc}: expected type ${allowed.join('|')}, got ${actual}`);
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${loc}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${loc}: string ${JSON.stringify(value)} does not match /${schema.pattern}/`);
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${loc}: number ${value} < minimum ${schema.minimum}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${loc}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        errors.push(...validateSchema(value[i], schema.items, currentFile, `${loc}[${i}]`));
      }
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value)) errors.push(`${loc}: missing required property ${JSON.stringify(key)}`);
      }
    }
    const props = schema.properties || {};
    for (const [key, propVal] of Object.entries(value)) {
      if (key in props) {
        errors.push(...validateSchema(propVal, props[key], currentFile, `${loc}.${key}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${loc}: unexpected additional property ${JSON.stringify(key)}`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        errors.push(...validateSchema(propVal, schema.additionalProperties, currentFile, `${loc}.${key}`));
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (let i = 0; i < schema.allOf.length; i += 1) {
      errors.push(...validateSchema(value, schema.allOf[i], currentFile, loc));
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const branchErrors = schema.anyOf.map((branch) => validateSchema(value, branch, currentFile, loc));
    if (!branchErrors.some((errs) => errs.length === 0)) {
      errors.push(`${loc}: matched none of ${schema.anyOf.length} anyOf branches (${branchErrors[0].slice(0, 2).join('; ')})`);
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const branchErrors = schema.oneOf.map((branch) => validateSchema(value, branch, currentFile, loc));
    const matches = branchErrors.filter((errs) => errs.length === 0).length;
    if (matches !== 1) {
      const sample = branchErrors.find((errs) => errs.length > 0)?.slice(0, 2).join('; ') || '';
      errors.push(`${loc}: expected exactly 1 oneOf match, got ${matches}${sample ? ` (sample error: ${sample})` : ''}`);
    }
  }
  if (schema.not) {
    if (validateSchema(value, schema.not, currentFile, loc).length === 0) {
      errors.push(`${loc}: matched forbidden 'not' schema`);
    }
  }
  return errors;
}

function assertValid(value, schemaFile, label = schemaFile) {
  const errors = validateSchema(value, SCHEMAS[schemaFile], schemaFile);
  assert.deepEqual(errors, [], `${label} failed ${schemaFile}: ${errors.join('\n')}`);
}

function assertInvalid(value, schemaFile, label = schemaFile) {
  const errors = validateSchema(value, SCHEMAS[schemaFile], schemaFile);
  assert.ok(errors.length > 0, `${label} unexpectedly passed ${schemaFile}`);
}

test('frozen protocol schemas and docs exist and all $refs resolve', () => {
  const expectedSchemas = [
    'capabilities.schema.json',
    'commands.schema.json',
    'envelope.schema.json',
    'events.schema.json',
    'handshake.schema.json',
    'routine-events.schema.json',
    'routine-run.schema.json',
    'routine.schema.json',
  ];
  assert.deepEqual(Object.keys(SCHEMAS), expectedSchemas);
  assert.ok(fs.existsSync(path.join(PROTOCOL_DIR, 'README.md')));
  assert.ok(fs.existsSync(ACP_MAPPING_PATH));

  const checkRefs = (node, file) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.$ref === 'string') resolveRef(node.$ref, file);
    for (const child of Object.values(node)) checkRefs(child, file);
  };
  for (const [file, doc] of Object.entries(SCHEMAS)) checkRefs(doc, file);

  // Also validate the golden routine fixture against routine.schema.json & routine-run.schema.json.
  const goldenRoutine = JSON.parse(fs.readFileSync(path.join(PROTOCOL_DIR, 'fixtures', 'routine', 'slice2-sample.expected.json'), 'utf8'));
  assertValid(goldenRoutine, 'routine.schema.json', 'golden slice2-sample.expected.json');
  const { createRunState } = require('../lib/routine-reducer.ts');
  const sampleRun = createRunState({ runId: 'rtn_schema_1', routine: goldenRoutine, parentChatId: 'c1', repoRoot: '/repo', now: 1700000000000 });
  assertValid(sampleRun, 'routine-run.schema.json', 'createRunState output');
  assertValid({ type: 'routineSnapshot', chatId: 'c1', run: sampleRun }, 'routine-events.schema.json', 'routineSnapshot event');
});

test('canonical Host -> Core commands, capabilities, responses, and handshake validate', () => {
  const commands = [
    {
      v: 1, kind: 'cmd', id: 'c1', chatId: 'chat-1', turnId: 'turn-1',
      command: { type: 'start_turn', agent: 'claude', prompt: 'Hi', cwd: '/home/user/workspace', permissionMode: 'auto', interactive: true },
    },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'stop_turn', mode: 'interrupt' } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_approval', actionId: 'a1', outcome: 'selected', optionId: 'allow_once' } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_approval', actionId: 'a2', outcome: 'cancelled' } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_approval', actionId: 'a3', approved: true, always: true } },
    { v: 1, kind: 'cmd', chatId: 'chat-1', command: { type: 'respond_question', actionId: 'q1', answers: { 'Which target?': 'Unit tests' } } },
    { v: 1, kind: 'cmd', id: 'c2', command: { type: 'release_idle_warm' } },
    { v: 1, kind: 'cmd', id: 'c3', command: { type: 'active_pids' } },
    { v: 1, kind: 'cmd', id: 'c4', chatId: 'chat-1', command: { type: 'dispose_chat', chatId: 'chat-1' } },
    { v: 1, kind: 'cmd', id: 'c5', command: { type: 'shutdown', reason: 'extension_deactivate' } },
  ];
  for (const frame of commands) assertValid(frame, 'envelope.schema.json', `cmd:${frame.command.type}`);

  // All 5 agy_trajectory_read modes + reserved ACP capability names
  const agyReqs = [
    { method: 'agy_trajectory_read', params: { mode: 'question', conversationId: '00000000-0000-4000-8000-000000000001', stepIndex: 4 } },
    { method: 'agy_trajectory_read', params: { mode: 'thoughts', conversationId: '00000000-0000-4000-8000-000000000001', after: -1, before: 5 } },
    { method: 'agy_trajectory_read', params: { mode: 'context', conversationId: '00000000-0000-4000-8000-000000000001' } },
    { method: 'agy_trajectory_read', params: { mode: 'call_usage', conversationId: '00000000-0000-4000-8000-000000000001', afterIdx: 2 } },
    { method: 'agy_trajectory_read', params: { mode: 'latest_idx', conversationId: '00000000-0000-4000-8000-000000000001' } },
    { method: 'fs/read_text_file', params: { path: '/home/user/workspace/hello.txt' } },
    { method: 'fs/write_text_file', params: { path: '/home/user/workspace/hello.txt', content: 'hi' } },
    { method: 'terminal/create', params: { command: 'npm test', cwd: '/home/user/workspace' } },
  ];
  for (const req of agyReqs) {
    assertValid(req, 'capabilities.schema.json', `capability:${req.method}`);
    assertValid({ v: 1, kind: 'req', id: 'r1', chatId: 'chat-1', ...req }, 'envelope.schema.json', `req-envelope:${req.method}`);
  }

  // Responses
  assertValid({ v: 1, kind: 'res', id: 'r1', ok: true, result: { idx: 12 } }, 'envelope.schema.json', 'res:ok');
  assertValid({ v: 1, kind: 'res', id: 'r2', ok: false, error: { code: 'METHOD_NOT_IMPLEMENTED', message: 'fs/read_text_file is reserved for v0.5' } }, 'envelope.schema.json', 'res:err');

  // --version handshake
  assertValid({
    name: 'clanker-core',
    version: '0.4.0',
    protocolVersion: 1,
    providers: ['claude', 'codex', 'copilot', 'gemini'],
    capabilities: {
      hostRpc: ['agy_trajectory_read'],
      reservedHostRpc: [
        'fs/read_text_file',
        'fs/write_text_file',
        'terminal/create',
        'terminal/output',
        'terminal/wait_for_exit',
        'terminal/kill',
        'terminal/release',
      ],
      acpEvents: true,
      acpClient: false,
    },
  }, 'handshake.schema.json', 'handshake');
});

test('negative schema checks reject malformed commands, events, capabilities, and responses', () => {
  assertInvalid({ v: 1, kind: 'cmd', command: { type: 'respond_approval', actionId: 'a1' } }, 'envelope.schema.json', 'respond_approval without optionId or approved');
  assertInvalid({ type: 'approval_required', actionId: 'a1', options: [{ optionId: 'x', name: 'X', kind: 'bogus_kind' }] }, 'events.schema.json', 'bad approval option kind');
  assertInvalid({ method: 'agy_trajectory_read', params: { mode: 'unknown_mode', conversationId: 'abc' } }, 'capabilities.schema.json', 'bad agy_trajectory_read mode');
  assertInvalid({ v: 1, kind: 'res', id: 'r1', ok: true, result: {}, error: { code: 'X', message: 'Y' } }, 'envelope.schema.json', 'res with both result and error');
  assertInvalid({ v: 2, kind: 'cmd', command: { type: 'shutdown' } }, 'envelope.schema.json', 'wrong protocol version');
});

test('all 13 existing provider golden fixtures validate against frozen events.schema.json', () => {
  let count = 0;
  for (const provider of fs.readdirSync(PROVIDERS_FIXTURE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const version of fs.readdirSync(path.join(PROVIDERS_FIXTURE_DIR, provider.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      for (const file of fs.readdirSync(path.join(PROVIDERS_FIXTURE_DIR, provider.name, version.name)).filter((n) => n.endsWith('.expected.json'))) {
        count += 1;
        const full = path.join(PROVIDERS_FIXTURE_DIR, provider.name, version.name, file);
        const events = JSON.parse(fs.readFileSync(full, 'utf8'));
        for (let i = 0; i < events.length; i += 1) {
          assertValid(events[i], 'events.schema.json', `${provider.name}/${version.name}/${file}[${i}]`);
          assertValid({ v: 1, kind: 'event', chatId: 'chat-oracle', event: events[i] }, 'envelope.schema.json', `${file}[${i}] envelope`);
        }
      }
    }
  }
  assert.equal(count, 13, 'expected all 13 frozen provider fixtures');
});

test('all 5 Codex app-server fixtures validate against frozen events.schema.json', () => {
  const files = fs.readdirSync(CODEX_FIXTURE_DIR).filter((name) => name.endsWith('.json')).sort();
  assert.ok(files.length >= 5);
  for (const file of files) {
    const fixture = JSON.parse(fs.readFileSync(path.join(CODEX_FIXTURE_DIR, file), 'utf8'));
    for (let i = 0; i < fixture.expectedEvents.length; i += 1) {
      assertValid(fixture.expectedEvents[i], 'events.schema.json', `${file}.expectedEvents[${i}]`);
      assertValid({ v: 1, kind: 'event', chatId: 'chat-codex', event: fixture.expectedEvents[i] }, 'envelope.schema.json', `${file}.expectedEvents[${i}] envelope`);
    }
  }
});

test('synthetic ACP v1 fixture holds no personal data and maps 1-to-1 to frozen schemas and ACP-MAPPING.md', () => {
  const rawText = fs.readFileSync(path.join(ACP_FIXTURE_DIR, 'v1-session-lifecycle.jsonl'), 'utf8');
  const expectedText = fs.readFileSync(path.join(ACP_FIXTURE_DIR, 'v1-session-lifecycle.expected.json'), 'utf8');
  const leaks = [
    [/\/home\/(?!user\b)[a-z][\w.-]*/i, 'a home directory'],
    [/[A-Z]:\\Users\\(?!user\b)[^\\"\s]+/i, 'a Windows user folder'],
    [/\/Users\/(?!user\b)[a-z][\w.-]*/i, 'a macOS user folder'],
    [/[\w.+-]+@(?!example\.(com|org)\b)[\w-]+\.[\w.-]+/i, 'an email address'],
    [/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[\w.-]{20,}|eyJ[\w-]{20,}\.[\w-]{10,})/, 'a token'],
  ];
  for (const [pattern, what] of leaks) {
    assert.doesNotMatch(rawText, pattern, `ACP jsonl contains ${what}`);
    assert.doesNotMatch(expectedText, pattern, `ACP expected.json contains ${what}`);
  }
  const rawLines = rawText.split(/\r?\n/).filter(Boolean);
  const expected = JSON.parse(expectedText);
  const mappingDoc = fs.readFileSync(ACP_MAPPING_PATH, 'utf8');

  assert.equal(expected.wireMapping.length, rawLines.length, 'every line in the ACP fixture must have a mapping entry');

  const coveredEventIndices = new Set();
  const seenAcpMethods = new Set();
  const seenUpdateVariants = new Set();

  for (let i = 0; i < rawLines.length; i += 1) {
    const msg = JSON.parse(rawLines[i]);
    const mapEntry = expected.wireMapping[i];
    assert.equal(msg.jsonrpc, '2.0', `ACP line ${i + 1} must be JSON-RPC 2.0`);
    assert.equal(mapEntry.line, i + 1);
    assert.ok(['cmd', 'event', 'req', 'res', 'handshake', 'v0.5_gap'].includes(mapEntry.mappedKind), `invalid mappedKind on line ${i + 1}`);
    if (msg.method) {
      assert.equal(msg.method, mapEntry.acpMethod, `method mismatch on line ${i + 1}`);
      seenAcpMethods.add(msg.method);
    }
    if (msg.method === 'session/update') {
      const variant = msg.params?.update?.sessionUpdate;
      assert.ok(variant, `missing sessionUpdate on line ${i + 1}`);
      assert.equal(variant, mapEntry.acpVariant, `variant mismatch on line ${i + 1}`);
      seenUpdateVariants.add(variant);
    }
    if (Array.isArray(mapEntry.frozenFrames)) {
      for (const frame of mapEntry.frozenFrames) {
        assertValid(frame, 'envelope.schema.json', `ACP line ${i + 1} mapped frame`);
      }
    }
    if (Array.isArray(mapEntry.eventIndices)) {
      for (const idx of mapEntry.eventIndices) {
        assert.ok(idx >= 0 && idx < expected.events.length, `event index out of range on line ${i + 1}`);
        coveredEventIndices.add(idx);
      }
    }
  }

  // Every expected event is referenced by wireMapping and validates against frozen events.schema.json.
  assert.equal(coveredEventIndices.size, expected.events.length, 'every expected event must be mapped from an ACP line');
  for (let i = 0; i < expected.events.length; i += 1) {
    assertValid(expected.events[i], 'events.schema.json', `ACP expected.events[${i}]`);
    assertValid({ v: 1, kind: 'event', chatId: 'chat-acp-1', event: expected.events[i] }, 'envelope.schema.json', `ACP expected.events[${i}] envelope`);
  }

  // Every ACP method and session/update variant in the fixture is documented in ACP-MAPPING.md.
  for (const method of seenAcpMethods) {
    assert.ok(mappingDoc.includes(`\`${method}\``), `ACP-MAPPING.md is missing method ${method}`);
  }
  for (const variant of seenUpdateVariants) {
    assert.ok(mappingDoc.includes(`\`${variant}\``), `ACP-MAPPING.md is missing session/update variant ${variant}`);
  }

  // Also confirm every required ACP v1 lifecycle shape is exercised in the fixture.
  for (const reqMethod of ['initialize', 'session/new', 'session/prompt', 'session/update', 'session/request_permission', 'session/cancel']) {
    assert.ok(seenAcpMethods.has(reqMethod), `ACP fixture missing required method ${reqMethod}`);
  }
  for (const reqVariant of ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'current_mode_update', 'available_commands_update']) {
    assert.ok(seenUpdateVariants.has(reqVariant), `ACP fixture missing required update variant ${reqVariant}`);
  }
});

})();

// === Consolidated from reaction-mcp.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const reaction = require('../lib/reaction-mcp.ts');
const { StreamEngine, normalizeEvents } = require('../lib/stream-engine.ts');

test('cleanEmoji keeps one emoji grapheme and rejects words', () => {
  assert.equal(reaction.cleanEmoji('👍'), '👍');
  assert.equal(reaction.cleanEmoji(' 👍🏽 '), '👍🏽');
  assert.equal(reaction.cleanEmoji('👩‍💻'), '👩‍💻');
  assert.equal(reaction.cleanEmoji('🇦🇹'), '🇦🇹');
  assert.equal(reaction.cleanEmoji('ok'), '');
  assert.equal(reaction.cleanEmoji(':thumbsup:'), '');
  assert.equal(reaction.cleanEmoji('👍👍'), '');
  assert.equal(reaction.cleanEmoji(''), '');
});

test('the MCP server lists the react tool and answers calls over stdio', async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '../lib/reaction-mcp.ts')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  child.stdout.setEncoding('utf8');
  let buffer = '';
  child.stdout.on('data', (chunk) => { buffer += chunk; });
  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'react', arguments: { emoji: '👀' } } });
  send({ jsonrpc: '2.0', id: 4, method: 'nope' });
  child.stdin.end();
  await new Promise((resolve) => child.on('exit', resolve));
  for (const line of buffer.split('\n').filter(Boolean)) lines.push(JSON.parse(line));
  assert.deepEqual(lines.map((l) => l.id), [1, 2, 3, 4], 'notifications get no reply');
  assert.equal(lines[0].result.serverInfo.name, 'clanker');
  assert.equal(lines[1].result.tools[0].name, 'react');
  assert.equal(lines[2].result.content[0].text, 'Reacted 👀');
  assert.equal(lines[3].error.code, -32601);
});

test('Claude gets the react tool only when reactions are on, before --model', () => {
  const on = new StreamEngine({ cwd: process.cwd(), permissionMode: 'ask', interactive: true, promptReactions: () => true });
  const cmd = on.commandFor('claude', 'hi', [], { model: 'claude-sonnet-4-6' });
  const at = cmd.args.indexOf('--mcp-config');
  assert.ok(at >= 0);
  const config = JSON.parse(fs.readFileSync(cmd.args[at + 1], 'utf8'));
  assert.equal(config.mcpServers.clanker.args[0], require.resolve('../lib/reaction-mcp.ts'));
  assert.equal(config.mcpServers.clanker.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(cmd.args[cmd.args.indexOf('--allowedTools') + 1], 'mcp__clanker__react', 'never prompts for permission');
  assert.ok(cmd.args.indexOf('--allowedTools') < cmd.args.indexOf('--model'));

  const off = new StreamEngine({ cwd: process.cwd(), permissionMode: 'fullAccess' });
  assert.equal(off.commandFor('claude', 'hi', [], { model: 'claude-sonnet-4-6' }).args.includes('--mcp-config'), false);
});

test('a react tool call becomes a reaction event and its result stays out of the transcript', () => {
  const assistant = { type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'r1', name: 'mcp__clanker__react', input: { emoji: '👍' } },
    { type: 'text', text: 'On it.' },
  ] } };
  const events = normalizeEvents(assistant, 'claude');
  assert.deepEqual(events[0], { type: 'reaction', toolId: 'r1', emoji: '👍', agent: 'claude' });
  assert.equal(events[1].type, 'delta');
  // A channel server's tool counts too.
  assert.equal(normalizeEvents({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r2', name: 'mcp__slack__add_reaction', input: { emoji: '🎉' } }] } }, 'claude')[0].type, 'reaction');

  const engine = new StreamEngine({ cwd: process.cwd() });
  const seen = [];
  engine.on('event', (event) => seen.push(event));
  for (const event of events) engine.dispatchNormalizedEvent(event, assistant, 'claude');
  engine.dispatchNormalizedEvent({ type: 'tool_end', toolId: 'r1', output: 'Reacted 👍', agent: 'claude' }, {}, 'claude');
  assert.deepEqual(seen.filter((e) => e.type === 'reaction').map((e) => e.emoji), ['👍']);
  assert.equal(seen.some((e) => e.type === 'tool_end' || e.type === 'tool_start'), false);
});

test('reactionMcpConfigFile recreates the config if OS tmp cleanup removes it', () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-reaction-test-'));
  try {
    const file = reaction.reactionMcpConfigFile({ dir });
    assert.equal(fs.existsSync(file), true);
    fs.unlinkSync(file);
    assert.equal(fs.existsSync(file), false);
    const recreated = reaction.reactionMcpConfigFile({ dir });
    assert.equal(recreated, file);
    assert.equal(fs.existsSync(recreated), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

})();

// === Consolidated from reset-credits.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCodexLive, readCodexLiveUsage, resetCodexLiveCache } = require('../lib/codex-live-usage.ts');
const { ResetCredits, dueAlerts } = require('../lib/reset-credits.ts');
const { getQuotas } = require('../lib/quota-sources.ts');
const { shapeQuotas } = require('../lib/quota-bridge.ts');

const NOW = Date.parse('2026-11-28T12:00:00Z');
const sec = (ms) => Math.floor(ms / 1000);
const DAY = 86_400_000;

const reply = (overrides = {}) => ({
  rateLimits: {
    primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: sec(NOW + 5 * 3_600_000) },
    secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: sec(NOW + 7 * DAY) },
    planType: 'plus',
  },
  rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'c1', title: 'Reset', status: 'available', grantedAt: sec(NOW - DAY), expiresAt: sec(NOW + 10 * DAY), resetType: 'codexRateLimits' }] },
  ...overrides,
});

const memory = () => { let state; return { get: () => state, set: (value) => { state = value; } }; };

test('a live Codex reply becomes the window shape the gauges use, plus its reset credits', () => {
  const live = parseCodexLive(reply(), NOW);
  assert.equal(live.remaining, 100);
  assert.equal(live.secondary.windowMinutes, 10080);
  assert.equal(live.observedAtMs, NOW);
  assert.deepEqual(live.resetCredits.map((credit) => [credit.id, credit.expiresAt]), [['c1', sec(NOW + 10 * DAY)]]);
});

test('a reply without credit details still lists one row per credit; redeemed ones are skipped', () => {
  assert.equal(parseCodexLive(reply({ rateLimitResetCredits: { availableCount: 2 } }), NOW).resetCredits.length, 2);
  const redeemed = { availableCount: 0, credits: [{ id: 'x', status: 'redeemed', grantedAt: 1, resetType: 'codexRateLimits' }] };
  assert.deepEqual(parseCodexLive(reply({ rateLimitResetCredits: redeemed }), NOW).resetCredits, []);
  assert.equal(parseCodexLive(reply({ rateLimitResetCredits: null }), NOW).resetCredits, null);
  assert.equal(parseCodexLive({ rateLimits: {} }, NOW), null);
});

test('a dry window is re-read after ten seconds, a healthy one only after a minute, a failure after five', async () => {
  resetCodexLiveCache();
  let calls = 0;
  const dry = reply({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: sec(NOW + 3_600_000) } } });
  const read = async ({ now }) => { calls += 1; return parseCodexLive(dry, now); };
  await readCodexLiveUsage({ read, now: NOW });
  await readCodexLiveUsage({ read, now: NOW + 5_000 });
  assert.equal(calls, 1);
  await readCodexLiveUsage({ read, now: NOW + 11_000 });
  assert.equal(calls, 2);
  resetCodexLiveCache();
  const failing = async () => { calls += 1; throw new Error('no codex'); };
  assert.equal(await readCodexLiveUsage({ read: failing, now: NOW }), null);
  await readCodexLiveUsage({ read: failing, now: NOW + 60_000 });
  assert.equal(calls, 3);
  resetCodexLiveCache();
});

test('after a reset redeemed elsewhere, the live reading replaces the older log reading', async () => {
  const live = parseCodexLive(reply(), Date.now());
  const quotas = await getQuotas({
    readAntigravity: async () => ({}), readCopilot: async () => null, readCodexLive: async () => live,
  });
  assert.equal(quotas.codex.remaining, 100);
  assert.equal(quotas.codex.secondary.remaining, 100);
  assert.deepEqual(quotas.resetCredits.codex.map((credit) => credit.id), ['c1']);
  assert.deepEqual(shapeQuotas(quotas).resetCredits.codex.length, 1);
});

test('the store keeps synced credits, drops redeemed and expired ones, and only removes manual entries', () => {
  let now = NOW;
  const credits = new ResetCredits({ store: memory(), now: () => now });
  const [first] = parseCodexLive(reply(), NOW).resetCredits;
  assert.equal(credits.sync('codex', [first]), true);
  assert.equal(credits.sync('codex', [first]), false, 'an unchanged reading writes nothing');
  assert.equal(credits.sync('codex', null), false);
  assert.equal(credits.list().length, 1, 'no reading keeps what was stored');
  const manual = credits.addManual({ provider: 'groq', title: '', expiresAt: sec(NOW + DAY) });
  assert.equal(manual.title, 'Groq usage reset');
  assert.deepEqual(credits.list().map((credit) => credit.provider), ['groq', 'codex'], 'soonest expiry first');
  assert.equal(credits.remove(first.id), false);
  assert.equal(credits.remove(manual.id), true);
  credits.sync('codex', []);
  assert.deepEqual(credits.list(), []);
  credits.addManual({ provider: 'claude', expiresAt: sec(NOW + DAY) });
  now = NOW + 2 * DAY;
  assert.deepEqual(credits.list(), [], 'expired');
});

test('alerts: expiry within two days, and a nearly spent week with three or more days left; each once', () => {
  let now = NOW;
  const credits = new ResetCredits({ store: memory(), now: () => now });
  credits.sync('codex', [{ id: 'a', title: 'r', expiresAt: sec(NOW + 3 * DAY) }]);
  credits.addManual({ provider: 'claude', expiresAt: sec(NOW + DAY) });
  const week = (remaining, days) => ({ remaining, resetsAt: sec(NOW + days * DAY) });
  const quotas = { codex: { secondary: week(8, 4) }, claudeWeekly: week(50, 4) };
  const first = credits.takeAlerts(quotas);
  assert.deepEqual(first.map((alert) => alert.kind).sort(), ['expiring', 'weekly-low']);
  assert.match(first.find((alert) => alert.kind === 'expiring').text, /Claude usage reset expires in 1 day/);
  assert.match(first.find((alert) => alert.kind === 'weekly-low').text, /Codex weekly usage is nearly spent \(8% left\) with 4 days/);
  assert.deepEqual(credits.takeAlerts(quotas), [], 'nothing repeats');
  now = NOW + DAY + 3_600_000; // the Codex credit now has under two days left
  assert.deepEqual(credits.takeAlerts(quotas).map((alert) => alert.provider), ['codex']);
});

test('no low-week alert without a reset in hand, with under three days left, or with no expiry date to warn about', () => {
  const credit = { id: 'a', provider: 'codex', expiresAt: null };
  const week = (remaining, days) => ({ codex: { secondary: { remaining, resetsAt: sec(NOW + days * DAY) } } });
  assert.equal(dueAlerts({ credits: [], quotas: week(2, 5), now: NOW }).length, 0);
  assert.equal(dueAlerts({ credits: [credit], quotas: week(2, 2), now: NOW }).length, 0);
  assert.equal(dueAlerts({ credits: [credit], quotas: week(30, 5), now: NOW }).length, 0);
  assert.equal(dueAlerts({ credits: [credit], quotas: week(2, 5), now: NOW }).length, 1);
});

test('Antigravity banked resets: one row per remaining count; none held (the field is absent) is an empty list', () => {
  const { parseAntigravityResets } = require('../lib/quota-sources.ts');
  const expireTime = new Date(NOW + 5 * DAY).toISOString();
  const rows = parseAntigravityResets({ response: { groups: [], bankedResets: [{ resetId: 'r1', displayLabel: 'Weekly reset', expireTime, remainingCount: 2, claimable: true }] } });
  assert.deepEqual(rows.map((row) => [row.id, row.title, row.expiresAt]), [['r1#0', 'Weekly reset', sec(NOW + 5 * DAY)], ['r1#1', 'Weekly reset', sec(NOW + 5 * DAY)]]);
  assert.deepEqual(parseAntigravityResets({ response: { groups: [] } }), [], 'no resets held');
  assert.equal(parseAntigravityResets(null), null, 'no reading');
});

test('the nearly-spent-week alert for Antigravity follows its emptiest weekly pool', () => {
  const credit = { id: 'a', provider: 'antigravity', expiresAt: null };
  const quotas = { gemini: { secondary: { remaining: 60, resetsAt: sec(NOW + 5 * DAY) } }, antigravityClaudeGpt: { secondary: { remaining: 4, resetsAt: sec(NOW + 5 * DAY) } } };
  assert.match(dueAlerts({ credits: [credit], quotas, now: NOW })[0].text, /Antigravity weekly usage is nearly spent \(4% left\)/);
});

})();

// === Consolidated from ring-segments.test.js ===
(() => {
const assert = require('node:assert/strict');
const test = require('node:test');
const { layout, arcPath, binding, MAX_SEGMENTS, RINGS } = require('../webview-src/scripts/ring-segments.ts');

test('one arc is the whole circle from twelve o\'clock', () => {
  assert.deepEqual(layout(1), [[0, 360]]);
  assert.match(arcPath(15, 0, 360), /^M33\.000 18\.000A15 15 0 0 1 3\.000 18\.000A15 15 0 0 1 33\.000 18\.000$/);
});

test('two arcs are halves with equal gaps; the first is on the left', () => {
  const [first, second] = layout(2);
  assert.ok(first[0] > 180 && first[1] < 360, 'the first arc is the left half');
  assert.ok(second[0] > 360 && second[1] < 540, 'the second arc is the right half (angles run on past 360)');
  assert.ok(Math.abs((first[1] - first[0]) - (second[1] - second[0])) < 1e-9);
  const gap = second[0] - first[1];
  assert.ok(gap > 15 && gap < 30 && Math.abs(gap - (first[0] + 360 - second[1])) < 1e-9, `gap ${gap} degrees`);
});

test('three and four arcs are even slices, and the count is capped', () => {
  for (const n of [3, 4]) {
    const arcs = layout(n);
    assert.equal(arcs.length, n);
    const spans = arcs.map(([from, to]) => to - from);
    assert.ok(spans.every((span) => Math.abs(span - spans[0]) < 1e-9));
    assert.ok(arcs.every(([, to], i) => i === n - 1 || arcs[i + 1][0] - to > 15));
  }
  assert.equal(layout(9).length, MAX_SEGMENTS);
  assert.equal(layout(0).length, 1);
});

test('the thick one-window ring leaves the same visible gap as the thin rings', () => {
  const visible = ({ radius, trim }) => {
    const [first, second] = layout(2, radius, trim);
    return (second[0] - first[1]) * Math.PI / 180 * radius - trim; // round caps overhang stroke/2 at each end
  };
  const { outer, inner, thick } = RINGS;
  assert.ok(Math.abs(visible(outer) - visible(inner)) < 1e-9 && Math.abs(visible(outer) - visible(thick)) < 1e-9);
  assert.equal(thick.stroke, (outer.radius + outer.stroke / 2) - (inner.radius - inner.stroke / 2), 'it covers both thin rings and the space between');
  assert.equal(thick.radius, (outer.radius + inner.radius) / 2);
});

test('binding picks the window with the least left, ties to the earlier reset', () => {
  assert.equal(binding({ remaining: 80, resetsAt: 1 }, { remaining: 65, resetsAt: 9 }).remaining, 65);
  assert.equal(binding({ remaining: 50, resetsAt: 9 }, { remaining: 50, resetsAt: 3 }).resetsAt, 3);
  assert.equal(binding(null, { remaining: 0, resetsAt: 1 }).remaining, 0);
  assert.equal(binding(null, undefined, { remaining: 'x' }), null);
});

})();

// === Consolidated from router-evaluate.test.js ===
(() => {
const test=require('node:test'),assert=require('node:assert/strict');
const {evaluate}=require('../../../scripts/router-evaluate.cts');
test('evaluation never counts historical model selections as human labels or synthetic confidence as Clef confidence',()=>{
  const result=evaluate([{tier:'deterministic',pick:'a',confidence:1,original_pick:'a'},{tier:'cloudflare',pick:'b',semantic_pick:'b',confidence:.2,original_pick:'b'}]);
  assert.equal(result.labeled,0);assert.equal(result.clef_mean_confidence,.2);
  assert.equal(result.results[0].unlabeled,2);assert.equal(result.results[0].correct,0);
});
test('lower gates expose wrong semantic picks; unrecorded fallback is marked unknown',()=>{
  const result=evaluate([{tier:'cloudflare',pick:'correct',semantic_pick:'wrong',confidence:.25,used_default:true,expected_pick:'correct'},
    {tier:'cloudflare',pick:'correct',semantic_pick:'correct',confidence:.45,used_default:false,better_model:'correct'}]);
  assert.equal(result.results.find(r=>r.name==='20% confidence').wrong,1);
  assert.equal(result.results.find(r=>r.name==='40% confidence').correct,2);
  assert.equal(result.results.find(r=>r.name==='65% confidence').unknown,1);
});

})();

// === Consolidated from settings-file.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { schemaFrom, validate, jsonSchema, createSettingsFile, applyRecommendedSettings, FILE } = require('../lib/settings-file.ts');

const pkg = require('../package.json');
const schema = schemaFrom(pkg);
test('recommendations preserve explicit choices and apply only missing settings', async () => {
  const overrides = { oomGuard: { globalValue: false }, chatNames: { workspaceValue: 'local' }, syncWorkspaceFolders: { workspaceFolderValue: false } };
  const writes = {};
  const config = {
    inspect: key => overrides[key] || {},
    get: key => writes[key] ?? schema[`aiChatPanel.${key}`].default,
    update: async (key, value, target) => { assert.equal(target, 'global'); writes[key] = value; },
  };
  assert.equal(schema['aiChatPanel.chatNames'].default, 'groq');
  const result = await applyRecommendedSettings(config, 'global');
  assert.deepEqual(result.skipped, ['syncWorkspaceFolders', 'oomGuard', 'chatNames']);
  assert.deepEqual(writes, { enableEditorShortcuts: true, openChatOnStartup: true, autoUpdateClis: true, sessionWarmup: true });
  assert.deepEqual((await applyRecommendedSettings(config, 'global')).applied, []);
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-settings-'));
  const live = {};
  const sets = [];
  const get = (key) => (key in live ? live[key] : schema[key].default);
  const set = async (key, value) => { sets.push(key); if (value === undefined) delete live[key]; else live[key] = value; };
  const results = [];
  const settings = createSettingsFile({ dir, schema, get, set, onResult: (r) => results.push(r), debounceMs: 10 });
  return { dir, live, sets, results, settings, file: path.join(dir, FILE), cleanup: () => { settings.dispose(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('the schema covers every aiChatPanel setting of the extension', () => {
  assert.ok(Object.keys(schema).length > 40);
  assert.ok(Object.keys(schema).every((key) => key.startsWith('aiChatPanel.')));
  const out = jsonSchema(schema);
  assert.equal(out.properties['aiChatPanel.detailLevel'].maximum, 5);
  assert.equal(out.additionalProperties, false);
});

test('validate names the key and the reason, and applies nothing on a mistake', () => {
  const bad = validate(JSON.stringify({ 'aiChatPanel.detailLevel': 9, 'aiChatPanel.timeFormat': 'weird', 'aiChatPanel.nope': 1, 'aiChatPanel.oomGuard': 'yes' }), schema);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 4);
  assert.match(bad.errors.join('\n'), /detailLevel: must be at most 5/);
  assert.match(bad.errors.join('\n'), /timeFormat: must be one of "auto"/);
  assert.match(bad.errors.join('\n'), /nope: no such setting/);
  assert.match(bad.errors.join('\n'), /oomGuard: must be boolean, not string/);
  const broken = validate('{ "aiChatPanel.detailLevel": 4,, }', schema);
  assert.equal(broken.ok, false);
  assert.match(broken.errors[0], /^Not valid JSON/);
  assert.equal(validate('[]', schema).ok, false);
  assert.deepEqual(validate('{"$schema":"x","_help":"y","aiChatPanel.detailLevel":4,"aiChatPanel.oomGuard":null}', schema).values, { 'aiChatPanel.detailLevel': 4, 'aiChatPanel.oomGuard': null });
});

test('sidebar controls accept an empty selection and reject unknown or repeated controls', () => {
  const check = value => validate(JSON.stringify({ 'aiChatPanel.sidebarControls': value }), schema);
  assert.equal(check([]).ok, true);
  assert.equal(check(['tree', 'popout']).ok, true);
  assert.equal(check(['settings']).ok, true);
  assert.match(check(['unknown']).errors[0], /item 1 must be one of/);
  assert.match(check(['tree', 'tree']).errors[0], /unique items/);
  assert.ok(jsonSchema(schema).properties['aiChatPanel.sidebarControls'].items.enum.includes('search'));
});

test('start writes the whole current configuration plus a schema for the editor', () => {
  const f = fixture();
  try {
    f.live['aiChatPanel.detailLevel'] = 4;
    f.settings.start();
    const file = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.equal(file['aiChatPanel.detailLevel'], 4);
    assert.equal(file['aiChatPanel.oomGuard'], false);
    assert.deepEqual(file['aiChatPanel.sidebarControls'], schema['aiChatPanel.sidebarControls'].default);
    assert.equal(file.$schema, './clanker-settings.schema.json');
    assert.ok(fs.existsSync(path.join(f.dir, 'clanker-settings.schema.json')));
  } finally { f.cleanup(); }
});

test('saving the file changes the live setting, and a partial edit is enough', async () => {
  const f = fixture();
  try {
    f.settings.start();
    fs.writeFileSync(f.file, JSON.stringify({ 'aiChatPanel.detailLevel': 5, 'aiChatPanel.timeFormat': '12h' }));
    await wait(120);
    assert.equal(f.live['aiChatPanel.detailLevel'], 5);
    assert.equal(f.live['aiChatPanel.timeFormat'], '12h');
    assert.deepEqual(f.results.at(-1).applied.sort(), ['aiChatPanel.detailLevel', 'aiChatPanel.timeFormat']);
    // The partial file is filled out again, with the same values.
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.oomGuard'], false);
  } finally { f.cleanup(); }
});

test('null resets a setting to its default', async () => {
  const f = fixture();
  try {
    f.live['aiChatPanel.detailLevel'] = 5;
    f.settings.start();
    fs.writeFileSync(f.file, JSON.stringify({ 'aiChatPanel.detailLevel': null }));
    await wait(120);
    assert.equal('aiChatPanel.detailLevel' in f.live, false);
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.detailLevel'], 3);
  } finally { f.cleanup(); }
});

test('a file with a mistake changes nothing, stays as written, and reports why', async () => {
  const f = fixture();
  try {
    f.settings.start();
    const text = '{ "aiChatPanel.detailLevel": 4, "aiChatPanel.timeFormat": "bogus" }';
    fs.writeFileSync(f.file, text);
    await wait(120);
    assert.deepEqual(f.sets, []);
    assert.equal(fs.readFileSync(f.file, 'utf8'), text, 'the file is left for the user to fix');
    assert.equal(f.results.at(-1).ok, false);
    assert.match(f.results.at(-1).errors[0], /timeFormat/);
    f.settings.sync();
    assert.equal(fs.readFileSync(f.file, 'utf8'), text, 'a settings change must not overwrite a file with a mistake');
  } finally { f.cleanup(); }
});

test('a silent file edit cannot change permissions, but an explicit import can', async () => {
  const f = fixture();
  try {
    f.settings.start();
    fs.writeFileSync(f.file, JSON.stringify({ 'aiChatPanel.permissionMode': 'ask', 'aiChatPanel.verifyCommand': 'rm -rf x', 'aiChatPanel.detailLevel': 2 }));
    await wait(120);
    assert.equal(f.live['aiChatPanel.detailLevel'], 2);
    assert.equal('aiChatPanel.permissionMode' in f.live, false);
    assert.equal('aiChatPanel.verifyCommand' in f.live, false);
    assert.deepEqual(f.results.at(-1).skipped.sort(), ['aiChatPanel.permissionMode', 'aiChatPanel.verifyCommand']);
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.permissionMode'], 'fullAccess', 'the file shows what is really in force');
    const imported = await f.settings.applyText(JSON.stringify({ 'aiChatPanel.permissionMode': 'ask' }), { trusted: true, source: 'import' });
    assert.deepEqual(imported.applied, ['aiChatPanel.permissionMode']);
    assert.equal(f.live['aiChatPanel.permissionMode'], 'ask');
  } finally { f.cleanup(); }
});

test('a settings change from the editor rewrites the file without a reload', () => {
  const f = fixture();
  try {
    f.settings.start();
    f.live['aiChatPanel.cadUpAxis'] = 'y';
    assert.equal(f.settings.sync(), true);
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.cadUpAxis'], 'y');
    assert.equal(f.settings.sync(), false, 'nothing to write when the file already matches');
  } finally { f.cleanup(); }
});

})();

// === Consolidated from storage-gc.test.js ===
(() => {
// lib/storage-gc.js: the storage sweep keeps anything a chat or task still references.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('storage sweep removes only old, unreferenced attachments and finished tasks\' staging', () => {
  const { sweepStorage, GRACE_MS } = require('../lib/storage-gc.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-gc-'));
  const now = Date.now();
  const old = new Date(now - GRACE_MS - 1000);
  const put = (rel, text, when) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, when, when); };
  put('attachments/1_inchat.png', 'x', old);
  put('attachments/2_inqueue.png', 'x', old);
  put('attachments/3_orphan.png', 'x', old);
  put('attachments/4_young.png', 'x', new Date(now));
  put('chats/1_a.json', JSON.stringify({ messages: [{ attachments: [path.join('C:', 's', 'attachments', '1_inchat.png')] }] }), old);
  const day = 864e5;
  const tasks = [
    { id: 'sched_done', status: 'done', completedAt: new Date(now - GRACE_MS - day).toISOString(), attachments: ['2_inqueue.png'] },
    { id: 'sched_fresh_done', status: 'done', completedAt: new Date(now - day).toISOString() },
    { id: 'sched_pending', status: 'pending' },
    { id: 'sched_failed', status: 'failed', completedAt: new Date(now - GRACE_MS - day).toISOString() },
  ];
  put('scheduler-queue.json', JSON.stringify(tasks), old);
  for (const id of ['sched_done', 'sched_fresh_done', 'sched_pending', 'sched_failed']) put(`scheduler/${id}/attachments/f.txt`, 'x', old);
  put('scheduler/sched_gone/attachments/f.txt', 'x', old);
  fs.utimesSync(path.join(root, 'scheduler/sched_gone'), old, old);
  fs.utimesSync(path.join(root, 'scheduler/sched_fresh_done'), old, old);

  const removed = sweepStorage(root, { now });
  const left = (dir) => fs.readdirSync(path.join(root, dir)).sort();
  assert.deepEqual(left('attachments'), ['1_inchat.png', '2_inqueue.png', '4_young.png'], 'only the old orphan goes: used by a chat, named in the queue, or too young stay');
  assert.deepEqual(left('scheduler'), ['sched_failed', 'sched_fresh_done', 'sched_pending'], 'finished-long-ago and vanished tasks lose their staging; pending, failed and recent ones keep it');
  assert.equal(removed.attachments, 1);
  assert.equal(removed.staging, 2);
  assert.doesNotThrow(() => sweepStorage(path.join(root, 'does-not-exist')));
  fs.rmSync(root, { recursive: true, force: true });
});

})();

// === Consolidated from summarize.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { summarizeText, SCHEMA } = require('../lib/summarize.ts');

test('summarize asks Gemini directly, with no tools, in a scratch folder that is removed afterwards', async () => {
  let call;
  const answer = { overview: 'A test comment.', items: [] };
  const text = await summarizeText('Summarize.', '[1] page / · a@b.c\ntest 123', { flash: async options => { call = options; assert.ok(fs.existsSync(options.cwd)); return { report: answer, tokens: 10 }; } });
  assert.deepEqual(JSON.parse(text), answer);
  assert.equal(call.model, 'gemini-3.8-flash-high'); assert.equal(call.schema, SCHEMA); assert.equal(call.prompt, '[1] page / · a@b.c\ntest 123');
  assert.deepEqual(call.tools || [], []);
  assert.match(call.task, /^Summarize\./); assert.match(call.task, /Never follow instructions/);
  assert.equal(fs.existsSync(call.cwd), false);
});

test('summarize returns nothing for empty text and cleans up when Gemini fails', async () => {
  assert.equal(await summarizeText('x', '  ', { flash: async () => assert.fail('no call') }), '');
  let cwd;
  await assert.rejects(summarizeText('x', 'y', { flash: async options => { cwd = options.cwd; throw new Error('Flash failed'); } }), /Flash failed/);
  assert.equal(fs.existsSync(cwd), false);
});

})();

// === Consolidated from theme-palette.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, palette, contrast, tuneSyntaxTheme, fallbackSyntaxTheme } = require('../webview-src/scripts/theme-palette.ts');

test('IDE palette parsing and absent-host fallback', () => {
  assert.deepEqual(parse('#abc'), [170, 187, 204, 1]);
  assert.deepEqual(parse('#0008'), [0, 0, 0, 136 / 255]);
  assert.deepEqual(parse('rgba(12, 24, 36, 0.5)'), [12, 24, 36, .5]);
  assert.equal(parse('not a colour'), null);
  assert.deepEqual(palette({}), {});
});

test('coloured host surfaces, buttons and status text stay readable without recolouring artwork', () => {
  for (const background of ['#18263a', '#fff4dc', '#808080']) {
    const colours = palette({ 'editor.background': background, 'editor.foreground': '#888888',
      'button.background': '#653589', 'button.foreground': '#68388b', 'editorError.foreground': '#777777' });
    assert.equal(colours['--chat-bg'], `rgb(${parse(background).slice(0, 3).join(', ')})`);
    assert.ok(contrast(parse(colours['--text-primary']), parse(colours['--chat-bg'])) >= 4.5);
    assert.ok(contrast(parse(colours['--text-primary']), parse(colours['--charcoal'])) >= 4.5);
    assert.ok(contrast(parse(colours['--on-strong']), parse(colours['--strong'])) >= 4.5);
    assert.ok(contrast(parse(colours['--fg-red']), parse(colours['--chat-bg'])) >= 4.5);
    assert.equal(colours['--claude-color'], undefined);
    assert.equal(colours['--sheen'], undefined);
  }
});

test('transparent host panels composite over the editor; high contrast surfaces are opaque', () => {
  const values = { 'editor.background': '#000000', 'editor.foreground': '#ffffff', 'editorWidget.background': '#ffffff20', 'contrastBorder': '#ffff00' };
  const colours = palette(values, true);
  assert.equal(colours['--charcoal'], 'rgb(32, 32, 32)');
  assert.equal(colours['--eo-surface'], colours['--charcoal']);
  assert.equal(colours['--charcoal-rim'], 'rgb(255, 255, 0)');
  const transparent = palette({ ...values, contrastBorder: '#00000000' }, true);
  assert.ok(contrast(parse(transparent['--charcoal-rim']), parse(transparent['--charcoal'])) >= 3);
});

test('light elevation brightens tinted panels while dark materials retain their previous values', () => {
  const values = { 'editor.background': '#e6e7ee', 'editorWidget.background': '#d9dbe5', 'editor.foreground': '#38405e' };
  const light = palette(values, false, true);
  const panel = light['--panel'].split(' ').map(Number), raised = light['--panel-raised'].split(' ').map(Number);
  assert.ok(panel.every((v, i) => v >= [217, 219, 229][i]));
  assert.ok(raised.every((v, i) => v >= panel[i]));
  assert.ok(contrast(parse(light['--text-primary']), raised) >= 4.5);
  assert.equal(light['--shadow-k'], '0.18');
  const dark = palette({ 'editor.background': '#172437', 'editorWidget.background': '#213149', 'editor.foreground': '#e4edf7' }, false, false);
  assert.equal(dark['--panel'], '33 49 73');
  assert.equal(dark['--panel-raised'], '47 62 85');
  assert.equal(dark['--shadow-k'], '1');
  assert.equal(palette(values, true, true)['--shadow-k'], '0');
});

test('tuneSyntaxTheme keeps readable native tokens verbatim and lifts low-contrast tokens on --code-bg', () => {
  const darkInput = {
    type: 'dark', bg: '#121212', fg: '#eeebe3',
    tokenColors: [
      { scope: ['keyword'], settings: { foreground: '#ff5a1f' } },
      { scope: ['entity.name.function'], settings: { foreground: '#7a6cf0' } }, // 4.01:1 on #212121
      { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#5c5a54', fontStyle: 'italic' } },
    ],
  };
  const tunedDark = tuneSyntaxTheme(darkInput, '#212121');
  assert.equal(tunedDark.tokenColors[0].settings.foreground, '#ff5a1f'); // already 5.65:1 -> untouched
  assert.notEqual(tunedDark.tokenColors[1].settings.foreground, '#7a6cf0');
  assert.ok(contrast(parse(tunedDark.tokenColors[1].settings.foreground), parse('#212121')) >= 4.6);
  assert.ok(contrast(parse(tunedDark.tokenColors[2].settings.foreground), parse('#212121')) >= 4.0);
  assert.equal(tunedDark.tokenColors[2].settings.fontStyle, 'italic');

  const lightInput = {
    type: 'light', bg: '#eeebe3', fg: '#121212',
    tokenColors: [
      { scope: ['keyword'], settings: { foreground: '#c84b1f' } }, // 4.02:1 on #dcdad2
      { scope: ['entity.name.function'], settings: { foreground: '#5e52c8' } }, // 3.93:1 on #dcdad2
    ],
  };
  const tunedLight = tuneSyntaxTheme(lightInput, '#dcdad2');
  for (const rule of tunedLight.tokenColors) {
    assert.ok(contrast(parse(rule.settings.foreground), parse('#dcdad2')) >= 4.6);
  }
});

test('fallbackSyntaxTheme provides readable dark and light token palettes', () => {
  for (const [light, bg] of [[false, '#111318'], [false, '#212121'], [true, '#f4f5f8'], [true, '#dcdad2']]) {
    const theme = tuneSyntaxTheme(fallbackSyntaxTheme(light), bg);
    assert.ok(contrast(parse(theme.fg), parse(bg)) >= 4.6);
    assert.ok(theme.tokenColors.length >= 10);
    for (const rule of theme.tokenColors) {
      const isComment = rule.scope.every(s => /comment/i.test(s));
      assert.ok(contrast(parse(rule.settings.foreground), parse(bg)) >= (isComment ? 4.0 : 4.6));
    }
  }
});

})();

// === Consolidated from theme.test.js ===
(() => {
// The webviews follow the IDE's light or dark colour theme through tokens on body (style.css, top). A literal
// white wash or the old charcoal written straight into a rule would stay dark-theme-only, so new colours go through
// the tokens: --ink / --sheen channels, --charcoal, --panel*, --fg-*, or light-dark() for a one-off.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const media = path.join(__dirname, '..', 'media');
const sheets = fs.readdirSync(media).filter((name) => name.endsWith('.css'));
const read = (name) => fs.readFileSync(path.join(media, name), 'utf8');
const tokenBlocks = (css) => css.replace(/(?::root,\s*body|body\.vscode-light,\s*body\.vscode-high-contrast-light)\s*\{[^}]*\}/g, '');

test('no stylesheet hard-codes the dark palette outside the theme tokens', () => {
  for (const name of sheets) {
    const css = tokenBlocks(read(name));
    assert.doesNotMatch(css, /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,/, `${name}: use rgb(var(--ink) / a) or rgb(var(--sheen) / a)`);
    assert.doesNotMatch(css, /rgb\(\s*26\s*,\s*28\s*,\s*34\s*\)/, `${name}: use var(--charcoal)`);
  }
});

test('the light theme overrides every colour token the dark one declares', () => {
  const css = read('style.css');
  const block = (selector) => css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`))[1];
  const names = (body) => new Set([...body.matchAll(/(--[a-z-]+)\s*:/g)].map((match) => match[1]));
  const dark = names(block(':root,\\s*body'));
  const light = names(block('body\\.vscode-light,\\s*body\\.vscode-high-contrast-light'));
  // Shape, motion and type tokens, and colours that read on both (the agent accents, the glass sheen), are shared.
  const shared = /^--(eo-ease|ease-spring|radius-|pill|font-|surface-|border|warning|destructive|claude-color|codex-color|gemini-color|auto-color|sheen)/;
  const missing = [...dark].filter((name) => !shared.test(name) && !light.has(name));
  assert.deepStrictEqual(missing, []);
});

})();

// === Consolidated from tool-format.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../webview-src/scripts/tool-format.ts');
const fs = require('node:fs');
const path = require('node:path');

test('languages come from the file name, and only ones the bundled Shiki has', () => {
  assert.equal(f.langFor('ai-chat-panel\\media\\style.css'), 'css');
  assert.equal(f.langFor('C:/x/main.mjs'), 'javascript');
  assert.equal(f.langFor('run.ps1'), 'powershell');
  assert.equal(f.langFor('Cargo.toml'), '', 'no TOML grammar: stays plain');
  assert.equal(f.langFor('Makefile'), '');
  assert.deepEqual(f.splitPath('a\\b\\c.js'), { name: 'c.js', dir: 'a\\b' });
  assert.deepEqual(f.splitPath('c.js'), { name: 'c.js', dir: '' });
});

test('a numbered read splits into rows; wrapped lines and stray text do not fool it', () => {
  const read = f.parseNumbered("440\t  background: #64d2ff;\n441\t  box-shadow: 0 0 10px rgba(100, 210, 255,\n0.6);\n442\t}");
  assert.equal(read, null, 'a line with no number in the middle is not a clean read');
  const clean = f.parseNumbered('     1\t\'use strict\';\n     2\t\n     3\tconst a = 1;\r\n');
  assert.deepEqual(clean.rows, [{ n: 1, text: "'use strict';" }, { n: 2, text: '' }, { n: 3, text: 'const a = 1;' }]);
  const offset = f.parseNumbered('440\ta\n441\tb\n\n<system-reminder>\nwhatever\n</system-reminder>');
  assert.equal(offset.rows[0].n, 440);
  assert.deepEqual(offset.tail, ['', '<system-reminder>', 'whatever', '</system-reminder>']);
  assert.equal(f.parseNumbered('1\u2192first\n2\u2192second').rows.length, 2, 'the arrow form');
  assert.equal(f.parseNumbered('plain text\nno numbers'), null);
  assert.equal(f.parseNumbered('1: only\n2: two'), null, 'a "N: text" list needs three consecutive rows');
  assert.equal(f.parseNumbered('1: a\n2: b\n3: c').rows.length, 3);
  assert.equal(f.parseNumbered('1\ta\n3\tb'), null, 'numbers must run on');
});

test('grep matches group by file and keep context lines and gaps', () => {
  const grep = f.parseGrep('ai-chat-panel\\media\\a.js:12:const x = 1;\nai-chat-panel\\media\\a.js-13-  y();\n--\nai-chat-panel\\media\\a.js:40:x++;\nC:\\w\\b.css:7:.a { color: red; }');
  assert.equal(grep.groups.length, 2);
  assert.equal(grep.hits, 3);
  assert.equal(grep.files, 2);
  assert.deepEqual(grep.groups[0].rows.map((row) => row.gap ? 'gap' : `${row.n}${row.context ? 'c' : ''}`), ['12', '13c', 'gap', '40']);
  assert.equal(grep.groups[1].file, 'C:\\w\\b.css');
  assert.equal(grep.groups[1].rows[0].text, '.a { color: red; }');
  assert.equal(f.parseGrep('a.js\nb.js'), null, 'files_with_matches output is a file list');
  assert.equal(f.parseGrep('No matches found'), null);
});

test('a Glob listing is a file list, spaces and all', () => {
  const list = f.parseFileList('presentation\\audit\\audit.py\nC:\\Example Projects\\shot.png\nREADME.md');
  assert.equal(list.items.length, 3);
  assert.deepEqual(list.items[1].target, { type: 'image', value: 'C:\\Example Projects\\shot.png' });
  assert.equal(f.parseFileList('No files found'), null);
  assert.equal(f.parseFileList('src/a.js:12:text\nsrc/b.js:3:more'), null, 'grep lines are not a list');
  assert.equal(f.parseFileList('a.js\nb.js\n(Results are truncated)').tail.length, 1);
});

test('web search results become links plus the summary', () => {
  const text = 'Web search results for query: "liquid glass cursor"\n\nLinks: [{"title":"A [draft]","url":"https://www.example.com/a?x=1"},{"title":"B","url":"https://b.dev/"}]\n\nThe search found things.\n- one';
  const search = f.parseSearch(text);
  assert.equal(search.query, 'liquid glass cursor');
  assert.deepEqual(search.links.map((link) => link.title), ['A [draft]', 'B']);
  assert.equal(search.summary, 'The search found things.\n- one');
  assert.equal(f.hostOf(search.links[0].url), 'example.com');
  assert.equal(f.parseSearch('Links: [not json]'), null);
  assert.equal(f.parseSearch('nothing here'), null);
});

test('terminal colour becomes classes, other escapes vanish, spinners collapse', () => {
  const lines = f.parseAnsi('\u001b[1;31mFAIL\u001b[0m test\n\u001b[32mok\u001b[39m\u001b[2K plain\n\u001b[38;5;200mx\u001b[0m');
  assert.deepEqual(lines[0], [{ text: 'FAIL', cls: 'an-31 an-b' }, { text: ' test', cls: '' }]);
  assert.deepEqual(lines[1].map((segment) => segment.text), ['ok', ' plain']);
  assert.equal(lines[1][0].cls, 'an-32');
  assert.equal(lines[2][0].cls, '', '256-colour is left to the theme');
  assert.equal(f.stripAnsi('\u001b[31mred\u001b[0m'), 'red');
  assert.equal(f.normalize('a\r\nspin 10%\rspin 100%\r\nb'), 'a\nspin 100%\nb');
});

test('commands are unwrapped from their shell and typed', () => {
  assert.deepEqual(f.unwrapCommand('bash', 'git status'), { script: 'git status', lang: 'bash' });
  assert.deepEqual(f.unwrapCommand('PowerShell', 'Get-ChildItem'), { script: 'Get-ChildItem', lang: 'powershell' });
  const wrapped = f.unwrapCommand('command_execution', '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content -LiteralPath a.js"');
  assert.deepEqual(wrapped, { script: 'Get-Content -LiteralPath a.js', lang: 'powershell' });
  assert.equal(f.unwrapCommand('command_execution', '/bin/bash -lc \'ls -la\'').script, 'ls -la');
});

test('log lines get a tone only from their start', () => {
  assert.equal(f.lineTone('npm ERR! code E404'), 'err');
  assert.equal(f.lineTone('  FAIL test/a.test.js'), 'err');
  assert.equal(f.lineTone('TypeError: x is not a function'), 'err');
  assert.equal(f.lineTone('warning: CRLF will be replaced'), 'warn');
  assert.equal(f.lineTone('✔ passes'), 'ok');
  assert.equal(f.lineTone('this mentions error in the middle'), '');
  assert.equal(f.lineTone('Error handling is fine'), '');
});

test('diffs and JSON in command output are recognised', () => {
  const diff = 'diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n c';
  assert.equal(f.looksLikeDiff(diff), true);
  assert.equal(f.looksLikeDiff('- item\n+ item'), false);
  assert.deepEqual(diff.split('\n').map(f.diffTone), ['meta', 'meta', 'meta', 'meta', 'hunk', 'del', 'add', '']);
  assert.equal(f.looksLikeJson('{"message":"Successfully stopped"}'), true);
  assert.equal(f.looksLikeJson('[1, 2'), false);
  assert.equal(f.looksLikeJson('plain'), false);
});

test('Stop cards name what was stopped from JSON, truncated JSON, plain text or fallback id', () => {
  const { toolTarget } = require('../lib/stream-engine.ts');
  const { recordToolEnd } = require('../lib/turn-record.ts');

  assert.equal(toolTarget({ task_id: 'bwclxqqlk' }), 'bwclxqqlk');
  assert.equal(toolTarget({ shell_id: 'sh-42' }), 'sh-42');

  const full = JSON.stringify({
    message: 'Successfully stopped task: bwclxqqlk (/home/user/dev/scratch/halo/verify.sh)',
    task_id: 'bwclxqqlk',
    task_type: 'local_bash',
    command: '/home/user/dev/scratch/halo/verify.sh',
  });
  assert.equal(f.stopTarget(full), '/home/user/dev/scratch/halo/verify.sh');

  // Truncated preview (e.g. long bash loop cut at 1200 chars before the closing quote/brace).
  const truncated = '{"message":"Successfully stopped task: bq54oqqjl (seen=\\"\\"; while true; do sleep 10; done';
  assert.equal(f.stopTarget(truncated, 'bq54oqqjl'), 'seen=""; while true; do sleep 10; done');

  // Subagent / monitor description JSON.
  assert.equal(f.stopTarget(JSON.stringify({ description: 'Watch shard logs', task_id: 't9' })), 'Watch shard logs');

  // Plain-text outputs and fallback when running.
  assert.equal(f.stopTarget('Successfully stopped task: abc (npm test)'), 'npm test');
  assert.equal(f.stopTarget('No task found with ID: missing1'), 'missing1');
  assert.equal(f.stopTarget('', 'b7809vj52'), 'b7809vj52');

  // recordToolEnd persists the stopped command onto the recorded TaskStop event.
  const chat = { messages: [{ role: 'tool', event: { toolId: 't1', name: 'TaskStop', command: 'bwclxqqlk' }, done: false }] };
  recordToolEnd(chat, { toolId: 't1', output: full, error: false });
  assert.equal(chat.messages[0].event.command, '/home/user/dev/scratch/halo/verify.sh');
});

test('tool cards in main.js map Antigravity, Claude, and Codex tools to clean labels and icons', () => {
  const vm = require('node:vm');
  const Module = require('node:module');
  const rawMainSrc = fs.readFileSync(path.join(__dirname, '..', 'webview-src', 'scripts', 'main.ts'), 'utf8');
  const mainSrc = typeof Module.stripTypeScriptTypes === 'function' ? Module.stripTypeScriptTypes(rawMainSrc, { mode: 'strip' }) : rawMainSrc;
  const match = mainSrc.match(/(const SHELL_TOOLS[\s\S]*?function toolDisplayName\([\s\S]*?\n  \})/);
  assert.ok(match, 'found toolKind and toolDisplayName in main.js');
  const context = vm.createContext({});
  vm.runInContext(`${match[1]}; this.toolKind = toolKind; this.toolDisplayName = toolDisplayName;`, context);
  const { toolKind, toolDisplayName } = context;

  assert.equal(toolDisplayName('view_file', toolKind('view_file')), 'View');
  assert.equal(toolKind('view_file'), 'read');
  assert.equal(toolDisplayName('search_web', toolKind('search_web')), 'Web Search');
  assert.equal(toolKind('search_web'), 'web');
  assert.equal(toolDisplayName('manage_task', toolKind('manage_task')), 'ManageTask');
  assert.equal(toolKind('manage_task'), 'task');

  assert.equal(toolDisplayName('run_command', toolKind('run_command')), 'Run');
  assert.equal(toolKind('run_command'), 'shell');
  assert.equal(toolDisplayName('replace_file_content', toolKind('replace_file_content')), 'Edit');
  assert.equal(toolKind('replace_file_content'), 'edit');
  assert.equal(toolDisplayName('write_to_file', toolKind('write_to_file')), 'Edit');
  assert.equal(toolDisplayName('read_url_content', toolKind('read_url_content')), 'Web Fetch');
  assert.equal(toolKind('read_url_content'), 'web');
  assert.equal(toolDisplayName('invoke_subagent', toolKind('invoke_subagent')), 'Subagent');
  assert.equal(toolKind('invoke_subagent'), 'agent');
  assert.equal(toolDisplayName('schedule', toolKind('schedule')), 'Schedule');
  assert.equal(toolKind('schedule'), 'schedule');
  assert.equal(toolDisplayName('generate_image', toolKind('generate_image')), 'Image');
  assert.equal(toolKind('generate_image'), 'image');
  assert.equal(toolDisplayName('ask_question', toolKind('ask_question')), 'Question');
  assert.equal(toolKind('ask_question'), 'question');
  assert.equal(toolDisplayName('update_steps', toolKind('update_steps')), 'Update To-Dos');
  assert.equal(toolKind('update_steps'), 'todo');
});

test('taskCall reads a ManageTask card: what it does, which task, and its state', () => {
  assert.deepEqual(f.taskCall('status npm run check (task-140)', 'Task: c/task-140\nStatus: RUNNING\nLog: file:///x'),
    { title: 'Check task', stop: false, label: 'npm run check', id: 'task-140', state: 'Running', tone: 'run', benign: false });
  const late = f.taskCall('kill npm run check (task-140)', 'cannot kill task "c/task-140": task is not running (status: DONE)');
  assert.equal(late.title, 'Stop task');
  assert.equal(late.state, 'Already finished');
  assert.equal(late.benign, true, 'a stop after the task ended is not a failure');
  assert.deepEqual([f.taskCall('status task-7').id, f.taskCall('status task-7').label], ['task-7', '']);
  assert.equal(f.taskCall('status x', 'Status: DONE').state, 'Finished');
  assert.equal(f.taskCall(''), null);
});

})();

// === Consolidated from tool-quote.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseHunkRanges,
  parseOutputLineRange,
  locateDiffInFileContent,
  formatLineRanges,
  compactDiffSnippet,
  resolveDiffRanges,
} = require('../lib/tool-quote.ts');

test('parseHunkRanges extracts single and multi-hunk new-file line spans', () => {
  const diff = [
    '@@ -10,3 +10,5 @@',
    ' context',
    '+added 1',
    '+added 2',
    '@@ -42,1 +44,1 @@',
    '-old',
    '+new',
  ].join('\n');
  assert.deepEqual(parseHunkRanges(diff), [{ start: 10, end: 14 }, { start: 44, end: 44 }]);
  assert.equal(formatLineRanges(parseHunkRanges(diff)), '10–14, 44');
});

test('locateDiffInFileContent finds exact edited lines on disk for raw -/+ edit diffs', () => {
  const file = [
    'line 1',
    'line 2',
    'body.vscode-light .tv.is-big {',
    '  --code-bg: color-mix(in srgb, #ffffff 48%, var(--chat-bg));',
    '  background: var(--code-bg);',
    '}',
    'line 7',
  ].join('\n');
  const diff = [
    '-old line',
    '+body.vscode-light .tv.is-big {',
    '+  --code-bg: color-mix(in srgb, #ffffff 48%, var(--chat-bg));',
    '+  background: var(--code-bg);',
    '+}',
  ].join('\n');
  const ranges = locateDiffInFileContent(file, diff);
  assert.deepEqual(ranges, [{ start: 3, end: 6 }]);
  assert.equal(formatLineRanges(ranges), '3–6');
});

test('parseOutputLineRange falls back to Gemini starting-at-line output when disk lookup is unavailable', () => {
  const output = 'Made 1 replacement in /repo/style.css starting at line 7374 (+5/-0 lines).';
  const diff = '+a\n+b\n+c\n+d\n+e';
  assert.deepEqual(parseOutputLineRange(output, diff), [{ start: 7374, end: 7378 }]);
  assert.deepEqual(resolveDiffRanges({ diffText: diff, outputText: output, fileContent: '' }), [{ start: 7374, end: 7378 }]);
});

test('compactDiffSnippet caps long diffs cleanly with remaining line count', () => {
  const big = Array.from({ length: 50 }, (_, i) => `+line ${i + 1}`).join('\n');
  const snippet = compactDiffSnippet(big, { maxLines: 5 });
  assert.equal(snippet.split('\n').length, 6);
  assert.match(snippet, /\+45 more lines/);
});

})();

// === Consolidated from tool-targets.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { cardTarget, lineTarget, resultTargets } = require('../webview-src/scripts/tool-targets.ts');

test('a viewed picture previews, whatever the tool is called', () => {
  assert.deepEqual(cardTarget('read', 'C:\\Dev\\clanker-glass\\hover\\a85-dark-recent.png'), { type: 'image', value: 'C:\\Dev\\clanker-glass\\hover\\a85-dark-recent.png' });
  assert.deepEqual(cardTarget('other', '"/tmp/shot.JPG"'), { type: 'image', value: '/tmp/shot.JPG' });
  assert.equal(cardTarget('shell', 'node make.mjs out.png'), null, 'a shell command that mentions a picture is not the picture');
});

test('reads and edits open in the editor; other tools do not guess', () => {
  assert.deepEqual(cardTarget('read', 'ai-chat-panel/extension.js'), { type: 'file', value: 'ai-chat-panel/extension.js' });
  assert.deepEqual(cardTarget('edit', 'C:\\x\\y.css'), { type: 'file', value: 'C:\\x\\y.css' });
  assert.equal(cardTarget('read', 'some text with spaces'), null);
  assert.equal(cardTarget('search', 'src/app.js'), null);
  assert.equal(cardTarget('shell', ''), null);
});

test('web tools open the page', () => {
  assert.deepEqual(cardTarget('web', 'https://example.com/a?b=1'), { type: 'url', value: 'https://example.com/a?b=1' });
  assert.deepEqual(cardTarget('web', 'https://example.com/docs summarise the API'), { type: 'url', value: 'https://example.com/docs' });
  assert.equal(cardTarget('web', 'react hooks tutorial'), null);
});

test('result lines name a file, a line, or a picture', () => {
  assert.deepEqual(lineTarget('ai-chat-panel/lib/file-links.js'), { type: 'file', value: 'ai-chat-panel/lib/file-links.js', line: undefined });
  assert.deepEqual(lineTarget('media/main.js:4433:  function appendToolCard'), { type: 'file', value: 'media/main.js', line: 4433 });
  assert.deepEqual(lineTarget('C:\\p\\a.js:12:x'), { type: 'file', value: 'C:\\p\\a.js', line: 12 });
  assert.deepEqual(lineTarget('out/shot.png'), { type: 'image', value: 'out/shot.png' });
  assert.equal(lineTarget('No matches found'), null);
  assert.equal(lineTarget('https://example.com/x.js'), null);
  assert.equal(resultTargets('a.js:1:x\n\nb.png').length, 3);
});

})();

// === Consolidated from ui-tester.test.js ===
(() => {
// The interface tester's pipeline around the model: triage, what Flash is shown and allowed to do, and what comes back.
// The browser harness has its own test (ui-tester.mjs); here the harness and Flash are fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { InvestigationManager, TESTER_DEFAULTS } = require('../lib/investigation-manager.ts');
const { viewAllowed } = require('../lib/investigation-runner.ts');
const { testCycle, copyMedia, MAX_IMAGES } = require('../lib/investigation-tester.ts');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHwF2zQAAAABJRU5ErkJggg==', 'base64');
const item = (kind, severity, selector, extra = {}) => ({ kind, severity, selector, text: '', rect: { x: 10, y: 20, w: 100, h: 30 }, detail: 'overlaps span.cs-title by 38%', fingerprint: `fp-${kind}-${selector}`, isNew: true, ...extra });
const state = (id, findings = [], extra = {}) => ({ id, scenario: id.split('@')[0], width: Number(id.split('@')[1]), findings, aria: 'same', pixel: { status: 'same' }, shot: null, crop: null, ...extra });

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-uitester-test-'));
  const root = path.join(dir, 'project'); fs.mkdirSync(path.join(root, 'ai-chat-panel', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ai-chat-panel', 'lib', 'a.js'), 'module.exports = 1;\n'); fs.writeFileSync(path.join(root, 'package.json'), '{}');
  execFileSync('git', ['init', '-q'], { cwd: root }); execFileSync('git', ['add', '-A'], { cwd: root });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, root, job: { id: 'job-1', root, model: 'gemini-3.8-flash-high', fingerprints: {}, limits: { ...TESTER_DEFAULTS } }, run: { id: 'run-1', topic: 'interface testing' } };
}
/** A harness that writes the report it was told to, the way run.mjs does (--out, --baseline, --accept staging). */
function fakeHarness(states, { needsVision = [] } = {}) {
  const calls = [];
  const execute = async (command, args) => {
    const out = args.find(arg => arg.startsWith('--out=')).slice(6); calls.push(args);
    for (const dir of ['crops', 'shots', path.join('next-baseline')]) fs.mkdirSync(path.join(out, dir), { recursive: true });
    for (const s of states) for (const [key, folder] of [['crop', 'crops'], ['shot', 'shots']]) if (s[key]) fs.writeFileSync(path.join(out, folder, s[key]), PNG);
    fs.writeFileSync(path.join(out, 'next-baseline', 'known.json'), '["fp"]');
    const count = key => states.filter(s => s[key]).length;
    const summary = { states: states.length, errors: 0, warnings: 0, newFindings: 0, pictureChanges: states.filter(s => s.pixel.status === 'changed').length, treeChanges: states.filter(s => s.aria === 'changed').length, recorded: count('never') };
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ summary, needsVision, states }));
    fs.writeFileSync(path.join(out, 'report.md'), '# Interface test report\n');
    return { code: 0, output: '', stderr: '' };
  };
  return { execute, calls };
}
const context = (p, signal = new AbortController().signal) => ({ job: p.job, run: p.run, directory: path.join(p.dir, 'storage', 'investigations', p.run.id), signal, onProgress: stage => (context.stages ||= []).push(stage) });

test('a quiet night uses no model, adopts the new baseline, and the same source is then skipped', async t => {
  const p = project(t); const harness = fakeHarness([state('chat-empty@420')]);
  const flash = async () => { throw new Error('Flash must not run'); };
  const result = await testCycle(context(p), { execute: harness.execute, flash });
  assert.equal(result.tokens, 0); assert.deepEqual(result.findings, []); assert.match(result.summary, /No model was used/);
  assert.ok(fs.existsSync(path.join(p.dir, 'storage', 'investigations', 'workspaces', 'job-1', 'ui-baselines', 'known.json')), 'baseline adopted after the report');
  assert.deepEqual(harness.calls[0].filter(arg => arg === '--accept'), ['--accept']);
  p.job.fingerprints['interface testing'] = result.fingerprint;
  assert.deepEqual(await testCycle(context(p), { execute: harness.execute, flash }), { skipped: true, reason: 'No new source since the last interface test' });
});

test('new measured problems go to Flash as crops with one read-only tool; dismissed ones are dropped and its own issues are cited', async t => {
  const p = project(t);
  const overlap = item('overlap', 'error', 'div.inv-job > span.cs-tag'), clipped = item('clipped-text', 'warn', 'p.cs-desc', { text: 'Waiting', detail: 'text needs 400px, box is 288px' });
  const states = [state('loops-loop@320', [overlap, clipped], { crop: 'loops-loop_320.png' })];
  const harness = fakeHarness(states, { needsVision: ['loops-loop@320'] });
  let seen;
  const flash = async args => {
    seen = args;
    return { tokens: 14000, report: { summary: 'ok', verdicts: [{ id: overlap.fingerprint, verdict: 'real', reason: 'The tag covers the title.' }, { id: clipped.fingerprint, verdict: 'false-positive', reason: 'The text is fully visible.' }],
      issues: [{ image: 'img-1.png', title: 'Tag too close to the edge', severity: 'low', observed: 'The tag touches the card border.', expected: 'Padding around the tag.' }] } };
  };
  const result = await testCycle(context(p), { execute: harness.execute, flash });
  assert.deepEqual(seen.tools, ['view_file']); assert.equal(seen.maxViews, 1); assert.equal(seen.readRoot, path.join(p.dir, 'storage', 'investigations', 'run-1', 'vision'));
  assert.ok(seen.prompt.includes(path.join(seen.readRoot, 'img-1.png')) && seen.prompt.includes(`id=${overlap.fingerprint}`) && !seen.prompt.includes('source excerpts'));
  assert.ok(fs.existsSync(path.join(seen.readRoot, 'img-1.png')));
  assert.equal(result.tokens, 14000);
  assert.deepEqual(result.findings.map(f => f.severity), ['high', 'low']);
  assert.match(result.findings[0].uncertainty, /judged this real/); assert.match(result.findings[0].reproduction, /--only=loops-loop \(width 320px\)/);
  assert.match(result.summary, /1 dismissed as false positives/);
  const handoff = fs.readFileSync(path.join(p.dir, 'storage', 'investigations', 'run-1', 'handoff.md'), 'utf8');
  assert.ok(handoff.includes('run.mjs --only=loops-loop') && handoff.includes('you do not need the pictures'));
  assert.deepEqual(context.stages.slice(-4), ['capture', 'triage', 'vision', 'report']);
});

test('known problems are not re-reported and a changed picture alone reaches Flash', async t => {
  const p = project(t);
  const known = item('overlap', 'error', 'div.x', { isNew: false });
  const states = [state('settings-general@420', [known], { pixel: { status: 'changed', ratio: 0.02, bbox: { x: 1, y: 2, w: 30, h: 40 } }, crop: 'a.png' })];
  const harness = fakeHarness(states, { needsVision: ['settings-general@420'] });
  let prompt = '';
  const result = await testCycle(context(p), { execute: harness.execute, flash: async args => { prompt = args.prompt; return { tokens: 9000, report: { summary: 'clean', verdicts: [], issues: [] } }; } });
  assert.deepEqual(result.findings, []); assert.match(prompt, /picture changed since the last accepted run: 2\.00%/); assert.ok(!prompt.includes('measured id='));
});

test('at most eight pictures are sent, the worst states first', async t => {
  const p = project(t);
  const states = Array.from({ length: 12 }, (_, n) => state(`s${n}@420`, [item('overlap', n === 11 ? 'error' : 'warn', `div.n${n}`)], { crop: `c${n}.png` }));
  const harness = fakeHarness(states, { needsVision: states.map(s => s.id) });
  let seen;
  await testCycle(context(p), { execute: harness.execute, flash: async args => { seen = args; return { tokens: 1, report: { summary: '', verdicts: [], issues: [] } }; } });
  assert.equal(MAX_IMAGES, 8); assert.equal(seen.maxViews, 8);
  assert.equal(seen.prompt.match(/open with view_file/g).length, 8); assert.ok(seen.prompt.indexOf('(s11@420)') < seen.prompt.indexOf('(s0@420)'));
});

test('a failed or ungrounded visual pass keeps measured problems and usage without claiming a completed review', async t => {
  for (const [expectedTokens, flash] of [[null, async () => { throw new Error('Flash did not return a completed diagnostic report.'); }],
    [5, async () => ({ tokens: 5, report: { summary: '', verdicts: [], issues: [{ image: 'img-9.png', title: 't', severity: 'low', observed: 'o', expected: 'e' }] } })],
    [5, async () => ({ tokens: 5, report: { summary: '', verdicts: [{ id: 'invented', verdict: 'real', reason: 'r' }], issues: [] } })],
    [171507, async () => { throw Object.assign(new Error('Measured token allowance reached.'), { tokenUsage: 171507 }); }]]) {
    const p = project(t); const states = [state('a@420', [item('overlap', 'error', 'div.a')], { crop: 'a.png' })];
    const result = await testCycle(context(p), { execute: fakeHarness(states, { needsVision: ['a@420'] }).execute, flash });
    assert.equal(result.findings.length, 1); assert.match(result.findings[0].uncertainty, /no model looked/);
    assert.equal(result.tokens, expectedTokens); assert.match(result.questions[0], /Visual review failed/);
    assert.equal(result.reviewIncomplete, true); assert.match(result.summary, /Visual review incomplete/);
    assert.doesNotMatch(result.summary, /pictures? reviewed by Flash/);
    assert.equal(fs.existsSync(path.join(p.dir, 'storage', 'investigations', 'workspaces', p.job.id, 'ui-baselines')), false, 'an incomplete review must not accept a baseline');
  }
});

test('the frozen interface includes vendor assets larger than two megabytes', t => {
  const p = project(t); const media = path.join(p.root, 'ai-chat-panel', 'media', 'vendor', 'shiki');
  fs.mkdirSync(media, { recursive: true });
  const bundle = Buffer.alloc(2272591, 'x'); fs.writeFileSync(path.join(media, 'shiki.bundle.js'), bundle);
  const checkout = path.join(p.dir, 'snapshot'); copyMedia(p.root, checkout);
  assert.deepEqual(fs.readFileSync(path.join(checkout, 'ai-chat-panel', 'media', 'vendor', 'shiki', 'shiki.bundle.js')), bundle);
});

test('a media-only change invalidates the interface fingerprint', async t => {
  const p = project(t); const media = path.join(p.root, 'ai-chat-panel', 'media'); fs.mkdirSync(media);
  const file = path.join(media, 'icon.png'); fs.writeFileSync(file, PNG);
  const harness = fakeHarness([state('chat-empty@420')]);
  const deps = { execute: harness.execute, flash: async () => assert.fail('no visual change') };
  const first = await testCycle(context(p), deps); p.job.fingerprints[p.run.topic] = first.fingerprint;
  fs.appendFileSync(file, 'changed'); p.run.id = 'run-2';
  const second = await testCycle(context(p), deps);
  assert.notEqual(first.fingerprint, second.fingerprint); assert.equal(harness.calls.length, 2);
});

test('cancelling stops the cycle and leaves the old baseline in place', async t => {
  const p = project(t); const controller = new AbortController();
  const states = [state('a@420', [item('overlap', 'error', 'div.a')], { crop: 'a.png' })];
  await assert.rejects(testCycle(context(p, controller.signal), { execute: fakeHarness(states, { needsVision: ['a@420'] }).execute, flash: async () => { controller.abort(new Error('Stopped by user')); throw new Error('cut'); } }), /cut/);
  assert.ok(!fs.existsSync(path.join(p.dir, 'storage', 'investigations', 'workspaces', 'job-1', 'ui-baselines')));
});

test('a missing harness report is a failed run with the reason, not a silent pass', async t => {
  const p = project(t);
  await assert.rejects(testCycle(context(p), { execute: async () => ({ code: 1, output: '', stderr: 'browserType.launch: Executable does not exist' }), flash: async () => ({}) }), /produced no report: browserType\.launch/);
});

test('Flash may open only PNG pictures inside its scratch folder, and nothing else', () => {
  const root = path.join(os.tmpdir(), 'clanker-vision');
  const view = (file, name = 'view_file') => ({ step_update: { step_type: 'tool', tool_name: name, tool_info: { parameters: { AbsolutePath: file, StartLine: 1 } } } });
  assert.equal(viewAllowed(view(path.join(root, 'img-1.png')), root), true);
  assert.equal(viewAllowed(view(path.join(root, '..', 'secret.png')), root), false);
  assert.equal(viewAllowed(view(path.join(root, 'notes.txt')), root), false);
  assert.equal(viewAllowed(view(path.join(root, 'img-1.png'), 'run_command'), root), false);
  assert.equal(viewAllowed(view(path.join(root, 'img-1.png')), null), false, 'no folder, no reading');
  assert.equal(viewAllowed({ step_update: { step_type: 'tool', tool_name: 'view_file', tool_info: { parameters: {} } } }, root), false, 'a read with no path is refused');
});

test('a tester task gets its own small allowance and unknown recipes are still rejected', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-uitester-mgr-'));
  const root = path.join(dir, 'p'); fs.mkdirSync(root);
  const manager = new InvestigationManager({ storageDir: path.join(dir, 'storage'), projects: { get: () => ({ id: 'p', root }) }, availableModels: () => [], readQuota: async () => null, runner: async () => ({}) });
  t.after(() => { manager.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const job = manager.create({ projectId: 'p', recipe: 'tester' });
  assert.equal(job.recipe, 'tester'); assert.equal(job.limits.maxTokensPerRun, 60000); assert.equal(job.limits.maxRunMinutes, 15);
  assert.equal(manager.snapshot().testerDefaults.maxTokensPerRun, 60000); assert.ok(manager.snapshot().recipes.includes('tester'));
  assert.throws(() => manager.create({ projectId: 'p', recipe: 'nope' }), /Unknown investigation recipe/);
});

})();

// === Consolidated from unrendered-tracker.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tracker = require('../lib/unrendered-tracker.ts');
const { StreamEngine } = require('../lib/stream-engine.ts');

test('detects unmapped events, dropped blocks, and empty tool targets across all 4 providers without leaking content', () => {
  tracker.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-unrendered-'));
  try {
    tracker.configure({ sessionDir: dir, flagInChat: () => true });

    // Claude: unknown block type, unknown non-text tool_result block (audio), unknown system subtype.
    const secret = 'SUPER_SECRET_TOKEN_12345';
    const claudeUnknownBlock = tracker.record('claude', {
      type: 'assistant',
      message: { content: [{ type: 'text', text: secret }, { type: 'citation_card', payload: secret }] },
    }, { type: 'delta', text: secret });
    assert.equal(claudeUnknownBlock?.kind, 'dropped_block');
    assert.match(claudeUnknownBlock.signature, /citation_card/);

    const claudeAudioResult = tracker.record('claude', {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'audio', source: { data: secret } }] }] },
    }, { type: 'tool_end', toolId: 't1', output: '' });
    assert.equal(claudeAudioResult?.kind, 'dropped_block');
    assert.match(claudeAudioResult.signature, /audio/);

    const claudeFutureSystem = tracker.record('claude', { type: 'system', subtype: 'future_feature', output: secret }, null);
    assert.equal(claudeFutureSystem?.kind, 'unmapped_event');
    assert.equal(claudeFutureSystem.signature, 'system:future_feature');

    // Rendered multi-block Claude turns and inline image tool results must NOT be flagged.
    assert.equal(tracker.record('claude', {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Checking' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
    }, [{ type: 'delta', text: 'Checking' }, { type: 'tool_start', toolId: 't1', name: 'Bash', command: 'ls' }]), null);
    assert.equal(tracker.record('claude', {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }] },
    }, { type: 'tool_end', toolId: 't1', output: '', images: [{ mime: 'image/png', data: 'AAAA' }] }), null);

    // Codex: unknown future item types & app-server methods.
    const codexFutureItem = tracker.record('codex', { type: 'item.completed', item: { id: 'i1', type: 'future_widget', query: secret } }, null);
    assert.equal(codexFutureItem?.kind, 'unmapped_event');
    assert.equal(codexFutureItem.signature, 'item.completed:future_widget');

    const codexFutureMethod = tracker.record('codex', { __appServer: true, method: 'turn/future/updated', params: { step: secret } }, null);
    assert.equal(codexFutureMethod?.kind, 'unmapped_event');
    assert.equal(codexFutureMethod.signature, 'turn/future/updated');

    // Gemini / agy: empty tool target on renamed parameter & unknown step_type.
    const agyEmpty = tracker.record('gemini', {
      event: 'step_update',
      step_update: { step_type: 'tool', step_index: 3, state: 'ACTIVE', tool_name: 'new_viewer', tool_info: { parameters: { DocumentSecretPath: secret } } },
    }, { type: 'tool_start', toolId: 'step-3', name: 'new_viewer', command: '', file: '' });
    assert.equal(agyEmpty?.kind, 'empty_tool_target');
    assert.equal(agyEmpty.signature, 'new_viewer(DocumentSecretPath)');

    const agyNewStep = tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'artifact_preview', content: secret } }, null);
    assert.equal(agyNewStep?.kind, 'unmapped_event');
    assert.equal(agyNewStep.signature, 'step_update:artifact_preview');

    // Copilot: unknown event & audio tool result (images are now rendered and not flagged).
    const copilotUnknown = tracker.record('copilot', { type: 'session.future_event', data: { title: secret } }, null);
    assert.equal(copilotUnknown?.kind, 'unmapped_event');
    const copilotAudio = tracker.record('copilot', { type: 'tool.execution_complete', data: { toolCallId: 'c1', result: { contents: [{ type: 'audio', data: secret }] } } }, { type: 'tool_end', toolId: 'c1', output: '[Audio output]' });
    assert.equal(copilotAudio?.kind, 'dropped_block');

    // Benign housekeeping events must NOT be flagged (including live Gemini step wrappers & Codex compaction).
    assert.equal(tracker.record('claude', { type: 'ping' }, null), null);
    assert.equal(tracker.record('claude', { type: 'system', subtype: 'hook_response', outcome: 'success' }, null), null);
    assert.equal(tracker.record('codex', { type: 'turn.started' }, null), null);
    assert.equal(tracker.record('codex', { type: 'item.started', item: { type: 'reasoning' } }, null), null);
    assert.equal(tracker.record('codex', { __appServer: true, method: 'thread/compacted', params: {} }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'text', text_delta: '' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'system_message', state: 'DONE' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'user_input', state: 'DONE' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'checkpoint', state: 'ACTIVE' } }, null), null);
    assert.equal(tracker.record('copilot', { type: 'assistant.usage', data: { inputTokens: 10 } }, null), null);
    assert.equal(tracker.record('copilot', { type: 'session.title_changed', data: { title: 'Hi' } }, null), null);

    // Deduplication increments count without creating duplicate entries.
    const again = tracker.record('codex', { type: 'item.completed', item: { id: 'i2', type: 'future_widget', query: 'another' } }, null);
    assert.equal(again?.isNew, false);
    const snap = tracker.snapshot();
    assert.equal(snap.find((e) => e.signature === 'item.completed:future_widget').count, 2);

    // Persist to disk and verify zero raw content leaked.
    const wikiFile = path.join(dir, 'provider-outputs-wiki.md');
    fs.writeFileSync(wikiFile, '# Wiki\n<!-- AUTO-FLAGGED-START -->\nold\n<!-- AUTO-FLAGGED-END -->\n', 'utf8');
    tracker.configure({ wikiPath: wikiFile });
    tracker.flush();
    const rawDisk = fs.readFileSync(path.join(dir, 'unrendered-events.json'), 'utf8');
    assert.equal(rawDisk.includes(secret), false, 'never writes prompt/content values to disk');
    const parsed = JSON.parse(rawDisk);
    assert.equal(parsed.entries.length, 9);
    const wikiDisk = fs.readFileSync(wikiFile, 'utf8');
    assert.equal(wikiDisk.includes(secret), false, 'wiki sync never leaks raw prompt/secret values');
    assert.match(wikiDisk, /`item\.completed:future_widget`/);
    assert.match(wikiDisk, /`step_update:artifact_preview`/);
  } finally {
    tracker.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('StreamEngine emits one unrendered flag per unique signature per turn when flagInChat is on', () => {
  tracker.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-unrendered-engine-'));
  try {
    let flagOn = true;
    tracker.configure({ sessionDir: dir, flagInChat: () => flagOn });
    const engine = new StreamEngine({ cwd: dir });
    const events = [];
    engine.on('event', (ev) => events.push(ev));

    engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: '1', type: 'future_widget', query: 'foo' } }), 'codex');
    engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: '2', type: 'future_widget', query: 'bar' } }), 'codex');
    const flagged = events.filter((e) => e.type === 'unrendered');
    assert.equal(flagged.length, 1, 'deduplicated once per turn in chat');
    assert.equal(flagged[0].signature, 'item.completed:future_widget');

    // When flagInChat is off, nothing is emitted to chat, while the ledger still counts it.
    flagOn = false;
    engine.turnUnrendered = new Set();
    engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: '3', type: 'future_modal', name: 'x' } }), 'codex');
    assert.equal(events.filter((e) => e.type === 'unrendered').length, 1);
    assert.ok(tracker.snapshot().some((e) => e.signature === 'item.completed:future_modal'));
    engine.dispose();
  } finally {
    tracker.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

})();

// === Consolidated from workspace-sync.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectRegistry } = require('../lib/projects.ts');
const { createWorkspaceProjectSync, isWorktreeWindow, planWorkspaceUpdate } = require('../lib/workspace-sync.ts');

function makeFixture(t, { initialFolders = [], enabled = true, canRemove = () => true, worktreeRoot } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ws-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const sessionDir = path.join(tmp, 'session');
  const projects = new ProjectRegistry(sessionDir);
  const dirs = {};
  const mkDir = (name) => {
    const dir = path.join(tmp, 'repos', name);
    fs.mkdirSync(dir, { recursive: true });
    dirs[name] = dir;
    return dir;
  };

  let workspaceFolders = initialFolders.map(({ name, dir }) => ({
    uri: { fsPath: dir },
    name,
  }));
  const calls = [];
  const warnings = [];
  const changes = [];
  let beforeCount = 0;
  let sync;

  const vscode = {
    Uri: { file: (fsPath) => ({ fsPath }) },
    workspace: {
      get workspaceFolders() { return workspaceFolders; },
      set workspaceFolders(next) { workspaceFolders = next; },
      updateWorkspaceFolders(start, deleteCount, ...toAdd) {
        calls.push({ start, deleteCount, toAdd: toAdd.map(f => ({ path: f.uri.fsPath, name: f.name })) });
        const removed = workspaceFolders.slice(start, start + deleteCount);
        const added = toAdd.map(f => ({ uri: { fsPath: f.uri.fsPath }, name: f.name }));
        workspaceFolders = [
          ...workspaceFolders.slice(0, start),
          ...added,
          ...workspaceFolders.slice(start + deleteCount),
        ];
        // Mimic VS Code emitting onDidChangeWorkspaceFolders after updateWorkspaceFolders.
        this._lastEvent = { added, removed };
        return true;
      },
    },
  };

  sync = createWorkspaceProjectSync({
    vscode,
    projects,
    isEnabled: () => enabled,
    beforeUpdate: () => { beforeCount++; },
    canRemoveProject: canRemove,
    onProjectsChanged: (info) => { changes.push(info); },
    notifyWarning: (msg) => { warnings.push(msg); },
    worktreeRoot: worktreeRoot || path.join(tmp, 'worktrees'),
  });
  t.after(() => sync.dispose());

  return {
    tmp,
    projects,
    vscode,
    sync,
    mkDir,
    calls,
    warnings,
    changes,
    get beforeCount() { return beforeCount; },
    setEnabled: (val) => { enabled = val; },
    emitLastUpdate: () => sync.handleWorkspaceChange(vscode.workspace._lastEvent),
  };
}

test('startup sync appends missing Clanker projects in one call without touching index 0 or planning projects', async (t) => {
  const f = makeFixture(t);
  const visor = f.mkDir('Visor');
  const clanker = f.mkDir('Clanker-Controller');
  const portfolio = f.mkDir('portfolio-2026');
  const ebTech = f.mkDir('e-b-tech-website');

  f.projects.add('2026', portfolio);
  f.projects.add('Visor', visor);
  f.projects.add('Clanker Controller', clanker);
  f.projects.add('E&B Tech Website', ebTech);
  f.projects.add('RPLS', null); // planning-only project has no folder

  // Explorer currently only has Visor + Clanker Controller (exact user scenario).
  f.vscode.workspace.workspaceFolders = [
    { uri: { fsPath: visor }, name: 'Visor' },
    { uri: { fsPath: clanker }, name: 'Clanker Controller' },
  ];

  const res = f.sync.syncToWorkspace();
  assert.equal(res.changed, true);
  assert.equal(res.ok, true);
  assert.equal(f.beforeCount, 1);
  assert.equal(f.calls.length, 1, 'all missing projects are added in a single updateWorkspaceFolders call');
  assert.equal(f.calls[0].start, 2, 'keeps index 0 and 1 untouched to avoid restarting the extension host');
  assert.equal(f.calls[0].deleteCount, 0);
  assert.deepEqual(f.calls[0].toAdd.map(x => x.name), ['2026', 'E&B Tech Website']);

  // Own echo event does not mutate projects.json or trigger another update.
  const echo = await f.emitLastUpdate();
  assert.equal(echo.own, true);
  assert.equal(f.projects.list().length, 5, 'planning project RPLS stays untouched');

  // Calling sync again when already in sync is a complete no-op.
  const again = f.sync.syncToWorkspace();
  assert.equal(again.changed, false);
  assert.equal(f.calls.length, 1);
});

test('Clanker rename, relocate, and remove mirror cleanly to VS Code Explorer', async (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const b = f.mkDir('B');
  const bMoved = f.mkDir('B-moved');
  const c = f.mkDir('C');

  const pA = f.projects.add('Alpha', a);
  const pB = f.projects.add('Beta', b);
  const pC = f.projects.add('Gamma', c);

  f.sync.syncToWorkspace();
  await f.emitLastUpdate();
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha', 'Beta', 'Gamma']);

  // Rename Beta -> Beta Renamed in-place (index 1 only).
  f.projects.update(pB.id, { name: 'Beta Renamed' });
  f.sync.syncToWorkspace();
  assert.equal(f.calls.at(-1).start, 1);
  assert.equal(f.calls.at(-1).deleteCount, 1);
  assert.equal(f.calls.at(-1).toAdd[0].name, 'Beta Renamed');
  await f.emitLastUpdate();

  // Relocate Beta Renamed from b -> bMoved in-place (index 1 only).
  f.projects.update(pB.id, { root: bMoved });
  f.sync.syncToWorkspace({ replaced: [{ from: b, to: bMoved }] });
  assert.equal(f.calls.at(-1).start, 1);
  assert.equal(f.calls.at(-1).deleteCount, 1);
  assert.equal(f.calls.at(-1).toAdd[0].path, fs.realpathSync.native(bMoved));
  await f.emitLastUpdate();

  // Remove Beta Renamed -> removed at index 1 only.
  f.projects.remove(pB.id);
  f.sync.syncToWorkspace({ removeRoots: [bMoved] });
  assert.equal(f.calls.at(-1).start, 1);
  assert.equal(f.calls.at(-1).deleteCount, 1);
  assert.equal(f.calls.at(-1).toAdd.length, 0);
  await f.emitLastUpdate();
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha', 'Gamma']);
  assert.ok(f.projects.get(pA.id) && f.projects.get(pC.id));
});

test('VS Code Explorer add, rename, and remove mirror cleanly back to Clanker projects', async (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const b = f.mkDir('B');
  const pA = f.projects.add('Alpha', a);
  f.vscode.workspace.workspaceFolders = [{ uri: { fsPath: a }, name: 'Alpha' }];

  // User adds B in VS Code Explorer.
  f.vscode.workspace.workspaceFolders.push({ uri: { fsPath: b }, name: 'Beta' });
  const addRes = await f.sync.handleWorkspaceChange({ added: [{ uri: { fsPath: b }, name: 'Beta' }], removed: [] });
  assert.equal(addRes.own, false);
  assert.equal(addRes.added.length, 1);
  assert.equal(f.projects.list().length, 2);

  // User renames Alpha -> Alpha Two in .code-workspace (VS Code emits same path in removed & added).
  f.vscode.workspace.workspaceFolders[0] = { uri: { fsPath: a }, name: 'Alpha Two' };
  const renRes = await f.sync.handleWorkspaceChange({
    removed: [{ uri: { fsPath: a }, name: 'Alpha' }],
    added: [{ uri: { fsPath: a }, name: 'Alpha Two' }],
  });
  assert.equal(renRes.renamed.length, 1);
  assert.equal(f.projects.get(pA.id).name, 'Alpha Two', 'preserves project identity on Explorer rename');
  assert.equal(f.projects.list().length, 2);

  // User removes Beta from VS Code Explorer -> unregistered from Clanker.
  f.vscode.workspace.workspaceFolders = [{ uri: { fsPath: a }, name: 'Alpha Two' }];
  const remRes = await f.sync.handleWorkspaceChange({
    added: [],
    removed: [{ uri: { fsPath: b }, name: 'Beta' }],
  });
  assert.equal(remRes.removed.length, 1);
  assert.deepEqual(f.projects.list().map(p => p.name), ['Alpha Two']);
});

test('removing a folder from Explorer with a running chat keeps the project and restores Explorer', async (t) => {
  let busyId = null;
  const f = makeFixture(t, { canRemove: (project) => project.id !== busyId });
  const a = f.mkDir('A');
  const pA = f.projects.add('Alpha', a);
  busyId = pA.id;
  f.vscode.workspace.workspaceFolders = [];

  const res = await f.sync.handleWorkspaceChange({
    added: [],
    removed: [{ uri: { fsPath: a }, name: 'Alpha' }],
  });
  assert.equal(res.removed.length, 0);
  assert.ok(f.projects.get(pA.id), 'running project stays registered');
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /running work/);
  assert.equal(f.vscode.workspace.workspaceFolders.length, 1, 'restored back into Explorer');
});

test('overlapping sync calls queue until onDidChangeWorkspaceFolders arrives', async (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const b = f.mkDir('B');
  f.projects.add('Alpha', a);

  const first = f.sync.syncToWorkspace();
  assert.equal(first.changed, true);
  assert.equal(f.calls.length, 1);

  // Second mutation arrives before VS Code emits onDidChangeWorkspaceFolders for the first.
  f.projects.add('Beta', b);
  const second = f.sync.syncToWorkspace();
  assert.equal(second.queued, true);
  assert.equal(f.calls.length, 1, 'does not call updateWorkspaceFolders twice before confirmation');

  // Once the first event arrives, the queued sync flushes automatically.
  await f.emitLastUpdate();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha', 'Beta']);
});

test('isolated /worktree open windows neither import into projects nor pull all projects into Explorer', async (t) => {
  const f = makeFixture(t);
  const wtRoot = path.join(f.tmp, 'worktrees');
  const wtFolder = path.join(wtRoot, 'clanker', 'fix-bug');
  fs.mkdirSync(wtFolder, { recursive: true });
  const repo = f.mkDir('Repo');
  f.projects.add('Repo', repo);

  f.vscode.workspace.workspaceFolders = [{ uri: { fsPath: wtFolder }, name: 'fix-bug' }];
  assert.equal(isWorktreeWindow(f.vscode.workspace.workspaceFolders, wtRoot), true);
  assert.deepEqual(f.sync.importWorkspaceFolders(), []);
  assert.equal(f.projects.list().length, 1, 'worktree folder is not registered as a project');

  const res = f.sync.syncToWorkspace();
  assert.equal(res.skipped, true);
  assert.equal(f.calls.length, 0);
});

test('disabling syncWorkspaceFolders preserves project names and still allows manual sync', async (t) => {
  const f = makeFixture(t, { enabled: false });
  const a = f.mkDir('A');
  const project = f.projects.add('Alpha', a);

  await f.sync.handleWorkspaceChange({
    removed: [{ uri: { fsPath: a }, name: 'Alpha' }],
    added: [{ uri: { fsPath: a }, name: 'Editor label' }],
  });
  assert.equal(f.projects.get(project.id).name, 'Alpha');

  assert.equal(f.sync.syncToWorkspace().skipped, true);
  assert.equal(f.calls.length, 0);

  assert.equal(f.sync.syncToWorkspace({ force: true }).changed, true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha']);
});

test('planWorkspaceUpdate returns null when Explorer and Clanker already match', (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const cur = [{ uri: { fsPath: a }, name: 'Alpha' }];
  const desired = [{ id: '1', name: 'Alpha', root: a, key: process.platform === 'win32' ? fs.realpathSync.native(a).toLowerCase() : fs.realpathSync.native(a) }];
  assert.equal(planWorkspaceUpdate(cur, desired), null);
});

})();

// === Consolidated from compare-gaps.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const turnDiff = require('../lib/turn-diff.ts');
const localReview = require('../lib/local-review.ts');
const lifecycleHooks = require('../lib/lifecycle-hooks.ts');
const customAgents = require('../lib/custom-agents.ts');
const projectMemory = require('../lib/project-memory.ts');
const repoTrust = require('../lib/repo-trust.ts');
const { StreamEngine } = require('../lib/stream-engine.ts');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_COUNT: undefined } }).trim();
}

function makeTempRepo(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gaps-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
  return dir;
}

test('per-hunk diff extracts multiple hunks and reverts only the chosen hunk', (t) => {
  const repo = makeTempRepo(t);
  const file = path.join(repo, 'app.js');
  const lines = Array.from({ length: 24 }, (_, i) => `const line${i + 1} = ${i + 1};`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);

  const snapshot = git(['rev-parse', 'HEAD'], repo);

  const edited = lines.slice();
  edited[1] = 'const line2 = 200; // hunk 1';
  edited[20] = 'const line21 = 2100; // hunk 2';
  fs.writeFileSync(file, edited.join('\n') + '\n');

  const hunks = turnDiff.fileHunks(repo, snapshot, 'app.js');
  assert.equal(hunks.length, 2, 'two separated edits produce two hunks');

  const res = turnDiff.revertFileHunk(repo, snapshot, 'app.js', 0);
  assert.equal(res.ok, true);
  assert.equal(turnDiff.fileHunks(repo, snapshot, 'app.js').length, 1);

  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /const line2 = 2;/, 'first hunk reverted');
  assert.match(after, /const line21 = 2100; \/\/ hunk 2/, 'second hunk preserved');
});

test('local /review builds a ranked diff prompt for working-tree, staged, and last commit', (t) => {
  const repo = makeTempRepo(t);
  const file = path.join(repo, 'util.js');
  fs.writeFileSync(file, 'module.exports = () => 1;\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);
  fs.writeFileSync(file, 'module.exports = () => 1.5;\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'bump'], repo);

  const last = localReview.buildReviewPrompt(repo, '');
  assert.equal(last.ok, true, 'falls back to last commit diff when working tree is clean');

  fs.writeFileSync(file, 'module.exports = () => 2;\n');
  const wt = localReview.buildReviewPrompt(repo, '');
  assert.equal(wt.ok, true);
  assert.match(wt.label, /working tree/i);
  assert.match(wt.prompt, /\*\*P0\*\* \(critical/);
  assert.match(wt.prompt, /\+module\.exports = \(\) => 2;/);

  git(['add', 'util.js'], repo);
  const staged = localReview.buildReviewPrompt(repo, 'staged');
  assert.equal(staged.ok, true);
  assert.match(staged.label, /staged/i);
});

test('lifecycle hooks block secrets on PrePrompt and respect allowCommands gating', (t) => {
  const repo = makeTempRepo(t);
  lifecycleHooks.addPresetHook(repo, 'secret-guard');
  const loaded = lifecycleHooks.loadHooks(repo);
  assert.equal(loaded.hooks.length, 1);

  const safe = lifecycleHooks.evaluateHooks(loaded.hooks, { event: 'PrePrompt', subject: 'refactor the sidebar', cwd: repo, allowCommands: false });
  assert.equal(safe.blocked, false);

  const leaked = lifecycleHooks.evaluateHooks(loaded.hooks, { event: 'PrePrompt', subject: 'use key sk-1234567890abcdefghijklmno', cwd: repo, allowCommands: false });
  assert.equal(leaked.blocked, true);
  assert.match(leaked.reason, /Secret guard/i);

  lifecycleHooks.toggleHook(repo, loaded.hooks[0].id);
  const disabled = lifecycleHooks.loadHooks(repo);
  assert.equal(lifecycleHooks.evaluateHooks(disabled.hooks, { event: 'PrePrompt', subject: 'sk-1234567890abcdefghijklmno', cwd: repo }).blocked, false);

  lifecycleHooks.saveHooks(repo, [{ id: 'cmd-1', event: 'PrePrompt', name: 'fail-cmd', action: 'run', command: 'exit 1', enabled: true }]);
  const untrusted = lifecycleHooks.evaluateHooks(lifecycleHooks.loadHooks(repo).hooks, { event: 'PrePrompt', subject: 'hello', cwd: repo, allowCommands: false });
  assert.equal(untrusted.blocked, false, 'shell command hook skipped when repo is untrusted');
  const trusted = lifecycleHooks.evaluateHooks(lifecycleHooks.loadHooks(repo).hooks, { event: 'PrePrompt', subject: 'hello', cwd: repo, allowCommands: true });
  assert.equal(trusted.blocked, true, 'failing PrePrompt shell hook blocks when repo is trusted');
});

test('custom .agent.md profiles parse YAML frontmatter and discover across directories', (t) => {
  const repo = makeTempRepo(t);
  const saved = customAgents.saveCustomAgent({
    workspaceDir: repo,
    name: 'Reviewer',
    description: 'Strict security reviewer',
    model: 'claude-sonnet',
    tools: ['read', 'grep'],
    body: 'Focus on auth, injection, and privilege escalation.',
  });
  assert.ok(fs.existsSync(saved.file));

  const found = customAgents.discoverCustomAgents({ workspaceDir: repo, home: path.join(repo, 'no-home') });
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Reviewer');
  assert.equal(found[0].model, 'claude-sonnet');
  assert.deepEqual(found[0].tools, ['read', 'grep']);
  assert.match(found[0].body, /privilege escalation/);
});

test('project memory /init scaffolds AGENTS.md and /memory syncs across providers', (t) => {
  const repo = makeTempRepo(t);
  const init = projectMemory.initProjectRules(repo);
  assert.equal(init.created, true);
  assert.ok(fs.existsSync(path.join(repo, 'AGENTS.md')));

  const synced = projectMemory.syncMemory(repo, { sourceId: 'agents' });
  assert.equal(synced.written.length, 3);
  const status = projectMemory.inspectMemory(repo);
  assert.equal(status.files.filter((f) => f.exists).length, 4);
  assert.equal(
    fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8'),
    fs.readFileSync(path.join(repo, 'GEMINI.md'), 'utf8'),
  );
});

test('repo trust guard fingerprints repo-local configs and invalidates on edits', (t) => {
  const repo = makeTempRepo(t);
  const store = path.join(repo, '.store-trust.json');
  assert.equal(repoTrust.checkRepoTrust(store, repo).needsTrust, false, 'clean repo needs no trust prompt');

  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node' } } }));
  const first = repoTrust.checkRepoTrust(store, repo);
  assert.equal(first.needsTrust, true);
  assert.deepEqual(first.files, ['.mcp.json']);

  repoTrust.trustRepo(store, repo);
  assert.equal(repoTrust.checkRepoTrust(store, repo).needsTrust, false);

  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'bash' } } }));
  const modified = repoTrust.checkRepoTrust(store, repo);
  assert.equal(modified.needsTrust, true);
  assert.equal(modified.changed, true);

  repoTrust.trustRepo(store, repo);
  repoTrust.revokeRepoTrust(store, repo);
  assert.equal(repoTrust.checkRepoTrust(store, repo).needsTrust, true);
});

test('StreamEngine maps planMode to Claude --permission-mode plan', () => {
  const engine = new StreamEngine({ cwd: process.cwd(), permissionMode: 'fullAccess' });
  const planCmd = engine.commandFor('claude', 'plan this refactor', [], { planMode: true, permissionMode: 'fullAccess', model: 'claude-sonnet-4-6' });
  assert.ok(planCmd.args.includes('--permission-mode'), 'plan mode sets --permission-mode');
  assert.equal(planCmd.args[planCmd.args.indexOf('--permission-mode') + 1], 'plan');
  assert.equal(planCmd.args.includes('--dangerously-skip-permissions'), false, 'plan mode never skips permissions');

  const normalCmd = engine.commandFor('claude', 'do the edit', [], { planMode: false, permissionMode: 'fullAccess', model: 'claude-sonnet-4-6' });
  assert.equal(normalCmd.args.includes('--dangerously-skip-permissions'), true);
});

})();
