// @ts-check
'use strict';

// Per-project post-turn checks (POSTTURN-01):
// Replaces legacy prompt-suffix Auto-Verify with deterministic per-project post-turn checks
// (off by default, optional composer pill when active, admin-enforceable under ENT-01):
//   - Command mode: deterministic shell command after substantive turns, with optional
//     bounded auto-fix bounce-back on non-zero exit.
//   - Skill mode: invokes a chosen skill (e.g. `ship-check`, `anti-ai-slop-writing`) after
//     substantive turns, with zero self-recursion.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MODES = Object.freeze(/** @type {const} */ (['off', 'command', 'skill']));
const MAX_COMMAND_CHARS = 400;
const MAX_SKILL_CHARS = 120;
const MAX_BOUNCES_LIMIT = 3;
const DEFAULT_MAX_BOUNCES = 1;
const DEFAULT_TIMEOUT_MS = 60000;
const MIN_TIMEOUT_MS = 50;
const MAX_TIMEOUT_MS = 600000;
const DEFAULT_MAX_OUTPUT_CHARS = 8000;
const MIN_MAX_OUTPUT_CHARS = 64;
const MAX_MAX_OUTPUT_CHARS = 200000;
const MAX_PROMPT_OUTPUT_CHARS = 4000;
const SUBSTANTIVE_PROSE_MIN_CHARS = 400;
const PILL_VALUE_MAX_CHARS = 32;
const POST_TURN_META_KIND = 'post-turn-check';
const KILL_GRACE_MS = 500;

/**
 * @typedef {'off' | 'command' | 'skill'} PostTurnMode
 * @typedef {{
 *   mode: PostTurnMode,
 *   command: string,
 *   autoFix: boolean,
 *   maxBounces: number,
 *   skill: string,
 *   onlySubstantive: boolean,
 * }} PostTurnConfig
 * @typedef {PostTurnConfig & {
 *   locked: boolean,
 *   source: 'admin' | 'project' | 'legacy' | 'default',
 *   lockReason?: string,
 * }} ResolvedPostTurnConfig
 * @typedef {{
 *   kind: 'post-turn-check',
 *   mode: 'command' | 'skill',
 *   bounceIndex: number,
 *   command?: string,
 *   skill?: string,
 * }} PostTurnMeta
 * @typedef {{
 *   ok: boolean,
 *   exitCode: number | null,
 *   timedOut: boolean,
 *   output: string,
 *   durationMs: number,
 * }} PostTurnCommandResult
 */

/**
 * Clamps a bounce count into the strict integer range `0..3`.
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number}
 */
function clampMaxBounces(value, fallback = DEFAULT_MAX_BOUNCES) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(MAX_BOUNCES_LIMIT, Math.trunc(num)));
}

/**
 * Trims and caps a command string.
 * @param {unknown} value
 * @returns {string}
 */
function cleanCommand(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_COMMAND_CHARS);
}

/**
 * Trims a skill identifier to a single clean line.
 * @param {unknown} value
 * @returns {string}
 */
function cleanSkill(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/^\/+/, '')
    .slice(0, MAX_SKILL_CHARS);
}

/**
 * Normalizes a raw per-project post-turn config into the canonical schema.
 * @param {unknown} raw
 * @returns {PostTurnConfig}
 */
function normalizePostTurnConfig(raw) {
  const src = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const rawMode = typeof src.mode === 'string' ? src.mode.trim().toLowerCase() : 'off';
  /** @type {PostTurnMode} */
  const mode = rawMode === 'command' || rawMode === 'skill' ? rawMode : 'off';
  return {
    mode,
    command: cleanCommand(src.command),
    autoFix: src.autoFix === true,
    maxBounces: clampMaxBounces(src.maxBounces, DEFAULT_MAX_BOUNCES),
    skill: cleanSkill(src.skill),
    onlySubstantive: src.onlySubstantive !== false,
  };
}

/**
 * Reads a JSON file safely, returning null on missing/corrupt files.
 * @param {string} filePath
 * @returns {Record<string, unknown> | null}
 */
function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? /** @type {Record<string, unknown>} */ (parsed)
      : null;
  } catch {
    return null;
  }
}

