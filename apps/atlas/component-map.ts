import { COMPONENT_GROUPS } from './component-specimens.js';
import { createAtlasSearchIndex, entriesFromGroups, type SearchEntry, type SearchResult } from './component-search.js';
import { mountIconCatalog } from './icon-catalog.js';
import { setupVariants, type ReviewCard, type Variant } from './component-variants.js';

type Point = { x: number; y: number };
type Card = Point & ReviewCard & { refresh?: () => void; detach?: () => void; loading?: boolean; seen: number };
export interface ComponentMapHandle {
  setActive(on: boolean): void;
  focusSearch(): void;
  themeChanged(): void;
}
const W = 450, H = 310, GAP = 14, COLUMNS = 2;
const clusterWidth = COLUMNS * W + (COLUMNS - 1) * GAP;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const el = document.createElement(tag); el.className = cls; el.textContent = text; return el;
};
const makeSvg = (cls: string, markup: string) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = markup;
  return svg;
};
const ICONS = {
  layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  expand: '<path d="M15 4h5v5"/><path d="M9 20H4v-5"/><path d="m20 4-6 6"/><path d="m4 20 6-6"/>',
  collapse: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m10 14-6 6"/><path d="m14 10 6-6"/>',
} as const;

// Keep the live specimen mounted beneath static drafts so comparison never reloads a
// webview. Only the live layer uses the renderer queue. Both leave with the card.
function showSpecimen(card: Card, theme: () => string, settled: () => void, isMoving: () => boolean): () => void {
  const live = showLayer(card, theme, isMoving, undefined, settled);
  let draft: ReturnType<typeof showLayer> | undefined;
  card.refresh = () => {
    const mock = card.variant?.file.endsWith('.html') ? card.variant : undefined;
    if (draft?.mock !== mock) {
      draft?.dispose();
      draft = mock ? showLayer(card, theme, isMoving, mock) : undefined;
    }
    const showDraft = !!draft && !card.comparing;
    draft?.show(showDraft);
    live.show(!showDraft);
    live.restyle();
  };
  card.refresh();
  return () => {
    card.refresh = undefined;
    draft?.dispose();
    live.dispose();
    delete card.slot.dataset.preview;
  };
}

