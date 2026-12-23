// Writes a model with its motion as one .glb: rigid parts as animated nodes, solver results as a morph target with the
// peak field as vertex colours, characters with their skeleton, and the camera path as an animated camera.
// Blender, Godot, Unity, Windows 3D Viewer and the web play these natively. Appended to cad-viewer.js by the build.
(() => {
  'use strict';

  type Vec3 = number[];
  const motion = () => (globalThis as any).cadMotion;
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

  interface GlbOptions {
    /** Normals the viewer draws, one per triangle corner. */
    normals: Float32Array;
    upAxis?: string;
    fps?: number;
    partColor?: (part: number) => number[];
    fieldPaint?: Float32Array | null;
    fallbackAxis?: string;
    explodeAt?: (axis: string, amount: number) => { ids: Int32Array; count: number; offsets: Float32Array };
  }

  function writeGlb(scene: any, doc: any, opts: GlbOptions): Uint8Array {
    const M = motion(), A = (globalThis as any).cadAnalysis, up = opts.upAxis || 'z', fps = opts.fps || 30;
    const json: any = { asset: { version: '2.0', generator: 'Clanker Controller' }, scene: 0, scenes: [{ name: doc.name, nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], animations: [] };
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    const view = (data: ArrayBufferView, target = 0): number => {
      const raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength), pad = (4 - (raw.length % 4)) % 4;
      json.bufferViews.push({ buffer: 0, byteOffset: bytes, byteLength: raw.length, ...(target ? { target } : {}) });
      chunks.push(raw); if (pad) chunks.push(new Uint8Array(pad));
      bytes += raw.length + pad;
      return json.bufferViews.length - 1;
    };
    const SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
    const accessor = (data: Float32Array | Uint32Array | Uint16Array | Uint8Array, type: string, { target = 0, range = false, normalized = false } = {}): number => {
      const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint32Array ? 5125 : data instanceof Uint16Array ? 5123 : 5121, size = SIZE[type];
      const out: any = { bufferView: view(data, target), componentType, count: data.length / size, type, ...(normalized ? { normalized: true } : {}) };
      if (range) {
        out.min = new Array(size).fill(Infinity); out.max = new Array(size).fill(-Infinity);
        for (let i = 0; i < data.length; i++) { const c = i % size; if (data[i] < out.min[c]) out.min[c] = data[i]; if (data[i] > out.max[c]) out.max[c] = data[i]; }
      }
      json.accessors.push(out);
      return json.accessors.length - 1;
    };

    // Model axes -> what the viewer shows upright -> glTF's Y-up metres.
    const metres = A.unitToMm(scene.unit) / 1000;
    const turnVec = (p: Vec3): Vec3 => { const d = M.toDisplay(p, up); return [d[0], d[2], -d[1]]; };
    const columns = [turnVec([1, 0, 0]), turnVec([0, 1, 0]), turnVec([0, 0, 1])];
    const put = (out: Float32Array, o: number, x: number, y: number, z: number, k: number) => {
      for (let r = 0; r < 3; r++) out[o + r] = (columns[0][r] * x + columns[1][r] * y + columns[2][r] * z) * k;
    };

    // ----- animation -----
    const frames = Math.max(2, Math.round(doc.duration * fps) + 1);
    const times = Float32Array.from({ length: frames }, (_, i) => doc.duration * i / (frames - 1));
    const samples = Array.from(times, (t) => M.evaluate(doc, t, scene));
    const main = { name: doc.name, samplers: [] as any[], channels: [] as any[] };
    let timeAccessor = -1;
    const animate = (node: number, path: string, values: Float32Array, interpolation = 'LINEAR') => {
      const size = values.length / frames;
      let still = true;
      for (let i = size; still && i < values.length; i++) if (Math.abs(values[i] - values[i % size]) > 1e-7) still = false;
      if (still) return false;
      if (timeAccessor < 0) timeAccessor = accessor(times, 'SCALAR', { range: true });
      main.samplers.push({ input: timeAccessor, output: accessor(values, path === 'rotation' ? 'VEC4' : path === 'weights' ? 'SCALAR' : 'VEC3'), interpolation });
      main.channels.push({ sampler: main.samplers.length - 1, target: { node, path } });
      return true;
    };
    /** Neighbouring quaternions must not flip sign, or players take the long way round. */
    const steady = (q: Float32Array) => { for (let i = 4; i < q.length; i += 4) if (q[i] * q[i - 4] + q[i + 1] * q[i - 3] + q[i + 2] * q[i - 2] + q[i + 3] * q[i - 1] < 0) for (let c = 0; c < 4; c++) q[i + c] *= -1; return q; };

    // ----- materials -----
    const materialOf = new Map<string, number>(), textures = new Map<number, number>();
    const textureOf = (image: number): { index: number } | null => {
      const img = scene.images?.[image];
      if (!(image >= 0) || !img?.bytes?.length || !/^image\/(png|jpeg)$/.test(img.mime)) return null;
      if (!textures.has(image)) {
        (json.images ||= []).push({ bufferView: view(img.bytes), mimeType: img.mime });
        json.samplers ||= [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
        (json.textures ||= []).push({ source: json.images.length - 1, sampler: 0 });
        textures.set(image, json.textures.length - 1);
      }
      return { index: textures.get(image)! };
    };
    const authored = Boolean(scene.triMaterials && scene.materials?.length > 1 && !scene.fea);
    const paint = scene.fea ? opts.fieldPaint : null;
    const materialFor = (tri: number): number => {
      const part = scene.triParts[tri], key = paint ? 'field' : authored ? `m${scene.triMaterials[tri]}` : `p${part}`;
      let index = materialOf.get(key);
      if (index !== undefined) return index;
      let out: any;
      if (paint) out = { name: 'Solver field', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.85 } };
      else if (authored) {
        const m = scene.materials[scene.triMaterials[tri]], base = textureOf(m.baseColorTex), normal = textureOf(m.normalTex), glow = textureOf(m.emissiveTex), shade = textureOf(m.occlusionTex);
        const rough = m.roughnessTex === m.metallicTex && m.roughnessChannel === 1 && m.metallicChannel === 2 ? textureOf(m.roughnessTex) : null;
        out = { name: m.name, pbrMetallicRoughness: { baseColorFactor: m.baseColor, metallicFactor: m.metallic, roughnessFactor: m.roughness, ...(base ? { baseColorTexture: base } : {}), ...(rough ? { metallicRoughnessTexture: rough } : {}) },
          ...(normal ? { normalTexture: { ...normal, scale: m.normalScale } } : {}), ...(glow ? { emissiveTexture: glow } : {}), ...(shade ? { occlusionTexture: { ...shade, strength: m.occlusionStrength } } : {}),
          emissiveFactor: m.emissive.map((v: number) => Math.min(1, v)), ...(m.alphaMode !== 'OPAQUE' ? { alphaMode: m.alphaMode, ...(m.alphaMode === 'MASK' ? { alphaCutoff: m.alphaCutoff } : {}) } : {}) };
      } else {
        const c = (opts.partColor?.(part) || [0.7, 0.74, 0.8]).slice(0, 3).map(linear);
        out = { name: scene.parts[part]?.name || `Part ${part + 1}`, pbrMetallicRoughness: { baseColorFactor: [...c, 1], metallicFactor: 0.1, roughnessFactor: 0.55 } };
      }
      json.materials.push(out);
      index = json.materials.length - 1;
      materialOf.set(key, index);
      return index;
    };

    // ----- geometry -----
    const P: Float32Array = scene.positions, N = opts.normals, U: Float32Array | null = scene.fea?.vectors || null, load = M.trackOf(doc, 'load');
    const solved = M.restScale(scene), morph = Boolean(U && load), colors: Uint8Array | null = !paint && scene.vertexColors ? scene.vertexColors : null, uvs: Float32Array | null = authored ? scene.uvs || null : null;
    /** Merges equal corners of the given triangles into indexed vertices. */
    const primitive = (tris: number[]): any => {
      const total = tris.length * 3, index = new Uint32Array(total), first = new Uint32Array(total);
      let size = 256;
      while (size < total * 2) size *= 2;
      const table = new Int32Array(size).fill(-1), mask = size - 1, bits = new Int32Array(P.buffer, P.byteOffset, P.length), nBits = new Int32Array(N.buffer, N.byteOffset, N.length);
      const uBits = uvs ? new Int32Array(uvs.buffer, uvs.byteOffset, uvs.length) : null, cBits = colors ? new Int32Array(colors.buffer.slice(colors.byteOffset, colors.byteOffset + colors.byteLength)) : null;
      const raw = (v: number) => (v === -2147483648 ? 0 : v); // -0 and 0 are the same place
      const same = (a: number, b: number) => {
        const i = a * 3, j = b * 3;
        for (let c = 0; c < 3; c++) if (P[i + c] !== P[j + c] || N[i + c] !== N[j + c]) return false;
        if (uBits && (uBits[a * 2] !== uBits[b * 2] || uBits[a * 2 + 1] !== uBits[b * 2 + 1])) return false;
        if (cBits && cBits[a] !== cBits[b]) return false;
        return !paint || (paint[a * 4] === paint[b * 4] && paint[a * 4 + 1] === paint[b * 4 + 1] && paint[a * 4 + 2] === paint[b * 4 + 2]);
      };
      let count = 0;
      for (let i = 0; i < total; i++) {
        const c = tris[(i / 3) | 0] * 3 + (i % 3), o = c * 3;
        let h = (Math.imul(raw(bits[o]), 73856093) ^ Math.imul(raw(bits[o + 1]), 19349663) ^ Math.imul(raw(bits[o + 2]), 83492791) ^ Math.imul(raw(nBits[o]) ^ (raw(nBits[o + 1]) >>> 3) ^ (raw(nBits[o + 2]) >>> 7), 2654435)) >>> 0;
        h = (h ^ (h >>> 15)) & mask;
        while (table[h] >= 0 && !same(first[table[h]], c)) h = (h + 1) & mask;
        if (table[h] < 0) { table[h] = count; first[count++] = c; }
        index[i] = table[h];
      }
      const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), move = morph ? new Float32Array(count * 3) : null, uv = uvs ? new Float32Array(count * 2) : null;
      const col = paint || colors ? new Float32Array(count * 3) : null, field = scene.fea ? new Float32Array(count) : null;
      for (let v = 0; v < count; v++) {
        const c = first[v], o = c * 3;
        if (morph) { put(pos, v * 3, P[o] - U![o] * solved, P[o + 1] - U![o + 1] * solved, P[o + 2] - U![o + 2] * solved, metres); put(move!, v * 3, U![o], U![o + 1], U![o + 2], metres * (load.scale ?? solved)); }
        else put(pos, v * 3, P[o], P[o + 1], P[o + 2], metres);
        put(nrm, v * 3, N[o], N[o + 1], N[o + 2], 1);
        const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1; for (let j = 0; j < 3; j++) nrm[v * 3 + j] /= l;
        if (uv) { uv[v * 2] = uvs![c * 2]; uv[v * 2 + 1] = uvs![c * 2 + 1]; }
        if (col) for (let j = 0; j < 3; j++) col[v * 3 + j] = paint ? linear(paint[c * 4 + j]) : colors![c * 4 + j] / 255;
        if (field) field[v] = scene.fea.stress[c];
      }
      return {
        attributes: { POSITION: accessor(pos, 'VEC3', { target: 34962, range: true }), NORMAL: accessor(nrm, 'VEC3', { target: 34962 }), ...(uv ? { TEXCOORD_0: accessor(uv, 'VEC2', { target: 34962 }) } : {}),
          ...(col ? { COLOR_0: accessor(col, 'VEC3', { target: 34962 }) } : {}), ...(field ? { _VON_MISES: accessor(field, 'SCALAR', { target: 34962 }) } : {}) },
        indices: accessor(count < 65535 ? Uint16Array.from(index) : index, 'SCALAR', { target: 34963 }), material: materialFor(tris[0]), mode: 4,
        ...(move ? { targets: [{ POSITION: accessor(move, 'VEC3', { target: 34962, range: true }) }] } : {}),
      };
    };
    const byMaterial = (tris: number[]) => {
      const sets = new Map<number, number[]>();
      for (const t of tris) { const m = materialFor(t), list = sets.get(m); if (list) list.push(t); else sets.set(m, [t]); }
      return [...sets.values()].map(primitive);
    };

    const root: any = { name: doc.name, children: [] };
    json.nodes.push(root);
    json.scenes[0].nodes.push(0);
    const node = (n: any, parent = 0): number => { json.nodes.push(n); const i = json.nodes.length - 1; (json.nodes[parent].children ||= []).push(i); return i; };

    if (scene.rig) writeRig(); else if (scene.triParts.length) writeBodies();

    function writeBodies() {
      const bodies = A.bodiesOf(scene), spread = M.trackOf(doc, 'explode') && opts.explodeAt ? opts.explodeAt(samples.find((s) => s.explode)?.explode.axis || '', 1) : null;
      // An exploded view can move the shells inside one part, so each of them becomes a node.
      const ids: Int32Array = spread ? spread.ids : bodies.ids, groups = new Map<number, number[]>();
      for (let t = 0; t < scene.triParts.length; t++) { const list = groups.get(ids[t]); if (list) list.push(t); else groups.set(ids[t], [t]); }
      const poses = samples.map((s) => M.bodyTransforms(scene, s, opts.fallbackAxis || up));
      for (const [group, tris] of groups) {
        const body = bodies.ids[tris[0]], name = bodies.names[body] || `Body ${body + 1}`;
        json.meshes.push({ name, primitives: byMaterial(tris), ...(morph ? { weights: [0], extras: { targetNames: ['Load'] } } : {}), ...(scene.fea ? { extras: { targetNames: ['Load'], study: scene.fea.meta?.study, safety_factor: scene.fea.meta?.safety_factor, deformation_scale: load?.scale ?? solved } } : {}) });
        const at = node({ name, mesh: json.meshes.length - 1 });
        const move = new Float32Array(frames * 3), spin = new Float32Array(frames * 4), size = new Float32Array(frames * 3).fill(1), weight = new Float32Array(frames);
        samples.forEach((s, i) => {
          const m = poses[i].rigid[body], shift = m ? [m[9], m[10], m[11]] : [0, 0, 0];
          if (spread && s.explode) for (let c = 0; c < 3; c++) shift[c] += spread.offsets[group * 3 + c] * s.explode.amount;
          put(move, i * 3, shift[0], shift[1], shift[2], metres);
          if (m) {
            // Rotation in model axes, seen from glTF axes: C · R · Cᵀ.
            const turned = [0, 1, 2].map((r) => {
              const back = [columns[0][r], columns[1][r], columns[2][r]];
              return turnVec([0, 1, 2].map((row) => m[row * 3] * back[0] + m[row * 3 + 1] * back[1] + m[row * 3 + 2] * back[2]));
            });
            spin.set(M.quaternion(turned[0], turned[1], turned[2]), i * 4);
          } else spin[i * 4 + 3] = 1;
          if (poses[i].hidden[body]) size.fill(0, i * 3, i * 3 + 3);
          weight[i] = s.load ?? 0;
        });
        // A channel starts from the node's own values, so players show the first frame before playing.
        if (animate(at, 'translation', move) || move.slice(0, 3).some((v) => Math.abs(v) > 1e-7)) json.nodes[at].translation = Array.from(move.subarray(0, 3));
        steady(spin);
        if (animate(at, 'rotation', spin)) json.nodes[at].rotation = Array.from(spin.subarray(0, 4));
        if (animate(at, 'scale', size, 'STEP')) json.nodes[at].scale = Array.from(size.subarray(0, 3));
        if (morph) animate(at, 'weights', weight);
      }
    }

    /** The file's own skeleton, weights and clips, not a baked copy. */
    function writeRig() {
      const { rig } = scene, moving = new Set<number>();
      for (const clip of rig.clips) for (const ch of clip.channels) moving.add(ch.node);
      const wrap = up === 'z' ? 0 : node({ name: 'Orientation', rotation: M.quaternion(...rigTurn()) }), base = json.nodes.length;
      rig.nodes.forEach((n: any, i: number) => json.nodes.push({ name: n.name || `Node ${i + 1}`,
        ...(n.matrix && !moving.has(i) ? { matrix: Array.from(n.matrix) } : { ...(n.translation ? { translation: Array.from(n.translation) } : {}), ...(n.rotation ? { rotation: Array.from(n.rotation) } : {}), ...(n.scale ? { scale: Array.from(n.scale) } : {}) }) }));
      rig.nodes.forEach((n: any, i: number) => (json.nodes[n.parent >= 0 ? base + n.parent : wrap].children ||= []).push(base + i));
      if (rig.skins.length) json.skins = rig.skins.map((skin: any) => {
        const inverse = new Float32Array(skin.joints.length * 16);
        skin.inverse.forEach((m: ArrayLike<number>, i: number) => inverse.set(m, i * 16));
        return { joints: skin.joints.map((j: number) => base + j), inverseBindMatrices: accessor(inverse, 'MAT4') };
      });
      for (const bind of rig.binds) {
        const count = bind.count * 3, start = bind.start * 3, name = scene.parts[scene.triParts[bind.start]]?.name || 'Mesh';
        const attributes: Record<string, number> = {};
        let indices: Uint32Array;
        if (bind.skin >= 0 && bind.corners) {
          const verts = bind.local.length / 3, uv = uvs ? new Float32Array(verts * 2) : null, col = colors ? new Float32Array(verts * 3) : null, weights = new Float32Array(bind.weights);
          for (let c = 0; c < count; c++) {
            const v = bind.corners[c];
            if (uv) { uv[v * 2] = uvs![(start + c) * 2]; uv[v * 2 + 1] = uvs![(start + c) * 2 + 1]; }
            if (col) for (let j = 0; j < 3; j++) col[v * 3 + j] = colors![(start + c) * 4 + j] / 255;
          }
          for (let v = 0; v < verts; v++) { const o = v * 4, sum = weights[o] + weights[o + 1] + weights[o + 2] + weights[o + 3] || 1; for (let j = 0; j < 4; j++) weights[o + j] /= sum; }
          attributes.POSITION = accessor(bind.local, 'VEC3', { target: 34962, range: true });
          if (bind.localNormals) attributes.NORMAL = accessor(bind.localNormals, 'VEC3', { target: 34962 });
          if (uv) attributes.TEXCOORD_0 = accessor(uv, 'VEC2', { target: 34962 });
          if (col) attributes.COLOR_0 = accessor(col, 'VEC3', { target: 34962 });
          attributes.JOINTS_0 = accessor(bind.joints, 'VEC4', { target: 34962 });
          attributes.WEIGHTS_0 = accessor(weights, 'VEC4', { target: 34962 });
          indices = bind.corners;
        } else {
          // World corners back into the node's own space; the node then carries them.
          const m = bind.inverse, pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), uv = uvs ? uvs.slice(start * 2, (start + count) * 2) : null;
          for (let c = 0; c < count; c++) {
            const o = (start + c) * 3, x = P[o], y = P[o + 2], z = -P[o + 1], a = N[o], b = N[o + 2], d = -N[o + 1];
            for (let r = 0; r < 3; r++) { pos[c * 3 + r] = m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]; nrm[c * 3 + r] = m[r] * a + m[4 + r] * b + m[8 + r] * d; }
            const l = Math.hypot(nrm[c * 3], nrm[c * 3 + 1], nrm[c * 3 + 2]) || 1; for (let r = 0; r < 3; r++) nrm[c * 3 + r] /= l;
          }
          attributes.POSITION = accessor(pos, 'VEC3', { target: 34962, range: true }); attributes.NORMAL = accessor(nrm, 'VEC3', { target: 34962 });
          if (uv) attributes.TEXCOORD_0 = accessor(uv, 'VEC2', { target: 34962 });
          indices = Uint32Array.from({ length: count }, (_, i) => i);
        }
        json.meshes.push({ name, primitives: [{ attributes, indices: accessor(indices, 'SCALAR', { target: 34963 }), material: materialFor(bind.start), mode: 4 }] });
        if (bind.skin >= 0 && bind.corners) node({ name, mesh: json.meshes.length - 1, skin: bind.skin }, wrap);
        else node({ name, mesh: json.meshes.length - 1 }, base + bind.node);
      }
      for (const clip of rig.clips) json.animations.push({ name: clip.name,
        samplers: clip.channels.map((ch: any) => ({ input: accessor(ch.times, 'SCALAR', { range: true }), output: accessor(ch.values, ch.path === 'rotation' ? 'VEC4' : 'VEC3'), interpolation: ch.interp })),
        channels: clip.channels.map((ch: any, i: number) => ({ sampler: i, target: { node: base + ch.node, path: ch.path } })) });
    }
    /** Axes of the source file (Y-up glTF) as the viewer shows them when the user picked another up axis. */
    function rigTurn(): [Vec3, Vec3, Vec3] {
      const x = turnVec([1, 0, 0]), y = turnVec([0, 0, 1]);
      return [x, y, cross(x, y)];
    }

    // ----- turntable and camera -----
    if (M.trackOf(doc, 'turntable') && !M.trackOf(doc, 'camera')) {
      const c = new Float32Array(3), move = new Float32Array(frames * 3), spin = new Float32Array(frames * 4), b = scene.bounds.center;
      put(c, 0, b[0], b[1], b[2], metres);
      samples.forEach((s, i) => {
        // The viewer walks the camera around the part; turning the part the other way gives the same picture.
        const a = -s.turn, cos = Math.cos(a), sin = Math.sin(a);
        spin[i * 4 + 1] = Math.sin(a / 2); spin[i * 4 + 3] = Math.cos(a / 2);
        move[i * 3] = c[0] - (c[0] * cos + c[2] * sin); move[i * 3 + 2] = c[2] - (-c[0] * sin + c[2] * cos);
      });
      animate(0, 'rotation', spin); animate(0, 'translation', move);
    }
    const path = M.trackOf(doc, 'camera');
    if (path?.keys?.length) {
      const first = samples[0].camera, move = new Float32Array(frames * 3), spin = new Float32Array(frames * 4), far = scene.bounds.radius * 40 * metres;
      samples.forEach((s, i) => {
        const cam = s.camera, look = [0, 1, 2].map((c) => cam.target[c] - cam.eye[c]), back = turnVec(look.map((v) => -v / Math.hypot(...look)));
        const right = cross(turnVec(cam.up), back), l = Math.hypot(...right) || 1, x = right.map((v) => v / l);
        put(move, i * 3, cam.eye[0], cam.eye[1], cam.eye[2], metres);
        spin.set(M.quaternion(x, cross(back, x), back), i * 4);
      });
      json.cameras = [first.ymag ? { name: 'Camera', type: 'orthographic', orthographic: { xmag: first.ymag * metres * 16 / 9, ymag: first.ymag * metres, znear: far / 40000, zfar: far } }
        : { name: 'Camera', type: 'perspective', perspective: { yfov: first.yfov, znear: far / 40000, zfar: far } }];
      steady(spin);
      // Beside the model, not under its root: a turning model must not carry the camera along.
      json.nodes.push({ name: 'Camera', camera: 0, translation: Array.from(move.subarray(0, 3)), rotation: Array.from(spin.subarray(0, 4)) });
      const at = json.nodes.length - 1;
      json.scenes[0].nodes.push(at);
      animate(at, 'translation', move); animate(at, 'rotation', spin);
    }
    if (main.channels.length) json.animations.unshift(main);
    if (!json.animations.length) delete json.animations;
    if (!json.materials.length) delete json.materials;
    if (!root.children.length) delete root.children;
    json.buffers = [{ byteLength: bytes }];

    const text = new TextEncoder().encode(JSON.stringify(json)), head = Math.ceil(text.length / 4) * 4, out = new Uint8Array(28 + head + bytes), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
    dv.setUint32(12, head, true); dv.setUint32(16, 0x4e4f534a, true);
    out.fill(32, 20, 20 + head); out.set(text, 20);
    dv.setUint32(20 + head, bytes, true); dv.setUint32(24 + head, 0x004e4942, true);
    let o = 28 + head;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  const api = { writeGlb };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadMotionGlb = api;
})();