/**
 * Writes JSON atomically via temp file + rename in the same directory.
 * @param {string} filePath
 * @param {unknown} payload
 */
function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpFile, serialized, 'utf8');
    fs.renameSync(tmpFile, filePath);
  } catch (error) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    throw error;
  }
}

/**
 * Normalizes a project ID key for store lookups.
 * @param {unknown} projectId
 * @returns {string}
 */
function normalizeProjectId(projectId) {
  return typeof projectId === 'string' ? projectId.trim() : '';
}

/**
 * Creates an atomic persistent JSON store for per-project post-turn configs.
 * @param {string} filePath
 */
function createPostTurnStore(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new TypeError('A non-empty filePath is required for createPostTurnStore.');
  }

  /** @returns {Record<string, PostTurnConfig>} */
  function readProjectsMap() {
    const doc = readJsonSafe(filePath);
    const rawProjects = doc && doc.projects && typeof doc.projects === 'object' && !Array.isArray(doc.projects)
      ? /** @type {Record<string, unknown>} */ (doc.projects)
      : {};
    /** @type {Record<string, PostTurnConfig>} */
    const out = {};
    for (const [id, entry] of Object.entries(rawProjects)) {
      const cleanId = normalizeProjectId(id);
      if (!cleanId) continue;
      out[cleanId] = normalizePostTurnConfig(entry);
    }
    return out;
  }

  /** @param {Record<string, PostTurnConfig>} projects */
  function writeProjectsMap(projects) {
    writeJsonAtomic(filePath, { version: 1, projects });
  }

  /**
   * Returns the normalized config for a project, or defaults when unset.
   * @param {string} projectId
   * @returns {PostTurnConfig}
   */
  function get(projectId) {
    const id = normalizeProjectId(projectId);
    if (!id) return normalizePostTurnConfig(null);
    const map = readProjectsMap();
    return map[id] ? { ...map[id] } : normalizePostTurnConfig(null);
  }

  /**
   * Persists a normalized config for `projectId` atomically.
   * @param {string} projectId
   * @param {unknown} cfg
   * @returns {PostTurnConfig}
   */
  function set(projectId, cfg) {
    const id = normalizeProjectId(projectId);
    if (!id) throw new TypeError('A non-empty projectId is required.');
    const normalized = normalizePostTurnConfig(cfg);
    const map = readProjectsMap();
    map[id] = normalized;
    writeProjectsMap(map);
    return { ...normalized };
  }

  /**
   * Returns all stored per-project configs keyed by `projectId`.
   * @returns {Record<string, PostTurnConfig>}
   */
  function getAll() {
    const map = readProjectsMap();
    /** @type {Record<string, PostTurnConfig>} */
    const copy = {};
    for (const [id, cfg] of Object.entries(map)) copy[id] = { ...cfg };
    return copy;
  }

  /**
   * Removes a project's stored config. Returns true if an entry existed.
   * @param {string} projectId
   * @returns {boolean}
   */
  function remove(projectId) {
    const id = normalizeProjectId(projectId);
    if (!id) return false;
    const map = readProjectsMap();
    if (!Object.prototype.hasOwnProperty.call(map, id)) return false;
    delete map[id];
    writeProjectsMap(map);
    return true;
  }

  /**
   * Resolves the effective post-turn config for a project with clear precedence:
   *   1. `adminPolicy` (ENT-01 admin-enforced lock or ceiling constraints)
   *   2. Stored per-project config
   *   3. `legacyVerifyCommand` fallback/prefill (stays `off` by default unless `legacyVerifyEnabled: true`)
   *   4. Defaults (`mode: 'off'`)
   *
   * @param {string} projectId
   * @param {{
   *   legacyVerifyCommand?: string,
   *   legacyVerifyEnabled?: boolean,
   *   adminPolicy?: Record<string, unknown> | null,
   * }} [options]
   * @returns {ResolvedPostTurnConfig}
   */
  function resolveForProject(projectId, { legacyVerifyCommand = '', legacyVerifyEnabled = false, adminPolicy = null } = {}) {
    const id = normalizeProjectId(projectId);
    const map = id ? readProjectsMap() : {};
    const hasStored = Boolean(id && Object.prototype.hasOwnProperty.call(map, id));
    const legacyCmd = cleanCommand(legacyVerifyCommand);

    /** @type {PostTurnConfig} */
    let base;
    /** @type {'admin' | 'project' | 'legacy' | 'default'} */
    let source;

    if (hasStored) {
      base = { ...map[id] };
      if (base.mode === 'command' && !base.command && legacyCmd) {
        base.command = legacyCmd;
      }
      source = 'project';
    } else if (legacyCmd) {
      base = normalizePostTurnConfig({
        mode: legacyVerifyEnabled === true ? 'command' : 'off',
        command: legacyCmd,
      });
      source = 'legacy';
    } else {
      base = normalizePostTurnConfig(null);
      source = 'default';
    }

    if (adminPolicy && typeof adminPolicy === 'object') {
      const policyObj = /** @type {Record<string, unknown>} */ (adminPolicy);
      const inner = policyObj.config && typeof policyObj.config === 'object' && !Array.isArray(policyObj.config)
        ? { ...policyObj, .../** @type {Record<string, unknown>} */ (policyObj.config) }
        : policyObj;
      const lockReason = typeof policyObj.reason === 'string' && policyObj.reason.trim()
        ? policyObj.reason.trim()
        : (typeof policyObj.lockReason === 'string' && policyObj.lockReason.trim() ? policyObj.lockReason.trim() : '');

      const explicitLock = policyObj.locked === true || policyObj.enforced === true;
      const implicitLock = policyObj.locked !== false && inner.mode !== undefined;

      if (explicitLock || implicitLock) {
        const lockedCfg = normalizePostTurnConfig(inner);
        return {
          ...lockedCfg,
          locked: true,
          source: 'admin',
          ...(lockReason ? { lockReason } : {}),
        };
      }

      // Non-locking admin constraints (mode allowlist, autoFix disallow, maxBounces ceiling).
      const constrained = { ...base };
      if (Array.isArray(policyObj.allowedModes)) {
        const allowed = new Set(policyObj.allowedModes.map((m) => String(m).trim().toLowerCase()));
        if (!allowed.has(constrained.mode)) {
          constrained.mode = 'off';
        }
      }
      if (policyObj.allowAutoFix === false) {
        constrained.autoFix = false;
      }
      if (policyObj.maxBouncesCap !== undefined && policyObj.maxBouncesCap !== null) {
        const cap = clampMaxBounces(policyObj.maxBouncesCap, MAX_BOUNCES_LIMIT);
        constrained.maxBounces = Math.min(constrained.maxBounces, cap);
      }
      return {
        ...constrained,
        locked: false,
        source,
        ...(lockReason ? { lockReason } : {}),
      };
    }

    return {
      ...base,
      locked: false,
      source,
    };
  }

  return { filePath, get, set, getAll, remove, resolveForProject };
}

