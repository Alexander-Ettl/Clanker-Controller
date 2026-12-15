'use strict';

// Scripted fake GitHub Copilot CLI speaking `--output-format json --stream off` NDJSON.

const path = require('node:path');
const { spawn } = require('node:child_process');

function main() {
  const args = process.argv.slice(2);
  const pIdx = args.indexOf('-p');
  const prompt = pIdx >= 0 ? String(args[pIdx + 1] || '') : '';
  const writeLine = (obj: unknown) => process.stdout.write(`${JSON.stringify(obj)}\n`);

  if (prompt.includes('SIGNED_OUT')) {
    process.stderr.write('Error: No authentication information found.\n');
    process.stderr.write('Run `copilot login` to authenticate.\n');
    writeLine({ type: 'result', exitCode: 1 });
    process.exit(1);
  }

  if (prompt.includes('STDERR_FAIL_ONLY')) {
    process.stderr.write('Copilot crashed: unexpected transport error\n', () => process.exit(2));
    return;
  }

  const gcMatch = /SPAWN_GRANDCHILD:(\S+)/.exec(prompt);
  if (gcMatch) {
    const sleeper = path.join(__dirname, 'grandchild-sleeper.ts');
    spawn(process.execPath, [sleeper, gcMatch[1]], { stdio: 'ignore' });
    writeLine({ type: 'session.start', data: { sessionId: 'copilot-fake-session-0001' } });
    writeLine({
      type: 'tool.execution_start',
      data: { toolCallId: 'cop-gc-1', toolName: 'bash', arguments: { command: 'sleep-forever' } },
    });
    setInterval(() => {}, 60000);
    return;
  }

  writeLine({ type: 'session.start', data: { sessionId: 'copilot-fake-session-0001' } });
  writeLine({ type: 'assistant.reasoning', data: { content: 'Inspecting project files.' } });
  writeLine({
    type: 'tool.execution_start',
    data: {
      toolCallId: 'cop-call-1',
      toolName: 'view',
      toolTitle: 'Viewing file',
      arguments: { path: path.join(process.cwd(), 'hello.txt') },
    },
  });
  writeLine({
    type: 'tool.execution_partial_result',
    data: { toolCallId: 'cop-call-1', partialOutput: 'reading line 1\n', sequence: 1 },
  });
  writeLine({
    type: 'tool.execution_complete',
    data: {
      toolCallId: 'cop-call-1',
      toolName: 'view',
      success: true,
      result: { content: 'hello from workspace' },
    },
  });
  writeLine({ type: 'session.usage_info', data: { currentTokens: 1450, tokenLimit: 128000 } });
  writeLine({
    type: 'assistant.usage',
    id: 'usage-1',
    data: { inputTokens: 1200, outputTokens: 250, cacheReadTokens: 300, cacheWriteTokens: 0 },
  });
  writeLine({ type: 'assistant.message', data: { content: `Copilot reply: ${prompt.trim()}` } });
  writeLine({ type: 'result', exitCode: 0 });
}

main();
