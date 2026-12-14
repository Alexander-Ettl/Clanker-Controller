// @ts-check
'use strict';

// On-demand SHA-256-verified cache for optional heavy vendor assets stripped from
// packaged VSIXs (`occt-import-js.wasm` for STEP/IGES CAD import, and PDF.js
// `cmaps/` + `standard_fonts/` for CJK / non-embedded PDF fonts).
//
// Resolution order:
//   1. Local bundled/dev checkout under `<extensionRoot>/media/vendor/...` (zero network).
//   2. Verified cache under `<globalStorage>/vendor-cache/<asset>/<version>/` (SHA-256 checked).
//   3. On-demand HTTPS download from pinned immutable URL(s) with atomic write, SHA-256
//      verification (corrupt downloads are rejected and deleted), and single-flight dedup.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { extensionRoot: resolveExtensionRoot } = require('./paths.js');

const VENDOR_MANIFEST_REL = path.join('media', 'vendor', 'vendor-manifest.json');
const DEFAULT_OCCT_VERSION = '0.0.23';
const DEFAULT_OCCT_SHA256 = '33391fc9d94ea5c869a6718488bf0a9a464222bac9bdc764dfe1690cef281952';
const DEFAULT_PDFJS_VERSION = '6.4.299';
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const NETWORK_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'ERR_SOCKET_CLOSED',
  'TIMEOUT',
]);

/**
 * @typedef {{
 *   id: 'occt',
 *   label: string,
 *   kind: 'file',
 *   version: string,
 *   file: string,
 *   sha256: string,
 *   size?: number,
 *   urls: string[],
 * }} OcctAssetSpec
 *
 * @typedef {{
 *   id: 'pdfjs-extras',
 *   label: string,
 *   kind: 'tarball-extract',
 *   version: string,
 *   stripPrefix: string,
 *   includePrefixes: string[],
 *   urls: string[],
 *   tarballSha256?: string,
 *   fileCount?: number,
 *   files: Record<string, string>,
 * }} PdfjsExtrasAssetSpec
 *
 * @typedef {OcctAssetSpec | PdfjsExtrasAssetSpec} VendorAssetSpec
 *
 * @typedef {{
 *   schemaVersion: number,
 *   stripped?: boolean,
 *   generatedAt?: string,
 *   assets: {
 *     occt?: Partial<OcctAssetSpec>,
 *     'pdfjs-extras'?: Partial<PdfjsExtrasAssetSpec>,
 *   },
 * }} VendorManifest
 *
 * @typedef {{
 *   asset: 'occt' | 'pdfjs-extras',
 *   source: 'local' | 'cache' | 'downloaded',
 *   version: string,
 *   rootDir: string,
 *   filePath?: string,
 *   cmapsDir?: string,
 *   standardFontsDir?: string,
 *   files: Record<string, string>,
 * }} ResolvedVendorAsset
 */

/** @returns {{ occt: OcctAssetSpec, 'pdfjs-extras': PdfjsExtrasAssetSpec }} */
function defaultAssetSpecs() {
  return {
    occt: {
      id: 'occt',
      label: 'STEP/IGES CAD kernel (OCCT)',
      kind: 'file',
      version: DEFAULT_OCCT_VERSION,
      file: 'occt-import-js.wasm',
      sha256: DEFAULT_OCCT_SHA256,
      urls: [
        `https://cdn.jsdelivr.net/npm/occt-import-js@${DEFAULT_OCCT_VERSION}/dist/occt-import-js.wasm`,
        `https://unpkg.com/occt-import-js@${DEFAULT_OCCT_VERSION}/dist/occt-import-js.wasm`,
      ],
    },
    'pdfjs-extras': {
      id: 'pdfjs-extras',
      label: 'PDF.js extended CJK & standard fonts',
      kind: 'tarball-extract',
      version: DEFAULT_PDFJS_VERSION,
      stripPrefix: 'package/',
      includePrefixes: ['cmaps/', 'standard_fonts/'],
      urls: [
        `https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-${DEFAULT_PDFJS_VERSION}.tgz`,
      ],
      files: {},
    },
  };
}

/**
 * @param {string} code
 * @param {string} message
 * @param {unknown} [cause]
 * @returns {Error & { code: string, cause?: unknown }}
 */
function makeError(code, message, cause) {
  const err = /** @type {Error & { code: string, cause?: unknown }} */ (new Error(message));
  err.code = code;
  if (cause !== undefined) err.cause = cause;
  return err;
}

/**
 * @param {Buffer | Uint8Array} buf
 * @returns {string}
 */
