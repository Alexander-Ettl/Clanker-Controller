// Material removal for the G-code viewer. Milling lowers a height map, turning shrinks a bar profile. Both answer two
// questions: what is left after move N, and does a rapid move run through material. Appended to cad-viewer.js.
(() => {
  'use strict';

  interface StockData { mode: 'mill' | 'lathe'; nx: number; ny: number; cell: number; min: number[]; max: number[]; data: Float32Array }
  const RAPID = 16, PAUSE = 15, THREAD = 20, STEPS = 64, WORK = 4e7;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

  /** Height of the cutter's underside above its tip, over STEPS + 1 distances from the axis. */
  function profileOf(tool: any): Float32Array {
    const R = Math.max(0.05, tool.diameter / 2), out = new Float32Array(STEPS + 1);
    for (let i = 0; i <= STEPS; i++) {
      const d = R * i / STEPS;
      if (tool.type === 'ball') out[i] = R - Math.sqrt(Math.max(0, R * R - d * d));
      else if (tool.type === 'vbit' || tool.type === 'drill') out[i] = d / Math.tan(clamp(tool.angle || 118, 5, 179) * Math.PI / 360);
      else if (tool.corner > 0) { const c = Math.min(tool.corner, R), over = d - (R - c); out[i] = over > 0 ? c - Math.sqrt(Math.max(0, c * c - over * over)) : 0; }
    }
    return out;
  }

  // A cell's second value packs who cut it (0 raw, -1 hit by a rapid, else the tool) and how far its corner is pulled
  // sideways, in 1/127 of a cell. Corners next to a wall sit exactly on the cutter's edge, so walls are straight, not stepped.
  const REST = 128 * 256 + 128, RAW = 65536 + REST;
  const pack = (mark: number, ox: number, oy: number) => (mark + 1) * 65536 + (Math.round(ox * 127) + 128) * 256 + Math.round(oy * 127) + 128;
  const markOf = (v: number) => Math.floor(v / 65536) - 1;

  /** Cells along the longer side: as fine as the program allows while a full run stays quick. */
  function resolution(tp: any, size: number[]): number {
    const { points: P, count, tools } = tp, radius = new Map<number, number>(tp.toolTable.map((t: any) => [t.id, Math.max(0.05, (t.diameter || 6) / 2)])), long = Math.max(size[0], size[1]);
    let area = 0;
    for (let i = 0, o = 0; i < count; i++, o += 3) { if (P[o + 2] >= tp.stock.max[2] && P[o + 5] >= tp.stock.max[2]) continue; const d = 2 * (radius.get(tools[i]) || 3); area += Math.min(size[0], Math.abs(P[o + 3] - P[o]) + d) * Math.min(size[1], Math.abs(P[o + 4] - P[o + 1]) + d); }
    return clamp(Math.round(Math.sqrt(WORK / Math.max(1e-9, area)) * long), 260, 640);
  }

  /**
   * Two values per cell. Mill: height of the surface, and the packed mark. Lathe: outer and inner radius along the bed.
   */
  function create(tp: any, { cells = 0 } = {}) {
    const box = tp.stock, lathe = tp.machine === 'lathe', size = box.max.map((v: number, i: number) => v - box.min[i]);
    if (!cells) cells = lathe ? 800 : resolution(tp, size);
    const cell = lathe ? size[0] / 800 : Math.max(size[0], size[1]) / cells;
    const nx = lathe ? 801 : clamp(Math.ceil(size[0] / cell) + 1, 2, cells + 2), ny = lathe ? 1 : clamp(Math.ceil(size[1] / cell) + 1, 2, cells + 2);
    const { points: P, kinds, tools, count, lines } = tp, top = box.max[2], floor = box.min[2];
    const fresh = () => { const d = new Float32Array(nx * ny * 2); for (let i = 0; i < d.length; i += 2) { d[i] = top; if (!lathe) d[i + 1] = RAW; } return d; };
    const shapes = new Map<number, { tool: any; R: number; profile: Float32Array; index: number }>();
    const shapeOf = (id: number) => {
      let s = shapes.get(id);
      if (!s) { const at = tp.toolTable.findIndex((t: any) => t.id === id), tool = tp.toolTable[at] || { type: lathe ? 'turn' : 'flat', diameter: 6, corner: 0 }; shapes.set(id, s = { tool, R: Math.max(0.05, tool.diameter / 2), profile: profileOf(tool), index: Math.max(0, at) + 1 }); }
      return s;
    };

    /** Moves a cell's corner sideways. Outside a cut the nearest wall wins; inside, the pass that reached furthest. */
    function pull(data: Float32Array, at: number, x: number, y: number, ox: number, oy: number, inside: boolean): void {
      const v = data[at + 1], rest = v % 65536, was = Math.hypot(Math.floor(rest / 256) - 128, rest % 256 - 128) * cell / 127, now = Math.hypot(ox, oy);
      if (inside ? was < 1e-6 || (now > 0 && now <= was) : was > 1e-6 && now >= was) return;
      data[at + 1] = pack(markOf(v), x > 0 && x < nx - 1 ? ox / cell : 0, y > 0 && y < ny - 1 ? oy / cell : 0);
    }

    /** Runs move `i` up to fraction `u`. Returns true when a rapid touches material. */
    function mill(data: Float32Array, i: number, u: number): boolean {
      const kind = kinds[i];
      if (kind === PAUSE) return false;
      const o = i * 3, ax = P[o], ay = P[o + 1], az = P[o + 2], bx = ax + (P[o + 3] - ax) * u, by = ay + (P[o + 4] - ay) * u, bz = az + (P[o + 5] - az) * u;
      if (az >= top && bz >= top) return false;
      // Straight back out of its own hole: nothing left to cut, and never a crash.
      if (kind === RAPID && bz >= az && bx === ax && by === ay) return false;
      const { R, profile, index } = shapeOf(tools[i]), rapid = kind === RAPID, dx = bx - ax, dy = by - ay, dz = bz - az, along = dx * dx + dy * dy;
      const reach = R + cell * 1.0001, x0 = Math.max(0, Math.ceil((Math.min(ax, bx) - reach - box.min[0]) / cell)), x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx) + reach - box.min[0]) / cell));
      const y0 = Math.max(0, Math.ceil((Math.min(ay, by) - reach - box.min[1]) / cell)), y1 = Math.min(ny - 1, Math.floor((Math.max(ay, by) + reach - box.min[1]) / cell));
      const reach2 = reach * reach, low = Math.min(az, bz), base = Math.max(low, floor) - 1e-4, edge = profile[STEPS], ramp = dz !== 0 && along > 1e-12 && profile[STEPS >> 1] === 0;
      let hits = 0;
      for (let y = y0; y <= y1; y++) {
        const py = box.min[1] + y * cell - ay;
        for (let x = x0; x <= x1; x++) {
          const at = (y * nx + x) * 2, h = data[at];
          if (h < base) continue;
          const px = box.min[0] + x * cell - ax;
          let t = along > 1e-12 ? (px * dx + py * dy) / along : 1;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = px - dx * t, qy = py - dy * t, d2 = qx * qx + qy * qy;
          if (d2 > reach2) continue;
          // Straight down, the lowest point counts; on a slope, the nearest one.
          const d = Math.sqrt(d2);
          let z = along > 1e-12 ? az + dz * t : low;
          // A flat tool on a ramp cuts deepest with its leading or trailing edge, not over its axis.
          if (ramp && d < R) { const mid = (px * dx + py * dy) / along, half = Math.sqrt(Math.max(0, R * R - (px * px + py * py - mid * mid * along)) / along); z = az + dz * (dz < 0 ? Math.min(1, mid + half) : Math.max(0, mid - half)); }
          const gap = d - R, near = d > 1e-9 ? cell * Math.max(Math.abs(qx), Math.abs(qy)) / d : 0;
          if (gap > 0) {
            // Just outside the cutter: if a wall stands here, this corner moves onto it.
            if (gap > near * 1.0001 || h - Math.max(floor, z + edge) < 1e-3) continue;
            pull(data, at, x, y, -qx / d * gap, -qy / d * gap, false);
            continue;
          }
          const snap = -gap < near, share = d / R, step = share * STEPS, k = Math.min(STEPS - 1, step | 0), cut = Math.max(floor, z + (snap ? edge : profile[k] + (profile[k + 1] - profile[k]) * (step - k)));
          const ox = snap ? -qx / d * gap : 0, oy = snap ? -qy / d * gap : 0;
          if (cut > h - 1e-4) { if (cut < h + 1e-3) pull(data, at, x, y, ox, oy, true); continue; }
          const deep = rapid && h - cut > 0.05;
          if (deep && share < 0.9) hits++;
          data[at] = cut; data[at + 1] = pack(deep ? -1 : index, x > 0 && x < nx - 1 ? ox / cell : 0, y > 0 && y < ny - 1 ? oy / cell : 0);
        }
      }
      return hits > 2;
    }

    function turn(data: Float32Array, i: number, u: number): boolean {
      const kind = kinds[i];
      if (kind === PAUSE) return false;
      const o = i * 3, ax = P[o], ar = P[o + 2], bx = ax + (P[o + 3] - ax) * u, br = ar + (P[o + 5] - ar) * u, { tool, R } = shapeOf(tools[i]), rapid = kind === RAPID;
      const cellOf = (x: number) => (x - box.min[0]) / cell, steps = Math.max(1, Math.ceil(Math.abs(bx - ax) / cell)), type = tool.type;
      let hit = false;
      if (type === 'drill') {
        if (Math.min(Math.abs(ar), Math.abs(br)) > 0.5) return false;
        for (let c = Math.max(0, Math.ceil(cellOf(Math.min(ax, bx)))); c < nx; c++) {
          const r = Math.min(R, (box.min[0] + c * cell - Math.min(ax, bx)) * Math.tan((tool.angle || 118) * Math.PI / 360));
          if (data[c * 2 + 1] < r) { if (rapid && data[c * 2] > 0 && r - data[c * 2 + 1] > 0.1) hit = true; data[c * 2 + 1] = r; }
        }
        return hit;
      }
      const width = type === 'groove' ? tool.width || 3 : type === 'thread' ? cell : 0;
      for (let s = 0; s <= steps; s++) {
        const x = ax + (bx - ax) * s / steps, r = Math.max(0, ar + (br - ar) * s / steps), from = Math.max(0, Math.round(cellOf(x))), to = Math.min(nx - 1, Math.round(cellOf(x + (width || 12))));
        for (let c = from; c <= to; c++) {
          // The edge behind a turning tip clears the part at about 50 degrees.
          const back = width ? 0 : (c - from) * cell * 1.19;
          if (type === 'bore') { const at = r - back; if (at > data[c * 2 + 1] && data[c * 2] > 0) { if (rapid && at - data[c * 2 + 1] > 0.05 && at < data[c * 2]) hit = true; data[c * 2 + 1] = at; } }
          else { const at = r + back; if (at < data[c * 2]) { if (rapid && data[c * 2] - Math.max(at, data[c * 2 + 1]) > 0.05) hit = true; data[c * 2] = kind === THREAD ? Math.max(at, data[c * 2] - 1.5) : at; } }
        }
        // A thin slice that is faced off falls away; a parted piece stays in view.
        if (r < 0.05 && from > 0 && (nx - from) * cell < 4) for (let c = from; c < nx; c++) data[c * 2] = 0;
      }
      return hit;
    }
    const carve = lathe ? turn : mill;

    // The scout runs the whole program once in the background. It leaves copies to jump back to, and finds the crashes.
    const marks: { at: number; data: Float32Array }[] = [{ at: 0, data: fresh() }], crashes: { seg: number; line: number }[] = [];
    let scout = marks[0].data.slice(), done = 0;
    const gap = Math.max(1, Math.ceil(count / (nx * ny > 2e5 ? 14 : 24)));
    const run = (until: number) => {
      for (; done < until; ) {
        if (carve(scout, done, 1)) { const last = crashes[crashes.length - 1]; if (!last || last.line !== lines[done]) crashes.push({ seg: done, line: lines[done] }); }
        done++;
        if (done % gap === 0 || done === count) marks.push({ at: done, data: scout.slice() });
      }
    };
    let live = marks[0].data.slice(), at = 0;
    const stock: StockData = { mode: lathe ? 'lathe' : 'mill', nx, ny, cell, min: box.min, max: box.max, data: live };
    return {
      stock, crashes,
      get done() { return done / count; },
      /** Works for about `ms` and tells whether more is left. */
      work(ms: number) { const end = performance.now() + ms; while (done < count && performance.now() < end) run(Math.min(count, done + 200)); return done < count; },
      finish() { run(count); },
      /** Shows the material after `to` moves. While the scout is still behind, it shows how far that got. */
      seek(to: number): boolean {
        const goal = Math.min(to, count), reach = goal > done ? done : goal;
        if (reach === at) return false;
        let mark = marks[0];
        for (const m of marks) if (m.at <= reach) mark = m;
        if (reach < at || mark.at > at) { live.set(mark.data); at = mark.at; }
        const whole = Math.floor(reach);
        for (let i = Math.floor(at); i < whole; i++) carve(live, i, 1);
        if (reach > whole && whole < count) carve(live, whole, reach - whole);
        at = reach;
        return true;
      },
      /** Share of the block that is gone. */
      removed(): number {
        const d = marks[marks.length - 1].data;
        let left = 0, all = 0;
        for (let i = 0; i < d.length; i += 2) if (lathe) { all += box.max[2] ** 2; left += Math.max(0, d[i] ** 2 - d[i + 1] ** 2); } else { all += top - floor; left += d[i] - floor; }
        return all ? 1 - left / all : 0;
      },
    };
  }

  const api = { create, profileOf, markOf };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadStock = api;
})();
