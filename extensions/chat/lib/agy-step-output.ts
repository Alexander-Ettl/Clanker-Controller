'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * What agy keeps on disk about a conversation, which its headless stream does not repeat. The stream says a tool step started and
 * ended; the result of the step, and the background tasks (`run_command` that outlived its wait, managed with `manage_task`),
 * live under <brain>/<conversation id>/.system_generated/:
 *   steps/<step index>/output.txt  the step's result (when the step produced one)
 *   tasks/task-<n>.log             what a background task has printed so far
 *   logs/transcript_full.jsonl     every step, one JSON line each (the fallback when the step has no output.txt)
 * Read here so a Gemini card can show its result like Claude's and Codex's, and a ManageTask card can say which task it means.
 */
const ROOT_DIRS = ['antigravity-cli', 'antigravity-ide'];
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_READ = 256 * 1024; // of a step's result; a longer one arrives as a preview and the card fetches the rest when opened
const TRANSCRIPT_TAIL = 768 * 1024; // how far back from the end of the transcript to look for a step

const at = (x) => (typeof x === 'string' ? x : '');

function brainDir(conversationId, home = os.homedir()) {
  if (!ID.test(at(conversationId))) return null;
  for (const root of ROOT_DIRS) {
    const dir = path.join(home, '.gemini', root, 'brain', conversationId, '.system_generated');
    try { if (fs.statSync(dir).isDirectory()) return dir; } catch { /* not in this root */ }
  }
  return null;
}

/** The first `max` bytes of a file, or its last `max` bytes with `fromEnd`. */
function readPart(file, max, fromEnd = false) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, max), start = fromEnd ? size - length : 0;
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, start);
    return { text: buffer.toString('utf8'), whole: length === size };
  } finally { fs.closeSync(fd); }
}

/** A result without the "Created At / Completed At" lines agy puts on top of it. */
function cleanResult(text) {
  return at(text).replace(/\r\n/g, '\n').split('\n').filter((line) => !/^(Created|Completed) At:/.test(line)).join('\n').trim();
}

/** "…task id: <conversation>/task-262\nTask Description: <command>\nTask logs are available at…" -> { id, description }. */
function parseBackgroundTask(text) {
  const id = /background task with task id:\s*(\S+)/.exec(text)?.[1];
  if (!id) return null;
  const description = /Task Description:\s*([\s\S]*?)\n(?:Task logs are available|Log output:|Log:)/.exec(text)?.[1]?.trim() || '';
  return { id, description };
}

/**
 * The result of one step of a conversation: { text, task } or null while agy has not written it. `task` is set when the step started
 * a background task. Never throws; a missing file or an unknown agy layout is just "nothing to show".
 */
function readStepResult(conversationId, stepIndex, { home }: Record<string, any> = {}) {
  const dir = brainDir(conversationId, home);
  if (!dir || !Number.isSafeInteger(stepIndex) || stepIndex < 0) return null;
  let text = null;
  try { text = readPart(path.join(dir, 'steps', String(stepIndex), 'output.txt'), MAX_READ).text; } catch { /* no output file for this step */ }
  if (text === null) {
    try {
      const { text: tail, whole } = readPart(path.join(dir, 'logs', 'transcript_full.jsonl'), TRANSCRIPT_TAIL, true);
      const lines = tail.split('\n');
      if (!whole) lines.shift(); // starts mid-line
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes(`"step_index":${stepIndex},`) && !lines[i].includes(`"step_index": ${stepIndex},`)) continue;
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        if (entry?.step_index === stepIndex && entry.type === 'GENERIC' && typeof entry.content === 'string') { text = entry.content; break; }
      }
    } catch { /* no transcript either */ }
  }
  if (text === null) return null;
  return { text: cleanResult(text), task: parseBackgroundTask(text) };
}

/**
 * Reads an `ERROR_MESSAGE` step's text from agy's transcript (`logs/transcript.jsonl` or `logs/transcript_full.jsonl`).
 * agy emits `step_update` with `step_type: "error_message"` without the error string; the actual API error lives here.
 */
