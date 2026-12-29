// Offline Rapier3D WASM interactive physics "Try It" sandbox for the 3D viewer.
// Lazy-loads the vendored Apache-2.0 @dimforge/rapier3d-compat WASM bundle on first use (zero network, zero startup cost),
// drives rigid bodies + joints, and writes live poses into `state.pose` for 60fps WebGL/WebGPU rendering and floor shadows.
(() => {
  'use strict';

  type GravityPreset = 'earth' | 'moon' | 'zero';
  type InteractMode = 'grab' | 'poke';

  interface BodyEntry {
    id: number;
    name: string;
    color: string;
    restCenter: [number, number, number];
    min: [number, number, number];
    max: [number, number, number];
    halfExtents: [number, number, number];
    hullPoints: Float32Array;
    pinned: boolean;
    rb: any;
    collider: any;
  }

  interface PhysicsHost {
    state: Record<string, any>;
    scene: () => any;
    drawer: HTMLElement;
    el: (tag: string, cls?: string, text?: string) => any;
    head: (label: string) => HTMLElement;
    pill: (label: string, title: string, onClick: () => void) => HTMLButtonElement;
    ui: { section: (label: string) => void; hint: (text: string) => void; kv: (label: string, value: string, tone?: string) => HTMLElement; slider: any; choices: any };
    rest: (scene: any) => { normals: Float32Array; edges: Float32Array | null; edgeParts: Uint16Array | null };
    jointControls: () => any[];
    schedule: () => void;
    rebuild: () => void;
    sync: () => void;
  }

  const GRAVITY_VALUES: Record<GravityPreset, number> = { earth: 9.81, moon: 1.62, zero: 0 };
  const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, dm: 100, m: 1000, in: 25.4, ft: 304.8, mil: 0.0254, 'µm': 0.001 };
  const unitToMm = (unit?: string): number => (globalThis as any).cadAnalysis?.unitToMm?.(unit) || UNIT_MM[unit || 'mm'] || 1;
  const bodiesOf = (scene: any): { ids: Int32Array; names: string[] } => (
    (globalThis as any).cadAnalysis?.bodiesOf?.(scene)
    || { ids: scene.triParts, names: (scene.parts || []).map((p: any, i: number) => p?.name || `Part ${i + 1}`) }
  );

  // Capture script root while this file executes as a classic script so vendor/rapier resolves offline everywhere.
  const currentScriptSrc = typeof document !== 'undefined' ? (document.currentScript as HTMLScriptElement | null)?.src || '' : '';
  let rapierPromise: Promise<any> | null = null;

  function resolveRapierUrl(): string {
    const lazy = (globalThis as any).CLANKER_LAZY_ASSETS;
    if (lazy?.rapier) return lazy.rapier;
    const base = lazy?.mediaRoot || currentScriptSrc || (typeof window !== 'undefined' ? window.location.href : '');
    return new URL('vendor/rapier/rapier.mjs', base).href;
  }

  /** Lazily loads and initializes the offline Rapier3D WASM module once. */
  async function loadRapier(injected?: any): Promise<any> {
    if (injected) {
      if (typeof injected.init === 'function') await injected.init();
      return injected;
    }
    if ((globalThis as any).__CLANKER_RAPIER_TEST__) {
      const mod = (globalThis as any).__CLANKER_RAPIER_TEST__;
      if (typeof mod.init === 'function') await mod.init();
      return mod;
    }
    if (!rapierPromise) {
      rapierPromise = (async () => {
        const url = resolveRapierUrl();
        const mod = await import(url);
        const R = mod?.default || mod;
        if (typeof R?.init === 'function') await R.init();
        return R;
      })().catch((err) => {
        rapierPromise = null;
        throw err;
      });
    }
    return rapierPromise;
  }

  /** Computes the model-to-meters scale factor for physically natural Rapier3D simulation. */
  function physicsScaleToMeters(scene: any): number {
    const rawMeters = unitToMm(scene.unit) / 1000;
    const diagM = Math.hypot(
      (scene.bounds?.size?.[0] || 1) * rawMeters,
      (scene.bounds?.size?.[1] || 1) * rawMeters,
      (scene.bounds?.size?.[2] || 1) * rawMeters,
    );
    // Keep extreme micro/macro files in Rapier's numerically crisp 0.05m..20m range.
    if (diagM < 0.04) return rawMeters * (0.2 / Math.max(1e-6, diagM));
    if (diagM > 25) return rawMeters * (2.5 / diagM);
    return rawMeters;
  }

  /** Extracts per-body centroids, bounds, and subsampled local hull points from `scene`. */
  function extractBodyGeometries(scene: any, toMeters: number, hidden?: Set<number> | null) {
    const { ids, names } = bodiesOf(scene);
    const pos: Float32Array = scene.positions;
    const count = names.length;
    const lo = Array.from({ length: count }, () => [Infinity, Infinity, Infinity] as [number, number, number]);
    const hi = Array.from({ length: count }, () => [-Infinity, -Infinity, -Infinity] as [number, number, number]);
    const triCounts = new Int32Array(count);

    for (let t = 0; t < ids.length; t++) {
      const b = ids[t];
      if (b < 0 || b >= count) continue;
      if (!scene.faceRegions && hidden?.has(scene.triParts[t])) continue;
      triCounts[b] += 1;
      const o = t * 9;
      const bLo = lo[b], bHi = hi[b];
      for (let v = 0; v < 9; v += 3) {
        const x = pos[o + v], y = pos[o + v + 1], z = pos[o + v + 2];
        if (x < bLo[0]) bLo[0] = x; if (y < bLo[1]) bLo[1] = y; if (z < bLo[2]) bLo[2] = z;
        if (x > bHi[0]) bHi[0] = x; if (y > bHi[1]) bHi[1] = y; if (z > bHi[2]) bHi[2] = z;
      }
    }

    // Collect up to 360 representative vertices per body in local meters for fast convex-hull collider creation.
    const buckets: number[][] = Array.from({ length: count }, () => []);
    const strides = triCounts.map((c) => Math.max(1, Math.floor(c / 120)));
    const seen = new Int32Array(count);
    for (let t = 0; t < ids.length; t++) {
      const b = ids[t];
      if (b < 0 || b >= count || !triCounts[b]) continue;
      if (!scene.faceRegions && hidden?.has(scene.triParts[t])) continue;
      const idx = seen[b]++;
      if (idx % strides[b] !== 0) continue;
      const cx = (lo[b][0] + hi[b][0]) * 0.5;
      const cy = (lo[b][1] + hi[b][1]) * 0.5;
      const cz = (lo[b][2] + hi[b][2]) * 0.5;
      const o = t * 9;
      const out = buckets[b];
      for (let v = 0; v < 9; v += 3) {
        out.push(
          (pos[o + v] - cx) * toMeters,
          (pos[o + v + 1] - cy) * toMeters,
          (pos[o + v + 2] - cz) * toMeters,
        );
      }
    }

    const entries: Omit<BodyEntry, 'rb' | 'collider'>[] = [];
    for (let b = 0; b < count; b++) {
      if (!triCounts[b] || !Number.isFinite(lo[b][0])) continue;
      const restCenter: [number, number, number] = [
        (lo[b][0] + hi[b][0]) * 0.5,
        (lo[b][1] + hi[b][1]) * 0.5,
        (lo[b][2] + hi[b][2]) * 0.5,
      ];
      const halfExtents: [number, number, number] = [
        Math.max(0.002, (hi[b][0] - lo[b][0]) * 0.5 * toMeters),
        Math.max(0.002, (hi[b][1] - lo[b][1]) * 0.5 * toMeters),
        Math.max(0.002, (hi[b][2] - lo[b][2]) * 0.5 * toMeters),
      ];
      entries.push({
        id: b,
        name: names[b] || `Part ${b + 1}`,
        color: scene.parts?.[b]?.color || '#9aa4b2',
        restCenter,
        min: lo[b],
        max: hi[b],
        halfExtents,
        hullPoints: Float32Array.from(buckets[b]),
        pinned: false,
      });
    }
    return entries;
  }

  /** Creates a standalone Rapier3D physics simulation for a 3D `scene` (usable in both webview and Node tests). */
  function createSimulation(
    RAPIER: any,
    scene: any,
    opts: {
      upAxis?: string;
      gravityPreset?: GravityPreset;
      restitution?: number;
      friction?: number;
      hidden?: Set<number> | null;
      pinnedIds?: Set<number>;
      joints?: any[];
      rest?: { normals: Float32Array; edges: Float32Array | null; edgeParts: Uint16Array | null } | null;
    } = {},
  ) {
    const upAxis = opts.upAxis || 'z';
    const upIdx = Math.max(0, 'xyz'.indexOf(upAxis));
    const toMeters = physicsScaleToMeters(scene);
    const invMeters = 1 / toMeters;
    const gMag = GRAVITY_VALUES[opts.gravityPreset || 'earth'];
    const gVec = { x: 0, y: 0, z: 0 };
    if (upIdx === 0) gVec.x = -gMag;
    else if (upIdx === 1) gVec.y = -gMag;
    else gVec.z = -gMag;

    const world = new RAPIER.World(gVec);
    world.integrationParameters.dt = 1 / 60;

    const restitution = opts.restitution ?? 0.28;
    const friction = opts.friction ?? 0.55;

    // Ground slab just below the scene's lowest point along `upAxis`.
    const floorLevelM = (scene.bounds?.min?.[upIdx] ?? 0) * toMeters;
    const spanM = Math.max(4, (scene.bounds?.radius || 1) * toMeters * 25);
    const slabHalf = 0.25;
    const floorPos = [
      (scene.bounds?.center?.[0] ?? 0) * toMeters,
      (scene.bounds?.center?.[1] ?? 0) * toMeters,
      (scene.bounds?.center?.[2] ?? 0) * toMeters,
    ];
    floorPos[upIdx] = floorLevelM - slabHalf;
    const floorHalf = [spanM, spanM, spanM];
    floorHalf[upIdx] = slabHalf;
    const floorRb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(floorPos[0], floorPos[1], floorPos[2]));
    const floorCol = world.createCollider(
      RAPIER.ColliderDesc.cuboid(floorHalf[0], floorHalf[1], floorHalf[2]).setRestitution(restitution).setFriction(friction),
      floorRb,
    );

    const rawBodies = extractBodyGeometries(scene, toMeters, opts.hidden || null);
    const bodies: BodyEntry[] = [];
    const bodyById = new Map<number, BodyEntry>();

    for (const item of rawBodies) {
      const pinned = Boolean(opts.pinnedIds?.has(item.id));
      const desc = pinned ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic();
      desc.setTranslation(item.restCenter[0] * toMeters, item.restCenter[1] * toMeters, item.restCenter[2] * toMeters);
      if (!pinned) desc.setLinearDamping(0.25).setAngularDamping(0.35).setCanSleep(true);
      const rb = world.createRigidBody(desc);

      let colDesc = null;
      if (item.hullPoints.length >= 12) {
        try { colDesc = RAPIER.ColliderDesc.convexHull(item.hullPoints); } catch { colDesc = null; }
      }
      if (!colDesc) {
        colDesc = RAPIER.ColliderDesc.cuboid(item.halfExtents[0], item.halfExtents[1], item.halfExtents[2]);
      }
      colDesc.setRestitution(restitution).setFriction(friction).setDensity(1.2);
      const collider = world.createCollider(colDesc, rb);
      const entry: BodyEntry = { ...item, pinned, rb, collider };
      bodies.push(entry);
      bodyById.set(entry.id, entry);
    }

    // Optional mechanical joints from design controls (hinge / turn -> revolute, slide -> prismatic).
    const jointList = Array.isArray(opts.joints) ? opts.joints : [];
    const anchorBase = bodies.find((b) => b.pinned) || null;
    const mmToM = 0.001 * (toMeters / Math.max(1e-9, unitToMm(scene.unit) / 1000));
    for (const ctl of jointList) {
      if (!ctl || !Array.isArray(ctl.bodies) || !ctl.bodies.length) continue;
      const axisVec = ctl.axis === 'x' ? { x: 1, y: 0, z: 0 } : ctl.axis === 'y' ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
      for (const bId of ctl.bodies) {
        const child = bodyById.get(bId);
        const parentRb = anchorBase && anchorBase.id !== bId ? anchorBase.rb : floorRb;
        const parentCenterM = anchorBase && anchorBase.id !== bId
          ? anchorBase.restCenter.map((v) => v * toMeters)
          : floorPos;
        if (!child || child.pinned) continue;
        try {
          if ((ctl.type === 'hinge' || ctl.type === 'turn') && Array.isArray(ctl.pivot)) {
            const pivotM = [ctl.pivot[0] * mmToM, ctl.pivot[1] * mmToM, ctl.pivot[2] * mmToM];
            const a1 = { x: pivotM[0] - parentCenterM[0], y: pivotM[1] - parentCenterM[1], z: pivotM[2] - parentCenterM[2] };
            const a2 = { x: pivotM[0] - child.restCenter[0] * toMeters, y: pivotM[1] - child.restCenter[1] * toMeters, z: pivotM[2] - child.restCenter[2] * toMeters };
            const jData = RAPIER.JointData.revolute(a1, a2, axisVec);
            if (ctl.type === 'hinge') {
              jData.limitsEnabled = true;
              jData.limits = [(ctl.min - ctl.value) * Math.PI / 180, (ctl.max - ctl.value) * Math.PI / 180];
            }
            world.createImpulseJoint(jData, parentRb, child.rb, true);
          } else if (ctl.type === 'slide') {
            const a1 = { x: child.restCenter[0] * toMeters - parentCenterM[0], y: child.restCenter[1] * toMeters - parentCenterM[1], z: child.restCenter[2] * toMeters - parentCenterM[2] };
            const jData = RAPIER.JointData.prismatic(a1, { x: 0, y: 0, z: 0 }, axisVec);
            jData.limitsEnabled = true;
            jData.limits = [(ctl.min - ctl.value) * mmToM, (ctl.max - ctl.value) * mmToM];
            world.createImpulseJoint(jData, parentRb, child.rb, true);
          }
        } catch { /* ignore unsupported joint constraints */ }
      }
    }

    // Reusable pose buffers + edge-to-corner map so WebGL/WebGPU & floor shadows stay zero-allocation per frame.
    const restPos: Float32Array = scene.positions;
    const restNorm: Float32Array = opts.rest?.normals || new Float32Array(restPos.length);
    const restEdges: Float32Array | null = opts.rest?.edges || null;
    const outPos = new Float32Array(restPos.length);
    const outNorm = new Float32Array(restNorm.length);
    const outEdges = restEdges ? new Float32Array(restEdges.length) : null;
    const { ids: triBodies, names: bodyNames } = bodiesOf(scene);
    const triCount = triBodies.length;

    let edgeCorners: Int32Array | null = null;
    if (restEdges?.length) {
      const eParts = opts.rest?.edgeParts;
      const eCount = restEdges.length / 3;
      let size = 1024;
      while (size < triCount * 6) size *= 2;
      const table = new Int32Array(size).fill(-1);
      const mask = size - 1;
      const cell = Math.max(1e-9, (scene.bounds?.radius || 1) * 1e-5);
      const hash = (x: number, y: number, z: number) => (
        (Math.imul(Math.round(x / cell), 73856093) ^ Math.imul(Math.round(y / cell), 19349663) ^ Math.imul(Math.round(z / cell), 83492791)) & mask
      );
      const find = (x: number, y: number, z: number, part: number, insert: number): number => {
        for (let h = hash(x, y, z), tries = 0; tries < size; h = (h + 1) & mask, tries++) {
          const c = table[h];
          if (c < 0) { if (insert >= 0) table[h] = insert; return -1; }
          if (scene.triParts[(c / 3) | 0] === part && Math.abs(restPos[c * 3] - x) <= cell && Math.abs(restPos[c * 3 + 1] - y) <= cell && Math.abs(restPos[c * 3 + 2] - z) <= cell) return c;
        }
        return -1;
      };
      for (let c = 0; c < triCount * 3; c++) find(restPos[c * 3], restPos[c * 3 + 1], restPos[c * 3 + 2], scene.triParts[(c / 3) | 0], c);
      edgeCorners = new Int32Array(eCount);
      for (let e = 0; e < eCount; e++) edgeCorners[e] = find(restEdges[e * 3], restEdges[e * 3 + 1], restEdges[e * 3 + 2], eParts ? eParts[e] : 0, -1);
    }

    // Per-body rigid transform cache [r00..r22, tx, ty, tz]
    const matTable = new Array<Float64Array | null>(bodyNames.length).fill(null);
    for (const b of bodies) matTable[b.id] = new Float64Array(12);

    function syncTransforms() {
      for (const b of bodies) {
        const m = matTable[b.id]!;
        const t = b.rb.translation();
        const q = b.rb.rotation();
        const x = q.x, y = q.y, z = q.z, w = q.w;
        const xx = x * x, yy = y * y, zz = z * z;
        const xy = x * y, xz = x * z, yz = y * z;
        const wx = w * x, wy = w * y, wz = w * z;
        const r00 = 1 - 2 * (yy + zz), r01 = 2 * (xy - wz), r02 = 2 * (xz + wy);
        const r10 = 2 * (xy + wz), r11 = 1 - 2 * (xx + zz), r12 = 2 * (yz - wx);
        const r20 = 2 * (xz - wy), r21 = 2 * (yz + wx), r22 = 1 - 2 * (xx + yy);
        const cx = b.restCenter[0], cy = b.restCenter[1], cz = b.restCenter[2];
        m[0] = r00; m[1] = r01; m[2] = r02;
        m[3] = r10; m[4] = r11; m[5] = r12;
        m[6] = r20; m[7] = r21; m[8] = r22;
        m[9] = t.x * invMeters - (r00 * cx + r01 * cy + r02 * cz);
        m[10] = t.y * invMeters - (r10 * cx + r11 * cy + r12 * cz);
        m[11] = t.z * invMeters - (r20 * cx + r21 * cy + r22 * cz);
      }
    }

    function buildPose(): { positions: Float32Array; normals: Float32Array; edges: Float32Array | null } {
      syncTransforms();
      for (let t = 0; t < triCount; t++) {
        const m = matTable[triBodies[t]];
        const o = t * 9;
        if (!m) {
          for (let j = 0; j < 9; j++) { outPos[o + j] = restPos[o + j]; outNorm[o + j] = restNorm[o + j]; }
          continue;
        }
        const m0 = m[0], m1 = m[1], m2 = m[2];
        const m3 = m[3], m4 = m[4], m5 = m[5];
        const m6 = m[6], m7 = m[7], m8 = m[8];
        const tx = m[9], ty = m[10], tz = m[11];
        for (let j = o; j < o + 9; j += 3) {
          const px = restPos[j], py = restPos[j + 1], pz = restPos[j + 2];
          outPos[j] = m0 * px + m1 * py + m2 * pz + tx;
          outPos[j + 1] = m3 * px + m4 * py + m5 * pz + ty;
          outPos[j + 2] = m6 * px + m7 * py + m8 * pz + tz;
          const nx = restNorm[j], ny = restNorm[j + 1], nz = restNorm[j + 2];
          outNorm[j] = m0 * nx + m1 * ny + m2 * nz;
          outNorm[j + 1] = m3 * nx + m4 * ny + m5 * nz;
          outNorm[j + 2] = m6 * nx + m7 * ny + m8 * nz;
        }
      }
      if (outEdges && edgeCorners && restEdges) {
        for (let e = 0; e < edgeCorners.length; e++) {
          const c = edgeCorners[e];
          const e3 = e * 3;
          if (c < 0) {
            outEdges[e3] = restEdges[e3]; outEdges[e3 + 1] = restEdges[e3 + 1]; outEdges[e3 + 2] = restEdges[e3 + 2];
          } else {
            const c3 = c * 3;
            outEdges[e3] = outPos[c3]; outEdges[e3 + 1] = outPos[c3 + 1]; outEdges[e3 + 2] = outPos[c3 + 2];
          }
        }
      }
      return { positions: outPos, normals: outNorm, edges: outEdges };
    }

    function setGravity(preset: GravityPreset) {
      const mag = GRAVITY_VALUES[preset];
      world.gravity = {
        x: upIdx === 0 ? -mag : 0,
        y: upIdx === 1 ? -mag : 0,
        z: upIdx === 2 ? -mag : 0,
      };
      for (const b of bodies) if (!b.pinned) b.rb.wakeUp();
    }

    function setMaterial(nextRestitution: number, nextFriction: number) {
      floorCol.setRestitution(nextRestitution);
      floorCol.setFriction(nextFriction);
      for (const b of bodies) {
        b.collider.setRestitution(nextRestitution);
        b.collider.setFriction(nextFriction);
      }
    }

    function dropAll(heightFactor = 0.65) {
      const liftM = Math.max(0.08, (scene.bounds?.size?.[upIdx] || scene.bounds?.radius || 1) * toMeters * heightFactor);
      bodies.forEach((b, idx) => {
        if (b.pinned) return;
        const p = [b.restCenter[0] * toMeters, b.restCenter[1] * toMeters, b.restCenter[2] * toMeters];
        p[upIdx] += liftM + idx * 0.015;
        b.rb.setTranslation({ x: p[0], y: p[1], z: p[2] }, true);
        // Subtle deterministic initial tilt so drops tumble naturally instead of landing dead flat.
        const tilt = 0.14 + (idx % 4) * 0.05;
        const s = Math.sin(tilt * 0.5), c = Math.cos(tilt * 0.5);
        b.rb.setRotation({ x: idx % 2 ? s : 0, y: idx % 2 ? 0 : s, z: 0, w: c }, true);
        b.rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
        b.rb.wakeUp();
      });
    }

    function nudgeAll() {
      const u1 = (upIdx + 1) % 3;
      const u2 = (upIdx + 2) % 3;
      bodies.forEach((b, idx) => {
        if (b.pinned) return;
        const m = Math.max(0.05, b.rb.mass());
        const speed = Math.max(0.6, Math.min(2.8, (scene.bounds?.radius || 1) * toMeters * 4.5));
        const ang = idx * 1.7 + 0.4;
        const imp = [0, 0, 0];
        imp[u1] = Math.cos(ang) * speed * m;
        imp[u2] = Math.sin(ang) * speed * m;
        imp[upIdx] = speed * 0.65 * m;
        b.rb.applyImpulse({ x: imp[0], y: imp[1], z: imp[2] }, true);
        b.rb.applyTorqueImpulse({ x: 0.06 * m, y: -0.05 * m, z: 0.04 * m }, true);
        b.rb.wakeUp();
      });
    }

    function pokeBody(bodyId: number, hitWorldModel: number[], rayDir: number[], strength = 1.6) {
      const b = bodyById.get(bodyId);
      if (!b || b.pinned) return false;
      const m = Math.max(0.05, b.rb.mass());
      const scale = Math.max(0.6, Math.min(3.5, (scene.bounds?.radius || 1) * toMeters * 5)) * strength * m;
      const pt = { x: hitWorldModel[0] * toMeters, y: hitWorldModel[1] * toMeters, z: hitWorldModel[2] * toMeters };
      const imp = { x: rayDir[0] * scale, y: rayDir[1] * scale, z: rayDir[2] * scale };
      b.rb.applyImpulseAtPoint(imp, pt, true);
      b.rb.wakeUp();
      return true;
    }

    /** Pulls a grabbed body smoothly toward `targetModel` (in model units) using damped velocity spring control. */
    function pullBodyToward(bodyId: number, targetModel: number[], localAnchorM: [number, number, number], dt: number) {
      const b = bodyById.get(bodyId);
      if (!b || b.pinned) return false;
      const t = b.rb.translation();
      const q = b.rb.rotation();
      // Rotate localAnchorM by q
      const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
      const ax = localAnchorM[0], ay = localAnchorM[1], az = localAnchorM[2];
      const tx = 2 * (qy * az - qz * ay), ty = 2 * (qz * ax - qx * az), tz = 2 * (qx * ay - qy * ax);
      const rx = ax + qw * tx + (qy * tz - qz * ty);
      const ry = ay + qw * ty + (qz * tx - qx * tz);
      const rz = az + qw * tz + (qx * ty - qy * tx);
      const curX = t.x + rx, curY = t.y + ry, curZ = t.z + rz;
      const goalX = targetModel[0] * toMeters, goalY = targetModel[1] * toMeters, goalZ = targetModel[2] * toMeters;
      const stiffness = Math.min(18, 0.35 / Math.max(0.008, dt));
      const maxVel = Math.max(3, (scene.bounds?.radius || 1) * toMeters * 16);
      let vx = (goalX - curX) * stiffness;
      let vy = (goalY - curY) * stiffness;
      let vz = (goalZ - curZ) * stiffness;
      const spd = Math.hypot(vx, vy, vz);
      if (spd > maxVel) { const s = maxVel / spd; vx *= s; vy *= s; vz *= s; }
      b.rb.setLinvel({ x: vx, y: vy, z: vz }, true);
      const av = b.rb.angvel();
      b.rb.setAngvel({ x: av.x * 0.88, y: av.y * 0.88, z: av.z * 0.88 }, true);
      b.rb.wakeUp();
      return true;
    }

    function worldPointToLocalMeters(bodyId: number, worldModel: number[]): [number, number, number] {
      const b = bodyById.get(bodyId);
      if (!b) return [0, 0, 0];
      const t = b.rb.translation();
      const q = b.rb.rotation();
      const dx = worldModel[0] * toMeters - t.x;
      const dy = worldModel[1] * toMeters - t.y;
      const dz = worldModel[2] * toMeters - t.z;
      // Inverse quaternion rotation (conjugate)
      const qx = -q.x, qy = -q.y, qz = -q.z, qw = q.w;
      const tx = 2 * (qy * dz - qz * dy), ty = 2 * (qz * dx - qx * dz), tz = 2 * (qx * dy - qy * dx);
      return [
        dx + qw * tx + (qy * tz - qz * ty),
        dy + qw * ty + (qz * tx - qx * tz),
        dz + qw * tz + (qx * ty - qy * tx),
      ];
    }

    function step(dtSeconds = 1 / 60) {
      const substeps = Math.max(1, Math.min(3, Math.round(dtSeconds * 60)));
      world.integrationParameters.dt = Math.min(1 / 30, dtSeconds / substeps);
      for (let i = 0; i < substeps; i++) world.step();
    }

    function getBodyTranslationModel(bodyId: number): [number, number, number] | null {
      const b = bodyById.get(bodyId);
      if (!b) return null;
      const t = b.rb.translation();
      return [t.x * invMeters, t.y * invMeters, t.z * invMeters];
    }

    function activeCount(): number {
      let n = 0;
      for (const b of bodies) if (!b.pinned && !b.rb.isSleeping()) n += 1;
      return n;
    }

    function dispose() {
      try { world.free(); } catch { /* already freed */ }
    }

    return {
      world,
      bodies,
      toMeters,
      upIdx,
      step,
      buildPose,
      setGravity,
      setMaterial,
      dropAll,
      nudgeAll,
      pokeBody,
      pullBodyToward,
      worldPointToLocalMeters,
      getBodyTranslationModel,
      activeCount,
      dispose,
    };
  }

  // ---------- Physics "Try It" Drawer & Viewport Controller ----------
  function create(host: PhysicsHost) {
    const { state, drawer, el, pill, ui, schedule, rebuild } = host;
    let rapier: any = null;
    let sim: ReturnType<typeof createSimulation> | null = null;
    let loading = false;
    let loadError = '';
    let playing = false;
    let gravity: GravityPreset = 'earth';
    let restitution = 0.28;
    let friction = 0.55;
    let interact: InteractMode = 'grab';
    let pinnedIds = new Set<number>();
    let lastTick = 0;
    let grab: { bodyId: number; anchorM: [number, number, number]; targetModel: [number, number, number]; planeNormal: [number, number, number]; planeD: number } | null = null;

    const freeSim = () => {
      grab = null;
      playing = false;
      lastTick = 0;
      if (sim) { sim.dispose(); sim = null; }
      if (state.pose && state.physicsActive) {
        state.pose = null;
      }
      state.physicsActive = false;
    };

    async function ensureReady(autoDrop = false): Promise<boolean> {
      const scene = host.scene();
      if (!scene?.triParts?.length) return false;
      if (!rapier) {
        if (loading) return false;
        loading = true;
        loadError = '';
        if (state.panel === 'physics') rebuild();
        try {
          rapier = await loadRapier();
        } catch (err) {
          loadError = (err as Error)?.message || 'Could not load offline Rapier3D physics engine.';
          loading = false;
          if (state.panel === 'physics') rebuild();
          return false;
        }
        loading = false;
      }
      if (!sim) {
        sim = createSimulation(rapier, scene, {
          upAxis: state.upAxis,
          gravityPreset: gravity,
          restitution,
          friction,
          hidden: state.hiddenParts,
          pinnedIds,
          joints: host.jointControls(),
          rest: host.rest(scene),
        });
        state.physicsActive = true;
        if (autoDrop) sim.dropAll();
        state.pose = sim.buildPose();
      }
      if (state.panel === 'physics') rebuild();
      schedule();
      return true;
    }

    const rebuildWorld = (dropAfter = false) => {
      const wasPlaying = playing;
      freeSim();
      void ensureReady(dropAfter).then((ok) => {
        if (ok && (wasPlaying || dropAfter)) {
          playing = true;
          lastTick = 0;
          if (state.panel === 'physics') rebuild();
          schedule();
        }
      });
    };

    const startDrop = async () => {
      const ok = await ensureReady(false);
      if (!ok || !sim) return;
      sim.dropAll();
      playing = true;
      lastTick = 0;
      state.pose = sim.buildPose();
      if (state.panel === 'physics') rebuild();
      host.sync();
      schedule();
    };

    const togglePlay = async () => {
      if (playing) {
        playing = false;
        lastTick = 0;
        if (state.panel === 'physics') rebuild();
        return;
      }
      const ok = await ensureReady(false);
      if (!ok || !sim) return;
      playing = true;
      lastTick = 0;
      if (state.panel === 'physics') rebuild();
      host.sync();
      schedule();
    };

    const reset = () => {
      freeSim();
      host.sync();
      if (state.panel === 'physics') rebuild();
      schedule();
    };

    /** Steps physics in the viewer's RAF loop; returns true while frames should keep ticking. */
    const tick = (now: number): boolean => {
      if (!sim || !playing) { lastTick = 0; return false; }
      const dt = lastTick ? Math.min(0.05, Math.max(1 / 120, (now - lastTick) / 1000)) : 1 / 60;
      lastTick = now;
      if (grab) {
        sim.pullBodyToward(grab.bodyId, grab.targetModel, grab.anchorM, dt);
      }
      sim.step(dt);
      state.pose = sim.buildPose();
      return true;
    };

    /** Direct 3D viewport pointer hooks (active only while the Physics panel is open and sim is live). */
    const isInteractive = () => Boolean(state.panel === 'physics' && sim);

    const onPointerDown = (hit: { part: number; point: number[]; triIdx: number } | null, rayOrigin: number[], rayDir: number[], camFwd: number[]): boolean => {
      if (!sim || state.panel !== 'physics' || !hit) return false;
      const scene = host.scene();
      const bId = scene?.faceRegions && hit.triIdx >= 0 ? bodiesOf(scene).ids[hit.triIdx] : hit.part;
      const body = sim.bodies.find((b) => b.id === bId);
      if (!body || body.pinned) return false;
      if (!playing) { playing = true; lastTick = 0; if (state.panel === 'physics') rebuild(); }
      if (interact === 'poke') {
        sim.pokeBody(bId, hit.point, rayDir, 1.8);
        schedule();
        return true;
      }
      const nLen = Math.hypot(camFwd[0], camFwd[1], camFwd[2]) || 1;
      const pn: [number, number, number] = [camFwd[0] / nLen, camFwd[1] / nLen, camFwd[2] / nLen];
      const d = pn[0] * hit.point[0] + pn[1] * hit.point[1] + pn[2] * hit.point[2];
      grab = {
        bodyId: bId,
        anchorM: sim.worldPointToLocalMeters(bId, hit.point),
        targetModel: [hit.point[0], hit.point[1], hit.point[2]],
        planeNormal: pn,
        planeD: d,
      };
      schedule();
      return true;
    };

    const onPointerMove = (rayOrigin: number[], rayDir: number[]): boolean => {
      if (!grab || !sim) return false;
      const [nx, ny, nz] = grab.planeNormal;
      const denom = nx * rayDir[0] + ny * rayDir[1] + nz * rayDir[2];
      if (Math.abs(denom) > 1e-6) {
        const t = (grab.planeD - (nx * rayOrigin[0] + ny * rayOrigin[1] + nz * rayOrigin[2])) / denom;
        if (t > 0) {
          grab.targetModel = [
            rayOrigin[0] + rayDir[0] * t,
            rayOrigin[1] + rayDir[1] * t,
            rayOrigin[2] + rayDir[2] * t,
          ];
        }
      }
      schedule();
      return true;
    };

    const onPointerUp = (): boolean => {
      if (!grab) return false;
      grab = null;
      return true;
    };

    const autoPinBase = () => {
      const scene = host.scene();
      if (!scene) return;
      const upIdx = Math.max(0, 'xyz'.indexOf(state.upAxis || 'z'));
      const raw = extractBodyGeometries(scene, physicsScaleToMeters(scene), state.hiddenParts);
      if (raw.length < 2) return;
      // Lowest body along upAxis (tie-break by widest footprint) is typically the housing/base.
      let best = raw[0];
      for (const b of raw.slice(1)) {
        const bestFoot = best.halfExtents.reduce((p, v, i) => (i === upIdx ? p : p * v), 1);
        const foot = b.halfExtents.reduce((p, v, i) => (i === upIdx ? p : p * v), 1);
        if (b.min[upIdx] < best.min[upIdx] - 1e-3 || (Math.abs(b.min[upIdx] - best.min[upIdx]) <= 1e-3 && foot > bestFoot)) {
          best = b;
        }
      }
      pinnedIds = new Set([best.id]);
      rebuildWorld(false);
    };

    function build() {
      const scene = host.scene();
      if (!scene?.triParts?.length) return;
      drawer.append(host.head('Try It · Physics'));

      if (!rapier && !loading && !loadError) {
        void ensureReady(false);
      }

      if (loading) {
        ui.hint('Loading offline Rapier3D physics engine…');
        return;
      }
      if (loadError) {
        ui.hint(loadError);
        const retryRow = el('div', 'cad-drawer-pills is-1');
        retryRow.append(pill('Retry', 'Retry loading Rapier3D WASM', () => { loadError = ''; void ensureReady(false); }));
        drawer.append(retryRow);
        return;
      }

      const bodyCount = sim ? sim.bodies.length : bodiesOf(scene).names.length;
      const statusText = playing ? 'Running · 60 Hz' : sim ? 'Paused' : 'Ready';
      const statusRow = el('div', 'cad-kv-list');
      statusRow.append(ui.kv('Engine', `Rapier3D · ${statusText}`, playing ? 'ok' : ''));
      drawer.append(statusRow);

      // Primary transport actions
      const actRow = el('div', 'cad-drawer-pills is-3');
      const playBtn = pill(playing ? 'Pause' : 'Play', playing ? 'Pause physics simulation' : 'Start physics simulation', () => { void togglePlay(); });
      playBtn.classList.add('is-primary');
      playBtn.dataset.physicsAction = 'play';
      const dropBtn = pill('Drop', 'Lift and drop all dynamic bodies onto the floor', () => { void startDrop(); });
      dropBtn.dataset.physicsAction = 'drop';
      const resetBtn = pill('Reset', 'Restore exact rest pose and stop physics', reset);
      resetBtn.dataset.physicsAction = 'reset';
      actRow.append(playBtn, dropBtn, resetBtn);
      drawer.append(actRow);

      const nudgeRow = el('div', 'cad-drawer-pills is-2');
      const nudgeBtn = pill('Nudge', 'Apply a gentle impulse to test stability', async () => {
        const ok = await ensureReady(false);
        if (!ok || !sim) return;
        sim.nudgeAll();
        playing = true; lastTick = 0;
        if (state.panel === 'physics') rebuild();
        schedule();
      });
      nudgeBtn.dataset.physicsAction = 'nudge';
      const pinBaseBtn = pill(pinnedIds.size ? 'Unpin all' : 'Pin base', pinnedIds.size ? 'Make all bodies dynamic' : 'Fix the lowest base part to the floor', () => {
        if (pinnedIds.size) { pinnedIds.clear(); rebuildWorld(false); }
        else autoPinBase();
      });
      pinBaseBtn.dataset.physicsAction = 'pin-base';
      pinBaseBtn.disabled = bodyCount < 2 && !pinnedIds.size;
      nudgeRow.append(nudgeBtn, pinBaseBtn);
      drawer.append(nudgeRow);

      ui.section('Gravity');
      ui.choices(
        [['earth', 'Earth'], ['moon', 'Moon'], ['zero', '0G']],
        gravity,
        (id: string) => {
          gravity = id as GravityPreset;
          sim?.setGravity(gravity);
          if (state.panel === 'physics') rebuild();
          schedule();
        },
        'Gravity',
        3,
      );

      ui.section('Surface & pointer');
      ui.slider('Bounce', Math.round(restitution * 100), { min: 0, max: 90, step: 5 }, (v: number) => `${v}%`, (v: number) => {
        restitution = v / 100;
        sim?.setMaterial(restitution, friction);
      });
      ui.slider('Friction', friction, { min: 0.05, max: 1.2, step: 0.05 }, (v: number) => v.toFixed(2), (v: number) => {
        friction = v;
        sim?.setMaterial(restitution, friction);
      });

      ui.choices(
        [['grab', 'Grab & toss', 'Drag any part in 3D to pull and toss it'], ['poke', 'Poke', 'Click any part to apply an impulse']],
        interact,
        (id: string) => { interact = id as InteractMode; rebuild(); },
        'Pointer',
        2,
      );

      // Per-body pin toggles when multiple bodies exist
      if (sim && sim.bodies.length > 1) {
        ui.section(`Bodies (${sim.bodies.length})`);
        const list = el('div', 'cad-bom cad-physics-bodies');
        for (const b of sim.bodies.slice(0, 40)) {
          const row = el('div', 'cad-build-row');
          const label = el('span', 'cad-physics-body-name');
          const dot = el('i', 'cad-build-dot');
          dot.style.background = b.color;
          label.append(dot, el('span', '', b.name));
          const pin = el('button', `cad-build-tag ${b.pinned ? 'is-pinned' : 'is-dynamic'}`, b.pinned ? 'Fixed' : 'Free');
          pin.type = 'button';
          pin.title = b.pinned ? 'Click to make dynamic' : 'Click to pin fixed in place';
          pin.addEventListener('click', (e) => {
            e.stopPropagation();
            if (pinnedIds.has(b.id)) pinnedIds.delete(b.id);
            else pinnedIds.add(b.id);
            rebuildWorld(false);
          });
          row.append(label, pin);
          list.append(row);
        }
        drawer.append(list);
      }

      ui.hint(interact === 'grab'
        ? 'Drag a part to grab & toss · Drag empty space or right-drag to orbit.'
        : 'Click a part to poke it · Drag empty space or right-drag to orbit.');
    }

    return {
      build,
      tick,
      startDrop,
      togglePlay,
      reset,
      isActive: () => Boolean(sim && state.physicsActive),
      isInteractive,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      stop: () => { playing = false; lastTick = 0; grab = null; },
      dispose: () => { freeSim(); },
    };
  }

  const api = { GRAVITY_VALUES, loadRapier, physicsScaleToMeters, extractBodyGeometries, createSimulation, create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadPhysics = api;
})();
