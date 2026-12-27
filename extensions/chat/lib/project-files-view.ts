'use strict';

/**
 * "Clanker Projects" in VS Code's Explorer: every registered project beside the normal files, without making any of them
 * a workspace folder. A project costs nothing until it is opened: the top level comes from the registry alone, a folder is
 * read when it is expanded (that one level only), and nothing is watched. Open folders are read again when something
 * probably changed: the window gets focus, a turn ends, files are created, renamed or deleted in the editor.
 */

const fs = require('node:fs');
const path = require('node:path');
const { projectFiles } = require('./projects.ts');

const VIEW_ID = 'aiChatPanel.projectFiles';
/** What VS Code's own Explorer leaves out by default (`files.exclude`). */
const HIDDEN = new Set(['.git', '.svn', '.hg', '.DS_Store', 'Thumbs.db']);
/** A folder with more entries than this ends in a note; one row each for 100,000 images would freeze the tree. */
const ENTRY_LIMIT = 5000;
const FIND_LIMIT = 20_000;
const REFRESH_MS = 300;

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The project of the current chat first, then the pinned ones in their order, then the rest as registered. */
function orderProjects(projects, { activeId = null, pinnedIds = [] }: { activeId?: string | null; pinnedIds?: string[] } = {}) {
  const rank = (project) => {
    if (project.id === activeId) return -1;
    const pin = pinnedIds.indexOf(project.id);
    return pin < 0 ? pinnedIds.length : pin;
  };
  return [...projects].sort((a, b) => rank(a) - rank(b));
}

/** One level of a folder: folders first, then files, sorted like Explorer. Links count as what they point to. */
async function readFolder(folder, limit = ENTRY_LIMIT) {
  const found = await fs.promises.readdir(folder, { withFileTypes: true });
  const entries = await Promise.all(found.filter(entry => !HIDDEN.has(entry.name)).map(async (entry) => {
    let directory = entry.isDirectory();
    if (entry.isSymbolicLink()) directory = await fs.promises.stat(path.join(folder, entry.name)).then(stat => stat.isDirectory(), () => false);
    return { name: entry.name, directory };
  }));
  entries.sort((a, b) => Number(b.directory) - Number(a.directory) || names.compare(a.name, b.name));
  return { entries: entries.slice(0, limit), more: Math.max(0, entries.length - limit) };
}

