'use strict';

// Drawing paper: ISO 5457 sheet and zones, ISO 7200 title block, ISO 3098 lettering, ISO 128-2 lines, and the SVG and DXF writers.
// All coordinates are paper millimetres from the top left corner. cad-drawing.ts decides what goes on the sheet.

const fs = require('node:fs');
const path = require('node:path');

type Pt = [number, number];
type Style = 'solid' | 'dash' | 'chain' | 'chain2';
interface Mark { t: 'line' | 'arc' | 'fill' | 'text' | 'image'; layer: string; pts?: Pt[]; loops?: Pt[][]; c?: Pt; r?: number; from?: number; to?: number; w?: number; style?: Style; color?: string; at?: Pt; text?: string; h?: number; turn?: boolean; anchor?: 'start' | 'middle' | 'end'; href?: string; box?: number[] }

const SIZES: Record<string, Pt> = { A4: [210, 297], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] };
const INK = '#000000';

/** Widths from the font file itself, so a text box is what the PDF will show. */
class Lettering {
  file = path.join(__dirname, 'osifont.ttf'); // beside the program in the source and in the packed module
  bytes: Buffer;
  em = 2048;
  cap = 1510;
  private glyph = new Map<number, number>();
  private advance: number[] = [];
  constructor() {
    const b: Buffer = this.bytes = fs.readFileSync(this.file), tables = new Map<string, number>();
    for (let i = 0; i < b.readUInt16BE(4); i++) tables.set(b.toString('latin1', 12 + i * 16, 16 + i * 16), b.readUInt32BE(20 + i * 16));
    const n = b.readUInt16BE(tables.get('hhea')! + 34), hmtx = tables.get('hmtx')!, cmap = tables.get('cmap')!;
    for (let i = 0; i < n; i++) this.advance.push(b.readUInt16BE(hmtx + i * 4));
    for (let i = 0; i < b.readUInt16BE(cmap + 2); i++) {
      const s = cmap + b.readUInt32BE(cmap + 8 + i * 8);
      if (b.readUInt16BE(s) !== 4) continue;
      const seg = b.readUInt16BE(s + 6) / 2;
      for (let k = 0; k < seg; k++) {
        const end = b.readUInt16BE(s + 14 + k * 2), start = b.readUInt16BE(s + 16 + (seg + k) * 2), delta = b.readUInt16BE(s + 16 + (2 * seg + k) * 2), at = s + 16 + (3 * seg + k) * 2, range = b.readUInt16BE(at);
        for (let c = start; c <= end && c < 0xffff; c++) this.glyph.set(c, range ? b.readUInt16BE(at + range + (c - start) * 2) : (c + delta) & 0xffff);
      }
    }
  }
  has(ch: string) { return Boolean(this.glyph.get(ch.codePointAt(0)!)); }
  width(text: string, h: number) { let sum = 0; for (const ch of letters(text)) sum += this.advance[Math.min(this.glyph.get(ch.codePointAt(0)!) || 0, this.advance.length - 1)] || 0; return sum / this.cap * h; }
  size(h: number) { return h * this.em / this.cap; }
}
// osifont has none of these; without the swap the browser would set them in another typeface.
const letters = (text: string) => text.replace(/[−‐‑‒]/g, '–').replace(/…/g, '...').replace(/[„“”]/g, '"').replace(/[\u2009\u202f]/g, '\u00a0');
let lettering: Lettering | null = null;
const font = () => (lettering ||= new Lettering());