function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * @param {string} filePath
 * @returns {Promise<string>}
 */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function sha256FileSync(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * @param {string} dir
 * @returns {boolean}
 */
function hasAnyFiles(dir) {
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * @param {string} relPath
 * @returns {boolean}
 */
function isSafeRelativePath(relPath) {
  if (!relPath || typeof relPath !== 'string') return false;
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  const parts = normalized.split('/');
  return parts.every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/**
 * @param {string} dir
 * @param {string} baseDir
 * @param {Record<string, string>} out
 */
function walkHashFilesSync(dir, baseDir, out) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkHashFilesSync(full, baseDir, out);
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).split(path.sep).join('/');
      out[rel] = sha256FileSync(full);
    }
  }
}

/**
 * Reads `media/vendor/vendor-manifest.json` from an extension root if present.
 * @param {string} extRoot
 * @returns {VendorManifest | null}
 */
function readVendorManifest(extRoot) {
  const manifestPath = path.join(extRoot, VENDOR_MANIFEST_REL);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.assets && typeof parsed.assets === 'object') {
      return /** @type {VendorManifest} */ (parsed);
    }
  } catch { /* ignore malformed manifest */ }
  return null;
}

/**
 * Generates `vendor-manifest.json` metadata directly from local vendor assets in `extRoot`.
 * Called by `scripts/package-marketplace.mjs` before stripping heavy files from the staged VSIX.
 * @param {string} extRoot
 * @param {{
 *   occtVersion?: string,
 *   occtUrls?: string[],
 *   pdfjsVersion?: string,
 *   pdfjsUrls?: string[],
 *   stripped?: boolean,
 * }} [options]
 * @returns {VendorManifest}
 */
function buildVendorManifest(extRoot, options = {}) {
  const occtDir = path.join(extRoot, 'media', 'vendor', 'occt');
  const occtWasm = path.join(occtDir, 'occt-import-js.wasm');
  let occtVersion = options.occtVersion || DEFAULT_OCCT_VERSION;
  const occtReadme = path.join(occtDir, 'README.md');
  if (!options.occtVersion && fs.existsSync(occtReadme)) {
    const m = fs.readFileSync(occtReadme, 'utf8').match(/occt-import-js\s+([0-9]+\.[0-9]+\.[0-9]+)/i);
    if (m) occtVersion = m[1];
  }
  if (!fs.existsSync(occtWasm) || !fs.statSync(occtWasm).isFile()) {
    throw new Error(`Missing OCCT WASM binary required to generate vendor-manifest.json: ${occtWasm}`);
  }
  const occtStat = fs.statSync(occtWasm);
  const occtSha = sha256FileSync(occtWasm);

  const pdfjsDir = path.join(extRoot, 'media', 'vendor', 'pdfjs');
  let pdfjsVersion = options.pdfjsVersion || '';
  if (!pdfjsVersion) {
    const stampPath = path.join(pdfjsDir, '.version');
    if (fs.existsSync(stampPath)) {
      pdfjsVersion = fs.readFileSync(stampPath, 'utf8').trim().split('+')[0] || '';
    }
  }
  if (!pdfjsVersion) pdfjsVersion = DEFAULT_PDFJS_VERSION;

  /** @type {Record<string, string>} */
  const pdfFiles = {};
  walkHashFilesSync(path.join(pdfjsDir, 'cmaps'), pdfjsDir, pdfFiles);
  walkHashFilesSync(path.join(pdfjsDir, 'standard_fonts'), pdfjsDir, pdfFiles);
  const pdfFileCount = Object.keys(pdfFiles).length;
  if (pdfFileCount === 0) {
    throw new Error(`Missing PDF.js cmaps/standard_fonts required to generate vendor-manifest.json under ${pdfjsDir}`);
  }

  return {
    schemaVersion: 1,
    stripped: options.stripped !== false,
    generatedAt: new Date().toISOString(),
    assets: {
      occt: {
        id: 'occt',
        label: 'STEP/IGES CAD kernel (OCCT)',
        kind: 'file',
        version: occtVersion,
        file: 'occt-import-js.wasm',
        sha256: occtSha,
        size: occtStat.size,
        urls: options.occtUrls || [
          `https://cdn.jsdelivr.net/npm/occt-import-js@${occtVersion}/dist/occt-import-js.wasm`,
          `https://unpkg.com/occt-import-js@${occtVersion}/dist/occt-import-js.wasm`,
        ],
      },
      'pdfjs-extras': {
        id: 'pdfjs-extras',
        label: 'PDF.js extended CJK & standard fonts',
        kind: 'tarball-extract',
        version: pdfjsVersion,
        stripPrefix: 'package/',
        includePrefixes: ['cmaps/', 'standard_fonts/'],
        urls: options.pdfjsUrls || [
          `https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-${pdfjsVersion}.tgz`,
        ],
        fileCount: pdfFileCount,
        files: pdfFiles,
      },
    },
  };
}

