'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  MAX_COMMAND_CHARS,
  MAX_BOUNCES_LIMIT,
  POST_TURN_META_KIND,
  SUBSTANTIVE_PROSE_MIN_CHARS,
  normalizePostTurnConfig,
  createPostTurnStore,
  isSubstantiveTurn,
  runPostTurnCommand,
  buildPostTurnBouncePrompt,
  planPostTurnAction,
  postTurnPillLabel,
} = require('../lib/post-turn-checks.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-post-turn-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      // Best-effort cleanup if Windows delays releasing a killed grandchild's cwd handle.
    }
  });
  return dir;
}

// ---------- 1. Config normalization ----------

test('normalizePostTurnConfig applies safe defaults for missing or invalid input', () => {
  const expected = {
    mode: 'off',
    command: '',
    autoFix: false,
    maxBounces: 1,
    skill: '',
    onlySubstantive: true,
  };
  assert.deepEqual(normalizePostTurnConfig(undefined), expected);
  assert.deepEqual(normalizePostTurnConfig(null), expected);
  assert.deepEqual(normalizePostTurnConfig('invalid'), expected);
  assert.deepEqual(normalizePostTurnConfig({ mode: 'bogus', autoFix: 'true', maxBounces: 'nope' }), expected);
});

test('normalizePostTurnConfig trims, clamps maxBounces 0..3, caps command length, and cleans skill names', () => {
  const longCmd = `  npm test && ${'x'.repeat(MAX_COMMAND_CHARS + 80)}  `;
  const normalized = normalizePostTurnConfig({
    mode: '  COMMAND ',
    command: longCmd,
    autoFix: true,
    maxBounces: 99,
    skill: '  /ship-check\n--extra  ',
    onlySubstantive: false,
  });

  assert.equal(normalized.mode, 'command');
  assert.equal(normalized.command.length, MAX_COMMAND_CHARS);
  assert.ok(normalized.command.startsWith('npm test && x'));
  assert.equal(normalized.autoFix, true);
  assert.equal(normalized.maxBounces, MAX_BOUNCES_LIMIT);
  assert.equal(normalized.skill, 'ship-check --extra');
  assert.equal(normalized.onlySubstantive, false);

  assert.equal(normalizePostTurnConfig({ maxBounces: -4 }).maxBounces, 0);
  assert.equal(normalizePostTurnConfig({ maxBounces: 0 }).maxBounces, 0);
  assert.equal(normalizePostTurnConfig({ maxBounces: 2.8 }).maxBounces, 2);
  assert.equal(normalizePostTurnConfig({ mode: 'Skill', skill: ' anti-ai-slop-writing ' }).mode, 'skill');
  assert.equal(normalizePostTurnConfig({ mode: 'Skill', skill: ' anti-ai-slop-writing ' }).skill, 'anti-ai-slop-writing');
});

// ---------- 2. Store persistence, isolation & admin policy precedence ----------

test('createPostTurnStore persists atomically per project with full isolation and clean remove', (t) => {
  const dir = makeTempDir(t);
  const storeFile = path.join(dir, 'nested', 'post-turn.json');
  const store = createPostTurnStore(storeFile);

  // Missing file yields defaults and empty map.
  assert.equal(store.get('proj-a').mode, 'off');
  assert.deepEqual(store.getAll(), {});

  const savedA = store.set('proj-a', { mode: 'command', command: 'npm run check', autoFix: true, maxBounces: 2 });
  assert.equal(savedA.mode, 'command');
  assert.equal(savedA.command, 'npm run check');
  assert.equal(savedA.autoFix, true);
  assert.equal(savedA.maxBounces, 2);

  store.set('proj-b', { mode: 'skill', skill: 'anti-ai-slop-writing', onlySubstantive: false });

  // No leftover temp files from atomic writes.
  const entries = fs.readdirSync(path.dirname(storeFile));
  assert.deepEqual(entries, ['post-turn.json']);

  // Fresh store instance reads persisted state accurately.
  const reloaded = createPostTurnStore(storeFile);
  assert.equal(reloaded.get('proj-a').command, 'npm run check');
  assert.equal(reloaded.get('proj-b').skill, 'anti-ai-slop-writing');
  assert.equal(reloaded.get('proj-b').onlySubstantive, false);
  assert.equal(reloaded.get('proj-c').mode, 'off');

  const all = reloaded.getAll();
  assert.deepEqual(Object.keys(all).sort(), ['proj-a', 'proj-b']);

  // Returned copies cannot mutate persisted state.
  all['proj-a'].command = 'mutated';
  assert.equal(reloaded.get('proj-a').command, 'npm run check');

  assert.equal(reloaded.remove('proj-a'), true);
  assert.equal(reloaded.remove('proj-a'), false);
  assert.equal(reloaded.get('proj-a').mode, 'off');
  assert.equal(reloaded.get('proj-b').mode, 'skill');

  assert.throws(() => store.set('', { mode: 'command' }), TypeError);
  assert.throws(() => createPostTurnStore(''), TypeError);
});