class Paper {
  marks: Mark[] = [];
  w: number; h: number; wide: number; thin: number; size: string;
  constructor(size: string) {
    if (!SIZES[size]) throw new Error(`Sheet size ${size} is not one of ${Object.keys(SIZES).join(', ')}.`);
    [this.w, this.h] = SIZES[size]; this.size = size;
    this.wide = size === 'A0' || size === 'A1' ? 0.7 : 0.5; this.thin = this.wide / 2; // ISO 128-2 line groups 0,7 and 0,5
  }
  line(pts: Pt[], w = this.thin, layer = 'DIM', style: Style = 'solid', color = INK) { this.marks.push({ t: 'line', pts, w, layer, style, color }); }
  arc(c: Pt, r: number, from: number, to: number, w = this.thin, layer = 'DIM', style: Style = 'solid') { this.marks.push({ t: 'arc', c, r, from, to, w, layer, style, color: INK }); }
  circle(c: Pt, r: number, w = this.thin, layer = 'DIM', style: Style = 'solid') { this.arc(c, r, 0, 360, w, layer, style); }
  fill(loops: Pt[][], color = INK, layer = 'DIM') { this.marks.push({ t: 'fill', loops, color, layer }); }
  text(text: string, at: Pt, h = 3.5, anchor: Mark['anchor'] = 'start', turn = false, layer = 'TEXT', color = INK) { this.marks.push({ t: 'text', text: letters(text), at, h, anchor, turn, layer, color }); }
  image(href: string, box: number[]) { this.marks.push({ t: 'image', href, box, layer: 'IMAGE' }); }
  rect(x: number, y: number, w: number, h: number, lw = this.thin, layer = 'FRAME') { this.line([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], lw, layer); }
  /** Filled 15 degree arrow with its tip at `tip`, pointing along (dx, dy). */
  arrow(tip: Pt, dx: number, dy: number, len = this.wide * 7, layer = 'DIM') {
    const n = Math.hypot(dx, dy) || 1, ux = dx / n, uy = dy / n, half = len * Math.tan(Math.PI / 24), bx = tip[0] - ux * len, by = tip[1] - uy * len;
    this.fill([[tip, [bx - uy * half, by + ux * half], [bx + uy * half, by - ux * half]]], INK, layer);
  }
}

/** x, y, width, height that a text covers. */
function textBox(m: Mark): number[] {
  const w = font().width(m.text!, m.h!), back = m.anchor === 'middle' ? w / 2 : m.anchor === 'end' ? w : 0, [x, y] = m.at!;
  return m.turn ? [x - m.h!, y - w + back, m.h! * 1.0, w] : [x - back, y - m.h!, w, m.h!];
}

const WORDS: Record<string, Record<string, string>> = {
  de: { owner: 'Gesetzlicher Eigentümer', department: 'Verantwortl. Abt.', reference: 'Technische Referenz', creator: 'Erstellt durch', approver: 'Genehmigt von', type: 'Dokumentenart', status: 'Dokumentenstatus', title: 'Titel, zusätzlicher Titel', number: 'Sachnummer', revision: 'Änd.', date: 'Ausgabedatum', lang: 'Spr.', sheet: 'Blatt', scale: 'Maßstab', tolerances: 'Allgemeintoleranzen', surface: 'Oberflächen', edges: 'Kanten ISO 13715', material: 'Werkstoff', mass: 'Masse', part: 'Teilzeichnung', assembly: 'Baugruppenzeichnung', draft: 'Entwurf',
    pos: 'Pos.', qty: 'Menge', name: 'Benennung', spec: 'Sachnummer / Norm', group: 'Baugruppe', groups: 'Baugruppen', step: 'Schritt', item: 'Pos.', bend: 'Biegelinie', flat: 'Abwicklung', note: 'Bemerkung' },
  en: { owner: 'Legal owner', department: 'Responsible dept.', reference: 'Technical reference', creator: 'Created by', approver: 'Approved by', type: 'Document type', status: 'Document status', title: 'Title, supplementary title', number: 'Identification no.', revision: 'Rev.', date: 'Date of issue', lang: 'Lang.', sheet: 'Sheet', scale: 'Scale', tolerances: 'General tolerances', surface: 'Surface texture', edges: 'Edges ISO 13715', material: 'Material', mass: 'Mass', part: 'Part drawing', assembly: 'Assembly drawing', draft: 'Draft',
    pos: 'Item', qty: 'Qty', name: 'Name', spec: 'Reference / standard', group: 'Subassembly', groups: 'Subassemblies', step: 'Step', item: 'Item', bend: 'bend line', flat: 'Flat pattern', note: 'Remark' },
};

