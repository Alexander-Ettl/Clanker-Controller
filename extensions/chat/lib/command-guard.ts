'use strict';

const STANDALONE_ENTRY_FILE = __filename;
/**
 * Applies the project's PreToolUse rules (`.clanker/hooks.json`) to what an agent does.
 *
 * Claude Code asks this file before every tool call, in every permission mode including Full Access: `claudeGuardFile`
 * writes a settings file with a PreToolUse hook that starts this script, and the engines pass it as `--settings`. The
 * script answers with exit code 2 to refuse; it also refuses when the rules cannot be read, and Claude refuses by itself
 * when the script cannot be started (`onFailure`).
 *
 * The other CLIs offer no such question to a program that starts them, so `TurnGuard` does what is left: it refuses a
 * matching command on its permission card, and stops the turn when one starts without asking.
 */
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { loadHooks, evaluateHooks, checkHooks, hooksFilePath, brokenHooksMessage } = require('./lifecycle-hooks.ts') as {
  loadHooks: (dir?: string) => { hooks: GuardRule[]; error: string };
  evaluateHooks: (hooks: GuardRule[], options: Record<string, unknown>) => { blocked: boolean; reason: string };
  checkHooks: (dir: string, options: Record<string, unknown>) => { blocked: boolean; reason: string };
  hooksFilePath: (dir?: string) => string;
  brokenHooksMessage: (error: string) => string;
};

interface GuardRule { enabled: boolean; event: string; action: string; [key: string]: unknown }
interface GuardEvent { type?: string; toolId?: string; agent?: string; name?: string; tool?: string; kind?: string; title?: string; command?: string; file?: string; error?: unknown; [key: string]: unknown }

const EVENT = 'PreToolUse';
const HOOK_TIMEOUT_S = 60;
const SHELL_TOOL = /bash|shell|command|terminal|exec|monitor/i;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What a rule's pattern is tested against: the command, else the file or address, else the tool's name. */
function toolSubject(toolName: unknown, input: Record<string, unknown> = {}): string {
  return text(input.command) || text(input.file_path) || text(input.notebook_path) || text(input.path) || text(input.url) || text(toolName);
}

/** `null` when the project has no enabled PreToolUse rule, else the rules, or why they cannot be used. */
function guardRules(workspaceDir?: string): { hooks: GuardRule[]; error: string } | null {
  if (!workspaceDir) return null;
  const { hooks, error } = loadHooks(workspaceDir);
  if (error) return { hooks: [], error };
  return hooks.some((hook) => hook.enabled && hook.event === EVENT) ? { hooks, error: '' } : null;
}

/**
 * The Claude settings file that turns the guard on, or '' when the project has no rules for it.
 * Named by content, beside the OS temp files, and rewritten when a cleanup removed it.
 */
function claudeGuardFile(workspaceDir?: string, { trusted = false, dir = os.tmpdir(), execPath = process.execPath, script = STANDALONE_ENTRY_FILE, platform = process.platform }: { trusted?: boolean; dir?: string; execPath?: string; script?: string; platform?: string } = {}): string {
  if (!guardRules(workspaceDir)) return '';
  // base64url: a folder name may hold characters cmd.exe would act on.
  const scriptArgs = [script, '--dir', Buffer.from(path.resolve(String(workspaceDir))).toString('base64url'), ...(trusted ? ['--trusted'] : [])];
  // The editor's own binary is Node only with this variable, and Claude's hook entry cannot set one. Set in Claude's own
  // environment it would reach every program the agent starts.
  const run = platform === 'win32'
    ? { command: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), args: ['/d', '/c', 'call', writeShared(dir, 'clanker-command-guard', 'cmd', '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~1" "%~2" %3 %4 %5\r\nexit /b %errorlevel%\r\n'), execPath, ...scriptArgs] }
    : { command: '/usr/bin/env', args: ['ELECTRON_RUN_AS_NODE=1', execPath, ...scriptArgs] };
  return writeShared(dir, 'clanker-command-guard', 'json', JSON.stringify({
    hooks: { [EVENT]: [{ matcher: '*', hooks: [{ type: 'command', ...run, timeout: HOOK_TIMEOUT_S, onFailure: 'block' }] }] },
  }));
}

function writeShared(dir: string, name: string, extension: string, body: string): string {
  const file = path.join(dir, `${name}-${createHash('sha1').update(body).digest('hex').slice(0, 10)}.${extension}`);
  try { if (fs.readFileSync(file, 'utf8') === body) return file; } catch { /* missing: write it */ }
  // Swap it in whole: another window or a starting agent may be reading the same path.
  const part = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(part, body, 'utf8');
  fs.renameSync(part, file);
  return file;
}

