'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isAppId } = require('./composer-apps.ts');

// The composer is a taskbar: the + menu lists everything, and the pins say what sits in the bar and in which order.
// Like a desktop taskbar it has two ends: `pins` run from + rightwards, `pinsRight` sit against send (dictate by default).
// Built-in ids name a composer control or a + menu action; a skill is `skill:<name>`,
// a connected MCP server `mcp:<name>`, a plugin `plugin:<name>`. Plus and Send are always there.
const BUILTIN_IDS = ['model', 'plan', 'perm', 'place', 'schedule', 'polish', 'mic', 'files', 'sketch', 'addMcp', 'extensions', 'worktree', 'parallelSplit', 'manageSkills'];
const DEFAULT_PINS = ['model', 'place'];
const DEFAULT_PINS_RIGHT = ['mic'];

/** 2: where a chat runs moved into the bar. An older layout gets it once, after the model and its permissions; unpinning it then sticks. */
const LAYOUT_VERSION = 2;

const isPinId = (id) => BUILTIN_IDS.includes(id) || /^skill:\S{1,120}$/.test(id) || isAppId(id);

/** A stored layout, or the default for someone who never pinned anything (their old + menu favorite skills come along). */
function normalizeComposerLayout(raw, { favorites = [] } = {}) {
  const stored = Boolean(raw && typeof raw === 'object' && Array.isArray(raw.pins));
  const clean = (list) => (Array.isArray(list) ? list : []).map((id) => String(id || '').trim()).filter(isPinId);
  let left = stored ? clean(raw.pins) : [...DEFAULT_PINS, ...favorites.map((name) => `skill:${name}`)];
  let right = stored ? clean(raw.pinsRight) : DEFAULT_PINS_RIGHT.slice();
  // A layout saved before the bar had two ends keeps dictate where it always was: next to send.
  if (stored && !Array.isArray(raw.pinsRight) && left.includes('mic')) { left = left.filter((id) => id !== 'mic'); right = ['mic']; }
  if (stored && !(raw.v >= LAYOUT_VERSION) && left.length + right.length && ![...left, ...right].includes('place')) {
    left.splice(Math.max(left.indexOf('model'), left.indexOf('perm')) + 1, 0, 'place');
  }
  const pinsRight = [...new Set(right)];
  return {
    pins: [...new Set(left)].filter((id) => !pinsRight.includes(id)),
    pinsRight,
    showSkillNames: raw?.showSkillNames !== false,
    v: LAYOUT_VERSION,
  };
}

const isPinned = (layout, id) => layout.pins.includes(id) || layout.pinsRight.includes(id);

/** Pinning adds to the left end; unpinning takes the item off whichever end holds it. */
function togglePin(layout, id, pinned = !isPinned(layout, id)) {
  if (!isPinId(id)) return layout;
  const pins = layout.pins.filter((pin) => pin !== id);
  const pinsRight = layout.pinsRight.filter((pin) => pin !== id);
  if (!pinned) return { ...layout, pins, pinsRight };
  return isPinned(layout, id) ? layout : { ...layout, pins: [...pins, id], pinsRight };
}

const pinnedSkills = (layout) => [...layout.pins, ...(layout.pinsRight || [])].filter((id) => id.startsWith('skill:')).map((id) => id.slice(6));

/** Compact on-disk identity for a pinned skill so future renames (folder move, frontmatter rename, or same origin) can follow it. */
function readSkillIdentity(skill, { workspaceDir = '' } = {}) {
  const file = String(skill?.file || '').trim();
  let realFile = '';
  let realDir = '';
  let dirId = '';
  let fileId = '';
  if (file) {
    try { realFile = fs.realpathSync(file); } catch { realFile = file; }
    realDir = path.dirname(realFile);
    try {
      const ds = fs.statSync(realDir);
      if (ds.ino) dirId = `${ds.dev}:${ds.ino}`;
    } catch { /* unreadable */ }
    try {
      const fsStat = fs.statSync(realFile);
      if (fsStat.ino) fileId = `${fsStat.dev}:${fsStat.ino}`;
    } catch { /* unreadable */ }
  }
  return {
    file,
    realFile,
    realDir,
    dirId,
    fileId,
    platform: process.platform,
    authorUrl: String(skill?.authorUrl || '').trim(),
    origin: String(skill?.origin || '').trim(),
    workspaceDir: skill?.origin === 'workspace' ? String(workspaceDir || '').trim() : '',
  };
}

