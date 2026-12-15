'use strict';
// Turns a file reference written in a chat ("restricted-access\\notes.txt", "./src/a.js", "C:/x/y.md") into a real path.
// Agents often name a file relative to the folder they were working in, not the project root, so a plain join(root, ref)
// misses. When it does, the project's own file list is searched for the reference as a path suffix.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectFiles } = require('./projects.ts');

const LIST_TTL_MS = 30000;
const LIST_LIMIT = 20000;
const lists = new Map();
const deepLists = new Map();
const DEEP_SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'target']);

/** Fallback project walk that includes build/output folders (out/, dist/, build/) and symlinks skipped by the @-mention picker. */
async function allProjectEntries(root, limit = LIST_LIMIT) {
  const files = [], dirs = [], pending = [''];
  const visitedDirs = new Set();
  try { visitedDirs.add(await fs.promises.realpath(root)); } catch {}
  while (pending.length && files.length + dirs.length < limit) {
    const relative = pending.pop();
    try {
      const directory = await fs.promises.opendir(path.join(root, relative));
      for await (const entry of directory) {
        if (DEEP_SKIP.has(entry.name)) continue;
        const target = path.join(relative, entry.name);
        const posix = target.split(path.sep).join('/');
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        if (!isDir && !isFile && entry.isSymbolicLink()) {
          try {
            const full = path.join(root, target);
            const st = await fs.promises.stat(full);
            if (st.isDirectory()) {
              const real = await fs.promises.realpath(full);
              if (!visitedDirs.has(real)) { visitedDirs.add(real); isDir = true; }
            } else if (st.isFile()) {
              isFile = true;
            }
          } catch { /* broken symlink */ }
        }
        if (isDir) {
          dirs.push(posix);
          pending.push(target);
        } else if (isFile) {
          files.push(posix);
        }
        if (files.length + dirs.length >= limit) break;
      }
    } catch { /* skip unreadable folders */ }
  }
  return { files: files.sort(), dirs: dirs.sort() };
}
async function allProjectFiles(root, limit = LIST_LIMIT) {
  return (await allProjectEntries(root, limit)).files;
}

/** The project's files, remembered for a moment so a few clicks in a row walk the folder once. `fresh`: walk it now. */
async function cachedFiles(cache, root, list = projectFiles, fresh = false) {
  const hit = cache.get(root);
  if (!fresh && hit && Date.now() - hit.at < LIST_TTL_MS) return { files: hit.files, remembered: true };
  const files = await list(root, LIST_LIMIT);
  cache.set(root, { at: Date.now(), files });
  return { files, remembered: false };
}

