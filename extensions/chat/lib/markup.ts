'use strict';
// Image markup: the user draws, highlights or types on a staged image. The composer saves the flattened PNG (what gets
// attached) next to a "<file>.markup.json" sidecar holding the original image's path and the vector marks, so the
// original is never overwritten and every CLI hears which regions the user pointed at (attachmentPrompt calls
// markupPrompt for each attachment).
const fs = require('node:fs');
const { cleanReview, reviewPrompt } = require('./pdf-review.ts');

const SUFFIX = '.markup.json';
const MAX_ITEMS = 400, MAX_POINTS = 2000, MAX_TEXT = 600, MAX_GROUPS = 12;
const COLORS = { '#ff3b30': 'red', '#ffd60a': 'yellow', '#30d158': 'green', '#0a84ff': 'blue', '#ffffff': 'white', '#000000': 'black' };
const KINDS = new Set(['pen', 'line', 'highlight', 'arrow', 'rect', 'ellipse', 'text']);
const DASHES = new Set(['dashed', 'dotted']);

const sidecarPath = (file) => `${file}${SUFFIX}`;
const isSidecar = (name) => name.endsWith(SUFFIX);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

function cleanCanvas(raw, width, height) {
  if (!raw || typeof raw !== 'object') return undefined;
  const left = Math.round(Number(raw.left)), top = Math.round(Number(raw.top));
  const right = Math.round(Number(raw.right)), bottom = Math.round(Number(raw.bottom));
  if (![left, top, right, bottom].every(finite)) return undefined;
  if (!(left <= 0 && top <= 0 && right >= width && bottom >= height)) return undefined;
  if (right - left > 40000 || bottom - top > 40000) return undefined;
  if (left === 0 && top === 0 && right === width && bottom === height) return undefined;
  return { left, top, right, bottom };
}

function cleanCad(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const str = (v, max = 120) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const format = str(raw.format, 16);
  const mode = raw.mode === '2d' ? '2d' : raw.mode === '3d' ? '3d' : '';
  const view = str(raw.view, 120);
  const bounds = str(raw.bounds, 80);
  const selectedParts = (Array.isArray(raw.selectedParts) ? raw.selectedParts : []).map((p) => str(p, 80)).filter(Boolean).slice(0, 24);
  const regionCount = Number.isInteger(Number(raw.regionCount)) && Number(raw.regionCount) > 0 ? Math.min(24, Number(raw.regionCount)) : 0;
  const measurements = (Array.isArray(raw.measurements) ? raw.measurements : []).slice(0, 16).map((m) => {
    if (!m || typeof m !== 'object') return null;
    const label = str(m.label, 40), text = str(m.text, 48);
    if (!text) return null;
    return { ...(label ? { label } : {}), text };
  }).filter(Boolean);
  const paintedRegions = (Array.isArray(raw.paintedRegions) ? raw.paintedRegions : []).slice(0, 24).map((p) => {
    if (!p || typeof p !== 'object') return null;
    const tool = p.tool === 'fill' ? 'fill' : 'brush';
    const color = str(p.color, 24);
    const parts = (Array.isArray(p.parts) ? p.parts : []).map((n) => str(n, 48)).filter(Boolean).slice(0, 8);
    const center = Array.isArray(p.center) && p.center.length === 3 && p.center.every(finite) ? p.center.map((v) => Math.round(v * 100) / 100) : undefined;
    const unit = str(p.unit, 8);
    return { tool, ...(color ? { color } : {}), ...(parts.length ? { parts } : {}), ...(center ? { center } : {}), ...(unit ? { unit } : {}) };
  }).filter(Boolean);
  if (!format && !view && !selectedParts.length && !bounds && !regionCount && !measurements.length && !paintedRegions.length) return undefined;
  return {
    ...(format ? { format } : {}),
    ...(mode ? { mode } : {}),
    ...(view ? { view } : {}),
    ...(bounds ? { bounds } : {}),
    ...(selectedParts.length ? { selectedParts } : {}),
    ...(regionCount ? { regionCount } : {}),
    ...(measurements.length ? { measurements } : {}),
    ...(paintedRegions.length ? { paintedRegions } : {}),
  };
}

