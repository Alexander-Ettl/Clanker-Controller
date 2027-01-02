'use strict';

// Windows runs the same player in a borderless WebView2 window. Warm only when
// the user approaches media, and release the process after a short idle period.
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const { createInterface } = require('node:readline') as typeof import('node:readline');

function viewerBinary(): string | null {
  const { coreTargetDirs, extensionRoot, repoRoot } = require('./paths.ts');
  // Linked checkouts can still contain the last release in bin/. Use a newer
  // development build when available, without replacing the running daemon.
  const bundled = require('./clankerd-client.ts').resolveDaemonBinary({ allowDevTarget: true });
  if (process.env.CLANKERD_BIN || !fs.existsSync(path.join(extensionRoot(), 'webview-src', 'scripts', 'main.ts'))
      || !fs.existsSync(path.join(repoRoot(), 'core', 'clankerd', 'src', 'media_viewer.rs'))) return bundled;
  return coreTargetDirs().map((dir: string) => path.join(dir, 'clankerd.exe')).concat(bundled || [])
    .filter((p: string) => fs.existsSync(p)).sort((a: string, b: string) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

type Listener = (message: any) => void;

function createMediaWindow(html: () => string, log: (...args: any[]) => void, binary = viewerBinary) {
  let child: import('node:child_process').ChildProcessWithoutNullStreams | null = null;
  let ready: Promise<boolean> | null = null;
  let idle: NodeJS.Timeout | undefined;
  let receive: Listener | null = null;
  let disabled = false;
  function dispose() {
    clearTimeout(idle);
    const old = child;
    ready = null;
    child = null;
    receive = null;
    if (old) {
      old.stdin.end();
      const force = setTimeout(() => old.kill(), 1500);
      force.unref();
      old.once('close', () => clearTimeout(force));
    }
  }
  function keepWarm() {
    clearTimeout(idle);
    if (!receive) idle = setTimeout(dispose, 60_000);
    idle?.unref();
  }
  function warm(): Promise<boolean> {
    if (disabled) return Promise.resolve(false);
    if (ready) { keepWarm(); return ready; }
    ready = new Promise<boolean>((resolve, reject) => {
      const exe = binary();
      if (!exe) { resolve(false); return; }
      // A file origin allows native streaming and seeking. No gallery paths,
      // media bytes or playback data are written into the temporary page.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-viewer-'));
      const page = path.join(dir, 'viewer.html');
      const clean = () => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }, () => {});
      try {
        fs.writeFileSync(page, html(), { flag: 'wx' });
        const proc = spawn(exe, ['media-viewer', pathToFileURL(page).href], { windowsHide: true });
        child = proc;
        let mounted = false;
        const timeout = setTimeout(() => {
          if (child === proc) { disabled = true; dispose(); }
          resolve(false);
        }, 5000);
        const failed = (err: Error) => { log(err.message); if (child === proc) proc.kill(); };
        proc.on('error', failed);
        proc.stdin.on('error', failed);
        proc.stderr.on('data', data => log(String(data).slice(0, 300)));
        proc.once('close', () => {
          clearTimeout(timeout);
          clean();
          if (child === proc) {
            if (!mounted) disabled = true;
            const listener = receive;
            child = ready = receive = null;
            clearTimeout(idle);
            listener?.({ type: 'closed' });
          }
          resolve(false);
        });
        createInterface({ input: proc.stdout }).on('line', line => {
          if (child !== proc) return;
          let msg;
          try { msg = JSON.parse(line); } catch { return; }
          if (msg.type === 'mounted') {
            mounted = true;
            clearTimeout(timeout);
            keepWarm();
            resolve(true);
          } else if (receive) void Promise.resolve(receive(msg)).catch(log);
        });
      } catch (err) { clean(); reject(err); }
    }).catch(err => { disabled = true; log(err); return false; });
    return ready;
  }

  return {
    warm, dispose,
    listen(listener: Listener | null) { receive = listener; keepWarm(); },
    send(message: unknown) {
      if (!child?.stdin.writable) return false;
      child.stdin.write(JSON.stringify(message) + '\n');
      return true;
    },
  };
}

module.exports = { createMediaWindow };
