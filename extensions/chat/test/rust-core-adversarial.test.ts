'use strict';

// Independent adversarial verification suite for Clanker Controller v0.4.0 (`clanker-core` + `RustStreamEngine`).
//
// Covers all 8 adversarial verification items:
// 1. Split multi-byte UTF-8 (2-, 3-, 4-byte) across chunk boundaries in `NdjsonByteFramer` & live `RustStreamEngine`
// 2. Oversized NDJSON lines (16 MiB valid + > 16 MiB recovery) & CRLF (`\r\n`) in framer & live `RustStreamEngine`
// 3. Interleaved high-volume stderr bursts during active streaming (no stdout drops, no deadlock, diagnostics only)
// 4. Double `Stop` (`interrupt()` x2) & rapid same-tick cancel-then-send / interrupt-then-send races (Claude + Codex)
// 5. Late approval/question responses after interrupt/completion (RustStreamEngine API + raw NDJSON to `clanker-core`)
// 6. Forced `SIGKILL` of `clanker-core` mid-turn (zero orphan child/grandchild, zero duplicate dispatch, Node fallback)
// 7. Silent-fallback guard (`requireRustCore: true` & `CLANKER_TEST_ENGINE=rust` must fail loudly, never fall back)
// 8. ACP readiness (forward-compatible unknown optional event fields round-trip through `RustStreamEngine` + reserved host RPC)

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('./model-fixture.ts').seedModels();
const {
  RustStreamEngine,
  NdjsonByteFramer,
  resolveCoreBinary,
  shutdownSharedCore,
} = require('../lib/rust-engine.ts');
const {
  createFakeCliBins,
  createDifferentialEngine,
  isPidAlive,
  waitUntil,
} = require('./fake-cli/engine-adapter.ts');

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const CORE_BIN = resolveCoreBinary({ allowDevTarget: true });
const GRANDCHILD_SLEEPER = path.join(__dirname, 'fake-cli', 'scripts', 'grandchild-sleeper.ts');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeExecutableScript(dir, name, jsBody) {
  const scriptPath = path.join(dir, `${name}.js`);
  fs.writeFileSync(scriptPath, jsBody, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, `${name}.cmd`);
    fs.writeFileSync(
      cmdPath,
      `@ECHO off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
      'utf8',
    );
    return cmdPath;
  }
  const shPath = path.join(dir, name);
  const quotedNode = process.execPath.replace(/'/g, `'\\''`);
  const quotedScript = scriptPath.replace(/'/g, `'\\''`);
  fs.writeFileSync(shPath, `#!/bin/sh\nexec '${quotedNode}' '${quotedScript}' "$@"\n`, { mode: 0o755 });
  fs.chmodSync(shPath, 0o755);
  return shPath;
}

function runTurn(engine, startOptions, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const diagnostics = [];
    const timer = setTimeout(() => {
      engine.off('event', onEvent);
      engine.off('diagnostic', onDiag);
      reject(new Error(`Turn timed out (${startOptions.agent}); saw ${events.length} events`));
    }, timeoutMs);
    const onEvent = (ev) => {
      events.push(JSON.parse(JSON.stringify(ev)));
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', onEvent);
        engine.off('diagnostic', onDiag);
        resolve({ events, diagnostics });
      }
    };
    const onDiag = (diag) => {
      diagnostics.push(JSON.parse(JSON.stringify(diag)));
    };
    engine.on('event', onEvent);
    engine.on('diagnostic', onDiag);
    engine.start(startOptions);
  });
}

// ===========================================================================
// 1. Split multi-byte UTF-8 sequences (2-, 3-, and 4-byte) across chunk boundaries
// ===========================================================================

test('1a. NdjsonByteFramer decodes 2-, 3-, and 4-byte UTF-8 split across 1-, 2-, 3-, and 5-byte chunks + split CRLF', () => {
  const payload1 = 'Umlauts: äöüÄÖÜß | CJK: 日本語中文한국어€✓ | Emoji: 🚀🔥👨‍👩‍👧‍👦🎉';
  const payload2 = 'Zweite Zeile: Straße 東京 🦀✅';
  const line1 = JSON.stringify({ type: 'delta', text: payload1 });
  const line2 = JSON.stringify({ type: 'delta', text: payload2 });
  const wire = Buffer.concat([
    Buffer.from(line1, 'utf8'),
    Buffer.from('\r\n', 'utf8'),
    Buffer.from(line2, 'utf8'),
    Buffer.from('\n', 'utf8'),
  ]);

  for (const chunkSize of [1, 2, 3, 5, 7]) {
    const framer = new NdjsonByteFramer(MAX_FRAME_BYTES);
    const lines = [];
    const errors = [];
    for (let i = 0; i < wire.length; i += chunkSize) {
      framer.push(
        wire.subarray(i, Math.min(i + chunkSize, wire.length)),
        (l) => lines.push(l),
        (err) => errors.push(err),
      );
    }
    assert.deepEqual(errors, [], `chunkSize=${chunkSize} must have zero framing errors`);
    assert.equal(lines.length, 2, `chunkSize=${chunkSize} must emit 2 lines`);
    assert.equal(JSON.parse(lines[0]).text, payload1, `chunkSize=${chunkSize} payload1 exact match`);
    assert.equal(JSON.parse(lines[1]).text, payload2, `chunkSize=${chunkSize} payload2 exact match`);
  }
});

test('1b. Live RustStreamEngine streams 2-, 3-, and 4-byte UTF-8 split byte-by-byte over OS pipes end-to-end', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-utf8-');
  const expectedText = 'Umlauts: äöüÄÖÜß | CJK: 日本語中文한국어€✓ | Emoji: 🚀🔥👨‍👩‍👧‍👦🎉';
  const binPath = writeExecutableScript(
    root,
    'split-utf8-claude',
    `'use strict';
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeSync(1, JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-utf8-node' }) + '\\r\\n');
  const frame = Buffer.from(
    JSON.stringify({
      type: 'assistant',
      message: { id: 'msg-utf8', content: [{ type: 'text', text: ${JSON.stringify(expectedText)} }] },
    }) + '\\r\\n',
    'utf8',
  );
  // Deliberately split every multi-byte UTF-8 sequence across separate 1-byte / 2-byte write syscalls.
  let offset = 0;
  let step = 0;
  function pump() {
    if (offset >= frame.length) {
      fs.writeSync(1, JSON.stringify({ type: 'result', session_id: 'sess-utf8-node' }) + '\\r\\n');
      return;
    }
    const n = (step % 2 === 0) ? 1 : 2;
    fs.writeSync(1, frame.subarray(offset, Math.min(offset + n, frame.length)));
    offset += n;
    step += 1;
    if (step % 11 === 0) setTimeout(pump, 1);
    else setImmediate(pump);
  }
  pump();
});
`,
  );

  const engine = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-utf8-e2e',
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => ({ agent, path: agent === 'claude' ? binPath : null, checked: [] }),
    interactive: false,
    permissionMode: 'fullAccess',
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const { events } = await runTurn(engine, {
    agent: 'claude',
    prompt: expectedText,
    model: 'claude-sonnet-5-5',
  });
  const deltaText = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(deltaText, expectedText);
  assert.equal(events.at(-1).type, 'turn_complete');
});

