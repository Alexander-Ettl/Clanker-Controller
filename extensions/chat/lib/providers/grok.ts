'use strict';

// Grok Build CLI provider (`@xai-official/grok`).
// Runs non-interactive turns (`grok -p --output-format streaming-json`), checks sign-in
// (`grok models`), and discovers models. Event mapping: `normalizeEvent` below.

const { launchFailure } = require('./shared.ts');
const { stripVTControlCharacters } = require('node:util');

const text = (value) => (typeof value === 'string' ? value : '');

function formatLabel(model) {
  return String(model)
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => (/^(?:xai|ai)$/i.test(part) ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(' ');
}

const entry = (model, isDefault = false) => {
  const slug = String(model).replace(/[^a-z0-9.-]+/gi, '-');
  return {
    id: /^grok-/i.test(slug) ? slug : `grok-${slug}`,
    agent: 'grok',
    model: String(model),
    effort: null,
    label: formatLabel(model),
    isDefault: Boolean(isDefault),
  };
};

/** Parses `grok models` output ("Default model: ..." + "* grok-4.7 (default)" / "- grok-4.5"). */
function parseModels(stdout) {
  const raw = stripVTControlCharacters(String(stdout || ''));
  const defaultMatch = raw.match(/^\s*Default model:\s*([a-z0-9._:/-]+)\s*$/im);
  const defaultModel = defaultMatch ? defaultMatch[1].trim() : '';
  const seen = new Set();
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*[*•-]\s+([a-z0-9._:/-]+)(?:\s+\((default)\))?/i);
    if (!match) continue;
    const model = match[1].trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    entries.push(entry(model, Boolean(match[2]) || model === defaultModel));
  }
  if (!entries.length && defaultModel) entries.push(entry(defaultModel, true));
  if (entries.length && !entries.some((item) => item.isDefault)) entries[0].isDefault = true;
  return entries;
}

const TOOL_NAME_MAP = {
  run_terminal_command: 'bash',
  run_terminal_cmd: 'bash',
  shell: 'bash',
  bash: 'bash',
  read_file: 'read_file',
  hashline_read: 'read_file',
  read: 'read_file',
  search_replace: 'edit',
  hashline_edit: 'edit',
  strreplace: 'edit',
  write: 'edit',
  write_file: 'edit',
  edit_notebook: 'edit',
  editnotebook: 'edit',
  delete_file: 'edit',
  delete: 'edit',
  grep: 'grep',
  hashline_grep: 'grep',
  list_dir: 'list_dir',
  glob: 'glob',
  todo_write: 'update_plan',
  todowrite: 'update_plan',
  web_search: 'web_search',
  websearch: 'web_search',
  x_search: 'web_search',
  xsearch: 'web_search',
  web_fetch: 'web_fetch',
  webfetch: 'web_fetch',
  spawn_subagent: 'invoke_subagent',
  task: 'invoke_subagent',
  get_command_or_subagent_output: 'monitor',
  wait_tasks: 'monitor',
  await: 'monitor',
  monitor: 'monitor',
  kill_command_or_subagent: 'killshell',
  kill_task: 'killshell',
  image_gen: 'generate_image',
  image_edit: 'generate_image',
  generateimage: 'generate_image',
  ask_user_question: 'ask_question',
  askquestion: 'ask_question',
  enter_plan_mode: 'enterplanmode',
  exit_plan_mode: 'exitplanmode',
  scheduler_create: 'schedule',
  scheduler_delete: 'schedule',
  scheduler_list: 'schedule',
  search_tool: 'toolsearch',
  get_mcp_tools: 'toolsearch',
  getmcptools: 'toolsearch',
};

function firstFile(input, locations) {
  const fromInput = text(input?.target_file) || text(input?.file_path) || text(input?.filePath) || text(input?.path) || text(input?.notebook_path) || text(input?.directory);
  if (fromInput) return fromInput;
  if (Array.isArray(locations)) {
    for (const loc of locations) {
      const p = text(loc?.path);
      if (p) return p;
    }
  }
  return '';
}

