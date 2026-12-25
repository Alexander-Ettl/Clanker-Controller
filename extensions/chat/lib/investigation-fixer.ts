'use strict';

// Unattended editors and readers for the loop. Each runs with its working folder set to the loop's private copy of the
// project, never the real checkout. Editing: Claude may only edit files (no shell, so no permission prompt can stall it),
// Codex runs in its workspace-write sandbox with approvals off, Gemini (Antigravity) in accept-edits mode inside its
// sandbox. Reading ("analyst"): no tools at all, or a read-only sandbox, so a reader cannot change anything.

const fs = require('node:fs');
const path = require('node:path');
const { locate } = require('./binary-locator.ts');
const { cliTelemetry } = require('./cli-telemetry.ts');
const { accountEnv } = require('./gemini-accounts.ts');
const { processOutput, usageTotal, extractJson, cliHelp } = require('./investigation-runner.ts');
const { shimmed } = require('./loop-exec.ts');

function withShim(agent, found, args, input, extraEnv = null) {
  const telemetry = cliTelemetry(agent);
  const spec = shimmed(found, [...telemetry.args, ...args]);
  return { ...spec, env: { ...spec.env, ...telemetry.env, ...accountEnv(agent), ...(extraEnv || {}) }, input };
}

// Claude takes the level as a flag and Codex as a config key; Antigravity has it in the model id.
const claudeModel = (model, effort) => [...(model && model !== 'claude' ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
const codexModel = (model, effort) => [...(model ? ['-m', model] : []), ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : [])];

function copilotTask(found, { cwd, model, prompt, env }, edit) {
  const { commandFor } = require('./providers/copilot.ts');
  const { args, input } = commandFor({ fullPrompt: prompt, model, cwd });
  const tools = edit ? 'view,glob,grep,edit,create,apply_patch' : 'view,glob,grep,web_fetch,web_search';
  return withShim('copilot', found, [...args, '--no-ask-user', '--disable-builtin-mcps', `--available-tools=${tools}`,
    ...(edit ? ['--allow-tool=read,write'] : ['--allow-tool=read', '--deny-tool=write,shell', '--allow-all-urls'])], input, env);
}

function grokTask(found, { cwd, model, effort, prompt, env }, edit) {
  const { commandFor } = require('./providers/grok.ts');
  const { args, input } = commandFor({ fullPrompt: prompt, model, effort, cwd, permissionMode: 'fullAccess' });
  const tools = edit ? 'read_file,list_dir,grep,search_replace,write' : 'read_file,list_dir,grep,web_search,web_fetch';
  return withShim('grok', found, [...args, '--tools', tools, '--no-subagents'], input, env);
}

function fixerSpec(agent, { model, effort, cwd, prompt, env }: Record<string, any>) {
  const found = locate(agent).path;
  if (!found) throw new Error(`The ${agent} CLI is not installed.`);
  if (agent === 'copilot') return copilotTask(found, { cwd, model, prompt, env }, true);
  if (agent === 'grok') return grokTask(found, { cwd, model, effort, prompt, env }, true);
  let args, input = `${prompt}\n`;
  if (agent === 'claude') {
    args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--no-session-persistence', ...claudeModel(model, effort)];
  } else if (agent === 'codex') {
    args = ['exec', '--json', '--sandbox', 'workspace-write', '-c', 'approval_policy="never"', '--skip-git-repo-check', '-C', cwd, ...codexModel(model, effort), '-'];
  } else if (agent === 'gemini') {
    // Antigravity edits in accept-edits mode; its sandbox restricts the terminal. Chosen only when the user picks Gemini as editor.
    args = ['--model', model, '--mode', 'accept-edits', '--sandbox', '--disable-slash-commands', '--add-dir', cwd, '--input-format', 'stream-json', '--output-format', 'stream-json'];
    const limits = 'Terminal commands are unavailable in this run: do not call run_command (no ls, find, grep, git or Python). Use the file-reading, searching and editing tools, with exact paths. If a task names files by a pattern such as *.png, take the matching paths from the list below.';
    input = `${JSON.stringify({ event: 'user', message: { content: `${limits}\n\n${projectListing(cwd)}\n\n${prompt}` } })}\n`;
  } else throw new Error(`No unattended editor recipe for ${agent}.`);
  return withShim(agent, found, args, input, env);
}

/** A reader: same CLIs, no edit rights and no tools. The task goes in the prompt; the reply must be one JSON object. */
function readerSpec(agent, { model, cwd, prompt, env }: Record<string, any>) {
  const found = locate(agent).path;
  if (!found) throw new Error(`The ${agent} CLI is not installed.`);
  let args;
  if (agent === 'claude') {
    // --safe-mode keeps the user's hooks (completion chimes) and CLAUDE.md out of ten parallel readers, when this CLI has it.
    let safe = [];
    try { if (cliHelp(found).includes('--safe-mode')) safe = ['--safe-mode']; } catch { /* older CLI */ }
    args = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '', '--permission-mode', 'plan', '--no-session-persistence', ...safe, ...(model && model !== 'claude' ? ['--model', model] : [])];
  } else if (agent === 'codex') {
    args = ['exec', '--json', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '--skip-git-repo-check', '--ephemeral', '-C', cwd, ...(model ? ['-m', model] : []), '-'];
  } else throw new Error(`No reader recipe for ${agent}.`);
  return withShim(agent, found, args, `${prompt}\n`, env);
}

