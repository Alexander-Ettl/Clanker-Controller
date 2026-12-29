/* PDF.js 6.4.299 is bundled locally: previews never upload documents. */
(() => {
  interface PdfThumbnail {
    uri: string;
    pages: number;
    width?: number;
    height?: number;
  }

  interface PdfSheetPage {
    uri: string;
    pageNumber: number;
    numPages: number;
    width: number;
    height: number;
  }

  interface PdfViewerOptions {
    onSave?: (marks: any[]) => Promise<void> | void;
    initialPage?: number;
  }

  const ICONS = {
    highlight: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9.6 2.6 3.8 3.8-5.6 5.6H4v-3.8l5.6-5.6Z"/><path d="M2.5 13.8h11" stroke-width="1.6"/></svg>',
    strike: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8h11"/><path d="M10.7 5.2c-.3-1.2-1.4-2-2.8-2-1.5 0-2.6.8-2.6 2 0 .9.5 1.5 1.6 1.8"/><path d="M5.2 10.9c.4 1.2 1.5 1.9 2.9 1.9 1.6 0 2.7-.8 2.7-2.1 0-.5-.2-.9-.5-1.2"/></svg>',
    comment: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3.5h10A1.5 1.5 0 0 1 14.5 5v5.5A1.5 1.5 0 0 1 13 12H7.2L4 14.2V12H3a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 3 3.5Z"/><path d="M5.2 6.8h5.6M5.2 9.2h3.4"/></svg>',
    undo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4 2.5 7l3 3"/><path d="M3 7h6.2a3.5 3.5 0 1 1 0 7H7.5"/></svg>',
    attach: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.8 7.6 7.5 12.9a3 3 0 0 1-4.2-4.2l5.7-5.7a2 2 0 1 1 2.8 2.8L6.2 11.4a1 1 0 0 1-1.4-1.4l4.8-4.8"/></svg>',
    prev: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.8 3.8 5.6 8l4.2 4.2"/></svg>',
    next: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 3.8 10.4 8l-4.2 4.2"/></svg>',
    zoomOut: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3.5 8h9"/></svg>',
    zoomIn: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>',
    fitPage: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.5V3.5a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2"/><rect x="5.5" y="4.8" width="5" height="6.4" rx="0.8"/></svg>',
  };

  const ZOOM_MIN = 0.25;
  const ZOOM_MAX = 3.0;
  const ZOOM_STEP = 0.2;
  const MAX_CANVAS_PX = 2400;

  const scriptSrc = (document.currentScript as HTMLScriptElement | null)?.src || '';
  const base = new URL('vendor/pdfjs/', window.CLANKER_LAZY_ASSETS?.mediaRoot || scriptSrc || window.location.href).href;
  let library: Promise<any> | null;
  let extrasPromise: Promise<{ cMapUrl: string; standardFontDataUrl: string } | null> | null;
  let extrasReqSeq = 0;
  const thumbnails = new Map<string, Promise<PdfThumbnail>>();
  const sheetDocs = new Map<string, { task: any; pdfPromise: Promise<any>; pages: Map<string, Promise<PdfSheetPage>>; lastUsed: number }>();
  const MAX_SHEET_DOCS = 6;

  function acquireSheetDoc(uri: string) {
    let entry = sheetDocs.get(uri);
    if (entry) {
      entry.lastUsed = Date.now();
      return entry;
    }
    if (sheetDocs.size >= MAX_SHEET_DOCS) {
      let oldestKey = '';
      let oldestTime = Infinity;
      for (const [k, v] of sheetDocs) {
        if (v.lastUsed < oldestTime) { oldestTime = v.lastUsed; oldestKey = k; }
      }
      if (oldestKey) {
        const old = sheetDocs.get(oldestKey);
        sheetDocs.delete(oldestKey);
        if (old?.task) void old.task.destroy().catch(() => {});
      }
    }
    const created: { task: any; pdfPromise: Promise<any>; pages: Map<string, Promise<PdfSheetPage>>; lastUsed: number } = {
      task: null,
      pdfPromise: null as any,
      pages: new Map(),
      lastUsed: Date.now(),
    };
    created.pdfPromise = (async () => {
      const task = await load(uri);
      created.task = task;
      return await task.promise;
    })();
    created.pdfPromise.catch(() => {
      if (sheetDocs.get(uri) === created) sheetDocs.delete(uri);
    });
    sheetDocs.set(uri, created);
    return created;
  }

  function renderSheetPage(uri: string, number = 1, width = 880): Promise<PdfSheetPage> {
    const entry = acquireSheetDoc(uri);
    const reqPage = Math.max(1, Math.round(Number(number) || 1));
    const clampedWidth = Math.max(320, Math.min(1400, Math.round(Number(width) || 880)));
    const key = `${reqPage}@${clampedWidth}`;
    if (!entry.pages.has(key)) {
      const job = (async () => {
        const pdf = await entry.pdfPromise;
        const pageNumber = Math.max(1, Math.min(reqPage, pdf.numPages));
        const page = await pdf.getPage(pageNumber);
        const vp = page.getViewport({ scale: 1 });
        const canvas = await render(pdf, pageNumber, clampedWidth, page);
        return {
          uri: canvas.toDataURL('image/png'),
          pageNumber,
          numPages: pdf.numPages,
          width: Math.round(vp.width),
          height: Math.round(vp.height),
        };
      })();
      entry.pages.set(key, job);
      job.catch(() => entry.pages.delete(key));
    }
    return entry.pages.get(key);
  }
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
  /**
   * A worker built from the fetched source. In the editor the assets are on another origin: PDF.js then has a worker import its
   * script from there, which a webview does not serve to workers, and it falls back to reading the PDF on the panel's own thread.
   */
  let workerUrl: Promise<string> | null = null;
  async function ownWorker(): Promise<Worker | null> {
    const source = `${base}pdf.worker.min.mjs`;
    if (new URL(source).origin === window.location.origin) return null;
    try {
      workerUrl ||= fetch(source).then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: 'text/javascript' }));
      });
      return new Worker(await workerUrl, { type: 'module' });
    } catch { workerUrl = null; return null; }
  }
  async function load(uri) {
    const [pdfjs, extras, port] = await Promise.all([pdfLibrary(), pdfExtras(), ownWorker()]);
    const worker = port && new pdfjs.PDFWorker({ port });
    const task = pdfjs.getDocument({
      url: uri,
      ...(extras ? { cMapUrl: extras.cMapUrl, cMapPacked: true, standardFontDataUrl: extras.standardFontDataUrl } : {}),
      wasmUrl: `${base}wasm/`,
      isEvalSupported: false,
      ...(worker ? { worker, useWorkerFetch: false } : {}), // that worker cannot reach the fonts and decoders either
    });
    // PDF.js ends only the workers it made itself.
    const destroy = task.destroy.bind(task);
    if (worker) task.destroy = async () => { try { await destroy(); } finally { worker.destroy(); port.terminate(); } };
    return task;
  }
  async function render(pdf, number, width, page = null, targetCanvas: HTMLCanvasElement | null = null) {
    page ||= await pdf.getPage(number);
    const baseVp = page.getViewport({ scale: 1 });
    const rawScale = width / baseVp.width;
    const clampedScale = Math.min(rawScale, MAX_CANVAS_PX / Math.max(baseVp.width, baseVp.height));
    const viewport = page.getViewport({ scale: Math.max(0.2, clampedScale) });
    const canvas = targetCanvas || document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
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
  function viewer(uri: string, name: string, unit = 'page', { onSave, initialPage }: PdfViewerOptions = {}) {
    const element = document.createElement('div'); element.className = 'pdf-preview';
    const content = document.createElement('div'); content.className = 'pdf-preview-page';
    const status = document.createElement('span'); status.className = 'pdf-page-status'; status.setAttribute('role', 'status'); status.textContent = 'Loading PDF…';

    const controls = document.createElement('div'); controls.className = 'pdf-preview-controls';
    const pageGroup = node('div', 'pdf-ctrl-group pdf-page-group');
    const previous = iconButton(ICONS.prev, '', 'pdf-ctrl-icon', 'Previous ' + unit);
    const next = iconButton(ICONS.next, '', 'pdf-ctrl-icon', 'Next ' + unit);
    pageGroup.append(previous, status, next);

    const divider = node('span', 'pdf-ctrl-sep');
    divider.setAttribute('aria-hidden', 'true');

    const zoomGroup = node('div', 'pdf-ctrl-group pdf-zoom-group');
    const zoomOut = iconButton(ICONS.zoomOut, '', 'pdf-ctrl-icon', 'Zoom out (-)');
    const zoomSlider = document.createElement('input');
    zoomSlider.type = 'range';
    zoomSlider.className = 'pdf-zoom-slider';
    zoomSlider.min = String(Math.round(ZOOM_MIN * 100));
    zoomSlider.max = String(Math.round(ZOOM_MAX * 100));
    zoomSlider.step = '5';
    zoomSlider.value = '100';
    zoomSlider.setAttribute('aria-label', 'Zoom level');
    const zoomReadout = node('span', 'pdf-zoom-pct', '100%');
    const zoomIn = iconButton(ICONS.zoomIn, '', 'pdf-ctrl-icon', 'Zoom in (+)');
    const fitBtn = iconButton(ICONS.fitPage, 'Fit', 'pdf-ctrl-fit', 'Fit whole page (0)');
    fitBtn.setAttribute('aria-pressed', 'true');
    zoomGroup.append(zoomOut, zoomSlider, zoomReadout, zoomIn, fitBtn);

    controls.append(pageGroup, divider, zoomGroup);
    element.append(content, controls);

    let pdf, task, number = Math.max(1, Math.round(Number(initialPage) || 1)), disposed = false, busy = false, currentCanvas: HTMLCanvasElement | null = null, inflight = null;
    let currentSheet: HTMLElement | null = null, baseViewport: any = null, renderedWidth = 0;
    let zoomMode: 'fit' | 'manual' = 'fit', manualScale = 1, activeScale = 1, sharpenTimer = 0;
    let reviewPage, resize, stageResize, textLayer;

    const review = onSave ? reviewTools(onSave, content, () => reviewPage, () => number, () => buttons()) : null;
    if (review) element.prepend(review.element);

    const clampZoom = (s) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, s));
    const computeFitScale = (vp) => {
      if (!vp) return 1;
      const pad = 28;
      const availW = Math.max(180, (content.clientWidth || Math.min(920, window.innerWidth - 72)) - pad);
      const availH = Math.max(180, (content.clientHeight || Math.max(260, window.innerHeight - 210)) - pad);
      return clampZoom(Math.min(availW / vp.width, availH / vp.height));
    };

    const syncZoomUi = () => {
      const pct = Math.round(activeScale * 100);
      const clampedPct = Math.max(Math.round(ZOOM_MIN * 100), Math.min(Math.round(ZOOM_MAX * 100), pct));
      zoomSlider.value = String(clampedPct);
      const fillPct = ((clampedPct - ZOOM_MIN * 100) / ((ZOOM_MAX - ZOOM_MIN) * 100)) * 100;
      zoomSlider.style.setProperty('--pdf-zoom-pct', `${Math.max(0, Math.min(100, fillPct)).toFixed(1)}%`);
      zoomReadout.textContent = `${pct}%`;
      const disabled = !pdf || !baseViewport;
      zoomSlider.disabled = disabled;
      zoomOut.disabled = disabled || activeScale <= ZOOM_MIN + 0.005;
      zoomIn.disabled = disabled || activeScale >= ZOOM_MAX - 0.005;
      fitBtn.disabled = disabled;
      fitBtn.setAttribute('aria-pressed', String(zoomMode === 'fit'));
    };

    const scheduleSharpen = () => {
      clearTimeout(sharpenTimer);
      if (disposed || busy || !pdf || !baseViewport || !currentCanvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const minCrispWidth = Math.min(1000, Math.round(baseViewport.width * 1.35)) * dpr;
      const desiredWidth = Math.max(Math.round(baseViewport.width * activeScale * dpr), minCrispWidth);
      if (renderedWidth > 0 && desiredWidth <= renderedWidth * 1.18 && desiredWidth >= renderedWidth * 0.65) return;
      const pageNum = number;
      const target = currentCanvas;
      sharpenTimer = setTimeout(async () => {
        if (disposed || busy || !pdf || number !== pageNum || currentCanvas !== target) return;
        try {
          const fresh = await render(pdf, pageNum, desiredWidth);
          if (disposed || number !== pageNum || currentCanvas !== target) return;
          target.width = fresh.width;
          target.height = fresh.height;
          target.getContext('2d').drawImage(fresh, 0, 0);
          renderedWidth = desiredWidth;
        } catch {   }
      }, 140);
    };

    const applyZoom = ({ sharpen = false } = {}) => {
      if (!baseViewport || !currentSheet) { syncZoomUi(); return; }
      activeScale = zoomMode === 'fit' ? computeFitScale(baseViewport) : clampZoom(manualScale);
      const displayW = Math.max(120, Math.round(baseViewport.width * activeScale));
      const displayH = Math.max(80, Math.round(baseViewport.height * activeScale));
      currentSheet.style.width = `${displayW}px`;
      currentSheet.style.height = `${displayH}px`;
      content.classList.toggle('is-fit-page', zoomMode === 'fit');
      syncZoomUi();
      if (sharpen) scheduleSharpen();
    };

    const setManualZoom = (nextScale) => {
      if (!baseViewport) return;
      zoomMode = 'manual';
      manualScale = clampZoom(nextScale);
      applyZoom({ sharpen: true });
    };

    const setFitPage = () => {
      if (!baseViewport) return;
      zoomMode = 'fit';
      applyZoom({ sharpen: true });
      content.scrollTop = 0;
      content.scrollLeft = 0;
    };

    zoomOut.onclick = () => setManualZoom(Math.round((activeScale - ZOOM_STEP) * 20) / 20);
    zoomIn.onclick = () => setManualZoom(Math.round((activeScale + ZOOM_STEP) * 20) / 20);
    fitBtn.onclick = () => setFitPage();
    zoomSlider.oninput = () => setManualZoom(Number(zoomSlider.value) / 100);

    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !baseViewport) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setManualZoom(activeScale * factor);
    };
    content.addEventListener('wheel', onWheel, { passive: false });

    const onKeyDown = (event: KeyboardEvent) => {
      if (disposed || !baseViewport || !element.isConnected) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); setManualZoom(activeScale + ZOOM_STEP); }
      else if (event.key === '-' || event.key === '_') { event.preventDefault(); setManualZoom(activeScale - ZOOM_STEP); }
      else if (event.key === '0') { event.preventDefault(); setFitPage(); }
    };
    document.addEventListener('keydown', onKeyDown);

    stageResize = new ResizeObserver(() => {
      if (zoomMode === 'fit' && baseViewport && currentSheet) applyZoom({ sharpen: false });
    });
    stageResize.observe(content);

    const buttons = () => {
      previous.disabled = busy || !pdf || review?.isEditing() || number === 1;
      next.disabled = busy || !pdf || review?.isEditing() || number === pdf.numPages;
      syncZoomUi();
    };

    const draw = () => {
      busy = true;
      clearTimeout(sharpenTimer);
      buttons();
      inflight = (async () => {
        try {
          resize?.disconnect();
          textLayer?.cancel();
          review?.resetPage();
          reviewPage = null;
          const page = await pdf.getPage(number);
          const viewport = page.getViewport({ scale: 1 });
          baseViewport = viewport;
          activeScale = zoomMode === 'fit' ? computeFitScale(viewport) : clampZoom(manualScale);
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const targetPx = Math.max(Math.round(viewport.width * activeScale * dpr), Math.min(1000, Math.max(480, content.clientWidth || 720)) * dpr);
          const canvas = await render(pdf, number, targetPx, page);
          renderedWidth = targetPx;
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', `${name}, ${unit} ${number}`);
          if (disposed) return;
          currentCanvas = canvas;
          status.textContent = `${unit === 'slide' ? 'Slide' : 'Page'} ${number} of ${pdf.numPages}`;

          const frame = node('div', review ? 'pdf-review-sheet' : 'pdf-preview-sheet');
          currentSheet = frame;
          if (!review) {
            frame.append(canvas);
            content.replaceChildren(frame);
            applyZoom({ sharpen: false });
            content.scrollTop = 0;
            return;
          }
          const text = node('div', 'pdf-review-text');
          const marks = node('div', 'pdf-review-marks');
          const rotation = { 90: 'rotate(90deg) translateY(-100%)', 180: 'rotate(180deg) translate(-100%, -100%)', 270: 'rotate(270deg) translateX(-100%)' }[viewport.rotation] || '';
          const scaleText = () => {
            if (!frame.clientWidth || !frame.clientHeight) return;
            text.style.transform = `scale(${frame.clientWidth / viewport.width}, ${frame.clientHeight / viewport.height}) ${rotation}`;
          };
          text.style.setProperty('--total-scale-factor', viewport.scale * (viewport.userUnit || 1));
          text.style.setProperty('--scale-round-x', '1px');
          text.style.setProperty('--scale-round-y', '1px');
          frame.append(canvas, text, marks);
          content.replaceChildren(frame);
          applyZoom({ sharpen: false });
          content.scrollTop = 0;
          resize = new ResizeObserver(scaleText);
          resize.observe(frame);
          scaleText();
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
        number = Math.max(1, Math.min(number, pdf.numPages));
        if (!disposed) await draw();
      } catch { if (!disposed) status.textContent = 'Preview unavailable (unreadable or password-protected PDF)'; }
    })();
    const capturePage = async () => {
      await ready;
      if (inflight) await inflight;
      if (!currentCanvas || !pdf) return null;
      return { pageNumber: number, numPages: pdf.numPages, dataUrl: currentCanvas.toDataURL('image/png'), width: currentCanvas.width, height: currentCanvas.height };
    };
    return {
      element,
      capturePage,
      dispose: () => {
        disposed = true;
        clearTimeout(sharpenTimer);
        document.removeEventListener('keydown', onKeyDown);
        content.removeEventListener('wheel', onWheel);
        review?.dispose();
        resize?.disconnect();
        stageResize?.disconnect();
        textLayer?.cancel();
        if (task) void task.destroy();
      },
    };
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
  function iconButton(iconSvg: string, label: string, className = '', ariaLabel = '') {
    const element = document.createElement('button');
    element.type = 'button';
    if (className) element.className = className;
    element.innerHTML = label ? `${iconSvg}<span>${label}</span>` : iconSvg;
    if (ariaLabel) {
      element.setAttribute('aria-label', ariaLabel);
      element.title = ariaLabel;
    } else if (label) {
      element.title = label;
    }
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
    const highlight = iconButton(ICONS.highlight, 'Highlight', 'preview-tool-btn is-highlight');
    highlight.title = 'Highlight selected text';
    const strike = iconButton(ICONS.strike, 'Strike through', 'preview-tool-btn is-strike');
    strike.title = 'Strike through selected text';
    const comment = iconButton(ICONS.comment, 'Comment', 'preview-tool-btn is-comment');
    comment.title = 'Comment on selection or click a spot';
    const undo = iconButton(ICONS.undo, '', 'preview-tool-btn is-icon', 'Undo');
    const sep = node('span', 'preview-review-sep');
    sep.setAttribute('aria-hidden', 'true');
    const status = node('div', 'preview-review-status', '');
    status.setAttribute('role', 'status');
    const attach = iconButton(ICONS.attach, 'Attach reviewed PDF', 'preview-tool-btn preview-review-primary');
    const attachCount = node('span', 'preview-review-count', '');
    attachCount.setAttribute('aria-hidden', 'true');
    attachCount.hidden = true;
    attach.append(attachCount);
    tools.append(highlight, strike, comment, sep, undo, status, attach);
    element.append(tools);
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
      attachCount.hidden = marks.length === 0;
      attachCount.textContent = marks.length ? String(marks.length) : '';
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
    for (const action of [highlight, strike, comment]) action.onmousedown = event => event.preventDefault();
    function change(message = '') {
      savedCount = -1;
      status.textContent = message || (marks.length ? `${marks.length} ${marks.length === 1 ? 'mark' : 'marks'}` : '');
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
      status.textContent = armed ? 'Click a spot on the page to comment.' : '';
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
  window.attachmentPdf = { thumbnail, renderPage, renderSheetPage, viewer };
})();
