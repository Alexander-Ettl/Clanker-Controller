// Zero-knowledge AES-256-GCM encrypted chat share Cloudflare Worker (SHARE-02).
// Decryption keys live strictly in the URL fragment (#k=) and never leave the browser.

const SHARE_VERSION = 1;
const SHARE_ALG = 'A256GCM';
const MIN_TTL_SECONDS = 3600; // 1 hour
const MAX_TTL_SECONDS = 2592000; // 30 days
const DEFAULT_TTL_SECONDS = 604800; // 7 days
const MAX_BODY_BYTES = 6 * 1024 * 1024; // 6 MiB
const IV_BYTES = 12;
const TAG_BYTES = 16;
const ID_BYTES = 12; // 16 base64url chars
const REVOKE_TOKEN_BYTES = 32;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SHARE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const VIEWER_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'";

export interface KvPutOptions {
  expirationTtl?: number;
}

export interface ShareKvStore {
  get(key: string): Promise<string | ShareRecord | null>;
  put(key: string, value: string, options?: KvPutOptions): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface MemoryKvEntry {
  value: string;
  expiresAtMs: number | null;
}

export interface MemoryKv extends ShareKvStore {
  get(key: string): Promise<string | null>;
  _store: Map<string, MemoryKvEntry>;
}

export interface ShareWorkerEnv {
  SHARES?: ShareKvStore;
  CORS_ORIGIN?: string;
}

interface ShareRecord {
  version: number;
  alg: string;
  iv: string;
  ciphertext: string;
  revokeHash: string;
  createdAt: string;
  expiresAt: string;
}

interface BoundedTextResult {
  tooLarge: boolean;
  text: string;
}

/**
 * In-memory KV-compatible store for local unit testing when no Cloudflare KV binding is supplied.
 */
export function createMemoryKv(now: () => number = () => Date.now()): MemoryKv {
  const store = new Map<string, MemoryKvEntry>();
  return {
    async get(key: string): Promise<string | null> {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAtMs !== null && now() >= entry.expiresAtMs) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key: string, value: string, options: KvPutOptions = {}): Promise<void> {
      const ttl = Number(options?.expirationTtl);
      const expiresAtMs = Number.isFinite(ttl) && ttl > 0 ? now() + ttl * 1000 : null;
      store.set(key, { value: String(value), expiresAtMs });
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    _store: store,
  };
}

const fallbackKv = createMemoryKv();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !value.length || !BASE64URL_RE.test(value) || value.length % 4 === 1) {
    return null;
  }
  const pad = (4 - (value.length % 4)) % 4;
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodedBase64UrlLength(value: unknown): number {
  if (typeof value !== 'string' || !value.length || !BASE64URL_RE.test(value) || value.length % 4 === 1) {
    return -1;
  }
  return Math.floor((value.length * 3) / 4);
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return new Uint8Array(digest);
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function clampTtl(raw: unknown): number | null {
  if (raw === undefined || raw === null) return DEFAULT_TTL_SECONDS;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, Math.floor(raw)));
}

function corsHeaders(env: ShareWorkerEnv | undefined): Record<string, string> {
  const origin = (env && typeof env.CORS_ORIGIN === 'string' && env.CORS_ORIGIN.trim()) || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResponse(
  payload: unknown,
  status: number,
  env: ShareWorkerEnv | undefined,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(env),
      ...extraHeaders,
    },
  });
}

async function readBoundedText(request: Request, maxBytes: number): Promise<BoundedTextResult> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const parsedLen = Number(contentLength);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { tooLarge: true, text: '' };
    }
  }
  if (!request.body) {
    const text = await request.text();
    const size = new TextEncoder().encode(text).byteLength;
    return size > maxBytes ? { tooLarge: true, text: '' } : { tooLarge: false, text };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { tooLarge: true, text: '' };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder('utf-8', { fatal: true }).decode(merged) };
}

function renderViewerHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>Encrypted Share — Clanker Controller</title>
  <style>
    :root {
      --bg: #0f1014; --surface: rgba(24, 27, 36, 0.84); --surface-2: rgba(32, 36, 48, 0.74);
      --user: rgba(138, 203, 255, 0.11); --user-border: rgba(138, 203, 255, 0.28);
      --ink: #ecebe7; --ink-soft: #9e9d96; --hairline: rgba(255, 255, 255, 0.1);
      --accent: #ffa66b; --mark-bg: rgba(255, 166, 107, 0.18); --mark-ink: #ffd0ad;
      --danger-bg: rgba(255, 107, 107, 0.12); --danger-border: rgba(255, 107, 107, 0.34); --danger-ink: #ffb3b3;
      --sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color-scheme: dark;
    }
    html.paper {
      --bg: #f4f2ec; --surface: rgba(255, 255, 255, 0.88); --surface-2: rgba(241, 238, 230, 0.9);
      --user: rgba(196, 85, 42, 0.08); --user-border: rgba(196, 85, 42, 0.24);
      --ink: #16161a; --ink-soft: #5f5e5a; --hairline: rgba(16, 16, 20, 0.11);
      --accent: #c4552a; --mark-bg: rgba(196, 85, 42, 0.14); --mark-ink: #8f3715;
      --danger-bg: rgba(196, 42, 42, 0.08); --danger-border: rgba(196, 42, 42, 0.28); --danger-ink: #991b1b;
      color-scheme: light;
    }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--ink); font: 400 14.5px/1.6 var(--sans); -webkit-font-smoothing: antialiased; }
    .bar { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 20px; border-bottom: 1px solid var(--hairline); background: var(--surface); backdrop-filter: blur(18px); }
    .brand { font-weight: 700; letter-spacing: -0.02em; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; }
    .pill { font: 500 11.5px var(--mono); color: var(--ink-soft); padding: 2px 8px; border-radius: 999px; border: 1px solid var(--hairline); }
    .spacer { flex: 1; }
    .btn { border: 1px solid var(--hairline); background: var(--surface-2); color: var(--ink); font: 500 12.5px var(--sans); padding: 6px 11px; border-radius: 9px; cursor: pointer; }
    .btn:hover:not(:disabled) { border-color: var(--accent); }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary { border-color: var(--accent); color: var(--accent); }
    main { max-width: 820px; margin: 0 auto; padding: 28px 18px 64px; }
    h1 { margin: 0 0 6px; font-size: clamp(22px, 3vw, 28px); letter-spacing: -0.025em; line-height: 1.2; }
    .sub { margin: 0 0 24px; color: var(--ink-soft); font-size: 13px; }
    .notice { border: 1px solid var(--hairline); border-radius: 14px; background: var(--surface); padding: 18px 20px; margin-bottom: 20px; }
    .notice.error { background: var(--danger-bg); border-color: var(--danger-border); color: var(--danger-ink); }
    .notice-title { font-weight: 600; margin: 0 0 4px; }
    .notice-body { margin: 0; font-size: 13.5px; }
    .hidden { display: none; }
    .turn { margin-bottom: 22px; display: flex; flex-direction: column; gap: 10px; }
    .turn-head { font: 600 11px var(--mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--ink-soft); padding-left: 4px; }
    .item { border: 1px solid var(--hairline); border-radius: 14px; background: var(--surface); padding: 13px 16px; }
    .item-user { background: var(--user); border-color: var(--user-border); }
    .item-tool, .item-thought, .item-attachment { background: var(--surface-2); padding: 10px 14px; }
    .item-head { font: 600 12px var(--sans); color: var(--ink-soft); margin-bottom: 6px; display: flex; align-items: center; gap: 4px; }
    details.item > summary.item-head { margin-bottom: 0; cursor: pointer; list-style: none; }
    details.item[open] > summary.item-head { margin-bottom: 8px; }
    details.item > summary.item-head::before { content: "\\25B8 "; font-size: 11px; opacity: 0.8; }
    details.item[open] > summary.item-head::before { content: "\\25BE "; }
    .item-body { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: var(--sans); }
    pre.item-body { font: 400 12.5px/1.5 var(--mono); overflow-x: auto; }
    mark { background: var(--mark-bg); color: var(--mark-ink); padding: 0 4px; border-radius: 4px; font: 500 12px var(--mono); }
    footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid var(--hairline); color: var(--ink-soft); font-size: 12px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  </style>
