'use strict';

// One-click "Connect Dot": publishes the agent bridge (127.0.0.1:47621) through Tailscale Funnel, makes the clean
// connector URL and a short pairing code. ChatGPT's OAuth sign-in to the bridge asks for that code; clankerd
// (agent_bridge_oauth.rs) reads its SHA-256 from `people/pairing.json`. No token is ever copied by hand.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

type ExecResult = { code: number | null; stdout: string; stderr: string };
type Exec = (file: string, args: string[], opts?: { timeoutMs?: number }) => Promise<ExecResult>;
type TailscaleState = {
  installed: boolean;
  running: boolean;
  loggedIn: boolean;
  dnsName: string | null;
  httpsEnabled: boolean;
  funnelAllowed: boolean | null;
  servingPort: number | null;
  funnelOn: boolean;
  foreignTarget: string | null;
  authUrl: string | null;
  binary: string | null;
};
type FunnelOutcome =
  | { ok: true; url: string; changed: boolean }
  | { ok: false; step: 'install' | 'login' | 'enable-https' | 'enable-funnel' | 'operator' | 'error'; message: string; actionUrl?: string };

const CHATGPT_PLUGINS_URL = 'https://chatgpt.com/plugins';
const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download';
const WINDOWS_TAILSCALE = 'C:\\Program Files\\Tailscale\\tailscale.exe';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DENIED = /access denied|permission denied|must be root|use 'sudo tailscale|sudo tailscale/i;

function parseJson(text: string): any {
  try { return JSON.parse(text); } catch { return null; }
}

async function findTailscale(exec: Exec, platform: string): Promise<string | null> {
  const candidates = platform === 'win32' ? ['tailscale', WINDOWS_TAILSCALE] : ['tailscale'];
  for (const file of candidates) {
    try {
      const res = await exec(file, ['version'], { timeoutMs: 5000 });
      if (res.code === 0) return file;
    } catch { /* not this one */ }
  }
  return null;
}

/** "/" handler target of the funnel config for `<dns>:443`, and whether Funnel is on for it. */
function funnelConfig(status: any, dnsName: string | null): { target: string | null; allowed: boolean } {
  if (!status || !dnsName) return { target: null, allowed: false };
  const key = `${dnsName}:443`;
  const target = status?.Web?.[key]?.Handlers?.['/']?.Proxy;
  return { target: typeof target === 'string' ? target : null, allowed: status?.AllowFunnel?.[key] === true };
}

function portOf(target: string | null): number | null {
  const m = /^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(String(target || ''));
  return m ? Number(m[1]) : null;
}

async function tailscaleState({ exec, platform = process.platform, port = 47621 }: { exec: Exec; platform?: string; port?: number }): Promise<TailscaleState> {
  const state: TailscaleState = {
    installed: false, running: false, loggedIn: false, dnsName: null, httpsEnabled: false, funnelAllowed: null,
    servingPort: null, funnelOn: false, foreignTarget: null, authUrl: null, binary: null,
  };
  const binary = await findTailscale(exec, platform);
  if (!binary) return state;
  state.installed = true;
  state.binary = binary;
  const status = parseJson((await exec(binary, ['status', '--json'], { timeoutMs: 8000 }).catch(() => ({ stdout: '' } as ExecResult))).stdout);
  if (!status) return state;
  state.running = status.BackendState === 'Running';
  state.loggedIn = state.running || (status.BackendState !== 'NeedsLogin' && Boolean(status.Self?.DNSName));
  state.authUrl = typeof status.AuthURL === 'string' && /^https:\/\//.test(status.AuthURL) ? status.AuthURL : null;
  state.dnsName = typeof status.Self?.DNSName === 'string' && status.Self.DNSName ? status.Self.DNSName.replace(/\.$/, '') : null;
  state.httpsEnabled = Array.isArray(status.CertDomains) && status.CertDomains.length > 0;
  const capMap = status.Self?.CapMap;
  state.funnelAllowed = capMap && typeof capMap === 'object' ? Object.keys(capMap).some((k) => /funnel/i.test(k)) : null;
  if (!state.running) return state;
  const funnel = parseJson((await exec(binary, ['funnel', 'status', '--json'], { timeoutMs: 8000 }).catch(() => ({ stdout: '' } as ExecResult))).stdout);
  const { target, allowed } = funnelConfig(funnel, state.dnsName);
  state.servingPort = portOf(target);
  state.funnelOn = allowed && state.servingPort === port;
  if (target && state.servingPort !== port) state.foreignTarget = target;
  return state;
}

function failureOf(output: string, platform: string): FunnelOutcome | null {
  const url = (re: RegExp) => (output.match(re) || [])[0];
  const funnelUrl = url(/https:\/\/login\.tailscale\.com\/f\/funnel\S*/);
  if (funnelUrl) return { ok: false, step: 'enable-funnel', message: 'Funnel is not enabled for this tailnet yet. Allow it once in the Tailscale admin page that opens, then press Connect again.', actionUrl: funnelUrl };
  const httpsUrl = url(/https:\/\/login\.tailscale\.com\/f\/https\S*/);
  if (httpsUrl || /HTTPS (?:is not enabled|certificates? (?:are|is) not)/i.test(output)) {
    return { ok: false, step: 'enable-https', message: 'HTTPS certificates are not enabled for this tailnet. Enable them once in the Tailscale admin page, then press Connect again.', ...(httpsUrl ? { actionUrl: httpsUrl } : { actionUrl: 'https://login.tailscale.com/admin/dns' }) };
  }
  if (platform !== 'win32' && DENIED.test(output)) return { ok: false, step: 'operator', message: '' };
  return null;
}

