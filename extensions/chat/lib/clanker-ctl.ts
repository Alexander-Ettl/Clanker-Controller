'use strict';

const STANDALONE_ENTRY_FILE = __filename;
// Minimal-token CLI & client library for controlling Clanker Controller from any AI agent (Claude, Codex, Gemini).
// Publishes ~/.clanker/clanker-ctl (+ .js + .cmd on Windows) on extension activation.
// Uses authenticated Unix socket / Windows named pipe first, with automatic atomic file-mailbox fallback.

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { ctlUsage } = require('./clanker-ops.ts');

const HOME_DIR = () => path.join(os.homedir(), '.clanker');

function sendViaSocket(socketPath, payload, timeoutMs = 600_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let data = '';
    let settled = false;
    let sent = false;
    const done = (err, val?: any) => {
      if (settled) return;
      settled = true;
      if (err) err.sent = sent;
      clearTimeout(timer);
      try { socket.destroy(); } catch {   }
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => done(new Error(`Timed out waiting for clanker-ctl response (${timeoutMs}ms).`)), timeoutMs);
    timer.unref?.();
    socket.setEncoding('utf8');
    socket.on('connect', () => { sent = true; socket.write(`${JSON.stringify(payload)}\n`); });
    socket.on('data', (chunk) => {
      data += chunk;
      const nl = data.indexOf('\n');
      if (nl >= 0) {
        try { done(null, JSON.parse(data.slice(0, nl))); }
        catch (err) { done(new Error(`Invalid JSON reply: ${err.message}`)); }
      }
    });
    socket.on('end', () => {
      if (!settled && data.trim()) {
        try { done(null, JSON.parse(data.trim())); }
        catch (err) { done(new Error(`Invalid JSON reply: ${err.message}`)); }
      } else if (!settled) {
        done(new Error('Control socket closed without a response.'));
      }
    });
    socket.on('error', (err) => done(err));
  });
}

