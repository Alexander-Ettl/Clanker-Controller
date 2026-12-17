/* global cadParsers, occtimportjs, MeshoptSimplifier */
'use strict';

interface CadImportBucket {
  part: number;
  shell: number;
  count: number;
  start: number;
  next: number;
}

interface CadImportWorkerPayload {
  body: ReadableStream<Uint8Array> | BodyInit;
  name: string;
  formatOverride?: string;
  wasmUrl?: string;
  wasmBinary?: ArrayBuffer | Uint8Array;
  /** Compiled once by the page: workers sharing it reuse V8's tiered-up code instead of starting cold. */
  wasmModule?: WebAssembly.Module;
  /** Also return the scene encoded for the persistent scene cache (STEP/IGES only). */
  wantCacheBytes?: boolean;
  useStepLanes?: boolean;
}

function buildOcctAssemblyTree(root: ClankerOcctNode | undefined, parts: ClankerCadPart[]): ClankerCadAssemblyNode[] | null {
  if (!root || typeof root !== 'object') return null;
  const generic = /^(?:|solid|compound|shell|part\s+\d+|unnamed)$/i;
  const seen = new Set<number>();
  const walk = (node: ClankerOcctNode): ClankerCadAssemblyNode[] => {
    if (!node || typeof node !== 'object') return [];
    const nodeName = String(node.name || '').trim();
    const meshes = (Array.isArray(node.meshes) ? node.meshes : []).filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < parts.length && !seen.has(idx));
    const childNodes: ClankerCadAssemblyNode[] = [];
    for (const ch of Array.isArray(node.children) ? node.children : []) childNodes.push(...walk(ch));
    const meshNodes: ClankerCadAssemblyNode[] = meshes.map((idx) => {
      seen.add(idx);
      if (meshes.length === 1 && !childNodes.length && nodeName && !generic.test(nodeName) && generic.test(parts[idx].name)) {
        parts[idx].name = nodeName;
      }
      return { kind: 'part', part: idx };
    });
    const all: ClankerCadAssemblyNode[] = [...meshNodes, ...childNodes];
    if (!all.length) return [];
    if (!nodeName) return all;
    if (all.length === 1 && all[0].kind === 'part') return all;
    return [{ kind: 'assembly', name: nodeName, children: all }];
  };
  const tree = walk(root);
  for (let i = 0; i < parts.length; i++) if (!seen.has(i)) tree.push({ kind: 'part', part: i });
  return tree.some((n) => n.kind === 'assembly') ? tree : null;
}

