'use strict';

// Clanker's own voice dictionary: spellings Whisper should favour, kept per project, plus a small shared layer and
// OpenWhispr's custom words (read-only, merged per recording, never copied in). The file in the session directory is
//   { version: 2, terms: [{ term, enabled, addedAt, projectId?, source?, weight?, uses?, lastUsedAt?, usedIn? }],
//     ignored: [...], pending: { ... } }
// A word with a `projectId` belongs to that project's dictionary and is only offered while dictating in it. A word
// without one is shared: it is offered everywhere, but only up to `LIMITS.sharedShare` of the slots, so one busy
// project cannot crowd out another's vocabulary. People edit it in Settings > Voice and an AI may edit the file
// directly, so reading is forgiving (a bare string is a shared word, junk is dropped).
//
// Everything here is deterministic: the same file and the same project give the same words in the same order, and
// nothing calls a model. Only a few dozen words fit into a transcription request, so `vocabulary` ranks the project's
// words and the shared ones per recording (see `score`) and sends the best. Nobody picks favourites: `uses`,
// `lastUsedAt` and `usedIn` are bookkeeping that `recordUse` keeps current, and it also notices unfamiliar terms you
// keep typing (`pending`) and words that turned out useful in several projects, and offers them as suggestions.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { looksLikeTerm, titleRuns, projectBrandWords } = require('./voice-scan.ts') as {
  looksLikeTerm: (token: string) => boolean;
  titleRuns: (text: string) => string[];
  projectBrandWords: (name: string) => string[];
};
const { stripLinks } = require('./voice-learn.ts') as {
  stripLinks: (text: string) => string;
};

interface DictionaryProject {
  id: string;
  name?: string;
  root?: string;
}

interface DictionaryPaths {
  dictionaryFile: string;
  projects?: () => DictionaryProject[] | null | undefined;
}

interface DictionaryEntry {
  term: string;
  enabled: boolean;
  addedAt: number;
  projectId?: string;
  project?: string;
  source?: string;
  weight?: number;
  uses?: number;
  lastUsedAt?: number;
  usedIn?: Record<string, number>;
  aliases?: string[];
  shareDismissed?: boolean;
  [key: string]: unknown;
}

interface ScoreEntry {
  term: string;
  source?: string;
  weight?: number;
  uses?: number;
  lastUsedAt?: number;
  usedIn?: Record<string, number>;
  addedAt?: number;
}

interface PendingTerm {
  term: string;
  projectId: string;
  n: number;
  last?: number;
}

interface DictionaryData {
  version: number;
  terms: DictionaryEntry[];
  ignored: string[];
  pending: Record<string, PendingTerm>;
  scannedAt: Record<string, number>;
  [key: string]: unknown;
}

interface AddTermOptions {
  replaceSpelling?: boolean;
  source?: string;
  projectId?: string;
  weight?: number;
  alias?: string;
}

interface RecordCorrectionOptions {
  term?: string;
  misheard?: string;
  projectId?: string;
  now?: number;
}

interface UpdateTermOptions {
  next?: string;
  enabled?: boolean;
  projectId?: string;
}

interface RemoveTermOptions {
  projectId?: string;
}

interface MoveTermOptions {
  from?: string;
  to?: string;
}

interface RemoveScannedOptions {
  projectId?: string;
}

type ScanInputEntry = string | { term?: string; weight?: number } | null | undefined;

interface ApplyScanOptions {
  projectName?: string;
  partial?: boolean;
}

interface ApplyScanResult {
  found: number;
  added: number;
  updated: number;
  removed: number;
  kept: number;
  full: boolean;
}

interface ProjectsNeedingScanOptions {
  now?: number;
  maxAgeMs?: number;
  priorityId?: string;
}

interface ScoreContext {
  projectId?: string;
  now?: number;
}

interface RankedTerm {
  term: string;
  points: number;
}

interface VocabularyContext {
  projectId?: string;
  projectName?: string;
  now?: number;
}

interface LearnedAliasesOptions {
  now?: number;
  limit?: number;
}

interface RecordUseOptions {
  projectId?: string;
  now?: number;
}

interface SuggestionsResult {
  add: Array<{ term: string; projectId: string; count: number }>;
  share: Array<{ term: string; projectId: string; projects: number }>;
}

interface WhisperPromptOptions {
  projectName?: string;
}

interface DictionaryUsageResult {
  total: number;
  enabled: number;
  scanned: number;
  shared: number;
  byProject: Record<string, number>;
  limits: { entries: number };
}

interface SeedEntityOptions {
  models?: Array<{ id?: string; label?: string; model?: string } | null | undefined>;
  contacts?: Array<{ name?: string; handle?: string } | null | undefined>;
  worktrees?: Array<{ branch?: string } | null | undefined>;
  limit?: number;
}

interface SqliteDatabaseLike {
  prepare(sql: string): { all(): Array<{ word?: unknown }> };
  close(): void;
}

