'use strict';

// "Reset & repair" (Settings > Developer). Repair fixes what a crash or a half-finished write leaves behind and never
// touches chats, projects, accounts or settings values. Anything it cannot trust is moved aside (`<name>.broken-<time>`),
// never deleted, so a person or an agent can still look at it.

const fs = require('node:fs');
const path = require('node:path');

const TEMP_GRACE_MS = 60 * 60 * 1000; // an atomic write lives for milliseconds; an hour-old .tmp is a leftover
// State the panel reads on start: if one no longer parses, the panel runs without it (or fails), so it is replaced.
const STATE_FILES = ['projects.json', 'scheduler-queue.json', 'routing-config.json', 'slash-commands.json', 'codex-thread-titles.json', 'voice-dictionary.json'];

const stampOf = (now) => new Date(now).toISOString().replace(/[:.]/g, '-');
const parses = (file) => { try { JSON.parse(fs.readFileSync(file, 'utf8')); return true; } catch { return false; } };
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };

/** Moves a file out of the way and returns where it went. */
function moveAside(file, now) {
  const target = `${file}.broken-${stampOf(now)}`;
  fs.renameSync(file, target);
  return target;
}

/**
 * @param {string} sessionDir Clanker's own folder
 * @returns {{ tempFiles: number, locks: number, restored: string[], movedAside: string[], failed: string[] }}
 */
function repairStorage(sessionDir, { now = Date.now(), ownPid = process.pid } = {}) {
  const out = { tempFiles: 0, locks: 0, restored: [], movedAside: [], failed: [] };
  const attempt = (label, fn) => { try { fn(); } catch (error) { out.failed.push(`${label} (${error.code || error.message})`); } };

  for (const dir of [sessionDir, path.join(sessionDir, 'chats')]) {
    for (const name of names(dir)) {
      const file = path.join(dir, name);
      if (name.endsWith('.tmp')) {
        attempt(name, () => {
          if (now - fs.statSync(file).mtimeMs < TEMP_GRACE_MS) return;
          fs.rmSync(file, { force: true });
          out.tempFiles += 1;
        });
      } else if (dir === sessionDir && /^(ide\.\d+|runner)\.lock$/.test(name)) {
        attempt(name, () => {
          let pid = null;
          try { pid = JSON.parse(fs.readFileSync(file, 'utf8')).pid; } catch { /* unreadable: treat as dead */ }
          if (pid === ownPid || alive(pid)) return;
          fs.rmSync(file, { force: true });
          out.locks += 1;
        });
      }
    }
  }

  for (const name of STATE_FILES) {
    const file = path.join(sessionDir, name);
    if (!fs.existsSync(file) || parses(file)) continue;
    attempt(name, () => {
      moveAside(file, now);
      out.movedAside.push(name);
      const backup = `${file}.bak`;
      if (parses(backup)) { fs.copyFileSync(backup, file); out.restored.push(name); }
    });
  }
  return out;
}

/** One sentence per thing that was fixed; empty when nothing needed fixing. */
function describe(result, { settingsFileFixed = false } = {}) {
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const parts = [];
  if (result.tempFiles) parts.push(`removed ${plural(result.tempFiles, 'leftover temporary file', 'leftover temporary files')}`);
  if (result.locks) parts.push(`cleared ${plural(result.locks, 'stale lock', 'stale locks')}`);
  if (result.restored.length) parts.push(`restored ${result.restored.join(', ')} from its backup`);
  const unrestored = result.movedAside.filter((name) => !result.restored.includes(name));
  if (unrestored.length) parts.push(`set aside damaged ${unrestored.join(', ')} (kept as .broken-*)`);
  if (settingsFileFixed) parts.push('replaced a damaged clanker-settings.json (kept as .broken-*)');
  return parts;
}

module.exports = { repairStorage, describe, moveAside, TEMP_GRACE_MS, STATE_FILES };
