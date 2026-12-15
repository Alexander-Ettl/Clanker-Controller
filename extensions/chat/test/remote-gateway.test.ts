'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { encodeQrMatrix, renderQrSvg } = require('../lib/qr-svg.ts');
const {
  SESSION_COOKIE_NAME,
  detectBindTargets,
  resolveBindTarget,
  createRemoteGateway,
} = require('../lib/remote-gateway.ts');

// Helper: simple HTTP request without auto-following redirects so we inspect 302 & Set-Cookie directly.
function requestHttp(baseUrl, pathname, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(pathname, baseUrl);
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['content-type']) {
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request(target, { method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function extractCookiePair(setCookieHeader) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : (setCookieHeader ? [setCookieHeader] : []);
  for (const item of list) {
    if (item.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return item.split(';')[0];
    }
  }
  return null;
}

// Minimal independent QR decoder verifier for Versions 1-6 (checks format info, unmasking, payload round-trip & RS syndromes).
function verifyQrRoundTrip(qr, expectedText) {
  const { version, size, ecc, mask, matrix } = qr;
  assert.equal(size, 17 + 4 * version);
  assert.equal(matrix.length, size);
  for (const row of matrix) assert.equal(row.length, size);

  // Verify 7x7 finder patterns at all 3 corners
  const checkFinder = (top, left) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expectedDark = Math.max(Math.abs(r - 3), Math.abs(c - 3)) !== 2;
        assert.equal(matrix[top + r][left + c], expectedDark, `finder (${top},${left}) mismatch at (${r},${c})`);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, size - 7);
  checkFinder(size - 7, 0);

  // Verify fixed dark module at (4*version + 9, 8)
  assert.equal(matrix[4 * version + 9][8], true);

  // Verify alignment pattern for v2+
  if (version >= 2) {
    const center = 4 * version + 10;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        assert.equal(matrix[center + dr][center + dc], Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
  }

  // Read both copies of 15-bit format info and verify they match each other & BCH(15,5)
  const readBits = (coords) => {
    let v = 0;
    for (let i = 0; i < coords.length; i++) {
      const [r, c] = coords[i];
      if (matrix[r][c]) v |= 1 << i;
    }
    return v;
  };
  const copy1Coords = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
    [7, 8], [8, 8], [8, 7],
    [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  const copy2Coords = [
    [8, size - 1], [8, size - 2], [8, size - 3], [8, size - 4],
    [8, size - 5], [8, size - 6], [8, size - 7], [8, size - 8],
    [size - 7, 8], [size - 6, 8], [size - 5, 8], [size - 4, 8],
    [size - 3, 8], [size - 2, 8], [size - 1, 8],
  ];
  const fmt1 = readBits(copy1Coords);
  const fmt2 = readBits(copy2Coords);
  assert.equal(fmt1, fmt2, 'Format info copies must match');
  const unmaskedFmt = fmt1 ^ 0x5412;
  assert.equal((unmaskedFmt >> 10) & 0b111, mask);
  assert.equal((unmaskedFmt >> 13) & 0b11, ecc === 'L' ? 0b01 : 0b00);

  // Build function mask to read back data bits
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));
  const markRect = (r0, c0, r1, c1) => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) isFunc[r][c] = true;
    }
  };
  markRect(0, 0, 8, 8);
  markRect(0, size - 8, 8, size - 1);
  markRect(size - 8, 0, size - 1, 8);
  for (let i = 0; i < size; i++) { isFunc[6][i] = true; isFunc[i][6] = true; }
  if (version >= 2) {
    const center = 4 * version + 10;
    markRect(center - 2, center - 2, center + 2, center + 2);
  }

  const maskBit = (r, c) => {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  };

  const bits = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          const val = maskBit(r, c) ? !matrix[r][c] : matrix[r][c];
          bits.push(val ? 1 : 0);
        }
      }
    }
    upward = !upward;
  }

  const codewords = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }

  // De-interleave & verify RS syndromes for every block
  const SPECS = {
    L: [null, [26, 7, 1], [44, 10, 1], [70, 15, 1], [100, 20, 1], [134, 26, 1], [172, 18, 2]],
    M: [null, [26, 10, 1], [44, 16, 1], [70, 26, 1], [100, 18, 2], [134, 24, 2], [172, 16, 4]],
  };
  const [totalCw, ecPerBlock, blocks] = SPECS[ecc][version];
  assert.equal(codewords.length, totalCw);
  const dataPerBlock = (totalCw - ecPerBlock * blocks) / blocks;

  // Build GF(256) exp table to check syndromes
  const gfExp = new Uint8Array(512);
  const gfLog = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    gfExp[i] = x;
    gfLog[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : gfExp[gfLog[a] + gfLog[b]]);

  const recoveredData = [];
  for (let b = 0; b < blocks; b++) {
    const blockCw = [];
    for (let i = 0; i < dataPerBlock; i++) {
      const cw = codewords[i * blocks + b];
      blockCw.push(cw);
      recoveredData.push(cw);
    }
    for (let i = 0; i < ecPerBlock; i++) {
      blockCw.push(codewords[dataPerBlock * blocks + i * blocks + b]);
    }
    // Evaluate polynomial at alpha^0 .. alpha^(ecPerBlock-1): all syndromes must be 0
    for (let rootIdx = 0; rootIdx < ecPerBlock; rootIdx++) {
      const root = gfExp[rootIdx];
      let acc = 0;
      for (const coeff of blockCw) {
        acc = gfMul(acc, root) ^ coeff;
      }
      assert.equal(acc, 0, `RS syndrome ${rootIdx} non-zero for v${version}-${ecc} block ${b}`);
    }
  }

  // Extract byte mode header + payload bytes from recoveredData
  const dataBits = [];
  for (const byte of recoveredData) {
    for (let i = 7; i >= 0; i--) dataBits.push((byte >> i) & 1);
  }
  const readNum = (start, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | dataBits[start + i];
    return v;
  };
  assert.equal(readNum(0, 4), 0b0100, 'Expected byte mode indicator 0100');
  const charCount = readNum(4, 8);
  const outBytes = [];
  for (let i = 0; i < charCount; i++) {
    outBytes.push(readNum(12 + i * 8, 8));
  }
  assert.equal(Buffer.from(outBytes).toString('utf8'), expectedText);
}

