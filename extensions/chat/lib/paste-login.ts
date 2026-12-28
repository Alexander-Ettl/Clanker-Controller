'use strict';

// A browser sign-in without a terminal, for CLIs that print a sign-in link and read the code back on stdin (`agy acp --login`:
// "Open this link in a browser…", then "paste the authorization code, or the full URL of the page you land on"). Clanker opens
// the link, asks for the code in a text field, writes it to the CLI and reports how it ended. The CLI keeps the token: Clanker
// never sees more than the one-time code, and keeps nothing.

const { spawn } = require('node:child_process');

const LINK_RE = /https:\/\/accounts\.google\.com\/\S+/;
const COMPLETE_LINK_RE = /(https:\/\/accounts\.google\.com\/\S+)\s/;
const FAILURE_RE = /^(?:couldn't log in|login (?:cancelled|failed)|error)[:\s].*$/im;

/**
 * `askCode(url)` resolves to the pasted text, or to '' / undefined when the person cancels. Resolves to
 * { ok, cancelled?, noLink?, error? }: `noLink` means this CLI never printed a link (an older version), so the caller can fall
 * back to its setup terminal.
 */
function pasteLogin({ file, args, env = process.env, cwd, openUrl, askCode, linkTimeoutMs = 20000, timeoutMs = 10 * 60 * 1000, spawnImpl = spawn }) {
  return new Promise((resolve) => {
    let output = '', link = null, finished = false, cancelled = false;
    const child = spawnImpl(file, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(linkTimer); clearTimeout(overall);
      if (child.exitCode === null && !child.killed) {
        try { child.kill(); } catch { /* already gone */ }
        const forceKill = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            try { child.kill('SIGKILL'); } catch { /* already gone */ }
          }
        }, 2000);
        forceKill.unref?.();
      }
      resolve(result);
    };
    const failure = () => (FAILURE_RE.exec(output)?.[0] || output.trim().split(/\r?\n/).filter(Boolean).at(-1) || 'The sign-in did not finish.').trim().slice(0, 300);
    const linkTimer = setTimeout(() => finish({ ok: false, noLink: true, error: 'The CLI did not print a sign-in link.' }), linkTimeoutMs);
    const overall = setTimeout(() => finish({ ok: false, error: 'The sign-in timed out. Try again.' }), timeoutMs);
    linkTimer.unref?.(); overall.unref?.();
    const read = async (chunk) => {
      output += String(chunk);
      if (link) return;
      // Wait for whitespace after the URL so a long OAuth URL split across stdout chunks is never truncated.
      const found = COMPLETE_LINK_RE.exec(output)?.[1];
      if (!found) return;
      link = found;
      clearTimeout(linkTimer);
      try { await openUrl?.(link); } catch { /* the text field offers the link again */ }
      let code;
      try { code = await askCode(link); } catch { code = ''; }
      code = String(code || '').trim();
      if (finished) return;
      if (!code) { cancelled = true; finish({ ok: false, cancelled: true }); return; }
      child.stdin.write(`${code}\n`);
    };
    child.stdout?.on('data', (chunk) => void read(chunk));
    child.stderr?.on('data', (chunk) => { output += String(chunk); });
    child.stdin?.on('error', () => {});
    child.on('error', (error) => finish({ ok: false, noLink: !link, error: error.message }));
    child.on('close', (code) => {
      if (cancelled) return;
      if (!link) finish({ ok: false, noLink: true, error: failure() });
      else finish(code === 0 ? { ok: true } : { ok: false, error: failure() });
    });
  });
}

module.exports = { pasteLogin, LINK_RE };