/**
 * Counts items from either an array or a finite non-negative number.
 * @param {unknown} value
 * @returns {number}
 */
function countSignal(value) {
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.trunc(value);
  return 0;
}

/**
 * Extracts a non-negative integer bounce depth from an unknown value.
 * @param {unknown} value
 * @returns {number}
 */
function nonNegInt(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 0;
}

/**
 * Determines whether a completed turn warrants a post-turn check.
 *
 * Always returns `false` if the turn itself is a post-turn check, has `bounceDepth > 0`,
 * was interrupted, or failed. When `onlySubstantive` is true (default), requires file edits,
 * tool/command executions, or substantial authored prose (in Skill mode or mode-agnostic checks).
 *
 * @param {Record<string, unknown> | null | undefined} summary
 * @returns {boolean}
 */
function isSubstantiveTurn(summary) {
  if (!summary || typeof summary !== 'object') return false;

  const postTurnMeta = summary.postTurnMeta && typeof summary.postTurnMeta === 'object'
    ? /** @type {Record<string, unknown>} */ (summary.postTurnMeta)
    : null;

  if (summary.isPostTurnCheck === true || postTurnMeta?.kind === POST_TURN_META_KIND) return false;
  if (nonNegInt(summary.bounceDepth) > 0 || nonNegInt(postTurnMeta?.bounceIndex) > 0) return false;
  if (summary.interrupted === true || summary.aborted === true || summary.cancelled === true) return false;
  if (summary.failed === true || summary.ok === false || Boolean(summary.error)) return false;

  const onlySubstantive = summary.onlySubstantive !== false;
  if (!onlySubstantive) return true;

  const fileEdits = countSignal(summary.editedFiles)
    + countSignal(summary.filesEdited)
    + (summary.hasFileEdits === true ? 1 : 0)
    + (countSignal(summary.diffLines) > 0 ? 1 : 0);
  if (fileEdits > 0) return true;

  const toolCalls = countSignal(summary.toolCalls)
    + countSignal(summary.toolsRun)
    + countSignal(summary.commandsRun)
    + countSignal(summary.commandCount)
    + (summary.hasToolCalls === true ? 1 : 0);
  if (toolCalls > 0) return true;

  const mode = typeof summary.mode === 'string' ? summary.mode.trim().toLowerCase() : '';
  if (mode === 'command') return false;

  const rawText = typeof summary.replyText === 'string'
    ? summary.replyText
    : (typeof summary.outputText === 'string'
      ? summary.outputText
      : (typeof summary.text === 'string' ? summary.text : ''));
  const replyChars = Number.isFinite(summary.replyChars)
    ? Math.max(0, Number(summary.replyChars))
    : rawText.trim().length;

  return replyChars >= SUBSTANTIVE_PROSE_MIN_CHARS;
}