/**
 * A researcher: reads files and the web, cannot edit or run commands. Claude is limited to read and web tools (anything else
 * is denied, not asked), Codex runs in its read-only sandbox with live web search, Antigravity in plan mode inside its sandbox.
 * The answer is plain text (the caller saves it), unlike a reader, which must return one JSON object.
 */
function researchSpec(agent, { model, effort, cwd, prompt, env }: Record<string, any>) {
  const found = locate(agent).path;
  if (!found) throw new Error(`The ${agent} CLI is not installed.`);
  if (agent === 'copilot') return copilotTask(found, { cwd, model, prompt, env }, false);
  if (agent === 'grok') return grokTask(found, { cwd, model, effort, prompt, env }, false);
  let args, input = `${prompt}\n`;
  if (agent === 'claude') {
    let safe = []; // keeps the user's hooks (completion chimes), CLAUDE.md and MCP servers out of a delegated run, when this CLI has it
    try { if (cliHelp(found).includes('--safe-mode')) safe = ['--safe-mode']; } catch { /* older CLI */ }
    args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk', '--allowedTools', 'WebSearch,WebFetch,Read,Glob,Grep', '--no-session-persistence', ...safe, ...claudeModel(model, effort)];
  } else if (agent === 'codex') {
    args = ['exec', '--json', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'web_search="live"', '--skip-git-repo-check', '--ephemeral', '-C', cwd, ...codexModel(model, effort), '-'];
  } else if (agent === 'gemini') {
    args = ['--model', model, '--mode', 'plan', '--sandbox', '--disable-slash-commands', '--add-dir', cwd, '--input-format', 'stream-json', '--output-format', 'stream-json'];
    // agy ends a noninteractive turn on a denied command, sometimes reporting SUCCESS with an empty response.
    const readOnly = 'This is a read-only research run. Only files inside the project folder can be read; reading anything outside it is denied. Terminal commands are unavailable: do not call run_command, command_status or send_command_input (including curl, PowerShell, Python or shell commands). Use the available file-reading tools for files, search_web for searches, and a read-only URL/browser tool for original pages if one is declared in your toolset. Do not assume a URL-reading tool is available. If a source cannot be opened with the available read tools, mark it [BLOCKED] and continue. Never attempt a denied action again or work around its denial. Always return your findings in a final text reply; do not write a result file yourself.';
    input = `${JSON.stringify({ event: 'user', message: { content: `${readOnly}\n\n${projectListing(cwd)}\n\n${prompt}` } })}\n`;
  } else throw new Error(`No research recipe for ${agent}.`);
  return withShim(agent, found, args, input, env);
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'target', '.gradle', '.cache', '_work']);
/** The project's files, nearest first. Antigravity has no tool to list a folder without the terminal, so the prompt carries the list. */
function projectListing(cwd, limit = 400) {
  const root = path.resolve(cwd), lines: string[] = [];
  let queue = [''], more = 0;
  while (queue.length && lines.length < limit) {
    const next: string[] = [];
    for (const dir of queue) {
      let entries; try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { continue; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) next.push(rel); }
        else if (/^\.env/.test(entry.name)) continue;
        else if (lines.length < limit) lines.push(rel);
        else more += 1;
      }
    }
    queue = next;
  }
  const cut = more || queue.length ? `\n(the list stops here${queue.length ? `; folders not listed: ${queue.slice(0, 40).join(', ')}` : ''})` : '';
  return `Files in ${root} (you cannot list folders yourself):\n${lines.join('\n') || '(none)'}${cut}`;
}

