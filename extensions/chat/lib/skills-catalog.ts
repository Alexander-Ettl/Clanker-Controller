'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extensionRoot } = require('./paths.ts');

const ALL_PROVIDERS = ['claude', 'codex', 'gemini', 'copilot', 'grok'];
const PROVIDER_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Antigravity',
  copilot: 'GitHub Copilot',
  grok: 'Grok',
};
const ORIGIN_PRIORITY = { workspace: 0, user: 1, bundled: 2, builtin: 3 };
const BUILTIN_AUTHORS = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  gemini: 'Google Antigravity',
  copilot: 'GitHub',
  grok: 'xAI',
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

function parseNestedListField(frontmatter, section, keyPattern) {
  const raw = parseNestedScalarField(frontmatter, section, keyPattern);
  if (!raw) return [];
  const inner = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  return inner.split(',').map(unquote).filter(Boolean);
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function readEnabledCodexPlugins(configFile) {
  try {
    const text = fs.readFileSync(configFile, 'utf8');
    const enabled = [];
    const lines = text.split(/\r?\n/);
    let current = null;
    for (const line of lines) {
      const section = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
      if (section) {
        const pluginMatch = /^plugins\.(?:"([^"]+)"|'([^']+)'|([^\s.]+))$/.exec(section[1].trim());
        current = pluginMatch ? (pluginMatch[1] || pluginMatch[2] || pluginMatch[3]) : null;
        continue;
      }
      if (!current) continue;
      const flag = /^\s*enabled\s*=\s*(true|false)\b/i.exec(line);
      if (flag) {
        if (flag[1].toLowerCase() === 'true') enabled.push(current);
        current = null;
      }
    }
    return [...new Set(enabled)];
  } catch {
    return [];
  }
}

function latestVersionDir(pluginRoot) {
  let entries;
  try {
    entries = fs.readdirSync(pluginRoot, { withFileTypes: true });
  } catch {
    return '';
  }
  const versions = entries
    .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink()))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  for (let i = versions.length - 1; i >= 0; i--) {
    const candidate = path.join(pluginRoot, versions[i], 'skills');
    try {
      if (fs.statSync(candidate).isDirectory()) return path.join(pluginRoot, versions[i]);
    } catch { /* try previous version */ }
  }
  return '';
}

function scanDirectPluginSkillRoots(pluginsDir, provider, skip = new Set()) {
  if (!pluginsDir) return [];
  let entries;
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const roots = [];
  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('.') || skip.has(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillsDir = path.join(pluginsDir, entry.name, 'skills');
    try {
      if (fs.statSync(skillsDir).isDirectory()) {
        roots.push({ dir: skillsDir, origin: 'user', provider, plugin: entry.name });
      }
    } catch { /* no skills dir */ }
  }
  return roots;
}

const CODEX_BUILTIN_MARKETPLACES = new Set(['openai-bundled', 'openai-primary-runtime']);

function discoverPluginSkillRoots({ workspaceDir = '', home = os.homedir(), claudeHome, codexHome, geminiHome, copilotHome, grokHome }) {
  const roots = [];
  const seen = new Set();
  const pushRoot = (root) => {
    if (!root?.dir) return;
    const key = `${root.provider || ''}:${path.resolve(root.dir)}`;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(root);
  };

  // Claude Code plugins: enabledPlugins in user/workspace settings resolved via installed_plugins.json.
  const claudeSettingsFiles = [
    path.join(claudeHome, 'settings.json'),
    path.join(claudeHome, 'settings.local.json'),
  ];
  if (workspaceDir) {
    claudeSettingsFiles.push(
      path.join(workspaceDir, '.claude', 'settings.json'),
      path.join(workspaceDir, '.claude', 'settings.local.json'),
    );
  }
  const claudeEnabled = new Set<string>();
  for (const file of claudeSettingsFiles) {
    for (const [name, value] of Object.entries(readJsonSafe(file)?.enabledPlugins || {})) {
      if (value === true) claudeEnabled.add(name);
      else if (value === false) claudeEnabled.delete(name);
    }
  }
  const installedClaude = readJsonSafe(path.join(claudeHome, 'plugins', 'installed_plugins.json'))?.plugins || {};
  for (const pluginKey of claudeEnabled) {
    const records = Array.isArray(installedClaude[pluginKey]) ? installedClaude[pluginKey] : [];
    const installPath = records.find((item) => item?.installPath)?.installPath;
    if (installPath) {
      pushRoot({ dir: path.join(installPath, 'skills'), origin: 'user', provider: 'claude', plugin: pluginKey, pluginRoot: installPath });
    }
  }
  for (const root of scanDirectPluginSkillRoots(path.join(claudeHome, 'plugins'), 'claude', new Set(['cache', 'marketplaces']))) {
    pushRoot(root);
  }

  // Codex plugins: enabled [plugins."name@marketplace"] in config.toml resolved via plugins/cache/<marketplace>/<name>/<ver>/skills.
  const codexEnabled = readEnabledCodexPlugins(path.join(codexHome, 'config.toml'));
  for (const pluginKey of codexEnabled) {
    const at = pluginKey.lastIndexOf('@');
    if (at <= 0 || at >= pluginKey.length - 1) continue;
    const pluginName = pluginKey.slice(0, at);
    const marketplace = pluginKey.slice(at + 1);
    if (!pluginName || !marketplace || /[\\/]|^\.\.?$/.test(pluginName) || /[\\/]|^\.\.?$/.test(marketplace)) continue;
    const versionDir = latestVersionDir(path.join(codexHome, 'plugins', 'cache', marketplace, pluginName));
    if (!versionDir) continue;
    const origin = CODEX_BUILTIN_MARKETPLACES.has(marketplace) ? 'builtin' : 'user';
    pushRoot({ dir: path.join(versionDir, 'skills'), origin, provider: 'codex', plugin: pluginKey, pluginRoot: versionDir });
  }
  for (const root of scanDirectPluginSkillRoots(path.join(codexHome, 'plugins'), 'codex', new Set(['cache']))) {
    pushRoot(root);
  }

  // Antigravity / Gemini & GitHub Copilot installed plugins.
  for (const dir of [
    path.join(geminiHome, 'installed-plugins'),
    path.join(home, '.gemini', 'antigravity-cli', 'installed-plugins'),
  ]) {
    for (const root of scanDirectPluginSkillRoots(dir, 'gemini')) pushRoot(root);
  }
  for (const root of scanDirectPluginSkillRoots(path.join(copilotHome, 'installed-plugins'), 'copilot')) {
    pushRoot(root);
  }
  if (grokHome) {
    for (const root of scanDirectPluginSkillRoots(path.join(grokHome, 'installed-plugins'), 'grok')) {
      pushRoot(root);
    }
  }

  return roots;
}

