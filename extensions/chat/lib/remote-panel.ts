'use strict';

// The list of other computers as Settings and the chat show it: what each one is, whether it works, and what a person can
// do about it. Everything is asked of the daemon on this computer (lib/remote-nodes.ts); no address, key or sign-in is kept here.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { EventEmitter } = require('node:events') as typeof import('node:events');
const { downloadUrl } = require('./vendor-asset-cache.ts');
const { isNewer } = require('./desktop-apps.ts') as { isNewer: (latest: string, current: string) => boolean };
const { renderQrSvg } = require('./qr-svg.ts') as { renderQrSvg: (text: string, options?: Json) => string };

type Json = Record<string, any>;

interface NodeStatus {
  /** What is happening right now, as a short sentence; empty when nothing is. */
  busy: string;
  problem: { code: string; text: string } | null;
  info: Json | null;
  checkedAt: number;
  phone: Phone;
  personal: Personal;
}

/** The user's own skills and instructions on that computer. `kept`: files that are different over there and stay so. */
interface Personal { busy: boolean; error: string; there: number | null; kept: string[]; at: number }

/** The page of that computer for phones and browsers. `web` is what the hub says about it. */
interface Phone { web: Json | null; autostart: Json | null; invite: Json | null; busy: boolean; error: string }

const RELEASES = 'https://github.com/Alexander-Ettl/Clanker-Controller/releases/download';
const INVITE_POLL_MS = 2500;
const PERSONAL_FRESH_MS = 10 * 60_000;
const AGENT_RE = /^(claude|codex|gemini|copilot|grok|gh)$/;
const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');
const textOf = (error: unknown): string => String((error as Error)?.message || error).split('\n')[0];

const sshHostsCache = new Map<string, { mtimeMs: number; size: number; hosts: string[] }>();

/** `Host` entries of the user's SSH config, offered as addresses. Patterns and included files are left out. */
function sshHosts(file: string = path.join(os.homedir(), '.ssh', 'config')): string[] {
  let stat: import('node:fs').Stats;
  try { stat = fs.statSync(file); } catch { sshHostsCache.delete(file); return []; }
  const cached = sshHostsCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.hosts;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const names = text.split(/\r?\n/).flatMap((line) => /^\s*Host\s+(.+)$/i.exec(line)?.[1].trim().split(/\s+/) || []);
  const hosts = [...new Set(names)].filter((name) => /^[\w.@-]+$/.test(name) && !/^(github|gitlab|bitbucket)\b/i.test(name)).slice(0, 50);
  sshHostsCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, hosts });
  return hosts;
}

/**
 * `clankerd` for another platform. The package of this platform names the others' files and their hashes
 * (`remoteDaemons` in bin/manifest.json); a file is downloaded once and only used when its hash fits.
 */
function daemonFor(platform: string, { binDir, cacheDir, downloads = true, download = downloadUrl }: { binDir: string; cacheDir: string; downloads?: boolean; download?: typeof downloadUrl }): Promise<string> {
  return (async () => {
    const packaged = path.join(binDir, platform, platform.startsWith('win32') ? 'clankerd.exe' : 'clankerd');
    if (fs.existsSync(packaged)) return packaged;
    let manifest: Json = {};
    try { manifest = JSON.parse(fs.readFileSync(path.join(binDir, 'manifest.json'), 'utf8')); } catch { /* a build from source */ }
    const wanted = manifest.remoteDaemons?.[platform];
    if (!wanted || !/^[0-9a-f]{64}$/.test(wanted.sha256) || !/^[\w.-]+$/.test(wanted.file) || !/^[\w.-]+$/.test(manifest.release || '')) {
      throw Object.assign(new Error(`This version of Clanker has no build for that computer (${platform}).`), { code: 'NODE_NO_BINARY' });
    }
    const file = path.join(cacheDir, `${wanted.sha256.slice(0, 16)}-${wanted.file}`);
    const fits = () => { try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === wanted.sha256; } catch { return false; } };
    if (fits()) return file;
    if (!downloads) throw new Error('Your organisation does not allow downloads, and this package has no build for that computer.');
    fs.mkdirSync(cacheDir, { recursive: true });
    await download(`${RELEASES}/v${manifest.release}/${wanted.file}`, { destFile: file, maxBytes: 64 * 1024 * 1024 });
    if (fits()) return file;
    fs.rmSync(file, { force: true });
    throw new Error('The download for that computer is not the file this version of Clanker expects. Nothing was installed.');
  })();
}

