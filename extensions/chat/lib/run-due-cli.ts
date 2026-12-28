'use strict';

const STANDALONE_ENTRY_FILE = __filename;
// `node ~/.clanker/clanker-run-due.js` : runs the scheduled turns that are due and exits. The editor writes the launcher
// and the settings it needs (lib/headless-runner.js publishSettings); a timer from lib/runner-service.js calls it every
// few minutes. With the editor open it does nothing, so a timer left installed is harmless.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runDue, readSettings, publishSettings } = require('./headless-runner.ts');

const homeDir = () => process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker');
const LAUNCHER = 'clanker-run-due.js';

/** The editor calls this: a fixed-path launcher that survives folder moves and extension updates. */
function publishLauncher({ home = homeDir(), script = STANDALONE_ENTRY_FILE } = {}) {
  fs.mkdirSync(home, { recursive: true });
  const target = fs.realpathSync(script);
  const scriptBase = path.basename(target);
  const body = [
    '// Written by Clanker Controller; it rewrites this file at every start. Runs the scheduled prompts that are due, then exits.',
    "'use strict';",
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    `const target = ${JSON.stringify(target)};`,
    `const scriptBase = ${JSON.stringify(scriptBase)};`,
    'function findFallback() {',
    '  const h = os.homedir();',
    '  const hits = [];',
    '  for (const root of [path.join(h, ".vscode", "extensions"), path.join(h, ".vscode-insiders", "extensions"), path.join(h, ".antigravity", "extensions"), path.join(h, ".cursor", "extensions")]) {',
    '    let entries; try { entries = fs.readdirSync(root); } catch { continue; }',
    '    for (const name of entries) {',
    '      if (!name.startsWith("clanker-controller.ai-chat-panel-")) continue;',
    '      const cand = path.join(root, name, "lib", scriptBase);',
    '      try { const st = fs.statSync(cand); if (st.isFile()) hits.push({ cand, mtime: st.mtimeMs, name }); } catch {}',
    '    }',
    '  }',
    '  hits.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name, undefined, { numeric: true }));',
    '  return hits[0]?.cand || "";',
    '}',
    'let cli;',
    'try { cli = require(target); } catch (error) {',
    "  if (error.code !== 'MODULE_NOT_FOUND') throw error;",
    '  const fallback = findFallback();',
    '  if (fallback) { cli = require(fallback); }',
    '  else { console.error(`Clanker Controller is not at ${target} any more. Open the editor once so it rewrites this file.`); process.exit(3); }',
    '}',
    'cli.main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 1; });',
    '',
  ].join('\n');
  const file = path.join(home, LAUNCHER);
  try { if (fs.readFileSync(file, 'utf8') === body) return file; } catch { /* new file */ }
  fs.writeFileSync(file, body);
  return file;
}

/** Whether a shared chat has more on another computer. Sends and changes nothing. Fails when nobody can say. */
async function askHub({ chatsThrough: nodeId, sessionDir }, chatId, { waitMs = 30_000 } = {}) {
  const { ensureLocalDaemon, getSharedDaemonClient, disconnectLocalDaemon } = require('./clankerd-client.ts');
  const { RemoteNodes } = require('./remote-nodes.ts');
  const until = Date.now() + waitMs;
  let timer;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('no answer')), waitMs); });
  const ask = async () => {
    const service = await ensureLocalDaemon();
    if (!service) throw new Error('no background service');
    const client = getSharedDaemonClient({ endpoint: service.endpoint, token: service.token, ownsDaemon: false });
    if (!client.isReady) await client.connect();
    const nodes = new RemoteNodes({ localClient: () => client });
    for (;;) {
      const answer = await nodes.call('clanker/nodes.shelf', { nodeId, sessionDir, ask: chatId });
      if (typeof answer.news === 'boolean') return answer.news;
      // The last round of an editor that just closed is still under way.
      if (!answer.busy || Date.now() > until) throw new Error('no answer');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  try { return await Promise.race([ask(), late]); } finally { clearTimeout(timer); await disconnectLocalDaemon(); }
}

async function main(argv = [], { out = (text) => console.log(text), err = (text) => console.error(text) } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { out('Usage: clanker-run-due.js [--max N] [--quiet]\nRuns scheduled Clanker prompts that are due while the editor is closed.'); return 0; }
  const settings = readSettings();
  if (!settings) { err('Clanker has not published its settings yet. Open the editor once, then try again.'); return 2; }
  require('./cli-telemetry.ts').configureCliTelemetry(() => settings.cliTelemetry);
  const maxFlag = argv.indexOf('--max');
  const maxTasks = maxFlag >= 0 ? Math.max(1, Math.min(50, Number(argv[maxFlag + 1]) || 10)) : 10;
  const quiet = argv.includes('--quiet');
  // Loaded here, not at the top: `--help` and a missing set-up should not pull in the whole engine.
  const { readQuotas, recordClaudeUsage, claudeUsageAge } = require('./quota-bridge.ts');
  const { probeClaudeUsage } = require('./claude-usage.ts');
  const { notifyReply } = require('./notify.ts');
  const { CliAccounts } = require('./cli-accounts.ts');
  const providers = require('./providers/index.ts');
  const accounts = new CliAccounts({
    store: { get: () => ({ enabled: settings.enabledAgents || providers.ids() }), set: async () => {} },
    languageServer: async () => null,
    broadcast() {},
  });
  const abort = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => abort.abort());
  const refreshUsage = async (cwd) => { if (claudeUsageAge() > 15 * 60 * 1000) recordClaudeUsage(await probeClaudeUsage(cwd).catch(() => null)); };
  const wentOnElsewhere = settings.chatsThrough ? (chatId) => askHub(settings, chatId) : null;
  const result = await runDue({
    settings, readQuotas, refreshUsage, wentOnElsewhere, maxTasks, signal: abort.signal,
    checkAutoAgents: agents => accounts.checkAutoAgents(agents),
    notify: (agent, text) => notifyReply({ toast: { agent, text, chatTitle: 'Scheduled task finished' }, appName: 'Clanker Controller', chime: false }),
    log: quiet ? () => {} : (line) => out(line),
  }).finally(() => accounts.dispose());
  if (!quiet || result.ran.length) out(result.skipped ? `Nothing run: ${result.skipped}.` : `Ran ${result.ran.length} scheduled turn${result.ran.length === 1 ? '' : 's'}${result.ran.length ? ` (${result.ran.map((item) => item.status).join(', ')})` : ''}.`);
  return result.ran.some((item) => item.status === 'failed') ? 1 : 0;
}

if (require.main === module || require.main?.filename === __filename) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(err?.message || String(err)); process.exitCode = 1; });
}

module.exports = { main, askHub, publishLauncher, publishSettings, LAUNCHER };
