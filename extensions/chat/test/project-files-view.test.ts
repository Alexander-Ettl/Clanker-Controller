'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VIEW_ID, orderProjects, readFolder, createProjectFilesView } = require('../lib/project-files-view.ts');
const pkg = require('../package.json');

class TreeItem { label: any; collapsibleState: any; constructor(label, state) { this.label = label; this.collapsibleState = state; } }
class ThemeIcon { static File = 'file-icon'; static Folder = 'folder-icon'; id: any; constructor(id) { this.id = id; } }
class EventEmitter { listeners: any[] = []; event = (fn) => { this.listeners.push(fn); return { dispose() {} }; }; fire(value) { for (const fn of this.listeners) fn(value); } dispose() {} }

function fixture(t, { activeId = null, pinnedIds = [] }: Record<string, any> = {}) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-project-files-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const make = (file) => { fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true }); fs.writeFileSync(path.join(tmp, file), 'x'); };
  for (const file of ['one/src/deep/a.ts', 'one/file10.txt', 'one/file2.txt', 'one/.git/HEAD', 'one/.env', 'two/readme.md']) make(file);
  const list = [
    { id: '1', name: 'One', root: path.join(tmp, 'one') },
    { id: '2', name: 'Two', root: path.join(tmp, 'two') },
    { id: '3', name: 'Ideas', root: null },
    { id: '4', name: 'Moved', root: path.join(tmp, 'not-there') },
  ];
  const state: Record<string, any> = { activeId, pinnedIds, visible: true, picks: [], commands: [], handlers: {}, revealed: [] };
  const on = (name) => (fn) => { state.handlers[name] = fn; return { dispose() {} }; };
  const vscode = {
    TreeItem, ThemeIcon, EventEmitter,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { file: fsPath => ({ scheme: 'file', fsPath }) },
    window: {
      createTreeView: (id, options) => { state.id = id; state.options = options; return { get visible() { return state.visible; }, onDidChangeVisibility: on('visibility'), reveal: async (node, options) => state.revealed.push([node.projectId, options]), dispose() {} }; },
      onDidChangeWindowState: on('windowState'),
      showQuickPick: async (items, options) => { const resolved = await items; state.picks.push({ items: resolved, options }); return state.choose(resolved); },
      showInformationMessage: async () => undefined,
    },
    workspace: { onDidCreateFiles: on('create'), onDidDeleteFiles: on('delete'), onDidRenameFiles: on('rename') },
    commands: { executeCommand: async (...args) => { state.commands.push(args); } },
  };
  const projects = { list: () => list.map(item => ({ ...item })), get: id => list.find(item => item.id === id) || null };
  const view = createProjectFilesView({ vscode, projects, activeId: () => state.activeId, pinnedIds: () => state.pinnedIds });
  t.after(() => view.dispose());
  let refreshes = 0;
  view.provider.onDidChangeTreeData(() => { refreshes++; });
  const children = async (node?) => view.provider.getChildren(node);
  return { tmp, list, state, view, children, item: node => view.provider.getTreeItem(node), refreshes: () => refreshes };
}

test('the current project comes first, then pinned ones in their order, then the rest as registered', () => {
  const projects = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }));
  const order = options => orderProjects(projects, options).map(project => project.id).join('');
  assert.equal(order({ activeId: 'd', pinnedIds: ['c', 'b'] }), 'dcbae');
  assert.equal(order({ activeId: 'b', pinnedIds: ['c', 'b'] }), 'bcade');
  assert.equal(order({}), 'abcde');
});

test('the top level lists every project closed and reads no folder; opening one reads that level only', async (t) => {
  const f = fixture(t, { activeId: '2', pinnedIds: ['4'] });
  const read = [], original = fs.promises.readdir;
  fs.promises.readdir = (folder, ...rest) => { read.push(path.relative(f.tmp, folder)); return original.call(fs.promises, folder, ...rest); };
  t.after(() => { fs.promises.readdir = original; });

  const top = await f.children();
  const items = top.map(f.item);
  assert.deepEqual(items.map(item => [item.label, item.description, item.collapsibleState, item.contextValue]), [
    ['Two', 'current', 1, 'project'], ['Moved', 'pinned', 1, 'project'], ['One', '', 1, 'project'], ['Ideas', 'no folder yet', 0, 'planning'],
  ]);
  assert.deepEqual(read, []);

  const one = await f.children(top[2]);
  assert.deepEqual(read, ['one']);
  assert.deepEqual(one.map(node => node.name), ['src', '.env', 'file2.txt', 'file10.txt'], 'folders first, numbers in order, .git left out');
  const file = f.item(one[2]);
  assert.deepEqual(file.command, { command: 'vscode.open', title: 'Open', arguments: [{ scheme: 'file', fsPath: path.join(f.tmp, 'one', 'file2.txt') }] });
  assert.equal(file.iconPath, ThemeIcon.File);
  assert.equal(file.resourceUri.fsPath, path.join(f.tmp, 'one', 'file2.txt'));
  assert.equal(f.view.provider.getParent(one[0]), top[2]);

  const gone = await f.children(top[1]);
  assert.match(gone[0].name, /folder is gone/);
  assert.equal(f.item(gone[0]).command, undefined);
});

