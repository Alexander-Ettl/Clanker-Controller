'use strict';

// The composer is a taskbar: the + menu lists everything, and the pins say what sits in the bar and in which order.
// Like a desktop taskbar it has two ends: `pins` run from + rightwards, `pinsRight` sit against send (dictate by default).
// Built-in ids name a composer control or a + menu action; a skill is `skill:<name>`. Plus and Send are always there.
const BUILTIN_IDS = ['model', 'agents', 'plan', 'perm', 'schedule', 'polish', 'mic', 'files', 'explorer', 'addMcp', 'extensions', 'worktree', 'manageSkills'];
const DEFAULT_PINS = ['model', 'agents'];
const DEFAULT_PINS_RIGHT = ['mic'];

const isPinId = (id) => BUILTIN_IDS.includes(id) || /^skill:\S{1,120}$/.test(id);

/** A stored layout, or the default for someone who never pinned anything (their old + menu favorite skills come along). */
function normalizeComposerLayout(raw, { favorites = [] } = {}) {
  const stored = Boolean(raw && typeof raw === 'object' && Array.isArray(raw.pins));
  const clean = (list) => (Array.isArray(list) ? list : []).map((id) => String(id || '').trim()).filter(isPinId);
  let left = stored ? clean(raw.pins) : [...DEFAULT_PINS, ...favorites.map((name) => `skill:${name}`)];
  let right = stored ? clean(raw.pinsRight) : DEFAULT_PINS_RIGHT.slice();
  // A layout saved before the bar had two ends keeps dictate where it always was: next to send.
  if (stored && !Array.isArray(raw.pinsRight) && left.includes('mic')) { left = left.filter((id) => id !== 'mic'); right = ['mic']; }
  const pinsRight = [...new Set(right)];
  return {
    pins: [...new Set(left)].filter((id) => !pinsRight.includes(id)),
    pinsRight,
    showSkillNames: raw?.showSkillNames !== false,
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

module.exports = { BUILTIN_IDS, DEFAULT_PINS, DEFAULT_PINS_RIGHT, isPinId, isPinned, normalizeComposerLayout, togglePin, pinnedSkills };
