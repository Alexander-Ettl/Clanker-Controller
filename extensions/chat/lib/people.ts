'use strict';

// People & Agents threads and the agent-bridge config (docs/plans/dots-bridge-and-people.md, "Shared on-disk contract").
// Everything lives in `<sessionDir>/people/`. Thread files are append-only JSONL that both this host and `clankerd`'s
// agent bridge write one line at a time, so neither side ever rewrites the other's events.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { cleanEmoji } = require('./reaction-mcp.ts');

const MAX_TEXT = 8000;
const MAX_LINE = 16 * 1024;
const MAX_EVENTS = 2000;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

const peopleDir = (sessionDir) => (sessionDir ? path.join(sessionDir, 'people') : '');
const threadFile = (sessionDir, contactId) => {
  if (!ID_RE.test(String(contactId || ''))) throw new Error('Unknown contact.');
  return path.join(peopleDir(sessionDir), `${contactId}.jsonl`);
};
const bridgeFile = (sessionDir) => path.join(peopleDir(sessionDir), 'bridge.json');

function endsMidLine(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    if (!size) return false;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function appendEvent(sessionDir, contactId, event) {
  const file = threadFile(sessionDir, contactId);
  const full = { id: crypto.randomUUID(), ts: Date.now(), ...event };
  if (typeof full.text === 'string') full.text = full.text.slice(0, MAX_TEXT);
  const line = `${JSON.stringify(full)}\n`;
  if (Buffer.byteLength(line) > MAX_LINE) throw new Error('Message too long.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // A crash can leave a torn last line; start on a fresh line so this event is not glued onto it.
  fs.appendFileSync(file, endsMidLine(file) ? `\n${line}` : line, { encoding: 'utf8', mode: 0o600 });
  return full;
}

function readEvents(sessionDir, contactId) {
  let text = '';
  try { text = fs.readFileSync(threadFile(sessionDir, contactId), 'utf8'); } catch { return []; }
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object' && typeof event.type === 'string') events.push(event);
    } catch { /* a torn last line from a crash: skip it */ }
  }
  return events.slice(-MAX_EVENTS);
}

