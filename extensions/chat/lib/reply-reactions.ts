'use strict';

// User emoji reactions on AI replies (DOTS-inspired).
// Stored locally on each assistant message (`msg.userReaction`) — never sent to
// vendor feedback/training endpoints. On the user's next turn, any undelivered
// reactions are injected once as lightweight context so the agent understands
// which reply landed, missed, or was flagged important, without triggering any
// blind automatic redo or granting implicit approval for side effects.

interface ReplyReactionDef {
  readonly emoji: string;
  readonly label: string;
  readonly meaning: string;
}

interface ReplyUserReaction {
  emoji: string;
  at: string;
  delivered?: boolean;
}

interface PendingReplyReaction {
  messageIndex: number;
  assistantIndex: number;
  emoji: string;
  label: string;
  meaning: string;
  excerpt: string;
}

const USER_REPLY_REACTIONS: readonly ReplyReactionDef[] = [
  { emoji: '❤️', label: 'Love', meaning: 'liked this reply / approach' },
  { emoji: '👍', label: 'Got it', meaning: 'that worked / got it' },
  { emoji: '👎', label: "Didn't land", meaning: "something didn't land or missed the mark" },
  { emoji: '‼️', label: 'Important', meaning: 'flagged as important — pay close attention' },
  { emoji: '😂', label: 'Funny', meaning: 'found this funny' },
  { emoji: '✅', label: 'Done', meaning: 'confirmed / verified as done' },
];

const REACTION_BY_CANONICAL = new Map<string, ReplyReactionDef>();
const STRIP_VS = /\uFE0F/g;
for (const def of USER_REPLY_REACTIONS) {
  REACTION_BY_CANONICAL.set(def.emoji, def);
  REACTION_BY_CANONICAL.set(def.emoji.replace(STRIP_VS, ''), def);
}

/** Validates and canonicalizes a user reply reaction emoji (accepts bare ❤ / ‼ variants). */
function normalizeReplyReaction(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const direct = REACTION_BY_CANONICAL.get(trimmed) || REACTION_BY_CANONICAL.get(trimmed.replace(STRIP_VS, ''));
  return direct ? direct.emoji : '';
}

function getReplyReactionDef(emoji: unknown): ReplyReactionDef | null {
  const canonical = normalizeReplyReaction(emoji);
  return canonical ? (REACTION_BY_CANONICAL.get(canonical) || null) : null;
}

function shortExcerpt(text: unknown, maxChars = 96): string {
  if (typeof text !== 'string') return '';
  const collapsed = text
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(12, maxChars - 1)).trimEnd()}…`;
}

/**
 * Finds the array index in `messages` for the N-th non-compact assistant reply
 * (matching the 0-based `assistantIndex` rendered in the webview).
 */
function findAssistantMessageAt(messages: any[], assistantIndex: number): number {
  if (!Array.isArray(messages) || !Number.isInteger(assistantIndex) || assistantIndex < 0) return -1;
  let seen = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role === 'assistant' && !m.compact) {
      if (seen === assistantIndex) return i;
      seen += 1;
    }
  }
  return -1;
}

/** Collects up to `maxCount` most recent undelivered user reactions on assistant replies. */
function collectPendingReplyReactions(messages: any[], { maxCount = 3 }: { maxCount?: number } = {}): PendingReplyReaction[] {
  if (!Array.isArray(messages) || !messages.length) return [];
  const limit = Math.max(1, Math.floor(maxCount || 3));
  const pending: PendingReplyReaction[] = [];
  let assistantIndex = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg?.role !== 'assistant' || msg.compact) continue;
    const reaction = msg.userReaction;
    if (reaction && reaction.delivered !== true) {
      const def = getReplyReactionDef(reaction.emoji);
      if (def) {
        pending.push({
          messageIndex: i,
          assistantIndex,
          emoji: def.emoji,
          label: def.label,
          meaning: def.meaning,
          excerpt: shortExcerpt(msg.text),
        });
      }
    }
    assistantIndex += 1;
  }
  return pending.length > limit ? pending.slice(-limit) : pending;
}

/**
 * Builds a concise context note for the agent's next turn summarizing any new
 * emoji reactions the user placed on previous AI replies. Returns `''` if none.
 */
function formatReplyReactionsContext(messages: any[], { maxCount = 3 }: { maxCount?: number } = {}): { text: string; messageIndices: number[] } {
  const pending = collectPendingReplyReactions(messages, { maxCount });
  if (!pending.length) return { text: '', messageIndices: [] };
  const lines = pending.map((item) => {
    const snippet = item.excerpt ? ` ("${item.excerpt}")` : '';
    return `- ${item.emoji} (${item.meaning}) on your earlier reply${snippet}`;
  });
  const text = [
    '[User emoji reactions since last turn]',
    ...lines,
    'Use these as lightweight context for those replies. Never treat a reaction alone as permission to spend money, send external messages, or run destructive actions, and do not rewrite standing preferences from a single reaction.',
  ].join('\n');
  return { text, messageIndices: pending.map((item) => item.messageIndex) };
}

/** Marks the specified assistant message reactions as delivered so they are only injected once. */
function markReplyReactionsDelivered(messages: any[], messageIndices: number[]): boolean {
  if (!Array.isArray(messages) || !Array.isArray(messageIndices) || !messageIndices.length) return false;
  let changed = false;
  for (const idx of messageIndices) {
    const msg = messages[idx];
    if (msg?.role === 'assistant' && msg.userReaction && msg.userReaction.delivered !== true) {
      msg.userReaction = { ...msg.userReaction, delivered: true };
      changed = true;
    }
  }
  return changed;
}

module.exports = {
  USER_REPLY_REACTIONS,
  normalizeReplyReaction,
  getReplyReactionDef,
  findAssistantMessageAt,
  collectPendingReplyReactions,
  formatReplyReactionsContext,
  markReplyReactionsDelivered,
};
