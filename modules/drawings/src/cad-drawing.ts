'use strict';

// `clanker-preview drawing`: ISO/DIN sheets from the STEP of any CAD program. cad_geometry.py reads the exact geometry, the drawing
// file (JSON, see skills/clanker-controller/drawings.md) says what matters, and this file places, measures and checks it.
// Every number on the sheet is measured on the model; the drawing file only names where to measure.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { Paper, WORDS, font, textBox, drawFrame, drawTitleBlock, surfaceSymbol, toSvg, toDxf } = require('./cad-sheet.ts');

type Pt = [number, number];
type V3 = [number, number, number];
interface Finding { level: 'error' | 'warn'; rule: string; text: string }
interface View { id: string; spec: any; scale: number; label: string; dir: V3; axes: [V3, V3, V3]; geo: any; box: number[]; ox: number; oy: number; slot?: string; bands: Record<string, number>; cuts: { id: string; pts: Pt[]; look: Pt }[] }

// ISO 5455
const SCALES = [50, 20, 10, 5, 2, 1, 1 / 2, 1 / 5, 1 / 10, 1 / 20, 1 / 50, 1 / 100, 1 / 200];
const LOOKS: Record<string, V3> = { front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1], iso: [1, -1, 0.82], 'iso-left': [-1, -1, 0.82], 'iso-back': [1, 1, 0.82], 'iso-below': [1, -1, -0.82] };
// First-angle places after ISO 5456-2, as column and row around the front view.
const SLOTS: Record<string, Pt> = { front: [0, 0], top: [0, 1], bottom: [0, -1], left: [1, 0], right: [-1, 0], back: [2, 0] };
const TINTS = ['#a9c9ea', '#f7c58b', '#b3dcb0', '#d3bde8', '#f3e08a', '#f2aea6', '#a5d9d6', '#d9c3a5'];
const GHOST = '#e9ebed';
const SYMBOLS: Record<string, string> = { position: '⌖', flatness: '⏥', perpendicularity: '⟂', parallelism: '∥', angularity: '∠', roundness: '○', cylindricity: '⌭', line: '⌒', surface: '⌓', runout: '↗', totalrunout: '⌰', coaxiality: '◎', symmetry: '⌯', straightness: '⏤' };

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const rad = (d: number) => d * Math.PI / 180;

function parseScale(s: any): number {
  if (typeof s === 'number') return s;
  const m = /^(\d+(?:[.,]\d+)?)\s*:\s*(\d+(?:[.,]\d+)?)$/.exec(String(s)), num = (x: string) => Number(x.replace(',', '.'));
  if (!m) throw new Error(`Scale "${s}" is not written like 1:2.`);
  return num(m[1]) / num(m[2]);
}
const scaleText = (s: number) => (s >= 1 ? `${Number(s.toFixed(2))}:1` : `1:${Number((1 / s).toFixed(2))}`);

function lookOf(look: any): V3 {
  if (Array.isArray(look)) return unit(look as V3);
  const axis = /^([+-]?)([xyz])$/.exec(String(look));
  if (axis) return [0, 1, 2].map((i) => (i === 'xyz'.indexOf(axis[2]) ? (axis[1] === '-' ? -1 : 1) : 0)) as V3;
  if (!LOOKS[look]) throw new Error(`View direction "${look}" is not one of ${Object.keys(LOOKS).join(', ')}, an axis like -x, or a vector.`);
  return unit(LOOKS[look]);
}
const upOf = (d: V3, up?: V3): V3 => up || (Math.abs(d[2]) > 0.999 ? [0, d[2] > 0 ? 1 : -1, 0] : [0, 0, 1]);
function axesOf(d: V3, up?: V3): [V3, V3, V3] { const u = unit(cross(upOf(d, up), d)); return [u, cross(d, u), d]; }

// --- running cad ------------------------------------------------------------------------------------------------------------------
const SCRIPT = path.join(__dirname, 'cad_geometry.py'); // beside the program in the source and in the packed module
function geometry(request: any): Promise<any> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drawing-')), ask = path.join(dir, 'ask.json'), answer = path.join(dir, 'answer.json');
  fs.writeFileSync(ask, JSON.stringify(request));
  const once = () => new Promise<{ code: number | null; text: string }>((done, fail) => {
    const run = spawn('cad', ['run', SCRIPT, ask, answer], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = ''; for (const s of [run.stdout, run.stderr]) s.on('data', (d: Buffer) => { text = (text + d).slice(-20000); });
    run.on('error', (e: Error) => fail(new Error(`Install text-to-cad (uv tool install cad). ${e.message}`)));
    run.on('close', (code: number | null) => done({ code, text }));
  });
  return (async () => {
    try {
      let r = await once();
      if (r.code && /server is not running/i.test(r.text)) { spawnSync('cad', ['server', 'start'], { windowsHide: true }); r = await once(); }
      if (r.code || !fs.existsSync(answer)) throw new Error(`The geometry could not be read: ${r.text.trim().split('\n').slice(-2).join(' ')}`);
      return JSON.parse(fs.readFileSync(answer, 'utf8'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  })();
}

/** Tests put prepared answers here, so the sheet can be checked without cad. */
const engine = { geometry };

// --- what is already on the paper ------------------------------------------------------------------------------------------------
const LINES = 1, TEXT = 2, KEEP = 4, HATCH = 8, LEADER = 16, VIEW = 32;
class Used {
  w: number; h: number; g: Uint8Array;
  constructor(p: any) { this.w = Math.ceil(p.w * 2); this.h = Math.ceil(p.h * 2); this.g = new Uint8Array(this.w * this.h); }
  box([x, y, w, h]: number[], bit: number) { for (let j = Math.max(0, Math.floor(y * 2)); j < Math.min(this.h, Math.ceil((y + h) * 2)); j++) for (let i = Math.max(0, Math.floor(x * 2)); i < Math.min(this.w, Math.ceil((x + w) * 2)); i++) this.g[j * this.w + i] |= bit; }
  path(pts: Pt[], bit: number) { for (let k = 1; k < pts.length; k++) this.walk(pts[k - 1], pts[k], (i) => { this.g[i] |= bit; }); }
  walk(a: Pt, b: Pt, see: (i: number) => void) { const m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2.5)); let last = -1; for (let s = 0; s <= m; s++) { const x = Math.floor((a[0] + (b[0] - a[0]) * s / m) * 2), y = Math.floor((a[1] + (b[1] - a[1]) * s / m) * 2), i = y * this.w + x; if (x >= 0 && y >= 0 && x < this.w && y < this.h && i !== last) { see(i); last = i; } } }
  count([x, y, w, h]: number[], bits: number) { let c = 0; for (let j = Math.floor(y * 2); j < Math.ceil((y + h) * 2); j++) for (let i = Math.floor(x * 2); i < Math.ceil((x + w) * 2); i++) c += i < 0 || j < 0 || i >= this.w || j >= this.h ? 1 : this.g[j * this.w + i] & bits ? 1 : 0; return c; }
  crossed(a: Pt, b: Pt, bits: number) { let c = 0, on = false; this.walk(a, b, (i) => { const now = Boolean(this.g[i] & bits); if (now && !on) c++; on = now; }); return c; }
}

class Sheet {
  p: any; used: Used; area: any; block: any; views: View[] = []; findings: Finding[]; lang: string; origin: V3; features: any; dims: { axis: string; from: number; to: number; view: string }[] = [];
  sized = new Set<any>(); radii = new Set<number>(); placed: { x: Set<number>; y: Set<number>; z: Set<number> } = { x: new Set(), y: new Set(), z: new Set() }; leaders: Pt[][] = [];
  constructor(size: string, lang: string, origin: V3, findings: Finding[], features: any) { this.p = new Paper(size); this.used = new Used(this.p); this.lang = lang; this.origin = origin; this.findings = findings; this.features = features; }
  say(level: Finding['level'], rule: string, text: string) { if (!this.findings.some((f) => f.text === text)) this.findings.push({ level, rule, text }); }
  number(v: number, digits = 2) { const s = String(Number(v.toFixed(digits))).replace('-', '−'); return this.lang === 'en' ? s : s.replace('.', ','); }
  at(v: View, q: Pt): Pt { return [v.ox + q[0] * v.scale, v.oy - q[1] * v.scale]; }
}

/** The curves of a view as polylines in model millimetres. */
function polyline(c: any[]): Pt[] {
  if (c[0] === 'l') return [[c[1], c[2]], [c[3], c[4]]];
  if (c[0] === 'p') return c[1];
  const m = Math.max(2, Math.ceil((c[5] - c[4]) / 6)); return Array.from({ length: m + 1 }, (_, i) => { const t = rad(c[4] + (c[5] - c[4]) * i / m); return [c[1] + c[3] * Math.cos(t), c[2] + c[3] * Math.sin(t)] as Pt; });
}
function boxOf(lists: Pt[][]) { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const l of lists) for (const [x, y] of l) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); } return b; }

// --- views ---------------------------------------------------------------------------------------------------------------------------
function readView(spec: any, parents: View[], origin: V3): { request: any; view: any } {
  const shift = (q: V3): V3 => [q[0] + origin[0], q[1] + origin[1], q[2] + origin[2]];
  if (spec.detail) return { request: null, view: { spec } };
  if (spec.flat) return { request: { id: spec.id, file: spec.flat }, view: { spec, dir: [0, 0, 1], axes: axesOf([0, 0, 1]) } };
  // Views line up with the first one: seen from above or below, the edge next to it is the same edge.
  const main = parents[0]?.axes, level = (d: V3): V3 => { if (spec.up) return spec.up; if (!main) return upOf(d); const k = dot(d, main[1]); return Math.abs(k) < 1e-6 ? main[1] : Math.abs(k) > 0.9999 ? main[2].map((x) => -x * Math.sign(k)) as V3 : upOf(d); };
  if (!spec.cut) { const dir = lookOf(spec.look || spec.id), up = Math.max(...dir.map(Math.abs)) > 0.9999 ? level(dir) : upOf(dir, spec.up); return { request: { id: spec.id, dir, up, hidden: Boolean(spec.hidden) }, view: { spec, dir, axes: axesOf(dir, up) } }; }
  const axis = ['x', 'y', 'z'].find((a) => typeof spec.cut[a] === 'number'), k = axis ? 'xyz'.indexOf(axis) : -1;
  const parent = parents.find((v) => (spec.of ? v.id === spec.of : k >= 0 && Math.abs(v.dir[k]) < 1e-6));
  if (!parent) throw new Error(`Section ${spec.id} needs "of": the view that shows its cutting line.`);
  let line: V3[], normal: V3;
  if (axis) {
    normal = [0, 0, 0]; normal[k] = 1; const along = unit(cross(parent.dir, normal)), p: V3 = [0, 0, 0]; p[k] = spec.cut[axis] + origin[k];
    line = [p, [p[0] + along[0], p[1] + along[1], p[2] + along[2]]];
  } else { line = spec.cut.map(shift); if (line.length < 2) throw new Error(`Section ${spec.id}: the cutting line needs two points or more.`); const s: V3 = [0, 1, 2].map((i) => line[1][i] - line[0][i]) as V3; normal = unit(cross(s, parent.dir)); if (line.some((q, i) => i && Math.abs(dot(unit([q[0] - line[i - 1][0], q[1] - line[i - 1][1], q[2] - line[i - 1][2]]), unit(s)) % 1) > 1e-6)) throw new Error(`Section ${spec.id}: a stepped cutting line turns by 90° only.`); }
  // Seen so that the section lands on its first-angle place: right of or below the view that shows the line.
  let dir = spec.look ? lookOf(spec.look) : normal;
  if (!spec.look) { const [u, v] = parent.axes; const x = dot(dir, u), y = dot(dir, v); if (Math.abs(x) > Math.abs(y) ? x > 0 : y < 0) dir = [-dir[0], -dir[1], -dir[2]]; }
  const up = level(dir); return { request: { id: spec.id, dir, up, cut: line, cutDir: parent.dir, hidden: Boolean(spec.hidden) }, view: { spec, dir, axes: axesOf(dir, up), line, cutDir: parent.dir, parent: parent.id } };
}

function clipDetail(view: any, parent: View, origin: V3) {
  const { at, r } = view.spec.detail, q: V3 = [at[0] + origin[0], at[1] + origin[1], at[2] + origin[2]], c: Pt = [dot(q, parent.axes[0]), dot(q, parent.axes[1])];
  const inside = (p: Pt) => Math.hypot(p[0] - c[0], p[1] - c[1]) <= r, hit = (a: Pt, b: Pt): number[] => {
    const dx = b[0] - a[0], dy = b[1] - a[1], fx = a[0] - c[0], fy = a[1] - c[1], A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), D = B * B - 4 * A * (fx * fx + fy * fy - r * r);
    return D <= 0 || !A ? [] : [(-B - Math.sqrt(D)) / 2 / A, (-B + Math.sqrt(D)) / 2 / A].filter((t) => t > 0 && t < 1);
  };
  const clip = (cs: any[]) => cs.flatMap((k) => {
    if (k[0] === 'a' && Math.hypot(k[1] - c[0], k[2] - c[1]) + k[3] <= r) return [k];
    const out: any[] = []; let run: Pt[] = [];
    const pts = polyline(k); for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], cuts = [0, ...hit(a, b), 1]; for (let j = 1; j < cuts.length; j++) { const p = (t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], m = p((cuts[j - 1] + cuts[j]) / 2); if (inside(m)) { if (!run.length) run.push(p(cuts[j - 1])); run.push(p(cuts[j])); } else if (run.length) { out.push(['p', run]); run = []; } } }
    if (run.length > 1) out.push(['p', run]);
    return k[0] === 'l' ? out.map((o) => ['l', ...o[1][0], ...o[1].at(-1)]) : k[0] === 'a' ? out.map((o) => { const ang = (p: Pt) => (Math.atan2(p[1] - k[2], p[0] - k[1]) * 180 / Math.PI + 360) % 360, a = ang(o[1][0]); return ['a', k[1], k[2], k[3], a, a + (ang(o[1].at(-1)) - a + 360) % 360]; }) : out;
  });
  const g = parent.geo; Object.assign(view, { dir: parent.dir, axes: parent.axes, clip: { c, r }, geo: { visible: clip(g.visible), hidden: [], bends: [], cuts: g.cuts } });
}

