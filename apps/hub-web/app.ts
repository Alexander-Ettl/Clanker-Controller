// The hub's page for a phone or any browser. Everything shown comes from the hub, and every tap is a request to it.
import { ago, h, icon, newId } from './dom.ts';
import { doingLine, drawOverviewInto, needsYou, problemsOf, serverFacts, serverSheet, type Doing, type Server, type SyncedQueueTurn, type SyncedScheduledTask, type ToolState, type WorkspaceSnapshot } from './overview.ts';
import { agentName, approval, button, cardView, diff, iconButton, mark, messageView, questions, type Ask, type Card, type Chat, type Folds, type Message, type Tool } from './view.ts';

interface Me { device: { id: string; name: string; role: 'owner' | 'viewer' | 'guest' }; host: string; version: string }
interface Choice { agent: string; model?: string; modelId?: string; modelLabel?: string; effort?: string }
interface Start { projects: { project: string; name: string; updatedAt: number }[]; tools: { agent: string; signedIn?: boolean; models: string[] }[]; used: Choice[] }
interface Live { turnId: string; agent: string; fresh?: boolean; text?: string; append?: string; tools?: [number, Tool][]; thought?: string | null; waiting?: Ask[]; error?: string | null }
interface Outgoing { id: string; text: string; files: string[]; names: string[]; failed: string; waiting?: boolean }

class Failure extends Error {
  code: string;
  constructor(code: string, text: string) { super(text); this.code = code; }
}

const app = document.getElementById('app') as HTMLElement;
/** What this browser keeps. It belongs to one pairing: the next person on the same phone finds nothing of it. */
const store = {
  key: (key: string): string => `clanker.${me?.device.id || ''}.${key}`,
  get(key: string): string { try { return localStorage.getItem(store.key(key)) || ''; } catch { return ''; } },
  set(key: string, value: string): void { try { if (value) localStorage.setItem(store.key(key), value); else localStorage.removeItem(store.key(key)); } catch { /* private window */ } },
  forget(): void { try { for (const key of Object.keys(localStorage)) if (key.startsWith('clanker.')) localStorage.removeItem(key); } catch { /* private window */ } },
};

let me: Me | null = null;
let cards: Card[] | null = null;
let chat: Chat | null = null;
let chatId = '';
let missing = false;
let live: Live | null = null;
let liveMessage: Message | null = null;
let waiting: Ask[] = [];
let showOld = false;
let doing = new Map<string, Doing>();
/** How far the hub's clock is ahead of this device's. */
let ahead = 0;
let server: Server | null = null;
let tools: ToolState[] | null = null;
let overview: { facts: HTMLElement; body: HTMLElement } | null = null;
let workspace: WorkspaceSnapshot | null = null;
let editingQueueTurnId = '';
let lastLocalDraftAt = 0;
let draftSyncTimer = 0;
let presenceIdleTimer = 0;
let source: EventSource | null = null;
let heard = 0;
let offline = false;
const folds: Folds = new Set();
const outgoing = new Map<string, Outgoing[]>();
const inFlight = new Set<string>();
const attached = new Map<string, { path: string; name: string }[]>();

function saveOutbox(): void {
  const rows: Array<{ chatId: string; id: string; text: string; files: string[]; names: string[] }> = [];
  for (const [cid, list] of outgoing) {
    for (const o of list) {
      rows.push({ chatId: cid, id: o.id, text: o.text, files: o.files, names: o.names });
      if (rows.length >= 50) break;
    }
    if (rows.length >= 50) break;
  }
  store.set('outbox', rows.length ? JSON.stringify(rows) : '');
}

function loadOutbox(): void {
  outgoing.clear();
  const raw = store.get('outbox');
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Array<{ chatId?: string; id?: string; text?: string; files?: string[]; names?: string[] }>;
    if (!Array.isArray(parsed)) return;
    for (const row of parsed) {
      if (!row?.chatId || !row?.id || typeof row.text !== 'string') continue;
      const list = outgoing.get(row.chatId) || [];
      list.push({
        id: row.id,
        text: row.text,
        files: Array.isArray(row.files) ? row.files : [],
        names: Array.isArray(row.names) ? row.names : [],
        failed: '',
        waiting: true,
      });
      outgoing.set(row.chatId, list);
    }
  } catch { /* ignore corrupted outbox */ }
}

function drainOutbox(): void {
  if (offline || navigator.onLine === false) return;
  for (const [cid, list] of [...outgoing]) {
    for (const item of [...list]) {
      if (!item.failed && !inFlight.has(item.id)) {
        void dispatch(cid, item);
      }
    }
  }
}
/** Suggestions the owner is rewriting, by their id. */
const edits = new Map<string, string>();

async function call<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? { headers: { 'X-Clanker': '1' } } : {
      method: 'POST', headers: { 'X-Clanker': '1', ...(body instanceof Blob ? {} : { 'Content-Type': 'application/json' }) }, body: body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch { throw new Failure('OFFLINE', 'The hub cannot be reached right now.'); }
  const data = await res.json().catch(() => ({})) as { error?: { code: string; text: string } };
  if (res.ok) return data as T;
  if (res.status === 401 && path !== 'pair') signedOut();
  throw new Failure(data.error?.code || 'ERROR', data.error?.text || 'That did not work.');
}

/** A container without a name of its own has a number for one. */
const named = (who: Me): Me => ({ ...who, host: /^[0-9a-f]{12}$/.test(who.host || '') ? 'Server' : who.host });

let toastTimer = 0;
function toast(text: string): void {
  document.querySelector('.toast')?.remove();
  document.body.append(h('div', { class: 'toast', role: 'status' }, text));
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => document.querySelector('.toast')?.remove(), 5000);
}
const say = (error: unknown): void => toast((error as Error).message);

// --- Pairing ---------------------------------------------------------------------------------------

function deviceName(): string {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet') : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux PC' : 'Browser';
  return kind;
}

/** Nothing of whoever used this browser before stays. */
function clearAll(): void {
  source?.close();
  source = null;
  store.forget();
  attached.clear(); edits.clear(); outgoing.clear(); inFlight.clear();
  doing.clear(); server = null; tools = null; overview = null; workspace = null; editingQueueTurnId = '';
  me = null; cards = null; chat = null; live = null; liveMessage = null; waiting = [];
}

function signedOut(): void {
  clearAll();
  drawPairing('');
}

