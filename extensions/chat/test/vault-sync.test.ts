'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  VaultSync,
  deriveVaultKey,
  encryptVault,
  decryptVault,
  mergeVaultPlaintext,
} = require('../lib/vault-sync.ts');

function createMemorySecrets(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    async get(k: string) { return map.get(k); },
    async store(k: string, v: string) { map.set(k, v); },
    async delete(k: string) { map.delete(k); },
  };
}

function createFakeHub() {
  let rev = 0;
  const epoch = 'ep-test-1';
  let vault: any = null;
  return {
    get vault() { return vault; },
    get rev() { return rev; },
    async call(method: string, payload: any) {
      assert.equal(method, 'clanker/nodes.vault');
      if (payload.put) {
        const expected = Number(payload.baseRev || 0);
        if (expected !== rev) {
          return { exists: Boolean(vault), conflict: true, rev, epoch, vault };
        }
        rev += 1;
        vault = { ...payload.put, rev, device: payload.device };
        return { exists: true, conflict: false, rev, epoch, vault };
      }
      if (!vault) return { exists: false, rev: 0, epoch };
      if (payload.epoch === epoch && payload.since === rev) {
        return { exists: true, rev, epoch, unchanged: true };
      }
      return { exists: true, rev, epoch, vault };
    },
  };
}

test('AES-256-GCM encryption hides all plaintext and rejects wrong passphrase or tampering', () => {
  const salt = crypto.randomBytes(32);
  const key = deriveVaultKey('correct-horse-battery-staple', salt);
  const wrongKey = deriveVaultKey('wrong-passphrase-1234', salt);

  const secretGroq = 'gsk_super_secret_groq_key_1234567890';
  const secretNeon = 'AIzaSyFakeSecretNeonKeyForTestingOnly123';
  const plain = {
    version: 1,
    secrets: {
      groqApiKey: { value: secretGroq, at: 1000, device: 'Dev-Laptop' },
      'geminiApiKey.k1': { value: secretNeon, at: 1000, device: 'Dev-Laptop' },
    },
  };

  const env = encryptVault(plain, key, salt, { keyCount: 2, device: 'Dev-Laptop' });
  const serialized = JSON.stringify(env);
  assert.equal(serialized.includes(secretGroq), false, 'Groq key must never appear in ciphertext JSON');
  assert.equal(serialized.includes(secretNeon), false, 'Gemini key must never appear in ciphertext JSON');

  const roundtrip = decryptVault(env, key);
  assert.equal(roundtrip.secrets.groqApiKey.value, secretGroq);
  assert.equal(roundtrip.secrets['geminiApiKey.k1'].value, secretNeon);

  assert.throws(() => decryptVault(env, wrongKey), /Wrong vault passphrase/);

  // Tampering with ciphertext must fail GCM auth tag check.
  const tampered = { ...env, ciphertext: Buffer.from('tampered-bytes').toString('base64') };
  assert.throws(() => decryptVault(tampered, key), /Wrong vault passphrase/);
});

test('mergeVaultPlaintext performs per-key LWW across two machines without losing keys', () => {
  const laptop = {
    version: 1,
    secrets: {
      groqApiKey: { value: 'gsk_laptop_old', at: 1000, device: 'Dev-Laptop' },
      routingCloudflareAccount: { value: 'cf_acct_123', at: 2000, device: 'Dev-Laptop' },
    },
  };
  const win = {
    version: 1,
    secrets: {
      groqApiKey: { value: 'gsk_win_new', at: 3000, device: 'Dev-Desktop' },
      customOpenAiApiKey: { value: 'sk-custom-win', at: 2500, device: 'Dev-Desktop' },
    },
  };
  const res = mergeVaultPlaintext(win, laptop);
  assert.equal(res.merged.secrets.groqApiKey.value, 'gsk_win_new');
  assert.equal(res.merged.secrets.routingCloudflareAccount.value, 'cf_acct_123');
  assert.equal(res.merged.secrets.customOpenAiApiKey.value, 'sk-custom-win');
  assert.deepEqual(res.applySecrets, { routingCloudflareAccount: 'cf_acct_123' });
  assert.equal(res.needsUpload, true);
});

