'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');
const {
  buildShare,
  buildEncryptedShare,
  completedTurns,
  parseShare,
  shareMarkdown,
  shareHtml,
  shareSlug,
  forkMessages,
  encryptSharePayload,
  decryptSharePayload,
  buildShareUrl,
  parseShareUrl,
  uploadEncryptedShare,
  revokeEncryptedShare,
} = require('../lib/chat-share.ts');
const { MAX_PLAINTEXT_BYTES } = require('../lib/share-crypto.ts');
const { scrub, redactPersonalData } = require('../lib/share-redact.ts');

const secret = '-----BEGIN PRIVATE KEY-----\nfixture-key\n-----END PRIVATE KEY-----';
const sample = [
  { role: 'user', text: 'Send the report to alyssa@acme-corp.com.' },
  { role: 'assistant', text: 'The service uses postgresql://alex:examplepass@db.local/report.' },
  { role: 'tool', event: { name: 'Search', output: 'AKIAABCDEFGHIJKLMNOP' }, done: true },
  { role: 'thought', text: 'Look for the release notes.', done: true },
  { role: 'user', text: 'Waiting on an answer' },
  { role: 'assistant', text: 'What version?' },
  { role: 'tool', event: { type: 'question_required', deferred: true } },
  { role: 'user', text: 'Still running' },
  { role: 'assistant', text: 'Partial response', inProgress: true },
];

test('the shared scrubber removes multiline keys, JWTs, AWS IDs and connection credentials', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.fixtureSig';
  const original = [secret, jwt, 'AKIAABCDEFGHIJKLMNOP', 'STAGING_PASSWORD="example pass";Database=demo', 'postgres://name:password@db.internal/app'].join('\n');
  const redacted = scrub(original);
  for (const value of ['fixture-key', jwt, 'AKIAABCDEFGHIJKLMNOP', 'example pass', 'name:password']) assert.ok(!redacted.includes(value));
  const result = redactPersonalData(new Map([['src/config.js', original]]));
  assert.equal(result.counts.secret, 5);
  assert.equal(result.contents.get('src/config.js').split('\n').length, original.split('\n').length);
});

test('share includes only selected completed turns and explicitly enabled, scrubbed details', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-share-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = path.join(dir, 'attachments');
  await fs.mkdir(files);
  const local = path.join(files, '123_report.txt');
  const outside = path.join(dir, 'secret.txt');
  const binary = path.join(files, 'photo.png');
  await Promise.all([fs.writeFile(local, secret), fs.writeFile(outside, 'outside'), fs.writeFile(binary, 'image')]);
  const chat = { title: 'Send release notes', messages: sample.map((row, i) => i ? row : { ...row, attachments: [local, outside, binary] }), sessions: { codex: { id: 'hidden' } } };
  assert.deepEqual([...completedTurns(chat.messages).keys()], [0]);
  const { bundle } = await buildShare(chat, [0, 4, 7], {}, { workspaceDir: dir, attachmentsDir: files });
  assert.deepEqual(bundle.turns[0].map(row => row.role), ['user', 'assistant']);
  assert.match(bundle.turns[0][0].text, /\[email\]/);
  assert.match(bundle.turns[0][1].text, /postgresql:\/\/\[secret\]@db.local/);
  const enriched = await buildShare(chat, [0], { tools: true, thoughts: true, attachments: true }, { workspaceDir: dir, attachmentsDir: files });
  assert.equal(enriched.omittedAttachments, 2);
  assert.deepEqual(enriched.bundle.turns[0].map(row => row.role), ['user', 'attachment', 'assistant', 'tool', 'thought']);
  const serialized = JSON.stringify(enriched.bundle);
  for (const value of ['fixture-key', 'outside', 'photo.png', 'hidden', dir]) assert.ok(!serialized.includes(value));
  const imported = parseShare(serialized);
  assert.deepEqual(imported.turns, enriched.bundle.turns);
  assert.match(shareMarkdown(imported), /    \[secret\]/);
  assert.deepEqual(forkMessages(imported).map(({ role, importedShare }) => [role, importedShare]), [['user', true], ['assistant', true]]);
  assert.throws(() => parseShare(serialized.replace('"version":1', '"version":2')), /unsupported/);
  assert.equal(parseShare('![no request](https://example.com/image)', { markdown: true }).turns[0][0].role, 'assistant');
  await assert.rejects(() => buildShare(chat, [4, 7], {}, {}), /completed turn/);
});