function hatch(loops: Pt[][], pitch: number, clip?: { c: Pt; r: number }, lean = 1): Pt[][] {
  const turn = (p: Pt): Pt => [(p[0] + lean * p[1]) * Math.SQRT1_2, (p[1] - lean * p[0]) * Math.SQRT1_2], back = (p: Pt): Pt => [(p[0] - lean * p[1]) * Math.SQRT1_2, (p[1] + lean * p[0]) * Math.SQRT1_2];
  const ls = loops.map((l) => l.map(turn)), b = boxOf(ls), out: Pt[][] = [], c = clip && turn(clip.c);
  for (let y = Math.ceil(b[1] / pitch) * pitch; y < b[3]; y += pitch) {
    const xs: number[] = [], yy = y + 1e-7; for (const l of ls) for (let i = 0; i < l.length; i++) { const a = l[i], q = l[(i + 1) % l.length]; if ((a[1] > yy) !== (q[1] > yy)) xs.push(a[0] + (yy - a[1]) / (q[1] - a[1]) * (q[0] - a[0])); }
    xs.sort((m, k) => m - k);
    for (let i = 0; i + 1 < xs.length; i += 2) { let lo = xs[i], hi = xs[i + 1]; if (c) { const d = clip!.r ** 2 - (y - c[1]) ** 2; if (d <= 0) continue; lo = Math.max(lo, c[0] - Math.sqrt(d)); hi = Math.min(hi, c[0] + Math.sqrt(d)); } if (hi > lo) out.push([back([lo, y]), back([hi, y])]); }
  }
  return out;
}

/** Axes of turned shapes seen from the side: every boss, and the holes that a section opens or hidden lines show. */
function turnedAxes(v: View, features: any): Pt[][] {
  if (v.spec.flat || (v as any).clip || !v.axes.every((a) => a.some((x) => Math.abs(x) > 0.999))) return [];
  const out = new Map<string, Pt[]>(), line: V3[] = (v as any).line;
  const opened = (f: any) => line?.some((q, i) => { // on a piece of the cutting line that runs across the view
    const n = line[i + 1]; if (!n || Math.abs(dot(q, v.dir) - dot(n, v.dir)) > 1e-3 || Math.abs(dot(f.at, v.dir) - dot(q, v.dir)) > 0.05) return false; const w = v.axes[Math.abs(dot(f.axis, v.axes[0])) > 0.5 ? 1 : 0], [a, b, c] = [q, n, f.at].map((x) => dot(x, w)), up = b > a ? 1 : -1; return (i === 0 || (c - a) * up > 0) && (i === line.length - 2 || (b - c) * up > 0); });
  for (const f of [...features.bosses, ...features.holes]) {
    if (Math.abs(dot(f.axis, v.dir)) > 1e-3 || (f.through !== undefined && !v.spec.hidden && !opened(f))) continue;
    const end = (t: number): Pt => { const m = f.at.map((x: number, i: number) => x + f.axis[i] * (t - dot(f.at, f.axis))); return [dot(m, v.axes[0]), dot(m, v.axes[1])]; }, a = end(f.from), b = end(f.to); out.set([...a, ...b].map((x) => x.toFixed(1)).join(), [a, b]);
  }
  return [...out.values()];
}

/** Pairs of half circles that close one slot. */
function slotEnds(v: View): any[][] {
  const half = v.geo.visible.filter((c: any) => c[0] === 'a' && Math.abs(c[5] - c[4] - 180) < 1), out: any[][] = [], used = new Set();
  for (const a of half) for (const b of half) {
    if (a === b || used.has(a) || used.has(b) || Math.abs(a[3] - b[3]) > 0.01) continue;
    const l = Math.hypot(b[1] - a[1], b[2] - a[2]), facing = Math.abs(((b[4] - a[4]) % 360 + 360) % 360 - 180) < 1, across = ((Math.atan2(b[2] - a[2], b[1] - a[1]) * 180 / Math.PI - a[4]) % 180 + 180) % 180;
    if (facing && l > 0.01 && l < 12 * a[3] && Math.abs(across - 90) < 1) { used.add(a).add(b); out.push([a, b]); }
  }
  return out;
}

