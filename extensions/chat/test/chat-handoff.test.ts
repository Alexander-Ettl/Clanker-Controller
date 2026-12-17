'use strict';

// lib/chat-handoff.ts: cross-agent briefings, their size budget, omission pointers into the transcript, and compaction checkpoints.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
require('./model-fixture.ts').seedModels();

// A handoff plus the transcript it points into: `lines` is the transcript file line by line (1-based via lines[n - 1]).
function withTranscript(messages) {
  const { renderTranscript } = require('../lib/chat-transcript.ts');
  const model = renderTranscript({ id: 'c-1', title: 'Fixture', messages });
  return { transcript: { file: 'C:\\tmp\\session\\chats\\transcripts\\c-1.md', locate: model.locate, turnOf: model.turnOf }, text: model.text, lines: model.text.split('\n') };
}
const markersOf = (text) => text.match(/\[\.\.\.[^\]]*?\.\.\.\]/g) || [];
// Everything after the briefing's explanatory header paragraph (which quotes a marker as an example).
const bodyOf = (handoff) => handoff.slice(handoff.indexOf('\n\n'));
const POINTER = /^\[\.\.\.(\d+) chars omitted; full text: C:\/tmp\/session\/chats\/transcripts\/c-1\.md line (\d+), turn (\d+), (?:message \d+|user message)\.\.\.\]$/;

test('chat memory: the handoff briefs only missed turns, without tool output, within budget', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  assert.equal(buildHandoff([], 'claude'), '');
  const handoff = buildHandoff([
    { role: 'user', text: 'Pick a codename', agent: 'codex' },
    { role: 'assistant', text: 'NIGHT-HERON, written to docs/codename.md', agent: 'codex' },
    { role: 'tool', event: { name: 'edit', command: 'added codename.md', output: 'SECRET RAW OUTPUT' } },
  ], 'gemini');
  assert.match(handoff, /User: Pick a codename/);
  assert.match(handoff, /Codex answered: NIGHT-HERON/);
  assert.match(handoff, /Codex used 1 tool call:\n {2}- edit added codename\.md \[no result\]/);
  assert.doesNotMatch(handoff, /SECRET RAW OUTPUT/);
  const long = Array.from({ length: 60 }, (_, i) => [{ role: 'user', text: `question ${i} ${'x'.repeat(500)}`, agent: 'claude' }, { role: 'assistant', text: `answer ${i} ${'y'.repeat(2000)}`, agent: 'claude' }]).flat();
  const clipped = buildHandoff(long, 'codex');
  assert.ok(clipped.length <= 20000, `handoff stays within budget (${clipped.length} chars)`);
  assert.match(clipped, /earlier turns omitted/);
  assert.match(clipped, /question 59/, 'the newest turns are the ones kept');
});

test('chat memory: final replies survive intermediate messages in both handoff formats', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const conclusion = 'Soll ich die fertige Änderung jetzt übernehmen?';
  const messages = [
    { role: 'user', text: 'Bitte den Fehler beheben', agent: 'claude' },
    ...Array.from({ length: 20 }, (_, i) => ({ role: 'assistant', text: `Zwischenmeldung ${i}: ${'x'.repeat(200)}`, agent: 'claude' })),
    { role: 'assistant', text: `Ergebnis: ${'y'.repeat(6000)}\n${conclusion}`, agent: 'claude' },
  ];
  for (const structured of [false, true]) {
    // Also exercise the ordinary 4000-character limit on an older turn.
    for (const newer of [[], [{ role: 'user', text: 'ja' }, { role: 'assistant', text: 'Erledigt.' }]]) {
      const handoff = buildHandoff([...messages, ...newer], 'codex', { structured });
      assert.ok(handoff.includes(conclusion));
      assert.ok(handoff.includes('y'.repeat(1200)), 'at least the final 1200 characters survive');
      // Intermediate messages shrink to a one-line digest each; their bodies are what is omitted.
      assert.match(handoff, /message 1: Zwischenmeldung 0:/);
      assert.match(handoff, /message 20: Zwischenmeldung 19:/);
      assert.doesNotMatch(handoff, /Zwischenmeldung 0: x/);
      if (structured) assert.equal(JSON.parse(handoff.split('\n\n').find(line => line.startsWith('{'))).earlierMessages.length, 20);
      if (newer.length) assert.match(handoff, /\[\.\.\.\d+ chars omitted\.\.\.\]/);
      else assert.ok(handoff.includes(messages.at(-1).text.replace(/\n/g, structured ? '\\n' : '\n')), 'newest final reply fits without clipping');
    }
  }
});