// --- QR Code tests ---

test('qr-svg: encodes versions 1 through 6 with valid finders, format bits, RS syndromes, and round-trip payload', () => {
  const samples = [
    { text: 'http://1.2/p', ecc: 'M', expectedVersion: 1 },
    { text: 'http://10.0.0.2/pair?c=1', ecc: 'M', expectedVersion: 2 },
    { text: 'http://100.64.0.1:4123/pair?code=abc123', ecc: 'M', expectedVersion: 3 },
    { text: 'http://100.101.202.3:48721/pair?code=AbCdEfGhIjKlMnOpQrStUvWx', ecc: 'M', expectedVersion: 4 },
    { text: 'http://100.101.202.3:48721/pair?code=' + 'B'.repeat(40), ecc: 'M', expectedVersion: 5 },
    { text: 'http://192.168.1.42:54321/pair?code=' + 'A'.repeat(65), ecc: 'M', expectedVersion: 6 },
    { text: 'http://100.64.12.34:8080/pair?code=' + 'Z'.repeat(85), ecc: 'L', expectedVersion: 6 },
  ];

  for (const sample of samples) {
    const qr = encodeQrMatrix(sample.text, { ecc: sample.ecc });
    assert.equal(qr.version, sample.expectedVersion, `unexpected version for ${sample.text.length} bytes`);
    verifyQrRoundTrip(qr, sample.text);
  }
});