/** Counts one tool call and keeps what it was, so a waiting caller sees work before there is any text. */
function noteStep(state, name, target: unknown = '') {
  state.steps = (state.steps || 0) + 1;
  state.activity = `${name || 'tool'}${target ? ` ${String(target).replace(/\s+/g, ' ').slice(0, 120)}` : ''}`;
}
const toolTarget = (input) => input && (input.file_path || input.path || input.Path || input.TargetFile || input.AbsolutePath || input.command || input.CommandLine || input.query || input.pattern || input.url || input.Url || input.toolSummary || '');

function parseLine(line, state, agent) {
  let raw; try { raw = JSON.parse(line); } catch { return; }
  if (!raw || typeof raw !== 'object') return;
  if (agent === 'copilot') {
    const { normalizeEvent, usage } = require('./providers/copilot.ts');
    if (raw.agentId || raw.data?.parentToolCallId) return;
    if (raw.type === 'session.error') {
      state.providerError = normalizeEvent(raw)?.text;
      state.errored = true;
    } else if (raw.type === 'result' && raw.exitCode) {
      state.errored = true;
    } else if (raw.type === 'assistant.message') {
      const answer = normalizeEvent(raw)?.text;
      if (answer) {
        state.partial = state.partial ? `${state.partial}\n\n${answer}` : answer;
        if (!raw.data.toolRequests?.length) state.reply = answer;
        state.errored = false;
        state.providerError = null;
      }
    }
    const counts = usage(raw);
    if (counts) state.tokens = (state.tokens || 0) + counts.input + counts.output;
    return;
  }
  if (agent === 'grok') {
    const { usage } = require('./providers/grok.ts');
    if (raw.type === 'error') {
      state.providerError = typeof raw.message === 'string' ? raw.message : 'Grok request failed';
      state.errored = true;
    } else if (raw.type === 'text' && typeof raw.data === 'string') {
      state.partial = (state.partial || '') + raw.data;
    } else if (raw.type === 'end') {
      if (raw.error) { state.providerError = String(raw.error); state.errored = true; }
      else { state.reply = state.partial || ''; state.errored = false; state.providerError = null; }
    }
    const counts = usage(raw);
    if (counts) state.tokens = counts.final ? counts.input + counts.output : (state.tokens || 0) + counts.input + counts.output;
    return;
  }
  if (raw.type === 'result') { if (typeof raw.result === 'string') state.reply = raw.result; if (raw.is_error) state.errored = true; state.tokens = usageTotal(raw.usage) ?? state.tokens; } // claude
  else if (raw.type === 'assistant' && !raw.parent_tool_use_id) { // claude, mid-run: the text so far, kept in case the run dies before its result
    const text = (raw.message?.content || []).filter((part) => part?.type === 'text').map((part) => part.text).join('');
    if (text.trim()) state.partial = text;
    for (const part of raw.message?.content || []) if (part?.type === 'tool_use') noteStep(state, part.name, toolTarget(part.input));
  }
  else if (raw.type === 'item.started' && raw.item?.type && !/message|reasoning/.test(raw.item.type)) noteStep(state, raw.item.type.replace(/_/g, ' '), toolTarget(raw.item)); // codex
  else if (raw.type === 'item.completed' && raw.item?.type === 'agent_message' && typeof raw.item.text === 'string') { state.reply = raw.item.text; state.partial = raw.item.text; } // codex
  else if (raw.type === 'turn.completed') state.tokens = usageTotal(raw.usage) ?? state.tokens;
  else if (raw.event === 'step_update') { // antigravity, mid-run
    const step = raw.step_update || {};
    if (step.state === 'ACTIVE' && (step.step_type === 'tool' || step.step_type === 'subagent')) noteStep(state, step.tool_name, toolTarget(step.tool_info?.parameters));
    if (typeof step.text_delta === 'string' && step.text_delta) {
      const newStep = state.partial && state.textStep !== step.step_index;
      state.partial = `${state.partial || ''}${newStep ? '\n\n' : ''}${step.text_delta}`;
      state.textStep = step.step_index;
    }
  }
  else if (raw.event === 'result') { // antigravity
    state.providerResult = { status: raw.result?.status || 'unknown', conversationId: raw.result?.conversation_id || null, deniedActions: raw.result?.denied_actions || [] };
    if (raw.result?.status === 'ERROR') state.errored = true;
    state.reply = raw.result?.response || state.reply; state.tokens = usageTotal(raw.result?.usage || raw.usage) ?? state.tokens;
  }
}

// agy 1.6 ends a noninteractive turn as soon as one tool call is denied (a read outside --add-dir, a terminal command in
// plan mode) and reports SUCCESS with an empty response. The conversation itself is intact, so resume it and ask for the
// answer instead of failing the whole task. Two resumes cover a model that tries one more denied path before answering.
const MAX_DENIAL_RESUMES = 2;

