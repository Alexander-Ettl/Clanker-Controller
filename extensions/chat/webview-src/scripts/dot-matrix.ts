// <dot-matrix activity="read">: the one sign that something is at work, everywhere in the app: the status line, agent
// cards, the rail, tool rows, routines, settings. Shapes, motion, colour and clock live only in this file. A place that
// needs the sign sets `activity`, and in its own CSS at most a size, a position or a `color`.
(function () {
  'use strict';

  const dot = (x: number, y: number, r = 1.25, motion = '', delay = 0, opacity = 1) =>
    `<circle cx="${x}" cy="${y}" r="${r}"${motion ? ` class="${motion}"` : ''}${delay ? ` style="animation-delay:${delay}s"` : ''}${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`;
  const row = (y: number, delay: number) => `<g class="scan"${delay ? ` style="animation-delay:${delay}s"` : ''}>${dot(4.4, y)}${dot(8, y)}${dot(11.6, y)}</g>`;

  /** One shape and one motion per activity (core + extended live agent activities). At rest the dots still spell the shape. */
  const SHAPES: Record<string, string> = {
    working: dot(8, 3.5, 1.45, 'on') + dot(12.5, 8, 1.45, 'on', 0.4) + dot(8, 12.5, 1.45, 'on', 0.8) + dot(3.5, 8, 1.45, 'on', 1.2) + dot(8, 8, 1.05, '', 0, 0.3),
    writing: dot(4.1, 4.2, 1.25, 'on') + dot(8, 4.2, 1.25, 'on', 0.22) + dot(11.9, 4.2, 1.25, 'on', 0.44) + dot(4.1, 8, 1.25, 'on', 0.7) + dot(8, 8, 1.25, 'on', 0.92) + dot(4.1, 11.8, 1.25, '', 0, 0.45),
    read: row(4, 0) + row(8, 0.5) + row(12, 1),
    search: dot(3.5, 3.5, 1.1, '', 0, 0.35) + dot(11, 3.5, 1.1, '', 0, 0.35) + dot(3.5, 11, 1.1, '', 0, 0.35) + dot(12.4, 12.4, 1.35)
      + `<g class="orbit">${dot(6.6, 6.6, 1.75)}${dot(9.6, 9.6, 1.15, '', 0, 0.7)}</g>`,
    edit: dot(11.8, 4.2, 1.35) + dot(8.2, 7.8, 1.35) + dot(4.6, 11.4, 1.35) + dot(11.8, 11.8, 1.35, 'blink'),
    shell: dot(3.8, 4.8, 1.2) + dot(6.4, 7.6, 1.2) + dot(3.8, 10.4, 1.2) + dot(9.4, 11, 1.2, 'blink') + dot(12.4, 11, 1.2, 'blink'),
    test: dot(3.8, 8.4, 1.35, 'on') + dot(6.6, 11.2, 1.35, 'on', 0.35) + dot(9.4, 8.4, 1.35, 'on', 0.35) + dot(12.2, 5.6, 1.35, 'on', 0.7),
    web: dot(8, 3, 1.15, 'on') + dot(8, 13, 1.15, 'on') + dot(11.5, 4.5, 1.15, 'on', 0.4) + dot(4.5, 11.5, 1.15, 'on', 0.4)
      + dot(13, 8, 1.15, 'on', 0.8) + dot(3, 8, 1.15, 'on', 0.8) + dot(11.5, 11.5, 1.15, 'on', 1.2) + dot(4.5, 4.5, 1.15, 'on', 1.2) + dot(8, 8, 1.1, '', 0, 0.45),
    agent: dot(8, 3.5, 1.55, 'on') + dot(12.2, 11.6, 1.55, 'on', 0.53) + dot(3.8, 11.6, 1.55, 'on', 1.06) + dot(8, 8.4, 0.95, '', 0, 0.32),
    bridge: dot(3.2, 8, 1.65) + dot(6.6, 8, 1.1, 'on') + dot(9.4, 8, 1.1, 'on', 0.4) + dot(12.8, 8, 1.65),
    waiting: dot(4.8, 3.6, 1.15) + dot(8, 3.6, 1.15) + dot(11.2, 3.6, 1.15) + dot(8, 8, 1.35, 'blink') + dot(4.8, 12.4, 1.15, '', 0, 0.5) + dot(8, 12.4, 1.15) + dot(11.2, 12.4, 1.15, '', 0, 0.5),
    preparing: `<g class="in">${dot(4.2, 4.2, 1.35)}${dot(11.8, 4.2, 1.35)}${dot(4.2, 11.8, 1.35)}${dot(11.8, 11.8, 1.35)}</g>` + dot(8, 8, 1.1, '', 0, 0.5),
    other: dot(5.6, 5.6, 1.6, 'on') + dot(10.4, 5.6, 1.6, 'on', 0.4) + dot(10.4, 10.4, 1.6, 'on', 0.8) + dot(5.6, 10.4, 1.6, 'on', 1.2),
    // Extended engineering, hardware, workflow, and status signs (same sparse CSS language)
    git: dot(5, 3.6, 1.35) + dot(5, 8, 1.15, '', 0, 0.55) + dot(5, 12.4, 1.35) + dot(11, 5.8, 1.35, 'on') + dot(8.2, 8.8, 1.05, 'on', 0.45),
    build: dot(4.6, 11.8, 1.2) + dot(8, 11.8, 1.2) + dot(11.4, 11.8, 1.2) + dot(4.6, 8.2, 1.2, 'on') + dot(8, 8.2, 1.2, 'on', 0.25) + dot(11.4, 8.2, 1.2, 'on', 0.5) + dot(8, 4.4, 1.25, 'drop'),
    diff: dot(4.2, 4.2, 1.15, '', 0, 0.55) + dot(4.2, 8, 1.3, 'on') + dot(4.2, 11.8, 1.15, '', 0, 0.55) + dot(8, 4.2, 0.85, '', 0, 0.25) + dot(8, 8, 0.85, '', 0, 0.25) + dot(8, 11.8, 0.85, '', 0, 0.25) + dot(11.8, 4.2, 1.15, '', 0, 0.55) + dot(11.8, 8, 1.3, 'on', 0.6) + dot(11.8, 11.8, 1.15, '', 0, 0.55),
    debug: dot(8, 3.8, 1.2) + dot(8, 7.6, 1.45, 'blink') + dot(8, 11.4, 1.3) + dot(4.2, 6.2, 1.05, 'on') + dot(11.8, 6.2, 1.05, 'on') + dot(3.8, 9.6, 1.05, 'on', 0.4) + dot(12.2, 9.6, 1.05, 'on', 0.4) + dot(4.8, 12.6, 1.05, 'on', 0.8) + dot(11.2, 12.6, 1.05, 'on', 0.8),
    deploy: `<g class="rise">${dot(8, 3.6, 1.35)}${dot(5.2, 6.4, 1.2)}${dot(10.8, 6.4, 1.2)}${dot(8, 7.6, 1.2)}</g>` + dot(8, 11.4, 1.15, 'on') + dot(8, 13.4, 0.95, 'on', 0.45),
    install: `<g class="drop">${dot(8, 3.0, 1.15)}${dot(8, 6.0, 1.2)}${dot(5.2, 6.6, 1.15)}${dot(10.8, 6.6, 1.15)}${dot(8, 9.4, 1.3)}</g>` + dot(4.2, 13.0, 1.2) + dot(8, 13.0, 1.2) + dot(11.8, 13.0, 1.2),
    upload: `<g class="rise">${dot(8, 4.2, 1.25)}${dot(5.4, 6.8, 1.15)}${dot(10.6, 6.8, 1.15)}${dot(8, 8.2, 1.2)}</g>` + dot(4.2, 12.8, 1.2) + dot(8, 12.8, 1.2) + dot(11.8, 12.8, 1.2),
    delete: dot(4.6, 4.4, 1.2, 'on') + dot(8, 4.4, 1.2, 'on') + dot(11.4, 4.4, 1.2, 'on') + dot(4.6, 8, 1.2, 'on', 0.45) + dot(8, 8, 1.2, 'on', 0.45) + dot(11.4, 8, 1.2, 'on', 0.45) + dot(6.2, 12, 1.0, 'drop', 0.8) + dot(9.8, 12, 1.0, 'drop', 0.95),
    cad: dot(8, 2.8, 1.2) + dot(12.5, 5.4, 1.2, 'on') + dot(12.5, 10.6, 1.2, 'on', 0.4) + dot(8, 13.2, 1.2, 'on', 0.8) + dot(3.5, 10.6, 1.2, 'on', 1.2) + dot(3.5, 5.4, 1.2) + dot(8, 8, 1.4, 'blink'),
    fea: dot(3.2, 4.4, 1.15, '', 0, 0.55) + dot(3.2, 8, 1.35) + dot(3.2, 11.6, 1.15, '', 0, 0.55) + `<g class="flex">${dot(6.4, 8, 1.3)}${dot(9.6, 8, 1.25)}${dot(12.8, 8, 1.25)}</g>` + dot(12.8, 4.2, 1.1, 'drop'),
    pcb: dot(6.4, 6.4, 1.15) + dot(9.6, 6.4, 1.15) + dot(6.4, 9.6, 1.15) + dot(9.6, 9.6, 1.15) + dot(6.4, 2.8, 0.95, 'on') + dot(9.6, 2.8, 0.95, 'on', 0.2) + dot(13.2, 6.4, 0.95, 'on', 0.4) + dot(13.2, 9.6, 0.95, 'on', 0.6) + dot(9.6, 13.2, 0.95, 'on', 0.8) + dot(6.4, 13.2, 0.95, 'on', 1.0) + dot(2.8, 9.6, 0.95, 'on', 1.2) + dot(2.8, 6.4, 0.95, 'on', 1.4),
    image: dot(3.4, 3.4, 1.15) + dot(12.6, 3.4, 1.15) + dot(3.4, 12.6, 1.15) + dot(12.6, 12.6, 1.15) + dot(8, 5, 1.1, 'on') + dot(11, 8, 1.1, 'on', 0.4) + dot(8, 11, 1.1, 'on', 0.8) + dot(5, 8, 1.1, 'on', 1.2) + dot(8, 8, 1.25, '', 0, 0.5),
    video: dot(4.6, 3.8, 1.25, 'on') + dot(4.6, 8, 1.25, 'on') + dot(4.6, 12.2, 1.25, 'on') + dot(8.4, 5.8, 1.3, 'on', 0.35) + dot(8.4, 10.2, 1.3, 'on', 0.35) + dot(12.2, 8, 1.45, 'on', 0.7),
    voice: dot(4.2, 8, 1.3, 'on') + dot(8, 4.4, 1.25, 'on', 0.3) + dot(8, 8, 1.35) + dot(8, 11.6, 1.25, 'on', 0.3) + dot(11.8, 8, 1.3, 'on', 0.6),
    document: dot(4.0, 3.0, 1.1, '', 0, 0.7) + dot(7.8, 3.0, 1.1, '', 0, 0.7) + dot(11.6, 5.6, 1.1, '', 0, 0.7) + dot(4.0, 7.8, 1.1, '', 0, 0.65) + dot(11.6, 9.2, 1.1, '', 0, 0.65) + dot(4.0, 12.8, 1.1, '', 0, 0.7) + dot(7.8, 12.8, 1.1, '', 0, 0.7) + dot(11.6, 12.8, 1.1, '', 0, 0.7) + dot(6.8, 7.4, 1.2, 'on') + dot(9.4, 7.4, 1.2, 'on', 0.25) + dot(6.8, 10.2, 1.2, 'on', 0.65),
    chart: dot(4.2, 12.2, 1.2) + dot(8, 12.2, 1.2) + dot(11.8, 12.2, 1.2) + dot(4.2, 9.2, 1.2, 'on') + dot(8, 8.6, 1.2, 'on', 0.3) + dot(8, 5.4, 1.2, 'on', 0.55) + dot(11.8, 8.6, 1.2, 'on', 0.65) + dot(11.8, 5.4, 1.2, 'on', 0.85) + dot(11.8, 2.8, 1.2, 'on', 1.05),
    plan: dot(3.8, 4.2, 1.35, 'on') + dot(7.8, 4.2, 1.1, 'on', 0.1) + dot(11.4, 4.2, 1.1, 'on', 0.2) + dot(3.8, 8, 1.35, 'on', 0.5) + dot(7.8, 8, 1.1, 'on', 0.6) + dot(11.4, 8, 1.1, 'on', 0.7) + dot(3.8, 11.8, 1.35, 'on', 1.0) + dot(7.8, 11.8, 1.1, 'on', 1.1) + dot(11.4, 11.8, 1.1, 'on', 1.2),
    question: dot(5.6, 4.4, 1.2) + dot(8.2, 3.2, 1.2) + dot(10.8, 4.6, 1.2) + dot(9.4, 7.2, 1.2) + dot(8, 9, 1.2) + dot(8, 12.6, 1.4, 'blink'),
    memory: `<g class="in">${dot(3.4, 3.4, 1.1)}${dot(8, 2.8, 1.1)}${dot(12.6, 3.4, 1.1)}${dot(12.6, 12.6, 1.1)}${dot(8, 13.2, 1.1)}${dot(3.4, 12.6, 1.1)}</g>` + dot(8, 8, 1.75, 'breathe'),
    skill: dot(8, 8, 1.5) + dot(8, 3.2, 1.2, 'on') + dot(12.8, 8, 1.2, 'on', 0.35) + dot(8, 12.8, 1.2, 'on', 0.7) + dot(3.2, 8, 1.2, 'on', 1.05),
    queue: `<g class="scan">${dot(3.6, 4.2, 1.25)}${dot(7.2, 4.2, 1.25)}${dot(10.8, 4.2, 1.25)}</g>` + `<g class="scan" style="animation-delay:0.55s">${dot(4.8, 8, 1.15)}${dot(8.4, 8, 1.15)}${dot(12, 8, 1.15)}</g>` + `<g class="scan" style="animation-delay:1.1s">${dot(6, 11.8, 1.05)}${dot(9.6, 11.8, 1.05)}${dot(13.2, 11.8, 1.05)}</g>`,
    sync: `<g class="spin">${dot(8, 3.2, 1.35)}${dot(11.4, 4.6, 1.15, '', 0, 0.7)}${dot(12.8, 8, 0.95, '', 0, 0.35)}${dot(8, 12.8, 1.35)}${dot(4.6, 11.4, 1.15, '', 0, 0.7)}${dot(3.2, 8, 0.95, '', 0, 0.35)}</g>`,
    lock: dot(6, 4.2, 1.1) + dot(8, 3, 1.1) + dot(10, 4.2, 1.1) + dot(4.4, 7.6, 1.2) + dot(8, 7.6, 1.2) + dot(11.6, 7.6, 1.2) + dot(4.4, 11.8, 1.2) + dot(8, 10, 1.25, 'blink') + dot(8, 12.2, 1.2) + dot(11.6, 11.8, 1.2),
    people: dot(4.2, 4.4, 1.3) + dot(7.4, 4.4, 1.3) + dot(4.2, 7.2, 1.05, '', 0, 0.55) + dot(8.6, 11.6, 1.3) + dot(11.8, 11.6, 1.3) + dot(11.8, 8.8, 1.05, '', 0, 0.55) + dot(8, 8, 1.25, 'on'),
    done: dot(8, 2.4, 0.9, 'breathe', 0, 0.45) + dot(13.6, 8, 0.9, 'breathe', 0, 0.45) + dot(8, 13.6, 0.9, 'breathe', 0, 0.45) + dot(2.4, 8, 0.9, 'breathe', 0, 0.45) + dot(4.8, 8.4, 1.3) + dot(7.1, 10.7, 1.35) + dot(9.4, 8.4, 1.3) + dot(11.6, 6.2, 1.3),
    warning: dot(8, 3, 1.15) + dot(5.2, 7.6, 1.1, '', 0, 0.65) + dot(10.8, 7.6, 1.1, '', 0, 0.65) + dot(3, 12.6, 1.15) + dot(8, 12.6, 1.15) + dot(13, 12.6, 1.15) + dot(8, 6.8, 1.25, 'blink') + dot(8, 9.8, 1.25, 'blink'),
    error: dot(4, 4, 1.35) + dot(12, 4, 1.35) + dot(8, 8, 1.5, 'blink') + dot(4, 12, 1.35) + dot(12, 12, 1.35),
    quota: dot(3.8, 5.4, 1.0, 'blink') + dot(6.2, 5.4, 1.0, 'blink') + dot(5, 6.6, 1.0) + dot(3.8, 7.8, 1.0, 'blink') + dot(6.2, 7.8, 1.0, 'blink') + dot(9.8, 5.4, 1.0, 'blink') + dot(12.2, 5.4, 1.0, 'blink') + dot(11, 6.6, 1.0) + dot(9.8, 7.8, 1.0, 'blink') + dot(12.2, 7.8, 1.0, 'blink') + dot(6, 12.2, 1.0, '', 0, 0.7) + dot(8, 12.2, 1.0, '', 0, 0.7) + dot(10, 12.2, 1.0, '', 0, 0.7),
    offline: dot(3.8, 12, 1.2, '', 0, 0.45) + dot(7.6, 12, 1.2, '', 0, 0.35) + dot(7.6, 8.8, 1.2, '', 0, 0.35) + dot(11.4, 12, 1.2, '', 0, 0.28) + dot(11.4, 8.8, 1.2, '', 0, 0.28) + dot(11.4, 5.4, 1.2, '', 0, 0.28) + dot(4.2, 4.2, 1.25, 'blink') + dot(8, 8, 1.25, 'blink') + dot(11.8, 11.8, 1.25, 'blink'),
    paused: `<g class="breathe">${dot(5.4, 4.4, 1.3)}${dot(5.4, 8, 1.3)}${dot(5.4, 11.6, 1.3)}${dot(10.6, 4.4, 1.3)}${dot(10.6, 8, 1.3)}${dot(10.6, 11.6, 1.3)}</g>`,
    idle: dot(4.4, 11.8, 1.15, '', 0, 0.55) + dot(8, 11.8, 1.15, '', 0, 0.55) + dot(11.6, 11.8, 1.15, '', 0, 0.55) + dot(6.4, 7.6, 1.1, 'rise') + dot(9.8, 4.8, 1.2, 'rise', 0.55),
  };
  /** No activity means thinking; one without a shape of its own gets the neutral square. */
  const svgFor = (activity: string | null) =>
    `<svg viewBox="0 0 16 16" fill="currentColor">${SHAPES[activity || 'working'] || SHAPES.other}</svg>`;

  const STYLE = `
    :host { display: inline-block; flex: none; width: 16px; height: 16px; color: color-mix(in srgb, var(--text-primary, currentColor) 92%, transparent); }
    :host([hidden]) { display: none; }
    svg { display: block; width: 100%; height: 100%; }
    .on { animation: on 1.6s ease-in-out infinite; }
    .scan { animation: scan 1.8s ease-in-out infinite; }
    .blink { animation: blink 1.1s steps(2, end) infinite; }
    .orbit { animation: orbit 1.8s ease-in-out infinite; }
    .in { transform-origin: 8px 8px; animation: in 1.7s ease-in-out infinite; }
    .rise { animation: rise 1.5s ease-in-out infinite; }
    .drop { animation: drop 1.5s ease-in-out infinite; }
    .spin { transform-origin: 8px 8px; animation: spin 2.4s linear infinite; }
    .flex { transform-origin: 3px 8px; animation: flex 1.8s ease-in-out infinite; }
    .breathe { animation: breathe 2.2s ease-in-out infinite; }
    @keyframes on { 0%, 100% { opacity: 0.22; } 35%, 55% { opacity: 1; } }
    @keyframes scan { 0%, 100% { opacity: 0.2; } 40% { opacity: 1; } 75% { opacity: 0.25; } }
    @keyframes blink { 0%, 48%, 100% { opacity: 1; } 52%, 96% { opacity: 0.16; } }
    @keyframes orbit { 0%, 100% { transform: translate(0, 0); } 25% { transform: translate(1.4px, 0); } 50% { transform: translate(1.4px, 1.4px); } 75% { transform: translate(0, 1.4px); } }
    @keyframes in { 0%, 100% { transform: scale(1.1); opacity: 0.45; } 50% { transform: scale(0.82); opacity: 1; } }
    @keyframes rise { 0%, 100% { transform: translateY(1.2px); opacity: 0.35; } 50% { transform: translateY(-1.2px); opacity: 1; } }
    @keyframes drop { 0%, 100% { transform: translateY(-1.2px); opacity: 0.35; } 50% { transform: translateY(1.2px); opacity: 1; } }
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    @keyframes flex { 0%, 100% { transform: rotate(0deg); } 50% { transform: rotate(8deg); } }
    @keyframes breathe { 0%, 100% { opacity: 0.45; } 50% { opacity: 1; } }
    /* Reduced effects: the dots rest and the whole sign breathes, one composited layer. */
    :host-context([data-reduced-effects]) svg * { animation: none; }
    :host-context([data-reduced-effects]) svg { animation: breathe 2.4s ease-in-out infinite; }
    :host-context([data-webview-hidden]) :is(svg, svg *) { animation: none; }
    @media (prefers-reduced-motion: reduce) { svg, svg * { animation: none !important; } }
  `;

  if (typeof customElements !== 'undefined' && !customElements.get('dot-matrix')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    const page = document.documentElement;
    const resting = () => document.hidden || page.hasAttribute('data-webview-hidden') || page.hasAttribute('data-reduced-effects')
      || matchMedia('(prefers-reduced-motion: reduce)').matches;

    customElements.define('dot-matrix', class extends HTMLElement {
      static observedAttributes = ['activity'];
      private readonly view = this.attachShadow({ mode: 'open' });
      /** Seen on screen since it was attached. Only then does a new shape grow out of the old one. */
      private seen = false;

      private pin() {
        for (const motion of this.view.getAnimations()) if (motion instanceof CSSAnimation && motion.startTime !== 0) motion.startTime = 0;
      }

      constructor() {
        super();
        this.view.adoptedStyleSheets = [sheet];
        this.view.innerHTML = svgFor(this.getAttribute('activity'));
        // Every sign runs on the page's own clock, so all of them beat together and none restarts when it moves or changes.
        this.view.addEventListener('animationstart', () => {
          this.seen = true;
          this.pin();
        });
      }

      connectedCallback() { this.setAttribute('aria-hidden', 'true'); this.pin(); } // the words beside it say what is going on
      disconnectedCallback() { this.seen = false; }

      attributeChangedCallback(_name: string, before: string | null, activity: string | null) {
        if (before === activity) return;
        const from = this.seen && !resting() ? this.dots() : [];
        this.view.innerHTML = svgFor(activity);
        this.pin();
        if (from.length) this.morph(from);
      }

      /** Where the dots are right now, in the shape's own 16 × 16 units. */
      private dots() {
        const box = this.getBoundingClientRect();
        if (!box.width) return [];
        const scale = 16 / box.width;
        return [...this.view.querySelectorAll('circle')].map((circle) => {
          const rect = circle.getBoundingClientRect();
          let opacity = 1;
          for (let node: Element | null = circle; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
          return { x: (rect.x + rect.width / 2 - box.x) * scale, y: (rect.y + rect.height / 2 - box.y) * scale, r: rect.width / 2 * scale, opacity };
        });
      }

      /** Each dot flies to the nearest free place in the new shape; spare dots merge into a neighbour, missing ones split off. */
      private morph(old: Array<{ x: number; y: number; r: number; opacity: number }>) {
        const next = [...this.view.querySelectorAll('circle')].map((circle) => ({
          circle, x: circle.cx.baseVal.value, y: circle.cy.baseVal.value }));
        type Dot = { x: number; y: number };
        const distance = (a: Dot, b: Dot) => Math.hypot(a.x - b.x, a.y - b.y);
        const nearest = <T extends Dot>(to: Dot, list: T[]) => list.reduce((best, other) => (distance(to, other) < distance(to, best) ? other : best));
        const pairs = old.flatMap((a) => next.map((b) => ({ a, b, d: distance(a, b) }))).sort((p, q) => p.d - q.d);
        const source = new Map<(typeof next)[number], (typeof old)[number]>();
        const used = new Set<(typeof old)[number]>();
        for (const { a, b } of pairs) if (!used.has(a) && !source.has(b)) { used.add(a); source.set(b, a); }
        next.forEach((to, i) => {
          const start = source.get(to) || { ...nearest(to, old), r: 0.4 };
          to.circle.animate([{ cx: `${start.x}px`, cy: `${start.y}px`, r: `${start.r}px`, opacity: Math.max(start.opacity, 0.35) }, {}],
            { duration: 260, delay: i * 8, easing: 'cubic-bezier(0.34, 1.25, 0.5, 1)', fill: 'backwards' });
        });
        for (const spare of old) {
          if (used.has(spare)) continue;
          const target = nearest(spare, next);
          const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          circle.setAttribute('r', '0');
          this.view.querySelector('svg')!.append(circle);
          circle.animate([
            { cx: `${spare.x}px`, cy: `${spare.y}px`, r: `${spare.r}px`, opacity: spare.opacity },
            { cx: `${target.x}px`, cy: `${target.y}px`, r: '0.3px', opacity: 0 },
          ], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }).onfinish = () => circle.remove();
        }
      }
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { SHAPES, svgFor };
})();
