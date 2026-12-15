'use strict';
// Host-side proxy & disk/memory cache for keyless raster basemap tiles used by `clanker-ui` map blocks.
// Keeps the chat webview CSP locked down (zero direct external network requests or cookies).
const fs = require('node:fs');
const path = require('node:path');

const VALID_THEMES = new Set(['dark', 'light']);
const MAX_ZOOM = 18;
const MAX_TILE_BYTES = 256 * 1024;
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MEM_CACHE_LIMIT = 256;
const MAX_CONCURRENT_FETCHES = 8;
const FETCH_TIMEOUT_MS = 6000;

const memCache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
let activeFetches = 0;
const waitQueue: Array<() => void> = [];

function normalizeTileRequest(input: any): { theme: 'dark' | 'light'; z: number; x: number; y: number } | null {
  if (!input || typeof input !== 'object') return null;
  const theme = input.theme === 'light' ? 'light' : input.theme === 'dark' ? 'dark' : null;
  if (!theme || !VALID_THEMES.has(theme)) return null;
  const z = Number(input.z);
  const x = Number(input.x);
  const y = Number(input.y);
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < 0 || z > MAX_ZOOM) return null;
  const maxCoord = (1 << z) - 1;
  if (x < 0 || x > maxCoord || y < 0 || y > maxCoord) return null;
  return { theme, z, x, y };
}

function tileCacheKey(z: number, x: number, y: number): string {
  return `v2/${z}/${x}/${y}`;
}

function tileUrls(z: number, x: number, y: number): string[] {
  return [
    `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`,
    `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  ];
}

function detectImageMime(buf: Buffer): 'image/png' | 'image/jpeg' | null {
  if (buf.length < 8) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

function setMemCache(key: string, value: string): void {
  if (memCache.has(key)) memCache.delete(key);
  memCache.set(key, value);
  while (memCache.size > MEM_CACHE_LIMIT) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
    else break;
  }
}

function acquireSlot(): Promise<void> {
  if (activeFetches < MAX_CONCURRENT_FETCHES) {
    activeFetches += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeFetches += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeFetches = Math.max(0, activeFetches - 1);
  const next = waitQueue.shift();
  if (next) next();
}

async function readDiskTile(basePath: string): Promise<string | null> {
  for (const ext of ['jpg', 'png']) {
    const filePath = `${basePath}.${ext}`;
    try {
      const st = await fs.promises.stat(filePath);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_TILE_BYTES) continue;
      if (Date.now() - st.mtimeMs > CACHE_TTL_MS) continue;
      const buf = await fs.promises.readFile(filePath);
      const mime = detectImageMime(buf);
      if (!mime) continue;
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      // Try next extension
    }
  }
  return null;
}

async function writeDiskTile(basePath: string, mime: 'image/png' | 'image/jpeg', buf: Buffer): Promise<void> {
  const filePath = `${basePath}.${mime === 'image/jpeg' ? 'jpg' : 'png'}`;
  try {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await fs.promises.writeFile(tmp, buf);
    await fs.promises.rename(tmp, filePath);
  } catch {
    // Cache persistence is best-effort; ignore disk errors.
  }
}

async function fetchOneUrl(url: string, fetchImpl: typeof fetch): Promise<{ mime: 'image/png' | 'image/jpeg'; buf: Buffer } | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'image/jpeg,image/png,image/*;q=0.8',
        'User-Agent': 'ClankerController/1.0 (VS Code Extension)',
      },
      signal: ctrl.signal,
    });
    if (!res || !res.ok) return null;
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (ct && !ct.startsWith('image/')) return null;
    const arr = await res.arrayBuffer();
    const buf = Buffer.from(arr);
    if (buf.length > MAX_TILE_BYTES) return null;
    const mime = detectImageMime(buf);
    if (!mime) return null;
    return { mime, buf };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMapTile(
  req: { theme?: string; z?: number; x?: number; y?: number },
  { cacheDir = '', fetchImpl = globalThis.fetch }: { cacheDir?: string; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: boolean; dataUrl?: string }> {
  const norm = normalizeTileRequest(req);
  if (!norm) return { ok: false };
  const key = tileCacheKey(norm.z, norm.x, norm.y);
  const memHit = memCache.get(key);
  if (memHit) {
    setMemCache(key, memHit);
    return { ok: true, dataUrl: memHit };
  }

  const diskBase = cacheDir ? path.join(cacheDir, 'map-tiles', 'v2', String(norm.z), `${norm.x}_${norm.y}`) : '';
  if (diskBase) {
    const diskHit = await readDiskTile(diskBase);
    if (diskHit) {
      setMemCache(key, diskHit);
      return { ok: true, dataUrl: diskHit };
    }
  }

  let pending = inflight.get(key);
  if (!pending) {
    pending = (async () => {
      if (typeof fetchImpl !== 'function') return null;
      await acquireSlot();
      try {
        for (const url of tileUrls(norm.z, norm.x, norm.y)) {
          const got = await fetchOneUrl(url, fetchImpl);
          if (!got) continue;
          const dataUrl = `data:${got.mime};base64,${got.buf.toString('base64')}`;
          setMemCache(key, dataUrl);
          if (diskBase) void writeDiskTile(diskBase, got.mime, got.buf);
          return dataUrl;
        }
        return null;
      } finally {
        releaseSlot();
      }
    })();
    inflight.set(key, pending);
    pending.finally(() => {
      if (inflight.get(key) === pending) inflight.delete(key);
    });
  }

  const dataUrl = await pending;
  return dataUrl ? { ok: true, dataUrl } : { ok: false };
}

function clearMapTileCache(): void {
  memCache.clear();
}

module.exports = {
  normalizeTileRequest,
  tileUrls,
  fetchMapTile,
  clearMapTileCache,
};
