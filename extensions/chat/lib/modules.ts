'use strict';

// Optional modules: which exist, which are on, and installing one. A module is a folder with a manifest, its own program and its
// skills (modules/README.md). Everything agents or the user see about modules is made from `list()`: hints, commands, skills, settings.
//
// Reading happens here, because prompts and `clanker-preview` need it at once. Changes go to the Rust service (`clanker-core modules`,
// core/clanker-core/src/modules.rs), which the desktop app shares. Without a Rust binary (macOS, ARM) the same steps run here;
// test/modules.test.ts holds both to the same cases.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const zlib = require('node:zlib') as typeof import('node:zlib');
const { execFile } = require('node:child_process') as typeof import('node:child_process');
const { extensionRoot } = require('./paths.ts') as { extensionRoot: (fromDir?: string) => string };

/** on · off: installed, switched off · available: not installed · blocked: forbidden by the organisation, never shown to an agent */
type ModuleStatus = 'on' | 'off' | 'available' | 'blocked';
interface ModuleProgram { command: string; title: string; install: string }
interface CatalogEntry {
  id: string;
  title: string;
  summary: string;
  useWhen: string;
  commands: Record<string, string>;
  permissions: string[];
  programs: ModuleProgram[];
  version: string;
  size: number;
  sha256: string;
  /** Where a release keeps the archive. A development build has `file`, beside the catalog, instead. */
  url?: string;
  file?: string;
}
interface ModuleInfo extends CatalogEntry { status: ModuleStatus; dir?: string; installedVersion?: string; update?: boolean }
interface ModulePolicy { blockAll: boolean; blocked: string[]; downloads: boolean; alwaysAsk: boolean; error: string | null }
interface ModuleRecord { enabled: boolean; version: string; sha256: string; dir: string }
type ModuleError = Error & { code: string };
interface RustTarget { binary: string; prefixArgs: string[] }

const MAX_ARCHIVE = 64 * 1024 * 1024;
const MAX_UNPACKED = 256 * 1024 * 1024;
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 120_000;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

function refuse(code: string, message: string): ModuleError {
  return Object.assign(new Error(message), { code });
}

const modulesRoot = (env: NodeJS.ProcessEnv = process.env): string => path.join(env.CLANKER_HOME || path.join(os.homedir(), '.clanker'), 'modules');

/** The catalog of this extension version: written by the packaging script, or by `npm run build:host` in a checkout. */
function catalogFile(root: string = extensionRoot()): string {
  const packaged = path.join(root, 'modules', 'catalog.json');
  return fs.existsSync(packaged) ? packaged : path.join(root, 'out', 'modules', 'catalog.json');
}

function machinePolicyFile(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') return path.win32.join(env.ProgramData || 'C:\\ProgramData', 'Clanker', 'policy.json');
  if (platform === 'darwin') return '/Library/Application Support/Clanker/policy.json';
  return '/etc/clanker/policy.json';
}

const OPEN_POLICY: ModulePolicy = { blockAll: false, blocked: [], downloads: true, alwaysAsk: false, error: null };

/** A policy that cannot be understood blocks everything: a typing mistake must not open what it was meant to close. */
function parsePolicy(text: string): ModulePolicy {
  const broken = (error: string): ModulePolicy => ({ ...OPEN_POLICY, blockAll: true, error });
  const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  let root: unknown;
  try { root = JSON.parse(text); } catch { root = null; }
  if (!isObject(root)) return broken('The policy file is not a JSON object.');
  if (root.modules === undefined) return OPEN_POLICY;
  if (!isObject(root.modules)) return broken('"modules" in the policy file must be an object.');
  const policy = { ...OPEN_POLICY };
  for (const [key, value] of Object.entries(root.modules)) {
    if (key === 'blocked' && value === '*') policy.blockAll = true;
    else if (key === 'blocked' && Array.isArray(value) && value.every((id) => typeof id === 'string')) policy.blocked = value;
    else if ((key === 'downloads' || key === 'alwaysAsk') && typeof value === 'boolean') policy[key] = value;
    else return broken(`"modules.${key}" in the policy file is not understood.`);
  }
  return policy;
}