test('chat memory: oversized newest replies fit the complete budget and retain their ending', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const tail = `${'z'.repeat(1200)} FINAL QUESTION: proceed?`;
  for (const structured of [false, true]) {
    for (const maxChars of [20000, 6000]) {
      const handoff = buildHandoff([
        { role: 'user', text: 'older request' }, { role: 'assistant', text: 'older answer' },
        { role: 'user', text: 'newest request' },
        { role: 'assistant', text: `ANSWER HEAD ${'"\\\n'.repeat(30000)}${tail}`, agent: 'claude' },
      ], 'codex', { structured, maxChars });
      assert.ok(handoff.length <= maxChars, `${handoff.length} <= ${maxChars}`);
      assert.ok(handoff.includes(tail));
      assert.match(handoff, /ANSWER HEAD/);
      assert.match(handoff, /earlier turns omitted/);
      assert.doesNotMatch(handoff, /older answer/);
      if (structured) {
        const record = JSON.parse(handoff.split('\n\n').find(line => line.startsWith('{')));
        assert.ok(record.reportedResponses[0].text.endsWith(tail));
      }
    }
  }
});

test('chat memory: user requests and task state preserve their head and conclusion', () => {
  const { buildHandoff, taskState } = require('../lib/chat-handoff.ts');
  const request = `REQUEST HEAD ${'x'.repeat(5000)} REQUEST END`;
  const messages = [{ role: 'user', text: request }, { role: 'assistant', text: 'Done.' }];
  const latest = taskState(messages).latestRequest;
  assert.ok(latest.length <= 1400);
  assert.match(latest, /^REQUEST HEAD/);
  assert.match(latest, /REQUEST END$/);
  assert.match(latest, /\[\.\.\.\d+ chars omitted\.\.\.\]/);
  for (const structured of [false, true]) {
    const handoff = buildHandoff([...messages, { role: 'user', text: 'next' }], 'codex', { structured });
    assert.match(handoff, /REQUEST HEAD/);
    assert.match(handoff, /REQUEST END/);
    assert.ok(handoff.length <= 20000);
  }
});

test('chat memory: every omission marker names the transcript line, turn and message that holds the omitted text', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const prose = (label, count) => Array.from({ length: count }, (_, i) => `${label} paragraph ${i}: ${'lorem ipsum '.repeat(12)}`).join('\n');
  const messages = [
    { role: 'user', text: `Old request\n${prose('request', 120)}`, agent: 'claude' },
    { role: 'assistant', text: prose('old answer', 150), agent: 'claude' },
    { role: 'user', text: 'Newest request', agent: 'claude' },
    { role: 'assistant', text: prose('newest answer', 40), agent: 'claude' },
  ];
  const { transcript, lines } = withTranscript(messages);
  for (const structured of [false, true]) {
    const handoff = buildHandoff(messages, 'codex', { structured, transcript });
    const markers = markersOf(bodyOf(handoff));
    assert.ok(markers.length >= 2, `both the long request and the long answer were shortened (${markers.length})`);
    for (const marker of markers) {
      const [, , line, turn] = POINTER.exec(marker) || assert.fail(`marker without a pointer: ${marker}`);
      const target = lines[Number(line) - 1];
      assert.match(target, /paragraph \d+:|^Old request/, `line ${line} (turn ${turn}) is part of the shortened text`);
      assert.ok(messages.some(entry => entry.text.includes(target)), 'the pointed line is real chat text');
    }
    assert.match(handoff, /C:\/tmp\/session\/chats\/transcripts\/c-1\.md/);
    assert.match(handoff, /characters of conversation text are omitted in this briefing/);
    assert.match(handoff, /file Read tool/);
  }
  assert.doesNotMatch(buildHandoff(messages, 'codex'), /full text:/, 'without a transcript there is nothing to point at');
});

