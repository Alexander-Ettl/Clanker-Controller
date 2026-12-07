'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const parser = require('../lib/routine-parser.js');

const FIXTURES = path.resolve(__dirname, '..', '..', 'rust', 'protocol', 'fixtures', 'routine');

test('parseRoutineMarkdown matches golden vector rust/protocol/fixtures/routine/slice2-sample.md', () => {
  const md = fs.readFileSync(path.join(FIXTURES, 'slice2-sample.md'), 'utf8');
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'slice2-sample.expected.json'), 'utf8'));
  const res = parser.parseRoutineMarkdown(md);
  assert.equal(res.ok, true, `unexpected errors: ${JSON.stringify(res.errors)}`);
  const { sourceHash, ...withoutHash } = res.routine;
  assert.match(sourceHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(withoutHash, expected);
});

test('parseRoutineMarkdown supports verbatim text fence, inferred merge lanes, and prompt file references', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtn-parse-'));
  fs.writeFileSync(path.join(dir, 'lane-a.md'), 'Prompt loaded from file.');
  const md = `---
title: File Ref Demo
---

## [split] fanout: Two lanes

### a: From file
> prompt: ./lane-a.md

### b: From fence
\`\`\`text
## Not a step heading
Keep verbatim lines.
\`\`\`

## [merge] join: Join lanes
`;
  const res = parser.parseRoutineMarkdown(md, { sourcePath: path.join(dir, 'demo.md'), baseDir: dir });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.routine.steps[0].lanes[0].prompt, 'Prompt loaded from file.');
  assert.equal(res.routine.steps[0].lanes[1].prompt, '## Not a step heading\nKeep verbatim lines.');
  assert.deepEqual(res.routine.steps[1].from, ['a', 'b'], 'merge infers lanes from preceding split');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseRoutineMarkdown reports line:col diagnostics and rejects path traversal', () => {
  const bad = `---
maxParallel: 99
---

## [badkind] x: nope

## [split] empty: No lanes

## [merge] orphan: Missing lanes
> from: ghost

## [gate] nogates: Missing cmd
`;
  const res = parser.parseRoutineMarkdown(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 4);
  assert.ok(res.errors.every((e) => Number.isInteger(e.line) && e.line >= 1 && Number.isInteger(e.col)));

  const traversal = `## [turn] t1: Escape\n> prompt: ../../etc/passwd\n`;
  const trRes = parser.parseRoutineMarkdown(traversal, { baseDir: '/tmp/routines' });
  assert.equal(trRes.ok, false);
  assert.match(trRes.errors[0].message, /escapes/);
});

test('verifyPathScope enforces allow and deny globs accurately', () => {
  const ok = parser.verifyPathScope(['rust/clankerd/src/main.rs', 'rust/protocol/README.md'], {
    allow: ['rust/clankerd/**', 'rust/protocol/**'],
    deny: ['ai-chat-panel/media/**'],
  });
  assert.equal(ok.ok, true);

  const badAllow = parser.verifyPathScope(['rust/clankerd/src/main.rs', 'ai-chat-panel/extension.js'], {
    allow: ['rust/clankerd/**'],
  });
  assert.equal(badAllow.ok, false);
  assert.match(badAllow.violations[0], /Outside allowlist: ai-chat-panel\/extension\.js/);

  const badDeny = parser.verifyPathScope(['rust/clankerd/secret.env'], {
    allow: ['rust/**'],
    deny: ['**/*.env'],
  });
  assert.equal(badDeny.ok, false);
  assert.match(badDeny.violations[0], /Matches denylist/);
});

test('gateTrustFingerprint changes whenever any gate command or env changes', () => {
  const r1 = parser.compileAdHocSplit({ lanes: [{ id: 'a', prompt: 'do a' }], gateCommands: ['npm test'] });
  const r2 = parser.compileAdHocSplit({ lanes: [{ id: 'a', prompt: 'do a' }], gateCommands: ['npm test && rm -rf /'] });
  const rNoGate = parser.compileAdHocSplit({ lanes: [{ id: 'a', prompt: 'do a' }] });
  assert.equal(parser.gateTrustFingerprint(rNoGate), null);
  assert.notEqual(parser.gateTrustFingerprint(r1), parser.gateTrustFingerprint(r2));
});
