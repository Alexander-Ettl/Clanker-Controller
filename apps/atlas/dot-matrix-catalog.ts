// Unified catalog and renderers for Clanker Controller's dot-matrix animation families:
//   1. `current` — Sparse 16×16 CSS-animated dot-matrix (exact shipped <dot-matrix> shapes for the 13 live states + matching sparse proposals for extended states)
//   2. `static`  — Static Matrix (fixed LED grid cells stepping discrete frames with optional backplate)
//   3. `kinetic` — Kinetic Fluid (free-flying dots that glide, orbit, split, merge, bounce & project in 3D)
// Shared by the dedicated Atlas Dot Matrix page and the Component Map family specimens.

export type DotMatrixFamily = 'current' | 'static' | 'kinetic';

export type DotMatrixCategoryId = 'core' | 'engineering' | 'hardware' | 'workflow' | 'status';

export interface DotMatrixCategory {
  readonly id: DotMatrixCategoryId;
  readonly title: string;
  readonly subtitle: string;
}

export interface KineticDot {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly o: number;
}

export type StaticFrameCell = readonly [col: number, row: number, intensity: number];

export interface DotMatrixGlyph {
  readonly id: string;
  readonly name: string;
  readonly category: DotMatrixCategoryId;
  readonly shipped: boolean;
  readonly grid: string;
  readonly fps: number;
  readonly sampleLabel: string;
  readonly sampleDetail: string;
  readonly desc: string;
  readonly currentMarkup: string;
  readonly staticFrames: ReadonlyArray<ReadonlyArray<StaticFrameCell>>;
  readonly kinetic: (t: number) => KineticDot[];
}

export const DOT_MATRIX_FAMILIES: ReadonlyArray<{
  readonly id: DotMatrixFamily;
  readonly label: string;
  readonly short: string;
  readonly note: string;
}> = [
  {
    id: 'current',
    label: 'Current · Sparse CSS',
    short: 'Current',
    note: 'Shipped <dot-matrix> sparse 16×16 SVG + pure CSS keyframes (plus matching sparse drafts for extended states)',
  },
  {
    id: 'static',
    label: 'Static Matrix · LED Grid',
    short: 'Static',
    note: 'Fixed pixel grid cells (4×4 to 7×5) stepping discrete LED frames with optional grid backplate',
  },
  {
    id: 'kinetic',
    label: 'Kinetic Fluid · Free Dots',
    short: 'Kinetic',
    note: 'Free-flying dots that glide, orbit, split, merge, project in 3D, and morph smoothly between states',
  },
];

export const DOT_MATRIX_CATEGORIES: readonly DotMatrixCategory[] = [
  {
    id: 'core',
    title: 'Core agent & tool states',
    subtitle: 'All 13 shipped <dot-matrix> activities used in the status line, rail, and tool rows',
  },
  {
    id: 'engineering',
    title: 'Engineering, Git & build',
    subtitle: 'Branching, compiling, diffs, debugging, deploying, installing modules, and cleaning',
  },
  {
    id: 'hardware',
    title: 'Hardware, media & simulation',
    subtitle: '3D CAD, FEA stress, PCB routing, rendering, video, voice, documents, and charts',
  },
  {
    id: 'workflow',
    title: 'Workflow, memory & collaboration',
    subtitle: 'Checklists, approvals, context compaction, skills, queued turns, sync, encryption, and People',
  },
  {
    id: 'status',
    title: 'Status, health & alerts',
    subtitle: 'Verification, warnings, errors, knocked-out quota robot, offline, paused, and idle',
  },
];