/** Border, grid reference zones, centring marks and size mark after ISO 5457. */
function drawFrame(p: Paper) {
  const { w, h } = p, box = [20, 10, w - 30, h - 20];
  p.rect(box[0], box[1], box[2], box[3], 0.7);
  p.rect(15, 5, w - 20, h - 10, 0.35);
  const right = box[0] + box[2], bottom = box[1] + box[3], cx = w / 2, cy = h / 2, onlyTopRight = p.size === 'A4';
  for (const [a, b] of [[[cx, 5], [cx, 15]], [[cx, h - 5], [cx, onlyTopRight ? h - 10 : h - 15]], [[15, cy], [25, cy]], [[w - 5, cy], [w - 15, cy]]] as Pt[][]) p.line([a, b], 0.7, 'FRAME');
  const zones = (from: number, to: number, mid: number) => { const at: number[] = []; for (let k = mid; k > from + 1; k -= 50) at.unshift(k); for (let k = mid + 50; k < to - 1; k += 50) at.push(k); return [from, ...at, to]; };
  const cols = zones(box[0], right, cx), rows = zones(box[1], bottom, cy), letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  cols.forEach((x, i) => {
    if (i && i < cols.length - 1 && x !== cx) { p.line([[x, 5], [x, 10]], 0.35, 'FRAME'); if (!onlyTopRight) p.line([[x, h - 10], [x, h - 5]], 0.35, 'FRAME'); }
    if (i) { const m = (x + cols[i - 1]) / 2; p.text(String(i), [m, 9.25], 3.5, 'middle', false, 'FRAME'); if (!onlyTopRight) p.text(String(i), [m, h - 5.75], 3.5, 'middle', false, 'FRAME'); }
  });
  rows.forEach((y, i) => {
    if (i && i < rows.length - 1 && y !== cy) { p.line([[w - 10, y], [w - 5, y]], 0.35, 'FRAME'); if (!onlyTopRight) p.line([[15, y], [20, y]], 0.35, 'FRAME'); }
    if (i) { const m = (y + rows[i - 1]) / 2 + 1.75; p.text(letters[i - 1], [w - 7.5, m], 3.5, 'middle', false, 'FRAME'); if (!onlyTopRight) p.text(letters[i - 1], [17.5, m], 3.5, 'middle', false, 'FRAME'); }
  });
  p.text(p.size, [w - 10, h - 1], 3.5, 'end', false, 'FRAME');
  return { x: box[0], y: box[1], w: box[2], h: box[3] };
}

/** First-angle symbol, ISO 5456-2: the cone from the side, then its left view to the right. */
function projectionSymbol(p: Paper, x: number, y: number, h: number) {
  const r = h / 2, s = h / 4, len = h * 1.1, cx = x + len + h * 0.95;
  p.line([[x, y - s], [x + len, y - r], [x + len, y + r], [x, y + s], [x, y - s]], 0.35, 'FRAME');
  p.circle([cx, y], r, 0.35, 'FRAME'); p.circle([cx, y], s, 0.35, 'FRAME');
  p.line([[x - 1, y], [x + len + 1, y]], 0.18, 'FRAME', 'chain');
  p.line([[cx - r - 1, y], [cx + r + 1, y]], 0.18, 'FRAME', 'chain'); p.line([[cx, y - r - 1], [cx, y + r + 1]], 0.18, 'FRAME', 'chain');
}

/** Surface texture symbol with its foot at `at`; `bar` closes it for "material removal required". */
function surfaceSymbol(p: Paper, at: Pt, text: string, h = 3.5) {
  const [x, y] = at, t = Math.tan(Math.PI / 6), low = h * 1.4, high = h * 3, w = font().width(text, h), none = /^\s*(roh|as received)/i.test(text);
  p.line([[x - low * t, y - low], [x, y], [x + high * t, y - high], [x + high * t + w + 2, y - high]], 0.35, 'SYMBOL');
  if (none) p.circle([x, y - low * 0.68], low * 0.3, 0.35, 'SYMBOL'); else p.line([[x - low * t, y - low], [x + low * t, y - low]], 0.35, 'SYMBOL');
  p.text(text, [x + high * t + 1, y - high + h + 1], h, 'start', false, 'SYMBOL');
  return { left: low * t, width: low * t + high * t + w + 2, height: high };
}

function edgeSymbol(p: Paper, x: number, y: number, text: string, inside: boolean) {
  p.line(inside ? [[x, y - 5], [x, y], [x + 5, y]] : [[x, y + 0], [x, y - 5], [x + 5, y - 5]], 0.35, 'SYMBOL');
  p.line(inside ? [[x, y], [x - 2.5, y + 2]] : [[x, y - 5], [x - 2.5, y - 6.5]], 0.25, 'SYMBOL');
  p.text(text, [x + 1.2, inside ? y - 1 : y - 0.6], 3.5, 'start', false, 'SYMBOL');
}

