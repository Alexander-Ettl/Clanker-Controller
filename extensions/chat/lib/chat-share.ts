'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { scrub, scrubWithStats } = require('./share-redact.ts');
const {
  DEFAULT_SHARE_ENDPOINT,
  encryptSharePayload,
  decryptSharePayload,
  buildShareUrl,
  parseShareUrl,
  uploadEncryptedShare,
  revokeEncryptedShare,
} = require('./share-crypto.ts');

const MAX_BYTES = 4 * 1024 * 1024;
const ATTACHMENT_BYTES = 128 * 1024;
const LABELS = { user: 'You', assistant: 'Assistant', tool: 'Tool output', thought: 'Thought', attachment: 'Text attachment' };
const TEXT_ATTACHMENTS = /\.(?:txt|md|csv|tsv|json|yaml|yml|log)$/i;

function completedTurns(messages) {
  const turns = new Map();
  let turn;
  for (const [index, message] of (messages || []).entries()) {
    if (message.role === 'user' && (!turn || !message.questionAnswer)) {
      turn = [];
      turns.set(index, turn);
    }
    turn?.push(message);
  }
  for (const [index, entries] of turns) {
    const replies = entries.filter(entry => entry.role === 'assistant' && !entry.compact);
    if (!replies.length || replies.some(reply => reply.inProgress || reply.interrupted)
      || entries.some(entry => entry.event?.type === 'question_required' && entry.event.deferred && !entry.event.settled)) turns.delete(index);
  }
  return turns;
}

function safeText(value, workspaceDir, { extraRules = false } = {}) {
  let text = typeof value === 'string' ? value : '';
  if (workspaceDir && workspaceDir.length > 3) {
    for (const root of new Set([workspaceDir, workspaceDir.replaceAll('\\', '/')])) text = text.split(root).join('[workspace]');
  }
  return scrub(text, { extraRules });
}

async function readBounded(file, limit) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Choose a regular file within the size limit.');
  const handle = await fs.open(file, 'r');
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > limit) throw new Error('The selected file changed. Try again.');
    const buffer = Buffer.alloc(opened.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > opened.size) throw new Error('File exceeds the size limit.');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
  } finally {
    await handle.close();
  }
}

async function textAttachment(file, root) {
  if (typeof file !== 'string' || !TEXT_ATTACHMENTS.test(file) || !root) return null;
  try {
    const base = await fs.realpath(root);
    const real = await fs.realpath(file);
    const relative = path.relative(base, real);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
    const text = await readBounded(real, ATTACHMENT_BYTES);
    return text.includes('\0') ? null : text;
  } catch { return null; }
}

async function buildShare(chat, selected, options, { workspaceDir, attachmentsDir }: Record<string, any> = {}) {
  const ids = new Set(Array.isArray(selected) ? selected : []);
  const replyOnly = options?.replyOnly === true;
  const extraRules = options?.extraRules === true;
  const turns = [];
  let omittedAttachments = 0;
  let bytes = 0;
  for (const [id, messages] of completedTurns(chat.messages)) {
    if (!ids.has(id)) continue;
    const turn = [];
    const add = (role, text, label = '') => {
      if (!text && role !== 'user' && role !== 'assistant') return;
      if (typeof text === 'string' && Buffer.byteLength(text) > MAX_BYTES) throw new Error('A message exceeds the share size limit. Select fewer details.');
      const item = { role, text: safeText(text, workspaceDir, { extraRules }), ...(label ? { label: safeText(label, workspaceDir, { extraRules }) } : {}) };
      bytes += Buffer.byteLength(JSON.stringify(item)) + 2;
      if (bytes > MAX_BYTES || turn.length >= 1000) throw new Error('This share is too large. Select fewer turns or details.');
      turn.push(item);
    };
    for (const message of messages) {
      if (message.role === 'user') {
        if (!replyOnly) {
          add('user', message.text);
          if (options?.attachments === true) {
            for (const file of message.attachments || []) {
              const text = await textAttachment(file, attachmentsDir);
              if (text === null) omittedAttachments++;
              else add('attachment', text, path.basename(file).replace(/^\d+_/, ''));
            }
          }
        }
      } else if (message.role === 'assistant' && !message.compact) add('assistant', message.text);
      else if (!replyOnly && message.role === 'thought' && options?.thoughts === true && message.done !== false) add('thought', message.text);
      else if (!replyOnly && message.role === 'tool' && options?.tools === true && message.done !== false) {
        const { output, diff, name } = message.event || {};
        add('tool', [output, diff].filter(value => typeof value === 'string' && value).join('\n\n'), name);
      }
    }
    if (replyOnly && !turn.some((item) => item.role === 'user')) {
      turn.unshift({ role: 'user', text: 'Shared reply' });
    }
    turns.push(turn);
    if (turns.length > 500) throw new Error('Select up to 500 turns.');
  }
  if (!turns.length) throw new Error('Select at least one completed turn.');
  const bundle = { format: 'clanker-share', version: 1, title: safeText(chat.title || 'Shared chat', workspaceDir, { extraRules }).slice(0, 200), turns };
  if (Buffer.byteLength(JSON.stringify(bundle)) > MAX_BYTES) throw new Error('This share is too large. Select fewer turns or details.');
  return { bundle, omittedAttachments };
}

