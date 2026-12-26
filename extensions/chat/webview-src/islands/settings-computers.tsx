import { render } from 'preact';
import { signal } from '@preact/signals';

// Settings > Remote > Computers: the PCs and servers chats can run on. Built into settings.js (scripts/build-webview.mts),
// so it loads with Settings and not with every chat.

interface Tool { agent: string; version?: string; signedIn?: boolean }

interface Computer {
  id: string;
  label: string;
  host: string;
  port: number | null;
  identityFile: string;
  platform: string;
  busy: string;
  checkedAt: number;
  state: string;
  problem: { code: string; text: string } | null;
  tools: Tool[] | null;
  version: string;
  update: boolean;
}

export interface ComputersPayload {
  available: boolean;
  loaded: boolean;
  error: string;
  sshHosts: string[];
  nodes: Computer[];
}

export interface ComputersCallbacks { postMessage: (msg: Record<string, unknown>) => void }

interface Draft { id: string; label: string; host: string; port: string; identityFile: string; more: boolean }

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', copilot: 'Copilot', grok: 'Grok', gh: 'GitHub' };
const SYSTEMS: Record<string, string> = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };
const EMPTY: Draft = { id: '', label: '', host: '', port: '', identityFile: '', more: false };

const payloadSignal = signal<ComputersPayload>({ available: true, loaded: false, error: '', sshHosts: [], nodes: [] });
const draftSignal = signal<Draft | null>(null);
let callbacks: ComputersCallbacks | null = null;

const send = (action: string, extra: Record<string, unknown> = {}) => callbacks?.postMessage({ type: 'remoteNodeAction', action, ...extra });

function Form({ draft, hosts }: { draft: Draft; hosts: string[] }) {
  const change = (key: keyof Draft) => (event: Event) => { draftSignal.value = { ...draft, [key]: (event.currentTarget as HTMLInputElement).value }; };
  const save = (event: Event) => {
    event.preventDefault();
    if (!draft.host.trim()) return;
    send('save', { node: { id: draft.id, label: draft.label.trim() || draft.host.trim().replace(/^.*@/, ''), host: draft.host.trim(), port: draft.port, identityFile: draft.identityFile.trim() } });
    draftSignal.value = null;
  };
  const field = (key: 'label' | 'host' | 'port' | 'identityFile', label: string, placeholder: string, extra: Record<string, unknown> = {}) => (
    <label class="cs-comp-field">
      <span class="cs-title">{label}</span>
      <input class="cs-field" type="text" name={key} placeholder={placeholder} value={draft[key]} onInput={change(key)} autocomplete="off" spellcheck={false} {...extra} />
    </label>
  );
  return (
    <form class="cs-comp-form" onSubmit={save} data-role="computerForm">
      {field('host', 'SSH address', 'user@name, or an entry from your SSH config', { list: 'cs-ssh-hosts', maxLength: 255, autofocus: true })}
      <datalist id="cs-ssh-hosts">{hosts.map((host) => <option key={host} value={host} />)}</datalist>
      {field('label', 'Name', draft.host.replace(/^.*@/, '') || 'Home server', { maxLength: 60 })}
      {draft.more ? <>{field('port', 'Port', '22', { inputMode: 'numeric', pattern: '[0-9]*', maxLength: 5 })}{field('identityFile', 'Key file', '~/.ssh/id_ed25519')}</> : null}
      <p class="cs-desc">Clanker copies its background service to <code>~/.clanker</code> on that computer and uses the tools and sign-ins that are there. Your own sign-ins are never sent.</p>
      <div class="cs-actions cs-comp-actions">
        <button class="cs-btn is-primary" type="submit" disabled={!draft.host.trim()}>{draft.id ? 'Save and connect' : 'Add and set up'}</button>
        <button class="cs-btn" type="button" onClick={() => { draftSignal.value = null; }}>Cancel</button>
        {draft.more ? null : <button class="cs-btn is-quiet" type="button" onClick={() => { draftSignal.value = { ...draft, more: true }; }}>Port and key…</button>}
      </div>
    </form>
  );
}

function ToolLine({ node, tool }: { node: Computer; tool: Tool }) {
  const name = NAMES[tool.agent] || tool.agent;
  return (
    <span class="cs-comp-tool" data-tool={tool.agent}>
      <i class={`place-dot${tool.signedIn === true ? ' is-online' : tool.signedIn === false ? ' is-offline' : ''}`} aria-hidden="true" />
      <span title={tool.version ? `${name} ${tool.version}` : name}>{name}</span>
      {tool.signedIn === false
        ? <button class="cs-btn is-small" type="button" onClick={() => send('signIn', { nodeId: node.id, agent: tool.agent })}>Sign in…</button>
        : <small>{tool.signedIn ? 'signed in' : 'asks when it starts'}</small>}
    </span>
  );
}