// ===========================================================================
// 2. Oversized NDJSON lines (16 MiB valid + > 16 MiB recovery) & CRLF
// ===========================================================================

test('2a. NdjsonByteFramer accepts exact 16 MiB (LF & split CRLF), rejects > 16 MiB, and recovers on next valid CRLF line', () => {
  const framer = new NdjsonByteFramer(MAX_FRAME_BYTES);
  const lines = [];
  const errors = [];
  const onLine = (l) => lines.push(l);
  const onError = (e) => errors.push(e.message);

  // 1. Exact 16 MiB with LF
  const exactLf = Buffer.alloc(MAX_FRAME_BYTES + 1, 0x61); // 'a'
  exactLf[MAX_FRAME_BYTES] = 0x0a;
  framer.push(exactLf, onLine, onError);
  assert.equal(errors.length, 0, 'exact 16 MiB LF must succeed');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, MAX_FRAME_BYTES);

  // 2. Exact 16 MiB with CRLF split across two chunks (\r at end of chunk 1, \n in chunk 2)
  const exactCr = Buffer.alloc(MAX_FRAME_BYTES + 1, 0x62); // 'b'
  exactCr[MAX_FRAME_BYTES] = 0x0d;
  framer.push(exactCr, onLine, onError);
  assert.equal(errors.length, 0, 'exact 16 MiB + CR waiting for LF must not error');
  assert.equal(lines.length, 1);
  framer.push(Buffer.from('\n'), onLine, onError);
  assert.equal(errors.length, 0, 'exact 16 MiB CRLF must succeed');
  assert.equal(lines.length, 2);
  assert.equal(lines[1].length, MAX_FRAME_BYTES);

  // 3. 16 MiB + 1 byte (without CR) -> must error, then recover cleanly on next CRLF line
  const overOne = Buffer.alloc(MAX_FRAME_BYTES + 2, 0x63); // 'c'
  overOne[MAX_FRAME_BYTES + 1] = 0x0a;
  framer.push(overOne, onLine, onError);
  assert.equal(errors.length, 1, '16 MiB + 1 must report error');
  assert.match(errors[0], /exceeded 16777216 bytes/);
  assert.equal(lines.length, 2);

  // 3b. Multi-chunk exact 16 MiB + 'X\n' (16 MiB + 1 across chunks) -> must error
  framer.push(Buffer.alloc(MAX_FRAME_BYTES, 0x64), onLine, onError);
  framer.push(Buffer.from('X\n'), onLine, onError);
  assert.equal(errors.length, 2, 'multi-chunk 16 MiB + 1 must report error');
  assert.equal(lines.length, 2);

  // 3c. 16 MiB + 1 byte WITH CRLF -> must error
  const overOneCrlf = Buffer.alloc(MAX_FRAME_BYTES + 3, 0x65);
  overOneCrlf[MAX_FRAME_BYTES + 1] = 0x0d;
  overOneCrlf[MAX_FRAME_BYTES + 2] = 0x0a;
  framer.push(overOneCrlf, onLine, onError);
  assert.equal(errors.length, 3, '16 MiB + 1 with CRLF must report error');
  assert.equal(lines.length, 2);

  // 4. Multi-chunk > 16 MiB overflow + trailing garbage + immediate CRLF recovery line
  const half = Buffer.alloc(MAX_FRAME_BYTES / 2 + 2048, 0x78);
  framer.push(half, onLine, onError);
  framer.push(half, onLine, onError);
  assert.equal(errors.length, 4, 'multi-chunk > 16 MiB must report error once');
  framer.push(Buffer.from('discarded-tail\n{"recovered":"crlf-ok"}\r\n', 'utf8'), onLine, onError);
  assert.equal(errors.length, 4, 'discarding tail until LF must not emit second error');
  assert.equal(lines.length, 3, 'must recover cleanly on next valid CRLF line');
  assert.deepEqual(JSON.parse(lines[2]), { recovered: 'crlf-ok' });
});

test('2b. Live RustStreamEngine handles 15 MiB CRLF line, recovers from > 16 MiB line with diagnostic, and finishes cleanly', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-16mib-');
  const bigLen = 15 * 1024 * 1024;
  const binPath = writeExecutableScript(
    root,
    'oversized-claude',
    `'use strict';
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeSync(1, JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-16m' }) + '\\r\\n');
  // 1. Valid 15 MiB delta with CRLF (envelope fits cleanly under 16 MiB limit)
  const big = 'A'.repeat(${bigLen});
  fs.writeSync(1, JSON.stringify({ type: 'assistant', message: { id: 'm-big', content: [{ type: 'text', text: big }] } }) + '\\r\\n');
  // 2. Oversized > 16 MiB line
  const mb = Buffer.alloc(1024 * 1024, 0x7a);
  for (let i = 0; i < 16; i += 1) fs.writeSync(1, mb);
  fs.writeSync(1, 'OVERFLOW_TAIL\\r\\n');
  // 3. Recovery CRLF line + result
  fs.writeSync(1, JSON.stringify({ type: 'assistant', message: { id: 'm-rec', content: [{ type: 'text', text: 'RECOVERED_AFTER_16MIB' }] } }) + '\\r\\n');
  fs.writeSync(1, JSON.stringify({ type: 'result', session_id: 'sess-16m' }) + '\\r\\n');
});
`,
  );

  const engine = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-16mib-e2e',
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => ({ agent, path: agent === 'claude' ? binPath : null, checked: [] }),
    interactive: false,
    permissionMode: 'fullAccess',
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const { events, diagnostics } = await runTurn(
    engine,
    { agent: 'claude', prompt: '16mib-test', model: 'claude-sonnet-5-5' },
    { timeoutMs: 20000 },
  );

  const deltas = events.filter((e) => e.type === 'delta');
  assert.ok(deltas.some((d) => d.text.length === bigLen), '15 MiB valid CRLF delta must arrive intact');
  assert.ok(deltas.some((d) => d.text.trim() === 'RECOVERED_AFTER_16MIB'), 'must recover on next CRLF line');
  assert.ok(
    diagnostics.some((d) => /stream framing warning/i.test(d.text) && /exceeds maximum frame size/i.test(d.text)),
    `> 16 MiB line must emit diagnostic warning; got ${JSON.stringify(diagnostics)}`,
  );
  assert.equal(events.at(-1).type, 'turn_complete');
});

// ===========================================================================
// 3. Interleaved high-volume stderr bursts during active streaming
// ===========================================================================

