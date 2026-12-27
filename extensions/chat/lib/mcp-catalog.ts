'use strict';

// Curated popular app & MCP connector catalog used by the in-webview Apps & MCP hub.
// Every remote URL and package matches an official first-party MCP server or well-known open-source MCP package.

const CONNECTOR_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'productivity', label: 'Productivity' },
  { id: 'dev', label: 'Code & Dev' },
  { id: 'design', label: 'Design' },
  { id: 'data', label: 'Data & Cloud' },
];

const HARNESS_CONNECTOR_PAGES = {
  claude: { label: 'Claude Connectors', url: 'https://claude.ai/settings/connectors' },
  codex: { label: 'ChatGPT Apps & Connectors', url: 'https://chatgpt.com/#settings/Connectors' },
};

const FEATURED_CONNECTORS = [
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'productivity',
    description: 'Search messages, read threads, and draft emails from your inbox.',
    auth: 'oauth',
    cloudFirst: true,
    cloudNote: 'Connect once in Claude or ChatGPT settings for automatic OAuth with zero local setup, or install a local MCP server.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@gongrzhe/server-gmail-autoauth-mcp'],
    accent: '#ea4335',
    badge: 'Google',
    docsUrl: 'https://claude.ai/settings/connectors',
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    category: 'productivity',
    description: 'Check availability, inspect upcoming meetings, and schedule events.',
    auth: 'oauth',
    cloudFirst: true,
    cloudNote: 'Connect once in Claude or ChatGPT settings for automatic OAuth with zero local setup, or install a local MCP server.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@cocal/google-calendar-mcp'],
    accent: '#4285f4',
    badge: 'Google',
    docsUrl: 'https://claude.ai/settings/connectors',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'dev',
    description: 'Inspect pull requests, issues, code reviews, and repository history.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
    claudePlugin: 'github@claude-plugins-official',
    accent: '#6e7681',
    badge: 'Official',
    docsUrl: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'productivity',
    description: 'Search pages, read specs, and update databases in your workspace.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.notion.com/mcp',
    claudePlugin: 'notion@claude-plugins-official',
    accent: '#787774',
    badge: 'Official',
    docsUrl: 'https://developers.notion.com/docs/mcp',
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'productivity',
    description: 'Browse issues, update project status, and link fixes to tickets.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.linear.app/mcp',
    claudePlugin: 'linear@claude-plugins-official',
    accent: '#5e6ad2',
    badge: 'Official',
    docsUrl: 'https://linear.app/docs/mcp',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'productivity',
    description: 'Search channels, read discussions, and pull context from threads.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.slack.com/mcp',
    claudePlugin: 'slack@claude-plugins-official',
    accent: '#e01e5a',
    badge: 'Official',
    docsUrl: 'https://docs.slack.dev',
  },
  {
    id: 'figma',
    name: 'Figma',
    category: 'design',
    description: 'Read frames, design tokens, and component specs directly into code.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.figma.com/mcp',
    claudePlugin: 'figma@claude-plugins-official',
    accent: '#a259ff',
    badge: 'Official',
    docsUrl: 'https://developers.figma.com/docs/figma-mcp-server/',
  },
  {
    id: 'higgsfield',
    name: 'Higgsfield',
    category: 'design',
    description: 'Generate images and videos with your Higgsfield plan.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.higgsfield.ai/mcp',
    accent: '#5f7a00',
    badge: 'Official',
    docsUrl: 'https://higgsfield.ai/mcp',
  },
  {
    id: 'playwright',
    name: 'Playwright',
    category: 'dev',
    description: 'Control a real browser to test flows, inspect DOM, and capture screenshots.',
    auth: 'none',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    claudePlugin: 'playwright@claude-plugins-official',
    accent: '#2ead33',
    badge: 'Microsoft',
    docsUrl: 'https://github.com/microsoft/playwright-mcp',
  },
  {
    id: 'context7',
    name: 'Context7 Docs',
    category: 'dev',
    description: 'Fetch up-to-date, version-specific library documentation on demand.',
    auth: 'none',
    transport: 'http',
    url: 'https://mcp.context7.com/mcp',
    claudePlugin: 'context7@claude-plugins-official',
    accent: '#0d9488',
    badge: 'Upstash',
    docsUrl: 'https://context7.com',
  },
  {
    id: 'atlassian',
    name: 'Jira & Confluence',
    category: 'productivity',
    description: 'Search Jira issues and Confluence pages across your Atlassian site.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.atlassian.com/v2/mcp',
    claudePlugin: 'atlassian@claude-plugins-official',
    accent: '#2684ff',
    badge: 'Atlassian',
    docsUrl: 'https://github.com/atlassian/atlassian-mcp-server',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'data',
    description: 'Inspect schemas, run SQL queries, and check edge logs safely.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.supabase.com/mcp',
    claudePlugin: 'supabase@claude-plugins-official',
    accent: '#3ecf8e',
    badge: 'Official',
    docsUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'data',
    description: 'Inspect deployments, preview builds, and tail production logs.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.vercel.com',
    claudePlugin: 'vercel@claude-plugins-official',
    accent: '#64748b',
    badge: 'Official',
    docsUrl: 'https://vercel.com/docs/mcp/vercel-mcp',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    category: 'dev',
    description: 'Pull stack traces, error groups, and release regressions into chat.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.sentry.dev/mcp',
    claudePlugin: 'sentry@claude-plugins-official',
    accent: '#7553ff',
    badge: 'Official',
    docsUrl: 'https://docs.sentry.io/product/sentry-mcp/',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'data',
    description: 'Query payments, products, webhooks, and Stripe API documentation.',
    auth: 'oauth',
    transport: 'http',
    url: 'https://mcp.stripe.com',
    claudePlugin: 'stripe@claude-plugins-official',
    accent: '#635bff',
    badge: 'Official',
    docsUrl: 'https://docs.stripe.com/mcp',
  },
  {
    id: 'asana',
    name: 'Asana',
    category: 'productivity',
    description: 'Search tasks, review project timelines, and create action items.',
    auth: 'oauth',
    transport: 'sse',
    url: 'https://mcp.asana.com/sse',
    claudePlugin: 'asana@claude-plugins-official',
    accent: '#f06a6a',
    badge: 'Official',
    docsUrl: 'https://developers.asana.com',
  },
  {
    id: 'filesystem',
    name: 'Filesystem',
    category: 'dev',
    description: 'Grant scoped read/write access to a chosen local directory via MCP.',
    auth: 'none',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '${WORKSPACE_DIR}'],
    needsWorkspaceArg: true,
    accent: '#0284c7',
    badge: 'MCP',
    docsUrl: 'https://github.com/modelcontextprotocol/servers',
  },
];