// Crop the renderer in place to preserve inherited theme, container queries and portals.
function showLayer(card: Card, theme: () => string, isMoving: () => boolean, mock?: Variant, settled?: () => void) {
  const { specimen: spec } = card;
  const slot = make('div', 'map-layer');
  let state = 'loading';
  const show = (visible: boolean) => {
    slot.style.visibility = visible ? '' : 'hidden';
    if (visible) card.slot.dataset.preview = state;
  };
  const setState = (next: string) => {
    state = next;
    if (!slot.style.visibility) card.slot.dataset.preview = state;
  };
  const msg = make('span', 'map-message', 'Loading preview…');
  const crop = make('div', 'map-crop');
  crop.style.visibility = 'hidden';
  const frame = make('iframe');
  frame.title = spec.title; frame.tabIndex = -1;
  if (!spec.scrollable) frame.inert = true;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.width = (spec.width || 480) + 'px';
  frame.style.height = (spec.viewportHeight || 960) + 'px';
  let alive = true, timer = 0, target: HTMLElement | null = null, clicked = false;
  let observer: ResizeObserver | undefined, changes: MutationObserver | undefined, fitTimer = 0, done = false, applied = '';
  // CSS alternatives share one live preview. The override stays inside this card's iframe.
  let override: HTMLStyleElement | undefined;
  function restyle() {
    if (!target) return;
    const source = !card.comparing && card.variant?.file.endsWith('.css') ? card.variant.source : '';
    // Holding over an HTML draft only flips visibility, even for an entire family.
    if (applied && (override?.textContent ?? '') === source) return;
    if (source && !override) {
      override = target.ownerDocument.createElement('style');
      target.ownerDocument.head.append(override);
      target.dataset.atlasTarget = '';
    }
    if (override) override.textContent = source;
    fit();
  }
  const settle = () => { if (!done) { done = true; clearTimeout(deadline); settled?.(); } };
  // The live renderer animates (spinners, timers, glass), so every frame can mutate it. Refit at most every 150ms.
  const queueFit = () => { if (!fitTimer && alive) fitTimer = window.setTimeout(() => { fitTimer = 0; fit(); }, 150); };
  // Start the deadline before navigation. Two stalled frame loads must not block the whole queue.
  const deadline = window.setTimeout(() => {
    clearTimeout(timer);
    window.removeEventListener('message', onReadyMessage);
    frame.removeEventListener('load', resolve);
    msg.textContent = 'Preview unavailable for this state.';
    setState('unavailable');
    settle();
  }, 10000);
  const onReadyMessage = (event: MessageEvent) => {
    if (event.origin === location.origin && event.source === frame.contentWindow && event.data?.atlasSpecimenReady === spec.state) {
      clearTimeout(timer);
      timer = 0;
      resolve();
    }
  };
  let scrollParents: HTMLElement[] | null = null;
  function fit() {
    if (!alive || !target || !target.isConnected) return;
    if (spec.scrollable && mock) {
      const w = slot.clientWidth, h = slot.clientHeight;
      if (!w || !h) return;
      const key = ['scroll-mock', w, h].join();
      if (key === applied) return;
      applied = key;
      frame.style.width = w + 'px';
      frame.style.height = h + 'px';
      crop.style.width = w + 'px';
      crop.style.height = h + 'px';
      crop.style.left = '0px';
      crop.style.top = '0px';
      frame.style.transform = '';
      crop.style.visibility = ''; msg.hidden = true; setState('ready');
      settle();
      return;
    }
    // Scroll only within this webview; scrollIntoView would also move the owner's Atlas page.
    if (!scrollParents) {
      scrollParents = [];
      const win = frame.contentWindow;
      if (win) {
        for (let parent = target.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(win.getComputedStyle(parent).overflowY)) {
            scrollParents.push(parent);
          }
        }
      }
    }
    for (const parent of scrollParents) {
      if (parent.scrollHeight > parent.clientHeight) {
        const dy = target.getBoundingClientRect().top - parent.getBoundingClientRect().top;
        if (dy < 0 || dy + target.offsetHeight > parent.clientHeight) parent.scrollTop += dy;
      }
    }
    const r = target.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const focusEl = spec.contextFocus
      ? (mock ? frame.contentDocument?.querySelector<HTMLElement>('[data-focus-target]') : target)
      : null;
    if (focusEl) {
      const fr = focusEl.getBoundingClientRect();
      const cw = slot.clientWidth, ch = slot.clientHeight;
      if (!fr.width || !fr.height || !cw || !ch) return;
      const scale = Math.min(1, (cw - 24) / fr.width, (ch - 24) / fr.height);
      const tx = fr.x + fr.width / 2;
      const ty = fr.y + fr.height / 2;
      const key = ['focus', fr.x, fr.y, fr.width, fr.height, cw, ch, scale].map(n => Math.round(Number(n) * 2)).join();
      if (key === applied) return;
      applied = key;
      crop.style.width = cw + 'px';
      crop.style.height = ch + 'px';
      crop.style.left = '0px';
      crop.style.top = '0px';
      frame.style.transform = `translate(${(cw / 2 - tx * scale).toFixed(2)}px,${(ch / 2 - ty * scale).toFixed(2)}px) scale(${scale})`;
      crop.style.visibility = ''; msg.hidden = true; setState('ready');
      if (isMoving()) frame.contentWindow?.postMessage({ atlasMoving: true }, location.origin);
      settle();
      return;
    }
    const height = spec.scrollable ? Math.min(r.height, slot.clientHeight - 4) : Math.min(r.height, spec.height || 960);
    const scale = spec.scrollable
      ? Math.min(1, (slot.clientWidth - 6) / r.width)
      : Math.min(1, (slot.clientWidth - 12) / r.width, (slot.clientHeight - 12) / height);
    if (scale <= 0) return;
    const key = [r.width, height, r.x, r.y, scale, slot.clientWidth, slot.clientHeight].map(n => Math.round(n * 2)).join();
    if (key === applied) return; // writing unchanged geometry would still relayout the Atlas page
    applied = key;
    crop.style.width = r.width * scale + 'px';
    crop.style.height = height * scale + 'px';
    crop.style.left = (slot.clientWidth - r.width * scale) / 2 + 'px';
    crop.style.top = (slot.clientHeight - height * scale) / 2 + 'px';
    frame.style.transform = 'scale(' + scale + ') translate(' + (-r.x) + 'px,' + (-r.y) + 'px)';
    crop.style.visibility = ''; msg.hidden = true; setState('ready');
    if (isMoving()) frame.contentWindow?.postMessage({ atlasMoving: true }, location.origin);
    settle();
  }
  function resolve() {
    if (!alive) return;
    const doc = frame.contentDocument;
    if (mock && doc?.body?.hasAttribute('data-mock')) {
      doc.documentElement.dataset.theme = theme();
      target = doc.body;
      fit();
      observer = new ResizeObserver(queueFit); observer.observe(target); observer.observe(slot);
      return;
    }
    if (doc?.body?.dataset.atlasReady === spec.state) {
      if (spec.click && !clicked) {
        const control = doc.querySelector<HTMLElement>(spec.click);
        if (control) { clicked = true; control.click(); }
      }
      const el = Array.from(doc.querySelectorAll<HTMLElement>(spec.selector)).find(node => {
        const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !node.closest('[hidden]');
      });
      if (el && (!spec.click || clicked) && el.getBoundingClientRect().width && el.getBoundingClientRect().height) {
        window.removeEventListener('message', onReadyMessage);
        target = el;
        restyle();
        observer = new ResizeObserver(queueFit); observer.observe(el); observer.observe(slot);
        changes = new MutationObserver(queueFit);
        changes.observe(doc.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','open']});
        doc.addEventListener('scroll',queueFit,true);
        doc.fonts.ready.then(queueFit);
        return;
      }
    }
    timer = window.setTimeout(resolve, 20);
  }
  if (!mock) window.addEventListener('message', onReadyMessage);
  frame.addEventListener('load', resolve, { once: true });
  if (mock) {
    // Parent needs layout access for cropping, but the draft has no scripts or network.
    frame.setAttribute('sandbox','allow-same-origin');
    frame.dataset.mock = '';
    frame.srcdoc = `<!doctype html><html data-theme="${theme()}"><head>
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
      <style>html{color-scheme:dark;overflow:${spec.scrollable ? 'hidden auto' : 'hidden'};scrollbar-width:thin}html[data-theme=light]{color-scheme:light}
        *{box-sizing:border-box}body{margin:0;padding:${spec.scrollable ? '8px' : '12px'};display:flow-root;font:14px/1.45 system-ui;color:CanvasText}
        button,input{font:inherit;color:inherit}</style></head><body data-mock>${mock.source}</body></html>`;
  } else frame.src = '/real-ui/specimen.html?' + new URLSearchParams({ state: spec.state, theme: theme(), embed: '1' });
  crop.append(frame); slot.append(msg, crop); card.slot.append(slot);
  function dispose() {
    alive = false; clearTimeout(timer); clearTimeout(fitTimer);
    window.removeEventListener('message', onReadyMessage);
    frame.removeEventListener('load', resolve);
    settle(); observer?.disconnect(); changes?.disconnect();
    frame.contentDocument?.removeEventListener('scroll',queueFit,true);
    target = null; scrollParents = null; override = undefined;
    if (mock) frame.removeAttribute('srcdoc');
    else frame.src = 'about:blank';
    slot.remove();
  }
  return { mock, show, restyle, dispose };
}

