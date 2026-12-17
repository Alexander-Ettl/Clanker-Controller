'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runPolicyHook } = require('../lib/lifecycle-hooks.ts') as {
  runPolicyHook: (input: {
    command: string;
    prompt: string;
    agent?: string;
    project?: string;
    workspaceDir?: string;
    knowledgeDirs?: string[];
    timeoutMs?: number;
  }) => Promise<{ blocked: boolean; reason: string; injectedContext: string }>;
};

const { detectOkfBundle } = require('../lib/knowledge.ts') as {
  detectOkfBundle: (dir: string) => {
    isOkf: boolean;
    version: string;
    hasIndex: boolean;
    verifiedCount: number;
    policyCount: number;
  };
};

test('runPolicyHook allows exit 0 and injects JSON context when returned', async () => {
  const nodeBin = JSON.stringify(process.execPath);
  const script = `${nodeBin} -e "const fs=require('fs'); const data=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(JSON.stringify({ context: 'Policy OK for ' + data.agent + ' (' + data.knowledgeDirs.length + ' kb)' }));"`;
  const res = await runPolicyHook({
    command: script,
    prompt: 'Refactor the parser',
    agent: 'claude',
    workspaceDir: os.tmpdir(),
    knowledgeDirs: ['/tmp/company-okf'],
  });
  assert.equal(res.blocked, false);
  assert.equal(res.injectedContext, 'Policy OK for claude (1 kb)');
});

test('runPolicyHook blocks on non-zero exit with stderr reason', async () => {
  const nodeBin = JSON.stringify(process.execPath);
  const script = `${nodeBin} -e "process.stderr.write('Credential detected in prompt\\n'); process.exit(2);"`;
  const res = await runPolicyHook({
    command: script,
    prompt: 'AKIA1234567890ABCDEF',
    workspaceDir: os.tmpdir(),
  });
  assert.equal(res.blocked, true);
  assert.match(res.reason, /Credential detected in prompt/);
});

test('runPolicyHook blocks when exit 0 returns JSON block: true', async () => {
  const nodeBin = JSON.stringify(process.execPath);
  const script = `${nodeBin} -e "process.stdout.write(JSON.stringify({ block: true, reason: 'Requires security review ticket.' }));"`;
  const res = await runPolicyHook({
    command: script,
    prompt: 'Deploy to prod',
    workspaceDir: os.tmpdir(),
  });
  assert.equal(res.blocked, true);
  assert.equal(res.reason, 'Requires security review ticket.');
});

test('detectOkfBundle identifies OKF repos with frontmatter and skips ordinary repos', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-okf-'));
  try {
    const okfDir = path.join(root, 'okf-repo');
    fs.mkdirSync(path.join(okfDir, 'policies'), { recursive: true });
    fs.writeFileSync(path.join(okfDir, 'index.md'), '---\nokf_version: "0.3"\ntype: Index\ntitle: Company Knowledge\n---\n# Index\n');
    fs.writeFileSync(path.join(okfDir, 'policies', 'data-handling.md'), '---\ntype: Policy\ntitle: Data Handling\nverified: 2026-12-15\n---\n# Policy\n');

    const okf = detectOkfBundle(okfDir);
    assert.equal(okf.isOkf, true);
    assert.equal(okf.version, '0.3');
    assert.equal(okf.hasIndex, true);
    assert.equal(okf.policyCount, 1);
    assert.equal(okf.verifiedCount, 1);

    const plainDir = path.join(root, 'plain-repo');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(path.join(plainDir, 'README.md'), '# Ordinary repo\nNo YAML frontmatter here.\n');

    const plain = detectOkfBundle(plainDir);
    assert.equal(plain.isOkf, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
