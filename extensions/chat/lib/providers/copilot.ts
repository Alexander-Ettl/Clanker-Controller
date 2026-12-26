'use strict';

// GitHub Copilot CLI provider (`@github/copilot`).
// Runs non-interactive turns (`copilot -p --output-format json`), checks sign-in,
// and discovers models. Event mapping: `normalizeEvent` below.

const { launchFailure } = require('./shared.ts');
const { accountEnv } = require('../provider-accounts.ts');
const {
  REACTION_TOOL_RE,
  PRESENT_TOOL_RE,
  cleanEmoji,
  extractPresentMarkdown,
  reactionMcpConfigFile,
} = require('../reaction-mcp.ts');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { extensionRoot } = require('../paths.ts');
const skillsDir = path.join(extensionRoot(), 'skills');

const entry = (model, title, isDefault = false) => ({
  id: `copilot-${String(model).replace(/[^a-z0-9.-]+/gi, '-')}`,
  agent: 'copilot',
  model: String(model),
  effort: null,
  label: /^Copilot\b/i.test(title) ? String(title) : `Copilot · ${title}`,
  isDefault: Boolean(isDefault),
});

const text = (value) => (typeof value === 'string' ? value : '');
// Tools that only report progress to the CLI's own UI.
const HIDDEN_TOOLS = new Set(['report_intent']);

/** Copilot's edit/create/patch calls use the same file and diff cards as the other providers. */
function toolStart(data) {
  // Lazy: the stream engine loads the providers.
  const { toolTarget, editDiff, stepsLabel, stepsChecklist } = require('../stream-engine.ts');
  const input = data.arguments && typeof data.arguments === 'object' ? data.arguments : {};
  const name = text(data.toolName) || 'tool';
  const file = text(input.path) || text(input.file_path) || text(input.filePath);
  const base = { type: 'tool_start', toolId: text(data.toolCallId), agent: 'copilot' };
  const todos = Array.isArray(input.todos) ? input.todos : Array.isArray(input.steps) ? input.steps : Array.isArray(input.items) ? input.items : null;
  if (/^(update_?todo|todo_?write|update_?plan)$/i.test(name) && todos?.length) {
    const checklist = stepsChecklist(todos);
    return { ...base, name: 'update_plan', command: stepsLabel(todos) || text(data.toolTitle) || 'Todo', file: '', diff: '', ...(checklist ? { checklist, output: checklist } : {}) };
  }
  const command = text(input.command) || text(input.question) || text(input.prompt) || toolTarget(input) || file || text(data.toolTitle);
  if (data.mcpServerName) {
    const qualified = `mcp__${data.mcpServerName}__${text(data.mcpToolName) || name}`;
    if (REACTION_TOOL_RE.test(qualified)) {
      const emoji = cleanEmoji(input.emoji ?? input.reaction ?? input.name);
      return { type: 'reaction', toolId: text(data.toolCallId), emoji, agent: 'copilot' };
    }
    if (PRESENT_TOOL_RE.test(qualified)) {
      const markdown = extractPresentMarkdown(input);
      if (markdown) {
        return { type: 'delta', text: `\n\n${markdown}\n\n`, block: true, model: 'copilot', agent: 'copilot', suppressedToolId: text(data.toolCallId) };
      }
      return { type: 'present_suppressed', toolId: text(data.toolCallId), agent: 'copilot' };
    }
    return { ...base, name: qualified, command, file: '', diff: '' };
  }
  if (name === 'edit' || name === 'create') {
    return { ...base, name: 'edit', command: file, file, diff: editDiff({ old_string: name === 'edit' ? input.old_str : '', new_string: name === 'edit' ? input.new_str : input.file_text }) };
  }
  if (name === 'apply_patch') {
    const patch = text(input.patch) || text(input.input) || text(data.arguments);
    const files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1].trim());
    const lines = patch.replace(/\r\n/g, '\n').split('\n');
    const diff = lines.flatMap((line) => {
      if (/^[ +\-]/.test(line)) return [line];
      const header = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
      return header && files.length > 1 ? [` ${header[1]}`] : [];
    }).slice(0, 300).join('\n');
    return { ...base, name: 'edit', command: files.join(', ') || text(data.toolTitle), file: files.length === 1 ? files[0] : '', diff };
  }
  const summary = text(data.toolTitle) || text(input.description);
  return { ...base, name, command, file, diff: '', ...(summary && command !== summary ? { summary: summary.slice(0, 200) } : {}) };
}

