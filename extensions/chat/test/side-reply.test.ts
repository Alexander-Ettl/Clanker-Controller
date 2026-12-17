'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  looksLikeSideQuestion,
  classifyMidTurnMode,
  buildSideQuestionPrompt,
  normalizeCtrlEnterBehavior,
} = require('../lib/side-reply.ts') as {
  looksLikeSideQuestion: (prompt: string) => boolean;
  classifyMidTurnMode: (input: { agent?: string | null; prompt: string; hasRunningTool?: boolean }) => 'side_question' | 'steer';
  buildSideQuestionPrompt: (input: {
    question: string;
    recentMessages?: Array<{ role: string; text?: string }>;
    runningTools?: Array<{ toolId?: string; name?: string; command?: string; startedAt?: number; outputTail?: string }>;
    activePrompt?: string;
    now?: number;
  }) => string;
  normalizeCtrlEnterBehavior: (value: unknown) => 'steer' | 'interrupt';
};

test('looksLikeSideQuestion detects natural mid-turn check-ins and questions', () => {
  assert.equal(looksLikeSideQuestion('Hey, is this prompt fine that it has been running for 10 minutes?'), true);
  assert.equal(looksLikeSideQuestion('what is it building right now'), true);
  assert.equal(looksLikeSideQuestion('btw did you touch package.json'), true);
  assert.equal(looksLikeSideQuestion('Also update the README after tests pass.'), false);
  assert.equal(looksLikeSideQuestion(''), false);
});

test('classifyMidTurnMode picks side_question for blocked tool questions and steer for instructions', () => {
  assert.equal(
    classifyMidTurnMode({ agent: 'claude', prompt: 'Is this build still okay?', hasRunningTool: true }),
    'side_question',
  );
  assert.equal(
    classifyMidTurnMode({ agent: 'claude', prompt: 'Also check tests/foo.ts next.', hasRunningTool: true }),
    'steer',
  );
  assert.equal(
    classifyMidTurnMode({ agent: 'codex', prompt: 'Also add a regression test.', hasRunningTool: false }),
    'steer',
  );
  assert.equal(
    classifyMidTurnMode({ agent: 'codex', prompt: 'Is it normal that cargo test takes 10 min?', hasRunningTool: true }),
    'side_question',
  );
  assert.equal(
    classifyMidTurnMode({ agent: 'gemini', prompt: 'Also update docs.', hasRunningTool: false }),
    'side_question',
  );
});

test('buildSideQuestionPrompt includes live running command, elapsed time, output tail, and read-only guard', () => {
  const now = 1_700_000_600_000;
  const prompt = buildSideQuestionPrompt({
    question: 'Hey, is it fine that this has been running for 10 minutes?',
    recentMessages: [
      { role: 'user', text: 'Run the full release build' },
      { role: 'assistant', text: 'Starting the release build now.' },
    ],
    runningTools: [
      {
        toolId: 't-1',
        name: 'Bash',
        command: 'cargo build --release --workspace',
        startedAt: now - 600_000,
        outputTail: 'Compiling clankerd v0.6.2...',
      },
    ],
    now,
  });
  assert.match(prompt, /READ-ONLY — MAIN TURN IS STILL RUNNING/);
  assert.match(prompt, /Do NOT edit files, do NOT run shell commands/);
  assert.match(prompt, /cargo build --release --workspace/);
  assert.match(prompt, /running for 10m/);
  assert.match(prompt, /Compiling clankerd v0\.6\.2/);
  assert.match(prompt, /Hey, is it fine that this has been running for 10 minutes\?/);
});

test('normalizeCtrlEnterBehavior defaults to steer and accepts interrupt', () => {
  assert.equal(normalizeCtrlEnterBehavior(undefined), 'steer');
  assert.equal(normalizeCtrlEnterBehavior('steer'), 'steer');
  assert.equal(normalizeCtrlEnterBehavior('interrupt'), 'interrupt');
  assert.equal(normalizeCtrlEnterBehavior('bogus'), 'steer');
});
