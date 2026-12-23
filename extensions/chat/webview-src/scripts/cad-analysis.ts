// Viewer profiles plus local geometry analysis for the 3D viewer: mass properties, mesh health, print and
// moulding heatmaps, part clearance, revision diff, and point-cloud picking. Pure functions over a parsed
// scene, so Node tests can load this file directly. The build appends it to cad-viewer.js.
(() => {
  'use strict';

  type Vec3 = number[];
  type Progress = (done: number) => void;
  interface AnalysisOptions { hidden?: Set<number>; signal?: { aborted: boolean }; onProgress?: Progress }
  interface MeshBvh { order: Uint32Array; boxes: Float32Array; first: Int32Array; count: Int32Array; nodeBody: Int32Array; triData: Float32Array }
  interface RayHit { t: number; tri: number; backFace: boolean }

  // ---------- Profiles ----------
  const PROFILES: Record<string, any> = {
    engineering: {
      id: 'engineering', label: 'Engineering', title: 'Engineering CAD', modes: ['studio', 'hairline', 'technical', 'clay', 'xray', 'wireframe'], defaultMode: 'studio', projection: 'isometric',
      tools: ['orbit', 'brush', 'fill', 'eraser', 'measure'], views: ['section', 'explode', 'inspect', 'snapshots'],
    },
    lookdev: {
      id: 'lookdev', label: 'Look-Dev', title: 'Look-Dev & Sculpt', modes: ['pbr', 'matcap', 'studio', 'clay', 'wireframe', 'cartoon'], defaultMode: 'pbr', projection: 'perspective',
      tools: ['orbit', 'brush', 'fill', 'eraser'], views: ['look', 'blender'],
    },
    print: {
      id: 'print', label: 'Print', title: 'Print & Mesh Prep', modes: ['studio', 'clay', 'xray', 'wireframe'], defaultMode: 'studio', projection: 'perspective',
      tools: ['orbit', 'brush', 'fill', 'eraser', 'measure'], views: ['section', 'layers', 'inspect'],
    },
    spatial: {
      id: 'spatial', label: 'Spatial', title: 'Spatial & Scan', modes: ['studio'], defaultMode: 'studio', projection: 'perspective',
      tools: ['orbit', 'brush', 'eraser', 'measure'], views: ['points'],
    },
    machine: {
      id: 'machine', label: 'G-code', title: 'G-code & Machining', modes: ['studio'], defaultMode: 'studio', projection: 'perspective',
      tools: ['orbit', 'measure'], views: ['program'],
    },
  };
  const PROFILE_IDS = Object.keys(PROFILES);

  /** Profile from what the file holds first, then its format. */
  function detectProfile(scene, name = ''): string {
    if (!scene || scene.mode !== '3d' || scene.fea) return 'engineering';
    if (scene.toolpath) return 'machine';
    if (scene.cloud?.count && !scene.stats?.triangles) return 'spatial';
    const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] || scene.format || '').toLowerCase();
    if (/^(step|stp|iges|igs)$/.test(ext)) return 'engineering';
    if (/^(3mf|stl|amf|off)$/.test(ext)) return 'print';
    // Agents also ship CAD as GLB/OBJ; the exporter's name tells them apart from artwork.
    if (!scene.images?.some(Boolean) && scene.sourceProgram?.category === 'CAD') return 'engineering';
    return 'lookdev';
  }

  const hasMaterials = (scene) => Boolean(scene?.materials?.length > 1 && scene.triMaterials) || Boolean(scene?.vertexColors);

  /** Opening style: authored materials show as authored, bare sculpts get a MatCap. */
  function defaultModeFor(profileId: string, scene): string {
    if (profileId === 'lookdev') return hasMaterials(scene) ? 'pbr' : 'matcap';
    return PROFILES[profileId]?.defaultMode || 'studio';
  }

  // ---------- Small maths ----------
  const UNIT_MM = { mm: 1, cm: 10, dm: 100, m: 1000, in: 25.4, ft: 304.8, mil: 0.0254, 'µm': 0.001 };
  const unitToMm = (unit) => UNIT_MM[unit] || 1;
  /** Physical bodies: parts, or the loose shells when one mesh was only split into pickable face regions. */
  function bodiesOf(scene): { ids: Int32Array; names: string[] } {
    if (scene._bodies) return scene._bodies;
    let ids = scene.triParts, names = scene.parts.map((p) => p.name);
    if (scene.faceRegions) {
      ids = scene.triGroups || new Int32Array(scene.triParts.length);
      let count = 1;
      for (let t = 0; t < ids.length; t++) if (ids[t] >= count) count = ids[t] + 1;
      names = Array.from({ length: count }, (_, i) => (count > 1 ? `Body ${i + 1}` : 'Body'));
    }
    scene._bodies = { ids, names };
    return scene._bodies;
  }
  const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

  /** Runs `step(i)` for every item in short slices so the chat stays responsive. */
  async function inSlices(count: number, step: (i: number) => void, { signal, onProgress }: AnalysisOptions = {}) {
    let i = 0;
    while (i < count) {
      const until = performance.now() + 10;
      while (i < count) {
        const stop = Math.min(count, i + 256);
        while (i < stop) step(i++);
        if (performance.now() > until) break;
      }
      onProgress?.(count ? i / count : 1);
      if (i < count) await new Promise((resolve) => setTimeout(resolve, 0));
      if (signal?.aborted) throw Object.assign(new Error('Analysis cancelled'), { name: 'AbortError' });
    }
  }

  // ---------- BVH ----------
  function buildBvh(scene): MeshBvh {
    if (scene._bvh) return scene._bvh;
    const pos = scene.positions, n = scene.triParts.length, bodies = bodiesOf(scene).ids;
    const order = new Uint32Array(n), mid = new Float32Array(n * 3), lo = new Float32Array(n * 3), hi = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      order[t] = t;
      const p9 = t * 9, m3 = t * 3;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      const bx = pos[p9 + 3], by = pos[p9 + 4], bz = pos[p9 + 5];
      const cx = pos[p9 + 6], cy = pos[p9 + 7], cz = pos[p9 + 8];
      const lx = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      const ly = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
      const lz = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
      const hx = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      const hy = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
      const hz = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
      lo[m3] = lx; lo[m3 + 1] = ly; lo[m3 + 2] = lz;
      hi[m3] = hx; hi[m3 + 1] = hy; hi[m3 + 2] = hz;
      mid[m3] = (lx + hx) * 0.5; mid[m3 + 1] = (ly + hy) * 0.5; mid[m3 + 2] = (lz + hz) * 0.5;
    }
    const maxNodes = Math.max(1, n * 2);
    const boxes = new Float32Array(maxNodes * 6);
    const first = new Int32Array(maxNodes);
    const count = new Int32Array(maxNodes);
    const nodeBody = new Int32Array(maxNodes);
    let nodeCount = 0;
    const add = (start: number, end: number) => {
      const id = nodeCount++;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      let body = start < end ? bodies[order[start]] : -1;
      for (let k = start; k < end; k++) {
        const tk = order[k], o = tk * 3;
        if (body >= 0 && bodies[tk] !== body) body = -1;
        if (lo[o] < x0) x0 = lo[o]; if (lo[o + 1] < y0) y0 = lo[o + 1]; if (lo[o + 2] < z0) z0 = lo[o + 2];
        if (hi[o] > x1) x1 = hi[o]; if (hi[o + 1] > y1) y1 = hi[o + 1]; if (hi[o + 2] > z1) z1 = hi[o + 2];
      }
      const b = id * 6;
      boxes[b] = x0; boxes[b + 1] = y0; boxes[b + 2] = z0;
      boxes[b + 3] = x1; boxes[b + 4] = y1; boxes[b + 5] = z1;
      first[id] = start; count[id] = end - start; nodeBody[id] = body;
      return id;
    };
    let buildStack = new Int32Array(256);
    let sp = 0;
    buildStack[sp++] = add(0, n);
    while (sp > 0) {
      const node = buildStack[--sp], start = first[node], size = count[node];
      if (size <= 6) continue;
      let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
      for (let k = start, end = start + size; k < end; k++) {
        const o = order[k] * 3;
        const mx = mid[o], my = mid[o + 1], mz = mid[o + 2];
        if (mx < lx) lx = mx; if (mx > hx) hx = mx;
        if (my < ly) ly = my; if (my > hy) hy = my;
        if (mz < lz) lz = mz; if (mz > hz) hz = mz;
      }
      const sx = hx - lx, sy = hy - ly, sz = hz - lz;
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      const cut = axis === 0 ? (lx + hx) * 0.5 : axis === 1 ? (ly + hy) * 0.5 : (lz + hz) * 0.5;
      let a = start, b = start + size - 1;
      while (a <= b) {
        if (mid[order[a] * 3 + axis] < cut) a++;
        else { const swap = order[a]; order[a] = order[b]; order[b] = swap; b--; }
      }
      if (a === start || a === start + size) a = start + (size >> 1); // identical centroids: any even split terminates
      const left = add(start, a), right = add(a, start + size);
      first[node] = left; count[node] = 0; // children are pushed together: right is always left + 1
      if (sp + 2 > buildStack.length) { const next = new Int32Array(buildStack.length * 2); next.set(buildStack); buildStack = next; }
      buildStack[sp++] = left; buildStack[sp++] = right;
    }
    // Pack [ax,ay,az, e1x,e1y,e1z, e2x,e2y,e2z] in BVH leaf order for sequential cache access during ray queries.
    const triData = new Float32Array(n * 9);
    for (let k = 0; k < n; k++) {
      const p9 = order[k] * 9, d9 = k * 9;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      triData[d9] = ax; triData[d9 + 1] = ay; triData[d9 + 2] = az;
      triData[d9 + 3] = pos[p9 + 3] - ax; triData[d9 + 4] = pos[p9 + 4] - ay; triData[d9 + 5] = pos[p9 + 5] - az;
      triData[d9 + 6] = pos[p9 + 6] - ax; triData[d9 + 7] = pos[p9 + 7] - ay; triData[d9 + 8] = pos[p9 + 8] - az;
    }
    scene._bvh = {
      order,
      boxes: boxes.subarray(0, nodeCount * 6),
      first: first.subarray(0, nodeCount),
      count: count.subarray(0, nodeCount),
      nodeBody: nodeBody.subarray(0, nodeCount),
      triData,
    };
    return scene._bvh;
  }

  let rayStack = new Int32Array(256);
  let rayDist = new Float32Array(256);
  const aabbNear = (boxes: Float32Array, b: number, ox: number, oy: number, oz: number, ix: number, iy: number, iz: number, best: number): number => {
    const x0 = (boxes[b] - ox) * ix, x1 = (boxes[b + 3] - ox) * ix;
    const y0 = (boxes[b + 1] - oy) * iy, y1 = (boxes[b + 4] - oy) * iy;
    const z0 = (boxes[b + 2] - oz) * iz, z1 = (boxes[b + 5] - oz) * iz;
    let near = x0 < x1 ? x0 : x1, far = x0 > x1 ? x0 : x1;
    const yn = y0 < y1 ? y0 : y1, yf = y0 > y1 ? y0 : y1;
    if (yn > near) near = yn; if (yf < far) far = yf;
    const zn = z0 < z1 ? z0 : z1, zf = z0 > z1 ? z0 : z1;
    if (zn > near) near = zn; if (zf < far) far = zf;
    if (near < 0) near = 0;
    return far * 1.0000002 < near || near > best ? Infinity : near;
  };
  const RAY_HIT_SCRATCH: RayHit = { t: 0, tri: -1, backFace: false };

  /** Allocation-free raycast into `out` with front-to-back BVH child ordering and subtree culling. Returns true on hit. */
  function castRayInto(out: RayHit, scene, ox, oy, oz, dx, dy, dz, maxT = Infinity, skipBody = -1, hidden: Set<number> | null = null): boolean {
    const bvh = scene._bvh || buildBvh(scene);
    const { order, boxes, first, count, nodeBody, triData } = bvh;
    if (skipBody >= 0 && nodeBody[0] === skipBody) return false;
    const parts = scene.triParts, bodies = (scene._bodies || bodiesOf(scene)).ids;
    const ix = 1 / (dx || 1e-30), iy = 1 / (dy || 1e-30), iz = 1 / (dz || 1e-30);
    const rootNear = aabbNear(boxes, 0, ox, oy, oz, ix, iy, iz, maxT);
    if (rootNear === Infinity) return false;
    let best = maxT, tri = -1, back = false, top = 0;
    rayStack[top] = 0; rayDist[top++] = rootNear;
    while (top > 0) {
      top--;
      if (rayDist[top] > best) continue;
      const node = rayStack[top];
      const cnt = count[node];
      if (!cnt) {
        const l = first[node], r = l + 1;
        const dl = (skipBody >= 0 && nodeBody[l] === skipBody) ? Infinity : aabbNear(boxes, l * 6, ox, oy, oz, ix, iy, iz, best);
        const dr = (skipBody >= 0 && nodeBody[r] === skipBody) ? Infinity : aabbNear(boxes, r * 6, ox, oy, oz, ix, iy, iz, best);
        if (top + 2 > rayStack.length) {
          const next = new Int32Array(rayStack.length * 2); next.set(rayStack); rayStack = next;
          const nextD = new Float32Array(rayDist.length * 2); nextD.set(rayDist); rayDist = nextD;
        }
        if (dl < Infinity && dr < Infinity) {
          if (dl <= dr) { rayStack[top] = r; rayDist[top++] = dr; rayStack[top] = l; rayDist[top++] = dl; }
          else { rayStack[top] = l; rayDist[top++] = dl; rayStack[top] = r; rayDist[top++] = dr; }
        } else if (dl < Infinity) {
          rayStack[top] = l; rayDist[top++] = dl;
        } else if (dr < Infinity) {
          rayStack[top] = r; rayDist[top++] = dr;
        }
        continue;
      }
      for (let k = first[node], end = k + cnt; k < end; k++) {
        const t = order[k];
        if ((skipBody >= 0 && bodies[t] === skipBody) || (hidden !== null && hidden.has(parts[t]))) continue;
        const o = k * 9;
        const ax = triData[o], ay = triData[o + 1], az = triData[o + 2];
        const e1x = triData[o + 3], e1y = triData[o + 4], e1z = triData[o + 5];
        const e2x = triData[o + 6], e2y = triData[o + 7], e2z = triData[o + 8];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-14 && det < 1e-14) continue;
        const inv = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az;
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < -1e-6 || u > 1.000001) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < -1e-6 || u + v > 1.000001) continue;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d > 1e-9 && d < best) { best = d; tri = t; back = det < 0; }
      }
    }
    if (tri < 0) return false;
    out.t = best; out.tri = tri; out.backFace = back;
    return true;
  }

  /** Nearest triangle along a ray. `skipBody` / `hidden` leave parts out; `backFace` means the ray leaves solid. */
  function castRay(scene, ox, oy, oz, dx, dy, dz, maxT = Infinity, skipBody = -1, hidden: Set<number> | null = null): RayHit | null {
    return castRayInto(RAY_HIT_SCRATCH, scene, ox, oy, oz, dx, dy, dz, maxT, skipBody, hidden)
      ? { t: RAY_HIT_SCRATCH.t, tri: RAY_HIT_SCRATCH.tri, backFace: RAY_HIT_SCRATCH.backFace }
      : null;
  }

  // ---------- Mass properties + BOM ----------
  const MATERIALS = [
    { id: 'pla', label: 'PLA', density: 1.24 }, { id: 'petg', label: 'PETG', density: 1.27 }, { id: 'abs', label: 'ABS', density: 1.04 }, { id: 'pa12', label: 'PA12', density: 1.01 },
    { id: 'pom', label: 'POM', density: 1.41 }, { id: 'al6061', label: 'Aluminium 6061', density: 2.7 }, { id: 'steel', label: 'Steel', density: 7.85 }, { id: 'inox', label: 'Stainless 304', density: 8 },
    { id: 'brass', label: 'Brass', density: 8.5 }, { id: 'ti64', label: 'Titanium Gr 5', density: 4.43 },
  ];

  /** Volume (mm³), area (mm²) and centre of gravity (model units) by the divergence theorem. */
  function massProperties(scene, { hidden }: AnalysisOptions = {}) {
    const k = unitToMm(scene.unit), pos = scene.positions, C = scene.bounds.center, bodies = bodiesOf(scene), tp = bodies.ids;
    const hiddenBodies = scene.faceRegions ? null : hidden;
    const parts = bodies.names.map((name, i) => ({ part: i, name, volume: 0, signedVolume: 0, area: 0, center: [0, 0, 0] }));
    const cx0 = C[0], cy0 = C[1], cz0 = C[2];
    for (let t = 0; t < tp.length; t++) {
      const p = parts[tp[t]], o = t * 9;
      const ax = pos[o] - cx0, ay = pos[o + 1] - cy0, az = pos[o + 2] - cz0;
      const bx = pos[o + 3] - cx0, by = pos[o + 4] - cy0, bz = pos[o + 5] - cz0;
      const cx = pos[o + 6] - cx0, cy = pos[o + 7] - cy0, cz = pos[o + 8] - cz0;
      const v = (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
      p.volume += v;
      p.center[0] += v * (ax + bx + cx) * 0.25; p.center[1] += v * (ay + by + cy) * 0.25; p.center[2] += v * (az + bz + cz) * 0.25;
      const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
      const crx = uy * wz - uz * wy, cry = uz * wx - ux * wz, crz = ux * wy - uy * wx;
      p.area += Math.sqrt(crx * crx + cry * cry + crz * crz) * 0.5;
    }
    const total = { volume: 0, area: 0, center: [0, 0, 0] };
    for (const p of parts) {
      p.signedVolume = p.volume;
      const sign = p.volume < 0 ? -1 : 1; // inside-out meshes still have a volume
      const raw = Math.abs(p.volume);
      if (!hiddenBodies?.has(p.part)) {
        total.volume += raw; total.area += p.area;
        total.center[0] += p.center[0] * sign; total.center[1] += p.center[1] * sign; total.center[2] += p.center[2] * sign;
      }
      const inv = raw > 1e-12 ? sign / raw : 0;
      p.center[0] = p.center[0] * inv + cx0; p.center[1] = p.center[1] * inv + cy0; p.center[2] = p.center[2] * inv + cz0;
      p.volume = raw * k * k * k; p.area *= k * k;
    }
    const tInv = total.volume > 1e-12 ? 1 / total.volume : 0;
    total.center[0] = total.center[0] * tInv + cx0; total.center[1] = total.center[1] * tInv + cy0; total.center[2] = total.center[2] * tInv + cz0;
    total.volume *= k * k * k; total.area *= k * k;
    return { parts, total };
  }

  const formatMass = (grams) => (grams >= 1000 ? `${(grams / 1000).toFixed(2)} kg` : grams >= 10 ? `${grams.toFixed(1)} g` : `${grams.toFixed(2)} g`);

  /** Same base name and the same volume (within 0.1 %) count as one line. */
  function billOfMaterials(mass, density: number, hidden: Set<number> | null = null) {
    const rows = new Map<string, any>();
    for (const p of mass.parts) {
      if (hidden?.has(p.part)) continue;
      const base = String(p.name).replace(/(?:[\s_.:-]*(?:\(\d+\)|#\d+|\d{1,3}))$/, '').trim() || p.name;
      const key = `${base}|${p.volume > 0 ? Math.round(Math.log(p.volume) * 1000) : 0}`;
      const row = rows.get(key) || { name: base, count: 0, volume: p.volume, mass: p.volume / 1000 * density, parts: [], onlyName: p.name };
      row.count += 1; row.parts.push(p.part);
      rows.set(key, row);
    }
    return [...rows.values()].map(({ onlyName, ...row }) => ({ ...row, name: row.count === 1 ? onlyName : row.name })).sort((a, b) => b.mass * b.count - a.mass * a.count);
  }

  // ---------- Mesh health ----------
  /** One id per position and part, on a grid of 1e-5 of the model radius. */
  function weldCorners(scene) {
    if (scene._weld) return scene._weld;
    const pos = scene.positions, tp = bodiesOf(scene).ids, corners = tp.length * 3;
    const min0 = scene.bounds.min[0], min1 = scene.bounds.min[1], min2 = scene.bounds.min[2];
    const q = 1e5 / Math.max(1e-9, scene.bounds.radius);
    let size = 16;
    while (size < corners * 2) size *= 2;
    const mask = size - 1;
    const table = new Int32Array(size).fill(-1), ids = new Uint32Array(corners);
    let srcCap = Math.max(16, corners >> 1);
    let source = new Uint32Array(srcCap);
    let srcLen = 0;
    const gx = new Int32Array(corners), gy = new Int32Array(corners), gz = new Int32Array(corners);
    for (let i = 0; i < corners; i++) {
      const p3 = i * 3;
      const x = gx[i] = Math.round((pos[p3] - min0) * q);
      const y = gy[i] = Math.round((pos[p3 + 1] - min1) * q);
      const z = gz[i] = Math.round((pos[p3 + 2] - min2) * q);
      const part = tp[(i / 3) | 0];
      let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(part, 2654435761)) >>> 0;
      h = (h ^ (h >>> 15)) & mask;
      let hit = table[h];
      while (hit >= 0) {
        const s = source[hit];
        if (gx[s] === x && gy[s] === y && gz[s] === z && tp[(s / 3) | 0] === part) break;
        h = (h + 1) & mask;
        hit = table[h];
      }
      if (hit < 0) {
        if (srcLen >= srcCap) { srcCap *= 2; const next = new Uint32Array(srcCap); next.set(source); source = next; }
        hit = srcLen++;
        table[h] = hit;
        source[hit] = i;
      }
      ids[i] = hit;
    }
    scene._weld = { ids, source: source.subarray(0, srcLen).slice() };
    return scene._weld;
  }

  function meshHealth(scene) {
    const { ids, source } = weldCorners(scene), { ids: tp, names } = bodiesOf(scene), pos = scene.positions, n = tp.length;
    let size = 16;
    while (size < n * 4) size *= 2;
    let mask = size - 1;
    let table = new Int32Array(size).fill(-1);
    let eCap = Math.max(16, n * 2);
    let lowId = new Uint32Array(eCap), highId = new Uint32Array(eCap);
    let uses = new Uint16Array(eCap), balance = new Int16Array(eCap), edgePart = new Int32Array(eCap);
    let eCount = 0;
    const growEdges = () => {
      eCap *= 2;
      const gu32 = (a: Uint32Array) => { const r = new Uint32Array(eCap); r.set(a); return r; };
      lowId = gu32(lowId); highId = gu32(highId);
      const nu = new Uint16Array(eCap); nu.set(uses); uses = nu;
      const nb = new Int16Array(eCap); nb.set(balance); balance = nb;
      const np = new Int32Array(eCap); np.set(edgePart); edgePart = np;
    };
    const rehashEdges = () => {
      size <<= 1; mask = size - 1;
      table = new Int32Array(size).fill(-1);
      for (let e = 0; e < eCount; e++) {
        let h = (Math.imul(lowId[e], 2654435761) ^ Math.imul(highId[e], 1597334677)) >>> 0;
        h = (h ^ (h >>> 15)) & mask;
        while (table[h] >= 0) h = (h + 1) & mask;
        table[h] = e;
      }
    };
    const parent = new Int32Array(source.length);
    for (let i = 0; i < parent.length; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    let degenerate = 0;
    for (let t = 0; t < n; t++) {
      const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
      if (a === b || b === c || a === c) { degenerate += 1; continue; }
      parent[find(a)] = find(b); parent[find(b)] = find(c);
      const part = tp[t];
      for (let e = 0; e < 3; e++) {
        const from = e === 0 ? a : e === 1 ? b : c, to = e === 0 ? b : e === 1 ? c : a;
        const lo = from < to ? from : to, hi = from < to ? to : from;
        if (eCount * 10 >= size * 7) rehashEdges();
        let h = (Math.imul(lo, 2654435761) ^ Math.imul(hi, 1597334677)) >>> 0;
        h = (h ^ (h >>> 15)) & mask;
        let slot = table[h];
        while (slot >= 0 && (lowId[slot] !== lo || highId[slot] !== hi)) { h = (h + 1) & mask; slot = table[h]; }
        if (slot < 0) {
          if (eCount >= eCap) growEdges();
          slot = eCount++;
          table[h] = slot;
          lowId[slot] = lo; highId[slot] = hi; edgePart[slot] = part;
        }
        uses[slot] += 1;
        balance[slot] += from < to ? 1 : -1;
      }
    }
    const mass = massProperties(scene);
    const parts = names.map((name, i) => ({ part: i, name, open: 0, nonManifold: 0, flipped: 0, inverted: false, volume: mass.parts[i].volume }));
    const segments: number[] = [];
    const total = { open: 0, nonManifold: 0, flipped: 0, inverted: 0, degenerate, shells: 0 };
    for (let e = 0; e < eCount; e++) {
      const u = uses[e];
      const kind = u === 1 ? 'open' : u > 2 ? 'nonManifold' : balance[e] ? 'flipped' : '';
      if (!kind) continue;
      parts[edgePart[e]][kind] += 1; total[kind] += 1;
      const a = source[lowId[e]] * 3, b = source[highId[e]] * 3;
      segments.push(pos[a], pos[a + 1], pos[a + 2], pos[b], pos[b + 1], pos[b + 2]);
    }
    for (const p of parts) if (!p.open && mass.parts[p.part].signedVolume * 6 < -1e-9) { p.inverted = true; total.inverted += 1; }
    const roots = new Set<number>();
    for (let i = 0; i < parent.length; i++) roots.add(find(i));
    total.shells = roots.size;
    return { parts, total, watertight: !total.open && !total.nonManifold, printable: !total.open && !total.nonManifold && !total.flipped && !total.inverted, segments: Float32Array.from(segments) };
  }

  // ---------- Heatmaps ----------
  const RED = [0.93, 0.27, 0.27], AMBER = [0.96, 0.66, 0.14], GREEN = [0.2, 0.74, 0.44], BLUE = [0.23, 0.56, 0.96], SLATE = [0.62, 0.67, 0.74];
  const hex = (c) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
  const newPaint = (scene) => new Float32Array(Math.max(1, scene.triParts.length) * 12);
  const paintTri = (paint: Float32Array, t: number, c: number[]) => {
    const o = t * 12, r = c[0], g = c[1], b = c[2];
    paint[o] = r; paint[o + 1] = g; paint[o + 2] = b; paint[o + 3] = 1;
    paint[o + 4] = r; paint[o + 5] = g; paint[o + 6] = b; paint[o + 7] = 1;
    paint[o + 8] = r; paint[o + 9] = g; paint[o + 10] = b; paint[o + 11] = 1;
  };
  const paintTriMix = (paint: Float32Array, t: number, a: number[], b: number[], s: number) => {
    const f = s <= 0 ? 0 : s >= 1 ? 1 : s;
    const r = a[0] + (b[0] - a[0]) * f, g = a[1] + (b[1] - a[1]) * f, bl = a[2] + (b[2] - a[2]) * f;
    const o = t * 12;
    paint[o] = r; paint[o + 1] = g; paint[o + 2] = bl; paint[o + 3] = 1;
    paint[o + 4] = r; paint[o + 5] = g; paint[o + 6] = bl; paint[o + 7] = 1;
    paint[o + 8] = r; paint[o + 9] = g; paint[o + 10] = bl; paint[o + 11] = 1;
  };
  const triArea = (pos, t) => {
    const o = t * 9, ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2], vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    return Math.sqrt(cx * cx + cy * cy + cz * cz) * 0.5;
  };

  /** Overhang severity (angle from vertical), bed contact, and regions that would start printing in mid-air. */
  function overhangMap(scene, { up = 'z', limit = 45, hidden }: AnalysisOptions & { up?: string; limit?: number } = {}) {
    const axis = 'xyz'.indexOf(up), pos = scene.positions, N = scene.normals, tp = scene.triParts, n = tp.length, k = unitToMm(scene.unit);
    const paint = newPaint(scene);
    let bed = Infinity;
    for (let t = 0; t < n; t++) if (!hidden?.has(tp[t])) {
      const o = t * 9 + axis;
      const v0 = pos[o], v1 = pos[o + 3], v2 = pos[o + 6];
      if (v0 < bed) bed = v0; if (v1 < bed) bed = v1; if (v2 < bed) bed = v2;
    }
    const eps = Math.max(scene.bounds.radius * 1e-4, 0.02 / k);
    const stats = { steep: 0, severe: 0, bedContact: 0, islands: 0 };
    // A body resting on, or sunk into, another body is held up by it.
    const bodies = bodiesOf(scene), several = bodies.names.length > 1, held = new Uint8Array(n);
    if (several) buildBvh(scene);
    const hiddenParts = hidden?.size ? hidden : null;
    const dx = axis === 0 ? -1 : 0, dy = axis === 1 ? -1 : 0, dz = axis === 2 ? -1 : 0;
    const ex = axis === 0 ? eps : 0, ey = axis === 1 ? eps : 0, ez = axis === 2 ? eps : 0;
    const hitOut: RayHit = { t: 0, tri: -1, backFace: false };
    const heldAt = (x: number, y: number, z: number, body: number) =>
      castRayInto(hitOut, scene, x + ex, y + ey, z + ez, dx, dy, dz, Infinity, body, hiddenParts)
      && (hitOut.backFace || hitOut.t <= eps * 2);
    const k2 = k * k;
    for (let t = 0; t < n; t++) {
      if (hiddenParts?.has(tp[t])) continue;
      const down = -N[t * 3 + axis];
      const o = t * 9;
      const top = Math.max(pos[o + axis], pos[o + 3 + axis], pos[o + 6 + axis]);
      const angle = Math.asin(down < -1 ? -1 : down > 1 ? 1 : down) * (180 / Math.PI);
      if (down > 0.99 && top - bed < eps) { paintTri(paint, t, BLUE); stats.bedContact += triArea(pos, t) * k2; continue; }
      if (angle <= limit + 0.05) { paintTri(paint, t, SLATE); continue; }
      const severe = angle > 60;
      if (severe && several && heldAt((pos[o] + pos[o + 3] + pos[o + 6]) * (1 / 3), (pos[o + 1] + pos[o + 4] + pos[o + 7]) * (1 / 3), (pos[o + 2] + pos[o + 5] + pos[o + 8]) * (1 / 3), bodies.ids[t])) { held[t] = 1; paintTri(paint, t, SLATE); continue; }
      paintTri(paint, t, severe ? RED : AMBER);
      stats[severe ? 'severe' : 'steep'] += triArea(pos, t) * k2;
    }
    // Islands: a flat or pointed low spot whose neighbours all sit higher, facing down, above the bed.
    const { ids, source } = weldCorners(scene), m = source.length;
    const parent = new Int32Array(m);
    for (let i = 0; i < m; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const lower = new Uint8Array(m), facing = new Float32Array(m);
    for (let t = 0; t < n; t++) {
      const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
      const za = pos[source[a] * 3 + axis], zb = pos[source[b] * 3 + axis], zc = pos[source[c] * 3 + axis];
      const w = N[t * 3 + axis] * triArea(pos, t);
      facing[a] += w; facing[b] += w; facing[c] += w;
      if (Math.abs(za - zb) <= eps) parent[find(a)] = find(b);
      if (Math.abs(zb - zc) <= eps) parent[find(b)] = find(c);
      if (Math.abs(zc - za) <= eps) parent[find(c)] = find(a);
    }
    for (let i = 0; i < m; i++) { const r = find(i); if (r !== i) facing[r] += facing[i]; }
    for (let t = 0; t < n; t++) {
      const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
      const za = pos[source[a] * 3 + axis], zb = pos[source[b] * 3 + axis], zc = pos[source[c] * 3 + axis];
      if (Math.abs(za - zb) > eps) lower[find(za > zb ? a : b)] = 1;
      if (Math.abs(zb - zc) > eps) lower[find(zb > zc ? b : c)] = 1;
      if (Math.abs(zc - za) > eps) lower[find(zc > za ? c : a)] = 1;
    }
    for (let t = 0; t < n; t++) if (held[t]) { lower[find(ids[t * 3])] = 1; lower[find(ids[t * 3 + 1])] = 1; lower[find(ids[t * 3 + 2])] = 1; }
    const spots: Vec3[] = [];
    for (let i = 0; i < m; i++) {
      const v = source[i] * 3;
      if (find(i) !== i || lower[i] || facing[i] >= 0 || pos[v + axis] - bed <= eps * 2 || hiddenParts?.has(tp[(source[i] / 3) | 0])) continue;
      if (several && heldAt(pos[v], pos[v + 1], pos[v + 2], bodies.ids[(source[i] / 3) | 0])) continue;
      stats.islands += 1;
      if (spots.length < 40) spots.push([pos[v], pos[v + 1], pos[v + 2]]);
    }
    return {
      kind: 'overhang', paint, stats, spots,
      legend: [[hex(BLUE), 'Bed contact'], [hex(AMBER), `Over ${limit}°`], [hex(RED), 'Over 60°']],
      summary: `${Math.round(stats.steep + stats.severe).toLocaleString('en-US')} mm² over ${limit}° · ${stats.islands} floating start${stats.islands === 1 ? '' : 's'}`,
    };
  }

  /** Draft against a pull direction: walls steeper than `minAngle` to it release, the rest drag. */
  function draftMap(scene, { up = 'z', minAngle = 2, hidden }: AnalysisOptions & { up?: string; minAngle?: number } = {}) {
    const dir = AXES[up], N = scene.normals, tp = scene.triParts, pos = scene.positions, k = unitToMm(scene.unit), paint = newPaint(scene);
    const stats = { zeroDraft: 0, positive: 0, negative: 0 };
    const k2 = k * k;
    for (let t = 0; t < tp.length; t++) {
      if (hidden?.has(tp[t])) continue;
      const dot = N[t * 3] * dir[0] + N[t * 3 + 1] * dir[1] + N[t * 3 + 2] * dir[2];
      const angle = Math.asin(dot < -1 ? -1 : dot > 1 ? 1 : dot) * (180 / Math.PI);
      const kind = Math.abs(angle) < minAngle - 0.01 ? 'zeroDraft' : angle > 0 ? 'positive' : 'negative';
      paintTri(paint, t, kind === 'zeroDraft' ? RED : kind === 'positive' ? GREEN : BLUE);
      stats[kind] += triArea(pos, t) * k2;
    }
    return { kind: 'draft', paint, stats, spots: [], legend: [[hex(GREEN), 'Pulls up'], [hex(BLUE), 'Pulls down'], [hex(RED), `Under ${minAngle}°`]],
      summary: `${Math.round(stats.zeroDraft).toLocaleString('en-US')} mm² under ${minAngle}° draft` };
  }

  /** Wall thickness: distance straight through the material behind each triangle. */
  async function thicknessMap(scene, { minWall = 1.2, hidden, signal, onProgress }: AnalysisOptions & { minWall?: number } = {}) {
    const N = scene.normals, tp = scene.triParts, pos = scene.positions, n = tp.length, k = unitToMm(scene.unit), eps = scene.bounds.radius * 1e-5;
    const paint = newPaint(scene), depth = new Float32Array(n).fill(NaN);
    const hiddenParts = hidden?.size ? hidden : null;
    // Past 250k triangles, measure an even sample and let its neighbours in file order share the value.
    const stride = Math.max(1, Math.ceil(n / 250000));
    buildBvh(scene);
    const hitOut: RayHit = { t: 0, tri: -1, backFace: false };
    await inSlices(Math.ceil(n / stride), (i) => {
      const t = i * stride, o = t * 9;
      if (hiddenParts?.has(tp[t])) return;
      const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2];
      const x = (pos[o] + pos[o + 3] + pos[o + 6]) * (1 / 3), y = (pos[o + 1] + pos[o + 4] + pos[o + 7]) * (1 / 3), z = (pos[o + 2] + pos[o + 5] + pos[o + 8]) * (1 / 3);
      if (castRayInto(hitOut, scene, x - nx * eps, y - ny * eps, z - nz * eps, -nx, -ny, -nz, Infinity, -1, hiddenParts) && hitOut.backFace) {
        depth.fill((hitOut.t + eps) * k, t, Math.min(n, t + stride));
      }
    }, { signal, onProgress });
    let thin = 0, thinnest = Infinity;
    const k2 = k * k, invMinWall = 1 / minWall, minWall2 = minWall * 2;
    for (let t = 0; t < n; t++) {
      if (hiddenParts?.has(tp[t])) continue;
      const d = depth[t];
      if (!Number.isFinite(d)) { paintTri(paint, t, SLATE); continue; }
      if (d < thinnest) thinnest = d;
      if (d < minWall) { thin += triArea(pos, t) * k2; paintTri(paint, t, RED); }
      else if (d < minWall2) paintTriMix(paint, t, AMBER, GREEN, d * invMinWall - 1);
      else paintTriMix(paint, t, GREEN, BLUE, (d * invMinWall - 2) * (1 / 6));
    }
    return { kind: 'thickness', paint, stats: { thinArea: thin, thinnest: Number.isFinite(thinnest) ? thinnest : 0 }, spots: [],
      legend: [[hex(RED), `Under ${minWall} mm`], [hex(AMBER), `${minWall}–${minWall * 2} mm`], [hex(GREEN), 'Solid'], [hex(BLUE), 'Thick']],
      summary: Number.isFinite(thinnest) ? `Thinnest ${thinnest.toFixed(2)} mm · ${Math.round(thin).toLocaleString('en-US')} mm² under ${minWall} mm` : 'No closed walls found' };
  }

  /** Gaps and overlaps between parts: one ray per triangle, outward, against every other part. */
  async function clearanceMap(scene, { gap = 0.2, hidden, signal, onProgress }: AnalysisOptions & { gap?: number } = {}) {
    const N = scene.normals, tp = scene.triParts, pos = scene.positions, n = tp.length, k = unitToMm(scene.unit);
    const eps = Math.max(scene.bounds.radius * 1e-4, 0.01 / k), reach = scene.bounds.radius * 4, paint = newPaint(scene);
    const hiddenParts = hidden?.size ? hidden : null;
    const bodies = bodiesOf(scene), bodyCount = bodies.names.length;
    if (bodyCount <= 1) {
      for (let t = 0; t < n; t++) if (!hiddenParts?.has(tp[t])) paintTri(paint, t, SLATE);
      return { kind: 'clearance', paint, spots: [], stats: { interference: [], tight: [] },
        legend: [[hex(RED), 'Overlap'], [hex(AMBER), `Gap under ${gap} mm`], [hex(BLUE), 'Touching']],
        summary: 'No overlaps or tight gaps' };
    }
    const overlaps = new Map<number, number>(), gaps = new Map<number, number>();
    buildBvh(scene);
    const hitOut: RayHit = { t: 0, tri: -1, backFace: false };
    const k2 = k * k, touchEps = eps * k * 2, eps2 = eps * 2;
    await inSlices(n, (t) => {
      const body = bodies.ids[t], o = t * 9;
      if (hiddenParts?.has(tp[t])) return;
      const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2];
      const x = (pos[o] + pos[o + 3] + pos[o + 6]) * (1 / 3) - nx * eps;
      const y = (pos[o + 1] + pos[o + 4] + pos[o + 7]) * (1 / 3) - ny * eps;
      const z = (pos[o + 2] + pos[o + 5] + pos[o + 8]) * (1 / 3) - nz * eps;
      let color = SLATE;
      if (castRayInto(hitOut, scene, x, y, z, nx, ny, nz, reach, body, hiddenParts)) {
        const other = bodies.ids[hitOut.tri];
        const key = body < other ? body * bodyCount + other : other * bodyCount + body;
        if (hitOut.backFace && hitOut.t > eps2) {
          color = RED;
          overlaps.set(key, (overlaps.get(key) || 0) + triArea(pos, t) * k2);
        } else if (!hitOut.backFace) {
          const d = Math.max(0, hitOut.t - eps) * k;
          if (d > touchEps && d < gap) {
            color = AMBER;
            const prev = gaps.get(key);
            if (prev === undefined || d < prev) gaps.set(key, d);
          } else if (d <= touchEps) color = BLUE;
        }
      }
      paintTri(paint, t, color);
    }, { signal, onProgress });
    const name = (key: number) => `${bodies.names[(key / bodyCount) | 0]} ↔ ${bodies.names[key % bodyCount]}`;
    return { kind: 'clearance', paint, spots: [],
      stats: { interference: [...overlaps].map(([key, area]) => ({ parts: name(key), area })), tight: [...gaps].map(([key, d]) => ({ parts: name(key), gap: d })) },
      legend: [[hex(RED), 'Overlap'], [hex(AMBER), `Gap under ${gap} mm`], [hex(BLUE), 'Touching']],
      summary: overlaps.size ? `${overlaps.size} overlapping pair${overlaps.size === 1 ? '' : 's'}: ${name([...overlaps.keys()][0])}` : gaps.size ? `No overlap · ${gaps.size} gap${gaps.size === 1 ? '' : 's'} under ${gap} mm` : 'No overlaps or tight gaps' };
  }

  // ---------- Revision diff ----------
  const SAMPLE_A = [1 / 3, 0.8, 0.1, 0.1];
  const SAMPLE_B = [1 / 3, 0.1, 0.8, 0.1];
  const SAMPLE_C = [1 / 3, 0.1, 0.1, 0.8];

  /** Triangles of `scene` with no matching surface in `other` (3 of 4 sample points must miss). */
  async function changedTriangles(scene, other, tol, opts: AnalysisOptions) {
    const pos = scene.positions, N = scene.normals, n = scene.triParts.length, changed = new Uint8Array(n);
    if (!other.triParts.length) return changed.fill(1);
    buildBvh(other);
    const otherN = other.normals;
    const obMin = other.bounds.min, obMax = other.bounds.max;
    const ominX = obMin[0] - tol * 2, ominY = obMin[1] - tol * 2, ominZ = obMin[2] - tol * 2;
    const omaxX = obMax[0] + tol * 2, omaxY = obMax[1] + tol * 2, omaxZ = obMax[2] + tol * 2;
    const hitOut: RayHit = { t: 0, tri: -1, backFace: false };
    const maxRayT = tol * 2;
    await inSlices(n, (t) => {
      const o = t * 9;
      const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
      const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
      const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
      if ((ax < ominX && bx < ominX && cx < ominX) || (ax > omaxX && bx > omaxX && cx > omaxX)
        || (ay < ominY && by < ominY && cy < ominY) || (ay > omaxY && by > omaxY && cy > omaxY)
        || (az < ominZ && bz < ominZ && cz < ominZ) || (az > omaxZ && bz > omaxZ && cz > omaxZ)) {
        changed[t] = 1;
        return;
      }
      const nx = N[t * 3], ny = N[t * 3 + 1], nz = N[t * 3 + 2];
      const nxt = nx * tol, nyt = ny * tol, nzt = nz * tol;
      let misses = 0;
      for (let s = 0; s < 4; s++) {
        const wa = SAMPLE_A[s], wb = SAMPLE_B[s], wc = SAMPLE_C[s];
        const x = ax * wa + bx * wb + cx * wc + nxt;
        const y = ay * wa + by * wb + cy * wc + nyt;
        const z = az * wa + bz * wb + cz * wc + nzt;
        const hit = castRayInto(hitOut, other, x, y, z, -nx, -ny, -nz, maxRayT);
        const same = hit && Math.abs(otherN[hitOut.tri * 3] * nx + otherN[hitOut.tri * 3 + 1] * ny + otherN[hitOut.tri * 3 + 2] * nz) > 0.85;
        if (!same && ++misses === 3) break;
      }
      changed[t] = misses >= 3 ? 1 : 0;
    }, opts);
    return changed;
  }

  async function diffScenes(before, after, opts: AnalysisOptions = {}) {
    const tol = Math.max(after.bounds.radius * 1.5e-3, 1e-6);
    const added = await changedTriangles(after, before, tol, opts), removed = await changedTriangles(before, after, tol, opts);
    const paint = newPaint(after), k = unitToMm(after.unit);
    let addedArea = 0, removedArea = 0, removedCount = 0;
    for (let t = 0; t < added.length; t++) { paintTri(paint, t, added[t] ? GREEN : SLATE); if (added[t]) addedArea += triArea(after.positions, t) * k * k; }
    for (let t = 0; t < removed.length; t++) if (removed[t]) removedCount += 1;
    const ghost = new Float32Array(removedCount * 9);
    let o = 0;
    for (let t = 0; t < removed.length; t++) if (removed[t]) { ghost.set(before.positions.subarray(t * 9, t * 9 + 9), o); o += 9; removedArea += triArea(before.positions, t) * k * k; }
    const m0 = massProperties(before).total, m1 = massProperties(after).total;
    const volumeDelta = m1.volume - m0.volume;
    const sizeDelta = after.bounds.size.map((v, c) => (v - before.bounds.size[c]) * k);
    const signed = (v, digits = 2) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`;
    const unchanged = !addedArea && !removedArea;
    return { kind: 'diff', paint, ghost, spots: [], stats: { addedArea, removedArea, volumeDelta, sizeDelta, partsBefore: bodiesOf(before).names.length, partsAfter: bodiesOf(after).names.length },
      legend: [[hex(GREEN), 'New surface'], [hex(RED), 'Removed']],
      summary: unchanged ? 'No visible change' : `${signed(volumeDelta / 1000)} cm³ · ${sizeDelta.some((v) => Math.abs(v) >= 0.005) ? `size ${sizeDelta.map((v) => signed(v)).join(' / ')} mm` : 'same outer size'}` };
  }

  // ---------- Print plates ----------
  /** Bounds of everything on each plate: slicer projects lay several plates side by side in one file. */
  function platesOf(scene): { id: number; min: Vec3; max: Vec3; size: Vec3; center: Vec3 }[] {
    const plates = new Map<number, { min: Vec3; max: Vec3 }>();
    for (const part of scene.parts) {
      if (part.hidden || !part.bounds) continue;
      const box = plates.get(part.plate || 0) || { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      for (let c = 0; c < 3; c++) { box.min[c] = Math.min(box.min[c], part.bounds.min[c]); box.max[c] = Math.max(box.max[c], part.bounds.max[c]); }
      plates.set(part.plate || 0, box);
    }
    return [...plates].map(([id, { min, max }]) => ({ id, min, max, size: max.map((v, c) => v - min[c]), center: max.map((v, c) => (v + min[c]) / 2) }));
  }

  /** Build-plate outline and centre cross (line segments) under each plate's parts; the viewer's floor supplies the grid. */
  function bedLines(scene, up = 'z'): Float32Array {
    const w = 'xyz'.indexOf(up), u = (w + 1) % 3, v = (w + 2) % 3, k = unitToMm(scene.unit), [bw, bd] = scene.print?.bed || [256, 256], out: number[] = [];
    const floor = scene.bounds.min[w];
    for (const { center } of platesOf(scene)) {
      const at = (a, b) => { const p = [0, 0, 0]; p[u] = center[u] + a * bw / k; p[v] = center[v] + b * bd / k; p[w] = floor; return p; };
      for (const s of [-0.5, 0.5]) out.push(...at(s, -0.5), ...at(s, 0.5), ...at(-0.5, s), ...at(0.5, s));
      out.push(...at(-0.03, 0), ...at(0.03, 0), ...at(0, -0.03), ...at(0, 0.03));
    }
    return Float32Array.from(out);
  }

  // ---------- Print layers ----------
  function layerInfo(scene, up = 'z') {
    const axis = 'xyz'.indexOf(up), k = unitToMm(scene.unit), height = scene.print?.layerHeight || 0.2;
    return { height, axis, count: Math.max(1, Math.ceil(scene.bounds.size[axis] * k / height - 1e-6)), offsetAt: (layer) => scene.bounds.min[axis] + Math.max(0.5, layer - 0.5) * height / k };
  }

  // ---------- Hover readout ----------
  /** Plain words for an analysed face: "Hole Ø 6.6 mm", "Fillet R 2 mm", "Face 120 mm²". */
  function describeFeature(feat, scene, coverage = 360) {
    if (!feat) return '';
    const k = unitToMm(scene.unit), num = (v, d = 2) => String(Number(v.toFixed(d))), exact = feat.exact ? ' · CAD exact' : '';
    if ((feat.kind === 'cylinder' || feat.kind === 'circle') && feat.radius) {
      if (feat.kind === 'cylinder' && coverage < 200) return `${feat.isHole ? 'Inner fillet' : 'Fillet'} R ${num(feat.radius * k)} mm${exact}`;
      return `${feat.kind === 'circle' ? 'Round edge' : feat.isHole ? 'Hole' : 'Cylinder'} Ø ${num(feat.radius * 2 * k)} mm${exact}`;
    }
    if (feat.kind === 'torus') return `Fillet R ${num((feat.minorRadius || feat.radius || 0) * k)} mm${exact}`;
    if (feat.kind === 'sphere') return `Sphere R ${num((feat.radius || 0) * k)} mm${exact}`;
    if (feat.kind === 'cone') return `Cone${exact}`;
    if (feat.triangles?.length) { let area = 0; for (const t of feat.triangles) area += triArea(scene.positions, t); return `Face ${num(area * k * k, area * k * k < 10 ? 2 : 1)} mm²${exact}`; }
    return '';
  }

  /** Degrees of arc a set of triangles covers around an axis: tells a fillet from a full hole. */
  function arcCoverage(scene, triangles, origin, axisX, axisY) {
    const bins = new Uint8Array(72);
    for (const t of triangles) for (let v = 0; v < 3; v++) {
      const next = (v + 1) % 3, o = t * 9;
      const angle = (i) => { const d = [0, 1, 2].map((c) => scene.positions[o + i * 3 + c] - origin[c]); return Math.atan2(d[0] * axisY[0] + d[1] * axisY[1] + d[2] * axisY[2], d[0] * axisX[0] + d[1] * axisX[1] + d[2] * axisX[2]); };
      const a = angle(v); let delta = angle(next) - a;
      if (delta > Math.PI) delta -= Math.PI * 2; if (delta < -Math.PI) delta += Math.PI * 2;
      const steps = Math.max(1, Math.ceil(Math.abs(delta) / 0.08));
      for (let i = 0; i <= steps; i++) bins[Math.floor(((a + delta * i / steps + Math.PI * 4) / (Math.PI * 2)) * 72) % 72] = 1;
    }
    return bins.reduce((n, b) => n + b, 0) * 5;
  }

  // ---------- Point clouds ----------
  /** Nearest visible point within `radius` pixels of the pointer. */
  function pickCloud(cloud, vp, lx, ly, w, h, radius = 9) {
    const { positions: P, count } = cloud;
    const nx = lx / w * 2 - 1, ny = 1 - ly / h * 2, rx = radius * 2 / w, ry = radius * 2 / h;
    let best = -1, bestDepth = Infinity;
    for (let i = 0; i < count; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (cw <= 1e-6 || (cloud.colors[i * 4 + 3] < 40 && cloud.kind === 'splat')) continue;
      const dx = ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw - nx) / rx, dy = ((vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw - ny) / ry;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1) continue;
      const depth = (vp[2] * x + vp[6] * y + vp[10] * z + vp[14]) / cw + d2 * 1e-4;
      if (depth < bestDepth) { bestDepth = depth; best = i; }
    }
    return best;
  }

  const SORT_BINS = new Uint32Array(65537);
  let SORT_DEPTH = new Float32Array(0);

  /** Back-to-front order along `dir` (counting sort on 16-bit depth). */
  function sortByDepth(positions, count, dir, out: Uint32Array) {
    if (SORT_DEPTH.length < count) SORT_DEPTH = new Float32Array(count);
    const depth = SORT_DEPTH;
    const dx = dir[0], dy = dir[1], dz = dir[2];
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const d = positions[i3] * dx + positions[i3 + 1] * dy + positions[i3 + 2] * dz;
      depth[i] = d;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    const bins = SORT_BINS;
    bins.fill(0);
    const k = 65535 / Math.max(1e-12, hi - lo);
    for (let i = 0; i < count; i++) bins[65536 - ((depth[i] - lo) * k | 0)] += 1;
    for (let b = 1; b < 65537; b++) bins[b] += bins[b - 1];
    for (let i = count - 1; i >= 0; i--) out[--bins[65536 - ((depth[i] - lo) * k | 0)]] = i;
    return out;
  }

  /** Round length (1, 2 or 5 × 10ⁿ) closest below `maxLength`, for the scale bar. */
  function niceLength(maxLength: number) {
    const power = 10 ** Math.floor(Math.log10(Math.max(1e-12, maxLength))), lead = maxLength / power;
    return (lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * power;
  }

  // Use the solver maximum for the scale. An interior hot spot can exceed every surface value.
  /** `level` is the share of the solved load. The scale stays fixed at the full-load peak, so colours compare between frames. */
  function simulationPeak(scene, kind: 'stress' | 'displacement'): number {
    const values: Float32Array = scene.fea?.[kind] || [], { fields } = scene.fea?.meta || {};
    const field = Array.isArray(fields) && fields.find(f => f?.attribute === (kind === 'stress' ? '_VON_MISES' : '_DISPLACEMENT'));
    if (Number.isFinite(field?.max) && field.max >= 0) return field.max;
    let max = 0;
    for (const v of values) max = Math.max(v, max);
    return max;
  }
  function simulationMap(scene, kind: 'stress' | 'displacement', level = 1, reuse: Float32Array | null = null) {
    const values: Float32Array = scene.fea?.[kind];
    if (!values) return null;
    const { meta } = scene.fea, stress = kind === 'stress', unit = stress ? 'MPa' : 'mm';
    let surfaceMax = 0;
    for (const v of values) surfaceMax = Math.max(v, surfaceMax);
    const peak = simulationPeak(scene, kind);
    const ramp = ['#3446ad', '#008fc5', '#19bfaa', '#ffce54', '#ef493d'];
    const stops = ramp.map(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255));
    const paint = reuse?.length === values.length * 4 ? reuse : new Float32Array(values.length * 4), gain = peak ? Math.abs(level) / peak * 4 : 0;
    for (let i = 0; i < values.length; i++) {
      const t = Math.min(4, values[i] * gain), j = Math.min(3, Math.floor(t));
      for (let c = 0; c < 3; c++) paint[4 * i + c] = stops[j][c] + (t - j) * (stops[j + 1][c] - stops[j][c]);
      paint[4 * i + 3] = 1;
    }
    const scale = Number.isFinite(meta.deformation_scale) ? meta.deformation_scale : null;
    const stats = { peak, unit, surfaceMax, deformationScale: scale, safetyFactor: Number.isFinite(meta.safety_factor) ? meta.safety_factor : null,
      study: meta.study, checks: meta.checks, findings: meta.findings, weakestPart: meta.weakest_part };
    const legend = ramp.map((color, i) => [color, String(Number((peak * i / 4).toPrecision(3))) + ' ' + unit]);
    legend.push(['#8895aa', stress ? 'von Mises' : 'Deflection']);
    return { kind, paint, spots: [], stats, legend, summary: stress ? 'von Mises stress' : 'Displacement magnitude' };
  }

  // Declarative mesh controls. Lengths and pivot coordinates are in mm, angles in degrees.
  // Never run code from model metadata. Always rebuild from the immutable, cached source scene.
  interface Control {
    name: string;
    type: 'stretch' | 'slide' | 'hinge' | 'turn';
    axis: 'x' | 'y' | 'z';
    bodies: number[];
    min: number;
    max: number;
    step: number;
    value: number;
    pivot?: number[];
    start?: number;
  }

  function designSpec(scene, spec) {
    const { names } = bodiesOf(scene);
    const validBody = (i: number) => Number.isInteger(i) && i >= 0 && i < names.length;
    const order = spec?.order ?? names.map((_, i) => i);
    if (!Array.isArray(order) || order.length !== names.length || new Set(order).size !== names.length || !order.every(validBody))
      throw new Error('Order must list every body index once.');
    if (!Array.isArray(spec?.controls) || spec.controls.length > 32) throw new Error('Expected up to 32 controls.');
    const controls: Control[] = spec.controls.map((c, i) => {
      if (!c || !['stretch', 'slide', 'hinge', 'turn'].includes(c.type) || !['x', 'y', 'z'].includes(c.axis)
        || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 40
        || !Array.isArray(c.bodies) || !c.bodies.length || !c.bodies.every(validBody)
        || ![c.min, c.max, c.step, c.value].every(x => Number.isFinite(x) && Math.abs(x) <= 1e9)
        || (c.at !== undefined && (!Number.isFinite(c.at) || c.at < c.min || c.at > c.max))
        || c.min >= c.max || c.step <= 0 || c.value < c.min || c.value > c.max
        || (c.type === 'stretch' && (c.min <= 0 || !Number.isFinite(c.start) || Math.abs(c.start) > 1e9))
        || (['hinge', 'turn'].includes(c.type) && (!Array.isArray(c.pivot) || c.pivot.length !== 3 || !c.pivot.every(v => Number.isFinite(v) && Math.abs(v) <= 1e9))))
        throw new Error('Invalid range, axis, pivot or body in control ' + (i + 1) + '.');
      return c;
    });
    return { controls, order };
  }

  function designMesh(scene, controls: Control[], values: number[]) {
    const { ids, names } = bodiesOf(scene), k = unitToMm(scene.unit);
    const ops = names.map(() => [] as ((p: Float32Array, o: number) => void)[]);
    controls.forEach((c, i) => {
      const delta = values[i] - c.value;
      if (!delta) return;
      const a = 'xyz'.indexOf(c.axis), b = (a + 1) % 3, d = (a + 2) % 3;
      const rad = delta * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
      const transform = (p: Float32Array, o: number) => {
        if (c.type === 'slide') p[o + a] += delta / k;
        else if (c.type === 'stretch') {
          // A finite stretch band preserves features beyond either end of the band.
          const t = (p[o + a] * k - c.start) / c.value;
          p[o + a] += Math.max(0, Math.min(1, t)) * delta / k;
        } else {
          const x = c.pivot[b] / k, y = c.pivot[d] / k;
          const u = p[o + b] - x, v = p[o + d] - y;
          p[o + b] = x + u * cos - v * sin;
          p[o + d] = y + u * sin + v * cos;
        }
      };
      for (const id of new Set(c.bodies)) ops[id].push(transform);
    });
    const triList = new Float32Array(ids.length * 10);
    for (let t = 0; t < ids.length; t++) {
      const o = 10 * t;
      for (let j = 0; j < 9; j++) triList[o + j] = scene.positions[t * 9 + j];
      triList[o + 9] = scene.triParts[t];
      for (const op of ops[ids[t]]) for (let j = 0; j < 9; j += 3) op(triList, o + j);
    }
    return triList;
  }

  const api = {
    designSpec, designMesh, simulationMap, simulationPeak,
    PROFILES, PROFILE_IDS, detectProfile, defaultModeFor, hasMaterials, MATERIALS, unitToMm, massProperties, formatMass, billOfMaterials, meshHealth, overhangMap, draftMap, thicknessMap, clearanceMap,
    diffScenes, bodiesOf, platesOf, bedLines, layerInfo, describeFeature, arcCoverage, pickCloud, sortByDepth, niceLength, castRay, buildBvh,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as typeof globalThis & { cadAnalysis?: typeof api }).cadAnalysis = api;
})();
