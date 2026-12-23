'use strict';

import type { Chat, ChatMessage } from '../types/chat';

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { fileURLToPath } = require('node:url') as typeof import('node:url');

type ExternalAgentId = 'claude' | 'codex' | 'gemini' | 'copilot' | 'opencode';

interface ExternalSessionSummary {
  agent: ExternalAgentId;
  sessionId: string;
  path: string;
  cwd: string | null;
  gitBranch: string | null;
  title: string;
  preview: string;
  model: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  sizeBytes: number;
  turnCountHint: number;
  activeExternal: boolean;
  alreadyImported: boolean;
  existingChatId: string | null;
}

interface ExternalScanOptions {
  clankerdClient?: {
    scanExternalSessions?: (params?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  } | null;
  homeDir?: string;
  cwd?: string | null;
  includeAllFolders?: boolean;
  agents?: ExternalAgentId[] | null;
  existingChats?: Array<Partial<Chat> & { id?: string }> | null;
  limit?: number;
}

interface ExternalScanResult {
  sessions: ExternalSessionSummary[];
  scannedFiles: number;
  durationMs: number;
  source: 'daemon' | 'local';
}

interface ExternalImportOptions {
  clankerdClient?: {
    importExternalSession?: (params: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  } | null;
  agent: ExternalAgentId;
  sessionId: string;
  path: string;
  homeDir?: string;
  afterByteOffset?: number | null;
  maxMessages?: number;
}

interface ExternalImportResult {
  agent: ExternalAgentId;
  sessionId: string;
  path: string;
  title: string | null;
  cwd: string | null;
  gitBranch: string | null;
  model: string | null;
  messages: ChatMessage[];
  byteOffset: number;
  mtimeMs: number;
  turnCount?: number;
  truncatedEarlier: boolean;
}

interface SqliteStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

interface SqliteDbLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 64 * 1024;
const DEFAULT_SCAN_LIMIT = 150;
const DEFAULT_MAX_MESSAGES = 600;
const ACTIVE_WINDOW_MS = 5_000;
const MAX_TITLE_CHARS = 120;
const MAX_PREVIEW_CHARS = 200;
const MAX_TOOL_OUTPUT_CHARS = 4_000;
const ALL_AGENTS: ReadonlyArray<ExternalAgentId> = ['claude', 'codex', 'gemini', 'copilot', 'opencode'];

function openSqliteReadOnly(dbPath: string): SqliteDbLike | null {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  try {
    const sqlite = require('node:sqlite') as {
      DatabaseSync?: new (location: string, options?: { readOnly?: boolean }) => SqliteDbLike;
    };
    if (typeof sqlite?.DatabaseSync !== 'function') return null;
    return new sqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

function normalizeText(value: unknown, maxChars: number): string {
  const collapsed = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1))}…`;
}

function truncateChars(value: unknown, maxChars: number): string {
  const text = String(value ?? '');
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… (truncated)`;
}

function normalizePathForCompare(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let resolved = trimmed;
  try {
    resolved = path.resolve(trimmed);
  } catch {
    resolved = trimmed;
  }
  const unified = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? unified.toLowerCase() : unified;
}

function isWarmupCwd(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  const norm = cwd.replace(/\\/g, '/').toLowerCase();
  return norm.includes('/clanker-warmup-') || norm.includes('/clanker-probe-');
}

function pathMatchesScope(sessionCwd: string | null | undefined, filterCwd: string | null | undefined): boolean {
  if (!filterCwd) return true;
  if (!sessionCwd) return false;
  const a = normalizePathForCompare(sessionCwd);
  const b = normalizePathForCompare(filterCwd);
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    }
    // Handle Go/SQLite timestamps like "2026-12-22 11:03:04.482639864+00:00"
    const isoish = trimmed
      .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, '$1T$2')
      .replace(/(\.\d{3})\d+/, '$1');
    const parsed = Date.parse(isoish);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function msToIso(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return new Date().toISOString();
  return new Date(ms).toISOString();
}

function decodeWorkspaceUris(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let uris: string[] = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) uris = parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    uris = [raw.trim()];
  }
  const paths: string[] = [];
  for (const uri of uris) {
    try {
      if (uri.startsWith('file://')) {
        paths.push(fileURLToPath(uri));
      } else if (path.isAbsolute(uri)) {
        paths.push(uri);
      }
    } catch {
      // Ignore malformed URI entries.
    }
  }
  if (!paths.length) return null;
  // Prefer the real project workspace over Clanker's internal attachments workspace.
  const preferred = paths.find((p) => !p.replace(/\\/g, '/').includes('/clanker-controller-data/') && !p.endsWith('/attachments'));
  return preferred || paths[0];
}

function readHeadAndTailLines(filePath: string): { head: string[]; tail: string[]; sizeBytes: number; mtimeMs: number } | null {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const sizeBytes = stat.size;
    const mtimeMs = Math.round(stat.mtimeMs);
    fd = fs.openSync(filePath, 'r');

    const headLen = Math.min(sizeBytes, HEAD_BYTES);
    const headBuf = Buffer.allocUnsafe(headLen);
    if (headLen > 0) fs.readSync(fd, headBuf, 0, headLen, 0);
    const headRaw = headBuf.toString('utf8');
    let head = headRaw.split(/\r?\n/);
    if (sizeBytes > HEAD_BYTES && head.length > 1) head.pop();
    head = head.map((l) => l.trim()).filter(Boolean);

    let tail: string[] = [];
    if (sizeBytes > HEAD_BYTES) {
      const tailStart = Math.max(0, sizeBytes - TAIL_BYTES);
      const tailLen = sizeBytes - tailStart;
      const tailBuf = Buffer.allocUnsafe(tailLen);
      fs.readSync(fd, tailBuf, 0, tailLen, tailStart);
      const tailRaw = tailBuf.toString('utf8');
      tail = tailRaw.split(/\r?\n/);
      if (tailStart > 0 && tail.length > 1) tail.shift();
      tail = tail.map((l) => l.trim()).filter(Boolean);
    }

    return { head, tail, sizeBytes, mtimeMs };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      if (item.trim()) parts.push(item.trim());
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const kind = typeof obj.type === 'string' ? obj.type : '';
    if (kind === 'text' || kind === 'input_text' || kind === 'output_text' || !kind) {
      const text = typeof obj.text === 'string' ? obj.text : typeof obj.content === 'string' ? obj.content : '';
      if (text.trim()) parts.push(text.trim());
    }
  }
  return parts.join('\n').trim();
}

function isUsefulPrompt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('<command-name>') || trimmed.startsWith('<local-command-stdout>') || trimmed.startsWith('<system-reminder>')) {
    return false;
  }
  return true;
}

function collectClaudeActiveIds(homeDir: string): Set<string> {
  const active = new Set<string>();
  const dir = path.join(homeDir, '.claude', 'sessions');
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return active;
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<string, unknown>;
      const sid = typeof raw.sessionId === 'string' ? raw.sessionId : typeof raw.session_id === 'string' ? raw.session_id : '';
      if (!sid) continue;
      const pid = typeof raw.pid === 'number' ? raw.pid : 0;
      if (pid > 0) {
        try {
          process.kill(pid, 0);
          active.add(sid);
        } catch {
          // Stale session lock for dead PID.
        }
      }
    } catch {
      // Ignore unreadable lock files.
    }
  }
  return active;
}