test('host exports the reviewed snapshot only, rechecks project privacy, and forks a read-only import explicitly', async t => {
  const originalLoad = Module._load;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-share-host-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chat.clanker-share');
  const uri = { fsPath: file, scheme: 'file' };
  let clipboard;
  let privateProject = false;
  const vscode = {
    Uri: { file: () => uri },
    env: { language: 'en', clipboard: { writeText: async value => { clipboard = value; } } },
    window: { showSaveDialog: async () => uri, showOpenDialog: async () => [uri] },
  };
  require('./model-fixture.ts').seedModels();
  Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscode : originalLoad.call(this, request, ...rest);
  };
  let Host;
  try { ({ ChatWindowHost: Host } = require('../extension.ts')); }
  finally { Module._load = originalLoad; }
  const chat = { id: 'original', projectId: 'p1', title: 'Share test', messages: sample.map(row => ({ ...row })) };
  const chatStore = { loadAsync: async () => chat, create: () => ({ id: 'fork' }), save: value => { saved.push(value); return value; } };
  const saved = [];
  const opened = [];
  const posted = [];
  const manager = { runs: new Map(), deps: { workspaceDir: dir, routing: { getConfig: () => ({ never_send: privateProject ? ['p1'] : [] }) } }, open: id => opened.push(id) };
  const host = Object.assign(Object.create(Host.prototype), {
    webviewReady: true, run: { chat }, deps: { chatWindowManager: manager, chatStore },
    panel: { reveal() {}, webview: { postMessage: message => posted.push(message) } },
  });
  const action = (name, args = {}) => host.handleChatShare({ action: name, id: chat.id, ...args });
  await action('review', { turns: [0] });
  const token = posted.at(-1).token;
  assert.ok(token);
  chat.messages[0].text = 'Unreviewed edit';
  await action('save', { token: 'forged' });
  assert.equal(posted.at(-1).state, 'error');
  privateProject = true;
  await action('copy', { token });
  assert.match(posted.at(-1).text, /private project/);
  assert.equal(clipboard, undefined);
  privateProject = false;
  await action('copy', { token });
  assert.match(clipboard, /Send the report/);
  assert.doesNotMatch(clipboard, /Unreviewed edit/);
  await action('save', { token });
  const htmlFile = path.join(dir, 'chat.clanker-share.html');
  const htmlUri = { fsPath: htmlFile, scheme: 'file' };
  vscode.window.showSaveDialog = async () => htmlUri;
  await action('saveHtml', { token });
  assert.equal(posted.at(-1).state, 'saved');
  const exportedHtml = await fs.readFile(htmlFile, 'utf8');
  assert.match(exportedHtml, /<!DOCTYPE html>/);
  assert.match(exportedHtml, /clanker-share-bundle/);
  vscode.window.showSaveDialog = async () => uri;
  await action('import');
  assert.equal(posted.at(-1).state, 'imported');
  assert.equal(saved.length, 0);
  await action('fork', { token: posted.at(-1).token });
  assert.equal(saved.length, 1);
  assert.deepEqual(opened, ['fork']);
  assert.equal(saved[0].messages[0].importedShare, true);
});

test('extraRules scrubs title, user, assistant, tool, thought, and attachment fields uniformly', async () => {
  const chat = {
    title: 'Debug file:///srv/internal/api.js on 10.20.30.40',
    messages: [
      { role: 'user', text: 'Check file:///Users/alex/private/file.js and 192.168.1.50' },
      { role: 'assistant', text: 'Reached 172.16.4.9 at file:///opt/secret.conf' },
      { role: 'thought', text: 'Inspecting file:///Users/jonas/work/app.ts on 10.1.2.3', done: true },
      { role: 'tool', event: { name: 'Read file:///tmp/secret.env', output: 'Connected to 10.0.0.7' }, done: true },
    ],
  };
  const { bundle } = await buildShare(chat, [0], { tools: true, thoughts: true, extraRules: true }, {});
  const json = JSON.stringify(bundle);
  for (const leak of ['srv/internal/api.js', '10.20.30.40', 'Users/alex/private/file.js', '192.168.1.50', '172.16.4.9', 'opt/secret.conf', 'Users/jonas/work/app.ts', '10.1.2.3', 'tmp/secret.env', '10.0.0.7']) {
    assert.ok(!json.includes(leak), `expected extraRules to scrub ${leak}`);
  }
  assert.match(bundle.title, /\[local-path\].*\[lan-ip\]/);
  assert.match(bundle.turns[0][0].text, /\[local-path\].*\[lan-ip\]/);
  assert.match(bundle.turns[0][3].label, /\[local-path\]/);
});

