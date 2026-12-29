import { render } from 'preact';
import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';

// Settings > Remote > Computers: the PCs and servers chats can run on. Built into settings.js (scripts/build-webview.mts),
// so it loads with Settings and not with every chat.

interface Tool { agent: string; version?: string; signedIn?: boolean }

interface Device { id: string; name: string; role: string; lastSeen: number }
interface Phone {
  web: { enabled: boolean; reach: string; port: number; publicUrl: string | null; running: boolean; problem: string | null; url: string | null; tailscale: string | null; devices: Device[] } | null;
  autostart: { on: boolean; possible: boolean; note: string } | null;
  invite: { id: string; code: string; url: string | null; qr?: string; role: string; expiresAt: number } | null;
  busy: boolean;
  error: string;
}

interface Personal { on: boolean; busy: boolean; error: string; there: number | null; kept: string[] }

interface Computer {
  phone?: Phone;
  personal?: Personal;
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

interface Chats { through: string; left: number; chats: number; at: number; problem: string; code: string }

interface SettingsSyncView {
  through: string;
  enabled: boolean;
  rev: number;
  count: number;
  at: number;
  unsupported: boolean;
  problem: string;
}

interface Vault {
  through: string;
  state: 'off' | 'unsupported' | 'not_setup' | 'locked' | 'unlocked';
  rev: number;
  keyCount: number;
  at: number;
  updatedBy: string;
  busy: boolean;
  problem: string;
}

export interface ComputersPayload {
  /** The same chats on every computer, through one of them. */
  chats?: Chats | null;
  /** Near-real-time delta settings sync status. */
  settings?: SettingsSyncView | null;
  /** Zero-knowledge end-to-end encrypted API key vault synced through the hub. */
  vault?: Vault | null;
  available: boolean;
  loaded: boolean;
  error: string;
  sshHosts: string[];
  nodes: Computer[];
}

export interface ComputersCallbacks {
  postMessage: (msg: Record<string, unknown>) => void;
  openTab?: (tab: string) => void;
}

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
      <span class="cs-comp-logo" data-agent={tool.agent} dangerouslySetInnerHTML={{ __html: (window as any).AGENT_ICONS?.[tool.agent] || '' }} />
      <span title={tool.version ? `${name} ${tool.version}` : name}>{name}</span>
      {tool.signedIn === false
        ? <button class="cs-btn is-small" type="button" onClick={() => send('signIn', { nodeId: node.id, agent: tool.agent })}>Sign in…</button>
        : <small>{tool.signedIn ? 'signed in' : 'asks when it starts'}</small>}
    </span>
  );
}

const REACH: [string, string, string][] = [
  ['tailscale', 'Tailscale', 'Your own devices in your Tailscale network. Encrypted, and nothing is open to the internet.'],
  ['local', 'That computer only', 'For tailscale serve or a proxy with a certificate that runs there. Enter its address below.'],
  ['lan', 'Local network', 'Everyone in that computer’s networks can reach the sign-in page, and traffic is not encrypted.'],
];
const ROLES: Record<string, string> = { owner: 'your device', viewer: 'reads only', guest: 'guest' };

function seen(at: number): string {
  const min = Math.floor((Date.now() - at) / 60_000);
  return min < 10 ? 'active now' : min < 60 ? `${min} min ago` : min < 1440 ? `${Math.floor(min / 60)} h ago` : `${Math.floor(min / 1440)} d ago`;
}