test('createPostTurnStore recovers safely from corrupt JSON and supports UTF-8 BOM', (t) => {
  const dir = makeTempDir(t);
  const storeFile = path.join(dir, 'post-turn.json');

  fs.writeFileSync(storeFile, '{corrupt json', 'utf8');
  const store = createPostTurnStore(storeFile);
  assert.deepEqual(store.getAll(), {});
  assert.equal(store.get('p1').mode, 'off');

  fs.writeFileSync(storeFile, `\uFEFF${JSON.stringify({ version: 1, projects: { p1: { mode: 'skill', skill: 'ship-check' } } })}`, 'utf8');
  assert.equal(store.get('p1').mode, 'skill');
  assert.equal(store.get('p1').skill, 'ship-check');
});

test('resolveForProject enforces admin-lock precedence, constraints, and legacy verifyCommand fallback', (t) => {
  const dir = makeTempDir(t);
  const store = createPostTurnStore(path.join(dir, 'post-turn.json'));

  // Default (no stored entry, no legacy)
  const def = store.resolveForProject('proj-1');
  assert.equal(def.mode, 'off');
  assert.equal(def.locked, false);
  assert.equal(def.source, 'default');

  // Legacy verifyCommand prefills command while staying off by default
  const legacyPrefill = store.resolveForProject('proj-1', { legacyVerifyCommand: 'npm test' });
  assert.equal(legacyPrefill.mode, 'off');
  assert.equal(legacyPrefill.command, 'npm test');
  assert.equal(legacyPrefill.source, 'legacy');
  assert.equal(legacyPrefill.locked, false);

  // Opt-in legacy activation
  const legacyActive = store.resolveForProject('proj-1', { legacyVerifyCommand: 'npm test', legacyVerifyEnabled: true });
  assert.equal(legacyActive.mode, 'command');
  assert.equal(legacyActive.command, 'npm test');
  assert.equal(legacyActive.source, 'legacy');

  // Project config takes precedence over legacy; empty command falls back to legacyVerifyCommand
  store.set('proj-1', { mode: 'command', command: '', autoFix: true, maxBounces: 3 });
  const projFallback = store.resolveForProject('proj-1', { legacyVerifyCommand: 'npm run check' });
  assert.equal(projFallback.mode, 'command');
  assert.equal(projFallback.command, 'npm run check');
  assert.equal(projFallback.autoFix, true);
  assert.equal(projFallback.maxBounces, 3);
  assert.equal(projFallback.source, 'project');

  // ENT-01 locked adminPolicy overrides project config completely
  const lockedSkill = store.resolveForProject('proj-1', {
    legacyVerifyCommand: 'npm run check',
    adminPolicy: {
      locked: true,
      mode: 'skill',
      skill: 'clause-audit',
      reason: 'Mandatory legal review policy',
    },
  });
  assert.equal(lockedSkill.mode, 'skill');
  assert.equal(lockedSkill.skill, 'clause-audit');
  assert.equal(lockedSkill.command, '');
  assert.equal(lockedSkill.locked, true);
  assert.equal(lockedSkill.source, 'admin');
  assert.equal(lockedSkill.lockReason, 'Mandatory legal review policy');

  // Admin can also lock mode to 'off'
  const lockedOff = store.resolveForProject('proj-1', {
    adminPolicy: { locked: true, mode: 'off', reason: 'Post-turn checks disabled by IT' },
  });
  assert.equal(lockedOff.mode, 'off');
  assert.equal(lockedOff.locked, true);
  assert.equal(lockedOff.source, 'admin');

  // Non-locking admin constraints clamp project settings without marking locked
  const constrained = store.resolveForProject('proj-1', {
    legacyVerifyCommand: 'npm run check',
    adminPolicy: {
      locked: false,
      allowedModes: ['off', 'command'],
      allowAutoFix: false,
      maxBouncesCap: 1,
    },
  });
  assert.equal(constrained.mode, 'command');
  assert.equal(constrained.autoFix, false);
  assert.equal(constrained.maxBounces, 1);
  assert.equal(constrained.locked, false);
  assert.equal(constrained.source, 'project');

  // Disallowed mode falls back fail-closed to 'off'
  const disallowed = store.resolveForProject('proj-1', {
    adminPolicy: { locked: false, allowedModes: ['off', 'skill'] },
  });
  assert.equal(disallowed.mode, 'off');
  assert.equal(disallowed.locked, false);
});