/** The machine-wide policy. CLANKER_POLICY_FILE only counts where there is none, so it cannot loosen one. */
function readPolicy({ file = machinePolicyFile(), env = process.env }: { file?: string; env?: NodeJS.ProcessEnv } = {}): ModulePolicy {
  let source = file;
  try { fs.lstatSync(source); } catch {
    if (!env.CLANKER_POLICY_FILE) return OPEN_POLICY;
    source = env.CLANKER_POLICY_FILE;
  }
  try { return parsePolicy(fs.readFileSync(source, 'utf8')); } catch (error) {
    return { ...OPEN_POLICY, blockAll: true, error: `The policy file could not be read: ${(error as Error).message}` };
  }
}

function readCatalog(file: string): CatalogEntry[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { modules?: CatalogEntry[] };
    return (Array.isArray(parsed.modules) ? parsed.modules : []).filter((entry) => ID.test(entry?.id || ''));
  } catch { return []; }
}

/** Reads a `.tgz` of plain files and folders. Links, long-name records and paths that lead out are refused, not skipped. */
function unpack(packed: Buffer): { rel: string; data: Buffer }[] {
  let tar: Buffer;
  try { tar = zlib.gunzipSync(packed, { maxOutputLength: MAX_UNPACKED }); } catch { throw refuse('archive', 'The module file is damaged.'); }
  const files: { rel: string; data: Buffer }[] = [];
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (from: number, len: number) => header.toString('utf8', from, from + len).split('\0', 1)[0].trim();
    const octal = field(124, 12), size = parseInt(octal, 8), kind = header[156], prefix = field(345, 155);
    const name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100), body = at + 512;
    if (!/^[0-7]+$/.test(octal) || body + size > tar.length) throw refuse('archive', 'The module file is damaged.');
    const rel = name.replace(/\/+$/, '');
    const safe = rel && !/[\\:]/.test(name) && !rel.startsWith('/') && !rel.split('/').some((part) => part === '..' || part === '.' || !part);
    if (!safe || (kind !== 0 && kind !== 0x30 && kind !== 0x35)) throw refuse('archive', `The module file holds an entry that is not allowed: ${name}`);
    if (kind !== 0x35) files.push({ rel, data: tar.subarray(body, body + size) });
    at = body + Math.ceil(size / 512) * 512;
  }
  return files;
}

