// How a chat looks: messages, steps, approvals, questions. No network and no state of its own.
import { ago, h, icon, type Child } from './dom.ts';
import { markdown } from './markdown.ts';

export interface Tool { name: string; title?: string; command?: string; file?: string; output?: string; diff?: string; done?: boolean; error?: boolean; exitCode?: number; offset?: number }
export interface Message { id: string; role: 'user' | 'assistant'; text: string; at?: string; agent?: string; modelLabel?: string; from?: string; error?: string; steer?: boolean; inProgress?: boolean; interrupted?: boolean; durationMs?: number; tools?: Tool[]; files?: string[]; thought?: string }
export interface Option { label: string; description?: string }
export interface Question { id?: string; header?: string; question: string; multiSelect?: boolean; options?: Option[] }
export interface Ask { type: string; actionId: string; tool?: string; description?: string; command?: string; file?: string; preview?: string; canAlwaysAllow?: boolean; questions?: Question[] }
export interface Queued { id: string; text: string; from?: string; hold?: boolean }
export interface Suggestion { id: string; text: string; from?: string; at?: string }
export interface Chat { id: string; title?: string; project?: string; agent?: string; modelLabel?: string; permissionMode?: string; archived?: boolean; messages: Message[]; total: number; rev: number; running: { turnId: string; agent: string; startedAt: number } | null; queue?: Queued[]; queuePaused?: boolean; queueNote?: string; queueError?: string; suggestions?: Suggestion[]; hasCode?: boolean }
export interface Card { id: string; title: string; project?: string; agent?: string; modelLabel?: string; preview: string; updatedAt: string; state: 'running' | 'waiting' | 'idle'; queued: number; suggestions: number; archived: boolean; result?: 'done' | 'failed' | 'stopped'; permissionMode?: string; queueError?: string; error?: string }

export const AGENTS: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', grok: 'Grok', gh: 'GitHub' };
const LOGOS = ['claude', 'codex', 'gemini', 'copilot', 'grok'];
export const agentName = (agent = ''): string => AGENTS[agent] || agent || 'Agent';

export const mark = (agent = ''): HTMLElement => (LOGOS.includes(agent) ? h('img', { class: 'mark', src: `/agent-${agent}.svg`, alt: '', width: 16, height: 16 }) : h('span', { class: 'mark', 'aria-hidden': 'true' }));

export function button(label: string, onclick: (event: Event) => void, kind = ''): HTMLButtonElement {
  return h('button', { type: 'button', class: `btn ${kind}`.trim(), onclick }, label);
}
export function iconButton(name: string, label: string, onclick: (event: Event) => void, kind = ''): HTMLButtonElement {
  return h('button', { type: 'button', class: `ibtn ${kind}`.trim(), 'aria-label': label, title: label, onclick }, icon(name));
}

/** Which folds a person opened, by a stable name, so that a redraw keeps them. */
export type Folds = Set<string>;

function fold(folds: Folds, key: string, summary: Child[], body: () => Node[], kind = ''): HTMLElement {
  const box = h('details', { class: `fold ${kind}`.trim(), open: folds.has(key) }, h('summary', null, summary, icon('chevron')));
  const fill = (): void => { if (box.childElementCount === 1) box.append(h('div', { class: 'fold-body' }, body())); };
  if (box.open) fill();
  box.addEventListener('toggle', () => { if (box.open) { folds.add(key); fill(); } else folds.delete(key); });
  return box;
}

export function diff(text: string): HTMLElement {
  return h('pre', { class: 'diff' }, text.split('\n').map((line) => h('span', { class: line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : line.startsWith('@@') ? 'at' : null }, `${line}\n`)));
}

const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

export function stepTitle(tool: Tool): string {
  if (tool.title) return tool.title;
  if (tool.command) return tool.command.split('\n')[0];
  return tool.file ? `${tool.name} ${baseName(tool.file)}` : tool.name;
}