// ---------- 3. Substantive-turn heuristic ----------

test('isSubstantiveTurn filters recursion, interrupted/failed turns, and trivial Q&A replies', () => {
  // Guard exclusions always return false even if files were edited or onlySubstantive is false
  assert.equal(isSubstantiveTurn(null), false);
  assert.equal(isSubstantiveTurn({ isPostTurnCheck: true, editedFiles: ['a.js'], onlySubstantive: false }), false);
  assert.equal(isSubstantiveTurn({ postTurnMeta: { kind: POST_TURN_META_KIND }, editedFiles: ['a.js'] }), false);
  assert.equal(isSubstantiveTurn({ bounceDepth: 1, editedFiles: ['a.js'], onlySubstantive: false }), false);
  assert.equal(isSubstantiveTurn({ interrupted: true, editedFiles: ['a.js'], onlySubstantive: false }), false);
  assert.equal(isSubstantiveTurn({ failed: true, editedFiles: ['a.js'], onlySubstantive: false }), false);
  assert.equal(isSubstantiveTurn({ ok: false, editedFiles: ['a.js'] }), false);
  assert.equal(isSubstantiveTurn({ error: 'network timeout', editedFiles: ['a.js'] }), false);

  // Short plain-text Q&A reply with zero edits/tools -> false when onlySubstantive is true
  assert.equal(isSubstantiveTurn({ replyText: 'Use const instead of var.', editedFiles: [], toolCalls: 0 }), false);
  assert.equal(isSubstantiveTurn({ replyText: 'Yes.', onlySubstantive: true, mode: 'skill' }), false);

  // Same short reply passes when onlySubstantive is explicitly false
  assert.equal(isSubstantiveTurn({ replyText: 'Yes.', onlySubstantive: false }), true);

  // File edits or tool calls are always substantive
  assert.equal(isSubstantiveTurn({ editedFiles: ['src/app.js'], replyText: 'Done.' }), true);
  assert.equal(isSubstantiveTurn({ hasFileEdits: true, replyText: '' }), true);
  assert.equal(isSubstantiveTurn({ toolCalls: ['bash'], replyText: 'Checked.' }), true);
  assert.equal(isSubstantiveTurn({ commandsRun: 1, replyText: 'Ran tests.' }), true);

  // Long authored prose counts as substantive for Skill mode (and mode-agnostic), but not Command mode without edits/tools
  const longProse = 'This contract section defines the obligations of both parties in clear detail. '.repeat(8);
  assert.ok(longProse.length >= SUBSTANTIVE_PROSE_MIN_CHARS);
  assert.equal(isSubstantiveTurn({ mode: 'skill', replyText: longProse, editedFiles: [], toolCalls: 0 }), true);
  assert.equal(isSubstantiveTurn({ replyText: longProse, editedFiles: [], toolCalls: 0 }), true);
  assert.equal(isSubstantiveTurn({ mode: 'command', replyText: longProse, editedFiles: [], toolCalls: 0 }), false);
});

// ---------- 4. Command execution (pass / fail / timeout / truncation / mock spawn) ----------

test('runPostTurnCommand handles passing and failing shell commands', async (t) => {
  const dir = makeTempDir(t);

  const pass = await runPostTurnCommand('node -e "console.log(\'all green\')"', { cwd: dir, timeoutMs: 5000 });
  assert.equal(pass.ok, true);
  assert.equal(pass.exitCode, 0);
  assert.equal(pass.timedOut, false);
  assert.equal(pass.output, 'all green');
  assert.equal(typeof pass.durationMs, 'number');
  assert.ok(pass.durationMs >= 0);

  const fail = await runPostTurnCommand(
    'node -e "console.log(\'stdout line\'); console.error(\'stderr failure\'); process.exit(2)"',
    { cwd: dir, timeoutMs: 5000 },
  );
  assert.equal(fail.ok, false);
  assert.equal(fail.exitCode, 2);
  assert.equal(fail.timedOut, false);
  assert.match(fail.output, /stdout line/);
  assert.match(fail.output, /stderr failure/);

  const empty = await runPostTurnCommand('   ', { cwd: dir });
  assert.equal(empty.ok, false);
  assert.equal(empty.exitCode, 1);
  assert.equal(empty.timedOut, false);
});