test('shareHtml produces an inert self-contained page with valid round-trip embedded bundle', () => {
  const hostile = {
    format: 'clanker-share',
    version: 1,
    title: 'Demo </script><script>window.pwned=1</script> [email]',
    turns: [[
      { role: 'user', text: '<img src=x onerror="window.pwned=2"> check [workspace]' },
      { role: 'assistant', text: 'Safe reply with <a href="javascript:alert(1)">link</a>' },
      { role: 'tool', label: '<b>Tool</b>', text: 'output </script><svg onload=alert(1)>' },
    ]],
  };
  const html = shareHtml(hostile);
  assert.match(html, /Content-Security-Policy/);
  assert.doesNotMatch(html, /<script>window\.pwned=1<\/script>/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<svg onload=/);
  assert.match(html, /<mark>\[email\]<\/mark>/);
  assert.match(html, /<mark>\[workspace\]<\/mark>/);
  const embedded = html.match(/<script type="application\/json" id="clanker-share-bundle">([\s\S]*?)<\/script>/);
  assert.ok(embedded, 'embedded bundle script exists');
  const parsed = parseShare(embedded[1]);
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0][0].text, hostile.turns[0][0].text);
  assert.equal(shareSlug('Hello, Jonas! v1.0 / Plan'), 'hello-jonas-v1-0-plan');
});

test('encryptSharePayload round-trips with decryptSharePayload and WebCrypto SubtleCrypto AES-GCM', async () => {
  const payload = {
    format: 'clanker-share',
    version: 1,
    title: 'Zero-knowledge round-trip',
    turns: [[
      { role: 'user', text: 'Explain AES-GCM layout.' },
      { role: 'assistant', text: 'WebCrypto appends the 16-byte tag to the ciphertext.' },
    ]],
  };
  const encrypted = encryptSharePayload(payload);
  assert.equal(encrypted.version, 1);
  assert.equal(encrypted.alg, 'A256GCM');
  assert.equal(Buffer.from(encrypted.key, 'base64url').length, 32);
  assert.equal(Buffer.from(encrypted.iv, 'base64url').length, 12);
  assert.equal(encrypted.plaintextBytes, Buffer.byteLength(JSON.stringify(payload), 'utf8'));

  // Node decrypt round-trip
  assert.deepEqual(decryptSharePayload(encrypted, encrypted.key), payload);

  // Cross-compatibility with real WebCrypto SubtleCrypto
  const keyBytes = new Uint8Array(Buffer.from(encrypted.key, 'base64url'));
  const ivBytes = new Uint8Array(Buffer.from(encrypted.iv, 'base64url'));
  const cipherAndTag = new Uint8Array(Buffer.from(encrypted.ciphertext, 'base64url'));
  const cryptoKey = await globalThis.crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
  const plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, cryptoKey, cipherAndTag);
  const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plainBuf));
  assert.deepEqual(decoded, payload);

  // String payload round-trip + size limit check
  const textEnc = encryptSharePayload('plain utf-8 text');
  assert.equal(decryptSharePayload(textEnc, textEnc.key), 'plain utf-8 text');
  assert.throws(() => encryptSharePayload('x'.repeat(MAX_PLAINTEXT_BYTES + 1)), /5 MiB/);
});

test('decryptSharePayload rejects wrong key and 1-bit ciphertext, auth-tag, or IV tampering', async () => {
  const enc = encryptSharePayload({ hello: 'world', count: 42 });
  const otherKey = encryptSharePayload({ hello: 'other' }).key;
  assert.throws(() => decryptSharePayload(enc, otherKey), /Unable to decrypt/);

  // Flip 1 bit in ciphertext body
  const cipherBuf = Buffer.from(enc.ciphertext, 'base64url');
  cipherBuf[0] ^= 0x01;
  const tamperedBody = { ...enc, ciphertext: cipherBuf.toString('base64url') };
  assert.throws(() => decryptSharePayload(tamperedBody, enc.key), /Unable to decrypt/);

  // Flip 1 bit in trailing 16-byte GCM auth tag
  const tagBuf = Buffer.from(enc.ciphertext, 'base64url');
  tagBuf[tagBuf.length - 1] ^= 0x80;
  const tamperedTag = { ...enc, ciphertext: tagBuf.toString('base64url') };
  assert.throws(() => decryptSharePayload(tamperedTag, enc.key), /Unable to decrypt/);

  // Flip 1 bit in IV
  const ivBuf = Buffer.from(enc.iv, 'base64url');
  ivBuf[0] ^= 0x04;
  const tamperedIv = { ...enc, iv: ivBuf.toString('base64url') };
  assert.throws(() => decryptSharePayload(tamperedIv, enc.key), /Unable to decrypt/);

  // Verify WebCrypto also rejects tampered ciphertext
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    new Uint8Array(Buffer.from(enc.key, 'base64url')),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  await assert.rejects(() => globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(Buffer.from(enc.iv, 'base64url')) },
    cryptoKey,
    new Uint8Array(cipherBuf),
  ));
});

