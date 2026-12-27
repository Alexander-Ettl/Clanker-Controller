'use strict';

// `clanker-preview collisions`: shared volume between the exact solids of a STEP file, as built and at every step of a movement.
// cad does the geometry. A plain STEP has no joints, so the ones from a Clanker controls file are put on a copy of it first.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

interface Joint { name: string; type: 'slide' | 'hinge' | 'turn'; axis: 'x' | 'y' | 'z'; bodies: (number | string)[]; pivot?: number[]; value: number; min: number; max: number }
interface Pose { label: string; values: Record<string, number> }

/** Bodies that go through the same joints move as one; the last joint in the file is the outermost. */
function linksOf(controls: Joint[]): { bodies: (number | string)[]; chain: number[] }[] {
  const chains = new Map<number | string, number[]>();
  controls.forEach((c, i) => { for (const b of new Set(c.bodies)) chains.set(b, [...(chains.get(b) || []), i]); });
  const groups = new Map<string, { bodies: (number | string)[]; chain: number[] }>();
  for (const [body, chain] of chains) { const key = chain.join(), g = groups.get(key); if (g) g.bodies.push(body); else groups.set(key, { bodies: [body], chain }); }
  return [...groups.values()];
}

/** Each joint alone from end to end, the others at rest, in at most `steps` steps. */
function posesOf(controls: Joint[], steps: number): Pose[] {
  const links = linksOf(controls), poses: Pose[] = [];
  controls.forEach((c, i) => {
    for (let s = 0; s <= steps; s++) {
      const at = c.min + (c.max - c.min) * s / steps;
      if (Math.abs(at - c.value) < 1e-9) continue; // as built
      const values: Record<string, number> = {};
      links.forEach((l, g) => l.chain.forEach((k) => { values[`j${k}_${g}`] = k === i ? Number((at - c.value).toFixed(6)) : 0; }));
      poses.push({ label: `${c.name} ${Number(at.toFixed(3))}${c.type === 'slide' ? ' mm' : '°'}`, values });
    }
  });
  return poses;
}

function readControls(file: string): Joint[] {
  if (fs.statSync(file).size > 65536) throw new Error('Controls must fit in 64 KB.');
  const list = JSON.parse(fs.readFileSync(file, 'utf8')).controls;
  if (!Array.isArray(list) || !list.length || list.length > 32) throw new Error('Expected 1 to 32 controls.');
  list.forEach((c: any, i: number) => {
    if (c.type === 'stretch') throw new Error(`Control "${c.name}" stretches the mesh. Exact solids cannot follow it: change the dimension in the CAD source.`);
    if (!['slide', 'hinge', 'turn'].includes(c.type) || !['x', 'y', 'z'].includes(c.axis) || !Array.isArray(c.bodies) || !c.bodies.length || ![c.min, c.max, c.value].every(Number.isFinite) || c.min > c.value || c.max < c.value || (c.type !== 'slide' && !(Array.isArray(c.pivot) && c.pivot.length === 3)))
      throw new Error(`Control ${i + 1} needs type, axis, bodies, min ≤ value ≤ max, and a pivot unless it slides.`);
  });
  return list;
}