test('runPostTurnCommand kills timed-out commands and marks timedOut=true', async (t) => {
  const dir = makeTempDir(t);
  const res = await runPostTurnCommand(
    'node -e "console.log(\'starting\'); setTimeout(() => {}, 10000)"',
    { cwd: dir, timeoutMs: 400 },
  );
  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.match(res.output, /timed out/i);
});

test('runPostTurnCommand caps huge output strictly to maxOutputChars while keeping head and tail', async (t) => {
  const dir = makeTempDir(t);
  const maxOutputChars = 240;
  const res = await runPostTurnCommand(
    'node -e "process.stdout.write(\'START_MARKER_\' + \'A\'.repeat(4000) + \'_END_MARKER\')"',
    { cwd: dir, timeoutMs: 5000, maxOutputChars },
  );
  assert.equal(res.ok, true);
  assert.ok(res.output.length <= maxOutputChars, `expected <= ${maxOutputChars}, got ${res.output.length}`);
  assert.match(res.output, /^START_MARKER_/);
  assert.match(res.output, /_END_MARKER$/);
  assert.match(res.output, /truncated/i);
});

test('runPostTurnCommand uses cmd.exe on win32 and handles injected spawnImpl errors', async () => {
  let captured = null;
  const mockSpawn = (shell, args, opts) => {
    captured = { shell, args, opts };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.from('win-ok\r\n'));
      child.emit('close', 0);
    });
    return child;
  };

  const winRes = await runPostTurnCommand('npm test', {
    cwd: '/fake/repo',
    platform: 'win32',
    spawnImpl: mockSpawn,
  });
  assert.equal(winRes.ok, true);
  assert.equal(winRes.output, 'win-ok');
  assert.match(captured.shell, /cmd\.exe/i);
  assert.deepEqual(captured.args, ['/d', '/s', '/c', '"npm test"']);
  assert.equal(captured.opts.windowsVerbatimArguments, true);

  const errSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => child.emit('error', new Error('spawn ENOENT')));
    return child;
  };
  const errRes = await runPostTurnCommand('missing-bin', { spawnImpl: errSpawn });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.exitCode, null);
  assert.match(errRes.output, /ENOENT/);
});

// ---------- 5. Bounce prompt builder ----------

test('buildPostTurnBouncePrompt constructs bounded tagged prompts for command and skill modes', () => {
  const hugeOutput = `HEADER\n${'E'.repeat(12000)}\nFOOTER`;
  const cmdBounce = buildPostTurnBouncePrompt({
    mode: 'command',
    command: 'npm test',
    output: hugeOutput,
    exitCode: 1,
    bounceIndex: 1,
    maxBounces: 2,
  });

  assert.match(cmdBounce.prompt, /attempt 1\/2/);
  assert.match(cmdBounce.prompt, /`npm test`/);
  assert.match(cmdBounce.prompt, /exit code 1/);
  assert.match(cmdBounce.prompt, /HEADER/);
  assert.match(cmdBounce.prompt, /FOOTER/);
  assert.ok(cmdBounce.prompt.length < 4600, 'prompt stays concisely bounded');
  assert.deepEqual(cmdBounce.postTurnMeta, {
    kind: POST_TURN_META_KIND,
    mode: 'command',
    command: 'npm test',
    bounceIndex: 1,
  });

  const skillBounce = buildPostTurnBouncePrompt({
    mode: 'skill',
    skill: 'ship-check',
  });
  assert.match(skillBounce.prompt, /use skill ship-check/i);
  assert.deepEqual(skillBounce.postTurnMeta, {
    kind: POST_TURN_META_KIND,
    mode: 'skill',
    skill: 'ship-check',
    bounceIndex: 1,
  });

  assert.throws(() => buildPostTurnBouncePrompt({ mode: 'command', command: '' }));
  assert.throws(() => buildPostTurnBouncePrompt({ mode: 'skill', skill: '' }));
  assert.throws(() => buildPostTurnBouncePrompt({ mode: 'off' }), RangeError);
});