type StepHeap = {
  HEAPU8: Uint8Array;
  sendStepGroup?: (id: number, wire: Uint8Array, def: number, angle: number) => void;
  deliver?: (data: Uint8Array) => void;
  _StepGroupAlloc: (n: number) => number;
  _StepGroupFree: (ptr: number) => void;
  _StepGroupSolve: (ptr: number, n: number, d: number, a: number) => void;
  _AttachStepGroup: (id: number, ptr: number, n: number) => number;
  PrepareStepGroups: (bytes: Uint8Array, params: unknown) => number;
  FinishStepGroups: () => ClankerOcctReadResult;
  FinishDisplayStepGroups?: () => ClankerOcctReadResult;
  DiscardPreparedStep: () => void;
};
const stepWireMax=32*1024*1024, stepBudget=64*1024*1024, stepMaxJobs=4096;
function withStepBytes<T>(occt: StepHeap, bytes: Uint8Array, run: (ptr: number) => T): T {
  if (!bytes.length || bytes.length > stepWireMax)
    throw Error('STEP packet size');
  const p = occt._StepGroupAlloc(bytes.length);
  if (!p)
    throw Error('STEP packet allocation');
  try {
    occt.HEAPU8.set(bytes, p);
    return run(p);
  }
  finally {
    occt._StepGroupFree(p);
  }
}
async function startStepLane(wasm: WebAssembly.Module) {
  const backlog: MessageEvent[] = [];
  let queued = 0;
  self.onmessage = (ev) => { const n = ev.data?.bytes?.byteLength; if (!Number.isInteger(n) || n <= 0 || queued + n > stepBudget || backlog.length >= stepMaxJobs) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ stepError: true });
    (self as unknown as DedicatedWorkerGlobalScope).close();
    return;
  } queued += n; backlog.push(ev); };
  try {
    const heap = await new Promise<StepHeap>((resolve, reject) => {
      occtimportjs({ print() { }, printErr() { }, instantiateWasm(imports, done) { WebAssembly.instantiate(wasm, imports).then(i => done(i, wasm)).catch(reject); return {}; } }).then((heap) => resolve(heap as unknown as StepHeap), reject);
    });
    let current = -1;
    heap.deliver = (src) => {
      if (current < 0 || !src.length || src.length > stepWireMax)
        throw Error('Invalid STEP mesh result');
      const data = src.slice().buffer;
      (self as unknown as DedicatedWorkerGlobalScope).postMessage({ stepResult: current, data }, [data]);
      current = -1;
    };
    self.onmessage = ({ data: m }) => {
      try {
        if (current !== -1 || !Number.isInteger(m.id) || m.id < 0 || m.id >= stepMaxJobs || !(m.bytes instanceof ArrayBuffer))
          throw Error('Invalid STEP mesh job');
        const bytes = new Uint8Array(m.bytes);
        current = m.id;
        withStepBytes(heap, bytes, p => heap._StepGroupSolve(p, bytes.length, m.def, m.angle));
        if (current !== -1)
          throw Error('Missing STEP mesh result');
      }
      catch (e) {
        (self as unknown as DedicatedWorkerGlobalScope).postMessage({ stepError: true, note: String(e) });
        (self as unknown as DedicatedWorkerGlobalScope).close();
      }
    };
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ stepReady: true });
    for (const ev of backlog)
      self.onmessage(ev);
    backlog.length = 0;
  }
  catch (e) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ stepError: true, note: String(e) });
    (self as unknown as DedicatedWorkerGlobalScope).close();
  }
}
type StepWireJob = { id: number; bytes: ArrayBuffer; def: number; angle: number };
async function readStepGroups(occt: StepHeap, bytes: Uint8Array, module: WebAssembly.Module): Promise<ClankerOcctReadResult> {
  const workers: Worker[] = [], results: (ArrayBuffer | undefined)[] = [], queue: StepWireJob[] = [];
  const active = new Int32Array(4).fill(-1);
  let received = 0, inputBytes = 0, outputBytes = 0, closed = false, failed = false;
  let complete: () => void, reject: (error: Error) => void;
  const end = new Promise<void>((ok, fail) => { complete = ok; reject = fail; });
  end.catch(() => {});
  function fault(error: Error) {
    failed = true;
    reject(error);
  }
  function dispatch(lane: number) {
    if (failed || closed || active[lane] !== -1) return;
    const job = queue.pop();
    if (!job) return;
    active[lane] = job.id;
    try { workers[lane].postMessage(job, [job.bytes]); } catch (error) { fault(Error(String(error))); }
  }
  const deadline = setTimeout(() => fault(Error('STEP mesh deadline')), 60000);
  try {
    for (let lane = 0; lane < active.length; lane++) {
      const worker = new Worker(self.location.href, { type: 'module' });
      workers.push(worker);
      worker.onerror = (error) => fault(Error('STEP mesh worker failed: ' + error.message));
      worker.onmessageerror = () => fault(Error('Invalid STEP worker message'));
      worker.onmessage = ({ data: message }) => {
        if (closed || failed || message.stepReady) return;
        if (message.stepError) { fault(Error('STEP producer: ' + message.note)); return; }
        const id = message.stepResult, result = message.data;
        if (!Number.isInteger(id) || id < 0 || active[lane] !== id || results[id]
          || !(result instanceof ArrayBuffer) || !result.byteLength || result.byteLength > stepWireMax
          || outputBytes + result.byteLength > stepBudget) {
          fault(Error('Invalid STEP mesh response'));
          return;
        }
        results[id] = result;
        outputBytes += result.byteLength;
        active[lane] = -1;
        if (++received === expected) complete();
        else dispatch(lane);
      };
      worker.postMessage({ stepLaneModule: module });
    }
    occt.sendStepGroup = (id, src, def, angle) => {
      if (id !== queue.length || id === stepMaxJobs || !src.length || src.length > stepWireMax || inputBytes + src.length > stepBudget)
        throw Error('STEP job budget');
      inputBytes += src.length;
      queue.push({ id, bytes: src.slice().buffer, def, angle });
    };
    const expected = occt.PrepareStepGroups(bytes, { linearDeflection: 0.001, angularDeflection: 0.5 });
    if (expected < 0 || expected !== queue.length) throw Error('STEP preparation failed');
    // Serialized size estimates job cost, not geometry order. Start large jobs first; the next free lane takes the next job.
    queue.sort((a, b) => a.bytes.byteLength - b.bytes.byteLength || b.id - a.id);
    for (let lane = 0; lane < workers.length; lane++) dispatch(lane);
    if (expected) await end;
    if (failed) throw Error('STEP mesh transaction failed');
    closed = true;
    for (const worker of workers) worker.terminate();
    for (let id = 0; id < expected; id++) {
      const data = results[id];
      if (!data) throw Error('Incomplete STEP result');
      const wire = new Uint8Array(data);
      if (!withStepBytes(occt, wire, ptr => occt._AttachStepGroup(id, ptr, wire.length))) throw Error('Invalid STEP attachment');
      results[id] = undefined;
    }
    return occt.FinishDisplayStepGroups ? occt.FinishDisplayStepGroups() : occt.FinishStepGroups();
  }
  finally {
    closed = true;
    clearTimeout(deadline);
    for (const worker of workers) worker.terminate();
    queue.length = 0;
    delete occt.sendStepGroup;
    occt.DiscardPreparedStep();
  }
}