test('3. Interleaved high-volume stderr bursts never drop stdout, never block completion, and route only to diagnostic', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-stderr-');
  const stdoutCount = 50;
  const stderrPerStep = 24; // 1200 lines * ~230 bytes = ~276 KiB (> 64 KiB Linux pipe buffer)
  const binPath = writeExecutableScript(
    root,
    'stderr-burst-claude',
    `'use strict';
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  const pad = 'E'.repeat(200);
  fs.writeSync(1, JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-stderr' }) + '\\n');
  for (let i = 0; i < ${stdoutCount}; i += 1) {
    let burst = '';
    for (let j = 0; j < ${stderrPerStep}; j += 1) {
      burst += \`NOISE_STDERR_\${i}_\${j}:\${pad}\\n\`;
    }
    fs.writeSync(2, burst);
    fs.writeSync(1, JSON.stringify({
      type: 'assistant',
      message: { id: \`msg-\${i}\`, content: [{ type: 'text', text: \`BURST_STDOUT_\${i}\` }] },
    }) + '\\n');
  }
  fs.writeSync(1, JSON.stringify({ type: 'result', session_id: 'sess-stderr' }) + '\\n');
});
`,
  );

  const engine = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-stderr-e2e',
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => ({ agent, path: agent === 'claude' ? binPath : null, checked: [] }),
    interactive: false,
    permissionMode: 'fullAccess',
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const allDiagnostics = [];
  engine.on('diagnostic', (d) => allDiagnostics.push(d));

  const { events } = await runTurn(
    engine,
    { agent: 'claude', prompt: 'stderr-burst', model: 'claude-sonnet-5-5' },
    { timeoutMs: 12000 },
  );

  // Give the independent stderr pipe a brief moment to finish draining remaining diagnostics.
  await waitUntil(
    () => allDiagnostics.filter((d) => String(d.text).startsWith('NOISE_STDERR_')).length >= stdoutCount * stderrPerStep,
    { timeoutMs: 4000, label: 'all stderr burst diagnostics drained' },
  );

  const deltas = events.filter((e) => e.type === 'delta').map((e) => e.text.trim());
  const expected = Array.from({ length: stdoutCount }, (_, i) => `BURST_STDOUT_${i}`);
  assert.deepEqual(deltas, expected, 'all 50 stdout deltas must arrive in exact order without drops');
  assert.equal(
    events.some((e) => JSON.stringify(e).includes('NOISE_STDERR_')),
    false,
    'stderr bursts must NEVER leak onto the event channel',
  );
  assert.equal(
    allDiagnostics.filter((d) => String(d.text).startsWith('NOISE_STDERR_')).length,
    stdoutCount * stderrPerStep,
    'every stderr line must arrive on the diagnostic channel',
  );
  assert.equal(events.at(-1).type, 'turn_complete');
});

// ===========================================================================
// 4. Double Stop & rapid same-tick cancel-then-send / interrupt-then-send races
// ===========================================================================

test('4a. Double Stop (interrupt() called twice back-to-back) emits exactly one interrupted turn_complete and reaps child', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-double-stop-');
  const pidFile = path.join(root, 'child.pid');
  const binPath = writeExecutableScript(
    root,
    'slow-claude',
    `'use strict';
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
process.stdin.resume();
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-dstop' }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'assistant', message: { id: 'm0', content: [{ type: 'text', text: 'RUNNING_NOW' }] } }) + '\\n');
  setInterval(() => {
    process.stdout.write(JSON.stringify({ type: 'assistant', message: { id: 'm-tick', content: [{ type: 'text', text: 'STALE_TICK' }] } }) + '\\n');
  }, 20);
});
`,
  );

  const engine = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-double-stop',
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => ({ agent, path: agent === 'claude' ? binPath : null, checked: [] }),
    interactive: false,
    permissionMode: 'fullAccess',
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const events = [];
  const sawRunning = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for RUNNING_NOW')), 5000);
    engine.on('event', (ev) => {
      events.push(ev);
      if (ev.type === 'delta' && ev.text.includes('RUNNING_NOW')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });

  engine.start({ agent: 'claude', prompt: 'run-slow', model: 'claude-sonnet-5-5' });
  await sawRunning;
  const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(isPidAlive(childPid), 'child must be alive before interrupt');

  // Double Stop back-to-back on the exact same tick!
  const first = engine.interrupt();
  const second = engine.interrupt();
  assert.equal(first, true, 'first interrupt() must return true');
  assert.equal(second, false, 'second back-to-back interrupt() must return false');

  await waitUntil(() => !isPidAlive(childPid), { timeoutMs: 4000, label: 'child dead after double Stop' });
  await new Promise((r) => setTimeout(r, 200));

  const completions = events.filter((e) => e.type === 'turn_complete');
  assert.equal(completions.length, 1, `expected exactly one turn_complete, got ${JSON.stringify(completions)}`);
  assert.equal(completions[0].interrupted, true);
  assert.equal(
    events.filter((e) => e.type === 'delta' && e.text.includes('STALE_TICK')).length,
    0,
    'no stale ticks after double Stop',
  );
});

