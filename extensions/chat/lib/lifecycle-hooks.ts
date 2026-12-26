'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { execFile, execFileSync } = require('node:child_process') as typeof import('node:child_process');

interface LifecycleHook {
  id: string;
  name: string;
  event: string;
  matcher: string;
  action: 'run' | 'block';
  command?: string;
  message?: string;
  enabled: boolean;
  source?: string;
  file?: string;
}

interface HookOutput {
  hook: string;
  ok: boolean;
  output: string;
}

interface LoadHooksOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
}

interface EvaluateHooksOptions {
  event?: string;
  subject?: string;
  cwd?: string;
  allowCommands?: boolean;
}

interface EvaluateHooksResult {
  blocked: boolean;
  hook?: string;
  reason: string;
  outputs: HookOutput[];
}

interface LoadedHooks {
  hooks: LifecycleHook[];
  claudeHooks: LifecycleHook[];
  file: string;
  /** Why the rules cannot be used; empty when the file is fine or does not exist. Nothing may run past a file that says something nobody can read. */
  error: string;
  /** Rules that are valid but never run. */
  warnings: string[];
}

const EVENTS = ['PrePrompt', 'PreToolUse', 'PostToolUse', 'PostTurn'];
/** Events nothing dispatches. They stay loadable so an existing file keeps working, and are named in `warnings`. */
const UNDISPATCHED_EVENTS = ['PostToolUse'];
const HOOK_TIMEOUT_MS = 15000;

// The shell guard reads one command line: `ARGS` stays inside one simple command and is bounded, so a long heredoc cannot stall it.
const ARGS = '[^;&|\\n]{0,300}';
const END = '["\']?(?=$|[\\s;&|"\'`)])';
const HOME_DIRS = '(?:~|\\$home|\\$\\{home\\}|\\$env:userprofile|%userprofile%)[\\\\/]*\\*?';
const SYSTEM_DIRS = '/+(?:\\.|\\*|(?:[a-z]|bin|boot|dev|etc|home|lib\\d*|media|mnt|opt|proc|root|sbin|srv|sys|usr|var|users|library|system|applications|(?:home|users)/[^/\\s"\']+)/*\\*?)?';
const WINDOWS_DIRS = '[a-z]:(?:[\\\\/]+(?:windows|users|program files(?: \\(x86\\))?|users[\\\\/]+[^\\\\/\\s"\']+)?[\\\\/]*\\*?)?';
const TARGETS = `["\']?(?:${HOME_DIRS}|${SYSTEM_DIRS}|${WINDOWS_DIRS})${END}`;
const WINDOWS_TARGETS = `["\']?(?:${HOME_DIRS}|${WINDOWS_DIRS})${END}`; // `/s` and `/q` are switches there, not folders
const DESTRUCTIVE_SHELL = [
  `\\brm\\s(?=${ARGS}(?:(?<=\\s)-[a-z]*r[a-z]*|--recursive)(?![\\w-]))${ARGS}(?<=\\s)${TARGETS}`,
  `\\brm\\s${ARGS}--no-preserve-root\\b`,
  `\\b(?:remove-item|ri|rd|rmdir|del|erase)\\s(?=${ARGS}(?:(?<=\\s)-r[a-z]*|/s)(?![\\w-]))${ARGS}(?<=\\s)${WINDOWS_TARGETS}`,
  `\\bgit\\s${ARGS}\\bpush\\s${ARGS}(?<=\\s)(?:--force(?![\\w-])|-[a-z]*f[a-z]*(?![\\w-])|\\+[^\\s-])`,
  `\\bgit\\s${ARGS}\\breset\\s(?=${ARGS}--hard\\b)${ARGS}(?<=\\s)(?:origin|upstream)\\b`,
].join('|');
/** What the preset stored before it was ever run: it blocked every absolute path and missed `rm -fr /` and `git push -f`. */
const OLD_DESTRUCTIVE_SHELL = '(?:rm\\s+-rf\\s+/|git\\s+push\\s+--force|git\\s+reset\\s+--hard\\s+origin)';

const PRESETS: readonly LifecycleHook[] = Object.freeze([
  {
    id: 'secret-guard',
    name: 'Secret guard',
    event: 'PrePrompt',
    matcher: '(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|sk-[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)',
    action: 'block',
    message: 'Blocked by Secret guard hook: prompt appears to contain a credential or private key.',
    enabled: true,
  },
  {
    id: 'destructive-shell-guard',
    name: 'Destructive shell guard',
    event: 'PreToolUse',
    matcher: DESTRUCTIVE_SHELL,
    action: 'block',
    message: 'Blocked by Destructive shell guard hook: this would delete a system or home folder, force-push, or throw away local work.',
    enabled: true,
  },
  {
    id: 'post-turn-check',
    name: 'Post-turn syntax check',
    event: 'PostTurn',
    matcher: '.*',
    action: 'run',
    command: 'npm run check',
    enabled: true,
  },
]);

