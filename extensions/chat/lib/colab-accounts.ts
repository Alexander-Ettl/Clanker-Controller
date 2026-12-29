'use strict';

// Multi-account Google Colab manager for Settings > Accounts and modules/colab.
//
// Stores isolated authorized_user credentials under ~/.clanker/colab/accounts/<name>/:
//   - adc.json      (mode 0600) used via GOOGLE_APPLICATION_CREDENTIALS + `colab --auth adc`
//   - sessions.json per-account Colab session state passed via `--config`
//   - meta.json     { email, displayName, updatedAt, usage? }
//
// Clicking "Sign in with Google" in Settings installs google-colab-cli automatically if missing,
// opens Google's account picker in the default browser via a local loopback callback (no terminal,
// no copy-paste), fetches the signed-in email, and registers the account for parallel GPU runs.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');

const ACCOUNT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;

interface ColabUsage {
  balance: number | null;
  ratePerHour: number | null;
  activeAssignments: number | null;
  checkedAt?: string;
}

interface ColabAccountEntry {
  name: string;
  email: string;
  displayName: string;
  updatedAt: string;
  usage: ColabUsage | null;
}

// Self-contained browser OAuth2 script executed inside google-colab-cli's own Python venv.
// Prints `CLANKER_COLAB_AUTH_URL <url>` when ready, serves a clean loopback confirmation page,
// fetches Google userinfo email, and outputs `CLANKER_COLAB_LOGIN_JSON <json>`.
const BROWSER_OAUTH_PY = `
import base64, json, os, sys, urllib.request, wsgiref.simple_server
os.environ["OAUTHLIB_RELAX_TOKEN_SCOPE"] = "1"
from importlib import resources
from urllib.parse import parse_qs
from google_auth_oauthlib.flow import InstalledAppFlow
from colab_cli.auth import PUBLIC_SCOPES

cfg_res = resources.files("colab_cli").joinpath("oauth_config.json")
client_config = json.loads(cfg_res.read_text(encoding="utf-8"))

flow = InstalledAppFlow.from_client_config(client_config, PUBLIC_SCOPES)
result = {"code": None, "error": None}

SUCCESS_HTML = """<!doctype html><meta charset="utf-8"><title>Clanker Controller · Google Colab</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#16171a;color:#eef0f4;font:500 15px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}
.card{max-width:400px;padding:28px 32px;border-radius:16px;background:#1f2126;border:1px solid rgba(255,255,255,.09);text-align:center}
h1{margin:0 0 8px;font-size:18px;font-weight:600}p{margin:0;color:#9aa3b2;font-size:13.5px}</style>
<div class="card"><h1>Signed in to Google Colab</h1><p>Your account is connected to Clanker Controller. You can close this tab.</p></div>"""

ERROR_HTML = """<!doctype html><meta charset="utf-8"><title>Clanker Controller · Google Colab</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#16171a;color:#eef0f4;font:500 15px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}
.card{max-width:400px;padding:28px 32px;border-radius:16px;background:#1f2126;border:1px solid rgba(255,255,255,.09);text-align:center}
h1{margin:0 0 8px;font-size:18px;font-weight:600;color:#f87171}p{margin:0;color:#9aa3b2;font-size:13.5px}</style>
<div class="card"><h1>Sign-in was not completed</h1><p>Return to Clanker Controller and try again.</p></div>"""

def app(environ, start_response):
    qs = parse_qs(environ.get("QUERY_STRING", ""))
    if "code" in qs:
        result["code"] = qs["code"][0]
        start_response("200 OK", [("Content-Type", "text/html; charset=utf-8")])
        return [SUCCESS_HTML.encode("utf-8")]
    if "error" in qs:
        result["error"] = qs["error"][0]
        start_response("400 Bad Request", [("Content-Type", "text/html; charset=utf-8")])
        return [ERROR_HTML.encode("utf-8")]
    start_response("204 No Content", [])
    return [b""]

class QuietHandler(wsgiref.simple_server.WSGIRequestHandler):
    def log_message(self, format, *args):
        pass

server = wsgiref.simple_server.make_server("127.0.0.1", 0, app, handler_class=QuietHandler)
port = server.server_address[1]
flow.redirect_uri = f"http://localhost:{port}/"
auth_url, _ = flow.authorization_url(prompt="select_account consent", access_type="offline")
print("CLANKER_COLAB_AUTH_URL " + auth_url, flush=True)

server.timeout = 300
while result["code"] is None and result["error"] is None:
    server.handle_request()
server.server_close()

if result["error"]:
    sys.stderr.write(f"Google sign-in cancelled or failed: {result['error']}\\n")
    sys.exit(1)

flow.oauth2session.scope = None
token = flow.fetch_token(code=result["code"])
creds = flow.credentials
raw = json.loads(creds.to_json())
if not raw.get("refresh_token"):
    sys.stderr.write("Google did not return a refresh token. Please try again and approve access.\\n")
    sys.exit(1)

email = ""
display_name = ""
try:
    req = urllib.request.Request(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        headers={"Authorization": f"Bearer {creds.token}"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        info = json.loads(resp.read().decode("utf-8"))
        email = str(info.get("email") or "").strip()
        display_name = str(info.get("name") or "").strip()
except Exception:
    id_tok = token.get("id_token") or ""
    parts = id_tok.split(".")
    if len(parts) >= 2:
        try:
            padded = parts[1] + "=" * (-len(parts[1]) % 4)
            claims = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
            email = str(claims.get("email") or "").strip()
            display_name = str(claims.get("name") or "").strip()
        except Exception:
            pass

out = {
    "adc": {
        "type": "authorized_user",
        "client_id": raw.get("client_id", ""),
        "client_secret": raw.get("client_secret", ""),
        "refresh_token": raw.get("refresh_token", ""),
    },
    "email": email,
    "displayName": display_name,
}
print("CLANKER_COLAB_LOGIN_JSON " + json.dumps(out), flush=True)
`.trim();

function resolveClankerHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
}

function resolveColabRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLANKER_COLAB_HOME || path.join(resolveClankerHome(env), 'colab');
}

function resolveAccountsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveColabRoot(env), 'accounts');
}

function findColabBinary(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CLANKER_COLAB_BIN && fs.existsSync(env.CLANKER_COLAB_BIN)) return env.CLANKER_COLAB_BIN;
  const exe = process.platform === 'win32' ? 'colab.exe' : 'colab';
  const candidates: string[] = [];
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, exe));
  }
  const home = os.homedir();
  const realHome = process.platform === 'linux' && env.USER && fs.existsSync(`/home/${env.USER}`) ? `/home/${env.USER}` : home;
  if (env.UV_TOOL_DIR) {
    candidates.push(path.join(env.UV_TOOL_DIR, 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin', exe));
  }
  if (process.platform === 'win32') {
    for (const appDir of [env.APPDATA, env.LOCALAPPDATA].filter(Boolean) as string[]) {
      candidates.push(path.join(appDir, 'uv', 'tools', 'google-colab-cli', 'Scripts', exe));
    }
  }
  for (const base of new Set([home, realHome])) {
    candidates.push(
      path.join(base, '.local', 'bin', exe),
      path.join(base, '.local', 'share', 'uv', 'tools', 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin', exe),
      path.join(base, '.cargo', 'bin', exe),
    );
  }
  if (process.platform === 'darwin') {
    candidates.push('/opt/homebrew/bin/colab', '/usr/local/bin/colab');
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* next */ }
  }
  return '';
}

function findUvBinary(env: NodeJS.ProcessEnv = process.env): string {
  const exe = process.platform === 'win32' ? 'uv.exe' : 'uv';
  const candidates: string[] = [];
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, exe));
  }
  const home = os.homedir();
  candidates.push(path.join(home, '.local', 'bin', exe), path.join(home, '.cargo', 'bin', exe));
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    candidates.push(
      path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', exe),
      path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages', 'astral-sh.uv_Microsoft.Winget.Source_8wekyb3d8bbwe', exe),
    );
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* next */ }
  }
  return 'uv';
}

const isPythonExe = (p: string): boolean => /^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(path.basename(p));

