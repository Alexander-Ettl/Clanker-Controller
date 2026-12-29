// Profile panels for the 3D viewer: Inspect (mass, print pre-flight, heatmaps), Look, Layers, Points, Views and
// Compare. cad-viewer.ts owns the viewport and passes a small host object. The build appends this to cad-viewer.js.
(() => {
  'use strict';

  interface PanelHost {
    state: Record<string, any>;
    scene: () => any;
    name: string;
    storeKey: string;
    drawer: HTMLElement;
    el: (tag: string, cls?: string, text?: string) => any;
    head: (label: string) => HTMLElement;
    pill: (label: string, title: string, onClick: () => void) => HTMLButtonElement;
    schedule: () => void;
    rebuild: () => void;
    sync: () => void;
    setRenderMode: (mode: string) => void;
    setProjection: (projection: string) => void;
    setSection: (on: boolean, opts?: Record<string, any>) => void;
    setExplode: (on: boolean, opts?: Record<string, any>) => void;
    previewMesh: (triList: Float32Array | null) => void;
    selectParts: (parts: number[]) => void;
    lookThrough: (camera: any) => void;
    /** The free camera on screen, when there is one; saved views keep it exactly. */
    exactCamera: () => any;
    buildMotion: () => void;
    buildProgram: () => void;
    buildBuild?: () => void;
    buildPhysics?: () => void;
    programReport: () => Record<string, any>;
    moveCamera: (view: Record<string, number>) => void;
    slicers: () => ((id: string) => Promise<any> | void) | null;
  }

  const analysis = () => (globalThis as any).cadAnalysis;
  const lookdev = () => (globalThis as any).cadLookdev;
  const CHECKS = {
    thickness: { label: 'Walls', title: 'Wall thickness: red is thinner than the limit', param: 'minWall', unit: 'mm', min: 0.2, max: 6, step: 0.1, name: 'Min wall' },
    draft: { label: 'Draft', title: 'Draft angle against the up axis, for moulding', param: 'minAngle', unit: '°', min: 0.5, max: 10, step: 0.5, name: 'Min draft' },
    clearance: { label: 'Clearance', title: 'Overlaps and tight gaps between parts', param: 'gap', unit: 'mm', min: 0.05, max: 2, step: 0.05, name: 'Min gap' },
    overhang: { label: 'Overhang', title: 'Overhangs, bed contact and floating starts', param: 'limit', unit: '°', min: 20, max: 80, step: 5, name: 'Limit' },
  };
  const LIMITS = { minWall: 1.2, minAngle: 2, gap: 0.2, limit: 45 };

  // Webviews can deny localStorage; the in-memory copy keeps the session working.
  const memory = new Map<string, string>();
  const read = (key: string, fallback: any) => {
    try { return JSON.parse(memory.get(key) ?? localStorage.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; }
  };
  const write = (key: string, value: any) => {
    memory.set(key, JSON.stringify(value));
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private storage is optional */ }
  };

  function create(host: PanelHost) {
    const { state, el, drawer, pill, schedule, rebuild } = host;
    const limits = { ...LIMITS };
    let running: { kind: string; aborted: boolean; done: number } | null = null;
    let mass = null, health = null;
    let clock = 0;

    const num = (v, d = 1) => Number(v.toFixed(d)).toLocaleString('en-US', { maximumFractionDigits: d });
    const kv = (label: string, value: string, tone = '') => {
      const row = el('div', 'cad-kv');
      row.append(el('span', '', label), el('strong', tone ? `is-${tone}` : '', value));
      return row;
    };
    const section = (label: string) => drawer.append(el('div', 'cad-drawer-label', label));
    const hint = (text: string) => drawer.append(el('div', 'cad-drawer-hint', text));
    const slider = (label: string, value: number, { min, max, step }, format: (v: number) => string, onInput: (v: number) => void, onChange?: (v: number) => void) => {
      const row = el('div', 'cad-drawer-slider-row'), input = el('input') as HTMLInputElement, out = el('span', 'cad-drawer-val', format(value));
      input.type = 'range'; input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value);
      input.setAttribute('aria-label', label); input.setAttribute('aria-valuetext', format(value));
      input.addEventListener('input', () => { const v = Number(input.value); out.textContent = format(v); input.setAttribute('aria-valuetext', format(v)); onInput(v); });
      if (onChange) input.addEventListener('change', () => onChange(Number(input.value)));
      row.append(el('span', 'cad-drawer-label', label), input, out);
      drawer.append(row);
      return input;
    };
    /** Row of exclusive pills; `current` is pressed. */
    const choices = (list: [string, string, string?][], current: string, onPick: (id: string) => void, name: string, columns = 3) => {
      const row = el('div', `cad-drawer-pills${columns === 2 ? '' : ` is-${columns}`}`);
      row.setAttribute('role', 'group'); row.setAttribute('aria-label', name);
      for (const [id, label, title] of list) {
        const b = pill(label, title || label, () => { onPick(id); (drawer.querySelector(`[data-choice="${name}:${id}"]`) as HTMLElement | null)?.focus(); });
        b.dataset.choice = `${name}:${id}`;
        b.setAttribute('aria-pressed', String(id === current));
        row.append(b);
      }
      drawer.append(row);
      return row;
    };

    // ---------- Analysis overlays ----------
    const clearAnalysis = () => {
      if (running) running.aborted = true;
      running = null;
      state.analysis = null; state.spots = null; state.ghost = null; state.healthLines = null;
      state.paintVersion += 1;
    };
    const showAnalysis = (result) => {
      state.analysis = result; state.spots = result.spots; state.ghost = result.ghost || null; state.healthLines = null;
      state.paintVersion += 1;
      host.sync(); rebuild(); schedule();
      return result;
    };
    async function runCheck(kind: string, opts: Record<string, any> = {}) {
      const scene = host.scene(), A = analysis();
      if (!scene?.triParts.length || !A) return null;
      clearAnalysis();
      if (kind === 'none') { rebuild(); schedule(); return null; }
      const job = { kind, aborted: false, done: 0 };
      running = job;
      const check = CHECKS[kind];
      if (check && Number.isFinite(opts[check.param])) limits[check.param] = opts[check.param];
      const options = {
        ...limits, ...opts, up: state.upAxis, hidden: state.hiddenParts, signal: job,
        onProgress: (done) => { job.done = done; const bar = drawer.querySelector('.cad-check-progress i') as HTMLElement | null; if (bar) bar.style.width = `${Math.round(done * 100)}%`; },
      };
      rebuild();
      try {
        const result = kind === 'stress' || kind === 'displacement' ? A.simulationMap(scene, kind)
          : kind === 'overhang' ? A.overhangMap(scene, options)
          : kind === 'draft' ? A.draftMap(scene, options)
          : kind === 'thickness' ? await A.thicknessMap(scene, options)
          : kind === 'clearance' ? await A.clearanceMap(scene, options)
          : kind === 'diff' && state.previous ? await A.diffScenes(state.previous, scene, options) : null;
        if (job.aborted) return null;
        running = null;
        if (result) return showAnalysis(result);
      } catch (err) {
        if (running === job) running = null;
        if (err?.name !== 'AbortError') throw err;
      }
      rebuild();
      return null;
    }

    const legend = (container = drawer) => {
      const result = state.analysis;
      if (!result) return;
      const row = el('div', 'cad-legend');
      for (const [color, label] of result.legend) {
        const item = el('span'), dot = el('i');
        dot.style.background = color;
        item.append(dot, label);
        row.append(item);
      }
      container.append(row, el('div', 'cad-drawer-hint', result.summary));
    };
    const checkRow = (kinds: string[]) => {
      const active = running?.kind || state.analysis?.kind || '';
      choices(kinds.map((id) => [id, CHECKS[id].label, CHECKS[id].title]), active, (id) => { void runCheck(active === id ? 'none' : id); }, 'Check', kinds.length > 2 ? 3 : 2);
      const check = CHECKS[active];
      if (!check || !kinds.includes(active)) return;
      slider(check.name, limits[check.param], check, (v) => `${num(v, 2)}${check.unit === '°' ? '°' : ` ${check.unit}`}`, (v) => { limits[check.param] = v; }, () => { void runCheck(active); });
      if (running) {
        const bar = el('div', 'cad-check-progress'), fill = el('i');
        fill.style.width = `${Math.round(running.done * 100)}%`;
        bar.append(fill); drawer.append(bar);
      } else legend();
    };

    // ---------- Local design studies ----------
    const original = host.scene();
    let design = null, values: number[] = [], designTab = 'size', step = 0, target = 0, axis = 'x', motion = 'hinge';
    let savedVisibility = null, pending = 0;
    function initDesign() {
      const A = analysis(), { names, ids } = A.bodiesOf(original), k = A.unitToMm(original.unit);
      const all = names.map((_, i) => i);
      const parts = names.map(() => new Set<number>());
      const lo = names.map(() => [Infinity, Infinity, Infinity]), hi = names.map(() => [-Infinity, -Infinity, -Infinity]);
      for (let t = 0; t < ids.length; t++) {
        const id = ids[t];
        parts[id].add(original.triParts[t]);
        for (let j = 0; j < 9; j++) {
          const v = original.positions[t * 9 + j] * k, a = j % 3;
          lo[id][a] = Math.min(lo[id][a], v); hi[id][a] = Math.max(hi[id][a], v);
        }
      }
      const controls = ['x', 'y', 'z'].map((axis, i) => {
        const value = original.bounds.size[i] * k;
        return { name: axis.toUpperCase(), type: 'stretch', axis, bodies: all, start: original.bounds.min[i] * k,
          value, min: value / 2, max: value * 1.5, step: value / 200 };
      }).filter(c => c.value > 0);
      target = Math.min(names.length - 1, 1);
      design = { names, parts, lo, hi, defaults: controls, controls: [...controls], order: all, custom: false };
      values = controls.map(c => c.value);
      setJoint();
    }
    function setJoint() {
      const { lo, hi, defaults } = design;
      const pivot = lo[target].map((v, i) => motion === 'turn' ? (v + hi[target][i]) / 2 : v);
      const span = motion === 'slide' ? Math.max(...original.bounds.size) * analysis().unitToMm(original.unit) : motion === 'turn' ? 360 : 180;
      design.controls = [...defaults, { type: motion, axis, name: motion === 'slide' ? 'Travel' : 'Angle', bodies: [target], pivot,
        value: 0, min: -span, max: span, step: motion === 'slide' ? span / 200 : 1 }];
      values[defaults.length] = 0;
    }
    function applyDesign() {
      if (pending) cancelAnimationFrame(pending);
      drawer.querySelector('.cad-design-result')?.remove();
      pending = 0;
      clearAnalysis();
      health = mass = null;
      const changed = design.controls.some((c, i) => values[i] !== c.value);
      host.previewMesh(changed ? analysis().designMesh(original, design.controls, values) : null);
    }
    function showStep(next: number) {
      clearAnalysis();
      if (!next && savedVisibility) {
        state.hiddenParts = savedVisibility.hidden;
        host.selectParts(savedVisibility.selected);
        savedVisibility = null;
      } else if (next) {
        savedVisibility ||= { hidden: new Set(state.hiddenParts), selected: [...state.selectedParts] };
        const hidden = new Set<number>();
        design.order.slice(next).forEach(id => design.parts[id].forEach(part => hidden.add(part)));
        state.hiddenParts = hidden;
        host.selectParts([...design.parts[design.order[next - 1]]]);
      }
      step = next;
      schedule();
    }
    function loadDesign(input) {
      if (!original.triParts.length || original.fea || original.rig || original.cloud || original.parts.some(p => !p.triCount))
        throw new Error('Controls require a static surface model.');
      const spec = analysis().designSpec(original, input);
      if (!design) initDesign();
      showStep(0);
      Object.assign(design, spec, { custom: true });
      values = spec.controls.map(c => c.at ?? c.value);
      designTab = spec.controls.some(c => c.type === 'stretch') ? 'size' : spec.controls.length ? 'joint' : spec.order.length > 1 ? 'steps' : 'size';
      applyDesign();
    }
    function designSummary() {
      if (!design) return '';
      const entries = design.controls.flatMap((c, i) => {
        if (values[i] === c.value) return [];
        const unit = ['hinge', 'turn'].includes(c.type) ? '°' : ' mm';
        return [c.name + ' ' + c.type + ' ' + c.axis + ' = ' + num(values[i], 4) + unit + ' (bodies ' + c.bodies.join(', ') + ')'];
      });
      if (step) entries.push('Step ' + step + ' of ' + design.order.length + ' · ' + design.names[design.order[step - 1]]);
      return entries.length ? 'Mesh preview · ' + entries.join(' · ') : '';
    }
    function buildDesign() {
      if (!design) initDesign();
      const { controls, names, order } = design;
      drawer.append(host.head('Design preview'));
      const tabs: [string, string][] = [['size', 'Size'], ['joint', 'Joints']];
      if (order.length > 1) tabs.push(['steps', 'Steps']);
      choices(tabs, designTab, id => { if (step) showStep(0); designTab = id; rebuild(); }, 'Design', tabs.length);
      if (designTab === 'steps') {
        const list = el('div', 'cad-bom');
        const buttons: HTMLButtonElement[] = [];
        let activeBtn: HTMLButtonElement | null = null;
        const update = (v: number) => {
          showStep(v);
          if (activeBtn) activeBtn.setAttribute('aria-pressed', 'false');
          activeBtn = v > 0 && v <= buttons.length ? buttons[v - 1] : null;
          if (activeBtn) {
            activeBtn.setAttribute('aria-pressed', 'true');
            activeBtn.scrollIntoView({ block: 'nearest' });
          }
        };
        const range = slider('Step', step, { min: 0, max: order.length, step: 1 }, v => v ? v + ' / ' + order.length : 'All', update);
        order.forEach((id, i) => {
          const b = el('button', 'cad-bom-row');
          b.type = 'button';
          const pressed = step === i + 1;
          b.setAttribute('aria-pressed', String(pressed));
          if (pressed) activeBtn = b;
          b.append(el('em', '', String(i + 1)), el('span', '', names[id]));
          b.addEventListener('click', () => { range.value = String(i + 1); range.dispatchEvent(new Event('input')); });
          buttons.push(b);
          list.append(b);
        });
        drawer.append(list);
        hint(design.custom ? 'Sequence from the loaded controls.' : 'File order. Load controls to specify a build sequence.');
      } else {
        const joint = designTab === 'joint';
        if (joint && !design.custom) {
          const select = el('select', 'cad-drawer-select');
          select.setAttribute('aria-label', 'Moving body');
          names.forEach((name, i) => select.add(new Option(name, String(i), false, i === target)));
          const resetJoint = () => { setJoint(); applyDesign(); rebuild(); };
          select.onchange = () => { target = Number(select.value); resetJoint(); };
          drawer.append(select);
          choices([['hinge', 'Hinge'], ['slide', 'Slide'], ['turn', 'Turn']], motion, id => { motion = id; resetJoint(); }, 'Joint');
          choices([['x', 'X'], ['y', 'Y'], ['z', 'Z']], axis, id => { axis = id; resetJoint(); }, 'Axis');
        }
        let count = 0;
        controls.forEach((c, i) => {
          if (joint === (c.type === 'stretch')) return;
          count++;
          const suffix = ['turn', 'hinge'].includes(c.type) ? '°' : ' mm';
          slider(c.name, values[i], c, v => num(v, 3) + suffix, v => {
            values[i] = v;
            if (!pending) pending = requestAnimationFrame(applyDesign);
          }, () => { if (pending) applyDesign(); });
        });
        if (!count) hint('No matching controls in this file.');
        if (joint && !design.custom) hint(motion === 'hinge' ? 'Pivot at the minimum corner. Load controls for an exact pivot.' : motion === 'turn' ? 'Axis through the body centre.' : 'Translation along the model axis.');
        if (!joint) hint('Adjust mesh dimensions locally. The source file stays unchanged.');
        if (joint && names.length > 1) {
          const check = pill('Check clearance', 'Sample gaps and interference at this position', () => {
            if (pending) applyDesign();
            void runCheck('clearance');
          });
          check.disabled = Boolean(running);
          drawer.append(check);
          if (state.analysis?.kind === 'clearance') {
            const result = el('div', 'cad-design-result');
            legend(result);
            drawer.append(result);
          }
        }
      }
      const file = el('input') as HTMLInputElement;
      file.type = 'file'; file.accept = '.json'; file.hidden = true;
      const error = el('div', 'cad-drawer-hint'); error.setAttribute('role', 'alert');
      file.onchange = async () => {
        const f = file.files?.[0];
        if (!f) return;
        try {
          if (f.size > 65536) throw new Error('Controls must fit in 64 KB.');
          const spec = JSON.parse(await f.text());
          if (file.isConnected) { loadDesign(spec); rebuild(); }
        } catch (e) { error.textContent = e.message; }
      };
      const actions = el('div', 'cad-drawer-pills');
      actions.append(pill('Load JSON', 'Load dimensions, joints and body order', () => file.click()),
        pill('Reset', 'Restore the source and default controls', () => { showStep(0); initDesign(); applyDesign(); rebuild(); }));
      drawer.append(actions, file, error);
    }

    // ---------- Panels ----------
    const massOf = () => (mass ||= analysis().massProperties(host.scene()));
    const densityRow = (fallback: string) => {
      const saved = state.material || read('clanker.cad.material', '') || fallback;
      const list = analysis().MATERIALS, material = list.find((m) => m.id === saved) || list[0];
      const select = el('select', 'cad-drawer-select') as HTMLSelectElement;
      select.setAttribute('aria-label', 'Material');
      for (const m of list) { const o = el('option', '', `${m.label} · ${m.density} g/cm³`) as HTMLOptionElement; o.value = m.id; o.selected = m === material; select.append(o); }
      select.addEventListener('change', () => { state.material = select.value; write('clanker.cad.material', select.value); rebuild(); });
      drawer.append(select);
      return material;
    };

    function buildEngineering() {
      const scene = host.scene(), A = analysis(), unit = scene.unit || 'mm';
      if (scene.fea) {
        drawer.append(host.head('Linear static FEA'));
        const current = state.analysis;
        choices([['stress', 'Stress'], ['displacement', 'Deflection']], current?.kind, (kind) => {
          host.setRenderMode('hairline');
          void runCheck(kind);
        }, 'Field', 2);
        if (!current || !['stress', 'displacement'].includes(current.kind)) return;
        const { stats, legend } = current;
        const bar = el('div', 'cad-field-bar');
        bar.style.background = 'linear-gradient(90deg,' + legend.slice(0, 5).map(([color]) => color).join(',') + ')';
        const scale = el('div', 'cad-field-scale');
        for (const i of [0, 2, 4]) scale.append(el('span', '', legend[i][1]));
        drawer.append(bar, scale);
        const { study, safetyFactor } = stats;
        const rows = el('div', 'cad-kv-list');
        const fmt = (n: number) => Number(n.toPrecision(4));
        rows.append(kv(current.kind === 'stress' ? 'Peak von Mises' : 'Peak deflection', fmt(stats.peak) + ' ' + stats.unit));
        if (stats.surfaceMax < stats.peak * 0.995) rows.append(kv('Surface peak', fmt(stats.surfaceMax) + ' ' + stats.unit));
        if (safetyFactor != null) rows.append(kv('Safety factor', String(fmt(safetyFactor)), safetyFactor < (study?.margin ?? 1) ? 'bad' : ''));
        if (stats.deformationScale != null) rows.append(kv('Deformation scale', '×' + stats.deformationScale));
        if (study?.material) rows.append(kv('Material', String(study.material.name)));
        if (Number.isFinite(study?.material?.yield_MPa)) rows.append(kv('Yield strength', study.material.yield_MPa + ' MPa'));
        if (stats.weakestPart) rows.append(kv('Weakest part', String(stats.weakestPart)));
        if (Number.isFinite(study?.mesh?.elements)) rows.append(kv('Elements', num(study.mesh.elements, 0)));
        drawer.append(rows);
        for (const check of Array.isArray(stats.checks) ? stats.checks.slice(0, 5) : []) {
          if (check?.status && check.status !== 'passes') drawer.append(el('div', 'cad-badge is-bad', String(check.label) + ' · ' + check.status));
        }
        if (Array.isArray(stats.findings) && stats.findings.length) {
          const details = el('details', 'cad-findings');
          const labels = stats.findings.some(f => f?.type === 'mesh_not_converged') ? 'Mesh did not converge' : 'Solver findings';
          details.append(el('summary', '', labels + ' (' + stats.findings.length + ')'));
          for (const item of stats.findings.slice(0, 50)) {
            const message = item?.summary ?? item?.message;
            if (typeof message === 'string') details.append(el('p', 'cad-drawer-hint', message));
          }
          drawer.append(details);
        }
        for (const load of Array.isArray(study?.loads) ? study.loads.slice(0, 3) : []) {
          if (load?.type) drawer.append(kv(Array.isArray(load.vector_N) ? 'Force' : String(load.type),
            Array.isArray(load.vector_N) ? '[' + load.vector_N.join(', ') + '] N' : String(load.faces?.[0] ?? '')));
        }
        for (const fix of Array.isArray(study?.fixtures) ? study.fixtures.slice(0, 3) : []) {
          if (fix?.type) drawer.append(kv('Support', String(fix.type) + ' · ' + (fix.faces?.[0] || '')));
        }
        hint('Static estimate only. Print layers, infill, impact and fatigue can change failure loads.');
        return;
      }
      drawer.append(host.head('Inspect'));
      const material = densityRow('al6061');
      const m = massOf();
      state.massCenter = m.total.center;
      const hidden = scene.faceRegions ? null : state.hiddenParts;
      const rows = A.billOfMaterials(m, material.density, hidden);
      const volume = rows.reduce((sum, r) => sum + r.volume * r.count, 0);
      const list = el('div', 'cad-kv-list');
      list.append(
        kv('Mass', A.formatMass(volume / 1000 * material.density)),
        kv('Volume', `${num(volume / 1000, 2)} cm³`),
        kv('Surface', `${num(m.total.area / 100, 1)} cm²`),
        kv(rows.length > 1 ? 'Centre (one material)' : 'Centre of mass', `${m.total.center.map((v) => num(v, 1)).join(', ')} ${unit}`),
      );
      drawer.append(list);
      if (rows.length > 1) {
        section(`Parts list · ${rows.reduce((n, r) => n + r.count, 0)}`);
        const bom = el('div', 'cad-bom');
        for (const r of rows.slice(0, 200)) {
          const b = el('button', 'cad-bom-row');
          b.type = 'button'; b.title = `Select ${r.name}`;
          b.append(el('span', '', r.name), el('em', '', r.count > 1 ? `×${r.count}` : ''), el('strong', '', A.formatMass(r.mass * r.count)));
          b.addEventListener('click', (e) => { e.stopPropagation(); host.selectParts(r.parts); });
          bom.append(b);
        }
        drawer.append(bom);
      }
      section('Checks');
      checkRow(rows.length > 1 || A.bodiesOf(scene).names.length > 1 ? ['thickness', 'draft', 'clearance'] : ['thickness', 'draft']);
    }

    const badge = (ok: boolean, good: string, bad: string, title: string) => {
      const b = el('span', `cad-badge ${ok ? 'is-ok' : 'is-bad'}`, ok ? good : bad);
      b.title = title;
      return b;
    };
    function buildPrint() {
      const scene = host.scene(), A = analysis();
      drawer.append(host.head('Pre-flight'));
      health ||= A.meshHealth(scene);
      const t = health.total, badges = el('div', 'cad-badges');
      badges.append(
        badge(!t.open, 'Watertight', `${num(t.open, 0)} open edges`, 'Every edge should belong to two triangles'),
        badge(!t.nonManifold, 'Manifold', `${num(t.nonManifold, 0)} shared edges`, 'Edges used by more than two triangles confuse slicers'),
        badge(!t.flipped && !t.inverted, 'Normals', t.inverted ? 'Inside out' : `${num(t.flipped, 0)} flipped`, 'All triangles should face outward'),
      );
      const plates = A.platesOf(scene), k = A.unitToMm(scene.unit), up = 'xyz'.indexOf(state.upAxis), flat = [0, 1, 2].filter((i) => i !== up);
      const bed = scene.print?.bed || [256, 256];
      const size = [0, 1, 2].map((c) => Math.max(...plates.map((p) => p.size[c])) * k);
      const fits = size[flat[0]] <= bed[0] && size[flat[1]] <= bed[1] || size[flat[1]] <= bed[0] && size[flat[0]] <= bed[1];
      badges.append(badge(fits, `Fits ${bed[0]} × ${bed[1]}`, `Larger than ${bed[0]} × ${bed[1]}`, 'Model size against the build plate'));
      drawer.append(badges);
      if (!health.printable && health.segments.length) {
        const show = pill(state.healthLines ? 'Hide problem edges' : 'Show problem edges', 'Mark open, shared and flipped edges in red', () => {
          state.healthLines = state.healthLines ? null : health.segments;
          rebuild(); schedule();
        });
        show.dataset.action = 'health-lines';
        const row = el('div', 'cad-drawer-pills is-1'); row.append(show); drawer.append(row);
      }
      const material = densityRow('pla'), m = massOf(), list = el('div', 'cad-kv-list');
      list.append(kv('Size', `${size.map((v) => num(v, 1)).join(' × ')} mm`), kv('Solid', `${A.formatMass(m.total.volume / 1000 * material.density)} · ${num(m.total.volume / 1000, 1)} cm³`));
      const p = scene.print;
      if (p?.layerHeight) list.append(kv('Layer', `${p.layerHeight} mm${p.nozzle ? ` · nozzle ${p.nozzle}` : ''}`));
      if (p?.infill) list.append(kv('Infill', String(p.infill)));
      if (p?.printer) list.append(kv('Printer', String(p.printer)));
      if (plates.length > 1) list.append(kv('Plates', String(plates.length)));
      drawer.append(list);
      if (p?.filaments?.length) {
        const row = el('div', 'cad-legend');
        p.filaments.slice(0, 16).forEach((f, i) => { const item = el('span'), dot = el('i'); dot.style.background = f.color || '#888'; item.append(dot, f.type ? `${i + 1} ${f.type}` : String(i + 1)); row.append(item); });
        drawer.append(row);
      }
      section('Checks');
      checkRow(['overhang', 'thickness']);
      const open = /\.(stl|3mf|obj|amf|step|stp)$/i.test(host.storeKey) ? host.slicers() : null;
      if (open) {
        const rawSlicers = (globalThis as any).INSTALLED_SLICERS;
        const hasHostList = Array.isArray(rawSlicers);
        const installed: Array<{ id: string; label: string; icon?: string }> = hasHostList
          ? rawSlicers.filter((s: any) => s?.id && s?.label)
          : [];
        const preferred = scene.sourceProgram?.id || '';
        const list = hasHostList
          ? [...installed].sort((a, b) => (a.id === preferred ? -1 : b.id === preferred ? 1 : 0))
          : [{ id: 'auto', label: 'slicer', icon: '' }];
        if (list.length) {
          const row = el('div', `cad-drawer-pills ${list.length > 1 ? 'is-2' : 'is-1'}`);
          list.forEach((s, idx) => {
            const label = `Open in ${s.label}`;
            const textEl = el('span', '', label);
            const b = pill('', `Open this file in ${s.label}`, async () => {
              b.disabled = true; textEl.textContent = 'Opening…';
              try { const res = await open(s.id); textEl.textContent = res?.message || 'Opened'; } catch (err) { textEl.textContent = err?.message || 'No slicer found'; }
              b.disabled = false;
            });
            if (s.icon && s.icon.startsWith('<svg')) {
              const iconWrap = el('span', 'cad-slicer-icon');
              iconWrap.innerHTML = s.icon;
              b.append(iconWrap);
            }
            b.append(textEl);
            if (idx === 0) b.classList.add('is-primary');
            b.dataset.action = 'open-slicer';
            if (s.id !== 'auto') b.dataset.slicer = s.id;
            row.append(b);
          });
          drawer.append(row);
        }
      }
    }

    function buildLook() {
      const scene = host.scene(), L = lookdev(), look = state.look;
      const set = (patch) => { Object.assign(look, patch); host.sync(); rebuild(); schedule(); };
      drawer.append(host.head('Look'));
      choices([['pbr', 'Materials', 'Show the materials stored in the file'], ['matcap', 'MatCap', 'Even studio clay for judging form']], state.renderMode, (id) => { host.setRenderMode(id); rebuild(); }, 'Style', 2);
      if (state.renderMode === 'matcap') choices(L.MATCAPS.map((id) => [id, L.MATCAP_LABELS[id]]), look.matcap, (matcap) => set({ matcap }), 'MatCap', 2);
      else if (state.renderMode === 'pbr') {
        section('Channel');
        const row = choices(L.CHANNELS.map((id) => [id, L.CHANNEL_LABELS[id]]), look.channel, (channel) => set({ channel }), 'Channel');
        if (!scene.uvs) { const uv = row.querySelector('[data-choice="Channel:uv"]') as HTMLButtonElement; uv.disabled = true; uv.title = 'This file has no UVs'; }
      }
      if (state.renderMode === 'pbr' && look.channel === 'lit') {
        section('Light');
        choices(L.ENVIRONMENTS.map((id) => [id, L.ENVIRONMENT_LABELS[id]]), look.environment, (environment) => set({ environment }), 'Light');
        slider('Angle', Math.round(look.lightYaw * 180 / Math.PI), { min: -180, max: 180, step: 1 }, (v) => `${v}°`, (v) => { look.lightYaw = v * Math.PI / 180; schedule(); }).classList.add('cad-light-range');
        slider('Exposure', look.exposure, { min: 0.3, max: 2.5, step: 0.05 }, (v) => v.toFixed(2), (v) => { look.exposure = v; schedule(); });
      }
      if (state.renderMode === 'matcap') slider('Cavity', look.cavity ?? 0.8, { min: 0, max: 2, step: 0.05 }, (v) => v.toFixed(2), (v) => { look.cavity = v; schedule(); });
      const toggles = el('div', 'cad-drawer-pills');
      const toggle = (label, title, on, action) => { const b = pill(label, title, action); b.setAttribute('aria-pressed', String(on)); b.dataset.choice = `Toggle:${label}`; toggles.append(b); };
      toggle('Wire', scene.wireEdges ? 'Overlay the authored polygon edges' : 'Overlay triangle edges', Boolean(look.wire), () => set({ wire: !look.wire }));
      toggle('Turntable', 'Rotate slowly', Boolean(state.turntable), () => { state.turntable = !state.turntable; clock = 0; rebuild(); schedule(); });
      drawer.append(toggles);
      if (scene.cameras?.length) {
        const select = el('select', 'cad-drawer-select') as HTMLSelectElement;
        select.setAttribute('aria-label', 'Scene camera');
        const free = el('option', '', 'Free camera') as HTMLOptionElement; free.value = '-1'; select.append(free);
        scene.cameras.forEach((c, i) => { const o = el('option', '', c.name || `Camera ${i + 1}`) as HTMLOptionElement; o.value = String(i); select.append(o); });
        select.value = String(state.sceneCamera ? scene.cameras.indexOf(state.sceneCamera) : -1);
        select.addEventListener('change', () => host.lookThrough(scene.cameras[Number(select.value)] || null));
        drawer.append(select);
      }
      hint('Shift-drag turns the light.');
    }

    function buildLayers() {
      const scene = host.scene(), info = analysis().layerInfo(scene, state.upAxis), axis = state.upAxis, sec = state.section;
      drawer.append(host.head('Layers'));
      const k = analysis().unitToMm(scene.unit), at = sec.on && sec.axis === axis && !sec.plane ? Math.round((sec.offset - scene.bounds.min[info.axis]) * k / info.height + 0.5) : info.count;
      const layer = Math.max(1, Math.min(info.count, at));
      const height = kv('Height', `${num(layer * info.height, 2)} mm`);
      slider('Layer', layer, { min: 1, max: info.count, step: 1 }, String, (v) => {
        Object.assign(sec, { on: v < info.count, axis, sign: 1, offset: info.offsetAt(v), ready: true, plane: null, also: [] });
        height.lastElementChild.textContent = `${num(v * info.height, 2)} mm`;
        host.sync(); schedule();
      }).classList.add('cad-layer-range');
      drawer.append(height);
      const row = el('div', 'cad-drawer-pills');
      row.append(pill('Whole model', 'Show every layer', () => { host.setSection(false); state.panel = 'layers'; host.sync(); rebuild(); }));
      drawer.append(row);
      hint(`${info.count.toLocaleString('en-US')} layers of ${info.height} mm${scene.print?.layerHeight ? '' : ' (assumed)'}`);
    }

    function buildPoints() {
      const { cloud } = host.scene(), points = state.points, splat = cloud.kind === 'splat';
      drawer.append(host.head(splat ? 'Gaussian splats' : 'Point cloud'));
      if (splat) choices([['splats', 'Splats'], ['points', 'Points', 'Show only the centres']], points.asPoints ? 'points' : 'splats', (id) => { points.asPoints = id === 'points'; rebuild(); schedule(); }, 'Draw', 2);
      if (splat && !points.asPoints) slider('Scale', points.splatScale, { min: 0.1, max: 2, step: 0.05 }, (v) => `${Math.round(v * 100)}%`, (v) => { points.splatScale = v; schedule(); });
      else {
        slider('Size', points.size, { min: 1, max: 12, step: 0.5 }, (v) => `${v} px`, (v) => { points.size = v; schedule(); });
        slider('Budget', points.budget * 100, { min: 1, max: 100, step: 1 }, (v) => `${Math.round(v)}%`, (v) => { points.budget = v / 100; schedule(); });
      }
      hint(`${cloud.count.toLocaleString('en-US')} ${splat ? 'splats' : 'points'}`);
    }

    // ---------- Saved views ----------
    const viewsKey = `clanker.cad.views:${host.storeKey}`;
    const saveView = (name = '') => {
      const views = read(viewsKey, []), { on, axis, sign, offset, plane, also } = state.section;
      views.push({
        name: name || `View ${views.length + 1}`, yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, panX: state.panX, panY: state.panY, renderMode: state.renderMode, projection: state.projection,
        hidden: [...state.hiddenParts], ...(host.exactCamera() ? { camera: host.exactCamera() } : {}), section: on ? { axis, sign, offset, plane, also } : null, explode: state.explode.on ? { axis: state.explode.axis, amount: state.explode.amount } : null,
      });
      write(viewsKey, views.slice(-24));
      return views;
    };
    const applyView = (view) => {
      const total = host.scene().parts.length;
      state.hiddenParts = new Set(view.hidden.filter((i) => i < total));
      host.setRenderMode(view.renderMode);
      host.setProjection(view.projection);
      host.setExplode(Boolean(view.explode), { ...(view.explode || {}), instant: true });
      if (!view.explode) { state.explodeOffsets = null; state.explodeVersion += 1; state.frame = null; state.explodeShadows = null; }
      Object.assign(state.section, { on: Boolean(view.section), plane: null, also: [] }, view.section || {});
      if (view.section) state.section.ready = true;
      state.panel = 'snapshots';
      host.moveCamera(view);
      if (view.camera) host.lookThrough(view.camera);
      host.sync(); rebuild(); schedule();
    };
    function buildSnapshots() {
      drawer.append(host.head('Saved views'));
      const views = read(viewsKey, []);
      const row = el('div', 'cad-drawer-pills is-1'), save = pill('Save this view', 'Keep the camera, hidden parts, section and style', () => { saveView(); rebuild(); });
      save.dataset.action = 'save-view'; row.append(save); drawer.append(row);
      if (!views.length) { hint('A view keeps the camera, hidden parts, section and style.'); return; }
      const list = el('div', 'cad-bom');
      views.forEach((view, i) => {
        const item = el('div', 'cad-view-row'), open = el('button', 'cad-bom-row'), del = el('button', 'cad-measure-del', '×');
        open.type = del.type = 'button';
        open.append(el('span', '', view.name), el('em', '', [view.section && 'cut', view.explode && 'exploded', view.hidden.length && `${view.hidden.length} hidden`].filter(Boolean).join(' · ')));
        open.addEventListener('click', (e) => { e.stopPropagation(); applyView(view); });
        del.setAttribute('aria-label', `Delete ${view.name}`);
        del.addEventListener('click', (e) => { e.stopPropagation(); write(viewsKey, read(viewsKey, []).filter((_, n) => n !== i)); rebuild(); });
        item.append(open, del); list.append(item);
      });
      drawer.append(list);
    }

    // ---------- Compare with the previous revision ----------
    async function setCompare(mode: string | null) {
      state.compare = state.previous && (mode === 'diff' || mode === 'split') ? mode : null;
      if (state.compare === 'diff') return runCheck('diff');
      if (state.analysis?.kind === 'diff' || running?.kind === 'diff') clearAnalysis();
      host.sync(); rebuild(); schedule();
      return null;
    }
    function buildCompare() {
      drawer.append(host.head('Compare versions'));
      choices([['diff', 'Changes', 'New surface green, removed surface red'], ['split', 'Split', 'Previous version left, current right'], ['off', 'Off']], state.compare || 'off', (id) => { void setCompare(id); }, 'Compare');
      if (running?.kind === 'diff') { const bar = el('div', 'cad-check-progress'), fill = el('i'); fill.style.width = `${Math.round(running.done * 100)}%`; bar.append(fill); drawer.append(bar); }
      else if (state.analysis?.kind === 'diff') {
        legend();
        const s = state.analysis.stats;
        if (s.partsBefore !== s.partsAfter) hint(`Parts: ${s.partsBefore} → ${s.partsAfter}`);
      } else hint('Compares with the version shown before the last file change.');
    }

    // ---------- Motion ----------
    const stopMotion = () => { state.turntable = false; };
    /** Advances the slow turntable; true while another frame is needed. Everything else moves through the timeline. */
    const tick = (now: number): boolean => {
      if (!state.turntable) { clock = 0; return false; }
      const dt = clock ? Math.min(0.1, (now - clock) / 1000) : 0;
      clock = now;
      if (!state.dragging) state.yaw += dt * 0.55;
      return true;
    };

    const BUILD = {
      design: buildDesign,
      inspect: () => (state.profile === 'print' ? buildPrint() : buildEngineering()),
      build: () => host.buildBuild?.(),
      physics: () => host.buildPhysics?.(),
      motion: () => host.buildMotion(), program: () => host.buildProgram(), look: buildLook, layers: buildLayers, points: buildPoints, snapshots: buildSnapshots, compare: buildCompare,
    };
    return {
      has: (kind: string) => kind in BUILD,
      build: (kind: string) => BUILD[kind](),
      dispose: () => { cancelAnimationFrame(pending); clearAnalysis(); },
      loadDesign, designSummary, runCheck, setCompare, clearAnalysis, saveView, applyView, stopMotion, tick,
      ui: { slider, choices, section, hint, kv },
      /** The timeline animates the source model: drop a design preview, but keep the loaded joints. */
      resetDesign: () => {
        if (!design) return;
        showStep(0);
        const moved = design.controls.some((c, i) => values[i] !== c.value);
        values = design.controls.map((c) => c.value);
        if (moved) applyDesign();
      },
      jointControls: () => (design?.custom ? design.controls.filter((c) => c.type !== 'stretch') : []),
      views: () => read(viewsKey, []),
      /** Numbers behind the panels, for the CLI and for "Ask about selection". */
      report: (densities: [string, number | string][] | null = null) => {
        const scene = host.scene(), A = analysis(), m = massOf(), material = A.MATERIALS.find((x) => x.id === state.material);
        const round = (v, d = 2) => Number(v.toFixed(d));
        if (scene.toolpath) return { profile: state.profile, ...host.programReport() };
        if (!scene.triParts.length) return { profile: state.profile, points: scene.cloud?.count || 0 };
        health ||= A.meshHealth(scene);
        return {
          ...(designSummary() ? { design: designSummary() } : {}),
          ...(scene.fea && ['stress', 'displacement'].includes(state.analysis?.kind) ? { fea: { field: state.analysis.kind, ...state.analysis.stats } } : {}),
          profile: state.profile, volumeCm3: round(m.total.volume / 1000, 3), areaCm2: round(m.total.area / 100), volumeCentroid: m.total.center.map((v) => round(v)), unit: scene.unit || 'mm',
          bodies: A.bodiesOf(scene).names.length, watertight: health.watertight, printable: health.printable, meshProblems: health.total,
          // Without a density for each part there is only a volume centroid, which is not where a mixed assembly balances.
          ...(densities ? (({ grams, centerOfMass, parts, unweighed, unused }) => ({
            mass: {
              grams: round(grams), centerOfMass: centerOfMass?.map((v) => round(v)) || null,
              ...(unweighed.length ? { unweighed: [...new Set(unweighed)] } : {}), ...(unused.length ? { unusedRules: unused } : {}),
              parts: parts.map((p) => ({ name: p.name, density: p.density, grams: round(p.grams) })),
            },
          }))(A.weigh(m, densities, scene.faceRegions ? null : state.hiddenParts))
            : material ? { material: material.label, massGrams: round(m.total.volume / 1000 * material.density) } : {}),
          parts: A.billOfMaterials(m, material?.density || 1).slice(0, 60).map((r) => ({ name: r.name, count: r.count, volumeCm3: round(r.volume / 1000, 3) })),
        };
      },
    };
  }

  const profileKey = (key: string) => `clanker.cad.profile:${key}`;
  (globalThis as any).cadPanels = {
    create, CHECKS,
    savedProfile: (key: string) => read(profileKey(key), ''),
    saveProfile: (key: string, id: string) => write(profileKey(key), id),
  };
})();