class RemotePanel extends EventEmitter {
  nodes: any;
  fetchDaemon: (platform: string) => Promise<string>;
  openTerminal: (name: string, program: string, args: string[]) => void;
  confirmRemove: (label: string) => Promise<boolean>;
  /** Makes sure the daemon on this computer is connected. */
  connect: () => Promise<unknown>;
  /** The editor's lists and input lines, for setting up Slack and Teams. */
  channelTools: Json | null;
  /** Keeps the chats of all computers the same through one of them. */
  chatSync: any;
  /** Near-real-time delta settings & workspace state sync. */
  settingsSync: any;
  /** Zero-knowledge E2EE API key vault synced through the same hub. */
  vaultSync: any;
  setChatsThrough: (id: string) => PromiseLike<unknown> | void;
  status: Map<string, NodeStatus> = new Map();
  loaded = false;
  error = '';

  constructor({ nodes, fetchDaemon, openTerminal, confirmRemove, connect = async () => null, channelTools = null, chatSync = null, settingsSync = null, vaultSync = null, setChatsThrough = () => {} }: { chatSync?: any; settingsSync?: any; vaultSync?: any; setChatsThrough?: (id: string) => PromiseLike<unknown> | void; channelTools?: Json | null; connect?: () => Promise<unknown>; nodes: any; fetchDaemon: (platform: string) => Promise<string>; openTerminal: (name: string, program: string, args: string[]) => void; confirmRemove: (label: string) => Promise<boolean> }) {
    super();
    this.nodes = nodes;
    this.fetchDaemon = fetchDaemon;
    this.openTerminal = openTerminal;
    this.confirmRemove = confirmRemove;
    this.connect = connect;
    this.channelTools = channelTools;
    this.chatSync = chatSync;
    this.settingsSync = settingsSync;
    this.vaultSync = vaultSync;
    this.setChatsThrough = setChatsThrough;
    this.setMaxListeners(0);
    nodes.on('state', (id: string, state: string) => {
      if (state === 'online' && this.nodes.get(id)?.personal && Date.now() - this.statusOf(id).personal.at > PERSONAL_FRESH_MS) void this.personal(id);
      this.emit('changed');
    });
    nodes.on('changed', () => this.emit('changed'));
  }

  statusOf(id: string): NodeStatus {
    let status = this.status.get(id);
    if (!status) this.status.set(id, status = { busy: '', problem: null, info: null, checkedAt: 0, phone: { web: null, autostart: null, invite: null, busy: false, error: '' }, personal: { busy: false, error: '', there: null, kept: [], at: 0 } });
    return status;
  }

  set(id: string, change: Partial<NodeStatus>): void {
    Object.assign(this.statusOf(id), change);
    this.emit('changed');
  }

  view(): Json {
    return {
      available: this.nodes.available,
      loaded: this.loaded,
      error: this.error,
      sshHosts: sshHosts(),
      chats: this.chatSync?.view() || null,
      settings: this.settingsSync?.view() || null,
      vault: this.vaultSync?.view() || null,
      nodes: this.nodes.known.map((node: Json) => {
        const { busy, problem, info, checkedAt, phone, personal } = this.statusOf(node.id);
        const link = this.nodes.links.get(node.id);
        return {
          id: node.id, label: node.label, host: node.host, port: node.port || null, identityFile: node.identityFile || '', platform: info?.platform || node.platform || '',
          busy, checkedAt, state: link?.state || 'offline', problem: problem || (link?.error && link.state === 'offline' ? { code: codeOf(link.error), text: textOf(link.error) } : null),
          phone, personal: { on: node.personal === true, busy: personal.busy, error: personal.error, there: personal.there, kept: personal.kept }, tools: info?.tools || null, version: info?.version || '', update: Boolean(info?.version && this.nodes.version && isNewer(this.nodes.version, info.version)),
        };
      }),
    };
  }

  /** Reads the list. Never throws: without the daemon there is nothing to show but the reason. */
  async load(): Promise<void> {
    try {
      if (!this.nodes.available) await this.connect();
      await this.nodes.list();
      this.loaded = true;
      this.error = '';
    } catch (error) { this.error = textOf(error); }
    this.emit('changed');
  }

