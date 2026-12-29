'use strict';

// Claude 3D Builds handoff + Downloads auto-import bridge.
// Opens claude.ai with a pre-filled 3D Builds prompt, watches the user's Downloads folder for newly exported
// .3mf / .stl / .step / .stp files, waits until writes stabilize, copies each export cleanly into the active
// project, and notifies the owning chat so Clanker renders it inline in the 3D viewer.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { execFileSync } = require('node:child_process') as typeof import('node:child_process');

const EXPORT_EXTS = new Set(['.3mf', '.stl', '.step', '.stp']);
const TEMP_EXT_RE = /\.(?:crdownload|part|tmp|download|partial)$/i;
const DEFAULT_SUBDIR = path.join('models', 'claude-3d');
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_URL_PROMPT_CHARS = 1800;

interface Claude3dImportRecord {
  sourcePath: string;
  targetPath: string;
  relPath: string;
  fileName: string;
  ext: string;
  size: number;
  importedAt: number;
}

interface Claude3dSessionSnapshot {
  active: boolean;
  chatId: string;
  prompt: string;
  fullPrompt: string;
  url: string;
  downloadsDir: string;
  targetDir: string;
  projectRoot: string;
  startedAt: number;
  expiresAt: number;
  imports: Claude3dImportRecord[];
  lastError: string;
}

interface Parsed3dBuildCommand {
  action: 'handoff' | 'watch' | 'stop' | 'status' | 'open' | 'help';
  prompt: string;
  outDir: string;
}

/** Parses `/3d-build ...` arguments cleanly. */
function parse3dBuildArgs(raw: string): Parsed3dBuildCommand {
  const input = String(raw || '').trim();
  if (!input) return { action: 'help', prompt: '', outDir: '' };

  let outDir = '';
  const cleaned = input.replace(/(?:^|\s)--out(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/gi, (_m, a, b, c) => {
    outDir = String(a || b || c || '').trim();
    return ' ';
  }).trim();

  const lower = cleaned.toLowerCase();
  if (lower === 'help' || lower === '--help' || lower === '-h') return { action: 'help', prompt: '', outDir };
  if (lower === 'stop' || lower === 'cancel' || lower === 'off') return { action: 'stop', prompt: '', outDir };
  if (lower === 'status') return { action: 'status', prompt: '', outDir };
  if (lower === 'watch') return { action: 'watch', prompt: '', outDir };
  if (lower === 'open') return { action: 'open', prompt: '', outDir };
  if (/^watch\s+/i.test(cleaned)) return { action: 'watch', prompt: cleaned.replace(/^watch\s+/i, '').trim(), outDir };
  return { action: 'handoff', prompt: cleaned, outDir };
}

/** Formats the user's description into a crisp prompt tailored for Claude 3D Builds. */
function formatClaude3dPrompt(userPrompt: string): string {
  const trimmed = String(userPrompt || '').trim();
  if (!trimmed) {
    return 'Create an interactive 3D Build with clean named parts, real-world dimensions in millimeters, and ready for 3MF, STL, or STEP export.';
  }
  if (/\b3d\s+build\b/i.test(trimmed)) return trimmed;
  return `Create an interactive 3D Build for: ${trimmed}\n\nUse clean named parts, real-world millimeter dimensions, and make it ready to export as 3MF, STL, or STEP.`;
}

/** Builds the `https://claude.ai/new?q=...` handoff URL, trimming only if browser URL caps would be exceeded. */
function buildClaude3dUrl(fullPrompt: string): { url: string; truncated: boolean } {
  const text = String(fullPrompt || '').trim();
  if (!text) return { url: 'https://claude.ai/new', truncated: false };
  const truncated = text.length > MAX_URL_PROMPT_CHARS;
  const queryText = truncated ? `${text.slice(0, MAX_URL_PROMPT_CHARS - 1).trimEnd()}…` : text;
  return {
    url: `https://claude.ai/new?q=${encodeURIComponent(queryText)}`,
    truncated,
  };
}

/** Resolves the user's Downloads folder across Windows, macOS, and Linux (honoring XDG and Windows Shell Folders). */
function resolveDownloadsDir({ overrideDir = '', env = process.env, platform = process.platform, homedir = os.homedir() }: {
  overrideDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: string;
} = {}): string {
  if (overrideDir && overrideDir.trim()) return path.resolve(overrideDir.trim());
  if (env.CLANKER_DOWNLOADS_DIR && env.CLANKER_DOWNLOADS_DIR.trim()) {
    return path.resolve(env.CLANKER_DOWNLOADS_DIR.trim());
  }
  if (platform === 'linux') {
    if (env.XDG_DOWNLOAD_DIR && env.XDG_DOWNLOAD_DIR.trim()) {
      return path.resolve(env.XDG_DOWNLOAD_DIR.trim().replace(/^\$HOME\b/, homedir));
    }
    try {
      const xdgFile = path.join(env.XDG_CONFIG_HOME || path.join(homedir, '.config'), 'user-dirs.dirs');
      if (fs.existsSync(xdgFile)) {
        const raw = fs.readFileSync(xdgFile, 'utf8');
        const m = /^XDG_DOWNLOAD_DIR=(?:"([^"]+)"|'([^']+)'|(\S+))/m.exec(raw);
        const val = m?.[1] || m?.[2] || m?.[3] || '';
        if (val) return path.resolve(val.replace(/^\$HOME\b/, homedir));
      }
    } catch { /* fall through */ }
  }
  if (platform === 'win32') {
    try {
      const out = execFileSync('reg.exe', [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
        '/v',
        '{374DE290-123F-4565-9164-39C4925E467B}',
      ], { encoding: 'utf8', windowsHide: true, timeout: 1500 });
      const m = /REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(out);
      if (m?.[1]) {
        const expanded = m[1].trim().replace(/%([^%]+)%/g, (_all, k) => env[k] || '');
        if (expanded && fs.existsSync(expanded)) return path.resolve(expanded);
      }
    } catch { /* fall through */ }
    const winDefault = path.join(env.USERPROFILE || homedir, 'Downloads');
    if (fs.existsSync(winDefault)) return winDefault;
  }
  return path.join(homedir, 'Downloads');
}

