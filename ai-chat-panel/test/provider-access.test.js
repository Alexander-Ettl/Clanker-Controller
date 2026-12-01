'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { accessFailure, cliErrorLine, networkFailure, hasPhysicalNetworkInterface, checkOnline } = require('../lib/provider-access');

test('plan, credit and sign-in failures are recognised on any provider\'s error line', () => {
  const codex = accessFailure('Earlier work.\nCodex error: {"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account."}}');
  assert.equal(codex.kind, 'plan');
  assert.equal(codex.detail, "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.");
  assert.equal(accessFailure('Claude error: Your credit balance is too low to access the API.').kind, 'credits');
  assert.equal(accessFailure('Gemini error: Please log in again. Authentication failed.').kind, 'auth');
  assert.equal(accessFailure('Unable to start codex: your subscription has expired').kind, 'plan');
  assert.equal(accessFailure('Gemini error: Account ineligible: unsupported location').kind, 'plan', 'agy: region, age or account type');
  assert.equal(accessFailure('Gemini error: Eligibility check failed: rpc error. Please log out (/logout) and log back in (/login).').kind, 'auth');
  assert.equal(accessFailure('Claude error: This organization has been disabled.').kind, 'plan');
  assert.equal(accessFailure('Some Future error: Your trial ended. Upgrade your plan to continue.').kind, 'plan');
});

test('limits that reset, ordinary errors and prose are not outages', () => {
  assert.equal(accessFailure("Codex error: You've hit your usage limit. Upgrade to Plus or try again at 18:30."), null);
  assert.equal(accessFailure('Claude error: You\'ve hit your session limit'), null);
  assert.equal(accessFailure('Codex error: stream disconnected before completion'), null);
  assert.equal(accessFailure('You are unauthorized to read that file, so I used a different path.'), null, 'only an engine error line counts');
  assert.equal(accessFailure('The plan includes an upgrade path.'), null);
  assert.equal(accessFailure(''), null);
});

test('native Claude authentication failures are caught without a Clanker prefix and Cloudflare is distinct', () => {
  const failure = accessFailure('Earlier work.\n\nFailed to authenticate. API Error: 403 Attention Required! | Cloudflare');
  assert.equal(failure.kind, 'blocked');
  assert.match(failure.reason, /Cloudflare.*403/);
  assert.match(failure.detail, /Failed to authenticate/);
  assert.equal(accessFailure('Failed to authenticate. API Error: 401 Unauthorized').kind, 'auth');
  assert.equal(accessFailure('Claude error: Failed to authenticate. API Error: 403 Attention Required! | Cloudflare').kind, 'blocked');
  assert.equal(accessFailure('The website returned 403 Attention Required! | Cloudflare'), null, 'ordinary source-page errors do not disable the provider');
});

test('networkFailure detects CLI connection and Wi-Fi errors without matching prose or usage limits', () => {
  assert.equal(networkFailure('Codex error: stream disconnected before completion').kind, 'network');
  assert.equal(networkFailure('Claude error: APIConnectionError: fetch failed (ENOTFOUND)').kind, 'network');
  assert.equal(networkFailure('Gemini error: dial tcp: lookup generativelanguage.googleapis.com: no such host').kind, 'network');
  assert.equal(networkFailure('E1127 19:58:12.123 errorreport.go:42] rpc error: code = Unavailable desc = connection error: dial tcp: no such host').kind, 'network');
  assert.equal(networkFailure('I fixed the ENOTFOUND network error and fetch failed retry logic.'), null);
  assert.equal(networkFailure("Codex error: You've hit your usage limit."), null);
  assert.equal(networkFailure(''), null);
});

test('cliErrorLine catches misleading offline CLI errors like Gemini invalid model selection', () => {
  const err = cliErrorLine('Gemini error: invalid model selection (--model "gemini-4-neon-high" --effort ""): model gemini-4-neon-high is not recognized as a known model or custom model in settings');
  assert.ok(err);
  assert.equal(err.onlyLine, true);
  assert.match(err.line, /invalid model selection/);
  assert.equal(cliErrorLine('Some partial reply.\nGemini error: invalid model selection').onlyLine, false);
  assert.equal(cliErrorLine("Gemini error: You've hit your usage limit."), null);
  assert.equal(cliErrorLine('Normal assistant prose mentioning invalid model selection.'), null);
});

test('hasPhysicalNetworkInterface ignores loopback, link-local, and virtual/Tailscale interfaces', () => {
  assert.equal(hasPhysicalNetworkInterface({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    tailscale0: [{ address: '100.79.212.107', family: 'IPv4', internal: false }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    wlp2s0: [{ address: 'fe80::1', family: 'IPv6', internal: false }, { address: '169.254.1.5', family: 'IPv4', internal: false }],
  }), false);
  assert.equal(hasPhysicalNetworkInterface({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    wlp2s0: [{ address: '10.181.170.87', family: 'IPv4', internal: false }],
  }), true);
});

test('checkOnline resolves online/offline states cleanly via injectable DNS probe', async () => {
  const ok = await checkOnline({ interfaces: { wlp2s0: [{ address: '192.168.1.5', internal: false }] }, lookup: async () => ({ address: '8.8.8.8' }) });
  assert.deepEqual(ok, { online: true, physical: true });

  const fail = await checkOnline({
    interfaces: { tailscale0: [{ address: '100.79.212.107', internal: false }] },
    lookup: async () => { const e = new Error('getaddrinfo EAI_AGAIN'); e.code = 'EAI_AGAIN'; throw e; },
  });
  assert.deepEqual(fail, { online: false, code: 'EAI_AGAIN', physical: false });

  const timedOut = await checkOnline({
    interfaces: {},
    lookup: () => new Promise(() => {}),
    timeoutMs: 25,
  });
  assert.equal(timedOut.online, false);
  assert.equal(timedOut.code, 'ETIMEDOUT');
});
