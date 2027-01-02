'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mask, predictionTarget } = require('../webview-src/scripts/prose-mask.ts');
const { preferences, suggestionsEnabled, predictions, spellTargets, suggestFromVocabulary, TypingAssist } = require('../lib/typing-assist.ts');
const { LOCAL_TYPING_MODELS, pickLlamaReleaseAsset } = require('../lib/local-decision.ts');

test('typing catalog matches the settings schema and pins the Base downloads', () => {
  const schema = require('../package.json').contributes.configuration.properties['aiChatPanel.typingAssist'];
  assert.deepEqual(schema.properties.model.enum, ['off', ...LOCAL_TYPING_MODELS.map(m => m.id)]);
  for (const model of LOCAL_TYPING_MODELS) {
    assert.equal(preferences({ model: model.id }).model, model.id);
    assert.match(model.file, /base.*q4_k_m\.gguf$/i);
    assert.match(model.sha256, /^[a-f0-9]{64}$/);
    assert.match(model.revision, /^[a-f0-9]{40}$/);
    assert.ok(model.ramGb * 1024 > model.sizeMb);
  }
  const assets = ['cpu', 'vulkan'].map(kind => ({ name: `llama-b13810-bin-win-${kind}-x64.zip`, browser_download_url: 'test' }));
  assert.equal(pickLlamaReleaseAsset(assets, 'win32', 'x64', true), assets[1]);
  assert.equal(pickLlamaReleaseAsset(assets.slice(0, 1), 'win32', 'x64', true), assets[0]);
  assert.equal(pickLlamaReleaseAsset(assets, 'win32', 'x64'), assets[0]);
});

test('larger models respect load headroom and continue project words without unrelated example prompts', async t => {
  const typing = new TypingAssist(), signal = new AbortController().signal;
  const prefs = preferences({ model: 'qwen3.5-9b' });
  let free = 4;
  t.mock.method(typing, 'availableMemory', () => free * 1024 ** 3);
  t.mock.method(typing.model, 'isModelInstalled', () => true);
  const complete = t.mock.method(typing.model, 'complete', async () => ' to the left.');
  const draft = 'Move the comp';
  const suggest = () => typing.complete(draft, predictionTarget(draft, draft.length), prefs, signal, null, 'composer');
  assert.equal(await suggest(), '');
  assert.equal(complete.mock.calls.length, 0);
  free = 9;
  assert.equal(await suggest(), 'composer to the left.');
  assert.equal(complete.mock.calls[0].arguments[0], 'Move the composer');
  assert.equal(complete.mock.calls[0].arguments[1].modelId, 'qwen3.5-9b');
  complete.mock.mockImplementationOnce(async () => '.json in the root');
  assert.equal(await suggest(), 'composer');
  complete.mock.mockImplementationOnce(async () => ' to the left and change the background.');
  assert.equal(await suggest(), 'composer to the left');
  typing.model.server = { modelId: prefs.model };
  free = 4;
  assert.equal(await suggest(), 'composer to the left.');
  free = 0.5;
  assert.equal(await suggest(), '');
});

test('spelling offsets survive Markdown, paths, commands, mentions, identifiers and mixed German prose', () => {
  const draft = '😄 Schreipfehler in `foobar` @main.js /explain https://ex.test/x C:\\repo\\src.js camelCase snake_case gepusht Clankerr typo';
  const prose = mask(draft);
  assert.equal(prose.length, draft.length);
  const items = spellTargets(draft, draft.length, ['Clankerr']);
  assert.deepEqual(items.map(item => item.word), ['Schreipfehler']);
  assert.equal(draft.slice(items[0].start, items[0].end), 'Schreipfehler');
  assert.equal(mask('one\n```js\nconst demo = true;\n```\ntwo').replace(/ +/g, ''), 'one\n\n\n\ntwo');
});

