'use strict';

// A chat that runs on another computer: what its hub has saved, brought into this chat's own form. The hub is the only
// writer, so nothing here decides who is right. The hub's record wins; what only this computer knows (an unsent message,
// the local paths of attachments) is kept.

const { RECORDED_OUTPUT_CHARS } = require('./chat-transcript.ts');

type Json = Record<string, any>;

/** The steps and thoughts of a reply, each at its place in the text, as the separate entries a chat keeps them in. */
function stepEntries(reply: Json, { done = true, agent = reply.agent }: { done?: boolean; agent?: string } = {}): Json[] {
  const tools = (reply.tools || []).map((tool: Json) => {
    const { offset = 0, done: ended, error, output, exitCode, ...rest } = tool;
    const event: Json = { type: 'tool_start', ...rest, ...(agent ? { agent } : {}) };
    if (typeof output === 'string') event.output = output.slice(0, RECORDED_OUTPUT_CHARS);
    if (Number.isInteger(exitCode)) event.exitCode = exitCode;
    return { role: 'tool', event, offset, done: Boolean(ended) || done, ...(ended ? { error: Boolean(error) } : {}), ...(!ended && done ? { interrupted: true } : {}) };
  });
  const thoughts = (reply.thoughts || []).map((text: string, i: number) => (
    { role: 'thought', text, offset: reply.thoughtOffsets?.[i] ?? 0, done: true, ...(agent ? { agent } : {}) }));
  // Equal offsets: the thought came first, then the step it led to.
  return [...thoughts, ...tools].filter((entry) => entry.role !== 'thought' || entry.text.trim()).sort((a, b) => a.offset - b.offset);
}

/** The text of a reply plus what went wrong, if the tool reported it apart from the text. */
function replyText(message: Json): string {
  const text = String(message.text || '');
  const error = String(message.error || '').trim();
  if (!error || text.includes(error)) return text;
  const name = String(message.agent || 'agent');
  return `${text}${text ? '\n\n' : ''}${name[0].toUpperCase()}${name.slice(1)} error: ${error}`;
}

function replyEntry(message: Json): Json {
  const entry: Json = { role: 'assistant', id: message.id, text: replyText(message), agent: message.agent, at: message.at, remote: true };
  for (const key of ['modelId', 'modelLabel', 'usage', 'interrupted', 'durationMs']) if (message[key] !== undefined) entry[key] = message[key];
  if (message.costUsd > 0) entry.apiCost = { usd: message.costUsd, source: 'reported', model: message.model };
  return entry;
}

function userEntry(message: Json): Json {
  return { role: 'user', id: message.id, text: message.text, at: message.at, ...(message.from ? { from: message.from } : {}), ...(message.fromOthers ? { fromOthers: true } : {}), ...(message.planMode ? { planMode: true } : {}), ...(message.steer ? { steer: true } : {}) };
}

const isStep = (entry: Json | undefined): boolean => entry?.role === 'tool' || entry?.role === 'thought';

/** One past the last step that belongs to the message at `index`. */
function blockEnd(messages: Json[], index: number): number {
  let end = index + 1;
  while (isStep(messages[end])) end++;
  return end;
}

/**
 * Brings the hub's messages into `chat.messages`. The running reply is left alone: its text arrives live, and an older
 * copy must not replace it. Returns whether anything changed.
 */
function mergeMessages(chat: Json, theirs: Json[], liveTurnId: string | null = null): boolean {
  const mine: Json[] = chat.messages;
  const known = new Map<string, Json>(mine.filter((entry) => entry.id).map((entry) => [entry.id, entry]));
  let at = theirs.some((message) => known.has(message.id)) ? 0 : mine.length;
  let changed = false;
  for (const message of theirs) {
    if (!message?.id || (message.role !== 'user' && message.role !== 'assistant')) continue;
    const existing = known.get(message.id);
    if (!existing) {
      if (message.role === 'assistant' && message.inProgress && message.id === liveTurnId) continue;
      const entries = message.role === 'user' ? [userEntry(message)] : [replyEntry(message), ...stepEntries(message)];
      mine.splice(at, 0, ...entries);
      at += entries.length;
      changed = true;
      continue;
    }
    const index = mine.indexOf(existing);
    at = Math.max(at, blockEnd(mine, index));
    if (message.role !== 'assistant' || message.inProgress || message.id === liveTurnId) continue;
    if (!existing.inProgress) {
      if (existing.text || !replyText(message)) continue; // whatever ended it was not shown
      existing.text = replyText(message);
      changed = true;
      continue;
    }
    // It ended while nobody here was listening.
    const entries = [{ ...existing, ...replyEntry(message) }, ...stepEntries(message)];
    for (const key of ['inProgress', 'hostPid']) delete entries[0][key];
    const end = blockEnd(mine, index);
    mine.splice(index, end - index, ...entries);
    at = index + entries.length;
    changed = true;
  }
  return changed;
}

/** Puts the state the hub had when this computer connected into the running reply. */
function showSnapshot(chat: Json, reply: Json, snapshot: Json): void {
  const index = chat.messages.indexOf(reply);
  if (index < 0) return;
  reply.text = String(snapshot.text || '');
  if (snapshot.model && !reply.model) reply.model = snapshot.model;
  const steps = stepEntries({ ...snapshot, agent: reply.agent }, { done: false });
  chat.messages.splice(index + 1, blockEnd(chat.messages, index) - index - 1, ...steps);
}

