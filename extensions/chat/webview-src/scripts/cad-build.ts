// Fabrication "Build" panel and offline exporters for the 3D viewer:
// parts BOM with dimensions/mass/method tags, binary STL & 3MF export, STEP handoff, and true-scale 1:1 mm SVG flat templates.
// Pure geometry/export functions work directly in Node tests; the build appends this file to cad-viewer.js.
(() => {
  'use strict';

  type FabMethod = 'print' | 'laser' | 'cnc' | 'hardware';
  type SheetId = 'auto' | 'a4' | 'letter' | 'a3';

  interface BuildMaterial {
    id: string;
    label: string;
    density: number;
    kind: 'plastic' | 'metal' | 'sheet';
  }

  interface PartBuildRow {
    key: string;
    name: string;
    count: number;
    parts: number[];
    color: string;
    sizeMm: [number, number, number];
    volumeMm3: number;
    areaMm2: number;
    massGrams: number;
    method: FabMethod;
  }

  const BUILD_MATERIALS: BuildMaterial[] = [
    { id: 'pla', label: 'PLA', density: 1.24, kind: 'plastic' },
    { id: 'petg', label: 'PETG', density: 1.27, kind: 'plastic' },
    { id: 'abs', label: 'ABS', density: 1.04, kind: 'plastic' },
    { id: 'pa12', label: 'PA12 Nylon', density: 1.01, kind: 'plastic' },
    { id: 'plywood', label: 'Plywood', density: 0.65, kind: 'sheet' },
    { id: 'cardboard', label: 'Cardboard', density: 0.70, kind: 'sheet' },
    { id: 'al6061', label: 'Aluminium 6061', density: 2.70, kind: 'metal' },
    { id: 'steel', label: 'Steel', density: 7.85, kind: 'metal' },
    { id: 'inox', label: 'Stainless 304', density: 8.00, kind: 'metal' },
    { id: 'brass', label: 'Brass', density: 8.50, kind: 'metal' },
  ];

  const METHOD_META: Record<FabMethod, { label: string; short: string; next: FabMethod }> = {
    print: { label: '3D Print', short: 'Print', next: 'laser' },
    laser: { label: 'Laser / Cut', short: 'Cut', next: 'cnc' },
    cnc: { label: 'CNC Mill', short: 'CNC', next: 'hardware' },
    hardware: { label: 'Hardware', short: 'HW', next: 'print' },
  };

  const SHEETS: Record<SheetId, { label: string; w: number; h: number }> = {
    auto: { label: 'Auto fit', w: 0, h: 0 },
    a4: { label: 'A4 (210×297)', w: 210, h: 297 },
    letter: { label: 'Letter (216×279)', w: 215.9, h: 279.4 },
    a3: { label: 'A3 (297×420)', w: 297, h: 420 },
  };

  const HARDWARE_RE = /\b(screw|bolt|nut|washer|bearing|dowel|pin|rivet|magnet|spring|o-?ring|fastener|insert|servo|motor|switch|pcb|battery|m[2-9]|m1[0-2])\b/i;
  const STRUCTURAL_RE = /\b(mount|bracket|holder|housing|cover|lid|plate|case|frame|base|enclosure|adapter|clamp|spacer|arm|body|shell|duct|tray)\b/i;

  const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, dm: 100, m: 1000, in: 25.4, ft: 304.8, mil: 0.0254, 'µm': 0.001 };
  const unitToMm = (unit?: string): number => (globalThis as any).cadAnalysis?.unitToMm?.(unit) || UNIT_MM[unit || 'mm'] || 1;
  const formatMass = (g: number): string => (g >= 1000 ? `${(g / 1000).toFixed(2)} kg` : g >= 10 ? `${g.toFixed(1)} g` : `${g.toFixed(2)} g`);
  const fmt = (v: number, d = 1): string => Number(v.toFixed(d)).toLocaleString('en-US', { maximumFractionDigits: d });

  function bodiesOf(scene: any): { ids: Int32Array; names: string[] } {
    if ((globalThis as any).cadAnalysis?.bodiesOf) return (globalThis as any).cadAnalysis.bodiesOf(scene);
    return { ids: scene.triParts, names: (scene.parts || []).map((p: any, i: number) => p?.name || `Part ${i + 1}`) };
  }

  /** Computes per-body axis-aligned bounding boxes (mm), volumes (mm³), and surface areas (mm²). */
  function bodyMetrics(scene: any) {
    const k = unitToMm(scene.unit);
    const { ids, names } = bodiesOf(scene);
    const pos: Float32Array = scene.positions;
    const count = names.length;
    const lo = Array.from({ length: count }, () => [Infinity, Infinity, Infinity]);
    const hi = Array.from({ length: count }, () => [-Infinity, -Infinity, -Infinity]);
    const vol = new Float64Array(count);
    const area = new Float64Array(count);
    const C = scene.bounds?.center || [0, 0, 0];
    const cx0 = C[0], cy0 = C[1], cz0 = C[2];
    for (let t = 0; t < ids.length; t++) {
      const b = ids[t];
      if (b < 0 || b >= count) continue;
      const o = t * 9;
      const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
      const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
      const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
      const bLo = lo[b], bHi = hi[b];
      if (ax < bLo[0]) bLo[0] = ax; if (bx < bLo[0]) bLo[0] = bx; if (cx < bLo[0]) bLo[0] = cx;
      if (ay < bLo[1]) bLo[1] = ay; if (by < bLo[1]) bLo[1] = by; if (cy < bLo[1]) bLo[1] = cy;
      if (az < bLo[2]) bLo[2] = az; if (bz < bLo[2]) bLo[2] = bz; if (cz < bLo[2]) bLo[2] = cz;
      if (ax > bHi[0]) bHi[0] = ax; if (bx > bHi[0]) bHi[0] = bx; if (cx > bHi[0]) bHi[0] = cx;
      if (ay > bHi[1]) bHi[1] = ay; if (by > bHi[1]) bHi[1] = by; if (cy > bHi[1]) bHi[1] = cy;
      if (az > bHi[2]) bHi[2] = az; if (bz > bHi[2]) bHi[2] = bz; if (cz > bHi[2]) bHi[2] = cz;
      const rax = ax - cx0, ray = ay - cy0, raz = az - cz0;
      const rbx = bx - cx0, rby = by - cy0, rbz = bz - cz0;
      const rcx = cx - cx0, rcy = cy - cy0, rcz = cz - cz0;
      vol[b] += (rax * (rby * rcz - rbz * rcy) + ray * (rbz * rcx - rbx * rcz) + raz * (rbx * rcy - rby * rcx)) / 6;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const wx = cx - ax, wy = cy - ay, wz = cz - az;
      const crx = uy * wz - uz * wy, cry = uz * wx - ux * wz, crz = ux * wy - uy * wx;
      area[b] += Math.sqrt(crx * crx + cry * cry + crz * crz) * 0.5;
    }
    return names.map((name, i) => {
      const valid = Number.isFinite(lo[i][0]);
      const sizeMm: [number, number, number] = valid
        ? [(hi[i][0] - lo[i][0]) * k, (hi[i][1] - lo[i][1]) * k, (hi[i][2] - lo[i][2]) * k]
        : [0, 0, 0];
      return {
        part: i,
        name,
        color: scene.parts?.[i]?.color || '#9aa4b2',
        min: lo[i],
        max: hi[i],
        sizeMm,
        volumeMm3: Math.abs(vol[i]) * k * k * k,
        areaMm2: area[i] * k * k,
      };
    });
  }

  function classifyFabrication(name: string, sizeMm: [number, number, number], material: BuildMaterial): FabMethod {
    if (HARDWARE_RE.test(name) && !STRUCTURAL_RE.test(name)) return 'hardware';
    const sorted = [...sizeMm].sort((a, b) => a - b);
    const [thin, mid, longest] = sorted;
    const isFlatSheet = thin > 0.05 && thin <= 8.5 && mid / thin >= 3.2 && longest / thin >= 4.2;
    if (material.kind === 'sheet' || isFlatSheet) return 'laser';
    if (material.kind === 'metal') return 'cnc';
    return 'print';
  }

  /** Builds a grouped fabrication BOM with dimensions, volume, mass, and per-row fabrication method. */
  function buildBom(
    scene: any,
    opts: { materialId?: string; hidden?: Set<number> | null; overrides?: Record<string, FabMethod> } = {},
  ): { material: BuildMaterial; rows: PartBuildRow[]; totalVolumeMm3: number; totalAreaMm2: number; totalMassGrams: number } {
    const material = BUILD_MATERIALS.find((m) => m.id === opts.materialId) || BUILD_MATERIALS[0];
    const hidden = scene.faceRegions ? null : opts.hidden || null;
    const metrics = bodyMetrics(scene);
    const grouped = new Map<string, PartBuildRow & { onlyName: string }>();
    for (const m of metrics) {
      if (hidden?.has(m.part)) continue;
      if (m.volumeMm3 <= 0 && m.areaMm2 <= 0) continue;
      const base = String(m.name).replace(/(?:[\s_.:-]*(?:\(\d+\)|#\d+|\d{1,3}))$/, '').trim() || m.name;
      const key = `${base}|${m.volumeMm3 > 0 ? Math.round(Math.log(m.volumeMm3) * 1000) : Math.round(m.areaMm2)}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count += 1;
        existing.parts.push(m.part);
      } else {
        const autoMethod = classifyFabrication(base, m.sizeMm, material);
        grouped.set(key, {
          key,
          name: base,
          onlyName: m.name,
          count: 1,
          parts: [m.part],
          color: m.color,
          sizeMm: m.sizeMm,
          volumeMm3: m.volumeMm3,
          areaMm2: m.areaMm2,
          massGrams: (m.volumeMm3 / 1000) * material.density,
          method: opts.overrides?.[key] || autoMethod,
        });
      }
    }
    const rows: PartBuildRow[] = [...grouped.values()]
      .map(({ onlyName, ...row }) => ({ ...row, name: row.count === 1 ? onlyName : row.name }))
      .sort((a, b) => b.massGrams * b.count - a.massGrams * a.count);
    let totalVolumeMm3 = 0, totalAreaMm2 = 0, totalMassGrams = 0;
    for (const r of rows) {
      totalVolumeMm3 += r.volumeMm3 * r.count;
      totalAreaMm2 += r.areaMm2 * r.count;
      totalMassGrams += r.massGrams * r.count;
    }
    return { material, rows, totalVolumeMm3, totalAreaMm2, totalMassGrams };
  }

  /** Estimates FDM 3D-print filament and duration for printed BOM rows. */
  function estimatePrint(rows: PartBuildRow[], density: number, infillPct = 20) {
    const printed = rows.filter((r) => r.method === 'print');
    if (!printed.length) return null;
    const infill = Math.max(0, Math.min(100, infillPct)) / 100;
    let effectiveVolMm3 = 0;
    for (const r of printed) {
      // Approximate 2 perimeters + top/bottom skin (~1.0 mm shell) plus sparse interior infill.
      const shellMm3 = Math.min(r.volumeMm3, r.areaMm2 * 1.0);
      const coreMm3 = Math.max(0, r.volumeMm3 - shellMm3);
      effectiveVolMm3 += (shellMm3 + coreMm3 * infill) * r.count;
    }
    const grams = (effectiveVolMm3 / 1000) * density;
    // 1.75 mm filament cross-sectional area = pi * 0.875^2 ≈ 2.4053 mm²
    const filamentMeters = (effectiveVolMm3 / 2.4053) / 1000;
    // Typical ~9 cm³/hour volumetric average including travels & walls
    const minutes = Math.max(1, Math.round((effectiveVolMm3 / 1000) / 9 * 60));
    const hours = Math.floor(minutes / 60);
    const remMin = minutes % 60;
    return {
      partCount: printed.reduce((n, r) => n + r.count, 0),
      grams,
      filamentMeters,
      minutes,
      timeLabel: hours > 0 ? `${hours}h ${remMin}m` : `${remMin}m`,
    };
  }

  // ---------- Binary STL exporter ----------
  function visibleTriangles(scene: any, hidden: Set<number> | null): number[] {
    const n = scene.triParts?.length || 0;
    const skip = !scene.faceRegions && hidden && hidden.size > 0 ? hidden : null;
    const list: number[] = [];
    for (let t = 0; t < n; t++) {
      if (skip && skip.has(scene.triParts[t])) continue;
      list.push(t);
    }
    if (!list.length && n > 0) {
      for (let t = 0; t < n; t++) list.push(t);
    }
    return list;
  }

  /** Serializes the visible triangles of `scene` into a spec-compliant binary STL (in millimeters). */
  function exportStl(scene: any, opts: { hidden?: Set<number> | null; name?: string } = {}): Uint8Array {
    const tris = visibleTriangles(scene, opts.hidden || null);
    const k = unitToMm(scene.unit);
    const pos: Float32Array = scene.positions;
    const buf = new ArrayBuffer(84 + tris.length * 50);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    const header = `Clanker Controller STL (mm) ${String(opts.name || '').slice(0, 48)}`;
    for (let i = 0; i < Math.min(80, header.length); i++) bytes[i] = header.charCodeAt(i) & 0x7f;
    view.setUint32(80, tris.length, true);
    let off = 84;
    for (let i = 0; i < tris.length; i++) {
      const o = tris[i] * 9;
      const ax = pos[o] * k, ay = pos[o + 1] * k, az = pos[o + 2] * k;
      const bx = pos[o + 3] * k, by = pos[o + 4] * k, bz = pos[o + 5] * k;
      const cx = pos[o + 6] * k, cy = pos[o + 7] * k, cz = pos[o + 8] * k;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const wx = cx - ax, wy = cy - ay, wz = cz - az;
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
      nx *= inv; ny *= inv; nz *= inv;
      view.setFloat32(off, nx, true); view.setFloat32(off + 4, ny, true); view.setFloat32(off + 8, nz, true);
      view.setFloat32(off + 12, ax, true); view.setFloat32(off + 16, ay, true); view.setFloat32(off + 20, az, true);
      view.setFloat32(off + 24, bx, true); view.setFloat32(off + 28, by, true); view.setFloat32(off + 32, bz, true);
      view.setFloat32(off + 36, cx, true); view.setFloat32(off + 40, cy, true); view.setFloat32(off + 44, cz, true);
      view.setUint16(off + 48, 0, true);
      off += 50;
    }
    return bytes;
  }

  // ---------- Minimal STORE ZIP + 3MF exporter ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(data: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildZipStore(entries: { name: string; data: Uint8Array }[]): Uint8Array {
    const enc = new TextEncoder();
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const entry of entries) {
      const nameBytes = enc.encode(entry.name);
      const data = entry.data;
      const crc = crc32(data);
      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true); // STORE
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      locals.push(lh, data);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);

      offset += lh.length + data.length;
    }
    const cdSize = centrals.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    const total = offset + cdSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const part of [...locals, ...centrals, eocd]) {
      out.set(part, pos);
      pos += part.length;
    }
    return out;
  }

  const xmlEsc = (s: string) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const normHex = (hex?: string) => (/^#[0-9a-f]{6}$/i.test(hex || '') ? hex!.toUpperCase() : '#B8C0CC');

  /** Serializes visible bodies into a spec-compliant multi-part 3MF package (millimeters, names, colors). */
  function export3mf(scene: any, opts: { hidden?: Set<number> | null; name?: string } = {}): Uint8Array {
    const k = unitToMm(scene.unit);
    const { ids, names } = bodiesOf(scene);
    const tris = visibleTriangles(scene, opts.hidden || null);
    const pos: Float32Array = scene.positions;
    const byBody = new Map<number, number[]>();
    for (const t of tris) {
      const b = ids[t];
      let arr = byBody.get(b);
      if (!arr) { arr = []; byBody.set(b, arr); }
      arr.push(t);
    }

    const bodyEntries = [...byBody.entries()];
    const matLines: string[] = [];
    const objBlocks: string[] = [];
    const buildItems: string[] = [];

    const fmtCoord = (v: number) => Number((v * k).toFixed(4));
    bodyEntries.forEach(([bodyIdx, bodyTris], idx) => {
      const objId = idx + 2;
      const partName = names[bodyIdx] || `Part ${bodyIdx + 1}`;
      const color = normHex(scene.parts?.[bodyIdx]?.color);
      matLines.push(`        <base name="${xmlEsc(partName)}" displaycolor="${color}FF"/>`);

      // Weld vertices per body at 0.0001 mm precision so 3MF files stay compact and manifold for slicers.
      const vMap = new Map<string, number>();
      const verts: string[] = [];
      const triXml: string[] = [];
      const addV = (x: number, y: number, z: number): number => {
        const fx = fmtCoord(x), fy = fmtCoord(y), fz = fmtCoord(z);
        const key = `${fx},${fy},${fz}`;
        const hit = vMap.get(key);
        if (hit !== undefined) return hit;
        const id = verts.length;
        vMap.set(key, id);
        verts.push(`          <vertex x="${fx}" y="${fy}" z="${fz}"/>`);
        return id;
      };
      for (const t of bodyTris) {
        const o = t * 9;
        const v1 = addV(pos[o], pos[o + 1], pos[o + 2]);
        const v2 = addV(pos[o + 3], pos[o + 4], pos[o + 5]);
        const v3 = addV(pos[o + 6], pos[o + 7], pos[o + 8]);
        if (v1 !== v2 && v2 !== v3 && v3 !== v1) {
          triXml.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`);
        }
      }
      objBlocks.push(
        `    <object id="${objId}" name="${xmlEsc(partName)}" type="model" pid="1" pindex="${idx}">\n`
        + `      <mesh>\n`
        + `        <vertices>\n${verts.join('\n')}\n        </vertices>\n`
        + `        <triangles>\n${triXml.join('\n')}\n        </triangles>\n`
        + `      </mesh>\n`
        + `    </object>`,
      );
      buildItems.push(`    <item objectid="${objId}"/>`);
    });

    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>\n`
      + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n`
      + `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n`
      + `  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n`
      + `</Types>\n`;
    const rels = `<?xml version="1.0" encoding="UTF-8"?>\n`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n`
      + `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n`
      + `</Relationships>\n`;
    const modelXml = `<?xml version="1.0" encoding="UTF-8"?>\n`
      + `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n`
      + `  <metadata name="Application">Clanker Controller</metadata>\n`
      + `  <metadata name="Title">${xmlEsc(opts.name || 'Model')}</metadata>\n`
      + `  <resources>\n`
      + `    <basematerials id="1">\n${matLines.join('\n')}\n    </basematerials>\n`
      + `${objBlocks.join('\n')}\n`
      + `  </resources>\n`
      + `  <build>\n${buildItems.join('\n')}\n  </build>\n`
      + `</model>\n`;

    const enc = new TextEncoder();
    return buildZipStore([
      { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: '3D/3dmodel.model', data: enc.encode(modelXml) },
    ]);
  }

  // ---------- 1:1 True-Scale Flat Template SVG generator ----------
  interface TemplatePart {
    bodyIdx: number;
    name: string;
    widthMm: number;
    heightMm: number;
    thicknessMm: number;
    segments: Float32Array; // [x0, y0, x1, y1, ...] in local mm with min=(0,0)
    x: number;
    y: number;
  }

  /** Projects each visible body onto its flattest plane and extracts silhouette + feature outlines in mm. */
  function extractFlatTemplates(
    scene: any,
    opts: { hidden?: Set<number> | null; sheet?: SheetId; upAxis?: string; maxParts?: number } = {},
  ): { parts: TemplatePart[]; widthMm: number; heightMm: number; sheet: SheetId; overflow: boolean } {
    const k = unitToMm(scene.unit);
    const { ids, names } = bodiesOf(scene);
    const pos: Float32Array = scene.positions;
    const metrics = bodyMetrics(scene);
    const tris = visibleTriangles(scene, opts.hidden || null);
    const byBody = new Map<number, number[]>();
    for (const t of tris) {
      const b = ids[t];
      let arr = byBody.get(b);
      if (!arr) { arr = []; byBody.set(b, arr); }
      arr.push(t);
    }

    const upIdx = Math.max(0, 'xyz'.indexOf(opts.upAxis || 'z'));
    const rawParts: TemplatePart[] = [];
    const maxParts = opts.maxParts || 48;

    for (const [bodyIdx, bodyTris] of [...byBody.entries()].slice(0, maxParts)) {
      const m = metrics[bodyIdx];
      if (!m) continue;
      // Pick the thinnest axis so flat plates/panels lay flat; tie-break toward upAxis.
      const dims = m.sizeMm;
      let projAxis = upIdx;
      for (let a = 0; a < 3; a++) {
        if (dims[a] < dims[projAxis] * 0.92) projAxis = a;
      }
      const uAxis = (projAxis + 1) % 3;
      const vAxis = (projAxis + 2) % 3;
      const widthMm = Math.max(0.5, dims[uAxis]);
      const heightMm = Math.max(0.5, dims[vAxis]);
      const thicknessMm = dims[projAxis];
      const uMin = m.min[uAxis] * k;
      const vMin = m.min[vAxis] * k;

      // Build edge adjacency across triangles to keep boundary, silhouette, and sharp feature edges.
      const q = 100; // 0.01 mm welding grid
      const vKey = (x: number, y: number, z: number) => `${Math.round(x * q)},${Math.round(y * q)},${Math.round(z * q)}`;
      const edges = new Map<string, {
        ax: number; ay: number; bx: number; by: number;
        n1: [number, number, number]; n2?: [number, number, number]; count: number;
      }>();

      for (let i = 0; i < bodyTris.length; i++) {
        const o = bodyTris[i] * 9;
        const p = [
          [pos[o] * k, pos[o + 1] * k, pos[o + 2] * k],
          [pos[o + 3] * k, pos[o + 4] * k, pos[o + 5] * k],
          [pos[o + 6] * k, pos[o + 7] * k, pos[o + 8] * k],
        ];
        const ux = p[1][0] - p[0][0], uy = p[1][1] - p[0][1], uz = p[1][2] - p[0][2];
        const wx = p[2][0] - p[0][0], wy = p[2][1] - p[0][1], wz = p[2][2] - p[0][2];
        let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
        const norm: [number, number, number] = [nx * inv, ny * inv, nz * inv];
        const keys = [vKey(p[0][0], p[0][1], p[0][2]), vKey(p[1][0], p[1][1], p[1][2]), vKey(p[2][0], p[2][1], p[2][2])];

        for (let e = 0; e < 3; e++) {
          const i0 = e, i1 = (e + 1) % 3;
          const k0 = keys[i0], k1 = keys[i1];
          if (k0 === k1) continue;
          const ek = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
          const prev = edges.get(ek);
          if (!prev) {
            edges.set(ek, {
              ax: p[i0][uAxis] - uMin, ay: p[i0][vAxis] - vMin,
              bx: p[i1][uAxis] - uMin, by: p[i1][vAxis] - vMin,
              n1: norm, count: 1,
            });
          } else {
            prev.count += 1;
            if (!prev.n2) prev.n2 = norm;
          }
        }
      }

      // Filter to silhouette (normal flips across projAxis), boundary (count===1), or sharp crease (>32°).
      const segs: number[] = [];
      const seen2D = new Set<string>();
      const cosCrease = Math.cos(32 * Math.PI / 180);
      for (const e of edges.values()) {
        const len2 = Math.hypot(e.bx - e.ax, e.by - e.ay);
        if (len2 < 0.08) continue;
        let keep = e.count === 1;
        if (!keep && e.n2) {
          const dot = e.n1[0] * e.n2[0] + e.n1[1] * e.n2[1] + e.n1[2] * e.n2[2];
          const s1 = e.n1[projAxis], s2 = e.n2[projAxis];
          const sil = (s1 > 0.02 && s2 < -0.02) || (s1 < -0.02 && s2 > 0.02);
          keep = sil || dot < cosCrease;
        }
        if (!keep) continue;
        const x0 = Math.round(e.ax * 20), y0 = Math.round(e.ay * 20);
        const x1 = Math.round(e.bx * 20), y1 = Math.round(e.by * 20);
        const k2d = x0 < x1 || (x0 === x1 && y0 <= y1) ? `${x0},${y0}:${x1},${y1}` : `${x1},${y1}:${x0},${y0}`;
        if (seen2D.has(k2d)) continue;
        seen2D.add(k2d);
        segs.push(e.ax, e.ay, e.bx, e.by);
        if (segs.length >= 24000) break; // keep SVG crisp and lightweight on dense organic scans
      }

      rawParts.push({
        bodyIdx,
        name: names[bodyIdx] || `Part ${bodyIdx + 1}`,
        widthMm,
        heightMm,
        thicknessMm,
        segments: Float32Array.from(segs),
        x: 0,
        y: 0,
      });
    }

    // Shelf-pack parts tallest-first with 8 mm gap, 10 mm sheet margins, and 18 mm header/scale footer.
    rawParts.sort((a, b) => b.heightMm - a.heightMm || b.widthMm - a.widthMm);
    const sheet: SheetId = opts.sheet || 'auto';
    const margin = 10, gap = 8, headerH = 14, footerH = 14;
    const maxPartW = rawParts.reduce((m, p) => Math.max(m, p.widthMm), 20);
    const totalArea = rawParts.reduce((s, p) => s + (p.widthMm + gap) * (p.heightMm + gap + 6), 0);
    const targetInnerW = sheet === 'auto'
      ? Math.max(maxPartW, Math.min(480, Math.sqrt(totalArea * 2.5)))
      : Math.max(20, SHEETS[sheet].w - margin * 2);

    let cx = margin, cy = margin + headerH, shelfH = 0, usedW = margin * 2;
    for (const p of rawParts) {
      const labelPad = 5.5;
      if (cx > margin && cx + p.widthMm > margin + targetInnerW) {
        cx = margin;
        cy += shelfH + gap;
        shelfH = 0;
      }
      p.x = cx;
      p.y = cy;
      cx += p.widthMm + gap;
      if (cx - gap + margin > usedW) usedW = cx - gap + margin;
      if (p.heightMm + labelPad > shelfH) shelfH = p.heightMm + labelPad;
    }
    const usedH = cy + shelfH + footerH + margin;
    const widthMm = sheet === 'auto' ? Math.max(80, Math.ceil(usedW)) : SHEETS[sheet].w;
    const heightMm = sheet === 'auto' ? Math.max(60, Math.ceil(usedH)) : Math.max(SHEETS[sheet].h, Math.ceil(usedH));
    const overflow = sheet !== 'auto' && (usedW > SHEETS[sheet].w + 0.1 || usedH > SHEETS[sheet].h + 0.1);
    return { parts: rawParts, widthMm, heightMm, sheet, overflow };
  }

  /** Renders a true-scale 1:1 mm SVG template document (width/height in mm + 50 mm scale check bar). */
  function exportFlatTemplateSvg(
    scene: any,
    opts: { hidden?: Set<number> | null; sheet?: SheetId; upAxis?: string; name?: string } = {},
  ): { svg: string; widthMm: number; heightMm: number; partCount: number; overflow: boolean } {
    const layout = extractFlatTemplates(scene, opts);
    const w = Number(layout.widthMm.toFixed(2));
    const h = Number(layout.heightMm.toFixed(2));
    const title = xmlEsc(opts.name || '1:1 Flat Template');
    const barMm = w >= 90 ? 50 : 20;
    const partSvg: string[] = [];

    for (const p of layout.parts) {
      const s = p.segments;
      const dParts: string[] = [];
      for (let i = 0; i < s.length; i += 4) {
        dParts.push(`M${(p.x + s[i]).toFixed(2)},${(p.y + s[i + 1]).toFixed(2)}L${(p.x + s[i + 2]).toFixed(2)},${(p.y + s[i + 3]).toFixed(2)}`);
      }
      const dims = `${fmt(p.widthMm, 1)}×${fmt(p.heightMm, 1)}×${fmt(p.thicknessMm, 1)} mm`;
      partSvg.push(
        `  <g class="part" data-part="${xmlEsc(p.name)}">\n`
        + `    <rect x="${p.x.toFixed(2)}" y="${p.y.toFixed(2)}" width="${p.widthMm.toFixed(2)}" height="${p.heightMm.toFixed(2)}" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.18" stroke-dasharray="1.5 1.2"/>\n`
        + `    <path d="${dParts.join(' ')}" fill="none" stroke="#0f172a" stroke-width="0.28" stroke-linecap="round" stroke-linejoin="round"/>\n`
        + `    <text x="${p.x.toFixed(2)}" y="${(p.y + p.heightMm + 3.8).toFixed(2)}" font-size="3.0" font-family="system-ui, sans-serif" fill="#334155">${xmlEsc(p.name)} · ${xmlEsc(dims)}</text>\n`
        + `  </g>`,
      );
    }

    const barY = h - 8;
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n`
      + `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">\n`
      + `  <title>${title} — 1:1 Flat Template</title>\n`
      + `  <rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff"/>\n`
      + `  <rect x="4" y="4" width="${(w - 8).toFixed(2)}" height="${(h - 8).toFixed(2)}" fill="none" stroke="#e2e8f0" stroke-width="0.2"/>\n`
      + `  <text x="10" y="13.5" font-size="4.2" font-weight="600" font-family="system-ui, sans-serif" fill="#0f172a">${title} · 1:1 True Scale (mm)</text>\n`
      + `  <text x="${(w - 10).toFixed(2)}" y="13.5" text-anchor="end" font-size="3.0" font-family="ui-monospace, monospace" fill="#64748b">${layout.parts.length} part${layout.parts.length === 1 ? '' : 's'} · Print at 100% (no fit-to-page)</text>\n`
      + `${partSvg.join('\n')}\n`
      + `  <g class="scale-check">\n`
      + `    <line x1="10" y1="${barY.toFixed(2)}" x2="${(10 + barMm).toFixed(2)}" y2="${barY.toFixed(2)}" stroke="#0f172a" stroke-width="0.45"/>\n`
      + `    <line x1="10" y1="${(barY - 2).toFixed(2)}" x2="10" y2="${(barY + 2).toFixed(2)}" stroke="#0f172a" stroke-width="0.45"/>\n`
      + `    <line x1="${(10 + barMm).toFixed(2)}" y1="${(barY - 2).toFixed(2)}" x2="${(10 + barMm).toFixed(2)}" y2="${(barY + 2).toFixed(2)}" stroke="#0f172a" stroke-width="0.45"/>\n`
      + `    <text x="${(10 + barMm + 3).toFixed(2)}" y="${(barY + 1.1).toFixed(2)}" font-size="3.0" font-family="ui-monospace, monospace" fill="#0f172a">${barMm} mm scale check</text>\n`
      + `  </g>\n`
      + `</svg>\n`;

    return { svg, widthMm: w, heightMm: h, partCount: layout.parts.length, overflow: layout.overflow };
  }

  // ---------- Build Drawer Controller ----------
  function create(host: {
    state: Record<string, any>;
    scene: () => any;
    name: string;
    filePath: string;
    drawer: HTMLElement;
    el: (tag: string, cls?: string, text?: string) => any;
    head: (label: string) => HTMLElement;
    pill: (label: string, title: string, onClick: () => void) => HTMLButtonElement;
    ui: { section: (label: string) => void; hint: (text: string) => void; kv: (label: string, value: string, tone?: string) => HTMLElement; choices: any };
    rebuild: () => void;
    selectParts: (parts: number[]) => void;
    slicers: () => ((id: string) => Promise<any> | void) | null;
  }) {
    const { state, drawer, el, pill, ui, rebuild } = host;
    const methodOverrides: Record<string, FabMethod> = {};
    let infillPct = 20;
    let sheet: SheetId = 'auto';
    let statusMsg = '';
    let revealLast: (() => void) | null = null;
    let busy = false;

    const baseName = () => host.name.replace(/\.[^.]+$/, '') || 'model';
    const isStepSource = () => /\.(step|stp)$/i.test(host.filePath || '');

    async function saveFile(format: 'stl' | '3mf' | 'step' | 'svg', buildBytes: () => Uint8Array | null, copySource = false) {
      const M = (globalThis as any).cadMotion;
      if (!M?.openSink) { statusMsg = 'Export helper unavailable.'; rebuild(); return; }
      busy = true; statusMsg = `Exporting ${format.toUpperCase()}…`; revealLast = null; rebuild();
      try {
        const suffix = format === 'svg' ? ' 1to1-template' : '';
        const sink = await M.openSink({
          name: `${baseName()}${suffix}`,
          format,
          frames: 1,
          path: host.filePath,
          ...(copySource ? { copySource: true } : {}),
        });
        if (!sink) { statusMsg = ''; return; }
        if (!copySource) {
          const data = buildBytes();
          if (!data?.byteLength) { sink.cancel(); statusMsg = 'Nothing visible to export.'; return; }
          await sink.frame(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
        }
        const done = await sink.end();
        statusMsg = `Saved ${done.name}`;
        revealLast = typeof sink.reveal === 'function' ? sink.reveal : null;
      } catch (err) {
        statusMsg = (err as Error)?.message || `Could not export ${format.toUpperCase()}.`;
      } finally {
        busy = false;
        if (state.panel === 'build') rebuild();
      }
    }

    function build() {
      const scene = host.scene();
      if (!scene?.triParts?.length) return;
      drawer.append(host.head('Build & Export'));

      // Material + infill row
      const matRow = el('div', 'cad-drawer-row');
      matRow.append(el('span', 'cad-drawer-label', 'Material'));
      const sel = document.createElement('select');
      sel.className = 'cad-drawer-select cad-build-select';
      sel.dataset.buildControl = 'material';
      sel.setAttribute('aria-label', 'Fabrication material');
      const currentMat = BUILD_MATERIALS.some((m) => m.id === state.material) ? state.material : 'pla';
      state.material = currentMat;
      for (const m of BUILD_MATERIALS) sel.add(new Option(m.label, m.id, false, m.id === currentMat));
      sel.addEventListener('change', () => { state.material = sel.value; rebuild(); });
      matRow.append(sel);
      drawer.append(matRow);

      const bom = buildBom(scene, { materialId: currentMat, hidden: state.hiddenParts, overrides: methodOverrides });
      const printEst = estimatePrint(bom.rows, bom.material.density, infillPct);

      // Summary metrics
      const kvList = el('div', 'cad-kv-list');
      kvList.append(
        ui.kv('Parts', `${bom.rows.reduce((n, r) => n + r.count, 0)} (${bom.rows.length} unique)`),
        ui.kv('Solid mass', `${formatMass(bom.totalMassGrams)} · ${fmt(bom.totalVolumeMm3 / 1000, 1)} cm³`),
      );
      if (printEst) {
        kvList.append(
          ui.kv('Print est.', `${formatMass(printEst.grams)} · ${fmt(printEst.filamentMeters, 1)} m · ~${printEst.timeLabel}`),
        );
      }
      drawer.append(kvList);

      if (printEst) {
        ui.choices(
          [['15', '15%'], ['20', '20%'], ['40', '40%'], ['100', '100%']],
          String(infillPct),
          (id: string) => { infillPct = Number(id); rebuild(); },
          'Infill',
          4,
        );
      }

      // Parts BOM with dimensions + clickable fabrication method badges
      ui.section(`Parts BOM · click badge to switch method`);
      const list = el('div', 'cad-bom cad-build-bom');
      for (const r of bom.rows.slice(0, 60)) {
        const rowEl = el('div', 'cad-build-row');
        const btn = el('button', 'cad-bom-row');
        btn.type = 'button';
        btn.title = `Select ${r.name} (${fmt(r.sizeMm[0])} × ${fmt(r.sizeMm[1])} × ${fmt(r.sizeMm[2])} mm)`;
        const pressed = r.parts.length > 0 && r.parts.every((p) => state.selectedParts?.has(p));
        btn.setAttribute('aria-pressed', String(pressed));
        const dot = el('i', 'cad-build-dot');
        dot.style.background = r.color;
        const nameWrap = el('div', 'cad-build-part');
        nameWrap.append(
          el('span', 'cad-build-name', r.count > 1 ? `${r.name} ×${r.count}` : r.name),
          el('small', 'cad-build-dims', `${fmt(r.sizeMm[0], 0)}×${fmt(r.sizeMm[1], 0)}×${fmt(r.sizeMm[2], 0)} mm · ${formatMass(r.massGrams * r.count)}`),
        );
        btn.append(dot, nameWrap);
        btn.addEventListener('click', (e) => { e.stopPropagation(); host.selectParts(r.parts); rebuild(); });

        const meta = METHOD_META[r.method];
        const tag = el('button', `cad-build-tag is-${r.method}`, meta.short);
        tag.type = 'button';
        tag.title = `${meta.label} — click to cycle fabrication method`;
        tag.dataset.buildMethod = r.method;
        tag.addEventListener('click', (e) => {
          e.stopPropagation();
          methodOverrides[r.key] = meta.next;
          rebuild();
        });
        rowEl.append(btn, tag);
        list.append(rowEl);
      }
      drawer.append(list);

      // CAD & Print Exports (3MF / STL / STEP)
      ui.section('Export 3D');
      const expRow = el('div', 'cad-drawer-pills is-3');
      const b3mf = pill('3MF', 'Export multi-part 3MF with colors & mm units', () => {
        void saveFile('3mf', () => export3mf(scene, { hidden: state.hiddenParts, name: baseName() }));
      });
      b3mf.dataset.buildExport = '3mf';
      b3mf.disabled = busy;
      const bStl = pill('STL', 'Export binary STL mesh (mm)', () => {
        void saveFile('stl', () => exportStl(scene, { hidden: state.hiddenParts, name: baseName() }));
      });
      bStl.dataset.buildExport = 'stl';
      bStl.disabled = busy;
      const hasStep = isStepSource();
      const bStep = pill('STEP', hasStep ? 'Save a copy of the exact STEP B-Rep source' : 'STEP export requires a STEP source file', () => {
        if (hasStep) void saveFile('step', () => null, true);
      });
      bStep.dataset.buildExport = 'step';
      bStep.disabled = busy || !hasStep;
      expRow.append(b3mf, bStl, bStep);
      drawer.append(expRow);

      // 1:1 Flat Templates (SVG)
      ui.section('1:1 Flat templates');
      const tplTop = el('div', 'cad-build-tpl-bar');
      const sheetSel = document.createElement('select');
      sheetSel.className = 'cad-drawer-select cad-build-sheet-sel';
      sheetSel.dataset.buildControl = 'sheet';
      sheetSel.setAttribute('aria-label', 'Template sheet size');
      for (const [id, info] of Object.entries(SHEETS)) sheetSel.add(new Option(info.label, id, false, id === sheet));
      sheetSel.addEventListener('change', () => { sheet = sheetSel.value as SheetId; rebuild(); });
      const bSvg = pill('Export 1:1 SVG', 'Download true-scale millimeter SVG with calibration scale bar', () => {
        void saveFile('svg', () => {
          const { svg } = exportFlatTemplateSvg(scene, { hidden: state.hiddenParts, sheet, upAxis: state.upAxis, name: baseName() });
          return new TextEncoder().encode(svg);
        });
      });
      bSvg.classList.add('is-primary', 'cad-build-svg-btn');
      bSvg.dataset.buildExport = 'svg';
      bSvg.disabled = busy;
      tplTop.append(sheetSel, bSvg);
      drawer.append(tplTop);

      // Compact inline SVG preview of the packed flat layout
      const layout = extractFlatTemplates(scene, { hidden: state.hiddenParts, sheet, upAxis: state.upAxis, maxParts: 32 });
      const preview = el('div', 'cad-template-preview');
      preview.title = `1:1 layout · ${fmt(layout.widthMm, 0)} × ${fmt(layout.heightMm, 0)} mm (${layout.parts.length} parts)`;
      const svgNs = 'http://www.w3.org/2000/svg';
      const mini = document.createElementNS(svgNs, 'svg');
      mini.setAttribute('viewBox', `0 0 ${layout.widthMm.toFixed(1)} ${layout.heightMm.toFixed(1)}`);
      mini.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      for (const p of layout.parts) {
        const r = document.createElementNS(svgNs, 'rect');
        r.setAttribute('x', p.x.toFixed(1)); r.setAttribute('y', p.y.toFixed(1));
        r.setAttribute('width', p.widthMm.toFixed(1)); r.setAttribute('height', p.heightMm.toFixed(1));
        r.setAttribute('class', 'cad-tpl-box');
        mini.append(r);
        if (p.segments.length) {
          const path = document.createElementNS(svgNs, 'path');
          const d: string[] = [];
          const step = Math.max(4, Math.floor(p.segments.length / 400) * 4);
          for (let i = 0; i < p.segments.length; i += step) {
            d.push(`M${(p.x + p.segments[i]).toFixed(1)},${(p.y + p.segments[i + 1]).toFixed(1)}L${(p.x + p.segments[i + 2]).toFixed(1)},${(p.y + p.segments[i + 3]).toFixed(1)}`);
          }
          path.setAttribute('d', d.join(' '));
          path.setAttribute('class', 'cad-tpl-cut');
          mini.append(path);
        }
      }
      preview.append(mini);
      const previewMeta = el('span', 'cad-template-meta', `${fmt(layout.widthMm, 0)}×${fmt(layout.heightMm, 0)} mm${layout.overflow ? ' · tiled' : ''}`);
      preview.append(previewMeta);
      drawer.append(preview);

      // Slicer handoff when available on host
      const openSlicer = /\.(stl|3mf|obj|amf|step|stp)$/i.test(host.filePath || '') ? host.slicers() : null;
      if (openSlicer) {
        const sRow = el('div', 'cad-drawer-pills is-1');
        const bSlice = pill('Open in slicer', 'Open source file in your installed slicer', () => { void openSlicer('auto'); });
        bSlice.dataset.buildExport = 'slicer';
        sRow.append(bSlice);
        drawer.append(sRow);
      }

      if (statusMsg) {
        ui.hint(statusMsg);
        if (revealLast) {
          const revRow = el('div', 'cad-drawer-pills is-1');
          revRow.append(pill('Show in folder', 'Reveal exported file in OS file manager', () => revealLast?.()));
          drawer.append(revRow);
        }
      }
    }

    return { build, dispose: () => { statusMsg = ''; revealLast = null; } };
  }

  const api = { BUILD_MATERIALS, METHOD_META, SHEETS, buildBom, estimatePrint, exportStl, export3mf, extractFlatTemplates, exportFlatTemplateSvg, create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadBuild = api;
})();
