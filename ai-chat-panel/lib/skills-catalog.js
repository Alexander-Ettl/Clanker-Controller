'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ALL_PROVIDERS = ['claude', 'codex', 'gemini', 'copilot'];
const PROVIDER_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Antigravity',
  copilot: 'GitHub Copilot',
};
const ORIGIN_PRIORITY = { workspace: 0, user: 1, bundled: 2, builtin: 3 };
const BUILTIN_AUTHORS = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  gemini: 'Google Antigravity',
  copilot: 'GitHub',
};

function unquote(value) {
  return String(value || '').trim().replace(/^["']|["']$/g, '').trim();
}

function parseListField(frontmatter, keyPattern) {
  const match = new RegExp(`^(?:${keyPattern}):[ \\t]*([^\\r\\n]*)`, 'm').exec(frontmatter);
  if (!match) return [];
  const raw = match[1].trim();
  if (raw) {
    const inner = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
    return inner.split(',').map(unquote).filter(Boolean);
  }
  const rest = frontmatter.slice(match.index + match[0].length);
  const items = [];
  for (const line of rest.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const item = /^[ \t]+-\s*(.+)$/.exec(line);
    if (item) items.push(unquote(item[1]));
    else break;
  }
  return items;
}

function parseScalarField(frontmatter, keyPattern) {
  const match = new RegExp(`^(?:${keyPattern}):[ \\t]*([^\\r\\n]*)`, 'm').exec(frontmatter);
  if (!match) return '';
  let val = unquote(match[1]);
  if (/^[>|][+-]?$/.test(val)) {
    const rest = frontmatter.slice(match.index + match[0].length);
    const lines = [];
    for (const line of rest.split(/\r?\n/)) {
      if (/^[ \t]+/.test(line)) lines.push(line.trim());
      else if (line.trim() === '') continue;
      else break;
    }
    val = lines.join(' ');
  }
  return val;
}

function parseNestedScalarField(frontmatter, section, keyPattern) {
  const match = new RegExp(`^${section}:[ \\t]*$`, 'm').exec(frontmatter);
  if (!match) return '';
  const rest = frontmatter.slice(match.index + match[0].length);
  const re = new RegExp(`^[ \\t]+(?:${keyPattern}):[ \\t]*([^\\r\\n]*)`);
  for (const line of rest.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^[ \t]+/.test(line)) break;
    const hit = re.exec(line);
    if (hit) return unquote(hit[1]);
  }
  return '';
}

function parseLicenseAuthor(skillFile) {
  try {
    const dir = path.dirname(skillFile);
    for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
      const licPath = path.join(dir, name);
      if (!fs.existsSync(licPath)) continue;
      const head = fs.readFileSync(licPath, 'utf8').slice(0, 1200);
      const m = /^[ \t]*Copyright\s+(?:\(c\)|©)?\s*\d{4}(?:\s*[-–]\s*\d{4})?\s+([^\r\n.,]+)/im.exec(head);
      if (m) {
        const holder = m[1].replace(/\s*All rights reserved.*$/i, '').trim();
        if (holder && !/^\[.*\]$/.test(holder)) return holder;
      }
    }
  } catch { /* ignore unreadable license */ }
  return '';
}

function safeHttpUrl(value) {
  const raw = String(value || '').trim();
  return /^https?:\/\/\S+$/i.test(raw) ? raw : '';
}

function parseSkillFrontmatter(file) {
  try {
    const head = fs.readFileSync(file, 'utf8').slice(0, 6000);
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
    if (!fm) return {};
    const body = fm[1];
    const providers = parseListField(body, 'providers|agents')
      .map((item) => item.toLowerCase())
      .map((item) => (item === 'antigravity' ? 'gemini' : item === 'github-copilot' ? 'copilot' : item))
      .filter((item) => ALL_PROVIDERS.includes(item));
    const models = parseListField(body, 'models|model');
    const author = parseScalarField(body, 'author|creator|credit')
      || parseNestedScalarField(body, 'metadata', 'author|creator|credit');
    const authorUrl = safeHttpUrl(
      parseScalarField(body, 'author-url|source|origin|homepage|repository|url')
      || parseNestedScalarField(body, 'metadata', 'author-url|source|origin|homepage|repository|url'),
    );
    return {
      name: parseScalarField(body, 'name'),
      description: parseScalarField(body, 'description'),
      author,
      authorUrl,
      argumentHint: parseScalarField(body, 'argument-hint'),
      disableSlashCommand: /^true$/i.test(parseScalarField(body, 'disable-slash-command')),
      disableModelInvocation: /^true$/i.test(parseScalarField(body, 'disable-model-invocation')),
      providers: [...new Set(providers)],
      models: [...new Set(models)],
    };
  } catch {
    return {};
  }
}

