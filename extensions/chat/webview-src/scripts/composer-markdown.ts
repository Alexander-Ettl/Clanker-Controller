'use strict';

// Shared composer inline markdown & link parser (UMD: window.ComposerMarkdown + Node require).
// Parses metric-neutral live formatting ranges (*italic*, **bold**, ***bold-italic***, `code`, ~~strike~~,
// headings, lists, blockquotes, fenced code blocks, and bare/markdown links with the site they lead to)
// without mutating raw text or conflicting with @mentions, snake_case identifiers, or math expressions.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.ComposerMarkdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, () => {
  interface ReservedRange {
    start: number;
    end: number;
  }

  interface ComposerLineToken {
    start: number;
    end: number;
    kind: 'heading' | 'quote' | 'list' | 'fence' | 'code-block';
    level?: number;
    markerStart: number;
    markerEnd: number;
  }

  interface ComposerInlineToken {
    start: number;
    end: number;
    kind: 'bold' | 'italic' | 'bold-italic' | 'code' | 'strike' | 'link' | 'md-link';
    openEnd: number;
    closeStart: number;
    url?: string;
    isGithub?: boolean;
    /** Lower-case host name, for the site's icon. */
    host?: string;
    originStart?: number;
    originEnd?: number;
    originLabel?: string;
    compactOrigin?: boolean;
    labelStart?: number;
    labelEnd?: number;
  }

  interface ComposerMarkdownResult {
    lines: ComposerLineToken[];
    inline: ComposerInlineToken[];
  }

  // Official GitHub Octocat mark (16x16 viewBox, inherits currentColor).
  const GITHUB_ICON_SVG =
    '<svg class="cm-site-ico" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
    '<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38' +
    ' 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13' +
    '-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66' +
    '.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15' +
    '-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09' +
    ' 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15' +
    ' 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2' +
    ' 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';

  // Tabler Icons Outline "world", MIT, Copyright (c) 2020-2026 Paweł Kuna: a site without an icon of its own.
  const GLOBE_ICON_SVG =
    '<svg class="cm-site-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0M3.6 9h16.8M3.6 15h16.8M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18"/></svg>';

  // Without https:// a name is only a link when its ending is no everyday word, file or property ("done.it", "main.rs", "java.io").
  // The second list needs a path behind it: "youtu.be/x", "socket.io/docs".
  const SURE_ENDINGS = 'com|org|net|edu|gov|dev|ai|de|eu|ch|fr|nl|uk|jp|au|dk|se|cz|tv';
  const PATH_ENDINGS = 'io|app|co|be|me|to|gg|gl|ly|sh|so|xyz|info|site|cloud|page|link|blog|news|us|ca|es|it|at|in|br|no|fi|pt|pl';
  const NAME = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
  const BARE_URL_RE = new RegExp(
    `https?:\\/\\/[^\\s<>]+|\\bwww\\.[^\\s<>]+|\\b(?:${NAME}\\.)+(?:(?:${SURE_ENDINGS})(?![a-z0-9_@(-]|\\.[a-z0-9_])(?::\\d+)?(?:[/?#][^\\s<>]*)?|(?:${PATH_ENDINGS})\\/[^\\s<>]+)`, 'gi');
  const ORIGIN_RE = /^(https?:\/\/)?([^/?#:\s]+)/i;
  const GITHUB_HOST_RE = /^(?:www\.|gist\.)?github\.com$/;
  const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

  /** The part of a link that its site icon covers: "https://", or the name itself where nothing stands before it. */
  function splitOrigin(rawUrl: string): { host: string; isGithub: boolean; originEnd: number; label: string; compact: boolean } | null {
    const match = ORIGIN_RE.exec(String(rawUrl || ''));
    if (!match) return null;
    const host = match[2].toLowerCase(), isGithub = GITHUB_HOST_RE.test(host);
    return match[1]
      ? { host, isGithub, originEnd: match[1].length, label: match[1], compact: false }
      : { host, isGithub, originEnd: match[0].length, label: match[2].replace(/^www\./i, ''), compact: true };
  }

  function originFields(rawUrl: string, at: number): Partial<ComposerInlineToken> {
    const origin = splitOrigin(rawUrl);
    return origin
      ? { host: origin.host, isGithub: origin.isGithub, originStart: at, originEnd: at + origin.originEnd, originLabel: origin.label, compactOrigin: origin.compact }
      : { isGithub: false };
  }

  function normalizeHref(rawUrl: string): string {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return '';
    return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  }

  function trimTrailingUrlPunctuation(raw: string): string {
    let url = raw;
    while (url.length > 0) {
      const last = url[url.length - 1];
      if (last === '.' || last === ',' || last === ';' || last === ':' || last === '!' || last === '?' || last === '\'' || last === '"') {
        url = url.slice(0, -1);
        continue;
      }
      if (last === ')' || last === ']' || last === '}') {
        const open = last === ')' ? '(' : last === ']' ? '[' : '{';
        let opens = 0;
        let closes = 0;
        for (let i = 0; i < url.length; i++) {
          if (url[i] === open) opens++;
          else if (url[i] === last) closes++;
        }
        if (closes > opens) {
          url = url.slice(0, -1);
          continue;
        }
      }
      break;
    }
    return url;
  }

  function overlapsReserved(start: number, end: number, reserved: readonly ReservedRange[]): boolean {
    for (let i = 0; i < reserved.length; i++) {
      const r = reserved[i];
      if (!(end <= r.start || start >= r.end)) return true;
    }
    return false;
  }

  function scanInlineRange(
    text: string,
    rangeStart: number,
    rangeEnd: number,
    reserved: readonly ReservedRange[],
    out: ComposerInlineToken[],
  ): void {
    const line = text.slice(rangeStart, rangeEnd);
    const len = line.length;
    if (!len) return;

    const taken: Array<{ start: number; end: number }> = [];
    const isFree = (s: number, e: number): boolean => {
      if (overlapsReserved(rangeStart + s, rangeStart + e, reserved)) return false;
      for (let i = 0; i < taken.length; i++) {
        if (!(e <= taken[i].start || s >= taken[i].end)) return false;
      }
      return true;
    };
    const claim = (tok: ComposerInlineToken): void => {
      taken.push({ start: tok.start - rangeStart, end: tok.end - rangeStart });
      out.push(tok);
    };

    // 1. Inline code (`...` or ``...``) — highest precedence so code never triggers emphasis or links.
    for (let i = 0; i < len; ) {
      if (line[i] !== '`') { i++; continue; }
      let tickLen = 1;
      while (i + tickLen < len && line[i + tickLen] === '`') tickLen++;
      if (tickLen > 2) { i += tickLen; continue; }
      const delim = '`'.repeat(tickLen);
      let close = line.indexOf(delim, i + tickLen);
      while (close >= 0 && ((close > 0 && line[close - 1] === '`') || (close + tickLen < len && line[close + tickLen] === '`'))) {
        close = line.indexOf(delim, close + 1);
      }
      if (close > i + tickLen) {
        const end = close + tickLen;
        if (isFree(i, end)) {
          claim({
            start: rangeStart + i,
            end: rangeStart + end,
            kind: 'code',
            openEnd: rangeStart + i + tickLen,
            closeStart: rangeStart + close,
          });
          i = end;
          continue;
        }
      }
      i += tickLen;
    }

    // 2. Markdown links [label](https://...)
    const mdLinkRe = /\[([^\]\n]+)\]\((https?:\/\/[^\s)\n]+(?:\([^\s)\n]*\)[^\s)\n]*)*)\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdLinkRe.exec(line))) {
      const s = m.index;
      const e = s + m[0].length;
      if (!isFree(s, e)) continue;
      const label = m[1];
      const url = m[2];
      const urlOffset = s + 1 + label.length + 2; // after `](`
      claim({
        start: rangeStart + s,
        end: rangeStart + e,
        kind: 'md-link',
        openEnd: rangeStart + s + 1,
        closeStart: rangeStart + s + 1 + label.length,
        labelStart: rangeStart + s + 1,
        labelEnd: rangeStart + s + 1 + label.length,
        url: normalizeHref(url),
        ...originFields(url, rangeStart + urlOffset),
      });
    }

    // 3. Bare URLs (https://..., http://..., www...., youtube.com)
    BARE_URL_RE.lastIndex = 0;
    while ((m = BARE_URL_RE.exec(line))) {
      const s = m.index;
      if (s > 0 && /[A-Za-z0-9_@/\\.$-]/.test(line[s - 1])) continue;
      const cleaned = trimTrailingUrlPunctuation(m[0]);
      if (/^(?:https?:\/\/|www\.)/i.test(cleaned) && cleaned.length < 8) continue;
      // Bare http(s):// with no host should not highlight yet while the user is still typing.
      if (/^https?:\/\/[^.\s]*$/i.test(cleaned) && !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?:[:/?#]|$)/i.test(cleaned)) continue;
      const e = s + cleaned.length;
      if (!isFree(s, e)) continue;
      const schemeMatch = /^https?:\/\//i.exec(cleaned);
      claim({
        start: rangeStart + s,
        end: rangeStart + e,
        kind: 'link',
        openEnd: rangeStart + s + (schemeMatch ? schemeMatch[0].length : 0),
        closeStart: rangeStart + e,
        url: normalizeHref(cleaned),
        ...originFields(cleaned, rangeStart + s),
      });
    }

    // 4. Inline emphasis & strikethrough: ***bold-italic***, **bold**, __bold__, ~~strike~~, *italic*, _italic_
    const patterns: ReadonlyArray<{
      kind: 'bold-italic' | 'bold' | 'strike' | 'italic';
      delim: string;
      wordBound: boolean;
    }> = [
      { kind: 'bold-italic', delim: '***', wordBound: false },
      { kind: 'bold', delim: '**', wordBound: false },
      { kind: 'bold', delim: '__', wordBound: true },
      { kind: 'strike', delim: '~~', wordBound: false },
      { kind: 'italic', delim: '*', wordBound: false },
      { kind: 'italic', delim: '_', wordBound: true },
    ];

    for (const pat of patterns) {
      const d = pat.delim;
      const dLen = d.length;
      const ch = d[0];
      for (let i = 0; i < len; ) {
        if (!line.startsWith(d, i)) { i++; continue; }
        // Avoid matching part of a longer run of the same delimiter character (e.g. ** inside ***).
        if (i > 0 && line[i - 1] === ch) { i++; continue; }
        if (i + dLen < len && line[i + dLen] === ch) { i += dLen; continue; }
        // Escaped delimiter (\*) stays literal.
        if (i > 0 && line[i - 1] === '\\') { i += dLen; continue; }
        // Opening delimiter must not be followed by whitespace.
        const nextCh = line[i + dLen];
        if (!nextCh || /\s/.test(nextCh)) { i += dLen; continue; }
        // Underscores require a non-word boundary on the outside so snake_case never formats.
        if (pat.wordBound && i > 0 && WORD_CHAR_RE.test(line[i - 1])) { i += dLen; continue; }

        let close = -1;
        let searchFrom = i + dLen;
        while (searchFrom < len) {
          const idx = line.indexOf(d, searchFrom);
          if (idx < 0) break;
          // Skip escaped or longer delimiter runs.
          if (idx > 0 && line[idx - 1] === '\\') { searchFrom = idx + 1; continue; }
          if (idx > i + dLen && line[idx - 1] === ch) { searchFrom = idx + 1; continue; }
          if (idx + dLen < len && line[idx + dLen] === ch) { searchFrom = idx + dLen; continue; }
          // Closing delimiter must not be preceded by whitespace.
          const prevCh = line[idx - 1];
          if (!prevCh || /\s/.test(prevCh)) { searchFrom = idx + 1; continue; }
          // Underscore closing delimiter requires non-word boundary after.
          const afterClose = line[idx + dLen];
          if (pat.wordBound && afterClose && WORD_CHAR_RE.test(afterClose)) { searchFrom = idx + 1; continue; }
          if (idx > i + dLen) {
            close = idx;
            break;
          }
          searchFrom = idx + 1;
        }

        if (close > i + dLen) {
          const end = close + dLen;
          if (isFree(i, end)) {
            claim({
              start: rangeStart + i,
              end: rangeStart + end,
              kind: pat.kind,
              openEnd: rangeStart + i + dLen,
              closeStart: rangeStart + close,
            });
            i = end;
            continue;
          }
        }
        i += dLen;
      }
    }
  }

  function parseComposerMarkdown(text: string, reserved: readonly ReservedRange[] = []): ComposerMarkdownResult {
    const value = String(text || '');
    const lines: ComposerLineToken[] = [];
    const inline: ComposerInlineToken[] = [];
    if (!value) return { lines, inline };

    let pos = 0;
    let inFence = false;
    while (pos <= value.length) {
      const nl = value.indexOf('\n', pos);
      const lineEnd = nl >= 0 ? nl : value.length;
      const rawLine = value.slice(pos, lineEnd);

      // Fenced code blocks (```)
      const fenceMatch = /^(\s*```.*)$/.exec(rawLine);
      if (fenceMatch) {
        lines.push({
          start: pos,
          end: lineEnd,
          kind: 'fence',
          markerStart: pos,
          markerEnd: lineEnd,
        });
        inFence = !inFence;
      } else if (inFence) {
        lines.push({
          start: pos,
          end: lineEnd,
          kind: 'code-block',
          markerStart: pos,
          markerEnd: pos,
        });
      } else {
        let contentStart = pos;
        const headingMatch = /^(#{1,3})([ \t]+)(?=\S)/.exec(rawLine);
        const quoteMatch = !headingMatch ? /^([ \t]*>[ \t]?)/.exec(rawLine) : null;
        const listMatch = !headingMatch && !quoteMatch ? /^([ \t]*)([-*•]|\d+[.)])([ \t]+)(?=\S)/.exec(rawLine) : null;

        if (headingMatch) {
          const markerEnd = pos + headingMatch[1].length + headingMatch[2].length;
          lines.push({
            start: pos,
            end: lineEnd,
            kind: 'heading',
            level: headingMatch[1].length,
            markerStart: pos,
            markerEnd,
          });
          contentStart = markerEnd;
        } else if (quoteMatch) {
          const markerEnd = pos + quoteMatch[1].length;
          lines.push({
            start: pos,
            end: lineEnd,
            kind: 'quote',
            markerStart: pos,
            markerEnd,
          });
          contentStart = markerEnd;
        } else if (listMatch) {
          const markerStart = pos + listMatch[1].length;
          const markerEnd = markerStart + listMatch[2].length;
          lines.push({
            start: pos,
            end: lineEnd,
            kind: 'list',
            markerStart,
            markerEnd,
          });
          contentStart = markerEnd + listMatch[3].length;
        }

        if (contentStart < lineEnd) {
          scanInlineRange(value, contentStart, lineEnd, reserved, inline);
        }
      }

      if (nl < 0) break;
      pos = nl + 1;
    }

    inline.sort((a, b) => a.start - b.start);
    return { lines, inline };
  }

  return {
    GITHUB_ICON_SVG,
    GLOBE_ICON_SVG,
    splitOrigin,
    parseComposerMarkdown,
  };
});
