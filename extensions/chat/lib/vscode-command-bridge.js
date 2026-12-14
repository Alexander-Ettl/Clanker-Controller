'use strict';

// Allowlisted VS Code command bridge (`vscode.commands` inspect + `vscode.command` apply) — VSCMD-01.
// Default-deny glob allowlist with an immutable hard-deny list for shell/delete/extension/settings commands,
// permission-mode enforcement, bounded args/timeout, and an in-memory audit log surfaced to chat UI.

const DEFAULT_ALLOWED_VSCODE_COMMANDS = Object.freeze([
  'arduino.*',
  'vscode-serial-monitor.*',
  'workbench.action.problems.focus',
  'workbench.action.terminal.focus',
]);

// Hard-denied commands can NEVER be executed even if a user adds `*` to the allowlist.
const HARD_DENY_PATTERNS = Object.freeze([
  { pattern: 'workbench.action.terminal.send*', reason: 'sending terminal/shell input is permanently disallowed' },
  { pattern: 'workbench.action.terminal.run*', reason: 'running shell commands via terminal is permanently disallowed' },
  { pattern: 'workbench.action.terminal.paste*', reason: 'pasting into terminal is permanently disallowed' },
  { pattern: 'workbench.action.terminal.new*', reason: 'spawning new terminal commands is permanently disallowed' },
  { pattern: 'workbench.action.tasks.run*', reason: 'running arbitrary VS Code tasks is permanently disallowed' },
  { pattern: 'workbench.action.tasks.reRun*', reason: 'running arbitrary VS Code tasks is permanently disallowed' },
  { pattern: 'workbench.action.tasks.restart*', reason: 'running arbitrary VS Code tasks is permanently disallowed' },
  { pattern: 'workbench.action.tasks.build', reason: 'running arbitrary VS Code tasks is permanently disallowed' },
  { pattern: 'workbench.action.tasks.test', reason: 'running arbitrary VS Code tasks is permanently disallowed' },
  { pattern: 'workbench.action.debug.start', reason: 'launching arbitrary debug targets is permanently disallowed' },
  { pattern: 'workbench.action.debug.run', reason: 'launching arbitrary debug targets is permanently disallowed' },
  { pattern: 'workbench.action.files.delete*', reason: 'deleting files via VS Code command is permanently disallowed' },
  { pattern: 'workbench.files.action.delete*', reason: 'deleting files via VS Code command is permanently disallowed' },
  { pattern: 'deleteFile', reason: 'deleting files via VS Code command is permanently disallowed' },
  { pattern: 'deleteFolder', reason: 'deleting files via VS Code command is permanently disallowed' },
  { pattern: 'explorer.delete*', reason: 'deleting files via VS Code command is permanently disallowed' },
  { pattern: 'moveFileToTrash', reason: 'deleting files via VS Code command is permanently disallowed' },
  { pattern: '*installExtension*', reason: 'installing extensions is permanently disallowed' },
  { pattern: '*uninstallExtension*', reason: 'uninstalling extensions is permanently disallowed' },
  { pattern: 'workbench.extensions.install*', reason: 'installing extensions is permanently disallowed' },
  { pattern: 'workbench.extensions.uninstall*', reason: 'uninstalling extensions is permanently disallowed' },
  { pattern: 'workbench.extensions.action.install*', reason: 'installing extensions is permanently disallowed' },
  { pattern: 'workbench.extensions.action.uninstall*', reason: 'uninstalling extensions is permanently disallowed' },
  { pattern: 'extensions.*install*', reason: 'modifying installed extensions is permanently disallowed' },
  { pattern: '*updateConfiguration*', reason: 'modifying settings via VS Code command is permanently disallowed' },
  { pattern: 'workbench.action.preferences.write*', reason: 'modifying settings via VS Code command is permanently disallowed' },
  { pattern: 'workbench.action.openSettingsJson', reason: 'opening raw settings JSON is permanently disallowed' },
  { pattern: 'aiChatPanel.*', reason: 'invoking internal Clanker extension commands is permanently disallowed' },
  { pattern: 'clanker.*', reason: 'invoking internal Clanker extension commands is permanently disallowed' },
]);

const MAX_ARGS_ITEMS = 16;
const MAX_ARGS_BYTES = 32 * 1024;
const MAX_RESULT_BYTES = 8 * 1024;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_SETTLE_MS = 5_000;
const MAX_AUDIT_ENTRIES = 200;

