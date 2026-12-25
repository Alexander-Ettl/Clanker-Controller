'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { linkBundledSkills } = require('../lib/skills-link.ts');
const { BLOCK_SHAPES, SHAPES_EVERY_TURNS, capabilitiesHint, visualShapesHint } = require('../lib/capabilities-hint.ts');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundled = path.join(root, 'ext', 'skills');
  for (const name of ['clanker-ui-blocks', 'clanker-orchestrate']) {
    fs.mkdirSync(path.join(bundled, name), { recursive: true });
    fs.writeFileSync(path.join(bundled, name, 'SKILL.md'), `---\nname: ${name}\ndescription: x\n---\n`);
  }
  fs.mkdirSync(path.join(bundled, 'not-a-skill'), { recursive: true });
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  return { root, bundled, home, link: (extra = {}) => linkBundledSkills({ bundledDir: bundled, home, env: {}, ...extra }) };
}

test('every installed agent home and the shared folder get each bundled skill, and agents that are not installed are skipped', (t) => {
  const f = fixture(t);
  const result = f.link();
  assert.equal(result.linked.length, 6, 'two skills in three folders');
  for (const dir of [path.join(f.home, '.agents', 'skills'), path.join(f.home, '.claude', 'skills'), path.join(f.home, '.codex', 'skills')]) {
    assert.equal(fs.realpathSync(path.join(dir, 'clanker-ui-blocks')), fs.realpathSync(path.join(f.bundled, 'clanker-ui-blocks')));
    assert.ok(fs.existsSync(path.join(dir, 'clanker-ui-blocks', 'SKILL.md')));
    assert.equal(fs.existsSync(path.join(dir, 'not-a-skill')), false);
  }
  assert.equal(fs.existsSync(path.join(f.home, '.gemini')), false, 'no folder is invented for an agent that is not installed');
  assert.equal(fs.existsSync(path.join(f.home, '.grok')), false);
});

test('a second run changes nothing', (t) => {
  const f = fixture(t);
  f.link();
  const again = f.link();
  assert.deepEqual([again.linked.length, again.repaired.length], [0, 0]);
});

test('a link left dangling by an older install is repaired, but a working link or a real folder is never replaced', (t) => {
  const f = fixture(t);
  const gone = path.join(f.root, 'old-install', 'skills', 'clanker-ui-blocks');
  fs.mkdirSync(path.join(f.home, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(gone, path.join(f.home, '.claude', 'skills', 'clanker-ui-blocks'), 'dir');
  const mine = path.join(f.home, '.codex', 'skills', 'clanker-ui-blocks');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'SKILL.md'), 'my own copy');
  const result = f.link();
  assert.deepEqual(result.repaired, [path.join(f.home, '.claude', 'skills', 'clanker-ui-blocks')]);
  assert.equal(fs.realpathSync(path.join(f.home, '.claude', 'skills', 'clanker-ui-blocks')), fs.realpathSync(path.join(f.bundled, 'clanker-ui-blocks')));
  assert.equal(fs.readFileSync(path.join(mine, 'SKILL.md'), 'utf8'), 'my own copy', 'a real folder stays exactly as it was');
});

test('a skill another tool manages in the shared folder is not shadowed in any agent home', (t) => {
  const f = fixture(t);
  const managed = path.join(f.home, '.agents', 'skills', 'clanker-ui-blocks');
  fs.mkdirSync(managed, { recursive: true });
  fs.writeFileSync(path.join(managed, 'SKILL.md'), 'managed elsewhere');
  const result = f.link();
  assert.equal(fs.existsSync(path.join(f.home, '.claude', 'skills', 'clanker-ui-blocks')), false);
  assert.ok(result.kept.includes(managed));
  assert.ok(fs.existsSync(path.join(f.home, '.claude', 'skills', 'clanker-orchestrate')), 'the other skill is still linked');
});

test('dry run reports but writes nothing, and a missing bundled folder is harmless', (t) => {
  const f = fixture(t);
  const lines = [];
  const result = f.link({ dryRun: true, log: (line) => lines.push(line) });
  assert.equal(result.linked.length, 6);
  assert.equal(fs.existsSync(path.join(f.home, '.agents')), false);
  assert.deepEqual(linkBundledSkills({ bundledDir: path.join(f.root, 'nope'), home: f.home, env: {} }), { linked: [], repaired: [], kept: [] });
});

test('the capability index names each feature, protects secrets and points at the skill file', () => {
  const hint = capabilitiesHint('/ext/skills/clanker-controller/SKILL.md');
  assert.match(hint, /```clanker-ui/);
  assert.match(hint, /chart.*plot.*calculator.*KPI.*comparison.*map/i);
  assert.match(hint, /flowchart/i);
  assert.match(hint, /--mode cartoon/);
  assert.match(hint, /Secure Text Transfer/);
  assert.match(hint, /never ask for secrets in chat/);
  assert.match(hint, /clanker-ctl/);
  assert.ok(hint.includes('/ext/skills/clanker-controller/SKILL.md'));
  assert.ok(hint.split(/\s+/).length < 150, 'about 130 words: it is paid on every new session');
});

test('the capability index names a module as a tool when it is on and as something to ask for when it is not', () => {
  const module = { id: 'simulation', title: 'Simulation', useWhen: 'a part carries a load', commands: { fea: 'x', collisions: 'y' } };
  const hint = (status) => capabilitiesHint('/s.md', [{ ...module, status }]);
  assert.match(hint('on'), /when a part carries a load: `clanker-preview fea\|collisions` \(skill clanker-simulation\)/);
  assert.match(hint('available'), /clanker_module_install.*simulation \(when a part carries a load\)/);
  assert.doesNotMatch(hint('blocked'), /simulation/);
  assert.doesNotMatch(capabilitiesHint('/s.md'), /simulation|fea|module/i, 'a computer without modules hears nothing about them');
});

test('every block format in the shapes hint is valid, and it returns every few turns', () => {
  const { prepareSpec } = require('../webview-src/scripts/clanker-ui-blocks.ts');
  for (const raw of BLOCK_SHAPES) {
    const res = prepareSpec(JSON.parse(raw));
    assert.ok(res.ok && !res.skipped, `${raw}: ${res.error || res.warnings}`);
  }
  assert.match(visualShapesHint({ freshSession: true, turnIndex: 3 }), /"type":"timeline"/);
  assert.equal(visualShapesHint({ turnIndex: 3 }), '');
  assert.ok(visualShapesHint({ turnIndex: SHAPES_EVERY_TURNS }));
});

test('the bundled clanker-controller skill is a short router that names every capability', () => {
  const file = path.resolve(__dirname, '..', 'skills', 'clanker-controller', 'SKILL.md');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^---\nname: clanker-controller\n/);
  for (const word of ['clanker-ui', 'clanker-preview', 'cartoon', 'Secure Text Transfer', 'stage open', 'clanker-orchestrate', 'clanker-load-agent', 'council']) assert.ok(text.includes(word), word);
  assert.ok(text.split(/\s+/).length < 660, 'a router, not a manual: it is loaded whenever an agent opens it');
});
