'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { scrub, scrubWithStats } = require('./share-redact');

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

async function buildShare(chat, selected, options, { workspaceDir, attachmentsDir } = {}) {
  const ids = new Set(Array.isArray(selected) ? selected : []);
  const turns = [];
  let omittedAttachments = 0;
  let bytes = 0;
  for (const [id, messages] of completedTurns(chat.messages)) {
    if (!ids.has(id)) continue;
    const turn = [];
    const add = (role, text, label = '') => {
      if (!text && role !== 'user' && role !== 'assistant') return;
      if (typeof text === 'string' && Buffer.byteLength(text) > MAX_BYTES) throw new Error('A message exceeds the share size limit. Select fewer details.');
      const item = { role, text: safeText(text, workspaceDir), ...(label ? { label: safeText(label, workspaceDir) } : {}) };
      bytes += Buffer.byteLength(JSON.stringify(item)) + 2;
      if (bytes > MAX_BYTES || turn.length >= 1000) throw new Error('This share is too large. Select fewer turns or details.');
      turn.push(item);
    };
    const replyOnly = options?.replyOnly === true;
    const extraRules = options?.extraRules === true;
    for (const message of messages) {
      if (message.role === 'user') {
        if (!replyOnly) {
          add('user', message.text);
          if (options.attachments === true) {
            for (const file of message.attachments || []) {
              const text = await textAttachment(file, attachmentsDir);
              if (text === null) omittedAttachments++;
              else add('attachment', text, path.basename(file).replace(/^\d+_/, ''));
            }
          }
        }
      } else if (message.role === 'assistant' && !message.compact) add('assistant', extraRules ? safeText(message.text, workspaceDir, { extraRules: true }) : message.text);
      else if (!replyOnly && message.role === 'thought' && options.thoughts === true && message.done !== false) add('thought', message.text);
      else if (!replyOnly && message.role === 'tool' && options.tools === true && message.done !== false) {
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
  const bundle = { format: 'clanker-share', version: 1, title: safeText(chat.title || 'Shared chat', workspaceDir).slice(0, 200), turns };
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

module.exports = { safeText, completedTurns, buildShare, buildPostTurnPreview, parseShare, readBounded, shareMarkdown, forkMessages, MAX_BYTES };