export function createComponentMap(host: HTMLElement, theme: () => string): ComponentMapHandle {
  const tools = make('div', 'map-tools');
  const label = make('label', 'map-jump');
  const select = make('select', 'map-jump-select');
  select.setAttribute('aria-label', 'Jump to a call sign, component or icon group');
  label.append(makeSvg('map-jump-ico', ICONS.layers), select, makeSvg('map-jump-caret', ICONS.chevron));
  tools.append(label);
  const viewport = make('div','map-viewport'), grid = make('div','map-grid'), world = make('div','map-world');
  grid.setAttribute('aria-hidden','true');
  viewport.tabIndex = 0; viewport.setAttribute('role','region'); viewport.setAttribute('aria-label','Read-only component map');
  const help = make('div','map-caption','View only · Scroll or pinch to zoom, drag to pan (Shift + scroll pans sideways). Arrow keys move the map; Home resets.');
  help.id = 'mapHelp'; viewport.setAttribute('aria-describedby', help.id);
  viewport.append(grid, world); host.replaceChildren(tools,viewport,help);
  const cards: Card[] = [], targets = new Map<string, Point>();
  const cardById = new Map<string, HTMLElement>();
  const option = (parent: HTMLElement, id: string, title: string, point: Point) => {
    const o = make('option','',title); o.value = id; parent.append(o); targets.set(id, point);
  };
  let clusterX = 0;
  COMPONENT_GROUPS.forEach((g, index) => {
    const cluster = make('div','map-cluster'); cluster.dataset.cluster = g.id;
    cluster.style.left = clusterX + 'px'; cluster.style.width = clusterWidth + 'px';
    const title = make('div','map-cluster-label');
    title.append(make('h3','',g.title), make('span','map-cluster-count',String(g.items.length)));
    cluster.append(title); world.append(cluster);
    const group = make('optgroup'); group.label = g.title; select.append(group);
    option(group, 'cluster:' + g.id, String(index + 1).padStart(2,'0') + ' · ' + g.title, {x:clusterX,y:0});
    g.items.forEach((s, i) => {
      const x = (i % COLUMNS) * (W + GAP), y = 44 + Math.floor(i / COLUMNS) * (H + GAP);
      const article = make('article','map-card'); article.dataset.specimen = s.id;
      article.dataset.callSign = s.callSign;
      if (s.scrollable) article.dataset.scrollable = '';
      if (s.contextFocus) article.dataset.contextFocus = '';
      Object.assign(article.style,{left:x+'px', top:y+'px', width:W+'px', height:H+'px'});
      const slot = make('div','map-sample');
      const heading = make('h4');
      heading.append(make('span','map-call-sign',s.callSign), ' ', s.title);
      article.append(heading,make('p','',s.when),slot); cluster.append(article);
      const point = {x:clusterX+x,y};
      option(group,'specimen:'+s.id,s.callSign+' · '+s.title,point);
      targets.set('variants:'+s.id,point);
      cardById.set('specimen:'+s.id, article);
      cards.push({...point,slot,specimen:s,seen:0});
    });
    clusterX += clusterWidth + 64;
  });
  const iconHost = make('div','map-cluster');
  iconHost.dataset.cluster = 'icons'; iconHost.style.left = clusterX+'px'; iconHost.style.width = '900px';
  option(select,'cluster:icons','Icon inventory',{x:clusterX,y:0}); world.append(iconHost);
  let iconsStarted = false, active = true, jumpPending = false, immediateMount = true, moving = false, liteSent = false;
  let x = 20, y = 16, z = 1, raf = 0, lastGridStep = 0;
  let zGoal = 1, ax = 0, ay = 0, glide = 0, mountTimer = 0, loading = 0, tick = 0;
  const MAX_LOADING = 2, MAX_ALIVE = 24, MIN_LOAD_ZOOM = .3;
  // Drop per-frame backdrop blur only while the map moves. At rest every zoom level, including the
  // 50% phone jump scale, shows the real Liquid Glass.
  const isLite = () => moving;
  const syncLite = () => {
    const next = isLite();
    if (liteSent === next) return;
    liteSent = next;
    host.querySelectorAll('iframe').forEach(f => f.contentWindow?.postMessage({ atlasMoving: next }, location.origin));
  };
  const setMoving = (next: boolean) => { moving = next; syncLite(); };
  const pointers = new Map<number,Point>();
  const clampZoom = (n:number) => Math.max(.22,Math.min(2.5,n));
  const zoomAt = (next:number) => { x=ax-(ax-x)*next/z; y=ay-(ay-y)*next/z; z=next; draw(); };
  // Glide toward the goal around a fixed anchor, so a wheel notch eases in instead of jumping.
  const step = () => {
    glide = 0;
    if (Math.abs(zGoal - z) < z * .002) { zoomAt(zGoal); return; }
    zoomAt(z + (zGoal - z) * .28); glide = requestAnimationFrame(step);
  };
  const zoom = (next:number, px=viewport.clientWidth/2, py=viewport.clientHeight/2, smooth=true) => {
    zGoal = clampZoom(next); ax = px; ay = py;
    if (!smooth || matchMedia('(prefers-reduced-motion: reduce)').matches) { cancelAnimationFrame(glide); glide = 0; zoomAt(zGoal); }
    else if (!glide) glide = requestAnimationFrame(step);
  };
  const home = () => { cancelAnimationFrame(glide); glide=0; z=zGoal=Math.min(1,Math.max(.5,(viewport.clientWidth-32)/W)); x=16; y=16; select.value='cluster:'+COMPONENT_GROUPS[0].id; draw(); };

  const zoomGroup = make('div', 'map-zoom-group');
  zoomGroup.setAttribute('role', 'group');
  zoomGroup.setAttribute('aria-label', 'Zoom controls');
  const zoomOutBtn = make('button', 'map-zoom-step');
  zoomOutBtn.type = 'button';
  zoomOutBtn.title = 'Zoom out (−)';
  zoomOutBtn.setAttribute('aria-label', 'Zoom out');
  zoomOutBtn.append(makeSvg('map-ico', ICONS.minus));
  zoomOutBtn.addEventListener('click', () => zoom(zGoal / 1.25));

  const pct = make('button', 'map-zoom-readout', '100%');
  pct.type = 'button';
  pct.dataset.zoom = '';
  pct.title = 'Reset view (Home)';
  pct.setAttribute('aria-label', 'Reset view');
  pct.addEventListener('click', home);

  const zoomInBtn = make('button', 'map-zoom-step');
  zoomInBtn.type = 'button';
  zoomInBtn.title = 'Zoom in (+)';
  zoomInBtn.setAttribute('aria-label', 'Zoom in');
  zoomInBtn.append(makeSvg('map-ico', ICONS.plus));
  zoomInBtn.addEventListener('click', () => zoom(zGoal * 1.25));

  zoomGroup.append(zoomOutBtn, pct, zoomInBtn);
  tools.append(zoomGroup);

  const actions = make('div', 'map-tools-actions');
  let expanded = false;
  const expandBtn = make('button', 'map-icon-btn map-expand-btn');
  expandBtn.type = 'button';
  const expandIcon = makeSvg('map-ico', ICONS.expand);
  expandBtn.append(expandIcon);
  const syncExpand = () => {
    host.classList.toggle('is-expanded', expanded);
    document.documentElement.classList.toggle('atlas-map-expanded', expanded);
    expandBtn.setAttribute('aria-pressed', String(expanded));
    expandBtn.setAttribute('aria-label', expanded ? 'Collapse component map' : 'Expand component map');
    expandBtn.title = expanded ? 'Collapse view (Esc)' : 'Expand view';
    expandIcon.innerHTML = expanded ? ICONS.collapse : ICONS.expand;
    draw();
  };
  const setExpanded = (next: boolean) => {
    if (expanded === next) return;
    expanded = next;
    syncExpand();
  };
  expandBtn.addEventListener('click', () => setExpanded(!expanded));
  syncExpand();
  actions.append(expandBtn);
  tools.append(actions);
  function update() {
    raf=0;
    const width=viewport.clientWidth,height=viewport.clientHeight;
    world.style.transform='translate3d('+x+'px,'+y+'px,0) scale('+z+')'; pct.textContent=Math.round(z*100)+'%';
    // Translate a composited dot layer modulo the grid step so panning never repaints the viewport background.
    const step=20*z;
    if(Math.abs(step-lastGridStep)>0.01) { lastGridStep=step; grid.style.backgroundSize=step+'px '+step+'px'; }
    const gx=((x%step)+step)%step, gy=((y%step)+step)%step;
    grid.style.transform='translate3d('+gx+'px,'+gy+'px,0)';
    // Wait until panning/zooming settles so mounting iframes never causes mid-drag frame drops.
    clearTimeout(mountTimer);
    if(immediateMount) { immediateMount=false; setMoving(false); mount(); }
    else { setMoving(true); mountTimer = window.setTimeout(()=>{ setMoving(false); mount(); }, 160); }
    if(!iconsStarted && active && clusterX*z+x<width+100 && (clusterX+900)*z+x>-100) {
      iconsStarted=true;
      Promise.resolve(mountIconCatalog(iconHost)).then(()=>{
        const entries=iconHost.shadowRoot?.querySelectorAll('section');
        if(!entries?.length) return;
        const group=make('optgroup');group.label='Icon families';select.append(group);
        const top=iconHost.getBoundingClientRect().top;
        entries.forEach((section,i)=>{
          const name=section.querySelector('ul')?.getAttribute('aria-label');
          if(name) option(group,'icons:'+i,name,{x:clusterX,y:(section.getBoundingClientRect().top-top)/z});
        });
      }).catch(()=>{iconHost.textContent='Icon inventory unavailable.';});
    }
  }
  function draw() { if(!raf) raf=requestAnimationFrame(update); }
  // Keep visible frames stable. At overview scales even the visible cards can exceed the
  // budget, so reserve a slot before mounting and never evict a frame just to prefetch.
  function mount() {
    clearTimeout(mountTimer);
    mountTimer = 0;
    const width=viewport.clientWidth,height=viewport.clientHeight;
    if(!active || !width || !height) return;
    const mx=width*.5, my=height*.5;
    const near=(c:Card)=>c.x*z+x<width+mx && (c.x+W)*z+x>-mx && c.y*z+y<height+my && (c.y+H)*z+y>-my;
    const onScreen=(c:Card)=>c.x*z+x<width && (c.x+W)*z+x>0 && c.y*z+y<height && (c.y+H)*z+y>0;
    const distance=(c:Card)=>Math.hypot((c.x+W/2)*z+x-width/2,(c.y+H/2)*z+y-height/2);
    tick++;
    for(const c of cards) {
      const visible = onScreen(c);
      if (visible) c.seen=tick;
      const article = c.slot.parentElement!;
      if (article.inert !== !visible) article.inert = !visible;
    }
    // A jump can cross the entire catalog. Retire distant webviews only on explicit
    // jumps, and let the requested preview finish before loading its neighbours.
    if(jumpPending) {
      jumpPending=false;
      for(const c of cards) if(c.detach && !near(c)) { c.detach(); c.detach=undefined; }
    }
    const selectedId = select.value.split(':')[1];
    const picked=cards.find(c=>selectedId===c.specimen.id && onScreen(c));
    if(picked?.loading) return;
    const candidates=picked && !picked.detach ? [picked] : cards;
    const queue=candidates.filter(c=>!c.detach && z>=MIN_LOAD_ZOOM && near(c)).sort((a,b)=>
      Number(onScreen(b))-Number(onScreen(a)) || distance(a)-distance(b));
    const mounted=cards.filter(c=>c.detach);
    const spare=mounted.filter(c=>!onScreen(c)).sort((a,b)=>a.seen-b.seen || distance(b)-distance(a));
    let free=MAX_ALIVE-mounted.length;
    for(const c of queue) {
      if(loading>=MAX_LOADING) break;
      if(!free) {
        if(!onScreen(c)) break;
        const victim=spare.shift();
        if(!victim) break;
        victim.detach!(); victim.detach=undefined;
      } else free--;
      loading++; c.loading=true; c.seen=onScreen(c) ? tick : 0;
      c.detach=showSpecimen(c,theme,()=>{
        if(c.loading){ c.loading=false; loading--; }
        if(!mountTimer) mountTimer=window.setTimeout(mount, picked && c===picked ? 120 : 0);
      },isLite);
    }
  }
  void setupVariants(cards, actions, select, card => card.refresh?.(), tools);
  let hitTimer = 0;
  let lastHitCard: HTMLElement | null = null;
  function pulseCard(id: string) {
    if (lastHitCard) { lastHitCard.classList.remove('is-search-hit'); lastHitCard = null; }
    clearTimeout(hitTimer);
    const el = cardById.get(id);
    if (!el) return;
    void el.offsetWidth;
    el.classList.add('is-search-hit');
    lastHitCard = el;
    hitTimer = window.setTimeout(() => { el.classList.remove('is-search-hit'); if (lastHitCard === el) lastHitCard = null; }, 1900);
  }
  function jump(id:string, highlight = false) {
    const p=targets.get(id); if(!p) return;
    if (select.querySelector(`option[value="${CSS.escape(id)}"]`)) select.value = id;
    jumpPending=true; immediateMount=true;
    cancelAnimationFrame(glide); glide=0; z=zGoal=Math.min(1,Math.max(.5,(viewport.clientWidth-32)/W));
    const isCard = id.startsWith('specimen:');
    const vw = viewport.clientWidth, vh = viewport.clientHeight;
    x = isCard && vw > W * z + 40 ? Math.round((vw - W * z) / 2 - p.x * z) : 16 - p.x * z;
    y = isCard && vh > H * z + 40 ? Math.round((vh - H * z) / 2 - p.y * z) : 16 - p.y * z;
    draw();
    if (highlight) pulseCard(id);
  }
  select.addEventListener('change',()=>jump(select.value));

  // Ranked semantic search in the top-right of the component map header.
  const searchIndex = createAtlasSearchIndex(entriesFromGroups(COMPONENT_GROUPS));
  let iconEntriesLoaded = false;
  const loadIconEntries = () => {
    if (iconEntriesLoaded) return;
    iconEntriesLoaded = true;
    fetch('/atlas/icon-catalog.json').then(r => r.ok ? r.json() : null).then((data: { entries?: Array<{ callSign: string; name: string; group: string }> } | null) => {
      if (!data?.entries?.length) return;
      const iconItems: SearchEntry[] = data.entries.map(e => ({
        targetId: 'cluster:icons',
        kind: 'icon',
        callSign: e.callSign,
        id: 'icon-' + e.callSign.toLowerCase().replace(/\s+/g, '-'),
        title: e.name,
        group: 'Icon · ' + e.group,
        when: `Icon in ${e.group} (${e.callSign}).`,
        tags: ['icon', 'glyph', 'svg', e.group.toLowerCase(), e.name.toLowerCase()],
      }));
      searchIndex.addEntries(iconItems);
      if (searchInput.value.trim()) renderResults();
    }).catch(() => {});
  };

  const searchWrap = make('div', 'map-search');
  const searchIcon = makeSvg('map-search-ico', ICONS.search);
  const searchInput = make('input', 'map-search-input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search components, tags, call signs…';
  searchInput.setAttribute('aria-label', 'Search component map');
  searchInput.setAttribute('role', 'combobox');
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-expanded', 'false');
  searchInput.setAttribute('aria-controls', 'mapSearchList');
  searchInput.autocomplete = 'off';
  searchInput.spellcheck = false;
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  const kbdHint = make('kbd', 'map-search-kbd', isMac ? '⌘F' : 'Ctrl F');
  kbdHint.setAttribute('aria-hidden', 'true');
  const clearBtn = make('button', 'map-search-clear', '×');
  clearBtn.type = 'button';
  clearBtn.title = 'Clear search';
  clearBtn.setAttribute('aria-label', 'Clear search');
  clearBtn.hidden = true;
  const menu = make('div', 'map-search-menu');
  menu.hidden = true;
  const list = make('div', 'map-search-list');
  list.id = 'mapSearchList';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Matching components');
  const foot = make('div', 'map-search-foot');
  menu.append(list, foot);
  searchWrap.append(searchIcon, searchInput, kbdHint, clearBtn, menu);
  tools.append(searchWrap);

  let currentResults: SearchResult[] = [];
  let activeIdx = 0;

  const setMenuOpen = (open: boolean) => {
    menu.hidden = !open;
    searchInput.setAttribute('aria-expanded', String(open));
    if (!open) searchInput.removeAttribute('aria-activedescendant');
  };

  const syncActiveOption = () => {
    const items = list.querySelectorAll<HTMLElement>('.map-search-opt');
    items.forEach((node, idx) => {
      const selected = idx === activeIdx;
      node.setAttribute('aria-selected', String(selected));
      if (selected) {
        searchInput.setAttribute('aria-activedescendant', node.id);
        node.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const pickResult = (res: SearchResult | undefined) => {
    if (!res) return;
    jump(res.entry.targetId, true);
    setMenuOpen(false);
  };

  const renderResults = () => {
    const q = searchInput.value.trim();
    clearBtn.hidden = !q;
    kbdHint.hidden = Boolean(q);
    if (!q) {
      currentResults = [];
      activeIdx = 0;
      list.replaceChildren();
      setMenuOpen(false);
      return;
    }
    const { results, totalMatched, elapsedMs } = searchIndex.search(q, 8);
    currentResults = results;
    activeIdx = 0;
    list.replaceChildren();
    if (!results.length) {
      const empty = make('div', 'map-search-empty');
      empty.append(
        make('strong', '', 'No matching components'),
        make('span', '', 'Try a call sign (Foxtrot 1, Mike 7), visual element (audio pill, viewcube), or behavior (without interrupting).'),
      );
      list.append(empty);
      foot.textContent = `0 matches · ${elapsedMs < 1 ? '<1' : Math.round(elapsedMs)} ms`;
      setMenuOpen(true);
      return;
    }
    results.forEach((res, idx) => {
      const btn = make('button', 'map-search-opt');
      btn.type = 'button';
      btn.id = 'map-search-opt-' + idx;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(idx === 0));
      const topRow = make('div', 'map-search-top');
      if (res.entry.callSign) topRow.append(make('span', 'map-search-cs', res.entry.callSign));
      topRow.append(make('span', 'map-search-title', res.entry.title));
      topRow.append(make('span', 'map-search-group', res.entry.group));
      const desc = make('div', 'map-search-when', res.entry.when);
      btn.append(topRow, desc);
      if (res.matchedTags.length) {
        const tagLine = make('div', 'map-search-tags');
        for (const t of res.matchedTags) tagLine.append(make('span', 'map-search-tag', t));
        btn.append(tagLine);
      }
      btn.addEventListener('pointerenter', () => { activeIdx = idx; syncActiveOption(); });
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => pickResult(res));
      list.append(btn);
    });
    const shownNote = totalMatched > results.length ? `${results.length} of ${totalMatched} best matches` : `${results.length} ${results.length === 1 ? 'match' : 'matches'}`;
    foot.textContent = `${shownNote} · ${elapsedMs < 1 ? '<1' : Math.round(elapsedMs)} ms · ↑↓ ↵ jump`;
    setMenuOpen(true);
    syncActiveOption();
  };

  searchInput.addEventListener('focus', () => {
    loadIconEntries();
    if (searchInput.value.trim()) renderResults();
  });
  searchInput.addEventListener('input', renderResults);
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && currentResults.length) {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % currentResults.length;
      syncActiveOption();
    } else if (e.key === 'ArrowUp' && currentResults.length) {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + currentResults.length) % currentResults.length;
      syncActiveOption();
    } else if (e.key === 'Enter') {
      if (currentResults.length) {
        e.preventDefault();
        pickResult(currentResults[activeIdx] || currentResults[0]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!menu.hidden) setMenuOpen(false);
      else if (searchInput.value) { searchInput.value = ''; renderResults(); }
      else viewport.focus({ preventScroll: true });
    }
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    renderResults();
    searchInput.focus();
  });
  document.addEventListener('pointerdown', e => {
    if (!menu.hidden && !searchWrap.contains(e.target as Node)) setMenuOpen(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !expanded) return;
    if (host.querySelector('dialog[open]')) return;
    if (document.activeElement === searchInput || !menu.hidden) return;
    e.preventDefault();
    setExpanded(false);
    expandBtn.focus({ preventScroll: true });
  });
  const focusSearch = () => {
    loadIconEntries();
    searchInput.focus({ preventScroll: true });
    searchInput.select();
    if (searchInput.value.trim()) renderResults();
  };
  // Whiteboard wheel: scrolling zooms around the cursor. A pinch (ctrl+wheel) follows the fingers 1:1; Shift+wheel and
  // sideways trackpad swipes pan.
  viewport.addEventListener('wheel',e=>{
    e.preventDefault(); const r=viewport.getBoundingClientRect();
    const f=e.deltaMode===1?33:e.deltaMode===2?viewport.clientHeight:1;
    const px=e.clientX-r.left, py=e.clientY-r.top;
    if(e.ctrlKey||e.metaKey) zoom(z*Math.exp(-e.deltaY*f*.01),px,py,false);
    else if(e.shiftKey) { x-=(e.deltaX||e.deltaY)*f; draw(); }
    else if(Math.abs(e.deltaX)>Math.abs(e.deltaY)) { x-=e.deltaX*f; y-=e.deltaY*f; draw(); }
    else zoom(zGoal*Math.exp(-e.deltaY*f*.0015),px,py);
  },{passive:false});
  viewport.addEventListener('pointerdown',e=>{
    if(e.button!==0 || (e.target as Element).closest('.variant-bar')) return; viewport.focus({preventScroll:true});
    viewport.setPointerCapture(e.pointerId); pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  });
  viewport.addEventListener('pointermove',e=>{
    const old=pointers.get(e.pointerId); if(!old) return;
    const next={x:e.clientX,y:e.clientY};
    if(pointers.size===2) {
      const other=[...pointers.entries()].find(([id])=>id!==e.pointerId)![1], r=viewport.getBoundingClientRect();
      const from=Math.hypot(old.x-other.x,old.y-other.y), to=Math.hypot(next.x-other.x,next.y-other.y);
      if(from>2 && to>2) {
        zoom(z*to/from,(old.x+other.x)/2-r.left,(old.y+other.y)/2-r.top,false);
        x+=(next.x-old.x)/2;y+=(next.y-old.y)/2;
      }
    } else {x+=next.x-old.x;y+=next.y-old.y;}
    pointers.set(e.pointerId,next);draw();
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'] as const) viewport.addEventListener(name,e=>pointers.delete(e.pointerId));
  viewport.addEventListener('keydown',e=>{
    const pan:Record<string,[number,number]>={ArrowLeft:[96,0],ArrowRight:[-96,0],ArrowUp:[0,96],ArrowDown:[0,-96]};
    if(pan[e.key]) {x+=pan[e.key][0];y+=pan[e.key][1];draw();}
    else if(e.key==='+'||e.key==='=') zoom(zGoal*1.25);
    else if(e.key==='-') zoom(zGoal/1.25);
    else if(e.key==='Home') home(); else return;
    e.preventDefault(); e.stopPropagation();
  });
  new ResizeObserver(draw).observe(viewport);
  home();
  return {
    setActive(on:boolean){
      active=on;
      if (!on && expanded) setExpanded(false);
      draw();
    },
    focusSearch,
    themeChanged(){
      host.querySelectorAll('iframe').forEach(f=>{
        if (f.hasAttribute('data-mock') && f.contentDocument) f.contentDocument.documentElement.dataset.theme = theme();
        else f.contentWindow?.postMessage({deckTheme:theme()},location.origin);
      });
    },
  };
}
