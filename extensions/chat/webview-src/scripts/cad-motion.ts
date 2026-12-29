// Motion for the 3D viewer: one document of tracks (clip, load, joints, explode, assembly, section, turntable, camera)
// evaluated at any time. The live timeline, the video exporter, the CLI and the GLB writer all read this module, so
// a frame looks the same wherever it is produced. The build appends this to cad-viewer.js.
(() => {
  'use strict';

  type Vec3 = number[];
  /** `ease` shapes the segment that ends at this key; the default is smooth. */
  interface Key { t: number; v: number; ease?: 'smooth' | 'linear' | 'hold' }
  interface CameraKey { t: number; eye: Vec3; target: Vec3; up: Vec3; yfov?: number; ymag?: number; free?: boolean }
  interface MotionTrack {
    type: string;
    name?: string;
    keys?: any[];
    clip?: number | string;
    /** Load: how much the solver's displacement is enlarged on screen. Independent of the load level. */
    scale?: number;
    joint?: 'hinge' | 'slide' | 'turn';
    axis?: 'x' | 'y' | 'z';
    bodies?: number[];
    pivot?: number[];
    min?: number;
    max?: number;
    amount?: number;
    order?: number[];
    distance?: number;
    sign?: number;
    turns?: number;
    recorded?: boolean;
  }
  interface MotionDoc { version: 1; name: string; duration: number; tracks: MotionTrack[]; markers: { t: number; label: string; bad?: boolean }[] }
  interface MotionFrame {
    time: number;
    clip: { index: number; time: number } | null;
    load: number | null;
    loadScale: number;
    joints: { track: MotionTrack; value: number }[];
    explode: { axis: string; amount: number } | null;
    /** Per body: 0 = not placed yet, 1 = in place, between = travelling. */
    assemble: { track: MotionTrack; progress: Float32Array; current: number } | null;
    turn: number;
    section: { axis: string; sign: number; at: number } | null;
    camera: CameraKey | null;
    /** Share of the machine time of a G-code program. */
    program: number | null;
  }

  const MAX_SECONDS = 120;
  const TRACK_TYPES = ['clip', 'load', 'joint', 'explode', 'assemble', 'section', 'turntable', 'camera', 'program'];
  const analysis = () => (globalThis as any).cadAnalysis;
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
  const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => finite(n) && Math.abs(n) < 1e9);

  // ---------- Document ----------
  /** Checks an untrusted document (a file, or JSON an agent wrote) and returns a clean copy sorted by time. */
  function cleanDoc(input: any, scene: any): MotionDoc {
    const fail = (why: string): never => { throw new Error(`Motion file: ${why}`); };
    if (!input || typeof input !== 'object' || !Array.isArray(input.tracks)) fail('expected { "duration": seconds, "tracks": [...] }.');
    if (input.tracks.length > 40) fail('at most 40 tracks.');
    const duration = Number(input.duration ?? 4);
    if (!(duration >= 0.1 && duration <= MAX_SECONDS)) fail(`duration must be 0.1 to ${MAX_SECONDS} seconds.`);
    const bodies = scene ? bodiesOf(scene).names.length : Infinity;
    const validBody = (i: unknown) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < bodies;
    const single = new Set<string>();
    const tracks = input.tracks.map((raw: any, n: number) => {
      const at = `track ${n + 1}`;
      if (!TRACK_TYPES.includes(raw?.type)) fail(`${at} has an unknown type. Use ${TRACK_TYPES.join(', ')}.`);
      const type: string = raw.type;
      if (type !== 'joint') { if (single.has(type)) fail(`only one ${type} track is allowed.`); single.add(type); }
      const out: MotionTrack = { type };
      if (typeof raw.name === 'string' && raw.name.trim()) out.name = raw.name.trim().slice(0, 40);
      if (raw.axis !== undefined) { if (!['x', 'y', 'z'].includes(raw.axis)) fail(`${at} axis must be x, y or z.`); out.axis = raw.axis; }
      for (const key of ['scale', 'amount', 'distance', 'turns', 'min', 'max'] as const) if (raw[key] !== undefined) { if (!finite(raw[key]) || Math.abs(raw[key]) > 1e6) fail(`${at} ${key} must be a number.`); out[key] = raw[key]; }
      if (raw.sign !== undefined) out.sign = raw.sign < 0 ? -1 : 1;
      if (raw.recorded) out.recorded = true;
      if (type === 'camera') {
        if (!Array.isArray(raw.keys) || !raw.keys.length || raw.keys.length > 4000) fail(`${at} needs 1 to 4000 camera keys.`);
        out.keys = raw.keys.map((k: any) => {
          if (!finite(k?.t) || !isVec(k.eye) || !isVec(k.target) || len(sub(k.target, k.eye)) < 1e-9) fail(`${at}: every camera key needs t, eye and a different target.`);
          const ortho = finite(k.ymag) && k.ymag > 0;
          return { t: clamp(k.t, 0, duration), eye: [...k.eye], target: [...k.target], up: isVec(k.up) && len(k.up) > 1e-6 ? unit(k.up) : [0, 0, 1],
            ...(ortho ? { ymag: k.ymag } : { yfov: finite(k.yfov) ? clamp(k.yfov, 0.02, 2.8) : 0.6 }), ...(k.free ? { free: true } : {}) };
        });
      } else if (raw.keys !== undefined) {
        if (!Array.isArray(raw.keys) || !raw.keys.length || raw.keys.length > 2000) fail(`${at} needs 1 to 2000 keys.`);
        out.keys = raw.keys.map((k: any) => {
          if (!finite(k?.t) || !finite(k?.v) || Math.abs(k.v) > 1e6) fail(`${at}: every key needs numbers t and v.`);
          return { t: clamp(k.t, 0, duration), v: k.v, ...(['linear', 'hold'].includes(k.ease) ? { ease: k.ease } : {}) };
        });
      } else if (['joint', 'section'].includes(type)) fail(`${at} needs keys.`);
      out.keys?.sort((a, b) => a.t - b.t);
      if (type === 'clip') out.clip = typeof raw.clip === 'string' || Number.isInteger(raw.clip) ? raw.clip : 0;
      if (type === 'joint') {
        if (!['hinge', 'slide', 'turn'].includes(raw.joint)) fail(`${at} joint must be hinge, slide or turn.`);
        if (!out.axis) fail(`${at} needs an axis.`);
        if (!Array.isArray(raw.bodies) || !raw.bodies.length || !raw.bodies.every(validBody)) fail(`${at} names a body that is not in this model.`);
        if (raw.joint !== 'slide' && !isVec(raw.pivot)) fail(`${at} needs a pivot in mm.`);
        out.joint = raw.joint; out.bodies = [...new Set<number>(raw.bodies)];
        if (raw.pivot) out.pivot = [...raw.pivot];
        // End stops hold for keys from a file as well as for the sliders.
        for (const k of out.keys!) k.v = clamp(k.v, out.min ?? -Infinity, out.max ?? Infinity);
      }
      if (type === 'assemble' && raw.order !== undefined) {
        if (!Array.isArray(raw.order) || !raw.order.length || new Set(raw.order).size !== raw.order.length || !raw.order.every(validBody)) fail(`${at} order must list each body index at most once.`);
        out.order = [...raw.order];
      }
      return out;
    });
    const markers = (Array.isArray(input.markers) ? input.markers : []).slice(0, 200).filter((m: any) => finite(m?.t) && typeof m.label === 'string')
      .map((m: any) => ({ t: clamp(m.t, 0, duration), label: m.label.slice(0, 80), ...(m.bad ? { bad: true } : {}) }));
    return { version: 1, name: typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 60) : 'Motion', duration, tracks, markers };
  }

  const trackOf = (doc: MotionDoc | null, type: string) => doc?.tracks.find((t) => t.type === type) || null;

  /** Stretches every key with the length, so a slower film keeps its shape. */
  function setDuration(doc: MotionDoc, seconds: number) {
    const next = clamp(seconds, 0.1, MAX_SECONDS), k = next / doc.duration;
    for (const track of doc.tracks) for (const key of track.keys || []) key.t *= k;
    for (const m of doc.markers) m.t *= k;
    doc.duration = next;
  }

  /** What this model can show: a load needs a solver result, joints need more than one body. */
  function available(scene: any): Record<string, boolean> {
    const surface = Boolean(scene?.triParts?.length), many = surface && !scene.rig && !scene.fea && !scene.cloud && bodiesOf(scene).names.length > 1;
    return { clip: Boolean(scene?.rig?.clips?.length), load: Boolean(scene?.fea?.vectors), joint: many, explode: many, assemble: many, section: surface && !scene.rig, turntable: true, camera: true, program: Boolean(scene?.toolpath) };
  }

  const LOAD_SHAPES: Record<string, (d: number, peak: number) => Key[]> = {
    ramp: (d, v) => [{ t: 0, v: 0 }, { t: d * 0.85, v }, { t: d, v }],
    cycle: (d, v) => [{ t: 0, v: 0 }, { t: d * 0.42, v }, { t: d * 0.58, v }, { t: d, v: 0 }],
    oscillate: (d, v) => Array.from({ length: 9 }, (_, i) => ({ t: d * i / 8, v: i % 2 ? (i % 4 === 1 ? v : -v) : 0 })),
  };

  /** A ready-made track. `duration` is the document length it has to fill. */
  function preset(type: string, scene: any, duration: number, opts: Record<string, any> = {}): MotionTrack {
    const d = duration;
    if (type === 'clip') return { type, clip: opts.clip ?? 0 };
    if (type === 'load') return { type, scale: opts.scale ?? restScale(scene), keys: LOAD_SHAPES[opts.shape || 'cycle'](d, opts.peak ?? 1) };
    if (type === 'explode') return { type, ...(opts.axis ? { axis: opts.axis } : {}), keys: [{ t: 0, v: 0 }, { t: d * 0.4, v: opts.amount ?? 1 }, { t: d * 0.6, v: opts.amount ?? 1 }, { t: d, v: 0 }] };
    if (type === 'assemble') return { type, ...(opts.axis ? { axis: opts.axis } : {}), order: opts.order || bodiesOf(scene).names.map((_: string, i: number) => i), sign: opts.sign || 1 };
    if (type === 'section') return { type, axis: opts.axis || 'x', sign: opts.sign || 1, keys: [{ t: 0, v: 1 }, { t: d * 0.5, v: 0.4 }, { t: d, v: 1 }] };
    if (type === 'turntable') return { type, turns: opts.turns ?? 1 };
    if (type === 'camera') return { type, keys: opts.keys || [] };
    if (type === 'program') return { type };
    throw new Error(`No preset for ${type}.`);
  }

  /** Joint tracks from the viewer's design controls: out to the limit and back. Values are travel from the modelled pose. */
  function jointsFromControls(controls: any[], duration: number): MotionTrack[] {
    return controls.filter((c) => c.type !== 'stretch').map((c) => {
      const min = c.min - c.value, max = c.max - c.value;
      const reach = Math.abs(max) >= Math.abs(min) ? max : min;
      const goal = c.type === 'slide' ? reach : clamp(reach, -90, 90);
      return { type: 'joint', joint: c.type, name: c.name, axis: c.axis, bodies: [...c.bodies], ...(c.pivot ? { pivot: [...c.pivot] } : {}), min, max,
        keys: [{ t: 0, v: 0 }, { t: duration / 2, v: goal }, { t: duration, v: 0 }] };
    });
  }

  function defaultDoc(scene: any, opts: Record<string, any> = {}): MotionDoc {
    const can = available(scene);
    const type = opts.type || (can.program ? 'program' : can.clip ? 'clip' : can.load ? 'load' : can.explode ? 'explode' : 'turntable');
    if (!can[type]) throw new Error(`This model has nothing to show for "${type}".`);
    const clip = type === 'clip' ? scene.rig.clips[clipIndex(scene, opts.clip ?? 0)] : null;
    const steps = type === 'assemble' ? bodiesOf(scene).names.length : 0;
    const duration = clamp(opts.duration ?? (clip ? clip.duration : steps ? 1 + steps * 0.9 : type === 'load' ? 4 : type === 'program' ? clamp(scene.toolpath.times[scene.toolpath.count], 4, 24) : 6), 0.1, MAX_SECONDS);
    return { version: 1, name: opts.name || clip?.name || { load: 'Load', explode: 'Exploded view', assemble: 'Assembly', turntable: 'Turntable', program: 'Program' }[type] || 'Motion', duration, tracks: [preset(type, scene, duration, opts)], markers: [] };
  }

  function clipIndex(scene: any, wanted: number | string): number {
    const clips = scene?.rig?.clips || [];
    if (typeof wanted === 'number') return clips[wanted] ? wanted : 0;
    return Math.max(0, clips.findIndex((c: any) => c.name.toLowerCase() === wanted.toLowerCase()));
  }

  // ---------- Evaluation ----------
  function sampleKeys(keys: Key[] | undefined, t: number, fallback = 0): number {
    if (!keys?.length) return fallback;
    if (t <= keys[0].t) return keys[0].v;
    for (let i = 1; i < keys.length; i++) {
      const b = keys[i];
      if (t >= b.t) continue;
      const a = keys[i - 1], u = (t - a.t) / Math.max(1e-9, b.t - a.t);
      return b.ease === 'hold' ? a.v : a.v + (b.v - a.v) * (b.ease === 'linear' ? u : smooth(u));
    }
    return keys[keys.length - 1].v;
  }

  /** Cubic through neighbouring keys. A posed path eases in and out at its ends; a recorded one keeps its speed. */
  function hermite(keys: CameraKey[], i: number, u: number, get: (k: CameraKey) => number[], keepSpeed: boolean): number[] {
    const a = keys[i], b = keys[i + 1], h = b.t - a.t, pa = get(a), pb = get(b);
    const before = keys[i - 1], after = keys[i + 2];
    const u2 = u * u, u3 = u2 * u;
    const pPrev = before && get(before), pNext = after && get(after);
    return pa.map((v, c) => {
      const straight = (pb[c] - v) / Math.max(1e-9, h);
      const ma = pPrev ? (pb[c] - pPrev[c]) / Math.max(1e-9, b.t - before.t) : keepSpeed ? straight : 0;
      const mb = pNext ? (pNext[c] - v) / Math.max(1e-9, after.t - a.t) : keepSpeed ? straight : 0;
      return (2 * u3 - 3 * u2 + 1) * v + (u3 - 2 * u2 + u) * h * ma + (3 * u2 - 2 * u3) * pb[c] + (u3 - u2) * h * mb;
    });
  }
  function slerp(a: Vec3, b: Vec3, u: number, up: Vec3): Vec3 {
    const d = clamp(dot(a, b), -1, 1), angle = Math.acos(d);
    // Opposite directions have no unique path between them: go around the up axis, never over the top.
    const side = d < -0.9995 ? unit(cross(up, a)) : unit(sub(b, a.map((v) => v * d)));
    return angle < 1e-6 ? a : add(a.map((v) => v * Math.cos(angle * u)), side, Math.sin(angle * u));
  }
  function sampleCamera(track: MotionTrack, t: number): CameraKey | null {
    const keys: CameraKey[] = track.keys || [];
    if (!keys.length) return null;
    if (keys.length === 1 || t <= keys[0].t) return keys[0];
    if (t >= keys[keys.length - 1].t) return keys[keys.length - 1];
    let i = 0;
    while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
    const a = keys[i], b = keys[i + 1], u = (t - a.t) / Math.max(1e-9, b.t - a.t), keep = Boolean(track.recorded);
    const dirOf = (k: CameraKey) => unit(sub(k.eye, k.target));
    const across = (get: (k: CameraKey) => number[]) => hermite(keys, i, u, get, keep);
    const wide = dot(dirOf(a), dirOf(b)) < 0.2;
    const up = unit(across((k) => k.up));
    const dir = wide ? slerp(dirOf(a), dirOf(b), keep ? u : smooth(u), up) : unit(across(dirOf));
    const dist = Math.exp(across((k) => [Math.log(len(sub(k.eye, k.target)))])[0]);
    // Views around an object swing on an arc about the target, so the camera never cuts through the part.
    const free = a.free || b.free;
    const target = free ? null : across((k) => k.target);
    const eye = free ? across((k) => k.eye) : add(target!, dir, dist);
    const ortho = Boolean(a.ymag);
    const lens = ortho ? { ymag: b.ymag ? Math.exp(across((k) => [Math.log(k.ymag || a.ymag!)])[0]) : a.ymag } : { yfov: across((k) => [k.yfov || a.yfov!])[0] };
    return { t, eye, target: target || add(eye, dir, -dist), up, ...lens, ...(free ? { free: true } : {}) };
  }

  function evaluate(doc: MotionDoc, time: number, scene: any): MotionFrame {
    const t = clamp(time, 0, doc.duration);
    const frame: MotionFrame = { time: t, clip: null, load: null, loadScale: 1, joints: [], explode: null, assemble: null, turn: 0, section: null, camera: null, program: null };
    for (const track of doc.tracks) {
      if (track.type === 'clip') {
        const index = clipIndex(scene, track.clip ?? 0), length = scene?.rig?.clips?.[index]?.duration;
        if (length) frame.clip = { index, time: t >= length ? (t % length || length) : t };
      } else if (track.type === 'load') { frame.load = sampleKeys(track.keys, t, 1); frame.loadScale = track.scale ?? restScale(scene); }
      else if (track.type === 'joint') frame.joints.push({ track, value: sampleKeys(track.keys, t) });
      else if (track.type === 'explode') frame.explode = { axis: track.axis || '', amount: Math.max(0, sampleKeys(track.keys, t)) * (track.amount ?? 1) };
      else if (track.type === 'turntable') frame.turn = (t / doc.duration) * Math.PI * 2 * (track.turns ?? 1);
      else if (track.type === 'section') frame.section = { axis: track.axis || 'x', sign: track.sign || 1, at: clamp(sampleKeys(track.keys, t, 1), 0, 1) };
      else if (track.type === 'camera') frame.camera = sampleCamera(track, t);
      else if (track.type === 'program') frame.program = track.keys?.length ? clamp(sampleKeys(track.keys, t), 0, 1) : t / doc.duration;
      else if (track.type === 'assemble') {
        const count = bodiesOf(scene).names.length, order = track.order || Array.from({ length: count }, (_, i) => i);
        const progress = new Float32Array(count).fill(1);
        // The first body is already there, and the last tenth shows the finished assembly.
        const slot = order.length > 1 ? doc.duration * 0.9 / (order.length - 1) : doc.duration;
        let current = 0;
        order.forEach((body, i) => {
          if (!i) return;
          const p = clamp((t - (i - 1) * slot) / (slot * 0.8), 0, 1);
          progress[body] = p <= 0 ? 0 : 1 - Math.pow(1 - p, 3);
          if (p > 0) current = i;
        });
        frame.assemble = { track, progress, current: t >= doc.duration * 0.9 ? -1 : current };
      }
    }
    return frame;
  }

  // ---------- Pose ----------
  const bodiesOf = (scene: any): { ids: Int32Array; names: string[] } => analysis().bodiesOf(scene);
  const restScale = (scene: any): number => { const s = scene?.fea?.meta?.deformation_scale; return finite(s) ? s : 1; };
  /** Row-major 3×3 plus offset; `null` leaves the body where it was modelled. */
  type Rigid = Float64Array | null;

  /** Where every body sits in this frame. Joints apply in list order, so list a chain from its tip to its base. */
  function bodyTransforms(scene: any, frame: MotionFrame, fallbackAxis = 'z'): { rigid: Rigid[]; hidden: Uint8Array } {
    const { names } = bodiesOf(scene), k = analysis().unitToMm(scene.unit), rigid: Rigid[] = names.map(() => null), hidden = new Uint8Array(names.length);
    const own = (b: number) => (rigid[b] ||= Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]));
    for (const { track, value } of frame.joints) {
      if (!value) continue;
      const a = 'xyz'.indexOf(track.axis!), b = (a + 1) % 3, c = (a + 2) % 3;
      const rad = value * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
      for (const body of track.bodies!) {
        const m = own(body);
        if (track.joint === 'slide') { m[9 + a] += value / k; continue; }
        for (let col = 0; col < 3; col++) { const p = m[b * 3 + col], q = m[c * 3 + col]; m[b * 3 + col] = p * cos - q * sin; m[c * 3 + col] = p * sin + q * cos; }
        const px = track.pivot![b] / k, py = track.pivot![c] / k, u = m[9 + b] - px, v = m[9 + c] - py;
        m[9 + b] = px + u * cos - v * sin; m[9 + c] = py + u * sin + v * cos;
      }
    }
    if (frame.assemble) {
      const { track, progress } = frame.assemble, a = 'xyz'.indexOf(track.axis || fallbackAxis);
      const reach = track.distance ? track.distance / k : Math.max(scene.bounds.size[a], scene.bounds.radius) * 0.9;
      progress.forEach((p, body) => {
        if (p <= 0) hidden[body] = 1;
        else if (p < 1) own(body)[9 + a] += (1 - p) * reach * (track.sign || 1);
      });
    }
    return { rigid, hidden };
  }

  /** Poses one scene again and again into the same buffers. `rest` carries the normals and edges the renderer draws. */
  function createPoser(scene: any, rest: { normals: Float32Array; edges?: Float32Array; edgeParts?: Float32Array; fallbackAxis?: string }) {
    let positions: Float32Array | null = null, normals: Float32Array | null = null, edges: Float32Array | null = null, corners: Int32Array | null = null;
    const n = scene.triParts.length;

    /** For every edge end, one triangle corner at the same place: edges then follow any pose for a lookup each. */
    const edgeCorners = (): Int32Array => {
      if (corners) return corners;
      const E = rest.edges!, parts = rest.edgeParts, P = scene.positions, count = E.length / 3;
      let size = 1024;
      while (size < n * 6) size *= 2;
      const table = new Int32Array(size).fill(-1), mask = size - 1;
      const cell = Math.max(1e-9, scene.bounds.radius * 1e-5);
      const hash = (x: number, y: number, z: number) => (Math.imul(Math.round(x / cell), 73856093) ^ Math.imul(Math.round(y / cell), 19349663) ^ Math.imul(Math.round(z / cell), 83492791)) & mask;
      const find = (x: number, y: number, z: number, part: number, insert: number): number => {
        for (let h = hash(x, y, z), tries = 0; tries < size; h = (h + 1) & mask, tries++) {
          const c = table[h];
          if (c < 0) { if (insert >= 0) table[h] = insert; return -1; }
          if (scene.triParts[(c / 3) | 0] === part && Math.abs(P[c * 3] - x) <= cell && Math.abs(P[c * 3 + 1] - y) <= cell && Math.abs(P[c * 3 + 2] - z) <= cell) return c;
        }
        return -1;
      };
      for (let c = 0; c < n * 3; c++) find(P[c * 3], P[c * 3 + 1], P[c * 3 + 2], scene.triParts[(c / 3) | 0], c);
      corners = new Int32Array(count);
      for (let e = 0; e < count; e++) corners[e] = find(E[e * 3], E[e * 3 + 1], E[e * 3 + 2], parts ? parts[e] : 0, -1);
      return corners;
    };

    return {
      scene,
      pose(frame: MotionFrame): { positions: Float32Array; normals: Float32Array; edges: Float32Array | null } | null {
        if (frame.clip) {
          const reuse = positions ? { positions, normals: scene.vertexNormals ? normals : null } : undefined;
          const raw = (globalThis as any).cadParsers.poseRig(scene, frame.clip.index, frame.clip.time, reuse);
          if (!raw) return null;
          positions = raw.positions;
          normals = raw.normals || flatNormals(raw.positions, normals);
          return { positions: positions!, normals: normals!, edges: null };
        }
        const { rigid, hidden } = bodyTransforms(scene, frame, rest.fallbackAxis), loaded = frame.load !== null && scene.fea?.vectors;
        if (!loaded && !rigid.some(Boolean) && !hidden.some(Boolean)) return null;
        positions ||= new Float32Array(scene.positions.length);
        normals ||= new Float32Array(rest.normals.length);
        const P = scene.positions, N = rest.normals, outP = positions, outN = normals;
        if (loaded) {
          // Solver files store the shape already enlarged by its own scale; go back to the unloaded part first.
          const U: Float32Array = scene.fea.vectors, k = frame.load! * frame.loadScale - restScale(scene);
          for (let i = 0; i < P.length; i++) outP[i] = P[i] + U[i] * k;
          bendNormals(P, outP, N, outN);
        } else {
          const { ids } = bodiesOf(scene);
          for (let t = 0; t < n; t++) {
            const m = rigid[ids[t]], o = t * 9;
            if (hidden[ids[t]]) { for (let j = 0; j < 9; j++) { outP[o + j] = P[o]; outN[o + j] = N[o + j]; } continue; }
            if (!m) { for (let j = 0; j < 9; j++) { outP[o + j] = P[o + j]; outN[o + j] = N[o + j]; } continue; }
            for (let j = o; j < o + 9; j += 3) {
              const x = P[j], y = P[j + 1], z = P[j + 2], a = N[j], b = N[j + 1], c = N[j + 2];
              for (let r = 0; r < 3; r++) {
                outP[j + r] = m[r * 3] * x + m[r * 3 + 1] * y + m[r * 3 + 2] * z + m[9 + r];
                outN[j + r] = m[r * 3] * a + m[r * 3 + 1] * b + m[r * 3 + 2] * c;
              }
            }
          }
        }
        let posedEdges: Float32Array | null = null;
        if (rest.edges?.length) {
          const map = edgeCorners();
          edges ||= new Float32Array(rest.edges.length);
          for (let e = 0; e < map.length; e++) {
            const c = map[e];
            for (let j = 0; j < 3; j++) edges[e * 3 + j] = c < 0 ? rest.edges[e * 3 + j] : outP[c * 3 + j];
          }
          posedEdges = edges;
        }
        // A new wrapper each time tells the renderer and the picker that the buffers changed.
        return { positions: outP, normals: outN, edges: posedEdges };
      },
    };
  }

  function faceNormal(p: Float32Array, o: number, out: number[]) {
    const ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2], bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2];
    const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    out[0] = x * inv; out[1] = y * inv; out[2] = z * inv;
  }
  function flatNormals(p: Float32Array, reuse: Float32Array | null): Float32Array {
    const out = reuse?.length === p.length ? reuse : new Float32Array(p.length), f = [0, 0, 0];
    for (let o = 0; o < p.length; o += 9) { faceNormal(p, o, f); for (let j = 0; j < 9; j++) out[o + j] = f[j % 3]; }
    return out;
  }
  /** Smooth shading survives a deformation: each corner normal turns by as much as its triangle did. */
  function bendNormals(before: Float32Array, after: Float32Array, N: Float32Array, out: Float32Array) {
    const a = [0, 0, 0], b = [0, 0, 0];
    for (let o = 0; o < before.length; o += 9) {
      faceNormal(before, o, a); faceNormal(after, o, b);
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      for (let j = o; j < o + 9; j += 3) {
        const x = N[j] + dx, y = N[j + 1] + dy, z = N[j + 2] + dz, inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
        out[j] = x * inv; out[j + 1] = y * inv; out[j + 2] = z * inv;
      }
    }
  }

  /** One fixed box around the whole movement, so the picture never jumps and nothing leaves it. */
  function motionBounds(scene: any, doc: MotionDoc, poser: ReturnType<typeof createPoser>, offsetsAt: (axis: string, amount: number) => { ids: Int32Array; offsets: Float32Array } | null) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const moving = doc.tracks.some((t) => ['clip', 'load', 'joint', 'explode', 'assemble'].includes(t.type));
    if (!moving || !scene.triParts.length) return null;
    const times = new Set<number>();
    for (let i = 0; i <= 12; i++) times.add(doc.duration * i / 12);
    for (const track of doc.tracks) if (track.type !== 'camera' && (track.keys?.length || 0) <= 40) for (const k of track.keys || []) times.add(k.t);
    const step = Math.max(1, Math.floor(scene.triParts.length / 60000));
    for (const t of times) {
      const frame = evaluate(doc, t, scene), p = poser.pose(frame)?.positions || scene.positions;
      const spread = frame.explode?.amount ? offsetsAt(frame.explode.axis, frame.explode.amount) : null;
      for (let tri = 0; tri < scene.triParts.length; tri += step) {
        const g = spread ? spread.ids[tri] * 3 : 0;
        for (let j = 0; j < 9; j++) { const c = j % 3, v = p[tri * 9 + j] + (spread ? spread.offsets[g + c] : 0); if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
      }
    }
    return { center: lo.map((v, i) => (v + hi[i]) / 2), radius: Math.max(1e-4, len(sub(hi, lo)) / 2), min: lo, max: hi };
  }

  /** Runs the clearance check through the movement. Contacts the model has at rest are listed apart, not as collisions. */
  async function checkMotion(scene: any, doc: MotionDoc, poser: ReturnType<typeof createPoser>, { samples = 24, gap = 0.2, signal = null as any, onProgress = null as any } = {}) {
    const A = analysis(), hits: { t: number; parts: string; area: number }[] = [];
    const at = async (t: number, share: (p: number) => void) => {
      const pose = poser.pose(evaluate(doc, t, scene)), { hidden } = bodyTransforms(scene, evaluate(doc, t, scene), 'z');
      const positions = pose ? new Float32Array(pose.positions) : scene.positions, normals = new Float32Array(scene.triParts.length * 3), f = [0, 0, 0];
      for (let i = 0; i < scene.triParts.length; i++) { faceNormal(positions, i * 9, f); normals.set(f, i * 3); }
      const parts = new Set<number>(), { ids } = bodiesOf(scene);
      if (hidden.some(Boolean)) for (let i = 0; i < ids.length; i++) if (hidden[ids[i]]) parts.add(scene.triParts[i]);
      return A.clearanceMap({ ...scene, positions, normals, _bvh: null, _pickBvh: null, _bodies: bodiesOf(scene) }, { gap, hidden: parts, signal, onProgress: share });
    };
    const modelled = new Map<string, { area: number; depth: number }>(), resting = new Set<string>();
    const base = await A.clearanceMap({ ...scene, _bvh: null, _bodies: bodiesOf(scene) }, { gap, signal });
    for (const o of base.stats.interference) modelled.set(o.parts, o);
    for (const o of base.stats.touching) resting.add(o.parts);
    let tightest = Infinity, tightestAt = 0;
    for (let i = 0; i <= samples; i++) {
      const t = doc.duration * i / samples, result = await at(t, (p) => onProgress?.((i + p) / (samples + 1)));
      // Rotating a pin in its hole changes the overlap a little; only clear growth is a new collision.
      for (const o of result.stats.interference) if (o.area > (modelled.get(o.parts)?.area || 0) * 1.25 + 0.05 || o.depth > (modelled.get(o.parts)?.depth || 0) * 1.25 + 0.02) hits.push({ t, parts: o.parts, area: o.area });
      for (const g of result.stats.tight) if (g.gap < tightest) { tightest = g.gap; tightestAt = t; }
      for (const c of result.stats.touching) if (tightest > 0 && !resting.has(c.parts) && !modelled.has(c.parts)) { tightest = 0; tightestAt = t; }
    }
    const ranges: { from: number; to: number; parts: string }[] = [], stepSize = doc.duration / samples;
    for (const h of hits) {
      const open = ranges.find((r) => r.parts === h.parts && h.t - r.to <= stepSize * 1.01);
      if (open) open.to = h.t; else ranges.push({ from: h.t, to: h.t, parts: h.parts });
    }
    return { ranges, atRest: [...modelled.keys()], tightest: Number.isFinite(tightest) ? { gap: tightest, t: tightestAt } : null, samples: samples + 1, step: stepSize };
  }

  // ---------- Camera ----------
  /** Thins a recording to the keys that matter: a key goes when the path without it stays within the tolerance. */
  function simplifyPath(samples: CameraKey[], tolerance: number): CameraKey[] {
    if (samples.length < 3) return samples;
    const n = samples.length;
    // Hand-held input arrives in steps; a short average removes them before keys are chosen.
    const soft = samples.map((s, i) => {
      if (!i || i === n - 1) return s;
      const near = samples.slice(Math.max(0, i - 2), i + 3), mean = (get: (k: CameraKey) => Vec3) => near.reduce((sum, k) => add(sum, get(k), 1 / near.length), [0, 0, 0] as Vec3);
      const eye = mean((k) => k.eye);
      return { ...s, eye, target: add(eye, unit(mean((k) => unit(sub(k.target, k.eye)))), len(sub(s.target, s.eye))) };
    });
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      let worst = 0, at = -1;
      for (let i = a + 1; i < b; i++) {
        const u = (soft[i].t - soft[a].t) / Math.max(1e-9, soft[b].t - soft[a].t);
        const eye = add(soft[a].eye, sub(soft[b].eye, soft[a].eye), u), look = add(soft[a].target, sub(soft[b].target, soft[a].target), u);
        const e = Math.max(len(sub(eye, soft[i].eye)), len(sub(look, soft[i].target)));
        if (e > worst) { worst = e; at = i; }
      }
      if (worst > tolerance && at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    return soft.filter((_, i) => keep[i]);
  }

  const toDisplay = (p: Vec3, up: string): Vec3 => { const w = 'xyz'.indexOf(up); return [p[(w + 1) % 3], p[(w + 2) % 3], p[w]]; };
  const fromDisplay = (d: Vec3, up: string): Vec3 => { const w = 'xyz'.indexOf(up), out = [0, 0, 0]; out[(w + 1) % 3] = d[0]; out[(w + 2) % 3] = d[1]; out[w] = d[2]; return out; };

  interface FlyState { eye: Vec3; yaw: number; pitch: number; yfov: number; fall: number }
  const flyForward = (f: FlyState, up: string) => fromDisplay([-Math.sin(f.yaw) * Math.cos(f.pitch), Math.cos(f.yaw) * Math.cos(f.pitch), -Math.sin(f.pitch)], up);
  /**
   * Moves a first-person camera. `cast(origin, dir, max)` returns the distance to the model; walking uses it for the
   * ground and for walls, flying passes through everything.
   */
  function stepFly(f: FlyState, keys: Set<string>, dt: number, opts: { speed: number; up: string; walk?: boolean; height?: number; cast?: (o: Vec3, d: Vec3, max: number) => number }): boolean {
    const down = (...names: string[]) => names.some((n) => keys.has(n)), side = Number(down('d', 'arrowright')) - Number(down('a', 'arrowleft'));
    const ahead = Number(down('w', 'arrowup')) - Number(down('s', 'arrowdown')), rise = Number(down('e', ' ')) - Number(down('q', 'c'));
    const upVec = fromDisplay([0, 0, 1], opts.up), look = flyForward(f, opts.up), right = unit(cross(look, upVec));
    const forward = opts.walk ? unit(cross(upVec, right)) : look;
    let move: Vec3 = add(add([0, 0, 0], forward, ahead), right, side);
    if (!opts.walk) move = add(move, upVec, rise);
    const pace = opts.speed * (down('shift') ? 3 : 1) * dt;
    let moved = false;
    if (len(move) > 1e-6) {
      const dir = unit(move);
      let reach = pace;
      if (opts.walk && opts.cast) {
        // Knee height, so a step or kerb does not stop the walk but a wall does.
        const knee = add(f.eye, upVec, -(opts.height || 1) * 0.6), room = Math.min(opts.cast(f.eye, dir, 1e9), opts.cast(knee, dir, 1e9));
        reach = Math.min(pace, Math.max(0, room - (opts.height || 1) * 0.2));
      }
      if (reach > 0) { f.eye = add(f.eye, dir, reach); moved = true; }
    }
    if (opts.walk && opts.cast) {
      const h = opts.height || 1, ground = opts.cast(f.eye, upVec.map((v) => -v), 1e9);
      if (Number.isFinite(ground)) {
        const gap = ground - h;
        if (gap > h * 0.02) { f.fall = Math.min(h * 20, f.fall + h * 5.8 * dt); f.eye = add(f.eye, upVec, -Math.min(gap, f.fall * dt)); moved = true; }
        else { f.fall = 0; if (gap < -h * 0.005) { f.eye = add(f.eye, upVec, Math.min(-gap, h * 6 * dt)); moved = true; } }
      }
    }
    return moved;
  }

  /** Quaternion [x, y, z, w] of the rotation whose columns are the given axes. */
  function quaternion(x: Vec3, y: Vec3, z: Vec3): number[] {
    const m00 = x[0], m11 = y[1], m22 = z[2], trace = m00 + m11 + m22;
    let q: number[];
    if (trace > 0) { const s = 2 * Math.sqrt(trace + 1); q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]; }
    else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
    else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
    else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]; }
    const l = Math.hypot(...q) || 1;
    return q.map((v) => v / l);
  }

  /** The exact camera in model coordinates, and in the coordinates of the program the file came from. */
  function describeCamera(cam: any, scene: any, { upAxis = 'z', file = '' } = {}) {
    const round = (v: number, d = 5) => { const r = Number(v.toFixed(d)); return Object.is(r, -0) ? 0 : r; }, vec = (v: Vec3, d = 5) => v.map((n) => round(n, d));
    const k = analysis().unitToMm(scene.unit) / 1000, ext = (/\.([a-z0-9]+)$/i.exec(file)?.[1] || '').toLowerCase();
    const right = unit(cross(cam.forward, cam.up)), up = unit(cross(right, cam.forward)), back = cam.forward.map((v: number) => -v);
    const out: Record<string, any> = {
      position: vec(cam.eye), target: vec(cam.target), forward: vec(cam.forward), up: vec(up), unit: scene.unit || 'mm', upAxis,
      projection: cam.isOrtho ? 'orthographic' : 'perspective', ...(cam.isOrtho ? { viewHeight: round(cam.orthoHalfH * 2) } : { fovDeg: round(cam.fov * 180 / Math.PI, 3) }),
      aspect: round(cam.aspect, 4), near: round(cam.near), far: round(cam.far, 3),
    };
    // The viewer turns Y-up files on load: (x, y, z) -> (x, -z, y). Undo that for the source program.
    const yUp = (v: Vec3) => [v[0], v[2], -v[1]];
    const engine = ['tscn', 'escn', 'scn'].includes(ext) ? 'Godot' : ['unity', 'prefab'].includes(ext) ? 'Unity' : ext === 'blend' ? 'Blender' : ['glb', 'gltf', 'vrm'].includes(ext) ? 'glTF' : '';
    if (engine === 'Blender') out.engine = { name: engine, position: vec(cam.eye.map((v: number) => v * k)), quaternion: vec(quaternion(right, up, back)) };
    else if (engine === 'Unity') {
      // Left-handed and looking along +Z: mirror X.
      const flip = (v: Vec3) => { const y = yUp(v); return [-y[0], y[1], y[2]]; }, z = flip(cam.forward), y = flip(up);
      out.engine = { name: engine, position: vec(flip(cam.eye.map((v: number) => v * k))), quaternion: vec(quaternion(cross(y, z), y, z)) };
    } else if (engine) {
      const x = yUp(right), y = yUp(up), z = yUp(back), o = yUp(cam.eye.map((v: number) => v * k));
      out.engine = { name: engine, position: vec(o), quaternion: vec(quaternion(x, y, z)), ...(engine === 'Godot' ? { transform: `Transform3D(${[0, 1, 2].flatMap((r) => [x[r], y[r], z[r]]).concat(o).map((v) => round(v, 6)).join(', ')})` } : {}) };
    }
    return out;
  }

  // ---------- Picture overlay ----------
  /** Up to `count` spread-out points on the solver faces a load or support names, each with its outward normal. */
  function facePoints(scene: any, refs: string[], count = 6): { at: Vec3; normal: Vec3; tri: number }[] {
    const names: string[] = scene.fea?.meta?.faces || [], wanted = new Set((refs || []).map((r) => names.indexOf(r)).filter((i) => i >= 0)), faces = scene.fea?.faces;
    if (!faces || !wanted.size) return [];
    const P = scene.positions, tris: number[] = [], f = [0, 0, 0];
    for (let t = 0; t < scene.triParts.length; t++) if (wanted.has(faces[t])) tris.push(t);
    const mid = (t: number): Vec3 => [0, 1, 2].map((c) => (P[t * 9 + c] + P[t * 9 + 3 + c] + P[t * 9 + 6 + c]) / 3);
    const picked: number[] = [], pool = tris.length > 1500 ? tris.filter((_, i) => i % Math.ceil(tris.length / 1500) === 0) : tris;
    if (!pool.length) return [];
    // Farthest-point picking spreads the arrows over the face whatever the mesh density.
    const mids = pool.map(mid), away = new Float64Array(pool.length).fill(Infinity);
    let next = 0;
    while (picked.length < Math.min(count, pool.length)) {
      picked.push(next);
      let far = -1;
      for (let i = 0; i < pool.length; i++) { away[i] = Math.min(away[i], len(sub(mids[i], mids[next]))); if (far < 0 || away[i] > away[far]) far = i; }
      if (away[far] <= 0) break;
      next = far;
    }
    return picked.map((i) => { faceNormal(P, pool[i] * 9, f); return { at: mids[i], normal: [...f], tri: pool[i] }; });
  }

  const ORANGE = '#f97316', TEAL = '#0ea5a4';
  function pillText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, light: boolean, k: number, align: 'left' | 'center' = 'center') {
    ctx.font = `600 ${11 * k}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const w = ctx.measureText(text).width + 16 * k, h = 21 * k, left = align === 'center' ? x - w / 2 : x;
    ctx.beginPath(); ctx.roundRect(left, y - h / 2, w, h, h / 2);
    ctx.fillStyle = light ? 'rgba(255,255,255,0.86)' : 'rgba(18,21,30,0.8)'; ctx.fill();
    ctx.strokeStyle = light ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.13)'; ctx.lineWidth = k; ctx.stroke();
    ctx.fillStyle = light ? '#1e293b' : '#e8edf5'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, y + 0.5 * k);
  }

  /** What this frame shows, in words: the load level, the part being placed, the joint positions. */
  function caption(scene: any, frame: MotionFrame): string {
    const out: string[] = [], num = (v: number, d = 1) => String(Number(v.toFixed(d)));
    if (frame.program !== null && scene.toolpath) out.push((globalThis as any).cadToolpath.caption(scene.toolpath, (globalThis as any).cadGcode.moveAt(scene.toolpath, frame.program * scene.toolpath.times[scene.toolpath.count])));
    if (frame.load !== null && scene.fea) out.push(`Load ${Math.round(frame.load * 100)}% · shape ×${num(frame.loadScale)}`);
    if (frame.assemble) {
      const { track, current } = frame.assemble, names = bodiesOf(scene).names, order = track.order || names.map((_, i) => i);
      out.push(current < 0 ? 'Assembled' : `${current + 1} / ${order.length} · ${names[order[current]]}`);
    }
    for (const { track, value } of frame.joints.slice(0, 3)) out.push(`${track.name || track.joint} ${num(value)}${track.joint === 'slide' ? ' mm' : '°'}`);
    return out.join('   ');
  }

  interface OverlayOptions { w: number; h: number; light: boolean; project: (p: Vec3) => { x: number; y: number } | null; pose: Float32Array | null; frame: MotionFrame; analysis?: any; arrows?: boolean; legend?: boolean; film?: boolean; bottom?: number }
  /** Load arrows, supports, legend and caption. `film` draws the version burned into exported video. */
  function drawOverlay(ctx: CanvasRenderingContext2D, scene: any, o: OverlayOptions) {
    const { frame, w, h, light, project } = o, k = o.film ? Math.max(1, Math.min(w, h) / 620) : 1;
    ctx.save();
    const study = scene.fea?.meta?.study;
    if (study && frame.load !== null && o.arrows !== false) {
      scene._loadMarks ||= {
        loads: (study.loads || []).slice(0, 8).map((l: any) => ({ load: l, points: facePoints(scene, l.faces) })),
        fixtures: (study.fixtures || []).slice(0, 8).map((x: any) => ({ points: facePoints(scene, x.faces, 5) })),
      };
      const moved = (p: any): Vec3 => { const q = o.pose || scene.positions, i = p.tri * 9; return [0, 1, 2].map((c) => (q[i + c] + q[i + 3 + c] + q[i + 6 + c]) / 3); };
      const size = scene.bounds.radius * 0.34;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const { points } of scene._loadMarks.fixtures) for (const p of points) {
        const a = project(moved(p));
        if (!a) continue;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(a.x - 6 * k, a.y + 10 * k); ctx.lineTo(a.x + 6 * k, a.y + 10 * k); ctx.closePath();
        ctx.fillStyle = TEAL; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2 * k; ctx.stroke();
      }
      const level = Math.abs(frame.load);
      for (const { load, points } of scene._loadMarks.loads) {
        const vector: Vec3 | null = load.vector_N || load.vector_g || null;
        const spots = points.length ? points : vector ? [{ at: scene.bounds.center, normal: [0, 0, 1], tri: -1 }] : [];
        spots.forEach((p: any, i: number) => {
          const push = vector ? unit(vector) : p.normal.map((v: number) => -v), dir = frame.load! < 0 ? push.map((v: number) => -v) : push;
          const tip = p.tri < 0 ? p.at : moved(p), a = project(add(tip, dir, -size * (0.35 + 0.65 * level))), b = project(tip);
          if (!a || !b || level < 0.02) return;
          const angle = Math.atan2(b.y - a.y, b.x - a.x), head = 8 * k;
          for (const [color, width] of [['rgba(255,255,255,0.9)', 5], [ORANGE, 2.6]] as [string, number][]) {
            ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = width * k;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x - Math.cos(angle) * head * 0.7, b.y - Math.sin(angle) * head * 0.7); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(b.x, b.y);
            for (const s of [-0.42, 0.42]) ctx.lineTo(b.x - Math.cos(angle + s) * head * 1.35, b.y - Math.sin(angle + s) * head * 1.35);
            ctx.closePath(); ctx.fill(); if (width === 5) ctx.stroke();
          }
          if (i) return;
          const total = load.vector_N ? `${Number((len(load.vector_N) * level).toPrecision(3))} N` : load.pressure_MPa ? `${Number((load.pressure_MPa * level).toPrecision(3))} MPa` : String(load.type);
          pillText(ctx, total, clamp(a.x - Math.cos(angle) * 34 * k, 34 * k, w - 34 * k), clamp(a.y - Math.sin(angle) * 18 * k, 14 * k, h - 14 * k), light, k);
        });
      }
    }
    const field = o.analysis;
    if (o.legend !== false && field?.legend && ['stress', 'displacement'].includes(field.kind)) {
      const ticks = field.legend.slice(0, 5), x = 16 * k, bh = Math.min(150 * k, h * 0.34), y = (h - bh) / 2, bw = 10 * k;
      ctx.beginPath(); ctx.roundRect(x - 8 * k, y - 28 * k, 92 * k, bh + 40 * k, 11 * k);
      ctx.fillStyle = light ? 'rgba(255,255,255,0.8)' : 'rgba(18,21,30,0.72)'; ctx.fill();
      const ramp = ctx.createLinearGradient(0, y + bh, 0, y);
      ticks.forEach(([color]: [string, string], i: number) => ramp.addColorStop(i / 4, color));
      ctx.fillStyle = ramp; ctx.beginPath(); ctx.roundRect(x, y, bw, bh, bw / 2); ctx.fill();
      ctx.fillStyle = light ? '#1e293b' : '#e8edf5'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = `600 ${10 * k}px system-ui, sans-serif`; ctx.fillText(field.legend[5]?.[1] || '', x, y - 15 * k);
      ctx.font = `500 ${10 * k}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ticks.forEach(([, label]: [string, string], i: number) => ctx.fillText(label, x + bw + 6 * k, y + bh * (1 - i / 4)));
    }
    // On screen the program line sits in the corner button; a film has only the picture.
    const words = caption(scene, o.film ? frame : { ...frame, program: null });
    if (words) pillText(ctx, words, w / 2, h - (o.bottom ?? 22 * k), light, k);
    ctx.restore();
  }

  // ---------- Export to the editor ----------
  let exportSeq = 0;
  /**
   * Hands frames or a finished file to the extension host, which owns the save dialog, the disk and ffmpeg.
   * Resolves to null when the user closes the dialog.
   */
  async function openSink(job: { name: string; format: string; fps?: number; width?: number; height?: number; frames?: number; path?: string; copySource?: boolean }) {
    let api: any = null;
    try { api = (window as any).acquireVsCodeApi?.(); } catch { api = null; }
    if (!api?.postMessage) {
      if (job.copySource) throw new Error('Source copy needs the editor window.');
      const ext = job.format === 'json' ? 'clanker-motion.json' : job.format;
      const fileName = `${String(job.name || 'export').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'export'}.${ext}`;
      const chunks: BlobPart[] = [];
      return {
        frame: async (data: ArrayBuffer) => { chunks.push(data.slice(0)); },
        end: async (): Promise<{ path: string; name: string }> => {
          const mime = job.format === 'svg' ? 'image/svg+xml' : job.format === 'json' ? 'application/json' : 'application/octet-stream';
          const blob = new Blob(chunks, { type: mime });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = fileName; a.style.display = 'none';
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          return { path: fileName, name: fileName };
        },
        reveal: () => {},
        cancel: () => { chunks.length = 0; },
      };
    }
    const requestId = `motion-${Date.now()}-${++exportSeq}`, waiting: ((reply: any) => void)[] = [], inbox: any[] = [];
    const listen = (event: MessageEvent) => {
      if (event.data?.type !== 'motionExport' || event.data.requestId !== requestId) return;
      const next = waiting.shift();
      if (next) next(event.data); else inbox.push(event.data);
    };
    window.addEventListener('message', listen);
    const close = () => window.removeEventListener('message', listen);
    const reply = async () => {
      const msg = inbox.length ? inbox.shift() : await new Promise<any>((resolve) => waiting.push(resolve));
      if (msg.error) { close(); throw new Error(msg.error); }
      return msg;
    };
    api.postMessage({ type: 'motionExport', step: 'open', requestId, ...job });
    const opened = await reply();
    if (opened.cancelled) { close(); return null; }
    if (opened.done) {
      close();
      return {
        frame: async () => {},
        end: async (): Promise<{ path: string; name: string }> => opened,
        reveal: () => api.postMessage({ type: 'motionExport', step: 'reveal', requestId }),
        cancel: () => {},
      };
    }
    let ahead = 0;
    return {
      /** Keeps at most three frames in flight, so a slow disk or encoder cannot fill the memory. */
      frame: async (data: ArrayBuffer) => { api.postMessage({ type: 'motionExport', step: 'frame', requestId, data }); if (++ahead > 2) { await reply(); ahead--; } },
      end: async (): Promise<{ path: string; name: string }> => {
        while (ahead > 0) { await reply(); ahead--; }
        api.postMessage({ type: 'motionExport', step: 'end', requestId });
        const done = await reply();
        close();
        return done;
      },
      reveal: () => api.postMessage({ type: 'motionExport', step: 'reveal', requestId }),
      cancel: () => { close(); api.postMessage({ type: 'motionExport', step: 'cancel', requestId }); },
    };
  }

  const api = {
    TRACK_TYPES, LOAD_SHAPES, MAX_SECONDS, cleanDoc, defaultDoc, preset, available, jointsFromControls, trackOf, setDuration, sampleKeys, sampleCamera, evaluate,
    bodyTransforms, createPoser, motionBounds, checkMotion, simplifyPath, stepFly, flyForward, toDisplay, fromDisplay, quaternion, describeCamera, facePoints, caption, drawOverlay, openSink, restScale, clipIndex,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadMotion = api;
})();