test('qr-svg: renderQrSvg produces valid SVG with viewBox and quiet zone, and rejects oversized payload', () => {
  const url = 'http://100.64.10.20:48721/pair?code=abcDEF1234567890_xyz';
  const qr = encodeQrMatrix(url, { ecc: 'M' });
  const svg = renderQrSvg(url, { ecc: 'M', size: 240 });

  const expectedView = qr.size + 8; // default quiet zone = 4 on each side
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes(`viewBox="0 0 ${expectedView} ${expectedView}"`));
  assert.ok(svg.includes('width="240" height="240"'));
  assert.ok(svg.includes('<path fill="#000000" d="M'));
  assert.ok(svg.endsWith('</svg>'));

  assert.throws(() => encodeQrMatrix('x'.repeat(107), { ecc: 'M' }), RangeError);
  assert.throws(() => encodeQrMatrix('hi', { ecc: 'Z' }), RangeError);
});

// --- Bind target discovery tests ---

test('remote-gateway: detectBindTargets finds Tailscale CGNAT & LAN RFC1918 and rejects 0.0.0.0', () => {
  const mockIfaces = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    wlan0: [{ address: '192.168.1.44', family: 'IPv4', internal: false }],
    tailscale0: [{ address: '100.88.12.34', family: 'IPv4', internal: false }],
  };

  const targets = detectBindTargets(mockIfaces);
  assert.equal(targets.loopback.host, '127.0.0.1');
  assert.equal(targets.tailscale.available, true);
  assert.equal(targets.tailscale.host, '100.88.12.34');
  assert.equal(targets.lan.available, true);
  // Prefers real Wi-Fi interface over docker bridge
  assert.equal(targets.lan.host, '192.168.1.44');

  assert.throws(() => resolveBindTarget('0.0.0.0', mockIfaces), /never 0\.0\.0\.0/i);
  assert.throws(() => resolveBindTarget('tailscale', { lo: mockIfaces.lo }), /No Tailscale/i);
  assert.throws(() => resolveBindTarget('lan', { lo: mockIfaces.lo }), /No private LAN/i);
});

// --- End-to-end HTTP + SSE gateway tests ---

