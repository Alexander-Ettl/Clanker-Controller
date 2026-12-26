// The part of verify-release-nodes.mts that runs on the other computer. It gets one JSON argument and prints one JSON line per step.
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const { commit, vsix, only } = JSON.parse(process.argv[2]) as { commit: string; vsix: string; only: string[] };
const dir = path.join(os.homedir(), '.clanker', 'release-check');
const store = path.join(dir, 'code.git'), src = path.join(dir, 'src');
const windows = process.platform === 'win32';
// Somebody may be working on this computer. Children inherit the priority.
try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here */ }

// Tests leave files behind when they are stopped. Here they all land in one folder, which goes at the end.
// The name is short because the path of a socket may have only about a hundred characters.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
for (const name of windows ? ['TEMP', 'TMP'] : ['TMPDIR']) process.env[name] = temp;

type State = 'passed' | 'failed' | 'skipped';
class Skip extends Error {}
const report = (step: string, state: State, since: number, detail = '', log = ''): void => { console.log(JSON.stringify({ step, state, seconds: Math.round((Date.now() - since) / 1000), detail, ...(log ? { log: log.slice(-6000) } : {}) })); };

interface Ran { status: number; text: string }
function run(file: string, list: string[], { cwd = src, env = process.env, minutes = 20 }: { cwd?: string; env?: NodeJS.ProcessEnv; minutes?: number } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    // npm is a batch file on Windows, which only starts through a shell. Every argument is a constant of this script.
    const child = cp.spawn(file, list, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: windows && file === 'npm' });
    let text = '';
    const add = (part: string) => { text = (text + part).slice(-4_000_000); };
    child.stdout.setEncoding('utf8').on('data', add);
    child.stderr.setEncoding('utf8').on('data', add);
    const timer = setTimeout(() => { add(`\nstopped after ${minutes} minutes`); child.kill(); }, minutes * 60_000);
    child.on('error', (error) => { clearTimeout(timer); resolve({ status: 1, text: `${text}\n${error.message}` }); });
    child.on('close', (status) => { clearTimeout(timer); resolve({ status: status ?? 1, text }); });
  });
}
async function must(file: string, list: string[], options = {}): Promise<string> {
  const { status, text } = await run(file, list, options);
  if (status !== 0) throw Object.assign(new Error(text.trim().split('\n').at(-1) || `${file} ended with ${status}`), { log: text });
  return text;
}

async function step(name: string, work: () => Promise<string>): Promise<boolean> {
  const since = Date.now();
  try { report(name, 'passed', since, await work()); return true; } catch (error) {
    report(name, error instanceof Skip ? 'skipped' : 'failed', since, String((error as Error).message).slice(0, 600), String((error as { log?: string }).log || ''));
    return false;
  }
}

async function prepare(): Promise<string> {
  if (!fs.existsSync(store)) await must('git', ['init', '-q', '--bare', store], { cwd: dir });
  const bundle = path.join(dir, 'code.bundle');
  if (fs.existsSync(bundle)) {
    await must('git', ['--git-dir', store, 'fetch', '-q', bundle, `+refs/clanker/release-check/*:refs/heads/check-*`], { cwd: dir });
    fs.rmSync(bundle);
  }
  if (!fs.existsSync(path.join(src, '.git'))) await must('git', ['--git-dir', store, 'worktree', 'add', '-q', '--force', '--detach', src, commit], { cwd: dir });
  await must('git', ['checkout', '-q', '--force', '--detach', commit]);
  // The editor of the last run stays, like the packages. On Windows its paths are too long for Git by default.
  await must('git', ['-c', 'core.longpaths=true', 'clean', '-ffdxq', '-e', 'node_modules', '-e', '.vscode-test']);
  const at = (await must('git', ['rev-parse', 'HEAD'])).trim();
  if (at !== commit) throw new Error(`The code is at ${at}.`);
  // The same packages as last time need no second download.
  const lock = crypto.createHash('sha256').update(fs.readFileSync(path.join(src, 'package-lock.json'))).update(process.version).digest('hex');
  const mark = path.join(dir, 'installed.txt');
  const fresh = fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === lock && fs.existsSync(path.join(src, 'node_modules'));
  if (!fresh) {
    await must('npm', ['ci', '--no-audit', '--no-fund']);
    fs.writeFileSync(mark, lock);
  } else await must('npm', ['run', 'sync:pdfjs']);
  return fresh ? '' : 'packages installed';
}