function parseShare(text, { markdown = false } = {}) {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_BYTES || text.includes('\0')) throw new Error('Choose a non-empty UTF-8 share under 4 MiB.');
  if (markdown) return { title: 'Shared Markdown', turns: [[{ role: 'assistant', text }]] };
  try {
    const bundle = JSON.parse(text);
    if (bundle.format !== 'clanker-share' || bundle.version !== 1 || typeof bundle.title !== 'string'
      || !Array.isArray(bundle.turns) || !bundle.turns.length || bundle.turns.length > 500) throw new Error();
    const turns = bundle.turns.map(turn => {
      if (!Array.isArray(turn) || turn.length > 1000 || turn[0]?.role !== 'user' || !turn.some(item => item?.role === 'assistant')) throw new Error();
      return turn.map(item => {
        if (!Object.hasOwn(LABELS, item?.role) || typeof item.text !== 'string' || (item.label !== undefined && typeof item.label !== 'string')) throw new Error();
        return { role: item.role, text: item.text, ...(item.label ? { label: item.label.slice(0, 200) } : {}) };
      });
    });
    return { title: bundle.title.slice(0, 200), turns };
  } catch { throw new Error('Invalid or unsupported .clanker-share file.'); }
}

function literal(text) {
  // CommonMark indented code blocks keep shared content inert, including HTML, links and inner fences.
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => '    ' + line).join('\n');
}

function shareMarkdown(bundle) {
  const title = bundle.title.replace(/[\r\n]+/g, ' ');
  const header = title.replace(/[^\p{L}\p{N} ._()–-]/gu, '');
  return ['# ' + (header || 'Shared chat'), ...bundle.turns.flatMap((turn, index) => [
    '## Turn ' + (index + 1),
    ...turn.map(item => '### ' + LABELS[item.role] + '\n\n' + literal([item.label, item.text].filter(Boolean).join('\n'))),
  ])].join('\n\n') + '\n';
}

function forkMessages(bundle) {
  const at = new Date().toISOString();
  return bundle.turns.flatMap(turn => {
    const entries = turn.filter(item => item.role === 'user' || item.role === 'assistant')
      .map(item => ({ role: item.role, text: item.text, at, importedShare: true }));
    const details = turn.filter(item => item.role !== 'user' && item.role !== 'assistant')
      .map(item => [LABELS[item.role], item.label, item.text].filter(Boolean).join('\n')).join('\n\n');
    if (entries[0]?.role !== 'user') entries.unshift({ role: 'user', text: 'Imported Markdown for reference.', at, importedShare: true });
    if (details) entries.at(-1).text += '\n\n' + details;
    return entries;
  });
}

