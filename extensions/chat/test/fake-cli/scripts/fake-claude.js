'use strict';

// Scripted fake Claude Code CLI speaking Claude's stream-json NDJSON protocol.

const readline = require('node:readline');
const path = require('node:path');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const isStreamInput = args.includes('--input-format') && args[args.indexOf('--input-format') + 1] === 'stream-json';
const sessionId = 'claude-fake-session-0001';
const writeLine = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

const pendingControls = new Map();
let handledPrompt = false;

function spawnGrandchild(pidFile) {
  const sleeper = path.join(__dirname, 'grandchild-sleeper.js');
  const child = spawn(process.execPath, [sleeper, pidFile], { stdio: 'ignore' });
  return child;
}

function handlePrompt(prompt) {
  if (handledPrompt) return;
  handledPrompt = true;

  if (prompt.includes('STDERR_FAIL_ONLY')) {
    process.stderr.write('WARNING: transient notice\n');
    process.stderr.write('Fatal Claude startup failure: invalid session state\n', () => process.exit(2));
    return;
  }

  if (prompt.includes('SIGNED_OUT')) {
    process.stderr.write('Error: No authentication information found.\n', () => process.exit(1));
    return;
  }

  writeLine({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    slash_commands: ['help', 'compact'],
    plugins: [{ name: 'example-skill', status: 'loaded' }],
    mcp_servers: [],
  });

  if (prompt.includes('NOISY_STDERR')) {
    process.stderr.write('debug: internal telemetry line 1\ndebug: internal telemetry line 2\n', () => {
      // Allow stderr pipe data to be written before finishing stdout stream.
      setTimeout(() => emitDefaultTurn(prompt), 10);
    });
    return;
  }

  const gcMatch = /SPAWN_GRANDCHILD:(\S+)/.exec(prompt);
  if (gcMatch) {
    spawnGrandchild(gcMatch[1]);
    writeLine({
      type: 'assistant',
      message: {
        id: 'msg-gc-1',
        content: [{ type: 'tool_use', id: 'tool-gc-1', name: 'Bash', input: { command: 'long-running-job' } }],
      },
    });
    // Wait until killed by interrupt() / killTree.
    setInterval(() => {}, 60000);
    return;
  }

  if (prompt.includes('APPROVAL_AND_QUESTION')) {
    // 1. Ask for approval on Write (allow always)
    writeLine({
      type: 'control_request',
      request_id: 'req-allow-always',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Write',
        display_name: 'Write',
        description: 'Write notes.txt',
        input: { file_path: path.join(process.cwd(), 'notes.txt'), content: 'hello' },
        permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }],
      },
    });
    pendingControls.set('req-allow-always', (resp1) => {
      // 2. Ask for approval on Bash (deny)
      writeLine({
        type: 'control_request',
        request_id: 'req-deny-bash',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          description: 'Remove file',
          input: { command: 'rm notes.txt' },
        },
      });
      pendingControls.set('req-deny-bash', (resp2) => {
        // 3. Ask a user question
        writeLine({
          type: 'control_request',
          request_id: 'req-question',
          request: {
            subtype: 'can_use_tool',
            tool_name: 'AskUserQuestion',
            input: {
              questions: [
                {
                  question: 'Which format?',
                  options: [{ label: 'JSON' }, { label: 'Markdown' }],
                },
              ],
            },
          },
        });
        pendingControls.set('req-question', (resp3) => {
          const summary = JSON.stringify({
            allowAlways: resp1.behavior === 'allow' && Array.isArray(resp1.updatedPermissions) && resp1.updatedPermissions.length === 1,
            deniedBash: resp2.behavior === 'deny',
            answer: resp3.updatedInput?.answers?.['Which format?'] || null,
          });
          writeLine({
            type: 'assistant',
            message: {
              id: 'msg-approve-done',
              content: [{ type: 'text', text: `INTERACTIVE_OK:${summary}` }],
              usage: { input_tokens: 120, cache_read_input_tokens: 30, cache_creation_input_tokens: 0, output_tokens: 15 },
            },
          });
          writeLine({
            type: 'result',
            session_id: sessionId,
            total_cost_usd: 0.0025,
            usage: { input_tokens: 120, cache_read_input_tokens: 30, cache_creation_input_tokens: 0, output_tokens: 15 },
            modelUsage: { 'claude-sonnet-5-5': { contextWindow: 200000, inputTokens: 120, outputTokens: 15 } },
          });
        });
      });
    });
    return;
  }

  emitDefaultTurn(prompt);
}

function emitDefaultTurn(prompt) {
  // Default streaming turn: thinking + reaction MCP + bash tool + text + usage + result.
  writeLine({
    type: 'assistant',
    message: {
      id: 'msg-1',
      content: [
        { type: 'thinking', thinking: 'Checking the workspace.' },
        { type: 'tool_use', id: 'react-1', name: 'mcp__clanker-reaction__react', input: { emoji: '👍' } },
        { type: 'tool_use', id: 'tool-bash-1', name: 'Bash', input: { command: 'echo hi' } },
      ],
      usage: { input_tokens: 100, cache_read_input_tokens: 200, cache_creation_input_tokens: 50, output_tokens: 20 },
    },
  });
  writeLine({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: 'react-1', content: 'reacted' },
        { type: 'tool_result', tool_use_id: 'tool-bash-1', content: 'hi\n', is_error: false },
      ],
    },
  });
  writeLine({
    type: 'assistant',
    message: {
      id: 'msg-2',
      content: [{ type: 'text', text: `Claude reply (pid=${process.pid}): ${prompt.trim()}` }],
      usage: { input_tokens: 360, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 12 },
    },
  });
  writeLine({
    type: 'result',
    session_id: sessionId,
    total_cost_usd: 0.0042,
    usage: { input_tokens: 460, cache_read_input_tokens: 200, cache_creation_input_tokens: 50, output_tokens: 32 },
    modelUsage: { 'claude-sonnet-5-5': { contextWindow: 200000, inputTokens: 460, outputTokens: 32 } },
  });
}

if (isStreamInput) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'user') {
      handlePrompt(String(msg.message?.content || ''));
    } else if (msg.type === 'control_response') {
      const reqId = msg.response?.request_id;
      const handler = pendingControls.get(reqId);
      if (handler) {
        pendingControls.delete(reqId);
        handler(msg.response?.response || {});
      }
    }
  });
  rl.on('close', () => process.exit(0));
} else {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { buf += chunk; });
  process.stdin.on('end', () => {
    handlePrompt(buf);
  });
}
