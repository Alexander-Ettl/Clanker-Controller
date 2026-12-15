'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { realPath } = require('./projects.ts');
const { managedRoot } = require('./chat-worktree.ts');

const PENDING_TTL_MS = 5000;

function pathKey(folder) {
  if (!folder) return '';
  const resolved = realPath(folder);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function defaultWorktreeRoot() {
  try { return managedRoot(); } catch { return ''; }
}

/** True when VS Code opened an isolated /worktree open window under `~/.clanker/worktrees`. */
function isWorktreeWindow(workspaceFolders, worktreeRoot = defaultWorktreeRoot()) {
  if (!Array.isArray(workspaceFolders) || workspaceFolders.length !== 1 || !worktreeRoot) return false;
  const folderKey = pathKey(workspaceFolders[0]?.uri?.fsPath);
  const rootKey = pathKey(worktreeRoot);
  if (!folderKey || !rootKey) return false;
  return folderKey === rootKey || folderKey.startsWith(rootKey + path.sep);
}

/** Folder-backed Clanker projects whose directories currently exist on disk, deduplicated by canonical path. */
function desiredProjectFolders(projects, existsSync = fs.existsSync) {
  const seen = new Set();
  const desired = [];
  for (const project of projects.list()) {
    if (!project?.root) continue;
    const key = pathKey(project.root);
    if (!key || seen.has(key)) continue;
    if (!existsSync(project.root)) continue;
    seen.add(key);
    desired.push({ id: project.id, name: project.name, root: project.root, key });
  }
  return desired;
}

function snapshotOf(folders) {
  return (folders || []).map(folder => ({
    key: pathKey(folder?.uri?.fsPath || folder?.root || ''),
    name: String(folder?.name || ''),
  }));
}

function sameSnapshot(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].key !== b[i].key || a[i].name !== b[i].name) return false;
  }
  return true;
}

/**
 * Computes a single minimal `updateWorkspaceFolders(start, deleteCount, ...toAdd)` edit that reconciles
 * `currentFolders` with `desired` while keeping unchanged prefix/suffix folders (especially index 0) intact.
 */
function planWorkspaceUpdate(currentFolders, desired, { removeRoots = [], replaced = [] } = {}) {
  const current = Array.isArray(currentFolders) ? currentFolders : [];
  const desiredByKey = new Map(desired.map(item => [item.key, item]));
  const removeSet = new Set(removeRoots.map(pathKey).filter(Boolean));
  const replaceMap = new Map();
  for (const pair of replaced) {
    const fromKey = pathKey(pair?.from);
    const toKey = pathKey(pair?.to);
    if (fromKey && toKey && fromKey !== toKey && desiredByKey.has(toKey)) {
      replaceMap.set(fromKey, desiredByKey.get(toKey));
    }
  }

  const next = [];
  const usedKeys = new Set();

  for (const folder of current) {
    const key = pathKey(folder?.uri?.fsPath);
    if (!key) continue;
    if (replaceMap.has(key)) {
      const target = replaceMap.get(key);
      if (!usedKeys.has(target.key)) {
        next.push(target);
        usedKeys.add(target.key);
      }
      continue;
    }
    if (removeSet.has(key) && !desiredByKey.has(key)) continue;
    if (desiredByKey.has(key)) {
      if (!usedKeys.has(key)) {
        next.push(desiredByKey.get(key));
        usedKeys.add(key);
      }
      continue;
    }
    // Keep non-removed Explorer folders (e.g. a path that hasn't been imported or isn't on disk) untouched.
    if (!usedKeys.has(key)) {
      next.push({ id: null, name: folder.name, root: folder.uri.fsPath, key });
      usedKeys.add(key);
    }
  }

  for (const item of desired) {
    if (!usedKeys.has(item.key)) {
      next.push(item);
      usedKeys.add(item.key);
    }
  }

  const curSnap = snapshotOf(current);
  const nextSnap = snapshotOf(next);
  if (sameSnapshot(curSnap, nextSnap)) return null;

  let start = 0;
  while (start < curSnap.length && start < nextSnap.length && curSnap[start].key === nextSnap[start].key && curSnap[start].name === nextSnap[start].name) {
    start++;
  }
  let endCur = curSnap.length;
  let endNext = nextSnap.length;
  while (endCur > start && endNext > start && curSnap[endCur - 1].key === nextSnap[endNext - 1].key && curSnap[endCur - 1].name === nextSnap[endNext - 1].name) {
    endCur--;
    endNext--;
  }

  const removedSlice = current.slice(start, endCur);
  const toAdd = next.slice(start, endNext);
  return {
    start,
    deleteCount: endCur - start,
    toAdd,
    removedKeys: new Set(removedSlice.map(folder => pathKey(folder?.uri?.fsPath)).filter(Boolean)),
    addedKeys: new Set(toAdd.map(item => item.key)),
    expectedSnapshot: nextSnap,
  };
}