function getConnectorById(id) {
  const key = String(id || '').trim().toLowerCase();
  return FEATURED_CONNECTORS.find((c) => c.id === key) || null;
}

function humanizeExtensionName(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const base = str.includes('@') ? str.slice(0, str.indexOf('@')) : str;
  const known = {
    'github': 'GitHub',
    'gitlab': 'GitLab',
    'gmail': 'Gmail',
    'google-calendar': 'Google Calendar',
    'context7': 'Context7 Docs',
    'playwright': 'Playwright',
    'figma': 'Figma',
    'higgsfield': 'Higgsfield',
    'notion': 'Notion',
    'linear': 'Linear',
    'slack': 'Slack',
    'sentry': 'Sentry',
    'vercel': 'Vercel',
    'supabase': 'Supabase',
    'stripe': 'Stripe',
    'asana': 'Asana',
    'atlassian': 'Jira & Confluence',
    'filesystem': 'Filesystem',
    'onshape': 'Onshape',
    'solidcraft': 'SolidCraft',
    'build123d': 'Build123d',
    'cad-library': 'CAD Library',
    'node_repl': 'Node REPL',
    'text-to-cad': 'Text to CAD',
    'codex-app-tools': 'Codex App Tools',
    'unified-computer-use': 'Computer Use',
    'pdf': 'PDF Tools',
    'chrome': 'Chrome',
    'browser': 'Browser',
  };
  const lower = base.toLowerCase();
  if (known[lower]) return known[lower];
  return base
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => {
      if (/^(mcp|api|sql|cad|lsp|cli|pdf|ui|ai|sdk|url|sse|http|aws|gcp|gh|pr)$/i.test(word)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function humanizeMarketplaceSource(rawSource) {
  const src = String(rawSource || '').trim();
  if (!src) return '';
  const known = {
    'claude-plugins-official': 'Claude Official',
    'openai-bundled': 'Codex Bundled',
    'openai-primary-runtime': 'Codex Runtime',
    'openai-curated-remote': 'Codex Curated',
    'skills-dir': 'Local Skills',
  };
  return known[src] || src;
}

module.exports = {
  CONNECTOR_CATEGORIES,
  HARNESS_CONNECTOR_PAGES,
  FEATURED_CONNECTORS,
  getConnectorById,
  humanizeExtensionName,
  humanizeMarketplaceSource,
};
