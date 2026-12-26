'use strict';

// Chats that are on another computer and not in this editor's list, because they were started on a phone or in another
// editor; and chats that were deleted here and have to go over there too.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { mergeMessages } = require('./remote-chat.ts');

type Json = Record<string, any>;

const PREFIX = 'open:';
const STOP_TRIES = 20;
const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');

/** The chats of a computer that this editor does not have. What was put away there stays away. */
async function chatsOn(nodes: any, nodeId: string, isHere: (chatId: string) => boolean): Promise<Json[]> {
  const { chats } = await nodes.link(nodeId).call('clanker/hub.chats');
  return (chats || []).filter((card: Json) => !card.archived && !isHere(card.id));
}

/** The line in the list of places. */
const elsewhereRow = (nodeId: string, label: string, count: number): Json => ({
  id: PREFIX + nodeId, label: `${count === 1 ? 'One more chat' : `${count} more chats`} on ${label}`, host: 'Started on your phone or another computer', state: '', busy: '', problem: '',
});
const elsewhereOf = (key: unknown): string => (typeof key === 'string' && key.startsWith(PREFIX) ? key.slice(PREFIX.length) : '');

const chatItem = (card: Json, where = ''): Json => ({
  label: card.title || 'New chat', chatId: card.id,
  description: [where, card.project, card.suggestions ? `${card.suggestions === 1 ? 'a draft' : `${card.suggestions} drafts`} to read` : card.state === 'running' ? 'working now' : card.state === 'waiting' ? 'waits for your answer' : new Date(card.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })].filter(Boolean).join(' · '),
  detail: String(card.preview || '').slice(0, 140),
});

/** As `origin_key` in the Rust core: one spelling for every way of writing a repository's address. */
const originKey = (url: unknown): string => String(url || '').replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]*@/, '').replace(/\/+$/, '').replace(/\.git$/, '').replace(':', '/').toLowerCase();

/** The project here with the same history. Several folders can hold it, or a fork of it; then the name decides. */
async function projectHere(nodes: any, projects: Json[], place: Json): Promise<Json | null> {
  const withFolder = projects.filter((project) => project.root);
  if (!withFolder.length) return null;
  const { projects: found } = await nodes.call('clanker/nodes.projects', { dirs: withFolder.map((project) => project.root) });
  const same = (found || []).filter((one: Json) => one.project === place.project);
  const from = originKey(place.origin);
  const pick = (ones: Json[]) => withFolder.filter((project) => ones.some((one) => one.dir === project.root));
  // The same address on the internet decides. A folder with another address is a fork, not this project.
  const exact = pick(same.filter((one: Json) => from && one.origin === from));
  const fits = exact.length ? exact : pick(same.filter((one: Json) => !from || !one.origin));
  return fits.find((project) => project.name === place.name) || (fits.length === 1 ? fits[0] : null);
}

/** Everything the hub knows about the chat, in this editor's form. The hub stays the one that writes it. */
async function chatFrom({ nodes, node, chatId, projects, blank }: { nodes: any; node: Json; chatId: string; projects: Json[] | null; blank: Json }): Promise<{ chat: Json; missing: string }> {
  const there = await nodes.link(node.id).call('clanker/hub.chat', { chatId });
  const messages: Json[] = there.chat.messages || [];
  const project = there.place && projects ? await projectHere(nodes, projects, there.place) : null;
  const usable = Boolean(there.place && (project || !projects));
  const title = there.chat.title && there.chat.title !== 'New chat' ? there.chat.title : '';
  const chat: Json = {
    ...blank, id: chatId, createdAt: messages[0]?.at || blank.createdAt, ...(title ? { title } : {}), projectId: project?.id || null, messages: [],
    ...(there.chat.modelId ? { modelId: there.chat.modelId } : {}),
    place: {
      nodeId: node.id, label: node.label, opened: true, since: Date.now(), code: usable,
      ...(title ? { title } : {}), ...(there.chat.titleBorrowed ? { borrowedTitle: true } : {}), ...(there.place ? { cwd: there.place.dir, branch: there.place.branch } : {}),
    },
  };
  mergeMessages(chat, messages, there.running?.turnId || null);
  return { chat, missing: there.place && !usable ? there.place.name || 'its project' : '' };
}

