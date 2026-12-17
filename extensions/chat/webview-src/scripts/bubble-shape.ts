// Your messages wear the same shape as the rail's chat tiles (launcher.js): superellipse (n = 5) corners, so the
// curvature flows into the straight edges, and the little tail under the right corner. The tiles are one fixed size
// and use a bounding-box clip path; a message is any size, so its outline is drawn in pixels for the size it has and
// redrawn when that changes.
//
// The whole thing, fill and rim, is ONE image behind the message group (bubble + its time/copy/revert dock), not a
// clip path plus a masked layer: one raster means one antialiasing pass and a rim of exactly the same width all the
// way round. While the pointer is on the message, the dock's pill is added to the shape as part of the same contour,
// so bubble and dock share one outline instead of two touching ones.
(() => {
  const N = 5;
  const STEPS = 16; // points per corner
  const RADIUS = 20; // the tile's corner, for a 40px square
  // How far the tail hangs below the body; .msg-user reserves the room as padding (keep the two equal). The tile's tail
  // is 6px; the same tail is drawn a little larger so it reads at message size.
  const TAIL = 10;
  // The charcoal of the composer and the model menu, and its rim: fallbacks only, the live colours come from the
  // stylesheet's --charcoal / --charcoal-rim (they change with the IDE's light or dark theme, see themeColors).
  const FILL = 'rgb(26,28,34)';
  const RIM = '#2b2d32';
  interface BubbleBox {
    x: number;
    y: number;
    w: number;
    h: number;
  }

  interface BubbleThemeColors {
    fill?: string;
    rim?: string;
    sheen?: number;
  }

  interface BubbleSurface {
    group: HTMLElement;
    card?: string;
    bubble?: string;
    dock?: string;
  }

  const themeColors = (el: Element): Required<BubbleThemeColors> => {
    const style = getComputedStyle(el);
    return { fill: style.getPropertyValue('--user-bubble').trim() || FILL,
      rim: style.getPropertyValue('--user-bubble-rim').trim() || style.getPropertyValue('--charcoal-rim').trim() || RIM,
      sheen: parseFloat(style.getPropertyValue('--user-bubble-sheen')) || 0.045 };
  };

  /** The outline of a bubble of w x h, tail included, as an SVG path in pixels. The tail is TAIL tall unless given (the rail's tiles use 6). */
  function bubblePath(w: number, h: number, tail = TAIL): string {
    const K = tail / 6;
    const body = h - tail;
    const r = Math.min(RADIUS, w / 2, body / 2);
    const xv = w - 9 * K; // the tail's straight edge, and its left foot 8.6 * K further in: as the tile's 31 and 22.4 of 40
    const xl = xv - 8.6 * K;
    // The bottom edge's height at x: level, or lifted through the corner.
    const bottom = (x) => {
      const dx = x - (w - r);
      return dx <= 0 ? body : body - r + r * (1 - (dx / r) ** N) ** (1 / N);
    };
    const corner = (cx, cy, from) => Array.from({ length: STEPS + 1 }, (_, k) => {
      const t = from + (Math.PI / 2) * (k / STEPS);
      const c = Math.cos(t);
      const s = Math.sin(t);
      return [cx + r * Math.sign(c) * Math.abs(c) ** (2 / N), cy + r * Math.sign(s) * Math.abs(s) ** (2 / N)];
    });
    // Clockwise from the top edge: top right, bottom right, bottom left, top left.
    const points = [
      ...corner(w - r, r, 1.5 * Math.PI),
      ...corner(w - r, body - r, 0),
      ...corner(r, body - r, 0.5 * Math.PI),
      ...corner(r, r, Math.PI),
    ];
    const f = (x, y) => `${x.toFixed(2)} ${y.toFixed(2)}`;
    let d = '';
    let tailDone = false;
    for (const [x, y] of points) {
      // The tail replaces the stretch of the bottom edge between its two feet.
      if (y > body - r && x < xv && x > xl) {
        if (!tailDone) d += `L${f(xv, bottom(xv))}L${f(xv, body + 4.6 * K)}Q${f(xv, body + 6.4 * K)} ${f(xv - 1.4 * K, body + 5.3 * K)}L${f(xl, bottom(xl))}`;
        tailDone = true;
        continue;
      }
      d += `${d ? 'L' : 'M'}${f(x, y)}`;
    }
    return `${d}Z`;
  }

  /** A rounded rectangle with a radius per corner (top left, top right, bottom right, bottom left) as an SVG path. */
  const roundedRect = (x, y, w, h, [tl, tr, br, bl]) => `M${x + tl} ${y}H${x + w - tr}${tr ? `A${tr} ${tr} 0 0 1 ${x + w} ${y + tr}` : ''}V${y + h - br}${br ? `A${br} ${br} 0 0 1 ${x + w - br} ${y + h}` : ''}H${x + bl}${bl ? `A${bl} ${bl} 0 0 1 ${x} ${y + h - bl}` : ''}V${y + tl}${tl ? `A${tl} ${tl} 0 0 1 ${x + tl} ${y}` : ''}Z`;

  /**
   * Fills the inside of a concave corner where two edges meet at 90 degrees, so it is a curve instead of a notch.
   * c is the corner, u and v are unit vectors along the two edges, away from it. Returns the filled sliver and its arc.
   */
  function fillet(c, u, v, f) {
    const p1 = [c[0] + u[0] * f, c[1] + u[1] * f];
    const p2 = [c[0] + v[0] * f, c[1] + v[1] * f];
    const sweep = v[0] * u[1] - v[1] * u[0] > 0 ? 1 : 0;
    const arc = `M${p1[0]} ${p1[1]}A${f} ${f} 0 0 ${sweep} ${p2[0]} ${p2[1]}`;
    // The two straight sides of the sliver lie on the neighbours' edges. Their rims, which would show as lines inside the
    // joined shape, are hidden by these strips, one per side, 2px wide, on the neighbour's side of the edge.
    const strip = (from, to, out) => `M${from[0]} ${from[1]}L${to[0]} ${to[1]}L${to[0] + out[0] * 2} ${to[1] + out[1] * 2}L${from[0] + out[0] * 2} ${from[1] + out[1] * 2}Z`;
    const hidden = strip(c, p1, [-v[0], -v[1]]) + strip(c, p2, [-u[0], -u[1]]);
    return { shape: `M${c[0]} ${c[1]}L${p1[0]} ${p1[1]}A${f} ${f} 0 0 ${sweep} ${p2[0]} ${p2[1]}Z`, arc, hidden };
  }

  /** Fill plus a 1px rim inside the edge, for the bubble and (optionally) the dock's pill, as one contour. */
  function groupImage(W: number, H: number, bubble: BubbleBox, dock: BubbleBox | null, { fill: FILL_COLOR = FILL, rim: RIM_COLOR = RIM, sheen = 0.045 }: BubbleThemeColors = {}): string {
    const a = `<path d="${bubblePath(bubble.w, bubble.h)}" transform="translate(${bubble.x} ${bubble.y})"`;
    let defs = `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${sheen}"/><stop offset=".4" stop-color="#fff" stop-opacity="0"/></linearGradient>`;
    let body = `${a} fill="${FILL_COLOR}"/>${a} fill="url(#g)"/>`;
    let clip = `${a}/>`;
    const stroke = `fill="none" stroke="${RIM_COLOR}" stroke-width="2" stroke-linejoin="round"`;
    let rim = `${a} ${stroke}/>`;
    if (dock) {
      // The dock's pill hangs off the bubble's lower right: flush with its right edge (which then runs straight down
      // into it) and reaching up to where the corner starts, so the corner is absorbed and no seam is left.
      const bodyBottom = bubble.y + bubble.h - TAIL;
      const r = Math.min(RADIUS, bubble.w / 2, (bubble.h - TAIL) / 2);
      const top = bodyBottom - r;
      const right = bubble.x + bubble.w;
      const bottom = dock.y + dock.h;
      const round = Math.min(dock.h / 2, 14);
      const f = 8; // radius of the curve where pill and bubble meet
      let left = right - dock.w;
      const ears = [];
      let tl = 0;
      if (left >= bubble.x + r + f) {
        ears.push(fillet([left, bodyBottom], [-1, 0], [0, 1], f)); // the pill starts under the bubble's bottom edge
      } else if (left >= bubble.x - 0.5) {
        left = bubble.x; // about as wide as the bubble: flush with it on the left too
      } else {
        tl = round; // wider than the bubble: it sticks out to the left, and meets the bubble's left edge above itself
        ears.push(fillet([bubble.x, top], [0, -1], [-1, 0], f));
      }
      const b = `<path d="${roundedRect(left, top, right - left, bottom - top, [tl, 0, round, round])}"`;
      const shapes = ears.map((ear) => `<path d="${ear.shape}"/><path d="${ear.hidden}"/>`).join('');
      // Each rim is hidden where it lies inside the other shape (or a fillet), so only the outside of the union keeps one.
      const hide = (paths) => `<mask maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}" id="MASK"><rect width="${W}" height="${H}" fill="#fff"/><g fill="#000">${paths}</g></mask>`;
      // The pill's rim is hidden inside the bubble, but not within 2px of the pill's own sides: where a side runs along
      // the bubble's edge or its corner, the bubble's shape would otherwise swallow the pill's rim there, leaving a gap.
      // The bubble's rim carries on 1px into the pill's side and the pill's takes over there, so they meet without a tick.
      const flush = [right, ...(left === bubble.x ? [left] : [])];
      const lower = flush.map((x) => `<rect x="${x - 2}" y="${top + 1}" width="4" height="${bottom - top}" fill="#fff"/>`).join('');
      const upper = flush.map((x) => `<rect x="${x - 2}" y="${top - 2}" width="4" height="3" fill="#fff"/>`).join('');
      defs += hide(`${b}/>${shapes}`).replace('</g></mask>', `</g>${upper}</mask>`).replace('MASK', 'nb') + hide(`${a}/>${shapes}`).replace('</g></mask>', `</g>${lower}</mask>`).replace('MASK', 'na');
      body += `${b} fill="${FILL_COLOR}"/>${shapes.replaceAll('<path', `<path fill="${FILL_COLOR}"`)}`;
      clip += `${b}/>${shapes}`;
      // (The bubble's stroke sits in a group of its own: a mask is placed by the coordinates of the element it is on,
      // and the bubble path carries a translate.)
      rim = `<g mask="url(#nb)">${a} ${stroke}/></g>${b} ${stroke} mask="url(#na)"/>${ears.map((ear) => `<path d="${ear.arc}" ${stroke}/>`).join('')}`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><defs><clipPath id="u">${clip}</clipPath>${defs}</defs><g clip-path="url(#u)">${body}${rim}</g></svg>`;
  }

  /** A Manage Chats card is a bubble on its own: same outline, its colours from the card's --card-fill and --card-rim. */
  function measureCard(card: HTMLElement): BubbleSurface | undefined {
    if (!card.offsetWidth) return;
    const style = getComputedStyle(card);
    const image = groupImage(card.offsetWidth, card.offsetHeight, { x: 0, y: 0, w: card.offsetWidth, h: card.offsetHeight }, null, {
      fill: style.getPropertyValue('--card-fill').trim() || FILL,
      rim: style.getPropertyValue('--card-rim').trim() || RIM,
    });
    return { group: card, card: `url("data:image/svg+xml,${encodeURIComponent(image)}")` };
  }

  function measure(group: HTMLElement): BubbleSurface | undefined {
    if (group.classList.contains('history-card')) return measureCard(group);
    const bubble = group.querySelector('.msg-user') as HTMLElement | null;
    if (!bubble || !bubble.offsetWidth) return;
    const dockEl = group.querySelector('.msg-actions') as HTMLElement | null;
    const bounds: BubbleBox = { x: bubble.offsetLeft, y: bubble.offsetTop, w: bubble.offsetWidth, h: bubble.offsetHeight };
    const colors = themeColors(group);
    const image = (dock: BubbleBox | null): string => `url("data:image/svg+xml,${encodeURIComponent(groupImage(group.offsetWidth, group.offsetHeight, bounds, dock, colors))}")`;
    // CSS selects both the contour and the controls from one state.
    return { group, bubble: image(null), dock: image(dockEl && { x: dockEl.offsetLeft, y: dockEl.offsetTop, w: dockEl.offsetWidth, h: dockEl.offsetHeight }) };
  }

  function paintAll(groups: Iterable<Element>): void {
    // Read every box before writing any surface, avoiding a style/layout flush per history card.
    const surfaces = [...groups].map((g) => measure(g as HTMLElement)).filter((s): s is BubbleSurface => Boolean(s));
    for (const { group, card, bubble, dock } of surfaces) {
      if (card) group.style.backgroundImage = card;
      else { group.style.setProperty('--bubble-image', bubble || ''); group.style.setProperty('--bubble-dock-image', dock || ''); }
      group.classList.add('has-shape');
    }
  }

  let pointer = null;
  let hoveredGroup = null;
  let hoverFrame = 0;
  function setHovered(group) {
    if (group === hoveredGroup) return;
    hoveredGroup?.classList.remove('is-dock-hovered');
    hoveredGroup = group;
    hoveredGroup?.classList.add('is-dock-hovered');
  }
  // Hit-test only when content may have moved under a still pointer (resize/layout); moves use the event target.
  function syncHover() {
    hoverFrame = 0;
    const target = pointer && document.elementFromPoint(pointer.x, pointer.y);
    setHovered(target?.closest('.msg-group-user') || null);
  }
  function scheduleHoverSync() {
    if (!hoverFrame) hoverFrame = requestAnimationFrame(syncHover);
  }

  const sizes = new ResizeObserver((entries) => {
    const groups = new Set(entries.map(entry => entry.target.closest('.msg-group-user') || entry.target));
    paintAll(groups);
    if (pointer) scheduleHoverSync();
  });
  const watch = (root) => {
    if (root.nodeType !== 1) return;
    const groups = root.matches('.msg-group-user') ? [root] : [];
    groups.push(...(root.querySelectorAll?.('.msg-group-user') || []));
    for (const group of groups) {
      sizes.observe(group);
      for (const child of group.querySelectorAll('.msg-user, .msg-actions')) sizes.observe(child);
    }
  };
  // The cards of the Manage Chats list are made by main.js, outside the transcript: it hands each one over.
  window.shapeBubbleCard = (card) => sizes.observe(card);
  window.bubbleOutline = bubblePath; // the rail's hover preview draws the same outline at its own width
  const watchedTranscripts = new WeakMap();
  window.watchBubbleTranscript = (el) => {
    if (!el || el.nodeType !== 1) return () => {};
    if (watchedTranscripts.has(el)) return watchedTranscripts.get(el);
    el.addEventListener('scroll', scheduleHoverSync, { passive: true });
    watch(el);
    const observer = new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach(watch)));
    observer.observe(el, { childList: true, subtree: true });
    const dispose = () => {
      observer.disconnect();
      el.removeEventListener('scroll', scheduleHoverSync);
      watchedTranscripts.delete(el);
    };
    watchedTranscripts.set(el, dispose);
    return dispose;
  };
  const root = document.documentElement;
  const leave = () => {
    if (hoverFrame) { cancelAnimationFrame(hoverFrame); hoverFrame = 0; }
    pointer = null;
    syncHover();
  };
  document.addEventListener('pointermove', event => {
    pointer = { x: event.clientX, y: event.clientY };
    if (!document.hidden && root.classList.contains('is-window-blurred')) root.classList.remove('is-window-blurred');
    // While a button is down (orbiting a CAD view, dragging a rail item) the target may be a capturing element: settle on release.
    if (event.buttons) return;
    if (hoverFrame) { cancelAnimationFrame(hoverFrame); hoverFrame = 0; }
    const target = event.target as Element | null;
    setHovered(target?.closest?.('.msg-group-user') || null);
  }, { passive: true });
  document.addEventListener('pointerup', event => {
    pointer = { x: event.clientX, y: event.clientY };
    scheduleHoverSync();
  }, { passive: true });
  document.addEventListener('pointerout', event => { if (!event.relatedTarget) leave(); });
  window.addEventListener('blur', () => { leave(); root.classList.add('is-window-blurred'); });
  window.addEventListener('focus', () => root.classList.toggle('is-window-blurred', document.hidden));
  document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); root.classList.toggle('is-window-blurred', document.hidden || !document.hasFocus()); });
  const transcript = document.getElementById('transcript');
  if (!transcript) return;
  // Chromium can retain :hover after content scrolls beneath a stationary pointer.
  window.watchBubbleTranscript(transcript);
  window.addEventListener('resize', scheduleHoverSync, { passive: true });
  // Images bake in their colours: the palette adapter also signals switches between two themes of the same kind.
  const themeOf = () => [...document.body.classList].filter((name) => name.startsWith('vscode-')).join(' ');
  let theme = themeOf();
  window.addEventListener('clanker-theme-changed', () => {
    paintAll(document.querySelectorAll('.msg-group-user, .history-card.has-shape'));
  });
  new MutationObserver(() => {
    if (themeOf() === theme) return;
    theme = themeOf();
    paintAll(document.querySelectorAll('.msg-group-user, .history-card.has-shape'));
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
})();
