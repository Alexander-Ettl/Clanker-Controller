'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseAntigravityQuota } = require('../lib/quota-sources.ts');
const { shapeQuotas, recordAntigravityLimit, recordUsageLimit } = require('../lib/quota-bridge.ts');
const { pickLanguageServer, hubCommand } = require('../lib/antigravity-quota.ts');
const { normalizeModels } = require('../lib/model-catalog.ts');
const { capped } = require('../lib/routing.ts');

test('a confirmed Antigravity limit overrides a stale poll until the reported reset', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-quota-'));
  const previous = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(dir, 'quota.json');
  t.after(() => {
    if (previous === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE;
    else process.env.AI_CHAT_PANEL_QUOTA_CACHE = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const resetsAt = now / 1000 + 1641;
  const fiveHour = { remaining: 2, resetsAt, windowMinutes: 300 };
  const weekly = { remaining: 40, resetsAt: now / 1000 + 86400, windowMinutes: 10080 };
  const raw = { gemini: { ...fiveHour, secondary: weekly }, antigravityClaudeGpt: fiveHour, antigravityArgon: weekly };
  assert.equal(shapeQuotas(raw).gemini.remaining, 2);
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Temporary capacity limit. Resets in 27m21s.');
  assert.equal(shapeQuotas(raw).gemini.remaining, 2, 'a generic throttle does not spend a pool');
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 27m21s.');
  const spent = shapeQuotas(raw);
  assert.equal(spent.gemini.remaining, 0);
  assert.equal(spent.gemini.resetsAt, resetsAt);
  assert.equal(spent.gemini.secondary.remaining, 40);
  assert.equal(spent.antigravityClaudeGpt.remaining, 2);
  assert.equal(spent.antigravityArgon.remaining, 40);
  assert.equal(shapeQuotas({}).gemini.remaining, 0, 'a missing poll cannot clear the limit');
  t.mock.timers.setTime(now + 1641000);
  assert.equal(shapeQuotas(raw).gemini.remaining, 100);
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 23h32m39s.');
  assert.equal(shapeQuotas(raw).gemini.remaining, 100, 'a weekly limit keeps the short window intact');
  assert.equal(shapeQuotas({ gemini: fiveHour }).gemini.secondary.remaining, 0, 'a missing weekly reading cannot move the limit to the short window');
});

test('Gemini 4 Argon is a weekly-only pool of its own, found by name', () => {
  const resetTime = new Date(Date.now() + 3600000).toISOString();
  const data = { groups: [
    { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remainingFraction: .9, resetTime }, { bucketId: 'gemini-weekly', remainingFraction: .8, resetTime }] },
    { displayName: 'Gemini 4 Argon', buckets: [{ bucketId: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: .3, resetTime }] },
  ] };
  const argon = parseAntigravityQuota(data, 'Gemini 4 Argon');
  assert.equal(argon.remaining, 30);
  assert.equal(argon.windowMinutes, 10080);
  assert.equal(parseAntigravityQuota(data).remaining, 90, 'the Gemini pool is not mistaken for Argon');
  data.groups[0].buckets[1].remainingFraction = 0.001;
  assert.equal(parseAntigravityQuota(data).secondary.remaining, 1, 'positive weekly quota never looks exhausted');
  assert.equal(shapeQuotas({ antigravityArgon: argon }).antigravityArgon.windowLabel, '7d');
  assert.equal(parseAntigravityQuota({ groups: [data.groups[0]] }, 'Gemini 4 Argon'), null);
  const idle = parseAntigravityQuota({ groups: [{ displayName: 'Gemini 4 Argon', buckets: [{ bucketId: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: 1, resetTime }] }] }, 'Gemini 4 Argon');
  assert.equal(idle.resetsAt, null, 'an untouched Antigravity bucket has no running window yet');
});

