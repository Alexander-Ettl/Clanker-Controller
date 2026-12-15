'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readEnabledCodexPlugins } = require('./skills-catalog.ts');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function readCodexMcpServers(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const names = [];
    for (const match of text.matchAll(/^\s*\[mcp_servers\.([^\]]+)\]/gm)) {
      const name = match[1].trim().replace(/^["']|["']$/g, '');
      if (name && !name.includes('.')) names.push(name);
    }
    return [...new Set(names)];
  } catch {
    return [];
  }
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

function discoverCliExtensions(opts: Record<string, any> = {}) {
  const paths = configPaths(opts);
  const mcps = [];
  const plugins = [];

  const addMcpObject = (obj, provider, file) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [name, cfg] of Object.entries(obj) as [string, Record<string, any>][]) {
      if (!name || !cfg || typeof cfg !== 'object') continue;
      mcps.push({
        name,
        provider,
        file,
        transport: cfg.type || (cfg.url ? 'http' : 'stdio'),
        target: cfg.url || [cfg.command, ...(Array.isArray(cfg.args) ? cfg.args : [])].filter(Boolean).join(' '),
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
  if (workspace) settingsFiles.push(...['settings.json', 'settings.local.json'].map(file => path.join(workspace, '.claude', file)));
  const enabled = new Map();
  for (const file of settingsFiles) {
    for (const [name, value] of Object.entries(readJson(file)?.enabledPlugins || {})) {
      if (value === true) enabled.set(name, file);
      if (value === false) enabled.delete(name);
    }
  }
  for (const [name, file] of enabled) plugins.push({ name, provider: 'claude', file });

  for (const name of readCodexMcpServers(paths.codexConfig)) {
    mcps.push({ name, provider: 'codex', file: paths.codexConfig, transport: 'toml', target: paths.codexConfig });
  }
  const codexPluginNames = new Set(readEnabledCodexPlugins(paths.codexConfig));
  for (const name of codexPluginNames) {
    plugins.push({ name, provider: 'codex', file: paths.codexConfig });
  }
  for (const name of scanPluginDirs(paths.codexPlugins)) {
    if (name === 'cache' || codexPluginNames.has(name)) continue;
    plugins.push({ name, provider: 'codex', file: path.join(paths.codexPlugins, name) });
  }

  const geminiSettings = readJson(paths.geminiSettings);
  addMcpObject(geminiSettings?.mcpServers, 'gemini', paths.geminiSettings);
  const geminiLegacy = readJson(paths.geminiLegacyConfig);
  addMcpObject(geminiLegacy?.mcpServers, 'gemini', paths.geminiLegacyConfig);

  const copilotMcp = readJson(paths.copilotMcp);
  addMcpObject(copilotMcp?.mcpServers, 'copilot', paths.copilotMcp);
  for (const name of scanPluginDirs(paths.copilotPlugins)) {
    plugins.push({ name, provider: 'copilot', file: path.join(paths.copilotPlugins, name) });
  }

  for (const name of readCodexMcpServers(paths.grokConfig)) {
    mcps.push({ name, provider: 'grok', file: paths.grokConfig, transport: 'toml', target: paths.grokConfig });
  }
  for (const name of scanPluginDirs(paths.grokPlugins)) {
    plugins.push({ name, provider: 'grok', file: path.join(paths.grokPlugins, name) });
  }

  return { mcps, plugins, paths };
}

function addMcpServer({ target, name, transport = 'stdio', command = '', args = [], url = '', workspaceDir = '', home = os.homedir(), env = process.env, geminiHome = home }) {
  const cleanName = String(name || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!cleanName) throw new Error('Server name is required.');
  const paths = configPaths({ workspaceDir, home, env, geminiHome });

  if (target === 'codex' || target === 'grok') {
    const file = target === 'grok' ? paths.grokConfig : paths.codexConfig;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const block = transport === 'http'
      ? `\n[mcp_servers.${cleanName}]\nurl = ${JSON.stringify(String(url).trim())}\n`
      : `\n[mcp_servers.${cleanName}]\ncommand = ${JSON.stringify(String(command).trim())}\nargs = [${args.map((a) => JSON.stringify(String(a))).join(', ')}]\n`;
    fs.writeFileSync(file, existing.trimEnd() + '\n' + block, 'utf8');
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
  mcpServers[cleanName] = transport !== 'stdio'
    ? { type: transport, url: String(url).trim() }
    : { command: String(command).trim(), args: args.map(String) };
  fs.writeFileSync(file, JSON.stringify({ ...current, mcpServers }, null, 2) + '\n', 'utf8');
  return { file, name: cleanName, target };
}

module.exports = {
  configPaths,
  discoverCliExtensions,
  addMcpServer,
};
