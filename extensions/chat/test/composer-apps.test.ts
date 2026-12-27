const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { composerApps, agentsWithApps, attachLine, attachedBy, attachedApps, isAppId, pluginIcon, siteOf, connectorSite } = require('../lib/composer-apps.ts');
const { discoverCliExtensions } = require('../lib/cli-extensions.ts');
const { normalizeComposerLayout, togglePin, pinnedSkills, reconcileSkillPins } = require('../lib/composer-layout.ts');
const { extractAttachedSkillNames } = require('../lib/skills-catalog.ts');

test('an app is one button however many CLIs have it, and claude.ai connectors join in', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'composer-apps-'));
  try {
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      mcpServers: { Notion: { type: 'http', url: 'https://mcp.notion.com/mcp' }, off: { command: 'x', disabled: true } },
      claudeAiMcpEverConnected: ['claude.ai Higgsfield', 'claude.ai Google Drive'],
    }));
    fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[mcp_servers.higgsfield]\nurl = "https://mcp.higgsfield.ai/mcp"\n\n[mcp_servers.notion]\nurl = "https://mcp.notion.com/mcp"\n\n[plugins."pdf@openai-primary-runtime"]\nenabled = true\n');
    const found = discoverCliExtensions({ home, env: {}, geminiHome: home });
    const apps = composerApps(found);
    assert.deepEqual(apps.map(({ id, label, agents, host }) => [id, label, agents.join(), host]), [
      ['mcp:google drive', 'Google Drive', 'claude', ''],
      ['mcp:higgsfield', 'Higgsfield', 'codex,claude', 'higgsfield.ai'],
      ['mcp:notion', 'Notion', 'claude,codex', 'notion.com'],
      ['plugin:pdf', 'PDF Tools', 'codex', ''],
    ]);
    const live = composerApps(found, { mcps: [{ name: 'claude.ai Higgsfield' }, { name: 'clanker' }, { name: 'plugin:github:github' }] });
    assert.ok(!live.some((app) => app.id === 'mcp:google drive'), 'a running Claude session knows which connectors are still there');
    assert.ok(!live.some((app) => /clanker|plugin:github/.test(app.id)));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('the prompt line of an app reads back as the same app, and an ordinary sentence is never one', () => {
  for (const id of ['mcp:higgsfield', 'mcp:google drive', 'plugin:text-to-cad', 'ship-check']) assert.equal(attachedBy(attachLine(id)), id);
  assert.equal(attachLine('mcp:higgsfield'), 'use MCP higgsfield');
  assert.equal(attachLine('mcp:google drive'), 'use MCP "google drive"');
  for (const text of ['use plugin pdf to read this', 'use MCP', 'please use MCP higgsfield', 'Use skills wisely']) assert.equal(attachedBy(text), '', text);
  const prompt = 'use skill cad\nuse MCP higgsfield\nuse plugin pdf\n\nuse MCP notion';
  assert.deepEqual(attachedApps(prompt), ['mcp:higgsfield', 'plugin:pdf']);
  assert.deepEqual(extractAttachedSkillNames(prompt), ['cad']);
});

test('Auto only considers agents that have every attached app, unless none does', () => {
  const apps = () => [{ id: 'mcp:higgsfield', agents: ['claude'] }, { id: 'plugin:pdf', agents: ['codex'] }];
  const all = ['claude', 'codex', 'gemini'];
  assert.deepEqual(agentsWithApps('use MCP higgsfield\n\nMake a clip', all, apps), ['claude']);
  assert.deepEqual(agentsWithApps('use MCP higgsfield\nuse plugin pdf\n\nBoth', all, apps), all);
  assert.deepEqual(agentsWithApps('use MCP gone\n\nHi', all, apps), all);
  assert.deepEqual(agentsWithApps('Make a clip', all, () => assert.fail('the lists are not read for an ordinary prompt')), all);
});

test('apps pin to the composer beside skills and survive the skill clean-up', () => {
  let layout = normalizeComposerLayout({ pins: ['model', 'mcp:higgsfield', 'mcp:google drive', 'mcp:', 'mcp:a"b', 'mcp:x\ny'], pinsRight: ['plugin:pdf'], v: 2 });
  assert.deepEqual([layout.pins, layout.pinsRight], [['model', 'mcp:higgsfield', 'mcp:google drive'], ['plugin:pdf']]);
  assert.deepEqual(pinnedSkills(layout), []);
  layout = togglePin(layout, 'mcp:google drive');
  assert.deepEqual(layout.pins, ['model', 'mcp:higgsfield']);
  assert.deepEqual(reconcileSkillPins({ layout, skills: [] }).layout.pins, ['model', 'mcp:higgsfield']);
  assert.equal(isAppId('skill:x'), false);
});

test('logos: the site behind a server address, or the file a plugin ships, never one outside its folder', () => {
  assert.equal(siteOf('https://mcp.higgsfield.ai/mcp'), 'higgsfield.ai');
  assert.equal(siteOf('https://api.example.co.uk/mcp'), 'example.co.uk');
  assert.equal(siteOf('https://app.dev/mcp'), 'app.dev');
  assert.equal(siteOf('npx server'), '');
  assert.equal(connectorSite('mcp:higgsfield'), 'higgsfield.ai');
  assert.equal(connectorSite('mcp:unknown'), '');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-icon-'));
  try {
    const install = (name, logo) => {
      const dir = path.join(root, 'cache', 'market', name, '1.0.0');
      fs.mkdirSync(path.join(dir, '.codex-plugin'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.codex-plugin', 'plugin.json'), JSON.stringify({ interface: { logo } }));
      fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    };
    fs.writeFileSync(path.join(root, 'secret.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    install('good', './logo.svg');
    install('bad', '../../../../secret.svg');
    assert.match(pluginIcon('good@market', { codexPlugins: root }), /^data:image\/svg\+xml;base64,/);
    assert.equal(pluginIcon('bad@market', { codexPlugins: root }), '');
    assert.equal(pluginIcon('..@market', { codexPlugins: root }), '');
    assert.equal(pluginIcon('missing@market', { codexPlugins: root }), '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