function readStepError(conversationId, stepIndex, { home }: Record<string, any> = {}) {
  const dir = brainDir(conversationId, home);
  if (!dir || !Number.isSafeInteger(stepIndex) || stepIndex < 0) return null;
  for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) {
    try {
      const { text: tail, whole } = readPart(path.join(dir, 'logs', name), TRANSCRIPT_TAIL, true);
      const lines = tail.split('\n');
      if (!whole) lines.shift();
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes(`"step_index":${stepIndex},`) && !lines[i].includes(`"step_index": ${stepIndex},`)) continue;
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        if (entry?.step_index === stepIndex && (entry.type === 'ERROR_MESSAGE' || entry.status === 'ERROR')) {
          const msg = at(entry.error).trim() || at(entry.content).trim();
          if (msg) return msg;
        }
      }
    } catch { /* try next transcript file */ }
  }
  return null;
}

/** The number that ends a task id: "<conversation>/task-262" -> "task-262". */
const shortTaskId = (id) => at(id).split('/').pop();

/** The last (or with `head` the first) `lines` lines a background task has printed, '' when there is none. */
function readTaskLog(conversationId, taskId, { home, lines = 12, head = false }: Record<string, any> = {}) {
  const dir = brainDir(conversationId, home);
  const name = shortTaskId(taskId);
  if (!dir || !/^task-\d+$/.test(name)) return '';
  try {
    const { text } = readPart(path.join(dir, 'tasks', `${name}.log`), 32 * 1024, !head);
    const kept = text.replace(/\r\n/g, '\n').split('\n').map((line) => line.slice(line.lastIndexOf('\r') + 1)).filter((line) => line.trim());
    return (head ? kept.slice(0, lines) : kept.slice(-lines)).join('\n'); // head: how it began (what it is), else how it is doing
  } catch { return ''; }
}

// Setup lines a command opens with that say nothing about what it does: PATH exports, cd, shell options, comments.
const PREAMBLE = /^(export\s+\w+=|\$env:\w+\s*=|set\s+-|cd\s|pushd\s|source\s|\.\s|#|unset\s)/i;

/** One line to call a task by: the first real line of what it runs, else of what it has printed. */
function taskLabel(description, log) {
  const lines = (at(description) || at(log)).split('\n').map((l) => l.trim()).filter(Boolean);
  const line = (lines.find((l) => !PREAMBLE.test(l)) || lines[0] || '').replace(/\s*<<-?\s*['"]?\w+['"]?\s*$/, '');
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
}

/**
 * What a background task runs, from the step that started it. That step stays RUNNING in agy's transcript while the task lives,
 * so its result never arrives as a finished step; without this the card fell back to the task's first line of output.
 */
function findTaskDescription(conversationId, taskId, { home }: Record<string, any> = {}) {
  const dir = brainDir(conversationId, home);
  if (!dir || !at(taskId)) return '';
  try {
    const { text: tail, whole } = readPart(path.join(dir, 'logs', 'transcript_full.jsonl'), TRANSCRIPT_TAIL, true);
    const lines = tail.split('\n');
    if (!whole) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes(`task id: ${taskId}`)) continue;
      let entry;
      try { entry = JSON.parse(lines[i]); } catch { continue; }
      const task = parseBackgroundTask(at(entry?.content));
      if (task?.id === taskId) return task.description;
    }
  } catch { /* no transcript */ }
  return '';
}

const SUBAGENT_SYS_ERR_RE = /The subagent\s+(.+?)\s+\(([^)]+)\)\s+with id\s+"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"\s+encountered an error[^:\n]*:\s*([\s\S]+?)(?:\n<\/SYSTEM_MESSAGE>|$)/i;
const SUBAGENT_ROLE_MENTION_RE = /The subagent\s+(.+?)\s+\([^)]+\)\s+with id\s+"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;
const QUOTA_RESET_RE = /Resets in\s+([0-9hms\s]+?)(?:\.|$)/i;

function transcriptFilePath(conversationId, { home }: Record<string, any> = {}) {
  const dir = brainDir(conversationId, home);
  if (!dir) return null;
  for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) {
    const file = path.join(dir, 'logs', name);
    try { if (fs.statSync(file).isFile()) return file; } catch { /* try next */ }
  }
  return null;
}