test('chat memory: a numbered list is cut at item boundaries, so no entry between the first and the last disappears', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const { clipText } = require('../lib/handoff-clip.ts');
  const findings = Array.from({ length: 10 }, (_, i) => `${i + 1}. **Finding ${i + 1}**${i === 6 ? ' [critical]' : ''} in src/file${i}.js\n   ${'Detail text. '.repeat(90)}`).join('\n');
  const answer = `Review of the diff, ten findings:\n\n${findings}\n\nShall I fix them now?`;
  const messages = [{ role: 'user', text: 'Review it', agent: 'claude' }, { role: 'assistant', text: answer, agent: 'claude' }, { role: 'user', text: 'ok', agent: 'claude' }, { role: 'assistant', text: 'Done.', agent: 'claude' }];
  const { transcript } = withTranscript(messages);
  for (const structured of [false, true]) {
    for (const withPointers of [true, false]) {
      const handoff = buildHandoff(messages, 'codex', { structured, transcript: withPointers ? transcript : null });
      assert.ok(handoff.length < answer.length, 'the older turn really was clipped');
      for (let n = 1; n <= 10; n += 1) assert.ok(handoff.includes(`${n}. **Finding ${n}**`), `item ${n} survives (structured=${structured}, pointers=${withPointers})`);
      assert.ok(handoff.includes('Shall I fix them now?'), 'the closing question survives');
      assert.ok(handoff.includes('Review of the diff, ten findings:'), 'the introduction survives');
    }
  }
  // Direct, at several budgets: all ten numbers each time, and the critical item's body wins the spare budget.
  for (const max of [3000, 2000, 1500, 900]) {
    const clipped = clipText(answer, max).text;
    for (let n = 1; n <= 10; n += 1) assert.ok(clipped.includes(`${n}. **Finding ${n}**`), `item ${n} at ${max} chars`);
    assert.ok(clipped.length <= max, `${clipped.length} <= ${max}`);
  }
  const body = (text, n) => text.slice(text.indexOf(`${n}. **Finding`), text.indexOf(`${n + 1}. **Finding`)).split('Detail').length;
  const tight = clipText(answer, 2000).text;
  assert.ok(body(tight, 7) > body(tight, 1) && body(tight, 7) > body(tight, 3), 'the critical finding keeps more of its body than the others');
  // Code blocks inside an item are not mistaken for items.
  const fenced = clipText(`Intro\n\n1. First\n\`\`\`\n# not a heading\n- not an item\n\`\`\`\n${'filler line\n'.repeat(80)}\n2. Second\n3. Third\n${'more filler\n'.repeat(80)}`, 700).text;
  for (const item of ['1. First', '2. Second', '3. Third']) assert.ok(fenced.includes(item));
});