function parseLicenseAuthor(skillFile, extraDirs = []) {
  try {
    const dirs = [path.dirname(skillFile), ...extraDirs.filter(Boolean)];
    for (const dir of dirs) {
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
    }
  } catch { /* ignore unreadable license */ }
  return '';
}

function safeHttpUrl(value) {
  const raw = String(value || '').trim();
  return /^https?:\/\/\S+$/i.test(raw) ? raw : '';
}

function parseSkillFrontmatter(file) {
  try { return parseSkillText(fs.readFileSync(file, 'utf8')); }
  catch { return {}; }
}

function parseSkillText(source) {
  const head = source.slice(0, 6000);
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
  if (!fm) return {};
  const body = fm[1];
  const providers = parseListField(body, 'providers|agents')
    .map((item) => item.toLowerCase())
    .map((item) => (item === 'antigravity' ? 'gemini' : item === 'github-copilot' ? 'copilot' : item === 'xai' ? 'grok' : item))
    .filter((item) => ALL_PROVIDERS.includes(item));
  const models = parseListField(body, 'models|model');
  const replaces = [
    ...parseListField(body, 'replaces|aliases|formerly|previous-names'),
    ...parseNestedListField(body, 'metadata', 'replaces|aliases|formerly|previous-names'),
  ];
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
    replaces: [...new Set(replaces)],
  };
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

function skillHomes(home, env) {
  return {
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    codex: env.CODEX_HOME || path.join(home, '.codex'),
    gemini: path.join(home, '.gemini', 'config'),
    copilot: env.COPILOT_HOME || path.join(home, '.copilot'),
    grok: env.GROK_HOME || path.join(home, '.grok'),
  };
}

function skillRoots({
  workspaceDir = '',
  home = os.homedir(),
  env = process.env,
  bundledDir = path.join(extensionRoot(), 'skills'),
} = {}) {
  const { claude: claudeHome, codex: codexHome, gemini: geminiHome, copilot: copilotHome, grok: grokHome } = skillHomes(home, env);
  return [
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
    { dir: workspaceDir && path.join(workspaceDir, '.grok', 'skills'), origin: 'workspace', provider: 'grok' },
    { dir: path.join(grokHome, 'skills'), origin: 'user', provider: 'grok' },
    ...discoverPluginSkillRoots({ workspaceDir, home, claudeHome, codexHome, geminiHome, copilotHome, grokHome }),
  ];
}

/** Existing skill directories (plus real directories of pinned skills) worth watching for live add/rename/delete updates. */
function skillWatchDirs({ workspaceDir = '', home = os.homedir(), env = process.env, bundledDir = path.join(extensionRoot(), 'skills'), pinnedFiles = [] } = {}) {
  const dirs = new Set();
  const addDir = (dir) => {
    if (!dir) return;
    try {
      if (!fs.statSync(dir).isDirectory()) return;
      dirs.add(path.resolve(dir));
      const real = fs.realpathSync(dir);
      if (real && fs.statSync(real).isDirectory()) dirs.add(real);
    } catch { /* missing or unreadable */ }
  };
  for (const root of skillRoots({ workspaceDir, home, env, bundledDir })) {
    if (root.origin === 'builtin' || root.origin === 'bundled') continue;
    addDir(root.dir);
  }
  for (const file of pinnedFiles || []) {
    if (!file) continue;
    addDir(path.dirname(file));
    try {
      const realFile = fs.realpathSync(file);
      const realSkillDir = path.dirname(realFile);
      addDir(realSkillDir);
      addDir(path.dirname(realSkillDir));
    } catch { /* ignore */ }
  }
  return [...dirs];
}

