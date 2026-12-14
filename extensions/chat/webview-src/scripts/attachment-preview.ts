/* PDF.js 6.4.299 is bundled locally: previews never upload documents. */
(() => {
  interface PdfThumbnail {
    uri: string;
    pages: number;
  }

  interface PdfRenderedPage {
    pageNumber: number;
    numPages: number;
    dataUrl: string;
    width: number;
    height: number;
  }

  interface PdfViewerOptions {
    onSave?: (marks: any[]) => Promise<void> | void;
  }

  const scriptSrc = (document.currentScript as HTMLScriptElement | null)?.src || '';
  const base = new URL('vendor/pdfjs/', window.CLANKER_LAZY_ASSETS?.mediaRoot || scriptSrc || window.location.href).href;
  let library: Promise<any> | null;
  let extrasPromise: Promise<{ cMapUrl: string; standardFontDataUrl: string } | null> | null;
  let extrasReqSeq = 0;
  const thumbnails = new Map<string, Promise<PdfThumbnail>>();
  function pdfLibrary() {
    if (!library) {
      library = import(`${base}pdf.min.mjs`).then(pdfjs => {
        pdfjs.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;
        return pdfjs;
      }).catch((err) => {
        library = null;
        throw new Error(`PDF preview unavailable (${err?.message || 'PDF.js assets not synced'}).`);
      });
    }
    return library;
  }
  function pdfExtras() {
    if (typeof window.acquireVsCodeApi !== 'function') {
      return Promise.resolve({ cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/` });
    }
    if (!extrasPromise) {
      let api;
      try { api = window.acquireVsCodeApi(); } catch { api = null; }
      if (!api || typeof api.postMessage !== 'function') {
        return Promise.resolve({ cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/` });
      }
      const requestId = `pdfjs-extras-${Date.now()}-${++extrasReqSeq}`;
      extrasPromise = new Promise((resolve) => {
        const timer = setTimeout(() => {
          window.removeEventListener('message', onMessage);
          extrasPromise = null;
          resolve(null);
        }, 60000);
        function onMessage(event) {
          const msg = event?.data;
          if (!msg || msg.type !== 'vendorAssetReady' || msg.requestId !== requestId) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          if (msg.ok && msg.cMapUrl && msg.standardFontDataUrl) {
            resolve({ cMapUrl: msg.cMapUrl, standardFontDataUrl: msg.standardFontDataUrl });
          } else {
            extrasPromise = null;
            resolve(null);
          }
        }
        window.addEventListener('message', onMessage);
        api.postMessage({ type: 'ensureVendorAsset', requestId, asset: 'pdfjs-extras' });
      });
    }
    return extrasPromise;
  }
  async function load(uri) {
    const [pdfjs, extras] = await Promise.all([pdfLibrary(), pdfExtras()]);
    return pdfjs.getDocument({
      url: uri,
      ...(extras ? { cMapUrl: extras.cMapUrl, cMapPacked: true, standardFontDataUrl: extras.standardFontDataUrl } : {}),
      wasmUrl: `${base}wasm/`,
      isEvalSupported: false,
    });
  }
  async function render(pdf, number, width, page = null) {
    page ||= await pdf.getPage(number);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    page.cleanup();
    return canvas;
  }
  function thumbnail(uri) {
    if (!thumbnails.has(uri)) {
      const result = (async () => {
        const task = await load(uri);
        try {
          const pdf = await task.promise;
          return { uri: (await render(pdf, 1, 120)).toDataURL(), pages: pdf.numPages };
        } finally { await task.destroy(); }
      })();
      thumbnails.set(uri, result);
      result.catch(() => thumbnails.delete(uri));
      if (thumbnails.size > 32) thumbnails.delete(thumbnails.keys().next().value);
    }
    return thumbnails.get(uri);
  }
  async function renderPage(uri, number = 1, width = 1400) {
    const task = await load(uri);
    try {
      const pdf = await task.promise;
      const pageNumber = Math.max(1, Math.min(Math.round(Number(number) || 1), pdf.numPages));
      const canvas = await render(pdf, pageNumber, width);
      return { pageNumber, numPages: pdf.numPages, dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
    } finally { await task.destroy(); }
  }
  function viewer(uri: string, name: string, unit = 'page', { onSave }: PdfViewerOptions = {}) {
    const element = document.createElement('div'); element.className = 'pdf-preview';
    const content = document.createElement('div'); content.className = 'pdf-preview-page';
    const status = document.createElement('span'); status.setAttribute('role', 'status'); status.textContent = 'Loading PDF…';
    const controls = document.createElement('div'); controls.className = 'pdf-preview-controls';
    const previous = document.createElement('button'); previous.type = 'button'; previous.textContent = '‹'; previous.setAttribute('aria-label', 'Previous ' + unit);
    const next = document.createElement('button'); next.type = 'button'; next.textContent = '›'; next.setAttribute('aria-label', 'Next ' + unit);
    controls.append(previous, status, next); element.append(content, controls);
    let pdf, task, number = 1, disposed = false, busy = false, currentCanvas = null, inflight = null;
    let reviewPage, resize, textLayer;
    const review = onSave ? reviewTools(onSave, content, () => reviewPage, () => number, () => buttons()) : null;
    if (review) element.prepend(review.element);
    const buttons = () => { previous.disabled = busy || !pdf || review?.isEditing() || number === 1; next.disabled = busy || !pdf || review?.isEditing() || number === pdf.numPages; };
    const draw = () => {
      busy = true; buttons();
      inflight = (async () => {
        try {
          const width = Math.min(1000, Math.max(240, window.innerWidth - 80)) * Math.min(window.devicePixelRatio || 1, 2);
          resize?.disconnect();
          textLayer?.cancel();
          review?.resetPage();
          reviewPage = null;
          const page = await pdf.getPage(number);
          const canvas = await render(pdf, number, width, page);
          canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `${name}, ${unit} ${number}`);
          if (disposed) return;
          currentCanvas = canvas;
          status.textContent = `${unit === 'slide' ? 'Slide' : 'Page'} ${number} of ${pdf.numPages}`;
          if (!review) { content.replaceChildren(canvas); return; }
          const frame = node('div', 'pdf-review-sheet');
          const text = node('div', 'pdf-review-text');
          const marks = node('div', 'pdf-review-marks');
          const viewport = page.getViewport({ scale: 1 });
          const rotation = { 90: 'rotate(90deg) translateY(-100%)', 180: 'rotate(180deg) translate(-100%, -100%)', 270: 'rotate(270deg) translateX(-100%)' }[viewport.rotation] || '';
          const scale = () => text.style.transform = `scale(${frame.clientWidth / viewport.width}, ${frame.clientHeight / viewport.height}) ${rotation}`;
          text.style.setProperty('--total-scale-factor', viewport.scale * (viewport.userUnit || 1));
          text.style.setProperty('--scale-round-x', '1px');
          text.style.setProperty('--scale-round-y', '1px');
          frame.append(canvas, text, marks);
          content.replaceChildren(frame);
          content.scrollTop = 0;
          resize = new ResizeObserver(scale);
          resize.observe(frame);
          scale();
          const { TextLayer } = await pdfLibrary();
          if (disposed) return;
          textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
          await textLayer.render().catch(() => {});
          if (disposed) return;
          const saved = await page.getAnnotations().catch(() => []);
          reviewPage = { frame, text, marks, viewport, saved };
          review.paint();

        } catch { if (!disposed) status.textContent = 'Could not render this PDF page'; }
        finally { busy = false; buttons(); }
      })();
      return inflight;
    };
    previous.onclick = () => { if (!busy && number > 1) { number--; void draw(); } };
    next.onclick = () => { if (!busy && number < pdf.numPages) { number++; void draw(); } };
    buttons();
    const ready = (async () => {
      try {
        task = await load(uri);
        if (disposed) { await task.destroy(); return; }
        pdf = await task.promise;
        if (!disposed) await draw();
      } catch { if (!disposed) status.textContent = 'Preview unavailable (unreadable or password-protected PDF)'; }
    })();
    const capturePage = async () => {
      await ready;
      if (inflight) await inflight;
      if (!currentCanvas || !pdf) return null;
      return { pageNumber: number, numPages: pdf.numPages, dataUrl: currentCanvas.toDataURL('image/png'), width: currentCanvas.width, height: currentCanvas.height };
    };
    return { element, capturePage, dispose: () => { disposed = true; review?.dispose(); resize?.disconnect(); textLayer?.cancel(); if (task) void task.destroy(); } };
  }
  function node(tag, name, text = '') {
    const element = document.createElement(tag);
    element.className = name;
    element.textContent = text;
    return element;
  }
  function button(label, className = '') {
    const element = node('button', className, label);
    element.type = 'button';
    return element;
  }

  function noteEditor(label, submit, cancel, action = 'Add comment') {
    const form = node('form', 'preview-note');
    const heading = node('label', 'preview-note-label', label);
    const input = node('textarea', 'preview-note-input');
    input.rows = 2;
    input.maxLength = 600;
    input.placeholder = 'Write a comment…';
    input.setAttribute('aria-label', 'Comment');
    heading.append(input);
    const actions = node('div', 'preview-note-actions');
    const save = button(action, 'preview-review-primary');
    save.type = 'submit';
    save.disabled = true;
    input.oninput = () => { save.disabled = !input.value.trim(); };
    const close = button('Cancel', 'preview-note-cancel');
    close.onclick = cancel;
    actions.append(close, save);
    form.append(heading, actions);
    form.onsubmit = event => {
      event.preventDefault();
      if (input.value.trim()) submit(input.value.trim());
    };
    return { form, focus: () => input.focus({ preventScroll: true }) };
  }

  function reviewTools(onSave, content, getPage, pageNumber, updateNavigation) {
    const element = node('section', 'preview-review');
    element.setAttribute('aria-label', 'PDF review');
    const tools = node('div', 'preview-review-tools');
    const highlight = button('Highlight');
    const strike = button('Strike through');
    const comment = button('Comment');
    const undo = button('Undo');
    const attach = button('Attach reviewed PDF', 'preview-review-primary');
    const status = node('div', 'preview-review-status', 'Select text to mark it, or add a comment.');
    status.setAttribute('role', 'status');
    tools.append(highlight, strike, comment, undo, attach);
    element.append(tools, status);
    const marks = [];
    let armed = false, note = null, pending = null, saving = false, savedCount = 0, disposed = false;
    function selectedRange() {
      const current = getPage(), selection = window.getSelection();
      if (!current || !selection?.rangeCount || selection.isCollapsed) return null;
      const range = selection.getRangeAt(0);
      return current.text.contains(range.startContainer) && current.text.contains(range.endContainer) ? range : null;
    }
    function selectText() {
      const range = selectedRange();
      if (!range) return null;
      const text = window.getSelection().toString().replace(/\s+/g, ' ').trim().slice(0, 160);
      if (!text) return null;
      const rects = [];
      const root = range.commonAncestorContainer;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: node => range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
      });
      const piece = document.createRange();
      for (let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node && rects.length < 160; node = walker.nextNode()) {
        piece.setStart(node, range.startContainer === node ? range.startOffset : 0);
        piece.setEnd(node, range.endContainer === node ? range.endOffset : (node as Text).length);
        rects.push(...[...piece.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0));
      }
      if (!rects.length) return null;
      const quads = rects.slice(0, 160).map(({ left, top, right, bottom }) =>
        [...toPdf(left, top), ...toPdf(right, top), ...toPdf(left, bottom), ...toPdf(right, bottom)]);
      return { text, quads };
    }
    function toPdf(x, y) {
      const { frame, viewport } = getPage();
      const bounds = frame.getBoundingClientRect();
      return viewport.convertToPdfPoint((x - bounds.left) * viewport.width / bounds.width,
        (y - bounds.top) * viewport.height / bounds.height);
    }
    function paint() {
      const current = getPage();
      const selected = Boolean(selectedRange());
      highlight.disabled = strike.disabled = saving || Boolean(note) || marks.length >= 100 || !selected;
      comment.disabled = saving || !current || Boolean(note) || marks.length >= 100;
      comment.setAttribute('aria-pressed', String(armed));
      undo.disabled = saving || !marks.length || Boolean(note);
      attach.disabled = saving || !marks.length || Boolean(note) || marks.length === savedCount;
      content.classList.toggle('is-commenting', armed);
      if (!current) return;
      const { marks: layer, viewport, saved } = current;
      const at = point => {
        const [x, y] = viewport.convertToViewportPoint(...point);
        return [100 * x / viewport.width, 100 * y / viewport.height];
      };
      const pin = (point, message) => {
        const [x, y] = at(point);
        const mark = button('•', 'preview-review-pin');
        mark.style.left = `${x}%`;
        mark.style.top = `${y}%`;
        mark.title = message;
        mark.setAttribute('aria-label', message);
        mark.onclick = () => { status.textContent = message; };
        return mark;
      };
      const visible = saved.filter(mark => mark.subtype === 'Text' && mark.rect).map(mark =>
        pin([mark.rect[0], mark.rect[3]], mark.contentsObj?.str || 'PDF comment'));
      for (const mark of marks.filter(mark => mark.page === pageNumber())) {
        if (mark.point) { visible.push(pin(mark.point, mark.comment)); continue; }
        for (const quad of mark.quads) {
          const points = [0, 2, 4, 6].map(index => at(quad.slice(index, index + 2)));
          const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
          const left = Math.min(...xs), top = Math.min(...ys);
          const fragment = node('span', `pdf-review-mark is-${mark.kind}`);
          Object.assign(fragment.style, { left: `${left}%`, top: `${top}%`,
            width: `${Math.max(...xs) - left}%`, height: `${Math.max(...ys) - top}%` });
          visible.push(fragment);
        }
      }
      if (pending) visible.push(pin(pending, 'New comment'));
      layer.replaceChildren(...visible);
    }
    const selectionChanged = () => {
      const selected = Boolean(selectedRange());
      highlight.disabled = strike.disabled = saving || Boolean(note) || marks.length >= 100 || !selected;
    };
    document.addEventListener('selectionchange', selectionChanged);
    // Keep the text range while the toolbar takes a pointer click.
    for (const action of [highlight, strike, comment]) action.onmousedown = event => event.preventDefault();
    function change(message = '') {
      savedCount = -1;
      status.textContent = message || (marks.length ? `${marks.length} ${marks.length === 1 ? 'mark' : 'marks'}` : 'Select text to mark it, or add a comment.');
      paint();
    }
    function addMark(kind) {
      const selected = selectText();
      if (!selected) return;
      marks.push({ kind, page: pageNumber(), ...selected });
      window.getSelection().removeAllRanges();
      change();
    }
    highlight.onclick = () => addMark('highlight');
    strike.onclick = () => addMark('strike');
    function resetPage() {
      armed = false;
      pending = null;
      note?.remove();
      note = null;
      updateNavigation();
      paint();
    }
    function writeComment(point: number[], text?: string) {
      const page = pageNumber();
      pending = point;
      armed = false;
      const editor = noteEditor(text ? `Selected text · ${text}` : `Page ${page} · pinned comment`, value => {
        marks.push({ kind: 'comment', page, point, text, comment: value });
        resetPage();
        change();
        comment.focus();
      }, () => {
        resetPage();
        status.textContent = '';
        comment.focus();
      });
      note = editor.form;
      updateNavigation();
      element.append(note);
      paint();
      editor.focus();
    }
    comment.onclick = () => {
      const selected = selectText();
      if (selected) {
        window.getSelection().removeAllRanges();
        writeComment(selected.quads[0].slice(0, 2), selected.text);
        return;
      }
      armed = !armed;
      status.textContent = armed ? 'Click the spot you want to comment on.' : '';
      paint();
    };
    content.addEventListener('click', event => {
      const target = event.target as Node | null;
      if (!armed || !getPage()?.frame.contains(target) || (target as Element | null)?.closest?.('button')) return;
      writeComment(toPdf(event.clientX, event.clientY));
    });
    undo.onclick = () => { marks.pop(); change(); };
    attach.onclick = async () => {
      saving = true;
      status.textContent = 'Saving reviewed PDF…';
      paint();
      try {
        await onSave(marks);
        savedCount = marks.length;
        status.textContent = 'Reviewed PDF attached to your draft.';
      } catch (error) {
        status.textContent = error.message || 'Could not save the reviewed PDF.';
      } finally {
        saving = false;
        if (!disposed) paint();
      }
    };
    paint();
    return { element, resetPage, paint, isEditing: () => Boolean(note), dispose: () => { disposed = true; document.removeEventListener('selectionchange', selectionChanged); } };
  }

  window.previewReview = { noteEditor };
  window.attachmentPdf = { thumbnail, renderPage, viewer };
})();