/** Folds a thread's event log into what the popup shows: messages and shares with their delivery/read/handled state, reactions, and the unread count. */
function reduceThread(events) {
  const items = [];
  const byId = new Map();
  const reactionState = new Map();
  const bulkReads = new Map();
  let meReadUpTo = 0;
  let lastAuthenticatedActivityAt = 0;
  const addReader = (item, who) => {
    if (!item.readBy.includes(who)) item.readBy.push(who);
    item.read = true;
  };
  for (const event of events) {
    // These records are written by the authenticated bridge for this contact.
    // Display only; a historical event never grants project or batch access.
    if (event.type === 'ack' || event.type === 'task-update' || (event.type === 'message' && event.from === 'agent' && event.via === 'bridge')) {
      lastAuthenticatedActivityAt = Math.max(lastAuthenticatedActivityAt, Number(event.ts) || 0);
    }
    if (event.type === 'message' || event.type === 'share' || event.type === 'job-request' || event.type === 'task' || event.type === 'github-plan') {
      const item = {
        ...event,
        from: event.type === 'task' || event.type === 'github-plan' ? 'me' : event.from,
        delivered: (event.type === 'message' || event.type === 'job-request') && event.from !== 'me',
        acked: false,
        read: false,
        readBy: [],
        handled: null,
        reactions: [],
        ...(event.type === 'job-request' ? { jobStatus: 'pending_approval', modelUsed: null, budgetSpend: null, artifactRef: null, jobError: null } : {}),
        ...(event.type === 'task' ? { taskStatus: 'queued', taskText: '', landed: null, landError: null } : {}),
      };
      if (event.type === 'task' && event.githubPlanId) {
        const receipt = byId.get(event.githubPlanId);
        if (receipt?.type === 'github-plan' && receipt.projectId === event.projectId) {
          item.github = receipt.plan;
          item.overlaps = receipt.overlaps;
          const stagedAt = items.indexOf(receipt);
          if (stagedAt >= 0) items.splice(stagedAt, 1);
        }
      }
      items.push(item);
      byId.set(event.id, item);
      if (event.type === 'job-request' && event.jobId && event.jobId !== event.id) byId.set(event.jobId, item);
      if (event.type === 'task' && event.taskId && event.taskId !== event.id) byId.set(event.taskId, item);
    } else if (event.type === 'task-patch') {
      const item = byId.get(event.taskId);
      if (item?.github) item.githubPatch = true;
    } else if (event.type === 'github-status') {
      const item = byId.get('gh-' + event.planId);
      if (item?.github) item.githubStatus = event.snapshot;
    } else if (event.type === 'task-update') {
      const item = byId.get(event.taskId);
      if (item && item.type === 'task') {
        const terminal = ['done', 'failed', 'cancelled'].includes(item.taskStatus);
        if (!terminal) {
          if (event.status) item.taskStatus = event.status;
          const finished = ['done', 'failed', 'cancelled'].includes(item.taskStatus);
          if (event.text || finished || item.taskStatus === 'blocked') item.taskText = event.text || '';
          if (event.result || finished || item.taskStatus === 'blocked') item.taskResult = event.result || {};
        }
        item.delivered = true;
        addReader(item, 'agent');
      }
    } else if (event.type === 'task-landed') {
      const item = byId.get(event.taskId);
      if (item && item.type === 'task') {
        item.landed = {
          worktree: event.worktree || '',
          branch: event.branch || '',
          headSha: event.headSha || '',
          diffBase: event.diffBase || '',
          applied: event.applied === true,
          applyError: event.applyError || '',
          changedPaths: Array.isArray(event.changedPaths) ? event.changedPaths : [],
          overlaps: Array.isArray(event.overlaps) ? event.overlaps : [],
        };
        item.landError = null;
      }
    } else if (event.type === 'task-land-failed') {
      const item = byId.get(event.taskId);
      if (item && item.type === 'task' && !item.landed) {
        item.landError = event.error || 'Could not land review worktree.';
      }
    } else if (event.type === 'job-receipt') {
      const item = byId.get(event.jobId || event.ref);
      if (item && item.type === 'job-request') {
        const terminal = ['finished', 'failed', 'cancelled', 'declined'].includes(item.jobStatus);
        if (!terminal) {
          if (event.status) item.jobStatus = event.status;
          if (event.modelUsed) item.modelUsed = event.modelUsed;
          if (event.budgetSpend !== undefined && event.budgetSpend !== null) item.budgetSpend = event.budgetSpend;
          if (event.chatId) item.chatId = event.chatId;
          if (event.artifactRef) item.artifactRef = event.artifactRef;
          if (event.error) item.jobError = event.error;
        }
        addReader(item, event.by || 'me');
      }
    } else if (event.type === 'delivered') {
      const item = byId.get(event.ref);
      if (item) item.delivered = true;
    } else if (event.type === 'ack') {
      const item = byId.get(event.ref);
      if (item) {
        item.delivered = true;
        item.acked = true;
        addReader(item, 'agent');
      }
    } else if (event.type === 'handled') {
      const item = byId.get(event.ref);
      if (item) {
        item.handled = event.action || 'dismissed';
        addReader(item, 'me');
      }
    } else if (event.type === 'read') {
      const who = typeof event.by === 'string' && event.by.trim() ? event.by.trim().slice(0, 48) : 'me';
      if (event.ref) {
        const item = byId.get(event.ref);
        if (item) {
          if (item.from === 'me' && (who === 'agent' || who === 'person')) {
            item.delivered = true;
            addReader(item, who);
          } else if (item.from !== 'me' && who !== 'agent') {
            addReader(item, who);
          }
        }
      } else {
        const upTo = Number(event.upTo) || 0;
        if (upTo > 0) {
          if (who === 'me') meReadUpTo = Math.max(meReadUpTo, upTo);
          bulkReads.set(who, Math.max(bulkReads.get(who) || 0, upTo));
        }
      }
    } else if (event.type === 'reaction') {
      const item = byId.get(event.ref);
      const emoji = cleanEmoji(event.emoji);
      if (!item || !emoji) continue;
      const who = typeof event.by === 'string' && event.by.trim() ? event.by.trim().slice(0, 48) : 'me';
      let map = reactionState.get(item.id);
      if (!map) { map = new Map(); reactionState.set(item.id, map); }
      if (event.action === 'remove') {
        const set = map.get(emoji);
        if (set) {
          set.delete(who);
          if (!set.size) map.delete(emoji);
        }
      } else {
        let set = map.get(emoji);
        if (!set) { set = new Set(); map.set(emoji, set); }
        set.add(who);
        if (item.from === 'me' && (who === 'agent' || who === 'person')) {
          item.delivered = true;
          addReader(item, who);
        } else if (item.from !== 'me' && who !== 'agent') {
          addReader(item, who);
        }
      }
    }
  }
  for (const [who, upTo] of bulkReads) {
    const remote = who === 'agent' || who === 'person';
    for (const item of items) {
      if (item.ts > upTo) continue;
      if (remote && item.from === 'me') {
        item.delivered = true;
        addReader(item, who);
      } else if (!remote && (item.type === 'message' || item.type === 'job-request') && item.from !== 'me') {
        addReader(item, who);
      }
    }
  }
  for (const item of items) {
    const map = reactionState.get(item.id);
    if (!map) continue;
    for (const [emoji, set] of map) {
      if (!set.size) continue;
      item.reactions.push({ emoji, by: [...set], mine: set.has('me') });
    }
  }
  const unread = items.filter((item) => (item.type === 'message' || item.type === 'job-request') && item.from !== 'me' && item.ts > meReadUpTo).length;
  const last = items[items.length - 1] || null;
  let lastText = '';
  if (last) {
    lastText = last.text || last.summary || last.title || (last.type === 'github-plan' ? last.plan?.title : '') || '';
    if (!lastText && Array.isArray(last.attachments) && last.attachments.length) {
      const first = last.attachments[0];
      lastText = first.kind === 'image' ? `Photo: ${first.name || 'image'}` : first.kind === 'skill' ? `Skill: ${first.name || 'skill'}` : `File: ${first.name || 'attachment'}`;
    } else if (!lastText && Array.isArray(last.skills) && last.skills.length) {
      lastText = `Skill: ${last.skills[0]}`;
    }
  }
  return { items, unread, lastTs: last?.ts || 0, lastText, lastAuthenticatedActivityAt };
}

