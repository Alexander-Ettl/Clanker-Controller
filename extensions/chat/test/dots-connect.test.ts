'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dc = require('../lib/dots-connect.ts');

const DNS = 'box.tail1234.ts.net';
const statusJson = (over: Record<string, unknown> = {}) => JSON.stringify({
  BackendState: 'Running',
  Self: { DNSName: `${DNS}.`, CapMap: { 'https://tailscale.com/cap/funnel-ports?ports=443,8443,10000': null } },
  CertDomains: [DNS],
  ...over,
});
const funnelJson = (proxy: string | null, allow = true) => JSON.stringify(proxy
  ? { Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: proxy } } } }, AllowFunnel: { [`${DNS}:443`]: allow } }
  : {});

/** A fake `exec`: `routes` maps "file arg0 arg1" prefixes to results (functions may change over calls). */
function fakeExec(routes: Record<string, any>) {
  const calls: string[] = [];
  const exec = async (file: string, args: string[]) => {
    const key = [file, ...args].join(' ');
    calls.push(key);
    const hit = Object.keys(routes).filter((k) => key.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (!hit) throw Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' });
    const value = typeof routes[hit] === 'function' ? routes[hit]() : routes[hit];
    return { code: 0, stdout: '', stderr: '', ...value };
  };
  return { exec, calls };
}

test('not installed points to the download page', async () => {
  const { exec } = fakeExec({});
  const res = await dc.ensureFunnel({ exec, platform: 'linux' });
  assert.equal(res.ok, false);
  assert.equal(res.step, 'install');
  assert.match(res.actionUrl, /tailscale\.com\/download/);
});

test('signed-out tailscale asks for a login with its auth URL', async () => {
  const { exec } = fakeExec({
    'tailscale version': {},
    'tailscale status --json': { stdout: JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/xyz' }) },
  });
  const res = await dc.ensureFunnel({ exec, platform: 'linux' });
  assert.deepEqual([res.step, res.actionUrl], ['login', 'https://login.tailscale.com/a/xyz']);
});

test('an existing funnel to the bridge is reused without changes', async () => {
  const { exec, calls } = fakeExec({
    'tailscale version': {},
    'tailscale status --json': { stdout: statusJson() },
    'tailscale funnel status --json': { stdout: funnelJson('http://127.0.0.1:47621') },
  });
  assert.deepEqual(await dc.ensureFunnel({ exec, platform: 'linux' }), { ok: true, url: `https://${DNS}`, changed: false });
  assert.ok(!calls.some((c) => c.includes('--bg')));
  const state = await dc.tailscaleState({ exec, platform: 'linux' });
  assert.equal(state.funnelAllowed, true);
  assert.equal(state.httpsEnabled, true);
  assert.equal(state.servingPort, 47621);
});

test('turns the funnel on when it is off', async () => {
  let on = false;
  const { exec, calls } = fakeExec({
    'tailscale version': {},
    'tailscale status --json': { stdout: statusJson() },
    'tailscale funnel status --json': () => ({ stdout: funnelJson(on ? 'http://127.0.0.1:47621' : null) }),
    'tailscale funnel --bg --yes 47621': () => { on = true; return {}; },
  });
  assert.deepEqual(await dc.ensureFunnel({ exec, platform: 'linux' }), { ok: true, url: `https://${DNS}`, changed: true });
  assert.ok(calls.includes('tailscale funnel --bg --yes 47621'));
});

test('funnel not allowed in the tailnet returns the admin URL', async () => {
  const { exec } = fakeExec({
    'tailscale version': {},
    'tailscale status --json': { stdout: statusJson() },
    'tailscale funnel status --json': { stdout: '{}' },
    'tailscale funnel --bg': { code: 1, stderr: 'Funnel is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/funnel?node=abc\n' },
  });
  const res = await dc.ensureFunnel({ exec, platform: 'linux' });
  assert.deepEqual([res.step, res.actionUrl], ['enable-funnel', 'https://login.tailscale.com/f/funnel?node=abc']);
});

test('permission denied asks once to become operator, then retries', async () => {
  let operator = false;
  let on = false;
  const { exec } = fakeExec({
    'tailscale version': {},
    'tailscale status --json': { stdout: statusJson() },
    'tailscale funnel status --json': () => ({ stdout: funnelJson(on ? 'http://127.0.0.1:47621' : null) }),
    'tailscale funnel --bg': () => {
      if (!operator) return { code: 1, stderr: "Access denied: serve config denied\nUse 'sudo tailscale funnel --bg 47621'." };
      on = true;
      return {};
    },
  });
  const elevated: string[][] = [];
  const elevate = async (file: string, args: string[]) => { elevated.push([file, ...args]); operator = true; return { code: 0, stdout: '', stderr: '' }; };
  const res = await dc.ensureFunnel({ exec, platform: 'linux', user: 'alex', elevate });
  assert.deepEqual(res, { ok: true, url: `https://${DNS}`, changed: true });
  assert.deepEqual(elevated, [['tailscale', 'set', '--operator=alex']]);

  operator = false; on = false;
  const res2 = await dc.ensureFunnel({ exec, platform: 'linux', user: 'alex' });
  assert.equal(res2.step, 'operator');
  assert.match(res2.message, /sudo tailscale set --operator=alex/);
});

test('never replaces another service published on "/"', async () => {
  const { exec, calls } = fakeExec({
    'tailscale version': {},
    'tailscale status --json': { stdout: statusJson() },
    'tailscale funnel status --json': { stdout: funnelJson('http://127.0.0.1:3000') },
  });
  const res = await dc.ensureFunnel({ exec, platform: 'linux' });
  assert.equal(res.step, 'error');
  assert.match(res.message, /127\.0\.0\.1:3000/);
  assert.ok(!calls.some((c) => c.includes('--bg')));
});

test('Windows finds tailscale in Program Files when it is not on PATH', async () => {
  const win = 'C:\\Program Files\\Tailscale\\tailscale.exe';
  const { exec } = fakeExec({
    [`${win} version`]: {},
    [`${win} status --json`]: { stdout: statusJson() },
    [`${win} funnel status --json`]: { stdout: funnelJson('http://localhost:47621') },
  });
  const res = await dc.ensureFunnel({ exec, platform: 'win32' });
  assert.deepEqual(res, { ok: true, url: `https://${DNS}`, changed: false });
});

test('connector links', () => {
  assert.equal(dc.connectorUrl(`https://${DNS}/`), `https://${DNS}/mcp`);
  const link = new URL(dc.claudeConnectorLink(`https://${DNS}/mcp`));
  assert.equal(link.searchParams.get('connectorUrl'), `https://${DNS}/mcp`);
  assert.equal(link.searchParams.get('connectorName'), 'Clanker Controller');
  assert.equal(dc.CHATGPT_PLUGINS_URL, 'https://chatgpt.com/plugins');
});

test('pairing codes are Crockford base32 and hash their normalized form', () => {
  for (let i = 0; i < 50; i++) {
    const { code, sha256 } = dc.newPairingCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.equal(sha256, crypto.createHash('sha256').update(code.replace('-', '')).digest('hex'));
  }
  assert.equal(dc.normalizePairingCode(' k7pq-4xzo '), 'K7PQ4XZ0');
  assert.equal(dc.normalizePairingCode('il-1'), '111');
});

test('writePairing replaces the contact\'s older code and prunes expired ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dots-connect-'));
  try {
    const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
    dc.writePairing(dir, 'contact-0001', a, 1000, 0);
    dc.writePairing(dir, 'contact-0002', b, 10_000, 0);
    dc.writePairing(dir, 'contact-0001', c, 1000, 5000); // contact-0001's old code is replaced, nothing else expired yet
    let codes = JSON.parse(fs.readFileSync(path.join(dir, 'people', 'pairing.json'), 'utf8')).codes;
    assert.deepEqual(codes.map((x: any) => x.codeSha256).sort(), [b, c]);
    dc.writePairing(dir, 'contact-0003', a, 1000, 20_000); // both earlier codes have expired by now
    codes = JSON.parse(fs.readFileSync(path.join(dir, 'people', 'pairing.json'), 'utf8')).codes;
    assert.deepEqual(codes.map((x: any) => x.contactId), ['contact-0003']);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'people', 'pairing.json')).mode & 0o777, 0o600);
    assert.throws(() => dc.writePairing(dir, '../x', a));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