test('VaultSync end-to-end across Laptop -> Hub -> Windows PC with Gemini pool, Groq, Cloudflare and conflict retry', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-vault-test-'));
  try {
    const hub = createFakeHub();

    // Machine 1: Laptop with Gemini/Neon key, Groq key, and Cloudflare credentials.
    const laptopSecrets = createMemorySecrets({
      groqApiKey: 'gsk_laptop_groq_key_999',
      routingCloudflareAccount: '0123456789abcdef0123456789abcdef',
      routingCloudflareToken: 'cf_token_secret_xyz',
      'geminiApiKey.k1': 'AIzaSyLaptopNeonSecretKey0000000001',
    });
    let laptopTs: Record<string, number> = {
      groqApiKey: 5000,
      routingCloudflareAccount: 5000,
      routingCloudflareToken: 5000,
      'geminiApiKey.k1': 5000,
      geminiPool: 5000,
    };
    let laptopGeminiStore: any = {
      enabled: true,
      allowAutomation: true,
      priority: 'auto',
      autoSwitch: true,
      capUsd: 10,
      period: 'month',
      keys: [{ id: 'k1', label: 'Neon Primary', hint: '0001' }],
      ledger: { k1: { since: '2026-12-01', usd: 1.5, turns: 3, estimated: 0 } },
    };
    const laptopVault = new VaultSync({
      nodes: hub,
      secrets: laptopSecrets,
      sessionDir: path.join(tmp, 'laptop'),
      device: 'Dev-Laptop',
      through: () => 'hub-1',
      getTimestamps: () => laptopTs,
      setTimestamps: (next: Record<string, number>) => { laptopTs = next; },
      getGeminiStore: () => laptopGeminiStore,
      setGeminiStore: (next: any) => { laptopGeminiStore = next; },
      pollMs: 0,
    });

    const setupRes = await laptopVault.setup('my-strong-vault-passphrase');
    assert.equal(setupRes.ok, true);
    assert.equal(laptopVault.status.state, 'unlocked');
    assert.equal(laptopVault.status.keyCount, 3); // Groq + Cloudflare pair + 1 Gemini key
    assert.equal(JSON.stringify(hub.vault).includes('gsk_laptop_groq_key_999'), false);
    assert.equal(JSON.stringify(hub.vault).includes('AIzaSyLaptopNeonSecretKey'), false);

    // Machine 2: Fresh Windows PC starts with zero keys, sees locked vault, rejects wrong passphrase, unlocks with right one.
    const winSecrets = createMemorySecrets({});
    let winTs: Record<string, number> = {};
    let winGeminiStore: any = null;
    const winApplied: string[][] = [];
    const winVault = new VaultSync({
      nodes: hub,
      secrets: winSecrets,
      sessionDir: path.join(tmp, 'win'),
      device: 'Dev-Desktop',
      through: () => 'hub-1',
      getTimestamps: () => winTs,
      setTimestamps: (next: Record<string, number>) => { winTs = next; },
      getGeminiStore: () => winGeminiStore,
      setGeminiStore: (next: any) => { winGeminiStore = next; },
      onApplied: (keys: string[]) => { winApplied.push(keys); },
      pollMs: 0,
    });

    await winVault.check();
    assert.equal(winVault.status.state, 'locked');

    const badUnlock = await winVault.unlock('definitely-wrong-pass');
    assert.equal(badUnlock.ok, false);
    assert.match(badUnlock.error, /Wrong vault passphrase/);

    const goodUnlock = await winVault.unlock('my-strong-vault-passphrase');
    assert.equal(goodUnlock.ok, true);
    assert.equal(winVault.status.state, 'unlocked');
    assert.equal(winSecrets.map.get('groqApiKey'), 'gsk_laptop_groq_key_999');
    assert.equal(winSecrets.map.get('routingCloudflareAccount'), '0123456789abcdef0123456789abcdef');
    assert.equal(winSecrets.map.get('routingCloudflareToken'), 'cf_token_secret_xyz');
    assert.equal(winSecrets.map.get('geminiApiKey.k1'), 'AIzaSyLaptopNeonSecretKey0000000001');
    assert.equal(winGeminiStore.keys[0].label, 'Neon Primary');
    assert.ok(winApplied.length >= 1);

    // Windows adds a Custom Provider key -> Laptop syncs and receives it automatically without re-entering passphrase.
    await winSecrets.store('customOpenAiApiKey', 'sk-custom-from-win');
    winVault.noteLocalChange(['customOpenAiApiKey'], 9000);
    await winVault.syncNow({ forcePush: true });
    assert.equal(hub.rev, 2);

    await laptopVault.check();
    assert.equal(laptopSecrets.map.get('customOpenAiApiKey'), 'sk-custom-from-win');
    assert.equal(laptopVault.status.keyCount, 4);

    // Locking Windows removes cached key from keychain without deleting local API keys.
    await winVault.lock();
    assert.equal(winVault.status.state, 'locked');
    assert.equal(winSecrets.map.get('clanker.vaultKey.v1'), undefined);
    assert.equal(winSecrets.map.get('groqApiKey'), 'gsk_laptop_groq_key_999');

    laptopVault.dispose();
    winVault.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VaultSync setup failure does not leave orphaned key in keychain and focused() recovers from startup offline state', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-vault-fail-'));
  try {
    let calls = 0;
    let offline = true;
    const secrets = createMemorySecrets({ groqApiKey: 'gsk_test_001' });
    const nodes = {
      async call(_method: string, payload: any) {
        calls += 1;
        if (payload.put) throw new Error('simulated put failure');
        if (offline) throw Object.assign(new Error('hub unreachable'), { code: 'NODE_UNREACHABLE' });
        return { exists: false, rev: 0, epoch: 'ep-recover' };
      },
    };
    const vault = new VaultSync({
      nodes,
      secrets,
      sessionDir: tmp,
      device: 'Dev-Laptop',
      through: () => 'hub-1',
      pollMs: 0,
    });

    // Startup check fails while hub is offline -> state remains 'off'.
    await vault.check();
    assert.equal(vault.status.state, 'off');
    assert.equal(vault.fails, 1);

    // Once hub comes back and cooldown elapses, focused() recovers instead of staying stuck in 'off'.
    offline = false;
    vault.failedAt = Date.now() - 20_000;
    vault.focused();
    await vault.running;
    assert.equal(vault.status.state, 'not_setup');
    assert.ok(calls >= 2);

    // setup() fails during put -> keychain must remain clean (no orphaned salt/key).
    const res = await vault.setup('valid-passphrase-123');
    assert.equal(res.ok, false);
    assert.equal(secrets.map.get('clanker.vaultKey.v1'), undefined, 'failed setup must not persist orphan key');

    vault.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
