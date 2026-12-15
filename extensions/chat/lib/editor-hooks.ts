'use strict';
// Wave 1 native VS Code editor hooks: editor selection, diagnostic Quick Fix,
// terminal selection/last-command, and Git diff review — all feeding Clanker's
// single reply-quote bud so users point in VS Code and speak/send in one step.

const path = require('node:path');
const { execFile: defaultExecFile } = require('node:child_process');

const MAX_SNIPPET_CHARS = 3600;
const SEVERITY_LABEL = ['Error', 'Warning', 'Info', 'Hint'];

function relativePath(filePath, workspaceDir) {
  const raw = String(filePath || '');
  if (!raw) return '';
  if (workspaceDir) {
    const rel = path.relative(workspaceDir, raw);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  }
  return raw.split(path.sep).join('/');
}

function truncateText(text, max = MAX_SNIPPET_CHARS) {
  const str = String(text || '').replace(/\r\n?/g, '\n');
  if (str.length <= max) return str;
  const omitted = str.length - max;
  return `${str.slice(0, max).trimEnd()}\n… (${omitted} more chars truncated)`;
}

function lineSpanLabel(relPath, startLine, endLine) {
  if (!relPath) return startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`;
  return startLine === endLine ? `${relPath}:${startLine}` : `${relPath}:${startLine}–${endLine}`;
}

/** Build a reply-quote payload from the active VS Code text editor selection (or current line). */
function formatSelectionQuote(editor, workspaceDir = '') {
  const doc = editor?.document;
  if (!doc) return null;
  const sel = editor.selection;
  const isEmpty = !sel || (sel.start.line === sel.end.line && sel.start.character === sel.end.character);
  let startLine, endLine, rawText;
  if (isEmpty) {
    const lineIdx = sel?.active?.line ?? 0;
    const lineObj = doc.lineAt(Math.max(0, Math.min(lineIdx, Math.max(0, doc.lineCount - 1))));
    startLine = lineIdx + 1;
    endLine = startLine;
    rawText = lineObj.text;
  } else {
    startLine = sel.start.line + 1;
    // VS Code puts selection.end at column 0 of the next line when selecting whole lines.
    endLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
    rawText = doc.getText(sel);
  }
  const clean = truncateText(rawText).replace(/^\n+|\n+$/g, '');
  if (!clean.trim()) return null;
  const rel = doc.uri?.scheme === 'file' ? relativePath(doc.uri.fsPath, workspaceDir) : (doc.fileName || 'untitled');
  const lang = String(doc.languageId || '').replace(/[^a-z0-9_+-]/gi, '');
  const source = lineSpanLabel(rel, startLine, endLine);
  return {
    kind: 'code',
    source,
    path: rel,
    startLine,
    endLine,
    text: `\`\`\`${lang}\n${clean}\n\`\`\``,
  };
}

function formatDiagnosticCode(code) {
  if (code == null) return '';
  if (typeof code === 'object' && code.value != null) return String(code.value);
  return String(code);
}

/** Build a reply-quote payload from one or more VS Code diagnostics + surrounding source lines. */
function formatDiagnosticQuote(document, range, diagnostics, workspaceDir = '') {
  const list = (Array.isArray(diagnostics) ? diagnostics : []).filter((d) => d && d.message);
  if (!document || !list.length) return null;
  const primary = list[0];
  const r = primary.range || range;
  const startIdx = Math.max(0, r?.start?.line ?? 0);
  const endIdx = Math.max(startIdx, r?.end?.line ?? startIdx);
  const rel = document.uri?.scheme === 'file' ? relativePath(document.uri.fsPath, workspaceDir) : (document.fileName || 'untitled');
  const source = lineSpanLabel(rel, startIdx + 1, endIdx + 1);

  const summaryLines = list.slice(0, 6).map((d) => {
    const sev = SEVERITY_LABEL[d.severity] || 'Diagnostic';
    const tag = [d.source, formatDiagnosticCode(d.code)].filter(Boolean).join(' ');
    const lineNo = (d.range?.start?.line ?? startIdx) + 1;
    return `${sev}${tag ? ` [${tag}]` : ''} (L${lineNo}): ${String(d.message).replace(/\s+/g, ' ').trim()}`;
  });

  const ctxStart = Math.max(0, startIdx - 3);
  const ctxEnd = Math.min(Math.max(0, document.lineCount - 1), endIdx + 3);
  const codeLines = [];
  for (let i = ctxStart; i <= ctxEnd; i++) {
    const marker = i >= startIdx && i <= endIdx ? '>' : ' ';
    codeLines.push(`${marker} ${String(i + 1).padStart(4, ' ')} | ${document.lineAt(i).text}`);
  }
  const lang = String(document.languageId || '').replace(/[^a-z0-9_+-]/gi, '');
  const body = truncateText(`${summaryLines.join('\n')}\n\n\`\`\`${lang}\n${codeLines.join('\n')}\n\`\`\``);
  return {
    kind: 'diagnostic',
    source,
    path: rel,
    startLine: startIdx + 1,
    endLine: endIdx + 1,
    text: body,
    draft: 'Fix this error.',
  };
}

