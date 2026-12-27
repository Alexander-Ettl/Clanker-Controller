'use strict';

// Connected MCP servers and plugins as buttons of the composer. One press attaches the app to the draft like a skill, as a leading
// line of the prompt that every agent understands: `use MCP higgsfield`. An app is one button however many CLIs it is set up in.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { FEATURED_CONNECTORS, humanizeExtensionName } = require('./mcp-catalog.ts');
const { imageUrl } = require('./link-icons.ts');

type AppKind = 'mcp' | 'plugin';
interface ComposerApp { id: string; kind: AppKind; label: string; agents: string[]; host: string; pluginId: string }
interface Discovered { mcps?: Record<string, any>[]; plugins?: Record<string, any>[]; connectors?: string[] }

/** Claude names the connectors of a claude.ai account like this. */
const CLOUD = /^claude\.ai\s+/i;
/** Clanker's own server is always there, and a plugin's servers belong to the plugin's button. */
const HIDDEN = /^(?:clanker$|plugin:)/i;
const MAX_ICON = 128 * 1024;

const APP_ID = /^(mcp|plugin):(\S(?:[^\r\n"]{0,118}\S)?)$/;
const APP_LINE = /^use (MCP|plugin) (?:"([^"\r\n]{1,120})"|([^\s"]{1,120}))$/i;
const SKILL_LINE = /^use skill (\S+)$/i;

const isAppId = (id: unknown): boolean => APP_ID.test(String(id || ''));

/** The prompt line of an attached skill (its name) or app (`mcp:…`, `plugin:…`). */
function attachLine(id: string): string {
  const app = APP_ID.exec(id);
  if (!app) return `use skill ${id}`;
  return `use ${app[1] === 'mcp' ? 'MCP' : 'plugin'} ${/\s/.test(app[2]) ? `"${app[2]}"` : app[2]}`;
}

/** What such a line attaches, or '' for any other text. */
function attachedBy(line: string): string {
  const text = String(line || '').trim();
  const app = APP_LINE.exec(text);
  return app ? `${app[1].toLowerCase()}:${(app[2] || app[3]).trim().toLowerCase()}` : SKILL_LINE.exec(text)?.[1] || '';
}

/** The apps at the head of a prompt. */
function attachedApps(text: string): string[] {
  const ids: string[] = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const id = attachedBy(line);
    if (!id) break;
    if (isAppId(id)) ids.push(id);
  }
  return ids;
}

const agentOf = (provider: unknown): string => (/^(?:claude|workspace)/.test(String(provider)) ? 'claude' : String(provider || ''));

/** The site behind a server address: mcp.example.com belongs to example.com. */
function siteOf(url: unknown): string {
  try { return new URL(String(url)).hostname.replace(/^(?:(?:www|mcp|api|app|server|remote|sse)\.)+(?=[^.]+\.)/, ''); } catch { return ''; }
}

/**
 * Every usable app, one entry per name. `runtime` is what the chat's Claude session reported; its list of claude.ai connectors is
 * the current one, before a session the ones this account ever connected stand in.
 */
function composerApps({ mcps = [], plugins = [], connectors = [] }: Discovered, runtime?: { mcps?: { name: string }[] } | null): ComposerApp[] {
  const apps = new Map<string, ComposerApp>();
  const add = (kind: AppKind, rawName: unknown, provider: unknown, more: { url?: unknown; pluginId?: string } = {}) => {
    const name = String(rawName || '').replace(CLOUD, '').trim();
    const id = `${kind}:${name.toLowerCase()}`;
    if (HIDDEN.test(name) || !isAppId(id)) return;
    let app = apps.get(id);
    if (!app) {
      app = { id, kind, label: /\s/.test(name) ? name : humanizeExtensionName(name), agents: [], host: '', pluginId: more.pluginId || '' };
      apps.set(id, app);
    }
    const agent = agentOf(provider);
    if (agent && !app.agents.includes(agent)) app.agents.push(agent);
    app.host ||= siteOf(more.url || (kind === 'mcp' && FEATURED_CONNECTORS.find((c) => c.id === name.toLowerCase() || c.name.toLowerCase() === name.toLowerCase())?.url));
  };
  for (const server of mcps) if (server.enabled !== false && !CLOUD.test(String(server.name))) add('mcp', server.name, server.provider, { url: server.url });
  const live = (runtime?.mcps || []).map((server) => server.name).filter((name) => CLOUD.test(name));
  for (const name of live.length ? live : connectors) if (CLOUD.test(String(name))) add('mcp', name, 'claude');
  for (const plugin of plugins) if (plugin.enabled !== false) add('plugin', String(plugin.name || '').split('@')[0], plugin.provider, { pluginId: String(plugin.name || '') });
  return [...apps.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** The agents that have every app attached to this prompt; all of them when nobody has, so the prompt still runs. */
function agentsWithApps(text: string, agents: string[], apps: () => ComposerApp[]): string[] {
  const wanted = attachedApps(text);
  if (!wanted.length) return agents;
  const known = apps().filter((app) => wanted.includes(app.id));
  const able = agents.filter((agent) => known.every((app) => app.agents.includes(agent)));
  return able.length ? able : agents;
}

/** The logo a plugin ships (Codex manifests name one), as a data URL. Only files inside the plugin's own folder are read. */
function pluginIcon(pluginId: string, paths: { codexPlugins?: string; claudePluginsDir?: string }): string {
  const [name, source] = String(pluginId || '').split('@');
  if (!name || !source || [name, source].some((part) => /[\\/]|^\.+$/.test(part))) return '';
  for (const root of [paths.codexPlugins, paths.claudePluginsDir]) {
    if (!root) continue;
    const dir = path.join(root, 'cache', source, name);
    let versions: string[] = [];
    try { versions = fs.readdirSync(dir).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })); } catch { continue; }
    for (const version of versions) {
      const base = path.join(dir, version);
      let look: Record<string, unknown> = {};
      try { look = JSON.parse(fs.readFileSync(path.join(base, '.codex-plugin', 'plugin.json'), 'utf8')).interface || {}; } catch { continue; }
      for (const entry of [look.logo, look.composerIcon]) {
        if (typeof entry !== 'string' || !entry) continue;
        try {
          const file = fs.realpathSync(path.join(base, entry));
          if (!file.startsWith(fs.realpathSync(base) + path.sep) || fs.statSync(file).size > MAX_ICON) continue;
          const icon = imageUrl(fs.readFileSync(file));
          if (icon) return icon;
        } catch { /* the next one */ }
      }
    }
  }
  return '';
}

/** The site of a server from the Apps & MCP gallery that is not connected yet. */
const connectorSite = (id: unknown): string => siteOf(FEATURED_CONNECTORS.find((c) => `mcp:${c.id}` === id)?.url);

module.exports = { isAppId, attachLine, attachedBy, attachedApps, composerApps, agentsWithApps, pluginIcon, siteOf, connectorSite };
