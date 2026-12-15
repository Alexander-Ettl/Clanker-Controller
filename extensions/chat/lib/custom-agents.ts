'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Parses simple YAML frontmatter (`name`, `description`, `model`, `tools`) + Markdown instructions from an `.agent.md` file. */
function parseAgentMarkdown(text, fallbackName = 'agent') {
  const raw = String(text || '').replace(/^\uFEFF/, '');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const meta: Record<string, any> = {};
  const body = (fm ? fm[2] : raw).trim();
  if (fm) {
    for (const line of fm[1].split(/\r?\n/)) {
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      meta[key] = val;
    }
  }
  const tools = meta.tools
    ? meta.tools.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
    : [];
  return {
    name: meta.name || fallbackName,
    description: meta.description || body.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.trim().slice(0, 140) || '',
    model: meta.model || '',
    tools,
    body,
  };
}

function scanAgentDir(dir, source) {
  const found = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const fallback = entry.name.replace(/\.agent\.md$/i, '').replace(/\.md$/i, '');
      const parsed = parseAgentMarkdown(fs.readFileSync(file, 'utf8'), fallback);
      found.push({ ...parsed, id: `${source}:${parsed.name.toLowerCase()}`, source, file });
    }
  } catch {}
  return found;
}

/** Discovers custom `.agent.md` / `.md` profiles across workspace `.clanker`, `.claude`, `.github`, and user `~/.clanker/agents`. */
function discoverCustomAgents({ workspaceDir = '', home = os.homedir() } = {}) {
  const dirs = [];
  if (workspaceDir) {
    dirs.push([path.join(workspaceDir, '.clanker', 'agents'), 'workspace']);
    dirs.push([path.join(workspaceDir, '.claude', 'agents'), 'claude']);
    dirs.push([path.join(workspaceDir, '.github', 'agents'), 'copilot']);
    dirs.push([path.join(workspaceDir, '.grok', 'agents'), 'grok']);
  }
  dirs.push([path.join(home, '.clanker', 'agents'), 'user']);
  dirs.push([path.join(home, '.grok', 'personas'), 'grok']);
  const byName = new Map();
  for (const [dir, source] of dirs) {
    for (const agent of scanAgentDir(dir, source)) {
      const key = agent.name.toLowerCase();
      if (!byName.has(key)) byName.set(key, agent);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function saveCustomAgent({ workspaceDir = '', home = os.homedir(), scope = 'workspace', name, description = '', model = '', tools = [], body = '' }) {
  const cleanName = String(name || '').trim().replace(/[^a-zA-Z0-9._ -]/g, '');
  if (!cleanName) throw new Error('Agent name is required.');
  const slug = cleanName.toLowerCase().replace(/\s+/g, '-');
  const dir = scope === 'user' || !workspaceDir
    ? path.join(home, '.clanker', 'agents')
    : path.join(workspaceDir, '.clanker', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${slug}.agent.md`);
  const fm = [
    '---',
    `name: ${cleanName}`,
    ...(description ? [`description: ${description}`] : []),
    ...(model ? [`model: ${model}`] : []),
    ...(tools.length ? [`tools: [${tools.join(', ')}]`] : []),
    '---',
    '',
    String(body || `You are ${cleanName}. Follow the repository conventions and stay focused on your role.`).trim(),
    '',
  ].join('\n');
  fs.writeFileSync(file, fm, 'utf8');
  return { file, name: cleanName };
}

module.exports = { parseAgentMarkdown, discoverCustomAgents, saveCustomAgent };