function drawPairing(code: string, problem = ''): void {
  document.title = 'Clanker';
  const noPwMgr = { bwignore: 'true', '1pIgnore': 'true', lpignore: 'true', formType: 'other' };
  const codeField = h('input', { type: 'text', value: code, autocomplete: 'off', autocorrect: 'off', autocapitalize: 'characters', spellcheck: false, placeholder: 'XXXXX-XXXXX', required: true, data: noPwMgr });
  const nameField = h('input', { type: 'text', value: deviceName(), maxLength: 40, autocomplete: 'off', autocorrect: 'off', spellcheck: false, data: noPwMgr });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, 'Connect');
  const note = h('p', { class: 'problem', role: 'alert' }, problem);
  const form = h('form', { class: 'pair', autocomplete: 'off', onsubmit: async (event: Event) => {
    event.preventDefault();
    submit.disabled = true;
    note.textContent = '';
    try {
      const next = await call<Me>('pair', { code: codeField.value, name: nameField.value });
      clearAll();
      me = named(next);
      history.replaceState(null, '', '#/');
      begin();
    } catch (error) { note.textContent = (error as Error).message; submit.disabled = false; }
  } },
  h('img', { src: '/icon.svg', alt: '', width: 56, height: 44 }),
  h('h1', null, 'Connect this device'),
  h('p', null, 'In the editor, open Clanker’s Settings, go to Remote, and choose “Add a phone or browser” under this computer. Scan the code there or type it here.'),
  h('label', null, 'Code', codeField), h('label', null, 'Name of this device', nameField), note, submit);
  app.replaceChildren(form);
  if (!code) codeField.focus();
}

/** Auto-pairs when opened via the 1-click "Open in browser" button (`#pair=CODE&auto=1`). */
async function autoPair(code: string): Promise<void> {
  document.title = 'Clanker';
  app.replaceChildren(h('div', { class: 'pair' },
    h('img', { src: '/icon.svg', alt: '', width: 56, height: 44 }),
    h('h1', null, 'Connecting…'),
    h('p', null, 'Pairing this browser with Clanker Hub.')));
  try {
    // If this browser is already paired, go straight in without adding a duplicate device.
    const check = await fetch('/api/me', { headers: { 'X-Clanker': '1' } }).catch(() => null);
    if (check?.ok) {
      const existing = await check.json().catch(() => null) as Me | null;
      if (existing?.device) {
        me = named(existing);
        history.replaceState(null, '', '#/');
        begin();
        return;
      }
    }
    const next = await call<Me>('pair', { code, name: deviceName() });
    clearAll();
    me = named(next);
    history.replaceState(null, '', '#/');
    begin();
  } catch (error) {
    drawPairing(code, (error as Error).message);
  }
}

// --- The event stream --------------------------------------------------------------------------------

function connect(): void {
  source?.close();
  const at = source = new EventSource(`/api/events${chatId ? `?chat=${encodeURIComponent(chatId)}` : ''}`);
  const on = <T>(name: string, use: (data: T) => void): void => at.addEventListener(name, (event) => {
    if (source !== at) return;
    heard = Date.now();
    setOffline(false);
    use(JSON.parse((event as MessageEvent<string>).data) as T);
  });
  on<{ chats: Card[] }>('chats', (data) => { cards = data.chats; drawList(); drawHead(); drawOverview(); });
  on<{ at: number; chats: Doing[] }>('now', (data) => { ahead = data.at - Date.now(); doing = new Map(data.chats.map((d) => [d.id, d])); drawList(); drawOverview(); drawState(); });
  on<Chat>('chat', (data) => { chat = data; missing = false; live = null; liveMessage = null; if (!data.running) waiting = []; settleOutgoing(); drawChat(); });
  on<WorkspaceSnapshot>('workspace', applyWorkspace);
  on<Live>('live', applyLive);
  on<{ chatId: string }>('gone', () => { chat = null; missing = true; drawChat(); });
  on('signedout', signedOut);
  at.onopen = () => { heard = Date.now(); setOffline(false); drainOutbox(); };
  at.onerror = () => {
    if (source !== at) return;
    window.setTimeout(() => { if (source === at && at.readyState !== EventSource.OPEN) setOffline(true); }, 2500);
    // The browser gives up after an answer that is not a stream, such as "not paired" or a restarting proxy.
    if (at.readyState === EventSource.CLOSED) window.setTimeout(() => { if (source === at) { call<Me>('me').then(connect, () => { if (me && source === at) connect(); }); } }, 3000);
  };
}

/** Phones cut connections of pages in the background without saying so. */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && me) {
    if (source?.readyState !== EventSource.OPEN || Date.now() - heard > 45_000) connect();
    drainOutbox();
  }
});
window.addEventListener('online', () => { if (me) { setOffline(false); connect(); drainOutbox(); } });
window.addEventListener('offline', () => { setOffline(true); });

function setOffline(now: boolean): void {
  if (offline === now) return;
  offline = now;
  document.documentElement.toggleAttribute('data-offline', now);
}

function pushPresence(typing = false, editingId = editingQueueTurnId): void {
  if (!isOwner() || offline) return;
  const platform = /iPhone|iPad/.test(navigator.userAgent) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'web';
  void call('workspace/presence', {
    platform,
    chatId: chatId || '',
    typing: Boolean(typing && chatId),
    ...(editingId ? { editingQueueId: editingId } : {}),
  }).catch(() => {});
}

function scheduleDraftSync(id: string, text: string, immediate = false): void {
  if (!isOwner()) return;
  clearTimeout(draftSyncTimer);
  const sendNow = (): void => {
    draftSyncTimer = 0;
    if (!isOwner() || offline) return;
    void call('workspace/draft', { chatId: id, text, updatedAt: Date.now() }).catch(() => {});
  };
  if (immediate) sendNow();
  else draftSyncTimer = window.setTimeout(sendNow, 400);
}

function applyWorkspace(next: WorkspaceSnapshot): void {
  workspace = next;
  if (page && chatId && next.draft && next.draft.chatId === chatId && page.field && Date.now() - lastLocalDraftAt > 1500) {
    if (page.field.value !== next.draft.text) {
      page.field.value = next.draft.text;
      store.set(`draft.${chatId}`, next.draft.text);
      page.field.style.height = 'auto';
      page.field.style.height = `${Math.min(page.field.scrollHeight, 180)}px`;
      if (page.send) page.send.disabled = !page.field.value.trim() && !(attached.get(chatId) || []).length;
    }
  }
  drawOverview();
  if (page && chatId) {
    drawPresence();
    drawExtra();
  }
}

async function mutateQueue(id: string, body: Record<string, unknown>): Promise<void> {
  try {
    await call('workspace/queue', { chatId: id, ...body });
  } catch (error) { say(error); }
}

async function mutateScheduler(body: Record<string, unknown>): Promise<void> {
  try {
    await call('workspace/scheduler', body);
  } catch (error) { say(error); }
}