function drawView(s: Sheet, v: View) {
  const { p, used } = s, put = (c: any[], w: number, layer: string, style: string) => {
    if (c[0] === 'a') p.arc(s.at(v, [c[1], c[2]]), c[3] * v.scale, c[4], c[5], w, layer, style); else p.line((c[0] === 'l' ? polyline(c) : c[1]).map((q: Pt) => s.at(v, q)), w, layer, style);
    used.path(polyline(c).map((q) => s.at(v, q)), LINES);
  };
  for (const c of v.geo.hidden) put(c, p.thin, 'HIDDEN', 'dash');
  for (const loops of v.geo.cuts) {
    const b = boxOf(loops), area = Math.abs(loops[0].reduce((a: number, q: Pt, i: number) => { const r = loops[0][(i + 1) % loops[0].length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0) / 2), round = loops[0].reduce((a: number, q: Pt, i: number) => a + Math.hypot(q[0] - loops[0][(i + 1) % loops[0].length][0], q[1] - loops[0][(i + 1) % loops[0].length][1]), 0);
    const wall = 2 * area / round * v.scale, pitch = Math.min(4, Math.max(1.1, wall * 0.55, Math.min(b[2] - b[0], b[3] - b[1]) * v.scale / 12));
    for (const h of hatch(loops, pitch / v.scale, (v as any).clip)) { const q = h.map((k) => s.at(v, k)); p.line(q, p.thin * 0.72, 'HATCH'); used.path(q, HATCH); }
  }
  for (const c of v.geo.visible) put(c, p.wide, 'VISIBLE', 'solid');
  for (const c of v.geo.bends) { const [a, b] = polyline(c), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, e = 3 / v.scale, u = [(b[0] - a[0]) / l * e, (b[1] - a[1]) / l * e]; put(['l', a[0] - u[0], a[1] - u[1], b[0] + u[0], b[1] + u[1]], p.thin, 'BEND', 'chain2'); }
  // Centre marks: a cross on every full circle, an axis along every slot.
  const marks = new Map<string, number>(); for (const c of v.geo.visible) if (c[0] === 'a' && c[5] - c[4] > 359) { const k = `${c[1].toFixed(2)},${c[2].toFixed(2)}`; marks.set(k, Math.max(marks.get(k) || 0, c[3])); }
  const axis = (a: Pt, b: Pt) => { const q = [s.at(v, a), s.at(v, b)]; p.line(q, p.thin * 0.72, 'CENTER', Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) > 12 ? 'chain' : 'solid'); used.path(q, LINES); };
  for (const [k, r] of marks) { const [x, y] = k.split(',').map(Number), e = r + 2 / v.scale; axis([x - e, y], [x + e, y]); axis([x, y - e], [x, y + e]); }
  for (const [a, b] of slotEnds(v)) {
    const l = Math.hypot(b[1] - a[1], b[2] - a[2]), ux = (b[1] - a[1]) / l, uy = (b[2] - a[2]) / l, e = a[3] + 2 / v.scale, mx = (a[1] + b[1]) / 2, my = (a[2] + b[2]) / 2;
    axis([a[1] - ux * e, a[2] - uy * e], [b[1] + ux * e, b[2] + uy * e]); axis([mx - uy * e, my + ux * e], [mx + uy * e, my - ux * e]);
  }
  for (const [a, b] of (v as any).turned) { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, e = 3 / v.scale, x = (b[0] - a[0]) / l * e, y = (b[1] - a[1]) / l * e; axis([a[0] - x, a[1] - y], [b[0] + x, b[1] + y]); }
  if ((v as any).clip) { const { c, r } = (v as any).clip; p.circle(s.at(v, c), r * v.scale, p.thin, 'DETAIL'); used.path(polyline(['a', ...c, r, 0, 360]).map((q) => s.at(v, q)), LINES); }
  const c = s.at(v, [(v.box[0] + v.box[2]) / 2, v.box[3]]);
  if (v.label) label(s, v.label, [c[0], c[1] - 4 - v.bands.above], 5, 'middle');
  used.box([s.at(v, [v.box[0], 0])[0], s.at(v, [0, v.box[3]])[1], (v.box[2] - v.box[0]) * v.scale, (v.box[3] - v.box[1]) * v.scale], VIEW);
}

function label(s: Sheet, text: string, at: Pt, h: number, anchor: string, turn = false, layer = 'TEXT') {
  s.p.text(text, at, h, anchor, turn, layer); const b = textBox(s.p.marks.at(-1)); const over = s.used.count([b[0], b[1], b[2], b[3]], LINES | TEXT);
  if (over > 2) s.say('warn', 'text-overlap', `"${text}" touches other lines or text.`); s.used.box([b[0] - 0.3, b[1] - 0.3, b[2] + 0.6, b[3] + 0.6], TEXT);
}

/** Cutting lines, arrows and letters, and detail circles, on the view they belong to. ISO 128-3. */
function drawCallouts(s: Sheet, v: View, all: any[]) {
  const { p, used } = s;
  for (const w of all) {
    if (w.parent === v.id && w.line) {
      const pts = w.line.map((q: V3) => [dot(q, v.axes[0]), dot(q, v.axes[1])] as Pt), look: Pt = [-dot(w.dir, v.axes[0]), dot(w.dir, v.axes[1])], e = 9 / v.scale;
      const a = pts[0], b = pts.at(-1)!, l = Math.hypot(pts[1][0] - a[0], pts[1][1] - a[1]), u: Pt = [(pts[1][0] - a[0]) / l, (pts[1][1] - a[1]) / l], back = (b[0] - a[0]) * u[0] + (b[1] - a[1]) * u[1], span = [v.box[0], v.box[2]].flatMap((x) => [v.box[1], v.box[3]].map((y) => (x - a[0]) * u[0] + (y - a[1]) * u[1]));
      const lo = Math.min(...span) - e, hi = Math.max(...span) + e, straight = [[a[0] + u[0] * lo, a[1] + u[1] * lo], ...pts.slice(1, -1), [b[0] + u[0] * (hi - back), b[1] + u[1] * (hi - back)]] as Pt[], q = straight.map((k) => s.at(v, k));
      p.line(q, p.thin * 0.72, 'SECTION', 'chain'); used.path(q, LINES);
      for (const [end, next] of [[q[0], q[1]], [q.at(-1)!, q.at(-2)!]] as Pt[][]) {
        const d = Math.hypot(next[0] - end[0], next[1] - end[1]), x = (next[0] - end[0]) / d, y = (next[1] - end[1]) / d;
        p.line([end, [end[0] + x * 6, end[1] + y * 6]], p.wide * 1.4, 'SECTION');
        const tail: Pt = [end[0] - look[0] * 9, end[1] - look[1] * 9]; p.line([tail, [end[0] - look[0] * 3, end[1] - look[1] * 3]], p.wide, 'SECTION'); p.arrow(end, look[0], look[1], 4.5, 'SECTION'); used.path([tail, end], LINES);
        label(s, w.spec.id, [(tail[0] + end[0]) / 2 - x * 4.2, (tail[1] + end[1]) / 2 - y * 4.2 + 2.5], 5, 'middle', false, 'SECTION');
      }
      for (let i = 1; i < q.length - 1; i++) { const to = (o: Pt): Pt => { const g = Math.hypot(o[0] - q[i][0], o[1] - q[i][1]); return [q[i][0] + (o[0] - q[i][0]) / g * 2.5, q[i][1] + (o[1] - q[i][1]) / g * 2.5]; }; p.line([to(q[i - 1]), q[i], to(q[i + 1])], p.wide * 1.4, 'SECTION'); }
    }
    if (w.spec.detail && w.parent === v.id) { const c = s.at(v, w.clip.c), r = w.clip.r * v.scale; p.circle(c, r, p.thin, 'DETAIL'); used.path(polyline(['a', w.clip.c[0], w.clip.c[1], w.clip.r, 0, 360]).map((k) => s.at(v, k)), LINES); (w as any).tag = [c, r]; }
  }
}

// --- dimensions ----------------------------------------------------------------------------------------------------------------------
/** Where a coordinate exists on the view: line ends, centres and the extremes of arcs. */
function spots(v: View): { q: Pt; centre: number }[] {
  if ((v as any).spots) return (v as any).spots;
  const out: { q: Pt; centre: number }[] = [];
  for (const c of [...v.geo.visible, ...v.geo.hidden, ...v.geo.bends]) {
    const pts = polyline(c); out.push({ q: pts[0], centre: 0 }, { q: pts.at(-1)!, centre: 0 });
    if (c[0] === 'a') { out.push({ q: [c[1], c[2]], centre: c[3] }); for (let t = 0; t < 720; t += 90) if (t > c[4] && t < c[5]) out.push({ q: [c[1] + c[3] * Math.round(Math.cos(rad(t))), c[2] + c[3] * Math.round(Math.sin(rad(t)))], centre: 0 }); }
  }
  for (const [a, b] of (v as any).turned || []) out.push({ q: a, centre: 0.01 }, { q: b, centre: 0.01 });
  for (const [a, b] of slotEnds(v)) out.push({ q: [(a[1] + b[1]) / 2, (a[2] + b[2]) / 2], centre: a[3] });
  return ((v as any).spots = out);
}

function tolerance(s: Sheet, t: string | undefined): { inline: string; up?: string; down?: string } {
  if (!t) return { inline: '' };
  const both = /^([+−-][\d.,]+|0)\s*\/\s*([+−-][\d.,]+|0)$/.exec(t), clean = (x: string) => (s.lang === 'en' ? x : x.replace('.', ',')).replace('-', '−');
  return both ? { inline: '', up: clean(both[1]), down: clean(both[2]) } : { inline: /^±/.test(t) ? ` ${clean(t)}` : ` ${t}` };
}
const labelWidth = (text: string, tol: any, tail = ''): number => (tail ? labelWidth(tail, { inline: '' }) + 0.8 : 0) + font().width(text + tol.inline, 3.5) + (tol.up ? Math.max(font().width(tol.up, 2.5), font().width(tol.down, 2.5)) + 0.8 : 0);

interface Row { view: View; horizontal: boolean; side: string; style: string; values: number[]; tol: any; text?: string; ref?: boolean; prefix: string; axis: string; row: number; span: number[]; flip: number; spec: any }

/** Reads the linear dimensions of a view and stacks them: the shortest nearest to the part, 10 mm off, then 8 mm apart. */
function planRows(s: Sheet, v: View, dims: any[]): Row[] {
  const rows: Row[] = [];
  for (const d of dims) for (const key of ['x', 'y', 'z', 'u', 'v']) {
    if (!Array.isArray(d[key])) continue;
    const k = 'xyz'.indexOf(key), h = key === 'u' || (k >= 0 && Math.abs(v.axes[0][k]) > 0.999), vert = key === 'v' || (k >= 0 && Math.abs(v.axes[1][k]) > 0.999);
    if (!h && !vert) { s.say('error', 'dimension', `View ${v.id} does not show ${key} in true length.`); continue; }
    const flip = k < 0 ? 1 : v.axes[h ? 0 : 1][k], off = k < 0 || v.spec.flat ? 0 : s.origin[k], raw = d[key].map(Number), values = raw.map((x: number) => (x + off) * flip), style = d.style || 'chain';
    if (values.length < 2) { s.say('error', 'dimension', `${v.id}.${key} needs at least two positions.`); continue; }
    for (const [i, x] of values.entries()) {
      const found = spots(v).map((p) => p.q[h ? 0 : 1]).sort((a, b) => Math.abs(a - x) - Math.abs(b - x))[0];
      if (Math.abs(found - x) < 0.02) { values[i] = found; continue; } // the file says where to measure; the number comes from the model
      const near = [...new Set(spots(v).map((p) => Number((p.q[h ? 0 : 1] * flip - off).toFixed(3))))].sort((a, b) => Math.abs(a - raw[i]) - Math.abs(b - raw[i])).slice(0, 3); s.say('error', 'dimension', `View ${v.id} has nothing at ${key} = ${raw[i]}. Nearest: ${near.join(', ')}.`);
    }
    const side = d.side || (h ? 'below' : 'left'), base = { view: v, horizontal: h, side, tol: tolerance(s, d.tol), text: d.text, ref: d.ref, prefix: d.prefix || '', axis: k < 0 ? key : key, flip, spec: d, row: 0 };
    if (values.length === 2 && /⌀/.test(`${d.prefix || ''}${d.text || ''}`)) { const wide = Math.abs(values[1] - values[0]), mid = (values[0] + values[1]) / 2, i = h ? 0 : 1; for (const f of [...s.features.holes, ...s.features.bosses]) if (Math.abs(dot(f.axis, v.dir)) < 1e-3 && Math.abs(dot(f.axis, v.axes[i])) < 1e-3 && Math.abs(dot(f.at, v.axes[i]) - mid) < 0.02) { if (Math.abs(f.d - wide) < 0.02) s.sized.add(f); if (f.bore && Math.abs(f.bore.d - wide) < 0.02) s.sized.add(f.bore); } }
    if (style === 'baseline') values.slice(1).forEach((x: number) => rows.push({ ...base, style: 'chain', values: [values[0], x], span: [Math.min(values[0], x), Math.max(values[0], x)] }));
    else rows.push({ ...base, style, values, span: [Math.min(...values), Math.max(...values)] });
    if (key in s.placed) for (const x of raw) (s.placed as any)[key].add(Number((x + off).toFixed(2)));
    if (key in s.placed && !d.ref && style !== 'running') { const pairs = style === 'baseline' ? values.slice(1).map((x: number) => [values[0], x]) : values.slice(1).map((x: number, i: number) => [values[i], x]); for (const [a, b] of pairs) { const m = [a * flip, b * flip].sort((x: number, y: number) => x - y); if (s.dims.some((o) => o.axis === key && Math.abs(o.from - m[0]) < 0.01 && Math.abs(o.to - m[1]) < 0.01)) s.say('warn', 'double-dimension', `${key} ${s.number(m[0] - off)}…${s.number(m[1] - off)} is dimensioned twice. Give it once, where the feature shows best.`); s.dims.push({ axis: key, from: m[0], to: m[1], view: v.id }); } }
    if (key in s.placed && style === 'running') for (const x of values.slice(1)) { const m = [values[0] * flip, x * flip].sort((a, b) => a - b); if (s.dims.some((o) => o.axis === key && Math.abs(o.from - m[0]) < 0.01 && Math.abs(o.to - m[1]) < 0.01)) s.say('warn', 'double-dimension', `${key} ${s.number(m[0] - off)}…${s.number(m[1] - off)} is dimensioned twice. Give it once, where the feature shows best.`); s.dims.push({ axis: key, from: m[0], to: m[1], view: v.id }); }
  }
  for (const side of ['below', 'above', 'left', 'right']) {
    const mine = rows.filter((r) => r.side === side), limits = (r: Row) => { const pad = r.style === 'running' ? 6 / v.scale : 1 / v.scale, narrow = r.values.length === 2 && labelWidth(dimText(s, r, 0), r.tol) + 8 > (r.span[1] - r.span[0]) * v.scale ? (labelWidth(dimText(s, r, 0), r.tol) + 9) / v.scale : 0; return [r.span[0] - pad, r.span[1] + pad + narrow]; };
    mine.sort((a, b) => Number(b.style === 'running') - Number(a.style === 'running') || (a.span[1] - a.span[0]) - (b.span[1] - b.span[0]));
    let offset = 10 + (v.cuts.some((c) => (side === 'below' || side === 'above') === Math.abs(c.look[0]) > 0.5) ? 10 : 0); const levels: { at: number; used: number[][]; run: boolean }[] = [];
    for (const r of mine) {
      const [lo, hi] = limits(r), run = r.style === 'running';
      let i = levels.findIndex((l, k) => !run && !l.run && !l.used.some(([a, b]) => lo < b && hi > a) && !levels.slice(k + 1).some((m) => m.used.some(([a, b]) => lo < b && hi > a)));
      if (i < 0) { levels.push({ at: offset, used: [], run }); i = levels.length - 1; offset += run ? 11.5 + Math.max(...r.values.map((x) => font().width(s.number(Math.abs(x - r.values[0])), 3.5))) : 8; }
      levels[i].used.push([lo, hi]); r.row = levels[i].at;
    }
    v.bands[side] = mine.length ? offset - 2 : v.cuts.length ? 12 : 0;
  }
  return rows;
}
function dimText(s: Sheet, r: Row, i: number) { const t = r.text && r.values.length === 2 ? r.text.replace('<>', s.number(Math.abs(r.values[1] - r.values[0]))) : s.number(Math.abs(r.values[i + 1] - r.values[i])); return r.ref ? `(${r.prefix}${t})` : r.prefix + t; }

function drawRow(s: Sheet, r: Row) {
  const { p, used } = s, v = r.view, H = r.horizontal, sign = r.side === 'below' || r.side === 'right' ? 1 : -1, edge = H ? s.at(v, [0, sign > 0 ? v.box[1] : v.box[3]])[1] : s.at(v, [sign > 0 ? v.box[2] : v.box[0], 0])[0];
  const level = edge + sign * r.row, page = (x: number) => (H ? s.at(v, [x, 0])[0] : s.at(v, [0, x])[1]), pt = (a: number, b: number): Pt => (H ? [a, b] : [b, a]);
  const write = (text: string, tol: any, along: number, anchor: string, at = level) => {
    const w = labelWidth(text, tol), main = font().width(text + tol.inline, 3.5), from = anchor === 'middle' ? -w / 2 : 0, base = at - 0.9;
    if (H) { label(s, text + tol.inline, [along + from, base], 3.5, 'start', false, 'DIM'); if (tol.up) { p.text(tol.up, [along + from + main + 0.8, base - 2.6], 2.5, 'start', false, 'DIM'); p.text(tol.down, [along + from + main + 0.8, base + 0.4], 2.5, 'start', false, 'DIM'); used.box([along + from + main, base - 5.2, w - main, 5.6], TEXT); } }
    else { label(s, text + tol.inline, [base, along - from], 3.5, 'start', true, 'DIM'); if (tol.up) { p.text(tol.up, [base - 2.6, along - from - main - 0.8], 2.5, 'start', true, 'DIM'); p.text(tol.down, [base + 0.4, along - from - main - 0.8], 2.5, 'start', true, 'DIM'); used.box([base - 5.2, along - from - w, 5.6, w - main], TEXT); } }
  };
  const extend = (x: number, to: number) => {
    const all = spots(v).filter((q) => Math.abs(q.q[H ? 0 : 1] - x) < 0.02); if (!all.length) return;
    const near = all.sort((a, b) => sign * (H ? a.q[1] - b.q[1] : b.q[0] - a.q[0]))[0], start = H ? s.at(v, [0, near.q[1]])[1] : s.at(v, [near.q[0], 0])[0], from = start + sign * (near.centre ? near.centre * v.scale + 2 : 0.8);
    const l = [pt(page(x), from), pt(page(x), to)]; if ((to - from) * sign > 0) { p.line(l, p.thin * 0.72, 'DIM'); used.path(l, LINES); }
  };
  if (r.style === 'running') {
    // One line from a common origin; each value stands at the end of its extension line (ISO 129-1, running dimensions).
    const order = [...r.values].sort((a, b) => page(a) - page(b)), slots = order.map(page); for (let i = 1; i < slots.length; i++) slots[i] = Math.max(slots[i], slots[i - 1] + 4.6);
    for (let i = slots.length - 2, over = slots.at(-1)! - page(order.at(-1)!); i >= 0 && over > 0; i--) { /* centre a crowd on its features */ const room = slots[i + 1] - 4.6; if (slots[i] > room) slots[i] = room; }
    const shift = slots.reduce((a, x, i) => a + x - page(order[i]), 0) / slots.length; if (Math.abs(shift) > 0.5) { const back = slots.map((x) => x - shift); for (let i = 0; i < back.length; i++) slots[i] = back[i]; }
    const o = page(r.values[0]), ends = order.map(page); p.line([pt(Math.min(o, ...ends), level), pt(Math.max(o, ...ends), level)], p.thin * 0.72, 'DIM'); used.path([pt(Math.min(...ends), level), pt(Math.max(...ends), level)], LINES);
    order.forEach((x, i) => {
      extend(x, level); const a = page(x), b = slots[i], far = level + sign * 4.5, kink = [pt(a, level), pt(a, level + sign * 0.8), pt(b, far - sign * 0.8), pt(b, far)]; p.line(kink, p.thin * 0.72, 'DIM');
      if (x === r.values[0]) p.circle(pt(a, level), 1.5, p.thin, 'DIM'); else if (ends.some((e) => (a - e) * Math.sign(a - o) > 0 && Math.abs(a - e) < 3)) p.fill([Array.from({ length: 12 }, (_, k) => pt(a + 0.5 * Math.cos(k * Math.PI / 6), level + 0.5 * Math.sin(k * Math.PI / 6)))]); else p.arrow(pt(a, level), ...(pt(Math.sign(a - o), 0) as Pt), 2.6);
      const t = s.number(Math.abs(x - r.values[0])), w = font().width(t, 3.5), start = far + sign * 0.8; // the value runs along its extension line
      if (H) label(s, t, [b + 1.75, sign > 0 ? start + w : start], 3.5, 'start', true, 'DIM'); else label(s, t, [sign > 0 ? start : start - w, b + 1.75], 3.5, 'start', false, 'DIM');
    });
    return;
  }
  for (const x of new Set(r.values)) extend(x, level + sign * 2);
  const at = r.values.map(page);
  for (let i = 0; i + 1 < at.length; i++) {
    const lo = Math.min(at[i], at[i + 1]), hi = Math.max(at[i], at[i + 1]), text = dimText(s, r, i), w = labelWidth(text, r.tol), len = p.wide * 7, out = hi - lo < 2 * len + 2, beside = w > hi - lo - (out ? 0.6 : 1.5), last = i === at.length - 2;
    const line = [pt(lo - (out ? len + 3 : 0), level), pt(hi + (out ? len + 3 : 0) + (beside ? (out ? w - 1 : w + 3) : 0), level)]; p.line(line, p.thin * 0.72, 'DIM'); used.path(line, LINES);
    p.arrow(pt(lo, level), ...(pt(out ? 1 : -1, 0) as Pt)); p.arrow(pt(hi, level), ...(pt(out ? -1 : 1, 0) as Pt));
    if (beside && r.values.length > 2 && !last) s.say('warn', 'narrow-dimension', `${v.id}: "${text}" does not fit into the chain. Use style "running" or a larger scale.`);
    if (H) write(text, r.tol, beside ? hi + (out ? len + 1 : 2) : (lo + hi) / 2, beside ? 'start' : 'middle'); else write(text, r.tol, beside ? hi + (out ? len + 1 : 2) + w : (lo + hi) / 2, beside ? 'start' : 'middle');
  }
}

/** Puts a leader label where it covers nothing: every direction and several lengths are tried, the quietest place wins. */
function leader(s: Sheet, from: { c: Pt; r: number }, w: number, h: number, draw: (x: number, y: number, right: boolean) => void, o: { end?: 'arrow' | 'dot'; into?: (dx: number, dy: number) => boolean; drop?: number } = {}) {
  let best: any = null; const { used } = s;
  for (const dist of [9, 13, 18, 24, 31, 39, 48, 60, 75]) for (let deg = 15; deg < 375; deg += 15) {
    if (deg % 90 === 0) continue;
    if (o.into?.(Math.cos(rad(deg)), Math.sin(rad(deg)))) continue;
    const t = rad(deg), tip: Pt = [from.c[0] + from.r * Math.cos(t), from.c[1] - from.r * Math.sin(t)], knee: Pt = [from.c[0] + (from.r + dist) * Math.cos(t), from.c[1] - (from.r + dist) * Math.sin(t)], right = Math.cos(t) > 0, x = right ? knee[0] + 1 : knee[0] - 1 - w, box = [x - 0.8, knee[1] - h - 1, w + 1.6, h + 1.8 + (o.drop || 0)];
    const hit = used.count(box, KEEP) + used.count(box, TEXT) * 3; if (hit) continue;
    const score = used.count(box, LINES) * 1.2 + used.count(box, HATCH) * 3 + used.count([x - 3, knee[1] - h - 3, w + 6, h + 6], LINES | TEXT | LEADER) * 0.08 + used.crossed(tip, knee, LEADER) * 25 + used.crossed(tip, knee, TEXT | KEEP) * 60 + used.crossed([tip[0] + Math.cos(t), tip[1] - Math.sin(t)], knee, LINES) * 2.2 + used.crossed(tip, knee, HATCH) * 6 + dist * 0.22 + (used.count([x, knee[1] - h / 2, w, 1], VIEW) ? 5 : 0) + used.count(box, LEADER) * 3;
    if (!best || score < best.score) best = { score, tip, knee, right, x, box, t };
  }
  if (!best) return false;
  const line: Pt[] = [best.tip, best.knee, [best.right ? best.x + w : best.x, best.knee[1]]]; s.p.line(line, s.p.thin * 0.72, 'DIM'); used.path(line, LEADER); s.leaders.push(line);
  if (o.end === 'dot') s.p.fill([Array.from({ length: 12 }, (_, i) => [best.tip[0] + 0.6 * Math.cos(i * Math.PI / 6), best.tip[1] + 0.6 * Math.sin(i * Math.PI / 6)] as Pt)]); else s.p.arrow(best.tip, best.tip[0] - best.knee[0], best.tip[1] - best.knee[1]);
  draw(best.x, best.knee[1], best.right); used.box(best.box, TEXT);
  if (used.count(best.box, LINES) > 6) s.say('warn', 'text-overlap', 'A leader text lies on drawing lines. Move a view or give it more room.');
  return true;
}

/** Whether a point lies in cut material. */
const inMaterial = (v: View, [x, y]: Pt) => v.geo.cuts.some((loops: Pt[][]) => { let on = false; for (const l of loops) for (let i = 0; i < l.length; i++) { const a = l[i], b = l[(i + 1) % l.length]; if ((a[1] > y) !== (b[1] > y) && x < a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])) on = !on; } return on; });