/** 180 mm wide title block with the ISO 7200 fields, and above it the technical data of the drawing. Returns its box. */
function drawTitleBlock(p: Paper, area: { x: number; y: number; w: number; h: number }, t: any, lang: string, problem: (rule: string, text: string) => void) {
  const word = WORDS[lang] || WORDS.en, x0 = area.x + area.w - 180, y0 = area.y + area.h - 40, data = 14;
  const cell = (x: number, y: number, w: number, h: number, label: string, value: string, size = 3.5) => {
    p.rect(x0 + x, y0 + y, w, h, 0.35);
    p.text(label, [x0 + x + 1, y0 + y + 3.1], 2.5, 'start', false, 'FRAME');
    if (!value) return;
    let s = size; while (s > 2.5 && font().width(value, s) > w - 2) s = s > 5 ? 5 : s > 3.5 ? 3.5 : 2.5;
    if (font().width(value, s) > w - 2) problem('title-block', `"${value}" is longer than its field (${label}).`);
    p.text(value, [x0 + x + 1, y0 + y + h - 1.3], s, 'start', false, 'FRAME');
  };
  cell(0, 0, 32, 9, word.department, t.department || ''); cell(32, 0, 40, 9, word.reference, t.reference || ''); cell(72, 0, 50, 9, word.creator, t.creator || ''); cell(122, 0, 58, 9, word.approver, t.approver || '');
  cell(0, 9, 72, 31, word.owner, t.logo ? '' : t.owner || '', 5);
  if (t.logo) {
    const b = fs.readFileSync(t.logo), png = b.subarray(1, 4).toString() === 'PNG';
    if (!png) throw new Error('title.logo must be a PNG.');
    const k = Math.min(60 / b.readUInt32BE(16), 16 / b.readUInt32BE(20)), w = b.readUInt32BE(16) * k, h = b.readUInt32BE(20) * k;
    p.image(`data:image/png;base64,${b.toString('base64')}`, [x0 + 2, y0 + 15.5, w, h]);
    p.text(t.owner || '', [x0 + 1, y0 + 38.5], 3.5, 'start', false, 'FRAME');
  }
  cell(72, 9, 62, 9, word.type, t.type || ''); cell(134, 9, 46, 9, word.status, t.status || word.draft);
  p.rect(x0 + 72, y0 + 18, 62, 22, 0.35); p.text(word.title, [x0 + 73, y0 + 21.1], 2.5, 'start', false, 'FRAME');
  const big = font().width(t.title || '', 5) > 60 ? 3.5 : 5; p.text(t.title || '', [x0 + 73, y0 + (t.subtitle ? 30 : 33)], big, 'start', false, 'FRAME');
  if (font().width(t.title || '', big) > 60) problem('title-block', `The title "${t.title}" does not fit; move part of it to subtitle.`);
  if (t.subtitle) { p.text(t.subtitle, [x0 + 73, y0 + 37.5], 3.5, 'start', false, 'FRAME'); if (font().width(t.subtitle, 3.5) > 60) problem('title-block', `The subtitle "${t.subtitle}" does not fit.`); }
  cell(134, 18, 46, 12, word.number, t.number || '', 5);
  cell(134, 30, 7.5, 10, word.revision, t.revision || ''); cell(141.5, 30, 22.5, 10, word.date, t.date || ''); cell(164, 30, 7.5, 10, word.lang, lang); cell(171.5, 30, 8.5, 10, word.sheet, `${t.sheet}/${t.sheets}`);
  // Technical data strip
  const wide = t.assembly ? [40, 34, 106] : [31, 34, 38, 33, 28, 16]; let x = 0;
  const strip = (i: number, label: string) => { const at = x; p.rect(x0 + x, y0 - data, wide[i], data, 0.35); p.text(label, [x0 + x + 1, y0 - data + 3.1], 2.5, 'start', false, 'FRAME'); x += wide[i]; return x0 + at; };
  const put = (i: number, label: string, value: string) => { const at = strip(i, label), lines = String(value || '').split('\n'); lines.forEach((l, k) => { const s = font().width(l, 3.5) > wide[i] - 2 ? 2.5 : 3.5; if (font().width(l, s) > wide[i] - 2) problem('title-block', `"${l}" is longer than its field (${label}).`); p.text(l, [at + 1, y0 - 1.4 - (lines.length - 1 - k) * 4.8], s, 'start', false, 'FRAME'); }); };
  let at = strip(0, word.scale); p.text(t.scale, [at + 1, y0 - 1.6], 5, 'start', false, 'FRAME'); projectionSymbol(p, at + wide[0] - 14.5, y0 - 5, 5);
  put(1, word.tolerances, t.tolerances);
  if (t.assembly) put(2, word.note, t.note || '');
  else {
    at = strip(2, word.surface); if (t.surface) { p.text('', [at, y0], 3.5); surfaceSymbol(p, [at + 5, y0 - 0.8], t.surface, 2.5); }
    at = strip(3, word.edges); if (t.edges) { edgeSymbol(p, at + 5, y0 - 1.6, t.edges[0], false); if (t.edges[1]) edgeSymbol(p, at + 20, y0 - 3, t.edges[1], true); }
    put(4, word.material, t.material); put(5, word.mass, t.mass);
  }
  p.rect(x0, y0 - data, 180, 40 + data, 0.7);
  for (const f of ['owner', 'number', 'date', 'title', 'creator', 'approver']) if (!t[f] && !(f === 'owner' && t.logo)) problem('title-block', `ISO 7200 needs title.${f}. It stays empty until a person fills it in.`);
  return { x: x0, y: y0 - data, w: 180, h: 40 + data };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const n = (v: number) => String(Math.round(v * 1000) / 1000);
const dashes = (style: Style | undefined, w: number) => {
  const d = Math.max(w, 0.18);
  return style === 'dash' ? [12 * d, 3 * d] : style === 'chain' ? [24 * d, 3 * d, d, 3 * d] : style === 'chain2' ? [24 * d, 3 * d, d, 3 * d, d, 3 * d] : null;
};

function toSvg(p: Paper, embed = true): string {
  const out = p.marks.map((m) => {
    const look = m.t === 'line' || m.t === 'arc' ? ` fill="none" stroke="${m.color}" stroke-width="${n(m.w!)}"${m.style && m.style !== 'solid' ? ` stroke-dasharray="${dashes(m.style, m.w!)!.map(n).join(' ')}"` : ''}` : '';
    if (m.t === 'line') return `<path d="M${m.pts!.map((q) => `${n(q[0])} ${n(q[1])}`).join('L')}"${look}/>`;
    if (m.t === 'arc') {
      if (m.to! - m.from! > 359.99) return `<circle cx="${n(m.c![0])}" cy="${n(m.c![1])}" r="${n(m.r!)}"${look}/>`;
      const at = (deg: number) => `${n(m.c![0] + m.r! * Math.cos(deg * Math.PI / 180))} ${n(m.c![1] - m.r! * Math.sin(deg * Math.PI / 180))}`;
      return `<path d="M${at(m.from!)}A${n(m.r!)} ${n(m.r!)} 0 ${m.to! - m.from! > 180 ? 1 : 0} 0 ${at(m.to!)}"${look}/>`;
    }
    if (m.t === 'fill') return `<path d="${m.loops!.map((l) => `M${l.map((q) => `${n(q[0])} ${n(q[1])}`).join('L')}Z`).join('')}" fill="${m.color}" fill-rule="evenodd"/>`;
    if (m.t === 'image') return `<image href="${m.href}" x="${n(m.box![0])}" y="${n(m.box![1])}" width="${n(m.box![2])}" height="${n(m.box![3])}" preserveAspectRatio="none"/>`;
    return m.text ? `<text x="${n(m.at![0])}" y="${n(m.at![1])}" font-size="${n(font().size(m.h!))}"${m.anchor === 'start' ? '' : ` text-anchor="${m.anchor}"`}${m.color === INK ? '' : ` fill="${m.color}"`}${m.turn ? ` transform="rotate(-90 ${n(m.at![0])} ${n(m.at![1])})"` : ''}>${esc(m.text)}</text>` : '';
  });
  const face = embed ? `<style>@font-face{font-family:osifont;src:url(data:font/ttf;base64,${font().bytes.toString('base64')})}</style>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${p.w}mm" height="${p.h}mm" viewBox="0 0 ${p.w} ${p.h}" font-family="osifont" style="font-kerning:none" stroke-linecap="butt" stroke-linejoin="round">${face}<rect width="${p.w}" height="${p.h}" fill="#fff"/>${out.join('\n')}</svg>`;
}

/** AutoCAD R12 DXF, 1:1 in paper millimetres, one layer per kind of line. Images (assembly colours) are left out. */
function toDxf(p: Paper): string {
  const o: (string | number)[] = [], g = (...v: (string | number)[]) => o.push(...v), y = (v: number) => n(p.h - v), linetype: Record<string, string> = { solid: 'CONTINUOUS', dash: 'DASHED', chain: 'CHAIN', chain2: 'CHAIN2' };
  const layers = [...new Set(p.marks.map((m) => m.layer))];
  g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4, 9, '$EXTMIN', 10, 0, 20, 0, 9, '$EXTMAX', 10, p.w, 20, p.h, 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 4, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, '', 72, 65, 73, 0, 40, 0);
  for (const s of ['dash', 'chain', 'chain2'] as Style[]) { const d = dashes(s, p.thin)!; g(0, 'LTYPE', 2, linetype[s], 70, 0, 3, '', 72, 65, 73, d.length, 40, n(d.reduce((a, b) => a + b, 0))); d.forEach((v, i) => g(49, n(i % 2 ? -v : v))); }
  g(0, 'ENDTAB', 0, 'TABLE', 2, 'LAYER', 70, layers.length); for (const l of layers) g(0, 'LAYER', 2, l, 70, 0, 62, 7, 6, 'CONTINUOUS');
  g(0, 'ENDTAB', 0, 'TABLE', 2, 'STYLE', 70, 1, 0, 'STYLE', 2, 'ISO3098', 70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, 3.5, 3, 'osifont.ttf', 4, '', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  const encode = (s: string) => [...s].map((c) => (c === '⌀' || c === 'Ø' ? '%%c' : c === '°' ? '%%d' : c === '±' ? '%%p' : c.codePointAt(0)! > 126 ? `\\U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` : c)).join('');
  for (const m of p.marks) {
    if (m.t === 'line') {
      if (m.pts!.length === 2) g(0, 'LINE', 8, m.layer, 6, linetype[m.style || 'solid'], 10, n(m.pts![0][0]), 20, y(m.pts![0][1]), 11, n(m.pts![1][0]), 21, y(m.pts![1][1]));
      else { g(0, 'POLYLINE', 8, m.layer, 6, linetype[m.style || 'solid'], 66, 1, 70, 0); for (const q of m.pts!) g(0, 'VERTEX', 8, m.layer, 10, n(q[0]), 20, y(q[1])); g(0, 'SEQEND', 8, m.layer); }
    } else if (m.t === 'arc') g(0, m.to! - m.from! > 359.99 ? 'CIRCLE' : 'ARC', 8, m.layer, 6, linetype[m.style || 'solid'], 10, n(m.c![0]), 20, y(m.c![1]), 40, n(m.r!), ...(m.to! - m.from! > 359.99 ? [] : [50, n(m.from! % 360), 51, n(m.to! % 360)]));
    else if (m.t === 'fill' && m.color === INK && m.loops!.length === 1 && m.loops![0].length === 3) { const [a, b, c] = m.loops![0]; g(0, 'SOLID', 8, m.layer, 10, n(a[0]), 20, y(a[1]), 11, n(b[0]), 21, y(b[1]), 12, n(c[0]), 22, y(c[1]), 13, n(c[0]), 23, y(c[1])); }
    else if (m.t === 'text' && m.text) { const [x, v] = m.at!; g(0, 'TEXT', 8, m.layer, 10, n(x), 20, y(v), 40, n(m.h!), 1, encode(m.text), 7, 'ISO3098', 50, m.turn ? 90 : 0, ...(m.anchor === 'start' ? [] : [72, m.anchor === 'middle' ? 1 : 2, 11, n(x), 21, y(v)])); }
  }
  g(0, 'ENDSEC', 0, 'EOF');
  return `${o.join('\n')}\n`;
}

module.exports = { Paper, SIZES, WORDS, INK, font, textBox, drawFrame, drawTitleBlock, surfaceSymbol, toSvg, toDxf };