function discoverSkills({
  workspaceDir = '',
  teamSkillRoots = [],
  home = os.homedir(),
  env = process.env,
  bundledDir = path.join(extensionRoot(), 'skills'),
} = {}) {
  const roots = skillRoots({ workspaceDir, home, env, bundledDir });
  roots.push(...teamSkillRoots.map(dir => ({ dir, origin: 'team', shared: true })));

  const byKey = new Map();
  for (const root of roots) {
    for (const entry of scanSkillDir(root.dir)) {
      const meta = parseSkillFrontmatter(entry.file);
      const name = meta.name || entry.dirName;
      const key = name.toLowerCase();
      let record = byKey.get(key);
      if (record && root.origin === 'team') continue;
      if (!record) {
        record = {
          name,
          description: meta.description || '',
          author: meta.author || '',
          authorUrl: meta.authorUrl || '',
          argumentHint: meta.argumentHint || '',
          disableSlashCommand: root.origin === 'team' || Boolean(meta.disableSlashCommand),
          disableModelInvocation: Boolean(meta.disableModelInvocation),
          file: entry.file,
          origin: root.origin,
          plugin: root.plugin || '',
          pluginRoot: root.pluginRoot || '',
          shared: Boolean(root.shared),
          nativeShared: Boolean(root.shared) && root.origin !== 'bundled' && root.origin !== 'team',
          providers: new Set(),
          explicitProviders: new Set(),
          models: new Set(),
          replaces: new Set(),
        };
        byKey.set(key, record);
      } else {
        if (!record.description && meta.description) record.description = meta.description;
        if (!record.author && meta.author) record.author = meta.author;
        if (!record.authorUrl && meta.authorUrl) record.authorUrl = meta.authorUrl;
        if (!record.argumentHint && meta.argumentHint) record.argumentHint = meta.argumentHint;
        if (!record.plugin && root.plugin) record.plugin = root.plugin;
        if (!record.pluginRoot && root.pluginRoot) record.pluginRoot = root.pluginRoot;
        if (meta.disableSlashCommand) record.disableSlashCommand = true;
        if (meta.disableModelInvocation) record.disableModelInvocation = true;
        if (root.shared) record.shared = true;
        if (root.shared && root.origin !== 'bundled' && root.origin !== 'team') record.nativeShared = true;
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
      for (const r of meta.replaces || []) record.replaces.add(r);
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
    if (!author) author = parseLicenseAuthor(record.file, [record.pluginRoot]);
    if (!author && record.origin === 'bundled') author = 'Clanker Controller';

    const nativeProviders = record.nativeShared ? [...ALL_PROVIDERS] : ALL_PROVIDERS.filter((id) => discovered.includes(id));
    const replaces = [...record.replaces];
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
      ...(record.plugin ? { plugin: record.plugin } : {}),
      ...(replaces.length ? { replaces } : {}),
      scope,
      providers,
      nativeProviders,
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

function extractAttachedSkillNames(text) {
  const lines = String(text || '').split(/\r?\n/);
  const names = [];
  for (const line of lines) {
    const match = /^use skill (.+)$/.exec(line.trim());
    if (!match) break;
    const name = match[1].trim();
    if (name && !names.some((item) => item.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  return names;
}

/**
 * When a user attaches a skill chip ("use skill <name>") and sends to an agent that does not
 * natively see that skill in its own folders/plugins, inject the exact SKILL.md path so any
 * agent (Claude, Codex, Antigravity) can immediately read and follow it.
 */
function resolveAttachedSkillNotes(text, agent, discoverOpts = {}) {
  const attached = extractAttachedSkillNames(text);
  if (!attached.length) return '';
  const { skills } = discoverSkills(discoverOpts);
  const byKey = new Map(skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const lines = [];
  for (const name of attached) {
    const skill = byKey.get(name.toLowerCase());
    if (!skill?.file) continue;
    const native = Array.isArray(skill.nativeProviders)
      ? skill.nativeProviders
      : (skill.origin !== 'team' && skill.origin !== 'bundled' ? skill.providers : []);
    if (agent && Array.isArray(native) && native.includes(agent)) continue;
    lines.push(`Attached skill "${skill.name}": read and follow its instructions at ${skill.file} (skill folder: ${path.dirname(skill.file)}).`);
  }
  return lines.join('\n');
}

module.exports = {
  ALL_PROVIDERS,
  PROVIDER_LABELS,
  parseSkillFrontmatter,
  parseSkillText,
  skillHomes,
  skillWatchDirs,
  buildSkillCalls,
  discoverSkills,
  extractAttachedSkillNames,
  resolveAttachedSkillNotes,
  readEnabledCodexPlugins,
};
