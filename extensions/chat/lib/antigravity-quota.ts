'use strict';


const { execFile, spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const { discoverLinux, discoverDarwin, readProcs, readProcsDarwin } = require('./process-scan.ts');
const { DEFAULT: DEFAULT_ACCOUNT, accountEnv, accountId } = require('./gemini-accounts.ts');

const QUOTA_RPC = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const DISCOVERY_RETRY_MS = 30_000;

const states = new Map();
const stateOf = (account) => { if (!states.has(account)) states.set(account, { connection: null, pending: null, retryAt: 0, gen: 0 }); return states.get(account); };
let ownHub = null;
const OWN_HUB_RETRY_MS = 2 * 60_000; // a hub that never signed in is not tried again for a while
const USER_STATUS_RPC = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const FIVE_HOURS_S = 5 * 3600;

function postConnectRpc(port, path, csrfToken, postData = '{}', timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Codeium-Csrf-Token': csrfToken,
          'Connect-Protocol-Version': '1',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 300)}`));
          try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    req.write(postData);
    req.end();
  });
}

function rankLanguageServers(procs) {
  const withToken = (procs || []).filter((p) => p?.CommandLine && /--csrf_token[=\s]+[a-f0-9-]+/i.test(p.CommandLine));
  const rank = (p) => (p.CommandLine.includes('--enable_lsp') ? 0 : p.CommandLine.includes('--hub') ? 1 : 2);
  return withToken.map((p, i) => [p, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([target]) => {
    const hubPort = Number(target.CommandLine.match(/--hub-port[=\s]+(\d+)/i)?.[1]);
    return {
      pid: String(target.ProcessId),
      csrfToken: target.CommandLine.match(/--csrf_token[=\s]+([a-f0-9-]+)/i)[1],
      hubPort: Number.isFinite(hubPort) ? hubPort : null,
      ...(Array.isArray(target.Ports) ? { ports: target.Ports } : {}),
    };
  });
}

const pickLanguageServer = (procs) => rankLanguageServers(procs)[0] || null;

async function discoverLanguageServers() {
  if (process.platform !== 'win32' && process.platform !== 'linux' && process.platform !== 'darwin') return null;
  try {
    const psScript = [
      '$procs = @(Get-CimInstance Win32_Process -Filter "name like \'language_server%\' or name = \'agy.exe\'" | Where-Object { $_.CommandLine -match \'csrf_token\' } | Select-Object ProcessId, CommandLine)',
      '$pids = @($procs | ForEach-Object { [int]$_.ProcessId })',
      // netstat, not Get-NetTCPConnection: that cmdlet loads a module and took over a second on its own, which with PowerShell's startup ran past the timeout.
      '$ports = @(netstat -ano -p tcp | ForEach-Object {',
      '  $parts = $_.Trim() -split "\\s+"',
      '  if ($parts.Length -ge 5 -and $pids -contains [int]$parts[-1] -and ($parts[3] -match "LISTENING|ABH")) {',
      '    [int]($parts[1] -split ":")[-1]',
      '  }',
      '})',
      'ConvertTo-Json @{ procs = $procs; ports = $ports }',
    ].join('\n');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const stdout = process.platform === 'linux'
      ? JSON.stringify(await discoverLinux())
      : process.platform === 'darwin'
        ? JSON.stringify(await discoverDarwin())
        : await new Promise<string>((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { encoding: 'utf8', windowsHide: true, timeout: 12000 },
        (err, out) => resolve(err ? '' : (out || '')),
      );
    });
    if (!stdout.trim()) return null;
    let parsed;
    try { parsed = JSON.parse(stdout); } catch { return null; }
    const rawProcs = parsed.procs ? (Array.isArray(parsed.procs) ? parsed.procs : [parsed.procs]) : [];
    const rawPorts = parsed.ports ? (Array.isArray(parsed.ports) ? parsed.ports : [parsed.ports]) : [];
    return rankLanguageServers(rawProcs).map((server) => ({
      pid: server.pid,
      csrfToken: server.csrfToken,
      candidatePorts: [...new Set([server.hubPort, ...(server.ports || rawPorts)].map(Number).filter((port) => Number.isFinite(port) && port > 0))],
    }));
  } catch {
    return null;
  }
}

const hasGroups = (data) => Boolean(data && (data.response?.groups || data.groups));

/**
 * The summary's shape, built from GetUserStatus for an account whose summary call Google refuses ("Verify your
 * account"). Each Gemini model carries the binding bucket; its reset time tells 5h from weekly. Claude/GPT models
 * there always read full, so that group is left out rather than shown wrong.
 */
function userStatusGroups(status, now = Date.now()) {
  const configs = status?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
  const quotas = (Array.isArray(configs) ? configs : []).filter((c) => /^gemini\b/i.test(c?.label || '') && c.quotaInfo).map((c) => c.quotaInfo);
  if (!quotas.length) return null;
  const fraction = (q) => (typeof q.remainingFraction === 'number' ? q.remainingFraction : 0);
  const low = quotas.reduce((a, b) => (fraction(b) < fraction(a) ? b : a));
  const weekly = Date.parse(low.resetTime) / 1000 - now / 1000 > FIVE_HOURS_S + 600;
  const bucket = { bucketId: weekly ? 'gemini-weekly' : 'gemini-5h', remainingFraction: fraction(low), resetTime: low.resetTime, ...(fraction(low) < 1 ? { description: 'From model status' } : {}) };
  return { groups: [{ displayName: 'Gemini Models', buckets: [bucket] }] };
}

const VERIFY = /Verify your account|not eligible for Antigravity/i;
const SUMMARY_REFUSED = /Verify your account|not eligible for Antigravity|PERMISSION_DENIED|UNIMPLEMENTED|HTTP (?:403|404|501)\b/i;
const blocked = new Set();
const isBlocked = (account = accountId('gemini')) => blocked.has(account);
const refusedUntil = new Map();

async function readSummary({ port, csrfToken }, account, timeoutMs) {
  try {
    const data = await postConnectRpc(port, QUOTA_RPC, csrfToken, '{}', timeoutMs);
    blocked.delete(account);
    refusedUntil.delete(port);
    return { data };
  } catch (err) {
    if (VERIFY.test(err.message)) blocked.add(account);
    return { error: err.message };
  }
}

async function readQuota({ port, csrfToken }, timeoutMs = 1500, account = accountId('gemini')) {
  let summaryError = '';
  if ((refusedUntil.get(port) || 0) <= Date.now()) {
    const { data, error } = await readSummary({ port, csrfToken }, account, timeoutMs);
    if (hasGroups(data)) return data;
    summaryError = error || '';
    // Only cache a summary refusal and fall back to GetUserStatus when the server explicitly refused
    // RetrieveUserQuotaSummary (e.g. unverified account / permission denied). Transient startup errors
    // (ECONNREFUSED, timeout, auth still warming up) must retry RetrieveUserQuotaSummary on the next poll
    // instead of poisoning this port into 1-stat GetUserStatus fallback for 5 minutes.
    if (!SUMMARY_REFUSED.test(summaryError)) {
      throw new Error(summaryError || 'No quota');
    }
    refusedUntil.set(port, Date.now() + 5 * 60_000);
  }
  const fallback = userStatusGroups(await postConnectRpc(port, USER_STATUS_RPC, csrfToken, '{}', timeoutMs + 1000).catch(() => null));
  if (fallback) return fallback;
  throw new Error(summaryError || 'No quota');
}

async function probeAndConnect(servers) {
  for (const { candidatePorts, csrfToken, pid } of servers || []) {
    for (const port of candidatePorts) {
      try {
        const data: any = await postConnectRpc(port, QUOTA_RPC, csrfToken, '{}', 800);
        if (data && (data.response?.groups || data.groups)) return { port, csrfToken, pid, initialData: data };
      } catch {
      }
    }
  }
  return null;
}


function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

const shellQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
const psQuote = (text) => `'${String(text).replace(/'/g, "''")}'`;
// The agy CLI keeps its CSRF token to itself, so with only the CLI installed (no Antigravity IDE running) Clanker
// starts its own `agy --hub` on a port and token it chooses. Platforms where that hub can run:
const HUB_PLATFORMS = new Set(['linux', 'win32', 'darwin']);