/**
 * Reads a null-terminated UTF-8 string slice from a tar header block.
 * @param {Buffer} buf
 * @param {number} start
 * @param {number} end
 * @returns {string}
 */
function readTarString(buf, start, end) {
  let stop = start;
  while (stop < end && buf[stop] !== 0) stop += 1;
  return buf.subarray(start, stop).toString('utf8');
}

/**
 * Parses a PAX extended header payload and returns the `path` field if present.
 * @param {Buffer} data
 * @returns {string | null}
 */
function parsePaxPath(data) {
  const text = data.toString('utf8');
  let offset = 0;
  while (offset < text.length) {
    const sp = text.indexOf(' ', offset);
    if (sp === -1) break;
    const len = Number.parseInt(text.slice(offset, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(sp + 1, offset + len).replace(/\n$/, '');
    if (record.startsWith('path=')) return record.slice(5);
    offset += len;
  }
  return null;
}

/**
 * Pure-Node POSIX ustar / GNU-longname / PAX `.tar.gz` extractor with strict path-traversal
 * checks and prefix filtering.
 * @param {Buffer} gzBuffer
 * @param {string} destDir
 * @param {{ stripPrefix?: string, includePrefixes?: string[] }} [options]
 * @returns {string[]} Extracted relative paths (POSIX separators)
 */
function extractTarGz(gzBuffer, destDir, options = {}) {
  const tar = zlib.gunzipSync(gzBuffer);
  const stripPrefix = options.stripPrefix || '';
  const includePrefixes = Array.isArray(options.includePrefixes) ? options.includePrefixes : [];
  const absDest = path.resolve(destDir);
  fs.mkdirSync(absDest, { recursive: true });

  /** @type {string[]} */
  const extracted = [];
  let offset = 0;
  /** @type {string | null} */
  let nextLongName = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    // Two consecutive zero blocks mark end-of-archive.
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) { allZero = false; break; }
    }
    if (allZero) break;

    const rawName = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 500);
    const sizeText = readTarString(header, 124, 136).trim();
    const size = sizeText ? Number.parseInt(sizeText, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 0);

    if (!Number.isFinite(size) || size < 0 || offset + size > tar.length) {
      throw makeError('INVALID_ARCHIVE', 'Corrupt tar.gz archive: invalid entry size.');
    }

    const content = tar.subarray(offset, offset + size);
    const paddedSize = Math.ceil(size / 512) * 512;
    offset += paddedSize;

    if (typeFlag === 'L') {
      nextLongName = content.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeFlag === 'x') {
      const paxPath = parsePaxPath(content);
      if (paxPath) nextLongName = paxPath;
      continue;
    }
    if (typeFlag === 'g') {
      continue;
    }

    let entryPath = nextLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    nextLongName = null;

    // Regular files only ('0' or '\0'). Skip directories, symlinks, hardlinks, devices.
    if (typeFlag !== '0' && typeFlag !== '\0') continue;

    entryPath = entryPath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (stripPrefix) {
      if (!entryPath.startsWith(stripPrefix)) continue;
      entryPath = entryPath.slice(stripPrefix.length);
    }
    if (includePrefixes.length > 0 && !includePrefixes.some((p) => entryPath.startsWith(p))) {
      continue;
    }
    if (!isSafeRelativePath(entryPath)) {
      throw makeError('UNSAFE_ARCHIVE_PATH', `Refusing to extract unsafe archive path: ${entryPath}`);
    }

    const targetPath = path.resolve(absDest, ...entryPath.split('/'));
    if (!targetPath.startsWith(absDest + path.sep)) {
      throw makeError('UNSAFE_ARCHIVE_PATH', `Archive path escapes destination: ${entryPath}`);
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content);
    extracted.push(entryPath);
  }

  return extracted;
}

/**
 * Downloads a URL via pure Node `http`/`https`, following redirects up to `MAX_REDIRECTS`.
 * Either streams into `destFile` (returning `{ bytes, sha256 }`) or buffers in memory
 * (returning `{ buffer, bytes, sha256 }`).
 * @param {string} urlStr
 * @param {{
 *   destFile?: string,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   redirectsLeft?: number,
 * }} [options]
 * @returns {Promise<{ buffer?: Buffer, bytes: number, sha256: string }>}
 */