// ---------- 6. Pure decision planner & ironclad loop protection ----------

test('planPostTurnAction drives command mode with bounded auto-fix and stops at maxBounces', () => {
  const cfg = normalizePostTurnConfig({
    mode: 'command',
    command: 'npm run check',
    autoFix: true,
    maxBounces: 2,
    onlySubstantive: true,
  });

  // Short non-substantive Q&A skipped
  assert.equal(
    planPostTurnAction({ config: cfg, turnSummary: { replyText: 'Short answer' }, bounceDepth: 0 }).action,
    'none',
  );

  // Substantive user turn -> run command
  const userTurn = { editedFiles: ['extensions/chat/lib/post-turn-checks.js'], replyText: 'Implemented module.' };
  const step1 = planPostTurnAction({ config: cfg, turnSummary: userTurn, bounceDepth: 0 });
  assert.equal(step1.action, 'run-command');
  assert.equal(step1.command, 'npm run check');

  // Command passes -> done
  const passStep = planPostTurnAction({
    config: cfg,
    turnSummary: userTurn,
    bounceDepth: 0,
    commandResult: { ok: true, exitCode: 0, timedOut: false, output: 'ok', durationMs: 42 },
  });
  assert.equal(passStep.action, 'none');
  assert.equal(passStep.reason, 'command-passed');

  // Command fails on bounce 0 (< maxBounces=2) -> enqueue fix #1
  const failRes = { ok: false, exitCode: 1, timedOut: false, output: 'SyntaxError: unexpected token', durationMs: 55 };
  const fix1 = planPostTurnAction({ config: cfg, turnSummary: userTurn, bounceDepth: 0, commandResult: failRes });
  assert.equal(fix1.action, 'enqueue-fix');
  assert.equal(fix1.meta.kind, POST_TURN_META_KIND);
  assert.equal(fix1.meta.mode, 'command');
  assert.equal(fix1.meta.bounceIndex, 1);
  assert.match(fix1.prompt, /SyntaxError/);

  // Fix #1 turn completes (bounceDepth=1 < maxBounces=2) -> re-run command to verify fix
  const fix1Turn = { editedFiles: ['a.js'], isPostTurnCheck: true, postTurnMeta: fix1.meta };
  const recheck1 = planPostTurnAction({ config: cfg, turnSummary: fix1Turn, bounceDepth: 1 });
  assert.equal(recheck1.action, 'run-command');
  assert.equal(recheck1.reason, 'recheck-after-fix');

  // Still fails on bounce 1 (< maxBounces=2) -> enqueue fix #2
  const fix2 = planPostTurnAction({ config: cfg, turnSummary: fix1Turn, bounceDepth: 1, commandResult: failRes });
  assert.equal(fix2.action, 'enqueue-fix');
  assert.equal(fix2.meta.bounceIndex, 2);

  // Fix #2 completes (bounceDepth=2 >= maxBounces=2) -> HARD STOP (no infinite loop)
  const fix2Turn = { editedFiles: ['a.js'], isPostTurnCheck: true, postTurnMeta: fix2.meta };
  const stopAfterFix2 = planPostTurnAction({ config: cfg, turnSummary: fix2Turn, bounceDepth: 2 });
  assert.equal(stopAfterFix2.action, 'none');
  assert.equal(stopAfterFix2.reason, 'max-bounces-reached');

  // Direct commandResult at bounceDepth >= maxBounces -> HARD STOP
  const stopOnFail = planPostTurnAction({ config: cfg, turnSummary: fix2Turn, bounceDepth: 2, commandResult: failRes });
  assert.equal(stopOnFail.action, 'none');
  assert.equal(stopOnFail.reason, 'max-bounces-reached');

  // autoFix: false -> runs command on turn 0, never enqueues fix on failure
  const noAutoFix = { ...cfg, autoFix: false };
  assert.equal(planPostTurnAction({ config: noAutoFix, turnSummary: userTurn, bounceDepth: 0 }).action, 'run-command');
  const noFix = planPostTurnAction({ config: noAutoFix, turnSummary: userTurn, bounceDepth: 0, commandResult: failRes });
  assert.equal(noFix.action, 'none');
  assert.equal(noFix.reason, 'autofix-disabled');

  // maxBounces: 0 -> still runs command once on turn 0, but blocks auto-fix bounce
  const zeroBounce = { ...cfg, maxBounces: 0 };
  assert.equal(planPostTurnAction({ config: zeroBounce, turnSummary: userTurn, bounceDepth: 0 }).action, 'run-command');
  const blockedZero = planPostTurnAction({ config: zeroBounce, turnSummary: userTurn, bounceDepth: 0, commandResult: failRes });
  assert.equal(blockedZero.action, 'none');
  assert.equal(blockedZero.reason, 'max-bounces-reached');
});