function denialResumeSpec(spec, providerResult, cwd) {
  const id = providerResult?.conversationId;
  const denied = (providerResult?.deniedActions || []).map(action => action.display_name || action.action).filter(Boolean);
  if (!id || !denied.length) return null;
  const args = [...spec.args];
  const at = args.indexOf('--conversation');
  if (at >= 0) args.splice(at, 2);
  const note = `Your last turn stopped because these actions were denied: ${denied.join(', ')}. Denials are final in this run: do not call them again or work around them. Only files inside ${cwd || 'the project folder'} can be read, and terminal commands are unavailable. Continue with the tools that work and finish with your complete final answer as text; mark anything you could not open as [BLOCKED].`;
  return { ...spec, args: [...args, '--conversation', id], input: `${JSON.stringify({ event: 'user', message: { content: note } })}\n` };
}

/** Rejections carry `state` (what the CLI had said so far) and `stderr`, so a caller can still save the partial answer. */
async function runSpec(spec, agent, options: Record<string, any>) {
  let state = await runSpecOnce(spec, agent, options);
  for (let resumes = 0; agent === 'gemini' && !state.reply.trim() && resumes < MAX_DENIAL_RESUMES; resumes++) {
    const resume = denialResumeSpec(spec, state.providerResult, options.cwd);
    if (!resume) break;
    const tokens = state.tokens;
    state = await runSpecOnce(resume, agent, options);
    if (tokens != null) state.tokens = (state.tokens ?? 0) + tokens;
  }
  if (agent === 'gemini' && !state.reply.trim()) {
    const info = state.providerResult;
    const denied = info?.deniedActions.map(action => action.display_name || action.action).join(', ');
    throw Object.assign(new Error(`gemini returned no final answer (provider status: ${info?.status || 'no result event'}${denied ? `; denied actions: ${denied}` : ''}). See log.jsonl${info?.conversationId ? `; conversation ${info.conversationId}` : ''}.`), { state, stderr: state.stderr });
  }
  return state;
}

async function runSpecOnce(spec, agent, { cwd, signal, timeoutMs, idleMs, logFile, onActivity, onStatus, onSpawn, onProgress }: Record<string, any>) {
  const state: Record<string, any> = { reply: '', partial: '', tokens: null, errored: false };
  let result;
  try {
    result = await processOutput(spec.command, spec.args, { cwd, signal, timeoutMs, idleMs, onActivity, onSpawn, env: spec.env, input: spec.input, maxBytes: 8 * 1024 * 1024,
      onLine: line => {
        if (logFile) try { fs.appendFileSync(logFile, line.slice(0, 100000) + '\n'); } catch { /* the log is a diagnostic aid only */ }
        parseLine(line, state, agent);
        if (state.reply) onStatus?.('running');
        onProgress?.(state);
      } });
  } catch (error) { throw Object.assign(error, { state }); }
  if (result.code !== 0 || state.errored) {
    const detail = state.providerError || result.stderr?.trim().split(/\r?\n/).pop();
    throw Object.assign(new Error(`${agent} did not finish${detail ? `: ${detail.slice(0, 200)}` : '.'}`), { state, stderr: result.stderr });
  }
  Object.defineProperty(state, 'stderr', { value: result.stderr, enumerable: false }); // for the no-answer error, kept out of saved progress
  return state;
}

/** Runs one fix to completion. Resolves `{reply, tokens}` (tokens null when the CLI reports none); rejects on failure, timeout or abort. */
async function runFixer({ agent, model, cwd, prompt, signal, timeoutMs, idleMs = 0, logFile, onActivity, onSpawn }) {
  const state = await runSpec(fixerSpec(agent, { model, cwd, prompt }), agent, { cwd, signal, timeoutMs, idleMs, logFile, onActivity, onSpawn });
  return { reply: state.reply, tokens: state.tokens };
}

/** Runs a read-only reader (Claude or Codex) and parses its last message as one JSON object. */
async function runReader({ agent, model, cwd, prompt, signal, timeoutMs, idleMs = 0, logFile, onActivity, onStatus, onSpawn }) {
  const state = await runSpec(readerSpec(agent, { model, cwd, prompt }), agent, { cwd, signal, timeoutMs, idleMs, logFile, onActivity, onStatus, onSpawn });
  if (!state.reply) throw new Error(`${agent} returned no report.`);
  return { report: extractJson(state.reply), tokens: state.tokens };
}

module.exports = { projectListing, runFixer, runReader, runSpec, fixerSpec, readerSpec, researchSpec, parseLine, denialResumeSpec };