function scanClaudeLocal(homeDir: string, nowMs: number): { sessions: ExternalSessionSummary[]; scannedFiles: number } {
  const root = path.join(homeDir, '.claude', 'projects');
  const activeIds = collectClaudeActiveIds(homeDir);
  const sessions: ExternalSessionSummary[] = [];
  let scannedFiles = 0;
  let projDirs: fs.Dirent[];
  try {
    projDirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { sessions, scannedFiles };
  }
  for (const pd of projDirs) {
    if (!pd.isDirectory()) continue;
    const pdir = path.join(root, pd.name);
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(pdir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const filePath = path.join(pdir, f.name);
      scannedFiles++;
      const slice = readHeadAndTailLines(filePath);
      if (!slice) continue;
      let sessionId = path.basename(f.name, '.jsonl');
      let cwd: string | null = null;
      let gitBranch: string | null = null;
      let model: string | null = null;
      let title = '';
      let preview = '';
      let createdAtMs: number | null = null;
      let updatedAtMs: number | null = null;
      let turnCountHint = 0;
      let sidechain = false;

      const visit = (line: string, isTail: boolean): void => {
        let v: Record<string, unknown>;
        try {
          v = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        if (v.isSidechain === true) {
          sidechain = true;
          return;
        }
        if (typeof v.sessionId === 'string' && v.sessionId) sessionId = v.sessionId;
        if (!cwd && typeof v.cwd === 'string' && v.cwd.trim()) cwd = v.cwd.trim();
        if (typeof v.gitBranch === 'string' && v.gitBranch.trim()) gitBranch = v.gitBranch.trim();
        const ts = parseTimestampMs(v.timestamp);
        if (ts) {
          if (createdAtMs === null || ts < createdAtMs) createdAtMs = ts;
          if (updatedAtMs === null || ts > updatedAtMs) updatedAtMs = ts;
        }
        const kind = typeof v.type === 'string' ? v.type : '';
        if (kind === 'last-prompt' && typeof v.lastPrompt === 'string') {
          const text = normalizeText(v.lastPrompt, MAX_PREVIEW_CHARS);
          if (text) preview = text;
        } else if (kind === 'user') {
          const msg = v.message as Record<string, unknown> | undefined;
          const text = extractTextFromContent(msg?.content);
          if (isUsefulPrompt(text)) {
            turnCountHint++;
            if (!title) title = normalizeText(text, MAX_TITLE_CHARS);
            if (!isTail || !preview) preview = normalizeText(text, MAX_PREVIEW_CHARS);
          }
        } else if (kind === 'assistant') {
          const msg = v.message as Record<string, unknown> | undefined;
          if (typeof msg?.model === 'string' && msg.model) model = msg.model;
          const text = extractTextFromContent(msg?.content);
          if (text && (!preview || isTail)) preview = normalizeText(text, MAX_PREVIEW_CHARS);
        }
      };

      for (const l of slice.head) visit(l, false);
      for (const l of slice.tail) visit(l, true);
      if (sidechain || (!title && !preview)) continue;
      const finalUpdated = updatedAtMs || slice.mtimeMs;
      const finalCreated = createdAtMs || finalUpdated;
      const activeExternal = activeIds.has(sessionId) || (nowMs >= slice.mtimeMs && nowMs - slice.mtimeMs <= ACTIVE_WINDOW_MS);
      sessions.push({
        agent: 'claude',
        sessionId,
        path: filePath,
        cwd,
        gitBranch,
        title: title || preview || 'Claude session',
        preview: preview || title,
        model,
        createdAtMs: finalCreated,
        updatedAtMs: finalUpdated,
        sizeBytes: slice.sizeBytes,
        turnCountHint: Math.max(1, turnCountHint),
        activeExternal,
        alreadyImported: false,
        existingChatId: null,
      });
    }
  }
  return { sessions, scannedFiles };
}

function walkFiles(root: string, predicate: (name: string) => boolean, maxDepth: number): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) visit(full, depth + 1);
      } else if (entry.isFile() && predicate(entry.name)) {
        out.push(full);
      }
    }
  };
  visit(root, 0);
  return out;
}

function scanCodexLocal(homeDir: string, nowMs: number): { sessions: ExternalSessionSummary[]; scannedFiles: number } {
  const root = path.join(homeDir, '.codex', 'sessions');
  const files = walkFiles(root, (name) => name.endsWith('.jsonl'), 4);
  const sessions: ExternalSessionSummary[] = [];
  for (const filePath of files) {
    const slice = readHeadAndTailLines(filePath);
    if (!slice) continue;
    let sessionId = '';
    let cwd: string | null = null;
    let gitBranch: string | null = null;
    let model: string | null = null;
    let title = '';
    let preview = '';
    let createdAtMs: number | null = null;
    let updatedAtMs: number | null = null;
    let turnCountHint = 0;

    const visit = (line: string, isTail: boolean): void => {
      let v: Record<string, unknown>;
      try {
        v = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const ts = parseTimestampMs(v.timestamp);
      if (ts) {
        if (createdAtMs === null || ts < createdAtMs) createdAtMs = ts;
        if (updatedAtMs === null || ts > updatedAtMs) updatedAtMs = ts;
      }
      const kind = typeof v.type === 'string' ? v.type : '';
      const payload = (v.payload && typeof v.payload === 'object' ? v.payload : {}) as Record<string, unknown>;
      if (kind === 'session_meta') {
        if (typeof payload.id === 'string' && payload.id) sessionId = payload.id;
        if (typeof payload.cwd === 'string' && payload.cwd.trim()) cwd = payload.cwd.trim();
        const git = payload.git as Record<string, unknown> | undefined;
        if (typeof git?.branch === 'string' && git.branch.trim()) gitBranch = git.branch.trim();
      } else if (kind === 'turn_context') {
        if (!cwd && typeof payload.cwd === 'string' && payload.cwd.trim()) cwd = payload.cwd.trim();
        if (typeof payload.model === 'string' && payload.model.trim()) model = payload.model.trim();
      } else if (kind === 'response_item' && payload.type === 'message') {
        const role = typeof payload.role === 'string' ? payload.role : '';
        const text = extractTextFromContent(payload.content);
        if (!text) return;
        if (role === 'user') {
          if (text.startsWith('<environment_context>') || text.startsWith('# AGENTS.md instructions')) return;
          turnCountHint++;
          if (!title) title = normalizeText(text, MAX_TITLE_CHARS);
          if (!isTail || !preview) preview = normalizeText(text, MAX_PREVIEW_CHARS);
        } else if (role === 'assistant') {
          if (!preview || isTail) preview = normalizeText(text, MAX_PREVIEW_CHARS);
        }
      }
    };

    for (const l of slice.head) visit(l, false);
    for (const l of slice.tail) visit(l, true);
    if (!sessionId) {
      const m = path.basename(filePath, '.jsonl').match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
      sessionId = m ? m[1] : path.basename(filePath, '.jsonl');
    }
    if (!title && !preview) continue;
    const finalUpdated = updatedAtMs || slice.mtimeMs;
    sessions.push({
      agent: 'codex',
      sessionId,
      path: filePath,
      cwd,
      gitBranch,
      title: title || preview || 'Codex session',
      preview: preview || title,
      model,
      createdAtMs: createdAtMs || finalUpdated,
      updatedAtMs: finalUpdated,
      sizeBytes: slice.sizeBytes,
      turnCountHint: Math.max(1, turnCountHint),
      activeExternal: nowMs >= slice.mtimeMs && nowMs - slice.mtimeMs <= ACTIVE_WINDOW_MS,
      alreadyImported: false,
      existingChatId: null,
    });
  }
  return { sessions, scannedFiles: files.length };
}

function stripUserRequestTags(raw: string): string {
  return raw
    .replace(/^\s*<USER_REQUEST>\s*/i, '')
    .replace(/\s*<\/USER_REQUEST>\s*$/i, '')
    .trim();
}

function scanAntigravityLocal(homeDir: string, nowMs: number): { sessions: ExternalSessionSummary[]; scannedFiles: number } {
  const brainDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain');
  const sessions: ExternalSessionSummary[] = [];
  let scannedFiles = 0;
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return { sessions, scannedFiles };
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const filePath = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(filePath)) continue;
    scannedFiles++;
    const slice = readHeadAndTailLines(filePath);
    if (!slice) continue;
    let title = '';
    let preview = '';
    let model: string | null = null;
    let createdAtMs: number | null = null;
    let updatedAtMs: number | null = null;
    let turnCountHint = 0;

    const visit = (line: string, isTail: boolean): void => {
      let v: Record<string, unknown>;
      try {
        v = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const ts = parseTimestampMs(v.created_at ?? v.timestamp);
      if (ts) {
        if (createdAtMs === null || ts < createdAtMs) createdAtMs = ts;
        if (updatedAtMs === null || ts > updatedAtMs) updatedAtMs = ts;
      }
      const kind = typeof v.type === 'string' ? v.type : '';
      const rawContent = v.content;
      const objContent = (rawContent && typeof rawContent === 'object' ? rawContent : null) as Record<string, unknown> | null;
      if (kind === 'USER_INPUT') {
        const rawText = typeof rawContent === 'string'
          ? rawContent
          : typeof objContent?.user_response === 'string'
            ? objContent.user_response
            : typeof objContent?.text === 'string'
              ? objContent.text
              : '';
        const text = stripUserRequestTags(rawText);
        if (text) {
          turnCountHint++;
          if (!title) title = normalizeText(text, MAX_TITLE_CHARS);
          if (!isTail || !preview) preview = normalizeText(text, MAX_PREVIEW_CHARS);
        }
      } else if (kind === 'PLANNER_RESPONSE') {
        if (typeof v.model === 'string' && v.model.trim()) model = v.model.trim();
        const text = typeof rawContent === 'string'
          ? rawContent.trim()
          : typeof objContent?.response === 'string'
            ? objContent.response.trim()
            : '';
        if (text && (!preview || isTail)) preview = normalizeText(text, MAX_PREVIEW_CHARS);
      }
    };

    for (const l of slice.head) visit(l, false);
    for (const l of slice.tail) visit(l, true);
    if (!title && !preview) continue;
    const finalUpdated = updatedAtMs || slice.mtimeMs;
    sessions.push({
      agent: 'gemini',
      sessionId: d.name,
      path: filePath,
      cwd: null,
      gitBranch: null,
      title: title || preview || 'Antigravity session',
      preview: preview || title,
      model,
      createdAtMs: createdAtMs || finalUpdated,
      updatedAtMs: finalUpdated,
      sizeBytes: slice.sizeBytes,
      turnCountHint: Math.max(1, turnCountHint),
      activeExternal: nowMs >= slice.mtimeMs && nowMs - slice.mtimeMs <= ACTIVE_WINDOW_MS,
      alreadyImported: false,
      existingChatId: null,
    });
  }
  return { sessions, scannedFiles };
}

function parseSimpleYamlMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (k && v) map[k] = v;
  }
  return map;
}

function scanCopilotLocal(homeDir: string, nowMs: number): { sessions: ExternalSessionSummary[]; scannedFiles: number } {
  const root = path.join(homeDir, '.copilot', 'session-state');
  const sessions: ExternalSessionSummary[] = [];
  let scannedFiles = 0;
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { sessions, scannedFiles };
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const yamlPath = path.join(root, d.name, 'workspace.yaml');
    if (!fs.existsSync(yamlPath)) continue;
    scannedFiles++;
    try {
      const stat = fs.statSync(yamlPath);
      const raw = fs.readFileSync(yamlPath, 'utf8');
      const kv = parseSimpleYamlMap(raw);
      const sessionId = kv.id || d.name;
      const cwd = kv.cwd || null;
      const gitBranch = kv.branch || null;
      const title = normalizeText(kv.summary || kv.name || (cwd ? path.basename(cwd) : 'Copilot session'), MAX_TITLE_CHARS);
      const createdAtMs = parseTimestampMs(kv.created_at) || Math.round(stat.mtimeMs);
      const updatedAtMs = parseTimestampMs(kv.updated_at) || Math.round(stat.mtimeMs);
      const count = Number.parseInt(kv.summary_count || '1', 10);
      sessions.push({
        agent: 'copilot',
        sessionId,
        path: yamlPath,
        cwd,
        gitBranch,
        title: title || 'Copilot session',
        preview: title || 'Copilot CLI session',
        model: null,
        createdAtMs,
        updatedAtMs,
        sizeBytes: stat.size,
        turnCountHint: Number.isFinite(count) && count > 0 ? count : 1,
        activeExternal: nowMs >= stat.mtimeMs && nowMs - stat.mtimeMs <= ACTIVE_WINDOW_MS,
        alreadyImported: false,
        existingChatId: null,
      });
    } catch {
      // Ignore unreadable workspace.yaml.
    }
  }
  return { sessions, scannedFiles };
}

function enrichAntigravityFromSqlite(homeDir: string, sessions: ExternalSessionSummary[], nowMs: number): ExternalSessionSummary[] {
  const dbPath = path.join(homeDir, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
  const db = openSqliteReadOnly(dbPath);
  if (!db) return sessions;
  try {
    const rows = db.prepare(
      'SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id, not_fully_idle FROM conversation_summaries'
    ).all();
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const id = typeof row.conversation_id === 'string' ? row.conversation_id : '';
      if (id) byId.set(id, row);
    }

    const out: ExternalSessionSummary[] = [];
    for (const session of sessions) {
      if (session.agent !== 'gemini') {
        out.push(session);
        continue;
      }
      const meta = byId.get(session.sessionId);
      if (meta) {
        const parentId = typeof meta.parent_conversation_id === 'string' ? meta.parent_conversation_id.trim() : '';
        if (parentId) continue; // Filter out Antigravity subagents.
        const dbCwd = decodeWorkspaceUris(meta.workspace_uris);
        if (dbCwd) session.cwd = dbCwd;
        const dbTitle = normalizeText(meta.title, MAX_TITLE_CHARS);
        if (dbTitle) session.title = dbTitle;
        const dbPreview = normalizeText(meta.preview, MAX_PREVIEW_CHARS);
        if (dbPreview && !session.preview) session.preview = dbPreview;
        const dbUpdated = parseTimestampMs(meta.last_modified_time);
        if (dbUpdated && dbUpdated > session.updatedAtMs) session.updatedAtMs = dbUpdated;
        if (meta.not_fully_idle === 1 && nowMs - session.updatedAtMs < 60_000) {
          session.activeExternal = true;
        }
      }
      out.push(session);
    }
    return out;
  } catch {
    return sessions;
  } finally {
    db.close();
  }
}

function enrichCodexFromSqlite(homeDir: string, sessions: ExternalSessionSummary[]): ExternalSessionSummary[] {
  const dbPath = path.join(homeDir, '.codex', 'state_5.sqlite');
  const db = openSqliteReadOnly(dbPath);
  if (!db) return sessions;
  try {
    const rows = db.prepare('SELECT id, cwd, title, archived, updated_at FROM threads').all();
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id : '';
      if (id) byId.set(id, row);
    }
    const out: ExternalSessionSummary[] = [];
    for (const session of sessions) {
      if (session.agent !== 'codex') {
        out.push(session);
        continue;
      }
      const meta = byId.get(session.sessionId);
      if (meta) {
        if (meta.archived === 1) continue;
        if (!session.cwd && typeof meta.cwd === 'string' && meta.cwd.trim()) session.cwd = meta.cwd.trim();
        const dbTitle = normalizeText(meta.title, MAX_TITLE_CHARS);
        if (dbTitle) session.title = dbTitle;
      }
      out.push(session);
    }
    return out;
  } catch {
    return sessions;
  } finally {
    db.close();
  }
}

function enrichCopilotFromSqlite(homeDir: string, sessions: ExternalSessionSummary[], nowMs: number): { sessions: ExternalSessionSummary[]; added: number } {
  const dbPath = path.join(homeDir, '.copilot', 'session-store.db');
  const db = openSqliteReadOnly(dbPath);
  if (!db) return { sessions, added: 0 };
  try {
    const rows = db.prepare(`
      SELECT s.id, s.cwd, s.branch, s.summary, s.created_at, s.updated_at,
             COUNT(t.id) AS turn_count,
             (SELECT user_message FROM turns t2 WHERE t2.session_id = s.id ORDER BY t2.turn_index ASC LIMIT 1) AS first_user,
             (SELECT user_message FROM turns t3 WHERE t3.session_id = s.id ORDER BY t3.turn_index DESC LIMIT 1) AS last_user
      FROM sessions s
      LEFT JOIN turns t ON t.session_id = s.id
      GROUP BY s.id
    `).all();
    const existing = new Map<string, ExternalSessionSummary>();
    for (const s of sessions) {
      if (s.agent === 'copilot') existing.set(s.sessionId, s);
    }
    let added = 0;
    let dbMtime = 0;
    try { dbMtime = Math.round(fs.statSync(dbPath).mtimeMs); } catch { /* ignore */ }
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id) continue;
      const cwd = typeof row.cwd === 'string' && row.cwd.trim() ? row.cwd.trim() : null;
      const branch = typeof row.branch === 'string' && row.branch.trim() ? row.branch.trim() : null;
      const summary = normalizeText(row.summary, MAX_TITLE_CHARS);
      const firstUser = normalizeText(row.first_user, MAX_TITLE_CHARS);
      const lastUser = normalizeText(row.last_user, MAX_PREVIEW_CHARS);
      const turnCount = typeof row.turn_count === 'number' ? row.turn_count : Number(row.turn_count || 0);
      const createdAtMs = parseTimestampMs(row.created_at) || dbMtime;
      const updatedAtMs = parseTimestampMs(row.updated_at) || createdAtMs;

      const cur = existing.get(id);
      if (cur) {
        if (!cur.cwd && cwd) cur.cwd = cwd;
        if (!cur.gitBranch && branch) cur.gitBranch = branch;
        if (summary) cur.title = summary;
        else if (firstUser && cur.title === 'Copilot session') cur.title = firstUser;
        if (lastUser) cur.preview = lastUser;
        if (turnCount > 0) cur.turnCountHint = turnCount;
        if (updatedAtMs > cur.updatedAtMs) cur.updatedAtMs = updatedAtMs;
        // Point path to session-store.db so import reads full SQLite turns.
        cur.path = dbPath;
      } else {
        if (!summary && !firstUser && turnCount === 0) continue;
        sessions.push({
          agent: 'copilot',
          sessionId: id,
          path: dbPath,
          cwd,
          gitBranch: branch,
          title: summary || firstUser || 'Copilot session',
          preview: lastUser || summary || firstUser || 'Copilot CLI session',
          model: null,
          createdAtMs,
          updatedAtMs,
          sizeBytes: 0,
          turnCountHint: Math.max(1, turnCount),
          activeExternal: nowMs >= updatedAtMs && nowMs - updatedAtMs <= ACTIVE_WINDOW_MS,
          alreadyImported: false,
          existingChatId: null,
        });
        added++;
      }
    }
    return { sessions, added };
  } catch {
    return { sessions, added: 0 };
  } finally {
    db.close();
  }
}

