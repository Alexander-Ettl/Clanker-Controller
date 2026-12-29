'use strict';

// Multi-account management and isolated `colab` CLI execution.
//
// Each named account lives under `~/.clanker/colab/accounts/<name>/`:
//   - `adc.json`      (0600) Google authorized_user credentials for `colab --auth=adc`
//   - `sessions.json` per-account Colab session state passed via `--config`
//   - `meta.json`     cached email / display metadata
//
// Using GOOGLE_APPLICATION_CREDENTIALS + `--auth=adc` + `--config` avoids OS keyring
// collisions so 5+ Google accounts can run parallel GPU sessions safely.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn, spawnSync } = require('node:child_process') as typeof import('node:child_process');

const ACCOUNT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;

interface ColabAccount {
  name: string;
  dir: string;
  adcPath: string;
  sessionsPath: string;
  metaPath: string;
  email?: string;
  updatedAt?: string;
  isDefaultKeyring?: boolean;
}

interface UsageInfo {
  balance: number | null;
  ratePerHour: number | null;
  activeAssignments: number | null;
  raw: string;
}

interface AccountStatus {
  name: string;
  email: string;
  auth: 'adc' | 'oauth2';
  ok: boolean;
  error?: string;
  usage?: UsageInfo;
}

interface RunColabOptions {
  account?: ColabAccount | null;
  colabBin?: string;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: typeof spawn;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  stdin?: string;
  timeoutMs?: number;
}

interface RunColabResult {
  code: number;
  stdout: string;
  stderr: string;
}

function clankerHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
}

function colabRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLANKER_COLAB_HOME || path.join(clankerHome(env), 'colab');
}

function accountsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(colabRoot(env), 'accounts');
}

function jobsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(colabRoot(env), 'jobs');
}

function validateAccountName(name: string): string {
  const clean = String(name || '').trim();
  if (!ACCOUNT_NAME_RE.test(clean) || clean === 'default') {
    throw new Error(`Invalid account name "${name}". Use 1-48 letters, digits, ".", "_" or "-" (not "default").`);
  }
  return clean;
}

function findColabBinary(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CLANKER_COLAB_BIN && fs.existsSync(env.CLANKER_COLAB_BIN)) return env.CLANKER_COLAB_BIN;
  const exe = process.platform === 'win32' ? 'colab.exe' : 'colab';
  const candidates: string[] = [];
  const pathEnv = env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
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
  return exe;
}

const isPythonExe = (p: string): boolean => /^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(path.basename(p));

