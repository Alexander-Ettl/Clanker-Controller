// Apps & MCP backend (lib/cli-extensions.ts): writes each harness's own config and reads it back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../lib/cli-extensions.ts');

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'apps-hub-unit-'));
  const workspaceDir = path.join(home, 'proj');
  fs.mkdirSync(workspaceDir);
  return { home, cfg: { workspaceDir, home, env: {}, geminiHome: home } };
}

test('connect writes remote servers to Claude JSON and Codex TOML, and the hub reports them connected', () => {
  const { home, cfg } = fixture();
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), 'model = "gpt-5"\n\n[mcp_servers.old]\ncommand = "x"\n');
  for (const target of ['claude', 'codex', 'workspace']) cli.addMcpServer({ target, name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', ...cfg });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers.linear, { type: 'http', url: 'https://mcp.linear.app/mcp' });
  const toml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /^model = "gpt-5"/);
  assert.match(toml, /\[mcp_servers\.old\]/);
  assert.match(toml, /\[mcp_servers\.linear\]\nurl = "https:\/\/mcp\.linear\.app\/mcp"/);
  const hub = cli.discoverExtensionsHub(cfg);
  const linear = hub.connectors.find((c) => c.id === 'linear');
  assert.equal(linear.connected, true);
  assert.deepEqual(linear.connectedProviders.sort(), ['claude', 'codex', 'workspace']);
  assert.equal(hub.mcps.find((m) => m.id === 'linear').instances.length, 3);
  fs.rmSync(home, { recursive: true, force: true });
});

test('re-adding replaces the TOML section instead of duplicating it, and remove deletes it', () => {
  const { home, cfg } = fixture();
  cli.addMcpServer({ target: 'codex', name: 'pw', transport: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp'], envVars: { A: '1' }, ...cfg });
  cli.addMcpServer({ target: 'codex', name: 'pw', transport: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'], ...cfg });
  const file = path.join(home, '.codex', 'config.toml');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.match(/\[mcp_servers\.pw\]/g).length, 1);
  assert.doesNotMatch(text, /mcp_servers\.pw\.env/);
  assert.equal(cli.removeMcpServer({ target: 'codex', name: 'pw', ...cfg }).removed, true);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /mcp_servers\.pw/);
  fs.rmSync(home, { recursive: true, force: true });
});

test('plugin toggles flip Claude enabledPlugins and Codex [plugins] without dropping other settings', () => {
  const { home, cfg } = fixture();
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark', enabledPlugins: { 'a@m': true } }));
  cli.setPluginEnabled({ provider: 'claude', id: 'a@m', enabled: false, ...cfg });
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.enabledPlugins['a@m'], false);
  assert.equal(cli.discoverExtensionsHub(cfg).plugins.find((p) => p.id === 'a@m').enabled, false, 'disabled plugins stay listed so they can be switched back on');

  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[plugins."browser@openai-bundled"]\nenabled = true\n');
  cli.setPluginEnabled({ provider: 'codex', id: 'browser@openai-bundled', enabled: false, ...cfg });
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), '[plugins."browser@openai-bundled"]\nenabled = false\n');
  assert.throws(() => cli.setPluginEnabled({ provider: 'copilot', id: 'x', enabled: true, ...cfg }));
  fs.rmSync(home, { recursive: true, force: true });
});
