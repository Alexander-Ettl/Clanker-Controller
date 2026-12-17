'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readEnabledCodexPlugins } = require('./skills-catalog.ts');
const {
  CONNECTOR_CATEGORIES,
  HARNESS_CONNECTOR_PAGES,
  FEATURED_CONNECTORS,
  humanizeExtensionName,
  humanizeMarketplaceSource,
} = require('./mcp-catalog.ts');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function unquoteTomlString(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      return s.startsWith('"') ? JSON.parse(s) : s.slice(1, -1);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function parseTomlStringArray(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('[') || !s.endsWith(']')) return [];
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch { /* fall back to simple regex */ }
  const out = [];
  for (const m of s.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)) {
    out.push(m[1] !== undefined ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : (m[2] || ''));
  }
  return out;
}

function readTomlMcpServersDetailed(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const servers = new Map();
  let current = null;
  let inSubtable = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      const sec = header[1].trim();
      const mcpMatch = sec.match(/^mcp_servers\.(.+)$/);
      if (mcpMatch) {
        const rest = mcpMatch[1].trim();
        // Match quoted or bare server name, optionally followed by .env / .http_headers
        const nameMatch = rest.match(/^(?:"([^"]+)"|'([^']+)'|([^.\s]+))(\..+)?$/);
        if (nameMatch) {
          const name = (nameMatch[1] || nameMatch[2] || nameMatch[3] || '').trim();
          const sub = nameMatch[4] || '';
          if (name) {
            if (!servers.has(name)) servers.set(name, { name, url: '', command: '', args: [], enabled: true });
            current = servers.get(name);
            inSubtable = Boolean(sub);
            continue;
          }
        }
      }
      current = null;
      inSubtable = false;
      continue;
    }
    if (!current || inSubtable) continue;
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].replace(/\s+#.*$/, '').trim();
    if (key === 'url') current.url = unquoteTomlString(val);
    else if (key === 'command') current.command = unquoteTomlString(val);
    else if (key === 'args') current.args = parseTomlStringArray(val);
    else if (key === 'enabled') current.enabled = val !== 'false';
  }
  return [...servers.values()];
}

function readCodexMcpServers(file) {
  return readTomlMcpServersDetailed(file).map((s) => s.name);
}

function readCodexPluginStates(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return new Map(); }
  const out = new Map();
  let current = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[plugins\.(?:"([^"]+)"|'([^']+)'|([^\]]+))\]$/);
    if (header) {
      current = (header[1] || header[2] || header[3] || '').trim();
      if (current && !out.has(current)) out.set(current, true);
      continue;
    }
    if (line.startsWith('[')) { current = ''; continue; }
    if (!current) continue;
    const m = line.match(/^enabled\s*=\s*(true|false)\b/);
    if (m) out.set(current, m[1] === 'true');
  }
  return out;
}

function scanPluginDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink() || e.name.endsWith('.json')))
      .map((e) => e.name.replace(/\.json$/i, ''));
  } catch {
    return [];
  }
}

function configPaths({ workspaceDir = '', home = os.homedir(), env = process.env, geminiHome: geminiAccountHome = home } = {}) {
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  const geminiHome = path.join(geminiAccountHome, '.gemini', 'antigravity-cli');
  const copilotHome = env.COPILOT_HOME || path.join(home, '.copilot');
  const grokHome = env.GROK_HOME || path.join(home, '.grok');
  return {
    workspaceMcp: workspaceDir ? path.join(workspaceDir, '.mcp.json') : '',
    claudeMcp: path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json'),
    claudeSettings: path.join(claudeHome, 'settings.json'),
    claudePluginsDir: path.join(claudeHome, 'plugins'),
    codexConfig: path.join(codexHome, 'config.toml'),
    codexPlugins: path.join(codexHome, 'plugins'),
    geminiSettings: path.join(geminiHome, 'settings.json'),
    geminiLegacyConfig: path.join(geminiAccountHome, '.gemini', 'config', 'config.json'),
    copilotMcp: path.join(copilotHome, 'mcp-config.json'),
    copilotPlugins: path.join(copilotHome, 'installed-plugins'),
    grokConfig: path.join(grokHome, 'config.toml'),
    grokPlugins: path.join(grokHome, 'installed-plugins'),
  };
}

