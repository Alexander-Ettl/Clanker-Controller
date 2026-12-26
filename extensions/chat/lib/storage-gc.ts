'use strict';

// Housekeeping for Clanker's own folder (chats, attachments, scheduler staging). Deliberately gentle: nothing that a
// chat or a waiting task still points to is touched, nothing younger than the grace period is touched (an image
// pasted into a draft has no chat yet), and chats themselves are never deleted here. Like git's pruning, it only
// removes what nothing reaches any more, and only after it has been unreachable for a while.
// `chats/` is never swept: chat snapshots, their tool-output blobs and `chats/transcripts/` (the plain-text copy a
// cross-agent briefing points into) stay until the chat is deleted.

const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

const GRACE_MS = 14 * 24 * 60 * 60 * 1000;
const TMP_GRACE_MS = 60 * 60 * 1000; // Orphaned atomic-write `.tmp` files from past crashes older than 1 hour
const ORPHAN_TMP_RE = /\.json(?:\.bak)?\.[0-9a-f-]{8,}\.tmp$/i;
const CHUNK_BYTES = 1024 * 1024; // 1 MiB reusable buffer so gigabytes of chats never blow V8's heap or string limit
const SIDECAR = require('./markup.ts').SUFFIX;
const FINISHED = new Set(['done', 'cancelled']); // failed and interrupted tasks can be rescheduled, so they keep their files

/**
 * Attachment files that no chat or task mentions and that are older than the grace period.
 * @param {{ name: string, mtimeMs: number }[]} files
 * @param {string} haystack every chat and the scheduler queue as text: a file is in use if its name appears in it
 */
function selectOrphans(files, haystack, now = Date.now(), graceMs = GRACE_MS) {
  return files.filter((file) => now - file.mtimeMs >= graceMs && !haystack.includes(file.name));
}

/** Staging folders of scheduled tasks that finished (or vanished from the queue) longer ago than the grace period. */
function selectStaleStaging(dirs, tasks, now = Date.now(), graceMs = GRACE_MS) {
  const byId = new Map<any, any>(tasks.map((task) => [task.id, task]));
  return dirs.filter((dir) => {
    const task = byId.get(dir.name);
    const since = task ? Date.parse(task.completedAt || '') : dir.mtimeMs;
    return (!task || FINISHED.has(task.status)) && Number.isFinite(since) && now - since >= graceMs;
  });
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

function listFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.endsWith('.tmp'))
      .map((entry) => path.join(dir, entry.name));
  } catch { return []; }
}

/** Removes abandoned atomic-write `.tmp` snapshots left behind by crashed extension hosts. */
function sweepOrphanTmpFiles(sessionDir, now, tmpGraceMs = TMP_GRACE_MS) {
  const chatsDir = path.join(sessionDir, 'chats');
  for (const dir of [chatsDir, path.join(chatsDir, 'trash')]) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !ORPHAN_TMP_RE.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(file);
        if (now - stat.mtimeMs >= tmpGraceMs) fs.unlinkSync(file);
      } catch { /* vanished or in use */ }
    }
  }
}

function sourceFilesOf(sessionDir) {
  const chatsDir = path.join(sessionDir, 'chats');
  const trashDir = path.join(chatsDir, 'trash');
  const queueFile = path.join(sessionDir, 'scheduler-queue.json');
  const sources = [...listFiles(chatsDir), ...listFiles(trashDir)];
  if (fs.existsSync(queueFile)) sources.push(queueFile);
  return sources;
}

function scanWindow(windowText, remaining, found) {
  for (const needle of remaining) {
    if (windowText.includes(needle)) {
      found.add(needle);
      remaining.delete(needle);
    }
  }
}

/** Streams candidate needles across arbitrarily large chat files with O(chunkBytes) memory and overlap across chunk boundaries. */
function findReferencedNames(sourceFiles, needles, chunkBytes = CHUNK_BYTES) {
  const found = new Set<string>();
  const remaining = new Set<string>([...needles].filter(Boolean));
  if (!remaining.size) return found;
  const maxLen = Math.max(...[...remaining].map((n) => n.length));
  const overlap = Math.max(0, maxLen - 1);
  const buf = Buffer.allocUnsafe(Math.max(256, chunkBytes));
  for (const file of sourceFiles) {
    if (!remaining.size) break;
    let fd;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size === 0) continue;
      fd = fs.openSync(file, 'r');
      const decoder = new StringDecoder('utf8');
      let tail = '';
      let bytesRead = 0;
      while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        const piece = decoder.write(buf.subarray(0, bytesRead));
        const windowText = tail + piece;
        scanWindow(windowText, remaining, found);
        if (!remaining.size) break;
        tail = overlap ? windowText.slice(-overlap) : '';
      }
      if (remaining.size) {
        const rest = decoder.end();
        if (rest) scanWindow(tail + rest, remaining, found);
      }
    } catch { /* unreadable or vanished mid-sweep */ } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    }
  }
  return found;
}