const unique = () => `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;

class Modules {
  root: string;
  catalogPath: string;
  policyFile: string | undefined;
  env: NodeJS.ProcessEnv;
  rust: () => RustTarget | null;

  constructor({ root, catalog, policyFile, env = process.env, rust = () => null }: { root?: string; catalog?: string; policyFile?: string; env?: NodeJS.ProcessEnv; rust?: () => RustTarget | null } = {}) {
    this.root = root || modulesRoot(env);
    this.catalogPath = catalog || catalogFile();
    this.policyFile = policyFile;
    this.env = env;
    this.rust = rust;
  }

  policy(): ModulePolicy { return readPolicy({ ...(this.policyFile ? { file: this.policyFile } : {}), env: this.env }); }

  private state(): Record<string, ModuleRecord> {
    try {
      const found = (JSON.parse(fs.readFileSync(path.join(this.root, 'state.json'), 'utf8')) as { modules?: Record<string, ModuleRecord> }).modules;
      return found && typeof found === 'object' ? found : {};
    } catch { return {}; }
  }

  private save(modules: Record<string, ModuleRecord>): void {
    const tmp = path.join(this.root, `state.${unique()}.tmp`);
    try {
      fs.writeFileSync(tmp, `${JSON.stringify({ schema: 1, modules })}\n`);
      fs.renameSync(tmp, path.join(this.root, 'state.json'));
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  /** The folder of an installed module, if the recorded path stays inside the modules folder and still exists. */
  private installedDir(record?: ModuleRecord): string {
    if (!/^[a-z0-9-]+\/[A-Za-z0-9+-][A-Za-z0-9.+-]*$/.test(record?.dir || '')) return '';
    const dir = path.join(this.root, ...record!.dir.split('/'));
    return fs.existsSync(path.join(dir, 'plugin.json')) ? dir : '';
  }

  private describe(entry: CatalogEntry, state = this.state(), policy = this.policy()): ModuleInfo {
    const record = state[entry.id], dir = this.installedDir(record);
    const status: ModuleStatus = policy.blockAll || policy.blocked.includes(entry.id) ? 'blocked' : !dir ? 'available' : record.enabled === true ? 'on' : 'off';
    return { ...entry, status, ...(dir ? { dir, installedVersion: record.version, update: record.sha256 !== entry.sha256 } : {}) };
  }

  list(): ModuleInfo[] {
    const state = this.state(), policy = this.policy();
    return readCatalog(this.catalogPath).map((entry) => this.describe(entry, state, policy));
  }

  get(id: string): ModuleInfo | null { return this.list().find((m) => m.id === id) || null; }

  /** The module a `clanker-preview` command belongs to. */
  forCommand(command: string): ModuleInfo | null { return this.list().find((m) => Object.hasOwn(m.commands || {}, command)) || null; }

  install(id: string, archive: string): Promise<ModuleInfo> {
    return this.change('install', id, ['--archive', archive], () => {
      const entry = this.allowed(id);
      if (fs.statSync(archive).size > MAX_ARCHIVE) throw refuse('archive', 'The module file is too large.');
      const packed = fs.readFileSync(archive), hash = crypto.createHash('sha256').update(packed).digest('hex');
      if (hash !== entry.sha256) throw refuse('hash', 'This file is not the module this version of Clanker expects. Nothing was installed.');
      if (!/^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(entry.version)) throw refuse('catalog', 'The module catalog is damaged.');
      const files = unpack(packed);
      return this.locked(() => {
        const staging = path.join(this.root, `.staging-${unique()}`), rel = `${id}/${entry.version}-${hash.slice(0, 8)}`, dir = path.join(this.root, rel);
        try {
          for (const file of files) {
            const target = path.join(staging, file.rel);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, file.data, { flag: 'wx' });
          }
          this.checkManifest(staging, entry);
          fs.mkdirSync(path.dirname(dir), { recursive: true });
          // The same version may lie there half-deleted or changed by hand: replace it.
          const old = path.join(this.root, `.old-${unique()}`), hadOld = fs.existsSync(dir);
          if (hadOld) fs.renameSync(dir, old);
          try { fs.renameSync(staging, dir); } catch (error) { if (hadOld) fs.renameSync(old, dir); throw error; }
          if (hadOld) fs.rmSync(old, { recursive: true, force: true });
        } finally { fs.rmSync(staging, { recursive: true, force: true }); }
        this.save({ ...this.state(), [id]: { enabled: true, version: entry.version, sha256: hash, dir: rel } });
        this.prune(id, path.basename(rel));
      });
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<ModuleInfo> {
    return this.change(enabled ? 'enable' : 'disable', id, [], () => {
      if (enabled) this.allowed(id); else this.entry(id);
      const missing = refuse('missing', `"${id}" is not installed.`);
      if (!fs.existsSync(this.root)) throw missing;
      this.locked(() => {
        const state = this.state();
        if (!this.installedDir(state[id])) throw missing;
        this.save({ ...state, [id]: { ...state[id], enabled } });
      });
    });
  }

  /** Always allowed, also for a blocked module, and does nothing when it is not installed. */
  remove(id: string): Promise<ModuleInfo> {
    return this.change('remove', id, [], () => {
      this.entry(id);
      if (!fs.existsSync(this.root)) return;
      this.locked(() => {
        const { [id]: gone, ...rest } = this.state();
        if (gone) this.save(rest);
        this.prune(id, '');
      });
    });
  }

  private entry(id: string): CatalogEntry {
    const entry = readCatalog(this.catalogPath).find((e) => e.id === id);
    if (!entry) throw refuse('unknown', `There is no module "${id}".`);
    return entry;
  }

  private allowed(id: string): CatalogEntry {
    const entry = this.entry(id);
    if (this.describe(entry).status === 'blocked') throw refuse('blocked', `Your organisation has blocked "${id}" on this computer.`);
    return entry;
  }

  /** The archive must be what the catalog says it is, with the program it promises. */
  private checkManifest(dir: string, entry: CatalogEntry): void {
    let manifest: { version?: string; clanker?: { id?: string } } = {};
    try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); } catch { /* told below */ }
    if (manifest.clanker?.id !== entry.id || manifest.version !== entry.version) throw refuse('archive', 'The module file does not match the catalog.');
    if (!fs.existsSync(path.join(dir, 'main.js'))) throw refuse('archive', 'The module file has no program in it.');
  }

  /** Deletes other versions of a module. One that is still running may stay until next time. */
  private prune(id: string, keep: string): void {
    const home = path.join(this.root, id);
    let names: string[] = [];
    try { names = fs.readdirSync(home); } catch { return; }
    for (const name of names) if (name !== keep) { try { fs.rmSync(path.join(home, name), { recursive: true, force: true }); } catch { /* in use */ } }
    if (!keep) { try { fs.rmdirSync(home); } catch { /* a version in use is still there */ } }
  }

  /** One change at a time, across windows and apps. A lock left by a crash is taken over. */
  private locked(work: () => void): void {
    fs.mkdirSync(this.root, { recursive: true });
    const lock = path.join(this.root, '.lock'), start = Date.now();
    for (;;) {
      try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && !(process.platform === 'win32' && code === 'EPERM')) throw refuse('io', `The modules folder is not writable: ${(error as Error).message}`);
      }
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
      if (age > LOCK_STALE_MS) { fs.rmSync(lock, { force: true }); continue; }
      if (Date.now() - start > LOCK_WAIT_MS) throw refuse('busy', 'Another window is changing modules. Try again in a moment.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    try { work(); } finally { fs.rmSync(lock, { force: true }); }
  }

  /** Asks the Rust service, and does the step here when there is none or it is too old to know modules. */
  private async change(command: string, id: string, args: string[], local: () => void): Promise<ModuleInfo> {
    const rust = this.rust();
    const answer = rust && await new Promise<{ ok?: boolean; code?: string; error?: string } | null>((resolve) => {
      const child = execFile(rust.binary, [...rust.prefixArgs, 'modules', command, id, '--catalog', this.catalogPath, '--root', this.root, ...args], { env: this.env, windowsHide: true, timeout: 120_000, encoding: 'utf8' }, (_error, stdout) => {
        try { resolve(JSON.parse(stdout.trim().split('\n').pop() || '')); } catch { resolve(null); }
      });
      child.stdin?.end(); // an older binary waits for chat requests here; this ends it
    });
    if (typeof answer?.ok !== 'boolean') local();
    else if (!answer.ok) throw refuse(answer.code || 'io', answer.error || 'The module service failed.');
    return this.describe(this.entry(id));
  }
}

/** Programs a module needs that are not on this computer's PATH. */
function missingPrograms(info: Pick<ModuleInfo, 'programs'>, env: NodeJS.ProcessEnv = process.env): ModuleProgram[] {
  const dirs = [...(env.PATH || env.Path || '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin')].filter(Boolean);
  const names = (command: string) => (process.platform === 'win32' ? [`${command}.exe`, `${command}.cmd`, command] : [command]);
  return (info.programs || []).filter((p) => !dirs.some((dir) => names(p.command).some((name) => fs.existsSync(path.join(dir, name)))));
}

/** What an agent is told about one module. Blocked modules never get here. */
function forAgent(info: ModuleInfo): Record<string, unknown> {
  const missing = missingPrograms(info);
  const skills = info.status === 'on' && info.dir ? skillFiles(info.dir) : [];
  return {
    id: info.id,
    title: info.title,
    status: info.status === 'on' ? 'on' : 'not installed',
    summary: info.summary,
    useWhen: info.useWhen,
    commands: Object.fromEntries(Object.entries(info.commands).map(([name, about]) => [`~/.clanker/clanker-preview ${name}`, about])),
    ...(skills.length ? { readFirst: skills } : {}),
    ...(missing.length ? { alsoNeeds: missing.map((p) => `${p.title} is not on this computer: ${p.install}`) } : {}),
  };
}

const skillsDir = (dir: string): string => path.join(dir, 'skills');
function skillFiles(dir: string): string[] {
  try { return fs.readdirSync(skillsDir(dir)).map((name) => path.join(skillsDir(dir), name, 'SKILL.md')).filter((file) => fs.existsSync(file)); } catch { return []; }
}

module.exports = { Modules, modulesRoot, catalogFile, machinePolicyFile, parsePolicy, readPolicy, unpack, missingPrograms, forAgent, skillsDir, skillFiles };
