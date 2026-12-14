/* Attachment viewers. Office and text page layouts are rendered by the extension host. */
(() => {
  const TEXT_EXT = /\.(jsonl?|md|markdown|txt|log|ya?ml|toml|xml|html?|css|scss|[cm]?js|jsx|tsx?|py|ps1|sh|bat|cmd|sql|ini|cfg|conf|env|rs|go|java|kt|cs|c|h|cpp|hpp|rb|php|lua|swift|vue|svelte|astro)$/i;
  const TEXT_LIMIT = 256 * 1024, THUMB_LIMIT = 64 * 1024, OFFICE_LIMIT = 25 * 1024 * 1024, PART_LIMIT = 16 * 1024 * 1024;
  const MARKDOWN_EXT = /\.(md|markdown|mdx)$/i;
  const MAX_LINES = 3000, MAX_ROWS = 200, MAX_COLS = 40, MAX_BLOCKS = 600;

  const CAD_EXT = /\.(stl|obj|step|stp|igs|iges|3mf|ply|glb|gltf|off|amf|blend|dxf|dwg|gtl|gbl|gts|gbs|gto|gbo|gko|gtp|gbp|gm1|gm2|g1|g2|g3|g4|gbr|drl|xln|pos)$/i;
  const LARGE_CAD_THUMBNAIL = 16 * 1024 * 1024;

  /** What kind of preview an attachment gets, or null (images and PDFs have their own viewers). */
  function kind(attachment) {
    if (!attachment?.uri) return null;
    const name = String(attachment.name || ''), mime = attachment.mime || '';
    if (CAD_EXT.test(name) || attachment.kind === 'cad') return 'cad';
    if (/\.(sldprt|x_t)$/i.test(name)) return 'native-cad';
    if (/\.(zip|rar)$/i.test(name)) return 'archive';
    if (/\.(csv|tsv)$/i.test(name)) return 'table';
    if (/\.docx$/i.test(name)) return 'docx';
    if (/\.doc$/i.test(name)) return 'doc';
    if (/\.xlsx$/i.test(name)) return 'xlsx';
    if (/\.xls$/i.test(name)) return 'xls';
    if (/\.pptx$/i.test(name)) return 'pptx';
    if (/\.pages$/i.test(name)) return 'pages';
    if (/\.numbers$/i.test(name)) return 'numbers';
    if (/\.key$/i.test(name)) return 'key';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return TEXT_EXT.test(name) ? 'text' : null;
  }

  interface AttachmentDocHooks {
    videoEl?: HTMLVideoElement | null;
    cadViewport?: any;
    onMarkup?: any;
    onAttachView?: any;
    onAnswerSelection?: any;
    onBlenderRender?: any;
    onSaveReview?: any;
    onQuoteLayer?: (payload: any) => void;
    [key: string]: any;
  }

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string | null): HTMLElementTagNameMap[K] => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const extension = (name) => (/\.([a-z0-9]+)$/i.exec(name || '')?.[1] || '').slice(0, 4).toUpperCase();
  const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
  const clock = (seconds) => {
    if (!Number.isFinite(seconds)) return '';
    const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
  };

  // ---------- reading ----------
  async function readBytes(uri, limit) {
    const response = await fetch(uri);
    if (!response.ok) throw new Error(`Could not read the file (${response.status})`);
    const reader = response.body.getReader(), chunks = [];
    let total = 0, truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); total += value.length;
      if (total > limit) { truncated = true; reader.cancel().catch(() => {}); break; }
    }
    const bytes = new Uint8Array(Math.min(total, limit));
    let at = 0;
    for (const chunk of chunks) { const part = chunk.subarray(0, Math.max(0, bytes.length - at)); bytes.set(part, at); at += part.length; }
    return { bytes, truncated };
  }
  function decode(bytes, truncated) {
    const label = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    const text = new TextDecoder(label).decode(bytes).replace(/^﻿/, '');
    if (text.includes('\u0000')) throw new Error('This file is not text');
    return truncated ? text.replace(/�$/, '') : text; // a cut multi-byte character at the end is not an error
  }
  const textCache = new Map();
  function readText({ uri, previewTruncated }, limit) {
    const key = `${limit}:${Boolean(previewTruncated)}:${uri}`;
    if (!textCache.has(key)) {
      textCache.set(key, readBytes(uri, limit).then(({ bytes, truncated }) => {
        const partial = truncated || Boolean(previewTruncated);
        return { text: decode(bytes, partial), truncated: partial };
      }));
      textCache.get(key).catch(() => textCache.delete(key));
      if (textCache.size > 24) textCache.delete(textCache.keys().next().value);
    }
    return textCache.get(key);
  }
  const lineCount = (text) => (text ? text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length : 0);

  // ---------- CSV / TSV ----------
  function delimiterFor(name, text) {
    if (/\.tsv$/i.test(name)) return '\t';
    const first = text.slice(0, text.search(/\r|\n|$/));
    const count = (c) => first.split(c).length - 1;
    return count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ',';
  }
  /** Quoted fields, doubled quotes and embedded newlines; stops after `maxRows` rows. */
  function parseDelimited(text, delimiter, maxRows) {
    const rows = []; let row = [], field = '', quoted = false;
    const endField = () => { row.push(field); field = ''; };
    const endRow = () => { endField(); rows.push(row); row = []; };
    for (let i = 0; i < text.length && rows.length < maxRows; i++) {
      const c = text[i];
      if (quoted) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c; }
      else if (c === '"' && field === '') quoted = true;
      else if (c === delimiter) endField();
      else if (c === '\n') endRow();
      else if (c === '\r') { if (text[i + 1] === '\n') i++; endRow(); }
      else field += c;
    }
    if (rows.length < maxRows && (field !== '' || row.length)) endRow();
    return rows;
  }
  const columnName = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

  function renderTable(rows, { header = true, letters = false } = {}) {
    const cols = Math.min(MAX_COLS, Math.max(1, ...rows.map(r => r.length)));
    const table = el('table', 'doc-table');
    const start = header && !letters ? 1 : 0; // the first CSV row is the header; a sheet gets A, B, C instead
    if (letters || header) {
      const tr = el('tr'), head = el('thead');
      tr.append(el('th', 'doc-row-no', ''));
      const source = letters ? Array.from({ length: cols }, (_, c) => columnName(c)) : rows[0] || [];
      for (let c = 0; c < cols; c++) tr.append(el('th', letters ? 'doc-col-letter' : '', source[c] ?? ''));
      head.append(tr); table.append(head);
    }
    const body = el('tbody');
    rows.slice(start, start + MAX_ROWS).forEach((row, i) => {
      const tr = el('tr'); tr.append(el('td', 'doc-row-no', String(i + 1)));
      for (let c = 0; c < cols; c++) tr.append(el('td', /^-?[\d.,]+%?$/.test(row[c] ?? '') ? 'is-number' : '', row[c] ?? ''));
      body.append(tr);
    });
    table.append(body);
    const wrap = el('div', 'doc-table-wrap'); wrap.append(table);
    return wrap;
  }

  // ---------- viewer frame ----------
  function frame(name, info) {
    const root = el('div', 'doc-preview'), head = el('div', 'doc-preview-head');
    const badge = el('span', 'doc-preview-ext', extension(name));
    const title = el('span', 'doc-preview-title', name), meta = el('span', 'doc-preview-info', info || '');
    head.append(badge, title, meta);
    const body = el('div', 'doc-preview-body'), note = el('div', 'doc-preview-note'); note.hidden = true;
    body.setAttribute('role', 'region'); body.setAttribute('aria-label', `Preview of ${name}`); body.tabIndex = 0;
    root.append(head, body, note);
    return { root, body, meta, note, status: (text) => { body.replaceChildren(el('div', 'doc-preview-status', text)); } };
  }

  function textViewer(attachment, name, fmt, headerHost = null) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false;
    let hoistedToggle = null;
    readText(attachment, TEXT_LIMIT).then(({ text, truncated }) => {
      if (disposed) return;
      const lines = text.replace(/\r\n?/g, '\n').split('\n'); if (lines.at(-1) === '') lines.pop();
      const shown = lines.slice(0, MAX_LINES), code = el('pre', 'doc-code');
      const fragment = document.createDocumentFragment();
      for (const line of shown) fragment.append(el('span', 'doc-line', line || ' '));
      code.append(fragment);
      const render = MARKDOWN_EXT.test(name) && typeof window.attachmentDocs?.renderMarkdown === 'function' ? window.attachmentDocs.renderMarkdown : null;
      if (render) {
        // Markdown opens formatted, like in a chat message; "Source" shows the numbered lines.
        const page = el('div', 'doc-md msg-body');
        try { page.append(render(shown.join('\n'))); } catch { page.replaceChildren(); }
        if (page.childNodes.length) {
          const toggle = el('div', 'doc-md-toggle'), show = (source) => {
            view.body.replaceChildren(source ? code : page);
            view.root.classList.toggle('is-source', source);
            for (const b of toggle.children) b.setAttribute('aria-pressed', String(((b as HTMLElement).dataset.mode === 'source') === source));
          };
          for (const [mode, label] of [['preview', 'Preview'], ['source', 'Source']]) {
            const b = el('button', 'doc-md-btn', label); b.type = 'button'; b.dataset.mode = mode;
            b.addEventListener('click', () => show(mode === 'source'));
            toggle.append(b);
          }
          if (headerHost?.meta?.parentNode) {
            headerHost.meta.parentNode.insertBefore(toggle, headerHost.meta);
            hoistedToggle = toggle;
          } else {
            view.root.querySelector('.doc-preview-head').insertBefore(toggle, view.meta);
          }
          show(false);
        } else view.body.replaceChildren(code);
      } else view.body.replaceChildren(code);
      const metaText = `${truncated || lines.length > shown.length ? `${plural(shown.length, 'line')}+` : plural(lines.length, 'line')} · ${fmt(attachment.size)}`;
      view.meta.textContent = metaText;
      if (headerHost?.meta) headerHost.meta.textContent = metaText;
      if (truncated || lines.length > shown.length) { view.note.hidden = false; view.note.textContent = `Showing the first ${lines.length > shown.length ? plural(shown.length, 'line') : fmt(TEXT_LIMIT)} of ${fmt(attachment.size)}. Open the file for the rest.`; }
    }).catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; hoistedToggle?.remove(); hoistedToggle = null; } };
  }

  function tableViewer(attachment, name, fmt) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false;
    readText(attachment, TEXT_LIMIT).then(({ text, truncated }) => {
      if (disposed) return;
      const rows = parseDelimited(text, delimiterFor(name, text), MAX_ROWS + 2);
      if (!rows.length) return view.status('This table is empty');
      const more = truncated || rows.length > MAX_ROWS + 1;
      view.body.replaceChildren(renderTable(rows));
      const shown = Math.min(rows.length - 1, MAX_ROWS), cols = Math.max(...rows.map(r => r.length));
      view.meta.textContent = `${plural(cols, 'column')} · ${more ? `${shown}+` : shown} ${shown === 1 && !more ? 'row' : 'rows'} · ${fmt(attachment.size)}`;
      if (more) { view.note.hidden = false; view.note.textContent = `Showing the first ${plural(shown, 'row')}${cols > MAX_COLS ? ` and ${MAX_COLS} columns` : ''}. Open the file for the rest.`; }
    }).catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; } };
  }

  // ---------- Word and Excel (a small zip reader; no dependencies) ----------
  async function inflate(raw, limit) {
    const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { reader.cancel().catch(() => {}); throw new Error('This part of the file is too large to preview'); }
      chunks.push(value);
    }
    const out = new Uint8Array(total); let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
    return out;
  }
  function openZip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), names = new TextDecoder();
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error('This is not a readable Office file');
    const count = view.getUint16(end + 10, true), entries = new Map(), lower = new Map();
    let p = view.getUint32(end + 16, true);
    for (let n = 0; n < count && p + 46 <= bytes.length && view.getUint32(p, true) === 0x02014b50; n++) {
      const nameLength = view.getUint16(p + 28, true);
      const entryName = names.decode(bytes.subarray(p + 46, p + 46 + nameLength));
      const meta = { method: view.getUint16(p + 10, true), size: view.getUint32(p + 20, true), offset: view.getUint32(p + 42, true) };
      entries.set(entryName, meta);
      lower.set(entryName.toLowerCase(), entryName);
      p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    }
    const lookup = (name) => {
      const clean = String(name || '').replace(/^\/+/, '');
      return entries.get(clean) || entries.get(lower.get(clean.toLowerCase()));
    };
    const readEntry = async (name) => {
      const entry = lookup(name);
      if (!entry) return null;
      const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
      const raw = bytes.subarray(start, start + entry.size);
      if (entry.method !== 0 && entry.method !== 8) throw new Error('This file uses an unsupported compression');
      const data = entry.method === 0 ? raw : await inflate(raw, PART_LIMIT);
      if (data.length > PART_LIMIT) throw new Error('This part of the file is too large to preview');
      return data;
    };
    return {
      has: (name) => Boolean(lookup(name)),
      names: () => [...entries.keys()],
      bytes: readEntry,
      async text(name) {
        const data = await readEntry(name);
        return data ? new TextDecoder().decode(data) : null;
      },
    };
  }
  const xml = (text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('This file could not be read');
    return doc;
  };
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const V = 'urn:schemas-microsoft-com:vml';
  const kids = (node, ns, tag) => [...node.children].filter(c => c.localName === tag && c.namespaceURI === ns);
  const first = (node, ns, tag) => kids(node, ns, tag)[0] || null;
  const flag = (node) => node && !/^(0|false|none)$/i.test(node.getAttributeNS(W, 'val') || 'true');
  const resolveRel = (basePart, target) => window.officeParsers?.resolveRelPath
    ? window.officeParsers.resolveRelPath(basePart, target)
    : (target && !/^(?:https?:|mailto:|#)/i.test(target) ? (target.startsWith('/') ? target.slice(1) : basePart.replace(/[^/]*$/, '') + target) : null);
  const FALLBACK_IMAGE_MIMES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif' };
  const imageMime = (part) => {
    if (window.officeParsers?.mimeForImage) return window.officeParsers.mimeForImage(part);
    const ext = (/\.([a-z0-9]+)$/i.exec(String(part || ''))?.[1] || '').toLowerCase();
    return FALLBACK_IMAGE_MIMES[ext] || null;
  };

  async function loadRels(zip, relsPart, basePart) {
    const rels = new Map();
    const source = await zip.text(relsPart);
    if (!source) return rels;
    try {
      for (const rel of xml(source).getElementsByTagName('Relationship')) {
        const id = rel.getAttribute('Id'), target = rel.getAttribute('Target'), type = rel.getAttribute('Type') || '';
        const resolved = resolveRel(basePart, target);
        if (id && resolved) rels.set(id, { part: resolved, type });
      }
    } catch { /* ignore broken rels */ }
    return rels;
  }

  function makeBlobUrl(bytes, mime, bucket) {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    bucket.push(url);
    return url;
  }

  function revokeAll(bucket) {
    while (bucket.length) { try { URL.revokeObjectURL(bucket.pop()); } catch {} }
  }

  async function resolveMediaUrls(zip, rels, rIds, bucket, cap = 40) {
    const urls = new Map();
    let loaded = 0;
    for (const rId of rIds) {
      if (loaded >= cap || urls.has(rId)) continue;
      const target = rels.get(rId)?.part;
      const mime = imageMime(target);
      if (!target || !mime) continue;
      try {
        const data = await zip.bytes(target);
        if (!data || !data.length) continue;
        urls.set(rId, { url: makeBlobUrl(data, mime, bucket), name: target.split('/').at(-1) || 'image' });
        loaded++;
      } catch { /* skip unreadable media */ }
    }
    return urls;
  }

  function collectImageRelIds(doc) {
    const ids = new Set();
    for (const blip of doc.getElementsByTagNameNS(A, 'blip')) {
      const id = blip.getAttributeNS(R, 'embed') || blip.getAttributeNS(R, 'link');
      if (id) ids.add(id);
    }
    for (const img of doc.getElementsByTagNameNS(V, 'imagedata')) {
      const id = img.getAttributeNS(R, 'id');
      if (id) ids.add(id);
    }
    return ids;
  }

  function docxParagraph(p, mediaUrls = null) {
    const properties = first(p, W, 'pPr'), style = first(properties || p, W, 'pStyle')?.getAttributeNS(W, 'val') || '';
    const level = /^Title$/i.test(style) ? 1 : Number(/^Heading\s?([1-6])/i.exec(style)?.[1]) || 0;
    const block = el((level ? `h${Math.min(level + 1, 6)}` : 'p') as keyof HTMLElementTagNameMap, level ? 'doc-docx-heading' : '');
    if (properties && first(properties, W, 'numPr')) { block.classList.add('doc-docx-item'); }
    let hasImage = false;
    for (const run of p.getElementsByTagNameNS(W, 'r')) {
      let text = '';
      const runImages = [];
      for (const part of run.children) {
        if (part.localName === 't') text += part.textContent;
        else if (part.localName === 'tab') text += '\t';
        else if (part.localName === 'br' || part.localName === 'cr') text += '\n';
        else if (mediaUrls && (part.localName === 'drawing' || part.localName === 'pict')) {
          for (const blip of part.getElementsByTagNameNS(A, 'blip')) {
            const id = blip.getAttributeNS(R, 'embed');
            if (id && mediaUrls.has(id)) runImages.push(mediaUrls.get(id));
          }
          for (const vImg of part.getElementsByTagNameNS(V, 'imagedata')) {
            const id = vImg.getAttributeNS(R, 'id');
            if (id && mediaUrls.has(id)) runImages.push(mediaUrls.get(id));
          }
        }
      }
      if (text) {
        const format = first(run, W, 'rPr'), span = el('span', '', text);
        if (flag(format && first(format, W, 'b'))) span.style.fontWeight = '650';
        if (flag(format && first(format, W, 'i'))) span.style.fontStyle = 'italic';
        if (format && first(format, W, 'u') && first(format, W, 'u').getAttributeNS(W, 'val') !== 'none') span.style.textDecoration = 'underline';
        block.append(span);
      }
      for (const imgInfo of runImages) {
        const img = document.createElement('img');
        img.className = 'doc-docx-img';
        img.src = imgInfo.url;
        img.alt = imgInfo.name;
        img.loading = 'lazy';
        block.append(img);
        hasImage = true;
      }
    }
    if (hasImage && !block.textContent.trim()) block.classList.add('doc-docx-media');
    return block.textContent.trim() || hasImage ? block : null;
  }
  function docxBlocks(source, mediaUrls = null) {
    const body = xml(source).getElementsByTagNameNS(W, 'body')[0], out = [];
    if (!body) throw new Error('This Word file has no text');
    for (const node of body.children) {
      if (out.length >= MAX_BLOCKS) break;
      if (node.localName === 'p') { const block = docxParagraph(node, mediaUrls); if (block) out.push(block); }
      else if (node.localName === 'tbl') {
        const rows = kids(node, W, 'tr').map(tr => kids(tr, W, 'tc').map(tc => kids(tc, W, 'p').map(p => p.textContent).filter(Boolean).join('\n')));
        if (rows.length) out.push(renderTable(rows, { header: false }));
      }
    }
    return out;
  }
  async function readOfficeBytes(attachment) {
    const { bytes, truncated } = await readBytes(attachment.uri, OFFICE_LIMIT);
    if (truncated) throw new Error(`This file is larger than ${Math.round(OFFICE_LIMIT / 1048576)} MB; open it in its own app`);
    return bytes;
  }
  async function officeFile(attachment) {
    return openZip(await readOfficeBytes(attachment));
  }

  function docxViewer(attachment, name, fmt) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false;
    const blobUrls = [];
    (async () => {
      const zip = await officeFile(attachment), source = await zip.text('word/document.xml');
      if (!source) throw new Error('This is not a Word document');
      const doc = xml(source);
      const rels = await loadRels(zip, 'word/_rels/document.xml.rels', 'word/document.xml');
      const mediaUrls = await resolveMediaUrls(zip, rels, collectImageRelIds(doc), blobUrls);
      if (disposed) { revokeAll(blobUrls); return; }
      const blocks = docxBlocks(source, mediaUrls);
      if (!blocks.length) return view.status('This document has no text');
      const page = el('div', 'doc-docx'); page.append(...blocks);
      view.body.replaceChildren(page);
      view.meta.textContent = `Word document${mediaUrls.size ? ` · ${plural(mediaUrls.size, 'image')}` : ''} · ${fmt(attachment.size)}`;
      view.note.hidden = false;
      view.note.textContent = mediaUrls.size
        ? 'Built-in preview (text, tables, and embedded images). Headers and exact pagination are not drawn here.'
        : 'Text and tables only: headers and exact pagination are not drawn here. The agent reads the original file.';
    })().catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; revokeAll(blobUrls); } };
  }

  let officeParsersPromise = null;
  function ensureOfficeParsers() {
    if (window.officeParsers?.parsePptxSlide) return Promise.resolve(window.officeParsers);
    if (window.clankerLazy?.ensureOfficeParsers) return window.clankerLazy.ensureOfficeParsers();
    const url = window.CLANKER_LAZY_ASSETS?.officeParsers;
    if (!url) return Promise.resolve(window.officeParsers || null);
    if (!officeParsersPromise) {
      officeParsersPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = url;
        s.async = false;
        s.onload = () => resolve(window.officeParsers || null);
        s.onerror = () => { officeParsersPromise = null; resolve(window.officeParsers || null); };
        document.head.append(s);
      });
    }
    return officeParsersPromise;
  }

  function docViewer(attachment, name, fmt) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false, delegate = null;
    (async () => {
      const [bytes] = await Promise.all([readOfficeBytes(attachment), ensureOfficeParsers()]);
      if (disposed) return;
      if (!window.officeParsers?.parseDoc) throw new Error('Legacy Word parser unavailable');
      const parsed = window.officeParsers.parseDoc(bytes);
      if (parsed.isZip) {
        delegate = docxViewer(attachment, name, fmt);
        view.root.replaceChildren(...delegate.element.childNodes);
        return;
      }
      if (!parsed.blocks?.length) return view.status('This document has no readable text');
      const page = el('div', 'doc-docx');
      for (const block of parsed.blocks) {
        if (block.type === 'table' && block.rows?.length) page.append(renderTable(block.rows, { header: false }));
        else if (block.text) page.append(el('p', '', block.text));
      }
      view.body.replaceChildren(page);
      const label = parsed.format === 'rtf' ? 'RTF document' : parsed.format === 'html' ? 'HTML Word document' : 'Word 97–2003 document';
      view.meta.textContent = `${label} · ${fmt(attachment.size)}`;
      view.note.hidden = false;
      view.note.textContent = 'Built-in text preview. Switch to Page layout if LibreOffice is installed for full formatting.';
    })().catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; delegate?.dispose?.(); } };
  }

  function renderSheetsView(view, sheets, fmt, size, noteText) {
    const tabs = el('div', 'doc-sheet-tabs'); tabs.setAttribute('role', 'tablist');
    const pane = el('div', 'doc-sheet-pane');
    let current = -1;
    const show = async (index) => {
      current = index;
      [...tabs.children].forEach((tab, i) => { tab.setAttribute('aria-selected', String(i === index)); (tab as HTMLElement).tabIndex = i === index ? 0 : -1; });
      pane.replaceChildren(el('div', 'doc-preview-status', 'Loading…'));
      try {
        const rows = typeof sheets[index].load === 'function' ? await sheets[index].load() : sheets[index].rows;
        if (current !== index) return;
        if (!rows?.length) pane.replaceChildren(el('div', 'doc-preview-status', 'This sheet is empty'));
        else pane.replaceChildren(renderTable(rows, { letters: true }));
        view.note.hidden = !noteText && (rows?.length || 0) < MAX_ROWS;
        view.note.textContent = noteText || `Showing the first ${MAX_ROWS} rows. Values only: formulas, formats and dates are shown as stored.`;
      } catch (error) { if (current === index) pane.replaceChildren(el('div', 'doc-preview-status', error.message || 'Preview unavailable')); }
    };
    sheets.forEach((sheet, i) => {
      const tab = el('button', 'doc-sheet-tab', sheet.name); tab.type = 'button'; tab.setAttribute('role', 'tab');
      tab.addEventListener('click', (event) => { event.stopPropagation(); void show(i); });
      tabs.append(tab);
    });
    view.body.replaceChildren(pane);
    view.body.before(tabs);
    view.meta.textContent = `${plural(sheets.length, 'sheet')} · ${fmt(size)}`;
    return show(0);
  }

  function xlsViewer(attachment, name, fmt) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false, delegate = null;
    (async () => {
      const [bytes] = await Promise.all([readOfficeBytes(attachment), ensureOfficeParsers()]);
      if (disposed) return;
      if (!window.officeParsers?.parseXls) throw new Error('Legacy Excel parser unavailable');
      const parsed = window.officeParsers.parseXls(bytes);
      if (parsed.isZip) {
        delegate = xlsxViewer(attachment, name, fmt);
        view.root.replaceChildren(...delegate.element.childNodes);
        return;
      }
      if (!parsed.sheets?.length) throw new Error('This workbook has no sheets');
      await renderSheetsView(view, parsed.sheets, fmt, attachment.size, '');
    })().catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; delegate?.dispose?.(); } };
  }

  // ---------- PowerPoint (.pptx) native slide reader & layer inspector ----------
  const PPTX_KIND_ICONS = {
    text: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3.5h10M8 3.5v9M5.75 12.5h4.5"/></svg>',
    shape: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" aria-hidden="true"><rect x="2.75" y="3.5" width="10.5" height="9" rx="1.8"/></svg>',
    image: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.25" y="3" width="11.5" height="10" rx="1.6"/><circle cx="6" cy="6.4" r="1.1"/><path d="m3.5 11.2 3-3 2.3 2.2 1.6-1.5 2.1 2.3"/></svg>',
    table: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="2.25" y="3" width="11.5" height="10" rx="1.5"/><path d="M2.5 6.5h11M2.5 9.8h11M6.5 3.2v9.6M10.2 3.2v9.6"/></svg>',
    group: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="7.2" height="7.2" rx="1.3"/><rect x="6.3" y="6.3" width="7.2" height="7.2" rx="1.3"/></svg>',
    layers: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.4 13.5 5.4 8 8.4 2.5 5.4 8 2.4Z"/><path d="m2.5 8.3 5.5 3 5.5-3"/><path d="m2.5 11.1 5.5 3 5.5-3"/></svg>',
    fanout: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6.5" width="7.5" height="7" rx="1.2"/><path d="M5 4.5h6.5a1.2 1.2 0 0 1 1.2 1.2V11"/><path d="M7.5 2.5h5.3A1.2 1.2 0 0 1 14 3.7v4.8"/></svg>',
    cycle: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 6.5A4.8 4.8 0 0 0 4 4.8M3.5 9.5a4.8 4.8 0 0 0 8.5 1.7"/><path d="M3.2 2.9v2.4h2.4M12.8 13.1v-2.4h-2.4"/></svg>',
    covered: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4.5" width="6.5" height="6.5" rx="1" stroke-dasharray="1.8 1.5"/><rect x="5.5" y="2.5" width="6.5" height="6.5" rx="1"/></svg>',
  };

  const PPTX_KIND_LABELS = { text: 'Text', shape: 'Shape', image: 'Image', table: 'Table', group: 'Group' };

  function parsePptxParagraph(pNode) {
    const pPr = first(pNode, A, 'pPr');
    const level = Number(pPr?.getAttribute('lvl')) || 0;
    const align = pPr?.getAttribute('algn') || '';
    const hasBullet = pPr && !first(pPr, A, 'buNone') && (first(pPr, A, 'buChar') || first(pPr, A, 'buAutoNum') || level > 0);
    const runs = [];
    for (const child of pNode.children) {
      if (child.localName === 'r' && child.namespaceURI === A) {
        const text = first(child, A, 't')?.textContent || '';
        if (!text) continue;
        const rPr = first(child, A, 'rPr');
        const bold = rPr?.getAttribute('b') === '1';
        const italic = rPr?.getAttribute('i') === '1';
        const underline = rPr?.getAttribute('u') && rPr.getAttribute('u') !== 'none';
        const sizePt = Number(rPr?.getAttribute('sz')) ? Number(rPr.getAttribute('sz')) / 100 : 0;
        const srgb = rPr?.getElementsByTagNameNS(A, 'srgbClr')?.[0]?.getAttribute('val') || '';
        runs.push({ text, bold, italic, underline, sizePt, color: /^[0-9a-f]{6}$/i.test(srgb) ? `#${srgb}` : '' });
      } else if (child.localName === 'br' && child.namespaceURI === A) {
        runs.push({ text: '\n' });
      } else if (child.localName === 'fld' && child.namespaceURI === A) {
        const text = first(child, A, 't')?.textContent || '';
        if (text) runs.push({ text });
      }
    }
    const plain = runs.map((r) => r.text).join('').trim();
    return plain ? { level, align, bullet: Boolean(hasBullet), runs } : null;
  }

  function renderPptxRuns(container, runs, applyColor = false) {
    for (const r of runs) {
      const span = el('span', '', r.text);
      if (r.bold) span.style.fontWeight = '650';
      if (r.italic) span.style.fontStyle = 'italic';
      if (r.underline) span.style.textDecoration = 'underline';
      if (applyColor && r.color) span.style.color = r.color;
      container.append(span);
    }
  }

  function fallbackOrderLayers(layers) {
    if (window.officeParsers?.orderLayersForPanel) return window.officeParsers.orderLayersForPanel(layers);
    return [...(layers || [])].sort((a, b) => b.zIndex - a.zIndex);
  }

  function fallbackHitTest(layers, xPct, yPct, opts) {
    if (window.officeParsers?.hitTestLayers) return window.officeParsers.hitTestLayers(layers, xPct, yPct, opts);
    return [...(layers || [])]
      .filter((l) => (opts?.includeGroups || l.kind !== 'group') && l.bounds && xPct >= l.bounds.x && xPct <= l.bounds.x + l.bounds.w && yPct >= l.bounds.y && yPct <= l.bounds.y + l.bounds.h)
      .sort((a, b) => b.zIndex - a.zIndex);
  }

  function fallbackCycleAtPoint(layers, xPct, yPct, currentId, opts) {
    if (window.officeParsers?.cycleLayerAtPoint) return window.officeParsers.cycleLayerAtPoint(layers, xPct, yPct, currentId, opts);
    const hits = fallbackHitTest(layers, xPct, yPct, opts);
    if (!hits.length) return { layer: null, hits, index: -1 };
    const idx = currentId ? hits.findIndex((l) => l.layerId === currentId) : -1;
    const next = idx >= 0 ? (idx + 1) % hits.length : 0;
    return { layer: hits[next], hits, index: next };
  }

  function fallbackOverlapStack(layers, targetId) {
    if (window.officeParsers?.findOverlappingStack) return window.officeParsers.findOverlappingStack(layers, targetId);
    const target = (layers || []).find((l) => l.layerId === targetId);
    if (!target) return [];
    const cx = target.bounds.x + target.bounds.w / 2;
    const cy = target.bounds.y + target.bounds.h / 2;
    return fallbackHitTest(layers, cx, cy, { includeGroups: false });
  }

  function pptxSlideContent(slideXml, mediaUrls, notesXml = null, options = {}) {
    if (window.officeParsers?.parsePptxSlide) {
      return window.officeParsers.parsePptxSlide(slideXml, {
        ...options,
        mediaUrls,
        notesXml,
      });
    }
    // Lightweight fallback if officeParsers has not been loaded yet.
    const doc = xml(slideXml);
    const spTree = doc.getElementsByTagNameNS(P, 'spTree')[0];
    const items = [];
    const layers = [];
    if (spTree) {
      for (const node of spTree.children) {
        if (node.localName === 'sp') {
          const phType = node.getElementsByTagNameNS(P, 'ph')[0]?.getAttribute('type') || '';
          if (phType === 'sldNum' || phType === 'ftr' || phType === 'dt') continue;
          const txBody = first(node, P, 'txBody');
          if (!txBody) continue;
          const paragraphs = kids(txBody, A, 'p').map(parsePptxParagraph).filter(Boolean);
          if (!paragraphs.length) continue;
          const role = /^(?:title|ctrTitle)$/i.test(phType) ? 'title' : /^subTitle$/i.test(phType) ? 'subtitle' : 'body';
          const text = paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n').trim();
          const cNvPr = node.getElementsByTagNameNS(P, 'cNvPr')[0];
          const rawName = cNvPr?.getAttribute('name') || `Text ${layers.length + 1}`;
          const zIndex = layers.length;
          const layerId = `s0-l${zIndex}`;
          const bounds = { x: 6, y: Math.min(82, 8 + zIndex * 20), w: 88, h: 18, emu: null, hasExplicitBounds: false };
          layers.push({ layerId, shapeId: cNvPr?.getAttribute('id') || '', kind: 'text', name: text ? `${rawName} — ${text.slice(0, 34)}` : rawName, rawName, zIndex, parentGroupId: null, depth: 0, childIds: [], bounds, rotation: 0, style: { fill: null, fillOpacity: 1, stroke: null, strokeWidthPx: 0, shapePreset: 'rect' }, role, paragraphs, text, textPreview: text.slice(0, 48), coveredBy: [], isCovered: false });
          items.push({ kind: 'text', role, paragraphs, layerId, zIndex, bounds, name: rawName });
        } else if (node.localName === 'pic') {
          const blip = node.getElementsByTagNameNS(A, 'blip')[0];
          const rId = blip?.getAttributeNS(R, 'embed');
          if (rId && mediaUrls?.has(rId)) {
            const media = mediaUrls.get(rId);
            const zIndex = layers.length;
            const layerId = `s0-l${zIndex}`;
            const bounds = { x: 10, y: Math.min(60, 10 + zIndex * 18), w: 80, h: 34, emu: null, hasExplicitBounds: false };
            layers.push({ layerId, shapeId: '', kind: 'image', name: media.name || `Image ${zIndex + 1}`, rawName: media.name || 'Image', zIndex, parentGroupId: null, depth: 0, childIds: [], bounds, rotation: 0, style: { fill: null, fillOpacity: 1, stroke: null, strokeWidthPx: 0, shapePreset: 'rect' }, role: null, paragraphs: [], text: '', textPreview: '', url: media.url, imageName: media.name, coveredBy: [], isCovered: false });
            items.push({ kind: 'image', ...media, layerId, zIndex, bounds });
          }
        } else if (node.localName === 'graphicFrame') {
          const tbl = node.getElementsByTagNameNS(A, 'tbl')[0];
          if (!tbl) continue;
          const rows = kids(tbl, A, 'tr').slice(0, MAX_ROWS).map((tr) =>
            kids(tr, A, 'tc').slice(0, MAX_COLS).map((tc) =>
              [...tc.getElementsByTagNameNS(A, 'p')].map((p) => [...p.getElementsByTagNameNS(A, 't')].map((t) => t.textContent).join('')).filter(Boolean).join('\n')));
          if (rows.length) {
            const zIndex = layers.length;
            const layerId = `s0-l${zIndex}`;
            const bounds = { x: 6, y: Math.min(65, 12 + zIndex * 18), w: 88, h: 28, emu: null, hasExplicitBounds: false };
            layers.push({ layerId, shapeId: '', kind: 'table', name: `Table ${zIndex + 1}`, rawName: `Table ${zIndex + 1}`, zIndex, parentGroupId: null, depth: 0, childIds: [], bounds, rotation: 0, style: { fill: null, fillOpacity: 1, stroke: null, strokeWidthPx: 0, shapePreset: 'rect' }, role: null, paragraphs: [], text: rows.map((r) => r.join('\t')).join('\n'), textPreview: rows[0]?.join(' · ') || '', rows, coveredBy: [], isCovered: false });
            items.push({ kind: 'table', rows, layerId, zIndex, bounds });
          }
        }
      }
    }
    let notes = '';
    if (notesXml) {
      try {
        const ndoc = xml(notesXml);
        const lines = [];
        for (const sp of ndoc.getElementsByTagNameNS(P, 'sp')) {
          const ph = sp.getElementsByTagNameNS(P, 'ph')[0]?.getAttribute('type') || '';
          if (ph === 'sldNum' || ph === 'sldImg') continue;
          const tx = first(sp, P, 'txBody');
          if (!tx) continue;
          for (const p of kids(tx, A, 'p')) {
            const line = [...p.getElementsByTagNameNS(A, 't')].map((t) => t.textContent).join('').trim();
            if (line) lines.push(line);
          }
        }
        notes = lines.join('\n');
      } catch { /* ignore broken notes */ }
    }
    return { items, layers, notes, background: null, slideSize: { cx: 12192000, cy: 6858000, aspectRatio: 16 / 9 } };
  }

  function formatLayerDimensions(layer, slideSize) {
    if (!layer?.bounds) return '';
    const { w, h, emu } = layer.bounds;
    if (emu && emu.cx > 0 && emu.cy > 0) {
      const wIn = (emu.cx / 914400).toFixed(1).replace(/\.0$/, '');
      const hIn = (emu.cy / 914400).toFixed(1).replace(/\.0$/, '');
      return `${Math.round(w)}% × ${Math.round(h)}% (${wIn}" × ${hIn}")`;
    }
    if (slideSize?.widthIn && slideSize?.heightIn) {
      const wIn = ((w / 100) * slideSize.widthIn).toFixed(1).replace(/\.0$/, '');
      const hIn = ((h / 100) * slideSize.heightIn).toFixed(1).replace(/\.0$/, '');
      return `${Math.round(w)}% × ${Math.round(h)}% (${wIn}" × ${hIn}")`;
    }
    return `${Math.round(w)}% × ${Math.round(h)}%`;
  }

  function copyPlainText(text) {
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Promise.resolve(ok);
    } catch {
      return Promise.resolve(false);
    }
  }

  function quoteLayerIntoChat(viewRoot, { fileName, slideNumber, layer, hooks }) {
    const snippet = (layer.text || layer.textPreview || layer.name || '').trim();
    const header = `[${fileName} · Slide ${slideNumber} · ${layer.rawName || layer.name} (z=${layer.zIndex})]`;
    const quote = snippet ? `> ${header}\n> ${snippet.replace(/\r?\n/g, '\n> ')}` : `> ${header}`;
    if (typeof hooks?.onQuoteLayer === 'function') {
      hooks.onQuoteLayer({ fileName, slideNumber, layer, quote });
    }
    viewRoot.dispatchEvent(new CustomEvent('clanker-pptx-quote', {
      bubbles: true,
      detail: { fileName, slideNumber, layerId: layer.layerId, name: layer.name, zIndex: layer.zIndex, text: snippet, quote },
    }));
    const promptInput = document.getElementById('promptInput') as HTMLTextAreaElement | HTMLInputElement | null;
    if (promptInput && 'value' in promptInput) {
      const cur = String(promptInput.value || '');
      const sep = cur && !cur.endsWith('\n') ? '\n\n' : '';
      promptInput.value = `${cur}${sep}${quote}\n`;
      promptInput.dispatchEvent(new Event('input', { bubbles: true }));
      promptInput.focus();
      const closeBtn = viewRoot.closest('.image-lightbox')?.querySelector('.image-lightbox-close') as HTMLElement | null;
      if (closeBtn) closeBtn.click();
    }
    return quote;
  }

  function isLightHexColor(cssColor) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(cssColor || '').trim());
    if (!m) return false;
    const r = parseInt(m[1], 16) / 255;
    const g = parseInt(m[2], 16) / 255;
    const b = parseInt(m[3], 16) / 255;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.62;
  }

  function buildLayerTagContent(container, layer) {
    container.append(
      el('span', 'pptx-tag-name', `#${layer.rawName || layer.name}`),
      el('span', 'pptx-tag-z', `· z=${layer.zIndex}`),
    );
  }

  function buildPptxLayerElement(layer, visualSlot, totalVisual) {
    const node = el('div', `pptx-layer is-kind-${layer.kind}`);
    node.dataset.layerId = layer.layerId;
    node.dataset.layerKind = layer.kind;
    node.dataset.zIndex = String(layer.zIndex);
    if (layer.parentGroupId) node.dataset.parentGroupId = layer.parentGroupId;
    node.style.left = `${layer.bounds.x}%`;
    node.style.top = `${layer.bounds.y}%`;
    node.style.width = `${layer.bounds.w}%`;
    node.style.height = `${layer.bounds.h}%`;
    node.style.zIndex = String(layer.zIndex + 1);
    const centeredSlot = visualSlot - (totalVisual - 1) / 2;
    const fanStep = Math.min(1, 5 / Math.max(1, totalVisual));
    node.style.setProperty('--layer-slot', String(centeredSlot));
    node.style.setProperty('--layer-index', String(visualSlot));
    node.style.setProperty('--fan-step', String(fanStep));
    if (layer.rotation) node.style.setProperty('--layer-rot', `${layer.rotation}deg`);

    const content = el('div', 'pptx-layer-body');
    const st = layer.style || {};
    if (layer.kind === 'shape' || (layer.kind === 'text' && (st.fill || st.stroke))) {
      if (st.fill) content.style.background = st.fill;
      if (st.stroke) content.style.border = `${st.strokeWidthPx || 1}px solid ${st.stroke}`;
      if (st.shapePreset === 'roundRect') content.classList.add('is-round-rect');
      else if (st.shapePreset === 'ellipse') content.classList.add('is-ellipse');
    }
    if (layer.kind === 'shape' && !st.fill && !st.stroke) {
      content.classList.add('is-default-shape');
    }

    if (layer.kind === 'image') {
      if (layer.url) {
        const img = document.createElement('img');
        img.className = 'pptx-layer-img';
        img.src = layer.url;
        img.alt = layer.imageName || layer.rawName || 'Slide image';
        img.draggable = false;
        content.append(img);
      } else {
        const stub = el('div', 'pptx-layer-img-stub');
        stub.innerHTML = PPTX_KIND_ICONS.image;
        stub.append(el('span', '', layer.imageName || layer.rawName || 'Image'));
        content.append(stub);
      }
      if (st.stroke) content.style.border = `${st.strokeWidthPx || 1}px solid ${st.stroke}`;
    } else if (layer.kind === 'table' && layer.rows?.length) {
      content.classList.add('is-table');
      content.append(renderTable(layer.rows, { header: true }));
    } else if (layer.kind === 'group') {
      content.classList.add('is-group-box');
    } else if (layer.paragraphs?.length) {
      const textWrap = el('div', `pptx-layer-text${layer.role ? ` is-${layer.role}` : ''}`);
      let lightRunCount = 0;
      let coloredRunCount = 0;
      for (const para of layer.paragraphs) {
        const pEl = el('p', para.bullet ? 'doc-slide-bullet' : 'doc-slide-p');
        if (para.level > 0) pEl.style.paddingLeft = `${Math.min(para.level, 4) * 1.1 + (para.bullet ? 1.1 : 0)}em`;
        if (para.align === 'ctr') pEl.style.textAlign = 'center';
        else if (para.align === 'r') pEl.style.textAlign = 'right';
        for (const r of para.runs) {
          if (r.color) {
            coloredRunCount++;
            if (isLightHexColor(r.color)) lightRunCount++;
          }
        }
        renderPptxRuns(pEl, para.runs, true);
        textWrap.append(pEl);
      }
      if (!st.fill && coloredRunCount > 0 && lightRunCount / coloredRunCount >= 0.5) {
        node.classList.add('has-light-text');
      }
      content.append(textWrap);
    } else if (layer.subKind === 'chart') {
      content.classList.add('is-default-shape', 'is-chart-stub');
      content.append(el('span', '', layer.rawName || 'Chart'));
    }

    // Miniature z-index pill shown on each separated plane in Fanned-Out mode
    const zChip = el('span', 'pptx-fan-chip', `z${layer.zIndex}`);
    zChip.setAttribute('aria-hidden', 'true');
    // Floating selection tag attached to the layer itself when Fanned-Out mode is active
    const floatTag = el('span', 'pptx-layer-float-tag');
    buildLayerTagContent(floatTag, layer);
    floatTag.setAttribute('aria-hidden', 'true');

    node.append(content, zChip, floatTag);
    return node;
  }

  function buildSlideDeckUi(view, { count, aspectRatio = 16 / 9, renderSlide, label = 'Slide' }) {
    const deck = el('div', 'doc-slides');
    const stage = el('div', 'doc-slide-stage');
    const card = el('div', 'doc-slide-card');
    card.style.setProperty('--slide-ar', String(Math.max(1.1, Math.min(2.4, aspectRatio || 16 / 9))));
    stage.append(card);

    const notesWrap = el('details', 'doc-slide-notes');
    notesWrap.hidden = true;
    const notesSum = el('summary', '', 'Speaker notes');
    const notesBody = el('div', 'doc-slide-notes-body');
    notesWrap.append(notesSum, notesBody);

    const controls = el('div', 'pdf-preview-controls doc-slide-controls');
    const prev = el('button', '', '‹'); prev.type = 'button'; prev.setAttribute('aria-label', `Previous ${label.toLowerCase()}`);
    const status = el('span'); status.setAttribute('role', 'status');
    const next = el('button', '', '›'); next.type = 'button'; next.setAttribute('aria-label', `Next ${label.toLowerCase()}`);
    controls.append(prev, status, next);

    deck.append(stage, notesWrap, controls);
    view.body.replaceChildren(deck);

    let index = 0, ticket = 0;
    const updateButtons = () => {
      prev.disabled = index <= 0;
      next.disabled = index >= count - 1;
      status.textContent = `${label} ${index + 1} of ${count}`;
    };
    const show = async (target) => {
      index = Math.max(0, Math.min(count - 1, target));
      const myTicket = ++ticket;
      updateButtons();
      card.replaceChildren(el('div', 'doc-preview-status', 'Loading…'));
      notesWrap.hidden = true;
      notesWrap.open = false;
      try {
        const result = await renderSlide(index);
        if (myTicket !== ticket) return;
        card.replaceChildren(result.node);
        if (result.notes) {
          notesBody.textContent = result.notes;
          notesWrap.hidden = false;
        }
      } catch (error) {
        if (myTicket === ticket) card.replaceChildren(el('div', 'doc-preview-status', error.message || 'Could not render slide'));
      }
    };
    prev.onclick = (e) => { e.stopPropagation(); if (index > 0) void show(index - 1); };
    next.onclick = (e) => { e.stopPropagation(); if (index < count - 1) void show(index + 1); };
    const onKey = (e) => {
      if (e.key === 'ArrowLeft' && index > 0) { e.preventDefault(); void show(index - 1); }
      else if (e.key === 'ArrowRight' && index < count - 1) { e.preventDefault(); void show(index + 1); }
    };
    view.body.addEventListener('keydown', onKey);
    void show(0);
    return () => { ticket++; view.body.removeEventListener('keydown', onKey); };
  }

  function buildPptxDeckUi(view, { count, aspectRatio = 16 / 9, loadSlide, fileName, hooks = {} }) {
    const deck = el('div', 'doc-slides is-pptx-deck');
    const workspace = el('div', 'pptx-workspace');
    const mainCol = el('div', 'pptx-main');
    const stage = el('div', 'doc-slide-stage pptx-stage');
    const card = el('div', 'doc-slide-card pptx-slide-card');
    card.style.setProperty('--slide-ar', String(Math.max(1.1, Math.min(2.4, aspectRatio || 16 / 9))));
    stage.append(card);

    // Selection detail bar (unobtrusive strip beneath slide stage)
    const selBar = el('div', 'pptx-selection-bar');
    selBar.hidden = true;
    selBar.setAttribute('role', 'region');
    selBar.setAttribute('aria-label', 'Selected slide layer');

    const notesWrap = el('details', 'doc-slide-notes');
    notesWrap.hidden = true;
    const notesSum = el('summary', '', 'Speaker notes');
    const notesBody = el('div', 'doc-slide-notes-body');
    notesWrap.append(notesSum, notesBody);

    mainCol.append(stage, selBar, notesWrap);

    // Collapsible right-hand Layers panel
    const panel = el('aside', 'pptx-layers-panel');
    panel.setAttribute('aria-label', 'Slide layers');
    const panelHead = el('div', 'pptx-layers-head');
    const panelTitle = el('span', 'pptx-layers-title', 'Layers');
    const panelCount = el('span', 'pptx-layers-count', '0');
    const panelClear = el('button', 'pptx-layers-clear', 'Clear');
    panelClear.type = 'button';
    panelClear.hidden = true;
    panelHead.append(panelTitle, panelCount, panelClear);
    const panelList = el('div', 'pptx-layers-list');
    panelList.setAttribute('role', 'listbox');
    panelList.setAttribute('aria-label', 'Slide layers in stacking order');
    panelList.tabIndex = 0;
    const panelHint = el('div', 'pptx-layers-hint', 'Front to back · Alt+Click slide to cycle covered');
    panel.append(panelHead, panelList, panelHint);

    workspace.append(mainCol, panel);

    // Toolbar controls (slide nav + Layers toggle + Fan out toggle + Cycle underneath)
    const controls = el('div', 'pdf-preview-controls doc-slide-controls pptx-controls');
    const prev = el('button', 'pptx-nav-btn', '‹'); prev.type = 'button'; prev.setAttribute('aria-label', 'Previous slide');
    const status = el('span', 'pptx-slide-status'); status.setAttribute('role', 'status');
    const next = el('button', 'pptx-nav-btn', '›'); next.type = 'button'; next.setAttribute('aria-label', 'Next slide');
    const sep = el('span', 'pptx-controls-sep'); sep.setAttribute('aria-hidden', 'true');

    const layersBtn = el('button', 'pptx-ctrl-btn');
    layersBtn.type = 'button';
    layersBtn.dataset.action = 'toggle-layers';
    layersBtn.setAttribute('aria-pressed', 'true');
    layersBtn.innerHTML = `${PPTX_KIND_ICONS.layers}<span>Layers</span><b class="pptx-ctrl-badge">0</b>`;

    const fanBtn = el('button', 'pptx-ctrl-btn');
    fanBtn.type = 'button';
    fanBtn.dataset.action = 'toggle-fanout';
    fanBtn.setAttribute('aria-pressed', 'false');
    fanBtn.innerHTML = `${PPTX_KIND_ICONS.fanout}<span>Fan out</span>`;

    const cycleBtn = el('button', 'pptx-ctrl-btn pptx-cycle-btn');
    cycleBtn.type = 'button';
    cycleBtn.dataset.action = 'cycle-underneath';
    cycleBtn.hidden = true;
    cycleBtn.title = 'Select the next overlapping layer underneath (Alt+Click)';
    cycleBtn.innerHTML = `${PPTX_KIND_ICONS.cycle}<span class="pptx-cycle-label">Cycle underneath</span>`;

    controls.append(prev, status, next, sep, layersBtn, fanBtn, cycleBtn);
    deck.append(workspace, controls);
    view.body.replaceChildren(deck);

    let index = 0;
    let ticket = 0;
    let activeSlide = null;
    let orderedLayers = [];
    let layerDomMap = new Map();
    let rowDomMap = new Map();
    let overlayNode = null;
    let selectedLayerId = null;
    let hoveredLayerId = null;
    let layersOpen = true;
    let fannedOut = false;
    let lastHitPoint = null;
    let copyTimer = null;
    let quoteTimer = null;

    const getSelectedLayer = () => activeSlide?.layers?.find((l) => l.layerId === selectedLayerId) || null;

    const getOverlapContext = () => {
      if (!activeSlide?.layers?.length) return { hits: [], index: -1 };
      if (lastHitPoint) {
        const hits = fallbackHitTest(activeSlide.layers, lastHitPoint.xPct, lastHitPoint.yPct, { includeGroups: false });
        if (hits.length > 1 && (!selectedLayerId || hits.some((l) => l.layerId === selectedLayerId))) {
          return { hits, index: selectedLayerId ? hits.findIndex((l) => l.layerId === selectedLayerId) : 0 };
        }
      }
      if (selectedLayerId) {
        const hits = fallbackOverlapStack(activeSlide.layers, selectedLayerId);
        if (hits.length > 1) {
          return { hits, index: hits.findIndex((l) => l.layerId === selectedLayerId) };
        }
      }
      return { hits: [], index: -1 };
    };

    const syncButtons = () => {
      prev.disabled = index <= 0;
      next.disabled = index >= count - 1;
      status.textContent = `Slide ${index + 1} of ${count}`;
      const layerCount = activeSlide?.layers?.length || 0;
      const badge = layersBtn.querySelector('.pptx-ctrl-badge');
      if (badge) badge.textContent = String(layerCount);
      panelCount.textContent = String(layerCount);
      layersBtn.setAttribute('aria-pressed', String(layersOpen));
      panel.hidden = !layersOpen;
      deck.classList.toggle('is-layers-open', layersOpen);
      fanBtn.setAttribute('aria-pressed', String(fannedOut));
      deck.classList.toggle('is-fanned', fannedOut);
      deck.classList.toggle('has-selection', Boolean(selectedLayerId));
      panelClear.hidden = !selectedLayerId;

      const overlap = getOverlapContext();
      if (overlap.hits.length > 1) {
        cycleBtn.hidden = false;
        const pos = overlap.index >= 0 ? `${overlap.index + 1}/${overlap.hits.length}` : `${overlap.hits.length}`;
        const lbl = cycleBtn.querySelector('.pptx-cycle-label');
        if (lbl) lbl.textContent = `Cycle underneath (${pos})`;
      } else {
        cycleBtn.hidden = true;
      }
    };

    const renderSelectionBar = () => {
      const layer = getSelectedLayer();
      if (!layer) {
        selBar.hidden = true;
        selBar.replaceChildren();
        return;
      }
      selBar.hidden = false;
      const info = el('div', 'pptx-sel-info');
      const kindPill = el('span', `pptx-kind-pill is-kind-${layer.kind}`, PPTX_KIND_LABELS[layer.kind] || layer.kind);
      const nameEl = el('strong', 'pptx-sel-name', layer.rawName || layer.name);
      nameEl.title = layer.name;
      const zPill = el('span', 'pptx-sel-meta', `z=${layer.zIndex}`);
      const dimText = formatLayerDimensions(layer, activeSlide?.slideSize);
      const dimEl = dimText ? el('span', 'pptx-sel-meta', dimText) : null;
      info.append(kindPill, nameEl, zPill);
      if (dimEl) info.append(dimEl);
      if (layer.isCovered) info.append(el('span', 'pptx-sel-covered', 'Covered'));

      const snippetText = (layer.textPreview || '').trim();
      const snippetEl = snippetText ? el('span', 'pptx-sel-snippet', `“${snippetText}”`) : null;
      if (snippetEl) snippetEl.title = layer.text || snippetText;

      const actions = el('div', 'pptx-sel-actions');
      if (layer.text && layer.text.trim()) {
        const copyBtn = el('button', 'pptx-sel-btn', 'Copy text');
        copyBtn.type = 'button';
        copyBtn.dataset.action = 'copy-layer-text';
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void copyPlainText(layer.text).then((ok) => {
            clearTimeout(copyTimer);
            copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
            copyTimer = setTimeout(() => { copyBtn.textContent = 'Copy text'; }, 1400);
          });
        });

        const quoteBtn = el('button', 'pptx-sel-btn is-primary', 'Quote in chat');
        quoteBtn.type = 'button';
        quoteBtn.dataset.action = 'quote-layer-text';
        quoteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          quoteLayerIntoChat(view.root, { fileName, slideNumber: index + 1, layer, hooks });
          clearTimeout(quoteTimer);
          quoteBtn.textContent = 'Quoted';
          quoteTimer = setTimeout(() => { quoteBtn.textContent = 'Quote in chat'; }, 1400);
        });
        actions.append(copyBtn, quoteBtn);
      }

      const closeSel = el('button', 'pptx-sel-close', '×');
      closeSel.type = 'button';
      closeSel.setAttribute('aria-label', 'Clear layer selection');
      closeSel.addEventListener('click', (e) => { e.stopPropagation(); selectLayer(null); });
      actions.append(closeSel);

      selBar.replaceChildren(info);
      if (snippetEl) selBar.append(snippetEl);
      selBar.append(actions);
    };

    const renderSelectionOverlay = () => {
      if (!overlayNode) return;
      overlayNode.replaceChildren();
      const layer = getSelectedLayer();
      if (!layer) return;

      const box = el('div', `pptx-selection-box is-kind-${layer.kind}`);
      box.dataset.selectedLayerId = layer.layerId;
      box.style.left = `${layer.bounds.x}%`;
      box.style.top = `${layer.bounds.y}%`;
      box.style.width = `${layer.bounds.w}%`;
      box.style.height = `${layer.bounds.h}%`;
      if (layer.rotation) box.style.transform = `rotate(${layer.rotation}deg)`;

      const tag = el('span', 'pptx-selection-tag');
      buildLayerTagContent(tag, layer);
      if (layer.bounds.y < 11) tag.classList.add('is-inside');
      if (layer.bounds.x > 64) tag.classList.add('is-right');
      box.append(tag);

      for (const pos of ['nw', 'ne', 'sw', 'se']) {
        box.append(el('i', `pptx-handle is-${pos}`));
      }
      overlayNode.append(box);
    };

    const syncSelectionVisuals = () => {
      const selected = getSelectedLayer();
      const descendantSet = new Set();
      if (selected?.kind === 'group' && activeSlide?.layers) {
        const queue = [...(selected.childIds || [])];
        while (queue.length) {
          const cid = queue.shift();
          if (descendantSet.has(cid)) continue;
          descendantSet.add(cid);
          const child = activeSlide.layers.find((l) => l.layerId === cid);
          if (child?.childIds?.length) queue.push(...child.childIds);
        }
      }

      for (const [id, dom] of layerDomMap.entries()) {
        dom.classList.toggle('is-selected', id === selectedLayerId);
        dom.classList.toggle('is-hovered', Boolean(hoveredLayerId && id === hoveredLayerId && id !== selectedLayerId));
        dom.classList.toggle('is-group-member-selected', descendantSet.has(id));
      }
      for (const [id, row] of rowDomMap.entries()) {
        const isSel = id === selectedLayerId;
        row.setAttribute('aria-selected', String(isSel));
        row.classList.toggle('is-selected', isSel);
      }

      renderSelectionOverlay();
      renderSelectionBar();
      syncButtons();
    };

    const selectLayer = (layerId, { scrollRow = false, keepHitPoint = false } = {}) => {
      if (!keepHitPoint) lastHitPoint = null;
      selectedLayerId = layerId || null;
      syncSelectionVisuals();
      if (scrollRow && selectedLayerId) {
        rowDomMap.get(selectedLayerId)?.scrollIntoView?.({ block: 'nearest' });
      }
    };

    const cycleUnderneath = () => {
      if (!activeSlide?.layers?.length) return;
      if (lastHitPoint) {
        const { layer } = fallbackCycleAtPoint(activeSlide.layers, lastHitPoint.xPct, lastHitPoint.yPct, selectedLayerId, { includeGroups: false });
        if (layer) { selectLayer(layer.layerId, { scrollRow: true, keepHitPoint: true }); return; }
      }
      if (selectedLayerId) {
        const stack = fallbackOverlapStack(activeSlide.layers, selectedLayerId);
        if (stack.length > 1) {
          const curIdx = stack.findIndex((l) => l.layerId === selectedLayerId);
          const nextLayer = stack[(curIdx + 1) % stack.length];
          if (nextLayer) selectLayer(nextLayer.layerId, { scrollRow: true });
        }
      }
    };

    const renderLayersPanel = () => {
      panelList.replaceChildren();
      rowDomMap = new Map();
      orderedLayers = fallbackOrderLayers(activeSlide?.layers || []);
      if (!orderedLayers.length) {
        panelList.append(el('div', 'pptx-layers-empty', 'No layers on this slide'));
        return;
      }
      for (const layer of orderedLayers) {
        const row = el('button', `pptx-layer-row is-kind-${layer.kind}`);
        row.type = 'button';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(layer.layerId === selectedLayerId));
        row.dataset.layerId = layer.layerId;
        row.dataset.layerKind = layer.kind;
        row.dataset.zIndex = String(layer.zIndex);
        if (layer.depth > 0) {
          row.classList.add('is-nested');
          row.style.setProperty('--depth', String(Math.min(layer.depth, 4)));
        }
        row.title = `${layer.name} (${PPTX_KIND_LABELS[layer.kind] || layer.kind}, z=${layer.zIndex}${layer.isCovered ? ', covered' : ''})`;

        const ico = el('span', `pptx-row-ico is-kind-${layer.kind}`);
        ico.innerHTML = PPTX_KIND_ICONS[layer.kind] || PPTX_KIND_ICONS.shape;

        const lbl = el('span', 'pptx-row-name', layer.name);

        const right = el('span', 'pptx-row-meta');
        if (layer.isCovered) {
          const cov = el('span', 'pptx-row-covered');
          cov.title = 'Covered by an upper layer — click to select';
          cov.innerHTML = PPTX_KIND_ICONS.covered;
          right.append(cov);
        }
        right.append(el('span', 'pptx-row-z', `z${layer.zIndex}`));

        row.append(ico, lbl, right);
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          selectLayer(layer.layerId);
        });
        row.addEventListener('mouseenter', () => {
          hoveredLayerId = layer.layerId;
          syncSelectionVisuals();
        });
        row.addEventListener('mouseleave', () => {
          if (hoveredLayerId === layer.layerId) {
            hoveredLayerId = null;
            syncSelectionVisuals();
          }
        });
        panelList.append(row);
        rowDomMap.set(layer.layerId, row);
      }
    };

    const renderActiveSlideDom = () => {
      layerDomMap = new Map();
      const canvas = el('div', 'pptx-canvas');
      if (activeSlide?.background) canvas.style.background = activeSlide.background;
      const layers = activeSlide?.layers || [];
      if (!layers.length) {
        canvas.append(el('div', 'doc-preview-status', 'Empty slide'));
      } else {
        const visualLayers = layers.filter((l) => l.kind !== 'group');
        const totalVisual = Math.max(1, visualLayers.length);
        let visualIdx = 0;
        for (const layer of layers) {
          const slot = layer.kind === 'group' ? Math.max(0, visualIdx - 0.35) : visualIdx++;
          const node = buildPptxLayerElement(layer, slot, totalVisual);
          node.addEventListener('click', (e) => {
            if (!fannedOut) return; // Flat mode uses coordinate hit-testing on canvas so Alt+Click cycles covered layers cleanly
            e.stopPropagation();
            selectLayer(layer.layerId, { scrollRow: true });
          });
          canvas.append(node);
          layerDomMap.set(layer.layerId, node);
        }
      }

      overlayNode = el('div', 'pptx-selection-overlay');
      overlayNode.setAttribute('aria-hidden', 'true');
      canvas.append(overlayNode);

      canvas.addEventListener('click', (e) => {
        e.stopPropagation();
        if (fannedOut) {
          if (e.target === canvas) selectLayer(null);
          return;
        }
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const xPct = ((e.clientX - rect.left) / rect.width) * 100;
        const yPct = ((e.clientY - rect.top) / rect.height) * 100;
        const hits = fallbackHitTest(activeSlide?.layers || [], xPct, yPct, { includeGroups: false });
        if (!hits.length) { selectLayer(null); return; }
        lastHitPoint = { xPct, yPct };
        if (e.altKey) {
          const { layer } = fallbackCycleAtPoint(activeSlide.layers, xPct, yPct, selectedLayerId, { includeGroups: false });
          selectLayer(layer?.layerId || hits[0].layerId, { scrollRow: true, keepHitPoint: true });
        } else {
          selectLayer(hits[0].layerId, { scrollRow: true, keepHitPoint: true });
        }
      });

      card.replaceChildren(canvas);
    };

    const show = async (target) => {
      index = Math.max(0, Math.min(count - 1, target));
      const myTicket = ++ticket;
      selectedLayerId = null;
      hoveredLayerId = null;
      lastHitPoint = null;
      activeSlide = null;
      syncButtons();
      card.replaceChildren(el('div', 'doc-preview-status', 'Loading…'));
      selBar.hidden = true;
      notesWrap.hidden = true;
      notesWrap.open = false;
      try {
        const slideData = await loadSlide(index);
        if (myTicket !== ticket) return;
        activeSlide = slideData;
        if (slideData.slideSize?.aspectRatio) {
          card.style.setProperty('--slide-ar', String(Math.max(1.1, Math.min(2.4, slideData.slideSize.aspectRatio))));
        }
        renderActiveSlideDom();
        renderLayersPanel();
        syncSelectionVisuals();
        if (slideData.notes) {
          notesBody.textContent = slideData.notes;
          notesWrap.hidden = false;
        }
      } catch (error) {
        if (myTicket === ticket) card.replaceChildren(el('div', 'doc-preview-status', error.message || 'Could not render slide'));
      }
    };

    prev.onclick = (e) => { e.stopPropagation(); if (index > 0) void show(index - 1); };
    next.onclick = (e) => { e.stopPropagation(); if (index < count - 1) void show(index + 1); };
    layersBtn.onclick = (e) => { e.stopPropagation(); layersOpen = !layersOpen; syncButtons(); };
    fanBtn.onclick = (e) => { e.stopPropagation(); fannedOut = !fannedOut; syncButtons(); };
    cycleBtn.onclick = (e) => { e.stopPropagation(); cycleUnderneath(); };
    panelClear.onclick = (e) => { e.stopPropagation(); selectLayer(null); };
    stage.addEventListener('click', (e) => {
      if (e.target === stage) selectLayer(null);
    });

    const onWindowKey = (e) => {
      if (!deck.isConnected) return;
      if (e.key === 'Escape' && selectedLayerId) {
        e.preventDefault();
        e.stopPropagation();
        selectLayer(null);
      }
    };
    const onKey = (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!orderedLayers.length) return;
        const inLayers = panel.contains(document.activeElement) || Boolean(selectedLayerId);
        if (!inLayers) return;
        e.preventDefault();
        const curIdx = selectedLayerId ? orderedLayers.findIndex((l) => l.layerId === selectedLayerId) : -1;
        let nextIdx;
        if (e.key === 'ArrowDown') nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % orderedLayers.length;
        else nextIdx = curIdx < 0 ? orderedLayers.length - 1 : (curIdx - 1 + orderedLayers.length) % orderedLayers.length;
        const nextLayer = orderedLayers[nextIdx];
        if (nextLayer) {
          selectLayer(nextLayer.layerId, { scrollRow: true });
          if (panel.contains(document.activeElement)) rowDomMap.get(nextLayer.layerId)?.focus?.();
        }
      } else if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault();
        void show(index - 1);
      } else if (e.key === 'ArrowRight' && index < count - 1) {
        e.preventDefault();
        void show(index + 1);
      }
    };
    window.addEventListener('keydown', onWindowKey, true);
    view.body.addEventListener('keydown', onKey);
    void show(0);
    return () => {
      ticket++;
      clearTimeout(copyTimer);
      clearTimeout(quoteTimer);
      window.removeEventListener('keydown', onWindowKey, true);
      view.body.removeEventListener('keydown', onKey);
    };
  }

  function pptxViewer(attachment, name, fmt, headerHost = null, hooks = {}) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false, cleanupDeck = null;
    const blobUrls = [];
    (async () => {
      const [zip] = await Promise.all([officeFile(attachment), ensureOfficeParsers()]);
      if (disposed) return;
      const presXml = await zip.text('ppt/presentation.xml');
      const presRelsXml = await zip.text('ppt/_rels/presentation.xml.rels');
      let slideParts = [];
      let slideCx = 12192000;
      let slideCy = 6858000;
      let aspectRatio = 16 / 9;
      if (window.officeParsers?.parsePptxPresentation) {
        const pres = window.officeParsers.parsePptxPresentation(presXml, presRelsXml, zip.names());
        slideParts = pres.slideParts;
        slideCx = pres.slideSize.cx;
        slideCy = pres.slideSize.cy;
        aspectRatio = pres.slideSize.aspectRatio;
      } else {
        const presRels = await loadRels(zip, 'ppt/_rels/presentation.xml.rels', 'ppt/presentation.xml');
        if (presXml) {
          const pdoc = xml(presXml);
          const sldSz = pdoc.getElementsByTagNameNS(P, 'sldSz')[0];
          const cx = Number(sldSz?.getAttribute('cx')), cy = Number(sldSz?.getAttribute('cy'));
          if (cx > 0 && cy > 0) { slideCx = cx; slideCy = cy; aspectRatio = cx / cy; }
          for (const sldId of pdoc.getElementsByTagNameNS(P, 'sldId')) {
            const rId = sldId.getAttributeNS(R, 'id');
            const target = presRels.get(rId)?.part;
            if (target && zip.has(target)) slideParts.push(target);
          }
        }
        if (!slideParts.length) {
          slideParts = zip.names()
            .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
            .sort((a, b) => Number(/slide(\d+)/i.exec(a)?.[1] || 0) - Number(/slide(\d+)/i.exec(b)?.[1] || 0));
        }
      }
      if (!slideParts.length) throw new Error('This presentation has no slides');

      const cache = new Map();
      const loadSlide = async (idx) => {
        if (!cache.has(idx)) {
          const part = slideParts[idx];
          const slideXml = await zip.text(part);
          if (!slideXml) throw new Error('Slide could not be read');
          const relsPart = part.replace(/\/([^/]+)$/, '/_rels/$1.rels');
          const rels = await loadRels(zip, relsPart, part);
          const sdoc = xml(slideXml);
          const mediaUrls = await resolveMediaUrls(zip, rels, collectImageRelIds(sdoc), blobUrls, 24);
          let notesXml = null;
          for (const entry of rels.values()) {
            if (/notesSlide/i.test(entry.type) || /notesSlides\/notesSlide/i.test(entry.part)) {
              notesXml = await zip.text(entry.part);
              break;
            }
          }
          cache.set(idx, pptxSlideContent(slideXml, mediaUrls, notesXml, {
            slideWidthEmu: slideCx,
            slideHeightEmu: slideCy,
            slideIndex: idx,
            rels,
          }));
        }
        return cache.get(idx);
      };

      const metaText = `${plural(slideParts.length, 'slide')} · ${fmt(attachment.size)}`;
      view.meta.textContent = metaText;
      if (headerHost?.meta) headerHost.meta.textContent = metaText;
      view.note.hidden = false;
      view.note.textContent = 'Select layers from the list or click the slide · Alt+Click cycles covered objects · Fan out separates overlapping layers.';
      cleanupDeck = buildPptxDeckUi(view, { count: slideParts.length, aspectRatio, loadSlide, fileName: name, hooks });
    })().catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; cleanupDeck?.(); revokeAll(blobUrls); } };
  }

  // ---------- Apple iWork (.pages, .numbers, .key) ----------
  function iworkViewer(attachment, name, fmt) {
    const ext = (/\.([a-z0-9]+)$/i.exec(name || '')?.[1] || 'pages').toLowerCase();
    const appLabel = ext === 'numbers' ? 'Numbers spreadsheet' : ext === 'key' ? 'Keynote presentation' : 'Pages document';
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false, subViewer = null, cleanupDeck = null;
    const blobUrls = [];

    (async () => {
      const [zip] = await Promise.all([officeFile(attachment), ensureOfficeParsers()]);
      if (disposed) return;
      if (!window.officeParsers?.parseIworkZip) throw new Error('Apple iWork parser unavailable');
      const parsed = await window.officeParsers.parseIworkZip(zip, ext);
      if (disposed) return;

      const modes = [];
      if (parsed.pdfPart && window.attachmentPdf?.viewer) {
        const pdfBytes = await zip.bytes(parsed.pdfPart);
        if (pdfBytes?.length) {
          const pdfUrl = makeBlobUrl(pdfBytes, 'application/pdf', blobUrls);
          modes.push({
            id: 'pdf',
            label: 'Preview',
            mount: () => {
              subViewer = window.attachmentPdf.viewer(pdfUrl, name, ext === 'key' ? 'slide' : 'page');
              view.body.replaceChildren(subViewer.element);
            },
          });
        }
      }
      if (!modes.length && parsed.imagePart) {
        const imgBytes = await zip.bytes(parsed.imagePart);
        const mime = imageMime(parsed.imagePart) || 'image/jpeg';
        if (imgBytes?.length) {
          const imgUrl = makeBlobUrl(imgBytes, mime, blobUrls);
          modes.push({
            id: 'image',
            label: 'Preview',
            mount: () => {
              const wrap = el('div', 'doc-iwork-visual');
              const img = document.createElement('img');
              img.src = imgUrl;
              img.alt = `${name} preview`;
              wrap.append(img);
              view.body.replaceChildren(wrap);
            },
          });
        }
      }
      if (ext === 'key' && parsed.slides?.length) {
        modes.push({
          id: 'slides',
          label: 'Slides',
          mount: () => {
            cleanupDeck = buildSlideDeckUi(view, {
              count: parsed.slides.length,
              aspectRatio: 16 / 9,
              label: 'Slide',
              renderSlide: async (idx) => {
                const inner = el('div', 'doc-slide-inner');
                const paras = parsed.slides[idx].paragraphs;
                paras.forEach((p, i) => inner.append(el('p', i === 0 ? 'doc-slide-title' : 'doc-slide-p', p)));
                return { node: inner, notes: '' };
              },
            });
          },
        });
      }
      if (parsed.paragraphs?.length || parsed.tableStrings?.length) {
        modes.push({
          id: 'text',
          label: ext === 'numbers' ? 'Data' : 'Text',
          mount: () => {
            const page = el('div', 'doc-docx');
            if (parsed.paragraphs?.length) {
              for (const line of parsed.paragraphs) page.append(el('p', '', line));
            }
            if (parsed.tableStrings?.length) {
              const rows = parsed.tableStrings.slice(0, MAX_ROWS).map((s) => [s]);
              page.append(renderTable(rows, { header: false }));
            }
            view.body.replaceChildren(page);
          },
        });
      }

      if (!modes.length) throw new Error(`Could not extract a preview from this ${appLabel}`);
      if (disposed) { revokeAll(blobUrls); return; }

      const showMode = (idx) => {
        subViewer?.dispose?.(); subViewer = null;
        cleanupDeck?.(); cleanupDeck = null;
        modes[idx].mount();
        if (tabs) [...tabs.children].forEach((b, i) => { b.setAttribute('aria-selected', String(i === idx)); b.tabIndex = i === idx ? 0 : -1; });
      };
      let tabs = null;
      if (modes.length > 1) {
        tabs = el('div', 'doc-sheet-tabs');
        tabs.setAttribute('role', 'tablist');
        modes.forEach((m, i) => {
          const btn = el('button', 'doc-sheet-tab', m.label);
          btn.type = 'button';
          btn.setAttribute('role', 'tab');
          btn.addEventListener('click', (e) => { e.stopPropagation(); showMode(i); });
          tabs.append(btn);
        });
        view.body.before(tabs);
      }
      view.meta.textContent = `${appLabel} · ${fmt(attachment.size)}`;
      view.note.hidden = false;
      view.note.textContent = parsed.pdfPart
        ? 'Showing the embedded Apple QuickLook PDF preview.'
        : 'Built-in Apple iWork preview (extracted directly from the archive).';
      showMode(0);
    })().catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });

    return { element: view.root, dispose: () => { disposed = true; subViewer?.dispose?.(); cleanupDeck?.(); revokeAll(blobUrls); } };
  }

  function sheetRows(source, shared) {
    const rows = [];
    for (const row of xml(source).getElementsByTagNameNS(S, 'row')) {
      if (rows.length >= MAX_ROWS) break;
      const cells = [];
      for (const cell of kids(row, S, 'c')) {
        const ref = /^([A-Z]+)/.exec(cell.getAttribute('r') || '')?.[1];
        const index = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : cells.length;
        if (index >= MAX_COLS) continue;
        if (index >= MAX_COLS) continue;
        const type = cell.getAttribute('t'), raw = first(cell, S, 'v')?.textContent ?? '';
        let value = raw;
        if (type === 's') value = shared[Number(raw)] ?? '';
        else if (type === 'inlineStr') value = [...cell.getElementsByTagNameNS(S, 't')].map(t => t.textContent).join('');
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (!type || type === 'n') value = raw !== '' && Number.isFinite(Number(raw)) ? String(+Number(raw).toPrecision(12)) : raw;
        cells[index] = value;
      }
      rows.push(Array.from(cells, v => v ?? ''));
    }
    return rows;
  }
  function xlsxViewer(attachment, name, fmt) {
    const view = frame(name, fmt(attachment.size)); view.status('Loading…');
    let disposed = false;
    (async () => {
      const zip = await officeFile(attachment), book = await zip.text('xl/workbook.xml');
      if (!book) throw new Error('This is not an Excel workbook');
      const rels = new Map(); const relSource = await zip.text('xl/_rels/workbook.xml.rels');
      if (relSource) for (const rel of xml(relSource).getElementsByTagName('Relationship')) rels.set(rel.getAttribute('Id'), rel.getAttribute('Target'));
      const sheets = [...xml(book).getElementsByTagNameNS(S, 'sheet')].map((sheet, i) => {
        const target = rels.get(sheet.getAttributeNS(R, 'id')) || `worksheets/sheet${i + 1}.xml`;
        return { name: sheet.getAttribute('name') || `Sheet ${i + 1}`, part: target.startsWith('/') ? target.slice(1) : `xl/${target}` };
      });
      const stringsSource = await zip.text('xl/sharedStrings.xml'), shared = [];
      if (stringsSource) for (const si of xml(stringsSource).getElementsByTagNameNS(S, 'si')) shared.push([...si.getElementsByTagNameNS(S, 't')].filter(t => (t.parentNode as Element | null)?.localName !== 'rPh').map(t => t.textContent).join(''));
      if (!sheets.length) throw new Error('This workbook has no sheets');
      if (disposed) return;
      const tabs = el('div', 'doc-sheet-tabs'); tabs.setAttribute('role', 'tablist');
      const pane = el('div', 'doc-sheet-pane');
      let current = -1;
      const show = async (index) => {
        current = index;
        [...tabs.children].forEach((tab, i) => { tab.setAttribute('aria-selected', String(i === index)); (tab as HTMLElement).tabIndex = i === index ? 0 : -1; });
        pane.replaceChildren(el('div', 'doc-preview-status', 'Loading…'));
        try {
          const source = await zip.text(sheets[index].part);
          if (disposed || current !== index) return;
          const rows = source ? sheetRows(source, shared) : [];
          if (!rows.length) pane.replaceChildren(el('div', 'doc-preview-status', 'This sheet is empty'));
          else pane.replaceChildren(renderTable(rows, { letters: true }));
          view.note.hidden = rows.length < MAX_ROWS; view.note.textContent = `Showing the first ${MAX_ROWS} rows. Values only: formulas, formats and dates are shown as stored.`;
        } catch (error) { if (!disposed && current === index) pane.replaceChildren(el('div', 'doc-preview-status', error.message || 'Preview unavailable')); }
      };
      sheets.forEach((sheet, i) => { const tab = el('button', 'doc-sheet-tab', sheet.name); tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.addEventListener('click', (event) => { event.stopPropagation(); void show(i); }); tabs.append(tab); });
      view.body.replaceChildren(pane); view.body.before(tabs);
      view.meta.textContent = `${plural(sheets.length, 'sheet')} · ${fmt(attachment.size)}`;
      await show(0);
    })().catch((error) => { if (!disposed) view.status(error.message || 'Preview unavailable'); });
    return { element: view.root, dispose: () => { disposed = true; } };
  }

  // ---------- audio and video ----------
  const mediaInfo = new Map();
  let playableResolver = null;
  /** The host's playable copy of an attachment the editor could not decode (WebM, MKV, AAC in MP4), or null. */
  function playableFallback(attachment, failedUri) {
    if (!playableResolver || !attachment?.path) return Promise.resolve(null);
    return Promise.resolve(playableResolver(attachment.path)).then((uri) => (uri && uri !== failedUri ? uri : null), () => null);
  }
  /** Duration, and for video one still frame, read from the file's metadata without playing it. */
  function inspectMedia(attachment: any, video: boolean) {
    if (!mediaInfo.has(attachment.uri)) {
      const result = new Promise((resolve, reject) => {
        const media: HTMLVideoElement | HTMLAudioElement = document.createElement(video ? 'video' : 'audio');
        media.muted = true; media.preload = 'metadata'; if (video) (media as HTMLVideoElement).playsInline = true;
        let timer = setTimeout(() => done(new Error('timeout')), 8000);
        const done = (error: Error | null, value?: any) => { clearTimeout(timer); media.removeAttribute('src'); media.load(); error ? reject(error) : resolve(value); };
        let retried = false;
        media.addEventListener('error', () => {
          if (retried || !media.getAttribute('src')) return done(new Error('Could not decode this file'));
          retried = true;
          clearTimeout(timer);
          void playableFallback(attachment, attachment.uri).then((uri) => {
            if (!uri) return done(new Error('Could not decode this file'));
            timer = setTimeout(() => done(new Error('timeout')), 8000);
            media.src = uri;
          });
        });
        media.addEventListener('loadedmetadata', () => {
          const duration = media.duration;
          if (!video) return done(null, { duration });
          const videoEl = media as HTMLVideoElement;
          videoEl.addEventListener('seeked', () => {
            try {
              const scale = 96 / Math.max(videoEl.videoWidth, videoEl.videoHeight, 1), canvas = document.createElement('canvas');
              canvas.width = Math.max(1, Math.round(videoEl.videoWidth * scale)); canvas.height = Math.max(1, Math.round(videoEl.videoHeight * scale));
              canvas.getContext('2d').drawImage(videoEl, 0, 0, canvas.width, canvas.height);
              done(null, { duration, frame: canvas.toDataURL('image/jpeg', 0.72), width: videoEl.videoWidth, height: videoEl.videoHeight });
            } catch { done(null, { duration }); }
          }, { once: true });
          media.currentTime = Number.isFinite(duration) && duration > 0 ? Math.min(0.5, duration / 4) : 0;
        }, { once: true });
        media.src = attachment.uri;
      });
      mediaInfo.set(attachment.uri, result);
      result.catch(() => mediaInfo.delete(attachment.uri));
      if (mediaInfo.size > 32) mediaInfo.delete(mediaInfo.keys().next().value);
    }
    return mediaInfo.get(attachment.uri);
  }

  const EQUALIZER = [0.4, 0.75, 0.5, 1, 0.6, 0.85, 0.35];
  function mediaViewer(attachment: any, name: string, fmt: (size: number) => string, isVideo: boolean, hooks: AttachmentDocHooks = {}) {
    const view = frame(name, fmt(attachment.size));
    const media: HTMLVideoElement | HTMLAudioElement = document.createElement(isVideo ? 'video' : 'audio');
    media.controls = true; media.preload = 'metadata'; media.setAttribute('aria-label', name);
    if (isVideo) { (media as HTMLVideoElement).playsInline = true; media.className = 'doc-video'; }
    media.addEventListener('click', (event) => event.stopPropagation());
    let stage: HTMLElement = media;
    if (isVideo) view.body.append(media);
    else {
      stage = el('div', 'doc-audio');
      const bars = el('div', 'doc-audio-bars'); bars.setAttribute('aria-hidden', 'true');
      for (const h of EQUALIZER) bars.append(Object.assign(el('i'), { style: `--h:${h}` }));
      media.className = 'doc-audio-player';
      stage.append(bars, media); view.body.append(stage);
      media.addEventListener('play', () => stage.classList.add('is-playing'));
      for (const type of ['pause', 'ended']) media.addEventListener(type, () => stage.classList.remove('is-playing'));
    }
    const srcVideo = isVideo ? hooks.videoEl : null;
    const applyGlobalVol = (vol) => {
      const v = Number.isFinite(Number(vol)) ? Math.min(100, Math.max(0, Math.round(Number(vol)))) : 100;
      media.volume = v / 100;
      media.muted = v === 0;
    };
    let syncingVol = false;
    const onGlobalVol = (ev) => {
      syncingVol = true;
      applyGlobalVol(ev?.detail?.volume ?? window.CLANKER_VOLUME);
      syncingVol = false;
    };
    applyGlobalVol(window.CLANKER_VOLUME ?? 100);
    window.addEventListener('clanker-volume-changed', onGlobalVol);
    media.addEventListener('volumechange', () => {
      if (syncingVol) return;
      const pct = Math.round((media.muted ? 0 : media.volume) * 100);
      if (pct !== (window.CLANKER_VOLUME ?? 100)) window.setClankerVolume?.(pct, { persist: true });
    });
    let converting = false, disposed = false;
    media.addEventListener('error', () => {
      if (!media.getAttribute('src')) return;
      view.note.hidden = false;
      if (!converting) {
        converting = true;
        view.note.textContent = 'Preparing a copy VS Code can play…';
        void playableFallback(attachment, attachment.uri).then((uri) => {
          if (disposed) return;
          if (!uri) { view.note.textContent = 'This codec cannot be played here. Open the file in an external player; the agent still reads the original.'; return; }
          view.note.hidden = true;
          media.src = uri;
        });
        return;
      }
      view.note.textContent = 'This codec cannot be played here. Open the file in an external player; the agent still reads the original.';
    });
    media.addEventListener('loadedmetadata', () => {
      const videoWidth = isVideo ? (media as HTMLVideoElement).videoWidth : 0;
      const videoHeight = isVideo ? (media as HTMLVideoElement).videoHeight : 0;
      view.meta.textContent = `${videoWidth ? `${videoWidth}×${videoHeight} · ` : ''}${clock(media.duration)} · ${fmt(attachment.size)}`;
      if (srcVideo) {
        media.playbackRate = srcVideo.playbackRate || 1;
        media.muted = Boolean(srcVideo.muted);
        media.loop = Boolean(srcVideo.loop);
        if (Number.isFinite(srcVideo.currentTime) && srcVideo.currentTime > 0 && srcVideo.currentTime < (media.duration || Infinity)) {
          try { media.currentTime = srcVideo.currentTime; } catch { /* ignore unseekable streams */ }
        }
      }
    });
    // Videos go through the host first: it hands back a converted MP4 when the editor would fail or play it silently.
    if (isVideo && playableResolver && attachment.path) {
      void playableFallback(attachment, null).then((uri) => { if (!disposed) media.src = uri || attachment.uri; });
      converting = true;
    } else media.src = attachment.uri;
    return {
      element: view.root,
      dispose: () => {
        disposed = true;
        window.removeEventListener('clanker-volume-changed', onGlobalVol);
        if (srcVideo && srcVideo.isConnected) {
          srcVideo.playbackRate = media.playbackRate || 1;
          srcVideo.muted = Boolean(media.muted);
          srcVideo.loop = Boolean(media.loop);
          if (Number.isFinite(media.currentTime) && media.currentTime >= 0) {
            try { srcVideo.currentTime = media.currentTime; } catch { /* ignore */ }
          }
        }
        media.pause(); media.removeAttribute('src'); media.load();
      },
    };
  }

  function cadViewerFrame(attachment: any, name: string, fmt: (size: number) => string, hooks: AttachmentDocHooks = {}) {
    const view = frame(name, fmt(attachment.size));
    const existing = hooks.cadViewport && !hooks.cadViewport.isDisposed?.() ? hooks.cadViewport : null;
    if (!existing && !window.cadViewer?.createViewport) {
      if (window.clankerLazy?.ensureCadViewer) {
        view.status('Loading 3D viewer…');
        let disposed = false;
        let lazySub = null;
        void window.clankerLazy.ensureCadViewer().then((cv) => {
          if (disposed) return;
          if (!cv?.createViewport) { view.status('CAD viewer unavailable'); return; }
          lazySub = cadViewerFrame(attachment, name, fmt, hooks);
          view.root.replaceChildren(...lazySub.element.childNodes);
        }).catch(() => { if (!disposed) view.status('CAD viewer unavailable'); });
        return { element: view.root, dispose: () => { disposed = true; lazySub?.dispose?.(); } };
      }
      view.status('CAD viewer unavailable');
      return { element: view.root, dispose: () => {} };
    }
    let vp, dispose;
    if (existing) {
      // Adopt the already-rendered inline CAD viewport directly so camera, section, explode, paint,
      // visibility, measurements, and GPU buffers carry over instantaneously without re-parsing.
      vp = existing;
      const elNode = vp.element;
      const originParent = elNode.parentNode;
      const originNext = elNode.nextSibling;
      const rect = elNode.getBoundingClientRect();
      const placeholder = el('div', 'cad-adopted-placeholder');
      placeholder.setAttribute('aria-hidden', 'true');
      if (rect.height > 0) placeholder.style.height = `${Math.round(rect.height)}px`;
      if (originParent) originParent.replaceChild(placeholder, elNode);
      const restoreHooks = vp.setHooks?.(hooks);
      vp.setCompact?.(false);
      view.body.classList.add('is-cad-body');
      view.body.replaceChildren(elNode);
      let restored = false;
      dispose = () => {
        if (restored) return;
        restored = true;
        restoreHooks?.();
        if (vp.isDisposed?.()) return;
        vp.setCompact?.(true);
        if (placeholder.isConnected && placeholder.parentNode) {
          placeholder.replaceWith(elNode);
          vp.resize?.();
        } else if (originParent?.isConnected) {
          originParent.insertBefore(elNode, originNext?.parentNode === originParent ? originNext : null);
          vp.resize?.();
        } else {
          vp.dispose();
        }
      };
    } else {
      vp = window.cadViewer.createViewport({
        uri: attachment.uri,
        name,
        filePath: attachment.path || '',
        formatOverride: attachment.convertedFormat || (attachment.name || attachment.path || '').split('.').at(-1) || '',
        size: attachment.size,
        compact: false,
        onMarkup: hooks.onMarkup || null,
        onAttachView: hooks.onAttachView || null,
        onAnswerSelection: hooks.onAnswerSelection || null,
        onBlenderRender: hooks.onBlenderRender || null,
      });
      view.body.classList.add('is-cad-body');
      view.body.replaceChildren(vp.element);
      dispose = vp.dispose;
    }
    void vp.ready.then((scene) => {
      if (!scene) return;
      const parts = [scene.format];
      if (scene.stats.triangles) parts.push(`${scene.stats.triangles.toLocaleString('en-US')} tris`);
      else if (scene.stats.edges) parts.push(`${scene.stats.edges.toLocaleString('en-US')} entities`);
      parts.push(window.cadViewer.formatBounds(scene.bounds, scene.mode === '2d'));
      if (attachment.size) parts.push(fmt(attachment.size));
      view.meta.textContent = parts.join(' · ');
    });
    return { element: view.root, captureView: vp.captureView, pickReviewPoint: vp.pickReviewPoint, clearReviewPoint: vp.clearReviewPoint, dispose };
  }

  function officeViewer(attachment, name, fmt, loadPreview, nativeView, hooks) {
    const type = kind(attachment);
    const onSaveReview = ['doc', 'docx', 'text'].includes(type) ? hooks.onSaveReview : null;
    const shell = frame(name, onSaveReview ? '' : 'Read-only');
    const slides = type === 'pptx' || type === 'key';
    const nativeLabel = type === 'xlsx' || type === 'xls' || type === 'numbers' ? 'Sheet view' : slides ? 'Slide view' : 'Document view';
    shell.root.classList.add('office-preview');
    shell.root.classList.toggle('is-slides', slides);
    const toggle = el('button', 'doc-sheet-tab', 'Page layout');
    toggle.type = 'button';
    let current, revision = 0;
    function showNative() {
      revision++;
      current?.dispose?.();
      current = nativeView(attachment, name, fmt, shell, hooks);
      shell.body.replaceChildren(current.element);
      toggle.textContent = 'Page layout';
      toggle.onclick = showPages;
    }
    async function showPages() {
      const ticket = ++revision;
      current?.dispose?.();
      current = null;
      shell.status('Preparing pages…');
      toggle.textContent = nativeLabel;
      toggle.onclick = showNative;
      const result = await loadPreview(attachment.path, true);
      if (ticket !== revision) return;
      if (!result.uri) { shell.status(result.error || 'Preview unavailable'); return; }
      current = window.attachmentPdf.viewer(result.uri, name, slides ? 'slide' : 'page', {
        onSave: onSaveReview ? review => onSaveReview(review, result.revision) : null,
      });
      shell.body.replaceChildren(current.element);
    }
    if (nativeView) {
      shell.meta.after(toggle);
      showNative();
    } else void showPages();
    return { element: shell.root, dispose() { revision++; current?.dispose?.(); } };
  }

  function viewer(attachment: any, name: string, fmt: (size: number) => string, loadPreview?: any, hooks: AttachmentDocHooks = {}) {
    const type = kind(attachment);
    switch (type) {
      case 'cad': return cadViewerFrame(attachment, name, fmt, hooks);
      case 'native-cad':
      case 'archive': {
        const view = frame(name, fmt(attachment.size));
        const message = type === 'native-cad'
          ? 'Export this model as STEP, IGES, STL or OBJ to preview it in Clanker.'
          : 'Extract the archive and attach the model file to preview it in Clanker.';
        view.status(message);
        return { element: view.root, dispose() {} };
      }
      case 'text': return attachment.path && loadPreview && hooks.onSaveReview
        ? officeViewer(attachment, name, fmt, loadPreview, textViewer, hooks) : textViewer(attachment, name, fmt);
      case 'table': return tableViewer(attachment, name, fmt);
      case 'docx':
      case 'doc':
      case 'xlsx':
      case 'xls':
      case 'pptx':
      case 'pages':
      case 'numbers':
      case 'key': {
        const nativeView =
          type === 'xlsx' ? xlsxViewer
            : type === 'xls' ? xlsViewer
              : type === 'doc' ? docViewer
                : type === 'pptx' ? pptxViewer
                  : (type === 'pages' || type === 'numbers' || type === 'key') ? iworkViewer
                    : docxViewer;
        return attachment.path && loadPreview ? officeViewer(attachment, name, fmt, loadPreview, nativeView, hooks) : nativeView(attachment, name, fmt, null, hooks);
      }
      case 'video': return mediaViewer(attachment, name, fmt, true, hooks);
      case 'audio': return mediaViewer(attachment, name, fmt, false, hooks);
      default: return null;
    }
  }

  // ---------- chip thumbnail ----------
  /** The small tile on a chip, plus a promise for the chip's second line once the file has been read. */
  function thumbnail(attachment, fmt) {
    const type = kind(attachment), tile = el('span', `attachment-doc is-${type}`);
    tile.setAttribute('aria-hidden', 'true');
    const label = el('b', 'attachment-doc-ext', extension(attachment.name) || type.slice(0, 3).toUpperCase());
    const lines = (widths) => widths.forEach(w => tile.append(Object.assign(el('i'), { style: `width:${w}%` })));
    const grid = (header) => { tile.classList.add('has-grid'); for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) tile.append(el('i', r === 0 && header ? 'is-head' : '')); };
    let ready = Promise.resolve(null);
    if (type === 'text') {
      lines([70, 90, 55, 80, 40]);
      ready = readText(attachment, THUMB_LIMIT).then(({ text, truncated }) => {
        const sample = text.replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim()).slice(0, 5);
        tile.replaceChildren(...sample.map(l => Object.assign(el('i'), { style: `width:${Math.max(18, Math.min(100, Math.round(l.trim().length * 2.2)))}%` })), label);
        const n = lineCount(text);
        return `${truncated ? `${n}+` : n} ${n === 1 && !truncated ? 'line' : 'lines'} · ${fmt(attachment.size)}`;
      });
    } else if (type === 'table') {
      grid(true);
      ready = readText(attachment, THUMB_LIMIT).then(({ text, truncated }) => {
        const rows = parseDelimited(text, delimiterFor(attachment.name, text), 400), cols = Math.max(0, ...rows.map(r => r.length));
        return `${plural(cols, 'column')} · ${rows.length}${truncated ? '+' : ''} rows`;
      });
    } else if (type === 'docx' || type === 'doc' || type === 'pages') { lines([85, 60, 90, 70]); }
    else if (type === 'xlsx' || type === 'xls' || type === 'numbers') { grid(true); }
    else if (type === 'pptx' || type === 'key') { lines([65, 92, 48]); }
    else if (type === 'audio') {
      tile.classList.add('has-bars'); for (const h of EQUALIZER) tile.append(Object.assign(el('i'), { style: `--h:${h}` }));
      ready = inspectMedia(attachment, false).then(({ duration }) => `${clock(duration)} · ${fmt(attachment.size)}`);
    } else if (type === 'cad') {
      tile.classList.add('has-frame');
      if (!attachment.pending && !(attachment.size > LARGE_CAD_THUMBNAIL) && (window.cadViewer?.thumbnail || window.clankerLazy?.ensureCadViewer)) {
        const loadThumb = window.cadViewer?.thumbnail
          ? Promise.resolve(window.cadViewer)
          : window.clankerLazy.ensureCadViewer();
        ready = loadThumb.then((cv) => cv?.thumbnail?.(attachment.uri, attachment.name, attachment.convertedFormat || '')).then((shot) => {
          if (shot?.uri) tile.style.backgroundImage = `url("${shot.uri}")`;
          return `${shot?.meta || 'CAD'} · ${fmt(attachment.size)}`;
        });
      }
    } else if (type === 'video') {
      tile.classList.add('has-frame');
      ready = inspectMedia(attachment, true).then(({ duration, frame: still }) => {
        if (still) tile.style.backgroundImage = `url("${still}")`;
        tile.append(el('u'));
        return `${clock(duration)} · ${fmt(attachment.size)}`;
      });
    }
    tile.append(label);
    return { element: tile, ready: ready.catch(() => `${fmt(attachment.size)} · Preview unavailable`) };
  }

  window.attachmentDocs = { setPlayableResolver: (fn) => { playableResolver = typeof fn === 'function' ? fn : null; }, kind, viewer, thumbnail, parseDelimited, delimiterFor, openZip, docxBlocks, sheetRows, pptxSlideContent };
})();