function buildPostTurnPreview(replyText, { workspaceDir = '' } = {}) {
  let text = typeof replyText === 'string' ? replyText : '';
  let workspaceHits = 0;
  if (workspaceDir && workspaceDir.length > 3) {
    for (const root of new Set([workspaceDir, workspaceDir.replaceAll('\\', '/')])) {
      if (text.includes(root)) {
        const parts = text.split(root);
        workspaceHits += parts.length - 1;
        text = parts.join('[workspace]');
      }
    }
  }
  const res = scrubWithStats(text, { extraRules: true });
  return {
    text: res.text,
    counts: { ...res.counts, path: (res.counts.path || 0) + workspaceHits },
    total: res.total + workspaceHits,
  };
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function escapeJsonScript(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function renderRedactedHtml(value) {
  return escapeHtml(value).replace(/\[(secret|email|iban|phone|workspace|local-path|lan-ip)\]/g, '<mark>[$1]</mark>');
}

function shareSlug(title) {
  const clean = String(title || 'shared-chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return clean || 'shared-chat';
}

/**
 * Renders a standalone, zero-dependency, inert HTML transcript (Ink/Paper Liquid Glass theme)
 * that opens in any browser with zero network requests and embeds the canonical `.clanker-share`
 * JSON bundle for one-click download and re-import into Clanker Controller.
 */
function shareHtml(bundle) {
  const title = String(bundle?.title || 'Shared chat').replace(/[\r\n]+/g, ' ').slice(0, 200);
  const turns = Array.isArray(bundle?.turns) ? bundle.turns : [];
  const slug = shareSlug(title);
  const turnCount = turns.length;
  const turnsHtml = turns.map((turn, index) => {
    const items = turn.map(item => {
      const role = Object.hasOwn(LABELS, item.role) ? item.role : 'assistant';
      const roleLabel = LABELS[role];
      const meta = item.label ? ` · ${renderRedactedHtml(item.label)}` : '';
      const body = renderRedactedHtml(item.text || '');
      if (role === 'tool' || role === 'thought' || role === 'attachment') {
        return `      <details class="item item-${role}">
        <summary class="item-head"><span class="role">${escapeHtml(roleLabel)}</span><span class="meta">${meta}</span></summary>
        <pre class="item-body">${body}</pre>
      </details>`;
      }
      return `      <article class="item item-${role}">
        <div class="item-head"><span class="role">${escapeHtml(roleLabel)}</span><span class="meta">${meta}</span></div>
        <div class="item-body">${body}</div>
      </article>`;
    }).join('\n');
    return `    <section class="turn" aria-label="Turn ${index + 1}">
      <div class="turn-head">Turn ${index + 1}</div>
${items}
    </section>`;
  }).join('\n');

  const safeBundle = {
    format: 'clanker-share',
    version: 1,
    title,
    turns: turns.map(turn => turn.map(item => ({
      role: item.role,
      text: item.text,
      ...(item.label ? { label: item.label } : {}),
    }))),
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
  <title>${escapeHtml(title)} — Clanker Share</title>
  <style>
    :root {
      --bg: #0f1014; --surface: rgba(24, 27, 36, 0.84); --surface-2: rgba(32, 36, 48, 0.72);
      --user: rgba(138, 203, 255, 0.11); --user-border: rgba(138, 203, 255, 0.28);
      --ink: #ecebe7; --ink-soft: #9e9d96; --hairline: rgba(255, 255, 255, 0.1);
      --accent: #ffa66b; --mark-bg: rgba(255, 166, 107, 0.18); --mark-ink: #ffd0ad;
      --sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color-scheme: dark;
    }
    html.paper {
      --bg: #f4f2ec; --surface: rgba(255, 255, 255, 0.88); --surface-2: rgba(241, 238, 230, 0.9);
      --user: rgba(196, 85, 42, 0.08); --user-border: rgba(196, 85, 42, 0.24);
      --ink: #16161a; --ink-soft: #5f5e5a; --hairline: rgba(16, 16, 20, 0.11);
      --accent: #c4552a; --mark-bg: rgba(196, 85, 42, 0.14); --mark-ink: #8f3715;
      color-scheme: light;
    }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--ink); font: 400 14.5px/1.6 var(--sans); -webkit-font-smoothing: antialiased; }
    .bar { position: sticky; top: 0; z-index: 10; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 20px; border-bottom: 1px solid var(--hairline); background: var(--surface); backdrop-filter: blur(18px); }
    .brand { font-weight: 700; letter-spacing: -0.02em; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; }
    .pill { font: 500 11.5px var(--mono); color: var(--ink-soft); padding: 2px 8px; border-radius: 999px; border: 1px solid var(--hairline); }
    .spacer { flex: 1; }
    .btn { border: 1px solid var(--hairline); background: var(--surface-2); color: var(--ink); font: 500 12.5px var(--sans); padding: 6px 11px; border-radius: 9px; cursor: pointer; }
    .btn:hover { border-color: var(--accent); }
    .btn-primary { border-color: var(--accent); color: var(--accent); }
    main { max-width: 820px; margin: 0 auto; padding: 28px 18px 64px; }
    h1 { margin: 0 0 6px; font-size: clamp(22px, 3vw, 28px); letter-spacing: -0.025em; line-height: 1.2; }
    .sub { margin: 0 0 24px; color: var(--ink-soft); font-size: 13px; }
    .turn { margin-bottom: 22px; display: flex; flex-direction: column; gap: 10px; }
    .turn-head { font: 600 11px var(--mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--ink-soft); padding-left: 4px; }
    .item { border: 1px solid var(--hairline); border-radius: 14px; background: var(--surface); padding: 13px 16px; }
    .item-user { background: var(--user); border-color: var(--user-border); }
    .item-tool, .item-thought, .item-attachment { background: var(--surface-2); padding: 10px 14px; }
    .item-head { font: 600 12px var(--sans); color: var(--ink-soft); margin-bottom: 6px; display: flex; align-items: center; gap: 4px; }
    details.item > summary.item-head { margin-bottom: 0; cursor: pointer; list-style: none; }
    details.item[open] > summary.item-head { margin-bottom: 8px; }
    details.item > summary.item-head::before { content: "▸ "; font-size: 11px; opacity: 0.8; }
    details.item[open] > summary.item-head::before { content: "▾ "; }
    .item-body { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: var(--sans); }
    pre.item-body { font: 400 12.5px/1.5 var(--mono); overflow-x: auto; }
    mark { background: var(--mark-bg); color: var(--mark-ink); padding: 0 4px; border-radius: 4px; font: 500 12px var(--mono); }
    footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid var(--hairline); color: var(--ink-soft); font-size: 12px; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  </style>
</head>
<body>
  <header class="bar">
    <span class="brand">Clanker Share</span>
    <span class="pill">${turnCount} ${turnCount === 1 ? 'turn' : 'turns'}</span>
    <span class="pill">Read-only · Inert</span>
    <span class="spacer"></span>
    <button class="btn" id="themeBtn" type="button">Paper</button>
    <button class="btn" id="copyBtn" type="button">Copy Markdown</button>
    <button class="btn btn-primary" id="downloadBtn" type="button">Download .clanker-share</button>
  </header>
  <main>
    <h1>${renderRedactedHtml(title)}</h1>
    <p class="sub">Exported from Clanker Controller. All markup, scripts, and links in this transcript are rendered as plain inert text.</p>
${turnsHtml}
    <footer>
      <span>Open the downloaded <code>.clanker-share</code> file in Clanker Controller to fork this conversation.</span>
      <span id="status" role="status" aria-live="polite"></span>
    </footer>
  </main>
  <script type="application/json" id="clanker-share-bundle">${escapeJsonScript(safeBundle)}</script>
  <script>
    (() => {
      const root = document.documentElement;
      const themeBtn = document.getElementById('themeBtn');
      const copyBtn = document.getElementById('copyBtn');
      const downloadBtn = document.getElementById('downloadBtn');
      const status = document.getElementById('status');
      const rawJson = document.getElementById('clanker-share-bundle').textContent;
      const bundle = JSON.parse(rawJson);
      const setStatus = (msg) => { status.textContent = msg; };
      themeBtn.addEventListener('click', () => {
        const paper = root.classList.toggle('paper');
        themeBtn.textContent = paper ? 'Ink' : 'Paper';
      });
      downloadBtn.addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = ${JSON.stringify(slug + '.clanker-share')};
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus('Downloaded .clanker-share bundle.');
      });
      copyBtn.addEventListener('click', async () => {
        const lines = ['# ' + bundle.title];
        bundle.turns.forEach((turn, i) => {
          lines.push('', '## Turn ' + (i + 1));
          turn.forEach((item) => {
            lines.push('', '### ' + item.role + (item.label ? ' — ' + item.label : ''), '', item.text);
          });
        });
        try {
          await navigator.clipboard.writeText(lines.join('\\n'));
          setStatus('Copied transcript to clipboard.');
        } catch {
          setStatus('Clipboard unavailable in this browser context.');
        }
      });
    })();
  </script>
</body>
</html>
`;
}

/**
 * Runs the audited `buildShare()` redaction boundary first (enforcing `extraRules` by default),
 * then encrypts the resulting bundle locally with AES-256-GCM.
 */
async function buildEncryptedShare(chat, opts: Record<string, any> = {}) {
  const {
    selected,
    turns,
    workspaceDir,
    attachmentsDir,
    extraRules = true,
    replyOnly = false,
    tools = false,
    thoughts = false,
    attachments = false,
  } = opts || {};
  const turnIds = Array.isArray(selected)
    ? selected
    : Array.isArray(turns)
      ? turns
      : [...completedTurns(chat?.messages).keys()];
  const { bundle, omittedAttachments } = await buildShare(
    chat,
    turnIds,
    { replyOnly, tools, thoughts, attachments, extraRules: extraRules !== false },
    { workspaceDir, attachmentsDir },
  );
  const encrypted = encryptSharePayload(bundle);
  return {
    ...encrypted,
    envelope: {
      version: encrypted.version,
      alg: encrypted.alg,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
    },
    bundle,
    omittedAttachments,
  };
}

module.exports = {
  safeText,
  completedTurns,
  buildShare,
  buildEncryptedShare,
  buildPostTurnPreview,
  parseShare,
  readBounded,
  shareMarkdown,
  shareHtml,
  shareSlug,
  forkMessages,
  DEFAULT_SHARE_ENDPOINT,
  encryptSharePayload,
  decryptSharePayload,
  buildShareUrl,
  parseShareUrl,
  uploadEncryptedShare,
  revokeEncryptedShare,
  MAX_BYTES,
};