const MODEL = `import copy
import json
import pathlib
import build123d as bd
from cad import model, step

HERE = pathlib.Path(__file__).parent


@model
def clanker_motion():
    spec = json.loads((HERE / "joints.json").read_text())
    leaves = []

    def walk(node, where):
        here = where * node.location
        kids = list(node.children)
        for kid in kids:
            walk(kid, here)
        if not kids:
            leaves.append((node, here))

    walk(step.read(spec["file"]), bd.Location())
    parts = []
    for node, where in leaves:
        part = copy.copy(node)
        part.parent = None
        part.location = where
        parts.append(part)
    names = [p.label for p in parts]

    def pick(body):
        if isinstance(body, int):
            if not 0 <= body < len(parts):
                raise ValueError(f"no body {body}: the file has {len(parts)}")
            return body
        hits = [i for i, n in enumerate(names) if n == body]
        if len(hits) != 1:
            raise ValueError(f"{len(hits)} bodies are called {body}")
        return hits[0]

    box = bd.Compound(children=[copy.copy(p) for p in parts]).bounding_box()
    far = box.max + (box.max - box.min) + bd.Vector(10, 10, 10)
    helper = 0

    def anchor():
        nonlocal helper
        cube = bd.Pos(far.X + helper, far.Y, far.Z) * bd.Box(0.1, 0.1, 0.1)
        cube.label = f"clanker_helper_{helper}"
        helper += 1
        return cube

    ground, moved, children = anchor(), set(), []
    for g, link in enumerate(spec["links"]):
        ids = [pick(b) for b in link["bodies"]]
        moved.update(ids)
        group = bd.Compound(children=[parts[i] for i in ids], label=f"moving_{g}")
        # The joint named last in the file is the outermost, so the chain runs from the ground inwards.
        parent = ground
        for at, k in enumerate(reversed(link["chain"])):
            c = spec["controls"][k]
            child = group if at == len(link["chain"]) - 1 else anchor()
            z = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}[c["axis"]]
            axis = bd.Axis(tuple(c.get("pivot") or (0, 0, 0)), z)
            span = (c["min"] - c["value"], c["max"] - c["value"])
            name = f"j{k}_{g}"
            # A slide's zero frame has only a position in build123d; a turn's also has the direction of its axis.
            frame = bd.Location(axis.position) if c["type"] == "slide" else bd.Plane(origin=axis.position, z_dir=axis.direction).location
            built = child.location
            if c["type"] == "slide":
                bd.LinearJoint(name, parent, axis=axis, linear_range=span)
            else:
                bd.RevoluteJoint(name, parent, axis=axis, angular_range=span)
            bd.RigidJoint(name, child, frame)
            if c["type"] == "slide":
                parent.joints[name].connect_to(child.joints[name], position=0)
            else:
                parent.joints[name].connect_to(child.joints[name], angle=0)
            off = built.inverse() * child.location
            if off.position.length > 1e-6 or max(abs(v) for v in off.orientation) > 1e-6:
                raise ValueError(f"joint {c['name']} moved its parts while it was put on")
            if child is not group:
                children.append(child)
            parent = child
        children.append(group)
    still = [p for i, p in enumerate(parts) if i not in moved]
    return bd.Compound(children=[ground, *still, *children], label="clanker_motion")


if __name__ == "__main__":
    print("MODEL-ID", clanker_motion().id)
`;

function cad(args: string[], retry = true): { stdout: string; stderr: string; status: number | null } {
  const run = spawnSync('cad', args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true });
  if (run.error) throw new Error(`Install text-to-cad (uv tool install cad). ${run.error.message}`);
  if (retry && /server is not running/i.test(`${run.stdout}${run.stderr}`)) {
    const start = spawnSync('cad', ['server', 'start'], { encoding: 'utf8', windowsHide: true });
    if (start.status) throw new Error(`cad server start failed: ${String(start.stderr).trim().split('\n').at(-1)}`);
    return cad(args, false);
  }
  return run;
}