// A part owns its smoothing neighbourhood and generated edges. Never split inside one.
async function prepareStepDisplay(scene: ClankerCadScene): Promise<Record<string, any>> {
  const { positions, normals, triParts, triFaces } = scene, total = triParts.length;
  if (!triFaces || triFaces.length !== total || !total || total < 20000 || scene.triGroups || scene.edges?.length || scene.cadFeatures?.faces?.length)
    return cadParsers.buildMeshData(scene);
  const runs = [0];
  for (let i = 1; i < total; i++) {
    if (triParts[i] < triParts[i - 1])
      return cadParsers.buildMeshData(scene);
    if (triParts[i] !== triParts[i - 1])
      runs.push(i);
  }
  const bounds = [0];
  for (let i = 1; i < 4; i++) {
    const k = runs.find(x => x >= total * i / 4);
    if (k !== undefined && k > bounds[bounds.length - 1])
      bounds.push(k);
  }
  bounds.push(total);
  if (bounds.length < 3)
    return cadParsers.buildMeshDataPackedStep(scene);
  const lanes: Worker[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];
  try {
    const parts = await Promise.all(bounds.slice(0, -1).map((lo, j) => new Promise<Record<string, any>>((ok, fail) => {
      const hi = bounds[j + 1];
      const block = { format: 'STEP', parts: { length: scene.parts.length }, bounds: scene.bounds, positions: positions.slice(9 * lo, 9 * hi), normals: normals.slice(3 * lo, 3 * hi), triParts: triParts.slice(lo, hi), triFaces: triFaces.slice(lo, hi), edges: [], cadFeatures: { faces: [] } };
      const lane = new Worker(self.location.href, { type: 'module' });
      lanes.push(lane);
      timers.push(setTimeout(() => fail(Error('STEP display preparation timed out')), 15000));
      lane.onerror = () => fail(Error('STEP display worker failed'));
      lane.onmessageerror = () => fail(Error('Invalid STEP display reply'));
      lane.onmessage = ({ data }) => data?.mesh && data.mesh.triCount === hi - lo ? ok(data.mesh) : fail(Error('Incomplete STEP display reply'));
      lane.postMessage({ stepDisplayBlock: block }, [block.positions.buffer, block.normals.buffer, block.triParts.buffer, block.triFaces.buffer]);
    })));
    const join = (name: string) => { const a = new Float32Array(parts.reduce((n, r) => n + r[name].length, 0)); let cursor = 0; for (const r of parts) {
      a.set(r[name], cursor);
      cursor += r[name].length;
    } return a; };
    return { triCount: total, vNormals: join('vNormals'), vAo: join('vAo'), vPart: join('vPart'), triAreas: join('triAreas'), edgePositions: join('edgePositions'), edgeParts: join('edgeParts'), vGroup: join('vGroup'), edgeGroups: join('edgeGroups'), groupCount: scene.parts.length, edgeVertCount: parts.reduce((n, p) => n + p.edgeVertCount, 0) };
  }
  finally {
    for (const t of timers)
      clearTimeout(t);
    for (const lane of lanes)
      lane.terminate();
  }
}