/** Resolves the Python interpreter inside google-colab-cli's own environment (for OAuth login). */
function resolveColabPython(colabBin: string, env: NodeJS.ProcessEnv = process.env): string {
  let resolved = colabBin;
  try { resolved = fs.realpathSync(colabBin); } catch { /* keep raw */ }
  try {
    const raw = fs.readFileSync(resolved);
    const head = raw.subarray(0, 1024).toString('utf8');
    const lines = head.split(/\r?\n/, 4);
    const m = /^#!\s*(.+?)\s*$/.exec(lines[0] || '');
    if (m?.[1]) {
      const direct = m[1].split(/\s+/)[0];
      if (isPythonExe(direct) && fs.existsSync(direct)) return direct;
      // uv/pip POSIX /bin/sh trampoline for long shebang paths or paths with spaces:
      //   #!/bin/sh
      //   '''exec' '/path/to/venv/bin/python' "$0" "$@"
      const tramp = /^'''exec'\s+(?:'([^']+)'|"([^"]+)"|(\S+))/.exec(lines[1] || '');
      const trampPy = tramp?.[1] || tramp?.[2] || tramp?.[3] || '';
      if (trampPy && isPythonExe(trampPy) && fs.existsSync(trampPy)) return trampPy;
    }
    // Windows uv/pip PE launcher .exe embeds the venv shebang (`#!C:\...\Scripts\python.exe`).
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

function accountPaths(name: string, env: NodeJS.ProcessEnv = process.env): ColabAccount {
  const clean = validateAccountName(name);
  const dir = path.join(accountsRoot(env), clean);
  const adcPath = path.join(dir, 'adc.json');
  const sessionsPath = path.join(dir, 'sessions.json');
  const metaPath = path.join(dir, 'meta.json');
  let email: string | undefined;
  let updatedAt: string | undefined;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (typeof meta.email === 'string') email = meta.email;
    if (typeof meta.updatedAt === 'string') updatedAt = meta.updatedAt;
  } catch { /* no meta yet */ }
  return { name: clean, dir, adcPath, sessionsPath, metaPath, email, updatedAt };
}

function listAccounts(env: NodeJS.ProcessEnv = process.env): ColabAccount[] {
  const root = accountsRoot(env);
  if (!fs.existsSync(root)) return [];
  const out: ColabAccount[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !ACCOUNT_NAME_RE.test(entry.name)) continue;
    const acct = accountPaths(entry.name, env);
    if (fs.existsSync(acct.adcPath)) out.push(acct);
  }
  return out;
}

function defaultKeyringAccount(env: NodeJS.ProcessEnv = process.env): ColabAccount {
  const dir = path.join(colabRoot(env), 'default');
  return {
    name: 'default',
    dir,
    adcPath: '',
    sessionsPath: path.join(dir, 'sessions.json'),
    metaPath: path.join(dir, 'meta.json'),
    isDefaultKeyring: true,
  };
}

/** Builds the exact argv and environment for invoking `colab` scoped to one account. */
function buildColabInvocation(
  subArgs: string[],
  account: ColabAccount | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { args: string[]; env: NodeJS.ProcessEnv } {
  const childEnv: NodeJS.ProcessEnv = { ...env };
  const globalArgs: string[] = [];
  if (account && !account.isDefaultKeyring && account.adcPath) {
    fs.mkdirSync(account.dir, { recursive: true, mode: 0o700 });
    childEnv.GOOGLE_APPLICATION_CREDENTIALS = account.adcPath;
    globalArgs.push('--auth', 'adc', '--config', account.sessionsPath);
  } else if (account?.sessionsPath) {
    fs.mkdirSync(account.dir, { recursive: true, mode: 0o700 });
    globalArgs.push('--config', account.sessionsPath);
  }
  return { args: [...globalArgs, ...subArgs], env: childEnv };
}

function runColab(subArgs: string[], opts: RunColabOptions = {}): Promise<RunColabResult> {
  const env = opts.env || process.env;
  const bin = opts.colabBin || findColabBinary(env);
  const spawner = opts.spawnImpl || spawn;
  const { args, env: childEnv } = buildColabInvocation(subArgs, opts.account, env);

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    const child = spawner(bin, args, {
      env: childEnv,
      stdio: [opts.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* gone */ }
      }, opts.timeoutMs);
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (opts.onStdoutLine) {
        outBuf += text;
        let idx;
        while ((idx = outBuf.indexOf('\n')) >= 0) {
          opts.onStdoutLine(outBuf.slice(0, idx).replace(/\r$/, ''));
          outBuf = outBuf.slice(idx + 1);
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr += text;
      if (opts.onStderrLine) {
        errBuf += text;
        let idx;
        while ((idx = errBuf.indexOf('\n')) >= 0) {
          opts.onStderrLine(errBuf.slice(0, idx).replace(/\r$/, ''));
          errBuf = errBuf.slice(idx + 1);
        }
      }
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      if (error.code === 'ENOENT') {
        reject(new Error(`google-colab-cli ("colab") is not installed. Run: uv tool install google-colab-cli`));
      } else {
        reject(error);
      }
    });
    child.once('close', (code) => {
      if (timer) clearTimeout(timer);
      if (opts.onStdoutLine && outBuf) opts.onStdoutLine(outBuf.replace(/\r$/, ''));
      if (opts.onStderrLine && errBuf) opts.onStderrLine(errBuf.replace(/\r$/, ''));
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.write(opts.stdin);
      child.stdin.end();
    }
  });
}

function parseUsageOutput(raw: string): UsageInfo {
  const num = (re: RegExp): number | null => {
    const m = re.exec(raw);
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
  };
  return {
    balance: num(/Current balance:\s*([0-9]+(?:\.[0-9]+)?)/i),
    ratePerHour: num(/Usage rate:\s*([0-9]+(?:\.[0-9]+)?)/i),
    activeAssignments: num(/Active assignments:\s*([0-9]+)/i),
    raw: raw.trim(),
  };
}

function parseWhoamiEmail(raw: string): string {
  const m = /email\s*[:=]\s*([^\s,]+)/i.exec(raw) || /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/.exec(raw);
  return m ? m[1] : '';
}

async function probeAccount(account: ColabAccount, opts: { withUsage?: boolean; colabBin?: string; env?: NodeJS.ProcessEnv; spawnImpl?: typeof spawn } = {}): Promise<AccountStatus> {
  const auth: 'adc' | 'oauth2' = account.isDefaultKeyring ? 'oauth2' : 'adc';
  const who = await runColab(['whoami'], { account, colabBin: opts.colabBin, env: opts.env, spawnImpl: opts.spawnImpl, timeoutMs: 20_000 });
  const email = parseWhoamiEmail(`${who.stdout}\n${who.stderr}`) || account.email || '';
  if (who.code !== 0) {
    return { name: account.name, email, auth, ok: false, error: (who.stderr || who.stdout || `whoami exited ${who.code}`).trim() };
  }
  if (email && !account.isDefaultKeyring) {
    try {
      fs.mkdirSync(account.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(account.metaPath, `${JSON.stringify({ email, updatedAt: new Date().toISOString() }, null, 2)}\n`);
    } catch { /* non-fatal */ }
  }
  let usage: UsageInfo | undefined;
  if (opts.withUsage) {
    const u = await runColab(['usage'], { account, colabBin: opts.colabBin, env: opts.env, spawnImpl: opts.spawnImpl, timeoutMs: 20_000 });
    if (u.code === 0) usage = parseUsageOutput(u.stdout);
    else return { name: account.name, email, auth, ok: false, error: (u.stderr || u.stdout || `usage exited ${u.code}`).trim() };
  }
  return { name: account.name, email, auth, ok: true, ...(usage ? { usage } : {}) };
}

function loginAccount(name: string, { env = process.env, colabBin }: { env?: NodeJS.ProcessEnv; colabBin?: string } = {}): ColabAccount {
  const acct = accountPaths(name, env);
  const bin = colabBin || findColabBinary(env);
  const py = resolveColabPython(bin, env);
  const helper = path.join(__dirname, 'oauth-login.py');
  if (!fs.existsSync(helper)) throw new Error(`Missing OAuth helper: ${helper}`);
  fs.mkdirSync(acct.dir, { recursive: true, mode: 0o700 });
  const customOAuth = env.CLANKER_COLAB_OAUTH_CONFIG || '';
  const res = spawnSync(py, [helper, acct.adcPath, ...(customOAuth ? [customOAuth] : [])], {
    env,
    stdio: 'inherit',
    windowsHide: false,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`Colab login for "${acct.name}" failed (exit ${res.status ?? 1}).`);
  return accountPaths(acct.name, env);
}

function removeAccount(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const acct = accountPaths(name, env);
  if (!fs.existsSync(acct.dir)) return false;
  fs.rmSync(acct.dir, { recursive: true, force: true });
  return true;
}

/**
 * Selects accounts for a job:
 * - explicit comma-separated names (e.g. "acct1,acct2")
 * - or a numeric count cap (e.g. "3") taking up to N configured accounts
 * - or all configured accounts (falling back to default keyring if none are configured yet)
 */
function selectAccounts(spec: string | undefined, env: NodeJS.ProcessEnv = process.env): ColabAccount[] {
  const configured = listAccounts(env);
  if (!spec) {
    return configured.length ? configured : [defaultKeyringAccount(env)];
  }
  const trimmed = spec.trim();
  if (/^\d+$/.test(trimmed)) {
    const cap = Math.max(1, Number(trimmed));
    const pool = configured.length ? configured : [defaultKeyringAccount(env)];
    return pool.slice(0, cap);
  }
  const names = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (!names.length) return configured.length ? configured : [defaultKeyringAccount(env)];
  const byName = new Map(configured.map((a) => [a.name, a]));
  return names.map((n) => {
    if (n === 'default') return defaultKeyringAccount(env);
    const found = byName.get(n);
    if (!found) {
      throw new Error(`Colab account "${n}" is not configured. Run: clanker-preview colab login ${n}`);
    }
    return found;
  });
}

module.exports = {
  ACCOUNT_NAME_RE,
  clankerHome,
  colabRoot,
  accountsRoot,
  jobsRoot,
  validateAccountName,
  findColabBinary,
  resolveColabPython,
  accountPaths,
  listAccounts,
  defaultKeyringAccount,
  buildColabInvocation,
  runColab,
  parseUsageOutput,
  parseWhoamiEmail,
  probeAccount,
  loginAccount,
  removeAccount,
  selectAccounts,
};