function parseSubagentErrorSystemMessage(content) {
  const match = SUBAGENT_SYS_ERR_RE.exec(at(content));
  if (!match) return null;
  const role = match[1].trim();
  const subagentType = match[2].trim();
  const conversationId = match[3].trim();
  const error = match[4].replace(/\s+/g, ' ').trim();
  if (!role || !conversationId || !error) return null;
  return { role, subagentType, conversationId, error };
}

function formatSubagentErrorNotice(role, error) {
  const cleanRole = at(role).trim();
  const who = cleanRole ? `Subagent "${cleanRole}"` : 'Subagent';
  const err = at(error).replace(/\s+/g, ' ').trim();
  const upper = err.toUpperCase();
  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA REACHED') || upper.includes('HTTP 429') || upper.includes('CODE 429')) {
    const reset = QUOTA_RESET_RE.exec(err)?.[1]?.trim();
    return reset ? `${who} hit Gemini quota limit (resets in ${reset}).` : `${who} hit Gemini quota limit.`;
  }
  return `${who} failed: ${err.slice(0, 260)}`;
}

function formatSubagentErrorShort(error) {
  const err = at(error).replace(/\s+/g, ' ').trim();
  const upper = err.toUpperCase();
  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA REACHED') || upper.includes('HTTP 429') || upper.includes('CODE 429')) {
    const reset = QUOTA_RESET_RE.exec(err)?.[1]?.trim();
    return reset ? `Quota limit (resets in ${reset})` : 'Quota limit reached';
  }
  return err.length > 80 ? `${err.slice(0, 79)}…` : err;
}

function extractSubagentRolesFromText(text) {
  const raw = at(text);
  const out = [];
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const items = JSON.parse(raw.slice(start, end + 1));
      if (Array.isArray(items)) {
        for (const item of items) {
          const cid = at(item?.conversationId).trim();
          const role = at(item?.role).trim();
          if (ID.test(cid) && role) out.push([cid, role]);
        }
      }
    } catch { /* not a JSON list */ }
  }
  SUBAGENT_ROLE_MENTION_RE.lastIndex = 0;
  let m;
  while ((m = SUBAGENT_ROLE_MENTION_RE.exec(raw)) !== null) {
    const role = m[1].trim();
    const cid = m[2].trim();
    if (role && ID.test(cid)) out.push([cid, role]);
  }
  return out;
}

function readStepSystemMessage(conversationId, stepIndex, { home }: Record<string, any> = {}) {
  const dir = brainDir(conversationId, home);
  if (!dir || !Number.isSafeInteger(stepIndex) || stepIndex < 0) return null;
  for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) {
    try {
      const { text: tail, whole } = readPart(path.join(dir, 'logs', name), TRANSCRIPT_TAIL, true);
      const lines = tail.split('\n');
      if (!whole) lines.shift();
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes(`"step_index":${stepIndex},`) && !lines[i].includes(`"step_index": ${stepIndex},`)) continue;
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        if (entry?.step_index === stepIndex && entry.type === 'SYSTEM_MESSAGE' && typeof entry.content === 'string') {
          const msg = entry.content.trim();
          if (msg) return msg;
        }
      }
    } catch { /* try next transcript file */ }
  }
  return null;
}

function findSubagentRole(conversationId, subagentId, { home }: Record<string, any> = {}) {
  if (!ID.test(at(subagentId))) return '';
  const dir = brainDir(conversationId, home);
  if (!dir) return '';
  const target = subagentId.toLowerCase();
  for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) {
    try {
      const { text: tail, whole } = readPart(path.join(dir, 'logs', name), TRANSCRIPT_TAIL, true);
      const lines = tail.split('\n');
      if (!whole) lines.shift();
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].toLowerCase().includes(target)) continue;
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        for (const [cid, role] of extractSubagentRolesFromText(entry?.content)) {
          if (cid.toLowerCase() === target && role) return role;
        }
      }
    } catch { /* try next transcript file */ }
  }
  return '';
}

module.exports = {
  brainDir,
  transcriptFilePath,
  readStepResult,
  readStepError,
  readStepSystemMessage,
  readTaskLog,
  taskLabel,
  findTaskDescription,
  findSubagentRole,
  extractSubagentRolesFromText,
  parseSubagentErrorSystemMessage,
  formatSubagentErrorNotice,
  formatSubagentErrorShort,
  parseBackgroundTask,
  cleanResult,
  shortTaskId,
};