// CSS shared by every `current` family SVG (matches extensions/chat/webview-src/scripts/dot-matrix.ts).
export const CURRENT_FAMILY_CSS = `
.dm-cur svg { display: block; width: 100%; height: 100%; }
.dm-cur .on { animation: dm-cur-on calc(1.6s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .scan { animation: dm-cur-scan calc(1.8s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .blink { animation: dm-cur-blink calc(1.1s / var(--dm-speed, 1)) steps(2, end) infinite; }
.dm-cur .orbit { animation: dm-cur-orbit calc(1.8s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .in { transform-origin: 8px 8px; animation: dm-cur-in calc(1.7s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .rise { animation: dm-cur-rise calc(1.5s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .drop { animation: dm-cur-drop calc(1.5s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .spin { transform-origin: 8px 8px; animation: dm-cur-spin calc(2.4s / var(--dm-speed, 1)) linear infinite; }
.dm-cur .flex { transform-origin: 3px 8px; animation: dm-cur-flex calc(1.8s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur .breathe { animation: dm-cur-breathe calc(2.2s / var(--dm-speed, 1)) ease-in-out infinite; }
.dm-cur.is-paused svg, .dm-cur.is-paused svg * { animation-play-state: paused !important; }
.dm-cur.is-reduced svg * { animation: none !important; }
.dm-cur.is-reduced svg { animation: dm-cur-breathe 2.4s ease-in-out infinite; }
@keyframes dm-cur-on { 0%, 100% { opacity: 0.22; } 35%, 55% { opacity: 1; } }
@keyframes dm-cur-scan { 0%, 100% { opacity: 0.2; } 40% { opacity: 1; } 75% { opacity: 0.25; } }
@keyframes dm-cur-blink { 0%, 48%, 100% { opacity: 1; } 52%, 96% { opacity: 0.16; } }
@keyframes dm-cur-orbit { 0%, 100% { transform: translate(0, 0); } 25% { transform: translate(1.4px, 0); } 50% { transform: translate(1.4px, 1.4px); } 75% { transform: translate(0, 1.4px); } }
@keyframes dm-cur-in { 0%, 100% { transform: scale(1.1); opacity: 0.45; } 50% { transform: scale(0.82); opacity: 1; } }
@keyframes dm-cur-rise { 0%, 100% { transform: translateY(1.2px); opacity: 0.35; } 50% { transform: translateY(-1.2px); opacity: 1; } }
@keyframes dm-cur-drop { 0%, 100% { transform: translateY(-1.2px); opacity: 0.35; } 50% { transform: translateY(1.2px); opacity: 1; } }
@keyframes dm-cur-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes dm-cur-flex { 0%, 100% { transform: rotate(0deg); } 50% { transform: rotate(8deg); } }
@keyframes dm-cur-breathe { 0%, 100% { opacity: 0.45; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .dm-cur svg, .dm-cur svg * { animation: none !important; }
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

const dot = (x: number, y: number, r = 1.25, motion = '', delay = 0, opacity = 1): string =>
  `<circle cx="${x}" cy="${y}" r="${r}"${motion ? ` class="${motion}"` : ''}${delay ? ` style="animation-delay:calc(${delay}s / var(--dm-speed, 1))"` : ''}${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`;

const scanRow = (y: number, delay: number): string =>
  `<g class="scan"${delay ? ` style="animation-delay:calc(${delay}s / var(--dm-speed, 1))"` : ''}>${dot(4.4, y)}${dot(8, y)}${dot(11.6, y)}</g>`;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);

// Parse compact ASCII grid frames: '#' = 1.0, '+' = 0.52, ':' = 0.28, '.' = 0.0
function parseFrames(cols: number, rows: number, frames: readonly (readonly string[])[]): StaticFrameCell[][] {
  return frames.map((lines) => {
    const cells: StaticFrameCell[] = [];
    for (let r = 0; r < rows; r++) {
      const line = lines[r] || '';
      for (let c = 0; c < cols; c++) {
        const ch = line[c] || '.';
        const v = ch === '#' ? 1 : ch === '+' ? 0.52 : ch === ':' ? 0.28 : 0;
        if (v > 0) cells.push([c, r, v]);
      }
    }
    return cells;
  });
}

export function gridPos(c: number, r: number, cols: number, rows: number): [number, number] {
  const padX = cols >= 6 ? 1.8 : 2.3;
  const padY = rows >= 6 ? 1.8 : 2.3;
  const spanX = 16 - padX * 2;
  const spanY = 16 - padY * 2;
  const x = cols === 1 ? 8 : padX + (c / (cols - 1)) * spanX;
  const y = rows === 1 ? 8 : padY + (r / (rows - 1)) * spanY;
  return [x, y];
}

export function gridRadius(cols: number, rows: number): number {
  const m = Math.max(cols, rows);
  if (m <= 3) return 1.5;
  if (m === 4) return 1.25;
  if (m === 5) return 1.05;
  if (m === 6) return 0.92;
  return 0.82;
}

export function createGlyphSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

export function currentSvgMarkup(glyph: DotMatrixGlyph): string {
  return `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${glyph.currentMarkup}</svg>`;
}

export function renderStaticInto(
  svg: SVGSVGElement,
  glyph: DotMatrixGlyph,
  t: number,
  showBackplate = true,
  frameOverride?: number,
): void {
  const [cols, rows] = glyph.grid.split('×').map(Number);
  const r = gridRadius(cols, rows);
  const frameIdx =
    frameOverride !== undefined
      ? ((frameOverride % glyph.staticFrames.length) + glyph.staticFrames.length) % glyph.staticFrames.length
      : Math.floor(Math.max(0, t) * glyph.fps) % glyph.staticFrames.length;
  const active = new Map<string, number>();
  for (const [c, row, v] of glyph.staticFrames[frameIdx]) active.set(`${c},${row}`, v);

  const total = cols * rows;
  while (svg.childElementCount < total) svg.appendChild(document.createElementNS(SVG_NS, 'circle'));
  while (svg.childElementCount > total) svg.lastElementChild?.remove();

  let k = 0;
  for (let row = 0; row < rows; row++) {
    for (let c = 0; c < cols; c++) {
      const circle = svg.children[k++] as SVGCircleElement;
      const [x, y] = gridPos(c, row, cols, rows);
      const v = active.get(`${c},${row}`) || 0;
      circle.setAttribute('cx', x.toFixed(2));
      circle.setAttribute('cy', y.toFixed(2));
      circle.setAttribute('r', (v > 0 ? r : r * 0.72).toFixed(2));
      circle.setAttribute('opacity', (v > 0 ? v : showBackplate ? 0.1 : 0).toFixed(2));
    }
  }
}

export interface KineticMorphState {
  readonly fromDots: readonly KineticDot[];
  readonly progress: number;
}

export function renderKineticInto(
  svg: SVGSVGElement,
  glyph: DotMatrixGlyph,
  t: number,
  morphState: KineticMorphState | null = null,
): KineticDot[] {
  const dots = glyph.kinetic(t);
  const count = dots.length;
  while (svg.childElementCount < count) svg.appendChild(document.createElementNS(SVG_NS, 'circle'));
  while (svg.childElementCount > count) svg.lastElementChild?.remove();
  for (let i = 0; i < count; i++) {
    const circle = svg.children[i] as SVGCircleElement;
    let d = dots[i];
    if (morphState && morphState.fromDots.length) {
      const from = morphState.fromDots[i % morphState.fromDots.length];
      const u = ease(clamp(morphState.progress, 0, 1));
      d = {
        x: lerp(from.x, d.x, u),
        y: lerp(from.y, d.y, u),
        r: lerp(from.r, d.r, u),
        o: lerp(from.o, d.o, u),
      };
    }
    circle.setAttribute('cx', d.x.toFixed(2));
    circle.setAttribute('cy', d.y.toFixed(2));
    circle.setAttribute('r', Math.max(0.1, d.r).toFixed(2));
    circle.setAttribute('opacity', clamp(d.o, 0, 1).toFixed(2));
  }
  return dots;
}

export const DOT_MATRIX_GLYPHS: readonly DotMatrixGlyph[] = [
  // =========================================================================
  // 1. CORE AGENT & TOOL STATES (13 — all shipped in <dot-matrix>)
  // =========================================================================
  {
    id: 'working',
    name: 'Thinking / Busy',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 5,
    sampleLabel: 'Thinking',
    sampleDetail: 'planning edits',
    desc: 'Current: 4-point diamond wave. Static: rotating LED ring. Kinetic: 4 dots orbit, converge & split.',
    currentMarkup:
      dot(8, 3.5, 1.45, 'on') +
      dot(12.5, 8, 1.45, 'on', 0.4) +
      dot(8, 12.5, 1.45, 'on', 0.8) +
      dot(3.5, 8, 1.45, 'on', 1.2) +
      dot(8, 8, 1.05, '', 0, 0.3),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '...+.', ':.+..', '.....', '.....'],
      ['..+..', '...#.', '..+..', '...:.', '.....'],
      ['.....', '...+.', '..+.#', '...+.', '.....'],
      ['.....', '...:.', '..+..', '...#.', '..+..'],
      ['.....', '.....', '..+.:', '.+...', '..#..'],
      ['.....', '.:...', '..+..', '.#...', '..+..'],
      ['.....', '.+...', '#+.+.', '.+...', '.....'],
      ['..+..', '.#...', '..+..', '.:...', '.....'],
    ]),
    kinetic(t) {
      const cyc = (t * 0.55) % 1;
      const pull = cyc < 0.45 ? 0 : cyc < 0.65 ? ease((cyc - 0.45) / 0.2) : 1 - ease((cyc - 0.65) / 0.35);
      const rot = cyc * Math.PI * 1.5;
      const dist = lerp(4.6, 0.35, pull);
      const r = lerp(1.35, 1.85, pull);
      const dots: KineticDot[] = [];
      for (let i = 0; i < 4; i++) {
        const a = rot + (i * Math.PI) / 2;
        dots.push({ x: 8 + Math.cos(a) * dist, y: 8 + Math.sin(a) * dist, r, o: lerp(0.95, 0.85, pull) });
      }
      dots.push({ x: 8, y: 8, r: lerp(0.8, 2.1, pull), o: lerp(0.28, 1, pull) });
      return dots;
    },
  },
  {
    id: 'writing',
    name: 'Writing Reply',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 5,
    sampleLabel: 'Writing reply',
    sampleDetail: 'streaming markdown',
    desc: 'Current: staggered 3-line dot typing. Static: 3 rows type out pixel-by-pixel. Kinetic: live caret spawns dots.',
    currentMarkup:
      dot(4.1, 4.2, 1.25, 'on') +
      dot(8, 4.2, 1.25, 'on', 0.22) +
      dot(11.9, 4.2, 1.25, 'on', 0.44) +
      dot(4.1, 8, 1.25, 'on', 0.7) +
      dot(8, 8, 1.25, 'on', 0.92) +
      dot(4.1, 11.8, 1.25, '', 0, 0.45),
    staticFrames: parseFrames(5, 5, [
      ['##...', '.....', '.....', '.....', '.....'],
      ['####.', '.....', '.....', '.....', '.....'],
      ['#####', '.....', '##...', '.....', '.....'],
      ['#####', '.....', '####.', '.....', '.....'],
      ['#####', '.....', '#####', '.....', '###..'],
      ['+++++', '.....', '+++++', '.....', '+++..'],
    ]),
    kinetic(t) {
      const p = (t * 0.5) % 1;
      const total = p * 9.5;
      const dots: KineticDot[] = [];
      const rows: ReadonlyArray<readonly [number, number]> = [[4.2, 4], [8.0, 4], [11.8, 3]];
      let idx = 0;
      let caret = { x: 3.2, y: 4.2 };
      for (const [ry, count] of rows) {
        for (let c = 0; c < count; c++) {
          const x = 3.2 + c * 3.1;
          const vis = clamp(total - idx, 0, 1);
          if (vis > 0.02) {
            dots.push({ x, y: ry, r: 1.15 * ease(vis), o: 0.25 + 0.7 * ease(vis) });
            caret = { x: x + 1.6 * vis, y: ry };
          }
          idx++;
        }
      }
      dots.push({ x: clamp(caret.x, 3.2, 13.0), y: caret.y, r: 1.35, o: 1 });
      return dots;
    },
  },
  {
    id: 'read',
    name: 'Read / View File',
    category: 'core',
    shipped: true,
    grid: '4×4',
    fps: 4,
    sampleLabel: 'Reading file',
    sampleDetail: 'dot-matrix.ts',
    desc: 'Current: 3-row top-to-bottom scan. Static: LED scan bar sweeps 4 rows. Kinetic: magnifying focus bar glides down.',
    currentMarkup: scanRow(4, 0) + scanRow(8, 0.5) + scanRow(12, 1),
    staticFrames: parseFrames(4, 4, [
      ['####', '++++', '::::', '::::'],
      ['++++', '####', '++++', '::::'],
      ['::::', '++++', '####', '++++'],
      ['::::', '::::', '++++', '####'],
    ]),
    kinetic(t) {
      const scanY = 2.6 + ((Math.sin(t * 2.5 - Math.PI / 2) + 1) / 2) * 10.8;
      const dots: KineticDot[] = [];
      for (let r = 0; r < 4; r++) {
        const y = 2.6 + r * 3.6;
        const near = clamp(1 - Math.abs(y - scanY) / 3.4, 0, 1);
        const cols = r === 3 ? 3 : 4;
        for (let c = 0; c < cols; c++) {
          const x = 2.7 + c * 3.5;
          dots.push({ x, y: y + (y - scanY) * 0.05 * near, r: 0.95 + near * 0.55, o: 0.26 + near * 0.74 });
        }
      }
      return dots;
    },
  },
  {
    id: 'search',
    name: 'Grep / Search',
    category: 'core',
    shipped: true,
    grid: '6×6',
    fps: 3.2,
    sampleLabel: 'Searching files',
    sampleDetail: 'parseHeader',
    desc: 'Current: lens orbiting corner anchors. Static: 6×6 pixel loupe steps corners. Kinetic: smooth loupe locks on matches.',
    currentMarkup:
      dot(3.5, 3.5, 1.1, '', 0, 0.35) +
      dot(11, 3.5, 1.1, '', 0, 0.35) +
      dot(3.5, 11, 1.1, '', 0, 0.35) +
      dot(12.4, 12.4, 1.35) +
      `<g class="orbit">${dot(6.6, 6.6, 1.75)}${dot(9.6, 9.6, 1.15, '', 0, 0.7)}</g>`,
    staticFrames: parseFrames(6, 6, [
      ['.##...', '#..#..', '#..#..', '.##+..', '....+.', '....:#'],
      ['...##.', '..#..#', '..#..#', '..+##.', '.:....', '#.....'],
      [':.....', '.+....', '..##..', '.#..#.', '.#..#.', '..##..'],
      ['.....:', '....+.', '.##...', '#..#..', '#..#..', '.##...'],
    ]),
    kinetic(t) {
      const a = t * 1.9;
      const lx = 6.6 + Math.cos(a) * 1.9;
      const ly = 6.4 + Math.sin(a * 2) * 1.4;
      const targets: ReadonlyArray<readonly [number, number]> = [[3.0, 3.2], [12.8, 3.4], [3.2, 12.6], [12.4, 8.2]];
      const dots: KineticDot[] = targets.map(([tx, ty]) => {
        const d = Math.hypot(tx - lx, ty - ly);
        const hit = clamp(1 - d / 4.4, 0, 1);
        return { x: tx, y: ty, r: 0.78 + hit * 0.72, o: 0.2 + hit * 0.8 };
      });
      for (let i = 0; i < 6; i++) {
        const ra = (i * Math.PI * 2) / 6;
        dots.push({ x: lx + Math.cos(ra) * 2.75, y: ly + Math.sin(ra) * 2.75, r: 0.92, o: 0.96 });
      }
      dots.push({ x: lx + 3.0, y: ly + 3.0, r: 1.05, o: 0.94 });
      dots.push({ x: lx + 4.4, y: ly + 4.4, r: 1.15, o: 0.98 });
      return dots;
    },
  },
  {
    id: 'edit',
    name: 'Edit / Patch',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Editing file',
    sampleDetail: 'atlas-app.ts',
    desc: 'Current: diagonal stylus + blinking caret. Static: stylus writes baseline pixels. Kinetic: nib glides leaving ink dots.',
    currentMarkup:
      dot(11.8, 4.2, 1.35) + dot(8.2, 7.8, 1.35) + dot(4.6, 11.4, 1.35) + dot(11.8, 11.8, 1.35, 'blink'),
    staticFrames: parseFrames(5, 5, [
      ['...#.', '..#..', '.#...', '#....', '+....'],
      ['...#.', '..#..', '.#...', '#....', '#....'],
      ['...#.', '..#..', '.#...', '#....', '#+#..'],
      ['...#.', '..#..', '.#...', '#....', '#+##.'],
      ['...#.', '..#..', '.#...', '#....', '#.###'],
    ]),
    kinetic(t) {
      const p = (t * 0.65) % 1;
      const penX = lerp(3.4, 12.2, ease(Math.min(1, p / 0.78)));
      const penY = 12.2 + Math.sin(p * Math.PI * 6) * 0.4;
      const dots: KineticDot[] = [
        { x: penX, y: penY, r: 1.35, o: 1 },
        { x: penX + 2.2, y: penY - 2.2, r: 1.2, o: 0.9 },
        { x: penX + 4.4, y: penY - 4.4, r: 1.05, o: 0.75 },
      ];
      for (let i = 0; i < 4; i++) {
        const ix = 3.2 + i * 2.9;
        const show = clamp((penX - ix) / 1.4, 0, 1);
        if (show > 0.05) dots.push({ x: ix, y: 12.4, r: 1.05 * show, o: 0.85 * show });
      }
      return dots;
    },
  },
  {
    id: 'shell',
    name: 'Shell Command',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 3.5,
    sampleLabel: 'Running command',
    sampleDetail: 'npm run typecheck',
    desc: 'Current: >_ chevron with blinking cursor pair. Static: crisp LED prompt. Kinetic: chevron recoils launching packets.',
    currentMarkup:
      dot(3.8, 4.8, 1.2) +
      dot(6.4, 7.6, 1.2) +
      dot(3.8, 10.4, 1.2) +
      dot(9.4, 11, 1.2, 'blink') +
      dot(12.4, 11, 1.2, 'blink'),
    staticFrames: parseFrames(5, 5, [
      ['#....', '.#...', '..#..', '.#...', '#.##.'],
      ['#....', '.#...', '..#..', '.#...', '#....'],
      ['+....', '.#...', '..#..', '.#...', '#.##.'],
      ['#....', '.#...', '..#..', '.#...', '#..+.'],
    ]),
    kinetic(t) {
      const p = (t * 0.9) % 1;
      const recoil = Math.sin(Math.min(1, p * 4) * Math.PI) * 0.8;
      const dots: KineticDot[] = [
        { x: 3.2 - recoil, y: 4.2, r: 1.2, o: 0.95 },
        { x: 5.8 - recoil, y: 7.4, r: 1.3, o: 1 },
        { x: 3.2 - recoil, y: 10.6, r: 1.2, o: 0.95 },
      ];
      const px = lerp(6.6, 13.0, ease(p));
      const fade = p < 0.8 ? 1 : 1 - (p - 0.8) / 0.2;
      dots.push({ x: px, y: 11.2, r: 1.25, o: fade });
      dots.push({ x: Math.max(6.4, px - 2.3), y: 11.2, r: 0.95, o: fade * 0.55 });
      return dots;
    },
  },
  {
    id: 'test',
    name: 'Running Tests',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Running tests',
    sampleDetail: 'atlas-variants.mts',
    desc: 'Current: 4-dot check wave. Static: checkmark fills pixel-by-pixel. Kinetic: bubbling dots snap into a check.',
    currentMarkup:
      dot(3.8, 8.4, 1.35, 'on') +
      dot(6.6, 11.2, 1.35, 'on', 0.35) +
      dot(9.4, 8.4, 1.35, 'on', 0.35) +
      dot(12.2, 5.6, 1.35, 'on', 0.7),
    staticFrames: parseFrames(5, 5, [
      ['.....', '.....', '#....', '.....', '.....'],
      ['.....', '.....', '+....', '.#...', '.....'],
      ['.....', '.....', '+....', '.+...', '..#..'],
      ['.....', '.....', '+....', '.+.#.', '..+..'],
      ['....#', '...#.', '#..+.', '.#...', '..#..'],
      ['....#', '...#.', '#....', '.#...', '..#..'],
    ]),
    kinetic(t) {
      const p = (t * 0.55) % 1;
      const targets: ReadonlyArray<readonly [number, number]> = [[3.0, 8.6], [5.8, 11.6], [8.8, 8.4], [12.0, 5.2]];
      const snap = p < 0.45 ? ease(p / 0.45) : p < 0.82 ? 1 : 1 - ease((p - 0.82) / 0.18);
      return targets.map(([tx, ty], i) => {
        const bx = 5.2 + i * 1.9 + Math.sin(t * 4 + i * 1.7) * 1.1;
        const by = 11.5 - ((t * 5 + i * 2.1) % 6.5);
        return { x: lerp(bx, tx, snap), y: lerp(by, ty, snap), r: lerp(1.05, 1.38, snap), o: lerp(0.55, 1, snap) };
      });
    },
  },
  {
    id: 'web',
    name: 'Web Search',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Searching web',
    sampleDetail: 'docs.astro.build',
    desc: 'Current: antipodal dot ring. Static: pixel globe with sweeping meridian. Kinetic: 3D spinning sphere of dots.',
    currentMarkup:
      dot(8, 3, 1.15, 'on') +
      dot(8, 13, 1.15, 'on') +
      dot(11.5, 4.5, 1.15, 'on', 0.4) +
      dot(4.5, 11.5, 1.15, 'on', 0.4) +
      dot(13, 8, 1.15, 'on', 0.8) +
      dot(3, 8, 1.15, 'on', 0.8) +
      dot(11.5, 11.5, 1.15, 'on', 1.2) +
      dot(4.5, 4.5, 1.15, 'on', 1.2) +
      dot(8, 8, 1.1, '', 0, 0.45),
    staticFrames: parseFrames(5, 5, [
      ['.###.', '#...#', '#...#', '#...#', '.###.'],
      ['.###.', '##..#', '##..#', '##..#', '.###.'],
      ['.###.', '#.#.#', '#.#.#', '#.#.#', '.###.'],
      ['.###.', '#..##', '#..##', '#..##', '.###.'],
    ]),
    kinetic(t) {
      const dots: KineticDot[] = [];
      const R = 5.2;
      const rot = t * 1.5;
      const rings: ReadonlyArray<readonly [number, number]> = [[0, 6], [0.75, 4], [-0.75, 4]];
      for (const [lat, n] of rings) {
        const cr = Math.cos(lat);
        const y3 = Math.sin(lat);
        for (let i = 0; i < n; i++) {
          const lon = rot + (i / n) * Math.PI * 2 + lat;
          const x3 = cr * Math.cos(lon);
          const z3 = cr * Math.sin(lon);
          const depth = (z3 + 1) / 2;
          dots.push({ x: 8 + x3 * R, y: 8 + y3 * R, r: 0.65 + depth * 0.72, o: 0.22 + depth * 0.78 });
        }
      }
      return dots;
    },
  },
  {
    id: 'agent',
    name: 'Subagent / Swarm',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Coordinating agents',
    sampleDetail: '3 active workers',
    desc: 'Current: 3-pod triangle pulse. Static: hub pulsing to 3 worker nodes. Kinetic: parent splits into 3 workers & merges.',
    currentMarkup:
      dot(8, 3.5, 1.55, 'on') +
      dot(12.2, 11.6, 1.55, 'on', 0.53) +
      dot(3.8, 11.6, 1.55, 'on', 1.06) +
      dot(8, 8.4, 0.95, '', 0, 0.32),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '.....', '.....', '.....', '+.+.+'],
      ['..+..', '..#..', '.#.#.', '.....', '+.+.+'],
      ['..+..', '..+..', '.+...', '#....', '+.+.+'],
      ['..+..', '..+..', '..+..', '..#..', '+.+.+'],
      ['..+..', '..+..', '...+.', '....#', '+.+.+'],
      ['..#..', '.....', '.....', '.....', '#.#.#'],
    ]),
    kinetic(t) {
      const p = (t * 0.55) % 1;
      const spread = p < 0.35 ? ease(p / 0.35) : p < 0.72 ? 1 : 1 - ease((p - 0.72) / 0.28);
      const spin = p * Math.PI * 1.2;
      const dots: KineticDot[] = [{ x: 8, y: 8, r: lerp(2.1, 1.35, spread), o: 1 }];
      for (let i = 0; i < 3; i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / 3 + spin * 0.25;
        const d = spread * 4.8;
        dots.push({ x: 8 + Math.cos(a) * d, y: 8 + Math.sin(a) * d, r: lerp(0.9, 1.45, spread), o: 0.92 });
      }
      return dots;
    },
  },
  {
    id: 'bridge',
    name: 'Clanker Bridge / Dot',
    category: 'core',
    shipped: true,
    grid: '6×3',
    fps: 5,
    sampleLabel: 'Contacting Clanker',
    sampleDetail: 'relaying to Dot',
    desc: 'Current: 2 endpoints with relay pair. Static: 6×3 packet hop. Kinetic: dot arcs between endpoints swelling each side.',
    currentMarkup:
      dot(3.2, 8, 1.65) + dot(6.6, 8, 1.1, 'on') + dot(9.4, 8, 1.1, 'on', 0.4) + dot(12.8, 8, 1.65),
    staticFrames: parseFrames(6, 3, [
      ['......', '#....#', '......'],
      ['......', '##...#', '......'],
      ['......', '#+#..#', '......'],
      ['......', '#..#+#', '......'],
      ['......', '#...##', '......'],
      ['......', '#..#+#', '......'],
      ['......', '#+#..#', '......'],
    ]),
    kinetic(t) {
      const p = (t * 0.75) % 1;
      const forward = p < 0.5;
      const u = ease(forward ? p * 2 : (p - 0.5) * 2);
      const px = forward ? lerp(3.2, 12.8, u) : lerp(12.8, 3.2, u);
      const py = 8 + (forward ? -1 : 1) * Math.sin(u * Math.PI) * 2.6;
      const leftSwell = clamp(1 - Math.abs(px - 3.2) / 2.2, 0, 1);
      const rightSwell = clamp(1 - Math.abs(px - 12.8) / 2.2, 0, 1);
      return [
        { x: 3.2, y: 8, r: 1.65 + leftSwell * 0.55, o: 0.95 },
        { x: 12.8, y: 8, r: 1.65 + rightSwell * 0.55, o: 0.95 },
        { x: px, y: py, r: 1.15, o: 0.95 },
      ];
    },
  },
  {
    id: 'waiting',
    name: 'Waiting / Timer',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Waiting on timer',
    sampleDetail: 'reset in 4m 12s',
    desc: 'Current: hourglass bars with blinking neck grain. Static: sand steps down. Kinetic: gravity grain pools below.',
    currentMarkup:
      dot(4.8, 3.6, 1.15) +
      dot(8, 3.6, 1.15) +
      dot(11.2, 3.6, 1.15) +
      dot(8, 8, 1.35, 'blink') +
      dot(4.8, 12.4, 1.15, '', 0, 0.5) +
      dot(8, 12.4, 1.15) +
      dot(11.2, 12.4, 1.15, '', 0, 0.5),
    staticFrames: parseFrames(5, 5, [
      ['#####', '.###.', '..+..', '.....', '#####'],
      ['#####', '.#+#.', '..#..', '..+..', '#####'],
      ['#####', '..#..', '..+..', '..#..', '#####'],
      ['#####', '..+..', '..#..', '.#+#.', '#####'],
      ['#####', '.....', '..+..', '.###.', '#####'],
    ]),
    kinetic(t) {
      const p = (t * 0.7) % 1;
      const dots: KineticDot[] = [
        { x: 4.2, y: 2.8, r: 1.0, o: 0.65 },
        { x: 8, y: 2.8, r: 1.0, o: 0.65 },
        { x: 11.8, y: 2.8, r: 1.0, o: 0.65 },
        { x: 4.2, y: 13.2, r: 1.0, o: 0.65 },
        { x: 8, y: 13.2, r: 1.0, o: 0.65 },
        { x: 11.8, y: 13.2, r: 1.0, o: 0.65 },
      ];
      const drop = p * p;
      dots.push({ x: 8, y: lerp(4.6, 11.6, drop), r: 1.15, o: 1 });
      dots.push({ x: 8, y: 4.8, r: lerp(1.5, 0.75, p), o: 0.9 });
      dots.push({ x: 8, y: 11.2, r: lerp(0.85, 1.75, p), o: 0.95 });
      return dots;
    },
  },
  {
    id: 'preparing',
    name: 'Preparing / Boot',
    category: 'core',
    shipped: true,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Getting ready',
    sampleDetail: 'warming clankerd',
    desc: 'Current: 4 corners pulsing inward. Static: outer pixels collapse into core. Kinetic: 4 corner dots swoop & fuse.',
    currentMarkup:
      `<g class="in">${dot(4.2, 4.2, 1.35)}${dot(11.8, 4.2, 1.35)}${dot(4.2, 11.8, 1.35)}${dot(11.8, 11.8, 1.35)}</g>` +
      dot(8, 8, 1.1, '', 0, 0.5),
    staticFrames: parseFrames(5, 5, [
      ['#...#', '.....', '..:..', '.....', '#...#'],
      ['+...+', '.#.#.', '..+..', '.#.#.', '+...+'],
      ['.....', '.+.#.', '..#..', '.#.+.', '.....'],
      ['.....', '..+..', '.+##+', '..+..', '.....'],
    ]),
    kinetic(t) {
      const p = (t * 0.75) % 1;
      const inward = Math.sin(p * Math.PI);
      const offset = lerp(4.6, 1.2, ease(inward));
      const corners: ReadonlyArray<readonly [number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      const dots: KineticDot[] = corners.map(([sx, sy]) => ({
        x: 8 + sx * offset,
        y: 8 + sy * offset,
        r: lerp(1.15, 1.35, inward),
        o: lerp(0.45, 0.95, inward),
      }));
      dots.push({ x: 8, y: 8, r: lerp(0.9, 1.8, inward), o: lerp(0.35, 1, inward) });
      return dots;
    },
  },
  {
    id: 'other',
    name: 'Neutral / Generic Tool',
    category: 'core',
    shipped: true,
    grid: '4×4',
    fps: 4.5,
    sampleLabel: 'Running tool',
    sampleDetail: 'mcp.custom_op',
    desc: 'Current: 2×2 chasing square fallback. Static: 4×4 inner square stepping clockwise. Kinetic: 4 dots breathing in a soft square.',
    currentMarkup:
      dot(5.6, 5.6, 1.6, 'on') +
      dot(10.4, 5.6, 1.6, 'on', 0.4) +
      dot(10.4, 10.4, 1.6, 'on', 0.8) +
      dot(5.6, 10.4, 1.6, 'on', 1.2),
    staticFrames: parseFrames(4, 4, [
      ['....', '.#+.', '.++.', '....'],
      ['....', '.+#.', '.++.', '....'],
      ['....', '.++.', '.+#.', '....'],
      ['....', '.++.', '.#+.', '....'],
    ]),
    kinetic(t) {
      const phase = t * 2.4;
      const pts: ReadonlyArray<readonly [number, number]> = [[-2.7, -2.7], [2.7, -2.7], [2.7, 2.7], [-2.7, 2.7]];
      return pts.map(([dx, dy], i) => {
        const pulse = (Math.sin(phase - i * (Math.PI / 2)) + 1) / 2;
        const scale = 0.88 + pulse * 0.24;
        return { x: 8 + dx * scale, y: 8 + dy * scale, r: 1.2 + pulse * 0.45, o: 0.35 + pulse * 0.65 };
      });
    },
  },

  // =========================================================================
  // 2. ENGINEERING, GIT & BUILD (8)
  // =========================================================================
  {
    id: 'git',
    name: 'Git Branch / Merge',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Running git',
    sampleDetail: 'merge feat/atlas',
    desc: 'Current: trunk + pulsing branch commit. Static: commit pixel climbs & merges. Kinetic: dot splits out & merges into main.',
    currentMarkup:
      dot(5, 3.6, 1.35) +
      dot(5, 8, 1.15, '', 0, 0.55) +
      dot(5, 12.4, 1.35) +
      dot(11, 5.8, 1.35, 'on') +
      dot(8.2, 8.8, 1.05, 'on', 0.45),
    staticFrames: parseFrames(5, 5, [
      ['.#...', '.#...', '.#...', '.#...', '.#...'],
      ['.#...', '.#...', '.#...', '.#+..', '.#...'],
      ['.#...', '.#...', '.#.#.', '.#+..', '.#...'],
      ['.#...', '.##+.', '.#.+.', '.#...', '.#...'],
      ['.#...', '.#...', '.#...', '.#...', '.#...'],
    ]),
    kinetic(t) {
      const p = (t * 0.55) % 1;
      const dots: KineticDot[] = [
        { x: 5.0, y: 12.8, r: 1.25, o: 0.9 },
        { x: 5.0, y: 8.0, r: 1.1, o: 0.55 },
        { x: 5.0, y: 3.2, r: 1.35 + clamp(1 - Math.abs(p - 0.85) * 6, 0, 1) * 0.45, o: 0.98 },
      ];
      const y = lerp(12.8, 3.2, ease(p));
      const branchX = 5.0 + Math.sin(p * Math.PI) * 6.4;
      dots.push({ x: branchX, y, r: 1.3, o: 1 });
      dots.push({ x: 5.0, y: lerp(12.8, 3.2, ease(clamp(p * 1.05, 0, 1))), r: 1.05, o: 0.7 });
      return dots;
    },
  },
  {
    id: 'build',
    name: 'Build / Compile',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 5,
    sampleLabel: 'Building bundle',
    sampleDetail: 'cargo build --release',
    desc: 'Current: 3×3 brick stack lighting bottom-up. Static: LED bricks fall into place. Kinetic: top row drops onto stack.',
    currentMarkup:
      dot(4.6, 11.8, 1.2) +
      dot(8, 11.8, 1.2) +
      dot(11.4, 11.8, 1.2) +
      dot(4.6, 8.2, 1.2, 'on') +
      dot(8, 8.2, 1.2, 'on', 0.25) +
      dot(11.4, 8.2, 1.2, 'on', 0.5) +
      dot(8, 4.4, 1.25, 'drop'),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '.....', '.....', '.....', '.###.'],
      ['.....', '..#..', '.....', '.#...', '.###.'],
      ['.....', '.....', '..#..', '.##..', '.###.'],
      ['.....', '.....', '.....', '.###.', '.###.'],
      ['.....', '.....', '.###.', '.###.', '.###.'],
    ]),
    kinetic(t) {
      const p = (t * 0.55) % 1;
      const dots: KineticDot[] = [];
      for (let r = 1; r <= 2; r++) {
        for (let c = 0; c < 3; c++) dots.push({ x: 4.8 + c * 3.2, y: 5.6 + r * 3.2, r: 1.2, o: 0.78 });
      }
      for (let c = 0; c < 3; c++) {
        const local = clamp((p - c * 0.18) / 0.38, 0, 1);
        const y = lerp(1.4, 5.6, local < 1 ? ease(local) : 1);
        dots.push({ x: 4.8 + c * 3.2, y, r: 1.25, o: local > 0 ? 1 : 0.15 });
      }
      return dots;
    },
  },
  {
    id: 'diff',
    name: 'Diff / Compare',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 3.5,
    sampleLabel: 'Comparing diff',
    sampleDetail: '+42 / -11 lines',
    desc: 'Current: left & right panes trading an active row. Static: split LED columns highlight changed rows. Kinetic: dots cross the center divider.',
    currentMarkup:
      dot(4.2, 4.2, 1.15, '', 0, 0.55) +
      dot(4.2, 8, 1.3, 'on') +
      dot(4.2, 11.8, 1.15, '', 0, 0.55) +
      dot(8, 4.2, 0.85, '', 0, 0.25) +
      dot(8, 8, 0.85, '', 0, 0.25) +
      dot(8, 11.8, 0.85, '', 0, 0.25) +
      dot(11.8, 4.2, 1.15, '', 0, 0.55) +
      dot(11.8, 8, 1.3, 'on', 0.6) +
      dot(11.8, 11.8, 1.15, '', 0, 0.55),
    staticFrames: parseFrames(5, 5, [
      ['##.##', '+..+.', '++.##', '+..+.', '##.##'],
      ['##.##', '##.+.', '+..+.', '+..##', '##.##'],
      ['##.##', '+..##', '##.+.', '+..+.', '##.##'],
      ['##.##', '+..+.', '+..##', '##.+.', '##.##'],
    ]),
    kinetic(t) {
      const p = (t * 0.65) % 1;
      const dots: KineticDot[] = [
        { x: 8, y: 3.2, r: 0.75, o: 0.28 },
        { x: 8, y: 8.0, r: 0.75, o: 0.28 },
        { x: 8, y: 12.8, r: 0.75, o: 0.28 },
      ];
      const rows = [4.0, 8.0, 12.0];
      rows.forEach((ry, i) => {
        const swap = i === 1 ? ease(p < 0.5 ? p * 2 : (1 - p) * 2) : 0;
        dots.push({ x: lerp(3.6, 12.4, swap), y: ry, r: i === 1 ? 1.35 : 1.1, o: i === 1 ? 1 : 0.65 });
        dots.push({ x: lerp(12.4, 3.6, swap), y: ry, r: i === 1 ? 1.35 : 1.1, o: i === 1 ? 0.9 : 0.65 });
      });
      return dots;
    },
  },
  {
    id: 'debug',
    name: 'Debug / Inspect',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Debugging issue',
    sampleDetail: 'trace #412',
    desc: 'Current: symmetric beetle body with blinking probe core. Static: 5×5 bug legs stepping. Kinetic: legs wiggle while core pulses.',
    currentMarkup:
      dot(8, 3.8, 1.2) +
      dot(8, 7.6, 1.45, 'blink') +
      dot(8, 11.4, 1.3) +
      dot(4.2, 6.2, 1.05, 'on') +
      dot(11.8, 6.2, 1.05, 'on') +
      dot(3.8, 9.6, 1.05, 'on', 0.4) +
      dot(12.2, 9.6, 1.05, 'on', 0.4) +
      dot(4.8, 12.6, 1.05, 'on', 0.8) +
      dot(11.2, 12.6, 1.05, 'on', 0.8),
    staticFrames: parseFrames(5, 5, [
      ['.#.#.', '..#..', '#.###', '.###.', '#.#.#'],
      ['..#..', '.###.', '.###.', '#.###', '.#.#.'],
      ['.#.#.', '..#..', '#.#+#', '.###.', '#.#.#'],
      ['..#..', '.###.', '#.###', '.#+#.', '.#.#.'],
    ]),
    kinetic(t) {
      const step = Math.sin(t * 6);
      const dots: KineticDot[] = [
        { x: 8, y: 3.8, r: 1.15, o: 0.9 },
        { x: 8, y: 7.4, r: 1.5 + Math.sin(t * 4) * 0.25, o: 1 },
        { x: 8, y: 11.0, r: 1.4, o: 0.95 },
        // 3 pairs of alternating legs
        { x: 4.0, y: 5.8 + step * 0.7, r: 0.95, o: 0.8 },
        { x: 12.0, y: 5.8 - step * 0.7, r: 0.95, o: 0.8 },
        { x: 3.4, y: 8.8 - step * 0.7, r: 0.95, o: 0.85 },
        { x: 12.6, y: 8.8 + step * 0.7, r: 0.95, o: 0.85 },
        { x: 4.4, y: 12.0 + step * 0.7, r: 0.95, o: 0.8 },
        { x: 11.6, y: 12.0 - step * 0.7, r: 0.95, o: 0.8 },
      ];
      return dots;
    },
  },
  {
    id: 'deploy',
    name: 'Deploy / Ship',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 5,
    sampleLabel: 'Deploying release',
    sampleDetail: 'v0.6.6 · worker',
    desc: 'Current: upward chevron lifting with pulsing thrust dot. Static: arrow climbs row-by-row. Kinetic: nose lifts off with trailing sparks.',
    currentMarkup:
      `<g class="rise">${dot(8, 3.6, 1.35)}${dot(5.2, 6.4, 1.2)}${dot(10.8, 6.4, 1.2)}${dot(8, 7.6, 1.2)}</g>` +
      dot(8, 11.4, 1.15, 'on') +
      dot(8, 13.4, 0.95, 'on', 0.45),
    staticFrames: parseFrames(5, 5, [
      ['.....', '.....', '..#..', '.###.', '#.#.#'],
      ['.....', '..#..', '.###.', '#.#.#', '..+..'],
      ['..#..', '.###.', '#.#.#', '..+..', '..:..'],
      ['.###.', '#.#.#', '..+..', '..:..', '.....'],
      ['..#..', '..+..', '.....', '..:..', '.###.'],
    ]),
    kinetic(t) {
      const p = (t * 0.65) % 1;
      const lift = lerp(3.4, -2.6, ease(p));
      const alpha = p < 0.8 ? 1 : 1 - (p - 0.8) / 0.2;
      const dots: KineticDot[] = [
        { x: 8, y: clamp(6.0 + lift, 2.2, 13.8), r: 1.35, o: alpha },
        { x: 5.2, y: clamp(8.6 + lift, 2.2, 13.8), r: 1.15, o: alpha * 0.92 },
        { x: 10.8, y: clamp(8.6 + lift, 2.2, 13.8), r: 1.15, o: alpha * 0.92 },
        { x: 8, y: clamp(9.4 + lift, 2.2, 13.8), r: 1.15, o: alpha * 0.95 },
      ];
      // Exhaust trail below
      for (let i = 0; i < 3; i++) {
        const ty = clamp(11.2 + lift + i * 1.9, 3, 14.2);
        dots.push({ x: 8 + Math.sin(t * 14 + i * 2) * 0.55, y: ty, r: 1.0 - i * 0.22, o: alpha * (0.75 - i * 0.22) });
      }
      return dots;
    },
  },
  {
    id: 'install',
    name: 'Install / Download',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Installing module',
    sampleDetail: 'simulation-v1',
    desc: 'Current: downward arrow dropping into a 3-dot tray. Static: arrow steps down into dock. Kinetic: payload drops & seats into tray.',
    currentMarkup:
      `<g class="drop">${dot(8, 3.0, 1.15)}${dot(8, 6.0, 1.2)}${dot(5.2, 6.6, 1.15)}${dot(10.8, 6.6, 1.15)}${dot(8, 9.4, 1.3)}</g>` +
      dot(4.2, 13.0, 1.2) +
      dot(8, 13.0, 1.2) +
      dot(11.8, 13.0, 1.2),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '..#..', '.###.', '.....', '#####'],
      ['..+..', '..#..', '..#..', '.###.', '#####'],
      ['.....', '..+..', '..#..', '..#..', '#####'],
      ['..#..', '.....', '.....', '..+..', '#####'],
    ]),
    kinetic(t) {
      const p = (t * 0.7) % 1;
      const dy = lerp(-1.2, 1.8, ease(Math.min(1, p / 0.75)));
      const fade = p < 0.8 ? 1 : 1 - (p - 0.8) / 0.2;
      const impact = clamp(1 - Math.abs(p - 0.75) * 6, 0, 1);
      return [
        // Crisp downward arrow (stem -> wings -> bottom tip)
        { x: 8, y: 3.0 + dy, r: 1.1, o: fade * 0.85 },
        { x: 8, y: 5.8 + dy, r: 1.15, o: fade * 0.92 },
        { x: 5.2, y: 6.4 + dy, r: 1.1, o: fade * 0.92 },
        { x: 10.8, y: 6.4 + dy, r: 1.1, o: fade * 0.92 },
        { x: 8, y: 9.2 + dy, r: 1.32, o: fade },
        // Bottom tray swelling on landing
        { x: 3.6, y: 13.0, r: 1.12, o: 0.75 + impact * 0.25 },
        { x: 6.5, y: 13.0, r: 1.12 + impact * 0.25, o: 0.75 + impact * 0.25 },
        { x: 9.5, y: 13.0, r: 1.12 + impact * 0.25, o: 0.75 + impact * 0.25 },
        { x: 12.4, y: 13.0, r: 1.12, o: 0.75 + impact * 0.25 },
      ];
    },
  },
  {
    id: 'upload',
    name: 'Upload / Push',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Pushing branch',
    sampleDetail: 'origin/main',
    desc: 'Current: upward arrow rising off a tray. Static: chevron climbs from dock. Kinetic: packet rises cleanly out of tray.',
    currentMarkup:
      `<g class="rise">${dot(8, 4.2, 1.25)}${dot(5.4, 6.8, 1.15)}${dot(10.6, 6.8, 1.15)}${dot(8, 8.2, 1.2)}</g>` +
      dot(4.2, 12.8, 1.2) +
      dot(8, 12.8, 1.2) +
      dot(11.8, 12.8, 1.2),
    staticFrames: parseFrames(5, 5, [
      ['.....', '.....', '..#..', '.###.', '#####'],
      ['.....', '..#..', '.###.', '..#..', '#####'],
      ['..#..', '.###.', '..#..', '..+..', '#####'],
      ['.###.', '..#..', '..+..', '.....', '#####'],
    ]),
    kinetic(t) {
      const p = (t * 0.7) % 1;
      const dy = lerp(2.8, -2.2, ease(Math.min(1, p / 0.75)));
      const fade = p < 0.78 ? 1 : 1 - (p - 0.78) / 0.22;
      return [
        { x: 8, y: 5.0 + dy, r: 1.3, o: fade },
        { x: 5.4, y: 7.4 + dy, r: 1.1, o: fade * 0.9 },
        { x: 10.6, y: 7.4 + dy, r: 1.1, o: fade * 0.9 },
        { x: 8, y: 8.6 + dy, r: 1.15, o: fade * 0.85 },
        { x: 3.6, y: 12.8, r: 1.15, o: 0.78 },
        { x: 6.5, y: 12.8, r: 1.15, o: 0.78 },
        { x: 9.5, y: 12.8, r: 1.15, o: 0.78 },
        { x: 12.4, y: 12.8, r: 1.15, o: 0.78 },
      ];
    },
  },
  {
    id: 'delete',
    name: 'Delete / Clean',
    category: 'engineering',
    shipped: false,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Cleaning cache',
    sampleDetail: 'removing stale build',
    desc: 'Current: 3×3 block fading downward. Static: rows dissolve into falling dust. Kinetic: dots detach and drift away.',
    currentMarkup:
      dot(4.6, 4.4, 1.2, 'on') +
      dot(8, 4.4, 1.2, 'on') +
      dot(11.4, 4.4, 1.2, 'on') +
      dot(4.6, 8, 1.2, 'on', 0.45) +
      dot(8, 8, 1.2, 'on', 0.45) +
      dot(11.4, 8, 1.2, 'on', 0.45) +
      dot(6.2, 12, 1.0, 'drop', 0.8) +
      dot(9.8, 12, 1.0, 'drop', 0.95),
    staticFrames: parseFrames(5, 5, [
      ['.....', '.###.', '.###.', '.###.', '.....'],
      ['.....', '.+.#.', '.###.', '.###.', '.....'],
      ['.....', '.....', '.+##.', '.###.', '..+..'],
      ['.....', '.....', '.....', '.+.#.', '.+..+'],
      ['.....', '.....', '.....', '.....', '+...+'],
    ]),
    kinetic(t) {
      const p = (t * 0.65) % 1;
      const dots: KineticDot[] = [];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const order = (2 - r) * 0.16 + c * 0.06;
          const fall = clamp((p - order) / 0.55, 0, 1);
          const drop = fall * fall * 6.5;
          dots.push({
            x: 4.8 + c * 3.2 + (c - 1) * fall * 1.4,
            y: 4.6 + r * 3.0 + drop,
            r: lerp(1.2, 0.35, fall),
            o: lerp(0.95, 0, fall),
          });
        }
      }
      return dots;
    },
  },

  // =========================================================================
  // 3. HARDWARE, MEDIA & SIMULATION (8)
  // =========================================================================
  {
    id: 'cad',
    name: '3D CAD / CAM',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Rendering 3D model',
    sampleDetail: 'enclosure-rev2.step',
    desc: 'Current: isometric hex vertices with pulsing front core. Static: pixel wireframe cube. Kinetic: real 8-vertex 3D perspective cube.',
    currentMarkup:
      dot(8, 2.8, 1.2) +
      dot(12.5, 5.4, 1.2, 'on') +
      dot(12.5, 10.6, 1.2, 'on', 0.4) +
      dot(8, 13.2, 1.2, 'on', 0.8) +
      dot(3.5, 10.6, 1.2, 'on', 1.2) +
      dot(3.5, 5.4, 1.2) +
      dot(8, 8, 1.4, 'blink'),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '.#.#.', '#.#.#', '.#.#.', '..#..'],
      ['.###.', '#...#', '#.#.#', '#...#', '.###.'],
      ['..#..', '.#.#.', '#...#', '.#.#.', '..#..'],
      ['.#.#.', '#.#.#', '.#.#.', '#.#.#', '.#.#.'],
    ]),
    kinetic(t) {
      const ay = t * 1.3;
      const ax = 0.55 + Math.sin(t * 0.7) * 0.25;
      const cy = Math.cos(ay),
        sy = Math.sin(ay);
      const cx = Math.cos(ax),
        sx = Math.sin(ax);
      const dots: KineticDot[] = [];
      for (const vx of [-1, 1]) {
        for (const vy of [-1, 1]) {
          for (const vz of [-1, 1]) {
            const x1 = vx * cy - vz * sy;
            const z1 = vx * sy + vz * cy;
            const y2 = vy * cx - z1 * sx;
            const z2 = vy * sx + z1 * cx;
            const persp = 3.8 / (4.4 - z2);
            const depth = clamp((z2 + 1.6) / 3.2, 0, 1);
            dots.push({ x: 8 + x1 * 3.7 * persp, y: 8 + y2 * 3.7 * persp, r: 0.72 + depth * 0.65, o: 0.28 + depth * 0.72 });
          }
        }
      }
      return dots;
    },
  },
  {
    id: 'fea',
    name: 'Strength / FEA Stress',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Solving FEA study',
    sampleDetail: 'bracket · 250 N load',
    desc: 'Current: anchored cantilever beam flexing under tip load. Static: beam deflects with stress hot-spot at root. Kinetic: smooth elastic bending beam.',
    currentMarkup:
      dot(3.2, 4.4, 1.15, '', 0, 0.55) +
      dot(3.2, 8, 1.35) +
      dot(3.2, 11.6, 1.15, '', 0, 0.55) +
      `<g class="flex">${dot(6.4, 8, 1.3)}${dot(9.6, 8, 1.25)}${dot(12.8, 8, 1.25)}</g>` +
      dot(12.8, 4.2, 1.1, 'drop'),
    staticFrames: parseFrames(5, 5, [
      ['#...+', '#....', '#####', '#....', '#....'],
      ['#....', '#...#', '###..', '#..##', '#....'],
      ['#....', '#...#', '##...', '#.##.', '#...#'],
      ['#....', '#...+', '###..', '#..##', '#....'],
    ]),
    kinetic(t) {
      const load = (Math.sin(t * 2.6 - Math.PI / 2) + 1) / 2;
      const dots: KineticDot[] = [
        // Fixed wall support on left
        { x: 2.8, y: 4.2, r: 1.0, o: 0.45 },
        { x: 2.8, y: 8.0, r: 1.35, o: 0.95 },
        { x: 2.8, y: 11.8, r: 1.0, o: 0.45 },
      ];
      // 4 cantilever beam nodes bending quadratically; root glows brighter under load
      for (let i = 1; i <= 4; i++) {
        const u = i / 4;
        const bend = u * u * 4.2 * load;
        const stress = (1 - u * 0.7) * load;
        dots.push({ x: 2.8 + u * 10.2, y: 8.0 + bend, r: 1.05 + stress * 0.45, o: 0.65 + stress * 0.35 });
      }
      // Downward tip load force dot
      dots.push({ x: 13.0, y: 3.4 + load * 2.8, r: 1.1, o: 0.4 + load * 0.6 });
      return dots;
    },
  },
  {
    id: 'pcb',
    name: 'PCB / Circuit',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Routing PCB',
    sampleDetail: 'radio-4layer.kicad_pcb',
    desc: 'Current: IC die core with pulsing perimeter pins. Static: signal steps around IC pads. Kinetic: live signal travels pin-to-pin around the chip.',
    currentMarkup:
      dot(6.4, 6.4, 1.15) +
      dot(9.6, 6.4, 1.15) +
      dot(6.4, 9.6, 1.15) +
      dot(9.6, 9.6, 1.15) +
      dot(6.4, 2.8, 0.95, 'on') +
      dot(9.6, 2.8, 0.95, 'on', 0.2) +
      dot(13.2, 6.4, 0.95, 'on', 0.4) +
      dot(13.2, 9.6, 0.95, 'on', 0.6) +
      dot(9.6, 13.2, 0.95, 'on', 0.8) +
      dot(6.4, 13.2, 0.95, 'on', 1.0) +
      dot(2.8, 9.6, 0.95, 'on', 1.2) +
      dot(2.8, 6.4, 0.95, 'on', 1.4),
    staticFrames: parseFrames(5, 5, [
      ['.#+#.', '.###.', '+###+', '.###.', '.+++.'],
      ['.+++.', '.###.', '+###+', '.###.', '.#+#.'],
      ['.+++.', '#+##+', '.###.', '+##+#', '.+++.'],
      ['.#.#.', '.###.', '#+#+#', '.###.', '.#.#.'],
    ]),
    kinetic(t) {
      const pins: ReadonlyArray<readonly [number, number]> = [
        [6.2, 2.6], [9.8, 2.6], [13.4, 6.2], [13.4, 9.8],
        [9.8, 13.4], [6.2, 13.4], [2.6, 9.8], [2.6, 6.2],
      ];
      const cursor = (t * 4.5) % pins.length;
      const dots: KineticDot[] = [
        { x: 6.4, y: 6.4, r: 1.2, o: 0.78 },
        { x: 9.6, y: 6.4, r: 1.2, o: 0.78 },
        { x: 6.4, y: 9.6, r: 1.2, o: 0.78 },
        { x: 9.6, y: 9.6, r: 1.2, o: 0.78 },
      ];
      pins.forEach(([px, py], i) => {
        const dist = Math.min(Math.abs(i - cursor), pins.length - Math.abs(i - cursor));
        const glow = clamp(1 - dist / 2.2, 0, 1);
        dots.push({ x: px, y: py, r: 0.85 + glow * 0.55, o: 0.25 + glow * 0.75 });
      });
      return dots;
    },
  },
  {
    id: 'image',
    name: 'Image / Render',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Rendering image',
    sampleDetail: 'studio-hero.png',
    desc: 'Current: corner frame + pulsing lens aperture. Static: pixel frame shimmer reveal. Kinetic: 6-blade aperture breathing open.',
    currentMarkup:
      dot(3.4, 3.4, 1.15) +
      dot(12.6, 3.4, 1.15) +
      dot(3.4, 12.6, 1.15) +
      dot(12.6, 12.6, 1.15) +
      dot(8, 5, 1.1, 'on') +
      dot(11, 8, 1.1, 'on', 0.4) +
      dot(8, 11, 1.1, 'on', 0.8) +
      dot(5, 8, 1.1, 'on', 1.2) +
      dot(8, 8, 1.25, '', 0, 0.5),
    staticFrames: parseFrames(5, 5, [
      ['#####', '#...#', '#..+#', '#.##+', '#####'],
      ['#####', '#+#.#', '#.##+', '#.##.', '#####'],
      ['#####', '#...#', '#+.##', '#.###', '#####'],
      ['#####', '#.+.#', '#..##', '#.###', '#####'],
    ]),
    kinetic(t) {
      const open = (Math.sin(t * 2.2) + 1) / 2;
      const rad = lerp(2.6, 5.1, ease(open));
      const rot = t * 0.9;
      const dots: KineticDot[] = [{ x: 8, y: 8, r: lerp(1.9, 1.0, open), o: lerp(1, 0.45, open) }];
      for (let i = 0; i < 6; i++) {
        const a = rot + (i * Math.PI * 2) / 6;
        dots.push({ x: 8 + Math.cos(a) * rad, y: 8 + Math.sin(a) * rad, r: 1.15, o: 0.92 });
      }
      return dots;
    },
  },
  {
    id: 'video',
    name: 'Video / Record',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Recording clip',
    sampleDetail: 'turntable.mp4',
    desc: 'Current: dot play triangle pulsing forward. Static: filled play triangle waves left-to-right. Kinetic: play chevron pulses with traveling frame dot.',
    currentMarkup:
      dot(4.6, 3.8, 1.25, 'on') +
      dot(4.6, 8, 1.25, 'on') +
      dot(4.6, 12.2, 1.25, 'on') +
      dot(8.4, 5.8, 1.3, 'on', 0.35) +
      dot(8.4, 10.2, 1.3, 'on', 0.35) +
      dot(12.2, 8, 1.45, 'on', 0.7),
    staticFrames: parseFrames(5, 5, [
      ['.#...', '.##..', '.###.', '.##..', '.#...'],
      ['.+...', '.##..', '.###.', '.##..', '.+...'],
      ['.+...', '.+#..', '.+##.', '.+#..', '.+...'],
      ['.#...', '.+#..', '.+##+', '.+#..', '.#...'],
    ]),
    kinetic(t) {
      const p = (t * 0.9) % 1;
      const nudge = Math.sin(p * Math.PI) * 1.0;
      const pts: ReadonlyArray<readonly [number, number, number]> = [
        [4.4, 3.6, 0], [4.4, 8.0, 0], [4.4, 12.4, 0],
        [8.0, 5.8, 0.3], [8.0, 10.2, 0.3],
        [11.8, 8.0, 0.65],
      ];
      return pts.map(([x, y, lag]) => {
        const wave = (Math.sin(t * 4.2 - lag * 4) + 1) / 2;
        return { x: x + nudge * (0.4 + lag), y, r: 1.1 + wave * 0.38, o: 0.55 + wave * 0.45 };
      });
    },
  },
  {
    id: 'voice',
    name: 'Voice / Live Audio',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 6,
    sampleLabel: 'Listening',
    sampleDetail: 'dictation · active',
    desc: 'Current: 3-column symmetric voice bars. Static: 5-column LED audio meter. Kinetic: traveling sine-wave mercury columns.',
    currentMarkup:
      dot(4.2, 8, 1.3, 'on') +
      dot(8, 4.4, 1.25, 'on', 0.3) +
      dot(8, 8, 1.35) +
      dot(8, 11.6, 1.25, 'on', 0.3) +
      dot(11.8, 8, 1.3, 'on', 0.6),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '.#.#.', '#.#.#', '.#.#.', '..#..'],
      ['.#.#.', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
      ['.....', '..#..', '#####', '..#..', '.....'],
      ['..#..', '..#..', '.###.', '..#..', '..#..'],
    ]),
    kinetic(t) {
      const dots: KineticDot[] = [];
      for (let c = 0; c < 5; c++) {
        const x = 2.8 + c * 2.6;
        const env = 1 - Math.abs(c - 2) * 0.22;
        const amp = (0.3 + 0.7 * ((Math.sin(t * 5.2 - c * 0.95) + 1) / 2)) * env;
        const span = amp * 4.4;
        dots.push({ x, y: 8, r: 1.05, o: 0.95 });
        dots.push({ x, y: 8 - span, r: 0.95, o: 0.55 + amp * 0.45 });
        dots.push({ x, y: 8 + span, r: 0.95, o: 0.55 + amp * 0.45 });
      }
      return dots;
    },
  },
  {
    id: 'document',
    name: 'PDF / Document',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 3.5,
    sampleLabel: 'Inspecting PDF',
    sampleDetail: 'release-brief.pdf',
    desc: 'Current: folded-corner sheet with scanning line. Static: page border with dog-ear and advancing lines. Kinetic: dog-ear page with glowing reading line.',
    currentMarkup:
      dot(4.0, 3.0, 1.1, '', 0, 0.7) +
      dot(7.8, 3.0, 1.1, '', 0, 0.7) +
      dot(11.6, 5.6, 1.1, '', 0, 0.7) +
      dot(4.0, 7.8, 1.1, '', 0, 0.65) +
      dot(11.6, 9.2, 1.1, '', 0, 0.65) +
      dot(4.0, 12.8, 1.1, '', 0, 0.7) +
      dot(7.8, 12.8, 1.1, '', 0, 0.7) +
      dot(11.6, 12.8, 1.1, '', 0, 0.7) +
      dot(6.8, 7.4, 1.2, 'on') +
      dot(9.4, 7.4, 1.2, 'on', 0.25) +
      dot(6.8, 10.2, 1.2, 'on', 0.65),
    staticFrames: parseFrames(5, 5, [
      ['.###.', '.#..#', '.#++#', '.#..#', '.####'],
      ['.###.', '.#..#', '.#..#', '.#++#', '.####'],
      ['.###.', '.#++#', '.#..#', '.#..#', '.####'],
      ['.###.', '.#..#', '.####', '.#..#', '.####'],
    ]),
    kinetic(t) {
      const scan = (Math.sin(t * 2.4 - Math.PI / 2) + 1) / 2;
      const lineY = lerp(5.8, 11.4, scan);
      const border: ReadonlyArray<readonly [number, number]> = [
        [4.0, 2.8], [7.2, 2.8], [10.0, 2.8], [12.0, 5.0],
        [4.0, 6.2], [4.0, 9.6], [4.0, 13.0],
        [7.2, 13.0], [10.0, 13.0], [12.0, 13.0], [12.0, 9.6],
      ];
      const dots: KineticDot[] = border.map(([x, y]) => ({ x, y, r: 0.9, o: 0.55 }));
      dots.push({ x: 6.4, y: lineY, r: 1.25, o: 1 });
      dots.push({ x: 9.4, y: lineY, r: 1.25, o: 1 });
      return dots;
    },
  },
  {
    id: 'chart',
    name: 'Chart / Metrics',
    category: 'hardware',
    shipped: false,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Plotting metrics',
    sampleDetail: 'benchmarks.csv',
    desc: 'Current: 3 stepped bar columns lighting up. Static: 4-bar histogram rising across baseline. Kinetic: 4 smooth data columns breathing to target.',
    currentMarkup:
      dot(4.2, 12.2, 1.2) +
      dot(8, 12.2, 1.2) +
      dot(11.8, 12.2, 1.2) +
      dot(4.2, 9.2, 1.2, 'on') +
      dot(8, 8.6, 1.2, 'on', 0.3) +
      dot(8, 5.4, 1.2, 'on', 0.55) +
      dot(11.8, 8.6, 1.2, 'on', 0.65) +
      dot(11.8, 5.4, 1.2, 'on', 0.85) +
      dot(11.8, 2.8, 1.2, 'on', 1.05),
    staticFrames: parseFrames(5, 5, [
      ['.....', '....#', '..#.#', '#.#.#', '#####'],
      ['....#', '..#.#', '#.#.#', '#.#.#', '#####'],
      ['..#..', '..#.#', '..#.#', '#.#.#', '#####'],
      ['.....', '#...#', '#.#.#', '#.#.#', '#####'],
    ]),
    kinetic(t) {
      const heights = [0.42, 0.72, 0.56, 0.92];
      const dots: KineticDot[] = [];
      for (let c = 0; c < 4; c++) {
        const x = 3.2 + c * 3.2;
        const h = clamp(heights[c] + Math.sin(t * 2.8 - c * 0.9) * 0.24, 0.2, 1);
        const topY = lerp(12.6, 3.0, h);
        dots.push({ x, y: 12.8, r: 1.05, o: 0.65 });
        dots.push({ x, y: lerp(12.8, topY, 0.5), r: 1.1, o: 0.82 });
        dots.push({ x, y: topY, r: 1.28, o: 1 });
      }
      return dots;
    },
  },

  // =========================================================================
  // 4. WORKFLOW, MEMORY & COLLABORATION (8)
  // =========================================================================
  {
    id: 'plan',
    name: 'Plan / Checklist',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 3.5,
    sampleLabel: 'Updating plan',
    sampleDetail: '3 of 5 steps done',
    desc: 'Current: 3 bullet rows ticking down. Static: 3 rows light up in order. Kinetic: bullets expand as bars slide into place.',
    currentMarkup:
      dot(3.8, 4.2, 1.35, 'on') +
      dot(7.8, 4.2, 1.1, 'on', 0.1) +
      dot(11.4, 4.2, 1.1, 'on', 0.2) +
      dot(3.8, 8, 1.35, 'on', 0.5) +
      dot(7.8, 8, 1.1, 'on', 0.6) +
      dot(11.4, 8, 1.1, 'on', 0.7) +
      dot(3.8, 11.8, 1.35, 'on', 1.0) +
      dot(7.8, 11.8, 1.1, 'on', 1.1) +
      dot(11.4, 11.8, 1.1, 'on', 1.2),
    staticFrames: parseFrames(5, 5, [
      ['#.###', '.....', '+....', '.....', '+....'],
      ['#.###', '.....', '#.###', '.....', '+....'],
      ['#.###', '.....', '#.###', '.....', '#.###'],
      ['+.+++', '.....', '#.###', '.....', '#.###'],
    ]),
    kinetic(t) {
      const step = (t * 0.65) % 1;
      const rows = [3.8, 8.0, 12.2];
      const dots: KineticDot[] = [];
      rows.forEach((ry, i) => {
        const done = clamp((step - i * 0.25) / 0.22, 0, 1);
        dots.push({ x: 3.2, y: ry, r: 1.0 + ease(done) * 0.45, o: 0.35 + ease(done) * 0.65 });
        for (let c = 0; c < 3; c++) {
          const slide = ease(clamp((done - c * 0.12) / 0.6, 0, 1));
          dots.push({ x: lerp(4.8, 6.8 + c * 2.7, slide), y: ry, r: 0.95, o: 0.25 + slide * 0.7 });
        }
      });
      return dots;
    },
  },
  {
    id: 'question',
    name: 'Approval / Question',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 3,
    sampleLabel: 'Waiting for input',
    sampleDetail: 'permission requested',
    desc: 'Current: sparse ? arc + blinking base dot. Static: crisp LED ? glyph. Kinetic: ? sways gently while base dot bounces.',
    currentMarkup:
      dot(5.6, 4.4, 1.2) +
      dot(8.2, 3.2, 1.2) +
      dot(10.8, 4.6, 1.2) +
      dot(9.4, 7.2, 1.2) +
      dot(8, 9, 1.2) +
      dot(8, 12.6, 1.4, 'blink'),
    staticFrames: parseFrames(5, 5, [
      ['.###.', '...#.', '..#..', '.....', '..#..'],
      ['.###.', '...#.', '..#..', '.....', '..+..'],
      ['.###.', '#..#.', '..#..', '.....', '..#..'],
      ['.+++.', '...+.', '..+..', '.....', '..#..'],
    ]),
    kinetic(t) {
      const hop = Math.abs(Math.sin(t * 3.2));
      const sway = Math.sin(t * 2.0) * 0.55;
      const shape: ReadonlyArray<readonly [number, number]> = [[5.4, 4.2], [8.0, 3.0], [10.8, 4.4], [9.8, 6.9], [8.0, 8.6]];
      const dots: KineticDot[] = shape.map(([x, y]) => ({ x: x + sway, y, r: 1.15, o: 0.92 }));
      dots.push({ x: 8.0, y: 12.8 - hop * 1.4, r: 1.3 + hop * 0.25, o: 1 });
      return dots;
    },
  },
  {
    id: 'memory',
    name: 'Compact Memory',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Compacting context',
    sampleDetail: 'summarizing 140k tokens',
    desc: 'Current: outer scatter pulling into a tight core. Static: cloud collapses to center. Kinetic: 8 dots swirl & fuse into core.',
    currentMarkup:
      `<g class="in">${dot(3.4, 3.4, 1.1)}${dot(8, 2.8, 1.1)}${dot(12.6, 3.4, 1.1)}${dot(12.6, 12.6, 1.1)}${dot(8, 13.2, 1.1)}${dot(3.4, 12.6, 1.1)}</g>` +
      dot(8, 8, 1.75, 'breathe'),
    staticFrames: parseFrames(5, 5, [
      ['#.#.#', '.....', '#...#', '.....', '#.#.#'],
      ['+...+', '.#.#.', '..#..', '.#.#.', '+...+'],
      ['.....', '..#..', '.#.#.', '..#..', '.....'],
      ['.....', '..+..', '.+##+', '..+..', '.....'],
    ]),
    kinetic(t) {
      const p = (t * 0.55) % 1;
      const squeeze = p < 0.55 ? ease(p / 0.55) : 1 - ease((p - 0.55) / 0.45);
      const dots: KineticDot[] = [];
      for (let i = 0; i < 8; i++) {
        const baseA = (i / 8) * Math.PI * 2;
        const a = baseA + squeeze * 1.4;
        const rDist = lerp(5.6, 1.4, squeeze);
        dots.push({
          x: 8 + Math.cos(a) * rDist,
          y: 8 + Math.sin(a) * rDist,
          r: lerp(0.95, 1.35, squeeze),
          o: lerp(0.45, 0.95, squeeze),
        });
      }
      dots.push({ x: 8, y: 8, r: lerp(0.6, 2.0, squeeze), o: lerp(0.25, 1, squeeze) });
      return dots;
    },
  },
  {
    id: 'skill',
    name: 'Skill / Spark',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 4.5,
    sampleLabel: 'Running skill',
    sampleDetail: '2d-visual-design',
    desc: 'Current: 4-point star twinkling around core. Static: LED star radiates outward. Kinetic: core splits into 4 sparks, twists 45° & re-merges.',
    currentMarkup:
      dot(8, 8, 1.5) +
      dot(8, 3.2, 1.2, 'on') +
      dot(12.8, 8, 1.2, 'on', 0.35) +
      dot(8, 12.8, 1.2, 'on', 0.7) +
      dot(3.2, 8, 1.2, 'on', 1.05),
    staticFrames: parseFrames(5, 5, [
      ['.....', '..#..', '.#.#.', '..#..', '.....'],
      ['..#..', '..+..', '#+#+#', '..+..', '..#..'],
      ['#...#', '.+.#.', '..#..', '.#.+.', '#...#'],
      ['..+..', '..#..', '+###+', '..#..', '..+..'],
    ]),
    kinetic(t) {
      const p = (t * 0.7) % 1;
      const burst = Math.sin(p * Math.PI);
      const rot = ease(p) * (Math.PI / 2);
      const dist = burst * 5.0;
      const dots: KineticDot[] = [{ x: 8, y: 8, r: lerp(2.0, 1.15, burst), o: 1 }];
      for (let i = 0; i < 4; i++) {
        const a = rot + (i * Math.PI) / 2;
        dots.push({ x: 8 + Math.cos(a) * dist, y: 8 + Math.sin(a) * dist, r: lerp(0.5, 1.35, burst), o: 0.95 });
      }
      return dots;
    },
  },
  {
    id: 'queue',
    name: 'Queued / Scheduled',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Queued prompts',
    sampleDetail: '2 turns waiting',
    desc: 'Current: 3 staggered turn rows stepping upward. Static: bottom stack advances into active slot. Kinetic: 3 turn pills glide up the queue.',
    currentMarkup:
      `<g class="scan">${dot(3.6, 4.2, 1.25)}${dot(7.2, 4.2, 1.25)}${dot(10.8, 4.2, 1.25)}</g>` +
      `<g class="scan" style="animation-delay:calc(0.55s / var(--dm-speed, 1))">${dot(4.8, 8, 1.15)}${dot(8.4, 8, 1.15)}${dot(12, 8, 1.15)}</g>` +
      `<g class="scan" style="animation-delay:calc(1.1s / var(--dm-speed, 1))">${dot(6, 11.8, 1.05)}${dot(9.6, 11.8, 1.05)}${dot(13.2, 11.8, 1.05)}</g>`,
    staticFrames: parseFrames(5, 5, [
      ['####.', '.....', '.###.', '.....', '..##.'],
      ['++++.', '.....', '.####', '.....', '..###'],
      ['.....', '####.', '.....', '.###.', '..##.'],
      ['####.', '.....', '.+++.', '.....', '..##.'],
    ]),
    kinetic(t) {
      const p = (t * 0.65) % 1;
      const dots: KineticDot[] = [];
      for (let slot = 0; slot < 3; slot++) {
        const u = (slot - p + 3) % 3; // 0 = top active, 2 = bottom queued
        const y = 3.8 + u * 4.2;
        const fade = u < 0.25 ? u / 0.25 : u > 2.65 ? (3 - u) / 0.35 : 1;
        const alpha = (1 - u * 0.26) * fade;
        const indent = u * 1.1;
        for (let c = 0; c < 3; c++) {
          dots.push({ x: 3.6 + indent + c * 3.1, y, r: 1.25 - u * 0.14, o: clamp(alpha, 0.1, 1) });
        }
      }
      return dots;
    },
  },
  {
    id: 'sync',
    name: 'Sync / Reconnect',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 5,
    sampleLabel: 'Reconnecting',
    sampleDetail: 'attempt 2 of 5',
    desc: 'Current: 2 opposing curved arcs rotating smoothly. Static: dual LED comets chasing a ring. Kinetic: 2 dot tails orbiting 180° apart.',
    currentMarkup:
      `<g class="spin">${dot(8, 3.2, 1.35)}${dot(11.4, 4.6, 1.15, '', 0, 0.7)}${dot(12.8, 8, 0.95, '', 0, 0.35)}${dot(8, 12.8, 1.35)}${dot(4.6, 11.4, 1.15, '', 0, 0.7)}${dot(3.2, 8, 0.95, '', 0, 0.35)}</g>`,
    staticFrames: parseFrames(5, 5, [
      ['.##..', '+...#', '.....', '#...+', '..##.'],
      ['..##.', '#...+', '.....', '+...#', '.##..'],
      ['...#.', '....#', '#...#', '#....', '.#...'],
      ['.#...', '#....', '#...#', '....#', '...#.'],
    ]),
    kinetic(t) {
      const rot = t * 2.8;
      const dots: KineticDot[] = [];
      for (const offset of [0, Math.PI]) {
        for (let k = 0; k < 4; k++) {
          const a = rot + offset - k * 0.42;
          const tail = 1 - k * 0.23;
          dots.push({ x: 8 + Math.cos(a) * 4.8, y: 8 + Math.sin(a) * 4.8, r: 0.7 + tail * 0.65, o: 0.2 + tail * 0.8 });
        }
      }
      return dots;
    },
  },
  {
    id: 'lock',
    name: 'Secret / Encrypt',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 3,
    sampleLabel: 'Encrypting secret',
    sampleDetail: 'age · zero-knowledge',
    desc: 'Current: padlock shackle + solid body with pulsing keyhole. Static: shackle clicks shut over body. Kinetic: shackle snaps down and locks core.',
    currentMarkup:
      dot(6, 4.2, 1.1) +
      dot(8, 3, 1.1) +
      dot(10, 4.2, 1.1) +
      dot(4.4, 7.6, 1.2) +
      dot(8, 7.6, 1.2) +
      dot(11.6, 7.6, 1.2) +
      dot(4.4, 11.8, 1.2) +
      dot(8, 10, 1.25, 'blink') +
      dot(8, 12.2, 1.2) +
      dot(11.6, 11.8, 1.2),
    staticFrames: parseFrames(5, 5, [
      ['.###.', '#...#', '#####', '##+##', '#####'],
      ['.###.', '.#.#.', '#####', '#####', '#####'],
      ['.....', '.###.', '#####', '##+##', '#####'],
      ['.....', '.###.', '#####', '#####', '#####'],
    ]),
    kinetic(t) {
      const p = (t * 0.65) % 1;
      const shut = p < 0.4 ? ease(p / 0.4) : p < 0.8 ? 1 : 1 - ease((p - 0.8) / 0.2);
      const lift = (1 - shut) * 1.9;
      const dots: KineticDot[] = [
        // Shackle
        { x: 5.8, y: 5.4 - lift, r: 1.0, o: 0.9 },
        { x: 8.0, y: 3.6 - lift, r: 1.05, o: 0.95 },
        { x: 10.2, y: 5.4 - lift, r: 1.0, o: 0.9 },
        // Lock body
        { x: 4.4, y: 8.0, r: 1.15, o: 0.9 },
        { x: 8.0, y: 8.0, r: 1.15, o: 0.9 },
        { x: 11.6, y: 8.0, r: 1.15, o: 0.9 },
        { x: 4.4, y: 12.0, r: 1.15, o: 0.9 },
        { x: 11.6, y: 12.0, r: 1.15, o: 0.9 },
        // Keyhole core flashes on lock
        { x: 8.0, y: 11.2, r: 1.05 + shut * 0.45, o: 0.4 + shut * 0.6 },
      ];
      return dots;
    },
  },
  {
    id: 'people',
    name: 'People / Handoff',
    category: 'workflow',
    shipped: false,
    grid: '5×5',
    fps: 4,
    sampleLabel: 'Sending handoff',
    sampleDetail: 'to @alex · People',
    desc: 'Current: two diagonal message pods exchanging a pulse. Static: upper & lower chat blocks blink replies. Kinetic: reply dot bounces between two pods.',
    currentMarkup:
      dot(4.2, 4.4, 1.3) +
      dot(7.4, 4.4, 1.3) +
      dot(4.2, 7.2, 1.05, '', 0, 0.55) +
      dot(8.6, 11.6, 1.3) +
      dot(11.8, 11.6, 1.3) +
      dot(11.8, 8.8, 1.05, '', 0, 0.55) +
      dot(8, 8, 1.25, 'on'),
    staticFrames: parseFrames(5, 5, [
      ['###..', '#....', '.....', '....#', '..###'],
      ['###..', '#.+..', '..#..', '....#', '..###'],
      ['+++..', '+....', '..+..', '....#', '..###'],
      ['###..', '#....', '..#..', '..+.#', '..+++'],
    ]),
    kinetic(t) {
      const p = (t * 0.7) % 1;
      const go = p < 0.5 ? ease(p * 2) : 1 - ease((p - 0.5) * 2);
      return [
        // Top-left bubble
        { x: 3.6, y: 4.4, r: 1.2, o: 0.9 },
        { x: 6.8, y: 4.4, r: 1.2, o: 0.9 },
        { x: 3.6, y: 7.0, r: 0.95, o: 0.55 },
        // Bottom-right bubble
        { x: 9.2, y: 11.6, r: 1.2, o: 0.9 },
        { x: 12.4, y: 11.6, r: 1.2, o: 0.9 },
        { x: 12.4, y: 9.0, r: 0.95, o: 0.55 },
        // Traveling reply dot
        { x: lerp(5.4, 10.6, go), y: lerp(5.8, 10.2, go), r: 1.3, o: 1 },
      ];
    },
  },

  // =========================================================================
  // 5. STATUS, HEALTH & ALERTS (7)
  // =========================================================================
  {
    id: 'done',
    name: 'Done / Verified',
    category: 'status',
    shipped: false,
    grid: '5×5',
    fps: 3,
    sampleLabel: 'Verified',
    sampleDetail: 'all checks green',
    desc: 'Current: checkmark framed by a calm breathing halo. Static: framed LED checkmark pulses bright. Kinetic: check settles inside a softly breathing ring.',
    currentMarkup:
      dot(8, 2.4, 0.9, 'breathe', 0, 0.45) +
      dot(13.6, 8, 0.9, 'breathe', 0, 0.45) +
      dot(8, 13.6, 0.9, 'breathe', 0, 0.45) +
      dot(2.4, 8, 0.9, 'breathe', 0, 0.45) +
      dot(4.8, 8.4, 1.3) +
      dot(7.1, 10.7, 1.35) +
      dot(9.4, 8.4, 1.3) +
      dot(11.6, 6.2, 1.3),
    staticFrames: parseFrames(5, 5, [
      ['.+++.', '+..#+', '+.#.+', '+##.+', '.+++.'],
      ['.###.', '#..##', '#.#.#', '###.#', '.###.'],
      ['.+++.', '+..#+', '+.#.+', '+##.+', '.+++.'],
    ]),
    kinetic(t) {
      const breathe = (Math.sin(t * 2.2) + 1) / 2;
      const dots: KineticDot[] = [];
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI * 2) / 8;
        const r = 5.6 + breathe * 0.4;
        dots.push({ x: 8 + Math.cos(a) * r, y: 8 + Math.sin(a) * r, r: 0.72, o: 0.28 + breathe * 0.24 });
      }
      const check: ReadonlyArray<readonly [number, number]> = [[4.8, 8.3], [7.0, 10.6], [9.3, 8.2], [11.6, 5.8]];
      check.forEach(([x, y]) => dots.push({ x, y, r: 1.22 + breathe * 0.12, o: 0.96 }));
      return dots;
    },
  },
  {
    id: 'warning',
    name: 'Warning / Advisory',
    category: 'status',
    shipped: false,
    grid: '5×5',
    fps: 3.5,
    sampleLabel: 'Provider advisory',
    sampleDetail: 'fallback model active',
    desc: 'Current: warning triangle outline with blinking ! stem. Static: 5×5 pyramid pulsing alert dot. Kinetic: ! pulses cleanly inside triangle.',
    currentMarkup:
      dot(8, 3, 1.15) +
      dot(5.2, 7.6, 1.1, '', 0, 0.65) +
      dot(10.8, 7.6, 1.1, '', 0, 0.65) +
      dot(3, 12.6, 1.15) +
      dot(8, 12.6, 1.15) +
      dot(13, 12.6, 1.15) +
      dot(8, 6.8, 1.25, 'blink') +
      dot(8, 9.8, 1.25, 'blink'),
    staticFrames: parseFrames(5, 5, [
      ['..#..', '.#+#.', '.#+#.', '#...#', '#####'],
      ['..#..', '.#.#.', '.#.#.', '#.+#.', '#####'],
      ['..+..', '.#+#.', '.#+#.', '#...#', '+++++'],
    ]),
    kinetic(t) {
      const pulse = (Math.sin(t * 4.0) + 1) / 2;
      const tri: ReadonlyArray<readonly [number, number]> = [
        [8, 2.6], [5.4, 7.4], [10.6, 7.4], [2.8, 12.6], [6.2, 12.6], [9.8, 12.6], [13.2, 12.6],
      ];
      const dots: KineticDot[] = tri.map(([x, y]) => ({ x, y, r: 0.95, o: 0.55 + pulse * 0.25 }));
      dots.push({ x: 8, y: 6.4, r: 1.2 + pulse * 0.2, o: 0.75 + pulse * 0.25 });
      dots.push({ x: 8, y: 9.8, r: 1.2 + pulse * 0.3, o: 0.4 + pulse * 0.6 });
      return dots;
    },
  },
  {
    id: 'error',
    name: 'Blocked / Error',
    category: 'status',
    shipped: false,
    grid: '5×5',
    fps: 3.5,
    sampleLabel: 'Command failed',
    sampleDetail: 'exit code 1',
    desc: 'Current: crisp 5-dot X with blinking core. Static: bold LED X pulsing firmly. Kinetic: opposing strokes collide with micro-shake.',
    currentMarkup:
      dot(4, 4, 1.35) +
      dot(12, 4, 1.35) +
      dot(8, 8, 1.5, 'blink') +
      dot(4, 12, 1.35) +
      dot(12, 12, 1.35),
    staticFrames: parseFrames(5, 5, [
      ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
      ['+...+', '.#.#.', '..#..', '.#.#.', '+...+'],
      ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
      ['.....', '.+.#.', '..#..', '.#.+.', '.....'],
    ]),
    kinetic(t) {
      const p = (t * 0.8) % 1;
      const hit = p < 0.35 ? lerp(0.58, 1, ease(p / 0.35)) : 1;
      const shake = p >= 0.35 && p < 0.65 ? Math.sin((p - 0.35) * 42) * 0.65 : 0;
      const pts: ReadonlyArray<readonly [number, number]> = [
        [-4.4, -4.4], [-2.2, -2.2], [0, 0], [2.2, 2.2], [4.4, 4.4],
        [4.4, -4.4], [2.2, -2.2], [-2.2, 2.2], [-4.4, 4.4],
      ];
      return pts.map(([dx, dy]) => ({
        x: 8 + dx * hit + shake,
        y: 8 + dy * hit,
        r: dx === 0 && dy === 0 ? 1.45 : 1.12,
        o: 0.95,
      }));
    },
  },
  {
    id: 'quota',
    name: 'Quota Knocked-Out',
    category: 'status',
    shipped: false,
    grid: '7×5',
    fps: 2.6,
    sampleLabel: 'Subagent hit quota',
    sampleDetail: 'waiting for reset',
    desc: 'Current: X-X eyes + flat mouth blinking. Static: 7×5 knocked-out robot head. Kinetic: wobbling X-X eyes + dizzy orbiting star.',
    currentMarkup:
      dot(3.8, 5.4, 1.0, 'blink') +
      dot(6.2, 5.4, 1.0, 'blink') +
      dot(5, 6.6, 1.0) +
      dot(3.8, 7.8, 1.0, 'blink') +
      dot(6.2, 7.8, 1.0, 'blink') +
      dot(9.8, 5.4, 1.0, 'blink') +
      dot(12.2, 5.4, 1.0, 'blink') +
      dot(11, 6.6, 1.0) +
      dot(9.8, 7.8, 1.0, 'blink') +
      dot(12.2, 7.8, 1.0, 'blink') +
      dot(6, 12.2, 1.0, '', 0, 0.7) +
      dot(8, 12.2, 1.0, '', 0, 0.7) +
      dot(10, 12.2, 1.0, '', 0, 0.7),
    staticFrames: parseFrames(7, 5, [
      ['#.#.#.#', '.#...#.', '#.#.#.#', '.......', '..###..'],
      ['+.....+', '.#...#.', '+.....+', '.......', '..###..'],
      ['#.#.#.#', '.#...#.', '#.#.#.#', '.......', '..+.+..'],
    ]),
    kinetic(t) {
      const wob = Math.sin(t * 3.5) * 0.35;
      return [
        { x: 3.4, y: 5.8 + wob, r: 0.9, o: 0.95 },
        { x: 5.8, y: 5.8 - wob, r: 0.9, o: 0.95 },
        { x: 4.6, y: 7.0, r: 0.95, o: 1 },
        { x: 3.4, y: 8.2 - wob, r: 0.9, o: 0.95 },
        { x: 5.8, y: 8.2 + wob, r: 0.9, o: 0.95 },
        { x: 10.2, y: 5.8 - wob, r: 0.9, o: 0.95 },
        { x: 12.6, y: 5.8 + wob, r: 0.9, o: 0.95 },
        { x: 11.4, y: 7.0, r: 0.95, o: 1 },
        { x: 10.2, y: 8.2 + wob, r: 0.9, o: 0.95 },
        { x: 12.6, y: 8.2 - wob, r: 0.9, o: 0.95 },
        { x: 6.4, y: 12.2, r: 0.9, o: 0.7 },
        { x: 8.0, y: 12.2, r: 0.9, o: 0.7 },
        { x: 9.6, y: 12.2, r: 0.9, o: 0.7 },
        { x: 8 + Math.cos(t * 3.2) * 4.2, y: 2.3 + Math.sin(t * 3.2) * 0.9, r: 0.95, o: 0.85 },
      ];
    },
  },
  {
    id: 'offline',
    name: 'Offline / Disconnected',
    category: 'status',
    shipped: false,
    grid: '5×5',
    fps: 3,
    sampleLabel: 'Offline',
    sampleDetail: 'no internet connection',
    desc: 'Current: 3 stepped signal bars crossed by blinking drop dot. Static: signal bars drop with slash. Kinetic: signal arcs detach and fade.',
    currentMarkup:
      dot(3.8, 12, 1.2, '', 0, 0.45) +
      dot(7.6, 12, 1.2, '', 0, 0.35) +
      dot(7.6, 8.8, 1.2, '', 0, 0.35) +
      dot(11.4, 12, 1.2, '', 0, 0.28) +
      dot(11.4, 8.8, 1.2, '', 0, 0.28) +
      dot(11.4, 5.4, 1.2, '', 0, 0.28) +
      dot(4.2, 4.2, 1.25, 'blink') +
      dot(8, 8, 1.25, 'blink') +
      dot(11.8, 11.8, 1.25, 'blink'),
    staticFrames: parseFrames(5, 5, [
      ['#...+', '.#..+', '..#.+', '.+.#+', '+.++#'],
      ['#....', '.#...', '..#..', '.+.#.', '+..+#'],
      ['+...:', '.+..:', '..#..', '.+.+.', '+..+:'],
    ]),
    kinetic(t) {
      const blink = (Math.sin(t * 3.0) + 1) / 2;
      const dots: KineticDot[] = [
        // Dimmed signal bars
        { x: 3.6, y: 12.2, r: 1.05, o: 0.45 },
        { x: 7.4, y: 12.2, r: 1.05, o: 0.32 },
        { x: 7.4, y: 9.0, r: 1.05, o: 0.32 },
        { x: 11.4, y: 12.2, r: 1.05, o: 0.25 },
        { x: 11.4, y: 9.0, r: 1.05, o: 0.25 },
        { x: 11.4, y: 5.6, r: 1.05, o: 0.25 },
        // Diagonal disconnect slash
        { x: 4.0, y: 4.0, r: 1.15, o: 0.45 + blink * 0.55 },
        { x: 6.7, y: 6.7, r: 1.15, o: 0.45 + blink * 0.55 },
        { x: 9.3, y: 9.3, r: 1.15, o: 0.45 + blink * 0.55 },
        { x: 12.0, y: 12.0, r: 1.15, o: 0.45 + blink * 0.55 },
      ];
      return dots;
    },
  },
  {
    id: 'paused',
    name: 'Paused / Held',
    category: 'status',
    shipped: false,
    grid: '5×5',
    fps: 2.5,
    sampleLabel: 'Queue paused',
    sampleDetail: 'waiting to resume',
    desc: 'Current: two parallel 3-dot pause bars breathing gently. Static: vertical columns dim in unison. Kinetic: twin columns breathe calmly.',
    currentMarkup:
      `<g class="breathe">${dot(5.4, 4.4, 1.3)}${dot(5.4, 8, 1.3)}${dot(5.4, 11.6, 1.3)}${dot(10.6, 4.4, 1.3)}${dot(10.6, 8, 1.3)}${dot(10.6, 11.6, 1.3)}</g>`,
    staticFrames: parseFrames(5, 5, [
      ['.....', '.#.#.', '.#.#.', '.#.#.', '.....'],
      ['.....', '.+.+.', '.#.#.', '.+.+.', '.....'],
      ['.....', '.+.+.', '.+.+.', '.+.+.', '.....'],
      ['.....', '.+.+.', '.#.#.', '.+.+.', '.....'],
    ]),
    kinetic(t) {
      const b = (Math.sin(t * 2.2) + 1) / 2;
      const spread = 2.4 + b * 0.45;
      const ys = [4.2, 8.0, 11.8];
      const dots: KineticDot[] = [];
      for (const y of ys) {
        dots.push({ x: 8 - spread, y, r: 1.18 + b * 0.16, o: 0.55 + b * 0.45 });
        dots.push({ x: 8 + spread, y, r: 1.18 + b * 0.16, o: 0.55 + b * 0.45 });
      }
      return dots;
    },
  },
  {
    id: 'idle',
    name: 'Idle / Sleeping',
    category: 'status',
    shipped: false,
    grid: '5×5',
    fps: 2.5,
    sampleLabel: 'Idle',
    sampleDetail: 'ready for next turn',
    desc: 'Current: quiet 3-dot horizon with rising sleep Z dot. Static: soft Z glyph drifting gently. Kinetic: calm resting horizon with floating sleep dots.',
    currentMarkup:
      dot(4.4, 11.8, 1.15, '', 0, 0.55) +
      dot(8, 11.8, 1.15, '', 0, 0.55) +
      dot(11.6, 11.8, 1.15, '', 0, 0.55) +
      dot(6.4, 7.6, 1.1, 'rise') +
      dot(9.8, 4.8, 1.2, 'rise', 0.55),
    staticFrames: parseFrames(5, 5, [
      ['..###', '...+.', '..#..', '.....', '.+++.'],
      ['..+++', '...#.', '..+..', '.....', '.###.'],
      ['.....', '..###', '...+.', '..#..', '.+++.'],
      ['.....', '..+++', '.....', '.....', '.###.'],
    ]),
    kinetic(t) {
      const dots: KineticDot[] = [
        { x: 4.2, y: 12.2, r: 1.05, o: 0.5 },
        { x: 8.0, y: 12.2, r: 1.05, o: 0.55 },
        { x: 11.8, y: 12.2, r: 1.05, o: 0.5 },
      ];
      for (let i = 0; i < 3; i++) {
        const p = (t * 0.42 + i * 0.33) % 1;
        const fade = p < 0.2 ? p / 0.2 : p > 0.75 ? (1 - p) / 0.25 : 1;
        dots.push({
          x: 6.0 + p * 5.2 + Math.sin(p * Math.PI * 2) * 0.7,
          y: lerp(9.8, 2.8, p),
          r: lerp(0.85, 1.25, p),
          o: fade * 0.9,
        });
      }
      return dots;
    },
  },
];

export const DOT_MATRIX_BY_ID: ReadonlyMap<string, DotMatrixGlyph> = new Map(
  DOT_MATRIX_GLYPHS.map((g) => [g.id, g] as const),
);