function scanOpenCodeFromSqlite(homeDir: string, nowMs: number): { sessions: ExternalSessionSummary[]; scannedFiles: number } {
  const candidates = [
    path.join(process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share'), 'opencode', 'opencode.db'),
    path.join(homeDir, '.local', 'share', 'opencode', 'opencode.db'),
    path.join(homeDir, '.opencode', 'opencode.db'),
  ];
  const dbPath = candidates.find((p) => fs.existsSync(p));
  if (!dbPath) return { sessions: [], scannedFiles: 0 };
  const db = openSqliteReadOnly(dbPath);
  if (!db) return { sessions: [], scannedFiles: 0 };
  try {
    const stat = fs.statSync(dbPath);
    const rows = db.prepare(`
      SELECT s.id, s.directory, s.title, s.model, s.time_created, s.time_updated, s.time_busy, s.time_idle,
             (SELECT COUNT(*) FROM session_message m WHERE m.session_id = s.id AND m.type = 'user') AS user_turns,
             (SELECT data FROM session_message m2 WHERE m2.session_id = s.id AND m2.type = 'user' ORDER BY m2.seq ASC LIMIT 1) AS first_user_data
      FROM session_v2 s
      WHERE s.parent_id IS NULL AND s.time_archived IS NULL
      ORDER BY s.time_updated DESC
      LIMIT 300
    `).all();

    const sessions: ExternalSessionSummary[] = [];
    for (const row of rows) {
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id) continue;
      const cwd = typeof row.directory === 'string' && row.directory.trim() ? row.directory.trim() : null;
      let firstUserText = '';
      if (typeof row.first_user_data === 'string') {
        try {
          const parsed = JSON.parse(row.first_user_data) as Record<string, unknown>;
          if (typeof parsed.text === 'string') firstUserText = parsed.text;
        } catch { /* ignore */ }
      }
      const title = normalizeText(row.title || firstUserText || 'OpenCode session', MAX_TITLE_CHARS);
      const preview = normalizeText(firstUserText || row.title || '', MAX_PREVIEW_CHARS);
      const createdAtMs = parseTimestampMs(row.time_created) || Math.round(stat.mtimeMs);
      const updatedAtMs = parseTimestampMs(row.time_updated) || createdAtMs;
      const timeBusy = typeof row.time_busy === 'number' ? row.time_busy : 0;
      const timeIdle = typeof row.time_idle === 'number' ? row.time_idle : 0;
      const userTurns = typeof row.user_turns === 'number' ? row.user_turns : Number(row.user_turns || 0);
      const activeExternal = (timeBusy > timeIdle && nowMs - updatedAtMs < 60_000) || (nowMs >= updatedAtMs && nowMs - updatedAtMs <= ACTIVE_WINDOW_MS);

      let model: string | null = null;
      if (typeof row.model === 'string' && row.model.trim()) {
        try {
          const m = JSON.parse(row.model) as Record<string, unknown>;
          model = typeof m.id === 'string' ? m.id : typeof m.modelID === 'string' ? m.modelID : row.model.trim();
        } catch {
          model = row.model.trim();
        }
      }

      sessions.push({
        agent: 'opencode',
        sessionId: id,
        path: dbPath,
        cwd,
        gitBranch: null,
        title,
        preview: preview || title,
        model,
        createdAtMs,
        updatedAtMs,
        sizeBytes: stat.size,
        turnCountHint: Math.max(1, userTurns),
        activeExternal,
        alreadyImported: false,
        existingChatId: null,
      });
    }
    return { sessions, scannedFiles: 1 };
  } catch {
    return { sessions: [], scannedFiles: 0 };
  } finally {
    db.close();
  }
}

function buildKnownSessionMap(existingChats: ExternalScanOptions['existingChats']): {
  byAgent: Map<string, Map<string, string>>;
  knownIds: Record<string, string[]>;
} {
  const byAgent = new Map<string, Map<string, string>>();
  const record = (agent: string, sid: string, chatId: string): void => {
    if (!agent || !sid || !chatId) return;
    let map = byAgent.get(agent);
    if (!map) {
      map = new Map();
      byAgent.set(agent, map);
    }
    if (!map.has(sid)) map.set(sid, chatId);
  };

  for (const chat of existingChats || []) {
    const chatId = typeof chat?.id === 'string' ? chat.id : '';
    if (!chatId) continue;
    const sessions = chat.sessions;
    if (sessions && typeof sessions === 'object') {
      for (const [agent, entry] of Object.entries(sessions)) {
        const sid = entry && typeof entry === 'object' && typeof entry.id === 'string' ? entry.id.trim() : '';
        if (sid) record(agent, sid, chatId);
      }
    }
    const ext = chat.externalSource;
    if (ext && typeof ext === 'object' && typeof ext.agent === 'string' && typeof ext.sessionId === 'string') {
      record(ext.agent, ext.sessionId.trim(), chatId);
    }
  }

  const knownIds: Record<string, string[]> = {};
  for (const [agent, map] of byAgent.entries()) {
    knownIds[agent] = [...map.keys()];
  }
  return { byAgent, knownIds };
}

function normalizeDaemonSummary(raw: Record<string, unknown>): ExternalSessionSummary | null {
  const agent = typeof raw.agent === 'string' ? raw.agent as ExternalAgentId : null;
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : '';
  const filePath = typeof raw.path === 'string' ? raw.path : '';
  if (!agent || !sessionId || !filePath) return null;
  return {
    agent,
    sessionId,
    path: filePath,
    cwd: typeof raw.cwd === 'string' ? raw.cwd : null,
    gitBranch: typeof raw.gitBranch === 'string' ? raw.gitBranch : null,
    title: typeof raw.title === 'string' ? raw.title : 'External session',
    preview: typeof raw.preview === 'string' ? raw.preview : '',
    model: typeof raw.model === 'string' ? raw.model : null,
    createdAtMs: typeof raw.createdAtMs === 'number' ? raw.createdAtMs : 0,
    updatedAtMs: typeof raw.updatedAtMs === 'number' ? raw.updatedAtMs : 0,
    sizeBytes: typeof raw.sizeBytes === 'number' ? raw.sizeBytes : 0,
    turnCountHint: typeof raw.turnCountHint === 'number' ? raw.turnCountHint : 1,
    activeExternal: Boolean(raw.activeExternal),
    alreadyImported: Boolean(raw.alreadyImported),
    existingChatId: null,
  };
}

/**
 * Discovers external CLI sessions across Claude Code, Codex, Antigravity/Gemini,
 * GitHub Copilot CLI, and OpenCode. Strictly read-only.
 */
