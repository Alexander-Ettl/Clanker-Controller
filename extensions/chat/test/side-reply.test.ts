'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  INTERRUPT_DIRECTIVE,
  classifyInterruptStream,
  looksLikeSideQuestion,
  classifyMidTurnMode,
  buildNativeSideQuestionPrompt,
  buildSideQuestionPrompt,
  normalizeCtrlEnterBehavior,
  shouldBranch,
  buildBranchPrefix,
  branchExcerpt,
} = require('../lib/side-reply.ts') as {
  INTERRUPT_DIRECTIVE: string;
  classifyInterruptStream: (raw: string) => 'pending' | 'interrupt' | 'reply';
  shouldBranch: (running: { agent?: string | null; model?: string | null } | null, requested: { agent?: string | null; model?: string | null } | null) => boolean;
  buildBranchPrefix: (parentLabel: string) => string;
  branchExcerpt: (text: string, maxChars?: number) => string;
  looksLikeSideQuestion: (prompt: string) => boolean;
  classifyMidTurnMode: (input: { agent?: string | null; prompt: string; hasRunningTool?: boolean }) => 'side_question' | 'steer';
  buildNativeSideQuestionPrompt: (question: string) => string;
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

test('buildSideQuestionPrompt includes live running command, elapsed time, output tail, and interrupt escalation authority', () => {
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
  assert.match(prompt, /MID-TURN MESSAGE WHILE MAIN TASK IS STILL RUNNING/);
  assert.match(prompt, /\[\[CLANKER_INTERRUPT\]\]/);
  assert.match(prompt, /NEVER say you have to wait for the other agent/);
  assert.match(prompt, /do NOT edit files or run tools/);
  assert.match(prompt, /cargo build --release --workspace/);
  assert.match(prompt, /running for 10m/);
  assert.match(prompt, /Compiling clankerd v0\.6\.2/);
  assert.match(prompt, /Hey, is it fine that this has been running for 10 minutes\?/);
});

test('buildNativeSideQuestionPrompt grants interrupt escalation authority while keeping questions undisturbed', () => {
  const wrapped = buildNativeSideQuestionPrompt('Change the slide colors to dark navy.');
  assert.match(wrapped, /\[\[CLANKER_INTERRUPT\]\]/);
  assert.match(wrapped, /without interrupting/);
  assert.match(wrapped, /Change the slide colors to dark navy\./);
});

test('classifyInterruptStream buffers partial prefixes, detects exact directive, and releases normal replies immediately', () => {
  assert.equal(classifyInterruptStream(''), 'pending');
  assert.equal(classifyInterruptStream('   '), 'pending');
  assert.equal(classifyInterruptStream('['), 'pending');
  assert.equal(classifyInterruptStream('[[CLANKER_'), 'pending');
  assert.equal(classifyInterruptStream('  `[[CLANKER_INT'), 'pending');
  assert.equal(classifyInterruptStream(INTERRUPT_DIRECTIVE), 'interrupt');
  assert.equal(classifyInterruptStream('  [[clanker_interrupt]]\n'), 'interrupt');
  assert.equal(classifyInterruptStream('```text\n[[CLANKER_INTERRUPT]]\n```'), 'interrupt');
  assert.equal(classifyInterruptStream('Yes, it is still compiling.'), 'reply');
  assert.equal(classifyInterruptStream('[' + 'note]'), 'reply');
});

test('normalizeCtrlEnterBehavior defaults to steer and accepts interrupt', () => {
  assert.equal(normalizeCtrlEnterBehavior(undefined), 'steer');
  assert.equal(normalizeCtrlEnterBehavior('steer'), 'steer');
  assert.equal(normalizeCtrlEnterBehavior('interrupt'), 'interrupt');
  assert.equal(normalizeCtrlEnterBehavior('bogus'), 'steer');
});

test('shouldBranch splits off only for a different model, not a different effort', () => {
  const gemini = { agent: 'gemini', model: 'gemini-helium-high' };
  assert.equal(shouldBranch(gemini, { agent: 'codex', model: 'gpt-6.3-astra' }), true, 'another provider branches');
  assert.equal(shouldBranch({ agent: 'claude', model: 'claude-opus-5-5' }, { agent: 'claude', model: 'claude-sonnet-5-5' }), true, 'another model of the same provider branches');
  assert.equal(shouldBranch(gemini, { agent: 'gemini', model: 'gemini-helium-low' }), false, 'an effort-only change steers the running turn');
  assert.equal(shouldBranch(gemini, gemini), false);
  assert.equal(shouldBranch(null, gemini), false, 'no running model: nothing to branch from');
  assert.equal(shouldBranch(gemini, null), false, 'auto or unknown pick steers');
});

test('buildBranchPrefix names the running agent and keeps the branch read-only', () => {
  const prefix = buildBranchPrefix('Gemini Helium High');
  assert.match(prefix, /Gemini Helium High is still working/);
  assert.match(prefix, /Do NOT edit files/);
  assert.doesNotMatch(prefix, /implementation plan/, 'not the plan-mode template');
  assert.match(buildBranchPrefix(''), /^PARALLEL BRANCH \(read-only\): Another agent/);
});

test('branchExcerpt flattens markdown into a short preview', () => {
  assert.equal(branchExcerpt('## Status\n\n**Tests pass.** See [the log](out/log.txt).\n```\nnpm test\n```\nDone.'), 'Status Tests pass. See the log. Done.');
  assert.equal(branchExcerpt('x'.repeat(300), 20).length, 20);
});