/** The step of a stepped cutting line is not an edge of the part, so it is not drawn (ISO 128-3). */
function dropJogs(v: View) {
  const at = (v as any).line.slice(1, -1).map((q: V3) => [dot(q, v.axes[0]), dot(q, v.axes[1])]), near = (k: any, i: 0 | 1) => at.some((q: Pt) => Math.abs(k[1 + i] - q[i]) < 0.01 && Math.abs(k[3 + i] - q[i]) < 0.01), split = (k: any, dx: number, dy: number) => { const m = [0.1, 0.3, 0.5, 0.7, 0.9].map((t) => [k[1] + (k[3] - k[1]) * t, k[2] + (k[4] - k[2]) * t]); return m.some((q) => inMaterial(v, [q[0] - dx, q[1] - dy]) && inMaterial(v, [q[0] + dx, q[1] + dy])); };
  v.geo.visible = v.geo.visible.filter((k: any) => !(k[0] === 'l' && ((near(k, 0) && Math.abs(dot((v as any).cutDir, v.axes[1])) > 0.9 && split(k, 0.05, 0)) || (near(k, 1) && Math.abs(dot((v as any).cutDir, v.axes[0])) > 0.9 && split(k, 0, 0.05)))));
}

/** Datum letter in its frame, square to the surface, the triangle standing on it with its base (ISO 5459). */
function datum(s: Sheet, v: View, q: Pt, letter: string) {
  const c = s.at(v, q), on = v.geo.visible.filter((k: any) => k[0] === 'l').map((k: any) => { const l = Math.hypot(k[3] - k[1], k[4] - k[2]), u: Pt = [(k[3] - k[1]) / l, (k[4] - k[2]) / l], t = Math.min(l, Math.max(0, (q[0] - k[1]) * u[0] + (q[1] - k[2]) * u[1])); return { u, d: Math.hypot(k[1] + u[0] * t - q[0], k[2] + u[1] * t - q[1]) }; }).sort((a: any, b: any) => a.d - b.d)[0]; if (!on) return false;
  let best: any = null; for (const side of [1, -1]) for (const l of inMaterial(v, [q[0] - on.u[1] * side * 0.2, q[1] + on.u[0] * side * 0.2]) ? [] : [7, 10, 14, 19, 25, 32]) { const n: Pt = [-on.u[1] * side, -on.u[0] * side], m: Pt = [c[0] + n[0] * (l + 3.5), c[1] + n[1] * (l + 3.5)], box = [m[0] - 3.5, m[1] - 3.5, 7, 7]; if (s.used.count(box, KEEP | TEXT)) continue; const score = s.used.count(box, LINES | HATCH) + s.used.crossed([c[0] + n[0], c[1] + n[1]], m, LINES | HATCH | LEADER) * 6 + l * 0.3; if (!best || score < best.score) best = { score, n, l, m, box }; }
  if (!best) return false; const { n, l, m, box } = best, e: Pt = [c[0] + n[0] * l, c[1] + n[1] * l]; s.p.line([c, e], s.p.thin, 'GPS'); s.used.path([c, e], LEADER);
  s.p.fill([[[c[0] + n[0] * 3, c[1] + n[1] * 3], [c[0] - n[1] * 1.75, c[1] + n[0] * 1.75], [c[0] + n[1] * 1.75, c[1] - n[0] * 1.75]]], '#000000', 'GPS'); s.p.rect(box[0], box[1], 7, 7, 0.35, 'GPS'); s.p.text(letter, [m[0], m[1] + 1.75], 3.5, 'middle', false, 'GPS'); s.used.box(box, TEXT); return true;
}

function drawNotes(s: Sheet, v: View, dims: any[]) {
  const at = (q: number[]): Pt => { if (q.length === 2 && v.spec.flat) return [q[0], q[1]]; if (q.length === 3) { const m: V3 = [q[0] + s.origin[0], q[1] + s.origin[1], q[2] + s.origin[2]]; return [dot(m, v.axes[0]), dot(m, v.axes[1])]; } const ax = [0, 1].map((i) => v.axes[i].findIndex((x) => Math.abs(x) > 0.999)); if (ax.includes(-1)) throw new Error(`View ${v.id} is oblique: give points as [x, y, z].`); const lo = Math.min(...ax), m: V3 = [0, 0, 0]; m[lo] = q[0] + s.origin[lo]; m[Math.max(...ax)] = q[1] + s.origin[Math.max(...ax)]; return [dot(m, v.axes[0]), dot(m, v.axes[1])]; };
  const outside = (q: Pt) => (dx: number, dy: number) => inMaterial(v, [q[0] + dx * 0.2, q[1] + dy * 0.2]); // a leader reaches a surface from the air
  const cellsOf = (list: string[]) => list.map((c, i) => (i ? (s.lang === 'en' ? c : c.replace('.', ',')) : SYMBOLS[c] || c)), widths = (cells: string[]) => cells.map((c) => Math.max(7, font().width(c, 3.5) + 2.6));
  const frameAt = (x: number, y: number, cells: string[]) => { let k = x; widths(cells).forEach((w, i) => { s.p.rect(k, y, w, 7, 0.35, 'GPS'); s.p.text(cells[i], [k + w / 2, y + 5.25], 3.5, 'middle', false, 'GPS'); k += w; }); };
  const say = (lines: { text: string; tol?: any; tail?: string }[], from: any, end: any = 'arrow', gps: string[] | null = null) => {
    const cells = gps && cellsOf(gps), w = Math.max(...lines.map((l) => labelWidth(l.text, l.tol || { inline: '' }, l.tail)), cells ? widths(cells).reduce((a, b) => a + b, 0) : 0), h = lines.length * 5 - 0.5 + (lines[0].tol?.up ? 1.5 : 0);
    if (!leader(s, from, w, h, (x, y) => lines.forEach((l, i) => { const b = y - 0.9 - (lines.length - 1 - i) * 5, t = l.tol || { inline: '' }; s.p.text(l.text + t.inline, [x, b], 3.5, 'start', false, 'DIM'); if (t.up) { const m = x + font().width(l.text + t.inline, 3.5) + 0.8; s.p.text(t.up, [m, b - 2.6], 2.5, 'start', false, 'DIM'); s.p.text(t.down, [m, b + 0.4], 2.5, 'start', false, 'DIM'); } if (l.tail) s.p.text(l.tail, [x + labelWidth(l.text, t) + 0.8, b], 3.5, 'start', false, 'DIM'); if (cells && !i) frameAt(x, y + 1, cells); }), { end, drop: cells ? 8.5 : 0 })) s.say('error', 'no-room', `No free place near view ${v.id} for "${lines[0].text}".`);
  };
  for (const d of dims) {
    if (d.hole || d.boss) {
      const q = at(d.hole || d.boss), circles = v.geo.visible.filter((c: any) => c[0] === 'a' && Math.hypot(c[1] - q[0], c[2] - q[1]) < 0.05), axis = (f: any) => Math.abs(dot(f.axis, v.dir)) > 0.999, spot = (f: any) => [dot(f.at, v.axes[0]), dot(f.at, v.axes[1])];
      const on = (list: any[]) => list.filter((f) => axis(f) && Math.hypot(spot(f)[0] - q[0], spot(f)[1] - q[1]) < 0.05), hole = v.spec.flat || d.boss ? null : on(s.features.holes).sort((a, b) => a.d - b.d)[0], slot = v.spec.flat || d.boss ? null : on(s.features.slots)[0], boss = v.spec.flat ? null : on(s.features.bosses).sort((a, b) => b.d - a.d)[0], f = hole || slot || boss, r = f ? f.d / 2 : circles.length ? Math.max(...circles.map((c: any) => c[3])) : 0;
      if (!f && !r) { s.say('error', 'dimension', `View ${v.id} has no hole, slot or boss at ${JSON.stringify(d.hole || d.boss)}.`); continue; }
      const same = f ? (slot && !hole ? s.features.slots.filter((o: any) => axis(o) && o.w === f.w && o.l === f.l) : (hole ? s.features.holes : s.features.bosses).filter((o: any) => axis(o) && o.d === f.d && o.through === f.through)) : [], count = d.count ?? new Set(same.map((o: any) => spot(o).map((x) => x.toFixed(2)).join())).size, tol = tolerance(s, d.tol);
      if (d.count === undefined || d.count === same.length) for (const o of same) s.sized.add(o).add(o.bore); else s.sized.add(f).add(f?.bore);
      const size = d.thread ? d.thread : slot && !hole ? s.number(f.w) : `⌀${s.number(f ? f.d : r * 2)}`, deep = hole && !hole.through ? ` ↧${s.number(d.depth ?? hole.to - hole.from)}` : '';
      const lines: any[] = [{ text: `${count > 1 ? `${count}× ` : ''}${size}${deep}`, tol, tail: slot && !hole ? `× ${s.number(f.l)}` : '' /* the tolerance of a slot belongs to its width */ }]; if (hole?.bore) lines.push({ text: `⌴ ⌀${s.number(hole.bore.d)} ↧${s.number(hole.bore.depth)}` }); if (hole?.sink) lines.push({ text: `⌵ ⌀${s.number(hole.sink.d)} × ${s.number(hole.sink.angle)}°` }); for (const t of [].concat(d.note || [])) lines.push({ text: t });
      if (slot && !hole) { const l = [slot.along[0], slot.along[1], slot.along[2]], sx = Math.abs(dot(l, v.axes[0])) > 0.5; say(lines, { c: s.at(v, sx ? [q[0] + (f.l - f.w) / 2 * 0.999, q[1]] : [q[0], q[1] + (f.l - f.w) / 2 * 0.999]), r: f.w / 2 * v.scale }, 'arrow', d.tolerance); }
      else say(lines, { c: s.at(v, q), r: r * v.scale }, 'arrow', d.tolerance);
    } else if (d.radius) {
      const q = at(d.radius), arcs = v.geo.visible.filter((c: any) => c[0] === 'a' && c[5] - c[4] < 359).map((c: any) => { const m = rad((c[4] + c[5]) / 2), on: Pt = [c[1] + c[3] * Math.cos(m), c[2] + c[3] * Math.sin(m)]; return { c, on, d: Math.min(Math.hypot(on[0] - q[0], on[1] - q[1]), Math.hypot(c[1] - q[0], c[2] - q[1])) }; }).filter((a: any) => !d.r || Math.abs(a.c[3] - d.r) < 0.02).sort((a: any, b: any) => a.d - b.d)[0];
      if (!arcs || arcs.d > Math.max(3, arcs.c[3])) { s.say('error', 'dimension', `View ${v.id} has no radius near ${JSON.stringify(d.radius)}.`); continue; }
      s.radii.add(Number(arcs.c[3].toFixed(2))); say([{ text: `${d.count > 1 ? `${d.count}× ` : ''}R${s.number(arcs.c[3])}`, tol: tolerance(s, d.tol) }], { c: s.at(v, arcs.on), r: 0 });
    } else if (d.angle) {
      const [a, o, b] = d.angle.map(at) as Pt[], t = [a, b].map((q) => Math.atan2(q[1] - o[1], q[0] - o[0]) * 180 / Math.PI); let [lo, hi] = t; if ((hi - lo + 360) % 360 > 180) [lo, hi] = [hi, lo]; const span = (hi - lo + 360) % 360, c = s.at(v, o), r = d.size || 15, m = rad(lo + span / 2);
      s.p.arc(c, r, lo, lo + span, s.p.thin * 0.72, 'DIM'); for (const [g, dir] of [[lo, 1], [lo + span, -1]]) { const x = rad(g); s.p.line([[c[0] + 1 * Math.cos(x), c[1] - 1 * Math.sin(x)], [c[0] + (r + 2) * Math.cos(x), c[1] - (r + 2) * Math.sin(x)]], s.p.thin * 0.72, 'DIM'); s.p.arrow([c[0] + r * Math.cos(x), c[1] - r * Math.sin(x)], dir * Math.sin(x), dir * Math.cos(x)); }
      s.used.path(polyline(['a', c[0], -c[1], r, lo, lo + span]).map((q) => [q[0], -q[1]] as Pt), LINES); label(s, `${s.number(span, 1)}°`, [c[0] + (r + 5) * Math.cos(m), c[1] - (r + 3.5) * Math.sin(m) + 1.7], 3.5, 'middle', false, 'DIM');
    } else if (d.tolerance) {
      const cells = cellsOf(d.tolerance), w = widths(cells).reduce((a, b) => a + b, 0);
      if (!leader(s, { c: s.at(v, at(d.point)), r: 0 }, w, 7, (x, y) => frameAt(x, y - 7, cells), { into: outside(at(d.point)) })) s.say('error', 'no-room', `No free place for the tolerance ${cells.join(' ')}.`);
    } else if (d.datum) {
      if (!datum(s, v, at(d.point), d.datum)) s.say('error', 'no-room', `No free place for datum ${d.datum}.`);
    } else if (d.surface) {
      const w = font().width(d.surface, 3.5) + 10; if (!leader(s, { c: s.at(v, at(d.point)), r: 0 }, w, 11, (x, y) => { surfaceSymbol(s.p, [x + 3, y], d.surface); }, { into: outside(at(d.point)) })) s.say('error', 'no-room', `No free place for the surface symbol ${d.surface}.`);
    } else if (d.note && d.point) say([].concat(d.note).map((text: string) => ({ text })), { c: s.at(v, at(d.point)), r: 0 }, d.on === 'face' ? 'dot' : 'arrow');
  }
}