  /** Saves the address, then does what is needed until the computer answers. */
  async add(draft: Json): Promise<string> {
    const node = await this.nodes.save({
      id: String(draft.id || ''), label: String(draft.label || draft.host || '').trim(), host: String(draft.host || '').trim(),
      ...(Number(draft.port) ? { port: Number(draft.port) } : {}), ...(String(draft.identityFile || '').trim() ? { identityFile: String(draft.identityFile).trim() } : {}),
      ...(draft.id ? { platform: this.nodes.get(String(draft.id))?.platform, createdAt: this.nodes.get(String(draft.id))?.createdAt } : {}),
    });
    void this.check(node.id, { install: true });
    return node.id;
  }

  /** Connects once and asks which tools are there. `install`: puts Clanker there when it is missing or too old to talk to. */
  async check(id: string, { install = false }: { install?: boolean } = {}): Promise<void> {
    if (this.statusOf(id).busy) return;
    this.set(id, { busy: 'Connecting…', problem: null });
    try {
      let info: Json;
      try { info = await this.nodes.call('clanker/nodes.check', { nodeId: id }); } catch (error) {
        if (!install || !['NODE_NOT_INSTALLED', 'NODE_VERSION'].includes(codeOf(error))) throw error;
        await this.put(id);
        info = await this.nodes.call('clanker/nodes.check', { nodeId: id });
      }
      this.set(id, { busy: '', info, checkedAt: Date.now() });
      const link = this.nodes.links.get(id);
      if (this.chatSync?.through() === id) this.chatSync.focused(); // it may have waited for this computer
      if (link) { link.info = info; if (link.state === 'offline') link.retryNow().catch(() => {}); }
    } catch (error) { this.set(id, { busy: '', problem: { code: codeOf(error), text: textOf(error) } }); }
  }

  async put(id: string): Promise<void> {
    this.set(id, { busy: 'Setting up…', problem: null });
    try { await this.nodes.install(id); } catch (error) {
      const platform = (error as Json).data?.platform;
      if (codeOf(error) !== 'NODE_NO_BINARY' || !platform) throw error;
      this.set(id, { busy: 'Downloading…' });
      const file = await this.fetchDaemon(platform);
      this.set(id, { busy: 'Setting up…' });
      await this.nodes.install(id, { [platform]: file });
    }
  }

  async update(id: string): Promise<void> {
    if (this.statusOf(id).busy) return;
    try { await this.put(id); } catch (error) { this.set(id, { busy: '', problem: { code: codeOf(error), text: textOf(error) } }); return; }
    this.set(id, { busy: '' });
    if (this.chatSync?.through() === id) this.chatSync.restart();
    await this.check(id);
  }

  async remove(id: string): Promise<void> {
    const node = this.nodes.get(id);
    if (!node || !await this.confirmRemove(node.label)) return;
    await this.nodes.remove(id);
    if (this.chatSync?.through() === id) await this.setChatsThrough('');
    this.status.delete(id);
    this.emit('changed');
  }

  /** Turns the user's skills and instructions there on or off. Without `on`: brings them up to date. */
  async personal(id: string, on?: boolean): Promise<void> {
    const { personal } = this.statusOf(id);
    if (personal.busy || !this.nodes.get(id)) return;
    Object.assign(personal, { busy: true, error: '', at: Date.now() });
    this.emit('changed');
    try {
      const done = await this.nodes.call('clanker/nodes.personal', { nodeId: id, ...(on === undefined ? {} : { on }) });
      Object.assign(personal, { there: done.there ?? null, kept: done.kept || [] });
    } catch (error) {
      personal.at = 0;
      personal.error = codeOf(error) === 'UNKNOWN_METHOD' ? 'The version of Clanker on that computer is too old for this. Update it first.' : textOf(error);
    }
    await this.nodes.list().catch(() => {});
    personal.busy = false;
    this.emit('changed');
  }

  // --- Phones and browsers ---

