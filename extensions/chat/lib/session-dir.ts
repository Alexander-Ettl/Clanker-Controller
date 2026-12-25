'use strict';

const fs = require('node:fs');
const path = require('node:path');

const OWN_ENTRIES = ['chats', 'attachments', 'scheduler', 'scheduler-queue.json', 'handoff.json', 'slash-commands.json', 'voice-dictionary.json'];
const DATA_FOLDER = 'clanker-controller-data';
const CONTENT_KEYS = new Set(['text', 'title', 'draft', 'prompt', 'output', 'command']);

function rebasePaths(file, source, dir) {
  const text = fs.readFileSync(file, 'utf8');
  let changed = false;
  let value;
  try {
    value = JSON.parse(text, (key, item) => {
      if (typeof item !== 'string' || CONTENT_KEYS.has(key) || !path.isAbsolute(item)) return item;
      const relative = path.relative(source, item);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return item;
      changed = true;
      return path.join(dir, relative);
    });
  } catch { return; } // ChatStore can still recover a damaged snapshot from its backup.
  if (changed) fs.writeFileSync(file, JSON.stringify(value), 'utf8');
}

/**
 * @param {{ storageDir: string, legacyDirs?: string[], override?: string }} options
 * @returns {string} the session directory
 */
function resolveSessionDir({ storageDir, legacyDirs = [], override = process.env.AI_CHAT_PANEL_SESSION_DIR }) {
  if (override) return override;
  const parent = path.dirname(storageDir);
  // Antigravity can delete the extension-ID directory when it removes a package.
  const dir = path.join(parent, DATA_FOLDER, 'session');
  if (fs.existsSync(dir)) return dir;
  const modern = [path.join(storageDir, 'session'), path.join(parent, 'local.ai-chat-panel', 'session')].find(folder => fs.existsSync(folder));
  const legacy = legacyDirs.find(folder => folder && OWN_ENTRIES.some(name => fs.existsSync(path.join(folder, name))));
  const source = modern || legacy;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const temporary = fs.mkdtempSync(path.join(path.dirname(dir), 'migrate-'));
  try {
    if (source) {
      const entries = modern ? fs.readdirSync(source) : OWN_ENTRIES;
      for (const name of entries) {
        if (name === 'router-endpoint.json') continue;
        const from = path.join(source, name);
        if (fs.existsSync(from)) fs.cpSync(from, path.join(temporary, name), { recursive: true, preserveTimestamps: true,
          filter: file => path.basename(file) !== 'manager.lock' });
      }
      for (const folder of [temporary, path.join(temporary, 'chats'), path.join(temporary, 'investigations')]) {
        if (!fs.existsSync(folder)) continue;
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          if (entry.isFile() && /\.json(?:\.bak)?$/.test(entry.name)) rebasePaths(path.join(folder, entry.name), source, dir);
        }
      }
    }
    try { fs.renameSync(temporary, dir); } catch (error) {
      if (!fs.existsSync(dir)) throw error;
    }
  } finally {
    // After a successful rename this particular temporary path no longer exists.
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  return dir;
}

/**
 * Where the added accounts of one provider keep their sign-ins (`name`, e.g. `gemini-accounts`): next to the chats, because the
 * editor can delete the extension-ID directory they used to live in. Accounts still there are moved over; a link stays behind,
 * so an older window or a running CLI keeps using the same sign-in instead of starting a second, signed-out one.
 * @param {{ storageDir: string, name: string }} options
 * @returns {string} the accounts directory
 */
function resolveAccountsRoot({ storageDir, name }) {
  const parent = path.dirname(storageDir);
  const root = path.join(parent, DATA_FOLDER, name);
  const link = (target, at) => { try { fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir'); } catch { /* the move itself still counts */ } };
  const isLink = (at) => { try { return fs.lstatSync(at).isSymbolicLink(); } catch { return false; } };
  for (const source of new Set([path.join(storageDir, name), path.join(parent, 'local.ai-chat-panel', name)])) {
    let entries = [];
    try { entries = fs.readdirSync(source, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const from = path.join(source, entry.name);
      const to = path.join(root, entry.name);
      if (!entry.isDirectory()) continue;
      try {
        if (isLink(to)) fs.unlinkSync(to); // an earlier start could not move it
        if (fs.existsSync(to)) continue;
        fs.mkdirSync(root, { recursive: true });
        fs.renameSync(from, to);
        link(to, from);
      } catch { link(from, to); } // in use (Windows): use it where it is, a later start moves it
    }
  }
  return root;
}

module.exports = { resolveSessionDir, resolveAccountsRoot, OWN_ENTRIES, DATA_FOLDER };