/**
 * Resolves the platform shell and arguments matching `lifecycle-hooks.js` conventions.
 * @param {string} command
 * @param {NodeJS.Platform} [platform]
 * @returns {{ shell: string, args: string[] }}
 */
function resolveShell(command, platform = process.platform) {
  if (platform === 'win32') {
    return {
      shell: process.env.COMSPEC || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${command}"`],
    };
  }
  const shell = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  return { shell, args: ['-c', command] };
}

/**
 * Bounded head+tail output accumulator keeping memory strictly `O(maxChars)`.
 * @param {number} maxChars
 */
function createBoundedOutputBuffer(maxChars) {
  const marker = '\n...[output truncated]...\n';
  const useMarker = maxChars >= marker.length + 16;
  const budget = useMarker ? maxChars - marker.length : maxChars;
  const headBudget = useMarker ? Math.floor(budget * 0.4) : maxChars;
  const tailBudget = useMarker ? budget - headBudget : 0;

  let truncated = false;
  let full = '';
  let head = '';
  let tail = '';

  /** @param {string | Buffer} chunk */
  function append(chunk) {
    const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
    if (!text) return;

    if (!truncated) {
      if (full.length + text.length <= maxChars) {
        full += text;
        return;
      }
      const combined = full + text;
      full = '';
      truncated = true;
      head = combined.slice(0, headBudget);
      tail = tailBudget > 0 ? combined.slice(-tailBudget) : '';
      return;
    }

    if (tailBudget > 0) {
      tail = tail.length + text.length > tailBudget
        ? (tail + text).slice(-tailBudget)
        : tail + text;
    }
  }

  /** @returns {string} */
  function finish() {
    if (!truncated) return full.trim();
    if (!useMarker) return head.slice(0, maxChars).trim();
    return `${head}${marker}${tail}`.slice(0, maxChars).trim();
  }

  return { append, finish };
}

/**
 * Runs a bounded shell check safely, killing the subprocess on timeout and capping output.
 *
 * @param {string} command
 * @param {{
 *   cwd?: string,
 *   timeoutMs?: number,
 *   maxOutputChars?: number,
 *   env?: NodeJS.ProcessEnv,
 *   spawnImpl?: typeof spawn,
 *   platform?: NodeJS.Platform,
 * }} [options]
 * @returns {Promise<PostTurnCommandResult>}
 */