</head>
<body>
  <header class="bar">
    <span class="brand">Clanker Share</span>
    <span class="pill" id="metaPill">End-to-end encrypted</span>
    <span class="pill hidden" id="turnsPill"></span>
    <span class="spacer"></span>
    <button class="btn" id="themeBtn" type="button">Paper</button>
    <button class="btn" id="copyBtn" type="button" disabled>Copy Markdown</button>
    <button class="btn btn-primary" id="downloadBtn" type="button" disabled>Download .clanker-share</button>
  </header>
  <main>
    <h1 id="title">Decrypting share...</h1>
    <p class="sub" id="subtitle">Decryption runs strictly in your browser using WebCrypto AES-256-GCM. The #k= key is never sent to the server.</p>
    <section class="notice hidden" id="noticeBox" role="alert">
      <p class="notice-title" id="noticeTitle"></p>
      <p class="notice-body" id="noticeBody"></p>
    </section>
    <div id="transcript"></div>
    <footer>
      <span id="expiryNote">Open the downloaded .clanker-share file in Clanker Controller to fork this conversation.</span>
      <span id="status" role="status" aria-live="polite"></span>
    </footer>
  </main>
  <script>
    (() => {
      const LABELS = {
        user: 'You',
        assistant: 'Assistant',
        tool: 'Tool output',
        thought: 'Thought',
        attachment: 'Text attachment',
      };
      const REDACT_TOKEN_RE = /(\\[(?:secret|email|iban|phone|workspace|local-path|lan-ip)\\])/g;
      const root = document.documentElement;
      const titleEl = document.getElementById('title');
      const subtitleEl = document.getElementById('subtitle');
      const turnsPill = document.getElementById('turnsPill');
      const noticeBox = document.getElementById('noticeBox');
      const noticeTitle = document.getElementById('noticeTitle');
      const noticeBody = document.getElementById('noticeBody');
      const transcriptEl = document.getElementById('transcript');
      const expiryNote = document.getElementById('expiryNote');
      const statusEl = document.getElementById('status');
      const themeBtn = document.getElementById('themeBtn');
      const copyBtn = document.getElementById('copyBtn');
      const downloadBtn = document.getElementById('downloadBtn');

      let activeBundle = null;

      function setStatus(msg) {
        statusEl.textContent = msg;
      }

      function showError(heading, detail) {
        titleEl.textContent = heading;
        noticeBox.classList.remove('hidden');
        noticeBox.classList.add('error');
        noticeTitle.textContent = heading;
        noticeBody.textContent = detail;
      }

      function fromB64Url(input) {
        if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input) || input.length % 4 === 1) {
          throw new Error('Invalid base64url encoding');
        }
        const pad = (4 - (input.length % 4)) % 4;
        const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }

      function appendRedactedText(parent, value) {
        const text = String(value ?? '');
        const parts = text.split(REDACT_TOKEN_RE);
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (!part) continue;
          if (i % 2 === 1) {
            const mark = document.createElement('mark');
            mark.textContent = part;
            parent.appendChild(mark);
          } else {
            parent.appendChild(document.createTextNode(part));
          }
        }
      }

      function shareSlug(value) {
        const clean = String(value || 'shared-chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
        return clean || 'shared-chat';
      }

      function renderTranscript(payload, expiresAt) {
        while (transcriptEl.firstChild) transcriptEl.removeChild(transcriptEl.firstChild);
        noticeBox.classList.add('hidden');

        const isBundle = payload && typeof payload === 'object' && payload.format === 'clanker-share' && Array.isArray(payload.turns);
        const bundle = isBundle
          ? payload
          : {
              format: 'clanker-share',
              version: 1,
              title: 'Encrypted share',
              turns: [[{ role: 'assistant', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }]],
            };

        activeBundle = bundle;
        const safeTitle = String(bundle.title || 'Shared chat').replace(/[\\r\\n]+/g, ' ').slice(0, 200);
        document.title = safeTitle + ' — Clanker Share';
        titleEl.textContent = '';
        appendRedactedText(titleEl, safeTitle);
        subtitleEl.textContent = 'Decrypted locally in your browser. All content is rendered as plain inert text.';

        const turns = Array.isArray(bundle.turns) ? bundle.turns : [];
        turnsPill.textContent = turns.length + (turns.length === 1 ? ' turn' : ' turns');
        turnsPill.classList.remove('hidden');

        turns.forEach((turn, index) => {
          const section = document.createElement('section');
          section.className = 'turn';
          section.setAttribute('aria-label', 'Turn ' + (index + 1));

          const head = document.createElement('div');
          head.className = 'turn-head';
          head.textContent = 'Turn ' + (index + 1);
          section.appendChild(head);

          (Array.isArray(turn) ? turn : []).forEach((item) => {
            const role = Object.prototype.hasOwnProperty.call(LABELS, item?.role) ? item.role : 'assistant';
            const roleLabel = LABELS[role];
            const isCollapsible = role === 'tool' || role === 'thought' || role === 'attachment';
            const container = document.createElement(isCollapsible ? 'details' : 'article');
            container.className = 'item item-' + role;

            const itemHead = document.createElement(isCollapsible ? 'summary' : 'div');
            itemHead.className = 'item-head';
            const roleSpan = document.createElement('span');
            roleSpan.className = 'role';
            roleSpan.textContent = roleLabel;
            itemHead.appendChild(roleSpan);

            if (item?.label) {
              const metaSpan = document.createElement('span');
              metaSpan.className = 'meta';
              metaSpan.appendChild(document.createTextNode(' · '));
              appendRedactedText(metaSpan, item.label);
              itemHead.appendChild(metaSpan);
            }

            const body = document.createElement(isCollapsible ? 'pre' : 'div');
            body.className = 'item-body';
            appendRedactedText(body, item?.text || '');

            container.appendChild(itemHead);
            container.appendChild(body);
            section.appendChild(container);
          });

          transcriptEl.appendChild(section);
        });

        if (expiresAt) {
          const dt = new Date(expiresAt);
          if (!Number.isNaN(dt.getTime())) {
            expiryNote.textContent = 'Expires ' + dt.toLocaleString() + '. Open the downloaded .clanker-share file in Clanker Controller to fork.';
          }
        }
        downloadBtn.disabled = false;
        copyBtn.disabled = false;
      }

      themeBtn.addEventListener('click', () => {
        const paper = root.classList.toggle('paper');
        themeBtn.textContent = paper ? 'Ink' : 'Paper';
      });

      downloadBtn.addEventListener('click', () => {
        if (!activeBundle) return;
        const blob = new Blob([JSON.stringify(activeBundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = shareSlug(activeBundle.title) + '.clanker-share';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus('Downloaded .clanker-share bundle.');
      });

      copyBtn.addEventListener('click', async () => {
        if (!activeBundle) return;
        const lines = ['# ' + (activeBundle.title || 'Shared chat')];
        (activeBundle.turns || []).forEach((turn, i) => {
          lines.push('', '## Turn ' + (i + 1));
          (turn || []).forEach((item) => {
            lines.push('', '### ' + (item.role || 'assistant') + (item.label ? ' — ' + item.label : ''), '', item.text || '');
          });
        });
        try {
          await navigator.clipboard.writeText(lines.join('\\n'));
          setStatus('Copied transcript to clipboard.');
        } catch {
          setStatus('Clipboard unavailable in this browser context.');
        }
      });

      async function boot() {
        if (!globalThis.crypto || !globalThis.crypto.subtle) {
          showError('WebCrypto unavailable', 'A secure browser context (HTTPS or localhost) with SubtleCrypto is required to decrypt this share.');
          return;
        }
        const pathMatch = location.pathname.match(/\\/s\\/([A-Za-z0-9_-]+)\\/?$/);
        if (!pathMatch) {
          showError('Invalid share link', 'This URL does not contain a valid share identifier.');
          return;
        }
        const shareId = pathMatch[1];
        const fragment = location.hash.startsWith('#') ? location.hash.slice(1) : '';
        const keyParam = new URLSearchParams(fragment).get('k');
        if (!keyParam) {
          showError('Decryption key missing', 'This link is missing its #k= decryption key fragment. Ask the sender for the complete link.');
          return;
        }

        let keyBytes;
        try {
          keyBytes = fromB64Url(keyParam);
          if (keyBytes.length !== 32) throw new Error('Key must be 32 bytes');
        } catch {
          showError('Invalid decryption key', 'The #k= key in this link is malformed or truncated.');
          return;
        }

        let res;
        try {
          res = await fetch('/api/shares/' + encodeURIComponent(shareId), { cache: 'no-store' });
        } catch {
          showError('Network error', 'Could not reach the share server to fetch the encrypted payload.');
          return;
        }

        if (res.status === 404) {
          showError('Share unavailable', 'This share has expired, been revoked by its creator, or does not exist.');
          return;
        }
        if (!res.ok) {
          showError('Unable to load share', 'The share server returned HTTP ' + res.status + '.');
          return;
        }

        let envelope;
        try {
          envelope = await res.json();
        } catch {
          showError('Corrupt response', 'The server returned an unreadable share envelope.');
          return;
        }

        try {
          if (envelope.version !== 1 || envelope.alg !== 'A256GCM') {
            throw new Error('Unsupported encryption format');
          }
          const ivBytes = fromB64Url(envelope.iv);
          const cipherBytes = fromB64Url(envelope.ciphertext);
          const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
          const plainBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, cryptoKey, cipherBytes);
          const text = new TextDecoder('utf-8', { fatal: true }).decode(plainBuffer);
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
          renderTranscript(parsed, envelope.expiresAt);
        } catch {
          showError('Decryption failed', 'The decryption key does not match this share, or the encrypted payload was corrupted.');
        }
      }

      boot();
    })();
  </script>
</body>
</html>
`;
}

async function handleCreateShare(request: Request, env: ShareWorkerEnv, kv: ShareKvStore): Promise<Response> {
  let raw: BoundedTextResult;
  try {
    raw = await readBoundedText(request, MAX_BODY_BYTES);
  } catch {
    return jsonResponse({ error: 'Invalid UTF-8 request body.' }, 400, env);
  }
  if (raw.tooLarge) {
    return jsonResponse({ error: 'Share payload exceeds the 6 MiB upload limit.' }, 413, env);
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(raw.text);
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400, env);
  }

  if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    return jsonResponse({ error: 'Request body must be a JSON object.' }, 400, env);
  }
  const body = parsedBody as Record<string, unknown>;
  if (body.key !== undefined) {
    return jsonResponse({ error: 'Encryption key must never be sent to the server.' }, 400, env);
  }
  if (body.version !== SHARE_VERSION || body.alg !== SHARE_ALG) {
    return jsonResponse({ error: 'Unsupported share envelope version or algorithm.' }, 400, env);
  }

  const ivLen = decodedBase64UrlLength(body.iv);
  if (typeof body.iv !== 'string' || ivLen !== IV_BYTES) {
    return jsonResponse({ error: 'Field "iv" must be a 12-byte base64url string.' }, 400, env);
  }
  const cipherLen = decodedBase64UrlLength(body.ciphertext);
  if (typeof body.ciphertext !== 'string' || cipherLen <= TAG_BYTES) {
    return jsonResponse({ error: 'Field "ciphertext" must be a valid non-empty base64url AES-GCM payload.' }, 400, env);
  }

  const ttlSeconds = clampTtl(body.ttlSeconds);
  if (ttlSeconds === null) {
    return jsonResponse({ error: 'Field "ttlSeconds" must be a positive number.' }, 400, env);
  }

  const id = randomBase64Url(ID_BYTES);
  const revokeToken = randomBase64Url(REVOKE_TOKEN_BYTES);
  const revokeHash = bytesToBase64Url(await sha256Bytes(revokeToken));
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

  const record: ShareRecord = {
    version: SHARE_VERSION,
    alg: SHARE_ALG,
    iv: body.iv,
    ciphertext: body.ciphertext,
    revokeHash,
    createdAt,
    expiresAt,
  };

  await kv.put(`share:${id}`, JSON.stringify(record), { expirationTtl: ttlSeconds });

  return jsonResponse({ id, expiresAt, revokeToken }, 201, env);
}

async function handleGetShare(id: string, env: ShareWorkerEnv, kv: ShareKvStore): Promise<Response> {
  if (!SHARE_ID_RE.test(id)) {
    return jsonResponse({ error: 'Share not found.' }, 404, env);
  }
  const raw = await kv.get(`share:${id}`);
  if (!raw) {
    return jsonResponse({ error: 'Share not found or expired.' }, 404, env);
  }
  let record: ShareRecord;
  try {
    record = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ShareRecord;
  } catch {
    return jsonResponse({ error: 'Share record is corrupted.' }, 500, env);
  }
  if (record.expiresAt && Date.now() >= Date.parse(record.expiresAt)) {
    await kv.delete(`share:${id}`);
    return jsonResponse({ error: 'Share not found or expired.' }, 404, env);
  }

  // Strictly omit revokeHash from public responses.
  return jsonResponse({
    version: record.version,
    alg: record.alg,
    iv: record.iv,
    ciphertext: record.ciphertext,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  }, 200, env);
}

async function handleDeleteShare(request: Request, id: string, env: ShareWorkerEnv, kv: ShareKvStore): Promise<Response> {
  if (!SHARE_ID_RE.test(id)) {
    return jsonResponse({ error: 'Share not found.' }, 404, env);
  }
  const raw = await kv.get(`share:${id}`);
  if (!raw) {
    return jsonResponse({ error: 'Share not found.' }, 404, env);
  }
  let record: ShareRecord;
  try {
    record = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ShareRecord;
  } catch {
    return jsonResponse({ error: 'Share record is corrupted.' }, 500, env);
  }

  const authHeader = request.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return jsonResponse({ error: 'Invalid revoke token.' }, 403, env);
  }

  const storedHashBytes = base64UrlToBytes(record.revokeHash);
  const providedHashBytes = await sha256Bytes(match[1]);
  if (!storedHashBytes || !timingSafeEqualBytes(storedHashBytes, providedHashBytes)) {
    return jsonResponse({ error: 'Invalid revoke token.' }, 403, env);
  }

  await kv.delete(`share:${id}`);
  return jsonResponse({ revoked: true }, 200, env);
}

function handleViewerPage(id: string): Response {
  if (!SHARE_ID_RE.test(id)) {
    return new Response('Invalid share ID.', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  }
  return new Response(renderViewerHtml(), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': VIEWER_CSP,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

export default {
  async fetch(request: Request, env: ShareWorkerEnv = {}): Promise<Response> {
    const kv = env?.SHARES || fallbackKv;
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS' && (pathname === '/api/shares' || pathname.startsWith('/api/shares/'))) {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (pathname === '/api/shares') {
      if (method === 'POST') return handleCreateShare(request, env, kv);
      return jsonResponse({ error: 'Method not allowed.' }, 405, env, { Allow: 'POST, OPTIONS' });
    }

    const apiMatch = pathname.match(/^\/api\/shares\/([^/]+)$/);
    if (apiMatch) {
      const id = safeDecodeSegment(apiMatch[1]);
      if (method === 'GET') return handleGetShare(id, env, kv);
      if (method === 'DELETE') return handleDeleteShare(request, id, env, kv);
      return jsonResponse({ error: 'Method not allowed.' }, 405, env, { Allow: 'GET, DELETE, OPTIONS' });
    }

    const viewerMatch = pathname.match(/^\/s\/([^/]+)\/?$/);
    if (viewerMatch) {
      if (method === 'GET' || method === 'HEAD') {
        const res = handleViewerPage(safeDecodeSegment(viewerMatch[1]));
        return method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      return new Response('Method not allowed.', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    return jsonResponse({ error: 'Not found.' }, 404, env);
  },
};