function finishIndexedStep(result: ClankerOcctReadResult, bytes: Uint8Array, name: string): ClankerCadScene | null {
  const format = 'STEP' as const;
  if (!result.success || !result.meshes.length)
    return null;
  const parts: ClankerCadPart[] = [];
  for (const mesh of result.meshes) {
    const index = parts.length;
    const color = mesh.color?.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
    parts.push({ name: mesh.name || `Part ${index + 1}`, color: color ? `#${color}` : '' });
  }
  const assemblyTree = buildOcctAssemblyTree(result.root, parts);
  const hints = cadParsers.extractStepProgramHints(bytes);
  const sourceProgram = cadParsers.detectSourceProgram(hints, { name, format });
  return cadParsers.finalizeScene({ mode: '3d', format, parts, indexedMeshes: result.meshes, assemblyTree, sourceProgram });
}

function importBrep(occt: ClankerOcctModule, bytes: Uint8Array, format: 'STEP' | 'IGES', name = ''): ClankerCadScene | null {
  const read = format === 'IGES' ? occt.ReadIgesFile : occt.ReadStepFile;
  const result = read(bytes, { linearDeflection: 0.001, angularDeflection: 0.5 });
  if (!result.success || !result.meshes.length) return null;
  const parts: ClankerCadPart[] = [];
  const triList: number[] = [];
  const triFacesList: number[] = [];
  let faceBase = 0;
  for (const mesh of result.meshes) {
    const index = parts.length;
    const color = mesh.color?.map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
    parts.push({ name: mesh.name || `Part ${index + 1}`, color: color ? `#${color}` : '' });
    const positions = mesh.attributes.position.array;
    const indices = mesh.index.array;
    const triCount = Math.floor(indices.length / 3);
    const localFaces = new Int32Array(triCount).fill(-1);
    if (Array.isArray(mesh.brep_faces) && mesh.brep_faces.length) {
      for (let fi = 0; fi < mesh.brep_faces.length; fi++) {
        const bf = mesh.brep_faces[fi];
        const first = Math.max(0, bf.first | 0);
        const last = Math.min(triCount - 1, bf.last | 0);
        for (let t = first; t <= last; t++) localFaces[t] = faceBase + fi;
      }
      faceBase += mesh.brep_faces.length;
    }
    for (let t = 0; t < triCount; t++) {
      const i = t * 3;
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      triList.push(positions[a], positions[a + 1], positions[a + 2], positions[b], positions[b + 1], positions[b + 2], positions[c], positions[c + 1], positions[c + 2], index);
      triFacesList.push(localFaces[t]);
    }
  }
  const assemblyTree = buildOcctAssemblyTree(result.root, parts);
  const hints = format === 'IGES' ? cadParsers.extractIgesProgramHints(bytes) : cadParsers.extractStepProgramHints(bytes);
  const sourceProgram = cadParsers.detectSourceProgram(hints, { name, format });
  return cadParsers.finalizeScene({ mode: '3d', format, parts, triList, triFacesList: faceBase > 0 ? triFacesList : null, assemblyTree, sourceProgram });
}