/** Claude settings files that switch every hook off, the guard's included. The user's choice stays; the chat says what it means. */
function claudeHooksDisabledIn(workspaceDir?: string, { home = os.homedir(), env = process.env }: { home?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const files = [path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json')];
  if (workspaceDir) files.push(path.join(workspaceDir, '.claude', 'settings.json'), path.join(workspaceDir, '.claude', 'settings.local.json'));
  return files.find((file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).disableAllHooks === true; } catch { return false; }
  }) || '';
}

/** Watches one turn's events. `run` rules are left to Claude's own check: here the command is already on its way. */
class TurnGuard {
  rules: { hooks: GuardRule[]; error: string } | null;
  blocked = new Map<string, string>();

  constructor(workspaceDir?: string) { this.rules = guardRules(workspaceDir); }

  /** What to tell the user before an agent works under these rules, or '' when every call is checked first. */
  static notice(agentName: string, isClaude: boolean, workspaceDir?: string): string {
    if (!isClaude) return `Your PreToolUse rules: ${agentName} cannot be checked before every command. A matching command is refused on its permission card; one that starts without asking stops the turn, but may already have done something. Choose Ask to see each card, or use Claude, which is checked first in every mode.`;
    const file = claudeHooksDisabledIn(workspaceDir);
    return file ? `Your PreToolUse rules cannot be checked before each command: Claude's hooks are switched off in ${file} ("disableAllHooks"). A matching command stops the turn, but may already have run.` : '';
  }

  reason(subject: string): string {
    if (!this.rules || !subject) return '';
    if (this.rules.error) return brokenHooksMessage(this.rules.error);
    const verdict = evaluateHooks(this.rules.hooks, { event: EVENT, subject });
    return verdict.blocked ? verdict.reason : '';
  }

  /** `refuse`: answer the permission card with no. `stop`: the call went ahead, end the turn. */
  check(event: GuardEvent): { action: 'refuse' | 'stop'; reason: string; subject: string } | null {
    if (!this.rules) return null;
    if (event.type === 'approval_required') {
      const subject = toolSubject(event.tool, { command: event.command, path: event.file });
      const reason = this.reason(subject);
      return reason ? { action: 'refuse', reason, subject } : null;
    }
    if (event.type === 'tool_start') {
      const isShell = event.kind === 'execute' || SHELL_TOOL.test(text(event.name) || text(event.title));
      // Other tools show what they look for or read as `command`, which is no command.
      const subject = isShell ? text(event.command) : toolSubject(event.name, { path: event.file });
      const reason = this.reason(subject);
      if (!reason) return null;
      // Claude announces a call before it asks the guard: only a call that went through is a problem.
      if (event.agent === 'claude' && !event.done) { if (event.toolId) this.blocked.set(event.toolId, subject); return null; }
      return { action: 'stop', reason, subject };
    }
    if (event.type === 'tool_end' && event.toolId && this.blocked.has(event.toolId)) {
      const subject = this.blocked.get(event.toolId) || '';
      this.blocked.delete(event.toolId);
      return event.error ? null : { action: 'stop', reason: this.reason(subject), subject };
    }
    return null;
  }
}

/** Reads Claude's question on stdin and answers with the exit code: 0 goes on to Claude's own permission rules, 2 refuses. */
async function main(argv: string[], input: AsyncIterable<unknown> = process.stdin): Promise<{ code: number; reason: string }> {
  try {
    const dir = Buffer.from(String(argv[argv.indexOf('--dir') + 1] || ''), 'base64url').toString('utf8');
    let body = '';
    for await (const chunk of input) body += String(chunk);
    const call = JSON.parse(body);
    // Claude was told to ask because this file had rules. Gone in mid-turn, it may have been removed to get past them.
    if (!dir || !fs.existsSync(hooksFilePath(dir))) return { code: 2, reason: 'The project\'s safety rules (.clanker/hooks.json) disappeared during this turn, so nothing more is run in it. Send a new message to go on without them.' };
    const verdict = checkHooks(dir, { event: EVENT, subject: toolSubject(call.tool_name, call.tool_input || {}), allowCommands: argv.includes('--trusted') });
    return verdict.blocked ? { code: 2, reason: verdict.reason } : { code: 0, reason: '' };
  } catch (error: any) {
    return { code: 2, reason: `The project's safety rules could not be checked (${error?.message || error}), so this was not run.` };
  }
}

if (require.main === module || require.main?.filename === __filename) {
  void main(process.argv.slice(2)).then(({ code, reason }) => { if (reason) process.stderr.write(`${reason}\n`); process.exitCode = code; });
}

module.exports = { TurnGuard, claudeGuardFile, claudeHooksDisabledIn, guardRules, toolSubject, main };
