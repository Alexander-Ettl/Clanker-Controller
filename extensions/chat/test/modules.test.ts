'use strict';

// Optional modules: what is installed, what the organisation allows, and installing safely. Every case runs against the TypeScript
// steps and, when a clanker-core binary with `modules` is there, against the Rust service, so both keep the same rules.
const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const zlib: typeof import('node:zlib') = require('node:zlib');
const crypto: typeof import('node:crypto') = require('node:crypto');
const { spawnSync }: typeof import('node:child_process') = require('node:child_process');
const { Modules, parsePolicy, readPolicy, unpack, forAgent } = require('../lib/modules.ts');
const { linkModuleSkills } = require('../lib/skills-link.ts');

const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
function tgz(files: Record<string, string>, type = '0'): Buffer {
  const parts: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), head = Buffer.alloc(512);
    head.write(name, 0); head.write('0000644\0', 100); head.write('0000000\0', 108); head.write('0000000\0', 116);
    head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124); head.write('00000000000\0', 136);
    head.write('        ', 148); head.write(type, 156); head.write('ustar\x0000', 257, 'latin1');
    head.write(`${head.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
    parts.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...parts, Buffer.alloc(1024)]));
}
const manifest = (id: string, version: string) => JSON.stringify({ name: `clanker-${id}`, version, clanker: { schema: 1, id } });
const good = (version = '1.0.0') => tgz({ 'main.js': `// ${version}`, 'plugin.json': manifest('demo', version), 'skills/clanker-demo/SKILL.md': '---\nname: clanker-demo\n---\nRead me' });

const coreDir = path.join(process.env.CARGO_TARGET_DIR || path.join(os.homedir(), 'dev/tools/cargo-target/Clanker-Controller'), 'debug');
const core = process.env.CLANKER_CORE_BIN || path.join(coreDir, process.platform === 'win32' ? 'clanker-core.exe' : 'clanker-core');
const hasRust = fs.existsSync(core) && /modules/.test(String(spawnSync(core, ['modules'], { encoding: 'utf8', input: '', timeout: 10_000 }).stdout));

function setup(t: any, { rust }: { rust: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-modules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const catalog = path.join(dir, 'catalog.json'), policyFile = path.join(dir, 'policy.json');
  const env = { ...process.env, CLANKER_HOME: path.join(dir, 'home'), CLANKER_POLICY_FILE: policyFile };
  const offer = (archive: Buffer, version = '1.0.0') => {
    const file = path.join(dir, `demo-${version}-${sha(archive).slice(0, 6)}.tgz`);
    fs.writeFileSync(file, archive);
    fs.writeFileSync(catalog, JSON.stringify({ schema: 1, modules: [{ id: 'demo', title: 'Demo', summary: 'Shows how.', useWhen: 'a demo helps', commands: { demo: 'Runs it' }, permissions: ['Reads a file'], programs: [], version, size: archive.length, sha256: sha(archive), file: path.basename(file) }] }));
    return file;
  };
  const allow = (value: object | string) => fs.writeFileSync(policyFile, typeof value === 'string' ? value : JSON.stringify(value));
  allow('{}');
  const modules = new Modules({ catalog, env, rust: () => (rust ? { binary: core, prefixArgs: [] } : null) });
  return { dir, modules, offer, allow };
}

for (const rust of [false, true]) {
  const it = (name: string, run: (t: any) => Promise<void>) => test(`${rust ? 'Rust' : 'TypeScript'}: ${name}`, { skip: rust && !hasRust ? 'no clanker-core binary with modules' : false }, run);

  it('install, switch off, switch on, update and remove', async (t) => {
    const f = setup(t, { rust });
    const first = f.offer(good());
    assert.equal(f.modules.get('demo').status, 'available');
    await f.modules.install('demo', first);
    const on = f.modules.get('demo');
    assert.equal(on.status, 'on');
    assert.equal(fs.readFileSync(path.join(on.dir, 'main.js'), 'utf8'), '// 1.0.0');
    assert.equal(f.modules.forCommand('demo').id, 'demo');
    assert.equal(f.modules.forCommand('toString'), null);
    await f.modules.setEnabled('demo', false);
    assert.equal(f.modules.get('demo').status, 'off');
    await f.modules.setEnabled('demo', true);
    const second = f.offer(good('1.1.0'), '1.1.0');
    assert.deepEqual([f.modules.get('demo').status, f.modules.get('demo').update], ['on', true], 'the old version works until the new one is there');
    await f.modules.install('demo', second);
    assert.deepEqual([f.modules.get('demo').installedVersion, f.modules.get('demo').update], ['1.1.0', false]);
    await f.modules.remove('demo');
    assert.equal(f.modules.get('demo').status, 'available');
    await f.modules.remove('demo');
    await assert.rejects(f.modules.setEnabled('demo', true), /not installed/);
    await assert.rejects(f.modules.install('nope', second));
  });

  it('a file that is not the expected one leaves the installed module alone', async (t) => {
    const f = setup(t, { rust });
    await f.modules.install('demo', f.offer(good()));
    const other = path.join(f.dir, 'other.tgz');
    fs.writeFileSync(other, good('6.6.6'));
    await assert.rejects(f.modules.install('demo', other), /not the module/);
    assert.equal(f.modules.get('demo').status, 'on');
  });

  for (const [what, archive] of Object.entries({
    'a path that leaves the folder': tgz({ '../evil': 'x', 'main.js': '', 'plugin.json': manifest('demo', '1.0.0') }),
    'an absolute path': tgz({ '/tmp/evil': 'x', 'main.js': '', 'plugin.json': manifest('demo', '1.0.0') }),
    'a symbolic link': tgz({ link: '', 'main.js': '', 'plugin.json': manifest('demo', '1.0.0') }, '2'),
    'another module inside': tgz({ 'main.js': '', 'plugin.json': manifest('other', '1.0.0') }),
    'no program': tgz({ 'plugin.json': manifest('demo', '1.0.0') }),
    'no archive at all': Buffer.from('hello'),
  })) it(`refuses an archive with ${what}, even when the hash fits`, async (t) => {
    const f = setup(t, { rust });
    await assert.rejects(f.modules.install('demo', f.offer(archive)), (error: any) => !/organisation|not the module/.test(error.message));
    assert.equal(f.modules.get('demo').status, 'available');
    const left = fs.existsSync(f.modules.root) ? fs.readdirSync(f.modules.root).filter((name: string) => /staging|old/.test(name)) : [];
    assert.deepEqual(left, []);
  });

  it('the organisation blocks a module, also one that is installed', async (t) => {
    const f = setup(t, { rust });
    const file = f.offer(good());
    await f.modules.install('demo', file);
    f.allow({ modules: { blocked: ['demo'] } });
    assert.equal(f.modules.get('demo').status, 'blocked');
    await assert.rejects(f.modules.install('demo', file), /organisation/);
    await assert.rejects(f.modules.setEnabled('demo', true), /organisation/);
    await f.modules.remove('demo');
    f.allow('not json');
    assert.equal(f.modules.get('demo').status, 'blocked', 'an unreadable policy blocks everything');
    f.allow({ modules: { blocked: [] } });
    assert.equal(f.modules.get('demo').status, 'available', 'it could still be removed');
  });
}

test('a policy is read strictly', () => {
  assert.deepEqual(parsePolicy('{}'), { blockAll: false, blocked: [], downloads: true, alwaysAsk: false, error: null });
  assert.equal(parsePolicy('{"modules":{"blocked":"*"}}').blockAll, true);
  assert.deepEqual([parsePolicy('{"modules":{"downloads":false,"alwaysAsk":true}}')].map((p) => [p.downloads, p.alwaysAsk]), [[false, true]]);
  for (const text of ['[]', '{"modules":{"blocked":"demo"}}', '{"modules":{"blokced":["demo"]}}', '{"modules":{"downloads":"no"}}']) {
    const policy = parsePolicy(text);
    assert.ok(policy.blockAll && policy.error, text);
  }
});

test("a user's own policy file never replaces the one of the organisation", (t) => {
  const f = setup(t, { rust: false }), machine = path.join(f.dir, 'machine.json'), own = path.join(f.dir, 'own.json');
  fs.writeFileSync(machine, '{"modules":{"blocked":["demo"]}}');
  fs.writeFileSync(own, '{}');
  assert.deepEqual(readPolicy({ file: machine, env: { CLANKER_POLICY_FILE: own } }).blocked, ['demo']);
  assert.deepEqual(readPolicy({ file: path.join(f.dir, 'none.json'), env: { CLANKER_POLICY_FILE: own } }).blocked, []);
  assert.equal(readPolicy({ file: path.join(f.dir, 'none.json'), env: { CLANKER_POLICY_FILE: path.join(f.dir, 'gone.json') } }).blockAll, true, 'a named policy that is missing is not "no rules"');
});

test('agents hear where the guide is and which program is missing, and skills follow the module', async (t) => {
  const f = setup(t, { rust: false });
  await f.modules.install('demo', f.offer(good()));
  const info = f.modules.get('demo'), told = forAgent({ ...info, programs: [{ command: 'surely-not-here', title: 'Solver', install: 'get solver' }] });
  assert.match(told.readFirst[0], /clanker-demo[\\/]SKILL\.md$/);
  assert.match(told.alsoNeeds[0], /Solver.*get solver/);
  const home = path.join(f.dir, 'user'), link = path.join(home, '.agents', 'skills', 'clanker-demo');
  fs.mkdirSync(path.join(home, '.agents', 'skills', 'mine'), { recursive: true });
  const sync = (dirs: string[]) => linkModuleSkills({ root: f.modules.root, skillDirs: dirs, home, env: {} });
  sync([path.join(info.dir, 'skills')]);
  assert.ok(fs.existsSync(path.join(link, 'SKILL.md')));
  sync([]);
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'mine')), 'folders of the user stay');
});

test('archives are read without trusting their sizes', () => {
  assert.equal(unpack(good()).length, 3);
  assert.throws(() => unpack(zlib.gzipSync(zlib.gunzipSync(good()).subarray(0, 515))));
});
