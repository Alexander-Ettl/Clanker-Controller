'use strict';

// Called only by the native queue/People handlers. The shared daemon's preview and stage
// endpoints cannot spawn this command or choose its executable.
function githubCommand(action: 'send' | 'status', params: Record<string, unknown>) {
  const binary = require('./clankerd-client.ts').resolveDaemonBinary({});
  if (!binary) throw Error('Update the Clanker service to use GitHub delivery.');
  return new Promise<Record<string, any>>((resolve, reject) => {
    const child = require('node:child_process').execFile(binary, ['dots', 'github-' + action],
      { timeout: 35000, maxBuffer: 16384, windowsHide: true }, (error, stdout, stderr) => {
        if (error) return reject(Error(stderr.trim().slice(0, 360) || 'GitHub delivery unavailable. Check People before retrying.'));
        try { resolve(JSON.parse(stdout)); } catch { reject(Error('Invalid GitHub delivery receipt.')); }
      });
    child.stdin.on('error', () => {}); // The process completion reports early exits too.
    child.stdin.end(JSON.stringify(params));
  });
}

// Only tasks the native send command accepted are eligible. No polling of idle
// repositories, read-only plans, or receipts invented by a worker.
const running = new Map<string, Promise<any>>();
function refresh(params) {
  const key = params.planId;
  if (!running.has(key)) running.set(key, githubCommand('status', params).finally(() => running.delete(key)));
  return running.get(key);
}
let store;
const registry = 'dots.github.deliveries';
async function track(params) {
  if (!store) return;
  const entries = store.get(registry, {});
  await store.update(registry, { ...entries, [params.planId]: { ...params, startedAt: Date.now() } });
}
function start(context, sessionDir) {
  store = context.globalState;
  let busy = false;
  const poll = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const entry of Object.values(store.get(registry, {})) as any[]) {
        if (entry.sessionDir !== sessionDir) continue;
        try {
          const { startedAt, ...params } = entry;
          const expired = Date.now() - startedAt > 30 * 86400_000;
          const status = expired ? { status: 'closed' } : await refresh(params);
          if (['closed', 'merged'].includes(status.status)) {
            const remaining = store.get(registry, {});
            delete remaining[entry.planId];
            await store.update(registry, remaining);
          }
        } catch { /* People → Refresh shows errors on demand. */ }
      }
    } finally { busy = false; }
  };
  const timer = setInterval(poll, 180_000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  void poll();
}
module.exports = { githubCommand, refresh, track, start };