function formatDiffFromBlocks(content, rawOutput, editDiff) {
  const blocks = Array.isArray(content) ? content : [];
  for (const block of blocks) {
    if (block?.type !== 'diff') continue;
    const details = Array.isArray(block._meta?.details) ? block._meta.details : [];
    if (details.length) {
      const parts = [];
      for (const item of details) {
        const before = text(item.context_before).replace(/\r\n/g, '\n').replace(/\n$/, '');
        const after = text(item.context_after).replace(/\r\n/g, '\n').replace(/\n$/, '');
        if (before) parts.push(...before.split('\n').map((l) => ` ${l}`));
        const chunk = editDiff({ old_string: text(item.old_string), new_string: text(item.new_string) });
        if (chunk) parts.push(chunk);
        if (after) parts.push(...after.split('\n').map((l) => ` ${l}`));
      }
      if (parts.length) return parts.join('\n');
    }
    const diff = editDiff({ old_string: text(block.oldText), new_string: text(block.newText) });
    if (diff) return diff;
  }
  const applied = rawOutput?.EditsApplied;
  if (applied && (typeof applied.old_string === 'string' || typeof applied.new_string === 'string')) {
    return editDiff({ old_string: text(applied.old_string), new_string: text(applied.new_string) });
  }
  return '';
}

function extractToolOutput(content, rawOutput) {
  const { extractInlineImages } = require('../stream-engine.ts');
  const blocks = Array.isArray(content) ? content : [];
  const innerBlocks = blocks.map((block) => (block?.type === 'content' && block.content && typeof block.content === 'object' ? block.content : block)).filter(Boolean);
  const images = extractInlineImages(innerBlocks);
  const textParts = [];
  for (const block of innerBlocks) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text) textParts.push(block.text);
    else if (block?.type === 'diff' && typeof block.path === 'string' && !textParts.length) {
      // Keep diff cards focused on the diff instead of duplicating text.
    }
  }
  let output = textParts.join('\n');
  if (!output && rawOutput && typeof rawOutput === 'object') {
    output = text(rawOutput.output_for_prompt)
      || text(rawOutput.FileContent?.raw_output)
      || text(rawOutput.FileContent?.content)
      || text(rawOutput.EditsApplied?.tool_output_for_prompt_concise)
      || text(rawOutput.EditsApplied?.tool_output_for_prompt)
      || text(rawOutput.error)
      || text(rawOutput.message)
      || text(rawOutput.output);
  } else if (!output && typeof rawOutput === 'string') {
    output = rawOutput;
  }
  return { output: stripVTControlCharacters(output), images };
}

function normalizeToolCall(raw) {
  const { toolTarget, editDiff, stepsLabel, stepsChecklist } = require('../stream-engine.ts');
  const input = raw.rawInput && typeof raw.rawInput === 'object' ? raw.rawInput : {};
  const rawName = text(raw.toolName) || text(raw.title) || 'tool';
  const key = rawName.toLowerCase();
  let name = TOOL_NAME_MAP[key] || rawName;
  if ((key === 'use_tool' || key === 'callmcptool') && text(input.tool_name || input.name)) {
    const server = text(input.server || input.server_name);
    const tool = text(input.tool_name || input.name);
    name = server ? `mcp__${server}__${tool}` : `mcp__grok__${tool}`;
  }
  const file = firstFile(input, raw.locations);
  const base = { type: 'tool_start', toolId: text(raw.toolCallId), agent: 'grok' };

  if (name === 'update_plan') {
    const todos = Array.isArray(input.todos) ? input.todos : Array.isArray(input.steps) ? input.steps : Array.isArray(input.items) ? input.items : null;
    const checklist = todos?.length ? stepsChecklist(todos) : '';
    return { ...base, name: 'update_plan', command: (todos?.length && stepsLabel(todos)) || text(raw.title) || 'Todo', file: '', diff: '', ...(checklist ? { checklist, output: checklist } : {}) };
  }

  if (name === 'edit') {
    const diff = editDiff({
      old_string: text(input.old_string ?? input.old_str),
      new_string: text(input.new_string ?? input.new_str ?? input.contents ?? input.content),
    }) || formatDiffFromBlocks(raw.content, null, editDiff);
    return { ...base, name: 'edit', command: file || text(raw.title), file, diff };
  }

  const command = name === 'bash'
    ? (text(input.command) || toolTarget(input) || text(raw.title))
    : name === 'web_search'
      ? (text(input.query) || text(input.search_term) || toolTarget(input) || text(raw.title))
      : name === 'web_fetch'
        ? (text(input.url) || toolTarget(input) || text(raw.title))
        : name === 'grep'
          ? (text(input.pattern) || text(input.query) || toolTarget(input) || file || text(raw.title))
          : (file || text(input.prompt) || text(input.description) || text(input.question) || toolTarget(input) || text(raw.title));
  const summary = text(input.description);
  return { ...base, name, command, file: name === 'read_file' || name === 'list_dir' ? file : '', diff: '', ...(summary && command !== summary ? { summary: summary.slice(0, 200) } : {}) };
}

