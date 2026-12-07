const test = require('node:test');
const assert = require('node:assert/strict');
const { targetsAt, toTsv } = require('../media/copy-targets');

// A tiny stand-in for the DOM: `ancestors` maps a selector to the node `closest` should return for it.
function node(text, ancestors = {}, extra = {}) {
  const self = { textContent: text, innerText: text, dataset: {}, getAttribute: (name) => extra[name] ?? null, querySelector: () => null, ...extra };
  self.closest = (selector) => {
    for (const [key, value] of Object.entries({ ...ancestors, [selector]: ancestors[selector] })) if (value && selector.split(',').map((part) => part.trim()).includes(key)) return value;
    return null;
  };
  return self;
}
const labels = (entries) => entries.map((entry) => entry.label);

test('a table becomes tab-separated lines that paste as a grid', () => {
  assert.equal(toTsv([['Tool', 'Cost'], ['Claude', '5\n6']]), 'Tool\tCost\nClaude\t5 6');
});

test('a selection under the pointer comes first and carries the Ctrl+C hint', () => {
  const entries = targetsAt(node('x'), { selection: 'chosen words' });
  assert.deepEqual(labels(entries), ['Copy']);
  assert.equal(entries[0].text, 'chosen words');
  assert.equal(entries[0].hint, 'Ctrl+C');
});

test('a file badge offers open, reveal in file manager, path, file and name, and nothing about the surrounding text', () => {
  const badge = node('main.js', {}, {});
  badge.dataset = { path: 'media/main.js', line: '12' };
  const entries = targetsAt(node('main.js', { '.file-badge': badge, '.msg': node('whole message') }), { revealLabel: 'Reveal in Dolphin' });
  assert.deepEqual(labels(entries), ['Answer', 'Open', 'Reveal in Dolphin', 'Copy path', 'Copy file', 'Copy name']);
  assert.deepEqual({ ...entries[0], mediaKind: undefined }, { kind: 'answerPreview', label: 'Answer', path: 'media/main.js', name: 'main.js', mediaKind: undefined, ext: 'js', line: 12 });
  assert.equal(entries[1].line, 12);
  assert.equal(entries[2].kind, 'revealFile');
  assert.equal(entries[2].path, 'media/main.js');
  assert.equal(entries[5].text, 'main.js');
  // A selection on the badge answers the selected words; the file is not offered as a second Answer.
  assert.deepEqual(labels(targetsAt(node('main.js', { '.file-badge': badge, '.msg': node('whole message') }), { selection: 'main', revealLabel: 'Reveal in Dolphin' })).filter((l) => l === 'Answer'), ['Answer']);
});