function step(tool: Tool, key: string, folds: Folds): HTMLElement {
  const state = !tool.done ? 'busy' : tool.error ? 'bad' : 'ok';
  const name = h('span', { class: `step-name${tool.command && !tool.title ? ' mono' : ''}` }, stepTitle(tool));
  const parts: Node[] = [];
  if (tool.command && (tool.title || tool.command.includes('\n'))) parts.push(h('pre', null, h('code', null, tool.command)));
  if (tool.file) parts.push(h('p', { class: 'path' }, tool.file));
  if (tool.diff) parts.push(diff(tool.diff));
  if (tool.output) parts.push(h('pre', null, h('code', null, tool.output)));
  if (!parts.length) return h('div', { class: 'step', data: { state } }, h('i', { class: 'dot' }), name);
  const box = fold(folds, key, [h('i', { class: 'dot' }), name], () => parts, 'step');
  box.dataset.state = state;
  return box;
}

function steps(tools: Tool[], key: string, folds: Folds, open: boolean): HTMLElement {
  if (tools.length === 1) return h('div', { class: 'steps' }, step(tools[0], `${key}.0`, folds));
  const bad = tools.filter((t) => t.done && t.error).length;
  // While it works, the newest step is the interesting one.
  const now = open ? tools.findLast((t) => !t.done) : undefined;
  return h('div', { class: 'steps' },
    fold(folds, key, [icon('step'), h('span', { class: 'step-name' }, `${tools.length} steps${bad ? `, ${bad} failed` : ''}`)], () => tools.map((t, n) => step(t, `${key}.${n}`, folds))),
    now ? step(now, `${key}.now`, folds) : null);
}

/** Text and steps in the order they happened. Offsets count UTF-16 units, like strings here do. */
function reply(message: Message, folds: Folds): Node[] {
  const out: Node[] = [];
  const text = message.text || '';
  const tools = [...(message.tools || [])];
  let from = 0;
  const say = (to: number): void => {
    const part = text.slice(from, to);
    if (part.trim()) out.push(h('div', { class: 'md' }, markdown(part)));
    from = Math.max(from, to);
  };
  for (let n = 0; n < tools.length;) {
    const at = Math.min(tools[n].offset ?? text.length, text.length);
    let end = n + 1;
    while (end < tools.length && !text.slice(at, Math.min(tools[end].offset ?? text.length, text.length)).trim()) end++;
    say(at);
    out.push(steps(tools.slice(n, end), `${message.id}.${n}`, folds, Boolean(message.inProgress) && end === tools.length));
    n = end;
  }
  say(text.length);
  return out;
}

export function messageView(message: Message, folds: Folds, me: string): HTMLElement {
  const files = message.files?.length ? h('div', { class: 'files' }, message.files.map((f) => h('span', { class: 'chip' }, icon('clip'), f))) : null;
  if (message.role === 'user') {
    const who = message.from && message.from !== me ? message.from : '';
    return h('article', { class: 'msg user' }, who ? h('header', null, who) : null, h('div', { class: 'bubble' }, h('div', { class: 'md' }, markdown(message.text || '')), files));
  }
  const parts = reply(message, folds);
  const busy = message.inProgress && !parts.length && !message.thought;
  return h('article', { class: `msg agent${message.inProgress ? ' live' : ''}` },
    h('header', null, mark(message.agent), message.modelLabel || agentName(message.agent)),
    message.inProgress && message.thought ? h('p', { class: 'thought' }, message.thought) : null,
    parts,
    busy ? h('p', { class: 'working' }, 'Working…') : null,
    message.error ? h('p', { class: 'problem' }, message.error) : null,
    message.interrupted ? h('p', { class: 'note' }, 'Stopped.') : null);
}

