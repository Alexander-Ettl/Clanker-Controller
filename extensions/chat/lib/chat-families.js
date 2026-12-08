'use strict';

/**
 * Groups connected `forkedFrom` chat trees into families so every chat list
 * (sidebar rail and Manage Chats) shows strictly one representative per family,
 * while the full lineage stays available in the branch tree.
 */

/** @param {string} id @param {Map<string, any>} byId */
function familyRootId(id, byId) {
  let cur = id;
  const order = [];
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    order.push(cur);
    const entry = byId.get(cur);
    if (!entry?.forkedFrom || !byId.has(entry.forkedFrom)) return cur;
    cur = entry.forkedFrom;
  }
  const cycleStart = order.indexOf(cur);
  const cycle = cycleStart >= 0 ? order.slice(cycleStart) : order;
  return cycle.sort()[0] || cur;
}

/** @param {any[]} sessions */
function groupForkFamilies(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const byId = new Map(list.map((s) => [s.id, s]));
  /** @type {Map<string, any[]>} */
  const families = new Map();
  /** @type {Map<string, string>} */
  const rootOf = new Map();
  for (const session of list) {
    const rootId = familyRootId(session.id, byId);
    rootOf.set(session.id, rootId);
    let members = families.get(rootId);
    if (!members) { members = []; families.set(rootId, members); }
    members.push(session);
  }
  return { families, rootOf, byId };
}

/** Returns all chats in `targetId`'s connected fork family, newest first. */
function familyMembers(sessions, targetId) {
  if (!targetId) return [];
  const { families, rootOf } = groupForkFamilies(sessions);
  const rootId = rootOf.get(targetId);
  if (!rootId) return [];
  return [...(families.get(rootId) || [])].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

/** Counts unmerged active branches in a fork family (minimum 1 so the root always counts). */
function activeBranchCount(members) {
  const list = Array.isArray(members) ? members : [];
  if (!list.length) return 1;
  return Math.max(1, list.filter((m) => !m?.mergedInto).length);
}

/** Picks the single representative for a fork family: selected branch if open, else latest unmerged updated branch. */
function pickRepresentative(members) {
  const selected = members.find((m) => m.selected);
  if (selected) return selected;
  const unmerged = members.filter((m) => !m.mergedInto);
  const pool = unmerged.length ? unmerged : members;
  const sorted = [...pool].sort((a, b) => {
    const byTime = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    if (byTime !== 0) return byTime;
    const rank = (m) => (m.state === 'waiting' ? 2 : m.state === 'running' ? 1 : 0);
    return rank(b) - rank(a);
  });
  return sorted[0];
}

/**
 * Collapses each fork family into strictly one entry for chat lists (sidebar & Manage Chats).
 * Preserves the latest/selected branch as the representative and aggregates family metadata
 * (branchCount, branchIds, branchTitles, pinned/running/recent status).
 */
function collapseForkFamilies(sessions, now = Date.now()) {
  const { families } = groupForkFamilies(sessions);
  const collapsed = [];
  for (const [rootId, members] of families.entries()) {
    const rep = pickRepresentative(members);
    if (members.length === 1) {
      collapsed.push({ ...rep, branchCount: 1, familyRootId: rootId });
      continue;
    }
    const ordered = [...members].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const pinnedMembers = members.filter((m) => m.pinned);
    const pinned = pinnedMembers.length > 0;
    const pinOrder = pinned
      ? Math.min(...pinnedMembers.map((m) => (typeof m.pinOrder === 'number' && m.pinOrder >= 0 ? m.pinOrder : Infinity)))
      : -1;
    const state = rep.state
      || (members.some((m) => m.state === 'waiting') ? 'waiting' : null)
      || (members.some((m) => m.state === 'running') ? 'running' : null);
    const updatedAt = ordered[0]?.updatedAt || rep.updatedAt;
    const recentTimes = members.map((m) => Number(m.recentUntil) || 0).filter((t) => t > 0);
    const recentUntil = recentTimes.length ? Math.max(...recentTimes) : null;
    const models = [...new Set([...(rep.models || []), ...ordered.flatMap((m) => m.models || [])])];
    const branchTitles = [...new Set(ordered.map((m) => m.title || m.preview).filter(Boolean))];
    collapsed.push({
      ...rep,
      pinned,
      pinOrder: Number.isFinite(pinOrder) ? pinOrder : -1,
      state,
      active: Boolean(rep.active || members.some((m) => m.active)),
      open: Boolean(rep.open || members.some((m) => m.open)),
      updatedAt,
      recentUntil,
      models,
      branchCount: activeBranchCount(members),
      familyRootId: rootId,
      branchIds: ordered.map((m) => m.id),
      branchTitles,
    });
  }
  return collapsed.sort((a, b) => {
    if (a.pinned || b.pinned) return a.pinned && b.pinned ? a.pinOrder - b.pinOrder : a.pinned ? -1 : 1;
    const rank = (s) => (s.selected ? 0 : (Number(s.recentUntil) > now || s.state === 'running' || s.state === 'waiting') ? 1 : 2);
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

/** Remaps chat folder member IDs to each fork family's current representative ID without duplicates. */
function remapFoldersToFamilies(folders, rawSessions, collapsedSessions) {
  if (!Array.isArray(folders) || !folders.length) return [];
  const { rootOf } = groupForkFamilies(rawSessions);
  const repByRoot = new Map((collapsedSessions || []).map((s) => [s.familyRootId || s.id, s.id]));
  const claimed = new Set();
  return folders.map((folder) => {
    const nextIds = [];
    for (const id of folder.chatIds || []) {
      const rootId = rootOf.get(id) || id;
      const repId = repByRoot.get(rootId) || id;
      if (!claimed.has(repId)) {
        claimed.add(repId);
        nextIds.push(repId);
      }
    }
    return { ...folder, chatIds: nextIds };
  });
}

module.exports = {
  familyRootId,
  groupForkFamilies,
  familyMembers,
  activeBranchCount,
  pickRepresentative,
  collapseForkFamilies,
  remapFoldersToFamilies,
};