function globToRegExp(pattern) {
  const escaped = String(pattern || '')
    .trim()
    .replace(/\*+/g, '*')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

const COMPILED_HARD_DENY = HARD_DENY_PATTERNS.map(({ pattern, reason }) => ({
  pattern,
  reason,
  re: globToRegExp(pattern),
}));

function sanitizeAllowlist(raw) {
  if (!Array.isArray(raw)) return [...DEFAULT_ALLOWED_VSCODE_COMMANDS];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 128 || /[\r\n\0]/.test(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function isHardDenied(commandId) {
  const id = String(commandId || '').trim();
  if (!id) return 'command id is empty';
  for (const rule of COMPILED_HARD_DENY) {
    if (rule.re.test(id)) return `${rule.reason} (${rule.pattern})`;
  }
  return '';
}

function evaluateCommandPolicy(commandId, allowlist = DEFAULT_ALLOWED_VSCODE_COMMANDS) {
  const id = typeof commandId === 'string' ? commandId.trim() : '';
  if (!id || id.length > 160 || /[\s\r\n\0]/.test(id)) {
    return { allowed: false, matchedPattern: null, hardDenied: false, reason: 'Invalid VS Code command ID.' };
  }
  const denyReason = isHardDenied(id);
  if (denyReason) {
    return { allowed: false, matchedPattern: null, hardDenied: true, reason: `Refused "${id}": ${denyReason}.` };
  }
  const clean = sanitizeAllowlist(allowlist);
  for (const pattern of clean) {
    if (globToRegExp(pattern).test(id)) {
      return { allowed: true, matchedPattern: pattern, hardDenied: false, reason: '' };
    }
  }
  return {
    allowed: false,
    matchedPattern: null,
    hardDenied: false,
    reason: `Refused "${id}": not allowlisted. Add a matching pattern to "aiChatPanel.allowedVscodeCommands" in VS Code Settings.`,
  };
}

function filterAllowedCommands(allIds, allowlist = DEFAULT_ALLOWED_VSCODE_COMMANDS, { prefix = '', limit = 200 } = {}) {
  const cleanPrefix = String(prefix || '').trim().toLowerCase();
  const max = Math.max(1, Math.min(500, Number(limit) || 200));
  const out = [];
  for (const raw of Array.isArray(allIds) ? allIds : []) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) continue;
    if (cleanPrefix && !id.toLowerCase().startsWith(cleanPrefix)) continue;
    if (evaluateCommandPolicy(id, allowlist).allowed) out.push(id);
  }
  out.sort((a, b) => a.localeCompare(b));
  return {
    commands: out.slice(0, max),
    total: out.length,
    truncated: out.length > max,
    allowlist: sanitizeAllowlist(allowlist),
  };
}

function validateCommandArgs(args) {
  if (args === undefined || args === null) return { ok: true, args: [] };
  if (!Array.isArray(args)) return { ok: false, error: 'args must be an array.' };
  if (args.length > MAX_ARGS_ITEMS) return { ok: false, error: `args may contain at most ${MAX_ARGS_ITEMS} items.` };
  let encoded;
  try {
    encoded = JSON.stringify(args);
  } catch {
    return { ok: false, error: 'args must be JSON-serializable.' };
  }
  if (encoded === undefined) return { ok: false, error: 'args must be JSON-serializable.' };
  if (Buffer.byteLength(encoded, 'utf8') > MAX_ARGS_BYTES) {
    return { ok: false, error: `args exceed maximum size (${MAX_ARGS_BYTES} bytes).` };
  }
  return { ok: true, args: JSON.parse(encoded) };
}

function summarizeArgs(args) {
  if (!Array.isArray(args) || !args.length) return '';
  try {
    const raw = JSON.stringify(args);
    return raw.length > 140 ? `${raw.slice(0, 137)}...` : raw;
  } catch {
    return '[unserializable]';
  }
}

function serializeResult(value) {
  if (value === undefined) return null;
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) return String(value).slice(0, 400);
    if (Buffer.byteLength(encoded, 'utf8') <= MAX_RESULT_BYTES) return JSON.parse(encoded);
    return { truncated: true, preview: encoded.slice(0, 1024) };
  } catch {
    return String(value).slice(0, 400);
  }
}

function createAuditStore(limit = MAX_AUDIT_ENTRIES) {
  const entries = [];
  return {
    record(entry) {
      const rec = { ts: new Date().toISOString(), ...entry };
      entries.push(rec);
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      return rec;
    },
    list(max = 50) {
      const n = Math.max(1, Math.min(limit, Number(max) || 50));
      return entries.slice(-n);
    },
  };
}

