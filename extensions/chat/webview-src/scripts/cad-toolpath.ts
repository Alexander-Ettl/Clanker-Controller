// The G-code view: owns the Program panel and decides what is shown. cad-gcode.ts reads the program, cad-stock.ts removes
// the material, cad-toolpath-gl.ts draws it with the parts from cad-tools.ts, and cad-timeline.ts plays it. Appended to cad-viewer.js by the build.
(() => {
  'use strict';

  interface PathHost {
    state: Record<string, any>; scene: () => any; name: string;
    drawer: HTMLElement; el: (tag: string, cls?: string, text?: string) => any; head: (label: string) => HTMLElement;
    pill: (label: string, title: string, onClick: () => void) => HTMLButtonElement; ui: Record<string, any>;
    schedule: () => void; rebuild: () => void; sync: () => void;
    openPanel: () => void;
    /** Moves the timeline to this share of the program; false when it is closed. */
    seekTimeline: (share: number) => boolean;
    /** The program was read again as another machine. */
    replace: (scene: any) => void;
  }

  const G = () => (globalThis as any).cadGcode;
  const RAMP = ['#3446ad', '#008fc5', '#19bfaa', '#ffce54', '#ef493d'];
  const TYPE_LABELS: Record<string, string> = { flat: 'end mill', ball: 'ball end mill', bull: 'bull nose mill', vbit: 'V-bit', drill: 'drill', turn: 'turning tool', bore: 'boring bar', groove: 'grooving tool', thread: 'threading tool' };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const num = (v: number, d = 1) => String(Number(v.toFixed(d)));
  const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const ramp = (t: number): number[] => { const x = clamp(t, 0, 1) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x)), a = rgb(RAMP[i]), b = rgb(RAMP[i + 1]); return a.map((v, c) => v + (b[c] - v) * (x - i)); };
  /** Clock time for the player: 1:05 or 2:01:05. */
  const watch = (seconds: number): string => { const s = Math.round(seconds), two = (v: number) => String(v).padStart(2, '0'), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${two(m)}` : m}:${two(s % 60)}`; };
  const toolLabel = (t: any): string => (t.name && !t.type ? t.name : `${t.diameter ? `${num(t.diameter, 2)} mm ` : ''}${TYPE_LABELS[t.type] || t.name || 'tool'}`);

  // ---------- Colours ----------
  const MODES: Record<string, [string, string, string][]> = {
    print: [['kind', 'Type', 'What each line is for'], ['speed', 'Speed', 'How fast the head moves'], ['height', 'Height', 'From the bed up'], ['tool', 'Filament', 'Extruder or filament slot'], ['power', 'Fan', 'Part cooling']],
    mill: [['kind', 'Type', 'Rapids, cuts, plunges and drilling'], ['tool', 'Tool', 'One colour per tool'], ['speed', 'Feed', 'Feed rate of the cuts'], ['height', 'Depth', 'From the deepest cut up']],
    lathe: [['kind', 'Type', 'Rapids, cuts and threads'], ['tool', 'Tool', 'One colour per tool'], ['speed', 'Feed', 'Feed rate of the cuts']],
    laser: [['kind', 'Type', 'High power, low power and beam off'], ['power', 'Power', 'S value of the beam'], ['speed', 'Speed', 'Feed rate of the cuts']],
  };
  function valueRange(tp: any, mode: string): [number, number] {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < tp.count; i++) { if (!G().KINDS[tp.kinds[i]].cut || (mode !== 'power' && tp.kinds[i] === G().K.CUSTOM)) continue; const v = mode === 'speed' ? tp.feeds[i] : mode === 'power' ? tp.power[i] : tp.points[i * 3 + 5]; if (v < lo) lo = v; if (v > hi) hi = v; }
    return Number.isFinite(lo) ? [lo, hi] : [0, 1];
  }
  /** One colour per move. The last byte is the kind, so the shader can hide kinds without a new upload. */
  function colorsFor(tp: any, mode: string): Uint8Array {
    const out = new Uint8Array(tp.count * 4), kinds = G().KINDS.map((k: any) => rgb(k.color)), tools = new Map<number, number[]>(tp.toolTable.map((t: any) => [t.id, rgb(t.color)]));
    const [lo, hi] = ['speed', 'power', 'height'].includes(mode) ? valueRange(tp, mode) : [0, 1], span = hi - lo || 1, table = Array.from({ length: 256 }, (_, i) => ramp(i / 255));
    for (let i = 0; i < tp.count; i++) {
      const kind = tp.kinds[i];
      let c = kinds[kind];
      if (mode !== 'kind' && G().KINDS[kind].cut) c = mode === 'tool' ? tools.get(tp.tools[i]) || c : table[clamp(Math.round(((mode === 'speed' ? tp.feeds[i] : mode === 'power' ? tp.power[i] : tp.points[i * 3 + 5]) - lo) / span * 255), 0, 255)];
      const o = i * 4;
      out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = kind;
    }
    return out;
  }

  const defaults = (tp: any) => ({ at: null as number | null, show: tp.machine === 'print' ? ~((1 << G().K.TRAVEL) | (1 << G().K.PAUSE)) : ~0, color: 'kind', colors: null as Uint8Array | null, only: false, stock: true, tool: true, machine: true, ahead: true, block: null as any, version: 0 });

  /** The visible move under the pointer; the nearest to the camera wins. */
  function pick(tp: any, look: any, vp: Float32Array, x: number, y: number, w: number, h: number): number {
    const P = tp.points, end = Math.min(tp.count, look?.ahead && tp.machine !== 'print' ? tp.count : Math.ceil(look?.at ?? tp.count)), start = look?.only && tp.layerStart.length ? tp.layerStart[Math.max(0, G().layerAt(tp, (look.at ?? tp.count) - 1e-6))] : 0, show = look?.show ?? ~0;
    let best = -1, depth = Infinity, ax = 0, ay = 0, az = 0, ok = false;
    for (let i = start; i <= end; i++) {
      const o = i * 3, X = P[o], Y = P[o + 1], Z = P[o + 2], q = vp[3] * X + vp[7] * Y + vp[11] * Z + vp[15];
      const bx = ((vp[0] * X + vp[4] * Y + vp[8] * Z + vp[12]) / q * 0.5 + 0.5) * w, by = (0.5 - (vp[1] * X + vp[5] * Y + vp[9] * Z + vp[13]) / q * 0.5) * h, bz = (vp[2] * X + vp[6] * Y + vp[10] * Z + vp[14]) / q, fine = q > 0;
      if (i > start && ok && fine && (show >>> tp.kinds[i - 1]) & 1) {
        const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? clamp(((x - ax) * dx + (y - ay) * dy) / l, 0, 1) : 0, off = Math.hypot(ax + dx * t - x, ay + dy * t - y);
        if (off < 6) { const z = az + (bz - az) * t + off * 1e-5; if (z < depth) { depth = z; best = i - 1; } }
      }
      ax = bx; ay = by; az = bz; ok = fine;
    }
    return best;
  }

  /** One line about the moment on screen, also burned into exported films. */
  function caption(tp: any, at: number): string {
    const g = G(), i = clamp(Math.ceil(at) - 1, 0, tp.count - 1), kind = g.KINDS[tp.kinds[i]].label, feed = tp.feeds[i];
    if (tp.machine === 'print') { const layer = g.layerAt(tp, i); return [layer >= 0 ? `Layer ${layer + 1} / ${tp.layerStart.length}` : '', kind, feed ? `${num(feed / 60, 0)} mm/s` : ''].filter(Boolean).join(' · '); }
    const op = tp.operations[g.lastBefore(tp.operations.map((o: any) => o.seg), i)], tool = tp.toolTable.find((t: any) => t.id === tp.tools[i]);
    return [tp.machine !== 'laser' && op ? op.name : '', tool && tp.machine !== 'laser' ? `${tool.id ? `T${tool.id} ` : ''}${toolLabel(tool)}` : '', kind, feed && g.KINDS[tp.kinds[i]].cut ? `F${num(feed, 0)}` : '', tp.power[i] && g.KINDS[tp.kinds[i]].cut ? `S${num(tp.power[i], 0)}` : ''].filter(Boolean).join(' · ');
  }

  // ---------- Panel and playback ----------
  function create(host: PathHost) {
    const { state, el, drawer, pill } = host, { slider, choices, section, hint, kv } = host.ui;
    let tp = host.scene().toolpath, look: any = state.program = defaults(tp), sim: any = null, timer = 0, gone = false, live: (() => void)[] = [], allChecks = false;
    const total = () => tp.times[tp.count] || 1;

    function startStock() {
      clearTimeout(timer);
      sim = null; look.block = null;
      if (!['mill', 'lathe'].includes(tp.machine) || !tp.stock || !(globalThis as any).cadStock) return;
      sim = (globalThis as any).cadStock.create(tp);
      look.block = sim.stock;
      const turn = () => {
        if (gone) return;
        const more = sim.work(9);
        refresh();
        if (more) timer = window.setTimeout(turn, 0); else settle();
      };
      timer = window.setTimeout(turn, 0);
    }
    /** Crashes are known once the whole program ran. */
    const settle = () => {
      if (!sim || sim.told) return;
      sim.told = true;
      const first = sim.crashes[0];
      if (first) { tp.findings = [{ code: 'crash', level: 'error', text: `Rapid move runs through material${tp.stock.estimated ? ' (estimated block)' : ''}`, line: first.line, seg: first.seg, count: sim.crashes.length }, ...tp.findings]; }
      syncBadge(); host.sync();
      if (state.panel === 'program') host.rebuild();
    };
    const refresh = () => { if (sim?.seek(look.at ?? tp.count)) look.version++; host.schedule(); };
    /** Runs what is left of the simulation now, before a picture or film is taken. */
    const finish = () => { if (sim && sim.done < 1) { clearTimeout(timer); sim.finish(); } settle(); refresh(); };

    const badge = el('button', 'cad-assembly-btn cad-program-now') as HTMLButtonElement, title = el('strong'), detail = el('span');
    badge.type = 'button'; badge.title = 'Show the program: code, steps and checks'; badge.append(title, detail);
    badge.addEventListener('click', (e) => { e.stopPropagation(); host.openPanel(); });
    /** The corner button: the whole job when it is complete, else what the machine is doing. */
    const syncBadge = () => {
      const bad = tp.findings.filter((f: any) => f.level !== 'info'), words = caption(tp, here()).split(' · '), steps = tp.operations.length;
      const [name, rest] = look.at !== null ? [words[0], words.slice(1).join(' · ')]
        : [`${G().MACHINES[tp.machine]}${tp.machine === 'print' ? ` · ${tp.layerStart.length} layers` : steps > 1 && tp.machine !== 'laser' ? ` · ${steps} steps` : ''}`, bad.length ? bad[0].text : G().clock(total())];
      if (title.textContent !== name) title.textContent = name;
      if (detail.textContent !== rest) detail.textContent = rest;
      badge.classList.toggle('is-error', look.at === null && bad[0]?.level === 'error'); badge.classList.toggle('is-warn', look.at === null && bad[0]?.level === 'warn');
    };
    const show = (at: number | null) => { look.at = at !== null && at >= tp.count ? null : at; refresh(); syncBadge(); for (const update of live) update(); };
    /** Shows a moment, given as a share of the machine time. */
    const seekShare = (share: number) => show(G().moveAt(tp, clamp(share, 0, 1) * total()));
    const goTo = (move: number) => { const at = clamp(move, 0, tp.count); if (!host.seekTimeline(G().timeOf(tp, at) / total())) show(at); };
    const here = () => look.at ?? tp.count;
    const moveNow = () => clamp(Math.ceil(here()) - 1, 0, tp.count - 1);
    /** Share of the program one source line before or after this one. */
    const stepShare = (dir: number): number => {
      let i = moveNow();
      const line = tp.lines[i];
      while (i + dir >= 0 && i + dir < tp.count && tp.lines[i] === line) i += dir;
      if (dir < 0) { const before = tp.lines[i]; while (i + 1 < tp.count && tp.lines[i + 1] === before) i++; }
      else while (i + 1 < tp.count && tp.lines[i + 1] === tp.lines[i]) i++;
      return tp.times[i + 1] / total();
    };
    const setMachine = (machine: string) => {
      const next = G().parseGcode(tp.text, host.name, { machine });
      tp = next.toolpath; look = state.program = defaults(tp);
      host.replace(next); startStock(); syncBadge(); host.rebuild();
    };
    const setColor = (id: string) => { look.color = id; look.colors = null; host.schedule(); host.rebuild(); };

    const toggles = (...items: [string, string, string][]) => { const row = el('div', `cad-drawer-pills is-${items.length === 4 ? 2 : 3}`); for (const [key, label, title] of items) { const b = pill(label, title, () => { look[key] = !look[key]; refresh(); host.rebuild(); }); b.setAttribute('aria-pressed', String(Boolean(look[key]))); b.dataset.program = key; row.append(b); } drawer.append(row); };

    function buildCode() {
      const list = el('ol', 'cad-code'), rows = Array.from({ length: 5 }, () => { const li = el('li'), n = el('i'), t = el('span'); li.append(n, t); list.append(li); return { li, n, t }; });
      list.setAttribute('aria-label', 'Program lines around this moment');
      rows.forEach((r, i) => r.li.addEventListener('click', (e: Event) => { e.stopPropagation(); const line = Number(r.n.textContent); if (line && i !== 2) goTo(G().moveOfLine(tp, line) + 1); }));
      drawer.append(list);
      let shown = -1;
      live.push(() => {
        const line = tp.lines[moveNow()];
        if (line === shown) return;
        shown = line;
        rows.forEach((r, i) => { const n = line + i - 2, text = G().lineText(tp, n); r.n.textContent = n > 0 && n <= tp.lineStarts.length ? String(n) : ''; r.t.textContent = text; r.li.title = text; r.li.classList.toggle('is-now', i === 2); });
      });
    }
    function buildLegend() {
      if (look.color !== 'kind') {
        if (look.color === 'tool') { const list = el('div', 'cad-bom'); for (const t of tp.toolTable) { const row = el('div', 'cad-path-row'), dot = el('i'); dot.style.background = t.color; row.append(dot, el('span', '', `${tp.machine === 'print' ? '' : `T${t.id} `}${toolLabel(t)}`), el('em', '', t.assumed ? 'assumed' : '')); list.append(row); } drawer.append(list); return; }
        const [lo, hi] = valueRange(tp, look.color), bar = el('div', 'cad-field-bar'), scale = el('div', 'cad-field-scale'), text = (v: number) => (look.color === 'speed' ? (tp.machine === 'print' ? `${num(v / 60, 0)} mm/s` : `${num(v, 0)} mm/min`) : look.color === 'height' ? `${num(v, 2)} mm` : tp.machine === 'print' ? `${num(v / 2.55, 0)}%` : `S${num(v, 0)}`);
        bar.style.background = `linear-gradient(90deg, ${RAMP.join(', ')})`;
        scale.append(el('span', '', text(lo)), el('span', '', text(hi)));
        drawer.append(bar, scale);
        return;
      }
      const list = el('div', 'cad-bom cad-path-legend');
      for (const { kind, seconds } of G().timeByKind(tp)) {
        if (kind === G().K.PAUSE) continue;
        const info = G().KINDS[kind], on = Boolean((look.show >>> kind) & 1), row = el('button', 'cad-path-row') as HTMLButtonElement, dot = el('i');
        row.type = 'button'; dot.style.background = info.color; row.append(dot, el('span', '', info.label), el('em', '', G().clock(seconds)));
        row.setAttribute('aria-pressed', String(on)); row.title = on ? 'Hide these moves' : 'Show these moves'; row.dataset.kind = info.label;
        row.addEventListener('click', (e) => { e.stopPropagation(); look.show ^= 1 << kind; host.schedule(); host.rebuild(); });
        list.append(row);
      }
      drawer.append(list);
    }
    function buildChecks() {
      const bad = tp.findings.filter((f: any) => f.level !== 'info'), quiet = tp.findings.length - bad.length;
      section('Checks');
      if (sim && sim.done < 1) hint('Running the program through the block…');
      else if (!bad.length) drawer.append(el('span', 'cad-badge is-ok', 'No problems found'));
      const list = el('div', 'cad-path-checks');
      for (const f of (allChecks ? tp.findings : bad).slice(0, 40)) {
        const row = el('button', `cad-path-check is-${f.level}`) as HTMLButtonElement;
        row.type = 'button'; row.append(el('span', '', f.text), el('em', '', [f.line ? `line ${f.line}` : '', f.count > 1 ? `${f.count}×` : ''].filter(Boolean).join(' · ')));
        if (f.line) row.addEventListener('click', (e) => { e.stopPropagation(); goTo(f.seg + 1); }); else row.disabled = true;
        list.append(row);
      }
      if (list.childElementCount) drawer.append(list);
      if (quiet) { const row = el('div', 'cad-drawer-pills is-1'); row.append(pill(allChecks ? 'Hide notes' : `${quiet} note${quiet === 1 ? '' : 's'}`, 'Assumptions and hints about this program', () => { allChecks = !allChecks; host.rebuild(); })); drawer.append(row); }
    }
    function build() {
      const g = G(), s = tp.stats, print = tp.machine === 'print';
      live = [];
      drawer.append(host.head('Program'));
      choices(Object.entries(g.MACHINES).map(([id, label]) => [id, label as string, id === tp.detected ? 'Recognised from the file' : 'Read the program for this machine']), tp.machine, setMachine, 'Machine', 2);
      const now = el('div', 'cad-drawer-hint cad-path-now');
      drawer.append(now); live.push(() => { now.textContent = caption(tp, here()); });
      buildCode();
      if (print && tp.layerStart.length > 1) {
        const input = slider('Layer', Math.max(1, g.layerAt(tp, moveNow()) + 1), { min: 1, max: tp.layerStart.length, step: 1 }, (v: number) => `${v} / ${tp.layerStart.length}`, (v: number) => goTo(v < tp.layerStart.length ? tp.layerStart[v] : tp.count)) as HTMLInputElement;
        input.classList.add('cad-layer-range');
        live.push(() => { const v = Math.max(1, g.layerAt(tp, moveNow()) + 1); if (document.activeElement !== input) input.value = String(v); (input.nextElementSibling as HTMLElement).textContent = `${v} / ${tp.layerStart.length}`; });
      }
      if (tp.operations.length > 1) {
        section('Steps');
        const list = el('div', 'cad-bom'), rows = tp.operations.slice(0, 200).map((op: any, i: number) => {
          const row = el('button', 'cad-bom-row') as HTMLButtonElement;
          row.type = 'button'; row.append(el('span', '', op.name), el('em', '', g.clock(g.timeOf(tp, tp.operations[i + 1]?.seg ?? tp.count) - g.timeOf(tp, op.seg))));
          row.title = `Line ${op.line}${op.tool ? ` · T${op.tool}` : ''}`;
          row.addEventListener('click', (e) => { e.stopPropagation(); goTo(op.seg + 1); });
          list.append(row);
          return row;
        });
        drawer.append(list);
        const seg = tp.operations.map((o: any) => o.seg);
        live.push(() => { const current = g.lastBefore(seg, moveNow()); rows.forEach((r: HTMLElement, i: number) => r.setAttribute('aria-pressed', String(i === current))); });
      }
      buildChecks();
      section('Colour');
      choices(MODES[tp.machine].filter(([id]) => (id !== 'tool' || tp.toolTable.length > 1)), look.color, setColor, 'Colour', MODES[tp.machine].length > 3 ? 2 : 3);
      buildLegend();
      const items: [string, string, string][] = [];
      if (print) items.push(['only', 'One layer', 'Hide the layers below']); else items.push(['stock', tp.machine === 'laser' ? 'Sheet' : 'Block', 'Show the material'], ['ahead', 'Ahead', 'Show the moves still to come']);
      items.push(['tool', print ? 'Head' : tp.machine === 'laser' ? 'Head' : 'Tool', 'Show the tool at this moment']);
      if (print || tp.machine === 'lathe') items.push(['machine', print ? 'Plate' : 'Chuck', print ? 'Show the print bed' : 'Show how the bar is held']);
      toggles(...items);
      drawer.append(kv('Time', `${Math.abs(total() - (s.slicerSeconds || 0)) < 1 ? '' : '≈ '}${g.clock(total())}`));
      if (print) { drawer.append(kv('Filament', `${num(s.filamentMm / 1000, 2)} m · ${s.density ? '' : '≈ '}${num(s.grams, 0)} g`)); if (s.source) drawer.append(kv('Sliced with', s.source)); }
      else drawer.append(kv('Cutting path', `${num(s.cutMm / 1000, 2)} m`));
      if (tp.stock && !print) drawer.append(kv(tp.stock.estimated ? 'Block (estimated)' : 'Block', tp.machine === 'lathe' ? `Ø${num(tp.stock.max[2] * 2)} × ${num(tp.stock.max[0] - tp.stock.min[0])} mm` : [0, 1, 2].map((c) => num(tp.stock.max[c] - tp.stock.min[c])).join(' × ') + ' mm'));
      hint('View only. Machine parts are drawn as an example. Limits, clamps and holders are not checked.');
      for (const update of live) update();
    }
    startStock(); syncBadge();
    return {
      build, badge, seekShare, goTo, stepShare, finish, setMachine, setColor, pick: (vp: Float32Array, x: number, y: number, w: number, h: number) => pick(tp, look, vp, x, y, w, h),
      release: () => { live = []; show(null); },
      clock: (share: number) => `${watch(share * total())} / ${watch(total())}`,
      /** The same choices as the panel, for the CLI. */
      set: ({ machine, color, layer, line, progress }: Record<string, any>) => {
        if (machine && machine !== tp.machine) setMachine(machine);
        if (color) { if (!MODES[tp.machine].some(([id]) => id === color)) throw new Error(`Colours for this program: ${MODES[tp.machine].map(([id]) => id).join(', ')}.`); setColor(color); }
        if (layer !== undefined) { if (!tp.layerStart.length) throw new Error('This program has no layers.'); goTo(tp.layerStart[layer] ?? tp.count); }
        if (line !== undefined) goTo(G().moveOfLine(tp, line) + 1);
        if (progress !== undefined) goTo(G().moveAt(tp, clamp(progress, 0, 1) * total()));
      },
      /** Problems and steps for the timeline, as shares of the program. */
      marks: () => [...tp.operations.slice(1, 60).map((o: any) => ({ at: G().timeOf(tp, o.seg) / total(), label: o.name })), ...tp.findings.filter((f: any) => f.level !== 'info' && f.line).map((f: any) => ({ at: G().timeOf(tp, f.seg) / total(), label: `Line ${f.line}: ${f.text}`, bad: true }))],
      report: () => { finish(); return { ...G().report(tp), ...(sim ? { removed: Number(sim.removed().toFixed(3)) } : {}) }; },
      /** What the assistant gets with an attached view. */
      describe: () => { const i = moveNow(), line = tp.lines[i]; return { machine: tp.machine, line, code: G().lineText(tp, line).slice(0, 120), now: caption(tp, here()), position: G().positionAt(tp, here()).map((v: number) => Number(v.toFixed(3))), complete: look.at === null, findings: tp.findings.filter((f: any) => f.level !== 'info').slice(0, 8).map((f: any) => `${f.line ? `line ${f.line}: ` : ''}${f.text}`) }; },
      dispose: () => { gone = true; clearTimeout(timer); live = []; },
    };
  }

  const createRenderer = (gl: WebGL2RenderingContext) => (globalThis as any).cadToolpathGl.createRenderer(gl);
  const api = { createRenderer, create, colorsFor, defaults, pick, caption, toolLabel };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadToolpath = api;
})();
