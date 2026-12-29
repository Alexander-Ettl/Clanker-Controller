(() => {
  interface TypingAssistPrefs {
    spelling?: boolean;
    grammar?: boolean;
    suggestions?: boolean;
    prediction?: string;
    [key: string]: any;
  }

  interface TypingAssistIssue {
    start: number;
    end: number;
    word?: string;
    grammar?: string;
    suggestions?: string[];
    [key: string]: any;
  }

  interface TypingAssistDecoration {
    start: number;
    end: number;
    kind?: string;
    [key: string]: any;
  }

  interface TypingAssistOptions {
    input: HTMLTextAreaElement;
    composer: HTMLElement;
    post: (msg: Record<string, any>) => void;
    chat: () => string | null | undefined;
    project: () => { id?: string; name?: string } | null | undefined;
    menusOpen: () => boolean;
    toast?: (msg: string) => void;
    getDecorations?: (value: string) => TypingAssistDecoration[];
    onMentionHover?: (span: TypingAssistDecoration | null, rect: DOMRect | null) => void;
    onMentionClick?: (span: TypingAssistDecoration, rect: DOMRect) => void;
    onLinkClick?: (url: string) => void;
  }

  type TypingAssistMarkEl = HTMLSpanElement & {
    issue?: TypingAssistIssue;
    mentionSpan?: TypingAssistDecoration;
    linkUrl?: string;
  };

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, label = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = label;
    if (tag === 'button') (node as unknown as HTMLButtonElement).type = 'button';
    return node;
  }
  const TOOL_ICONS = {
    project: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.25 4.75A1.5 1.5 0 0 1 3.75 3.25h2.55l1.35 1.5h4.6a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M8 7v3.5M6.25 8.75h3.5"/></svg>',
    global: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13.25a5.25 5.25 0 1 1 5.15-6.2"/><path d="M2.85 8H9.25M8 2.75a7.5 7.5 0 0 0-2 5.25 7.5 7.5 0 0 0 2 5.25M8 2.75a7.5 7.5 0 0 1 1.85 4.1"/><path d="M12.25 9.75v4M10.25 11.75h4"/></svg>',
    ignore: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.4 4.1A5.7 5.7 0 0 1 8 3.85c3.25 0 5.35 2.7 5.85 4.15-.22.63-.72 1.5-1.45 2.25"/><path d="M9.6 11.9A5.7 5.7 0 0 1 8 12.15c-3.25 0-5.35-2.7-5.85-4.15.3-.87 1.08-2.08 2.25-2.95"/><path d="M6.75 6.75a1.8 1.8 0 0 0 2.5 2.5"/><path d="m2.5 2.5 11 11"/></svg>',
  };

  window.mountTypingAssist = ({ input, composer, post, chat, project, menusOpen, toast, getDecorations, onMentionHover, onMentionClick, onLinkClick }: TypingAssistOptions) => {
    const scrollHost = input.closest('.composer-input-scroll') as HTMLElement | null;
    const stageHost = input.closest('.composer-input-stage') as HTMLElement | null;
    const mirror = element('div', 'typing-mirror');
    mirror.setAttribute('aria-hidden', 'true');
    const ink = element('div', 'typing-mirror-ink');
    mirror.append(ink);
    input.before(mirror);
    if (stageHost) stageHost.classList.add('has-rich-mirror');
    const pills = element('div', 'typing-pills');
    pills.setAttribute('aria-label', 'Typing suggestions');
    pills.hidden = true;
    composer.querySelector('.composer-bar').before(pills);
    const menu = element('div', 'typing-correction');
    menu.setAttribute('popover', 'manual');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Text corrections');
    document.body.append(menu);
    let prefs: TypingAssistPrefs = {}, timer: ReturnType<typeof setTimeout> | null = null, id = 0, draft = '', spelling: TypingAssistIssue[] = [], grammar: TypingAssistIssue[] = [], options: string[] = [], target: { start: number; prefix: string } | null = null, selected: TypingAssistIssue | null = null, suggestionsId = 0, composing = false;
    let skip = new Set<string>(), held = false, dismissed = false, visible = false, menuKeyboardActive = false, owner: string | null | undefined, lastWidth = -1, measureCtx: CanvasRenderingContext2D | null = null;
    let lastCheckSentAt = 0, lastSpellId = 0, lastGrammarId = 0;
    let lastRichSignature = '';
    const requestSnapshots = new Map<number, { text: string }>();
    const loggedErrors = new Set<string>();
    const issueKey = (issue, value) => `${issue.start}:${issue.end}:${value.slice(issue.start, issue.end)}`;
    const isWordChar = (ch) => Boolean(ch && /[\p{L}\p{M}\p{N}'’_-]/u.test(ch));

    function diffRange(prev, next) {
      let start = 0;
      const minLen = Math.min(prev.length, next.length);
      while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
      let oldEnd = prev.length;
      let newEnd = next.length;
      while (oldEnd > start && newEnd > start && prev.charCodeAt(oldEnd - 1) === next.charCodeAt(newEnd - 1)) {
        oldEnd--;
        newEnd--;
      }
      return { start, oldEnd, newEnd, delta: newEnd - oldEnd };
    }
    function remapIssues(list, prev, next) {
      if (!Array.isArray(list) || !list.length || !next) return [];
      if (prev === next) return list.slice();
      const { start, oldEnd, delta } = diffRange(prev, next);
      const out = [];
      for (const issue of list) {
        if (!issue || !Number.isInteger(issue.start) || !Number.isInteger(issue.end) || issue.end <= issue.start) continue;
        let nextStart = issue.start;
        let nextEnd = issue.end;
        if (issue.end <= start) {
          if (issue.end === start && isWordChar(next[start])) continue;
        } else if (issue.start >= oldEnd) {
          nextStart += delta;
          nextEnd += delta;
          if (issue.start === oldEnd && nextStart > 0 && isWordChar(next[nextStart - 1])) continue;
        } else {
          continue;
        }
        if (nextStart < 0 || nextEnd > next.length || nextEnd <= nextStart) continue;
        const slice = next.slice(nextStart, nextEnd);
        if (issue.word && slice !== issue.word) continue;
        if (!issue.word && prev.slice(issue.start, issue.end) !== slice) continue;
        out.push(nextStart === issue.start && nextEnd === issue.end ? issue : { ...issue, start: nextStart, end: nextEnd });
      }
      return out;
    }
    function rememberRequest(reqId, text) {
      requestSnapshots.set(reqId, { text });
      while (requestSnapshots.size > 20) {
        const oldest = requestSnapshots.keys().next().value;
        requestSnapshots.delete(oldest);
      }
    }

    function syncScroll() {
      if (scrollHost) return; // shared scroll container moves textarea and mirror on the same compositor layer (0ms lag)
      mirror.style.width = `${input.clientWidth}px`;
      mirror.scrollTop = input.scrollTop;
      mirror.scrollLeft = input.scrollLeft;
    }
    function caretRectInInk(offset) {
      let remaining = Math.max(0, Math.min(offset, input.value.length));
      const walker = document.createTreeWalker(ink, NodeFilter.SHOW_TEXT);
      let node, lastText = null;
      while ((node = walker.nextNode())) {
        if (node.parentElement?.closest('.typing-ghost, .cm-site-badge')) continue;
        lastText = node;
        const len = node.nodeValue.length;
        if (remaining <= len) {
          const range = document.createRange();
          range.setStart(node, remaining);
          range.setEnd(node, remaining);
          const rects = range.getClientRects();
          const rect = rects[rects.length - 1] || range.getBoundingClientRect();
          if (rect && (rect.height > 0 || rect.top > 0)) return rect;
        }
        remaining -= len;
      }
      if (lastText) {
        const range = document.createRange();
        const pos = lastText.nodeValue.length;
        range.setStart(lastText, pos);
        range.setEnd(lastText, pos);
        const rects = range.getClientRects();
        return rects[rects.length - 1] || range.getBoundingClientRect();
      }
      return null;
    }
    let caretFrame = 0;
    function scheduleEnsureCaretVisible() {
      if (!scrollHost || caretFrame) return;
      caretFrame = requestAnimationFrame(() => {
        caretFrame = 0;
        ensureCaretVisible();
      });
    }
    function ensureCaretVisible() {
      if (!scrollHost || document.activeElement !== input) return;
      const inlineH = parseFloat(input.style.height);
      if (!inlineH || inlineH <= 96) return; // single/short input never overflows the 140px scroll host
      if (scrollHost.scrollHeight <= scrollHost.clientHeight + 1) return;
      const rect = caretRectInInk(input.selectionEnd);
      if (!rect || rect.height <= 0) return;
      const view = scrollHost.getBoundingClientRect();
      const pad = 4;
      if (rect.top < view.top + pad) scrollHost.scrollTop -= (view.top + pad - rect.top);
      else if (rect.bottom > view.bottom - pad) scrollHost.scrollTop += (rect.bottom - (view.bottom - pad));
    }
    function issues(): TypingAssistIssue[] {
      return [...grammar, ...spelling].sort((a, b) => a.start - b.start || Number(Boolean(a.word)) - Number(Boolean(b.word)))
        .filter(issue => !skip.has(issueKey(issue, input.value)));
    }
    function hasCompletion() {
      return !composing && !held && !dismissed && !menu.matches(':popover-open') && !menusOpen()
        && options.length && target && draft === input.value && input.selectionStart === draft.length && input.selectionEnd === draft.length;
    }
    const canAccept = () => visible && hasCompletion();
    function appendItalicWords(target: HTMLElement | DocumentFragment, chunk: string) {
      // Per-word inline-block skewX keeps exact normal glyph advance widths (0.0px caret drift)
      // while leaving whitespace outside so line wrapping matches the native textarea identically.
      const parts = chunk.split(/(\s+)/);
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part) || part.length > 20) target.append(document.createTextNode(part));
        else target.append(element('span', 'cm-em-w', part));
      }
    }
    function appendTextWithIssues(
      target: HTMLElement | DocumentFragment,
      value: string,
      from: number,
      to: number,
      issueList: TypingAssistIssue[],
      italicWords = false,
    ) {
      if (to <= from) return;
      const emitPlain = (text: string) => {
        if (!text) return;
        if (italicWords) appendItalicWords(target, text);
        else target.append(document.createTextNode(text));
      };
      let at = from;
      for (const issue of issueList) {
        if (issue.end <= at) continue;
        if (issue.start >= to) break;
        const s = Math.max(at, issue.start);
        const e = Math.min(to, issue.end);
        if (s > at) emitPlain(value.slice(at, s));
        const mark = element('span', issue.word ? 'typing-spell' : 'typing-grammar') as TypingAssistMarkEl;
        mark.issue = issue;
        if (italicWords) appendItalicWords(mark, value.slice(s, e));
        else mark.textContent = value.slice(s, e);
        target.append(mark);
        at = e;
      }
      if (at < to) emitPlain(value.slice(at, to));
    }
    // Site icons (lib/link-icons.ts): asked for once per site, after the caret has left a link, so no half-typed name is ever looked up.
    const siteIcons = new Map<string, { url: string; dark: boolean } | null>();
    const ruler = document.createElement('canvas').getContext('2d');
    const widths = new Map<string, number>();
    function inkWidth(text: string): number {
      const { fontWeight, fontSize, fontFamily } = getComputedStyle(ink), font = `${fontWeight} ${fontSize} ${fontFamily}`, key = `${font}\0${text}`;
      let width = widths.get(key);
      if (width === undefined) {
        ruler.font = font;
        width = ruler.measureText(text).width;
        if (widths.size > 500) widths.clear();
        widths.set(key, width);
      }
      return width;
    }
    /** Icon and name have to fit where the plain text stands, because the text field below decides where every letter goes. */
    function buildOriginNode(rawOrigin: string, tok: any, unfinished: boolean) {
      const compact = Boolean(tok.compactOrigin), label = tok.originLabel || '';
      const wrap = element('span', `cm-site${compact ? ' is-compact' : ''}`);
      wrap.append(element('span', 'cm-site-raw', rawOrigin));
      const scale = Math.min(compact ? 1 : 0.7, (inkWidth(rawOrigin) - (compact ? 14 : 16)) / inkWidth(label));
      if (compact && scale < 0.62) { wrap.classList.add('is-plain'); return wrap; } // "x.ai": no room for an icon
      const badge = element('span', 'cm-site-badge');
      badge.setAttribute('aria-hidden', 'true');
      const known = siteIcons.get(tok.host);
      if (known) {
        const image = element('img', `cm-site-ico${known.dark ? ' is-dark' : ''}`);
        image.alt = '';
        image.src = known.url;
        badge.append(image);
      } else badge.innerHTML = (tok.isGithub ? window.ComposerMarkdown?.GITHUB_ICON_SVG : window.ComposerMarkdown?.GLOBE_ICON_SVG) || '';
      if (known === undefined && !tok.isGithub && !unfinished) {
        siteIcons.set(tok.host, null);
        post({ type: 'linkIcon', host: tok.host });
      }
      const name = element('span', '', label);
      name.style.fontSize = `${Math.floor(scale * 1000) / 1000}em`;
      badge.append(name);
      wrap.append(badge);
      return wrap;
    }
    /** Black icons (X, Notion, Vercel) vanish on a dark composer, so they get a light plate there. */
    async function isDarkIcon(url: string): Promise<boolean> {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const pen = canvas.getContext('2d', { willReadFrequently: true });
      pen.drawImage(image, 0, 0, 16, 16);
      const data = pen.getImageData(0, 0, 16, 16).data;
      let seen = 0, light = 0, solid = 0;
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        seen += alpha;
        if (alpha > 0.9) solid += 1;
        light += alpha * Math.max(data[i], data[i + 1], data[i + 2]);
      }
      return seen > 0 && light / seen < 90 && solid < 190; // a dark tile has its own light mark on it
    }
    function computeCaretSignature(value: string, decorations: TypingAssistDecoration[], md: { lines: any[]; inline: any[] } | null) {
      const focused = document.activeElement === input;
      const selStart = focused ? (input.selectionStart ?? -1) : -1;
      const selEnd = focused ? (input.selectionEnd ?? selStart) : -1;
      const decSig = decorations.length
        ? decorations.map((d) => `${d.kind || ''}:${d.start}-${d.end}`).join(',')
        : '';
      if (!focused || !md) return `${focused ? 1 : 0}::${decSig}`;
      const hits: string[] = [];
      for (let i = 0; i < md.lines.length; i++) {
        const l = md.lines[i];
        if (selEnd >= l.start && selStart <= l.end) hits.push(`L${i}`);
      }
      for (let i = 0; i < md.inline.length; i++) {
        const t = md.inline[i];
        if (selEnd >= t.start && selStart <= t.end) hits.push(`I${i}`);
      }
      return `${focused ? 1 : 0}:${hits.join(',')}:${decSig}`;
    }
    function paint(force = true) {
      const value = input.value;
      const decorations = typeof getDecorations === 'function' ? (getDecorations(value) || []) : [];
      const md = window.ComposerMarkdown?.parseComposerMarkdown ? window.ComposerMarkdown.parseComposerMarkdown(value, decorations) : null;
      const hasMd = Boolean(md && (md.lines.length || md.inline.length));
      const focused = document.activeElement === input;
      const selStart = focused ? (input.selectionStart ?? -1) : -1;
      const selEnd = focused ? (input.selectionEnd ?? selStart) : -1;
      const caretIn = (s: number, e: number) => focused && selEnd >= s && selStart <= e;
      // The dot in "docs.astro." ends the link for a moment, but the word goes on.
      const writingOn = (end: number) => focused && selStart > end && !/\s/.test(value.slice(end, selStart));
      const active = hasCompletion();
      const rawDraw = draft === value ? issues() : [];
      // Mentions, code spans/blocks, and URLs suppress spell/grammar squiggles so identifiers & links stay clean.
      const suppressed: Array<{ start: number; end: number }> = decorations.map((d) => ({ start: d.start, end: d.end }));
      if (md) {
        for (const l of md.lines) {
          if (l.kind === 'fence' || l.kind === 'code-block') suppressed.push({ start: l.start, end: l.end });
        }
        for (const t of md.inline) {
          if (t.kind === 'code' || t.kind === 'link') suppressed.push({ start: t.start, end: t.end });
          else if (t.kind === 'md-link' && typeof t.labelEnd === 'number') suppressed.push({ start: t.labelEnd, end: t.end });
        }
      }
      const draw = suppressed.length
        ? rawDraw.filter((issue) => !suppressed.some((r) => !(issue.end <= r.start || issue.start >= r.end)))
        : rawDraw;
      const sig = `${value}\0${computeCaretSignature(value, decorations, md)}\0${draw.length}\0${active ? options[0] : ''}`;
      if (!force && sig === lastRichSignature) return;
      lastRichSignature = sig;

      let ghostFits = false;
      if (!draw.length && !decorations.length && !hasMd && !active) {
        const text = !value || value.endsWith('\n') ? `${value}\u200b` : value;
        if (ink.childNodes.length === 1 && ink.firstChild.nodeType === 3) {
          if (ink.firstChild.nodeValue !== text) ink.firstChild.nodeValue = text;
        } else {
          ink.replaceChildren(document.createTextNode(text));
        }
      } else {
        const frag = document.createDocumentFragment();
        const lineByStart = new Map<number, any>();
        if (md) {
          for (const l of md.lines) lineByStart.set(l.start, l);
        }
        type InlineSeg =
          | { start: number; end: number; type: 'mention'; dec: TypingAssistDecoration }
          | { start: number; end: number; type: 'md'; tok: any };
        const allInline: InlineSeg[] = [
          ...decorations.map((dec) => ({ start: dec.start, end: dec.end, type: 'mention' as const, dec })),
          ...(md ? md.inline.map((tok: any) => ({ start: tok.start, end: tok.end, type: 'md' as const, tok })) : []),
        ].sort((a, b) => a.start - b.start);

        let inlineIdx = 0;
        let pos = 0;
        while (pos <= value.length) {
          const nl = value.indexOf('\n', pos);
          const lineEnd = nl >= 0 ? nl : value.length;
          const lineMeta = lineByStart.get(pos);

          if (lineMeta && lineMeta.kind === 'fence') {
            const sp = element('span', `cm-fence-delim${caretIn(lineMeta.start, lineMeta.end) ? ' is-active' : ''}`, value.slice(pos, lineEnd));
            frag.append(sp);
          } else if (lineMeta && lineMeta.kind === 'code-block') {
            frag.append(element('span', 'cm-code-block', value.slice(pos, lineEnd)));
          } else {
            let contentStart = pos;
            let container: HTMLElement | DocumentFragment = frag;
            if (lineMeta) {
              const lineActive = caretIn(lineMeta.start, lineMeta.end);
              if (lineMeta.markerStart > pos) {
                frag.append(document.createTextNode(value.slice(pos, lineMeta.markerStart)));
              }
              if (lineMeta.kind === 'heading') {
                frag.append(element('span', `cm-delim cm-h-mark${lineActive ? ' is-active' : ''}`, value.slice(lineMeta.markerStart, lineMeta.markerEnd)));
                const headingWrap = element('span', `cm-heading cm-h${lineMeta.level || 1}`);
                frag.append(headingWrap);
                container = headingWrap;
                contentStart = lineMeta.markerEnd;
              } else if (lineMeta.kind === 'quote') {
                frag.append(element('span', `cm-quote-mark${lineActive ? ' is-active' : ''}`, value.slice(lineMeta.markerStart, lineMeta.markerEnd)));
                const quoteWrap = element('span', 'cm-quote');
                frag.append(quoteWrap);
                container = quoteWrap;
                contentStart = lineMeta.markerEnd;
              } else if (lineMeta.kind === 'list') {
                frag.append(element('span', 'cm-list-mark', value.slice(lineMeta.markerStart, lineMeta.markerEnd)));
                contentStart = lineMeta.markerEnd;
              }
            }

            while (inlineIdx < allInline.length && allInline[inlineIdx].end <= contentStart) inlineIdx++;
            let at = contentStart;
            while (inlineIdx < allInline.length && allInline[inlineIdx].start < lineEnd) {
              const seg = allInline[inlineIdx];
              if (seg.start < at) { inlineIdx++; continue; }
              if (seg.end > lineEnd) break;
              if (seg.start > at) appendTextWithIssues(container, value, at, seg.start, draw);

              if (seg.type === 'mention') {
                if (seg.dec.kind === 'voice-interim') {
                  container.append(element('span', 'typing-voice-interim', value.slice(seg.start, seg.end)));
                } else {
                  const mark = element('span', `typing-mention is-${seg.dec.kind || 'file'}`, value.slice(seg.start, seg.end)) as TypingAssistMarkEl;
                  mark.dataset.kind = seg.dec.kind || 'file';
                  mark.mentionSpan = seg.dec;
                  container.append(mark);
                }
              } else {
                const tok = seg.tok;
                const tokActive = caretIn(tok.start, tok.end);
                if (tok.kind === 'link') {
                  const linkEl = element('span', `cm-link${tok.isGithub ? ' is-github' : ''}${tokActive ? ' is-active' : ''}`) as TypingAssistMarkEl;
                  linkEl.linkUrl = tok.url;
                  if (typeof tok.originStart === 'number' && typeof tok.originEnd === 'number') {
                    linkEl.append(buildOriginNode(value.slice(tok.originStart, tok.originEnd), tok, tokActive || writingOn(tok.end)));
                    if (tok.originEnd < tok.end) linkEl.append(element('span', 'cm-link-path', value.slice(tok.originEnd, tok.end)));
                  } else {
                    if (tok.openEnd > tok.start) linkEl.append(element('span', 'cm-link-scheme', value.slice(tok.start, tok.openEnd)));
                    linkEl.append(element('span', 'cm-link-path', value.slice(tok.openEnd, tok.end)));
                  }
                  container.append(linkEl);
                } else if (tok.kind === 'md-link') {
                  const linkEl = element('span', `cm-md-link${tok.isGithub ? ' is-github' : ''}${tokActive ? ' is-active' : ''}`) as TypingAssistMarkEl;
                  linkEl.linkUrl = tok.url;
                  linkEl.append(element('span', 'cm-delim', value.slice(tok.start, tok.labelStart)));
                  const labelEl = element('span', 'cm-md-link-label');
                  appendTextWithIssues(labelEl, value, tok.labelStart, tok.labelEnd, draw);
                  linkEl.append(labelEl);
                  linkEl.append(element('span', 'cm-delim', value.slice(tok.labelEnd, tok.labelEnd + 2)));
                  const urlStart = tok.labelEnd + 2;
                  const urlEnd = tok.end - 1;
                  if (typeof tok.originStart === 'number' && typeof tok.originEnd === 'number') {
                    linkEl.append(buildOriginNode(value.slice(tok.originStart, tok.originEnd), tok, tokActive || writingOn(tok.end)));
                    if (tok.originEnd < urlEnd) linkEl.append(element('span', 'cm-md-link-url', value.slice(tok.originEnd, urlEnd)));
                  } else {
                    linkEl.append(element('span', 'cm-md-link-url', value.slice(urlStart, urlEnd)));
                  }
                  linkEl.append(element('span', 'cm-delim', value.slice(urlEnd, tok.end)));
                  container.append(linkEl);
                } else {
                  const tokEl = element('span', `cm-tok cm-${tok.kind}${tokActive ? ' is-active' : ''}`);
                  tokEl.append(element('span', 'cm-delim', value.slice(tok.start, tok.openEnd)));
                  const bodyEl = element('span', 'cm-body');
                  if (tok.kind === 'code') {
                    bodyEl.textContent = value.slice(tok.openEnd, tok.closeStart);
                  } else {
                    const useItalic = tok.kind === 'italic' || tok.kind === 'bold-italic';
                    appendTextWithIssues(bodyEl, value, tok.openEnd, tok.closeStart, draw, useItalic);
                  }
                  tokEl.append(bodyEl);
                  tokEl.append(element('span', 'cm-delim', value.slice(tok.closeStart, tok.end)));
                  container.append(tokEl);
                }
              }
              at = seg.end;
              inlineIdx++;
            }
            if (at < lineEnd) appendTextWithIssues(container, value, at, lineEnd, draw);
          }

          if (nl < 0) break;
          frag.append(document.createTextNode('\n'));
          pos = nl + 1;
        }

        const suggestionsActive = (typeof prefs?.suggestions === 'boolean' ? prefs.suggestions : true) && Boolean(prefs?.prediction && prefs.prediction !== 'off');
        if (active && suggestionsActive && ['ghost', 'both'].includes(prefs.prediction)) {
          const ghost = options[0].slice(target.prefix.length);
          const line = value.slice(value.lastIndexOf('\n') + 1);
          // Keep the ghost on the same row so it cannot change the textarea's wrapping or scroll height.
          measureCtx ||= document.createElement('canvas').getContext('2d');
          if (measureCtx) {
            measureCtx.font = getComputedStyle(input).font;
            const typedWidth = measureCtx.measureText(line).width;
            measureCtx.font = `italic ${measureCtx.font}`;
            if (typedWidth + measureCtx.measureText(ghost).width < input.clientWidth - 14) {
              frag.append(element('span', 'typing-ghost', ghost));
              ghostFits = true;
            }
          }
        }
        if (!frag.childNodes.length || value.endsWith('\n')) frag.append(document.createTextNode('\u200b'));
        ink.replaceChildren(frag);
      }
      const suggestionsActive = (typeof prefs?.suggestions === 'boolean' ? prefs.suggestions : true) && Boolean(prefs?.prediction && prefs.prediction !== 'off');
      const hidePills = !active || !suggestionsActive || !['pills', 'both'].includes(prefs.prediction);
      if (pills.hidden !== hidePills) pills.hidden = hidePills;
      visible = ghostFits || !hidePills;
      if (!hidePills) {
        const strip = options.map((word, index) => {
          const button = element('button', 'typing-pill', word);
          button.onmousedown = event => event.preventDefault();
          button.onclick = () => accept(word);
          if (!index) button.append(element('kbd', '', 'Tab'));
          return button;
        });
        pills.replaceChildren(...strip);
      } else if (pills.childNodes.length) {
        pills.replaceChildren();
      }
      syncScroll();
    }
    function close(refocus = false) {
      selected = null;
      menuKeyboardActive = false;
      if (menu.matches(':popover-open')) menu.hidePopover();
      if (refocus) input.focus({ preventScroll: true });
    }
    function syncMenuWithCaret() {
      if (!selected || menuKeyboardActive || document.activeElement !== input) return;
      if (input.selectionStart !== input.selectionEnd || input.selectionStart < selected.start || input.selectionStart > selected.end) {
        close();
      }
    }
    function replace(start, end, text) {
      close();
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, end);
      if (!document.execCommand('insertText', false, text)) {
        input.setRangeText(text, start, end, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    function accept(word) {
      if (!canAccept()) return;
      replace(target.start, draft.length, word + ' ');
    }
    let menuAnchorRect = null;
    function placeMenu() {
      if (!menuAnchorRect || !menu.matches(':popover-open')) return;
      const w = menu.getBoundingClientRect().width || 220;
      menu.style.left = `${Math.max(8, Math.min(menuAnchorRect.left, innerWidth - w - 8))}px`;
      menu.style.bottom = `${Math.max(8, innerHeight - menuAnchorRect.top + 6)}px`;
    }
    function menuButtons(): HTMLButtonElement[] {
      return [...menu.querySelectorAll<HTMLButtonElement>('.typing-correction-suggestion'), ...menu.querySelectorAll<HTMLButtonElement>('.typing-correction-tool')];
    }
    function renderMenu(values = [], loading = false) {
      if (!selected || draft !== input.value) return close();
      const issue = selected;
      const word = draft.slice(issue.start, issue.end);
      const head = element('div', 'typing-correction-head');
      const heading = element('div', `typing-correction-heading${issue.grammar ? ' is-grammar' : ''}`, issue.grammar || word);
      const tools = element('div', 'typing-correction-tools');
      const addTool = (icon, label, run) => {
        const button = element('button', 'typing-correction-tool');
        button.innerHTML = icon;
        button.setAttribute('aria-label', label);
        button.dataset.tip = label;
        button.title = label;
        button.onmousedown = event => event.preventDefault();
        button.onclick = run;
        tools.append(button);
      };
      if (issue.word) {
        const add = shared => {
          if (draft !== input.value) return close(true);
          post({ type: 'typingAddTerm', chatId: chat(), term: word, shared });
          skip.add(issueKey(issue, draft));
          close(true);
          paint();
        };
        const scope = project();
        if (scope?.id) addTool(TOOL_ICONS.project, `Add to ${scope.name}`, () => add(false));
        addTool(TOOL_ICONS.global, 'Add to all projects', () => add(true));
      }
      addTool(TOOL_ICONS.ignore, 'Ignore once', () => { skip.add(issueKey(issue, draft)); close(true); paint(); });
      head.append(heading, tools);

      const list = values.slice(0, 5);
      const parts = [head];
      if (list.length) {
        const divider = element('div', 'typing-correction-divider');
        const suggestions = element('div', 'typing-correction-suggestions');
        list.forEach((value, idx) => {
          const button = element('button', `typing-correction-action typing-correction-suggestion${idx === 0 ? ' is-primary' : ''}`, value);
          button.onmousedown = event => event.preventDefault();
          button.onclick = () => { if (draft === input.value) replace(issue.start, issue.end, value); };
          suggestions.append(button);
        });
        parts.push(divider, suggestions);
      } else if (issue.word) {
        const divider = element('div', 'typing-correction-divider');
        const status = element('div', 'typing-correction-status', loading ? 'Checking suggestions…' : 'No suggestions');
        parts.push(divider, status);
      }

      const hadMenuFocus = menu.contains(document.activeElement);
      menu.replaceChildren(...parts);
      placeMenu();
      if (menuKeyboardActive || hadMenuFocus) menuButtons()[0]?.focus({ preventScroll: true });
    }
    function open(issue, rect, { focusMenu = false } = {}) {
      if (!issue || draft !== input.value) return;
      selected = issue;
      menuAnchorRect = rect;
      menuKeyboardActive = Boolean(focusMenu);
      suggestionsId = ++id;
      if (!menu.matches(':popover-open')) menu.showPopover();
      renderMenu(issue.suggestions, Boolean(issue.word));
      if (issue.word) post({ type: 'typingCheck', id: suggestionsId, chatId: chat(), text: draft, cursor: input.selectionStart, suggest: issue.word });
    }
    function markAt(event: MouseEvent): TypingAssistMarkEl | undefined {
      if (scrollHost) {
        const view = scrollHost.getBoundingClientRect();
        if (event.clientX < view.left || event.clientX > view.right || event.clientY < view.top || event.clientY > view.bottom) return null;
      }
      return ([...ink.querySelectorAll('span')] as TypingAssistMarkEl[]).find(mark => mark.issue && [...mark.getClientRects()]
        .some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
    }
    function mentionAt(event: MouseEvent): TypingAssistMarkEl | undefined {
      if (!onMentionHover && !onMentionClick) return null;
      if (scrollHost) {
        const view = scrollHost.getBoundingClientRect();
        if (event.clientX < view.left || event.clientX > view.right || event.clientY < view.top || event.clientY > view.bottom) return null;
      }
      return ([...ink.querySelectorAll('span.typing-mention')] as TypingAssistMarkEl[]).find(mark => mark.mentionSpan && [...mark.getClientRects()]
        .some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
    }
    function linkAt(event: MouseEvent): TypingAssistMarkEl | undefined {
      if (!onLinkClick) return null;
      if (scrollHost) {
        const view = scrollHost.getBoundingClientRect();
        if (event.clientX < view.left || event.clientX > view.right || event.clientY < view.top || event.clientY > view.bottom) return null;
      }
      return ([...ink.querySelectorAll('span.cm-link, span.cm-md-link')] as TypingAssistMarkEl[]).find(mark => mark.linkUrl && [...mark.getClientRects()]
        .some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
    }
    function dispatchCheck(request, chatId, text, cursor) {
      lastCheckSentAt = Date.now();
      rememberRequest(request, text);
      post({ type: 'typingCheck', id: request, chatId, text, cursor });
    }
    function refresh({ keepIgnore = false, clearIssues = false } = {}) {
      clearTimeout(timer);
      timer = null;
      const current = chat();
      const switchedChat = current !== owner;
      const prevDraft = draft;
      const nextDraft = input.value;
      if (switchedChat || (!keepIgnore && !nextDraft)) { skip = new Set(); owner = current; }
      const edit = diffRange(prevDraft, nextDraft);
      const inserted = nextDraft.slice(edit.start, edit.newEnd);
      const hitWordBoundary = Boolean(!clearIssues && !switchedChat && inserted && /[\s.,!?;:()[\]{}"']/.test(inserted));
      id++;
      close();
      draft = nextDraft;
      if (clearIssues || switchedChat || !nextDraft.trim()) {
        post({ type: 'typingCancel' });
        spelling = [];
        grammar = [];
        lastSpellId = id;
        lastGrammarId = id;
        requestSnapshots.clear();
      } else {
        spelling = prefs.spelling ? remapIssues(spelling, prevDraft, nextDraft) : [];
        grammar = prefs.grammar ? remapIssues(grammar, prevDraft, nextDraft) : [];
      }
      options = [];
      target = null;
      dismissed = false;
      paint();
      const suggestionsActive = (typeof prefs?.suggestions === 'boolean' ? prefs.suggestions : true) && Boolean(prefs?.prediction && prefs.prediction !== 'off');
      const wantsCheck = !composing && current && nextDraft.trim()
        && (prefs.spelling || prefs.grammar || suggestionsActive);
      if (!wantsCheck) return;
      const request = id;
      const cursor = input.selectionStart;
      // Check immediately when finishing a word (space/punctuation) so typos underline in real time;
      // otherwise use a responsive cadence so continuous typing updates without waiting for a long pause.
      const elapsed = Date.now() - lastCheckSentAt;
      const delay = hitWordBoundary
        ? (elapsed >= 40 ? 0 : 40 - elapsed)
        : (elapsed >= 180 ? 80 : 140);
      if (delay === 0) {
        dispatchCheck(request, current, nextDraft, cursor);
      } else {
        timer = setTimeout(() => {
          timer = null;
          if (draft !== nextDraft || chat() !== current) return;
          dispatchCheck(request, current, nextDraft, input.selectionStart);
        }, delay);
      }
    }
    input.spellcheck = false;
    input.addEventListener('input', () => { refresh(); scheduleEnsureCaretVisible(); });
    input.addEventListener('compositionstart', () => { composing = true; refresh(); });
    input.addEventListener('compositionend', () => { composing = false; refresh(); scheduleEnsureCaretVisible(); });
    input.addEventListener('focus', () => { held = false; paint(); });
    input.addEventListener('blur', () => { held = true; paint(); });
    if (!scrollHost) input.addEventListener('scroll', syncScroll);
    input.addEventListener('select', () => { paint(false); syncMenuWithCaret(); scheduleEnsureCaretVisible(); });
    input.addEventListener('keyup', () => { paint(false); syncMenuWithCaret(); scheduleEnsureCaretVisible(); });
    input.addEventListener('mouseup', () => { paint(false); });
    document.addEventListener('selectionchange', () => { if (document.activeElement === input) paint(false); });
    input.addEventListener('contextmenu', event => {
      const mark = markAt(event);
      if (mark) {
        event.preventDefault();
        open(mark.issue, mark.getBoundingClientRect(), { focusMenu: false });
      }
    });
    let lastHoveredMention = null;
    if (onMentionHover) {
      input.addEventListener('mousemove', event => {
        const mark = mentionAt(event);
        const span = mark?.mentionSpan || null;
        if (span === lastHoveredMention) return;
        lastHoveredMention = span;
        onMentionHover(span, mark ? mark.getBoundingClientRect() : null);
      });
      input.addEventListener('mouseleave', () => {
        if (!lastHoveredMention) return;
        lastHoveredMention = null;
        onMentionHover(null, null);
      });
    }
    input.addEventListener('click', event => {
      if (input.selectionStart !== input.selectionEnd) { if (selected) close(); return; }
      const mark = markAt(event);
      if (mark) open(mark.issue, mark.getBoundingClientRect(), { focusMenu: false });
      else {
        if (selected) close();
        if (event.ctrlKey || event.metaKey || event.altKey) {
          const hit = onMentionClick ? mentionAt(event) : null;
          if (hit?.mentionSpan) onMentionClick(hit.mentionSpan, hit.getBoundingClientRect());
          else if (onLinkClick && (event.ctrlKey || event.metaKey)) {
            const linkHit = linkAt(event);
            if (linkHit?.linkUrl) onLinkClick(linkHit.linkUrl);
          }
        }
        paint(false);
      }
    });
    input.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || composing || menusOpen()) return;
      if (event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && canAccept()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        accept(options[0]);
      } else if (event.key === 'Escape' && selected) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      } else if (event.key === 'Escape' && options.length) {
        dismissed = true;
        paint();
      } else if (event.key === '.' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        if (selected && menu.matches(':popover-open')) {
          event.preventDefault();
          event.stopImmediatePropagation();
          menuKeyboardActive = true;
          menuButtons()[0]?.focus({ preventScroll: true });
          return;
        }
        const marks = ([...ink.querySelectorAll('span')] as TypingAssistMarkEl[]).filter(mark => mark.issue);
        const caret = input.selectionStart;
        const mark = marks.find(node => caret >= node.issue.start && caret <= node.issue.end)
          || marks.find(node => node.issue.end >= caret)
          || marks[0];
        if (!mark) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        open(mark.issue, mark.getBoundingClientRect(), { focusMenu: true });
      }
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      const buttons = menuButtons();
      if (!buttons.length) return;
      const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        buttons[(idx + 1 + buttons.length) % buttons.length].focus({ preventScroll: true });
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        buttons[(idx - 1 + buttons.length) % buttons.length].focus({ preventScroll: true });
      } else if (event.key === 'Home') {
        event.preventDefault();
        buttons[0].focus({ preventScroll: true });
      } else if (event.key === 'End') {
        event.preventDefault();
        buttons[buttons.length - 1].focus({ preventScroll: true });
      }
    });
    document.addEventListener('pointerdown', event => {
      if (selected && event.target !== input && !menu.contains(event.target as Node | null)) close();
    }, true);
    new ResizeObserver(() => {
      const width = input.clientWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      paint();
    }).observe(input);
    return {
      prefs(next) {
        const changed = JSON.stringify(prefs) !== JSON.stringify(next);
        if (next?.spelling && !prefs.spelling) loggedErrors.delete('spelling');
        if (next?.grammar && !prefs.grammar) loggedErrors.delete('grammar');
        prefs = next;
        if (changed) refresh({ clearIssues: true });
      },
      reset(opts) {
        refresh({ ...(opts || {}), clearIssues: true });
      },
      updateDecorations() {
        paint();
      },
      /** Without a host every icon is forgotten: the setting changed. */
      async linkIcon(host?: string, icon?: string | null) {
        if (!host) siteIcons.clear();
        else {
          if (!icon) return;
          try { siteIcons.set(host, { url: icon, dark: await isDarkIcon(icon) }); } catch { return; } // not a picture: the globe stays
        }
        paint();
      },
      sync() {
        if (draft !== input.value) refresh();
      },
      result(message) {
        if (message.id === suggestionsId && selected && 'suggestions' in message) { renderMenu(message.suggestions); return; }
        if (chat() !== owner) return;
        const isLatest = message.id === id && draft === input.value;
        const snap = requestSnapshots.get(message.id);
        let changed = false;
        if (message.spelling && prefs.spelling && message.id >= lastSpellId && (isLatest || snap)) {
          lastSpellId = message.id;
          spelling = isLatest ? message.spelling : remapIssues(message.spelling, snap.text, input.value);
          changed = true;
        }
        if (message.grammar && prefs.grammar && message.id >= lastGrammarId && (isLatest || snap)) {
          lastGrammarId = message.id;
          grammar = isLatest ? message.grammar : remapIssues(message.grammar, snap.text, input.value);
          changed = true;
        }
        if (isLatest && message.completions) {
          options = message.completions;
          target = message.target;
          changed = true;
        }
        for (const [key, field] of [['spelling', 'spellingError'], ['grammar', 'grammarError']]) {
          if (!(field in message)) continue;
          if (!message[field]) loggedErrors.delete(key);
          else if (!loggedErrors.has(key)) { loggedErrors.add(key); console.debug(`[typing-assist] ${message[field]}`); }
        }
        if (changed) paint();
      },
    };
  };
})();