/**
 * agy --hub insists on a terminal. Linux: util-linux `script -qfc`. macOS: BSD `script -q /dev/null <cmd> <args...>`.
 * Windows: Start-Process gives it a hidden console of its own and prints the hub's PID.
 */
function hubCommand(agyPath, port, csrfToken, platform = process.platform) {
  if (platform === 'win32') {
    const args = ['--hub', '--hub-port', String(port), '--csrf_token', csrfToken].map(psQuote).join(',');
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `(Start-Process -FilePath ${psQuote(agyPath)} -ArgumentList ${args} -WindowStyle Hidden -PassThru).Id`] };
  }
  if (platform === 'darwin') {
    return { file: '/usr/bin/script', args: ['-q', '/dev/null', agyPath, '--hub', '--hub-port', String(port), '--csrf_token', csrfToken] };
  }
  return { file: 'script', args: ['-qfc', `${shellQuote(agyPath)} --hub --hub-port ${port} --csrf_token ${csrfToken}`, '/dev/null'] };
}

const processAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; } };

/** A child-process stand-in for a hub Start-Process detached: it emits `exit` once the PID is gone. */
function watchPid(pid, { intervalMs = 5000, alive = processAlive } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  const timer = setInterval(() => { if (!alive(pid)) { clearInterval(timer); child.emit('exit', null); } }, intervalMs);
  timer.unref?.();
  child.stopWatching = () => clearInterval(timer);
  return child;
}