function usage(raw) {
  if (!raw || (raw.type !== 'usage' && raw.type !== 'end') || !raw.usage || typeof raw.usage !== 'object') return null;
  const u = raw.usage;
  const n = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);
  const fresh = n(u.input_tokens ?? u.inputTokens);
  const cachedInput = n(u.cache_read_input_tokens ?? u.cacheReadTokens);
  const cacheWrite = n(u.cache_creation_input_tokens ?? u.cacheWriteTokens);
  const output = n(u.output_tokens ?? u.outputTokens);
  const input = fresh + cachedInput + cacheWrite;
  if (!(input + output)) return null;
  return {
    ...(raw.type === 'end' ? { final: true } : { id: text(raw.messageId) || null }),
    input,
    output,
    detail: { fresh, cachedInput, cacheWrite, output },
  };
}

/** One event of `grok -p --output-format streaming-json`; null for benign ignored events. */
function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  switch (raw.type) {
    case 'thought':
      return text(raw.data) ? { type: 'thought', text: raw.data, agent: 'grok' } : null;
    case 'text':
      return text(raw.data) ? { type: 'delta', text: raw.data, model: 'grok', agent: 'grok' } : null;
    case 'tool_call':
      return normalizeToolCall(raw);
    case 'tool_call_update': {
      const toolId = text(raw.toolCallId);
      const status = text(raw.status).toLowerCase();
      if (!toolId) return null;
      if (status === 'in_progress') {
        const { output } = extractToolOutput(raw.content, raw.rawOutput);
        return output ? { type: 'tool_progress', toolId, output: output.slice(-16000), agent: 'grok' } : null;
      }
      if (status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'error') {
        const { editDiff } = require('../stream-engine.ts');
        const { output, images } = extractToolOutput(raw.content, raw.rawOutput);
        const diff = formatDiffFromBlocks(raw.content, raw.rawOutput, editDiff);
        const file = firstFile(null, raw.locations)
          || text(Array.isArray(raw.content) ? raw.content.find((b) => b?.type === 'diff')?.path : '')
          || text(raw.rawOutput?.EditsApplied?.absolute_path);
        const exitCode = Number.isFinite(raw.rawOutput?.exit_code) ? raw.rawOutput.exit_code : 0;
        const failed = status !== 'completed' || exitCode !== 0 || Boolean(raw.rawOutput?.timed_out) || Boolean(raw.rawOutput?.is_error);
        return {
          type: 'tool_end',
          toolId,
          output,
          diff,
          ...(file ? { file } : {}),
          ...(images.length ? { images } : {}),
          error: failed,
          agent: 'grok',
        };
      }
      return null;
    }
    case 'plan': {
      const { stepsLabel, stepsChecklist } = require('../stream-engine.ts');
      const entries = Array.isArray(raw.entries) ? raw.entries : [];
      const checklist = stepsChecklist(entries);
      if (!checklist) return null;
      return {
        type: 'tool_start',
        toolId: 'grok-plan-current',
        name: 'update_plan',
        command: stepsLabel(entries) || 'Plan',
        output: checklist,
        checklist,
        done: true,
        update: true,
        agent: 'grok',
      };
    }
    case 'usage': {
      const u = raw.usage || {};
      const n = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
      const contextTokens = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) + n(u.output_tokens);
      return contextTokens > 0 ? { type: 'usage', agent: 'grok', contextTokens } : null;
    }
    case 'auto_compact_complete':
    case 'auto_compact_end':
      return { type: 'context_reset', kind: 'native', agent: 'grok' };
    case 'max_turns_reached':
      return { type: 'notice', text: 'Grok reached the maximum turn limit.', agent: 'grok' };
    case 'end': {
      const events = [];
      if (text(raw.sessionId)) events.push({ type: 'session', sessionId: text(raw.sessionId), agent: 'grok' });
      if (text(raw.error)) events.push({ type: 'delta', text: `Grok error: ${text(raw.error)}`, block: true, model: 'grok', agent: 'grok' });
      events.push({ type: 'turn_complete', agent: 'grok', ...(raw.total_cost_usd > 0 ? { costUsd: raw.total_cost_usd } : {}) });
      return events;
    }
    case 'error':
      return { type: 'delta', text: `Grok error: ${text(raw.message) || 'request failed'}`, block: true, model: 'grok', agent: 'grok' };
    case 'available_commands':
    case 'auto_compact_start':
      return null;
    default:
      return null;
  }
}