test('planPostTurnAction invokes Skill mode on substantive turns with zero self-recursion', () => {
  const cfg = normalizePostTurnConfig({
    mode: 'skill',
    skill: 'anti-ai-slop-writing',
    onlySubstantive: true,
  });

  // Short Q&A skipped
  assert.equal(
    planPostTurnAction({ config: cfg, turnSummary: { replyText: 'Sure thing.' }, bounceDepth: 0 }).action,
    'none',
  );

  // Interrupted or failed turns skipped
  assert.equal(
    planPostTurnAction({ config: cfg, turnSummary: { editedFiles: ['doc.md'], interrupted: true }, bounceDepth: 0 }).action,
    'none',
  );
  assert.equal(
    planPostTurnAction({ config: cfg, turnSummary: { editedFiles: ['doc.md'], failed: true }, bounceDepth: 0 }).action,
    'none',
  );

  // Substantive long prose invokes skill once
  const proseTurn = { replyText: 'A thoughtfully drafted customer announcement paragraph. '.repeat(12) };
  const invoked = planPostTurnAction({ config: cfg, turnSummary: proseTurn, bounceDepth: 0 });
  assert.equal(invoked.action, 'enqueue-skill');
  assert.equal(invoked.skill, 'anti-ai-slop-writing');
  assert.match(invoked.prompt, /use skill anti-ai-slop-writing/i);
  assert.deepEqual(invoked.meta, {
    kind: POST_TURN_META_KIND,
    mode: 'skill',
    skill: 'anti-ai-slop-writing',
    bounceIndex: 1,
  });

  // Zero self-recursion via bounceDepth >= 1, isPostTurnCheck, or postTurnMeta
  const afterSkillByDepth = planPostTurnAction({ config: cfg, turnSummary: proseTurn, bounceDepth: 1 });
  assert.equal(afterSkillByDepth.action, 'none');
  assert.equal(afterSkillByDepth.reason, 'skill-recursion-blocked');

  const afterSkillByFlag = planPostTurnAction({
    config: cfg,
    turnSummary: { ...proseTurn, isPostTurnCheck: true },
    bounceDepth: 0,
  });
  assert.equal(afterSkillByFlag.action, 'none');
  assert.equal(afterSkillByFlag.reason, 'skill-recursion-blocked');

  const afterSkillByMeta = planPostTurnAction({
    config: cfg,
    turnSummary: { ...proseTurn, postTurnMeta: invoked.meta },
    bounceDepth: 0,
  });
  assert.equal(afterSkillByMeta.action, 'none');
  assert.equal(afterSkillByMeta.reason, 'skill-recursion-blocked');
});

// ---------- 7. Composer pill label formatting ----------

test('postTurnPillLabel formats active command/skill labels and returns empty string when off or unconfigured', () => {
  assert.equal(postTurnPillLabel(null), '');
  assert.equal(postTurnPillLabel({ mode: 'off', command: 'npm test', skill: 'ship-check' }), '');
  assert.equal(postTurnPillLabel({ mode: 'command', command: '   ' }), '');
  assert.equal(postTurnPillLabel({ mode: 'skill', skill: '   ' }), '');

  assert.equal(postTurnPillLabel({ mode: 'command', command: 'npm test' }), 'Check: npm test');
  assert.equal(postTurnPillLabel({ mode: 'skill', skill: 'ship-check' }), 'After turn: ship-check');
  assert.equal(postTurnPillLabel({ mode: 'skill', skill: 'anti-ai-slop-writing' }), 'After turn: anti-ai-slop-writing');

  const longPill = postTurnPillLabel({
    mode: 'command',
    command: 'npm run check && npm run typecheck && node --test extensions/chat/test/post-turn-checks.test.js',
  });
  assert.ok(longPill.startsWith('Check: '));
  assert.ok(longPill.endsWith('…'));
  assert.ok(longPill.length <= 'Check: '.length + 32);
});
