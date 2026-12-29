'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  INTERRUPT_DIRECTIVE,
  classifyInterruptStream,
  shouldInterruptImmediately,
  isCommandRecoveryIntent,
  buildEscalationPromptPrefix,
  buildEscalationPromptSuffix,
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
  shouldInterruptImmediately: (input: { prompt: string; sideExchanges?: Array<{ prompt: string; answer?: string; status?: string }> }) => { interrupt: boolean; reason?: 'direct_stop' | 'confirmed_offer' };
  isCommandRecoveryIntent: (input: { userMessage: string; sideExchanges?: Array<{ prompt: string; answer?: string; status?: string }>; runningTools?: Array<{ toolId?: string; name?: string; command?: string; startedAt?: number; outputTail?: string }> }) => boolean;
  buildEscalationPromptPrefix: (input: { userMessage: string; sideExchanges?: Array<{ prompt: string; answer?: string; status?: string }>; runningTools?: Array<{ toolId?: string; name?: string; command?: string; startedAt?: number; outputTail?: string }>; activePrompt?: string; now?: number }) => string;
  buildEscalationPromptSuffix: (input: { userMessage: string; sideExchanges?: Array<{ prompt: string; answer?: string; status?: string }>; runningTools?: Array<{ toolId?: string; name?: string; command?: string; startedAt?: number; outputTail?: string }>; now?: number }) => string;
  shouldBranch: (running: { agent?: string | null; model?: string | null } | null, requested: { agent?: string | null; model?: string | null } | null) => boolean;
  buildBranchPrefix: (parentLabel: string) => string;
  branchExcerpt: (text: string, maxChars?: number) => string;
  looksLikeSideQuestion: (prompt: string) => boolean;
  classifyMidTurnMode: (input: { agent?: string | null; prompt: string; hasRunningTool?: boolean }) => 'side_question' | 'steer';
  buildNativeSideQuestionPrompt: (question: string, sideExchanges?: Array<{ prompt: string; answer?: string; status?: string }>) => string;
  buildSideQuestionPrompt: (input: {
    question: string;
    recentMessages?: Array<{ role: string; text?: string }>;
    sideExchanges?: Array<{ prompt: string; answer?: string; status?: string }>;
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

test('shouldInterruptImmediately honors direct stop commands and confirmations of prior interrupt offers', () => {
  const hungOffer = [{
    prompt: 'you good?',
    status: 'done',
    answer: 'Not quite — the active turn looks stuck on a search command for 14 minutes. Say the word (or hit stop) if you want me to interrupt and resume cleanly.',
  }];

  // Confirming the offer with "yea" / "yes" / "do it" interrupts immediately with zero second-guessing!
  for (const reply of ['yea', 'yeah', 'yes', 'yep', 'do it', 'go ahead', 'yes please', 'yea, stop it']) {
    assert.deepEqual(
      shouldInterruptImmediately({ prompt: reply, sideExchanges: hungOffer }),
      { interrupt: true, reason: 'confirmed_offer' },
      reply,
    );
  }

  // Without an interrupt offer, a casual "yea" does NOT falsely interrupt.
  assert.equal(shouldInterruptImmediately({ prompt: 'yea', sideExchanges: [{ prompt: 'what is it doing?', status: 'done', answer: 'Running cargo test.' }] }).interrupt, false);
  assert.equal(shouldInterruptImmediately({ prompt: 'yea', sideExchanges: [] }).interrupt, false);

  // Direct stop/kill/abort/restart imperatives interrupt immediately even without a prior offer.
  for (const cmd of ['stop', 'stop it', 'hey just stop it', 'kill that command', 'cancel it', 'abort', 'interrupt and restart']) {
    assert.deepEqual(
      shouldInterruptImmediately({ prompt: cmd, sideExchanges: [] }),
      { interrupt: true, reason: 'direct_stop' },
      cmd,
    );
  }

  // Questions about stopping stay questions and do NOT fast-interrupt.
  assert.equal(shouldInterruptImmediately({ prompt: 'should we stop it?', sideExchanges: hungOffer }).interrupt, false);
  assert.equal(shouldInterruptImmediately({ prompt: 'why did Select-Object hang?', sideExchanges: hungOffer }).interrupt, false);
});

test('buildSideQuestionPrompt and buildEscalationPromptPrefix preserve prior side-exchange continuity', () => {
  const now = 1_700_000_840_000;
  const sideExchanges = [{
    prompt: 'you good?',
    status: 'done',
    answer: 'Not quite — stuck on `rg ... | Select-Object -First 25` for 14 minutes. Say the word if you want me to interrupt and resume cleanly.',
  }];
  const sidePrompt = buildSideQuestionPrompt({
    question: 'yea, and skip the powershell pipe',
    sideExchanges,
    now,
  });
  assert.match(sidePrompt, /Earlier mid-turn check-in\(s\) during this same running turn/);
  assert.match(sidePrompt, /you good\?/);
  assert.match(sidePrompt, /NEVER ask for confirmation a second time/);

  const nativePrompt = buildNativeSideQuestionPrompt('yea, and switch to rg only', sideExchanges);
  assert.match(nativePrompt, /Earlier mid-turn check-in\(s\)/);
  assert.match(nativePrompt, /NEVER ask for confirmation a second time/);

  const escalationPrefix = buildEscalationPromptPrefix({
    userMessage: 'yea',
    sideExchanges,
    runningTools: [{ name: 'Bash', command: 'rg ... | Select-Object -First 25', startedAt: now - 840_000 }],
    now,
  });
  assert.match(escalationPrefix, /MID-TURN INTERRUPT CONTEXT/);
  assert.match(escalationPrefix, /Select-Object -First 25/);
  assert.match(escalationPrefix, /was running for 14m/);
  assert.match(escalationPrefix, /do NOT repeat the same hung command/);

  // Self-contained redirect with no prior check-ins needs no extra prefix.
  assert.equal(buildEscalationPromptPrefix({ userMessage: 'Switch the theme to dark slate.', sideExchanges: [] }), '');
});

test('hung-command recovery: sidecar is told to auto-abort without asking, and "stop" after a hung-command offer resumes instead of halting', () => {
  const now = 1_700_000_500_000;
  const runningTools = [{ name: 'Bash', command: 'Get-ChildItem $env:LOCALAPPDATA\\AnthropicClaude', startedAt: now - 489_000 }];
  const hungCheckIn = [{
    prompt: 'you good?',
    status: 'done',
    answer: 'Mostly—except the current shell command (Get-ChildItem) has been running for 8m 9s, so it is likely hung. If you want me to abort it and continue, just say "stop" or "interrupt".',
  }];

  // 1. Sidecar prompts explicitly instruct auto-aborting hung commands without asking permission.
  const sidePrompt = buildSideQuestionPrompt({ question: 'you good?', runningTools, now });
  assert.match(sidePrompt, /Do NOT ask the user for permission/i);
  assert.match(sidePrompt, /\[\[CLANKER_INTERRUPT\]\]/);
  const nativePrompt = buildNativeSideQuestionPrompt('you good?');
  assert.match(nativePrompt, /NEVER ask for permission to abort a hung command/i);

  // 2. Replying "stop" after a hung-command offer is classified as confirmed_offer + command recovery (NOT full halt).
  assert.deepEqual(shouldInterruptImmediately({ prompt: 'stop', sideExchanges: hungCheckIn }), { interrupt: true, reason: 'confirmed_offer' });
  assert.equal(isCommandRecoveryIntent({ userMessage: 'stop', sideExchanges: hungCheckIn, runningTools }), true);
  assert.equal(isCommandRecoveryIntent({ userMessage: 'you good?', sideExchanges: [], runningTools }), true);
  assert.equal(isCommandRecoveryIntent({ userMessage: 'kill that command', sideExchanges: [], runningTools }), true);
  assert.equal(isCommandRecoveryIntent({ userMessage: 'stop everything', sideExchanges: hungCheckIn, runningTools }), false);
  assert.equal(isCommandRecoveryIntent({ userMessage: 'stop', sideExchanges: [], runningTools: [] }), false);

  // 3. Recovery prefix + suffix preserve the active task and explicitly forbid replying "Stopped."
  const prefix = buildEscalationPromptPrefix({
    userMessage: 'stop',
    sideExchanges: hungCheckIn,
    runningTools,
    activePrompt: 'Build Claude 3D Builds bridge',
    now,
  });
  assert.match(prefix, /MID-TURN INTERRUPT CONTEXT \(COMMAND RECOVERY\)/);
  assert.match(prefix, /Active task to continue: Build Claude 3D Builds bridge/);
  assert.match(prefix, /Do NOT stop the overall task and do NOT reply "Stopped\."/);

  const suffix = buildEscalationPromptSuffix({ userMessage: 'stop', sideExchanges: hungCheckIn, runningTools, now });
  assert.match(suffix, /RECOVERY DIRECTIVE/);
  assert.match(suffix, /NOT to cancel the task/);
  assert.match(suffix, /Do NOT reply "Stopped"/);
  assert.match(suffix, /8m 9s/);
});
