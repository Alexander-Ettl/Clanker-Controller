// Clanker v1 proposal deck: static assets plus one tiny live-sync room.
//
// /sync upgrades to a WebSocket handled by one Durable Object room. The room
// only remembers the current slide number and relays "go" messages, so a
// presenter and a viewer who are both "synced" always see the same slide while
// each browser renders the deck itself (no video stream, no quality loss).

const MAX_SLIDE = 99;

export class PresentationRoom {
  constructor(ctx) {
    this.ctx = ctx;
    // Keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  open() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1);
  }

  broadcast(message, except) {
    const text = JSON.stringify(message);
    for (const ws of this.open()) {
      if (ws !== except) {
        try { ws.send(text); } catch { /* socket is closing */ }
      }
    }
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const others = this.open().length;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const slide = (await this.ctx.storage.get('slide')) ?? null;
    server.send(JSON.stringify({ type: 'state', slide, others }));
    this.broadcast({ type: 'peers', n: others + 1 });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 200) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg && msg.type === 'go' && Number.isInteger(msg.slide) && msg.slide >= 0 && msg.slide <= MAX_SLIDE) {
      await this.ctx.storage.put('slide', msg.slide);
      this.broadcast({ type: 'go', slide: msg.slide }, ws);
    }
  }

  webSocketClose(ws) {
    try { ws.close(); } catch { /* already closed */ }
    this.broadcast({ type: 'peers', n: this.open().length });
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}

export default {
  async fetch(request, env) {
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