function runPostTurnCommand(command, {
  cwd = process.cwd(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS,
  env = process.env,
  spawnImpl = spawn,
  platform = process.platform,
} = {}) {
  const cmd = cleanCommand(command);
  if (!cmd) {
    return Promise.resolve({
      ok: false,
      exitCode: 1,
      timedOut: false,
      output: 'Post-turn command is empty.',
      durationMs: 0,
    });
  }

  const effectiveTimeoutMs = Number.isFinite(timeoutMs)
    ? Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.trunc(timeoutMs)))
    : DEFAULT_TIMEOUT_MS;
  const effectiveMaxChars = Number.isFinite(maxOutputChars)
    ? Math.max(MIN_MAX_OUTPUT_CHARS, Math.min(MAX_MAX_OUTPUT_CHARS, Math.trunc(maxOutputChars)))
    : DEFAULT_MAX_OUTPUT_CHARS;

  const { shell, args } = resolveShell(cmd, platform);
  const usingRealSpawn = spawnImpl === spawn;
  const detached = usingRealSpawn && platform !== 'win32';
  const startedAt = Date.now();
  const buffer = createBoundedOutputBuffer(effectiveMaxChars);

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    /** @type {NodeJS.Timeout | null} */
    let timeoutTimer = null;
    /** @type {NodeJS.Timeout | null} */
    let killTimer = null;
    /** @type {ReturnType<typeof spawn> | null} */
    let child = null;

    /**
     * @param {{ ok: boolean, exitCode: number | null, timedOut: boolean, extraNote?: string }} result
     */
    function finalize({ ok, exitCode, timedOut: didTimeout, extraNote = '' }) {
      if (settled) return;
      settled = true;
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (extraNote) buffer.append(extraNote);
      resolve({
        ok,
        exitCode,
        timedOut: didTimeout,
        output: buffer.finish(),
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    }

    /** @param {NodeJS.Signals} signal */
    function terminateChild(signal) {
      if (!child) return;
      if (usingRealSpawn && platform === 'win32' && Number.isInteger(child.pid) && /** @type {number} */ (child.pid) > 0) {
        try {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.unref?.();
        } catch {}
      }
      if (detached && Number.isInteger(child.pid) && /** @type {number} */ (child.pid) > 0) {
        try { process.kill(-/** @type {number} */ (child.pid), signal); } catch {}
      }
      try { child.kill(signal); } catch {}
    }

    try {
      child = spawnImpl(shell, args, {
        cwd,
        env,
        windowsHide: true,
        ...(platform === 'win32' ? { windowsVerbatimArguments: true } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(detached ? { detached: true } : {}),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      finalize({ ok: false, exitCode: null, timedOut: false, extraNote: msg });
      return;
    }

    child.stdout?.on('data', (chunk) => buffer.append(chunk));
    child.stderr?.on('data', (chunk) => buffer.append(chunk));

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminateChild('SIGTERM');
      killTimer = setTimeout(() => {
        if (settled) return;
        terminateChild('SIGKILL');
        // Guarantee settlement even if a child or mock ignores signals.
        finalize({
          ok: false,
          exitCode: null,
          timedOut: true,
          extraNote: `\nCommand timed out after ${effectiveTimeoutMs}ms.`,
        });
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    }, effectiveTimeoutMs);

    child.on('error', (error) => {
      const msg = error instanceof Error ? error.message : String(error);
      finalize({ ok: false, exitCode: null, timedOut, extraNote: msg ? `\n${msg}` : '' });
    });

    child.on('close', (code) => {
      const exitCode = typeof code === 'number' ? code : null;
      const ok = !timedOut && exitCode === 0;
      const note = timedOut ? `\nCommand timed out after ${effectiveTimeoutMs}ms.` : '';
      finalize({ ok, exitCode, timedOut, extraNote: note });
    });
  });
}

/**
 * Truncates text for inclusion in a bounce prompt while keeping both start and end context.
 * @param {string} text
 * @param {number} maxChars
 * @returns {string}
 */
function capPromptOutput(text, maxChars = MAX_PROMPT_OUTPUT_CHARS) {
  const clean = String(text || '').trim();
  if (!clean || clean.length <= maxChars) return clean;
  const buf = createBoundedOutputBuffer(maxChars);
  buf.append(clean);
  return buf.finish();
}

/**
 * Builds a concise, bounded follow-up prompt tagged with `postTurnMeta`.
 *
 * @param {{
 *   mode: 'command' | 'skill',
 *   command?: string,
 *   output?: string,
 *   exitCode?: number | null,
 *   timedOut?: boolean,
 *   skill?: string,
 *   bounceIndex?: number,
 *   maxBounces?: number,
 * }} options
 * @returns {{ prompt: string, postTurnMeta: PostTurnMeta }}
 */
function buildPostTurnBouncePrompt({
  mode,
  command = '',
  output = '',
  exitCode = null,
  timedOut = false,
  skill = '',
  bounceIndex = 1,
  maxBounces = DEFAULT_MAX_BOUNCES,
}) {
  const index = Math.max(1, nonNegInt(bounceIndex) || 1);
  const limit = Math.max(index, clampMaxBounces(maxBounces, DEFAULT_MAX_BOUNCES));

  if (mode === 'command') {
    const cmd = cleanCommand(command);
    if (!cmd) throw new Error('Post-turn command is required to build a command fix prompt.');
    const status = timedOut
      ? 'timed out'
      : (typeof exitCode === 'number' ? `exit code ${exitCode}` : 'non-zero exit');
    const boundedOutput = capPromptOutput(output, MAX_PROMPT_OUTPUT_CHARS);
    const body = boundedOutput
      ? `\n\nOutput:\n\`\`\`\n${boundedOutput}\n\`\`\``
      : '\n\n(No command output was captured.)';
    const prompt = [
      `Post-turn check failed (attempt ${index}/${limit}): \`${cmd}\` (${status}).`,
      'Fix the underlying failure directly without weakening checks or tests, then briefly summarize the fix.',
    ].join('\n') + body;
    return {
      prompt,
      postTurnMeta: {
        kind: POST_TURN_META_KIND,
        mode: 'command',
        command: cmd,
        bounceIndex: index,
      },
    };
  }

  if (mode === 'skill') {
    const skillName = cleanSkill(skill);
    if (!skillName) throw new Error('Skill name is required to build a skill post-turn prompt.');
    const prompt = `use skill ${skillName} to review and improve the result of the previous turn. Apply any clear fixes directly and keep your summary concise.`;
    return {
      prompt,
      postTurnMeta: {
        kind: POST_TURN_META_KIND,
        mode: 'skill',
        skill: skillName,
        bounceIndex: 1,
      },
    };
  }

  throw new RangeError(`Unsupported post-turn bounce prompt mode: ${String(mode)}`);
}

/**
 * Pure decision function determining the next post-turn action with ironclad loop protection:
 *   - Command mode: never bounces when `bounceDepth >= maxBounces`.
 *   - Skill mode: never runs when `bounceDepth >= 1` or when the completed turn was itself a post-turn check.
 *
 * @param {{
 *   config?: unknown,
 *   turnSummary?: Record<string, unknown> | null,
 *   bounceDepth?: number,
 *   commandResult?: PostTurnCommandResult | null,
 * }} [input]
 * @returns {{
 *   action: 'none' | 'run-command' | 'enqueue-fix' | 'enqueue-skill',
 *   reason: string,
 *   command?: string,
 *   skill?: string,
 *   prompt?: string,
 *   meta?: PostTurnMeta,
 * }}
 */
function planPostTurnAction({ config, turnSummary = null, bounceDepth = 0, commandResult = null } = {}) {
  const cfg = normalizePostTurnConfig(config);
  if (cfg.mode === 'off') {
    return { action: 'none', reason: 'disabled' };
  }

  const summary = turnSummary && typeof turnSummary === 'object' ? turnSummary : null;
  if (summary && (summary.interrupted === true || summary.aborted === true || summary.cancelled === true)) {
    return { action: 'none', reason: 'turn-interrupted' };
  }
  if (summary && (summary.failed === true || summary.ok === false || Boolean(summary.error))) {
    return { action: 'none', reason: 'turn-failed' };
  }

  const summaryMeta = summary?.postTurnMeta && typeof summary.postTurnMeta === 'object'
    ? /** @type {Record<string, unknown>} */ (summary.postTurnMeta)
    : null;
  const isPostTurnTurn = summary?.isPostTurnCheck === true || summaryMeta?.kind === POST_TURN_META_KIND;
  const effectiveDepth = Math.max(
    nonNegInt(bounceDepth),
    nonNegInt(summary?.bounceDepth),
    nonNegInt(summaryMeta?.bounceIndex),
  );

  if (cfg.mode === 'skill') {
    if (!cfg.skill) {
      return { action: 'none', reason: 'missing-skill' };
    }
    if (effectiveDepth >= 1 || isPostTurnTurn) {
      return { action: 'none', reason: 'skill-recursion-blocked' };
    }
    if (cfg.onlySubstantive && !isSubstantiveTurn({ ...(summary || {}), mode: 'skill', onlySubstantive: true })) {
      return { action: 'none', reason: 'not-substantive' };
    }
    const built = buildPostTurnBouncePrompt({
      mode: 'skill',
      skill: cfg.skill,
      bounceIndex: 1,
      maxBounces: 1,
    });
    return {
      action: 'enqueue-skill',
      reason: 'invoke-skill',
      skill: cfg.skill,
      prompt: built.prompt,
      meta: built.postTurnMeta,
    };
  }

  // Command mode
  if (!cfg.command) {
    return { action: 'none', reason: 'missing-command' };
  }

  // Phase 2: command already ran -> decide whether to enqueue a bounded auto-fix bounce.
  if (commandResult && typeof commandResult === 'object') {
    if (commandResult.ok === true) {
      return { action: 'none', reason: 'command-passed' };
    }
    if (!cfg.autoFix) {
      return { action: 'none', reason: 'autofix-disabled' };
    }
    if (effectiveDepth >= cfg.maxBounces) {
      return { action: 'none', reason: 'max-bounces-reached' };
    }
    const nextBounceIndex = effectiveDepth + 1;
    const built = buildPostTurnBouncePrompt({
      mode: 'command',
      command: cfg.command,
      output: commandResult.output,
      exitCode: commandResult.exitCode,
      timedOut: commandResult.timedOut,
      bounceIndex: nextBounceIndex,
      maxBounces: cfg.maxBounces,
    });
    return {
      action: 'enqueue-fix',
      reason: 'command-failed-autofix',
      command: cfg.command,
      prompt: built.prompt,
      meta: built.postTurnMeta,
    };
  }

  // Phase 1: turn just completed -> decide whether to run the post-turn command.
  if (effectiveDepth > 0) {
    if (effectiveDepth >= cfg.maxBounces) {
      return { action: 'none', reason: 'max-bounces-reached' };
    }
    if (!cfg.autoFix) {
      return { action: 'none', reason: 'autofix-disabled' };
    }
    if (summaryMeta?.mode && summaryMeta.mode !== 'command') {
      return { action: 'none', reason: 'post-turn-recursion-blocked' };
    }
    return {
      action: 'run-command',
      reason: 'recheck-after-fix',
      command: cfg.command,
    };
  }

  if (isPostTurnTurn) {
    return { action: 'none', reason: 'post-turn-recursion-blocked' };
  }
  if (cfg.onlySubstantive && !isSubstantiveTurn({ ...(summary || {}), mode: 'command', onlySubstantive: true })) {
    return { action: 'none', reason: 'not-substantive' };
  }
  return {
    action: 'run-command',
    reason: 'run-post-turn-command',
    command: cfg.command,
  };
}

/**
 * Truncates a pill value cleanly to fit a compact composer chip.
 * @param {string} value
 * @param {number} [maxChars]
 * @returns {string}
 */
function compactPillValue(value, maxChars = PILL_VALUE_MAX_CHARS) {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Returns a concise composer pill label when a post-turn check is active, or `''` when off.
 * Examples: `"Check: npm test"`, `"After turn: ship-check"`.
 *
 * @param {unknown} config
 * @returns {string}
 */
function postTurnPillLabel(config) {
  const cfg = normalizePostTurnConfig(config);
  if (cfg.mode === 'command' && cfg.command) {
    return `Check: ${compactPillValue(cfg.command)}`;
  }
  if (cfg.mode === 'skill' && cfg.skill) {
    return `After turn: ${compactPillValue(cfg.skill)}`;
  }
  return '';
}

module.exports = {
  MODES,
  MAX_COMMAND_CHARS,
  MAX_SKILL_CHARS,
  MAX_BOUNCES_LIMIT,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_CHARS,
  SUBSTANTIVE_PROSE_MIN_CHARS,
  POST_TURN_META_KIND,
  normalizePostTurnConfig,
  createPostTurnStore,
  isSubstantiveTurn,
  runPostTurnCommand,
  buildPostTurnBouncePrompt,
  planPostTurnAction,
  postTurnPillLabel,
};