function isSupportedExportFile(fileName: string): boolean {
  const base = path.basename(String(fileName || ''));
  if (!base || base.startsWith('.') || TEMP_EXT_RE.test(base)) return false;
  return EXPORT_EXTS.has(path.extname(base).toLowerCase());
}

/** Resolves a safe target directory inside `projectRoot` (rejects path traversal outside the project). */
function resolveTargetDir(projectRoot: string, outDir = ''): string {
  const root = path.resolve(projectRoot);
  const rel = String(outDir || '').trim() || DEFAULT_SUBDIR;
  const candidate = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(root, rel);
  const relative = path.relative(root, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Export folder "${rel}" must stay inside the active project.`);
  }
  return candidate;
}

/** Picks a collision-safe file name inside `targetDir` (e.g. `bracket.3mf`, `bracket-2.3mf`). */
function uniqueTargetPath(targetDir: string, sourceFileName: string): string {
  const ext = path.extname(sourceFileName);
  const stem = path.basename(sourceFileName, ext).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'claude-3d-build';
  let candidate = path.join(targetDir, `${stem}${ext.toLowerCase()}`);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(targetDir, `${stem}-${n}${ext.toLowerCase()}`);
    n += 1;
  }
  return candidate;
}

interface WatchedState {
  chatId: string;
  prompt: string;
  fullPrompt: string;
  url: string;
  downloadsDir: string;
  targetDir: string;
  projectRoot: string;
  startedAt: number;
  expiresAt: number;
  imports: Claude3dImportRecord[];
  lastError: string;
  baseline: Map<string, { size: number; mtimeMs: number }>;
  pending: Map<string, { size: number; mtimeMs: number; stableCount: number }>;
  watcher: import('node:fs').FSWatcher | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  ttlTimer: ReturnType<typeof setTimeout> | null;
  onImport: (record: Claude3dImportRecord, snap: Claude3dSessionSnapshot) => void;
  onStatus?: (snap: Claude3dSessionSnapshot) => void;
}

/**
 * Manages per-chat Claude 3D Builds handoff & Downloads auto-import watchers.
 * Uses `fs.watch` + a lightweight fallback poll so browser atomic renames (`.crdownload` -> `.3mf`)
 * are caught reliably on Windows, macOS, and Linux, and waits for file size stability before copying.
 */
class Claude3dBridge {
  declare sessions: Map<string, WatchedState>;
  declare pollIntervalMs: number;
  declare stableTicks: number;
  declare ttlMs: number;

  constructor({ pollIntervalMs = 350, stableTicks = 2, ttlMs = DEFAULT_TTL_MS }: {
    pollIntervalMs?: number;
    stableTicks?: number;
    ttlMs?: number;
  } = {}) {
    this.sessions = new Map();
    this.pollIntervalMs = Math.max(40, pollIntervalMs);
    this.stableTicks = Math.max(1, stableTicks);
    this.ttlMs = Math.max(1000, ttlMs);
  }

  _snapshot(s: WatchedState, active = true): Claude3dSessionSnapshot {
    return {
      active,
      chatId: s.chatId,
      prompt: s.prompt,
      fullPrompt: s.fullPrompt,
      url: s.url,
      downloadsDir: s.downloadsDir,
      targetDir: s.targetDir,
      projectRoot: s.projectRoot,
      startedAt: s.startedAt,
      expiresAt: s.expiresAt,
      imports: s.imports.slice(),
      lastError: s.lastError,
    };
  }

  _scanBaseline(dir: string): Map<string, { size: number; mtimeMs: number }> {
    const map = new Map<string, { size: number; mtimeMs: number }>();
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return map; }
    for (const name of names) {
      if (!isSupportedExportFile(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) map.set(full, { size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* vanished */ }
    }
    return map;
  }

  _checkDownloads(s: WatchedState) {
    if (!this.sessions.has(s.chatId)) return;
    let names: string[] = [];
    try { names = fs.readdirSync(s.downloadsDir); } catch { return; }
    const present = new Set<string>();
    for (const name of names) {
      if (!isSupportedExportFile(name)) continue;
      const full = path.join(s.downloadsDir, name);
      present.add(full);
      let st: import('node:fs').Stats;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile() || st.size <= 0) continue;

      const base = s.baseline.get(full);
      if (base && base.size === st.size && Math.abs(base.mtimeMs - st.mtimeMs) < 1) continue;

      const prev = s.pending.get(full);
      if (prev && prev.size === st.size && Math.abs(prev.mtimeMs - st.mtimeMs) < 1) {
        prev.stableCount += 1;
      } else {
        s.pending.set(full, { size: st.size, mtimeMs: st.mtimeMs, stableCount: 1 });
        continue;
      }

      if (prev.stableCount < this.stableTicks) continue;

      // Verify the file is readable and unlocked before copying.
      try {
        const fd = fs.openSync(full, 'r');
        fs.closeSync(fd);
      } catch {
        prev.stableCount = 0;
        continue;
      }

      s.pending.delete(full);
      s.baseline.set(full, { size: st.size, mtimeMs: st.mtimeMs });
      try {
        fs.mkdirSync(s.targetDir, { recursive: true });
        const targetPath = uniqueTargetPath(s.targetDir, name);
        fs.copyFileSync(full, targetPath);
        const relPath = path.relative(s.projectRoot, targetPath).replace(/\\/g, '/');
        const record: Claude3dImportRecord = {
          sourcePath: full,
          targetPath,
          relPath,
          fileName: path.basename(targetPath),
          ext: path.extname(targetPath).toLowerCase(),
          size: st.size,
          importedAt: Date.now(),
        };
        s.imports.push(record);
        s.lastError = '';
        // Refresh TTL on each successful import so multi-iteration design sessions stay alive.
        s.expiresAt = Date.now() + this.ttlMs;
        if (s.ttlTimer) clearTimeout(s.ttlTimer);
        s.ttlTimer = setTimeout(() => this.stop(s.chatId, 'idle'), this.ttlMs);
        s.ttlTimer.unref?.();
        const snap = this._snapshot(s, true);
        s.onImport(record, snap);
        s.onStatus?.(snap);
      } catch (err) {
        s.lastError = (err as Error)?.message || 'Failed to copy exported 3D file.';
        s.onStatus?.(this._snapshot(s, true));
      }
    }
    for (const key of [...s.pending.keys()]) {
      if (!present.has(key)) s.pending.delete(key);
    }
  }

  /** Starts (or replaces) a Claude 3D Builds watcher for `chatId`. */
  start({
    chatId,
    prompt = '',
    projectRoot,
    outDir = '',
    downloadsDir = '',
    onImport,
    onStatus,
  }: {
    chatId: string;
    prompt?: string;
    projectRoot: string;
    outDir?: string;
    downloadsDir?: string;
    onImport: (record: Claude3dImportRecord, snap: Claude3dSessionSnapshot) => void;
    onStatus?: (snap: Claude3dSessionSnapshot) => void;
  }): Claude3dSessionSnapshot {
    this.stop(chatId, 'replaced', false);
    const resolvedDownloads = resolveDownloadsDir({ overrideDir: downloadsDir });
    if (!fs.existsSync(resolvedDownloads)) {
      throw new Error(`Downloads folder not found: ${resolvedDownloads}`);
    }
    const targetDir = resolveTargetDir(projectRoot, outDir);
    const fullPrompt = formatClaude3dPrompt(prompt);
    const { url } = buildClaude3dUrl(fullPrompt);
    const now = Date.now();

    const state: WatchedState = {
      chatId,
      prompt: String(prompt || '').trim(),
      fullPrompt,
      url,
      downloadsDir: resolvedDownloads,
      targetDir,
      projectRoot: path.resolve(projectRoot),
      startedAt: now,
      expiresAt: now + this.ttlMs,
      imports: [],
      lastError: '',
      baseline: this._scanBaseline(resolvedDownloads),
      pending: new Map(),
      watcher: null,
      pollTimer: null,
      ttlTimer: null,
      onImport,
      onStatus,
    };

    try {
      state.watcher = fs.watch(resolvedDownloads, { persistent: false }, (_eventType, fileName) => {
        if (fileName && !isSupportedExportFile(String(fileName))) return;
        this._checkDownloads(state);
      });
      state.watcher.on('error', () => { /* fallback poll keeps running */ });
    } catch {
      state.watcher = null;
    }

    state.pollTimer = setInterval(() => this._checkDownloads(state), this.pollIntervalMs);
    state.pollTimer.unref?.();
    state.ttlTimer = setTimeout(() => this.stop(chatId, 'idle'), this.ttlMs);
    state.ttlTimer.unref?.();

    this.sessions.set(chatId, state);
    const snap = this._snapshot(state, true);
    onStatus?.(snap);
    return snap;
  }

  status(chatId: string): Claude3dSessionSnapshot | null {
    const s = this.sessions.get(chatId);
    return s ? this._snapshot(s, true) : null;
  }

  stop(chatId: string, _reason = 'manual', notify = true): boolean {
    const s = this.sessions.get(chatId);
    if (!s) return false;
    this.sessions.delete(chatId);
    if (s.watcher) { try { s.watcher.close(); } catch { /* ignore */ } s.watcher = null; }
    if (s.pollTimer) { clearInterval(s.pollTimer); s.pollTimer = null; }
    if (s.ttlTimer) { clearTimeout(s.ttlTimer); s.ttlTimer = null; }
    if (notify) s.onStatus?.(this._snapshot(s, false));
    return true;
  }

  dispose() {
    for (const chatId of [...this.sessions.keys()]) this.stop(chatId, 'dispose', false);
  }
}

const USAGE = 'Use /3d-build <description> (opens claude.ai & watches Downloads for .3mf/.stl/.step), /3d-build watch [--out <dir>], /3d-build status, /3d-build open, or /3d-build stop.';

module.exports = {
  EXPORT_EXTS,
  DEFAULT_SUBDIR,
  USAGE,
  Claude3dBridge,
  parse3dBuildArgs,
  formatClaude3dPrompt,
  buildClaude3dUrl,
  resolveDownloadsDir,
  resolveTargetDir,
  uniqueTargetPath,
  isSupportedExportFile,
};