function sendViaMailbox(mailboxDir, payload, timeoutMs = 600_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = `${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    fs.mkdirSync(mailboxDir, { recursive: true });
    const reqTmp = path.join(mailboxDir, `req-${id}.json.tmp`);
    const reqPath = path.join(mailboxDir, `req-${id}.json`);
    const resPath = path.join(mailboxDir, `res-${id}.json`);
    fs.writeFileSync(reqTmp, `${JSON.stringify(payload)}\n`, 'utf8');
    fs.renameSync(reqTmp, reqPath);

    const deadline = Date.now() + timeoutMs;
    const poll = setInterval(() => {
      if (fs.existsSync(resPath)) {
        clearInterval(poll);
        try {
          const text = fs.readFileSync(resPath, 'utf8');
          try { fs.unlinkSync(resPath); } catch {   }
          resolve(JSON.parse(text));
        } catch (err) {
          reject(err);
        }
      } else if (Date.now() > deadline) {
        clearInterval(poll);
        try { fs.unlinkSync(reqPath); } catch {   }
        reject(new Error(`Timed out waiting for mailbox response (${timeoutMs}ms).`));
      }
    }, 60);
    poll.unref?.();
  });
}

async function ctlRequest(op, params = {}, { env = process.env, timeoutMs = 600_000 } = {}) {
  const token = env.CLANKER_CTL_TOKEN || '';
  const socketPath = env.CLANKER_CTL_SOCKET || '';
  const mailboxDir = env.CLANKER_CTL_MAILBOX || '';
  if (!token) return { ok: false, error: 'CLANKER_CTL_TOKEN is not set (run from inside a Clanker Controller chat).' };
  const payload = { token, op, params };
  if (socketPath) {
    try {
      return await sendViaSocket(socketPath, payload, timeoutMs);
    } catch (err) {
      // Once the request is out it may have run; sending it again through the mailbox could start the same work twice.
      if (err.sent) return { ok: false, error: `${err.message} The request may still have run; check before repeating it.` };
      if (!mailboxDir) return { ok: false, error: `Control socket unavailable: ${err.message}` };
    }
  }
  if (mailboxDir) {
    try {
      return await sendViaMailbox(mailboxDir, payload, timeoutMs);
    } catch (err) {
      return { ok: false, error: `Control mailbox unavailable: ${err.message}` };
    }
  }
  return { ok: false, error: 'Neither CLANKER_CTL_SOCKET nor CLANKER_CTL_MAILBOX is set.' };
}

function parseCliArgs(argv) {
  const args = [...argv];
  const pos = [];
  const flags: Record<string, any> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        flags[a.slice(2)] = args[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

/** Asks for a module and keeps asking while the user decides or it downloads. The host answers each step within seconds. */
async function waitForModule(params, { env = process.env, seconds }: { env?: Record<string, string | undefined>; seconds: number }) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const started = Date.now(), res = await ctlRequest('module.install', params, { env });
    if (!res.ok || !['waiting', 'installing'].includes(res.result?.status) || Date.now() >= until) return res;
    if (Date.now() - started < 1000) await new Promise((resolve) => { setTimeout(resolve, 1000); });
  }
}

async function readStreamText(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

async function runCli(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, stdin = process.stdin } = {}) {
  const { pos, flags } = parseCliArgs(argv);
  const [group = '', sub = '', arg1 = ''] = pos;
  const print = (obj) => stdout.write(`${JSON.stringify(obj)}\n`);

  if (!group || group === 'help' || (group !== 'ui' && flags.help)) {
    print({
      ok: true,
      usage: ctlUsage(),
      localCommands: [
        'clanker-ctl ui export --in <spec.json|widget.html|reply.md> --out <file.html|file.json|file.md> [--format html|json|markdown] [--kind ui|widget] [--title "..."] [--theme dark|light] [--block <index>]',
        'clanker-ctl ui assets',
      ],
    });
    return 0;
  }

  if (group === 'ui') {
    const uiExport = require('./clanker-ui-export.ts');
    if (!sub || sub === 'help' || flags.help) {
      print({
        ok: true,
        usage: [
          'clanker-ctl ui export --in <spec.json|widget.html|reply.md> --out <file.html|file.json|file.md> [--format html|json|markdown] [--kind ui|widget] [--title "..."] [--theme dark|light] [--block <index>]',
          'clanker-ctl ui export --out <file.html> --stdin [--kind ui|widget] [--title "..."]',
          'clanker-ctl ui assets',
        ],
      });
      return 0;
    }
    if (sub === 'assets') {
      print({ ok: true, result: uiExport.resolveUiExportAssets({ env }) });
      return 0;
    }
    if (sub === 'export') {
      try {
        const inPath = String(flags.in || arg1 || '').trim();
        const outPath = String(flags.out || pos[3] || '').trim();
        let rawInput = '';
        if (typeof flags.spec === 'string' && flags.spec.trim()) {
          rawInput = flags.spec;
        } else if (typeof flags.code === 'string' && flags.code.trim()) {
          rawInput = flags.code;
        } else if (inPath && inPath !== '-') {
          rawInput = fs.readFileSync(path.resolve(inPath), 'utf8');
        } else if (flags.stdin || inPath === '-' || !(stdin as any)?.isTTY) {
          rawInput = await readStreamText(stdin);
        }
        if (!rawInput.trim()) {
          print({ ok: false, error: 'Missing input: pass --in <file>, --spec <json>, --code <html-or-md>, or pipe on stdin.' });
          return 2;
        }
        const opts = {
          format: typeof flags.format === 'string' ? flags.format : undefined,
          kind: flags.kind === 'widget' || flags.kind === 'ui' ? flags.kind : undefined,
          title: typeof flags.title === 'string' ? flags.title : undefined,
          theme: flags.theme === 'light' ? 'light' : 'dark',
          blockIndex: flags.block !== undefined ? Number(flags.block) : undefined,
          env,
        };
        if (outPath) {
          const result = uiExport.exportUiBlockToFile(rawInput, outPath, opts);
          print({ ok: true, result });
          return 0;
        }
        const built = uiExport.exportUiBlockContent(rawInput, opts);
        if (flags.stdout) {
          stdout.write(built.content);
          return 0;
        }
        print({ ok: false, error: 'Missing --out <file> path (or pass --stdout to print content directly).' });
        return 2;
      } catch (err: any) {
        print({ ok: false, error: String(err?.message || err) });
        return 1;
      }
    }
    stderr.write(`Unknown ui verb "${sub}". Use "ui export" or "ui assets".\n`);
    return 2;
  }

  let op = '';
  let params: Record<string, any> = {};
  if (group === 'routine') {
    if (sub === 'start' || sub === 'run') {
      op = 'routine.start';
      if (flags['lanes-json']) {
        params = { title: flags.title || 'Parallel Split', lanes: JSON.parse(String(flags['lanes-json'])), merge: !flags['no-merge'], gateCommands: flags.gate ? [String(flags.gate)] : [] };
      } else {
        params = { sourcePath: arg1 || flags.file || '' };
      }
    } else if (sub === 'status' || !sub) {
      op = 'routine.status';
      if (arg1) params.runId = arg1;
    } else if (sub === 'wait') {
      op = 'routine.wait';
      if (arg1) params.runId = arg1;
      if (flags.timeout) params.timeoutSec = Number(flags.timeout);
    } else if (['pause', 'resume', 'cancel', 'retry', 'skip', 'conflictResolved'].includes(sub)) {
      op = 'routine.control';
      params = { action: sub, ...(arg1 ? { runId: arg1 } : {}), ...(flags.step ? { stepId: String(flags.step) } : {}), ...(flags.lane ? { laneId: String(flags.lane) } : {}) };
    } else {
      stderr.write(`Unknown routine verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'queue') {
    if (sub === 'list' || sub === 'inspect' || !sub) {
      op = 'queue.inspect';
    } else if (sub === 'split') {
      op = 'queue.split';
      params = {
        title: flags.title || 'Parallel Split',
        lanes: flags['lanes-json'] ? JSON.parse(String(flags['lanes-json'])) : [],
        merge: !flags['no-merge'],
        gateCommands: flags.gate ? [String(flags.gate)] : [],
      };
    } else {
      stderr.write(`Unknown queue verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'wt' || group === 'worktree') {
    if (sub === 'list' || !sub) op = 'wt.list';
    else if (sub === 'new' || sub === 'create') { op = 'wt.create'; params = { name: arg1 || flags.name || '' }; }
    else if (sub === 'status') op = 'wt.status';
    else { stderr.write(`Unknown wt verb "${sub}".\n`); return 2; }
  } else if (group === 'tree') {
    op = 'tree.summary';
  } else if (group === 'agent') {
    if (sub === 'delegate' || sub === 'start' || sub === 'run') {
      op = 'agent.delegate';
      params = {
        to: String(flags.to || arg1 || ''),
        task: String(flags.task || ''),
        prompt: String(flags.prompt || ''),
        effort: flags.effort ? String(flags.effort) : undefined,
        wait: sub === 'run' || Boolean(flags.wait),
        ...(flags.timeout ? { timeoutSec: Number(flags.timeout) } : {}),
        ...(flags.cwd ? { cwd: String(flags.cwd) } : {}),
      };
    } else {
      stderr.write(`Unknown agent verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'preview') {
    if (sub === 'open') {
      op = 'preview.open';
      params = {
        url: String(arg1 || flags.url || ''),
        ...(flags.title ? { title: String(flags.title) } : {}),
        ...(flags.kind ? { kind: String(flags.kind) } : {}),
      };
    } else {
      stderr.write(`Unknown preview verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'stage') {
    if (sub === 'list' || !sub) {
      op = 'stage.list';
    } else if (sub === 'open') {
      op = 'stage.open';
      params = {
        kind: String(arg1 || flags.kind || '').toLowerCase(),
        target: String(pos[3] || flags.target || flags.url || flags.path || ''),
        ...(flags.slot ? { slot: String(flags.slot) } : {}),
        ...(flags.title ? { title: String(flags.title) } : {}),
      };
    } else if (sub === 'close') {
      op = 'stage.close';
      params = { slot: String(arg1 || flags.slot || '') };
    } else {
      stderr.write(`Unknown stage verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'media') {
    if (sub === 'list' || !sub) {
      op = 'media.list';
    } else if (sub === 'add') {
      op = 'media.add';
      params = { paths: [arg1 || flags.path || ''].filter(Boolean) };
    } else if (sub === 'inspect') {
      op = 'media.inspect';
      params = { id: String(arg1 || flags.id || '') };
    } else {
      stderr.write(`Unknown media verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'lane') {
    if (sub === 'inspect') {
      op = 'lane.inspect';
      params = {
        ...(flags.run || arg1 ? { runId: String(flags.run || arg1) } : {}),
        ...(flags.lane ? { laneId: String(flags.lane) } : {}),
        withSnapshots: flags['with-snapshots'] !== 'false',
      };
    } else if (sub === 'steer') {
      op = 'lane.steer';
      params = {
        ...(flags.run ? { runId: String(flags.run) } : {}),
        laneId: String(flags.lane || arg1 || ''),
        prompt: String(flags.prompt || ''),
        interrupt: Boolean(flags.interrupt),
        ...(flags.by ? { by: String(flags.by) } : { by: 'supervisor' }),
      };
    } else if (sub === 'handoff') {
      op = 'lane.handoff';
      params = {
        ...(flags.run ? { runId: String(flags.run) } : {}),
        fromLaneId: String(flags.from || arg1 || ''),
        toLaneId: String(flags.to || pos[3] || ''),
        note: String(flags.note || ''),
      };
    } else {
      stderr.write(`Unknown lane verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'supervisor') {
    if (sub === 'start') {
      op = 'supervisor.start';
      params = {
        ...(flags.run || arg1 ? { runId: String(flags.run || arg1) } : {}),
        ...(flags.model ? { model: String(flags.model) } : {}),
        ...(flags.interval ? { intervalSec: Number(flags.interval) } : {}),
        ...(flags['max-ticks'] ? { maxTicks: Number(flags['max-ticks']) } : {}),
        ...(flags['auto-resolve'] !== undefined ? { autoResolveConflicts: flags['auto-resolve'] !== 'false' } : {}),
        immediate: Boolean(flags.immediate),
      };
    } else if (sub === 'stop') {
      op = 'supervisor.stop';
      params = { ...(flags.run || arg1 ? { runId: String(flags.run || arg1) } : {}) };
    } else if (sub === 'tick') {
      op = 'supervisor.tick';
      params = { ...(flags.run || arg1 ? { runId: String(flags.run || arg1) } : {}), force: Boolean(flags.force) };
    } else if (sub === 'status' || !sub) {
      op = 'supervisor.status';
      params = { ...(flags.run || arg1 ? { runId: String(flags.run || arg1) } : {}) };
    } else {
      stderr.write(`Unknown supervisor verb "${sub}".\n`);
      return 2;
    }
  } else if (group === 'vscode') {
    if (sub === 'commands' || sub === 'list' || !sub) {
      op = 'vscode.commands';
      params = {
        ...(flags.prefix || arg1 ? { prefix: String(flags.prefix || arg1) } : {}),
        ...(flags.limit ? { limit: Number(flags.limit) } : {}),
      };
    } else if (sub === 'run' || sub === 'command') {
      op = 'vscode.command';
      let parsedArgs;
      if (flags.args) {
        try { parsedArgs = JSON.parse(String(flags.args)); }
        catch (err) { stderr.write(`Invalid --args JSON: ${err.message}\n`); return 2; }
      }
      params = {
        id: String(arg1 || flags.id || ''),
        ...(parsedArgs !== undefined ? { args: parsedArgs } : {}),
        ...(flags.timeout ? { timeoutMs: Number(flags.timeout) } : {}),
        ...(flags.settle ? { settleMs: Number(flags.settle) } : {}),
      };
    } else {
      stderr.write(`Unknown vscode verb "${sub}". Use "vscode commands" or "vscode run <id>".\n`);
      return 2;
    }
  } else if (group === 'people' || group === 'dots') {
    if (sub === 'list' || !sub) {
      op = 'people.list';
    } else if (sub === 'read' || sub === 'thread') {
      op = 'people.read';
      params = {
        contact: String(arg1 || flags.contact || flags.name || ''),
        ...(flags.limit ? { limit: Number(flags.limit) } : {}),
        ...(flags['no-mark-read'] ? { markRead: false } : {}),
      };
    } else if (sub === 'react') {
      op = 'people.react';
      params = {
        contact: String(arg1 || flags.contact || flags.name || ''),
        emoji: String(pos[3] || flags.emoji || ''),
        ...(flags.message || flags.ref ? { messageId: String(flags.message || flags.ref) } : {}),
        ...(flags.remove ? { remove: true } : {}),
      };
    } else if (sub === 'send') {
      op = 'people.send';
      params = {
        contact: String(arg1 || flags.contact || flags.name || ''),
        text: String(pos.slice(3).join(' ') || flags.text || ''),
      };
    } else {
      stderr.write(`Unknown people verb "${sub}". Use "people list", "people read <contact>", "people react <contact> <emoji>", or "people send <dot> <text>".\n`);
      return 2;
    }
  } else if (group === 'module' || group === 'modules') {
    if (sub === 'list' || !sub) op = 'module.list';
    else if (sub === 'install') {
      const res = await waitForModule({ id: String(arg1 || flags.id || ''), reason: String(flags.reason || '') }, { env, seconds: Number(flags.timeout) > 0 ? Number(flags.timeout) : 300 });
      print(res);
      return res.ok && res.result?.status === 'on' ? 0 : 1;
    } else {
      stderr.write(`Unknown module verb "${sub}". Use "module list" or "module install <id> --reason <text>".\n`);
      return 2;
    }
  } else if (group === 'builds' || group === '3d-build' || group === 'claude3d') {
    if (sub === 'status' || !sub) {
      op = 'builds.status';
    } else if (sub === 'stop' || sub === 'cancel') {
      op = 'builds.stop';
    } else if (sub === 'handoff' || sub === 'watch') {
      op = 'builds.handoff';
      const prompt = String(flags.prompt || pos.slice(2).join(' ') || '').trim();
      params = {
        ...(prompt ? { prompt } : {}),
        ...(flags.out ? { outDir: String(flags.out) } : {}),
        openBrowser: sub === 'watch' ? false : !flags['no-open'],
      };
    } else {
      stderr.write(`Unknown builds verb "${sub}". Use "builds handoff <prompt>", "builds watch", "builds status", or "builds stop".\n`);
      return 2;
    }
  } else {
    stderr.write(`Unknown command "${group}". Run "clanker-ctl help".\n`);
    return 2;
  }

  const res = await ctlRequest(op, params, { env });
  print(res);
  return res.ok ? 0 : 1;
}

function writeIfChanged(filePath, content, mode = null) {
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) {
      if (mode !== null && process.platform !== 'win32') fs.chmodSync(filePath, mode);
      return;
    }
  } catch {   }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  if (mode !== null && process.platform !== 'win32') {
    try { fs.chmodSync(filePath, mode); } catch {   }
  }
}

function publishLauncher({ home = HOME_DIR(), sourceFile = STANDALONE_ENTRY_FILE } = {}) {
  let target = path.resolve(sourceFile);
  try { target = fs.realpathSync(sourceFile); } catch {   }
  const scriptBase = path.basename(target);
  const jsContent = [
    '#!/usr/bin/env node',
    '// Written by Clanker Controller; it rewrites this file at every start.',
    "'use strict';",
    'const fs = require("node:fs");',
    'const os = require("node:os");',
    'const path = require("node:path");',
    `const target = ${JSON.stringify(target)};`,
    `const scriptBase = ${JSON.stringify(scriptBase)};`,
    'function findFallback() {',
    '  const h = os.homedir();',
    '  const roots = [',
    '    path.join(h, ".vscode", "extensions"),',
    '    path.join(h, ".vscode-insiders", "extensions"),',
    '    path.join(h, ".antigravity", "extensions"),',
    '    path.join(h, ".cursor", "extensions"),',
    '  ];',
    '  const hits = [];',
    '  for (const root of roots) {',
    '    let entries;',
    '    try { entries = fs.readdirSync(root); } catch { continue; }',
    '    for (const name of entries) {',
    '      if (!name.startsWith("clanker-controller.ai-chat-panel-")) continue;',
    '      const cand = path.join(root, name, "lib", scriptBase);',
    '      try {',
    '        const st = fs.statSync(cand);',
    '        if (st.isFile()) hits.push({ cand, mtime: st.mtimeMs, name });',
    '      } catch {}',
    '    }',
    '  }',
    '  hits.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name, undefined, { numeric: true }));',
    '  return hits[0]?.cand || "";',
    '}',
    'let cli;',
    'try {',
    '  cli = require(target);',
    '} catch (error) {',
    '  if (error?.code !== "MODULE_NOT_FOUND") throw error;',
    '  const fallback = findFallback();',
    '  if (fallback) {',
    '    cli = require(fallback);',
    '  } else {',
    '    process.stderr.write(`Clanker Controller is not at ${target} any more. Reload the editor window once so it rewrites this launcher.\\n`);',
    '    process.exit(3);',
    '  }',
    '}',
    'cli.main();',
    '',
  ].join('\n');
  writeIfChanged(path.join(home, 'clanker-ctl.js'), jsContent, 0o755);

  const posix = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'NODE_BIN="$(command -v node || true)"',
    'if [ -z "$NODE_BIN" ]; then',
    '  for c in "$HOME/.nvm/versions/node"/*/bin/node /usr/local/bin/node /usr/bin/node; do',
    '    if [ -x "$c" ]; then NODE_BIN="$c"; break; fi',
    '  done',
    'fi',
    'exec "$NODE_BIN" "$SCRIPT_DIR/clanker-ctl.js" "$@"',
    '',
  ].join('\n');
  writeIfChanged(path.join(home, 'clanker-ctl'), posix, 0o755);

  const cmd = [
    '@echo off',
    'setlocal',
    'node "%~dp0clanker-ctl.js" %*',
    '',
  ].join('\r\n');
  writeIfChanged(path.join(home, 'clanker-ctl.cmd'), cmd);
  return path.join(home, process.platform === 'win32' ? 'clanker-ctl.cmd' : 'clanker-ctl');
}

function main() {
  void runCli(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    process.stderr.write(`${JSON.stringify({ ok: false, error: String(err?.message || err) })}\n`);
    process.exit(1);
  });
}

if (require.main === module || require.main?.filename === __filename) main();

module.exports = {
  ctlRequest,
  waitForModule,
  runCli,
  parseCliArgs,
  publishLauncher,
  main,
};
