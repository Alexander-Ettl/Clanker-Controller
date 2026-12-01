import readline from 'node:readline';

const sessions = new Map();

export function compareStream(req, res, url) {
  const match = /^\/compare-live\/([0-9a-f]{32})(\/action)?$/.exec(url.pathname);
  if (!match) return false;
  const host = req.headers.host;
  const allowed = ['localhost', '127.0.0.1'].some(name => host === name + ':' + req.socket.localPort);
  const reject = status => { res.writeHead(status).end(); return true; };
  if (!allowed || (req.headers.origin && req.headers.origin !== 'http://' + host) || req.headers['sec-fetch-site'] === 'cross-site') return reject(403);
  const [, key, action] = match;
  const session = sessions.get(key);
  if (req.method === 'GET' && !action) {
    if (session || sessions.size >= 16 || req.headers.accept !== 'text/event-stream') return reject(409);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write('event: ready\ndata: {}\n\n');
    const channel = { browser: res };
    sessions.set(key, channel);
    res.on('close', () => { sessions.delete(key); channel.host?.destroy(); });
    return true;
  }
  if (!session || req.method !== 'POST') return reject(404);
  if (action) {
    if (!session.host || req.headers.origin !== 'http://' + host) return reject(403);
    let id;
    try { id = decodeURIComponent(req.headers['x-composer-feature'] || ''); } catch { return reject(400); }
    if (typeof id !== 'string' || !/^[^\s\x00-\x1f]{1,160}$/u.test(id)) return reject(400);
    session.host.write(id + '\n');
    return reject(204);
  }
  if (session.host || req.headers.origin || req.headers['content-type'] !== 'application/x-ndjson') return reject(403);
  session.host = res;
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
  res.write('connected\n');
  session.browser.write('event: connected\ndata: {}\n\n');
  readline.createInterface({ input: req }).on('line', line => {
    if (session.browser.writableLength > 262144) return session.browser.destroy();
    if (line.length <= 100000) session.browser.write('data: ' + line + '\n\n');
  }).on('error', () => {});
  res.on('close', () => {
    session.browser.write('event: disconnected\ndata: {}\n\n');
    session.browser.end();
  });
  return true;
}