function friendlyTargetSummary(transport, url, command, args) {
  if (url) {
    try {
      const parsed = new URL(url);
      return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    } catch {
      return url;
    }
  }
  if (!command) return '';
  const bin = path.basename(command);
  const argList = Array.isArray(args) ? args : [];
  if ((bin === 'npx' || bin === 'uvx' || bin === 'bunx') && argList.length) {
    const pkg = argList.find((a) => !String(a).startsWith('-')) || argList[0];
    return `${bin} ${pkg}`;
  }
  if (/^python/i.test(bin) && argList[0]) {
    return `${bin} ${path.basename(String(argList[0]))}`;
  }
  return bin;
}

function discoverCliExtensions(opts: Record<string, any> = {}) {
  const paths = configPaths(opts);
  const mcps = [];
  const plugins = [];

  const addMcpObject = (obj, provider, file) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [name, cfg] of Object.entries(obj) as [string, Record<string, any>][]) {
      if (!name || !cfg || typeof cfg !== 'object') continue;
      const transport = cfg.type || (cfg.url ? 'http' : 'stdio');
      const command = typeof cfg.command === 'string' ? cfg.command : '';
      const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
      const url = typeof cfg.url === 'string' ? cfg.url : '';
      mcps.push({
        name,
        displayName: humanizeExtensionName(name),
        provider,
        file,
        transport,
        url,
        command,
        args,
        enabled: cfg.disabled === true || cfg.enabled === false ? false : true,
        target: url || [command, ...args].filter(Boolean).join(' '),
        summary: friendlyTargetSummary(transport, url, command, args),
      });
    }
  };

  if (paths.workspaceMcp) addMcpObject(readJson(paths.workspaceMcp)?.mcpServers, 'workspace', paths.workspaceMcp);
  const claudeJson = readJson(paths.claudeMcp);
  addMcpObject(claudeJson?.mcpServers, 'claude', paths.claudeMcp);
  const workspace = opts.workspaceDir;
  const resolved = workspace ? path.resolve(workspace) : '';
  const local = resolved && (claudeJson?.projects?.[resolved] || claudeJson?.projects?.[resolved.split(path.sep).join('/')]);
  addMcpObject(local?.mcpServers, 'claude (local)', paths.claudeMcp);

  const settingsFiles = [paths.claudeSettings, path.join(path.dirname(paths.claudeSettings), 'settings.local.json')];
  if (workspace) settingsFiles.push(...['settings.json', 'settings.local.json'].map((file) => path.join(workspace, '.claude', file)));
  const enabled = new Map();
  for (const file of settingsFiles) {
    for (const [name, value] of Object.entries(readJson(file)?.enabledPlugins || {})) {
      if (value === true) enabled.set(name, file);
      if (value === false) enabled.delete(name);
    }
  }
  for (const [name, file] of enabled) plugins.push({ name, provider: 'claude', file, enabled: true });

  for (const srv of readTomlMcpServersDetailed(paths.codexConfig)) {
    const transport = srv.url ? 'http' : (srv.command ? 'stdio' : 'toml');
    mcps.push({
      name: srv.name,
      displayName: humanizeExtensionName(srv.name),
      provider: 'codex',
      file: paths.codexConfig,
      transport,
      url: srv.url,
      command: srv.command,
      args: srv.args,
      enabled: srv.enabled !== false,
      target: srv.url || [srv.command, ...srv.args].filter(Boolean).join(' ') || paths.codexConfig,
      summary: friendlyTargetSummary(transport, srv.url, srv.command, srv.args),
    });
  }
  const codexPluginNames = new Set(readEnabledCodexPlugins(paths.codexConfig));
  for (const name of codexPluginNames) {
    plugins.push({ name, provider: 'codex', file: paths.codexConfig, enabled: true });
  }
  for (const name of scanPluginDirs(paths.codexPlugins)) {
    if (name === 'cache' || codexPluginNames.has(name)) continue;
    plugins.push({ name, provider: 'codex', file: path.join(paths.codexPlugins, name), enabled: true });
  }

  const geminiSettings = readJson(paths.geminiSettings);
  addMcpObject(geminiSettings?.mcpServers, 'gemini', paths.geminiSettings);
  const geminiLegacy = readJson(paths.geminiLegacyConfig);
  addMcpObject(geminiLegacy?.mcpServers, 'gemini', paths.geminiLegacyConfig);

  const copilotMcp = readJson(paths.copilotMcp);
  addMcpObject(copilotMcp?.mcpServers, 'copilot', paths.copilotMcp);
  for (const name of scanPluginDirs(paths.copilotPlugins)) {
    plugins.push({ name, provider: 'copilot', file: path.join(paths.copilotPlugins, name), enabled: true });
  }

  for (const srv of readTomlMcpServersDetailed(paths.grokConfig)) {
    const transport = srv.url ? 'http' : (srv.command ? 'stdio' : 'toml');
    mcps.push({
      name: srv.name,
      displayName: humanizeExtensionName(srv.name),
      provider: 'grok',
      file: paths.grokConfig,
      transport,
      url: srv.url,
      command: srv.command,
      args: srv.args,
      enabled: srv.enabled !== false,
      target: srv.url || [srv.command, ...srv.args].filter(Boolean).join(' ') || paths.grokConfig,
      summary: friendlyTargetSummary(transport, srv.url, srv.command, srv.args),
    });
  }
  for (const name of scanPluginDirs(paths.grokPlugins)) {
    plugins.push({ name, provider: 'grok', file: path.join(paths.grokPlugins, name), enabled: true });
  }

  return { mcps, plugins, paths };
}