const MAX_TERM_LENGTH = 60;
const MAX_ALIASES = 5;
const AUTO_SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const VERSION = 2;
const LIMITS = Object.freeze({
  entries: 5000,          // words kept in the file
  scanned: 1500,          // of those, how many project scans may own, so a scan never crowds out hand-picked words
  scannedPerProject: 150, // and how many one project's scan may own
  perScan: 80,            // words one scan adds
  promptTerms: 12,        // keep Whisper's `prompt` short & surgical so pauses never trigger prompt-echo loops
  promptChars: 180,       // tight char budget prevents Whisper from hallucinating long vocabulary lists
  cleanupTerms: 150,      // words handed to the cleanup model's prompt (phonetically gated in formatting-guard)
  sharedShare: 0.25,      // the largest part of any prefix of the ranked list that shared words may take
  suggestAfter: 3,        // separate messages an unfamiliar term must appear in before it is suggested
  pending: 200,           // unfamiliar terms being counted
});
const SOURCES: string[] = ['manual', 'learned', 'scan', 'ai'];
const DAY_MS = 86400000;
const MAX_PROJECT_STATS = 12; // projects remembered per word
const key = (term: unknown): string => String(term).trim().toLowerCase();
const scopeKey = (projectId: string | undefined, term: string): string => `${projectId || ''}|${key(term)}`;
const ignoredKey = (projectId: string | undefined, term: string): string => (projectId ? `${projectId}|${key(term)}` : key(term));

const clean = (raw: unknown): DictionaryEntry | null => {
  const entry = (typeof raw === 'string' ? { term: raw } : raw) as Record<string, unknown> | null | undefined;
  const term = String(entry?.term ?? '').replace(/\s+/g, ' ').trim();
  if (!term || term.length > MAX_TERM_LENGTH || !entry) return null;
  const { projectId, ...rest } = entry;
  return {
    ...rest,
    term,
    ...(typeof projectId === 'string' && projectId ? { projectId } : {}),
    enabled: entry.enabled !== false,
    addedAt: Number(entry.addedAt) || 0,
  };
};

/** Version 1 had one list for everything. A scanned word goes to the project it was scanned from, a word only ever used in one project goes there; the rest stays shared, as it always was. */
function migrate(data: DictionaryData, projects: readonly DictionaryProject[]): void {
  const ids = new Set(projects.map((project) => project.id));
  const byName = new Map<string, string>();
  for (const project of projects) if (!byName.has(key(project.name))) byName.set(key(project.name), project.id);
  for (const entry of data.terms) {
    if (entry.projectId) continue;
    if (entry.source === 'scan') {
      const id = byName.get(key(entry.project || ''));
      if (id) entry.projectId = id;
      continue;
    }
    const used = Object.entries(entry.usedIn || {}).filter(([, uses]) => uses > 0);
    if (used.length === 1 && used[0][1] >= 3 && ids.has(used[0][0])) entry.projectId = used[0][0];
  }
  data.version = VERSION;
}

function load(paths: DictionaryPaths): DictionaryData {
  const file = paths.dictionaryFile;
  let parsed: Record<string, unknown>;
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { version: VERSION, terms: [], ignored: [], pending: {}, scannedAt: {} }; // a missing or half-written file never blocks dictation
  }
  const seen = new Set<string>();
  const terms = (Array.isArray(parsed?.terms) ? parsed.terms : []).map(clean)
    .filter((entry): entry is DictionaryEntry => Boolean(entry && !seen.has(scopeKey(entry.projectId, entry.term)) && seen.add(scopeKey(entry.projectId, entry.term))));
  const data: DictionaryData = {
    ...parsed,
    version: Number(parsed.version) || 1,
    terms,
    ignored: Array.isArray(parsed.ignored) ? parsed.ignored.map(key) : [],
    pending: parsed.pending && typeof parsed.pending === 'object' && !Array.isArray(parsed.pending) ? (parsed.pending as Record<string, PendingTerm>) : {},
    scannedAt: parsed.scannedAt && typeof parsed.scannedAt === 'object' && !Array.isArray(parsed.scannedAt) ? (parsed.scannedAt as Record<string, number>) : {},
  };
  if ((Number(parsed.version) || 1) < VERSION) {
    migrate(data, typeof paths.projects === 'function' ? safeProjects(paths.projects) : []);
    try { // keep the old file once, then write the new shape
      dictionaryWrite(paths, () => {
        if (fs.readFileSync(file, 'utf8') !== raw) return;
        const backup = `${file}.v1.bak`;
        if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
        save(file, data);
      });
    } catch { /* read-only storage: the migrated words still work in memory */ }
  }
  return data;
}

const safeProjects = (list: () => DictionaryProject[] | null | undefined): DictionaryProject[] => {
  try { return (list() || []).filter((project) => Boolean(project?.id)); } catch { return []; }
};