function weldBucketVertices(vertices: Float32Array, triCount: number): { vertices: Float32Array; indices: Uint32Array } {
  const vertCount = triCount * 3;
  const remap = MeshoptSimplifier.generatePositionRemap(vertices, 3);
  const idxMap = new Int32Array(vertCount).fill(-1);
  const compact = new Float32Array(vertCount * 3);
  const indices = new Uint32Array(vertCount);
  let uniqueCount = 0;
  for (let i = 0; i < vertCount; i++) {
    const r = remap[i];
    let ci = idxMap[r];
    if (ci < 0) {
      ci = uniqueCount++;
      idxMap[r] = ci;
      compact[ci * 3] = vertices[r * 3];
      compact[ci * 3 + 1] = vertices[r * 3 + 1];
      compact[ci * 3 + 2] = vertices[r * 3 + 2];
    }
    indices[i] = ci;
  }
  return { vertices: compact.subarray(0, uniqueCount * 3), indices };
}

async function simplifyScene(scene: ClankerCadScene, budget = 500000): Promise<ClankerCadScene> {
  const count = scene.stats.triangles;
  if (count <= budget || scene.cadFeatures.faces.length || !MeshoptSimplifier.supported) return scene;
  await MeshoptSimplifier.ready;
  // Simplifying across shell boundaries can weld vertices that must move independently.
  const buckets = new Map<number, CadImportBucket>();
  const shellIds = scene.triGroups;
  const partCount = scene.parts.length;
  for (let i = 0; i < count; i++) {
    const part = scene.triParts[i];
    const shell = shellIds?.[i] ?? 0;
    const key = shell * partCount + part;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { part, shell, count: 0, start: 0, next: 0 };
      buckets.set(key, bucket);
    }
    bucket.count++;
  }
  let start = 0;
  for (const bucket of buckets.values()) {
    bucket.start = bucket.next = start;
    start += bucket.count;
  }
  const positions = new Float32Array(scene.positions.length);
  for (let i = 0; i < count; i++) {
    const key = (shellIds?.[i] ?? 0) * partCount + scene.triParts[i];
    const target = buckets.get(key).next++;
    positions.set(scene.positions.subarray(i * 9, i * 9 + 9), target * 9);
  }
  const triList = [];
  const triGroupsList = shellIds ? [] : null;
  const modelSize = Math.max(...scene.bounds.size);
  for (const { part, shell, count: triCount, start, next } of buckets.values()) {
    const rawVertices = positions.subarray(start * 9, next * 9);
    const target = Math.min(triCount, Math.max(256, Math.floor(triCount * budget / count)));
    let outVerts: Float32Array<ArrayBufferLike> = rawVertices;
    let indices = null;
    if (target < triCount) {
      // Weld shared positions before QEM simplification so meshopt_simplify collapses coplanar/dense
      // triangles cleanly while preserving sharp CAD creases, slots, and flat faces (unlike simplifySloppy).
      const welded = weldBucketVertices(rawVertices, triCount);
      outVerts = welded.vertices;
      indices = welded.indices;
      const scale = shellIds ? MeshoptSimplifier.getScale(outVerts, 3) : Math.max(...scene.parts[part].bounds.size);
      const error = Math.min(0.01, 0.002 * modelSize / Math.max(1e-6, scale));
      let [simplified] = MeshoptSimplifier.simplify(indices, outVerts, 3, target * 3, error, ['LockBorder', 'PreserveFolds']);
      if (simplified.length > target * 3 * 1.5) {
        const [looser] = MeshoptSimplifier.simplify(indices, outVerts, 3, target * 3, Math.min(0.03, error * 4), ['LockBorder']);
        if (looser.length && looser.length < simplified.length) simplified = looser;
      }
      if (!simplified.length || simplified.length > target * 3 * 2.5) {
        // Emergency fallback only for unwelded triangle-soup scans that cannot collapse topologically.
        const [sloppy] = MeshoptSimplifier.simplifySloppy(indices, outVerts, 3, null, target * 3, Math.min(0.02, error * 2));
        if (sloppy.length && (!simplified.length || sloppy.length < simplified.length)) simplified = sloppy;
      }
      if (simplified.length) indices = simplified;
    }
    if (indices) {
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
        triList.push(outVerts[a], outVerts[a + 1], outVerts[a + 2], outVerts[b], outVerts[b + 1], outVerts[b + 2], outVerts[c], outVerts[c + 1], outVerts[c + 2], part);
        if (triGroupsList) triGroupsList.push(shell);
      }
    } else {
      for (let i = 0; i < triCount; i++) {
        const o = i * 9;
        triList.push(rawVertices[o], rawVertices[o + 1], rawVertices[o + 2], rawVertices[o + 3], rawVertices[o + 4], rawVertices[o + 5], rawVertices[o + 6], rawVertices[o + 7], rawVertices[o + 8], part);
        if (triGroupsList) triGroupsList.push(shell);
      }
    }
  }
  if (triList.length / 10 >= count) return scene;
  const reduced = cadParsers.finalizeScene({
    mode: scene.mode, format: scene.format, unit: scene.unit, parts: scene.parts, triList, triGroupsList, edges: scene.edges,
    assemblyTree: scene.assemblyTree,
    sourceProgram: scene.sourceProgram,
    note: 'Simplified preview · approximate measurements',
  });
  reduced.bounds = scene.bounds;
  return reduced;
}