function openScheduleSheet(existing?: SyncedScheduledTask): void {
  const promptField = h('textarea', { rows: 4, placeholder: 'Prompt to run later…', value: existing?.prompt || '', 'aria-label': 'Scheduled prompt' });
  const modelSel = h('select', null,
    h('option', { value: 'auto' }, 'Auto'),
    h('option', { value: 'claude' }, 'Claude'),
    h('option', { value: 'codex' }, 'Codex'),
    h('option', { value: 'gemini' }, 'Gemini'));
  modelSel.value = existing?.model || 'auto';
  const triggerSel = h('select', null,
    h('option', { value: 'quota-reset' }, 'On quota reset'),
    h('option', { value: 'fixed-time' }, 'At a specific time'));
  triggerSel.value = existing?.dispatchTrigger === 'fixed-time' ? 'fixed-time' : 'quota-reset';
  const defaultLocal = (() => {
    const d = existing?.dispatchTime ? new Date(existing.dispatchTime) : new Date(Date.now() + 60 * 60_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  })();
  const timeInput = h('input', { type: 'datetime-local', value: defaultLocal });
  const timeWrap = h('label', null, 'When', timeInput);
  const syncTrigger = (): void => { timeWrap.hidden = triggerSel.value !== 'fixed-time'; };
  triggerSel.addEventListener('change', syncTrigger);
  syncTrigger();
  const submitBtn = button(existing ? 'Save changes' : 'Schedule', () => {
    const text = promptField.value.trim();
    if (!text) return;
    const now = Date.now();
    const isFixed = triggerSel.value === 'fixed-time';
    const dispatchTime = isFixed ? new Date(timeInput.value).toISOString() : undefined;
    if (isFixed && (!dispatchTime || Number.isNaN(Date.parse(dispatchTime)))) { toast('Pick a valid date and time.'); return; }
    const taskId = existing?.id || `sched_${now}_${newId().slice(0, 8)}`;
    const task = {
      ...(existing || {}),
      id: taskId,
      model: modelSel.value,
      prompt: text,
      dispatchTrigger: triggerSel.value,
      ...(isFixed ? { dispatchTime } : {}),
      status: existing?.status || 'pending',
      createdAt: existing?.createdAt || new Date(now).toISOString(),
      updatedAt: now,
    };
    closeSheet();
    void mutateScheduler({ tasks: [task] });
  }, 'primary');
  sheet(existing ? 'Edit scheduled prompt' : 'Schedule prompt', () => [
    h('label', null, 'Prompt', promptField),
    h('label', null, 'Model', modelSel),
    h('label', null, 'Trigger', triggerSel),
    timeWrap,
    h('div', { class: 'row' }, button('Cancel', () => closeSheet()), submitBtn),
  ]);
  promptField.focus();
}

function moveScheduledTask(taskId: string, dir: -1 | 1): void {
  const list = (workspace?.scheduler?.tasks || []).filter((t) => t.status === 'pending' || t.status === 'interrupted');
  const ids = list.map((t) => t.id);
  const idx = ids.indexOf(taskId);
  const next = idx + dir;
  if (idx < 0 || next < 0 || next >= ids.length) return;
  [ids[idx], ids[next]] = [ids[next], ids[idx]];
  void mutateScheduler({ order: ids, orderAt: Date.now() });
}

function toggleCancelScheduled(task: SyncedScheduledTask): void {
  const now = Date.now();
  const nextStatus = task.status === 'cancelled' ? 'pending' : 'cancelled';
  void mutateScheduler({
    tasks: [{ ...task, status: nextStatus, updatedAt: now }],
  });
}

function applyLive(news: Live): void {
  if (!chat) return;
  const current = chat.messages.find((m) => m.id === news.turnId);
  if (!current) return;
  if (news.fresh || !live || !liveMessage) {
    live = news;
    liveMessage = { ...current, inProgress: true, text: '', tools: [] };
  }
  if (news.text !== undefined) liveMessage.text = news.text;
  if (news.append !== undefined) liveMessage.text += news.append;
  for (const [at, tool] of news.tools || []) (liveMessage.tools ||= [])[at] = tool;
  if (news.thought !== undefined) liveMessage.thought = news.thought || '';
  if (news.error !== undefined) liveMessage.error = news.error || undefined;
  if (news.waiting !== undefined) { waiting = news.waiting; drawAsks(); }
  requestLive();
}

let liveFrame = 0;
function requestLive(): void {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    if (!liveMessage || !page) return;
    // A thought is of interest only until the answer starts.
    const shown = liveMessage.text || liveMessage.tools?.length ? { ...liveMessage, thought: '' } : liveMessage;
    keepBottom(() => place(page!.messages, liveMessage!.id, messageView(shown, folds, me?.device.name || '')));
  });
}

// --- List ----------------------------------------------------------------------------------------------

const isOwner = (): boolean => me?.device.role === 'owner';
let listBox: HTMLElement | null = null;
let drawnList = '';

function openScheduledListSheet(): void {
  const listWrap = h('div', { class: 'sched-sheet-list' });
  const render = (): void => {
    const all = (workspace?.scheduler?.tasks || []).filter((t) => t.status !== 'done').slice(0, 20);
    if (!all.length) {
      listWrap.replaceChildren(h('p', { class: 'note' }, 'No scheduled prompts yet. Tap + Schedule to add one that syncs to your PC.'));
      return;
    }
    listWrap.replaceChildren(...all.map((task, idx) => {
      const active = task.status === 'pending' || task.status === 'interrupted';
      const cancelled = task.status === 'cancelled';
      const when = task.dispatchTrigger === 'fixed-time' && task.dispatchTime
        ? new Date(task.dispatchTime).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
        : 'On quota reset';
      const meta = [task.model ? agentName(task.model) : '', when, task.ownerDevice ? `on ${task.ownerDevice}` : '', task.status !== 'pending' ? task.status : ''].filter(Boolean).join(' · ');
      return h('article', { class: `sched-card is-${task.status}` },
        h('div', { class: 'sched-main' },
          h('p', { class: 'sched-prompt' }, task.promptTitle || task.prompt),
          h('p', { class: 'sched-meta' }, icon('clock'), meta)),
        h('div', { class: 'sched-actions' },
          active && idx > 0 ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Move up', onclick: () => { moveScheduledTask(task.id, -1); } }, icon('up')) : null,
          active && idx < all.length - 1 ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Move down', onclick: () => { moveScheduledTask(task.id, 1); } }, icon('down')) : null,
          active ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Edit prompt', onclick: () => openScheduleSheet(task) }, icon('edit')) : null,
          active || cancelled ? h('button', { type: 'button', class: 'btn quiet small', onclick: () => toggleCancelScheduled(task) }, cancelled ? 'Restore' : 'Cancel') : null));
    }));
  };
  render();
  sheet('Scheduled prompts', () => [
    h('div', { class: 'row' }, button('+ Schedule', () => openScheduleSheet(), 'primary')),
    listWrap,
  ]);
}

function drawFrame(): void {
  listBox = h('div', { class: 'cards' });
  drawnList = '';
  const list = h('section', { class: 'list' },
    h('header', { class: 'bar' },
      h('h1', null, me?.device.role === 'guest' ? 'Shared chats' : h('a', { href: '#/' }, me?.host || 'Overview')),
      isOwner() ? iconButton('clock', 'Scheduled prompts', openScheduledListSheet) : null,
      iconButton('more', 'This device', deviceMenu),
      isOwner() ? iconButton('plus', 'New chat', () => { location.hash = '#/new'; }, 'primary') : null),
    me?.device.role === 'guest' ? null : h('div', { class: 'phone-state' }, stateButton()), listBox);
  app.replaceChildren(list, h('main', { class: 'main' }), h('div', { class: 'offline', role: 'status' }, 'Reconnecting…'));
  page = null;
}

