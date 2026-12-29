'use strict';

// Other computers a chat can run on. The local `clankerd` keeps the list and holds the SSH connections; this module asks it
// for a local endpoint per computer and keeps one client on each, for as long as a chat there is open.

const { EventEmitter } = require('node:events') as typeof import('node:events');
const { getSharedDaemonClient, getActiveServiceClient } = require('./clankerd-client.ts');

type Json = Record<string, any>;
type LinkState = 'offline' | 'connecting' | 'online';

interface RemoteNode {
  id: string;
  label: string;
  host: string;
  port?: number;
  identityFile?: string;
  command?: string;
  platform?: string;
  createdAt?: number;
}

/** What a chat on another computer wants to hear. */
interface ChatWatcher {
  /** Connected (again). Everything known about the running turn may be out of date. */
  onOnline(): void;
  onOffline(error: Error): void;
  onEvent(event: Json, turnId: string | null): void;
  onChanged(change: Json): void;
}

// A connection starts an SSH session and perhaps the hub over there.
const LINK_TIMEOUT_MS = 50_000;
/** A connection that no open chat needs ends after this time. */
const REST_MS = 5 * 60_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
/** Trying again does not help until somebody changes something. */
const NEEDS_PERSON = new Set(['NODE_UNKNOWN', 'NODE_INVALID', 'NODE_SSH_SIGN_IN', 'NODE_HOST_KEY', 'NODE_NOT_INSTALLED', 'NODE_VERSION']);

/** The hub of this very computer. The daemon knows it without an entry in the list. */
const LOCAL_NODE = Object.freeze({ id: 'local', label: 'This computer', host: '' });

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');
const linkError = (message: string): Error => Object.assign(new Error(message), { code: 'NODE_LINK' });
const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

class RemoteLink extends EventEmitter {
  nodeId: string;
  nodes: RemoteNodes;
  client: any = null;
  state: LinkState = 'offline';
  error: Error | null = null;
  info: Json | null = null;
  watchers: Map<string, ChatWatcher> = new Map();
  opening: Promise<any> | null = null;
  retryTimer: ReturnType<typeof setTimeout> | null = null;
  restTimer: ReturnType<typeof setTimeout> | null = null;
  attempts = 0;
  calls = 0;
  closed = false;

  constructor(nodeId: string, nodes: RemoteNodes) {
    super();
    this.nodeId = nodeId;
    this.nodes = nodes;
  }

  setState(state: LinkState, error: Error | null = null): void {
    if (this.state === state && this.error === error) return;
    this.state = state;
    this.error = error;
    this.emit('state', state, error);
    this.nodes.emit('state', this.nodeId, state, error);
  }

  /** The connected client. Several callers share one attempt. */
  ready(force = false): Promise<any> {
    if (this.closed) return Promise.reject(linkError('This connection was closed.'));
    if (this.client?.isReady) return Promise.resolve(this.client);
    this.opening ??= this.connect(force).finally(() => { this.opening = null; });
    return this.opening;
  }

  async connect(force = false): Promise<any> {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.setState('connecting');
    let client: any = null;
    try {
      const open = await this.nodes.call('clanker/nodes.open', force ? { nodeId: this.nodeId, force: true } : { nodeId: this.nodeId });
      client = this.nodes.makeClient({ endpoint: open.endpoint, token: open.token, connectTimeoutMs: 5_000, authTimeoutMs: LINK_TIMEOUT_MS, ownsDaemon: false });
      client.keepOpen = true;
      client.on('hubChanged', (change: Json) => this.watchers.get(String(change.chatId))?.onChanged(change));
      client.on('disconnect', (detail: string) => this.lost(client, linkError(`The connection ended (${detail}).`)));
      await client.connect();
      if (this.closed) { client.shutdownNow(); throw linkError('This connection was closed.'); }
    } catch (error) {
      try { client?.shutdownNow?.(); } catch { /* it never connected */ }
      const failure = asError(error);
      this.setState('offline', failure);
      this.retryLater(failure);
      throw failure;
    }
    this.client = client;
    this.attempts = 0;
    this.setState('online');
    for (const [chatId, watcher] of this.watchers) this.listen(chatId, watcher);
    return client;
  }

  lost(client: any, error: Error): void {
    if (this.client !== client) return;
    this.client = null;
    this.setState('offline', error);
    for (const watcher of [...this.watchers.values()]) watcher.onOffline(error);
    this.retryLater(error);
  }

