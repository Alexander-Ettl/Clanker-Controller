'use strict';

const crypto = require('node:crypto') as typeof import('node:crypto');

const MAX_NAME_LENGTH = 60;
/** Folders may nest as deep as the user likes; this only stops a corrupt or runaway store from building an endless chain. */
const MAX_DEPTH = 12;

interface ProjectFolder {
  id: string;
  name: string;
  projectIds: string[];
  parentId: string | null;
  pinned: boolean;
  pinnedAt: number | null;
  createdAt: string;
  updatedAt: string;
}

function normalizeName(value: unknown): string {
  const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, MAX_NAME_LENGTH);
}

/**
 * Normalizes a persisted project folder array: drops malformed records, deduplicates folder IDs,
 * enforces that each project belongs to at most one folder, and optionally drops removed project IDs.
 */
function normalizeFolders(raw: unknown, existingProjectIds: Set<string> | null = null): ProjectFolder[] {
  if (!Array.isArray(raw)) return [];
  const seenFolders = new Set<string>();
  const claimedProjects = new Set<string>();
  const folders: ProjectFolder[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : '';
    const name = normalizeName(record.name);
    if (!id || !name || seenFolders.has(id)) continue;
    seenFolders.add(id);
    const projectIds: string[] = [];
    if (Array.isArray(record.projectIds)) {
      for (const projectId of record.projectIds) {
        if (typeof projectId !== 'string' || !projectId || claimedProjects.has(projectId)) continue;
        if (existingProjectIds && !existingProjectIds.has(projectId)) continue;
        claimedProjects.add(projectId);
        projectIds.push(projectId);
      }
    }
    const pinned = record.pinned === true;
    const pinnedAt = pinned && Number.isFinite(Number(record.pinnedAt)) ? Number(record.pinnedAt) : (pinned ? 0 : null);
    const createdAt = typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : new Date(0).toISOString();
    const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : createdAt;
    const parentId = typeof record.parentId === 'string' && record.parentId.trim() ? record.parentId.trim() : null;
    folders.push({ id, name, projectIds, parentId, pinned, pinnedAt, createdAt, updatedAt });
  }
  return resolveParents(folders);
}

/**
 * Keeps only parent links that point at a real folder without forming a loop, and nothing deeper than MAX_DEPTH.
 * A folder whose link is rejected moves to the top level (its contents stay with it).
 */
function resolveParents(folders: ProjectFolder[]): ProjectFolder[] {
  const ids = new Set(folders.map(folder => folder.id));
  const parentOf = new Map<string, string | null>(folders.map(folder => [folder.id, folder.parentId]));
  const settled = new Set<string>();
  for (const folder of folders) {
    let parent = parentOf.get(folder.id) ?? null;
    if (parent && (!ids.has(parent) || parent === folder.id)) parent = null;
    // A loop exists if walking up from the candidate parent reaches this folder (unsettled folders still carry their raw link).
    for (let at = parent, hops = 0; parent && at; at = parentOf.get(at) ?? null, hops++) {
      if (at === folder.id || hops > folders.length) { parent = null; break; }
    }
    parentOf.set(folder.id, parent);
    settled.add(folder.id);
  }
  // Cut chains that run too deep, shallowest breaks first, until none are left.
  for (let pass = 0; pass <= folders.length; pass++) {
    let cut = false;
    for (const folder of folders) {
      let depth = 1;
      for (let at = parentOf.get(folder.id); at; at = parentOf.get(at)) depth++;
      if (depth > MAX_DEPTH && parentOf.get(folder.id)) { parentOf.set(folder.id, null); cut = true; }
    }
    if (!cut) break;
  }
  return folders.map(folder => (parentOf.get(folder.id) === folder.parentId ? folder : { ...folder, parentId: parentOf.get(folder.id) ?? null }));
}

/** 1 for a top-level folder, 0 when unknown. */
function folderDepth(folders: ProjectFolder[], id: string): number {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  if (!byId.has(id)) return 0;
  let depth = 1;
  for (let at = byId.get(id)?.parentId; at && byId.has(at) && depth <= folders.length; at = byId.get(at)?.parentId) depth++;
  return depth;
}

/** Every folder below `id`, at any depth. */
function descendantFolderIds(folders: ProjectFolder[], id: string): string[] {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const parent = queue.shift();
    for (const folder of folders) if (folder.parentId === parent && !out.includes(folder.id)) { out.push(folder.id); queue.push(folder.id); }
  }
  return out;
}