async function executeAllowedCommand({
  id,
  args,
  timeoutMs,
  settleMs,
  allowlist = DEFAULT_ALLOWED_VSCODE_COMMANDS,
  permissionMode = 'fullAccess',
  sessionPatterns = null,
  confirmFn = null,
  executeCommand,
  auditStore = null,
  onAudit = null,
  agent = 'agent',
  chatId = '',
}) {
  const started = Date.now();
  const recordAudit = (payload) => {
    const entry = auditStore ? auditStore.record(payload) : { ts: new Date().toISOString(), ...payload };
    try { onAudit?.(entry); } catch { /* best-effort UI notification */ }
    return entry;
  };

  const policy = evaluateCommandPolicy(id, allowlist);
  if (!policy.allowed) {
    const durationMs = Date.now() - started;
    const audit = recordAudit({ id: String(id || ''), argsSummary: '', agent, chatId, ok: false, error: policy.reason, durationMs, decision: 'policy-denied' });
    return { ok: false, error: policy.reason, durationMs, audit };
  }

  const parsedArgs = validateCommandArgs(args);
  if (!parsedArgs.ok) {
    const durationMs = Date.now() - started;
    const audit = recordAudit({ id: id.trim(), argsSummary: '', agent, chatId, ok: false, error: parsedArgs.error, durationMs, decision: 'invalid-args' });
    return { ok: false, error: parsedArgs.error, durationMs, audit };
  }

  const cmdId = id.trim();
  const argsSummary = summarizeArgs(parsedArgs.args);

  if (permissionMode !== 'fullAccess') {
    const patKey = String(policy.matchedPattern || cmdId).toLowerCase();
    const preApproved = sessionPatterns && (sessionPatterns.has(patKey) || sessionPatterns.has(cmdId.toLowerCase()));
    if (!preApproved) {
      const choice = confirmFn
        ? await confirmFn({ id: cmdId, matchedPattern: policy.matchedPattern, argsSummary, agent })
        : 'deny';
      if (choice === 'pattern' && sessionPatterns) {
        sessionPatterns.add(patKey);
      } else if (choice !== 'once') {
        const durationMs = Date.now() - started;
        const error = `User denied VS Code command "${cmdId}".`;
        const audit = recordAudit({ id: cmdId, argsSummary, agent, chatId, ok: false, error, durationMs, decision: 'user-denied' });
        return { ok: false, error, durationMs, audit };
      }
    }
  }

  if (typeof executeCommand !== 'function') {
    const durationMs = Date.now() - started;
    const error = 'VS Code command executor is unavailable.';
    const audit = recordAudit({ id: cmdId, argsSummary, agent, chatId, ok: false, error, durationMs, decision: 'unavailable' });
    return { ok: false, error, durationMs, audit };
  }

  const boundedTimeout = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  const boundedSettle = Math.max(0, Math.min(MAX_SETTLE_MS, Number(settleMs) || 0));

  let timer = null;
  try {
    const rawResult = await Promise.race([
      Promise.resolve().then(() => executeCommand(cmdId, ...parsedArgs.args)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`VS Code command "${cmdId}" timed out after ${boundedTimeout}ms.`)), boundedTimeout);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (boundedSettle > 0) {
      await new Promise((resolve) => setTimeout(resolve, boundedSettle));
    }
    const durationMs = Date.now() - started;
    const result = serializeResult(rawResult);
    const audit = recordAudit({ id: cmdId, argsSummary, agent, chatId, ok: true, durationMs, decision: 'executed' });
    return { ok: true, result, durationMs, audit };
  } catch (err) {
    if (timer) clearTimeout(timer);
    const durationMs = Date.now() - started;
    const error = err?.message || String(err);
    const audit = recordAudit({ id: cmdId, argsSummary, agent, chatId, ok: false, error, durationMs, decision: 'error' });
    return { ok: false, error, durationMs, audit };
  }
}

module.exports = {
  DEFAULT_ALLOWED_VSCODE_COMMANDS,
  HARD_DENY_PATTERNS,
  globToRegExp,
  sanitizeAllowlist,
  isHardDenied,
  evaluateCommandPolicy,
  filterAllowedCommands,
  validateCommandArgs,
  createAuditStore,
  executeAllowedCommand,
};
