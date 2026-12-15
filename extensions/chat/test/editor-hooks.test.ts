const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hooks = require('../lib/editor-hooks.ts');
const { cleanMarkup, writeMarkup, markupPrompt } = require('../lib/markup.ts');

const pos = (line, character) => ({ line, character });
function fakeDoc(lines, fsPath = '/work/src/app.js', languageId = 'javascript') {
  return {
    uri: { scheme: 'file', fsPath },
    fileName: fsPath,
    languageId,
    lineCount: lines.length,
    lineAt: (i) => ({ text: lines[i] }),
    getText: (sel) => {
      const out = [];
      for (let i = sel.start.line; i <= sel.end.line; i++) {
        const text = lines[i] ?? '';
        const from = i === sel.start.line ? sel.start.character : 0;
        const to = i === sel.end.line ? sel.end.character : text.length;
        out.push(text.slice(from, to));
      }
      return out.join('\n');
    },
  };
}

test('editor selection becomes a fenced code quote with workspace-relative line span', () => {
  const document = fakeDoc(['a', 'const x = 1;', 'const y = 2;', 'b']);
  const quote = hooks.formatSelectionQuote({ document, selection: { start: pos(1, 0), end: pos(2, 12), active: pos(2, 12) } }, '/work');
  assert.equal(quote.kind, 'code');
  assert.equal(quote.source, 'src/app.js:2–3');
  assert.equal(quote.text, '```javascript\nconst x = 1;\nconst y = 2;\n```');
});

test('a whole-line selection ending at column 0 does not count the next line', () => {
  const document = fakeDoc(['one', 'two', 'three']);
  const quote = hooks.formatSelectionQuote({ document, selection: { start: pos(0, 0), end: pos(2, 0), active: pos(2, 0) } }, '/work');
  assert.equal(quote.source, 'src/app.js:1–2');
});

test('an empty selection quotes the current line, and a blank line quotes nothing', () => {
  const document = fakeDoc(['first', '   ', 'third']);
  const at = (line) => ({ document, selection: { start: pos(line, 0), end: pos(line, 0), active: pos(line, 0) } });
  assert.equal(hooks.formatSelectionQuote(at(2), '/work').source, 'src/app.js:3');
  assert.equal(hooks.formatSelectionQuote(at(1), '/work'), null);
});

test('files outside the workspace keep their absolute path', () => {
  assert.equal(hooks.relativePath('/elsewhere/x.js', '/work'), '/elsewhere/x.js');
  assert.equal(hooks.relativePath('/work/a/b.js', '/work'), 'a/b.js');
});

test('a diagnostic quote carries severity, code, marked context lines and a draft', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  const document = fakeDoc(lines, '/work/src/app.ts', 'typescript');
  const range = { start: pos(5, 0), end: pos(5, 4) };
  const quote = hooks.formatDiagnosticQuote(document, range, [{ message: 'Cannot find name  "foo".', severity: 0, source: 'ts', code: { value: 2304 }, range }], '/work');
  assert.equal(quote.kind, 'diagnostic');
  assert.equal(quote.source, 'src/app.ts:6');
  assert.equal(quote.draft, 'Fix this error.');
  assert.match(quote.text, /^Error \[ts 2304\] \(L6\): Cannot find name "foo"\./);
  assert.match(quote.text, />\s+6 \| line 6/);
  assert.match(quote.text, / {2}\s+3 \| line 3/);
  assert.doesNotMatch(quote.text, /line 2\b/);
  assert.equal(hooks.formatDiagnosticQuote(document, range, []), null);
});

test('terminal quote combines command, exit code and selection; a failing exit drafts a fix', () => {
  const quote = hooks.formatTerminalQuote('  TypeError: boom\n', { commandLine: 'npm test', exitCode: 1 });
  assert.equal(quote.source, 'Terminal · npm test');
  assert.equal(quote.text, '```text\n$ npm test (exit 1)\nTypeError: boom\n```');
  assert.equal(quote.draft, 'Fix this terminal error.');
  assert.equal(hooks.formatTerminalQuote('ok', { commandLine: 'ls', exitCode: 0 }).draft, '');
  assert.equal(hooks.formatTerminalQuote('', null), null);
});

test('long snippets are truncated with a count of what was cut', () => {
  const out = hooks.truncateText('x'.repeat(4000), 100);
  assert.ok(out.startsWith('x'.repeat(100)));
  assert.match(out, /3900 more chars truncated/);
});

test('git diff: per-file falls back to staged; repo-wide prefers staged; git env is cleaned', async () => {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => {
    calls.push({ args, env: opts.env });
    cb(null, args.includes('--cached') ? 'diff --git a/x b/x\n+staged' : '');
  };
  const file = await hooks.readGitDiff('/work', '/work/x', { execFile });
  assert.equal(file.label, 'x (staged)');
  const repo = await hooks.readGitDiff('/work', '', { execFile });
  assert.equal(repo.label, 'staged changes');
  const quote = hooks.formatGitDiffQuote(repo.diff, repo.label);
  assert.equal(quote.source, 'Git diff · staged changes');
  assert.match(quote.text, /^```diff\n/);
  assert.equal(hooks.formatGitDiffQuote('  ', 'x'), null);
  const env = hooks.cleanGitEnv({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a', GIT_CONFIG_VALUE_0: 'b', PATH: '/bin' });
  assert.deepEqual(env, { PATH: '/bin' });
});

test('the Quick Fix provider only offers an action when there is a diagnostic', () => {
  class CodeAction { constructor(title, kind) { this.title = title; this.kind = kind; } }
  const vscode = { CodeAction, CodeActionKind: { QuickFix: 'quickfix' } };
  const provider = hooks.createCodeActionProvider(vscode);
  assert.deepEqual(provider.provideCodeActions({}, {}, { diagnostics: [] }), []);
  const [action] = provider.provideCodeActions({ uri: 'u' }, 'r', { diagnostics: [{ message: 'bad' }] });
  assert.equal(action.command.command, 'aiChatPanel.fixDiagnostic');
  assert.deepEqual(action.command.arguments, ['u', 'r', [{ message: 'bad' }]]);
});

test('PDF page markup keeps the page number and points the prompt at the source PDF', () => {
  assert.equal(cleanMarkup({ width: 10, height: 10, page: 0, items: [] }).page, undefined);
  const clean = cleanMarkup({ width: 800, height: 1000, page: 3, items: [{ kind: 'pen', color: '#f00', size: 4, points: [[10, 10], [200, 300]] }] });
  assert.equal(clean.page, 3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-markup-'));
  const pdf = path.join(dir, 'contract.pdf');
  const png = path.join(dir, 'contract-p3-edited.png');
  fs.writeFileSync(pdf, '%PDF-1.4');
  fs.writeFileSync(png, '');
  writeMarkup(png, pdf, clean);
  const prompt = markupPrompt(png);
  assert.match(prompt, /page 3 of .*contract\.pdf/);
  assert.match(prompt, /unmarked source PDF is at .*contract\.pdf \(page 3\)/);
});
