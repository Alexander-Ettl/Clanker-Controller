'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PRESET_LIST,
  presetIcons,
  sanitizeSkillSvg,
  normalizeSkillPrefs,
  resolveSkillIconSvg,
  generateSkillIcon,
} = require('../lib/skill-prefs.js');
const { discoverCliExtensions, addMcpServer } = require('../lib/cli-extensions.js');
const { normalizeEvent } = require('../lib/stream-engine.js');

test('presetIcons loads all 48 safe monochrome SVGs and sanitizes untrusted SVG', () => {
  const presets = presetIcons();
  assert.equal(PRESET_LIST.length, 48);
  assert.equal(Object.keys(presets).length, PRESET_LIST.length);
  assert.match(presets.frontend, /^<svg viewBox=/);
  assert.match(presets.council, /<circle.*<circle.*<circle/, 'council icon depicts multiple people/agents');
  assert.equal(sanitizeSkillSvg('<svg viewBox="0 0 16 16"><script>alert(1)</script><path d="M2 2h12" onclick="evil()"/></svg>'),
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2h12"/></svg>');
  assert.equal(sanitizeSkillSvg('<svg viewBox="0 0 16 16"><path d="M2 2h12"/><img/src=x/onerror=alert(1)><animate onbegin="alert(1)"/><scr<script></script>ipt>alert(1)</script></svg>'),
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2h12"/></svg>');
  assert.equal(sanitizeSkillSvg('<svg viewBox="bad"><path d="M2 2h12" style="background:url(javascript:alert(1))"/></svg>'),
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2h12"/></svg>');
  assert.equal(sanitizeSkillSvg('<div>not svg</div>'), '');
});

test('normalizeSkillPrefs and generateSkillIcon work with AI response and offline fallback', async () => {
  const prefs = normalizeSkillPrefs({
    favorites: ['web-frontend-design', 'web-frontend-design', ''],
    icons: {
      'web-frontend-design': { kind: 'preset', id: 'frontend' },
      'bad': { kind: 'preset', id: 'does-not-exist' },
      'custom': { kind: 'svg', svg: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>' },
    },
  });
  assert.deepEqual(prefs.favorites, ['web-frontend-design']);
  assert.equal(prefs.icons.bad, undefined);
  assert.ok(resolveSkillIconSvg(prefs.icons['web-frontend-design']).includes('<svg'));

  const ai = await generateSkillIcon({
    skill: { name: 'web-frontend-design', description: 'Build web UIs' },
    groqKey: 'test-key',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2"/></svg>' } }] }),
    }),
  });
  assert.equal(ai.source, 'ai');
  assert.match(ai.svg, /<rect/);

  const fallback1 = await generateSkillIcon({ skill: { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers' } });
  const fallback2 = await generateSkillIcon({
    skill: { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers' },
    previousSvg: fallback1.svg,
    avoidSvgs: [fallback1.svg],
  });
  const fallback3 = await generateSkillIcon({
    skill: { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers' },
    previousSvg: fallback2.svg,
    avoidSvgs: [fallback1.svg, fallback2.svg],
  });
  assert.equal(fallback1.source, 'synth');
  assert.match(fallback1.svg, /^<svg viewBox="0 0 16 16"/);
  assert.notEqual(fallback2.svg, fallback1.svg, 'repeated AI generate produces a new variation');
  assert.notEqual(fallback3.svg, fallback1.svg, 'third AI generate stays distinct from first');
  assert.notEqual(fallback3.svg, fallback2.svg, 'third AI generate stays distinct from second');
  assert.doesNotMatch(fallback1.svg, /M6 8h4M8 6v4/, 'council icon is not a generic box with a plus sign');

  // Verify AI request passes high temperature, variation seed, and retries if LLM repeats previousSvg
  const seenPrompts = [];
  let aiCall = 0;
  const aiVaried = await generateSkillIcon({
    skill: { name: 'council', description: 'Debate across independent reviewers' },
    groqKey: 'test-key',
    previousSvg: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>',
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      seenPrompts.push({ temp: body.temperature, user: body.messages[1].content });
      aiCall++;
      const svg = aiCall === 1
        ? '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>'
        : '<svg viewBox="0 0 16 16"><circle cx="4" cy="6" r="2"/><circle cx="12" cy="6" r="2"/></svg>';
      return { ok: true, json: async () => ({ choices: [{ message: { content: svg } }] }) };
    },
  });
  assert.equal(aiVaried.source, 'ai');
  assert.equal(aiCall, 2, 'retries when LLM repeats previousSvg');
  assert.ok(seenPrompts[0].temp >= 0.85, 'uses creative high temperature for variations');
  assert.match(seenPrompts[0].user, /seed #/i, 'includes fresh variation seed in prompt');
  assert.match(aiVaried.svg, /cx="4".*cx="12"/);
});

test('cli-extensions discovers and writes MCP servers across workspace, Claude, Codex, Gemini, and Copilot', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-ws-'));
  try {
    addMcpServer({ target: 'workspace', name: 'figma', transport: 'http', url: 'https://mcp.figma.com/mcp', workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'claude', name: 'github', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'codex', name: 'postgres', transport: 'stdio', command: 'npx', args: ['-y', 'pg-mcp'], workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'gemini', name: 'blender', transport: 'stdio', command: 'uvx', args: ['blender-mcp'], workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'copilot', name: 'linear', transport: 'http', url: 'https://mcp.linear.app', workspaceDir: ws, home, env: {} });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'figma@official': true } }));
    fs.mkdirSync(path.join(home, '.copilot', 'installed-plugins', 'copilot-review'), { recursive: true });

    const found = discoverCliExtensions({ workspaceDir: ws, home, env: {} });
    assert.deepEqual(found.mcps.map((m) => `${m.provider}:${m.name}`).sort(), [
      'claude:github',
      'codex:postgres',
      'copilot:linear',
      'gemini:blender',
      'workspace:figma',
    ]);
    assert.deepEqual(found.plugins.map((p) => `${p.provider}:${p.name}`).sort(), [
      'claude:figma@official',
      'copilot:copilot-review',
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('cli-extensions honors CLAUDE_CONFIG_DIR, project-local MCPs, BOM JSON, and layered Claude plugin overrides', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-claude-home-'));
  const claudeDir = path.join(home, 'custom-claude');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-claude-ws-'));
  try {
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(path.join(ws, '.claude'), { recursive: true });
    const resolvedWs = path.resolve(ws).split(path.sep).join('/');
    fs.writeFileSync(path.join(claudeDir, '.claude.json'), '\uFEFF' + JSON.stringify({
      mcpServers: { userMcp: { type: 'http', url: 'https://user.example/mcp' } },
      projects: { [resolvedWs]: { mcpServers: { localMcp: { command: 'node', args: ['srv.js'] } } } },
    }));
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'keep@mp': true, 'drop-local@mp': true, 'drop-proj@mp': true } }));
    fs.writeFileSync(path.join(claudeDir, 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'drop-local@mp': false, 'user-local@mp': true } }));
    fs.writeFileSync(path.join(ws, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'drop-proj@mp': false, 'proj-only@mp': true } }));
    fs.writeFileSync(path.join(ws, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'proj-local@mp': true } }));

    addMcpServer({ target: 'claude', name: 'added', transport: 'http', url: 'https://added.example/mcp', workspaceDir: ws, home, env: { CLAUDE_CONFIG_DIR: claudeDir } });
    const found = discoverCliExtensions({ workspaceDir: ws, home, env: { CLAUDE_CONFIG_DIR: claudeDir } });
    assert.deepEqual(found.mcps.map(m => `${m.provider}:${m.name}`).sort(), [
      'claude (local):localMcp',
      'claude:added',
      'claude:userMcp',
    ]);
    assert.deepEqual(found.plugins.map(p => p.name).sort(), [
      'keep@mp',
      'proj-local@mp',
      'proj-only@mp',
      'user-local@mp',
    ]);

    const init = normalizeEvent({
      type: 'system',
      subtype: 'init',
      session_id: 'sess-ext',
      plugins: [{ name: 'figma@official', status: 'loaded' }, 'local-skill@skills-dir'],
      mcp_servers: [{ name: 'github', status: 'connected' }, { name: 'broken', status: 'failed' }],
    }, 'claude');
    assert.deepEqual(init.claudeExtensions, {
      plugins: [{ name: 'figma@official', status: 'loaded' }, { name: 'local-skill@skills-dir', status: 'loaded' }],
      mcps: [{ name: 'github', status: 'connected' }, { name: 'broken', status: 'failed' }],
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