/** Non-blocking variant for the live extension host so sweeping gigabytes of chat snapshots never stalls VS Code. */
async function findReferencedNamesAsync(sourceFiles, needles, chunkBytes = CHUNK_BYTES) {
  const found = new Set<string>();
  const remaining = new Set<string>([...needles].filter(Boolean));
  if (!remaining.size) return found;
  const maxLen = Math.max(...[...remaining].map((n) => n.length));
  const overlap = Math.max(0, maxLen - 1);
  const buf = Buffer.allocUnsafe(Math.max(256, chunkBytes));
  for (const file of sourceFiles) {
    if (!remaining.size) break;
    let fh;
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size === 0) continue;
      fh = await fs.promises.open(file, 'r');
      const decoder = new StringDecoder('utf8');
      let tail = '';
      let pos = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        const piece = decoder.write(buf.subarray(0, bytesRead));
        const windowText = tail + piece;
        scanWindow(windowText, remaining, found);
        if (!remaining.size) break;
        tail = overlap ? windowText.slice(-overlap) : '';
      }
      if (remaining.size) {
        const rest = decoder.end();
        if (rest) scanWindow(tail + rest, remaining, found);
      }
    } catch { /* unreadable or vanished mid-sweep */ } finally {
      if (fh) { try { await fh.close(); } catch { /* ignore */ } }
    }
  }
  return found;
}

function collectAttachments(attachmentsDir) {
  if (!fs.existsSync(attachmentsDir)) return [];
  return fs.readdirSync(attachmentsDir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
    const stat = fs.statSync(path.join(attachmentsDir, entry.name));
    return { name: entry.name, mtimeMs: stat.mtimeMs, size: stat.size };
  });
}

function needlesForAttachments(files, oldFiles) {
  const needles = new Set<string>();
  for (const file of oldFiles) needles.add(file.name);
  // A marked-up image keeps its original: the sidecar names it, and the sidecar lives as long as the flattened copy.
  for (const file of files) {
    if (file.name.endsWith(SIDECAR)) needles.add(file.name.slice(0, -SIDECAR.length));
  }
  return needles;
}

function removeUnreferencedAttachments(attachmentsDir, files, oldFiles, referenced, removed) {
  for (const file of files) {
    if (!file.name.endsWith(SIDECAR)) continue;
    if (!referenced.has(file.name.slice(0, -SIDECAR.length))) continue;
    referenced.add(file.name);
    const sidecarText = readText(path.join(attachmentsDir, file.name));
    if (!sidecarText) continue;
    for (const old of oldFiles) {
      if (!referenced.has(old.name) && sidecarText.includes(old.name)) referenced.add(old.name);
    }
  }
  for (const file of oldFiles) {
    if (referenced.has(file.name)) continue;
    try { fs.unlinkSync(path.join(attachmentsDir, file.name)); removed.attachments++; removed.bytes += file.size; } catch { /* in use or already gone */ }
  }
}

function sweepStaging(sessionDir, now, graceMs, removed) {
  const stagingDir = path.join(sessionDir, 'scheduler');
  if (!fs.existsSync(stagingDir)) return;
  const queueFile = path.join(sessionDir, 'scheduler-queue.json');
  let tasks = [];
  try { tasks = JSON.parse(readText(queueFile) || '[]'); } catch { return; } // an unreadable queue: leave all staging alone
  const dirs = fs.readdirSync(stagingDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => ({ name: entry.name, mtimeMs: fs.statSync(path.join(stagingDir, entry.name)).mtimeMs }));
  for (const dir of selectStaleStaging(dirs, Array.isArray(tasks) ? tasks : [], now, graceMs)) {
    try { fs.rmSync(path.join(stagingDir, dir.name), { recursive: true, force: true }); removed.staging++; } catch { /* leave it for next time */ }
  }
}

/** Runs both sweeps; returns what it removed. Never throws: housekeeping must not get in the way of the panel. */
function sweepStorage(sessionDir, { now = Date.now(), graceMs = GRACE_MS, chunkBytes = CHUNK_BYTES, tmpGraceMs = TMP_GRACE_MS } = {}) {
  const removed = { attachments: 0, staging: 0, bytes: 0 };
  try {
    sweepOrphanTmpFiles(sessionDir, now, tmpGraceMs);
    const attachmentsDir = path.join(sessionDir, 'attachments');
    const files = collectAttachments(attachmentsDir);
    const oldFiles = files.filter((file) => now - file.mtimeMs >= graceMs);
    if (oldFiles.length) {
      const needles = needlesForAttachments(files, oldFiles);
      const referenced = findReferencedNames(sourceFilesOf(sessionDir), needles, chunkBytes);
      removeUnreferencedAttachments(attachmentsDir, files, oldFiles, referenced, removed);
    }
    sweepStaging(sessionDir, now, graceMs, removed);
  } catch { /* best effort */ }
  return removed;
}

/** Async non-blocking sweep for the live extension host: streams chat snapshots in 1 MiB chunks without blocking or blowing V8 memory. */
async function sweepStorageAsync(sessionDir, { now = Date.now(), graceMs = GRACE_MS, chunkBytes = CHUNK_BYTES, tmpGraceMs = TMP_GRACE_MS } = {}) {
  const removed = { attachments: 0, staging: 0, bytes: 0 };
  try {
    sweepOrphanTmpFiles(sessionDir, now, tmpGraceMs);
    const attachmentsDir = path.join(sessionDir, 'attachments');
    const files = collectAttachments(attachmentsDir);
    const oldFiles = files.filter((file) => now - file.mtimeMs >= graceMs);
    if (oldFiles.length) {
      const needles = needlesForAttachments(files, oldFiles);
      const referenced = await findReferencedNamesAsync(sourceFilesOf(sessionDir), needles, chunkBytes);
      removeUnreferencedAttachments(attachmentsDir, files, oldFiles, referenced, removed);
    }
    sweepStaging(sessionDir, now, graceMs, removed);
  } catch { /* best effort */ }
  return removed;
}

module.exports = { sweepStorage, sweepStorageAsync, selectOrphans, selectStaleStaging, GRACE_MS, TMP_GRACE_MS };