function downloadUrl(urlStr, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const redirectsLeft = options.redirectsLeft ?? MAX_REDIRECTS;

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      reject(makeError('INVALID_URL', `Invalid vendor asset URL: ${urlStr}`, err));
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      reject(makeError('INVALID_URL', `Unsupported protocol "${parsed.protocol}" for vendor asset download.`));
      return;
    }
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    if (parsed.protocol === 'http:' && !isLoopback) {
      reject(makeError('INVALID_URL', `Refusing insecure http:// vendor asset download for non-loopback host "${host}".`));
      return;
    }

    const transport = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    /** @param {Error} err */
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.get(
      parsed,
      {
        headers: { 'User-Agent': 'Clanker-Controller-VendorCache/1.0' },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            fail(makeError('HTTP_ERROR', `Too many redirects downloading ${urlStr}`));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          downloadUrl(nextUrl, { ...options, redirectsLeft: redirectsLeft - 1 }).then(
            (r) => { if (!settled) { settled = true; resolve(r); } },
            fail,
          );
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          fail(makeError('HTTP_ERROR', `HTTP ${status} downloading ${urlStr}`));
          return;
        }

        const declaredLen = Number(res.headers['content-length']);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          res.destroy();
          fail(makeError('SIZE_LIMIT', `Vendor asset exceeds maximum allowed size (${declaredLen} > ${maxBytes} bytes).`));
          return;
        }

        const hash = crypto.createHash('sha256');
        let bytes = 0;
        /** @type {Buffer[]} */
        const chunks = [];
        /** @type {fs.WriteStream | null} */
        const outStream = options.destFile ? fs.createWriteStream(options.destFile) : null;

        if (outStream) {
          outStream.on('error', (err) => {
            res.destroy();
            fail(makeError('IO_ERROR', `Failed writing temp file: ${err.message}`, err));
          });
        }

        res.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buf.length;
          if (bytes > maxBytes) {
            res.destroy();
            outStream?.destroy();
            fail(makeError('SIZE_LIMIT', `Vendor asset download exceeded ${maxBytes} bytes.`));
            return;
          }
          hash.update(buf);
          if (outStream) outStream.write(buf);
          else chunks.push(buf);
        });

        res.on('error', (err) => {
          outStream?.destroy();
          fail(classifyNetworkError(err, urlStr));
        });

        res.on('end', () => {
          if (settled) return;
          const finish = () => {
            if (settled) return;
            settled = true;
            const digest = hash.digest('hex');
            resolve(outStream ? { bytes, sha256: digest } : { buffer: Buffer.concat(chunks), bytes, sha256: digest });
          };
          if (outStream) {
            outStream.end(finish);
          } else {
            finish();
          }
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(makeError('TIMEOUT', `Timed out after ${timeoutMs}ms downloading ${urlStr}`));
    });
    req.on('error', (err) => {
      fail(classifyNetworkError(err, urlStr));
    });
  });
}

/**
 * @param {unknown} err
 * @param {string} urlStr
 * @returns {Error & { code: string, cause?: unknown }}
 */
function classifyNetworkError(err, urlStr) {
  const anyErr = /** @type {{ code?: string, message?: string } | null} */ (err && typeof err === 'object' ? err : null);
  const rawCode = typeof anyErr?.code === 'string' ? anyErr.code : '';
  const msg = anyErr?.message || String(err);
  if (rawCode === 'OFFLINE' || NETWORK_ERROR_CODES.has(rawCode) || /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|offline/i.test(msg)) {
    return makeError('OFFLINE', `Network error downloading ${urlStr}: ${msg}`, err);
  }
  return makeError(rawCode || 'DOWNLOAD_FAILED', msg, err);
}

/**
 * Ensures `webview.options.localResourceRoots` includes `dirPath` without mutating frozen arrays.
 * @param {{ options?: { localResourceRoots?: readonly unknown[] } } | null | undefined} webview
 * @param {{ Uri?: { file?: (p: string) => unknown } } | null | undefined} vscodeApi
 * @param {string} dirPath
 */
function ensureWebviewResourceRoot(webview, vscodeApi, dirPath) {
  if (!webview || !vscodeApi?.Uri?.file || !dirPath) return;
  const target = path.resolve(dirPath);
  const current = Array.isArray(webview.options?.localResourceRoots) ? webview.options.localResourceRoots : [];
  const alreadyCovered = current.some((entry) => {
    const fsPath = /** @type {{ fsPath?: string } | null} */ (entry)?.fsPath;
    if (!fsPath) return false;
    const root = path.resolve(fsPath);
    return target === root || target.startsWith(root + path.sep);
  });
  if (alreadyCovered) return;
  const nextRoots = [...current, vscodeApi.Uri.file(target)];
  webview.options = { ...(webview.options || {}), localResourceRoots: nextRoots };
}