test('buildShareUrl and parseShareUrl keep the key strictly in the #k= fragment', () => {
  const enc = encryptSharePayload({ ok: true });
  const url = buildShareUrl('https://share.clankercontroller.com/', 'AbCdEfGh12345678', enc.key);
  assert.equal(url, `https://share.clankercontroller.com/s/AbCdEfGh12345678#k=${enc.key}`);
  const parsedUrl = new URL(url);
  assert.equal(parsedUrl.search, '');
  assert.deepEqual(parseShareUrl(url), { id: 'AbCdEfGh12345678', key: enc.key });
  assert.throws(
    () => parseShareUrl(`https://share.clankercontroller.com/s/AbCdEfGh12345678?k=${enc.key}`),
    /#k=/,
  );
});

test('buildEncryptedShare enforces extraRules redaction BEFORE encryption', async () => {
  const chat = {
    title: 'Incident at file:///srv/prod/env.json on 10.42.0.9',
    messages: [
      { role: 'user', text: 'Email ops@corp.example with AKIAABCDEFGHIJKLMNOP and 192.168.10.20' },
      { role: 'assistant', text: `Recovered key ${secret} at file:///Users/alex/secrets.txt` },
    ],
  };
  const result = await buildEncryptedShare(chat, { selected: [0], extraRules: true });
  // Envelope must not carry the encryption key
  assert.equal('key' in result.envelope, false);
  const decrypted = decryptSharePayload(result.envelope, result.key);
  const decryptedJson = JSON.stringify(decrypted);
  for (const leak of ['srv/prod/env.json', '10.42.0.9', 'ops@corp.example', 'AKIAABCDEFGHIJKLMNOP', '192.168.10.20', 'fixture-key', 'Users/alex/secrets.txt']) {
    assert.ok(!decryptedJson.includes(leak), `secret leaked after decryption: ${leak}`);
  }
  assert.match(decrypted.title, /\[local-path\].*\[lan-ip\]/);
  assert.match(decrypted.turns[0][0].text, /\[email\].*\[secret\].*\[lan-ip\]/);
  assert.match(decrypted.turns[0][1].text, /\[secret\].*\[local-path\]/);
});