function resolveColabPython(colabBin: string, env: NodeJS.ProcessEnv = process.env): string {
  let resolved = colabBin;
  try { resolved = fs.realpathSync(colabBin); } catch { /* keep raw */ }
  try {
    const raw = fs.readFileSync(resolved);
    const head = raw.subarray(0, 1024).toString('utf8');
    const lines = head.split(/\r?\n/, 4);
    const shebang = /^#!\s*(.+?)\s*$/.exec(lines[0] || '');
    if (shebang?.[1]) {
      // Direct Python shebang: #!/path/to/venv/bin/python3
      const direct = shebang[1].split(/\s+/)[0];
      if (isPythonExe(direct) && fs.existsSync(direct)) return direct;
      // uv/pip POSIX /bin/sh trampoline for long paths or paths with spaces:
      //   #!/bin/sh
      //   '''exec' '/path/to/venv/bin/python' "$0" "$@"
      const tramp = /^'''exec'\s+(?:'([^']+)'|"([^"]+)"|(\S+))/.exec(lines[1] || '');
      const trampPy = tramp?.[1] || tramp?.[2] || tramp?.[3] || '';
      if (trampPy && isPythonExe(trampPy) && fs.existsSync(trampPy)) return trampPy;
    }
    // Windows uv/pip PE launcher .exe embeds the venv shebang (`#!C:\...\Scripts\python.exe` or `#!"C:\...\python.exe"`).
    if (raw.length <= 2 * 1024 * 1024) {
      const latin = raw.toString('latin1');
      const winMatch = /#!\s*(?:"([^"\r\n\0]+python(?:\d+(?:\.\d+)*)?(?:\.exe)?)"|([^\s\r\n\0]+python(?:\d+(?:\.\d+)*)?(?:\.exe)?))/i.exec(latin);
      const embedded = (winMatch?.[1] || winMatch?.[2] || '').trim();
      if (embedded && isPythonExe(embedded) && fs.existsSync(embedded)) return embedded;
    }
  } catch { /* unreadable launcher */ }
  const dir = path.dirname(resolved);
  for (const name of process.platform === 'win32' ? ['python.exe', 'python3.exe', 'python3', 'python'] : ['python3', 'python']) {
    const sib = path.join(dir, name);
    if (fs.existsSync(sib)) return sib;
  }
  const pyNames = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  const venvDirs: string[] = [];
  if (env.UV_TOOL_DIR) {
    venvDirs.push(path.join(env.UV_TOOL_DIR, 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin'));
  }
  if (process.platform === 'win32') {
    for (const appDir of [env.APPDATA, env.LOCALAPPDATA].filter(Boolean) as string[]) {
      venvDirs.push(path.join(appDir, 'uv', 'tools', 'google-colab-cli', 'Scripts'));
    }
    venvDirs.push(path.join(os.homedir(), 'pipx', 'venvs', 'google-colab-cli', 'Scripts'));
  }
  const home = os.homedir();
  venvDirs.push(
    path.join(home, '.local', 'share', 'uv', 'tools', 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin'),
    path.join(home, '.local', 'pipx', 'venvs', 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin'),
  );
  for (const venvDir of venvDirs) {
    for (const name of pyNames) {
      const candidate = path.join(venvDir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function slugFromEmail(email: string, existingNames: Set<string>): string {
  const local = String(email || '').split('@')[0] || '';
  let base = local
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .slice(0, 40);
  if (!base || base === 'default' || !ACCOUNT_NAME_RE.test(base)) base = 'acct';
  if (!existingNames.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const next = `${base.slice(0, 44)}-${i}`;
    if (!existingNames.has(next)) return next;
  }
  return `acct-${Date.now().toString(36).slice(-6)}`;
}

function parseUsageOutput(raw: string): ColabUsage {
  const text = String(raw || '');
  let balance: number | null = null;
  let ratePerHour: number | null = null;
  let activeAssignments: number | null = null;
  try {
    const json = JSON.parse(text);
    const b = Number(json.compute_units_balance ?? json.balance ?? json.computeUnitsBalance);
    if (Number.isFinite(b)) balance = b;
    const r = Number(json.consumption_rate_hourly ?? json.rate_per_hour ?? json.ratePerHour);
    if (Number.isFinite(r)) ratePerHour = r;
    if (Array.isArray(json.assignments)) activeAssignments = json.assignments.length;
    else if (Number.isFinite(Number(json.active_assignments))) activeAssignments = Number(json.active_assignments);
    return { balance, ratePerHour, activeAssignments, checkedAt: new Date().toISOString() };
  } catch { /* plain text output */ }
  const balMatch = /(?:balance|compute\s*units?)\s*[:=]?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(text);
  if (balMatch) balance = Number(balMatch[1]);
  const rateMatch = /([0-9]+(?:\.[0-9]+)?)\s*(?:ccu|units?)?\s*\/\s*h(?:our|r)?/i.exec(text);
  if (rateMatch) ratePerHour = Number(rateMatch[1]);
  const activeMatch = /(?:active\s*(?:assignments?|sessions?|runtimes?))\s*[:=]?\s*(\d+)/i.exec(text);
  if (activeMatch) activeAssignments = Number(activeMatch[1]);
  return { balance, ratePerHour, activeAssignments, checkedAt: new Date().toISOString() };
}

function readAccountEntry(root: string, name: string): ColabAccountEntry | null {
  const dir = path.join(root, name);
  const adcPath = path.join(dir, 'adc.json');
  if (!fs.existsSync(adcPath)) return null;
  let email = '';
  let displayName = '';
  let updatedAt = '';
  let usage: ColabUsage | null = null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    if (typeof meta.email === 'string') email = meta.email;
    if (typeof meta.displayName === 'string') displayName = meta.displayName;
    if (typeof meta.updatedAt === 'string') updatedAt = meta.updatedAt;
    if (meta.usage && typeof meta.usage === 'object') {
      usage = {
        balance: typeof meta.usage.balance === 'number' ? meta.usage.balance : null,
        ratePerHour: typeof meta.usage.ratePerHour === 'number' ? meta.usage.ratePerHour : null,
        activeAssignments: typeof meta.usage.activeAssignments === 'number' ? meta.usage.activeAssignments : null,
        checkedAt: typeof meta.usage.checkedAt === 'string' ? meta.usage.checkedAt : undefined,
      };
    }
  } catch { /* no meta yet */ }
  return { name, email, displayName, updatedAt, usage };
}

function writeAccountFiles(
  root: string,
  name: string,
  adc: Record<string, unknown>,
  meta: { email?: string; displayName?: string; usage?: ColabUsage | null },
): ColabAccountEntry {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const adcPath = path.join(dir, 'adc.json');
  const tmp = `${adcPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(adc, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* Windows */ }
  fs.renameSync(tmp, adcPath);
  const updatedAt = new Date().toISOString();
  const prev = readAccountEntry(root, name);
  const nextMeta = {
    email: meta.email ?? prev?.email ?? '',
    displayName: meta.displayName ?? prev?.displayName ?? '',
    updatedAt,
    ...(meta.usage !== undefined ? { usage: meta.usage } : prev?.usage ? { usage: prev.usage } : {}),
  };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(nextMeta, null, 2) + '\n', { mode: 0o600 });
  return { name, email: nextMeta.email, displayName: nextMeta.displayName, updatedAt, usage: nextMeta.usage || null };
}

function runCommandSimple(
  cmd: string,
  args: string[],
  { env = process.env, timeoutMs = 120_000, spawnImpl = spawn }: { env?: NodeJS.ProcessEnv; timeoutMs?: number; spawnImpl?: typeof spawn } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs ? setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* ignore */ } }, timeoutMs) : null;
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.once('error', (err) => { if (timer) clearTimeout(timer); reject(err); });
    child.once('close', (code) => { if (timer) clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

class ColabAccounts {
  env: NodeJS.ProcessEnv;
  spawnImpl: typeof spawn;
  onChange?: () => void;
  signingIn = false;
  signingInName = '';
  authUrl = '';
  installing = false;
  checking = false;
  statusMessage = '';
  lastError = '';
  activeChild: any = null;

  constructor({ env = process.env, spawnImpl = spawn, onChange }: { env?: NodeJS.ProcessEnv; spawnImpl?: typeof spawn; onChange?: () => void } = {}) {
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.onChange = onChange;
  }

  accountsDir(): string {
    return resolveAccountsRoot(this.env);
  }

  list(): ColabAccountEntry[] {
    const root = this.accountsDir();
    if (!fs.existsSync(root)) return [];
    const out: ColabAccountEntry[] = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !ACCOUNT_NAME_RE.test(entry.name)) continue;
      const item = readAccountEntry(root, entry.name);
      if (item) out.push(item);
    }
    return out;
  }

  snapshot() {
    const colabBin = findColabBinary(this.env);
    const accounts = this.list();
    return {
      installed: Boolean(colabBin),
      colabBin,
      accounts,
      signingIn: this.signingIn,
      signingInName: this.signingInName,
      authUrl: this.authUrl,
      installing: this.installing,
      checking: this.checking,
      status: this.statusMessage,
      error: this.lastError,
    };
  }

  emit() {
    this.onChange?.();
  }

  async installCli(): Promise<{ ok: boolean; error?: string }> {
    if (this.installing) return { ok: false, error: 'Already installing google-colab-cli.' };
    if (findColabBinary(this.env)) return { ok: true };
    this.installing = true;
    this.lastError = '';
    this.statusMessage = 'Installing google-colab-cli…';
    this.emit();
    try {
      const uvCmd = findUvBinary(this.env);
      const installers: Array<[string, string[]]> = [
        [uvCmd, ['tool', 'install', 'google-colab-cli']],
        ['pipx', ['install', 'google-colab-cli']],
        ...(process.platform === 'win32'
          ? [['py', ['-m', 'pip', 'install', '--user', 'google-colab-cli']] as [string, string[]]]
          : [['python3', ['-m', 'pip', 'install', '--user', 'google-colab-cli']] as [string, string[]]]),
      ];
      let lastErr = 'Could not find uv, pipx, or python3 to install google-colab-cli.';
      for (const [cmd, args] of installers) {
        try {
          const res = await runCommandSimple(cmd, args, { env: this.env, spawnImpl: this.spawnImpl, timeoutMs: 180_000 });
          if (res.code === 0 && findColabBinary(this.env)) {
            this.statusMessage = 'google-colab-cli installed.';
            return { ok: true };
          }
          if (res.stderr.trim()) lastErr = res.stderr.trim().split(/\r?\n/).slice(-2).join(' ');
        } catch (err: any) {
          if (err?.code !== 'ENOENT') lastErr = String(err?.message || err);
        }
      }
      this.lastError = `Could not install google-colab-cli automatically (${lastErr}). Install uv and run: uv tool install google-colab-cli`;
      return { ok: false, error: this.lastError };
    } finally {
      this.installing = false;
      this.emit();
    }
  }

  cancelSignIn() {
    if (this.activeChild) {
      try { this.activeChild.kill('SIGTERM'); } catch { /* ignore */ }
      this.activeChild = null;
    }
    if (this.signingIn) {
      this.signingIn = false;
      this.signingInName = '';
      this.authUrl = '';
      this.statusMessage = 'Sign-in cancelled.';
      this.emit();
    }
  }

  async signIn({ name = '', openUrl }: { name?: string; openUrl?: (url: string) => void } = {}): Promise<{ ok: boolean; account?: ColabAccountEntry; error?: string }> {
    if (this.signingIn) return { ok: false, error: 'A Google Colab sign-in is already in progress.' };
    this.lastError = '';
    this.authUrl = '';
    let colabBin = findColabBinary(this.env);
    if (!colabBin) {
      const installed = await this.installCli();
      if (!installed.ok) return installed;
      colabBin = findColabBinary(this.env);
      if (!colabBin) {
        this.lastError = 'google-colab-cli installed, but the "colab" binary was not found on PATH.';
        this.emit();
        return { ok: false, error: this.lastError };
      }
    }

    const py = resolveColabPython(colabBin, this.env);
    this.signingIn = true;
    this.signingInName = name;
    this.statusMessage = 'Opening Google sign-in in your browser…';
    this.emit();

    return new Promise((resolve) => {
      let stdoutBuf = '';
      let stderr = '';
      let parsedPayload: any = null;
      const child = this.spawnImpl(py, ['-c', BROWSER_OAUTH_PY], {
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.activeChild = child;

      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
      }, 5 * 60 * 1000);

      const handleLine = (line: string) => {
        if (line.startsWith('CLANKER_COLAB_AUTH_URL ')) {
          const url = line.slice('CLANKER_COLAB_AUTH_URL '.length).trim();
          this.authUrl = url;
          this.statusMessage = 'Finish signing in with Google in your browser…';
          this.emit();
          try { openUrl?.(url); } catch { /* user can click Open link */ }
        } else if (line.startsWith('CLANKER_COLAB_LOGIN_JSON ')) {
          try {
            parsedPayload = JSON.parse(line.slice('CLANKER_COLAB_LOGIN_JSON '.length).trim());
          } catch { /* handled on close */ }
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          handleLine(stdoutBuf.slice(0, idx).replace(/\r$/, ''));
          stdoutBuf = stdoutBuf.slice(idx + 1);
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });

      const finish = (res: { ok: boolean; account?: ColabAccountEntry; error?: string }) => {
        clearTimeout(timer);
        if (this.activeChild === child) this.activeChild = null;
        this.signingIn = false;
        this.signingInName = '';
        this.authUrl = '';
        if (!res.ok && res.error) this.lastError = res.error;
        this.emit();
        resolve(res);
      };

      child.once('error', (err: any) => {
        finish({ ok: false, error: `Could not launch Google sign-in: ${err?.message || err}` });
      });

      child.once('close', (code) => {
        if (stdoutBuf.trim()) handleLine(stdoutBuf.trim());
        if (code !== 0 || !parsedPayload?.adc?.refresh_token) {
          if (!this.signingIn) {
            finish({ ok: false, error: '' });
            return;
          }
          const reason = stderr.trim().split(/\r?\n/).slice(-2).join(' ') || `Google sign-in exited with code ${code}.`;
          finish({ ok: false, error: reason });
          return;
        }
        const email = String(parsedPayload.email || '').trim();
        const displayName = String(parsedPayload.displayName || '').trim();
        const existing = this.list();
        const existingNames = new Set(existing.map((a) => a.name));
        let targetName = name && ACCOUNT_NAME_RE.test(name) && name !== 'default' ? name : '';
        if (!targetName && email) {
          const sameEmail = existing.find((a) => a.email && a.email.toLowerCase() === email.toLowerCase());
          if (sameEmail) targetName = sameEmail.name;
        }
        if (!targetName) targetName = slugFromEmail(email, existingNames);
        try {
          const account = writeAccountFiles(this.accountsDir(), targetName, parsedPayload.adc, { email, displayName });
          this.statusMessage = `Connected ${account.email || account.name}.`;
          finish({ ok: true, account });
          void this.checkUsage([account.name]);
        } catch (err: any) {
          finish({ ok: false, error: `Could not save Colab credentials: ${err?.message || err}` });
        }
      });
    });
  }

  removeAccount(name: string): boolean {
    const clean = String(name || '').trim();
    if (!ACCOUNT_NAME_RE.test(clean) || clean === 'default') return false;
    const dir = path.join(this.accountsDir(), clean);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    this.statusMessage = `Removed ${clean}.`;
    this.lastError = '';
    this.emit();
    return true;
  }

  async checkUsage(names?: string[]): Promise<{ ok: boolean; accounts: ColabAccountEntry[]; error?: string }> {
    const colabBin = findColabBinary(this.env);
    if (!colabBin) return { ok: false, accounts: this.list(), error: 'google-colab-cli is not installed.' };
    const targets = this.list().filter((a) => !names?.length || names.includes(a.name));
    if (!targets.length) return { ok: true, accounts: [] };
    this.checking = true;
    this.lastError = '';
    this.emit();
    try {
      const root = this.accountsDir();
      await Promise.all(targets.map(async (acct) => {
        const dir = path.join(root, acct.name);
        const childEnv: NodeJS.ProcessEnv = { ...this.env, GOOGLE_APPLICATION_CREDENTIALS: path.join(dir, 'adc.json') };
        const sessionsPath = path.join(dir, 'sessions.json');
        try {
          let res = await runCommandSimple(colabBin, ['--auth', 'adc', '--config', sessionsPath, 'status', '--json'], { env: childEnv, spawnImpl: this.spawnImpl, timeoutMs: 25_000 });
          if (res.code !== 0) {
            res = await runCommandSimple(colabBin, ['--auth', 'adc', '--config', sessionsPath, 'status'], { env: childEnv, spawnImpl: this.spawnImpl, timeoutMs: 25_000 });
          }
          if (res.code === 0) {
            const usage = parseUsageOutput(res.stdout || res.stderr);
            const metaPath = path.join(dir, 'meta.json');
            let prev: Record<string, any> = {};
            try { prev = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { /* empty */ }
            fs.writeFileSync(metaPath, JSON.stringify({ ...prev, usage }, null, 2) + '\n', { mode: 0o600 });
          }
        } catch { /* keep previous usage */ }
      }));
      const updated = this.list();
      this.statusMessage = `Updated usage for ${targets.length} account${targets.length === 1 ? '' : 's'}.`;
      return { ok: true, accounts: updated };
    } finally {
      this.checking = false;
      this.emit();
    }
  }
}

module.exports = {
  ColabAccounts,
  findColabBinary,
  parseUsageOutput,
  resolveColabPython,
  slugFromEmail,
};
