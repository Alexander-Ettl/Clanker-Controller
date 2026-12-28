'use strict';

// Linux counterpart of the PowerShell discovery in antigravity.js / antigravity-quota.js: finds the Antigravity language
// server (or `agy --hub`) by the --csrf_token on its command line, and the TCP ports that process listens on.
// Returns the same shape the Windows script prints: { procs: [{ ProcessId, CommandLine }], ports: [number] }.

const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');

const SERVER_NAME = /^(language_server|agy$)/;

/** `ss -ltnpH` lines -> { pid: [port] }. The users:(("name",pid=12,fd=3)) column names the owner. */
function parseSsListeners(text) {
  const byPid = new Map();
  for (const line of String(text).split('\n')) {
    const local = /^\S+\s+\d+\s+\d+\s+(\S+)\s/.exec(line.trim());
    const port = Number(local?.[1].split(':').pop());
    if (!Number.isFinite(port) || port <= 0) continue;
    for (const match of line.matchAll(/pid=(\d+)/g)) {
      const pid = Number(match[1]);
      byPid.set(pid, [...(byPid.get(pid) || []), port]);
    }
  }
  return byPid;
}

function defaultExec(file, args) {
  return new Promise((resolve) => execFile(file, args, { encoding: 'utf8', timeout: 4000 }, (error, out) => resolve(error ? '' : String(out || ''))));
}

/** A process's environment as a map; empty when it cannot be read (another user's process, or one that just ended). */
function envOf(pid, readFile) {
  const env = new Map();
  try {
    for (const entry of String(readFile(`/proc/${pid}/environ`, 'utf8')).split('\0')) {
      const at = entry.indexOf('=');
      if (at > 0) env.set(entry.slice(0, at), entry.slice(at + 1));
    }
  } catch { /* unreadable */ }
  return env;
}

/**
 * Every process whose name looks like the server and that carries a token, read from /proc. Antigravity 2.x keeps the token
 * off the command line (`--read_host_bridge_token_from_stdin`) and hands it over as ANTIGRAVITY_SERVER_CSRF_TOKEN instead, so a
 * token found there is returned as if it had been on the command line.
 */
function readProcs({ readdir = fs.readdirSync, readFile = fs.readFileSync } = {}) {
  const procs = [];
  let names = [];
  try { names = readdir('/proc'); } catch { return procs; }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const args = String(readFile(`/proc/${name}/cmdline`, 'utf8')).split('\0').filter(Boolean);
      const base = (args[0] || '').split('/').pop();
      if (!SERVER_NAME.test(base)) continue;
      const env = envOf(name, readFile);
      let commandLine = args.join(' ');
      const envToken = env.get('ANTIGRAVITY_SERVER_CSRF_TOKEN');
      if (!/csrf_token/.test(commandLine)) {
        if (!envToken) continue;
        commandLine += ` --csrf_token ${envToken}`;
      }
      procs.push({ ProcessId: Number(name), CommandLine: commandLine, Home: env.get('HOME') || null });
    } catch { /* the process ended, or belongs to someone else */ }
  }
  return procs;
}

// The hubs Clanker starts for another Google account (see gemini-accounts.js) carry a token too, and run under that account's
// own HOME. Asking one of them would report that account's quota as the signed-in one's, so only processes under this HOME count.
// Each process also names the ports it listens on, so a caller asks it on those and not on every other server's.
async function discoverLinux({ exec = defaultExec, home = os.homedir(), ...io } = {}) {
  const procs = readProcs(io).filter((proc) => !proc.Home || proc.Home === home);
  if (!procs.length) return { procs, ports: [] };
  const owned = parseSsListeners(await exec('ss', ['-ltnpH']));
  for (const proc of procs) proc.Ports = owned.get(proc.ProcessId) || [];
  return { procs, ports: [...new Set(procs.flatMap((proc) => proc.Ports))] };
}

/** `lsof -nP -iTCP -sTCP:LISTEN -F pn` lines -> { pid: [port] }. */
function parseLsofListeners(text) {
  const byPid = new Map();
  let pid = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('p')) {
      const n = Number(line.slice(1));
      pid = Number.isFinite(n) && n > 0 ? n : null;
    } else if (line.startsWith('n') && pid !== null) {
      const port = Number(line.slice(1).split(':').pop());
      if (Number.isFinite(port) && port > 0) {
        const list = byPid.get(pid) || [];
        if (!list.includes(port)) byPid.set(pid, [...list, port]);
      }
    }
  }
  return byPid;
}

/** `ps -eo pid=,command=` lines -> matching Antigravity language servers / agy hubs carrying a CSRF token. */
function parsePsCommands(text) {
  const procs = [];
  for (const raw of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(raw);
    if (!m) continue;
    const pid = Number(m[1]);
    const commandLine = m[2].trim();
    const first = commandLine.split(/\s+/)[0] || '';
    const base = first.split('/').pop() || '';
    if (!SERVER_NAME.test(base) || !/csrf_token/.test(commandLine)) continue;
    procs.push({ ProcessId: pid, CommandLine: commandLine });
  }
  return procs;
}

async function readProcsDarwin({ exec = defaultExec } = {}) {
  return parsePsCommands(await exec('/bin/ps', ['-eo', 'pid=,command=']));
}

async function discoverDarwin({ exec = defaultExec } = {}) {
  const procs = await readProcsDarwin({ exec });
  if (!procs.length) return { procs, ports: [] };
  const owned = parseLsofListeners(await exec('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn']));
  for (const proc of procs) proc.Ports = owned.get(proc.ProcessId) || [];
  return { procs, ports: [...new Set(procs.flatMap((proc) => proc.Ports))] };
}

module.exports = { discoverLinux, discoverDarwin, parseSsListeners, parseLsofListeners, parsePsCommands, readProcs, readProcsDarwin };