test('4b. Rapid same-tick cancel-then-send & interrupt-then-send races leak zero stale events (Claude + Codex)', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-race-');
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const fakeBins = createFakeCliBins(binDir);

  // Custom Claude script: slow spammy turn vs clean fast replacement.
  const raceClaude = writeExecutableScript(
    root,
    'race-claude',
    `'use strict';
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { buf += c; });
process.stdin.on('end', () => {
  const write = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  write({ type: 'system', subtype: 'init', session_id: 'sess-race-cl' });
  if (buf.includes('SPAM_OLD')) {
    write({ type: 'assistant', message: { id: 'old-0', content: [{ type: 'text', text: 'OLD_STARTED' }] } });
    let i = 1;
    setInterval(() => {
      write({ type: 'assistant', message: { id: \`old-\${i}\`, content: [{ type: 'text', text: \`STALE_CLAUDE_\${i++}\` }] } });
    }, 10);
  } else {
    setTimeout(() => {
      write({ type: 'assistant', message: { id: 'new-1', content: [{ type: 'text', text: \`CLEAN_NEW:\${buf.trim()}\` }] } });
      write({ type: 'result', session_id: 'sess-race-cl' });
    }, 50);
  }
});
`,
  );

  // Subcase 1: Claude cancel() + same-tick start(), then interrupt() + same-tick start().
  {
    const engine = new RustStreamEngine({
      cwd,
      chatId: 'adv-race-claude',
      coreBinaryPath: CORE_BIN,
      requireRustCore: true,
      isolatedSidecar: true,
      locateImpl: (agent) => ({ agent, path: agent === 'claude' ? raceClaude : null, checked: [] }),
      interactive: false,
      permissionMode: 'fullAccess',
    });
    t.after(() => engine.dispose());

    for (const mode of ['cancel', 'interrupt']) {
      const started = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for OLD_STARTED (${mode})`)), 5000);
        const onEv = (ev) => {
          if (ev.type === 'delta' && ev.text.includes('OLD_STARTED')) {
            clearTimeout(timer);
            engine.off('event', onEv);
            resolve();
          }
        };
        engine.on('event', onEv);
      });
      engine.start({ agent: 'claude', prompt: 'SPAM_OLD', model: 'claude-sonnet-5-5' });
      await started;

      // Capture all events starting right before the same-tick cancel/interrupt + replacement start.
      const replacementEvents = [];
      let interruptedCount = 0;
      const done = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`replacement turn timed out (${mode})`)), 6000);
        const onEv = (ev) => {
          if (ev.type === 'turn_complete' && ev.interrupted) {
            interruptedCount += 1;
            return;
          }
          replacementEvents.push(ev);
          if (ev.type === 'turn_complete') {
            clearTimeout(timer);
            engine.off('event', onEv);
            resolve();
          }
        };
        engine.on('event', onEv);
      });

      // Exact same tick: cancel/interrupt immediately followed by replacement start!
      if (mode === 'cancel') engine.cancel();
      else engine.interrupt();
      engine.start({ agent: 'claude', prompt: `FRESH_${mode}`, model: 'claude-sonnet-5-5' });

      await done;
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(interruptedCount, mode === 'interrupt' ? 1 : 0, `interrupted turn_complete count (${mode})`);
      assert.equal(
        replacementEvents.filter((e) => e.type === 'turn_complete').length,
        1,
        `exactly one clean turn_complete for replacement turn (${mode})`,
      );
      const leaked = replacementEvents.filter(
        (e) => e.type === 'delta' && (e.text.includes('STALE_CLAUDE_') || e.text.includes('OLD_STARTED')),
      );
      assert.deepEqual(leaked, [], `zero stale events may leak into replacement turn (${mode})`);
      assert.ok(
        replacementEvents.some((e) => e.type === 'delta' && e.text.includes(`CLEAN_NEW:FRESH_${mode}`)),
        `replacement turn must deliver FRESH_${mode}`,
      );
    }
  }

  // Subcase 2: Codex persistent app-server interrupt() + same-tick start() against stale notification injection.
  {
    const engine = new RustStreamEngine({
      cwd,
      chatId: 'adv-race-codex',
      coreBinaryPath: CORE_BIN,
      requireRustCore: true,
      isolatedSidecar: true,
      binaryPaths: fakeBins,
      locateImpl: (agent) => ({ agent, path: fakeBins[agent] || null, checked: [] }),
      interactive: true,
      permissionMode: 'fullAccess',
    });
    t.after(() => engine.dispose());

    const sawSlowDelta = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for slow codex delta')), 5000);
      const onEv = (ev) => {
        if (ev.type === 'delta' && ev.text.includes('Working on slow turn')) {
          clearTimeout(timer);
          engine.off('event', onEv);
          resolve();
        }
      };
      engine.on('event', onEv);
    });
    engine.start({ agent: 'codex', prompt: 'WAIT_FOR_INTERRUPT', model: 'gpt-5.4' });
    await sawSlowDelta;

    const newEvents = [];
    let sawInterrupted = 0;
    const newDone = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('codex replacement turn timed out')), 8000);
      const onEv = (ev) => {
        if (ev.type === 'turn_complete' && ev.interrupted) {
          sawInterrupted += 1;
          return;
        }
        newEvents.push(ev);
        if (ev.type === 'turn_complete') {
          clearTimeout(timer);
          engine.off('event', onEv);
          resolve();
        }
      };
      engine.on('event', onEv);
    });

    // Exact same tick: interrupt() + immediate start() while fake-codex delays interrupt reply 60ms
    // and injects STALE_TURN_DELTA + stale turn/completed 30ms after that!
    assert.equal(engine.interrupt(), true);
    engine.start({ agent: 'codex', prompt: 'AFTER_INTERRUPT_RACE', model: 'gpt-5.4' });

    await newDone;
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(sawInterrupted, 1, 'exactly one interrupted turn_complete');
    assert.equal(newEvents.filter((e) => e.type === 'turn_complete').length, 1, 'exactly one clean turn_complete');
    assert.equal(
      newEvents.some((e) => e.type === 'delta' && e.text.includes('STALE_TURN_DELTA')),
      false,
      'zero STALE_TURN_DELTA may leak from interrupted Codex turn',
    );
    assert.ok(
      newEvents.some((e) => e.type === 'delta' && e.text.includes('AFTER_INTERRUPT_RACE')),
      'replacement Codex turn must deliver AFTER_INTERRUPT_RACE',
    );
  }

  // Subcase 3: Codex same-tick start() + interrupt() + start() BEFORE initialize completes!
  {
    const engine = new RustStreamEngine({
      cwd,
      chatId: 'adv-race-codex-preinit',
      coreBinaryPath: CORE_BIN,
      requireRustCore: true,
      isolatedSidecar: true,
      binaryPaths: fakeBins,
      locateImpl: (agent) => ({ agent, path: fakeBins[agent] || null, checked: [] }),
      interactive: true,
      permissionMode: 'fullAccess',
    });
    t.after(() => engine.dispose());

    const collected = [];
    let interruptedCount = 0;
    const finished = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('pre-init codex race timed out')), 8000);
      const onEv = (ev) => {
        if (ev.type === 'turn_complete' && ev.interrupted) {
          interruptedCount += 1;
          return;
        }
        collected.push(ev);
        if (ev.type === 'turn_complete') {
          clearTimeout(timer);
          engine.off('event', onEv);
          resolve();
        }
      };
      engine.on('event', onEv);
    });

    // Fire start -> interrupt -> start all synchronously on the exact same tick before app-server init finishes!
    engine.start({ agent: 'codex', prompt: 'PREINIT_ABORTED_TURN', model: 'gpt-5.4' });
    assert.equal(engine.interrupt(), true);
    assert.equal(engine.interrupt(), false, 'double interrupt during pre-init race returns false');
    engine.start({ agent: 'codex', prompt: 'PREINIT_WINNER_TURN', model: 'gpt-5.4' });

    await finished;
    assert.equal(interruptedCount, 1);
    assert.equal(collected.filter((e) => e.type === 'turn_complete').length, 1);
    assert.ok(
      collected.some((e) => e.type === 'delta' && e.text.includes('PREINIT_WINNER_TURN')),
      `pre-init replacement turn must succeed; got ${JSON.stringify(collected)}`,
    );
    assert.equal(
      collected.some((e) => e.type === 'delta' && e.text.includes('PREINIT_ABORTED_TURN')),
      false,
      'aborted pre-init turn must never emit deltas',
    );
  }

  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 }));
});

// ===========================================================================
// 5. Late approval/question responses (API level + raw NDJSON to `clanker-core`)
// ===========================================================================

test('5a. RustStreamEngine rejects late respondToApproval and respondToQuestion after interrupt, duplicate, and completion', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-late-api-');
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const fakeBins = createFakeCliBins(binDir);

  const engine = new RustStreamEngine({
    cwd,
    chatId: 'adv-late-api',
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    binaryPaths: fakeBins,
    locateImpl: (agent) => ({ agent, path: fakeBins[agent] || null, checked: [] }),
    interactive: true,
    permissionMode: 'ask',
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  // Part 1: Interrupt while approval is pending -> late respondToApproval must return false.
  const sawApproval = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for approval_required')), 5000);
    const onEv = (ev) => {
      if (ev.type === 'approval_required') {
        clearTimeout(timer);
        engine.off('event', onEv);
        resolve(ev.actionId);
      }
    };
    engine.on('event', onEv);
  });
  engine.start({ agent: 'claude', prompt: 'APPROVAL_AND_QUESTION', model: 'claude-sonnet-5-5' });
  const interruptedActionId = await sawApproval;
  assert.equal(engine.interrupt(), true);
  assert.equal(engine.respondToApproval(interruptedActionId, true), false, 'late approval after interrupt must return false');
  assert.equal(engine.respondToQuestion('req-question', { 'Which format?': 'JSON' }), false, 'late question after interrupt must return false');

  // Part 2: Complete full interactive approval+question turn, checking duplicate & post-complete rejections.
  let dupApprovalResult = null;
  let capturedQuestionId = null;
  let capturedApprovalId = null;
  const onInteractive = (ev) => {
    if (ev.type === 'approval_required') {
      if (ev.actionId === 'req-allow-always') {
        capturedApprovalId = ev.actionId;
        assert.equal(engine.respondToApproval(ev.actionId, true, { always: true }), true);
        dupApprovalResult = engine.respondToApproval(ev.actionId, true, { always: true });
      } else {
        assert.equal(engine.respondToApproval(ev.actionId, false), true);
      }
    } else if (ev.type === 'question_required') {
      capturedQuestionId = ev.actionId;
      assert.equal(engine.respondToQuestion(ev.actionId, { 'Which format?': 'JSON' }), true);
    }
  };
  engine.on('event', onInteractive);
  const { events } = await runTurn(engine, {
    agent: 'claude',
    prompt: 'APPROVAL_AND_QUESTION',
    model: 'claude-sonnet-5-5',
  });
  engine.off('event', onInteractive);

  assert.equal(dupApprovalResult, false, 'duplicate respondToApproval for same actionId must return false');
  assert.ok(events.some((e) => e.type === 'delta' && e.text.includes('INTERACTIVE_OK:')));
  // Post-completion late calls must return false cleanly.
  assert.equal(engine.respondToApproval(capturedApprovalId, true), false, 'late approval after completion must return false');
  assert.equal(engine.respondToQuestion(capturedQuestionId, { 'Which format?': 'Markdown' }), false, 'late question after completion must return false');

  // Verify zero state corruption: subsequent normal turn succeeds cleanly.
  const follow = await runTurn(engine, { agent: 'claude', prompt: 'Healthy follow-up', model: 'claude-sonnet-5-5' });
  assert.ok(follow.events.some((e) => e.type === 'delta' && e.text.includes('Healthy follow-up')));
});

test('5b. Raw late respond_approval & respond_question NDJSON commands sent directly to live clanker-core reject cleanly', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-raw-late-');
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const fakeBins = createFakeCliBins(binDir);

  const proc = spawn(CORE_BIN, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const framer = new NdjsonByteFramer(MAX_FRAME_BYTES);
  const inbox = [];
  const waiters = [];

  proc.stdout.on('data', (chunk) => {
    framer.push(chunk, (line) => {
      const frame = JSON.parse(line);
      inbox.push(frame);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].pred(frame)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(frame);
        }
      }
    });
  });

  const send = (env) => proc.stdin.write(`${JSON.stringify(env)}\n`);
  const waitForFrame = (pred, label, timeoutMs = 6000) => {
    const existing = inbox.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for ${label}`));
      }, timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  t.after(() => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* gone */ }
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  // 1. Start interactive Claude turn and wait for approval_required.
  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-start-1',
    chatId: 'raw-chat',
    turnId: 'raw-t1',
    command: {
      type: 'start_turn',
      agent: 'claude',
      prompt: 'APPROVAL_AND_QUESTION',
      cwd,
      interactive: true,
      permissionMode: 'ask',
      binaryPath: fakeBins.claude,
    },
  });
  await waitForFrame((f) => f.kind === 'event' && f.event?.type === 'approval_required', 'approval_required');

  // 2. Interrupt the turn.
  send({ v: 1, kind: 'cmd', id: 'raw-stop', chatId: 'raw-chat', command: { type: 'stop_turn', mode: 'interrupt' } });
  const stopRes = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-stop', 'stop_turn res');
  assert.equal(stopRes.ok, true);

  // 3. Send RAW late respond_approval and respond_question directly to clanker-core!
  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-late-appr',
    chatId: 'raw-chat',
    command: { type: 'respond_approval', actionId: 'req-allow-always', approved: true },
  });
  const lateApprRes = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-late-appr', 'late approval res');
  assert.equal(lateApprRes.ok, false);
  assert.equal(lateApprRes.error?.code, 'APPROVAL_FAILED');

  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-late-q',
    chatId: 'raw-chat',
    command: { type: 'respond_question', actionId: 'req-question', answers: { 'Which format?': 'JSON' } },
  });
  const lateQRes = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-late-q', 'late question res');
  assert.equal(lateQRes.ok, false);
  assert.equal(lateQRes.error?.code, 'QUESTION_FAILED');

  // 4. Send respond_approval for nonexistent chatId -> clean rejection.
  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-ghost-appr',
    chatId: 'ghost-chat',
    command: { type: 'respond_approval', actionId: 'req-1', optionId: 'allow_once' },
  });
  const ghostRes = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-ghost-appr', 'ghost chat res');
  assert.equal(ghostRes.ok, false);
  assert.equal(ghostRes.error?.code, 'APPROVAL_FAILED');

  // 5. Confirm clanker-core is still healthy: complete a clean turn, then reject another late approval after completion.
  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-start-2',
    chatId: 'raw-chat',
    turnId: 'raw-t2',
    command: {
      type: 'start_turn',
      agent: 'claude',
      prompt: 'RAW_RECOVERY_OK',
      cwd,
      interactive: false,
      permissionMode: 'fullAccess',
      binaryPath: fakeBins.claude,
    },
  });
  await waitForFrame(
    (f) => f.kind === 'event' && f.turnId === 'raw-t2' && f.event?.type === 'turn_complete',
    'raw-t2 turn_complete',
  );
  assert.ok(
    inbox.some((f) => f.kind === 'event' && f.turnId === 'raw-t2' && f.event?.type === 'delta' && f.event.text.includes('RAW_RECOVERY_OK')),
    'follow-up raw turn must succeed after late responses',
  );

  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-post-complete-appr',
    chatId: 'raw-chat',
    command: { type: 'respond_approval', actionId: 'req-allow-always', approved: false },
  });
  const postRes = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-post-complete-appr', 'post-complete res');
  assert.equal(postRes.ok, false);
  assert.equal(postRes.error?.code, 'APPROVAL_FAILED');

  // 6. Also verify late approval/question rejection on Codex app-server after interrupt,
  //    followed by a healthy turn on the same Codex chat.
  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-codex-start-1',
    chatId: 'raw-codex-chat',
    turnId: 'raw-cx-1',
    command: {
      type: 'start_turn',
      agent: 'codex',
      prompt: 'APPROVAL_AND_QUESTION',
      cwd,
      interactive: true,
      permissionMode: 'ask',
      binaryPath: fakeBins.codex,
    },
  });
  const cxApprEv = await waitForFrame(
    (f) => f.kind === 'event' && f.chatId === 'raw-codex-chat' && f.event?.type === 'approval_required',
    'codex approval_required',
  );
  const cxActionId = cxApprEv.event.actionId;

  send({ v: 1, kind: 'cmd', id: 'raw-codex-stop', chatId: 'raw-codex-chat', command: { type: 'stop_turn', mode: 'interrupt' } });
  const cxStopRes = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-codex-stop', 'codex stop_turn res');
  assert.equal(cxStopRes.ok, true);

  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-codex-late-appr',
    chatId: 'raw-codex-chat',
    command: { type: 'respond_approval', actionId: cxActionId, approved: true },
  });
  const cxLateAppr = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-codex-late-appr', 'codex late approval');
  assert.equal(cxLateAppr.ok, false);
  assert.equal(cxLateAppr.error?.code, 'APPROVAL_FAILED');

  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-codex-late-q',
    chatId: 'raw-codex-chat',
    command: { type: 'respond_question', actionId: cxActionId, answers: { mode: 'Fast' } },
  });
  const cxLateQ = await waitForFrame((f) => f.kind === 'res' && f.id === 'raw-codex-late-q', 'codex late question');
  assert.equal(cxLateQ.ok, false);
  assert.equal(cxLateQ.error?.code, 'QUESTION_FAILED');

  send({
    v: 1,
    kind: 'cmd',
    id: 'raw-codex-start-2',
    chatId: 'raw-codex-chat',
    turnId: 'raw-cx-2',
    command: {
      type: 'start_turn',
      agent: 'codex',
      prompt: 'CODEX_AFTER_LATE_OK',
      cwd,
      interactive: true,
      permissionMode: 'fullAccess',
      binaryPath: fakeBins.codex,
    },
  });
  await waitForFrame(
    (f) => f.kind === 'event' && f.chatId === 'raw-codex-chat' && f.turnId === 'raw-cx-2' && f.event?.type === 'turn_complete',
    'raw-cx-2 turn_complete',
  );
  assert.ok(
    inbox.some((f) => f.kind === 'event' && f.turnId === 'raw-cx-2' && f.event?.type === 'delta' && f.event.text.includes('CODEX_AFTER_LATE_OK')),
    'follow-up Codex turn after late approval/question must succeed',
  );

  // Clean shutdown exits 0.
  send({ v: 1, kind: 'cmd', id: 'raw-shutdown', command: { type: 'shutdown', reason: 'test' } });
  const exitCode = await new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  assert.equal(exitCode, 0, 'clanker-core must shut down cleanly with exit code 0');
});