test('chat memory: intermediate messages keep a one-line digest and a pointer instead of just a count', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const first = `Ich prüfe zuerst die Konfiguration. ${'Danach lese ich die Logs und vergleiche sie. '.repeat(20)}`;
  const second = `Der Fehler liegt im Parser; ${'ich habe drei Stellen gefunden. '.repeat(30)}`;
  const messages = [
    { role: 'user', text: 'Bitte den Fehler beheben', agent: 'claude' },
    { role: 'assistant', text: first, agent: 'claude' },
    { role: 'assistant', text: 'Kurz.', agent: 'claude' },
    { role: 'assistant', text: second, agent: 'claude' },
    { role: 'assistant', text: 'Behoben: der Parser prüft jetzt die Länge.', agent: 'claude' },
  ];
  const { transcript, lines } = withTranscript(messages);
  for (const structured of [false, true]) {
    const handoff = buildHandoff(messages, 'codex', { structured, transcript });
    assert.match(handoff, /message 1: Ich prüfe zuerst die Konfiguration\. \[\.\.\.\d+ chars omitted; full text: [^\]]*line \d+, turn 1, message 1\.\.\.\]/);
    assert.match(handoff, /message 2: Kurz\.(?! \[)/, 'a message shorter than its digest is kept whole, without a marker');
    assert.match(handoff, /message 3: Der Fehler liegt im Parser; ich habe drei Stellen gefunden\. \[\.\.\.\d+ chars omitted; full text: [^\]]*turn 1, message 3\.\.\.\]/);
    assert.ok(handoff.includes('Behoben: der Parser prüft jetzt die Länge.'), 'the final message is the reported response');
    assert.ok(!handoff.includes('Danach lese ich die Logs und vergleiche sie. Danach'), 'the body of an intermediate message is not repeated');
    const digest = /message 1: ([^\[]*?) \[/.exec(handoff)[1];
    assert.ok(digest.length <= 160, `digest stays short (${digest.length})`);
    const line = Number(/message 3: [^\[]*\[\.\.\.\d+ chars omitted; full text: [^\]]*? line (\d+),/.exec(handoff)[1]);
    assert.ok(lines[line - 1].startsWith('Der Fehler liegt im Parser'), 'the pointer opens the transcript at that message');
  }
});

test('chat memory: tool lines keep the start of the command and how each call ended, uncapped while the budget allows', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const command = `cd "C:/Users/user/Projects/Example Projects/Visor" && git diff --stat -- ${'src/components/Panel.tsx '.repeat(12)}`;
  const tool = (event, state = {}) => ({ role: 'tool', done: true, error: false, event, ...state });
  const messages = [
    { role: 'user', text: 'Prüfe den Diff', agent: 'claude' },
    tool({ name: 'Bash', command, output: 'ok' }),
    tool({ name: 'Bash', command: 'npm test', output: 'FAIL src/a.test.js\n  1 failed', exitCode: 1 }, { error: true }),
    tool({ name: 'PowerShell', command: 'Get-Item missing.txt', output: '\nGet-Item : Cannot find path\nmore' }, { error: true }),
    ...[1, 2, 3].map(() => tool({ name: 'Read', file: 'src/a.js' })),
    ...Array.from({ length: 20 }, (_, i) => tool({ name: 'Edit', file: `src/file${i}.js` })),
    { role: 'tool', done: false, event: { name: 'Bash', command: 'sleep 60' } },
    { role: 'assistant', text: 'Fertig.', agent: 'claude' },
  ];
  const { transcript } = withTranscript(messages);
  const handoff = buildHandoff([...messages, { role: 'user', text: 'weiter' }], 'codex', { transcript });
  const shown = command.replace(/\s+/g, ' ').trim();
  assert.ok(handoff.includes(shown.slice(0, 150)), 'the command is kept far beyond 90 characters');
  assert.ok(!handoff.includes(shown), 'but it is still cut at about 200');
  assert.match(handoff, /Bash cd "C:\/Users\/user[^\n]*… \[ok\]/);
  assert.match(handoff, /Bash npm test \[exit 1: FAIL src\/a\.test\.js\]/);
  assert.match(handoff, /PowerShell Get-Item missing\.txt \[failed: Get-Item : Cannot find path\]/);
  assert.match(handoff, /Read src\/a\.js \[ok\] ×3/, 'identical calls are counted, not repeated');
  for (let i = 0; i < 20; i += 1) assert.ok(handoff.includes(`Edit src/file${i}.js [ok]`), 'more than eight tools are listed');
  assert.match(handoff, /Bash sleep 60 \[no result\]/);
  assert.match(handoff, /used 27 tool calls/);
  assert.doesNotMatch(handoff, /Fertig\.[\s\S]*tool calls shortened/);

  // A turn whose tools do not fit is summarized and pointed at, never reported as having no tools.
  const many = [{ role: 'user', text: 'Viel Arbeit', agent: 'claude' }, ...Array.from({ length: 400 }, (_, i) => tool({ name: i % 4 ? 'Read' : 'Bash', command: i % 4 ? '' : `build step ${i} ${'x'.repeat(100)}`, file: `src/f${i}.js` })), { role: 'assistant', text: 'ok', agent: 'claude' }];
  const manyTranscript = withTranscript(many).transcript;
  for (const structured of [false, true]) {
    const handoff = buildHandoff(many, 'codex', { structured, transcript: manyTranscript });
    assert.match(handoff, /\+\d+ more calls:/);
    assert.match(handoff, /tool calls summarized; full commands, exit status and output: C:\/tmp\/session\/chats\/transcripts\/c-1\.md line \d+, turn 1\.\.\.\]/);
    assert.ok(handoff.length <= 20000);
    if (structured) assert.ok(JSON.parse(handoff.split('\n\n').find(line => line.startsWith('{'))).tools.length > 0);
  }
});

