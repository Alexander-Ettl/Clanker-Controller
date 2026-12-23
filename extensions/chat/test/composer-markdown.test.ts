const test = require('node:test');
const assert = require('node:assert/strict');
const CM = require('../webview-src/scripts/composer-markdown.ts');

test('parses *italic*, **bold**, ***bold-italic***, `code`, and ~~strike~~', () => {
  const text = 'Use *italic*, **bold**, ***both***, `inline_code`, and ~~old~~.';
  const { inline } = CM.parseComposerMarkdown(text);
  assert.deepEqual(
    inline.map((t: any) => [t.kind, text.slice(t.start, t.end), text.slice(t.openEnd, t.closeStart)]),
    [
      ['italic', '*italic*', 'italic'],
      ['bold', '**bold**', 'bold'],
      ['bold-italic', '***both***', 'both'],
      ['code', '`inline_code`', 'inline_code'],
      ['strike', '~~old~~', 'old'],
    ],
  );
});

test('never triggers on math, snake_case, unclosed stars, or inside code/mentions', () => {
  const text = 'Check 2 * 3 * 4, my_snake_case_var, foo__bar__baz, *unclosed, `*not_em*`, and @my_file_name.ts';
  const mentionStart = text.indexOf('@my_file_name.ts');
  const { inline } = CM.parseComposerMarkdown(text, [{ start: mentionStart, end: text.length }]);
  assert.deepEqual(
    inline.map((t: any) => [t.kind, text.slice(t.start, t.end)]),
    [['code', '`*not_em*`']],
  );
});

test('parses bare links and detects GitHub origins with clean punctuation trimming', () => {
  const text = 'See https://github.com/Alexander-Ettl/Clanker-Controller/pull/42, (https://docs.astro.build/en/guides), and github.com/octocat/hello-world.';
  const { inline } = CM.parseComposerMarkdown(text);
  assert.equal(inline.length, 3);

  assert.equal(inline[0].kind, 'link');
  assert.equal(inline[0].isGithub, true);
  assert.equal(text.slice(inline[0].start, inline[0].end), 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/42');
  assert.equal(text.slice(inline[0].originStart, inline[0].originEnd), 'https://');
  assert.equal(inline[0].originLabel, 'https://');
  assert.equal(inline[0].compactOrigin, false);

  assert.equal(inline[1].kind, 'link');
  assert.equal(inline[1].isGithub, false);
  assert.equal(text.slice(inline[1].start, inline[1].end), 'https://docs.astro.build/en/guides');

  assert.equal(inline[2].kind, 'link');
  assert.equal(inline[2].isGithub, true);
  assert.equal(text.slice(inline[2].start, inline[2].end), 'github.com/octocat/hello-world');
  assert.equal(text.slice(inline[2].originStart, inline[2].originEnd), 'github.com');
  assert.equal(inline[2].compactOrigin, true);
});

test('parses markdown links [label](url) including GitHub targets', () => {
  const text = 'Read [Clanker PR](https://github.com/Alexander-Ettl/Clanker-Controller/pull/7) now.';
  const { inline } = CM.parseComposerMarkdown(text);
  assert.equal(inline.length, 1);
  assert.equal(inline[0].kind, 'md-link');
  assert.equal(inline[0].isGithub, true);
  assert.equal(text.slice(inline[0].labelStart, inline[0].labelEnd), 'Clanker PR');
  assert.equal(inline[0].url, 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/7');
});

test('parses headings, lists, blockquotes, and suppresses markdown inside fenced code blocks', () => {
  const text = [
    '# Plan for *release*',
    '- First **item**',
    '> Keep `config.ts` clean',
    '```ts',
    'const x = *not_italic* && # not heading;',
    '```',
  ].join('\n');
  const { lines, inline } = CM.parseComposerMarkdown(text);
  assert.deepEqual(
    lines.map((l: any) => l.kind),
    ['heading', 'list', 'quote', 'fence', 'code-block', 'fence'],
  );
  assert.equal(lines[0].level, 1);
  assert.deepEqual(
    inline.map((t: any) => [t.kind, text.slice(t.start, t.end)]),
    [
      ['italic', '*release*'],
      ['bold', '**item**'],
      ['code', '`config.ts`'],
    ],
  );
});