/** What the hub needs to know of a chat that started here. Its own ids stay with the messages from now on. */
function messagesForHub(chat: Json, newId: () => string): Json[] {
  const out: Json[] = [];
  for (const entry of chat.messages) {
    if ((entry.role !== 'user' && entry.role !== 'assistant') || entry.inProgress || entry.failed) continue;
    const text = String(entry.compactContext && entry.checkpoint ? entry.text : entry.text || '').trim();
    if (!text) continue;
    entry.id ||= newId();
    out.push({ id: entry.id, role: entry.role, text, at: entry.at, ...(entry.fromOthers ? { fromOthers: true } : {}), ...(entry.from ? { from: entry.from } : {}), ...(entry.agent ? { agent: entry.agent } : {}), ...(entry.modelLabel ? { modelLabel: entry.modelLabel } : {}) });
  }
  return out;
}

interface QueuePlan { send: Json[]; put: Json[]; remove: string[]; order: string[] | null; paused: boolean | null }

/** What a waiting message says, without what only this computer's list needs. */
const queueKey = (turn: Json): string => JSON.stringify([turn.text, turn.modelId || '', Boolean(turn.planMode), (turn.attachments || []).length, Boolean(turn.editing || turn.scheduling), Boolean(turn.pauseBefore), Number(turn.notBefore) || 0]);

/** Whether a queued turn should run in `currentPlaceKey` (`null` = this computer, `'cloud'`, or a node id). */
const turnMatchesPlace = (turn: Json, currentPlaceKey: string | null | undefined): boolean => {
  if (!turn?.placeId) return true;
  const want = turn.placeId === 'here' ? null : String(turn.placeId);
  return want === (currentPlaceKey || null);
};

/** What has to be asked of the hub so that its queue becomes the one shown here. `sent` is what it was last told, by id. */
function planQueue(queue: Json[], paused: boolean, sent: Map<string, string>, hub: { order: string[]; paused: boolean }, currentPlaceKey?: string | null): QueuePlan {
  const allWaiting = queue.filter((turn) => turn.queued && !turn.questionAnswer);
  // Stop at the first queued prompt assigned to another computer so the current hub never runs past a machine switch.
  const waiting: Json[] = [];
  for (const turn of allWaiting) {
    if (currentPlaceKey !== undefined && !turnMatchesPlace(turn, currentPlaceKey)) break;
    waiting.push(turn);
  }
  const ids = waiting.map((turn) => turn.id);
  const there = new Set(hub.order);
  const send = waiting.filter((turn) => !sent.has(turn.id));
  const put = waiting.filter((turn) => there.has(turn.id) && sent.has(turn.id) && sent.get(turn.id) !== queueKey(turn));
  const remove = hub.order.filter((id) => sent.has(id) && !ids.includes(id));
  const after = [...new Set([...hub.order.filter((id) => !remove.includes(id)), ...send.map((turn) => turn.id)])];
  const wanted = ids.filter((id) => after.includes(id));
  return {
    send, put, remove,
    order: wanted.join('\n') === after.filter((id) => ids.includes(id)).join('\n') ? null : wanted,
    paused: paused === hub.paused ? null : paused,
  };
}

/**
 * The queue as the hub has it, keeping what this computer adds to an entry (its title, local attachment paths) and what
 * was changed here and is still on its way. `sent` is brought up to date.
 */
function queueFromHub(items: Json[], mine: Json[], sent: Map<string, string>): Json[] {
  const local = new Map(mine.map((turn) => [turn.id, turn]));
  const list: Json[] = [];
  for (const item of items) {
    let turn = local.get(item.id);
    if (!turn && sent.has(item.id)) continue; // taken back here a moment ago
    const settled = !turn || !sent.has(item.id) || sent.get(item.id) === queueKey(turn);
    if (!turn) {
      turn = { id: item.id, text: item.text, modelId: item.modelId, attachments: [], planMode: Boolean(item.planMode), queued: true, ...(item.from ? { from: item.from } : {}), ...(item.fromOthers ? { fromOthers: true } : {}), ...(Number.isFinite(item.notBefore) ? { notBefore: item.notBefore } : {}), ...(item.fromLimit ? { fromLimit: true } : {}) };
      if (item.pauseBefore) turn.pauseBefore = true;
      // Sent from a phone, so the files are over there and not here.
      if (item.attachments?.length) turn.hubAttachments = item.attachments;
    } else if (settled && (turn.text !== item.text || (Number(turn.notBefore) || 0) !== (Number(item.notBefore) || 0))) {
      // Changed on another device.
      turn = { ...turn, text: item.text, ...(Number.isFinite(item.notBefore) ? { notBefore: item.notBefore } : { notBefore: undefined }), ...(item.fromLimit ? { fromLimit: true } : {}) };
    }
    if (settled) { turn.hubKey = queueKey(turn); sent.set(item.id, turn.hubKey); }
    list.push(turn);
  }
  const there = new Set(items.map((item) => item.id));
  for (const id of [...sent.keys()]) if (!there.has(id)) { sent.delete(id); local.delete(id); }
  // Written here and not there yet: it is on its way.
  return [...list, ...[...local.values()].filter((turn) => !there.has(turn.id))];
}

module.exports = { mergeMessages, showSnapshot, stepEntries, replyEntry, replyText, messagesForHub, planQueue, queueFromHub, queueKey, turnMatchesPlace };
