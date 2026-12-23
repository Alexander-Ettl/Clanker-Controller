const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EventEmitter }: typeof import('node:events') = require('node:events');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { findSlicers, openInSlicer, SLICER_ICONS } = require('../lib/slicer.ts');

const where = (platform: string, files: string[], env = {}) => findSlicers({
  platform, home: '/home/me', env, exists: (f: string) => files.includes(f), list: (dir: string) => files.filter((f) => path.posix.dirname(f) === dir).map((f) => path.posix.basename(f)),
}).map((s: { id: string; command: string }) => [s.id, s.command]);

test('finds slicers from PATH, Flatpak, AppImages and Windows program folders', () => {
  assert.deepEqual(where('linux', ['/home/me/.local/bin/bambu-studio', '/var/lib/flatpak/exports/bin/com.prusa3d.PrusaSlicer', '/home/me/Applications/OrcaSlicer_Linux_V2.3.0.AppImage']), [
    ['orcaslicer', '/home/me/Applications/OrcaSlicer_Linux_V2.3.0.AppImage'], ['prusaslicer', '/var/lib/flatpak/exports/bin/com.prusa3d.PrusaSlicer'], ['bambu-studio', '/home/me/.local/bin/bambu-studio'],
  ]);
  assert.deepEqual(where('win32', ['C:\\Program Files\\Bambu Studio\\bambu-studio.exe'], { ProgramFiles: 'C:\\Program Files' }), [['bambu-studio', 'C:\\Program Files\\Bambu Studio\\bambu-studio.exe']]);
  assert.deepEqual(where('linux', []), []);
});

test('opens the model in the slicer that made it and never through a shell', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slicer-'));
  const file = path.join(dir, 'a b;rm.3mf');
  fs.writeFileSync(file, 'x');
  const calls: any[] = [];
  const spawn = (command: string, args: string[], options: any) => {
    calls.push([command, args, options.shell]);
    const child: any = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  const search = { platform: 'linux', home: '/home/me', env: { PATH: '/bin2' }, exists: (f: string) => ['/bin2/orca-slicer', '/bin2/bambu-studio'].includes(f), list: () => [] };
  assert.deepEqual(await openInSlicer(file, 'bambu-studio', { search, spawn }), { id: 'bambu-studio', message: 'Opened in Bambu Studio' });
  assert.deepEqual(calls, [['/bin2/bambu-studio', [file], undefined]]);
  await assert.rejects(openInSlicer(path.join(dir, 'gone.stl'), '', { search, spawn }), /no longer there/);
  await assert.rejects(openInSlicer(path.join(dir, 'notes.txt'), '', { search, spawn }), /Slicers open/);
  await assert.rejects(openInSlicer(file, '', { search: { ...search, exists: () => false }, spawn }), /No slicer found/);
  fs.rmSync(dir, { recursive: true });
});

test('right-click targets include installed slicers with official icons for printable models only', () => {
  const copyTargets = require('../webview-src/scripts/copy-targets.ts');
  const slicers = [
    { id: 'orcaslicer', label: 'OrcaSlicer', icon: SLICER_ICONS.orcaslicer },
    { id: 'bambu-studio', label: 'Bambu Studio', icon: SLICER_ICONS['bambu-studio'] },
  ];
  assert.match(SLICER_ICONS['bambu-studio'], /#00AE42/);
  assert.match(SLICER_ICONS.orcaslicer, /#009789/);
  const makeBadge = (filePath: string, isDir = false) => {
    const badge: any = {
      dataset: { path: filePath, ...(isDir ? { dir: '1' } : {}) },
      closest(sel: string) { return sel === '.file-badge' ? badge : null; },
    };
    return badge;
  };
  const printable = copyTargets.targetsAt(makeBadge('/tmp/case.3mf'), { slicers });
  assert.deepEqual(
    printable.filter((t: any) => t.kind === 'openInSlicer').map((t: any) => [t.label, t.slicer, t.path, Boolean(t.icon?.startsWith('<svg'))]),
    [
      ['Open in OrcaSlicer', 'orcaslicer', '/tmp/case.3mf', true],
      ['Open in Bambu Studio', 'bambu-studio', '/tmp/case.3mf', true],
    ],
  );
  const noneInstalled = copyTargets.targetsAt(makeBadge('/tmp/case.3mf'), { slicers: [] });
  assert.equal(noneInstalled.some((t: any) => t.kind === 'openInSlicer'), false);
  const plain = copyTargets.targetsAt(makeBadge('/tmp/notes.md'), { slicers });
  assert.equal(plain.some((t: any) => t.kind === 'openInSlicer'), false);
  const folder = copyTargets.targetsAt(makeBadge('/tmp/parts.3mf', true), { slicers });
  assert.equal(folder.some((t: any) => t.kind === 'openInSlicer'), false);
});
