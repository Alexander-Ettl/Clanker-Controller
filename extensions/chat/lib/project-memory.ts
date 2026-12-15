'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MEMORY_FILES = Object.freeze([
  { id: 'agents', label: 'AGENTS.md (Codex / Universal)', rel: 'AGENTS.md' },
  { id: 'claude', label: 'CLAUDE.md (Claude Code)', rel: 'CLAUDE.md' },
  { id: 'gemini', label: 'GEMINI.md (Antigravity / Gemini)', rel: 'GEMINI.md' },
  { id: 'copilot', label: '.github/copilot-instructions.md (Copilot)', rel: path.join('.github', 'copilot-instructions.md') },
]);

const normalize = (text) => String(text || '').replace(/\r\n/g, '\n').trim();

/** Inspects project rule files across all four providers and reports whether they match the primary source. */
function inspectMemory(workspaceDir) {
  if (!workspaceDir) return { files: [], primary: null };
  const files: Array<Record<string, any>> = MEMORY_FILES.map((spec) => {
    const file = path.join(workspaceDir, spec.rel);
    let content = '';
    let exists = false;
    try { content = fs.readFileSync(file, 'utf8'); exists = true; } catch {}
    const lines = exists && content.trim() ? content.trim().split(/\r?\n/).length : 0;
    return { ...spec, file, exists, lines, normalized: normalize(content) };
  });
  const primary = files.find((f) => f.exists && f.lines > 0) || null;
  for (const item of files) {
    item.status = !item.exists ? 'missing' : (!primary || item.normalized === primary.normalized ? 'in-sync' : 'diverged');
    delete item.normalized;
  }
  return { files, primary: primary ? { id: primary.id, rel: primary.rel, file: primary.file } : null };
}

/** Syncs the content of `sourceId` (default: first existing file) to the requested target ids. */
function syncMemory(workspaceDir, { sourceId = '', targetIds = MEMORY_FILES.map((f) => f.id) } = {}) {
  const { files, primary } = inspectMemory(workspaceDir);
  const source = files.find((f) => f.id === sourceId && f.exists) || (primary && files.find((f) => f.id === primary.id));
  if (!source) throw new Error('No project rules file exists yet. Run /init first.');
  const content = fs.readFileSync(source.file, 'utf8');
  const written = [];
  for (const target of files) {
    if (target.id === source.id || !targetIds.includes(target.id)) continue;
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.writeFileSync(target.file, content, 'utf8');
    written.push(target.rel);
  }
  return { source: source.rel, written };
}

/** Bootstraps a concise `AGENTS.md` (and optional vendor copies) by detecting the workspace's toolchain. */
function initProjectRules(workspaceDir, projectName = '', { syncAll = false } = {}) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) throw new Error('Pick a project folder before running /init.');
  const target = path.join(workspaceDir, 'AGENTS.md');
  if (fs.existsSync(target)) return { created: false, file: target, written: [] };
  const name = projectName || path.basename(workspaceDir);
  const checks = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(workspaceDir, 'package.json'), 'utf8'));
    const scripts = Object.keys(pkg.scripts || {});
    for (const s of ['check', 'lint', 'typecheck', 'test', 'build']) {
      if (scripts.includes(s)) checks.push(`\`npm run ${s}\``);
    }
  } catch {}
  if (fs.existsSync(path.join(workspaceDir, 'Cargo.toml'))) checks.push('`cargo test`');
  if (fs.existsSync(path.join(workspaceDir, 'pyproject.toml'))) checks.push('`pytest`');
  if (fs.existsSync(path.join(workspaceDir, 'go.mod'))) checks.push('`go test ./...`');

  const content = [
    `# ${name}`,
    '',
    '## Working conventions',
    '- Read existing files before editing and keep diffs focused on the task.',
    '- Never commit secrets, `.env` files, or generated dependencies.',
    ...(checks.length ? [`- Verify changes with: ${checks.join(', ')}.`] : []),
    '',
    '## Notes',
    '- Keep this file synced across providers with `/memory`.',
    '',
  ].join('\n');
  fs.writeFileSync(target, content, 'utf8');
  const written = syncAll ? syncMemory(workspaceDir, { sourceId: 'agents' }).written : [];
  return { created: true, file: target, written };
}

module.exports = { MEMORY_FILES, inspectMemory, syncMemory, initProjectRules };
