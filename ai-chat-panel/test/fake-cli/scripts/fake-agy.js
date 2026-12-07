'use strict';

// Scripted fake Antigravity (`agy`) CLI speaking `--input-format stream-json --output-format stream-json`.
// Supports warm process reuse across turns, hidden `ask_question` steps, grandchild spawning,
// stderr diagnostics, and quota exit handling.

const readline = require('node:readline');
const path = require('node:path');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const convArgIdx = args.indexOf('--conversation');
const convId = convArgIdx >= 0 && args[convArgIdx + 1] ? args[convArgIdx + 1] : '00000000-0000-4000-8000-000000000042';
const writeLine = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

let turn = 0;
let initialized = false;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const prompt = String(msg?.message?.content || '');
  turn += 1;

  if (prompt.includes('STDERR_FAIL_ONLY')) {
    process.stderr.write('agy fatal error: unexpected CLI failure\n', () => process.exit(2));
    return;
  }

  if (!initialized) {
    initialized = true;
    writeLine({ event: 'init', conversation_id: convId });
  }

  const gcMatch = /SPAWN_GRANDCHILD:(\S+)/.exec(prompt);
  if (gcMatch) {
    const sleeper = path.join(__dirname, 'grandchild-sleeper.js');
    spawn(process.execPath, [sleeper, gcMatch[1]], { stdio: 'ignore' });
    writeLine({
      event: 'step_update',
      step_update: {
        conversation_id: convId,
        step_index: turn * 10,
        step_type: 'tool',
        tool_name: 'run_command',
        state: 'ACTIVE',
        tool_info: { parameters: { CommandLine: 'sleep-forever' } },
      },
    });
    return;
  }

  if (prompt.includes('HIDDEN_QUESTION')) {
    writeLine({
      event: 'step_update',
      step_update: {
        conversation_id: convId,
        step_index: 4,
        step_type: 'unknown',
        state: 'DONE',
      },
    });
    return;
  }

  if (prompt.includes('TRIGGER_QUOTA_EXIT')) {
    writeLine({
      event: 'step_update',
      step_update: {
        conversation_id: convId,
        step_index: turn * 10 + 1,
        step_type: 'text',
        state: 'DONE',
        text_delta: 'Partial Gemini work.',
      },
    });
    process.stderr.write('RESOURCE_EXHAUSTED: Individual quota reached. Resets in 15m0s.\n', () => process.exit(1));
    return;
  }

  if (prompt.includes('NOISY_STDERR')) {
    process.stderr.write('I0001 agy diagnostic noise\n');
  }

  const toolStep = turn * 10;
  writeLine({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: toolStep,
      step_type: 'tool',
      tool_name: 'read_file',
      state: 'ACTIVE',
      tool_info: { parameters: { Path: path.join(process.cwd(), 'hello.txt') } },
    },
  });
  writeLine({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: toolStep,
      step_type: 'tool',
      tool_name: 'read_file',
      state: 'DONE',
    },
  });
  writeLine({
    event: 'step_update',
    step_update: {
      conversation_id: convId,
      step_index: toolStep + 1,
      step_type: 'text',
      state: 'DONE',
      text_delta: `Gemini reply (pid=${process.pid}, turn=${turn}): ${prompt.trim()}`,
    },
  });
  writeLine({
    event: 'result',
    result: {
      status: 'SUCCESS',
      response: '',
      usage: { input_tokens: 500, cache_read_tokens: 1000, output_tokens: 40, thinking_tokens: 10 },
    },
  });
});

rl.on('close', () => process.exit(0));