/**
 * Creates a vendor asset cache manager bound to an extension root and globalStorage path.
 * @param {{
 *   extensionRoot?: string,
 *   globalStorageDir?: string,
 *   cacheRootDir?: string,
 *   manifest?: VendorManifest | null,
 *   requestTimeoutMs?: number,
 *   maxBytes?: number,
 *   logger?: { debug?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void },
 * }} [options]
 */
function createVendorAssetCache(options = {}) {
  const extRoot = path.resolve(options.extensionRoot || resolveExtensionRoot());
  const cacheRootDir = path.resolve(
    options.cacheRootDir
      || (options.globalStorageDir
        ? path.join(options.globalStorageDir, 'vendor-cache')
        : path.join(os.tmpdir(), 'clanker-vendor-cache')),
  );
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const logger = options.logger || null;

  /** @type {Map<string, Promise<ResolvedVendorAsset>>} */
  const inflight = new Map();
  /** @type {Set<string>} */
  const verifiedThisSession = new Set();

  /** @returns {{ occt: OcctAssetSpec, 'pdfjs-extras': PdfjsExtrasAssetSpec }} */
  function loadSpecs() {
    const defaults = defaultAssetSpecs();
    const manifest = options.manifest !== undefined ? options.manifest : readVendorManifest(extRoot);
    if (!manifest?.assets) return defaults;

    const occtOverride = manifest.assets.occt;
    if (occtOverride && typeof occtOverride === 'object') {
      defaults.occt = {
        ...defaults.occt,
        ...occtOverride,
        id: 'occt',
        kind: 'file',
        urls: Array.isArray(occtOverride.urls) && occtOverride.urls.length ? occtOverride.urls : defaults.occt.urls,
      };
    }

    const pdfOverride = manifest.assets['pdfjs-extras'];
    if (pdfOverride && typeof pdfOverride === 'object') {
      defaults['pdfjs-extras'] = {
        ...defaults['pdfjs-extras'],
        ...pdfOverride,
        id: 'pdfjs-extras',
        kind: 'tarball-extract',
        urls: Array.isArray(pdfOverride.urls) && pdfOverride.urls.length ? pdfOverride.urls : defaults['pdfjs-extras'].urls,
        files: pdfOverride.files && typeof pdfOverride.files === 'object' ? pdfOverride.files : defaults['pdfjs-extras'].files,
      };
    }
    return defaults;
  }

  /**
   * Step 1: Local bundled/dev checkout check (zero network).
   * @param {'occt' | 'pdfjs-extras'} assetId
   * @param {VendorAssetSpec} spec
   * @returns {ResolvedVendorAsset | null}
   */
  function getLocalAsset(assetId, spec) {
    if (assetId === 'occt') {
      const occtDir = path.join(extRoot, 'media', 'vendor', 'occt');
      const wasmPath = path.join(occtDir, /** @type {OcctAssetSpec} */ (spec).file || 'occt-import-js.wasm');
      try {
        if (fs.existsSync(wasmPath) && fs.statSync(wasmPath).isFile() && fs.statSync(wasmPath).size > 0) {
          return {
            asset: 'occt',
            source: 'local',
            version: spec.version,
            rootDir: occtDir,
            filePath: wasmPath,
            files: { wasm: wasmPath },
          };
        }
      } catch { /* fall through */ }
      return null;
    }

    if (assetId === 'pdfjs-extras') {
      const pdfDir = path.join(extRoot, 'media', 'vendor', 'pdfjs');
      const cmapsDir = path.join(pdfDir, 'cmaps');
      const standardFontsDir = path.join(pdfDir, 'standard_fonts');
      if (hasAnyFiles(cmapsDir) && hasAnyFiles(standardFontsDir)) {
        return {
          asset: 'pdfjs-extras',
          source: 'local',
          version: spec.version,
          rootDir: pdfDir,
          cmapsDir,
          standardFontsDir,
          files: { cmapsDir, standardFontsDir },
        };
      }
      return null;
    }

    return null;
  }

  /**
   * Verifies every file listed in a `pdfjs-extras` manifest inside `dir`.
   * @param {string} dir
   * @param {PdfjsExtrasAssetSpec} spec
   * @returns {Promise<{ ok: boolean, reason?: string }>}
   */
  async function verifyPdfjsDir(dir, spec) {
    const cmapsDir = path.join(dir, 'cmaps');
    const standardFontsDir = path.join(dir, 'standard_fonts');
    if (!hasAnyFiles(cmapsDir) || !hasAnyFiles(standardFontsDir)) {
      return { ok: false, reason: 'Missing cmaps or standard_fonts directory.' };
    }
    const entries = Object.entries(spec.files || {});
    if (entries.length === 0) {
      return { ok: true };
    }
    const absDir = path.resolve(dir);
    for (const [rel, expectedSha] of entries) {
      if (!isSafeRelativePath(rel)) {
        return { ok: false, reason: `Unsafe relative path in manifest: ${rel}` };
      }
      const full = path.resolve(absDir, ...rel.split('/'));
      if (!full.startsWith(absDir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        return { ok: false, reason: `Missing expected file: ${rel}` };
      }
      const actualSha = await sha256File(full);
      if (actualSha !== String(expectedSha).toLowerCase()) {
        return { ok: false, reason: `SHA-256 mismatch for ${rel} (expected ${String(expectedSha).slice(0, 12)}, got ${actualSha.slice(0, 12)})` };
      }
    }
    return { ok: true };
  }

  /**
   * Step 2: Check `<globalStorage>/vendor-cache/<asset>/<version>/` and verify SHA-256.
   * Corrupt cached copies are purged so a clean download can recover.
   * @param {'occt' | 'pdfjs-extras'} assetId
   * @param {VendorAssetSpec} spec
   * @returns {Promise<ResolvedVendorAsset | null>}
   */
  async function getCachedAsset(assetId, spec) {
    const assetDir = path.join(cacheRootDir, assetId, spec.version);
    const sessionKey = `${assetId}@${spec.version}`;

    if (assetId === 'occt') {
      const occtSpec = /** @type {OcctAssetSpec} */ (spec);
      const cachedFile = path.join(assetDir, occtSpec.file);
      if (!fs.existsSync(cachedFile)) return null;
      if (!verifiedThisSession.has(sessionKey)) {
        const actualSha = await sha256File(cachedFile);
        if (actualSha !== occtSpec.sha256.toLowerCase()) {
          logger?.warn?.('vendor-cache', `Purging corrupted cached ${assetId}: expected ${occtSpec.sha256}, got ${actualSha}`);
          fs.rmSync(cachedFile, { force: true });
          return null;
        }
        verifiedThisSession.add(sessionKey);
      }
      return {
        asset: 'occt',
        source: 'cache',
        version: occtSpec.version,
        rootDir: assetDir,
        filePath: cachedFile,
        files: { wasm: cachedFile },
      };
    }

    if (assetId === 'pdfjs-extras') {
      const pdfSpec = /** @type {PdfjsExtrasAssetSpec} */ (spec);
      if (!fs.existsSync(assetDir)) return null;
      const cmapsDir = path.join(assetDir, 'cmaps');
      const standardFontsDir = path.join(assetDir, 'standard_fonts');
      if (!verifiedThisSession.has(sessionKey)) {
        const check = await verifyPdfjsDir(assetDir, pdfSpec);
        if (!check.ok) {
          logger?.warn?.('vendor-cache', `Purging corrupted cached ${assetId}: ${check.reason}`);
          fs.rmSync(assetDir, { recursive: true, force: true });
          return null;
        }
        verifiedThisSession.add(sessionKey);
      }
      return {
        asset: 'pdfjs-extras',
        source: 'cache',
        version: pdfSpec.version,
        rootDir: assetDir,
        cmapsDir,
        standardFontsDir,
        files: { cmapsDir, standardFontsDir },
      };
    }

    return null;
  }

  /**
   * Step 3: Download from pinned URLs with atomic write + SHA-256 verification.
   * @param {'occt' | 'pdfjs-extras'} assetId
   * @param {VendorAssetSpec} spec
   * @returns {Promise<ResolvedVendorAsset>}
   */
  async function downloadAndCache(assetId, spec) {
    const assetDir = path.join(cacheRootDir, assetId, spec.version);
    fs.mkdirSync(path.dirname(assetDir), { recursive: true });
    const urls = Array.isArray(spec.urls) ? spec.urls.filter(Boolean) : [];
    if (urls.length === 0) {
      throw makeError('NO_URLS', `No download URLs configured for optional ${spec.label}.`);
    }

    /** @type {(Error & { code?: string }) | null} */
    let lastError = null;
    let sawHashMismatch = false;
    let allOffline = true;

    for (const url of urls) {
      const nonce = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      if (assetId === 'occt') {
        const occtSpec = /** @type {OcctAssetSpec} */ (spec);
        fs.mkdirSync(assetDir, { recursive: true });
        const tmpFile = path.join(assetDir, `.${occtSpec.file}.tmp-${nonce}`);
        const finalFile = path.join(assetDir, occtSpec.file);
        try {
          const { sha256 } = await downloadUrl(url, { destFile: tmpFile, timeoutMs, maxBytes });
          if (sha256 !== occtSpec.sha256.toLowerCase()) {
            fs.rmSync(tmpFile, { force: true });
            sawHashMismatch = true;
            allOffline = false;
            lastError = makeError(
              'HASH_MISMATCH',
              `SHA-256 integrity check failed for ${occtSpec.label} (${occtSpec.version}): expected ${occtSpec.sha256}, got ${sha256}.`,
            );
            continue;
          }
          if (process.platform === 'win32' && fs.existsSync(finalFile)) {
            fs.rmSync(finalFile, { force: true });
          }
          fs.renameSync(tmpFile, finalFile);
          verifiedThisSession.add(`${assetId}@${occtSpec.version}`);
          logger?.debug?.('vendor-cache', `Cached ${assetId}@${occtSpec.version} from ${url}`);
          return {
            asset: 'occt',
            source: 'downloaded',
            version: occtSpec.version,
            rootDir: assetDir,
            filePath: finalFile,
            files: { wasm: finalFile },
          };
        } catch (err) {
          fs.rmSync(tmpFile, { force: true });
          const typed = /** @type {Error & { code?: string }} */ (err);
          if (typed?.code !== 'OFFLINE') allOffline = false;
          lastError = typed;
        }
      } else if (assetId === 'pdfjs-extras') {
        const pdfSpec = /** @type {PdfjsExtrasAssetSpec} */ (spec);
        const tmpDir = path.join(path.dirname(assetDir), `.${pdfSpec.version}.tmp-${nonce}`);
        try {
          const { buffer, sha256 } = await downloadUrl(url, { timeoutMs, maxBytes });
          if (pdfSpec.tarballSha256 && sha256 !== pdfSpec.tarballSha256.toLowerCase()) {
            sawHashMismatch = true;
            allOffline = false;
            lastError = makeError(
              'HASH_MISMATCH',
              `SHA-256 integrity check failed for ${pdfSpec.label} archive (${pdfSpec.version}): expected ${pdfSpec.tarballSha256}, got ${sha256}.`,
            );
            continue;
          }
          if (!buffer) {
            throw makeError('DOWNLOAD_FAILED', 'Empty download buffer.');
          }
          extractTarGz(buffer, tmpDir, {
            stripPrefix: pdfSpec.stripPrefix,
            includePrefixes: pdfSpec.includePrefixes,
          });
          const check = await verifyPdfjsDir(tmpDir, pdfSpec);
          if (!check.ok) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            sawHashMismatch = true;
            allOffline = false;
            lastError = makeError(
              'HASH_MISMATCH',
              `Integrity check failed for ${pdfSpec.label} (${pdfSpec.version}): ${check.reason}`,
            );
            continue;
          }
          fs.writeFileSync(
            path.join(tmpDir, '.verified.json'),
            `${JSON.stringify({ version: pdfSpec.version, verifiedAt: new Date().toISOString() })}\n`,
            'utf8',
          );
          fs.rmSync(assetDir, { recursive: true, force: true });
          fs.renameSync(tmpDir, assetDir);
          verifiedThisSession.add(`${assetId}@${pdfSpec.version}`);
          logger?.debug?.('vendor-cache', `Cached ${assetId}@${pdfSpec.version} from ${url}`);
          const cmapsDir = path.join(assetDir, 'cmaps');
          const standardFontsDir = path.join(assetDir, 'standard_fonts');
          return {
            asset: 'pdfjs-extras',
            source: 'downloaded',
            version: pdfSpec.version,
            rootDir: assetDir,
            cmapsDir,
            standardFontsDir,
            files: { cmapsDir, standardFontsDir },
          };
        } catch (err) {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          const typed = /** @type {Error & { code?: string }} */ (err);
          if (typed?.code !== 'OFFLINE') allOffline = false;
          lastError = typed;
        }
      }
    }

    if (sawHashMismatch && lastError) {
      throw lastError;
    }
    if (allOffline) {
      throw makeError(
        'OFFLINE',
        `Could not download optional ${spec.label} (${spec.version}) because you appear to be offline or the host is unreachable. Connect once to cache it locally.`,
        lastError,
      );
    }
    throw makeError(
      lastError?.code || 'DOWNLOAD_FAILED',
      `Could not download optional ${spec.label} (${spec.version}): ${lastError?.message || 'unknown error'}`,
      lastError,
    );
  }

  /**
   * Resolves a vendor asset using local -> verified cache -> on-demand download with
   * single-flight deduplication across concurrent callers.
   * @param {'occt' | 'pdfjs-extras'} assetId
   * @returns {Promise<ResolvedVendorAsset>}
   */
  async function ensureAsset(assetId) {
    const specs = loadSpecs();
    if (assetId !== 'occt' && assetId !== 'pdfjs-extras') {
      throw makeError('UNKNOWN_ASSET', `Unknown vendor asset "${String(assetId)}".`);
    }
    const spec = specs[assetId];

    // 1. Local dev / bundled path first (zero network).
    const local = getLocalAsset(assetId, spec);
    if (local) return local;

    // 2. Verified cached copy.
    const cached = await getCachedAsset(assetId, spec);
    if (cached) return cached;

    // 3. Single-flight on-demand download + SHA-256 verification.
    const key = `${cacheRootDir}::${assetId}::${spec.version}`;
    const existing = inflight.get(key);
    if (existing) return existing;

    const job = downloadAndCache(assetId, spec).finally(() => {
      inflight.delete(key);
    });
    inflight.set(key, job);
    return job;
  }

  /**
   * Handles `{ type: 'ensureVendorAsset', requestId, asset }` messages from a VS Code webview
   * (chat sidebar, detached chat tab, or CAD Stage), updating `localResourceRoots` as needed
   * and replying with `{ type: 'vendorAssetReady', ... }`.
   * @param {unknown} message
   * @param {{
   *   webview: {
   *     options?: { localResourceRoots?: readonly unknown[] },
   *     asWebviewUri: (uri: unknown) => { toString: () => string },
   *     postMessage: (msg: unknown) => unknown,
   *   },
   *   vscodeApi: { Uri: { file: (p: string) => unknown } },
   * }} ctx
   * @returns {boolean} True if message was handled
   */
  function handleWebviewMessage(message, ctx) {
    if (!message || typeof message !== 'object') return false;
    const msg = /** @type {{ type?: unknown, requestId?: unknown, asset?: unknown }} */ (message);
    if (msg.type !== 'ensureVendorAsset') return false;
    const requestId = typeof msg.requestId === 'string' || typeof msg.requestId === 'number' ? msg.requestId : '';
    const asset = /** @type {'occt' | 'pdfjs-extras'} */ (msg.asset);

    void ensureAsset(asset).then(
      (resolved) => {
        ensureWebviewResourceRoot(ctx.webview, ctx.vscodeApi, resolved.rootDir);
        if (resolved.asset === 'occt' && resolved.filePath) {
          const uri = ctx.webview.asWebviewUri(ctx.vscodeApi.Uri.file(resolved.filePath)).toString();
          ctx.webview.postMessage({
            type: 'vendorAssetReady',
            requestId,
            asset: resolved.asset,
            ok: true,
            source: resolved.source,
            version: resolved.version,
            uri,
          });
        } else if (resolved.asset === 'pdfjs-extras' && resolved.cmapsDir && resolved.standardFontsDir) {
          const cMapBase = ctx.webview.asWebviewUri(ctx.vscodeApi.Uri.file(resolved.cmapsDir)).toString().replace(/\/+$/, '');
          const fontBase = ctx.webview.asWebviewUri(ctx.vscodeApi.Uri.file(resolved.standardFontsDir)).toString().replace(/\/+$/, '');
          ctx.webview.postMessage({
            type: 'vendorAssetReady',
            requestId,
            asset: resolved.asset,
            ok: true,
            source: resolved.source,
            version: resolved.version,
            cMapUrl: `${cMapBase}/`,
            standardFontDataUrl: `${fontBase}/`,
          });
        }
      },
      (err) => {
        const typed = /** @type {{ message?: string, code?: string } | null} */ (err && typeof err === 'object' ? err : null);
        ctx.webview.postMessage({
          type: 'vendorAssetReady',
          requestId,
          asset,
          ok: false,
          code: typed?.code || 'ERROR',
          error: typed?.message || String(err),
        });
      },
    );
    return true;
  }

  return {
    cacheRootDir,
    ensureAsset,
    getLocalAsset: (/** @type {'occt' | 'pdfjs-extras'} */ assetId) => getLocalAsset(assetId, loadSpecs()[assetId]),
    getCachedAsset: (/** @type {'occt' | 'pdfjs-extras'} */ assetId) => getCachedAsset(assetId, loadSpecs()[assetId]),
    handleWebviewMessage,
  };
}

module.exports = {
  VENDOR_MANIFEST_REL,
  DEFAULT_OCCT_VERSION,
  DEFAULT_OCCT_SHA256,
  DEFAULT_PDFJS_VERSION,
  defaultAssetSpecs,
  sha256Buffer,
  sha256File,
  sha256FileSync,
  readVendorManifest,
  buildVendorManifest,
  extractTarGz,
  ensureWebviewResourceRoot,
  createVendorAssetCache,
};
