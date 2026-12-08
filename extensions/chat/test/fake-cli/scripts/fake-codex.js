'use strict';

// Scripted fake Codex `app-server --stdio` JSONL server for real-process differential tests.

const readline = require('node:readline');
const path = require('node:path');
const { spawn } = require('node:child_process');

const writeLine = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

let threadSeq = 0;
let turnSeq = 0;
let activeThreadId = null;
let lastTurnId = null;
const pendingServerReqs = new Map();
let nextServerReqId = 500;

function serverRequest(method, params) {
  const id = nextServerReqId++;
  return new Promise((resolve, reject) => {
    pendingServerReqs.set(String(id), { resolve, reject });
    writeLine({ id, method, params });
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  // Client response to one of our server->client requests.
  if ('id' in msg && !msg.method) {
    const entry = pendingServerReqs.get(String(msg.id));
    if (entry) {
      pendingServerReqs.delete(String(msg.id));
      if (msg.error) entry.reject(new Error(msg.error.message || 'rejected'));
      else entry.resolve(msg.result);
    }
    return;
  }

  if (msg.method === 'initialize') {
    writeLine({ id: msg.id, result: { userAgent: 'fake-codex-app-server/0.174.0' } });
    return;
  }
  if (msg.method === 'initialized') return;

  if (msg.method === 'thread/start') {
    activeThreadId = `codex-thread-${++threadSeq}`;
    writeLine({ id: msg.id, result: { thread: { id: activeThreadId } } });
    return;
  }

  if (msg.method === 'thread/resume') {
    activeThreadId = msg.params?.threadId || `codex-thread-${++threadSeq}`;
    writeLine({ id: msg.id, result: { thread: { id: activeThreadId } } });
    return;
  }

  if (msg.method === 'turn/interrupt') {
    // Deliberately delay 60ms to test the interrupt barrier on a real stdio pipe.
    const reqId = msg.id;
    const interruptedTurnId = msg.params?.turnId || lastTurnId;
    setTimeout(() => {
      writeLine({ id: reqId, result: {} });
      // Schedule a late stale completion from the interrupted turn shortly after!
      setTimeout(() => {
        if (activeThreadId && interruptedTurnId) {
          writeLine({
            method: 'item/agentMessage/delta',
            params: { threadId: activeThreadId, turnId: interruptedTurnId, delta: 'STALE_TURN_DELTA' },
          });
          writeLine({
            method: 'turn/completed',
            params: { threadId: activeThreadId, turn: { id: interruptedTurnId, status: 'completed' } },
          });
        }
      }, 30);
    }, 60);
    return;
  }

  if (msg.method === 'turn/start') {
    const threadId = msg.params?.threadId || activeThreadId || 'codex-thread-1';
    const turnId = `codex-turn-${++turnSeq}`;
    lastTurnId = turnId;
    const prompt = String(msg.params?.input?.[0]?.text || '');

    if (prompt.includes('CRASH_STDERR')) {
      process.stderr.write('Codex fatal launch error: simulated crash\n', () => process.exit(2));
      return;
    }

    writeLine({ id: msg.id, result: { turn: { id: turnId } } });
    writeLine({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });

    const gcMatch = /SPAWN_GRANDCHILD:(\S+)/.exec(prompt);
    if (gcMatch) {
      const sleeper = path.join(__dirname, 'grandchild-sleeper.js');
      spawn(process.execPath, [sleeper, gcMatch[1]], { stdio: 'ignore' });
      writeLine({
        method: 'item/started',
        params: { threadId, turnId, item: { type: 'commandExecution', id: 'codex-gc-1', command: 'sleep-forever' } },
      });
      return;
    }

    if (prompt.includes('WAIT_FOR_INTERRUPT')) {
      writeLine({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'Working on slow turn...' } });
      return;
    }

    if (prompt.includes('APPROVAL_AND_QUESTION')) {
      void (async () => {
        const res1 = await serverRequest('item/commandExecution/requestApproval', {
          threadId,
          turnId,
          command: 'npm test',
          reason: 'Run unit tests',
        });
        const res2 = await serverRequest('item/fileChange/requestApproval', {
          threadId,
          turnId,
          reason: 'Modify README.md',
          grantRoot: 'README.md',
        });
        const res3 = await serverRequest('item/tool/requestUserInput', {
          threadId,
          turnId,
          questions: [
            {
              id: 'mode',
              header: 'Mode',
              question: 'Pick a mode',
              options: [{ label: 'Fast' }, { label: 'Thorough' }],
            },
          ],
        });
        const summary = JSON.stringify({
          cmdDecision: res1?.decision,
          fileDecision: res2?.decision,
          modeAnswer: res3?.answers?.mode?.answers || [],
        });
        writeLine({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: `CODEX_INTERACTIVE_OK:${summary}` } });
        writeLine({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
      })();
      return;
    }

    // Standard streaming turn (with small delay when testing after interrupt so late retired events arrive first).
    const delayMs = prompt.includes('AFTER_INTERRUPT') ? 80 : 5;
    setTimeout(() => {
      writeLine({ method: 'item/reasoning/summaryTextDelta', params: { threadId, turnId, delta: 'Planning Codex step.' } });
      writeLine({
        method: 'item/started',
        params: { threadId, turnId, item: { type: 'commandExecution', id: `cmd-${turnSeq}`, command: 'echo ok' } },
      });
      writeLine({
        method: 'item/commandExecution/outputDelta',
        params: { threadId, turnId, itemId: `cmd-${turnSeq}`, delta: 'ok\n' },
      });
      writeLine({
        method: 'item/completed',
        params: { threadId, turnId, item: { type: 'commandExecution', id: `cmd-${turnSeq}`, command: 'echo ok', aggregatedOutput: 'ok\n', exitCode: 0 } },
      });
      writeLine({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId,
          turnId,
          tokenUsage: {
            modelContextWindow: 200000,
            total: { inputTokens: 1000 * turnSeq, cachedInputTokens: 200 * turnSeq, cacheWriteInputTokens: 0, outputTokens: 50 * turnSeq, totalTokens: 1050 * turnSeq },
            last: { inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 50, totalTokens: 1050 },
          },
        },
      });
      writeLine({
        method: 'item/agentMessage/delta',
        params: { threadId, turnId, delta: `Codex reply (pid=${process.pid}, turn=${turnSeq}): ${prompt.trim()}` },
      });
      writeLine({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    }, delayMs);
  }
});

rl.on('close', () => process.exit(0));
