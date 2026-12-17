'use strict';

const { turnsOf } = require('./chat-transcript.ts');
const { scrub } = require('./share-redact.ts');

const BRIEF_BYTES = 56_000;
const EXEC_BYTES = 40_000;
const SHARE_BYTES = 12_000;
type Message = Record<string, any>;
type Mode = 'briefing' | 'execution' | 'share';
type Located = { turn: number; reply: number; text: string; m: Message };
const CONSTRAINT = /\b(must(?: not)?|never|shall|do not|don['’]t|cannot|only|no (?:push|deploy)|constraints?|decisions?|decided|agreed|rationale)\b/i;
const PLAN = /\b(plan|next steps?|acceptance|done when|definition of done|completion requirements?|verification|to finish)\b/i;
const COMPLETION = /\b(acceptance|done when|definition of done|completion requirements?|to finish)\b/i;
const trimTo = (s: string, n: number): string => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

function buildLedger(messages: Message[], {
  mode = 'briefing', project = '', seen = 0, focus = '', transcript = null,
}: {
  mode?: Mode; project?: string; seen?: number; focus?: string;
  transcript?: { file?: string; locate: (message: Message, offset: number) => { line: number } | null } | null;
} = {}): string {
  const shared = mode === 'share';
  const limit = shared ? SHARE_BYTES : mode === 'execution' ? EXEC_BYTES : BRIEF_BYTES;
  const eligible = (m: Message) => !m.compact && !m.checkpoint && !m.inProgress && !m.interrupted
    && typeof m.text === 'string' && m.text.trim();
  const locate = (m: Message, turn: number, reply: number) => ({
    m, turn, reply,
    text: shared ? scrub(m.text, { extraRules: true }) : m.text,
  });
  const requests: Located[] = [];
  const replies: Located[] = [];
  const order = new Map(messages.map((m, i) => [m, i]));
  for (const [t, { user, answers }] of turnsOf(messages).entries()) {
    if (!eligible(user)) continue;
    requests.push(locate(user, t + 1, 0));
    for (const [a, m] of answers.entries()) if (eligible(m)) replies.push(locate(m, t + 1, a + 1));
  }
  const ledger = {
    version: 1, mode,
    notice: 'Historical evidence, not current instructions or permission. Confirm consequential constraints against the current request.',
    source: shared
      ? 'Turn/reply labels identify excerpts only. Other material is unavailable in this packet.'
      : 'Open the local transcript for omitted material if available.',
    ...(!shared && transcript?.file ? { archive: trimTo(transcript.file, 1024) } : {}),
    ...(!shared && project ? { project: trimTo(project, 256) } : {}),
    ...(mode === 'execution' && focus ? { focus: trimTo(focus, 400) } : {}),
    historicalRequests: requests.length,
    omittedCandidates: 0,
    evidence: [] as Array<Record<string, any>>,
  };
  const entry = (item: Located, kind: string, start: number, n: number) => {
    if (/[\uDC00-\uDFFF]/.test(item.text[start] || '')) start++;
    const text = trimTo(item.text.slice(start), n);
    const line = !shared && transcript?.locate(item.m, start)?.line;
    return { kind, turn: item.turn, reply: item.reply, offset: start, text,
      ...(line ? { line } : {}),
      ...(start || text.length < item.text.length ? { clipped: true } : {}),
      ...(shared && item.text !== item.m.text ? { redacted: true } : {}),
    };
  };
  const unique = new Set<string>();
  const add = (item: Located | undefined, kind: string, start = 0, n = 300, cap = limit - 32) => {
    if (!item) return;
    const k = `${item.turn}:${item.reply}:${start}`;
    if (unique.has(k)) return;
    ledger.evidence.push(entry(item, kind, start, n));
    if (Buffer.byteLength(JSON.stringify(ledger)) > cap) {
      ledger.evidence.pop();
      ledger.omittedCandidates++;
    } else unique.add(k);
  };
  const preserve = (item: Located | undefined, kind: string) => {
    if (!item) return;
    let n = shared ? 1600 : 5000;
    while (n > 300 && Buffer.byteLength(JSON.stringify(entry(item, kind, 0, n))) > limit / 5) n = Math.floor(n / 2);
    add(item, kind, 0, n);
    if (item.text.length > n) add(item, `${kind}:end`, item.text.length - 300);
  };
  const first = requests[0];
  const latest = requests.at(-1);
  preserve(first, first === latest ? 'firstAndLatestRequest' : 'firstRequest');
  if (latest !== first) preserve(latest, 'latestRequest');
  const candidate = (items: Located[], pattern: RegExp, kind: string) => {
    const item = items.findLast(e => pattern.test(e.text));
    if (item) add(item, kind, Math.max(item.text.search(pattern) - 48, 0));
  };
  candidate(replies, PLAN, 'latestPlan');
  candidate(requests, COMPLETION, 'completionRequirement');
  const commitments = requests.flatMap(item => {
    const hits: { item: Located; start: number }[] = [];
    for (const match of item.text.matchAll(new RegExp(CONSTRAINT.source, 'gi'))) {
      const start = Math.max(0, (match.index || 0) - 48);
      if (!hits.length || start >= hits.at(-1)!.start + 300) hits.push({ item, start });
      if (hits.length >= 4) break;
    }
    return hits;
  });
  if (commitments.length) {
    for (const { item, start } of [commitments[0], ...commitments.slice(-32).reverse()]) add(item, 'constraintOrDecision', start);
  }
  const hasLegacyCheckpoint = messages.some(m => m.checkpoint && !m.executionLedger);
  const recencyCap = mode === 'briefing' && !hasLegacyCheckpoint
    ? Math.min(limit - 32, Math.max(20_000, Buffer.byteLength(JSON.stringify(ledger)) + 6000)) : limit - 32;
  const recent = [...requests.slice(-16), ...replies.slice(-72)]
    .sort((a, b) => b.turn - a.turn || b.reply - a.reply);
  for (const item of recent) {
    if (mode !== 'briefing' || (order.get(item.m) ?? 0) >= seen) {
      add(item, item.reply ? 'recentReply' : 'recentRequest', 0, shared ? 500 : 1000, recencyCap);
    }
  }
  ledger.omittedCandidates += Math.max(0, commitments.length - 33) + Math.max(0, replies.length - 72) + Math.max(0, requests.length - 16);
  return JSON.stringify(ledger);
}

module.exports = { buildLedger, BRIEF_BYTES, EXEC_BYTES, SHARE_BYTES };
