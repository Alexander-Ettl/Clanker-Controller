'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverSkills, parseSkillFrontmatter, resolveAttachedSkillNotes, skillWatchDirs } = require('../lib/skills-catalog.js');

function writeSkill(root, name, content) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

test('discoverSkills classifies global, workspace, provider-reserved, and model-reserved skills with call syntax', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-test-'));
  try {
    const home = path.join(tmp, 'home');
    const workspace = path.join(tmp, 'workspace');
    const bundled = path.join(tmp, 'bundled');

    writeSkill(path.join(home, '.agents', 'skills'), 'ponytail', `---
name: ponytail
description: >
  Lazy senior dev mode.
  Smallest change that solves the task.
argument-hint: "[lite|full|ultra]"
---
Body`);
    writeSkill(path.join(home, '.claude', 'skills'), 'ponytail', `---
name: ponytail
description: Duplicate mirror
---`);
    writeSkill(path.join(home, '.claude', 'skills'), 'claude-only', `---
name: claude-only
description: Reserved for Claude Code.
---`);
    writeSkill(path.join(home, '.codex', 'skills', '.system'), 'openai-docs', `---
name: openai-docs
description: Codex documentation skill.
---`);
    writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'conversations', `---
name: conversations
description: Manage local Antigravity conversations.
disable-slash-command: true
---`);
    writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'agy-customizations', `---
name: agy-customizations
description: Antigravity customization guide.
---`);
    writeSkill(path.join(workspace, '.agents', 'skills'), 'clanker-ui', `---
name: clanker-ui
description: Verify Clanker UI changes.
---`);
    writeSkill(path.join(home, '.agents', 'skills'), 'tesler-flash', `---
name: tesler-flash
description: Tailored for a single model.
providers: [gemini]
models: [gemini-3.8-flash-high]
---`);
    writeSkill(bundled, 'clanker-load-agent', `---
name: clanker-load-agent
description: Delegate to another model.
---`);

    const result = discoverSkills({ workspaceDir: workspace, home, env: {}, bundledDir: bundled });
    const byName = new Map(result.skills.map((s) => [s.name, s]));

    assert.equal(result.summary.total, 8);
    assert.equal(result.summary.global, 3);
    assert.equal(result.summary.model, 1);
    assert.equal(result.summary.provider, 4);
    assert.equal(result.summary.workspace, 1);

    const ponytail = byName.get('ponytail');
    assert.equal(ponytail.scope, 'global');
    assert.equal(ponytail.description, 'Lazy senior dev mode. Smallest change that solves the task.');
    assert.deepEqual(ponytail.calls, [
      { command: '/ponytail [lite|full|ultra]', note: 'Claude · Antigravity · Copilot' },
      { command: '$ponytail', note: 'Codex' },
    ]);
    assert.equal(ponytail.insert, '/ponytail ');
    assert.equal(ponytail.insertByAgent.codex, '$ponytail ');

    const clankerUi = byName.get('clanker-ui');
    assert.equal(clankerUi.scope, 'global');
    assert.equal(clankerUi.origin, 'workspace');

    const codexSkill = byName.get('openai-docs');
    assert.equal(codexSkill.scope, 'provider');
    assert.deepEqual(codexSkill.providers, ['codex']);
    assert.equal(codexSkill.origin, 'builtin');
    assert.deepEqual(codexSkill.calls, [{ command: '$openai-docs', note: 'Codex' }]);
    assert.equal(codexSkill.insert, '$openai-docs ');

    const claudeSkill = byName.get('claude-only');
    assert.equal(claudeSkill.scope, 'provider');
    assert.deepEqual(claudeSkill.providers, ['claude']);
    assert.deepEqual(claudeSkill.calls, [{ command: '/claude-only', note: 'Claude Code' }]);

    const convSkill = byName.get('conversations');
    assert.equal(convSkill.scope, 'provider');
    assert.deepEqual(convSkill.providers, ['gemini']);
    assert.equal(convSkill.disableSlashCommand, true);
    assert.deepEqual(convSkill.calls, [{ command: 'use the conversations skill', note: 'Mention in prompt' }]);
    assert.equal(convSkill.insert, 'Use the conversations skill: ');

    const modelSkill = byName.get('tesler-flash');
    assert.equal(modelSkill.scope, 'model');
    assert.deepEqual(modelSkill.models, ['gemini-3.8-flash-high']);
    assert.deepEqual(modelSkill.providers, ['gemini']);
    assert.deepEqual(modelSkill.calls, [{ command: '/tesler-flash', note: 'Antigravity' }]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills follows symlinked skill directories and skips dotfiles', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-link-'));
  try {
    const home = path.join(tmp, 'home');
    const source = path.join(tmp, 'synced');
    writeSkill(source, 'web-frontend-design', '---\nname: web-frontend-design\ndescription: Polished UI design.\n---\n');
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(path.join(agentsDir, '.trash', 'deleted'), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, '.trash', 'deleted', 'SKILL.md'), '---\nname: deleted\n---\n');
    fs.symlinkSync(path.join(source, 'web-frontend-design'), path.join(agentsDir, 'web-frontend-design'), 'dir');

    const result = discoverSkills({ home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.deepEqual(result.skills.map((s) => s.name), ['web-frontend-design']);
    assert.equal(result.skills[0].scope, 'global');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseSkillFrontmatter supports YAML list providers and models', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-fm-'));
  try {
    const file = writeSkill(tmp, 'custom', `---
name: custom-skill
description: Multi-line list test
author: Dietrich Gebert
source: https://github.com/DietrichGebert/ponytail
providers:
  - claude
  - antigravity
models:
  - claude-opus-5-5
---`);
    const meta = parseSkillFrontmatter(file);
    assert.equal(meta.name, 'custom-skill');
    assert.equal(meta.author, 'Dietrich Gebert');
    assert.equal(meta.authorUrl, 'https://github.com/DietrichGebert/ponytail');
    assert.deepEqual(meta.providers, ['claude', 'gemini']);
    assert.deepEqual(meta.models, ['claude-opus-5-5']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills resolves authors from frontmatter, LICENSE fallback, and built-in vendors', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-authors-'));
  try {
    const home = path.join(tmp, 'home');
    const bundled = path.join(tmp, 'bundled');
    writeSkill(path.join(home, '.agents', 'skills'), 'council', '---\nname: council\ndescription: Multi-model council.\n---\n');
    fs.writeFileSync(path.join(home, '.agents', 'skills', 'council', 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 Example Author\n');
    writeSkill(path.join(home, '.agents', 'skills'), 'nested-meta', '---\nname: nested-meta\ndescription: Nested metadata author.\nmetadata:\n  author: Google Gemini\n  source: https://github.com/google-gemini/demolab\n---\n');
    writeSkill(path.join(home, '.codex', 'skills', '.system'), 'imagegen', '---\nname: imagegen\ndescription: Generate images.\n---\n');
    fs.writeFileSync(path.join(home, '.codex', 'skills', '.system', 'imagegen', 'LICENSE.txt'), 'Apache License\n"Licensor" shall mean the copyright owner or entity authorized by the copyright owner.\n');
    writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'agy-customizations', '---\nname: agy-customizations\ndescription: Guide.\n---\n');
    writeSkill(bundled, 'clanker-load-agent', '---\nname: clanker-load-agent\ndescription: Delegate.\n---\n');

    const { skills } = discoverSkills({ home, env: {}, bundledDir: bundled });
    const byName = new Map(skills.map((s) => [s.name, s]));
    assert.equal(byName.get('council').author, 'Example Author');
    assert.equal(byName.get('nested-meta').author, 'Google Gemini');
    assert.equal(byName.get('nested-meta').authorUrl, 'https://github.com/google-gemini/demolab');
    assert.equal(byName.get('imagegen').author, 'OpenAI');
    assert.equal(byName.get('agy-customizations').author, 'Google Antigravity');
    assert.equal(byName.get('clanker-load-agent').author, 'Clanker Controller');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills scans enabled Claude and Codex plugins and skips disabled/unenabled cache entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-plugins-'));
  try {
    const home = path.join(tmp, 'home');
    const claudePluginDir = path.join(home, '.claude', 'plugins', 'cache', 'earthtojake', 'text-to-cad', '0.11.21');
    const codexOldDir = path.join(home, '.codex', 'plugins', 'cache', 'earthtojake', 'text-to-cad', '0.10.0');
    const codexNewDir = path.join(home, '.codex', 'plugins', 'cache', 'earthtojake', 'text-to-cad', '0.11.21');
    const codexDisabledDir = path.join(home, '.codex', 'plugins', 'cache', 'openai-curated-remote', 'unused-pack', '0.1.0');
    const codexBuiltinDir = path.join(home, '.codex', 'plugins', 'cache', 'openai-primary-runtime', 'pdf', '26.1123.11515');

    writeSkill(path.join(claudePluginDir, 'skills'), 'cad', '---\nname: cad\ndescription: 3D CAD modeling.\n---\n');
    writeSkill(path.join(claudePluginDir, 'skills'), 'fea', '---\nname: fea\ndescription: Structural FEA.\n---\n');
    writeSkill(path.join(codexOldDir, 'skills'), 'cad', '---\nname: cad\ndescription: Old version.\n---\n');
    writeSkill(path.join(codexNewDir, 'skills'), 'cad', '---\nname: cad\ndescription: 3D CAD modeling.\n---\n');
    writeSkill(path.join(codexNewDir, 'skills'), 'print3d', '---\nname: print3d\ndescription: 3D printing prep.\n---\n');
    writeSkill(path.join(codexDisabledDir, 'skills'), 'never-shown', '---\nname: never-shown\ndescription: Cached but disabled.\n---\n');
    writeSkill(path.join(codexBuiltinDir, 'skills'), 'pdf', '---\nname: pdf\ndescription: PDF tools.\n---\n');

    fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({
      enabledPlugins: { 'text-to-cad@earthtojake': true, 'disabled@other': false },
    }), 'utf8');
    fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: {
        'text-to-cad@earthtojake': [{ scope: 'user', installPath: claudePluginDir, version: '0.11.21' }],
      },
    }), 'utf8');

    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), [
      '[plugins."text-to-cad@earthtojake"]',
      'enabled = true',
      '',
      '[plugins."pdf@openai-primary-runtime"]',
      'enabled = true',
      '',
      '[plugins."unused-pack@openai-curated-remote"]',
      'enabled = false',
    ].join('\n'), 'utf8');

    const { skills } = discoverSkills({ home, env: {}, bundledDir: path.join(tmp, 'empty') });
    const byName = new Map(skills.map((s) => [s.name, s]));

    assert.equal(byName.has('never-shown'), false, 'disabled cached Codex plugin must not appear');
    assert.deepEqual(byName.get('cad').providers, ['claude', 'codex']);
    assert.equal(byName.get('cad').origin, 'user');
    assert.equal(byName.get('cad').plugin, 'text-to-cad@earthtojake');
    assert.deepEqual(byName.get('fea').providers, ['claude']);
    assert.deepEqual(byName.get('print3d').providers, ['codex']);
    assert.ok(byName.get('print3d').file.includes('0.11.21'), 'picks latest Codex plugin version');
    assert.equal(byName.get('pdf').origin, 'builtin');

    // Cross-agent attached skill resolution:
    // - Gemini does not have text-to-cad natively -> receives exact SKILL.md path.
    const forGemini = resolveAttachedSkillNotes('use skill cad\nuse skill print3d\n\nBuild a bracket', 'gemini', { home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.ok(forGemini.includes('Attached skill "cad":'), 'injects cad path for Gemini');
    assert.ok(forGemini.includes('Attached skill "print3d":'), 'injects print3d path for Gemini');
    assert.ok(forGemini.includes('SKILL.md'));
    // - Codex has cad and print3d natively -> no redundant note injected.
    const forCodex = resolveAttachedSkillNotes('use skill cad\nuse skill print3d\n\nBuild a bracket', 'codex', { home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.equal(forCodex, '');
    // - Codex running Claude-only fea -> receives exact SKILL.md path.
    const feaForCodex = resolveAttachedSkillNotes('use skill fea\n\nCheck stress', 'codex', { home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.ok(feaForCodex.includes(path.join(claudePluginDir, 'skills', 'fea', 'SKILL.md')));
    // - Normal prompt without skill chip -> empty string.
    assert.equal(resolveAttachedSkillNotes('Just a normal prompt', 'gemini', { home, env: {}, bundledDir: path.join(tmp, 'empty') }), '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills parses replaces/aliases frontmatter and skillWatchDirs resolves symlinked pinned skill targets', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-watch-'));
  try {
    const home = path.join(tmp, 'home');
    const synced = path.join(tmp, 'synced');
    const targetFile = writeSkill(synced, '2d-visual-design', [
      '---',
      'name: 2d-visual-design',
      'description: Functional 2D layouts.',
      'replaces: [web-frontend-design]',
      '---',
    ].join('\n'));
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.symlinkSync(path.join(synced, '2d-visual-design'), path.join(agentsDir, '2d-visual-design'), 'dir');

    const { skills } = discoverSkills({ home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.deepEqual(skills[0].replaces, ['web-frontend-design']);

    const dirs = skillWatchDirs({ home, env: {}, bundledDir: path.join(tmp, 'empty'), pinnedFiles: [skills[0].file] });
    assert.ok(dirs.includes(path.resolve(agentsDir)), 'watches user skill root');
    assert.ok(dirs.includes(fs.realpathSync(path.dirname(targetFile))), 'watches pinned skill real folder');
    assert.ok(dirs.includes(fs.realpathSync(synced)), 'watches parent of symlinked skill target');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
