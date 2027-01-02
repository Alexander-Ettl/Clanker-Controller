'use strict';

// A second "computer" for tests: a real local clankerd, and a real hub in another home folder that a stand-in for `ssh`
// reaches. The agent over there is a script that answers in Claude's stream format.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ClankerdClient } = require('../lib/clankerd-client.ts');
const { RemoteNodes } = require('../lib/remote-nodes.ts');

const TOKEN = 'ab'.repeat(32);

// "please-wait" keeps it running until `go` exists; "ask-me" waits for an approval.
const FAKE_CLAUDE = String.raw`#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn": true}'; exit 0 ;;
esac
printf '%s\n' "$*" >> "$HOME/args.log"
input=$(head -n 1)
printf '%s\n' "$input" >> "$HOME/input.log"
case "$input" in *break-down*) echo 'the tool broke' >&2; exit 3 ;; esac
echo '{"type":"system","subtype":"init","session_id":"session-1","model":"sonnet"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Grüße 🚀 first. "}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tool-1","name":"Bash","input":{"command":"make thing"}}]}}'
case "$input" in *please-wait*) while [ ! -e "$HOME/go" ]; do sleep 0.05; done; rm -f "$HOME/go" ;; esac
case "$input" in *hit-limit-soon*) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"You’ve hit your usage limit. Resets in 1s"}]}}'; echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":""}'; exit 0 ;; esac
case "$input" in *hit-limit*) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"You'"'"'ve hit your usage limit · resets 3pm"}]}}'; echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":""}'; exit 0 ;; esac
echo "made by the agent" > agent.txt
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool-1","content":"thing made"}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Second."}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":"done","usage":{"input_tokens":5,"output_tokens":3}}'
`;

function findClankerd() {
  const target = process.env.CARGO_TARGET_DIR || path.join(os.homedir(), 'dev', 'clanker-cargo-target');
  const candidates = [process.env.CLANKERD_BIN, path.join(target, 'debug', 'clankerd'), path.join(target, 'release', 'clankerd'),
    path.join(__dirname, '..', 'bin', `${process.platform}-${process.arch}`, 'clankerd')];
  const found = candidates.find((file) => {
    if (!file || !fs.existsSync(file)) return false;
    try { return /\bhub\b/.test(execFileSync(file, ['--help'], { encoding: 'utf8', timeout: 5000 })); } catch { return false; }
  });
  return found ? withoutSymbols(found) : null;
}

/**
 * The debug build is about 140 MB, mostly symbols. Every scene copies it into its folders and holds it in memory a few times
 * over, and /tmp often lives in memory as well: ten scenes at once took gigabytes. Without the symbols it is a sixth.
 */