/** Build a reply-quote payload from terminal selection text and/or the last shell execution metadata. */
function formatTerminalQuote(selectedText, lastExec = null) {
  const clean = truncateText(String(selectedText || '').trim());
  const cmd = String(lastExec?.commandLine || '').trim();
  const hasExit = Number.isInteger(lastExec?.exitCode);
  if (!clean && !cmd) return null;
  const parts = [];
  if (cmd) parts.push(`$ ${cmd}${hasExit ? ` (exit ${lastExec.exitCode})` : ''}`);
  if (clean) parts.push(clean);
  const shortCmd = cmd.length > 42 ? `${cmd.slice(0, 41)}…` : cmd;
  return {
    kind: 'terminal',
    source: shortCmd ? `Terminal · ${shortCmd}` : 'Terminal',
    text: `\`\`\`text\n${truncateText(parts.join('\n'))}\n\`\`\``,
    draft: hasExit && lastExec.exitCode !== 0 ? 'Fix this terminal error.' : '',
  };
}

/** Build a reply-quote payload from a unified git diff. */
function formatGitDiffQuote(diffText, label = 'working tree') {
  const clean = String(diffText || '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return null;
  return {
    kind: 'diff',
    source: `Git diff · ${label}`,
    text: `\`\`\`diff\n${truncateText(clean)}\n\`\`\``,
    draft: 'Review this diff.',
  };
}

function cleanGitEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.GIT_CONFIG_COUNT;
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key];
  }
  return env;
}

function runGit(args, cwd, execFile = defaultExecFile): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 4 * 1024 * 1024, env: cleanGitEnv() }, (error, stdout) => {
      if (error) resolve('');
      else resolve(String(stdout || ''));
    });
  });
}

/** Read a unified diff for one file (unstaged, falling back to staged) or the whole repo (staged, falling back to unstaged). */
async function readGitDiff(cwd, filePath = '', { execFile = defaultExecFile } = {}) {
  if (!cwd) return { diff: '', label: '' };
  if (filePath) {
    const rel = relativePath(filePath, cwd);
    let diff = await runGit(['diff', '--no-color', '--', rel], cwd, execFile);
    let scope = rel;
    if (!diff.trim()) {
      diff = await runGit(['diff', '--no-color', '--cached', '--', rel], cwd, execFile);
      if (diff.trim()) scope = `${rel} (staged)`;
    }
    return { diff, label: scope };
  }
  let diff = await runGit(['diff', '--no-color', '--cached'], cwd, execFile);
  if (diff.trim()) return { diff, label: 'staged changes' };
  diff = await runGit(['diff', '--no-color'], cwd, execFile);
  return { diff, label: 'unstaged changes' };
}

/** VS Code CodeActionProvider offering "Fix with Clanker Controller" on any diagnostic squiggle. */
function createCodeActionProvider(vscode) {
  return {
    provideCodeActions(document, range, context) {
      const diagnostics = (context?.diagnostics || []).filter((d) => d && d.message);
      if (!diagnostics.length) return [];
      const action = new vscode.CodeAction('Fix with Clanker Controller', vscode.CodeActionKind.QuickFix);
      action.diagnostics = diagnostics;
      action.command = {
        command: 'aiChatPanel.fixDiagnostic',
        title: 'Fix with Clanker Controller',
        arguments: [document.uri, range, diagnostics],
      };
      return [action];
    },
  };
}

module.exports = {
  relativePath,
  truncateText,
  lineSpanLabel,
  formatSelectionQuote,
  formatDiagnosticQuote,
  formatTerminalQuote,
  formatGitDiffQuote,
  cleanGitEnv,
  readGitDiff,
  createCodeActionProvider,
};