export function approval(ask: Ask, agent: string, answer: (body: Record<string, unknown>) => void): HTMLElement {
  const what = ask.command ? 'wants to run a command' : ask.file ? `wants to change ${baseName(ask.file)}` : `wants to use ${ask.tool || 'a tool'}`;
  const reply = (approved: boolean, always = false): void => answer({ actionId: ask.actionId, approved, ...(always ? { always } : {}) });
  return h('section', { class: 'ask', 'aria-label': 'Approval needed' },
    h('h2', null, mark(agent), `${agentName(agent)} ${what}`),
    ask.description && ask.description !== ask.command && !/ wants to \w+$/.test(ask.description) ? h('p', null, ask.description) : null,
    ask.command ? h('pre', null, h('code', null, ask.command)) : null,
    ask.file && !ask.command ? h('p', { class: 'path' }, ask.file) : null,
    ask.preview && ask.preview !== ask.command ? (/^[+-]/m.test(ask.preview) ? diff(ask.preview) : h('pre', null, h('code', null, ask.preview))) : null,
    h('div', { class: 'row' }, button('Deny', () => reply(false)), ask.canAlwaysAllow ? button('Always allow', () => reply(true, true)) : null, button('Allow', () => reply(true), 'primary')));
}

export function questions(ask: Ask, agent: string, answer: (body: Record<string, unknown>) => void): HTMLElement {
  const all = ask.questions || [];
  const picked = all.map(() => new Set<string>());
  const own = all.map(() => '');
  const send = button('Answer', () => {
    const answers = Object.fromEntries(all.map((q, n) => {
      const values = [...picked[n], ...(own[n].trim() ? [own[n].trim()] : [])];
      return [q.question || q.id || String(n), q.multiSelect ? values : values[values.length - 1]];
    }));
    answer({ actionId: ask.actionId, answers });
  }, 'primary');
  const check = (): void => { send.disabled = all.some((_, n) => !picked[n].size && !own[n].trim()); };
  check();
  return h('section', { class: 'ask', 'aria-label': 'Question' },
    h('h2', null, mark(agent), `${agentName(agent)} asks`),
    all.map((q, n) => {
      const field = h('input', { type: 'text', placeholder: q.options?.length ? 'Something else' : 'Your answer', 'aria-label': 'Your own answer', autocomplete: 'off', oninput: () => {
        own[n] = field.value;
        if (own[n].trim() && !q.multiSelect) { picked[n].clear(); draw(); }
        check();
      } });
      const buttons = (q.options || []).map((o) => h('button', { type: 'button', class: 'choice', onclick: () => {
        if (picked[n].has(o.label)) picked[n].delete(o.label);
        else { if (!q.multiSelect) { picked[n].clear(); own[n] = ''; field.value = ''; } picked[n].add(o.label); }
        draw();
        check();
      } }, h('b', null, o.label), o.description ? h('span', null, o.description) : null));
      const draw = (): void => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(picked[n].has((q.options || [])[i].label))));
      draw();
      return h('div', { class: 'question' }, h('p', null, q.question), buttons, field);
    }),
    h('div', { class: 'row' }, send));
}

/** `now`: what its agent does at the moment, instead of the last saved text. */
export function cardView(card: Card, open: boolean, now?: { text: string; code: boolean }): HTMLElement {
  const state = card.state === 'waiting' ? 'Needs you' : card.state === 'running' ? 'Working' : card.result === 'failed' ? 'Failed' : '';
  return h('a', { class: 'card', href: `#/c/${encodeURIComponent(card.id)}`, 'aria-current': open ? 'page' : null, data: { state: card.state, result: card.result } },
    h('span', { class: 'card-top' }, mark(card.agent), h('b', null, card.title), h('time', null, ago(card.updatedAt))),
    h('span', { class: `card-text${now?.code ? ' mono' : ''}` }, now?.text || card.error || card.preview || 'No messages yet'),
    h('span', { class: 'card-meta' }, state ? h('em', null, state) : null, card.suggestions ? h('em', { class: 'suggested' }, `${card.suggestions} suggested`) : null, card.queued ? `${card.queued} waiting` : null, card.project ? h('span', null, card.project) : null));
}