/**
 * Keeps Clanker Controller's project registry and VS Code's Explorer workspace folders in two-way sync.
 * Batches changes into a single `updateWorkspaceFolders` call, suppresses echo events from its own updates,
 * and serializes overlapping calls until VS Code emits `onDidChangeWorkspaceFolders`.
 */
function createWorkspaceProjectSync({
  vscode,
  projects,
  isEnabled = () => true,
  isTestMode = () => false,
  beforeUpdate = () => {},
  canRemoveProject = () => true,
  onProjectsChanged = () => {},
  notifyWarning = () => {},
  existsSync = fs.existsSync,
  worktreeRoot = defaultWorktreeRoot(),
  now = () => Date.now(),
}: {
  vscode?: any;
  projects?: any;
  isEnabled?: () => boolean;
  isTestMode?: () => boolean;
  beforeUpdate?: () => void;
  canRemoveProject?: (project?: any) => boolean;
  onProjectsChanged?: (changes?: any) => any;
  notifyWarning?: (message?: string) => void;
  existsSync?: any;
  worktreeRoot?: any;
  now?: () => number;
} = {}) {
  let pendingSync = null;
  let pendingTimer = null;
  let queuedOptions = null;

  const clearPending = () => {
    pendingSync = null;
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
  };

  const mergeQueued = (opts) => {
    if (!queuedOptions) {
      queuedOptions = {
        force: Boolean(opts.force),
        removeRoots: [...(opts.removeRoots || [])],
        replaced: [...(opts.replaced || [])],
      };
      return;
    }
    queuedOptions.force = queuedOptions.force || Boolean(opts.force);
    queuedOptions.removeRoots.push(...(opts.removeRoots || []));
    queuedOptions.replaced.push(...(opts.replaced || []));
  };

  const flushQueued = () => {
    if (!queuedOptions) return;
    const next = queuedOptions;
    queuedOptions = null;
    syncToWorkspace(next);
  };

  const isWorktree = () => isWorktreeWindow(vscode.workspace?.workspaceFolders, worktreeRoot);

  /** Imports any on-disk folders currently open in VS Code Explorer into Clanker (skipped in isolated worktree windows). */
  function importWorkspaceFolders() {
    if (isWorktree()) return [];
    const imported = [];
    for (const folder of vscode.workspace?.workspaceFolders || []) {
      const fsPath = folder?.uri?.fsPath;
      if (!fsPath || !existsSync(fsPath)) continue;
      imported.push(projects.add(folder.name, fsPath));
    }
    return imported;
  }

  /** Pushes Clanker's folder-backed projects to VS Code Explorer in one minimal `updateWorkspaceFolders` call. */
  function syncToWorkspace(options: Record<string, any> = {}) {
    const { force = false, removeRoots = [], replaced = [] } = options;
    if (!force && (!isEnabled() || isTestMode())) return { changed: false, skipped: true };
    if (!force && isWorktree()) return { changed: false, skipped: true };
    if (typeof vscode.workspace?.updateWorkspaceFolders !== 'function') return { changed: false, skipped: true };

    if (pendingSync && now() - pendingSync.at < PENDING_TTL_MS) {
      mergeQueued({ force, removeRoots, replaced });
      return { changed: false, queued: true };
    }
    if (pendingSync) clearPending();

    const current = vscode.workspace.workspaceFolders || [];
    const desired = desiredProjectFolders(projects, existsSync);
    const plan = planWorkspaceUpdate(current, desired, { removeRoots, replaced });
    if (!plan) return { changed: false, ok: true };

    beforeUpdate();
    pendingSync = {
      at: now(),
      addedKeys: plan.addedKeys,
      removedKeys: plan.removedKeys,
      expectedSnapshot: plan.expectedSnapshot,
    };
    const specs = plan.toAdd.map(item => ({ uri: vscode.Uri.file(item.root), name: item.name }));
    const ok = vscode.workspace.updateWorkspaceFolders(plan.start, plan.deleteCount, ...specs);
    if (!ok) {
      clearPending();
      return { changed: false, ok: false };
    }
    pendingTimer = setTimeout(() => {
      clearPending();
      flushQueued();
    }, PENDING_TTL_MS);
    pendingTimer.unref?.();
    return { changed: true, ok: true, plan };
  }

  function isOwnSyncEvent(event) {
    if (!pendingSync) return false;
    if (now() - pendingSync.at >= PENDING_TTL_MS) {
      clearPending();
      return false;
    }
    const currentSnap = snapshotOf(vscode.workspace?.workspaceFolders || []);
    if (sameSnapshot(currentSnap, pendingSync.expectedSnapshot)) return true;
    const added = (event?.added || []).map(folder => pathKey(folder?.uri?.fsPath)).filter(Boolean);
    const removed = (event?.removed || []).map(folder => pathKey(folder?.uri?.fsPath)).filter(Boolean);
    const allAccounted = added.every(k => pendingSync.addedKeys.has(k)) && removed.every(k => pendingSync.removedKeys.has(k));
    return allAccounted && (added.length > 0 || removed.length > 0);
  }

  /** Applies user-initiated VS Code Explorer folder additions, renames, and removals to Clanker's registry. */
  async function handleWorkspaceChange(event) {
    if (isOwnSyncEvent(event)) {
      clearPending();
      await onProjectsChanged({ added: [], renamed: [], removed: [] });
      flushQueued();
      return { own: true };
    }

    if (isWorktree()) return { own: false, skipped: true };

    const addedList = Array.isArray(event?.added) ? event.added : [];
    const removedList = Array.isArray(event?.removed) ? event.removed : [];
    const addedByKey = new Map();
    const removedByKey = new Map();
    for (const folder of addedList) {
      const k = pathKey(folder?.uri?.fsPath);
      if (k) addedByKey.set(k, folder);
    }
    for (const folder of removedList) {
      const k = pathKey(folder?.uri?.fsPath);
      if (k) removedByKey.set(k, folder);
    }

    const added = [];
    const renamed = [];
    const removed = [];
    let needsRestore = false;

    const findByKey = (k) => projects.list().find(item => item.root && pathKey(item.root) === k) || null;

    for (const [k, folder] of addedByKey) {
      const existing = findByKey(k);
      if (removedByKey.has(k)) {
        // Same path in both removed and added => folder was renamed or reordered in VS Code.
        if (existing) {
          const nextName = String(folder.name || '').trim();
          if (isEnabled() && nextName && nextName !== existing.name) {
            renamed.push(projects.update(existing.id, { name: nextName }));
          }
        } else if (existsSync(folder.uri.fsPath)) {
          added.push(projects.add(folder.name, folder.uri.fsPath));
        }
      } else if (!existing && existsSync(folder.uri.fsPath)) {
        added.push(projects.add(folder.name, folder.uri.fsPath));
      }
    }

    if (isEnabled()) {
      for (const [k] of removedByKey) {
        if (addedByKey.has(k)) continue;
        const existing = findByKey(k);
        if (!existing) continue;
        if (!canRemoveProject(existing)) {
          needsRestore = true;
          notifyWarning(`"${existing.name}" has running work in Clanker Controller and was kept in sync. Stop its running chat before removing it.`);
          continue;
        }
        removed.push(projects.remove(existing.id));
      }
    }

    await onProjectsChanged({ added, renamed, removed });
    if (needsRestore) syncToWorkspace();
    flushQueued();
    return { own: false, added, renamed, removed };
  }

  return {
    isEnabled,
    isWorktreeWindow: isWorktree,
    importWorkspaceFolders,
    syncToWorkspace,
    handleWorkspaceChange,
    dispose: clearPending,
  };
}

module.exports = {
  pathKey,
  isWorktreeWindow,
  desiredProjectFolders,
  planWorkspaceUpdate,
  createWorkspaceProjectSync,
};