function withoutSymbols(file) {
  if (fs.statSync(file).size < 40 * 1024 * 1024) return file;
  const slim = `${file}-slim`;
  try {
    if (fs.existsSync(slim) && fs.statSync(slim).mtimeMs >= fs.statSync(file).mtimeMs) return slim;
    execFileSync('strip', ['-o', `${slim}.${process.pid}`, file], { stdio: 'ignore' });
    fs.renameSync(`${slim}.${process.pid}`, slim);
    return slim;
  } catch { return file; } // no `strip` here
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let swept = false;
/** A run that was cut off leaves its services running and its folders behind. The next one clears them away. */
function sweep() {
  if (swept) return;
  swept = true;
  for (const name of fs.readdirSync(os.tmpdir()).filter((entry) => entry.startsWith('clanker-remote-'))) {
    const dir = path.join(os.tmpdir(), name);
    let owner = 0;
    try { owner = Number(fs.readFileSync(path.join(dir, 'owner'), 'utf8')); } catch { continue; }
    if (!owner || alive(owner)) continue;
    try { execFileSync('pkill', ['-KILL', '-f', `${dir}/`]); } catch { /* nothing runs there */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const script = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode: 0o755 }); };
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();

/** Looks every 25 ms, so the long limit costs nothing: a busy Mac on CI takes eight times as long as a laptop. */
async function until(check, what, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Starts the two daemons and sets the second computer up. Everything is gone after the test. */
async function remoteWorld(t, binary) {
  sweep();
  // macOS reaches its temporary folder through a link, and Git answers with the real path.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-remote-')));
  fs.writeFileSync(path.join(dir, 'owner'), String(process.pid));
  // On a throwaway computer (CI) the real `ssh` can go to a real account, whose hub then starts the way a user's does.
  const live = process.env.CLANKER_LIVE_SSH || '';
  if (live && !process.env.CI) throw new Error('CLANKER_LIVE_SSH replaces the claude command of this account, so it only runs on CI.');
  const home = live ? os.homedir() : path.join(dir, 'home');
  const windows = process.platform === 'win32'; // only with `live`: the stand-in for SSH is a shell script
  script(path.join(home, '.local', 'bin', windows ? 'claude-stand-in' : 'claude'), FAKE_CLAUDE);
  // npm installs the tools behind a batch file as well.
  if (windows) script(path.join(home, '.local', 'bin', 'claude.cmd'), '@"%ProgramFiles%\\Git\\bin\\sh.exe" "%~dp0claude-stand-in" %*\r\n');
  script(path.join(dir, 'ssh'), live ? `#!/bin/sh
if [ -e '${dir}/down' ]; then echo 'ssh: connect to host hub port 22: Connection refused' >&2; exit 255; fi
echo $$ >> '${dir}/ssh.pids'
exec /usr/bin/ssh "$@"
` : `#!/bin/sh
while [ "$1" != "--" ]; do shift; done
shift; shift
if [ -e '${dir}/down' ]; then echo 'ssh: connect to host hub port 22: Connection refused' >&2; exit 255; fi
echo $$ >> '${dir}/ssh.pids'
cd '${home}'
case "$*" in *' link') run="exec $*" ;; *) run="$*" ;; esac
exec env -i HOME='${home}' PATH=/usr/bin:/bin sh -c "$run"
`);
  // This computer's own hub and its tools, for chats in a provider's cloud: never the real ones.
  const laptop = path.join(dir, 'laptop');
  fs.mkdirSync(laptop, { recursive: true });
  const endpoint = windows ? `\\\\.\\pipe\\clanker-remote-${process.pid}` : path.join(dir, 'd.sock');
  const daemon = spawn(binary, ['--socket', endpoint, '--idle-timeout-ms', '0'], {
    env: { ...process.env, ...(windows ? {} : { HOME: laptop, PATH: '/usr/bin:/bin', CLANKER_SSH: path.join(dir, 'ssh') }), CLANKER_CLOUD_LOOK_MS: '60', CLANKER_GITHUB: path.join(dir, 'github'), CLANKERD_TOKEN: TOKEN, CLANKER_NODES_FILE: path.join(dir, 'nodes.json') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => daemon.stdout.once('data', resolve));
  const client = new ClankerdClient({ endpoint, token: TOKEN, ownsDaemon: false, sharedKey: null });
  client.keepOpen = true;
  await client.connect();
  const nodes = new RemoteNodes({ localClient: () => (client.isReady ? client : null) });
  const world = {
    dir, home, laptop, nodes, client,
    /** What still has to end before the folder goes. */
    last: [] as (() => unknown)[],
    /** Puts a stand-in for a vendor's command on this computer. */
    tool: (name, body) => script(path.join(laptop, '.local', 'bin', name), body),
    /** Gives the project an address on GitHub, which is a folder here. */
    github: (repo) => {
      const bare = path.join(dir, 'github', 'me', 'project.git');
      fs.mkdirSync(bare, { recursive: true });
      git(bare, 'init', '-q', '--bare', '-b', 'main');
      git(repo, 'push', '-q', bare, 'main');
      git(repo, 'remote', 'add', 'origin', 'https://github.com/me/project.git');
      fs.writeFileSync(path.join(laptop, '.gitconfig'), `[user]\nname = T\nemail = t@example.com\n[url "${path.join(dir, 'github')}/"]\ninsteadOf = https://github.com/\n`);
      return bare;
    },
    read: (name) => { try { return fs.readFileSync(path.join(home, name), 'utf8'); } catch { return ''; } },
    go: () => fs.writeFileSync(path.join(home, 'go'), ''),
    /** The network drops. With `down`, it stays gone until `up`. */
    cut: ({ down = false } = {}) => {
      if (down) fs.writeFileSync(path.join(dir, 'down'), '');
      for (const pid of (fs.existsSync(path.join(dir, 'ssh.pids')) ? fs.readFileSync(path.join(dir, 'ssh.pids'), 'utf8') : '').split('\n').filter(Boolean)) { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* ended */ } }
      fs.writeFileSync(path.join(dir, 'ssh.pids'), '');
    },
    up: () => fs.rmSync(path.join(dir, 'down'), { force: true }),
    repo: () => {
      const repo = path.join(dir, 'project');
      fs.mkdirSync(repo, { recursive: true });
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'core.autocrlf', 'false'); // Git for Windows would bring files home with its own line ends
      fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'start');
      return repo;
    },
  };
  t.after(async () => {
    nodes.dispose();
    client.shutdownNow();
    const ended = new Promise((resolve) => daemon.once('exit', resolve));
    daemon.kill('SIGTERM');
    await ended;
    // A connection that is still being made would start the hub again.
    world.cut({ down: true });
    for (const at of [home, laptop]) {
      let pid = 0;
      try { pid = JSON.parse(fs.readFileSync(path.join(at, '.clanker', 'hub', 'daemon.json'), 'utf8')).pid; } catch { continue; /* it never started */ }
      await until(() => { try { process.kill(pid, 'SIGTERM'); return false; } catch { return true; } }, 'the hub to end');
    }
    // A connection that got through just before may have started one that has not written its number down yet.
    if (!windows) await until(() => { try { execFileSync('pkill', ['-f', path.join(home, '.clanker', 'bin', 'clankerd')]); return false; } catch { return true; } }, 'every hub over there to end');
    for (const last of world.last) await last();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const node = await nodes.save({ label: 'Home server', host: live || 'hub' });
  await nodes.install(node.id);
  return { ...world, node };
}

module.exports = { remoteWorld, findClankerd, until, git };