test('remote-gateway: enforces auth, single-use pairing, brute-force 429, private filtering, API actions, SSE, and revocation', async () => {
  const promptCalls = [];
  const approvalCalls = [];

  const projects = [
    { id: 'proj-public', name: 'Clanker', root: '/work/clanker', private: false },
    { id: 'proj-secret', name: 'SecretVault', root: '/work/secret', private: true },
  ];

  const chats = [
    {
      id: 'chat-1',
      title: 'Fix SSE Gateway',
      model: 'claude',
      status: 'running',
      running: true,
      projectId: 'proj-public',
      projectRoot: '/work/clanker',
      projectName: 'Clanker',
      preview: 'Implementing continuity endpoint',
      messages: [
        { id: 'm1', role: 'user', text: 'Build remote gateway', timestamp: 1000 },
        { id: 'm2', role: 'assistant', text: 'On it.', timestamp: 1001, model: 'claude' },
      ],
      pendingApprovals: [
        { actionId: 'act-42', chatId: 'chat-1', tool: 'bash', command: 'npm test', summary: 'Run unit tests' },
      ],
      pendingQuestions: [],
    },
    {
      id: 'chat-private-flag',
      title: 'Private Direct',
      model: 'codex',
      private: true,
      projectId: 'proj-public',
      messages: [{ id: 'pm1', role: 'user', text: 'Top secret' }],
    },
    {
      id: 'chat-private-proj',
      title: 'Private Project Chat',
      model: 'gemini',
      projectId: 'proj-secret',
      projectRoot: '/work/secret',
      messages: [{ id: 'pm2', role: 'user', text: 'Classified' }],
    },
  ];

  const gateway = createRemoteGateway({
    listProjects: () => projects,
    listChats: () => chats,
    getChat: (id) => chats.find((c) => c.id === id) || null,
    sendPrompt: (payload) => {
      promptCalls.push(payload);
      return { queued: true };
    },
    settleApproval: (payload) => {
      approvalCalls.push(payload);
      return { settled: true };
    },
    heartbeatMs: 5000,
    rateLimitMaxAttempts: 10,
    rateLimitWindowMs: 60_000,
  });

  const started = await gateway.start({ scope: 'loopback', port: 0 });
  try {
    assert.equal(started.running, true);
    assert.equal(started.scope, 'loopback');
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(started.pairUrl && started.pairUrl.startsWith(`${started.url}/pair?code=`));
    assert.ok(started.qrSvg && started.qrSvg.startsWith('<svg '));
    assert.equal(started.activeSessions, 0);
    assert.ok(typeof started.expiresAt === 'number' && started.expiresAt > Date.now());

    // 1. GET / serves portrait mobile continuity HTML with strict CSP & security headers
    const home = await requestHttp(started.url, '/');
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/i);
    assert.ok(home.headers['content-security-policy'].includes("default-src 'none'"));
    assert.ok(home.headers['content-security-policy'].includes("frame-ancestors 'none'"));
    assert.match(home.headers['content-security-policy'], /script-src 'nonce-[A-Za-z0-9+/=]+'/);
    assert.equal(home.headers['x-content-type-options'], 'nosniff');
    assert.equal(home.headers['x-frame-options'], 'DENY');
    assert.equal(home.headers['referrer-policy'], 'no-referrer');
    assert.equal(home.headers['cache-control'], 'no-store');
    assert.ok(home.text.includes('viewport-fit=cover'));
    assert.ok(home.text.includes("EventSource('/api/events')"));
    assert.ok(!home.text.includes('https://'), 'Must not load external CDNs');

    // 2. Unauthenticated /api/chats returns 401
    const unauth = await requestHttp(started.url, '/api/chats');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers['x-frame-options'], 'DENY');

    // 3. Valid /pair?code=... returns 302 + HttpOnly; SameSite=Strict cookie; single-use!
    const pairCode = new URL(started.pairUrl).searchParams.get('code');
    assert.ok(pairCode);

    const paired = await requestHttp(started.url, `/pair?code=${encodeURIComponent(pairCode)}`);
    assert.equal(paired.status, 302);
    assert.equal(paired.headers.location, '/');
    const setCookie = Array.isArray(paired.headers['set-cookie'])
      ? paired.headers['set-cookie'].join('; ')
      : String(paired.headers['set-cookie'] || '');
    assert.ok(setCookie.includes(`${SESSION_COOKIE_NAME}=`));
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    assert.ok(setCookie.includes('Path=/'));
    const cookieHeader = extractCookiePair(paired.headers['set-cookie']);
    assert.ok(cookieHeader);

    // Reusing the exact same pairing code must fail with 403
    const reuse = await requestHttp(started.url, `/pair?code=${encodeURIComponent(pairCode)}`);
    assert.equal(reuse.status, 403);
    assert.equal(gateway.status().activeSessions, 1);

    // 4. Authenticated /api/chats filters out private chats & private-project chats
    const listRes = await requestHttp(started.url, '/api/chats', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.chats.length, 1);
    assert.equal(listRes.json.chats[0].id, 'chat-1');
    assert.equal(listRes.json.chats[0].pendingApprovals, 1);
    assert.equal(listRes.json.pendingApprovals.length, 1);
    assert.equal(listRes.json.pendingApprovals[0].actionId, 'act-42');

    // Direct access to private chats returns 404
    const priv1 = await requestHttp(started.url, '/api/chats/chat-private-flag', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(priv1.status, 404);
    const priv2 = await requestHttp(started.url, '/api/chats/chat-private-proj', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(priv2.status, 404);

    // Detail for non-private chat returns messages and pendingApprovals
    const detail = await requestHttp(started.url, '/api/chats/chat-1', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.messages.length, 2);
    assert.equal(detail.json.pendingApprovals.length, 1);
    assert.equal(detail.json.pendingApprovals[0].actionId, 'act-42');

    // 5. POST /api/chats/:id/prompt invokes sendPrompt cleanly and blocks private chats
    const promptRes = await requestHttp(started.url, '/api/chats/chat-1/prompt', {
      method: 'POST',
      headers: { cookie: cookieHeader },
      body: { text: 'Please summarize the diff' },
    });
    assert.equal(promptRes.status, 202);
    assert.equal(promptRes.json.ok, true);
    assert.equal(promptCalls.length, 1);
    assert.deepEqual(promptCalls[0], { chatId: 'chat-1', text: 'Please summarize the diff', model: undefined });

    const emptyPrompt = await requestHttp(started.url, '/api/chats/chat-1/prompt', {
      method: 'POST',
      headers: { cookie: cookieHeader },
      body: { text: '   ' },
    });
    assert.equal(emptyPrompt.status, 400);

    const privPrompt = await requestHttp(started.url, '/api/chats/chat-private-proj/prompt', {
      method: 'POST',
      headers: { cookie: cookieHeader },
      body: { text: 'Leak something' },
    });
    assert.equal(privPrompt.status, 404);

    // 6. POST /api/approvals/:actionId settles approval cleanly
    const approveRes = await requestHttp(started.url, '/api/approvals/act-42', {
      method: 'POST',
      headers: { cookie: cookieHeader },
      body: { chatId: 'chat-1', approved: true, always: false },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.ok, true);
    assert.equal(approvalCalls.length, 1);
    assert.deepEqual(approvalCalls[0], { actionId: 'act-42', chatId: 'chat-1', approved: true, always: false });

    // Bearer master token also authenticates
    const bearerRes = await requestHttp(started.url, '/api/chats', {
      headers: { authorization: `Bearer ${gateway.getMasterToken()}` },
    });
    assert.equal(bearerRes.status, 200);

    // 7. GET /api/events receives live SSE broadcast from gateway.broadcast(...) and filters private chat events
    const sseResult = await new Promise((resolve, reject) => {
      const target = new URL('/api/events', started.url);
      let buffer = '';
      let broadcasted = false;
      const req = http.request(target, { headers: { cookie: cookieHeader } }, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'], /text\/event-stream/i);
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          if (!broadcasted && buffer.includes('event: ping')) {
            broadcasted = true;
            // Private chat event should be suppressed
            const privSent = gateway.broadcast({ type: 'delta', chatId: 'chat-private-proj', text: 'SECRET' });
            assert.equal(privSent, 0);
            // Public chat event should arrive
            const pubSent = gateway.broadcast({ type: 'delta', chatId: 'chat-1', text: 'hello mobile' });
            assert.equal(pubSent, 1);
          }
          if (buffer.includes('event: delta') && buffer.includes('hello mobile')) {
            req.destroy();
            resolve(buffer);
          }
        });
      });
      req.on('error', (err) => {
        if (err.code === 'ECONNRESET') return;
        reject(err);
      });
      req.end();
    });
    assert.ok(sseResult.includes('event: delta'));
    assert.ok(sseResult.includes('"hello mobile"'));
    assert.ok(!sseResult.includes('SECRET'));

    // 8. revokeAllSessions() immediately invalidates existing cookies (401) and rotates pairing code
    const prevPairUrl = gateway.status().pairUrl;
    const revoked = gateway.revokeAllSessions();
    assert.equal(revoked.revokedCount, 1);
    assert.ok(revoked.pairUrl && revoked.pairUrl !== prevPairUrl);
    assert.equal(gateway.status().activeSessions, 0);

    const afterRevoke = await requestHttp(started.url, '/api/chats', {
      headers: { cookie: cookieHeader },
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await gateway.stop();
  }
  assert.equal(gateway.status().running, false);
});

