'use strict';

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { SUFFIX, readMarkup } = require('./markup.ts');
const { lazyOutputRef } = require('./tool-output-store.ts');

const SEAL = Buffer.from(',"_clankerSeal":"');
const END = Buffer.from('"}');
const SIGNATURE_LENGTH = SEAL.length + 64 + END.length;
const CHECKPOINT_BACKUP_MS = 60000;

type SnapshotInput = string | Buffer | Array<string | Buffer>;
interface RecoveryJob {
  file: string;
  validate: (bytes: Buffer) => any;
  seed: boolean;
  chat: any;
}

const errCode = (error: unknown): string | undefined =>
  error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : undefined;

const footer = (digest: Buffer): Buffer => Buffer.concat([SEAL, Buffer.from(digest.toString('hex')), END]);

const names = (dir: string): string[] => {
  try { return fs.readdirSync(dir); } catch (error) { if (errCode(error) === 'ENOENT') return []; throw error; }
};

const stamp = (file: string): string | null => {
  try {
    const stat = fs.statSync(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch (error) { if (errCode(error) === 'ENOENT') return null; throw error; }
};

function atomicWrite(file: string, bytes: string | Buffer): void {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function initialiseKey(file: string, key: Buffer): Buffer {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    atomicWrite(temporary, key);
    try { fs.linkSync(temporary, file); } catch (error) { if (errCode(error) !== 'EEXIST') throw error; }
    return fs.readFileSync(file);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function recoveryDirectory(sessionDir: string): string {
  // Windows: %LOCALAPPDATA%; Linux and macOS: the XDG data directory, not a visible folder in the home directory.
  const data = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  const base = process.env.AI_CHAT_PANEL_RECOVERY_DIR || path.join(data || os.homedir(), 'Clanker Controller', 'recovery');
  const resolved = path.resolve(sessionDir);
  const profile = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return path.join(base, crypto.createHash('sha256').update(profile).digest('hex').slice(0, 24));
}

class ChatRecovery {
  sessionDir: string;
  dir: string;
  chats: string;
  localKey: string;
  archiveKey: string;
  key: Buffer;
  pending: Map<string, RecoveryJob>;
  lastCheckpoint: Map<string, number>;
  signingKey?: Promise<any>;
  running: Promise<void> | null = null;

  constructor(sessionDir: string, dir = recoveryDirectory(sessionDir)) {
    this.sessionDir = path.resolve(sessionDir);
    this.dir = path.resolve(dir);
    const relative = path.relative(this.sessionDir, this.dir);
    if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new Error('Clanker recovery must be outside the session directory');
    }
    this.chats = path.join(this.dir, 'chats');
    this.localKey = path.join(this.sessionDir, 'snapshot.key');
    this.archiveKey = path.join(this.dir, 'snapshot.key');
    fs.mkdirSync(this.sessionDir, { recursive: true });
    fs.mkdirSync(this.chats, { recursive: true, mode: 0o700 });
    const knownKey = [this.archiveKey, this.localKey].find(file => fs.existsSync(file));
    this.key = initialiseKey(this.archiveKey, knownKey ? fs.readFileSync(knownKey) : crypto.randomBytes(32));
    if (this.key.length !== 32) throw new Error('Invalid Clanker recovery key');
    if (!initialiseKey(this.localKey, this.key).equals(this.key)) atomicWrite(this.localKey, this.key);
    this.pending = new Map();
    this.lastCheckpoint = new Map();
  }

  file(file: string): string { return path.join(this.chats, path.basename(file).replace(/\.bak$/, '')); }
  marker(file: string): string {
    const id = path.basename(file).replace(/^\d+_/, '').replace(/\.json(?:\.bak)?$/, '');
    return path.join(this.chats, id + '.deleted');
  }
  deleted(file: string): boolean { return fs.existsSync(this.marker(file)); }
  list(): string[] { return [...new Set(names(this.chats).filter(name => /\.json(?:\.bak)?$/.test(name)).map(name => name.replace(/\.bak$/, '')))]; }

  digest(bytes: Buffer): Buffer { return crypto.createHmac('sha256', this.key).update(bytes).digest(); }

  getCryptoKey(): Promise<any> {
    const { subtle } = crypto.webcrypto;
    this.signingKey ??= subtle.importKey('raw', this.key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    return this.signingKey;
  }

  /** Normalizes a snapshot (string, Buffer, or zero-copy Buffer[] parts) into non-empty body slices without the trailing `}`. */
  bodyParts(value: SnapshotInput): Buffer[] {
    const raw = Array.isArray(value)
      ? value.map(part => (Buffer.isBuffer(part) ? part : Buffer.from(part)))
      : [Buffer.isBuffer(value) ? value : Buffer.from(value)];
    const parts = raw.filter(part => part.length > 0);
    if (!parts.length) return [];
    const last = parts[parts.length - 1];
    if (last.length > 1) parts[parts.length - 1] = last.subarray(0, -1);
    else parts.pop();
    return parts;
  }

  /** Zero-copy synchronous signing for multi-part snapshots (avoids concatenating 90+ MB buffers). */
  signParts(value: SnapshotInput): Buffer[] {
    const parts = this.bodyParts(value);
    const hmac = crypto.createHmac('sha256', this.key);
    for (const part of parts) hmac.update(part);
    return [...parts, footer(hmac.digest())];
  }

  async signCheckpoint(value: SnapshotInput): Promise<Buffer[]> {
    if (Array.isArray(value)) {
      const parts = this.bodyParts(value);
      const hmac = crypto.createHmac('sha256', this.key);
      const CHUNK = 4 * 1024 * 1024;
      for (const part of parts) {
        if (part.length <= CHUNK) {
          hmac.update(part);
          continue;
        }
        for (let offset = 0; offset < part.length; offset += CHUNK) {
          hmac.update(part.subarray(offset, Math.min(part.length, offset + CHUNK)));
          if (offset + CHUNK < part.length) await new Promise(resolve => setImmediate(resolve));
        }
      }
      return [...parts, footer(hmac.digest())];
    }
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const body = bytes.subarray(0, -1);
    const digest = Buffer.from(await crypto.webcrypto.subtle.sign('HMAC', await this.getCryptoKey(), body));
    return [body, footer(digest)];
  }

  signed(value: SnapshotInput): Buffer {
    if (Array.isArray(value)) return Buffer.concat(this.signParts(value));
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const body = bytes.subarray(0, -1);
    return Buffer.concat([body, footer(this.digest(body))]);
  }

  inspect(bytes: Buffer): { bytes: Buffer; sealed: boolean } {
    const boundary = bytes.length - SIGNATURE_LENGTH;
    const sealed = boundary > 0 && bytes.subarray(boundary, boundary + SEAL.length).equals(SEAL);
    if (!sealed) {
      let end = bytes.length;
      while (end && [9, 10, 13, 32].includes(bytes[end - 1])) end--;
      return { bytes: bytes.subarray(0, end), sealed };
    }
    const body = bytes.subarray(0, boundary);
    const seal = Buffer.from(bytes.toString('ascii', boundary + SEAL.length, bytes.length - END.length), 'hex');
    if (seal.length !== 32 || !bytes.subarray(-END.length).equals(END) || !crypto.timingSafeEqual(seal, this.digest(body))) {
      throw new Error('Invalid Clanker snapshot seal');
    }
    return { bytes, sealed };
  }

  async inspectAsync(bytes: Buffer): Promise<{ bytes: Buffer; sealed: boolean }> {
    const boundary = bytes.length - SIGNATURE_LENGTH;
    const sealed = boundary > 0 && bytes.subarray(boundary, boundary + SEAL.length).equals(SEAL);
    if (!sealed) {
      let end = bytes.length;
      while (end && [9, 10, 13, 32].includes(bytes[end - 1])) end--;
      return { bytes: bytes.subarray(0, end), sealed };
    }
    const body = bytes.subarray(0, boundary);
    const seal = Buffer.from(bytes.toString('ascii', boundary + SEAL.length, bytes.length - END.length), 'hex');
    if (seal.length !== 32 || !bytes.subarray(-END.length).equals(END) || !(await crypto.webcrypto.subtle.verify('HMAC', await this.getCryptoKey(), seal, body))) {
      throw new Error('Invalid Clanker snapshot seal');
    }
    return { bytes, sealed };
  }

  read<T>(file: string, validate: (bytes: Buffer) => T): T {
    const raw = fs.readFileSync(file);
    const { bytes, sealed } = this.inspect(raw);
    if (!sealed) {
      const archive = this.file(file);
      const saved = [archive, archive + '.bak'].find(candidate => fs.existsSync(candidate));
      if (saved) {
        const previous = this.inspect(fs.readFileSync(saved));
        if (!previous.sealed || !bytes.subarray(0, -1).equals(previous.bytes.subarray(0, -SIGNATURE_LENGTH))) {
          throw new Error('Unverified change to protected Clanker snapshot');
        }
      }
      if (!saved) this.enqueue(file, validate, { seed: true });
    }
    return validate(bytes);
  }

  async readAsync<T>(file: string, validate: (bytes: Buffer) => T): Promise<T> {
    const raw = await fs.promises.readFile(file);
    const { bytes, sealed } = await this.inspectAsync(raw);
    if (!sealed) {
      const archive = this.file(file);
      const saved = [archive, archive + '.bak'].find(candidate => fs.existsSync(candidate));
      if (saved) {
        const previous = await this.inspectAsync(await fs.promises.readFile(saved));
        if (!previous.sealed || !bytes.subarray(0, -1).equals(previous.bytes.subarray(0, -SIGNATURE_LENGTH))) {
          throw new Error('Unverified change to protected Clanker snapshot');
        }
      }
      if (!saved) this.enqueue(file, validate, { seed: true });
    }
    return validate(bytes);
  }

  restore<T>(file: string, validate: (bytes: Buffer) => T): T | null {
    if (this.deleted(file)) return null;
    let failure: unknown;
    for (const candidate of [this.file(file), this.file(file) + '.bak']) {
      try {
        const raw = fs.readFileSync(candidate);
        const { bytes, sealed } = this.inspect(raw);
        if (!sealed) throw new Error('Unsealed Clanker recovery copy');
        const chat = validate(bytes);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        initialiseKey(this.localKey, this.key);
        atomicWrite(file, raw);
        this.restoreAssets(chat);
        return chat;
      } catch (error) { if (errCode(error) !== 'ENOENT') failure = error; }
    }
    if (failure) throw failure;
    return null;
  }

  delete(file: string): void {
    atomicWrite(this.marker(file), '');
    this.pending.delete(this.file(file));
    this.lastCheckpoint.delete(this.file(file));
    for (const target of [this.file(file), this.file(file) + '.bak']) {
      try { fs.unlinkSync(target); } catch (error) { if (errCode(error) !== 'ENOENT') throw error; }
    }
  }

  undelete(file: string): void {
    try { fs.unlinkSync(this.marker(file)); } catch (error) { if (errCode(error) !== 'ENOENT') throw error; }
  }

  projectBackup(): string { return path.join(this.dir, 'projects.json'); }

  saveProjects(items: unknown[]): void {
    atomicWrite(this.projectBackup(), this.signed(JSON.stringify({ items })));
  }

  readProjects(file: string): any[] {
    const backup = this.projectBackup();
    if (fs.existsSync(backup)) {
      try {
        const { bytes, sealed } = this.inspect(fs.readFileSync(backup));
        const { items } = JSON.parse(bytes.toString());
        if (!sealed || !Array.isArray(items)) throw new Error('Invalid Clanker project recovery copy');
        const text = JSON.stringify(items, null, 2);
        const live = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        if (live !== text) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          atomicWrite(file, text);
        }
        return items;
      } catch (error) {
        require('./log.ts').error('chat recovery', 'Could not verify or restore project registry:', error);
      }
    }
    for (const previous of [file, file + '.bak']) {
      if (!fs.existsSync(previous)) continue;
      let items: unknown;
      try { items = JSON.parse(fs.readFileSync(previous, 'utf8')); } catch { continue; }
      if (!Array.isArray(items)) continue;
      if (!fs.existsSync(backup)) this.saveProjects(items);
      return items;
    }
    if (fs.existsSync(file) || fs.existsSync(backup)) throw new Error('Clanker could not read the project registry or its recovery copy');
    return [];
  }

  assets(chat: any, sidecarRoot = this.sessionDir): Set<string> {
    const files = new Set<unknown>();
    for (const message of chat.messages) {
      for (const file of message.attachments || []) files.add(file);
      const ref = message.event?.outputBlob?.sha256 || lazyOutputRef(message.event)?.sha256;
      if (/^[0-9a-f]{64}$/.test(ref)) files.add(path.join(this.sessionDir, 'chats', 'tool-output', ref + '.gz'));
    }
    for (const file of chat.draftAttachments || []) files.add(file);
    for (const turn of chat.turnQueue?.turns || []) for (const file of turn.attachments || []) files.add(file);
    const attachment = /^(?:attachments|projects[\\/][a-zA-Z0-9_-]+[\\/]attachments)[\\/]/;
    const assets = new Set<string>();
    for (const file of files) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
      const relative = path.relative(this.sessionDir, file);
      if (/^chats[\\/]tool-output[\\/]/.test(relative)) assets.add(relative);
      if (!attachment.test(relative)) continue;
      assets.add(relative);
      assets.add(relative + SUFFIX);
      const markup = readMarkup(path.join(sidecarRoot, relative));
      if (!markup || !path.isAbsolute(markup.original)) continue;
      const original = path.relative(this.sessionDir, markup.original);
      if (!attachment.test(original)) continue;
      try {
        const source = fs.realpathSync(path.join(sidecarRoot, original));
        const resolved = path.relative(fs.realpathSync(sidecarRoot), source);
        if (attachment.test(resolved) && fs.statSync(source).isFile()) assets.add(original);
      } catch { /* A missing original does not prevent recovery of the flattened copy. */ }
    }
    return assets;
  }

  restoreAssets(chat: any): void {
    for (const file of this.assets(chat, this.dir)) {
      const source = path.join(this.dir, file);
      const target = path.join(this.sessionDir, file);
      if (fs.existsSync(target) || !fs.existsSync(source)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      atomicWrite(target, fs.readFileSync(source));
    }
  }

  enqueue(file: string, validate: (bytes: Buffer) => any, { seed = false, checkpoint = false, chat = null }: { seed?: boolean; checkpoint?: boolean; chat?: any } = {}): void {
    const archive = this.file(file);
    if (checkpoint && Date.now() - (this.lastCheckpoint.get(archive) || 0) < CHECKPOINT_BACKUP_MS) return;
    this.lastCheckpoint.set(archive, Date.now());
    this.pending.set(archive, { file, validate, seed, chat });
    this.start();
  }

  start(): void {
    if (this.running) return;
    this.running = Promise.resolve().then(() => this.drain()).finally(() => {
      this.running = null;
      if (this.pending.size) this.start();
    });
  }

  async drain(): Promise<void> {
    while (this.pending.size) {
      const first = this.pending.entries().next().value as [string, RecoveryJob];
      const [archive, job] = first;
      this.pending.delete(archive);
      const { file, validate, seed, chat: knownChat } = job;
      const temporary = `${archive}.${crypto.randomUUID()}.tmp`;
      try {
        const original = stamp(file);
        if (!original || this.deleted(file) || (seed && fs.existsSync(archive))) continue;
        // On Windows a synchronous chat save can race this reader. Close the handle before yielding to a writer.
        const raw = process.platform === 'win32' ? fs.readFileSync(file) : await fs.promises.readFile(file);
        const { bytes, sealed } = await this.inspectAsync(raw);
        if (!sealed && (!seed || fs.existsSync(archive + '.bak'))) continue;
        // A sealed snapshot just committed by ChatStore already has its validated in-memory `chat`; skip a
        // duplicate 90+ MB JSON.parse (+445 MB V8 heap spike) when the verified filename ID matches.
        const expectedId = path.basename(file).replace(/^\d+_/, '').replace(/\.json(?:\.bak)?$/, '');
        const chat = sealed && knownChat && knownChat.id === expectedId && Array.isArray(knownChat.messages)
          ? knownChat
          : validate(bytes);
        for (const asset of this.assets(chat)) {
          const from = path.join(this.sessionDir, asset);
          const to = path.join(this.dir, asset);
          if (fs.existsSync(to) || !fs.existsSync(from)) continue;
          await fs.promises.mkdir(path.dirname(to), { recursive: true });
          const staged = `${to}.${crypto.randomUUID()}.tmp`;
          try {
            await fs.promises.copyFile(from, staged);
            const handle = await fs.promises.open(staged, 'r+');
            try { await handle.sync(); } finally { await handle.close(); }
            if (!fs.existsSync(to)) fs.renameSync(staged, to);
          } catch (error) { if (errCode(error) !== 'ENOENT') throw error; }
          finally { if (fs.existsSync(staged)) fs.unlinkSync(staged); }
        }
        const handle = await fs.promises.open(temporary, 'wx');
        try { await handle.writeFile(sealed ? raw : this.signed(bytes)); await handle.sync(); }
        finally { await handle.close(); }
        if (!this.deleted(file) && stamp(file) === original && !(seed && fs.existsSync(archive))) {
          if (fs.existsSync(archive)) {
            const previous = temporary + '.previous';
            try {
              fs.linkSync(archive, previous);
              fs.renameSync(previous, archive + '.bak');
            } finally { if (fs.existsSync(previous)) fs.unlinkSync(previous); }
          }
          fs.renameSync(temporary, archive);
        }
      } catch (error) {
        require('./log.ts').error('chat recovery', 'Could not back up chat:', error);
      } finally {
        try { fs.unlinkSync(temporary); } catch (error) { if (errCode(error) !== 'ENOENT') require('./log.ts').warn('chat recovery', error); }
      }
    }
  }

  async flush(): Promise<void> { while (this.running) await this.running; }
}

module.exports = { ChatRecovery, recoveryDirectory };