function cleanVideo(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const str = (v, max = 180) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const clipName = str(raw.clipName || raw.name, 120);
  const clipPath = str(raw.clipPath || raw.path, 260);
  const timecode = str(raw.timecode, 32);
  const range = str(raw.range, 64);
  const timeSec = finite(Number(raw.timeSec)) && Number(raw.timeSec) >= 0 ? Number(Number(raw.timeSec).toFixed(3)) : undefined;
  const duration = finite(Number(raw.duration)) && Number(raw.duration) > 0 ? Number(Number(raw.duration).toFixed(3)) : undefined;
  const fps = finite(Number(raw.fps)) && Number(raw.fps) > 0 ? Number(Number(raw.fps).toFixed(3)) : undefined;
  const frame = Number.isInteger(Number(raw.frame)) && Number(raw.frame) >= 0 ? Number(raw.frame) : undefined;
  if (!clipName && !clipPath && !timecode && timeSec === undefined && !range) return undefined;
  return {
    ...(clipName ? { clipName } : {}),
    ...(clipPath ? { clipPath } : {}),
    ...(timecode ? { timecode } : {}),
    ...(timeSec !== undefined ? { timeSec } : {}),
    ...(frame !== undefined ? { frame } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(range ? { range } : {}),
  };
}

/** Whatever the webview sent, cut down to the shapes and sizes the prompt and the editor understand. */
function cleanMarkup(raw) {
  const width = Math.round(Number(raw?.width)), height = Math.round(Number(raw?.height));
  if (!(width > 0 && height > 0 && width <= 20000 && height <= 20000)) return null;
  const rawPage = Number(raw?.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 10000 ? rawPage : undefined;
  const sketch = raw?.sketch === true;
  const cad = cleanCad(raw?.cad);
  const video = cleanVideo(raw?.video);
  const canvas = cleanCanvas(raw?.canvas, width, height);
  const review = cleanReview(raw?.review);
  const items = [];
  for (const item of Array.isArray(raw.items) ? raw.items.slice(0, MAX_ITEMS) : []) {
    if (!KINDS.has(item?.kind)) continue;
    const color = typeof item.color === 'string' && /^#[0-9a-f]{6}$/i.test(item.color) ? item.color.toLowerCase() : '#ff3b30';
    const size = finite(item.size) ? Math.min(Math.max(item.size, 1), 2000) : 8;
    if (item.kind === 'text') {
      const text = String(item.text ?? '').replace(/\r\n?/g, '\n').split('\n').slice(0, 12).map((l) => l.replace(/[ \t]+/g, ' ').trimEnd()).join('\n').replace(/^\n+|\n+$/g, '').slice(0, MAX_TEXT);
      if (text && finite(item.x) && finite(item.y)) items.push({ kind: 'text', color, size, x: item.x, y: item.y, text });
    } else {
      const points = (Array.isArray(item.points) ? item.points.slice(0, MAX_POINTS) : []).filter((p) => Array.isArray(p) && finite(p[0]) && finite(p[1])).map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]);
      const dash = DASHES.has(item.dash) ? item.dash : undefined;
      if (points.length) items.push({ kind: item.kind, color, size, ...(dash ? { dash } : {}), points });
    }
  }
  return { version: 1, width, height, ...(sketch ? { sketch: true } : {}), ...(canvas ? { canvas } : {}), ...(page ? { page } : {}), ...(cad ? { cad } : {}), ...(video ? { video } : {}), ...(review.length ? { review } : {}), items };
}

function readMarkup(file) {
  try {
    const data = JSON.parse(fs.readFileSync(sidecarPath(file), 'utf8'));
    const clean = cleanMarkup(data);
    return clean && typeof data.original === 'string' ? { ...clean, original: data.original } : null;
  } catch { return null; }
}
function writeMarkup(file, original, raw) {
  const clean = cleanMarkup(raw);
  if (!clean) throw new Error('Markup has no usable size');
  fs.writeFileSync(sidecarPath(file), JSON.stringify({ ...clean, original }));
  return { ...clean, original };
}

function bounds(item, width, _height?: any) {
  if (item.kind === 'text') {
    const lines = String(item.text).split('\n');
    const longest = Math.max(1, ...lines.map((l) => l.length));
    const estW = Math.max(longest * item.size * 0.55, item.size);
    const w = item.x >= 0 && item.x < width ? Math.min(estW, Math.max(item.size, width - item.x)) : estW;
    return { x0: item.x, y0: item.y, x1: item.x + w, y1: item.y + lines.length * item.size * 1.25 };
  }
  const xs = item.points.map((p) => p[0]), ys = item.points.map((p) => p[1]), pad = item.size / 2;
  return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad };
}
const touching = (a, b, gap) => a.x0 - gap <= b.x1 && b.x0 - gap <= a.x1 && a.y0 - gap <= b.y1 && b.y0 - gap <= a.y1;

