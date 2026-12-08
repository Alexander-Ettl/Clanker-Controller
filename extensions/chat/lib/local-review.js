'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { cleanGitEnv } = require('./editor-hooks.js');

const MAX_DIFF_CHARS = 48000;

const git = (args, cwd) => execFileSync('git', args, {
  cwd,
  env: cleanGitEnv(),
  encoding: 'utf8',
  timeout: 20000,
  maxBuffer: 16 * 1024 * 1024,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});

function resolveScope(cwd, rawArgs = '') {
  const arg = String(rawArgs || '').trim();
  const lower = arg.toLowerCase();
  if (lower === 'staged' || lower === '--staged' || lower === 'cached') {
    return { label: 'staged changes', diffArgs: ['diff', '--cached', '--no-color'], statArgs: ['diff', '--cached', '--stat'] };
  }
  if (lower === 'last' || lower === 'commit') {
    return { label: 'last commit (HEAD~1..HEAD)', diffArgs: ['diff', '--no-color', 'HEAD~1..HEAD'], statArgs: ['diff', '--stat', 'HEAD~1..HEAD'] };
  }
  if (lower === 'branch') {
    let base = 'main';
    for (const candidate of ['origin/main', 'main', 'origin/master', 'master']) {
      try {
        base = git(['merge-base', 'HEAD', candidate], cwd).trim();
        if (base) break;
      } catch {}
    }
    return { label: `branch diff (${base.slice(0, 12)}..HEAD)`, diffArgs: ['diff', '--no-color', `${base}..HEAD`], statArgs: ['diff', '--stat', `${base}..HEAD`] };
  }
  if (arg && !/\s/.test(arg) && !arg.startsWith('-')) {
    return { label: `diff against ${arg}`, diffArgs: ['diff', '--no-color', arg], statArgs: ['diff', '--stat', arg] };
  }
  const staged = git(['diff', '--cached', '--stat'], cwd).trim();
  if (staged) return { label: 'staged changes', diffArgs: ['diff', '--cached', '--no-color'], statArgs: ['diff', '--cached', '--stat'] };
  const working = git(['diff', '--stat'], cwd).trim();
  if (working) return { label: 'working tree changes', diffArgs: ['diff', '--no-color'], statArgs: ['diff', '--stat'] };
  return { label: 'last commit (HEAD~1..HEAD)', diffArgs: ['diff', '--no-color', 'HEAD~1..HEAD'], statArgs: ['diff', '--stat', 'HEAD~1..HEAD'] };
}

/** Builds a bounded local git-diff review prompt yielding ranked P0/P1/P2 findings. */
function buildReviewPrompt(cwd, rawArgs = '') {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: 'Pick a project folder before running /review.' };
  try {
    git(['rev-parse', '--is-inside-work-tree'], cwd);
  } catch {
    return { ok: false, error: 'This project folder is not a git repository.' };
  }
  let scope;
  let stat = '';
  let diff = '';
  try {
    scope = resolveScope(cwd, rawArgs);
    stat = git(scope.statArgs, cwd).trim();
    diff = git(scope.diffArgs, cwd);
  } catch (error) {
    return { ok: false, error: `Could not read git diff: ${String(error.stderr || error.message || error).trim().split('\n')[0]}` };
  }
  if (!diff.trim()) return { ok: false, error: `No changes found for ${scope.label}.` };
  const truncated = diff.length > MAX_DIFF_CHARS;
  const body = truncated ? `${diff.slice(0, MAX_DIFF_CHARS)}\n\n[diff truncated at ${MAX_DIFF_CHARS} chars]` : diff;
  const focus = /\s/.test(String(rawArgs || '').trim()) ? `\nFocus requested: ${String(rawArgs).trim()}\n` : '';
  const prompt = [
    `Review the local git diff (${scope.label}) and report concrete issues ranked by severity:`,
    '- **P0** (critical bugs, data loss, security, crashes)',
    '- **P1** (logic bugs, broken edge cases, regressions)',
    '- **P2** (maintainability, missing tests, minor polish)',
    'For each finding cite file path and line, explain why it breaks, and give a concise fix. If nothing consequential is wrong, say so briefly. Do not edit files unless asked.',
    focus.trim(),
    '',
    '```text',
    stat,
    '```',
    '',
    '```diff',
    body.trim(),
    '```',
  ].filter((line, i, arr) => line !== '' || arr[i - 1] !== '').join('\n');
  return { ok: true, label: scope.label, truncated, prompt };
}

module.exports = { buildReviewPrompt, MAX_DIFF_CHARS };
