'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const hooks = require('../lib/lifecycle-hooks.ts');
const { TurnGuard, claudeGuardFile, claudeHooksDisabledIn } = require('../lib/command-guard.ts');
const { StreamEngine } = require('../lib/stream-engine.ts');

/** A folder whose name would break a careless command line. */
function project(t, content = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const dir = path.join(root, 'R&D ü 100% done');
  fs.mkdirSync(path.join(dir, '.clanker'), { recursive: true });
  if (content !== null) fs.writeFileSync(path.join(dir, '.clanker', 'hooks.json'), typeof content === 'string' ? content : JSON.stringify(content));
  return { root, dir, file: path.join(dir, '.clanker', 'hooks.json') };
}
const guarded = { version: 1, hooks: [{ id: 'g', name: 'No deploys', event: 'PreToolUse', matcher: 'npm run deploy|\\.env$', action: 'block', message: 'Deploys are off.' }] };

test('the shell guard preset stops what destroys a system, a home folder or a branch, and nothing else', () => {
  const { matcher } = hooks.PRESETS.find((p) => p.id === 'destructive-shell-guard');
  const rule = new RegExp(matcher, 'i');
  for (const command of ['rm -rf /', 'rm -fr /', 'rm -r -f /', 'sudo rm -rf /*', 'rm / -rf', 'rm --recursive --force /usr/', 'rm -rf ~', 'rm -rf "$HOME"', 'rm -rf ${HOME}/*', 'rm -rf /home/sam', 'cd x && rm -rf ./a /etc', "/bin/bash -lc 'rm -rf /'", 'rm -rf / --no-preserve-root',
    'Remove-Item -Recurse -Force C:\\', 'Remove-Item -Recurse -Force $env:USERPROFILE', 'rd /s /q "C:\\Users\\sam"', 'git push --force', 'git push -f', 'git push origin main -f', 'git push -uf origin x', 'git push origin +main', 'git -C /x push --force', 'git reset --hard origin/main', 'git reset origin/main --hard']) {
    assert.ok(rule.test(command), `should stop: ${command}`);
  }
  for (const command of ['rm -rf /tmp/build', 'rm -rf ./dist', 'rm -rf node_modules', 'rm -rf /home/sam/dev/x/dist', 'rm -rf ~/dev/x/out', 'rm -f /etc/x', 'Remove-Item -Recurse -Force .\\dist', 'rmdir /s /q build', 'git push', 'git push --force-with-lease origin main', 'git push -u origin feature-f', 'git push --follow-tags', 'git reset --hard HEAD~1', 'docker run --rm -v /:/host x', 'cp -r / /mnt']) {
    assert.ok(!rule.test(command), `should allow: ${command}`);
  }
  const started = Date.now();
  rule.test('rm -r '.repeat(20000));
  assert.ok(Date.now() - started < 5000, 'a long script does not stall the check');
});

test('a hooks file with the old shell guard pattern gets the working one', (t) => {
  const { dir } = project(t, { version: 1, hooks: [{ id: 'destructive-shell-guard', name: 'Destructive shell guard', event: 'PreToolUse', matcher: hooks.OLD_DESTRUCTIVE_SHELL, action: 'block' }] });
  const check = (subject) => hooks.checkHooks(dir, { event: 'PreToolUse', subject }).blocked;
  assert.equal(check('rm -rf /tmp/x'), false);
  assert.equal(check('rm -fr /'), true);
});

test('a broken hooks file stops prompts and is never written over; a missing one changes nothing', (t) => {
  const cases = {
    '{ "hooks": [ ': /not valid JSON/,
    '[]': /must be an object/,
    '{"hooks":{}}': /must be a list/,
    '{"hooks":[{"name":"A","event":"PreTool","matcher":"x"}]}': /rule 1 \("A"\) has the unknown event "PreTool"/,
    '{"hooks":[{"name":"A","event":"PrePrompt","matcher":"("}]}': /not a valid pattern/,
    '{"hooks":[{"name":"A","event":"PrePrompt","action":"warn"}]}': /unknown action "warn"/,
    '{"hooks":[{"name":"A","event":"PostTurn","action":"run"}]}': /no command/,
  };
  for (const [text, reason] of Object.entries(cases)) {
    const { dir, file } = project(t, text);
    const verdict = hooks.checkHooks(dir, { event: 'PrePrompt', subject: 'hello' });
    assert.equal(verdict.blocked, true, text);
    assert.match(verdict.reason, reason);
    assert.throws(() => hooks.addPresetHook(dir, 'secret-guard'), /Nothing was changed/);
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is as the user left it');
  }
  const none = project(t);
  assert.equal(hooks.checkHooks(none.dir, { event: 'PrePrompt', subject: 'hello' }).blocked, false);
  assert.equal(hooks.addPresetHook(none.dir, 'secret-guard').added, true);
  const off = project(t, { hooks: [{ name: 'Later', event: 'PrePrompt', matcher: '(', enabled: false }] });
  assert.equal(hooks.checkHooks(off.dir, { event: 'PrePrompt', subject: 'hello' }).blocked, false, 'a disabled rule holds nothing up');
  const never = project(t, { hooks: [{ name: 'After tool', event: 'PostToolUse', matcher: '.*' }] });
  assert.match(hooks.loadHooks(never.dir).warnings[0], /"After tool" never runs/);
});

