'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { keepAwake } = require('../lib/keep-awake.ts');

function helper() {
  const child = new EventEmitter();
  Object.assign(child, { pid: 1, exitCode: null, stdout: new EventEmitter(), kill() { this.killed = true; } });
  return child;
}

test('sleep protection confirms Windows acknowledgement and releases the helper', () => {
  const child = helper(); let command, changes = 0;
  const hold = keepAwake({ platform: 'win32', spawnImpl: (cmd, args, options) => { command = { cmd, args, options }; return child; }, onChange: () => changes++ });
  assert.equal(hold.active, false);
  child.stdout.emit('data', 'awa'); child.stdout.emit('data', 'ke\r\n');
  assert.equal(hold.active, true); assert.equal(changes, 1);
  assert.equal(command.options.windowsHide, true);
  const script = Buffer.from(command.args.at(-1), 'base64').toString('utf16le');
  assert.match(script, /-eq 0/); assert.match(script, /\$parent.Refresh\(\)/);
  hold.release(); hold.release();
  assert.equal(hold.active, false); assert.equal(child.killed, true);
});

test('a failed helper clears its status and reacquires protection', async () => {
  const children = [], errors = [];
  const hold = keepAwake({ platform: 'win32', retryMs: 5, spawnImpl: () => { const child = helper(); children.push(child); return child; }, onError: error => errors.push(error) });
  try {
    children[0].stdout.emit('data', 'awake\n');
    children[0].emit('error', new Error('helper failed')); children[0].emit('exit', 1);
    assert.equal(hold.active, false); assert.equal(errors.length, 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(children.length, 2);
    children[1].stdout.emit('data', 'awake\n'); assert.equal(hold.active, true);
  } finally { hold.release(); }
});

test('missing acknowledgement retries, and release cancels retries', async () => {
  const children = [], errors = [];
  const hold = keepAwake({ platform: 'win32', readyMs: 5, retryMs: 50, spawnImpl: () => { const child = helper(); children.push(child); return child; }, onError: error => errors.push(error) });
  for (let i = 0; i < 2000 && !errors.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(errors.length, 1); assert.equal(children[0].killed, true);
  hold.release(); await new Promise(resolve => setTimeout(resolve, 65));
  assert.equal(children.length, 1);
  assert.equal(keepAwake({ platform: 'aix' }), null);
});

test('Linux holds a sleep inhibitor that ends with the IDE, and macOS asks caffeinate; other systems skip', () => {
  const run = (platform, extra = {}) => { let command; const child = helper(); const hold = keepAwake({ platform, ...extra, spawnImpl: (cmd, args) => { command = { cmd, args }; return child; } }); return { hold, command, child }; };
  const linux = run('linux', { reason: 'Chat run 12345678', lid: false });
  assert.equal(linux.command.cmd, 'systemd-inhibit');
  assert.ok(linux.command.args.includes('--what=sleep') && linux.command.args.includes('--mode=block'));
  assert.ok(linux.command.args.includes('--why=Chat run 12345678'));
  assert.match(linux.command.args.at(-1), new RegExp(`kill -0 ${process.pid}`));
  linux.child.stdout.emit('data', 'awake\n');
  assert.equal(linux.hold.active, true);
  linux.hold.release(); assert.equal(linux.child.killed, true);
  const mac = run('darwin');
  assert.equal(mac.command.cmd, 'caffeinate'); assert.match(mac.command.args.at(-1), new RegExp(`kill -0 ${process.pid}`));
  mac.hold.release();
  assert.equal(keepAwake({ platform: 'freebsd', spawnImpl: () => { throw new Error('unused'); } }), null);
});

test('a real Mac does not sleep during a hold, and may again after it', { skip: process.platform !== 'darwin' && 'needs macOS' }, async () => {
  const held = () => require('node:child_process').execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }).includes('caffeinate');
  const until = async (want: boolean) => { for (let i = 0; i < 50 && held() !== want; i++) await new Promise((resolve) => setTimeout(resolve, 100)); return held(); };
  const hold = keepAwake({ reason: 'test' });
  // `pmset` blocks this process, so the helper's own word can come a moment after what the system already says.
  try { assert.equal(await until(true), true); await new Promise((resolve) => setTimeout(resolve, 300)); assert.equal(hold.active, true); } finally { hold.release(); }
  assert.equal(await until(false), false);
});

test('Linux turns the display off and locks when the lid closes during a hold, and back on when it opens', async () => {
  const calls = []; let closed = false;
  const lid = { read: () => closed, internalOnly: () => true, off: () => calls.push('off'), on: () => calls.push('on'), lockSession: () => calls.push('lock'), pollMs: 5, repeatMs: 40 };
  const child = helper();
  const hold = keepAwake({ platform: 'linux', lid, spawnImpl: () => child });
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    await wait(15); assert.deepEqual(calls, [], 'no lid watching before the inhibitor is confirmed');
    child.stdout.emit('data', 'awake\n');
    await wait(15); assert.deepEqual(calls, []);
    closed = true; await wait(20); assert.deepEqual(calls.slice(0, 2), ['lock', 'off']);
    await wait(70); assert.ok(calls.filter(c => c === 'off').length >= 2, 'display is turned off again if something woke it');
    closed = false; await wait(20); assert.equal(calls.at(-1), 'on');
    closed = true; await wait(20);
  } finally { hold.release(); }
  const seen = calls.length; assert.equal(calls.at(-1), 'on', 'release restores the display');
  closed = false; await wait(20); assert.equal(calls.length, seen, 'watcher stops on release');
});

test('Linux docked setup with closed lid and external monitor never locks or toggles display', async () => {
  const calls = [];
  let docked = true;
  const lid = {
    read: () => true,
    internalOnly: async () => !docked,
    off: () => calls.push('off'),
    on: () => calls.push('on'),
    lockSession: () => calls.push('lock'),
    pollMs: 5,
    repeatMs: 25,
  };
  const child = helper();
  const hold = keepAwake({ platform: 'linux', lid, spawnImpl: () => child });
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    child.stdout.emit('data', 'awake\n');
    await wait(60);
    assert.deepEqual(calls, [], 'docked closed lid must never lock session or blank external monitor');
    docked = false;
    await wait(50);
    assert.deepEqual(calls.slice(0, 2), ['lock', 'off']);
  } finally { hold.release(); }
  assert.equal(calls.at(-1), 'on');
});

test('a helper that answered while the host was blocked is not restarted', { skip: process.platform === 'win32' }, async () => {
  const { spawn } = require('node:child_process');
  const errors = []; let starts = 0;
  const hold = keepAwake({ platform: 'linux', lid: false, readyMs: 100, spawnImpl: (_cmd, _args, options) => { starts++; return spawn('sh', ['-c', 'sleep 0.05; echo awake; exec sleep 5'], options); }, onError: error => errors.push(error.message) });
  try {
    // The answer arrives and the time runs out, both unread; timers come before input when an immediate held the host.
    await new Promise<void>(resolve => setImmediate(() => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); resolve(); }));
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual([hold.active, starts, errors], [true, 1, []]);
  } finally { hold.release(); }
});