test('remote-gateway: brute-force invalid pairing codes triggers 429 rate limit and stop() closes open SSE sockets', async () => {
  const gateway = createRemoteGateway({
    rateLimitMaxAttempts: 10,
    rateLimitWindowMs: 60_000,
    heartbeatMs: 5000,
  });

  const started = await gateway.start({ scope: 'loopback', port: 0 });
  try {
    // 10 bad attempts return 403
    for (let i = 0; i < 10; i++) {
      const bad = await requestHttp(started.url, `/pair?code=wrong-${i}`);
      assert.equal(bad.status, 403, `attempt ${i + 1} should return 403`);
    }
    // 11th attempt must be rate limited with 429 + Retry-After
    const blocked = await requestHttp(started.url, '/pair?code=wrong-11');
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);

    // Open a live SSE connection on a fresh gateway and verify stop() closes it cleanly without hanging
    const sseGateway = createRemoteGateway({ heartbeatMs: 5000 });
    const sseStarted = await sseGateway.start({ scope: 'loopback', port: 0 });
    const closedPromise = new Promise((resolve, reject) => {
      const req = http.request(
        new URL('/api/events', sseStarted.url),
        { headers: { authorization: `Bearer ${sseGateway.getMasterToken()}` } },
        (res) => {
          res.once('data', () => {
            // Once connected and initial ping received, stop the gateway
            sseGateway.stop().catch(reject);
          });
          res.on('end', () => resolve('ended'));
          res.on('close', () => resolve('closed'));
        }
      );
      req.on('error', () => resolve('errored-on-close'));
      req.end();
    });

    const outcome = await closedPromise;
    assert.ok(['ended', 'closed', 'errored-on-close'].includes(outcome));
    assert.equal(sseGateway.status().running, false);
  } finally {
    await gateway.stop();
  }
});