test('chat memory: an oversized newest turn still reports its tools (it used to print an empty list)', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const messages = [{ role: 'user', text: 'fix it', agent: 'claude' }, { role: 'tool', done: true, error: false, event: { name: 'Bash', command: 'git diff' } }, { role: 'tool', done: true, error: false, event: { name: 'Edit', file: 'a.js' } }, { role: 'assistant', text: 'x'.repeat(40000), agent: 'claude' }];
  for (const structured of [false, true]) {
    const handoff = buildHandoff(messages, 'codex', { structured });
    assert.ok(handoff.length <= 20000);
    assert.match(handoff, /Bash git diff \[ok\]/);
    assert.match(handoff, /Edit a\.js \[ok\]/);
    assert.doesNotMatch(handoff, /"tools":\[\]|used: ; /);
  }
});

test('chat memory: the hard size cap holds in plain and structured mode, with and without pointers', () => {
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const items = (turn) => Array.from({ length: 12 }, (_, i) => `${i + 1}. **Point ${i + 1} of turn ${turn}** ${'because '.repeat(40)}`).join('\n');
  const messages = Array.from({ length: 40 }, (_, turn) => [
    { role: 'user', text: `Question ${turn}\n${'context line\n'.repeat(60)}`, agent: 'claude' },
    ...Array.from({ length: 3 }, (_, i) => ({ role: 'tool', done: true, error: i === 1, event: { name: 'Bash', command: `step ${turn}-${i} ${'y'.repeat(150)}`, output: 'out' } })),
    { role: 'assistant', text: `Working on it. ${'detail '.repeat(100)}`, agent: 'claude' },
    { role: 'assistant', text: `Result for turn ${turn}:\n${items(turn)}\nAnything else?`, agent: 'claude' },
  ]).flat();
  const { transcript } = withTranscript(messages);
  for (const structured of [false, true]) {
    for (const withPointers of [true, false]) {
      for (const maxChars of [20000, 9000, 6000]) {
        const handoff = buildHandoff(messages, 'codex', { structured, maxChars, transcript: withPointers ? transcript : null });
        assert.ok(handoff.length <= maxChars, `${handoff.length} <= ${maxChars} (structured=${structured}, pointers=${withPointers})`);
        assert.match(handoff, /Question 39/, 'the newest turn is always there');
        assert.match(handoff, /earlier turns omitted/);
        for (let n = 1; n <= 12; n += 1) assert.ok(handoff.includes(`${n}. **Point ${n} of turn 39**`), `newest list item ${n}`);
        if (withPointers) {
          assert.match(handoff, /\(\d+ earlier turns omitted\. \[\.\.\.\d+ chars omitted; full text: [^\]]*line \d+, turn 1-\d+\.\.\.\]\)/, 'dropped turns are pointed at too');
          for (const marker of markersOf(bodyOf(handoff))) assert.match(marker, /full (?:text|commands, exit status and output): C:\/tmp\/session\/chats\/transcripts\/c-1\.md/, 'every marker carries the pointer');
        }
      }
    }
  }
});