// Raw kernel bytes for a failed shared-module instantiate. The page keeps them, so ask instead of refetching
// by URL (a worker fetch can fail where the page's cached copy is fine).
let wasmBytesReply: ((bytes: Uint8Array | null) => void) | null = null;
function requestWasmBytes(): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    wasmBytesReply = resolve;
    globalThis.postMessage({ needWasmBytes: true });
  });
}

function loadOcct(wasmModule: WebAssembly.Module | undefined, wasmBinary: ArrayBuffer | Uint8Array | undefined, wasmUrl: string | undefined) {
  const quiet = { print() {}, printErr() {} };
  const fromBytesOrUrl = (bytes = wasmBinary) => occtimportjs({ ...quiet, ...(bytes ? { wasmBinary: bytes } : { locateFile: () => wasmUrl || '' }) });
  if (!wasmModule) return fromBytesOrUrl();
  // instantiateWasm has no error callback, so a failed instantiate (or a throw while Emscripten finishes
  // initializing in done) would hang the import: reject, then retry from the page's bytes.
  return new Promise<ClankerOcctModule>((resolve, reject) => {
    occtimportjs({
      ...quiet,
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(wasmModule, imports).then(instance => done(instance, wasmModule)).catch(reject);
        return {};
      },
    }).then(resolve, reject);
  }).catch(async () => fromBytesOrUrl((await requestWasmBytes()) || undefined));
}