/**
 * The token names the editor process that owns the hub. VS Code ends a crashed or hung extension host with a signal, so
 * neither deactivate() nor the 'exit' handler runs and the detached hub (about 100 MB) would stay until the next login.
 */
const OWNED_TOKEN = /--csrf_token[=\s]+c1a9ce50-([0-9a-f]{8})-/i;
const ownedToken = (ownerPid = process.pid) => `c1a9ce50-${ownerPid.toString(16).padStart(8, '0')}-${crypto.randomUUID()}`;

/** PIDs of the hubs whose owning editor process is gone; hubs of other programs carry no such token and are never listed. */
function orphanHubs(procs, alive = processAlive) {
  return (procs || []).filter((proc) => {
    const owner = parseInt(OWNED_TOKEN.exec(proc?.CommandLine || '')?.[1] || '', 16);
    return owner > 0 && !alive(owner);
  }).map((proc) => Number(proc.ProcessId));
}

async function listAgyProcesses() {
  if (process.platform === 'linux') return readProcs();
  if (process.platform === 'darwin') return readProcsDarwin();
  if (process.platform !== 'win32') return [];
  const script = 'ConvertTo-Json @(Get-CimInstance Win32_Process -Filter "name = \'agy.exe\'" | Select-Object ProcessId, CommandLine)';
  const out = await new Promise<string>((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 12000 }, (err, text) => resolve(err ? '' : String(text || ''))));
  try { return [].concat(JSON.parse(out) || []); } catch { return []; }
}

let swept = false;
/** Once per editor process: stops the hubs that crashed windows left behind. */
async function sweepOrphanHubs() {
  if (swept) return;
  swept = true;
  for (const pid of orphanHubs(await listAgyProcesses())) {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => {});
    else try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

function locateAgy() {
  try { return require('./binary-locator.ts').locate('gemini')?.path || null; } catch { return null; }
}

function stopOwnHub() {
  const hub = ownHub;
  ownHub = null;
  if (!hub) return;
  refusedUntil.delete(hub.port);
  const state = states.get(hub.account);
  if (state?.connection?.pid === `own:${hub.child.pid}`) state.connection = null;
  killHub(hub.child);
}

/** Free any previous hub and clear retry backoff; `force` also restarts the active account's hub (after a fresh sign-in). */
function resetConnection(account = accountId('gemini'), { force = false } = {}) {
  if (ownHub && (force || ownHub.account !== account)) stopOwnHub();
  for (const state of states.values()) {
    state.retryAt = 0;
    if (force) { state.gen += 1; state.connection = null; state.pending = null; }
  }
}

/** A hub for one profile (`env` is its HOME etc.), on a port and token of our own; null when it cannot start. */
async function spawnHub({ agyPath, spawnFn = spawn, execFileFn = execFile, env: profileEnv = {}, platform = process.platform }) {
  void sweepOrphanHubs().catch(() => {});
  const port = await freePort();
  const csrfToken = ownedToken();
  const { file, args } = hubCommand(agyPath, port, csrfToken, platform);
  const env: Record<string, any> = { ...process.env, ...profileEnv, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  delete env.ANTIGRAVITY_LS_ADDRESS;
  delete env.ANTIGRAVITY_CSRF_TOKEN;
  if (platform === 'win32') {
    // Start-Process inherits this environment, so the profile's USERPROFILE reaches agy.
    const pid = await new Promise<number>((resolve) => {
      execFileFn(file, args, { encoding: 'utf8', windowsHide: true, timeout: 15000, env }, (err, out) => resolve(err ? 0 : Number(String(out).trim().split(/\s+/).pop())));
    });
    return Number.isInteger(pid) && pid > 0 ? { child: watchPid(pid), port, csrfToken } : null;
  }
  try { return { child: spawnFn(file, args, { stdio: 'ignore', detached: true, env }), port, csrfToken }; } catch { return null; }
}

const killHub = (child) => {
  if (process.platform === 'win32') {
    // Synchronous so it also runs from the process 'exit' handler; /T takes agy's language server with it.
    child.stopWatching?.();
    try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }); } catch {   }
    return;
  }
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {   } }
};

