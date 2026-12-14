/* Shared GitHub Flavored Markdown, Discussion Timeline, Image Lightbox & Clanker Quote Renderer.
 * Used identically by GitHub Stage (stage-manager.js) and the Clanker Inspect Modal (main.js).
 */
(() => {
  const OCTICONS = {
    issueOpen: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"/><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z"/></svg>',
    issueClosed: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5Z"/><path d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z"/></svg>',
    prOpen: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/></svg>',
    prMerged: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z"/></svg>',
    prClosed: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.28a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042L10.31 3.75l1.47 1.47a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-1.47-1.47-1.47 1.47a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l1.47-1.47-1.47-1.47a.75.75 0 0 1 1.06-1.06l1.47 1.47 1.47-1.47ZM3.25 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/></svg>',
    prDraft: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5Zm0-3a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM3.25 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5-7.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Zm0 3a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Zm0 3a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z"/></svg>',
    tag: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/></svg>',
    reply: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4.25 2.75 8l3.75 3.75"/><path d="M3 8h6.25a4 4 0 0 1 4 4v.75"/></svg>',
    spark: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6z"/></svg>',
    copy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.6"/><path d="M10.8 5.2V3.6a1.4 1.4 0 0 0-1.4-1.4H3.6a1.4 1.4 0 0 0-1.4 1.4v5.8a1.4 1.4 0 0 0 1.4 1.4h1.6"/></svg>',
    check: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-6.5"/></svg>',
    comment: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.6L3.4 14v-2.3h-.9a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/></svg>',
    alertInfo: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>',
    alertWarn: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>',
  };

  const AVATAR_PALETTE = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#dc2626', '#4f46e5', '#0f766e'];

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHttpUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
    try {
      const u = new URL(s);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
    } catch {
      return '';
    }
  }

  function isGithubImageHost(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      return u.protocol === 'https:' && /^(?:github\.com|(?:[a-z0-9-]+\.)*githubusercontent\.com)$/i.test(u.hostname);
    } catch {
      return false;
    }
  }

  function avatarColor(login) {
    const str = String(login || 'gh');
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
  }

  function avatarInitials(login) {
    const clean = String(login || '?').replace(/^@/, '').trim();
    const parts = clean.split(/[-_.\s]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase() || '?';
  }

  function avatarUrl(login, explicit) {
    if (explicit && safeHttpUrl(explicit)) return explicit;
    const clean = String(login || '').trim().replace(/^@/, '');
    if (!clean || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\[bot\])?$/.test(clean)) return '';
    return `https://github.com/${encodeURIComponent(clean.replace(/\[bot\]$/, ''))}.png?size=64`;
  }

  function formatDate(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
      const diffMs = Date.now() - d.getTime();
      if (diffMs >= 0 && diffMs < 60_000) return 'just now';
      if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.max(1, Math.floor(diffMs / 60_000))}m ago`;
      if (diffMs >= 0 && diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h ago`;
      if (diffMs >= 0 && diffMs < 7 * 86_400_000) return `${Math.floor(diffMs / 86_400_000)}d ago`;
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      return String(iso).slice(0, 10);
    }
  }

  function stateInfo(item) {
    const kind = item?.kind === 'issue' ? 'issue' : item?.kind === 'release' ? 'release' : 'pr';
    if (kind === 'release') {
      return { cls: 'is-open', label: item.isLatest ? 'Latest' : (item.isPrerelease ? 'Pre-release' : 'Release'), icon: OCTICONS.tag };
    }
    if (item?.isDraft) return { cls: 'is-draft', label: 'Draft', icon: OCTICONS.prDraft };
    const st = String(item?.state || 'OPEN').toLowerCase();
    if (st === 'merged') return { cls: 'is-merged', label: 'Merged', icon: OCTICONS.prMerged };
    if (st === 'closed') return { cls: 'is-closed', label: 'Closed', icon: kind === 'issue' ? OCTICONS.issueClosed : OCTICONS.prClosed };
    return { cls: 'is-open', label: 'Open', icon: kind === 'issue' ? OCTICONS.issueOpen : OCTICONS.prOpen };
  }

  function parseHtmlAttr(tag, name) {
    const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
    const m = re.exec(tag);
    return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
  }

  function renderImageMarkup(src, alt = '', widthAttr = '', heightAttr = '') {
    const cleanSrc = safeHttpUrl(src);
    if (!cleanSrc) return '';
    const w = /^\d+$/.test(String(widthAttr || '').trim()) ? Math.min(960, Math.max(20, Number(widthAttr))) : 0;
    const h = /^\d+$/.test(String(heightAttr || '').trim()) ? Math.min(720, Math.max(16, Number(heightAttr))) : 0;
    const styleBits = [];
    if (w) styleBits.push(`width:${w}px`);
    if (w && h) styleBits.push(`aspect-ratio:${w}/${h}`);
    const styleAttr = styleBits.length ? ` style="${styleBits.join(';')}"` : '';
    const cleanAlt = String(alt || 'Image').trim();
    return `<span class="ghv-img-frame" data-gh-img-wrap="1" data-gh-src="${esc(cleanSrc)}" data-gh-alt="${esc(cleanAlt)}" title="Click to inspect image"><img src="${esc(cleanSrc)}" alt="${esc(cleanAlt)}" loading="lazy" referrerpolicy="no-referrer" data-gh-src="${esc(cleanSrc)}"${styleAttr}></span>`;
  }

  function renderInline(raw) {
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000GHV${idx}\u0000`;
    };

    let s = String(raw || '');

    // 1. Inline code spans first so contents aren't parsed as HTML or markdown.
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${esc(code)}</code>`));

    // 2. HTML <a href="..."><img ...></a> and standalone <img ...> tags (super common on GitHub!).
    s = s.replace(/<a\b([^>]*)>\s*(<img\b[^>]*\/?>)\s*<\/a>/gi, (_, aAttrs, imgTag) => {
      const src = parseHtmlAttr(imgTag, 'src');
      const alt = parseHtmlAttr(imgTag, 'alt');
      const w = parseHtmlAttr(imgTag, 'width');
      const h = parseHtmlAttr(imgTag, 'height');
      const markup = renderImageMarkup(src, alt, w, h);
      return markup ? stash(markup) : '';
    });
    s = s.replace(/<img\b[^>]*\/?>/gi, (tag) => {
      const src = parseHtmlAttr(tag, 'src');
      const alt = parseHtmlAttr(tag, 'alt');
      const w = parseHtmlAttr(tag, 'width');
      const h = parseHtmlAttr(tag, 'height');
      const markup = renderImageMarkup(src, alt, w, h);
      return markup ? stash(markup) : '';
    });

    // 3. Markdown linked images [![alt](img)](href) & standalone ![alt](img)
    s = s.replace(/\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)\)/g, (_, alt, imgUrl) => {
      const markup = renderImageMarkup(imgUrl, alt);
      return markup ? stash(markup) : '';
    });
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt, imgUrl) => {
      const markup = renderImageMarkup(imgUrl, alt);
      return markup ? stash(markup) : '';
    });

    // 4. Safe inline HTML tags (<br>, <kbd>, <a>, <strong>, <em>, <sub>, <sup>, <del>, <code>)
    s = s.replace(/<br\s*\/?>/gi, () => stash('<br>'));
    s = s.replace(/<kbd>([\s\S]*?)<\/kbd>/gi, (_, inner) => stash(`<kbd>${esc(inner.trim())}</kbd>`));
    s = s.replace(/<(sub|sup)>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => stash(`<${tag.toLowerCase()}>${esc(inner)}</${tag.toLowerCase()}>`));
    s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
      const href = safeHttpUrl(parseHtmlAttr(attrs, 'href'));
      if (!href) return esc(inner);
      return stash(`<a href="${esc(href)}" data-gh-external="1">${esc(inner.replace(/<[^>]+>/g, ''))}</a>`);
    });

    // 5. Markdown links [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, href) => {
      const clean = safeHttpUrl(href);
      if (!clean) return esc(label);
      return stash(`<a href="${esc(clean)}" data-gh-external="1">${renderInlinePlain(label)}</a>`);
    });

    // Strip benign wrapper tags like <picture>, </picture>, <source ...>, <p align="...">, </p>
    s = s.replace(/<\/?(?:picture|source|p|div|span|center)\b[^>]*>/gi, '');

    // Escape remaining literal text
    s = esc(s);

    // 6. Autolinks (bare https:// URLs)
    s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)"']+)/g, (_, pre, url) => {
      const trimmed = url.replace(/[.,;:!?)]+$/, '');
      const trail = url.slice(trimmed.length);
      const clean = safeHttpUrl(trimmed);
      if (!clean) return `${pre}${url}`;
      const label = trimmed.replace(/^https?:\/\//i, '').replace(/\/$/, '');
      return `${pre}<a href="${esc(clean)}" data-gh-external="1">${esc(label)}</a>${trail}`;
    });

    // 7. Bold, italic, strikethrough
    s = s.replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]+)*)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

    // 8. @mentions & #123 references
    s = s.replace(/(^|[\s(])(@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)/g, '$1<span class="ghv-mention">$2</span>');
    s = s.replace(/(^|[\s(])(#\d{1,7})\b/g, '$1<span class="ghv-ref-token">$2</span>');

    return s.replace(/\u0000GHV(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
  }

  function renderInlinePlain(raw) {
    return esc(String(raw || ''))
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function isTableSep(line) {
    return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line || '');
  }

  function splitTableRow(line) {
    const trimmed = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((c) => c.trim());
  }

  function renderGithubMarkdown(source) {
    const text = String(source || '').replace(/\r\n?/g, '\n').trim();
    if (!text) return '';

    // Handle <details><summary>...</summary>...</details> blocks cleanly by stashing them.
    const detailBlocks = [];
    const prepared = text.replace(/<details\b[^>]*>([\s\S]*?)<\/details>/gi, (_, inner) => {
      const sumMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(inner);
      const summary = sumMatch ? sumMatch[1].replace(/<[^>]+>/g, '').trim() : 'Details';
      const body = sumMatch ? inner.slice(sumMatch.index + sumMatch[0].length) : inner;
      const idx = detailBlocks.length;
      detailBlocks.push(`<details class="ghv-details"><summary>${esc(summary)}</summary>${renderGithubMarkdown(body)}</details>`);
      return `\n@@GHVDETAILS${idx}@@\n`;
    });

    const lines = prepared.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) { i += 1; continue; }

      const detailPlaceholder = /^@@GHVDETAILS(\d+)@@$/.exec(trimmed);
      if (detailPlaceholder) {
        out.push(detailBlocks[Number(detailPlaceholder[1])] || '');
        i += 1;
        continue;
      }

      // Fenced code block
      const fence = /^(`{3,}|~{3,})([A-Za-z0-9_.+-]*)\s*$/.exec(trimmed);
      if (fence) {
        const delim = fence[1];
        const lang = fence[2] || '';
        const codeLines = [];
        i += 1;
        while (i < lines.length && !new RegExp(`^\\s*${delim[0]}{${delim.length},}\\s*$`).test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const codeText = codeLines.join('\n');
        out.push(
          `<div class="ghv-code-block">`
          + `<div class="ghv-code-head"><span>${esc(lang || 'code')}</span><button type="button" class="ghv-code-copy" data-gh-copy-code="1">Copy</button></div>`
          + `<pre><code>${esc(codeText)}</code></pre></div>`,
        );
        continue;
      }

      // Horizontal rule
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        out.push('<hr>');
        i += 1;
        continue;
      }

      // ATX Heading
      const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
      if (heading) {
        const level = heading[1].length;
        out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
        i += 1;
        continue;
      }

      // Blockquote & GitHub Alerts (> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION])
      if (/^\s*>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && (/^\s*>\s?/.test(lines[i]) || (lines[i].trim() && qLines.length && !/^(?:#{1,6}\s|```|~~~|[-*+]\s|\d+\.\s)/.test(lines[i].trim())))) {
          qLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec((qLines[0] || '').trim());
        if (alertMatch) {
          const kind = alertMatch[1].toLowerCase();
          const title = kind[0].toUpperCase() + kind.slice(1);
          const icon = (kind === 'warning' || kind === 'caution') ? OCTICONS.alertWarn : OCTICONS.alertInfo;
          out.push(`<div class="ghv-alert is-${kind}"><div class="ghv-alert-title">${icon}<span>${title}</span></div>${renderGithubMarkdown(qLines.slice(1).join('\n'))}</div>`);
        } else {
          out.push(`<blockquote>${renderGithubMarkdown(qLines.join('\n'))}</blockquote>`);
        }
        continue;
      }

      // GFM Table
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const headers = splitTableRow(line);
        const aligns = splitTableRow(lines[i + 1]).map((c) => {
          if (c.startsWith(':') && c.endsWith(':')) return 'center';
          if (c.endsWith(':')) return 'right';
          return 'left';
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const ths = headers.map((h, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h)}</th>`).join('');
        const trs = rows.map((r) => `<tr>${headers.map((_, idx) => `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(r[idx] || '')}</td>`).join('')}</tr>`).join('');
        out.push(`<div class="ghv-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }

      // Unordered / Task List
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        let hasTasks = false;
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const content = lines[i].replace(/^\s*[-*+]\s+/, '');
          const task = /^\[([ xX])\]\s+(.*)$/.exec(content);
          if (task) {
            hasTasks = true;
            const checked = task[1].toLowerCase() === 'x';
            items.push(`<li class="ghv-task-item"><span class="ghv-task-box${checked ? ' is-checked' : ''}" aria-hidden="true">${checked ? OCTICONS.check : ''}</span><span>${renderInline(task[2])}</span></li>`);
          } else {
            items.push(`<li>${renderInline(content)}</li>`);
          }
          i += 1;
        }
        out.push(`<ul${hasTasks ? ' class="ghv-task-list"' : ''}>${items.join('')}</ul>`);
        continue;
      }

      // Ordered List
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
          i += 1;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // Paragraph
      const pLines = [];
      while (i < lines.length) {
        const cur = lines[i];
        const t = cur.trim();
        if (!t) break;
        if (/^(?:@@GHVDETAILS\d+@@$|`{3,}|~{3,}|#{1,6}\s|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(t)) break;
        if (cur.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) break;
        pLines.push(cur);
        i += 1;
      }
      if (pLines.length) {
        out.push(`<p>${pLines.map((l) => renderInline(l)).join('<br>')}</p>`);
      } else {
        i += 1;
      }
    }

    return out.join('');
  }

  /** Clean plain-text excerpt for hover cards (strips raw <img> tags and markdown syntax). */
  function plainTextExcerpt(markdown, maxLen = 150) {
    const clean = String(markdown || '')
      .replace(/```[\s\S]*?```/g, ' [code] ')
      .replace(/<img\b[^>]*>/gi, ' ')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[#>*_`~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return '';
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trimEnd()}…` : clean;
  }

  function renderAvatar(login, explicitUrl) {
    const url = avatarUrl(login, explicitUrl);
    const bg = avatarColor(login);
    const initials = avatarInitials(login);
    return `<span class="ghv-avatar" style="--av-bg:${bg}" aria-hidden="true">${esc(initials)}${url ? `<img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-gh-avatar="1">` : ''}</span>`;
  }

  function renderLabels(detail) {
    const list = Array.isArray(detail?.labelDetails) && detail.labelDetails.length
      ? detail.labelDetails
      : (Array.isArray(detail?.labels) ? detail.labels.map((n) => (typeof n === 'string' ? { name: n, color: '' } : n)) : []);
    if (!list.length) return '';
    return `<div class="ghv-labels-row">${list.map((l) => {
      const style = l.color ? ` style="--lbl-c:${esc(l.color)}"` : '';
      return `<span class="ghv-label"${style} title="${esc(l.description || l.name)}"><span class="ghv-label-dot" aria-hidden="true"></span>${esc(l.name)}</span>`;
    }).join('')}</div>`;
  }

  function renderReactions(reactions) {
    if (!Array.isArray(reactions) || !reactions.length) return '';
    return `<div class="ghv-reactions">${reactions.map((r) => `<span class="ghv-reaction-chip"><span>${esc(r.emoji)}</span><span>${Number(r.count) || 1}</span></span>`).join('')}</div>`;
  }

  function renderDiffBlocks(add, del) {
    const total = (add || 0) + (del || 0);
    if (!total) return '';
    const addN = Math.round((add / total) * 5);
    const delN = Math.min(5 - addN, Math.round((del / total) * 5));
    const blocks = [];
    for (let i = 0; i < 5; i++) {
      blocks.push(`<i${i < addN ? ' class="is-add"' : i < addN + delN ? ' class="is-del"' : ''}></i>`);
    }
    return `<span class="ghv-diff-blocks" aria-hidden="true">${blocks.join('')}</span>`;
  }

  function renderDiffLines(diffText) {
    return String(diffText || '').split('\n').map((line) => {
      const cls = (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff --git'))
        ? ' is-hunk'
        : line.startsWith('+')
          ? ' is-add'
          : line.startsWith('-')
            ? ' is-del'
            : '';
      return `<span class="ghv-diff-line${cls}">${esc(line || ' ')}</span>`;
    }).join('');
  }

  function renderCommentCard({ author, authorAvatar, createdAt, edited, role, isOp, body, reactions, commentIndex }) {
    const roleLabel = role ? role.toLowerCase() : (isOp ? 'Author' : '');
    const roleCls = role === 'OWNER' ? ' is-owner' : '';
    const when = formatDate(createdAt);
    const mdHtml = renderGithubMarkdown(body) || '<p style="color:var(--ghv-muted);font-style:italic">No description provided.</p>';
    return `<div class="ghv-entry">`
      + renderAvatar(author || 'gh', authorAvatar)
      + `<article class="ghv-card${isOp ? ' is-op' : ''}" data-gh-comment-idx="${commentIndex}" data-gh-author="${esc(author || '')}">`
      + `<header class="ghv-card-head">`
      + `<div class="ghv-card-who"><span class="ghv-card-author">${esc(author || 'unknown')}</span>`
      + `<span class="ghv-card-time">${isOp ? 'commented' : 'commented'}${when ? ` ${esc(when)}` : ''}${edited ? ' · edited' : ''}</span></div>`
      + `<div class="ghv-card-right">`
      + (roleLabel ? `<span class="ghv-role-badge${roleCls}">${esc(roleLabel)}</span>` : '')
      + `<button type="button" class="ghv-comment-quote-btn" data-gh-quote-comment="${commentIndex}" title="Quote this comment into Clanker">${OCTICONS.reply}<span>Quote</span></button>`
      + `</div></header>`
      + `<div class="ghv-card-body ghv-md gh-comment-body">${mdHtml}</div>`
      + renderReactions(reactions)
      + `</article></div>`;
  }

  function renderDetailHtml(detail, { mode = 'stage', staleMessage = '' } = {}) {
    if (!detail) {
      return '<div class="gh-empty">Select a PR, issue, or release on the left.<br>Highlight any text to quote it straight into Clanker.</div>';
    }

    const st = stateInfo(detail);
    const isRelease = detail.kind === 'release';
    const isPr = detail.kind === 'pr';
    const comments = Array.isArray(detail.comments) ? detail.comments : [];
    const commentsCount = comments.length || Number(detail.commentsCount) || 0;
    const openedWhen = formatDate(detail.createdAt || detail.publishedAt || detail.updatedAt);

    const quoteBtnLabel = isRelease ? 'Quote release' : `Quote #${detail.number}`;
    const branchHtml = isPr && detail.headRefName
      ? `<span class="ghv-branch-pill">${esc(detail.headRefName)} → ${esc(detail.baseRefName || 'main')}</span>`
      : '';
    const diffStatHtml = isPr && (detail.additions || detail.deletions || detail.changedFiles)
      ? `<span class="ghv-diffstat"><span class="ghv-add">+${Number(detail.additions) || 0}</span><span class="ghv-del">−${Number(detail.deletions) || 0}</span>${detail.changedFiles ? `<span style="color:var(--ghv-muted);font-weight:500">· ${detail.changedFiles} ${detail.changedFiles === 1 ? 'file' : 'files'}</span>` : ''}</span>`
      : '';

    const subtitle = isRelease
      ? (openedWhen ? `<span>Published ${esc(openedWhen)}</span>` : '')
      : `${detail.author ? `<span class="ghv-meta-author">${esc(detail.author)}</span>` : ''}<span>opened this ${isPr ? 'pull request' : 'issue'}${openedWhen ? ` ${esc(openedWhen)}` : ''}${commentsCount ? ` · ${commentsCount} ${commentsCount === 1 ? 'comment' : 'comments'}` : ''}</span>`;

    const headHtml = `<header class="ghv-head">`
      + `<div class="ghv-title-row">`
      + `<h1 class="ghv-title">${esc(isRelease ? (detail.name || detail.tagName) : (detail.title || `#${detail.number}`))}<span class="ghv-num">${esc(isRelease ? detail.tagName : `#${detail.number}`)}</span></h1>`
      + `<div class="ghv-head-actions"><button type="button" class="ghv-pill-btn is-clanker" id="ghQuoteWholeBtn" data-gh-quote-whole="1">${OCTICONS.reply}<span>${esc(quoteBtnLabel)}</span></button></div>`
      + `</div>`
      + `<div class="ghv-meta-row"><span class="ghv-state-pill ${st.cls}">${st.icon}<span>${esc(st.label)}</span></span>${subtitle}${branchHtml}${diffStatHtml}</div>`
      + renderLabels(detail)
      + `</header>`;

    const staleHtml = (staleMessage || detail.stale)
      ? `<div class="ghv-stale-banner">${OCTICONS.alertInfo}<span>${esc(staleMessage || 'Offline: showing cached GitHub metadata.')}</span></div>`
      : '';

    let timelineHtml = '';
    if (isRelease) {
      timelineHtml = `<div class="ghv-timeline"><div class="ghv-card is-op"><div class="ghv-card-body ghv-md gh-comment-body">${renderGithubMarkdown(detail.body) || '<p style="color:var(--ghv-muted)">No release notes.</p>'}</div></div></div>`;
    } else {
      const opCard = renderCommentCard({
        author: detail.author,
        authorAvatar: detail.authorAvatar,
        createdAt: detail.createdAt || detail.updatedAt,
        edited: false,
        role: '',
        isOp: true,
        body: detail.body,
        reactions: detail.reactions,
        commentIndex: -1,
      });
      const sep = comments.length
        ? `<div class="ghv-timeline-sep">${OCTICONS.comment}<span>Discussion · ${comments.length} ${comments.length === 1 ? 'comment' : 'comments'}</span></div>`
        : '';
      const commentCards = comments.map((c, idx) => renderCommentCard({
        author: c.author,
        authorAvatar: c.authorAvatar,
        createdAt: c.createdAt,
        edited: c.edited,
        role: c.authorAssociation || (c.author && detail.author && c.author === detail.author ? 'AUTHOR' : ''),
        isOp: false,
        body: c.body,
        reactions: c.reactions,
        commentIndex: idx,
      })).join('');
      timelineHtml = `<div class="ghv-timeline${comments.length ? ' has-comments' : ''}">${opCard}${sep}${commentCards}</div>`;
    }

    const checksHtml = Array.isArray(detail.checks) && detail.checks.length
      ? `<section class="ghv-section"><h2 class="ghv-section-title">Checks (${detail.checks.length})</h2><div class="ghv-checks-grid">${detail.checks.map((c) => {
        const res = String(c.conclusion || c.state || '').toLowerCase();
        const cls = res === 'success' ? 'is-pass' : (res === 'failure' || res === 'error' || res === 'timed_out') ? 'is-fail' : 'is-pending';
        const glyph = cls === 'is-pass' ? '✓' : cls === 'is-fail' ? '✕' : '•';
        return `<span class="ghv-check-pill ${cls}"><span class="ghv-check-dot">${glyph}</span><span>${esc(c.name)}</span></span>`;
      }).join('')}</div></section>`
      : '';

    const filesHtml = Array.isArray(detail.files) && detail.files.length
      ? `<section class="ghv-section"><h2 class="ghv-section-title">Changed files (${detail.files.length})</h2><div class="ghv-files-card">${detail.files.slice(0, 24).map((f) => `<div class="ghv-file-row"><span class="ghv-file-path" title="${esc(f.path)}">${esc(f.path)}</span><span class="ghv-file-stats"><span class="ghv-add">+${f.additions || 0}</span><span class="ghv-del">−${f.deletions || 0}</span>${renderDiffBlocks(f.additions || 0, f.deletions || 0)}</span></div>`).join('')}</div></section>`
      : '';

    const diffHtml = detail.diff
      ? `<details class="ghv-diff-disclosure"><summary>Unified diff</summary><pre class="ghv-diff-pre">${renderDiffLines(detail.diff)}</pre></details>`
      : '';

    const rootCls = `ghv-root${mode === 'inspect' ? ' is-inspect' : ''}`;
    return `<div class="${rootCls}">${headHtml}${staleHtml}${timelineHtml}${checksHtml}${filesHtml}${diffHtml}</div>`;
  }

  /**
   * Wires interactive behaviors onto a rendered GitHub detail container:
   * - Clanker Liquid Glass highlight-to-quote floating bar (Quote to Clanker / Ask Clanker / Copy)
   * - Header Quote #N & per-comment Quote buttons with immediate tactile feedback + toast
   * - Authenticated GitHub image proxy fallback + click-to-zoom Image Lightbox
   * - Copy code block buttons & external links
   */
  interface GithubViewControllerOptions {
    container: HTMLElement;
    quoteBarId?: string;
    onQuote?: (payload: Record<string, any>) => void;
    onOpenExternal?: (url: string) => void;
    onFetchImage?: ((url: string) => Promise<string | null>) | null;
    getDetail?: () => any;
  }

  function createController({
    container,
    quoteBarId = 'ghQuotePop',
    onQuote = (_payload: Record<string, any>) => {},
    onOpenExternal = (_url: string) => {},
    onFetchImage = null,
    getDetail = () => null,
  }: GithubViewControllerOptions) {
    let pendingSelection = '';
    let pendingAuthor = '';
    let toastTimer = null;

    // Floating Clanker Liquid Glass Selection Bar
    const bar = document.createElement('div');
    bar.className = 'ghv-quote-bar';
    bar.hidden = true;
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Quote selection to Clanker');
    bar.innerHTML = `<button type="button" class="ghv-qb-btn is-primary" id="${esc(quoteBarId)}" data-ghv-act="quote">${OCTICONS.reply}<span>Quote to Clanker</span></button>`
      + `<button type="button" class="ghv-qb-btn" data-ghv-act="ask">${OCTICONS.spark}<span>Ask Clanker</span></button>`
      + `<span class="ghv-qb-sep" aria-hidden="true"></span>`
      + `<button type="button" class="ghv-qb-btn is-icon" data-ghv-act="copy" title="Copy selection" aria-label="Copy selection">${OCTICONS.copy}</button>`;
    document.body.appendChild(bar);

    // Floating Clanker Liquid Glass Toast confirmation
    const toast = document.createElement('div');
    toast.className = 'ghv-toast';
    toast.hidden = true;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.innerHTML = '<span class="ghv-toast-dot" aria-hidden="true"></span><span class="ghv-toast-text"></span>';
    document.body.appendChild(toast);

    // Image Lightbox
    const lightbox = document.createElement('div');
    lightbox.className = 'ghv-lightbox';
    lightbox.hidden = true;
    lightbox.setAttribute('role', 'dialog');
    lightbox.setAttribute('aria-modal', 'true');
    lightbox.setAttribute('aria-label', 'GitHub image preview');
    lightbox.innerHTML = '<div class="ghv-lightbox-bar"><span class="ghv-lightbox-cap"></span><button type="button" class="ghv-lightbox-btn is-primary" data-lb="quote">Quote to Clanker</button><button type="button" class="ghv-lightbox-btn" data-lb="open">Open original ↗</button><button type="button" class="ghv-lightbox-btn" data-lb="close" aria-label="Close">✕</button></div><img class="ghv-lightbox-img" alt="">';
    document.body.appendChild(lightbox);
    let activeLbSrc = '';
    let activeLbAlt = '';

    function showToast(text) {
      toast.querySelector('.ghv-toast-text').textContent = text;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.hidden = true; }, 2200);
    }

    function hideBar() {
      bar.hidden = true;
      pendingSelection = '';
      pendingAuthor = '';
    }

    function closeLightbox() {
      lightbox.hidden = true;
      activeLbSrc = '';
      activeLbAlt = '';
    }

    function openLightbox(src: string, alt?: string) {
      activeLbSrc = src;
      activeLbAlt = alt || 'Image';
      lightbox.querySelector('.ghv-lightbox-cap').textContent = activeLbAlt;
      const img = lightbox.querySelector('.ghv-lightbox-img') as HTMLImageElement;
      img.src = src;
      img.alt = activeLbAlt;
      lightbox.hidden = false;
    }

    function sourceMeta(detail) {
      if (!detail) return { sourceLabel: 'GitHub', kind: 'github', number: null, sourceUrl: '' };
      if (detail.kind === 'release') {
        return { sourceLabel: `Release ${detail.tagName}`, kind: 'release', number: null, sourceUrl: detail.url || '' };
      }
      return {
        sourceLabel: `${detail.kind === 'pr' ? 'PR' : 'Issue'} #${detail.number}`,
        kind: detail.kind || 'github',
        number: detail.number || null,
        sourceUrl: detail.url || '',
      };
    }

    function flashConfirmed(btn) {
      if (!btn) return;
      const prev = btn.innerHTML;
      btn.classList.add('is-confirmed');
      btn.innerHTML = `${OCTICONS.check}<span>Sent to Clanker</span>`;
      setTimeout(() => {
        btn.classList.remove('is-confirmed');
        btn.innerHTML = prev;
      }, 1500);
    }

    function updateSelectionBar() {
      const sel = window.getSelection?.();
      const text = sel ? sel.toString().trim() : '';
      if (!text || text.length < 2 || !sel.rangeCount || !container.contains(sel.anchorNode)) {
        hideBar();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { hideBar(); return; }
      const anchorEl = (sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement) as Element | null;
      const card = anchorEl?.closest?.('.ghv-card') as HTMLElement | null;
      pendingSelection = text.slice(0, 2000);
      pendingAuthor = card?.dataset?.ghAuthor || '';
      bar.hidden = false;
      const barW = bar.offsetWidth || 260;
      const barH = bar.offsetHeight || 38;
      const hostRect = container.getBoundingClientRect();
      const rawTop = rect.top > barH + 16 ? rect.top - barH - 8 : rect.bottom + 8;
      const top = Math.max(8, Math.min(window.innerHeight - barH - 8, rawTop));
      const minLeft = Math.max(10, hostRect.left + 8);
      const maxLeft = Math.min(window.innerWidth - barW - 10, hostRect.right - barW - 8);
      const left = Math.max(minLeft, Math.min(Math.max(minLeft, maxLeft), rect.left + rect.width / 2 - barW / 2));
      bar.style.top = `${top}px`;
      bar.style.left = `${left}px`;
    }

    bar.addEventListener('mousedown', (e) => e.preventDefault());
    bar.addEventListener('click', (e) => {
      const btn = (e.target as Element | null)?.closest('[data-ghv-act]') as HTMLElement | null;
      if (!btn || !pendingSelection) return;
      const act = btn.dataset.ghvAct;
      if (act === 'copy') {
        try { void navigator.clipboard?.writeText?.(pendingSelection); } catch {}
        showToast('Copied selection');
        hideBar();
        return;
      }
      const d = getDetail();
      const meta = sourceMeta(d);
      const attributed = pendingAuthor ? `@${pendingAuthor}: ${pendingSelection}` : pendingSelection;
      onQuote({
        text: attributed,
        rawText: pendingSelection,
        sourceLabel: meta.sourceLabel,
        sourceUrl: meta.sourceUrl,
        kind: meta.kind,
        number: meta.number,
        author: pendingAuthor,
        focusComposer: act === 'ask',
      });
      showToast(`Quoted ${meta.sourceLabel}${pendingAuthor ? ` · @${pendingAuthor}` : ''} → Clanker`);
      hideBar();
      window.getSelection?.()?.removeAllRanges?.();
    });

    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox) { closeLightbox(); return; }
      const btn = (e.target as Element | null)?.closest('[data-lb]') as HTMLElement | null;
      if (!btn) return;
      const act = btn.dataset.lb;
      if (act === 'close') closeLightbox();
      else if (act === 'open' && activeLbSrc) onOpenExternal(activeLbSrc);
      else if (act === 'quote' && activeLbSrc) {
        const d = getDetail();
        const meta = sourceMeta(d);
        onQuote({
          text: `![${activeLbAlt}](${activeLbSrc})`,
          sourceLabel: meta.sourceLabel,
          sourceUrl: meta.sourceUrl,
          kind: meta.kind,
          number: meta.number,
          focusComposer: false,
        });
        showToast(`Quoted image from ${meta.sourceLabel} → Clanker`);
        closeLightbox();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !lightbox.hidden) {
        e.stopPropagation();
        closeLightbox();
      }
    });

    container.addEventListener('mouseup', () => setTimeout(updateSelectionBar, 10));
    container.addEventListener('keyup', () => setTimeout(updateSelectionBar, 10));
    document.addEventListener('selectionchange', () => {
      if (!window.getSelection?.()?.toString().trim()) hideBar();
    });

    container.addEventListener('click', (e) => {
      const clickTarget = e.target as Element | null;
      // External links
      const link = clickTarget?.closest('a[data-gh-external="1"]');
      if (link) {
        e.preventDefault();
        const href = link.getAttribute('href');
        if (href) onOpenExternal(href);
        return;
      }

      // Copy code block
      const copyBtn = clickTarget?.closest('[data-gh-copy-code="1"]');
      if (copyBtn) {
        const code = copyBtn.closest('.ghv-code-block')?.querySelector('pre code')?.textContent || '';
        try { void navigator.clipboard?.writeText?.(code); } catch {}
        copyBtn.textContent = 'Copied';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
        return;
      }

      // Image zoom lightbox
      const imgWrap = clickTarget?.closest('[data-gh-img-wrap="1"]') as HTMLElement | null;
      if (imgWrap) {
        const img = imgWrap.querySelector('img');
        const src = img?.currentSrc || img?.src || imgWrap.dataset.ghSrc;
        if (src) openLightbox(src, imgWrap.dataset.ghAlt || img?.alt || 'Image');
        return;
      }

      // Header Quote whole PR/Issue/Release button
      const wholeBtn = clickTarget?.closest('[data-gh-quote-whole="1"]');
      if (wholeBtn) {
        const d = getDetail();
        if (!d) return;
        const meta = sourceMeta(d);
        const label = d.kind === 'release' ? `Release ${d.tagName}` : `${meta.sourceLabel}: ${d.title}`;
        const snippet = [label, d.url, plainTextExcerpt(d.body, 550)].filter(Boolean).join('\n');
        onQuote({ text: snippet, sourceLabel: label, sourceUrl: d.url || '', kind: meta.kind, number: meta.number, focusComposer: false });
        flashConfirmed(wholeBtn);
        showToast(`Quoted ${meta.sourceLabel} → Clanker`);
        return;
      }

      // Per-comment Quote button
      const commentBtn = clickTarget?.closest('[data-gh-quote-comment]') as HTMLElement | null;
      if (commentBtn) {
        const d = getDetail();
        if (!d) return;
        const idx = Number(commentBtn.dataset.ghQuoteComment);
        const meta = sourceMeta(d);
        const target = idx === -1 ? { author: d.author, body: d.body } : (d.comments || [])[idx];
        if (!target) return;
        const excerpt = plainTextExcerpt(target.body, 700) || (target.body || '').slice(0, 700);
        const text = target.author ? `@${target.author}:\n${excerpt}` : excerpt;
        onQuote({ text, sourceLabel: meta.sourceLabel, sourceUrl: target.url || meta.sourceUrl, kind: meta.kind, number: meta.number, author: target.author || '', focusComposer: false });
        showToast(`Quoted @${target.author || 'comment'} (${meta.sourceLabel}) → Clanker`);
      }
    });

    /** Wire image error fallbacks (host-authenticated proxy for private GitHub assets + graceful chip). */
    function hydrateMedia() {
      // Avatar errors hide broken img cleanly so crisp monogram remains
      for (const av of container.querySelectorAll('img[data-gh-avatar="1"]')) {
        av.addEventListener('error', () => { av.remove(); }, { once: true });
      }
      for (const img of container.querySelectorAll<HTMLImageElement>('.ghv-img-frame img')) {
        img.addEventListener('error', () => {
          const rawSrc = img.dataset.ghSrc || img.getAttribute('src') || '';
          const wrap = img.closest('.ghv-img-frame');
          if (!wrap) return;
          if (!img.dataset.ghProxied && typeof onFetchImage === 'function' && isGithubImageHost(rawSrc)) {
            img.dataset.ghProxied = '1';
            wrap.classList.add('is-loading');
            Promise.resolve(onFetchImage(rawSrc)).then((dataUrl) => {
              wrap.classList.remove('is-loading');
              if (dataUrl && /^data:image\//i.test(dataUrl)) {
                img.src = dataUrl;
              } else {
                replaceWithImageFallback(wrap, rawSrc, img.alt);
              }
            }).catch(() => {
              wrap.classList.remove('is-loading');
              replaceWithImageFallback(wrap, rawSrc, img.alt);
            });
            return;
          }
          replaceWithImageFallback(wrap, rawSrc, img.alt);
        });
      }
    }

    function replaceWithImageFallback(wrap, rawSrc, alt) {
      if (!wrap?.parentNode) return;
      const chip = document.createElement('span');
      chip.className = 'ghv-img-fallback';
      const label = alt && alt.toLowerCase() !== 'image' ? alt : 'GitHub image attachment';
      chip.innerHTML = `<span>${esc(label)}</span><a href="${esc(rawSrc)}" data-gh-external="1">Open on GitHub ↗</a>`;
      wrap.replaceWith(chip);
    }

    return {
      hydrateMedia,
      showToast,
      hideBar,
      closeLightbox,
      dispose() {
        bar.remove();
        toast.remove();
        lightbox.remove();
      },
    };
  }

  window.ClankerGithubView = {
    OCTICONS,
    esc,
    avatarUrl,
    avatarColor,
    avatarInitials,
    formatDate,
    stateInfo,
    plainTextExcerpt,
    renderGithubMarkdown,
    renderDetailHtml,
    createController,
  };
})();