test('compaction: a checkpoint bounds the briefing and always survives the budget', () => {
  const { buildHandoff, buildCompactionHandoff, checkpointStart, estimateTokens, COMPACT_DIRECTIVE, COMPACT_TARGET_TOKENS } = require('../lib/chat-handoff.ts');
  const before = [{ role: 'user', text: 'old secret question', agent: 'gemini' }, { role: 'assistant', text: 'old answer', agent: 'gemini' }];
  assert.equal(checkpointStart(before), 0, 'no checkpoint: brief from the start');
  const failed = [...before, { role: 'user', text: 'Compact session', compact: true }, { role: 'assistant', text: 'Gemini error: quota', compact: true, agent: 'gemini' }];
  assert.equal(checkpointStart(failed), 0, 'a failed compaction is not a checkpoint');
  const summary = `# CONTEXT CHECKPOINT SUMMARY\n- **Primary Goal:** ship P17-R ${'z'.repeat(3000)}`;
  const long = Array.from({ length: 20 }, (_, i) => [{ role: 'user', text: `after ${i} ${'x'.repeat(500)}`, agent: 'gemini' }, { role: 'assistant', text: 'y'.repeat(2000), agent: 'gemini' }]).flat();
  const retained = `detailed chronology ${'d'.repeat(60000)}`;
  const messages = [...before, { role: 'user', text: 'Compact session', compact: true }, { role: 'assistant', text: summary, compactContext: retained, compact: true, checkpoint: true, agent: 'gemini' }, ...long];
  const from = checkpointStart(messages);
  assert.equal(from, 2, 'briefing starts at the Compact session message');
  const handoff = buildHandoff(messages.slice(from), 'gemini');
  assert.doesNotMatch(handoff, /old secret question/, 'nothing from before the checkpoint');
  assert.match(handoff, /CHECKPOINT: everything in this chat before this point, retained/);
  assert.ok(handoff.includes('z'.repeat(3000)), 'the summary goes in whole, not clipped to an answer');
  assert.match(handoff, /detailed chronology/, 'the hidden detailed context survives alongside the generated summary');
  assert.match(handoff, /after 19/, 'recent turns still follow it');
  const rich = buildCompactionHandoff(long, 'codex');
  const multiPart = buildCompactionHandoff([
    { role: 'user', text: 'Detailed work' },
    { role: 'assistant', text: 'IMPORTANT INTERMEDIATE DECISION', agent: 'claude' },
    { role: 'assistant', text: 'FINAL COMPACTION DETAIL', agent: 'claude' },
  ], 'codex');
  assert.match(multiPart, /IMPORTANT INTERMEDIATE DECISION/, 'archival compaction still retains intermediate messages');
  assert.match(multiPart, /FINAL COMPACTION DETAIL/);
  assert.ok(rich.length > 40000 && rich.length <= COMPACT_TARGET_TOKENS * 4 + 1000, `rich handoff uses the larger bounded budget (${rich.length} chars)`);
  assert.ok(estimateTokens(rich) > estimateTokens(buildHandoff(long, 'codex')), 'compaction retains more detail than an ordinary cross-agent briefing');
  const repeated = buildCompactionHandoff(messages, 'codex');
  assert.ok(repeated.length <= COMPACT_TARGET_TOKENS * 4 + 1000, 'repeated compaction shares one budget between the checkpoint and newer turns');
  assert.match(repeated, /after 19/, 'repeated compaction prioritizes the newest work');
  assert.match(COMPACT_DIRECTIVE, /100,000 tokens/);
});