function scanSkillDir(dir) {
  if (!dir) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const file = path.join(dir, entry.name, 'SKILL.md');
    try {
      if (!fs.statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    found.push({ dirName: entry.name, file });
  }
  return found;
}

function buildSkillCalls(skill) {
  const hint = skill.argumentHint ? ` ${skill.argumentHint}` : '';
  const mention = `use the ${skill.name} skill`;
  if (skill.disableSlashCommand) {
    return {
      calls: [{ command: mention, note: 'Mention in prompt' }],
      insert: `Use the ${skill.name} skill: `,
      insertByAgent: {},
    };
  }
  if (skill.scope === 'global') {
    return {
      calls: [
        { command: `/${skill.name}${hint}`, note: 'Claude · Antigravity · Copilot' },
        { command: `$${skill.name}`, note: 'Codex' },
      ],
      insert: `/${skill.name} `,
      insertByAgent: { codex: `$${skill.name} ` },
    };
  }
  const slashProviders = skill.providers.filter((id) => id !== 'codex');
  const hasCodex = skill.providers.includes('codex');
  const calls = [];
  if (slashProviders.length) {
    calls.push({
      command: `/${skill.name}${hint}`,
      note: slashProviders.map((id) => PROVIDER_LABELS[id] || id).join(' · '),
    });
  }
  if (hasCodex) {
    calls.push({ command: `$${skill.name}`, note: PROVIDER_LABELS.codex });
  }
  if (!calls.length) {
    calls.push({ command: mention, note: 'Mention in prompt' });
  }
  return {
    calls,
    insert: slashProviders.length ? `/${skill.name} ` : hasCodex ? `$${skill.name} ` : `Use the ${skill.name} skill: `,
    insertByAgent: hasCodex ? { codex: `$${skill.name} ` } : {},
  };
}

function discoverSkills({
  workspaceDir = '',
  home = os.homedir(),
  env = process.env,
  bundledDir = path.resolve(__dirname, '..', 'skills'),
} = {}) {
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  const geminiHome = path.join(home, '.gemini', 'config');
  const copilotHome = env.COPILOT_HOME || path.join(home, '.copilot');

  const roots = [
    { dir: workspaceDir && path.join(workspaceDir, '.agents', 'skills'), origin: 'workspace', shared: true },
    { dir: workspaceDir && path.join(workspaceDir, '.agent', 'skills'), origin: 'workspace', shared: true },
    { dir: path.join(home, '.agents', 'skills'), origin: 'user', shared: true },
    { dir: bundledDir, origin: 'bundled', shared: true },
    { dir: workspaceDir && path.join(workspaceDir, '.claude', 'skills'), origin: 'workspace', provider: 'claude' },
    { dir: path.join(claudeHome, 'skills'), origin: 'user', provider: 'claude' },
    { dir: workspaceDir && path.join(workspaceDir, '.codex', 'skills'), origin: 'workspace', provider: 'codex' },
    { dir: path.join(codexHome, 'skills'), origin: 'user', provider: 'codex' },
    { dir: path.join(codexHome, 'skills', '.system'), origin: 'builtin', provider: 'codex' },
    { dir: workspaceDir && path.join(workspaceDir, '.gemini', 'skills'), origin: 'workspace', provider: 'gemini' },
    { dir: path.join(geminiHome, 'skills'), origin: 'user', provider: 'gemini' },
    { dir: path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), origin: 'builtin', provider: 'gemini' },
    { dir: workspaceDir && path.join(workspaceDir, '.github', 'skills'), origin: 'workspace', provider: 'copilot' },
    { dir: path.join(copilotHome, 'skills'), origin: 'user', provider: 'copilot' },
  ];

  const byKey = new Map();
  for (const root of roots) {
    for (const entry of scanSkillDir(root.dir)) {
      const meta = parseSkillFrontmatter(entry.file);
      const name = meta.name || entry.dirName;
      const key = name.toLowerCase();
      let record = byKey.get(key);
      if (!record) {
        record = {
          name,
          description: meta.description || '',
          author: meta.author || '',
          authorUrl: meta.authorUrl || '',
          argumentHint: meta.argumentHint || '',
          disableSlashCommand: Boolean(meta.disableSlashCommand),
          disableModelInvocation: Boolean(meta.disableModelInvocation),
          file: entry.file,
          origin: root.origin,
          shared: Boolean(root.shared),
          providers: new Set(),
          explicitProviders: new Set(),
          models: new Set(),
        };
        byKey.set(key, record);
      } else {
        if (!record.description && meta.description) record.description = meta.description;
        if (!record.author && meta.author) record.author = meta.author;
        if (!record.authorUrl && meta.authorUrl) record.authorUrl = meta.authorUrl;
        if (!record.argumentHint && meta.argumentHint) record.argumentHint = meta.argumentHint;
        if (meta.disableSlashCommand) record.disableSlashCommand = true;
        if (meta.disableModelInvocation) record.disableModelInvocation = true;
        if (root.shared) record.shared = true;
        if ((ORIGIN_PRIORITY[root.origin] ?? 9) < (ORIGIN_PRIORITY[record.origin] ?? 9)) {
          record.origin = root.origin;
          record.file = entry.file;
          if (meta.author) record.author = meta.author;
          if (meta.authorUrl) record.authorUrl = meta.authorUrl;
        }
      }
      if (root.provider) record.providers.add(root.provider);
      for (const p of meta.providers || []) record.explicitProviders.add(p);
      for (const m of meta.models || []) record.models.add(m);
    }
  }

  const skills = [];
  for (const record of byKey.values()) {
    const models = [...record.models];
    const explicit = [...record.explicitProviders];
    const discovered = [...record.providers];
    let scope;
    let providers;
    if (models.length) {
      scope = 'model';
      providers = explicit.length ? explicit : (record.shared ? [...ALL_PROVIDERS] : discovered);
    } else if (explicit.length) {
      providers = ALL_PROVIDERS.filter((id) => explicit.includes(id));
      scope = providers.length >= ALL_PROVIDERS.length ? 'global' : 'provider';
    } else if (record.shared || discovered.length > 1) {
      scope = 'global';
      providers = record.shared ? [...ALL_PROVIDERS] : ALL_PROVIDERS.filter((id) => discovered.includes(id));
    } else {
      scope = 'provider';
      providers = discovered.length ? discovered : [...ALL_PROVIDERS];
    }

    let author = record.author;
    if (!author && record.origin === 'builtin') {
      const builtinVendor = discovered.map((id) => BUILTIN_AUTHORS[id]).filter(Boolean);
      if (builtinVendor.length) author = [...new Set(builtinVendor)].join(' · ');
    }
    if (!author) author = parseLicenseAuthor(record.file);
    if (!author && record.origin === 'bundled') author = 'Clanker Controller';

    const base = {
      name: record.name,
      description: record.description,
      author,
      authorUrl: record.authorUrl,
      argumentHint: record.argumentHint,
      disableSlashCommand: record.disableSlashCommand,
      disableModelInvocation: record.disableModelInvocation,
      file: record.file,
      origin: record.origin,
      scope,
      providers,
      models,
    };
    skills.push({ ...base, ...buildSkillCalls(base) });
  }

  const scopeRank = { global: 0, model: 1, provider: 2 };
  skills.sort((a, b) => (
    (scopeRank[a.scope] - scopeRank[b.scope])
    || ((ORIGIN_PRIORITY[a.origin] ?? 9) - (ORIGIN_PRIORITY[b.origin] ?? 9))
    || a.name.localeCompare(b.name)
  ));

  const byProvider = Object.fromEntries(ALL_PROVIDERS.map((id) => [id, 0]));
  for (const skill of skills) {
    if (skill.scope === 'provider') {
      for (const id of skill.providers) if (id in byProvider) byProvider[id] += 1;
    }
  }
  return {
    skills,
    summary: {
      total: skills.length,
      global: skills.filter((s) => s.scope === 'global').length,
      provider: skills.filter((s) => s.scope === 'provider').length,
      model: skills.filter((s) => s.scope === 'model').length,
      workspace: skills.filter((s) => s.origin === 'workspace').length,
      byProvider,
    },
  };
}

module.exports = { ALL_PROVIDERS, PROVIDER_LABELS, parseSkillFrontmatter, buildSkillCalls, discoverSkills };