  retryLater(error: Error): void {
    if (this.closed || this.retryTimer || !this.watchers.size || NEEDS_PERSON.has(codeOf(error))) return;
    const delay = RETRY_MS[Math.min(this.attempts++, RETRY_MS.length - 1)];
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.watchers.size) this.ready().catch(() => {});
    }, delay);
    this.retryTimer.unref?.();
  }

  async call(method: string, params: Json = {}, onResult?: (result: any) => void): Promise<any> {
    this.calls++;
    try { return await (await this.ready()).sendRpc(method, params, onResult); } finally { this.calls--; this.restSoon(); }
  }

  restSoon(): void {
    if (this.restTimer) clearTimeout(this.restTimer);
    this.restTimer = null;
    if (this.watchers.size || this.calls || this.closed) return;
    this.restTimer = setTimeout(() => {
      const { client } = this;
      if (this.watchers.size || this.calls || !client) return;
      this.client = null;
      this.setState('offline');
      try { client.shutdownNow(); } catch { /* already gone */ }
    }, REST_MS);
    this.restTimer.unref?.();
  }

  /** What the computer is and which tools are signed in there; asked once per connection unless `refresh` is set. */
  async describe({ refresh = false } = {}): Promise<Json> {
    if (!this.info || refresh) this.info = await this.call('clanker/hub.info', { refresh });
    return this.info!;
  }

  listen(chatId: string, watcher: ChatWatcher): void {
    this.client.registerEngine(chatId, {
      _onCoreEvent: (event: Json, turnId?: string) => { if (event) watcher.onEvent({ ...event }, turnId || null); },
      _updateCoreState() {},
      _onSidecarCrash() {}, // `lost` tells every watcher
      // The files an agent there asks about are there, not here.
      _handleHostCapability: () => Promise.reject(new Error('not available for a chat on another computer')),
      emit: () => false,
    });
    watcher.onOnline();
  }

  watch(chatId: string, watcher: ChatWatcher): void {
    this.watchers.set(chatId, watcher);
    if (this.client?.isReady) this.listen(chatId, watcher);
    else this.ready().catch(() => {});
  }

  unwatch(chatId: string, watcher: ChatWatcher): void {
    if (this.watchers.get(chatId) !== watcher) return;
    this.watchers.delete(chatId);
    const engine = this.client?.engines?.get(chatId);
    if (engine) {
      this.client.unregisterEngine(chatId, engine);
      this.client.detachSession?.(chatId)?.catch?.(() => {});
    }
    this.restSoon();
  }

  async retryNow(): Promise<any> {
    this.attempts = 0;
    if (this.opening) {
      try { return await this.opening; } catch { /* retry forced below if an earlier background attempt hit cooldown */ }
    }
    return this.ready(true);
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.restTimer) clearTimeout(this.restTimer);
    const client = this.client;
    this.client = null;
    this.setState('offline');
    try { client?.shutdownNow?.(); } catch { /* already gone */ }
  }
}

class RemoteNodes extends EventEmitter {
  links: Map<string, RemoteLink> = new Map();
  known: RemoteNode[] = [];
  /** Of the daemon on this computer; the others should run the same. */
  version = '';
  localClient: () => any;
  makeClient: (options: Json) => any;

  constructor({ localClient, makeClient }: { localClient?: () => any; makeClient?: (options: Json) => any } = {}) {
    super();
    this.localClient = localClient || (() => getActiveServiceClient('nodes', 1));
    this.makeClient = makeClient || ((options) => getSharedDaemonClient(options, { isolated: true }));
    this.setMaxListeners(0);
  }

  get available(): boolean { return Boolean(this.localClient()); }

  /** Asks the daemon on this computer. */
  async call(method: string, params: Json = {}): Promise<any> {
    const client = this.localClient();
    if (!client) throw Object.assign(new Error('Clanker’s background service is not running, so other computers cannot be reached.'), { code: 'NO_DAEMON' });
    return client.sendRpc(method, params);
  }

  async list(): Promise<RemoteNode[]> {
    const { nodes, version } = await this.call('clanker/nodes.list');
    this.known = nodes || [];
    this.version = version || '';
    return this.known;
  }

  get(nodeId: string): RemoteNode | null { return nodeId === LOCAL_NODE.id ? LOCAL_NODE : this.known.find((node) => node.id === nodeId) || null; }

  async save(node: Partial<RemoteNode>): Promise<RemoteNode> {
    const saved = await this.call('clanker/nodes.save', node);
    this.drop(saved.id);
    await this.list();
    this.emit('changed');
    return saved;
  }

  async remove(nodeId: string): Promise<void> {
    await this.call('clanker/nodes.remove', { nodeId });
    this.drop(nodeId);
    await this.list();
    this.emit('changed');
  }

  /** Puts `clankerd` on the computer. `binaries` maps a platform to the file here that fits it. */
  async install(nodeId: string, binaries: Record<string, string> = {}): Promise<RemoteNode> {
    const node = await this.call('clanker/nodes.install', { nodeId, binaries });
    await this.list();
    this.emit('changed');
    const link = this.links.get(nodeId);
    if (link) { link.info = null; link.retryNow().catch(() => {}); }
    return node;
  }

  link(nodeId: string): RemoteLink {
    let link = this.links.get(nodeId);
    if (!link) this.links.set(nodeId, link = new RemoteLink(nodeId, this));
    return link;
  }

  /** The address changed or the computer is gone: chats that are open there connect anew. */
  drop(nodeId: string): void {
    const old = this.links.get(nodeId);
    if (!old) return;
    const watchers = [...old.watchers];
    this.links.delete(nodeId);
    old.close();
    const next = watchers.length ? this.link(nodeId) : null;
    for (const [chatId, watcher] of watchers) { watcher.onOffline(linkError('The connection was changed.')); next!.watch(chatId, watcher); }
  }

  dispose(): void {
    for (const link of this.links.values()) link.close();
    this.links.clear();
  }
}

module.exports = { RemoteNodes, RemoteLink, RETRY_MS, NEEDS_PERSON };