/** How many levels the subtree under `id` has, counting `id` itself. */
function subtreeHeight(folders: ProjectFolder[], id: string): number {
  let height = 1;
  for (const child of folders.filter(folder => folder.parentId === id)) height = Math.max(height, 1 + subtreeHeight(folders, child.id));
  return height;
}

/** Whether `id` may sit inside `parentId` (null = top level): no loop, and the whole subtree stays within MAX_DEPTH. */
function canMoveFolder(folders: ProjectFolder[], id: string, parentId: string | null): boolean {
  if (!folders.some(folder => folder.id === id)) return false;
  if (!parentId) return true;
  if (parentId === id || !folders.some(folder => folder.id === parentId)) return false;
  if (descendantFolderIds(folders, id).includes(parentId)) return false;
  return folderDepth(folders, parentId) + subtreeHeight(folders, id) <= MAX_DEPTH;
}

function createFolder(
  folders: ProjectFolder[],
  name: string,
  projectIds: string[] = [],
  existingProjectIds: Set<string> | null = null,
  now: number = Date.now(),
  parentId: string | null = null,
): { folders: ProjectFolder[]; folder: ProjectFolder | null } {
  const cleanName = normalizeName(name);
  if (!cleanName) return { folders: normalizeFolders(folders, existingProjectIds), folder: null };
  const base = normalizeFolders(folders, existingProjectIds);
  const parent = typeof parentId === 'string' && parentId ? parentId : null;
  if (parent && (!base.some(folder => folder.id === parent) || folderDepth(base, parent) + 1 > MAX_DEPTH)) return { folders: base, folder: null };
  const validAdds: string[] = [];
  const addSet = new Set<string>();
  for (const projectId of Array.isArray(projectIds) ? projectIds : []) {
    if (typeof projectId !== 'string' || !projectId || addSet.has(projectId)) continue;
    if (existingProjectIds && !existingProjectIds.has(projectId)) continue;
    addSet.add(projectId);
    validAdds.push(projectId);
  }
  const iso = new Date(now).toISOString();
  const cleaned = base.map(folder => {
    if (!addSet.size || !folder.projectIds.some(id => addSet.has(id))) return folder;
    return { ...folder, projectIds: folder.projectIds.filter(id => !addSet.has(id)), updatedAt: iso };
  });
  const folder: ProjectFolder = {
    id: crypto.randomUUID(),
    name: cleanName,
    projectIds: validAdds,
    parentId: parent,
    pinned: false,
    pinnedAt: null,
    createdAt: iso,
    updatedAt: iso,
  };
  return { folders: [folder, ...cleaned], folder };
}

function renameFolder(folders: ProjectFolder[], folderId: string, name: string, now: number = Date.now()): ProjectFolder[] {
  const cleanName = normalizeName(name);
  if (!folderId || !cleanName) return normalizeFolders(folders);
  const iso = new Date(now).toISOString();
  return normalizeFolders(folders).map(folder => (folder.id === folderId ? { ...folder, name: cleanName, updatedAt: iso } : folder));
}

/**
 * Deletes only the folder wrapper. What was inside moves up one level: subfolders and projects go into this folder's own parent,
 * or to the top level when it had none.
 */
function deleteFolder(folders: ProjectFolder[], folderId: string, now: number = Date.now()): ProjectFolder[] {
  const base = normalizeFolders(folders);
  const doomed = base.find(folder => folder.id === folderId);
  if (!doomed) return base;
  const iso = new Date(now).toISOString();
  return base
    .filter(folder => folder.id !== folderId)
    .map(folder => {
      if (folder.parentId === folderId) return { ...folder, parentId: doomed.parentId, updatedAt: iso };
      if (folder.id === doomed.parentId) return { ...folder, projectIds: [...folder.projectIds, ...doomed.projectIds], updatedAt: iso };
      return folder;
    });
}

/**
 * Moves a folder (with everything inside it) into `parentId`, or to the top level when that is null. A move that would put a
 * folder inside itself or one of its own subfolders, or nest deeper than MAX_DEPTH, changes nothing.
 */
function setFolderParent(folders: ProjectFolder[], folderId: string, parentId: string | null, now: number = Date.now()): ProjectFolder[] {
  const base = normalizeFolders(folders);
  const parent = typeof parentId === 'string' && parentId ? parentId : null;
  const folder = base.find(item => item.id === folderId);
  if (!folder || folder.parentId === parent || !canMoveFolder(base, folderId, parent)) return base;
  const iso = new Date(now).toISOString();
  return base.map(item => (item.id === folderId ? { ...item, parentId: parent, updatedAt: iso } : item));
}