function place(box, width, height) {
  const cx = (box.x0 + box.x1) / 2 / width, cy = (box.y0 + box.y1) / 2 / height;
  if (cy < 0) return cx < 0 ? 'above and left of the image' : cx > 1 ? 'above and right of the image' : 'above the image';
  if (cy > 1) return cx < 0 ? 'below and left of the image' : cx > 1 ? 'below and right of the image' : 'below the image';
  if (cx < 0) return 'left of the image';
  if (cx > 1) return 'right of the image';
  const row = cy < 1 / 3 ? 'upper' : cy > 2 / 3 ? 'lower' : 'middle', col = cx < 1 / 3 ? 'left' : cx > 2 / 3 ? 'right' : 'center';
  if (row === 'middle' && col === 'center') return 'center';
  if (row === 'middle') return col;
  return col === 'center' ? `${row} middle` : `${row} ${col}`;
}

const MERGEABLE_KINDS = new Set(['pen', 'highlight']);
/** Marks of one kind and colour that touch or overlap are one region. Text and geometric shapes stay separate. */
function regions(markup) {
  const { width, height } = markup, gap = Math.max(width, height) * 0.03, out = [];
  for (const item of markup.items) {
    const box = bounds(item, width, height);
    const found = !MERGEABLE_KINDS.has(item.kind) ? null : out.find((r) => r.kind === item.kind && r.color === item.color && (r.dash || '') === (item.dash || '') && touching(r.box, box, gap));
    if (found) {
      found.box = { x0: Math.min(found.box.x0, box.x0), y0: Math.min(found.box.y0, box.y0), x1: Math.max(found.box.x1, box.x1), y1: Math.max(found.box.y1, box.y1) };
      found.count++;
    } else out.push({ kind: item.kind, color: item.color, ...(item.dash ? { dash: item.dash } : {}), box, count: 1, text: item.text, points: item.points });
  }
  // Two regions can grow into each other after merging; one more pass keeps the list short.
  for (let i = 0; i < out.length; i++) for (let j = out.length - 1; j > i; j--) {
    const a = out[i], b = out[j];
    if (MERGEABLE_KINDS.has(a.kind) && a.kind === b.kind && a.color === b.color && (a.dash || '') === (b.dash || '') && touching(a.box, b.box, gap)) {
      a.box = { x0: Math.min(a.box.x0, b.box.x0), y0: Math.min(a.box.y0, b.box.y0), x1: Math.max(a.box.x1, b.box.x1), y1: Math.max(a.box.y1, b.box.y1) };
      a.count += b.count; out.splice(j, 1);
    }
  }
  return out;
}

const pct = (n, total) => Math.max(0, Math.min(100, Math.round((n / total) * 100)));
/** One line per region, in percent of the image from its top left corner, for a model that reads the picture. */
function describeRegions(markup) {
  const { width, height } = markup;
  const list = regions(markup).sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  const lines = list.slice(0, MAX_GROUPS).map((r, i) => {
    const colour = COLORS[r.color] || r.color;
    const stylePrefix = r.dash ? `${r.dash} ` : '';
    const outside = r.box.x1 <= 0 || r.box.y1 <= 0 || r.box.x0 >= width || r.box.y0 >= height;
    const area = outside
      ? `${place(r.box, width, height)} (extended canvas)`
      : `x ${pct(r.box.x0, width)}-${pct(r.box.x1, width)}%, y ${pct(r.box.y0, height)}-${pct(r.box.y1, height)}% (${place(r.box, width, height)})`;
    if (r.kind === 'text') return `${i + 1}. text "${String(r.text).replace(/\n+/g, ' / ')}" in ${colour} at ${area}`;
    if (r.kind === 'arrow') {
      const tip = r.points?.at(-1);
      const tipNote = tip && tip[0] >= 0 && tip[0] <= width && tip[1] >= 0 && tip[1] <= height
        ? `pointing to x ${pct(tip[0], width)}%, y ${pct(tip[1], height)}%`
        : `around ${area}`;
      return `${i + 1}. ${colour} ${stylePrefix}arrow ${tipNote}`;
    }
    if (r.kind === 'line') return `${i + 1}. ${colour} ${stylePrefix}line across ${area}`;
    if (r.kind === 'rect') return `${i + 1}. ${colour} ${stylePrefix}rectangle around ${area}`;
    if (r.kind === 'ellipse') return `${i + 1}. ${colour} ${stylePrefix}circle/oval around ${area}`;
    return `${i + 1}. ${colour} ${stylePrefix}${r.kind === 'highlight' ? 'highlighter over' : 'pen marks around'} ${area}`;
  });
  if (list.length > MAX_GROUPS) lines.push(`…and ${list.length - MAX_GROUPS} more marked regions.`);
  return lines;
}