// --- placing the views -------------------------------------------------------------------------------------------------------------------
const extent = (v: View) => { const cut = v.cuts.length ? 14 : 0; return { l: Math.max(v.bands.left, cut ? 6 : 0), r: Math.max(v.bands.right, cut ? 6 : 0), t: v.bands.above + (v.label ? 10 : 0) + (cut && !v.bands.above ? cut : 0), b: Math.max(v.bands.below, cut), w: (v.box[2] - v.box[0]) * v.scale, h: (v.box[3] - v.box[1]) * v.scale }; };

/** Where first-angle projection puts a view next to the main one; nothing when it is turned or oblique. */
function slotOf(main: View, v: View): string | undefined {
  const [u, w, d] = main.axes, same = (a: V3, b: V3, k = 1) => Math.abs(dot(a, b) - k) < 1e-4;
  if (same(v.dir, d) && same(v.axes[0], u)) return 'front';
  if (same(v.axes[0], u)) return same(v.dir, w) ? 'top' : same(v.dir, w, -1) ? 'bottom' : undefined;
  return !same(v.axes[1], w) ? undefined : same(v.dir, u, -1) ? 'left' : same(v.dir, u) ? 'right' : same(v.dir, d, -1) ? 'back' : undefined;
}

/** First-angle views in line with each other, centred on the free paper. False when they do not fit. */
function placeSlots(s: Sheet, views: View[], loose = 0): boolean {
  const set = views.filter((v) => v.slot && !v.spec.at); if (!set.length) return true;
  const gap = 12, cols = [...new Set(set.map((v) => SLOTS[v.slot!][0]))].sort((a, b) => a - b), rows = [...new Set(set.map((v) => SLOTS[v.slot!][1]))].sort((a, b) => a - b), of = (v: View) => SLOTS[v.slot!];
  const col = cols.map((c) => { const m = set.filter((v) => of(v)[0] === c); return { l: Math.max(...m.map((v) => extent(v).l)), w: Math.max(...m.map((v) => extent(v).w)), r: Math.max(...m.map((v) => extent(v).r)) }; });
  const row = rows.map((c) => { const m = set.filter((v) => of(v)[1] === c); return { t: Math.max(...m.map((v) => extent(v).t)), h: Math.max(...m.map((v) => extent(v).h)), b: Math.max(...m.map((v) => extent(v).b)) }; });
  const W = col.reduce((a, c) => a + c.l + c.w + c.r, 0) + gap * (cols.length - 1), H = row.reduce((a, c) => a + c.t + c.h + c.b, 0) + gap * (rows.length - 1), a = s.area, spare = views.length > set.length ? 0.25 : 0.5;
  if (W > a.w - 12 || H > a.h - 12) return false;
  const tryAt = (fx: number, fy: number) => {
    let x = a.x + 6 + (a.w - 12 - W) * fx; const X = col.map((c) => { const at = x + c.l; x += c.l + c.w + c.r + gap; return at; }); let y = a.y + 6 + (a.h - 12 - H) * fy; const Y = row.map((c) => { const at = y + c.t; y += c.t + c.h + c.b + gap; return at; });
    for (const v of set) { const [c, r] = of(v), i = cols.indexOf(c), j = rows.indexOf(r), e = extent(v); v.ox = X[i] + (col[i].w - e.w) / 2 - v.box[0] * v.scale; v.oy = Y[j] + (row[j].h - e.h) / 2 + v.box[3] * v.scale; }
    return set.every((v) => { const e = extent(v), x1 = v.ox + v.box[2] * v.scale + e.r, y1 = v.oy - v.box[1] * v.scale + e.b; return !(x1 > s.block.x - 3 && y1 > s.block.y - 3); });
  };
  for (const f of [[spare, spare], [spare, 0], [0, spare], [0, 0]]) if (tryAt(f[0], f[1])) return true;
  return loose > 0;
}
const taken = (v: View) => { const e = extent(v); return [v.ox + v.box[0] * v.scale - e.l, v.oy - v.box[3] * v.scale - e.t, e.w + e.l + e.r, e.h + e.t + e.b]; };

/** Pictorial views, details and flat patterns go to the free place with the most air around it. */
function placeFree(s: Sheet, v: View, others: number[][]): boolean {
  const e = extent(v), w = e.w + e.l + e.r, h = e.h + e.t + e.b, a = s.area; let best: any = null;
  for (let y = a.y + 5; y + h <= a.y + a.h - 5; y += 4) for (let x = a.x + 5; x + w <= a.x + a.w - 5; x += 4) {
    let gap = Math.min(x - a.x, y - a.y, a.x + a.w - x - w, a.y + a.h - y - h) + 4;
    for (const o of others) { const dx = Math.max(o[0] - x - w, x - o[0] - o[2]), dy = Math.max(o[1] - y - h, y - o[1] - o[3]); gap = Math.min(gap, Math.max(dx, dy)); if (gap < 6) break; }
    if (gap >= 6 && (!best || Math.min(gap, 22) - y * 0.01 > best.score)) best = { score: Math.min(gap, 22) - y * 0.01, x, y };
  }
  if (!best) return false; v.ox = best.x + e.l - v.box[0] * v.scale; v.oy = best.y + e.t + v.box[3] * v.scale; return true;
}

// --- a sheet of part views ----------------------------------------------------------------------------------------------------------------
function startSheet(spec: any, sheet: any, index: number, total: number, size: string, scale: string, findings: Finding[], features: any, extra: any = {}) {
  const lang = spec.lang === 'en' ? 'en' : 'de', s = new Sheet(size, lang, spec.origin || [0, 0, 0], findings, features);
  s.area = drawFrame(s.p); const t = { ...spec.title, ...sheet.title };
  if (features?.volume && t.density && !t.mass) t.mass = `${s.number(features.volume * t.density / 1000, features.volume * t.density > 1e5 ? 0 : 1)} g`;
  s.block = drawTitleBlock(s.p, s.area, { type: extra.assembly ? WORDS[lang].assembly : WORDS[lang].part, ...t, ...extra, scale, sheet: index + 1, sheets: total }, lang, (rule: string, text: string) => s.say('warn', rule, text));
  s.used.box([s.block.x - 1, s.block.y - 1, s.block.w + 2, s.block.h + 2], KEEP); const a = s.area; for (const b of [[0, 0, a.x + 1, s.p.h], [0, 0, s.p.w, a.y + 1], [a.x + a.w - 1, 0, 20, s.p.h], [0, a.y + a.h - 1, s.p.w, 20]]) s.used.box(b, KEEP);
  return s;
}

function partSheet(spec: any, sheet: any, index: number, total: number, answer: any, plan: any[], findings: Finding[]) {
  const dims = sheet.dims || []; for (const d of dims) if (!plan.some((v) => v.spec.id === d.view)) throw new Error(`A dimension names view "${d.view}", which sheet ${index + 1} does not have.`);
  // Without a size or scale: full size on a small sheet first, then half size, and only then a larger sheet or a smaller picture.
  const sizes = sheet.size ? [sheet.size] : ['A4', 'A3', 'A2', 'A1'], scales = sheet.scale ? [parseScale(sheet.scale)] : SCALES, least = [1, 0.5, 0.2, 0.1, 0];
  const tries: [string, number][] = least.flatMap((low, i) => sizes.slice(0, Math.max(2, i + 2)).flatMap((size) => scales.filter((k) => k >= low && (i === 0 || k < least[i - 1])).map((k) => [size, k] as [string, number])));
  for (const v of plan) if (!v.spec.detail) {
    v.geo = answer.views[v.spec.id]; if (!v.spec.flat) continue; // a flat pattern counts from its own lower left corner
    const [x, y] = boxOf(v.geo.visible.map(polyline)), move = (c: any[]) => (c[0] === 'l' ? ['l', c[1] - x, c[2] - y, c[3] - x, c[4] - y] : c[0] === 'a' ? ['a', c[1] - x, c[2] - y, ...c.slice(3)] : ['p', c[1].map((q: Pt) => [q[0] - x, q[1] - y])]);
    v.geo = { visible: v.geo.visible.map(move), hidden: [], bends: v.geo.bends.map(move), cuts: [] };
  }
  for (const [n, [size, scale]] of tries.entries()) {
    const trial: Finding[] = [], s = startSheet(spec, sheet, index, total, size, scaleText(scale), trial, answer.features); if (!SCALES.some((k) => Math.abs(k - scale) < 1e-9)) s.say('warn', 'scale', `Scale ${scaleText(scale)} is not an ISO 5455 scale.`);
    const views: View[] = plan.map((v) => {
      if (v.spec.detail) { const parent = plan.find((q) => q.spec.id === v.spec.detail.of); if (!parent) throw new Error(`Detail ${v.spec.id} needs detail.of: the view it enlarges.`); clipDetail(v, parent, s.origin); v.parent = parent.spec.id; }
      const own = v.spec.scale ? parseScale(v.spec.scale) : v.spec.id === 'iso' || v.spec.flat ? (SCALES.find((k) => k <= scale / 2 + 1e-9) || scale) : scale, box = v.clip ? [v.clip.c[0] - v.clip.r, v.clip.c[1] - v.clip.r, v.clip.c[0] + v.clip.r, v.clip.c[1] + v.clip.r] : boxOf([...v.geo.visible, ...v.geo.hidden].map(polyline));
      const other = own !== scale ? ` (${scaleText(own)})` : '', name = v.spec.label ?? (v.spec.cut ? `${v.spec.id}–${v.spec.id}` : v.spec.detail ? v.spec.id : v.spec.flat ? WORDS[s.lang].flat : '');
      return Object.assign(v, { id: v.spec.id, scale: own, box, ox: 0, oy: 0, slot: undefined, bands: { left: 0, right: 0, above: 0, below: 0 }, label: `${name}${other}`.trim(), cuts: [], spots: undefined, turned: [] });
    });
    for (const v of views) { (v as any).turned = turnedAxes(v, answer.features); if ((v as any).line?.length > 2) dropJogs(v); }
    for (const v of views) for (const w of plan) if (w.parent === v.id && w.line) v.cuts.push({ id: w.id, pts: [], look: [-dot(w.dir, v.axes[0]), dot(w.dir, v.axes[1])] });
    for (const v of views) { if (v.scale !== scale || v.spec.detail || v.spec.flat || v.spec.free) continue; const slot = slotOf(views[0], v); if (slot && !views.some((o) => o.slot === slot)) v.slot = slot; }
    const rows = views.flatMap((v) => planRows(s, v, dims.filter((d: any) => d.view === v.id)));
    const last = n === tries.length - 1, spots_ = views.filter((v) => v.spec.at); for (const v of spots_) { v.ox = v.spec.at[0] - (v.box[0] + v.box[2]) / 2 * v.scale; v.oy = v.spec.at[1] + (v.box[1] + v.box[3]) / 2 * v.scale; }
    let fits = placeSlots(s, views, last ? 1 : 0); const boxes = [[s.block.x, s.block.y, s.block.w, s.block.h], ...views.filter((v) => v.slot || v.spec.at).map(taken)];
    for (const v of views.filter((k) => !k.slot && !k.spec.at).sort((a, b) => extent(b).w * extent(b).h - extent(a).w * extent(a).h)) { if (placeFree(s, v, boxes)) boxes.push(taken(v)); else { fits = false; if (last) { s.say('error', 'no-room', `View ${v.id} does not fit on ${size} at ${scaleText(scale)}.`); v.ox = -9999; } } }
    if (!fits && !last) continue;
    if (!fits) s.say('error', 'no-room', `The views do not fit on ${size} at ${scaleText(scale)}. Take a larger sheet, a smaller scale or another sheet.`);
    findings.push(...trial.filter((f) => !findings.some((o) => o.text === f.text))); s.findings = findings; s.views = views.filter((v) => v.ox > -9000);
    for (const v of s.views) drawView(s, v); for (const v of s.views) drawCallouts(s, v, plan);
    for (const r of rows) if (s.views.includes(r.view)) drawRow(s, r);
    for (const v of s.views) for (const w of plan) if (w.parent === v.id && w.tag) leader(s, { c: w.tag[0], r: w.tag[1] }, font().width(w.id, 5), 5, (x, y) => s.p.text(w.id, [x, y - 0.9], 5, 'start', false, 'DETAIL'), {});
    for (const v of s.views) drawNotes(s, v, dims.filter((d: any) => d.view === v.id));
    notes(s, sheet.notes || []);
    if (!fits) findings.splice(0, findings.length, ...findings.filter((f) => f.rule !== 'text-overlap' && (f.rule !== 'no-room' || !f.text.startsWith('No free')))); // all of it follows from the missing room
    (s as any).scale = scale; return s;
  }
  throw new Error('No sheet size fits.');
}