const heldWrites = new Set<string>();
const wait = new Int32Array(new SharedArrayBuffer(4));
function dictionaryWrite<R>(paths: DictionaryPaths, operation: () => R): R {
  const file = paths.dictionaryFile;
  if (heldWrites.has(file)) return operation();
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try { fs.mkdirSync(lock); break; }
    catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      // Writes finish synchronously. A lock this old comes from a stopped extension host.
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 30000) fs.rmdirSync(lock); }
      catch (problem: unknown) { if ((problem as NodeJS.ErrnoException)?.code !== 'ENOENT') throw problem; }
      if (attempt === 10) throw new Error('The dictionary is being saved in another window. Try again.');
      Atomics.wait(wait, 0, 0, 8);
    }
  }
  heldWrites.add(file);
  try { return operation(); }
  finally {
    heldWrites.delete(file);
    fs.rmdirSync(lock);
  }
}

function serialized<A extends unknown[], R>(fn: (paths: DictionaryPaths, ...args: A) => R): (paths: DictionaryPaths, ...args: A) => R {
  return (paths: DictionaryPaths, ...args: A): R => dictionaryWrite(paths, () => fn(paths, ...args));
}

function save(file: string, data: DictionaryData): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify({ ...data, version: VERSION }, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, file); // a reader (or the watcher) never sees half a file
}

const isScan = (entry: ScoreEntry): boolean => entry.source === 'scan';
const find = (data: DictionaryData, term: string, projectId: string = ''): DictionaryEntry | undefined => data.terms.find((entry) => key(entry.term) === key(term) && (entry.projectId || '') === (projectId || ''));
const checkTerm = (rawTerm: unknown): string => {
  const term = String(rawTerm || '').replace(/\s+/g, ' ').trim();
  if (!term) throw new Error('term must not be empty');
  if (term.length > MAX_TERM_LENGTH) throw new Error(`term must be ${MAX_TERM_LENGTH} characters or fewer`);
  return term;
};
const userOwns = (entry: DictionaryEntry): void => { if (isScan(entry)) { delete entry.source; delete entry.weight; } }; // a word the user chose is theirs now

const listTerms = (paths: DictionaryPaths): DictionaryEntry[] => load(paths).terms;
/** The enabled words a recording in `projectId` may use: that project's own and the shared ones. Without a project, the shared ones. */
const listEnabledTerms = (paths: DictionaryPaths, projectId: string = ''): string[] => listTerms(paths).filter((entry) => entry.enabled && (!entry.projectId || entry.projectId === projectId)).map((entry) => entry.term);

function attachAlias(entry: DictionaryEntry, rawAlias: string): boolean {
  const alias = String(rawAlias || '').replace(/\s+/g, ' ').trim();
  if (!alias || alias.length > MAX_TERM_LENGTH || key(alias) === key(entry.term)) return false;
  const list = Array.isArray(entry.aliases) ? entry.aliases.filter((a) => typeof a === 'string' && a.trim()) : [];
  if (list.some((existing) => key(existing) === key(alias))) return false;
  entry.aliases = [alias, ...list].slice(0, MAX_ALIASES);
  return true;
}

function addTerm(paths: DictionaryPaths, rawTerm: string, { replaceSpelling = false, source = 'manual', projectId = '', weight, alias = '' }: AddTermOptions = {}): void {
  const term = checkTerm(rawTerm);
  const data = load(paths);
  const existing = find(data, term, projectId);
  if (existing) {
    if (replaceSpelling) existing.term = term;
    existing.enabled = true;
    if (source !== 'scan') userOwns(existing);
    if (alias) attachAlias(existing, alias);
  } else {
    if (data.terms.length >= LIMITS.entries) throw new Error(`The dictionary is full (${LIMITS.entries} words). Delete some first.`);
    const entry: DictionaryEntry = { term, enabled: true, addedAt: Date.now(), ...(projectId ? { projectId } : {}), ...(source === 'manual' ? {} : { source }), ...(weight ? { weight } : {}) };
    if (alias) attachAlias(entry, alias);
    data.terms.push(entry);
    data.ignored = data.ignored.filter((ignored) => ignored !== ignoredKey(projectId, term));
  }
  delete data.pending[scopeKey(projectId, term)];
  save(paths.dictionaryFile, data);
}

/** Records a user correction from a dictated draft: boosts/saves the term and remembers what was misheard. */
function recordCorrection(paths: DictionaryPaths, { term: rawTerm, misheard = '', projectId = '', now = Date.now() }: RecordCorrectionOptions = {}): boolean {
  const term = checkTerm(rawTerm);
  const data = load(paths);
  let entry: DictionaryEntry | undefined = find(data, term, projectId) || (projectId ? find(data, term, '') : undefined);
  if (entry) {
    entry.term = term;
    entry.enabled = true;
    if (isScan(entry)) { entry.source = 'learned'; delete entry.weight; }
  } else {
    if (data.terms.length >= LIMITS.entries) return false;
    entry = { term, enabled: true, addedAt: now, source: 'learned', ...(projectId ? { projectId } : {}) };
    data.terms.push(entry);
    data.ignored = data.ignored.filter((ignored) => ignored !== ignoredKey(projectId, term));
  }
  entry.uses = (entry.uses || 0) + 1;
  entry.lastUsedAt = now;
  if (projectId) entry.usedIn = { ...entry.usedIn, [projectId]: (entry.usedIn?.[projectId] || 0) + 1 };
  if (misheard) attachAlias(entry, misheard);
  delete data.pending[scopeKey(projectId, term)];
  save(paths.dictionaryFile, data);
  return true;
}

