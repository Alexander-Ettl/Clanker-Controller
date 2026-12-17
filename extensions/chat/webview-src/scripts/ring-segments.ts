(function (root) {
  'use strict';
  const MAX_SEGMENTS = 4;
  const CENTER = 18;
  const RADIUS = 15;
  const GAP = 5.4;

  const point = (radius, degrees) => {
    const rad = degrees * Math.PI / 180;
    return `${(CENTER + radius * Math.cos(rad)).toFixed(3)} ${(CENTER + radius * Math.sin(rad)).toFixed(3)}`;
  };

  const RINGS = {
    outer: { radius: RADIUS, stroke: 3, trim: 3 },
    inner: { radius: 10, stroke: 3, trim: 3 },
    thick: { radius: 12.5, stroke: 8, trim: 8 },
  };

  function layout(count, radius = RADIUS, trim = 3) {
    const n = Math.max(1, Math.min(MAX_SEGMENTS, Math.floor(count) || 1));
    const slice = 360 / n;
    const gap = n === 1 ? 0 : ((GAP - 3 + trim) / radius) * (180 / Math.PI);
    const start = n === 2 ? 180 : 0;
    return Array.from({ length: n }, (_, k) => [start + k * slice + gap / 2, start + (k + 1) * slice - gap / 2]);
  }

  // SVG path of one arc, in pieces of at most 180 degrees so the large-arc flag never matters.
  function arcPath(radius, from, to) {
    const pieces = Math.max(1, Math.ceil((to - from) / 180 - 1e-9));
    let d = `M${point(radius, from)}`;
    for (let i = 1; i <= pieces; i++) d += `A${radius} ${radius} 0 0 1 ${point(radius, from + (to - from) * i / pieces)}`;
    return d;
  }

  function binding(...windows) {
    let best = null;
    for (const win of windows) {
      if (!win || !Number.isFinite(win.remaining)) continue;
      if (!best || win.remaining < best.remaining || (win.remaining === best.remaining && win.resetsAt < best.resetsAt)) best = win;
    }
    return best;
  }

  const api = { MAX_SEGMENTS, RADIUS, RINGS, layout, arcPath, binding };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ringSegments = api;
})(typeof window === 'object' ? window : globalThis);