function createProjectFilesView({ vscode, projects, activeId = () => null, pinnedIds = () => [] }: {
  vscode: any;
  projects: any;
  activeId?: () => string | null;
  pinnedIds?: () => string[];
}) {
  const changed = new vscode.EventEmitter();
  let shown = '';
  let timer: ReturnType<typeof setTimeout> | null = null;

  const listed = () => orderProjects(projects.list(), { activeId: activeId(), pinnedIds: pinnedIds() });
  const projectNode = (project) => ({
    kind: 'project', projectId: project.id, name: project.name, path: project.root, parent: undefined,
    resourceUri: project.root ? vscode.Uri.file(project.root) : undefined, // read by "Add to Clanker Controller"
  });
  /** What the top level shows. It is compared, so the tree is only drawn again when a project really changed. */
  const topLevel = () => JSON.stringify([activeId(), pinnedIds(), listed().map(project => [project.id, project.name, project.root])]);

  const provider = {
    onDidChangeTreeData: changed.event,
    getParent: (node) => node.parent,
    getTreeItem(node) {
      const { None, Collapsed } = vscode.TreeItemCollapsibleState;
      if (node.kind === 'note') return new vscode.TreeItem(node.name, None);
      const item = new vscode.TreeItem(node.name, node.kind === 'file' || !node.path ? None : Collapsed);
      // The project is part of the id: a project inside another project's folder shows the same paths twice.
      item.id = `${node.projectId}:${node.path || ''}`;
      item.contextValue = node.kind === 'project' && !node.path ? 'planning' : node.kind;
      item.tooltip = node.path || `${node.name} has no folder yet`;
      if (node.resourceUri) item.resourceUri = node.resourceUri; // the user's own file icon theme and Git colours
      item.iconPath = node.kind === 'file' ? vscode.ThemeIcon.File : node.path ? vscode.ThemeIcon.Folder : new vscode.ThemeIcon('lightbulb');
      if (node.kind === 'file') item.command = { command: 'vscode.open', title: 'Open', arguments: [node.resourceUri] };
      if (node.kind === 'project') item.description = node.projectId === activeId() ? 'current' : pinnedIds().includes(node.projectId) ? 'pinned' : node.path ? '' : 'no folder yet';
      return item;
    },
    async getChildren(node?) {
      if (!node) {
        shown = topLevel();
        return listed().map(projectNode);
      }
      if (!node.path || node.kind === 'file' || node.kind === 'note') return [];
      const note = (name) => ({ kind: 'note', projectId: node.projectId, name, path: null, parent: node });
      let read;
      try { read = await readFolder(node.path); } catch (error) {
        return [note(error?.code === 'ENOENT' ? 'This folder is gone. Use Manage Projects to locate it.' : `Could not be read: ${error?.message || error}`)];
      }
      const children = read.entries.map(entry => {
        const file = path.join(node.path, entry.name);
        return { kind: entry.directory ? 'folder' : 'file', projectId: node.projectId, name: entry.name, path: file, parent: node, resourceUri: vscode.Uri.file(file) };
      });
      return read.more ? [...children, note(`${read.more.toLocaleString()} more not shown. Use Find File in Project.`)] : children;
    },
  };

  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: provider, showCollapseAll: true, canSelectMany: true });
  const refresh = () => changed.fire(undefined);
  /** Reads the open folders again soon; several reasons at once count as one, and a hidden view reads nothing. */
  const touch = () => {
    if (!view.visible || timer) return;
    timer = setTimeout(() => { timer = null; if (view.visible) refresh(); }, REFRESH_MS);
    timer.unref?.();
  };
  const subscriptions = [
    changed, view,
    view.onDidChangeVisibility(({ visible }) => { if (visible) touch(); }),
    vscode.window.onDidChangeWindowState(({ focused }) => { if (focused) touch(); }),
    vscode.workspace.onDidCreateFiles(touch),
    vscode.workspace.onDidDeleteFiles(touch),
    vscode.workspace.onDidRenameFiles(touch),
  ];

  /** The project a command is about: the row it was used on, or a pick from the list. */
  async function pick(node, placeHolder) {
    const project = node?.projectId ? projects.get(node.projectId) : null;
    if (project) return project;
    const items = listed().filter(item => item.root).map(item => ({ label: item.name, description: item.root, project: item }));
    if (!items.length) { void vscode.window.showInformationMessage('Clanker Controller: No project has a folder yet. Use Manage Projects to add one.'); return null; }
    return (await vscode.window.showQuickPick(items, { placeHolder, matchOnDescription: true }))?.project || null;
  }

  async function findFile(node?) {
    const project = await pick(node, 'Find a file in which project?');
    if (!project?.root) return;
    const files = projectFiles(project.root, FIND_LIMIT);
    const items = files.then(list => list.map(file => {
      const folder = path.posix.dirname(file);
      const uri = vscode.Uri.file(path.join(project.root, file));
      return { label: path.posix.basename(file), description: folder === '.' ? '' : folder, resourceUri: uri, iconPath: vscode.ThemeIcon.File, uri };
    }));
    const picked = await vscode.window.showQuickPick(items, { title: `Find File in ${project.name}`, placeHolder: 'File name or path', matchOnDescription: true });
    if (picked) await vscode.commands.executeCommand('vscode.open', picked.uri);
  }

  return {
    provider,
    view,
    refresh,
    touch,
    pick,
    findFile,
    /** A project was added, renamed, removed or pinned, or the chat in front moved to another project. */
    projectsChanged: () => { if (view.visible && topLevel() !== shown) refresh(); },
    /** Opens the section and the project in it. */
    async reveal(projectId) {
      const project = projects.get(projectId);
      if (!project) return;
      await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
      await view.reveal(projectNode(project), { select: true, focus: true, expand: true });
    },
    dispose() {
      if (timer) clearTimeout(timer);
      for (const item of subscriptions) item.dispose();
    },
  };
}

module.exports = { VIEW_ID, ENTRY_LIMIT, orderProjects, readFolder, createProjectFilesView };
