import {
  CURRENT_FAMILY_CSS,
  DOT_MATRIX_BY_ID,
  DOT_MATRIX_CATEGORIES,
  DOT_MATRIX_FAMILIES,
  DOT_MATRIX_GLYPHS,
  createGlyphSvg,
  currentSvgMarkup,
  renderKineticInto,
  renderStaticInto,
  type DotMatrixCategoryId,
  type DotMatrixFamily,
  type DotMatrixGlyph,
  type KineticDot,
} from './dot-matrix-catalog.js';

export interface DotMatrixPageHandle {
  setActive(on: boolean): void;
  selectGlyph(id: string): void;
}

type ScopeFilter = 'all' | 'shipped' | 'proposed' | DotMatrixCategoryId;
type FamilyFocus = 'all' | DotMatrixFamily;

interface RenderTarget {
  readonly glyph: DotMatrixGlyph;
  readonly mode: 'static' | 'kinetic';
  readonly svgs: readonly SVGSVGElement[];
  readonly host: HTMLElement;
}

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing Dot Matrix element #${id}`);
  return el as T;
};

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function morphCurrentContainer(container: HTMLElement, nextGlyph: DotMatrixGlyph, animate: boolean): void {
  const prevSvg = container.querySelector('svg');
  const oldDots: Array<{ x: number; y: number; r: number; opacity: number }> = [];
  if (animate && prevSvg) {
    const box = prevSvg.getBoundingClientRect();
    if (box.width > 0) {
      const scale = 16 / box.width;
      prevSvg.querySelectorAll('circle').forEach((circle) => {
        const rect = circle.getBoundingClientRect();
        let opacity = 1;
        for (let node: Element | null = circle; node && node !== container; node = node.parentElement) {
          opacity *= Number(getComputedStyle(node).opacity);
        }
        oldDots.push({
          x: (rect.x + rect.width / 2 - box.x) * scale,
          y: (rect.y + rect.height / 2 - box.y) * scale,
          r: (rect.width / 2) * scale,
          opacity,
        });
      });
    }
  }
  container.innerHTML = currentSvgMarkup(nextGlyph);
  if (!oldDots.length) return;
  const svg = container.querySelector('svg');
  if (!svg) return;
  const next = Array.from(svg.querySelectorAll('circle')).map((circle) => ({
    circle,
    x: circle.cx.baseVal.value,
    y: circle.cy.baseVal.value,
  }));
  if (!next.length) return;
  type Pt = { x: number; y: number };
  const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  const nearest = <T extends Pt>(to: Pt, list: T[]) =>
    list.reduce((best, other) => (dist(to, other) < dist(to, best) ? other : best));
  const pairs = oldDots.flatMap((a) => next.map((b) => ({ a, b, d: dist(a, b) }))).sort((p, q) => p.d - q.d);
  const source = new Map<(typeof next)[number], (typeof oldDots)[number]>();
  const used = new Set<(typeof oldDots)[number]>();
  for (const { a, b } of pairs) {
    if (!used.has(a) && !source.has(b)) {
      used.add(a);
      source.set(b, a);
    }
  }
  next.forEach((to, i) => {
    const start = source.get(to) || { ...nearest(to, oldDots), r: 0.4 };
    to.circle.animate(
      [{ cx: `${start.x}px`, cy: `${start.y}px`, r: `${start.r}px`, opacity: Math.max(start.opacity, 0.35) }, {}],
      { duration: 260, delay: i * 8, easing: 'cubic-bezier(0.34, 1.25, 0.5, 1)', fill: 'backwards' },
    );
  });
}

