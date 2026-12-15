// Clanker v1 proposal deck: static assets plus one tiny live-sync room.
//
// /sync upgrades to a WebSocket handled by one Durable Object room. The room
// only remembers the current slide number and relays "go" messages, so a
// presenter and a viewer who are both "synced" always see the same slide while
// each browser renders the deck itself (no video stream, no quality loss).

interface WorkerWebSocket {
  readonly readyState: number;
  send(message: string): void;
  close(code?: number, reason?: string): void;
}

interface DurableObjectStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

interface DurableObjectStateLike {
  readonly storage: DurableObjectStorageLike;
  setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void;
  getWebSockets(): WorkerWebSocket[];
  acceptWebSocket(ws: WorkerWebSocket): void;
}

interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

interface AssetFetcherLike {
  fetch(request: Request): Promise<Response>;
}

export interface ProposalEnv {
  ROOM: DurableObjectNamespaceLike;
  ASSETS: AssetFetcherLike;
}

type SyncOutboundMessage =
  | { type: 'state'; slide: number | null; others: number }
  | { type: 'peers'; n: number }
  | { type: 'go'; slide: number };

declare class WebSocketRequestResponsePair {
  constructor(request: string, response: string);
}

declare class WebSocketPair {
  0: WorkerWebSocket;
  1: WorkerWebSocket;
}

const MAX_SLIDE = 99;

export class PresentationRoom {
  private readonly ctx: DurableObjectStateLike;

  constructor(ctx: DurableObjectStateLike) {
    this.ctx = ctx;
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  open(): WorkerWebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1);
  }

  broadcast(message: SyncOutboundMessage, except?: WorkerWebSocket): void {
    const text = JSON.stringify(message);
    for (const ws of this.open()) {
      if (ws !== except) {
        try { ws.send(text); } catch { /* socket is closing */ }
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const others = this.open().length;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const slide = (await this.ctx.storage.get<number>('slide')) ?? null;
    server.send(JSON.stringify({ type: 'state', slide, others } satisfies SyncOutboundMessage));
    this.broadcast({ type: 'peers', n: others + 1 });
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  async webSocketMessage(ws: WorkerWebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > 200) return;
    let msg: unknown;
    try { msg = JSON.parse(raw); } catch { return; }
    if (
      msg &&
      typeof msg === 'object' &&
      'type' in msg &&
      'slide' in msg &&
      msg.type === 'go' &&
      typeof msg.slide === 'number' &&
      Number.isInteger(msg.slide) &&
      msg.slide >= 0 &&
      msg.slide <= MAX_SLIDE
    ) {
      await this.ctx.storage.put('slide', msg.slide);
      this.broadcast({ type: 'go', slide: msg.slide }, ws);
    }
  }

  webSocketClose(ws: WorkerWebSocket): void {
    try { ws.close(); } catch { /* already closed */ }
    this.broadcast({ type: 'peers', n: this.open().length });
  }

  webSocketError(ws: WorkerWebSocket): void {
    this.webSocketClose(ws);
  }
}

export default {
  async fetch(request: Request, env: ProposalEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/sync') {
      const origin = request.headers.get('Origin');
      if (origin && new URL(origin).host !== url.host) return new Response('Forbidden', { status: 403 });
      // One room for everyone: there is a single link, and anyone who opens it (with or without a query string) is in the same room.
      return env.ROOM.get(env.ROOM.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