function drawList(): void {
  if (!listBox) return;
  const now = JSON.stringify([cards, chatId, showOld, [...doing.values()].map((d) => [d.id, doingLine(d)]), Math.floor(Date.now() / 60_000)]);
  if (now === drawnList) return;
  drawnList = now;
  if (!cards) { listBox.replaceChildren(h('p', { class: 'empty' }, 'Loading…')); return; }
  const shown = cards.filter((c) => !c.archived);
  const old = cards.filter((c) => c.archived);
  // Only known while no chat is open: the hub sends it to the start screen.
  const line = (c: Card): { text: string; code: boolean } | undefined => { const at = chatId ? undefined : doing.get(c.id); return at && c.state !== 'idle' ? doingLine(at) : undefined; };
  const mine = (c: Card): boolean => (isOwner() ? needsYou(c) : c.state === 'waiting');
  const group = (title: string, some: Card[]): Node[] => (some.length ? [h('h2', null, title), ...some.map((c) => cardView(c, c.id === chatId, line(c)))] : []);
  listBox.replaceChildren(
    ...group('Needs you', shown.filter(mine)),
    ...group('Working', shown.filter((c) => c.state === 'running' && !mine(c))),
    ...group('Recent', shown.filter((c) => c.state === 'idle' && !mine(c))),
    ...(old.length ? [button(showOld ? 'Hide archived' : `Archived (${old.length})`, () => { showOld = !showOld; drawList(); }, 'quiet')] : []),
    ...(showOld ? old.map((c) => cardView(c, c.id === chatId)) : []),
    ...(cards.length ? [] : [h('p', { class: 'empty' }, isOwner() ? 'No chats on this computer yet. Start one with +, or move a chat here in the editor.' : 'Nothing has been shared with you yet.')]));
}

// --- Start screen ----------------------------------------------------------------------------------------

/** How the computer is, in a few words; a click says more. */
function stateButton(): HTMLButtonElement {
  return h('button', { type: 'button', class: 'server-state', hidden: true, onclick: openServer });
}

function drawState(): void {
  const problems = problemsOf(server, tools || []);
  for (const node of document.querySelectorAll<HTMLButtonElement>('.server-state')) {
    node.hidden = !server;
    node.dataset.ok = String(!problems.length);
    node.replaceChildren(h('i', { class: 'dot' }), !problems.length ? 'Server is fine' : problems.length === 1 ? problems[0] : `${problems.length} things need a look`, icon('chevron'));
  }
  if (overview && server) overview.facts.replaceChildren(...serverFacts(server, doing.size).map(([name, value]) => h('span', null, `${name} `, h('b', null, value))));
}

async function loadServer(): Promise<void> {
  if (!me || me.device.role === 'guest') return;
  try { server = await call<Server>('server'); drawState(); } catch { /* the page says when the hub is away */ }
}
/** Asks every tool on that computer, which takes a moment, so only at the start and when somebody looks. */
async function loadTools(): Promise<void> {
  if (!me || me.device.role === 'guest') return;
  try { tools = (await call<{ tools: ToolState[] }>('tools')).tools; drawState(); } catch { /* as above */ }
}

function openServer(): void {
  const body = h('div', { class: 'server' }, serverSheet(server, tools));
  sheet(me?.host || 'Server', () => [body]);
  const again = (): void => body.replaceChildren(...serverSheet(server, tools));
  void loadServer().then(again);
  void loadTools().then(again);
}

function openOverview(): void {
  const main = app.querySelector<HTMLElement>('.main');
  if (!main) return;
  if (me?.device.role === 'guest') { main.replaceChildren(h('p', { class: 'empty' }, 'Choose a chat.')); return; }
  const facts = h('p', { class: 'server-facts' });
  const body = h('div', { class: 'overview' }, h('p', { class: 'empty' }, 'Loading…'));
  main.replaceChildren(h('header', { class: 'bar' }, h('div', { class: 'title' }, h('h1', null, 'Overview')), facts, stateButton()), h('div', { class: 'scroll' }, body));
  overview = { facts, body };
  drawState();
  drawOverview();
  void loadServer();
}

function drawOverview(): void {
  if (!overview || !cards) return;
  drawOverviewInto(overview.body, {
    cards,
    doing,
    now: Date.now() + ahead,
    owner: isOwner(),
    workspace,
    schedulerActions: isOwner() ? {
      onAdd: () => openScheduleSheet(),
      onEdit: (task) => openScheduleSheet(task),
      onToggleCancel: toggleCancelScheduled,
      onMove: moveScheduledTask,
    } : undefined,
    answer: async (id, ask, body) => {
      try { await call(`chats/${id}/${ask.type === 'question_required' ? 'answer' : 'approve'}`, body); } catch (error) { say(error); throw error; }
    },
  });
}

function deviceMenu(): void {
  sheet('This device', () => [
    h('p', null, `${me?.device.name} · ${{ owner: 'can do everything', viewer: 'can read', guest: 'can read and suggest' }[me?.device.role || 'viewer']}`),
    h('p', { class: 'note' }, `Clanker ${me?.version}`),
    h('div', { class: 'row' }, button('Disconnect this device', async () => {
      try { await call('signout', {}); } catch (error) { say(error); return; }
      closeSheet();
      signedOut();
    }, 'danger'))]);
}

// --- Sheets --------------------------------------------------------------------------------------------

let closeSheet = (): void => {};
function sheet(title: string, body: () => Node[]): void {
  closeSheet();
  const before = document.activeElement as HTMLElement | null;
  const box = h('dialog', { class: 'sheet' }, h('header', { class: 'bar' }, h('h1', null, title), iconButton('close', 'Close', () => closeSheet())), h('div', { class: 'sheet-body' }, body()));
  closeSheet = () => { closeSheet = () => {}; box.close(); box.remove(); before?.focus?.(); };
  box.addEventListener('cancel', (event) => { event.preventDefault(); closeSheet(); });
  box.addEventListener('click', (event) => { if (event.target === box) closeSheet(); });
  document.body.append(box);
  box.showModal();
}

// --- One chat --------------------------------------------------------------------------------------------

interface Page { id: string; head: HTMLElement; scroll: HTMLElement; messages: HTMLElement; asks: HTMLElement; extra: HTMLElement; presence: HTMLElement; field: HTMLTextAreaElement | null; send: HTMLButtonElement | null; stop: HTMLButtonElement | null; files: HTMLElement; jump: HTMLButtonElement }
let page: Page | null = null;
const drawn = new WeakMap<Element, string>();