const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.ts': 'text/typescript',
  '.js': 'text/javascript',
  '.rs': 'text/plain',
  '.py': 'text/x-python',
});

function attachmentsDir(sessionDir, contactId) {
  if (!ID_RE.test(String(contactId || ''))) throw new Error('Unknown contact.');
  return path.join(peopleDir(sessionDir), 'attachments', contactId);
}

function inferMime(name, mime = '') {
  const clean = String(mime || '').trim().toLowerCase().split(';')[0];
  if (clean && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(clean) && clean !== 'application/octet-stream') return clean;
  const ext = path.extname(String(name || '')).toLowerCase();
  return MIME_BY_EXT[ext] || clean || 'application/octet-stream';
}

function isImageMime(mime, name = '') {
  return /^image\/(png|jpeg|jpg|webp|gif)$/i.test(String(mime || ''))
    || /\.(png|jpe?g|webp|gif)$/i.test(String(name || ''));
}

function saveAttachment(sessionDir, contactId, { name = 'attachment', mime = '', bytes, kind = '' }) {
  if (!Buffer.isBuffer(bytes)) throw new Error('Invalid attachment bytes.');
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`Attachment exceeds the ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit.`);
  const dir = attachmentsDir(sessionDir, contactId);
  fs.mkdirSync(dir, { recursive: true });
  const baseName = path.basename(String(name || 'attachment')).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'attachment';
  const id = `att_${crypto.randomBytes(8).toString('hex')}`;
  const resolvedMime = inferMime(baseName, mime);
  const resolvedKind = kind === 'skill' ? 'skill' : (kind === 'image' || isImageMime(resolvedMime, baseName) ? 'image' : 'file');
  const file = path.join(dir, `${id}_${baseName}`);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { id, name: baseName, mime: resolvedMime, size: bytes.length, kind: resolvedKind, sha256, file };
}

function resolveAttachmentFile(sessionDir, contactId, attachmentId) {
  const id = String(attachmentId || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return null;
  const dir = attachmentsDir(sessionDir, contactId);
  if (!fs.existsSync(dir)) return null;
  const prefix = `${id}_`;
  try {
    const match = fs.readdirSync(dir).find((name) => name === id || name.startsWith(prefix));
    return match ? path.join(dir, match) : null;
  } catch {
    return null;
  }
}

function thread(sessionDir, contactId) {
  return reduceThread(readEvents(sessionDir, contactId));
}

/** Adds, removes, or toggles (when `remove` is omitted) an emoji reaction on a thread item. */
function reactMessage(sessionDir, contactId, { ref, emoji, by = 'me', remove = undefined, via = 'local' }) {
  const clean = cleanEmoji(emoji);
  if (!clean) throw new Error('Pass exactly one emoji, e.g. "👍".');
  const actor = typeof by === 'string' && by.trim() ? by.trim().slice(0, 48) : 'me';
  const current = thread(sessionDir, contactId);
  const target = current.items.find((item) => item.id === ref);
  if (!target) throw new Error('That message is gone.');
  const existing = target.reactions.some((r) => r.emoji === clean && r.by.includes(actor));
  const action = typeof remove === 'boolean' ? (remove ? 'remove' : 'add') : (existing ? 'remove' : 'add');
  const event = appendEvent(sessionDir, contactId, { type: 'reaction', ref: target.id, emoji: clean, by: actor, action, via });
  return { action, emoji: clean, ref: target.id, by: actor, event };
}

function readBridge(sessionDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(bridgeFile(sessionDir), 'utf8'));
    return { version: 1, agents: Array.isArray(parsed?.agents) ? parsed.agents.filter((a) => a && typeof a.contactId === 'string' && ID_RE.test(a.contactId) && typeof a.tokenSha256 === 'string' && a.tokenSha256.length === 64) : [] };
  } catch {
    return { version: 1, agents: [] };
  }
}

