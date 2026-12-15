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
  optional: true,
  icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" class="agent-logo" aria-hidden="true" focusable="false"><path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"/></svg>',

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