/** Puts a node into a list under its id; the old one is only replaced when it changed. */
function place(box: HTMLElement, id: string, node: HTMLElement): void {
  node.dataset.id = id;
  const old = box.querySelector(`:scope > [data-id="${CSS.escape(id)}"]`);
  if (old) old.replaceWith(node); else box.append(node);
}

function keepBottom(change: () => void): void {
  if (!page) return;
  const { scroll } = page;
  const near = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
  change();
  if (near) scroll.scrollTop = scroll.scrollHeight;
  page.jump.hidden = near;
}

function composer(id: string): { box: HTMLElement; field: HTMLTextAreaElement | null; send: HTMLButtonElement | null; stop: HTMLButtonElement | null; files: HTMLElement } {
  const files = h('div', { class: 'files' });
  if (me?.device.role === 'viewer') return { box: h('p', { class: 'note readonly' }, 'This device can only read.'), field: null, send: null, stop: null, files };
  const guest = me?.device.role === 'guest';
  const field = h('textarea', {
    rows: 1,
    placeholder: guest ? 'Suggest a message to the owner' : 'Message',
    'aria-label': guest ? 'Suggestion' : 'Message',
    value: store.get(`draft.${id}`) || (workspace?.draft?.chatId === id ? workspace.draft.text : ''),
    oninput: () => {
      lastLocalDraftAt = Date.now();
      store.set(`draft.${id}`, field.value);
      scheduleDraftSync(id, field.value);
      pushPresence(true);
      clearTimeout(presenceIdleTimer);
      presenceIdleTimer = window.setTimeout(() => pushPresence(false), 3000);
      size();
      check();
    },
  });
  const size = (): void => { field.style.height = 'auto'; field.style.height = `${Math.min(field.scrollHeight, 180)}px`; };
  const send = iconButton('send', guest ? 'Send suggestion' : 'Send', () => (guest ? suggest() : submit()), 'primary send');
  const stop = iconButton('stop', 'Stop', () => { call(`chats/${id}/stop`, {}).catch(say); }, 'stop');
  const check = (): void => { send.disabled = !field.value.trim() && !(attached.get(id) || []).length; };
  const clear = (): void => { field.value = ''; store.set(`draft.${id}`, ''); scheduleDraftSync(id, '', true); pushPresence(false); size(); check(); };
  const submit = (): void => {
    const some = attached.get(id) || [];
    const text = field.value.trim();
    if (!text && !some.length) return;
    attached.delete(id);
    clear();
    drawFiles();
    dispatch(id, { id: newId(), text: text || 'Look at the attached file.', files: some.map((f) => f.path), names: some.map((f) => f.name), failed: '' });
  };
  const suggest = async (): Promise<void> => {
    const text = field.value.trim();
    if (!text) return;
    send.disabled = true;
    try { await call(`chats/${id}/suggest`, { text }); if (field.value.trim() === text) clear(); else check(); toast('Sent to the owner. It goes out when they accept it.'); } catch (error) { say(error); check(); }
  };
  const drawFiles = (): void => {
    files.replaceChildren(...(attached.get(id) || []).map((f) => h('button', { type: 'button', class: 'chip', 'aria-label': `Remove ${f.name}`, onclick: () => { attached.set(id, (attached.get(id) || []).filter((x) => x !== f)); drawFiles(); check(); } }, icon('clip'), f.name, icon('close'))));
  };
  const pick = h('input', { type: 'file', multiple: true, hidden: true, onchange: async () => {
    const chosen = [...(pick.files || [])];
    pick.value = '';
    for (const file of chosen) {
      if (file.size > 25 * 1024 * 1024) { toast(`${file.name} is larger than 25 MB.`); continue; }
      const wait = h('span', { class: 'chip busy' }, file.name);
      files.append(wait);
      try {
        const { path } = await call<{ path: string }>(`chats/${id}/files?name=${encodeURIComponent(file.name)}`, file);
        attached.set(id, [...(attached.get(id) || []), { path, name: file.name }]);
      } catch (error) { say(error); }
      wait.remove();
      drawFiles();
      check();
    }
  } });
  // On a keyboard Enter sends; on a phone it makes a new line, like in every messenger.
  field.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(hover: hover)').matches) { event.preventDefault(); send.click(); } });
  drawFiles();
  check();
  requestAnimationFrame(size);
  return { box: h('div', { class: 'composer' }, files, h('div', { class: 'line' }, guest ? null : iconButton('clip', 'Attach a file', () => pick.click()), pick, field, guest ? null : stop, send)), field, send, stop: guest ? null : stop, files };
}

