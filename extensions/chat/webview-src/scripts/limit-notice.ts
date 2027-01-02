// Is this reply the model saying its usage limit is used up? Shared by the chat window (it offers "Send continue when the
// limit resets") and the extension (queued prompts then wait for the reset instead of all failing one after another).
(function (root) {
  'use strict';

  const LIMIT_RE = /\b(usage|session|weekly|daily|rate)\s+limit\b|hit your .{0,24}limit|limit (reached|exceeded)|quota (reached|exceeded|exhausted)|exhausted (your|the) .{0,24}(quota|limit)|RESOURCE_EXHAUSTED|out of (usage|credits)/i;

  function isLimitNotice(raw) {
    const text = String(raw || '').trim();
    const lastLine = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1) || '';
    return lastLine.length > 0 && lastLine.length <= 400 && /^(?:(?:claude|codex|gemini) error:\s*)?(?:you['\u2019]ve hit your (?:session|usage|weekly|daily|\d+[-\u2011\u2013 ]hour) limit\b|(?:(?:usage|session|weekly|daily|rate)\s+)?limit (?:reached|exceeded)\b|(?:(?:individual|third[- ]party)\s+)?quota (?:reached|exceeded|exhausted)\b|RESOURCE_EXHAUSTED\b|(?:you(?: are|'re) )?out of (?:usage|credits)\b)/i.test(lastLine);
  }

  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const WALL_CLOCK_RE = /\b(?:try again|resets?)\s+(?:at\s+|on\s+)?(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(?:at\s+)?)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\((UTC|GMT)\))?/i;
  const TRY_AGAIN_IN_RE = /\btry again in\s+(?:(\d+)\s*(?:days?|d)\s*)?(?:(\d+)\s*(?:hours?|hrs?|h)\s*)?(?:(\d+)\s*(?:minutes?|mins?|m)\s*)?(?:(\d+)\s*(?:seconds?|secs?|s))?/i;
  const MINUTE_ROLLOVER_MS = 60_000;

  // agy says when its pool comes back: "... Individual quota reached. Resets in 4h43m1s." Milliseconds from the notice, or null.
  function resetsInMs(raw) {
    const m = /\bresets? in\s+(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?/i.exec(String(raw || ''));
    if (!m || !(m[1] || m[2] || m[3] || m[4])) return null;
    return ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3] || 0)) * 60000 + Number(m[4] || 0) * 1000;
  }

  // Parses both relative ("Resets in 4h43m1s") and wall-clock ("try again at 6:13 PM", "resets 3pm", "resets Jan 2 at 3pm")
  // limit notices into an absolute Unix timestamp in ms, or null if the notice names no reset time.
  function resetsAtMs(raw, referenceMs = Date.now()) {
    const text = String(raw || '');
    const ref = Number.isFinite(Number(referenceMs)) ? Number(referenceMs) : Date.now();
    const rel = resetsInMs(text);
    if (rel !== null) return ref + rel;
    const relTry = TRY_AGAIN_IN_RE.exec(text);
    if (relTry && (relTry[1] || relTry[2] || relTry[3] || relTry[4])) {
      return ref + ((Number(relTry[1] || 0) * 24 + Number(relTry[2] || 0)) * 60 + Number(relTry[3] || 0)) * 60000 + Number(relTry[4] || 0) * 1000;
    }
    const m = WALL_CLOCK_RE.exec(text);
    if (!m) return null;
    const [, monStr, dayStr, hourStr, minStr, ampm, tz] = m;
    if (!ampm && minStr === undefined) return null; // avoid matching bare numbers like "resets 5"
    let hour = Number(hourStr);
    const minute = minStr === undefined ? 0 : Number(minStr);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    if (ampm) {
      if (hour < 1 || hour > 12) return null;
      const pm = ampm.toLowerCase() === 'pm';
      hour = hour === 12 ? (pm ? 12 : 0) : (pm ? hour + 12 : hour);
    } else if (hour < 0 || hour > 23) {
      return null;
    }
    const utc = Boolean(tz);
    const base = new Date(ref);
    const makeTs = (year: number, month: number, day: number) => utc
      ? Date.UTC(year, month, day, hour, minute, 0, 0)
      : new Date(year, month, day, hour, minute, 0, 0).getTime();
    let ts: number;
    if (monStr && dayStr) {
      const month = MONTHS.indexOf(monStr.slice(0, 3).toLowerCase());
      const day = Number(dayStr);
      if (month < 0 || !Number.isInteger(day) || day < 1 || day > 31) return null;
      const year = utc ? base.getUTCFullYear() : base.getFullYear();
      ts = makeTs(year, month, day);
      if (ts <= ref - 86_400_000) ts = makeTs(year + 1, month, day);
    } else {
      const year = utc ? base.getUTCFullYear() : base.getFullYear();
      const month = utc ? base.getUTCMonth() : base.getMonth();
      const day = utc ? base.getUTCDate() : base.getDate();
      ts = makeTs(year, month, day);
      if (ts <= ref - MINUTE_ROLLOVER_MS) ts = makeTs(year, month, day + 1);
    }
    if (!Number.isFinite(ts)) return null;
    return ts + MINUTE_ROLLOVER_MS;
  }

  function limitActive(raw: unknown, at: number | string = Date.now(), now = Date.now()) {
    const parsedAt = Date.parse(String(at));
    const ref = Number.isFinite(parsedAt) ? parsedAt : Number(at);
    const resetAt = resetsAtMs(raw, Number.isFinite(ref) ? ref : Date.now());
    return resetAt === null ? null : resetAt > now;
  }

  const api = { isLimitNotice, LIMIT_RE, resetsInMs, resetsAtMs, limitActive };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.limitNotice = api;
})(typeof window !== 'undefined' ? window : globalThis);
