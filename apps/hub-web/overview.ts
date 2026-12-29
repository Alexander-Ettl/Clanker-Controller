// The page's start screen: who needs a person, what is being worked on, what ended, and how the computer is.
import { ago, h, icon, type Child } from './dom.ts';
import { agentName, approval, mark, questions, stepTitle, type Ask, type Card, type Tool } from './view.ts';

/** What an agent does right now, as the hub sees it. */
export interface Doing { id: string; agent: string; startedAt: number; heardAt: number; steps: number; failed: number; step?: Tool | null; said?: string | null; waiting: Ask[] }
export interface Server { ok: boolean; problems: string[]; version: string; upSeconds: number; running: number; maxRunning?: number | null; freeMb?: number | null; usedMb?: number | null; memoryMb?: number; maxMemoryMb?: number }
export interface ToolState { agent: string; version?: string; signedIn?: boolean | null }
export interface PresencePeer { computer: string; device: string; platform?: string; chatId?: string; typing?: boolean; editingQueueId?: string; activeAt?: number }
export interface SyncedAttachmentMeta { name: string; size?: number; mimeType?: string; originDevice?: string }
export interface SyncedQueueTurn { id: string; text: string; promptTitle?: string; modelId?: string; pauseBefore?: boolean; priority?: boolean; attachments?: SyncedAttachmentMeta[]; updatedAt?: number; device?: string }
export interface SyncedChatQueue { chatId: string; paused: boolean; pausedAt?: number; order?: string[]; orderAt?: number; rev?: number; turns: SyncedQueueTurn[] }
export interface SyncedScheduledTask {
  id: string;
  model: string;
  modelId?: string;
  chatId?: string;
  projectId?: string;
  prompt: string;
  promptTitle?: string;
  dispatchTrigger: 'quota-reset' | 'fixed-time' | string;
  dispatchTime?: string;
  notBefore?: string;
  status: string;
  ownerComputer?: string;
  ownerDevice?: string;
  createdAt?: string;
  updatedAt?: number;
  attachments?: SyncedAttachmentMeta[];
  error?: string;
}
export interface WorkspaceSnapshot {
  rev: number;
  presenceRev: number;
  queueCounts?: Record<string, number>;
  queues?: Record<string, SyncedChatQueue>;
  draft?: { chatId: string; text: string; updatedAt?: number; device?: string } | null;
  scheduler?: { rev: number; order?: string[]; orderAt?: number; tasks: SyncedScheduledTask[] };
  presence?: PresencePeer[];
}

const QUIET = 3 * 60_000;
const ENDED = 6;

export const needsYou = (card: Card): boolean => card.state === 'waiting' || card.suggestions > 0 || Boolean(card.queueError);

