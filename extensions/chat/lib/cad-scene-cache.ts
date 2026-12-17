// Persistent cache of tessellated STEP/IGES scenes. The webview hashes the CAD
// file bytes plus its importer sources, asks here for a stored scene, and on a
// miss hands the encoded scene back after its own OCCT import. Reopening a model
// (chat reopen, editor reload, scrolling history) then skips OCCT entirely.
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
  // VS Code may deliver serialized buffers as { type: 'Buffer', data: number[] } on older hosts; too slow to accept.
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
      await fs.promises.utimes(file, now, now).catch(() => {}); // LRU: last use wins
      return file;
    } catch { return null; }
  }

  async function prune(): Promise<void> {
    const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
    const entries = [];
    for (const name of names) {
      const full = path.join(dir, name);
      const stat = await fs.promises.stat(full).catch(() => null);
      if (!stat?.isFile()) continue;
      // Only files this cache names: entries, and stale temps from a crashed write.
      if (TEMP_RE.test(name)) {
        if (Date.now() - stat.mtimeMs > 3600_000) await fs.promises.rm(full, { force: true }).catch(() => {});
        continue;
      }
      if (!ENTRY_RE.test(name)) continue;
      entries.push({ full, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    for (const entry of entries) {
      total += entry.size;
      if (total > maxTotalBytes) await fs.promises.rm(entry.full, { force: true }).catch(() => {});
    }
  }

  // A write landing while a prune is already scanning would be missed by it: run one trailing prune after.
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
    // Encoded scenes start with the 'CCS1' magic; refuse anything else.
    if (bytes[0] !== 0x43 || bytes[1] !== 0x43 || bytes[2] !== 0x53 || bytes[3] !== 0x31) return false;
    writing.add(key);
    // Unique per writer (each editor window is its own process); 'wx' refuses to share a temp.
    const tmp = path.join(dir, `${key}.${process.pid.toString(36)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`);
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
      // Windows refuses to replace a file a webview is reading (EPERM/EBUSY): the existing entry has the same
      // content-addressed key, so keeping it is correct and the temp is dropped below.
      await fs.promises.rename(tmp, fileFor(key));
      await schedulePrune();
      return true;
    } catch (error) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      logger?.warn?.('cad-scene-cache: store failed', error);
      return false;
    } finally { writing.delete(key); }
  }

  /**
   * Handles `{ type: 'cadSceneCacheGet', requestId, key }` (replies `cadSceneCacheResult`)
   * and `{ type: 'cadSceneCachePut', key, bytes }` from a webview whose
   * `localResourceRoots` include `dir`.
   */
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