function pinFolder(folders: ProjectFolder[], folderId: string, pinned: boolean, now: number = Date.now()): ProjectFolder[] {
  const base = normalizeFolders(folders);
  return base.map(folder => {
    if (folder.id !== folderId) return folder;
    if (folder.pinned === pinned) return folder;
    return { ...folder, pinned, pinnedAt: pinned ? now : null };
  });
}

/** Moves a project into `folderId`, or removes it from any folder when `folderId` is null/empty. */
function setProjectFolder(
  folders: ProjectFolder[],
  projectId: string,
  folderId: string | null,
  existingProjectIds: Set<string> | null = null,
  now: number = Date.now(),
): ProjectFolder[] {
  if (typeof projectId !== 'string' || !projectId) return normalizeFolders(folders, existingProjectIds);
  if (existingProjectIds && !existingProjectIds.has(projectId)) return normalizeFolders(folders, existingProjectIds);
  const base = normalizeFolders(folders, existingProjectIds);
  const targetExists = Boolean(folderId && base.some(folder => folder.id === folderId));
  const iso = new Date(now).toISOString();
  return base.map(folder => {
    const had = folder.projectIds.includes(projectId);
    const shouldHave = targetExists && folder.id === folderId;
    if (had === shouldHave) return folder;
    const projectIds = shouldHave ? [projectId, ...folder.projectIds.filter(id => id !== projectId)] : folder.projectIds.filter(id => id !== projectId);
    return { ...folder, projectIds, updatedAt: iso };
  });
}

/** Bulk-updates the projects inside `folderId`. Any project added here is moved out of its previous folder. */
function setFolderProjects(
  folders: ProjectFolder[],
  folderId: string,
  projectIds: string[],
  existingProjectIds: Set<string> | null = null,
  now: number = Date.now(),
): ProjectFolder[] {
  const base = normalizeFolders(folders, existingProjectIds);
  if (!base.some(folder => folder.id === folderId)) return base;
  const nextIds: string[] = [];
  const nextSet = new Set<string>();
  for (const id of Array.isArray(projectIds) ? projectIds : []) {
    if (typeof id !== 'string' || !id || nextSet.has(id)) continue;
    if (existingProjectIds && !existingProjectIds.has(id)) continue;
    nextSet.add(id);
    nextIds.push(id);
  }
  const iso = new Date(now).toISOString();
  return base.map(folder => {
    if (folder.id === folderId) return { ...folder, projectIds: nextIds, updatedAt: iso };
    if (!folder.projectIds.some(id => nextSet.has(id))) return folder;
    return { ...folder, projectIds: folder.projectIds.filter(id => !nextSet.has(id)), updatedAt: iso };
  });
}

/**
 * Removes a folder a drag has just left when nothing worth a folder stays in it: one project or none, no subfolders, and
 * not pinned. Its last project (if any) moves up to the folder's parent, as deleteFolder does.
 */
function dissolveIfLonely(folders: ProjectFolder[], folderId: string | null, now: number = Date.now()): ProjectFolder[] {
  const base = normalizeFolders(folders);
  const folder = folderId ? base.find(entry => entry.id === folderId) : null;
  if (!folder || folder.pinned || folder.projectIds.length > 1 || base.some(entry => entry.parentId === folder.id)) return base;
  return deleteFolder(base, folder.id, now);
}

/** Removes deleted project IDs from every folder. */
function pruneDeletedProjects(folders: ProjectFolder[], existingProjectIds: Set<string>): { folders: ProjectFolder[]; changed: boolean } {
  const before = normalizeFolders(folders);
  const after = normalizeFolders(before, existingProjectIds);
  const changed = before.length !== after.length || before.some((folder, index) => folder.projectIds.length !== after[index].projectIds.length);
  return { folders: after, changed };
}

module.exports = {
  dissolveIfLonely,
  MAX_NAME_LENGTH,
  MAX_DEPTH,
  folderDepth,
  descendantFolderIds,
  canMoveFolder,
  setFolderParent,
  normalizeName,
  normalizeFolders,
  createFolder,
  renameFolder,
  deleteFolder,
  pinFolder,
  setProjectFolder,
  setFolderProjects,
  pruneDeletedProjects,
};