module.exports = {
  id: 'grok',
  nativeAutoCompaction: true,
  name: 'Grok',
  accountName: 'Grok Build',
  company: 'xAI',
  color: '#788496',
  cli: 'grok',
  npmPackage: '@xai-official/grok',
  headlessApprovals: false,
  autoApprovesAll: true, // no automatic review: Auto passes the same flag as Full Access (commandFor below)
  optional: true,
  icon: '<svg viewBox="0 0 34 33" fill="currentColor" class="agent-logo" focusable="false" aria-hidden="true"><path d="M13.2371 21.0407L24.3186 12.8506C24.8619 12.4491 25.6384 12.6057 25.8973 13.2294C27.2597 16.5185 26.651 20.4712 23.9403 23.1851C21.2297 25.8989 17.4581 26.4941 14.0108 25.1386L10.2449 26.8843C15.6463 30.5806 22.2053 29.6665 26.304 25.5601C29.5551 22.3051 30.562 17.8683 29.6205 13.8673L29.629 13.8758C28.2637 7.99809 29.9647 5.64871 33.449 0.844576C33.5314 0.730667 33.6139 0.616757 33.6964 0.5L29.1113 5.09055V5.07631L13.2343 21.0436" fill="currentColor"/><path d="M10.9503 23.0313C7.07343 19.3235 7.74185 13.5853 11.0498 10.2763C13.4959 7.82722 17.5036 6.82767 21.0021 8.2971L24.7595 6.55998C24.0826 6.07017 23.215 5.54334 22.2195 5.17313C17.7198 3.31926 12.3326 4.24192 8.67479 7.90126C5.15635 11.4239 4.0499 16.8403 5.94992 21.4622C7.36924 24.9165 5.04257 27.3598 2.69884 29.826C1.86829 30.7002 1.0349 31.5745 0.36364 32.5L10.9474 23.0341" fill="currentColor"/></svg>',

  locate: ({ onPath, join, home, local, npmGlobal }) => [
    join(home, '.grok', 'bin', 'grok.exe'),
    join(home, '.grok', 'bin', 'grok'),
    join(home, '.local', 'bin', 'grok.exe'),
    join(local, 'Programs', 'grok', 'grok.exe'),
    join(npmGlobal, 'grok.cmd'),
    ...onPath('grok'),
  ],

  login: ['login', '--oauth'],
  logout: { args: ['logout'] },
  terminalLogin: true,
  watchSignIn: true,
  authStatus: {
    args: ['models'],
    interpret: (result) => {
      const output = stripVTControlCharacters(`${result.stdout || ''}\n${result.stderr || ''}`);
      if (launchFailure(output)) return 'broken';
      if (/not authenticated|not logged in|please log in|authentication required|run.*grok login/i.test(output)) return 'signin';
      if (result.ok && /logged in|authenticated|available models:/i.test(output)) return 'connected';
      return result.ok ? 'ready' : 'signin';
    },
  },
  installPosix: 'npm install -g @xai-official/grok@latest && grok login --oauth',
  install: 'npm.cmd install -g @xai-official/grok@latest; if ($LASTEXITCODE -eq 0) { & "$env:APPDATA\\npm\\grok.cmd" login --oauth }',

  discoverModels: async ({ file, runCli }) => {
    if (!file) return null;
    const result = await runCli(file, ['models'], 15000);
    const models = parseModels(result?.stdout);
    if (models.length) return models;
    const detail = String(result?.stderr || result?.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1)
      || (result?.ok ? 'the CLI returned no models' : `the CLI exited with code ${result?.code ?? 'unknown'}`);
    throw new Error(`Could not discover Grok models: ${detail}`);
  },

  // Prompt goes over stdin (`-p` with no positional text), avoiding shell quoting issues and
  // command-name collisions (e.g. a prompt starting with "update").
  commandFor({ command, fullPrompt, model, effort, resume, permissionMode, cwd, choice }) {
    const args = ['-p', '--output-format', 'streaming-json', '--no-auto-update'];
    if (model && model !== 'grok') args.push('-m', model);
    if (effort) args.push('--reasoning-effort', effort);
    if (resume) args.push('--resume', resume);
    if (cwd) args.push('--cwd', cwd);
    if (choice?.planMode) args.push('--permission-mode', 'plan');
    else if (permissionMode === 'fullAccess' || permissionMode === 'auto') args.push('--always-approve');
    else if (permissionMode === 'ask') args.push('--permission-mode', 'acceptEdits');
    return { command, args, input: `${fullPrompt}\n` };
  },

  normalizeEvent,
  usage,
  parseModels,
};