/** The note added to the prompt for one attached file; empty when the file has no markup. */
function markupPrompt(file) {
  const markup = readMarkup(file);
  if (markup?.review?.length) return `Review of ${markup.original}:\n${reviewPrompt(markup.review)}`;
  if (!markup?.items.length && !markup?.cad && !markup?.video) return '';
  const lines = describeRegions(markup);
  if (markup.video) {
    const v = markup.video;
    const details = [
      v.timecode ? `@ ${v.timecode}` : (v.timeSec !== undefined ? `@ ${v.timeSec}s` : ''),
      v.frame !== undefined ? `frame ${v.frame}` : '',
      v.fps ? `${v.fps} fps` : '',
      v.range ? `range ${v.range}` : '',
      `${markup.width}×${markup.height}px`,
    ].filter(Boolean).join(', ');
    const src = v.clipPath || markup.original;
    return [
      `Video frame markup: ${file} was captured from ${v.clipName || src} (${details}).`,
      `The source video is at ${src}.${lines.length ? ' Marks, in percent of the frame from its top left corner:' : ''}`,
      ...lines,
    ].join('\n');
  }
  if (markup.cad) {
    const c = markup.cad;
    const details = [
      [c.format, c.mode?.toUpperCase()].filter(Boolean).join(' '),
      c.view ? `view: ${c.view}` : '',
      c.selectedParts?.length ? `highlighted ${c.mode === '2d' ? 'layers' : 'parts'}: ${c.selectedParts.join(', ')}` : '',
      c.bounds ? `bounds: ${c.bounds}` : '',
      `${markup.width}×${markup.height}px`,
    ].filter(Boolean).join('; ');
    const extra = [];
    if (c.measurements?.length) {
      extra.push(`3D measurements: ${c.measurements.map((m) => (m.label ? `${m.label}: ${m.text}` : m.text)).join('; ')}.`);
    }
    if (c.paintedRegions?.length) {
      extra.push(`3D surface paint: ${c.paintedRegions.map((p) => {
        const where = p.parts?.length ? ` on ${p.parts.join(', ')}` : '';
        const at = p.center ? ` near (${p.center.join(', ')}) ${p.unit || 'mm'}` : '';
        return `${p.color || 'painted'} ${p.tool}${where}${at}`;
      }).join('; ')}.`);
    }
    return [
      `CAD markup: ${file} was annotated by the user from ${markup.original} (${details}). The highlights and marks show what the request is about; inspect those parts and regions first.`,
      ...extra,
      `The source CAD file is at ${markup.original}.${lines.length ? ' Marks, in percent of the view from its top left corner:' : ''}`,
      ...lines,
    ].join('\n');
  }
  if (markup.sketch) {
    return [
      `Sketch: ${file} is a freehand sketch drawn by the user (${markup.width}×${markup.height}px). Inspect the sketch image carefully.${lines.length ? ' Drawn elements, in percent from the top left corner:' : ''}`,
      ...lines,
    ].join('\n');
  }
  const pageNote = markup.page ? `page ${markup.page} of ${markup.original}, ` : '';
  const origNote = markup.page
    ? `The unmarked source PDF is at ${markup.original} (page ${markup.page}). Marks, in percent of the page from its top left corner:`
    : `The unmarked original is saved at ${markup.original}. Marks, in percent of the image from its top left corner:`;
  return [`Image markup: ${file} was annotated by the user (${pageNote}${markup.width}×${markup.height}px). The marks show what the request is about; look at those regions first.`,
    origNote,
    ...lines].join('\n');
}

module.exports = { SUFFIX, sidecarPath, isSidecar, cleanMarkup, readMarkup, writeMarkup, describeRegions, markupPrompt };