/** Rename and/or switch a word on or off. `next` may differ from `term` only in spelling or become another word. */
function updateTerm(paths: DictionaryPaths, term: string, { next = term, enabled, projectId = '' }: UpdateTermOptions = {}): void {
  const data = load(paths);
  const entry = find(data, term, projectId);
  if (!entry) throw new Error('That word is no longer in the dictionary.');
  const renamed = checkTerm(next);
  const clash = find(data, renamed, projectId);
  if (clash && clash !== entry) throw new Error(`“${clash.term}” is already in the dictionary.`);
  if (renamed !== entry.term) { entry.term = renamed; userOwns(entry); }
  if (typeof enabled === 'boolean') entry.enabled = enabled;
  save(paths.dictionaryFile, data);
}

/** A deleted scanned word is remembered, so scanning the same project again does not bring it back. */
function removeTerm(paths: DictionaryPaths, term: string, { projectId = '' }: RemoveTermOptions = {}): void {
  const data = load(paths);
  const entry = find(data, term, projectId);
  if (!entry) return;
  data.terms = data.terms.filter((other) => other !== entry);
  if (isScan(entry) && !data.ignored.includes(ignoredKey(projectId, term))) data.ignored.push(ignoredKey(projectId, term));
  save(paths.dictionaryFile, data);
}

/** Moves a word between dictionaries ('' is the shared one). A word the target already has absorbs its use history. */
function moveTerm(paths: DictionaryPaths, term: string, { from = '', to = '' }: MoveTermOptions = {}): void {
  const data = load(paths);
  const entry = find(data, term, from);
  if (!entry) throw new Error('That word is no longer in the dictionary.');
  if ((from || '') === (to || '')) return;
  const clash = find(data, term, to);
  if (clash) {
    clash.enabled = clash.enabled || entry.enabled;
    clash.uses = (clash.uses || 0) + (entry.uses || 0);
    clash.lastUsedAt = Math.max(clash.lastUsedAt || 0, entry.lastUsedAt || 0) || undefined;
    if (isScan(clash) && !isScan(entry)) userOwns(clash);
    data.terms = data.terms.filter((other) => other !== entry);
  } else if (to) entry.projectId = to;
  else delete entry.projectId;
  delete entry.shareDismissed;
  save(paths.dictionaryFile, data);
}

/** Removes scanned words: one project's, or (without a project) everyone's. */
function removeScanned(paths: DictionaryPaths, { projectId }: RemoveScannedOptions = {}): number {
  const data = load(paths);
  const doomed = (entry: DictionaryEntry): boolean => isScan(entry) && (projectId === undefined || (entry.projectId || '') === projectId);
  const removed = data.terms.filter(doomed).length;
  data.terms = data.terms.filter((entry) => !doomed(entry));
  if (removed) save(paths.dictionaryFile, data);
  return removed;
}

/**
 * Brings one project's scanned words up to date with a fresh scan (`entries` from `scanProject`, best first). Words the
 * scan still finds are re-weighted, words it no longer finds go unless they were used, and new ones are added within the
 * limits. Words people chose, and ones they deleted from a scan, are never touched.
 */
function applyScan(paths: DictionaryPaths, projectId: string, entries: readonly ScanInputEntry[], { projectName = '', partial = false }: ApplyScanOptions = {}): ApplyScanResult {
  if (!projectId) throw new Error('A scan belongs to a project.');
  const data = load(paths);
  const ignored = new Set(data.ignored);
  const fresh = new Map<string, { term: string; weight: number }>();
  for (const raw of entries) {
    const rawTerm = typeof raw === 'string' ? raw : raw?.term;
    const rawWeight = typeof raw === 'object' && raw ? raw.weight : undefined;
    const term = String(rawTerm ?? '').replace(/\s+/g, ' ').trim();
    if (!term || term.length > MAX_TERM_LENGTH || fresh.has(key(term)) || ignored.has(ignoredKey(projectId, term)) || ignored.has(key(term))) continue;
    fresh.set(key(term), { term, weight: Number(rawWeight) || 0.6 });
  }
  const result: ApplyScanResult = { found: fresh.size, added: 0, updated: 0, removed: 0, kept: 0, full: false };
  const owned = new Set(data.terms.filter((entry) => (entry.projectId || '') === projectId && !isScan(entry)).map((entry) => key(entry.term)));
  data.terms = data.terms.filter((entry) => {
    if (!isScan(entry) || entry.projectId !== projectId) return true;
    const next = fresh.get(key(entry.term));
    if (next) { entry.weight = next.weight; entry.project = projectName || entry.project; fresh.delete(key(entry.term)); result.updated++; }
    else if (partial || entry.uses) result.kept++;
    else { result.removed++; return false; }
    return true;
  });
  const scannedHere = data.terms.filter((entry) => isScan(entry) && (entry.projectId || '') === projectId).length;
  const room = Math.max(0, Math.min(LIMITS.perScan, LIMITS.scannedPerProject - scannedHere, LIMITS.scanned - data.terms.filter(isScan).length, LIMITS.entries - data.terms.length));
  const candidates = [...fresh.values()].filter((item) => !owned.has(key(item.term)));
  const now = Date.now();
  const added = candidates.slice(0, room);
  data.terms.push(...added.map((item): DictionaryEntry => ({ term: item.term, enabled: true, addedAt: now, source: 'scan', projectId, weight: item.weight, ...(projectName ? { project: projectName } : {}) })));
  result.added = added.length;
  result.full = candidates.length > added.length;
  data.scannedAt = { ...data.scannedAt, [projectId]: now };
  save(paths.dictionaryFile, data);
  return result;
}

