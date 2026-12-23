// Models of the machine parts in the G-code view: cutters, holders, print head, laser head, turning tools and chuck.
// All are built from numbers, so a cutter has its real diameter and the rest scales with the job. Millimetres, tip at the
// origin, body upwards (Z). Everything but the cutting edge is an illustration, not the user's machine.
// Appended to cad-viewer.js by the build.
(() => {
  'use strict';

  type P2 = number[];
  type P3 = number[];
  /** sRGB colour, metalness, roughness. Roughness above 1 marks a part that glows by itself. */
  type Paint = [string, number, number];
  /** A finished group: position, normal, colour, metalness and roughness per vertex. */
  interface Model { still: Float32Array; spin: Float32Array; beam: Float32Array; axis: number[]; fade: number[] }

  const STRIDE = 11, TAU = Math.PI * 2;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const PAINT = {
    carbide: ['#ccd2dc', 1, 0.24], shank: ['#b3bac6', 1, 0.3], gold: ['#e2b659', 1, 0.3], holder: ['#7d8594', 0.95, 0.34], nut: ['#5a6170', 0.9, 0.38],
    graphite: ['#454c5a', 0.3, 0.42], black: ['#1f232b', 0.1, 0.5], brass: ['#e0ad55', 1, 0.26], copper: ['#de9468', 1, 0.28], ceramic: ['#e9e7e1', 0, 0.35],
    silicone: ['#3c6fa3', 0, 0.6], tube: ['#dfe5ec', 0, 0.3], screw: ['#2c313b', 0.8, 0.35],
  } satisfies Record<string, Paint> as Record<string, Paint>;

  // ---------- Shapes: each returns triangles, nine numbers apiece ----------
  /** Rounds the corners of a line or an outline, so edges catch the light instead of ending hard. */
  function soften(points: P2[], radius: number, closed = false, steps = 4): P2[] {
    const out: P2[] = [], n = points.length;
    points.forEach((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) { out.push(p); return; }
      const a = points[(i + n - 1) % n], b = points[(i + 1) % n], la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
      const cut = Math.min(radius, la * 0.48, lb * 0.48), turn = Math.abs((a[0] - p[0]) * (b[1] - p[1]) - (a[1] - p[1]) * (b[0] - p[0])) / (la * lb || 1);
      if (cut < 1e-6 || turn < 0.05) { out.push(p); return; }
      const s = [p[0] + (a[0] - p[0]) * cut / la, p[1] + (a[1] - p[1]) * cut / la], e = [p[0] + (b[0] - p[0]) * cut / lb, p[1] + (b[1] - p[1]) * cut / lb];
      for (let k = 0; k <= steps; k++) { const t = k / steps, u = 1 - t; out.push([0, 1].map((c) => u * u * s[c] + 2 * u * t * p[c] + t * t * e[c])); }
    });
    return out;
  }
  /** Joins closed rings of equal length into a skin, with flat ends. */
  function skin(rings: P3[][], caps = [true, true]): number[] {
    const out: number[] = [], n = rings[0].length, tri = (a: P3, b: P3, c: P3) => { out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
    for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = rings[r], b = rings[r + 1]; tri(a[i], a[j], b[j]); tri(a[i], b[j], b[i]); }
    [rings[0], rings[rings.length - 1]].forEach((ring, end) => {
      if (!caps[end]) return;
      const mid = [0, 1, 2].map((c) => ring.reduce((s, p) => s + p[c], 0) / n);
      for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; if (end) tri(mid, a, b); else tri(mid, b, a); }
    });
    return out;
  }
  /** Spins [radius, height] pairs round the vertical axis, from the bottom up. */
  const lathe = (profile: P2[], round = 0, sides = 56): number[] => skin((round ? soften(profile, round) : profile).map(([r, z]) => Array.from({ length: sides }, (_, s) => [Math.max(r, 1e-4) * Math.cos(s / sides * TAU), Math.max(r, 1e-4) * Math.sin(s / sides * TAU), z])));
  /** An upright plate with this outline and rounded top and bottom edges. */
  function slab(outline: P2[], z0: number, z1: number, bevel: number): number[] {
    const n = outline.length, area = outline.reduce((s, p, i) => { const q = outline[(i + 1) % n]; return s + p[0] * q[1] - q[0] * p[1]; }, 0), side = area > 0 ? 1 : -1, b = Math.min(bevel, (z1 - z0) * 0.49);
    const out = outline.map((p, i) => {
      const a = outline[(i + n - 1) % n], c = outline[(i + 1) % n], l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1, l2 = Math.hypot(c[0] - p[0], c[1] - p[1]) || 1;
      const x = ((p[1] - a[1]) / l1 + (c[1] - p[1]) / l2) * side, y = -((p[0] - a[0]) / l1 + (c[0] - p[0]) / l2) * side, l = Math.hypot(x, y) || 1;
      return [x / l, y / l];
    });
    const ring = (inset: number, z: number): P3[] => outline.map((p, i) => [p[0] - out[i][0] * inset, p[1] - out[i][1] * inset, z]);
    const steps = [0, 1, 2, 3].map((k) => k / 3 * Math.PI / 2);
    return skin([...steps.map((a) => ring(b * (1 - Math.sin(a)), z0 + b * (1 - Math.cos(a)))), ...steps.reverse().map((a) => ring(b * (1 - Math.sin(a)), z1 - b * (1 - Math.cos(a))))]);
  }
  const rect = (x0: number, y0: number, x1: number, y1: number, r: number): P2[] => soften([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], r, true, 5);
  const box = (w: number, d: number, z0: number, z1: number, r: number, bevel: number): number[] => slab(rect(-w / 2, -d / 2, w / 2, d / 2, r), z0, z1, bevel);
  const map = (tris: number[], f: (x: number, y: number, z: number) => P3): number[] => { const out: number[] = new Array(tris.length); for (let i = 0; i < tris.length; i += 3) { const p = f(tris[i], tris[i + 1], tris[i + 2]); out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2]; } return out; };
  const shift = (tris: number[], dx: number, dy: number, dz: number) => map(tris, (x, y, z) => [x + dx, y + dy, z + dz]);
  const around = (tris: number[], angle: number) => { const c = Math.cos(angle), s = Math.sin(angle); return map(tris, (x, y, z) => [x * c - y * s, x * s + y * c, z]); };
  /** Up becomes +X (along the lathe bed). */
  const alongX = (tris: number[]) => map(tris, (x, y, z) => [z, y, -x]);
  /** Up becomes -Y (towards the viewer). */
  const toFront = (tris: number[]) => map(tris, (x, y, z) => [x, -z, y]);

  /** Adds a part with smooth normals; corners sharper than the crease angle stay sharp. */
  function add(out: number[], tris: number[], [hex, metal, rough]: Paint, crease = 38): void {
    const n = tris.length / 9, face = new Float64Array(n * 4), limit = Math.cos(crease * Math.PI / 180), corners = new Map<number, number[]>(), color = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    let volume = 0, reach = 0;
    for (const v of tris) reach = Math.max(reach, Math.abs(v));
    // Three 17-bit coordinates fit one exact number.
    const grid = 6e4 / (reach || 1), at = (v: number) => Math.round(v * grid) + 65536, keys = new Float64Array(n * 3);
    for (let t = 0; t < n; t++) {
      const o = t * 9, ax = tris[o], ay = tris[o + 1], az = tris[o + 2], ux = tris[o + 3] - ax, uy = tris[o + 4] - ay, uz = tris[o + 5] - az, vx = tris[o + 6] - ax, vy = tris[o + 7] - ay, vz = tris[o + 8] - az;
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, size = Math.sqrt(x * x + y * y + z * z);
      if (size < 1e-9) continue;
      face[t * 4] = x; face[t * 4 + 1] = y; face[t * 4 + 2] = z; face[t * 4 + 3] = size; volume += ax * x + ay * y + az * z;
      for (let c = 0; c < 3; c++) { const key = keys[t * 3 + c] = (at(tris[o + c * 3]) * 131072 + at(tris[o + c * 3 + 1])) * 131072 + at(tris[o + c * 3 + 2]), list = corners.get(key); if (list) list.push(t); else corners.set(key, [t]); }
    }
    const side = volume < 0 ? -1 : 1;
    for (let t = 0; t < n; t++) {
      const fx = face[t * 4], fy = face[t * 4 + 1], fz = face[t * 4 + 2], fl = face[t * 4 + 3] * limit;
      if (!face[t * 4 + 3]) continue;
      for (const c of side < 0 ? [0, 2, 1] : [0, 1, 2]) {
        let x = 0, y = 0, z = 0;
        for (const q of corners.get(keys[t * 3 + c])!) { const g = q * 4, gx = face[g], gy = face[g + 1], gz = face[g + 2]; if (fx * gx + fy * gy + fz * gz >= fl * face[g + 3]) { x += gx; y += gy; z += gz; } }
        const l = (Math.sqrt(x * x + y * y + z * z) || 1) * side, o = t * 9 + c * 3;
        out.push(tris[o], tris[o + 1], tris[o + 2], x / l, y / l, z / l, color[0], color[1], color[2], metal, rough);
      }
    }
  }

  // ---------- Cutters ----------
  // Distance from the axis over one flute: the cutting edge, its relief, the gullet, and the rake face back up to the edge.
  const FLUTE: P2[] = [[0, 1], [0.1, 0.985], [0.2, 0.93], [0.32, 0.83], [0.45, 0.7], [0.58, 0.6], [0.7, 0.55], [0.8, 0.57], [0.88, 0.66], [0.95, 0.83], [0.995, 0.995]];
  const DRILL: P2[] = [[0, 1], [0.05, 0.975], [0.2, 0.97], [0.4, 0.965], [0.52, 0.95], [0.6, 0.72], [0.7, 0.46], [0.8, 0.38], [0.9, 0.52], [0.96, 0.76], [0.995, 0.995]];
  /** A fluted cutter. `tip` is the underside as [radius, height] from the axis outwards. */
  function cutter(tip: P2[], length: number, flutes: number, section: P2[], helix: number): number[] {
    const R = tip[tip.length - 1][0], rim = tip[tip.length - 1][1], turn = Math.tan(helix * Math.PI / 180) / R, rows: [number, number, number][] = tip.map(([r, z]) => [Math.max(r, R * 0.03), z, 1]);
    const steps = clamp(Math.ceil((length - rim) * turn / 0.16), 10, 90), out = Math.min(R * 1.4, (length - rim) * 0.25);
    for (let i = 1; i <= steps; i++) { const z = rim + (length - rim) * i / steps, left = clamp((length - z) / out, 0, 1); rows.push([R, z, left * left * (3 - 2 * left)]); }
    return skin(rows.map(([r, z, deep]) => Array.from({ length: flutes * section.length }, (_, i) => {
      const [t, rho] = section[i % section.length], a = (Math.floor(i / section.length) + t) / flutes * TAU + Math.max(0, z - rim) * turn, k = r * (1 + (rho - 1) * deep);
      return [k * Math.cos(a), k * Math.sin(a), z];
    })));
  }
  /** Collet nut, holder body and flange. Returns the height of its top. */
  function holder(out: number[], z: number, shank: number, r: number, accent: string): number {
    const slots = 8, ring = (rad: number, h: number, deep: number): P3[] => Array.from({ length: slots * 6 }, (_, i) => { const t = [0, 0.06, 0.1, 0.32, 0.36, 0.7][i % 6], a = (Math.floor(i / 6) + t) / slots * TAU, k = t >= 0.1 && t <= 0.32 ? rad - deep : rad; return [k * Math.cos(a), k * Math.sin(a), z + h]; });
    const w = r * 0.13;
    add(out, lathe([[shank * 0.98, z - r * 0.06], [r * 0.62, z - r * 0.06], [r * 0.66, z + r * 0.3]], 0), PAINT.black);
    add(out, skin([ring(r * 0.72, 0, 0), ring(r * 0.9, r * 0.2, w * 0.7), ring(r, r * 0.34, w), ring(r, r * 1.16, w), ring(r * 0.95, r * 1.24, w * 0.6)]), PAINT.nut);
    add(out, lathe([[0, z + r * 1.22], [r * 0.84, z + r * 1.22], [r * 0.84, z + r * 1.42], [r * 1.02, z + r * 1.5], [r * 1.02, z + r * 1.72]], r * 0.05), PAINT.holder);
    // A ring in the tool's own colour ties the holder to the path and the tool list.
    add(out, lathe([[0, z + r * 1.72], [r * 1.035, z + r * 1.72], [r * 1.035, z + r * 1.86], [0, z + r * 1.86]], r * 0.03), [accent, 0, 0.4]);
    const f = z + r * 2.65, R = r * 1.72;
    add(out, lathe([[0, z + r * 1.86], [r * 1.02, z + r * 1.86], [r * 1.16, z + r * 2.5], [R * 0.92, f - r * 0.02], [R, f + r * 0.08], [R, f + r * 0.36], [R * 0.86, f + r * 0.48], [R * 0.86, f + r * 0.62], [R, f + r * 0.74], [R, f + r * 1.02], [R * 0.96, f + r * 1.1], [0, f + r * 1.1]], r * 0.06, 72), PAINT.holder);
    for (const a of [0, Math.PI]) add(out, around(shift(box(r * 0.34, r * 0.5, f, f + r * 1.11, r * 0.05, r * 0.04), R * 0.93, 0, 0), a), PAINT.black);
    return f + r * 1.1;
  }
  /** Front end of the spindle. It dissolves upwards, so it shows the machine without hiding the work. */
  function spindle(out: number[], z: number, r: number): void {
    add(out, lathe([[0, z], [r * 0.74, z], [r * 0.74, z + r * 0.05], [r * 0.8, z + r * 0.1]], 0, 72), PAINT.shank);
    add(out, lathe([[r * 0.72, z + r * 0.06], [r * 0.96, z + r * 0.06], [r * 1.16, z + r * 0.3], [r * 1.16, z + r * 0.86], [r * 1.12, z + r * 0.9], [r * 1.12, z + r * 0.97], [r * 1.16, z + r * 1.01], [r * 1.16, z + r * 3], [0, z + r * 3]], r * 0.05, 80), PAINT.graphite);
    for (let i = 0; i < 6; i++) add(out, around(shift(lathe([[0, z + r * 0.02], [r * 0.05, z + r * 0.02], [r * 0.05, z + r * 0.12], [0, z + r * 0.12]], r * 0.01, 16), r * 0.88, 0, 0), (i + 0.5) / 6 * TAU), PAINT.screw);
  }
  const profile = (tool: any, count = 12): P2[] => { const all = (globalThis as any).cadStock.profileOf(tool) as Float32Array, R = Math.max(0.05, tool.diameter / 2); return Array.from({ length: count + 1 }, (_, i) => { const k = Math.round(i / count * (all.length - 1)); return [R * k / (all.length - 1), all[k]]; }); };

  /** End mill, drill or V-bit with shank, holder and spindle. `reach` is how deep the program cuts. */
  function rotating(tool: any, radius: number, reach: number): Model {
    const spin: number[] = [], still: number[] = [], R = Math.max(0.05, tool.diameter / 2), type = tool.type, tip = profile(tool), rim = tip[tip.length - 1][1];
    const drill = type === 'drill', edge = rim + clamp(Math.max(R * (drill ? 9 : 4.4), reach * 0.8), R * 1.5, Math.max(radius * 0.7, R * 5)), shank = Math.max(R, Math.min(3, radius * 0.03)), neck = edge + Math.max(0, shank - R) * 1.6;
    const top = Math.max(neck + R * 1.2, reach + radius * 0.05), body = clamp(radius * 0.108, shank * 1.75, shank * 3.2);
    if (type === 'vbit') {
      const h = rim + R * 0.5;
      add(spin, cutter([...tip, [R, h]], h + R * 0.9, 2, FLUTE, 6), PAINT.carbide, 30);
      add(spin, lathe([[0, h + R * 0.88], [R, h + R * 0.88], [R, h + R], [shank, h + R + Math.abs(R - shank) * 0.8], [shank, Math.max(top, h + R * 2.4)]], R * 0.04), PAINT.shank);
    } else {
      add(spin, cutter(tip, edge, drill ? 2 : R < 2 ? 2 : R < 5 ? 3 : 4, drill ? DRILL : FLUTE, drill ? 28 : 36), drill ? PAINT.gold : PAINT.carbide, 30);
      add(spin, lathe([[0, edge - R * 0.02], [R, edge - R * 0.02], [R, edge + R * 0.1], [shank, neck + R * 0.1], [shank, top + body * 0.3]], R * 0.04), PAINT.shank);
    }
    const at = Math.max(top, type === 'vbit' ? rim + R * 2.9 : 0), end = holder(spin, at, shank, body, tool.color || '#35a7ff');
    spindle(still, end, body * 1.9);
    return { still: Float32Array.from(still), spin: Float32Array.from(spin), beam: new Float32Array(0), axis: [0, 0, 1], fade: [end + body * 0.9, end + body * 4.6] };
  }

  // ---------- Print head ----------
  function printHead(radius: number, accent: string): Model {
    const out: number[] = [], k = clamp(radius / 62, 0.36, 2.4);
    add(out, lathe([[0, 0], [0.5, 0], [0.72, 0.22], [2.5, 2.5], [2.5, 3.1]], 0.12), PAINT.brass);
    add(out, slab(soften(Array.from({ length: 6 }, (_, i) => [3.7 * Math.cos(i / 6 * TAU), 3.7 * Math.sin(i / 6 * TAU)]), 0.5, true, 3), 2.9, 5.3, 0.35), PAINT.brass);
    add(out, box(17, 13, 5, 12.4, 2.6, 1.3), PAINT.silicone);
    add(out, lathe([[0, 12], [2.1, 12], [2.1, 17.5], [0, 17.5]], 0), PAINT.shank);
    // Two ducts blow at the fresh line. Each narrows towards the nozzle.
    const oval = (cx: number, cz: number, w: number, h: number, lean: number): P3[] => Array.from({ length: 28 }, (_, i) => { const a = i / 28 * TAU, c = Math.cos(a), s = Math.sin(a), x = Math.sign(c) * Math.abs(c) ** 0.55 * w; return [cx + x * Math.cos(lean), Math.sign(s) * Math.abs(s) ** 0.55 * h, cz + x * Math.sin(lean)]; });
    for (const side of [1, -1]) {
      const duct = map(skin([oval(16.4, 20, 2.9, 9, 0), oval(16.4, 15, 2.9, 8.6, 0), oval(15.6, 10.4, 2.7, 7.6, 0.25), oval(13.2, 6.8, 2.1, 6.2, 0.7), oval(9.8, 4.6, 1.3, 4.6, 1.05)]), (x, y, z) => [x * side, y, z]);
      add(out, duct, PAINT.black, 50);
    }
    add(out, box(40, 31, 16.5, 58, 7, 2.6), PAINT.graphite);
    add(out, box(40.6, 31.6, 27.1, 27.6, 7, 0.2), PAINT.black);
    // Front fan: rim, dark well, blades and hub.
    const fan = (tris: number[]) => shift(toFront(tris), 0, -15.4, 40.4);
    add(out, fan(lathe([[0, -0.4], [11.2, -0.4], [11.2, 0.35], [0, 0.35]], 0)), ['#14171d', 0, 0.7]);
    add(out, fan(lathe([[10.6, 0], [12.4, 0], [12.4, 1.1], [11.9, 1.5], [11, 1.5], [10.6, 1.1], [10.6, 0]], 0.2, 72)), PAINT.nut);
    for (let i = 0; i < 7; i++) add(out, fan(around(map(slab(soften([[3.2, -1.2], [10.2, -3.2], [10.4, 1.4], [3.4, 1.4]], 0.7, true), 0.5, 0.75, 0.1), (x, y, z) => [x, y, z + (y + 1) * 0.16]), i / 7 * TAU)), ['#39404d', 0.1, 0.5]);
    add(out, fan(lathe([[0, 0.3], [4, 0.3], [4, 1.2], [3.5, 1.5], [0, 1.5]], 0.25)), PAINT.graphite);
    add(out, shift(toFront(slab(rect(-7, -0.55, 7, 0.55, 0.5), 0, 0.35, 0.12)), 0, -15.4, 22.6), [accent, 0, 2]);
    for (const x of [-16.4, 16.4]) for (const z of [31, 50]) add(out, shift(toFront(lathe([[0, 0], [1.2, 0], [1.2, 0.4], [0.7, 0.5], [0, 0.3]], 0.1, 20)), x, -15.4, z), PAINT.screw);
    add(out, lathe([[0, 57], [3.4, 57], [3.4, 61], [2, 61.6], [2, 84], [0, 84]], 0.3, 28), PAINT.tube);
    for (let i = 0; i < out.length; i += STRIDE) for (let c = 0; c < 3; c++) out[i + c] *= k;
    return { still: Float32Array.from(out), spin: new Float32Array(0), beam: new Float32Array(0), axis: [0, 0, 1], fade: [25 * k, 56 * k] };
  }

  // ---------- Laser head ----------
  function laserHead(radius: number): Model {
    const out: number[] = [], beam: number[] = [], h = clamp(radius * 0.52, 8, 80), up = (p: P2[]): P2[] => p.map(([r, z]) => [r * h, z * h]);
    add(beam, lathe(up([[0.004, 0], [0.007, 0.08], [0.016, 0.2], [0.03, 0.33]]), 0, 24), ['#ff6a4a', 0, 2]);
    add(out, lathe(up([[0.03, 0.31], [0.042, 0.3], [0.055, 0.31], [0.13, 0.5], [0.13, 0.54], [0, 0.54]]), 0.008 * h), PAINT.copper);
    const teeth = 30, knurl = (r: number, z: number): P3[] => Array.from({ length: teeth * 4 }, (_, i) => { const t = [0, 0.3, 0.5, 0.8][i % 4], a = (Math.floor(i / 4) + t) / teeth * TAU, q = (t === 0.5 || t === 0.8 ? r * 0.955 : r) * h; return [q * Math.cos(a), q * Math.sin(a), z * h]; });
    add(out, skin([knurl(0.138, 0.535), knurl(0.15, 0.55), knurl(0.15, 0.615), knurl(0.138, 0.63)]), PAINT.brass, 25);
    add(out, lathe(up([[0, 0.63], [0.12, 0.63], [0.12, 0.665], [0, 0.665]]), 0), PAINT.ceramic);
    add(out, lathe(up([[0, 0.665], [0.165, 0.665], [0.185, 0.69], [0.185, 0.86], [0.176, 0.868], [0.176, 0.892], [0.185, 0.9], [0.185, 1.3], [0, 1.3]]), 0.008 * h, 72), PAINT.graphite);
    add(out, lathe(up([[0, 0.869], [0.179, 0.869], [0.179, 0.891], [0, 0.891]]), 0, 72), ['#ff5c39', 0, 2]);
    // Gas inlet and window, so the head has a front.
    add(out, shift(alongX(lathe(up([[0, 0.15], [0.04, 0.15], [0.04, 0.215], [0.026, 0.22], [0.026, 0.27], [0.02, 0.28], [0.02, 0.34], [0, 0.34]]), 0.004 * h, 28)), 0, 0, 0.77 * h), PAINT.brass);
    add(out, shift(toFront(lathe(up([[0, 0.17], [0.06, 0.17], [0.06, 0.19], [0.05, 0.196], [0, 0.19]]), 0.003 * h, 32)), 0, 0, 0.775 * h), PAINT.nut);
    add(out, shift(toFront(lathe(up([[0, 0.18], [0.042, 0.18], [0.042, 0.197], [0, 0.199]]), 0, 32)), 0, 0, 0.775 * h), ['#1c3550', 0.2, 0.1]);
    return { still: Float32Array.from(out), spin: new Float32Array(0), beam: Float32Array.from(beam), axis: [0, 0, 1], fade: [0.92 * h, 1.27 * h] };
  }

  // ---------- Turning ----------
  /** A plate in the plane of the bed, `y0` to `y1` away from the viewer. The cutting face is at Y 0, on the axis. */
  const plate = (outline: P2[], y0: number, y1: number, bevel: number) => map(slab(outline, y0, y1, bevel), (x, y, z) => [x, z, y]);
  function turning(tool: any, radius: number): Model {
    const out: number[] = [], s = tool.type === 'bore' ? clamp(radius * 0.075, 2, 8) : clamp(radius * 0.13, 3.5, 13), ring = tool.color || '#35a7ff', dir = (deg: number, l: number): P2 => [l * Math.cos(deg * Math.PI / 180), l * Math.sin(deg * Math.PI / 180)];
    const insert = (flip: number) => {
      const l = s * 1.65, a = dir(104, l), b = dir(50, l), put = (o: P2[]) => o.map(([x, z]) => [x, z * flip]), scale = (f: number): P2[] => { const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; return [[0, 0], b, [a[0] + b[0], a[1] + b[1]], a].map((p) => [c[0] + (p[0] - c[0]) * f, c[1] + (p[1] - c[1]) * f]); };
      add(out, plate(put(soften(scale(1), s * 0.12, true)), 0, s * 0.4, s * 0.03), PAINT.gold);
      add(out, plate(put(soften(scale(0.62), s * 0.1, true)), -s * 0.035, s * 0.1, s * 0.03), PAINT.gold);
      const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 * flip];
      add(out, shift(toFront(lathe([[0, 0], [s * 0.24, 0], [s * 0.24, s * 0.1], [s * 0.17, s * 0.13], [0, s * 0.06]], s * 0.01, 28)), c[0], 0, c[1]), PAINT.screw);
    };
    const post = (z: number, x: number, w: number) => {
      add(out, shift(box(w, s * 2.6, z, z + s * 6, s * 0.3, s * 0.14), x, s * 0.75, 0), PAINT.graphite);
      add(out, shift(box(w * 1.004, s * 2.61, z + s * 0.5, z + s * 0.72, s * 0.3, s * 0.02), x, s * 0.75, 0), [ring, 0, 0.4]);
      for (const k of [-0.28, 0.28]) add(out, shift(toFront(lathe([[0, 0], [s * 0.26, 0], [s * 0.26, s * 0.1], [s * 0.15, s * 0.12], [0, s * 0.04]], s * 0.02, 24)), x + w * k, -s * 0.55, z + s * 1.45), PAINT.screw);
    };
    if (tool.type === 'drill') {
      const m = rotating(tool, radius, 0), turn = (data: Float32Array) => { for (let i = 0; i < data.length; i += STRIDE) for (const o of [0, 3]) { const x = data[i + o]; data[i + o] = data[i + o + 2]; data[i + o + 2] = -x; } return data; };
      return { ...m, still: turn(m.still), spin: turn(m.spin), axis: [1, 0, 0] };
    }
    if (tool.type === 'groove' || tool.type === 'thread') {
      const w = tool.type === 'groove' ? tool.width || 3 : s * 0.7, tipShape: P2[] = tool.type === 'groove' ? [[0, 0], [w, 0], [w * 0.95, s], [w * 0.05, s]] : [[0, 0], [w / 2, w * 0.87], [w / 2, s * 1.1], [-w / 2, s * 1.1], [-w / 2, w * 0.87]], mid = tool.type === 'groove' ? w / 2 : 0;
      add(out, plate(soften(tipShape, Math.min(w, s) * 0.06, true), 0, s * 0.45, s * 0.02), PAINT.gold);
      add(out, plate(rect(mid - w * 0.4, s * 0.8, mid + w * 0.4, s * 3.6, w * 0.06), s * 0.02, s * 0.95, s * 0.03), PAINT.holder);
      add(out, plate(soften([[mid - w * 0.42, s * 3], [mid + Math.max(w * 0.5, s * 0.6), s * 3], [mid + s * 1.5, s * 3.7], [mid + s * 1.5, s * 7], [mid - w * 0.42, s * 7]], s * 0.12, true), -s * 0.2, s * 1.4, s * 0.08), PAINT.holder);
      post(s * 5.2, mid + s * 0.5, s * 4);
    } else if (tool.type === 'bore') {
      const b = s * 0.55;
      insert(-1);
      add(out, shift(alongX(lathe([[0, s * 0.25], [b * 0.9, s * 0.25], [b, s * 0.45], [b, s * 11], [0, s * 11]], s * 0.06)), 0, b * 0.6, -b * 1.35), PAINT.shank);
      add(out, shift(alongX(lathe([[0, s * 8], [b * 2.4, s * 8], [b * 2.4, s * 14], [0, s * 14]], s * 0.16)), 0, b * 0.6, -b * 1.35), PAINT.graphite);
      return { still: Float32Array.from(out), spin: new Float32Array(0), beam: new Float32Array(0), axis: [1, 0, 0], fade: [s * 9.5, s * 13.5] };
    } else {
      insert(1);
      add(out, plate(soften([[-0.3 * s, 1.35 * s], [0.03 * s, 0.42 * s], [0.95 * s, 1.35 * s], [1.3 * s, 1.95 * s], [1.3 * s, 7 * s], [-0.3 * s, 7 * s]], s * 0.1, true), s * 0.4, s * 1.5, s * 0.06), PAINT.holder);
      add(out, plate(soften([[-0.3 * s, 3.05 * s], [0.5 * s, 2.75 * s], [1.3 * s, 2.3 * s], [1.3 * s, 7 * s], [-0.3 * s, 7 * s]], s * 0.1, true), -s * 0.22, s * 0.6, s * 0.07), PAINT.holder);
      // The clamp finger that holds the insert down.
      add(out, plate(soften([[0.12 * s, 2.05 * s], [0.52 * s, 1.95 * s], [0.85 * s, 3.7 * s], [0.15 * s, 3.8 * s]], s * 0.16, true), -s * 0.42, -s * 0.12, s * 0.09), PAINT.nut);
      add(out, shift(toFront(lathe([[0, s * 0.38], [s * 0.2, s * 0.38], [s * 0.2, s * 0.5], [s * 0.12, s * 0.52], [0, s * 0.46]], s * 0.015, 24)), s * 0.48, 0, s * 3.2), PAINT.screw);
      post(s * 5.2, s * 0.5, s * 4);
    }
    return { still: Float32Array.from(out), spin: new Float32Array(0), beam: new Float32Array(0), axis: [0, 0, 1], fade: [s * 5.4, s * 9] };
  }
  /** Three-jaw chuck. X 0 is the end of the bar; the jaws reach `grip` along it. */
  function chuck(bar: number, grip: number): Model {
    const out: number[] = [], R = bar * 1.66, jaw = grip + bar * 0.02;
    add(out, alongX(lathe([[0, -bar * 1.5], [R, -bar * 1.5], [R, -bar * 0.5], [R * 0.985, -bar * 0.46], [R * 0.985, -bar * 0.4], [R, -bar * 0.36], [R, -bar * 0.08], [R * 0.95, -bar * 0.01], [bar * 0.5, -bar * 0.01]], bar * 0.03, 96)), PAINT.graphite);
    add(out, alongX(lathe([[0, -bar * 0.05], [bar * 0.48, -bar * 0.05], [bar * 0.48, 0], [0, 0]], 0)), PAINT.black);
    // The quarter from 90 to 180 degrees is cut open, so no jaw sits there.
    for (const deg of [75, 195, 315]) {
      const place = (tris: number[]) => { const a = deg * Math.PI / 180, c = Math.cos(a), n = Math.sin(a); return map(tris, (x, y, z) => [x, z * c - y * n, z * n + y * c]); };
      const step = (r0: number, r1: number, x1: number, w: number) => place(map(slab(rect(r0, -w / 2, r1, w / 2, bar * 0.05), -bar * 0.04, x1, bar * 0.035), (x, y, z) => [z, y, x]));
      add(out, step(bar * 1.005, bar * 1.25, jaw, bar * 0.36), PAINT.holder);
      add(out, step(bar * 1.2, bar * 1.45, jaw * 0.64, bar * 0.4), PAINT.holder);
      add(out, step(bar * 1.4, bar * 1.6, jaw * 0.32, bar * 0.4), PAINT.nut);
      add(out, place(shift(alongX(lathe([[0, 0], [bar * 0.075, 0], [bar * 0.075, bar * 0.02], [bar * 0.045, bar * 0.025], [0, 0]], 0, 20)), jaw * 0.64, 0, bar * 1.35)), PAINT.screw);
    }
    return { still: Float32Array.from(out), spin: new Float32Array(0), beam: new Float32Array(0), axis: [-1, 0, 0], fade: [bar * 0.12, bar * 1.15] };
  }

  /** The tool that makes this move. `radius` is the size of the job, `reach` the depth of the cuts. */
  function tool(tp: any, id: number, radius: number, reach: number): Model {
    if (tp.machine === 'print') return printHead(radius, '#35a7ff');
    if (tp.machine === 'laser') return laserHead(radius);
    const t = tp.toolTable.find((x: any) => x.id === id) || { type: 'flat', diameter: 6 };
    return tp.machine === 'lathe' ? turning(t, radius) : rotating(t, radius, reach);
  }

  const api = { tool, chuck, slab, rect, add, STRIDE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadTools = api;
})();
