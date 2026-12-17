import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** Start the same local-only Atlas run by npm run ui:atlas; let the socket allocate its own port. */
export async function startAtlasServer(): Promise<{ origin: string; close: () => void }> {
  const child = spawn(process.execPath, ['scripts/ui-atlas.mts', '--port=0'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const close = () => { child.kill('SIGTERM'); };
  let output = '';
  let errors = '';
  let settled = false;
  child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-6000); });
  child.stdout.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      close();
      reject(new Error(`Atlas could not start: ${why}${errors.trim() ? '\n' + errors.trim() : ''}`));
    };
    const timer = setTimeout(() => fail('no loopback URL within 30 seconds'), 30_000);
    child.once('error', error => fail(error.message));
    child.once('exit', (code, signal) => fail(`exited (${code ?? signal})`));
    child.stdout.on('data', chunk => {
      output = (output + chunk).slice(-6000);
      const origin = output.match(/^Clanker UI Atlas \(local only\) running at (http:\/\/127\.0\.0\.1:\d+)$/m)?.[1];
      if (settled || !origin) return;
      settled = true;
      clearTimeout(timer);
      resolve({ origin, close });
    });
  });
}