test('Claude gets the guard in every permission mode, and only in projects that have a rule for it', (t) => {
  const { dir } = project(t, guarded);
  for (const permissionMode of ['ask', 'auto', 'fullAccess']) for (const interactive of [true, false]) {
    const engine = new StreamEngine({ cwd: dir, permissionMode, interactive, pollBridgeAgents: false });
    const { args } = engine.commandFor('claude', 'hi');
    engine.dispose();
    const file = args[args.indexOf('--settings') + 1];
    const [entry] = JSON.parse(fs.readFileSync(file, 'utf8')).hooks.PreToolUse;
    assert.equal(entry.matcher, '*');
    assert.equal(entry.hooks[0].onFailure, 'block', `${permissionMode}: a guard that cannot start blocks`);
  }
  for (const content of [null, { hooks: [] }, { hooks: [{ ...guarded.hooks[0], enabled: false }] }, { hooks: [{ ...guarded.hooks[0], event: 'PrePrompt' }] }]) assert.equal(claudeGuardFile(project(t, content).dir), '');
});

test('the guard answers Claude: allow, refuse, and refuse whatever it cannot check', (t) => {
  const { root, dir, file } = project(t, guarded);
  const ask = (settings, input) => {
    const [{ hooks: [hook] }] = JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.PreToolUse;
    return spawnSync(hook.command, hook.args, { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', cwd: root });
  };
  const settings = claudeGuardFile(dir, { dir: root });
  const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const allowed = ask(settings, bash('npm test'));
  assert.equal(allowed.status, 0, allowed.stderr);
  const refused = ask(settings, bash('npm run deploy'));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /Deploys are off/);
  assert.equal(ask(settings, { tool_name: 'Write', tool_input: { file_path: '/x/.env', content: '' } }).status, 2, 'files are checked by path');
  assert.equal(ask(settings, 'not json').status, 2);
  fs.writeFileSync(file, '{oops');
  assert.match(ask(settings, bash('npm test')).stderr, /cannot be used/);
  fs.rmSync(file);
  const gone = ask(settings, bash('npm test'));
  assert.equal(gone.status, 2);
  assert.match(gone.stderr, /disappeared during this turn/);
});

test('a rule that runs a command does so before Claude\'s call, and only in a trusted repo', (t) => {
  const { root, dir } = project(t, { hooks: [{ name: 'Check', event: 'PreToolUse', matcher: '.*', action: 'run', command: 'exit 1' }] });
  const ask = (trusted) => {
    const [{ hooks: [hook] }] = JSON.parse(fs.readFileSync(claudeGuardFile(dir, { dir: root, trusted }), 'utf8')).hooks.PreToolUse;
    return spawnSync(hook.command, hook.args, { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }) }).status;
  };
  assert.equal(ask(true), 2);
  assert.equal(ask(false), 0);
});

test('other agents: a card is refused, a command that started anyway ends the turn, reading about one does not', (t) => {
  const { dir } = project(t, guarded);
  const guard = new TurnGuard(dir);
  assert.equal(guard.check({ type: 'approval_required', actionId: '1', tool: 'bash', command: 'npm run deploy', agent: 'codex' }).action, 'refuse');
  assert.equal(guard.check({ type: 'approval_required', actionId: '2', tool: 'bash', command: 'npm test', agent: 'codex' }), null);
  assert.equal(guard.check({ type: 'tool_start', toolId: 'a', name: 'bash', command: 'npm run deploy', agent: 'codex' }).action, 'stop');
  assert.equal(guard.check({ type: 'tool_start', toolId: 'b', name: 'edit', command: 'x', file: '/x/.env', agent: 'gemini' }).action, 'stop');
  assert.equal(guard.check({ type: 'tool_start', toolId: 'c', name: 'grep', command: '"npm run deploy"', agent: 'gemini' }), null);
  // Claude shows a call before its guard decides: refused calls end in an error, the others were not checked.
  assert.equal(guard.check({ type: 'tool_start', toolId: 'd', name: 'Bash', command: 'npm run deploy', agent: 'claude' }), null);
  assert.equal(guard.check({ type: 'tool_end', toolId: 'd', error: true, agent: 'claude' }), null);
  guard.check({ type: 'tool_start', toolId: 'e', name: 'Bash', command: 'npm run deploy', agent: 'claude' });
  assert.equal(guard.check({ type: 'tool_end', toolId: 'e', agent: 'claude' }).action, 'stop');
  assert.equal(new TurnGuard(project(t).dir).check({ type: 'tool_start', name: 'bash', command: 'npm run deploy' }), null);
});

test('the chat learns when Claude\'s own setting switches the guard off', (t) => {
  const { root, dir } = project(t, guarded);
  const options = { home: root, env: {} };
  assert.equal(claudeHooksDisabledIn(dir, options), '');
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"disableAllHooks":true}');
  assert.equal(claudeHooksDisabledIn(dir, options), path.join(root, '.claude', 'settings.json'));
  assert.match(TurnGuard.notice('Codex', false, dir), /Codex cannot be checked before every command/);
});