function clean(ref) {
  let target = String(ref || '').trim();
  if (/^file:\/\//i.test(target)) {
    target = target.replace(/^file:\/\/(?:localhost)?/i, '');
    if (target.startsWith('/')) target = target.replace(/^\/+/, '/');
  }
  try { target = decodeURIComponent(target); } catch { /* keep as written */ }
  if (/^\/[a-z]:/i.test(target)) target = target.slice(1);
  if (/^~(?:[\\/]|$)/.test(target)) target = path.join(os.homedir(), target.slice(1).replace(/^[\\/]+/, ''));
  target = target.replace(/#L?\d+(?:-L?\d+)?$/i, '').replace(/(?<=[^\\/:]):\d+(?::\d+)?$/, '');
  return target;
}

/**
 * Where `ref` is. An absolute path or one that exists under `root` is taken as written. Otherwise the project is searched
 * for a file whose path ends with `ref`; of several, the most recently changed wins (the file the agent just wrote).
 * Returns null when nothing matches.
 */
function normalizeHit(file) {
  const norm = path.normalize(file);
  return norm.length > 1 && !/^[a-zA-Z]:[\\/]$/.test(norm) ? norm.replace(/[\\/]+$/, '') : norm;
}

function isInsideRoot(candidate, root) {
  if (!candidate || !root) return false;
  let realRoot;
  let realCandidate;
  try { realRoot = fs.realpathSync.native(root); } catch { realRoot = path.resolve(root); }
  try { realCandidate = fs.realpathSync.native(candidate); } catch { realCandidate = path.resolve(candidate); }
  const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const normCand = process.platform === 'win32' ? realCandidate.toLowerCase() : realCandidate;
  const rel = path.relative(normRoot, normCand);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function resolveSingleFileRef(ref, root, { list = projectFiles, exists = fs.existsSync, mtime = (file) => fs.statSync(file).mtimeMs, withinRootOnly = false } = {}) {
  const target = clean(ref);
  if (!target) return null;
  const accept = (hit) => {
    if (!hit) return null;
    const norm = normalizeHit(hit);
    if (withinRootOnly && !isInsideRoot(norm, root)) return null;
    return norm;
  };
  if (path.isAbsolute(target)) return exists(target) ? accept(target) : null;
  const normalized = process.platform !== 'win32' ? target.replaceAll('\\', '/') : target;
  if (root) {
    const direct = path.join(root, normalized);
    if (exists(direct)) {
      const ok = accept(direct);
      if (ok) return ok;
    }
  }
  // Recover POSIX absolute paths whose leading '/' was omitted (e.g. "home/user/project/file.html").
  if (!withinRootOnly && process.platform !== 'win32' && !normalized.startsWith('.') && exists('/' + normalized)) return accept('/' + normalized);
  const wanted = target.split(/[\\/]+/).filter((part) => part && part !== '.');
  if (!wanted.length || wanted.includes('..') || !root) return null;
  const rootPrefix = path.resolve(root).split(/[\\/]+/).filter(Boolean).join('/').toLowerCase();
  if (rootPrefix) {
    const rootParts = rootPrefix.split('/');
    for (let i = 0; i < rootParts.length; i++) {
      const suffix = rootParts.slice(i);
      if (wanted.length > suffix.length && suffix.every((part, j) => wanted[j].toLowerCase() === part)) {
        const candidate = path.join(root, ...wanted.slice(suffix.length));
        if (exists(candidate)) {
          const ok = accept(candidate);
          if (ok) return ok;
        }
      }
    }
  }
  const tail = wanted.join('/').toLowerCase();
  const find = (files) => files.filter((file) => {
    const lower = file.toLowerCase();
    const full = rootPrefix ? `${rootPrefix}/${lower}` : lower;
    return lower === tail || lower.endsWith(`/${tail}`) || full === tail || full.endsWith(`/${tail}`);
  });
  const wantsDir = /[\\/]$/.test(target);
  const listed = await cachedFiles(lists, root, list);
  let matches = wantsDir ? [] : find(listed.files);
  // A miss against a remembered list may be a file written since: walk the folder again once before giving up.
  if (!matches.length && !wantsDir && listed.remembered) matches = find((await cachedFiles(lists, root, list, true)).files);
  if (!matches.length && list === projectFiles) {
    if (wantsDir) {
      const walked = await allProjectEntries(root);
      matches = find(walked.dirs);
    } else {
      const deep = await cachedFiles(deepLists, root, allProjectFiles);
      matches = find(deep.files);
      if (!matches.length && deep.remembered) matches = find((await cachedFiles(deepLists, root, allProjectFiles, true)).files);
    }
  }
  if (!matches.length) return null;
  const stamped = matches
    .map((file) => {
      const full = accept(path.join(root, file));
      if (!full) return null;
      let at = 0;
      try { at = mtime(full); } catch { /* vanished since the listing */ }
      return { full, at };
    })
    .filter(Boolean);
  if (!stamped.length) return null;
  stamped.sort((a, b) => b.at - a.at || a.full.length - b.full.length || (a.full < b.full ? -1 : 1));
  return stamped[0].full;
}

async function resolveFileRef(ref, root, opts: Record<string, any> = {}) {
  const { fallbackRefs, dirHint, ...rest } = opts || {};
  const candidates = [];
  const cleanDir = typeof dirHint === 'string' ? clean(dirHint).replace(/[\\/]+$/, '') : '';
  const cleanRef = clean(ref);
  if (cleanDir && cleanRef && !path.isAbsolute(cleanRef) && !cleanRef.startsWith('..') && !cleanRef.toLowerCase().startsWith(`${cleanDir.toLowerCase()}/`)) {
    candidates.push(`${cleanDir}/${cleanRef.replace(/^\.\//, '')}`);
  }
  if (typeof ref === 'string' && ref) candidates.push(ref);
  if (Array.isArray(fallbackRefs)) {
    for (const candidate of fallbackRefs) {
      if (typeof candidate === 'string' && candidate) candidates.push(candidate);
    }
  }
  const tried = new Set();
  for (const candidate of candidates) {
    const key = clean(candidate);
    if (!key || tried.has(key)) continue;
    tried.add(key);
    const hit = await resolveSingleFileRef(candidate, root, rest);
    if (hit) return hit;
  }
  return null;
}

/** Forget remembered file lists (tests, or after the project folder changed). */
function clearFileListCache() { lists.clear(); deepLists.clear(); }

module.exports = { resolveFileRef, isInsideRoot, clearFileListCache };
