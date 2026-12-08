'use strict';

// Read-only browsing of an installed skill's folder for the Skills viewer.
// The webview names a skill and a path inside it; nothing outside that skill's folder is ever read.

const fs = require('node:fs');
const path = require('node:path');

const MAX_ENTRIES = 400;
const MAX_TEXT_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const HIDDEN = new Set(['.git', 'node_modules', '__pycache__', '.DS_Store']);
const IMAGE_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
};

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Resolves `rel` (a posix-style path under the skill folder) to a real path that stays inside it.
function resolveInside(root, rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean);
  if (parts.some(part => part === '..' || part.includes('\0'))) return null;
  let real;
  try { real = fs.realpathSync(path.join(root, ...parts)); } catch { return null; }
  // A symlinked skill folder resolves to its target; links that leave that folder are refused.
  return inside(root, real) ? real : null;
}

function listDir(root, dir) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return { error: 'This folder can’t be read.' }; }
  const entries = [];
  for (const dirent of names) {
    if (HIDDEN.has(dirent.name)) continue;
    const full = path.join(dir, dirent.name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    let real;
    try { real = fs.realpathSync(full); } catch { continue; }
    if (!inside(root, real)) continue;
    if (stat.isDirectory()) {
      let count = 0;
      try { count = fs.readdirSync(full).filter(name => !HIDDEN.has(name)).length; } catch { /* unreadable folder shows 0 */ }
      entries.push({ name: dirent.name, kind: 'dir', count });
    } else if (stat.isFile()) {
      entries.push({ name: dirent.name, kind: 'file', size: stat.size, ext: path.extname(dirent.name).slice(1).toLowerCase() });
    }
  }
  const rank = entry => (entry.name === 'SKILL.md' ? 0 : entry.kind === 'dir' ? 1 : 2);
  entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { entries: entries.slice(0, MAX_ENTRIES), truncated: entries.length > MAX_ENTRIES };
}

function readFile(file) {
  const ext = path.extname(file).toLowerCase();
  let size;
  try { size = fs.statSync(file).size; } catch { return { error: 'This file can’t be read.' }; }
  if (IMAGE_TYPES[ext]) {
    if (size > MAX_IMAGE_BYTES) return { mode: 'binary', size };
    try {
      return { mode: 'image', size, dataUri: `data:${IMAGE_TYPES[ext]};base64,${fs.readFileSync(file).toString('base64')}` };
    } catch { return { error: 'This file can’t be read.' }; }
  }
  let buffer;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      buffer = Buffer.alloc(Math.min(size, MAX_TEXT_BYTES));
      fs.readSync(fd, buffer, 0, buffer.length, 0);
    } finally { fs.closeSync(fd); }
  } catch { return { error: 'This file can’t be read.' }; }
  if (buffer.subarray(0, 8000).includes(0)) return { mode: 'binary', size };
  return { mode: 'text', size, text: buffer.toString('utf8'), truncated: size > buffer.length };
}

// `skillFile` is the catalog's SKILL.md path. Returns a folder listing or one file, relative to the skill folder.
function readSkillEntry(skillFile, rel) {
  let root;
  try { root = fs.realpathSync(path.dirname(skillFile)); } catch { return { error: 'This skill’s folder is gone.' }; }
  const target = resolveInside(root, rel);
  if (!target) return { error: 'That path is outside this skill.' };
  let stat;
  try { stat = fs.statSync(target); } catch { return { error: 'Not found.' }; }
  if (stat.isDirectory()) return { kind: 'dir', ...listDir(root, target) };
  if (stat.isFile()) return { kind: 'file', ...readFile(target) };
  return { error: 'Not a file or folder.' };
}

module.exports = { readSkillEntry, resolveInside };
