// G-code reader for the 3D viewer: 3D printers, mills, lathes, lasers and other beam cutters. It runs a program the way
// a controller would and keeps every move with its source line, time, tool and purpose. View only: nothing is ever
// written back or sent to a machine. The build appends this to cad-parsers.js, so the import worker has it too.
(() => {
  'use strict';

  type Vec3 = number[];
  type Machine = 'print' | 'mill' | 'lathe' | 'laser';
  interface Finding { code: string; level: 'error' | 'warn' | 'info'; text: string; line: number; seg: number; count: number }
  interface Tool { id: number; name: string; type: string; diameter: number; corner: number; angle: number; width: number; color: string; assumed: boolean }
  interface Stock { min: Vec3; max: Vec3; estimated: boolean }
  interface Operation { name: string; seg: number; line: number; tool: number }
  /** Moves are one unbroken polyline: move `i` runs from point `i` to point `i + 1`. All lengths are mm. */
  interface Toolpath {
    machine: Machine; detected: Machine; count: number;
    points: Float32Array; times: Float64Array; kinds: Uint8Array; tools: Uint8Array; lines: Uint32Array;
    feeds: Float32Array; power: Float32Array; sizes: Float32Array | null;
    layerStart: Uint32Array; layerZ: Float32Array;
    text: Uint8Array; lineStarts: Uint32Array;
    toolTable: Tool[]; operations: Operation[]; findings: Finding[]; stock: Stock | null; bed: number[] | null;
    colors: string[]; stats: Record<string, any>; truncated: boolean;
  }

  const MACHINES: Record<Machine, string> = { print: '3D print', mill: 'Mill', lathe: 'Lathe', laser: 'Laser' };
  /** What a move is for. The id is stored per move and doubles as the visibility bit. */
  const KINDS: { label: string; color: string; cut: boolean }[] = [
    { label: 'Travel', color: '#7d8aa3', cut: false }, { label: 'Outer wall', color: '#ff8a4c', cut: true }, { label: 'Inner wall', color: '#ffd166', cut: true },
    { label: 'Overhang wall', color: '#5b7cfa', cut: true }, { label: 'Solid infill', color: '#b07cf0', cut: true }, { label: 'Top and bottom', color: '#f2648b', cut: true },
    { label: 'Infill', color: '#d9694f', cut: true }, { label: 'Bridge', color: '#4aa8ff', cut: true }, { label: 'Support', color: '#3ecf8e', cut: true },
    { label: 'Support interface', color: '#1e9e72', cut: true }, { label: 'Skirt and brim', color: '#3fb8af', cut: true }, { label: 'Prime tower', color: '#9fb27c', cut: true },
    { label: 'Start and end', color: '#8fa3b8', cut: true }, { label: 'Ironing', color: '#ffb3c7', cut: true }, { label: 'Gap fill', color: '#e7e3d4', cut: true },
    { label: 'Pause', color: '#7d8aa3', cut: false },
    { label: 'Rapid', color: '#ffb020', cut: false }, { label: 'Cut', color: '#35a7ff', cut: true }, { label: 'Plunge', color: '#a78bfa', cut: true },
    { label: 'Drill', color: '#34d399', cut: true }, { label: 'Thread', color: '#2dd4bf', cut: true },
    { label: 'Beam off', color: '#8793a8', cut: false }, { label: 'Low power', color: '#ffb020', cut: true }, { label: 'High power', color: '#ff5c39', cut: true },
  ];
  const K = { TRAVEL: 0, OUTER: 1, INNER: 2, OVERHANG: 3, SOLID: 4, SKIN: 5, INFILL: 6, BRIDGE: 7, SUPPORT: 8, INTERFACE: 9, SKIRT: 10, TOWER: 11, CUSTOM: 12, IRON: 13, GAP: 14, PAUSE: 15, RAPID: 16, CUT: 17, PLUNGE: 18, DRILL: 19, THREAD: 20, OFF: 21, LOW: 22, HIGH: 23 };
  const TOOL_COLORS = ['#35a7ff', '#ff8a4c', '#3ecf8e', '#b07cf0', '#ffd166', '#f2648b', '#2dd4bf', '#d9694f', '#9fb27c', '#8fa3b8'];
  const RAPID = { print: 9000, mill: 5000, lathe: 5000, laser: 6000 };
  /** Default acceleration in mm/s², used until the program sets its own. */
  const ACCEL = { print: 1500, mill: 400, lathe: 400, laser: 1000 };
  const MAX_MOVES = 6e6;
  const IN = 25.4;

  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const fixed = (v: number, d = 2) => String(Number(v.toFixed(d)));
  const has = (v: number) => v === v; // NaN marks a word that is not on the line

  function featureKind(label: string): number {
    const s = label.toLowerCase();
    if (/overhang/.test(s)) return K.OVERHANG;
    if (/gap/.test(s)) return K.GAP;
    if (/iron/.test(s)) return K.IRON;
    if (/bridge/.test(s)) return K.BRIDGE;
    if (/interface|support transition/.test(s)) return K.INTERFACE;
    if (/support/.test(s)) return K.SUPPORT;
    if (/skirt|brim/.test(s)) return K.SKIRT;
    if (/tower/.test(s)) return K.TOWER;
    if (/outer|external/.test(s)) return K.OUTER;
    if (/inner|perimeter|wall/.test(s)) return K.INNER;
    if (/top|bottom|skin|surface/.test(s)) return K.SKIN;
    if (/solid/.test(s)) return K.SOLID;
    if (/fill|sparse/.test(s)) return K.INFILL;
    return K.CUSTOM;
  }

  /** Reads "T1 D=6. CR=0. - flat end mill", "6mm ball nose", "1/4 in endmill" or "TOOL T3 GROOVE W3". Lengths come back in mm. */
  function readTool(text: string, scale: number): Partial<Tool> {
    const out: Partial<Tool> = {}, s = text.toLowerCase(), num = (re: RegExp) => { const m = re.exec(s); return m ? parseFloat(m[1]) : NaN; };
    const inch = /(\d+)\s*\/\s*(\d+)\s*(?:"|in)/.exec(s);
    let d = num(/(\d*\.?\d+)\s*mm\b/);
    if (!has(d) && inch) d = Number(inch[1]) / Number(inch[2]) * IN;
    if (!has(d)) d = num(/(?:\bd(?:ia(?:meter)?)?|[øØ⌀])\s*[=:]?\s*(\d*\.?\d+)/) * scale;
    if (d > 0 && d < 500) out.diameter = d;
    const corner = num(/\b(?:cr|corner|nose|r)\s*[=:]?\s*(\d*\.?\d+)/), angle = num(/(\d+(?:\.\d+)?)\s*(?:°|deg)/), v = num(/\bv(\d+)\b/), width = num(/\bw(?:idth)?\s*[=:]?\s*(\d*\.?\d+)/);
    if (corner > 0) out.corner = corner * scale;
    if (width > 0) out.width = width * scale;
    const type = /ball|kugel/.test(s) ? 'ball' : /v-?bit|chamfer|engrav|spot|cent(?:er|re) ?drill|\bv\d+\b|fase|gravier/.test(s) ? 'vbit' : /drill|bohrer/.test(s) ? 'drill' : /bor(?:e|ing)|internal|innen/.test(s) ? 'bore'
      : /groov|part(?:ing)?[ -]?(?:off|tool)|cut-?off|stech/.test(s) ? 'groove' : /thread|gewinde/.test(s) ? 'thread' : /bull/.test(s) || (corner > 0 && /end ?mill|flat|mill/.test(s)) ? 'bull' : /mill|flat|face|fräs|schaft/.test(s) ? 'flat' : /turn|dreh/.test(s) ? 'turn' : '';
    if (type) out.type = type;
    if (type === 'vbit' || type === 'drill') out.angle = has(angle) ? angle : has(v) ? v : type === 'drill' ? 118 : 90;
    return out;
  }

  /** "STOCK X0 Y0 Z-12 X100 Y60 Z0", "STOCK 100x60x12" (top at Z0) or, for turning, "STOCK D40 L80". */
  function readStock(text: string, scale: number, lathe: boolean): { min: Vec3; max: Vec3 } | null {
    const body = /\bstock\b[:=\s]*(.*)/i.exec(text)?.[1];
    if (!body) return null;
    const axis = (a: string) => [...body.matchAll(new RegExp(`${a}\\s*=?\\s*(-?\\d*\\.?\\d+)`, 'gi'))].map((m) => parseFloat(m[1]) * scale);
    if (lathe) {
      const d = axis('D')[0], l = axis('L')[0], z = axis('Z')[0] ?? 0;
      return d > 0 && l > 0 ? { min: [z - l, -d / 2, -d / 2], max: [z, d / 2, d / 2] } : null;
    }
    const [x, y, z] = ['X', 'Y', 'Z'].map(axis);
    if (x.length > 1 && y.length > 1) {
      const zs = z.length > 1 ? z : [z[0] ?? 0, 0];
      return { min: [Math.min(...x), Math.min(...y), Math.min(...zs)], max: [Math.max(...x), Math.max(...y), Math.max(...zs)] };
    }
    const size = /(\d*\.?\d+)\s*[x×*]\s*(\d*\.?\d+)\s*[x×*]\s*(\d*\.?\d+)/i.exec(body);
    return size ? { min: [0, 0, -parseFloat(size[3]) * scale], max: [parseFloat(size[1]) * scale, parseFloat(size[2]) * scale, 0] } : null;
  }

  // ---------- Slicer header and footer ----------
  function readSlicerInfo(text: string): Record<string, any> {
    const get = (re: RegExp) => re.exec(text)?.[1]?.trim() || '';
    const out: Record<string, any> = {};
    const maker = get(/generated (?:by|with) ([^\r\n]+?)(?: on |\r?\n|$)/i) || get(/;\s*((?:BambuStudio|OrcaSlicer|Bambu Studio|Creality Print|ideaMaker|Simplify3D|LightBurn|KISSlicer)[^\r\n]*)/i);
    if (maker) out.source = maker.replace(/[+(].*$/, '').slice(0, 60).trim();
    const clock = get(/;\s*(?:estimated printing time[^=\n]*=|model printing time:|total estimated time:|Build time:)\s*([^\r\n;]+)/i);
    const units: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
    let seconds = 0;
    for (const [, v, u] of clock.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) seconds += Number(v) * units[u.toLowerCase()];
    seconds ||= Number(get(/^;TIME:(\d+(?:\.\d+)?)/m));
    if (seconds > 0) out.slicerSeconds = seconds;
    const colors = get(/;\s*(?:extruder_colou?r|filament_colou?r)\s*=\s*(#[^\r\n]+)/i).split(/[;,]/).map((c) => c.trim()).filter((c) => /^#[0-9a-f]{6}/i.test(c)).map((c) => c.slice(0, 7));
    if (colors.length) out.colors = colors;
    const diameter = parseFloat(get(/;\s*filament_diameter\s*[=:]\s*([\d.]+)/i));
    if (diameter > 0.5 && diameter < 5) out.filament = diameter;
    const density = parseFloat(get(/;\s*filament_density\s*[=:]\s*([\d.]+)/i));
    if (density > 0.2) out.density = density;
    const height = parseFloat(get(/;\s*(?:layer_height\s*=|Layer height:)\s*([\d.]+)/i));
    if (height > 0) out.layerHeight = height;
    const material = get(/;\s*filament_type\s*=\s*([^\r\n;]+)/i);
    if (material) out.material = material.slice(0, 20);
    const bed = get(/;\s*(?:bed_shape|printable_area)\s*=\s*([^\r\n]+)/i).split(',').map((p) => p.split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
    if (bed.length > 2) out.bed = [Math.min(...bed.map((p) => p[0])), Math.min(...bed.map((p) => p[1])), Math.max(...bed.map((p) => p[0])), Math.max(...bed.map((p) => p[1]))];
    return out;
  }

  // ---------- Reader ----------
  function parseGcode(input: any, name = 'program.gcode', options: { machine?: string } = {}): any {
    const bytes: Uint8Array = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : new TextEncoder().encode(String(input ?? ''));
    const size = bytes.length;
    if (bytes[0] === 0x47 && bytes[1] === 0x43 && bytes[2] === 0x44 && bytes[3] === 0x45) throw new Error('Binary G-code cannot be shown. Turn off "Export as binary G-code" in the slicer and export again.');
    for (let i = 0; i < Math.min(size, 4096); i++) if (!bytes[i]) throw new Error('This file is not G-code text.');
    const latin = (from: number, to: number) => { let s = ''; for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]); return s; };
    const decoder = new TextDecoder(), textAt = (from: number, to: number) => decoder.decode(bytes.subarray(from, to));

    // One line at a time: letters with their numbers, the comment, and a keyword for commands that are not words.
    const L = new Uint8Array(64), V = new Float64Array(64), dotted = new Uint8Array(64);
    let words = 0, block = NaN, comment = -1, commentEnd = -1, keyword = '', macro = false;
    function readLine(at: number): number {
      let p = at;
      words = 0; block = NaN; comment = -1; keyword = ''; macro = false;
      while (p < size) {
        const c = bytes[p];
        if (c === 10) return p + 1;
        if (c === 13) return bytes[p + 1] === 10 ? p + 2 : p + 1;
        if (c <= 32) { p++; continue; }
        if (c === 59 || c === 40) { // ; to the end, ( to )
          const from = ++p;
          while (p < size && bytes[p] !== 10 && bytes[p] !== 13 && (c === 59 || bytes[p] !== 41)) p++;
          comment = from; commentEnd = p;
          if (bytes[p] === 41) p++;
          continue;
        }
        const up = c & 0xdf;
        if (up >= 65 && up <= 90) {
          let d = bytes[++p];
          while (d === 32 || d === 9) d = bytes[++p];
          let letter = up;
          if (((d & 0xdf) >= 65 && (d & 0xdf) <= 90 && bytes[p - 1] !== 32) || d === 95) {
            // A word of several letters: Klipper and Siemens commands, IF/WHILE, or a named value such as CR=5.
            const from = p - 1;
            while (p < size && /[A-Za-z0-9_]/.test(String.fromCharCode(bytes[p]))) p++;
            const word = latin(from, p).toUpperCase();
            if (bytes[p] === 61 && words) { if (word !== 'CR') { while (p < size && bytes[p] > 32) p++; continue; } letter = 82; d = 61; }
            else {
              let end = p;
              while (end < size && bytes[end] !== 10 && bytes[end] !== 13 && bytes[end] !== 59) end++;
              if (/^(IF|WHILE|DO\d*|END\d*|GOTO\d*)$/.test(word)) macro = true; else keyword = `${word} ${latin(p, end)}`.trim();
              p = end;
              continue;
            }
          }
          if (d === 61) d = bytes[++p];
          if (d === 35 || d === 91 || d === 60) { // #variable, [expression], <name>
            macro = true;
            let depth = 0;
            while (p < size && bytes[p] !== 10 && bytes[p] !== 13) { const b = bytes[p]; if (b === 91) depth++; else if (b === 93) depth--; else if (!depth && (b === 32 || ((b & 0xdf) >= 65 && (b & 0xdf) <= 90))) break; p++; }
            continue;
          }
          let sign = 1, value = 0, digits = 0, scale = 1, dot = 0;
          if (d === 45) { sign = -1; d = bytes[++p]; } else if (d === 43) d = bytes[++p];
          while (d >= 48 && d <= 57) { value = value * 10 + d - 48; digits++; d = bytes[++p]; }
          if (d === 46) { dot = 1; d = bytes[++p]; while (d >= 48 && d <= 57) { value = value * 10 + d - 48; scale *= 10; digits++; d = bytes[++p]; } }
          value = digits ? sign * value / scale : NaN;
          if (letter === 78) { block = value; continue; }
          if (words < 64) { L[words] = letter; V[words] = value; dotted[words++] = dot; }
          // Message text is not code.
          if (letter === 77 && (value === 117 || value === 118)) while (p < size && bytes[p] !== 10 && bytes[p] !== 13) p++;
          continue;
        }
        if (c === 35) macro = true;
        if (c === 35 || c === 42 || c === 34 || c === 36) { // #1=…, checksum, quoted text, controller settings
          if (c === 36 && !words) keyword = '$';
          while (p < size && bytes[p] !== 10 && bytes[p] !== 13) p++;
          continue;
        }
        p++; // %, / and stray characters
      }
      return size;
    }

    // ----- First look: which machine is this for? -----
    const head = textAt(0, Math.min(size, 65536)), tail = size > 65536 ? textAt(Math.max(65536, size - 131072), size) : '';
    const info = readSlicerInfo(`${head}\n${tail}`);
    const seen = { e: 0, y: 0, xz: 0, z: 0, heat: 0, moveS: 0, spin: 0, lathe: 0, layers: 0, m6: 0, inch: false, metric: false, s: 0, fan: 0 };
    const first = [NaN, NaN, NaN], codes = new Set<number>();
    for (let at = 0, n = 0; at < size && n < 60000; n++) {
      at = readLine(at);
      let move = false, x = false, z = false;
      for (let i = 0; i < words; i++) {
        const c = L[i], v = V[i];
        if (c === 71) { codes.add(Math.round(v * 10)); if (v === 20) seen.inch = true; else if (v === 21) seen.metric = true; else if (v === 96 || v === 50 || v === 7 || (v >= 70 && v <= 72) || v === 76) seen.lathe++; }
        else if (c === 77) { if (v === 104 || v === 109 || v === 140 || v === 190) seen.heat++; else if (v === 3 || v === 4) seen.spin++; else if (v === 6) seen.m6++; else if (v === 106) seen.fan++; }
        else if (c === 88 || c === 85) { x = move = true; if (c === 88 && !has(first[0])) first[0] = v; }
        else if (c === 89) { move = true; if (has(v)) seen.y++; if (!has(first[1])) first[1] = v; }
        else if (c === 90 || c === 87) { z = move = true; seen.z++; if (c === 90 && !has(first[2])) first[2] = v; }
        else if (c === 69) seen.e++;
        else if (c === 83) { seen.s++; if (move) seen.moveS++; }
        else if (c === 84 && v >= 100 && v % 100) seen.lathe++;
      }
      if (x || z) seen.xz++;
      if (comment >= 0 && commentEnd - comment < 40 && /^\s*(LAYER_CHANGE|CHANGE_LAYER|LAYER:\s*-?\d|layer \d+\b)/i.test(latin(comment, commentEnd))) seen.layers++;
    }
    const named = /\bmachine\s*[:=]\s*(mill|laser|lathe|print)/i.exec(head)?.[1].toLowerCase();
    const detected = (named || (seen.e > 2 && (seen.heat || !seen.spin) ? 'print' : /lightburn|lasergrbl|laser|xtool|plasma|water ?jet/i.test(head.slice(0, 4000)) || (seen.spin && seen.moveS > 2 && !seen.m6) || (codes.has(10) && seen.spin && !seen.z && seen.y) ? 'laser'
      : !seen.y && seen.xz > 1 && seen.z ? 'lathe' : 'mill')) as Machine;
    const machine = (options.machine && options.machine in MACHINES ? options.machine : detected) as Machine;
    const print = machine === 'print', lathe = machine === 'lathe', laser = machine === 'laser';

    // ----- Output -----
    let cap = Math.max(1024, Math.min(MAX_MOVES, Math.round(size / 24)));
    let points = new Float32Array((cap + 1) * 3), kinds = new Uint8Array(cap), tools = new Uint8Array(cap), lines = new Uint32Array(cap), feeds = new Float32Array(cap), power = new Float32Array(cap);
    let sizes = print ? new Float32Array(cap * 2) : null, accel = new Float32Array(cap), extra = new Float32Array(cap);
    let count = 0, truncated = false;
    const grow = () => {
      const bigger = Math.min(MAX_MOVES, cap * 2), copy = <T extends Float32Array | Uint8Array | Uint32Array>(a: T, n: number): T => { const b = new (a.constructor as any)(n); b.set(a); return b; };
      points = copy(points, (bigger + 1) * 3); kinds = copy(kinds, bigger); tools = copy(tools, bigger); lines = copy(lines, bigger); feeds = copy(feeds, bigger); power = copy(power, bigger);
      if (sizes) sizes = copy(sizes, bigger * 2);
      accel = copy(accel, bigger); extra = copy(extra, bigger); cap = bigger;
    };
    let newlines = 1;
    for (let i = 0; i < size; i++) if (bytes[i] === 10) newlines++;
    const lineStarts = new Uint32Array(newlines);
    for (let i = 0, n = 1; i < size; i++) if (bytes[i] === 10) lineStarts[n++] = i + 1;
    /** Line being run, from 1. Subprograms and turning cycles jump, so it follows the byte position. */
    let line = 0;
    const lineAt = (at: number) => { if (lineStarts[line] !== at) line = lastBefore(lineStarts, at); line++; };
    const layers: number[] = [], layerZ: number[] = [], operations: Operation[] = [], found = new Map<string, Finding>();
    const note = (code: string, level: Finding['level'], text: string, seg = count, at = line) => {
      const f = found.get(code);
      if (f) f.count++; else found.set(code, { code, level, text, line: at, seg, count: 1 });
    };

    // ----- Machine state -----
    let scale = seen.inch && !seen.metric ? IN : 1;
    const toolTable: Tool[] = [], toolAt = (id: number): Tool => {
      let t = toolTable.find((x) => x.id === id);
      if (!t) toolTable.push(t = { id, name: '', type: '', diameter: 0, corner: 0, angle: 0, width: 0, color: info.colors?.[id] || TOOL_COLORS[toolTable.length % TOOL_COLORS.length], assumed: false });
      return t;
    };
    const describeTool = (id: number, text: string) => { const t = toolAt(id); Object.assign(t, readTool(text, scale)); if (!t.name) t.name = text.replace(/^\s*(?:tool\s*)?T?\d+\s*[:-]?\s*/i, '').replace(/^.*\s-\s+/, '').replace(/\s+/g, ' ').trim().slice(0, 48); };
    // Where the machine starts is not in the program: begin at the first position it asks for.
    const pos: Vec3 = print ? [0, 0, 0] : first.map((v) => (has(v) ? v * scale : 0));
    if (lathe) { pos[1] = 0; pos[0] /= codes.has(80) ? 1 : 2; } // X words are diameters unless G8 says otherwise
    const shift = [0, 0, 0];
    let top = -Infinity, far = -Infinity;
    let mode = print ? 0 : -1, absolute = true, eRelative = false, e = 0, feed = 0, perRev = false, inverse = false, plane = 17, arcAbsolute = false, retractToR = false;
    let spindle = 0, speed = 0, css = false, cssLimit = 0, speedSeen = false, tool = 0, nextTool = 0, radiusX = codes.has(80), acceleration: number = ACCEL[machine];
    let cycle: Record<string, number> = {}, rough = { depth: 2, retract: 0.5 }, cycleKind = 0;
    let feature = print ? K.CUSTOM : K.CUT, width = 0, height = info.layerHeight || 0.2, layerPending = true, filamentUsed = 0, volume = 0, waiting = 0, heated = false, customHeat = false;
    let opName = '', opPending = true, ended = false, stock: Stock | null = null;
    let capture: number[][] | null = null, offset = 0;
    const filamentArea = Math.PI * ((info.filament || 1.75) / 2) ** 2;
    const ext = (c: number) => c - 65, wordOf = new Float64Array(26);

    /** Adds one straight move. Lathe programs are laid out as they sit in the machine: Z along the bed, X upwards. */
    const push = (x: number, y: number, z: number, kind: number, rate: number, w = 0, h = 0, seconds = 0) => {
      if (capture) { capture.push([x, z, kind]); pos[0] = x; pos[1] = y; pos[2] = z; return; }
      if (count >= MAX_MOVES) { truncated = true; return; }
      const dx = x - pos[0], dy = y - pos[1], dz = z - pos[2];
      if (!seconds && dx * dx + dy * dy + dz * dz < 1e-10) return;
      if (count >= cap) grow();
      if (!count) { points[0] = lathe ? pos[2] : pos[0]; points[1] = lathe ? 0 : pos[1]; points[2] = lathe ? pos[0] : pos[2]; }
      const o = (count + 1) * 3;
      points[o] = lathe ? z : x; points[o + 1] = lathe ? 0 : y; points[o + 2] = lathe ? x : z;
      if (KINDS[kind].cut) {
        if (opPending && !print) { operations.push({ name: opName || toolAt(tool).name || (tool ? `T${tool}` : 'Program'), seg: count, line, tool }); opPending = false; opName = ''; }
        if (z > far) far = z;
      }
      if (z > top) top = z;
      kinds[count] = kind; tools[count] = tool & 255; lines[count] = line; feeds[count] = rate; accel[count] = acceleration;
      power[count] = laser ? (spindle ? speed : 0) : speed;
      if (sizes) { sizes[count * 2] = w; sizes[count * 2 + 1] = h; }
      extra[count] = seconds + waiting; waiting = 0;
      count++;
      pos[0] = x; pos[1] = y; pos[2] = z;
    };
    const rapidKind = laser ? K.OFF : print ? K.TRAVEL : K.RAPID;
    const rapid = (x: number, y: number, z: number) => push(x, y, z, rapidKind, print && feed ? feed : RAPID[machine]);

    /** Cutting feed in mm/min at the current spindle state. */
    const rateOf = (length: number) => {
      if (inverse) return Math.max(1, length * feed);
      if (!perRev) return feed;
      const rpm = css ? Math.min(cssLimit || 4000, speed * 1000 / (Math.PI * Math.max(0.5, Math.abs(pos[0]) * 2))) : speed;
      return feed * rpm;
    };
    const cutKind = (dx: number, dy: number, dz: number) => (!lathe && dz < 0 && dx * dx + dy * dy < dz * dz * 0.01 ? K.PLUNGE : K.CUT);
    const beamOn = () => spindle !== 0 && (speed > 0 || !speedSeen);

    const feedTo = (x: number, y: number, z: number, de: number, kind = -1) => {
      const dx = x - pos[0], dy = y - pos[1], dz = z - pos[2], length = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (print) {
        if (de > 0 && length > 1e-5) {
          // Slicer comments mark the layers. Without them, a new height does.
          const last = layerZ[layerZ.length - 1];
          if (seen.layers ? layerPending && feature !== K.CUSTOM : last === undefined || Math.abs(z - last) > 0.039) {
            if (!seen.layers && z > last) height = clamp(z - last, 0.02, 1.2);
            layers.push(count); layerZ.push(z); layerPending = false;
          }
          const v = de * filamentArea;
          volume += v;
          const w = width || clamp(v / (length * height) + height * (1 - Math.PI / 4), 0.1, 3);
          push(x, y, z, feature, feed || 1200, w, height);
          if (!heated) note('cold', 'error', 'Material is pushed out before anything heats the nozzle');
          if (z < 0) note('below-bed', 'error', 'The nozzle prints below the bed');
        } else push(x, y, z, K.TRAVEL, feed || RAPID.print);
        return;
      }
      if (laser) {
        push(x, y, z, beamOn() ? K.HIGH : K.OFF, feed || RAPID.laser);
        if (beamOn() && !feed) note('no-feed', 'error', 'The beam is on but no feed rate is set');
        return;
      }
      const rate = rateOf(length);
      if (length > 1e-5 && !capture) {
        if (!spindle) note('spindle-off', 'error', 'Cuts while the spindle is off');
        else if (!speed) note('no-speed', 'warn', 'The spindle is on but no speed is set');
        if (!(rate > 0)) note('no-feed', 'error', 'Cuts without a feed rate');
      }
      push(x, y, z, kind >= 0 ? kind : cutKind(dx, dy, dz), rate > 0 ? rate : 300);
    };

    /** Arcs become short chords, at most 0.01 mm off the true curve on small radii. */
    const arc = (clockwise: boolean, x: number, y: number, z: number, i: number, j: number, k: number, r: number, turns: number, de: number) => {
      const [a, b, c] = plane === 17 ? [0, 1, 2] : plane === 18 ? [2, 0, 1] : [1, 2, 0], from = [...pos], to = [x, y, z], ij = [i, j, k];
      let ca: number, cb: number;
      if (has(r)) {
        const da = to[a] - from[a], db = to[b] - from[b], d = Math.hypot(da, db);
        if (d < 1e-9) { note('arc', 'error', 'An arc with R needs a different end point'); return; }
        if (d > 2 * Math.abs(r) * 1.002 + 0.01) note('arc', 'error', 'An arc radius is too small to reach the end point');
        const h = Math.sqrt(Math.max(0, r * r - d * d / 4)) * ((r > 0) === clockwise ? 1 : -1);
        ca = from[a] + da / 2 + h * db / d; cb = from[b] + db / 2 - h * da / d;
      } else {
        if (!has(ij[a]) && !has(ij[b])) { note('arc', 'error', 'An arc has neither a centre nor a radius'); feedTo(x, y, z, de); return; }
        ca = arcAbsolute ? (has(ij[a]) ? ij[a] + shift[a] : from[a]) : from[a] + (ij[a] || 0);
        cb = arcAbsolute ? (has(ij[b]) ? ij[b] + shift[b] : from[b]) : from[b] + (ij[b] || 0);
      }
      const ra = Math.hypot(from[a] - ca, from[b] - cb), rb = Math.hypot(to[a] - ca, to[b] - cb);
      if (Math.abs(ra - rb) > Math.max(0.05, ra * 0.005)) note('arc', 'error', `An arc does not end on its circle: ${fixed(Math.abs(ra - rb))} mm off`);
      const a0 = Math.atan2(from[b] - cb, from[a] - ca);
      let sweep = Math.atan2(to[b] - cb, to[a] - ca) - a0;
      if (clockwise) { while (sweep >= -1e-7) sweep -= Math.PI * 2; } else while (sweep <= 1e-7) sweep += Math.PI * 2;
      if (turns > 1) sweep += Math.PI * 2 * (Math.round(turns) - 1) * (clockwise ? -1 : 1);
      const tolerance = clamp(ra * 0.002, 0.002, 0.03), steps = clamp(Math.ceil(Math.abs(sweep) / (2 * Math.acos(1 - Math.min(0.5, tolerance / Math.max(ra, 1e-6))))), 2, 1440);
      for (let s = 1; s <= steps; s++) {
        const u = s / steps, angle = a0 + sweep * u, radius = ra + (rb - ra) * u, p = [0, 0, 0];
        p[a] = s === steps ? to[a] : ca + radius * Math.cos(angle); p[b] = s === steps ? to[b] : cb + radius * Math.sin(angle); p[c] = from[c] + (to[c] - from[c]) * u;
        feedTo(p[0], p[1], p[2], de / steps, machine === 'mill' || lathe ? K.CUT : -1);
      }
    };

    /** One hole of a canned cycle: down to R, drill to Z in pecks, and out. */
    const drill = (x: number, y: number) => {
      const start = pos[2], r = cycle.r, bottom = cycle.z, peck = cycle.q > 0 ? cycle.q : Infinity;
      rapid(x, y, pos[2]); rapid(x, y, r);
      let depth = r;
      for (let guard = 0; depth > bottom + 1e-6 && guard < 500; guard++) {
        depth = Math.max(bottom, depth - peck);
        feedTo(x, y, depth, 0, K.DRILL);
        if (depth > bottom + 1e-6) { rapid(x, y, cycleKind === 73 ? depth + 0.5 : r); rapid(x, y, depth + 0.2); }
      }
      if (cycle.p > 0) waiting += cycle.p;
      const out = retractToR ? r : Math.max(start, r);
      if (cycleKind === 85 || cycleKind === 89 || cycleKind === 84) feedTo(x, y, r, 0, K.DRILL);
      rapid(x, y, out);
    };

    // ----- Turning cycles -----
    const boxCycle = (kind: number, x: number, z: number) => {
      const x0 = pos[0], z0 = pos[2];
      if (kind === 94) { rapid(x0, 0, z); feedTo(x, 0, z, 0, K.CUT); feedTo(x, 0, z0, 0, K.CUT); rapid(x0, 0, z0); return; }
      rapid(x, 0, z0); feedTo(x, 0, z, 0, kind === 92 ? K.THREAD : K.CUT);
      if (kind === 92) rapid(x0, 0, z); else feedTo(x0, 0, z, 0, K.CUT);
      rapid(x0, 0, z0);
    };
    const blockAt = (from: number, wanted: number): number => { for (let at = from; at < size;) { const next = readLine(at); if (block === wanted) return at; at = next; } return -1; };
    const runBlocks = (from: number, last: number): number => { let at = from; while (at < size) { const next = step(at); if (block === last) return next; at = next; } return at; };
    /** G71: peel the bar down in straight passes that stop at the contour between blocks P and Q. */
    const roughTurn = (from: number, last: number, stay: number, face: number): number => {
      const x0 = pos[0], z0 = pos[2], outline: number[][] = capture = [];
      const before = { mode, feed, line };
      const next = runBlocks(from, last);
      capture = null; pos[0] = x0; pos[2] = z0; ({ mode, feed, line } = before);
      if (outline.length < 2) return next;
      const inner = outline[0][0] > x0, s = inner ? -1 : 1, goal = outline.reduce((m, p) => Math.min(m, p[0] * s), Infinity) + stay;
      const reach = (r: number) => {
        for (let i = 1; i < outline.length; i++) {
          const [xa, za] = outline[i - 1], [xb, zb] = outline[i], ra = xa * s + stay, rb = xb * s + stay;
          if (rb >= r - 1e-9) return (rb - ra > 1e-9 && ra < r ? za + (zb - za) * (r - ra) / (rb - ra) : za) + face;
        }
        return outline[outline.length - 1][1] + face;
      };
      for (let r = x0 * s - rough.depth, guard = 0; guard < 400; guard++, r -= rough.depth) {
        const at = Math.max(r, goal), z = Math.min(z0, reach(at));
        rapid(at * s, 0, z0); feedTo(at * s, 0, z, 0, K.CUT);
        feedTo((at + rough.retract) * s, 0, Math.min(z0, z + rough.retract), 0, K.CUT); rapid(pos[0], 0, z0);
        if (r <= goal) break;
      }
      rapid(x0, 0, z0);
      return next;
    };

    const home = () => {
      // Machine home is not known here, so lift clear and leave the other axes alone.
      const named = [88, 89, 90].map((c) => has(wordOf[ext(c)]) || Array.prototype.indexOf.call(L.subarray(0, words), c) >= 0), any = named.some(Boolean);
      if (print) return rapid(!any || named[0] ? 0 : pos[0], !any || named[1] ? 0 : pos[1], !any || named[2] ? 0 : pos[2]);
      if (lathe) return rapid(Math.max(pos[0], (Number.isFinite(far) ? 10 : 0) + Math.abs(pos[0])), 0, Math.max(pos[2], top));
      if (!any || named[2]) rapid(pos[0], pos[1], Math.max(pos[2], Number.isFinite(top) ? top : pos[2]));
    };

    const readComment = () => {
      const text = latin(comment, commentEnd).trim();
      if (!text) return;
      if (print) {
        const c = text.charCodeAt(0) & 0xdf;
        if (c === 84 || c === 70) { const m = /^(?:TYPE|FEATURE)\s*:\s*(.+)$/i.exec(text) || /^feature (.+)$/i.exec(text); if (m) { feature = featureKind(m[1]); width = 0; return; } }
        if (c === 87 || c === 76 || c === 72) {
          const m = /^(?:LINE_)?(WIDTH|HEIGHT)\s*:\s*([\d.]+)/i.exec(text) || /^LAYER_(HEIGHT)\s*:\s*([\d.]+)/i.exec(text);
          if (m) { const v = parseFloat(m[2]); if (v > 0 && v < 10) { if (/width/i.test(m[1])) width = v; else height = v; } return; }
        }
        if ((c === 76 || c === 67) && /^(LAYER_CHANGE|CHANGE_LAYER|LAYER:\s*-?\d|layer \d+\b)/i.test(text)) { layerPending = true; if (/^LAYER:/i.test(text) && feature === K.CUSTOM) feature = K.OUTER; }
        return;
      }
      const full = textAt(comment, commentEnd).trim(), box = readStock(full, scale, lathe);
      if (box) { stock = { ...box, estimated: false }; return; }
      const listed = /^\s*(?:tool\s*)?T\s*(\d+)\b(.+)/i.exec(full);
      if (listed) { describeTool(Number(listed[1]), full); return; }
      if (words && nextTool && Array.prototype.indexOf.call(L.subarray(0, words), 84) >= 0) { describeTool(nextTool, full); return; }
      if (!words && full.length <= 60 && /[a-z]{3}/i.test(full)) { opName = full; opPending = true; }
    };

    // ----- One line -----
    const returns: { at: number; repeat: number; start: number }[] = [];
    function step(at: number): number {
      lineAt(at);
      let next = readLine(at);
      if (keyword) {
        if (print) {
          if (/^(START_PRINT|PRINT_START|M_?START|_?START)|HEAT|TEMP/i.test(keyword)) customHeat = heated = true;
          const a = /^SET_VELOCITY_LIMIT\b.*\bACCEL=(\d+)/i.exec(keyword);
          if (a) acceleration = Number(a[1]);
          const x = /^ACTIVATE_EXTRUDER\b.*?(\d*)$/i.exec(keyword);
          if (x) { tool = Number(x[1] || 0); toolAt(tool); }
        } else if (keyword !== '$') note('keyword', 'warn', `Not understood: ${keyword.slice(0, 40)}`);
      }
      if (macro) note('macro', 'warn', 'Uses variables or conditions, so the preview is incomplete');
      if (!words) { if (comment >= 0) readComment(); return next; }

      wordOf.fill(NaN);
      for (let i = 0; i < words; i++) if (L[i] !== 71 && L[i] !== 77) wordOf[L[i] - 65] = V[i];
      const w = (c: number) => wordOf[c - 65];
      let motion = -1, used = false, dwell = false, goHome = false, machineCoords = false, setZero = false, oneShot = 0;

      // Order matters: units and feed first, then tool and spindle, then the move, then stops.
      for (let i = 0; i < words; i++) {
        if (L[i] !== 71) continue;
        const g = Math.round(V[i] * 10);
        if (g === 0 || g === 10 || g === 20 || g === 30) { motion = g / 10; mode = motion; cycleKind = 0; }
        else if (g === 900) { if (lathe && has(w(88)) && has(w(90)) && !print && motion < 0 && has(w(70))) { oneShot = 90; } else { absolute = true; } }
        else if (g === 910) absolute = false;
        else if (g === 901) arcAbsolute = true;
        else if (g === 911) arcAbsolute = false;
        else if (g === 200) scale = IN;
        else if (g === 210) scale = 1;
        else if (g === 170 || g === 180 || g === 190) plane = g / 10;
        else if (g === 930) inverse = true;
        else if (g === 940) { if (lathe && has(w(88)) && has(w(90))) oneShot = 94; else { perRev = false; inverse = false; } }
        else if (g === 950) { perRev = true; inverse = false; }
        else if (g === 980) { if (lathe) perRev = false; else retractToR = false; }
        else if (g === 990) { if (lathe) perRev = true; else retractToR = true; }
        else if (g === 960) css = true;
        else if (g === 970) css = false;
        else if (g === 40) dwell = true;
        else if (g === 280 || g === 300) goHome = true;
        else if (g === 530) machineCoords = true;
        else if (g === 920 || g === 500) { if (lathe && has(w(88)) && has(w(90)) && g === 920) oneShot = 92; else if (lathe && has(w(83))) { cssLimit = w(83); wordOf[83 - 65] = NaN; used = true; } else setZero = true; }
        else if (g === 70 && lathe) radiusX = false;
        else if (g === 80 && lathe) radiusX = true;
        else if (g === 800) { mode = 0; cycleKind = 0; }
        else if (g === 730 || (g >= 810 && g <= 890)) { cycleKind = g / 10; cycle = {}; mode = cycleKind; }
        else if (lathe && g >= 700 && g <= 760) oneShot = g / 10;
        else if (g === 410 || g === 420) note('compensation', 'info', 'Uses cutter compensation (G41/G42). The path shown is the programmed one, without the offset');
        else if (g === 382 || g === 383 || g === 384 || g === 385) { used = true; note('probe', 'info', 'Probing moves are not drawn'); }
        else if (g === 100 || g === 110 || g === 520) used = true;
        else if (g === 50 && print) { motion = 1; note('spline', 'info', 'Spline moves (G5) are drawn as straight lines'); }
        else if (g === 680) note('rotation', 'warn', 'Coordinate rotation (G68) is not applied, so the preview is incomplete');
        else if (g >= 540 && g <= 590 && g % 10 === 0) { if (offset && offset !== g) note('offsets', 'warn', 'Uses several work offsets. They are drawn on top of each other because the distances are set on the machine'); offset = g; }
        else if (print && (g === 290 || g === 350 || g === 1110)) used = true; // bed levelling
      }
      if (machine === 'mill' && ((has(w(65)) && w(65)) || (has(w(66)) && w(66)))) note('axes', 'warn', 'Turns a fourth or fifth axis. Only X, Y and Z are drawn, so the preview is incomplete');
      if (has(w(70))) feed = w(70) * (inverse ? 1 : scale);
      if (has(w(83)) && !dwell) { if (!print) { speed = w(83); speedSeen = true; } }
      if (has(w(84)) && w(84) >= 0) {
        const id = lathe && w(84) >= 100 ? Math.floor(w(84) / 100) : Math.round(w(84));
        nextTool = id;
        if ((print ? id < 64 : !seen.m6) && id !== tool) { tool = id; opPending = true; }
        if (!print || id < 64) toolAt(id);
      }
      let after = 0;
      for (let i = 0; i < words; i++) {
        if (L[i] !== 77) continue;
        const m = V[i];
        // "M205 X10 Y10" sets a limit; only spindle, coolant and stop codes share a line with a move.
        if (motion < 0 && (print || m > 9)) used = true;
        if (m === 3 || m === 4) { spindle = m; if (laser && m === 3) note('m3', 'info', 'M3 keeps the power constant, so corners burn darker. M4 scales it with speed on GRBL'); }
        else if (m === 5) spindle = 0;
        else if (m === 6) { tool = nextTool; toolAt(tool); opPending = true; }
        else if (m === 82) eRelative = false;
        else if (m === 83) eRelative = true;
        else if (m === 104 || m === 109) { if (w(83) > 0 || w(82) > 0) heated = true; }
        else if (m === 204) { const a = w(83) > 0 ? w(83) : w(80); if (a > 0) acceleration = a; }
        else if (m === 106) { if (laser && !seen.spin) { spindle = 3; speed = has(w(83)) ? w(83) : 255; speedSeen = true; } else if (print) speed = has(w(83)) ? w(83) : 255; }
        else if (m === 107) { if (laser && !seen.spin) spindle = 0; else if (print) speed = 0; }
        else if (m === 0 || m === 1 || m === 2 || m === 30 || m === 98 || m === 99) after = m || -1;
      }
      if (comment >= 0) readComment();
      if (css && lathe && !cssLimit && spindle) note('css', 'warn', 'Constant surface speed without a limit (G50 S…): the spindle races up near the centre');

      const x = w(88), y = w(89), z = w(90), axes = has(x) || has(y) || has(z) || (lathe && (has(w(85)) || has(w(87))));
      const kx = lathe && !radiusX ? 0.5 : 1;
      const targetX = () => (has(x) ? (absolute ? x * scale * kx + shift[0] : pos[0] + x * scale * kx) : lathe && has(w(85)) ? pos[0] + w(85) * scale * kx : pos[0]);
      const targetZ = () => (has(z) ? (absolute ? z * scale + shift[2] : pos[2] + z * scale) : lathe && has(w(87)) ? pos[2] + w(87) * scale : pos[2]);
      let de = 0;
      if (print && has(w(69))) {
        const v = w(69) * scale;
        if (setZero) e = v; else if (eRelative || !absolute) de = v; else { de = v - e; e = v; }
        filamentUsed += de;
      }

      if (dwell) {
        // P is milliseconds on printers and Fanuc-style controls, seconds on GRBL and LinuxCNC.
        const p = w(80), at = Array.prototype.indexOf.call(L.subarray(0, words), 80), ms = print || (at >= 0 && !dotted[at] && p >= 100);
        const seconds = has(p) ? (ms ? p / 1000 : p) : has(w(83)) ? w(83) : has(x) ? x : has(w(85)) ? w(85) : 0;
        if (seconds > 0.05) push(pos[0], pos[1], pos[2], K.PAUSE, 0, 0, 0, Math.min(seconds, 3600)); else if (seconds > 0) waiting += seconds;
      } else if (setZero) {
        const any = axes || has(w(69));
        if (has(x) || !any) shift[0] = pos[0] - (has(x) ? x * scale * kx : 0);
        if (has(y) || !any) shift[1] = pos[1] - (has(y) ? y * scale : 0);
        if (has(z) || !any) shift[2] = pos[2] - (has(z) ? z * scale : 0);
      } else if (goHome) home();
      else if (machineCoords) { if (has(z) && !lathe) rapid(pos[0], pos[1], Math.max(pos[2], Number.isFinite(top) ? top : pos[2])); else if (lathe && axes) home(); }
      else if (oneShot && lathe) {
        if (oneShot === 90 || oneShot === 92 || oneShot === 94) { boxCycle(oneShot, targetX(), targetZ()); cycleKind = -oneShot; }
        else if (oneShot === 71 && !has(w(80))) rough = { depth: Math.max(0.05, (w(85) || w(68) || 2) * scale), retract: (w(82) || 0.5) * scale };
        else if (oneShot === 71 || oneShot === 70) {
          const from = blockAt(oneShot === 71 ? next : 0, w(80)), stay = Math.abs((w(85) || 0) * scale * 0.5), face = (w(87) || 0) * scale, last = w(81), pass = feed;
          if (from < 0 || !has(last)) note('cycle', 'error', `G${oneShot} points to blocks that are not in the program`);
          else if (oneShot === 71) { next = roughTurn(from, last, stay, face); feed = pass; }
          else { const x0 = pos[0], z0 = pos[2]; runBlocks(from, last); rapid(x0, 0, pos[2]); rapid(x0, 0, z0); }
        } else if (oneShot === 76 && has(x) && has(z)) { boxCycle(92, targetX(), targetZ()); note('thread', 'info', 'Threading cycle (G76) is drawn as its last pass only'); }
        else if (oneShot !== 76) note(`g${oneShot}`, 'warn', `Turning cycle G${oneShot} is not drawn, so the preview is incomplete`);
      } else if (cycleKind > 0) {
        if (has(w(82))) cycle.r = absolute ? w(82) * scale + shift[2] : pos[2] + w(82) * scale;
        if (!has(cycle.r)) cycle.r = pos[2];
        if (has(z)) cycle.z = absolute ? z * scale + shift[2] : cycle.r + z * scale;
        if (has(w(81))) cycle.q = Math.abs(w(81)) * scale;
        if (has(w(80))) cycle.p = w(80) >= 100 ? w(80) / 1000 : w(80);
        const times = absolute ? 1 : clamp(Math.round(w(76) || w(75) || 1), 1, 999);
        if (has(cycle.z) && (axes || has(w(82)))) for (let i = 0; i < times; i++) drill(targetX(), has(y) ? (absolute ? y * scale + shift[1] : pos[1] + y * scale) : pos[1]);
      } else if (axes && !used) {
        const tx = targetX(), ty = has(y) ? (absolute ? y * scale + shift[1] : pos[1] + y * scale) : pos[1], tz = targetZ(), m = motion >= 0 ? motion : mode;
        if (cycleKind < 0 && motion < 0) boxCycle(-cycleKind, tx, tz);
        else if (m === 0 && !(print && de > 0)) {
          rapid(tx, ty, tz);
          if (laser && spindle === 3 && speed > 0) note('beam-rapid', 'info', 'The beam is not switched off before rapid moves. That is safe only when the controller runs in laser mode ($32=1)');
        } else if (m === 2 || m === 3) {
          const old = plane;
          if (lathe) plane = 18;
          arc(m === 2, tx, ty, tz, w(73) * scale, w(74) * scale, w(75) * scale, w(82) * scale, w(80), de);
          plane = old;
        } else if (m === -1 && !print) { rapid(tx, ty, tz); note('no-mode', 'warn', 'The first move does not say if it is a rapid (G0) or a cut (G1)'); }
        else feedTo(tx, ty, tz, de);
      } else if (de && feed) waiting += Math.abs(de) / (feed / 60);
      else if ((motion === 2 || motion === 3) && (has(w(73)) || has(w(74)) || has(w(75)))) {
        const old = plane;
        if (lathe) plane = 18;
        arc(motion === 2, pos[0], pos[1], pos[2], w(73) * scale, w(74) * scale, w(75) * scale, NaN, w(80), de);
        plane = old;
      }

      if (after === 2 || after === 30) { ended = true; if (laser && beamOn()) note('beam-end', 'error', 'The program ends with the beam still on'); return size; }
      if (after === -1 || after === 1) note('stop', 'info', 'Stops and waits for the operator (M0/M1)');
      if (after === 98 && has(w(80))) {
        const target = subprogram(w(80));
        if (target < 0) note('sub', 'warn', `Subprogram O${w(80)} is not in this file, so the preview is incomplete`);
        else if (returns.length < 8) { returns.push({ at: next, repeat: clamp(Math.round(w(76) || w(75) || 1), 1, 9999) - 1, start: target }); return target; }
      }
      if (after === 99) {
        const back = returns[returns.length - 1];
        if (!back) { ended = true; return size; }
        if (back.repeat-- > 0 && !truncated) return back.start;
        returns.pop();
        return back.at;
      }
      return next;
    }
    let subs: Map<number, number> | null = null;
    const subprogram = (id: number): number => {
      if (!subs) { subs = new Map(); for (let at = 0; at < size;) { const next = readLine(at); if (words && L[0] === 79) subs.set(V[0], next); at = next; } }
      return subs.get(id) ?? -1;
    };

    for (let at = 0; at < size && !truncated;) at = step(at);
    if (!count) throw new Error('This program has no moves to show.');
    points = points.slice(0, (count + 1) * 3); kinds = kinds.slice(0, count); tools = tools.slice(0, count); lines = lines.slice(0, count); feeds = feeds.slice(0, count); power = power.slice(0, count);
    if (sizes) sizes = sizes.slice(0, count * 2);
    line = 0;

    // ----- What the whole program shows -----
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let path = 0, cutting = 0;
    const usedTools = new Set<number>();
    for (let i = 0; i < count; i++) {
      const o = i * 3, length = Math.hypot(points[o + 3] - points[o], points[o + 4] - points[o + 1], points[o + 5] - points[o + 2]);
      path += length;
      if (!KINDS[kinds[i]].cut) continue;
      cutting += length; usedTools.add(tools[i]);
      // Purge lines and skirts run along the edge of the bed: they do not decide what the camera frames.
      if (print && (kinds[i] === K.CUSTOM || kinds[i] === K.SKIRT) && layers.length > 1) continue;
      for (let c = 0; c < 3; c++) { const a = points[o + c], b = points[o + 3 + c]; if (a < lo[c]) lo[c] = a; if (b < lo[c]) lo[c] = b; if (a > hi[c]) hi[c] = a; if (b > hi[c]) hi[c] = b; }
    }
    if (!Number.isFinite(lo[0])) for (let i = 0; i <= count; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], points[i * 3 + c]); hi[c] = Math.max(hi[c], points[i * 3 + c]); }
    if (!cutting) note('nothing', 'warn', laser ? 'The beam never switches on' : print ? 'Nothing is printed' : 'Nothing is cut: every move is a rapid', 0);

    if (laser) {
      let strongest = 0;
      for (let i = 0; i < count; i++) if (kinds[i] === K.HIGH) strongest = Math.max(strongest, power[i]);
      for (let i = 0; i < count; i++) if (kinds[i] === K.HIGH && power[i] < strongest * 0.6) kinds[i] = K.LOW;
      checkCutOrder(points, kinds, count, lines, note);
    }
    if (print) {
      if (customHeat) found.delete('cold');
      if (info.bed && (lo[0] < info.bed[0] - 0.5 || lo[1] < info.bed[1] - 0.5 || hi[0] > info.bed[2] + 0.5 || hi[1] > info.bed[3] + 0.5)) note('off-bed', 'error', 'Prints outside the bed set in the slicer', 0);
      for (let i = 1; i < layerZ.length; i++) if (layerZ[i] - layerZ[i - 1] > 1.2) note('gap', 'warn', `Layer ${i + 1} starts ${fixed(layerZ[i] - layerZ[i - 1])} mm above the one before`, layers[i], lines[layers[i]]);
    } else if (!laser) {
      for (const id of usedTools) {
        const t = toolAt(id);
        t.type ||= lathe ? 'turn' : 'flat';
        if (lathe) { if (t.type === 'groove') t.width ||= 3; if (t.type === 'drill' && !t.diameter) { t.diameter = 10; t.assumed = true; } }
        else if (!t.diameter) { t.diameter = 6; t.assumed = true; }
        if (t.assumed) note('tool-size', 'info', `No tool size in the program${id ? ` for T${id}` : ''}: shown as ${t.diameter} mm`, 0);
      }
      if (!stock) {
        const reach = lathe ? 0 : Math.max(...[...usedTools].map((id) => toolAt(id).diameter / 2), 0);
        stock = lathe ? { min: [lo[0] - 5, -hi[2], -hi[2]], max: [Math.max(0, hi[0] > 2 ? 2 : hi[0]), hi[2], hi[2]], estimated: true }
          : { min: [lo[0] - reach, lo[1] - reach, lo[2] - Math.max(1, (hi[2] - lo[2]) * 0.1)], max: [hi[0] + reach, hi[1] + reach, lo[2] < 0 ? 0 : hi[2]], estimated: true };
        note('stock', 'info', 'No stock size in the program: the block is estimated from the path', 0);
      } else if (!lathe && lo[2] < stock.min[2] - 1) note('too-deep', 'warn', `Cuts ${fixed(stock.min[2] - lo[2])} mm below the stock, into whatever holds it`, 0);
    }
    if (!print && !seen.inch && !seen.metric) note('units', 'info', 'No unit in the program (G20/G21): read as mm', 0);
    if (lathe && !codes.has(70) && !codes.has(80)) note('diameter', 'info', 'X is read as a diameter', 0);
    if (!print && !ended && !laser) note('end', 'info', 'The program has no end (M2 or M30)', count - 1);
    if (truncated) note('long', 'warn', `Only the first ${MAX_MOVES / 1e6} million moves are shown`, count - 1);
    if (stock) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], stock.min[c]); hi[c] = Math.max(hi[c], stock.max[c]); }

    const times = plan(points, kinds, feeds, accel, extra, count, machine), own = times[count], share = own ? (info.slicerSeconds || 0) / own : 0;
    // The slicer knows its printer's real limits, so the clock ends on its total. Far-off totals belong to another plate.
    if (share > 0.4 && share < 2.5) for (let i = 1; i <= count; i++) times[i] *= share;
    const order = { error: 0, warn: 1, info: 2 }, findings = [...found.values()].sort((a, b) => order[a.level] - order[b.level] || a.seg - b.seg);
    if (print) for (const id of usedTools) toolAt(id).name ||= `Extruder ${id + 1}`;
    toolTable.sort((a, b) => a.id - b.id);
    const toolpath: Toolpath = {
      machine, detected, count, points, times, kinds, tools, lines, feeds, power, sizes, text: bytes, lineStarts,
      layerStart: Uint32Array.from(layers), layerZ: Float32Array.from(layerZ), toolTable: toolTable.filter((t) => usedTools.has(t.id)), operations: operations.slice(0, 400), findings, stock, bed: info.bed || null,
      colors: info.colors || [], truncated,
      stats: {
        seconds: own, pathMm: path, cutMm: cutting, moves: count, ...(info.slicerSeconds ? { slicerSeconds: info.slicerSeconds } : {}), ...(info.source ? { source: info.source } : {}), ...(info.material ? { material: info.material } : {}),
        ...(print ? { layers: layers.length, filamentMm: filamentUsed, volumeCm3: volume / 1000, grams: volume / 1000 * (info.density || 1.24), density: info.density || 0 } : {}),
      },
    };
    return toScene(toolpath, name, lo, hi);
  }

  /** Every closed cut should come after the cuts inside it, or the inner ones are made in a part that already dropped out. */
  function checkCutOrder(points: Float32Array, kinds: Uint8Array, count: number, lines: Uint32Array, note: (code: string, level: Finding['level'], text: string, seg?: number, line?: number) => void) {
    const loops: { from: number; to: number; box: number[] }[] = [];
    for (let i = 0; i < count;) {
      if (kinds[i] !== K.HIGH) { i++; continue; }
      const from = i, box = [Infinity, Infinity, -Infinity, -Infinity];
      while (i < count && kinds[i] === K.HIGH) { for (const j of [i, i + 1]) { const x = points[j * 3], y = points[j * 3 + 1]; box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); } i++; }
      const gap = Math.hypot(points[from * 3] - points[i * 3], points[from * 3 + 1] - points[i * 3 + 1]);
      if (i - from > 2 && gap < 0.2) loops.push({ from, to: i, box });
      if (loops.length > 3000) return;
    }
    for (let b = 1; b < loops.length; b++) for (let a = 0; a < b; a++) {
      const outer = loops[a], inner = loops[b];
      if (inner.box[0] <= outer.box[0] || inner.box[1] <= outer.box[1] || inner.box[2] >= outer.box[2] || inner.box[3] >= outer.box[3]) continue;
      const x = points[inner.from * 3], y = points[inner.from * 3 + 1];
      let inside = false;
      for (let i = outer.from; i < outer.to; i++) {
        const xa = points[i * 3], ya = points[i * 3 + 1], xb = points[i * 3 + 3], yb = points[i * 3 + 4];
        if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) inside = !inside;
      }
      if (inside) { note('cut-order', 'warn', 'Cuts inside an outline that is already cut free. The part may have moved', inner.from, lines[inner.from]); break; }
    }
  }

  /** Move times with acceleration and look-ahead over the corners, the way GRBL and Marlin plan them. */
  function plan(points: Float32Array, kinds: Uint8Array, feeds: Float32Array, accel: Float32Array, extra: Float32Array, count: number, machine: Machine): Float64Array {
    const speed = new Float32Array(count + 1), length = new Float32Array(count), times = new Float64Array(count + 1);
    const deviation = machine === 'print' ? 0.03 : 0.015;
    let px = 0, py = 0, pz = 0, last = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 3, dx = points[o + 3] - points[o], dy = points[o + 4] - points[o + 1], dz = points[o + 5] - points[o + 2], l = length[i] = Math.sqrt(dx * dx + dy * dy + dz * dz), v = feeds[i] / 60;
      if (!l) { last = 0; continue; }
      const ux = dx / l, uy = dy / l, uz = dz / l;
      if (last && !extra[i]) {
        const s = Math.sqrt(Math.max(0, 0.5 * (1 + px * ux + py * uy + pz * uz))), most = Math.min(last, v);
        speed[i] = s > 0.99999 ? most * most : Math.min(most * most, accel[i] * deviation * s / (1 - s));
      }
      px = ux; py = uy; pz = uz; last = v;
    }
    for (let i = count - 1; i >= 0; i--) speed[i] = Math.min(speed[i], speed[i + 1] + 2 * accel[i] * length[i]);
    for (let i = 0; i < count; i++) {
      const a = accel[i], l = length[i], v0 = speed[i], next = Math.min(speed[i + 1], v0 + 2 * a * l), v = feeds[i] / 60;
      speed[i + 1] = next;
      let t = extra[i];
      if (l && v > 0) {
        const peak = Math.min(v * v, (v0 + next) / 2 + a * l), top = Math.sqrt(peak);
        t += (2 * top - Math.sqrt(v0) - Math.sqrt(next)) / a + Math.max(0, l - (2 * peak - v0 - next) / (2 * a)) / top;
      }
      times[i + 1] = times[i] + t;
    }
    return times;
  }

  function toScene(toolpath: Toolpath, name: string, lo: Vec3, hi: Vec3): any {
    const size = hi.map((v, c) => v - lo[c]), center = hi.map((v, c) => (v + lo[c]) / 2);
    const scene = (globalThis as any).cadParsers?.finalizeScene
      ? (globalThis as any).cadParsers.finalizeScene({ mode: '3d', format: 'GCODE', unit: 'mm', parts: [{ id: 'program', name, color: '#35a7ff' }], triList: [] })
      : { mode: '3d', format: 'GCODE', unit: 'mm', parts: [{ id: 'program', name }], stats: { triangles: 0 } };
    scene.toolpath = toolpath;
    scene.bounds = { min: lo, max: hi, size, center, radius: Math.max(0.5, Math.hypot(...size) / 2) };
    return scene;
  }

  // ---------- Questions the viewer asks ----------
  /** The move running at `seconds`, as a fractional index. */
  function moveAt(tp: Toolpath, seconds: number): number {
    const { times, count } = tp;
    if (seconds >= times[count]) return count;
    let lo = 0, hi = count;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid + 1] <= seconds) lo = mid + 1; else hi = mid; }
    const span = times[lo + 1] - times[lo];
    return lo + (span > 0 ? clamp((seconds - times[lo]) / span, 0, 1) : 0);
  }
  const timeOf = (tp: Toolpath, at: number): number => { const i = Math.min(tp.count, Math.floor(at)); return i >= tp.count ? tp.times[tp.count] : tp.times[i] + (tp.times[i + 1] - tp.times[i]) * (at - i); };
  function positionAt(tp: Toolpath, at: number): Vec3 {
    const i = clamp(Math.floor(at), 0, tp.count - 1), u = clamp(at - i, 0, 1), P = tp.points, o = i * 3;
    return [0, 1, 2].map((c) => P[o + c] + (P[o + 3 + c] - P[o + c]) * u);
  }
  function lastBefore(list: ArrayLike<number>, value: number): number {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] <= value) lo = mid + 1; else hi = mid; }
    return lo - 1;
  }
  const layerAt = (tp: Toolpath, at: number): number => lastBefore(tp.layerStart, Math.min(at, tp.count - 1));
  /** First move written on or after a source line. */
  function moveOfLine(tp: Toolpath, line: number): number {
    for (let i = 0; i < tp.count; i++) if (tp.lines[i] >= line) return i;
    return tp.count - 1;
  }
  const lineText = (tp: Toolpath, line: number): string => {
    const from = tp.lineStarts[line - 1];
    if (from === undefined || line < 1) return '';
    const to = tp.lineStarts[line] ?? tp.text.length;
    return new TextDecoder().decode(tp.text.subarray(from, Math.min(to, from + 200))).trim();
  };
  function clock(seconds: number): string {
    const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return h ? `${h} h ${m} min` : m ? `${m} min${m < 10 && s % 60 ? ` ${s % 60} s` : ''}` : `${s < 10 ? fixed(seconds, 1) : s} s`;
  }
  /** Seconds spent per kind of move, longest first. */
  function timeByKind(tp: Toolpath): { kind: number; seconds: number }[] {
    const sum = new Float64Array(KINDS.length), has = new Uint8Array(KINDS.length);
    for (let i = 0; i < tp.count; i++) { sum[tp.kinds[i]] += tp.times[i + 1] - tp.times[i]; has[tp.kinds[i]] = 1; }
    return Array.from(sum, (seconds, kind) => ({ kind, seconds })).filter((k) => has[k.kind]).sort((a, b) => b.seconds - a.seconds);
  }
  /** Plain numbers for the CLI and for the assistant. */
  function report(tp: Toolpath): Record<string, any> {
    const s = tp.stats, r = (v: number, d = 1) => Number(v.toFixed(d));
    return {
      machine: tp.machine, ...(s.source ? { source: s.source } : {}), seconds: r(s.seconds, 0), time: clock(s.seconds), ...(s.slicerSeconds ? { slicerTime: clock(s.slicerSeconds) } : {}),
      moves: tp.count, lines: tp.lineStarts.length, pathMm: r(s.pathMm, 0), cutMm: r(s.cutMm, 0),
      ...(tp.machine === 'print' ? { layers: s.layers, filamentM: r(s.filamentMm / 1000, 2), grams: r(s.grams), ...(s.material ? { material: s.material } : {}) } : {}),
      ...(tp.toolTable.length && tp.machine !== 'laser' && tp.machine !== 'print' ? { tools: tp.toolTable.map((t) => ({ id: t.id, type: t.type, ...(t.diameter ? { diameter: r(t.diameter, 3) } : {}), ...(t.name ? { name: t.name } : {}), ...(t.assumed ? { assumed: true } : {}) })) } : {}),
      ...(tp.stock ? { stock: { min: tp.stock.min.map((v) => r(v, 2)), max: tp.stock.max.map((v) => r(v, 2)), estimated: tp.stock.estimated } } : {}),
      ...(tp.operations.length ? { operations: tp.operations.slice(0, 40).map((o, i) => ({ name: o.name, line: o.line, tool: o.tool, seconds: r(timeOf(tp, tp.operations[i + 1]?.seg ?? tp.count) - timeOf(tp, o.seg)) })) } : {}),
      timeByKind: Object.fromEntries(timeByKind(tp).map((k) => [KINDS[k.kind].label, r(k.seconds)])),
      findings: tp.findings.map(({ level, text, line, count }) => ({ level, text, line, count })),
    };
  }

  const api = { parseGcode, MACHINES, KINDS, K, moveAt, timeOf, positionAt, layerAt, lastBefore, moveOfLine, lineText, clock, timeByKind, report, readTool, readStock };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadGcode = api;
})();