async function startOwnHub({ agyPath = locateAgy(), spawnFn = spawn, account = accountId('gemini') } = {}) {
  if (!HUB_PLATFORMS.has(process.platform) || !agyPath || account !== accountId('gemini')) return null;
  if (ownHub && ownHub.account === account) return ownHub;
  if (ownHub) stopOwnHub();
  const spawned = await spawnHub({ agyPath, spawnFn, env: accountEnv('gemini') });
  if (!spawned) return null;
  const { child, port, csrfToken } = spawned;
  const hub = { child, port, csrfToken, account };
  for (const event of ['error', 'exit']) child.on(event, () => { if (ownHub === hub) ownHub = null; });
  ownHub = hub;
  for (let attempt = 0; attempt < 20 && ownHub === hub; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 750));
    try { return { ...hub, initialData: await readQuota(hub, 1500, account) }; } catch {   }
  }
  if (ownHub === hub) stopOwnHub();
  return null;
}

process.once('exit', stopOwnHub);

async function connect(account, gen) {
  let connection = null;
  if (account === DEFAULT_ACCOUNT) {
    connection = await probeAndConnect(await discoverLanguageServers());
  }
  if (!connection) {
    const hub = await startOwnHub({ account });
    if (hub) connection = { port: hub.port, csrfToken: hub.csrfToken, pid: `own:${hub.child.pid}`, initialData: hub.initialData };
  }
  const state = stateOf(account);
  if (gen !== state.gen) return null;
  if (!connection) { state.retryAt = Date.now() + (account === DEFAULT_ACCOUNT ? DISCOVERY_RETRY_MS : OWN_HUB_RETRY_MS); return null; }
  state.connection = { port: connection.port, csrfToken: connection.csrfToken, pid: connection.pid };
  const data = connection.initialData ?? await readQuota(connection, 1500, account).catch(() => undefined);
  return { data, port: connection.port, pid: connection.pid, account };
}

async function fetchQuotaSummary() {
  const account = accountId('gemini');
  const state = stateOf(account);
  if (state.connection) {
    const { port, pid } = state.connection;
    try { return { data: await readQuota(state.connection, 1500, account), port, pid, account }; } catch { state.connection = null; }
  }
  if (Date.now() < state.retryAt) return null;
  if (!state.pending) {
    const run = connect(account, state.gen).finally(() => { if (state.pending === run) state.pending = null; });
    state.pending = run;
  }
  return state.pending;
}

/**
 * Any other call on the active account's language server (GetAuthStatus, GetUserStatus ...); null when none answers.
 * `errors`: a refused call returns `{ error }` with Google's message instead of null.
 */
async function callLanguageServer(rpc, { errors = false, payload = '{}', timeoutMs = 2500 } = {}) {
  const account = accountId('gemini');
  const state = stateOf(account);
  if (!state.connection) await fetchQuotaSummary();
  if (!state.connection) return null;
  if (rpc === 'RetrieveUserQuotaSummary') {
    const { data, error } = await readSummary(state.connection, account, timeoutMs);
    return data || (errors ? { error } : null);
  }
  try { return await postConnectRpc(state.connection.port, `/exa.language_server_pb.LanguageServerService/${rpc}`, state.connection.csrfToken, payload, timeoutMs); }
  catch (err) { return errors ? { error: err.message } : null; }
}

/**
 * One look at the quota of an account that is not the active one, without switching: the IDE's language server for the
 * default sign-in when it runs, otherwise a short-lived hub under that profile's own HOME and token (Linux), stopped as soon
 * as it has answered. The active account's hub and token are not touched. Throws with a reason when there is no way to ask.
 */
async function readQuotaOnce({ account, env = {}, agyPath = locateAgy(), spawnFn = spawn, attempts = 24, waitMs = 750 }: Record<string, any> = {}) {
  if (account === DEFAULT_ACCOUNT) {
    const found = await probeAndConnect(await discoverLanguageServers().catch(() => null));
    if (found?.initialData) return found.initialData;
  }
  if (!HUB_PLATFORMS.has(process.platform)) throw new Error('Reading another account without switching needs Linux or Windows for now.');
  if (!agyPath) throw new Error('The agy CLI was not found.');
  const hub = await spawnHub({ agyPath, spawnFn, env });
  if (!hub) throw new Error('The agy hub could not start.');
  let exited = false;
  hub.child.on?.('exit', () => { exited = true; });
  hub.child.on?.('error', () => { exited = true; });
  try {
    let last = null;
    for (let attempt = 0; attempt < attempts && !exited; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      try { return await readQuota(hub, 1500, account); } catch (err) { last = err; }
    }
    if (last && VERIFY.test(last.message)) throw new Error('Google asks you to verify this account first.');
    throw new Error(exited ? 'This account is not signed in, or agy stopped before it answered.' : 'agy did not answer in time. Is this account signed in?');
  } finally {
    refusedUntil.delete(hub.port);
    killHub(hub.child);
  }
}

module.exports = { spawnHub, watchPid, ownedToken, orphanHubs, readQuotaOnce, fetchQuotaSummary, callLanguageServer, pickLanguageServer, rankLanguageServers, stopOwnHub, resetConnection, hubCommand, userStatusGroups, isBlocked, VERIFY };
