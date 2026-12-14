/* Image markup editor: draw, highlight, type and erase on a staged image. The marks stay vectors (so the editor can
   reopen them) and are flattened onto a copy at the image's own size. The original image is never changed; the host
   keeps it next to the copy and tells the agents where the marks are (lib/markup.js). */
(() => {
  const COLORS: ReadonlyArray<readonly [string, string]> = [['#ff3b30', 'Red'], ['#ffd60a', 'Yellow'], ['#30d158', 'Green'], ['#0a84ff', 'Blue'], ['#ffffff', 'White'], ['#000000', 'Black']];
  const WHEEL_PRESETS: ReadonlyArray<readonly [string, string]> = [['#ff6b6b', 'Coral'], ['#ff9f0a', 'Amber'], ['#2dd4bf', 'Mint'], ['#38bdf8', 'Sky'], ['#818cf8', 'Indigo'], ['#f472b6', 'Rose']];
  const THICKNESS: ReadonlyArray<readonly [string, number]> = [['Thin', 0.6], ['Medium', 1], ['Thick', 1.8]];
  const STROKE_STYLES: ReadonlyArray<readonly [string, string]> = [['solid', 'Solid line'], ['dashed', 'Dashed line'], ['dotted', 'Dotted line']];
  const dashPattern = (style, size) => {
    const s = Math.max(1, Number(size) || 4);
    if (style === 'dashed') return [s * 2.8, s * 2.4];
    if (style === 'dotted') return [0.01, s * 2.15];
    return [];
  };
  const MAX_EXPORT_EDGE = 4000, MAX_HISTORY = 60, MAX_TEXT_LEN = 600, LINE_HEIGHT = 1.25;
  const EXTEND_BG = '#d4d7dc';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const icon = (paths) => `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">${paths}</svg>`;
  const stroke = 'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"';
  const hexToRgb = (hex: string): [number, number, number] | null => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    let s = m[1];
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  };
  const normalizeHex = (hex) => {
    const rgb = hexToRgb(hex);
    if (!rgb) return null;
    return `#${rgb.map(n => n.toString(16).padStart(2, '0')).join('')}`;
  };
  const rgbToHex = (r, g, b) => `#${[r, g, b].map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')}`;
  const rgbToHsv = (r, g, b) => {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
    }
    return { h, s: max ? d / max : 0, v: max };
  };
  const hsvToHex = (h, s, v) => {
    const hh = ((h % 360) + 360) % 360;
    const c = v * s, x = c * (1 - Math.abs((hh / 60) % 2 - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (hh < 60) [r, g, b] = [c, x, 0];
    else if (hh < 120) [r, g, b] = [x, c, 0];
    else if (hh < 180) [r, g, b] = [0, c, x];
    else if (hh < 240) [r, g, b] = [0, x, c];
    else if (hh < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
  };
  const ICONS = {
    pen: icon(`<path d="M10.5 3.5l2 2M3 13l.7-2.8 7-7 2.1 2.1-7 7L3 13z" ${stroke}/>`),
    line: icon(`<path d="M3.2 12.8 12.8 3.2" ${stroke}/>`),
    highlight: icon(`<path d="M2.5 13.6h11" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" opacity="0.35"/><path d="M4.2 7.7 2.5 11.4h2.6l2.1-.7" fill="currentColor" fill-opacity="0.24" ${stroke}/><path d="M10 1.9 13 4.9 7.2 10.7 4.2 7.7z" ${stroke}/>`),
    arrow: icon(`<path d="M3.2 12.8 12.6 3.4M7.2 3.4h5.4v5.4" ${stroke}/>`),
    rect: icon(`<rect x="3.2" y="3.2" width="9.6" height="9.6" rx="1.6" ${stroke}/>`),
    ellipse: icon(`<circle cx="8" cy="8" r="4.9" ${stroke}/>`),
    text: icon(`<path d="M3.5 4.5v-1h9v1M8 3.5v9M6 12.5h4" ${stroke}/>`),
    erase: icon(`<path d="M9.5 3.5l3 3-5.2 5.5H4.8L3 10.2 9.5 3.5zM7.3 12H13M5.5 7.5l3 3" ${stroke}/>`),
    solid: icon(`<path d="M2.5 8h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`),
    dashed: icon(`<path d="M2.4 8h2.6M6.8 8h2.4M11 8h2.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`),
    dotted: icon(`<circle cx="3.1" cy="8" r="1.15" fill="currentColor"/><circle cx="6.35" cy="8" r="1.15" fill="currentColor"/><circle cx="9.65" cy="8" r="1.15" fill="currentColor"/><circle cx="12.9" cy="8" r="1.15" fill="currentColor"/>`),
    undo: icon(`<path d="M5.5 4L3 6.5 5.5 9M3.5 6.5h5.8a3.2 3.2 0 010 6.4H7" ${stroke}/>`),
    redo: icon(`<path d="M10.5 4L13 6.5 10.5 9M12.5 6.5H6.7a3.2 3.2 0 000 6.4H9" ${stroke}/>`),
    clear: icon(`<path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8" ${stroke}/>`),
    download: icon(`<path d="M8 2.5v7.25M5.25 7.25 8 10l2.75-2.75M3.25 12.75h9.5" ${stroke}/>`),
  };
  const SHAPE_KINDS = new Set(['rect', 'ellipse', 'line']);
  function pathLength(points) {
    let total = 0;
    for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    return total;
  }
  function simplifyRdp(points, eps) {
    if (points.length <= 2) return points;
    const [a, b] = [points[0], points[points.length - 1]];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    let maxD = -1, idx = 0;
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i];
      const d = len > 1e-6 ? Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps) {
      const left = simplifyRdp(points.slice(0, idx + 1), eps);
      const right = simplifyRdp(points.slice(idx), eps);
      return [...left.slice(0, -1), ...right];
    }
    return [a, b];
  }
  // Smooth a freehand arrow path into a clean rounded curve (light RDP de-jitter + 2 Chaikin passes, preserving exact start/tip).
  function smoothArrowPoints(raw, size) {
    if (!raw || raw.length <= 2) return raw ? raw.slice() : [];
    const eps = Math.max(2.6, (size || 4) * 0.72);
    let pts = simplifyRdp(raw, eps);
    if (pts.length <= 2) return pts;
    for (let pass = 0; pass < 2; pass++) {
      const next = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
        if (i > 0) next.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25]);
        if (i < pts.length - 2) next.push([ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }
    return pts;
  }
  function arrowAnchor(points, size) {
    if (!points || points.length < 2) return null;
    if (points.length === 2) return points[0];
    const tip = points[points.length - 1];
    const lookback = Math.max((size || 4) * 4.5, 16);
    let acc = 0;
    for (let i = points.length - 1; i > 0; i--) {
      const cur = points[i], prev = points[i - 1];
      const seg = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
      if (acc + seg >= lookback && seg > 1e-6) {
        const t = (lookback - acc) / seg;
        return [cur[0] + (prev[0] - cur[0]) * t, cur[1] + (prev[1] - cur[1]) * t];
      }
      acc += seg;
    }
    return points[0];
  }
  function arrowWings(points, size) {
    if (!points || points.length < 2) return null;
    const to = points[points.length - 1];
    const from = arrowAnchor(points, size);
    if (!from) return null;
    const dx = to[0] - from[0], dy = to[1] - from[1], dirLen = Math.hypot(dx, dy);
    const totalLen = pathLength(points);
    if (dirLen < 1e-3 || totalLen < 1e-3) return null;
    const head = Math.min(totalLen * 0.42, Math.max(size * 3.8, 13));
    const angle = Math.atan2(dy, dx), spread = 0.50;
    return [
      [to[0] - Math.cos(angle - spread) * head, to[1] - Math.sin(angle - spread) * head],
      [to[0] - Math.cos(angle + spread) * head, to[1] - Math.sin(angle + spread) * head],
    ];
  }
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string | null): HTMLElementTagNameMap[K] => { const node = document.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; };
  const svgEl = (tag: string, attrs: Record<string, string | number>) => { const node = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v)); return node; };
  const button = (cls: string, label: string, html?: string, text?: string): HTMLButtonElement => {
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
        const b = p.at(-1);
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
        ctx.setLineDash(dashPattern(item.dash, item.size));
        ctx.beginPath();
        ctx.moveTo(p[0][0], p[0][1]);
        if (p.length === 2) {
          ctx.lineTo(b[0], b[1]);
        } else {
          for (let i = 1; i < p.length - 1; i++) {
            ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
          }
          ctx.lineTo(b[0], b[1]);
        }
        ctx.stroke();
        // Keep the arrowhead crisp and solid even when the shaft is dashed or dotted.
        const wings = arrowWings(p, item.size);
        if (wings) {
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(wings[0][0], wings[0][1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(wings[1][0], wings[1][1]);
          ctx.stroke();
        }
      }
    } else if (item.kind === 'line') {
      const p = item.points;
      if (p.length >= 2) {
        const [a, b] = [p[0], p.at(-1)];
        ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
        ctx.setLineDash(dashPattern(item.dash, item.size));
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      }
    } else if (item.kind === 'rect') {
      const p = item.points;
      if (p.length >= 2) {
        const [a, b] = [p[0], p.at(-1)];
        const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
        if (w > 0.5 || h > 0.5) {
          ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
          ctx.setLineDash(dashPattern(item.dash, item.size));
          ctx.strokeRect(x, y, w, h);
        }
      }
    } else if (item.kind === 'ellipse') {
      const p = item.points;
      if (p.length >= 2) {
        const [a, b] = [p[0], p.at(-1)];
        const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2;
        if (rx > 0.5 || ry > 0.5) {
          ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = item.color;
          ctx.setLineDash(dashPattern(item.dash, item.size));
          ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2); ctx.stroke();
        }
      }
    } else {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = item.size; ctx.strokeStyle = ctx.fillStyle = item.color;
      if (item.kind === 'highlight') ctx.globalAlpha = 0.4;
      ctx.setLineDash(dashPattern(item.dash, item.size));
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
      if (p.slice(1).some((q, i) => segmentDistance(point, p[i], q) <= reach)) return true;
      const b = p.at(-1), wings = arrowWings(p, item.size);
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

  // The HSV colour wheel popover: a hue/saturation disc, a brightness slider, a hex field and presets. The markup editor
  // and the image preview's fill and background controls share it. onPick fires for the user's own picks only.
  interface ColorWheelOptions {
    color?: string;
    presets?: ReadonlyArray<readonly [string, string]>;
    above?: HTMLElement | null;
    holdFocus?: () => boolean;
    ignoreOutside?: (target: EventTarget | null) => boolean;
    onPick?: (hex: string) => void;
    onToggle?: (open: boolean) => void;
    onDismiss?: (event: PointerEvent) => void;
  }

  interface ImageNavigationOptions {
    drawing?: boolean;
    initial?: { scale?: number; x?: number; y?: number } | null;
    onChange?: () => void;
  }

  function colorWheel(host: HTMLElement, { color = '#000000', presets = WHEEL_PRESETS, above, holdFocus, ignoreOutside, onPick, onToggle, onDismiss }: ColorWheelOptions = {}) {
    let current = normalizeHex(color) || '#000000';
    let hsv = rgbToHsv(...(hexToRgb(current) || [0, 0, 0] as [number, number, number]));
    if (hsv.v === 0) hsv = { h: 210, s: 0.9, v: 0 };
    let isOpen = false, anchor = null, disposed = false;
    const pop = el('div', 'markup-wheel-pop glass');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Color wheel');
    pop.hidden = true;
    const disc = el('div', 'markup-wheel-disc');
    disc.setAttribute('role', 'application');
    disc.setAttribute('aria-label', 'Hue and saturation wheel');
    const dim = el('div', 'markup-wheel-dim');
    const thumb = el('div', 'markup-wheel-thumb');
    disc.append(dim, thumb);
    const valWrap = el('div', 'markup-wheel-val');
    valWrap.setAttribute('role', 'slider');
    valWrap.setAttribute('tabindex', '0');
    valWrap.setAttribute('aria-label', 'Brightness');
    valWrap.setAttribute('aria-valuemin', '0');
    valWrap.setAttribute('aria-valuemax', '100');
    const valTrack = el('div', 'markup-wheel-val-track');
    const valThumb = el('div', 'markup-wheel-val-thumb');
    valWrap.append(valTrack, valThumb);
    const foot = el('div', 'markup-wheel-foot');
    const preview = el('div', 'markup-wheel-preview');
    const hex = el('input', 'markup-wheel-hex');
    hex.type = 'text';
    hex.maxLength = 7;
    hex.spellcheck = false;
    hex.autocomplete = 'off';
    hex.setAttribute('aria-label', 'Hex color');
    foot.append(preview, hex);
    const presetRow = el('div', 'markup-wheel-presets');
    const presetButtons = presets.map(([value, label]) => {
      const b = button('markup-wheel-preset', label);
      b.style.setProperty('--swatch', value);
      b.dataset.color = value;
      if (luminance(value) > 0.85) b.classList.add('is-light');
      b.addEventListener('pointerdown', (e) => { if (holdFocus?.()) e.preventDefault(); });
      b.addEventListener('click', () => pick(value, { fromHex: true }));
      presetRow.append(b);
      return b;
    });
    pop.append(disc, valWrap, foot, presetRow);
    host.append(pop);

    function hsvFrom(value: string) {
      const parsed = rgbToHsv(...(hexToRgb(value) || [0, 0, 0] as [number, number, number]));
      return { h: parsed.s > 0.001 && parsed.v > 0.001 ? parsed.h : hsv.h, s: parsed.v > 0.001 ? parsed.s : hsv.s, v: parsed.v };
    }
    function paint(fromHexInput = false) {
      const rad = (hsv.h * Math.PI) / 180;
      thumb.style.left = `${50 + Math.cos(rad) * hsv.s * 50}%`;
      thumb.style.top = `${50 + Math.sin(rad) * hsv.s * 50}%`;
      thumb.style.background = current;
      // Keep the spectrum disc readable at low brightness so picking a new hue stays intuitive.
      dim.style.opacity = String(((1 - hsv.v) * 0.62).toFixed(3));
      valTrack.style.background = `linear-gradient(90deg, #000000 0%, ${hsvToHex(hsv.h, hsv.s, 1)} 100%)`;
      valThumb.style.left = `${(hsv.v * 100).toFixed(2)}%`;
      valThumb.style.background = current;
      valWrap.setAttribute('aria-valuenow', String(Math.round(hsv.v * 100)));
      preview.style.background = current;
      if (!fromHexInput && document.activeElement !== hex) hex.value = current.toUpperCase();
      presetButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.color === current)));
    }
    // fromHex: the value arrived as hex (the field or a preset), so the disc position is derived from it.
    function pick(value, { fromHex = false, fromHexInput = false } = {}) {
      const clean = normalizeHex(value);
      if (!clean) return;
      if (fromHex) hsv = hsvFrom(clean);
      current = clean;
      paint(fromHexInput);
      onPick?.(current);
    }
    function position() {
      if (!isOpen || !anchor) return;
      const a = anchor.getBoundingClientRect(), b = (above || anchor).getBoundingClientRect(), r = host.getBoundingClientRect();
      const w = pop.offsetWidth || 216, h = pop.offsetHeight || 284, pad = 12;
      const left = Math.max(pad, Math.min(r.width - w - pad, a.left + a.width / 2 - w / 2 - r.left));
      let top = Math.min(a.top, b.top) - r.top - h - 12;
      if (top < pad) top = Math.min(r.height - h - pad, Math.max(a.bottom, b.bottom) - r.top + 12);
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    }
    function setOpen(next: boolean, nextAnchor?: HTMLElement | null) {
      next = Boolean(next) && !disposed;
      if (next && nextAnchor) anchor = nextAnchor;
      if (isOpen === next) { position(); return; }
      isOpen = next;
      if (isOpen) {
        pop.hidden = false;
        paint();
        position();
        requestAnimationFrame(() => { if (isOpen) pop.classList.add('is-open'); });
      } else {
        if (document.activeElement === hex) hex.blur();
        pop.classList.remove('is-open');
        setTimeout(() => { if (!isOpen) pop.hidden = true; }, 160);
      }
      onToggle?.(isOpen);
    }

    function dragger(target, read) {
      let dragging = false;
      target.addEventListener('pointerdown', (e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        dragging = true;
        target.classList.add('is-dragging');
        target.setPointerCapture(e.pointerId);
        read(e);
      });
      target.addEventListener('pointermove', (e) => { if (dragging) read(e); });
      const end = () => { dragging = false; target.classList.remove('is-dragging'); };
      target.addEventListener('pointerup', end);
      target.addEventListener('pointercancel', end);
    }
    dragger(disc, (event) => {
      const rect = disc.getBoundingClientRect();
      const dx = event.clientX - (rect.left + rect.width / 2), dy = event.clientY - (rect.top + rect.height / 2);
      const s = Math.min(1, Math.hypot(dx, dy) / Math.max(1, rect.width / 2));
      const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      hsv = { h, s, v: hsv.v < 0.14 ? 1 : hsv.v };
      pick(hsvToHex(hsv.h, s, hsv.v));
    });
    const setBrightness = (v) => { hsv = { ...hsv, v: Math.max(0, Math.min(1, v)) }; pick(hsvToHex(hsv.h, hsv.s, hsv.v)); };
    dragger(valWrap, (event) => {
      const rect = valWrap.getBoundingClientRect();
      setBrightness((event.clientX - rect.left) / Math.max(1, rect.width));
    });
    valWrap.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.02;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); setBrightness(hsv.v - step); }
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); setBrightness(hsv.v + step); }
    });
    hex.addEventListener('input', () => pick(hex.value.trim(), { fromHex: true, fromHexInput: true }));
    hex.addEventListener('blur', () => { hex.value = current.toUpperCase(); });
    hex.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); hex.value = current.toUpperCase(); hex.blur(); }
    });
    const onOutside = (event) => {
      if (!isOpen || pop.contains(event.target) || anchor?.contains(event.target) || ignoreOutside?.(event.target)) return;
      onDismiss?.(event);
      setOpen(false);
    };
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', position);
    paint();
    return {
      element: pop,
      hex,
      get isOpen() { return isOpen; },
      open: (target) => setOpen(true, target),
      close: () => setOpen(false),
      toggle: (target) => setOpen(!isOpen || Boolean(target && target !== anchor), target),
      // Sets the colour from outside without firing onPick; returns the normalised hex, or null when it isn't one.
      setColor(value) {
        const clean = normalizeHex(value);
        if (!clean) return null;
        hsv = hsvFrom(clean);
        current = clean;
        paint();
        return clean;
      },
      dispose() {
        disposed = true;
        document.removeEventListener('pointerdown', onOutside, true);
        window.removeEventListener('resize', position);
        pop.remove();
      },
    };
  }

  function imageNavigation(viewport: HTMLElement, surface: HTMLElement, { drawing = false, initial, onChange }: ImageNavigationOptions = {}) {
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
    function zoom(value: number, clientX?: number, clientY?: number) {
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
      if (!event.isPrimary || (event.target as Element | null)?.closest('button,input,textarea')) return;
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
      if (!moved && !control.contains(event.target as Node | null)) zoom(scale > 1 ? 1 : 2, event.clientX, event.clientY);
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

  function blankPaperDataUrl(width = 1600, height = 1200) {
    const sheet = document.createElement('canvas');
    sheet.width = width;
    sheet.height = height;
    const c = sheet.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, width, height);
    return sheet.toDataURL('image/png');
  }

  /**
   * options: { src?, name, items, sketch?, confirmLabel?, onDone({ dataUrl, blankDataUrl?, markup }), onCancel }
   * `items` are the marks from an earlier session (coordinates anchored to the original image's top-left corner).
   * When `sketch` is true and `src` is omitted, starts from a blank white sheet with black ink.
   * Drawing or typing outside [0..W, 0..H] automatically expands the canvas.
   * Done with no marks returns { dataUrl: null } so the caller can put the original back.
   */
  async function open({ src, name = 'image', items = [], initialView, confirmLabel, sketch = false, onDone, onCancel }) {
    const previousFocus = document.activeElement;
    const isSketch = Boolean(sketch);
    const extendBg = isSketch ? '#ffffff' : EXTEND_BG;
    let blankDataUrl = null;
    if (isSketch && !src) {
      blankDataUrl = blankPaperDataUrl(1600, 1200);
      src = blankDataUrl;
    }
    const root = el('div', isSketch ? 'markup-editor is-sketch' : 'markup-editor'); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', isSketch ? 'Draw a sketch' : `Mark up ${name}`);
    const header = el('div', 'markup-header');
    const bar = el('div', 'markup-bar glass'); bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', isSketch ? 'Sketch tools' : 'Markup tools');
    const stageWrap = el('div', 'markup-stage-wrap'), stage = el('div', 'markup-stage'), hint = el('div', 'markup-hint');
    const image = el('img'); image.alt = ''; image.draggable = false;
    const canvas = el('canvas'); canvas.setAttribute('aria-label', 'Drawing area');
    const liveSvg = svgEl('svg', { class: 'markup-live-layer', 'aria-hidden': 'true' });
    stage.append(image, canvas); stageWrap.append(stage, liveSvg); root.append(header, stageWrap, bar, hint);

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
    const history = [], redoStack = []; let saved = JSON.stringify(marks);
    // VS Code / Electron intercepts Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y via the native Edit menu (webContents.undo/redo ->
    // document.execCommand('undo'/'redo')), which is a silent no-op unless an editable element with undo history has focus.
    // This off-screen sink mirrors markup steps so both direct keydown and native Electron undo/redo work identically.
    const undoSink = el('textarea', 'markup-undo-sink');
    undoSink.tabIndex = -1;
    undoSink.setAttribute('aria-hidden', 'true');
    undoSink.setAttribute('autocomplete', 'off');
    undoSink.setAttribute('autocorrect', 'off');
    undoSink.setAttribute('spellcheck', 'false');
    Object.assign(undoSink.style, {
      position: 'fixed', left: '-9999px', top: '0', width: '1px', height: '1px',
      opacity: '0', pointerEvents: 'none', padding: '0', border: '0', margin: '0',
    });
    root.append(undoSink);
    let syncingUndoSink = false;
    let undoSinkSeq = 0;
    const focusUndoSink = () => {
      if (closed || draft || (wheel.isOpen && document.activeElement === wheel.hex)) return;
      if (document.activeElement !== undoSink) undoSink.focus({ preventScroll: true });
    };
    const armUndoSinkStep = () => {
      if (closed || draft || (wheel.isOpen && document.activeElement === wheel.hex)) return;
      const prevActive = document.activeElement;
      syncingUndoSink = true;
      try {
        // Blur + refocus breaks Blink's TypingCommand coalescing so each stroke is always its own native undo entry.
        if (document.activeElement === undoSink) undoSink.blur();
        undoSink.focus({ preventScroll: true });
        undoSink.setSelectionRange(undoSink.value.length, undoSink.value.length);
        const token = `${(++undoSinkSeq % 2) ? 'a' : 'b'}\n`;
        if (!document.execCommand('insertText', false, token)) undoSink.value += token;
      } finally {
        syncingUndoSink = false;
        if (prevActive && prevActive !== undoSink && prevActive.isConnected && (prevActive === wheel.hex || prevActive === draft?.input)) {
          (prevActive as HTMLElement).focus({ preventScroll: true });
        }
      }
    };
    const syncUndoSinkAfterHistoryMove = (dir) => {
      if (closed || draft || (wheel.isOpen && document.activeElement === wheel.hex)) return;
      syncingUndoSink = true;
      try {
        undoSink.focus({ preventScroll: true });
        document.execCommand(dir === 'redo' ? 'redo' : 'undo');
        // If Chromium coalesced earlier entries and emptied the sink while markup history remains, re-arm one step.
        if (dir === 'undo' && history.length > 0 && !undoSink.value) {
          const token = `${(++undoSinkSeq % 2) ? 'a' : 'b'}\n`;
          document.execCommand('insertText', false, token);
        }
      } finally {
        syncingUndoSink = false;
      }
    };
    let tool = 'pen', color = isSketch ? '#000000' : COLORS[0][0], thick = 1, strokeStyle = 'solid', discardArmed = 0, active = null, draft = null;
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
          ? [...item.points, ...(arrowWings(item.points, item.size) || [])]
          : item.points;
        for (const p of pts) {
          if (p[0] < 0) b.left = Math.min(b.left, p[0] - half - EXTEND_PAD);
          if (p[1] < 0) b.top = Math.min(b.top, p[1] - half - EXTEND_PAD);
          if (p[0] > W) b.right = Math.max(b.right, p[0] + half + EXTEND_PAD);
          if (p[1] > H) b.bottom = Math.max(b.bottom, p[1] + half + EXTEND_PAD);
        }
      }
    }
    function computeBounds(list: any[], extra?: any) {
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
    function applyBounds(next, { forceReset = false } = {}) {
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
      } else if (forceReset) {
        // Reassigning canvas.width resets the 2D backing store and unconditionally marks the GPU canvas layer dirty
        // in Chromium/Electron, preventing stale compositor textures after Ctrl+Z / Undo / Redo / Clear.
        canvas.width = extW;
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
    function roundedRectPath(x, y, w, h, tl, tr, br, bl) {
      const maxR = Math.max(0, Math.min(w / 2, h / 2));
      tl = Math.min(tl, maxR); tr = Math.min(tr, maxR); br = Math.min(br, maxR); bl = Math.min(bl, maxR);
      return [
        `M ${(x + tl).toFixed(2)} ${y.toFixed(2)}`,
        `H ${(x + w - tr).toFixed(2)}`,
        tr ? `A ${tr.toFixed(2)} ${tr.toFixed(2)} 0 0 1 ${(x + w).toFixed(2)} ${(y + tr).toFixed(2)}` : '',
        `V ${(y + h - br).toFixed(2)}`,
        br ? `A ${br.toFixed(2)} ${br.toFixed(2)} 0 0 1 ${(x + w - br).toFixed(2)} ${(y + h).toFixed(2)}` : '',
        `H ${(x + bl).toFixed(2)}`,
        bl ? `A ${bl.toFixed(2)} ${bl.toFixed(2)} 0 0 1 ${x.toFixed(2)} ${(y + h - bl).toFixed(2)}` : '',
        `V ${(y + tl).toFixed(2)}`,
        tl ? `A ${tl.toFixed(2)} ${tl.toFixed(2)} 0 0 1 ${(x + tl).toFixed(2)} ${y.toFixed(2)}` : '',
        'Z',
      ].filter(Boolean).join(' ');
    }
    function clearLiveOverlay() {
      liveSvg.replaceChildren();
      stage.style.borderRadius = '';
      stage.classList.remove('is-live-extending');
    }
    function renderLiveOverlay(previewItem, drawLiveStroke) {
      clearLiveOverlay();
      if (!previewItem) return;
      const previewExt = computeBounds(marks, previewItem);
      const growLeft = previewExt.left < ext.left;
      const growTop = previewExt.top < ext.top;
      const growRight = previewExt.right > ext.right;
      const growBottom = previewExt.bottom > ext.bottom;
      const grows = growLeft || growTop || growRight || growBottom;
      if (!grows && !drawLiveStroke) return;
      const cr = canvas.getBoundingClientRect(), wr = stageWrap.getBoundingClientRect();
      if (!cr.width || !cr.height) return;
      const extW = ext.right - ext.left, extH = ext.bottom - ext.top;
      const sx = cr.width / extW, sy = cr.height / extH;
      const mapX = (ix) => cr.left - wr.left + (ix - ext.left) * sx;
      const mapY = (iy) => cr.top - wr.top + (iy - ext.top) * sy;
      if (grows) {
        const baseR = isSketch ? 14 : 12;
        const tl = (growTop || growLeft) ? 0 : baseR;
        const tr = (growTop || growRight) ? 0 : baseR;
        const br = (growBottom || growRight) ? 0 : baseR;
        const bl = (growBottom || growLeft) ? 0 : baseR;
        stage.style.borderRadius = `${tl}px ${tr}px ${br}px ${bl}px`;
        stage.classList.add('is-live-extending');
        const px = mapX(previewExt.left), py = mapY(previewExt.top);
        const pw = (previewExt.right - previewExt.left) * sx, ph = (previewExt.bottom - previewExt.top) * sy;
        const rx = cr.left - wr.left, ry = cr.top - wr.top;
        // Inset the cutout by 0.6px on growing edges so subpixel anti-aliasing never shows a dark hairline at the seam.
        const cutX = rx + (growLeft ? 0.6 : 0), cutY = ry + (growTop ? 0.6 : 0);
        const cutW = Math.max(0, cr.width - (growLeft ? 0.6 : 0) - (growRight ? 0.6 : 0));
        const cutH = Math.max(0, cr.height - (growTop ? 0.6 : 0) - (growBottom ? 0.6 : 0));
        const band = `${roundedRectPath(px, py, pw, ph, baseR, baseR, baseR, baseR)} ${roundedRectPath(cutX, cutY, cutW, cutH, tl, tr, br, bl)}`;
        liveSvg.append(
          svgEl('path', { d: band, fill: extendBg, 'fill-rule': 'evenodd', opacity: isSketch ? 1 : 0.96 }),
          svgEl('rect', { x: px, y: py, width: pw, height: ph, rx: baseR, ry: baseR, fill: 'none', stroke: isSketch ? 'rgba(15,23,42,0.22)' : 'rgba(255,255,255,0.45)', 'stroke-width': 1, 'stroke-dasharray': '5 4' }),
        );
      }
      if (drawLiveStroke && previewItem.points?.length) {
        const strokeW = Math.max(1, previewItem.size * sx);
        const opacity = previewItem.kind === 'highlight' ? 0.4 : 1;
        const dashArr = dashPattern(previewItem.dash, strokeW);
        const dashAttrs = dashArr.length ? { 'stroke-dasharray': dashArr.map(n => n.toFixed(2)).join(' ') } : {};
        if (previewItem.kind === 'arrow' && previewItem.points.length >= 2) {
          const b = previewItem.points.at(-1);
          const [bx, by] = [mapX(b[0]), mapY(b[1])];
          const wings = arrowWings(previewItem.points, previewItem.size);
          const shaftD = strokePathD(previewItem.points, p => [mapX(p[0]), mapY(p[1])]);
          liveSvg.append(svgEl('path', { d: shaftD, fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...dashAttrs }));
          if (wings) {
            const headD = `M ${mapX(wings[0][0]).toFixed(1)} ${mapY(wings[0][1]).toFixed(1)} L ${bx.toFixed(1)} ${by.toFixed(1)} L ${mapX(wings[1][0]).toFixed(1)} ${mapY(wings[1][1]).toFixed(1)}`;
            liveSvg.append(svgEl('path', { d: headD, fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
          }
        } else if (previewItem.kind === 'line' && previewItem.points.length >= 2) {
          const [a, b] = [previewItem.points[0], previewItem.points.at(-1)];
          liveSvg.append(svgEl('line', { x1: mapX(a[0]), y1: mapY(a[1]), x2: mapX(b[0]), y2: mapY(b[1]), stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linecap': 'round', ...dashAttrs }));
        } else if (previewItem.kind === 'rect' && previewItem.points.length >= 2) {
          const [a, b] = [previewItem.points[0], previewItem.points.at(-1)];
          const x = Math.min(mapX(a[0]), mapX(b[0])), y = Math.min(mapY(a[1]), mapY(b[1]));
          const w = Math.abs(mapX(b[0]) - mapX(a[0])), h = Math.abs(mapY(b[1]) - mapY(a[1]));
          liveSvg.append(svgEl('rect', { x, y, width: w, height: h, fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...dashAttrs }));
        } else if (previewItem.kind === 'ellipse' && previewItem.points.length >= 2) {
          const [a, b] = [previewItem.points[0], previewItem.points.at(-1)];
          const cx = (mapX(a[0]) + mapX(b[0])) / 2, cy = (mapY(a[1]) + mapY(b[1])) / 2;
          const rx = Math.abs(mapX(b[0]) - mapX(a[0])) / 2, ry = Math.abs(mapY(b[1]) - mapY(a[1])) / 2;
          liveSvg.append(svgEl('ellipse', { cx, cy, rx: Math.max(0.5, rx), ry: Math.max(0.5, ry), fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW, 'stroke-linecap': 'round', ...dashAttrs }));
        } else if (previewItem.points.length === 1) {
          const [cx, cy] = [mapX(previewItem.points[0][0]), mapY(previewItem.points[0][1])];
          liveSvg.append(svgEl('circle', { cx, cy, r: strokeW / 2, fill: previewItem.color, opacity }));
        } else {
          liveSvg.append(svgEl('path', {
            d: strokePathD(previewItem.points, p => [mapX(p[0]), mapY(p[1])]),
            fill: 'none', stroke: previewItem.color, 'stroke-width': strokeW,
            'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity, ...dashAttrs,
          }));
        }
      }
    }

    const redraw = () => {
      const extW = ext.right - ext.left, extH = ext.bottom - ext.top;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, extW, extH);
      if (isExtended(ext)) {
        // Fill only the newly extended area outside [0..W, 0..H] so transparent originals keep their checkerboard.
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, extW, extH);
        ctx.rect(-ext.left, -ext.top, W, H);
        ctx.clip('evenodd');
        ctx.fillStyle = extendBg;
        ctx.fillRect(0, 0, extW, extH);
        ctx.restore();
        if (!isSketch) {
          ctx.save();
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
          ctx.lineWidth = Math.max(1, Math.round(Math.max(extW, extH) / 700));
          ctx.strokeRect(-ext.left + 0.5, -ext.top + 0.5, W - 1, H - 1);
          ctx.restore();
        }
      }
      const activeOverflow = Boolean(active && !active.erasing && itemExceedsBounds(active, ext));
      ctx.save();
      ctx.translate(-ext.left, -ext.top);
      for (const m of marks) drawItem(ctx, m);
      if (active && !active.erasing && !activeOverflow) drawItem(ctx, active);
      ctx.restore();
      if (activeOverflow) renderLiveOverlay(active, true);
      else if (draft) renderLiveOverlay(draftPreviewItem(), false);
      else clearLiveOverlay();
    };
    let frame = 0;
    const cancelScheduled = () => { if (frame) { cancelAnimationFrame(frame); frame = 0; } };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; redraw(); }); };
    const refreshBoundsAndRedraw = ({ forceReset = false } = {}) => {
      cancelScheduled();
      applyBounds(computeBounds(marks), { forceReset });
      redraw();
      // Kick one rAF repaint after destructive history/clear updates so Electron's compositor commits the frame at once.
      if (forceReset) schedule();
    };
    const remember = () => { history.push(JSON.stringify(marks)); if (history.length > MAX_HISTORY) history.shift(); redoStack.length = 0; armUndoSinkStep(); sync(); };

    // ---------- toolbar & color wheel ----------
    const toolButtons: Record<string, HTMLButtonElement> = {};
    const group = (label, cls = 'markup-group') => { const g = el('div', cls); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label); return g; };
    let suppressNextStageDown = false;

    const tools = group('Tool');
    for (const [id, label] of [['pen', 'Pen'], ['line', 'Line'], ['highlight', 'Highlighter'], ['arrow', 'Arrow'], ['rect', 'Rectangle'], ['ellipse', 'Circle / Oval'], ['text', 'Type text'], ['erase', 'Eraser']]) {
      const b = button('markup-tool', label, ICONS[id]); b.dataset.tool = id; toolButtons[id] = b;
      b.addEventListener('click', () => { commitText(); tool = id; sync(); }); tools.append(b);
    }

    function applyColor(nextHex, { fromWheel = false } = {}) {
      const clean = normalizeHex(nextHex);
      if (!clean) return;
      color = clean;
      if (!fromWheel) wheel.setColor(clean);
      if (tool === 'erase') tool = 'pen';
      if (draft) {
        draft.color = color;
        draft.input.style.color = color;
        draft.input.style.textShadow = textShadowFor(color);
      }
      sync();
    }

    const colors = group('Colour'), swatches = [];
    for (const [hex, label] of COLORS) {
      const b = button('markup-swatch', label); b.style.setProperty('--swatch', hex); b.dataset.color = hex;
      if (luminance(hex) > 0.85) b.classList.add('is-light');
      b.addEventListener('pointerdown', (e) => { if (draft) e.preventDefault(); });
      b.addEventListener('click', () => applyColor(hex));
      swatches.push(b); colors.append(b);
    }
    const wheelBtn = button('markup-wheel-btn', 'Color wheel');
    wheelBtn.setAttribute('aria-haspopup', 'dialog');
    wheelBtn.setAttribute('aria-expanded', 'false');
    const wheelBtnDot = el('span', 'markup-wheel-btn-dot');
    wheelBtn.append(wheelBtnDot);
    wheelBtn.addEventListener('pointerdown', (e) => { if (draft) e.preventDefault(); });
    wheelBtn.addEventListener('click', () => wheel.toggle(wheelBtn));
    colors.append(wheelBtn);

    const sizes = group('Thickness'), sizeButtons = [];
    for (const [label, value] of THICKNESS) {
      const b = button('markup-size', label); b.dataset.size = String(value); b.style.setProperty('--dot', `${4 + value * 4}px`);
      b.addEventListener('pointerdown', (e) => { if (draft) e.preventDefault(); });
      b.addEventListener('click', () => { thick = value; sync(); }); sizeButtons.push(b); sizes.append(b);
    }
    const styles = group('Stroke style'), styleButtons = [];
    for (const [id, label] of STROKE_STYLES) {
      const b = button('markup-style', label, ICONS[id]); b.dataset.style = id;
      b.addEventListener('pointerdown', (e) => { if (draft) e.preventDefault(); });
      b.addEventListener('click', () => { strokeStyle = id; if (tool === 'erase' || tool === 'text') tool = 'line'; sync(); });
      styleButtons.push(b); styles.append(b);
    }
    bar.append(tools, colors, sizes, styles);

    // Top studio header: history (left), subtle title + count (center), actions (right)
    const historyPill = group('History', 'markup-pill glass');
    const undo = button('markup-act', 'Undo (Ctrl+Z)', ICONS.undo);
    const redo = button('markup-act', 'Redo (Ctrl+Shift+Z)', ICONS.redo);
    const clear = button('markup-act', isSketch ? 'Clear sketch' : 'Remove all marks', ICONS.clear);
    historyPill.append(undo, redo, clear);

    const titleWrap = el('div', 'markup-title-wrap');
    const titleLabel = el('span', 'markup-title', isSketch ? 'Sketch' : String(name || 'Markup').replace(/\s*\([^)]*\)\s*$/, ''));
    const countLabel = el('span', 'markup-count');
    titleWrap.append(titleLabel, countLabel);

    const finishPill = group('Finish', 'markup-pill glass markup-actions');
    const download = button('markup-act markup-download', isSketch ? 'Download sketch' : 'Download image', ICONS.download);
    const cancel = button('markup-cancel', isSketch ? 'Discard sketch' : 'Discard markup', '', 'Cancel');
    const done = button('markup-done', confirmLabel || (isSketch ? 'Attach sketch' : 'Save markup'), '', confirmLabel || (isSketch ? 'Attach sketch' : 'Done'));
    finishPill.append(download, cancel, done);
    header.append(historyPill, titleWrap, finishPill);

    const wheel = colorWheel(root, {
      color,
      holdFocus: () => Boolean(draft),
      above: bar,
      onPick: hex => applyColor(hex, { fromWheel: true }),
      onToggle: (open) => { wheelBtn.setAttribute('aria-expanded', String(open)); if (!open) focusUndoSink(); },
      onDismiss: (event) => { if (stageWrap.contains(event.target as Node | null)) suppressNextStageDown = true; },
    });

    function sync() {
      for (const [id, b] of Object.entries(toolButtons)) b.setAttribute('aria-pressed', String(id === tool));
      const isPresetSwatch = COLORS.some(([hex]) => hex === color);
      swatches.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.color === color)));
      wheelBtn.setAttribute('aria-pressed', String(!isPresetSwatch));
      wheelBtn.classList.toggle('has-custom', !isPresetSwatch);
      wheelBtn.style.setProperty('--custom-color', color);
      sizeButtons.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.size) === thick)));
      styleButtons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.style === strokeStyle)));
      styles.classList.toggle('is-muted', tool === 'text' || tool === 'erase');
      undo.disabled = !history.length; redo.disabled = !redoStack.length; clear.disabled = !marks.length;
      if (isSketch) done.disabled = !marks.length;
      countLabel.textContent = marks.length
        ? `${marks.length} ${marks.length === 1 ? (isSketch ? 'stroke' : 'mark') : (isSketch ? 'strokes' : 'marks')}`
        : '';
      countLabel.hidden = !marks.length;
      canvas.dataset.tool = tool;
      stageWrap.dataset.tool = tool;
      hint.textContent = discardArmed ? (isSketch ? 'Press Esc again to discard your sketch.' : 'Press Esc again to discard your marks.')
        : tool === 'text' ? 'Click anywhere to add text. Enter saves, Shift+Enter adds a line.'
        : tool === 'erase' ? 'Drag over a stroke to erase it.'
        : tool === 'line' ? 'Drag to draw a straight line. Hold Shift to snap to 45°.'
        : tool === 'arrow' ? 'Drag to draw a smooth curved arrow. Hold Shift for straight, Ctrl+Shift for 45°.'
        : tool === 'rect' ? 'Drag to draw a rectangle. Hold Shift for a square.'
        : tool === 'ellipse' ? 'Drag to draw an oval. Hold Shift for a circle.'
        : isSketch
          ? `${marks.length ? `${marks.length} ${marks.length === 1 ? 'stroke' : 'strokes'}. ` : ''}Draw on the page or past an edge to expand. Shift for straight line · Scroll to zoom · Alt-drag to pan.`
          : `${marks.length ? `${marks.length} ${marks.length === 1 ? 'mark' : 'marks'}. ` : ''}Draw outside the image to expand. Shift for straight line · Scroll to zoom · Alt-drag to pan.`;
    }
    function performUndo({ fromSink = false } = {}) {
      cancelScheduled();
      active = null;
      clearLiveOverlay();
      commitText();
      const previous = history.pop();
      if (previous != null) {
        redoStack.push(JSON.stringify(marks));
        if (redoStack.length > MAX_HISTORY) redoStack.shift();
        marks = JSON.parse(previous);
        refreshBoundsAndRedraw({ forceReset: true });
        if (!fromSink) syncUndoSinkAfterHistoryMove('undo');
        else if (history.length > 0 && !undoSink.value) armUndoSinkStep();
      }
      sync();
    }
    function performRedo({ fromSink = false } = {}) {
      cancelScheduled();
      active = null;
      clearLiveOverlay();
      commitText();
      const next = redoStack.pop();
      if (next != null) {
        history.push(JSON.stringify(marks));
        if (history.length > MAX_HISTORY) history.shift();
        marks = JSON.parse(next);
        refreshBoundsAndRedraw({ forceReset: true });
        if (!fromSink) syncUndoSinkAfterHistoryMove('redo');
        else if (history.length > 0 && !undoSink.value) armUndoSinkStep();
      }
      sync();
    }
    undoSink.addEventListener('input', (event) => {
      if (syncingUndoSink || draft || (wheel.isOpen && document.activeElement === wheel.hex)) return;
      const inputType = (event as InputEvent).inputType;
      if (inputType === 'historyUndo') {
        performUndo({ fromSink: true });
      } else if (inputType === 'historyRedo') {
        performRedo({ fromSink: true });
      } else if (history.length > 0) {
        // Keep stray non-history input from polluting the sink.
        armUndoSinkStep();
      } else {
        syncingUndoSink = true;
        undoSink.value = '';
        syncingUndoSink = false;
      }
    });
    undo.addEventListener('click', (e) => { performUndo(); if (e.detail > 0) focusUndoSink(); });
    redo.addEventListener('click', (e) => { performRedo(); if (e.detail > 0) focusUndoSink(); });
    clear.addEventListener('click', (e) => { commitText(); if (!marks.length) return; remember(); marks = []; active = null; refreshBoundsAndRedraw({ forceReset: true }); sync(); if (e.detail > 0) focusUndoSink(); });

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
      if (text) { remember(); marks.push({ kind: 'text', color: hex, size, x: Math.round(at[0] * 10) / 10, y: Math.round(at[1] * 10) / 10, text }); refreshBoundsAndRedraw({ forceReset: true }); sync(); }
      else { liveSvg.replaceChildren(); focusUndoSink(); }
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
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); focusUndoSink(); }
        if (e.key === 'Escape') { e.preventDefault(); draft = null; input.remove(); liveSvg.replaceChildren(); focusUndoSink(); }
      });
      input.addEventListener('blur', () => { if (draft?.input === input) commitText(); });
      setTimeout(() => input.focus(), 0);
    }
    function erase(point) {
      const radius = base * 2.5 / Math.max(0.5, navigation.scale), left = marks.filter(m => !hits(ctx, m, point, radius));
      if (left.length === marks.length) return;
      if (!active.remembered) { remember(); active.remembered = true; } // one undo step per drag
      marks = left; refreshBoundsAndRedraw({ forceReset: true }); sync();
    }
    stageWrap.addEventListener('pointerdown', (event) => {
      if (suppressNextStageDown) { suppressNextStageDown = false; return; }
      if (!event.isPrimary || event.button !== 0 || event.altKey || (event.target as Element | null)?.closest('button,input,textarea')) return;
      event.preventDefault(); discardArmed = 0;
      const point = pointOf(event);
      if (tool === 'text') { commitText(); startText(point); return; }
      stageWrap.setPointerCapture(event.pointerId);
      commitText();
      focusUndoSink();
      if (tool === 'erase') { active = { erasing: true, kind: 'erase', remembered: false }; erase(point); return; }
      active = { kind: tool, color, size: Math.max(1, Math.round(base * thick / Math.max(0.5, navigation.scale) * (tool === 'highlight' ? 5 : 1))), ...(strokeStyle !== 'solid' ? { dash: strokeStyle } : {}), points: [point], free: [point], to: point };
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
        active.points = event.shiftKey && active.free.length
          ? [active.free[0], straighten(active.free[0], active.to, event.ctrlKey || event.metaKey)]
          : smoothArrowPoints(active.free, active.size);
      } else if (active.kind === 'line') {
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
        const tooTiny = (SHAPE_KINDS.has(active.kind) || active.kind === 'arrow') && (active.points.length < 2 || pathLength(active.points) < 2);
        if (!tooTiny) {
          remember(); marks.push({ ...mark, points: active.points.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]) });
        }
      }
      active = null; refreshBoundsAndRedraw(); sync();
    };
    stageWrap.addEventListener('pointerup', lift); stageWrap.addEventListener('pointercancel', lift);
    stageWrap.addEventListener('lostpointercapture', (event) => { if (active) lift(event); });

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
        c.fillStyle = extendBg;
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
      window.removeEventListener('keydown', onKey, true); document.removeEventListener('keydown', onModifier); document.removeEventListener('keyup', onModifier);
      wheel.dispose();
      bitmap.close?.(); if (blobUrl) URL.revokeObjectURL(blobUrl);
      root.classList.remove('is-open'); setTimeout(() => root.remove(), 220); (previousFocus as HTMLElement | null)?.focus?.({ preventScroll: true });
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
      if (isSketch && !marks.length) return;
      const b = computeBounds(marks);
      const markup = { width: W, height: H, ...(isSketch ? { sketch: true } : {}), ...(isExtended(b) ? { canvas: b } : {}), items: marks };
      const dataUrl = marks.length ? exportPng() : null;
      close(); onDone?.({ dataUrl, ...(blankDataUrl ? { blankDataUrl } : {}), markup });
    });
    function onKey(event) {
      const inHex = wheel.isOpen && document.activeElement === wheel.hex;
      const key = String(event.key || '').toLowerCase();
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (wheel.isOpen) { wheel.close(); wheelBtn.focus({ preventScroll: true }); return; }
        if (draft) { draft.input.remove(); draft = null; clearLiveOverlay(); focusUndoSink(); return; }
        if (JSON.stringify(marks) !== saved && !discardArmed) { discardArmed = 1; sync(); setTimeout(() => { discardArmed = 0; if (!closed) sync(); }, 3000); return; }
        leave();
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !draft && !inHex && ((key === 'z' && event.shiftKey) || key === 'y')) {
        event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
        performRedo();
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !draft && !inHex && (key === 'z' || (!key && event.code === 'KeyZ'))) {
        event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
        performUndo();
      }
      else if (event.key === 'Tab') {
        const list = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')].filter(n => !n.closest('[hidden]') && n !== undoSink);
        const firstButton = list[0], last = list.at(-1);
        if (!firstButton) return;
        if (document.activeElement === undoSink) { event.preventDefault(); (event.shiftKey ? last : firstButton).focus(); }
        else if (event.shiftKey && document.activeElement === firstButton) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); firstButton.focus(); }
      }
    }
    root.addEventListener('click', (event) => {
      if (event.detail > 0 && !(event.target as Element | null)?.closest('input, textarea, .markup-wheel-pop') && !wheel.isOpen) focusUndoSink();
    });
    window.addEventListener('keydown', onKey, true);
    applyBounds(computeBounds(marks));
    document.body.appendChild(root);
    const navigation = imageNavigation(stageWrap, stage, { drawing: true, initial: initialView, onChange: () => { if (draft) positionDraft(); else if (active && !active.erasing) schedule(); } });
    redraw(); sync();
    requestAnimationFrame(() => { if (!closed) { root.classList.add('is-open'); focusUndoSink(); } });
    return { close };
  }

  window.attachmentMarkup = { open, drawItem, imageNavigation, colorWheel, normalizeHex };
})();
