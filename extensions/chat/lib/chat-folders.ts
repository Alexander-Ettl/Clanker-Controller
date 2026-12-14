'use strict';

const crypto = require('node:crypto') as typeof import('node:crypto');

const MAX_NAME_LENGTH = 60;

interface ChatFolder {
  id: string;
  name: string;
  chatIds: string[];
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
 * Normalizes a persisted folder array: drops malformed records, deduplicates folder IDs,
 * enforces that each chat belongs to at most one folder, and optionally drops deleted chat IDs.
 */
function normalizeFolders(raw: unknown, existingChatIds: Set<string> | null = null): ChatFolder[] {
  if (!Array.isArray(raw)) return [];
  const seenFolders = new Set<string>();
  const claimedChats = new Set<string>();
  const folders: ChatFolder[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : '';
    const name = normalizeName(record.name);
    if (!id || !name || seenFolders.has(id)) continue;
    seenFolders.add(id);
    const chatIds: string[] = [];
    if (Array.isArray(record.chatIds)) {
      for (const chatId of record.chatIds) {
        if (typeof chatId !== 'string' || !chatId || claimedChats.has(chatId)) continue;
        if (existingChatIds && !existingChatIds.has(chatId)) continue;
        claimedChats.add(chatId);
        chatIds.push(chatId);
      }
    }
    const pinned = record.pinned === true;
    const pinnedAt = pinned && Number.isFinite(Number(record.pinnedAt)) ? Number(record.pinnedAt) : (pinned ? 0 : null);
    const createdAt = typeof record.createdAt === 'string' && record.createdAt ? record.createdAt : new Date(0).toISOString();
    const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : createdAt;
    folders.push({ id, name, chatIds, pinned, pinnedAt, createdAt, updatedAt });
  }
  return folders;
}

function createFolder(
  folders: ChatFolder[],
  name: string,
  chatIds: string[] = [],
  existingChatIds: Set<string> | null = null,
  now: number = Date.now(),
): { folders: ChatFolder[]; folder: ChatFolder | null } {
  const cleanName = normalizeName(name);
  if (!cleanName) return { folders: normalizeFolders(folders, existingChatIds), folder: null };
  const base = normalizeFolders(folders, existingChatIds);
  const validAdds: string[] = [];
  const addSet = new Set<string>();
  for (const chatId of Array.isArray(chatIds) ? chatIds : []) {
    if (typeof chatId !== 'string' || !chatId || addSet.has(chatId)) continue;
    if (existingChatIds && !existingChatIds.has(chatId)) continue;
    addSet.add(chatId);
    validAdds.push(chatId);
  }
  const iso = new Date(now).toISOString();
  const cleaned = base.map(folder => {
    if (!addSet.size || !folder.chatIds.some(id => addSet.has(id))) return folder;
    return { ...folder, chatIds: folder.chatIds.filter(id => !addSet.has(id)), updatedAt: iso };
  });
  const folder: ChatFolder = {
    id: crypto.randomUUID(),
    name: cleanName,
    chatIds: validAdds,
    pinned: false,
    pinnedAt: null,
    createdAt: iso,
    updatedAt: iso,
  };
  return { folders: [folder, ...cleaned], folder };
}

function renameFolder(folders: ChatFolder[], folderId: string, name: string, now: number = Date.now()): ChatFolder[] {
  const cleanName = normalizeName(name);
  if (!folderId || !cleanName) return normalizeFolders(folders);
  const iso = new Date(now).toISOString();
  return normalizeFolders(folders).map(folder => (folder.id === folderId ? { ...folder, name: cleanName, updatedAt: iso } : folder));
}

/** Deletes only the folder wrapper; chats inside become ungrouped again. */
function deleteFolder(folders: ChatFolder[], folderId: string): ChatFolder[] {
  return normalizeFolders(folders).filter(folder => folder.id !== folderId);
}

function pinFolder(folders: ChatFolder[], folderId: string, pinned: boolean, now: number = Date.now()): ChatFolder[] {
  const base = normalizeFolders(folders);
  return base.map(folder => {
    if (folder.id !== folderId) return folder;
    if (folder.pinned === pinned) return folder;
    return { ...folder, pinned, pinnedAt: pinned ? now : null };
  });
}

/** Moves a chat into `folderId`, or removes it from any folder when `folderId` is null/empty. */
function setChatFolder(
  folders: ChatFolder[],
  chatId: string,
  folderId: string | null,
  existingChatIds: Set<string> | null = null,
  now: number = Date.now(),
): ChatFolder[] {
  if (typeof chatId !== 'string' || !chatId) return normalizeFolders(folders, existingChatIds);
  if (existingChatIds && !existingChatIds.has(chatId)) return normalizeFolders(folders, existingChatIds);
  const base = normalizeFolders(folders, existingChatIds);
  const targetExists = Boolean(folderId && base.some(folder => folder.id === folderId));
  const iso = new Date(now).toISOString();
  return base.map(folder => {
    const had = folder.chatIds.includes(chatId);
    const shouldHave = targetExists && folder.id === folderId;
    if (had === shouldHave) return folder;
    const chatIds = shouldHave ? [chatId, ...folder.chatIds.filter(id => id !== chatId)] : folder.chatIds.filter(id => id !== chatId);
    return { ...folder, chatIds, updatedAt: iso };
  });
}

/** Bulk-updates the chats inside `folderId`. Any chat added here is moved out of its previous folder. */
function setFolderChats(
  folders: ChatFolder[],
  folderId: string,
  chatIds: string[],
  existingChatIds: Set<string> | null = null,
  now: number = Date.now(),
): ChatFolder[] {
  const base = normalizeFolders(folders, existingChatIds);
  if (!base.some(folder => folder.id === folderId)) return base;
  const nextIds: string[] = [];
  const nextSet = new Set<string>();
  for (const id of Array.isArray(chatIds) ? chatIds : []) {
    if (typeof id !== 'string' || !id || nextSet.has(id)) continue;
    if (existingChatIds && !existingChatIds.has(id)) continue;
    nextSet.add(id);
    nextIds.push(id);
  }
  const iso = new Date(now).toISOString();
  return base.map(folder => {
    if (folder.id === folderId) return { ...folder, chatIds: nextIds, updatedAt: iso };
    if (!folder.chatIds.some(id => nextSet.has(id))) return folder;
    return { ...folder, chatIds: folder.chatIds.filter(id => !nextSet.has(id)), updatedAt: iso };
  });
}

/** Removes deleted chat IDs from every folder. */
function pruneDeletedChats(folders: ChatFolder[], existingChatIds: Set<string>): { folders: ChatFolder[]; changed: boolean } {
  const before = normalizeFolders(folders);
  const after = normalizeFolders(before, existingChatIds);
  const changed = before.length !== after.length || before.some((folder, idx) => folder.chatIds.length !== after[idx].chatIds.length);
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
  setChatFolder,
  setFolderChats,
  pruneDeletedChats,
};