export function lasted(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return 'under 1 min';
  return min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`;
}
const size = (mb: number): string => (mb >= 1024 * 1024 ? `${(mb / 1024 / 1024).toFixed(1)} TB` : mb >= 1024 ? `${(mb / 1024).toFixed(mb < 10_188 ? 1 : 0)} GB` : `${mb} MB`);

const where = (card: Card): string => [card.project, card.modelLabel || (card.agent ? agentName(card.agent) : '')].filter(Boolean).join(' · ');
const full = (card: Card): HTMLElement | null => (card.permissionMode === 'fullAccess' ? h('span', { class: 'full' }, 'Full access') : null);
const link = (card: Card): string => `#/c/${encodeURIComponent(card.id)}`;

/** One line on what the agent does: what it asks for, its running step, or else the last thing it said. */
export function doingLine(doing: Doing): { text: string; code: boolean } {
  const ask = doing.waiting[0];
  if (ask) return { text: ask.questions?.[0]?.question || `Wants to ${ask.command ? `run ${ask.command}` : ask.file ? `change ${ask.file.split(/[\\/]/).pop()}` : `use ${ask.tool || 'a tool'}`}`, code: false };
  if (doing.step) return { text: stepTitle(doing.step), code: Boolean(doing.step.command && !doing.step.title) };
  return { text: (doing.said || '').replace(/[*`#]+/g, '').replace(/\s+/g, ' ').trim() || 'Thinking', code: false };
}

function need(card: Card, doing: Doing | undefined, owner: boolean, answer: (ask: Ask, body: Record<string, unknown>) => Promise<void>): HTMLElement {
  const parts: Child[] = [];
  if (card.state === 'waiting') {
    if (doing?.said) parts.push(h('p', { class: 'said' }, doing.said));
    for (const ask of doing?.waiting || []) {
      const send = (body: Record<string, unknown>): void => {
        const all = [...box.querySelectorAll('button')];
        all.forEach((b) => { b.disabled = true; });
        void answer(ask, body).catch(() => all.forEach((b) => { b.disabled = false; }));
      };
      // Allowing something for good is decided in the chat, where one sees what led to it.
      const box: HTMLElement = ask.type === 'question_required' ? questions(ask, doing!.agent, send) : approval({ ...ask, canAlwaysAllow: false }, doing!.agent, send);
      if (!owner) box.querySelector('.row')?.replaceChildren(h('p', { class: 'note' }, 'Waiting for the owner.'));
      parts.push(box);
    }
  }
  if (card.queueError) parts.push(h('p', { class: 'problem' }, card.queueError));
  if (card.suggestions) parts.push(h('p', { class: 'note' }, card.suggestions === 1 ? 'A guest suggested a message.' : `Guests suggested ${card.suggestions} messages.`));
  return h('article', { class: 'need' }, h('a', { class: 'row-head', href: link(card) }, mark(card.agent), h('b', null, card.title), h('span', { class: 'where' }, where(card)), full(card), icon('chevron')), parts);
}

function working(card: Card, doing: Doing | undefined, now: number): HTMLElement {
  const line = doing ? doingLine(doing) : null;
  const quiet = doing ? now - doing.heardAt : 0;
  return h('a', { class: 'work', href: link(card) },
    h('span', { class: 'row-head' }, mark(card.agent), h('b', null, card.title), h('span', { class: 'where' }, where(card)), full(card), doing ? h('time', null, lasted(now - doing.startedAt)) : null),
    line ? h('span', { class: `doing${line.code ? ' mono' : ''}` }, line.text) : null,
    h('span', { class: 'facts' },
      doing?.steps ? h('span', null, `${doing.steps} ${doing.steps === 1 ? 'step' : 'steps'}`) : null,
      doing?.failed ? h('span', { class: 'bad' }, `${doing.failed} failed`) : null,
      card.queued ? h('span', null, `${card.queued} waiting to be sent`) : null,
      quiet > QUIET ? h('span', { class: 'warn' }, `No news for ${lasted(quiet)}`) : null));
}

const ENDS = { done: 'Done', failed: 'Failed', stopped: 'Stopped' };
function ended(card: Card): HTMLElement {
  return h('a', { class: 'ended', href: link(card), data: { result: card.result } }, mark(card.agent), h('b', null, card.title), h('em', null, ENDS[card.result!]), h('span', { class: 'preview' }, card.error || card.preview), h('time', null, ago(card.updatedAt)));
}

/** Changes only what is new, so that a half-typed answer and the focus in it stay. */
export function sync(box: HTMLElement, wanted: { key: string; is: string; make: () => HTMLElement }[]): void {
  const old = new Map(([...box.children] as HTMLElement[]).map((node) => [node.dataset.key, node]));
  const nodes = wanted.map(({ key, is, make }) => {
    const known = old.get(key);
    if (known?.dataset.is === is) return known;
    const node = make();
    node.dataset.key = key;
    node.dataset.is = is;
    return node;
  });
  for (const node of old.values()) if (!nodes.includes(node)) node.remove();
  nodes.forEach((node, n) => { if (box.children[n] !== node) box.insertBefore(node, box.children[n] || null); });
}

export interface SchedulerActions {
  onAdd: () => void;
  onEdit: (task: SyncedScheduledTask) => void;
  onToggleCancel: (task: SyncedScheduledTask) => void;
  onMove: (taskId: string, dir: -1 | 1) => void;
}

export interface Overview {
  cards: Card[];
  doing: Map<string, Doing>;
  now: number;
  owner: boolean;
  workspace?: WorkspaceSnapshot | null;
  schedulerActions?: SchedulerActions;
  answer: (chat: string, ask: Ask, body: Record<string, unknown>) => Promise<void>;
}

function scheduleTiming(task: SyncedScheduledTask): string {
  if (task.dispatchTrigger === 'fixed-time' && task.dispatchTime) {
    const dt = new Date(task.dispatchTime);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
  }
  return 'On quota reset';
}

function scheduledRow(task: SyncedScheduledTask, index: number, total: number, owner: boolean, actions?: SchedulerActions): HTMLElement {
  const active = task.status === 'pending' || task.status === 'interrupted';
  const cancelled = task.status === 'cancelled';
  const meta = [
    task.model ? agentName(task.model) : '',
    scheduleTiming(task),
    task.ownerDevice ? `on ${task.ownerDevice}` : '',
    task.status !== 'pending' ? task.status : '',
  ].filter(Boolean).join(' · ');
  const controls = owner && actions
    ? h('div', { class: 'sched-actions' },
      active && index > 0 ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Move up', onclick: () => actions.onMove(task.id, -1) }, icon('up')) : null,
      active && index < total - 1 ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Move down', onclick: () => actions.onMove(task.id, 1) }, icon('down')) : null,
      active ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Edit prompt', onclick: () => actions.onEdit(task) }, icon('edit')) : null,
      active || cancelled ? h('button', { type: 'button', class: 'btn quiet small', onclick: () => actions.onToggleCancel(task) }, cancelled ? 'Restore' : 'Cancel') : null)
    : null;
  return h('article', { class: `sched-card is-${task.status}` },
    h('div', { class: 'sched-main' },
      h('p', { class: 'sched-prompt' }, task.promptTitle || task.prompt),
      h('p', { class: 'sched-meta' }, icon('clock'), meta),
      task.error ? h('p', { class: 'problem' }, task.error) : null),
    controls);
}

export function drawOverviewInto(box: HTMLElement, { cards, doing, now, owner, workspace, schedulerActions, answer }: Overview): void {
  const shown = cards.filter((c) => !c.archived);
  const needs = shown.filter(needsYou);
  const works = shown.filter((c) => c.state === 'running' && !needsYou(c));
  const ends = shown.filter((c) => c.state === 'idle' && c.result && !needsYou(c)).slice(0, ENDED);
  const heading = (title: string) => ({ key: `h.${title}`, is: title, make: () => h('h2', null, title) });
  const minute = Math.floor(now / 60_000);
  const peers = (workspace?.presence || []).filter((p) => p?.device);
  const allSched = (workspace?.scheduler?.tasks || []).filter((t) => t.status !== 'done').slice(0, 20);
  const activeSched = allSched.filter((t) => t.status === 'pending' || t.status === 'interrupted');
  sync(box, [
    ...(peers.length ? [{
      key: 'ws.presence',
      is: JSON.stringify(peers),
      make: () => h('div', { class: 'ws-presence is-overview' }, peers.map((p) => {
        const action = p.editingQueueId ? 'editing queue…' : p.typing ? 'typing…' : p.chatId ? 'active' : 'online';
        return h('span', { class: `ws-pill${p.typing || p.editingQueueId ? ' is-typing' : ''}` }, h('i', { class: 'ws-dot' }), `${p.device} · ${action}`);
      })),
    }] : []),
    ...(needs.length ? [heading('Needs you'), ...needs.map((c) => {
      const at = doing.get(c.id);
      return { key: `n.${c.id}`, is: JSON.stringify([c.title, c.project, c.modelLabel, c.permissionMode, c.queueError, c.suggestions, c.state, at?.said, at?.waiting]), make: () => need(c, at, owner, (ask, body) => answer(c.id, ask, body)) };
    })] : []),
    ...(works.length ? [heading('Working'), ...works.map((c) => ({ key: `w.${c.id}`, is: JSON.stringify([c, doing.get(c.id), minute]), make: () => working(c, doing.get(c.id), now) }))] : []),
    ...(owner && (allSched.length || schedulerActions) ? [
      {
        key: 'h.Scheduled',
        is: `Scheduled.${allSched.length}`,
        make: () => h('div', { class: 'sched-head' },
          h('h2', null, `Scheduled${activeSched.length ? ` (${activeSched.length})` : ''}`),
          schedulerActions ? h('button', { type: 'button', class: 'btn quiet small', onclick: schedulerActions.onAdd }, '+ Schedule') : null),
      },
      ...(allSched.length
        ? allSched.map((task, idx) => ({
            key: `sched.${task.id}`,
            is: JSON.stringify([task, idx, allSched.length]),
            make: () => scheduledRow(task, idx, allSched.length, owner, schedulerActions),
          }))
        : [{ key: 'sched.empty', is: 'empty', make: () => h('p', { class: 'note' }, 'No scheduled prompts yet. Tap + Schedule to add one that syncs to your PC.') }]),
    ] : []),
    ...(needs.length || works.length ? [] : [{ key: 'quiet', is: 'quiet', make: () => h('p', { class: 'calm' }, 'Nothing is running.') }]),
    ...(ends.length ? [heading('Finished'), ...ends.map((c) => ({ key: `e.${c.id}`, is: JSON.stringify([c, minute]), make: () => ended(c) }))] : []),
  ]);
}

export function problemsOf(server: Server | null, tools: ToolState[]): string[] {
  return [...(server?.problems || []), ...tools.filter((t) => t.signedIn === false).map((t) => `${agentName(t.agent)} is not signed in.`)];
}

/** The figures behind the state of the computer, only those that are known. */
export function serverFacts(server: Server, running = server.running): [string, string][] {
  const facts: [string, string | null][] = [
    ['Working', server.maxRunning ? `${running} of ${server.maxRunning}` : String(running)],
    ['Memory', server.memoryMb !== undefined && server.maxMemoryMb ? `${size(server.memoryMb).replace(/ GB$/, '')} of ${size(server.maxMemoryMb)}` : null],
    ['Free disk', typeof server.freeMb === 'number' ? size(server.freeMb) : null],
    ['Up', lasted(server.upSeconds * 1000)],
  ];
  return facts.filter((f): f is [string, string] => f[1] !== null);
}

export function serverSheet(server: Server | null, tools: ToolState[] | null): Node[] {
  if (!server) return [h('p', { class: 'empty' }, 'Loading…')];
  const problems = problemsOf(server, tools || []);
  const line = (name: string, value: Child): HTMLElement => h('div', { class: 'fact' }, h('span', null, name), h('b', null, value));
  return [
    ...(problems.length ? problems.map((p) => h('p', { class: 'trouble' }, p)) : [h('p', { class: 'fine' }, 'Everything is fine.')]),
    h('section', { class: 'facts-list' }, serverFacts(server).map(([name, value]) => line(name, value)), typeof server.usedMb === 'number' ? line('Used by Clanker', size(server.usedMb)) : null, line('Clanker', server.version)),
    h('h2', null, 'Agent tools'),
    tools ? h('section', { class: 'facts-list' }, tools.length ? tools.map((t) => h('div', { class: 'fact' }, h('span', null, mark(t.agent), agentName(t.agent), t.version ? h('small', null, t.version) : null), h('b', { data: { signed: String(t.signedIn ?? 'unknown') } }, t.signedIn === true ? 'Signed in' : t.signedIn === false ? 'Not signed in' : 'Not checked'))) : h('p', { class: 'note' }, 'None was found.')) : h('p', { class: 'note' }, 'Asking the tools…'),
    tools?.some((t) => t.signedIn === false) ? h('p', { class: 'note' }, 'Sign in from the editor: Settings, Remote, this computer.') : null,
  ].filter((n): n is HTMLElement => n !== null);
}