// Cache local marketplace catalogs by mtime so opening Apps & MCP stays instant (< 5ms).
const marketplaceCache = new Map();

function loadClaudeMarketplaces(claudePluginsDir) {
  const mpRoot = path.join(claudePluginsDir, 'marketplaces');
  const entries = [];
  if (!fs.existsSync(mpRoot)) return entries;
  let dirs = [];
  try { dirs = fs.readdirSync(mpRoot, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return entries; }

  for (const dir of dirs) {
    const mpFile = path.join(mpRoot, dir.name, '.claude-plugin', 'marketplace.json');
    let stat;
    try { stat = fs.statSync(mpFile); } catch { continue; }
    const cached = marketplaceCache.get(mpFile);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      entries.push(...cached.items);
      continue;
    }
    const json = readJson(mpFile);
    const mpName = String(json?.name || dir.name);
    const items = [];
    for (const p of Array.isArray(json?.plugins) ? json.plugins : []) {
      const name = String(p?.name || '').trim();
      if (!name) continue;
      const sourceStr = typeof p.source === 'string' ? p.source : '';
      const isExternalMcp = sourceStr.startsWith('./external_plugins/');
      let mcpSpec = null;
      if (isExternalMcp) {
        const mcpJson = readJson(path.join(mpRoot, dir.name, sourceStr, '.mcp.json'));
        const map = mcpJson?.mcpServers || mcpJson;
        if (map && typeof map === 'object') {
          const first = map[name] || Object.values(map)[0];
          if (first && typeof first === 'object') {
            mcpSpec = {
              transport: first.type || (first.url ? 'http' : 'stdio'),
              url: typeof first.url === 'string' ? first.url : '',
              command: typeof first.command === 'string' ? first.command : '',
              args: Array.isArray(first.args) ? first.args.map(String) : [],
            };
          }
        }
      }
      items.push({
        id: `${name}@${mpName}`,
        name,
        displayName: humanizeExtensionName(name),
        marketplace: mpName,
        marketplaceLabel: humanizeMarketplaceSource(mpName),
        provider: 'claude',
        category: String(p.category || 'other').toLowerCase(),
        description: String(p.description || '').trim(),
        author: typeof p.author === 'string' ? p.author : String(p.author?.name || ''),
        homepage: typeof p.homepage === 'string' ? p.homepage : '',
        isExternalMcp,
        mcpSpec,
      });
    }
    marketplaceCache.set(mpFile, { mtimeMs: stat.mtimeMs, items });
    entries.push(...items);
  }
  return entries;
}