test('a very large folder ends in a note, and a link to a folder can be opened', { skip: process.platform === 'win32' }, async (t) => {
  const f = fixture(t);
  fs.symlinkSync(path.join(f.tmp, 'two'), path.join(f.tmp, 'one', 'link'));
  fs.symlinkSync(path.join(f.tmp, 'nowhere'), path.join(f.tmp, 'one', 'broken'));
  const all = await readFolder(path.join(f.tmp, 'one'));
  assert.deepEqual(all.entries.map(entry => [entry.name, entry.directory]).slice(0, 4), [['link', true], ['src', true], ['.env', false], ['broken', false]]);
  const some = await readFolder(path.join(f.tmp, 'one'), 2);
  assert.deepEqual([some.entries.length, some.more], [2, 4]);
});

test('the tree is drawn again only for a real project change, and a hidden one reads nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { activeId: '1' });
  await f.children();
  f.view.projectsChanged();
  assert.equal(f.refreshes(), 0, 'nothing changed');
  f.state.activeId = '2';
  f.view.projectsChanged();
  assert.equal(f.refreshes(), 1);

  f.state.handlers.windowState({ focused: false });
  f.state.handlers.windowState({ focused: true });
  f.state.handlers.create();
  f.view.touch();
  t.mock.timers.tick(1000);
  assert.equal(f.refreshes(), 2, 'several reasons count as one');

  f.state.visible = false;
  f.state.activeId = '1';
  f.view.projectsChanged(); f.view.touch();
  t.mock.timers.tick(1000);
  assert.equal(f.refreshes(), 2);
  f.state.visible = true;
  f.state.handlers.visibility({ visible: true });
  t.mock.timers.tick(1000);
  assert.equal(f.refreshes(), 3, 'it catches up when it is shown');
});

test('Find File searches one project and opens the pick; without a row it asks for the project', async (t) => {
  const f = fixture(t);
  f.state.choose = items => items.find(item => item.label === 'a.ts');
  await f.view.findFile({ projectId: '1' });
  assert.equal(f.state.picks[0].options.title, 'Find File in One');
  assert.deepEqual(f.state.picks[0].items.find(item => item.label === 'a.ts').description, 'src/deep');
  assert.equal(f.state.commands[0][0], 'vscode.open');
  assert.equal(f.state.commands[0][1].fsPath, path.join(f.tmp, 'one', 'src', 'deep', 'a.ts'));

  f.state.choose = items => items.find(item => item.label === 'Two' || item.label === 'readme.md');
  await f.view.findFile();
  assert.deepEqual(f.state.picks[1].items.map(item => item.label), ['One', 'Two', 'Moved'], 'a project without a folder has no files');
  assert.equal(f.state.commands[1][1].fsPath, path.join(f.tmp, 'two', 'readme.md'));
});

test('reveal opens the section and then the project', async (t) => {
  const f = fixture(t);
  await f.view.reveal('2');
  assert.deepEqual(f.state.commands, [[`${VIEW_ID}.focus`]]);
  assert.deepEqual(f.state.revealed, [['2', { select: true, focus: true, expand: true }]]);
});

test('package.json contributes the section to Explorer, and every menu entry has a command', (t) => {
  const f = fixture(t);
  assert.equal(f.state.id, VIEW_ID);
  assert.ok(pkg.contributes.views.explorer.some(view => view.id === VIEW_ID));
  const commands = new Set(pkg.contributes.commands.map(command => command.command));
  const source = fs.readFileSync(path.join(__dirname, '..', 'extension.ts'), 'utf8');
  for (const entry of [...pkg.contributes.menus['view/item/context'], ...pkg.contributes.menus['view/title']]) {
    assert.ok(commands.has(entry.command), entry.command);
    assert.ok(source.includes(`registerCommand('${entry.command}'`), entry.command);
    assert.match(entry.when, /^view == aiChatPanel\.projectFiles\b/);
  }
});