test('routing judges Argon models by the Argon pool, not by the Flash windows', () => {
  const models = normalizeModels([
    { id: 'gemini-4-argon-high', model: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)', agent: 'gemini' },
    { id: 'gemini-3.8-flash-high', model: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', agent: 'gemini' },
  ]);
  const argon = models.find(m => /argon/.test(m.id)), flash = models.find(m => /flash/.test(m.id));
  assert.equal(argon.brand, 'antigravityArgon');
  assert.equal(flash.brand, undefined);
  const spentFlash = { gemini: { remaining: 0 }, antigravityArgon: { remaining: 55 } };
  assert.equal(capped(argon, spentFlash), false);
  assert.equal(capped(flash, spentFlash), true);
  assert.equal(capped(argon, { gemini: { remaining: 100 }, antigravityArgon: { remaining: 0 } }), true);
  assert.equal(capped(argon, { gemini: { remaining: 0 } }), true);
});

test('language server discovery accepts the agy hub and the classic process', () => {
  const hub = { ProcessId: 9312, CommandLine: 'C:\\Users\\x\\.gemini\\bin\\agy.exe --hub --hub-port=58386 --app_data_dir=antigravity --csrf_token=0a1b2c3d-1111-2222-3333-444455556666 "--add-dir=c:\\p"' };
  assert.deepEqual(pickLanguageServer([hub]), { pid: '9312', csrfToken: '0a1b2c3d-1111-2222-3333-444455556666', hubPort: 58386 });
  const classic = { ProcessId: 4, CommandLine: 'language_server_windows_x64.exe --enable_lsp --csrf_token abcdef-12' };
  assert.deepEqual(pickLanguageServer([{ ProcessId: 7, CommandLine: 'agy.exe chat' }, classic]), { pid: '4', csrfToken: 'abcdef-12', hubPort: null });
  assert.equal(pickLanguageServer([{ ProcessId: 7, CommandLine: 'agy.exe chat' }]), null);
});

test('Antigravity Claude/GPT pool keeps its own 5h and weekly quota through the bridge', (t) => {
  // Not the shared /tmp cache: a real limit noted there by a running editor would override the readings below.
  const previous = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-test-pool-${process.pid}.json`);
  t.after(() => { fs.rmSync(process.env.AI_CHAT_PANEL_QUOTA_CACHE, { force: true }); if (previous === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE; else process.env.AI_CHAT_PANEL_QUOTA_CACHE = previous; });
  const resetTime = new Date(Date.now() + 3600000).toISOString();
  const group = (displayName, five, week) => ({ displayName, buckets: [
    { bucketId: '5h', remainingFraction: five, resetTime },
    { bucketId: 'weekly', remainingFraction: week, resetTime },
  ] });
  const data = { response: { groups: [group('Gemini Models', .8, .65), group('Claude and GPT models', .18, .42)] } };
  const raw = { gemini: parseAntigravityQuota(data), antigravityClaudeGpt: parseAntigravityQuota(data, 'Claude and GPT models') };
  const shaped = shapeQuotas(raw);
  assert.equal(shaped.gemini.remaining, 80);
  assert.equal(shaped.antigravityClaudeGpt.remaining, 18);
  assert.equal(shaped.antigravityClaudeGpt.secondary.remaining, 42);
  assert.equal(shaped.antigravityClaudeGpt.secondary.windowLabel, '7d');
  assert.equal(parseAntigravityQuota({ groups: [] }, 'Claude and GPT models'), null);
  const weeklyOnly = parseAntigravityQuota({ groups: [{ ...data.response.groups[1], buckets: [data.response.groups[1].buckets[1]] }] }, 'Claude and GPT models');
  assert.equal(shapeQuotas({ antigravityClaudeGpt: weeklyOnly }).antigravityClaudeGpt.windowLabel, '7d');
});

test('on Linux with only the agy CLI running, the quota comes from a hub Clanker starts under a pty', () => {
  const { file, args } = hubCommand("/home/me/it's/agy", 45871, 'abc-123', 'linux');
  assert.equal(file, 'script');
  assert.deepEqual([args[0], args[2]], ['-qfc', '/dev/null']);
  assert.equal(args[1], `'/home/me/it'\\''s/agy' --hub --hub-port 45871 --csrf_token abc-123`);
  // The hub is found again by its own command line, so a leftover one is reused rather than started twice.
  const found = pickLanguageServer([{ ProcessId: 7, CommandLine: '/home/me/.local/bin/agy --hub --hub-port 45871 --csrf_token abc-123' }]);
  assert.equal(found.hubPort, 45871);
  assert.equal(found.csrfToken, 'abc-123');
});

test('a hub whose editor process is gone is recognised by its token; every other hub is left alone', () => {
  const { ownedToken, orphanHubs } = require('../lib/antigravity-quota.ts');
  const hub = (pid, token) => ({ ProcessId: pid, CommandLine: `/home/me/.local/bin/agy --hub --hub-port 4000 --csrf_token ${token}` });
  const procs = [
    hub(1, ownedToken(4242)),
    hub(2, ownedToken(process.pid)),
    hub(3, '0a1bc2d3-1111-4222-8333-444455556666'), // the IDE's own, or one of another program
    { ProcessId: 4, CommandLine: `C:\\agy.exe --hub --hub-port=4000 --csrf_token=${ownedToken(4243)}` },
    { ProcessId: 5, CommandLine: null },
  ];
  assert.deepEqual(orphanHubs(procs, (pid) => pid === process.pid), [1, 4]);
  assert.equal(pickLanguageServer([procs[0]]).csrfToken, /csrf_token (\S+)/.exec(procs[0].CommandLine)[1], 'the token still reads as a normal one');
});

test('on Windows the hub gets a hidden console from Start-Process, and Clanker follows it by PID', async () => {
  const { spawnHub, watchPid } = require('../lib/antigravity-quota.ts');
  const { file, args } = hubCommand("C:\\Users\\O'Neil\\AppData\\Local\\agy\\bin\\agy.exe", 45871, 'abc-123', 'win32');
  assert.equal(file, 'powershell.exe');
  assert.equal(args.at(-1), "(Start-Process -FilePath 'C:\\Users\\O''Neil\\AppData\\Local\\agy\\bin\\agy.exe' -ArgumentList '--hub','--hub-port','45871','--csrf_token','abc-123' -WindowStyle Hidden -PassThru).Id");
  let seen;
  const execFileFn = (cmd, argv, opts, done) => { seen = { cmd, opts }; done(null, '\r\n4242\r\n'); };
  const hub = await spawnHub({ agyPath: 'C:\\agy.exe', execFileFn, env: { USERPROFILE: 'C:\\profiles\\a2' }, platform: 'win32' });
  hub.child.stopWatching();
  assert.equal(hub.child.pid, 4242);
  assert.equal(seen.cmd, 'powershell.exe');
  assert.equal(seen.opts.windowsHide, true);
  assert.equal(seen.opts.env.USERPROFILE, 'C:\\profiles\\a2');
  assert.equal(seen.opts.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(await spawnHub({ agyPath: 'C:\\agy.exe', execFileFn: (c, a, o, done) => done(new Error('blocked')), platform: 'win32' }), null);
  let alive = true;
  const watched = watchPid(77, { intervalMs: 5, alive: () => alive });
  const exited = new Promise((resolve) => watched.once('exit', resolve));
  alive = false;
  await exited;
});

test('Claude/GPT pool parses proto3 zero-omitted 0%, untouched buckets without resetTime, and renamed 3p groups', () => {
  const future = new Date(Date.now() + 3600000).toISOString();
  const protoZero = {
    response: {
      groups: [{
        displayName: 'Claude and GPT models',
        buckets: [
          { bucketId: '3p-5h', window: '5h', resetTime: future, description: 'You have hit your 5-hour limit, it will refresh in 4 hours, 36 minutes.' },
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.5, resetTime: future },
        ],
      }],
    },
  };
  const spent = parseAntigravityQuota(protoZero, 'Claude and GPT models');
  assert.equal(spent.remaining, 0);
  assert.equal(spent.used, 100);
  assert.ok(spent.resetsAt > 0);
  assert.equal(spent.secondary.remaining, 50);

  const untouched = {
    response: {
      groups: [{
        displayName: 'Third-party models',
        description: 'Models within this group: Claude Opus 5.5, GPT-OSS 120B',
        buckets: [
          { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
          { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 1 },
        ],
      }],
    },
  };
  const fresh = parseAntigravityQuota(untouched, 'Claude and GPT models');
  assert.equal(fresh.remaining, 100);
  assert.equal(fresh.resetsAt, null);
  assert.equal(fresh.secondary.remaining, 100);
  assert.equal(fresh.secondary.resetsAt, null);
});

test('fresh live measurement supersedes synthetic 0% limit hold and clears it from disk cache', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-live-wins-'));
  const previous = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  const cachePath = path.join(dir, 'quota-resets.json');
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = cachePath;
  t.after(() => {
    if (previous === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE;
    else process.env.AI_CHAT_PANEL_QUOTA_CACHE = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.UTC(2026, 11, 15, 1, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now });

  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 4h32m3s.');
  assert.equal(shapeQuotas({}).gemini.remaining, 0, 'missing poll still respects recorded limit');
  const untouched = {
    gemini: { remaining: 100, used: 0, resetsAt: null, windowMinutes: 300, live: true, observedAtMs: now + 1000 },
  };
  assert.equal(shapeQuotas(untouched).gemini.remaining, 100, 'untouched 100% live reading supersedes synthetic 0% hold');
  const onDisk1 = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  assert.equal(onDisk1['agyLimit:gemini'], undefined, 'superseded agyLimit is removed from disk cache');

  const resetsAt = now / 1000 + 3600;
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 1h0m0s.');
  const stalePoll = { gemini: { remaining: 12, used: 88, resetsAt, windowMinutes: 300, live: true, observedAtMs: now - 5000 } };
  assert.equal(shapeQuotas(stalePoll).gemini.remaining, 0, 'stale pre-limit reading cannot clear the hold');
  const freshLivePoll = { gemini: { remaining: 64, used: 36, resetsAt, windowMinutes: 300, live: true, observedAtMs: now + 20_000 } };
  assert.equal(shapeQuotas(freshLivePoll).gemini.remaining, 64, 'post-limit live server measurement overrides synthetic 0%');

  recordUsageLimit('codex', { resetsAtMs: now + 4 * 3600_000 });
  assert.equal(shapeQuotas({}).codex.remaining, 0);
  const codexFresh = { codex: { remaining: 100, used: 0, resetsAt: null, windowMinutes: 300, live: true, observedAtMs: now + 1000 } };
  assert.equal(shapeQuotas(codexFresh).codex.remaining, 100, 'untouched live Codex reading supersedes synthetic usageLimit');
  const onDisk2 = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  assert.equal(onDisk2['usageLimit:codex'], undefined, 'superseded usageLimit is removed from disk cache');
});

test('explicit turn account on recordAntigravityLimit and recordUsageLimit never poisons a newly switched account', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-acct-scope-'));
  const previous = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  const cachePath = path.join(dir, 'quota-resets.json');
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = cachePath;
  t.after(() => {
    if (previous === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE;
    else process.env.AI_CHAT_PANEL_QUOTA_CACHE = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = Date.UTC(2026, 11, 15, 1, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now });

  // Active account is 'default'; a late error from an old turn that ran on 'old-acct' must only mark 'old-acct'.
  recordAntigravityLimit('gemini', 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 4h32m3s.', { account: 'old-acct' });
  recordUsageLimit('gemini', { resetsAtMs: now + 4 * 3600_000, account: 'old-acct' });
  const activeReading = {
    gemini: { remaining: 85, used: 15, resetsAt: now / 1000 + 10000, windowMinutes: 300, live: true, observedAtMs: now },
  };
  assert.equal(shapeQuotas(activeReading).gemini.remaining, 85, 'active account keeps its real 85% reading');
  const onDisk = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  assert.equal(onDisk['agyLimit:gemini'], undefined, 'default active account has no agyLimit stamped');
  assert.equal(onDisk['agyLimit:gemini@old-acct']?.remaining, 0, 'the old turn account received the limit');
});

test('macOS agy hubCommand uses BSD script syntax and discoverDarwin parses ps + lsof', async () => {
  const { discoverDarwin, parseLsofListeners, parsePsCommands } = require('../lib/process-scan.ts');
  const cmd = hubCommand('/Users/u/.local/bin/agy', 47991, 'tok-123', 'darwin');
  assert.equal(cmd.file, '/usr/bin/script');
  assert.deepEqual(cmd.args, ['-q', '/dev/null', '/Users/u/.local/bin/agy', '--hub', '--hub-port', '47991', '--csrf_token', 'tok-123']);

  const psOut = [
    '  631 /usr/sbin/cupsd -l',
    '33498 /Users/u/.local/bin/agy --hub --hub-port 47991 --csrf_token abcdef-1234',
    '34100 /Applications/Antigravity.app/language_server_macos_arm --enable_lsp --csrf_token 9999-aaaa',
  ].join('\n');
  const lsofOut = [
    'p631', 'f12', 'n*:631',
    'p33498', 'f10', 'n127.0.0.1:47991',
    'p34100', 'f9', 'n127.0.0.1:51234', 'f10', 'n[::1]:51235',
  ].join('\n');
  assert.equal(parsePsCommands(psOut).length, 2);
  assert.deepEqual(parseLsofListeners(lsofOut).get(34100), [51234, 51235]);

  const found = await discoverDarwin({
    exec: async (bin) => (bin.endsWith('ps') ? psOut : lsofOut),
  });
  assert.equal(found.procs.length, 2);
  assert.deepEqual(found.procs[0].Ports, [47991]);
  assert.deepEqual(found.procs[1].Ports, [51234, 51235]);
  assert.deepEqual(found.ports, [47991, 51234, 51235]);
});
