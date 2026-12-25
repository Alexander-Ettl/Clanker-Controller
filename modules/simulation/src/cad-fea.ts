'use strict';

// `clanker-preview fea`: `cad step solve` with what it leaves out. Plain studies still go to cad and get a second look afterwards.
// A study with moments, remote or bearing loads, preload, friction contact or several load cases is meshed by cad and then
// solved here with the same CalculiX. The study file is cad's own plus the keys listed in skills/clanker-simulation/fea-studies.md.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const deck = require('./cad-fea-deck.ts');
const { add, sub, mul, dot, cross, len } = deck.vec;

const MESH_HELPER = path.join(__dirname, 'cad_fea_mesh.py'); // beside the program in the source and in the packed module

/** Persistent `cad run cad_fea_mesh.py` session: opens STEP once, answers setup, meshes without dummy solves, writes final GLB. */
class CadSession {
  file: string;
  ccxPath: string | null = null;
  private child: any;
  private buf = '';
  private queue: { resolve: (v: any) => void; reject: (e: Error) => void }[] = [];
  private closed = false;
  private stderr = '';

  constructor(file: string) {
    this.file = file;
    this.child = spawn('cad', ['run', MESH_HELPER, file], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buf += chunk;
      for (let nl = this.buf.indexOf('\n'); nl >= 0; nl = this.buf.indexOf('\n')) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const next = this.queue.shift();
        if (!next) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.ok === false) next.reject(new Error(msg.error || 'cad helper failed'));
          else next.resolve(msg);
        } catch (e) { next.reject(e as Error); }
      }
    });
    this.child.stdin.on('error', () => { /* the helper is gone; 'close' says why */ });
    this.child.stderr.on('data', (b: Buffer) => { this.stderr = (this.stderr + b.toString('utf8')).slice(-8000); });
    this.child.on('error', (err: Error) => {
      this.closed = true;
      for (const q of this.queue.splice(0)) q.reject(new Error(`Install text-to-cad (uv tool install cad). ${err.message}`));
    });
    this.child.on('close', (code: number | null) => {
      this.closed = true;
      const msg = this.stderr.trim().split('\n').slice(-3).join(' ') || `cad helper ended with ${code}`;
      for (const q of this.queue.splice(0)) q.reject(new Error(msg));
    });
  }
  request(payload: Record<string, unknown>): Promise<any> {
    if (this.closed) return Promise.reject(new Error('CAD helper session is closed.'));
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }
  async setup(): Promise<any> {
    const res = await this.request({ cmd: 'setup' });
    this.ccxPath = res.ccx?.path || null;
    return res;
  }
  mesh(study: any, out: string): Promise<any> { return this.request({ cmd: 'mesh', study, out }); }
  async solve(study: any, out: string): Promise<any> { return (await this.request({ cmd: 'solve', study, out })).result; }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.child.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`); } catch { /* ignore */ }
    setTimeout(() => { try { this.child.kill(); } catch { /* ignore */ } }, 1000).unref();
  }
}

type Vec = [number, number, number];
type Finding = { severity: 'error' | 'warning' | 'info'; code: string; message: string; location?: string | null; hint?: string };
interface Face { ref: string; area_mm2: number; center_mm: Vec; surface: string; normal: Vec | null; radius_mm?: number; box?: { min: Vec; max: Vec } }
interface Part { ref: string; name: string }

const OWN_LOADS = new Set(['moment', 'remote_force', 'bearing', 'preload']);
const AXES: Record<string, Vec> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
const round = (v: number, digits = 3) => Number(v.toFixed(digits));
const roundVec = (v: Vec, digits = 3) => v.map((x) => round(x, digits)) as Vec;
const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
function direction(value: unknown, what: string): Vec {
  const v = typeof value === 'string' ? AXES[value.toLowerCase().replace(/^([xyz])$/, '+$1')] : value;
  if (!isVec(v) || !len(v)) throw new Error(`${what} needs "+x", "-z" … or [x, y, z].`);
  return mul(v, 1 / len(v));
}

/** Runs cad and returns its JSON line. Findings that fail the part come back as a result, not as an exception. */
function cadJson(args: string[]): any {
  const run = spawnSync('cad', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (run.error) throw new Error(`Install text-to-cad (uv tool install cad). ${run.error.message}`);
  const start = run.stdout.indexOf('{');
  let answer: any = null;
  try { answer = JSON.parse(run.stdout.slice(start)); } catch { /* reported below */ }
  if (!answer) throw new Error((run.stderr || run.stdout).trim().split('\n').slice(-3).join(' ') || `cad ended with ${run.status}.`);
  if (answer.error) throw new Error(answer.error);
  return answer;
}

// ---------- Faces that survive an edit ----------
/** Faces by what they are instead of by number: `{part, surface, normal, radius_mm, area_mm2, near_mm, count}`. */
class FaceBook {
  file: string; parts: Part[]; pairs: any[]; lists = new Map<string, Face[]>(); session: CadSession | null = null;
  constructor(file: string, preloaded?: { parts: Part[]; pairs: any[]; faces: Record<string, Face[]> }, session?: CadSession) {
    this.file = file;
    this.session = session || null;
    if (preloaded) {
      this.parts = preloaded.parts; this.pairs = preloaded.pairs || [];
      for (const [ref, faces] of Object.entries(preloaded.faces || {})) this.lists.set(ref, faces);
      return;
    }
    const setup = cadJson(['step', 'solve', file, '--json']);
    this.parts = setup.parts; this.pairs = setup.pairs || [];
    if (setup.faces?.length) this.lists.set(setup.parts[0].ref, setup.faces);
  }
  part(name?: string): Part {
    if (!name) { if (this.parts.length === 1) return this.parts[0]; throw new Error(`Say which part a face is on. Parts: ${this.parts.map((p) => p.ref).join(', ')}.`); }
    const hits = this.parts.filter((p) => p.ref === name);
    const found = hits.length ? hits : this.parts.filter((p) => p.name === name);
    if (found.length !== 1) throw new Error(`${found.length ? `${found.length} parts are` : 'No part is'} called "${name}". Parts: ${this.parts.map((p) => p.ref).join(', ')}.`);
    return found[0];
  }
  faces(part: Part): Face[] {
    let list = this.lists.get(part.ref);
    if (!list) this.lists.set(part.ref, list = cadJson(['step', 'solve', this.file, '--occurrence', part.ref, '--json']).faces || []);
    return list!;
  }
  radius(face: Face): number {
    if (face.radius_mm === undefined) { const g = cadJson(['step', 'inspect', this.file, face.ref, '--query', 'geometry', '--json']); face.radius_mm = Number(g.radius) || 0; face.box = g.box; }
    return face.radius_mm;
  }
  resolve(want: any): string[] {
    if (typeof want === 'string') return [want];
    const known = new Set(['part', 'surface', 'normal', 'radius_mm', 'area_mm2', 'near_mm', 'count']);
    for (const key of Object.keys(want || {})) if (!known.has(key)) throw new Error(`A face selector takes ${[...known].join(', ')}, not "${key}".`);
    const part = this.part(want.part), label = JSON.stringify(want), count = want.count ?? 1;
    let list = this.faces(part);
    if (want.surface) list = list.filter((f) => f.surface === want.surface);
    if (want.normal) { const n = direction(want.normal, 'normal'); list = list.filter((f) => f.normal && dot(f.normal, n) > 0.996); }
    if (want.area_mm2) list = list.filter((f) => Math.abs(f.area_mm2 - want.area_mm2) <= 0.05 * want.area_mm2);
    if (want.radius_mm) {
      list = list.filter((f) => f.surface !== 'plane');
      if (list.length > 80) throw new Error(`${label} leaves ${list.length} curved faces to measure. Add surface, near_mm or area_mm2.`);
      list = list.filter((f) => Math.abs(this.radius(f) - want.radius_mm) <= Math.max(0.01, 0.005 * want.radius_mm));
    }
    if (count === 'all') { if (!list.length) throw new Error(`No face matches ${label}.`); return list.map((f) => f.ref); }
    if (want.near_mm) {
      const from = (f: Face) => len(sub(f.center_mm, want.near_mm));
      list = [...list].sort((a, b) => from(a) - from(b));
      if (list.length > count && from(list[count]) - from(list[count - 1]) < 1e-3 + 0.02 * from(list[count - 1]))
        throw new Error(`${label} is ambiguous: ${list[count - 1].ref} and ${list[count].ref} are equally near. Add normal, area_mm2 or radius_mm.`);
      list = list.slice(0, count);
    }
    if (list.length !== count) throw new Error(`${label} matches ${list.length} faces, expected ${count}${list.length ? `: ${list.slice(0, 8).map((f) => `${f.ref} at [${f.center_mm}]`).join('; ')}` : ''}. Set count (or "all"), or describe it closer.`);
    return list.map((f) => f.ref);
  }
  /** The selector that finds this face again after an edit. */
  pin(ref: string): Record<string, unknown> {
    const part = this.parts.find((p) => ref.startsWith(`${p.ref}/`)) || this.part(), f = this.faces(part).find((x) => x.ref === ref);
    if (!f) throw new Error(`The document has no face "${ref}".`);
    const radius = f.surface === 'cylinder' || f.surface === 'sphere' ? this.radius(f) : 0;
    return { part: part.ref, surface: f.surface, ...(f.normal ? { normal: roundVec(f.normal) } : {}), ...(radius ? { radius_mm: round(radius) } : {}), near_mm: roundVec(f.center_mm) };
  }
}

/** Walks every face list of a study. `f` turns one entry into one or more. */
function mapFaces(study: any, f: (entry: any) => any[]): any {
  const list = (v: any[]) => v.flatMap(f);
  const load = (l: any) => ({ ...l, ...(l.faces ? { faces: list(l.faces) } : {}), ...(l.between && l.type === 'preload' ? { between: l.between.map(list) } : {}) });
  return {
    ...study,
    ...(study.fixtures ? { fixtures: study.fixtures.map((x: any) => ({ ...x, faces: list(x.faces || []) })) } : {}),
    ...(study.loads ? { loads: study.loads.map(load) } : {}),
    ...(study.cases ? { cases: study.cases.map((c: any) => ({ ...c, loads: c.loads.map(load) })) } : {}),
    ...(study.contacts ? { contacts: study.contacts.map((c: any) => ({ ...c, ...(c.faces ? { faces: c.faces.map(list) } : {}) })) } : {}),
    ...(study.checks ? { checks: study.checks.map((c: any) => ({ ...c, ...(c.faces ? { faces: list(c.faces) } : {}) })) } : {}),
    ...(study.vehicle?.faces ? { vehicle: { ...study.vehicle, faces: list(study.vehicle.faces) } } : {}),
  };
}

// ---------- Load cases on a vehicle ----------
/**
 * Braking, cornering, bump and wind for something mounted on a car. The accelerations are borrowed from EN 12195-1 (0.8 g forwards,
 * 0.5 g sideways and rearwards), which covers cargo on vehicles above 3.5 t; no standard for car carriers is claimed.
 */
function vehicleCases(v: any): { cases: any[]; assumptions: string[] } {
  if (!(v.mass_kg > 0) || !isVec(v.cog_mm)) throw new Error('vehicle needs mass_kg and cog_mm (the centre of mass of what is carried).');
  if (!v.faces?.length) throw new Error('vehicle needs faces: where the carried mass is attached.');
  const ahead = direction(v.forward ?? '+x', 'vehicle.forward'), up = direction(v.up ?? '+z', 'vehicle.up'), left = cross(up, ahead);
  if (Math.abs(dot(ahead, up)) > 0.01) throw new Error('vehicle.forward and vehicle.up must be at right angles.');
  const g = { braking: 0.8, accelerating: 0.5, cornering: 0.5, bump: 3, ...v.g };
  const W = v.mass_kg * 9.81, wind = v.wind, air = 1.25, assumptions = [
    `Braking ${g.braking} g, acceleration ${g.accelerating} g, cornering ${g.cornering} g: EN 12195-1 values for cargo on vehicles above 3.5 t unless set in vehicle.g. Check which standard covers this carrier.`,
    `Bump ${g.bump} g downwards including the weight: an assumption, not a standard value for this carrier. No case lifts the load off (rebound).`,
  ];
  const drag = (area: number, speed: number) => 0.5 * air * (wind?.cd ?? 1.2) * area * speed * speed;
  const head = wind?.front_m2 ? drag(wind.front_m2, (wind.speed_kmh ?? 130) / 3.6) : 0;
  const gust = wind?.side_m2 ? drag(wind.side_m2, wind.gust_ms ?? 20) : 0;
  if (head) assumptions.push(`Head wind ${Math.round(head)} N at ${wind.speed_kmh ?? 130} km/h, cd ${wind.cd ?? 1.2}, ${wind.front_m2} m², added to every case but braking, where it would push against the load and help.`);
  if (gust) assumptions.push(`Side gust ${Math.round(gust)} N at ${wind.gust_ms ?? 20} m/s on ${wind.side_m2} m², added to cornering.`);
  if (!head) assumptions.push('No wind: set vehicle.wind {front_m2, side_m2, cd, speed_kmh, gust_ms}. For a flat carrier it can be the largest load.');
  const windAt = wind?.center_mm ?? v.cog_mm;
  // Inertia pushes the load against the acceleration: forwards when braking, outwards in a curve.
  const make = (name: string, inertia: Vec, blow: Vec) => ({ name, loads: [
    { type: 'remote_force', faces: v.faces, at_mm: v.cog_mm, vector_N: roundVec(mul(inertia, W)) },
    ...(len(blow) ? [{ type: 'remote_force', faces: v.faces, at_mm: windAt, vector_N: roundVec(blow) }] : []),
  ] });
  const down = mul(up, -1), headWind = mul(ahead, -head);
  return { assumptions, cases: [
    make('braking', add(down, mul(ahead, g.braking)), [0, 0, 0]),
    make('accelerating', add(down, mul(ahead, -g.accelerating)), headWind),
    make('cornering left', add(down, mul(left, -g.cornering)), add(headWind, mul(left, -gust))),
    make('cornering right', add(down, mul(left, g.cornering)), add(headWind, mul(left, gust))),
    make('bump', mul(down, g.bump), headWind),
  ] };
}

// ---------- Judging ----------
// The lowest FKM ratio of each family: case-hardened and forged steels reach 0.40, others 0.45; malleable iron 0.30, other cast iron 0.34.
const FATIGUE_RATIO: Record<string, number> = { steel: 0.4, stainless: 0.4, aluminium: 0.3, cast_aluminium: 0.3, cast_iron: 0.3 };
/** Goodman estimate from the static peak. It ignores cycle count, weld class, corrosion and stress direction. */
function fatigueOf(spec: any, stress: number): Record<string, unknown> {
  if (!(spec.ultimate_MPa > 0)) throw new Error('fatigue needs ultimate_MPa (tensile strength).');
  const ratio = FATIGUE_RATIO[spec.kind ?? 'steel'];
  if (!ratio && !spec.endurance_MPa) throw new Error(`fatigue.kind is one of ${Object.keys(FATIGUE_RATIO).join(', ')}, or give endurance_MPa.`);
  const R = spec.load_ratio ?? -1, surface = spec.surface_factor ?? (spec.endurance_MPa ? 1 : 0.8);
  if (!(stress > 0)) throw new Error('fatigue needs a stress above 0.');
  if (!(R >= -1 && R < 1)) throw new Error('fatigue.load_ratio is lowest over highest load, from -1 (reversing) up to below 1.');
  const limit = (spec.endurance_MPa ?? ratio * spec.ultimate_MPa) * surface, swing = stress * (1 - R) / 2, mean = stress * (1 + R) / 2;
  return {
    safety_factor: round(1 / (swing / limit + mean / spec.ultimate_MPa)), required: spec.margin ?? 1.5, amplitude_MPa: round(swing), mean_MPa: round(mean), endurance_MPa: round(limit), load_ratio: R,
    basis: `${spec.endurance_MPa ? 'given endurance limit' : `${ratio} × tensile strength (FKM ratio for ${spec.kind ?? 'steel'})`}, surface factor ${surface}, Goodman mean-stress line`,
    note: `Estimate only, from one static case taken as the top of the cycle, without the sign of the stress${/alumin/.test(spec.kind ?? '') ? '; aluminium has no true endurance limit, so this stands for about a million cycles' : ''}. Welds, threads, corrosion and printed layers need their own values.`,
  };
}

/**
 * Both stress readings against yield and the margin, before any rounding. The averaged one alone can hide a peak that a coarse mesh has
 * not resolved. `nodalKnown`: cad has already reported what the averaged reading shows.
 */
function judge(parts: any[], margin: number, nodalKnown = false): { safety: any; findings: Finding[] } {
  const findings: Finding[] = [], level = (factor: number) => (factor < 1 ? 2 : factor < margin ? 1 : 0);
  const rows = parts.filter((p) => p.yield_MPa > 0).map((p) => {
    const nodal = p.yield_MPa / p.peak_MPa, raw = p.yield_MPa / p.peak_gauss_MPa, least = Math.min(nodal, raw), hidden = level(raw) > level(nodal);
    if (hidden || (level(nodal) && !nodalKnown)) {
      const stress = `${round(Math.max(p.peak_MPa, p.peak_gauss_MPa))} MPa${hidden ? ` in an element, although the average at the nodes is only ${round(p.peak_MPa)} MPa` : ''}`;
      if (least < 1) findings.push({ severity: 'error', code: 'yields', location: p.name, message: `${p.name} yields: ${stress}, against ${p.yield_MPa} MPa.`, ...(hidden ? { hint: 'Refine there with --converge.' } : {}) });
      else findings.push({ severity: 'warning', code: hidden ? 'gauss_below_margin' : 'low_margin', location: p.name, message: `${p.name} keeps a safety factor of ${round(least)}${hidden ? ` by the raw element stress, ${round(nodal)} by the averaged one` : ''}, under the ${margin} asked for (${stress}).`, ...(hidden ? { hint: 'Use the lower number. Run with --converge to see which one the peak settles at.' } : {}) });
    }
    return { part: p.name, yield_MPa: p.yield_MPa, nodal_peak_MPa: round(p.peak_MPa), nodal_safety_factor: round(nodal), gauss_peak_MPa: round(p.peak_gauss_MPa), gauss_safety_factor: round(raw), safety_factor: round(least) };
  });
  for (const p of parts) if (!(p.yield_MPa > 0)) findings.push({ severity: 'warning', code: 'no_yield', location: p.name, message: `${p.name} has no yield strength, so nothing says whether it holds.`, hint: 'Give yield_MPa in its material.' });
  const worst = [...rows].sort((a, b) => a.safety_factor - b.safety_factor)[0];
  return { safety: worst ? { safety_factor: worst.safety_factor, required: margin, governed_by: worst.gauss_safety_factor < worst.nodal_safety_factor ? 'integration points' : 'nodes', part: worst.part, parts: rows } : null, findings };
}

// ---------- Buckling ----------
interface Wall { part: number; thick: number; long: number; limit: number; nodes: number[] | null }
/**
 * The places of each part that could buckle: the part as a whole, its thickness being twice the volume over the surface, and every flat
 * or slightly curved wall by itself, measured straight through the material, so that a thin web on a thick block counts too. `limit` is
 * the stress that buckles a round rod of that thickness, fixed at one end and as long as the whole structure. Real walls are shorter or
 * held better and take more. Their own length will not do: a collar halfway up a column would hide that it buckles over its full height.
 */
function thinWalls(mesh: any, apart = false): Wall[] {
  const at = (n: number): Vec => [mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]], walls: Wall[] = [];
  const E = Math.min(...[...mesh.model.matchAll(/\*ELASTIC[^\n]*\n\s*([\d.E+-]+)/gi)].map((m) => Number(m[1])));
  const span = (nodes: Iterable<number>) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const n of nodes) at(n).forEach((v, k) => { lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); }); return Math.hypot(...hi.map((v, k) => v - lo[k])); };
  const whole = apart ? 0 : span(mesh.elements.flatMap((e: any) => e.nodes.slice(0, 4))); let long = whole;
  const note = (part: number, thick: number, nodes: number[] | null) => walls.push({ part, thick, long, nodes, limit: Math.PI ** 2 * E * thick ** 2 / (64 * long ** 2) });
  const last = mesh.elements.reduce((top: number, e: any) => Math.max(top, e.part), 0);
  for (let part = 0; part <= last; part++) {
    let volume = 0, area = 0;
    const own = mesh.elements.filter((e: any) => e.part === part);
    for (const e of own) { const [a, b, c, d] = e.nodes.slice(0, 4).map(at) as Vec[]; volume += Math.abs(dot(sub(b, a), cross(sub(c, a), sub(d, a)))) / 6; }
    const tris = mesh.skin.filter((t: any) => t.part === part).map((t: any) => {
      const [a, b, c] = t.nodes.slice(0, 3).map(at) as Vec[], u = sub(b, a), v = sub(c, a), n = cross(u, v), size = len(n);
      area += size / 2;
      return { a, u, v, n: mul(n, 1 / size), upTo: area, middle: mul(add(add(a, b), c), 1 / 3), nodes: t.nodes };
    });
    if (apart) long = span(own.flatMap((e: any) => e.nodes.slice(0, 4))); // parts that only touch do not buckle as one
    note(part, 2 * volume / area, null);

    const beside = new Map<string, number[]>(), edges = (t: any) => [[0, 1], [1, 2], [2, 0]].map(([i, j]) => (t.nodes[i] < t.nodes[j] ? `${t.nodes[i]},${t.nodes[j]}` : `${t.nodes[j]},${t.nodes[i]}`));
    tris.forEach((t: any, i: number) => { for (const k of edges(t)) { const list = beside.get(k); if (list) list.push(i); else beside.set(k, [i]); } });
    /** Straight into the material to the first face that looks the other way. */
    const through = (t: any): number => {
      const d = mul(t.n, -1); let best = Infinity;
      for (const o of tris) {
        if (dot(o.n, d) < 0.85) continue; // the far side of a wall is nearly parallel to this one
        const h = cross(d, o.v), k = 1 / dot(o.u, h), s = sub(t.middle, o.a), x = k * dot(s, h); if (x < -1e-6 || x > 1 + 1e-6) continue;
        const q = cross(s, o.u), y = k * dot(d, q); if (y < -1e-6 || x + y > 1 + 1e-6) continue;
        const far = k * dot(o.v, q); if (far > 1e-6 && far < best) best = far;
      }
      return best;
    };
    // Samples spread evenly over the area. One wall collects all samples its face reaches without a bend.
    const picks: number[] = []; for (let k = 0, i = 0; k < 300 && i < tris.length; i++) if (tris[i].upTo >= (k + 0.5) * area / 300) { picks.push(i); while (k < 300 && tris[i].upTo >= (k + 0.5) * area / 300) k++; }
    const depth = new Map(picks.map((i) => [i, through(tris[i])])), done = new Set<number>();
    for (const seed of picks) {
      if (done.has(seed)) continue;
      const face = new Set([seed]), todo = [seed];
      for (let i; (i = todo.pop()) !== undefined;) for (const k of edges(tris[i])) for (const j of beside.get(k)!) if (!face.has(j) && dot(tris[j].n, tris[seed].n) > 0.9) { face.add(j); todo.push(j); }
      const depths = picks.filter((i) => face.has(i)).map((i) => { done.add(i); return depth.get(i)!; }).filter(Number.isFinite).sort((a, b) => a - b), nodes = new Set<number>([...face].flatMap((i) => tris[i].nodes));
      if (depths.length) note(part, depths[Math.floor(depths.length / 4)], [...nodes]);
    }
  }
  return walls;
}

/** The walls that might keep less than the `required` factor, the most loaded one of each part. `von` is the stress at the nodes, if known. */
function slender(walls: Wall[], required: number, parts: { name: string; stress: number; von?: Float64Array }[]): (Wall & { name: string; stress: number })[] {
  return parts.flatMap(({ name, stress, von }, part) => {
    const rows = walls.filter((w) => w.part === part).map((w) => ({ ...w, name, stress: von && w.nodes ? w.nodes.reduce((top, n) => Math.max(top, von[n]), 0) : stress })).sort((a, b) => b.stress / b.limit - a.stress / a.limit);
    return rows[0]?.stress >= rows[0]?.limit / required ? [rows[0]] : [];
  });
}

const BUCKLING_ELEMENTS = 40000, TIGHT = 'preload alone';
interface Buckled { factor: number | null; part: string; at_mm: Vec | null }
/** What `buckling` in the study asks for: true or {margin} always, false never, nothing only where a part looks slender. */
function bucklingAsked(study: any): { always: boolean; never: boolean; margin: number } {
  const b = study.buckling;
  if (b !== undefined && typeof b !== 'boolean' && (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'margin'))) throw new Error('buckling is true, false or {"margin": 3}.');
  const margin = b?.margin ?? 3;
  if (!(margin >= 1)) throw new Error('buckling.margin is at least 1.');
  if (b && study.contacts?.length) throw new Error('Buckling cannot be solved together with friction contacts. Leave contacts out, so the parts are bonded, and check buckling in a study of its own.');
  return { always: Boolean(b), never: b === false, margin };
}

/**
 * The load factor at which the parts buckle, with the preload held constant, or null if no load in this direction does it.
 * CalculiX looks for factors around 1 and passes over much lower ones: a column under 100 times too much load read 0.86 instead of 0.10.
 * So the load is first scaled down until every factor lies above 1, and then set so that the lowest is 3, where it is told apart best.
 * A factor beyond `plenty` decides nothing any more, however exact, and is not solved a second time.
 */
async function buckle(dir: string, mesh: any, boundary: string[], forces: any, tight: any, names: string[], ccxPath: string | null, plenty: number): Promise<Buckled> {
  fs.mkdirSync(dir, { recursive: true });
  let scale = 1e-3, found: any, factor = Infinity;
  for (let pass = 0; pass < 4; pass++) {
    fs.writeFileSync(path.join(dir, 'ccx.inp'), deck.writeDeck(mesh, { steps: [...(tight.size ? [{ forces: tight, full: false, increment: 1 }] : []), { forces, full: false, increment: 1, buckle: scale }], boundary }));
    const run = await runLinear(dir, ccxPath);
    found = deck.readBuckling(run.finished ? fs.readFileSync(path.join(dir, 'ccx.dat'), 'utf8') : '');
    if (!found.factors.length) throw new Error(whyUnfinished(run));
    const pressed = found.factors.filter((f: number) => f > 0), before = factor;
    factor = pressed.length ? Math.min(...pressed) * scale : Infinity;
    if (pressed.length && factor > plenty) break;
    if (pass && (factor === before || Math.abs(factor / before - 1) < 0.01)) break;
    if (pass === 3) throw new Error('the lowest buckling load did not settle');
    scale = (pressed.length ? factor : Math.min(...found.factors.map(Math.abs)) * scale) / 3;
  }
  if (!Number.isFinite(factor)) return { factor: null, part: '', at_mm: null };
  const far = found.shape.reduce((top: number[], r: number[]) => (Math.hypot(r[1], r[2], r[3]) > Math.hypot(top[1], top[2], top[3]) ? r : top), [0, 0, 0, 0])[0];
  return { factor, part: names[mesh.elements.find((e: any) => e.nodes.includes(far))?.part ?? 0], at_mm: roundVec([0, 1, 2].map((k) => mesh.xyz[far * 3 + k]) as Vec) };
}

/** One look at buckling for a whole run: each case is solved once, on the first mesh it looked slender on. */
class BucklingCheck {
  asked: ReturnType<typeof bucklingAsked>; solved = new Map<string, Buckled>(); elements = 0;
  private open = new Map<string, Finding>(); private known: { mesh: any; walls: Wall[] } | null = null;
  constructor(study: any) { this.asked = bucklingAsked(study); }
  /** `cases` carry the highest stress of every part. A contact study gives no forces and only gets the warning. */
  async look(out: string, mesh: any, boundary: string[], cases: { name: string; forces: any; parts: { name: string; stress: number; von?: Float64Array }[] }[], tight: any, ccxPath: string | null): Promise<void> {
    if (this.known?.mesh !== mesh) this.known = { mesh, walls: thinWalls(mesh, cases.some((c) => !c.forces)) };
    this.open.clear();
    const { always, never } = this.asked, names = cases[0].parts.map((p) => p.name), dir = path.join(out, 'buckling');
    const suspects = cases.map((c) => ({ ...c, thin: slender(this.known!.walls, this.asked.margin, c.parts) })).filter((c) => (always || c.thin.length) && (!c.forces || [...c.forces.values()].some((f: Vec) => len(f) > 1e-9)));
    // A bolt can buckle a part by itself, and then the factor on the load means nothing.
    if (tight.size && suspects.length) suspects.unshift({ name: TIGHT, forces: tight, parts: [], thin: suspects.flatMap((s) => s.thin).slice(0, 1) });
    for (const c of suspects) {
      if (this.solved.has(c.name)) continue;
      const big = mesh.elements.length > BUCKLING_ELEMENTS && !always;
      let why = never ? '"buckling" is false in the study.' : !c.forces ? 'A study with friction contacts cannot look at buckling.' : big ? `The mesh has ${mesh.elements.length} elements, more than the ${BUCKLING_ELEMENTS} solved unasked.` : '';
      if (!why) {
        progress(`checking buckling${cases.length > 1 || c.name === TIGHT ? ` in case "${c.name}"` : ''}`);
        try { this.solved.set(c.name, await buckle(dir, mesh, boundary, c.forces, c.name === TIGHT ? new Map() : tight, names, ccxPath, 10 * this.asked.margin)); this.elements = mesh.elements.length; continue; } catch (error) { why = `The buckling solve failed: ${(error as Error).message}.`; }
      }
      const hint = never || big ? 'Set "buckling": true to solve it.' : !c.forces ? 'If a load presses along it, check it in a second study without contacts and with "buckling": true.' : 'Check it by hand if a load presses along it.';
      if (!c.thin.length) this.open.set('', { severity: 'warning', code: 'buckling_not_checked', location: null, message: why, hint });
      for (const w of c.thin) if (!this.open.has(w.name)) this.open.set(w.name, { severity: 'warning', code: 'buckling_not_checked', location: w.name, message: `${w.name} is slender for its stress: about ${round(w.thick, 1)} mm thick in a structure ${round(w.long, 0)} mm long, and it carries ${round(w.stress, 0)} MPa there. In the worst case it buckles from ${round(w.limit, 0)} MPa on. ${why}`, hint });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  report(): { findings: Finding[]; measured: Record<string, unknown> } {
    const required = this.asked.margin, rows = [...this.solved].map(([name, b]) => ({ case: name, ...b })).sort((a, b) => (a.factor ?? Infinity) - (b.factor ?? Infinity)), worst = rows[0], findings = [...this.open.values()];
    for (const r of rows) if (r.factor !== null && r.factor < required) {
      const where = `${rows.length > 1 ? `Case "${r.case}": ` : ''}${r.part}`;
      if (r.factor < 1) findings.push({ severity: 'error', code: 'buckles', location: r.part, message: `${where} buckles at ${Number(r.factor.toPrecision(2))} × the load, near [${r.at_mm!.join(', ')}].`, hint: 'Make it thicker or shorter there, or add a rib.' });
      else findings.push({ severity: 'warning', code: 'buckling_margin_low', location: r.part, message: `${where} buckles at ${round(r.factor, 2)} × the load, under the ${required} asked for, near [${r.at_mm!.join(', ')}].`, hint: 'Real parts are never quite straight and buckle earlier than calculated. Make it thicker or shorter there, or add a rib.' });
    }
    const tidy = (b: Buckled) => ({ factor: b.factor === null ? null : Number(b.factor.toPrecision(4)), ...(b.factor === null ? {} : { part: b.part, at_mm: b.at_mm }) });
    return { findings, measured: worst ? { buckling: { ...tidy(worst), required, ...(rows.length > 1 ? { case: worst.case, cases: rows.map((r) => ({ case: r.case, ...tidy(r) })) } : {}), elements: this.elements, basis: 'linear elastic buckling of the perfect shape; factor null means that no load in this direction buckles it' } } : {} };
  }
}

const partsOf = (m: any): any[] => m.parts?.length ? m.parts : [{ name: m.fixtures?.[0]?.faces?.[0]?.split('/')[0] || 'part', yield_MPa: m.yield_MPa, peak_MPa: m.max_von_mises_MPa, peak_gauss_MPa: m.max_von_mises_gauss_MPa, peak_at_mm: m.max_von_mises_at_mm }];

// ---------- Plain studies: cad solves, Clanker checks ----------
function solvePlain(session: CadSession, study: any, out: string): Promise<any> {
  fs.mkdirSync(out, { recursive: true });
  const { fatigue: _f, buckling: _b, ...clean } = study;
  fs.writeFileSync(path.join(out, 'study.resolved.json'), `${JSON.stringify(clean, null, 2)}\n`);
  return session.solve(clean, out);
}

/**
 * The averaged and the raw peak of each part in each case, weakest first. `hot` are those within 1.5 of the lowest safety factor: any of
 * them can decide the verdict. The highest stress alone may sit in the strongest part, or in another case.
 */
function hotSpots(m: any): { key: string; stress: number; at: Vec[]; hot: boolean }[] {
  const rows = (m.cases || []).filter((c: any) => c.parts), list = rows.length ? rows.flatMap((c: any) => c.parts.map((p: any) => ({ p, name: rows.length > 1 ? `${p.name} (${c.case})` : p.name }))) : partsOf(m).map((p) => ({ p, name: p.name }));
  const spots = list.map(({ p, name }: any) => { const stress = Math.max(p.peak_MPa, p.peak_gauss_MPa); return { key: name as string, stress, safety: (p.yield_MPa || Infinity) / stress, at: [p.peak_at_mm, p.peak_gauss_at_mm].filter(isVec) }; }).sort((a: any, b: any) => a.safety - b.safety || b.stress - a.stress);
  return spots.map(({ safety, ...s }: any, i: number) => ({ ...s, hot: !i || safety <= 1.5 * spots[0].safety }));
}

/**
 * How much error the last two halvings leave, as a share. Changes that shrink by q each time add up to change * q / (1 - q) more.
 * Changes that do not shrink promise nothing, however small: a hole read 2.7 %, then 2.6 % higher and was still 5 % low.
 */
function errorLeft(changes: number[]): number {
  const [before, last] = changes.slice(-2);
  if (changes.length < 2) return Infinity;
  if (changes.length > 2 && changes.slice(-3).every((c) => c < 0.01)) return Math.max(...changes.slice(-3)); // the scatter of a free mesh
  const q = Math.max(0.25, last / before); // second-order stresses shrink no faster than by four
  return q < 1 ? last * q / (1 - q) : Infinity;
}

/** Refines around the hot spots, keeping earlier refinements, until at most 2 % of error is estimated to be left in any of them. */
async function converge(study: any, first: any, solve: (study: any) => any): Promise<{ result: any; history: any[]; settled: boolean }> {
  let result = first, m = first.measurements, spots = hotSpots(m), settled = false, refine = [...(study.mesh?.refine || [])];
  const past = new Map(spots.map((s) => [s.key, [s.stress]])), base = m.mesh.size_mm, history: any[] = [{ size_mm: base, peak_MPa: spots[0].stress, part: spots[0].key, elements: m.mesh.elements }];
  for (let turn = 1, size = base / 2.5; turn <= 5 && !settled; turn++, size /= 2) {
    const hot = spots.filter((s) => s.hot);
    progress(`checking ${hot.map((s) => s.key).join(', ')} with ${round(size, 2)} mm elements around the peak`);
    for (const at of hot.flatMap((s) => s.at)) if (!refine.some((r) => r.size_mm === round(size) && len(sub(r.center_mm, at)) < size)) refine = [...refine, { center_mm: at, radius_mm: round(size * 6, 2), size_mm: round(size) }]; // as many elements each time; the coarser balls stay around it
    const next = await solve({ ...study, mesh: { ...study.mesh, size_mm: base, refine } });
    if (!next.measurements?.mesh) break;
    result = next; m = next.measurements; spots = hotSpots(m);
    // Every spot has its own history, so one that only now becomes the weakest has to settle by itself.
    for (const s of spots) past.set(s.key, [...(past.get(s.key) || []), s.stress]);
    const each = spots.filter((s) => s.hot).map((s) => { const p = past.get(s.key)!, changes = p.slice(1).map((v, i) => Math.abs(v / p[i] - 1)); return { change: changes.at(-1) ?? 1, left: errorLeft(changes) }; });
    const change = Math.max(...each.map((e) => e.change)), left = Math.max(...each.map((e) => e.left));
    history.push({ size_mm: round(size), peak_MPa: spots[0].stress, part: spots[0].key, elements: m.mesh.elements, change_pct: round(100 * change, 2), ...(Number.isFinite(left) ? { error_estimate_pct: round(100 * left, 2) } : {}) });
    settled = left < 0.02;
  }
  return { result, history, settled };
}
/** What the mesh says about the peak: how it moved under refinement, or that nobody has looked. */
function meshFindings(m: any, history: any[] | null, settled: boolean): Finding[] {
  if (history) return settled ? [] : [{ severity: 'warning', code: 'peak_keeps_rising', location: null, message: `The peak still moves after ${history.length - 1} refinements (${history.map((h) => `${round(h.peak_MPa, 1)} MPa`).join(' → ')}).`, hint: 'A sharp inside corner or the edge of a rigid support has no finite peak. Add the real fillet, or read the stress a little away from it.' }];
  return [{ severity: 'warning', code: 'mesh_not_checked', location: null, message: `Solved on ${m.refined ? 'two meshes, which cannot show that the peak has settled' : `one mesh only (${m.mesh.size_mm} mm elements)`}. At holes and fillets the peak can read 10 % or more too low.`, hint: 'Run again with --converge: it refines around the peak until the stress settles.' }];
}

async function runPlain(session: CadSession, study: any, out: string, opts: any): Promise<any> {
  const buckling = new BucklingCheck(study);
  let result = await solvePlain(session, study, out);
  if (!result.measurements?.mesh) return result; // not_connected and the like: nothing was solved
  const meshNow = () => deck.readMesh(fs.readFileSync(path.join(out, 'ccx.inp'), 'utf8'), fs.readFileSync(path.join(out, 'result.glb')));
  const look = (on: any) => buckling.look(out, on, on.boundary, [{ name: 'load', forces: on.forces, parts: partsOf(result.measurements).map((p) => ({ name: p.name, stress: Math.max(p.peak_MPa, p.peak_gauss_MPa) })) }], new Map(), null);
  let history: any[] | null = null, settled = true, mesh = meshNow();
  await look(mesh);
  if (opts.converge) { ({ result, history, settled } = await converge(study, result, (s) => solvePlain(session, s, out))); mesh = meshNow(); await look(mesh); }
  const m = result.measurements, margin = study.margin ?? 2, { safety, findings } = judge(partsOf(m), margin, true);
  findings.push(...meshFindings(m, history, settled));

  // Forces can balance while a couple is wrong, so the moment is reported as well, about the middle of the support.
  const support = [...new Set((study.fixtures || []).flatMap((x: any) => x.faces))] as string[];
  const about = deck.areaCentre(mesh, deck.facesOnMesh(mesh, support)).centre, total = deck.resultant(mesh, mesh.forces, about);
  const moments = { about_mm: roundVec(about), applied_force_N: roundVec(total.force), applied_moment_Nmm: roundVec(total.moment, 1), reaction_moment_Nmm: roundVec(mul(total.moment, -1), 1), basis: 'equilibrium with the loads on the mesh' };
  const bent = buckling.report(); findings.push(...bent.findings);
  const fatigue = study.fatigue ? judgeFatigue(study.fatigue, partsOf(m), findings) : null;
  return finish(out, result, { safety, moments, ...(history ? { convergence: { settled, steps: history } } : {}), ...(fatigue ? { fatigue } : {}), ...bent.measured }, findings);
}

function judgeFatigue(spec: any, parts: any[], findings: Finding[]): any[] {
  const rows = parts.filter((p) => !spec.parts || spec.parts[p.name]).map((p) => ({ part: p.name, ...fatigueOf({ ...spec, ...spec.parts?.[p.name] }, Math.max(p.peak_MPa, p.peak_gauss_MPa)) })) as any[];
  for (const r of rows) if (r.safety_factor < r.required) findings.push({ severity: 'warning', code: 'fatigue_low', location: r.part, message: `${r.part}: estimated fatigue safety ${r.safety_factor}, under the ${r.required} asked for (swing ±${r.amplitude_MPa} MPa against ${r.endurance_MPa} MPa).`, hint: 'Lower the peak (radius, section), or have the detail assessed with its real load history.' });
  return rows;
}

const BELOW = new Set(['low_margin', 'gauss_below_margin', 'slip_margin_low', 'fatigue_low', 'buckling_margin_low']), HARMLESS = new Set(['probe_off']);
/**
 * One word an agent can act on. `ok` only says that nothing failed; "holds" also needs every margin kept and nothing left open,
 * so a study on one mesh, or one whose reactions do not add up, is "not_proven".
 */
function verdictOf(findings: any[]): { verdict: 'holds' | 'not_proven' | 'below_margin' | 'fails'; open: string[] } {
  const codes = (list: any[]) => [...new Set(list.map((f) => f.code || f.type))] as string[], warnings = findings.filter((f) => f.severity === 'warning');
  const errors = codes(findings.filter((f) => f.severity === 'error')), below = codes(warnings.filter((f) => BELOW.has(f.code || f.type))), open = codes(warnings.filter((f) => !BELOW.has(f.code || f.type) && !HARMLESS.has(f.code || f.type)));
  return errors.length ? { verdict: 'fails', open: errors } : below.length ? { verdict: 'below_margin', open: [...below, ...open] } : { verdict: open.length ? 'not_proven' : 'holds', open };
}

/** Adds Clanker's findings to the solver's files, so the folder, the printed JSON and the 3D view all say the same. */
function finish(out: string, result: any, added: Record<string, unknown>, findings: Finding[], draft = false): any {
  const safety = added.safety as any;
  result.findings = [...(result.findings || []), ...findings];
  result.ok = !result.findings.some((f: Finding) => f.severity === 'error');
  Object.assign(result, verdictOf(result.findings));
  // A run that breaks off during the mesh check leaves this file behind, and it must not say more than was shown.
  if (draft && result.verdict === 'holds') Object.assign(result, { verdict: 'not_proven', open: ['mesh_not_checked'] });
  result.measurements = { ...result.measurements, ...added };
  if (safety) result.summary = `${String(result.summary).replace(/, safety factor.*$/, '')}, safety factor ${safety.safety_factor} (${safety.governed_by})${findings.length ? `, ${findings.length} finding${findings.length === 1 ? '' : 's'}` : ''}`;
  fs.writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  const glb = path.join(out, 'result.glb');
  if (safety && fs.existsSync(glb)) fs.writeFileSync(glb, deck.patchGlbExtras(fs.readFileSync(glb), { safety_factor: safety.safety_factor, verdict: result.verdict, findings: result.findings }));
  return result;
}

// ---------- Studies cad cannot solve ----------
const progress = (text: string) => process.stderr.write(`[fea] ${text}\n`);

/** Runs CalculiX in a folder. `watch` sees the growing result file and may end a run that has shown what it was for. */
/** Whether something outside ended the solver: a signal, or the exit code `cad run` makes of one (256 or 128 off its number). */
function endedFromOutside(code: number | null, signal: string | null): boolean {
  return !!signal || [9, 15].some((n) => code === 256 - n || code === 128 + n);
}

const whyUnfinished = (run: { cut: string | null; log: string }): string => (run.cut ? `CalculiX ${run.cut} before it was done` : `CalculiX did not finish: ${run.log.trim().split('\n').slice(-4).join(' ')}`);

function lastStaTime(staFile: string): number {
  try {
    const lines = fs.readFileSync(staFile, 'utf8').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^\s*\d+\s+\d+\s+\d+\s+\d+\s+([\d.E+-]+)/i.exec(lines[i]);
      if (m) return Number(m[1]);
    }
  } catch { /* not written yet */ }
  return -1;
}

function runCcx(dir: string, watch?: (tables: any[], settledTime: number) => boolean, opts?: { job?: string; ccxPath?: string | null; threads?: number }): Promise<{ finished: boolean; stopped: boolean; cut: string | null; log: string; tables: any[] }> {
  const job = opts?.job || 'ccx', datFile = path.join(dir, `${job}.dat`), staFile = path.join(dir, `${job}.sta`);
  const cmd = opts?.ccxPath || 'cad', args = opts?.ccxPath ? ['-i', job] : ['run', 'ccx', '-i', job];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: dir, windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, OMP_NUM_THREADS: opts?.threads ? String(opts.threads) : process.env.OMP_NUM_THREADS || String(Math.max(1, Math.min(4, Math.floor(os.cpus().length / 4)))) } });
    let log = '', stopped = false, late = false, offset = 0, pendingCheck = false;
    const parser = new deck.DatStreamParser();
    const readTail = (eof = false): boolean => {
      let fd = -1;
      try {
        const size = fs.statSync(datFile).size;
        if (size <= offset) { if (eof) parser.push('', true); return false; }
        fd = fs.openSync(datFile, 'r');
        const buf = Buffer.allocUnsafe(size - offset);
        const got = fs.readSync(fd, buf, 0, buf.length, offset);
        offset += got;
        parser.push(buf.toString('utf8', 0, got), eof);
        return got > 0;
      } catch { return false; } finally { if (fd >= 0) try { fs.closeSync(fd); } catch { /* ignore */ } }
    };
    const keep = (b: Buffer) => { log = (log + b.toString('utf8')).slice(-200000); };
    child.stdout.on('data', keep); child.stderr.on('data', keep);
    const stop = () => { stopped = true; try { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']); else process.kill(-child.pid!, 'SIGTERM'); } catch { /* it has just ended */ } };
    // Incremental tail reads cost milliseconds; once a write settles and .sta confirms the increment finished, slip is caught immediately.
    const timer = watch && setInterval(() => {
      if (readTail(false)) { pendingCheck = true; return; }
      if (!pendingCheck) return;
      const sta = lastStaTime(staFile);
      const latest = parser.tables.at(-1)?.time ?? -1;
      if (latest >= 0 && sta >= latest - 1e-5) {
        pendingCheck = false;
        if (watch(parser.tables, sta)) { clearInterval(timer); stop(); }
      }
    }, 150);
    const limit = setTimeout(() => { late = true; stop(); }, 60 * 60 * 1000);
    child.on('error', (error: Error) => { clearInterval(timer); clearTimeout(limit); reject(new Error(`CalculiX could not start: ${error.message}`)); });
    child.on('close', (code: number | null, signal: string | null) => {
      clearInterval(timer); clearTimeout(limit);
      readTail(true);
      resolve({ finished: /Job finished/.test(log), stopped, cut: late ? 'was stopped after an hour' : !stopped && endedFromOutside(code, signal) ? 'was ended from outside, most likely because memory was nearly full,' : null, log: code && !stopped ? `${log}\nexit code ${code}` : log, tables: parser.tables });
    });
  });
}

/** One linear solve. If memory ran out, a second try on one core: it takes twice as long, but 2.3 instead of 4.0 GB for 65,000 elements. */
async function runLinear(dir: string, ccxPath: string | null): ReturnType<typeof runCcx> {
  const run = await runCcx(dir, undefined, { ccxPath });
  if (run.finished || !run.cut?.includes('memory')) return run;
  progress('the solver was ended, most likely because memory was nearly full; trying once more on one core, which needs less');
  return runCcx(dir, undefined, { ccxPath, threads: 1 });
}

/** Groups of parts that are bonded to each other. Free and friction pairs separate them. */
function bondedGroups(parts: Part[], connections: any[]): Map<string, number> {
  const group = new Map(parts.map((p, i) => [p.ref, i]));
  for (const c of connections) if (c.type === 'bonded') { const [a, b] = c.refs.map((r: string) => group.get(r)!); for (const [k, v] of group) if (v === b) group.set(k, a); }
  return group;
}

async function runOwn(file: string, study: any, out: string, book: FaceBook, buckling: BucklingCheck, keepSession = false): Promise<any> {
  const findings: Finding[] = [], assumptions: string[] = [], margin = study.margin ?? 2;
  let cases: { name: string; loads: any[] }[] = study.cases || [];
  if (study.vehicle) { const made = vehicleCases(study.vehicle); cases = [...cases, ...made.cases]; assumptions.push(...made.assumptions); }
  if (!cases.length) cases = [{ name: 'load', loads: [] }];
  const twice = cases.find((c, i) => c.name === TIGHT || cases.findIndex((d) => d.name === c.name) !== i); // results are kept by name
  if (twice) throw new Error(`Every case needs a name of its own. "${twice.name}" is taken.`);
  const shared = study.loads || [], preload = shared.filter((l: any) => l.type === 'preload'), always = shared.filter((l: any) => l.type !== 'preload');
  if (cases.some((c) => c.loads.some((l) => l.type === 'preload'))) throw new Error('A preload belongs in loads, not in a case: bolts are tight in every case.');
  const contacts = (study.contacts || []).map((c: any) => ({ ...c, between: c.between.map((n: string) => book.part(n)) }));
  const partOfRef = (ref: string) => book.parts.find((p) => ref.startsWith(`${p.ref}/`)) || book.part();

  // 1. One small solve by cad for the mesh, with every separate group of parts held somewhere so that it accepts the study.
  const work = path.join(out, 'mesh'), free = contacts.map((c: any) => ({ between: c.between.map((p: Part) => p.ref), type: 'free' }));
  const pairs = book.pairs.map((p: any) => ({ ...p, type: contacts.some((c: any) => c.between.every((x: Part) => p.refs.includes(x.ref))) ? 'free' : (study.connections || []).find((c: any) => c.between.every((n: string) => p.refs.includes(book.part(n).ref)))?.type || p.type }));
  const group = bondedGroups(book.parts, pairs), realHeld = new Set((study.fixtures || []).flatMap((x: any) => x.faces)) as Set<string>;
  // cad holds whole faces, fully or square to themselves. A single direction or an edge is put into the solver input here.
  const ownSupports = (study.fixtures || []).some((x: any) => x.type === 'hold' || x.type === 'edge');
  const heldGroups = new Set([...realHeld].map((r) => group.get(partOfRef(r).ref)));
  const floating = [...new Set(group.values())].filter((g) => !heldGroups.has(g)).map((g) => [...group].filter(([, v]) => v === g).map(([ref]) => ref));
  const usedInContact = new Set(contacts.flatMap((c: any) => c.faces?.flat() || [])), loaded = new Set([...always, ...cases.flatMap((c) => c.loads)].flatMap((l: any) => l.faces || []));
  const spare = floating.map((refs) => {
    const list = refs.flatMap((r) => book.faces(book.part(r))).sort((a, b) => b.area_mm2 - a.area_mm2);
    return (list.find((f) => !usedInContact.has(f.ref) && !loaded.has(f.ref)) || list.find((f) => !usedInContact.has(f.ref)) || list[0]).ref;
  });
  const firstPart = partOfRef([...realHeld][0] || spare[0]), dummy = book.faces(firstPart).find((f) => !realHeld.has(f.ref) && !spare.includes(f.ref));
  if (!realHeld.size) throw new Error('The study needs at least one fixture.');
  progress(`meshing ${book.parts.length} part${book.parts.length === 1 ? '' : 's'}`);
  const { probes: _p, cases: _c, vehicle: _v, contacts: _k, fatigue: _f, slip_margin: _s, checks: _ch, buckling: _b, ...cadKeys } = study;
  // Contact is solved over and over, so its default mesh is coarser than the one cad picks for a single linear solve.
  const size = study.mesh?.size_mm ?? (contacts.length ? round(0.2 * Math.cbrt(Math.min(...contacts.flatMap((c: any) => c.between.map((p: any) => p.volume_mm3)))), 2) : undefined);
  if (contacts.length && !study.mesh?.size_mm) assumptions.push(`Mesh size ${size} mm, chosen for contact. Set mesh.size_mm to change it.`);
  const grid = size ? { ...study.mesh, size_mm: size } : study.mesh, refine = roundContacts(book, contacts, grid);
  const placeholder = {
    ...cadKeys, ...(grid ? { mesh: { ...grid, ...(refine.length ? { refine: [...(grid.refine || []), ...refine] } : {}) } } : {}), connections: [...(study.connections || []), ...free], output: { deformation_scale: 1 }, margin: undefined,
    fixtures: [...(ownSupports ? [{ type: 'fixed', faces: [...realHeld] }] : study.fixtures || []), ...spare.map((ref) => ({ type: 'fixed', faces: [ref] }))],
    loads: [{ type: 'force', faces: [dummy!.ref], vector_N: [0.01, 0.01, 0.01] }],
  };
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(out, 'study.resolved.json'), `${JSON.stringify(study, null, 2)}\n`);
  let mesh: any, partInfo: any[], meshInfo: any;
  if (book.session) {
    const meshed = await book.session.mesh(placeholder, work);
    if (!keepSession) book.session.close(); // release Python/OCP RAM (~600 MB) before CalculiX allocates SPOOLES memory
    if (meshed.unsolved) return meshed.unsolved;
    mesh = deck.readBinaryMesh(work, meshed);
    partInfo = meshed.partInfo;
    meshInfo = meshed.meshInfo;
  } else {
    fs.writeFileSync(path.join(work, 'study.json'), JSON.stringify(placeholder));
    const base = cadJson(['step', 'solve', file, '--study', path.join(work, 'study.json'), '--out', work, '--deck', '--json']);
    if (!base.measurements?.mesh) return base;
    mesh = deck.readMesh(fs.readFileSync(path.join(work, 'ccx.inp'), 'utf8'), fs.readFileSync(path.join(work, 'result.glb')));
    const bm = base.measurements;
    partInfo = (bm.parts?.length ? bm.parts : [{ ref: book.parts[0].ref, name: book.parts[0].name, material: bm.material, yield_MPa: bm.yield_MPa }]) as any[];
    meshInfo = bm.mesh;
  }
  const density = (i: number) => { const p = partInfo[i], m = study.parts?.[p.ref]?.material || study.parts?.[p.name]?.material || study.material || p.material; return m?.density_t_per_mm3 || 0; };
  const nodesOf = (refs: string[]) => new Set<number>(deck.facesOnMesh(mesh, refs).flatMap((t: any) => t.nodes));

  const heldNodes = (x: any): Set<number> => (x.type === 'edge' ? x.faces.map((f: string) => nodesOf([f])).reduce((a: Set<number>, b: Set<number>) => new Set([...a].filter((n) => b.has(n))) /* Set.intersection needs Node 22; VS Code 1.90 has 20 */) : nodesOf(x.faces));

  // 2. Take the helper supports away again and put soft springs there.
  const helper = spare.length ? nodesOf(spare) : new Set<number>(), real = nodesOf([...realHeld]);
  const boundary: string[] = ownSupports ? supportLines(book, study.fixtures, heldNodes) : mesh.boundary.filter((l: string) => { const n = Number(l.split(',')[0]); return real.has(n) || !helper.has(n); });
  const loose = spare.map((ref, i) => ({ parts: floating[i], nodes: corners(mesh, [...nodesOf([ref])]) }));

  // 3. Loads.
  const notes: string[] = [], fixedNodes = new Set(boundary.map((l: string) => Number(l.split(',')[0])));
  const build = (loads: any[]) => loads.reduce((sum: any, l: any) => deck.addForces(sum, deck.loadForces(mesh, l, density, notes)), new Map());
  const tight = new Map();
  for (const p of preload) {
    const [a, b] = p.between.map((faces: string[]) => ({ faces, centre: deck.areaCentre(mesh, deck.facesOnMesh(mesh, faces)).centre as Vec }));
    if (!(p.force_N > 0)) throw new Error('A preload needs force_N above 0.');
    const apart = sub(b.centre, a.centre);
    if (!p.axis && len(apart) < 1e-6) throw new Error('The two faces of the preload have the same middle. Give preload.axis.');
    const axis = p.axis ? direction(p.axis, 'preload.axis') : mul(apart, 1 / len(apart));
    deck.addForces(tight, build([{ type: 'force', faces: a.faces, vector_N: mul(axis, p.force_N) }, { type: 'force', faces: b.faces, vector_N: mul(axis, -p.force_N) }]));
  }
  const squeeze = [...tight.values()].reduce((sum: number, v: any) => sum + len(v), 0) / 2;
  // Several preloads may each sit off their axis and still balance, so what counts is the couple that is left.
  const twist = len(deck.resultant(mesh, tight).moment);
  if (twist > 0.1 * squeeze) findings.push({ severity: 'warning', code: 'preload_off_axis', location: null, message: `The preloads leave a couple of ${round(twist, 0)} N·mm, as if they pulled ${round(twist / squeeze, 2)} mm beside each other. No bolt makes that.`, hint: 'Leave preload.axis out, or pick faces centred on the bolt.' });
  const service = cases.map((c) => build([...always, ...c.loads]));
  // A roller holds one direction only: a load along it still moves the part.
  const heldWays = new Set(boundary.flatMap((l: string) => { const [n, from, to] = l.split(',').map(Number); return Array.from({ length: (to || from) - from + 1 }, (_v, k) => `${n}/${from + k}`); }));
  service.forEach((f, i) => { if (![...f].some(([n, v]) => v.some((x: number, c: number) => Math.abs(x) > 1e-12 && !heldWays.has(`${n}/${c + 1}`))) && !tight.size) throw new Error(`Case "${cases[i].name}" has no load that reaches the parts.`); });
  if (contacts.length && !((study.slip_margin ?? 1.5) >= 1.1)) throw new Error('slip_margin is at least 1.1: the sliding load itself is only good to 5 %.');
  for (const text of new Set(notes)) findings.push({ severity: 'warning', code: 'load_direction', message: text, location: null });

  // 4. Solve.
  const answers: any[] = [], ccxPath = book.session?.ccxPath || null;
  if (!contacts.length) {
    const dir = path.join(out, 'solve'); fs.mkdirSync(dir, { recursive: true });
    progress(`solving ${mesh.elements.length} elements, ${cases.length} load case${cases.length === 1 ? '' : 's'}`);
    fs.writeFileSync(path.join(dir, 'ccx.inp'), deck.writeDeck(mesh, { steps: service.map((forces) => ({ forces: deck.addForces(new Map(forces), tight), full: true, increment: 1 })), boundary }));
    const run = await runLinear(dir, ccxPath);
    if (!run.finished) throw new Error(whyUnfinished(run));
    cases.forEach((c, i) => answers.push({ name: c.name, tables: run.tables.filter((t: any) => Math.abs(t.time - (i + 1)) < 1e-6), forces: deck.addForces(new Map(service[i]), tight) }));
  } else answers.push(...await solveContact({ book, mesh, study, out, contacts, cases, service, tight, boundary, loose, partRefs: partInfo.map((p) => p.ref), findings, ccxPath }));

  // 5. Read every case and keep the picture of the worst.
  const rows: any[] = [], loads: any[] = [];
  let worst: any = null;
  for (const a of answers) {
    if (!a.tables) { rows.push({ case: a.name, slip: a.slip }); continue; }
    const move = new Float64Array(mesh.xyz.length), react = new Map();
    for (const t of a.tables) {
      if (/displacements.*NALL/.test(t.title)) for (const [n, x, y, z] of t.rows) { move[n * 3] = x; move[n * 3 + 1] = y; move[n * 3 + 2] = z; }
      if (/^forces/.test(t.title)) for (const [n, ...f] of t.rows) if (fixedNodes.has(n)) react.set(n, sub(f as Vec, a.forces.get(n) || [0, 0, 0])); // CalculiX prints what the node carries, a load on it included
    }
    const stress = deck.nodalStress(mesh, a.tables.filter((t: any) => /^stresses/.test(t.title)).flatMap((t: any) => t.rows));
    const parts = partInfo.map((p, i) => ({ ref: p.ref, name: p.name, yield_MPa: p.yield_MPa, peak_MPa: stress.peak[i].value, peak_at_mm: roundVec(stress.peak[i].at), peak_gauss_MPa: stress.gauss[i].value, peak_gauss_at_mm: roundVec(stress.gauss[i].at) }));
    const judged = judge(parts, margin), applied = deck.resultant(mesh, a.forces);
    let far = 0, farAt = 0; for (let n = 0; n * 3 < move.length; n++) { const d = Math.hypot(move[n * 3], move[n * 3 + 1], move[n * 3 + 2]); if (d > far) { far = d; farAt = n; } }
    const counted = new Set<string>(); // where two supports meet, a reaction belongs to the first that holds that direction
    const supports = (study.fixtures || []).map((x: any) => {
      const axes = heldAxes(book, x) || [1, 2, 3], own = new Map<number, Vec>(), about = deck.areaCentre(mesh, deck.facesOnMesh(mesh, x.faces)).centre;
      for (const n of heldNodes(x)) if (react.has(n)) own.set(n, react.get(n).map((v: number, c: number) => { const key = `${n}/${c}`; if (!axes.includes(c + 1) || counted.has(key)) return 0; counted.add(key); return v; }) as Vec);
      const sum = deck.resultant(mesh, own, about);
      return { faces: x.faces, type: x.type || 'fixed', about_mm: roundVec(about), reaction_N: roundVec(sum.force), reaction_moment_Nmm: roundVec(sum.moment, 1) };
    });
    // The helper springs carry a little as well; with them the balance has to close.
    const all = deck.resultant(mesh, react), sprung = (a.springs || []).flatMap((s: any) => s.nodes.map((n: number) => mul([move[n * 3], move[n * 3 + 1], move[n * 3 + 2]], -s.rate))).reduce(add, [0, 0, 0] as Vec), left = len(add(add(applied.force, all.force), sprung));
    if (left > 0.01 * Math.max(1, len(applied.force), 0.05 * squeeze)) findings.push({ severity: 'warning', code: 'reactions_off', message: `Case "${a.name}": reactions miss the load by ${round(left)} N.`, location: null });
    const limits = (study.checks || []).filter((c: any) => c.kind === 'displacement').map((c: any) => {
      let value = 0; for (const n of c.faces ? nodesOf(c.faces) : fullRange(move.length / 3)) value = Math.max(value, Math.hypot(move[n * 3], move[n * 3 + 1], move[n * 3 + 2]));
      if (value > c.limit_mm) findings.push({ severity: 'error', code: 'displacement_over_limit', message: `Case "${a.name}": ${c.label || 'displacement'} ${round(value)} mm, more than the ${c.limit_mm} mm allowed.`, location: null });
      return { kind: 'displacement', label: c.label || 'Displacement', value: round(value, 4), limit: c.limit_mm, unit: 'mm', ratio: round(value / c.limit_mm), status: value > c.limit_mm ? 'fails' : 'passes' };
    });
    const row = { case: a.name, safety: judged.safety, parts, max_displacement_mm: round(far, 6), max_displacement_at_mm: roundVec([0, 1, 2].map((c) => mesh.xyz[farAt * 3 + c]) as Vec), applied_force_N: roundVec(applied.force), applied_moment_Nmm: roundVec(applied.moment, 1), fixtures: supports, ...(limits.length ? { checks: limits } : {}), ...(a.slip ? { slip: a.slip } : {}),
      ...(contacts.length ? { contact: touchOf(mesh, a.tables, contacts) } : {}), ...(study.probes ? { probes: study.probes.map((q: any) => probe(mesh, stress, move, q, partInfo, findings)) } : {}) };
    findings.push(...judged.findings.map((f) => ({ ...f, message: `Case "${a.name}": ${f.message}` })));
    for (const t of row.contact || []) if (!t.peak_pressure_MPa) findings.push({ severity: 'warning', code: 'joint_open', location: null, message: `Case "${a.name}": nothing presses ${t.joint} together any more.`, hint: 'Check that the parts are meant to come apart under this load.' });
    rows.push(row);
    loads.push({ name: a.name, forces: contacts.length ? null : service[cases.findIndex((c) => c.name === a.name)], parts: parts.map((p, i) => ({ name: p.name, stress: Math.max(p.peak_MPa, p.peak_gauss_MPa), von: stress.von[i] })) });
    if (!worst || (row.safety?.safety_factor ?? Infinity) < (worst.row.safety?.safety_factor ?? Infinity)) worst = { row, stress, move };
  }
  if (contacts.length && !tight.size && rows.some((x) => x.slip)) findings.push({ severity: 'warning', code: 'no_preload', location: null, message: 'There is friction contact but no preload, so whatever presses the parts together grows and shrinks with the load.', hint: 'Put a constant clamping force in loads as {"type": "preload", "between": [[face], [face]], "force_N": …}.' });
  if (!worst) return finish(out, { ok: false, path: file, findings: [], summary: `solved ${path.basename(file)}: no case held`, measurements: {} }, { cases: rows, assumptions }, findings);
  // Each part at its highest over all cases: the case that is worst for one part need not be for another.
  const highest = partInfo.map((p) => rows.flatMap((r) => (r.parts || []).filter((q: any) => q.ref === p.ref)).reduce((a: any, b: any) => (Math.max(b.peak_MPa, b.peak_gauss_MPa) > Math.max(a.peak_MPa, a.peak_gauss_MPa) ? b : a)));
  await buckling.look(out, mesh, boundary, loads, contacts.length ? new Map() : tight, ccxPath);
  const bent = buckling.report(); findings.push(...bent.findings);
  const w = worst.row, fatigue = study.fatigue ? judgeFatigue(study.fatigue, highest, findings) : null;
  const weakest = w.parts.find((p: any) => p.name === w.safety?.part) || w.parts[0];
  const glbExtras = { safety_factor: w.safety?.safety_factor, weakest_part: w.safety?.part, study: { ...study, load_case: w.case }, checks: w.checks || [], findings };
  fs.writeFileSync(path.join(out, 'result.glb'), deck.writeResultGlb(mesh, worst.stress.von, worst.move, glbExtras, `${path.parse(file).name} von Mises`));
  fs.rmSync(work, { recursive: true, force: true });
  const result = {
    ok: true, path: file, findings: [], written: ['result.json', 'result.glb', 'study.resolved.json'],
    summary: `solved ${path.basename(file)}: ${rows.length > 1 ? `worst case "${w.case}", ` : ''}peak ${round(weakest.peak_MPa)} MPa`,
    measurements: {
      max_von_mises_MPa: round(Math.max(...w.parts.map((p: any) => p.peak_MPa))), max_von_mises_gauss_MPa: round(Math.max(...w.parts.map((p: any) => p.peak_gauss_MPa))), max_von_mises_at_mm: w.parts.reduce((a: any, b: any) => (b.peak_MPa > a.peak_MPa ? b : a)).peak_at_mm, max_displacement_mm: w.max_displacement_mm,
      yield_MPa: weakest.yield_MPa, worst_case: w.case, cases: rows, mesh: { ...meshInfo, solver: `${meshInfo.solver}, loads and contact by Clanker` },
    },
  };
  return finish(out, result, { safety: w.safety, ...(assumptions.length ? { assumptions } : {}), ...(fatigue ? { fatigue } : {}), ...bent.measured }, findings, true);
}

/** The directions a support holds: 1 to 3 for x to z, or null for a roller that is round or slanted. */
function heldAxes(book: FaceBook, x: any): number[] | null {
  if (x.type === 'hold' || x.type === 'edge') {
    if (!/^(?!.*(.).*\1)[xyz]{1,3}$/.test(x.axes || '')) throw new Error(`A support of type "${x.type}" needs axes: "x", "yz" and so on.`);
    if (x.type === 'edge' && x.faces.length !== 2) throw new Error('A support of type "edge" takes the two faces that meet at the edge.');
    return [...x.axes].map((a) => 'xyz'.indexOf(a) + 1);
  }
  if (x.type !== 'roller') return [1, 2, 3];
  const axes = new Set<number>(x.faces.map((ref: string) => {
    const part = book.parts.find((p) => ref.startsWith(`${p.ref}/`)) || book.part();
    return (book.faces(part).find((f) => f.ref === ref)?.normal || []).findIndex((v) => Math.abs(v) > 0.999999) + 1;
  }));
  return axes.size === 1 && !axes.has(0) ? [...axes] : null;
}

/** The solver's lines for supports that hold single directions or an edge. */
function supportLines(book: FaceBook, fixtures: any[], heldNodes: (x: any) => Set<number>): string[] {
  const held = new Set<string>();
  for (const x of fixtures) {
    const axes = heldAxes(book, x), nodes = heldNodes(x);
    if (!axes) throw new Error(`Next to "hold" and "edge" supports, a roller takes flat faces square to one of x, y and z. ${x.faces.join(', ')} are not.`);
    if (!nodes.size) throw new Error(`${x.faces.join(' and ')} share no edge.`);
    for (const n of nodes) for (const a of axes) held.add(`${n}, ${a}, ${a}`);
  }
  return [...held];
}

/** What every contact carries. Single points of a contact scatter by half and more, so the peak is a mean over an element face and its neighbours. */
function touchOf(mesh: any, tables: any[], contacts: any[]): any[] {
  const press = tables.filter((t) => /^contact stress/.test(t.title)), sums = contacts.map((_c, i) => tables.find((t) => new RegExp(`^statistics for slave set SLAVE${i},`).test(t.title))); // a joint that has opened has no such table
  // The size of the whole force the joint passes on. `normal_N` is along the face's mean direction, which says little on a round seat.
  const whole = (i: number) => { const f = sums[i]?.rows[0]; return f?.length === 6 ? { force_N: round(Math.hypot(f[0], f[1], f[2]), 1) } : {}; };
  const skin = new Map<string, any>(mesh.skin.map((t: any) => [`${t.element}/${t.side}`, t]));
  return contacts.map((c, i) => {
    const faces = new Map<string, { sum: number; count: number }>(), around = new Map<number, { force: number; area: number }>();
    for (const r of press[i]?.rows || []) { const key = `${r[0]}/${r[1]}`, f = faces.get(key) || { sum: 0, count: 0 }; f.sum += r.at(-3)!; f.count += 1; faces.set(key, f); }
    for (const [key, f] of faces) {
      const t = skin.get(key), area = deck.areaCentre(mesh, [t]).area;
      for (const n of t.nodes.slice(0, 3)) { const a = around.get(n) || { force: 0, area: 0 }; a.force += area * f.sum / f.count; a.area += area; around.set(n, a); }
    }
    const total = sums[i]?.rows.at(-1);
    return { joint: `${c.between[0].name} ↔ ${c.between[1].name}`, peak_pressure_MPa: round([...around.values()].reduce((top, a) => Math.max(top, a.force / a.area), 0), 2), ...(total?.length === 3 ? { area_mm2: round(total[0], 2), normal_N: round(Math.abs(total[1]), 1), ...whole(i) } : {}) };
  });
}

/** Stress and movement at the mesh node nearest to a point. */
function probe(mesh: any, stress: any, move: Float64Array, want: any, parts: any[], findings: Finding[]): any {
  if (!isVec(want.at_mm)) throw new Error('A probe needs at_mm: [x, y, z].');
  const only = want.part === undefined ? -1 : parts.findIndex((p) => p.ref === want.part || p.name === want.part);
  if (want.part !== undefined && only < 0) throw new Error(`No part is called "${want.part}".`);
  let near = Infinity, node = 0, part = 0;
  for (const e of mesh.elements) if (only < 0 || e.part === only) for (const n of e.nodes) {
    const d = Math.hypot(mesh.xyz[n * 3] - want.at_mm[0], mesh.xyz[n * 3 + 1] - want.at_mm[1], mesh.xyz[n * 3 + 2] - want.at_mm[2]);
    if (d < near) { near = d; node = n; part = e.part; }
  }
  const s = stress.tensor(part, node) as number[], at = roundVec([0, 1, 2].map((c) => mesh.xyz[node * 3 + c]) as Vec, 6), name = want.name || `[${want.at_mm.join(', ')}]`;
  if (near > 0.5) findings.push({ severity: 'warning', code: 'probe_off', location: null, message: `Probe ${name} reads the nearest mesh node, ${round(near, 2)} mm away.`, hint: 'Refine the mesh there.' });
  return { name, part: parts[part].name, node_mm: at, off_mm: round(near), stress_MPa: Object.fromEntries(['xx', 'yy', 'zz', 'xy', 'xz', 'yz'].map((k, i) => [k, round(s[i], 4)])), von_mises_MPa: round(deck.mises(s)), displacement_mm: roundVec([0, 1, 2].map((c) => move[node * 3 + c]) as Vec, 6) };
}
function* fullRange(n: number) { for (let i = 0; i < n; i++) yield i; }

/** A round contact needs about sixteen elements around it, or the two meshed cylinders do not fit into each other. */
function roundContacts(book: FaceBook, contacts: any[], mesh: any): any[] {
  const out: any[] = [];
  for (const c of contacts) {
    // Faces the study names are the contact; otherwise any two of one radius that sit together.
    const [a, b] = c.between.map((p: Part) => book.faces(p).filter((f) => f.surface === 'cylinder' || f.surface === 'sphere').slice(0, 40));
    for (const f of a) for (const g of b) {
      if (f.surface !== g.surface) continue;
      const r = book.radius(f);
      if (!r || Math.abs(book.radius(g) - r) > 0.02 * r || len(sub(f.center_mm, g.center_mm)) > 4 * r + (f.area_mm2 + g.area_mm2) / (4 * Math.PI * r)) continue;
      const small = f.area_mm2 < g.area_mm2 ? f : g, size = round(0.4 * r, 3);
      if (mesh?.size_mm && mesh.size_mm <= size) continue;
      // Where both faces are. Boxes that miss each other: a fillet that only happens to have the pin's radius.
      const lo = f.box && g.box ? f.box.min.map((v: number, k: number) => Math.max(v, g.box!.min[k])) as Vec : null, hi = lo && f.box!.max.map((v: number, k: number) => Math.min(v, g.box!.max[k])) as Vec;
      if (lo && hi!.some((v, k) => v < lo[k] - 0.1)) continue;
      // One ball round a long pin would fill everything beside it with tiny elements, so it gets a row of small ones.
      const span = lo ? sub(hi!, lo) : null, along = span ? span.indexOf(Math.max(...span)) : -1;
      if (span && small.surface === 'cylinder' && span[along] > 4 * r && span.every((v: number, k: number) => k === along || v < 2.05 * r)) {
        const n = Math.ceil(span[along] / r), middle = lo!.map((v, k) => (v + hi![k]) / 2) as Vec;
        for (let i = 0; i < n; i++) out.push({ center_mm: roundVec(middle.map((v, k) => (k === along ? lo![k] + ((i + 0.5) / n) * span[along] : v)) as Vec), radius_mm: round(1.25 * r, 2), size_mm: size });
        continue;
      }
      const ball = { center_mm: roundVec(small.center_mm), radius_mm: round(small.surface === 'sphere' ? 2 * r : Math.hypot(2 * r, small.area_mm2 / (2 * Math.PI * r)), 2), size_mm: size };
      if (!out.some((o) => JSON.stringify(o) === JSON.stringify(ball))) out.push(ball);
    }
  }
  return out;
}

/** Four nodes far apart on a face: enough to stop every rigid movement of a part. */
function corners(mesh: any, nodes: number[]): number[] {
  const at = (n: number): Vec => [mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]], picked = [nodes[0]];
  while (picked.length < Math.min(4, nodes.length)) {
    let best = nodes[0], far = -1;
    for (const n of nodes) { const d = Math.min(...picked.map((p) => len(sub(at(n), at(p))))); if (d > far) { far = d; best = n; } }
    picked.push(best);
  }
  return picked;
}

/**
 * Preload first, then the service load, then more of it until the joint slides. A run per case and friction value.
 * `used` is the share of the available friction in use: it reaches 1 exactly when the whole contact slides.
 */
async function solveContact({ book, mesh, study, out, contacts, cases, service, tight, boundary, loose, partRefs, findings, ccxPath }: any): Promise<any[]> {
  const slipMargin = study.slip_margin ?? 1.5, moduli = [...mesh.model.matchAll(/\*ELASTIC[^\n]*\n\s*([\d.E+-]+)/gi)].map((m) => Number(m[1])), stiffest = Math.max(...moduli), softest = Math.min(...moduli);
  const squeeze = [...tight.values()].reduce((sum: number, f: any) => sum + len(f), 0) / 2;
  // A load as one force: its resultant, and its moment over the size of what has to carry it. A pure twist has no resultant.
  const effort = (forces: any, about: Vec, arm: number) => { const r = deck.resultant(mesh, forces, about); return len(r.force) + len(r.moment) / arm; };
  const surfaces = contacts.map((c: any) => {
    const faces = c.faces || touchingFaces(mesh, c.between);
    // The finer side belongs on the slave surface, where the contact is integrated.
    const [a, b] = deck.facing(mesh, ...faces.map((f: string[]) => deck.facesOnMesh(mesh, f))), size = (t: any[]) => deck.areaCentre(mesh, t).area / t.length;
    const label = `${c.between[0].name} ↔ ${c.between[1].name}`, fit = fitted(book, mesh, a, b), miss = fit.miss, A = deck.areaCentre(mesh, a), B = deck.areaCentre(mesh, b), area = Math.min(A.area, B.area), pressure = Math.max(squeeze, ...service.map((f: any) => effort(f, A.centre, Math.sqrt(area))), 1) / area;
    if (miss && miss.worst > 0.05) findings.push({ severity: 'warning', code: 'contact_mesh_coarse', location: null, message: `${label}: the two meshed faces miss each other by up to ${round(miss.worst)} mm. Stress near the contact is not reliable.`, hint: 'Use a smaller mesh.size_mm, or mesh.refine around the contact.' });
    if (fit.play > 0.001 && fit.play <= 0.02) findings.push({ severity: 'warning', code: 'clearance_closed', location: null, message: `${label}: the solve closes the ${round(fit.play)} mm between the two radii, so the contact is wider and its pressure lower than in the real fit.`, hint: 'Read the contact pressure as a lower bound.' });
    // Stiff enough that the joint gives far less than the parts do, but no stiffer than the misfit of two round meshes allows.
    const wanted = 100 * softest / Math.sqrt(area), allowed = miss ? pressure / Math.min(0.01, Math.max(1e-9, 3 * miss.typical)) : Math.max(wanted, pressure / 0.01);
    return { slave: size(a) <= size(b) ? a : b, master: size(a) <= size(b) ? b : a, label, friction: c.friction, stiffness: Math.min(10 * stiffest, allowed), adjust: fit.adjust };
  });
  ownFaces(surfaces);
  const wanted = [...new Set(contacts.flatMap((c: any) => (Array.isArray(c.friction) ? c.friction : [c.friction ?? 0.15])))].sort((x: any, y: any) => x - y) as number[];
  if (wanted.some((mu) => !(mu >= 0 && mu < 2))) throw new Error('contacts.friction is a number or a list, from 0 to 2.');
  const lists = [...new Set(contacts.filter((c: any) => Array.isArray(c.friction)).map((c: any) => JSON.stringify(c.friction)))];
  if (!wanted.length) throw new Error('contacts.friction is empty.');
  if (lists.length > 1) throw new Error('Give every joint with a friction range the same list: its values are solved together, one after the other.');
  const ranged = lists.length > 0, runs = ranged ? wanted : [NaN];
  // Each loose body hangs on its own very soft springs and is followed by them. Where supports guide every part, a few nodes of the
  // joint are followed; a guided roller touches along a line only once it has moved a micron, and springs a hundred times softer carry it there.
  const seats = surfaces.flatMap((s: any, i: number) => [s.slave, s.master].map((t: any[]) => ({ part: partRefs[t[0].part] as string, nodes: corners(mesh, [...new Set<number>(t.flatMap((x: any) => x.nodes))]) })));
  const watch = loose.length ? [] : seats.flatMap((s: any) => s.nodes), bridge = !loose.length && surfaces.some((s: any) => !s.adjust);
  const place = (n: number): Vec => [mesh.xyz[n * 3], mesh.xyz[n * 3 + 1], mesh.xyz[n * 3 + 2]], owner = new Map<number, string>(mesh.elements.flatMap((e: any) => e.nodes.map((n: number) => [n, partRefs[e.part]])));
  const bodies = (loose.length ? loose : bridge ? [...new Set<string>(seats.map((s: any) => s.part))].map((ref) => ({ parts: [ref], nodes: [...new Set<number>(seats.filter((s: any) => s.part === ref).flatMap((s: any) => s.nodes))] })) : []).map((b: any) => {
    const hub = mul(b.nodes.map(place).reduce(add, [0, 0, 0] as Vec), 1 / b.nodes.length), arm = Math.max(1e-3, Math.sqrt(b.nodes.reduce((s: number, n: number) => s + len(sub(place(n), hub)) ** 2, 0) / b.nodes.length));
    return { nodes: b.nodes as number[], joints: contacts.flatMap((c: any, i: number) => (c.between.some((p: Part) => b.parts.includes(p.ref)) ? [i] : [])) as number[], load: (forces: any) => effort(new Map([...forces].filter(([n]: any) => b.parts.includes(owner.get(n)))), hub, arm) };
  });
  const jobs = cases.flatMap((c: any, i: number) => runs.map((mu) => ({ c, i, mu })));
  const answers: any[] = [];
  const taken = new Set<string>();
  const solve = async ({ c, i, mu }: any) => {
    const order = i * 100 + (ranged ? runs.indexOf(mu) : 0), name = `${c.name}${ranged ? ` · µ ${mu}` : ''}`, plain = `solve-${name.replace(/[^\w.-]+/g, '-')}`, dir = path.join(out, taken.has(plain) ? `${plain}-${order}` : plain);
    taken.add(plain);
    fs.mkdirSync(dir, { recursive: true });
    const pairs = surfaces.map((s: any) => ({ ...s, friction: Array.isArray(s.friction) ? mu : s.friction ?? 0.15 })), smooth = pairs.every((p: any) => p.friction === 0); // nothing holds a frictionless joint, so there is no slip factor to look for
    const at = (k: number) => deck.addForces(new Map(tight), service[i], k);
    // A body is measured by the load on itself: a large force on some other part must not make its own sliding look small.
    const own = bodies.map((b: any) => b.load(service[i])), top = Math.max(0, ...own) || effort(service[i], [0, 0, 0], 100);
    const springs = bodies.map((b: any, k: number) => { const load = Math.max(own[k] > 1e-6 * top ? own[k] : top, 1e-3 * squeeze, 1e-6); return { nodes: b.nodes, joints: b.joints, load, rate: (bridge ? 5e-4 : 0.05) * load / b.nodes.length }; });
    const topFactor = slipMargin * 1.5, span = topFactor - 1, coarseLoad = Math.min(0.25, span), useCoarse = !smooth && coarseLoad > 0.05 + 1e-6;
    const coarseInc = useCoarse ? Math.min(1, coarseLoad / span) : Math.min(0.1, 0.05 / span);
    // Frictionless contact is elastic and path-independent: flat/Hertz contacts solve in 1 step, while fitted curved seats
    // (where half the arc separates) use 2 increments (0.5) so the active contact set settles without hitting the 16-iteration cap.
    // Friction joints ramp to 1x in 0.2 steps, hold to print stresses + save a restart checkpoint, and sweep overload coarsely (0.25x),
    // refining only the slipping bracket in 0.05x steps via *RESTART when a joint actually slips.
    const smoothInc = pairs.some((p: any) => (p.adjust || 0) >= 0.01) ? 0.5 : 1;
    const steps: any[] = smooth
      ? [...(tight.size ? [{ forces: at(0), full: true, increment: 1 }] : []), { forces: at(1), full: true, increment: smoothInc }]
      : [...(tight.size ? [{ forces: at(0), full: true, increment: 1 }] : []), { forces: at(1), full: false, increment: 0.2 }, { forces: at(1), full: true, increment: 1, restartWrite: useCoarse }, { forces: at(topFactor), full: false, increment: coarseInc }];
    if (bridge && !smooth) Object.assign(steps[0], { start: 0.01 });
    fs.writeFileSync(path.join(dir, 'ccx.inp'), deck.writeDeck(mesh, { steps, boundary, contacts: pairs, springs, watch }));
    progress(`${name}: contact solve, ${mesh.elements.length} elements`);
    const slaves = pairs.map((p: any) => p.slave), perJoint = (raw: any[]) => deck.jointTables(raw, slaves);
    const first = tight.size ? 1 : 0, serviceTime = smooth ? first + 1 : first + 2;
    const trackOpts = { bodies: springs.length ? springs : [{ nodes: watch, joints: pairs.map((_p: any, k: number) => k), rate: 0, load: 1 }], first, squeeze, top: topFactor, end: smooth ? serviceTime : first + 3 };
    const track = (tables: any[], end?: number, settledTime?: number) => slipTrack(tables, pairs, { ...trackOpts, ...(end !== undefined ? { end } : {}), ...(settledTime !== undefined ? { settledTime } : {}) });
    let run = await runCcx(dir, smooth ? undefined : (raw, sta) => { const t = track(perJoint(raw), undefined, sta); return t.slipsAt !== null || !t.seated; }, { ccxPath });
    let tables = perJoint(run.tables), t = track(tables, undefined, lastStaTime(path.join(dir, 'ccx.sta')));
    const routPath = path.join(dir, 'ccx.rout');
    if (useCoarse && t.seated && t.holdsTo >= 1 && (t.slipsAt !== null || (!run.finished && !run.cut && t.nearly)) && fs.existsSync(routPath)) {
      // Refine only the [lo, hi] bracket in 0.05x steps from the saved Step (first + 2) checkpoint.
      const lo = t.holdsTo <= 1.05 ? 1 : round(t.holdsTo - 0.05, 4);
      const hi = Math.min(topFactor, round((t.slipsAt ?? (t.holdsTo + coarseLoad)) + 0.05, 4));
      if (hi - lo > 0.05 + 1e-6) {
        const rinPath = path.join(dir, 'fine.rin');
        fs.renameSync(routPath, rinPath);
        const hasJump = lo > 1 + 1e-6, fineSteps: any[] = [];
        if (hasJump) fineSteps.push({ forces: at(lo), increment: 1 });
        fineSteps.push({ forces: at(hi), increment: Math.min(1, 0.05 / Math.max(0.05, hi - lo)) });
        fs.writeFileSync(path.join(dir, 'fine.inp'), deck.writeRestartDeck(mesh, { readStep: serviceTime, steps: fineSteps, contacts: pairs, springs, watch }));
        const prefix = tables.filter((x: any) => x.time <= serviceTime + 1e-6);
        const jumpEnd = hasJump ? serviceTime + 1 : serviceTime;
        const mapTime = (rawTime: number) => {
          const f = hasJump && rawTime <= jumpEnd + 1e-6 ? 1 + (rawTime - serviceTime) * (lo - 1) : lo + (rawTime - jumpEnd) * (hi - lo);
          return serviceTime + (f - 1) / span;
        };
        const remap = (fineRaw: any[]) => perJoint(fineRaw).map((x: any) => ({ ...x, time: mapTime(x.time) }));
        const fineEnd = serviceTime + (hi - 1) / span;
        const fineRun = await runCcx(dir, (raw, sta) => { const ft = track([...prefix, ...remap(raw)], fineEnd, sta >= 0 ? mapTime(sta) : -1); return ft.slipsAt !== null; }, { job: 'fine', ccxPath });
        run = { ...fineRun, finished: fineRun.finished && hi >= topFactor - 1e-6 };
        const fineSta = lastStaTime(path.join(dir, 'fine.sta'));
        t = track([...prefix, ...remap(fineRun.tables)], fineEnd, fineSta >= 0 ? mapTime(fineSta) : -1);
        try { fs.unlinkSync(rinPath); } catch { /* ignore */ }
      }
    }
    try { if (fs.existsSync(routPath)) fs.unlinkSync(routPath); } catch { /* ignore */ }
    if (!t.seated) {
      findings.push({ severity: 'error', code: 'preload_not_seated', location: null, message: `${name}: the preload does not press the parts together, it pushes them away.`, hint: 'Pick the two outer faces that the bolt or clamp squeezes, or give preload.axis.' });
      answers.push({ name, order, slip: { friction: ranged ? mu : pairs.map((p: any) => p.friction), seated: false, holds: false }, forces: at(1), tables: null });
      return;
    }
    // A joint about to slide can stop the solver from converging. Anything else that ends early says nothing about sliding.
    if (t.slipsAt === null && !run.finished && (run.cut || !t.nearly)) {
      findings.push({ severity: 'error', code: 'not_solved', location: null, message: `${name}: CalculiX ${run.cut || 'stopped'} before it had an answer${t.holdsTo ? ` (the joint held up to ${t.holdsTo} × the load)` : ''}. ${mesh.elements.length > 8000 ? `The mesh has ${mesh.elements.length} elements, which is a lot for contact.` : run.log.trim().split('\n').slice(-2).join(' ')}`, hint: `${run.cut ? 'Close other programs and solve one case at a time, or s' : 'S'}et a larger mesh.size_mm and refine only near the contact.` });
      answers.push({ name, order, slip: { friction: ranged ? mu : pairs.map((p: any) => p.friction), solved: false, holds: false }, forces: at(1), tables: null });
      return;
    }
    const slipsAt = t.slipsAt ?? (run.finished ? null : round(t.holdsTo + 0.05)), reached = tables.filter((x: any) => Math.abs(x.time - serviceTime) < 1e-6 && x.rows.length);
    const complete = reached.some((x: any) => /^stresses/.test(x.title));
    const slip = { friction: ranged ? mu : pairs.map((p: any) => p.friction), holds: t.holdsTo >= 1 && (slipsAt === null || slipsAt > 1), ...(springs.length ? { helper_springs_pct: round(100 * t.sprung, 2) } : {}), ...(t.spent !== null ? { friction_used_up_at: t.spent } : {}), slip_factor: slipsAt === null ? `over ${round(t.holdsTo, 2)}` : t.holdsTo, slips_at: slipsAt, required: slipMargin, joints: t.joints };
    if (slip.holds && !complete) { findings.push({ severity: 'error', code: 'not_solved', location: null, message: `${name}: CalculiX stopped before it printed the stresses.`, hint: 'Set a larger mesh.size_mm and refine only near the contact.' }); }
    // The springs that keep loose parts from flying off must not be what carries the load.
    if (slip.holds && t.sprung > 0.02) findings.push({ severity: t.sprung > 0.1 ? 'error' : 'warning', code: 'springs_carry', location: null, message: `${name}: the helper springs carry ${round(100 * t.sprung, 1)} % of the load instead of the joint, so the result looks that much better than it is.`, hint: 'Something is hardly held: check the contact faces and supports, or stiffen the part.' });
    if (!slip.holds) findings.push({ severity: 'error', code: 'slips', location: null, message: `${name}: the joint slides at ${t.holdsTo ? '' : 'or below '}${slipsAt} × the load.`, hint: 'More preload, more friction, or a form fit.' });
    else if (slipsAt !== null && t.holdsTo < slipMargin) findings.push({ severity: 'warning', code: 'slip_margin_low', location: null, message: `${name}: the joint slides at ${slipsAt} × the load, under the ${slipMargin} asked for.`, hint: 'More preload, more friction, or a form fit.' });
    answers.push({ name, order, slip: smooth && run.finished ? undefined : slip, forces: at(1), tables: complete ? reached : null, springs });
    // The service load can relieve a part that yielded while the bolt was tightened, so that moment is judged too, once.
    if (tight.size && !order) answers.push({ name: 'tightening only', order: Infinity, forces: at(0), tables: tables.filter((x: any) => Math.abs(x.time - 1) < 1e-6 && x.rows.length), springs });
  };
  // Each run uses up to four cores and about 0.11 MB per element (1.5 GB for 13,500); a computer that runs out of memory ends the solver.
  const room = Math.max(1, Math.floor((0.7 * os.freemem()) / (mesh.elements.length * 0.15e6)));
  const lane = async () => { for (let job; (job = jobs.shift());) await solve(job); };
  await Promise.all(Array.from({ length: Math.min(3, room, jobs.length, Math.max(1, os.cpus().length - 2)) }, lane));
  if (!answers.length) throw new Error('Nothing was solved.');
  return answers.sort((a, b) => a.order - b.order);
}

/**
 * A contact row names only its slave face, so one face cannot serve two joints. A ball between two jaws then leads both: all joints
 * change sides together, because a body that leads one contact and follows in the other makes solvers wander.
 */
function ownFaces(surfaces: { slave: any[]; master: any[] }[]) {
  const clash = () => { const all = surfaces.flatMap((s) => s.slave.map((t) => `${t.element}/${t.side}`)); return new Set(all).size < all.length; };
  const turn = (list: typeof surfaces) => { for (const s of list) [s.slave, s.master] = [s.master, s.slave]; };
  if (!clash()) return;
  turn(surfaces); if (!clash()) return;
  turn(surfaces);
  for (const s of surfaces) { turn([s]); if (!clash()) return; turn([s]); }
  throw new Error('Several contacts share the same faces on both sides. Split the shared face in the model.');
}

/**
 * Follows the joints while the load grows. Each body has its helper springs (`rate` each, 0 where supports guide it), the joints that
 * hold it and the load on it as one force. It slides when its movement since the preload runs away, or when friction is used up and the
 * springs start to carry: a joint that slides from the first step on has no steadier pace to compare with.
 */
function slipTrack(tables: any[], pairs: any[], { bodies, first, top, squeeze = 0, end = first + 3, settledTime = -1 }: { bodies: { nodes: number[]; joints: number[]; rate: number; load: number }[]; first: number; top: number; squeeze?: number; end?: number; settledTime?: number }) {
  let seated = true, used = 0, holdsTo = 0, slipsAt: number | null = null, spent: number | null = null, joints: any[] = [], pair = 0, time = -1, states: any[] = [], now = new Map<number, number[]>(), start = new Map<number, number[]>(), sprung = 0;
  const past = bodies.map(() => ({ moved: 0, factor: 0, pace: 0 }));
  const travel = (b: { nodes: number[] }) => b.nodes.reduce((s, n) => { const u = now.get(n), o = start.get(n) || [0, 0, 0]; return u ? s + Math.hypot(u[0] - o[0], u[1] - o[1], u[2] - o[2]) : s; }, 0);
  const close = () => {
    if (first && Math.abs(time - first) < 1e-9) { if (bodies.some((b) => travel(b) * b.rate > 0.05 * squeeze)) seated = false; start = now; } // what tightening moved is not sliding
    if (time <= first + 1e-9 || states.length < pairs.length || (time > first + 1 + 1e-9 && time <= first + 2 + 1e-9)) return; // preload, or the hold that prints the stresses
    const factor = time <= first + 1 + 1e-9 ? time - first : 1 + (time - first - 2) * (top - 1), grips = (list: any[]) => list.filter((s) => s?.pressed && s.friction > 0); // a smooth pin has no friction to use up
    const grip = grips(states);
    used = grip.length ? Math.min(...grip.map((s) => s.used)) : 0;
    // Friction that is used up everywhere is not sliding yet: the local friction forces need not all point against the load, and a pin
    // in its hole goes on carrying by its shape. Sliding is what follows, movement that runs away. `spent` keeps the earlier load.
    if (grip.length && grip.every((s) => s.used >= 0.995)) spent ??= round(factor, 2); else spent = null;
    let most = 0;
    bodies.forEach((b, i) => {
      const p = past[i], moved = travel(b), pace = (moved - p.moved) / Math.max(1e-9, factor - p.factor), share = b.rate * moved / (factor * b.load), mine = grips(b.joints.map((k) => states[k])), full = mine.filter((s) => s.used >= 0.995).length;
      p.pace ||= pace; most = Math.max(most, share);
      // Without springs nothing stops a sliding body: the solver gives up or it is gone. Up to then the last points letting go only look fast.
      const runaway = b.rate ? pace > 8 * p.pace && share > 0.01 : pace > 100 * p.pace, adrift = full > 0 && share > (full === mine.length ? 0.01 : 0.05);
      if (slipsAt === null && (runaway || adrift)) slipsAt = round(factor, 2);
      p.moved = moved; p.factor = factor;
    });
    if (slipsAt === null) { holdsTo = round(factor, 2); if (factor <= 1 + 1e-9) { joints = states.map(({ friction: _f, ...s }) => s); sprung = most; } }
  };
  for (const t of tables) {
    if (Math.abs(t.time - time) > 1e-9) { close(); time = t.time; pair = 0; states = []; }
    if (/NSOFT|NWATCH/.test(t.title)) now = new Map(t.rows.map(([n, ...u]: number[]) => [n, u]));
    if (/^contact stress/.test(t.title)) {
      let press = 0, shear = 0, sliding = 0; const mu = pairs[pair].friction;
      for (const r of t.rows) { const [p, a, b] = r.slice(-3), s = Math.hypot(a, b); press += p; shear += s; if (s > 0.985 * mu * p) sliding += 1; }
      // Counted per contact point, not per area. No point can pass mu * p, so 1 still means that all of them have reached it.
      states[pair] = { joint: pairs[pair].label, friction: mu, pressed: press > 0, used: mu && press ? round(shear / (mu * press)) : 0, sliding_share: t.rows.length ? round(sliding / t.rows.length, 2) : 0 };
      pair += 1;
    }
  }
  // The last block may still be being written; it counts once the next one starts, .sta confirms it finished, or the run ended with a full step.
  if (Math.abs(time - end) < 1e-6 || (time >= 0 && time <= settledTime + 1e-5) || (first && Math.abs(time - first) < 1e-9)) close();
  return { holdsTo, slipsAt, spent, joints, seated, sprung, nearly: used > 0.9 };
}

/**
 * `miss` is the meshing misfit where two round faces of one radius lie in each other, or null where there is none to fear: flat
 * faces mesh exactly, and the gap beside a line contact is real. `play` is the difference of the two radii.
 * `adjust` is how far slave nodes may be moved onto the other face before the solve: across the misfit of round seats, and not at all
 * for a roller on a plate or on another roller, where closing the real gap beside the line flattens it and raises its pressure.
 */
function fitted(book: FaceBook, mesh: any, a: any[], b: any[]): { miss: { typical: number; worst: number } | null; play: number; adjust: number } {
  const byFace = (tris: any[]) => { const map = new Map<string, any[]>(); for (const t of tris) { const ref = mesh.faces[t.face], list = map.get(ref); if (list) list.push(t); else map.set(ref, [t]); } return map; };
  const find = (ref: string) => book.faces(book.parts.find((p) => ref.startsWith(`${p.ref}/`)) || book.part()).find((f) => f.ref === ref)!;
  const round_ = new Set(['cylinder', 'sphere']);
  // Normals that spread apart belong to a bulge, normals that lean together to a hollow.
  const bulge = (tris: any[]) => { const at: [Vec, Vec][] = []; deck.overSurface(mesh, tris, (p: Vec, n: Vec) => { at.push([p, n]); }); const mean = (k: 0 | 1) => mul(at.map((v) => v[k]).reduce(add, [0, 0, 0] as Vec), 1 / at.length), P = mean(0), N = mean(1); return at.reduce((s, [p, n]) => s + dot(sub(n, N), sub(p, P)), 0); };
  let typical = 0, worst = 0, any = false, play = 0, flat = false;
  for (const [ra, ta] of byFace(a)) for (const [rb, tb] of byFace(b)) {
    const f = find(ra), g = find(rb);
    if (f.surface === 'plane' && g.surface === 'plane') flat = true;
    if (f.surface === 'plane' || g.surface === 'plane') continue;
    if (round_.has(f.surface) && round_.has(g.surface) && (f.surface !== g.surface || Math.abs(book.radius(f) - book.radius(g)) > 0.02 * book.radius(f))) continue;
    if (bulge(ta) * bulge(tb) >= 0) continue; // two bulges touch along a line or at a point
    if (round_.has(f.surface) && round_.has(g.surface)) play = Math.max(play, Math.abs(book.radius(f) - book.radius(g)));
    const m = deck.misfitOf(mesh, ta, tb); any = true; typical = Math.max(typical, m.typical); worst = Math.max(worst, m.worst);
  }
  return { miss: any ? { typical, worst } : null, play, adjust: any && play <= 0.02 ? 0.02 : flat ? 0.001 : 0 };
}

/** The faces two parts touch with: those whose triangles lie against the other part. */
function touchingFaces(mesh: any, between: Part[]): string[][] {
  // A face buried in a bonded joint, such as a pressed-in pin's, has no skin left and touches nothing.
  const exposed = new Set(mesh.skin.map((t: any) => mesh.faces[t.face])), mine = between.map((p) => mesh.faces.filter((r: string) => r.startsWith(`${p.ref}/`) && exposed.has(r)));
  const samples = mine.map((refs: string[]) => refs.map((ref) => { const points: Vec[] = [], normals: Vec[] = []; deck.overSurface(mesh, deck.facesOnMesh(mesh, [ref]), (p: Vec, n: Vec) => { points.push(p); normals.push(n); }); return { ref, points, normals }; }));
  const picked: Set<string>[] = [new Set(), new Set()];
  // Two faces are in contact where they run against each other (opposite normals) within a tenth of a millimetre.
  const cell = 3;
  const grids = samples[1].map((b: any) => {
    const g = new Map<string, number[]>();
    for (let j = 0; j < b.points.length; j++) {
      const p = b.points[j], k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)}`, list = g.get(k);
      if (list) list.push(j); else g.set(k, [j]);
    }
    return g;
  });
  for (const a of samples[0]) for (let bi = 0; bi < samples[1].length; bi++) {
    const b = samples[1][bi], g = grids[bi];
    let hits = 0;
    for (let i = 0; i < a.points.length; i++) {
      const p = a.points[i], na = a.normals[i], gx = Math.floor(p[0] / cell), gy = Math.floor(p[1] / cell), gz = Math.floor(p[2] / cell);
      let matched = false;
      outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const list = g.get(`${gx + dx},${gy + dy},${gz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (dot(na, b.normals[j]) > -0.94) continue;
          const d = sub(b.points[j], p), off = Math.abs(dot(d, na));
          if (off < 0.1 && len(d) < 3) { matched = true; break outer; }
        }
      }
      if (matched) hits += 1;
    }
    if (hits > 0.02 * a.points.length || hits > 6) { picked[0].add(a.ref); picked[1].add(b.ref); }
  }
  if (!picked[0].size || !picked[1].size) throw new Error(`${between[0].ref} and ${between[1].ref} do not touch. Name the contact faces: "faces": [[…], […]].`);
  return picked.map((s) => [...s]);
}

// ---------- Command ----------
/** `clanker-preview fea <part.step> --study study.json --out folder [--converge] [--pin-faces file.json]` */
async function runFea(file: string, opts: { study: string; out: string; converge?: boolean; pinFaces?: string }): Promise<any> {
  let study = JSON.parse(fs.readFileSync(opts.study, 'utf8'));
  const own = Boolean(study.contacts?.length || study.cases?.length || study.vehicle || study.probes?.length || (study.fixtures || []).some((x: any) => x.type === 'hold' || x.type === 'edge') || study.output?.reactions === 'per_fixture' || (study.loads || []).some((l: any) => OWN_LOADS.has(l.type)));
  let selectors = Boolean(opts.pinFaces); mapFaces(study, (e) => { if (typeof e !== 'string') selectors = true; return [e]; });
  const session = new CadSession(file);
  try {
    let book: FaceBook | null = null;
    if (own || selectors) {
      const setup = await session.setup();
      book = new FaceBook(file, setup, session);
    }
    if (opts.pinFaces) {
      fs.writeFileSync(opts.pinFaces, `${JSON.stringify(mapFaces(study, (e) => [typeof e === 'string' ? book!.pin(e) : e]), null, 2)}\n`);
      progress(`wrote ${opts.pinFaces}: its faces are found by place and shape, not by number`);
    }
    if (selectors) study = mapFaces(study, (e) => book!.resolve(e));
    if (study.output?.reactions) { const { reactions: _r, ...output } = study.output; study = { ...study, output }; }
    const out = path.resolve(opts.out);
    fs.mkdirSync(out, { recursive: true });
    if (!own) return await runPlain(session, study, out, opts);
    const buckling = new BucklingCheck(study);
    let result = await runOwn(file, study, out, book!, buckling, Boolean(opts.converge)), history: any[] | null = null, settled = true;
    if (!result.measurements?.mesh) return result;
    if (opts.converge) ({ result, history, settled } = await converge(study, result, (s) => runOwn(file, s, out, book!, buckling, true)));
    return finish(out, result, { safety: result.measurements.safety, ...(history ? { convergence: { settled, steps: history } } : {}) }, meshFindings(result.measurements, history, settled));
  } finally {
    session.close();
  }
}

/** The result in a few lines for a person; the JSON goes to stdout. */
function describeResult(result: any): string[] {
  const m = result.measurements || {}, L = [result.summary, ...(result.verdict ? [`verdict: ${result.verdict}${result.open.length ? ` (${result.open.join(', ')})` : ''}`] : [])];
  for (const p of m.safety?.parts || []) L.push(`  ${p.part}: ${p.nodal_peak_MPa} MPa averaged (safety ${p.nodal_safety_factor}) · ${p.gauss_peak_MPa} MPa raw (safety ${p.gauss_safety_factor})`);
  if (m.convergence) L.push(`  mesh check: ${m.convergence.steps.map((s: any) => `${round(s.peak_MPa, 1)} MPa at ${s.size_mm} mm`).join(' → ')}`);
  if (m.moments) L.push(`  support: force ${mul(m.moments.applied_force_N, -1).map((v: number) => round(v, 1)).join(', ')} N · moment ${m.moments.reaction_moment_Nmm.join(', ')} N·mm about ${m.moments.about_mm.join(', ')}`);
  for (const c of m.cases || []) L.push(`  ${c.case}: ${c.safety ? `safety ${c.safety.safety_factor} (${c.safety.part}) · ${c.max_displacement_mm} mm` : 'no stress result'}${c.slip ? ` · ${c.slip.holds ? `${c.slip.slips_at ? `holds, slides at ${c.slip.slips_at} × load` : `holds past ${c.slip.slip_factor.replace('over ', '')} × load`}` : `${c.slip.seated === false ? 'NOT SEATED, the preload does not press the parts together' : c.slip.solved === false ? 'NOT SOLVED' : `SLIDES at ${c.slip.slips_at} × load`}`}` : ''}`);
  if (m.buckling) L.push(`  buckling: ${m.buckling.factor === null ? 'none, whatever the size of the load' : `${m.buckling.factor} × the load (needs ${m.buckling.required}) · ${m.buckling.part}${m.buckling.case ? ` · ${m.buckling.case}` : ''}`}`);
  for (const f of m.fatigue || []) L.push(`  fatigue ${f.part}: ${f.safety_factor} (needs ${f.required}), estimate`);
  for (const a of m.assumptions || []) L.push(`  assumed: ${a}`);
  for (const f of result.findings || []) L.push(`${f.severity}: ${f.message}${f.hint ? ` ${f.hint}` : ''}`);
  return L;
}

module.exports = { runFea, runOwn, describeResult, vehicleCases, fatigueOf, ownFaces, endedFromOutside, converge, judge, verdictOf, errorLeft, hotSpots, thinWalls, slender, bucklingAsked, runLinear, mapFaces, slipTrack, roundContacts, FaceBook, cadJson };