test('remote-gateway: pairing code respects 5-minute TTL, rotatePairingCode invalidates old code, and POST /api/revoke-all clears sessions', async () => {
  let fakeNow = 1_700_000_000_000;
  const gateway = createRemoteGateway({
    now: () => fakeNow,
    pairingTtlMs: 5 * 60 * 1000,
    heartbeatMs: 5000,
  });

  const started = await gateway.start({ scope: 'loopback', port: 0 });
  try {
    const initialCode = new URL(started.pairUrl).searchParams.get('code');
    assert.equal(started.expiresAt, fakeNow + 5 * 60 * 1000);

    // Advance past 5-minute TTL: pairing must fail with 403 and status().pairUrl becomes null
    fakeNow += 5 * 60 * 1000 + 1;
    assert.equal(gateway.status().pairUrl, null);
    const expiredRes = await requestHttp(started.url, `/pair?code=${encodeURIComponent(initialCode)}`);
    assert.equal(expiredRes.status, 403);

    // Rotate produces fresh code and invalidates any previous one
    const rot1 = gateway.rotatePairingCode();
    const code1 = new URL(rot1.pairUrl).searchParams.get('code');
    const rot2 = gateway.rotatePairingCode();
    const code2 = new URL(rot2.pairUrl).searchParams.get('code');
    assert.notEqual(code1, code2);
    assert.equal((await requestHttp(started.url, `/pair?code=${encodeURIComponent(code1)}`)).status, 403);

    // Pair with code2, then revoke via POST /api/revoke-all
    const pairOk = await requestHttp(started.url, `/pair?code=${encodeURIComponent(code2)}`);
    assert.equal(pairOk.status, 302);
    const cookie = extractCookiePair(pairOk.headers['set-cookie']);
    assert.ok(cookie);

    const revokeRes = await requestHttp(started.url, '/api/revoke-all', {
      method: 'POST',
      headers: { cookie },
      body: {},
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.json.ok, true);
    assert.equal(revokeRes.json.revokedSessions, 1);
    assert.equal(gateway.status().activeSessions, 0);

    const deniedAfter = await requestHttp(started.url, '/api/chats', { headers: { cookie } });
    assert.equal(deniedAfter.status, 401);
  } finally {
    await gateway.stop();
  }
});

test('remote-gateway: security hardening (session TTL expiry, Host header DNS-rebinding guard, CSRF Sec-Fetch-Site, private approval guard, session cap)', async () => {
  let fakeNow = 1_700_100_000_000;
  const chats = [
    {
      id: 'pub-chat',
      title: 'Public',
      projectId: 'p1',
      pendingApprovals: [{ actionId: 'act-pub', chatId: 'pub-chat', tool: 'bash' }],
    },
    {
      id: 'priv-chat',
      title: 'Private',
      private: true,
      projectId: 'p2',
      pendingApprovals: [{ actionId: 'act-priv', chatId: 'priv-chat', tool: 'bash' }],
    },
  ];
  const gateway = createRemoteGateway({
    now: () => fakeNow,
    sessionTtlMs: 60_000,
    maxSessions: 2,
    heartbeatMs: 5000,
    listChats: () => chats,
    getChat: (id) => chats.find((c) => c.id === id) || null,
    settleApproval: () => ({ settled: true }),
  });

  const started = await gateway.start({ scope: 'loopback', port: 0 });
  try {
    // 1. DNS rebinding Host header guard rejects mismatched Host with 403
    const rebind = await requestHttp(started.url, '/', { headers: { host: 'evil.example:9999' } });
    assert.equal(rebind.status, 403);

    // 2. Pair and verify Max-Age cookie attribute
    const code1 = new URL(started.pairUrl).searchParams.get('code');
    const pair1 = await requestHttp(started.url, `/pair?code=${encodeURIComponent(code1)}`);
    assert.equal(pair1.status, 302);
    const setCookieStr = Array.isArray(pair1.headers['set-cookie']) ? pair1.headers['set-cookie'].join('; ') : String(pair1.headers['set-cookie']);
    assert.match(setCookieStr, /Max-Age=60\b/);
    const cookie1 = extractCookiePair(pair1.headers['set-cookie']);

    // 3. Cross-site Sec-Fetch-Site and Origin: null are rejected with 403 on cookie POSTs
    const crossSite = await requestHttp(started.url, '/api/revoke-all', {
      method: 'POST',
      headers: { cookie: cookie1, 'sec-fetch-site': 'cross-site' },
      body: {},
    });
    assert.equal(crossSite.status, 403);
    const nullOrigin = await requestHttp(started.url, '/api/revoke-all', {
      method: 'POST',
      headers: { cookie: cookie1, origin: 'null' },
      body: {},
    });
    assert.equal(nullOrigin.status, 403);

    // 4. Omitting chatId on approval cannot settle a private chat's approval
    const privApprove = await requestHttp(started.url, '/api/approvals/act-priv', {
      method: 'POST',
      headers: { cookie: cookie1 },
      body: { approved: true },
    });
    assert.equal(privApprove.status, 404);
    const pubApprove = await requestHttp(started.url, '/api/approvals/act-pub', {
      method: 'POST',
      headers: { cookie: cookie1 },
      body: { approved: true },
    });
    assert.equal(pubApprove.status, 200);

    // 5. maxSessions=2 evicts oldest session when a 3rd device pairs
    const c2 = new URL(gateway.rotatePairingCode().pairUrl).searchParams.get('code');
    const p2 = await requestHttp(started.url, `/pair?code=${encodeURIComponent(c2)}`);
    const cookie2 = extractCookiePair(p2.headers['set-cookie']);
    const c3 = new URL(gateway.rotatePairingCode().pairUrl).searchParams.get('code');
    const p3 = await requestHttp(started.url, `/pair?code=${encodeURIComponent(c3)}`);
    const cookie3 = extractCookiePair(p3.headers['set-cookie']);
    assert.equal(gateway.status().activeSessions, 2);
    assert.equal((await requestHttp(started.url, '/api/chats', { headers: { cookie: cookie1 } })).status, 401);
    assert.equal((await requestHttp(started.url, '/api/chats', { headers: { cookie: cookie2 } })).status, 200);
    assert.equal((await requestHttp(started.url, '/api/chats', { headers: { cookie: cookie3 } })).status, 200);

    // 6. Session expires automatically after sessionTtlMs
    fakeNow += 60_001;
    assert.equal(gateway.status().activeSessions, 0);
    assert.equal((await requestHttp(started.url, '/api/chats', { headers: { cookie: cookie3 } })).status, 401);
  } finally {
    await gateway.stop();
  }
});