/** Makes sure Funnel publishes `127.0.0.1:<port>` and returns the public https origin. Never replaces someone else's "/" handler. */
async function ensureFunnel({
  port = 47621,
  exec,
  platform = process.platform,
  user = os.userInfo().username,
  elevate,
}: { port?: number; exec: Exec; platform?: string; user?: string; elevate?: (file: string, args: string[]) => Promise<ExecResult> }): Promise<FunnelOutcome> {
  let state = await tailscaleState({ exec, platform, port });
  if (!state.installed || !state.binary) return { ok: false, step: 'install', message: 'Tailscale is not installed. Install it, sign in, then press Connect again.', actionUrl: TAILSCALE_DOWNLOAD };
  if (!state.running || !state.dnsName) {
    return { ok: false, step: 'login', message: 'Tailscale is not signed in on this computer. Sign in, then press Connect again.', ...(state.authUrl ? { actionUrl: state.authUrl } : {}) };
  }
  if (state.foreignTarget) {
    return { ok: false, step: 'error', message: `Tailscale already publishes ${state.foreignTarget} on https://${state.dnsName}/. Clanker leaves it alone; free "/" or publish the bridge yourself on another path.` };
  }
  if (state.funnelOn) return { ok: true, url: `https://${state.dnsName}`, changed: false };
  const binary = state.binary;
  const run = () => exec(binary, ['funnel', '--bg', '--yes', String(port)], { timeoutMs: 30000 }).catch((error: Error) => ({ code: 1, stdout: '', stderr: String(error?.message || error) }));
  let res = await run();
  let failed = res.code === 0 ? null : failureOf(`${res.stdout}\n${res.stderr}`, platform);
  if (failed && !failed.ok && failed.step === 'operator') {
    const hint = `Clanker needs permission to publish the bridge once. Run: sudo tailscale set --operator=${user}`;
    if (!elevate) return { ok: false, step: 'operator', message: hint };
    const granted = await elevate(binary === 'tailscale' ? 'tailscale' : binary, ['set', `--operator=${user}`]).catch(() => ({ code: 1, stdout: '', stderr: '' }));
    if (granted.code !== 0) return { ok: false, step: 'operator', message: hint };
    res = await run();
    failed = res.code === 0 ? null : failureOf(`${res.stdout}\n${res.stderr}`, platform);
    if (failed && !failed.ok && failed.step === 'operator') return { ok: false, step: 'operator', message: hint };
  }
  if (failed) return failed;
  if (res.code !== 0) return { ok: false, step: 'error', message: (res.stderr || res.stdout || 'tailscale funnel failed.').trim().split('\n').slice(-1)[0].slice(0, 300) };
  state = await tailscaleState({ exec, platform, port });
  if (!state.funnelOn || !state.dnsName) return { ok: false, step: 'error', message: 'Tailscale accepted the command but Funnel is not serving the bridge yet. Try again in a moment.' };
  return { ok: true, url: `https://${state.dnsName}`, changed: true };
}

function connectorUrl(baseUrl: string): string {
  return `${String(baseUrl).replace(/\/+$/, '')}/mcp`;
}

function claudeConnectorLink(url: string, name = 'Clanker Controller'): string {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(name)}&connectorUrl=${encodeURIComponent(url)}`;
}

function normalizePairingCode(input: string): string {
  return String(input || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** An 8-character code, shown as ABCD-EFGH; only its SHA-256 is stored. */
function newPairingCode(): { code: string; sha256: string } {
  let raw = '';
  for (let i = 0; i < 8; i++) raw += CROCKFORD[crypto.randomInt(CROCKFORD.length)];
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return { code, sha256: crypto.createHash('sha256').update(normalizePairingCode(code)).digest('hex') };
}

function writePairing(sessionDir: string, contactId: string, sha256: string, ttlMs = 10 * 60_000, now = Date.now()): void {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(contactId || ''))) throw new Error('Unknown contact.');
  if (!/^[0-9a-f]{64}$/.test(String(sha256 || ''))) throw new Error('Bad pairing code hash.');
  const file = path.join(sessionDir, 'people', 'pairing.json');
  let codes: any[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed?.codes)) codes = parsed.codes;
  } catch { /* first code */ }
  codes = codes.filter((c) => c && Number(c.expiresAt) > now && c.contactId !== contactId);
  codes.push({ codeSha256: sha256, contactId, expiresAt: now + ttlMs });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ codes }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = {
  CHATGPT_PLUGINS_URL,
  tailscaleState,
  ensureFunnel,
  connectorUrl,
  claudeConnectorLink,
  newPairingCode,
  normalizePairingCode,
  writePairing,
};