// ===========================================================================
// 6. Forced SIGKILL of clanker-core mid-turn (child + grandchild reap & Node fallback)
// ===========================================================================

test('6. Forced SIGKILL of clanker-core mid-turn reaps child+grandchild, emits one interrupted turn_complete+notice, zero duplicate dispatch, and falls back to Node', { skip: !CORE_BIN }, async (t) => {
  const root = makeTempDir('clanker-adv-sigkill-');
  const childPidFile = path.join(root, 'child.pid');
  const grandchildPidFile = path.join(root, 'grandchild.pid');
  const dispatchCountFile = path.join(root, 'dispatch.count');
  let childPid = null;
  let grandchildPid = null;

  const binPath = writeExecutableScript(
    root,
    'sigkill-claude',
    `'use strict';
const fs = require('node:fs');
const { spawn } = require('node:child_process');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { buf += c; });
process.stdin.on('end', () => {
  const count = fs.existsSync(${JSON.stringify(dispatchCountFile)})
    ? Number(fs.readFileSync(${JSON.stringify(dispatchCountFile)}, 'utf8').trim()) + 1
    : 1;
  fs.writeFileSync(${JSON.stringify(dispatchCountFile)}, String(count), 'utf8');
  const write = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  write({ type: 'system', subtype: 'init', session_id: 'sess-sigkill' });
  if (buf.includes('HOLD_WITH_TREE')) {
    fs.writeFileSync(${JSON.stringify(childPidFile)}, String(process.pid), 'utf8');
    spawn(process.execPath, [${JSON.stringify(GRANDCHILD_SLEEPER)}, ${JSON.stringify(grandchildPidFile)}], { stdio: 'ignore' });
    write({
      type: 'assistant',
      message: { id: 'm-hold', content: [{ type: 'tool_use', id: 't-hold', name: 'Bash', input: { command: 'hold' } }] },
    });
    setInterval(() => {}, 60000);
  } else {
    write({ type: 'assistant', message: { id: 'm-fb', content: [{ type: 'text', text: \`NODE_FALLBACK_OK:\${buf.trim()}\` }] } });
    write({ type: 'result', session_id: 'sess-sigkill' });
  }
});
`,
  );

  const engine = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-sigkill-chat',
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => ({ agent, path: agent === 'claude' ? binPath : null, checked: [] }),
    interactive: false,
    permissionMode: 'fullAccess',
  });
  t.after(() => {
    engine.dispose();
    for (const pid of [childPid, grandchildPid]) {
      if (pid && isPidAlive(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      }
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const crashEvents = [];
  const sawToolStart = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for tool_start')), 5000);
    const onEv = (ev) => {
      if (ev.type === 'tool_start') {
        clearTimeout(timer);
        engine.off('event', onEv);
        resolve();
      }
    };
    engine.on('event', onEv);
  });

  const sawCrashComplete = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for crash turn_complete')), 5000);
    const onEv = (ev) => {
      crashEvents.push(ev);
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', onEv);
        resolve(ev);
      }
    };
    engine.on('event', onEv);
  });

  engine.start({ agent: 'claude', prompt: 'HOLD_WITH_TREE', model: 'claude-sonnet-5-5' });
  await sawToolStart;

  childPid = await waitUntil(() => {
    if (!fs.existsSync(childPidFile)) return null;
    const n = Number(fs.readFileSync(childPidFile, 'utf8').trim());
    return Number.isInteger(n) && n > 1 ? n : null;
  }, { timeoutMs: 4000, label: 'child pid file' });

  grandchildPid = await waitUntil(() => {
    if (!fs.existsSync(grandchildPidFile)) return null;
    const n = Number(fs.readFileSync(grandchildPidFile, 'utf8').trim());
    return Number.isInteger(n) && n > 1 ? n : null;
  }, { timeoutMs: 4000, label: 'grandchild pid file' });

  const corePid = engine._corePid;
  assert.ok(corePid > 1, 'clanker-core PID must exist');
  assert.equal(isPidAlive(corePid), true, 'clanker-core alive before SIGKILL');
  assert.equal(isPidAlive(childPid), true, 'child alive before SIGKILL');
  assert.equal(isPidAlive(grandchildPid), true, 'grandchild alive before SIGKILL');

  // Force SIGKILL clanker-core mid-turn!
  process.kill(corePid, 'SIGKILL');

  const done = await sawCrashComplete;
  assert.equal(done.type, 'turn_complete');
  assert.equal(done.interrupted, true);
  assert.equal(crashEvents.filter((e) => e.type === 'turn_complete').length, 1, 'exactly one interrupted turn_complete');
  assert.equal(
    crashEvents.filter((e) => e.type === 'notice' && /clanker-core exited unexpectedly/i.test(e.text)).length,
    1,
    'exactly one crash notice',
  );

  // Zero orphans: core, child, AND grandchild MUST all be reaped.
  await waitUntil(() => !isPidAlive(corePid), { timeoutMs: 3000, label: 'clanker-core dead' });
  await waitUntil(() => !isPidAlive(childPid), { timeoutMs: 4000, label: 'child reaped after SIGKILL' });
  await waitUntil(() => !isPidAlive(grandchildPid), { timeoutMs: 4000, label: 'grandchild reaped after SIGKILL' });

  // Confirm zero automatic duplicate turn dispatch.
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(Number(fs.readFileSync(dispatchCountFile, 'utf8').trim()), 1, 'must NEVER auto-re-dispatch crashed turn');
  assert.equal(crashEvents.filter((e) => e.type === 'turn_complete').length, 1);

  // Next turn cleanly falls back to Node and succeeds!
  const nextTurn = await runTurn(engine, {
    agent: 'claude',
    prompt: 'AFTER_SIGKILL_RECOVERY',
    model: 'claude-sonnet-5-5',
  });
  assert.ok(nextTurn.events.some((e) => e.type === 'delta' && e.text.includes('NODE_FALLBACK_OK:AFTER_SIGKILL_RECOVERY')));
  assert.equal(nextTurn.events.at(-1).type, 'turn_complete');
  assert.equal(Boolean(nextTurn.events.at(-1).interrupted), false);
  assert.equal(Number(fs.readFileSync(dispatchCountFile, 'utf8').trim()), 2);
});

