'use strict';

// Authenticated local IPC server + atomic file-mailbox fallback for `clanker-ctl` & Claude MCP.
// Gives AI agents minimal-token control over Routines, Parallel Queue, Worktrees, and Git Tree
// while strictly enforcing per-turn scoped tokens, project isolation, and worker restrictions.

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const WORKER_FORBIDDEN_OPS = new Set([
  'routine.start',
  'queue.split',
  'wt.create',
  'wt.new',
  'wt.remove',
  'agent.delegate',
  'lane.steer',
  'lane.handoff',
  'supervisor.start',
  'supervisor.stop',
  'supervisor.tick',
  'stage.close',
]);

function makeSocketPath() {
  const suffix = `${process.pid}-${crypto.randomBytes(5).toString('hex')}`;
  if (process.platform === 'win32') return `\\\\.\\pipe\\clanker-ctl-${suffix}`;
  return path.join(os.tmpdir(), `clanker-ctl-${suffix}.sock`);
}

function timingSafeMatch(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

class CtlSocketServer {
  handler: any;
  socketPath: string;
  server: any;
  tokens: Map<any, any>;
  mailboxDirs: Map<any, any>;
  mailboxTimer: any;
  processingMail: Set<any>;
  closed: boolean;

  /**
   * @param {object} opts
   * @param {(op: string, params: object, ctx: object) => Promise<object>} opts.handler
   * @param {string} [opts.socketPath]
   */
  constructor({ handler, socketPath = makeSocketPath() }: Record<string, any> = {}) {
    if (typeof handler !== 'function') throw new Error('CtlSocketServer requires a handler function.');
    this.handler = handler;
    this.socketPath = socketPath;
    this.server = null;
    this.tokens = new Map(); // token -> { chatId, projectId, repoRoot, workspaceDir, isWorker, mailboxDir }
    this.mailboxDirs = new Map(); // mailboxDir -> refCount
    this.mailboxTimer = null;
    this.processingMail = new Set();
    this.closed = false;
  }

  async start() {
    if (this.server || this.closed) return this.socketPath;
    if (process.platform !== 'win32') {
      try { if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath); } catch { /* ignore */ }
    }
    await new Promise<void>((resolve, reject) => {
      const srv = net.createServer((socket) => this.handleConnection(socket));
      srv.on('error', reject);
      srv.listen(this.socketPath, () => {
        if (process.platform !== 'win32') {
          try { fs.chmodSync(this.socketPath, 0o600); } catch { /* ignore */ }
        }
        this.server = srv;
        resolve();
      });
    });
    return this.socketPath;
  }

  /** Issues a scoped per-turn token and optional atomic file-mailbox dir for sandboxed CLIs. */
  issueTurnToken({ chatId, projectId = null, repoRoot = null, workspaceDir = null, isWorker = false }: Record<string, any> = {}) {
    const token = crypto.randomBytes(24).toString('hex');
    const mailboxDir = workspaceDir ? path.join(workspaceDir, '_work', 'clanker', 'ctl') : null;
    this.tokens.set(token, { chatId, projectId, repoRoot, workspaceDir, isWorker: Boolean(isWorker), mailboxDir });
    if (mailboxDir) {
      this.mailboxDirs.set(mailboxDir, (this.mailboxDirs.get(mailboxDir) || 0) + 1);
      this.ensureMailboxPoller();
    }
    return {
      token,
      socketPath: this.socketPath,
      mailboxDir,
      env: {
        CLANKER_CTL_SOCKET: this.socketPath,
        CLANKER_CTL_TOKEN: token,
        ...(mailboxDir ? { CLANKER_CTL_MAILBOX: mailboxDir } : {}),
      },
    };
  }

  revokeTurnToken(token) {
    if (!token) return;
    const entry = this.tokens.get(token);
    if (!entry) return;
    this.tokens.delete(token);
    if (entry.mailboxDir) {
      const next = (this.mailboxDirs.get(entry.mailboxDir) || 1) - 1;
      if (next <= 0) this.mailboxDirs.delete(entry.mailboxDir);
      else this.mailboxDirs.set(entry.mailboxDir, next);
      if (this.mailboxDirs.size === 0 && this.mailboxTimer) {
        clearInterval(this.mailboxTimer);
        this.mailboxTimer = null;
      }
    }
  }

  authenticate(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    for (const [stored, ctx] of this.tokens.entries()) {
      if (timingSafeMatch(stored, rawToken)) return ctx;
    }
    return null;
  }

  async dispatchRequest(req) {
    if (!req || typeof req !== 'object') {
      return { ok: false, error: 'Invalid request frame.' };
    }
    const ctx = this.authenticate(req.token);
    if (!ctx) return { ok: false, error: 'Unauthorized: invalid or expired CLANKER_CTL_TOKEN.' };
    const op = String(req.op || '').trim();
    if (!op) return { ok: false, error: 'Missing operation name.' };
    if (ctx.isWorker && WORKER_FORBIDDEN_OPS.has(op)) {
      return { ok: false, error: `Operation "${op}" is not permitted from a routine worker lane.` };
    }
    try {
      const result = await this.handler(op, req.params && typeof req.params === 'object' ? req.params : {}, ctx);
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }

  handleConnection(socket) {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > 512 * 1024) {
        socket.end(`${JSON.stringify({ ok: false, error: 'Request too large.' })}\n`);
        return;
      }
      const nl = buffer.indexOf('\n');
      if (nl < 0) return;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      let parsed;
      try { parsed = JSON.parse(line); } catch {
        socket.end(`${JSON.stringify({ ok: false, error: 'Malformed JSON.' })}\n`);
        return;
      }
      void this.dispatchRequest(parsed).then((reply) => {
        if (!socket.destroyed) socket.end(`${JSON.stringify(reply)}\n`);
      });
    });
    socket.on('error', () => {});
  }

  ensureMailboxPoller() {
    if (this.mailboxTimer || this.closed) return;
    this.mailboxTimer = setInterval(() => this.pollMailboxes(), 80);
    this.mailboxTimer.unref?.();
  }

  pollMailboxes() {
    for (const dir of this.mailboxDirs.keys()) {
      let names;
      try {
        if (!fs.existsSync(dir)) continue;
        names = fs.readdirSync(dir);
      } catch { continue; }
      for (const name of names) {
        if (!/^req-[A-Za-z0-9_-]+\.json$/.test(name)) continue;
        const full = path.join(dir, name);
        if (this.processingMail.has(full)) continue;
        this.processingMail.add(full);
        const id = name.slice(4, -5);
        const resPath = path.join(dir, `res-${id}.json`);
        void (async () => {
          try {
            const raw = fs.readFileSync(full, 'utf8');
            try { fs.unlinkSync(full); } catch { /* ignore */ }
            let parsed;
            try { parsed = JSON.parse(raw); } catch {
              atomicWriteJson(resPath, { ok: false, error: 'Malformed JSON.' });
              return;
            }
            const reply = await this.dispatchRequest(parsed);
            atomicWriteJson(resPath, reply);
          } catch { /* ignore */ } finally {
            this.processingMail.delete(full);
          }
        })();
      }
    }
  }

  close() {
    this.closed = true;
    if (this.mailboxTimer) { clearInterval(this.mailboxTimer); this.mailboxTimer = null; }
    this.tokens.clear();
    this.mailboxDirs.clear();
    if (this.server) {
      try { this.server.close(); } catch { /* ignore */ }
      this.server = null;
    }
    if (process.platform !== 'win32') {
      try { if (fs.existsSync(this.socketPath)) fs.unlinkSync(this.socketPath); } catch { /* ignore */ }
    }
  }
}

module.exports = {
  CtlSocketServer,
  WORKER_FORBIDDEN_OPS,
  makeSocketPath,
};
