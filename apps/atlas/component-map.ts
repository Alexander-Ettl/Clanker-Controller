import { COMPONENT_GROUPS, type ComponentSpecimen as Specimen } from './component-specimens.js';
import { mountIconCatalog } from './icon-catalog.js';

type Point = { x: number; y: number };
type Card = Point & { specimen: Specimen; slot: HTMLElement; detach?: () => void; loading?: boolean; seen: number };
const W = 450, H = 310, GAP = 14, COLUMNS = 2;
const clusterWidth = COLUMNS * W + (COLUMNS - 1) * GAP;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const el = document.createElement(tag); el.className = cls; el.textContent = text; return el;
};

// Crop the live renderer in place. Moving the element to an Atlas DOM would change inherited
// theme, container queries, portals and ancestor-dependent styles.
function showSpecimen(slot: HTMLElement, spec: Specimen, theme: () => string, settled: () => void, isMoving: () => boolean): () => void {
  const msg = make('span', 'map-message', 'Loading native preview…');
  const crop = make('div', 'map-crop');
  crop.style.visibility = 'hidden';
  const frame = make('iframe');
  frame.title = spec.title; frame.tabIndex = -1; frame.inert = true;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.width = (spec.width || 480) + 'px';
  frame.style.height = (spec.viewportHeight || 960) + 'px';
  let alive = true, timer = 0, target: HTMLElement | null = null, clicked = false;
  let observer: ResizeObserver | undefined, changes: MutationObserver | undefined, fitTimer = 0, done = false, applied = '';
  const settle = () => { if (!done) { done = true; clearTimeout(deadline); settled(); } };
  // The live renderer animates (spinners, timers, glass), so every frame can mutate it. Refit at most every 150ms.
  const queueFit = () => { if (!fitTimer && alive) fitTimer = window.setTimeout(() => { fitTimer = 0; fit(); }, 150); };
  // Start the deadline before navigation. Two stalled frame loads must not block the whole queue.
  const deadline = window.setTimeout(() => {
    clearTimeout(timer);
    window.removeEventListener('message', onReadyMessage);
    frame.removeEventListener('load', resolve);
    msg.textContent = 'Native preview unavailable for this state.';
    slot.dataset.preview = 'unavailable';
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
    const height = Math.min(r.height, spec.height || 960);
    const scale = Math.min(1, (slot.clientWidth - 12) / r.width, (slot.clientHeight - 12) / height);
    if (scale <= 0) return;
    const key = [r.width, height, r.x, r.y, scale, slot.clientWidth, slot.clientHeight].map(n => Math.round(n * 2)).join();
    if (key === applied) return; // writing unchanged geometry would still relayout the Atlas page
    applied = key;
    crop.style.width = r.width * scale + 'px';
    crop.style.height = height * scale + 'px';
    crop.style.left = (slot.clientWidth - r.width * scale) / 2 + 'px';
    crop.style.top = (slot.clientHeight - height * scale) / 2 + 'px';
    frame.style.transform = 'scale(' + scale + ') translate(' + (-r.x) + 'px,' + (-r.y) + 'px)';
    crop.style.visibility = 'visible'; msg.hidden = true; slot.dataset.preview = 'ready';
    if (isMoving()) frame.contentWindow?.postMessage({ atlasMoving: true }, location.origin);
    settle();
  }
  function resolve() {
    if (!alive) return;
    const doc = frame.contentDocument;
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
        target = el; fit();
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
  window.addEventListener('message', onReadyMessage);
  frame.addEventListener('load', resolve, { once: true });
  frame.src = '/real-ui/specimen.html?' + new URLSearchParams({ state: spec.state, theme: theme(), embed: '1' });
  crop.append(frame); slot.replaceChildren(msg, crop); slot.dataset.preview = 'loading';
  return () => { alive = false; clearTimeout(timer); clearTimeout(fitTimer); window.removeEventListener('message', onReadyMessage); settle(); observer?.disconnect(); changes?.disconnect();
    frame.contentDocument?.removeEventListener('scroll',queueFit,true); slot.replaceChildren(); delete slot.dataset.preview; };
}

export function createComponentMap(host: HTMLElement, theme: () => string) {
  const tools = make('div', 'map-tools'), label = make('label'), select = make('select');
  select.setAttribute('aria-label','Jump to a call sign, component or icon group');
  label.append(select); tools.append(label);
  const viewport = make('div','map-viewport'), grid = make('div','map-grid'), world = make('div','map-world');
  grid.setAttribute('aria-hidden','true');
  viewport.tabIndex = 0; viewport.setAttribute('role','region'); viewport.setAttribute('aria-label','Read-only component map');
  const help = make('div','map-caption','View only · Scroll or pinch to zoom, drag to pan (Shift + scroll pans sideways). Arrow keys move the map; Home resets.');
  help.id = 'mapHelp'; viewport.setAttribute('aria-describedby', help.id);
  viewport.append(grid, world); host.replaceChildren(tools,viewport,help);
  const cards: Card[] = [], targets = new Map<string, Point>();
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
      Object.assign(article.style,{left:x+'px', top:y+'px', width:W+'px', height:H+'px'});
      const slot = make('div','map-sample');
      const heading = make('h4');
      heading.append(make('span','map-call-sign',s.callSign), ' ', s.title);
      article.append(heading,make('p','',s.when),slot); cluster.append(article);
      const point = {x:clusterX+x,y};
      option(group,'specimen:'+s.id,s.callSign+' · '+s.title,point);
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
  const button = (text: string, name: string, cb: () => void) => {
    const b = make('button','',text); b.type='button'; b.title=name; b.setAttribute('aria-label',name);
    b.addEventListener('click',cb); tools.append(b); return b;
  };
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
  const home = () => { cancelAnimationFrame(glide); glide=0; z=zGoal=Math.min(1,Math.max(.5,(viewport.clientWidth-32)/W)); x=16; y=16; select.selectedIndex=0; draw(); };
  button('−','Zoom out',()=>zoom(zGoal/1.25));
  const pct=button('100%','Reset view',home); pct.dataset.zoom='';
  button('+','Zoom in',()=>zoom(zGoal*1.25));
  if(document.fullscreenEnabled) button('Expand','Toggle full screen',()=>{
    const promise = document.fullscreenElement ? document.exitFullscreen() : host.requestFullscreen();
    promise.catch(()=>viewport.focus());
  });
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
    mountTimer = 0;
    const width=viewport.clientWidth,height=viewport.clientHeight;
    if(!active || !width || !height) return;
    const mx=width*.5, my=height*.5;
    const near=(c:Card)=>c.x*z+x<width+mx && (c.x+W)*z+x>-mx && c.y*z+y<height+my && (c.y+H)*z+y>-my;
    const onScreen=(c:Card)=>c.x*z+x<width && (c.x+W)*z+x>0 && c.y*z+y<height && (c.y+H)*z+y>0;
    const distance=(c:Card)=>Math.hypot((c.x+W/2)*z+x-width/2,(c.y+H/2)*z+y-height/2);
    tick++;
    for(const c of cards) if(onScreen(c)) c.seen=tick;
    // A jump can cross the entire catalog. Retire distant webviews only on explicit
    // jumps, and let the requested preview finish before loading its neighbours.
    if(jumpPending) {
      jumpPending=false;
      for(const c of cards) if(c.detach && !near(c)) { c.detach(); c.detach=undefined; }
    }
    const picked=cards.find(c=>select.value==='specimen:'+c.specimen.id && onScreen(c));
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
      c.detach=showSpecimen(c.slot,c.specimen,theme,()=>{
        if(c.loading){ c.loading=false; loading--; }
        if(!mountTimer) mountTimer=window.setTimeout(mount, picked && c===picked ? 120 : 0);
      },isLite);
    }
  }
  function jump(id:string) {
    const p=targets.get(id); if(!p) return;
    jumpPending=true; immediateMount=true;
    cancelAnimationFrame(glide); glide=0; z=zGoal=Math.min(1,Math.max(.5,(viewport.clientWidth-32)/W)); x=16-p.x*z; y=16-p.y*z; draw();
  }
  select.addEventListener('change',()=>jump(select.value));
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
    if(e.button!==0) return; viewport.focus({preventScroll:true});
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
  return {setActive(on:boolean){active=on;draw();},themeChanged(){
    host.querySelectorAll('iframe').forEach(f=>f.contentWindow?.postMessage({deckTheme:theme()},location.origin));
  }};
}