globalThis.onmessage = async ({ data }: MessageEvent<CadImportWorkerPayload | { wasmBytes: Uint8Array | null } | { stepLaneModule: WebAssembly.Module } | { stepDisplayBlock:ClankerCadScene }>) => {
  if ('stepLaneModule' in data) { await startStepLane(data.stepLaneModule);return; }
  if ('stepDisplayBlock' in data) {
    try{const mesh=cadParsers.buildMeshDataPackedStep(data.stepDisplayBlock);(self as unknown as DedicatedWorkerGlobalScope).postMessage({mesh},Object.values(mesh).filter(ArrayBuffer.isView).map(v=>v.buffer as ArrayBuffer));}
    catch{(self as unknown as DedicatedWorkerGlobalScope).postMessage({error:'STEP display calculation failed'});}return;
  }
  if ('wasmBytes' in data) {
    const reply = wasmBytesReply;
    wasmBytesReply = null;
    reply?.(data.wasmBytes);
    return;
  }
  const { body, name, formatOverride, wasmUrl, wasmBinary, wasmModule, wantCacheBytes } = data;
  try {
    let viaOcct = false;
    let usePrepared = false;
    const ext = (formatOverride || name.split('.').at(-1) || '').replace(/^\./, '').toLowerCase();
    let scene: ClankerCadScene | null | undefined;
    if (ext === 'obj') scene = await cadParsers.parseOBJStream(body, name);
    else {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      const format = /^(igs|iges)$/.test(ext) ? 'IGES' : /^(stp|step)$/.test(ext) ? 'STEP' : '';
      if (format === 'IGES' || format === 'STEP') {
        try {
          const occt = await loadOcct(wasmModule, wasmBinary, wasmUrl);
          const heap = occt as unknown as StepHeap;
          usePrepared=Boolean(data.useStepLanes && format==='STEP' && wasmModule && typeof heap.PrepareStepGroups==='function' && bytes.byteLength>=16*1048576 && bytes.byteLength<=64*1048576 && (navigator.hardwareConcurrency||1)>=4);
          if(usePrepared){const raw=await readStepGroups(heap,bytes,wasmModule);scene=finishIndexedStep(raw,bytes,name);if(!scene)throw Error('Incomplete grouped STEP import');}
          else scene=importBrep(occt,bytes,format,name);
          viaOcct = Boolean(scene);
        } catch (error) { if(usePrepared)throw error; /* Ordinary stock reads retain the JS preview fallback. */ }
      }
      scene ||= cadParsers.parseCad(bytes, name, formatOverride);
    }
    scene = await simplifyScene(scene);
    if (!scene.stats.triangles && !scene.stats.edges && !scene.previewImage && !scene.texts.length && !(scene.fills?.length) && !(scene.points?.length) && !scene.stats.note) throw new Error('No displayable geometry in this CAD file.');
    // GPU-ready normals/AO/edges here instead of a multi-hundred-ms task on the page's main thread.
    if (scene.mode === '3d' && scene.positions && scene.normals && scene.triParts) {
      try { scene.meshData = usePrepared ? await prepareStepDisplay(scene) : cadParsers.buildMeshData(scene); } catch (error) { if(usePrepared)throw error; delete scene.meshData; }
    }
    const meshArrays = scene.meshData ? Object.values(scene.meshData).filter(value => ArrayBuffer.isView(value)) : [];
    const transfer: Transferable[] = [scene.positions, scene.normals, scene.triParts, scene.triFaces, scene.triGroups, ...meshArrays].filter(Boolean).map(array => array.buffer);
    // Only a full OCCT import is worth keeping: a JS fallback after a transient kernel failure must not pin a worse scene.
    let cacheBytes: Uint8Array | null = null;
    if (wantCacheBytes && viaOcct) {
      try { cacheBytes = cadParsers.encodeScene(scene); transfer.push(cacheBytes.buffer); } catch { cacheBytes = null; }
    }
    globalThis.postMessage({ scene, cacheBytes, ...(usePrepared ? {stepMeshRoute:'isolated'} : {}) }, transfer);
  } catch (error) { globalThis.postMessage({ error: error.message }); }
};