/** True when a pin's saved filesystem identity clearly came from a different OS (e.g. synced from Linux to Windows). */
function isOtherPlatformSkill(prev, platform = process.platform, checkPathHeuristic = false) {
  if (!prev || typeof prev !== 'object') return false;
  if (prev.platform && prev.platform !== platform) return true;
  if (!checkPathHeuristic) return false;
  const sample = String(prev.file || prev.realFile || prev.realDir || '').trim();
  if (!sample) return false;
  const looksWindows = /^[a-zA-Z]:[\\/]|^\\\\/.test(sample);
  const looksPosix = sample.startsWith('/') && !sample.startsWith('//');
  return platform === 'win32' ? looksPosix : looksWindows;
}

/**
 * Reconciles pinned skills in `layout` against the live discovered `skills` catalog:
 * - Renamed skills (case change, explicit frontmatter `replaces`/`aliases`, same path/folder, same inode, or unique matching `authorUrl`)
 *   are replaced in-place with the new name (and carry over any custom icon in `skillPrefs`).
 * - Deleted or unknown skills are removed from the layout, except workspace-scoped skills that still exist in a different workspace
 *   and skills pinned on another OS/computer synced via the hub.
 */
function reconcileSkillPins({
  layout,
  skills = [],
  pinMeta = {},
  skillPrefs = null,
  workspaceDir = '',
  platform = process.platform,
  preserveUnknown = false,
  fileExists = fs.existsSync,
  readIdentity = readSkillIdentity,
}: Record<string, any> = {}) {
  const current = normalizeComposerLayout(layout);
  const prevMeta = pinMeta && typeof pinMeta === 'object' ? pinMeta : {};
  const list = Array.isArray(skills) ? skills.filter((s) => s?.name) : [];
  const byExact = new Map(list.map((s) => [s.name, s]));
  const byLower = new Map(list.map((s) => [s.name.toLowerCase(), s]));
  const currentPinned = pinnedSkills(current);
  const survivingExact = new Set(currentPinned.filter((name) => byExact.has(name)));
  const hasMissing = currentPinned.some((name) => !byExact.has(name));

  // Only stat every discovered skill when at least one pinned skill is missing.
  const identityByName = new Map();
  const identityOf = (skill) => {
    if (!skill?.name) return null;
    if (!identityByName.has(skill.name)) identityByName.set(skill.name, readIdentity(skill, { workspaceDir }));
    return identityByName.get(skill.name);
  };
  if (hasMissing) {
    for (const skill of list) identityOf(skill);
  }

  const findRenameTarget = (oldName, prev) => {
    const lower = oldName.toLowerCase();
    // 1. Case-only rename.
    const byCase = byLower.get(lower);
    if (byCase) return byCase;
    // 2. Explicit frontmatter replaces / aliases.
    const byAlias = list.find((s) => Array.isArray(s.replaces) && s.replaces.some((alias) => String(alias).toLowerCase() === lower));
    if (byAlias) return byAlias;
    if (!prev || typeof prev !== 'object') return null;
    // 3. Same SKILL.md path or real directory (frontmatter `name:` edited in place).
    if (prev.file || prev.realFile || prev.realDir) {
      const byPath = list.find((s) => {
        const id = identityOf(s);
        return (prev.file && id.file === prev.file)
          || (prev.realFile && id.realFile === prev.realFile)
          || (prev.realDir && id.realDir === prev.realDir);
      });
      if (byPath) return byPath;
    }
    // 4. Same filesystem inode (`mv` / folder rename on disk).
    if (prev.dirId || prev.fileId) {
      const byInode = list.find((s) => {
        const id = identityOf(s);
        return (prev.dirId && id.dirId === prev.dirId) || (prev.fileId && id.fileId === prev.fileId);
      });
      if (byInode) return byInode;
    }
    // 5. Same unique upstream origin URL (rebuilt skill from the same source).
    if (prev.authorUrl) {
      const urlMatches = list.filter((s) => identityOf(s).authorUrl === prev.authorUrl);
      if (urlMatches.length === 1) return urlMatches[0];
      const nonSurviving = urlMatches.filter((s) => !survivingExact.has(s.name));
      if (nonSurviving.length === 1) return nonSurviving[0];
    }
    return null;
  };

  const nextPinMeta = {};
  const renames = {};
  let nextSkillPrefs = skillPrefs;
  let skillPrefsChanged = false;

  const isOtherWorkspaceSkillAlive = (prev) => {
    if (prev?.origin !== 'workspace' || !prev.workspaceDir || !prev.file) return false;
    if (workspaceDir && path.resolve(prev.workspaceDir) === path.resolve(workspaceDir)) return false;
    try { return Boolean(fileExists(prev.file)); } catch { return false; }
  };

  const mapList = (ids) => {
    const out = [];
    for (const id of ids) {
      if (!id.startsWith('skill:')) { out.push(id); continue; }
      const oldName = id.slice(6);
      const exact = byExact.get(oldName);
      if (exact) {
        out.push(id);
        nextPinMeta[oldName] = identityOf(exact);
        continue;
      }
      const prev = prevMeta[oldName];
      if (isOtherWorkspaceSkillAlive(prev)) {
        out.push(id);
        nextPinMeta[oldName] = prev;
        continue;
      }
      const target = findRenameTarget(oldName, prev);
      if (target) {
        renames[oldName] = target.name;
        if (nextSkillPrefs?.icons?.[oldName]) {
          const icons = { ...nextSkillPrefs.icons };
          if (!icons[target.name]) icons[target.name] = icons[oldName];
          delete icons[oldName];
          nextSkillPrefs = { ...nextSkillPrefs, icons };
          skillPrefsChanged = true;
        }
        if (nextSkillPrefs?.autoMatch && Object.hasOwn(nextSkillPrefs.autoMatch, oldName)) {
          const autoMatch = { ...nextSkillPrefs.autoMatch };
          if (!Object.hasOwn(autoMatch, target.name)) autoMatch[target.name] = autoMatch[oldName];
          delete autoMatch[oldName];
          nextSkillPrefs = { ...nextSkillPrefs, autoMatch };
          skillPrefsChanged = true;
        }
        nextPinMeta[target.name] = identityOf(target);
        // If the user already manually pinned the new skill, drop the stale pin and keep their new pin's slot.
        if (!survivingExact.has(target.name)) out.push(`skill:${target.name}`);
        continue;
      }
      if (isOtherPlatformSkill(prev, platform, preserveUnknown)) {
        // Keep skills pinned on another OS so syncing from a machine without that skill never wipes pins on the source OS.
        out.push(id);
        nextPinMeta[oldName] = prev;
        continue;
      }
      if (!prev && preserveUnknown) {
        // When hub sync is active, keep newly synced pins whose skill metadata/files have not arrived on this machine yet.
        out.push(id);
        continue;
      }
      // Otherwise: deleted or unknown skill -> drop from the layout.
    }
    return out;
  };

  const nextLayout = normalizeComposerLayout({
    pins: mapList(current.pins),
    pinsRight: mapList(current.pinsRight),
    showSkillNames: current.showSkillNames,
    v: current.v,
  });

  const layoutChanged = JSON.stringify(current) !== JSON.stringify(nextLayout);
  const pinMetaChanged = JSON.stringify(prevMeta) !== JSON.stringify(nextPinMeta);
  return {
    layout: nextLayout,
    layoutChanged,
    pinMeta: nextPinMeta,
    pinMetaChanged,
    skillPrefs: nextSkillPrefs,
    skillPrefsChanged,
    renames,
  };
}

module.exports = {
  BUILTIN_IDS,
  DEFAULT_PINS,
  DEFAULT_PINS_RIGHT,
  isPinId,
  isPinned,
  normalizeComposerLayout,
  togglePin,
  pinnedSkills,
  readSkillIdentity,
  reconcileSkillPins,
};