function hooksFilePath(workspaceDir?: string): string {
  return workspaceDir ? path.join(workspaceDir, '.clanker', 'hooks.json') : '';
}

function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

/** A missing file means no rules. Every other failure is an `error`: a rule nobody can read must not count as no rule. */
function readHooksFile(file: string): { entries: any[]; error: string } {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (error: any) {
    return { entries: [], error: error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? '' : `it cannot be read (${error?.code || error?.message})` };
  }
  let raw: any;
  try { raw = JSON.parse(text); } catch (error: any) { return { entries: [], error: `it is not valid JSON (${String(error?.message || error).split('\n')[0]})` }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { entries: [], error: 'it must be an object with a "hooks" list' };
  if (raw.hooks !== undefined && !Array.isArray(raw.hooks)) return { entries: [], error: '"hooks" must be a list' };
  return { entries: raw.hooks || [], error: '' };
}

/** What is wrong with one rule, or '' when it can be used. A disabled rule never runs, so only its shape matters. */
function ruleProblem(h: any): string {
  if (!h || typeof h !== 'object' || typeof h.name !== 'string') return 'has no name';
  if (h.enabled === false) return '';
  if (!EVENTS.includes(h.event)) return `has the unknown event ${JSON.stringify(h.event ?? '')} (use ${EVENTS.filter((e) => !UNDISPATCHED_EVENTS.includes(e)).join(', ')})`;
  if (h.action !== undefined && h.action !== 'run' && h.action !== 'block') return `has the unknown action ${JSON.stringify(h.action)} (use "block" or "run")`;
  if (h.action === 'run' && !(typeof h.command === 'string' && h.command.trim())) return 'has the action "run" but no command';
  if (h.matcher !== undefined && typeof h.matcher !== 'string') return 'has a matcher that is not text';
  try { new RegExp(h.matcher || '.*', 'i'); } catch (error: any) { return `has a matcher that is not a valid pattern (${error?.message})`; }
  return '';
}

/** Loads project hooks from `.clanker/hooks.json` plus read-only Claude hook summaries from `.claude/settings*.json`. */
function loadHooks(workspaceDir?: string, { home = os.homedir(), env = process.env }: LoadHooksOptions = {}): LoadedHooks {
  const file = hooksFilePath(workspaceDir);
  const { entries, error: fileError } = file ? readHooksFile(file) : { entries: [], error: '' };
  const problems = entries.map((h: any, i: number) => {
    const problem = ruleProblem(h);
    return problem ? `rule ${i + 1}${typeof h?.name === 'string' ? ` ("${h.name}")` : ''} ${problem}` : '';
  }).filter(Boolean);
  const error = fileError || problems.join('; ');
  const clanker: LifecycleHook[] = entries.filter((h: any) => h && typeof h.name === 'string').map((h: any, i: number) => ({
    id: String(h.id || `hook-${i + 1}`),
    name: h.name.trim(),
    event: h.event,
    matcher: h.id === 'destructive-shell-guard' && h.matcher === OLD_DESTRUCTIVE_SHELL ? DESTRUCTIVE_SHELL : String(h.matcher || '.*'),
    action: h.action === 'run' ? 'run' : 'block',
    command: typeof h.command === 'string' ? h.command : '',
    message: typeof h.message === 'string' ? h.message : '',
    enabled: h.enabled !== false,
    source: 'clanker',
    file,
  }));
  const warnings = clanker.filter((h) => h.enabled && UNDISPATCHED_EVENTS.includes(h.event))
    .map((h) => `Hook "${h.name}" never runs: ${h.event} is not supported. Use PreToolUse (before a command) or PostTurn (after the reply).`);

  const claude: LifecycleHook[] = [];
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const claudeFiles = [path.join(claudeHome, 'settings.json')];
  if (workspaceDir) claudeFiles.push(path.join(workspaceDir, '.claude', 'settings.json'), path.join(workspaceDir, '.claude', 'settings.local.json'));
  for (const cfgFile of claudeFiles) {
    const obj = readJson(cfgFile)?.hooks;
    if (!obj || typeof obj !== 'object') continue;
    for (const [event, rules] of Object.entries(obj)) {
      if (!Array.isArray(rules)) continue;
      for (const rule of rules) {
        const cmd = Array.isArray(rule?.hooks) ? rule.hooks.map((entry: any) => entry?.command).filter(Boolean).join(' ; ') : '';
        claude.push({ id: `claude:${event}:${claude.length}`, name: `${event}${rule?.matcher ? ` (${rule.matcher})` : ''}`, event, matcher: String(rule?.matcher || '.*'), action: 'run', command: cmd, enabled: true, source: 'claude', file: cfgFile });
      }
    }
  }
  return { hooks: clanker, claudeHooks: claude, file, error, warnings };
}

/** What a stopped prompt or a refused change says about a broken file. */
function brokenHooksMessage(error: string): string {
  return `The project's safety rules in .clanker/hooks.json cannot be used: ${error}.`;
}

/** Never writes over a file it could not read: the rules in it would be gone. */
function saveHooks(workspaceDir: string, hooks: LifecycleHook[]): string {
  const file = hooksFilePath(workspaceDir);
  if (!file) throw new Error('Workspace folder is required to save hooks.');
  const { error } = loadHooks(workspaceDir);
  if (error) throw new Error(`${brokenHooksMessage(error)} Nothing was changed. Fix the file first.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const clean = (hooks || []).map(({ id, name, event, matcher, action, command, message, enabled }) => ({
    id, name, event, matcher, action, ...(command ? { command } : {}), ...(message ? { message } : {}), enabled: enabled !== false,
  }));
  // Swapped in whole: the command guard may read the file at this moment, and half a file would stop the turn.
  const part = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(part, `${JSON.stringify({ version: 1, hooks: clean }, null, 2)}\n`, 'utf8');
  fs.renameSync(part, file);
  return file;
}

function addPresetHook(workspaceDir: string, presetId: string): { added: boolean; file: string; hook?: LifecycleHook } {
  const preset = PRESETS.find((item) => item.id === presetId);
  if (!preset) throw new Error(`Unknown hook preset: ${presetId}`);
  const { hooks } = loadHooks(workspaceDir);
  if (hooks.some((h) => h.id === preset.id)) return { added: false, file: hooksFilePath(workspaceDir) };
  const file = saveHooks(workspaceDir, [...hooks, { ...preset }]);
  return { added: true, file, hook: preset };
}

function toggleHook(workspaceDir: string, hookId: string): LifecycleHook | null {
  const { hooks } = loadHooks(workspaceDir);
  const next = hooks.map((h) => (h.id === hookId ? { ...h, enabled: !h.enabled } : h));
  const changed = next.find((h) => h.id === hookId);
  if (!changed) return null;
  saveHooks(workspaceDir, next);
  return changed;
}

/** An invalid pattern counts as a match, so the rule blocks. `loadHooks` reports it before it gets this far. */
function matchesRule(matcher: string, subject: string): boolean {
  try { return new RegExp(matcher || '.*', 'i').test(String(subject || '')); }
  catch { return true; }
}

/** Evaluates enabled Clanker hooks for an event. Shell `run` hooks execute only when `allowCommands` is true. */
function evaluateHooks(hooks: LifecycleHook[] | null | undefined, { event, subject = '', cwd = '', allowCommands = false }: EvaluateHooksOptions = {}): EvaluateHooksResult {
  const outputs: HookOutput[] = [];
  for (const hook of hooks || []) {
    if (!hook.enabled || hook.source !== 'clanker' || hook.event !== event) continue;
    if (!matchesRule(hook.matcher, subject)) continue;
    if (hook.action === 'block') {
      return { blocked: true, hook: hook.name, reason: hook.message || `Blocked by hook "${hook.name}".`, outputs };
    }
    if (hook.action === 'run' && hook.command && allowCommands && cwd) {
      const shell = process.platform === 'win32' ? (process.env.COMSPEC || 'cmd.exe') : '/bin/sh';
      const args = process.platform === 'win32' ? ['/d', '/s', '/c', hook.command] : ['-c', hook.command];
      try {
        const out = execFileSync(shell, args, { cwd, encoding: 'utf8', timeout: HOOK_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        outputs.push({ hook: hook.name, ok: true, output: out.slice(0, 600) });
      } catch (error: any) {
        const detail = String(error?.stderr || error?.stdout || error?.message || error).trim().slice(0, 600);
        outputs.push({ hook: hook.name, ok: false, output: detail });
        if (event === 'PrePrompt' || event === 'PreToolUse') {
          return { blocked: true, hook: hook.name, reason: `Hook "${hook.name}" failed: ${detail.split('\n')[0]}`, outputs };
        }
      }
    }
  }
  return { blocked: false, reason: '', outputs };
}

/** Loads the project's rules and applies them to one event. A broken file blocks: see `LoadedHooks.error`. */
function checkHooks(workspaceDir: string | undefined, options: EvaluateHooksOptions): EvaluateHooksResult {
  if (!workspaceDir) return { blocked: false, reason: '', outputs: [] };
  const { hooks, error } = loadHooks(workspaceDir);
  if (error) return { blocked: true, reason: `${brokenHooksMessage(error)} Nothing was run. Fix the file (/hooks opens it) and try again.`, outputs: [] };
  return evaluateHooks(hooks, { ...options, cwd: workspaceDir });
}

interface PolicyHookInput {
  command: string;
  prompt: string;
  agent?: string;
  project?: string;
  workspaceDir?: string;
  knowledgeDirs?: string[];
  timeoutMs?: number;
}

interface PolicyHookResult {
  blocked: boolean;
  reason: string;
  injectedContext: string;
}

/**
 * Runs a user-configured PrePrompt policy verification script asynchronously.
 * Sends a JSON payload on stdin (`{ event, prompt, agent, project, workspace, knowledgeDirs }`).
 * - Exit 0: allowed; optional JSON stdout `{ "context" | "additionalContext": "..." }` injects
 *   policy context for the turn, or `{ "block": true, "reason": "..." }` blocks cleanly.
 * - Non-zero exit or timeout: blocks the prompt with stderr/stdout first line as the reason.
 */
function runPolicyHook({
  command,
  prompt,
  agent = '',
  project = '',
  workspaceDir = '',
  knowledgeDirs = [],
  timeoutMs = 10_000,
}: PolicyHookInput): Promise<PolicyHookResult> {
  const cmd = String(command || '').trim();
  if (!cmd) return Promise.resolve({ blocked: false, reason: '', injectedContext: '' });
  const cwd = workspaceDir && fs.existsSync(workspaceDir) ? workspaceDir : os.homedir();
  const shell = process.platform === 'win32' ? (process.env.COMSPEC || 'cmd.exe') : '/bin/sh';
  // cmd.exe needs the line verbatim (as Node's own shell: true does), or Node escapes inner quotes as \" and
  // a command like "C:\path\node.exe" -e "..." is not found.
  const isWin = process.platform === 'win32';
  const args = isWin ? ['/d', '/s', '/c', `"${cmd}"`] : ['-c', cmd];
  const payload = `${JSON.stringify({
    event: 'PrePrompt',
    prompt: String(prompt || ''),
    agent: String(agent || ''),
    project: String(project || ''),
    workspace: String(workspaceDir || ''),
    knowledgeDirs: Array.isArray(knowledgeDirs) ? knowledgeDirs : [],
  })}\n`;

  return new Promise((resolve) => {
    const child = execFile(
      shell,
      args,
      { cwd, encoding: 'utf8', timeout: Math.max(1000, Math.min(30_000, Number(timeoutMs) || 10_000)), maxBuffer: 512 * 1024, windowsHide: true, windowsVerbatimArguments: isWin },
      (error, stdout, stderr) => {
        const outStr = String(stdout || '').trim();
        const errStr = String(stderr || '').trim();
        if (error) {
          const killedByTimeout = Boolean((error as any)?.killed && (error as any)?.signal);
          const raw = errStr || outStr || String((error as any)?.message || error);
          const firstLine = raw.split(/\r?\n/).find((l) => l.trim())?.trim() || 'Policy verification script rejected this prompt.';
          const reason = killedByTimeout
            ? `Policy script timed out after ${Math.round((Number(timeoutMs) || 10_000) / 1000)}s.`
            : `Blocked by policy script: ${firstLine.slice(0, 320)}`;
          resolve({ blocked: true, reason, injectedContext: '' });
          return;
        }
        if (outStr.startsWith('{')) {
          try {
            const parsed = JSON.parse(outStr);
            if (parsed && typeof parsed === 'object') {
              if (parsed.block === true || parsed.allow === false || parsed.decision === 'block') {
                const reason = String(parsed.reason || parsed.message || 'Blocked by policy verification script.').trim();
                resolve({ blocked: true, reason, injectedContext: '' });
                return;
              }
              const ctx = String(parsed.context ?? parsed.additionalContext ?? '').trim().slice(0, 8000);
              resolve({ blocked: false, reason: '', injectedContext: ctx });
              return;
            }
          } catch {
            // Non-JSON stdout on exit 0 is treated as harmless informational output.
          }
        }
        resolve({ blocked: false, reason: '', injectedContext: '' });
      },
    );
    try {
      child.stdin?.end(payload);
    } catch {
      // Child may exit before reading stdin.
    }
  });
}

module.exports = { EVENTS, PRESETS, OLD_DESTRUCTIVE_SHELL, hooksFilePath, loadHooks, saveHooks, addPresetHook, toggleHook, evaluateHooks, checkHooks, brokenHooksMessage, runPolicyHook };
