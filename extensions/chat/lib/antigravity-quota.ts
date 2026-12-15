'use strict';

// Antigravity's own language server knows the Gemini quota. Find its process, its CSRF token and its
// listening port, then ask it over Connect RPC. Ported from the retired usage status-bar extension.

const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const { discoverLinux } = require('./process-scan.ts');
const { DEFAULT: DEFAULT_ACCOUNT, accountEnv, accountId } = require('./gemini-accounts.ts');

const QUOTA_RPC = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
// Discovery shells out (PowerShell + netstat), so a miss (Antigravity closed) is not retried on every poll.
const DISCOVERY_RETRY_MS = 30_000;

// Per account: { connection, pending, retryAt }. A reading is tagged with the account it was taken for.
const states = new Map();
const stateOf = (account) => { if (!states.has(account)) states.set(account, { connection: null, pending: null, retryAt: 0, gen: 0 }); return states.get(account); };
let ownHub = null; // { child, port, csrfToken, account } while the hub Clanker started itself is alive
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

/**
 * The processes that may serve the quota RPC, best first, from the candidates PowerShell or /proc listed: the classic
 * `language_server*` (token as `--csrf_token <value>`) or the newer `agy.exe --hub --hub-port=<port> --csrf_token=<value>`.
 * Other agy.exe processes (CLI sessions) carry no token and are skipped.
 */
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

/** Every candidate server with the ports to ask it on: its own when /proc named them, else every listener found. */
async function discoverLanguageServers() {
  if (process.platform !== 'win32' && process.platform !== 'linux') return null;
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
    const stdout = process.platform === 'linux' ? JSON.stringify(await discoverLinux()) : await new Promise<string>((resolve) => {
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
      // The hub port first: it is the one that answers; the other listeners can be HTTPS-only.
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
const blocked = new Set(); // accounts Google refuses until they are verified
const isBlocked = (account = accountId('gemini')) => blocked.has(account);
const refusedUntil = new Map(); // port → when to try the refused summary call again

/** The summary call alone; it is what tells a refused (unverified) account apart. */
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

/** The first discovered server that answers the quota call on one of its ports; null when none does. */
async function probeAndConnect(servers) {
  for (const { candidatePorts, csrfToken, pid } of servers || []) {
    for (const port of candidatePorts) {
      try {
        const data: any = await postConnectRpc(port, QUOTA_RPC, csrfToken, '{}', 800);
        if (data && (data.response?.groups || data.groups)) return { port, csrfToken, pid, initialData: data };
      } catch {
        // Try the next port.
      }
    }
  }
  return null;
}

// ---- Own hub (Linux) ----------------------------------------------------------------------------------------
// The `agy` CLI keeps its CSRF token to itself (it is in no command line and no file), so with only the CLI running
// there is no language server to ask. `agy --hub --hub-port <p> --csrf_token <t>` serves the same RPCs on a port and
// token we choose, and sends no prompt. It insists on a terminal, so it runs under `script`, which supplies a pty.

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

const shellQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

/** The `script -qfc` command line that runs the hub under a pty. */
function hubCommand(agyPath, port, csrfToken) {
  return { file: 'script', args: ['-qfc', `${shellQuote(agyPath)} --hub --hub-port ${port} --csrf_token ${csrfToken}`, '/dev/null'] };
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
async function spawnHub({ agyPath, spawnFn = spawn, env: profileEnv = {} }) {
  const port = await freePort();
  const csrfToken = crypto.randomUUID();
  const { file, args } = hubCommand(agyPath, port, csrfToken);
  const env: Record<string, any> = { ...process.env, ...profileEnv, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  delete env.ANTIGRAVITY_LS_ADDRESS;
  delete env.ANTIGRAVITY_CSRF_TOKEN;
  try { return { child: spawnFn(file, args, { stdio: 'ignore', detached: true, env }), port, csrfToken }; } catch { return null; }
}

// The hub runs as a process-group leader: `script` and the `agy` under it both get the signal.
const killHub = (child) => { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* already gone */ } } };

async function startOwnHub({ agyPath = locateAgy(), spawnFn = spawn, account = accountId('gemini') } = {}) {
  if (process.platform !== 'linux' || !agyPath || account !== accountId('gemini')) return null;
  if (ownHub && ownHub.account === account) return ownHub;
  if (ownHub) stopOwnHub();
  const spawned = await spawnHub({ agyPath, spawnFn, env: accountEnv('gemini') });
  if (!spawned) return null;
  const { child, port, csrfToken } = spawned;
  const hub = { child, port, csrfToken, account };
  for (const event of ['error', 'exit']) child.on(event, () => { if (ownHub === hub) ownHub = null; });
  ownHub = hub;
  // Ready once a quota answers; the hub needs a few seconds to sign in.
  for (let attempt = 0; attempt < 20 && ownHub === hub; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 750));
    try { return { ...hub, initialData: await readQuota(hub, 1500, account) }; } catch { /* not listening yet */ }
  }
  if (ownHub === hub) stopOwnHub();
  return null;
}

process.once('exit', stopOwnHub);

async function connect(account, gen) {
  let connection = null;
  // The IDE's language server belongs to the default sign-in only.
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

/** The active account's quota, `{ data, port, pid, account }`, or null. Concurrent callers share one discovery. */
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
  if (process.platform !== 'linux') throw new Error('Reading another account without switching needs Linux for now.');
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

module.exports = { readQuotaOnce, fetchQuotaSummary, callLanguageServer, pickLanguageServer, rankLanguageServers, stopOwnHub, resetConnection, hubCommand, userStatusGroups, isBlocked, VERIFY };