function openPage(id: string): void {
  const main = app.querySelector<HTMLElement>('.main');
  if (!main) return;
  const head = h('header', { class: 'bar' });
  const messages = h('div', { class: 'messages' });
  const extra = h('div', { class: 'extra' });
  const asks = h('div', { class: 'asks' });
  const presence = h('div', { class: 'ws-presence', hidden: true });
  const jump = iconButton('down', 'Go to the newest message', () => { scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' }); }, 'jump');
  jump.hidden = true;
  const scroll = h('div', { class: 'scroll', onscroll: () => { jump.hidden = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90; } }, messages, extra);
  const { box, field, send, stop, files } = composer(id);
  main.replaceChildren(head, scroll, h('footer', null, jump, asks, presence, box));
  page = { id, head, scroll, messages, asks, extra, presence, field, send, stop, files, jump };
  drawPresence();
}

function drawPresence(): void {
  if (!page) return;
  const here = (workspace?.presence || []).filter((p) => p?.chatId === page!.id && p.device);
  page.presence.hidden = !here.length;
  if (!here.length) { page.presence.replaceChildren(); return; }
  page.presence.replaceChildren(...here.slice(0, 4).map((p) => {
    const action = p.editingQueueId ? 'editing queue…' : p.typing ? 'typing…' : 'viewing';
    return h('span', { class: `ws-pill${p.typing || p.editingQueueId ? ' is-typing' : ''}` }, h('i', { class: 'ws-dot' }), `${p.device} · ${action}`);
  }));
}

function drawHead(): void {
  if (!page) return;
  const card = cards?.find((c) => c.id === chatId);
  const title = chat?.title || card?.title || 'Chat';
  document.title = title;
  const running = Boolean(chat?.running);
  // Given in the editor, and it goes on counting for what is sent from here.
  const sub = [chat?.permissionMode === 'fullAccess' ? 'Full access' : '', chat?.project, chat?.modelLabel || (chat?.agent ? agentName(chat.agent) : '')].filter(Boolean).join(' · ');
  const now = JSON.stringify([title, sub, running, chat?.hasCode, Boolean(chat)]);
  if (page.stop) page.stop.hidden = !running;
  if (drawn.get(page.head) === now) return;
  drawn.set(page.head, now);
  page.head.replaceChildren(iconButton('back', 'All chats', () => { location.hash = '#/'; }, 'back'),
    h('div', { class: 'title' }, h('h1', null, title), sub ? h('p', null, mark(chat?.agent), sub) : null),
    ...(chat?.hasCode ? [iconButton('code', 'Changed files', changes)] : []),
    ...(chat && isOwner() ? [iconButton('more', 'More', chatMenu)] : []));
}

function drawChat(): void {
  if (!chatId || !page) return;
  drawHead();
  if (!chat) {
    page.messages.replaceChildren(h('p', { class: 'empty' }, missing ? 'This chat is not on this computer, or it is not shared with you.' : 'Loading…'));
    page.asks.replaceChildren();
    page.extra.replaceChildren();
    return;
  }
  const { messages, total, running } = chat;
  const first = drawn.get(page.messages) !== chat.id;
  drawn.set(page.messages, chat.id);
  keepBottom(() => {
    const box = page!.messages;
    box.querySelector(':scope > .empty')?.remove();
    const wanted = new Set(messages.map((m) => m.id));
    for (const node of [...box.children] as HTMLElement[]) if (!wanted.has(node.dataset.id || '')) node.remove();
    messages.forEach((message, n) => {
      const text = JSON.stringify(message);
      let node = box.querySelector<HTMLElement>(`:scope > [data-id="${CSS.escape(message.id)}"]`);
      const isLive = message.id === running?.turnId;
      if (!node || (drawn.get(node) !== text && !(isLive && node.classList.contains('live')))) {
        const next = messageView(message, folds, me?.device.name || '');
        next.dataset.id = message.id;
        drawn.set(next, text);
        node?.remove();
        node = next;
      }
      if (box.children[n] !== node) box.insertBefore(node, box.children[n] || null);
    });
    if (total > messages.length) box.prepend(h('div', { class: 'older' }, button(`Show earlier messages (${total - messages.length})`, older, 'quiet')));
    drawExtra();
  });
  if (first) { page.scroll.scrollTop = page.scroll.scrollHeight; page.jump.hidden = true; }
  drawAsks();
}

async function older(): Promise<void> {
  if (!chat || !page) return;
  const id = chat.id;
  try {
    const all = await call<Chat>(`chats/${id}?last=100000`);
    if (chat?.id !== id || !page) return;
    const { scroll } = page;
    const from = scroll.scrollHeight - scroll.scrollTop;
    chat = { ...all, messages: all.messages };
    drawChat();
    scroll.scrollTop = scroll.scrollHeight - from;
  } catch (error) { say(error); }
}

function drawExtra(): void {
  if (!page) return;
  const id = chat?.id || chatId;
  if (!id) return;
  const syncedQueue = workspace?.queues?.[id];
  const hubQueue = chat?.queue || [];
  const queueItems: SyncedQueueTurn[] = syncedQueue?.turns?.length
    ? syncedQueue.turns
    : hubQueue.map((q) => ({ id: q.id, text: q.text }));
  const queuePaused = syncedQueue ? syncedQueue.paused : Boolean(chat?.queuePaused);
  const suggestions = chat?.suggestions || [];
  const queueNote = chat?.queueNote;
  const queueError = chat?.queueError;
  const parts: Node[] = [];
  for (const out of outgoing.get(id) || []) {
    parts.push(h('article', { class: `msg user ${out.failed ? 'failed' : 'sending'}` }, h('div', { class: 'bubble' }, h('p', null, out.text), out.names.length ? h('div', { class: 'files' }, out.names.map((n) => h('span', { class: 'chip' }, icon('clip'), n))) : null),
      out.failed
        ? h('p', { class: 'problem' }, out.failed, ' ', button('Try again', () => dispatch(id, out), 'quiet'), button('Discard', () => { drop(id, out.id); drawChat(); }, 'quiet'))
        : h('p', { class: 'note' }, out.waiting ? 'Queued offline — sends automatically when back online' : 'Sending…')));
  }
  const moveQueued = (turnId: string, dir: -1 | 1): void => {
    const ids = queueItems.map((q) => q.id);
    const idx = ids.indexOf(turnId);
    const next = idx + dir;
    if (idx < 0 || next < 0 || next >= ids.length) return;
    [ids[idx], ids[next]] = [ids[next], ids[idx]];
    void mutateQueue(id, { order: ids.map((tid) => `turn:${tid}`), orderAt: Date.now() });
  };
  const openAddQueue = (): void => {
    const input = h('textarea', { rows: 3, placeholder: 'Add a prompt to the queue…', 'aria-label': 'Queued prompt' });
    sheet('Add to prompt queue', () => [
      input,
      h('div', { class: 'row' }, button('Cancel', () => closeSheet()), button('Queue prompt', () => {
        const text = input.value.trim();
        if (!text) return;
        const now = Date.now();
        closeSheet();
        void mutateQueue(id, { turns: [{ id: newId(), text, updatedAt: now }] });
      }, 'primary')),
    ]);
    input.focus();
  };
  if (queueItems.length || queuePaused) {
    parts.push(h('section', { class: 'queue' },
      h('h2', null,
        queuePaused ? `Paused queue (${queueItems.length})` : `Prompt queue (${queueItems.length})`,
        isOwner() ? h('span', { class: 'queue-head-actions' },
          button(queuePaused ? 'Resume' : 'Pause', () => { void mutateQueue(id, { paused: !queuePaused, pausedAt: Date.now() }); }, 'quiet'),
          button('+ Queue', openAddQueue, 'quiet')) : null),
      queueItems.map((q, idx) => {
        const isEditing = editingQueueTurnId === q.id;
        if (isEditing && isOwner()) {
          const editBox = h('textarea', { rows: 2, class: 'queued-edit-input', value: q.text, 'aria-label': 'Edit queued prompt' });
          const saveBtn = button('Save', () => {
            const nextText = editBox.value.trim();
            if (!nextText) return;
            editingQueueTurnId = '';
            pushPresence(false, '');
            void mutateQueue(id, { turns: [{ id: q.id, text: nextText, updatedAt: Date.now() }] });
            drawExtra();
          }, 'primary');
          const cancelBtn = button('Cancel', () => { editingQueueTurnId = ''; pushPresence(false, ''); drawExtra(); });
          return h('div', { class: 'queued is-editing' }, editBox, h('div', { class: 'row' }, cancelBtn, saveBtn));
        }
        return h('div', { class: 'queued' },
          h('div', { class: 'queued-text' },
            h('p', null, q.text),
            q.attachments?.length ? h('span', { class: 'note' }, `${q.attachments.length} attachment${q.attachments.length === 1 ? '' : 's'} kept on ${q.attachments[0].originDevice || 'PC'}`) : null),
          isOwner() ? h('div', { class: 'queued-actions' },
            idx > 0 ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Move up', onclick: () => moveQueued(q.id, -1) }, icon('up')) : null,
            idx < queueItems.length - 1 ? h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Move down', onclick: () => moveQueued(q.id, 1) }, icon('down')) : null,
            h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Edit queued prompt', onclick: () => { editingQueueTurnId = q.id; pushPresence(false, q.id); drawExtra(); } }, icon('edit')),
            h('button', { type: 'button', class: 'ibtn small', 'aria-label': 'Remove from queue', onclick: () => { const now = Date.now(); void mutateQueue(id, { turns: [{ id: q.id, text: '', deleted: true, deletedAt: now, updatedAt: now }] }); } }, icon('close'))) : null);
      })));
  }
  if (queueError) parts.push(h('p', { class: 'problem' }, queueError));
  else if (queueNote && queueItems.length) parts.push(h('p', { class: 'note' }, queueNote));
  for (const idea of suggestions) {
    const own = !isOwner();
    const field = h('textarea', { rows: 1, data: { idea: idea.id }, value: edits.get(idea.id) ?? idea.text, 'aria-label': 'Suggested message', oninput: () => { edits.set(idea.id, field.value); accept.disabled = !field.value.trim(); field.style.height = 'auto'; field.style.height = `${field.scrollHeight}px`; } });
    const decide = (accepted: boolean): void => { call(`chats/${id}/decide`, { id: idea.id, accept: accepted, ...(accepted ? { text: field.value } : {}) }).then(() => edits.delete(idea.id), say); };
    const accept = button('Send as my message', () => decide(true), 'primary');
    accept.disabled = !field.value.trim();
    parts.push(h('section', { class: 'idea' }, h('h2', null, icon('bulb'), idea.from ? `${idea.from} suggests` : 'Suggested', h('time', null, ago(idea.at || ''))),
      own ? h('p', null, idea.text) : field,
      own ? h('p', { class: 'note' }, 'Waiting for the owner.') : h('div', { class: 'row' }, button('Dismiss', () => decide(false)), accept)));
    if (!own) requestAnimationFrame(() => { field.style.height = `${field.scrollHeight}px`; });
  }
  // Typing in a suggestion or inline queue editor must survive a redraw that has nothing to do with it.
  const now = JSON.stringify([queueItems, editingQueueTurnId, suggestions, queuePaused, queueNote, queueError, outgoing.get(id)]);
  if (drawn.get(page.extra) === now) return;
  drawn.set(page.extra, now);
  const before = document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null;
  const [from, to] = before ? [before.selectionStart, before.selectionEnd] : [0, 0];
  page.extra.replaceChildren(...parts);
  const again = before?.dataset.idea ? page.extra.querySelector<HTMLTextAreaElement>(`[data-idea="${CSS.escape(before.dataset.idea)}"]`) : null;
  if (again && again !== before) { again.focus({ preventScroll: true }); again.setSelectionRange(from, to); }
}

function drawAsks(): void {
  if (!page) return;
  const now = JSON.stringify(waiting);
  if (drawn.get(page.asks) === now) return;
  drawn.set(page.asks, now);
  const id = chatId;
  const agent = chat?.running?.agent || chat?.agent || '';
  page.asks.replaceChildren(...waiting.map((ask) => {
    const isQuestion = ask.type === 'question_required';
    const answer = (body: Record<string, unknown>): void => {
      box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      call(`chats/${id}/${isQuestion ? 'answer' : 'approve'}`, body).catch((error) => { say(error); box.querySelectorAll('button').forEach((b) => { b.disabled = false; }); });
    };
    const box = (isQuestion ? questions : approval)(ask, agent, answer);
    if (!isOwner()) box.querySelector('.row')?.replaceChildren(h('p', { class: 'note' }, 'Waiting for the owner.'));
    return box;
  }));
}

function drop(id: string, message: string): void {
  const next = (outgoing.get(id) || []).filter((o) => o.id !== message);
  if (next.length) outgoing.set(id, next); else outgoing.delete(id);
  inFlight.delete(message);
  saveOutbox();
}

/** Takes away what the hub has by now. */
function settleOutgoing(): void {
  if (!chat) return;
  const there = new Set([...chat.messages.map((m) => m.id), ...(chat.queue || []).map((q) => q.id)]);
  const before = outgoing.get(chat.id) || [];
  const next = before.filter((o) => !there.has(o.id));
  if (next.length !== before.length) {
    if (next.length) outgoing.set(chat.id, next); else outgoing.delete(chat.id);
    saveOutbox();
  }
}

/** Sending the same id twice is harmless, so an offline or lost send stays queued in localStorage and retries automatically. */
async function dispatch(id: string, out: Outgoing): Promise<void> {
  out.failed = '';
  const list = outgoing.get(id) || [];
  if (!list.includes(out)) outgoing.set(id, [...list, out]);
  if (offline || navigator.onLine === false) {
    out.waiting = true;
    saveOutbox();
    if (chatId === id) drawChat();
    if (page && chatId === id) page.scroll.scrollTop = page.scroll.scrollHeight;
    return;
  }
  if (inFlight.has(out.id)) return;
  out.waiting = false;
  inFlight.add(out.id);
  saveOutbox();
  if (chatId === id) drawChat();
  if (page && chatId === id) page.scroll.scrollTop = page.scroll.scrollHeight;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await call(`chats/${id}/send`, { id: out.id, text: out.text, files: out.files });
        // Server accepted it; keep until SSE 'chat' settles it, or drop if user navigated away.
        if (chatId !== id) drop(id, out.id);
        return;
      } catch (error) {
        const code = (error as Failure).code || '';
        const transient = code === 'OFFLINE' || code === 'NODE_UNREACHABLE';
        if (transient && attempt < 2) {
          await new Promise((r) => { setTimeout(r, 1200 * (attempt + 1)); });
          continue;
        }
        if (transient) {
          // Stay durably queued offline instead of failing permanently; auto-drains on reconnect.
          out.waiting = true;
          saveOutbox();
          if (chatId === id) drawChat();
          return;
        }
        out.failed = (error as Error).message;
        saveOutbox();
        if (chatId === id) drawChat();
        return;
      }
    }
  } finally {
    inFlight.delete(out.id);
  }
}

