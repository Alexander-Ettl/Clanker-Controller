(function (root) {
  'use strict';

  const DAY = 864e5;
  const RELATIVE_HOURS = 3;
  const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  const MONTH = { month: 'short' };
  const formatters = new Map();
  function formatDate(date, locale, options) {
    if (Number.isNaN(date.getTime())) return 'Invalid Date';
    const key = JSON.stringify([locale, options]);
    let formatter = formatters.get(key);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, options);
      if (formatters.size >= 32) formatters.delete(formatters.keys().next().value);
      formatters.set(key, formatter);
    }
    return formatter.format(date);
  }

  function daysAgo(at, now) {
    return Math.round((startOfDay(new Date(now)) - startOfDay(new Date(at))) / DAY);
  }

  /**
   * @param {string|number|Date} when
   * @param {{ now?: number, locale?: string, hourCycle?: string, compact?: boolean }} [options] hourCycle: 'h23' | 'h12' | undefined (the locale's own);
   *   compact: the short form for the narrow rail ("4 min ago", "Yesterday", "Sep 28", "Sep 2025"), no clock on older days
   */
  function chatTime(when: string | number | Date, { now = Date.now(), locale, hourCycle, compact = false }: { now?: number; locale?: string; hourCycle?: Intl.DateTimeFormatOptions['hourCycle']; compact?: boolean } = {}) {
    const at = new Date(when).getTime();
    if (Number.isNaN(at)) return '';
    const minutes = Math.max(0, Math.floor((now - at) / 60000));
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return compact ? `${minutes} min ago` : plural(minutes, 'minute');
    if (minutes < RELATIVE_HOURS * 60) return compact ? `${Math.floor(minutes / 60)} hr ago` : plural(Math.floor(minutes / 60), 'hour');
    const date = new Date(at);
    const clock = formatDate(date, locale, { hour: '2-digit', minute: '2-digit', ...(hourCycle ? { hourCycle } : {}) });
    const days = daysAgo(at, now);
    if (days <= 0) return clock;
    if (days === 1) return compact ? 'Yesterday' : `Yesterday, ${clock}`;
    if (compact) return formatDate(date, locale, now - at >= 365 * DAY ? { ...MONTH, year: 'numeric' } : { ...MONTH, day: 'numeric' });
    if (now - at >= 365 * DAY) return formatDate(date, locale, { month: 'short', day: 'numeric', year: 'numeric' });
    return `${formatDate(date, locale, { month: 'short', day: 'numeric' })}, ${clock}`;
  }

  function messageTime(when: string | number | Date, { now = Date.now(), locale, hourCycle }: { now?: number; locale?: string; hourCycle?: Intl.DateTimeFormatOptions['hourCycle'] } = {}) {
    const at = new Date(when).getTime();
    if (Number.isNaN(at)) return '';
    const date = new Date(at);
    const clock = formatDate(date, locale, { hour: '2-digit', minute: '2-digit', ...(hourCycle ? { hourCycle } : {}) });
    const days = daysAgo(at, now);
    if (days <= 0) return clock;
    if (days === 1) return `Yesterday, ${clock}`;
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return `${formatDate(date, locale, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })}, ${clock}`;
  }

  function chatDayGroup(when: string | number | Date, { now = Date.now(), locale }: { now?: number; locale?: string } = {}) {
    const at = new Date(when).getTime();
    if (Number.isNaN(at)) return '';
    const days = daysAgo(at, now);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return 'Last 7 days';
    if (days < 30) return 'Last 30 days';
    const date = new Date(at);
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return formatDate(date, locale, sameYear ? { month: 'long' } : { month: 'long', year: 'numeric' });
  }

  /** The time of day in the user's clock format (24h, 12h or the language's own), with any further date parts in `extra`. */
  function clockTime(when: string | number | Date, extra: Intl.DateTimeFormatOptions = {}) {
    const prefs = root.TIME_PREFS || {};
    const hourCycle = ({ '24h': 'h23', '12h': 'h12' } as const)[prefs.timeFormat || '24h'];
    return formatDate(new Date(when), prefs.locale, { ...extra, hour: '2-digit', minute: '2-digit', ...(hourCycle ? { hourCycle } : {}) });
  }

  const api = { chatTime, chatDayGroup, messageTime, formatDate, clockTime };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.chatTime = api;
})(typeof window !== 'undefined' ? window : globalThis);
