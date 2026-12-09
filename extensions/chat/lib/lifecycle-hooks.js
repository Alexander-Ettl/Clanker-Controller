// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/**
 * @typedef {{ id: string, name: string, event: string, matcher: string, action: 'run'|'block', command?: string, message?: string, enabled: boolean, source?: string, file?: string }} LifecycleHook
 * @typedef {{ hook: string, ok: boolean, output: string }} HookOutput
 */

const EVENTS = ['PrePrompt', 'PreToolUse', 'PostToolUse', 'PostTurn'];
const HOOK_TIMEOUT_MS = 15000;

/** @type {readonly LifecycleHook[]} */
const PRESETS = Object.freeze([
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
    matcher: '(?:rm\\s+-rf\\s+/|git\\s+push\\s+--force|git\\s+reset\\s+--hard\\s+origin)',
    action: 'block',
    message: 'Blocked by Destructive shell guard hook.',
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

/** @param {string} [workspaceDir] */
function hooksFilePath(workspaceDir) {
  return workspaceDir ? path.join(workspaceDir, '.clanker', 'hooks.json') : '';
}

/** @param {string} file @returns {any} */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

/**
 * Loads project hooks from `.clanker/hooks.json` plus read-only Claude hook summaries from `.claude/settings*.json`.
 * @param {string} [workspaceDir]
 * @param {{ home?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ hooks: LifecycleHook[], claudeHooks: LifecycleHook[], file: string }}
 */
function loadHooks(workspaceDir, { home = os.homedir(), env = process.env } = {}) {
  const file = hooksFilePath(workspaceDir);
  const raw = file ? readJson(file) : null;
  /** @type {LifecycleHook[]} */
  const clanker = (Array.isArray(raw?.hooks) ? raw.hooks : []).filter((/** @type {any} */ h) => h && typeof h.name === 'string' && EVENTS.includes(h.event)).map((/** @type {any} */ h, /** @type {number} */ i) => ({
    id: String(h.id || `hook-${i + 1}`),
    name: h.name.trim(),
    event: h.event,
    matcher: String(h.matcher || '.*'),
    action: h.action === 'run' ? 'run' : 'block',
    command: typeof h.command === 'string' ? h.command : '',
    message: typeof h.message === 'string' ? h.message : '',
    enabled: h.enabled !== false,
    source: 'clanker',
    file,
  }));

  /** @type {LifecycleHook[]} */
  const claude = [];
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const claudeFiles = [path.join(claudeHome, 'settings.json')];
  if (workspaceDir) claudeFiles.push(path.join(workspaceDir, '.claude', 'settings.json'), path.join(workspaceDir, '.claude', 'settings.local.json'));
  for (const cfgFile of claudeFiles) {
    const obj = readJson(cfgFile)?.hooks;
    if (!obj || typeof obj !== 'object') continue;
    for (const [event, rules] of Object.entries(obj)) {
      if (!Array.isArray(rules)) continue;
      for (const rule of rules) {
        const cmd = Array.isArray(rule?.hooks) ? rule.hooks.map((/** @type {any} */ entry) => entry?.command).filter(Boolean).join(' ; ') : '';
        claude.push({ id: `claude:${event}:${claude.length}`, name: `${event}${rule?.matcher ? ` (${rule.matcher})` : ''}`, event, matcher: String(rule?.matcher || '.*'), action: 'run', command: cmd, enabled: true, source: 'claude', file: cfgFile });
      }
    }
  }
  return { hooks: clanker, claudeHooks: claude, file };
}

/**
 * @param {string} workspaceDir
 * @param {LifecycleHook[]} hooks
 * @returns {string}
 */
function saveHooks(workspaceDir, hooks) {
  const file = hooksFilePath(workspaceDir);
  if (!file) throw new Error('Workspace folder is required to save hooks.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const clean = (hooks || []).map(({ id, name, event, matcher, action, command, message, enabled }) => ({
    id, name, event, matcher, action, ...(command ? { command } : {}), ...(message ? { message } : {}), enabled: enabled !== false,
  }));
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, hooks: clean }, null, 2)}\n`, 'utf8');
  return file;
}

/**
 * @param {string} workspaceDir
 * @param {string} presetId
 */
function addPresetHook(workspaceDir, presetId) {
  const preset = PRESETS.find((item) => item.id === presetId);
  if (!preset) throw new Error(`Unknown hook preset: ${presetId}`);
  const { hooks } = loadHooks(workspaceDir);
  if (hooks.some((h) => h.id === preset.id)) return { added: false, file: hooksFilePath(workspaceDir) };
  const file = saveHooks(workspaceDir, [...hooks, { ...preset }]);
  return { added: true, file, hook: preset };
}

/**
 * @param {string} workspaceDir
 * @param {string} hookId
 * @returns {LifecycleHook | null}
 */
function toggleHook(workspaceDir, hookId) {
  const { hooks } = loadHooks(workspaceDir);
  const next = hooks.map((h) => (h.id === hookId ? { ...h, enabled: !h.enabled } : h));
  const changed = next.find((h) => h.id === hookId);
  if (!changed) return null;
  saveHooks(workspaceDir, next);
  return changed;
}

/**
 * @param {string} matcher
 * @param {string} subject
 */
function matchesRule(matcher, subject) {
  try { return new RegExp(matcher || '.*', 'i').test(String(subject || '')); }
  catch { return false; }
}

/**
 * Evaluates enabled Clanker hooks for an event. Shell `run` hooks execute only when `allowCommands` is true.
 * @param {LifecycleHook[] | null | undefined} hooks
 * @param {{ event?: string, subject?: string, cwd?: string, allowCommands?: boolean }} [opts]
 * @returns {{ blocked: boolean, hook?: string, reason: string, outputs: HookOutput[] }}
 */
function evaluateHooks(hooks, { event, subject = '', cwd = '', allowCommands = false } = {}) {
  /** @type {HookOutput[]} */
  const outputs = [];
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
      } catch (/** @type {any} */ error) {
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

module.exports = { EVENTS, PRESETS, hooksFilePath, loadHooks, saveHooks, addPresetHook, toggleHook, evaluateHooks };