test('a link in a message can be answered with its words and address', () => {
  const link = node('the docs', {}, { href: 'https://example.com/docs' });
  const entries = targetsAt(node('the docs', { 'a[href]': link, '.msg': node('whole message') }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy link', 'Open link', 'Copy link text']);
  assert.equal(entries[0].text, 'the docs (https://example.com/docs)');
});

test('approval, question and notice cards in the chat can be answered; a toast only copies', () => {
  const card = node('Allow npm test?', { '.turn': node('turn') });
  const entries = targetsAt(node('Allow', { '.approval-card': card }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy']);
  assert.equal(entries[0].text, 'Allow npm test?');
  const toast = node('Copied.', {});
  toast.closest = (selector) => (selector.includes('.toast') ? toast : null);
  assert.deepEqual(labels(targetsAt(node('Copied.', { '.toast': toast }))), ['Copy']);
});

test('a folder badge and tool-card file rows also offer reveal in the OS file manager', () => {
  const folder = node('docs/', {}, {});
  folder.dataset = { path: 'docs/', dir: '1' };
  const folderEntries = targetsAt(node('docs/', { '.file-badge': folder }), { revealLabel: 'Reveal in Explorer' });
  assert.deepEqual(labels(folderEntries), ['Open folder', 'Reveal in Explorer', 'Copy path', 'Copy name']);
  assert.equal(folderEntries[1].kind, 'revealFile');

  const toolItem = node('Makefile', {}, {});
  toolItem.dataset = { path: 'pressmatch-gui/hud-c/Makefile' };
  const toolEntries = targetsAt(node('Makefile', { '.tv-item[data-path]': toolItem }), { revealLabel: 'Reveal in Finder' });
  assert.deepEqual(labels(toolEntries), ['Open', 'Reveal in Finder', 'Copy path', 'Copy file', 'Copy name']);
});

test('a link offers its address, opening it and its text; an email address drops mailto:', () => {
  const link = node('the docs', {}, { href: 'https://example.com/docs' });
  assert.deepEqual(labels(targetsAt(node('the docs', { 'a[href]': link }))), ['Copy link', 'Open link', 'Copy link text']);
  const url = 'mailto:team%2Bfeedback@example.org?subject=Hello';
  const mail = node('write to me', {}, { dataset: { externalUrl: url } });
  const entries = targetsAt(node('x', { 'a[data-external-url]': mail }));
  assert.deepEqual(labels(entries), ['Copy email address', 'Compose email', 'Copy link text']);
  assert.equal(entries[0].text, 'team+feedback@example.org');
  assert.equal(entries[1].url, url);
});

test('a code block inside a message offers Answer, Copy code, and Copy message, with CRLF folded to LF', () => {
  const pre = node('a();\r\nb();\n');
  const block = node('', {}, {});
  block.querySelector = () => pre;
  const message = node('', {}, {});
  message.dataset = { raw: 'intro\n\n```js\na();\n```' };
  const entries = targetsAt(node('a', { '.code-block': block, pre, '.msg': message }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy code', 'Copy message']);
  assert.equal(entries[0].kind, 'answer');
  assert.equal(entries[0].text, 'a();\nb();');
  assert.equal(entries[1].text, 'a();\nb();');
});

test('a paragraph that is the whole message offers Answer and Copy message', () => {
  const paragraph = node('hello there', {}, {});
  const body = node('hello there');
  const message = node('hello there');
  message.dataset = { raw: 'hello there' };
  const entries = targetsAt(node('hello', { p: paragraph, '.msg-body, .msg-user-text': body, '.msg': message }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy message']);
  assert.equal(entries[0].kind, 'answer');
  assert.equal(entries[0].text, 'hello there');
});

test('highlighting text in a message puts Answer first, and raster chat images offer Mark up & answer', () => {
  const message = node('full wall of text', {}, { dataset: { agent: 'gemini' } });
  const selEntries = targetsAt(node('wall', { '.msg': message }), { selection: 'key phrase' });
  assert.deepEqual(labels(selEntries), ['Answer', 'Copy']);
  assert.equal(selEntries[0].kind, 'answer');
  assert.equal(selEntries[0].text, 'key phrase');
  assert.equal(selEntries[0].source, 'Gemini');

  const imgCard = node('', {}, {});
  imgCard.dataset = { path: 'out/hero.png', ext: 'png', label: 'hero.png' };
  imgCard.closest = (sel) => (sel.includes('.chat-image-card') ? imgCard : null);
  const imgEntries = targetsAt(node('img', { '.chat-image-card[data-path]': imgCard }), { revealLabel: 'Reveal in Dolphin' });
  assert.equal(imgEntries[0].kind, 'answerPreview');
  assert.equal(imgEntries[0].label, 'Answer');
  assert.equal(imgEntries[0].path, 'out/hero.png');
  assert.equal(imgEntries[1].kind, 'markupImage');
  assert.equal(imgEntries[1].label, 'Mark up & answer');
  assert.equal(imgEntries[1].path, 'out/hero.png');

  const cadCard = node('', {}, {});
  cadCard.dataset = { path: 'cad/takt-r1-enclosure-rev2.step', ext: 'step', label: 'takt-r1-enclosure-rev2.step', mediaKind: 'cad' };
  cadCard.closest = (sel) => (sel.includes('.chat-media-card') ? cadCard : null);
  const cadEntries = targetsAt(node('cad', { '.chat-media-card[data-path]': cadCard }), { revealLabel: 'Reveal in Dolphin' });
  assert.equal(cadEntries[0].kind, 'answerPreview');
  assert.equal(cadEntries[0].label, 'Answer');
  assert.equal(cadEntries[0].path, 'cad/takt-r1-enclosure-rev2.step');
  assert.equal(cadEntries[0].mediaKind, 'cad');
  assert.equal(cadEntries[1].kind, 'openFile');
});

test('typing fields and empty space offer nothing, so the native menu or none shows', () => {
  assert.deepEqual(targetsAt(node('x', { 'input, textarea, select, [contenteditable=""], [contenteditable="true"]': node('x') })), []);
  assert.deepEqual(targetsAt(node('')), []);
});

test('right-clicking a thought fold offers Answer first and Copy thought', () => {
  const body = node('Checking toolbar icons carefully.');
  const thought = node('Thought', {}, {});
  thought.querySelector = (sel) => (sel === '.thought-body' ? body : null);
  const turn = node('', {}, {});
  turn.querySelector = (sel) => (sel.includes('.msg-agent-label') ? node('Gemini 4 Neon High · 12:10') : null);
  const entries = targetsAt(node('Checking', { '.thought-fold': thought, '.turn': turn }));
  assert.deepEqual(labels(entries), ['Answer', 'Copy thought']);
  assert.equal(entries[0].kind, 'answer');
  assert.equal(entries[0].quoteKind, 'thought');
  assert.equal(entries[0].source, 'Gemini 4 Neon High · Thought');
  assert.equal(entries[0].text, 'Checking toolbar icons carefully.');
});

test('right-clicking an edited tool card puts Answer first ahead of file actions', () => {
  const card = node('Edit style.css', {}, { dataset: { path: 'ai-chat-panel/media/style.css' } });
  const summary = node('Edit style.css');
  const entries = targetsAt(node('style.css', { '.tool-card': card, '.tool-card[data-path]': card, summary }), { revealLabel: 'Reveal in Dolphin' });
  assert.equal(entries[0].kind, 'answerTool');
  assert.equal(entries[0].label, 'Answer');
  assert.equal(entries[0].card, card);
  assert.deepEqual(labels(entries), ['Answer', 'Open', 'Reveal in Dolphin', 'Copy path', 'Copy file', 'Copy name']);
});