/** Chats of that computer on a phone or in a browser: on or off, who may, and a code for the next device. */
function PhonePart({ node }: { node: Computer }) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const phone = node.phone;
  const web = phone?.web;
  const set = (change: Record<string, unknown>) => send('phoneSet', { nodeId: node.id, change });
  const state = !web ? '' : !web.enabled ? 'Off' : web.running ? `${web.devices.length} ${web.devices.length === 1 ? 'device' : 'devices'}` : 'Not reachable';
  const invite = phone?.invite;
  return (
    <details class="cs-phone" open={open} onToggle={(event) => { const now = (event.currentTarget as HTMLDetailsElement).open; if (now && !open) send('phone', { nodeId: node.id }); setOpen(now); }}>
      <summary><span class="cs-title">Phone and browser</span>{state ? <small>{state}</small> : null}</summary>
      {!open ? null : !web ? <p class={`cs-desc${phone?.error ? ' is-error' : ''}`} role="status">{phone?.error || 'Connecting…'}</p> : (
        <div class="cs-phone-body">
          <div class="cs-row">
            <span class="cs-info"><span class="cs-title">Open this computer’s chats on a phone</span><span class="cs-desc">Follow along, answer approvals, send messages and start chats, also when no editor is open.</span></span>
            <button class="cs-switch" type="button" role="switch" aria-checked={web.enabled} aria-label="Open this computer’s chats on a phone" disabled={phone!.busy} onClick={() => set({ enabled: !web.enabled })} />
          </div>
          {web.enabled ? <>
            <div class="cs-row cs-row-wrap">
              <span class="cs-info"><span class="cs-title">Reachable from</span><span class="cs-desc">{REACH.find(([id]) => id === web.reach)?.[2]}</span></span>
              <span class="cs-phone-reach" role="group" aria-label="Reachable from">{REACH.map(([id, label]) => <button key={id} type="button" class={`mode-pill${web.reach === id ? ' active' : ''}`} aria-pressed={web.reach === id} disabled={phone!.busy} onClick={() => { if (web.reach !== id) set({ reach: id }); }}>{label}</button>)}</span>
            </div>
            {web.reach !== 'tailscale' || web.publicUrl ? (
              <form class="cs-row cs-row-wrap" onSubmit={(event) => { event.preventDefault(); set({ publicUrl: address ?? '' }); setAddress(null); }}>
                <label class="cs-comp-field cs-phone-address"><span class="cs-title">Address for your devices</span><input class="cs-field" type="text" spellcheck={false} autocomplete="off" placeholder={web.url || `https://name.example, or http://192.168.1.10:${web.port}`} value={address ?? web.publicUrl ?? ''} onInput={(event) => setAddress(event.currentTarget.value)} /></label>
                {address !== null && address !== (web.publicUrl ?? '') ? <button class="cs-btn" type="submit" disabled={phone!.busy}>Save</button> : null}
              </form>
            ) : null}
            {web.problem ? <p class="cs-desc is-error" role="alert">{web.problem}</p> : null}
            {web.devices.map((device) => (
              <div class="cs-row" key={device.id} data-device={device.id}>
                <span class="cs-info"><span class="cs-title">{device.name}</span><span class="cs-desc">{`${ROLES[device.role] || device.role} · ${seen(device.lastSeen)}`}</span></span>
                <button class="cs-btn is-small is-quiet" type="button" disabled={phone!.busy} onClick={() => send('phoneRemove', { nodeId: node.id, device: device.id })}>Remove</button>
              </div>
            ))}
            {invite ? (
              <div class="cs-invite" role="group" aria-label="Code for a new device">
                {invite.qr ? <img src={invite.qr} alt="QR code with the address and the code" width="176" height="176" /> : null}
                <div>
                  <span class="cs-title">Scan this with the phone’s camera</span>
                  <span class="cs-desc">Or open {invite.url ? <code>{invite.url.replace(/\/#.*/, '')}</code> : 'the address'} and type</span>
                  <strong class="cs-invite-code">{invite.code}</strong>
                  <span class="cs-desc">It works once, until {new Date(invite.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.{invite.role === 'viewer' ? ' This device will only read.' : ''}</span>
                  <button class="cs-btn is-small" type="button" onClick={() => send('phoneInviteClose', { nodeId: node.id })}>Cancel</button>
                </div>
              </div>
            ) : (
              <div class="cs-actions">
                <button class="cs-btn is-primary" type="button" disabled={phone!.busy || !web.running || !web.url} onClick={() => send('phoneOpen', { nodeId: node.id })}>Open in browser</button>
                <button class="cs-btn" type="button" disabled={phone!.busy || !web.running} onClick={() => send('phoneInvite', { nodeId: node.id, role: 'owner' })}>Add a phone or browser</button>
                <button class="cs-btn is-quiet" type="button" disabled={phone!.busy || !web.running} onClick={() => send('phoneInvite', { nodeId: node.id, role: 'viewer' })}>Add one that only reads</button>
              </div>
            )}
            {phone!.autostart ? (
              <div class="cs-row">
                <span class="cs-info"><span class="cs-title">Start again when that computer restarts</span>{phone!.autostart.note ? <span class="cs-desc">{phone!.autostart.note}</span> : null}</span>
                {phone!.autostart.possible ? <button class="cs-switch" type="button" role="switch" aria-checked={phone!.autostart.on} aria-label="Start again when that computer restarts" disabled={phone!.busy} onClick={() => send('phoneAutostart', { nodeId: node.id, on: !phone!.autostart!.on })} /> : null}
              </div>
            ) : null}
          </> : null}
          {phone!.error ? <p class="cs-desc is-error" role="alert">{phone!.error}</p> : null}
        </div>
      )}
    </details>
  );
}

function PersonalPart({ node }: { node: Computer }) {
  const { on, busy, error, there, kept } = node.personal!;
  const title = 'Use my skills and instructions there';
  const state = busy ? (on ? 'Updating…' : 'One moment…') : !on || there === null ? 'Copies your personal skills, CLAUDE.md and AGENTS.md there and keeps them current. Settings, permissions and sign-ins stay here.'
    : `${there} ${there === 1 ? 'file is' : 'files are'} there and up to date.`;
  return (
    <div class="cs-row" data-role="personal">
      <span class="cs-info">
        <span class="cs-title">{title}</span>
        <span class="cs-desc" role="status">{state}</span>
        {on && !busy && kept.length ? <span class="cs-desc" title={kept.join('\n')}>{kept.length === 1 ? `${kept[0]} is different there and was left alone.` : `${kept.length} files are different there and were left alone, such as ${kept[0]}.`}</span> : null}
        {error ? <span class="cs-desc is-error" role="alert">{error}</span> : null}
      </span>
      <button class="cs-switch" type="button" role="switch" aria-checked={on} aria-label={title} disabled={busy} onClick={() => send('personal', { nodeId: node.id, on: !on })} />
    </div>
  );
}

function ComputerRow({ node }: { node: Computer }) {
  const places = (window as any).ClankerPlaces;
  const system = SYSTEMS[node.platform.replace(/-.*/, '')] || '';
  const agents = (node.tools || []).filter((tool) => tool.agent !== 'gh');
  const ready = !node.problem && agents.some((tool) => tool.signedIn !== false);
  const tag = node.busy || (node.problem ? 'Not connected' : !node.checkedAt ? (node.state === 'online' ? 'Connected' : '') : ready ? 'Ready' : agents.length ? 'Sign in needed' : 'No tools found');
  const help = node.problem?.code === 'NODE_HOST_KEY' || node.problem?.code === 'NODE_SSH_SIGN_IN';
  return (
    <div class="cs-comp" data-computer={node.id}>
      <div class="cs-row cs-row-wrap">
        <span dangerouslySetInnerHTML={{ __html: places.tile(places.iconName(node), node.problem && !node.busy ? 'problem' : node.state === 'online' ? 'online' : '') }} />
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
      {node.tools ? <>
        {node.personal ? <PersonalPart node={node} /> : null}
        <PhonePart node={node} />
        <div class="cs-row cs-comp-channels">
          <span class="cs-info"><span class="cs-title">Slack and Teams</span><span class="cs-desc">Hear when a chat is done. Mentions wait here as drafts until you send them.</span></span>
          <button class="cs-btn is-small" type="button" onClick={() => send('channels', { nodeId: node.id })}>Set up…</button>
        </div>
      </> : null}
    </div>
  );
}

/** One choice: the computer that keeps chats, settings, and encrypted keys synced for all others. */
function SameChats({ chats, settings, nodes }: { chats: Chats; settings?: SettingsSyncView | null; nodes: Computer[] }) {
  const { through, problem, code, left, at } = chats;
  const title = 'Sync hub';
  const label = through === 'local' ? 'this computer' : nodes.find((node) => node.id === through)?.label || 'a computer that is no longer in the list';
  const kept = `${chats.chats} ${chats.chats === 1 ? 'chat is' : 'chats are'}`;
  const chatLine = left ? `Sharing, ${left} ${left === 1 ? 'chat' : 'chats'} to go…` : at ? through === 'local' ? `${kept} kept here. On your other computers, pick this one.` : `${kept} shared through ${label}.` : `Connecting to ${label}…`;
  const settingsLine = through && settings?.enabled && settings.at && !settings.problem
    ? ` Settings rev ${settings.rev} · ${seen(settings.at)}.`
    : '';
  const state = `${chatLine}${settingsLine}`;
  const syncProblem = problem || (through && settings?.enabled ? settings.problem : '');
  return (
    <div class="cs-row cs-row-wrap" data-role="sameChats">
      <span class="cs-info">
        <span class="cs-title">{title}</span>
        <span class="cs-desc">Pick the computer that stays online to keep chats, settings, and projects in sync across devices. On that computer itself, pick “This computer”.</span>
        {through && (at || !syncProblem) ? <span class="cs-desc" role="status">{state}</span> : null}
        {through && syncProblem ? <span class="cs-desc is-error" role="alert">{syncProblem}</span> : null}
      </span>
      <div class="cs-ractions">
        {code === 'SHELF_OLD_HUB' && through !== 'local' ? <button class="cs-btn is-small" type="button" onClick={() => send('update', { nodeId: through })}>Update {label}</button> : null}
        {!nodes.length && callbacks?.openTab ? <button class="cs-btn is-small is-quiet" type="button" onClick={() => callbacks?.openTab?.('remote')}>Add a computer…</button> : null}
      </div>
      <span class="cs-phone-reach" role="group" aria-label="Same chats on all my computers">
        {[['', 'Off'], ...nodes.map((node) => [node.id, node.label]), ['local', 'This computer']].map(([id, name]) => (
          <button key={id} type="button" class={`mode-pill${through === id ? ' active' : ''}`} aria-pressed={through === id} onClick={() => send('chatsThrough', { nodeId: id })}>{name}</button>
        ))}
      </span>
    </div>
  );
}

function VaultRow({ vault, nodes }: { vault: Vault; nodes: Computer[] }) {
  const { state, keyCount, at, updatedBy, busy, problem, through } = vault;
  const hubLabel = through === 'local' ? 'this computer' : nodes.find((node) => node.id === through)?.label || 'hub';
  const keysWord = `${keyCount} ${keyCount === 1 ? 'key' : 'keys'}`;
  const statusLine = !through
    ? 'Pick a sync hub above to enable end-to-end encrypted API key sync.'
    : busy
      ? 'Syncing encrypted vault…'
      : state === 'unsupported'
        ? `Update ${hubLabel} to enable end-to-end encrypted API key sync.`
        : state === 'not_setup'
          ? 'Not set up yet. Pick a passphrase once per computer; the hub stores only AES-256-GCM ciphertext.'
          : state === 'locked'
            ? `${keysWord} waiting on ${hubLabel}${updatedBy ? ` (updated by ${updatedBy})` : ''}. Unlock once to sync here.`
            : `${keysWord} synced end-to-end${at ? ` · ${seen(at)}` : ''}. Cached in this computer’s OS keychain.`;
  return (
    <div class="cs-row cs-row-wrap" data-role="apiKeyVault">
      <span class="cs-info">
        <span class="cs-title">Encrypted API keys</span>
        <span class="cs-desc">Zero-knowledge sync for Gemini/Neon, Groq, Cloudflare, Artificial Analysis and Custom Provider keys. Provider sign-ins stay local.</span>
        <span class="cs-desc" role="status">{statusLine}</span>
        {problem ? <span class="cs-desc is-error" role="alert">{problem}</span> : null}
      </span>
      <div class="cs-ractions">
        {through && state === 'unlocked' ? <span class="cs-tag is-ok">Unlocked</span> : null}
        {through && state === 'locked' ? <span class="cs-tag is-warn">Locked</span> : null}
        {through && state === 'unsupported' && through !== 'local' ? (
          <button class="cs-btn is-small" type="button" disabled={busy} onClick={() => send('update', { nodeId: through })}>Update {hubLabel}</button>
        ) : null}
        {through && state === 'not_setup' ? (
          <button class="cs-btn is-small is-primary" type="button" disabled={busy} onClick={() => send('vaultSetup')}>Set up vault…</button>
        ) : null}
        {through && state === 'locked' ? (
          <button class="cs-btn is-small is-primary" type="button" disabled={busy} onClick={() => send('vaultUnlock')}>Unlock…</button>
        ) : null}
        {through && state === 'unlocked' ? (
          <>
            <button class="cs-btn is-small" type="button" disabled={busy} onClick={() => send('vaultSync')}>Sync vault</button>
            <button class="cs-btn is-small is-quiet" type="button" disabled={busy} onClick={() => send('vaultLock')}>Lock</button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function SyncHubCard() {
  const { nodes, error, loaded, chats, settings, vault } = payloadSignal.value;
  const activeHub = Boolean(chats?.through);
  return (
    <>
      <div class="cs-grp-head">
        <span class="cs-grp-title">Hub &amp; Vault</span>
        {loaded && activeHub ? (
          <button class="cs-btn is-small is-quiet" type="button" data-role="syncNowBtn" onClick={() => send('syncNow')}>Sync all</button>
        ) : null}
      </div>
      <section class="cs-card" data-role="syncHubCard">
        {chats && loaded ? <SameChats chats={chats} settings={settings} nodes={nodes} /> : null}
        {vault && loaded ? <VaultRow vault={vault} nodes={nodes} /> : null}
        {error ? <p class="cs-status cs-status-flush is-error" role="alert">{error}</p> : !loaded ? <p class="cs-status cs-status-flush" role="status">Loading…</p> : null}
      </section>
    </>
  );
}

function ComputersCard() {
  const { nodes, error, sshHosts, loaded } = payloadSignal.value;
  const draft = draftSignal.value;
  return (
    <>
      <div class="cs-grp-head">
        <span class="cs-grp-title">Computers</span>
        {callbacks?.openTab ? (
          <button class="cs-btn is-small is-quiet" type="button" data-role="openSyncSettings" onClick={() => callbacks?.openTab?.('sync')}>Sync settings →</button>
        ) : null}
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
    ClankerSettingsComputers?: {
      mountSettingsComputers: typeof mountSettingsComputers;
      mountSettingsSync: typeof mountSettingsSync;
      updateSettingsComputers: typeof updateSettingsComputers;
    };
  }
}

let host: HTMLElement | null = null;
let syncHost: HTMLElement | null = null;

export function mountSettingsComputers(container: HTMLElement, cb: ComputersCallbacks): void {
  callbacks = cb;
  if (host !== container) { container.replaceChildren(); host = container; }
  render(<ComputersCard />, container);
  if (!payloadSignal.value.loaded) send('list');
}

export function mountSettingsSync(container: HTMLElement, cb: ComputersCallbacks): void {
  callbacks = cb;
  if (syncHost !== container) { container.replaceChildren(); syncHost = container; }
  render(<SyncHubCard />, container);
  if (!payloadSignal.value.loaded) send('list');
}

export function updateSettingsComputers(payload: ComputersPayload): void {
  payloadSignal.value = payload;
}