async function scanExternalSessions(options: ExternalScanOptions = {}): Promise<ExternalScanResult> {
  const startedAt = Date.now();
  const homeDir = options.homeDir || os.homedir();
  const cwd = options.cwd || null;
  const includeAllFolders = Boolean(options.includeAllFolders);
  const requestedAgents = Array.isArray(options.agents) && options.agents.length
    ? new Set<ExternalAgentId>(options.agents)
    : new Set<ExternalAgentId>(ALL_AGENTS);
  const limit = Math.max(1, options.limit || DEFAULT_SCAN_LIMIT);
  const { byAgent, knownIds } = buildKnownSessionMap(options.existingChats);

  let sessions: ExternalSessionSummary[] = [];
  let scannedFiles = 0;
  let source: 'daemon' | 'local' = 'local';

  const fileAgents = (['claude', 'codex', 'gemini', 'copilot'] as ExternalAgentId[]).filter((a) => requestedAgents.has(a));
  if (fileAgents.length > 0) {
    let daemonDone = false;
    if (options.clankerdClient?.scanExternalSessions) {
      try {
        // Ask daemon with includeAllFolders: true so Antigravity/Copilot sessions get SQLite cwd
        // enrichment before final folder filtering.
        const raw = await options.clankerdClient.scanExternalSessions({
          homeDir,
          cwd,
          includeAllFolders: true,
          agents: fileAgents,
          knownSessions: knownIds,
          limit: Math.max(limit * 4, 400),
        });
        if (raw && Array.isArray(raw.sessions)) {
          for (const item of raw.sessions) {
            if (item && typeof item === 'object') {
              const norm = normalizeDaemonSummary(item as Record<string, unknown>);
              if (norm) sessions.push(norm);
            }
          }
          scannedFiles = typeof raw.scannedFiles === 'number' ? raw.scannedFiles : 0;
          source = 'daemon';
          daemonDone = true;
        }
      } catch {
        // Fall back to local scanner below if daemon RPC fails.
      }
    }

    if (!daemonDone) {
      if (requestedAgents.has('claude')) {
        const res = scanClaudeLocal(homeDir, startedAt);
        sessions.push(...res.sessions);
        scannedFiles += res.scannedFiles;
      }
      if (requestedAgents.has('codex')) {
        const res = scanCodexLocal(homeDir, startedAt);
        sessions.push(...res.sessions);
        scannedFiles += res.scannedFiles;
      }
      if (requestedAgents.has('gemini')) {
        const res = scanAntigravityLocal(homeDir, startedAt);
        sessions.push(...res.sessions);
        scannedFiles += res.scannedFiles;
      }
      if (requestedAgents.has('copilot')) {
        const res = scanCopilotLocal(homeDir, startedAt);
        sessions.push(...res.sessions);
        scannedFiles += res.scannedFiles;
      }
    }
  }

  // Enrich from read-only SQLite indexes (Antigravity, Codex, Copilot) and scan OpenCode.
  if (requestedAgents.has('gemini')) {
    sessions = enrichAntigravityFromSqlite(homeDir, sessions, startedAt);
  }
  if (requestedAgents.has('codex')) {
    sessions = enrichCodexFromSqlite(homeDir, sessions);
  }
  if (requestedAgents.has('copilot')) {
    const enriched = enrichCopilotFromSqlite(homeDir, sessions, startedAt);
    sessions = enriched.sessions;
    scannedFiles += enriched.added > 0 ? 1 : 0;
  }
  if (requestedAgents.has('opencode')) {
    const oc = scanOpenCodeFromSqlite(homeDir, startedAt);
    sessions.push(...oc.sessions);
    scannedFiles += oc.scannedFiles;
  }

  // Filter warmup artifacts, apply folder scoping, and attach existingChatId deduplication.
  const deduped: ExternalSessionSummary[] = [];
  const seenKeys = new Set<string>();
  for (const session of sessions) {
    if (!requestedAgents.has(session.agent)) continue;
    if (isWarmupCwd(session.cwd)) continue;
    if (!includeAllFolders && cwd && !pathMatchesScope(session.cwd, cwd)) continue;
    const key = `${session.agent}:${session.sessionId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const existingChatId = byAgent.get(session.agent)?.get(session.sessionId) || null;
    session.existingChatId = existingChatId;
    session.alreadyImported = Boolean(existingChatId);
    deduped.push(session);
  }

  deduped.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  if (deduped.length > limit) deduped.length = limit;

  return {
    sessions: deduped,
    scannedFiles,
    durationMs: Date.now() - startedAt,
    source,
  };
}

function readBytesFromOffset(filePath: string, afterByteOffset: number): { text: string; byteOffset: number; mtimeMs: number } {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const mtimeMs = Math.round(stat.mtimeMs);
  const start = Math.min(Math.max(0, afterByteOffset || 0), total);
  if (start >= total) return { text: '', byteOffset: total, mtimeMs };
  const len = total - start;
  const buf = Buffer.allocUnsafe(len);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  return { text: buf.toString('utf8'), byteOffset: total, mtimeMs };
}

function importClaudeLocal(filePath: string, sessionId: string, afterByteOffset: number, maxMessages: number): ExternalImportResult {
  const { text, byteOffset, mtimeMs } = readBytesFromOffset(filePath, afterByteOffset);
  let title: string | null = null;
  let cwd: string | null = null;
  let gitBranch: string | null = null;
  let model: string | null = null;
  const messages: ChatMessage[] = [];
  const toolIndexById = new Map<string, number>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let v: Record<string, unknown>;
    try {
      v = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (v.isSidechain === true) continue;
    if (!cwd && typeof v.cwd === 'string' && v.cwd.trim()) cwd = v.cwd.trim();
    if (typeof v.gitBranch === 'string' && v.gitBranch.trim()) gitBranch = v.gitBranch.trim();
    const at = msToIso(parseTimestampMs(v.timestamp) || mtimeMs);
    const kind = typeof v.type === 'string' ? v.type : '';
    const msg = (v.message && typeof v.message === 'object' ? v.message : {}) as Record<string, unknown>;

    if (kind === 'user') {
      const content = msg.content;
      if (Array.isArray(content)) {
        const userTextParts: string[] = [];
        for (const block of content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
            const idx = toolIndexById.get(b.tool_use_id);
            if (idx !== undefined && messages[idx]?.event) {
              const out = extractTextFromContent(b.content);
              if (out) messages[idx].event!.output = truncateChars(out, MAX_TOOL_OUTPUT_CHARS);
              if (b.is_error === true) messages[idx].error = true;
            }
          } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            userTextParts.push(b.text.trim());
          }
        }
        const joined = userTextParts.join('\n').trim();
        if (isUsefulPrompt(joined)) {
          if (!title) title = normalizeText(joined, MAX_TITLE_CHARS);
          messages.push({ role: 'user', text: joined, agent: 'claude', at });
        }
      } else if (typeof content === 'string' && isUsefulPrompt(content)) {
        const trimmed = content.trim();
        if (!title) title = normalizeText(trimmed, MAX_TITLE_CHARS);
        messages.push({ role: 'user', text: trimmed, agent: 'claude', at });
      }
    } else if (kind === 'assistant') {
      if (typeof msg.model === 'string' && msg.model) model = msg.model;
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const textParts: string[] = [];
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
          messages.push({ role: 'thought', text: b.thinking.trim(), agent: 'claude', at });
        } else if (b.type === 'tool_use') {
          const name = typeof b.name === 'string' ? b.name : 'tool';
          const toolId = typeof b.id === 'string' ? b.id : '';
          const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>;
          const file = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : undefined;
          const command = typeof input.command === 'string' ? input.command : undefined;
          const idx = messages.length;
          messages.push({
            role: 'tool',
            agent: 'claude',
            done: true,
            at,
            event: {
              type: 'tool_start',
              agent: 'claude',
              toolId: toolId || undefined,
              name,
              ...(file ? { file } : {}),
              ...(command ? { command } : {}),
              done: true,
            },
          });
          if (toolId) toolIndexById.set(toolId, idx);
        } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          textParts.push(b.text.trim());
        }
      }
      if (textParts.length) {
        messages.push({
          role: 'assistant',
          text: textParts.join('\n\n'),
          agent: 'claude',
          ...(model ? { modelLabel: model } : {}),
          at,
        });
      }
    }
  }

  let truncatedEarlier = false;
  if (messages.length > maxMessages) {
    messages.splice(0, messages.length - maxMessages);
    truncatedEarlier = true;
  }
  return { agent: 'claude', sessionId, path: filePath, title, cwd, gitBranch, model, messages, byteOffset, mtimeMs, truncatedEarlier };
}

function importCodexLocal(filePath: string, sessionId: string, afterByteOffset: number, maxMessages: number): ExternalImportResult {
  const { text, byteOffset, mtimeMs } = readBytesFromOffset(filePath, afterByteOffset);
  let title: string | null = null;
  let cwd: string | null = null;
  let gitBranch: string | null = null;
  let model: string | null = null;
  const messages: ChatMessage[] = [];
  const toolIndexById = new Map<string, number>();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let v: Record<string, unknown>;
    try {
      v = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at = msToIso(parseTimestampMs(v.timestamp) || mtimeMs);
    const kind = typeof v.type === 'string' ? v.type : '';
    const payload = (v.payload && typeof v.payload === 'object' ? v.payload : {}) as Record<string, unknown>;
    if (kind === 'session_meta') {
      if (typeof payload.cwd === 'string' && payload.cwd.trim()) cwd = payload.cwd.trim();
      const git = payload.git as Record<string, unknown> | undefined;
      if (typeof git?.branch === 'string' && git.branch.trim()) gitBranch = git.branch.trim();
    } else if (kind === 'turn_context') {
      if (!cwd && typeof payload.cwd === 'string' && payload.cwd.trim()) cwd = payload.cwd.trim();
      if (typeof payload.model === 'string' && payload.model.trim()) model = payload.model.trim();
    } else if (kind === 'response_item') {
      const ptype = typeof payload.type === 'string' ? payload.type : '';
      if (ptype === 'message') {
        const role = typeof payload.role === 'string' ? payload.role : '';
        const txt = extractTextFromContent(payload.content);
        if (!txt) continue;
        if (role === 'user') {
          if (txt.startsWith('<environment_context>') || txt.startsWith('# AGENTS.md instructions')) continue;
          if (!title) title = normalizeText(txt, MAX_TITLE_CHARS);
          messages.push({ role: 'user', text: txt, agent: 'codex', at });
        } else if (role === 'assistant') {
          messages.push({ role: 'assistant', text: txt, agent: 'codex', modelLabel: model || 'ChatGPT / Codex', at });
        }
      } else if (ptype === 'reasoning') {
        const summary = Array.isArray(payload.summary)
          ? payload.summary.map((s) => (s && typeof s === 'object' && typeof (s as Record<string, unknown>).text === 'string' ? String((s as Record<string, unknown>).text) : '')).filter(Boolean).join('\n').trim()
          : '';
        if (summary) messages.push({ role: 'thought', text: summary, agent: 'codex', at });
      } else if (ptype === 'function_call') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
        const name = typeof payload.name === 'string' ? payload.name : 'tool';
        const args = typeof payload.arguments === 'string' ? payload.arguments : '';
        const idx = messages.length;
        messages.push({
          role: 'tool',
          agent: 'codex',
          done: true,
          at,
          event: { type: 'tool_start', agent: 'codex', toolId: callId || undefined, name, ...(args ? { command: truncateChars(args, 500) } : {}), done: true },
        });
        if (callId) toolIndexById.set(callId, idx);
      } else if (ptype === 'function_call_output' && typeof payload.call_id === 'string') {
        const idx = toolIndexById.get(payload.call_id);
        const out = typeof payload.output === 'string' ? payload.output : '';
        if (idx !== undefined && messages[idx]?.event && out) {
          messages[idx].event!.output = truncateChars(out, MAX_TOOL_OUTPUT_CHARS);
        }
      }
    }
  }

  let truncatedEarlier = false;
  if (messages.length > maxMessages) {
    messages.splice(0, messages.length - maxMessages);
    truncatedEarlier = true;
  }
  return { agent: 'codex', sessionId, path: filePath, title, cwd, gitBranch, model, messages, byteOffset, mtimeMs, truncatedEarlier };
}

function importAntigravityLocal(filePath: string, sessionId: string, afterByteOffset: number, maxMessages: number): ExternalImportResult {
  const { text, byteOffset, mtimeMs } = readBytesFromOffset(filePath, afterByteOffset);
  let title: string | null = null;
  let model: string | null = null;
  const messages: ChatMessage[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let v: Record<string, unknown>;
    try {
      v = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at = msToIso(parseTimestampMs(v.created_at ?? v.timestamp) || mtimeMs);
    const kind = typeof v.type === 'string' ? v.type : '';
    const rawContent = v.content;
    const content = (rawContent && typeof rawContent === 'object' ? rawContent : null) as Record<string, unknown> | null;
    if (kind === 'USER_INPUT') {
      const rawTxt = typeof rawContent === 'string'
        ? rawContent
        : typeof content?.user_response === 'string'
          ? content.user_response
          : typeof content?.text === 'string'
            ? content.text
            : '';
      const txt = stripUserRequestTags(rawTxt);
      if (txt) {
        if (!title) title = normalizeText(txt, MAX_TITLE_CHARS);
        messages.push({ role: 'user', text: txt, agent: 'gemini', at });
      }
    } else if (kind === 'PLANNER_RESPONSE') {
      const m = typeof v.model === 'string' && v.model.trim() ? v.model.trim() : null;
      if (m) model = m;
      const thought = typeof v.thinking === 'string'
        ? v.thinking.trim()
        : typeof content?.thinking === 'string'
          ? content.thinking.trim()
          : '';
      if (thought) messages.push({ role: 'thought', text: thought, agent: 'gemini', at });
      const calls = Array.isArray(content?.tool_calls) ? content.tool_calls : Array.isArray(v.tool_calls) ? v.tool_calls : [];
      for (const tc of calls) {
        if (!tc || typeof tc !== 'object') continue;
        const call = tc as Record<string, unknown>;
        const name = typeof call.name === 'string' ? call.name : 'tool';
        const args = typeof call.arguments_json === 'string' ? call.arguments_json : '';
        messages.push({
          role: 'tool',
          agent: 'gemini',
          done: true,
          at,
          event: { type: 'tool_start', agent: 'gemini', name, ...(args ? { command: truncateChars(args, 500) } : {}), done: true },
        });
      }
      const resp = typeof rawContent === 'string'
        ? rawContent.trim()
        : typeof content?.response === 'string'
          ? content.response.trim()
          : '';
      if (resp) messages.push({ role: 'assistant', text: resp, agent: 'gemini', modelLabel: m || 'Antigravity', at });
    }
  }

  let truncatedEarlier = false;
  if (messages.length > maxMessages) {
    messages.splice(0, messages.length - maxMessages);
    truncatedEarlier = true;
  }
  return { agent: 'gemini', sessionId, path: filePath, title, cwd: null, gitBranch: null, model, messages, byteOffset, mtimeMs, truncatedEarlier };
}

function importCopilotFromSqlite(homeDir: string, sessionId: string, hintPath: string, afterTurnIndex: number, maxMessages: number): ExternalImportResult {
  const dbPath = hintPath.endsWith('.db') && fs.existsSync(hintPath)
    ? hintPath
    : path.join(homeDir, '.copilot', 'session-store.db');
  let title: string | null = null;
  let cwd: string | null = null;
  let gitBranch: string | null = null;
  let mtimeMs = Date.now();
  let lastTurnIndex = afterTurnIndex || 0;
  const messages: ChatMessage[] = [];

  // Read workspace.yaml metadata if it exists.
  const yamlPath = hintPath.endsWith('.yaml')
    ? hintPath
    : path.join(homeDir, '.copilot', 'session-state', sessionId, 'workspace.yaml');
  if (fs.existsSync(yamlPath)) {
    try {
      const stat = fs.statSync(yamlPath);
      mtimeMs = Math.round(stat.mtimeMs);
      const kv = parseSimpleYamlMap(fs.readFileSync(yamlPath, 'utf8'));
      if (kv.cwd) cwd = kv.cwd;
      if (kv.branch) gitBranch = kv.branch;
      if (kv.summary) title = normalizeText(kv.summary, MAX_TITLE_CHARS);
    } catch { /* ignore */ }
  }

  const db = openSqliteReadOnly(dbPath);
  if (db) {
    try {
      try { mtimeMs = Math.max(mtimeMs, Math.round(fs.statSync(dbPath).mtimeMs)); } catch { /* ignore */ }
      const meta = db.prepare('SELECT cwd, branch, summary FROM sessions WHERE id = ?').get(sessionId);
      if (meta) {
        if (!cwd && typeof meta.cwd === 'string' && meta.cwd.trim()) cwd = meta.cwd.trim();
        if (!gitBranch && typeof meta.branch === 'string' && meta.branch.trim()) gitBranch = meta.branch.trim();
        if (!title && typeof meta.summary === 'string' && meta.summary.trim()) title = normalizeText(meta.summary, MAX_TITLE_CHARS);
      }
      const turns = db.prepare(
        'SELECT turn_index, user_message, assistant_response, timestamp FROM turns WHERE session_id = ? AND turn_index > ? ORDER BY turn_index ASC'
      ).all(sessionId, afterTurnIndex || -1);
      for (const turn of turns) {
        const idx = typeof turn.turn_index === 'number' ? turn.turn_index : Number(turn.turn_index || 0);
        if (idx > lastTurnIndex) lastTurnIndex = idx;
        const at = msToIso(parseTimestampMs(turn.timestamp) || mtimeMs);
        const userText = typeof turn.user_message === 'string' ? turn.user_message.trim() : '';
        const assistantText = typeof turn.assistant_response === 'string' ? turn.assistant_response.trim() : '';
        if (userText) {
          if (!title) title = normalizeText(userText, MAX_TITLE_CHARS);
          messages.push({ role: 'user', text: userText, agent: 'copilot', at });
        }
        if (assistantText) {
          messages.push({ role: 'assistant', text: assistantText, agent: 'copilot', modelLabel: 'GitHub Copilot', at });
        }
      }
    } finally {
      db.close();
    }
  }

  let truncatedEarlier = false;
  if (messages.length > maxMessages) {
    messages.splice(0, messages.length - maxMessages);
    truncatedEarlier = true;
  }

  return {
    agent: 'copilot',
    sessionId,
    path: fs.existsSync(dbPath) ? dbPath : yamlPath,
    title,
    cwd,
    gitBranch,
    model: null,
    messages,
    byteOffset: lastTurnIndex,
    turnCount: lastTurnIndex,
    mtimeMs,
    truncatedEarlier,
  };
}

function importOpenCodeFromSqlite(homeDir: string, sessionId: string, hintPath: string, afterSeq: number, maxMessages: number): ExternalImportResult {
  const dbPath = hintPath && fs.existsSync(hintPath)
    ? hintPath
    : path.join(process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share'), 'opencode', 'opencode.db');
  const db = openSqliteReadOnly(dbPath);
  if (!db) {
    throw new Error(`OpenCode database not found at ${dbPath}`);
  }
  try {
    const stat = fs.statSync(dbPath);
    const mtimeMs = Math.round(stat.mtimeMs);
    const sess = db.prepare('SELECT id, directory, title, model FROM session_v2 WHERE id = ?').get(sessionId);
    let title = sess && typeof sess.title === 'string' && sess.title.trim() ? normalizeText(sess.title, MAX_TITLE_CHARS) : null;
    const cwd = sess && typeof sess.directory === 'string' && sess.directory.trim() ? sess.directory.trim() : null;
    let model: string | null = null;
    if (sess && typeof sess.model === 'string' && sess.model.trim()) {
      try {
        const m = JSON.parse(sess.model) as Record<string, unknown>;
        model = typeof m.id === 'string' ? m.id : typeof m.modelID === 'string' ? m.modelID : sess.model.trim();
      } catch {
        model = sess.model.trim();
      }
    }

    const msgRows = db.prepare(
      'SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? AND seq > ? ORDER BY seq ASC'
    ).all(sessionId, afterSeq || -1);
    const partRows = db.prepare(
      'SELECT message_id, ordinal, type, data FROM session_part WHERE session_id = ? ORDER BY message_id ASC, ordinal ASC'
    ).all(sessionId);

    const partsByMsg = new Map<string, Array<{ type: string; data: Record<string, unknown> }>>();
    for (const p of partRows) {
      const mid = typeof p.message_id === 'string' ? p.message_id : '';
      if (!mid) continue;
      let parsed: Record<string, unknown> = {};
      if (typeof p.data === 'string') {
        try { parsed = JSON.parse(p.data) as Record<string, unknown>; } catch { /* ignore */ }
      }
      const list = partsByMsg.get(mid) || [];
      list.push({ type: typeof p.type === 'string' ? p.type : '', data: parsed });
      partsByMsg.set(mid, list);
    }

    const messages: ChatMessage[] = [];
    let lastSeq = afterSeq || 0;
    for (const row of msgRows) {
      const seq = typeof row.seq === 'number' ? row.seq : Number(row.seq || 0);
      if (seq > lastSeq) lastSeq = seq;
      const mtype = typeof row.type === 'string' ? row.type : '';
      const at = msToIso(parseTimestampMs(row.time_created) || mtimeMs);
      let data: Record<string, unknown> = {};
      if (typeof row.data === 'string') {
        try { data = JSON.parse(row.data) as Record<string, unknown>; } catch { /* ignore */ }
      }

      if (mtype === 'user') {
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (text) {
          if (!title) title = normalizeText(text, MAX_TITLE_CHARS);
          messages.push({ role: 'user', text, agent: 'opencode', at });
        }
      } else if (mtype === 'assistant') {
        const mobj = data.model as Record<string, unknown> | undefined;
        const rowModel = typeof mobj?.id === 'string' ? mobj.id : model;
        if (rowModel) model = rowModel;
        const parts = partsByMsg.get(String(row.id || '')) || [];
        const textParts: string[] = [];
        for (const part of parts) {
          if (part.type === 'reasoning' && typeof part.data.text === 'string' && part.data.text.trim()) {
            messages.push({ role: 'thought', text: part.data.text.trim(), agent: 'opencode', at });
          } else if (part.type === 'text' && typeof part.data.text === 'string' && part.data.text.trim()) {
            textParts.push(part.data.text.trim());
          } else if (part.type === 'tool' || part.type === 'tool-invocation') {
            const name = typeof part.data.tool === 'string'
              ? part.data.tool
              : typeof part.data.name === 'string'
                ? part.data.name
                : 'tool';
            const state = (part.data.state && typeof part.data.state === 'object' ? part.data.state : {}) as Record<string, unknown>;
            const output = typeof state.output === 'string' ? state.output : undefined;
            messages.push({
              role: 'tool',
              agent: 'opencode',
              done: true,
              at,
              event: {
                type: 'tool_start',
                agent: 'opencode',
                name,
                ...(output ? { output: truncateChars(output, MAX_TOOL_OUTPUT_CHARS) } : {}),
                done: true,
              },
            });
          }
        }
        if (textParts.length) {
          messages.push({
            role: 'assistant',
            text: textParts.join('\n\n'),
            agent: 'opencode',
            modelLabel: rowModel ? `OpenCode · ${rowModel}` : 'OpenCode',
            at,
          });
        }
      }
    }

    let truncatedEarlier = false;
    if (messages.length > maxMessages) {
      messages.splice(0, messages.length - maxMessages);
      truncatedEarlier = true;
    }

    return {
      agent: 'opencode',
      sessionId,
      path: dbPath,
      title,
      cwd,
      gitBranch: null,
      model,
      messages,
      byteOffset: lastSeq,
      turnCount: lastSeq,
      mtimeMs,
      truncatedEarlier,
    };
  } finally {
    db.close();
  }
}

/**
 * Parses an external CLI session's transcript into Clanker `ChatMessage[]` (full or incremental).
 * Strictly read-only.
 */
async function importExternalSession(options: ExternalImportOptions): Promise<ExternalImportResult> {
  const homeDir = options.homeDir || os.homedir();
  const maxMessages = Math.max(1, options.maxMessages || DEFAULT_MAX_MESSAGES);
  const afterOffset = typeof options.afterByteOffset === 'number' && options.afterByteOffset >= 0 ? options.afterByteOffset : null;

  if (options.agent === 'copilot') {
    return importCopilotFromSqlite(homeDir, options.sessionId, options.path, afterOffset === null ? -1 : afterOffset, maxMessages);
  }
  if (options.agent === 'opencode') {
    return importOpenCodeFromSqlite(homeDir, options.sessionId, options.path, afterOffset === null ? -1 : afterOffset, maxMessages);
  }

  let result: ExternalImportResult | null = null;
  if (options.clankerdClient?.importExternalSession) {
    try {
      const raw = await options.clankerdClient.importExternalSession({
        agent: options.agent,
        sessionId: options.sessionId,
        path: options.path,
        ...(afterOffset !== null ? { afterByteOffset: afterOffset } : {}),
        maxMessages,
      });
      if (raw && Array.isArray(raw.messages)) {
        result = {
          agent: options.agent,
          sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : options.sessionId,
          path: typeof raw.path === 'string' ? raw.path : options.path,
          title: typeof raw.title === 'string' ? raw.title : null,
          cwd: typeof raw.cwd === 'string' ? raw.cwd : null,
          gitBranch: typeof raw.gitBranch === 'string' ? raw.gitBranch : null,
          model: typeof raw.model === 'string' ? raw.model : null,
          messages: raw.messages as ChatMessage[],
          byteOffset: typeof raw.byteOffset === 'number' ? raw.byteOffset : 0,
          mtimeMs: typeof raw.mtimeMs === 'number' ? raw.mtimeMs : 0,
          truncatedEarlier: Boolean(raw.truncatedEarlier),
        };
      }
    } catch {
      // Fall back to local parser below.
    }
  }

  if (!result) {
    if (options.agent === 'claude') {
      result = importClaudeLocal(options.path, options.sessionId, afterOffset || 0, maxMessages);
    } else if (options.agent === 'codex') {
      result = importCodexLocal(options.path, options.sessionId, afterOffset || 0, maxMessages);
    } else if (options.agent === 'gemini') {
      result = importAntigravityLocal(options.path, options.sessionId, afterOffset || 0, maxMessages);
    } else {
      throw new Error(`Unsupported external session agent: ${String(options.agent)}`);
    }
  }

  // Enrich Antigravity cwd & title from conversation_summaries.db when missing.
  if (options.agent === 'gemini' && (!result.cwd || !result.title)) {
    const db = openSqliteReadOnly(path.join(homeDir, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
    if (db) {
      try {
        const meta = db.prepare('SELECT title, workspace_uris FROM conversation_summaries WHERE conversation_id = ?').get(options.sessionId);
        if (meta) {
          if (!result.cwd) result.cwd = decodeWorkspaceUris(meta.workspace_uris);
          if (!result.title && typeof meta.title === 'string' && meta.title.trim()) {
            result.title = normalizeText(meta.title, MAX_TITLE_CHARS);
          }
        }
      } catch { /* ignore */ }
      finally { db.close(); }
    }
  }

  return result;
}

function isDuplicateRecentMessage(existing: ChatMessage[], candidate: ChatMessage): boolean {
  if (!candidate || (candidate.role !== 'user' && candidate.role !== 'assistant')) return false;
  const candText = String(candidate.text || '').trim();
  if (!candText) return true;
  const windowStart = Math.max(0, existing.length - 12);
  for (let i = existing.length - 1; i >= windowStart; i--) {
    const prev = existing[i];
    if (prev.role !== candidate.role) continue;
    const prevText = String(prev.text || '').trim();
    if (prevText === candText || (prevText.length > 24 && candText.endsWith(prevText))) {
      return true;
    }
  }
  return false;
}

/**
 * Cheaply tail-syncs any turns appended to an imported session outside Clanker (e.g. back in the
 * terminal CLI) before starting the next turn in Clanker. Strictly read-only.
 */
async function tailSyncExternalSession({
  chat,
  clankerdClient = null,
  homeDir = os.homedir(),
}: {
  chat: Chat | null | undefined;
  clankerdClient?: ExternalImportOptions['clankerdClient'];
  homeDir?: string;
}): Promise<{ changed: boolean; appended: number }> {
  const source = chat?.externalSource;
  if (!chat || !source || !source.agent || !source.sessionId || !source.path) {
    return { changed: false, appended: 0 };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(source.path);
  } catch {
    return { changed: false, appended: 0 };
  }
  const mtimeMs = Math.round(stat.mtimeMs);
  const isSqliteBacked = source.agent === 'copilot' || source.agent === 'opencode';
  if (!isSqliteBacked && mtimeMs <= source.mtimeMs && stat.size <= source.byteOffset) {
    return { changed: false, appended: 0 };
  }
  if (isSqliteBacked && mtimeMs <= source.mtimeMs) {
    return { changed: false, appended: 0 };
  }

  const imported = await importExternalSession({
    clankerdClient,
    agent: source.agent as ExternalAgentId,
    sessionId: source.sessionId,
    path: source.path,
    homeDir,
    afterByteOffset: source.byteOffset,
  });

  const beforeLen = Array.isArray(chat.messages) ? chat.messages.length : 0;
  let appended = 0;
  for (const msg of imported.messages) {
    if (isDuplicateRecentMessage(chat.messages, msg)) continue;
    chat.messages.push(msg);
    appended++;
  }

  source.byteOffset = Math.max(source.byteOffset, imported.byteOffset);
  source.mtimeMs = Math.max(source.mtimeMs, imported.mtimeMs);
  if (typeof imported.turnCount === 'number') source.turnCount = imported.turnCount;

  const session = chat.sessions?.[source.agent];
  if (appended > 0 && session && (session.seen === undefined || session.seen === beforeLen)) {
    session.seen = chat.messages.length;
  }
  if (appended > 0) {
    chat.updatedAt = new Date().toISOString();
  }

  return { changed: appended > 0, appended };
}

/**
 * Matches an external session's `cwd` to an existing Clanker project (most specific matching root wins).
 */
function matchProjectIdForCwd(
  projects: Array<{ id: string; root?: string | null }> | null | undefined,
  cwd: string | null | undefined,
  fallbackProjectId: string | null = null,
): string | null {
  if (!cwd || !Array.isArray(projects) || !projects.length) return fallbackProjectId;
  const target = normalizePathForCompare(cwd);
  if (!target) return fallbackProjectId;
  let best: { id: string; score: number } | null = null;
  for (const project of projects) {
    if (!project?.id || !project.root) continue;
    const root = normalizePathForCompare(project.root);
    if (!root) continue;
    if (target === root) {
      return project.id;
    }
    if (target.startsWith(`${root}/`)) {
      const score = root.length;
      if (!best || score > best.score) best = { id: project.id, score };
    }
  }
  return best?.id || fallbackProjectId;
}

const knownDirCache = new Map<string, { stamp: string; entry: Partial<Chat> & { id: string } | null }>();

/**
 * Lightweight, cached extractor of `sessions` and `externalSource` from Clanker chat snapshot
 * files on disk, reading only the tail/head slice when files are large so deduplication across
 * hundreds of chats stays under a few milliseconds.
 */
function collectKnownSessionsFromChatDir(
  chatDir: string | null | undefined,
  liveChats: Array<Partial<Chat> & { id?: string }> = [],
): Array<Partial<Chat> & { id?: string }> {
  const out: Array<Partial<Chat> & { id?: string }> = [...liveChats];
  const liveIds = new Set<string>(liveChats.map((c) => c?.id).filter((id): id is string => typeof id === 'string' && id.length > 0));
  if (!chatDir) return out;
  let entries: string[];
  try {
    entries = fs.readdirSync(chatDir);
  } catch {
    return out;
  }
  const seenFiles = new Set<string>();
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(chatDir, name);
    seenFiles.add(file);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
      if (!stat.isFile()) continue;
    } catch {
      continue;
    }
    const stamp = `${stat.size}:${Math.round(stat.mtimeMs)}`;
    const cached = knownDirCache.get(file);
    if (cached && cached.stamp === stamp) {
      if (cached.entry && !liveIds.has(cached.entry.id)) out.push(cached.entry);
      continue;
    }
    let extracted: (Partial<Chat> & { id: string }) | null = null;
    try {
      const m = name.match(/_([a-zA-Z0-9-]+)\.json$/);
      const fallbackId = m ? m[1] : path.basename(name, '.json');
      if (stat.size <= 256 * 1024) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Chat>;
        if (parsed && typeof parsed.id === 'string' && (parsed.sessions || parsed.externalSource)) {
          extracted = {
            id: parsed.id,
            ...(parsed.sessions ? { sessions: parsed.sessions } : {}),
            ...(parsed.externalSource ? { externalSource: parsed.externalSource } : {}),
          };
        }
      } else {
        // Large chat JSON: read the last 32 KiB where top-level `sessions` and `externalSource` live.
        const len = Math.min(stat.size, 32 * 1024);
        const buf = Buffer.allocUnsafe(len);
        const fd = fs.openSync(file, 'r');
        try {
          fs.readSync(fd, buf, 0, len, stat.size - len);
        } finally {
          fs.closeSync(fd);
        }
        const tail = buf.toString('utf8');
        const sessionsMatch = tail.match(/"sessions"\s*:\s*(\{[\s\S]*?\})\s*(?:,|\})/);
        const extMatch = tail.match(/"externalSource"\s*:\s*(\{[\s\S]*?\})\s*(?:,|\})/);
        let sessions: Chat['sessions'] | undefined;
        let externalSource: Chat['externalSource'] | undefined;
        if (sessionsMatch) {
          try { sessions = JSON.parse(sessionsMatch[1]) as Chat['sessions']; } catch { /* ignore */ }
        }
        if (extMatch) {
          try { externalSource = JSON.parse(extMatch[1]) as Chat['externalSource']; } catch { /* ignore */ }
        }
        if (sessions || externalSource) {
          extracted = { id: fallbackId, ...(sessions ? { sessions } : {}), ...(externalSource ? { externalSource } : {}) };
        }
      }
    } catch {
      extracted = null;
    }
    knownDirCache.set(file, { stamp, entry: extracted });
    if (extracted && !liveIds.has(extracted.id)) out.push(extracted);
  }
  for (const key of knownDirCache.keys()) {
    if (!seenFiles.has(key)) knownDirCache.delete(key);
  }
  return out;
}

module.exports = {
  ALL_AGENTS,
  scanExternalSessions,
  importExternalSession,
  tailSyncExternalSession,
  matchProjectIdForCwd,
  collectKnownSessionsFromChatDir,
  decodeWorkspaceUris,
  pathMatchesScope,
};