function chatMenu(): void {
  if (!chat) return;
  const { id, archived } = chat;
  const title = h('input', { type: 'text', value: chat.title || '', maxLength: 70, 'aria-label': 'Title' });
  const update = async (body: unknown): Promise<void> => { try { await call(`chats/${id}/update`, body); closeSheet(); } catch (error) { say(error); } };
  sheet('Chat', () => [
    h('label', null, 'Title', title),
    h('div', { class: 'row' }, button(archived ? 'Move back to the list' : 'Archive', () => { void update({ archived: !archived }).then(() => { if (!archived) location.hash = '#/'; }); }), button('Save', () => { void update({ title: title.value }); }, 'primary'))]);
}

async function changes(): Promise<void> {
  const box = h('div', null, h('p', { class: 'empty' }, 'Comparing…'));
  sheet('Changed files', () => [box]);
  try {
    const got = await call<{ changes: { path: string; status?: string; added?: number; removed?: number }[]; diff: string; truncated: boolean }>(`chats/${chatId}/changes`);
    if (!got.changes.length) { box.replaceChildren(h('p', { class: 'empty' }, 'Nothing changed yet.')); return; }
    const parts = got.diff.split(/^(?=diff --git )/m).filter((p) => p.startsWith('diff --git '));
    box.replaceChildren(...got.changes.map((c) => {
      const part = parts.find((p) => p.split('\n').some((l) => l === `+++ b/${c.path}` || l === `--- a/${c.path}`));
      const text = part ? part.slice(Math.max(part.indexOf('\n@@') + 1, 0)) : '';
      const name = [h('span', { class: 'step-name' }, c.path), h('span', { class: 'count' }, c.added ? h('b', { class: 'add' }, `+${c.added}`) : null, c.removed ? h('b', { class: 'del' }, `−${c.removed}`) : null)];
      return text.startsWith('@@') ? h('details', { class: 'fold', open: got.changes.length === 1 }, h('summary', null, name, icon('chevron')), h('div', { class: 'fold-body' }, diff(text))) : h('div', { class: 'step' }, name);
    }), ...(got.truncated ? [h('p', { class: 'note' }, 'The comparison is long and was cut here.')] : []), h('p', { class: 'note' }, 'Bring these changes into your own folder in the editor.'));
  } catch (error) { box.replaceChildren(h('p', { class: 'problem' }, (error as Error).message)); }
}

