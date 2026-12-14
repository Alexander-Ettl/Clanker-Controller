/**
 * Send feedback popup: report a bug or request a feature, capture and mark up Clanker Controller views directly,
 * and keep track of what you sent. The host (lib/feedback.js) files the issue under the user's own GitHub account.
 *   window.initFeedback({ vscode, body, modal?, hideForCapture?, restoreAfterCapture? }) -> { show(kind?), captureCurrentView() }
 */
(function () {
  'use strict';

  const LIMITS = { title: 140, description: 8000, files: 10, fileBytes: 10 * 1024 * 1024 };
  const svg = (paths, size = 16) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    bug: svg('<path d="M5.5 5.2a2.5 2.5 0 0 1 5 0V6h-5z"/><path d="M4 8.2h8M4.5 6l-2-1.2M11.5 6l2-1.2M4 8.2 2.2 9.6M12 8.2l1.8 1.4M8 6.2v7.3"/><path d="M4.6 8.2v1.4a3.4 3.4 0 0 0 6.8 0V8.2"/>'),
    idea: svg('<path d="M8 1.8a4.2 4.2 0 0 0-2.4 7.7c.5.4.8.9.8 1.5v.3h3.2V11c0-.6.3-1.1.8-1.5A4.2 4.2 0 0 0 8 1.8z"/><path d="M6.4 13.2h3.2M7 14.6h2"/>'),
    image: svg('<rect x="2" y="2.75" width="12" height="10.5" rx="2"/><circle cx="6" cy="6.5" r="1.1"/><path d="m3 12 3.3-3.2a1 1 0 0 1 1.4 0L9 10l1.3-1.3a1 1 0 0 1 1.4 0L13.5 10.5"/>'),
    file: svg('<path d="M4 1.75h5l3 3v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10.5a1 1 0 0 1 1-1z"/><path d="M9 1.75v3h3"/>'),
    check: svg('<path d="m3.5 8.5 3 3 6-7"/>', 18),
    close: svg('<path d="m4 4 8 8M12 4l-8 8"/>', 12),
    ext: svg('<path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9v3a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 3 12V6a1.5 1.5 0 0 1 1.5-1.5H7"/>', 13),
    send: svg('<path d="M14 2 7.2 8.8M14 2l-4.4 12-2.4-5.2L2 6.4z"/>', 14),
    lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.6"/><path d="M5.5 7V5.4a2.5 2.5 0 0 1 5 0V7"/>', 13),
    list: svg('<path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>', 14),
    pencil: svg('<path d="m10.5 3 2.5 2.5L5.5 13H3v-2.5z"/>', 13),
    capture: svg('<path d="M2.5 5.5V4a1.5 1.5 0 0 1 1.5-1.5h1.5M10.5 2.5H12A1.5 1.5 0 0 1 13.5 4v1.5M13.5 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-1.5M5.5 13.5H4A1.5 1.5 0 0 1 2.5 12v-1.5"/><circle cx="8" cy="8" r="2.2"/>', 14),
    pickView: svg('<rect x="2.2" y="3" width="11.6" height="8.5" rx="1.6"/><path d="M5.2 13.5h5.6M8 11.5v2"/><path d="m6.4 6.4 3.4 1.3-1.4.6-.6 1.4z"/>', 14),
    sketch: svg('<path d="M2.8 11.8c1.4-2.5 3-3.5 4.2-2.2 1.2 1.2 2.4-.2 4.8-3.8"/><path d="m10.8 3.2 2 2"/>', 14),
  };
  const OUTLINES = {
    bug: '**What happened?**\n\n\n**What did you expect?**\n\n\n**How can we reproduce it?**\n1. \n2. \n',
    feature: '**What are you trying to do?**\n\n\n**What would help?**\n\n\n**How do you work around it today?**\n',
  };
  const COPY = {
    bug: { title: 'Report a bug', hint: 'Something broke or behaves oddly', placeholder: 'e.g. The chat freezes when I attach a PDF', area: 'What happened, what you expected, and the steps to see it. Annotated captures help.' },
    feature: { title: 'Request a feature', hint: 'An idea that would help you', placeholder: 'e.g. Pin a favorite model per project', area: 'What are you trying to do, and what would make it easier?' },
  };

  interface FeedbackMarkupOptions {
    src?: string;
    name: string;
    items?: any[];
    sketch?: boolean;
    existingIndex?: number;
    onAttached?: () => void;
  }

  interface FeedbackFileEntry {
    name: string;
    size: number;
    type: string;
    data: string;
    preview: string;
    originalSrc: string;
    markup: any;
    annotated: boolean;
  }

  interface FeedbackOptions {
    vscode: VsCodeWebviewApi;
    body: HTMLElement;
    modal?: HTMLElement | null;
    hideForCapture?: () => void;
    restoreAfterCapture?: () => void;
  }

  const h = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, html?: string | null): HTMLElementTagNameMap[K] => { const node = document.createElement(tag); if (className) node.className = className; if (html != null) node.innerHTML = html; return node; };
  const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const readFile = (file: Blob): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const base64Bytes = (b64) => Math.max(1, Math.round((String(b64 || '').length * 3) / 4));
  const size = (bytes) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
  const ago = (time) => {
    const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
    if (minutes < 2) return 'just now';
    if (minutes < 60) return `${minutes} minutes ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    const days = Math.round(hours / 24);
    return days < 30 ? `${days} day${days === 1 ? '' : 's'} ago` : new Date(time).toLocaleDateString();
  };

  // Capture the live Clanker Controller viewport (excluding the feedback modal & capture chrome) into a crisp PNG data URL.
  const CAPTURE_PROPS = [
    'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'box-sizing',
    'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'flex', 'flex-direction', 'flex-wrap', 'align-items', 'align-self', 'align-content', 'justify-content', 'justify-items', 'justify-self', 'gap', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows',
    'overflow-x', 'overflow-y', 'opacity', 'visibility', 'transform', 'transform-origin',
    'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
    'border-top-width', 'border-top-style', 'border-top-color', 'border-right-width', 'border-right-style', 'border-right-color',
    'border-bottom-width', 'border-bottom-style', 'border-bottom-color', 'border-left-width', 'border-left-style', 'border-left-color',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'box-shadow', 'outline', 'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-align', 'text-decoration', 'text-transform', 'white-space', 'overflow-wrap', 'word-break', 'text-overflow',
    'vertical-align', 'list-style', 'appearance', '-webkit-appearance', 'filter', 'clip-path',
  ];
  const CAPTURE_SVG_PROPS = ['width', 'height', 'color', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'display', 'flex', 'transform'];
  const SKIP_CAPTURE_IDS = new Set(['feedbackModal']);
  const SKIP_CAPTURE_CLS = ['fb-capture-bar', 'markup-editor', 'markup-overlay', 'island-glass', 'rail-glass'];

  async function captureClankerView() {
    const W = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 640);
    const H = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 480);
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const bodyBg = getComputedStyle(document.body).backgroundColor || '#1e1e1e';

    const serializeCs = (cs, props) => {
      let s = '';
      for (const p of props) {
        let v = cs.getPropertyValue(p);
        if (!v) continue;
        if ((p === 'overflow-x' || p === 'overflow-y') && (v === 'auto' || v === 'scroll')) v = 'hidden';
        s += `${p}:${v.replace(/url\((['"]?)(?!data:|#)[^)]*\1\)/gi, 'none')};`;
      }
      return s;
    };

    const cloneNode = (orig) => {
      if (orig.nodeType === Node.TEXT_NODE) return document.createTextNode(orig.nodeValue);
      if (orig.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = orig.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'IFRAME' || tag === 'VIDEO' || tag === 'AUDIO') return null;
      if (SKIP_CAPTURE_IDS.has(orig.id) || SKIP_CAPTURE_CLS.some((c) => orig.classList?.contains(c))) return null;
      const cs = getComputedStyle(orig);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return null;
      if (tag === 'CANVAS' && (orig.getAttribute('aria-hidden') === 'true' || [...orig.classList].some((c) => c.startsWith('lg-') || c.includes('glass')))) return null;

      if (tag === 'CANVAS') {
        try {
          const img = document.createElement('img');
          img.src = orig.toDataURL('image/png');
          img.setAttribute('style', serializeCs(cs, CAPTURE_PROPS));
          return img;
        } catch { return null; }
      }

      const isSvg = orig instanceof SVGElement;
      const clone = orig.cloneNode(false);
      clone.setAttribute('style', serializeCs(cs, isSvg ? CAPTURE_SVG_PROPS : CAPTURE_PROPS));

      if (tag === 'INPUT') {
        clone.setAttribute('value', orig.value);
        if (orig.checked) clone.setAttribute('checked', '');
        return clone;
      }
      if (tag === 'TEXTAREA') {
        const div = document.createElement('div');
        div.setAttribute('style', serializeCs(cs, CAPTURE_PROPS) + 'white-space:pre-wrap;');
        div.textContent = orig.value || orig.placeholder || '';
        if (!orig.value && orig.placeholder) div.style.opacity = '0.5';
        return div;
      }
      if (tag === 'IMG') {
        if (orig.src && !orig.src.startsWith('data:')) {
          try {
            const cv = document.createElement('canvas');
            cv.width = orig.naturalWidth || orig.clientWidth || 1;
            cv.height = orig.naturalHeight || orig.clientHeight || 1;
            cv.getContext('2d').drawImage(orig, 0, 0);
            clone.setAttribute('src', cv.toDataURL('image/png'));
          } catch { clone.removeAttribute('src'); }
        }
        return clone;
      }

      let target = clone;
      if (!isSvg && (orig.scrollTop > 0 || orig.scrollLeft > 0)) {
        clone.style.overflow = 'hidden';
        const wrap = document.createElement('div');
        wrap.style.transform = `translate(${-orig.scrollLeft}px, ${-orig.scrollTop}px)`;
        clone.appendChild(wrap);
        target = wrap;
      }
      for (const child of orig.childNodes) {
        const c = cloneNode(child);
        if (c) target.appendChild(c);
      }
      return clone;
    };

    const bodyClone = cloneNode(document.body);
    bodyClone.style.margin = '0';
    bodyClone.style.width = `${W}px`;
    bodyClone.style.height = `${H}px`;
    bodyClone.style.overflow = 'hidden';
    bodyClone.style.background = bodyBg;

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svgEl = document.createElementNS(SVG_NS, 'svg');
    svgEl.setAttribute('xmlns', SVG_NS);
    svgEl.setAttribute('width', String(W));
    svgEl.setAttribute('height', String(H));
    svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const fo = document.createElementNS(SVG_NS, 'foreignObject');
    fo.setAttribute('x', '0');
    fo.setAttribute('y', '0');
    fo.setAttribute('width', '100%');
    fo.setAttribute('height', '100%');
    fo.appendChild(bodyClone);
    svgEl.appendChild(fo);

    const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svgEl));
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Could not snapshot the current view.'));
      i.src = svgUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(H * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = bodyBg;
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    return canvas.toDataURL('image/png');
  }

  window.initFeedback = function ({ vscode, body, modal, hideForCapture, restoreAfterCapture }: FeedbackOptions) {
    body.classList.add('cs', 'fb');
    const modalEl = modal || body.closest('.fs-modal');
    const syncScroll = () => modalEl?.classList.toggle('is-scrolled', body.scrollTop > 4);
    body.addEventListener('scroll', syncScroll, { passive: true });

    let kind: 'bug' | 'feature' = 'bug', tab = 'new', files: FeedbackFileEntry[] = [], busy = false, editing: any = null, gh: { available: boolean; login?: string } = { available: false }, diagnostics = '', reports: any[] = [], loaded = false, outcome: any = null;
    let draft: Record<'bug' | 'feature', { title: string; description: string }> = { bug: { title: '', description: '' }, feature: { title: '', description: '' } };
    let captureBar: HTMLDivElement | null = null, pickingView = false, captureKeyHandler: ((event: KeyboardEvent) => void) | null = null;

    const topbar = h('div', 'fb-topbar');
    const tabs = h('div', 'fb-tabs pill-track', '');
    tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Feedback');
    const newTab = h('button', 'fb-tab', `${ICON.send}<span>New</span>`);
    const listTab = h('button', 'fb-tab', `${ICON.list}<span>Your reports</span><b class="fb-count" hidden></b>`);
    for (const [button, name] of [[newTab, 'new'], [listTab, 'list']] as const) { button.type = 'button'; button.setAttribute('role', 'tab'); button.dataset.tab = name; tabs.append(button); }
    const subnote = h('p', 'fb-subnote', 'Creates a public GitHub issue');
    topbar.append(tabs, subnote);

    const stage = h('div', 'fb-stage');
    body.append(topbar, stage);

    const live = h('p', 'fb-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
    const say = (text, state = '') => { live.textContent = text; live.className = `fb-live${state ? ` is-${state}` : ''}`; };

    function setTab(next) {
      tab = next;
      for (const button of [newTab, listTab]) { const on = button.dataset.tab === tab; button.setAttribute('aria-selected', String(on)); button.tabIndex = on ? 0 : -1; }
      render();
    }
    tabs.addEventListener('click', (event) => { const button = (event.target as Element | null)?.closest('.fb-tab') as HTMLElement | null; if (button && !busy) { if (button.dataset.tab === 'new') { outcome = null; editing = null; } setTab(button.dataset.tab); } });
    tabs.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault(); setTab(tab === 'new' ? 'list' : 'new'); (tab === 'new' ? newTab : listTab).focus();
    });

    // ---------- capture & markup helpers ----------
    function cleanupPickBar() {
      pickingView = false;
      if (captureKeyHandler) { window.removeEventListener('keydown', captureKeyHandler, true); captureKeyHandler = null; }
      if (captureBar) { captureBar.remove(); captureBar = null; }
    }

    function openMarkupForImage({ src, name, items, sketch, existingIndex, onAttached }: FeedbackMarkupOptions) {
      const attachDataUrl = (dataUrl, markup, originalSrc) => {
        const b64 = String(dataUrl || '').split(',')[1] || '';
        if (!b64) return;
        const bytes = base64Bytes(b64);
        if (bytes > LIMITS.fileBytes) { say('Annotated image exceeds the 10 MB limit.', 'error'); return; }
        const entry = {
          name,
          size: bytes,
          type: 'image/png',
          data: b64,
          preview: dataUrl,
          originalSrc: originalSrc || dataUrl,
          markup: markup || null,
          annotated: Boolean(markup?.items?.length),
        };
        if (typeof existingIndex === 'number' && existingIndex >= 0 && existingIndex < files.length) {
          files[existingIndex] = entry;
        } else {
          if (files.length >= LIMITS.files) { say(`Up to ${LIMITS.files} files can be attached.`, 'error'); return; }
          files.push(entry);
        }
        say('', '');
        onAttached?.();
      };

      if (!window.attachmentMarkup) {
        if (!sketch && src) attachDataUrl(src, null, src);
        return;
      }
      void window.attachmentMarkup.open({
        sketch: Boolean(sketch),
        src: sketch ? undefined : src,
        name,
        items: items || [],
        confirmLabel: sketch ? 'Attach Sketch' : 'Attach to Report',
        onDone: ({ dataUrl, markup }) => {
          const finalUrl = dataUrl || src;
          if (finalUrl) attachDataUrl(finalUrl, markup, sketch ? finalUrl : src);
          else onAttached?.();
        },
        onCancel: (problem) => {
          if (problem) say(problem, 'error');
          onAttached?.();
        },
      });
    }

    async function snapAndMarkup({ reopenAfter = false, label = 'clanker-view' } = {}) {
      if (files.length >= LIMITS.files) {
        if (reopenAfter) restoreAfterCapture?.();
        say(`Up to ${LIMITS.files} files can be attached.`, 'error');
        return;
      }
      try {
        const dataUrl = await captureClankerView();
        const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
        const fileName = `${label}-${stamp}.png`;
        if (reopenAfter) restoreAfterCapture?.();
        openMarkupForImage({
          src: dataUrl,
          name: fileName,
          items: [],
          sketch: false,
          onAttached: () => render(),
        });
      } catch (err) {
        if (reopenAfter) restoreAfterCapture?.();
        say(err?.message || 'Could not capture the current view.', 'error');
      }
    }

    function startPickViewMode() {
      if (pickingView) return;
      pickingView = true;
      hideForCapture?.();
      captureBar = h('div', 'fb-capture-bar', `
        <span class="fb-capture-dot" aria-hidden="true"></span>
        <span class="fb-capture-hint"><b>Navigate Clanker Controller</b> to show the issue</span>
      `);
      captureBar.setAttribute('role', 'region');
      captureBar.setAttribute('aria-label', 'Capture Clanker Controller view');
      const snapBtn = h('button', 'cs-btn is-primary', `${ICON.capture}<span>Snap &amp; mark up</span>`);
      snapBtn.type = 'button';
      const cancelBtn = h('button', 'cs-btn is-quiet', 'Cancel');
      cancelBtn.type = 'button';
      snapBtn.addEventListener('click', () => {
        cleanupPickBar();
        void snapAndMarkup({ reopenAfter: true, label: 'clanker-view' });
      });
      cancelBtn.addEventListener('click', () => {
        cleanupPickBar();
        restoreAfterCapture?.();
      });
      captureBar.append(snapBtn, cancelBtn);
      document.body.append(captureBar);
      snapBtn.focus({ preventScroll: true });
      captureKeyHandler = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          cleanupPickBar();
          restoreAfterCapture?.();
        }
      };
      window.addEventListener('keydown', captureKeyHandler, true);
    }

    // ---------- new report ----------
    function render() {
      stage.replaceChildren();
      const countBadge = listTab.querySelector('.fb-count') as HTMLElement;
      countBadge.hidden = !reports.length;
      countBadge.textContent = String(reports.length);
      subnote.hidden = tab !== 'new' || Boolean(editing) || Boolean(outcome);
      if (tab === 'list') return stage.append(renderList());
      stage.append(outcome ? renderOutcome() : renderForm());
      syncScroll();
    }

    function renderForm() {
      const form = h('form', 'fb-form'); form.noValidate = true;
      const copy = COPY[kind];
      if (editing) {
        form.append(h('div', 'fb-hero', `<h3>Edit your report</h3><p>Changes are saved to your GitHub issue.</p>`));
      }

      if (!editing) {
        const types = h('div', 'fb-types'); types.setAttribute('role', 'radiogroup'); types.setAttribute('aria-label', 'What kind of feedback');
        for (const id of ['bug', 'feature'] as const) {
          const option = h('button', 'fb-type', `<span class="fb-type-icon">${id === 'bug' ? ICON.bug : ICON.idea}</span><span class="fb-type-copy"><b>${COPY[id].title}</b><span>${COPY[id].hint}</span></span>`);
          option.type = 'button'; option.dataset.kind = id; option.setAttribute('role', 'radio'); option.setAttribute('aria-checked', String(id === kind)); option.tabIndex = id === kind ? 0 : -1;
          option.addEventListener('click', () => { saveDraft(); kind = id; render(); });
          types.append(option);
        }
        types.addEventListener('keydown', (event) => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault(); saveDraft(); kind = kind === 'bug' ? 'feature' : 'bug'; render(); (stage.querySelector(`.fb-type[data-kind="${kind}"]`) as HTMLElement | null)?.focus();
        });
        form.append(types);
      }

      const fieldsCard = h('div', 'cs-card fb-fields-card');
      const titleField = h('div', 'fb-field', `<div class="fb-label"><label for="fb-title">Summary</label><em>${LIMITS.title}</em></div>`);
      const title = h('input', 'cs-field fb-input'); title.id = 'fb-title'; title.type = 'text'; title.maxLength = LIMITS.title; title.placeholder = copy.placeholder; title.value = draft[kind].title; title.autocomplete = 'off'; title.spellcheck = true;
      title.setAttribute('aria-required', 'true');
      titleField.append(title);
      const counter = titleField.querySelector('em');
      const count = () => { counter.textContent = `${title.value.length}/${LIMITS.title}`; counter.classList.toggle('is-near', title.value.length > 120); };
      count();

      const areaField = h('div', 'fb-field', `<div class="fb-label"><label for="fb-details">Details</label></div>`);
      const area = h('textarea', 'cs-field fb-area'); area.id = 'fb-details'; area.rows = 6; area.maxLength = LIMITS.description; area.placeholder = copy.area; area.value = draft[kind].description; area.spellcheck = true;
      area.setAttribute('aria-required', 'true');
      areaField.append(area);
      const outline = h('button', 'fb-outline', 'Start from an outline'); outline.type = 'button';
      outline.addEventListener('click', () => { area.value = OUTLINES[kind]; area.focus(); area.setSelectionRange(OUTLINES[kind].indexOf('\n'), OUTLINES[kind].indexOf('\n')); outline.remove(); update(); saveDraft(); });
      if (!area.value.trim() && !editing) areaField.querySelector('.fb-label').append(outline);
      fieldsCard.append(titleField, areaField);
      form.append(fieldsCard);

      let dropzone = null, fileList = null;
      if (!editing) {
        const mediaCard = h('div', 'cs-card fb-media-card');
        const mediaHead = h('div', 'fb-media-head', `<div class="cs-info"><span class="cs-title">Show what’s going on</span><span class="cs-desc">Capture Clanker Controller and annotate directly with arrows, boxes, or text.</span></div>`);
        const capActions = h('div', 'fb-capture-actions');
        const captureNowBtn = h('button', 'cs-btn fb-capture-btn is-featured', `${ICON.capture}<span>Capture view</span>`);
        captureNowBtn.type = 'button';
        captureNowBtn.title = 'Snapshot the current Clanker Controller view and open the markup editor';
        captureNowBtn.addEventListener('click', () => { saveDraft(); void snapAndMarkup({ reopenAfter: false, label: 'clanker-view' }); });

        const pickViewBtn = h('button', 'cs-btn fb-capture-btn', `${ICON.pickView}<span>Pick view…</span>`);
        pickViewBtn.type = 'button';
        pickViewBtn.title = 'Minimize feedback, navigate anywhere in Clanker Controller, then snap and mark up';
        pickViewBtn.addEventListener('click', () => { saveDraft(); startPickViewMode(); });

        const sketchBtn = h('button', 'cs-btn fb-capture-btn', `${ICON.sketch}<span>Sketch</span>`);
        sketchBtn.type = 'button';
        sketchBtn.title = 'Draw a quick diagram or mockup from scratch';
        sketchBtn.addEventListener('click', () => {
          saveDraft();
          const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
          openMarkupForImage({ sketch: true, name: `sketch-${stamp}.png`, items: [], onAttached: () => render() });
        });

        capActions.append(captureNowBtn, pickViewBtn, sketchBtn);
        mediaHead.append(capActions);

        const mediaBody = h('div', 'fb-media-body');
        dropzone = h('button', 'fb-drop', `<span class="fb-drop-icon">${ICON.image}</span><span class="fb-drop-copy"><b>Add screenshots or files</b><span>Drop here, paste, or <span class="fb-browse">browse</span></span></span>`);
        dropzone.type = 'button';
        const picker = h('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true;
        picker.addEventListener('change', () => { void addFiles([...picker.files]); picker.value = ''; });
        dropzone.addEventListener('click', () => picker.click());
        // The whole form takes the drop (and keeps it from the composer's window-wide attach zone behind this popup).
        const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
        const over = (event) => { if (!hasFiles(event)) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; dropzone.classList.add('is-over'); };
        form.addEventListener('dragenter', over);
        form.addEventListener('dragover', over);
        form.addEventListener('dragleave', (event) => { if (!form.contains(event.relatedTarget as Node | null)) dropzone.classList.remove('is-over'); });
        form.addEventListener('drop', (event) => { if (!hasFiles(event)) return; event.preventDefault(); event.stopPropagation(); dropzone.classList.remove('is-over'); void addFiles([...event.dataTransfer.files]); });
        fileList = h('ul', 'fb-files');
        mediaBody.append(dropzone, picker, fileList);
        mediaCard.append(mediaHead, mediaBody);
        form.append(mediaCard);
        form.addEventListener('paste', (event) => {
          const pasted = [...(event.clipboardData?.files || [])];
          if (pasted.length) { event.preventDefault(); void addFiles(pasted); }
        });
      }

      const diag = h('div', 'cs-card fb-diag');
      const diagRow = h('div', 'cs-row', `<div class="cs-info"><span class="cs-title">Include diagnostics</span><span class="cs-desc">Version, editor, OS and the latest errors. No chats, files or keys.</span></div>`);
      const diagSwitch = h('button', 'cs-switch'); diagSwitch.type = 'button'; diagSwitch.setAttribute('role', 'switch'); diagSwitch.setAttribute('aria-checked', 'true'); diagSwitch.setAttribute('aria-label', 'Include diagnostics');
      diagRow.append(diagSwitch);
      const details = h('details', 'fb-diag-details'); details.append(h('summary', '', 'See exactly what is sent'), h('pre', 'fb-pre'));
      details.querySelector('pre').textContent = diagnostics || 'Loading…';
      diagSwitch.addEventListener('click', () => { const on = diagSwitch.getAttribute('aria-checked') !== 'true'; diagSwitch.setAttribute('aria-checked', String(on)); details.hidden = !on; });
      diag.append(diagRow, details);
      if (editing) diag.hidden = true;
      form.append(diag);

      const foot = h('div', 'fb-foot');
      const via = h('p', 'fb-via');
      const actions = h('div', 'fb-actions');
      const browserBtn = h('button', 'cs-btn is-quiet', `${ICON.ext}<span>Open in browser instead</span>`); browserBtn.type = 'button';
      const submit = h('button', 'cs-btn is-primary fb-submit'); submit.type = 'submit';
      actions.append(browserBtn, submit);
      foot.append(via, actions);
      form.append(foot, live);

      const ready = () => title.value.trim().length > 0 && area.value.trim().length >= 10;
      function update() {
        const viaCli = gh.available && !files.length && !editing;
        submit.disabled = busy || !ready();
        submit.innerHTML = busy ? '<span class="fb-spin" aria-hidden="true"></span><span>Sending…</span>' : editing ? `${ICON.check.replace('width="18" height="18"', 'width="14" height="14"')}<span>Save changes</span>` : `${ICON.send}<span>${viaCli ? 'Send to GitHub' : 'Continue on GitHub'}</span>`;
        browserBtn.hidden = !(gh.available && !files.length && !editing);
        browserBtn.disabled = busy || !ready();
        via.innerHTML = editing ? `${ICON.lock}<span>${gh.available ? `Saved as @${esc(gh.login)} through the GitHub CLI.` : 'GitHub opens so you can edit the issue there.'}</span>`
          : !loaded ? `${ICON.lock}<span>Checking your GitHub sign-in…</span>`
          : viaCli ? `${ICON.lock}<span>Posts as <b>@${esc(gh.login)}</b> through the GitHub CLI. You can edit or close it later.</span>`
          : files.length ? `${ICON.lock}<span>Opens GitHub with your text filled in, and your files in a folder to drag into the page.</span>`
          : `${ICON.lock}<span>Opens GitHub in your browser with everything filled in. You sign in there and press <b>Submit</b>.</span>`;
      }
      function renderFiles() {
        if (!fileList) return;
        fileList.replaceChildren(...files.map((file, index) => {
          const item = h('li', 'fb-file');
          const isImage = Boolean(file.preview && String(file.type || '').startsWith('image/'));
          const thumb: HTMLButtonElement | HTMLSpanElement = isImage ? h('button', 'fb-thumb') : h('span', 'fb-thumb');
          if (isImage) {
            (thumb as HTMLButtonElement).type = 'button';
            thumb.style.backgroundImage = `url("${file.preview}")`;
            thumb.setAttribute('aria-label', `Mark up ${file.name}`);
            thumb.title = 'Open in markup editor';
            thumb.addEventListener('click', () => {
              saveDraft();
              openMarkupForImage({
                src: file.originalSrc || file.preview,
                name: file.name,
                items: file.markup?.items || [],
                sketch: Boolean(file.markup?.sketch),
                existingIndex: index,
                onAttached: () => render(),
              });
            });
          } else {
            thumb.innerHTML = ICON.file;
          }
          const copyBox = h('span', 'fb-file-copy');
          const label = h('span', 'fb-file-name'); label.textContent = file.name;
          const meta = h('span', 'fb-file-meta', `<span>${size(file.size)}</span>${file.annotated ? '<span class="fb-file-badge">Annotated</span>' : ''}`);
          copyBox.append(label, meta);

          const btns = h('span', 'fb-file-actions');
          if (isImage && window.attachmentMarkup) {
            const markupBtn = h('button', 'fb-file-btn is-markup', ICON.pencil);
            markupBtn.type = 'button';
            markupBtn.setAttribute('aria-label', `Mark up ${file.name}`);
            markupBtn.title = 'Annotate with markup tool';
            markupBtn.addEventListener('click', () => {
              saveDraft();
              openMarkupForImage({
                src: file.originalSrc || file.preview,
                name: file.name,
                items: file.markup?.items || [],
                sketch: Boolean(file.markup?.sketch),
                existingIndex: index,
                onAttached: () => render(),
              });
            });
            btns.append(markupBtn);
          }
          const remove = h('button', 'fb-file-btn fb-remove', ICON.close);
          remove.type = 'button';
          remove.setAttribute('aria-label', `Remove ${file.name}`);
          remove.title = 'Remove';
          remove.addEventListener('click', () => { files.splice(index, 1); renderFiles(); update(); });
          btns.append(remove);

          item.append(thumb, copyBox, btns);
          return item;
        }));
        fileList.hidden = !files.length;
      }
      async function addFiles(list) {
        let skipped = 0;
        for (const file of list) {
          if (files.length >= LIMITS.files || file.size > LIMITS.fileBytes || !file.size) { skipped++; continue; }
          try {
            const data = await readFile(file);
            const name = file.name || `pasted-${Date.now()}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
            const dataUrl = file.type.startsWith('image/') ? `data:${file.type};base64,${data}` : '';
            files.push({ name, size: file.size, type: file.type, data, preview: dataUrl, originalSrc: dataUrl, markup: null, annotated: false });
          } catch { skipped++; }
        }
        say(skipped ? `${skipped} file${skipped === 1 ? ' was' : 's were'} skipped. Up to ${LIMITS.files} files of 10 MB each.` : '', skipped ? 'error' : '');
        renderFiles(); update();
      }
      function saveDraft() { draft[kind] = { title: title.value, description: area.value }; }

      title.addEventListener('input', () => { count(); update(); saveDraft(); });
      area.addEventListener('input', () => { update(); saveDraft(); if (area.value.trim()) outline.remove(); });
      const send = async (channel) => {
        if (!ready() || busy) return;
        busy = true; update(); say('');
        const report = { type: kind, title: title.value, description: area.value, diagnostics: diagSwitch.getAttribute('aria-checked') === 'true', channel, files: files.map(({ name, data }) => ({ name, data })) };
        vscode.postMessage(editing ? { type: 'feedbackEdit', id: editing.id, report } : { type: 'feedbackSubmit', report });
      };
      form.addEventListener('submit', (event) => { event.preventDefault(); void send('auto'); });
      browserBtn.addEventListener('click', () => void send('browser'));
      form.addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void send('auto'); } });
      if (editing) { title.value = editing.title; area.value = editing.description || ''; kind = editing.type; count(); }
      renderFiles(); update();
      requestAnimationFrame(() => { if (stage.contains(title) && !stage.contains(document.activeElement)) title.focus({ preventScroll: true }); });
      (form as HTMLFormElement & { _diag?: HTMLPreElement | null })._diag = details.querySelector('pre');
      return form;
    }

    // ---------- after sending ----------
    function renderOutcome() {
      const { report, mode, copied, folder, edited } = outcome;
      const liveNum = report?.number;
      const card = h('div', 'fb-done');
      card.append(h('span', 'fb-done-icon', ICON.check));
      const title = h('h3', '', edited ? 'Changes saved' : liveNum ? `Thank you. Report #${report.number} is live` : 'Almost there. Finish on GitHub');
      const lines = [];
      if (edited) lines.push(mode === 'cli' ? 'Your GitHub issue now shows the new text.' : 'GitHub is open on your issue. Use the ⋯ menu there, then Edit.');
      else if (liveNum) lines.push('It’s public on GitHub under your account. You’ll get an email when someone replies.');
      else {
        lines.push('GitHub is open in your browser with your report filled in. Press <b>Submit new issue</b> there.');
        if (folder) lines.push('Your files are in a folder we just opened. Drag them into the GitHub text box.');
        if (copied) lines.push('Your text was long, so the full version is on your clipboard. Paste it over the filled-in text.');
        lines.push('We’ll show it under Your reports once it’s posted.');
      }
      const text = h('div', 'fb-done-copy'); text.append(title, ...lines.map((line) => h('p', '', line)));
      const buttons = h('div', 'fb-actions');
      if (report?.url) { const open = h('button', 'cs-btn is-primary', `${ICON.ext}<span>View on GitHub</span>`); open.type = 'button'; open.addEventListener('click', () => vscode.postMessage({ type: 'feedbackOpen', id: report.id })); buttons.append(open); }
      const more = h('button', 'cs-btn', 'Send another'); more.type = 'button';
      more.addEventListener('click', () => { outcome = null; editing = null; files = []; draft = { bug: { title: '', description: '' }, feature: { title: '', description: '' } }; render(); });
      const mine = h('button', 'cs-btn is-quiet', 'Your reports'); mine.type = 'button'; mine.addEventListener('click', () => setTab('list'));
      buttons.append(more, mine);
      card.append(text, buttons);
      return card;
    }

    // ---------- your reports ----------
    const STATE = { open: ['Open', 'is-open'], closed: ['Closed', 'is-closed'], pending: ['Waiting for GitHub', 'is-wait'], gone: ['Deleted on GitHub', 'is-gone'] };
    function renderList() {
      const wrap = h('div', 'fb-list');
      if (!reports.length) {
        const emptyEl = h('div', 'fb-empty', `<span class="fb-empty-icon">${ICON.list}</span><h3>Nothing sent yet</h3><p>Reports you send from here show up with their GitHub status, so you can follow along.</p>`);
        wrap.append(emptyEl);
        const go = h('button', 'cs-btn is-primary', 'Send your first report'); go.type = 'button'; go.addEventListener('click', () => setTab('new'));
        emptyEl.append(go);
        return wrap;
      }
      wrap.append(h('p', 'fb-list-note', 'GitHub keeps your issues. Edit or close them here, or on GitHub itself. Only repository owners can delete an issue.'));
      for (const report of reports) {
        const [label, tone] = STATE[report.state] || STATE.pending;
        const card = h('article', 'cs-card fb-report');
        const closed = report.state === 'closed' || report.state === 'gone';
        const reason = report.state === 'closed' ? (report.reason === 'not_planned' ? 'Closed' : 'Done') : label;
        const top = h('div', 'fb-report-top', `<span class="fb-kind is-${report.type}">${report.type === 'feature' ? ICON.idea : ICON.bug}</span><div class="fb-report-copy"><b></b><span class="fb-report-meta"></span></div><span class="fb-status ${tone}"></span>`);
        top.querySelector('b').textContent = report.title;
        top.querySelector('.fb-status').textContent = reason;
        const unread = report.lastReplyId > (report.seenReplyId || 0);
        const meta = [report.number ? `#${report.number}` : 'Not linked yet', ago(report.created), unread ? 'New reply' : '', report.comments ? `${report.comments} comment${report.comments === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
        top.querySelector('.fb-report-meta').textContent = meta;
        card.append(top);
        const row = h('div', 'fb-report-actions');
        const action = (text, fn, cls = '') => { const b = h('button', `cs-btn is-small ${cls}`, text); b.type = 'button'; b.addEventListener('click', fn); row.append(b); return b; };
        if (report.url) action('Open', () => vscode.postMessage({ type: 'feedbackOpen', id: report.id }));
        if (report.number && !closed) {
          action('Edit', () => { editing = report; outcome = null; setTab('new'); });
          action('Withdraw', () => { busy = true; say('Closing…'); vscode.postMessage({ type: 'feedbackWithdraw', id: report.id }); }, 'is-quiet');
        }
        if (!report.number) {
          const link = h('form', 'fb-link', `<input class="cs-field" type="text" placeholder="Already posted? Paste the issue link" aria-label="Link to your GitHub issue" autocomplete="off" spellcheck="false"><button class="cs-btn is-small" type="submit">Link</button>`);
          link.addEventListener('submit', (event) => { event.preventDefault(); const value = link.querySelector('input').value.trim(); if (value) vscode.postMessage({ type: 'feedbackLink', id: report.id, url: value }); });
          card.append(link);
        }
        action('Remove from list', () => vscode.postMessage({ type: 'feedbackForget', id: report.id }), 'is-quiet fb-forget');
        card.append(row);
        wrap.append(card);
      }
      wrap.append(live);
      return wrap;
    }

    // ---------- host messages ----------
    return {
      show(next) {
        cleanupPickBar();
        if (next === 'bug' || next === 'feature') kind = next;
        outcome = null; editing = null; setTab(next === 'reports' ? 'list' : 'new');
        vscode.postMessage({ type: 'feedbackInit' });
      },
      captureCurrentView: () => snapAndMarkup({ reopenAfter: false }),
      state(message) {
        gh = message.gh || { available: false }; diagnostics = message.diagnostics || ''; reports = message.reports || reports; loaded = true;
        render();
      },
      inbox(message) {
        if (!Array.isArray(message.reports)) return;
        reports = message.reports;
        if (tab === 'list' && !busy) render();
      },
      done(message) {
        busy = false;
        if (Array.isArray(message.reports)) reports = message.reports;
        if (!message.ok) { render(); say(message.error || 'Something went wrong.', 'error'); return; }
        if (message.op === 'feedbackSubmit' || message.op === 'feedbackEdit') {
          outcome = { report: message.report, mode: message.mode, copied: message.copied, folder: message.folder, edited: message.op === 'feedbackEdit' };
          files = []; draft = { bug: { title: '', description: '' }, feature: { title: '', description: '' } }; editing = null;
          setTab('new');
          return;
        }
        if (message.op === 'feedbackWithdraw') say(message.mode === 'cli' ? 'Closed on GitHub.' : 'GitHub is open on your issue. Use Close there.', 'ok');
        render();
      },
    };
  };
})();
