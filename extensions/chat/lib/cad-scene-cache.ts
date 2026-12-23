const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const KEY_RE = /^[0-9a-f]{64}$/;
const SUFFIX = '.ccs';
const ENTRY_RE = /^[0-9a-f]{64}\.ccs$/;
const TEMP_RE = /^[0-9a-f]{64}\.[0-9a-z]+\.tmp$/;
const DEFAULT_MAX_TOTAL_BYTES = 768 * 1048576;
const DEFAULT_MAX_ENTRY_BYTES = 256 * 1048576;

type WebviewLike = {
  asWebviewUri: (uri: unknown) => { toString: () => string };
  postMessage: (msg: unknown) => unknown;
};
type VscodeLike = { Uri: { file: (p: string) => unknown } };

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

function createCadSceneCache({ dir, maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES, maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES, logger = null }: {
  dir: string;
  maxTotalBytes?: number;
  maxEntryBytes?: number;
  logger?: { warn?: (...args: unknown[]) => void } | null;
}) {
  const fileFor = (key: string) => path.join(dir, key + SUFFIX);
  let pruning: Promise<void> | null = null;
  const writing = new Set<string>();

  async function lookup(key: string): Promise<string | null> {
    if (!KEY_RE.test(key)) return null;
    const file = fileFor(key);
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size < 16) return null;
      const now = new Date();
      await fs.promises.utimes(file, now, now).catch(() => {});
      return file;
    } catch { return null; }
  }

  async function prune(): Promise<void> {
    const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
    const entries: Array<{ full: string; size: number; mtimeMs: number }> = [];
    const now = Date.now();
    for (let i = 0; i < names.length; i += 64) {
      const batch = names.slice(i, i + 64);
      await Promise.all(batch.map(async (name) => {
        const isTemp = TEMP_RE.test(name);
        if (!isTemp && !ENTRY_RE.test(name)) return;
        const full = path.join(dir, name);
        const stat = await fs.promises.stat(full).catch(() => null);
        if (!stat?.isFile()) return;
        if (isTemp) {
          if (now - stat.mtimeMs > 3600_000) await fs.promises.rm(full, { force: true }).catch(() => {});
          return;
        }
        entries.push({ full, size: stat.size, mtimeMs: stat.mtimeMs });
      }));
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    const toRemove: string[] = [];
    for (const entry of entries) {
      total += entry.size;
      if (total > maxTotalBytes) toRemove.push(entry.full);
    }
    if (toRemove.length) {
      await Promise.all(toRemove.map((full) => fs.promises.rm(full, { force: true }).catch(() => {})));
    }
  }

  let prunePending = false;
  function schedulePrune(): Promise<void> {
    if (pruning) { prunePending = true; return pruning; }
    pruning = (async () => {
      do { prunePending = false; await prune(); } while (prunePending);
    })().finally(() => { pruning = null; });
    return pruning;
  }

  async function store(key: string, value: unknown): Promise<boolean> {
    if (!KEY_RE.test(key) || writing.has(key)) return false;
    const bytes = toBytes(value);
    if (!bytes || bytes.byteLength < 16 || bytes.byteLength > maxEntryBytes || bytes.byteLength > maxTotalBytes) return false;
    if (bytes[0] !== 0x43 || bytes[1] !== 0x43 || bytes[2] !== 0x53 || bytes[3] !== 0x31) return false;
    writing.add(key);
    const tmp = path.join(dir, `${key}.${process.pid.toString(36)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`);
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
      await fs.promises.rename(tmp, fileFor(key));
      await schedulePrune();
      return true;
    } catch (error) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      logger?.warn?.('cad-scene-cache: store failed', error);
      return false;
    } finally { writing.delete(key); }
  }

  function handleWebviewMessage(message: unknown, ctx: { webview: WebviewLike; vscodeApi: VscodeLike }): boolean {
    if (!message || typeof message !== 'object') return false;
    const msg = message as { type?: unknown; requestId?: unknown; key?: unknown; bytes?: unknown };
    if (msg.type === 'cadSceneCacheGet') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
      const key = typeof msg.key === 'string' ? msg.key : '';
      void lookup(key).then((file) => {
        const uri = file ? ctx.webview.asWebviewUri(ctx.vscodeApi.Uri.file(file)).toString() : null;
        ctx.webview.postMessage({ type: 'cadSceneCacheResult', requestId, key, uri });
      });
      return true;
    }
    if (msg.type === 'cadSceneCachePut') {
      void store(typeof msg.key === 'string' ? msg.key : '', msg.bytes);
      return true;
    }
    return false;
  }

  return { dir, lookup, store, prune, handleWebviewMessage };
}

module.exports = { createCadSceneCache };