export function createDotMatrixPage(): DotMatrixPageHandle {
  const page = byId('page-dot-matrix');
  const rail = byId('dotMatrixList');
  const doc = byId('dotMatrixDoc');
  const shownCount = byId('dotMatrixShown');
  const wbTitle = byId('dmWbName');
  const wbKey = byId('dmWbKey');
  const wbGrid = byId('dmWbGrid');
  const wbBadge = byId('dmWbBadge');
  const wbCols = byId('dmWbCols');
  const wbPrev = byId<HTMLButtonElement>('dmWbPrev');
  const wbNext = byId<HTMLButtonElement>('dmWbNext');
  const wbAuto = byId<HTMLButtonElement>('dmWbAuto');
  const searchInput = byId<HTMLInputElement>('dmSearch');
  const speedSeg = byId('dmSpeedSeg');
  const sizeSeg = byId('dmSizeSeg');
  const backplateBtn = byId<HTMLButtonElement>('dmBackplateBtn');
  const reducedBtn = byId<HTMLButtonElement>('dmReducedBtn');
  const sectionsHost = byId('dmSections');
  const emptyBox = byId('dmEmpty');

  if (!document.getElementById('atlas-dm-current-style')) {
    const style = document.createElement('style');
    style.id = 'atlas-dm-current-style';
    style.textContent = CURRENT_FAMILY_CSS;
    document.head.append(style);
  }

  let active = false;
  let scope: ScopeFilter = 'all';
  let familyFocus: FamilyFocus = 'all';
  let query = '';
  let speed = 1;
  let paused = false;
  let showBackplate = true;
  let reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let previewSizePx = 16;
  let autoCycle = false;
  let selectedId = 'search';

  let raf = 0;
  let animTime = 0.65;
  let lastFrameMs = 0;
  let lastCycleMs = 0;
  let morphFromDots: KineticDot[] = [];
  let morphStartedAt = -10;
  let lastKineticDots: KineticDot[] = [];
  let currentTargets: HTMLElement[] = [];
  let renderTargets: RenderTarget[] = [];
  let visibleCards = new Set<HTMLElement>();
  let cardEls = new Map<string, HTMLElement>();

  const cardObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (entry.isIntersecting) visibleCards.add(el);
        else visibleCards.delete(el);
      }
      if (active) paintFrame(animTime, false);
    },
    { root: doc, rootMargin: '120px 0px' },
  );

  // Workbench preview slots per family
  const wbSlot = {
    current: { col: make('div', 'dm-wb-col'), x1: make('span', 'dm-box dm-cur'), loupe: make('span', 'dm-box is-loupe dm-cur'), label: make('span', 'dm-status-label'), detail: make('span', 'dm-status-detail'), clock: make('span', 'dm-status-clock', '4s'), meta: make('span', '', '16×16 CSS') },
    static: { col: make('div', 'dm-wb-col'), x1: make('span', 'dm-box'), loupe: make('span', 'dm-box is-loupe'), svg1: createGlyphSvg(), svgLoupe: createGlyphSvg(), label: make('span', 'dm-status-label'), detail: make('span', 'dm-status-detail'), clock: make('span', 'dm-status-clock', '4s'), meta: make('span', '', '5×5') },
    kinetic: { col: make('div', 'dm-wb-col'), x1: make('span', 'dm-box'), loupe: make('span', 'dm-box is-loupe'), svg1: createGlyphSvg(), svgLoupe: createGlyphSvg(), label: make('span', 'dm-status-label'), detail: make('span', 'dm-status-detail'), clock: make('span', 'dm-status-clock', '4s'), meta: make('span', '', 'Free dots') },
  };
  wbSlot.static.x1.append(wbSlot.static.svg1);
  wbSlot.static.loupe.append(wbSlot.static.svgLoupe);
  wbSlot.kinetic.x1.append(wbSlot.kinetic.svg1);
  wbSlot.kinetic.loupe.append(wbSlot.kinetic.svgLoupe);

  for (const fam of DOT_MATRIX_FAMILIES) {
    const s = wbSlot[fam.id];
    s.col.dataset.family = fam.id;
    const head = make('div', 'dm-wb-col-head');
    head.append(make('span', '', fam.label), s.meta);
    const pill = make('div', 'dm-status-pill');
    pill.append(s.x1, s.label, s.detail, s.clock);
    const loupeRow = make('div', 'dm-wb-loupe-row');
    const loupeBox = make('div', 'dm-wb-loupe');
    loupeBox.append(s.loupe);
    const note = make('p', 'dm-wb-note', fam.note);
    loupeRow.append(loupeBox, note);
    s.col.append(head, pill, loupeRow);
    wbCols.append(s.col);
  }

  const getFilteredGlyphs = (): DotMatrixGlyph[] => {
    const q = query.trim().toLowerCase();
    return DOT_MATRIX_GLYPHS.filter((g) => {
      if (scope === 'shipped' && !g.shipped) return false;
      if (scope === 'proposed' && g.shipped) return false;
      if (scope !== 'all' && scope !== 'shipped' && scope !== 'proposed' && g.category !== scope) return false;
      if (q) {
        const hay = `${g.name} ${g.id} ${g.category} ${g.sampleLabel} ${g.sampleDetail} ${g.desc} ${g.grid}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const syncControlStates = (): void => {
    doc.style.setProperty('--dm-1x', `${previewSizePx}px`);
    doc.style.setProperty('--dm-speed', String(speed));
    const effectivePause = paused || reducedMotion;
    for (const el of [wbSlot.current.x1, wbSlot.current.loupe, ...currentTargets]) {
      el.classList.toggle('is-paused', paused && !reducedMotion);
      el.classList.toggle('is-reduced', reducedMotion);
    }
    backplateBtn.setAttribute('aria-pressed', String(showBackplate));
    reducedBtn.setAttribute('aria-pressed', String(reducedMotion));
    wbAuto.setAttribute('aria-pressed', String(autoCycle));
    speedSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      const val = b.dataset.speed;
      const isSelected = paused ? val === '0' : Number(val) === speed;
      b.setAttribute('aria-selected', String(isSelected));
    });
    sizeSeg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      b.setAttribute('aria-selected', String(Number(b.dataset.size) === previewSizePx));
    });
    if (familyFocus === 'all') wbCols.removeAttribute('data-focus');
    else wbCols.dataset.focus = familyFocus;
    for (const fam of DOT_MATRIX_FAMILIES) {
      wbSlot[fam.id].col.hidden = familyFocus !== 'all' && familyFocus !== fam.id;
    }
    if (!effectivePause && active) startLoop();
    else {
      stopLoop();
      paintFrame(animTime);
    }
  };

  const renderRail = (): void => {
    const shippedCount = DOT_MATRIX_GLYPHS.filter((g) => g.shipped).length;
    const proposedCount = DOT_MATRIX_GLYPHS.length - shippedCount;
    const scopeItems: Array<{ id: ScopeFilter; title: string; sub: string; count: number }> = [
      { id: 'all', title: 'All glyphs', sub: 'Full catalog', count: DOT_MATRIX_GLYPHS.length },
      { id: 'shipped', title: 'Shipped live', sub: 'Active in &lt;dot-matrix&gt;', count: shippedCount },
      { id: 'proposed', title: 'Proposed uses', sub: 'New Clanker states', count: proposedCount },
    ];
    const catItems = DOT_MATRIX_CATEGORIES.map((c) => ({
      id: c.id as ScopeFilter,
      title: c.title,
      count: DOT_MATRIX_GLYPHS.filter((g) => g.category === c.id).length,
    }));
    const famItems: Array<{ id: FamilyFocus; title: string; sub: string }> = [
      { id: 'all', title: 'Compare all 3', sub: 'Side-by-side families' },
      { id: 'current', title: 'Current · Sparse', sub: '16×16 CSS keyframes' },
      { id: 'static', title: 'Static Matrix', sub: 'Discrete LED grid' },
      { id: 'kinetic', title: 'Kinetic Fluid', sub: 'Free-flying dots' },
    ];
    rail.innerHTML =
      '<h2>Scope</h2>' +
      scopeItems
        .map(
          (item) => `<button class="item" data-dm-scope="${item.id}" aria-current="${scope === item.id}">
            <div class="item-row"><b>${item.title}</b><span class="item-ct">${item.count}</span></div>
            <span>${item.sub}</span>
          </button>`,
        )
        .join('') +
      '<h2>Category</h2>' +
      catItems
        .map(
          (item) => `<button class="item" data-dm-scope="${item.id}" aria-current="${scope === item.id}">
            <div class="item-row"><b>${item.title}</b><span class="item-ct">${item.count}</span></div>
          </button>`,
        )
        .join('') +
      '<h2>Animation family</h2>' +
      famItems
        .map(
          (item) => `<button class="item" data-dm-family="${item.id}" aria-current="${familyFocus === item.id}">
            <b>${item.title}</b><span>${item.sub}</span>
          </button>`,
        )
        .join('');
  };

  const applySelectedGlyph = (id: string, animateMorph = true): void => {
    const glyph = DOT_MATRIX_BY_ID.get(id) ?? DOT_MATRIX_GLYPHS[0];
    selectedId = glyph.id;
    wbTitle.textContent = glyph.name;
    wbKey.textContent = glyph.id;
    wbGrid.textContent = glyph.grid;
    wbBadge.textContent = glyph.shipped ? 'Shipped live' : 'Proposed';
    wbBadge.className = `dm-badge ${glyph.shipped ? 'is-shipped' : 'is-new'}`;
    wbSlot.static.meta.textContent = `${glyph.grid} · ${glyph.fps} fps`;
    wbSlot.current.meta.textContent = glyph.shipped ? 'Live <dot-matrix>' : 'Sparse CSS draft';
    const clock = `${Math.max(2, (DOT_MATRIX_GLYPHS.indexOf(glyph) % 19) + 2)}s`;
    for (const fam of DOT_MATRIX_FAMILIES) {
      wbSlot[fam.id].label.textContent = glyph.sampleLabel;
      wbSlot[fam.id].detail.textContent = glyph.sampleDetail;
      wbSlot[fam.id].clock.textContent = clock;
    }
    const allowMorph = animateMorph && !reducedMotion && !paused;
    morphCurrentContainer(wbSlot.current.x1, glyph, allowMorph);
    morphCurrentContainer(wbSlot.current.loupe, glyph, allowMorph);
    if (allowMorph && lastKineticDots.length) {
      morphFromDots = lastKineticDots.slice();
      morphStartedAt = animTime;
    } else {
      morphFromDots = [];
    }
    cardEls.forEach((el, cardId) => el.classList.toggle('is-selected', cardId === selectedId));
    paintFrame(animTime);
  };

  const buildCard = (glyph: DotMatrixGlyph): HTMLElement => {
    const card = make('article', 'dm-card');
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Preview ${glyph.name} in live status line`);
    card.dataset.glyphId = glyph.id;
    if (glyph.id === selectedId) card.classList.add('is-selected');

    const head = make('div', 'dm-card-head');
    const titleWrap = make('div', 'dm-card-title-wrap');
    titleWrap.append(make('span', 'dm-card-name', glyph.name), make('span', 'dm-card-key', glyph.id));
    const badges = make('div', 'dm-card-badges');
    const badge = make('span', `dm-badge ${glyph.shipped ? 'is-shipped' : 'is-new'}`, glyph.shipped ? 'Live' : 'New');
    badges.append(badge, make('span', 'dm-grid-tag', glyph.grid));
    head.append(titleWrap, badges);

    const trio = make('div', 'dm-trio');
    if (familyFocus !== 'all') trio.dataset.focus = familyFocus;

    const visibleFamilies = familyFocus === 'all' ? DOT_MATRIX_FAMILIES : DOT_MATRIX_FAMILIES.filter((f) => f.id === familyFocus);
    for (const fam of visibleFamilies) {
      const cell = make('div', 'dm-cell');
      const zoomBox = make('span', `dm-box is-zoom${fam.id === 'current' ? ' dm-cur' : ''}`);
      const x1Wrap = make('span', 'dm-cell-1x');
      const x1Box = make('span', `dm-box${fam.id === 'current' ? ' dm-cur' : ''}`);
      if (fam.id === 'current') {
        zoomBox.innerHTML = currentSvgMarkup(glyph);
        x1Box.innerHTML = currentSvgMarkup(glyph);
        currentTargets.push(zoomBox, x1Box);
      } else {
        const zSvg = createGlyphSvg();
        const sSvg = createGlyphSvg();
        zoomBox.append(zSvg);
        x1Box.append(sSvg);
        renderTargets.push({ glyph, mode: fam.id, svgs: [zSvg, sSvg], host: card });
      }
      x1Wrap.append(x1Box);
      const foot = make('div', 'dm-cell-foot');
      foot.append(x1Wrap, make('span', '', fam.short));
      cell.append(zoomBox, foot);
      trio.append(cell);
    }

    const desc = make('p', 'dm-card-desc', glyph.desc);
    card.append(head, trio, desc);

    const activate = () => {
      autoCycle = false;
      wbAuto.setAttribute('aria-pressed', 'false');
      applySelectedGlyph(glyph.id, true);
    };
    card.addEventListener('click', activate);
    card.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
    return card;
  };

  const renderCatalog = (): void => {
    const filtered = getFilteredGlyphs();
    const variations = filtered.length * (familyFocus === 'all' ? 3 : 1);
    shownCount.textContent = `${filtered.length} / ${DOT_MATRIX_GLYPHS.length} glyphs · ${variations} animations`;
    renderTargets = [];
    currentTargets = [];
    cardObserver.disconnect();
    visibleCards = new Set();
    cardEls = new Map();
    sectionsHost.replaceChildren();
    emptyBox.hidden = filtered.length > 0;

    if (!filtered.length) {
      syncControlStates();
      return;
    }

    const categoriesToShow = DOT_MATRIX_CATEGORIES.filter((c) => filtered.some((g) => g.category === c.id));
    for (const cat of categoriesToShow) {
      const items = filtered.filter((g) => g.category === cat.id);
      const sec = make('div', 'dm-section');
      const head = make('div', 'dm-sec-head');
      head.append(make('h2', '', `${cat.title} (${items.length})`), make('span', '', cat.subtitle));
      const grid = make('div', 'dm-grid');
      if (familyFocus !== 'all') grid.dataset.focus = familyFocus;
      for (const glyph of items) {
        const card = buildCard(glyph);
        cardEls.set(glyph.id, card);
        cardObserver.observe(card);
        grid.append(card);
      }
      sec.append(head, grid);
      sectionsHost.append(sec);
    }

    syncControlStates();
    paintFrame(animTime, true);
  };

  const paintFrame = (t: number, paintAll = false): void => {
    const resting = reducedMotion;
    const sampleT = resting ? 0.65 : t;
    for (const target of renderTargets) {
      if (!paintAll && visibleCards.size > 0 && !visibleCards.has(target.host)) continue;
      for (const svg of target.svgs) {
        if (target.mode === 'static') renderStaticInto(svg, target.glyph, sampleT, showBackplate, resting ? 0 : undefined);
        else renderKineticInto(svg, target.glyph, sampleT);
      }
    }
    const selected = DOT_MATRIX_BY_ID.get(selectedId) ?? DOT_MATRIX_GLYPHS[0];
    renderStaticInto(wbSlot.static.svg1, selected, sampleT, showBackplate, resting ? 0 : undefined);
    renderStaticInto(wbSlot.static.svgLoupe, selected, sampleT, showBackplate, resting ? 0 : undefined);
    const morphProgress = morphFromDots.length && !resting ? clamp((t - morphStartedAt) / 0.34, 0, 1) : 1;
    const morphState = morphProgress < 1 ? { fromDots: morphFromDots, progress: morphProgress } : null;
    lastKineticDots = renderKineticInto(wbSlot.kinetic.svg1, selected, sampleT, morphState);
    renderKineticInto(wbSlot.kinetic.svgLoupe, selected, sampleT, morphState);
  };

  const stepSelected = (delta: number): void => {
    const list = getFilteredGlyphs();
    const pool = list.length ? list : DOT_MATRIX_GLYPHS;
    const idx = pool.findIndex((g) => g.id === selectedId);
    const next = pool[(idx + delta + pool.length) % pool.length];
    applySelectedGlyph(next.id, true);
  };

  const tick = (now: number): void => {
    raf = 0;
    if (!active || paused || reducedMotion) return;
    if (lastFrameMs) {
      const dt = Math.min(0.08, (now - lastFrameMs) / 1000);
      animTime += dt * speed;
    }
    lastFrameMs = now;
    if (autoCycle && now - lastCycleMs > 2400) {
      lastCycleMs = now;
      stepSelected(1);
    }
    paintFrame(animTime);
    raf = requestAnimationFrame(tick);
  };

  const startLoop = (): void => {
    if (raf || !active || paused || reducedMotion) return;
    lastFrameMs = performance.now();
    lastCycleMs = lastFrameMs;
    raf = requestAnimationFrame(tick);
  };

  const stopLoop = (): void => {
    if (!raf) return;
    cancelAnimationFrame(raf);
    raf = 0;
    lastFrameMs = 0;
  };

  // Wire controls
  rail.addEventListener('click', (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    const scopeBtn = target?.closest<HTMLElement>('[data-dm-scope]');
    if (scopeBtn?.dataset.dmScope) {
      scope = scopeBtn.dataset.dmScope as ScopeFilter;
      renderRail();
      renderCatalog();
      return;
    }
    const famBtn = target?.closest<HTMLElement>('[data-dm-family]');
    if (famBtn?.dataset.dmFamily) {
      familyFocus = famBtn.dataset.dmFamily as FamilyFocus;
      renderRail();
      renderCatalog();
    }
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    renderCatalog();
  });

  speedSeg.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target instanceof Element ? e.target : null)?.closest<HTMLButtonElement>('button[data-speed]');
    if (!btn?.dataset.speed) return;
    const val = Number(btn.dataset.speed);
    if (val === 0) {
      paused = true;
    } else {
      paused = false;
      speed = val;
    }
    syncControlStates();
  });

  sizeSeg.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target instanceof Element ? e.target : null)?.closest<HTMLButtonElement>('button[data-size]');
    if (!btn?.dataset.size) return;
    previewSizePx = Number(btn.dataset.size);
    syncControlStates();
  });

  backplateBtn.addEventListener('click', () => {
    showBackplate = !showBackplate;
    syncControlStates();
    paintFrame(animTime, true);
  });

  reducedBtn.addEventListener('click', () => {
    reducedMotion = !reducedMotion;
    syncControlStates();
  });

  wbPrev.addEventListener('click', () => {
    autoCycle = false;
    wbAuto.setAttribute('aria-pressed', 'false');
    stepSelected(-1);
  });

  wbNext.addEventListener('click', () => {
    autoCycle = false;
    wbAuto.setAttribute('aria-pressed', 'false');
    stepSelected(1);
  });

  wbAuto.addEventListener('click', () => {
    autoCycle = !autoCycle;
    lastCycleMs = performance.now();
    wbAuto.setAttribute('aria-pressed', String(autoCycle));
    if (autoCycle && paused) {
      paused = false;
      syncControlStates();
    }
  });

  // Initial mount
  renderRail();
  renderCatalog();
  applySelectedGlyph(selectedId, false);
  page.dataset.dotMatrixReady = '1';

  return {
    setActive(on: boolean) {
      active = on;
      if (on) {
        syncControlStates();
        paintFrame(animTime);
      } else {
        stopLoop();
      }
    },
    selectGlyph(id: string) {
      if (DOT_MATRIX_BY_ID.has(id)) applySelectedGlyph(id, true);
    },
  };
}
