'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseHunkRanges,
  parseOutputLineRange,
  locateDiffInFileContent,
  formatLineRanges,
  compactDiffSnippet,
  resolveDiffRanges,
} = require('../lib/tool-quote');

test('parseHunkRanges extracts single and multi-hunk new-file line spans', () => {
  const diff = [
    '@@ -10,3 +10,5 @@',
    ' context',
    '+added 1',
    '+added 2',
    '@@ -42,1 +44,1 @@',
    '-old',
    '+new',
  ].join('\n');
  assert.deepEqual(parseHunkRanges(diff), [{ start: 10, end: 14 }, { start: 44, end: 44 }]);
  assert.equal(formatLineRanges(parseHunkRanges(diff)), '10–14, 44');
});

test('locateDiffInFileContent finds exact edited lines on disk for raw -/+ edit diffs', () => {
  const file = [
    'line 1',
    'line 2',
    'body.vscode-light .tv.is-big {',
    '  --code-bg: color-mix(in srgb, #ffffff 48%, var(--chat-bg));',
    '  background: var(--code-bg);',
    '}',
    'line 7',
  ].join('\n');
  const diff = [
    '-old line',
    '+body.vscode-light .tv.is-big {',
    '+  --code-bg: color-mix(in srgb, #ffffff 48%, var(--chat-bg));',
    '+  background: var(--code-bg);',
    '+}',
  ].join('\n');
  const ranges = locateDiffInFileContent(file, diff);
  assert.deepEqual(ranges, [{ start: 3, end: 6 }]);
  assert.equal(formatLineRanges(ranges), '3–6');
});

test('parseOutputLineRange falls back to Gemini starting-at-line output when disk lookup is unavailable', () => {
  const output = 'Made 1 replacement in /repo/style.css starting at line 7374 (+5/-0 lines).';
  const diff = '+a\n+b\n+c\n+d\n+e';
  assert.deepEqual(parseOutputLineRange(output, diff), [{ start: 7374, end: 7378 }]);
  assert.deepEqual(resolveDiffRanges({ diffText: diff, outputText: output, fileContent: '' }), [{ start: 7374, end: 7378 }]);
});

test('compactDiffSnippet caps long diffs cleanly with remaining line count', () => {
  const big = Array.from({ length: 50 }, (_, i) => `+line ${i + 1}`).join('\n');
  const snippet = compactDiffSnippet(big, { maxLines: 5 });
  assert.equal(snippet.split('\n').length, 6);
  assert.match(snippet, /\+45 more lines/);
});
