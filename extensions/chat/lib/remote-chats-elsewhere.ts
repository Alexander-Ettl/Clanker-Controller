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
  id: PREFIX + nodeId, label: `${count === 1 ? 'One more chat' : `${count} more chats`} on ${label}`, host: 'Started on your phone or another computer', state: '', busy: '', problem: '', nodeId, count,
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

interface Move { to: string; ids: string[] }

/** Deletes chats over there, or says that they went on elsewhere. What cannot be reached now is remembered until the next connection. */
class HubCleanup {
  nodes: any;
  file: string;
  log: { warn(...args: unknown[]): void };
  tell: (text: string) => void;
  waitMs = 500;
  /** How long until a chat over there is asked again whether its turn has ended. */
  againMs = 30_000;
  /** Puts messages that arrived over there after the chat had left into its list here. True once they are saved, 'later' while another window works in the chat, false when it is gone. */
  arrived: (chatId: string, items: Json[], label: string) => boolean | 'later';
  telling: Set<string> = new Set();
  removing: Map<string, Promise<void>> = new Map();

  constructor({ nodes, file, log = { warn() {} }, tell = () => {}, arrived = () => false }: { nodes: any; file: string; log?: { warn(...args: unknown[]): void }; tell?: (text: string) => void; arrived?: (chatId: string, items: Json[], label: string) => boolean | 'later' }) {
    this.tell = tell;
    this.arrived = arrived;
    this.nodes = nodes;
    this.file = file;
    this.log = log;
    nodes.on('state', (nodeId: string, state: string) => { if (state !== 'online') return; for (const chatId of this.waiting()[nodeId] || []) void this.remove(nodeId, chatId); for (const chatId of Object.keys(this.moves()[nodeId] || {})) void this.tellMoved(nodeId, chatId); });
  }

  get movesFile(): string { return this.file.replace(/(\.json)?$/, '-moved.json'); }

  moves(): Record<string, Record<string, Move>> {
    try { return JSON.parse(fs.readFileSync(this.movesFile, 'utf8')) || {}; } catch { return {}; }
  }

  noteMove(nodeId: string, chatId: string, move: Move | null): void {
    const all = this.moves();
    if (!move && !all[nodeId]?.[chatId]) return;
    const those = { ...all[nodeId] };
    if (move) those[chatId] = move; else delete those[chatId];
    if (Object.keys(those).length) all[nodeId] = those; else delete all[nodeId];
    this.write(this.movesFile, all);
  }

  write(file: string, value: Json): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value));
    fs.renameSync(`${file}.tmp`, file);
  }

  /** The chat left a computer that could not be reached. `ids`: its waiting messages, which came along. */
  moved(nodeId: string, chatId: string, to: string, ids: string[]): void {
    this.noteMove(nodeId, chatId, { to, ids: [...ids] });
    // The connection may be there all along; then nothing else would bring this up again.
    if (this.nodes.links?.get(nodeId)?.state === 'online') this.tellSoon(nodeId, chatId, this.waitMs);
  }

  tellSoon(nodeId: string, chatId: string, ms: number): void {
    setTimeout(() => { void this.tellMoved(nodeId, chatId); }, ms).unref?.();
  }

  /** It is there again, so nothing has to be said any more. */
  cameBack(nodeId: string, chatId: string): void { this.noteMove(nodeId, chatId, null); }

  async tellMoved(nodeId: string, chatId: string): Promise<void> {
    const move = this.moves()[nodeId]?.[chatId];
    const key = `${nodeId} ${chatId}`;
    if (!move || this.telling.has(key)) return;
    if (!this.nodes.get(nodeId)) { this.cameBack(nodeId, chatId); return; }
    this.telling.add(key);
    try {
      const link = this.nodes.link(nodeId);
      // Those came along and would run a second time. What runs there already is left to end, and nothing starts after it.
      await link.call('clanker/hub.update', { chatId, remove: move.ids, paused: true });
      const { left = [] } = await link.call('clanker/hub.update', { chatId, archived: true, movedTo: move.to }) || {};
      const more = left.filter((item: Json) => !move.ids.includes(item.id));
      const label = this.nodes.get(nodeId)?.label || 'the other computer';
      const saved = !more.length || this.arrived(chatId, more, label);
      if (saved === 'later') { this.tellSoon(nodeId, chatId, this.againMs); return; }
      if (saved) {
        if (left.length) await link.call('clanker/hub.update', { chatId, took: left.map((item: Json) => item.id) });
      } else {
        this.tell(`A chat that moved to ${move.to} had more waiting messages on ${label}. They were not sent, and are kept there: ${more.map((item: Json) => `“${String(item.text || '').slice(0, 80)}”`).join(', ')}`);
      }
      this.cameBack(nodeId, chatId);
    } catch (error) {
      if (codeOf(error) === 'CHAT_UNKNOWN') this.cameBack(nodeId, chatId);
      else if (codeOf(error) === 'CHAT_RUNNING') this.tellSoon(nodeId, chatId, this.againMs);
      else this.log.warn('remote', `The other computer does not know yet that chat ${chatId} moved: ${(error as Error).message}`);
    } finally { this.telling.delete(key); }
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
    this.write(this.file, all);
  }

  deleted(chat: Json | null | undefined): Promise<void> {
    if (!chat?.place?.nodeId || !chat.place.opened) return Promise.resolve();
    this.cameBack(chat.place.nodeId, chat.id);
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