/** Deletes chats over there. One that cannot be reached now is remembered and deleted at the next connection. */
class HubCleanup {
  nodes: any;
  file: string;
  log: { warn(...args: unknown[]): void };
  tell: (text: string) => void;
  waitMs = 500;
  removing: Map<string, Promise<void>> = new Map();

  constructor({ nodes, file, log = { warn() {} }, tell = () => {} }: { nodes: any; file: string; log?: { warn(...args: unknown[]): void }; tell?: (text: string) => void }) {
    this.tell = tell;
    this.nodes = nodes;
    this.file = file;
    this.log = log;
    nodes.on('state', (nodeId: string, state: string) => { if (state === 'online') for (const chatId of this.waiting()[nodeId] || []) void this.remove(nodeId, chatId); });
  }

  waiting(): Record<string, string[]> {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')) || {}; } catch { return {}; }
  }

  isWaiting(chatId: string): boolean { return Object.values(this.waiting()).some((ids) => ids.includes(chatId)); }

  note(nodeId: string, chatId: string, wanted: boolean): void {
    const all = this.waiting();
    const before = all[nodeId] || [];
    if (before.includes(chatId) === wanted) return;
    const next = wanted ? [...before, chatId] : before.filter((id) => id !== chatId);
    if (next.length) all[nodeId] = next; else delete all[nodeId];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(all));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  deleted(chat: Json | null | undefined): Promise<void> {
    if (!chat?.place?.nodeId || !chat.place.opened) return Promise.resolve();
    this.note(chat.place.nodeId, chat.id, true);
    return this.remove(chat.place.nodeId, chat.id);
  }

  /** It came back out of the bin before the other computer heard of it. */
  restored(chatId: string): void {
    for (const nodeId of Object.keys(this.waiting())) this.note(nodeId, chatId, false);
  }

  remove(nodeId: string, chatId: string): Promise<void> {
    const key = `${nodeId} ${chatId}`;
    let work = this.removing.get(key);
    if (!work) this.removing.set(key, work = this.removeNow(nodeId, chatId).finally(() => this.removing.delete(key)));
    return work;
  }

  async removeNow(nodeId: string, chatId: string): Promise<void> {
    if (!this.nodes.get(nodeId)) { this.note(nodeId, chatId, false); return; }
    try {
      const link = this.nodes.link(nodeId);
      for (let tries = 0; ; tries++) {
        if (!this.waiting()[nodeId]?.includes(chatId)) return;
        try {
          const { kept = [], keptIn = '' } = await link.call('clanker/hub.delete', { chatId }) || {};
          if (kept.length) this.tell(`The chat is deleted on ${this.nodes.get(nodeId)?.label || 'the other computer'}. ${kept.length === 1 ? 'One file' : `${kept.length} files`} of it that never came here (secret, very large or their own repository) ${kept.length === 1 ? 'was' : 'were'} kept there in ${keptIn}.`);
          break;
        } catch (error) {
          if (codeOf(error) === 'CHAT_UNKNOWN') break;
          if (codeOf(error) !== 'CHAT_RUNNING' || tries >= STOP_TRIES) throw error;
          if (!tries) await link.call('clanker/hub.stop', { chatId });
          await new Promise((resolve) => setTimeout(resolve, this.waitMs));
        }
      }
      this.note(nodeId, chatId, false);
    } catch (error) { this.log.warn('remote', `Chat ${chatId} is not deleted on the other computer yet: ${(error as Error).message}`); }
  }
}

module.exports = { chatsOn, elsewhereRow, elsewhereOf, chatItem, chatFrom, HubCleanup };