// ===========================================================================
// 7. Silent-fallback guard (`requireRustCore: true` & `CLANKER_TEST_ENGINE=rust`)
// ===========================================================================

test('7. Silent-fallback guard fails loudly on missing binary, corrupt handshake, and unadvertised provider', async (t) => {
  const root = makeTempDir('clanker-adv-guard-');
  t.after(() => {
    shutdownSharedCore();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  // 7a. Missing binary with requireRustCore: true -> MUST throw loudly.
  assert.throws(
    () => new RustStreamEngine({
      cwd: root,
      coreBinaryPath: path.join(root, 'does-not-exist-core'),
      requireRustCore: true,
    }),
    /Refusing silent fallback to Node/,
  );

  // 7b. Corrupt binary printing invalid JSON -> MUST throw loudly.
  const badJsonBin = writeExecutableScript(root, 'bad-json-core', `console.log('NOT_JSON{{{');`);
  assert.throws(
    () => new RustStreamEngine({ cwd: root, coreBinaryPath: badJsonBin, requireRustCore: true }),
    /Refusing silent fallback to Node/,
  );

  // 7c. Corrupt binary exiting non-zero -> MUST throw loudly.
  const crashVersionBin = writeExecutableScript(root, 'crash-version-core', `process.exit(1);`);
  assert.throws(
    () => new RustStreamEngine({ cwd: root, coreBinaryPath: crashVersionBin, requireRustCore: true }),
    /Refusing silent fallback to Node/,
  );

  // 7d. Wrong protocolVersion in handshake -> MUST throw loudly.
  const wrongVersionBin = writeExecutableScript(
    root,
    'wrong-proto-core',
    `console.log(JSON.stringify({ name: 'clanker-core', version: '9.9.9', protocolVersion: 99, providers: ['claude'] }));`,
  );
  assert.throws(
    () => new RustStreamEngine({ cwd: root, coreBinaryPath: wrongVersionBin, requireRustCore: true }),
    /protocolVersion=99.*Refusing silent fallback to Node/s,
  );

  // 7e. Handshake missing providers array -> MUST throw loudly.
  const noProvidersBin = writeExecutableScript(
    root,
    'no-providers-core',
    `console.log(JSON.stringify({ name: 'clanker-core', version: '0.4.0', protocolVersion: 1 }));`,
  );
  assert.throws(
    () => new RustStreamEngine({ cwd: root, coreBinaryPath: noProvidersBin, requireRustCore: true }),
    /missing providers array.*Refusing silent fallback to Node/s,
  );

  // 7f. Valid handshake advertising ONLY ["claude"] -> starting a "copilot" turn MUST throw, NEVER fall back to Node!
  const claudeOnlyBin = writeExecutableScript(
    root,
    'claude-only-core',
    `'use strict';
if (process.argv.includes('--version')) {
  console.log(JSON.stringify({ name: 'clanker-core', version: '0.4.0', protocolVersion: 1, providers: ['claude'], capabilities: {} }));
  process.exit(0);
}
process.stdin.resume();
`,
  );
  let nodeFallbackSpyCalled = false;
  const enginePartial = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-partial-providers',
    coreBinaryPath: claudeOnlyBin,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => {
      nodeFallbackSpyCalled = true;
      return { agent, path: null, checked: [] };
    },
  });
  t.after(() => enginePartial.dispose());

  assert.throws(
    () => enginePartial.start({ agent: 'copilot', prompt: 'Must fail loudly', model: 'gpt-4.1' }),
    /does not advertise provider "copilot".*Refusing silent fallback to Node/,
  );
  assert.equal(nodeFallbackSpyCalled, false, 'Node StreamEngine / locateImpl must NEVER be invoked on unadvertised provider');

  // 7g. CLANKER_TEST_ENGINE=rust via createDifferentialEngine MUST fail loudly when CLANKER_CORE_BIN is corrupt
  //     or omits an advertised provider!
  const prevEngine = process.env.CLANKER_TEST_ENGINE;
  const prevCoreBin = process.env.CLANKER_CORE_BIN;
  try {
    process.env.CLANKER_TEST_ENGINE = 'rust';
    process.env.CLANKER_CORE_BIN = badJsonBin;
    assert.throws(
      () => createDifferentialEngine({ cwd: root, binaryPaths: {} }),
      /Refusing silent fallback to Node/,
    );

    process.env.CLANKER_CORE_BIN = claudeOnlyBin;
    const diffPartial = createDifferentialEngine({ cwd: root, binaryPaths: {} });
    t.after(() => diffPartial.dispose());
    assert.throws(
      () => diffPartial.start({ agent: 'codex', prompt: 'Must fail loudly', model: 'gpt-5.4' }),
      /does not advertise provider "codex".*Refusing silent fallback to Node/,
    );
  } finally {
    if (prevEngine === undefined) delete process.env.CLANKER_TEST_ENGINE;
    else process.env.CLANKER_TEST_ENGINE = prevEngine;
    if (prevCoreBin === undefined) delete process.env.CLANKER_CORE_BIN;
    else process.env.CLANKER_CORE_BIN = prevCoreBin;
  }
});