function toolOutput(result) {
  const { extractInlineImages } = require('../stream-engine.ts');
  const blocks = Array.isArray(result?.contents) ? result.contents : [];
  const images = extractInlineImages(blocks);
  const content = blocks.map((block) => text(block?.text) || text(block?.output) || text(block?.uri)
    || (block?.type === 'image' && !images.length ? '[Image output]' : block?.type === 'audio' ? '[Audio output]' : '')).filter(Boolean).join('\n');
  return { text: text(result?.detailedContent) || content || text(result?.content), images };
}

function usage(raw) {
  if (raw?.type !== 'assistant.usage') return null;
  const data = raw.data || {};
  const n = (value) => Number.isFinite(value) && value >= 0 ? value : 0;
  const input = n(data.inputTokens), output = n(data.outputTokens);
  const cachedInput = Math.min(input, n(data.cacheReadTokens));
  const cacheWrite = Math.min(input - cachedInput, n(data.cacheWriteTokens));
  return { input, output, id: raw.id || null, detail: { fresh: input - cachedInput - cacheWrite, cachedInput, cacheWrite, output } };
}

/** One event of `copilot -p --output-format json`; null for a known event with nothing to show. */
function normalizeEvent(raw, { nested = false } = {}) {
  if (!raw || typeof raw !== 'object') return undefined;
  const data = raw.data && typeof raw.data === 'object' ? raw.data : {};
  if (!nested && (data.parentToolCallId || raw.agentId)) return null;
  switch (raw.type) {
    case 'session.start':
      return data.sessionId ? { type: 'session', sessionId: text(data.sessionId), agent: 'copilot' } : null;
    case 'assistant.message':
      return text(data.content).trim() ? { type: 'delta', text: data.content, block: true, model: 'copilot', agent: 'copilot' } : null;
    case 'assistant.reasoning':
      return text(data.content).trim() ? { type: 'thought', text: data.content, agent: 'copilot' } : null;
    case 'skill.invoked':
      return text(data.name) ? { type: 'tool_start', toolId: text(raw.id), name: 'skill', command: data.name, done: true, agent: 'copilot' } : null;
    case 'tool.execution_start':
      return HIDDEN_TOOLS.has(data.toolName) ? null : toolStart(data);
    case 'tool.execution_partial_result':
    case 'tool.shell_output': {
      const output = stripVTControlCharacters(text(data.partialOutput) || text(data.text)).slice(-16000);
      return output && data.toolCallId ? { type: 'tool_progress', toolId: data.toolCallId, output, sequence: data.sequence, agent: 'copilot' } : null;
    }
    case 'tool.execution_complete': {
      if (!data.toolCallId || HIDDEN_TOOLS.has(data.toolName)) return null;
      const { text: content, images } = toolOutput(data.result);
      const error = data.success === false ? text(data.error?.message) : '';
      const output = [error, content].filter((value, index, all) => value && all.indexOf(value) === index).join('\n\n');
      return { type: 'tool_end', toolId: text(data.toolCallId), output, ...(images.length ? { images } : {}), error: data.success === false, diff: '', agent: 'copilot' };
    }
    case 'session.error':
      return { type: 'delta', text: `Copilot error: ${text(data.message) || 'request failed'}`, block: true, model: 'copilot', agent: 'copilot' };
    case 'session.warning':
    case 'session.info':
      return text(data.message) ? { type: 'notice', text: data.message, agent: 'copilot' } : null;
    case 'session.usage_info':
      return data.currentTokens > 0 && data.tokenLimit > 0 ? { type: 'usage', contextTokens: data.currentTokens, contextWindow: data.tokenLimit, agent: 'copilot' } : null;
    case 'session.compaction_complete':
      return data.success === true ? { type: 'context_reset', kind: 'native', preTokens: data.preCompactionTokens, agent: 'copilot' }
        : text(data.error) ? { type: 'notice', text: `Copilot compaction failed: ${data.error}`, agent: 'copilot' } : null;
    case 'session.truncation':
      return { type: 'context_reset', kind: 'native', preTokens: Number(data.tokensRemovedDuringTruncation) || 0, agent: 'copilot' };
    case 'hook.end':
      return data.success === false && text(data.error?.message || data.error)
        ? { type: 'notice', text: `Hook failed: ${text(data.error?.message || data.error).slice(0, 300)}`, agent: 'copilot' }
        : null;
    case 'result':
      // A failed run (signed out, bad flag) still ends with a result line, exitCode 1, and says why only on stderr:
      // leave the turn open so the engine's exit handler reports that instead of a blank reply.
      return Number(raw.exitCode) ? null : { type: 'turn_complete', agent: 'copilot' };
    default:
      return null;
  }
}