/** @returns overlaps by pair with their volume and the poses they occur in; `ok` is false when any remains that was not allowed. */
function runCollisions(file: string, opts: { controls?: string | null; allow?: string[][]; steps?: number; minVolume?: number }): any {
  if (!/\.(?:stp|step|xbf)$/i.test(file)) throw new Error('collisions needs the exact solids of a STEP or XBF file. For a mesh use `inspect --check clearance`.');
  const controls = opts.controls ? readControls(opts.controls) : null, poses = controls ? posesOf(controls, opts.steps || 12) : [];
  if (poses.length > 400) throw new Error('That is more than 400 poses. Use fewer --steps.');
  const flags = [...(opts.allow || []).flatMap(([a, b]) => ['--fit', a, b]), ...(opts.minVolume ? ['--min-volume', String(opts.minVolume)] : []), '--json'];
  let run, dir = '';
  try {
    if (controls) {
      if (/\.xbf$/i.test(file)) throw new Error('--controls works on a STEP file.');
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-collisions-'));
      fs.writeFileSync(path.join(dir, 'motion.py'), MODEL);
      fs.writeFileSync(path.join(dir, 'joints.json'), JSON.stringify({ file, controls, links: linksOf(controls) }));
      const built = cad(['run', path.join(dir, 'motion.py')]), id = /MODEL-ID (\S+)/.exec(built.stdout)?.[1];
      if (!id) throw new Error(`The joints could not be put on the model: ${(built.stderr || built.stdout).trim().split('\n').slice(-3).join(' ')}`);
      run = cad(['model', 'interference', id, ...poses.flatMap((p) => ['--pose', JSON.stringify(p.values)]), ...flags]);
    } else run = cad([/\.xbf$/i.test(file) ? 'xbf' : 'step', 'interference', file, ...flags]);
  } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
  const line = run.stdout.slice(run.stdout.indexOf('{'));
  let answer: any; try { answer = JSON.parse(line); } catch { throw new Error((run.stderr || run.stdout).trim().split('\n').slice(-3).join(' ') || 'cad returned no result.'); }
  if (!answer.measurements?.overlaps) throw new Error(answer.error || answer.reason || answer.summary || 'cad returned no measurements.');
  const m = answer.measurements, byText = new Map(poses.map((p) => [JSON.stringify(p.values).replace(/\s/g, ''), p.label]));
  // cad names a pose its own way; the order it was given in is the reliable link back.
  const named = new Map<string, string>(); (m.poses || []).forEach((p: string, i: number) => named.set(p, i ? poses[i - 1]?.label || p : p));
  const label = (p: string) => named.get(p) || byText.get(p.replace(/\s/g, '')) || p;
  const tidy = (o: any) => ({ parts: o.between.map((r: string) => r.replace(/^[^/]+\//, '').replace(/^moving_\d+\//, '')), volume_mm3: Number(o.volume_mm3.toFixed(4)), poses: (o.poses || []).map(label) });
  const overlaps = m.overlaps.filter((o: any) => !o.between.some((r: string) => /clanker_helper_\d+$/.test(r))).map(tidy).sort((a: any, b: any) => b.volume_mm3 - a.volume_mm3);
  return { ok: !overlaps.length && !m.unmeasured?.length && !m.partial, file, exact: true, poses: 1 + poses.length, overlaps, allowed: (m.fits || []).map(tidy), unmeasured: m.unmeasured || [], partial: Boolean(m.partial), min_volume_mm3: m.resolved?.min_volume ?? null };
}

function describeCollisions(r: any): string[] {
  const span = (p: string[]) => (p.length > 4 ? `${p[0]} … ${p.at(-1)} (${p.length} poses)` : p.join(', '));
  return [
    `collisions: ${r.overlaps.length ? `${r.overlaps.length} pair${r.overlaps.length === 1 ? '' : 's'} share volume` : 'no shared volume'} · exact solids · ${r.poses} pose${r.poses === 1 ? '' : 's'}`,
    ...r.overlaps.map((o: any) => `  ${o.parts.join(' ↔ ')}: ${o.volume_mm3} mm³ · ${span(o.poses)}`),
    ...r.allowed.map((o: any) => `  allowed: ${o.parts.join(' ↔ ')}: ${o.volume_mm3} mm³`),
    ...(r.unmeasured.length ? [`  not measured: ${r.unmeasured.length} pair(s), so the result is not complete`] : []),
    ...(r.partial ? ['  cad stopped early: the result is not complete'] : []),
  ];
}

module.exports = { runCollisions, describeCollisions, linksOf, posesOf };
