# Clanker Share Worker (`SHARE-02`)

Zero-knowledge Cloudflare Worker for encrypted Clanker Controller chat share links (`/s/:id#k=<key>`).

## Security model

- **Client-side redaction & encryption**: `buildEncryptedShare()` runs the `share-redact` scrubber (`extraRules` enabled by default) before encrypting with a random 256-bit AES-GCM key and 96-bit IV (`ciphertext || 16-byte authTag`).
- **Fragment-only key**: The decryption key lives strictly in `#k=<base64url>`, which browsers never send in HTTP requests or `Referer` headers (`Referrer-Policy: no-referrer`).
- **Blind storage**: The Worker rejects payloads containing a `key` field and stores only `{ version, alg, iv, ciphertext, revokeHash, createdAt, expiresAt }` in Cloudflare KV (`SHARES`) with TTL clamped between 1 hour (`3600`s) and 30 days (`2592000`s), defaulting to 7 days (`604800`s).
- **Safe in-browser viewer**: `GET /s/:id` serves a self-contained Liquid Glass viewer with strict CSP (`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'`), decrypts locally via `crypto.subtle.decrypt('AES-GCM', ...)`, and renders all transcript content using `textContent` (no `innerHTML`).

## Routes

| Method | Path | Behavior |
| --- | --- | --- |
| `POST` | `/api/shares` | Validates envelope (`version: 1`, `alg: "A256GCM"`, max 6 MiB), stores in `SHARES` KV, returns `201 { id, expiresAt, revokeToken }`. |
| `GET` | `/api/shares/:id` | Returns `{ version, alg, iv, ciphertext, createdAt, expiresAt }` (`Cache-Control: no-store`, never leaks `revokeHash`), or `404`. |
| `DELETE` | `/api/shares/:id` | Constant-time SHA-256 check of `Authorization: Bearer <revokeToken>`; deletes on match (`200 { revoked: true }`), `403` on bad token, `404` if missing. |
| `GET` | `/s/:id` | Serves the zero-knowledge WebCrypto transcript viewer. |

## Deploy

```bash
cd apps/share-worker
wrangler kv namespace create SHARES
# Paste the returned namespace ID into wrangler.jsonc
wrangler deploy
```

## Local testing

Unit tests exercise `worker.fetch()` directly with `createMemoryKv()` via:

```bash
node --test extensions/chat/test/chat-share.test.js
```
