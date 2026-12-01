/* Image markup editor: draw, highlight, type and erase on a staged image. The marks stay vectors (so the editor can
   reopen them) and are flattened onto a copy at the image's own size. The original image is never changed; the host
   keeps it next to the copy and tells the agents where the marks are (lib/markup.js). */
(() => {
  const COLORS = [['#ff3b30', 'Red'], ['#ffd60a', 'Yellow'], ['#30d158', 'Green'], ['#0a84ff', 'Blue'], ['#ffffff', 'White'], ['#000000', 'Black']];
  const THICKNESS = [['Thin', 0.6], ['Medium', 1], ['Thick', 1.8]];
  const MAX_EXPORT_EDGE = 4000, MAX_HISTORY = 60, MAX_TEXT_LEN = 600, LINE_HEIGHT = 1.25;
  const EXTEND_BG = '#d4d7dc';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const icon = (paths) => `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">${paths}</svg>`;
  const stroke = 'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"';
  const ICONS = {
    pen: icon(`<path d="M10.5 3.5l2 2M3 13l.7-2.8 7-7 2.1 2.1-7 7L3 13z" ${stroke}/>`),
    highlight: icon(`<path d="M6 10.5l4.5-4.5 2 2L8 12.5 5.5 13 6 10.5zM9 7.5l2 2M3 14h5" ${stroke}/>`),
    arrow: icon(`<path d="M3.2 12.8 12.6 3.4M7.2 3.4h5.4v5.4" ${stroke}/>`),
    rect: icon(`<rect x="2.8" y="3.8" width="10.4" height="8.4" rx="1.4" ${stroke}/>`),
    ellipse: icon(`<ellipse cx="8" cy="8" rx="5.4" ry="4.4" ${stroke}/>`),
    text: icon(`<path d="M3.5 4.5v-1h9v1M8 3.5v9M6 12.5h4" ${stroke}/>`),
    erase: icon(`<path d="M9.5 3.5l3 3-5.2 5.5H4.8L3 10.2 9.5 3.5zM7.3 12H13M5.5 7.5l3 3" ${stroke}/>`),
    undo: icon(`<path d="M5.5 4L3 6.5 5.5 9M3.5 6.5h5.8a3.2 3.2 0 010 6.4H7" ${stroke}/>`),
    clear: icon(`<path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8" ${stroke}/>`),
    download: icon(`<path d="M8 2.5v7.25M5.25 7.25 8 10l2.75-2.75M3.25 12.75h9.5" ${stroke}/>`),
  };
  const SHAPE_KINDS = new Set(['arrow', 'rect', 'ellipse']);
  function arrowWings(from, to, size) {
    const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy);
    if (len < 1e-3) return null;
    const head = Math.min(len * 0.45, Math.max(size * 3.6, 12));
    const angle = Math.atan2(dy, dx), spread = 0.49;
    return [
      [to[0] - Math.cos(angle - spread) * head, to[1] - Math.sin(angle - spread) * head],
      [to[0] - Math.cos(angle + spread) * head, to[1] - Math.sin(angle + spread) * head],
    ];
  }
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const svgEl = (tag, attrs) => { const node = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v)); return node; };
  const button = (cls, label, html, text) => {
    const node = el('button', cls, text); node.type = 'button'; node.title = label; node.setAttribute('aria-label', label);
    if (html) node.innerHTML = html;
    return node;
  };
  const FONT = (size) => `600 ${size}px ui-sans-serif, system-ui, "Segoe UI", sans-serif`;
  const luminance = (hex) => (parseInt(hex.slice(1, 3), 16) * 0.299 + parseInt(hex.slice(3, 5), 16) * 0.587 + parseInt(hex.slice(5, 7), 16) * 0.114) / 255;
  const textLines = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const cleanNoteText = (raw) => textLines(raw).map(l => l.replace(/[ \t]+/g, ' ').trimEnd()).join('\n').replace(/^\n+|\n+$/g, '').slice(0, MAX_TEXT_LEN);

  function measureTextBox(ctx, item) {
    const lines = textLines(item.text);
    ctx.save();
    ctx.font = FONT(item.size);
    let width = 0;
    for (const line of lines) width = Math.max(width, ctx.measureText(line).width);
    ctx.restore();
    return { width: Math.max(width, item.size * 0.6), height: lines.length * item.size * LINE_HEIGHT };
  }

  function drawItem(ctx, item) {
    ctx.save();
    if (item.kind === 'text') {
      const lines = textLines(item.text), lh = item.size * LINE_HEIGHT;
      ctx.font = FONT(item.size); ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2, item.size / 5); ctx.strokeStyle = luminance(item.color) > 0.55 ? '#000000' : '#ffffff';
      lines.forEach((line, i) => {
        if (!line) return;
        const y = item.y + i * lh;
        ctx.globalAlpha = 0.9; ctx.strokeText(line, item.x, y);
        ctx.globalAlpha = 1; ctx.fillStyle = item.color; ctx.fillText(line, item.x, y);
      });
    } else if (item.kind === 'arrow') {
      const p = item.points;
      if (p.length >= 2) {
        const [a, b] = [p[0], p.at(-1)];
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        const wings = arrowWings(a, b, item.size);
        if (wings) { ctx.moveTo(wings[0][0], wings[0][1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(wings[1][0], wings[1][1]); }
        ctx.stroke();
      }
    } else if (item.kind === 'rect') {
      const p = item.points;
      if (p.length >= 2) {
        const [a, b] = [p[0], p.at(-1)];
        const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
        if (w > 0.5 || h > 0.5) {
          ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
          ctx.strokeRect(x, y, w, h);
        }
      }
    } else if (item.kind === 'ellipse') {
      const p = item.points;
      if (p.length >= 2) {
        const [a, b] = [p[0], p.at(-1)];
        const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
        if (rx > 0.5 || ry > 0.5) {
          ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
          ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2); ctx.stroke();
        }
      }
    } else {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = ctx.fillStyle = item.color;
      if (item.kind === 'highlight') ctx.globalAlpha = 0.4;
      const p = item.points;
      if (p.length === 1) { ctx.beginPath(); ctx.arc(p[0][0], p[0][1], item.size / 2, 0, Math.PI * 2); ctx.fill(); }
      else {
        ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]);
        for (let i = 1; i < p.length - 1; i++) ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
        ctx.lineTo(p.at(-1)[0], p.at(-1)[1]); ctx.stroke();
      }
    }
    ctx.restore();
  }
  const segmentDistance = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  function hits(ctx, item, point, radius) {
    if (item.kind === 'text') {
      const { width, height } = measureTextBox(ctx, item);
      return point[0] >= item.x - radius && point[0] <= item.x + width + radius && point[1] >= item.y - radius && point[1] <= item.y + height + radius;
    }
    const reach = radius + item.size / 2, p = item.points;
    if (item.kind === 'arrow' && p.length >= 2) {
      const [a, b] = [p[0], p.at(-1)];
      if (segmentDistance(point, a, b) <= reach) return true;
      const wings = arrowWings(a, b, item.size);
      return Boolean(wings && (segmentDistance(point, wings[0], b) <= reach || segmentDistance(point, wings[1], b) <= reach));
    }
    if (item.kind === 'rect' && p.length >= 2) {
      const [a, b] = [p[0], p.at(-1)];
      const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]), x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
      return segmentDistance(point, [x0, y0], [x1, y0]) <= reach || segmentDistance(point, [x1, y0], [x1, y1]) <= reach
        || segmentDistance(point, [x1, y1], [x0, y1]) <= reach || segmentDistance(point, [x0, y1], [x0, y0]) <= reach;
    }
    if (item.kind === 'ellipse' && p.length >= 2) {
      const [a, b] = [p[0], p.at(-1)];
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
      if (rx < 1 || ry < 1) return Math.hypot(point[0] - cx, point[1] - cy) <= reach;
      const dx = point[0] - cx, dy = point[1] - cy;
      const outer = (dx * dx) / ((rx + reach) ** 2) + (dy * dy) / ((ry + reach) ** 2);
      const innerRx = Math.max(0.5, rx - reach), innerRy = Math.max(0.5, ry - reach);
      const inner = (dx * dx) / (innerRx ** 2) + (dy * dy) / (innerRy ** 2);
      return outer <= 1 && (rx <= reach || ry <= reach || inner >= 1);
    }
    if (p.length === 1) return Math.hypot(point[0] - p[0][0], point[1] - p[0][1]) <= reach;
    return p.slice(1).some((q, i) => segmentDistance(point, p[i], q) <= reach);
  }

  function imageNavigation(viewport, surface, { drawing = false, initial, onChange } = {}) {
    const minScale = drawing ? 0.35 : 1;
    let scale = initial?.scale || 1;
    let x = (initial?.x || 0) * surface.offsetWidth * scale;
    let y = (initial?.y || 0) * surface.offsetHeight * scale;
    let drag = null, moved = false;
    const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));
    const control = button('image-zoom-control', 'Zoom in', icon(`<circle cx="6.5" cy="6.5" r="4.3" ${stroke}/><path d="m10 10 3.5 3.5M4.5 6.5h4" ${stroke}/><path class="zoom-plus" d="M6.5 4.5v4" ${stroke}/>`));
    viewport.append(control);
    function paint() {
      const limX = drawing
        ? Math.max(viewport.clientWidth * 0.4, (surface.offsetWidth * scale - viewport.clientWidth) / 2 + viewport.clientWidth * 0.25)
        : Math.max(0, (surface.offsetWidth * scale - viewport.clientWidth) / 2);
      const limY = drawing
        ? Math.max(viewport.clientHeight * 0.4, (surface.offsetHeight * scale - viewport.clientHeight) / 2 + viewport.clientHeight * 0.25)
        : Math.max(0, (surface.offsetHeight * scale - viewport.clientHeight) / 2);
      x = clamp(x, limX);
      y = clamp(y, limY);
      surface.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
      viewport.classList.toggle('is-zoomed', scale > 1.01);
      control.title = Math.abs(scale - 1) > 0.02 ? 'Fit image' : 'Zoom in';
      control.setAttribute('aria-label', control.title);
      onChange?.();
    }
    function zoom(value, clientX, clientY) {
      const r = viewport.getBoundingClientRect();
      const px = clientX == null ? 0 : clientX - r.left - r.width / 2;
      const py = clientY == null ? 0 : clientY - r.top - r.height / 2;
      const next = Math.max(minScale, Math.min(32, value));
      x = px - (px - x) * next / scale;
      y = py - (py - y) * next / scale;
      scale = next;
      paint();
    }
    control.addEventListener('click', () => {
      if (Math.abs(scale - 1) > 0.02) { x = 0; y = 0; scale = 1; paint(); }
      else zoom(2);
    });
    viewport.addEventListener('wheel', event => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      zoom(scale * Math.exp(-event.deltaY * unit * 0.002), event.clientX, event.clientY);
    }, { passive: false });
    viewport.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.target.closest('button,input,textarea')) return;
      moved = false;
      if (!(event.button === 1 || (event.button === 0 && (drawing ? event.altKey : scale > 1)))) return;
      event.preventDefault();
      event.stopPropagation();
      drag = { id: event.pointerId, left: event.clientX, top: event.clientY, x, y };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('is-panning');
    }, true);
    viewport.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.id) return;
      const dx = event.clientX - drag.left, dy = event.clientY - drag.top;
      moved ||= Math.hypot(dx, dy) > 3;
      x = drag.x + dx; y = drag.y + dy;
      paint();
    });
    viewport.addEventListener('lostpointercapture', () => {
      drag = null;
      viewport.classList.remove('is-panning');
    });
    if (!drawing) viewport.addEventListener('click', event => {
      if (!moved && !control.contains(event.target)) zoom(scale > 1 ? 1 : 2, event.clientX, event.clientY);
    });
    const resize = new ResizeObserver(paint);
    resize.observe(viewport);
    resize.observe(surface);
    paint();
    return {
      snapshot: () => ({ scale, x: x / (surface.offsetWidth * scale) || 0, y: y / (surface.offsetHeight * scale) || 0 }),
      get scale() { return scale; },
      dispose: () => resize.disconnect(),
    };
  }

  /**
   * options: { src, name, items, confirmLabel?, onDone({ dataUrl, markup }), onCancel }
   * `items` are the marks from an earlier session (coordinates anchored to the original image's top-left corner).
   * Drawing or typing outside [0..W, 0..H] automatically expands the canvas with a neutral grey background.
   * Done with no marks returns { dataUrl: null } so the caller can put the original back.
   */
  async function open({ src, name = 'image', items = [], initialView, confirmLabel, onDone, onCancel }) {
    const previousFocus = document.activeElement;
    const root = el('div', 'markup-editor'); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', `Mark up ${name}`);
    const bar = el('div', 'markup-bar glass'); bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Markup tools');
    const stageWrap = el('div', 'markup-stage-wrap'), stage = el('div', 'markup-stage'), hint = el('div', 'markup-hint');
    const image = el('img'); image.alt = ''; image.draggable = false;
    const canvas = el('canvas'); canvas.setAttribute('aria-label', 'Drawing area');
    const liveSvg = svgEl('svg', { class: 'markup-live-layer', 'aria-hidden': 'true' });
    stage.append(image, canvas); stageWrap.append(stage, liveSvg); root.append(bar, stageWrap, hint);

    let blobUrl = null, bitmap = null, closed = false;
    try {
      const blob = await (await fetch(src)).blob();
      blobUrl = URL.createObjectURL(blob);
      image.src = blobUrl;
      await image.decode();
      bitmap = image;
    } catch { if (blobUrl) URL.revokeObjectURL(blobUrl); onCancel?.('This image could not be opened for markup.'); return null; }
    const W = image.naturalWidth, H = image.naturalHeight, base = Math.max(2, Math.round(Math.max(W, H) / 220));
    const EXTEND_PAD = Math.round(Math.max(20, Math.min(80, Math.max(W, H) * 0.04)));
    const MAX_EXTEND = Math.round(Math.max(W, H) * 3);
    const ctx = canvas.getContext('2d');

    let marks = items.filter(i => i && (i.kind === 'text' ? i.text : i.points?.length)).map(i => JSON.parse(JSON.stringify(i)));
    const history = []; let saved = JSON.stringify(marks);
    let tool = 'pen', color = COLORS[0][0], thick = 1, discardArmed = 0, active = null, draft = null;
    let ext = { left: 0, top: 0, right: W, bottom: H };

    const isExtended = (b = ext) => b.left < 0 || b.top < 0 || b.right > W || b.bottom > H;
    const clampExt = (b) => ({
      left: Math.max(-MAX_EXTEND, Math.min(0, Math.floor(b.left))),
      top: Math.max(-MAX_EXTEND, Math.min(0, Math.floor(b.top))),
      right: Math.min(W + MAX_EXTEND, Math.max(W, Math.ceil(b.right))),
      bottom: Math.min(H + MAX_EXTEND, Math.max(H, Math.ceil(b.bottom))),
    });
    function includeItemBounds(b, item) {
      if (!item) return;
      if (item.kind === 'text') {
        const { width, height } = measureTextBox(ctx, item);
        const padX = Math.max(EXTEND_PAD, Math.round(item.size * 0.6));
        const padY = Math.max(EXTEND_PAD, Math.round(item.size * 0.5));
        if (item.x < 0) b.left = Math.min(b.left, item.x - padX);
        if (item.y < 0) b.top = Math.min(b.top, item.y - padY);
        if (item.x + width > W) b.right = Math.max(b.right, item.x + width + padX);
        if (item.y + height > H) b.bottom = Math.max(b.bottom, item.y + height + padY);
      } else if (item.points?.length) {
        const half = (item.size || 0) / 2;
        const pts = item.kind === 'arrow' && item.points.length >= 2
          ? [...item.points, ...(arrowWings(item.points[0], item.points.at(-1), item.size) || [])]
          : item.points;
        for (const p of pts) {
          if (p[0] < 0) b.left = Math.min(b.left, p[0] - half - EXTEND_PAD);
          if (p[1] < 0) b.top = Math.min(b.top, p[1] - half - EXTEND_PAD);
          if (p[0] > W) b.right = Math.max(b.right, p[0] + half + EXTEND_PAD);
          if (p[1] > H) b.bottom = Math.max(b.bottom, p[1] + half + EXTEND_PAD);
        }
      }
    }
    function computeBounds(list, extra) {
      const b = { left: 0, top: 0, right: W, bottom: H };
      for (const m of list) includeItemBounds(b, m);
      if (extra) includeItemBounds(b, extra);
      return clampExt(b);
    }
    const itemExceedsBounds = (item, b = ext) => {
      if (!item) return false;
      if (item.kind === 'text') {
        const { width, height } = measureTextBox(ctx, item);
        return item.x < b.left || item.y < b.top || item.x + width > b.right || item.y + height > b.bottom;
      }
      if (!item.points?.length) return false;
      const half = (item.size || 0) / 2;
      return item.points.some(p => p[0] - half < b.left || p[1] - half < b.top || p[0] + half > b.right || p[1] + half > b.bottom);
    };
    function applyBounds(next) {
      const extW = next.right - next.left, extH = next.bottom - next.top;
      const changed = canvas.width !== extW || canvas.height !== extH || !stage.style.aspectRatio || next.left !== ext.left || next.top !== ext.top || next.right !== ext.right || next.bottom !== ext.bottom;
      ext = next;
      if (changed) {
        canvas.width = extW; canvas.height = extH;
        stage.style.aspectRatio = `${extW} / ${extH}`;
        stage.style.setProperty('--ar', String(extW / extH));
        image.style.left = `${(-ext.left / extW) * 100}%`;
        image.style.top = `${(-ext.top / extH) * 100}%`;
        image.style.width = `${(W / extW) * 100}%`;
        image.style.height = `${(H / extH) * 100}%`;
        stage.classList.toggle('is-extended', isExtended(ext));
      }
    }

    function strokePathD(points, map) {
      const pts = points.map(map);
      if (pts.length === 1) return '';
      let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
        d += ` Q ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
      }
      const last = pts.at(-1);
      return `${d} L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
    }
    function draftPreviewItem() {
      if (!draft) return null;
      const text = cleanNoteText(draft.input.value) || ' ';
      return { kind: 'text', color: draft.color, size: draft.size, x: draft.at[0], y: draft.at[1], text };
    }
    function renderLiveOverlay(previewItem, drawLiveStroke) {
      liveSvg.replaceChildren();
      if (!previewItem) return;
      const previewExt = computeBounds(marks, previewItem);
      const grows = previewExt.left < ext.left || previewExt.top < ext.top || previewExt.right > ext.right || previewExt.bottom > ext.bottom;
      if (!grows && !drawLiveStroke) return;
      const cr = canvas.getBoundingClientRect(), wr = stageWrap.getBoundingClientRect();
      if (!cr.width || !cr.height) return;
      const extW = ext.right - ext.left, extH = ext.bottom - ext.top;
      const sx = cr.width / extW, sy = cr.height / extH;
      const mapX = (ix) => cr.left - wr.left + (ix - ext.left) * sx;
      const mapY = (iy) => cr.top - wr.top + (iy - ext.top) * sy;
      if (grows) {
        const px = mapX(previewExt.left), py = mapY(previewExt.top);
        const pw = (previewExt.right - previewExt.left) * sx, ph = (previewExt.bottom - previewExt.top) * sy;
        const rx = cr.left - wr.left, ry = cr.top - wr.top;
        const band = `M ${px} ${py} H ${px + pw} V ${py + ph} H ${px} Z M ${rx} ${ry} H ${rx + cr.width} V ${ry + cr.height} H ${rx} Z`;
        liveSvg.append(
          svgEl('path', { d: band, fill: EXTEND_BG, 'fill-rule': 'evenodd', opacity: 0.94 }),
          svgEl('rect', { x: px, y: py, width: pw, height: ph, fill: 'none', stroke: 'rgba(255,255,255,0.45)', 'stroke-width': 1, 'stroke-dasharray': '5 4' }),
        );
      }
      if (drawLiveStroke && previewItem.points?.length) {
        const strokeW = Math.max(1, previewItem.size * sx);
        const opacity = previewItem.kind === 'highlight' ? 0.4 : 1;
        if (previewItem.kind === 'arrow' && previewItem.points.length >= 2) {
          const [a, b] = [previewItem.points[0], previewItem.points.at(-1)];
          const [ax, ay, bx, by] = [mapX(a[0]), mapY(a[1]), mapX(b[0]), mapY(b[1])];
          const wings = arrowWings(a, b, previewItem.size);
          let d = `M ${ax.toFixed(1)} ${ay.toFixed(1)} L ${bx.toFixed(1)} ${by.toFixed(1)}`;
          if (wings) {
            d += ` M ${mapX(wings[0][0]).toFixed(1)} ${mapY(wings[0][1]).toFixed(1)} L ${bx.toFixed(1)} ${by.toFixed(1)} L ${mapX(wings[1][0]).toFixed(1)} ${mapY(wings[1][1]).toFixed(1)}`;
          }
          liveSvg.append(svgEl('path', { d, fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        } else if (previewItem.kind === 'rect' && previewItem.points.length >= 2) {
          const [a, b] = [previewItem.points[0], previewItem.points.at(-1)];
          const x = Math.min(mapX(a[0]), mapX(b[0])), y = Math.min(mapY(a[1]), mapY(b[1]));
          const w = Math.abs(mapX(b[0]) - mapX(a[0])), h = Math.abs(mapY(b[1]) - mapY(a[1]));
          liveSvg.append(svgEl('rect', { x, y, width: w, height: h, fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linejoin': 'round' }));
        } else if (previewItem.kind === 'ellipse' && previewItem.points.length >= 2) {
          const [a, b] = [previewItem.points[0], previewItem.points.at(-1)];
          const cx = (mapX(a[0]) + mapX(b[0])) / 2, cy = (mapY(a[1]) + mapY(b[1])) / 2;
          const rx = Math.abs(mapX(b[0]) - mapX(a[0])) / 2, ry = Math.abs(mapY(b[1]) - mapY(a[1])) / 2;
          liveSvg.append(svgEl('ellipse', { cx, cy, rx: Math.max(0.5, rx), ry: Math.max(0.5, ry), fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW }));
        } else if (previewItem.points.length === 1) {
          const [cx, cy] = [mapX(previewItem.points[0][0]), mapY(previewItem.points[0][1])];
          liveSvg.append(svgEl('circle', { cx, cy, r: strokeW / 2, fill: previewItem.color, opacity }));
        } else {
          liveSvg.append(svgEl('path', {
            d: strokePathD(previewItem.points, p => [mapX(p[0]), mapY(p[1])]),
            fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW,
            'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity,
          }));
        }
      }
    }

    const redraw = () => {
      const extW = ext.right - ext.left, extH = ext.bottom - ext.top;
      ctx.clearRect(0, 0, extW, extH);
      if (isExtended(ext)) {
        // Fill only the newly extended area outside [0..W, 0..H] so transparent originals keep their checkerboard.
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, extW, extH);
        ctx.rect(-ext.left, -ext.top, W, H);
        ctx.clip('evenodd');
        ctx.fillStyle = EXTEND_BG;
        ctx.fillRect(0, 0, extW, extH);
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
        ctx.lineWidth = Math.max(1, Math.round(Math.max(extW, extH) / 700));
        ctx.strokeRect(-ext.left + 0.5, -ext.top + 0.5, W - 1, H - 1);
        ctx.restore();
      }
      const activeOverflow = Boolean(active && !active.erasing && itemExceedsBounds(active, ext));
      ctx.save();
      ctx.translate(-ext.left, -ext.top);
      for (const m of marks) drawItem(ctx, m);
      if (active && !active.erasing && !activeOverflow) drawItem(ctx, active);
      ctx.restore();
      if (activeOverflow) renderLiveOverlay(active, true);
      else if (draft) renderLiveOverlay(draftPreviewItem(), false);
      else liveSvg.replaceChildren();
    };
    const refreshBoundsAndRedraw = () => { applyBounds(computeBounds(marks)); redraw(); };
    let frame = 0; const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; redraw(); }); };
    const remember = () => { history.push(JSON.stringify(marks)); if (history.length > MAX_HISTORY) history.shift(); sync(); };

    // ---------- toolbar ----------
    const toolButtons = {};
    const group = (label) => { const g = el('div', 'markup-group'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label); return g; };
    const tools = group('Tool');
    for (const [id, label] of [['pen', 'Pen'], ['highlight', 'Highlighter'], ['arrow', 'Arrow'], ['rect', 'Rectangle'], ['ellipse', 'Circle / Oval'], ['text', 'Type text'], ['erase', 'Eraser']]) {
      const b = button('markup-tool', label, ICONS[id]); b.dataset.tool = id; toolButtons[id] = b;
      b.addEventListener('click', () => { commitText(); tool = id; sync(); }); tools.append(b);
    }
    const colors = group('Colour'), swatches = [];
    for (const [hex, label] of COLORS) {
      const b = button('markup-swatch', label); b.style.setProperty('--swatch', hex); b.dataset.color = hex;
      b.addEventListener('pointerdown', (e) => { if (draft) e.preventDefault(); });
      b.addEventListener('click', () => {
        color = hex; if (tool === 'erase') tool = 'pen';
        if (draft) { draft.color = hex; draft.input.style.color = hex; draft.input.style.textShadow = textShadowFor(hex); }
        sync();
      }); swatches.push(b); colors.append(b);
    }
    const sizes = group('Thickness'), sizeButtons = [];
    for (const [label, value] of THICKNESS) {
      const b = button('markup-size', label); b.dataset.size = String(value); b.style.setProperty('--dot', `${4 + value * 4}px`);
      b.addEventListener('click', () => { thick = value; sync(); }); sizeButtons.push(b); sizes.append(b);
    }
    const history2 = group('History');
    const undo = button('markup-act', 'Undo (Ctrl+Z)', ICONS.undo), clear = button('markup-act', 'Remove all marks', ICONS.clear);
    history2.append(undo, clear);
    const finish = group('Finish');
    const download = button('markup-act markup-download', 'Download image', ICONS.download);
    const cancel = button('markup-cancel', 'Discard markup', '', 'Cancel');
    const done = button('markup-done', confirmLabel || 'Save markup', '', confirmLabel || 'Done');
    finish.append(download, cancel, done);
    bar.append(tools, colors, sizes, history2, finish);

    function sync() {
      for (const [id, b] of Object.entries(toolButtons)) b.setAttribute('aria-pressed', String(id === tool));
      swatches.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.color === color)));
      sizeButtons.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.size) === thick)));
      undo.disabled = !history.length; clear.disabled = !marks.length;
      canvas.dataset.tool = tool;
      stageWrap.dataset.tool = tool;
      hint.textContent = discardArmed ? 'Press Esc again to discard your marks.' : tool === 'text' ? 'Click anywhere (even outside the image) to add notes. Enter saves, Shift+Enter adds a line.' : tool === 'erase' ? 'Drag over a mark to remove it.'
        : tool === 'arrow' ? 'Drag to draw an arrow (even outside the image). Hold Shift to snap to 45°.'
        : tool === 'rect' ? 'Drag to draw a rectangle. Hold Shift for a square.'
        : tool === 'ellipse' ? 'Drag to draw an oval. Hold Shift for a circle.'
        : `${marks.length ? `${marks.length} ${marks.length === 1 ? 'mark' : 'marks'}. ` : ''}Draw outside the image to expand the canvas. Hold Shift for a straight line, Shift+Ctrl for 45°. Scroll to zoom, Alt-drag to pan.`;
    }
    undo.addEventListener('click', () => { commitText(); const previous = history.pop(); if (previous) { marks = JSON.parse(previous); refreshBoundsAndRedraw(); } sync(); });
    clear.addEventListener('click', () => { commitText(); if (!marks.length) return; remember(); marks = []; refreshBoundsAndRedraw(); sync(); });

    // ---------- pointer ----------
    const pointOf = (event) => {
      const r = canvas.getBoundingClientRect();
      const extW = ext.right - ext.left, extH = ext.bottom - ext.top;
      return [ext.left + (event.clientX - r.left) * extW / r.width, ext.top + (event.clientY - r.top) * extH / r.height];
    };
    const textShadowFor = (hex) => {
      const halo = luminance(hex) > 0.55 ? '#000' : '#fff';
      return `0 0 2px ${halo}, 0 0 4px ${halo}`;
    };
    function positionDraft() {
      if (!draft) return;
      const cr = canvas.getBoundingClientRect(), wr = stageWrap.getBoundingClientRect();
      const extW = ext.right - ext.left, extH = ext.bottom - ext.top;
      const scale = cr.width / extW;
      const left = cr.left - wr.left + (draft.at[0] - ext.left) * scale;
      const top = cr.top - wr.top + (draft.at[1] - ext.top) * (cr.height / extH);
      const maxW = Math.max(120, wr.width - Math.max(8, left) - 12);
      Object.assign(draft.input.style, {
        left: `${left}px`, top: `${top}px`,
        fontSize: `${draft.size * scale}px`,
        maxWidth: `${maxW}px`,
      });
      autoSizeDraft(draft.input);
      renderLiveOverlay(draftPreviewItem(), false);
    }
    function autoSizeDraft(input) {
      const lines = textLines(input.value || '');
      const longest = Math.max(8, ...lines.map(l => l.length + 1));
      input.style.width = `${Math.min(longest, 54)}ch`;
      input.style.height = 'auto';
      input.style.height = `${Math.max(input.scrollHeight, 24)}px`;
    }
    function commitText() {
      if (!draft) return;
      const { input, at, size, color: hex } = draft; draft = null;
      const text = cleanNoteText(input.value); input.remove();
      if (text) { remember(); marks.push({ kind: 'text', color: hex, size, x: Math.round(at[0] * 10) / 10, y: Math.round(at[1] * 10) / 10, text }); refreshBoundsAndRedraw(); sync(); }
      else { liveSvg.replaceChildren(); }
    }
    function startText(point) {
      const size = Math.max(12, Math.round(Math.max(W, H) / 30 * thick / Math.max(0.5, navigation.scale)));
      const input = el('textarea', 'markup-text');
      input.rows = 1; input.maxLength = MAX_TEXT_LEN; input.spellcheck = true;
      input.placeholder = 'Write note…';
      input.setAttribute('aria-label', 'Note on the canvas');
      input.style.color = color;
      input.style.textShadow = textShadowFor(color);
      stageWrap.append(input);
      draft = { input, at: point, size, color };
      positionDraft();
      input.addEventListener('input', () => { autoSizeDraft(input); renderLiveOverlay(draftPreviewItem(), false); });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); }
        if (e.key === 'Escape') { e.preventDefault(); draft = null; input.remove(); liveSvg.replaceChildren(); }
      });
      input.addEventListener('blur', () => { if (draft?.input === input) commitText(); });
      setTimeout(() => input.focus(), 0);
    }
    function erase(point) {
      const radius = base * 2.5 / Math.max(0.5, navigation.scale), left = marks.filter(m => !hits(ctx, m, point, radius));
      if (left.length === marks.length) return;
      if (!active.remembered) { remember(); active.remembered = true; } // one undo step per drag
      marks = left; refreshBoundsAndRedraw(); sync();
    }
    stageWrap.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || event.altKey || event.target.closest('button,input,textarea')) return;
      event.preventDefault(); discardArmed = 0;
      const point = pointOf(event);
      if (tool === 'text') { commitText(); startText(point); return; }
      stageWrap.setPointerCapture(event.pointerId);
      commitText();
      if (tool === 'erase') { active = { erasing: true, kind: 'erase', remembered: false }; erase(point); return; }
      active = { kind: tool, color, size: Math.max(1, Math.round(base * thick / Math.max(0.5, navigation.scale) * (tool === 'highlight' ? 5 : 1))), points: [point], free: [point], to: point };
      schedule();
    });
    // Shift draws a straight line from where the stroke began; Shift+Ctrl also locks it to 45° steps.
    const straighten = (from, to, lock) => {
      if (!lock) return to;
      const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy), step = Math.PI / 4, angle = Math.round(Math.atan2(dy, dx) / step) * step;
      return [from[0] + Math.cos(angle) * len, from[1] + Math.sin(angle) * len];
    };
    const constrainBox = (from, to, lock) => {
      if (!lock) return to;
      const dx = to[0] - from[0], dy = to[1] - from[1], side = Math.max(Math.abs(dx), Math.abs(dy));
      return [from[0] + (dx < 0 ? -side : side), from[1] + (dy < 0 ? -side : side)];
    };
    const shape = (event) => {
      if (!active || active.erasing || !active.free) return;
      if (active.kind === 'arrow') {
        active.points = [active.free[0], straighten(active.free[0], active.to, event.shiftKey)];
      } else if (active.kind === 'rect' || active.kind === 'ellipse') {
        active.points = [active.free[0], constrainBox(active.free[0], active.to, event.shiftKey)];
      } else {
        active.points = event.shiftKey && active.free.length ? [active.free[0], straighten(active.free[0], active.to, event.ctrlKey || event.metaKey)] : active.free;
      }
      schedule();
    };
    stageWrap.addEventListener('pointermove', (event) => {
      if (!active) return;
      const point = pointOf(event);
      if (active.erasing) return erase(point);
      active.to = point;
      if (!SHAPE_KINDS.has(active.kind)) {
        const last = active.free.at(-1);
        if (Math.hypot(point[0] - last[0], point[1] - last[1]) >= Math.max(0.5, base / (3 * Math.max(0.5, navigation.scale)))) active.free.push(point);
      }
      shape(event);
    });
    const onModifier = (event) => { if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Meta') shape(event); };
    document.addEventListener('keydown', onModifier); document.addEventListener('keyup', onModifier);
    const lift = (event) => {
      if (!active) return;
      if (!active.erasing) {
        shape(event);
        const { free, to, ...mark } = active;
        const tooTiny = SHAPE_KINDS.has(active.kind) && (active.points.length < 2 || Math.hypot(active.points[1][0] - active.points[0][0], active.points[1][1] - active.points[0][1]) < 2);
        if (!tooTiny) {
          remember(); marks.push({ ...mark, points: active.points.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]) });
        }
      }
      active = null; refreshBoundsAndRedraw(); sync();
    };
    stageWrap.addEventListener('pointerup', lift); stageWrap.addEventListener('pointercancel', lift);

    // ---------- finish ----------
    function exportPng() {
      commitText();
      const b = computeBounds(marks);
      const extW = b.right - b.left, extH = b.bottom - b.top;
      const k = Math.min(1, MAX_EXPORT_EDGE / Math.max(extW, extH)), out = document.createElement('canvas');
      out.width = Math.round(extW * k); out.height = Math.round(extH * k);
      const c = out.getContext('2d'); c.imageSmoothingQuality = 'high';
      const imgX = Math.round(-b.left * k), imgY = Math.round(-b.top * k), imgW = Math.round(W * k), imgH = Math.round(H * k);
      if (isExtended(b)) {
        c.fillStyle = EXTEND_BG;
        c.fillRect(0, 0, out.width, out.height);
        c.clearRect(imgX, imgY, imgW, imgH);
      }
      c.drawImage(bitmap, imgX, imgY, imgW, imgH);
      c.save();
      c.scale(k, k);
      c.translate(-b.left, -b.top);
      for (const m of marks) drawItem(c, m);
      c.restore();
      return out.toDataURL('image/png');
    }
    const close = () => {
      if (closed) return; closed = true; navigation.dispose(); cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey, true); document.removeEventListener('keydown', onModifier); document.removeEventListener('keyup', onModifier); bitmap.close?.(); if (blobUrl) URL.revokeObjectURL(blobUrl);
      root.classList.remove('is-open'); setTimeout(() => root.remove(), 220); previousFocus?.focus?.({ preventScroll: true });
    };
    const leave = () => { commitText(); close(); onCancel?.(); };
    download.addEventListener('click', () => {
      const dataUrl = exportPng();
      const stem = String(name || 'image').replace(/\s*\([^)]*\)\s*$/, '').replace(/\.[^./\\]+$/, '').trim() || 'image';
      const fileName = `${stem}.png`;
      const ev = new CustomEvent('attachment-markup-download', { detail: { dataUrl, name: fileName }, cancelable: true });
      if (window.dispatchEvent(ev)) {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = fileName;
        a.click();
      }
    });
    cancel.addEventListener('click', () => leave());
    done.addEventListener('click', () => {
      commitText();
      const b = computeBounds(marks);
      const markup = { width: W, height: H, ...(isExtended(b) ? { canvas: b } : {}), items: marks };
      const dataUrl = marks.length ? exportPng() : null;
      close(); onDone?.({ dataUrl, markup });
    });
    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (draft) { draft.input.remove(); draft = null; liveSvg.replaceChildren(); return; }
        if (JSON.stringify(marks) !== saved && !discardArmed) { discardArmed = 1; sync(); setTimeout(() => { discardArmed = 0; if (!closed) sync(); }, 3000); return; }
        leave();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !draft) { event.preventDefault(); undo.click(); }
      else if (event.key === 'Tab') {
        const list = [...root.querySelectorAll('button:not(:disabled)')], firstButton = list[0], last = list.at(-1);
        if (event.shiftKey && document.activeElement === firstButton) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); firstButton.focus(); }
      }
    }
    document.addEventListener('keydown', onKey, true);
    applyBounds(computeBounds(marks));
    document.body.appendChild(root);
    const navigation = imageNavigation(stageWrap, stage, { drawing: true, initial: initialView, onChange: () => { if (draft) positionDraft(); else if (active && !active.erasing) schedule(); } });
    redraw(); sync();
    requestAnimationFrame(() => { if (!closed) { root.classList.add('is-open'); toolButtons.pen.focus({ preventScroll: true }); } });
    return { close };
  }

  window.attachmentMarkup = { open, drawItem, imageNavigation };
})();