  async phone(id: string, work: (link: any, phone: Phone) => Promise<void>): Promise<void> {
    const { phone } = this.statusOf(id);
    if (phone.busy || !this.nodes.get(id)) return;
    Object.assign(phone, { busy: true, error: '' });
    this.emit('changed');
    try { await work(this.nodes.link(id), phone); } catch (error) {
      phone.error = codeOf(error) === 'UNKNOWN_METHOD' ? 'The version of Clanker on that computer is too old for this. Update it first.' : textOf(error);
    }
    phone.busy = false;
    this.emit('changed');
  }

  async loadPhone(id: string): Promise<void> {
    await this.phone(id, async (link, phone) => {
      const [web, autostart] = await Promise.all([
        link.call('clanker/hub.web', { action: 'status' }),
        link.call('clanker/hub.autostart'),
      ]);
      phone.web = web;
      phone.autostart = autostart;
    });
  }

  /** `reach`, `port`, `publicUrl` and `enabled` as the hub knows them. */
  async setPhone(id: string, change: Json): Promise<void> {
    const wanted = Object.fromEntries(['enabled', 'reach', 'port', 'publicUrl'].filter((key) => change[key] !== undefined).map((key) => [key, change[key]]));
    await this.phone(id, async (link, phone) => {
      phone.web = await link.call('clanker/hub.web', { action: 'set', ...wanted });
      phone.invite = null;
    });
  }

  /** A code for one device. It is shown until it was used, ran out or was put away. */
  async invite(id: string, { role, name = '', chats }: { role: string; name?: string; chats?: string[] }): Promise<Json | null> {
    let made: Json | null = null;
    await this.phone(id, async (link, phone) => {
      made = await link.call('clanker/hub.web', { action: 'invite', role, name, ...(chats ? { chats } : {}) }) as Json;
      if (made.url) made.qr = `data:image/svg+xml,${encodeURIComponent(renderQrSvg(made.url, { size: 220, quietZone: 2 }))}`;
      made.role = role;
      phone.web = await link.call('clanker/hub.web', { action: 'status' });
      if (!chats) { phone.invite = made; this.watchInvite(id, made.id); }
    });
    return made;
  }

  /** Mints a single-use owner invite and opens it in the system browser so it auto-pairs in 1 click. */
  async openPhoneInBrowser(id: string): Promise<void> {
    if (!this.channelTools?.openPage) throw new Error('This editor cannot open browser links directly.');
    let targetUrl = '';
    await this.phone(id, async (link, phone) => {
      const made = await link.call('clanker/hub.web', { action: 'invite', role: 'owner', name: '' }) as Json;
      phone.web = await link.call('clanker/hub.web', { action: 'status' });
      const rawUrl = String(made?.url || '');
      if (!rawUrl) throw new Error('This computer has no browser address yet. Set “Address for your devices” first.');
      targetUrl = rawUrl.includes('#pair=') ? `${rawUrl}&auto=1` : rawUrl;
      phone.invite = null;
    });
    if (targetUrl) {
      await this.channelTools.openPage(targetUrl);
      const refresh = setTimeout(() => { void this.loadPhone(id).catch(() => {}); }, 3500);
      refresh.unref?.();
    }
  }

  /** Asks every few seconds whether the code was used, only while it is on the screen. */
  watchInvite(id: string, invite: string): void {
    const { phone } = this.statusOf(id);
    const timer = setInterval(() => {
      if (phone.invite?.id !== invite) { clearInterval(timer); return; }
      if (phone.busy) return;
      Promise.resolve(this.nodes.link(id).call('clanker/hub.web', { action: 'status' })).then((web: Json) => {
        if (phone.invite?.id !== invite) return;
        phone.web = web;
        if (!web.invites.some((entry: Json) => entry.id === invite)) phone.invite = null;
        this.emit('changed');
      }, () => { /* the next try, or the code runs out */ });
    }, INVITE_POLL_MS);
    timer.unref?.();
  }

  async closeInvite(id: string): Promise<void> {
    const { phone } = this.statusOf(id);
    const open = phone.invite;
    phone.invite = null;
    this.emit('changed');
    if (open) await this.phone(id, async (link) => { phone.web = await link.call('clanker/hub.web', { action: 'remove', id: open.id }); });
  }