function ComputerRow({ node }: { node: Computer }) {
  const system = SYSTEMS[node.platform.replace(/-.*/, '')] || '';
  const agents = (node.tools || []).filter((tool) => tool.agent !== 'gh');
  const ready = !node.problem && agents.some((tool) => tool.signedIn !== false);
  const tag = node.busy || (node.problem ? 'Not connected' : !node.checkedAt ? (node.state === 'online' ? 'Connected' : '') : ready ? 'Ready' : agents.length ? 'Sign in needed' : 'No tools found');
  const help = node.problem?.code === 'NODE_HOST_KEY' || node.problem?.code === 'NODE_SSH_SIGN_IN';
  return (
    <div class="cs-comp" data-computer={node.id}>
      <div class="cs-row cs-row-wrap">
        <div class="cs-info">
          <span class="cs-title">{node.label}</span>
          <span class="cs-desc">{[node.host + (node.port ? `:${node.port}` : ''), system].filter(Boolean).join(' · ')}</span>
        </div>
        {tag ? <span class={`cs-tag${node.busy ? '' : node.problem || (node.checkedAt && !ready) ? ' is-warn' : ' is-ok'}`} role="status">{tag}</span> : null}
        <div class="cs-ractions">
          {node.update && !node.busy ? <button class="cs-btn is-small" type="button" onClick={() => send('update', { nodeId: node.id })}>Update</button> : null}
          <button class="cs-btn is-small" type="button" disabled={Boolean(node.busy)} onClick={() => send('check', { nodeId: node.id })}>{node.problem ? 'Try again' : 'Check'}</button>
          <button class="cs-btn is-small is-quiet" type="button" onClick={() => { draftSignal.value = { ...EMPTY, id: node.id, label: node.label, host: node.host, port: node.port ? String(node.port) : '', identityFile: node.identityFile, more: Boolean(node.port || node.identityFile) }; }}>Edit</button>
          <button class="cs-btn is-small is-quiet" type="button" onClick={() => send('remove', { nodeId: node.id })}>Remove</button>
        </div>
      </div>
      {node.problem && !node.busy ? (
        <div class="cs-comp-problem">
          <span class="cs-desc">{node.problem.text}</span>
          {help ? <button class="cs-btn is-small" type="button" onClick={() => send('terminal', { nodeId: node.id })}>Open a terminal there</button> : null}
        </div>
      ) : null}
      {node.tools?.length ? <div class="cs-comp-tools">{node.tools.map((tool) => <ToolLine key={tool.agent} node={node} tool={tool} />)}</div> : null}
    </div>
  );
}

function ComputersCard() {
  const { nodes, error, sshHosts, loaded } = payloadSignal.value;
  const draft = draftSignal.value;
  return (
    <>
      <div class="cs-grp-head">
        <span class="cs-grp-title">Computers</span>
      </div>
      <section class="cs-card" data-role="computersCard">
        {nodes.map((node) => <ComputerRow key={node.id} node={node} />)}
        {!nodes.length && !draft ? (
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Run chats on another computer</span>
              <span class="cs-desc">A PC or server you reach over SSH. It works with its own sign-ins and keeps going when this computer sleeps.</span>
            </div>
          </div>
        ) : null}
        {draft
          ? <Form draft={draft} hosts={sshHosts.filter((host) => !nodes.some((node) => node.host === host && node.id !== draft.id))} />
          : <div class="cs-actions"><button class={`cs-btn${nodes.length ? '' : ' is-primary'}`} type="button" data-role="addComputer" onClick={() => { draftSignal.value = { ...EMPTY }; }}>Add a computer</button></div>}
        {error ? <p class="cs-status cs-status-flush is-error" role="alert">{error}</p> : !loaded ? <p class="cs-status cs-status-flush" role="status">Loading…</p> : null}
      </section>
    </>
  );
}

declare global {
  interface Window {
    ClankerSettingsComputers?: { mountSettingsComputers: typeof mountSettingsComputers; updateSettingsComputers: typeof updateSettingsComputers };
  }
}

let host: HTMLElement | null = null;

export function mountSettingsComputers(container: HTMLElement, cb: ComputersCallbacks): void {
  callbacks = cb;
  if (host !== container) { container.replaceChildren(); host = container; }
  render(<ComputersCard />, container);
  send('list');
}

export function updateSettingsComputers(payload: ComputersPayload): void {
  payloadSignal.value = payload;
}