// ===========================================================================
// 8. ACP Readiness (Node side): unknown optional event fields round-trip through RustStreamEngine
// ===========================================================================

test('8. ACP readiness: RustStreamEngine preserves ACP events + unknown forward-compatible fields without loss and rejects reserved host RPCs', async (t) => {
  const root = makeTempDir('clanker-adv-acp-node-');
  const dummyCli = writeExecutableScript(root, 'dummy-cli', `process.exit(0);`);

  // Synthetic sidecar emitting ACP v1 events with extra unknown forward-compatible fields
  // plus a v0.5 reserved capability request (`fs/read_text_file`).
  const mockCore = writeExecutableScript(
    root,
    'mock-acp-core',
    `'use strict';
const readline = require('node:readline');
if (process.argv.includes('--version')) {
  console.log(JSON.stringify({
    name: 'clanker-core',
    version: '0.4.0',
    protocolVersion: 1,
    providers: ['claude'],
    capabilities: { hostRpc: ['agy_trajectory_read'], acpEvents: true, acpClient: false },
  }));
  process.exit(0);
}
const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
let activeChatId = null;
let activeTurnId = null;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const frame = JSON.parse(line);
  if (frame.kind === 'cmd' && frame.command?.type === 'start_turn') {
    activeChatId = frame.chatId;
    activeTurnId = frame.turnId;
    if (frame.id) write({ v: 1, kind: 'res', id: frame.id, ok: true, result: { ok: true, pids: [], idleWarm: false } });
    // Send reserved v0.5 capability request first to verify host returns METHOD_NOT_IMPLEMENTED cleanly.
    write({ v: 1, kind: 'req', id: 'cap-reserved-1', chatId: activeChatId, turnId: activeTurnId, method: 'fs/read_text_file', params: { path: 'a.txt' } });
  } else if (frame.kind === 'res' && frame.id === 'cap-reserved-1') {
    // Emit ACP events carrying unknown optional fields + echo the capability rejection code.
    write({
      v: 1,
      kind: 'event',
      chatId: activeChatId,
      turnId: activeTurnId,
      event: {
        type: 'mode_change',
        modeId: 'architect',
        availableModes: [{ id: 'architect', name: 'Architect', customBadge: 'v0.5' }],
        acpProtocolRev: '1.0-draft',
        reservedRpcCode: frame.error?.code || null,
      },
    });
    write({
      v: 1,
      kind: 'event',
      chatId: activeChatId,
      turnId: activeTurnId,
      event: {
        type: 'plan',
        entries: [{ content: 'Run ACP check', priority: 'high', status: 'in_progress', owner: 'agent-x' }],
        planRevision: 7,
      },
    });
    write({
      v: 1,
      kind: 'event',
      chatId: activeChatId,
      turnId: activeTurnId,
      event: {
        type: 'available_commands',
        commands: [{ name: 'review', description: 'Review diff', scope: 'session' }],
        catalogVersion: 3,
      },
    });
    write({
      v: 1,
      kind: 'event',
      chatId: activeChatId,
      turnId: activeTurnId,
      event: {
        type: 'tool_start',
        toolId: 'acp-tool-1',
        name: 'Edit',
        title: 'Edit main.rs',
        kind: 'edit',
        status: 'in_progress',
        locations: [{ path: 'src/main.rs', line: 10, endLine: 20 }],
        acpRawInput: { nested: [1, 2, 3] },
      },
    });
    write({
      v: 1,
      kind: 'event',
      chatId: activeChatId,
      turnId: activeTurnId,
      event: {
        type: 'delta',
        text: 'ACP_FORWARD_COMPAT_OK',
        acpMeta: { chunkSeq: 42, tags: ['acp', 'forward'] },
      },
    });
    write({
      v: 1,
      kind: 'event',
      chatId: activeChatId,
      turnId: activeTurnId,
      event: {
        type: 'turn_complete',
        agent: 'claude',
        stopReason: 'end_turn',
        acpSessionMetrics: { latencyMs: 12, cached: true },
        _clankerState: { pids: [], idleWarm: false },
      },
    });
  } else if (frame.kind === 'cmd' && frame.command?.type === 'shutdown') {
    process.exit(0);
  }
});
`,
  );

  const engine = new RustStreamEngine({
    cwd: root,
    chatId: 'adv-acp-node',
    coreBinaryPath: mockCore,
    requireRustCore: true,
    isolatedSidecar: true,
    locateImpl: (agent) => ({ agent, path: dummyCli, checked: [] }),
    interactive: false,
    permissionMode: 'fullAccess',
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const { events } = await runTurn(engine, {
    agent: 'claude',
    prompt: 'acp-check',
    model: 'claude-sonnet-5-5',
  });

  const modeEv = events.find((e) => e.type === 'mode_change');
  assert.ok(modeEv, 'mode_change event must pass through RustStreamEngine');
  assert.equal(modeEv.acpProtocolRev, '1.0-draft');
  assert.equal(modeEv.availableModes[0].customBadge, 'v0.5');
  assert.equal(modeEv.reservedRpcCode, 'METHOD_NOT_IMPLEMENTED', 'reserved v0.5 host RPC must return METHOD_NOT_IMPLEMENTED');

  const planEv = events.find((e) => e.type === 'plan');
  assert.equal(planEv?.planRevision, 7);
  assert.equal(planEv?.entries[0].owner, 'agent-x');

  const cmdsEv = events.find((e) => e.type === 'available_commands');
  assert.equal(cmdsEv?.catalogVersion, 3);
  assert.equal(cmdsEv?.commands[0].scope, 'session');

  const toolEv = events.find((e) => e.type === 'tool_start');
  assert.equal(toolEv?.kind, 'edit');
  assert.equal(toolEv?.locations[0].endLine, 20);
  assert.deepEqual(toolEv?.acpRawInput, { nested: [1, 2, 3] });

  const deltaEv = events.find((e) => e.type === 'delta');
  assert.equal(deltaEv?.text, 'ACP_FORWARD_COMPAT_OK');
  assert.deepEqual(deltaEv?.acpMeta, { chunkSeq: 42, tags: ['acp', 'forward'] });

  const doneEv = events.find((e) => e.type === 'turn_complete');
  assert.equal(doneEv?.stopReason, 'end_turn');
  assert.deepEqual(doneEv?.acpSessionMetrics, { latencyMs: 12, cached: true });
  assert.equal('_clankerState' in doneEv, false, 'internal _clankerState must be stripped');
});
