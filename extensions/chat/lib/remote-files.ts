'use strict';

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const os = require('node:os') as typeof import('node:os');

type Remote = Record<string, any>;
const pending = new Map<string, Promise<string | null>>();
const revisions = new Map<string, string>();
const limit = 25 * 1024 * 1024;

/** The notification can name a relative path, never a local root, destination or node. */
async function answerProjectFile(run: Remote, change: Remote) {
  const request = change.fileRequest;
  const computer = os.hostname();
  const project = run.deps?.projects?.get?.(run.chat?.projectId);
  if (!request || !run.online || run.disposed || run.cloud || !run.place.code || !run.deps.workspaceDir
      || run.chat.private || run.chat.isPrivate || project?.private || project?.isPrivate
      || !run.turnId || change.turnId !== run.turnId || change.chatId !== run.chat.id
      || (request.computer && request.computer !== computer)) return;
  const answer = { id: request.id, chatId: run.chat.id, turnId: run.turnId, computer };
  let file: string | undefined;
  try {
    const sent = await run.deps.remoteNodes.call('clanker/nodes.sendProjectFile', {
      nodeId: run.place.nodeId, chatId: run.chat.id, dir: run.deps.workspaceDir,
      project: request.project, origin: request.origin, path: request.path,
    });
    file = sent.path;
  } catch { /* Missing here. Another connected computer may have it. */ }
  await run.link.call('clanker/hub.fileAnswer', { ...answer, path: file });
}

async function download(link: Remote, chatId: string, remote: string, target: string): Promise<string | null> {
  const parts: Buffer[] = [];
  let offset = 0, revision: string | undefined;
  const cachedRev = revisions.get(target);
  const haveRevision = cachedRev && fs.existsSync(target) ? cachedRev : undefined;
  do {
    const result = await link.call('clanker/code.readFile', {
      chatId, path: remote, offset, ...(offset === 0 && haveRevision ? { haveRevision } : {}),
    });
    if (offset === 0 && result.unchanged === true && fs.existsSync(target)) {
      if (typeof result.revision === 'string') revisions.set(target, result.revision);
      return target;
    }
    if (!Number.isSafeInteger(result.size) || result.size <= 0 || result.size > limit || typeof result.revision !== 'string'
        || (revision !== undefined && result.revision !== revision)) return null;
    revision = result.revision;
    const bytes = Buffer.from(result.data, 'base64');
    if (!bytes.length || offset + bytes.length > result.size) return null;
    parts.push(bytes);
    offset += bytes.length;
    if (offset === result.size) break;
  } while (offset < limit);
  const content = Buffer.concat(parts);
  if (revision) revisions.set(target, revision);
  // A rewrite of identical bytes wakes the document watcher and triggers another preview.
  if ((await fs.promises.readFile(target).catch(() => null))?.equals(content)) return target;
  await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = target + '.' + crypto.randomUUID();
  try {
    await fs.promises.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
    await fs.promises.rename(temp, target);
  } finally { await fs.promises.rm(temp, { force: true }).catch(() => {}); }
  return target;
}

/** Download only images for preview. Keep them out of the checkout and serve the last complete copy offline. */
async function remoteImage(run: Remote, file: string): Promise<string | null> {
  const dir = run?.deps?.attachmentsDir;
  if (!dir || !run.link || run.cloud || !run.place?.nodeId || !run.chat?.id) return null;
  let remote = file.replace(/^file:\/\/(?:localhost)?/i, '').replaceAll('\\', '/');
  try { remote = decodeURIComponent(remote); } catch { /* literal percent */ }
  const ext = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i.exec(remote)?.[0];
  if (!ext || remote.split('/').includes('..')) return null;
  // Already a local attachment (or cached remote image) on this computer: skip a pointless SSH round trip.
  const normDir = path.resolve(dir).replaceAll('\\', '/').replace(/\/$/, '').toLowerCase();
  const localPath = /^\/[a-z]:\//i.test(remote) ? remote.slice(1) : remote;
  if (localPath.toLowerCase().startsWith(normDir + '/') && fs.existsSync(localPath)) return null;
  if (run.place.cwd && !/^(?:[a-z]:)?\//i.test(remote)) {
    remote = run.place.cwd.replaceAll('\\', '/').replace(/\/$/, '') + '/' + remote.replace(/^\.\//, '');
  }
  if (/^\/[a-z]:\//i.test(remote)) remote = remote.slice(1);
  const key = crypto.createHash('sha256').update(JSON.stringify([run.place.nodeId, run.chat.id, remote])).digest('hex');
  const name = path.posix.basename(remote).replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(-120);
  const target = path.join(dir, 'remote-images', key, name);
  const existing = pending.get(target);
  if (existing) return existing;
  const task = download(run.link, run.chat.id, remote, target)
    .catch(() => fs.existsSync(target) ? target : null)
    .finally(() => pending.delete(target));
  pending.set(target, task);
  return task;
}

module.exports = { answerProjectFile, remoteImage };
