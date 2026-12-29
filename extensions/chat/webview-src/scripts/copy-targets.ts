(() => {
  'use strict';
  const MAX_TEXT = 200000;
  const clean = (text) => String(text ?? '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n').slice(0, MAX_TEXT);
  const tidy = (text) => clean(text).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  function toTsv(rows) {
    return rows.map((row) => row.map((cell) => String(cell).replace(/[\t\r\n]+/g, ' ').trim()).join('\t')).join('\n');
  }

  function tableRows(table) {
    return [...table.querySelectorAll('tr')].map((tr) => [...tr.children].map((cell) => cell.textContent));
  }

  const BLOCKS = [
    ['h1, h2, h3, h4, h5, h6', 'Copy heading'],
    ['li', 'Copy item'],
    ['blockquote', 'Copy quote'],
    ['p', 'Copy paragraph'],
  ];
  const MARKUP_IMAGE_EXT = /^(?:png|jpe?g|webp|avif|bmp)$/i;
  const SLICER_EXT = /\.(?:stl|3mf|obj|amf|step|stp)$/i;
  const mediaKindFor = (ext) => (typeof window !== 'undefined' && window.inlineMedia?.kindForExt?.(ext)) || 'file';

  function turnSource(el) {
    const turn = el.closest?.('.turn');
    const label = turn?.querySelector?.('.msg-agent-label, .turn-agent, .msg-role')?.textContent?.trim();
    if (label) return label.split(/\s*[·•]\s*/)[0].trim();
    const agent = el.closest?.('.msg')?.dataset?.agent || turn?.querySelector?.('.msg-assistant')?.dataset?.agent;
    return agent ? agent[0].toUpperCase() + agent.slice(1) : '';
  }

  function messageSource(el) {
    const msg = el.closest?.('.msg');
    if (!msg) return '';
    if (msg.classList?.contains('msg-user')) return 'You';
    return turnSource(el) || 'AI';
  }

  function targetsAt(el: any, { selection = '', revealLabel, slicers }: { selection?: string; revealLabel?: string; slicers?: Array<{ id: string; label: string; icon?: string }> } = {}) {
    if (!el?.closest) return [];
    if (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return [];
    const revealText = revealLabel || (typeof window !== 'undefined' && window.FILE_MANAGER_LABEL) || 'Reveal in File Manager';
    const installedSlicers = Array.isArray(slicers)
      ? slicers
      : (typeof window !== 'undefined' && Array.isArray(window.INSTALLED_SLICERS) ? window.INSTALLED_SLICERS : []);
    const out = [];
    const add = (entry) => {
      if (!entry || (entry.text !== undefined && !String(entry.text).trim())) return;
      if (!out.some((other) => other.kind === entry.kind && other.label === entry.label && other.text === entry.text && other.slicer === entry.slicer)) out.push(entry);
    };
    const copy = (label, text, noun) => add({ kind: 'copy', label, text: clean(text), noun: noun || label.replace(/^Copy /, '') });
    const addSlicerEntries = (file, cleanName) => {
      if (!SLICER_EXT.test(cleanName)) return;
      for (const s of installedSlicers) {
        if (s?.id && s?.label) add({ kind: 'openInSlicer', label: `Open in ${s.label}`, path: file, slicer: s.id, icon: s.icon || '' });
      }
    };
    const addFileEntries = (file, { line = null, isDir = false } = {}) => {
      const cleanName = String(file).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || file;
      add({ kind: 'openFile', label: isDir ? 'Open folder' : 'Open', path: file, line });
      if (!isDir) addSlicerEntries(file, cleanName);
      if (!isDir && /\.html?$/i.test(cleanName)) add({ kind: 'editFile', label: 'Edit', path: file, line });
      add({ kind: 'revealFile', label: revealText, path: file });
      add({ kind: 'copyPath', label: 'Copy path', path: file });
      if (!isDir) add({ kind: 'copyFile', label: 'Copy file', path: file });
      add({ kind: 'copy', label: 'Copy name', text: cleanName, noun: isDir ? 'folder name' : 'file name' });
    };

    const inMessage = el.closest('.msg');
    const thoughtCard = !inMessage ? el.closest('.thought-fold') : null;
    const toolCard = !inMessage ? el.closest('.tool-card') : null;
    const source = inMessage ? messageSource(el) : '';
    const thoughtSource = thoughtCard ? (turnSource(el) ? `${turnSource(el)} · Thought` : 'Thought') : '';

    if (selection.trim()) {
      if (inMessage) add({ kind: 'answer', label: 'Answer', text: clean(selection), source });
      else if (thoughtCard) add({ kind: 'answer', label: 'Answer', text: clean(selection), source: thoughtSource, quoteKind: 'thought' });
      else if (toolCard) {
        const row = el.closest('.tv-row[data-line]');
        const rowPath = row?.closest?.('[data-path]')?.dataset?.path || el.closest('.tv-file[data-path], .tv-item[data-path]')?.dataset?.path || '';
        add({ kind: 'answerTool', label: 'Answer', card: toolCard, selection: clean(selection), rowLine: Number(row?.dataset?.line) || null, rowPath });
      }
      add({ kind: 'copy', label: 'Copy', text: clean(selection), noun: 'text', hint: 'Ctrl+C' });
    }

    const statsRow = !el.closest('button') ? el.closest('.msg-actions[data-run-stats]') : null;
    if (statsRow?.dataset?.runStats) {
      copy('Copy stats', statsRow.dataset.runStats, 'stats');
    }

    const badge = el.closest('.file-badge');
    if (badge?.dataset.path) {
      if (inMessage && !selection.trim()) {
        const file = badge.dataset.path;
        const isDir = badge.dataset.dir === '1';
        const ext = isDir ? '' : (String(file).split(/[\\/]/).pop().split('.').slice(1).pop() || '').toLowerCase();
        add({ kind: 'answerPreview', label: 'Answer', path: file, name: String(file).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || file, mediaKind: isDir ? 'file' : mediaKindFor(ext), ext, line: Number(badge.dataset.line) || null });
      }
      addFileEntries(badge.dataset.path, { line: Number(badge.dataset.line) || null, isDir: badge.dataset.dir === '1' });
    }

    const toolFile = !badge && (el.closest('.tv-file[data-path], .tv-item[data-path], .chat-image-card[data-path], .chat-media-card[data-path]') || (el.closest('summary') && el.closest('.tool-card[data-path]')));
    if (toolFile?.dataset?.path) {
      const ext = (toolFile.dataset.ext || String(toolFile.dataset.path).split('.').pop() || '').toLowerCase();
      const isImageCard = toolFile.closest?.('.chat-image-card') === toolFile;
      const isMediaCard = toolFile.closest?.('.chat-media-card') === toolFile;
      if (isImageCard || isMediaCard) {
        const cleanName = toolFile.dataset.label || String(toolFile.dataset.path).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || toolFile.dataset.path;
        const mediaKind = isImageCard ? 'image' : (toolFile.dataset.mediaKind || 'file');
        add({ kind: 'answerPreview', label: 'Answer', path: toolFile.dataset.path, name: cleanName, mediaKind, ext });
      }
      if (isImageCard && MARKUP_IMAGE_EXT.test(ext)) {
        add({ kind: 'markupImage', label: 'Mark up & answer', path: toolFile.dataset.path, labelText: toolFile.dataset.label || '' });
      }
      addFileEntries(toolFile.dataset.path, { isDir: /[\\/]$/.test(toolFile.dataset.path) });
      if (isImageCard || isMediaCard) {
        const cleanName = toolFile.dataset.label || String(toolFile.dataset.path).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || toolFile.dataset.path;
        const preview = (toolFile as any)._preview;
        add({ kind: 'download', label: 'Download', attachment: { path: preview?.path || toolFile.dataset.path, name: preview?.name || cleanName, uri: preview?.uri || '' } });
      }
    }

    const chip = el.closest('.attachment-chip');
    if (chip?._attachment && !chip.querySelector('img:not([hidden])')) {
      const name = chip.querySelector('.attachment-name')?.textContent || '';
      if (chip._attachment.path && chip.closest('.msg')) {
        const ext = (String(name || chip._attachment.path).split('.').pop() || '').toLowerCase();
        add({ kind: 'answerPreview', label: 'Answer', path: chip._attachment.path, name, mediaKind: mediaKindFor(ext), ext });
      }
      if (chip._attachment.path) {
        addSlicerEntries(chip._attachment.path, name || chip._attachment.path);
        add({ kind: 'revealFile', label: revealText, path: chip._attachment.path });
        add({ kind: 'copyPath', label: 'Copy path', path: chip._attachment.path });
      }
      add({ kind: 'copy', label: 'Copy name', text: name, noun: 'file name' });
      add({ kind: 'download', label: 'Download', attachment: chip._attachment });
    }

    const link = el.closest('a[href], a[data-external-url]');
    const href = link?.dataset?.externalUrl || link?.getAttribute('href') || '';
    if (/^(https?:|mailto:)/i.test(href)) {
      const mail = /^mailto:/i.test(href);
      const recipient = mail ? href.slice(7).split('?')[0] : '';
      let address = recipient;
      try { address = decodeURIComponent(recipient); } catch {   }
      if (inMessage && !selection.trim()) {
        const words = tidy(link.textContent);
        const target = mail ? address : href;
        add({ kind: 'answer', label: 'Answer', text: words && words !== target ? `${words} (${target})` : target, source });
      }
      add({ kind: 'copy', label: mail ? 'Copy email address' : 'Copy link', text: mail ? address : href, noun: mail ? 'email address' : 'link' });
      add({ kind: 'openUrl', label: mail ? 'Compose email' : 'Open link', url: href });
      if (link.textContent.trim() && link.textContent.trim() !== (mail ? address : href)) add({ kind: 'copy', label: 'Copy link text', text: link.textContent, noun: 'link text' });
    }

    const selectionEntries = selection.trim() ? ((inMessage || thoughtCard || toolCard) ? 2 : 1) : 0;
    const specific = out.length > selectionEntries;
    const block = el.closest('.code-block');
    const pre = el.closest('pre');
    let precise = specific || Boolean(selection.trim());
    let answerSnippet = '';
    if (block || pre) {
      const code = (block?.querySelector('pre') || pre).textContent.replace(/\n$/, '');
      const inTool = !block && pre.closest('.tool-card, .approval-card');
      copy(inTool ? 'Copy output' : 'Copy code', code, inTool ? 'output' : 'code');
      if (inMessage && !inTool) answerSnippet = code;
      precise = true;
    } else {
      const inline = el.closest('code');
      if (inline) {
        copy('Copy code', inline.textContent, 'code');
        if (inMessage) answerSnippet = inline.textContent;
        precise = true;
      }
    }

    const table = el.closest('table');
    if (table) {
      const cell = el.closest('td, th');
      if (cell) copy('Copy cell', cell.textContent.trim(), 'cell');
      const tsv = toTsv(tableRows(table));
      add({ kind: 'copy', label: 'Copy table', text: tsv, noun: 'table' });
      if (inMessage) answerSnippet = tsv;
      precise = true;
    } else if (!precise) {
      for (const [selector, label] of BLOCKS) {
        const found = el.closest(selector);
        if (found && el.closest('.msg-body, .msg-user-text')) {
          const text = tidy(found.textContent);
          copy(label, text, label.replace(/^Copy /, ''));
          answerSnippet = text;
          break;
        }
      }
    }

    const message = inMessage;
    if (message && !specific) {
      const raw = message._raw ?? message.dataset.raw ?? message.querySelector('.msg-body, .msg-user-text')?.innerText ?? '';
      const last = out[out.length - 1];
      if (last && last.kind === 'copy' && BLOCKS.some(([, label]) => label === last.label) && tidy(last.text) === tidy(raw)) last.label = 'Copy message';
      else copy('Copy message', tidy(raw), 'message');
      if (!selection.trim()) {
        const snippet = tidy(answerSnippet || raw);
        if (snippet) out.unshift({ kind: 'answer', label: 'Answer', text: snippet, source });
      }
    }

    if (thoughtCard && !selection.trim()) {
      const thoughtBody = thoughtCard.querySelector?.('.thought-body') || thoughtCard.querySelector?.('.thought-preview') || thoughtCard;
      const thoughtText = tidy(thoughtBody.innerText ?? thoughtBody.textContent);
      if (thoughtText) {
        out.unshift({ kind: 'answer', label: 'Answer', text: thoughtText, source: thoughtSource, quoteKind: 'thought' });
        copy('Copy thought', thoughtText, 'thought');
      }
      out.push({ kind: 'toggleThought', label: thoughtCard.open ? 'Collapse' : 'Expand', fold: thoughtCard });
    }

    if (toolCard && !selection.trim()) {
      const row = el.closest('.tv-row[data-line]');
      const rowPath = row?.closest?.('[data-path]')?.dataset?.path || el.closest('.tv-file[data-path], .tv-item[data-path]')?.dataset?.path || '';
      out.unshift({ kind: 'answerTool', label: 'Answer', card: toolCard, selection: '', rowLine: Number(row?.dataset?.line) || null, rowPath });
      if (out.length === 1) {
        const cardText = tidy(toolCard.innerText ?? toolCard.textContent);
        if (cardText) copy('Copy', cardText, 'text');
      }
    }

    if (!out.length) {
      const card = el.closest('.tool-card, .thought-fold, .approval-card, .question-card, .notice, .toast');
      const text = card ? tidy(card.innerText ?? card.textContent) : '';
      if (text && !card.closest('.toast') && card.closest('#transcript, .turn')) add({ kind: 'answer', label: 'Answer', text, source: '' });
      if (card) copy('Copy', text, 'text');
    }
    return out;
  }

  const api = { targetsAt, toTsv };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.copyTargets = api;
})();
