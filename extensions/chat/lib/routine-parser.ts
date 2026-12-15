'use strict';

// Deterministic Markdown -> Routine IR v1 compiler (LOOP-05).
// Zero external dependencies; matches rust/protocol/schema/routine.schema.json.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STEP_HEADING_RE = /^##\s+\[(turn|split|merge|gate)\]\s+([A-Za-z0-9._-]+)(?:\s*:\s*(.*))?$/;
const LANE_HEADING_RE = /^###\s+([A-Za-z0-9._-]+)(?:\s*:\s*(.*))?$/;
const DIRECTIVE_RE = /^>\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/;
const SINGLE_TEXT_FENCE_RE = /^```(?:text|prompt)\n([\s\S]*?)\n```$/;

const DEFAULTS = Object.freeze({
  model: 'auto',
  maxParallel: 3,
  maxTurns: 24,
  maxWallMinutes: 120,
  maxRetries: 2,
  worktreeMode: 'isolated',
});

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function slugId(raw, fallback = 'routine') {
  const s = String(raw || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return s || fallback;
}

function parseIntInRange(raw, min, max, fallback = null) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return NaN;
  return n;
}

function parseCsv(raw) {
  return String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function stripQuotes(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}

function unwrapPromptBody(rawBody) {
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return '';
  const m = trimmed.match(SINGLE_TEXT_FENCE_RE);
  return m ? m[1].trim() : trimmed;
}

/** Converts a POSIX glob (`*`, `**`, `?`) into a RegExp and tests a normalized relative path. */
function globMatch(filePath, pattern) {
  const normFile = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const normPat = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normPat) return false;
  let re = '^';
  for (let i = 0; i < normPat.length; i++) {
    const ch = normPat[i];
    if (ch === '*') {
      if (normPat[i + 1] === '*') {
        if (normPat[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  re += '$';
  return new RegExp(re).test(normFile);
}

/** Checks a list of changed repo-relative files against optional `allow` and `deny` glob arrays. */
function verifyPathScope(files, { allow = [], deny = [] } = {}) {
  const violations = [];
  for (const rawFile of files || []) {
    const file = String(rawFile || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!file) continue;
    if (allow.length > 0 && !allow.some((pat) => globMatch(file, pat))) {
      violations.push(`Outside allowlist: ${file}`);
      continue;
    }
    if (deny.length > 0 && deny.some((pat) => globMatch(file, pat))) {
      violations.push(`Matches denylist: ${file}`);
    }
  }
  return { ok: violations.length === 0, violations };
}

/** Expands `${VAR}` placeholders in an env map using `vars` (single-pass, safe). */
function expandEnvTemplates(envMap, vars = {}) {
  const out = {};
  for (const [k, raw] of Object.entries(envMap || {})) {
    out[k] = String(raw ?? '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => (
      Object.prototype.hasOwnProperty.call(vars, name) && vars[name] !== undefined && vars[name] !== null
        ? String(vars[name])
        : match
    ));
  }
  return out;
}

/** Deterministic SHA-256 fingerprint covering every shell command and env map in gate steps. */
function gateTrustFingerprint(routine) {
  const gates = (routine?.steps || []).filter((s) => s.kind === 'gate');
  if (!gates.length) return null;
  const payload = {
    version: 1,
    defaultEnv: Object.keys(routine?.defaults?.env || {}).sort().map((k) => [k, routine.defaults.env[k]]),
    gates: gates.map((g) => ({
      id: g.id,
      commands: g.commands,
      env: Object.keys(g.env || {}).sort().map((k) => [k, g.env[k]]),
      timeoutMinutes: g.timeoutMinutes ?? null,
    })),
  };
  return sha256(JSON.stringify(payload));
}

function resolvePromptFile(promptFile, { baseDir, readFile }) {
  if (!baseDir) throw new Error(`Cannot resolve prompt file "${promptFile}" without a base directory.`);
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, promptFile);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Prompt file "${promptFile}" escapes the routine folder.`);
  }
  const reader = typeof readFile === 'function' ? readFile : (p) => fs.readFileSync(p, 'utf8');
  return String(reader(resolved) || '').trim();
}

function parseDirectives(lines, startLineIdx, errors) {
  const directives = new Map();
  const multi = new Map();
  let i = startLineIdx;
  let seenDirective = false;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      if (!seenDirective) { i++; continue; }
      i++;
      break;
    }
    const m = line.match(DIRECTIVE_RE);
    if (!m) break;
    seenDirective = true;
    const key = m[1].trim();
    const val = m[2].trim();
    directives.set(key, { value: val, line: i + 1 });
    if (!multi.has(key)) multi.set(key, []);
    multi.get(key).push({ value: val, line: i + 1 });
    i++;
  }
  return { directives, multi, bodyLines: lines.slice(i), bodyStartLine: i + 1 };
}

function extractEnvFromMap(map) {
  const env = {};
  for (const [k, entry] of map.entries()) {
    if (k.startsWith('env.')) {
      const envKey = k.slice(4).trim();
      if (envKey) env[envKey] = stripQuotes(entry.value);
    }
  }
  return env;
}

/**
 * Compiles a Markdown routine file into the frozen Routine IR v1.
 * @returns {{ ok: boolean, routine: object | null, errors: Array<{ line: number, col: number, message: string }> }}
 */
function parseRoutineMarkdown(markdown, { sourcePath = null, baseDir = null, readFile = null } = {}) {
  const normalized = String(markdown || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const errors = [];
  const addErr = (line, col, message) => errors.push({ line, col, message });

  let cursor = 0;
  const fm = new Map();
  // Optional leading frontmatter
  if (lines[0]?.trim() === '---') {
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') { end = i; break; }
    }
    if (end < 0) {
      addErr(1, 1, 'Unterminated frontmatter block (missing closing "---").');
    } else {
      for (let i = 1; i < end; i++) {
        const raw = lines[i].trim();
        if (!raw || raw.startsWith('#')) continue;
        const colon = raw.indexOf(':');
        if (colon <= 0) {
          addErr(i + 1, 1, `Invalid frontmatter entry "${raw}". Expected "key: value".`);
          continue;
        }
        const key = raw.slice(0, colon).trim();
        const value = raw.slice(colon + 1).trim();
        fm.set(key, { value, line: i + 1 });
      }
      cursor = end + 1;
    }
  }

  const getFm = (k) => (fm.has(k) ? stripQuotes(fm.get(k).value) : null);
  const defaultEnv = extractEnvFromMap(fm);

  const maxParallel = parseIntInRange(getFm('maxParallel'), 1, 6, DEFAULTS.maxParallel);
  if (Number.isNaN(maxParallel)) addErr(fm.get('maxParallel').line, 1, 'maxParallel must be an integer between 1 and 6.');
  const maxTurns = parseIntInRange(getFm('maxTurns'), 1, 100, DEFAULTS.maxTurns);
  if (Number.isNaN(maxTurns)) addErr(fm.get('maxTurns').line, 1, 'maxTurns must be an integer between 1 and 100.');
  const maxWallMinutes = parseIntInRange(getFm('maxWallMinutes'), 1, 1440, DEFAULTS.maxWallMinutes);
  if (Number.isNaN(maxWallMinutes)) addErr(fm.get('maxWallMinutes').line, 1, 'maxWallMinutes must be an integer between 1 and 1440.');
  const maxRetries = parseIntInRange(getFm('maxRetries'), 0, 10, DEFAULTS.maxRetries);
  if (Number.isNaN(maxRetries)) addErr(fm.get('maxRetries').line, 1, 'maxRetries must be an integer between 0 and 10.');
  const worktreeModeRaw = getFm('worktreeMode') || DEFAULTS.worktreeMode;
  if (!['isolated', 'shared'].includes(worktreeModeRaw)) {
    addErr(fm.get('worktreeMode')?.line || 1, 1, `Invalid worktreeMode "${worktreeModeRaw}". Expected "isolated" or "shared".`);
  }

  let schedule = null;
  if (fm.has('schedule.everyMinutes')) {
    const everyMinutes = Number(getFm('schedule.everyMinutes'));
    if (!Number.isFinite(everyMinutes) || everyMinutes < 1 || everyMinutes > 1440) {
      addErr(fm.get('schedule.everyMinutes').line, 1, 'schedule.everyMinutes must be between 1 and 1440.');
    } else {
      const maxRuns = parseIntInRange(getFm('schedule.maxRuns'), 1, 500, 24);
      if (Number.isNaN(maxRuns)) addErr(fm.get('schedule.maxRuns').line, 1, 'schedule.maxRuns must be an integer between 1 and 500.');
      schedule = {
        everyMinutes,
        maxRuns: Number.isNaN(maxRuns) ? 24 : maxRuns,
        expiresAt: getFm('schedule.expiresAt') || null,
      };
    }
  }

  let budget = null;
  const budgetKeys = ['budget.maxTokens', 'budget.maxUsd', 'budget.reservePercent', 'budget.editorReservePercent', 'budget.hourlyTokens'];
  if (budgetKeys.some((k) => fm.has(k))) {
    const parseBudgetNum = (key, max) => {
      if (!fm.has(key)) return null;
      const n = Number(getFm(key));
      if (!Number.isFinite(n) || n < 0 || n > max) {
        addErr(fm.get(key).line, 1, `${key} must be a number between 0 and ${max}.`);
        return NaN;
      }
      return n;
    };
    const maxTokens = parseBudgetNum('budget.maxTokens', 100_000_000);
    const maxUsd = parseBudgetNum('budget.maxUsd', 10_000);
    const reservePercent = parseBudgetNum('budget.reservePercent', 95);
    const editorReservePercent = parseBudgetNum('budget.editorReservePercent', 95);
    const hourlyTokens = parseBudgetNum('budget.hourlyTokens', 100_000_000);
    budget = {
      maxTokens: Number.isNaN(maxTokens) ? null : maxTokens,
      maxUsd: Number.isNaN(maxUsd) ? null : maxUsd,
      reservePercent: Number.isNaN(reservePercent) ? null : reservePercent,
      editorReservePercent: Number.isNaN(editorReservePercent) ? null : editorReservePercent,
      hourlyTokens: Number.isNaN(hourlyTokens) ? null : hourlyTokens,
    };
  }

  // Locate step sections (`## [...]`), skipping headings inside fenced code blocks.
  const stepBlocks = [];
  let inFence = false;
  let preambleLines = [];
  for (let i = cursor; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line.trim())) inFence = !inFence;
    if (!inFence && line.startsWith('## ')) {
      const m = line.match(STEP_HEADING_RE);
      if (!m) {
        addErr(i + 1, 1, `Invalid step heading "${line.trim()}". Expected "## [turn|split|merge|gate] <id>: <title>".`);
        continue;
      }
      stepBlocks.push({ kind: m[1], id: m[2], title: (m[3] || m[2]).trim(), headingLine: i + 1, start: i + 1, end: lines.length });
      if (stepBlocks.length > 1) stepBlocks[stepBlocks.length - 2].end = i;
    } else if (!stepBlocks.length) {
      preambleLines.push(line);
    }
  }

  if (!stepBlocks.length) {
    addErr(cursor + 1, 1, 'Routine must define at least one step heading ("## [turn|split|merge|gate] <id>: <title>").');
  }

  const effectiveBaseDir = baseDir || (sourcePath ? path.dirname(sourcePath) : null);
  const seenStepIds = new Set();
  const seenLaneIds = new Set();
  let lastSplitLaneIds = [];
  const steps = [];

  for (const blk of stepBlocks) {
    if (seenStepIds.has(blk.id)) addErr(blk.headingLine, 1, `Duplicate step id "${blk.id}".`);
    seenStepIds.add(blk.id);
    const slice = lines.slice(blk.start, blk.end);

    if (blk.kind === 'turn') {
      const { directives, bodyLines } = parseDirectives(slice, 0, errors);
      const getD = (k) => (directives.has(k) ? stripQuotes(directives.get(k).value) : null);
      const wt = getD('worktree') || 'shared';
      if (!['isolated', 'shared'].includes(wt)) addErr(blk.headingLine + directives.get('worktree').line, 1, `Invalid worktree "${wt}".`);
      const retries = parseIntInRange(getD('retries'), 0, 5, null);
      if (Number.isNaN(retries)) addErr(blk.headingLine + directives.get('retries').line, 1, 'retries must be an integer 0..5.');
      const timeoutMinutes = parseIntInRange(getD('timeoutMinutes'), 1, 240, null);
      if (Number.isNaN(timeoutMinutes)) addErr(blk.headingLine + directives.get('timeoutMinutes').line, 1, 'timeoutMinutes must be an integer 1..240.');
      const promptFile = getD('prompt');
      let prompt = unwrapPromptBody(bodyLines.join('\n'));
      if (promptFile) {
        try { prompt = resolvePromptFile(promptFile, { baseDir: effectiveBaseDir, readFile }); } catch (e) { addErr(blk.headingLine + directives.get('prompt').line, 1, e.message); }
      }
      if (!prompt) addErr(blk.headingLine, 1, `Turn step "${blk.id}" must have a non-empty prompt body or "> prompt: ./file.md".`);
      steps.push({
        kind: 'turn',
        id: blk.id,
        title: blk.title,
        model: getD('model') || null,
        worktree: wt === 'isolated' ? 'isolated' : 'shared',
        allow: parseCsv(getD('allow')),
        deny: parseCsv(getD('deny')),
        env: extractEnvFromMap(directives),
        retries: Number.isNaN(retries) ? null : retries,
        timeoutMinutes: Number.isNaN(timeoutMinutes) ? null : timeoutMinutes,
        prompt,
        promptFile: promptFile || null,
      });
      continue;
    }

    if (blk.kind === 'split') {
      // Split-level directives appear before the first `### <lane>` heading.
      const laneStarts = [];
      let fence = false;
      for (let i = 0; i < slice.length; i++) {
        if (/^```/.test(slice[i].trim())) fence = !fence;
        if (!fence && slice[i].startsWith('### ')) {
          const lm = slice[i].match(LANE_HEADING_RE);
          if (!lm) {
            addErr(blk.start + i + 1, 1, `Invalid lane heading "${slice[i].trim()}". Expected "### <laneId>: <title>".`);
            continue;
          }
          laneStarts.push({ id: lm[1], title: (lm[2] || lm[1]).trim(), headingLine: blk.start + i + 1, start: i + 1, end: slice.length });
          if (laneStarts.length > 1) laneStarts[laneStarts.length - 2].end = i;
        }
      }
      const headerSlice = laneStarts.length ? slice.slice(0, laneStarts[0].start - 1) : slice;
      const { directives: splitDirs } = parseDirectives(headerSlice, 0, errors);
      const getSD = (k) => (splitDirs.has(k) ? stripQuotes(splitDirs.get(k).value) : null);
      const stepMaxPar = parseIntInRange(getSD('maxParallel'), 1, 6, null);
      if (Number.isNaN(stepMaxPar)) addErr(blk.headingLine + splitDirs.get('maxParallel').line, 1, 'maxParallel must be an integer 1..6.');
      const onFail = getSD('onFail') || 'pause';
      if (!['pause', 'abort'].includes(onFail)) addErr(blk.headingLine + splitDirs.get('onFail').line, 1, `Invalid onFail "${onFail}". Expected "pause" or "abort".`);

      if (!laneStarts.length) {
        addErr(blk.headingLine, 1, `Split step "${blk.id}" must define at least one lane ("### <laneId>: <title>").`);
      }

      const lanes = [];
      for (const l of laneStarts) {
        if (seenLaneIds.has(l.id)) addErr(l.headingLine, 1, `Duplicate lane id "${l.id}".`);
        seenLaneIds.add(l.id);
        const lSlice = slice.slice(l.start, l.end);
        const { directives: lDirs, bodyLines } = parseDirectives(lSlice, 0, errors);
        const getLD = (k) => (lDirs.has(k) ? stripQuotes(lDirs.get(k).value) : null);
        const wt = getLD('worktree') || 'isolated';
        if (!['isolated', 'shared'].includes(wt)) addErr(l.headingLine + lDirs.get('worktree').line, 1, `Invalid worktree "${wt}".`);
        const retries = parseIntInRange(getLD('retries'), 0, 5, null);
        if (Number.isNaN(retries)) addErr(l.headingLine + lDirs.get('retries').line, 1, 'retries must be an integer 0..5.');
        const timeoutMinutes = parseIntInRange(getLD('timeoutMinutes'), 1, 240, null);
        if (Number.isNaN(timeoutMinutes)) addErr(l.headingLine + lDirs.get('timeoutMinutes').line, 1, 'timeoutMinutes must be an integer 1..240.');
        const promptFile = getLD('prompt');
        let prompt = unwrapPromptBody(bodyLines.join('\n'));
        if (promptFile) {
          try { prompt = resolvePromptFile(promptFile, { baseDir: effectiveBaseDir, readFile }); } catch (e) { addErr(l.headingLine + lDirs.get('prompt').line, 1, e.message); }
        }
        if (!prompt) addErr(l.headingLine, 1, `Lane "${l.id}" in split "${blk.id}" must have a non-empty prompt body or "> prompt: ./file.md".`);
        lanes.push({
          id: l.id,
          title: l.title,
          model: getLD('model') || null,
          worktree: wt === 'shared' ? 'shared' : 'isolated',
          allow: parseCsv(getLD('allow')),
          deny: parseCsv(getLD('deny')),
          env: extractEnvFromMap(lDirs),
          retries: Number.isNaN(retries) ? null : retries,
          timeoutMinutes: Number.isNaN(timeoutMinutes) ? null : timeoutMinutes,
          prompt,
          promptFile: promptFile || null,
        });
      }
      lastSplitLaneIds = lanes.map((l) => l.id);
      steps.push({
        kind: 'split',
        id: blk.id,
        title: blk.title,
        maxParallel: Number.isNaN(stepMaxPar) ? null : stepMaxPar,
        onFail: onFail === 'abort' ? 'abort' : 'pause',
        lanes,
      });
      continue;
    }

    if (blk.kind === 'merge') {
      const { directives, bodyLines } = parseDirectives(slice, 0, errors);
      const getD = (k) => (directives.has(k) ? stripQuotes(directives.get(k).value) : null);
      const from = directives.has('from') ? parseCsv(getD('from')) : [...lastSplitLaneIds];
      if (!from.length) {
        addErr(blk.headingLine, 1, `Merge step "${blk.id}" has no lanes to merge (add "> from: w1, w2" or place after a [split] step).`);
      } else {
        for (const id of from) {
          if (!seenLaneIds.has(id)) addErr(blk.headingLine, 1, `Merge step "${blk.id}" references unknown lane "${id}".`);
        }
      }
      const strategy = getD('strategy') || 'no-ff';
      if (!['no-ff', 'squash'].includes(strategy)) addErr(blk.headingLine + directives.get('strategy').line, 1, `Invalid merge strategy "${strategy}". Expected "no-ff" or "squash".`);
      const onConflict = getD('onConflict') || 'pause';
      if (!['pause', 'abort'].includes(onConflict)) addErr(blk.headingLine + directives.get('onConflict').line, 1, `Invalid onConflict "${onConflict}". Expected "pause" or "abort".`);
      const body = unwrapPromptBody(bodyLines.join('\n'));
      steps.push({
        kind: 'merge',
        id: blk.id,
        title: blk.title,
        from,
        strategy: strategy === 'squash' ? 'squash' : 'no-ff',
        onConflict: onConflict === 'abort' ? 'abort' : 'pause',
        prompt: body || null,
      });
      continue;
    }

    if (blk.kind === 'gate') {
      const { directives, multi } = parseDirectives(slice, 0, errors);
      const getD = (k) => (directives.has(k) ? stripQuotes(directives.get(k).value) : null);
      const cmdEntries = [...(multi.get('cmd') || []), ...(multi.get('command') || [])];
      const commands = cmdEntries.map((e) => stripQuotes(e.value)).filter(Boolean);
      if (!commands.length) addErr(blk.headingLine, 1, `Gate step "${blk.id}" must declare at least one "> cmd: <command>" directive.`);
      const onFail = getD('onFail') || 'pause';
      if (!['pause', 'retry', 'abort'].includes(onFail)) addErr(blk.headingLine + directives.get('onFail').line, 1, `Invalid gate onFail "${onFail}". Expected "pause", "retry", or "abort".`);
      const retries = parseIntInRange(getD('retries'), 0, 5, null);
      if (Number.isNaN(retries)) addErr(blk.headingLine + directives.get('retries').line, 1, 'retries must be an integer 0..5.');
      const timeoutMinutes = parseIntInRange(getD('timeoutMinutes'), 1, 120, null);
      if (Number.isNaN(timeoutMinutes)) addErr(blk.headingLine + directives.get('timeoutMinutes').line, 1, 'timeoutMinutes must be an integer 1..120.');
      steps.push({
        kind: 'gate',
        id: blk.id,
        title: blk.title,
        commands,
        env: extractEnvFromMap(directives),
        onFail: ['pause', 'retry', 'abort'].includes(onFail) ? onFail : 'pause',
        retries: Number.isNaN(retries) ? null : retries,
        timeoutMinutes: Number.isNaN(timeoutMinutes) ? null : timeoutMinutes,
      });
    }
  }

  if (errors.length > 0) return { ok: false, routine: null, errors };

  const fallbackTitle = sourcePath ? path.basename(sourcePath, path.extname(sourcePath)) : 'Untitled Routine';
  const title = getFm('title') || fallbackTitle;
  const id = slugId(getFm('id') || title);
  const description = getFm('description') || preambleLines.join('\n').trim();

  const routine = {
    version: 1,
    id,
    title,
    description,
    sourcePath: sourcePath || null,
    sourceHash: sha256(normalized),
    baseBranch: getFm('baseBranch') || null,
    stagingBranch: getFm('stagingBranch') || null,
    defaults: {
      model: getFm('model') || DEFAULTS.model,
      maxParallel,
      maxTurns,
      maxWallMinutes,
      maxRetries,
      worktreeMode: worktreeModeRaw,
      env: defaultEnv,
    },
    schedule,
    ...(budget ? { budget } : {}),
    steps,
  };
  return { ok: true, routine, errors: [] };
}

/** Compiles an ad-hoc parallel queue split (composer UI / clanker-ctl) into Routine IR v1. */
function compileAdHocSplit({
  id = null,
  title = 'Parallel Split',
  lanes = [],
  merge = true,
  mergeStrategy = 'no-ff',
  gateCommands = [],
  baseBranch = null,
  defaults = {},
}: Record<string, any> = {}) {
  const cleanLanes = (Array.isArray(lanes) ? lanes : []).map((lane, idx) => ({
    id: slugId(lane.id || `lane-${idx + 1}`, `lane-${idx + 1}`),
    title: String(lane.title || `Lane ${idx + 1}`).trim().slice(0, 200),
    model: lane.model || null,
    worktree: lane.worktree === 'shared' ? 'shared' : 'isolated',
    allow: Array.isArray(lane.allow) ? lane.allow.filter(Boolean) : [],
    deny: Array.isArray(lane.deny) ? lane.deny.filter(Boolean) : [],
    env: lane.env && typeof lane.env === 'object' ? { ...lane.env } : {},
    retries: Number.isInteger(lane.retries) ? lane.retries : null,
    timeoutMinutes: Number.isInteger(lane.timeoutMinutes) ? lane.timeoutMinutes : null,
    prompt: String(lane.prompt || lane.text || '').trim(),
    promptFile: null,
  })).filter((l) => l.prompt);

  if (!cleanLanes.length) throw new Error('At least one non-empty lane is required.');

  const steps: Array<Record<string, any>> = [{
    kind: 'split',
    id: 'split-1',
    title: String(title || 'Parallel Split').trim(),
    maxParallel: Math.min(6, Math.max(1, Number(defaults.maxParallel) || cleanLanes.length)),
    onFail: 'pause',
    lanes: cleanLanes,
  }];
  if (merge) {
    steps.push({
      kind: 'merge',
      id: 'merge-1',
      title: 'Merge parallel branches into staging',
      from: cleanLanes.map((l) => l.id),
      strategy: mergeStrategy === 'squash' ? 'squash' : 'no-ff',
      onConflict: 'pause',
      prompt: null,
    });
  }
  const cleanCmds = (Array.isArray(gateCommands) ? gateCommands : []).map((c) => String(c || '').trim()).filter(Boolean);
  if (cleanCmds.length) {
    steps.push({
      kind: 'gate',
      id: 'gate-1',
      title: 'Verify staging trunk',
      commands: cleanCmds,
      env: {},
      onFail: 'pause',
      retries: null,
      timeoutMinutes: 15,
    });
  }

  const routine = {
    version: 1,
    id: slugId(id || title || 'split', 'split'),
    title: String(title || 'Parallel Split').trim(),
    description: '',
    sourcePath: null,
    sourceHash: sha256(JSON.stringify({ title, steps })),
    baseBranch: baseBranch || null,
    stagingBranch: null,
    defaults: {
      model: defaults.model || DEFAULTS.model,
      maxParallel: Math.min(6, Math.max(1, Number(defaults.maxParallel) || DEFAULTS.maxParallel)),
      maxTurns: Math.min(100, Math.max(1, Number(defaults.maxTurns) || DEFAULTS.maxTurns)),
      maxWallMinutes: Math.min(1440, Math.max(1, Number(defaults.maxWallMinutes) || DEFAULTS.maxWallMinutes)),
      maxRetries: Math.min(10, Math.max(0, Number(defaults.maxRetries ?? DEFAULTS.maxRetries))),
      worktreeMode: defaults.worktreeMode === 'shared' ? 'shared' : 'isolated',
      env: defaults.env && typeof defaults.env === 'object' ? { ...defaults.env } : {},
    },
    schedule: null,
    steps,
  };
  return routine;
}

module.exports = {
  DEFAULTS,
  parseRoutineMarkdown,
  compileAdHocSplit,
  gateTrustFingerprint,
  globMatch,
  verifyPathScope,
  expandEnvTemplates,
  sha256,
  slugId,
};
