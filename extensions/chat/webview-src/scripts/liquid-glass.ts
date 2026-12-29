/* Liquid Glass 2.0: real refraction and a lit rim for the floating glass surfaces (round buttons, rail pills, menus).
   Plain CSS blur only frosts what is behind a surface. Real glass also bends it: the slab's edge is a convex curve, so
   near the rim the background is pulled in along that curve and its colours split slightly, while the middle stays
   calm and readable. Chromium (so Antigravity and VS Code) can run an SVG filter as a backdrop-filter, so for each
   surface size this builds, once, two images and one <filter> around them:
     - a displacement map: red = x shift, green = y shift. The shift per pixel comes from Snell's law on a convex
       "squircle" edge (see LENS), so the bend is thin and strong at the rim and fades smoothly to nothing inside;
     - a specular map: a hairline highlight on the rim facing the light plus a soft glow, from the same edge normals.
   The filter displaces the backdrop, then lays the specular map over it. style.css reads --lg-bd under `body.lg-on`;
   without it, or when the engine can't do it, every surface keeps its normal blur. Everything per-pixel is pure
   (buildLens) so the tests cover it without a browser, and it runs only when a size is first seen, never per frame. */
(function (root) {
  'use strict';

  /* Lens profile. The glass edge is a convex squircle: height f(x) = (1 - (1 - x)^4)^(1/4) for x = 0 (rim) .. 1 (the
     flat top). A ray going straight down meets the surface at angle theta = atan(f'(x)) and bends to phi where
     sin(phi) = sin(theta) / n (Snell, n = 1.5 for glass); across the slab it lands tan(theta - phi) away from where it
     entered. That sideways shift, normalised so the rim is 1, is the table below. It is 1 at the rim, falls fast and
     is exactly 0 on the flat top, so the middle of a surface is never distorted. */
  const N_GLASS = 1.5;
  const LUT_N = 256;
  const LENS = (() => {
    const out = new Float32Array(LUT_N);
    for (let i = 0; i < LUT_N; i++) {
      const x = i / (LUT_N - 1), u = 1 - x;
      const theta = x <= 0 ? Math.PI / 2 : x >= 1 ? 0 : Math.atan(Math.pow(u, 3) * Math.pow(1 - Math.pow(u, 4), -0.75));
      out[i] = Math.tan(theta - Math.asin(Math.sin(theta) / N_GLASS));
    }
    const peak = out[0];
    for (let i = 0; i < LUT_N; i++) out[i] /= peak;
    return out;
  })();

  /* How strongly the background is displaced at t = 0 (the rim) .. 1 (inner edge of the bezel). */
  const strength = (t) => {
    if (!(t > 0)) return 1;
    if (t >= 1) return 0;
    const p = t * (LUT_N - 1), i = Math.floor(p);
    return LENS[i] + (LENS[i + 1] - LENS[i]) * (p - i);
  };

  /* The light sits top left (y points down). The rim facing it is fully lit; the opposite rim catches a weaker echo,
     as on Apple's glass. */
  const LIGHT = { x: -0.55, y: -0.835 };
  const RIM_PX = 2; // width of the specular hairline, in CSS px
  const BLOOM = 0.34; // peak alpha of the broad white bloom on the lit side, relative to the hairline
  const SHADE = 0.42; // peak alpha of the dark inner shade on the far side

  /* Both maps for a w x h rounded rectangle with corner radius r, as RGBA bytes (w*h*4).
       map:  each pixel inside the bezel points along the inward normal, scaled by the lens profile; 128 = no shift.
       spec: white, with alpha = highlight. opts.spec is its peak alpha (0 turns it off); opts.px is how many map
             pixels make one CSS pixel (2 for a map built for a 2x screen), so the hairline keeps its CSS width. */
  // Matches CSS --corner-g3: superellipse(1.6) (n = 2^1.6 ≈ 3.0314 > 3, true G3 continuity with softer corner bend).
  const SQUIRCLE_K = 1.6;
  const SQUIRCLE_N = Math.pow(2, SQUIRCLE_K);
  const SQUIRCLE_INV_N = 1 / SQUIRCLE_N;
  const SQUIRCLE_GRAD_EXP = 1 - SQUIRCLE_INV_N;
  const SQUIRCLE_NM1 = SQUIRCLE_N - 1;

  function buildLens(w, h, r, bezel, opts) {
    const o = opts || {};
    const peak = o.spec == null ? 0.8 : o.spec, px = o.px || 1;
    const shadeAmt = o.shade == null ? SHADE : o.shade;
    const squircle = Boolean(o.squircle);
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    bezel = Math.max(1, bezel);
    const map = new Uint8ClampedArray(w * h * 4), spec = new Uint8ClampedArray(peak > 0 ? w * h * 4 : 0); // no highlight asked for: no buffer for it
    for (let i = 0; i < map.length; i += 4) { map[i] = 128; map[i + 1] = 128; map[i + 2] = 128; map[i + 3] = 255; }
    const hx = w / 2, hy = h / 2, ix = hx - r, iy = hy - r, deep = r - bezel, rim = RIM_PX * px, glowLen = bezel * 0.45, bloomLen = bezel * 0.5;
    /* A wide shape is mostly straight top and bottom edge, and there every column is the same: the corners and the side
       bezel are over once a pixel is max(r, bezel) from the left or right edge. Those columns are computed once and copied
       (opts.noReuse turns that off; the tests check the two give the same bytes). A 860 px pill spends its time on 56 + 56
       columns instead of 860. */
    const edge = Math.max(r, bezel), xFirst = Math.ceil(edge - 0.5), xLast = Math.floor(w - edge - 0.5), reuse = !o.noReuse && xLast > xFirst;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (reuse && x > xFirst && x <= xLast) {
          const from = (y * w + xFirst) * 4, to = (y * w + x) * 4;
          map[to] = map[from]; map[to + 1] = map[from + 1];
          if (peak > 0) { spec[to] = spec[from]; spec[to + 1] = spec[from + 1]; spec[to + 2] = spec[from + 2]; spec[to + 3] = spec[from + 3]; }
          continue;
        }
        const pxx = x + 0.5 - hx, pyy = y + 0.5 - hy;
        const qx = Math.abs(pxx) - ix, qy = Math.abs(pyy) - iy;
        if (qx < 0 && qy < 0 && Math.max(qx, qy) < deep) continue; // deep inside: calm glass, nothing to draw
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
        let sdf, nx, ny; // sdf < 0 inside; (nx, ny) outward normal
        if (squircle && ox > 0 && oy > 0) {
          // Exact superellipse(1.6) (|x/r|^n + |y/r|^n = 1, n = 2^1.6 ≈ 3.03), matching CSS --corner-g3.
          const oxNm1 = Math.pow(ox, SQUIRCLE_NM1), oyNm1 = Math.pow(oy, SQUIRCLE_NM1);
          const on = oxNm1 * ox + oyNm1 * oy;
          const outside = Math.pow(on, SQUIRCLE_INV_N);
          const g = Math.hypot(oxNm1, oyNm1);
          sdf = g > 0 ? ((outside - r) * Math.pow(on, SQUIRCLE_GRAD_EXP)) / g : -r;
          nx = g > 0 ? (oxNm1 / g) * Math.sign(pxx || 1) : Math.sign(pxx || 1);
          ny = g > 0 ? (oyNm1 / g) * Math.sign(pyy || 1) : 0;
        } else {
          const outside = ox === 0 ? oy : oy === 0 ? ox : Math.hypot(ox, oy);
          sdf = outside + Math.min(Math.max(qx, qy), 0) - r; // < 0 inside
          if (outside > 0) { nx = (ox / outside) * Math.sign(pxx || 1); ny = (oy / outside) * Math.sign(pyy || 1); }
          else if (qx > qy) { nx = Math.sign(pxx || 1); ny = 0; }
          else { nx = 0; ny = Math.sign(pyy || 1); }
        }
        const d = Math.max(-sdf, 0); // how far inside the rim, in map pixels
        const s = strength(d / bezel);
        const i = (y * w + x) * 4;
        map[i] = 128 - nx * s * 127;
        map[i + 1] = 128 - ny * s * 127;
        if (peak > 0 && d < bezel) {
          const facing = nx * LIGHT.x + ny * LIGHT.y; // -1 .. 1
          const lit = Math.pow(facing >= 0 ? facing : -facing * 0.55, 1.2);
          const hair = d >= rim ? 0 : Math.pow(1 - d / rim, 1.5);
          // White: the hairline, a soft glow hugging it, and a broad bloom on the lit side that makes the slab look thick.
          const aw = Math.min(1, peak * lit * (hair + 0.16 * Math.exp(-d / glowLen)) + peak * BLOOM * Math.max(facing, 0) * Math.exp(-d / bloomLen));
          // Black: the far side of the slab darkens just inside its rim. Over a flat dark window this is what reads as depth.
          const ab = peak * shadeAmt * Math.max(-facing, 0) * Math.pow(1 - d / bezel, 2) * (d < rim ? 0 : 1);
          const a = aw + ab * (1 - aw);
          const c = a > 0 ? (255 * aw) / a : 0;
          spec[i] = c; spec[i + 1] = c; spec[i + 2] = c;
          spec[i + 3] = a * 255;
        }
      }
    }
    return { map, spec };
  }

  /* Just the displacement map (kept as the small, stable entry point the tests use). */
  const buildMap = (w, h, r, bezel) => buildLens(w, h, r, bezel, { spec: 0 }).map;

  /* ---------- Lens tiles and the island's rim pieces ----------
     The island bends the backdrop along the rim only (see refract() in island()). It needs, for each thin box along a shape's
     edge, three images: the displacement map (what the SVG filter reads), the ring (how much of each pixel is rim; the frost steps
     out of it) and the solid (the ring's footprint at full strength; the strip shows through it).
     All three are the same in every column between the two ends of a wide shape, so a tile keeps only the ends and one middle
     column (lensTile), and a box is cut straight from it (composeBox) without a canvas in between. That is what makes releasing
     the window's edge cheap: the work no longer grows with the width, and a new width finds its tile already built. */
  const RING_GAIN = 3.2, RING_BIAS = 8; // the ring is the lens's strength, minus its faint tail (under ~3%), stretched
  const PACKED_GRAY = new Uint32Array(new Uint8ClampedArray([128, 128, 128, 255]).buffer)[0]; // the same four bytes, whatever the byte order

  /* Boxes that cover exactly what the given ones cover, but never overlap. The frost steps out of the ring by taking the union of the
     ring pieces from the silhouette; where two pieces overlapped, a soft edge would be counted twice. A box is cut by each earlier
     one into at most four rectangles. */
  function disjointBoxes(boxes) {
    const out = [];
    boxes.forEach((box, i) => {
      let parts = [box];
      for (const [ax, ay, aw, ah] of boxes.slice(0, i)) {
        parts = parts.flatMap(([x, y, w, h]) => {
          const x0 = Math.max(x, ax), x1 = Math.min(x + w, ax + aw), y0 = Math.max(y, ay), y1 = Math.min(y + h, ay + ah);
          if (x0 >= x1 || y0 >= y1) return [[x, y, w, h]]; // clear of it
          const cut = [];
          if (y0 > y) cut.push([x, y, w, y0 - y]); // above the overlap
          if (y1 < y + h) cut.push([x, y1, w, y + h - y1]); // below it
          if (x0 > x) cut.push([x, y0, x0 - x, y1 - y0]); // left of it
          if (x1 < x + w) cut.push([x1, y0, x + w - x1, y1 - y0]); // right of it
          return cut;
        });
      }
      out.push(...parts);
    });
    return out;
  }

  function lensTile(w, h, r, bezel, cache, squircle = false) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    const rr = Math.max(0, Math.min(r, w / 2, h / 2)), bz = Math.max(1, bezel), edge = Math.max(rr, bz);
    const keep = Math.ceil(edge) + 2, wr = Math.min(w, 2 * keep + 2); // wr: the width that is really computed
    const key = `${wr}|${h}|${Math.round(rr * 4)}|${Math.round(bz * 4)}|${squircle ? 1 : 0}`;
    let body = cache && cache.get(key);
    if (!body) {
      const map = buildLens(wr, h, rr, bz, { spec: 0, squircle }).map;
      const ring = new Uint8ClampedArray(map.length), solid = new Uint8ClampedArray(map.length);
      ring.fill(255); solid.fill(255);
      for (let i = 0; i < map.length; i += 4) {
        const dx = map[i] - 128, dy = map[i + 1] - 128;
        if (dx === 0 && dy === 0) { ring[i + 3] = solid[i + 3] = 0; continue; } // most of a tile: no bend, no ring
        ring[i + 3] = Math.max(0, Math.min(255, (Math.sqrt(dx * dx + dy * dy) * RING_GAIN - RING_BIAS) * 1.032));
        solid[i + 3] = ring[i + 3] > 0 ? 255 : 0;
      }
      body = { wr, h, map: new Uint32Array(map.buffer), ring: new Uint32Array(ring.buffer), solid: new Uint32Array(solid.buffer), bytes: map.length * 3 };
      if (cache) { if (cache.size >= 24) cache.delete(cache.keys().next().value); cache.set(key, body); }
    }
    // Column x of the full-width tile is column col(x) of the stored one: the left end as it is, the identical middle as its
    // first column, the right end shifted back by what was left out (buildLens' own reuse rule, same edge, same bytes).
    const first = Math.ceil(edge - 0.5), lastFull = Math.floor(w - edge - 0.5), shift = w - wr;
    return { w, h, body, col: shift === 0 ? (x) => x : (x) => (x <= first ? x : x <= lastFull ? first : x - shift) };
  }

  /* The three images of one box ([x, y, w, h] in CSS px of the dock, `px` pixels to the CSS pixel) cut from the tiles of the
     shapes it overlaps. Shapes are painted in order, a later one overwriting an earlier one wherever it has a pixel, even a clear
     one (the pill's own rim wins where the menu's foot overlaps it). Where no shape reaches: map grey (no bend), ring and solid clear. */
  function composeBox(shapes, tileOf, px, box) {
    const [bx, by, bw, bh] = box, W = bw * px, H = bh * px, X = bx * px, Y = by * px;
    const map = new Uint32Array(W * H).fill(PACKED_GRAY), ring = new Uint32Array(W * H), solid = new Uint32Array(W * H);
    for (const s of shapes) {
      const t = tileOf(s), sx = Math.round(s.x * px), sy = Math.round(s.y * px);
      const x0 = Math.max(X, sx), x1 = Math.min(X + W, sx + t.w), y0 = Math.max(Y, sy), y1 = Math.min(Y + H, sy + t.h);
      for (let y = y0; y < y1; y++) {
        const into = (y - Y) * W - X, from = (y - sy) * t.body.wr;
        for (let x = x0; x < x1; x++) {
          const c = from + t.col(x - sx);
          map[into + x] = t.body.map[c]; ring[into + x] = t.body.ring[c]; solid[into + x] = t.body.solid[c];
        }
      }
    }
    const bytes = (a) => new Uint8ClampedArray(a.buffer);
    return { w: W, h: H, map: bytes(map), ring: bytes(ring), solid: bytes(solid) };
  }

  /* One role per surface kind: bezel = lens width in px, depth = peak background shift in px, chroma = colour split
     (0..1; 0 means one displacement pass instead of three), spec = rim highlight strength, blur / saturate /
     brightness = the glass body. Sized to the element, not the viewport: strong on small buttons, gentle on menus,
     almost none on big panels. */
  const KINDS = [
    { sel: '.round-btn:not(.launcher-actions > .round-btn, .rail .round-btn, .topbar-actions .round-btn)', bezel: 22, depth: 20, chroma: 0, spec: 0.9, blur: 0.4, saturate: 1.7, brightness: 1.1 },
    { sel: '.project-pill', bezel: 22, depth: 12, chroma: 0, spec: 0.28, blur: 0.6, saturate: 1.35, brightness: 1.01 },
    { sel: '.image-context-menu', bezel: 20, depth: 12, chroma: 0, spec: 0.6, blur: 2, saturate: 1.6, brightness: 1.06 },
    // "Show more" on a long prompt: a small clear pill over the faded text, so the lines under it bend through its rim.
    { sel: '.history-list', bezel: 24, depth: 6, chroma: 0, spec: 0.22, blur: 0.6, saturate: 1.35, brightness: 1.01 },
    // Floating popup bars and pills (glass-ui.css): frosted interior before the lens, crisp curved rim and specular edge.
    { sel: '.history-tools .history-search, .history-filter-btn, .history-folder-add-btn, .project-gallery-search, .project-gallery-quota, .inv-bar, .cs-route-status', bezel: 18, depth: 16, chroma: 0, spec: 0.85, frost: 2.2, blur: 0, saturate: 1.55, brightness: 1.04 },
  ];

  /* The island's rim refraction (see island() below): the lens is BEZEL px wide and bends the backdrop by up to DEPTH px. */
  const BEZEL = 20, DEPTH = 12;
  const RIM_FRAC = 0.6; // beyond this share of the bezel the lens bends under 1px: nothing to see, nothing to filter

  /* The boxes that cover a shape's ring (shape = { x, y, w, h, rx, flat } in px), or the whole shape when it is too small
     to have a middle. Each box is filtered on its own, and the bend pulls pixels from up to DEPTH px away, so no bend may
     reach across a box's edge: the two end caps are full height and as wide as the corner radius (the whole curve, where the
     bend is diagonal); between them only the straight top and bottom edges remain, where the bend is purely vertical and
     RIM_FRAC deep is enough. The middle of a wide shape, where the text is, belongs to no box: a backdrop filter reruns
     whenever anything inside its box changes, so typing there must not touch one. */
  function rimBoxes(s) {
    const x = Math.round(s.x), y = Math.round(s.y), w = Math.round(s.w), h = Math.round(s.h);
    const T = Math.ceil(Math.min(BEZEL, Math.min(w, h) / 2) * RIM_FRAC) + 1, C = Math.max(Math.round(s.rx), T + 3);
    if (h <= 2 * T + 8 || w <= 2 * C + 16) return [[x, y, w, h]];
    const boxes = [[x, y, C, h], [x + w - C, y, C, h], [x + C, y, w - 2 * C, T]];
    if (!s.flat) boxes.push([x + C, y + h - T, w - 2 * C, T]); // the menu's foot is inside the pill, which draws its own rim there
    return boxes;
  }

  /* ---------- The island: a glass dock that keeps the Dynamic Island's liquid fusing ----------
     The dock's shapes (the composer pill and the buds around it) used to be opaque charcoal because the goo filter
     (#msg-goo: blur, then an alpha threshold) can only fuse shapes it can see, and a backdrop-filter can't see
     through a filtered ancestor. So the fusing moves out of the shapes: both pictures below are SVG images drawn
     from the shapes' rectangles, with the very same blur and threshold.
       islandMask:  the fused silhouette, as an alpha image. A glass layer (a real backdrop-filter, so the transcript
                    scrolls blurred underneath) is masked with it, so neck and all it is the goo's shape, but clear.
       islandLight: what makes it read as a slab: a hairline rim and a soft bloom on the lit top-left, a dark inner
                    shade on the far side, a faint echo rim, and the soft shadow outside the silhouette.
     A shape is { x, y, w, h, rx, ry, o } in px relative to the glass layer; o is its opacity (a bud fading in). */
  const GOO = '<feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur"/><feColorMatrix in="blur" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="S"/>';
  const num = (v) => (Math.round(v * 100) / 100).toString();
  // Cubic Bezier inset from corner vertex for CSS --corner-g3 (superellipse(1.6), |x/r|^n + |y/r|^n = 1).
  const SQUIRCLE_C = (7 - 8 * Math.pow(2, -SQUIRCLE_INV_N)) / 3;
  function squirclePath(x, y, w, h, rxIn, ryIn, flat = false) {
    const rx = Math.max(0, Math.min(rxIn, w / 2));
    const ry = Math.max(0, Math.min(ryIn, flat ? h : h / 2));
    const x1 = x + w, y1 = y + h;
    if (!(rx > 0 && ry > 0)) return `M${num(x)} ${num(y)}H${num(x1)}V${num(y1)}H${num(x)}Z`;
    const cx = rx * SQUIRCLE_C, cy = ry * SQUIRCLE_C;
    if (flat) {
      return `M${num(x)} ${num(y1)}V${num(y + ry)}C${num(x)} ${num(y + cy)} ${num(x + cx)} ${num(y)} ${num(x + rx)} ${num(y)}H${num(x1 - rx)}C${num(x1 - cx)} ${num(y)} ${num(x1)} ${num(y + cy)} ${num(x1)} ${num(y + ry)}V${num(y1)}Z`;
    }
    return `M${num(x + rx)} ${num(y)}H${num(x1 - rx)}C${num(x1 - cx)} ${num(y)} ${num(x1)} ${num(y + cy)} ${num(x1)} ${num(y + ry)}V${num(y1 - ry)}C${num(x1)} ${num(y1 - cy)} ${num(x1 - cx)} ${num(y1)} ${num(x1 - rx)} ${num(y1)}H${num(x + rx)}C${num(x + cx)} ${num(y1)} ${num(x)} ${num(y1 - cy)} ${num(x)} ${num(y1 - ry)}V${num(y + ry)}C${num(x)} ${num(y + cy)} ${num(x + cx)} ${num(y)} ${num(x + rx)} ${num(y)}Z`;
  }
  // A rounded or squircle rectangle; s.flat squares off the bottom (the model menu sits on the composer's top edge).
  const shapeRects = (shapes) => shapes.map((s) => {
    const w = Math.max(0, s.w), h = Math.max(0, s.h), o = num(s.o == null ? 1 : s.o);
    if (s.squircle) return `<path d="${squirclePath(s.x, s.y, w, h, s.rx, s.ry, Boolean(s.flat))}" fill-opacity="${o}"/>`;
    if (!s.flat) return `<rect x="${num(s.x)}" y="${num(s.y)}" width="${num(w)}" height="${num(h)}" rx="${num(s.rx)}" ry="${num(s.ry)}" fill-opacity="${o}"/>`;
    const rx = Math.min(s.rx, w / 2), ry = Math.min(s.ry, h), r = s.x + w, b = s.y + h;
    return `<path d="M${num(s.x)} ${num(b)}V${num(s.y + ry)}A${num(rx)} ${num(ry)} 0 0 1 ${num(s.x + rx)} ${num(s.y)}H${num(r - rx)}A${num(rx)} ${num(ry)} 0 0 1 ${num(r)} ${num(s.y + ry)}V${num(b)}Z" fill-opacity="${o}"/>`;
  }).join('');
  const svgOf = (w, h, defs, body) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="0 0 ${num(w)} ${num(h)}"><defs><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="${num(w)}" height="${num(h)}" color-interpolation-filters="sRGB">${defs}</filter></defs>${body}</svg>`;

  function islandMask(w, h, shapes) {
    if (!shapes.length) return '';
    return svgOf(w, h, GOO + '<feMerge><feMergeNode in="S"/></feMerge>', `<g filter="url(#f)" fill="#000">${shapeRects(shapes)}</g>`);
  }

  function islandLight(w, h, shapes, opts) {
    if (!shapes.length) return '';
    const k = Object.assign({ rim: 0.95, bloom: 0.34, shade: 0.5, echo: 0.2, shadow: 0.42 }, opts);
    // "Edge on one side" = the silhouette minus itself shifted the other way; blurred, clipped to the silhouette and tinted.
    const edge = (id, dx, dy, blur, color, alpha) =>
      `<feOffset in="S" dx="${dx}" dy="${dy}" result="${id}o"/><feComposite in="S" in2="${id}o" operator="out" result="${id}e"/>` +
      `<feGaussianBlur in="${id}e" stdDeviation="${blur}" result="${id}b"/>` +
      `<feColorMatrix in="${id}b" type="matrix" values="0 0 0 0 ${color}  0 0 0 0 ${color}  0 0 0 0 ${color}  0 0 0 ${alpha} 0" result="${id}c"/>` +
      `<feComposite in="${id}c" in2="S" operator="in" result="${id}"/>`;
    const defs = GOO +
      '<feGaussianBlur in="S" stdDeviation="13" result="sb"/><feOffset in="sb" dy="10" result="so"/>' +
      `<feColorMatrix in="so" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 ${k.shadow} 0" result="sc"/><feComposite in="sc" in2="S" operator="out" result="shadow"/>` +
      edge('bloom', 6, 10, 5, 1, k.bloom) + edge('shade', -8, -12, 6, 0, k.shade) + edge('echo', -1, -1.6, 0.7, 1, k.echo) + edge('rim', 1.2, 1.9, 0.6, 1, k.rim) +
      '<feMerge><feMergeNode in="shadow"/><feMergeNode in="shade"/><feMergeNode in="bloom"/><feMergeNode in="echo"/><feMergeNode in="rim"/></feMerge>';
    return svgOf(w, h, defs, `<g filter="url(#f)" fill="#000">${shapeRects(shapes)}</g>`);
  }

  // Light glass stays luminous: crisp white rim/echo, whisper-light inner depth, and soft airy elevation
  // without stacking a second muddy shadow where the composer slab rests on the lower queue slab.
  const LIGHT_THEME = { rim: 0.92, bloom: 0.28, shade: 0.035, echo: 0.28, shadow: 0.11 };
  const LIGHT_THEME_UPPER = { rim: 0.95, bloom: 0.26, shade: 0.02, echo: 0.24, shadow: 0.055 };

  /* The lower slab is one squircle, not a goo of separate shapes: the composer and every bud stacked on it (queue, attachments,
     mentions, the scheduled note) share a single contour, the bounding box of all of them with the composer's corner radius.
     What tells the pieces apart is a seam in the middle of each gap: a step in the glass. The composer is the thickest step;
     each bud further from it sits one step lower. Shapes are { x, y, w, h, rx, ry, o } in px; the bottom-most one is the
     composer. Returns { body, seams }, body a shape and seams [{ x, y, w, depth, o }] ordered from the composer upwards, depth
     counting the steps below the composer (1 for the first bud). */
  function stackShapes(shapes) {
    if (!shapes.length) return { body: null, seams: [] };
    const sorted = [...shapes].sort((a, b) => (b.y + b.h) - (a.y + a.h));
    const base = sorted[0];
    let x0 = base.x, y0 = base.y, x1 = base.x + base.w, y1 = base.y + base.h;
    for (const s of sorted) { x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x + s.w); y1 = Math.max(y1, s.y + s.h); }
    const r = Math.min(Math.max(base.rx, base.ry), (x1 - x0) / 2, (y1 - y0) / 2);
    const body = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, rx: r, ry: r, o: 1 };
    const seams = [];
    for (let i = 1; i < sorted.length; i++) {
      const below = sorted[i - 1], above = sorted[i];
      // A bud that is still sinking into the composer (its entrance) overlaps it: no seam until it has risen clear.
      const gap = below.y - (above.y + above.h);
      if (gap < -2) continue;
      seams.push({ x: x0, y: (below.y + above.y + above.h) / 2, w: x1 - x0, depth: seams.length + 1, o: Math.min(1, above.o == null ? 1 : above.o) });
    }
    return { body, seams };
  }

  /* The steps between stacked pieces, drawn over the slab's lighting (and masked to its silhouette): a dark hairline where the
     lower step meets the wall, a lit hairline on the higher step's edge just beneath it, and each lower step a shade darker.
     The lines fade out before the rounded sides so they read as a small division, not a cut through the glass. */
  function seamMarkup(seams, body, light) {
    if (!body || !seams.length) return '';
    const dark = light ? 0.075 : 0.42, lit = light ? 0.78 : 0.13, step = light ? 0.012 : 0.05;
    const inset = Math.min(body.rx, body.w / 4);
    let out = '<defs><linearGradient id="seam-fade" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/>' +
      '<stop offset="0.12" stop-color="#fff"/><stop offset="0.88" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
      '<mask id="seam-fade-mask" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#seam-fade)"/></mask></defs>';
    for (const s of seams) {
      // Everything above this seam sits one step lower, so each further step is a shade darker than the one below it.
      out += `<rect x="${num(body.x)}" y="${num(body.y)}" width="${num(body.w)}" height="${num(Math.max(0, s.y - body.y))}" fill="#000" fill-opacity="${num(step * s.o)}"/>`;
    }
    for (const s of seams) {
      const x = s.x + inset, w = Math.max(0, s.w - inset * 2);
      out += `<g opacity="${num(s.o)}" mask="url(#seam-fade-mask)"><rect x="${num(x)}" y="${num(s.y - 1)}" width="${num(w)}" height="1" fill="#000" fill-opacity="${dark}"/>` +
        `<rect x="${num(x)}" y="${num(s.y)}" width="${num(w)}" height="1" fill="#fff" fill-opacity="${lit}"/></g>`;
    }
    return out;
  }


  function support() {
    try { return !!(root.CSS && CSS.supports('backdrop-filter', 'url(#x) blur(1px)')); } catch { return false; }
  }

  function cornerRadius(el, w, h) {
    const raw = getComputedStyle(el).borderTopLeftRadius || '0';
    const n = parseFloat(raw) || 0;
    const px = raw.endsWith('%') ? (Math.min(w, h) * n) / 100 : n;
    return Math.min(px, w / 2, h / 2);
  }

  const visible = doc => !doc.hidden && !doc.documentElement.hasAttribute('data-webview-hidden');

  function start(signal) {
    const doc = root.document;
    if (!doc || root.matchMedia('(prefers-reduced-transparency: reduce)').matches) return;
    const mode = root.CLANKER_GLASS_RENDERING;
    const lightweight = mode === 'lightweight' || (mode !== 'refractive' && /^Linux/i.test(root.navigator.platform));
    if (!(lightweight ? root.CSS?.supports('backdrop-filter', 'blur(1px)') : support())) return;
    const cleanup = callback => signal.addEventListener('abort', callback, { once: true });
    const listen = (target, type, listener, capture = false) => target.addEventListener(type, listener, { signal, capture });
    const observe = observer => { cleanup(() => observer.disconnect()); return observer; };
    const NS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(NS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
    svg.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none';
    const defs = doc.createElementNS(NS, 'defs');
    svg.appendChild(defs);
    doc.body.appendChild(svg);
    cleanup(() => {
      svg.remove();
      doc.body.classList.remove('lg-on', 'lg-lightweight', 'lg-island', 'lg-menu-open');
    });

    const filters = new Map(); // key -> { id, count, urls }
    const building = new Map(); // key -> Promise<entry | null>
    const tracked = new Map(); // element -> { kind, key, pendingKey }
    let seq = 0;
    const canBlob = Boolean(root.URL?.createObjectURL && root.URL?.revokeObjectURL);
    const revokeUrl = (url: string) => {
      if (canBlob && typeof url === 'string' && url.startsWith('blob:')) {
        try { root.URL.revokeObjectURL(url); } catch {}
      }
    };
    const encodeCanvas = (canvas: HTMLCanvasElement): Promise<string> => {
      if (canBlob && typeof canvas.toBlob === 'function') {
        return new Promise((resolve) => canvas.toBlob((blob) => {
          if (blob) { resolve(root.URL.createObjectURL(blob)); return; }
          resolve(canvas.toDataURL('image/png'));
        }, 'image/png'));
      }
      return Promise.resolve(canvas.toDataURL('image/png'));
    };

    function encodePixels(data: Uint8ClampedArray, w: number, h: number): Promise<string> {
      const canvas = doc.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const img = ctx.createImageData(w, h);
      img.data.set(data);
      ctx.putImageData(img, 0, 0);
      return encodeCanvas(canvas);
    }

    function filterKey(kind, w: number, h: number, r: number, squircle: boolean) {
      // Cap map pixel ratio to 1x on large surfaces (> 36k CSS px^2) to cut GPU upload & memory 4x.
      const px = w * h > 36000 ? 1 : Math.min(2, Math.max(1, Math.ceil(root.devicePixelRatio || 1)));
      const dark = !doc.body.classList.contains('vscode-light');
      return { px, dark, key: [kind.sel, w, h, Math.round(r), px, dark, squircle ? 1 : 0].join('|') };
    }

    function getOrBuildFilter(key: string, kind, w: number, h: number, r: number, px: number, dark: boolean, squircle: boolean) {
      const existing = filters.get(key);
      if (existing) return Promise.resolve(existing);
      let inflight = building.get(key);
      if (!inflight) {
        inflight = (async () => {
          const bezel = Math.min(kind.bezel, Math.min(w, h) / 2);
          const mw = w * px, mh = h * px;
          const { map, spec } = buildLens(mw, mh, r * px, bezel * px, { spec: kind.spec * (dark ? 0.4 : 1), shade: dark ? SHADE : 0.04, px, squircle });
          const [mapUri, specUri] = await Promise.all([
            encodePixels(map, mw, mh),
            kind.spec > 0 ? encodePixels(spec, mw, mh) : Promise.resolve(''),
          ]);
          const urls = specUri ? [mapUri, specUri] : [mapUri];
          if (signal.aborted) {
            for (const u of urls) revokeUrl(u);
            return null;
          }
          const id = `lg-${++seq}`;
          const f = doc.createElementNS(NS, 'filter');
          f.setAttribute('id', id);
          f.setAttribute('filterUnits', 'userSpaceOnUse');
          f.setAttribute('primitiveUnits', 'userSpaceOnUse');
          f.setAttribute('color-interpolation-filters', 'sRGB');
          f.setAttribute('x', '0'); f.setAttribute('y', '0'); f.setAttribute('width', String(w)); f.setAttribute('height', String(h));
          const image = (uri: string, result: string) => `<feImage href="${uri}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="${result}"/>`;
          const scale = (k: number) => (kind.depth * 2 * k).toFixed(2);
          let body = image(mapUri, 'map');
          let src = 'SourceGraphic';
          if (kind.frost > 0) {
            body += `<feGaussianBlur in="SourceGraphic" stdDeviation="${kind.frost}" edgeMode="duplicate" result="frosted"/>`;
            src = 'frosted';
          }
          const chroma = dark ? kind.chroma : 0;
          if (chroma > 0) {
            const mat = (c: number) => [c === 0 ? 1 : 0, 0, 0, 0, 0, 0, c === 1 ? 1 : 0, 0, 0, 0, 0, 0, c === 2 ? 1 : 0, 0, 0, 0, 0, 0, 1, 0].join(' ');
            const k = [1 + chroma, 1, 1 - chroma];
            body += [0, 1, 2].map((c) =>
              `<feDisplacementMap in="${src}" in2="map" scale="${scale(k[c])}" xChannelSelector="R" yChannelSelector="G" result="d${c}"/>` +
              `<feColorMatrix in="d${c}" type="matrix" values="${mat(c)}" result="c${c}"/>`).join('') +
              '<feComposite in="c0" in2="c1" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="rg"/>' +
              `<feComposite in="rg" in2="c2" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="bent"/>`;
          } else {
            body += `<feDisplacementMap in="${src}" in2="map" scale="${scale(1)}" xChannelSelector="R" yChannelSelector="G" result="bent"/>`;
          }
          if (specUri) body += image(specUri, 'spec') + '<feComposite in="spec" in2="bent" operator="over"/>';
          f.innerHTML = body;
          defs.appendChild(f);
          const entry = { id, count: 0, urls };
          filters.set(key, entry);
          return entry;
        })().finally(() => { building.delete(key); });
        building.set(key, inflight);
      }
      return inflight;
    }

    function release(key: string) {
      const entry = filters.get(key);
      if (!entry || --entry.count > 0) return;
      doc.getElementById(entry.id)?.remove();
      for (const u of entry.urls) revokeUrl(u);
      filters.delete(key);
    }

    function commitFilter(el, kind, key: string, entry) {
      const cur = tracked.get(el);
      if (signal.aborted || !el.isConnected || !cur || cur.pendingKey !== key) {
        if (entry.count <= 0) {
          doc.getElementById(entry.id)?.remove();
          for (const u of entry.urls) revokeUrl(u);
          filters.delete(key);
        }
        return false;
      }
      if (cur.key === key) return true;
      entry.count++;
      if (cur.key) release(cur.key);
      cur.key = key;
      const blur = kind.blur > 0 ? ` blur(${kind.blur}px)` : '';
      el.style.setProperty('--lg-bd', `url(#${entry.id})${blur} saturate(${kind.saturate}) brightness(${kind.brightness})`);
      return true;
    }

    function apply(el, kind) {
      const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
      const old = tracked.get(el);
      if (w < 8 || h < 8 || !old) return Promise.resolve(false); // hidden or collapsed: keep what it had
      const r = cornerRadius(el, w, h);
      const squircle = /squircle|superellipse\((?!1(?:\.0+)?\))/.test(String((getComputedStyle(el) as any).cornerShape || ''));
      const { px, dark, key } = filterKey(kind, w, h, r, squircle);
      if (old.key === key) { old.pendingKey = key; return Promise.resolve(true); }
      old.pendingKey = key;
      const cached = filters.get(key);
      if (cached) return Promise.resolve(commitFilter(el, kind, key, cached));
      return getOrBuildFilter(key, kind, w, h, r, px, dark, squircle).then((entry) => entry ? commitFilter(el, kind, key, entry) : false);
    }

    const pending = new Set<Element>();
    const afterReveal = callback => {
      const idle = () => root.requestIdleCallback ? root.requestIdleCallback(callback, { timeout: 800 }) : setTimeout(callback, 0);
      if (doc.documentElement.hasAttribute('data-ui-loading')) doc.addEventListener('clanker-ui-ready', idle, { once: true, signal });
      else idle();
    };
    let frame = 0;
    let idleFlush = 0;
    let firstFlush = true;
    const drainPending = () => {
      idleFlush = 0;
      if (signal.aborted) return;
      const deadline = performance.now() + 6;
      let done = 0;
      for (const el of pending) {
        pending.delete(el);
        const t = tracked.get(el);
        if (el.isConnected && t) apply(el, t.kind);
        done++;
        if (done >= 1 && pending.size && performance.now() >= deadline) {
          idleFlush = root.requestIdleCallback
            ? root.requestIdleCallback(drainPending, { timeout: 300 })
            : setTimeout(drainPending, 16);
          return;
        }
      }
    };
    const flush = () => {
      if (signal.aborted) return;
      frame = 0;
      if (firstFlush) { firstFlush = false; afterReveal(drainPending); return; }
      if (!idleFlush) {
        idleFlush = root.requestIdleCallback
          ? root.requestIdleCallback(drainPending, { timeout: 300 })
          : setTimeout(drainPending, 0);
      }
    };
    const resizer = observe(new ResizeObserver((entries) => {
      for (const e of entries) pending.add(e.target);
      if (!frame) frame = requestAnimationFrame(flush);
    }));

    function scan() {
      for (const kind of KINDS) {
        for (const el of doc.querySelectorAll(kind.sel)) {
          if (tracked.has(el)) continue;
          tracked.set(el, { kind, key: '', pendingKey: '' });
          resizer.observe(el);
        }
      }
      for (const el of [...tracked.keys()]) {
        if (!el.isConnected) { const t = tracked.get(el); if (t.key) release(t.key); tracked.delete(el); resizer.unobserve(el); }
      }
    }

    let scanTimer = 0;
    let scanIdle = 0;
    // Only a new or removed surface matters. The transcript (every streamed word adds nodes) and the island's own layers
    // never hold one, so they must not wake the scan.
    // The filter graphs this script keeps in its own <defs> are no surface either: every refraction adds and drops a few.
    const quiet = (node) => node === defs || (!!node.closest && !!node.closest('#transcript, .island-glass'));
    cleanup(() => {
      clearTimeout(scanTimer);
      if (scanIdle) { if (root.cancelIdleCallback) root.cancelIdleCallback(scanIdle); else clearTimeout(scanIdle); scanIdle = 0; }
      if (idleFlush) { if (root.cancelIdleCallback) root.cancelIdleCallback(idleFlush); else clearTimeout(idleFlush); idleFlush = 0; }
      cancelAnimationFrame(frame);
      for (const el of tracked.keys()) el.style.removeProperty('--lg-bd');
      for (const entry of filters.values()) for (const u of entry.urls) revokeUrl(u);
      tracked.clear();
      filters.clear();
      building.clear();
      pending.clear();
    });
    const mutations = observe(new MutationObserver((list) => {
      if (scanTimer || scanIdle || !list.some((m) => (m.addedNodes.length || m.removedNodes.length) && !quiet(m.target))) return;
      scanTimer = setTimeout(() => {
        scanTimer = 0;
        const run = () => { scanIdle = 0; if (!signal.aborted) scan(); };
        scanIdle = root.requestIdleCallback ? root.requestIdleCallback(run, { timeout: 400 }) : setTimeout(run, 0);
      }, 200);
    }));
    if (!lightweight) {
      mutations.observe(doc.body, { childList: true, subtree: true });
      scan();
      let wasLight = doc.body.classList.contains('vscode-light');
      observe(new MutationObserver(() => {
        const light = doc.body.classList.contains('vscode-light');
        if (light === wasLight) return;
        wasLight = light;
        for (const [el, t] of tracked) if (el.isConnected) apply(el, t.kind);
      })).observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    }
    doc.body.classList.toggle('lg-lightweight', lightweight);
    doc.body.classList.add('lg-on');
    // Backdrops must live outside the rail's filtered ancestors to sample the chat column below them.
    const rail = doc.querySelector('.rail') as HTMLElement | null;
    if (rail) {
      const surface = doc.createElement('div');
      surface.className = 'rail-glass'; surface.hidden = true; surface.setAttribute('aria-hidden', 'true');
      doc.body.appendChild(surface);
      // When an elevated hover capsule crosses the rail divider, cleanly mask the 1px divider hairline behind the
      // capsule's body so it never cuts through the frosted glass (even in themes with opaque high-contrast borders).
      let cutKey = '';
      const syncDividerCut = (pill: Element | null, box?: DOMRect, tail = 0, opacity = 0) => {
        if (!pill || !box || opacity <= 0.05) {
          if (cutKey) {
            cutKey = '';
            syncingRail = true;
            rail.classList.remove('has-hover-cut');
            rail.style.removeProperty('--rail-cut-top');
            rail.style.removeProperty('--rail-cut-bottom');
            syncingRail = false;
          }
          return;
        }
        const railRect = rail.getBoundingClientRect();
        const crosses = box.left < railRect.left && box.right > railRect.left;
        if (!crosses) {
          if (cutKey) {
            cutKey = '';
            syncingRail = true;
            rail.classList.remove('has-hover-cut');
            rail.style.removeProperty('--rail-cut-top');
            rail.style.removeProperty('--rail-cut-bottom');
            syncingRail = false;
          }
          return;
        }
        const top = Math.max(0, Math.round((box.top - railRect.top) * 2) / 2);
        const bottom = Math.max(top, Math.round((box.bottom - tail - railRect.top) * 2) / 2);
        const key = `${top}|${bottom}`;
        if (key === cutKey) return;
        cutKey = key;
        syncingRail = true;
        rail.style.setProperty('--rail-cut-top', `${top}px`);
        rail.style.setProperty('--rail-cut-bottom', `${bottom}px`);
        rail.classList.add('has-hover-cut');
        syncingRail = false;
      };
      const frostBlur = 'blur(16px) saturate(165%)';
      const kind = { sel: '.rail-glass', bezel: 14, depth: 5, chroma: 0, spec: 0.22, blur: 6, saturate: 1.5, brightness: 1.02 };
      if (!lightweight) tracked.set(surface, { kind, key: '', pendingKey: '' });
      const selector = '.ring:is(:hover, :focus-visible) .ring-pill, .round-btn-update:is(:hover, :focus-visible, .is-peek) .upd-pill, .round-btn-queue.is-sched-open .sched-pill, .project-item:is(:hover, .is-editing) .project-peek, .history-item:is(:hover, :focus-within) .history-peek';
      let active = null, signature = '', outline = '', lastOpacity = '', lastClipPath = '', until = 0, raf = 0, settle = 0, syncingRail = false;
      cleanup(() => {
        cancelAnimationFrame(raf);
        clearTimeout(settle);
        active?.classList.remove('is-glass-hover');
        syncDividerCut(null);
        surface.remove();
      });
      const materialOpacity = el => parseFloat(getComputedStyle(el, el.matches('.project-peek, .history-peek') ? null : '::before').opacity) || 0;
      const hasRailMotion = el => {
        const running = node => node?.getAnimations?.({ subtree: true }).some(a => a.playState === 'running' && a.effect?.getTiming?.().iterations !== Infinity);
        return Boolean(running(el) || running(el.parentElement));
      };
      const drawRail = () => {
        raf = 0;
        if (!visible(doc)) return;
        const candidates = [...rail.querySelectorAll(selector)];
        const target = candidates.find(el => el.matches(':hover') || el.parentElement.matches(':hover')) || candidates[0]
          || (active?.isConnected && materialOpacity(active) > 0.01 ? active : null);
        let changed = false;
        if (target !== active) {
          syncingRail = true;
          active?.classList.remove('is-glass-hover');
          syncingRail = false;
          active = target; signature = ''; outline = ''; lastOpacity = ''; lastClipPath = ''; changed = true;
          clearTimeout(settle);
          surface.style.backdropFilter = (surface.style as any).webkitBackdropFilter = frostBlur;
        }
        if (!active) { surface.hidden = true; syncDividerCut(null); return; }
        const b = active.getBoundingClientRect(), cs = getComputedStyle(active);
        const cornerShape = String((cs as any).cornerShape || '');
        const sig = [b.x, b.y, b.width, b.height, cs.borderRadius, cornerShape].join('|');
        if (sig !== signature) {
          signature = sig; changed = true;
          surface.style.left = `${b.x}px`; surface.style.top = `${b.y}px`;
          surface.style.width = `${b.width}px`; surface.style.height = `${b.height}px`;
          surface.style.borderRadius = cs.borderRadius;
          (surface.style as any).cornerShape = cornerShape;
          clearTimeout(settle);
          surface.style.backdropFilter = (surface.style as any).webkitBackdropFilter = frostBlur;
          if (!lightweight) settle = setTimeout(() => {
            if (surface.hidden || !visible(doc)) return;
            void apply(surface, kind).then((ok) => {
              if (!ok || signal.aborted || surface.hidden || !visible(doc)) return;
              surface.style.removeProperty('backdrop-filter');
              surface.style.removeProperty('-webkit-backdrop-filter');
            });
          }, 100);
        }
        const shaped = active.matches('.project-peek, .history-peek');
        const tail = active.matches('.history-peek:not(.is-folder-peek)') && !active.closest('.project-chats-tray') ? 6 : 0;
        if (shaped && window.bubbleOutline && outline !== sig) {
          outline = sig;
          const svg = `<svg xmlns="${NS}" width="${b.width}" height="${b.height}"><path fill="white" d="${window.bubbleOutline(b.width, b.height, tail)}"/></svg>`;
          surface.style.maskImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
          surface.style.maskSize = '100% 100%';
        } else if (!shaped) surface.style.maskImage = '';
        if (cs.clipPath !== lastClipPath) { lastClipPath = cs.clipPath; surface.style.clipPath = cs.clipPath; changed = true; }
        const opNum = materialOpacity(active);
        const opacity = String(opNum);
        if (opacity !== lastOpacity) { lastOpacity = opacity; surface.style.opacity = opacity; changed = true; }
        surface.hidden = false;
        if (!active.classList.contains('is-glass-hover')) {
          syncingRail = true;
          active.classList.add('is-glass-hover');
          syncingRail = false;
        }
        syncDividerCut(active, b, tail, opNum);
        if (changed) until = Math.max(until, performance.now() + 180);
        if (performance.now() < until && (changed || hasRailMotion(active))) raf = requestAnimationFrame(drawRail);
      };
      const kickRail = () => {
        if (!visible(doc)) return;
        until = performance.now() + 400;
        if (!raf) raf = requestAnimationFrame(drawRail);
      };
      listen(doc, 'clanker-webview-visibility', () => {
        if (visible(doc)) { if (active || rail.querySelector(selector)) kickRail(); }
        else { cancelAnimationFrame(raf); raf = 0; clearTimeout(settle); signature = ''; }
      });
      for (const type of ['pointerover', 'pointermove', 'pointerout', 'focusin', 'focusout', 'transitionrun', 'transitionend']) listen(rail, type, kickRail);
      listen(rail, 'scroll', kickRail, true);
      listen(root, 'resize', () => { if (active || rail.querySelector(selector)) kickRail(); });
      observe(new MutationObserver(() => {
        if (syncingRail || (!active && !rail.querySelector(selector))) return;
        kickRail();
      })).observe(rail, { attributes: true, attributeFilter: ['class', 'style'], subtree: true });
    }
    const dock = {
      defs,
      NS,
      encodePixels,
      revokeUrl,
      afterReveal,
      lightweight,
      signal,
      cleanup,
      observe,
      listen,
      tiles: new Map(),
      px: (area = 0) => (area > 36000 ? 1 : Math.min(2, Math.max(1, Math.ceil(root.devicePixelRatio || 1)))),
    };
    island(doc, dock);
    island(doc, dock, true);
  }

  /* Wires the dock: a fixed glass layer behind .compose-row, sized to the row (or plus room for the shadow in SVG-fused
     menu mode), redrawn from the shapes' live rectangles whenever they move. Nothing runs per frame while at rest.
     - The lower slab (!upper) is always a single rounded rect (stackShapes), so it uses a pure GPU-composited CSS slab
       (zero SVG <mask>, zero 6-blur islandLight <filter>, zero PAD=40 transparent padding) with lightweight CSS seam
       hairlines when buds are stacked above the composer.
     - The upper slab (upper) stays completely hidden (display:none, zero SVG filters, zero rAF/reads) whenever no
       .model-menu is open. When a menu opens, both modes lazily create its goo-fused SVG mask/light (the liquid neck
       into the composer) and tear them down on close; only refractive mode adds the rim refraction. */
  function island(doc, gl, upper = false) {
    const row = doc.querySelector('.compose-row');
    const hc = doc.body.classList.contains('vscode-high-contrast') || doc.body.classList.contains('vscode-high-contrast-light');
    if (!row || hc) return;
    const PAD = 40;
    const glass = doc.createElement('div');
    glass.className = `island-glass${upper ? ' island-glass-upper' : ' is-css-slab'}`;
    const prefix = upper ? 'ig-upper' : 'ig';
    glass.setAttribute('aria-hidden', 'true');
    if (upper) glass.hidden = true;
    const layer = (name: string) => { const el = doc.createElement('div'); el.className = name; glass.appendChild(el); return el; };
    const frost = layer('ig-frost'), tint = layer('ig-tint'), lighting = layer('ig-light');
    let seamsLayer: HTMLDivElement | null = null;

    // Lazily created SVG mask & 6-blur lighting — ONLY used for the fused composer + open menu (upper slab).
    let maskFilter: Element | null = null;
    let mask: Element | null = null;
    let maskGroup: Element | null = null;
    let lightSvg: SVGSVGElement | null = null;
    let lightTheme: boolean | undefined;
    let frostMasked = false;
    let tintMasked = false;

    const ensureSvg = () => {
      if (maskFilter) return;
      const maskSvg = doc.createElementNS(gl.NS, 'svg');
      maskSvg.innerHTML = islandMask(1, 1, [{ x: 0, y: 0, w: 1, h: 1, rx: 0, ry: 0 }]).replaceAll('id="f"', `id="${prefix}-silhouette-filter"`).replaceAll('url(#f)', `url(#${prefix}-silhouette-filter)`);
      maskFilter = maskSvg.querySelector('filter');
      maskGroup = maskSvg.querySelector('g');
      mask = doc.createElementNS(gl.NS, 'mask');
      mask.id = `${prefix}-silhouette`;
      mask.setAttribute('maskUnits', 'userSpaceOnUse');
      mask.setAttribute('maskContentUnits', 'userSpaceOnUse');
      mask.setAttribute('style', 'mask-type:alpha');
      mask.appendChild(maskGroup);
      gl.defs.append(maskFilter, mask);
      lightSvg = doc.createElementNS(gl.NS, 'svg');
      lightSvg.style.cssText = 'width:100%;height:100%;overflow:visible';
      lighting.appendChild(lightSvg);
      lightTheme = undefined;
    };

    const clearSvg = () => {
      if (!maskFilter) return;
      maskFilter.remove();
      mask?.remove();
      lightSvg?.remove();
      maskFilter = null;
      mask = null;
      maskGroup = null;
      lightSvg = null;
      lightTheme = undefined;
    };

    const setMask = (el: HTMLElement, value: string, composite?: string | string[]) => {
      el.style.webkitMask = value; el.style.mask = value;
      el.style.webkitMaskComposite = composite ? composite[0] : ''; el.style.maskComposite = composite ? composite[1] : '';
    };
    const clearLayerMasks = () => {
      if (frostMasked) { setMask(frost, ''); frostMasked = false; }
      if (tintMasked) { setMask(tint, ''); tintMasked = false; }
    };
    const layerMask = (url: string, x: number, y: number, w: string, h: string) => `${url} ${x}px ${y}px / ${w} ${h} no-repeat`;
    const crispSilhouette = (w: number, h: number, s) => {
      const geom = s.squircle
        ? `<path d="${squirclePath(s.x, s.y, s.w, s.h, s.rx, s.ry, Boolean(s.flat))}" fill="#000"/>`
        : `<rect x="${num(s.x)}" y="${num(s.y)}" width="${num(s.w)}" height="${num(s.h)}" rx="${num(s.rx)}" ry="${num(s.ry)}" fill="#000"/>`;
      return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${num(w)}" height="${num(h)}" viewBox="0 0 ${num(w)} ${num(h)}">${geom}</svg>`)}")`;
    };

    let lastSeamsSig = '';
    const renderCssSeams = (seams, body, light: boolean) => {
      const sSig = seams.length ? `${light}|${num(body.rx)}|${num(body.w)}|${seams.map((s) => `${num(s.y)},${num(s.o)}`).join(';')}` : '';
      if (sSig === lastSeamsSig) return;
      lastSeamsSig = sSig;
      if (!seams.length) {
        if (seamsLayer) seamsLayer.replaceChildren();
        return;
      }
      if (!seamsLayer) {
        seamsLayer = doc.createElement('div');
        seamsLayer.className = 'ig-seams';
        glass.appendChild(seamsLayer);
      }
      const stepAlpha = light ? 0.012 : 0.05;
      const inset = Math.min(body.rx, body.w / 4);
      const frag = doc.createDocumentFragment();
      for (const s of seams) {
        const step = doc.createElement('div');
        step.className = 'ig-step';
        step.style.cssText = `height:${num(Math.max(0, s.y))}px;opacity:${num(stepAlpha * s.o)};`;
        frag.appendChild(step);
      }
      for (const s of seams) {
        const seam = doc.createElement('div');
        seam.className = 'ig-seam';
        seam.style.cssText = `left:${num(inset)}px;right:${num(inset)}px;top:${num(s.y - 1)}px;opacity:${num(s.o)};`;
        frag.appendChild(seam);
      }
      seamsLayer.replaceChildren(frag);
    };

    row.parentNode.insertBefore(glass, row);
    let last = upper ? 'hidden' : '', frame = 0, silhouette = 'none', lastDockH = '', wasMenuOpen = false;
    let transcriptEl: HTMLElement | null = doc.querySelector('.transcript');
    const setDockH = (value: string) => {
      lastDockH = value;
      if (!transcriptEl || !transcriptEl.isConnected) transcriptEl = doc.querySelector('.transcript');
      (transcriptEl || doc.body).style.setProperty('--dock-h', value);
    };
    if (!upper && typeof ResizeObserver === 'function') gl.observe(new ResizeObserver((entries) => {
      const bh = entries[0]?.borderBoxSize?.[0]?.blockSize;
      const dockH = `${Math.ceil(bh != null ? bh : row.getBoundingClientRect().height)}px`;
      if (dockH !== lastDockH) setDockH(dockH);
    })).observe(row);

    const watchedChildren = new WeakSet();
    const childResize = gl.observe(new ResizeObserver(() => kick()));
    const childWatch = gl.observe(new MutationObserver(() => kick()));
    const watchChildren = () => {
      if (upper) return;
      for (const el of row.children) {
        if (watchedChildren.has(el)) continue;
        watchedChildren.add(el);
        childResize.observe(el);
        childWatch.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
      }
    };
    let cachedMenus: Element[] | null = null;
    const menusOf = () => cachedMenus || (cachedMenus = [...doc.querySelectorAll('.model-menu')]);
    const watchedMenus = new WeakSet();
    const menuResize = gl.observe(new ResizeObserver(() => kick()));
    const observeMenus = () => {
      if (!upper) return;
      for (const menu of menusOf()) {
        if (watchedMenus.has(menu)) continue;
        watchedMenus.add(menu);
        watch.observe(menu, { attributes: true, attributeFilter: ['class'] });
        menuResize.observe(menu);
      }
    };
    const watch = gl.observe(new MutationObserver((list) => {
      let bodyChanged = false;
      for (const m of list) {
        if (m.type === 'childList' && m.target === row) watchChildren();
        if (m.type === 'childList' && m.target === doc.body) { cachedMenus = null; bodyChanged = true; }
      }
      if (bodyChanged) observeMenus();
      kick();
    }));

    const radiusCache = new WeakMap<Element, { key: string; r: number }>();
    const cachedRadius = (el: HTMLElement, light: boolean) => {
      const key = `${light ? 1 : 0}|${el.className}|${el.style.borderRadius}`;
      const hit = radiusCache.get(el);
      if (hit && hit.key === key) return hit.r;
      const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      radiusCache.set(el, { key, r });
      return r;
    };

    let composerEl: HTMLElement | null = row.querySelector('.composer');

    function hideUpper() {
      wasMenuOpen = false;
      glass.classList.remove('has-menu');
      if (doc.body.classList.contains('lg-menu-open')) doc.body.classList.remove('lg-menu-open');
      if (!glass.hidden) glass.hidden = true;
      if (last === 'hidden') return;
      last = 'hidden';
      clearTimeout(settle);
      clearRim();
      clearLayerMasks();
      clearSvg();
    }

    function draw() {
      if (!composerEl || !composerEl.isConnected) composerEl = row.querySelector('.composer');

      // Fast path for upper slab: stay completely dormant when no menu is open or closing.
      if (upper) {
        observeMenus();
        const menus = menusOf();
        const anyOpenClass = menus.some((m) => m.classList.contains('is-open'));
        if (!anyOpenClass && !wasMenuOpen) {
          hideUpper();
          return;
        }
        // Phase 1 (reads): check which menus are visibly rendered.
        const light = doc.body.classList.contains('vscode-light');
        const menuEntries = [];
        for (const menu of menus) {
          const el = menu as HTMLElement;
          if (el.hidden) continue;
          const ow = el.offsetWidth, oh = el.offsetHeight;
          if (!(ow > 0 && oh > 0)) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const o = parseFloat(cs.opacity);
          if (!(o > 0.01)) continue;
          const b = el.getBoundingClientRect();
          const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, ow / 2, oh / 2);
          menuEntries.push({ b, rShown: Math.min(r, b.width / 2, b.height), o });
        }
        if (!menuEntries.length) {
          hideUpper();
          return;
        }
        wasMenuOpen = true;

        // Both modes fuse the open menu into the composer through the goo mask, so the menu keeps its liquid neck;
        // lightweight only skips the rim refraction. The SVG exists while a menu is open and is torn down on close.
        if (!composerEl || composerEl.hidden) { hideUpper(); return; }
        const cow = composerEl.offsetWidth, coh = composerEl.offsetHeight;
        if (!(cow > 0 && coh > 0)) { hideUpper(); return; }
        const anchor = composerEl.getBoundingClientRect();
        const rawComposerR = cachedRadius(composerEl, light);
        const composerR = Math.min(rawComposerR, cow / 2, coh / 2);
        const sx = anchor.width / cow, sy = anchor.height / coh;
        const foot = Math.max(6, Math.min(anchor.height - composerR, composerR + 2));
        const found = [{ left: anchor.left, top: anchor.top, w: anchor.width, h: anchor.height, rx: composerR * sx, ry: composerR * sy, o: 1, flat: false, squircle: true }];
        for (const m of menuEntries) {
          found.push({ left: m.b.left, top: m.b.top, w: m.b.width, h: m.b.height + foot, rx: m.rShown, ry: m.rShown, o: 1, flat: true, squircle: true });
        }
        let left = anchor.left, top = anchor.top, right = anchor.right, bottom = anchor.bottom;
        for (const f of found) { left = Math.min(left, f.left); top = Math.min(top, f.top); right = Math.max(right, f.left + f.w); bottom = Math.max(bottom, f.top + f.h); }
        const ox = left - PAD, oy = top - PAD, w = right - left + PAD * 2, h = bottom - top + PAD * 2;
        const shapes = found.map((f) => ({ x: f.left - ox, y: f.top - oy, w: f.w, h: f.h, rx: f.rx, ry: f.ry, o: f.o, flat: f.flat, squircle: f.squircle }));
        const sig = [ox, oy, w, h, light, ...shapes.map((s) => [s.x, s.y, s.w, s.h, s.rx, s.ry, s.o].map((n) => Math.round(n * 4) / 4).join(','))].join('|');
        // Phase 2 (writes):
        if (glass.hidden) glass.hidden = false;
        glass.classList.remove('is-css-slab');
        glass.classList.add('has-menu');
        if (!doc.body.classList.contains('lg-menu-open')) doc.body.classList.add('lg-menu-open');
        if (sig === last) return;
        last = sig;
        ensureSvg();
        const st = glass.style;
        st.transform = `translate3d(${num(ox)}px, ${num(oy)}px, 0)`;
        st.width = `${num(w)}px`; st.height = `${num(h)}px`;
        st.borderRadius = '';
        st.opacity = '';
        st.setProperty('--ig-menu-seam', `${anchor.top - oy}px`);
        for (const node of [maskFilter, mask]) {
          node.setAttribute('x', '0'); node.setAttribute('y', '0');
          node.setAttribute('width', num(w)); node.setAttribute('height', num(h));
        }
        maskGroup.innerHTML = shapeRects(shapes);
        silhouette = `url(#${prefix}-silhouette)`;
        setMask(tint, layerMask(silhouette, 0, 0, '100%', '100%')); tintMasked = true;
        setMask(frost, layerMask(silhouette, 0, 0, '100%', '100%')); frostMasked = true;
        if (lightTheme !== light) {
          lightTheme = light;
          const template = doc.createElementNS(gl.NS, 'svg');
          template.innerHTML = islandLight(w, h, shapes, light ? LIGHT_THEME_UPPER : undefined).replaceAll('id="f"', `id="${prefix}-light-filter"`).replaceAll('url(#f)', `url(#${prefix}-light-filter)`);
          lightSvg.replaceChildren(...template.firstElementChild.childNodes);
        }
        lightSvg.setAttribute('viewBox', `0 0 ${num(w)} ${num(h)}`);
        const lightFilter = lightSvg.querySelector('filter');
        lightFilter.setAttribute('width', num(w)); lightFilter.setAttribute('height', num(h));
        lightSvg.querySelector('g').innerHTML = shapeRects(shapes);
        if (!gl.lightweight) onDrawn(shapes, w, h, sig, false);
        return;
      }

      // Lower slab (!upper): Phase 1 — batch ALL DOM reads before any DOM writes.
      const light = doc.body.classList.contains('vscode-light');
      const rr = row.getBoundingClientRect();
      let composerRect: DOMRect | null = null;
      const found = [];
      for (const child of row.children) {
        const el = child as HTMLElement;
        if (el.hidden) continue;
        const b = el.getBoundingClientRect();
        if (!(b.width > 0 && b.height > 0)) continue;
        if (el === composerEl) {
          composerRect = b;
          const rawR = cachedRadius(el, light);
          const r = Math.min(rawR, b.width / 2, b.height / 2);
          found.push({ left: b.left, top: b.top, w: b.width, h: b.height, rx: r, ry: r, o: 1, flat: false });
        } else {
          const ow = el.offsetWidth, oh = el.offsetHeight;
          if (!(ow > 0 && oh > 0)) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const o = parseFloat(cs.opacity);
          const sx = b.width / ow, sy = b.height / oh;
          const r = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, ow / 2, oh / 2);
          found.push({ left: b.left, top: b.top, w: b.width, h: b.height, rx: r * sx, ry: r * sy, o, flat: false });
        }
      }
      if (!found.length) {
        if (last === 'empty') return;
        last = 'empty';
        clearTimeout(settle);
        clearRim();
        clearLayerMasks();
        renderCssSeams([], null, light);
        glass.hidden = true;
        glass.classList.add('is-refracted');
        return;
      }
      const stack = stackShapes(found.map((f) => ({ x: f.left, y: f.top, w: f.w, h: f.h, rx: f.rx, ry: f.ry, o: f.o })));
      const body = stack.body;
      const ox = body.x, oy = body.y, w = body.w, h = body.h;
      const shape = { x: 0, y: 0, w, h, rx: body.rx, ry: body.ry, o: 1, flat: false, squircle: true };
      const seamShapes = stack.seams.map((m) => ({ ...m, x: m.x - ox, y: m.y - oy }));
      const hasBuds = Boolean(composerRect && composerRect.top > oy + 1);
      const composerSeam = hasBuds ? `${num(composerRect.top - oy)}px` : '0px';
      const dockH = `${Math.ceil(rr.height)}px`;
      const sig = [
        ox, oy, w, h, body.rx, light, hasBuds, composerSeam,
        ...seamShapes.map((m) => [m.y, m.o].map((n) => Math.round(n * 4) / 4).join(';')),
      ].map((v) => typeof v === 'number' ? Math.round(v * 4) / 4 : v).join('|');

      // Phase 2 — batch ALL DOM writes (zero layout reads below this line).
      if (sig === last) {
        if (dockH !== lastDockH) setDockH(dockH);
        return;
      }
      last = sig;
      if (glass.hidden) glass.hidden = false;
      glass.classList.toggle('has-buds', hasBuds);
      const st = glass.style;
      st.transform = `translate3d(${num(ox)}px, ${num(oy)}px, 0)`;
      st.width = `${num(w)}px`;
      st.height = `${num(h)}px`;
      st.borderRadius = `${num(body.rx)}px`;
      st.setProperty('--ig-composer-seam', composerSeam);
      clearLayerMasks();
      renderCssSeams(seamShapes, shape, light);
      if (dockH !== lastDockH) setDockH(dockH);
      if (!gl.lightweight) onDrawn([shape], w, h, sig, true);
      if (!doc.body.classList.contains('lg-island')) doc.body.classList.add('lg-island');
    }

    /* Rim refraction (refractive mode only). Rest state only: while anything moves the glass is plain frosted
       and this settles in ~160ms after. Uses blob: URLs when supported and caps map density on large surfaces. */
    const tiles = gl.tiles;
    const refractions = new Map();
    const revokeEncoded = (enc) => {
      if (!enc) return;
      for (const p of enc.pieces) { gl.revokeUrl(p.map); gl.revokeUrl(p.solid); }
      for (const r of enc.rings) gl.revokeUrl(r.uri);
    };
    let rimNodes = [], rimSeq = 0;
    const tileFor = (s, px: number) => {
      const tw = Math.round(s.w) * px, th = Math.round(s.h) * px, bz = Math.min(BEZEL, Math.min(s.w, s.h) / 2) * px;
      const t = lensTile(tw, s.flat ? th + Math.ceil(bz) : th, s.rx * px, bz, tiles, Boolean(s.squircle));
      return s.flat ? { ...t, h: th } : t;
    };
    function clearRim() {
      for (const n of rimNodes) n.remove();
      rimNodes = [];
    }
    const png = (pixels: Uint8ClampedArray, w: number, h: number) => gl.encodePixels(pixels, w, h);
    async function refract(shapes, w: number, h: number, token: string, cssSlab: boolean) {
      if (gl.signal.aborted || token !== last || !row.isConnected) return;
      silhouette = cssSlab ? crispSilhouette(w, h, shapes[0]) : `url("data:image/svg+xml,${encodeURIComponent(islandMask(w, h, shapes))}")`;
      const px = gl.px(w * h);
      const cacheKey = JSON.stringify([Math.floor(w), Math.floor(h), px, shapes], (key, value) => typeof value === 'number' && key !== 'o' && key !== '2' ? Math.floor(value) : value);
      let encoded = refractions.get(cacheKey);
      if (!encoded) {
        const painted = [...shapes.filter((q) => !q.flat), ...shapes.filter((q) => q.flat)].filter((q) => !(q.o < 0.99 || q.w < 24 || q.h < 24));
        const boxes = painted.flatMap(rimBoxes);
        const pieces = [], rings = [];
        const abortCleanup = () => {
          for (const p of pieces) { gl.revokeUrl(p.map); gl.revokeUrl(p.solid); }
          for (const r of rings) gl.revokeUrl(r.uri);
        };
        for (const box of boxes) {
          if (gl.signal.aborted || token !== last) { abortCleanup(); return; }
          const { w: bw, h: bh, map, solid } = composeBox(painted, (q) => tileFor(q, px), px, box);
          const [mapUri, solidUri] = await Promise.all([png(map, bw, bh), png(solid, bw, bh)]);
          pieces.push({ map: mapUri, solid: solidUri });
        }
        for (const rect of disjointBoxes(boxes)) {
          if (gl.signal.aborted || token !== last) { abortCleanup(); return; }
          const { w: rw, h: rh, ring } = composeBox(painted, (q) => tileFor(q, px), px, rect);
          rings.push({ rect, uri: await png(ring, rw, rh) });
        }
        if (gl.signal.aborted || token !== last) { abortCleanup(); return; }
        encoded = { boxes, pieces, rings };
        if (refractions.size >= 8) {
          const oldest = refractions.keys().next().value;
          revokeEncoded(refractions.get(oldest));
          refractions.delete(oldest);
        }
        refractions.set(cacheKey, encoded);
      }
      if (gl.signal.aborted || token !== last) return;
      clearRim();
      const rings = encoded.rings.map(({ rect: [bx, by, bw, bh], uri }) => layerMask(`url("${uri}")`, bx, by, `${bw}px`, `${bh}px`));
      const more = rings.length;
      setMask(frost, [layerMask(silhouette, 0, 0, '100%', '100%'), ...rings].join(', '), ['source-out' + ', source-over'.repeat(more), 'subtract' + ', add'.repeat(more)]);
      frostMasked = true;
      for (const [index, [bx, by, bw, bh]] of encoded.boxes.entries()) {
        const id = `${prefix}-rim-${++rimSeq}`;
        const f = doc.createElementNS(gl.NS, 'filter');
        f.setAttribute('id', id);
        f.setAttribute('filterUnits', 'userSpaceOnUse'); f.setAttribute('primitiveUnits', 'userSpaceOnUse');
        f.setAttribute('color-interpolation-filters', 'sRGB');
        f.setAttribute('x', '0'); f.setAttribute('y', '0'); f.setAttribute('width', String(bw)); f.setAttribute('height', String(bh));
        f.innerHTML = `<feImage href="${encoded.pieces[index].map}" x="0" y="0" width="${bw}" height="${bh}" preserveAspectRatio="none" result="map"/>` +
          `<feDisplacementMap in="SourceGraphic" in2="map" scale="${DEPTH * 2}" xChannelSelector="R" yChannelSelector="G"/>`;
        gl.defs.appendChild(f);
        const el = doc.createElement('div');
        el.className = 'ig-rim';
        el.style.cssText = `left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px;`;
        const bd = `url(#${id}) brightness(1.06)`;
        (el.style as any).webkitBackdropFilter = bd; el.style.backdropFilter = bd;
        setMask(el, `${layerMask(`url("${encoded.pieces[index].solid}")`, 0, 0, '100%', '100%')}, ${layerMask(silhouette, -bx, -by, `${w}px`, `${h}px`)}`, ['source-in', 'intersect']);
        glass.insertBefore(el, frost);
        rimNodes.push(f, el);
      }
      glass.classList.add('is-refracted');
    }
    let settle = 0;
    gl.cleanup(() => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      clearRim();
      clearSvg();
      for (const enc of refractions.values()) revokeEncoded(enc);
      refractions.clear();
      glass.remove();
      if (!upper) (transcriptEl?.isConnected ? transcriptEl : doc.querySelector('.transcript') || doc.body).style.removeProperty('--dock-h');
    });
    function onDrawn(shapes, w: number, h: number, token: string, cssSlab: boolean) {
      clearTimeout(settle);
      glass.classList.remove('is-refracted'); // plain frost while it moves
      clearRim();
      settle = setTimeout(() => {
        const render = () => { if (visible(doc)) void refract(shapes, w, h, token, cssSlab); };
        if (doc.documentElement.hasAttribute('data-ui-loading')) gl.afterReveal(render);
        else render();
      }, 160);
    }

    // Follow motion only while an animation or transition is running, checking getAnimations() BEFORE draw()'s DOM writes
    // so it never triggers a synchronous post-write style recalculation. Typing/resizing with no active animations runs once.
    const ANIM_CHECK_EVERY = 6;
    const NON_GEOM_PROP = /^(?:color|background-color|border(?:-[a-z]+)?-color|box-shadow|outline-color|fill|stroke)$/;
    const isGeomAnim = (a) => a.playState === 'running'
      && a.effect.getTiming().iterations !== Infinity
      && !(a.transitionProperty && NON_GEOM_PROP.test(a.transitionProperty));
    let ticks = 0, activeAnims = !upper;
    function follow() {
      frame = 0;
      if (!row.isConnected || !visible(doc)) { clearTimeout(settle); return; }
      let stillMoving = false;
      if (activeAnims) {
        if (ticks++ % ANIM_CHECK_EVERY === 0) {
          const targets = upper ? menusOf() : [row, ...row.children];
          activeAnims = targets.some((el) => el.getAnimations().some(isGeomAnim));
        }
        stillMoving = activeAnims;
      }
      draw();
      if (stillMoving) frame = requestAnimationFrame(follow);
      else ticks = 0;
    }
    const kick = () => {
      if (upper && !wasMenuOpen && !menusOf().some((m) => m.classList.contains('is-open'))) return;
      if (!frame && visible(doc)) frame = requestAnimationFrame(follow);
    };
    gl.listen(doc, 'clanker-webview-visibility', () => {
      if (visible(doc)) kick();
      else {
        cancelAnimationFrame(frame); frame = ticks = 0; activeAnims = false;
        clearTimeout(settle);
        if (!gl.lightweight && !glass.classList.contains('is-refracted')) last = upper && !wasMenuOpen ? 'hidden' : '';
      }
    });
    gl.observe(new ResizeObserver(kick)).observe(row);
    if (!upper) {
      watchChildren();
      watch.observe(row, { childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    }
    watch.observe(doc.body, { attributes: true, attributeFilter: ['class'] }); // theme changes
    if (upper) {
      observeMenus();
      watch.observe(doc.body, { childList: true }); // the model menu's stage is built after this script runs
    }
    for (const type of ['animationstart', 'transitionrun', 'transitionend', 'animationend']) {
      gl.listen(doc, type, (e) => {
        if (e.propertyName && NON_GEOM_PROP.test(e.propertyName)) return;
        const t = e.target;
        const match = upper
          ? Boolean(t?.matches?.('.model-menu, .model-menu-stage'))
          : (t === row || t?.parentElement === row);
        if (!match) return;
        if (type === 'animationstart' || type === 'transitionrun') { activeAnims = true; ticks = 0; }
        kick();
      }, true);
    }
    gl.listen(root, 'resize', kick);
    kick();
  }

  const api = { stackShapes, seamMarkup, squirclePath, buildLens, buildMap, strength, KINDS, islandMask, islandLight, rimBoxes, lensTile, composeBox, disjointBoxes, BEZEL, DEPTH, RIM_FRAC };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.LiquidGlass = api;
    if (root.document) {
      let rendering;
      const go = () => {
        if (root.ClankerEffects?.enabled()) {
          rendering?.abort();
          rendering = null;
        } else if (!rendering) {
          rendering = new AbortController();
          start(rendering.signal);
        }
      };
      root.document.addEventListener('clanker-effects', go);
      root.document.readyState === 'complete' ? go() : root.document.addEventListener('DOMContentLoaded', go, { once: true });
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