function notes(s: Sheet, list: string[]) {
  if (!list.length) return; const w = Math.max(...list.map((t) => font().width(t, 3.5))), h = list.length * 5.5; let spot: Pt | null = null;
  for (let y = s.block.y + s.block.h - h - 2; y > s.area.y && !spot; y -= 3) for (let x = s.area.x + 4; x + w < s.area.x + s.area.w - 4; x += 4) if (!s.used.count([x - 2, y - 2, w + 4, h + 4], 255 - VIEW) && !s.used.count([x, y, w, h], VIEW)) { spot = [x, y]; break; }
  if (!spot) { s.say('error', 'no-room', 'No free place for the notes.'); return; }
  list.forEach((t, i) => label(s, t, [spot![0], spot![1] + 3.5 + i * 5.5], 3.5, 'start'));
}

// --- assemblies ---------------------------------------------------------------------------------------------------------------------------
const wild = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
const dark = (hex: string) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.45).toString(16).padStart(2, '0')).join('')}`;

function readItems(spec: any, parts: any[], findings: Finding[]) {
  const say = (level: Finding['level'], rule: string, text: string) => findings.push({ level, rule, text }), taken_ = new Map<number, any>(), groups = (spec.groups || []).map((g: any, i: number) => ({ color: TINTS[i % TINTS.length], ...g }));
  const items = (spec.items || []).map((it: any) => {
    const found = parts.map((p, i) => [p, i] as [any, number]).filter(([p, i]) => !taken_.has(i) && [].concat(it.parts).some((g: string) => wild(g).test(p.label))).map(([, i]) => i), item = { ...it, found, group: groups.find((g: any) => g.id === it.group) };
    for (const i of found) taken_.set(i, item);
    if (!found.length) say('error', 'parts-list', `Item ${it.pos} (${it.name}) matches no part of the STEP.`);
    if (it.qty !== undefined && it.qty !== found.length && !it.pack) say('error', 'parts-list', `Item ${it.pos} (${it.name}): the list says ${it.qty}, the model has ${found.length}.`);
    if (it.group && !item.group) say('error', 'parts-list', `Item ${it.pos} names the unknown group "${it.group}".`);
    return { ...item, qty: it.qty ?? found.length };
  });
  const rest = parts.filter((p, i) => !taken_.has(i) && !(spec.ignore || []).some((g: string) => wild(g).test(p.label))); if (rest.length) say('error', 'parts-list', `${rest.length} part${rest.length === 1 ? ' has' : 's have'} no item number: ${rest.slice(0, 6).map((p) => p.label).join(', ')}${rest.length > 6 ? ' …' : ''}`);
  const seen = new Set(); for (const it of items) { if (seen.has(it.pos)) say('error', 'parts-list', `Item number ${it.pos} is used twice.`); seen.add(it.pos); }
  return { items, groups, of: taken_ };
}
const add = (a: number[] = [0, 0, 0], b: number[] = [0, 0, 0]) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

function assemblyRequest(view: any, book: any, parts: any[], scale: number, only?: Set<number>, fresh?: Set<number>, move?: any) {
  return { id: view.id, dir: lookOf(view.look || view.id), up: upOf(lookOf(view.look || view.id), view.up), scale, parts: parts.map((_, i) => {
    const it = book.of.get(i); if (!it || (only && !only.has(i)) || (view.groups && !view.groups.includes(it.group?.id)) || (view.hide || []).includes(it.pos)) return null;
    const isNew = !fresh || fresh.has(i), own = view.explode ? add(it.group?.explode, it.explode) : fresh && isNew ? wayIn(move, it) : [0, 0, 0];
    return { item: it.pos, shift: own, home: view.explode ? it.group?.explode || [0, 0, 0] : [0, 0, 0], fill: !isNew || (view.ghost || []).includes(it.group?.id) ? GHOST : view.color === false ? '#ffffff' : it.color || it.group?.color || '#dfe3e6' };
  }) };
}
function drawAssembly(s: Sheet, v: any, faded: boolean) {
  const { p, used } = s, [x, y, w, h] = v.geo.imageBox, a = s.at(v, [x, y + h]); p.image(`data:image/png;base64,${v.geo.image}`, [a[0], a[1], w * v.scale, h * v.scale]);
  const put = (l: Pt[], lw: number, layer: string) => { const q = l.map((k) => s.at(v, k)); p.line(q, lw, layer); used.path(q, LINES); };
  for (const l of v.geo.thin) put(l, p.thin * (faded ? 0.5 : 0.6), 'EDGE'); for (const l of v.geo.wide) put(l, p.thin * (faded ? 0.9 : 1.3), 'VISIBLE');
}
/** Thin chain lines from where a part belongs to where it is shown. */
function explosionLines(s: Sheet, v: any, only?: Set<any>) { for (const [item, list] of Object.entries(v.geo.centres) as any) if (!only || only.has(Number(item))) for (const [from, to] of list) if (Math.hypot(to[0] - from[0], to[1] - from[1]) * v.scale > 6) s.p.line([s.at(v, from), s.at(v, to)], s.p.thin * 0.72, 'EXPLODE', 'chain', '#59636d'); }

/** Item numbers in straight columns and rows around the view, in the order that keeps the leaders from crossing (ISO 6433). */
function balloons(s: Sheet, v: any, items: any[], area: number[]) {
  const r = 5, pitch = 12.5, tags = items.filter((it) => v.geo.anchors[it.pos]).map((it) => ({ it, a: s.at(v, [v.geo.anchors[it.pos][0], v.geo.anchors[it.pos][1]]) as Pt, at: [0, 0] as Pt, side: '' })), box = [v.ox + v.box[0] * v.scale, v.oy - v.box[3] * v.scale, v.ox + v.box[2] * v.scale, v.oy - v.box[1] * v.scale];
  for (const it of items) if (!v.geo.anchors[it.pos]) s.say('warn', 'balloon', `Item ${it.pos} (${it.name}) is not visible in view ${v.id}. Explode it or show it in another view.`);
  const x0 = Math.max(area[0] + r + 3, box[0] - 16), x1 = Math.min(area[2] - r - 3, box[2] + 16), y0 = area[1] + r + 3, y1 = area[3] - r - 3, room = Math.floor((y1 - y0) / pitch) + 1, mid = (box[0] + box[2]) / 2;
  tags.sort((a, b) => a.a[0] - b.a[0]); const left = tags.filter((t) => t.a[0] < mid).length, half = Math.max(Math.min(left, room), tags.length - room); tags.forEach((t, i) => { t.side = i < half ? 'l' : 'r'; });
  if (tags.length > 2 * room) s.say('error', 'balloon', `View ${v.id}: ${tags.length} item numbers need more room. Take a larger sheet or split by subassembly.`);
  const cross_ = (a: Pt, b: Pt, c: Pt, d: Pt) => { const o = (p: Pt, q: Pt, k: Pt) => (q[0] - p[0]) * (k[1] - p[1]) - (q[1] - p[1]) * (k[0] - p[0]); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0; };
  for (const side of ['l', 'r']) {
    const col = tags.filter((t) => t.side === side).sort((a, b) => a.a[1] - b.a[1]), ys = col.map((t) => Math.min(y1, Math.max(y0, t.a[1])));
    for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + pitch); const over = (ys.at(-1) || 0) - y1; if (over > 0) { ys[ys.length - 1] = y1; for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - pitch); }
    const slot = ys.map((y) => [side === 'l' ? x0 : x1, y] as Pt); col.forEach((t, i) => { t.at = slot[i]; });
    for (let pass = 0, again = true; again && pass < 40; pass++) { again = false; for (let i = 0; i < col.length; i++) for (let j = i + 1; j < col.length; j++) if (cross_(col[i].a, col[i].at, col[j].a, col[j].at)) { [col[i].at, col[j].at] = [col[j].at, col[i].at]; again = true; } }
  }
  let bad = 0; for (let i = 0; i < tags.length; i++) for (let j = i + 1; j < tags.length; j++) if (cross_(tags[i].a, tags[i].at, tags[j].a, tags[j].at)) bad++; if (bad) s.say('warn', 'leader-crossing', `View ${v.id}: ${bad} pair${bad === 1 ? '' : 's'} of leaders cross.`);
  for (const t of tags) {
    const d = Math.hypot(t.a[0] - t.at[0], t.a[1] - t.at[1]) || 1, edge: Pt = [t.at[0] + (t.a[0] - t.at[0]) / d * r, t.at[1] + (t.a[1] - t.at[1]) / d * r]; s.p.line([t.a, edge], 1.1, 'BALLOON', 'solid', '#ffffff'); s.p.line([t.a, edge], s.p.thin, 'BALLOON');
    s.p.fill([Array.from({ length: 12 }, (_, i) => [t.a[0] + 0.7 * Math.cos(i * Math.PI / 6), t.a[1] + 0.7 * Math.sin(i * Math.PI / 6)] as Pt)], '#000000', 'BALLOON');
    s.p.fill([Array.from({ length: 48 }, (_, i) => [t.at[0] + r * Math.cos(i * Math.PI / 24), t.at[1] + r * Math.sin(i * Math.PI / 24)] as Pt)], t.it.group?.color || '#ffffff', 'BALLOON_FILL'); s.p.circle(t.at, r, s.p.thin, 'BALLOON'); s.p.text(String(t.it.pos), [t.at[0], t.at[1] + 2.5], 5, 'middle', false, 'BALLOON');
    (v.done ||= new Set()).add(t.it.pos);
  }
}

/** Parts list, ISO 7573. On the drawing it stands on the title block and is read upwards; on its own sheet downwards. */
function partsList(s: Sheet, items: any[], x: number, y: number, up: boolean, cols = items.some((it) => it.material) ? [12, 16, 58, 66, 28] : [12, 16, 62, 90]) {
  const w = WORDS[s.lang], row = 6.5, head = [w.pos, w.qty, w.name, w.spec, w.material].slice(0, cols.length), fit = (t: string, width: number) => { let k = t; while (k && font().width(k, 3.5) > width - 2.4) k = k.slice(0, -1); if (k !== t) { s.say('warn', 'parts-list', `"${t}" is too long for the parts list.`); return `${k.slice(0, -1)}…`; } return t; };
  const line = (top: number, cells: string[], tint?: string, size = 3.5) => { let k = x; if (tint) s.p.fill([[[x, top], [x + cols[0], top], [x + cols[0], top + row], [x, top + row]]], tint, 'LIST_FILL'); cells.forEach((c, i) => { s.p.text(fit(c, cols[i]), i < 2 ? [k + cols[i] - 2, top + 5] : [k + 1.4, top + 5], size, i < 2 ? 'end' : 'start', false, 'LIST'); s.p.rect(k, top, cols[i], row, 0.18, 'LIST'); k += cols[i]; }); };
  const total = row * (items.length + 1), top = up ? y - total : y; line(up ? y - row : top, head);
  items.forEach((it, i) => line(up ? y - row * (i + 2) : top + row * (i + 1), [String(it.pos), String(it.qty), it.name || '', it.spec || '', it.material || ''].slice(0, cols.length), it.group?.color));
  const W = cols.reduce((a, b) => a + b, 0); s.p.rect(x, top, W, total, 0.5, 'LIST'); s.used.box([x - 1, top - 1, W + 2, total + 2], KEEP | TEXT); return [x, top, W, total];
}
function legend(s: Sheet, groups: any[], x: number, y: number) {
  label(s, WORDS[s.lang].groups, [x, y + 5], 5, 'start'); groups.forEach((g, i) => { const t = y + 9 + i * 7; s.p.fill([[[x, t], [x + 8, t], [x + 8, t + 4.5], [x, t + 4.5]]], g.color, 'LEGEND'); s.p.rect(x, t, 8, 4.5, 0.25, 'LEGEND'); label(s, `${g.id}  ${g.name}`, [x + 11, t + 4], 3.5, 'start'); });
}

async function assemblySheet(spec: any, sheet: any, index: number, total: number, file: string, parts: any[], book: any, findings: Finding[]) {
  const size = sheet.size || 'A2', views = sheet.views || [{ id: 'iso', explode: true }], fixed = sheet.scale ? parseScale(sheet.scale) : 0, trial: Finding[] = [], probe = startSheet(spec, sheet, index, total, size, '1:1', trial, null, { assembly: true }), listed = sheet.list ? book.items.filter((it: any) => sheet.list === true || [sheet.list].flat().includes(it.group?.id)) : [];
  const listHeight = listed.length ? 6.5 * (listed.length + 1) : 0, a = probe.area, free = listHeight > 60 || size === 'A4' ? [a.x + 4, a.y + 4, listHeight ? probe.block.x - 4 : a.x + a.w - 4, a.y + a.h - (listHeight ? 4 : probe.block.h + 6)] : [a.x + 4, a.y + 4, a.x + a.w - 4, probe.block.y - listHeight - 4];
  if (listHeight > probe.block.y - a.y) throw new Error(`The parts list has ${listed.length} rows and does not fit on ${size}. Give it its own sheet: {"list": true, "size": "A3"}.`);
  const ball = (v: any) => (v.balloons === false ? 4 : 24), flat = await engine.geometry({ kind: 'assembly', file, views: views.map((v: any) => ({ ...assemblyRequest(v, book, parts, 1), measure: true })) });
  const cols = sheet.columns || (views.length < 3 ? views.length : 2), rows = Math.ceil(views.length / cols), cw = (free[2] - free[0]) / cols, ch = (free[3] - free[1]) / rows;
  const fit = (v: any) => { const b = flat.views[v.id].box, w = cw - 2 * ball(v), h = ch - (v.label || views.length > 1 ? 14 : 4); return Math.min(w / (b[2] - b[0]), h / (b[3] - b[1])); }, pictorial = !fixed && views.every((v: any) => !v.scale && Math.max(...lookOf(v.look || v.id).map(Math.abs)) < 0.999); // pictures fill the sheet, views to measure from keep an ISO 5455 scale
  const common = fixed || (pictorial ? Math.min(...views.map(fit)) : SCALES.find((k) => views.every((v: any) => (v.scale ? true : k <= fit(v)))) || SCALES.at(-1)!);
  const scaleOf = (v: any) => (v.scale ? parseScale(v.scale) : common), geo = await engine.geometry({ kind: 'assembly', file, views: views.map((v: any) => assemblyRequest(v, book, parts, scaleOf(v))) }), s = startSheet(spec, sheet, index, total, size, pictorial ? '–' : scaleText(common), findings, null, { assembly: true });
  if (listed.length) partsList(s, listed, s.block.x, s.block.y, true);
  views.forEach((spec_: any, i: number) => {
    const g = geo.views[spec_.id], k = scaleOf(spec_), cx = free[0] + (i % cols + 0.5) * cw, cy = free[1] + (Math.floor(i / cols) + 0.5) * ch, v: any = { id: spec_.id, spec: spec_, scale: k, box: g.box, geo: g, ox: cx - (g.box[0] + g.box[2]) / 2 * k, oy: cy + (g.box[1] + g.box[3]) / 2 * k };
    if (k > fit(spec_) * 1.001) s.say('error', 'no-room', `View ${v.id} does not fit on ${size} at ${scaleText(k)}.`);
    drawAssembly(s, v, false); if (spec_.explode) explosionLines(s, v); const cell = [free[0] + (i % cols) * cw, free[1] + Math.floor(i / cols) * ch, free[0] + (i % cols + 1) * cw, free[1] + (Math.floor(i / cols) + 1) * ch];
    if (spec_.balloons !== false) balloons(s, v, book.items.filter((it: any) => assemblyVisible(spec_, it)), cell); s.views.push(v); const name = [spec_.label, k !== common ? `(${scaleText(k)})` : ''].filter(Boolean).join(' '); if (name) label(s, name, [cx, s.at(v, [0, g.box[3]])[1] - 5], 5, 'middle');
  });
  if (sheet.legend !== false && book.groups.length > 1 && views.some((v: any) => v.color !== false)) { const h = 9 + book.groups.length * 7, w = 14 + Math.max(...book.groups.map((g: any) => font().width(`${g.id}  ${g.name}`, 3.5))); let spot: Pt | null = null; for (let y = a.y + a.h - h - 5; y > a.y + 4 && !spot; y -= 4) for (let x = a.x + 6; x + w < a.x + a.w - 5; x += 4) if (!s.used.count([x - 3, y - 3, w + 6, h + 6], LINES | TEXT | KEEP)) { spot = [x, y]; break; } if (spot) legend(s, book.groups, spot[0], spot[1]); else s.say('warn', 'no-room', 'No free place for the legend of subassemblies.'); }
  notes(s, sheet.notes || []); return s;
}
const assemblyVisible = (v: any, it: any) => (!v.groups || v.groups.includes(it.group?.id)) && !(v.hide || []).includes(it.pos) && !(v.ghost || []).includes(it.group?.id) && (!v.only || v.only.includes(it.pos));

/** One picture per assembly step: what is there is grey, what is added has its colour and shows the way it goes in. */
const wayIn = (st: any, it: any): number[] => (Array.isArray(st.from) ? st.from : st.from?.[it.pos] || st.from?.['*']) || [0, 0, 0];
async function stepSheet(spec: any, sheet: any, index: number, total: number, file: string, parts: any[], book: any, findings: Finding[]) {
  const steps = sheet.steps, size = sheet.size || 'A3', cols = sheet.columns || (steps.length <= 2 ? steps.length : steps.length <= 6 ? 3 : 4), rows = Math.ceil(steps.length / cols), views: any[] = [], fixed = new Set<number>(book.items.filter((it: any) => (sheet.after || []).includes(it.pos)).flatMap((it: any) => it.found));
  // A step names items, or part of one: "44:*bracket*" is item 44 where the part name matches.
  const lists = steps.map((st: any, i: number) => st.items.map((k: any) => {
    const [, pos, glob] = /^(\w+)(?::(.+))?$/.exec(String(k)) || [], it = book.items.find((o: any) => String(o.pos) === pos); if (!it) throw new Error(`Step ${i + 1} adds the unknown item ${k}.`);
    const found = it.found.filter((p: number) => !glob || wild(glob).test(parts[p].label)); if (!found.length) throw new Error(`Step ${i + 1}: no part of item ${pos} is called ${glob}.`); return { it, found, qty: glob || !it.pack ? found.length : it.qty };
  }));
  for (const list of lists) for (let a = 0; a < list.length; a++) for (let b = list.length - 1; b > a; b--) if (list[a].it === list[b].it) { list[a] = { ...list[a], found: [...new Set([...list[a].found, ...list[b].found])], qty: list[a].qty + list[b].qty }; list.splice(b, 1); }
  const before: number[][] = [], fresh: Set<number>[] = []; lists.forEach((list: any[], i: number) => {
    before.push([...fixed]); fresh.push(new Set(list.flatMap((l) => l.found))); for (const l of list) if (l.found.some((p: number) => fixed.has(p))) findings.push({ level: 'warn', rule: 'steps', text: `Item ${l.it.pos} is added again in step ${i + 1}.` });
    for (const p of fresh[i]) fixed.add(p); views.push(assemblyRequest({ look: sheet.look || 'iso', ...steps[i], id: `s${i}`, groups: undefined }, book, parts, 1, new Set(fixed), fresh[i], steps[i]));
  });
  if (sheet.complete !== false) for (const it of book.items) { const left = it.found.filter((p: number) => !fixed.has(p)).length; if (left) findings.push({ level: 'error', rule: 'steps', text: `No step adds ${left === it.found.length ? '' : `${left} of `}item ${it.pos} (${it.name}).` }); }
  const measured = await engine.geometry({ kind: 'assembly', file, views: views.map((v) => ({ ...v, measure: true })) }), probe = new Paper(size), W = probe.w - 30, H = probe.h - 20 - 57, cw = W / cols, ch = (H - 4) / rows, boxes = views.map((v) => measured.views[v.id].box), same = !steps.some((x: any) => x.look), all = [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
  const way = await engine.geometry({ kind: 'paths', file, steps: lists.map((list: any[], i: number) => ({ fixed: before[i], moves: list.map((l) => ({ item: l.it.pos, parts: l.found, dir: wayIn(steps[i], l.it) })) })) });
  way.steps.forEach((list: any[], i: number) => { for (const b of list) { const it = book.items.find((o: any) => o.pos === b.item), by = [...new Set(b.by.map((p: number) => book.of.get(p)?.pos).filter(Boolean))]; findings.push({ level: 'warn', rule: 'blocked', text: `Step ${i + 1}: item ${b.item} (${it.name}) cannot come straight in from ${JSON.stringify(b.dir)}: item ${by.join(', ')} ${by.length > 1 ? 'are' : 'is'} in the way. ${b.free.length ? `Free from ${b.free.join(', ')}.` : 'No straight way along an axis is free: change the order, or check that it bends or screws in.'}` }); } });
  const text = lists.some((x: any) => x.length > 6) ? 34 : 25, need = same && sheet.still !== false ? [all] : boxes, scale = sheet.scale ? parseScale(sheet.scale) : Math.min(...need.map((b) => Math.min((cw - 10) / (b[2] - b[0]), (ch - text - 5) / (b[3] - b[1])))); // pictures to work from, so they fill their field
  const geo = await engine.geometry({ kind: 'assembly', file, views: views.map((v) => ({ ...v, scale })) }), s = startSheet(spec, sheet, index, total, size, sheet.scale ? scaleText(scale) : '–', findings, null, { assembly: true }), a = s.area;
  steps.forEach((st: any, i: number) => {
    const x = a.x + (i % cols) * cw, y = a.y + Math.floor(i / cols) * ch, g = geo.views[`s${i}`], b = same && sheet.still !== false ? all : g.box, v: any = { id: `s${i}`, spec: st, scale, box: g.box, geo: g, ox: x + cw / 2 - (b[0] + b[2]) / 2 * scale, oy: y + text + (ch - text) / 2 + (b[1] + b[3]) / 2 * scale };
    if (i % cols) s.p.line([[x, y + 6], [x, y + ch - 4]], 0.18, 'GRID', 'solid', '#9aa3ab'); if (i >= cols) s.p.line([[x + 5, y], [x + cw - 5, y]], 0.18, 'GRID', 'solid', '#9aa3ab');
    drawAssembly(s, v, true); explosionLines(s, v, new Set(lists[i].map((l: any) => l.it.pos))); s.views.push(v); s.p.text(String(sheet.first ? sheet.first + i : i + 1), [x + 6, y + 13], 7, 'start', false, 'STEP');
    const lines = wrap(st.title || '', cw - 24, 3.5); if (lines.length > 2) s.say('warn', 'steps', `The text of step ${i + 1} is longer than two lines.`); lines.slice(0, 2).forEach((l, k) => label(s, l, [x + 17, y + 9.5 + k * 5], 3.5, 'start'));
    let cx = x + 17, cy = y + 21; for (const { it, qty } of lists[i]) { const q = `${qty}×`; const w = font().width(q, 3.5); if (cx + w + 9 > x + cw - 3) { if (cy > y + 25) { s.say('warn', 'steps', `Step ${i + 1} adds more items than fit in two lines. Split it.`); break; } cx = x + 17; cy += 9; } s.p.text(q, [cx, cy + 1.75], 3.5); s.p.fill([Array.from({ length: 36 }, (_, m) => [cx + w + 5 + 3.6 * Math.cos(m * Math.PI / 18), cy + 3.6 * Math.sin(m * Math.PI / 18)] as Pt)], it.group?.color || '#ffffff', 'BALLOON_FILL'); s.p.circle([cx + w + 5, cy], 3.6, 0.25, 'BALLOON'); s.p.text(String(it.pos), [cx + w + 5, cy + 1.75], 3.5, 'middle', false, 'BALLOON'); cx += w + 11; }
  });
  notes(s, sheet.notes || []); return s;
}
function wrap(text: string, width: number, h: number) { const out: string[] = []; for (const word of text.split(/\s+/)) { const next = out.length ? `${out.at(-1)} ${word}` : word; if (out.length && font().width(next, h) <= width) out[out.length - 1] = next; else out.push(word); } return out; }

function listSheet(spec: any, sheet: any, index: number, total: number, book: any, findings: Finding[]) {
  const s = startSheet(spec, sheet, index, total, sheet.size || 'A3', '–', findings, null, { assembly: true }), a = s.area, columns = Math.floor((a.w - 4) / 184), room = [Math.floor((a.h - 14) / 6.5) - 1, Math.floor((s.block.y - a.y - 10) / 6.5) - 1]; let at = 0;
  for (let c = 0; c < columns && at < book.items.length; c++) { const last = c === columns - 1, n = room[last ? 1 : 0], x = last ? s.block.x : a.x + 4 + c * 184; partsList(s, book.items.slice(at, at + n), x, a.y + 5, false); at += n; }
  if (at < book.items.length) s.say('error', 'no-room', `The parts list has ${book.items.length} rows; ${at} fit on ${sheet.size || 'A3'}.`); return s;
}

// --- checks over the whole set --------------------------------------------------------------------------------------------------------------
function checkPart(sheets: Sheet[], features: any, title: any, findings: Finding[], origin: V3, notes_: string) {
  const say = (level: Finding['level'], rule: string, text: string) => { if (!findings.some((f) => f.text === text)) findings.push({ level, rule, text }); }, num = (v: number) => sheets[0].number(v), here = (q: V3) => `(${q.map((x, i) => num(x - origin[i])).join(' / ')})`, sized = new Set(sheets.flatMap((s) => [...s.sized])), radii = new Set(sheets.flatMap((s) => [...s.radii])), dims = sheets.flatMap((s) => s.dims);
  for (const f of [...features.holes, ...features.slots]) {
    const name = f.w ? `Slot ${num(f.w)} × ${num(f.l)}` : `Hole ⌀${num(f.d)}`, k = f.axis.findIndex((x: number) => Math.abs(x) > 0.999); if (!sized.has(f)) say('error', 'undimensioned', `${name} at ${here(f.at)} has no size on the drawing.`); if (f.bore && !sized.has(f.bore)) say('error', 'undimensioned', `The counterbore ⌀${num(f.bore.d)} at ${here(f.at)} has no size on the drawing.`);
    if (k < 0) continue; for (const i of [0, 1, 2]) if (i !== k && !sheets.some((s) => [...(s.placed as any)['xyz'[i]]].some((x: number) => Math.abs(x - f.at[i]) < 0.02))) say('error', 'undimensioned', `${name} at ${here(f.at)} has no position in ${'xyz'[i]}.`);
  }
  for (const b of features.bosses) if (!sized.has(b) && !dims.some((d) => Math.abs(d.to - d.from - b.d) < 0.01)) say('warn', 'undimensioned', `Boss ⌀${num(b.d)} at ${here(b.at)} has no diameter on the drawing.`);
  for (const [i, a] of ['x', 'y', 'z'].entries()) { const lo = features.box[0][i], hi = features.box[1][i]; if (!sheets.some((s) => { const p: Set<number> = (s.placed as any)[a]; return [...p].some((x) => Math.abs(x - lo) < 0.02) && [...p].some((x) => Math.abs(x - hi) < 0.02); }) && !features.bosses.some((b: any) => sized.has(b) && Math.abs(b.d - (hi - lo)) < 0.02)) say('error', 'undimensioned', `The overall size in ${a} (${num(hi - lo)}) is not on the drawing.`); }
  // The outside of a bend follows from its inside and the wall.
  const bend = (r: any) => !r.inside && features.radii.some((o: any) => o.inside && o.count === r.count && o.r < r.r && radii.has(Number(o.r.toFixed(2))) && dims.some((d) => Math.abs(d.to - d.from - (r.r - o.r)) < 0.01)), open = features.radii.filter((r: any) => r.r > 0.15 && !bend(r) && !radii.has(Number(r.r.toFixed(2))) && !notes_.includes(`R${num(r.r)}`)); if (open.length) say('warn', 'undimensioned', `No radius given for ${open.slice(0, 6).map((r: any) => `R${num(r.r)} (${r.count}×)`).join(', ')}. Dimension it or cover it with a note.`);
  for (const a of ['x', 'y', 'z']) { const all = dims.filter((d) => d.axis === a), whole = all.find((d) => all.length > 2 && all.every((o) => o.from >= d.from - 0.01 && o.to <= d.to + 0.01)); if (!whole) continue; let at = whole.from; const parts = all.filter((d) => d !== whole); for (let go = true; go && at < whole.to - 0.01;) { const next = parts.find((d) => Math.abs(d.from - at) < 0.01 && d.to > at + 0.01); go = Boolean(next); if (next) at = next.to; } if (Math.abs(at - whole.to) < 0.01) say('warn', 'closed-chain', `The ${a} dimensions form a closed chain with the overall size. Leave one out or mark it "ref": true.`); }
  if (!title.tolerances) say('warn', 'tolerances', 'No general tolerances. Set title.tolerances, for example "ISO 22081\\nDIN 2769 …" or "ISO 2768-m".');
  if (/ISO 2768-(?:[a-z]?[HKL]|2)|2768-[fmcv][HKL]/.test(title.tolerances || '')) say('warn', 'tolerances', 'ISO 2768-2 (classes H, K, L) was withdrawn in 2021 in favour of ISO 22081. Keep it only if the customer or course asks for it.');
  if (!title.material) say('warn', 'title-block', 'title.material is empty.');
  if (!features.valid) say('error', 'model', 'The solid is not valid. Repair the model first: the drawing would show its faults.');
}

/** A complete first drawing file: views, overall sizes, every hole. The author then replaces it with what the function needs. */
function draftPart(file: string, f: any) {
  const [lo, hi] = f.box, near = (a: number[]) => [...new Set(a.map((x) => Number(x.toFixed(3))))].sort((x, y) => x - y), axis = (g: any) => g.axis.findIndex((x: number) => Math.abs(x) > 0.999), all = [...f.holes, ...f.slots], dims: any[] = [], views: any[] = [{ id: 'front' }, { id: 'top' }, { id: 'left' }, { id: 'iso' }], home = ['left', 'front', 'top'], seen = [['y', 'z'], ['x', 'z'], ['x', 'y']];
  for (const k of [2, 1, 0]) {
    const mine = all.filter((g) => axis(g) === k); if (!mine.length) continue; const id = home[k];
    for (const a of seen[k]) { const i = 'xyz'.indexOf(a), at = near([lo[i], ...mine.map((g: any) => g.at[i])]).map((x) => Number((x - lo[i]).toFixed(3))); dims.push({ view: id, [a]: at, ...(at.length > 3 ? { style: 'running' } : {}) }); }
    const kinds = new Map<string, any>(); for (const g of mine) { const key = g.w ? `s${g.w}x${g.l}` : `h${g.d}${g.through}`; if (!kinds.has(key)) kinds.set(key, g); } for (const g of kinds.values()) dims.push({ view: id, hole: seen[k].map((a) => Number((g.at['xyz'.indexOf(a)] - lo['xyz'.indexOf(a)]).toFixed(3))) });
  }
  const round = new Set<string>(); for (const b of f.bosses) { const k = axis(b); if (k < 0 || round.has(`${b.d}/${k}`)) continue; round.add(`${b.d}/${k}`); dims.push({ view: home[k], boss: seen[k].map((a) => Number((b.at['xyz'.indexOf(a)] - lo['xyz'.indexOf(a)]).toFixed(3))) }); }
  dims.push({ view: 'front', x: [0, hi[0] - lo[0]].map((x) => Number(x.toFixed(3))) }, { view: 'front', z: [0, hi[2] - lo[2]].map((x) => Number(x.toFixed(3))) }, { view: 'top', y: [0, hi[1] - lo[1]].map((x) => Number(x.toFixed(3))) });
  return { source: path.basename(file), lang: 'de', origin: lo, title: { title: path.basename(file).replace(/\.\w+$/, ''), number: '', owner: '', creator: '', approver: '', date: '', material: '', tolerances: '' }, sheets: [{ views, dims }] };
}
function draftAssembly(file: string, parts: any[]) {
  const kinds = new Map<string, any>(); for (const p of parts) { const stem = p.label.replace(/[_ .-]?(?:M?\d+|[LR])$/i, '').replace(/[_ .-]?\d+$/, '') || p.label, key = `${stem}|${p.size.map((x: number) => x.toFixed(1)).join()}`; if (!kinds.has(key)) kinds.set(key, { stem, labels: [] }); kinds.get(key).labels.push(p.label); }
  const items = [...kinds.values()].map((k, i) => ({ pos: i + 1, name: k.stem, parts: [...new Set(k.labels)], group: 'A' }));
  return { source: path.basename(file), lang: 'de', assembly: true, title: { title: path.basename(file).replace(/\.\w+$/, ''), number: '', owner: '', creator: '', approver: '', date: '' }, groups: [{ id: 'A', name: '' }], items, sheets: [{ size: 'A2', views: [{ id: 'iso', explode: true }], list: true }, { size: 'A3', steps: [{ title: '', items: items.map((i) => i.pos), from: [0, 0, 40] }] }] };
}

async function init(file: string, out: string) {
  if (!/\.(?:step|stp|xbf)$/i.test(file)) throw new Error('A drawing needs exact geometry: export a STEP from the CAD program.');
  if (fs.existsSync(out)) throw new Error(`${out} exists. Choose another name or delete it first.`);
  const { parts } = await engine.geometry({ kind: 'parts', file }); let spec: any, features: any = null;
  if (parts.length > 1) spec = draftAssembly(file, parts); else { features = (await engine.geometry({ kind: 'part', file, views: [] })).features; spec = draftPart(file, features); }
  spec.source = path.relative(path.dirname(out), file) || file; fs.writeFileSync(out, `${JSON.stringify(spec, null, 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, x) => `[${x.replace(/\s*\n\s*/g, ' ')}]`)}\n`);
  return { spec: out, parts: parts.length > 1 ? parts.map((p: any) => ({ label: p.label, size: p.size })) : undefined, features };
}

async function build(file: string): Promise<{ sheets: Sheet[]; findings: Finding[] }> {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8')), here = path.dirname(file), at = (f: string) => { const p = path.resolve(here, f); if (!fs.existsSync(p)) throw new Error(`File not found: ${p}`); return p; }, findings: Finding[] = [], sheets: Sheet[] = [], source = at(spec.source); if (!/\.(?:step|stp|xbf)$/i.test(source)) throw new Error('source must be a STEP file.');
  if (!Array.isArray(spec.sheets) || !spec.sheets.length) throw new Error('The drawing file needs "sheets".'); if (spec.title?.logo) spec.title.logo = at(spec.title.logo); spec.title ||= {}; const total = spec.sheets.length;
  if (spec.assembly) {
    const { parts } = await engine.geometry({ kind: 'parts', file: source }), book = readItems(spec, parts, findings);
    for (const [i, sheet] of spec.sheets.entries()) sheets.push(sheet.steps ? await stepSheet(spec, sheet, i, total, source, parts, book, findings) : sheet.views || !sheet.list ? await assemblySheet(spec, sheet, i, total, source, parts, book, findings) : listSheet(spec, sheet, i, total, book, findings));
    const shown = new Set(sheets.flatMap((s) => s.views.flatMap((v: any) => [...(v.done || [])]))); if (shown.size) for (const it of book.items) if (it.found.length && !shown.has(it.pos)) findings.push({ level: 'error', rule: 'balloon', text: `Item ${it.pos} (${it.name}) has no item number on any view.` });
    return { sheets, findings };
  }
  const origin: V3 = spec.origin || [0, 0, 0], plans: any[][] = [], asks: any[] = [];
  spec.sheets.forEach((sheet: any, i: number) => { const plan: any[] = []; for (const v of sheet.views || []) { if (!v.id) throw new Error('Every view needs an id.'); if (v.flat) v.flat = at(v.flat); const { request, view } = readView(v, plan, origin); view.id = v.id; if (request) asks.push({ ...request, id: `${i}/${v.id}` }); plan.push(view); } plans.push(plan); });
  const answer = await engine.geometry({ kind: 'part', file: source, views: asks });
  spec.sheets.forEach((sheet: any, i: number) => sheets.push(partSheet(spec, sheet, i, total, { features: answer.features, views: Object.fromEntries(Object.entries(answer.views).filter(([k]) => k.startsWith(`${i}/`)).map(([k, g]) => [k.slice(k.indexOf('/') + 1), g])) }, plans[i], findings)));
  checkPart(sheets, answer.features, spec.title, findings, origin, spec.sheets.flatMap((x: any) => x.notes || []).join('\n')); return { sheets, findings };
}

/** Characters the ISO 3098 lettering lacks: the PDF would show them in another typeface. */
function checkLettering(sheets: Sheet[], findings: Finding[]) {
  const missing = new Map<string, string>(); for (const s of sheets) for (const m of s.p.marks) if (m.t === 'text') for (const ch of m.text) if (!font().has(ch)) missing.set(ch, m.text);
  for (const [ch, text] of missing) findings.push({ level: 'warn', rule: 'lettering', text: `The ISO 3098 font has no "${ch}" (in "${text}"). Write it another way.` });
}

/** Writes the PDF, and on request a picture and a DXF of every sheet. */
async function runDrawing(file: string, opts: { init?: string | null; out?: string | null; png?: boolean; dxf?: boolean }, print: (job: { pdf: { html: string; out: string }; png: { html: string; out: string; width: number; height: number }[] }) => void) {
  if (opts.init) return init(file, path.resolve(opts.init));
  if (!/\.json$/i.test(file)) throw new Error('drawing takes a drawing file. Make the first one with: clanker-preview drawing part.step --init part.drawing.json');
  const out = path.resolve(opts.out || file.replace(/(?:\.drawing)?\.json$/i, '.pdf')); if (!/\.pdf$/i.test(out)) throw new Error('--out must end in .pdf.');
  const { sheets, findings } = await build(file); checkLettering(sheets, findings);
  const stem = out.replace(/\.pdf$/i, ''), files: string[] = [], png = opts.png ? sheets.map((s, i) => ({ html: `<!doctype html><style>body{margin:0}svg{display:block}</style>${toSvg(s.p)}`, out: `${stem}-${i + 1}.png`, width: Math.round(s.p.w * 3.7796), height: Math.round(s.p.h * 3.7796) })) : [];
  fs.mkdirSync(path.dirname(out), { recursive: true });
  print({ png, pdf: { out, html: `<!doctype html><meta charset="utf-8"><title>${path.basename(stem)}</title><style>@font-face{font-family:osifont;src:url(data:font/ttf;base64,${font().bytes.toString('base64')})}${sheets.map((s, i) => `@page s${i}{size:${s.p.w}mm ${s.p.h}mm;margin:0}.s${i}{page:s${i};width:${s.p.w}mm;height:${s.p.h}mm}`).join('')}body{margin:0}div{break-after:page;overflow:hidden}div:last-child{break-after:auto}svg{display:block}</style>${sheets.map((s, i) => `<div class="s${i}">${toSvg(s.p, false)}</div>`).join('')}` } });
  files.push(...png.map((p) => p.out));
  if (opts.dxf) sheets.forEach((s, i) => { const name = `${stem}-${i + 1}.dxf`; fs.writeFileSync(name, toDxf(s.p)); files.push(name); });
  return { ok: !findings.some((f) => f.level === 'error'), output: out, files, sheets: sheets.map((s) => ({ size: s.p.size, scale: (s as any).scale ? scaleText((s as any).scale) : undefined })), findings };
}

function describeDrawing(r: any): string[] {
  if (r.spec) return [`drawing file: ${r.spec}`, ...(r.features ? [`${r.features.holes.length} holes · ${r.features.slots.length} slots · ${r.features.radii.length} radii · box ${r.features.box[1].map((x: number, i: number) => Number((x - r.features.box[0][i]).toFixed(3))).join(' × ')} mm`] : [`${r.parts.length} parts`]), 'Now replace the dimensions with what the function and the manufacture need, then run drawing on this file.'];
  const errors = r.findings.filter((f: Finding) => f.level === 'error').length;
  return [`PDF: ${r.output} (${r.sheets.map((s: any) => [s.size, s.scale].filter(Boolean).join(' ')).join(', ')})`, ...r.files.map((f: string) => `file: ${f}`), `check: ${errors ? `${errors} error${errors === 1 ? '' : 's'}` : 'no errors'} · ${r.findings.length - errors} warnings`, ...r.findings.map((f: Finding) => `  ${f.level} ${f.rule}: ${f.text}`)];
}

module.exports = { runDrawing, checkLettering, describeDrawing, build, init, engine, hatch, parseScale, scaleText };