test('project vocabulary completes words and recent prompts supply the next word', () => {
  const target = predictionTarget('Change the comp', 15);
  assert.equal(predictions('Change the comp', target, ['composerKey', 'companion'], ['Change the composer', 'Change the composer'])[0], 'composer');
  assert.deepEqual(predictions('Change the ', predictionTarget('Change the ', 11), [], ['Change the composer']), ['composer']);
  assert.equal(predictionTarget('word `protected` ', 17), null);
  assert.equal(predictionTarget('/compact ', 9), null);
  assert.equal(preferences({ fallback: 'unknown', model: 'unknown' }).fallback, 'off');
  assert.equal(preferences({}).prediction, 'off');
  assert.equal(preferences({}).suggestions, false);
  assert.equal(suggestionsEnabled(preferences({})), false);
  const legacy = preferences({ prediction: 'ghost' });
  assert.equal(legacy.suggestions, true);
  assert.equal(suggestionsEnabled(legacy), true);
  // Master switch off disables suggestions while preserving style, local model, and cloud fallback
  const paused = preferences({ suggestions: false, prediction: 'ghost', model: 'qwen3-0.6b', fallback: 'groq' });
  assert.equal(paused.suggestions, false);
  assert.equal(paused.prediction, 'ghost');
  assert.equal(paused.model, 'qwen3-0.6b');
  assert.equal(paused.fallback, 'groq');
  assert.equal(suggestionsEnabled(paused), false);
});

test('the original Qwen3 models require a word boundary and drop numbers and echoed phrases', async t => {
  const typing = new TypingAssist(), signal = new AbortController().signal;
  t.mock.method(typing, 'availableMemory', () => 4 * 1024 ** 3);
  t.mock.method(typing.model, 'isModelInstalled', () => true);
  let output;
  const drafts = ['Please group the projects ', 'Bitte gruppiere die Projekte '];
  const complete = t.mock.method(typing.model, 'complete', async () => output);
  for (const model of ['qwen3-0.6b', 'qwen3-1.7b']) {
    const prefs = preferences({ model });
    const suggest = draft => typing.complete(draft, predictionTarget(draft, draft.length), prefs, signal);
    for (const rejected of ['ment', ' 2024 update', ' in 3 groups', ' please group the projects', ' by the layout of the settings panel', ' by project name by project name']) {
      output = rejected;
      assert.equal(await suggest(drafts[0]), '', rejected);
    }
    output = ' by type. Then sort them.';
    assert.equal(await suggest(drafts[0]), 'by type.');
    output = ' nach Thema und zeige sie an einer zentralen Stelle';
    assert.equal(await suggest(drafts[1]), 'nach Thema und zeige sie an');
    assert(complete.mock.calls.at(-1).arguments[0].endsWith(drafts[1].trimEnd()));
    assert.equal(complete.mock.calls.at(-1).arguments[1].modelId, model);
    output = 'oser';
    assert.equal(await suggest('Please fix the comp'), 'composer');
  }
});

test('availableMemoryBytes reads MemAvailable on Linux instead of MemFree', () => {
  const { availableMemoryBytes } = require('../lib/typing-assist.ts');
  const bytes = availableMemoryBytes('linux', () => 'MemTotal:       32768000 kB\nMemFree:          512000 kB\nMemAvailable:   16384000 kB\n');
  assert.equal(bytes, 16384000 * 1024);
});

test('draft completion keeps private project aliases and credentials out of cloud completion', async () => {
  const { allowsRemoteTyping } = require('../lib/typing-assist.ts');
  assert.equal(allowsRemoteTyping({ id: 'one', root: 'C:/Work/Private' }, { never_send: ['c:\\work\\private'] }), false);
  assert.equal(allowsRemoteTyping({ id: 'two', private: true }, { never_send: [] }), false);
  assert.equal(allowsRemoteTyping({ id: '' }, { never_send: [] }), false);
  assert.equal(allowsRemoteTyping({ id: 'public' }, { never_send: [] }), true);
  const calls = [];
  const remote = async (tier, payload) => { calls.push({ tier, payload }); return 'oser'; };
  const typing = new TypingAssist(), target = { prefix: 'comp' }, controller = new AbortController();
  const options = preferences({ fallback: 'groq' });
  assert.equal(await typing.complete('Change comp', target, options, controller.signal), '');
  assert.equal(await typing.complete('password=sensitive Change comp', target, options, controller.signal, remote), '');
  assert.equal(calls.length, 0);
  assert.equal(await typing.complete('Review `localSecret` and change comp', target, options, controller.signal, remote), 'composer');
  assert.equal(calls[0].tier, 'groq');
  assert(!calls[0].payload.messages[1].content.includes('localSecret'));

});