async function tests(): Promise<string> {
  const jobs = Math.max(2, Math.floor(os.availableParallelism() / 2));
  const { status, text } = await run(process.execPath, ['--test', `--test-concurrency=${jobs}`, '--test-reporter=tap', 'extensions/chat/test/*.test.ts', 'extensions/chat/test/fake-cli/*.test.ts', 'modules/*/test/*.test.ts'], { minutes: 25 });
  const count = (name: string) => Number(new RegExp(`^# ${name} (\\d+)$`, 'm').exec(text)?.[1] ?? Number.NaN);
  const line = `${count('pass')} passed, ${count('fail')} failed, ${count('skipped')} skipped`;
  if (status === 0 && count('fail') === 0 && count('pass') > 0) return line;
  const names = [...text.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((match) => match[1]).filter((name) => !/\.ts$/.test(name));
  throw Object.assign(new Error(`${line}: ${[...new Set(names)].slice(0, 12).join(' · ')}`), { log: text.split('\n').filter((entry, i, all) => /not ok/.test(entry) || /not ok/.test(all[i - 1] || '') || /^\s+(error|code|expected|actual|location):/.test(entry)).join('\n') });
}

/** The background service of the package: it starts as a hub, says what is on this computer, and ends when asked. */
async function hub(): Promise<string> {
  if (!vsix) throw new Skip('no package was given (--vsix)');
  const unpacked = path.join(dir, 'unpacked');
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.mkdirSync(unpacked);
  // A VSIX is a zip file. Windows brings a tar that reads it, Linux often only unzip.
  if (windows) await must('tar', ['-xf', path.join(dir, vsix), '-C', unpacked], { cwd: dir });
  else await must('unzip', ['-q', path.join(dir, vsix), '-d', unpacked], { cwd: dir });
  const binary = path.join(unpacked, 'extension', 'bin', `${process.platform}-${process.arch}`, windows ? 'clankerd.exe' : 'clankerd');
  if (!fs.existsSync(binary)) throw new Skip(`the package brings no background service for ${process.platform}-${process.arch}`);
  if (!windows) fs.chmodSync(binary, 0o755);
  // Its own home, so the hub in daily use is neither seen nor stopped.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-hub-check-'));
  const child = cp.spawn(binary, ['hub'], { env: { ...process.env, CLANKER_HUB_HOME: home }, stdio: 'ignore', windowsHide: true });
  let ended = false;
  child.on('exit', () => { ended = true; });
  child.on('error', () => { ended = true; });
  try {
    const file = path.join(home, 'daemon.json');
    for (let i = 0; !fs.existsSync(file); i++) {
      if (ended || i > 200) throw new Error('The hub did not start.');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const { endpoint, token } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ask = connect(endpoint);
    if ((await ask('clankerd/authenticate', { scheme: 'bearer', token })).ok !== true) throw new Error('The hub refused its own key.');
    const info = await ask('clanker/hub.info', { refresh: true });
    if (info.ok !== true || info.result.platform !== `${process.platform}-${process.arch}`) throw new Error(`The hub answered ${JSON.stringify(info).slice(0, 300)}`);
    for (const method of ['clanker/hub.chats', 'clanker/hub.channels']) {
      const answer = await ask(method, method.endsWith('channels') ? { action: 'status' } : {});
      if (answer.ok !== true) throw new Error(`${method}: ${answer.error?.message}`);
    }
    const tools = info.result.tools.filter((tool: { agent: string }) => tool.agent !== 'gh').map((tool: { agent: string; signedIn?: boolean }) => `${tool.agent}${tool.signedIn === false ? ' (not signed in)' : ''}`);
    return `version ${info.result.version}; tools: ${tools.join(', ') || 'none'}`;
  } finally {
    if (!ended) child.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** One JSON line per message, as in core/protocol. */
function connect(endpoint: string): (method: string, params: object) => Promise<any> {
  const socket = net.connect(endpoint);
  const waiting = new Map<string, (answer: any) => void>();
  let rest = '', next = 0;
  socket.setEncoding('utf8').on('data', (part) => {
    const lines = (rest + part).split('\n');
    rest = lines.pop() || '';
    for (const line of lines.filter(Boolean)) { const frame = JSON.parse(line); waiting.get(frame.id)?.(frame); }
  });
  socket.on('error', () => {});
  socket.unref();
  return (method, params) => new Promise((resolve, reject) => {
    const id = `check-${++next}`;
    const timer = setTimeout(() => reject(new Error(`${method} got no answer.`)), 30_000);
    waiting.set(id, (answer) => { clearTimeout(timer); resolve(answer); });
    socket.write(`${JSON.stringify({ v: 1, kind: 'req', id, method, params })}\n`);
  });
}

async function editor(): Promise<string> {
  if (!vsix) throw new Skip('no package was given (--vsix)');
  const list = [path.join('extensions', 'chat', 'test', 'vscode-smoke.mts'), '--vsix', path.join(dir, vsix), '--out', path.join(dir, 'smoke')];
  let file = process.execPath;
  const env = { ...process.env };
  if (process.platform === 'linux') {
    if (cp.spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' }).error) throw new Skip('no hidden display here (xvfb-run)');
    list.unshift('-a', file);
    file = 'xvfb-run';
    // On a Wayland desktop the editor would pass the hidden display by and look for the one somebody is working on.
    delete env.WAYLAND_DISPLAY;
    env.XDG_SESSION_TYPE = 'x11';
  }
  const text = await must(file, list, { env, minutes: 10 });
  return text.trim().split('\n').at(-1)!.replace(/^\[vscode-smoke\]\s*/, '');
}

const steps: Record<string, () => Promise<string>> = { tests, hub, editor };
try {
  if (await step('code', prepare)) for (const name of only) await step(name, steps[name]);
} finally {
  // Windows holds on to a program for a moment after its end.
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (error) { console.error(`left behind: ${temp} (${(error as NodeJS.ErrnoException).code})`); }
}
