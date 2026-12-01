(() => {
  'use strict';

  const PRESET_VIEWS = {
    iso: { yaw: 0.58, pitch: 0.36 },
    front: { yaw: 0, pitch: 0 },
    back: { yaw: Math.PI, pitch: 0 },
    top: { yaw: 0, pitch: Math.PI / 2 - 0.01 },
    bottom: { yaw: 0, pitch: -Math.PI / 2 + 0.01 },
    right: { yaw: Math.PI / 2, pitch: 0 },
    left: { yaw: -Math.PI / 2, pitch: 0 },
  };
  const RENDER_MODES = ['studio', 'clay', 'xray', 'wireframe', 'hairline'];
  const MODE_LABELS = { studio: 'Studio', clay: 'Clay', xray: 'X-Ray', wireframe: 'Wireframe', hairline: 'Hairline' };
  const cadSvg = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const CAD_ICONS = {
    studio: cadSvg('<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" stroke="none" opacity="0.28"/><path d="M5.6 5.6a3 3 0 0 1 3-1"/>'),
    clay: cadSvg('<circle cx="8" cy="8" r="5.5" fill="currentColor" fill-opacity="0.18"/>'),
    xray: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z" stroke-dasharray="2 1.5"/><path d="M8 2.2v11.6M2.8 5 8 7.8 13.2 5" opacity="0.55"/>'),
    wireframe: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z"/><path d="M2.8 5 8 7.8 13.2 5M8 7.8v6"/>'),
    hairline: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z" fill="currentColor" fill-opacity="0.08" stroke-width="1.25"/><path d="M2.8 5 8 7.8 13.2 5M8 7.8v6" stroke-width="1.05"/>'),
    orbit: cadSvg('<ellipse cx="8" cy="8" rx="6" ry="2.6" transform="rotate(-24 8 8)"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/><path d="M12.2 4.8 13.5 6l-1.5.7"/>'),
    brush: cadSvg('<path d="M11.8 2.4a1.5 1.5 0 0 1 2.1 2.1l-6 6-2.8.7.7-2.8z"/><path d="M5.4 10.9c-1.4.2-2.2 1-2.4 2.4 1.6.2 2.9-.3 3.4-1.5"/>'),
    fill: cadSvg('<path d="m2.8 8.4 4.7-4.7 4.4 4.4-4.7 4.7a1.5 1.5 0 0 1-2.1 0L2.8 10.5a1.5 1.5 0 0 1 0-2.1z"/><path d="M6.2 2.4 7.5 3.7"/><path d="M13.2 10.2c.8 1 .8 2.2 0 2.7a1.2 1.2 0 0 1-1.7 0c-.8-.5-.8-1.7 0-2.7l.85-1.1z" fill="currentColor" stroke="none"/>'),
    eraser: cadSvg('<path d="m6.5 13 6.2-6.2a1.4 1.4 0 0 0 0-2l-2-2a1.4 1.4 0 0 0-2 0L2.5 9a1.4 1.4 0 0 0 0 2l2 2h9"/><path d="m6.2 5.3 4.5 4.5"/>'),
    measure: cadSvg('<path d="M2.5 10.8 10.8 2.5l2.7 2.7-8.3 8.3z"/><path d="m8.8 4.5 1.2 1.2M6.8 6.5 8 7.7M4.8 8.5 6 9.7"/>'),
    paint: cadSvg('<path d="M2.2 5.4A1.5 1.5 0 0 1 3.7 3.9h1.4l.9-1.4h4l.9 1.4h1.4a1.5 1.5 0 0 1 1.5 1.5v6.4a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5z"/><circle cx="8" cy="8.6" r="2.4"/>'),
    fit: cadSvg('<path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3"/>'),
    region: cadSvg('<rect x="2.5" y="3" width="11" height="10" rx="1.5" stroke-dasharray="2.4 1.8"/>'),
    assembly: cadSvg('<path d="M8 2.2 13.2 5 8 7.8 2.8 5z"/><path d="M2.8 8 8 10.8 13.2 8M2.8 11 8 13.8 13.2 11"/>'),
    chevron: cadSvg('<path d="m4.5 6.5 3.5 3.5 3.5-3.5"/>'),
    section: cadSvg('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 1.4v13.2"/><path d="M2.5 6.6 6.6 2.5M2.5 10.6 8 5.1M5 13.5l3-3" stroke-width="1.1"/>'),
    explode: cadSvg('<rect x="5.6" y="1.6" width="7.6" height="2.9" rx="0.9"/><rect x="5.6" y="6.55" width="7.6" height="2.9" rx="0.9" fill="currentColor" fill-opacity="0.22"/><rect x="5.6" y="11.5" width="7.6" height="2.9" rx="0.9"/><path d="M2.6 4.2v7.6M1.3 5.5l1.3-1.3 1.3 1.3M1.3 10.5l1.3 1.3 1.3-1.3"/>'),
    eye: cadSvg('<path d="M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4z"/><circle cx="8" cy="8" r="1.8"/>'),
    eyeOff: cadSvg('<path d="M2.2 2.2l11.6 11.6M6.5 4.2A6.8 6.8 0 0 1 8 4c4 0 6.4 4 6.4 4a11 11 0 0 1-2.2 2.5M4.1 5.6A11 11 0 0 0 1.6 8s2.4 4 6.4 4c1 0 2-.2 2.8-.6"/>'),
    isolate: cadSvg('<circle cx="8" cy="8" r="5.4" stroke-dasharray="2.4 2"/><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/>'),
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/></svg>',
  };
  const VIEWCUBE_FACES = [
    { id: 'front', label: 'FRONT', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], yaw: 0, pitch: 0 },
    { id: 'back', label: 'BACK', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1], yaw: Math.PI, pitch: 0 },
    { id: 'right', label: 'RIGHT', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], yaw: Math.PI / 2, pitch: 0 },
    { id: 'left', label: 'LEFT', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1], yaw: -Math.PI / 2, pitch: 0 },
    { id: 'top', label: 'TOP', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], yaw: 0, pitch: Math.PI / 2 - 0.01 },
    { id: 'bottom', label: 'BOT', n: [0, 0, -1], u: [1, 0, 0], v: [0, -1, 0], yaw: 0, pitch: -Math.PI / 2 + 0.01 },
  ];
  const VIEWCUBE_CORNERS = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        VIEWCUBE_CORNERS.push({
          id: `iso:${sx},${sy},${sz}`,
          p: [sx, sy, sz],
          yaw: Math.atan2(sx, -sy),
          pitch: Math.asin(sz / Math.sqrt(3)),
        });
      }
    }
  }
  const PAINT_SWATCHES = [
    { hex: '#d8c61c', name: 'yellow' },
    { hex: '#1f9d97', name: 'teal' },
    { hex: '#ff6a38', name: 'orange' },
    { hex: '#ef4444', name: 'red' },
    { hex: '#3b82f6', name: 'blue' },
    { hex: '#22c55e', name: 'green' },
    { hex: '#3d434d', name: 'charcoal' },
    { hex: '#e5e7eb', name: 'white' },
  ];

  const sceneCache = new Map();
  const activeViewports = new Set();
  const assetRoot = new URL('.', document.currentScript?.src || document.baseURI);
  let importWorkerUrl;
  let occtWasmBytes;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function formatNum(n, digits = 3) {
    if (!Number.isFinite(n)) return '0';
    return n.toFixed(digits);
  }

  function formatBounds(bounds, is2d) {
    const [dx, dy, dz] = bounds.size;
    const f = (n) => (Math.abs(n) >= 100 ? n.toFixed(1) : Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(3)).replace(/\.?0+$/, '') || '0';
    return is2d ? `${f(dx)} × ${f(dy)}` : `${f(dx)} × ${f(dy)} × ${f(dz)}`;
  }

  function hexToRgb01(hex) {
    const clean = String(hex || '#cfd5de').replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const n = parseInt(full, 16);
    if (!Number.isFinite(n)) return [0.81, 0.84, 0.87];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function colorName(hex) {
    const lo = String(hex || '').toLowerCase();
    return PAINT_SWATCHES.find((s) => s.hex === lo)?.name || lo || 'paint';
  }

  // Fetch the OCCT WASM binary on the main webview thread so VS Code's webview
  // resource loader intercepts it (blob: workers bypass the webview service worker).
  function loadOcctWasm() {
    occtWasmBytes ||= fetch(new URL('vendor/occt/occt-import-js.wasm', assetRoot)).then(async (response) => {
      if (!response.ok) throw new Error(`CAD kernel unavailable (${response.status})`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length < 4 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
        throw new Error('CAD kernel returned invalid WebAssembly data.');
      }
      return bytes;
    }).catch((error) => {
      occtWasmBytes = null;
      throw error;
    });
    return occtWasmBytes;
  }

  async function importScene(body, name, formatOverride) {
    importWorkerUrl ||= Promise.all([
      'cad-parsers.js', 'vendor/meshoptimizer/meshopt_simplifier.js', 'vendor/occt/occt-import-js.js', 'cad-import-worker.js',
    ].map(async file => {
      const response = await fetch(new URL(file, assetRoot));
      if (!response.ok) throw new Error(`CAD import component unavailable: ${file}`);
      return response.text();
    })).then(sources => URL.createObjectURL(new Blob([sources.join('\n')], { type: 'text/javascript' }))).catch(error => {
      importWorkerUrl = null;
      throw error;
    });
    const ext = (formatOverride || name.split('.').at(-1) || '').replace(/^\./, '').toLowerCase();
    const needsOcct = /^(stp|step|igs|iges)$/.test(ext);
    const [workerUrl, wasmBinary] = await Promise.all([importWorkerUrl, needsOcct ? loadOcctWasm() : null]);
    const worker = new Worker(workerUrl, { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.scene);
        worker.onerror = event => reject(new Error(event.message || 'Could not start CAD import'));
        const wasmUrl = new URL('vendor/occt/occt-import-js.wasm', assetRoot).href;
        worker.postMessage({ body, name, formatOverride, wasmUrl, wasmBinary }, [body]);
      });
    } finally { worker.terminate(); }
  }

  function loadScene(uri, name, formatOverride = '', size = 0) {
    const key = `${formatOverride}:${name}:${uri}`;
    if (!sceneCache.has(key)) {
      const job = (async () => {
        const ext = formatOverride || name.split('.').at(-1);
        const maxBytes = /^\.?obj$/i.test(ext) ? window.OBJ_PREVIEW_LIMIT : window.ATTACHMENT_UPLOAD_LIMIT;
        const checkSize = (bytes) => {
          if (bytes > maxBytes) throw new Error(`This CAD file exceeds the ${maxBytes / 1048576} MiB preview limit.`);
        };
        checkSize(size);
        const res = await fetch(uri);
        if (!res.ok) throw new Error(`Could not load ${name || 'CAD file'} (${res.status})`);
        if (Number(res.headers.get('content-length')) > maxBytes) {
          await res.body?.cancel();
          checkSize(Number(res.headers.get('content-length')));
        }
        return importScene(res.body, name, formatOverride);
      })();
      sceneCache.set(key, job);
      job.catch(() => sceneCache.delete(key));
      if (sceneCache.size > 6) sceneCache.delete(sceneCache.keys().next().value);
    }
    return sceneCache.get(key);
  }

  // ---------- 3D Math Helpers ----------
  function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function scale3(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function len3(v) { return Math.hypot(v[0], v[1], v[2]); }
  function dist3(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
  function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

  function orthoBasis(n) {
    const z = norm3(n);
    const ref = Math.abs(z[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const x = norm3(cross3(ref, z));
    const y = cross3(z, x);
    return { x, y, z };
  }

  function mul4(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function perspective(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad / 2);
    const nf = 1 / (near - far);
    const m = new Float32Array(16);
    m[0] = f / Math.max(0.05, aspect);
    m[5] = f;
    m[10] = (far + near) * nf;
    m[11] = -1;
    m[14] = 2 * far * near * nf;
    return m;
  }

  function lookAt(eye, target, up) {
    const z = norm3(sub3(eye, target));
    const x = norm3(cross3(up, z));
    const y = cross3(z, x);
    const m = new Float32Array(16);
    m[0] = x[0]; m[1] = y[0]; m[2] = z[0];
    m[4] = x[1]; m[5] = y[1]; m[6] = z[1];
    m[8] = x[2]; m[9] = y[2]; m[10] = z[2];
    m[12] = -dot3(x, eye); m[13] = -dot3(y, eye); m[14] = -dot3(z, eye); m[15] = 1;
    return { mat: m, right: x, up: y, forward: [-z[0], -z[1], -z[2]] };
  }

  const AXIS_INDEX = { x: 0, y: 1, z: 2 };
  const AXIS_COLORS = { x: '#ef5350', y: '#4ade80', z: '#4fa8ff' };
  const HATCH_PX = 13; // hatch period along the plane's diagonal, in screen pixels at the orbit target
  const normUpAxis = (a) => (a === 'x' || a === 'y' || a === 'z' ? a : 'z');
  const defaultUpAxis = () => normUpAxis(window.CAD_UP_AXIS);
  // Cyclic right-handed frame (u, v, w): w is vertical height, (u, v) is the horizontal floor.
  const upFrame = (upAxis) => {
    const w = AXIS_INDEX[normUpAxis(upAxis)];
    return { u: (w + 1) % 3, v: (w + 2) % 3, w };
  };
  const displayToModel = (vec, upAxis) => {
    const { u, v, w } = upFrame(upAxis);
    const out = [0, 0, 0];
    out[u] = vec[0]; out[v] = vec[1]; out[w] = vec[2];
    return out;
  };
  const buildFloorQuad = (scene, upAxis) => {
    const { u, v, w } = upFrame(upAxis);
    const R = Math.max(1e-4, scene.bounds.radius);
    const c = scene.bounds.center;
    const gw = scene.bounds.min[w] - R * 0.004;
    const extent = R * 3.8;
    const corners = [[-extent, -extent], [extent, -extent], [-extent, extent], [extent, extent]];
    const out = new Float32Array(12);
    for (let i = 0; i < 4; i++) {
      out[i * 3 + u] = c[u] + corners[i][0];
      out[i * 3 + v] = c[v] + corners[i][1];
      out[i * 3 + w] = gw;
    }
    return out;
  };
  const partShadows = (scene, upAxis, hidden = null) => {
    const axis = normUpAxis(upAxis);
    scene._shadowsByAxis ||= {};
    if (!scene._shadowsByAxis[axis]) {
      const { u, v, w } = upFrame(axis);
      const R = Math.max(1e-4, scene.bounds.radius);
      const minW = scene.bounds.min[w];
      scene._shadowsByAxis[axis] = scene.parts
        .map((p, part) => {
          const b = p.bounds;
          const hx = Math.max(R * 0.08, b.size[u] * 0.5);
          const hy = Math.max(R * 0.08, b.size[v] * 0.5);
          const lift = Math.max(0, (b.min[w] - minW) / R);
          return { part, cx: b.center[u], cy: b.center[v], hx, hy, lift, area: hx * hy };
        })
        .sort((a, b) => b.area - a.area);
    }
    const list = scene._shadowsByAxis[axis];
    if (hidden && hidden.size > 0) return list.filter((s) => !hidden.has(s.part)).slice(0, 6);
    return list.slice(0, 6);
  };

  function computeCamera(scene, state, cssW, cssH) {
    const frame = state.frame;
    const upAxis = normUpAxis(state.upAxis);
    const R = Math.max(1e-4, frame?.radius || scene.bounds.radius);
    const isHairline = state.renderMode === 'hairline';
    const zoom = Math.max(0.2, state.zoom);
    const baseFov = (34 * Math.PI) / 180;
    const hairFov = (6 * Math.PI) / 180;
    const fov = isHairline ? 2 * Math.atan(Math.tan(hairFov / 2) / zoom) : baseFov;
    const aspect = Math.max(0.2, cssW / Math.max(1, cssH));
    const fitAspect = aspect < 1 ? 1 / aspect : 1;
    const dist = isHairline
      ? R * 3.38 * fitAspect * (Math.tan(baseFov / 2) / Math.tan(hairFov / 2))
      : (R * 3.38 * fitAspect) / zoom;
    const cosY = Math.cos(state.yaw), sinY = Math.sin(state.yaw);
    const cosP = Math.cos(state.pitch), sinP = Math.sin(state.pitch);
    const dirD = [sinY * cosP, -cosY * cosP, sinP];
    const dir = displayToModel(dirD, upAxis);
    const baseTarget = frame?.center || scene.bounds.center;
    const baseEye = [baseTarget[0] + dir[0] * dist, baseTarget[1] + dir[1] * dist, baseTarget[2] + dir[2] * dist];
    const worldUp = displayToModel(Math.abs(dirD[2]) > 0.995 ? [-sinY, cosY, 0] : [0, 0, 1], upAxis);
    const basis = lookAt(baseEye, baseTarget, worldUp);
    const worldPerPx = (2 * dist * Math.tan(fov / 2)) / Math.max(1, cssH);
    const target = [
      baseTarget[0] - basis.right[0] * state.panX * worldPerPx + basis.up[0] * state.panY * worldPerPx,
      baseTarget[1] - basis.right[1] * state.panX * worldPerPx + basis.up[1] * state.panY * worldPerPx,
      baseTarget[2] - basis.right[2] * state.panX * worldPerPx + basis.up[2] * state.panY * worldPerPx,
    ];
    const eye = [target[0] + dir[0] * dist, target[1] + dir[1] * dist, target[2] + dir[2] * dist];
    const view = lookAt(eye, target, worldUp);
    const near = Math.max(R * 0.015, dist - R * 6);
    const far = dist + R * 12;
    const proj = perspective(fov, aspect, near, far);
    const vp = mul4(proj, view.mat);
    return { eye, target, dist, fov, aspect, near, far, view: view.mat, proj, vp, right: view.right, up: view.up, forward: view.forward, worldPerPx };
  }

  function projectToScreen(pt, cam, cssW, cssH) {
    const m = cam.vp;
    const x = pt[0], y = pt[1], z = pt[2];
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 1e-6) return null;
    return { x: (cx / cw * 0.5 + 0.5) * cssW, y: (0.5 - cy / cw * 0.5) * cssH, z: cz / cw };
  }

  function screenRay(cam, lx, ly, cssW, cssH) {
    const ndcX = (lx / cssW) * 2 - 1;
    const ndcY = 1 - (ly / cssH) * 2;
    const tanHalf = Math.tan(cam.fov / 2);
    const dir = norm3([
      cam.forward[0] + cam.right[0] * ndcX * tanHalf * cam.aspect + cam.up[0] * ndcY * tanHalf,
      cam.forward[1] + cam.right[1] * ndcX * tanHalf * cam.aspect + cam.up[1] * ndcY * tanHalf,
      cam.forward[2] + cam.right[2] * ndcX * tanHalf * cam.aspect + cam.up[2] * ndcY * tanHalf,
    ]);
    return { origin: cam.eye, dir };
  }

  // ---------- Exploded View + Section Plane Helpers ----------

  // Explode groups are parts, or disconnected shells when a single-body mesh (STL) holds a whole assembly.
  function explodeGroups(scene) {
    if (scene._groups) return scene._groups;
    const triCount = scene.triParts.length;
    const byShell = !!(scene.triGroups && scene.triGroups.length === triCount);
    const ids = byShell ? scene.triGroups : scene.triParts;
    let count = byShell ? 0 : scene.parts.length;
    for (let i = 0; i < triCount; i++) if (ids[i] + 1 > count) count = ids[i] + 1;
    count = Math.max(1, count);
    const min = new Float32Array(count * 3).fill(Infinity);
    const max = new Float32Array(count * 3).fill(-Infinity);
    const tris = new Int32Array(count);
    const pos = scene.positions;
    for (let i = 0; i < triCount; i++) {
      const g = ids[i], g3 = g * 3;
      tris[g] += 1;
      for (let v = 0; v < 9; v += 3) {
        const x = pos[i * 9 + v], y = pos[i * 9 + v + 1], z = pos[i * 9 + v + 2];
        if (x < min[g3]) min[g3] = x; if (x > max[g3]) max[g3] = x;
        if (y < min[g3 + 1]) min[g3 + 1] = y; if (y > max[g3 + 1]) max[g3 + 1] = y;
        if (z < min[g3 + 2]) min[g3 + 2] = z; if (z > max[g3 + 2]) max[g3 + 2] = z;
      }
    }
    let active = 0;
    for (let g = 0; g < count; g++) if (tris[g] > 0) active += 1;
    scene._groups = { ids, count, active, min, max, tris, byShell };
    return scene._groups;
  }

  // Stacking direction: every pair of touching or overlapping parts votes for the axis that
  // separates them with the least travel (a chip on a PCB → board normal, plates on a shaft → shaft).
  function autoExplodeAxis(scene) {
    if (scene._autoAxis) return scene._autoAxis;
    const G = explodeGroups(scene);
    const diag = Math.max(1e-9, len3(scene.bounds.size));
    const tol = diag * 0.002;
    let items = [];
    for (let g = 0; g < G.count; g++) {
      if (!G.tris[g]) continue;
      const lo = [G.min[g * 3], G.min[g * 3 + 1], G.min[g * 3 + 2]];
      const hi = [G.max[g * 3], G.max[g * 3 + 1], G.max[g * 3 + 2]];
      const size = sub3(hi, lo);
      items.push({ lo, hi, vol: (size[0] + tol) * (size[1] + tol) * (size[2] + tol) });
    }
    if (items.length > 600) items = items.sort((p, q) => q.vol - p.vol).slice(0, 600);
    const scores = [0, 0, 0];
    for (let i = 0; i < items.length; i++) {
      const P = items[i];
      for (let j = i + 1; j < items.length; j++) {
        const Q = items[j];
        const cost = [0, 0, 0];
        let touching = true;
        for (let a = 0; a < 3 && touching; a++) {
          const exit = Math.min(P.hi[a] - Q.lo[a], Q.hi[a] - P.lo[a]);
          if (exit < -tol) touching = false;
          cost[a] = Math.max(0, exit);
        }
        if (!touching) continue;
        const best = Math.min(cost[0], cost[1], cost[2]);
        const winners = [0, 1, 2].filter((a) => cost[a] <= best + tol);
        for (const a of winners) scores[a] += 1 / winners.length;
      }
    }
    const top = Math.max(...scores);
    scene._autoAxis = top > 0 ? 'xyz'[scores.indexOf(top)] : 'xyz'[scene.bounds.size.indexOf(Math.max(...scene.bounds.size))];
    scene._axisScores = scores;
    return scene._autoAxis;
  }

  // Per-group displacement along one axis at 100% spread. Half follows real spacing, half
  // follows stacking order, so thin parts get clean gaps and big parts keep their proportions.
  function explodePlan(scene, axis, upAxis = 'z') {
    const up = normUpAxis(upAxis);
    const key = `${axis}:${up}`;
    scene._explodePlans ||= {};
    if (scene._explodePlans[key]) return scene._explodePlans[key];
    const G = explodeGroups(scene);
    const a = AXIS_INDEX[axis];
    const L = Math.max(1e-6, scene.bounds.size[a]);
    const big = Math.max(...scene.bounds.size);
    const items = [];
    for (let g = 0; g < G.count; g++) if (G.tris[g]) items.push({ g, c: (G.min[g * 3 + a] + G.max[g * 3 + a]) / 2 });
    items.sort((p, q) => p.c - q.c);
    const disp = new Float32Array(G.count);
    if (items.length > 1) {
      const tol = L * 0.004;
      let k = 0, start = items[0].c;
      for (const it of items) {
        if (it.c - start > tol) { k += 1; start = it.c; }
        it.k = k;
      }
      const K = k + 1;
      const c0 = items[0].c, span = Math.max(1e-9, items[items.length - 1].c - c0);
      const spread = Math.max(L, big * 0.55) * 1.1;
      const anchor = axis === up ? 0 : 0.5;
      for (const [i, it] of items.entries()) {
        // A coaxial stack has the same center across its shaft. Use part order on that axis.
        const u = K > 1 ? 0.5 * ((it.c - c0) / span) + 0.5 * (it.k / (K - 1)) : i / (items.length - 1);
        disp[it.g] = (u - anchor) * spread;
      }
    }
    scene._explodePlans[key] = disp;
    return disp;
  }

  function explodeOffsetsFor(scene, axis, amount, upAxis = 'z') {
    const G = explodeGroups(scene);
    const out = new Float32Array(G.count * 3);
    if (!axis || !(amount > 0)) return out;
    const disp = explodePlan(scene, axis, upAxis);
    const a = AXIS_INDEX[axis];
    for (let g = 0; g < G.count; g++) out[g * 3 + a] = disp[g] * amount;
    return out;
  }

  // Bounds of the displaced groups, used for camera framing and floor shadows.
  function explodedFrame(scene, offsets) {
    const G = explodeGroups(scene);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let g = 0; g < G.count; g++) {
      if (!G.tris[g]) continue;
      for (let k = 0; k < 3; k++) {
        const o = offsets ? offsets[g * 3 + k] : 0;
        lo[k] = Math.min(lo[k], G.min[g * 3 + k] + o);
        hi[k] = Math.max(hi[k], G.max[g * 3 + k] + o);
      }
    }
    if (!Number.isFinite(lo[0])) return null;
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    return { center, radius: Math.max(scene.bounds.radius, dist3(lo, hi) / 2) };
  }

  function explodedShadows(scene, offsets, upAxis = 'z') {
    const G = explodeGroups(scene);
    const { u, v, w } = upFrame(upAxis);
    const R = Math.max(1e-4, scene.bounds.radius);
    const minW = scene.bounds.min[w];
    const out = [];
    for (let g = 0; g < G.count; g++) {
      if (!G.tris[g]) continue;
      const g3 = g * 3;
      const hx = Math.max(R * 0.08, (G.max[g3 + u] - G.min[g3 + u]) * 0.5);
      const hy = Math.max(R * 0.08, (G.max[g3 + v] - G.min[g3 + v]) * 0.5);
      out.push({
        cx: (G.min[g3 + u] + G.max[g3 + u]) / 2 + offsets[g3 + u],
        cy: (G.min[g3 + v] + G.max[g3 + v]) / 2 + offsets[g3 + v],
        hx, hy, area: hx * hy,
        lift: Math.max(0, (G.min[g3 + w] + offsets[g3 + w] - minW) / R),
      });
    }
    return out.sort((a, b) => b.area - a.area).slice(0, 6);
  }

  // Clip plane in model space: points with dot(n, p) > d are cut away.
  function sectionPlane(scene, state) {
    const sec = state.section;
    if (!sec?.on || scene.mode !== '3d') return null;
    const a = AXIS_INDEX[sec.axis] ?? 0;
    const n = [0, 0, 0];
    n[a] = sec.sign < 0 ? -1 : 1;
    return { n, d: n[a] * sec.offset, axis: a };
  }

  function groupOffset(state, group) {
    const o = state.explodeOffsets;
    if (!o || !(group >= 0) || group * 3 + 2 >= o.length) return null;
    return [o[group * 3], o[group * 3 + 1], o[group * 3 + 2]];
  }

  function toDisplay(state, pt, group) {
    const o = groupOffset(state, group);
    return o && pt ? add3(pt, o) : pt;
  }

  // ---------- Mesh GPU Data + BVH + Topology + Geometric Feature Detection ----------
  function prepareMeshData(scene) {
    if (scene._gpuData) return scene._gpuData;
    const triCount = scene.triParts.length;
    const pos = scene.positions;
    const fNorm = scene.normals;
    const tParts = scene.triParts;
    const R = Math.max(1e-4, scene.bounds.radius);
    const quant = 2000 / R;
    const keyOf = (x, y, z) => `${Math.round(x * quant)},${Math.round(y * quant)},${Math.round(z * quant)}`;

    const vertMap = new Map();
    const triAreas = new Float32Array(triCount);
    const triKeys = new Array(triCount * 3);
    const edgeMap = new Map();

    for (let i = 0; i < triCount; i++) {
      const p9 = i * 9;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      const bx = pos[p9 + 3], by = pos[p9 + 4], bz = pos[p9 + 5];
      const cx = pos[p9 + 6], cy = pos[p9 + 7], cz = pos[p9 + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      triAreas[i] = Math.max(1e-9, Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * 0.5);
      const part = tParts[i];
      const ka = keyOf(ax, ay, az), kb = keyOf(bx, by, bz), kc = keyOf(cx, cy, cz);
      triKeys[i * 3] = ka; triKeys[i * 3 + 1] = kb; triKeys[i * 3 + 2] = kc;
      for (const k of [ka, kb, kc]) {
        const vk = `${part}:${k}`;
        let list = vertMap.get(vk);
        if (!list) { list = []; vertMap.set(vk, list); }
        list.push(i);
      }
      const pairs = [[ka, kb, ax, ay, az, bx, by, bz], [kb, kc, bx, by, bz, cx, cy, cz], [kc, ka, cx, cy, cz, ax, ay, az]];
      for (const [k1, k2, x1, y1, z1, x2, y2, z2] of pairs) {
        if (k1 === k2) continue;
        const ek = k1 < k2 ? `${part}:${k1}|${k2}` : `${part}:${k2}|${k1}`;
        let rec = edgeMap.get(ek);
        if (!rec) {
          rec = { part, x1, y1, z1, x2, y2, z2, n0: i, count: 1, crease: false };
          edgeMap.set(ek, rec);
        } else {
          rec.count += 1;
          if (!rec.crease) {
            const o0 = rec.n0 * 3, o1 = i * 3;
            const d = fNorm[o0] * fNorm[o1] + fNorm[o0 + 1] * fNorm[o1 + 1] + fNorm[o0 + 2] * fNorm[o1 + 2];
            if (d < 0.895) rec.crease = true;
          }
        }
      }
    }

    const vNormals = new Float32Array(triCount * 9);
    const vAo = new Float32Array(triCount * 3);
    const vPart = new Float32Array(triCount * 3);
    const groupIds = explodeGroups(scene).ids;
    const vGroup = new Float32Array(triCount * 3);
    const SMOOTH_COS = 0.82;

    for (let i = 0; i < triCount; i++) {
      const n3 = i * 3;
      const fnx = fNorm[n3], fny = fNorm[n3 + 1], fnz = fNorm[n3 + 2];
      const part = tParts[i];
      for (let c = 0; c < 3; c++) {
        const k = triKeys[i * 3 + c];
        const list = vertMap.get(`${part}:${k}`);
        let sx = 0, sy = 0, sz = 0, dotSum = 0, dotCnt = 0;
        if (list) {
          for (let m = 0; m < list.length; m++) {
            const j = list[m];
            const jn = j * 3;
            const nx = fNorm[jn], ny = fNorm[jn + 1], nz = fNorm[jn + 2];
            const d = fnx * nx + fny * ny + fnz * nz;
            dotSum += d; dotCnt += 1;
            if (d >= SMOOTH_COS) {
              const w = triAreas[j];
              sx += nx * w; sy += ny * w; sz += nz * w;
            }
          }
        }
        const len = Math.hypot(sx, sy, sz);
        const outN = (i * 3 + c) * 3;
        if (len > 1e-9) { vNormals[outN] = sx / len; vNormals[outN + 1] = sy / len; vNormals[outN + 2] = sz / len; }
        else { vNormals[outN] = fnx; vNormals[outN + 1] = fny; vNormals[outN + 2] = fnz; }

        const avgDot = dotCnt > 0 ? dotSum / dotCnt : 1;
        vAo[i * 3 + c] = 0.84 + 0.16 * Math.max(0, Math.min(1, avgDot));
        vPart[i * 3 + c] = part;
        vGroup[i * 3 + c] = groupIds[i];
      }
    }

    const edgeVerts = [];
    const edgeParts = [];
    const edgeGroups = [];
    const groups = explodeGroups(scene);
    const isBrep = (scene.format === 'STEP' || scene.format === 'IGES') && (scene.cadFeatures?.faces?.length > 0);
    if (!isBrep || !(scene.edges && scene.edges.length)) {
      for (const rec of edgeMap.values()) {
        if ((!isBrep && rec.count === 1) || rec.crease) {
          edgeVerts.push(rec.x1, rec.y1, rec.z1, rec.x2, rec.y2, rec.z2);
          edgeParts.push(rec.part, rec.part);
          edgeGroups.push(groupIds[rec.n0], groupIds[rec.n0]);
        }
      }
    }
    for (const edge of scene.edges || []) {
      const pts = edge.points;
      for (let k = 0; k + 1 < pts.length; k++) {
        const ax = pts[k][0], ay = pts[k][1], az = pts[k][2] || 0;
        const bx = pts[k + 1][0], by = pts[k + 1][1], bz = pts[k + 1][2] || 0;
        if (!isBrep && triCount > 0) {
          const k1 = keyOf(ax, ay, az), k2 = keyOf(bx, by, bz);
          if (k1 === k2) continue;
          const ek = k1 < k2 ? `${edge.part}:${k1}|${k2}` : `${edge.part}:${k2}|${k1}`;
          if (edgeMap.has(ek)) continue;
        }
        edgeVerts.push(ax, ay, az, bx, by, bz);
        edgeParts.push(edge.part, edge.part);
        const eg = groups.byShell ? -1 : edge.part;
        edgeGroups.push(eg, eg);
      }
    }

    const shadows = partShadows(scene, 'z');

    scene._gpuData = {
      triCount,
      positions: pos,
      vNormals,
      vAo,
      vPart,
      triAreas,
      edgePositions: new Float32Array(edgeVerts),
      edgeParts: new Float32Array(edgeParts),
      vGroup,
      edgeGroups: new Float32Array(edgeGroups),
      groupCount: groups.count,
      edgeVertCount: edgeParts.length,
      shadows,
    };
    return scene._gpuData;
  }

  // ---------- Spatial BVH + Triangle Adjacency + Circle/Cylinder/Plane Feature Engine ----------
  function buildTopology(scene) {
    if (scene._topo) return scene._topo;
    const gpu = prepareMeshData(scene);
    const triCount = gpu.triCount;
    const pos = scene.positions;
    const fNorm = scene.normals;
    const R = Math.max(1e-4, scene.bounds.radius);
    const quant = 2000 / R;
    const vKey = (x, y, z) => `${Math.round(x * quant)},${Math.round(y * quant)},${Math.round(z * quant)}`;

    const triAdj = Array.from({ length: triCount }, () => []);
    const sharedEdges = new Map();
    const triBounds = new Float32Array(triCount * 6);
    const triCentroids = new Float32Array(triCount * 3);

    for (let i = 0; i < triCount; i++) {
      const p9 = i * 9;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      const bx = pos[p9 + 3], by = pos[p9 + 4], bz = pos[p9 + 5];
      const cx = pos[p9 + 6], cy = pos[p9 + 7], cz = pos[p9 + 8];
      const b6 = i * 6;
      triBounds[b6] = Math.min(ax, bx, cx); triBounds[b6 + 1] = Math.min(ay, by, cy); triBounds[b6 + 2] = Math.min(az, bz, cz);
      triBounds[b6 + 3] = Math.max(ax, bx, cx); triBounds[b6 + 4] = Math.max(ay, by, cy); triBounds[b6 + 5] = Math.max(az, bz, cz);
      triCentroids[i * 3] = (ax + bx + cx) / 3;
      triCentroids[i * 3 + 1] = (ay + by + cy) / 3;
      triCentroids[i * 3 + 2] = (az + bz + cz) / 3;

      const ka = vKey(ax, ay, az), kb = vKey(bx, by, bz), kc = vKey(cx, cy, cz);
      const edges3 = [[ka, kb, [ax, ay, az], [bx, by, bz]], [kb, kc, [bx, by, bz], [cx, cy, cz]], [kc, ka, [cx, cy, cz], [ax, ay, az]]];
      for (const [k1, k2, p1, p2] of edges3) {
        if (k1 === k2) continue;
        const ek = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
        let list = sharedEdges.get(ek);
        if (!list) { list = { tris: [i], k1, k2, p1, p2 }; sharedEdges.set(ek, list); }
        else {
          for (const other of list.tris) {
            const d = fNorm[i * 3] * fNorm[other * 3] + fNorm[i * 3 + 1] * fNorm[other * 3 + 1] + fNorm[i * 3 + 2] * fNorm[other * 3 + 2];
            triAdj[i].push({ tri: other, cos: d });
            triAdj[other].push({ tri: i, cos: d });
          }
          list.tris.push(i);
        }
      }
    }

    // Build AABB BVH
    const order = new Int32Array(triCount);
    for (let i = 0; i < triCount; i++) order[i] = i;

    const buildNode = (start, end) => {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let i = start; i < end; i++) {
        const b6 = order[i] * 6;
        if (triBounds[b6] < x0) x0 = triBounds[b6];
        if (triBounds[b6 + 1] < y0) y0 = triBounds[b6 + 1];
        if (triBounds[b6 + 2] < z0) z0 = triBounds[b6 + 2];
        if (triBounds[b6 + 3] > x1) x1 = triBounds[b6 + 3];
        if (triBounds[b6 + 4] > y1) y1 = triBounds[b6 + 4];
        if (triBounds[b6 + 5] > z1) z1 = triBounds[b6 + 5];
      }
      const box = [x0, y0, z0, x1, y1, z1];
      const count = end - start;
      if (count <= 8) return { box, start, end, left: null, right: null };
      const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      const midVal = (box[axis] + box[axis + 3]) * 0.5;
      let l = start, r = end - 1;
      while (l <= r) {
        if (triCentroids[order[l] * 3 + axis] < midVal) l += 1;
        else { const tmp = order[l]; order[l] = order[r]; order[r] = tmp; r -= 1; }
      }
      const mid = l > start && l < end ? l : (start + end) >> 1;
      return { box, start, end, left: buildNode(start, mid), right: buildNode(mid, end) };
    };
    const bvh = triCount ? buildNode(0, triCount) : null;

    // Collect crease/boundary edges and detect closed circular loops (holes/boss rims)
    const creaseAdj = new Map();
    const creaseVerts = new Map();
    const creaseList = [];
    for (const rec of sharedEdges.values()) {
      let isCrease = rec.tris.length === 1;
      if (!isCrease && rec.tris.length >= 2) {
        const t0 = rec.tris[0] * 3, t1 = rec.tris[1] * 3;
        const d = fNorm[t0] * fNorm[t1] + fNorm[t0 + 1] * fNorm[t1 + 1] + fNorm[t0 + 2] * fNorm[t1 + 2];
        if (d < 0.895) isCrease = true;
      }
      if (!isCrease) continue;
      creaseList.push([rec.p1, rec.p2]);
      creaseVerts.set(rec.k1, rec.p1);
      creaseVerts.set(rec.k2, rec.p2);
      if (!creaseAdj.has(rec.k1)) creaseAdj.set(rec.k1, []);
      if (!creaseAdj.has(rec.k2)) creaseAdj.set(rec.k2, []);
      creaseAdj.get(rec.k1).push(rec.k2);
      creaseAdj.get(rec.k2).push(rec.k1);
    }

    // Group B-Rep face triangles if present
    const faceTris = new Map();
    if (scene.triFaces) {
      for (let i = 0; i < triCount; i++) {
        const f = scene.triFaces[i];
        if (f >= 0) {
          let list = faceTris.get(f);
          if (!list) { list = []; faceTris.set(f, list); }
          list.push(i);
        }
      }
    }

    const detectedCircles = detectCircularLoops(creaseAdj, creaseVerts, R);
    const allCircles = [...(scene.cadFeatures?.circles || []), ...detectedCircles];

    scene._topo = { bvh, order, triAdj, triBounds, triCentroids, creaseList, creaseVerts, faceTris, circles: allCircles, triAreas: gpu.triAreas };
    return scene._topo;
  }

  function fitCircle2D(pts2) {
    const n = pts2.length;
    if (n < 4) return null;
    let mx = 0, my = 0;
    for (const [x, y] of pts2) { mx += x; my += y; }
    mx /= n; my /= n;
    let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (const [x, y] of pts2) {
      const u = x - mx, v = y - my;
      suu += u * u; suv += u * v; svv += v * v;
      suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
    }
    const det = suu * svv - suv * suv;
    if (Math.abs(det) < 1e-10) return null;
    const b1 = 0.5 * (suuu + suvv), b2 = 0.5 * (svvv + svuu);
    const uc = (b1 * svv - b2 * suv) / det;
    const vc = (suu * b2 - suv * b1) / det;
    const cx = mx + uc, cy = my + vc;
    let rSum = 0;
    for (const [x, y] of pts2) rSum += Math.hypot(x - cx, y - cy);
    const r = rSum / n;
    if (!(r > 1e-5)) return null;
    let err2 = 0;
    for (const [x, y] of pts2) { const dr = Math.hypot(x - cx, y - cy) - r; err2 += dr * dr; }
    const rms = Math.sqrt(err2 / n);
    return { cx, cy, r, rms };
  }

  function detectCircularLoops(creaseAdj, creaseVerts, R) {
    const visited = new Set();
    const circles = [];
    for (const [startK, nbrs] of creaseAdj) {
      if (nbrs.length !== 2) continue;
      for (const nextK of nbrs) {
        const edgeKey = startK < nextK ? `${startK}|${nextK}` : `${nextK}|${startK}`;
        if (visited.has(edgeKey)) continue;
        const loop = [startK];
        let prev = startK, cur = nextK, guard = 512;
        let closed = false;
        while (guard-- > 0) {
          const ek = prev < cur ? `${prev}|${cur}` : `${cur}|${prev}`;
          visited.add(ek);
          if (cur === startK) { closed = true; break; }
          loop.push(cur);
          const list = creaseAdj.get(cur);
          if (!list || list.length !== 2) break;
          const nxt = list[0] === prev ? list[1] : list[0];
          prev = cur; cur = nxt;
        }
        if (!closed || loop.length < 8) continue;
        const pts = loop.map((k) => creaseVerts.get(k)).filter(Boolean);
        if (pts.length < 8) continue;
        let nx = 0, ny = 0, nz = 0, cx0 = 0, cy0 = 0, cz0 = 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          nx += (a[1] - b[1]) * (a[2] + b[2]);
          ny += (a[2] - b[2]) * (a[0] + b[0]);
          nz += (a[0] - b[0]) * (a[1] + b[1]);
          cx0 += a[0]; cy0 += a[1]; cz0 += a[2];
        }
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-8) continue;
        const normal = [nx / nLen, ny / nLen, nz / nLen];
        const mean = [cx0 / pts.length, cy0 / pts.length, cz0 / pts.length];
        let planeErr = 0;
        for (const p of pts) planeErr = Math.max(planeErr, Math.abs(dot3(sub3(p, mean), normal)));
        if (planeErr > R * 0.015) continue;
        const basis = orthoBasis(normal);
        const pts2 = pts.map((p) => {
          const d = sub3(p, mean);
          return [dot3(d, basis.x), dot3(d, basis.y)];
        });
        const fit = fitCircle2D(pts2);
        if (!fit || fit.rms > fit.r * 0.03 || fit.r < R * 0.015) continue;
        const center = add3(mean, add3(scale3(basis.x, fit.cx), scale3(basis.y, fit.cy)));
        circles.push({ center, normal, axisX: basis.x, axisY: basis.y, radius: fit.r, diameter: fit.r * 2, full: true, exact: false });
      }
    }
    return circles;
  }

  function rayAabb(box, ox, oy, oz, ix, iy, iz, maxT) {
    const t1 = (box[0] - ox) * ix, t2 = (box[3] - ox) * ix;
    let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
    const t3 = (box[1] - oy) * iy, t4 = (box[4] - oy) * iy;
    tmin = Math.max(tmin, Math.min(t3, t4)); tmax = Math.min(tmax, Math.max(t3, t4));
    const t5 = (box[2] - oz) * iz, t6 = (box[5] - oz) * iz;
    tmin = Math.max(tmin, Math.min(t5, t6)); tmax = Math.min(tmax, Math.max(t5, t6));
    return tmax >= Math.max(0, tmin) && tmin < maxT;
  }

  // Bounds of the offsets inside each BVH node, so the static tree still culls displaced (exploded) groups.
  function nodeOffsetRange(topo, ids, offsets, version) {
    if (topo.offsets === offsets && topo.offsetVersion === version) return;
    const visit = (node) => {
      const ex = node.ex || (node.ex = new Float32Array(6));
      ex.fill(Infinity, 0, 3); ex.fill(-Infinity, 3, 6);
      if (!node.left) {
        for (let k = node.start; k < node.end; k++) {
          const g3 = ids[topo.order[k]] * 3;
          for (let c = 0; c < 3; c++) {
            const o = offsets[g3 + c] || 0;
            if (o < ex[c]) ex[c] = o;
            if (o > ex[c + 3]) ex[c + 3] = o;
          }
        }
      } else {
        visit(node.left); visit(node.right);
        for (let c = 0; c < 3; c++) {
          ex[c] = Math.min(node.left.ex[c], node.right.ex[c]);
          ex[c + 3] = Math.max(node.left.ex[c + 3], node.right.ex[c + 3]);
        }
      }
    };
    visit(topo.bvh);
    topo.offsets = offsets;
    topo.offsetVersion = version;
  }

  function raycastMesh(scene, origin, dir, { offsets = null, offsetVersion = 0, clip = null, hidden = null } = {}) {
    const topo = buildTopology(scene);
    if (!topo.bvh) return null;
    const ids = explodeGroups(scene).ids;
    if (offsets) nodeOffsetRange(topo, ids, offsets, offsetVersion);
    const box = [0, 0, 0, 0, 0, 0];
    const pos = scene.positions;
    const fNorm = scene.normals;
    const tParts = scene.triParts;
    const hasHidden = Boolean(hidden && hidden.size > 0);
    const ox = origin[0], oy = origin[1], oz = origin[2];
    const rdx = dir[0], rdy = dir[1], rdz = dir[2];
    const ix = Math.abs(rdx) > 1e-12 ? 1 / rdx : 1e12;
    const iy = Math.abs(rdy) > 1e-12 ? 1 / rdy : 1e12;
    const iz = Math.abs(rdz) > 1e-12 ? 1 / rdz : 1e12;

    let bestT = Infinity, bestTri = -1, bestU = 0, bestV = 0;
    const stack = [topo.bvh];
    while (stack.length) {
      const node = stack.pop();
      let nodeBox = node.box;
      if (offsets) {
        for (let c = 0; c < 3; c++) { box[c] = node.box[c] + node.ex[c]; box[c + 3] = node.box[c + 3] + node.ex[c + 3]; }
        nodeBox = box;
      }
      if (!rayAabb(nodeBox, ox, oy, oz, ix, iy, iz, bestT)) continue;
      if (!node.left) {
        for (let k = node.start; k < node.end; k++) {
          const i = topo.order[k];
          if (hasHidden && hidden.has(tParts[i])) continue;
          const p9 = i * 9;
          const g3 = ids[i] * 3;
          const ox = origin[0] - (offsets ? offsets[g3] : 0);
          const oy = origin[1] - (offsets ? offsets[g3 + 1] : 0);
          const oz = origin[2] - (offsets ? offsets[g3 + 2] : 0);
          const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
          const e1x = pos[p9 + 3] - ax, e1y = pos[p9 + 4] - ay, e1z = pos[p9 + 5] - az;
          const e2x = pos[p9 + 6] - ax, e2y = pos[p9 + 7] - ay, e2z = pos[p9 + 8] - az;
          const hx = rdy * e2z - rdz * e2y, hy = rdz * e2x - rdx * e2z, hz = rdx * e2y - rdy * e2x;
          const det = e1x * hx + e1y * hy + e1z * hz;
          if (Math.abs(det) < 1e-9) continue;
          const inv = 1 / det;
          const sx = ox - ax, sy = oy - ay, sz = oz - az;
          const u = (sx * hx + sy * hy + sz * hz) * inv;
          if (u < -1e-6 || u > 1 + 1e-6) continue;
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
          const v = (rdx * qx + rdy * qy + rdz * qz) * inv;
          if (v < -1e-6 || u + v > 1 + 1e-6) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (!(t > 1e-5 && t < bestT)) continue;
          if (clip && clip.n[0] * (ox + rdx * t) + clip.n[1] * (oy + rdy * t) + clip.n[2] * (oz + rdz * t) > clip.d) continue;
          bestT = t; bestTri = i; bestU = u; bestV = v;
        }
      } else {
        stack.push(node.left, node.right);
      }
    }
    if (bestTri < 0) return null;
    let nx = fNorm[bestTri * 3], ny = fNorm[bestTri * 3 + 1], nz = fNorm[bestTri * 3 + 2];
    if (nx * rdx + ny * rdy + nz * rdz > 0) { nx = -nx; ny = -ny; nz = -nz; }
    const group = ids[bestTri];
    const shift = offsets ? [offsets[group * 3], offsets[group * 3 + 1], offsets[group * 3 + 2]] : [0, 0, 0];
    return {
      t: bestT,
      triIdx: bestTri,
      part: tParts[bestTri],
      group,
      point: [ox - shift[0] + rdx * bestT, oy - shift[1] + rdy * bestT, oz - shift[2] + rdz * bestT],
      normal: [nx, ny, nz],
      u: bestU,
      v: bestV,
    };
  }

  function pickHit3D(scene, cam, lx, ly, cssW, cssH, opts) {
    const ray = screenRay(cam, lx, ly, cssW, cssH);
    return raycastMesh(scene, ray.origin, ray.dir, opts);
  }

  function detectMeshCylinder(scene, topo, seedTri) {
    const fNorm = scene.normals;
    const pos = scene.positions;
    const visited = new Set([seedTri]);
    const queue = [seedTri];
    const axisAccum = [0, 0, 0];
    let curvedPairs = 0;

    while (queue.length && visited.size < 2000) {
      const t = queue.shift();
      const nt = [fNorm[t * 3], fNorm[t * 3 + 1], fNorm[t * 3 + 2]];
      for (const nb of topo.triAdj[t]) {
        if (nb.cos < 0.72) continue;
        if (nb.cos < 0.9992) {
          const nn = [fNorm[nb.tri * 3], fNorm[nb.tri * 3 + 1], fNorm[nb.tri * 3 + 2]];
          let c = cross3(nt, nn);
          const cl = len3(c);
          if (cl > 1e-5) {
            c = scale3(c, 1 / cl);
            if (curvedPairs > 0 && dot3(c, axisAccum) < 0) c = scale3(c, -1);
            axisAccum[0] += c[0]; axisAccum[1] += c[1]; axisAccum[2] += c[2];
            curvedPairs += 1;
          }
        }
        if (!visited.has(nb.tri)) { visited.add(nb.tri); queue.push(nb.tri); }
      }
    }
    if (curvedPairs < 4 || visited.size < 8) return null;
    const axisLen = len3(axisAccum);
    if (axisLen < 1e-5) return null;
    const axisDir = scale3(axisAccum, 1 / axisLen);

    const tris = [...visited];
    for (const t of tris) {
      const d = Math.abs(fNorm[t * 3] * axisDir[0] + fNorm[t * 3 + 1] * axisDir[1] + fNorm[t * 3 + 2] * axisDir[2]);
      if (d > 0.14) return null;
    }

    const basis = orthoBasis(axisDir);
    const pts2 = [];
    let zMin = Infinity, zMax = -Infinity;
    for (const t of tris) {
      const p9 = t * 9;
      for (let c = 0; c < 3; c++) {
        const vx = pos[p9 + c * 3], vy = pos[p9 + c * 3 + 1], vz = pos[p9 + c * 3 + 2];
        pts2.push([vx * basis.x[0] + vy * basis.x[1] + vz * basis.x[2], vx * basis.y[0] + vy * basis.y[1] + vz * basis.y[2]]);
        const z = vx * axisDir[0] + vy * axisDir[1] + vz * axisDir[2];
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
      }
    }
    const fit = fitCircle2D(pts2);
    if (!fit || fit.rms > fit.r * 0.035) return null;
    const angles = pts2.map(([x, y]) => Math.atan2(y - fit.cy, x - fit.cx)).sort((a, b) => a - b);
    let maxGap = (angles[0] + Math.PI * 2) - angles[angles.length - 1];
    for (let i = 0; i + 1 < angles.length; i++) maxGap = Math.max(maxGap, angles[i + 1] - angles[i]);
    if (Math.PI * 2 - maxGap < Math.PI * 0.4) return null;

    const zMid = (zMin + zMax) * 0.5;
    const center = add3(add3(scale3(basis.x, fit.cx), scale3(basis.y, fit.cy)), scale3(axisDir, zMid));
    let inward = 0;
    for (const t of tris) {
      const p9 = t * 9;
      const mx = (pos[p9] + pos[p9 + 3] + pos[p9 + 6]) / 3;
      const my = (pos[p9 + 1] + pos[p9 + 4] + pos[p9 + 7]) / 3;
      const mz = (pos[p9 + 2] + pos[p9 + 5] + pos[p9 + 8]) / 3;
      const toC = sub3(center, [mx, my, mz]);
      const radial = sub3(toC, scale3(axisDir, dot3(toC, axisDir)));
      inward += radial[0] * fNorm[t * 3] + radial[1] * fNorm[t * 3 + 1] + radial[2] * fNorm[t * 3 + 2];
    }
    return {
      kind: 'cylinder',
      exact: false,
      axisOrigin: center,
      axisDir,
      axisX: basis.x,
      axisY: basis.y,
      center,
      radius: fit.r,
      diameter: fit.r * 2,
      isHole: inward > 0,
      triangles: tris,
    };
  }

  function detectMeshPlane(scene, topo, seedTri) {
    const fNorm = scene.normals;
    const pos = scene.positions;
    const n0 = [fNorm[seedTri * 3], fNorm[seedTri * 3 + 1], fNorm[seedTri * 3 + 2]];
    const p0 = [pos[seedTri * 9], pos[seedTri * 9 + 1], pos[seedTri * 9 + 2]];
    const tol = Math.max(1e-4, scene.bounds.radius * 0.0025);
    const visited = new Set([seedTri]);
    const queue = [seedTri];
    while (queue.length && visited.size < 4000) {
      const t = queue.shift();
      for (const nb of topo.triAdj[t]) {
        if (visited.has(nb.tri)) continue;
        const nn = [fNorm[nb.tri * 3], fNorm[nb.tri * 3 + 1], fNorm[nb.tri * 3 + 2]];
        if (dot3(n0, nn) < 0.994) continue;
        const c3 = nb.tri * 3;
        const dPlane = Math.abs(
          (topo.triCentroids[c3] - p0[0]) * n0[0] +
          (topo.triCentroids[c3 + 1] - p0[1]) * n0[1] +
          (topo.triCentroids[c3 + 2] - p0[2]) * n0[2],
        );
        if (dPlane > tol) continue;
        visited.add(nb.tri);
        queue.push(nb.tri);
      }
    }
    let areaSum = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
    const tris = [...visited];
    for (const t of tris) {
      const a = topo.triAreas[t] || 1e-6;
      areaSum += a;
      cx += topo.triCentroids[t * 3] * a;
      cy += topo.triCentroids[t * 3 + 1] * a;
      cz += topo.triCentroids[t * 3 + 2] * a;
      nx += fNorm[t * 3] * a; ny += fNorm[t * 3 + 1] * a; nz += fNorm[t * 3 + 2] * a;
    }
    const centroid = [cx / areaSum, cy / areaSum, cz / areaSum];
    const normal = norm3([nx, ny, nz]);
    return { kind: 'plane', exact: false, origin: centroid, centroid, normal, area: areaSum, triangles: tris };
  }

  function analyzeFeature(scene, hit, cam, lx, ly, cssW, cssH) {
    const feat = analyzeFeatureAt(scene, hit, cam, lx, ly, cssW, cssH);
    if (feat) feat.group = hit.group ?? -1;
    return feat;
  }

  function analyzeFeatureAt(scene, hit, cam, lx, ly, cssW, cssH) {
    const topo = buildTopology(scene);
    const cyl = detectMeshCylinder(scene, topo, hit.triIdx);
    if (cyl) {
      const d = sub3(hit.point, cyl.axisOrigin);
      const center = add3(cyl.axisOrigin, scale3(cyl.axisDir, dot3(d, cyl.axisDir)));
      return { ...cyl, center, hitPoint: hit.point };
    }

    let bestCircle = null, bestCirclePx = 14;
    for (const c of topo.circles) {
      const d = sub3(hit.point, c.center);
      const planeD = Math.abs(dot3(d, c.normal));
      const inPlane = sub3(d, scale3(c.normal, dot3(d, c.normal)));
      const rimDist = Math.abs(len3(inPlane) - c.radius);
      const totalD = Math.hypot(planeD, rimDist);
      const px = totalD / Math.max(1e-6, cam.worldPerPx);
      if (px < bestCirclePx) {
        bestCirclePx = px;
        const b = c.axisX ? { x: c.axisX, y: c.axisY, z: c.normal } : orthoBasis(c.normal);
        bestCircle = {
          kind: 'circle',
          exact: !!c.exact,
          center: c.center,
          normal: c.normal,
          axisOrigin: c.center,
          axisDir: c.normal,
          axisX: b.x,
          axisY: b.y,
          radius: c.radius,
          diameter: c.diameter,
          isHole: false,
          hitPoint: hit.point,
        };
      }
    }
    if (bestCircle) return bestCircle;

    // 2. Exact B-Rep face from STEP / IGES
    const faceId = scene.triFaces?.[hit.triIdx];
    const cadFace = faceId >= 0 ? scene.cadFeatures?.faces?.[faceId] : null;
    if (cadFace) {
      const tris = topo.faceTris.get(faceId) || [hit.triIdx];
      if (cadFace.kind === 'cylinder') {
        const d = sub3(hit.point, cadFace.axisOrigin);
        const along = dot3(d, cadFace.axisDir);
        const center = add3(cadFace.axisOrigin, scale3(cadFace.axisDir, along));
        const b = orthoBasis(cadFace.axisDir);
        return { ...cadFace, center, axisX: b.x, axisY: b.y, triangles: tris, hitPoint: hit.point };
      }
      if (cadFace.kind === 'plane') {
        let aSum = 0, cx = 0, cy = 0, cz = 0;
        for (const t of tris) {
          const a = topo.triAreas[t] || 1e-6;
          aSum += a;
          cx += topo.triCentroids[t * 3] * a;
          cy += topo.triCentroids[t * 3 + 1] * a;
          cz += topo.triCentroids[t * 3 + 2] * a;
        }
        return { ...cadFace, centroid: aSum ? [cx / aSum, cy / aSum, cz / aSum] : hit.point, triangles: tris, hitPoint: hit.point };
      }
      if (cadFace.kind === 'sphere' || cadFace.kind === 'cone' || cadFace.kind === 'torus') {
        const b = orthoBasis(cadFace.axisDir || hit.normal);
        return { ...cadFace, center: cadFace.center || cadFace.axisOrigin || hit.point, normal: cadFace.axisDir || hit.normal, axisX: b.x, axisY: b.y, triangles: tris, hitPoint: hit.point };
      }
    }

    // 3. Mesh planar face detection
    const plane = detectMeshPlane(scene, topo, hit.triIdx);
    if (plane && plane.triangles.length >= 1) {
      return { ...plane, hitPoint: hit.point };
    }

    // 5. Fallback surface point
    return { kind: 'point', exact: false, point: hit.point, normal: hit.normal, hitPoint: hit.point };
  }

  function computeSingleMeasurement(feat) {
    if (!feat) return null;
    if (feat.kind === 'circle' || feat.kind === 'cylinder' || feat.kind === 'sphere' || feat.kind === 'cone') {
      const c = feat.center || feat.axisOrigin;
      const ax = feat.axisX || orthoBasis(feat.axisDir || feat.normal || [0, 0, 1]).x;
      const r = feat.radius;
      const p0 = add3(c, scale3(ax, -r));
      const p1 = add3(c, scale3(ax, r));
      const label = feat.kind === 'sphere' ? 'Sphere' : feat.kind === 'circle' ? 'Circle' : feat.isHole ? 'Hole' : 'Cylinder';
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'diameter',
        label,
        value: feat.diameter,
        radius: r,
        exact: !!feat.exact,
        center: c,
        normal: feat.axisDir || feat.normal || [0, 0, 1],
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: feat,
      };
    }
    return null;
  }

  function computePairMeasurement(a, b) {
    if (!a || !b) return null;
    const isCyl = (f) => f.kind === 'circle' || f.kind === 'cylinder' || f.kind === 'sphere';
    const ptOf = (f) => f.center || f.hitPoint || f.centroid || f.point || f.origin;

    if (a.kind === 'plane' && b.kind === 'plane') {
      const cosA = Math.min(1, Math.max(-1, dot3(a.normal, b.normal)));
      const absCos = Math.abs(cosA);
      if (absCos > 0.995) {
        const diff = sub3(b.origin, a.origin);
        const signed = dot3(diff, a.normal);
        const dist = Math.abs(signed);
        const p0 = a.hitPoint || a.centroid;
        const p1 = add3(p0, scale3(a.normal, signed));
        return {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'distance',
          label: 'Face–Face',
          value: dist,
          exact: !!(a.exact && b.exact),
          p0,
          p1,
          delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
          featureA: a,
          featureB: b,
        };
      }
      const angle = (Math.acos(absCos) * 180) / Math.PI;
      const p0 = a.hitPoint || a.centroid;
      const p1 = b.hitPoint || b.centroid;
      const dist = dist3(p0, p1);
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'angle',
        label: 'Face Angle',
        value: dist,
        angle,
        exact: !!(a.exact && b.exact),
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: a,
        featureB: b,
      };
    }

    if (isCyl(a) && isCyl(b)) {
      const p0 = a.center, p1 = b.center;
      let dist = dist3(p0, p1);
      if (a.axisDir && b.axisDir && Math.abs(dot3(a.axisDir, b.axisDir)) > 0.995) {
        const diff = sub3(p1, p0);
        const perp = sub3(diff, scale3(a.axisDir, dot3(diff, a.axisDir)));
        dist = len3(perp);
        const p1Aligned = add3(p0, perp);
        return {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'distance',
          label: 'Center–Center',
          value: dist,
          exact: !!(a.exact && b.exact),
          p0,
          p1: p1Aligned,
          delta: [Math.abs(p1Aligned[0] - p0[0]), Math.abs(p1Aligned[1] - p0[1]), Math.abs(p1Aligned[2] - p0[2])],
          featureA: a,
          featureB: b,
        };
      }
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'distance',
        label: 'Center–Center',
        value: dist,
        exact: !!(a.exact && b.exact),
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: a,
        featureB: b,
      };
    }

    if ((isCyl(a) && b.kind === 'plane') || (isCyl(b) && a.kind === 'plane')) {
      const cyl = isCyl(a) ? a : b;
      const pl = a.kind === 'plane' ? a : b;
      const signed = dot3(sub3(cyl.center, pl.origin), pl.normal);
      const p0 = cyl.center;
      const p1 = sub3(p0, scale3(pl.normal, signed));
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'distance',
        label: 'Axis–Face',
        value: Math.abs(signed),
        exact: !!(a.exact && b.exact),
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: a,
        featureB: b,
      };
    }

    const p0 = ptOf(a), p1 = ptOf(b);
    return {
      id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'distance',
      label: 'Point–Point',
      value: dist3(p0, p1),
      exact: false,
      p0,
      p1,
      delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
      featureA: a,
      featureB: b,
    };
  }

  // ---------- Triangle-Clipped 3D Surface Decal Painting (Corner-Wrapping Brush) ----------
  function distPtToSeg3(p, a, b) {
    const ab = sub3(b, a);
    const l2 = dot3(ab, ab);
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / l2)) : 0;
    const q = add3(a, scale3(ab, t));
    return { dist: dist3(p, q), q };
  }

  function buildCapsule2D(ax, ay, bx, by, r, segs = 10) {
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    const poly = [];
    if (len < r * 0.08) {
      const n = Math.max(8, segs);
      for (let i = 0; i < n; i++) {
        const ang = (Math.PI * 2 * i) / n;
        poly.push([ax + Math.cos(ang) * r, ay + Math.sin(ang) * r]);
      }
      return poly;
    }
    const base = Math.atan2(dy, dx);
    const half = Math.max(4, Math.floor(segs / 2));
    for (let i = 0; i <= half; i++) {
      const ang = base - Math.PI / 2 + (Math.PI * i) / half;
      poly.push([bx + Math.cos(ang) * r, by + Math.sin(ang) * r]);
    }
    for (let i = 0; i <= half; i++) {
      const ang = base + Math.PI / 2 + (Math.PI * i) / half;
      poly.push([ax + Math.cos(ang) * r, ay + Math.sin(ang) * r]);
    }
    return poly;
  }

  function clipPolyHalfPlane2D(poly, ax, ay, bx, by) {
    if (!poly.length) return [];
    const ex = bx - ax, ey = by - ay;
    const inside = (p) => ex * (p[1] - ay) - ey * (p[0] - ax) >= -1e-7;
    const out = [];
    let s = poly[poly.length - 1];
    let sIn = inside(s);
    for (let i = 0; i < poly.length; i++) {
      const e = poly[i];
      const eIn = inside(e);
      if (eIn !== sIn) {
        const ds = ex * (s[1] - ay) - ey * (s[0] - ax);
        const de = ex * (e[1] - ay) - ey * (e[0] - ax);
        const t = Math.abs(ds - de) > 1e-12 ? ds / (ds - de) : 0;
        out.push([s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t]);
      }
      if (eIn) out.push(e);
      s = e; sIn = eIn;
    }
    return out;
  }

  function stampBrushSegment(scene, hitA, hitB, radius, rgb, outPos, outNorm, outAo, outCol, outGroup) {
    const groupIds = explodeGroups(scene).ids;
    const topo = buildTopology(scene);
    const gpu = prepareMeshData(scene);
    const pos = scene.positions;
    const fNorm = scene.normals;
    const pA = hitA.point, pB = hitB.point;
    const seeds = hitA.triIdx === hitB.triIdx ? [hitA.triIdx] : [hitA.triIdx, hitB.triIdx];

    // Surface-connected BFS from hit triangles wraps smoothly over chamfers and 90-deg corners without bleeding through thin walls.
    const visited = new Set(seeds);
    const queue = [...seeds];
    const reached = [];
    const maxDist = radius * 1.15;

    while (queue.length && visited.size < 260) {
      const t = queue.shift();
      const p9 = t * 9;
      const v0 = [pos[p9], pos[p9 + 1], pos[p9 + 2]];
      const v1 = [pos[p9 + 3], pos[p9 + 4], pos[p9 + 5]];
      const v2 = [pos[p9 + 6], pos[p9 + 7], pos[p9 + 8]];
      const b6 = t * 6;
      const minX = Math.min(pA[0], pB[0]) - maxDist, maxX = Math.max(pA[0], pB[0]) + maxDist;
      const minY = Math.min(pA[1], pB[1]) - maxDist, maxY = Math.max(pA[1], pB[1]) + maxDist;
      const minZ = Math.min(pA[2], pB[2]) - maxDist, maxZ = Math.max(pA[2], pB[2]) + maxDist;
      if (topo.triBounds[b6 + 3] < minX || topo.triBounds[b6] > maxX ||
          topo.triBounds[b6 + 4] < minY || topo.triBounds[b6 + 1] > maxY ||
          topo.triBounds[b6 + 5] < minZ || topo.triBounds[b6 + 2] > maxZ) continue;
      reached.push([t, v0, v1, v2]);
      for (const nb of topo.triAdj[t]) {
        if (!visited.has(nb.tri)) { visited.add(nb.tri); queue.push(nb.tri); }
      }
    }

    const eps = Math.max(1e-4, scene.bounds.radius * 0.0012);
    for (const [t, v0, v1, v2] of reached) {
      const n = [fNorm[t * 3], fNorm[t * 3 + 1], fNorm[t * 3 + 2]];
      const dA = dot3(sub3(pA, v0), n);
      const dB = dot3(sub3(pB, v0), n);
      const dMin = Math.min(Math.abs(dA), Math.abs(dB));
      if (dMin >= radius * 0.96) continue;
      // Exact 3D sphere-plane intersection radius keeps strokes flush across 90-degree corners.
      const rEff = Math.sqrt(Math.max(1e-8, radius * radius - dMin * dMin));
      const e1 = sub3(v1, v0);
      const e1Len = len3(e1);
      if (e1Len < 1e-8) continue;
      const ux = scale3(e1, 1 / e1Len);
      const uy = cross3(n, ux);
      const to2 = (p) => { const d = sub3(p, v0); return [dot3(d, ux), dot3(d, uy)]; };
      const a2 = [0, 0], b2 = [e1Len, 0], c2 = to2(v2);
      const orient = (b2[0] - a2[0]) * (c2[1] - a2[1]) - (b2[1] - a2[1]) * (c2[0] - a2[0]);
      if (Math.abs(orient) < 1e-9) continue;
      const pA2 = to2(sub3(pA, scale3(n, dA)));
      const pB2 = to2(sub3(pB, scale3(n, dB)));

      let poly = buildCapsule2D(pA2[0], pA2[1], pB2[0], pB2[1], rEff, 10);
      const triEdges = orient > 0 ? [[a2, b2], [b2, c2], [c2, a2]] : [[a2, c2], [c2, b2], [b2, a2]];
      for (const [ea, eb] of triEdges) {
        poly = clipPolyHalfPlane2D(poly, ea[0], ea[1], eb[0], eb[1]);
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;

      const to3 = (pt2) => [
        v0[0] + ux[0] * pt2[0] + uy[0] * pt2[1] + n[0] * eps,
        v0[1] + ux[1] * pt2[0] + uy[1] * pt2[1] + n[1] * eps,
        v0[2] + ux[2] * pt2[0] + uy[2] * pt2[1] + n[2] * eps,
      ];
      const ao = (gpu.vAo[t * 3] + gpu.vAo[t * 3 + 1] + gpu.vAo[t * 3 + 2]) / 3;
      const p0 = to3(poly[0]);
      for (let i = 1; i + 1 < poly.length; i++) {
        const p1 = to3(poly[i]), p2 = to3(poly[i + 1]);
        outPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
        outNorm.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
        outAo.push(ao, ao, ao);
        outCol.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2]);
        outGroup?.push(groupIds[t], groupIds[t], groupIds[t]);
      }
    }
  }

  function smartFillTriangles(scene, seedTri, fillPaint, { angleDeg = 15, edgeDetection = true } = {}) {
    const topo = buildTopology(scene);
    const triCount = scene.triParts.length;
    if (seedTri < 0 || seedTri >= triCount) return [];

    if (edgeDetection && angleDeg <= 0.5 && scene.triFaces && scene.triFaces[seedTri] >= 0) {
      const fId = scene.triFaces[seedTri];
      const list = topo.faceTris.get(fId);
      if (list?.length) return list;
    }

    const samePaint = (tA, tB) => {
      const oA = tA * 12, oB = tB * 12;
      const aA = fillPaint[oA + 3], aB = fillPaint[oB + 3];
      if (aA < 0.5 && aB < 0.5) return true;
      if (Math.abs(aA - aB) > 0.2) return false;
      return Math.abs(fillPaint[oA] - fillPaint[oB]) < 0.04 &&
        Math.abs(fillPaint[oA + 1] - fillPaint[oB + 1]) < 0.04 &&
        Math.abs(fillPaint[oA + 2] - fillPaint[oB + 2]) < 0.04;
    };

    const cosLimit = Math.cos((Math.max(2, angleDeg) * Math.PI) / 180);
    const visited = new Set([seedTri]);
    const queue = [seedTri];
    while (queue.length) {
      const t = queue.shift();
      for (const nb of topo.triAdj[t]) {
        if (visited.has(nb.tri)) continue;
        if (edgeDetection) {
          if (nb.cos < cosLimit) continue;
        } else {
          if (!samePaint(seedTri, nb.tri)) continue;
        }
        visited.add(nb.tri);
        queue.push(nb.tri);
      }
    }
    return [...visited];
  }

  // ---------- WebGL1 Studio Shader Sources ----------
  const BG_VS = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.9999, 1.0); }`;
  const BG_FS = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 vUv;
    uniform float uLight;
    void main() {
      if (uLight > 1.5) { gl_FragColor = vec4(0.992, 0.992, 0.988, 1.0); return; }
      vec2 d = vUv - vec2(0.5, 0.54);
      d.x *= 1.15;
      float r = length(d);
      vec3 darkInner = vec3(0.145, 0.160, 0.200);
      vec3 darkOuter = vec3(0.062, 0.070, 0.094);
      vec3 darkFloor = vec3(0.088, 0.098, 0.124);
      vec3 lightInner = vec3(0.972, 0.976, 0.986);
      vec3 lightOuter = vec3(0.875, 0.892, 0.922);
      vec3 lightFloor = vec3(0.915, 0.926, 0.946);
      vec3 inner = mix(darkInner, lightInner, uLight);
      vec3 outer = mix(darkOuter, lightOuter, uLight);
      vec3 floorCol = mix(darkFloor, lightFloor, uLight);
      vec3 col = mix(inner, outer, smoothstep(0.0, 0.92, r));
      col = mix(floorCol, col, smoothstep(0.0, 0.42, vUv.y));
      // Triangular dither (about +/-1 LSB) so the soft gradient does not step into visible rings in 8-bit output.
      float n1 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float n2 = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 17.0, vec2(0.06711056, 0.00583715))));
      col += (n1 + n2 - 1.0) / 255.0;
      gl_FragColor = vec4(col, 1.0);
    }`;

  const FLOOR_VS = `
    attribute vec3 aPos;
    uniform mat4 uVP;
    varying vec3 vWorld;
    void main() { vWorld = aPos; gl_Position = uVP * vec4(aPos, 1.0); }`;
  const FLOOR_FS = `
    precision highp float;
    varying vec3 vWorld;
    uniform vec2 uCenter;
    uniform float uRadius;
    uniform float uStep;
    uniform float uLight;
    uniform float uUpAxis;
    uniform int uShadowCount;
    uniform vec4 uShadowRect[6];
    uniform float uShadowLift[6];

    vec2 floorProj(vec3 p) {
      if (uUpAxis < 0.5) return p.yz;
      if (uUpAxis < 1.5) return p.zx;
      return p.xy;
    }

    float gridLine(vec2 p, float stepSize, float width) {
      vec2 g = abs(fract(p / stepSize - 0.5) - 0.5) * stepSize;
      float d = min(g.x, g.y);
      return 1.0 - smoothstep(width * 0.45, width * 1.45, d);
    }

    void main() {
      vec2 fp = floorProj(vWorld);
      vec2 rel = fp - uCenter;
      float dist = length(rel) / max(0.001, uRadius * 2.25);
      float fade = exp(-dist * dist * 2.4) * (1.0 - smoothstep(0.85, 1.0, dist));
      float minorW = uStep * 0.022;
      float majorW = uStep * 0.036;
      float gMinor = gridLine(rel, uStep, minorW);
      float gMajor = gridLine(rel, uStep * 5.0, majorW);
      float axisU = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.y));
      float axisV = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.x));
      vec3 colX = vec3(0.88, 0.34, 0.32);
      vec3 colY = vec3(0.28, 0.78, 0.48);
      vec3 colZ = vec3(0.31, 0.66, 1.00);
      vec3 colU = uUpAxis < 0.5 ? colY : (uUpAxis < 1.5 ? colZ : colX);
      vec3 colV = uUpAxis < 0.5 ? colZ : (uUpAxis < 1.5 ? colX : colY);
      vec3 gridCol = mix(vec3(0.75, 0.80, 0.90), vec3(0.18, 0.22, 0.30), uLight);
      float gridAlpha = (gMinor * 0.065 + gMajor * 0.115) * fade;
      vec3 lineCol = gridCol;
      if (axisU > 0.01 && abs(rel.x) < uRadius * 2.0) {
        lineCol = mix(lineCol, colU, axisU * 0.55);
        gridAlpha = max(gridAlpha, axisU * 0.16 * fade);
      }
      if (axisV > 0.01 && abs(rel.y) < uRadius * 2.0) {
        lineCol = mix(lineCol, colV, axisV * 0.55);
        gridAlpha = max(gridAlpha, axisV * 0.16 * fade);
      }
      float shadow = 0.0;
      for (int i = 0; i < 6; i++) {
        if (i >= uShadowCount) break;
        vec2 sc = uShadowRect[i].xy;
        vec2 hs = max(vec2(uRadius * 0.06), uShadowRect[i].zw);
        float lift = uShadowLift[i];
        vec2 q = abs(fp - sc) - hs * 0.78;
        float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
        float spread = uRadius * (0.14 + lift * 0.32);
        float penumbra = 1.0 - smoothstep(-hs.x * 0.2, spread * 1.65, sdf);
        float umbra = 1.0 - smoothstep(-hs.x * 0.15, spread * 0.45, sdf);
        shadow = max(shadow, (penumbra * 0.38 + umbra * 0.52) / (1.0 + lift * 2.2));
      }
      shadow = clamp(shadow, 0.0, 0.80) * mix(0.84, 0.46, uLight);
      vec3 shadowCol = mix(vec3(0.015, 0.018, 0.028), vec3(0.10, 0.13, 0.20), uLight);
      float outAlpha = shadow + gridAlpha * (1.0 - shadow);
      if (outAlpha < 0.003) discard;
      vec3 outCol = (shadowCol * shadow + lineCol * gridAlpha * (1.0 - shadow)) / max(0.0001, outAlpha);
      gl_FragColor = vec4(outCol, outAlpha);
    }`;

  // Per-group explode offsets live in a float texture so 1M-triangle meshes animate without re-uploading vertices.
  const GL_OFFSET_LOOKUP = `
    uniform sampler2D uOffsets;
    uniform vec2 uOffsetShape;
    uniform float uExplodeOn;
    vec3 groupOffset(float group) {
      if (uExplodeOn < 0.5 || group < -0.5) return vec3(0.0);
      float index = floor(group + 0.5);
      vec2 texel = vec2(mod(index, uOffsetShape.x), floor(index / uOffsetShape.x));
      return texture2D(uOffsets, (texel + 0.5) / uOffsetShape).xyz;
    }`;

  const MESH_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aAo;
    attribute float aPart;
    attribute float aGroup;
    attribute vec4 aPaint;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vAo;
    varying float vPart;
    varying float vGroup;
    varying vec4 vPaint;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vec3 world = aPos + groupOffset(aGroup);
      vWorldPos = world;
      vModelPos = aPos;
      vNorm = aNorm;
      vAo = aAo;
      vPart = aPart;
      vGroup = aGroup;
      vPaint = aPaint;
      gl_Position = uVP * vec4(world, 1.0);
    }`;

  const GL_PART_LOOKUP = `
    uniform sampler2D uParts;
    uniform vec2 uPartShape;
    vec4 partInfo(float part) {
      float index = floor(part + 0.5);
      vec2 texel = vec2(mod(index, uPartShape.x), floor(index / uPartShape.x));
      return texture2D(uParts, (texel + 0.5) / uPartShape);
    }`;

  const MESH_FS = `
    precision highp float;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vAo;
    varying float vPart;
    varying float vGroup;
    varying vec4 vPaint;

    uniform vec3 uEye;
    uniform float uLight;
    uniform float uMode;
    uniform float uHasSelection;
    uniform vec3 uUpInfo;
    ${GL_PART_LOOKUP}
    vec3 toDisplay(vec3 v, float upAxis) {
      if (upAxis < 0.5) return vec3(v.y, v.z, v.x);
      if (upAxis < 1.5) return vec3(v.z, v.x, v.y);
      return v;
    }
    float groundAo(vec3 pos, vec3 upInfo) {
      float f = clamp((toDisplay(pos, upInfo.x).z - upInfo.y) / max(1e-4, upInfo.z), 0.0, 1.0);
      return 0.68 + 0.32 * (f * f * (3.0 - 2.0 * f));
    }
    #ifdef SECTION
    uniform vec4 uClip;
    uniform vec4 uHatchU;
    uniform vec4 uHatchV;
    uniform float uCapByGroup;
    // Distinct pastel per shell when one mesh holds the whole assembly.
    vec3 groupTint(float g) {
      float h = fract(floor(g + 0.5) * 0.61803398875 + 0.08);
      vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      return mix(vec3(0.74), k, 0.5);
    }
    #endif

    float D_GGX(float NdotH, float rough) {
      float a = rough * rough;
      float a2 = a * a;
      float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
      return a2 / (3.14159265 * d * d + 0.0001);
    }

    vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

    vec3 studioEnv(vec3 R, float rough, float lightTheme) {
      float up = clamp(R.z * 0.5 + 0.5, 0.0, 1.0);
      vec3 floorCol = mix(vec3(0.08, 0.09, 0.12), vec3(0.55, 0.58, 0.63), lightTheme);
      vec3 midCol = mix(vec3(0.24, 0.27, 0.34), vec3(0.76, 0.79, 0.84), lightTheme);
      vec3 zenithCol = mix(vec3(0.68, 0.72, 0.80), vec3(1.0, 1.0, 1.0), lightTheme);
      vec3 env = mix(floorCol, midCol, smoothstep(0.0, 0.52, up));
      env = mix(env, zenithCol, smoothstep(0.48, 0.96, up));
      float boxTop = smoothstep(0.56 - rough * 0.25, 0.90, R.z) * smoothstep(0.75, 0.1, abs(R.x - 0.18));
      float stripSide = smoothstep(0.45, 0.88, -R.x * 0.65 - R.y * 0.55 + R.z * 0.35);
      env += vec3(0.52, 0.50, 0.47) * boxTop * (1.0 - rough * 0.55);
      env += vec3(0.22, 0.27, 0.35) * stripSide * (1.0 - rough * 0.5);
      return env;
    }

    void main() {
      vec4 pInfo = partInfo(vPart);
      if (pInfo.a > 0.25 && pInfo.a < 0.75) discard;
      vec3 baseSrgb = pInfo.rgb;
      float isSel = step(0.75, pInfo.a);

      #ifdef SECTION
      // Derivatives first, while control flow is still uniform.
      float clipDist = dot(uClip.xyz, vModelPos) - uClip.w;
      float cutWidth = fwidth(clipDist) * 1.6;
      vec3 offW = vWorldPos - vModelPos;
      vec3 eyeM = uEye - offW;
      vec3 rayM = vModelPos - eyeM;
      float denom = dot(uClip.xyz, rayM);
      float tCap = abs(denom) > 1e-12 ? (uClip.w - dot(uClip.xyz, eyeM)) / denom : -1.0;
      vec3 capM = eyeM + rayM * tCap;
      float hatchSign = mod(floor(vGroup + 0.5), 2.0) < 0.5 ? 1.0 : -1.0;
      float hatch = (dot(capM, uHatchU.xyz) + hatchSign * dot(capM, uHatchV.xyz)) / uHatchU.w;
      float hatchW = fwidth(hatch);
      if (clipDist > 0.0) discard;
      if (!gl_FrontFacing && (uMode < 1.5 || uMode > 3.5) && tCap > 0.0 && tCap < 1.0) {
        // Back face seen through the cut = inside of solid material: paint it as a flat hatched cap.
        // It keeps its true depth (drawn in a biased back-face pass), so nearer parts still occlude it.
        vec3 capFill, capInk;
        if (uMode > 3.5) {
          capFill = isSel > 0.5 ? vec3(0.99, 0.91, 0.85) : vec3(0.97, 0.97, 0.965);
          capInk = vec3(0.09, 0.10, 0.13);
        } else {
          vec3 capBase = uMode > 0.5 ? mix(vec3(0.84, 0.82, 0.78), vec3(0.77, 0.75, 0.71), uLight) : (uCapByGroup > 0.5 ? groupTint(vGroup) : baseSrgb);
          if (isSel > 0.5) capBase = mix(capBase, vec3(1.0, 0.43, 0.21), 0.85);
          else if (uHasSelection > 0.5) capBase = mix(vec3(dot(capBase, vec3(0.299, 0.587, 0.114))), capBase, 0.35);
          capFill = mix(capBase, vec3(1.0), 0.12) * mix(0.88, 0.96, uLight);
          capInk = capBase * mix(0.30, 0.40, uLight);
        }
        float dLine = 0.5 - abs(fract(hatch) - 0.5);
        float px = hatchW * 0.5;
        float line = 1.0 - smoothstep(px * 0.55, px * 1.45, dLine);
        gl_FragColor = vec4(mix(capFill, capInk, line * 0.92), 1.0);
        return;
      }
      #endif

      if (uMode > 3.5) {
        vec3 paper = vPaint.a > 0.5 ? vPaint.rgb : (isSel > 0.5 ? vec3(0.99, 0.90, 0.84) : vec3(1.0, 1.0, 1.0));
        #ifdef SECTION
        float cutLine = 1.0 - smoothstep(cutWidth * 0.5, cutWidth, -clipDist);
        paper = mix(paper, vec3(0.08, 0.09, 0.115), cutLine * 0.92);
        #endif
        gl_FragColor = vec4(paper, 1.0);
        return;
      }

      vec3 N = normalize(vNorm);
      if (!gl_FrontFacing) N = -N;
      N = toDisplay(N, uUpInfo.x);
      vec3 V = toDisplay(normalize(uEye - vWorldPos), uUpInfo.x);
      float NdotV = max(dot(N, V), 0.001);
      float fresnel = pow(1.0 - NdotV, 3.2);

      if (uMode > 1.5) {
        vec3 tint = vPaint.a > 0.5 ? vPaint.rgb : (isSel > 0.5 ? vec3(1.0, 0.45, 0.22) : mix(vec3(0.55, 0.76, 0.98), vec3(0.18, 0.36, 0.62), uLight));
        float alpha = (isSel > 0.5 || vPaint.a > 0.5 ? 0.28 : 0.07) + fresnel * (isSel > 0.5 ? 0.65 : 0.44);
        gl_FragColor = vec4(tint * (0.72 + fresnel * 0.95), clamp(alpha, 0.05, 0.86));
        return;
      }

      vec3 claySrgb = mix(vec3(0.84, 0.82, 0.78), vec3(0.77, 0.75, 0.71), uLight);
      vec3 selSrgb = vec3(1.0, 0.43, 0.21);
      vec3 srgb = uMode > 0.5 ? claySrgb : baseSrgb;
      if (vPaint.a > 0.5) srgb = vPaint.rgb;
      if (isSel > 0.5) srgb = mix(srgb, selSrgb, vPaint.a > 0.5 ? 0.45 : 1.0);
      else if (uHasSelection > 0.5 && vPaint.a < 0.5) {
        float lum = dot(srgb, vec3(0.299, 0.587, 0.114));
        srgb = mix(vec3(lum), srgb, 0.35) * mix(0.72, 0.88, uLight);
      }
      vec3 albedo = pow(max(srgb, vec3(0.0)), vec3(2.2));

      float rough = vPaint.a > 0.5 ? 0.38 : (uMode > 0.5 ? 0.58 : (isSel > 0.5 ? 0.28 : 0.31));
      float metal = vPaint.a > 0.5 ? 0.08 : (uMode > 0.5 ? 0.05 : 0.22);
      vec3 F0 = mix(vec3(0.05), albedo, metal);

      vec3 Lkey = normalize(vec3(0.46, -0.56, 0.69));
      vec3 Lfill = normalize(vec3(-0.68, -0.28, 0.42));
      vec3 Lrim = normalize(vec3(-0.28, 0.74, 0.52));

      float wrapKey = clamp((dot(N, Lkey) + 0.22) / 1.22, 0.0, 1.0);
      float wrapFill = clamp((dot(N, Lfill) + 0.30) / 1.30, 0.0, 1.0);
      float wrapRim = clamp((dot(N, Lrim) + 0.18) / 1.18, 0.0, 1.0);
      float bounce = clamp(-N.z * 0.5 + 0.5, 0.0, 1.0);

      vec3 diffuse = albedo * (1.0 - metal * 0.65) * (
        vec3(1.08, 1.02, 0.95) * wrapKey * 0.84 +
        vec3(0.70, 0.82, 1.04) * wrapFill * 0.32 +
        vec3(0.86, 0.90, 1.00) * wrapRim * 0.18 +
        mix(vec3(0.14, 0.15, 0.18), vec3(0.32, 0.34, 0.38), uLight) * bounce * 0.28 +
        vec3(mix(0.14, 0.24, uLight))
      );

      vec3 Hkey = normalize(Lkey + V);
      float specKey = D_GGX(max(dot(N, Hkey), 0.0), rough) * max(dot(N, Lkey), 0.0) * 0.30;
      vec3 Hfill = normalize(Lfill + V);
      float specFill = D_GGX(max(dot(N, Hfill), 0.0), min(0.85, rough + 0.18)) * max(dot(N, Lfill), 0.0) * 0.09;

      vec3 R = reflect(-V, N);
      vec3 env = studioEnv(R, rough, uLight);
      vec3 F = F0 + (1.0 - F0) * fresnel;
      vec3 specular = F * env * (uMode > 0.5 ? 0.30 : 0.78) + (F0 + 0.26) * (vec3(1.04, 1.0, 0.95) * specKey + vec3(0.82, 0.90, 1.0) * specFill);
      vec3 rimCol = isSel > 0.5 ? vec3(1.0, 0.54, 0.24) : mix(vec3(0.62, 0.72, 0.88), vec3(0.95, 0.97, 1.0), uLight);
      vec3 rim = rimCol * fresnel * (isSel > 0.5 ? 0.42 : (uMode > 0.5 ? 0.14 : 0.22));

      vec3 color = (diffuse + specular) * (vAo * groundAo(vModelPos, uUpInfo)) + rim;
      color = aces(color * mix(1.06, 1.02, uLight));
      color = pow(color, vec3(1.0 / 2.2));
      #ifdef SECTION
      // Crisp outline where the outer surface meets the cut plane.
      float cutLine = 1.0 - smoothstep(cutWidth * 0.5, cutWidth, -clipDist);
      color = mix(color, mix(vec3(0.04, 0.05, 0.07), vec3(0.10, 0.12, 0.16), uLight), cutLine * 0.85);
      #endif
      gl_FragColor = vec4(color, 1.0);
    }`;

  const DECAL_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aAo;
    attribute vec3 aCol;
    attribute float aGroup;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vAo;
    varying vec3 vCol;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vec3 world = aPos + groupOffset(aGroup);
      vWorldPos = world;
      vModelPos = aPos;
      vNorm = aNorm;
      vAo = aAo;
      vCol = aCol;
      gl_Position = uVP * vec4(world, 1.0);
    }`;

  const DECAL_FS = `
    precision highp float;
    varying vec3 vWorldPos;
    varying vec3 vNorm;
    varying float vAo;
    varying vec3 vCol;
    varying vec3 vModelPos;
    uniform vec3 uEye;
    uniform float uLight;
    uniform float uSectionOn;
    uniform vec4 uClip;
    uniform vec3 uUpInfo;
    vec3 toDisplay(vec3 v, float upAxis) {
      if (upAxis < 0.5) return vec3(v.y, v.z, v.x);
      if (upAxis < 1.5) return vec3(v.z, v.x, v.y);
      return v;
    }
    float groundAo(vec3 pos, vec3 upInfo) {
      float f = clamp((toDisplay(pos, upInfo.x).z - upInfo.y) / max(1e-4, upInfo.z), 0.0, 1.0);
      return 0.68 + 0.32 * (f * f * (3.0 - 2.0 * f));
    }
    vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
    void main() {
      if (uSectionOn > 0.5 && dot(uClip.xyz, vModelPos) > uClip.w) discard;
      vec3 N = normalize(vNorm);
      if (!gl_FrontFacing) N = -N;
      N = toDisplay(N, uUpInfo.x);
      vec3 V = toDisplay(normalize(uEye - vWorldPos), uUpInfo.x);
      vec3 albedo = pow(max(vCol, vec3(0.0)), vec3(2.2));
      vec3 Lkey = normalize(vec3(0.46, -0.56, 0.69));
      vec3 Lfill = normalize(vec3(-0.68, -0.28, 0.42));
      float wrapKey = clamp((dot(N, Lkey) + 0.25) / 1.25, 0.0, 1.0);
      float wrapFill = clamp((dot(N, Lfill) + 0.35) / 1.35, 0.0, 1.0);
      vec3 H = normalize(Lkey + V);
      float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.16;
      vec3 col = albedo * (vec3(1.08, 1.02, 0.96) * wrapKey * 0.88 + vec3(0.75, 0.85, 1.02) * wrapFill * 0.34 + vec3(mix(0.22, 0.34, uLight))) * (vAo * groundAo(vModelPos, uUpInfo)) + vec3(spec);
      col = pow(aces(col * 1.04), vec3(1.0 / 2.2));
      gl_FragColor = vec4(col, 1.0);
    }`;

  const EDGE_VS = `
    attribute vec3 aPos;
    attribute float aPart;
    attribute float aGroup;
    uniform mat4 uVP;
    uniform float uEdgeBias;
    varying float vPart;
    varying vec3 vModelPos;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vPart = aPart;
      vModelPos = aPos;
      gl_Position = uVP * vec4(aPos + groupOffset(aGroup), 1.0);
      gl_Position.z -= uEdgeBias * gl_Position.w;
    }`;
  const EDGE_FS = `
    precision highp float;
    varying float vPart;
    varying vec3 vModelPos;
    uniform float uLight;
    uniform float uMode;
    uniform float uHasSelection;
    uniform float uSectionOn;
    uniform vec4 uClip;
    ${GL_PART_LOOKUP}
    void main() {
      if (uSectionOn > 0.5 && dot(uClip.xyz, vModelPos) > uClip.w) discard;
      vec4 pInfo = partInfo(vPart);
      if (pInfo.a > 0.25 && pInfo.a < 0.75) discard;
      vec3 pCol = pInfo.rgb;
      float isSel = step(0.75, pInfo.a);
      if (isSel > 0.5) { gl_FragColor = vec4(uMode > 3.5 ? vec3(0.92, 0.36, 0.14) : vec3(1.0, 0.58, 0.34), 0.95); return; }
      if (uMode > 3.5) { gl_FragColor = vec4(0.08, 0.09, 0.115, uHasSelection > 0.5 ? 0.34 : 0.88); return; }
      if (uMode > 2.5) { gl_FragColor = vec4(mix(pCol * 1.08, pCol * 0.48, uLight), uHasSelection > 0.5 ? 0.26 : 0.88); return; }
      if (uMode > 1.5) { gl_FragColor = vec4(mix(vec3(0.62, 0.82, 1.0), vec3(0.18, 0.34, 0.56), uLight), uHasSelection > 0.5 ? 0.22 : 0.58); return; }
      vec3 ink = mix(vec3(0.05, 0.06, 0.09), vec3(0.10, 0.12, 0.18), uLight);
      gl_FragColor = vec4(ink, uHasSelection > 0.5 ? 0.20 : mix(0.42, 0.32, uLight));
    }`;

  // Technical Hairline (IKEA manual) G-buffer + screen-space silhouette/crease ink shaders
  const HAIR_GBUF_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aPart;
    attribute float aGroup;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vPart;
    varying float vGroup;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vec3 world = aPos + groupOffset(aGroup);
      vWorldPos = world;
      vModelPos = aPos;
      vNorm = aNorm;
      vPart = aPart;
      vGroup = aGroup;
      gl_Position = uVP * vec4(world, 1.0);
    }`;
  const HAIR_GBUF_FS = `
    precision highp float;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vPart;
    varying float vGroup;
    uniform vec3 uCamRight;
    uniform vec3 uCamUp;
    uniform vec3 uCamFwd;
    uniform vec3 uCamTarget;
    uniform float uRadius;
    uniform float uCapByGroup;
    uniform float uSectionOn;
    uniform vec4 uClip;
    uniform vec3 uEye;
    ${GL_PART_LOOKUP}
    void main() {
      vec4 pInfo = partInfo(vPart);
      if (pInfo.a > 0.25 && pInfo.a < 0.75) discard;
      if (uSectionOn > 0.5 && dot(uClip.xyz, vModelPos) > uClip.w) discard;
      vec3 N = normalize(vNorm);
      vec3 pW = vWorldPos;
      if (!gl_FrontFacing) {
        if (uSectionOn > 0.5) {
          vec3 offW = vWorldPos - vModelPos;
          vec3 eyeM = uEye - offW;
          vec3 rayM = vModelPos - eyeM;
          float denom = dot(uClip.xyz, rayM);
          float tCap = abs(denom) > 1e-12 ? (uClip.w - dot(uClip.xyz, eyeM)) / denom : -1.0;
          if (tCap <= 0.0 || tCap >= 1.0) discard;
          pW = eyeM + rayM * tCap + offW;
          N = uClip.xyz;
        } else {
          N = -N;
        }
      }
      vec3 Nv = normalize(vec3(dot(N, uCamRight), dot(N, uCamUp), dot(N, -uCamFwd)));
      float d = clamp(dot(pW - uCamTarget, -uCamFwd) / max(1e-4, uRadius * 2.8) * 0.5 + 0.5, 0.02, 0.98);
      float idVal = uCapByGroup > 0.5 ? vGroup : vPart;
      float idHash = 0.2 + 0.8 * fract((floor(idVal + 0.5) + 1.0) * 0.61803398875);
      gl_FragColor = vec4(Nv.x * 0.5 + 0.5, Nv.y * 0.5 + 0.5, d, idHash);
    }`;
  const HAIR_EDGE_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uHairTex;
    uniform vec2 uTexel;
    vec3 decN(vec2 rg) {
      vec2 xy = rg * 2.0 - 1.0;
      return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    }
    void main() {
      vec4 c = texture2D(uHairTex, vUv);
      if (c.a < 0.05) discard;
      vec4 l = texture2D(uHairTex, vUv - vec2(uTexel.x, 0.0));
      vec4 r = texture2D(uHairTex, vUv + vec2(uTexel.x, 0.0));
      vec4 u = texture2D(uHairTex, vUv + vec2(0.0, uTexel.y));
      vec4 d = texture2D(uHairTex, vUv - vec2(0.0, uTexel.y));
      float sil = (l.a < 0.05 || r.a < 0.05 || u.a < 0.05 || d.a < 0.05) ? 1.0 : 0.0;
      float dJump = max(
        max(l.a > 0.05 ? c.b - l.b : 0.0, r.a > 0.05 ? c.b - r.b : 0.0),
        max(u.a > 0.05 ? c.b - u.b : 0.0, d.a > 0.05 ? c.b - d.b : 0.0)
      );
      float dLap = (l.a > 0.05 && r.a > 0.05 ? abs(l.b + r.b - 2.0 * c.b) : 0.0)
                 + (u.a > 0.05 && d.a > 0.05 ? abs(u.b + d.b - 2.0 * c.b) : 0.0);
      float depthEdge = dJump > 0.014 ? smoothstep(0.022, 0.058, dLap) : 0.0;
      vec3 nc = decN(c.rg);
      float nDiff = max(r.a > 0.05 ? length(nc - decN(r.rg)) : 0.0, d.a > 0.05 ? length(nc - decN(d.rg)) : 0.0);
      float normEdge = smoothstep(0.32, 0.58, nDiff);
      float idDiff = max(r.a > 0.05 && abs(c.b - r.b) > 0.006 ? abs(c.a - r.a) : 0.0, d.a > 0.05 && abs(c.b - d.b) > 0.006 ? abs(c.a - d.a) : 0.0);
      float idEdge = step(0.025, idDiff);
      float alpha = max(max(sil * 0.94, depthEdge * 0.90), max(normEdge * 0.80, idEdge * 0.65));
      if (alpha < 0.01) discard;
      gl_FragColor = vec4(0.08, 0.09, 0.115, alpha);
    }`;

  // Section shaders need fwidth: core in GLSL ES 3.00 (WebGL2), an extension on WebGL1.
  function sectionShaderSources(gl, isGl2) {
    if (isGl2) {
      const vs = `#version 300 es\n${MESH_VS.replace(/\battribute\b/g, 'in').replace(/\bvarying\b/g, 'out').replace(/\btexture2D\(/g, 'texture(')}`;
      const fs = `#version 300 es\n#define SECTION 1\nout highp vec4 fragColor;\n${MESH_FS.replace(/\bvarying\b/g, 'in').replace(/\btexture2D\(/g, 'texture(').replace(/\bgl_FragColor\b/g, 'fragColor')}`;
      return { vs, fs };
    }
    if (!gl.getExtension('OES_standard_derivatives')) return null;
    return { vs: MESH_VS, fs: `#extension GL_OES_standard_derivatives : enable\n#define SECTION 1\n${MESH_FS}` };
  }

  function compileProgram(gl, vsSrc, fsSrc) {
    const mk = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error(`Shader error: ${log}`);
      }
      return sh;
    };
    const vs = mk(gl.VERTEX_SHADER, vsSrc);
    const fs = mk(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Link error: ${log}`);
    }
    return prog;
  }

  // ---------- WebGPU (Dawn / Vulkan) 4x MSAA Studio Renderer ----------
  const WGSL_BG = `
    struct BgU { light: f32, _p0: f32, _p1: f32, _p2: f32 };
    @group(0) @binding(0) var<uniform> u: BgU;
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
    @vertex fn vs(@builtin(vertex_index) vid: u32) -> VOut {
      var p = array<vec2<f32>, 4>(vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, 1.0));
      var o: VOut;
      o.pos = vec4<f32>(p[vid], 0.9999, 1.0);
      o.uv = p[vid] * 0.5 + 0.5;
      return o;
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      if (u.light > 1.5) { return vec4<f32>(0.992, 0.992, 0.988, 1.0); }
      var d = i.uv - vec2<f32>(0.5, 0.54);
      d.x *= 1.15;
      let r = length(d);
      let inner = mix(vec3<f32>(0.145, 0.160, 0.200), vec3<f32>(0.972, 0.976, 0.986), u.light);
      let outer = mix(vec3<f32>(0.062, 0.070, 0.094), vec3<f32>(0.875, 0.892, 0.922), u.light);
      let floorCol = mix(vec3<f32>(0.088, 0.098, 0.124), vec3<f32>(0.915, 0.926, 0.946), u.light);
      var col = mix(inner, outer, smoothstep(0.0, 0.92, r));
      col = mix(floorCol, col, smoothstep(0.0, 0.42, i.uv.y));
      // Triangular dither (about +/-1 LSB) so the soft gradient does not step into visible rings in 8-bit output.
      let n1 = fract(52.9829189 * fract(dot(i.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
      let n2 = fract(52.9829189 * fract(dot(i.pos.xy + vec2<f32>(17.0), vec2<f32>(0.06711056, 0.00583715))));
      col = col + vec3<f32>((n1 + n2 - 1.0) / 255.0);
      return vec4<f32>(col, 1.0);
    }`;

  const WGSL_FLOOR = `
    struct FloorU {
      vp: mat4x4<f32>,
      p0: vec4<f32>,
      p1: vec4<f32>,
      shadowRect: array<vec4<f32>, 6>,
      shadowLift: array<vec4<f32>, 2>,
    };
    @group(0) @binding(0) var<uniform> u: FloorU;
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) world: vec3<f32> };
    @vertex fn vs(@location(0) aPos: vec3<f32>) -> VOut {
      var o: VOut;
      o.world = aPos;
      var clip = u.vp * vec4<f32>(aPos, 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5;
      o.pos = clip;
      return o;
    }
    fn floorProj(p: vec3<f32>, upAxis: f32) -> vec2<f32> {
      if (upAxis < 0.5) { return p.yz; }
      if (upAxis < 1.5) { return p.zx; }
      return p.xy;
    }
    fn gridLine(p: vec2<f32>, stepSize: f32, width: f32) -> f32 {
      let g = abs(fract(p / stepSize - 0.5) - 0.5) * stepSize;
      return 1.0 - smoothstep(width * 0.45, width * 1.45, min(g.x, g.y));
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      let uCenter = u.p0.xy;
      let uRadius = u.p0.z;
      let uStep = u.p0.w;
      let uLight = u.p1.x;
      let uShadowCount = i32(u.p1.y + 0.5);
      let uUpAxis = u.p1.z;
      let fp = floorProj(i.world, uUpAxis);
      let rel = fp - uCenter;
      let dist = length(rel) / max(0.001, uRadius * 2.25);
      let fade = exp(-dist * dist * 2.4) * (1.0 - smoothstep(0.85, 1.0, dist));
      let minorW = uStep * 0.022;
      let majorW = uStep * 0.036;
      let gMinor = gridLine(rel, uStep, minorW);
      let gMajor = gridLine(rel, uStep * 5.0, majorW);
      let axisU = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.y));
      let axisV = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.x));
      let colX = vec3<f32>(0.88, 0.34, 0.32);
      let colY = vec3<f32>(0.28, 0.78, 0.48);
      let colZ = vec3<f32>(0.31, 0.66, 1.00);
      let colU = select(select(colX, colZ, uUpAxis < 1.5), colY, uUpAxis < 0.5);
      let colV = select(select(colY, colX, uUpAxis < 1.5), colZ, uUpAxis < 0.5);
      let gridCol = mix(vec3<f32>(0.75, 0.80, 0.90), vec3<f32>(0.18, 0.22, 0.30), uLight);
      var gridAlpha = (gMinor * 0.065 + gMajor * 0.115) * fade;
      var lineCol = gridCol;
      if (axisU > 0.01 && abs(rel.x) < uRadius * 2.0) {
        lineCol = mix(lineCol, colU, axisU * 0.55);
        gridAlpha = max(gridAlpha, axisU * 0.16 * fade);
      }
      if (axisV > 0.01 && abs(rel.y) < uRadius * 2.0) {
        lineCol = mix(lineCol, colV, axisV * 0.55);
        gridAlpha = max(gridAlpha, axisV * 0.16 * fade);
      }
      var shadow = 0.0;
      for (var k: i32 = 0; k < 6; k = k + 1) {
        if (k >= uShadowCount) { break; }
        let sc = u.shadowRect[k].xy;
        let hs = max(vec2<f32>(uRadius * 0.06), u.shadowRect[k].zw);
        let lift = select(u.shadowLift[1][k - 4], u.shadowLift[0][k], k < 4);
        let q = abs(fp - sc) - hs * 0.78;
        let sdf = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0);
        let spread = uRadius * (0.14 + lift * 0.32);
        let penumbra = 1.0 - smoothstep(-hs.x * 0.2, spread * 1.65, sdf);
        let umbra = 1.0 - smoothstep(-hs.x * 0.15, spread * 0.45, sdf);
        shadow = max(shadow, (penumbra * 0.38 + umbra * 0.52) / (1.0 + lift * 2.2));
      }
      shadow = clamp(shadow, 0.0, 0.80) * mix(0.84, 0.46, uLight);
      let shadowCol = mix(vec3<f32>(0.015, 0.018, 0.028), vec3<f32>(0.10, 0.13, 0.20), uLight);
      let outAlpha = shadow + gridAlpha * (1.0 - shadow);
      if (outAlpha < 0.003) { discard; }
      let outCol = (shadowCol * shadow + lineCol * gridAlpha * (1.0 - shadow)) / max(0.0001, outAlpha);
      return vec4<f32>(outCol, outAlpha);
    }`;

  const WGSL_MESH_U = `
    struct MeshU {
      vp: mat4x4<f32>,
      eyeLight: vec4<f32>,
      modeSel: vec4<f32>,
      clip: vec4<f32>,
      hatchU: vec4<f32>,
      hatchV: vec4<f32>,
      misc: vec4<f32>,
    };
    @group(0) @binding(0) var<uniform> u: MeshU;
    @group(0) @binding(2) var<storage, read> offsets: array<vec4<f32>>;
    fn groupOffset(group: f32) -> vec3<f32> {
      let o = offsets[u32(max(group, 0.0) + 0.5)].xyz;
      return select(vec3<f32>(0.0), o, u.modeSel.w > 0.5 && group > -0.5);
    }
    fn toDisplay(v: vec3<f32>, upAxis: f32) -> vec3<f32> {
      if (upAxis < 0.5) { return vec3<f32>(v.y, v.z, v.x); }
      if (upAxis < 1.5) { return vec3<f32>(v.z, v.x, v.y); }
      return v;
    }
    fn groundAo(pos: vec3<f32>, upInfo: vec3<f32>) -> f32 {
      let f = clamp((toDisplay(pos, upInfo.x).z - upInfo.y) / max(1e-4, upInfo.z), 0.0, 1.0);
      return 0.68 + 0.32 * (f * f * (3.0 - 2.0 * f));
    }`;

  const WGSL_MESH = `
    ${WGSL_MESH_U}
    @group(0) @binding(1) var<storage, read> parts: array<vec4<f32>>;
    struct VOut {
      @builtin(position) pos: vec4<f32>,
      @location(0) worldPos: vec3<f32>,
      @location(1) norm: vec3<f32>,
      @location(2) ao: f32,
      @location(3) part: f32,
      @location(4) paint: vec4<f32>,
      @location(5) modelPos: vec3<f32>,
      @location(6) group: f32,
    };
    @vertex fn vs(
      @location(0) aPos: vec3<f32>,
      @location(1) aNorm: vec3<f32>,
      @location(2) aAo: f32,
      @location(3) aPart: f32,
      @location(4) aPaint: vec4<f32>,
      @location(5) aGroup: f32,
    ) -> VOut {
      var o: VOut;
      let pInfo = parts[u32(aPart + 0.5)];
      if (pInfo.a > 0.25 && pInfo.a < 0.75) {
        o.pos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
        return o;
      }
      let world = aPos + groupOffset(aGroup);
      o.worldPos = world;
      o.modelPos = aPos;
      o.group = aGroup;
      o.norm = aNorm;
      o.ao = aAo;
      o.part = aPart;
      o.paint = aPaint;
      var clip = u.vp * vec4<f32>(world, 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5;
      o.pos = clip;
      return o;
    }
    fn D_GGX(NdotH: f32, rough: f32) -> f32 {
      let a = rough * rough;
      let a2 = a * a;
      let d = NdotH * NdotH * (a2 - 1.0) + 1.0;
      return a2 / (3.14159265 * d * d + 0.0001);
    }
    fn aces(x: vec3<f32>) -> vec3<f32> {
      return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
    }
    fn studioEnv(R: vec3<f32>, rough: f32, lightTheme: f32) -> vec3<f32> {
      let up = clamp(R.z * 0.5 + 0.5, 0.0, 1.0);
      let floorCol = mix(vec3<f32>(0.08, 0.09, 0.12), vec3<f32>(0.55, 0.58, 0.63), lightTheme);
      let midCol = mix(vec3<f32>(0.24, 0.27, 0.34), vec3<f32>(0.76, 0.79, 0.84), lightTheme);
      let zenithCol = mix(vec3<f32>(0.68, 0.72, 0.80), vec3<f32>(1.0, 1.0, 1.0), lightTheme);
      var env = mix(floorCol, midCol, smoothstep(0.0, 0.52, up));
      env = mix(env, zenithCol, smoothstep(0.48, 0.96, up));
      let boxTop = smoothstep(0.56 - rough * 0.25, 0.90, R.z) * smoothstep(0.75, 0.1, abs(R.x - 0.18));
      let stripSide = smoothstep(0.45, 0.88, -R.x * 0.65 - R.y * 0.55 + R.z * 0.35);
      env += vec3<f32>(0.52, 0.50, 0.47) * boxTop * (1.0 - rough * 0.55);
      env += vec3<f32>(0.22, 0.27, 0.35) * stripSide * (1.0 - rough * 0.5);
      return env;
    }
    fn shade(i: VOut, frontFacing: bool) -> vec4<f32> {
      let pInfo = parts[u32(i.part + 0.5)];
      let baseSrgb = pInfo.rgb;
      let isSel = select(0.0, 1.0, pInfo.a > 0.75);
      let uEye = u.eyeLight.xyz;
      let uLight = u.eyeLight.w;
      let uMode = u.modeSel.x;
      let uHasSelection = u.modeSel.y;
      if (uMode > 3.5) {
        let paper = select(select(vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(0.99, 0.90, 0.84), isSel > 0.5), i.paint.rgb, i.paint.a > 0.5);
        return vec4<f32>(paper, 1.0);
      }
      var N = normalize(i.norm);
      if (!frontFacing) { N = -N; }
      N = toDisplay(N, u.misc.y);
      let V = toDisplay(normalize(uEye - i.worldPos), u.misc.y);
      let NdotV = max(dot(N, V), 0.001);
      let fresnel = pow(1.0 - NdotV, 3.2);
      if (uMode > 1.5) {
        let tint = select(select(mix(vec3<f32>(0.55, 0.76, 0.98), vec3<f32>(0.18, 0.36, 0.62), uLight), vec3<f32>(1.0, 0.45, 0.22), isSel > 0.5), i.paint.rgb, i.paint.a > 0.5);
        let alpha = select(0.07, 0.28, isSel > 0.5 || i.paint.a > 0.5) + fresnel * select(0.44, 0.65, isSel > 0.5);
        return vec4<f32>(tint * (0.72 + fresnel * 0.95), clamp(alpha, 0.05, 0.86));
      }
      let claySrgb = mix(vec3<f32>(0.84, 0.82, 0.78), vec3<f32>(0.77, 0.75, 0.71), uLight);
      let selSrgb = vec3<f32>(1.0, 0.43, 0.21);
      var srgb = select(baseSrgb, claySrgb, uMode > 0.5);
      if (i.paint.a > 0.5) { srgb = i.paint.rgb; }
      if (isSel > 0.5) { srgb = mix(srgb, selSrgb, select(1.0, 0.45, i.paint.a > 0.5)); }
      else if (uHasSelection > 0.5 && i.paint.a < 0.5) {
        let lum = dot(srgb, vec3<f32>(0.299, 0.587, 0.114));
        srgb = mix(vec3<f32>(lum), srgb, 0.35) * mix(0.72, 0.88, uLight);
      }
      let albedo = pow(max(srgb, vec3<f32>(0.0)), vec3<f32>(2.2));
      let rough = select(select(select(0.31, 0.28, isSel > 0.5), 0.58, uMode > 0.5), 0.38, i.paint.a > 0.5);
      let metal = select(select(0.22, 0.05, uMode > 0.5), 0.08, i.paint.a > 0.5);
      let F0 = mix(vec3<f32>(0.05), albedo, metal);
      let Lkey = normalize(vec3<f32>(0.46, -0.56, 0.69));
      let Lfill = normalize(vec3<f32>(-0.68, -0.28, 0.42));
      let Lrim = normalize(vec3<f32>(-0.28, 0.74, 0.52));
      let wrapKey = clamp((dot(N, Lkey) + 0.22) / 1.22, 0.0, 1.0);
      let wrapFill = clamp((dot(N, Lfill) + 0.30) / 1.30, 0.0, 1.0);
      let wrapRim = clamp((dot(N, Lrim) + 0.18) / 1.18, 0.0, 1.0);
      let bounce = clamp(-N.z * 0.5 + 0.5, 0.0, 1.0);
      let diffuse = albedo * (1.0 - metal * 0.65) * (
        vec3<f32>(1.08, 1.02, 0.95) * wrapKey * 0.84 +
        vec3<f32>(0.70, 0.82, 1.04) * wrapFill * 0.32 +
        vec3<f32>(0.86, 0.90, 1.00) * wrapRim * 0.18 +
        mix(vec3<f32>(0.14, 0.15, 0.18), vec3<f32>(0.32, 0.34, 0.38), uLight) * bounce * 0.28 +
        vec3<f32>(mix(0.14, 0.24, uLight))
      );
      let Hkey = normalize(Lkey + V);
      let specKey = D_GGX(max(dot(N, Hkey), 0.0), rough) * max(dot(N, Lkey), 0.0) * 0.30;
      let Hfill = normalize(Lfill + V);
      let specFill = D_GGX(max(dot(N, Hfill), 0.0), min(0.85, rough + 0.18)) * max(dot(N, Lfill), 0.0) * 0.09;
      let R = reflect(-V, N);
      let env = studioEnv(R, rough, uLight);
      let F = F0 + (1.0 - F0) * fresnel;
      let specular = F * env * select(0.78, 0.30, uMode > 0.5) + (F0 + 0.26) * (vec3<f32>(1.04, 1.0, 0.95) * specKey + vec3<f32>(0.82, 0.90, 1.0) * specFill);
      let rimCol = select(mix(vec3<f32>(0.62, 0.72, 0.88), vec3<f32>(0.95, 0.97, 1.0), uLight), vec3<f32>(1.0, 0.54, 0.24), isSel > 0.5);
      let rim = rimCol * fresnel * select(select(0.22, 0.14, uMode > 0.5), 0.42, isSel > 0.5);
      var color = (diffuse + specular) * (i.ao * groundAo(i.modelPos, u.misc.yzw)) + rim;
      color = pow(aces(color * mix(1.06, 1.02, uLight)), vec3<f32>(1.0 / 2.2));
      return vec4<f32>(color, 1.0);
    }
    @fragment fn fs(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      return shade(i, frontFacing);
    }
    fn groupTint(g: f32) -> vec3<f32> {
      let h = fract(floor(g + 0.5) * 0.61803398875 + 0.08);
      let k = clamp(abs((h * 6.0 + vec3<f32>(0.0, 4.0, 2.0)) % vec3<f32>(6.0) - 3.0) - 1.0, vec3<f32>(0.0), vec3<f32>(1.0));
      return mix(vec3<f32>(0.74), k, 0.5);
    }
    @fragment fn fs_section(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      let clipDist = dot(u.clip.xyz, i.modelPos) - u.clip.w;
      let cutWidth = fwidth(clipDist) * 1.6;
      let offW = i.worldPos - i.modelPos;
      let eyeM = u.eyeLight.xyz - offW;
      let rayM = i.modelPos - eyeM;
      let denom = dot(u.clip.xyz, rayM);
      let tCap = select(-1.0, (u.clip.w - dot(u.clip.xyz, eyeM)) / denom, abs(denom) > 1e-12);
      let capM = eyeM + rayM * tCap;
      let hatchSign = select(-1.0, 1.0, (u32(max(i.group, 0.0) + 0.5) % 2u) == 0u);
      let hatch = (dot(capM, u.hatchU.xyz) + hatchSign * dot(capM, u.hatchV.xyz)) / u.hatchU.w;
      let hatchW = fwidth(hatch);
      if (clipDist > 0.0) { discard; }
      let uMode = u.modeSel.x;
      let uLight = u.eyeLight.w;
      if (!frontFacing && (uMode < 1.5 || uMode > 3.5) && tCap > 0.0 && tCap < 1.0) {
        let pInfo = parts[u32(i.part + 0.5)];
        var capFill: vec3<f32>;
        var capInk: vec3<f32>;
        if (uMode > 3.5) {
          capFill = select(vec3<f32>(0.97, 0.97, 0.965), vec3<f32>(0.99, 0.91, 0.85), pInfo.a > 0.75);
          capInk = vec3<f32>(0.09, 0.10, 0.13);
        } else {
          var capBase = select(select(pInfo.rgb, groupTint(i.group), u.misc.x > 0.5), mix(vec3<f32>(0.84, 0.82, 0.78), vec3<f32>(0.77, 0.75, 0.71), uLight), uMode > 0.5);
          if (pInfo.a > 0.75) { capBase = mix(capBase, vec3<f32>(1.0, 0.43, 0.21), 0.85); }
          else if (u.modeSel.y > 0.5) { capBase = mix(vec3<f32>(dot(capBase, vec3<f32>(0.299, 0.587, 0.114))), capBase, 0.35); }
          capFill = mix(capBase, vec3<f32>(1.0), 0.12) * mix(0.88, 0.96, uLight);
          capInk = capBase * mix(0.30, 0.40, uLight);
        }
        let dLine = 0.5 - abs(fract(hatch) - 0.5);
        let px = hatchW * 0.5;
        let line = 1.0 - smoothstep(px * 0.55, px * 1.45, dLine);
        return vec4<f32>(mix(capFill, capInk, line * 0.92), 1.0);
      }
      var col = shade(i, frontFacing);
      if (uMode < 1.5 || uMode > 3.5) {
        let cutLine = 1.0 - smoothstep(cutWidth * 0.5, cutWidth, -clipDist);
        let ink = select(mix(vec3<f32>(0.04, 0.05, 0.07), vec3<f32>(0.10, 0.12, 0.16), uLight), vec3<f32>(0.08, 0.09, 0.115), uMode > 3.5);
        col = vec4<f32>(mix(col.rgb, ink, cutLine * select(0.85, 0.92, uMode > 3.5)), col.a);
      }
      return col;
    }`;

  const WGSL_DECAL = `
    ${WGSL_MESH_U}
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) worldPos: vec3<f32>, @location(1) norm: vec3<f32>, @location(2) ao: f32, @location(3) col: vec3<f32>, @location(4) modelPos: vec3<f32> };
    @vertex fn vs(@location(0) aPos: vec3<f32>, @location(1) aNorm: vec3<f32>, @location(2) aAo: f32, @location(3) aCol: vec3<f32>, @location(4) aGroup: f32) -> VOut {
      var o: VOut;
      let world = aPos + groupOffset(aGroup);
      o.worldPos = world; o.modelPos = aPos; o.norm = aNorm; o.ao = aAo; o.col = aCol;
      var clip = u.vp * vec4<f32>(world, 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5;
      o.pos = clip;
      return o;
    }
    fn aces(x: vec3<f32>) -> vec3<f32> { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0)); }
    @fragment fn fs(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      if (u.modeSel.z > 0.5 && dot(u.clip.xyz, i.modelPos) > u.clip.w) { discard; }
      var N = normalize(i.norm);
      if (!frontFacing) { N = -N; }
      N = toDisplay(N, u.misc.y);
      let V = toDisplay(normalize(u.eyeLight.xyz - i.worldPos), u.misc.y);
      let uLight = u.eyeLight.w;
      let albedo = pow(max(i.col, vec3<f32>(0.0)), vec3<f32>(2.2));
      let Lkey = normalize(vec3<f32>(0.46, -0.56, 0.69));
      let Lfill = normalize(vec3<f32>(-0.68, -0.28, 0.42));
      let wrapKey = clamp((dot(N, Lkey) + 0.25) / 1.25, 0.0, 1.0);
      let wrapFill = clamp((dot(N, Lfill) + 0.35) / 1.35, 0.0, 1.0);
      let H = normalize(Lkey + V);
      let spec = pow(max(dot(N, H), 0.0), 28.0) * 0.16;
      var col = albedo * (vec3<f32>(1.08, 1.02, 0.96) * wrapKey * 0.88 + vec3<f32>(0.75, 0.85, 1.02) * wrapFill * 0.34 + vec3<f32>(mix(0.22, 0.34, uLight))) * (i.ao * groundAo(i.modelPos, u.misc.yzw)) + vec3<f32>(spec);
      col = pow(aces(col * 1.04), vec3<f32>(1.0 / 2.2));
      return vec4<f32>(col, 1.0);
    }`;

  const WGSL_EDGE = `
    ${WGSL_MESH_U}
    @group(0) @binding(1) var<storage, read> parts: array<vec4<f32>>;
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) part: f32, @location(1) modelPos: vec3<f32> };
    @vertex fn vs(@location(0) aPos: vec3<f32>, @location(1) aPart: f32, @location(2) aGroup: f32) -> VOut {
      var o: VOut;
      o.part = aPart;
      o.modelPos = aPos;
      let pInfo = parts[u32(aPart + 0.5)];
      if (pInfo.a > 0.25 && pInfo.a < 0.75) {
        o.pos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
        return o;
      }
      var clip = u.vp * vec4<f32>(aPos + groupOffset(aGroup), 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5 - u.hatchV.w * clip.w;
      o.pos = clip;
      return o;
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      if (u.modeSel.z > 0.5 && dot(u.clip.xyz, i.modelPos) > u.clip.w) { discard; }
      let pInfo = parts[u32(i.part + 0.5)];
      let pCol = pInfo.rgb;
      let isSel = select(0.0, 1.0, pInfo.a > 0.75);
      let uLight = u.eyeLight.w;
      let uMode = u.modeSel.x;
      let uHasSelection = u.modeSel.y;
      if (isSel > 0.5) { return vec4<f32>(select(vec3<f32>(1.0, 0.58, 0.34), vec3<f32>(0.92, 0.36, 0.14), uMode > 3.5), 0.95); }
      if (uMode > 3.5) { return vec4<f32>(0.08, 0.09, 0.115, select(0.88, 0.34, uHasSelection > 0.5)); }
      if (uMode > 2.5) { return vec4<f32>(mix(pCol * 1.08, pCol * 0.48, uLight), select(0.88, 0.26, uHasSelection > 0.5)); }
      if (uMode > 1.5) { return vec4<f32>(mix(vec3<f32>(0.62, 0.82, 1.0), vec3<f32>(0.18, 0.34, 0.56), uLight), select(0.58, 0.22, uHasSelection > 0.5)); }
      let ink = mix(vec3<f32>(0.05, 0.06, 0.09), vec3<f32>(0.10, 0.12, 0.18), uLight);
      return vec4<f32>(ink, select(mix(0.42, 0.32, uLight), 0.20, uHasSelection > 0.5));
    }`;

  const WGSL_HAIR_GBUF = `
    struct HairU {
      vp: mat4x4<f32>,
      camRight: vec4<f32>,
      camUp: vec4<f32>,
      camFwd: vec4<f32>,
      camTargetRad: vec4<f32>,
      eyeFlags: vec4<f32>,
      clip: vec4<f32>,
    };
    @group(0) @binding(0) var<uniform> u: HairU;
    @group(0) @binding(1) var<storage, read> offsets: array<vec4<f32>>;
    @group(0) @binding(2) var<storage, read> parts: array<vec4<f32>>;
    struct VOut {
      @builtin(position) pos: vec4<f32>,
      @location(0) worldPos: vec3<f32>,
      @location(1) modelPos: vec3<f32>,
      @location(2) norm: vec3<f32>,
      @location(3) part: f32,
      @location(4) group: f32,
    };
    @vertex fn vs(
      @location(0) aPos: vec3<f32>,
      @location(1) aNorm: vec3<f32>,
      @location(2) aPart: f32,
      @location(3) aGroup: f32,
    ) -> VOut {
      var o: VOut;
      let pInfo = parts[u32(aPart + 0.5)];
      if (pInfo.a > 0.25 && pInfo.a < 0.75) {
        o.pos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
        return o;
      }
      let off = select(vec3<f32>(0.0), offsets[u32(max(aGroup, 0.0) + 0.5)].xyz, u.camFwd.w > 0.5 && aGroup > -0.5);
      let world = aPos + off;
      o.worldPos = world; o.modelPos = aPos; o.norm = aNorm; o.part = aPart; o.group = aGroup;
      var clipPos = u.vp * vec4<f32>(world, 1.0);
      clipPos.z = clipPos.z * 0.5 + clipPos.w * 0.5;
      o.pos = clipPos;
      return o;
    }
    @fragment fn fs(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      let sectionOn = u.eyeFlags.w > 0.5;
      if (sectionOn && dot(u.clip.xyz, i.modelPos) > u.clip.w) { discard; }
      var N = normalize(i.norm);
      var pW = i.worldPos;
      if (!frontFacing) {
        if (sectionOn) {
          let offW = i.worldPos - i.modelPos;
          let eyeM = u.eyeFlags.xyz - offW;
          let rayM = i.modelPos - eyeM;
          let denom = dot(u.clip.xyz, rayM);
          let tCap = select(-1.0, (u.clip.w - dot(u.clip.xyz, eyeM)) / denom, abs(denom) > 1e-12);
          if (tCap <= 0.0 || tCap >= 1.0) { discard; }
          pW = eyeM + rayM * tCap + offW;
          N = u.clip.xyz;
        } else {
          N = -N;
        }
      }
      let Nv = normalize(vec3<f32>(dot(N, u.camRight.xyz), dot(N, u.camUp.xyz), dot(N, -u.camFwd.xyz)));
      let d = clamp(dot(pW - u.camTargetRad.xyz, -u.camFwd.xyz) / max(1e-4, u.camTargetRad.w * 2.8) * 0.5 + 0.5, 0.02, 0.98);
      let idVal = select(i.part, i.group, u.camRight.w > 0.5);
      let idHash = 0.2 + 0.8 * fract((floor(idVal + 0.5) + 1.0) * 0.61803398875);
      return vec4<f32>(Nv.x * 0.5 + 0.5, Nv.y * 0.5 + 0.5, d, idHash);
    }`;

  const WGSL_HAIR_EDGE = `
    struct EdgeU { stepPx: f32, _p0: f32, _p1: f32, _p2: f32 };
    @group(0) @binding(0) var<uniform> u: EdgeU;
    @group(0) @binding(1) var hairTex: texture_2d<f32>;
    struct VOut { @builtin(position) pos: vec4<f32> };
    @vertex fn vs(@builtin(vertex_index) vid: u32) -> VOut {
      var p = array<vec2<f32>, 4>(vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, 1.0));
      var o: VOut;
      o.pos = vec4<f32>(p[vid], 0.0, 1.0);
      return o;
    }
    fn decN(rg: vec2<f32>) -> vec3<f32> {
      let xy = rg * 2.0 - 1.0;
      return vec3<f32>(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    }
    fn sampleG(px: vec2<i32>, lim: vec2<i32>) -> vec4<f32> {
      return textureLoad(hairTex, clamp(px, vec2<i32>(0), lim), 0);
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      let dim = vec2<i32>(textureDimensions(hairTex));
      let lim = max(vec2<i32>(0), dim - vec2<i32>(1));
      let p = vec2<i32>(i.pos.xy);
      let s = max(1, i32(u.stepPx + 0.5));
      let c = sampleG(p, lim);
      if (c.a < 0.05) { discard; }
      let l = sampleG(p - vec2<i32>(s, 0), lim);
      let r = sampleG(p + vec2<i32>(s, 0), lim);
      let u0 = sampleG(p - vec2<i32>(0, s), lim);
      let d0 = sampleG(p + vec2<i32>(0, s), lim);
      let sil = select(0.0, 1.0, l.a < 0.05 || r.a < 0.05 || u0.a < 0.05 || d0.a < 0.05);
      let dJump = max(
        max(select(0.0, c.b - l.b, l.a > 0.05), select(0.0, c.b - r.b, r.a > 0.05)),
        max(select(0.0, c.b - u0.b, u0.a > 0.05), select(0.0, c.b - d0.b, d0.a > 0.05))
      );
      let dLap = select(0.0, abs(l.b + r.b - 2.0 * c.b), l.a > 0.05 && r.a > 0.05)
               + select(0.0, abs(u0.b + d0.b - 2.0 * c.b), u0.a > 0.05 && d0.a > 0.05);
      let depthEdge = select(0.0, smoothstep(0.022, 0.058, dLap), dJump > 0.014);
      let nc = decN(c.rg);
      let nDiff = max(select(0.0, length(nc - decN(r.rg)), r.a > 0.05), select(0.0, length(nc - decN(d0.rg)), d0.a > 0.05));
      let normEdge = smoothstep(0.32, 0.58, nDiff);
      let idDiff = max(select(0.0, abs(c.a - r.a), r.a > 0.05 && abs(c.b - r.b) > 0.006), select(0.0, abs(c.a - d0.a), d0.a > 0.05 && abs(c.b - d0.b) > 0.006));
      let idEdge = step(0.025, idDiff);
      let alpha = max(max(sil * 0.94, depthEdge * 0.90), max(normEdge * 0.80, idEdge * 0.65));
      if (alpha < 0.01) { discard; }
      return vec4<f32>(0.08, 0.09, 0.115, alpha);
    }`;

  let sharedWebGPUPromise = null;
  function getSharedWebGPU() {
    if (sharedWebGPUPromise) return sharedWebGPUPromise;
    sharedWebGPUPromise = (async () => {
      try {
        if (!navigator.gpu || typeof GPUTextureUsage === 'undefined') return null;
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) return null;
        const device = await adapter.requestDevice();
        const format = navigator.gpu.getPreferredCanvasFormat();
        const vendor = adapter.info?.vendor || '';
        const backend = /linux/i.test(navigator.platform || navigator.userAgent) ? 'WebGPU · Vulkan'
          : /mac/i.test(navigator.platform || navigator.userAgent) ? 'WebGPU · Metal'
          : 'WebGPU';
        device.lost?.then(() => { sharedWebGPUPromise = null; });
        return { device, format, backend, vendor };
      } catch {
        return null;
      }
    })();
    return sharedWebGPUPromise;
  }

  function createWebGPURenderer(canvas, gpuCtx) {
    if (!gpuCtx?.device) return null;
    const { device, format, backend } = gpuCtx;
    const ctx = canvas.getContext('webgpu');
    if (!ctx) return null;
    try {
      ctx.configure({ device, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    } catch { return null; }

    const alphaBlend = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const mkMod = (code) => device.createShaderModule({ code });
    const bgMod = mkMod(WGSL_BG), flMod = mkMod(WGSL_FLOOR), meshMod = mkMod(WGSL_MESH), decMod = mkMod(WGSL_DECAL), edgeMod = mkMod(WGSL_EDGE);
    const hairGMod = mkMod(WGSL_HAIR_GBUF), hairEMod = mkMod(WGSL_HAIR_EDGE);

    const SAMPLES = 4;
    const DS_FORMAT = 'depth24plus-stencil8';
    const writeStencil = { compare: 'always', passOp: 'replace' };
    const testCaps = { compare: 'equal', passOp: 'keep' };
    let bgPipe, floorPipe, meshOpaquePipe, meshXrayPipe, meshSectionPipe, meshSectionBackPipe, meshSectionXrayPipe, decalPipe, decalSectionPipe, edgePipe, edgeSectionPipe;
    let hairGbufPipe, hairGbufFrontPipe, hairGbufBackPipe, hairEdgePipe;
    try {
      bgPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: bgMod, entryPoint: 'vs' },
        fragment: { module: bgMod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
        multisample: { count: SAMPLES },
      });
      floorPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: flMod, entryPoint: 'vs', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
        fragment: { module: flMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: SAMPLES },
      });
      const meshVertBufs = [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32' }] },
        { arrayStride: 16, attributes: [{ shaderLocation: 4, offset: 0, format: 'float32x4' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 5, offset: 0, format: 'float32' }] },
      ];
      meshOpaquePipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1.0 },
        multisample: { count: SAMPLES },
      });
      meshXrayPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1.0 },
        multisample: { count: SAMPLES },
      });
      // Section: fronts (stencil 0) then backs = caps (stencil 1) pushed slightly behind coincident fronts.
      meshSectionPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs_section', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'back' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1.0, stencilFront: writeStencil, stencilBack: writeStencil },
        multisample: { count: SAMPLES },
      });
      meshSectionBackPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs_section', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'front' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 6, depthBiasSlopeScale: 2.0, stencilFront: writeStencil, stencilBack: writeStencil },
        multisample: { count: SAMPLES },
      });
      meshSectionXrayPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs_section', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: SAMPLES },
      });
      const decalDesc = {
        layout: 'auto',
        vertex: {
          module: decMod, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: 'float32' }] },
          ],
        },
        fragment: { module: decMod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal', depthBias: -2, depthBiasSlopeScale: -2.5 },
        multisample: { count: SAMPLES },
      };
      decalPipe = device.createRenderPipeline(decalDesc);
      decalSectionPipe = device.createRenderPipeline({ ...decalDesc, depthStencil: { ...decalDesc.depthStencil, stencilFront: testCaps, stencilBack: testCaps } });
      const edgeDesc = {
        layout: 'auto',
        vertex: {
          module: edgeMod, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
          ],
        },
        fragment: { module: edgeMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'line-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: SAMPLES },
      };
      edgePipe = device.createRenderPipeline(edgeDesc);
      edgeSectionPipe = device.createRenderPipeline({ ...edgeDesc, depthStencil: { ...edgeDesc.depthStencil, stencilFront: testCaps, stencilBack: testCaps } });
      const hairGDesc = {
        layout: 'auto',
        vertex: {
          module: hairGMod, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32' }] },
          ],
        },
        fragment: { module: hairGMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal' },
      };
      hairGbufPipe = device.createRenderPipeline(hairGDesc);
      hairGbufFrontPipe = device.createRenderPipeline({ ...hairGDesc, primitive: { topology: 'triangle-list', cullMode: 'back' } });
      hairGbufBackPipe = device.createRenderPipeline({ ...hairGDesc, primitive: { topology: 'triangle-list', cullMode: 'front' }, depthStencil: { ...hairGDesc.depthStencil, depthBias: 6, depthBiasSlopeScale: 2.0 } });
      hairEdgePipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: hairEMod, entryPoint: 'vs' },
        fragment: { module: hairEMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
        multisample: { count: SAMPLES },
      });
    } catch { return null; }

    const mkUniform = (size) => device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bgU = mkUniform(16), floorU = mkUniform(224), meshU = mkUniform(160), hairU = mkUniform(160), hairEdgeU = mkUniform(16);
    const bgBG = device.createBindGroup({ layout: bgPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: bgU } }] });
    const floorBG = device.createBindGroup({ layout: floorPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: floorU } }] });
    let partBuffer, partData, offsetBuffer, offsetData, meshOpaqueBG, meshXrayBG, meshSectionBG, meshSectionBackBG, meshSectionXrayBG, decalBG, decalSectionBG, edgeBG, edgeSectionBG;
    let hairGbufBG, hairGbufFrontBG, hairGbufBackBG, hairEdgeBG;
    let lastOffsetVer = -1;

    const bgData = new Float32Array(4);
    const floorData = new Float32Array(56);
    const meshData = new Float32Array(40);
    const hairData = new Float32Array(40);
    const hairEdgeData = new Float32Array(4);

    const makeVertexBuf = (arr) => {
      const byteLen = Math.max(16, Math.ceil(arr.byteLength / 4) * 4);
      const b = device.createBuffer({ size: byteLen, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      if (arr.byteLength > 0) device.queue.writeBuffer(b, 0, arr);
      return b;
    };

    let msaaTex = null, depthTex = null, hairTex = null, hairDepthTex = null, texW = 0, texH = 0;
    let uploadedScene = null, uploadedFloorAxis = '', meshBuffers = null, floorBuf = null;
    let paintBuf = null, lastPaintVer = -1;
    let decalBufs = null, lastDecalVer = -1, decalVertCount = 0;
    const caps = { section: true, explode: true };

    const ensureTargets = (pw, ph) => {
      if (texW === pw && texH === ph && msaaTex && depthTex && hairTex && hairDepthTex) return;
      msaaTex?.destroy(); depthTex?.destroy(); hairTex?.destroy(); hairDepthTex?.destroy();
      texW = pw; texH = ph;
      msaaTex = device.createTexture({ size: [pw, ph], sampleCount: SAMPLES, format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      depthTex = device.createTexture({ size: [pw, ph], sampleCount: SAMPLES, format: DS_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      hairTex = device.createTexture({ size: [pw, ph], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      hairDepthTex = device.createTexture({ size: [pw, ph], format: DS_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      hairEdgeBG = device.createBindGroup({
        layout: hairEdgePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: hairEdgeU } },
          { binding: 1, resource: hairTex.createView() },
        ],
      });
    };

    const uploadScene = (scene) => {
      if (uploadedScene === scene && meshBuffers) return meshBuffers;
      if (meshBuffers) {
        for (const b of [meshBuffers.pos, meshBuffers.norm, meshBuffers.ao, meshBuffers.part, meshBuffers.group, meshBuffers.edgePos, meshBuffers.edgePart, meshBuffers.edgeGroup]) b?.destroy();
      }
      floorBuf?.destroy();
      partBuffer?.destroy();
      offsetBuffer?.destroy();
      const gpu = prepareMeshData(scene);
      partData = new Float32Array(scene.parts.length * 4);
      partBuffer = device.createBuffer({ size: partData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      offsetData = new Float32Array(Math.max(1, gpu.groupCount) * 4);
      offsetBuffer = device.createBuffer({ size: offsetData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      lastOffsetVer = -1;
      const entries = [
        { binding: 0, resource: { buffer: meshU } },
        { binding: 1, resource: { buffer: partBuffer } },
        { binding: 2, resource: { buffer: offsetBuffer } },
      ];
      const bindParts = pipe => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
      meshOpaqueBG = bindParts(meshOpaquePipe);
      meshXrayBG = bindParts(meshXrayPipe);
      meshSectionBG = bindParts(meshSectionPipe);
      meshSectionBackBG = bindParts(meshSectionBackPipe);
      meshSectionXrayBG = bindParts(meshSectionXrayPipe);
      edgeBG = bindParts(edgePipe);
      edgeSectionBG = bindParts(edgeSectionPipe);
      decalBG = device.createBindGroup({ layout: decalPipe.getBindGroupLayout(0), entries: [entries[0], entries[2]] });
      decalSectionBG = device.createBindGroup({ layout: decalSectionPipe.getBindGroupLayout(0), entries: [entries[0], entries[2]] });
      const hairEntries = [
        { binding: 0, resource: { buffer: hairU } },
        { binding: 1, resource: { buffer: offsetBuffer } },
        { binding: 2, resource: { buffer: partBuffer } },
      ];
      hairGbufBG = device.createBindGroup({ layout: hairGbufPipe.getBindGroupLayout(0), entries: hairEntries });
      hairGbufFrontBG = device.createBindGroup({ layout: hairGbufFrontPipe.getBindGroupLayout(0), entries: hairEntries });
      hairGbufBackBG = device.createBindGroup({ layout: hairGbufBackPipe.getBindGroupLayout(0), entries: hairEntries });
      floorBuf = makeVertexBuf(buildFloorQuad(scene, 'z'));
      uploadedFloorAxis = 'z';
      meshBuffers = {
        pos: makeVertexBuf(gpu.positions),
        norm: makeVertexBuf(gpu.vNormals),
        ao: makeVertexBuf(gpu.vAo),
        part: makeVertexBuf(gpu.vPart),
        group: makeVertexBuf(gpu.vGroup),
        edgePos: makeVertexBuf(gpu.edgePositions),
        edgePart: makeVertexBuf(gpu.edgeParts),
        edgeGroup: makeVertexBuf(gpu.edgeGroups),
        triVertCount: gpu.triCount * 3,
        edgeVertCount: gpu.edgeVertCount,
        shadows: gpu.shadows,
      };
      uploadedScene = scene;
      lastPaintVer = -1;
      lastDecalVer = -1;
      return meshBuffers;
    };

    const syncDynamic = (buf, state) => {
      const pVer = state.paintVersion || 0;
      if (pVer !== lastPaintVer || !paintBuf) {
        lastPaintVer = pVer;
        const arr = state.fillPaint || new Float32Array(Math.max(1, buf.triVertCount) * 4);
        paintBuf?.destroy();
        paintBuf = makeVertexBuf(arr);
      }
      const dVer = state.decalVersion || 0;
      if (dVer !== lastDecalVer) {
        lastDecalVer = dVer;
        if (decalBufs) for (const b of decalBufs) b?.destroy();
        decalBufs = null;
        const strokes = state.brushStrokes || [];
        let total = 0;
        for (const s of strokes) total += s.pos.length;
        decalVertCount = Math.floor(total / 3);
        if (decalVertCount > 0) {
          const pAll = new Float32Array(total), nAll = new Float32Array(total), aAll = new Float32Array(decalVertCount), cAll = new Float32Array(total);
          const gAll = new Float32Array(decalVertCount).fill(-1);
          let off3 = 0, off1 = 0;
          for (const s of strokes) {
            pAll.set(s.pos, off3); nAll.set(s.norm, off3); cAll.set(s.col, off3); aAll.set(s.ao, off1);
            if (s.group?.length === s.ao.length) gAll.set(s.group, off1);
            off3 += s.pos.length; off1 += s.ao.length;
          }
          decalBufs = [makeVertexBuf(pAll), makeVertexBuf(nAll), makeVertexBuf(aAll), makeVertexBuf(cAll), makeVertexBuf(gAll)];
        }
      }
    };

    function render(scene, state, cssW, cssH, dpr, light) {
      const pw = Math.max(1, Math.round(cssW * dpr));
      const ph = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      ensureTargets(pw, ph);

      const cam = computeCamera(scene, state, cssW, cssH);
      const buf = uploadScene(scene);
      syncDynamic(buf, state);
      const explodeOn = !!state.explodeOffsets;
      if (explodeOn && (state.explodeVersion || 0) !== lastOffsetVer) {
        lastOffsetVer = state.explodeVersion || 0;
        const src = state.explodeOffsets;
        for (let g = 0; g * 4 < offsetData.length && g * 3 + 2 < src.length; g++) {
          offsetData[g * 4] = src[g * 3]; offsetData[g * 4 + 1] = src[g * 3 + 1]; offsetData[g * 4 + 2] = src[g * 3 + 2];
        }
        device.queue.writeBuffer(offsetBuffer, 0, offsetData);
      }
      const clip = sectionPlane(scene, state);
      const modeIdx = Math.max(0, RENDER_MODES.indexOf(state.renderMode));
      const isHairline = modeIdx === 4;
      const lightVal = isHairline ? 2 : (light ? 1 : 0);

      bgData[0] = lightVal;
      device.queue.writeBuffer(bgU, 0, bgData);

      const upAxis = normUpAxis(state.upAxis);
      const { u, v, w } = upFrame(upAxis);
      if (uploadedFloorAxis !== upAxis) {
        uploadedFloorAxis = upAxis;
        device.queue.writeBuffer(floorBuf, 0, buildFloorQuad(scene, upAxis));
      }
      const R = Math.max(1e-4, scene.bounds.radius);
      const rawStep = R / 4.2;
      const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
      const step = (rawStep / pow10 >= 5 ? 5 : rawStep / pow10 >= 2 ? 2 : 1) * pow10;
      floorData.set(cam.vp, 0);
      floorData[16] = scene.bounds.center[u]; floorData[17] = scene.bounds.center[v];
      floorData[18] = R; floorData[19] = step;
      const shadows = (explodeOn && state.explodeShadows) || partShadows(scene, upAxis, state.hiddenParts);
      const sc = Math.min(6, shadows.length);
      floorData[20] = lightVal; floorData[21] = sc; floorData[22] = w;
      for (let i = 0; i < sc; i++) {
        const s = shadows[i];
        floorData[24 + i * 4] = s.cx; floorData[24 + i * 4 + 1] = s.cy;
        floorData[24 + i * 4 + 2] = s.hx; floorData[24 + i * 4 + 3] = s.hy;
        floorData[48 + i] = s.lift;
      }
      device.queue.writeBuffer(floorU, 0, floorData);

      meshData.set(cam.vp, 0);
      meshData[16] = cam.eye[0]; meshData[17] = cam.eye[1]; meshData[18] = cam.eye[2]; meshData[19] = lightVal;
      meshData[20] = modeIdx; meshData[21] = state.selectedParts.size > 0 ? 1 : 0;
      meshData[22] = clip ? 1 : 0; meshData[23] = explodeOn ? 1 : 0;
      if (clip) {
        const hb = orthoBasis(clip.n);
        meshData.set([clip.n[0], clip.n[1], clip.n[2], clip.d], 24);
        meshData.set([hb.x[0], hb.x[1], hb.x[2], Math.max(1e-6, cam.worldPerPx * HATCH_PX)], 28);
        meshData.set([hb.y[0], hb.y[1], hb.y[2], 0], 32);
        meshData[36] = explodeGroups(scene).byShell ? 1 : 0;
      } else {
        meshData.fill(0, 24, 40);
        meshData[31] = 1;
      }
      meshData[37] = w;
      meshData[38] = scene.bounds.min[w];
      meshData[39] = Math.max(1e-4, scene.bounds.size[w] * 0.34);
      for (const [i, part] of scene.parts.entries()) {
        const [r, g, b] = hexToRgb01(part.color);
        const flag = state.hiddenParts?.has(i) ? 0.5 : (state.selectedParts.has(i) ? 1 : 0);
        partData.set([r, g, b, flag], i * 4);
      }
      device.queue.writeBuffer(partBuffer, 0, partData);
      device.queue.writeBuffer(meshU, 0, meshData);


      const enc = device.createCommandEncoder();
      if (isHairline && buf.triVertCount > 0) {
        const capByGroup = explodeGroups(scene).byShell ? 1 : 0;
        hairData.set(cam.vp, 0);
        hairData.set([cam.right[0], cam.right[1], cam.right[2], capByGroup], 16);
        hairData.set([cam.up[0], cam.up[1], cam.up[2], 0], 20);
        hairData.set([cam.forward[0], cam.forward[1], cam.forward[2], explodeOn ? 1 : 0], 24);
        hairData.set([cam.target[0], cam.target[1], cam.target[2], R], 28);
        hairData.set([cam.eye[0], cam.eye[1], cam.eye[2], clip ? 1 : 0], 32);
        hairData.set(clip ? [clip.n[0], clip.n[1], clip.n[2], clip.d] : [0, 0, 0, 0], 36);
        device.queue.writeBuffer(hairU, 0, hairData);
        hairEdgeData[0] = Math.max(1, Math.round(dpr * 0.65));
        device.queue.writeBuffer(hairEdgeU, 0, hairEdgeData);
        const hPass = enc.beginRenderPass({
          colorAttachments: [{ view: hairTex.createView(), clearValue: { r: 0.5, g: 0.5, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
          depthStencilAttachment: { view: hairDepthTex.createView(), depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'discard', stencilClearValue: 0, stencilLoadOp: 'clear', stencilStoreOp: 'discard' },
        });
        hPass.setVertexBuffer(0, buf.pos);
        hPass.setVertexBuffer(1, buf.norm);
        hPass.setVertexBuffer(2, buf.part);
        hPass.setVertexBuffer(3, buf.group);
        if (clip) {
          hPass.setPipeline(hairGbufFrontPipe); hPass.setBindGroup(0, hairGbufFrontBG); hPass.draw(buf.triVertCount);
          hPass.setPipeline(hairGbufBackPipe); hPass.setBindGroup(0, hairGbufBackBG); hPass.draw(buf.triVertCount);
        } else {
          hPass.setPipeline(hairGbufPipe); hPass.setBindGroup(0, hairGbufBG); hPass.draw(buf.triVertCount);
        }
        hPass.end();
      }
      const pass = enc.beginRenderPass({
        colorAttachments: [{
          view: msaaTex.createView(),
          resolveTarget: ctx.getCurrentTexture().createView(),
          clearValue: isHairline ? { r: 0.992, g: 0.992, b: 0.988, a: 1 } : { r: 0.08, g: 0.09, b: 0.12, a: 1 },
          loadOp: 'clear',
          storeOp: 'discard',
        }],
        depthStencilAttachment: {
          view: depthTex.createView(),
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
          stencilClearValue: 0,
          stencilLoadOp: 'clear',
          stencilStoreOp: 'discard',
        },
      });

      pass.setPipeline(bgPipe);
      pass.setBindGroup(0, bgBG);
      pass.draw(4);

      if (!isHairline) {
        pass.setPipeline(floorPipe);
        pass.setBindGroup(0, floorBG);
        pass.setVertexBuffer(0, floorBuf);
        pass.draw(4);
      }

      if (buf.triVertCount > 0 && modeIdx !== 3) {
        const isXray = modeIdx === 2;
        const sectioned = clip && !isXray;
        if (clip) {
          pass.setPipeline(isXray ? meshSectionXrayPipe : meshSectionPipe);
          pass.setBindGroup(0, isXray ? meshSectionXrayBG : meshSectionBG);
          pass.setStencilReference(0);
        } else {
          pass.setPipeline(isXray ? meshXrayPipe : meshOpaquePipe);
          pass.setBindGroup(0, isXray ? meshXrayBG : meshOpaqueBG);
        }
        pass.setVertexBuffer(0, buf.pos);
        pass.setVertexBuffer(1, buf.norm);
        pass.setVertexBuffer(2, buf.ao);
        pass.setVertexBuffer(3, buf.part);
        pass.setVertexBuffer(4, paintBuf);
        pass.setVertexBuffer(5, buf.group);
        pass.draw(buf.triVertCount);
        if (sectioned) {
          pass.setPipeline(meshSectionBackPipe);
          pass.setBindGroup(0, meshSectionBackBG);
          pass.setStencilReference(1);
          pass.draw(buf.triVertCount);
        }
      }
      pass.setStencilReference(0);

      if (decalVertCount > 0 && decalBufs && modeIdx !== 3) {
        pass.setPipeline(clip ? decalSectionPipe : decalPipe);
        pass.setBindGroup(0, clip ? decalSectionBG : decalBG);
        pass.setVertexBuffer(0, decalBufs[0]);
        pass.setVertexBuffer(1, decalBufs[1]);
        pass.setVertexBuffer(2, decalBufs[2]);
        pass.setVertexBuffer(3, decalBufs[3]);
        pass.setVertexBuffer(4, decalBufs[4]);
        pass.draw(decalVertCount);
      }

      if (isHairline && buf.triVertCount > 0) {
        pass.setPipeline(hairEdgePipe);
        pass.setBindGroup(0, hairEdgeBG);
        pass.draw(4);
      }

      if (buf.edgeVertCount > 0) {
        pass.setPipeline(clip ? edgeSectionPipe : edgePipe);
        pass.setBindGroup(0, clip ? edgeSectionBG : edgeBG);
        pass.setVertexBuffer(0, buf.edgePos);
        pass.setVertexBuffer(1, buf.edgePart);
        pass.setVertexBuffer(2, buf.edgeGroup);
        pass.draw(buf.edgeVertCount);
      }

      pass.end();
      device.queue.submit([enc.finish()]);
      return cam;
    }

    function dispose() {
      msaaTex?.destroy(); depthTex?.destroy(); hairTex?.destroy(); hairDepthTex?.destroy();
      bgU.destroy(); floorU.destroy(); meshU.destroy(); hairU.destroy(); hairEdgeU.destroy();
      partBuffer?.destroy(); offsetBuffer?.destroy();
      floorBuf?.destroy(); paintBuf?.destroy();
      if (meshBuffers) for (const b of [meshBuffers.pos, meshBuffers.norm, meshBuffers.ao, meshBuffers.part, meshBuffers.group, meshBuffers.edgePos, meshBuffers.edgePart, meshBuffers.edgeGroup]) b?.destroy();
      if (decalBufs) for (const b of decalBufs) b?.destroy();
    }

    return { render, dispose, backend, caps, isWebGPU: true };
  }

  function createWebGLRenderer(canvas) {
    const opts = { antialias: true, alpha: false, depth: true, stencil: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' };
    const gl2 = canvas.getContext('webgl2', opts);
    const gl = gl2 || canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rawRenderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
    const api = gl2 ? 'WebGL2' : 'WebGL';
    const backend = /vulkan/i.test(rawRenderer) ? `${api} · Vulkan` : api;

    let bgProg, floorProg, meshProg, decalProg, edgeProg, hairGbufProg = null, hairEdgeProg = null;
    try {
      bgProg = compileProgram(gl, BG_VS, BG_FS);
      floorProg = compileProgram(gl, FLOOR_VS, FLOOR_FS);
      meshProg = compileProgram(gl, MESH_VS, MESH_FS);
      decalProg = compileProgram(gl, DECAL_VS, DECAL_FS);
      edgeProg = compileProgram(gl, EDGE_VS, EDGE_FS);
    } catch {
      return null;
    }
    try {
      hairGbufProg = compileProgram(gl, HAIR_GBUF_VS, HAIR_GBUF_FS);
      hairEdgeProg = compileProgram(gl, BG_VS, HAIR_EDGE_FS);
    } catch (err) {
      console.warn('CAD hairline shader unavailable:', err?.message || err);
    }
    let meshSectionProg = null;
    try {
      const src = sectionShaderSources(gl, !!gl2);
      if (src) meshSectionProg = compileProgram(gl, src.vs, src.fs);
    } catch (err) {
      console.warn('CAD section shader unavailable:', err?.message || err);
    }
    const floatTextures = !!gl2 || !!gl.getExtension('OES_texture_float');
    const caps = {
      section: !!meshSectionProg,
      explode: floatTextures && gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) > 0,
    };

    const bgBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const floorBuf = gl.createBuffer();
    const hairFbo = gl.createFramebuffer();
    const hairTex = gl.createTexture();
    const hairDepth = gl.createRenderbuffer();
    let hairW = 0, hairH = 0;
    const ensureHairTarget = (pw, ph) => {
      if (hairW === pw && hairH === ph) return;
      hairW = pw; hairH = ph;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, hairTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, hairDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, pw, ph);
      gl.bindFramebuffer(gl.FRAMEBUFFER, hairFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, hairTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, hairDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
    };
    const paintBuf = gl.createBuffer();
    const decalPosBuf = gl.createBuffer();
    const decalNormBuf = gl.createBuffer();
    const decalAoBuf = gl.createBuffer();
    const decalColBuf = gl.createBuffer();
    const decalGroupBuf = gl.createBuffer();

    let uploadedScene = null;
    let uploadedFloorAxis = '';
    let meshBuffers = null;
    let lastPaintVer = -1;
    let lastDecalVer = -1;
    let decalVertCount = 0;

    const uploadScene = (scene) => {
      if (uploadedScene === scene && meshBuffers) return meshBuffers;
      if (meshBuffers) {
        for (const b of Object.values(meshBuffers)) if (b instanceof WebGLBuffer) gl.deleteBuffer(b);
      }
      const gpu = prepareMeshData(scene);
      const makeBuf = (arr) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
        return b;
      };
      gl.bindBuffer(gl.ARRAY_BUFFER, floorBuf);
      gl.bufferData(gl.ARRAY_BUFFER, buildFloorQuad(scene, 'z'), gl.STATIC_DRAW);
      uploadedFloorAxis = 'z';

      meshBuffers = {
        pos: makeBuf(gpu.positions),
        norm: makeBuf(gpu.vNormals),
        ao: makeBuf(gpu.vAo),
        part: makeBuf(gpu.vPart),
        group: makeBuf(gpu.vGroup),
        edgePos: makeBuf(gpu.edgePositions),
        edgePart: makeBuf(gpu.edgeParts),
        edgeGroup: makeBuf(gpu.edgeGroups),
        triVertCount: gpu.triCount * 3,
        edgeVertCount: gpu.edgeVertCount,
        shadows: gpu.shadows,
        groupCount: gpu.groupCount,
      };
      uploadedScene = scene;
      lastPaintVer = -1;
      lastDecalVer = -1;
      lastOffsetVer = -1;
      return meshBuffers;
    };

    const syncDynamicBuffers = (buf, state) => {
      const pVer = state.paintVersion || 0;
      if (pVer !== lastPaintVer) {
        lastPaintVer = pVer;
        const arr = state.fillPaint || new Float32Array(Math.max(1, buf.triVertCount) * 4);
        gl.bindBuffer(gl.ARRAY_BUFFER, paintBuf);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      }
      const dVer = state.decalVersion || 0;
      if (dVer !== lastDecalVer) {
        lastDecalVer = dVer;
        const strokes = state.brushStrokes || [];
        let total = 0;
        for (const s of strokes) total += s.pos.length;
        decalVertCount = Math.floor(total / 3);
        if (decalVertCount > 0) {
          const pAll = new Float32Array(total);
          const nAll = new Float32Array(total);
          const aAll = new Float32Array(decalVertCount);
          const cAll = new Float32Array(total);
          const gAll = new Float32Array(decalVertCount).fill(-1);
          let off3 = 0, off1 = 0;
          for (const s of strokes) {
            pAll.set(s.pos, off3);
            nAll.set(s.norm, off3);
            cAll.set(s.col, off3);
            aAll.set(s.ao, off1);
            if (s.group?.length === s.ao.length) gAll.set(s.group, off1);
            off3 += s.pos.length;
            off1 += s.ao.length;
          }
          gl.bindBuffer(gl.ARRAY_BUFFER, decalGroupBuf); gl.bufferData(gl.ARRAY_BUFFER, gAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalPosBuf); gl.bufferData(gl.ARRAY_BUFFER, pAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalNormBuf); gl.bufferData(gl.ARRAY_BUFFER, nAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalAoBuf); gl.bufferData(gl.ARRAY_BUFFER, aAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalColBuf); gl.bufferData(gl.ARRAY_BUFFER, cAll, gl.DYNAMIC_DRAW);
        }
      }
    };

    const partTexture = gl.createTexture();
    const maxPartWidth = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, partTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const shadowRectsFlat = new Float32Array(6 * 4);
    const shadowLiftsFlat = new Float32Array(6);

    const offsetTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, offsetTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl2 ? gl.RGBA32F : gl.RGBA, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(4));
    gl.activeTexture(gl.TEXTURE0);
    let lastOffsetVer = -1;
    let offsetShape = [1, 1];
    const syncOffsets = (buf, state) => {
      if (!caps.explode || !state.explodeOffsets) return false;
      const ver = state.explodeVersion || 0;
      if (ver !== lastOffsetVer) {
        lastOffsetVer = ver;
        const count = Math.max(1, buf.groupCount);
        const w = Math.min(count, maxPartWidth);
        const h = Math.ceil(count / w);
        const data = new Float32Array(w * h * 4);
        const src = state.explodeOffsets;
        for (let g = 0; g < count && g * 3 + 2 < src.length; g++) {
          data[g * 4] = src[g * 3]; data[g * 4 + 1] = src[g * 3 + 1]; data[g * 4 + 2] = src[g * 3 + 2];
        }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, offsetTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl2 ? gl.RGBA32F : gl.RGBA, w, h, 0, gl.RGBA, gl.FLOAT, data);
        gl.activeTexture(gl.TEXTURE0);
        offsetShape = [w, h];
      }
      return true;
    };
    const setOffsetUniforms = (prog, on) => {
      gl.uniform1i(gl.getUniformLocation(prog, 'uOffsets'), 1);
      gl.uniform2f(gl.getUniformLocation(prog, 'uOffsetShape'), offsetShape[0], offsetShape[1]);
      gl.uniform1f(gl.getUniformLocation(prog, 'uExplodeOn'), on ? 1 : 0);
    };

    function render(scene, state, cssW, cssH, dpr, light) {
      const pw = Math.max(1, Math.round(cssW * dpr));
      const ph = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      gl.viewport(0, 0, pw, ph);

      const cam = computeCamera(scene, state, cssW, cssH);
      const buf = uploadScene(scene);
      syncDynamicBuffers(buf, state);
      const explodeOn = syncOffsets(buf, state);
      const clip = caps.section ? sectionPlane(scene, state) : null;
      const clipVec = clip ? [clip.n[0], clip.n[1], clip.n[2], clip.d] : [0, 0, 0, 0];
      const modeIdx = Math.max(0, RENDER_MODES.indexOf(state.renderMode));
      const isHairline = modeIdx === 4;
      const lightVal = isHairline ? 2 : (light ? 1 : 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, offsetTexture);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, partTexture);

      const partWidth = Math.min(scene.parts.length, maxPartWidth);
      const partHeight = Math.ceil(scene.parts.length / partWidth);
      const partData = new Uint8Array(partWidth * partHeight * 4);
      for (const [i, part] of scene.parts.entries()) {
        const [r, g, b] = hexToRgb01(part.color);
        const flag = state.hiddenParts?.has(i) ? 128 : (state.selectedParts.has(i) ? 255 : 0);
        partData.set([Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), flag], i * 4);
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, partWidth, partHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, partData);

      const bind = (prog, name, b, size) => {
        const loc = gl.getAttribLocation(prog, name);
        if (loc < 0) return -1;
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        return loc;
      };

      const R = Math.max(1e-4, scene.bounds.radius);
      const runHairline = isHairline && hairGbufProg && hairEdgeProg && buf.triVertCount > 0;
      if (runHairline) {
        ensureHairTarget(pw, ph);
        gl.bindFramebuffer(gl.FRAMEBUFFER, hairFbo);
        gl.viewport(0, 0, pw, ph);
        gl.clearColor(0.5, 0.5, 0, 0);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.disable(gl.STENCIL_TEST);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(hairGbufProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(hairGbufProg, 'uVP'), false, cam.vp);
        gl.uniform3f(gl.getUniformLocation(hairGbufProg, 'uCamRight'), cam.right[0], cam.right[1], cam.right[2]);
        gl.uniform3f(gl.getUniformLocation(hairGbufProg, 'uCamUp'), cam.up[0], cam.up[1], cam.up[2]);
        gl.uniform3f(gl.getUniformLocation(hairGbufProg, 'uCamFwd'), cam.forward[0], cam.forward[1], cam.forward[2]);
        gl.uniform3f(gl.getUniformLocation(hairGbufProg, 'uCamTarget'), cam.target[0], cam.target[1], cam.target[2]);
        gl.uniform1f(gl.getUniformLocation(hairGbufProg, 'uRadius'), R);
        gl.uniform1f(gl.getUniformLocation(hairGbufProg, 'uCapByGroup'), explodeGroups(scene).byShell ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(hairGbufProg, 'uSectionOn'), clip ? 1 : 0);
        gl.uniform4fv(gl.getUniformLocation(hairGbufProg, 'uClip'), clipVec);
        gl.uniform3f(gl.getUniformLocation(hairGbufProg, 'uEye'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform1i(gl.getUniformLocation(hairGbufProg, 'uParts'), 0);
        gl.uniform2f(gl.getUniformLocation(hairGbufProg, 'uPartShape'), partWidth, partHeight);
        setOffsetUniforms(hairGbufProg, explodeOn);
        const hLocs = [
          bind(hairGbufProg, 'aPos', buf.pos, 3),
          bind(hairGbufProg, 'aNorm', buf.norm, 3),
          bind(hairGbufProg, 'aPart', buf.part, 1),
          bind(hairGbufProg, 'aGroup', buf.group, 1),
        ];
        if (clip) {
          gl.enable(gl.CULL_FACE);
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.cullFace(gl.BACK);
          gl.polygonOffset(1.0, 1.0);
          gl.drawArrays(gl.TRIANGLES, 0, buf.triVertCount);
          gl.cullFace(gl.FRONT);
          gl.polygonOffset(2.0, 6.0);
          gl.drawArrays(gl.TRIANGLES, 0, buf.triVertCount);
          gl.disable(gl.POLYGON_OFFSET_FILL);
          gl.disable(gl.CULL_FACE);
        } else {
          gl.drawArrays(gl.TRIANGLES, 0, buf.triVertCount);
        }
        for (const loc of hLocs) if (loc >= 0) gl.disableVertexAttribArray(loc);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, pw, ph);
      }

      gl.clearStencil(0);
      gl.stencilMask(0xff);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

      // Pass 1: Studio cyclorama / Hairline paper backdrop
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(bgProg);
      gl.uniform1f(gl.getUniformLocation(bgProg, 'uLight'), lightVal);
      const bgLoc = gl.getAttribLocation(bgProg, 'aPos');
      gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
      gl.enableVertexAttribArray(bgLoc);
      gl.vertexAttribPointer(bgLoc, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(bgLoc);

      // Pass 2: Studio floor grid + soft contact shadows
      const upAxis = normUpAxis(state.upAxis);
      const { u, v, w } = upFrame(upAxis);
      const upGroundMin = scene.bounds.min[w];
      const upGroundSpan = Math.max(1e-4, scene.bounds.size[w] * 0.34);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      if (!isHairline) {
        if (uploadedFloorAxis !== upAxis) {
          uploadedFloorAxis = upAxis;
          gl.bindBuffer(gl.ARRAY_BUFFER, floorBuf);
          gl.bufferData(gl.ARRAY_BUFFER, buildFloorQuad(scene, upAxis), gl.STATIC_DRAW);
        }
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(floorProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(floorProg, 'uVP'), false, cam.vp);
        gl.uniform2f(gl.getUniformLocation(floorProg, 'uCenter'), scene.bounds.center[u], scene.bounds.center[v]);
        const rawStep = R / 4.2;
        const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
        const step = (rawStep / pow10 >= 5 ? 5 : rawStep / pow10 >= 2 ? 2 : 1) * pow10;
        gl.uniform1f(gl.getUniformLocation(floorProg, 'uRadius'), R);
        gl.uniform1f(gl.getUniformLocation(floorProg, 'uStep'), step);
        gl.uniform1f(gl.getUniformLocation(floorProg, 'uLight'), lightVal);
        gl.uniform1f(gl.getUniformLocation(floorProg, 'uUpAxis'), w);
        const shadows = (explodeOn && state.explodeShadows) || partShadows(scene, upAxis, state.hiddenParts);
        const sc = Math.min(6, shadows.length);
        for (let i = 0; i < sc; i++) {
          const s = shadows[i];
          shadowRectsFlat[i * 4] = s.cx; shadowRectsFlat[i * 4 + 1] = s.cy;
          shadowRectsFlat[i * 4 + 2] = s.hx; shadowRectsFlat[i * 4 + 3] = s.hy;
          shadowLiftsFlat[i] = s.lift;
        }
        gl.uniform1i(gl.getUniformLocation(floorProg, 'uShadowCount'), sc);
        gl.uniform4fv(gl.getUniformLocation(floorProg, 'uShadowRect[0]'), shadowRectsFlat);
        gl.uniform1fv(gl.getUniformLocation(floorProg, 'uShadowLift[0]'), shadowLiftsFlat);
        const flLoc = gl.getAttribLocation(floorProg, 'aPos');
        gl.bindBuffer(gl.ARRAY_BUFFER, floorBuf);
        gl.enableVertexAttribArray(flLoc);
        gl.vertexAttribPointer(flLoc, 3, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disableVertexAttribArray(flLoc);
      }

      // Pass 3: Physically shaded / Hairline hidden-line-removed 3D mesh
      if (buf.triVertCount > 0 && modeIdx !== 3) {
        const isXray = modeIdx === 2;
        gl.depthMask(!isXray);
        if (isXray) gl.enable(gl.BLEND);
        else gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1.0, 1.0);
        const prog = clip ? meshSectionProg : meshProg;
        gl.useProgram(prog);
        gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uVP'), false, cam.vp);
        gl.uniform3f(gl.getUniformLocation(prog, 'uEye'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform1f(gl.getUniformLocation(prog, 'uLight'), lightVal);
        gl.uniform1f(gl.getUniformLocation(prog, 'uMode'), modeIdx);
        gl.uniform1f(gl.getUniformLocation(prog, 'uHasSelection'), state.selectedParts.size > 0 ? 1 : 0);
        gl.uniform3f(gl.getUniformLocation(prog, 'uUpInfo'), w, upGroundMin, upGroundSpan);
        gl.uniform2f(gl.getUniformLocation(prog, 'uPartShape'), partWidth, partHeight);
        setOffsetUniforms(prog, explodeOn);
        if (clip) {
          const hb = orthoBasis(clip.n);
          const step = Math.max(1e-6, cam.worldPerPx * HATCH_PX);
          gl.uniform1f(gl.getUniformLocation(prog, 'uCapByGroup'), explodeGroups(scene).byShell ? 1 : 0);
          gl.uniform4fv(gl.getUniformLocation(prog, 'uClip'), clipVec);
          gl.uniform4f(gl.getUniformLocation(prog, 'uHatchU'), hb.x[0], hb.x[1], hb.x[2], step);
          gl.uniform4f(gl.getUniformLocation(prog, 'uHatchV'), hb.y[0], hb.y[1], hb.y[2], 0);
        }
        const locs = [
          bind(prog, 'aPos', buf.pos, 3),
          bind(prog, 'aNorm', buf.norm, 3),
          bind(prog, 'aAo', buf.ao, 1),
          bind(prog, 'aPart', buf.part, 1),
          bind(prog, 'aGroup', buf.group, 1),
          bind(prog, 'aPaint', paintBuf, 4),
        ];
        if (clip && !isXray) {
          // Fronts, then backs (= caps) slightly behind them; stencil 1 marks pixels where a cap won.
          gl.enable(gl.STENCIL_TEST);
          gl.enable(gl.CULL_FACE);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
          gl.cullFace(gl.BACK);
          gl.stencilFunc(gl.ALWAYS, 0, 0xff);
          gl.drawArrays(gl.TRIANGLES, 0, buf.triVertCount);
          gl.cullFace(gl.FRONT);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff);
          gl.polygonOffset(2.0, 6.0);
          gl.drawArrays(gl.TRIANGLES, 0, buf.triVertCount);
          gl.disable(gl.CULL_FACE);
          gl.disable(gl.STENCIL_TEST);
        } else {
          gl.drawArrays(gl.TRIANGLES, 0, buf.triVertCount);
        }
        for (const loc of locs) if (loc >= 0) gl.disableVertexAttribArray(loc);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
      // Edges and decals never draw over a section cap.
      const maskCaps = (on) => {
        if (!on) { gl.disable(gl.STENCIL_TEST); return; }
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      };

      // Pass 3b: 3D Surface Brush painted decals (PBR-lit, depth-tested, corner-wrapping)
      if (decalVertCount > 0 && modeIdx !== 3) {
        gl.depthMask(false);
        gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-2.0, -2.5);
        gl.useProgram(decalProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(decalProg, 'uVP'), false, cam.vp);
        gl.uniform3f(gl.getUniformLocation(decalProg, 'uEye'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform1f(gl.getUniformLocation(decalProg, 'uLight'), lightVal);
        gl.uniform1f(gl.getUniformLocation(decalProg, 'uSectionOn'), clip ? 1 : 0);
        gl.uniform3f(gl.getUniformLocation(decalProg, 'uUpInfo'), w, upGroundMin, upGroundSpan);
        maskCaps(!!clip);
        gl.uniform4fv(gl.getUniformLocation(decalProg, 'uClip'), clipVec);
        setOffsetUniforms(decalProg, explodeOn);
        const dLocs = [
          bind(decalProg, 'aPos', decalPosBuf, 3),
          bind(decalProg, 'aNorm', decalNormBuf, 3),
          bind(decalProg, 'aAo', decalAoBuf, 1),
          bind(decalProg, 'aCol', decalColBuf, 3),
          bind(decalProg, 'aGroup', decalGroupBuf, 1),
        ];
        gl.drawArrays(gl.TRIANGLES, 0, decalVertCount);
        maskCaps(false);
        for (const loc of dLocs) if (loc >= 0) gl.disableVertexAttribArray(loc);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }

      // Pass 3c: Hairline screen-space silhouette, depth & crease ink pass
      if (runHairline) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, hairTex);
        gl.useProgram(hairEdgeProg);
        gl.uniform1i(gl.getUniformLocation(hairEdgeProg, 'uHairTex'), 2);
        const stepPx = Math.max(1, dpr * 0.65);
        gl.uniform2f(gl.getUniformLocation(hairEdgeProg, 'uTexel'), stepPx / pw, stepPx / ph);
        const heLoc = gl.getAttribLocation(hairEdgeProg, 'aPos');
        gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
        gl.enableVertexAttribArray(heLoc);
        gl.vertexAttribPointer(heLoc, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disableVertexAttribArray(heLoc);
        gl.activeTexture(gl.TEXTURE0);
        gl.enable(gl.DEPTH_TEST);
      }

      // Pass 4: Crisp crease-only feature edges
      if (buf.edgeVertCount > 0) {
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(edgeProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(edgeProg, 'uVP'), false, cam.vp);
        gl.uniform1f(gl.getUniformLocation(edgeProg, 'uLight'), lightVal);
        gl.uniform1f(gl.getUniformLocation(edgeProg, 'uMode'), modeIdx);
        gl.uniform1f(gl.getUniformLocation(edgeProg, 'uHasSelection'), state.selectedParts.size > 0 ? 1 : 0);
        gl.uniform2f(gl.getUniformLocation(edgeProg, 'uPartShape'), partWidth, partHeight);
        gl.uniform1f(gl.getUniformLocation(edgeProg, 'uSectionOn'), clip ? 1 : 0);
        gl.uniform4fv(gl.getUniformLocation(edgeProg, 'uClip'), clipVec);
        gl.uniform1f(gl.getUniformLocation(edgeProg, 'uEdgeBias'), 0);
        maskCaps(!!clip);
        setOffsetUniforms(edgeProg, explodeOn);
        const ep = bind(edgeProg, 'aPos', buf.edgePos, 3);
        const epart = bind(edgeProg, 'aPart', buf.edgePart, 1);
        const egroup = bind(edgeProg, 'aGroup', buf.edgeGroup, 1);
        gl.drawArrays(gl.LINES, 0, buf.edgeVertCount);
        maskCaps(false);
        if (ep >= 0) gl.disableVertexAttribArray(ep);
        if (epart >= 0) gl.disableVertexAttribArray(epart);
        if (egroup >= 0) gl.disableVertexAttribArray(egroup);
      }

      gl.depthMask(true);
      gl.disable(gl.BLEND);
      return cam;
    }

    function dispose() {
      if (meshBuffers) {
        for (const b of Object.values(meshBuffers)) if (b instanceof WebGLBuffer) gl.deleteBuffer(b);
      }
      for (const b of [bgBuf, floorBuf, paintBuf, decalPosBuf, decalNormBuf, decalAoBuf, decalColBuf, decalGroupBuf]) gl.deleteBuffer(b);
      for (const p of [bgProg, floorProg, meshProg, meshSectionProg, decalProg, edgeProg, hairGbufProg, hairEdgeProg]) if (p) gl.deleteProgram(p);
      gl.deleteTexture(partTexture);
      gl.deleteTexture(offsetTexture);
      gl.deleteTexture(hairTex);
      gl.deleteRenderbuffer(hairDepth);
      gl.deleteFramebuffer(hairFbo);
    }

    return { render, dispose, backend, caps, isWebGPU: false };
  }

  // ---------- 2D Overlay (3D Measurements, Hover Features, Surface Brush Ring, Gizmo & Dimensions) ----------
  function drawArrowHead(ctx, from, to, size = 7) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len, uy = dy / len;
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - ux * size - uy * size * 0.42, to.y - uy * size + ux * size * 0.42);
    ctx.lineTo(to.x - ux * size + uy * size * 0.42, to.y - uy * size - ux * size * 0.42);
    ctx.closePath();
    ctx.fill();
  }

  function drawCircleRing3D(ctx, center, normal, radius, cam, cssW, cssH, stroke, dash = []) {
    const b = orthoBasis(normal);
    const segs = 40;
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.8;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= segs; i++) {
      const ang = (Math.PI * 2 * i) / segs;
      const p = add3(center, add3(scale3(b.x, Math.cos(ang) * radius), scale3(b.y, Math.sin(ang) * radius)));
      const s = projectToScreen(p, cam, cssW, cssH);
      if (!s) continue;
      if (!started) { ctx.moveTo(s.x, s.y); started = true; }
      else ctx.lineTo(s.x, s.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawCalloutPill(ctx, x, y, text, light, accent = false) {
    ctx.save();
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(text).width;
    const bw = tw + 14, bh = 20;
    const rx = x - bw / 2, ry = y - bh / 2;
    ctx.fillStyle = accent
      ? 'rgba(14, 116, 144, 0.90)'
      : light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(22, 26, 36, 0.88)';
    ctx.strokeStyle = accent ? 'rgba(125, 211, 252, 0.85)' : (light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.34)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect?.(rx, ry, bw, bh, 6) ?? ctx.rect(rx, ry, bw, bh);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = accent ? '#ffffff' : (light ? '#0f172a' : '#f8fafc');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function unitScale(sceneUnit, displayUnit) {
    const toMm = { mm: 1, cm: 10, dm: 100, m: 1000, in: 25.4, ft: 304.8, mil: 0.0254, 'µm': 0.001 };
    const from = toMm[sceneUnit] || 1;
    const to = toMm[displayUnit] || 1;
    return from / to;
  }

  function formatMeasureValue(m, sceneUnit, displayUnit) {
    const k = unitScale(sceneUnit, displayUnit);
    if (m.kind === 'diameter') return `Ø ${formatNum(m.value * k, 3)} ${displayUnit}`;
    if (m.kind === 'angle') return `${m.angle.toFixed(1)}° · ${formatNum(m.value * k, 2)} ${displayUnit}`;
    return `${formatNum(m.value * k, 3)} ${displayUnit}`;
  }

  function draw3DOverlay(overlay, scene, state, cam, cssW, cssH, dpr, { light = false, hoverAxis = '', hoverHit = null, hoverFeature = null } = {}) {
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));
    if (overlay.width !== pw || overlay.height !== ph) { overlay.width = pw; overlay.height = ph; }
    const ctx = overlay.getContext('2d', { willReadFrequently: true });
    if (!ctx) return [];
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Highlight area boxes
    for (const box of state.regions) {
      const rx = Math.min(box.x0, box.x1) * cssW, ry = Math.min(box.y0, box.y1) * cssH;
      const rw = Math.abs(box.x1 - box.x0) * cssW, rh = Math.abs(box.y1 - box.y0) * cssH;
      if (rw < 4 || rh < 4) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 106, 56, 0.14)';
      ctx.strokeStyle = '#ff6a38';
      ctx.lineWidth = 1.75;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.roundRect?.(rx, ry, rw, rh, 6) ?? ctx.rect(rx, ry, rw, rh);
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // Section plane outline (only while its controls are open, like a CAD plane gizmo)
    const clip = state.panel === 'section' ? sectionPlane(scene, state) : null;
    if (clip) {
      const b = scene.bounds;
      const a = clip.axis, u = (a + 1) % 3, v = (a + 2) % 3;
      const pad = Math.max(b.size[u], b.size[v]) * 0.06;
      const corner = (su, sv) => {
        const p = [0, 0, 0];
        p[a] = state.section.offset;
        p[u] = su < 0 ? b.min[u] - pad : b.max[u] + pad;
        p[v] = sv < 0 ? b.min[v] - pad : b.max[v] + pad;
        return projectToScreen(p, cam, cssW, cssH);
      };
      const quad = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      if (quad.every(Boolean)) {
        const tint = AXIS_COLORS['xyz'[a]];
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(quad[0].x, quad[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
        ctx.closePath();
        ctx.globalAlpha = 0.035;
        ctx.fillStyle = tint;
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = tint;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Active 3D measurements (Bambu Studio / Onshape callouts); points follow exploded groups.
    const displayUnit = state.measureUnit || scene.unit || 'mm';
    const lineInk = light ? '#0f172a' : '#f8fafc';
    for (const m of state.measurements || []) {
      const gA = m.featureA?.group ?? -1;
      const gB = m.featureB?.group ?? gA;
      if (m.kind === 'diameter' && m.center && m.normal && m.radius) {
        drawCircleRing3D(ctx, toDisplay(state, m.center, gA), m.normal, m.radius, cam, cssW, cssH, '#38bdf8');
      }
      const s0 = projectToScreen(toDisplay(state, m.p0, gA), cam, cssW, cssH);
      const s1 = projectToScreen(toDisplay(state, m.p1, m.kind === 'diameter' ? gA : gB), cam, cssW, cssH);
      if (s0 && s1) {
        ctx.save();
        ctx.strokeStyle = m.kind === 'diameter' ? '#38bdf8' : lineInk;
        ctx.fillStyle = m.kind === 'diameter' ? '#38bdf8' : lineInk;
        ctx.lineWidth = 1.6;
        ctx.shadowColor = light ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.75)';
        ctx.shadowBlur = 4;
        ctx.beginPath();
        ctx.moveTo(s0.x, s0.y);
        ctx.lineTo(s1.x, s1.y);
        ctx.stroke();
        drawArrowHead(ctx, s1, s0, 7.5);
        drawArrowHead(ctx, s0, s1, 7.5);
        ctx.restore();
        const label = formatMeasureValue(m, scene.unit || 'mm', displayUnit);
        drawCalloutPill(ctx, (s0.x + s1.x) / 2, (s0.y + s1.y) / 2 - 12, label, light, m.kind === 'diameter');
      }
    }

    // Pending first measure pick marker
    if (state.tool === 'measure' && state.measurePickA) {
      const gPick = state.measurePickA.group ?? -1;
      const pA = toDisplay(state, state.measurePickA.center || state.measurePickA.hitPoint || state.measurePickA.centroid || state.measurePickA.point, gPick);
      if (state.measurePickA.radius && state.measurePickA.center) {
        drawCircleRing3D(ctx, toDisplay(state, state.measurePickA.center, gPick), state.measurePickA.axisDir || state.measurePickA.normal, state.measurePickA.radius, cam, cssW, cssH, '#38bdf8', [4, 3]);
      }
      const sA = pA ? projectToScreen(pA, cam, cssW, cssH) : null;
      if (sA) {
        ctx.save();
        ctx.fillStyle = '#38bdf8';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sA.x, sA.y, 4.5, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }

    // Live Measure hover preview
    if (state.tool === 'measure' && hoverFeature) {
      const gHover = hoverFeature.group ?? -1;
      if ((hoverFeature.kind === 'circle' || hoverFeature.kind === 'cylinder') && hoverFeature.center && hoverFeature.radius) {
        const hc = toDisplay(state, hoverFeature.center, gHover);
        drawCircleRing3D(ctx, hc, hoverFeature.axisDir || hoverFeature.normal, hoverFeature.radius, cam, cssW, cssH, '#7dd3fc', [4, 3]);
        const sc = projectToScreen(hc, cam, cssW, cssH);
        if (sc) {
          const k = unitScale(scene.unit || 'mm', displayUnit);
          drawCalloutPill(ctx, sc.x, sc.y - 16, `Ø ${formatNum(hoverFeature.diameter * k, 2)} ${displayUnit}`, light, true);
        }
      } else if (hoverFeature.hitPoint) {
        const sh = projectToScreen(toDisplay(state, hoverFeature.hitPoint, gHover), cam, cssW, cssH);
        if (sh) {
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(sh.x, sh.y, 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Live 3D surface-aligned brush/eraser cursor ring
    if ((state.tool === 'brush' || state.tool === 'eraser') && hoverHit) {
      const rWorld = scene.bounds.radius * (state.brushRatio || 0.025);
      const col = state.tool === 'eraser' ? '#f87171' : state.paintColor;
      drawCircleRing3D(ctx, toDisplay(state, hoverHit.point, hoverHit.group), hoverHit.normal, rWorld, cam, cssW, cssH, col);
    }

    // Integrated 3D ViewCube + XYZ triad (bottom-left)
    const upAxis = normUpAxis(state.upAxis);
    const cx = 48, cy = cssH - 48, s = 17, camD = 6.2;
    const projCube = (p) => {
      const px = dot3(p, cam.right);
      const py = dot3(p, cam.up);
      const pz = -dot3(p, cam.forward);
      const k = (s * camD) / (camD - pz);
      return { x: cx + px * k, y: cy - py * k, z: pz };
    };
    const projDisplay = (p) => projCube(displayToModel(p, upAxis));

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 37, 0, Math.PI * 2);
    ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.56)' : 'rgba(16, 19, 28, 0.52)';
    ctx.fill();
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const triadOrigin = [-1.18, -1.18, -1.18];
    const pOrig = projCube(triadOrigin);
    const triadLegs = [
      { label: 'X', tip: [0.35, -1.18, -1.18], c: '#ef5350' },
      { label: 'Y', tip: [-1.18, 0.35, -1.18], c: '#4ade80' },
      { label: 'Z', tip: [-1.18, -1.18, 0.35], c: '#4fa8ff' },
    ].map((leg) => {
      const pTip = projCube(leg.tip);
      return { ...leg, pTip, zMid: (pOrig.z + pTip.z) * 0.5 };
    });

    const drawTriadLeg = (leg, alpha) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = leg.c;
      ctx.lineWidth = 1.65;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pOrig.x, pOrig.y);
      ctx.lineTo(leg.pTip.x, leg.pTip.y);
      ctx.stroke();
      const dx = leg.pTip.x - pOrig.x, dy = leg.pTip.y - pOrig.y;
      const dLen = Math.hypot(dx, dy) || 1;
      const lx = leg.pTip.x + (dx / dLen) * 5.8;
      const ly = leg.pTip.y + (dy / dLen) * 5.8;
      ctx.fillStyle = leg.c;
      ctx.font = '700 8px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(leg.label, lx, ly);
      ctx.restore();
    };

    for (const leg of triadLegs) if (leg.zMid < 0) drawTriadLeg(leg, 0.52);

    const lightDir = norm3([0.38, -0.52, 0.76]);
    const visibleFaces = VIEWCUBE_FACES.map((f) => {
      const zFace = -dot3(displayToModel(f.n, upAxis), cam.forward);
      const quad = [
        projDisplay(add3(f.n, add3(scale3(f.u, -1), scale3(f.v, 1)))),
        projDisplay(add3(f.n, add3(scale3(f.u, 1), scale3(f.v, 1)))),
        projDisplay(add3(f.n, add3(scale3(f.u, 1), scale3(f.v, -1)))),
        projDisplay(add3(f.n, add3(scale3(f.u, -1), scale3(f.v, -1)))),
      ];
      return { f, zFace, quad };
    }).filter((item) => item.zFace > 0.03).sort((a, b) => a.zFace - b.zFace);

    const gizmoHits = { cx, cy, r: 38, faces: [], corners: [] };

    for (const { f, zFace, quad } of visibleFaces) {
      const hot = hoverAxis === f.id;
      const shade = 0.5 + 0.5 * dot3(f.n, lightDir);
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
      ctx.closePath();

      if (hot) {
        ctx.fillStyle = light ? 'rgba(255, 106, 56, 0.28)' : 'rgba(255, 106, 56, 0.34)';
      } else if (light) {
        const l = Math.round(220 + shade * 30);
        ctx.fillStyle = `rgba(${l}, ${Math.min(255, l + 3)}, ${Math.min(255, l + 8)}, 0.92)`;
      } else {
        const l = Math.round(34 + shade * 28);
        ctx.fillStyle = `rgba(${l}, ${l + 4}, ${l + 12}, 0.92)`;
      }
      ctx.fill();
      ctx.strokeStyle = hot
        ? '#ff6a38'
        : (light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.18)');
      ctx.lineWidth = hot ? 1.45 : 0.9;
      ctx.lineJoin = 'round';
      ctx.stroke();

      if (zFace > 0.24) {
        const p0 = projDisplay(f.n);
        const pu = projDisplay(add3(f.n, f.u));
        const pv = projDisplay(add3(f.n, f.v));
        const ux = pu.x - p0.x, uy = pu.y - p0.y;
        const vx = p0.x - pv.x, vy = p0.y - pv.y;
        ctx.save();
        ctx.transform(ux / 18, uy / 18, vx / 18, vy / 18, p0.x, p0.y);
        ctx.fillStyle = hot
          ? (light ? '#c2410c' : '#fff7ed')
          : (light ? 'rgba(15, 23, 42, 0.78)' : 'rgba(226, 232, 240, 0.86)');
        ctx.font = '700 8.2px ui-sans-serif, system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(f.label, 0, 0.4);
        ctx.restore();
      }
      gizmoHits.faces.push({ id: f.id, yaw: f.yaw, pitch: f.pitch, quad });
    }

    for (const c of VIEWCUBE_CORNERS) {
      const pt = projDisplay(c.p);
      if (pt.z < 0.28) continue;
      const hot = hoverAxis === c.id;
      gizmoHits.corners.push({ id: c.id, yaw: c.yaw, pitch: c.pitch, x: pt.x, y: pt.y, r: 6.5 });
      if (hot) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.4, 0, Math.PI * 2);
        ctx.fillStyle = '#ff6a38';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }

    for (const leg of triadLegs) if (leg.zMid >= 0) drawTriadLeg(leg, 0.92);
    ctx.restore();

    // Dimensions pill (bottom-right)
    const dimText = `${formatBounds(scene.bounds, false)} ${scene.unit || 'mm'}`;
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(dimText).width;
    const bx = cssW - tw - 22, by = cssH - 28, bw = tw + 14, bh = 18;
    ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.58)' : 'rgba(18, 21, 30, 0.52)';
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect?.(bx, by, bw, bh, 9) ?? ctx.rect(bx, by, bw, bh);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = light ? 'rgba(20, 28, 44, 0.72)' : 'rgba(226, 232, 240, 0.68)';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(dimText, bx + bw / 2, by + bh / 2 + 0.5);

    ctx.restore();
    return gizmoHits;
  }

  // ---------- 2D Drafting Renderer (DXF / DWG) ----------
  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function adapt2DColor(hex, light) {
    if (!hex) return light ? '#1e293b' : '#dbeafe';
    const [r, g, b] = hexToRgb01(hex);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const cHex = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
    if (light) {
      if (lum > 0.56) {
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (sat < 0.14) {
          // Near-white / light gray -> crisp slate ink on light paper
          const v = Math.max(0.14, 0.85 - lum * 0.72);
          return `#${cHex(v)}${cHex(v * 1.05)}${cHex(v * 1.15)}`;
        }
        // Bright saturated CAD hues (yellow, cyan, mint) -> darken cleanly while preserving hue
        const k = 0.44 / Math.max(lum, 0.01);
        return `#${cHex(r * k)}${cHex(g * k)}${cHex(b * k)}`;
      }
      return hex;
    }
    if (lum < 0.15) {
      // Very dark / black strokes -> lift onto dark drafting canvas
      const lift = 0.34;
      return `#${cHex(r + (1 - r) * lift)}${cHex(g + (1 - g) * lift)}${cHex(b + (1 - b) * lift)}`;
    }
    return hex;
  }

  function lineDashFor2D(lineType) {
    if (!lineType) return null;
    if (Array.isArray(lineType)) return lineType;
    if (lineType === 'dashed') return [6, 4];
    if (lineType === 'center') return [10, 3, 2, 3];
    if (lineType === 'dashdot') return [7, 3, 1.5, 3];
    if (lineType === 'dot') return [1.5, 3.5];
    if (lineType === 'phantom') return [10, 3, 2, 3, 2, 3];
    return null;
  }

  function niceGridStep(targetWorld) {
    const safe = Math.max(1e-6, targetWorld);
    const pow = Math.pow(10, Math.floor(Math.log10(safe)));
    const norm = safe / pow;
    if (norm <= 1.4) return { major: 1 * pow, minor: 0.2 * pow };
    if (norm <= 3.2) return { major: 2 * pow, minor: 0.5 * pow };
    if (norm <= 7) return { major: 5 * pow, minor: 1 * pow };
    return { major: 10 * pow, minor: 2 * pow };
  }

  function compute2DView(scene, state, cssW, cssH) {
    const { bounds } = scene;
    const spanX = Math.max(1e-4, bounds.size[0]);
    const spanY = Math.max(1e-4, bounds.size[1]);
    const isThumb = cssW <= 180 || cssH <= 140;
    const padX = isThumb ? 10 : 28;
    const padTop = isThumb ? 10 : 46;
    const padBottom = isThumb ? 10 : 30;
    const availW = Math.max(32, cssW - padX * 2);
    const availH = Math.max(32, cssH - padTop - padBottom);
    const baseScale = Math.min(availW / spanX, availH / spanY) * state.zoom;
    const cx = cssW / 2 + state.panX;
    const cy = padTop + availH / 2 + state.panY;
    const toScreen = (x, y) => [
      cx + (x - bounds.center[0]) * baseScale,
      cy - (y - bounds.center[1]) * baseScale,
    ];
    const toWorld = (sx, sy) => [
      bounds.center[0] + (sx - cx) / baseScale,
      bounds.center[1] - (sy - cy) / baseScale,
    ];
    return { baseScale, cx, cy, padX, padTop, padBottom, toScreen, toWorld, isThumb };
  }

  function find2DSnap(scene, state, view, sx, sy, radiusPx = 11) {
    const hidden = state.hiddenParts;
    let best = null;
    let bestDist = radiusPx;
    for (const c of scene.cadFeatures?.circles || []) {
      if (hidden?.has(c.part)) continue;
      const [px, py] = view.toScreen(c.center[0], c.center[1]);
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestDist) {
        bestDist = d;
        best = { kind: 'center', wx: c.center[0], wy: c.center[1], sx: px, sy: py, part: c.part };
      }
    }
    for (const edge of scene.edges || []) {
      if (hidden?.has(edge.part) || !edge.points?.length) continue;
      const pts = edge.points;
      // Snap to endpoints and corners (limit dense circle vertices to avoid noise)
      const step = pts.length > 16 ? Math.floor(pts.length / 4) : 1;
      for (let k = 0; k < pts.length; k += step) {
        const [px, py] = view.toScreen(pts[k][0], pts[k][1]);
        const d = Math.hypot(px - sx, py - sy);
        if (d < bestDist) {
          bestDist = d;
          best = { kind: 'vertex', wx: pts[k][0], wy: pts[k][1], sx: px, sy: py, part: edge.part };
        }
      }
    }
    for (const pt of scene.points || []) {
      if (hidden?.has(pt.part)) continue;
      const [px, py] = view.toScreen(pt.x, pt.y);
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestDist) {
        bestDist = d;
        best = { kind: 'vertex', wx: pt.x, wy: pt.y, sx: px, sy: py, part: pt.part };
      }
    }
    return best;
  }

  function draw2DMeasurePill(ctx, x, y, text, light, accent = false) {
    ctx.save();
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const padX = 6, h = 18;
    const w = ctx.measureText(text).width + padX * 2;
    const rx = x - w / 2, ry = y - h / 2;
    ctx.fillStyle = accent
      ? (light ? 'rgba(255, 106, 56, 0.94)' : 'rgba(255, 106, 56, 0.92)')
      : (light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(18, 22, 32, 0.88)');
    ctx.strokeStyle = accent ? 'rgba(255, 255, 255, 0.35)' : (light ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(rx, ry, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = accent ? '#ffffff' : (light ? '#0f172a' : '#e2e8f0');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function render2DScene(canvas, scene, state, cssW, cssH, dpr, { light = false, previewImg = null, hover2D = null, isCapture = false } = {}) {
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return { hitEdges: [], view: null };

    ctx.save();
    ctx.scale(dpr, dpr);
    const bg = ctx.createRadialGradient(cssW * 0.5, cssH * 0.48, 12, cssW * 0.5, cssH * 0.5, Math.max(cssW, cssH) * 0.72);
    if (light) { bg.addColorStop(0, '#f8f9fc'); bg.addColorStop(1, '#e6e9f1'); }
    else { bg.addColorStop(0, '#181c26'); bg.addColorStop(1, '#0e1017'); }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const view = compute2DView(scene, state, cssW, cssH);
    const { baseScale, toScreen, toWorld, isThumb } = view;

    // World-space 1-2-5 CAD grid anchored at (0, 0)
    const { major, minor } = niceGridStep(64 / baseScale);
    const [wx0, wy1] = toWorld(0, 0);
    const [wx1, wy0] = toWorld(cssW, cssH);
    const minX = Math.min(wx0, wx1), maxX = Math.max(wx0, wx1);
    const minY = Math.min(wy0, wy1), maxY = Math.max(wy0, wy1);

    if (!isThumb && minor * baseScale >= 10) {
      ctx.strokeStyle = light ? 'rgba(20, 26, 40, 0.035)' : 'rgba(255, 255, 255, 0.024)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const xStart = Math.floor(minX / minor) * minor;
      const yStart = Math.floor(minY / minor) * minor;
      for (let x = xStart, n = 0; x <= maxX && n < 240; x += minor, n++) {
        const sx = Math.round(toScreen(x, 0)[0]) + 0.5;
        ctx.moveTo(sx, 0); ctx.lineTo(sx, cssH);
      }
      for (let y = yStart, n = 0; y <= maxY && n < 240; y += minor, n++) {
        const sy = Math.round(toScreen(0, y)[1]) + 0.5;
        ctx.moveTo(0, sy); ctx.lineTo(cssW, sy);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = light ? 'rgba(20, 26, 40, 0.075)' : 'rgba(255, 255, 255, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const mxStart = Math.floor(minX / major) * major;
    const myStart = Math.floor(minY / major) * major;
    for (let x = mxStart, n = 0; x <= maxX && n < 120; x += major, n++) {
      const sx = Math.round(toScreen(x, 0)[0]) + 0.5;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, cssH);
    }
    for (let y = myStart, n = 0; y <= maxY && n < 120; y += major, n++) {
      const sy = Math.round(toScreen(0, y)[1]) + 0.5;
      ctx.moveTo(0, sy); ctx.lineTo(cssW, sy);
    }
    ctx.stroke();

    // Subtle origin crosshair at world (0, 0)
    if (!isThumb) {
      const [ox, oy] = toScreen(0, 0);
      if (ox >= -20 && ox <= cssW + 20 && oy >= -20 && oy <= cssH + 20) {
        ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(226, 232, 240, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(ox - 5, oy); ctx.lineTo(ox + 5, oy);
        ctx.moveTo(ox, oy - 5); ctx.lineTo(ox, oy + 5);
        ctx.stroke();
      }
    }

    if (previewImg && previewImg.naturalWidth > 0) {
      const imgScale = Math.min((cssW - 24) / previewImg.naturalWidth, (cssH - 24) / previewImg.naturalHeight) * state.zoom;
      const dw = previewImg.naturalWidth * imgScale, dh = previewImg.naturalHeight * imgScale;
      ctx.drawImage(previewImg, cssW / 2 + state.panX - dw / 2, cssH / 2 + state.panY - dh / 2, dw, dh);
    }

    const hidden = state.hiddenParts;
    const hasSel = state.selectedParts.size > 0;
    const hoveredPart = (!isCapture && !state.dragging && hover2D && hover2D.part >= 0 && state.tool !== 'measure') ? hover2D.part : -1;
    const defaultLineW = isThumb ? 1.0 : Math.min(1.75, Math.max(0.85, 1.05 + Math.log2(Math.max(1, state.zoom)) * 0.14));
    const hitEdges = [];

    if (scene.hasClear) {
      // RS-274X polarity compositing: draw dark & clear items in exact sequence on a scratch layer so %LPC* cleanly subtracts geometry.
      const layerCanvas = document.createElement('canvas');
      layerCanvas.width = pw;
      layerCanvas.height = ph;
      const lctx = layerCanvas.getContext('2d');
      lctx.scale(dpr, dpr);
      lctx.lineCap = 'round';
      lctx.lineJoin = 'round';
      const items = [];
      for (const fill of scene.fills || []) {
        if (!fill.clear && hidden?.has(fill.part)) continue;
        items.push({ kind: 'fill', seq: fill.seq ?? 0, item: fill });
      }
      for (const edge of scene.edges || []) {
        if (!edge.clear && hidden?.has(edge.part)) continue;
        items.push({ kind: 'edge', seq: edge.seq ?? 0, item: edge });
      }
      items.sort((a, b) => a.seq - b.seq);
      for (const entry of items) {
        if (entry.kind === 'fill') {
          const fill = entry.item;
          lctx.save();
          lctx.beginPath();
          for (const ring of fill.rings) {
            for (let k = 0; k < ring.length; k++) {
              const [sx, sy] = toScreen(ring[k][0], ring[k][1]);
              if (k === 0) lctx.moveTo(sx, sy);
              else lctx.lineTo(sx, sy);
            }
            lctx.closePath();
          }
          if (fill.clear) {
            lctx.globalCompositeOperation = 'destination-out';
            lctx.fillStyle = '#000';
            lctx.globalAlpha = 1;
          } else {
            const sel = state.selectedParts.has(fill.part);
            lctx.fillStyle = sel ? '#ff6a38' : adapt2DColor(fill.color, light);
            lctx.globalAlpha = sel ? 0.95 : (hasSel ? (fill.opacity || 0.85) * 0.28 : (fill.opacity || 0.85));
          }
          lctx.fill('evenodd');
          lctx.restore();
        } else {
          const edge = entry.item;
          const screenPts = [];
          let sxMin = Infinity, syMin = Infinity, sxMax = -Infinity, syMax = -Infinity;
          for (let k = 0; k < edge.points.length; k++) {
            const [sx, sy] = toScreen(edge.points[k][0], edge.points[k][1]);
            screenPts.push([sx, sy]);
            if (sx < sxMin) sxMin = sx; if (sx > sxMax) sxMax = sx;
            if (sy < syMin) syMin = sy; if (sy > syMax) syMax = sy;
          }
          if (!isThumb && !edge.clear) hitEdges.push({ part: edge.part, pts: screenPts, minX: sxMin, minY: syMin, maxX: sxMax, maxY: syMax });
          if (sxMax < -16 || sxMin > cssW + 16 || syMax < -16 || syMin > cssH + 16) continue;
          const lw = edge.width > 0 ? Math.max(defaultLineW, Math.min(28, edge.width * baseScale)) : defaultLineW;
          lctx.save();
          lctx.beginPath();
          lctx.moveTo(screenPts[0][0], screenPts[0][1]);
          for (let k = 1; k < screenPts.length; k++) lctx.lineTo(screenPts[k][0], screenPts[k][1]);
          lctx.lineWidth = lw;
          if (edge.clear) {
            lctx.globalCompositeOperation = 'destination-out';
            lctx.strokeStyle = '#000';
            lctx.globalAlpha = 1;
          } else {
            const sel = state.selectedParts.has(edge.part);
            lctx.strokeStyle = sel ? '#ff6a38' : adapt2DColor(edge.color, light);
            lctx.globalAlpha = sel ? 1 : (hasSel ? 0.24 : 0.94);
          }
          lctx.stroke();
          lctx.restore();
        }
      }
      ctx.drawImage(layerCanvas, 0, 0, cssW, cssH);
    } else {
      // 1. Render 2D fills (SOLID / HATCH / Gerber pads & pours) underneath vector strokes
      const fillBatches = new Map();
      for (const fill of scene.fills || []) {
        if (hidden?.has(fill.part)) continue;
        const sel = state.selectedParts.has(fill.part);
        const col = sel ? '#ff6a38' : adapt2DColor(fill.color, light);
        const alpha = sel
          ? Math.min(0.95, (fill.opacity || 0.34) + 0.18)
          : (hasSel ? (fill.opacity || 0.34) * 0.25 : (fill.part === hoveredPart ? Math.min(1, (fill.opacity || 0.34) + 0.12) : (fill.opacity || 0.34)));
        const key = `${col}|${Math.round(alpha * 100)}`;
        let group = fillBatches.get(key);
        if (!group) { group = { col, alpha, fills: [] }; fillBatches.set(key, group); }
        group.fills.push(fill);
      }
      for (const group of fillBatches.values()) {
        ctx.save();
        ctx.fillStyle = group.col;
        ctx.globalAlpha = group.alpha;
        for (const fill of group.fills) {
          ctx.beginPath();
          let sxMin = Infinity, syMin = Infinity, sxMax = -Infinity, syMax = -Infinity;
          let firstRingPts = null;
          for (let ri = 0; ri < fill.rings.length; ri++) {
            const ring = fill.rings[ri];
            const rPts = ri === 0 && !isThumb ? [] : null;
            for (let k = 0; k < ring.length; k++) {
              const [sx, sy] = toScreen(ring[k][0], ring[k][1]);
              if (rPts) rPts.push([sx, sy]);
              if (sx < sxMin) sxMin = sx; if (sx > sxMax) sxMax = sx;
              if (sy < syMin) syMin = sy; if (sy > syMax) syMax = sy;
              if (k === 0) ctx.moveTo(sx, sy);
              else ctx.lineTo(sx, sy);
            }
            if (rPts && rPts.length >= 3) { rPts.push(rPts[0]); firstRingPts = rPts; }
            ctx.closePath();
          }
          if (firstRingPts && hitEdges.length < 4000) {
            hitEdges.push({ part: fill.part, pts: firstRingPts, minX: sxMin, minY: syMin, maxX: sxMax, maxY: syMax });
          }
          if (sxMax < -16 || sxMin > cssW + 16 || syMax < -16 || syMin > cssH + 16) continue;
          ctx.fill('evenodd');
        }
        ctx.restore();
      }

      // 2. Render vector edges with path batching for crispness & speed
      const batches = new Map();
      const selectedEdges = [];
      const hoveredEdges = [];

      for (let i = 0; i < scene.edges.length; i++) {
        const edge = scene.edges[i];
        if (hidden?.has(edge.part)) continue;
        const screenPts = [];
        let sxMin = Infinity, syMin = Infinity, sxMax = -Infinity, syMax = -Infinity;
        for (let k = 0; k < edge.points.length; k++) {
          const [sx, sy] = toScreen(edge.points[k][0], edge.points[k][1]);
          screenPts.push([sx, sy]);
          if (sx < sxMin) sxMin = sx; if (sx > sxMax) sxMax = sx;
          if (sy < syMin) syMin = sy; if (sy > syMax) syMax = sy;
        }
        if (!isThumb) hitEdges.push({ part: edge.part, pts: screenPts, minX: sxMin, minY: syMin, maxX: sxMax, maxY: syMax });
        // Viewport cull completely off-screen edges
        if (sxMax < -16 || sxMin > cssW + 16 || syMax < -16 || syMin > cssH + 16) continue;

        const sel = state.selectedParts.has(edge.part);
        const lw = edge.width > 0 ? Math.max(defaultLineW, Math.min(28, edge.width * baseScale)) : defaultLineW;
        const dash = lineDashFor2D(edge.lineType);
        if (sel) {
          selectedEdges.push({ pts: screenPts, lw, dash, closed: edge.closed });
        } else if (edge.part === hoveredPart) {
          hoveredEdges.push({ pts: screenPts, lw, dash, color: adapt2DColor(edge.color, light), closed: edge.closed });
        } else {
          const col = adapt2DColor(edge.color, light);
          const lwKey = Math.round(lw * 10);
          const dashKey = dash ? dash.join(',') : '';
          const key = `${col}|${lwKey}|${dashKey}`;
          let group = batches.get(key);
          if (!group) { group = { col, lw, dash, items: [] }; batches.set(key, group); }
          group.items.push(screenPts);
        }
      }

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = hasSel ? 0.24 : 0.94;
      for (const group of batches.values()) {
        ctx.strokeStyle = group.col;
        ctx.lineWidth = group.lw;
        ctx.setLineDash(group.dash || []);
        ctx.beginPath();
        for (const pts of group.items) {
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      if (hoveredEdges.length) {
        ctx.save();
        ctx.globalAlpha = 1;
        for (const item of hoveredEdges) {
          ctx.strokeStyle = item.color;
          ctx.lineWidth = item.lw + 0.9;
          ctx.setLineDash(item.dash || []);
          ctx.beginPath();
          ctx.moveTo(item.pts[0][0], item.pts[0][1]);
          for (let k = 1; k < item.pts.length; k++) ctx.lineTo(item.pts[k][0], item.pts[k][1]);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (selectedEdges.length) {
        ctx.save();
        ctx.strokeStyle = '#ff6a38';
        ctx.shadowColor = 'rgba(255, 106, 56, 0.5)';
        ctx.shadowBlur = 7;
        ctx.globalAlpha = 1;
        for (const item of selectedEdges) {
          ctx.lineWidth = Math.max(2.4, item.lw + 1.2);
          ctx.setLineDash(item.dash || []);
          ctx.beginPath();
          ctx.moveTo(item.pts[0][0], item.pts[0][1]);
          for (let k = 1; k < item.pts.length; k++) ctx.lineTo(item.pts[k][0], item.pts[k][1]);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 3. Render POINT entities as crisp + marks
    if (scene.points?.length) {
      ctx.save();
      ctx.lineWidth = 1.1;
      for (const pt of scene.points) {
        if (hidden?.has(pt.part)) continue;
        const [sx, sy] = toScreen(pt.x, pt.y);
        if (sx < -8 || sx > cssW + 8 || sy < -8 || sy > cssH + 8) continue;
        const sel = state.selectedParts.has(pt.part);
        ctx.strokeStyle = sel ? '#ff6a38' : adapt2DColor(pt.color, light);
        ctx.globalAlpha = hasSel && !sel ? 0.28 : 0.92;
        ctx.beginPath();
        ctx.moveTo(sx - 3, sy); ctx.lineTo(sx + 3, sy);
        ctx.moveTo(sx, sy - 3); ctx.lineTo(sx, sy + 3);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Render world-scaled TEXT / MTEXT / ATTRIB with rotation, alignment, multiline, and layer color
    for (const t of scene.texts || []) {
      if (hidden?.has(t.part)) continue;
      const fontPx = (t.height || 2.5) * baseScale;
      if (fontPx < 1.8) continue;
      const [sx, sy] = toScreen(t.x, t.y);
      const margin = Math.max(120, fontPx * t.text.length * 0.7);
      if (sx < -margin || sx > cssW + margin || sy < -margin || sy > cssH + margin) continue;
      const sel = state.selectedParts.has(t.part);
      const sizeAlpha = fontPx < 5.2 ? Math.max(0.28, (fontPx - 1.8) / 3.4) : 1;
      const baseAlpha = hasSel && !sel ? 0.28 : (t.part === hoveredPart ? 1 : 0.93);
      ctx.save();
      ctx.translate(sx, sy);
      if (t.rotation) ctx.rotate(-t.rotation);
      const wf = t.widthFactor && Math.abs(t.widthFactor - 1) > 0.02 ? Math.max(0.4, Math.min(2.5, t.widthFactor)) : 0.92;
      if (wf !== 1) ctx.scale(wf, 1);
      ctx.font = `500 ${fontPx.toFixed(2)}px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      ctx.textAlign = t.hAlign || 'left';
      ctx.textBaseline = t.vAlign || 'alphabetic';
      ctx.fillStyle = sel ? '#ff6a38' : adapt2DColor(t.color, light);
      ctx.globalAlpha = baseAlpha * sizeAlpha;
      const lines = String(t.text).split('\n');
      const lineStep = fontPx * 1.25;
      for (let li = 0; li < lines.length; li++) {
        ctx.fillText(lines[li], 0, li * lineStep);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    // 5. Render 2D Measurements + live measure rubber-band & snap reticle
    const displayUnit = state.measureUnit || scene.unit || 'mm';
    for (const m of state.measurements || []) {
      if (!m.p1 || !m.p2) continue;
      const [ax, ay] = toScreen(m.p1[0], m.p1[1]);
      const [bx, by] = toScreen(m.p2[0], m.p2[1]);
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 5, ny = (dx / len) * 5;
      ctx.save();
      ctx.strokeStyle = '#ff6a38';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.moveTo(ax - nx, ay - ny); ctx.lineTo(ax + nx, ay + ny);
      ctx.moveTo(bx - nx, by - ny); ctx.lineTo(bx + nx, by + ny);
      ctx.stroke();
      ctx.fillStyle = '#ff6a38';
      ctx.beginPath(); ctx.arc(ax, ay, 2.6, 0, Math.PI * 2); ctx.arc(bx, by, 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      draw2DMeasurePill(ctx, (ax + bx) / 2, (ay + by) / 2 - 12, formatMeasureValue(m, scene.unit || 'mm', displayUnit), light, true);
    }

    if (!isCapture && state.tool === 'measure') {
      const snap = hover2D?.snap;
      if (state.measurePickA) {
        const [ax, ay] = toScreen(state.measurePickA[0], state.measurePickA[1]);
        const bx = snap ? snap.sx : (hover2D?.sx ?? ax);
        const by = snap ? snap.sy : (hover2D?.sy ?? ay);
        const wx = snap ? snap.wx : (hover2D?.wx ?? state.measurePickA[0]);
        const wy = snap ? snap.wy : (hover2D?.wy ?? state.measurePickA[1]);
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath(); ctx.arc(ax, ay, 3, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        const dist = Math.hypot(wx - state.measurePickA[0], wy - state.measurePickA[1]);
        if (dist > 1e-6) {
          draw2DMeasurePill(ctx, (ax + bx) / 2, (ay + by) / 2 - 12, formatMeasureValue({ kind: 'distance', value: dist }, scene.unit || 'mm', displayUnit), light, false);
        }
      }
      if (snap) {
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        if (snap.kind === 'center') {
          ctx.beginPath(); ctx.arc(snap.sx, snap.sy, 5.5, 0, Math.PI * 2); ctx.stroke();
        } else {
          ctx.strokeRect(snap.sx - 4.5, snap.sy - 4.5, 9, 9);
        }
        ctx.restore();
      }
    }

    // 6. Highlight region boxes
    for (const box of state.regions) {
      const rx = Math.min(box.x0, box.x1) * cssW, ry = Math.min(box.y0, box.y1) * cssH;
      const rw = Math.abs(box.x1 - box.x0) * cssW, rh = Math.abs(box.y1 - box.y0) * cssH;
      if (rw < 4 || rh < 4) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 106, 56, 0.14)'; ctx.strokeStyle = '#ff6a38';
      ctx.lineWidth = 1.75; ctx.setLineDash([5, 3]);
      ctx.fillRect(rx, ry, rw, rh); ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }

    // 7. Minimal CAD scale bar (bottom-left) & hover coordinate readout (bottom-right)
    if (!isThumb && cssW >= 240 && cssH >= 150) {
      const barPx = major * baseScale;
      const barW = Math.max(28, Math.min(110, barPx));
      const barWorld = barW / baseScale;
      const fmtScale = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, '');
      const scaleText = `${fmtScale(barWorld)} ${scene.unit || 'mm'}`;
      const bx = 12, by = cssH - 12;
      ctx.save();
      ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.45)' : 'rgba(226, 232, 240, 0.45)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(bx, by - 4); ctx.lineTo(bx, by); ctx.lineTo(bx + barW, by); ctx.lineTo(bx + barW, by - 4);
      ctx.stroke();
      ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.62)' : 'rgba(226, 232, 240, 0.62)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(scaleText, bx + 2, by - 4);

      if (!isCapture && hover2D && Number.isFinite(hover2D.wx)) {
        const coord = `${hover2D.wx.toFixed(2)}, ${hover2D.wy.toFixed(2)} ${scene.unit || 'mm'}`;
        const layerLabel = hover2D.part >= 0 && scene.parts[hover2D.part] ? ` · ${scene.parts[hover2D.part].name}` : '';
        const txt = `${coord}${layerLabel}`;
        ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(txt).width + 12;
        const px = cssW - tw - 10, py = cssH - 26;
        ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.84)' : 'rgba(16, 19, 28, 0.78)';
        ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(px, py, tw, 18, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, px + 6, py + 9.5);
      }
      ctx.restore();
    }

    ctx.restore();
    return { hitEdges, view };
  }

  // ---------- Viewport Widget ----------
  function createViewport({ uri, name, formatOverride = '', size, compact = false, onMarkup, onAttachView, onAnswerSelection }) {
    const root = el('div', `cad-viewport is-loading${compact ? ' is-compact' : ''}`);
    const stage = el('div', 'cad-stage is-loading');
    const canvas = document.createElement('canvas');
    canvas.className = 'cad-canvas';
    canvas.setAttribute('aria-label', `Interactive CAD preview of ${name}`);
    const overlay = document.createElement('canvas');
    overlay.className = 'cad-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    const status = el('div', 'cad-status is-loading', 'Loading CAD model…');

    const hud = el('div', 'cad-hud');
    const hudLeft = el('div', 'cad-hud-group cad-hud-seg');
    hudLeft.hidden = true;
    const hudRight = el('div', 'cad-hud-group');
    hud.append(hudLeft, hudRight);

    const toolDrawer = el('div', 'cad-tool-drawer');
    toolDrawer.hidden = true;

    const assemblyMenu = el('div', 'cad-assembly-menu');
    assemblyMenu.hidden = true;
    assemblyMenu.setAttribute('role', 'menu');

    const footer = el('div', 'cad-footer');
    const partsBar = el('div', 'cad-parts');
    const selActions = el('div', 'cad-sel-actions');
    selActions.hidden = true;
    const attachViewBtn = el('button', 'cad-attach-btn', 'Attach 3D view');
    attachViewBtn.type = 'button';
    attachViewBtn.hidden = true;
    const askBtn = el('button', 'cad-ask-btn', 'Ask about selection');
    askBtn.type = 'button';
    const clearBtn = el('button', 'cad-clear-btn', 'Clear');
    clearBtn.type = 'button';
    selActions.append(attachViewBtn, askBtn, clearBtn);
    footer.append(partsBar, selActions);

    stage.append(canvas, overlay, status, hud, toolDrawer, assemblyMenu);
    root.append(stage, footer);

    const state = {
      yaw: PRESET_VIEWS.iso.yaw,
      pitch: PRESET_VIEWS.iso.pitch,
      zoom: 1,
      panX: 0,
      panY: 0,
      renderMode: 'studio',
      upAxis: defaultUpAxis(),
      tool: 'orbit', // 'orbit' | 'brush' | 'fill' | 'eraser' | 'measure'
      regionTool: false,
      dragging: false,
      selectedParts: new Set(),
      hiddenParts: new Set(),
      regions: [],
      paintColor: PAINT_SWATCHES[0].hex,
      brushRatio: 0.028,
      smartFillAngle: 15,
      edgeDetection: true,
      fillPaint: null,
      paintVersion: 0,
      brushStrokes: [],
      decalVersion: 0,
      filledFaces: [],
      undoStack: [],
      measurements: [],
      measurePickA: null,
      measureUnit: 'mm',
      panel: null, // 'section' | 'explode' controls drawer
      section: { on: false, axis: 'y', sign: 1, offset: 0, ready: false },
      explode: { on: false, axis: '', amount: 1 },
      explodeOffsets: null,
      explodeVersion: 0,
      explodeShadows: null,
      frame: null,
    };

    let scene = null;
    let previewImg = null;
    let webGpuCtx = null;
    let glRenderer = null;
    let lastCam = null;
    let last2DHit = { hitEdges: [], view: null };
    let hover2D = null;
    let gizmoHits = null;
    let hoverAxis = '';
    let hoverHit = null;
    let hoverFeature = null;
    let assemblyBtn = null;
    let assemblyCountEl = null;
    let partCtxMenu = null;
    let syncPartVisibilityUi = () => {};
    let anim = null;
    let explodeAnim = null;
    let viewBtns = {};
    let disposed = false;
    let raf = 0;

    const isLight = () => document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');

    const setAssemblyOpen = (open) => {
      assemblyMenu.hidden = !open;
      if (assemblyBtn) {
        assemblyBtn.setAttribute('aria-expanded', String(open));
        assemblyBtn.classList.toggle('is-open', open);
      }
    };

    const pushUndo = () => {
      if (!state.fillPaint) return;
      state.undoStack.push({
        fillPaint: new Float32Array(state.fillPaint),
        brushStrokes: state.brushStrokes.slice(),
        filledFaces: state.filledFaces.slice(),
      });
      if (state.undoStack.length > 25) state.undoStack.shift();
    };

    const hasAnnotations = () => state.brushStrokes.length > 0 || state.filledFaces.length > 0 || state.measurements.length > 0;

    const syncSelectionUi = () => {
      assemblyMenu.querySelectorAll('.cad-part-chip').forEach((chip) => {
        chip.setAttribute('aria-pressed', String(state.selectedParts.has(Number(chip.dataset.part))));
      });
      if (assemblyBtn && assemblyCountEl && scene) {
        const total = scene.parts.length;
        const sel = state.selectedParts.size;
        assemblyCountEl.textContent = sel > 0 ? `${sel}/${total}` : String(total);
        assemblyBtn.classList.toggle('has-selection', sel > 0);
      }
      const annCount = state.brushStrokes.length + state.filledFaces.length + state.measurements.length;
      const count = state.selectedParts.size + state.regions.length + annCount;
      selActions.hidden = count === 0;
      attachViewBtn.hidden = !(onAttachView && annCount > 0);
      attachViewBtn.textContent = scene?.mode === '2d' ? 'Attach 2D view' : 'Attach 3D view';
      if (count > 0) {
        const bits = [];
        if (state.selectedParts.size) bits.push(`${state.selectedParts.size} ${scene?.mode === '2d' ? 'layer' : 'part'}${state.selectedParts.size === 1 ? '' : 's'}`);
        if (state.brushStrokes.length || state.filledFaces.length) bits.push('3D paint');
        if (state.measurements.length) bits.push(`${state.measurements.length} meas.`);
        if (state.regions.length) bits.push(`${state.regions.length} area`);
        askBtn.textContent = `Ask about ${bits.join(' + ')}`;
      }
    };

    const explodeChanged = () => {
      state.explodeVersion += 1;
      const o = state.explodeOffsets;
      state.frame = o ? explodedFrame(scene, o) : null;
      state.explodeShadows = o ? explodedShadows(scene, o, state.upAxis) : null;
    };

    const draw = () => {
      raf = 0;
      if (disposed || !scene) return;
      let more = false;
      if (anim) {
        const t = Math.min(1, (performance.now() - anim.t0) / anim.dur);
        const e = 1 - Math.pow(1 - t, 3);
        state.yaw = anim.from.yaw + (anim.to.yaw - anim.from.yaw) * e;
        state.pitch = anim.from.pitch + (anim.to.pitch - anim.from.pitch) * e;
        state.zoom = anim.from.zoom + (anim.to.zoom - anim.from.zoom) * e;
        state.panX = anim.from.panX + (anim.to.panX - anim.from.panX) * e;
        state.panY = anim.from.panY + (anim.to.panY - anim.from.panY) * e;
        if (t >= 1) anim = null;
        else more = true;
      }
      if (explodeAnim) {
        const t = Math.min(1, (performance.now() - explodeAnim.t0) / explodeAnim.dur);
        // Explosions burst out and settle; collapsing eases both ends so parts click back together.
        const e = explodeAnim.collapse ? (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) : 1 - Math.pow(1 - t, 4);
        const { from, to } = explodeAnim;
        const out = state.explodeOffsets?.length === to.length ? state.explodeOffsets : new Float32Array(to.length);
        for (let i = 0; i < to.length; i++) out[i] = from[i] + (to[i] - from[i]) * e;
        state.explodeOffsets = out;
        if (t >= 1) {
          if (explodeAnim.collapse) state.explodeOffsets = null;
          explodeAnim = null;
        } else more = true;
        explodeChanged();
      }
      if (more) raf = requestAnimationFrame(draw);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(160, Math.round(rect.width || (compact ? 420 : 780)));
      const h = Math.max(140, Math.round(rect.height || (compact ? 250 : 480)));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const light = isLight();

      if (scene.mode === '3d') {
        if (!glRenderer) {
          glRenderer = (webGpuCtx ? createWebGPURenderer(canvas, webGpuCtx) : null) || createWebGLRenderer(canvas);
          syncViewButtons();
        }
        if (glRenderer) {
          lastCam = glRenderer.render(scene, state, w, h, dpr, light);
          gizmoHits = draw3DOverlay(overlay, scene, state, lastCam, w, h, dpr, { light: light || state.renderMode === 'hairline', hoverAxis, hoverHit, hoverFeature });
          overlay.hidden = false;
        } else {
          status.hidden = false;
          status.textContent = '3D preview needs WebGL or WebGPU.';
        }
      } else {
        overlay.hidden = true;
        gizmoHits = null;
        last2DHit = render2DScene(canvas, scene, state, w, h, dpr, { light, previewImg, hover2D });
      }
    };
    const schedule = () => { if (!raf && !disposed) raf = requestAnimationFrame(draw); };

    const shortestAngle = (from, to) => {
      let d = (to - from) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      return from + d;
    };

    const animateView = (targetSpec) => {
      const target = typeof targetSpec === 'string' ? PRESET_VIEWS[targetSpec] : targetSpec;
      if (!target) return;
      const toYaw = shortestAngle(state.yaw, target.yaw);
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        state.yaw = target.yaw; state.pitch = target.pitch; state.zoom = 1; state.panX = 0; state.panY = 0;
        schedule();
        return;
      }
      anim = {
        t0: performance.now(), dur: 240,
        from: { yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, panX: state.panX, panY: state.panY },
        to: { yaw: toYaw, pitch: target.pitch, zoom: 1, panX: 0, panY: 0 },
      };
      schedule();
    };

    const metadata = () => {
      if (!scene) return null;
      const selectedNames = [...state.selectedParts].map((i) => scene.parts[i]?.name).filter(Boolean);
      const deg = (r) => `${Math.round((r * 180) / Math.PI)}°`;
      const displayUnit = state.measureUnit || scene.unit || 'mm';
      const section = state.section.on
        ? `${state.section.axis.toUpperCase()} = ${formatNum(state.section.offset * unitScale(scene.unit || 'mm', displayUnit), 2)} ${displayUnit}, ${state.section.sign > 0 ? '+' : '−'}${state.section.axis.toUpperCase()} side removed`
        : '';
      const exploded = state.explode.on ? `along ${state.explode.axis.toUpperCase()} at ${Math.round(state.explode.amount * 100)}%` : '';
      const view = scene.mode === '3d'
        ? `yaw ${deg(state.yaw)}, pitch ${deg(state.pitch)}, zoom ${state.zoom.toFixed(1)}x (${state.renderMode})${section ? `, section ${section}` : ''}${exploded ? `, exploded ${exploded}` : ''}`
        : `2D zoom ${state.zoom.toFixed(1)}x`;
      const k = unitScale(scene.unit || 'mm', displayUnit);
      const measurements = state.measurements.map((m) => ({
        kind: m.kind,
        label: m.label,
        text: formatMeasureValue(m, scene.unit || 'mm', displayUnit),
        value: Number((m.value * k).toFixed(3)),
        unit: displayUnit,
        ...(m.radius ? { radius: Number((m.radius * k).toFixed(3)) } : {}),
        ...(m.angle != null ? { angle: Number(m.angle.toFixed(1)) } : {}),
      }));
      const paintedRegions = [];
      for (const s of state.brushStrokes) {
        const c = s.center || [0, 0, 0];
        paintedRegions.push({
          tool: 'brush',
          color: colorName(s.color),
          parts: [...s.partNames],
          center: c.map((n) => Number((n * k).toFixed(2))),
          unit: displayUnit,
        });
      }
      for (const f of state.filledFaces) {
        paintedRegions.push({
          tool: 'fill',
          color: colorName(f.color),
          parts: f.partName ? [f.partName] : [],
          triCount: f.triCount,
        });
      }
      return {
        format: scene.format,
        mode: scene.mode,
        unit: displayUnit,
        view,
        selectedParts: selectedNames,
        regionCount: state.regions.length,
        bounds: `${formatBounds(scene.bounds, scene.mode === '2d')} ${scene.unit || 'mm'}`,
        partCount: scene.parts.length,
        triCount: scene.stats.triangles,
        edgeCount: scene.stats.edges,
        renderer: glRenderer?.backend || (scene.mode === '3d' ? 'WebGL' : '2D'),
        measurements,
        paintedRegions,
        ...(section ? { section } : {}),
        ...(exploded ? { exploded } : {}),
      };
    };

    const captureView = async () => {
      if (!scene) return null;
      const w = 1280, h = 800;
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      const ctx = out.getContext('2d');
      if (scene.mode === '3d') {
        const tmpGl = document.createElement('canvas');
        const tmpOv = document.createElement('canvas');
        const renderer = createWebGLRenderer(tmpGl);
        if (renderer) {
          const snapState = { ...state, dragging: false, tool: 'orbit', measurePickA: null, panel: null };
          const cam = renderer.render(scene, snapState, w, h, 1, isLight());
          draw3DOverlay(tmpOv, scene, snapState, cam, w, h, 1, { light: isLight() || snapState.renderMode === 'hairline' });
          ctx.drawImage(tmpGl, 0, 0);
          ctx.drawImage(tmpOv, 0, 0);
          renderer.dispose();
        }
      } else {
        render2DScene(out, scene, { ...state, dragging: false }, w, h, 1, { light: isLight(), previewImg, isCapture: true });
      }
      return { dataUrl: out.toDataURL('image/png'), width: w, height: h, cad: metadata() };
    };

    const hudBtn = (iconSvg, title, onClick) => {
      const b = el('button', 'cad-hud-btn is-icon');
      b.type = 'button';
      b.innerHTML = iconSvg;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', (event) => { event.stopPropagation(); onClick(b); });
      return b;
    };

    // ---- Section view + exploded view + viewer settings ----
    const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const cameraDir = () => displayToModel([Math.sin(state.yaw) * Math.cos(state.pitch), -Math.cos(state.yaw) * Math.cos(state.pitch), Math.sin(state.pitch)], state.upAxis);
    const caps = () => glRenderer?.caps || { section: true, explode: true };

    const syncViewButtons = () => {
      const sec = viewBtns.section, exp = viewBtns.explode, cfg = viewBtns.settings;
      if (sec) {
        const ok = caps().section;
        sec.disabled = !ok;
        sec.setAttribute('aria-pressed', String(state.section.on));
        const tip = !ok ? 'Section view needs WebGL2 or WebGPU' : state.section.on ? 'Section view (on) — click to edit or turn off' : 'Section view — cut the model with a hatched plane';
        sec.title = tip; sec.setAttribute('aria-label', tip);
      }
      if (exp) {
        const ok = caps().explode && (scene ? explodeGroups(scene).active > 1 : true);
        exp.disabled = !ok;
        exp.setAttribute('aria-pressed', String(state.explode.on));
        const tip = !ok ? 'Exploded view needs a model with more than one part' : state.explode.on ? 'Exploded view (on) — click to edit or collapse' : 'Exploded view — pull the parts apart along X, Y, or Z';
        exp.title = tip; exp.setAttribute('aria-label', tip);
      }
      if (cfg) {
        cfg.setAttribute('aria-pressed', String(state.panel === 'settings'));
        const tip = `Viewer settings — ${MODE_LABELS[state.renderMode] || 'Studio'} · ${state.upAxis.toUpperCase()} up`;
        cfg.title = tip; cfg.setAttribute('aria-label', tip);
      }
      if (viewBtns.renderMode) {
        const b = viewBtns.renderMode;
        const tip = `Shading: ${MODE_LABELS[state.renderMode]} (click to cycle Studio / Clay / X-Ray / Wireframe / Hairline)`;
        b.innerHTML = CAD_ICONS[state.renderMode];
        b.title = tip;
        b.setAttribute('aria-label', tip);
      }
    };

    const setRenderMode = (mode) => {
      if (!RENDER_MODES.includes(mode)) return;
      state.renderMode = mode;
      syncViewButtons();
      if (state.panel === 'settings') buildToolDrawer();
      schedule();
    };

    const setUpAxis = (axis) => {
      const next = normUpAxis(axis);
      if (state.upAxis === next) {
        syncViewButtons();
        if (state.panel === 'settings') buildToolDrawer();
        return;
      }
      state.upAxis = next;
      anim = null;
      if (scene && state.explode.on) {
        explodeAnim = null;
        state.explodeOffsets = explodeOffsetsFor(scene, state.explode.axis, state.explode.amount, state.upAxis);
        explodeChanged();
      }
      syncViewButtons();
      if (state.panel === 'settings') buildToolDrawer();
      schedule();
    };

    const setSectionAxis = (axis) => {
      const a = AXIS_INDEX[axis];
      state.section.axis = axis;
      state.section.offset = scene.bounds.center[a];
      state.section.sign = cameraDir()[a] >= 0 ? 1 : -1; // cut away the half facing the camera
    };

    const setSection = (on, opts = {}) => {
      if (!scene || scene.mode !== '3d') return;
      if (on && !state.section.ready) {
        const stack = AXIS_INDEX[autoExplodeAxis(scene)];
        const dir = cameraDir();
        const others = [0, 1, 2].filter((a) => a !== stack);
        setSectionAxis('xyz'[Math.abs(dir[others[0]]) >= Math.abs(dir[others[1]]) ? others[0] : others[1]]);
        state.section.ready = true;
      }
      if (opts.axis) setSectionAxis(opts.axis);
      if (Number.isFinite(opts.offset)) state.section.offset = opts.offset;
      if (opts.sign) state.section.sign = opts.sign < 0 ? -1 : 1;
      state.section.on = !!on;
      if (!on && state.panel === 'section') state.panel = null;
      syncViewButtons();
      buildToolDrawer();
      schedule();
    };

    const animateExplode = (from, to, collapse, duration = 0) => {
      if (reducedMotion()) {
        explodeAnim = null;
        state.explodeOffsets = collapse ? null : to;
        explodeChanged();
        schedule();
        return;
      }
      explodeAnim = { t0: performance.now(), dur: duration || (collapse ? 720 : 1050), from, to, collapse };
      schedule();
    };

    const setExplode = (on, opts = {}) => {
      if (!scene || scene.mode !== '3d') return;
      if (opts.axis) state.explode.axis = opts.axis;
      if (!state.explode.axis) state.explode.axis = autoExplodeAxis(scene);
      if (Number.isFinite(opts.amount)) state.explode.amount = Math.max(0, Math.min(1.5, opts.amount));
      const G = explodeGroups(scene);
      const current = state.explodeOffsets ? new Float32Array(state.explodeOffsets) : new Float32Array(G.count * 3);
      state.explode.on = !!on;
      if (on) {
        const to = explodeOffsetsFor(scene, state.explode.axis, state.explode.amount, state.upAxis);
        if (opts.instant) {
          explodeAnim = null;
          state.explodeOffsets = to;
          explodeChanged();
        } else animateExplode(opts.replay ? new Float32Array(to.length) : current, to, false, opts.duration);
      } else {
        if (state.panel === 'explode') state.panel = null;
        animateExplode(current, new Float32Array(current.length), true, opts.duration);
      }
      syncViewButtons();
      if (!opts.instant && !opts.replay) buildToolDrawer();
      schedule();
    };

    // Off → on with controls; on but hidden → show controls; on with controls → off.
    const toggleView = (kind) => {
      if (kind === 'settings') {
        state.panel = state.panel === 'settings' ? null : 'settings';
        syncViewButtons();
        buildToolDrawer();
        schedule();
        return;
      }
      const on = kind === 'section' ? state.section.on : state.explode.on;
      if (on && state.panel !== kind) {
        state.panel = kind;
        syncViewButtons();
        buildToolDrawer();
        schedule();
        return;
      }
      if (!on) state.panel = kind;
      if (kind === 'section') setSection(!on);
      else setExplode(!on);
    };

    const drawerHead = (label) => {
      const head = el('div', 'cad-drawer-row');
      head.append(el('span', 'cad-drawer-label', label));
      const done = el('button', 'cad-drawer-mini', 'Done');
      done.type = 'button';
      done.title = 'Hide these controls and keep the view';
      done.addEventListener('click', (e) => {
        e.stopPropagation();
        const button = viewBtns[state.panel];
        state.panel = null;
        syncViewButtons();
        buildToolDrawer();
        button?.focus();
        schedule();
      });
      head.append(done);
      return head;
    };
    const drawerPill = (label, title, onClick) => {
      const b = el('button', 'cad-drawer-pill', label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      return b;
    };

    const axisPills = (current, onPick, hintAxis = '', opts = {}) => {
      const row = el('div', 'cad-axis-pills');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', opts.ariaLabel || (hintAxis ? 'Explode direction' : 'Section plane normal'));
      const hintLabel = opts.hintLabel || 'auto';
      for (const axis of ['x', 'y', 'z']) {
        const b = el('button', 'cad-drawer-pill cad-axis-pill');
        b.type = 'button';
        b.dataset.axis = axis;
        b.setAttribute('aria-pressed', String(current === axis));
        const dot = el('i', 'cad-axis-dot');
        dot.style.background = AXIS_COLORS[axis];
        b.append(dot, el('span', '', axis.toUpperCase()));
        if (hintAxis === axis) {
          b.append(el('span', 'cad-axis-auto', hintLabel));
          b.title = opts.hintTitle ? opts.hintTitle(axis) : `${axis.toUpperCase()} — best fit for this assembly`;
        } else b.title = axis.toUpperCase();
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          onPick(axis);
          toolDrawer.querySelector(`.cad-axis-pill[data-axis="${axis}"]`)?.focus();
        });
        row.append(b);
      }
      return row;
    };

    const buildViewPanel = () => {
      const unit = scene.unit || 'mm';
      if (state.panel === 'settings') {
        const saved = defaultUpAxis();
        toolDrawer.append(drawerHead('Viewer settings'));
        toolDrawer.append(el('div', 'cad-drawer-label', 'Render style'));
        const modeGrid = el('div', 'cad-drawer-pills is-3');
        modeGrid.setAttribute('role', 'group');
        modeGrid.setAttribute('aria-label', 'Render style');
        for (const [id, label] of [['studio', 'Studio'], ['hairline', 'Hairline'], ['clay', 'Clay'], ['xray', 'X-Ray'], ['wireframe', 'Wire']]) {
          const b = drawerPill(label, `${MODE_LABELS[id]} rendering`, () => {
            setRenderMode(id);
            toolDrawer.querySelector(`[data-render-mode="${id}"]`)?.focus();
          });
          b.dataset.renderMode = id;
          b.setAttribute('aria-pressed', String(state.renderMode === id));
          modeGrid.append(b);
        }
        toolDrawer.append(modeGrid);
        toolDrawer.append(el('div', 'cad-drawer-label', 'Height axis (up)'));
        toolDrawer.append(axisPills(state.upAxis, (axis) => setUpAxis(axis), saved, {
          ariaLabel: 'Height axis',
          hintLabel: 'def',
          hintTitle: (a) => `${a.toUpperCase()} — saved default height axis`,
        }));
        const isDefault = state.upAxis === saved;
        const canOpenAll = typeof window.CLANKER_OPEN_SETTINGS === 'function';
        const acts = el('div', canOpenAll ? 'cad-drawer-pills' : 'cad-drawer-pills is-1');
        const saveBtn = drawerPill(
          isDefault ? 'Default' : 'Set default',
          isDefault ? `${state.upAxis.toUpperCase()} is already the default height axis` : `Use ${state.upAxis.toUpperCase()} as the default height axis in Clanker Controller`,
          () => {
            window.CAD_UP_AXIS = state.upAxis;
            window.dispatchEvent(new CustomEvent('cad-up-axis-save', { detail: { axis: state.upAxis } }));
            buildToolDrawer();
            toolDrawer.querySelector('[data-action="save-up-axis"]')?.focus();
          },
        );
        saveBtn.dataset.action = 'save-up-axis';
        saveBtn.disabled = isDefault;
        acts.append(saveBtn);
        if (canOpenAll) {
          const allBtn = drawerPill('All settings', 'Open Clanker Controller settings', () => {
            window.CLANKER_OPEN_SETTINGS('look', '.cad-axis-picker');
          });
          allBtn.dataset.action = 'open-settings';
          acts.append(allBtn);
        }
        toolDrawer.append(acts);
        toolDrawer.append(el('div', 'cad-drawer-hint', 'Turns floor, lighting, and ViewCube.'));
        return;
      }
      if (state.panel === 'section') {
        const sec = state.section;
        const a = AXIS_INDEX[sec.axis];
        toolDrawer.append(drawerHead('Section view'));
        toolDrawer.append(axisPills(sec.axis, (axis) => setSection(true, { axis })));
        const lo = scene.bounds.min[a], hi = scene.bounds.max[a];
        const span = Math.max(1e-9, hi - lo);
        const row = el('div', 'cad-drawer-slider-row');
        const val = el('span', 'cad-drawer-val', `${formatNum(sec.offset, 1)} ${unit}`);
        const rng = document.createElement('input');
        rng.type = 'range'; rng.min = '0'; rng.max = '1000'; rng.step = '1';
        rng.className = 'cad-section-range';
        rng.setAttribute('aria-label', `Cut position along ${sec.axis.toUpperCase()}`);
        rng.value = String(Math.round(((sec.offset - lo) / span) * 1000));
        const moveCut = (offset) => {
          sec.offset = offset;
          const label = `${formatNum(offset, 1)} ${unit}`;
          val.textContent = label;
          rng.setAttribute('aria-valuetext', label);
          schedule();
        };
        rng.setAttribute('aria-valuetext', val.textContent);
        rng.addEventListener('input', () => moveCut(lo + (Number(rng.value) / 1000) * span));
        row.append(el('span', 'cad-drawer-label', sec.axis.toUpperCase()), rng, val);
        toolDrawer.append(row);
        const acts = el('div', 'cad-drawer-pills is-3');
        const flip = drawerPill('Flip', 'Keep the other side of the cut', () => { sec.sign = -sec.sign; schedule(); });
        flip.dataset.action = 'section-flip';
        acts.append(
          flip,
          drawerPill('Center', 'Move the cut to the middle of the model', () => {
            rng.value = '500';
            moveCut(scene.bounds.center[a]);
          }),
          drawerPill('Off', 'Remove the section cut', () => { setSection(false); viewBtns.section.focus(); }),
        );
        toolDrawer.append(acts);
        toolDrawer.append(el('div', 'cad-drawer-hint', 'Hatched faces are cut material.'));
        return;
      }
      const ex = state.explode;
      toolDrawer.append(drawerHead('Exploded view'));
      toolDrawer.append(axisPills(ex.axis, (axis) => setExplode(true, { axis }), autoExplodeAxis(scene)));
      const row = el('div', 'cad-drawer-slider-row');
      const val = el('span', 'cad-drawer-val', `${Math.round(ex.amount * 100)}%`);
      const rng = document.createElement('input');
      rng.type = 'range'; rng.min = '0'; rng.max = '150'; rng.step = '1';
      rng.className = 'cad-explode-range';
      rng.setAttribute('aria-label', 'Explode distance');
      rng.value = String(Math.round(ex.amount * 100));
      rng.setAttribute('aria-valuetext', val.textContent);
      rng.addEventListener('input', () => {
        val.textContent = `${rng.value}%`;
        rng.setAttribute('aria-valuetext', val.textContent);
        setExplode(true, { amount: Number(rng.value) / 100, instant: true });
      });
      row.append(el('span', 'cad-drawer-label', 'Spread'), rng, val);
      toolDrawer.append(row);
      const acts = el('div', 'cad-drawer-pills');
      acts.append(
        drawerPill('Replay', 'Play the explosion again', () => setExplode(true, { replay: true })),
        drawerPill('Collapse', 'Animate back to the assembly', () => { setExplode(false); viewBtns.explode.focus(); }),
      );
      toolDrawer.append(acts);
      const G = explodeGroups(scene);
      toolDrawer.append(el('div', 'cad-drawer-hint', `${G.active.toLocaleString('en-US')} ${G.byShell ? 'shells' : 'parts'} · measurements use assembled positions.`));
    };

    const buildToolDrawer = () => {
      toolDrawer.replaceChildren();
      const allow2dMeasure = scene?.mode === '2d' && state.tool === 'measure';
      if (!scene || (!allow2dMeasure && (scene.mode !== '3d' || (state.tool === 'orbit' && !state.panel)))) {
        toolDrawer.hidden = true;
        return;
      }
      toolDrawer.hidden = false;
      toolDrawer.style.top = `${Math.max(44, (hud.offsetTop || 10) + (hud.offsetHeight || 28) + 6)}px`;
      toolDrawer.dataset.panel = state.panel || state.tool;
      if (state.panel) {
        buildViewPanel();
        return;
      }

      if (state.tool === 'brush' || state.tool === 'fill' || state.tool === 'eraser') {
        const head = el('div', 'cad-drawer-row');
        head.append(el('span', 'cad-drawer-label', state.tool === 'brush' ? '3D Brush' : state.tool === 'fill' ? 'Smart Fill' : 'Eraser'));
        const closeD = el('button', 'cad-drawer-mini', 'Done');
        closeD.type = 'button';
        closeD.addEventListener('click', (e) => { e.stopPropagation(); setTool('orbit'); });
        head.append(closeD);
        toolDrawer.append(head);

        if (state.tool !== 'eraser') {
          const swRow = el('div', 'cad-swatches');
          for (const sw of PAINT_SWATCHES) {
            const b = el('button', 'cad-swatch');
            b.type = 'button';
            b.style.background = sw.hex;
            b.title = sw.name;
            b.setAttribute('aria-pressed', String(state.paintColor === sw.hex));
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              state.paintColor = sw.hex;
              swRow.querySelectorAll('.cad-swatch').forEach((n) => n.setAttribute('aria-pressed', String(n === b)));
            });
            swRow.append(b);
          }
          toolDrawer.append(swRow);
        }

        if (state.tool === 'brush' || state.tool === 'eraser') {
          const szRow = el('div', 'cad-drawer-slider-row');
          const rMm = (scene.bounds.radius * state.brushRatio).toFixed(1);
          const lbl = el('span', 'cad-drawer-label', `Size`);
          const val = el('span', 'cad-drawer-val', `${rMm} ${scene.unit || 'mm'}`);
          const rng = document.createElement('input');
          rng.type = 'range'; rng.min = '8'; rng.max = '85'; rng.step = '1';
          rng.value = String(Math.round(state.brushRatio * 1000));
          rng.addEventListener('input', () => {
            state.brushRatio = Number(rng.value) / 1000;
            val.textContent = `${(scene.bounds.radius * state.brushRatio).toFixed(1)} ${scene.unit || 'mm'}`;
            schedule();
          });
          szRow.append(lbl, rng, val);
          toolDrawer.append(szRow);
        }

        if (state.tool === 'fill') {
          const modeRow = el('div', 'cad-drawer-pills');
          const mkMode = (label, val) => {
            const b = el('button', 'cad-drawer-pill', label);
            b.type = 'button';
            b.setAttribute('aria-pressed', String(state.edgeDetection === val));
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              state.edgeDetection = val;
              buildToolDrawer();
            });
            return b;
          };
          modeRow.append(mkMode('Edge detection', true), mkMode('Same color', false));
          toolDrawer.append(modeRow);

          if (state.edgeDetection) {
            const angRow = el('div', 'cad-drawer-slider-row');
            const val = el('span', 'cad-drawer-val', `${state.smartFillAngle}°`);
            const rng = document.createElement('input');
            rng.type = 'range'; rng.min = '0'; rng.max = '80'; rng.step = '1';
            rng.value = String(state.smartFillAngle);
            rng.addEventListener('input', () => {
              state.smartFillAngle = Number(rng.value);
              val.textContent = `${state.smartFillAngle}°`;
            });
            angRow.append(el('span', 'cad-drawer-label', 'Angle'), rng, val);
            toolDrawer.append(angRow);
          }
        }

        const actRow = el('div', 'cad-drawer-actions');
        const undoBtn = el('button', 'cad-drawer-mini', 'Undo');
        undoBtn.type = 'button';
        undoBtn.disabled = !state.undoStack.length;
        undoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const prev = state.undoStack.pop();
          if (!prev) return;
          state.fillPaint = prev.fillPaint;
          state.brushStrokes = prev.brushStrokes;
          state.filledFaces = prev.filledFaces;
          state.paintVersion += 1;
          state.decalVersion += 1;
          syncSelectionUi();
          buildToolDrawer();
          schedule();
        });
        const eraseAllBtn = el('button', 'cad-drawer-mini', 'Erase all');
        eraseAllBtn.type = 'button';
        eraseAllBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!state.brushStrokes.length && !state.filledFaces.length) return;
          pushUndo();
          state.fillPaint?.fill(0);
          state.brushStrokes = [];
          state.filledFaces = [];
          state.paintVersion += 1;
          state.decalVersion += 1;
          syncSelectionUi();
          buildToolDrawer();
          schedule();
        });
        actRow.append(undoBtn, eraseAllBtn);
        toolDrawer.append(actRow);
        toolDrawer.append(el('div', 'cad-drawer-hint', 'Right-drag to orbit · Scroll to zoom'));
        return;
      }

      if (state.tool === 'measure') {
        const head = el('div', 'cad-drawer-row');
        head.append(el('span', 'cad-drawer-label', 'Measure'));
        const unitBtn = el('button', 'cad-drawer-mini', state.measureUnit);
        unitBtn.type = 'button';
        unitBtn.title = 'Toggle mm / in';
        unitBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.measureUnit = state.measureUnit === 'mm' ? 'in' : 'mm';
          buildToolDrawer();
          schedule();
        });
        head.append(unitBtn);
        toolDrawer.append(head);

        if (!state.measurements.length) {
          toolDrawer.append(el('div', 'cad-drawer-hint', scene.mode === '2d'
            ? (state.measurePickA ? 'Click second point (snaps to vertices & centers)…' : 'Click two points to measure distance (snaps to vertices & hole centers).')
            : (state.measurePickA ? 'Pick second face, hole, or point…' : 'Click a hole for Ø, or two faces for distance/angle.')));
        } else {
          const list = el('div', 'cad-measure-list');
          const k = unitScale(scene.unit || 'mm', state.measureUnit);
          for (const m of state.measurements) {
            const item = el('div', 'cad-measure-item');
            const info = el('div', 'cad-measure-info');
            const primary = el('strong', '', formatMeasureValue(m, scene.unit || 'mm', state.measureUnit));
            const sub = m.kind === 'diameter'
              ? `${m.label} · R ${formatNum(m.radius * k, 3)} ${state.measureUnit}${m.exact ? ' (CAD)' : ''}`
              : (scene.mode === '2d'
                ? `${m.label} · ΔX ${formatNum(m.delta[0] * k, 2)}, ΔY ${formatNum(m.delta[1] * k, 2)}`
                : `${m.label} · Δ ${formatNum(m.delta[0] * k, 1)}, ${formatNum(m.delta[1] * k, 1)}, ${formatNum(m.delta[2] * k, 1)}`);
            info.append(primary, el('span', '', sub));
            const del = el('button', 'cad-measure-del', '×');
            del.type = 'button';
            del.addEventListener('click', (e) => {
              e.stopPropagation();
              state.measurements = state.measurements.filter((x) => x.id !== m.id);
              syncSelectionUi();
              buildToolDrawer();
              schedule();
            });
            item.append(info, del);
            list.append(item);
          }
          toolDrawer.append(list);
          const clearM = el('button', 'cad-drawer-mini', 'Clear measurements');
          clearM.type = 'button';
          clearM.addEventListener('click', (e) => {
            e.stopPropagation();
            state.measurements = [];
            state.measurePickA = null;
            syncSelectionUi();
            buildToolDrawer();
            schedule();
          });
          toolDrawer.append(clearM);
        }
      }
    };

    const setTool = (next) => {
      state.tool = next;
      state.panel = null;
      state.measurePickA = null;
      hoverHit = null;
      hoverFeature = null;
      stage.dataset.tool = next;
      hudRight.querySelectorAll('.cad-tool-btn').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.tool === next));
      });
      syncViewButtons();
      buildToolDrawer();
      schedule();
    };

    const buildHud = () => {
      hudLeft.replaceChildren();
      hudRight.replaceChildren();
      if (scene.mode === '3d') {
        hudLeft.hidden = true;
        const modeBtn = hudBtn(CAD_ICONS[state.renderMode], 'Shading', () => {
          setRenderMode(RENDER_MODES[(RENDER_MODES.indexOf(state.renderMode) + 1) % RENDER_MODES.length]);
        });
        modeBtn.dataset.action = 'render-mode';
        viewBtns.renderMode = modeBtn;
        hudRight.append(modeBtn);

        const toolSeg = el('div', 'cad-hud-group cad-hud-seg');
        for (const [id, tip] of [
          ['orbit', 'Orbit, zoom, and select parts'],
          ['brush', '3D Brush — paint directly on the surface (wraps corners)'],
          ['fill', 'Smart Fill — click to fill a face or region'],
          ['eraser', 'Eraser — remove 3D paint strokes or filled faces'],
          ['measure', 'Measure — distance between faces, angles, and hole diameters'],
        ]) {
          const b = hudBtn(CAD_ICONS[id], tip, () => setTool(state.tool === id && id !== 'orbit' ? 'orbit' : id));
          b.classList.add('cad-tool-btn');
          b.dataset.tool = id;
          b.setAttribute('aria-pressed', String(state.tool === id));
          toolSeg.append(b);
        }
        hudRight.append(toolSeg);

        const viewSeg = el('div', 'cad-hud-group cad-hud-seg');
        for (const kind of ['section', 'explode']) {
          const b = hudBtn(CAD_ICONS[kind], kind, () => toggleView(kind));
          b.classList.add('cad-view-btn');
          b.dataset.action = kind;
          viewBtns[kind] = b;
          viewSeg.append(b);
        }
        hudRight.append(viewSeg);
        const settingsBtn = hudBtn(CAD_ICONS.settings, 'Viewer settings', () => toggleView('settings'));
        settingsBtn.classList.add('cad-view-btn');
        settingsBtn.dataset.action = 'settings';
        viewBtns.settings = settingsBtn;
        hudRight.append(settingsBtn);
        syncViewButtons();
      } else {
        hudLeft.hidden = false;
        hudLeft.append(hudBtn(CAD_ICONS.fit, 'Fit drawing to view (or double-click canvas)', () => {
          state.panX = 0; state.panY = 0; state.zoom = 1;
          schedule();
        }));
        const measureBtn = hudBtn(CAD_ICONS.measure, 'Measure distance — click two points (snaps to vertices & hole centers)', () => {
          const next = state.tool === 'measure' ? 'orbit' : 'measure';
          if (next === 'measure' && state.regionTool) {
            state.regionTool = false;
            stage.classList.remove('is-region-tool');
            hudRight.querySelector('[data-action="region"]')?.setAttribute('aria-pressed', 'false');
          }
          setTool(next);
        });
        measureBtn.classList.add('cad-tool-btn');
        measureBtn.dataset.tool = 'measure';
        measureBtn.setAttribute('aria-pressed', String(state.tool === 'measure'));
        hudRight.append(measureBtn);
        const boxBtn = hudBtn(CAD_ICONS.region, 'Highlight area — drag a box on the drawing', (btn) => {
          state.regionTool = !state.regionTool;
          if (state.regionTool && state.tool === 'measure') setTool('orbit');
          btn.setAttribute('aria-pressed', String(state.regionTool));
          stage.classList.toggle('is-region-tool', state.regionTool);
        });
        boxBtn.dataset.action = 'region';
        boxBtn.setAttribute('aria-pressed', 'false');
        hudRight.append(boxBtn);
      }

      if (onMarkup) {
        const paintBtn = hudBtn(CAD_ICONS.paint, 'Capture & annotate this view', async () => {
          const snap = await captureView();
          if (snap) onMarkup(snap);
        });
        paintBtn.classList.add('is-primary');
        paintBtn.dataset.action = 'markup';
        hudRight.append(paintBtn);
      }
    };

    const closePartContextMenu = () => {
      if (partCtxMenu) {
        partCtxMenu.remove();
        partCtxMenu = null;
      }
    };

    const togglePartHidden = (idx) => {
      if (state.hiddenParts.has(idx)) {
        state.hiddenParts.delete(idx);
      } else {
        state.hiddenParts.add(idx);
        state.selectedParts.delete(idx);
      }
      syncPartVisibilityUi();
      syncSelectionUi();
      schedule();
    };

    const isolatePart = (idx) => {
      state.hiddenParts.clear();
      for (let k = 0; k < scene.parts.length; k++) {
        if (k !== idx) {
          state.hiddenParts.add(k);
          state.selectedParts.delete(k);
        }
      }
      syncPartVisibilityUi();
      syncSelectionUi();
      schedule();
    };

    const showAllParts = () => {
      if (!state.hiddenParts.size) return;
      state.hiddenParts.clear();
      syncPartVisibilityUi();
      syncSelectionUi();
      schedule();
    };

    const openPartContextMenu = (partIdx, clientX, clientY) => {
      closePartContextMenu();
      if (!scene || !scene.parts.length) return false;
      const is2d = scene.mode === '2d';
      const noun = is2d ? 'layer' : 'part';
      const plural = is2d ? 'layers' : 'parts';
      const validPart = partIdx >= 0 && partIdx < scene.parts.length;
      const isHidden = validPart && state.hiddenParts.has(partIdx);
      const isOnlyVisible = validPart && !isHidden && scene.parts.length > 1 && state.hiddenParts.size === scene.parts.length - 1;
      const items = [];
      if (validPart) {
        items.push({
          action: isHidden ? 'show' : 'hide',
          icon: isHidden ? CAD_ICONS.eye : CAD_ICONS.eyeOff,
          label: isHidden ? `Show ${noun}` : `Hide ${noun}`,
          run: () => togglePartHidden(partIdx),
        });
        if (scene.parts.length > 1 && !isOnlyVisible) {
          items.push({
            action: 'isolate',
            icon: CAD_ICONS.isolate,
            label: `Isolate ${noun}`,
            run: () => isolatePart(partIdx),
          });
        }
      }
      if (state.hiddenParts.size > 0) {
        items.push({
          action: 'show-all',
          icon: CAD_ICONS.eye,
          label: `Show all ${plural}`,
          run: () => showAllParts(),
        });
      }
      if (!items.length) return false;

      const menu = el('div', 'image-context-menu cad-part-ctx');
      menu.setAttribute('role', 'menu');
      for (const item of items) {
        const btn = el('button', 'image-context-item');
        btn.type = 'button';
        btn.setAttribute('role', 'menuitem');
        btn.dataset.action = item.action;
        const ico = el('span', 'cad-ctx-ico');
        ico.innerHTML = item.icon;
        btn.append(ico, el('span', '', item.label));
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          item.run();
        });
        menu.append(btn);
      }
      menu.style.left = `${clientX}px`;
      menu.style.top = `${clientY}px`;
      document.body.append(menu);
      const rect = menu.getBoundingClientRect();
      const pad = 8;
      const left = Math.max(pad, Math.min(clientX, window.innerWidth - rect.width - pad));
      const top = Math.max(pad, Math.min(clientY, window.innerHeight - rect.height - pad));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      partCtxMenu = menu;
      return true;
    };

    const buildPartsBar = () => {
      closePartContextMenu();
      partsBar.replaceChildren();
      assemblyMenu.replaceChildren();
      assemblyBtn = null;
      assemblyCountEl = null;
      syncPartVisibilityUi = () => {};
      setAssemblyOpen(false);

      const is2d = scene.mode === '2d';
      const titleLabel = is2d ? 'Layers' : 'Assembly';
      const noun = is2d ? 'layer' : 'part';

      if (scene.parts.length > 0) {
        assemblyBtn = el('button', 'cad-assembly-btn');
        assemblyBtn.type = 'button';
        assemblyBtn.setAttribute('aria-haspopup', 'menu');
        assemblyBtn.setAttribute('aria-expanded', 'false');
        assemblyBtn.title = `Show all ${scene.parts.length} ${is2d ? 'layers' : 'assembly parts'}`;

        const ico = el('span', 'cad-assembly-ico');
        ico.innerHTML = CAD_ICONS.assembly;
        const dots = el('span', 'cad-assembly-dots');
        for (const p of scene.parts.slice(0, 4)) {
          const d = el('i', 'cad-part-dot');
          d.style.background = p.color;
          dots.append(d);
        }
        const lbl = el('span', 'cad-assembly-label', titleLabel);
        assemblyCountEl = el('span', 'cad-assembly-count', String(scene.parts.length));
        const chev = el('span', 'cad-assembly-chev');
        chev.innerHTML = CAD_ICONS.chevron;
        assemblyBtn.append(ico, lbl, dots, assemblyCountEl, chev);
        assemblyBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          setAssemblyOpen(assemblyMenu.hidden);
        });
        partsBar.append(assemblyBtn);

        const menuHead = el('div', 'cad-assembly-head');
        const headRight = el('div', 'cad-assembly-head-right');
        const subEl = el('span', 'cad-assembly-sub', `${scene.parts.length} ${is2d ? (scene.parts.length === 1 ? 'layer' : 'layers') : (scene.parts.length === 1 ? 'part' : 'parts')}`);
        headRight.append(subEl);
        const showAllBtn = el('button', 'cad-drawer-mini cad-layers-showall', 'Show all');
        showAllBtn.type = 'button';
        showAllBtn.hidden = state.hiddenParts.size === 0;
        showAllBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          showAllParts();
        });
        headRight.append(showAllBtn);
        menuHead.append(el('span', 'cad-assembly-title', titleLabel), headRight);
        const list = el('div', 'cad-assembly-list');
        syncPartVisibilityUi = () => {
          showAllBtn.hidden = state.hiddenParts.size === 0;
          list.querySelectorAll('.cad-layer-row').forEach((row) => {
            const idx = Number(row.dataset.part);
            const isHidden = state.hiddenParts.has(idx);
            row.classList.toggle('is-hidden', isHidden);
            const eye = row.querySelector('.cad-layer-eye');
            if (eye) {
              eye.innerHTML = isHidden ? CAD_ICONS.eyeOff : CAD_ICONS.eye;
              eye.setAttribute('aria-pressed', String(isHidden));
              eye.title = isHidden ? `Show ${noun} ${scene.parts[idx]?.name || ''}` : `Hide ${noun} ${scene.parts[idx]?.name || ''}`;
            }
          });
        };
        for (let i = 0; i < scene.parts.length; i++) {
          const p = scene.parts[i];
          const chip = el('button', 'cad-part-chip');
          chip.type = 'button';
          chip.setAttribute('role', 'menuitemcheckbox');
          chip.dataset.part = String(i);
          chip.setAttribute('aria-pressed', 'false');
          chip.title = `${p.name} (right-click for hide / isolate)`;
          const dot = el('i', 'cad-part-dot');
          dot.style.background = p.color;
          const nameSpan = el('span', 'cad-part-name', p.name);
          chip.append(dot, nameSpan);
          if (p.count > 0) {
            const cnt = el('span', 'cad-part-count', p.count.toLocaleString('en-US'));
            cnt.setAttribute('aria-hidden', 'true');
            chip.append(cnt);
          }
          chip.addEventListener('click', (event) => {
            event.stopPropagation();
            closePartContextMenu();
            if (state.hiddenParts.has(i)) { state.hiddenParts.delete(i); syncPartVisibilityUi(); }
            if (state.selectedParts.has(i)) state.selectedParts.delete(i);
            else state.selectedParts.add(i);
            syncSelectionUi();
            schedule();
          });
          const row = el('div', 'cad-layer-row');
          row.dataset.part = String(i);
          row.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openPartContextMenu(i, event.clientX, event.clientY);
          });
          const eye = el('button', 'cad-layer-eye');
          eye.type = 'button';
          eye.innerHTML = state.hiddenParts.has(i) ? CAD_ICONS.eyeOff : CAD_ICONS.eye;
          eye.setAttribute('aria-pressed', String(state.hiddenParts.has(i)));
          eye.setAttribute('aria-label', `Toggle visibility of ${p.name}`);
          eye.title = state.hiddenParts.has(i) ? `Show ${noun} ${p.name}` : `Hide ${noun} ${p.name}`;
          eye.addEventListener('click', (event) => {
            event.stopPropagation();
            closePartContextMenu();
            togglePartHidden(i);
          });
          row.append(chip, eye);
          list.append(row);
        }
        syncPartVisibilityUi();
        assemblyMenu.append(menuHead, list);
      }
      if (scene.stats.note) partsBar.append(el('span', 'cad-note', scene.stats.note));
    };

    attachViewBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!onAttachView) return;
      attachViewBtn.disabled = true;
      try {
        const snap = await captureView();
        if (snap) onAttachView(snap);
      } finally {
        attachViewBtn.disabled = false;
      }
    });
    askBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const info = metadata();
      if (info && onAnswerSelection) onAnswerSelection(info);
    });
    clearBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      state.selectedParts.clear();
      state.regions = [];
      state.measurements = [];
      state.measurePickA = null;
      if (state.brushStrokes.length || state.filledFaces.length) {
        pushUndo();
        state.fillPaint?.fill(0);
        state.brushStrokes = [];
        state.filledFaces = [];
        state.paintVersion += 1;
        state.decalVersion += 1;
      }
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    });

    const pick = (lx, ly, w, h) => pickHit3D(scene, lastCam, lx, ly, w, h, {
      offsets: state.explodeOffsets,
      offsetVersion: state.explodeVersion,
      clip: caps().section ? sectionPlane(scene, state) : null,
      hidden: state.hiddenParts,
    });

    const pointInQuad = (px, py, q) => {
      let pos = 0, neg = 0;
      for (let i = 0; i < 4; i++) {
        const a = q[i], b = q[(i + 1) % 4];
        const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
        if (cross > 0) pos += 1;
        else if (cross < 0) neg += 1;
      }
      return pos === 0 || neg === 0;
    };

    const hitGizmo = (x, y) => {
      if (!gizmoHits) return null;
      for (const c of gizmoHits.corners) {
        if (Math.hypot(x - c.x, y - c.y) <= c.r) return c;
      }
      for (let i = gizmoHits.faces.length - 1; i >= 0; i--) {
        const f = gizmoHits.faces[i];
        if (pointInQuad(x, y, f.quad)) return f;
      }
      return null;
    };

    const inGizmoZone = (x, y) => Boolean(gizmoHits && Math.hypot(x - gizmoHits.cx, y - gizmoHits.cy) <= gizmoHits.r);

    const pick2DPart = (x, y) => {
      let bestPart = -1, bestDist = 9;
      for (const e of last2DHit.hitEdges) {
        if (state.hiddenParts.has(e.part)) continue;
        if (e.minX != null && (x < e.minX - bestDist || x > e.maxX + bestDist || y < e.minY - bestDist || y > e.maxY + bestDist)) continue;
        for (let k = 0; k + 1 < e.pts.length; k++) {
          const d = distToSegment(x, y, e.pts[k][0], e.pts[k][1], e.pts[k + 1][0], e.pts[k + 1][1]);
          if (d < bestDist) { bestDist = d; bestPart = e.part; }
        }
      }
      return bestPart;
    };

    const apply2DMeasureClick = (lx, ly) => {
      const view = last2DHit.view;
      if (!view) return;
      const snap = find2DSnap(scene, state, view, lx, ly);
      const pt = snap ? [snap.wx, snap.wy, 0] : [...view.toWorld(lx, ly), 0];
      if (!state.measurePickA) {
        state.measurePickA = pt;
      } else {
        const dx = pt[0] - state.measurePickA[0];
        const dy = pt[1] - state.measurePickA[1];
        const dist = Math.hypot(dx, dy);
        if (dist > 1e-5) {
          state.measurements.push({
            id: `m2d-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'distance',
            label: '2D Distance',
            value: dist,
            delta: [Math.abs(dx), Math.abs(dy), 0],
            p1: state.measurePickA,
            p2: pt,
          });
        }
        state.measurePickA = null;
      }
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const eraseAtHit = (hit) => {
      if (!hit || !scene) return;
      const rErase = scene.bounds.radius * state.brushRatio * 1.6;
      const beforeStrokes = state.brushStrokes.length;
      state.brushStrokes = state.brushStrokes.filter((s) => !s.points.some((pt) => dist3(pt, hit.point) <= rErase));
      let changed = state.brushStrokes.length !== beforeStrokes;
      if (state.fillPaint) {
        const o = hit.triIdx * 12;
        if (state.fillPaint[o + 3] > 0.5) {
          const tris = smartFillTriangles(scene, hit.triIdx, state.fillPaint, { edgeDetection: false });
          for (const t of tris) {
            const to = t * 12;
            for (let k = 0; k < 12; k++) state.fillPaint[to + k] = 0;
          }
          state.filledFaces = state.filledFaces.filter((f) => !tris.includes(f.seedTri));
          state.paintVersion += 1;
          changed = true;
        }
      }
      if (changed) {
        state.decalVersion += 1;
        syncSelectionUi();
        schedule();
      }
    };

    const applyMeasureClick = (hit, lx, ly, rect) => {
      const feat = analyzeFeature(scene, hit, lastCam, lx, ly, rect.width, rect.height);
      if (!feat) return;
      if (!state.measurePickA) {
        const single = computeSingleMeasurement(feat);
        if (single) {
          state.measurements.push(single);
        }
        state.measurePickA = feat;
      } else {
        const pair = computePairMeasurement(state.measurePickA, feat);
        if (pair && pair.value > 1e-5) state.measurements.push(pair);
        else {
          const single = computeSingleMeasurement(feat);
          if (single) state.measurements.push(single);
        }
        state.measurePickA = null;
      }
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    let drag = null;
    let suppressContextMenu = false;
    canvas.addEventListener('pointerdown', (event) => {
      if (!scene || (event.button !== 0 && event.button !== 1 && event.button !== 2)) return;
      if (!assemblyMenu.hidden) setAssemblyOpen(false);
      event.preventDefault();
      event.stopPropagation();
      const rect = canvas.getBoundingClientRect();
      const lx = event.clientX - rect.left, ly = event.clientY - rect.top;
      const gTarget = event.button === 0 && !state.regionTool ? hitGizmo(lx, ly) : null;
      if (gTarget || (event.button === 0 && !state.regionTool && inGizmoZone(lx, ly))) {
        anim = null;
        canvas.setPointerCapture?.(event.pointerId);
        drag = { mode: 'gizmo', gizmoTarget: gTarget, rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY };
        state.dragging = true;
        return;
      }
      anim = null;
      canvas.setPointerCapture?.(event.pointerId);

      if (state.regionTool && event.button === 0) {
        const box = { x0: lx / rect.width, y0: ly / rect.height, x1: lx / rect.width, y1: ly / rect.height };
        state.regions.push(box);
        drag = { mode: 'region', box, rect, startX: event.clientX, startY: event.clientY, moved: false };
        return;
      }

      // Right-click or Alt+click always orbits even while painting/measuring
      const forceOrbit = scene.mode === '3d' && (event.button === 2 || event.altKey);
      const forcePan = scene.mode === '2d' || event.button === 1 || event.shiftKey;

      if (scene.mode === '3d' && event.button === 0 && !forceOrbit && !forcePan && lastCam) {
        if (state.tool === 'brush') {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit) {
            pushUndo();
            const rgb = hexToRgb01(state.paintColor);
            const rWorld = scene.bounds.radius * state.brushRatio;
            const stroke = {
              color: state.paintColor,
              radius: rWorld,
              points: [hit.point],
              center: [...hit.point],
              partNames: new Set([scene.parts[hit.part]?.name].filter(Boolean)),
              pos: [], norm: [], ao: [], col: [], group: [],
            };
            stampBrushSegment(scene, hit, hit, rWorld, rgb, stroke.pos, stroke.norm, stroke.ao, stroke.col, stroke.group);
            state.brushStrokes.push(stroke);
            state.decalVersion += 1;
            drag = { mode: 'brush', stroke, rgb, rWorld, lastHit: hit, lastX: lx, lastY: ly, rect, startX: event.clientX, startY: event.clientY, moved: true };
            syncSelectionUi();
            buildToolDrawer();
            schedule();
            return;
          }
        } else if (state.tool === 'fill') {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit && state.fillPaint) {
            pushUndo();
            const tris = smartFillTriangles(scene, hit.triIdx, state.fillPaint, { angleDeg: state.smartFillAngle, edgeDetection: state.edgeDetection });
            const [r, g, b] = hexToRgb01(state.paintColor);
            for (const t of tris) {
              const o = t * 12;
              for (let c = 0; c < 3; c++) {
                state.fillPaint[o + c * 4] = r;
                state.fillPaint[o + c * 4 + 1] = g;
                state.fillPaint[o + c * 4 + 2] = b;
                state.fillPaint[o + c * 4 + 3] = 1;
              }
            }
            state.filledFaces.push({ seedTri: hit.triIdx, color: state.paintColor, triCount: tris.length, partName: scene.parts[hit.part]?.name || '' });
            state.paintVersion += 1;
            syncSelectionUi();
            buildToolDrawer();
            schedule();
            return;
          }
        } else if (state.tool === 'eraser') {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit) {
            pushUndo();
            eraseAtHit(hit);
            drag = { mode: 'eraser', rect, startX: event.clientX, startY: event.clientY, moved: true };
            buildToolDrawer();
            return;
          }
        } else if (state.tool === 'measure') {
          drag = { mode: 'measure-or-orbit', rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY };
          return;
        }
      }

      if (scene.mode === '2d' && event.button === 0 && !state.regionTool && state.tool === 'measure') {
        drag = { mode: 'measure-2d', button: event.button, rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, panX: state.panX, panY: state.panY };
        state.dragging = true;
        return;
      }

      const mode = forcePan ? 'pan' : 'orbit';
      if (event.button === 2) suppressContextMenu = false;
      drag = { mode, button: event.button, rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY };
      state.dragging = true;
    });

    canvas.addEventListener('pointermove', (event) => {
      const rect = canvas.getBoundingClientRect();
      const lx = event.clientX - rect.left, ly = event.clientY - rect.top;

      if (!drag) {
        if (scene?.mode === '3d' && lastCam) {
          const gHit = hitGizmo(lx, ly);
          const nextAxis = gHit ? gHit.id : '';
          if (nextAxis !== hoverAxis) {
            hoverAxis = nextAxis;
            canvas.style.cursor = nextAxis ? 'pointer' : '';
            schedule();
          }
          if (!nextAxis && (state.tool === 'brush' || state.tool === 'eraser' || state.tool === 'measure')) {
            const hit = pick(lx, ly, rect.width, rect.height);
            hoverHit = hit;
            hoverFeature = state.tool === 'measure' && hit ? analyzeFeature(scene, hit, lastCam, lx, ly, rect.width, rect.height) : null;
            schedule();
          } else if (hoverHit || hoverFeature) {
            hoverHit = null; hoverFeature = null;
            schedule();
          }
        } else if (scene?.mode === '2d' && last2DHit.view) {
          const [wx, wy] = last2DHit.view.toWorld(lx, ly);
          const part = state.tool === 'measure' ? -1 : pick2DPart(lx, ly);
          const snap = state.tool === 'measure' ? find2DSnap(scene, state, last2DHit.view, lx, ly) : null;
          hover2D = { sx: lx, sy: ly, wx, wy, part, snap };
          schedule();
        }
        return;
      }

      const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > 4) {
        drag.moved = true;
        if (drag.button === 2) suppressContextMenu = true;
      }

      if (drag.mode === 'brush') {
        const distPx = Math.hypot(lx - drag.lastX, ly - drag.lastY);
        const steps = Math.max(1, Math.min(18, Math.ceil(distPx / 3.5)));
        let stamped = false;
        for (let s = 1; s <= steps; s++) {
          const sx = drag.lastX + ((lx - drag.lastX) * s) / steps;
          const sy = drag.lastY + ((ly - drag.lastY) * s) / steps;
          const hit = pick(sx, sy, drag.rect.width, drag.rect.height);
          if (!hit) continue;
          if (!drag.lastHit || dist3(hit.point, drag.lastHit.point) >= drag.rWorld * 0.22) {
            stampBrushSegment(scene, drag.lastHit || hit, hit, drag.rWorld, drag.rgb, drag.stroke.pos, drag.stroke.norm, drag.stroke.ao, drag.stroke.col, drag.stroke.group);
            drag.stroke.points.push(hit.point);
            if (scene.parts[hit.part]?.name) drag.stroke.partNames.add(scene.parts[hit.part].name);
            drag.lastHit = hit;
            stamped = true;
          }
          hoverHit = hit;
        }
        drag.lastX = lx; drag.lastY = ly;
        if (stamped) {
          const pts = drag.stroke.points;
          let cx = 0, cy = 0, cz = 0;
          for (const p of pts) { cx += p[0]; cy += p[1]; cz += p[2]; }
          drag.stroke.center = [cx / pts.length, cy / pts.length, cz / pts.length];
          state.decalVersion += 1;
          schedule();
        }
        return;
      }

      if (drag.mode === 'eraser') {
        const hit = pick(lx, ly, drag.rect.width, drag.rect.height);
        hoverHit = hit;
        if (hit) eraseAtHit(hit);
        return;
      }

      if (drag.mode === 'region') {
        drag.box.x1 = Math.max(0, Math.min(1, (event.clientX - drag.rect.left) / drag.rect.width));
        drag.box.y1 = Math.max(0, Math.min(1, (event.clientY - drag.rect.top) / drag.rect.height));
        schedule();
        return;
      }

      if (!drag.moved) return;
      if (drag.mode === 'orbit' || drag.mode === 'measure-or-orbit' || drag.mode === 'gizmo') {
        state.yaw = drag.yaw - dx * 0.0085;
        state.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, drag.pitch + dy * 0.0085));
      } else {
        state.panX = drag.panX + dx;
        state.panY = drag.panY + dy;
      }
      schedule();
    });

    const endDrag = (event) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      state.dragging = false;
      if (d.mode === 'gizmo') {
        if (!d.moved) animateView(d.gizmoTarget || 'iso');
        else schedule();
        return;
      }
      if (d.mode === 'brush' || d.mode === 'eraser') {
        syncSelectionUi();
        schedule();
        return;
      }
      if (d.mode === 'region') {
        if (!d.moved || (Math.abs(d.box.x1 - d.box.x0) < 0.02 && Math.abs(d.box.y1 - d.box.y0) < 0.02)) state.regions.pop();
        syncSelectionUi();
        schedule();
        return;
      }
      if (d.mode === 'measure-or-orbit' && !d.moved && lastCam) {
        const hit = pick(d.lx, d.ly, d.rect.width, d.rect.height);
        if (hit) applyMeasureClick(hit, d.lx, d.ly, d.rect);
        return;
      }
      if (d.mode === 'measure-2d') {
        if (!d.moved) apply2DMeasureClick(d.lx, d.ly);
        else schedule();
        return;
      }
      if (!d.moved && d.button !== 2) {
        const hitPart = scene.mode === '3d' && lastCam
          ? (pick(d.lx, d.ly, d.rect.width, d.rect.height)?.part ?? -1)
          : pick2DPart(d.lx, d.ly);
        if (hitPart >= 0) {
          if (event.shiftKey) {
            if (state.selectedParts.has(hitPart)) state.selectedParts.delete(hitPart);
            else state.selectedParts.add(hitPart);
          } else if (state.selectedParts.size === 1 && state.selectedParts.has(hitPart)) {
            state.selectedParts.clear();
          } else {
            state.selectedParts.clear();
            state.selectedParts.add(hitPart);
          }
          syncSelectionUi();
        } else if (!event.shiftKey && state.selectedParts.size) {
          state.selectedParts.clear();
          syncSelectionUi();
        }
      }
      schedule();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => {
      if (hoverAxis || hoverHit || hoverFeature || hover2D) {
        hoverAxis = '';
        hoverHit = null;
        hoverFeature = null;
        hover2D = null;
        canvas.style.cursor = '';
        schedule();
      }
    });
    canvas.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (!scene) return;
      if (scene.mode === '2d') {
        state.zoom = 1; state.panX = 0; state.panY = 0;
        schedule();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (state.tool === 'orbit' || inGizmoZone(e.clientX - rect.left, e.clientY - rect.top)) animateView('iso');
    });
    canvas.addEventListener('contextmenu', (e) => {
      if (suppressContextMenu) { e.preventDefault(); suppressContextMenu = false; return; }
      if (!scene || !scene.parts.length) return;
      const rect = canvas.getBoundingClientRect();
      const lx = e.clientX - rect.left, ly = e.clientY - rect.top;
      const hitPart = scene.mode === '3d' && lastCam
        ? (pick(lx, ly, rect.width, rect.height)?.part ?? -1)
        : pick2DPart(lx, ly);
      if (openPartContextMenu(hitPart, e.clientX, e.clientY)) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    const onDocPointerDown = (e) => {
      if (partCtxMenu && !partCtxMenu.contains(e.target)) closePartContextMenu();
      if (assemblyMenu.hidden) return;
      if (assemblyMenu.contains(e.target) || assemblyBtn?.contains(e.target) || partCtxMenu?.contains(e.target)) return;
      setAssemblyOpen(false);
    };
    const onDocKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (partCtxMenu) { closePartContextMenu(); return; }
        if (!assemblyMenu.hidden) setAssemblyOpen(false);
        if (state.measurePickA) { state.measurePickA = null; buildToolDrawer(); schedule(); }
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('keydown', onDocKeyDown);
    canvas.addEventListener('wheel', (event) => {
      if (!scene) return;
      event.preventDefault();
      event.stopPropagation();
      anim = null;
      const factor = event.deltaY < 0 ? 1.14 : 1 / 1.14;
      if (scene.mode === '2d') {
        const rect = canvas.getBoundingClientRect();
        const lx = event.clientX - rect.left, ly = event.clientY - rect.top;
        const oldView = compute2DView(scene, state, rect.width || 420, rect.height || 268);
        const [wx, wy] = oldView.toWorld(lx, ly);
        state.zoom = Math.max(0.15, Math.min(64, state.zoom * factor));
        const nextView = compute2DView(scene, state, rect.width || 420, rect.height || 268);
        const [nx, ny] = nextView.toScreen(wx, wy);
        state.panX += lx - nx;
        state.panY += ly - ny;
      } else {
        state.zoom = Math.max(0.25, Math.min(12, state.zoom * factor));
      }
      schedule();
    }, { passive: false });

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => schedule()) : null;
    ro?.observe(canvas);
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(() => schedule()) : null;
    mo?.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    const ready = Promise.all([loadScene(uri, name, formatOverride, size), getSharedWebGPU()]).then(async ([loaded, gpuCtx]) => {
      if (disposed) return null;
      webGpuCtx = gpuCtx;
      scene = loaded;
      state.measureUnit = scene.unit || 'mm';
      state.hiddenParts.clear();
      if (scene.mode === '2d') {
        scene.parts.forEach((p, idx) => { if (p.hidden) state.hiddenParts.add(idx); });
      }
      if (scene.mode === '3d') {
        const triCount = scene.triParts.length;
        state.fillPaint = new Float32Array(Math.max(1, triCount * 3) * 4);
      }
      if (scene.previewImage) {
        previewImg = new Image();
        previewImg.src = scene.previewImage;
        await previewImg.decode().catch(() => {});
      }
      if (disposed) return null;
      root.classList.remove('is-loading');
      stage.classList.remove('is-loading');
      status.classList.remove('is-loading');
      status.hidden = true;
      buildHud();
      buildPartsBar();
      syncSelectionUi();
      schedule();
      return scene;
    }).catch((err) => {
      if (!disposed) {
        root.classList.remove('is-loading');
        stage.classList.remove('is-loading');
        status.classList.remove('is-loading');
        status.hidden = false;
        status.textContent = err?.message || 'Could not render CAD file';
      }
      return null;
    });

    const dispose = () => {
      disposed = true;
      closePartContextMenu();
      activeViewports.delete(api);
      if (raf) cancelAnimationFrame(raf);
      glRenderer?.dispose();
      ro?.disconnect();
      mo?.disconnect();
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onDocKeyDown);
    };

    const api = { element: root, ready, captureView, metadata, dispose, setTool, animateView, setSection, setExplode, setUpAxis, setRenderMode, state };
    activeViewports.add(api);
    root._cadViewport = api;
    return api;
  }

  function setDefaultUpAxis(axis) {
    const next = normUpAxis(axis);
    window.CAD_UP_AXIS = next;
    for (const vp of activeViewports) vp.setUpAxis(next);
  }

  async function thumbnail(uri, name, formatOverride = '') {
    const scene = await loadScene(uri, name, formatOverride);
    let previewImg = null;
    if (scene.previewImage) {
      previewImg = new Image();
      previewImg.src = scene.previewImage;
      await previewImg.decode().catch(() => {});
    }
    const canvas = document.createElement('canvas');
    const state = {
      yaw: PRESET_VIEWS.iso.yaw, pitch: PRESET_VIEWS.iso.pitch,
      zoom: 1, panX: 0, panY: 0, renderMode: 'studio', upAxis: defaultUpAxis(), dragging: false,
      selectedParts: new Set(), hiddenParts: new Set(), regions: [],
    };
    if (scene.mode === '2d') {
      scene.parts.forEach((p, idx) => { if (p.hidden) state.hiddenParts.add(idx); });
    }
    if (scene.mode === '3d') {
      const renderer = createWebGLRenderer(canvas);
      if (renderer) {
        renderer.render(scene, state, 120, 90, 1, false);
        renderer.dispose();
      }
    } else {
      render2DScene(canvas, scene, state, 120, 90, 1, { light: false, previewImg, isCapture: true });
    }
    const entityCount = scene.stats.entities || scene.stats.edges || 0;
    const countLabel = scene.stats.triangles
      ? `${scene.stats.triangles.toLocaleString('en-US')} tris`
      : `${entityCount.toLocaleString('en-US')} entities`;
    return { uri: canvas.toDataURL('image/png'), meta: `${scene.format} · ${countLabel}`, scene };
  }

  window.cadViewer = {
    createViewport, thumbnail, formatBounds, setDefaultUpAxis,
    _internal: { buildTopology, analyzeFeature, computeSingleMeasurement, computePairMeasurement, smartFillTriangles, fitCircle2D, raycastMesh, explodeGroups, explodePlan, explodeOffsetsFor, autoExplodeAxis, upFrame, displayToModel },
  };
})();
