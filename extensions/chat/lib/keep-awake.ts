'use strict';

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');

// ES_CONTINUOUS | ES_SYSTEM_REQUIRED stays in force only while the calling thread lives, so a small helper
// process holds it and exits by itself if the IDE dies. Idle sleep is blocked; closing a laptop lid still sleeps (Windows).
const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -Namespace Clanker -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
if ([Clanker.Power]::SetThreadExecutionState([uint32]2147483649) -eq 0) { throw 'Windows rejected the sleep request' }
[Console]::Out.WriteLine('awake')
$parent = Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue
try { while ($parent -and -not $parent.HasExited) { Start-Sleep -Seconds 5; $parent.Refresh() } }
finally { [void][Clanker.Power]::SetThreadExecutionState([uint32]2147483648) }`;

// Linux and macOS: the OS tool holds the request while a tiny shell loop runs, and the loop ends when the IDE does,
// which releases it. Only `sleep` is requested, like Windows' ES_SYSTEM_REQUIRED: logind refused the combined `idle:sleep` request
// on a real Ubuntu 24.04 guest while accepting each part, and `sleep` is the one that stops suspend, idle-triggered or not. The loop prints "awake" once the lock is held, the same signal the Windows helper gives.
const WATCH = `echo awake; while kill -0 ${process.pid} 2>/dev/null; do sleep 5; done`;
function helperFor(platform, reason = 'A task is running') {
  const why = String(reason || '').replace(/[\r\n]+/g, ' ').trim() || 'A task is running';
  if (platform === 'win32') return ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')]];
  if (platform === 'linux') return ['systemd-inhibit', ['--what=sleep', '--who=Clanker Controller', `--why=${why}`, '--mode=block', 'sh', '-c', WATCH]];
  if (platform === 'darwin') return ['caffeinate', ['-i', '-w', String(process.pid), 'sh', '-c', 'echo awake; sleep 86400']]; // not yet run on a Mac
  return null;
}

// Linux only. The sleep inhibitor above also makes the desktop ignore a closed lid, which leaves the panel lit in a bag.
// While any hold is active a closed lid therefore turns the display off (and locks the session, as a suspend would),
// and opening it turns the display back on. A docked setup (an external monitor still enabled) is left alone.
const LID_DIR = '/proc/acpi/button/lid';
function readLidClosed() {
  try {
    for (const name of fs.readdirSync(LID_DIR)) {
      const state = fs.readFileSync(`${LID_DIR}/${name}/state`, 'utf8');
      if (/closed/i.test(state)) return true;
      if (/open/i.test(state)) return false;
    }
  } catch { /* no lid switch on this machine */ }
  return false;
}
const run = (cmd, args): Promise<string | null> => new Promise(resolve => execFile(cmd, args, { timeout: 5000 }, (error, stdout) => resolve(error ? null : String(stdout))));
const INTERNAL = /^(eDP|LVDS|DSI)/i;
const DRM_DIR = '/sys/class/drm';
function hasExternalDrmOutput() {
  try {
    let sawAny = false;
    for (const name of fs.readdirSync(DRM_DIR)) {
      const m = /^card\d+-(.+)$/.exec(name);
      if (!m) continue;
      let status;
      try { status = fs.readFileSync(`${DRM_DIR}/${name}/status`, 'utf8').trim(); } catch { continue; }
      sawAny = true;
      if (status !== 'connected' || INTERNAL.test(m[1])) continue;
      let enabled = '';
      try { enabled = fs.readFileSync(`${DRM_DIR}/${name}/enabled`, 'utf8').trim(); } catch { /* fallback to connected */ }
      if (!enabled || enabled === 'enabled') return true;
    }
    if (sawAny) return false;
  } catch { /* no sysfs drm */ }
  return null;
}
async function onlyInternalPanel() {
  const drmExternal = hasExternalDrmOutput();
  if (drmExternal !== null) return !drmExternal;
  const json = await run('kscreen-doctor', ['-j']);
  if (!json) return true; // not KDE: the other tools only touch the whole session anyway
  try { return !JSON.parse(json).outputs.some(o => o.enabled && o.connected && !INTERNAL.test(o.name)); } catch { return true; }
}
async function screenOff() {
  if (!(await onlyInternalPanel())) return;
  if (process.env.XDG_SESSION_TYPE === 'x11') await run('xset', ['dpms', 'force', 'off']);
  else if ((await run('kscreen-doctor', ['--dpms', 'off'])) === null && process.env.XDG_SESSION_TYPE !== 'wayland') await run('xset', ['dpms', 'force', 'off']);
}
const screenOn = () => process.env.XDG_SESSION_TYPE === 'x11' ? run('xset', ['dpms', 'force', 'on']) : run('kscreen-doctor', ['--dpms', 'on']);
const lock = () => run('loginctl', ['lock-session']);

function watchLid({ read = readLidClosed, internalOnly = onlyInternalPanel, off = screenOff, on = screenOn, lockSession = lock, pollMs = 2000, repeatMs = 30000 } = {}) {
  let closed = false, dimmed = false, last = 0, stopped = false, busy = false;
  const blank = async (shouldLock) => {
    if (busy || stopped) return;
    busy = true;
    try {
      if (!(await internalOnly()) || stopped) return;
      const firstBlank = !dimmed;
      dimmed = true;
      if (shouldLock || firstBlank) lockSession();
      off();
    } finally { busy = false; }
  };
  const tick = () => {
    if (stopped) return;
    const now = read();
    if (now && !closed) { closed = true; last = Date.now(); void blank(true); }
    else if (now && Date.now() - last >= repeatMs) { last = Date.now(); void blank(false); } // something woke the panel
    else if (!now && closed) { closed = false; if (dimmed) { dimmed = false; on(); } }
  };
  const timer = setInterval(tick, pollMs); timer.unref?.();
  tick();
  return () => { stopped = true; clearInterval(timer); if (dimmed) { dimmed = false; on(); } };
}
let sharedLid = null, sharedCount = 0;
function holdLid(options) {
  if (options) return watchLid(options);
  if (!sharedCount++) sharedLid = watchLid();
  let done = false;
  return () => { if (done) return; done = true; if (!--sharedCount) { sharedLid(); sharedLid = null; } };
}

function keepAwake({ platform = process.platform, reason, spawnImpl = spawn, onChange = () => {}, onError = error => require('./log.ts').warn('keep awake', error), retryMs = 5000, readyMs = 15000, lid }: Record<string, any> = {}) {
  const helper = helperFor(platform, reason);
  if (!helper) return null;
  let child, active = false, released = false, retry, timeout, stopLid = null;
  const endLid = () => { stopLid?.(); stopLid = null; };
  const launch = () => {
    if (released) return;
    let failed = false, output = '';
    const fail = error => {
      if (failed || released) return;
      failed = true; active = false; clearTimeout(timeout); endLid();
      child?.kill(); onError(error); onChange();
      retry = setTimeout(launch, retryMs); retry.unref?.();
    };
    try {
      child = spawnImpl(helper[0], helper[1], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.on('data', data => {
        if (failed || released) return;
        output = (output + data).slice(-100);
        if (!active && /(?:^|\n)awake\r?\n/.test(output)) { active = true; clearTimeout(timeout); if (platform === 'linux' && lid !== false && !stopLid) stopLid = holdLid(lid); onChange(); }
      });
      child.once('error', fail);
      child.once('exit', code => fail(new Error(`Sleep helper exited (${code}); retrying`)));
      // After a long block of the host this timer runs before the confirmation that is already waiting in the pipe is read.
      timeout = setTimeout(() => setImmediate(() => { if (!active) fail(new Error('Sleep helper did not confirm its request; retrying')); }), readyMs); timeout.unref?.();
      child.unref?.(); child.stdout.unref?.();
    } catch (error) { fail(error); }
  };
  launch();
  return { get active() { return active; }, release() {
    if (released) return;
    released = true; active = false; clearTimeout(retry); clearTimeout(timeout); endLid();
    if (child?.pid && child.exitCode === null) child.kill();
  } };
}

module.exports = { keepAwake };