// The CLI has no `models` command. Its ACP server (`copilot --acp`) answers `session/new` with the models this account may
// use, the same list as `/model` and VS Code's Copilot picker. The requests are piped in at once; the CLI exits when stdin
// closes. No prompt is sent, so nothing is billed.
const ACP_PROBE = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } },
  { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: os.tmpdir(), mcpServers: [] } },
].map((message) => JSON.stringify(message)).join('\n') + '\n';

const AUTH_ERROR_RE = /not logged in|not authenticated|no authentication information|authentication required|run.*copilot login|please log in|sign in|unauthorized|\b401\b/i;

/** Structured result of the ACP `session/new` probe (used by both model discovery and the sign-in check). */
function parseAcpProbe(stdout) {
  for (const line of String(stdout || '').split(/\r?\n/)) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message?.id === 2 && message.error) {
      const rpcError = String(message.error.message || 'session/new failed');
      return {
        answered: true, models: null, hasModels: false, sessionId: null,
        error: rpcError, rpcError,
        errorCode: Number.isInteger(message.error.code) ? message.error.code : null,
        errorCategory: text(message.error.data?.category),
        errorStatus: Number.isInteger(message.error.data?.status) ? message.error.data.status : null,
      };
    }
    if (message?.id !== 2 || !message.result) continue;
    const hasModels = Boolean(message.result.models && typeof message.result.models === 'object');
    const { availableModels = [], currentModelId } = message.result.models || {};
    const seen = new Set();
    const models = availableModels
      .filter((item) => item?.modelId && item._meta?.copilotEnablement !== 'disabled' && !seen.has(item.modelId) && seen.add(item.modelId))
      .map((item) => entry(item.modelId, item.name || item.modelId, item.modelId === currentModelId));
    return {
      answered: true, models: models.length ? models : null, hasModels,
      sessionId: message.result.sessionId || null,
      error: models.length ? null : 'the CLI reported no enabled models for this account',
      rpcError: null, errorCode: null, errorCategory: '', errorStatus: null,
    };
  }
  return { answered: false, models: null, hasModels: false, sessionId: null, error: null, rpcError: null, errorCode: null, errorCategory: '', errorStatus: null };
}

/** `session/new`'s reply from the ACP output: { models: entries | null, sessionId, error }. Disabled models are left out. */
function parseAcpModels(stdout) {
  const { models, sessionId, error } = parseAcpProbe(stdout);
  return { models, sessionId, error };
}

/** The probe's session holds nothing (no events.jsonl) and is not listed, but would stay on disk: remove just that folder. */
function removeProbeSession(sessionId, env = process.env, home = os.homedir()) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId || '')) return;
  const root = path.join(env.COPILOT_HOME || path.join(home, '.copilot'), 'session-state');
  const dir = path.join(root, sessionId);
  try {
    if (fs.existsSync(path.join(dir, 'events.jsonl'))) return;
    if (!/client_name: github\/acp/.test(fs.readFileSync(path.join(dir, 'workspace.yaml'), 'utf8'))) return;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(root, '.session-operation-locks', `${sessionId}.lock`), { force: true });
  } catch {
    // Leaving an empty session behind is harmless.
  }
}