test('share-worker handles POST/GET/DELETE/viewer lifecycle, headers, CSP, and revocation', async () => {
  const workerPath = path.resolve(__dirname, '../../../apps/share-worker/worker.ts');
  const workerMod = await import(pathToFileURL(workerPath).href);
  const worker = workerMod.default;
  let nowMs = Date.now();
  const kv = workerMod.createMemoryKv(() => nowMs);
  const env = { SHARES: kv, CORS_ORIGIN: '*' };

  const seenBodies = [];
  const fetchImpl = async (url, init) => {
    if (init?.body) seenBodies.push(String(init.body));
    return worker.fetch(new Request(url, init), env);
  };

  // Preflight CORS
  const preflight = await worker.fetch(new Request('https://share.test/api/shares', { method: 'OPTIONS' }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

  // Upload via uploadEncryptedShare (client helper -> Worker POST /api/shares)
  const bundle = {
    format: 'clanker-share',
    version: 1,
    title: 'Worker E2E Test',
    turns: [[
      { role: 'user', text: 'Check [email]' },
      { role: 'assistant', text: 'Verified [secret]' },
    ]],
  };
  const uploaded = await uploadEncryptedShare({
    endpoint: 'https://share.test',
    payload: bundle,
    ttlSeconds: 3600,
    fetchImpl,
  });
  assert.match(uploaded.id, /^[A-Za-z0-9_-]{16}$/);
  assert.ok(uploaded.revokeToken.length >= 32);
  assert.ok(uploaded.expiresAt);
  const { id, key } = parseShareUrl(uploaded.url);
  assert.equal(id, uploaded.id);

  // Verify outbound upload NEVER transmitted the decryption key
  assert.equal(seenBodies.length, 1);
  assert.ok(!seenBodies[0].includes(key), 'upload body must never include the decryption key');
  const sentJson = JSON.parse(seenBodies[0]);
  assert.equal('key' in sentJson, false);

  // Worker rejects any upload that attempts to include a key field
  const badKeyUpload = await worker.fetch(new Request('https://share.test/api/shares', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...sentJson, key }),
  }), env);
  assert.equal(badKeyUpload.status, 400);

  // GET /api/shares/:id returns ciphertext envelope and NEVER leaks revokeHash
  const getRes = await worker.fetch(new Request(`https://share.test/api/shares/${id}`), env);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('cache-control'), 'no-store');
  const envelope = await getRes.json();
  assert.equal(envelope.version, 1);
  assert.equal(envelope.alg, 'A256GCM');
  assert.equal('revokeHash' in envelope, false);
  assert.equal('revokeToken' in envelope, false);
  assert.deepEqual(decryptSharePayload(envelope, key), bundle);

  // Verify WebCrypto decryption of the Worker response matches browser viewer flow
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    new Uint8Array(Buffer.from(key, 'base64url')),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(Buffer.from(envelope.iv, 'base64url')) },
    cryptoKey,
    new Uint8Array(Buffer.from(envelope.ciphertext, 'base64url')),
  );
  assert.deepEqual(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plainBuf)), bundle);

  // GET /s/:id serves strict CSP, Referrer-Policy: no-referrer, nosniff, and zero-innerHTML WebCrypto viewer
  const viewerRes = await worker.fetch(new Request(`https://share.test/s/${id}`), env);
  assert.equal(viewerRes.status, 200);
  assert.equal(
    viewerRes.headers.get('content-security-policy'),
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  );
  assert.equal(viewerRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(viewerRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(viewerRes.headers.get('cache-control'), 'no-store');
  const viewerHtml = await viewerRes.text();
  assert.match(viewerHtml, /crypto\.subtle\.decrypt/);
  assert.match(viewerHtml, /textContent/);
  assert.doesNotMatch(viewerHtml, /innerHTML/);

  // DELETE /api/shares/:id rejects wrong or missing bearer token with 403
  const missingAuth = await worker.fetch(new Request(`https://share.test/api/shares/${id}`, { method: 'DELETE' }), env);
  assert.equal(missingAuth.status, 403);
  const badAuth = await worker.fetch(new Request(`https://share.test/api/shares/${id}`, {
    method: 'DELETE',
    headers: { authorization: 'Bearer wrong-token-value' },
  }), env);
  assert.equal(badAuth.status, 403);

  // DELETE with valid revokeToken succeeds (200 { revoked: true }), then GET and DELETE return 404
  const revoked = await revokeEncryptedShare({
    endpoint: 'https://share.test',
    id,
    revokeToken: uploaded.revokeToken,
    fetchImpl,
  });
  assert.deepEqual(revoked, { revoked: true, id });

  const afterRevokeGet = await worker.fetch(new Request(`https://share.test/api/shares/${id}`), env);
  assert.equal(afterRevokeGet.status, 404);
  const afterRevokeDel = await worker.fetch(new Request(`https://share.test/api/shares/${id}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${uploaded.revokeToken}` },
  }), env);
  assert.equal(afterRevokeDel.status, 404);

  // TTL clamping & expiration test: ttlSeconds below 3600 clamps to 3600
  const clampedUpload = await uploadEncryptedShare({
    endpoint: 'https://share.test',
    payload: { msg: 'expiring' },
    ttlSeconds: 60,
    fetchImpl,
  });
  const clampedDeltaSec = Math.round((Date.parse(clampedUpload.expiresAt) - nowMs) / 1000);
  assert.ok(clampedDeltaSec >= 3595 && clampedDeltaSec <= 3605, `expected TTL clamped to 3600s, got ${clampedDeltaSec}s`);
  nowMs += 3601 * 1000;
  const expiredGet = await worker.fetch(new Request(`https://share.test/api/shares/${clampedUpload.id}`), env);
  assert.equal(expiredGet.status, 404);
});