// --- New chat --------------------------------------------------------------------------------------------

async function newChat(): Promise<void> {
  const main = app.querySelector<HTMLElement>('.main');
  if (!main) return;
  page = null;
  document.title = 'New chat';
  const body = h('div', { class: 'scroll' }, h('p', { class: 'empty' }, 'Loading…'));
  main.replaceChildren(h('header', { class: 'bar' }, iconButton('back', 'All chats', () => { location.hash = '#/'; }, 'back'), h('div', { class: 'title' }, h('h1', null, 'New chat'))), body);
  let start: Start;
  try { start = await call<Start>('new'); } catch (error) { body.replaceChildren(h('p', { class: 'problem' }, (error as Error).message)); return; }
  if (location.hash !== '#/new') return;
  const ready = start.tools.filter((t) => t.signedIn !== false);
  const known = (c: Choice): boolean => ready.some((t) => t.agent === c.agent && (!c.model || !t.models.length || t.models.includes(c.model)));
  const used = start.used.filter(known);
  const choices = [...used, ...ready.map((t): Choice => ({ agent: t.agent })).filter((c) => !used.some((u) => u.agent === c.agent))];
  if (!choices.length) { body.replaceChildren(h('p', { class: 'empty' }, 'No agent is signed in on this computer. Sign in from the editor, under Settings, Remote.')); return; }
  const agent = h('select', null, choices.map((c, n) => h('option', { value: String(n) }, c.modelLabel || (c.model ? `${agentName(c.agent)} · ${c.model}` : `${agentName(c.agent)}, its own default model`))));
  // One id for the whole form: a second try after a lost answer does not start a second chat. Another project is another chat.
  let ids = { chatId: newId(), id: newId() };
  const project = h('select', { onchange: () => { ids = { chatId: newId(), id: newId() }; } }, start.projects.map((p) => h('option', { value: p.project }, `${p.name || 'Project'} · code from ${ago(p.updatedAt) === 'now' ? 'just now' : `${ago(p.updatedAt)} ago`}`)), h('option', { value: '' }, 'No project'));
  const mode = h('select', null, h('option', { value: 'ask' }, 'Ask before risky actions'), h('option', { value: 'auto' }, 'Auto: a safety check approves routine actions'));
  mode.value = store.get('mode') || 'ask';
  const field = h('textarea', { rows: 5, placeholder: 'What should be done?', 'aria-label': 'Message', value: store.get('draft.new'), oninput: () => { store.set('draft.new', field.value); submit.disabled = !field.value.trim(); } });
  const submit = h('button', { type: 'submit', class: 'btn primary', disabled: !field.value.trim() }, 'Start');
  const note = h('p', { class: 'problem', role: 'alert' });
  body.replaceChildren(h('form', { class: 'new', onsubmit: async (event: Event) => {
    event.preventDefault();
    submit.disabled = true;
    note.textContent = '';
    try {
      store.set('mode', mode.value);
      const done = await call<{ chatId: string }>('chats', { ...ids, text: field.value.trim(), project: project.value || null, choice: choices[Number(agent.value)], permissionMode: mode.value });
      store.set('draft.new', '');
      location.hash = `#/c/${encodeURIComponent(done.chatId)}`;
    } catch (error) { note.textContent = (error as Error).message; submit.disabled = false; }
  } }, field, h('label', null, 'Project', project), h('label', null, 'Agent', agent), h('label', null, 'Permissions', mode),
  h('p', { class: 'note' }, 'The agent starts from the code this computer got last. Newer work on your other computers is not in it.'), note, submit));
  if (matchMedia('(hover: hover)').matches) field.focus();
}

// --- Start ------------------------------------------------------------------------------------------------

function route(): void {
  const invite = /^#pair=([\w-]+)(?:&auto=(1))?$/.exec(location.hash);
  if (invite) {
    if (invite[2] === '1') void autoPair(invite[1]);
    else drawPairing(invite[1]);
    return;
  }
  if (!me) return;
  if (!app.querySelector('.main')) drawFrame();
  closeSheet();
  const open = /^#\/c\/([^/]+)$/.exec(location.hash);
  const next = open ? decodeURIComponent(open[1]) : '';
  const isNew = location.hash === '#/new' && isOwner();
  document.documentElement.dataset.view = next || isNew ? 'chat' : 'list';
  if (next !== chatId || !source) {
    chatId = next;
    editingQueueTurnId = '';
    chat = null; live = null; liveMessage = null; waiting = []; missing = false;
    connect();
    pushPresence(false, '');
  }
  overview = null;
  if (isNew) void newChat();
  else if (next) { if (page?.id !== next) openPage(next); drawChat(); } else {
    page = null;
    document.title = me.host || 'Clanker';
    openOverview();
  }
  drawList();
}

function begin(): void { app.replaceChildren(); loadOutbox(); route(); void loadServer(); void loadTools(); drainOutbox(); }

window.addEventListener('hashchange', route);
window.setInterval(() => { if (!document.hidden) { drawList(); drawOverview(); void loadServer(); } }, 30_000);
if (/^#pair=/.test(location.hash)) route();
else call<Me>('me').then((got) => { me = named(got); begin(); }, (error: Failure) => {
  if (error.code === 'NOT_PAIRED') return; // the page for a code is there already
  const offline = error.code === 'OFFLINE';
  app.replaceChildren(h('div', { class: 'pair' }, h('h1', null, offline ? 'The hub cannot be reached' : 'This did not work'), h('p', null, offline ? 'Is Tailscale on, and is the computer running?' : error.message), button('Try again', () => location.reload(), 'primary')));
});