function readCodexCachedPluginMeta(codexPluginsDir) {
  const meta = new Map();
  const cacheDir = path.join(codexPluginsDir, 'cache');
  if (!fs.existsSync(cacheDir)) return meta;
  let sources = [];
  try { sources = fs.readdirSync(cacheDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return meta; }
  for (const src of sources) {
    const srcPath = path.join(cacheDir, src.name);
    let plugins = [];
    try { plugins = fs.readdirSync(srcPath, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const plug of plugins) {
      const id = `${plug.name}@${src.name}`;
      const plugPath = path.join(srcPath, plug.name);
      let description = '';
      let version = '';
      try {
        const versions = fs.readdirSync(plugPath, { withFileTypes: true }).filter((d) => d.isDirectory());
        if (versions.length) {
          version = versions[versions.length - 1].name;
          const manifest = readJson(path.join(plugPath, version, '.codex-plugin', 'plugin.json'))
            || readJson(path.join(plugPath, version, 'plugin.json'));
          if (manifest && typeof manifest.description === 'string') description = manifest.description.trim();
        }
      } catch { /* ignore */ }
      meta.set(id, { id, name: plug.name, source: src.name, version, description });
    }
  }
  return meta;
}

function discoverExtensionsHub(opts: Record<string, any> = {}) {
  const base = discoverCliExtensions(opts);
  const paths = base.paths;
  const workspace = opts.workspaceDir || '';
  const marketplaceItems = loadClaudeMarketplaces(paths.claudePluginsDir);
  const mpById = new Map(marketplaceItems.map((m) => [m.id.toLowerCase(), m]));
  const mpByName = new Map();
  for (const m of marketplaceItems) {
    if (!mpByName.has(m.name.toLowerCase())) mpByName.set(m.name.toLowerCase(), m);
  }

  // Enrich installed plugins (including disabled plugins so users can toggle them back on!)
  const installedPlugins = [];
  const seenPluginKeys = new Set();

  // 1. Claude plugins (combine installed_plugins.json + settings.json enabledPlugins)
  const claudeInstalled = readJson(path.join(paths.claudePluginsDir, 'installed_plugins.json'))?.plugins || {};
  const claudeSettingsFiles = [paths.claudeSettings, path.join(path.dirname(paths.claudeSettings), 'settings.local.json')];
  if (workspace) claudeSettingsFiles.push(...['settings.json', 'settings.local.json'].map((f) => path.join(workspace, '.claude', f)));
  const claudeEnabledMap = new Map();
  for (const file of claudeSettingsFiles) {
    for (const [id, value] of Object.entries(readJson(file)?.enabledPlugins || {})) {
      if (typeof value === 'boolean') claudeEnabledMap.set(id, { enabled: value, file });
    }
  }
  const allClaudePluginIds = new Set([...Object.keys(claudeInstalled), ...claudeEnabledMap.keys()]);
  for (const id of allClaudePluginIds) {
    const key = `claude:${id.toLowerCase()}`;
    if (seenPluginKeys.has(key)) continue;
    seenPluginKeys.add(key);
    const meta = Array.isArray(claudeInstalled[id]) ? claudeInstalled[id][0] : null;
    const state = claudeEnabledMap.get(id);
    const enabled = state ? state.enabled : true;
    const atIdx = id.indexOf('@');
    const shortName = atIdx >= 0 ? id.slice(0, atIdx) : id;
    const source = atIdx >= 0 ? id.slice(atIdx + 1) : '';
    const mp = mpById.get(id.toLowerCase()) || mpByName.get(shortName.toLowerCase());
    installedPlugins.push({
      id,
      name: shortName,
      displayName: humanizeExtensionName(shortName),
      provider: 'claude',
      source,
      sourceLabel: humanizeMarketplaceSource(source),
      version: meta?.version || '',
      scope: meta?.scope || 'user',
      description: mp?.description || '',
      enabled,
      toggleable: true,
      uninstallable: true,
      file: state?.file || paths.claudeSettings,
    });
  }

  // 2. Codex plugins (config.toml [plugins."..."] + cached plugin metadata)
  const codexStates = readCodexPluginStates(paths.codexConfig);
  const codexCached = readCodexCachedPluginMeta(paths.codexPlugins);
  const allCodexPluginIds = new Set([...codexStates.keys()]);
  for (const id of allCodexPluginIds) {
    const key = `codex:${id.toLowerCase()}`;
    if (seenPluginKeys.has(key)) continue;
    seenPluginKeys.add(key);
    const atIdx = id.indexOf('@');
    const shortName = atIdx >= 0 ? id.slice(0, atIdx) : id;
    const source = atIdx >= 0 ? id.slice(atIdx + 1) : '';
    const meta = codexCached.get(id);
    installedPlugins.push({
      id,
      name: shortName,
      displayName: humanizeExtensionName(shortName),
      provider: 'codex',
      source,
      sourceLabel: humanizeMarketplaceSource(source),
      version: meta?.version || '',
      scope: 'user',
      description: meta?.description || (source === 'openai-bundled' ? 'Bundled Codex capability' : source === 'openai-primary-runtime' ? 'Codex document & media runtime' : ''),
      enabled: codexStates.get(id) !== false,
      toggleable: true,
      uninstallable: false,
      file: paths.codexConfig,
    });
  }

  // 3. Copilot & Grok plugins
  for (const p of base.plugins) {
    if (p.provider === 'claude' || p.provider === 'codex') continue;
    const key = `${p.provider}:${String(p.name).toLowerCase()}`;
    if (seenPluginKeys.has(key)) continue;
    seenPluginKeys.add(key);
    installedPlugins.push({
      id: p.name,
      name: p.name,
      displayName: humanizeExtensionName(p.name),
      provider: p.provider,
      source: '',
      sourceLabel: '',
      version: '',
      scope: 'user',
      description: '',
      enabled: true,
      toggleable: false,
      uninstallable: false,
      file: p.file,
    });
  }

  // Group installed MCPs by normalized server name while preserving per-harness instances
  const mcpGroups = new Map();
  for (const m of base.mcps) {
    const norm = String(m.name || '').toLowerCase();
    const targetId = m.provider === 'claude (local)' ? 'claude-local' : m.provider;
    if (!mcpGroups.has(norm)) {
      mcpGroups.set(norm, {
        id: norm,
        name: m.name,
        displayName: m.displayName || humanizeExtensionName(m.name),
        transport: m.transport,
        url: m.url || '',
        command: m.command || '',
        args: m.args || [],
        summary: m.summary || m.target || '',
        target: m.target || '',
        supportsOAuth: m.transport === 'http' || m.transport === 'sse',
        instances: [],
      });
    }
    const group = mcpGroups.get(norm);
    group.instances.push({
      target: targetId,
      provider: m.provider,
      file: m.file,
      enabled: m.enabled !== false,
      transport: m.transport,
    });
    if (!group.url && m.url) { group.url = m.url; group.transport = m.transport; group.supportsOAuth = true; }
    if (!group.summary && m.summary) group.summary = m.summary;
  }

  // Annotate featured connectors with connected state across MCPs & plugins
  const installedMcpNames = new Set(base.mcps.map((m) => String(m.name || '').toLowerCase()));
  const installedPluginShortNames = new Set(installedPlugins.filter((p) => p.enabled).map((p) => p.name.toLowerCase()));
  const connectors = FEATURED_CONNECTORS.map((c) => {
    const matchedInstances = [];
    for (const m of base.mcps) {
      if (String(m.name || '').toLowerCase() === c.id) {
        matchedInstances.push(m.provider === 'claude (local)' ? 'claude' : m.provider);
      }
    }
    const claudePluginInstalled = c.claudePlugin
      ? installedPlugins.some((p) => p.provider === 'claude' && p.enabled && (p.id.toLowerCase() === c.claudePlugin.toLowerCase() || p.name.toLowerCase() === c.id))
      : false;
    if (claudePluginInstalled && !matchedInstances.includes('claude')) matchedInstances.push('claude');
    const connectedProviders = [...new Set(matchedInstances)];
    const hasClaudeMarketplace = Boolean(c.claudePlugin && mpById.has(c.claudePlugin.toLowerCase()));
    return {
      ...c,
      connected: connectedProviders.length > 0 || installedMcpNames.has(c.id) || installedPluginShortNames.has(c.id),
      connectedProviders,
      hasClaudeMarketplace,
    };
  });

  return {
    mcps: [...mcpGroups.values()],
    rawMcps: base.mcps,
    plugins: installedPlugins,
    connectors,
    categories: CONNECTOR_CATEGORIES,
    harnessConnectorPages: HARNESS_CONNECTOR_PAGES,
    marketplaceTotal: marketplaceItems.length,
    marketplaceCategories: [...new Set(marketplaceItems.map((m) => m.category).filter(Boolean))].sort(),
    paths,
    hasWorkspace: Boolean(workspace),
    workspaceName: workspace ? path.basename(workspace) : '',
  };
}

function searchMarketplacePlugins(opts: Record<string, any> = {}, { query = '', category = 'all', limit = 40 } = {}) {
  const paths = configPaths(opts);
  const all = loadClaudeMarketplaces(paths.claudePluginsDir);
  const hub = discoverExtensionsHub(opts);
  const installedSet = new Set(hub.plugins.filter((p) => p.provider === 'claude').map((p) => p.id.toLowerCase()));
  const enabledSet = new Set(hub.plugins.filter((p) => p.provider === 'claude' && p.enabled).map((p) => p.id.toLowerCase()));

  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || 'all').trim().toLowerCase();
  const filtered = all.filter((item) => {
    if (cat && cat !== 'all' && item.category !== cat) return false;
    if (!q) return true;
    return `${item.name} ${item.displayName} ${item.description} ${item.author} ${item.category}`.toLowerCase().includes(q);
  });

  // Sort: external MCP integrations & popular curated names first when no query, then alphabetical
  filtered.sort((a, b) => {
    if (a.isExternalMcp !== b.isExternalMcp) return a.isExternalMcp ? -1 : 1;
    return a.displayName.localeCompare(b.displayName);
  });

  return {
    total: filtered.length,
    catalogTotal: all.length,
    items: filtered.slice(0, Math.max(1, Math.min(120, Number(limit) || 40))).map((item) => ({
      ...item,
      installed: installedSet.has(item.id.toLowerCase()),
      enabled: enabledSet.has(item.id.toLowerCase()),
    })),
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeTomlSectionGroup(text, sectionPrefix) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let skipping = false;
  const exactBare = sectionPrefix;
  const exactQuoted = sectionPrefix.replace(/^([^.]+\.)(.+)$/, '$1"$2"');
  for (const line of lines) {
    const trimmed = line.trim();
    const header = trimmed.match(/^\[([^\]]+)\]$/);
    if (header) {
      const sec = header[1].trim();
      skipping = sec === exactBare
        || sec.startsWith(`${exactBare}.`)
        || sec === exactQuoted
        || sec.startsWith(`${exactQuoted}.`);
      if (skipping) continue;
    }
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function upsertTomlPluginEnabled(file, pluginId, enabled) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  const headerRe = new RegExp(`^\\s*\\[plugins\\.(?:"${escapeRegExp(pluginId)}"|'${escapeRegExp(pluginId)}'|${escapeRegExp(pluginId)})\\]\\s*$`);
  let foundHeader = -1;
  let nextHeader = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (foundHeader < 0 && headerRe.test(lines[i])) {
      foundHeader = i;
    } else if (foundHeader >= 0 && /^\s*\[/.test(lines[i])) {
      nextHeader = i;
      break;
    }
  }
  if (foundHeader >= 0) {
    let updated = false;
    for (let i = foundHeader + 1; i < nextHeader; i++) {
      if (/^\s*enabled\s*=/.test(lines[i])) {
        lines[i] = `enabled = ${enabled ? 'true' : 'false'}`;
        updated = true;
        break;
      }
    }
    if (!updated) lines.splice(foundHeader + 1, 0, `enabled = ${enabled ? 'true' : 'false'}`);
    fs.writeFileSync(file, lines.join('\n').trimEnd() + '\n', 'utf8');
  } else {
    const block = `\n[plugins.${JSON.stringify(pluginId)}]\nenabled = ${enabled ? 'true' : 'false'}\n`;
    fs.writeFileSync(file, (existing.trimEnd() ? existing.trimEnd() + '\n' : '') + block, 'utf8');
  }
  return { file, id: pluginId, enabled };
}

function addMcpServer({
  target,
  name,
  transport = 'stdio',
  command = '',
  args = [],
  url = '',
  headers = null,
  envVars = null,
  workspaceDir = '',
  home = os.homedir(),
  env = process.env,
  geminiHome = home,
}: Record<string, any>) {
  const cleanName = String(name || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!cleanName) throw new Error('Server name is required.');
  const paths = configPaths({ workspaceDir, home, env, geminiHome });
  const cleanHeaders = headers && typeof headers === 'object'
    ? Object.fromEntries(Object.entries(headers).filter(([k, v]) => String(k).trim() && String(v ?? '').trim()).map(([k, v]) => [String(k).trim(), String(v).trim()]))
    : null;
  const cleanEnv = envVars && typeof envVars === 'object'
    ? Object.fromEntries(Object.entries(envVars).filter(([k, v]) => String(k).trim() && String(v ?? '').trim()).map(([k, v]) => [String(k).trim(), String(v).trim()]))
    : null;

  if (target === 'codex' || target === 'grok') {
    const file = target === 'grok' ? paths.grokConfig : paths.codexConfig;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existing = fs.existsSync(file) ? removeTomlSectionGroup(fs.readFileSync(file, 'utf8'), `mcp_servers.${cleanName}`) : '';
    const lines = [`[mcp_servers.${cleanName}]`];
    if (transport !== 'stdio') {
      lines.push(`url = ${JSON.stringify(String(url).trim())}`);
      if (cleanHeaders && Object.keys(cleanHeaders).length) {
        lines.push(`[mcp_servers.${cleanName}.http_headers]`);
        for (const [k, v] of Object.entries(cleanHeaders)) lines.push(`${JSON.stringify(k)} = ${JSON.stringify(v)}`);
      }
    } else {
      lines.push(`command = ${JSON.stringify(String(command).trim())}`);
      lines.push(`args = [${args.map((a) => JSON.stringify(String(a))).join(', ')}]`);
      if (cleanEnv && Object.keys(cleanEnv).length) {
        lines.push(`[mcp_servers.${cleanName}.env]`);
        for (const [k, v] of Object.entries(cleanEnv)) lines.push(`${JSON.stringify(k)} = ${JSON.stringify(v)}`);
      }
    }
    const prefix = existing.trimEnd() ? existing.trimEnd() + '\n\n' : '';
    fs.writeFileSync(file, prefix + lines.join('\n') + '\n', 'utf8');
    return { file, name: cleanName, target };
  }

  const file = target === 'workspace' ? paths.workspaceMcp
    : target === 'claude' ? paths.claudeMcp
    : target === 'gemini' ? paths.geminiSettings
    : target === 'copilot' ? paths.copilotMcp
    : '';
  if (!file) throw new Error(`Unknown MCP target: ${target}`);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('Expected a JSON configuration object.');
  const mcpServers = (current.mcpServers && typeof current.mcpServers === 'object') ? { ...current.mcpServers } : {};
  if (transport !== 'stdio') {
    const entry: Record<string, any> = { type: transport, url: String(url).trim() };
    if (cleanHeaders && Object.keys(cleanHeaders).length) entry.headers = cleanHeaders;
    mcpServers[cleanName] = entry;
  } else {
    const entry: Record<string, any> = { command: String(command).trim(), args: args.map(String) };
    if (cleanEnv && Object.keys(cleanEnv).length) entry.env = cleanEnv;
    mcpServers[cleanName] = entry;
  }
  fs.writeFileSync(file, JSON.stringify({ ...current, mcpServers }, null, 2) + '\n', 'utf8');
  return { file, name: cleanName, target };
}

function removeMcpServer({ target, name, workspaceDir = '', home = os.homedir(), env = process.env, geminiHome = home }: Record<string, any>) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Server name is required.');
  const paths = configPaths({ workspaceDir, home, env, geminiHome });

  if (target === 'codex' || target === 'grok') {
    const file = target === 'grok' ? paths.grokConfig : paths.codexConfig;
    if (!fs.existsSync(file)) return { file, name: cleanName, target, removed: false };
    const before = fs.readFileSync(file, 'utf8');
    const after = removeTomlSectionGroup(before, `mcp_servers.${cleanName}`);
    if (after !== before) fs.writeFileSync(file, after, 'utf8');
    return { file, name: cleanName, target, removed: after !== before };
  }

  if (target === 'claude-local') {
    const file = paths.claudeMcp;
    if (!fs.existsSync(file) || !workspaceDir) return { file, name: cleanName, target, removed: false };
    const current = readJson(file);
    const resolved = path.resolve(workspaceDir);
    const proj = current?.projects?.[resolved] || current?.projects?.[resolved.split(path.sep).join('/')];
    if (!proj?.mcpServers || !(cleanName in proj.mcpServers)) return { file, name: cleanName, target, removed: false };
    delete proj.mcpServers[cleanName];
    fs.writeFileSync(file, JSON.stringify(current, null, 2) + '\n', 'utf8');
    return { file, name: cleanName, target, removed: true };
  }

  const file = target === 'workspace' ? paths.workspaceMcp
    : target === 'claude' ? paths.claudeMcp
    : target === 'gemini' ? paths.geminiSettings
    : target === 'copilot' ? paths.copilotMcp
    : '';
  if (!file || !fs.existsSync(file)) return { file, name: cleanName, target, removed: false };
  const current = readJson(file);
  if (!current?.mcpServers || !(cleanName in current.mcpServers)) return { file, name: cleanName, target, removed: false };
  delete current.mcpServers[cleanName];
  fs.writeFileSync(file, JSON.stringify(current, null, 2) + '\n', 'utf8');
  return { file, name: cleanName, target, removed: true };
}

function setPluginEnabled({ provider, id, enabled, workspaceDir = '', home = os.homedir(), env = process.env, geminiHome = home }: Record<string, any>) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new Error('Plugin ID is required.');
  const paths = configPaths({ workspaceDir, home, env, geminiHome });
  if (provider === 'codex') {
    return upsertTomlPluginEnabled(paths.codexConfig, cleanId, Boolean(enabled));
  }
  if (provider === 'claude') {
    const file = paths.claudeSettings;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const current = fs.existsSync(file) ? (readJson(file) || {}) : {};
    const enabledPlugins = (current.enabledPlugins && typeof current.enabledPlugins === 'object') ? { ...current.enabledPlugins } : {};
    enabledPlugins[cleanId] = Boolean(enabled);
    fs.writeFileSync(file, JSON.stringify({ ...current, enabledPlugins }, null, 2) + '\n', 'utf8');
    return { file, id: cleanId, enabled: Boolean(enabled) };
  }
  throw new Error(`Toggling plugins is not supported for ${provider}.`);
}

module.exports = {
  configPaths,
  discoverCliExtensions,
  discoverExtensionsHub,
  searchMarketplacePlugins,
  addMcpServer,
  removeMcpServer,
  setPluginEnabled,
};