/** Projects with a readable folder that have never been scanned or are older than `maxAgeMs`, active project first. */
function projectsNeedingScan(
  paths: DictionaryPaths,
  projects: readonly DictionaryProject[] | null | undefined,
  { now = Date.now(), maxAgeMs = AUTO_SCAN_INTERVAL_MS, priorityId = '' }: ProjectsNeedingScanOptions = {},
): DictionaryProject[] {
  const scannedAt = load(paths).scannedAt || {};
  const due = (projects || []).filter((project) => {
    if (!project?.id || !project.root || !fs.existsSync(project.root)) return false;
    const last = Number(scannedAt[project.id]) || 0;
    return !last || now - last >= maxAgeMs;
  });
  return due.sort((a, b) => {
    if (priorityId) {
      if (a.id === priorityId && b.id !== priorityId) return -1;
      if (b.id === priorityId && a.id !== priorityId) return 1;
    }
    return (Number(scannedAt[a.id]) || 0) - (Number(scannedAt[b.id]) || 0);
  });
}

const openWhisprDatabasePath = (): string => process.env.OPENWHISPR_DB_PATH || path.join(process.platform === 'win32' ? process.env.APPDATA || '' : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'open-whispr', 'transcriptions.db');

/** OpenWhispr's words through Node's built-in SQLite, opened read-only so a running dictation app is never touched. */
async function readOpenWhisprTerms(databasePath: string = openWhisprDatabasePath()): Promise<string[]> {
  if (!databasePath || !fs.existsSync(databasePath)) return [];
  let db: SqliteDatabaseLike | undefined;
  try {
    const sqliteMod = await import('node:sqlite') as unknown as {
      DatabaseSync: new (filePath: string, opts?: { readOnly?: boolean }) => SqliteDatabaseLike;
    };
    db = new sqliteMod.DatabaseSync(databasePath, { readOnly: true });
    return db.prepare('SELECT word FROM custom_dictionary WHERE word IS NOT NULL ORDER BY created_at DESC').all()
      .map((row) => String(row.word || '').trim())
      .filter((term) => Boolean(term) && term.length <= MAX_TERM_LENGTH);
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

const BASE_SCORE: Record<string, number> = { learned: 3, manual: 2.5, openwhispr: 2, ai: 1.5 }; // a corrected word is one Whisper got wrong; a scan word brings its own weight (0.6 to 3)

/**
 * How useful a word is for the next recording. Recent and frequent use count, more so in the project being worked on;
 * a scanned word starts at the weight its scan gave it (how widely the project uses it); a brand-new word gets a short
 * head start. There is no randomness: what you use rises, what you never use stays where the scan put it.
 */
function score(entry: ScoreEntry, { projectId = '', now = Date.now() }: ScoreContext = {}): number {
  let points = isScan(entry) ? Number(entry.weight ?? 0.5) : ((entry.source ? BASE_SCORE[entry.source] : undefined) ?? BASE_SCORE.manual);
  if (entry.lastUsedAt) points += 3 * 0.5 ** (Math.max(0, now - entry.lastUsedAt) / (30 * DAY_MS));
  points += Math.min(2, 0.5 * Math.log2(1 + (entry.uses || 0)));
  const here = projectId ? entry.usedIn?.[projectId] : 0;
  if (here) points += 1.5 + Math.min(1.5, 0.5 * Math.log2(1 + here));
  if (entry.addedAt && now - entry.addedAt < 14 * DAY_MS) points += 1;
  return points;
}

const byPoints = (a: RankedTerm, b: RankedTerm): number => b.points - a.points || (key(a.term) < key(b.term) ? -1 : key(a.term) > key(b.term) ? 1 : 0);

/** Interleaves the project's ranked words with the shared ones; shared words never take more than their share of any prefix. */
function mergeCapped(own: readonly RankedTerm[], shared: readonly RankedTerm[], share: number = LIMITS.sharedShare): string[] {
  const merged: RankedTerm[] = [];
  let o = 0;
  let s = 0;
  while (o < own.length || s < shared.length) {
    const sharedAllowed = s < shared.length && (o >= own.length || s + 1 <= Math.ceil(share * (merged.length + 1)));
    if (sharedAllowed && (o >= own.length || shared[s].points > own[o].points)) merged.push(shared[s++]);
    else merged.push(own[o++]);
  }
  return merged.map((item) => item.term);
}

/**
 * Every term to bias the models with, most useful first for this project and moment: the project's own words, then the
 * shared ones and OpenWhispr's within their share. `context` is `{ projectId, now }`; without a project only shared words
 * count. Another project's words are never included.
 */
async function vocabulary(paths: DictionaryPaths, openWhisprPath?: string, context: VocabularyContext = {}): Promise<string[]> {
  const { projectId = '', projectName = '' } = context;
  const all = listTerms(paths);
  const disabled = new Set(all.filter((entry) => !entry.enabled && (!entry.projectId || entry.projectId === projectId)).map((entry) => key(entry.term)));
  const enabled = all.filter((entry) => entry.enabled);
  const own = enabled.filter((entry) => Boolean(projectId) && entry.projectId === projectId);
  const shared = enabled.filter((entry) => !entry.projectId);
  const taken = new Set(own.map((entry) => key(entry.term))); // the project's own spelling wins over a shared one
  const sharedKnown = new Set(shared.map((entry) => key(entry.term)));
  const outside: ScoreEntry[] = [];
  for (const term of await readOpenWhisprTerms(openWhisprPath)) if (!sharedKnown.has(key(term)) && sharedKnown.add(key(term))) outside.push({ term, source: 'openwhispr' });
  const rank = (entries: readonly ScoreEntry[]): RankedTerm[] => entries.map((entry) => ({ term: entry.term, points: score(entry, context) })).sort(byPoints);
  const merged = mergeCapped(rank(own), rank([...shared, ...outside].filter((entry) => !taken.has(key(entry.term)))));
  const cleanProject = String(projectName || '').replace(/\s+/g, ' ').trim();
  if (!cleanProject || cleanProject.length > MAX_TERM_LENGTH) return merged;
  const pinned = [cleanProject, ...projectBrandWords(cleanProject)].filter((term) => !disabled.has(key(term)));
  const pinKeys = new Set(pinned.map(key));
  return [...pinned, ...merged.filter((term) => !pinKeys.has(key(term)))];
}

/** Learned `[misheard, correct]` phonetic pairs relevant to this project, strongest first. */
function learnedAliases(paths: DictionaryPaths, projectId: string = '', { now = Date.now(), limit = 25 }: LearnedAliasesOptions = {}): Array<[string, string]> {
  const enabled = listTerms(paths).filter((entry) => entry.enabled && Array.isArray(entry.aliases) && entry.aliases.length && (!entry.projectId || entry.projectId === projectId));
  const ranked = enabled.map((entry) => ({ entry, points: score(entry, { projectId, now }) })).sort((a, b) => b.points - a.points);
  const pairs: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const { entry } of ranked) {
    for (const alias of entry.aliases || []) {
      const cleanAlias = String(alias || '').trim();
      if (!cleanAlias || seen.has(key(cleanAlias))) continue;
      seen.add(key(cleanAlias));
      pairs.push([cleanAlias, entry.term]);
      if (pairs.length >= limit) return pairs;
    }
  }
  return pairs;
}

/** The enabled words that appear in `text`, matched the way people type them: whole words, any case. */
function mentionedTerms<T extends { term: string }>(entries: readonly T[], text: string): T[] {
  const haystack = String(text || '').toLowerCase();
  if (!haystack.trim()) return [];
  const words = new Set(haystack.split(/[^\p{L}\p{N}_#+.'-]+/u).map((word) => word.replace(/^[.'-]+|[.'-]+$/g, '')).filter(Boolean));
  return entries.filter((entry) => {
    const wanted = key(entry.term);
    return /\s/.test(wanted) ? haystack.includes(wanted) : words.has(wanted);
  });
}

const MAX_TEXT = 6000;
/** What you typed or said, without pasted code, links and paths: those show what a file contains, not what you mean. */
const prose = (text: string): string => stripLinks(String(text || '').replace(/^use (?:skill|MCP|plugin) [^\r\n]+$/gm, '').replace(/```[\s\S]*?(?:```|$)/g, ' ')).slice(0, MAX_TEXT);

/**
 * Notes that the words in `text` were just sent from `projectId`, so they rank higher next time, most of all there.
 * Each word counts once per message. A word that belongs to another project's dictionary only records the cross-use (it
 * may be worth sharing); an unfamiliar term that looks like a name is counted towards a suggestion. Returns how many of
 * this project's words (or shared ones) were used.
 */
function recordUse(paths: DictionaryPaths, text: string, { projectId = '', now = Date.now() }: RecordUseOptions = {}): number {
  const data = load(paths);
  const body = prose(text);
  const enabled = data.terms.filter((entry) => entry.enabled);
  const hits = mentionedTerms(enabled, body);
  let changed = false;
  let usedHere = 0;
  for (const entry of hits) {
    const inScope = !entry.projectId || entry.projectId === projectId;
    if (inScope) { entry.uses = (entry.uses || 0) + 1; entry.lastUsedAt = now; usedHere++; }
    if (projectId) {
      entry.usedIn = { ...entry.usedIn, [projectId]: (entry.usedIn?.[projectId] || 0) + 1 };
      const projects = Object.entries(entry.usedIn);
      if (projects.length > MAX_PROJECT_STATS) entry.usedIn = Object.fromEntries(projects.sort((a, b) => b[1] - a[1]).slice(0, MAX_PROJECT_STATS));
    }
    changed = true;
  }
  if (projectId && noteUnfamiliar(data, body, projectId, now, new Set(hits.map((entry) => key(entry.term))))) changed = true;
  if (changed) save(paths.dictionaryFile, data);
  return usedHere;
}

function noteUnfamiliar(data: DictionaryData, body: string, projectId: string, now: number, mentioned: Set<string>): boolean {
  const known = new Set(data.terms.map((entry) => key(entry.term)));
  const ignored = new Set(data.ignored);
  let changed = false;
  const wordTokens = [...new Set(body.match(/[A-Za-z][A-Za-z0-9]{2,39}/g) || [])].filter(looksLikeTerm);
  const hyphenTokens = [...new Set(body.match(/\b[A-Za-z][A-Za-z0-9]{1,20}-[A-Za-z0-9][A-Za-z0-9-]{1,24}\b/g) || [])]
    .filter((token) => !/^(?:well|non|pre|post|self|re|co|anti|multi|cross|real|long|short|high|low|full|half|open|built|up|follow|step|one|two|three)-/i.test(token));
  const phraseTokens = [...new Set(titleRuns(body))].filter((phrase) => phrase.length <= MAX_TERM_LENGTH);
  const candidates = [...new Set([...wordTokens, ...hyphenTokens, ...phraseTokens])].slice(0, 30);
  for (const token of candidates) {
    if (known.has(key(token)) || mentioned.has(key(token)) || ignored.has(ignoredKey(projectId, token)) || ignored.has(key(token))) continue;
    const id = scopeKey(projectId, token);
    const seen = data.pending[id] || { term: token, projectId, n: 0 };
    data.pending[id] = { ...seen, n: seen.n + 1, last: now };
    changed = true;
  }
  const ids = Object.keys(data.pending);
  for (const id of ids) { // a term seen once or twice and then never again is a one-off
    const item = data.pending[id];
    if (!item || typeof item !== 'object' || !item.term || (item.n < LIMITS.suggestAfter && now - (item.last || 0) > 45 * DAY_MS)) { delete data.pending[id]; changed = true; }
  }
  const left = Object.entries(data.pending);
  if (left.length > LIMITS.pending) {
    for (const [id] of left.sort((a, b) => a[1].n - b[1].n || (a[1].last || 0) - (b[1].last || 0)).slice(0, left.length - LIMITS.pending)) delete data.pending[id];
    changed = true;
  }
  return changed;
}

/**
 * What Clanker proposes, never applies on its own: `add` is unfamiliar terms you typed in several messages in a project,
 * `share` is a project word that was also used in other projects.
 */
function suggestions(paths: DictionaryPaths): SuggestionsResult {
  const data = load(paths);
  const add = Object.values(data.pending).filter((item) => item.n >= LIMITS.suggestAfter && Boolean(item.projectId))
    .sort((a, b) => b.n - a.n || key(a.term).localeCompare(key(b.term))).slice(0, 8)
    .map((item) => ({ term: item.term, projectId: item.projectId, count: item.n }));
  const share = data.terms.filter((entry): entry is DictionaryEntry & { projectId: string } => Boolean(entry.enabled && entry.projectId && !entry.shareDismissed))
    .map((entry) => ({ entry, projects: Object.entries(entry.usedIn || {}).filter(([, uses]) => uses > 0) }))
    .filter(({ projects }) => projects.length >= 2 && projects.reduce((sum, [, uses]) => sum + uses, 0) >= 3)
    .sort((a, b) => b.projects.length - a.projects.length || key(a.entry.term).localeCompare(key(b.entry.term))).slice(0, 8)
    .map(({ entry, projects }) => ({ term: entry.term, projectId: entry.projectId, projects: projects.length }));
  return { add, share };
}

/** Takes a suggestion: `add` puts the term in that project's dictionary, `share` moves a project word to the shared one. */
function acceptSuggestion(paths: DictionaryPaths, kind: string, term: string, projectId: string): void {
  if (kind === 'share') return moveTerm(paths, term, { from: projectId, to: '' });
  addTerm(paths, term, { source: 'learned', projectId });
}

/** Declines a suggestion for good. */
function dismissSuggestion(paths: DictionaryPaths, kind: string, term: string, projectId: string): void {
  const data = load(paths);
  if (kind === 'share') {
    const entry = find(data, term, projectId);
    if (entry) entry.shareDismissed = true;
  } else {
    delete data.pending[scopeKey(projectId, term)];
    if (!data.ignored.includes(ignoredKey(projectId, term))) data.ignored.push(ignoredKey(projectId, term));
  }
  save(paths.dictionaryFile, data);
}

/** The words that fit Whisper's `prompt`: leading ones, up to the term and character caps. */
function promptTerms(terms: readonly string[]): string[] {
  const picked: string[] = [];
  let chars = 0;
  for (const term of terms) {
    if (picked.length >= LIMITS.promptTerms || chars + term.length + 2 > LIMITS.promptChars) break;
    picked.push(term);
    chars += term.length + 2;
  }
  return picked;
}

// AI model labels (e.g. "Claude Opus 4.6", "Claude Haiku High", "Gemini 4 Neon") must NEVER be
// injected into Whisper's `prompt` (<|startofprev|>): during pauses or non-English speech Whisper
// auto-completes them into runaway loops ("Claude Opus, Claude Ous, Claude Soneller...").
// Stage 2 cleanup handles model spellings safely via phonetically-gated `dictionaryTerms`.
const WHISPER_MODEL_TERM_RE = /\b(?:claude|opus|sonnet|haiku|gemini|codex|chatgpt|gpt[-\s]?\d|gpt[-\s]?oss|grok|llama|qwen|mistral|deepseek|whisper)\b/i;

/** Formats Whisper's conditioning prompt: compact, model-free domain terms within a strict cap. */
function whisperPrompt(terms: readonly string[], { projectName = '' }: WhisperPromptOptions = {}): string {
  const cleanProject = String(projectName || '').replace(/\s+/g, ' ').trim();
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const val = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!val || val.length < 2 || val.length > MAX_TERM_LENGTH) return;
    if (WHISPER_MODEL_TERM_RE.test(val)) return;
    const k = key(val);
    if (seen.has(k)) return;
    seen.add(k);
    candidates.push(val);
  };
  if (cleanProject && cleanProject.length <= MAX_TERM_LENGTH) push(cleanProject);
  for (const term of terms || []) push(term);

  const picked: string[] = [];
  let chars = 0;
  for (const term of candidates) {
    if (picked.length >= LIMITS.promptTerms || chars + term.length + (picked.length ? 2 : 0) > LIMITS.promptChars) break;
    picked.push(term);
    chars += term.length + (picked.length > 1 ? 2 : 0);
  }
  return picked.join(', ').trim();
}

/** What Settings shows: how many words there are, and how they split. Which of them reach a model is decided per recording and not shown. */
function usage(paths: DictionaryPaths): DictionaryUsageResult {
  const terms = listTerms(paths);
  const byProject: Record<string, number> = {};
  for (const entry of terms) if (entry.projectId) byProject[entry.projectId] = (byProject[entry.projectId] || 0) + 1;
  return {
    total: terms.length,
    enabled: terms.filter((entry) => entry.enabled).length,
    scanned: terms.filter(isScan).length,
    shared: terms.filter((entry) => !entry.projectId).length,
    byProject,
    limits: { entries: LIMITS.entries },
  };
}

/** Merges live entity names (model labels, @person handles, worktree branches) into Whisper conditioning terms without persisting them. */
function seedEntityTerms(terms: readonly string[] = [], { models = [], contacts = [], worktrees = [], limit = 16 }: SeedEntityOptions = {}): string[] {
  const seen = new Set((terms || []).map((t) => key(t)));
  const extras: string[] = [];
  const push = (raw: unknown): void => {
    const val = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!val || val.length < 2 || val.length > MAX_TERM_LENGTH) return;
    const k = key(val);
    if (seen.has(k) || extras.length >= limit) return;
    seen.add(k);
    extras.push(val);
  };
  for (const c of contacts || []) { push(c?.name); push(c?.handle); }
  for (const m of models || []) { if (m?.id && m.id !== 'auto') push(m.label || m.model); }
  for (const w of worktrees || []) push(w?.branch);
  return [...(terms || []), ...extras];
}

module.exports = {
  LIMITS,
  SOURCES,
  MAX_TERM_LENGTH,
  AUTO_SCAN_INTERVAL_MS,
  listTerms,
  listEnabledTerms,
  addTerm: serialized(addTerm),
  recordCorrection: serialized(recordCorrection),
  updateTerm: serialized(updateTerm),
  removeTerm: serialized(removeTerm),
  moveTerm: serialized(moveTerm),
  removeScanned: serialized(removeScanned),
  applyScan: serialized(applyScan),
  projectsNeedingScan,
  readOpenWhisprTerms,
  vocabulary,
  learnedAliases,
  promptTerms,
  whisperPrompt,
  seedEntityTerms,
  mentionedTerms,
  recordUse: serialized(recordUse),
  suggestions,
  acceptSuggestion: serialized(acceptSuggestion),
  dismissSuggestion: serialized(dismissSuggestion),
  score,
  usage,
};