test('grammar uses the loopback server and filters invalid ranges', async t => {
  const { TypingAssist } = require('../lib/typing-assist.ts');
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:8081/v2/check');
    assert.equal(opts.body.get('language'), 'de-DE');
    assert.equal(opts.redirect, 'error');
    return { ok: true, json: async () => ({ matches: [
      { offset: 0, length: 3, message: 'Test', replacements: [{ value: 'Ich' }] },
      { offset: 80, length: 3, message: 'Invalid' },
    ] }) };
  });
  const typing = new TypingAssist();
  assert.deepEqual(await typing.grammar('Ihc bin hier.', 'de-DE', new AbortController().signal), [
    { start: 0, end: 3, grammar: 'Test', suggestions: ['Ich'] },
  ]);
});

test('grammar backs off quietly when LanguageTool is offline and reconnects after cooldown', async t => {
  const { TypingAssist } = require('../lib/typing-assist.ts');
  let calls = 0, online = false;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    if (!online) throw new Error('ECONNREFUSED');
    return { ok: true, json: async () => ({ matches: [{ offset: 0, length: 3, message: 'Recovered', replacements: [] }] }) };
  });
  const typing = new TypingAssist();
  const signal = new AbortController().signal;
  await assert.rejects(() => typing.grammar('First sentence.', 'auto', signal), /ECONNREFUSED/);
  assert.equal(calls, 1);
  assert.deepEqual(await typing.grammar('Second sentence.', 'auto', signal), []);
  assert.equal(calls, 1);
  typing.grammarRetryAt = 0;
  online = true;
  assert.deepEqual(await typing.grammar('Ihc bin hier.', 'auto', signal), [
    { start: 0, end: 3, grammar: 'Recovered', suggestions: [] },
  ]);
  assert.equal(calls, 2);
});

test('modern tech dictionary recognizes ChatGPT, possessives, modern apps, and German dev loanwords', () => {
  const prose = "ChatGPT ChatGPT’s OpenAI's Anthropic Claude’s worktrees Playwright TypeScript Cloudflare Kubuntu Tailscale WhatsApp gepusht geclont JetGPT’s typo";
  const flagged = spellTargets(prose, prose.length, []).map(item => item.word);
  assert.deepEqual(flagged, ['JetGPT’s']);
});

test('vocabulary suggestions fix phonetic dictation slips, typos, possessives, and custom terms without polluting prose', () => {
  assert.equal(suggestFromVocabulary('JetGPT’s')[0], 'ChatGPT’s');
  assert.equal(suggestFromVocabulary("JetGPT's")[0], "ChatGPT's");
  assert.equal(suggestFromVocabulary('ChatGPD')[0], 'ChatGPT');
  assert.equal(suggestFromVocabulary('Clode')[0], 'Claude');
  assert.equal(suggestFromVocabulary('Githab')[0], 'GitHub');
  assert.equal(suggestFromVocabulary('Typscript')[0], 'TypeScript');
  assert.equal(suggestFromVocabulary('Playwrite')[0], 'Playwright');
  assert.equal(suggestFromVocabulary('Antropik')[0], 'Anthropic');
  assert.equal(suggestFromVocabulary('Kubernetis')[0], 'Kubernetes');
  assert.equal(suggestFromVocabulary('Antigravty')[0], 'Antigravity');
  assert.equal(suggestFromVocabulary('Morkflow', ['Zorkflow'])[0], 'Zorkflow');
  // Ordinary prose typos are left to Hunspell rather than polluted with unrelated tech words.
  assert.deepEqual(suggestFromVocabulary('grammer'), []);
  assert.deepEqual(suggestFromVocabulary('Schreipfehler'), []);
});