function writeBridge(sessionDir, data) {
  const file = bridgeFile(sessionDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, agents: data.agents }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Issues a fresh bridge token for an agent contact (replacing any earlier one) and returns it once; only its SHA-256 is stored. */
function issueAgentToken(sessionDir, contactId, projects = undefined) {
  if (!ID_RE.test(String(contactId || ''))) throw new Error('Unknown contact.');
  const token = `clk_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenSha256 = crypto.createHash('sha256').update(token).digest('hex');
  const data = readBridge(sessionDir);
  const previous = data.agents.find((a) => a.contactId === contactId);
  data.agents = data.agents.filter((a) => a.contactId !== contactId);
  data.agents.push({ contactId, tokenSha256, projects: cleanProjects(projects ?? previous?.projects ?? []), createdAt: Date.now() });
  writeBridge(sessionDir, data);
  return token;
}

function cleanProjects(projects) {
  return [...new Set((Array.isArray(projects) ? projects : []).map(String).filter((id) => id && id.length <= 128))].slice(0, 100);
}

function setAgentProjects(sessionDir, contactId, projects) {
  const data = readBridge(sessionDir);
  const agent = data.agents.find((a) => a.contactId === contactId);
  if (!agent) throw new Error('Connect the agent first.');
  agent.projects = cleanProjects(projects);
  writeBridge(sessionDir, data);
  return agent.projects;
}

function revokeAgent(sessionDir, contactId) {
  const data = readBridge(sessionDir);
  const before = data.agents.length;
  data.agents = data.agents.filter((a) => a.contactId !== contactId);
  if (data.agents.length !== before) writeBridge(sessionDir, data);
  return data.agents.length !== before;
}

function agentEventsState(sessionDir, contactId) {
  if (!sessionDir || !ID_RE.test(String(contactId || ''))) return { subscribed: false, liveCount: 0, expiresAt: 0 };
  const file = path.join(peopleDir(sessionDir), 'events', `${contactId}.json`);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const now = Date.now();
    const subs = Array.isArray(parsed?.subscriptions) ? parsed.subscriptions.filter((s) => Number(s?.refreshBefore) > now) : [];
    const expiresAt = subs.reduce((max, s) => Math.max(max, Number(s.refreshBefore) || 0), 0);
    return { subscribed: subs.length > 0, liveCount: subs.length, expiresAt };
  } catch {
    return { subscribed: false, liveCount: 0, expiresAt: 0 };
  }
}

function agentBridgeState(sessionDir, contactId) {
  const agent = readBridge(sessionDir).agents.find((a) => a.contactId === contactId);
  const events = agent ? agentEventsState(sessionDir, contactId) : { subscribed: false, liveCount: 0, expiresAt: 0 };
  return agent ? { connected: true, projects: agent.projects || [], createdAt: agent.createdAt || 0, events } : { connected: false, projects: [], createdAt: 0, events };
}

/** Removes a contact's thread file, attachments, and bridge entry (the contact itself lives in contacts.json). */
function forget(sessionDir, contactId) {
  revokeAgent(sessionDir, contactId);
  try { fs.rmSync(threadFile(sessionDir, contactId), { force: true }); } catch { /* already gone */ }
  try { fs.rmSync(attachmentsDir(sessionDir, contactId), { recursive: true, force: true }); } catch { /* already gone */ }
}

module.exports = {
  peopleDir,
  threadFile,
  bridgeFile,
  attachmentsDir,
  saveAttachment,
  resolveAttachmentFile,
  appendEvent,
  readEvents,
  reduceThread,
  thread,
  reactMessage,
  readBridge,
  issueAgentToken,
  setAgentProjects,
  revokeAgent,
  agentEventsState,
  agentBridgeState,
  forget,
  MAX_TEXT,
  MAX_ATTACHMENT_BYTES,
};
