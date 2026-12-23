'use strict';

// Resolves reply quotes that target a queued or scheduled prompt (`#queued-turn-<id>` / `#queued-scheduled-<id>`)
// once that prompt has run and entered `chat.messages`.

const QUEUED_HEADER_RE = /^(\s*>\s*)\[([^\]]+)\]\(#queued-(turn|scheduled)-([A-Za-z0-9_-]+)\)\s*$/;
const QUEUED_PREFIX_RE = /^Queued(?:\s+prompt)?\s*[:·•-]\s*/i;

function buildQueuedSourceKey(entry: Record<string, any> | null | undefined): string {
  if (!entry || typeof entry !== 'object') return '';
  if (typeof entry.queuedSourceKey === 'string' && /^(?:turn|scheduled):[A-Za-z0-9_-]+$/.test(entry.queuedSourceKey)) {
    return entry.queuedSourceKey;
  }
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return '';
  if (entry.scheduled) return `scheduled:${id}`;
  if (entry.queued) return `turn:${id}`;
  return '';
}

function stripQueuedLabelPrefix(label: string): string {
  const clean = String(label || '').trim().replace(QUEUED_PREFIX_RE, '').trim();
  return clean || 'Previous prompt';
}

function indexDispatchedQueuedPrompts(messages: Array<Record<string, any>> | null | undefined) {
  const byKey = new Map<string, { userIndex: number; msgIndex: number; hasAssistantReply: boolean; label: string }>();
  if (!Array.isArray(messages)) return byKey;
  let userIndex = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || msg.role !== 'user') continue;
    const key = typeof msg.queuedSourceKey === 'string' ? msg.queuedSourceKey : '';
    if (key) {
      let hasAssistantReply = false;
      for (let j = i + 1; j < messages.length; j++) {
        if (messages[j]?.role === 'user') break;
        if (messages[j]?.role === 'assistant' && String(messages[j]?.text || '').trim()) {
          hasAssistantReply = true;
          break;
        }
      }
      byKey.set(key, {
        userIndex,
        msgIndex: i,
        hasAssistantReply,
        label: String(msg.promptTitle || '').trim(),
      });
    }
    userIndex += 1;
  }
  return byKey;
}

/**
 * Rewrites leading `#queued-(turn|scheduled)-<id>` quote headers to `#reply-<userIndex>-0`
 * whenever the referenced prompt has already been dispatched in `messages`.
 * Also returns a short `promptPrefix` tying this follow-up prompt to the earlier prompt's response.
 */
function resolveQueuedReplyReferences(rawText: string, messages: Array<Record<string, any>> | null | undefined) {
  const text = String(rawText || '');
  if (!text.includes('(#queued-')) return { text, promptPrefix: '', resolved: [] };
  const indexed = indexDispatchedQueuedPrompts(messages);
  if (!indexed.size) return { text, promptPrefix: '', resolved: [] };

  const lines = text.split(/\r?\n/);
  const resolved: Array<{ key: string; label: string; userIndex: number; hasAssistantReply: boolean }> = [];
  let inFence = false;
  const out = lines.map((line) => {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    const match = QUEUED_HEADER_RE.exec(line);
    if (!match) return line;
    const [, prefix, rawLabel, kind, id] = match;
    const key = `${kind}:${id}`;
    const target = indexed.get(key);
    if (!target) return line;
    const cleanLabel = stripQueuedLabelPrefix(rawLabel);
    resolved.push({ key, label: cleanLabel, userIndex: target.userIndex, hasAssistantReply: target.hasAssistantReply });
    return `${prefix}[${cleanLabel}](#reply-${target.userIndex}-0)`;
  });

  if (!resolved.length) return { text, promptPrefix: '', resolved: [] };

  const notes = resolved.map((item) => {
    const turnNum = item.userIndex + 1;
    return item.hasAssistantReply
      ? `The user's prompt references their earlier prompt "${item.label}" (turn #${turnNum}) and the assistant's response to it in this conversation.`
      : `The user's prompt references their earlier prompt "${item.label}" (turn #${turnNum}) in this conversation.`;
  });
  return {
    text: out.join('\n'),
    promptPrefix: notes.join('\n'),
    resolved,
  };
}

module.exports = {
  QUEUED_HEADER_RE,
  buildQueuedSourceKey,
  stripQueuedLabelPrefix,
  resolveQueuedReplyReferences,
};