  /** A terminal over there: to confirm the computer's fingerprint once, or for a tool's own sign-in. */
  terminal(id: string, agent = ''): void {
    const node = this.nodes.get(id);
    if (!node || (agent && !AGENT_RE.test(agent))) return;
    const args = [...(node.port ? ['-p', String(node.port)] : []), ...(node.identityFile ? ['-i', node.identityFile.replace(/^~(?=[\\/])/, os.homedir()), '-o', 'IdentitiesOnly=yes'] : [])];
    const windows = String(node.platform || '').startsWith('win32');
    const command = node.command || (windows ? '.clanker\\bin\\clankerd.exe' : '.clanker/bin/clankerd');
    this.openTerminal(agent ? `${node.label} · sign in` : node.label, 'ssh', [...(agent ? ['-t'] : []), ...args, '--', node.host, ...(agent ? [`${command} sign-in ${agent}`] : [])]);
  }

  async act(message: Json): Promise<void> {
    const id = String(message.nodeId || '');
    try {
      switch (message.action) {
        case 'list': await this.load(); break;
        case 'save': await this.add(message.node || {}); break;
        case 'check': await this.check(id, { install: true }); break;
        case 'update': await this.update(id); break;
        case 'remove': await this.remove(id); break;
        case 'chatsThrough': if (!id || id === 'local' || this.nodes.get(id)) await this.setChatsThrough(id); break;
        case 'syncNow': {
          this.chatSync?.focused?.();
          this.settingsSync?.syncNow?.();
          if (this.vaultSync?.view?.()?.state === 'unlocked') void this.vaultSync.syncNow({ forcePush: true });
          break;
        }
        case 'phone': await this.loadPhone(id); break;
        case 'phoneSet': await this.setPhone(id, message.change || {}); break;
        case 'phoneOpen': await this.openPhoneInBrowser(id); break;
        case 'phoneInvite': await this.invite(id, { role: message.role === 'viewer' ? 'viewer' : 'owner' }); break;
        case 'phoneInviteClose': await this.closeInvite(id); break;
        case 'phoneRemove': await this.phone(id, async (link, phone) => { phone.web = await link.call('clanker/hub.web', { action: 'remove', id: String(message.device || '') }); }); break;
        case 'phoneAutostart': await this.phone(id, async (link, phone) => { phone.autostart = await link.call('clanker/hub.autostart', { on: message.on === true }); }); break;
        case 'personal': await this.personal(id, message.on === true); break;
        case 'channels': if (this.nodes.get(id) && this.channelTools) await require('./remote-channels.ts').manageChannels(this.nodes.link(id), this.nodes.get(id).label, this.channelTools); break;
        case 'terminal': this.terminal(id); break;
        case 'signIn': this.terminal(id, String(message.agent || '')); break;
        case 'vaultSetup': await this.setupVault(); break;
        case 'vaultUnlock': await this.unlockVault(); break;
        case 'vaultSync': if (this.vaultSync) await this.vaultSync.syncNow({ forcePush: true }); break;
        case 'vaultLock': if (this.vaultSync) await this.vaultSync.lock(); break;
      }
    } catch (error) { this.error = textOf(error); this.emit('changed'); this.error = ''; }
  }

  async setupVault(): Promise<void> {
    if (!this.vaultSync || !this.channelTools?.input) return;
    const pass = await this.channelTools.input(
      'Set up Encrypted API Key Vault',
      'Choose a strong passphrase (at least 8 characters) to encrypt your API keys',
      { password: true },
    );
    if (!pass) return;
    if (pass.length < 8) {
      this.vaultSync.setStatus({ problem: 'Use a passphrase of at least 8 characters.' });
      return;
    }
    const confirm = await this.channelTools.input(
      'Confirm Vault Passphrase',
      'Re-enter the same passphrase (never stored on the hub)',
      { password: true },
    );
    if (confirm === undefined) return;
    if (confirm !== pass) {
      this.vaultSync.setStatus({ problem: 'Passphrases did not match.' });
      return;
    }
    await this.vaultSync.setup(pass);
  }

  async unlockVault(): Promise<void> {
    if (!this.vaultSync || !this.channelTools?.input) return;
    const pass = await this.channelTools.input(
      'Unlock Encrypted API Key Vault',
      'Enter your vault passphrase once on this computer (cached in OS keychain)',
      { password: true },
    );
    if (!pass) return;
    await this.vaultSync.unlock(pass);
  }
}

module.exports = { RemotePanel, daemonFor, sshHosts };
