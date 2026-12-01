// @ts-check
'use strict';

const crypto = require('node:crypto');

const MAX_NAME_LENGTH = 60;

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   projectIds: string[],
 *   pinned: boolean,
 *   pinnedAt: number | null,
 *   createdAt: string,
 *   updatedAt: string,
 * }} ProjectFolder
 */

/** @param {unknown} value @returns {string} */
function normalizeName(value) {
  const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, MAX_NAME_LENGTH);
}

/**
 * Normalizes a persisted project folder array: drops malformed records, deduplicates folder IDs,
 * enforces that each project belongs to at most one folder, and optionally drops removed project IDs.
 * @param {unknown} raw
 * @param {Set<string> | null} [existingProjectIds]
 * @returns {ProjectFolder[]}
 */
function normalizeFolders(raw, existingProjectIds = null) {
  if (!Array.isArray(raw)) return [];
  const seenFolders = new Set();
  const claimedProjects = new Set();
  /** @type {ProjectFolder[]} */
  const folders = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = /** @type {Record<string, unknown>} */ (entry);
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : '';
    const name = normalizeName(record.name);
    if (!id || !name || seenFolders.has(id)) continue;
    seenFolders.add(id);
    /** @type {string[]} */
    const projectIds = [];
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
    folders.push({ id, name, projectIds, pinned, pinnedAt, createdAt, updatedAt });
  }
  return folders;
}

/**
 * @param {ProjectFolder[]} folders
 * @param {string} name
 * @param {string[]} [projectIds]
 * @param {Set<string> | null} [existingProjectIds]
 * @param {number} [now]
 * @returns {{ folders: ProjectFolder[], folder: ProjectFolder | null }}
 */
function createFolder(folders, name, projectIds = [], existingProjectIds = null, now = Date.now()) {
  const cleanName = normalizeName(name);
  if (!cleanName) return { folders: normalizeFolders(folders, existingProjectIds), folder: null };
  const base = normalizeFolders(folders, existingProjectIds);
  const validAdds = [];
  const addSet = new Set();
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
  /** @type {ProjectFolder} */
  const folder = {
    id: crypto.randomUUID(),
    name: cleanName,
    projectIds: validAdds,
    pinned: false,
    pinnedAt: null,
    createdAt: iso,
    updatedAt: iso,
  };
  return { folders: [folder, ...cleaned], folder };
}

/**
 * @param {ProjectFolder[]} folders
 * @param {string} folderId
 * @param {string} name
 * @param {number} [now]
 * @returns {ProjectFolder[]}
 */
function renameFolder(folders, folderId, name, now = Date.now()) {
  const cleanName = normalizeName(name);
  if (!folderId || !cleanName) return normalizeFolders(folders);
  const iso = new Date(now).toISOString();
  return normalizeFolders(folders).map(folder => (folder.id === folderId ? { ...folder, name: cleanName, updatedAt: iso } : folder));
}

/**
 * Deletes only the folder wrapper; projects inside become standalone again.
 * @param {ProjectFolder[]} folders
 * @param {string} folderId
 * @returns {ProjectFolder[]}
 */
function deleteFolder(folders, folderId) {
  return normalizeFolders(folders).filter(folder => folder.id !== folderId);
}

/**
 * @param {ProjectFolder[]} folders
 * @param {string} folderId
 * @param {boolean} pinned
 * @param {number} [now]
 * @returns {ProjectFolder[]}
 */
function pinFolder(folders, folderId, pinned, now = Date.now()) {
  const base = normalizeFolders(folders);
  return base.map(folder => {
    if (folder.id !== folderId) return folder;
    if (folder.pinned === pinned) return folder;
    return { ...folder, pinned, pinnedAt: pinned ? now : null };
  });
}

/**
 * Moves a project into `folderId`, or removes it from any folder when `folderId` is null/empty.
 * @param {ProjectFolder[]} folders
 * @param {string} projectId
 * @param {string | null} folderId
 * @param {Set<string> | null} [existingProjectIds]
 * @param {number} [now]
 * @returns {ProjectFolder[]}
 */
function setProjectFolder(folders, projectId, folderId, existingProjectIds = null, now = Date.now()) {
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

/**
 * Bulk-updates the projects inside `folderId`. Any project added here is moved out of its previous folder.
 * @param {ProjectFolder[]} folders
 * @param {string} folderId
 * @param {string[]} projectIds
 * @param {Set<string> | null} [existingProjectIds]
 * @param {number} [now]
 * @returns {ProjectFolder[]}
 */
function setFolderProjects(folders, folderId, projectIds, existingProjectIds = null, now = Date.now()) {
  const base = normalizeFolders(folders, existingProjectIds);
  if (!base.some(folder => folder.id === folderId)) return base;
  const nextIds = [];
  const nextSet = new Set();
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
 * Removes deleted project IDs from every folder.
 * @param {ProjectFolder[]} folders
 * @param {Set<string>} existingProjectIds
 * @returns {{ folders: ProjectFolder[], changed: boolean }}
 */
function pruneDeletedProjects(folders, existingProjectIds) {
  const before = normalizeFolders(folders);
  const after = normalizeFolders(before, existingProjectIds);
  const changed = before.length !== after.length || before.some((folder, index) => folder.projectIds.length !== after[index].projectIds.length);
  return { folders: after, changed };
}

module.exports = {
  MAX_NAME_LENGTH,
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
