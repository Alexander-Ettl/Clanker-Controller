// The 3D viewer's timeline: playback bar, Motion panel, fly and walk cameras, recording and export. cad-motion.ts owns
// what a moment looks like; this file owns time, input and the document. Appended to cad-viewer.js by the build.
(() => {
  'use strict';

  type Vec3 = number[];
  interface TimelineHost {
    state: Record<string, any>;
    scene: () => any;
    name: string;
    filePath: string;
    storeKey: string;
    stage: HTMLElement;
    drawer: HTMLElement;
    el: (tag: string, cls?: string, text?: string) => any;
    icon: (name: string) => string;
    head: (label: string) => HTMLElement;
    pill: (label: string, title: string, onClick: () => void) => HTMLButtonElement;
    ui: Record<string, any>;
    axisPills: (current: string, onPick: (axis: string) => void, hintAxis?: string, opts?: Record<string, any>) => HTMLElement;
    schedule: () => void;
    rebuild: () => void;
    sync: () => void;
    /** The camera on screen right now. */
    camera: () => any;
    /** Turns a flown or animated camera into an orbit view without a jump. */
    adopt: (camera: any) => void;
    rest: (scene: any) => { normals: Float32Array; edges?: Float32Array; edgeParts?: Float32Array };
    explodeAt: (axis: string, amount: number) => { ids: Int32Array; count: number; offsets: Float32Array };
    explodeAxis: () => string;
    cast: (origin: Vec3, dir: Vec3, max: number) => number;
    film: (width: number, height: number, overlay: boolean) => Promise<HTMLCanvasElement | null>;
    filmDone: () => void;
    size: () => { w: number; h: number };
    partColor: (part: number) => number[];
    resetDesign: () => void;
    designControls: () => any[];
    saveView: (name: string) => void;
    sendView: (() => Promise<void>) | null;
    /** Playback of a G-code program; null for every other file. */
    program: () => any;
  }

  const M = () => (globalThis as any).cadMotion;
  const A = () => (globalThis as any).cadAnalysis;
  const TRACK_LABELS: Record<string, [string, string]> = {
    clip: ['Clip', 'Play an animation stored in the file'], load: ['Load', 'Ramp the solved load up and down'], joint: ['Joints', 'Move bodies on hinges and slides'],
    explode: ['Explode', 'Pull the parts apart and back together'], assemble: ['Assemble', 'Bring the bodies in one after another'],
    section: ['Section', 'Move a cut through the model'], turntable: ['Turntable', 'Turn once around the model'], program: ['Program', 'Run the machine through the program'],
  };
  const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4], LOOPS: [string, string][] = [['loop', 'Loop'], ['pingpong', 'Back and forth'], ['reverse', 'Reverse'], ['once', 'Play once']];
  const FORMATS: [string, string, string][] = [['mp4', 'MP4', 'H.264 video'], ['webm', 'WebM', 'VP9 video'], ['gif', 'GIF', 'Short loops'], ['png', 'PNGs', 'One image per frame'], ['glb', 'GLB', 'Animated 3D file for Blender, Godot, Unity and the web']];
  const FRAME = 1 / 30, SAME = 0.012;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const num = (v: number, d = 1) => String(Number(v.toFixed(d)));
  const memory = new Map<string, string>();

  function create(host: TimelineHost) {
    const { state, el, drawer, pill, stage } = host, { slider, choices, section, hint } = host.ui;
    const storeKey = `clanker.cad.motion:${host.storeKey}`;
    const bar = el('div', 'cad-timeline') as HTMLElement;
    bar.hidden = true;
    stage.append(bar);
    /** Everything that lives while the timeline is open; null when closed. The viewer reads it for its overlay. */
    let m: any = null;
    let poser: any = null, poserFor: any = null, before: any = null, beforeFor: any = null;
    let clock = 0, lastTurn = 0, boundsStale = true, tab = 'animate', field = 'stress', paint: Float32Array | null = null, beforePaint: Float32Array | null = null;
    let live: (() => void)[] = [], check: any = null, job: any = null, message = '', reveal: (() => void) | null = null;
    let raw: any[] = [], smoothing = 2;
    const keys = new Set<string>();
    const marks = { arrows: true, legend: true, ghost: true };
    const film = { format: 'mp4', shape: 'view', size: 1080, fps: 30, overlay: true };
    const joint = { body: 1, kind: 'hinge', axis: 'z' };

    // ---------- Borrowed viewer state ----------
    // A track takes over part of the view (cut, explode, colours…) and gives it back when it goes away.
    const lent = new Map<string, () => void>();
    const borrow = (key: string, giveBack: () => void) => { if (!lent.has(key)) lent.set(key, giveBack); };
    const giveBack = (key: string) => { const back = lent.get(key); if (back) { lent.delete(key); back(); } };

    const poserOf = () => {
      const scene = host.scene();
      if (poserFor !== scene) { poserFor = scene; poser = scene.triParts.length ? M().createPoser(scene, { ...host.rest(scene), fallbackAxis: state.upAxis }) : null; boundsStale = true; }
      return poser;
    };

    const syncBounds = () => {
      if (!boundsStale) return;
      boundsStale = false;
      const bounds = poserOf() ? M().motionBounds(host.scene(), m.doc, M().createPoser(host.scene(), { normals: host.rest(host.scene()).normals, fallbackAxis: state.upAxis }), host.explodeAt) : null;
      if (!bounds) return giveBack('frame');
      const old = state.frame;
      borrow('frame', () => { state.frame = old; });
      m.bounds = bounds;
    };

    /** Shows one moment. Everything on screen follows from the document and the time. */
    const apply = (time: number) => {
      if (!m) return;
      const scene = host.scene();
      m.time = clamp(time, 0, m.doc.duration);
      syncBounds();
      const f = m.frame = M().evaluate(m.doc, m.time, scene), p = poserOf();
      state.pose = p ? p.pose(f) : null;
      if (f.explode) {
        const old = { on: state.explode.on, offsets: state.explodeOffsets };
        borrow('explode', () => { state.explode.on = old.on; state.explodeOffsets = old.offsets; state.explodeVersion += 1; state.explodeShadowVersion = state.explodeVersion; });
        const spread = host.explodeAt(f.explode.axis, f.explode.amount);
        state.explode.on = true;
        state.explodeOffsets = f.explode.amount > 0 ? spread.offsets : null;
        state.explodeVersion += 1;
        const now = performance.now();
        // The floor shadow is the slow part: refresh it a few times a second, and always for a still or a film frame.
        if (!m.playing || job || now - (m.shadowAt || 0) > 90) { state.explodeShadowVersion = state.explodeVersion; m.shadowAt = now; }
      } else giveBack('explode');
      if (lent.has('frame') && m.bounds) state.frame = m.bounds;
      if (f.assemble) {
        const old = { hidden: state.hiddenParts, selected: state.selectedParts };
        borrow('assemble', () => { state.hiddenParts = old.hidden; state.selectedParts = old.selected; });
        const { ids } = A().bodiesOf(scene), { track, progress, current } = f.assemble;
        if (!scene.faceRegions) {
          const order = track.order || Array.from(progress, (_, i) => i), hidden = new Set<number>(old.hidden), lit = new Set<number>();
          m.partsOf ||= (() => { const parts = Array.from(progress, () => new Set<number>()); for (let t = 0; t < ids.length; t++) parts[ids[t]].add(scene.triParts[t]); return parts; })();
          progress.forEach((v: number, body: number) => { if (v <= 0) for (const part of m.partsOf[body]) hidden.add(part); });
          if (current > 0) for (const part of m.partsOf[order[current]]) lit.add(part);
          state.hiddenParts = hidden; state.selectedParts = lit;
        }
      } else giveBack('assemble');
      if (f.section) {
        const old = { ...state.section };
        borrow('section', () => { Object.assign(state.section, { plane: null, also: [] }, old); host.sync(); });
        const a = 'xyz'.indexOf(f.section.axis), b = m.bounds || scene.bounds, lo = b.min[a], hi = b.max[a], cut = f.section.sign > 0 ? f.section.at : 1 - f.section.at;
        Object.assign(state.section, { on: f.section.at < 0.9995, axis: f.section.axis, sign: f.section.sign, offset: lo + (hi - lo) * cut, ready: true, plane: null, also: [] });
      } else giveBack('section');
      if (f.load !== null) {
        const old = { analysis: state.analysis, ghost: state.ghost, tint: state.ghostTint };
        borrow('load', () => { state.analysis = old.analysis; state.ghost = old.ghost; state.ghostTint = old.tint; state.paintVersion += 1; });
        const map = A().simulationMap(scene, field, f.load, paint);
        paint = map.paint;
        state.analysis = map; state.paintVersion += 1;
        state.ghost = marks.ghost && Math.abs(f.load * f.loadScale) > 1e-6 ? unloaded(scene) : null;
        state.ghostTint = [0.55, 0.6, 0.7, 0.13];
      } else giveBack('load');
      if (f.program !== null) host.program()?.seekShare(f.program); else host.program()?.release();
      if (f.turn !== lastTurn) { if (!f.camera) state.yaw += f.turn - lastTurn; lastTurn = f.turn; }
      if (f.camera && m.follow && !m.fly) through(f.camera);
      if (!job) { syncBar(); host.schedule(); }
    };
    const unloaded = (scene: any): Float32Array => {
      if (scene._unloaded) return scene._unloaded;
      const P = scene.positions, U = scene.fea.vectors, k = M().restScale(scene), out = scene._unloaded = new Float32Array(P.length);
      for (let i = 0; i < P.length; i++) out[i] = P[i] - U[i] * k;
      return out;
    };
    const through = (key: any) => {
      const look = key.target.map((v: number, i: number) => v - key.eye[i]), l = Math.hypot(...look) || 1;
      // `live` cameras turn into an orbit view when the user grabs the picture. Zoom divides ymag, so cancel it here.
      state.sceneCamera = { live: true, eye: key.eye, forward: look.map((v: number) => v / l), up: key.up, near: host.scene().bounds.radius * 0.0008, ...(key.ymag ? { ymag: key.ymag * Math.max(0.1, state.zoom) } : { yfov: key.yfov }) };
    };

    /** The previous revision under the same load, for the split view. */
    const previous = (scene: any): Record<string, any> => {
      if (!m?.frame || m.frame.load === null || !scene?.fea?.vectors) return {};
      if (beforeFor !== scene) { beforeFor = scene; before = M().createPoser(scene, host.rest(scene)); beforePaint = null; }
      // Both halves share the legend of the current version, so a weaker revision looks hotter instead of the same.
      const peak = (s: any): number => A().simulationPeak(s, field);
      beforePaint = A().simulationMap(scene, field, m.frame.load * peak(scene) / (peak(host.scene()) || peak(scene) || 1), beforePaint).paint;
      return { pose: before.pose(m.frame), displayPaint: beforePaint, paintVersion: state.paintVersion };
    };

    // ---------- Document ----------
    const save = () => {
      const text = JSON.stringify(m.doc);
      memory.set(storeKey, text);
      if (text.length < 200000) try { localStorage.setItem(storeKey, text); } catch { /* private storage is optional */ }
    };
    const restored = () => {
      let text = memory.get(storeKey) || '';
      if (!text) try { text = localStorage.getItem(storeKey) || ''; } catch { return null; }
      try { return text ? M().cleanDoc(JSON.parse(text), host.scene()) : null; } catch { return null; } // the model changed since
    };
    /** After any edit: `bounds` when the movement itself changed. */
    const changed = ({ bounds = true, panel = true, markers = false } = {}) => {
      if (bounds) boundsStale = true;
      if (!markers) { m.doc.markers = m.doc.markers.filter((k: any) => !k.bad); check = null; }
      m.out = clamp(m.out, FRAME, m.doc.duration); m.in = clamp(m.in, 0, m.out - FRAME);
      save(); apply(m.time); buildBar();
      if (panel && state.panel === 'motion') host.rebuild();
    };
    const setDoc = (doc: any) => {
      m.doc = doc; m.in = 0; m.out = doc.duration; m.follow = true; m.partsOf = null; raw = []; message = '';
      boundsStale = true; lastTurn = 0;
    };

    const open = (doc: any = null) => {
      const scene = host.scene();
      if (!scene || scene.mode !== '3d' || !M()) return false;
      if (!m) {
        host.resetDesign();
        const custom = host.designControls(), can = M().available(scene);
        m = state.motion = { time: 0, playing: false, speed: 1, loop: scene.toolpath ? 'once' : 'loop', dir: 1, follow: true, fly: null, nav: 'orbit', recording: false, inset: 0, marks, doc: null };
        setDoc(doc || restored() || (can.joint && custom.length ? { ...M().defaultDoc(scene, { type: 'turntable' }), name: 'Mechanism', tracks: M().jointsFromControls(custom, 6) } : M().defaultDoc(scene)));
      } else if (doc) setDoc(doc);
      bar.hidden = false;
      buildBar();
      apply(m.in);
      host.sync();
      return true;
    };
    const close = () => {
      if (!m) return;
      if (job) job.cancelled = true;
      if (check?.job) check.job.aborted = true;
      setNav('orbit');
      if (state.sceneCamera?.live) { host.adopt(state.sceneCamera); state.sceneCamera = null; }
      state.pose = null;
      host.program()?.release();
      m = state.motion = null;
      for (const key of ['explode', 'assemble', 'section', 'load', 'frame']) giveBack(key);
      lastTurn = 0; bar.hidden = true; live = [];
      stage.style.removeProperty('--cad-tl'); stage.classList.remove('has-timeline');
      if (state.panel === 'motion') state.panel = null;
      host.sync(); host.rebuild(); host.schedule();
    };

    const setKey = (track: any, t: number, key: any) => {
      track.keys ||= [];
      const at = track.keys.findIndex((k: any) => Math.abs(k.t - t) < SAME);
      if (at >= 0) track.keys[at] = { ...key, t: track.keys[at].t }; else { track.keys.push({ ...key, t }); track.keys.sort((a: any, b: any) => a.t - b.t); }
    };
    /** Times that carry keys, over all tracks: one row of dots moves them together. */
    const keyTimes = (): number[] => {
      const out: number[] = [];
      for (const track of m.doc.tracks) if (!track.recorded) for (const k of track.keys || []) if (!out.some((t) => Math.abs(t - k.t) < SAME)) out.push(k.t);
      return out.sort((a, b) => a - b).slice(0, 120);
    };

    // ---------- Playback ----------
    const play = (on = !m.playing) => {
      if (job || !m) return;
      m.playing = on; clock = 0;
      if (!on && m.recording) return stopRecording();
      if (on) {
        // Pressing Play follows the camera path again after the user looked around.
        if (!m.recording && !m.fly) m.follow = true;
        m.dir = m.loop === 'reverse' ? -1 : 1;
        if (m.dir > 0 ? m.time >= m.out - 1e-3 : m.time <= m.in + 1e-3) apply(m.dir > 0 ? m.in : m.out);
      }
      buildBar(); host.schedule();
      if (!on && state.panel === 'motion') host.rebuild();
    };
    /** Runs the whole film along the program, without extra keys: only then a line has one place on the ruler. */
    const programOnly = () => { const track = M().trackOf(m.doc, 'program'); return track && !track.keys?.length ? host.program() : null; };
    const step = (dir: number) => { const program = programOnly(); seek(program ? program.stepShare(dir) * m.doc.duration : m.time + dir * FRAME); };
    const seek = (time: number, pause = true) => { if (!m) return; if (pause && m.playing) { m.playing = false; if (m.recording) stopRecording(); buildBar(); } apply(time); };
    /** Advances playback and the fly camera; true while another frame is needed. */
    const tick = (now: number): boolean => {
      if (!m || job) { clock = 0; return false; }
      const moving = Boolean(m.fly && (keys.size || m.nav === 'walk'));
      if (!m.playing && !moving) { clock = 0; return false; }
      const dt = clock ? Math.min(0.1, (now - clock) / 1000) : 0;
      clock = now;
      let more = m.playing;
      if (moving && dt) {
        const scene = host.scene(), stepped = M().stepFly(m.fly, keys, dt, { speed: m.pace, up: state.upAxis, walk: m.nav === 'walk', height: m.height, cast: host.cast });
        if (stepped) flyCamera(scene);
        more ||= keys.size > 0 || stepped;
      } else if (moving) more = true;
      if (m.playing && dt) {
        let t = m.time + dt * (m.recording ? 1 : m.speed) * m.dir;
        const over = m.dir > 0 ? t >= m.out : t <= m.in;
        if (over && m.recording) { apply(m.out); stopRecording(); return true; }
        if (over && m.loop === 'once') { m.playing = false; t = m.out; buildBar(); }
        else if (over && m.loop === 'pingpong') { m.dir *= -1; t = m.dir > 0 ? m.in : m.out; }
        else if (over) t = m.dir > 0 ? m.in + (t - m.out) % (m.out - m.in) : m.out;
        if (m.recording) raw.push(cameraKey(t));
        apply(t);
      }
      // `apply` asks for a frame of its own, and the caller already has one.
      return more;
    };

    // ---------- Camera ----------
    const cameraKey = (t: number) => {
      const cam = host.camera();
      return { t, eye: [...cam.eye], target: [...cam.target], up: [...cam.up], ...(cam.isOrtho ? { ymag: cam.orthoHalfH } : { yfov: cam.fov }), ...(m.fly ? { free: true } : {}) };
    };
    const flyCamera = (scene = host.scene()) => {
      const forward = M().flyForward(m.fly, state.upAxis), reach = scene.bounds.radius * 0.5;
      through({ eye: m.fly.eye, target: m.fly.eye.map((v: number, i: number) => v + forward[i] * reach), up: M().fromDisplay([0, 0, 1], state.upAxis), yfov: m.fly.yfov });
    };
    const setNav = (nav: string) => {
      if (!m || m.nav === nav) return;
      keys.clear();
      const scene = host.scene(), cam = host.camera();
      m.nav = nav;
      stage.classList.toggle('is-flying', nav !== 'orbit');
      if (nav === 'orbit') {
        m.fly = null;
        if (state.sceneCamera?.live) { host.adopt(state.sceneCamera); state.sceneCamera = null; }
      } else {
        const d = M().toDisplay(cam.forward, state.upAxis), R = scene.bounds.radius, meters = 1000 / A().unitToMm(scene.unit);
        // A room or a level gets a person's height and pace; a small part gets both in proportion to itself.
        const real = R > 2.5 * meters;
        m.height = real ? 1.7 * meters : R * 0.16;
        m.pace ||= real && nav === 'walk' ? 2.4 * meters : R * 0.55;
        m.fly ||= { eye: [...cam.eye], yaw: Math.atan2(-d[0], d[1]), pitch: Math.asin(clamp(-d[2], -1, 1)), yfov: cam.isOrtho ? 0.87 : cam.fov, fall: 0 };
        m.follow = false;
        flyCamera(scene);
        (stage.parentElement as HTMLElement | null)?.focus({ preventScroll: true });
      }
      clock = 0; buildBar(); host.schedule();
      if (state.panel === 'motion') host.rebuild();
    };

    const cameraOnly = () => m.doc.tracks.every((t: any) => t.type === 'camera');
    const cameraTrack = () => {
      let track = M().trackOf(m.doc, 'camera');
      // A turntable and a camera path would fight over the same camera.
      m.doc.tracks = m.doc.tracks.filter((t: any) => t.type !== 'turntable');
      if (!track) m.doc.tracks.push(track = { type: 'camera', keys: [] });
      return track;
    };
    const addCameraKey = () => {
      const track = cameraTrack();
      if (track.recorded) { track.recorded = false; track.keys = []; raw = []; }
      let t = m.time;
      const last = track.keys[track.keys.length - 1];
      // Pressing the button again after moving the view means "and then go here", not "replace the last one".
      if (last && Math.abs(last.t - t) < SAME && (cameraOnly() || t + FRAME < m.doc.duration)) {
        t = cameraOnly() ? t + 2 : Math.min(m.doc.duration, t + 2);
        if (t > m.doc.duration) { m.doc.duration = Math.min(M().MAX_SECONDS, t); m.out = m.doc.duration; }
      }
      setKey(track, t, cameraKey(t));
      if (track.keys.length > 1) m.follow = !m.fly;
      m.time = t;
      changed();
    };
    const record = () => {
      if (m.recording) return play(false);
      const track = cameraTrack();
      m.doc.tracks = m.doc.tracks.filter((t: any) => t !== track);
      if (!m.doc.tracks.length) { m.doc.duration = M().MAX_SECONDS; m.in = 0; m.out = m.doc.duration; }
      if (state.sceneCamera?.live && !m.fly) { host.adopt(state.sceneCamera); state.sceneCamera = null; }
      m.follow = false; m.recording = true; m.dir = 1; raw = [];
      apply(m.in);
      raw.push(cameraKey(m.in));
      play(true);
      if (state.panel === 'motion') host.rebuild();
    };
    const smoothPath = () => {
      const track = M().trackOf(m.doc, 'camera'), first = raw[0].t;
      // Keys start with the film even when the recording began at a trimmed start.
      track.keys = M().simplifyPath(raw, host.scene().bounds.radius * 0.0012 * Math.pow(2.4, smoothing)).map((k: any) => ({ ...k, t: Math.max(first, k.t) }));
    };
    const stopRecording = () => {
      m.recording = false; m.playing = false;
      const alone = !m.doc.tracks.length;
      if (raw.length < 3) { raw = []; if (alone) { setDoc(M().defaultDoc(host.scene(), { type: 'turntable' })); } changed(); return; }
      if (alone) { m.doc.duration = Math.max(0.1, raw[raw.length - 1].t); m.out = m.doc.duration; m.in = 0; m.doc.name = 'Camera'; }
      m.doc.tracks.push({ type: 'camera', recorded: true, keys: [] });
      smoothPath();
      setNav('orbit');
      m.follow = true; m.time = m.in;
      changed();
    };

    // ---------- Input from the viewport ----------
    const CODES: Record<string, string> = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd', KeyQ: 'q', KeyE: 'e', KeyC: 'c', ArrowUp: 'arrowup', ArrowDown: 'arrowdown', ArrowLeft: 'arrowleft', ArrowRight: 'arrowright', ShiftLeft: 'shift', ShiftRight: 'shift', Space: ' ' };
    /** True when the key was used. Physical keys, so WASD sits under the same fingers on every layout. */
    const onKey = (event: KeyboardEvent, down: boolean): boolean => {
      if (!m || job) return false;
      const code = CODES[event.code];
      if (m.fly) {
        if (down && event.key === 'Escape') { setNav('orbit'); return true; }
        if (!code) return false;
        if (down) keys.add(code); else keys.delete(code);
        host.schedule();
        return true;
      }
      if (!down) return false;
      if (event.key === ' ') play();
      else if (event.key === '.') step(1);
      else if (event.key === ',') step(-1);
      else return false;
      return true;
    };
    const onLook = (drag: any, dx: number, dy: number): boolean => {
      if (!m?.fly) return false;
      drag.flyFrom ||= { yaw: m.fly.yaw, pitch: m.fly.pitch };
      m.fly.yaw = drag.flyFrom.yaw - dx * 0.0045;
      m.fly.pitch = clamp(drag.flyFrom.pitch + dy * 0.0045, -1.52, 1.52);
      flyCamera(); host.schedule();
      return true;
    };
    const onWheel = (factor: number): boolean => {
      if (!m?.fly) return false;
      m.pace = clamp(m.pace * factor, host.scene().bounds.radius * 0.01, host.scene().bounds.radius * 20);
      for (const update of live) update();
      return true;
    };
    /** The user took the camera: keep playing, but leave the path until Play is pressed again. */
    const detach = () => {
      if (!m) return;
      if (m.fly) { m.fly = null; m.nav = 'orbit'; keys.clear(); stage.classList.remove('is-flying'); buildBar(); }
      if (m.follow) { m.follow = false; for (const update of live) update(); }
    };

    // ---------- Bar ----------
    let head: HTMLElement | null = null, clockText: HTMLElement | null = null, ruler: HTMLElement | null = null;
    const pct = (t: number) => `${(clamp(t / m.doc.duration, 0, 1) * 100).toFixed(3)}%`;
    const syncBar = () => {
      if (!m || !head) return;
      head.style.left = pct(m.time);
      const program = m.frame?.program ?? null;
      clockText!.textContent = program !== null && host.program() ? host.program().clock(program) : m.recording && m.doc.duration >= M().MAX_SECONDS ? `${m.time.toFixed(1)} s` : `${m.time.toFixed(2)} / ${num(m.doc.duration, 2)} s`;
      ruler!.setAttribute('aria-valuenow', m.time.toFixed(2)); ruler!.setAttribute('aria-valuetext', `${m.time.toFixed(2)} seconds`);
      for (const update of live) update();
    };
    const button = (icon: string, title: string, action: string, run: () => void, cls = '') => {
      const b = el('button', `cad-tl-btn${cls ? ` ${cls}` : ''}`) as HTMLButtonElement;
      b.type = 'button'; b.innerHTML = host.icon(icon); b.title = title; b.setAttribute('aria-label', title); b.dataset.motion = action;
      b.addEventListener('click', (e) => { e.stopPropagation(); run(); (bar.querySelector(`[data-motion="${action}"]`) as HTMLElement | null)?.focus({ preventScroll: true }); });
      return b;
    };
    function buildBar() {
      if (!m) return;
      ruler = el('div', 'cad-tl-ruler') as HTMLElement;
      ruler.tabIndex = 0;
      for (const [k, v] of Object.entries({ role: 'slider', 'aria-label': 'Timeline', 'aria-valuemin': '0', 'aria-valuemax': String(m.doc.duration) })) ruler.setAttribute(k, v);
      const line = el('div', 'cad-tl-line'), range = el('div', 'cad-tl-range');
      range.style.left = pct(m.in); range.style.right = `${100 - parseFloat(pct(m.out))}%`;
      line.append(range);
      for (const mark of [...m.doc.markers, ...(programOnly()?.marks() || []).map((k: any) => ({ ...k, t: k.at * m.doc.duration }))]) { const i = el('i', `cad-tl-mark${mark.bad ? ' is-bad' : ''}`); i.style.left = pct(mark.t); i.title = mark.label; line.append(i); }
      for (const t of keyTimes()) { const i = el('i', 'cad-tl-key'); i.style.left = pct(t); i.dataset.t = String(t); i.title = `${num(t, 2)} s · drag to move`; line.append(i); }
      for (const side of ['in', 'out']) { const i = el('i', `cad-tl-trim is-${side}`); i.style.left = pct(m[side]); i.dataset.trim = side; i.title = side === 'in' ? 'Start · drag to trim' : 'End · drag to trim'; line.append(i); }
      head = el('i', 'cad-tl-head'); line.append(head);
      ruler.append(line);
      ruler.addEventListener('pointerdown', onRuler);
      ruler.addEventListener('keydown', (e) => {
        const by = { PageDown: -1, PageUp: 1 }[e.key], arrow = { ArrowLeft: -1, ArrowRight: 1 }[e.key], to = e.key === 'Home' ? m.in : e.key === 'End' ? m.out : by ? m.time + by : null;
        if (e.key === ' ') play(); else if (arrow) step(arrow); else if (to === null) return; else seek(to);
        e.preventDefault(); e.stopPropagation();
      });

      const row = el('div', 'cad-tl-row'), group = (...items: (HTMLElement | false)[]) => { const g = el('div', 'cad-tl-group'); g.append(...items.filter(Boolean)); return g; };
      clockText = el('span', 'cad-tl-time');
      const speed = el('select', 'cad-tl-speed') as HTMLSelectElement;
      speed.title = 'Speed'; speed.setAttribute('aria-label', 'Playback speed');
      for (const v of SPEEDS) speed.add(new Option(`${v}×`, String(v), false, v === m.speed));
      speed.addEventListener('change', () => { m.speed = Number(speed.value); if (state.panel === 'motion' && tab === 'export') host.rebuild(); });
      const at = LOOPS.findIndex(([id]) => id === m.loop), next = LOOPS[(at + 1) % LOOPS.length];
      const loop = button(`motion-${m.loop}`, `${LOOPS[at][1]} · click for ${next[1].toLowerCase()}`, 'loop', () => { m.loop = next[0]; m.dir = m.loop === 'reverse' ? -1 : 1; buildBar(); if (state.panel === 'motion' && tab === 'export') host.rebuild(); }, 'is-extra');
      const flying = m.nav !== 'orbit';
      const fly = button('motion-fly', flying ? 'Back to orbit (Esc)' : 'Fly through the model: WASD, drag to look', 'fly', () => setNav(flying ? 'orbit' : 'fly'), 'is-extra');
      fly.setAttribute('aria-pressed', String(flying));
      const rec = button('motion-record', m.recording ? 'Stop recording' : 'Record your camera movement', 'record', record, `is-record${m.recording ? ' is-on' : ''}`);
      rec.setAttribute('aria-pressed', String(m.recording));
      const show = (id: string) => { tab = id; state.panel = 'motion'; host.sync(); host.rebuild(); host.schedule(); };
      row.append(
        group(button('motion-restart', 'Back to the start', 'restart', () => { if (!m.fly) m.follow = true; seek(m.in, false); }), button('motion-prev', programOnly() ? 'Previous line (,)' : 'Previous frame (,)', 'prev', () => step(-1), 'is-extra'),
          button(m.playing ? 'motion-pause' : 'motion-play', m.playing ? 'Pause (Space)' : 'Play (Space)', 'play', () => play(), 'is-play'), button('motion-next', programOnly() ? 'Next line (.)' : 'Next frame (.)', 'next', () => step(1), 'is-extra')),
        clockText, group(speed, loop), el('span', 'cad-tl-space'),
        group(fly, rec, button('motion-key', 'Add a camera key here', 'key', addCameraKey, 'is-extra')),
        group(host.sendView ? button('motion-send', 'Send this exact view to the AI', 'send', () => { void host.sendView!(); }, 'is-extra') : false,
          button('motion-export', host.scene().triParts.length ? 'Export video, frames or GLB' : 'Export video or frames', 'export', () => show('export')), button('motion-close', 'Close the timeline', 'close', close)),
      );
      bar.classList.toggle('is-recording', m.recording);
      bar.replaceChildren(ruler, row);
      stage.classList.add('has-timeline');
      relayout();
      syncBar();
    }
    /** --cad-tl is the bar's height for the page; the inset is how much of the picture it covers (nothing when the drawer sits in between). */
    function relayout() {
      if (!m) return;
      stage.style.setProperty('--cad-tl', `${bar.offsetHeight ? bar.offsetHeight + 8 : 0}px`);
      const view = stage.querySelector('.cad-canvas') as HTMLElement | null;
      m.inset = bar.offsetHeight && view ? Math.max(0, view.offsetTop + view.offsetHeight - bar.offsetTop) : 0;
    }
    function onRuler(event: PointerEvent) {
      if (event.button !== 0 || !m || job) return;
      event.preventDefault(); event.stopPropagation();
      const line = ruler!.querySelector('.cad-tl-line') as HTMLElement, box = line.getBoundingClientRect(), target = event.target as HTMLElement, trim = target.dataset.trim, from = target.dataset.t === undefined ? null : Number(target.dataset.t);
      const own = ruler!, timeAt = (e: PointerEvent) => clamp((e.clientX - box.left) / Math.max(1, box.width), 0, 1) * m.doc.duration;
      // Remember the key objects: their times change while they are dragged past each other.
      const picked = from === null ? [] : m.doc.tracks.filter((t: any) => !t.recorded).flatMap((t: any) => (t.keys || []).filter((k: any) => Math.abs(k.t - from) < SAME));
      let moved = false;
      own.setPointerCapture?.(event.pointerId);
      if (from !== null) seek(from); else if (!trim) seek(timeAt(event));
      const move = (e: PointerEvent) => {
        if (Math.abs(e.clientX - event.clientX) > 2) moved = true;
        if (!moved || !m) return;
        const t = Math.round(timeAt(e) * 100) / 100;
        if (trim) { if (trim === 'in') m.in = Math.min(t, m.out - 0.1); else m.out = Math.max(t, m.in + 0.1); target.style.left = pct(m[trim]); const r = own.querySelector('.cad-tl-range') as HTMLElement; r.style.left = pct(m.in); r.style.right = `${100 - parseFloat(pct(m.out))}%`; apply(m[trim]); }
        else if (from !== null) { for (const k of picked) k.t = t; for (const track of m.doc.tracks) track.keys?.sort((a: any, b: any) => a.t - b.t); target.style.left = pct(t); apply(t); }
        else apply(timeAt(e));
      };
      const done = () => {
        own.removeEventListener('pointermove', move); own.removeEventListener('pointerup', done); own.removeEventListener('pointercancel', done);
        if (m && moved && from !== null) changed(); else if (m && moved && trim) { buildBar(); if (state.panel === 'motion') host.rebuild(); }
        else if (m && state.panel === 'motion') host.rebuild();
      };
      own.addEventListener('pointermove', move); own.addEventListener('pointerup', done); own.addEventListener('pointercancel', done);
    }

    // ---------- Panel ----------
    const row = (columns: number, ...items: HTMLElement[]) => { const r = el('div', `cad-drawer-pills${columns === 2 ? '' : ` is-${columns}`}`); r.append(...items); drawer.append(r); return r; };
    const toggle = (label: string, title: string, on: boolean, run: () => void) => { const b = pill(label, title, run); b.setAttribute('aria-pressed', String(on)); b.dataset.choice = `Motion:${label}`; return b; };
    /** A slider that follows playback, and writes a key at the current time when it is moved. */
    const keyed = (label: string, track: any, range: Record<string, number>, format: (v: number) => string, toKey = (v: number) => v, fromKey = (v: number) => v) => {
      const value = () => fromKey(M().sampleKeys(track.keys, m.time, 0));
      const input = slider(label, value(), range, format, (v: number) => { if (m.playing) play(false); setKey(track, m.time, { v: toKey(v) }); apply(m.time); }, () => changed({ panel: false })) as HTMLInputElement;
      input.title = 'Sets a key at the current time';
      live.push(() => { if (document.activeElement === input && !m.playing) return; const v = value(); input.value = String(v); (input.nextElementSibling as HTMLElement).textContent = format(v); });
      return input;
    };
    const download = (doc: any) => void deliver('json', async (sink) => { await sink.frame(new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`).buffer as ArrayBuffer); }, 1);

    function build() {
      live = [];
      if (!m && !open()) return;
      drawer.append(host.head('Motion'));
      choices([['animate', 'Animate'], ['camera', 'Camera'], ['export', 'Export']], tab, (id: string) => { tab = id; host.rebuild(); }, 'Motion');
      ({ animate: buildAnimate, camera: buildCamera, export: buildExport } as Record<string, () => void>)[tab]();
      if (message) { const note = el('div', 'cad-drawer-hint', message); note.setAttribute('role', 'status'); drawer.append(note); }
      if (message && tab === 'export') {
        if (reveal) row(1, pill('Show in folder', 'Open the folder with the exported file', reveal)).classList.add('cad-film-reveal');
        drawer.scrollTop = drawer.scrollHeight;
      }
      syncBar();
    }

    function toggleTrack(type: string) {
      const doc = m.doc, scene = host.scene(), has = doc.tracks.some((t: any) => t.type === type);
      if (has) doc.tracks = doc.tracks.filter((t: any) => t.type !== type);
      else if (type === 'joint') {
        const custom = host.designControls();
        doc.tracks.push(...(custom.length ? M().jointsFromControls(custom, doc.duration) : [newJoint()]));
      } else {
        // One of these replaces the other: both decide where the parts are.
        const against: Record<string, string> = { explode: 'assemble', assemble: 'explode' };
        doc.tracks = doc.tracks.filter((t: any) => t.type !== against[type] && !(type === 'turntable' && t.type === 'camera'));
        const untouched = !doc.tracks.length;
        doc.tracks.push(M().preset(type, scene, doc.duration, { axis: type === 'explode' ? host.explodeAxis() : type === 'assemble' ? state.upAxis : 'x' }));
        if (untouched) { const fresh = M().defaultDoc(scene, { type, axis: doc.tracks[0].axis }); doc.duration = fresh.duration; doc.name = fresh.name; doc.tracks = fresh.tracks; m.out = doc.duration; m.in = 0; }
      }
      m.partsOf = null; message = '';
      changed();
    }
    const newJoint = () => {
      const scene = host.scene(), { ids, names } = A().bodiesOf(scene), k = A().unitToMm(scene.unit), body = Math.min(joint.body, names.length - 1), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let t = 0; t < ids.length; t++) if (ids[t] === body) for (let j = 0; j < 9; j++) { const v = scene.positions[t * 9 + j] * k; lo[j % 3] = Math.min(lo[j % 3], v); hi[j % 3] = Math.max(hi[j % 3], v); }
      const slide = joint.kind === 'slide', reach = Math.max(...scene.bounds.size) * k, far = slide ? reach * 0.4 : joint.kind === 'turn' ? 360 : 90, d = m.doc.duration;
      const span = slide ? reach : joint.kind === 'turn' ? 720 : 180;
      return { type: 'joint', joint: joint.kind, name: names[body].slice(0, 40), axis: joint.axis, bodies: [body], min: -span, max: span,
        ...(slide ? {} : { pivot: joint.kind === 'turn' ? lo.map((v, i) => (v + hi[i]) / 2) : lo }),
        keys: joint.kind === 'turn' ? [{ t: 0, v: 0 }, { t: d, v: far, ease: 'linear' }] : [{ t: 0, v: 0 }, { t: d / 2, v: far }, { t: d, v: 0 }] };
    };

    function buildAnimate() {
      const doc = m.doc, scene = host.scene(), can = M().available(scene), has = (type: string) => doc.tracks.some((t: any) => t.type === type);
      row(3, ...Object.entries(TRACK_LABELS).filter(([type]) => can[type]).map(([type, [label, title]]) => toggle(label, title, has(type), () => toggleTrack(type))));
      slider('Length', doc.duration, { min: 0.5, max: Math.max(20, Math.ceil(doc.duration)), step: 0.5 }, (v: number) => `${num(v, 1)} s`, () => {}, (v: number) => {
        const trimmed = m.in > 0 || m.out < doc.duration - 1e-3, k = v / doc.duration;
        M().setDuration(doc, v); m.time *= k; m.in = trimmed ? m.in * k : 0; m.out = trimmed ? m.out * k : v;
        changed({ bounds: false });
      });
      for (const track of doc.tracks) ({ clip: clipTrack, load: loadTrack, joint: jointTrack, explode: explodeTrack, assemble: assembleTrack, section: sectionTrack, turntable: turnTrack, program: programTrack } as Record<string, (t: any) => void>)[track.type]?.(track);
      if (has('joint')) jointForm();
      if (can.joint && (has('joint') || has('assemble'))) buildCheck();
      const file = el('input') as HTMLInputElement;
      file.type = 'file'; file.accept = '.json'; file.hidden = true;
      file.onchange = async () => {
        const f = file.files?.[0];
        if (!f) return;
        try {
          if (f.size > 2e6) throw new Error('Motion files must fit in 2 MB.');
          const next = M().cleanDoc(JSON.parse(await f.text()), host.scene());
          if (m) { setDoc(next); changed({ markers: true }); }
        } catch (err) { message = (err as Error).message; host.rebuild(); }
      };
      drawer.append(file);
      row(2, pill('Save motion', 'Write this motion as a .clanker-motion.json file', () => download(doc)), pill('Load motion', 'Open a .clanker-motion.json file, for example one an agent wrote', () => file.click()));
    }
    function programTrack() { hint(`1 s of film shows ${(globalThis as any).cadGcode.clock(host.scene().toolpath.times[host.scene().toolpath.count] / m.doc.duration)} of machine time.`); }
    function clipTrack(track: any) {
      const clips = host.scene().rig.clips;
      if (clips.length < 2) return;
      const select = el('select', 'cad-drawer-select') as HTMLSelectElement;
      select.setAttribute('aria-label', 'Animation clip');
      const current = M().clipIndex(host.scene(), track.clip ?? 0);
      clips.forEach((c: any, i: number) => select.add(new Option(c.name || `Clip ${i + 1}`, String(i), false, i === current)));
      select.addEventListener('change', () => { track.clip = Number(select.value); m.doc.name = clips[track.clip].name || m.doc.name; m.doc.duration = clamp(clips[track.clip].duration, 0.1, M().MAX_SECONDS); m.in = 0; m.out = m.doc.duration; m.time = 0; changed(); });
      drawer.append(select);
    }
    function loadTrack(track: any) {
      const scene = host.scene(), solved = M().restScale(scene);
      section('Load');
      choices([['cycle', 'On and off', 'Up to the solved load and back'], ['ramp', 'Ramp', 'Up to the solved load, then hold'], ['oscillate', 'Swing', 'To the load, through zero, and to the opposite load']], '', (shape: string) => { track.keys = M().LOAD_SHAPES[shape](m.doc.duration, 1); changed(); }, 'Load shape');
      choices([['stress', 'Stress'], ['displacement', 'Deflection']], field, (id: string) => { field = id; apply(m.time); host.rebuild(); }, 'Colours', 2);
      keyed('Level', track, { min: -100, max: 150, step: 1 }, (v) => `${Math.round(v)}%`, (v) => v / 100, (v) => v * 100);
      slider('Exaggerate', track.scale ?? solved, { min: 1, max: Math.max(10, Math.ceil(solved * 5)), step: 0.1 }, (v: number) => `×${num(v)}`, (v: number) => { track.scale = v; apply(m.time); }, () => changed({ panel: false }));
      row(3, ...([['ghost', 'Ghost', 'Show the unloaded shape'], ['arrows', 'Arrows', 'Show forces and supports'], ['legend', 'Legend', 'Show the colour scale']] as [keyof typeof marks, string, string][]).map(([id, label, title]) => toggle(label, title, marks[id], () => { marks[id] = !marks[id]; apply(m.time); host.rebuild(); })));
      hint('One static result, scaled with the load. It does not show vibration, impact or fatigue.');
    }
    function jointTrack(track: any) {
      const slide = track.joint === 'slide', head = el('div', 'cad-drawer-row'), remove = el('button', 'cad-measure-del', '×') as HTMLButtonElement;
      remove.type = 'button'; remove.setAttribute('aria-label', `Remove ${track.name || track.joint}`);
      remove.addEventListener('click', (e) => { e.stopPropagation(); m.doc.tracks = m.doc.tracks.filter((t: any) => t !== track); changed(); });
      head.append(el('span', 'cad-drawer-label', `${track.name || track.joint} · ${track.joint} ${track.axis.toUpperCase()}`), remove);
      drawer.append(head);
      const lo = track.min ?? -180, hi = track.max ?? 180;
      keyed(slide ? 'Travel' : 'Angle', track, { min: lo, max: hi, step: slide ? Math.max(0.01, (hi - lo) / 400) : 1 }, (v) => `${num(v, slide ? 2 : 0)}${slide ? ' mm' : '°'}`);
    }
    function jointForm() {
      const names: string[] = A().bodiesOf(host.scene()).names, select = el('select', 'cad-drawer-select') as HTMLSelectElement;
      section('Another joint');
      select.setAttribute('aria-label', 'Moving body');
      names.slice(0, 400).forEach((name, i) => select.add(new Option(name, String(i), false, i === Math.min(joint.body, names.length - 1))));
      select.onchange = () => { joint.body = Number(select.value); };
      drawer.append(select);
      choices([['hinge', 'Hinge'], ['slide', 'Slide'], ['turn', 'Turn']], joint.kind, (id: string) => { joint.kind = id; host.rebuild(); }, 'Joint kind');
      drawer.append(host.axisPills(joint.axis, (axis) => { joint.axis = axis; host.rebuild(); }, '', { ariaLabel: 'Joint axis' }));
      row(1, pill('Add joint', 'Move this body along with the others', () => { m.doc.tracks.push(newJoint()); changed(); }));
      hint('New hinges turn about the corner of the body. Load a design or motion file for exact pivots.');
    }
    function explodeTrack(track: any) {
      section('Explode');
      const auto = host.explodeAxis();
      drawer.append(host.axisPills(track.axis || auto, (axis) => { track.axis = axis; changed(); }, auto));
      keyed('Spread', track, { min: 0, max: 150, step: 1 }, (v) => `${Math.round(v)}%`, (v) => v / 100, (v) => v * 100);
    }
    function assembleTrack(track: any) {
      section('Assemble');
      drawer.append(host.axisPills(track.axis || state.upAxis, (axis) => { track.axis = axis; changed(); }, '', { ariaLabel: 'Insert direction' }));
      row(2, pill(track.sign < 0 ? 'From below' : 'From above', 'Turn the insert direction around', () => { track.sign = track.sign < 0 ? 1 : -1; changed(); }),
        pill('Reverse order', 'Start with the last body', () => { track.order = [...(track.order || A().bodiesOf(host.scene()).names.map((_: string, i: number) => i))].reverse(); changed(); }));
    }
    function sectionTrack(track: any) {
      section('Section');
      drawer.append(host.axisPills(track.axis || 'x', (axis) => { track.axis = axis; changed({ bounds: false }); }));
      keyed('Cut', track, { min: 0, max: 100, step: 1 }, (v) => `${Math.round(v)}%`, (v) => 1 - v / 100, (v) => (1 - v) * 100);
      row(1, pill('Other side', 'Cut from the opposite side', () => { track.sign = track.sign < 0 ? 1 : -1; changed({ bounds: false }); }));
    }
    function turnTrack(track: any) {
      slider('Turns', track.turns ?? 1, { min: -3, max: 3, step: 0.5 }, (v: number) => num(v), (v: number) => { track.turns = v || 0.5; apply(m.time); }, () => changed({ bounds: false, panel: false }));
    }

    function buildCheck() {
      const running = check?.job && !check.result;
      row(1, pill(running ? 'Stop check' : 'Check for collisions', 'Sample gaps and overlaps through the whole movement', () => {
        if (running) { check.job.aborted = true; check = null; host.rebuild(); } else void runCheck();
      }));
      if (running) { const track = el('div', 'cad-check-progress'), fill = el('i'); fill.style.width = `${Math.round(check.done * 100)}%`; track.append(fill); drawer.append(track); }
      const r = check?.result;
      if (!r) return;
      if (!r.ranges.length) drawer.append(el('span', 'cad-badge is-ok', 'No collisions found'));
      const list = el('div', 'cad-bom');
      for (const hit of r.ranges.slice(0, 40)) {
        const b = el('button', 'cad-bom-row') as HTMLButtonElement;
        b.type = 'button';
        b.append(el('span', '', hit.parts), el('em', '', hit.to > hit.from ? `${num(hit.from, 2)}–${num(hit.to, 2)} s` : `${num(hit.from, 2)} s`));
        b.addEventListener('click', (e) => { e.stopPropagation(); seek(hit.from); });
        list.append(b);
      }
      if (r.ranges.length) drawer.append(list);
      if (r.tightest) hint(`Tightest gap ${num(r.tightest.gap, 2)} mm at ${num(r.tightest.t, 2)} s.`);
      hint(`Checked ${r.samples} positions, ${num(r.step, 2)} s apart.${r.atRest.length ? ` ${r.atRest.length} contact${r.atRest.length === 1 ? '' : 's'} already in the model are not counted.` : ''}`);
    }
    async function runCheck(options: Record<string, any> = {}) {
      const mine: any = check = { job: { aborted: false }, done: 0, result: null }, scene = host.scene();
      host.rebuild();
      try {
        const result = await M().checkMotion(scene, m.doc, M().createPoser(scene, { normals: host.rest(scene).normals, fallbackAxis: state.upAxis }), {
          ...options, signal: mine.job, onProgress: (done: number) => { mine.done = done; const fill = drawer.querySelector('.cad-check-progress i') as HTMLElement | null; if (fill) fill.style.width = `${Math.round(done * 100)}%`; },
        });
        if (check !== mine || !m) return null;
        mine.result = result;
        m.doc.markers = m.doc.markers.filter((k: any) => !k.bad).concat(result.ranges.slice(0, 60).map((r: any) => ({ t: r.from, label: `Collision: ${r.parts}`, bad: true })));
        changed({ bounds: false, markers: true });
        return result;
      } catch (err) {
        if (check === mine) check = null;
        if ((err as Error)?.name !== 'AbortError') { message = (err as Error).message; host.rebuild(); }
        return null;
      }
    }

    function buildCamera() {
      const track = M().trackOf(m.doc, 'camera'), R = host.scene().bounds.radius;
      choices([['orbit', 'Orbit', 'Turn around the model'], ['fly', 'Fly', 'Move freely through the model'], ['walk', 'Walk', 'Stay on the ground and stop at walls']], m.nav, setNav, 'Navigation');
      if (m.fly) {
        const pace = slider('Speed', Math.log2(m.pace / R), { min: -6, max: 4, step: 0.1 }, () => `${num(m.pace, m.pace < 10 ? 2 : 0)} ${host.scene().unit || 'mm'}/s`, (v: number) => { m.pace = R * 2 ** v; }) as HTMLInputElement;
        live.push(() => { pace.value = String(Math.log2(m.pace / R)); (pace.nextElementSibling as HTMLElement).textContent = `${num(m.pace, m.pace < 10 ? 2 : 0)} ${host.scene().unit || 'mm'}/s`; });
        slider('Lens', Math.round(m.fly.yfov * 180 / Math.PI), { min: 15, max: 110, step: 1 }, (v: number) => `${v}°`, (v: number) => { m.fly.yfov = v * Math.PI / 180; flyCamera(); host.schedule(); });
        hint(m.nav === 'walk' ? 'WASD walks, drag looks around, Shift runs.' : 'WASD moves, Q and E go down and up, drag looks, Shift is faster.');
      }
      section('Camera path');
      const rec = pill(m.recording ? 'Stop' : 'Record', 'Record how you move the view', record);
      rec.classList.toggle('is-recording', m.recording);
      row(2, pill('Add key', 'Keep this view at the current time', addCameraKey), rec);
      if (track?.keys.length) {
        if (track.recorded) {
          hint(`Recorded path · ${track.keys.length} keys`);
          if (raw.length) slider('Smooth', smoothing, { min: 0, max: 6, step: 0.5 }, (v: number) => num(v), (v: number) => { smoothing = v; }, () => { smoothPath(); changed(); });
        } else {
          const list = el('div', 'cad-bom');
          track.keys.forEach((k: any, i: number) => {
            const item = el('div', 'cad-view-row'), go = el('button', 'cad-bom-row') as HTMLButtonElement, del = el('button', 'cad-measure-del', '×') as HTMLButtonElement;
            go.type = del.type = 'button';
            go.append(el('span', '', `Key ${i + 1}`), el('em', '', `${num(k.t, 2)} s`));
            go.addEventListener('click', (e) => { e.stopPropagation(); m.follow = true; if (m.fly) setNav('orbit'); seek(k.t); });
            del.setAttribute('aria-label', `Delete key ${i + 1}`);
            del.addEventListener('click', (e) => { e.stopPropagation(); track.keys.splice(i, 1); if (!track.keys.length) dropCamera(); else changed(); });
            item.append(go, del); list.append(item);
          });
          drawer.append(list);
        }
        const follow = toggle('Follow', 'Look through the path camera', m.follow && !m.fly, () => { if (m.fly) setNav('orbit'); m.follow = !m.follow; if (!m.follow && state.sceneCamera?.live) { host.adopt(state.sceneCamera); state.sceneCamera = null; } apply(m.time); host.rebuild(); });
        live.push(() => follow.setAttribute('aria-pressed', String(m.follow && !m.fly)));
        row(2, follow, pill('Clear path', 'Remove every camera key', dropCamera));
      }
      const keep = [pill('Save view', 'Add this camera to the saved views', () => { host.saveView(''); message = 'Saved under Views.'; host.rebuild(); message = ''; })];
      if (host.sendView) { const send = pill('Send to AI', 'Attach this exact view, with camera, time and selection', () => { void host.sendView!(); }); send.classList.add('is-send'); keep.push(send); }
      row(keep.length, ...keep);
    }
    const dropCamera = () => {
      m.doc.tracks = m.doc.tracks.filter((t: any) => t.type !== 'camera'); raw = [];
      if (state.sceneCamera?.live && !m.fly) { host.adopt(state.sceneCamera); state.sceneCamera = null; }
      changed();
    };

    // ---------- Export ----------
    /** Playback order of the film: trimmed, at the chosen speed, reversed or back and forth like the preview. */
    const filmPlan = () => {
      const span = (m.out - m.in) / m.speed, one = Math.max(1, Math.round(span * film.fps)), back = m.loop === 'pingpong';
      const frames = back ? one * 2 : m.loop === 'loop' ? one : one + 1;
      const at = (i: number) => { const u = back && i > one ? (2 * one - i) / one : i / one; return m.loop === 'reverse' ? m.out - (m.out - m.in) * u : m.in + (m.out - m.in) * u; };
      const box = host.size(), ratio = { view: box.w / Math.max(1, box.h), wide: 16 / 9, square: 1, tall: 9 / 16 }[film.shape] || 1, even = (v: number) => Math.max(160, Math.round(v / 2) * 2);
      const size = ratio >= 1 ? [even(film.size * ratio), even(film.size)] : [even(film.size), even(film.size / ratio)], k = Math.min(1, 4096 / Math.max(...size));
      return { frames, at, seconds: frames / film.fps, width: even(size[0] * k), height: even(size[1] * k) };
    };
    async function deliver(format: string, write: (sink: any, plan: any) => Promise<void>, frames: number, plan: any = {}) {
      const mine = job = { cancelled: false, done: 0 } as any, wasPlaying = m.playing, time = m.time;
      m.playing = false; message = ''; reveal = null;
      let sink: any = null;
      host.rebuild();
      try {
        const name = `${host.name.replace(/\.[^.]+$/, '')}${m.doc.name && format !== 'json' ? ` ${m.doc.name}` : ''}`.slice(0, 100);
        sink = await M().openSink({ name, format, frames, fps: film.fps, width: plan.width, height: plan.height, path: host.filePath });
        if (!sink) return null;
        await write(sink, plan);
        if (mine.cancelled) { sink.cancel(); message = 'Export stopped. Nothing was saved.'; return null; }
        const done = await sink.end();
        message = `Saved ${done.name}`;
        reveal = format === 'json' ? null : sink.reveal;
        return done;
      } catch (err) { sink?.cancel(); message = (err as Error).message; return null; }
      finally {
        job = null; host.filmDone();
        if (m) { apply(time); m.playing = wasPlaying; clock = 0; buildBar(); if (state.panel === 'motion') host.rebuild(); }
      }
    }
    const exportFilm = () => {
      const plan = filmPlan(), jpeg = film.format === 'mp4' || film.format === 'webm';
      if (!m.fly) m.follow = true;
      host.program()?.finish();
      return deliver(film.format, async (sink) => {
        for (let i = 0; i < plan.frames && !job.cancelled; i++) {
          apply(plan.at(i));
          const canvas = await host.film(plan.width, plan.height, film.overlay);
          if (!canvas) throw new Error('The picture could not be rendered.');
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, jpeg ? 'image/jpeg' : 'image/png', 0.95));
          if (!blob) throw new Error('The picture could not be encoded.');
          await sink.frame(await blob.arrayBuffer());
          job.done = (i + 1) / plan.frames;
          const fill = drawer.querySelector('.cad-film-progress i') as HTMLElement | null, text = drawer.querySelector('.cad-film-count');
          if (fill) fill.style.width = `${Math.round(job.done * 100)}%`;
          if (text) text.textContent = `Frame ${i + 1} of ${plan.frames}`;
        }
      }, plan.frames, plan);
    };
    const glb = (): Uint8Array => {
      const scene = host.scene();
      return (globalThis as any).cadMotionGlb.writeGlb(scene, m.doc, { normals: scene.triParts.length ? host.rest(scene).normals : new Float32Array(0), upAxis: state.upAxis, partColor: host.partColor, fallbackAxis: state.upAxis,
        fieldPaint: scene.fea ? A().simulationMap(scene, field).paint : null, explodeAt: (axis: string, amount: number) => host.explodeAt(axis || host.explodeAxis(), amount) });
    };
    function buildExport() {
      if (job) {
        const track = el('div', 'cad-check-progress cad-film-progress'), fill = el('i');
        fill.style.width = `${Math.round(job.done * 100)}%`; track.append(fill);
        drawer.append(track, el('div', 'cad-drawer-hint cad-film-count', job.done ? '' : 'Choose where to save…'));
        const mine = job;
        row(1, pill('Stop', 'Stop the export', () => { mine.cancelled = true; }));
        return;
      }
      const scene = host.scene(), pick = (key: keyof typeof film) => (id: string) => { (film as any)[key] = typeof film[key] === 'number' ? Number(id) : id; message = ''; host.rebuild(); };
      const formats = FORMATS.filter(([id]) => id !== 'glb' || scene.triParts.length);
      choices(formats, film.format, pick('format'), 'Format', formats.length);
      if (film.format === 'glb') {
        const lost = [M().trackOf(m.doc, 'section') && 'the moving cut', m.doc.tracks.some((t: any) => t.type === 'load') && 'arrows, ghost and changing colours'].filter(Boolean);
        hint(`${scene.rig ? 'Skeleton and every clip' : scene.fea ? 'Deformation as a morph target, peak field as colours' : 'Every body as a moving node'}${M().trackOf(m.doc, 'camera') ? ', with the camera path' : ''}.${lost.length ? ` GLB cannot carry ${lost.join(' or ')}.` : ''}`);
      } else {
        choices([['view', 'View', 'Same shape as this window'], ['wide', '16:9'], ['square', '1:1'], ['tall', '9:16']], film.shape, pick('shape'), 'Shape', 4);
        choices([['720', '720'], ['1080', '1080'], ['1440', '1440'], ['2160', '4K']], String(film.size), pick('size'), 'Size', 4);
        choices([['24', '24 fps'], ['30', '30 fps'], ['60', '60 fps']], String(film.fps), pick('fps'), 'Frame rate');
        if (['load', 'joint', 'assemble', 'program'].some((type) => m.doc.tracks.some((t: any) => t.type === type))) row(1, toggle('Labels in the picture', 'Draw arrows, colour scale and values into every frame', film.overlay, () => { film.overlay = !film.overlay; host.rebuild(); }));
        const plan = filmPlan();
        hint(`${plan.width} × ${plan.height} · ${num(plan.seconds)} s · ${plan.frames} frames`);
      }
      const go = pill(film.format === 'glb' ? 'Export GLB' : 'Export', 'Choose a file and export', () => { void (film.format === 'glb' ? deliver('glb', async (sink) => { await sink.frame(glb().buffer as ArrayBuffer); }, 1) : exportFilm()); });
      go.classList.add('is-primary'); go.dataset.action = 'motion-export';
      row(1, go).classList.add('cad-film-export');
    }

    /** Points of the camera path, drawn while the user looks at it from outside. */
    const path = () => {
      const track = m && !m.follow && !m.fly && state.panel === 'motion' && tab === 'camera' ? M().trackOf(m.doc, 'camera') : null;
      if (!track?.keys.length) return null;
      const steps = Math.min(160, Math.max(24, track.keys.length * 12)), a = track.keys[0].t, b = track.keys[track.keys.length - 1].t;
      return { line: Array.from({ length: steps + 1 }, (_, i) => M().sampleCamera(track, a + (b - a) * i / steps).eye), keys: track.recorded ? [] : track.keys.map((k: any) => k.eye), now: M().sampleCamera(track, m.time) };
    };

    return {
      open, close, build, tick, seek, play, glb, previous, path, detach, onKey, onLook, onWheel, runCheck, film,
      isOpen: () => Boolean(m), isFlying: () => Boolean(m?.fly), releaseKeys: () => { keys.clear(); },
      load: (input: any) => open(M().cleanDoc(input, host.scene())),
      preset: (type: string, opts: Record<string, any> = {}) => {
        if (type !== 'joint') return open(M().defaultDoc(host.scene(), { ...opts, type }));
        const custom = host.designControls(), duration = opts.duration || 6;
        if (!custom.length) throw new Error('Joints need a controls file with a hinge, slide or turn, or a motion file.');
        return open({ version: 1, name: 'Mechanism', duration, tracks: M().jointsFromControls(custom, duration), markers: [] });
      },
      /** Shows this share of a program; false when the timeline does not run one. */
      seekProgram: (share: number) => { if (!m || job || !programOnly()) return false; seek(share * m.doc.duration); return true; },
      refresh: () => buildBar(),
      doc: () => (m ? JSON.parse(JSON.stringify(m.doc)) : null),
      relayout,
      /** What the AI is told about the moment on screen. */
      describe: () => {
        if (!m?.frame) return null;
        const f = m.frame, out: Record<string, any> = { name: m.doc.name, time: Number(m.time.toFixed(3)), duration: Number(m.doc.duration.toFixed(3)), tracks: m.doc.tracks.map((t: any) => t.type) };
        if (f.clip) out.clip = host.scene().rig.clips[f.clip.index].name;
        if (f.load !== null) { out.loadPercent = Math.round(f.load * 100); out.deformationScale = Number(num(f.loadScale, 2)); }
        if (f.joints.length) out.joints = f.joints.slice(0, 12).map(({ track, value }: any) => `${track.name || track.joint} ${num(value, 2)}${track.joint === 'slide' ? ' mm' : '°'}`);
        if (f.assemble) out.step = M().caption(host.scene(), { ...f, load: null, joints: [] });
        return out;
      },
      dispose: () => { if (job) job.cancelled = true; if (check?.job) check.job.aborted = true; m = null; bar.remove(); },
    };
  }

  (globalThis as any).cadTimeline = { create };
})();