module.exports = {
  id: 'copilot',
  nativeAutoCompaction: true,
  name: 'GitHub Copilot',
  company: 'GitHub',
  color: '#10b981',
  cli: 'copilot',
  npmPackage: '@github/copilot',
  headlessApprovals: false,
  autoApprovesAll: true, // no automatic review: Auto passes the same flag as Full Access (commandFor below)
  optional: true,
  icon: '<svg viewBox="0 0 16 16" fill="currentColor" class="agent-logo" focusable="false" aria-hidden="true"><path d="M7.998 15.035c-4.562 0-7.873-2.914-7.998-3.749V9.338c.085-.628.677-1.686 1.588-2.065.013-.07.024-.143.036-.218.029-.183.06-.384.126-.612-.201-.508-.254-1.084-.254-1.656 0-.87.128-1.769.693-2.484.579-.733 1.494-1.124 2.724-1.261 1.206-.134 2.262.034 2.944.765.05.053.096.108.139.165.044-.057.094-.112.143-.165.682-.731 1.738-.899 2.944-.765 1.23.137 2.145.528 2.724 1.261.566.715.693 1.614.693 2.484 0 .572-.053 1.148-.254 1.656.066.228.098.429.126.612.012.076.024.148.037.218.924.385 1.522 1.471 1.591 2.095v1.872c0 .766-3.351 3.795-8.002 3.795Zm0-1.485c2.28 0 4.584-1.11 5.002-1.433V7.862l-.023-.116c-.49.21-1.075.291-1.727.291-1.146 0-2.059-.327-2.71-.991A3.222 3.222 0 0 1 8 6.303a3.24 3.24 0 0 1-.544.743c-.65.664-1.563.991-2.71.991-.652 0-1.236-.081-1.727-.291l-.023.116v4.255c.419.323 2.722 1.433 5.002 1.433ZM6.762 2.83c-.193-.206-.637-.413-1.682-.297-1.019.113-1.479.404-1.713.7-.247.312-.369.789-.369 1.554 0 .793.129 1.171.308 1.371.162.181.519.379 1.442.379.853 0 1.339-.235 1.638-.54.315-.322.527-.827.617-1.553.117-.935-.037-1.395-.241-1.614Zm4.155-.297c-1.044-.116-1.488.091-1.681.297-.204.219-.359.679-.242 1.614.091.726.303 1.231.618 1.553.299.305.784.54 1.638.54.922 0 1.28-.198 1.442-.379.179-.2.308-.578.308-1.371 0-.765-.123-1.242-.37-1.554-.233-.296-.693-.587-1.713-.7Z"/><path d="M6.25 9.037a.75.75 0 0 1 .75.75v1.501a.75.75 0 0 1-1.5 0V9.787a.75.75 0 0 1 .75-.75Zm4.25.75v1.501a.75.75 0 0 1-1.5 0V9.787a.75.75 0 0 1 1.5 0Z"/></svg>',

  // The real CLI's own install places first: VS Code puts a `copilot` shim on PATH (/usr/bin/copilot -> code/bin/copilot-shim)
  // that only forwards to them, and answers "GitHub Copilot CLI was not found" (exit 127) until one exists.
  locate: ({ onPath, join, home, local, npmGlobal }) => [
    join(home, '.local', 'bin', 'copilot.exe'),
    join(local, 'Programs', 'copilot', 'copilot.exe'),
    join(npmGlobal, 'copilot.cmd'),
    ...onPath('copilot'),
  ],

  login: ['login'],
  logout: { command: '/logout' }, // interactive only: it clears the keychain token or the plain-text one in config.json
  // `copilot login` may show a device code or ask before it stores the token in plain text, so it runs in a terminal you can see.
  terminalLogin: true,
  watchSignIn: true,
  // Copilot has no `auth status` command and `--version` exits 0 while signed out. Its ACP `session/new` probe sends no
  // prompt (nothing is billed): signed-in accounts return `result.models`, while signed-out or invalid tokens omit `models`
  // or fail with an auth error, and offline/network failures return a connection error (`unknown`).
  authStatus: {
    args: ['--acp'],
    input: ACP_PROBE,
    timeoutMs: 15000,
    interpret: (result, { env, home }: Record<string, any> = {}) => {
      const stdout = String(result?.stdout || '');
      const stderr = String(result?.stderr || '');
      const probe = parseAcpProbe(stdout);
      if (probe.sessionId) removeProbeSession(probe.sessionId, env || { ...process.env, ...accountEnv('copilot') }, home);
      if (launchFailure(stderr) || (!probe.answered && launchFailure(stdout))) return 'broken';
      // VS Code's shim without the real CLI behind it. Run in a terminal, the shim offers to install it.
      if (/Copilot CLI was not found|no usable GitHub Copilot CLI/i.test(`${stderr}\n${stdout}`)) return 'missing';
      if (probe.answered) {
        if (probe.rpcError) {
          if (probe.errorCode === -32000 || probe.errorStatus === 401 || AUTH_ERROR_RE.test(probe.rpcError)) return 'signin';
          return 'unknown';
        }
        return probe.hasModels ? 'connected' : 'signin';
      }
      // Ignore JSON-RPC `initialize` lines (their `authMethods` description always mentions `copilot login`).
      const nonJsonStdout = stdout.split(/\r?\n/).filter((line) => {
        const trimmed = line.trim();
        if (!trimmed) return false;
        try { JSON.parse(trimmed); return false; } catch { return true; }
      }).join('\n');
      if (AUTH_ERROR_RE.test(`${stderr}\n${nonJsonStdout}`)) return 'signin';
      return 'unknown';
    },
  },
  installPosix: 'npm install -g @github/copilot@latest && copilot login',
  install: 'npm.cmd install -g @github/copilot@latest; if ($LASTEXITCODE -eq 0) { & "$env:APPDATA\\npm\\copilot.cmd" login }',

  // Only the account's own list counts: no built-in or hard-coded fallback. A failure throws, and Settings shows the reason.
  discoverModels: async ({ file, runCli }) => {
    if (!file) return null;
    const result = await runCli(file, ['--acp'], 30000, undefined, ACP_PROBE);
    const { models, sessionId, error } = parseAcpModels(result?.stdout);
    removeProbeSession(sessionId, { ...process.env, ...accountEnv('copilot') });
    if (models) return models;
    const detail = error || String(result?.stderr || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1)
      || (result?.ok ? 'the CLI did not answer the model request' : `the CLI exited with code ${result?.code ?? 'unknown'}`);
    throw new Error(`Could not discover Copilot models: ${detail}`);
  },

  // JSONL session events (`--output-format json`) instead of the text log, whose tool lines and replies are one stream.
  // Streaming off: each reply arrives once, as a whole `assistant.message`.
  commandFor({ command, fullPrompt, model, resume, permissionMode, cwd, promptReactions = false, clankerTools = promptReactions }) {
    const args = ['-p', fullPrompt, '--output-format', 'json', '--stream', 'off'];
    if (clankerTools) args.push('--additional-mcp-config', `@${reactionMcpConfigFile({ react: promptReactions })}`);
    if (model && model !== 'copilot') args.push('--model', model);
    if (resume) args.push('--resume', resume);
    if (permissionMode === 'fullAccess' || permissionMode === 'auto') args.push('--allow-all-tools');
    if (cwd) args.push('--add-dir', cwd);
    const skillDirs = [process.env.COPILOT_SKILLS_DIRS, skillsDir].filter(Boolean).join(',');
    return { command, args, input: '', env: { COPILOT_SKILLS_DIRS: skillDirs } };
  },

  normalizeEvent,
  usage,
  parseAcpModels,
  removeProbeSession,
};
