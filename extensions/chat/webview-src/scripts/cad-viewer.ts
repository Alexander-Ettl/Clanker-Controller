(() => {
  'use strict';

  const PRESET_VIEWS = {
    iso: { yaw: 0.58, pitch: 0.36 },
    front: { yaw: 0, pitch: 0 },
    back: { yaw: Math.PI, pitch: 0 },
    top: { yaw: 0, pitch: Math.PI / 2 - 0.01 },
    bottom: { yaw: 0, pitch: -Math.PI / 2 + 0.01 },
    right: { yaw: Math.PI / 2, pitch: 0 },
    left: { yaw: -Math.PI / 2, pitch: 0 },
  };
  // Order is the shader mode number; pbr and matcap are drawn by cad-lookdev.ts (WebGL2).
  const RENDER_MODES = ['studio', 'clay', 'xray', 'wireframe', 'hairline', 'cartoon', 'pbr', 'matcap', 'technical'];
  const MODE_LABELS = { studio: 'Studio', clay: 'Clay', xray: 'X-Ray', wireframe: 'Wireframe', hairline: 'Hairline', cartoon: 'Cartoon', technical: 'Technical', pbr: 'Materials', matcap: 'MatCap' };
  const isLineMode = (mode) => mode === 'hairline' || mode === 'cartoon' || mode === 'technical';
  const cadSvg = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const CAD_ICONS = {
    studio: cadSvg('<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" stroke="none" opacity="0.28"/><path d="M5.6 5.6a3 3 0 0 1 3-1"/>'),
    clay: cadSvg('<circle cx="8" cy="8" r="5.5" fill="currentColor" fill-opacity="0.18"/>'),
    xray: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z" stroke-dasharray="2 1.5"/><path d="M8 2.2v11.6M2.8 5 8 7.8 13.2 5" opacity="0.55"/>'),
    wireframe: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z"/><path d="M2.8 5 8 7.8 13.2 5M8 7.8v6"/>'),
    hairline: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z" fill="currentColor" fill-opacity="0.08" stroke-width="1.25"/><path d="M2.8 5 8 7.8 13.2 5M8 7.8v6" stroke-width="1.05"/>'),
    isometric: cadSvg('<path d="M8 2.2 13 5v6l-5 2.8L3 11V5z"/><path d="M3 5 8 7.8 13 5M8 7.8v6" opacity="0.7"/>'),
    perspective: cadSvg('<path d="M4.2 3.2h7.6l1.8 9.6H2.4z"/><path d="M5.6 3.2 4.6 12.8M10.4 3.2l1 9.6M3.4 7.8h9.2" opacity="0.65"/>'),
    design: cadSvg('<path d="M2 4h3m3 0h6M2 8h7m3 0h2M2 12h2m3 0h7"/><circle cx="6.5" cy="4" r="1.5"/><circle cx="10.5" cy="8" r="1.5"/><circle cx="5.5" cy="12" r="1.5"/>'),
    technical: cadSvg('<path d="M2 5 8 2l6 3v6l-6 3-6-3zM2 5l6 3 6-3M8 8v6"/><path d="M8 8l6-3v6l-6 3z" fill="currentColor" fill-opacity=".5"/>'),
    cartoon: cadSvg('<path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5z" fill="currentColor" fill-opacity="0.08" stroke-width="2.15"/><path d="M2.8 5 8 7.8 13.2 5M8 7.8v6" stroke-width="1.0"/>'),
    orbit: cadSvg('<path d="M10.8 4.4C10.1 2.7 9.1 1.8 8 1.8c-1.8 0-3.2 2.8-3.2 6.2s1.4 6.2 3.2 6.2c1.1 0 2.1-.9 2.8-2.6" opacity="0.62"/><path d="M10.8 10.4c2-.5 3.4-1.4 3.4-2.4 0-1.6-2.8-2.9-6.2-2.9S1.8 6.4 1.8 8c0 1.4 2.1 2.6 5.1 2.8"/><path d="M5.4 9.2 7.2 10.8 5.4 12.4"/>'),
    brush: cadSvg('<path d="M11.8 2.4a1.5 1.5 0 0 1 2.1 2.1l-6 6-2.8.7.7-2.8z"/><path d="M5.4 10.9c-1.4.2-2.2 1-2.4 2.4 1.6.2 2.9-.3 3.4-1.5"/>'),
    fill: cadSvg('<path d="m2.8 8.4 4.7-4.7 4.4 4.4-4.7 4.7a1.5 1.5 0 0 1-2.1 0L2.8 10.5a1.5 1.5 0 0 1 0-2.1z"/><path d="M6.2 2.4 7.5 3.7"/><path d="M13.2 10.2c.8 1 .8 2.2 0 2.7a1.2 1.2 0 0 1-1.7 0c-.8-.5-.8-1.7 0-2.7l.85-1.1z" fill="currentColor" stroke="none"/>'),
    eraser: cadSvg('<path d="m6.5 13 6.2-6.2a1.4 1.4 0 0 0 0-2l-2-2a1.4 1.4 0 0 0-2 0L2.5 9a1.4 1.4 0 0 0 0 2l2 2h9"/><path d="m6.2 5.3 4.5 4.5"/>'),
    measure: cadSvg('<path d="M2.5 10.8 10.8 2.5l2.7 2.7-8.3 8.3z"/><path d="m8.8 4.5 1.2 1.2M6.8 6.5 8 7.7M4.8 8.5 6 9.7"/>'),
    paint: cadSvg('<path d="M2.2 5.4A1.5 1.5 0 0 1 3.7 3.9h1.4l.9-1.4h4l.9 1.4h1.4a1.5 1.5 0 0 1 1.5 1.5v6.4a1.5 1.5 0 0 1-1.5 1.5H3.7a1.5 1.5 0 0 1-1.5-1.5z"/><circle cx="8" cy="8.6" r="2.4"/>'),
    fit: cadSvg('<path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3"/>'),
    region: cadSvg('<rect x="2.5" y="3" width="11" height="10" rx="1.5" stroke-dasharray="2.4 1.8"/>'),
    assembly: cadSvg('<path d="M8 2.2 13.2 5 8 7.8 2.8 5z"/><path d="M2.8 8 8 10.8 13.2 8M2.8 11 8 13.8 13.2 11"/>'),
    subassembly: cadSvg('<path d="M8 2.1 12.8 4.7v5.6L8 12.9 3.2 10.3V4.7z"/><path d="M3.2 4.7 8 7.3l4.8-2.6M8 7.3v5.6" opacity="0.72"/><path d="M8 2.1 12.8 4.7 8 7.3 3.2 4.7z" fill="currentColor" stroke="none" opacity="0.22"/>'),
    chevron: cadSvg('<path d="m4.5 6.5 3.5 3.5 3.5-3.5"/>'),
    chevronRight: cadSvg('<path d="m6 4.2 3.8 3.8L6 11.8"/>'),
    section: cadSvg('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M8 1.4v13.2"/><path d="M2.5 6.6 6.6 2.5M2.5 10.6 8 5.1M5 13.5l3-3" stroke-width="1.1"/>'),
    explode: cadSvg('<rect x="5.6" y="1.6" width="7.6" height="2.9" rx="0.9"/><rect x="5.6" y="6.55" width="7.6" height="2.9" rx="0.9" fill="currentColor" fill-opacity="0.22"/><rect x="5.6" y="11.5" width="7.6" height="2.9" rx="0.9"/><path d="M2.6 4.2v7.6M1.3 5.5l1.3-1.3 1.3 1.3M1.3 10.5l1.3 1.3 1.3-1.3"/>'),
    pbr: cadSvg('<circle cx="8" cy="8" r="5.5"/><path d="M3.2 10.6a5.5 5.5 0 0 0 9.6 0C10.8 9 8.6 11.6 3.2 10.6z" fill="currentColor" stroke="none" opacity="0.34"/><circle cx="6" cy="5.7" r="1.1" fill="currentColor" stroke="none"/>'),
    matcap: cadSvg('<circle cx="8" cy="8" r="5.5"/><path d="M4.4 6.4C5 4.9 6.4 4.1 7.9 4.1"/><path d="M12.4 9.4c-.7 1.6-2.2 2.6-4 2.7" opacity="0.5"/>'),
    inspect: cadSvg('<path d="M3 13.2V8.6M6.4 13.2V5.2M9.8 13.2V9.8M13.2 13.2V3"/>'),
    build: cadSvg('<path d="M2.6 4.2h10.8v8.6H2.6z"/><path d="M2.6 7.4h10.8M6.6 7.4v5.4M5 2.4v1.8M11 2.4v1.8"/>'),
    physics: cadSvg('<path d="M8 2.2 12.6 4.6v4.8L8 11.8 3.4 9.4V4.6z" fill="currentColor" fill-opacity="0.16"/><path d="M3.4 4.6 8 7l4.6-2.4M8 7v4.8"/><path d="M2.2 13.8h11.6" stroke-dasharray="2 1.5"/>'),
    snapshots: cadSvg('<path d="M4.2 2.4h7.6v11.2L8 10.7l-3.8 2.9z"/>'),
    program: cadSvg('<path d="M5.9 1.9h4.2v5L8 9.6 5.9 6.9z" fill="currentColor" fill-opacity="0.24"/><path d="M1.8 13.4h2.4c1.4 0 1.4-2.6 3.8-2.6s2.4 2.6 3.8 2.6h2.4"/>'),
    layers: cadSvg('<path d="M2.6 12.8h10.8M2.6 9.9h10.8M4.2 7h7.6M5.8 4.1h4.4"/>'),
    look: cadSvg('<circle cx="8" cy="8" r="2.7"/><path d="M8 1.7v1.6M8 12.7v1.6M1.7 8h1.6M12.7 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/>'),
    points: cadSvg('<g fill="currentColor" stroke="none"><circle cx="4" cy="4.4" r="1.1"/><circle cx="8.6" cy="3.2" r="1.1"/><circle cx="12.4" cy="6" r="1.1"/><circle cx="6.4" cy="7.8" r="1.1"/><circle cx="10.4" cy="9.6" r="1.1"/><circle cx="3.8" cy="11.4" r="1.1"/><circle cx="8" cy="12.8" r="1.1"/></g>'),
    compare: cadSvg('<path d="M8 1.6v12.8"/><path d="M6.2 3.8H2.6v8.4h3.6"/><path d="M9.8 3.8h3.6v8.4H9.8z" fill="currentColor" fill-opacity="0.24"/>'),
    motion: cadSvg('<path d="M4.4 3.2v6.2l5-3.1z" fill="currentColor" fill-opacity="0.24"/><path d="M1.8 12.6h12.4M10.6 10.9v3.4"/>'),
    'motion-restart': cadSvg('<path d="M4 3.4v9.2"/><path d="M12.4 3.6 6.2 8l6.2 4.4z" fill="currentColor"/>'),
    'motion-prev': cadSvg('<path d="M10 3.8 5.4 8l4.6 4.2"/>'),
    'motion-next': cadSvg('<path d="M6 3.8 10.6 8 6 12.2"/>'),
    'motion-play': cadSvg('<path d="M5 3.1v9.8L12.8 8z" fill="currentColor"/>'),
    'motion-pause': cadSvg('<path d="M5.4 3.6v8.8M10.6 3.6v8.8" stroke-width="2.4"/>'),
    'motion-loop': cadSvg('<path d="M3 8.6V7a2.6 2.6 0 0 1 2.6-2.6h6.6M10.4 2.4l2 2-2 2"/><path d="M13 7.4V9a2.6 2.6 0 0 1-2.6 2.6H3.8M5.6 13.6l-2-2 2-2"/>'),
    'motion-pingpong': cadSvg('<path d="M2.4 8h11.2M4.8 5.4 2.2 8l2.6 2.6M11.2 5.4 13.8 8l-2.6 2.6"/>'),
    'motion-reverse': cadSvg('<path d="M13.6 8H3M6.4 4.2 2.6 8l3.8 3.8"/>'),
    'motion-once': cadSvg('<path d="M2.4 8h8.4M7.6 4.6 11 8l-3.4 3.4M13.4 3.8v8.4"/>'),
    'motion-fly': cadSvg('<path d="M13.8 2.4 1.9 6.9l4.6 2.2 2.2 4.6z" fill="currentColor" fill-opacity="0.2"/><path d="M6.5 9.1 13.8 2.4"/>'),
    'motion-record': cadSvg('<circle cx="8" cy="8" r="5.6"/><circle cx="8" cy="8" r="2.7" fill="currentColor" stroke="none"/>'),
    'motion-key': cadSvg('<path d="M6.4 3.4 11 8l-4.6 4.6L1.8 8z" fill="currentColor" fill-opacity="0.2"/><path d="M12.6 2v4.4M10.4 4.2h4.4"/>'),
    'motion-send': cadSvg('<path d="M2.4 4.6A1.6 1.6 0 0 1 4 3h8a1.6 1.6 0 0 1 1.6 1.6v4.8A1.6 1.6 0 0 1 12 11H7.4l-3 2.6V11H4a1.6 1.6 0 0 1-1.6-1.6z"/><path d="M8 9V5.2M6.2 6.8 8 5l1.8 1.8"/>'),
    'motion-export': cadSvg('<path d="M8 10V2.4M5.2 5 8 2.2 10.8 5"/><path d="M3 9.4v2.8a1.4 1.4 0 0 0 1.4 1.4h7.2a1.4 1.4 0 0 0 1.4-1.4V9.4"/>'),
    'motion-close': cadSvg('<path d="m4 4 8 8M12 4l-8 8"/>'),
    eye: cadSvg('<path d="M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4z"/><circle cx="8" cy="8" r="1.8"/>'),
    eyeOff: cadSvg('<path d="M2.2 2.2l11.6 11.6M6.5 4.2A6.8 6.8 0 0 1 8 4c4 0 6.4 4 6.4 4a11 11 0 0 1-2.2 2.5M4.1 5.6A11 11 0 0 0 1.6 8s2.4 4 6.4 4c1 0 2-.2 2.8-.6"/>'),
    isolate: cadSvg('<circle cx="8" cy="8" r="5.4" stroke-dasharray="2.4 2"/><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/>'),
    blender: '<svg viewBox="0 0 1800 1499.9999" fill="currentColor" aria-hidden="true"><g id="g2" clip-rule="evenodd" enable-background="new" fill="currentColor" stroke-linejoin="round" stroke-miterlimit="1.41421" transform="matrix(28.215572 0 0 28.232947 -5925.9322 10252.77)"><path id="path1" d="m243.08267-333.67977c.106-1.891 1.032-3.557 2.429-4.738 1.37-1.16 3.214-1.869 5.226-1.869 2.01 0 3.854.709 5.225 1.869 1.396 1.181 2.322 2.847 2.429 4.736.106 1.943-.675 3.748-2.045 5.086-1.397 1.361-3.384 2.215-5.609 2.215s-4.216-.854-5.612-2.215c-1.371-1.338-2.15-3.143-2.043-5.084z" fill="currentColor"/><path id="path2" d="m230.94-329.894c.013.74.249 2.178.603 3.301.744 2.377 2.006 4.576 3.762 6.514 1.802 1.992 4.021 3.592 6.584 4.728 2.694 1.193 5.613 1.801 8.645 1.796 3.027-.004 5.946-.624 8.64-1.826 2.563-1.147 4.78-2.754 6.579-4.747 1.755-1.946 3.015-4.149 3.761-6.526.375-1.201.612-2.42.707-3.643.093-1.205.054-2.412-.117-3.618-.334-2.35-1.147-4.555-2.399-6.565-1.145-1.847-2.621-3.464-4.376-4.825l.004-.003-17.711-13.599c-.016-.012-.029-.025-.046-.036-1.162-.892-3.116-.889-4.394.005-1.292.904-1.44 2.399-.29 3.342l-.005.005 7.387 6.01506-22.515.024h-.03c-1.861.002-3.65 1.21494-4.004 2.75794-.364 1.572.9 2.876 2.835 2.883l-.003.007 11.412-.022-20.364 15.631c-.026.019-.054.039-.078.058-1.921 1.471-2.542 3.917-1.332 5.465 1.228 1.574 3.839 1.577 5.78.009l11.114-9.096s-.162 1.228-.149 1.965zm28.79015 4.112c-2.29 2.333-5.496 3.656-8.965 3.663-3.474.006-6.68-1.305-8.97-3.634-1.119-1.135-1.941-2.441-2.448-3.832-.497-1.367-.69-2.818-.562-4.282.121-1.431.547-2.796 1.227-4.031.668-1.214 1.588-2.311 2.724-3.239 2.226-1.814 5.06-2.796 8.024-2.8 2.967-.004 5.799.969 8.027 2.777 1.134.924 2.053 2.017 2.721 3.229.683 1.234 1.106 2.594 1.232 4.029.126 1.462-.067 2.911-.564 4.279-.508 1.395-1.327 2.701-2.446 3.841z"/></g></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/></svg>',
  };
  const VIEWCUBE_FACES = [
    { id: 'front', label: 'FRONT', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], yaw: 0, pitch: 0 },
    { id: 'back', label: 'BACK', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1], yaw: Math.PI, pitch: 0 },
    { id: 'right', label: 'RIGHT', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], yaw: Math.PI / 2, pitch: 0 },
    { id: 'left', label: 'LEFT', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1], yaw: -Math.PI / 2, pitch: 0 },
    { id: 'top', label: 'TOP', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], yaw: 0, pitch: Math.PI / 2 - 0.01 },
    { id: 'bottom', label: 'BOT', n: [0, 0, -1], u: [1, 0, 0], v: [0, -1, 0], yaw: 0, pitch: -Math.PI / 2 + 0.01 },
  ];
  const VIEWCUBE_CORNERS = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        VIEWCUBE_CORNERS.push({
          id: `iso:${sx},${sy},${sz}`,
          p: [sx, sy, sz],
          yaw: Math.atan2(sx, -sy),
          pitch: Math.asin(sz / Math.sqrt(3)),
        });
      }
    }
  }
  const PAINT_SWATCHES = [
    { hex: '#d8c61c', name: 'yellow' },
    { hex: '#1f9d97', name: 'teal' },
    { hex: '#ff6a38', name: 'orange' },
    { hex: '#ef4444', name: 'red' },
    { hex: '#3b82f6', name: 'blue' },
    { hex: '#22c55e', name: 'green' },
    { hex: '#3d434d', name: 'charcoal' },
    { hex: '#e5e7eb', name: 'white' },
  ];

  interface CadSectionPlane {
    n: number[];
    d: number;
  }

  interface CadSectionState {
    on: boolean;
    axis: string;
    sign: number;
    offset: number;
    ready: boolean;
    plane?: CadSectionPlane | null;
    /** Extra cuts for a quarter (1) or corner (2) section; only the shared wedge is removed. */
    also?: { axis: string; sign: number; offset: number }[];
  }

  interface CadOrientationState {
    source?: string;
    program?: any;
    reason?: string;
    confidence?: number;
  }

  interface CadCaptureOptions {
    scale?: number;
    noOverlay?: boolean;
    cropToContent?: boolean;
    cropPad?: number;
    lineWidth?: number;
    fit?: 'all' | 'selection' | string;
    margin?: number;
    zoom?: number;
    /** Keep the WebGL context for the next capture (video frames). */
    keepRenderer?: boolean;
    /** Return the canvas instead of a PNG; `labels` burns the timeline's arrows, scale and caption into it. */
    film?: boolean;
    labels?: boolean;
  }

  interface CadSectionOptions {
    plane?: CadSectionPlane | null;
    axis?: string;
    offset?: number;
    sign?: number;
    cuts?: number;
  }

  interface CadExplodeOptions {
    axis?: string;
    recomputeAxis?: boolean;
    amount?: number;
    instant?: boolean;
    replay?: boolean;
    duration?: number;
  }

  interface CadAxisPillsOptions {
    ariaLabel?: string;
    hintLabel?: string;
    hintTitle?: (axis: string) => string;
  }

  interface CadViewportApi {
    element: HTMLElement;
    ready: Promise<ClankerCadScene | null>;
    captureView: (reqW?: number, reqH?: number, options?: CadCaptureOptions) => Promise<any>;
    metadata: () => any;
    dispose: () => void;
    isDisposed: () => boolean;
    pickReviewPoint: (clientX: number, clientY: number) => any;
    clearReviewPoint: () => void;
    setTool: (tool: string) => void;
    animateView: (targetSpec: any) => void;
    setSection: (on: boolean, opts?: CadSectionOptions) => void;
    setExplode: (on: boolean, opts?: CadExplodeOptions) => void;
    setUpAxis: (axis: string, opts?: { keepSource?: boolean }) => void;
    applyAutoOrient: (opts?: { animate?: boolean }) => any;
    syncProgramOrientations: () => void;
    syncStyleProjections: () => void;
    setRenderMode: (mode: string) => void;
    setProfile: (id: string, opts?: { persist?: boolean }) => void;
    setLook: (patch: Record<string, any>) => void;
    loadDesign: (spec: unknown) => void;
    runCheck: (kind: string, opts?: Record<string, any>) => Promise<any>;
    setPrevious: (scene: ClankerCadScene | null) => void;
    setCompare: (mode: string | null) => Promise<any>;
    report: (densities?: [string, number | string][] | null) => any;
    setMotion: (clip: number, time: number) => void;
    /** Opens the timeline with a checked motion document, or with a ready-made track. */
    loadMotion: (doc: unknown) => void;
    presetMotion: (type: string, opts?: Record<string, any>) => void;
    seekMotion: (time: number) => void;
    motionDoc: () => any;
    motionGlb: () => Uint8Array | null;
    checkMotion: (opts?: Record<string, any>) => Promise<any>;
    closeMotion: () => void;
    saveView: (label?: string) => any;
    getScene: () => ClankerCadScene | null;
    setProjection: (proj: string, opts?: { persist?: boolean; styleKey?: string | null }) => void;
    setCompact: (next: boolean) => void;
    setHooks: (nextHooks: Record<string, any>) => void;
    resize: () => void;
    undo: () => void;
    redo: () => void;
    getVisibleBounds: () => any;
    getAutoView: () => any;
    getCamera: () => any;
    get2DStats: () => any;
    state: Record<string, any>;
  }

  const sceneCache = new Map<string, Promise<ClankerCadScene>>();
  const activeViewports = new Set<CadViewportApi>();
  /** Current and previous geometry per file, so a model an agent just rewrote can be compared with what it replaced. */
  const revisions = new Map<string, { current: ClankerCadScene; previous: ClankerCadScene | null }>();
  function noteRevision(key: string, scene: ClankerCadScene): ClankerCadScene | null {
    if (!key || scene.mode !== '3d' || !scene.triParts.length || scene.triParts.length > 1500000) return null;
    const known = revisions.get(key), a = known?.current.positions, b = scene.positions;
    const same = known && (known.current === scene || floatsEqual(a, b));
    const previous = same ? known.previous : known?.current || null;
    revisions.delete(key);
    revisions.set(key, { current: scene, previous });
    if (revisions.size > 4) revisions.delete(revisions.keys().next().value);
    return previous;
  }
  let activeKeyboardViewport: HTMLElement | null = null;
  const assetRoot = new URL('.', (document.currentScript as HTMLScriptElement | null)?.src || document.baseURI);
  const importWorkerUrls = new Map<string, Promise<string>>();
  const importerSources = new Map<string, Promise<string[]>>();
  let importerFingerprint: Promise<string> | null;
  let sceneCacheReqSeq = 0;
  const occtWasmAssets = new Map<string, Promise<{ wasmUrl: string; wasmBinary: Uint8Array; wasmModule: WebAssembly.Module | null }>>();
  let vendorAssetReqSeq = 0;
  let optimizedKernelFailed = false;

  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string | null): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function bytesEqual(a: Uint8Array, b: Uint8Array) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function floatsEqual(a: Float32Array, b: Float32Array) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; // NaN never equal: re-upload, harmless
    return true;
  }

  function formatNum(n, digits = 3) {
    if (!Number.isFinite(n)) return '0';
    return n.toFixed(digits);
  }

  function formatBounds(bounds, is2d) {
    const [dx, dy, dz] = bounds.size;
    const f = (n) => (Math.abs(n) >= 100 ? n.toFixed(1) : Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(3)).replace(/\.?0+$/, '') || '0';
    return is2d ? `${f(dx)} × ${f(dy)}` : `${f(dx)} × ${f(dy)} × ${f(dz)}`;
  }

  function parseHexRgb01(hex) {
    const clean = String(hex || '#cfd5de').replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const n = parseInt(full, 16);
    if (!Number.isFinite(n)) return [0.81, 0.84, 0.87];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  // Every frame maps each part's colour through here; memoize (frozen: callers only read).
  const rgbMemo = new Map<string, readonly number[]>();
  function hexToRgb01(hex) {
    const k = String(hex ?? '');
    let rgb = rgbMemo.get(k);
    if (!rgb) {
      if (rgbMemo.size > 4096) rgbMemo.clear();
      rgb = Object.freeze(parseHexRgb01(hex));
      rgbMemo.set(k, rgb);
    }
    return rgb as number[];
  }


  function colorName(hex) {
    const lo = String(hex || '').toLowerCase();
    return PAINT_SWATCHES.find((s) => s.hex === lo)?.name || lo || 'paint';
  }

  function ensureOcctWasmUri(): Promise<string> {
    const mediaBase = window.CLANKER_LAZY_ASSETS?.mediaRoot || assetRoot;
    const fallbackUrl = window.__CLANKER_OCCT_WASM__ || new URL('vendor/occt/occt-import-js.wasm', mediaBase).href;
    if (typeof window.acquireVsCodeApi !== 'function') return Promise.resolve(fallbackUrl);
    let api;
    try { api = window.acquireVsCodeApi(); } catch { return Promise.resolve(fallbackUrl); }
    if (!api || typeof api.postMessage !== 'function') return Promise.resolve(fallbackUrl);
    const requestId = `occt-${Date.now()}-${++vendorAssetReqSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMessage);
        reject(new Error('Timed out waiting for STEP/IGES CAD kernel download.'));
      }, 90000);
      function onMessage(event) {
        const msg = event?.data;
        if (!msg || msg.type !== 'vendorAssetReady' || msg.requestId !== requestId) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        if (msg.ok && msg.uri) resolve(msg.uri);
        else reject(new Error(msg.error || 'STEP/IGES CAD kernel unavailable.'));
      }
      window.addEventListener('message', onMessage);
      api.postMessage({ type: 'ensureVendorAsset', requestId, asset: 'occt' });
    });
  }

  // Fetch the OCCT WASM binary on the main webview thread so VS Code's webview
  // resource loader intercepts it (blob: workers bypass the webview service worker).
  function loadOcctWasm(fast: ClankerFastOcctManifest | null) {
    const key = fast?.wasmSha256 || 'stock';
    const current = occtWasmAssets.get(key);
    if (current) return current;
    const mediaBase = window.CLANKER_LAZY_ASSETS?.mediaRoot || assetRoot;
    const uri = fast
      ? Promise.resolve(new URL('vendor/occt-fast/occt-import-js.wasm', mediaBase).href)
      : ensureOcctWasmUri();
    const load = uri.then(async (wasmUrl) => {
      const response = await fetch(wasmUrl, fast ? { signal: AbortSignal.timeout(10000) } : undefined);
      if (!response.ok) throw new Error(`CAD kernel unavailable (${response.status})`);
      const buffer = await response.arrayBuffer();
      if (fast && toHex(await crypto.subtle.digest('SHA-256', buffer)) !== fast.wasmSha256) {
        throw new Error('Optimized STEP kernel failed integrity validation.');
      }
      const bytes = new Uint8Array(buffer);
      if (bytes.length < 4 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
        throw new Error('CAD kernel returned invalid WebAssembly data.');
      }
      // One compiled module for every import worker: fresh workers fed raw bytes recompile at the baseline
      // tier each time, a shared module keeps the optimized code (repeat imports ~70% faster on small STEP).
      const wasmModule = await WebAssembly.compile(bytes).catch(() => null);
      return { wasmUrl, wasmBinary: bytes, wasmModule };
    }).catch((error) => {
      occtWasmAssets.delete(key);
      throw error;
    });
    occtWasmAssets.set(key, load);
    return load;
  }

  function loadImporterSources(fast: ClankerFastOcctManifest | null = null): Promise<string[]> {
    const key = fast?.jsSha256 || 'stock';
    const current = importerSources.get(key);
    if (current) return current;
    const mediaBase = window.CLANKER_LAZY_ASSETS?.mediaRoot || assetRoot;
    const occtDir = fast ? 'occt-fast' : 'occt';
    const load = Promise.all([
      { label: 'cad-parsers.js', url: window.CLANKER_LAZY_ASSETS?.cadParsers || new URL('cad-parsers.js', assetRoot).href },
      { label: 'vendor/meshoptimizer/meshopt_simplifier.js', url: new URL('vendor/meshoptimizer/meshopt_simplifier.js', mediaBase).href },
      { label: 'occt-import-js.js', url: new URL(`vendor/${occtDir}/occt-import-js.js`, mediaBase).href, sha256: fast?.jsSha256 },
      { label: 'cad-import-worker.js', url: window.CLANKER_LAZY_ASSETS?.cadImportWorker || new URL('cad-import-worker.js', assetRoot).href },
    ].map(async ({ label, url, sha256 }) => {
      const response = await fetch(url, sha256 ? { signal: AbortSignal.timeout(10000) } : undefined);
      if (!response.ok) throw new Error(`CAD import component unavailable: ${label}`);
      if (!sha256) return response.text();
      const bytes = await response.arrayBuffer();
      if (toHex(await crypto.subtle.digest('SHA-256', bytes)) !== sha256) throw new Error('Optimized STEP loader failed integrity validation.');
      return new TextDecoder().decode(bytes);
    })).catch(error => {
      importerSources.delete(key);
      throw error;
    });
    importerSources.set(key, load);
    return load;
  }

  let lightWorkerPool: { worker: Worker; timer: ReturnType<typeof setTimeout> | null } | null = null;
  let lightWorkerUrlPromise: Promise<string> | null = null;

  function loadLightImporterUrl(): Promise<string> {
    if (lightWorkerUrlPromise) return lightWorkerUrlPromise;
    const mediaBase = window.CLANKER_LAZY_ASSETS?.mediaRoot || assetRoot;
    lightWorkerUrlPromise = Promise.all([
      { label: 'cad-parsers.js', url: window.CLANKER_LAZY_ASSETS?.cadParsers || new URL('cad-parsers.js', assetRoot).href },
      { label: 'vendor/meshoptimizer/meshopt_simplifier.js', url: new URL('vendor/meshoptimizer/meshopt_simplifier.js', mediaBase).href },
      { label: 'cad-import-worker.js', url: window.CLANKER_LAZY_ASSETS?.cadImportWorker || new URL('cad-import-worker.js', assetRoot).href },
    ].map(async ({ label, url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`CAD import component unavailable: ${label}`);
      return response.text();
    })).then(sources => URL.createObjectURL(new Blob([sources.join('\n')], { type: 'text/javascript' }))).catch(error => {
      lightWorkerUrlPromise = null;
      throw error;
    });
    return lightWorkerUrlPromise;
  }

  async function importScene(body: ReadableStream<Uint8Array> | ArrayBuffer, name: string, formatOverride?: string, wantCacheBytes = false, fast: ClankerFastOcctManifest | null = null, meshTolerance = 0): Promise<{ scene: ClankerCadScene; cacheBytes: Uint8Array | null }> {
    const mediaBase = window.CLANKER_LAZY_ASSETS?.mediaRoot || assetRoot;
    const ext = (formatOverride || name.split('.').at(-1) || '').replace(/^\./, '').toLowerCase();
    const needsOcct = /^(stp|step|igs|iges)$/.test(ext);

    let worker: Worker;
    let occtAsset: { wasmUrl: string; wasmBinary: Uint8Array; wasmModule: WebAssembly.Module | null } | null = null;
    let pooled = false;
    if (!needsOcct && !fast) {
      if (lightWorkerPool) {
        worker = lightWorkerPool.worker;
        if (lightWorkerPool.timer) clearTimeout(lightWorkerPool.timer);
        lightWorkerPool = null;
        pooled = true;
      } else {
        const lightUrl = await loadLightImporterUrl();
        worker = new Worker(lightUrl, { type: 'module' });
        pooled = true;
      }
    } else {
      const workerKey = fast?.jsSha256 || 'stock';
      let workerUri = importWorkerUrls.get(workerKey);
      if (!workerUri) {
        workerUri = loadImporterSources(fast).then(sources => URL.createObjectURL(new Blob([sources.join('\n')], { type: 'text/javascript' }))).catch(error => {
          importWorkerUrls.delete(workerKey);
          throw error;
        });
        importWorkerUrls.set(workerKey, workerUri);
      }
      const [workerUrl, loadedOcct] = await Promise.all([workerUri, loadOcctWasm(fast)]);
      occtAsset = loadedOcct;
      worker = new Worker(workerUrl, { type: 'module' });
    }
    let watchdog: ReturnType<typeof setTimeout>;
    let onHide: (()=>void)|undefined;
    let failed = false;
    try {
      return await new Promise((resolve, reject) => {
        if(fast){
          watchdog=setTimeout(()=>reject(new Error('Optimized STEP import timed out.')),90000);
          onHide=()=>reject(new DOMException('CAD preview closed.','AbortError'));
          window.addEventListener('pagehide',onHide,{once:true});
        }
        worker.onmessage = ({ data }) => {
          if (data.needWasmBytes) worker.postMessage({ wasmBytes: occtAsset?.wasmBinary || null });
          else if (data.error) reject(new Error(data.error));
          // The unchanged worker emits a CCS blob only after a full OCCT import.
          // A fast-kernel parse failure must retry stock, not silently take a partial JS preview.
          else if (fast && !data.cacheBytes) reject(new Error('Optimized STEP import did not produce a complete scene.'));
          else {
            if(data.stepMeshRoute==='isolated')document.dispatchEvent(new CustomEvent('clanker:cad-step-lanes'));
            resolve({ scene:data.scene,cacheBytes:data.cacheBytes||null });
          }
        };
        worker.onerror = event => { failed = true; reject(new Error(event.message || 'Could not start CAD import')); };
        const wasmUrl = occtAsset?.wasmUrl || new URL('vendor/occt/occt-import-js.wasm', mediaBase).href;
        const wasmModule = occtAsset?.wasmModule || null;
        const wasmBinary = wasmModule ? null : occtAsset?.wasmBinary || null;
        worker.postMessage({ body, name, formatOverride, useStepLanes: Boolean(fast), wasmUrl, wasmBinary, wasmModule, wantCacheBytes: wantCacheBytes || Boolean(fast), meshTolerance }, [body as unknown as Transferable]);
      });
    } finally {
      if(watchdog)clearTimeout(watchdog);
      if(onHide)window.removeEventListener('pagehide',onHide);
      if (pooled && !failed && !lightWorkerPool) {
        worker.onmessage = null;
        worker.onerror = null;
        const entry = {
          worker,
          timer: setTimeout(() => {
            if (lightWorkerPool === entry) lightWorkerPool = null;
            worker.terminate();
          }, 15000),
        };
        lightWorkerPool = entry;
      } else {
        worker.terminate();
      }
    }
  }

  // ---------- Persistent scene cache (STEP/IGES) ----------
  // The host stores encoded scenes keyed by SHA-256 of (importer sources, format, file bytes),
  // so a changed file, a renamed copy of the same bytes, or a new importer build all key correctly.
  function sceneCacheHost() {
    if (typeof window.acquireVsCodeApi !== 'function' || !globalThis.crypto?.subtle) return null;
    try {
      const api = window.acquireVsCodeApi();
      return api && typeof api.postMessage === 'function' ? api : null;
    } catch { return null; }
  }

  const toHex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');

  async function sceneCacheKey(bytes: ArrayBuffer, ext: string): Promise<string> {
    importerFingerprint ||= loadImporterSources()
      .then(sources => crypto.subtle.digest('SHA-256', new TextEncoder().encode(sources.join('\n'))))
      .then(toHex)
      .catch(error => { importerFingerprint = null; throw error; });
    const [importer, file] = await Promise.all([importerFingerprint, crypto.subtle.digest('SHA-256', bytes).then(toHex)]);
    return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ccs1\0${importer}\0${ext}\0${file}`)));
  }

  function sceneCacheLookup(api, key: string): Promise<string | null> {
    const requestId = `ccs-${Date.now()}-${++sceneCacheReqSeq}`;
    return new Promise((resolve) => {
      // Hosts without the cache never answer; a miss costs at most this wait.
      const timer = setTimeout(() => done(null), 1500);
      function done(uri: string | null) {
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(uri);
      }
      function onMessage(event) {
        const msg = event?.data;
        if (msg?.type === 'cadSceneCacheResult' && msg.requestId === requestId) done(typeof msg.uri === 'string' ? msg.uri : null);
      }
      window.addEventListener('message', onMessage);
      api.postMessage({ type: 'cadSceneCacheGet', requestId, key });
    });
  }

  // A cached scene is only trusted if its arrays agree with each other; anything else re-imports.
  function checkCachedScene(scene, ext: string): string {
    const T = scene?.triParts?.length;
    if (scene?.mode !== '3d' || !Number.isInteger(T) || !Array.isArray(scene.parts) || !scene.bounds?.size) return 'shape';
    if (scene.format !== (/^(igs|iges)$/.test(ext) ? 'IGES' : 'STEP')) return 'format';
    if (!(scene.positions instanceof Float32Array) || scene.positions.length !== T * 9) return 'positions';
    if (!(scene.normals instanceof Float32Array) || scene.normals.length !== T * 3) return 'normals';
    if (scene.triFaces && scene.triFaces.length !== T) return 'triFaces';
    if (scene.triGroups && scene.triGroups.length !== T) return 'triGroups';
    const partCount = scene.parts.length;
    for (let i = 0; i < T; i++) if (!(scene.triParts[i] >= 0 && scene.triParts[i] < partCount)) return 'triParts';
    const mesh = scene.meshData;
    if (mesh && (mesh.triCount !== T || mesh.vNormals?.length !== T * 9 || mesh.vAo?.length !== T * 3 || mesh.vPart?.length !== T * 3 || mesh.vGroup?.length !== T * 3)) return 'meshData';
    return '';
  }

  function reportSceneCache(outcome: string, reason = '') {
    document.dispatchEvent(new CustomEvent('clanker:cad-scene-cache', { detail: { outcome, reason } }));
  }

  function optimizedStepKernel(ext: string, byteLength: number): ClankerFastOcctManifest | null {
    const fast = window.CLANKER_FAST_OCCT;
    // Keep tiny reads and IGES on the original kernel (no second fetch, compile, or cache namespace).
    if (optimizedKernelFailed || !fast || !/^(?:stp|step)$/.test(ext) || byteLength < 1048576 || !globalThis.crypto?.subtle) return null;
    const sha = /^[0-9a-f]{64}$/;
    return sha.test(fast.jsSha256) && sha.test(fast.wasmSha256) ? fast : null;
  }

  async function importCachedScene(bytes: ArrayBuffer, name: string, formatOverride: string, ext: string): Promise<ClankerCadScene> {
    const api = sceneCacheHost();
    const fast = optimizedStepKernel(ext, bytes.byteLength);
    const stockKey = api ? await sceneCacheKey(bytes, ext).catch(() => '') : '';
    // Version with both kernel artifact hashes. Keep existing stock hits usable after upgrading.
    const fastKey = fast && stockKey ? toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(
      `ccs1-fast-step\0${stockKey}\0${fast.jsSha256}\0${fast.wasmSha256}`
    ))) : '';
    let key = fastKey || stockKey;
    let reason = api ? (key ? 'not-found' : 'no-key') : 'no-host';
    if (api && key) {
      const hits = await Promise.all((fastKey ? [fastKey, stockKey] : [stockKey]).map(k => sceneCacheLookup(api, k)));
      for (const hit of new Set(hits)) {
        if (!hit) continue;
        try {
          const res = await fetch(hit);
          if (!res.ok) throw new Error(`fetch ${res.status}`);
          const parsers = globalThis.cadParsers;
          const scene = parsers.decodeScene(await res.arrayBuffer());
          const bad = checkCachedScene(scene, ext);
          if (bad) throw new Error(`invalid ${bad}`);
          // Same bytes under another name hit the same entry: provenance comes from this file, not the cached one.
          const hints = scene.format === 'IGES' ? parsers.extractIgesProgramHints(new Uint8Array(bytes)) : parsers.extractStepProgramHints(new Uint8Array(bytes));
          scene.sourceProgram = parsers.detectSourceProgram(hints, { name, format: scene.format });
          scene.sceneCache = 'hit';
          reportSceneCache('hit');
          return scene;
        } catch (error) {
          reason = String(error?.message || error); // corrupt or vanished entry: import afresh and overwrite it
        }
      }
    }
    reportSceneCache(key ? 'miss' : 'off', reason);
    // Transfer ArrayBuffer directly (slice only when fast kernel may need stock fallback).
    const load = (kernel: ClankerFastOcctManifest | null, keepCopy: boolean) => importScene(keepCopy ? bytes.slice(0) : bytes, name, formatOverride, Boolean(key), kernel);
    let imported: Awaited<ReturnType<typeof load>>;
    try {
      imported = await load(fast, Boolean(fast));
    } catch (error) {
      if (!fast || error?.name==='AbortError') throw error;
      optimizedKernelFailed = true; // Avoid paying a repeated failed startup on this webview.
      key = stockKey; // Never store stock recovery under a fast engine's cache key.
      imported = await load(null, false);
    }
    const { scene, cacheBytes } = imported;
    if (api && key && cacheBytes) {
      // Posting tens of MB copies on the main thread: wait until the first frame is out and the page is idle.
      const put = () => api.postMessage({ type: 'cadSceneCachePut', key, bytes: cacheBytes });
      setTimeout(() => (typeof requestIdleCallback === 'function' ? requestIdleCallback(put, { timeout: 4000 }) : put()), 1000);
    }
    scene.sceneCache = key ? 'miss' : 'off';
    return scene;
  }

  function loadScene(uri, name, formatOverride = '', size = 0, onSceneCacheLookup?: (reused: boolean) => void, meshTolerance = 0) {
    const key = `${formatOverride}:${name}:${uri}${meshTolerance ? `:${meshTolerance}` : ''}`;
    const reused = sceneCache.has(key);
    onSceneCacheLookup?.(reused);
    if (!reused) {
      const job = (async () => {
        const ext = formatOverride || name.split('.').at(-1);
        const maxBytes = /^\.?obj$/i.test(ext) ? window.OBJ_PREVIEW_LIMIT : window.ATTACHMENT_UPLOAD_LIMIT;
        const checkSize = (bytes) => {
          if (bytes > maxBytes) throw new Error(`This CAD file exceeds the ${maxBytes / 1048576} MiB preview limit.`);
        };
        checkSize(size);
        const res = await fetch(uri);
        if (!res.ok) throw new Error(`Could not load ${name || 'CAD file'} (${res.status})`);
        if (Number(res.headers.get('content-length')) > maxBytes) {
          await res.body?.cancel();
          checkSize(Number(res.headers.get('content-length')));
        }
        const brepExt = String(ext || '').replace(/^\./, '').toLowerCase();
        // A measuring mesh is rare and large: import it directly and leave the stored display scenes alone.
        if (meshTolerance > 0 && /^(stp|step|igs|iges)$/.test(brepExt)) return (await importScene(res.body, name, formatOverride, false, null, meshTolerance)).scene;
        if (/^(stp|step|igs|iges)$/.test(brepExt) && globalThis.cadParsers?.decodeScene) {
          const bytes = await res.arrayBuffer();
          checkSize(bytes.byteLength);
          return importCachedScene(bytes, name, formatOverride, brepExt);
        }
        return (await importScene(res.body, name, formatOverride)).scene;
      })();
      sceneCache.set(key, job);
      job.catch(() => sceneCache.delete(key));
      if (sceneCache.size > 6) sceneCache.delete(sceneCache.keys().next().value);
    }
    return sceneCache.get(key);
  }

  // ---------- 3D Math Helpers ----------
  function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function scale3(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function len3(v) { return Math.hypot(v[0], v[1], v[2]); }
  function dist3(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
  function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }

  function orthoBasis(n) {
    const z = norm3(n);
    const ref = Math.abs(z[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const x = norm3(cross3(ref, z));
    const y = cross3(z, x);
    return { x, y, z };
  }

  function mul4(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function perspective(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad / 2);
    const nf = 1 / (near - far);
    const m = new Float32Array(16);
    m[0] = f / Math.max(0.05, aspect);
    m[5] = f;
    m[10] = (far + near) * nf;
    m[11] = -1;
    m[14] = 2 * far * near * nf;
    return m;
  }

  function orthographic(halfW, halfH, near, far) {
    const nf = 1 / (near - far);
    const m = new Float32Array(16);
    m[0] = 1 / Math.max(1e-6, halfW);
    m[5] = 1 / Math.max(1e-6, halfH);
    m[10] = 2 * nf;
    m[14] = (far + near) * nf;
    m[15] = 1;
    return m;
  }

  function lookAt(eye, target, up) {
    const z = norm3(sub3(eye, target));
    const x = norm3(cross3(up, z));
    const y = cross3(z, x);
    const m = new Float32Array(16);
    m[0] = x[0]; m[1] = y[0]; m[2] = z[0];
    m[4] = x[1]; m[5] = y[1]; m[6] = z[1];
    m[8] = x[2]; m[9] = y[2]; m[10] = z[2];
    m[12] = -dot3(x, eye); m[13] = -dot3(y, eye); m[14] = -dot3(z, eye); m[15] = 1;
    return { mat: m, right: x, up: y, forward: [-z[0], -z[1], -z[2]] };
  }

  const AXIS_INDEX = { x: 0, y: 1, z: 2 };
  const AXIS_COLORS = { x: '#ef5350', y: '#4ade80', z: '#4fa8ff' };
  const HATCH_PX = 13; // hatch period along the plane's diagonal, in screen pixels at the orbit target
  const normUpAxis = (a) => (a === 'x' || a === 'y' || a === 'z' ? a : 'z');
  const defaultUpAxis = () => normUpAxis(window.CAD_UP_AXIS);
  const autoOrientEnabled = () => window.CAD_AUTO_ORIENT !== false;
  const programOrientationsMap = () => (window.CAD_PROGRAM_ORIENTATIONS && typeof window.CAD_PROGRAM_ORIENTATIONS === 'object' ? window.CAD_PROGRAM_ORIENTATIONS : {});
  const normProjection = (p) => (p === 'isometric' || p === 'ortho' ? 'isometric' : p === 'perspective' || p === 'persp' ? 'perspective' : null);
  const defaultProjectionForStyle = (style) => (isLineMode(style) ? 'isometric' : 'perspective');
  const styleProjectionsMap = () => (window.CAD_STYLE_PROJECTIONS && typeof window.CAD_STYLE_PROJECTIONS === 'object' ? window.CAD_STYLE_PROJECTIONS : {});
  const savedProjectionForStyle = (style) => {
    const key = String(style || '').toLowerCase();
    return normProjection(styleProjectionsMap()[key]) || defaultProjectionForStyle(key);
  };
  const FALLBACK_PROGRAM_PRESET_CHOICES = [
    ['blender', 'Blender', 'z'],
    ['solidcraft', 'SolidCraft', 'z'],
    ['stepcraft', 'Stepcraft', 'z'],
    ['bambu-studio', 'Bambu Studio', 'z'],
    ['prusaslicer', 'PrusaSlicer', 'z'],
    ['orcaslicer', 'OrcaSlicer', 'z'],
    ['solidworks', 'SOLIDWORKS', 'y'],
    ['fusion', 'Autodesk Fusion', 'z'],
    ['freecad', 'FreeCAD', 'z'],
    ['onshape', 'Onshape', 'z'],
    ['rhino', 'Rhino 3D', 'z'],
    ['openscad', 'OpenSCAD', 'z'],
    ['maya', 'Autodesk Maya', 'y'],
    ['cinema4d', 'Cinema 4D', 'y'],
    ['inventor', 'Autodesk Inventor', 'y'],
    ['creo', 'PTC Creo', 'y'],
    ['catia', 'CATIA', 'z'],
    ['siemens-nx', 'Siemens NX', 'z'],
  ];
  const getProgramPresetChoices = () => {
    const lib = globalThis.cadParsers?.listCadProgramDefaults?.();
    if (Array.isArray(lib) && lib.length) return lib.map((item) => [item.id, item.label, item.defaultUpAxis]);
    return FALLBACK_PROGRAM_PRESET_CHOICES;
  };
  const PROGRAM_PRESET_CHOICES = getProgramPresetChoices();
  // Cyclic right-handed frame (u, v, w): w is vertical height, (u, v) is the horizontal floor.
  const upFrame = (upAxis) => {
    const w = AXIS_INDEX[normUpAxis(upAxis)];
    return { u: (w + 1) % 3, v: (w + 2) % 3, w };
  };
  const displayToModel = (vec, upAxis) => {
    const { u, v, w } = upFrame(upAxis);
    const out = [0, 0, 0];
    out[u] = vec[0]; out[v] = vec[1]; out[w] = vec[2];
    return out;
  };
  const buildFloorQuad = (scene, upAxis) => {
    const { u, v, w } = upFrame(upAxis);
    const R = Math.max(1e-4, scene.bounds.radius);
    const c = scene.bounds.center;
    const gw = scene.bounds.min[w] - R * 0.004;
    const extent = R * 3.8;
    const corners = [[-extent, -extent], [extent, -extent], [-extent, extent], [extent, extent]];
    const out = new Float32Array(12);
    for (let i = 0; i < 4; i++) {
      out[i * 3 + u] = c[u] + corners[i][0];
      out[i * 3 + v] = c[v] + corners[i][1];
      out[i * 3 + w] = gw;
    }
    return out;
  };
  // Baked 128x128 3-layer studio floor contact shadow (R=tight contact, G=soft key-light cast, B=wide ambient).
  // Computed once per geometry/axis/visibility state (~2-5ms, 64KB VRAM) so orbiting/zooming costs only 1 texture tap.
  const SHADOW_RES = 128;
  const blurBox1D = (src, dst, N, r, horiz) => {
    const inv = 1 / (2 * r + 1);
    for (let y = 0; y < N; y++) {
      let sum = 0;
      const base = horiz ? y * N : y;
      const stride = horiz ? 1 : N;
      for (let k = -r; k <= r; k++) sum += src[base + Math.max(0, Math.min(N - 1, k)) * stride];
      for (let x = 0; x < N; x++) {
        dst[base + x * stride] = sum * inv;
        const add = Math.min(N - 1, x + r + 1);
        const sub = Math.max(0, x - r);
        sum += src[base + add * stride] - src[base + sub * stride];
      }
    }
  };
  const blurSeparable = (buf, tmp, N, r, passes) => {
    for (let p = 0; p < passes; p++) {
      blurBox1D(buf, tmp, N, r, true);
      blurBox1D(tmp, buf, N, r, false);
    }
  };
  function splatShadowTri(grid, N, ax, ay, ah, bx, by, bh, cx, cy, ch) {
    const minX = Math.max(1, Math.min(N - 2, Math.floor(Math.min(ax, bx, cx))));
    const maxX = Math.max(1, Math.min(N - 2, Math.floor(Math.max(ax, bx, cx))));
    const minY = Math.max(1, Math.min(N - 2, Math.floor(Math.min(ay, by, cy))));
    const maxY = Math.max(1, Math.min(N - 2, Math.floor(Math.max(ay, by, cy))));
    if (minX === maxX && minY === maxY) {
      const idx = minY * N + minX;
      const h = ah < bh ? (ah < ch ? ah : ch) : (bh < ch ? bh : ch);
      if (h < grid[idx]) grid[idx] = h;
      return;
    }
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-4) {
      // Thin sliver or edge-on triangle: stamp along longest span so crisp thin walls still cast shadows.
      const steps = Math.max(1, Math.min(N, Math.ceil(Math.max(maxX - minX, maxY - minY))));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const px = Math.max(1, Math.min(N - 2, Math.floor(ax + (bx - ax) * t)));
        const py = Math.max(1, Math.min(N - 2, Math.floor(ay + (by - ay) * t)));
        const h1 = ah + (bh - ah) * t;
        const idx1 = py * N + px;
        if (h1 < grid[idx1]) grid[idx1] = h1;
        const qx = Math.max(1, Math.min(N - 2, Math.floor(bx + (cx - bx) * t)));
        const qy = Math.max(1, Math.min(N - 2, Math.floor(by + (cy - by) * t)));
        const h2 = bh + (ch - bh) * t;
        const idx2 = qy * N + qx;
        if (h2 < grid[idx2]) grid[idx2] = h2;
      }
      return;
    }
    const invA = 1 / area;
    const sign = area > 0 ? 1 : -1;
    const sInv = sign * invA;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      const row = y * N;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const e0 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * sign;
        if (e0 < -1e-4) continue;
        const e1 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * sign;
        if (e1 < -1e-4) continue;
        const e2 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * sign;
        if (e2 < -1e-4) continue;
        const h = (e1 * ah + e2 * bh + e0 * ch) * sInv;
        const idx = row + x;
        if (h < grid[idx]) grid[idx] = h;
      }
    }
  }
  const SHADOW_SCRATCH_SIZE = SHADOW_RES * SHADOW_RES;
  const SHADOW_H_CONTACT = new Float32Array(SHADOW_SCRATCH_SIZE);
  const SHADOW_H_CAST = new Float32Array(SHADOW_SCRATCH_SIZE);
  const SHADOW_CH_CONTACT = new Float32Array(SHADOW_SCRATCH_SIZE);
  const SHADOW_CH_CAST = new Float32Array(SHADOW_SCRATCH_SIZE);
  const SHADOW_CH_AMBIENT = new Float32Array(SHADOW_SCRATCH_SIZE);
  const SHADOW_TMP = new Float32Array(SHADOW_SCRATCH_SIZE);

  function bakeFloorShadow(scene, upAxis, hiddenParts = null, explodeOffsets = null, cacheKey = '') {
    if (cacheKey) {
      scene._floorShadows ||= new Map();
      const cached = scene._floorShadows.get(cacheKey);
      if (cached) return cached;
    }
    const N = SHADOW_RES;
    const axis = normUpAxis(upAxis);
    const { u, v, w } = upFrame(axis);
    const R = Math.max(1e-4, scene.bounds.radius);
    const invR = 1 / R;
    const minW = scene.bounds.min[w];
    const hasHidden = Boolean(hiddenParts && hiddenParts.size > 0);
    const triCount = Math.floor((scene.positions?.length || 0) / 9);
    const pos = scene.positions;
    const triParts = scene.triParts;
    const grpInfo = explodeOffsets || hasHidden ? explodeGroups(scene) : null;
    const groupIds = grpInfo ? grpInfo.ids : null;

    // Compute projected UV bounds in O(1) (default) or O(G) (hidden/exploded) instead of scanning all T triangles twice.
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    if (triCount > 0) {
      if (!hasHidden && !explodeOffsets) {
        minU = scene.bounds.min[u]; maxU = scene.bounds.max[u];
        minV = scene.bounds.min[v]; maxV = scene.bounds.max[v];
      } else if (grpInfo) {
        for (let g = 0; g < grpInfo.count; g++) {
          if (!isGroupVisible(grpInfo, g, hiddenParts)) continue;
          const g3 = g * 3;
          const ox = explodeOffsets && g3 + 2 < explodeOffsets.length ? explodeOffsets[g3] : 0;
          const oy = explodeOffsets && g3 + 2 < explodeOffsets.length ? explodeOffsets[g3 + 1] : 0;
          const oz = explodeOffsets && g3 + 2 < explodeOffsets.length ? explodeOffsets[g3 + 2] : 0;
          const offU = u === 0 ? ox : u === 1 ? oy : oz;
          const offV = v === 0 ? ox : v === 1 ? oy : oz;
          const loU = grpInfo.min[g3 + u] + offU, hiU = grpInfo.max[g3 + u] + offU;
          const loV = grpInfo.min[g3 + v] + offV, hiV = grpInfo.max[g3 + v] + offV;
          if (loU < minU) minU = loU; if (hiU > maxU) maxU = hiU;
          if (loV < minV) minV = loV; if (hiV > maxV) maxV = hiV;
        }
      }
    }
    if (!Number.isFinite(minU)) {
      minU = scene.bounds.min[u]; maxU = scene.bounds.max[u];
      minV = scene.bounds.min[v]; maxV = scene.bounds.max[v];
    }
    const spanU0 = Math.max(R * 0.12, maxU - minU);
    const spanV0 = Math.max(R * 0.12, maxV - minV);
    const pad = Math.max(R * 0.56, Math.max(spanU0, spanV0) * 0.30);
    const uMin = minU - pad, vMin = minV - pad;
    const uSpan = spanU0 + 2 * pad, vSpan = spanV0 + 2 * pad;
    const scaleU = (N - 2) / uSpan, scaleV = (N - 2) / vSpan;

    const size = N * N;
    const hContact = SHADOW_H_CONTACT; hContact.fill(Infinity);
    const hCast = SHADOW_H_CAST; hCast.fill(Infinity);
    // Soft studio key-light directional offset (matches Lkey = normalize(0.46, -0.56, 0.69) in display frame).
    const castKU = -0.28, castKV = 0.34, maxCastH = R * 1.35;
    const maxC = N - 2;
    const hasExplode = Boolean(explodeOffsets && groupIds);
    const expLen = hasExplode ? explodeOffsets.length : 0;

    for (let t = 0; t < triCount; t++) {
      if (hasHidden && hiddenParts.has(triParts[t])) continue;
      const o = t * 9;
      let offU = 0, offV = 0, offW = 0;
      if (hasExplode) {
        const g = groupIds[t] * 3;
        if (g + 2 < expLen) {
          offU = explodeOffsets[g + u];
          offV = explodeOffsets[g + v];
          offW = explodeOffsets[g + w];
        }
      }

      const au = pos[o + u] + offU, av = pos[o + v] + offV;
      const aw0 = pos[o + w] + offW - minW, aw = aw0 > 0 ? aw0 : 0;
      const bu = pos[o + 3 + u] + offU, bv = pos[o + 3 + v] + offV;
      const bw0 = pos[o + 3 + w] + offW - minW, bw = bw0 > 0 ? bw0 : 0;
      const cu = pos[o + 6 + u] + offU, cv = pos[o + 6 + v] + offV;
      if (au === bu && au === cu && av === bv && av === cv) continue; // a body that is not placed yet collapses to points
      const cw0 = pos[o + 6 + w] + offW - minW, cw = cw0 > 0 ? cw0 : 0;
      const ah = aw * invR, bh = bw * invR, ch = cw * invR;

      // Contact shadow pass with inlined 1-pixel fast path (95%+ of triangles on dense meshes).
      const ax0 = 1 + (au - uMin) * scaleU, ay0 = 1 + (av - vMin) * scaleV;
      const bx0 = 1 + (bu - uMin) * scaleU, by0 = 1 + (bv - vMin) * scaleV;
      const cx0 = 1 + (cu - uMin) * scaleU, cy0 = 1 + (cv - vMin) * scaleV;
      const xMin0 = ax0 < bx0 ? (ax0 < cx0 ? ax0 : cx0) : (bx0 < cx0 ? bx0 : cx0);
      const xMax0 = ax0 > bx0 ? (ax0 > cx0 ? ax0 : cx0) : (bx0 > cx0 ? bx0 : cx0);
      const yMin0 = ay0 < by0 ? (ay0 < cy0 ? ay0 : cy0) : (by0 < cy0 ? by0 : cy0);
      const yMax0 = ay0 > by0 ? (ay0 > cy0 ? ay0 : cy0) : (by0 > cy0 ? by0 : cy0);
      const ixMin0 = xMin0 <= 1 ? 1 : xMin0 >= maxC ? maxC : (xMin0 | 0);
      const ixMax0 = xMax0 <= 1 ? 1 : xMax0 >= maxC ? maxC : (xMax0 | 0);
      const iyMin0 = yMin0 <= 1 ? 1 : yMin0 >= maxC ? maxC : (yMin0 | 0);
      const iyMax0 = yMax0 <= 1 ? 1 : yMax0 >= maxC ? maxC : (yMax0 | 0);
      if (ixMin0 === ixMax0 && iyMin0 === iyMax0) {
        const idx = iyMin0 * N + ixMin0;
        const h = ah < bh ? (ah < ch ? ah : ch) : (bh < ch ? bh : ch);
        if (h < hContact[idx]) hContact[idx] = h;
      } else {
        splatShadowTri(hContact, N, ax0, ay0, ah, bx0, by0, bh, cx0, cy0, ch);
      }

      // Cast shadow pass with inlined 1-pixel fast path.
      const saw = aw < maxCastH ? aw : maxCastH;
      const sbw = bw < maxCastH ? bw : maxCastH;
      const scw = cw < maxCastH ? cw : maxCastH;
      const ax1 = 1 + (au + castKU * saw - uMin) * scaleU, ay1 = 1 + (av + castKV * saw - vMin) * scaleV;
      const bx1 = 1 + (bu + castKU * sbw - uMin) * scaleU, by1 = 1 + (bv + castKV * sbw - vMin) * scaleV;
      const cx1 = 1 + (cu + castKU * scw - uMin) * scaleU, cy1 = 1 + (cv + castKV * scw - vMin) * scaleV;
      const xMin1 = ax1 < bx1 ? (ax1 < cx1 ? ax1 : cx1) : (bx1 < cx1 ? bx1 : cx1);
      const xMax1 = ax1 > bx1 ? (ax1 > cx1 ? ax1 : cx1) : (bx1 > cx1 ? bx1 : cx1);
      const yMin1 = ay1 < by1 ? (ay1 < cy1 ? ay1 : cy1) : (by1 < cy1 ? by1 : cy1);
      const yMax1 = ay1 > by1 ? (ay1 > cy1 ? ay1 : cy1) : (by1 > cy1 ? by1 : cy1);
      const ixMin1 = xMin1 <= 1 ? 1 : xMin1 >= maxC ? maxC : (xMin1 | 0);
      const ixMax1 = xMax1 <= 1 ? 1 : xMax1 >= maxC ? maxC : (xMax1 | 0);
      const iyMin1 = yMin1 <= 1 ? 1 : yMin1 >= maxC ? maxC : (yMin1 | 0);
      const iyMax1 = yMax1 <= 1 ? 1 : yMax1 >= maxC ? maxC : (yMax1 | 0);
      if (ixMin1 === ixMax1 && iyMin1 === iyMax1) {
        const idx = iyMin1 * N + ixMin1;
        const h = ah < bh ? (ah < ch ? ah : ch) : (bh < ch ? bh : ch);
        if (h < hCast[idx]) hCast[idx] = h;
      } else {
        splatShadowTri(hCast, N, ax1, ay1, ah, bx1, by1, bh, cx1, cy1, ch);
      }
    }

    const chContact = SHADOW_CH_CONTACT; chContact.fill(0);
    const chCast = SHADOW_CH_CAST; chCast.fill(0);
    const chAmbient = SHADOW_CH_AMBIENT; chAmbient.fill(0);
    const tmp = SHADOW_TMP;
    for (let i = 0; i < size; i++) {
      const hc = hContact[i];
      if (hc < 1e6) {
        chContact[i] = Math.exp(-hc * 8.5);
        chAmbient[i] = Math.exp(-hc * 0.72);
      }
      const hs = hCast[i];
      if (hs < 1e6) chCast[i] = Math.exp(-hs * 1.45);
    }
    blurSeparable(chContact, tmp, N, 2, 2);
    blurSeparable(chCast, tmp, N, 5, 2);
    blurSeparable(chAmbient, tmp, N, 10, 3);

    const data = new Uint8Array(size * 4);
    for (let y = 0; y < N; y++) {
      const edgeY = y === 0 || y === N - 1;
      for (let x = 0; x < N; x++) {
        const i = y * N + x;
        const p = i * 4;
        if (edgeY || x === 0 || x === N - 1) {
          data[p] = 0; data[p + 1] = 0; data[p + 2] = 0; data[p + 3] = 255;
        } else {
          data[p] = Math.min(255, Math.round(chContact[i] * 255));
          data[p + 1] = Math.min(255, Math.round(chCast[i] * 255));
          data[p + 2] = Math.min(255, Math.round(chAmbient[i] * 255));
          data[p + 3] = 255;
        }
      }
    }
    const result = { size: N, data, uMin, vMin, uSpan, vSpan };
    if (cacheKey) {
      if (scene._floorShadows.size >= 4) scene._floorShadows.delete(scene._floorShadows.keys().next().value);
      scene._floorShadows.set(cacheKey, result);
    }
    return result;
  }
  const shadowCacheKey = (upAxis, hiddenParts, explodeOn, explodeVersion) => {
    const h = hiddenParts && hiddenParts.size > 0 ? [...hiddenParts].sort((a, b) => a - b).join(',') : '';
    return `${normUpAxis(upAxis)}|${h}|${explodeOn ? explodeVersion : -1}`;
  };

  /** The floor shadow of an animated pose. The floor stays where the resting model stands. */
  function bakePoseShadow(scene, pose, upAxis, hiddenParts, offsets) {
    const { u, v } = upFrame(upAxis), P: Float32Array = pose.positions, min = [...scene.bounds.min], max = [...scene.bounds.max];
    for (let i = 0; i < P.length; i += 3) for (const a of [u, v]) { const x = P[i + a]; if (x < min[a]) min[a] = x; if (x > max[a]) max[a] = x; }
    return bakeFloorShadow({ ...scene, positions: P, _groups: explodeGroups(scene), bounds: { ...scene.bounds, min, max } }, upAxis, hiddenParts, offsets);
  }

  const partShadows = (scene, upAxis, hidden = null) => {
    const axis = normUpAxis(upAxis);
    scene._shadowsByAxis ||= {};
    if (!scene._shadowsByAxis[axis]) {
      const { u, v, w } = upFrame(axis);
      const R = Math.max(1e-4, scene.bounds.radius);
      const minW = scene.bounds.min[w];
      scene._shadowsByAxis[axis] = scene.parts
        .map((p, part) => {
          const b = p.bounds;
          const hx = Math.max(R * 0.08, b.size[u] * 0.5);
          const hy = Math.max(R * 0.08, b.size[v] * 0.5);
          const lift = Math.max(0, (b.min[w] - minW) / R);
          return { part, cx: b.center[u], cy: b.center[v], hx, hy, lift, area: hx * hy };
        })
        .sort((a, b) => b.area - a.area);
    }
    const list = scene._shadowsByAxis[axis];
    if (hidden && hidden.size > 0) return list.filter((s) => !hidden.has(s.part)).slice(0, 6);
    return list.slice(0, 6);
  };

  function computeCamera(scene, state, cssW, cssH, tile = null) {
    const frame = state.frame;
    const upAxis = normUpAxis(state.upAxis);
    const R = Math.max(1e-4, frame?.radius || scene.bounds.radius);
    const projection = normProjection(state.projection) || savedProjectionForStyle(state.renderMode);
    const isOrtho = state.sceneCamera ? Boolean(state.sceneCamera.ymag) : projection === 'isometric';
    const zoom = Math.max(1e-4, state.zoom);
    const baseFov = (34 * Math.PI) / 180;
    const fullW = tile ? tile.fullW : cssW;
    const fullH = tile ? tile.fullH : cssH;
    const aspect = Math.max(0.2, fullW / Math.max(1, fullH));
    const fitAspect = aspect < 1 ? 1 / aspect : 1;
    const through = state.sceneCamera || null; // an authored camera stays exact until the user orbits away
    const useCustomDist = Number.isFinite(frame?.customDist) && frame.customDist > 0;
    const fov = through?.yfov || baseFov;
    const sceneR = Math.max(R, scene.bounds?.radius || R);
    const depthPad = Math.max(R * 6, frame?.halfDepth ? frame.halfDepth * 3 : 0);
    const orthoHalfH = isOrtho && through ? through.ymag / zoom : isOrtho
      ? Math.max(1e-4, ((useCustomDist ? frame.customDist : R * 3.38 * fitAspect) * Math.tan(baseFov / 2)) / zoom)
      : 0;
    const orthoHalfW = orthoHalfH * aspect;
    const baseTarget = frame?.center || scene.bounds.center;
    const dist = through ? Math.max(R * 0.05, dot3(sub3(baseTarget, through.eye), through.forward)) : isOrtho
      ? Math.max(sceneR * 3, R * 8, depthPad * 1.5)
      : (useCustomDist ? frame.customDist / zoom : (R * 3.38 * fitAspect) / zoom);
    const cosY = Math.cos(state.yaw), sinY = Math.sin(state.yaw);
    const cosP = Math.cos(state.pitch), sinP = Math.sin(state.pitch);
    const dirD = [sinY * cosP, -cosY * cosP, sinP];
    const dir = displayToModel(dirD, upAxis);
    const baseEye = [baseTarget[0] + dir[0] * dist, baseTarget[1] + dir[1] * dist, baseTarget[2] + dir[2] * dist];
    const worldUp = displayToModel(Math.abs(dirD[2]) > 0.995 ? [-sinY, cosY, 0] : [0, 0, 1], upAxis);
    const basis = lookAt(baseEye, baseTarget, worldUp);
    const worldPerPx = isOrtho
      ? (2 * orthoHalfH) / Math.max(1, fullH)
      : (2 * dist * Math.tan(fov / 2)) / Math.max(1, fullH);
    const target = [
      baseTarget[0] - basis.right[0] * state.panX * worldPerPx + basis.up[0] * state.panY * worldPerPx,
      baseTarget[1] - basis.right[1] * state.panX * worldPerPx + basis.up[1] * state.panY * worldPerPx,
      baseTarget[2] - basis.right[2] * state.panX * worldPerPx + basis.up[2] * state.panY * worldPerPx,
    ];
    const eye = through ? through.eye : [target[0] + dir[0] * dist, target[1] + dir[1] * dist, target[2] + dir[2] * dist];
    const view = through ? lookAt(eye, add3(eye, through.forward), through.up) : lookAt(eye, target, worldUp);
    const sceneSpan = scene.bounds?.center ? dist3(eye, scene.bounds.center) + sceneR * 1.5 : dist + sceneR * 4;
    const far = Math.max(dist + Math.max(R * 12, depthPad * 2), sceneSpan + sceneR);
    const near = through?.near || (isOrtho
      ? Math.max(R * 0.005, dist - Math.max(depthPad, sceneR * 2))
      : Math.max(far / 50000, Math.min(R, dist) * 0.004, dist * 0.002));
    const proj = isOrtho ? orthographic(orthoHalfW, orthoHalfH, near, far) : perspective(fov, aspect, near, far);
    if (tile) {
      const nx0 = (tile.x / tile.fullW) * 2 - 1;
      const nx1 = ((tile.x + tile.w) / tile.fullW) * 2 - 1;
      const ny1 = 1 - (tile.y / tile.fullH) * 2;
      const ny0 = 1 - ((tile.y + tile.h) / tile.fullH) * 2;
      const sx = 2 / Math.max(1e-6, nx1 - nx0);
      const tx = -(nx1 + nx0) / Math.max(1e-6, nx1 - nx0);
      const sy = 2 / Math.max(1e-6, ny1 - ny0);
      const ty = -(ny1 + ny0) / Math.max(1e-6, ny1 - ny0);
      proj[0] *= sx;
      proj[5] *= sy;
      if (isOrtho) {
        proj[12] = proj[12] * sx + tx;
        proj[13] = proj[13] * sy + ty;
      } else {
        proj[8] = proj[8] * sx + tx * proj[11];
        proj[9] = proj[9] * sy + ty * proj[11];
      }
    }
    const vp = mul4(proj, view.mat);
    return { eye, target, dist, fov, aspect, near, far, isOrtho, projection, orthoHalfW, orthoHalfH, view: view.mat, proj, vp, right: view.right, up: view.up, forward: view.forward, worldPerPx };
  }

  function projectToScreen(pt, cam, cssW, cssH) {
    const m = cam.vp;
    const x = pt[0], y = pt[1], z = pt[2];
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw <= 1e-6) return null;
    return { x: (cx / cw * 0.5 + 0.5) * cssW, y: (0.5 - cy / cw * 0.5) * cssH, z: cz / cw };
  }

  function screenRay(cam, lx, ly, cssW, cssH) {
    const ndcX = (lx / cssW) * 2 - 1;
    const ndcY = 1 - (ly / cssH) * 2;
    if (cam.isOrtho) {
      return {
        origin: [
          cam.eye[0] + cam.right[0] * ndcX * cam.orthoHalfW + cam.up[0] * ndcY * cam.orthoHalfH,
          cam.eye[1] + cam.right[1] * ndcX * cam.orthoHalfW + cam.up[1] * ndcY * cam.orthoHalfH,
          cam.eye[2] + cam.right[2] * ndcX * cam.orthoHalfW + cam.up[2] * ndcY * cam.orthoHalfH,
        ],
        dir: cam.forward,
      };
    }
    const tanHalf = Math.tan(cam.fov / 2);
    const dir = norm3([
      cam.forward[0] + cam.right[0] * ndcX * tanHalf * cam.aspect + cam.up[0] * ndcY * tanHalf,
      cam.forward[1] + cam.right[1] * ndcX * tanHalf * cam.aspect + cam.up[1] * ndcY * tanHalf,
      cam.forward[2] + cam.right[2] * ndcX * tanHalf * cam.aspect + cam.up[2] * ndcY * tanHalf,
    ]);
    return { origin: cam.eye, dir };
  }

  // ---------- Exploded View + Section Plane Helpers ----------

  // Explode groups are parts, or disconnected shells when a single-body mesh (STL) holds a whole assembly.
  function explodeGroups(scene) {
    if (scene._groups) return scene._groups;
    const triCount = scene.triParts.length;
    const byShell = !!(scene.triGroups && scene.triGroups.length === triCount);
    const ids = byShell ? scene.triGroups : scene.triParts;
    let count = byShell ? 0 : scene.parts.length;
    for (let i = 0; i < triCount; i++) if (ids[i] + 1 > count) count = ids[i] + 1;
    count = Math.max(1, count);
    const min = new Float32Array(count * 3).fill(Infinity);
    const max = new Float32Array(count * 3).fill(-Infinity);
    const tris = new Int32Array(count);
    const groupPart = new Int32Array(count).fill(-1);
    const pos = scene.positions;
    for (let i = 0; i < triCount; i++) {
      const g = ids[i], g3 = g * 3;
      tris[g] += 1;
      if (groupPart[g] < 0) groupPart[g] = scene.triParts[i];
      for (let v = 0; v < 9; v += 3) {
        const x = pos[i * 9 + v], y = pos[i * 9 + v + 1], z = pos[i * 9 + v + 2];
        if (x < min[g3]) min[g3] = x; if (x > max[g3]) max[g3] = x;
        if (y < min[g3 + 1]) min[g3 + 1] = y; if (y > max[g3 + 1]) max[g3 + 1] = y;
        if (z < min[g3 + 2]) min[g3 + 2] = z; if (z > max[g3 + 2]) max[g3 + 2] = z;
      }
    }
    let active = 0;
    for (let g = 0; g < count; g++) if (tris[g] > 0) active += 1;
    scene._groups = { ids, count, active, min, max, tris, groupPart, byShell };
    return scene._groups;
  }

  function isGroupVisible(G, g, hiddenParts) {
    if (!G.tris[g]) return false;
    if (!hiddenParts || !hiddenParts.size) return true;
    const p = G.groupPart[g];
    return p < 0 || !hiddenParts.has(p);
  }

  // Stacking direction: every pair of touching or overlapping parts votes for the axis that
  // separates them with the least travel (a chip on a PCB → board normal, plates on a shaft → shaft).
  function autoExplodeAxis(scene, hiddenParts = null) {
    const filtered = Boolean(hiddenParts && hiddenParts.size > 0);
    if (!filtered && scene._autoAxis) return scene._autoAxis;
    const G = explodeGroups(scene);
    let loAll = [Infinity, Infinity, Infinity], hiAll = [-Infinity, -Infinity, -Infinity];
    let items = [];
    for (let g = 0; g < G.count; g++) {
      if (!isGroupVisible(G, g, hiddenParts)) continue;
      const lo = [G.min[g * 3], G.min[g * 3 + 1], G.min[g * 3 + 2]];
      const hi = [G.max[g * 3], G.max[g * 3 + 1], G.max[g * 3 + 2]];
      for (let k = 0; k < 3; k++) { loAll[k] = Math.min(loAll[k], lo[k]); hiAll[k] = Math.max(hiAll[k], hi[k]); }
      items.push({ lo, hi });
    }
    const spanVec = Number.isFinite(loAll[0]) ? sub3(hiAll, loAll) : scene.bounds.size;
    const diag = Math.max(1e-9, len3(spanVec));
    const tol = diag * 0.002;
    for (const it of items) {
      const size = sub3(it.hi, it.lo);
      it.vol = (size[0] + tol) * (size[1] + tol) * (size[2] + tol);
    }
    if (items.length > 600) items = items.sort((p, q) => q.vol - p.vol).slice(0, 600);
    const scores = [0, 0, 0];
    for (let i = 0; i < items.length; i++) {
      const P = items[i];
      for (let j = i + 1; j < items.length; j++) {
        const Q = items[j];
        const cost = [0, 0, 0];
        let touching = true;
        for (let a = 0; a < 3 && touching; a++) {
          const exit = Math.min(P.hi[a] - Q.lo[a], Q.hi[a] - P.lo[a]);
          if (exit < -tol) touching = false;
          cost[a] = Math.max(0, exit);
        }
        if (!touching) continue;
        const best = Math.min(cost[0], cost[1], cost[2]);
        const winners = [0, 1, 2].filter((a) => cost[a] <= best + tol);
        for (const a of winners) scores[a] += 1 / winners.length;
      }
    }
    const top = Math.max(...scores);
    const chosen = top > 0 ? 'xyz'[scores.indexOf(top)] : 'xyz'[spanVec.indexOf(Math.max(...spanVec))];
    if (!filtered) {
      scene._autoAxis = chosen;
      scene._axisScores = scores;
    }
    return chosen;
  }

  // Per-group displacement along one axis at 100% spread. Half follows real spacing, half
  // follows stacking order, so thin parts get clean gaps and big parts keep their proportions.
  // When hiddenParts is non-empty, only visible parts participate and bounds come from the subset.
  function explodePlan(scene, axis, upAxis = 'z', hiddenParts = null) {
    const up = normUpAxis(upAxis);
    const filtered = Boolean(hiddenParts && hiddenParts.size > 0);
    const key = `${axis}:${up}`;
    scene._explodePlans ||= {};
    if (!filtered && scene._explodePlans[key]) return scene._explodePlans[key];
    const G = explodeGroups(scene);
    const a = AXIS_INDEX[axis];
    const items = [];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let g = 0; g < G.count; g++) {
      if (!isGroupVisible(G, g, hiddenParts)) continue;
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], G.min[g * 3 + k]);
        hi[k] = Math.max(hi[k], G.max[g * 3 + k]);
      }
      items.push({ g, c: (G.min[g * 3 + a] + G.max[g * 3 + a]) / 2 });
    }
    const spanVec = Number.isFinite(lo[0]) ? sub3(hi, lo) : scene.bounds.size;
    const L = Math.max(1e-6, spanVec[a]);
    const big = Math.max(1e-6, ...spanVec);
    items.sort((p, q) => p.c - q.c);
    const disp = new Float32Array(G.count);
    if (items.length > 1) {
      const tol = L * 0.004;
      let k = 0, start = items[0].c;
      for (const it of items) {
        if (it.c - start > tol) { k += 1; start = it.c; }
        it.k = k;
      }
      const K = k + 1;
      const c0 = items[0].c, span = Math.max(1e-9, items[items.length - 1].c - c0);
      const spread = Math.max(L, big * 0.55) * 1.1;
      const anchor = axis === up ? 0 : 0.5;
      for (const [i, it] of items.entries()) {
        // A coaxial stack has the same center across its shaft. Use part order on that axis.
        const u = K > 1 ? 0.5 * ((it.c - c0) / span) + 0.5 * (it.k / (K - 1)) : i / (items.length - 1);
        disp[it.g] = (u - anchor) * spread;
      }
    }
    if (!filtered) scene._explodePlans[key] = disp;
    return disp;
  }

  function explodeOffsetsFor(scene, axis, amount, upAxis = 'z', hiddenParts = null) {
    const G = explodeGroups(scene);
    const out = new Float32Array(G.count * 3);
    if (!axis || !(amount > 0)) return out;
    const disp = explodePlan(scene, axis, upAxis, hiddenParts);
    const a = AXIS_INDEX[axis];
    for (let g = 0; g < G.count; g++) out[g * 3 + a] = disp[g] * amount;
    return out;
  }

  // Bounds of the displaced visible groups, used for camera framing and floor shadows.
  function explodedFrame(scene, offsets, hiddenParts = null) {
    const G = explodeGroups(scene);
    const filtered = Boolean(hiddenParts && hiddenParts.size > 0);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let g = 0; g < G.count; g++) {
      if (!isGroupVisible(G, g, hiddenParts)) continue;
      for (let k = 0; k < 3; k++) {
        const o = offsets ? offsets[g * 3 + k] : 0;
        lo[k] = Math.min(lo[k], G.min[g * 3 + k] + o);
        hi[k] = Math.max(hi[k], G.max[g * 3 + k] + o);
      }
    }
    if (!Number.isFinite(lo[0])) return null;
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const rad = Math.max(1e-4, dist3(lo, hi) / 2);
    return { center, radius: filtered ? rad : Math.max(scene.bounds.radius, rad) };
  }

  function explodedShadows(scene, offsets, upAxis = 'z', hiddenParts = null) {
    const G = explodeGroups(scene);
    const { u, v, w } = upFrame(upAxis);
    const R = Math.max(1e-4, scene.bounds.radius);
    const minW = scene.bounds.min[w];
    const out = [];
    for (let g = 0; g < G.count; g++) {
      if (!isGroupVisible(G, g, hiddenParts)) continue;
      const g3 = g * 3;
      const hx = Math.max(R * 0.08, (G.max[g3 + u] - G.min[g3 + u]) * 0.5);
      const hy = Math.max(R * 0.08, (G.max[g3 + v] - G.min[g3 + v]) * 0.5);
      out.push({
        cx: (G.min[g3 + u] + G.max[g3 + u]) / 2 + offsets[g3 + u],
        cy: (G.min[g3 + v] + G.max[g3 + v]) / 2 + offsets[g3 + v],
        hx, hy, area: hx * hy,
        lift: Math.max(0, (G.min[g3 + w] + offsets[g3 + w] - minW) / R),
      });
    }
    return out.sort((a, b) => b.area - a.area).slice(0, 6);
  }

  // Clip plane in model space: points with dot(n, p) > d are cut away.
  function sectionPlane(scene, state) {
    const sec = state.section;
    if (!sec?.on || scene.mode !== '3d') return null;
    if (sec.plane && Array.isArray(sec.plane.n) && sec.plane.n.length === 3) {
      const n = norm3(sec.plane.n);
      const absN = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
      const axis = absN[0] >= absN[1] && absN[0] >= absN[2] ? 0 : absN[1] >= absN[2] ? 1 : 2;
      return { n, d: Number(sec.plane.d) || 0, axis, custom: true, also: [] };
    }
    const cut = (c) => {
      const a = AXIS_INDEX[c.axis] ?? 0, n = [0, 0, 0];
      n[a] = c.sign < 0 ? -1 : 1;
      return { n, d: n[a] * c.offset, axis: a, custom: false };
    };
    return { ...cut(sec), also: (sec.also || []).map(cut) };
  }

  // A quarter or corner section removes only points in front of every plane.
  const isCutAway = (clip, x, y, z, tol = 0) => clip.n[0] * x + clip.n[1] * y + clip.n[2] * z > clip.d + tol
    && (clip.also || []).every((c) => c.n[0] * x + c.n[1] * y + c.n[2] * z > c.d + tol);
  const keptPolygons = (a, b, c, clip) => [clip, ...(clip.also || [])].map((p) => clipTriByPlane(a, b, c, p.n, p.d));

  // Clips a 3D triangle against dot(n, p) <= d and returns surviving polygon vertices (0..4 points).
  function clipTriByPlane(a, b, c, n, d) {
    const da = dot3(n, a) - d, db = dot3(n, b) - d, dc = dot3(n, c) - d;
    if (da <= 1e-7 && db <= 1e-7 && dc <= 1e-7) return [a, b, c];
    if (da > 1e-7 && db > 1e-7 && dc > 1e-7) return [];
    const pts = [a, b, c], ds = [da, db, dc], out = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      const p0 = pts[i], p1 = pts[j], d0 = ds[i], d1 = ds[j];
      const in0 = d0 <= 1e-7, in1 = d1 <= 1e-7;
      if (in0) out.push(p0);
      if (in0 !== in1) {
        const t = d0 / (d0 - d1);
        out.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t]);
      }
    }
    return out;
  }

  /** Computes tight 3D bounds of visible parts (respecting hiddenParts, explodeOffsets, and section clip). */
  function computeVisibleBounds(scene, { hiddenParts = null, explodeOffsets = null, clip = null } = {}) {
    if (!scene || scene.mode !== '3d') return scene?.bounds || null;
    const hasHidden = Boolean(hiddenParts && hiddenParts.size > 0);
    if (!hasHidden && !explodeOffsets && !clip) return scene.bounds;
    const G = explodeGroups(scene);
    if (!clip) {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let g = 0; g < G.count; g++) {
        if (!isGroupVisible(G, g, hiddenParts)) continue;
        const g3 = g * 3;
        const ox = explodeOffsets && g3 + 2 < explodeOffsets.length ? explodeOffsets[g3] : 0;
        const oy = explodeOffsets && g3 + 2 < explodeOffsets.length ? explodeOffsets[g3 + 1] : 0;
        const oz = explodeOffsets && g3 + 2 < explodeOffsets.length ? explodeOffsets[g3 + 2] : 0;
        if (G.min[g3] + ox < lo[0]) lo[0] = G.min[g3] + ox;
        if (G.min[g3 + 1] + oy < lo[1]) lo[1] = G.min[g3 + 1] + oy;
        if (G.min[g3 + 2] + oz < lo[2]) lo[2] = G.min[g3 + 2] + oz;
        if (G.max[g3] + ox > hi[0]) hi[0] = G.max[g3] + ox;
        if (G.max[g3 + 1] + oy > hi[1]) hi[1] = G.max[g3 + 1] + oy;
        if (G.max[g3 + 2] + oz > hi[2]) hi[2] = G.max[g3 + 2] + oz;
      }
      if (!Number.isFinite(lo[0])) return null;
      const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
      const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      const radius = Math.max(1e-4, dist3(lo, hi) / 2);
      return { min: lo, max: hi, size, center, radius };
    }
    const pos = scene.positions;
    const triCount = scene.triParts.length;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const include = (x, y, z) => {
      if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x;
      if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y;
      if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z;
    };
    for (let t = 0; t < triCount; t++) {
      if (hasHidden && hiddenParts.has(scene.triParts[t])) continue;
      const g = G.ids[t];
      const ox = explodeOffsets && g * 3 + 2 < explodeOffsets.length ? explodeOffsets[g * 3] : 0;
      const oy = explodeOffsets && g * 3 + 2 < explodeOffsets.length ? explodeOffsets[g * 3 + 1] : 0;
      const oz = explodeOffsets && g * 3 + 2 < explodeOffsets.length ? explodeOffsets[g * 3 + 2] : 0;
      const o = t * 9;
      for (const poly of keptPolygons([pos[o], pos[o + 1], pos[o + 2]], [pos[o + 3], pos[o + 4], pos[o + 5]], [pos[o + 6], pos[o + 7], pos[o + 8]], clip)) for (const p of poly) include(p[0] + ox, p[1] + oy, p[2] + oz);
    }
    if (!Number.isFinite(lo[0])) return null;
    const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const radius = Math.max(1e-4, dist3(lo, hi) / 2);
    return { min: lo, max: hi, size, center, radius };
  }

  /** Computes exact perspective-correct tight camera framing for the current view angle & visible geometry. */
  function computeTightFrame(scene, state, cssW, cssH, { fit = 'selection', margin = 0.08 } = {}) {
    if (!scene || scene.mode !== '3d') return null;
    const useSelection = fit !== 'all';
    let hiddenParts = useSelection ? state.hiddenParts : null;
    const focusParts = useSelection && (!hiddenParts || !hiddenParts.size) && state.frame?.focusParts?.size ? state.frame.focusParts : null;
    if (focusParts) {
      hiddenParts = new Set<number>();
      for (let i = 0; i < (scene.parts?.length || 0); i++) if (!focusParts.has(i)) hiddenParts.add(i);
    }
    const explodeOffsets = state.explode?.on ? state.explodeOffsets : null;
    const clip = useSelection ? sectionPlane(scene, state) : null;
    const bounds = computeVisibleBounds(scene, { hiddenParts, explodeOffsets, clip }) || scene.bounds;
    const upAxis = normUpAxis(state.upAxis);
    const cosY = Math.cos(state.yaw), sinY = Math.sin(state.yaw);
    const cosP = Math.cos(state.pitch), sinP = Math.sin(state.pitch);
    const dirD = [sinY * cosP, -cosY * cosP, sinP];
    const dir = displayToModel(dirD, upAxis);
    const worldUp = displayToModel(Math.abs(dirD[2]) > 0.995 ? [-sinY, cosY, 0] : [0, 0, 1], upAxis);
    const c0 = bounds.center;
    const basis = lookAt(add3(c0, dir), c0, worldUp);
    const R = basis.right, U = basis.up, F = dir; // F points from target toward eye

    const G = explodeGroups(scene);
    const pos = scene.positions;
    const triCount = scene.triParts.length;
    const hasHidden = Boolean(hiddenParts && hiddenParts.size > 0);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity, minW = Infinity, maxW = -Infinity;
    const samplePt = (px, py, pz) => {
      const dx = px - c0[0], dy = py - c0[1], dz = pz - c0[2];
      const u = dx * R[0] + dy * R[1] + dz * R[2];
      const v = dx * U[0] + dy * U[1] + dz * U[2];
      const w = dx * F[0] + dy * F[1] + dz * F[2];
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
      if (w < minW) minW = w; if (w > maxW) maxW = w;
    };
    const forEachVisiblePt = (fn) => {
      for (let t = 0; t < triCount; t++) {
        if (hasHidden && hiddenParts.has(scene.triParts[t])) continue;
        const g = G.ids[t];
        const ox = explodeOffsets && g * 3 + 2 < explodeOffsets.length ? explodeOffsets[g * 3] : 0;
        const oy = explodeOffsets && g * 3 + 2 < explodeOffsets.length ? explodeOffsets[g * 3 + 1] : 0;
        const oz = explodeOffsets && g * 3 + 2 < explodeOffsets.length ? explodeOffsets[g * 3 + 2] : 0;
        const o = t * 9;
        if (clip) {
          for (const poly of keptPolygons([pos[o], pos[o + 1], pos[o + 2]], [pos[o + 3], pos[o + 4], pos[o + 5]], [pos[o + 6], pos[o + 7], pos[o + 8]], clip)) for (const p of poly) fn(p[0] + ox, p[1] + oy, p[2] + oz);
        } else {
          fn(pos[o] + ox, pos[o + 1] + oy, pos[o + 2] + oz);
          fn(pos[o + 3] + ox, pos[o + 4] + oy, pos[o + 5] + oz);
          fn(pos[o + 6] + ox, pos[o + 7] + oy, pos[o + 8] + oz);
        }
      }
    };
    forEachVisiblePt(samplePt);
    if (!Number.isFinite(minU)) return { center: bounds.center, radius: bounds.radius };

    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;
    const midW = (minW + maxW) / 2;
    const center = [
      c0[0] + R[0] * midU + U[0] * midV + F[0] * midW,
      c0[1] + R[1] * midU + U[1] * midV + F[1] * midW,
      c0[2] + R[2] * midU + U[2] * midV + F[2] * midW,
    ];
    const isOrtho = (normProjection(state.projection) || savedProjectionForStyle(state.renderMode)) === 'isometric';
    const fov = (34 * Math.PI) / 180;
    const tanHalf = Math.tan(fov / 2);
    const aspect = Math.max(0.2, cssW / Math.max(1, cssH));
    const safeMargin = Math.max(0, Math.min(0.45, Number.isFinite(margin) ? margin : 0.08));
    const fill = Math.max(0.1, 1 - 2 * safeMargin);
    const halfDepth = Math.max(1e-4, (maxW - minW) / 2);

    let reqDist = isOrtho ? 0 : halfDepth * 1.15;
    forEachVisiblePt((px, py, pz) => {
      const dx = px - center[0], dy = py - center[1], dz = pz - center[2];
      const u = Math.abs(dx * R[0] + dy * R[1] + dz * R[2]);
      const v = Math.abs(dx * U[0] + dy * U[1] + dz * U[2]);
      const w = dx * F[0] + dy * F[1] + dz * F[2];
      const du = (isOrtho ? 0 : w) + u / (fill * tanHalf * aspect);
      const dv = (isOrtho ? 0 : w) + v / (fill * tanHalf);
      if (du > reqDist) reqDist = du;
      if (dv > reqDist) reqDist = dv;
    });
    return {
      center,
      radius: bounds.radius,
      customDist: Math.max(bounds.radius * 0.5, reqDist),
      halfDepth,
      bounds,
      ...(focusParts ? { focusParts } : {}),
    };
  }

  /** Picks a readable isometric camera angle for the visible geometry and current up-axis. */
  function computeAutoView(scene, state) {
    if (scene.toolpath) { const { yaw, pitch } = globalThis.cadParsers.resolveSceneOrientation(scene); return { yaw, pitch }; }
    const upAxis = normUpAxis(state.upAxis);
    const { u, v, w } = upFrame(upAxis);
    const clip = sectionPlane(scene, state);
    const explodeOffsets = state.explode?.on ? state.explodeOffsets : null;
    let effectiveHidden = state.hiddenParts;
    if ((!effectiveHidden || !effectiveHidden.size) && state.frame?.focusParts?.size) {
      effectiveHidden = new Set<number>();
      for (let i = 0; i < (scene.parts?.length || 0); i++) if (!state.frame.focusParts.has(i)) effectiveHidden.add(i);
    }
    const bounds = computeVisibleBounds(scene, { hiddenParts: effectiveHidden, explodeOffsets, clip }) || scene.bounds;
    const widthU = Math.max(1e-4, bounds.size[u]);
    const depthV = Math.max(1e-4, bounds.size[v]);
    const heightW = Math.max(1e-4, bounds.size[w]);
    const footprint = Math.max(widthU, depthV);
    const ratio = heightW / footprint;
    const pitch = ratio < 0.32 ? 0.54 : ratio > 1.7 ? 0.30 : 0.40; // ~31° flat, ~23° balanced, ~17° tall

    // Candidate 3/4 isometric corners; bias yaw slightly so the broader face is angled ~33° toward camera.
    const baseYaw = widthU >= depthV ? 0.56 : 0.98;
    const candidates = [baseYaw, Math.PI - baseYaw, -Math.PI + baseYaw, -baseYaw];
    const G = explodeGroups(scene);
    const pos = scene.positions;
    const triCount = scene.triParts.length;
    const hasHidden = Boolean(effectiveHidden && effectiveHidden.size > 0);
    const step = Math.max(1, Math.floor(triCount / 2500));

    let bestYaw = candidates[0], bestScore = -Infinity;
    for (const yaw of candidates) {
      const dirD = [Math.sin(yaw) * Math.cos(pitch), -Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
      const dir = displayToModel(dirD, upAxis);
      let visArea = 0;
      let featureScore = 0;
      for (let t = 0; t < triCount; t += step) {
        if (hasHidden && effectiveHidden.has(scene.triParts[t])) continue;
        const o = t * 9;
        const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
        if (clip && isCutAway(clip, ax, ay, az, 1e-6)) continue;
        const ux = pos[o + 3] - ax, uy = pos[o + 4] - ay, uz = pos[o + 5] - az;
        const vx = pos[o + 6] - ax, vy = pos[o + 7] - ay, vz = pos[o + 8] - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const area = 0.5 * Math.hypot(nx, ny, nz);
        if (area < 1e-10) continue;
        const ndot = (nx * dir[0] + ny * dir[1] + nz * dir[2]) / (2 * area);
        if (ndot > 0.05) {
          visArea += area * ndot;
          // Smaller triangles on front-facing surfaces indicate cutouts, bosses, fillets, and holes.
          featureScore += ndot;
        }
      }
      // If a section cut is active, strongly prefer viewing the exposed cut face!
      const clipBonus = clip ? Math.max(0, dot3(clip.n, dir)) * Math.max(1, featureScore * 0.6) : 0;
      // Scale-invariant area term (independent of mm vs m units) + gentle front-hemisphere preference so symmetric parts face FRONT.
      const areaScale = Math.max(1e-6, bounds.radius * bounds.radius);
      const normVisArea = (visArea / areaScale) * Math.max(1, featureScore * 0.25);
      const frontBias = yaw === candidates[0] ? 1.06 : yaw === candidates[3] ? 1.04 : 1.0;
      const score = (featureScore + normVisArea + clipBonus) * frontBias;
      if (score > bestScore) { bestScore = score; bestYaw = yaw; }
    }
    return { yaw: bestYaw, pitch };
  }

  function groupOffset(state, group) {
    const o = state.explodeOffsets;
    if (!o || !(group >= 0) || group * 3 + 2 >= o.length) return null;
    return [o[group * 3], o[group * 3 + 1], o[group * 3 + 2]];
  }

  function toDisplay(state, pt, group) {
    const o = groupOffset(state, group);
    return o && pt ? add3(pt, o) : pt;
  }

  // ---------- Mesh GPU Data + BVH + Topology + Geometric Feature Detection ----------
  /** Uses the file's own vertex normals; corners without one keep the computed normal. */
  function authoredNormals(scene, computed) {
    const authored = scene.vertexNormals;
    if (authored?.length !== computed.length) return computed;
    // Fast zero-copy check: only clone if any authored normal is missing/zero.
    let firstZero = -1;
    for (let i = 0; i < authored.length; i += 3) {
      if (Math.abs(authored[i]) + Math.abs(authored[i + 1]) + Math.abs(authored[i + 2]) <= 0.5) {
        firstZero = i;
        break;
      }
    }
    if (firstZero < 0) return authored;
    const out = new Float32Array(authored);
    for (let i = firstZero; i < out.length; i += 3) {
      if (Math.abs(out[i]) + Math.abs(out[i + 1]) + Math.abs(out[i + 2]) > 0.5) continue;
      out[i] = computed[i]; out[i + 1] = computed[i + 1]; out[i + 2] = computed[i + 2];
    }
    return out;
  }

  function prepareMeshData(scene) {
    if (scene._gpuData) return scene._gpuData;
    // The import worker usually precomputed this (and the scene cache stored it); compute here otherwise.
    const mesh = scene.meshData?.triCount === scene.triParts.length ? scene.meshData : globalThis.cadParsers.buildMeshData(scene);
    scene._gpuData = { ...mesh, vNormals: authoredNormals(scene, mesh.vNormals), positions: scene.positions };
    return scene._gpuData;
  }

  // ---------- Flat TypedArray BVH (Fast Raycasting without Building Full Topology) ----------
  const BVH_RAY_STACK = new Int32Array(256);

  function getBVH(scene) {
    if (scene._pickBvh) return scene._pickBvh;
    const triCount = scene.triParts?.length || 0;
    const pos = scene.positions;
    if (!triCount || !pos) {
      scene._pickBvh = { triCount: 0, nodeCount: 0, order: new Int32Array(0), boxes: new Float32Array(0), left: new Int32Array(0), right: new Int32Array(0), triBounds: new Float32Array(0), triCentroids: new Float32Array(0), ex: null, offsets: null, offsetVersion: -1 };
      return scene._pickBvh;
    }
    const triBounds = new Float32Array(triCount * 6);
    const triCentroids = new Float32Array(triCount * 3);
    const order = new Int32Array(triCount);
    for (let i = 0; i < triCount; i++) {
      order[i] = i;
      const p9 = i * 9, b6 = i * 6, c3 = i * 3;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      const bx = pos[p9 + 3], by = pos[p9 + 4], bz = pos[p9 + 5];
      const cx = pos[p9 + 6], cy = pos[p9 + 7], cz = pos[p9 + 8];
      triBounds[b6] = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      triBounds[b6 + 1] = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
      triBounds[b6 + 2] = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
      triBounds[b6 + 3] = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      triBounds[b6 + 4] = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
      triBounds[b6 + 5] = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
      triCentroids[c3] = (ax + bx + cx) * (1 / 3);
      triCentroids[c3 + 1] = (ay + by + cy) * (1 / 3);
      triCentroids[c3 + 2] = (az + bz + cz) * (1 / 3);
    }

    const maxNodes = Math.max(1, triCount * 2);
    const boxes = new Float32Array(maxNodes * 6);
    // Internal node: left[n] >= 0 is left child, right[n] is right child.
    // Leaf node: left[n] = -(start + 1), right[n] = end.
    const left = new Int32Array(maxNodes);
    const right = new Int32Array(maxNodes);
    let nodeCount = 0;

    const buildNode = (start: number, end: number): number => {
      const idx = nodeCount++;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let i = start; i < end; i++) {
        const b6 = order[i] * 6;
        if (triBounds[b6] < x0) x0 = triBounds[b6];
        if (triBounds[b6 + 1] < y0) y0 = triBounds[b6 + 1];
        if (triBounds[b6 + 2] < z0) z0 = triBounds[b6 + 2];
        if (triBounds[b6 + 3] > x1) x1 = triBounds[b6 + 3];
        if (triBounds[b6 + 4] > y1) y1 = triBounds[b6 + 4];
        if (triBounds[b6 + 5] > z1) z1 = triBounds[b6 + 5];
      }
      const o6 = idx * 6;
      boxes[o6] = x0; boxes[o6 + 1] = y0; boxes[o6 + 2] = z0;
      boxes[o6 + 3] = x1; boxes[o6 + 4] = y1; boxes[o6 + 5] = z1;
      const count = end - start;
      if (count <= 8) {
        left[idx] = -(start + 1);
        right[idx] = end;
        return idx;
      }
      const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      const midVal = (boxes[o6 + axis] + boxes[o6 + axis + 3]) * 0.5;
      let l = start, r = end - 1;
      while (l <= r) {
        if (triCentroids[order[l] * 3 + axis] < midVal) l += 1;
        else { const tmp = order[l]; order[l] = order[r]; order[r] = tmp; r -= 1; }
      }
      const mid = l > start && l < end ? l : (start + end) >> 1;
      left[idx] = buildNode(start, mid);
      right[idx] = buildNode(mid, end);
      return idx;
    };
    buildNode(0, triCount);
    scene._pickBvh = {
      triCount,
      nodeCount,
      order,
      boxes: boxes.subarray(0, nodeCount * 6),
      left: left.subarray(0, nodeCount),
      right: right.subarray(0, nodeCount),
      triBounds,
      triCentroids,
      ex: null as Float32Array | null,
      offsets: null,
      offsetVersion: -1,
    };
    return scene._pickBvh;
  }

  // O(T) bottom-up refit of flat BVH AABBs for skeletal/motion animation (no topology rebuild!).
  function refitBVH(bvh, pos: Float32Array) {
    if (!bvh?.nodeCount) return;
    const { order, boxes, left, right, nodeCount } = bvh;
    for (let idx = nodeCount - 1; idx >= 0; idx--) {
      const o6 = idx * 6;
      const l = left[idx];
      if (l < 0) {
        const start = -l - 1, end = right[idx];
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for (let i = start; i < end; i++) {
          const p9 = order[i] * 9;
          for (let v = 0; v < 9; v += 3) {
            const x = pos[p9 + v], y = pos[p9 + v + 1], z = pos[p9 + v + 2];
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
            if (z < z0) z0 = z; if (z > z1) z1 = z;
          }
        }
        boxes[o6] = x0; boxes[o6 + 1] = y0; boxes[o6 + 2] = z0;
        boxes[o6 + 3] = x1; boxes[o6 + 4] = y1; boxes[o6 + 5] = z1;
      } else {
        const l6 = l * 6, r6 = right[idx] * 6;
        boxes[o6] = boxes[l6] < boxes[r6] ? boxes[l6] : boxes[r6];
        boxes[o6 + 1] = boxes[l6 + 1] < boxes[r6 + 1] ? boxes[l6 + 1] : boxes[r6 + 1];
        boxes[o6 + 2] = boxes[l6 + 2] < boxes[r6 + 2] ? boxes[l6 + 2] : boxes[r6 + 2];
        boxes[o6 + 3] = boxes[l6 + 3] > boxes[r6 + 3] ? boxes[l6 + 3] : boxes[r6 + 3];
        boxes[o6 + 4] = boxes[l6 + 4] > boxes[r6 + 4] ? boxes[l6 + 4] : boxes[r6 + 4];
        boxes[o6 + 5] = boxes[l6 + 5] > boxes[r6 + 5] ? boxes[l6 + 5] : boxes[r6 + 5];
      }
    }
  }

  // ---------- Spatial BVH + Triangle Adjacency + Circle/Cylinder/Plane Feature Engine ----------
  function buildTopology(scene) {
    if (scene._topo) return scene._topo;
    const gpu = prepareMeshData(scene);
    const bvh = getBVH(scene);
    const triCount = gpu.triCount;
    const pos = scene.positions;
    const fNorm = scene.normals;
    const R = Math.max(1e-4, scene.bounds.radius);
    const quant = 2000 / R;

    const triAdj = Array.from({ length: triCount }, () => []);
    const bMin = scene.bounds.min, bMax = scene.bounds.max;
    const maxAbsQ = Math.max(Math.abs(bMin[0]), Math.abs(bMin[1]), Math.abs(bMin[2]), Math.abs(bMax[0]), Math.abs(bMax[1]), Math.abs(bMax[2])) * quant;
    const qOffX = Number.isFinite(maxAbsQ) && maxAbsQ < 2000000000 ? 0 : Math.round((bMin[0] + bMax[0]) * 0.5 * quant);
    const qOffY = Number.isFinite(maxAbsQ) && maxAbsQ < 2000000000 ? 0 : Math.round((bMin[1] + bMax[1]) * 0.5 * quant);
    const qOffZ = Number.isFinite(maxAbsQ) && maxAbsQ < 2000000000 ? 0 : Math.round((bMin[2] + bMax[2]) * 0.5 * quant);

    // Integer-hashed open-addressed vertex table (zero string keys per triangle!).
    let vHashCap = 16;
    while (vHashCap < triCount * 2) vHashCap <<= 1;
    let vHashMask = vHashCap - 1;
    let vTable = new Int32Array(vHashCap).fill(-1);
    let vDataCap = Math.max(16, (vHashCap * 3) >> 2);
    let vQ = new Int32Array(vDataCap * 3);
    let vPos = new Float32Array(vDataCap * 3);
    let vertCount = 0;

    const internV = (x: number, y: number, z: number): number => {
      const qx = (Math.round(x * quant) - qOffX) | 0;
      const qy = (Math.round(y * quant) - qOffY) | 0;
      const qz = (Math.round(z * quant) - qOffZ) | 0;
      if (vertCount * 10 >= vHashCap * 7) {
        vHashCap <<= 1; vHashMask = vHashCap - 1;
        vTable = new Int32Array(vHashCap).fill(-1);
        for (let id = 0; id < vertCount; id++) {
          const i3 = id * 3;
          let h = (Math.imul(vQ[i3], 73856093) ^ Math.imul(vQ[i3 + 1], 19349663) ^ Math.imul(vQ[i3 + 2], 83492791)) & vHashMask;
          while (vTable[h] >= 0) h = (h + 1) & vHashMask;
          vTable[h] = id;
        }
      }
      let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & vHashMask;
      for (;;) {
        const id = vTable[h];
        if (id < 0) {
          if (vertCount >= vDataCap) {
            vDataCap *= 2;
            const nq = new Int32Array(vDataCap * 3); nq.set(vQ); vQ = nq;
            const np = new Float32Array(vDataCap * 3); np.set(vPos); vPos = np;
          }
          const nid = vertCount++;
          vTable[h] = nid;
          const n3 = nid * 3;
          vQ[n3] = qx; vQ[n3 + 1] = qy; vQ[n3 + 2] = qz;
          vPos[n3] = x; vPos[n3 + 1] = y; vPos[n3 + 2] = z;
          return nid;
        }
        const i3 = id * 3;
        if (vQ[i3] === qx && vQ[i3 + 1] === qy && vQ[i3 + 2] === qz) return id;
        h = (h + 1) & vHashMask;
      }
    };

    // Integer-hashed edge table for adjacency + crease/boundary collection.
    let eHashCap = 16;
    while (eHashCap < triCount * 3) eHashCap <<= 1;
    let eHashMask = eHashCap - 1;
    let eTable = new Int32Array(eHashCap).fill(-1);
    let eDataCap = Math.max(16, (eHashCap * 3) >> 2);
    let eU = new Int32Array(eDataCap), eV = new Int32Array(eDataCap);
    let eT0 = new Int32Array(eDataCap), eT1 = new Int32Array(eDataCap); // -1 if single tri
    const eExtra = new Map<number, number[]>();
    let edgeCount = 0;

    const linkEdge = (a: number, b: number, tri: number) => {
      if (a === b) return;
      const u = a < b ? a : b, v = a < b ? b : a;
      if (edgeCount * 10 >= eHashCap * 7) {
        eHashCap <<= 1; eHashMask = eHashCap - 1;
        eTable = new Int32Array(eHashCap).fill(-1);
        for (let id = 0; id < edgeCount; id++) {
          let h = (Math.imul(eU[id], 73856093) ^ Math.imul(eV[id], 83492791)) & eHashMask;
          while (eTable[h] >= 0) h = (h + 1) & eHashMask;
          eTable[h] = id;
        }
      }
      let h = (Math.imul(u, 73856093) ^ Math.imul(v, 83492791)) & eHashMask;
      for (;;) {
        const id = eTable[h];
        if (id < 0) {
          if (edgeCount >= eDataCap) {
            eDataCap *= 2;
            const g32 = (arr: Int32Array) => { const n = new Int32Array(eDataCap); n.set(arr); return n; };
            eU = g32(eU); eV = g32(eV); eT0 = g32(eT0); eT1 = g32(eT1);
          }
          const nid = edgeCount++;
          eTable[h] = nid;
          eU[nid] = u; eV[nid] = v; eT0[nid] = tri; eT1[nid] = -1;
          return;
        }
        if (eU[id] === u && eV[id] === v) {
          const t0 = eT0[id];
          const t3 = tri * 3;
          const fnx = fNorm[t3], fny = fNorm[t3 + 1], fnz = fNorm[t3 + 2];
          if (eT1[id] < 0) {
            eT1[id] = tri;
            const o3 = t0 * 3;
            const d = fnx * fNorm[o3] + fny * fNorm[o3 + 1] + fnz * fNorm[o3 + 2];
            triAdj[tri].push({ tri: t0, cos: d });
            triAdj[t0].push({ tri, cos: d });
          } else {
            let list = eExtra.get(id);
            if (!list) { list = [t0, eT1[id]]; eExtra.set(id, list); }
            for (let m = 0; m < list.length; m++) {
              const other = list[m], o3 = other * 3;
              const d = fnx * fNorm[o3] + fny * fNorm[o3 + 1] + fnz * fNorm[o3 + 2];
              triAdj[tri].push({ tri: other, cos: d });
              triAdj[other].push({ tri, cos: d });
            }
            list.push(tri);
          }
          return;
        }
        h = (h + 1) & eHashMask;
      }
    };

    for (let i = 0; i < triCount; i++) {
      const p9 = i * 9;
      const ia = internV(pos[p9], pos[p9 + 1], pos[p9 + 2]);
      const ib = internV(pos[p9 + 3], pos[p9 + 4], pos[p9 + 5]);
      const ic = internV(pos[p9 + 6], pos[p9 + 7], pos[p9 + 8]);
      linkEdge(ia, ib, i);
      linkEdge(ib, ic, i);
      linkEdge(ic, ia, i);
    }

    // Collect crease/boundary edges and detect closed circular loops (holes/boss rims)
    const creaseAdj = new Map();
    const creaseVerts = new Map();
    const creaseList = [];
    for (let e = 0; e < edgeCount; e++) {
      const t0 = eT0[e], t1 = eT1[e];
      let isCrease = t1 < 0;
      if (!isCrease) {
        const a3 = t0 * 3, b3 = t1 * 3;
        const d = fNorm[a3] * fNorm[b3] + fNorm[a3 + 1] * fNorm[b3 + 1] + fNorm[a3 + 2] * fNorm[b3 + 2];
        if (d < 0.895) isCrease = true;
      }
      if (!isCrease) continue;
      const u = eU[e], v = eV[e];
      let p1 = creaseVerts.get(u);
      if (!p1) { const u3 = u * 3; p1 = [vPos[u3], vPos[u3 + 1], vPos[u3 + 2]]; creaseVerts.set(u, p1); }
      let p2 = creaseVerts.get(v);
      if (!p2) { const v3 = v * 3; p2 = [vPos[v3], vPos[v3 + 1], vPos[v3 + 2]]; creaseVerts.set(v, p2); }
      creaseList.push([p1, p2]);
      let a1 = creaseAdj.get(u); if (!a1) { a1 = []; creaseAdj.set(u, a1); } a1.push(v);
      let a2 = creaseAdj.get(v); if (!a2) { a2 = []; creaseAdj.set(v, a2); } a2.push(u);
    }

    // Group B-Rep face triangles if present
    const faceTris = new Map();
    if (scene.triFaces) {
      for (let i = 0; i < triCount; i++) {
        const f = scene.triFaces[i];
        if (f >= 0) {
          let list = faceTris.get(f);
          if (!list) { list = []; faceTris.set(f, list); }
          list.push(i);
        }
      }
    }

    const detectedCircles = detectCircularLoops(creaseAdj, creaseVerts, R);
    const allCircles = [...(scene.cadFeatures?.circles || []), ...detectedCircles];

    scene._topo = { bvh, order: bvh.order, triAdj, triBounds: bvh.triBounds, triCentroids: bvh.triCentroids, creaseList, creaseVerts, faceTris, circles: allCircles, triAreas: gpu.triAreas };
    return scene._topo;
  }

  function fitCircle2D(pts2) {
    const n = pts2.length;
    if (n < 4) return null;
    let mx = 0, my = 0;
    for (const [x, y] of pts2) { mx += x; my += y; }
    mx /= n; my /= n;
    let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (const [x, y] of pts2) {
      const u = x - mx, v = y - my;
      suu += u * u; suv += u * v; svv += v * v;
      suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
    }
    const det = suu * svv - suv * suv;
    if (Math.abs(det) < 1e-10) return null;
    const b1 = 0.5 * (suuu + suvv), b2 = 0.5 * (svvv + svuu);
    const uc = (b1 * svv - b2 * suv) / det;
    const vc = (suu * b2 - suv * b1) / det;
    const cx = mx + uc, cy = my + vc;
    let rSum = 0;
    for (const [x, y] of pts2) rSum += Math.hypot(x - cx, y - cy);
    const r = rSum / n;
    if (!(r > 1e-5)) return null;
    let err2 = 0;
    for (const [x, y] of pts2) { const dr = Math.hypot(x - cx, y - cy) - r; err2 += dr * dr; }
    const rms = Math.sqrt(err2 / n);
    return { cx, cy, r, rms };
  }

  function detectCircularLoops(creaseAdj, creaseVerts, R) {
    const visited = new Set();
    const circles = [];
    for (const [startK, nbrs] of creaseAdj) {
      if (nbrs.length !== 2) continue;
      for (const nextK of nbrs) {
        const edgeKey = startK < nextK ? `${startK}|${nextK}` : `${nextK}|${startK}`;
        if (visited.has(edgeKey)) continue;
        const loop = [startK];
        let prev = startK, cur = nextK, guard = 512;
        let closed = false;
        while (guard-- > 0) {
          const ek = prev < cur ? `${prev}|${cur}` : `${cur}|${prev}`;
          visited.add(ek);
          if (cur === startK) { closed = true; break; }
          loop.push(cur);
          const list = creaseAdj.get(cur);
          if (!list || list.length !== 2) break;
          const nxt = list[0] === prev ? list[1] : list[0];
          prev = cur; cur = nxt;
        }
        if (!closed || loop.length < 8) continue;
        const pts = loop.map((k) => creaseVerts.get(k)).filter(Boolean);
        if (pts.length < 8) continue;
        let nx = 0, ny = 0, nz = 0, cx0 = 0, cy0 = 0, cz0 = 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          nx += (a[1] - b[1]) * (a[2] + b[2]);
          ny += (a[2] - b[2]) * (a[0] + b[0]);
          nz += (a[0] - b[0]) * (a[1] + b[1]);
          cx0 += a[0]; cy0 += a[1]; cz0 += a[2];
        }
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen < 1e-8) continue;
        const normal = [nx / nLen, ny / nLen, nz / nLen];
        const mean = [cx0 / pts.length, cy0 / pts.length, cz0 / pts.length];
        let planeErr = 0;
        for (const p of pts) planeErr = Math.max(planeErr, Math.abs(dot3(sub3(p, mean), normal)));
        if (planeErr > R * 0.015) continue;
        const basis = orthoBasis(normal);
        const pts2 = pts.map((p) => {
          const d = sub3(p, mean);
          return [dot3(d, basis.x), dot3(d, basis.y)];
        });
        const fit = fitCircle2D(pts2);
        if (!fit || fit.rms > fit.r * 0.03 || fit.r < R * 0.015) continue;
        const center = add3(mean, add3(scale3(basis.x, fit.cx), scale3(basis.y, fit.cy)));
        circles.push({ center, normal, axisX: basis.x, axisY: basis.y, radius: fit.r, diameter: fit.r * 2, full: true, exact: false });
      }
    }
    return circles;
  }

  function rayAabbDist(x0, y0, z0, x1, y1, z1, ox, oy, oz, ix, iy, iz, maxT) {
    const t1 = (x0 - ox) * ix, t2 = (x1 - ox) * ix;
    let tmin = t1 < t2 ? t1 : t2, tmax = t1 > t2 ? t1 : t2;
    const t3 = (y0 - oy) * iy, t4 = (y1 - oy) * iy;
    const ty0 = t3 < t4 ? t3 : t4, ty1 = t3 > t4 ? t3 : t4;
    if (ty0 > tmin) tmin = ty0;
    if (ty1 < tmax) tmax = ty1;
    const t5 = (z0 - oz) * iz, t6 = (z1 - oz) * iz;
    const tz0 = t5 < t6 ? t5 : t6, tz1 = t5 > t6 ? t5 : t6;
    if (tz0 > tmin) tmin = tz0;
    if (tz1 < tmax) tmax = tz1;
    return tmax >= (tmin > 0 ? tmin : 0) && tmin < maxT ? (tmin > 0 ? tmin : 0) : Infinity;
  }

  // Bounds of the offsets inside each flat BVH node, so the static tree still culls displaced (exploded) groups.
  function nodeOffsetRange(bvh, ids, offsets, version) {
    if (bvh.offsets === offsets && bvh.offsetVersion === version) return;
    const { nodeCount, left, right, order } = bvh;
    let ex: Float32Array = bvh.ex;
    if (!ex || ex.length !== nodeCount * 6) ex = bvh.ex = new Float32Array(nodeCount * 6);
    for (let idx = nodeCount - 1; idx >= 0; idx--) {
      const o6 = idx * 6;
      const l = left[idx];
      if (l < 0) {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        const start = -l - 1, end = right[idx];
        for (let k = start; k < end; k++) {
          const g3 = ids[order[k]] * 3;
          const ox = offsets[g3] || 0, oy = offsets[g3 + 1] || 0, oz = offsets[g3 + 2] || 0;
          if (ox < x0) x0 = ox; if (ox > x1) x1 = ox;
          if (oy < y0) y0 = oy; if (oy > y1) y1 = oy;
          if (oz < z0) z0 = oz; if (oz > z1) z1 = oz;
        }
        ex[o6] = x0; ex[o6 + 1] = y0; ex[o6 + 2] = z0;
        ex[o6 + 3] = x1; ex[o6 + 4] = y1; ex[o6 + 5] = z1;
      } else {
        const l6 = l * 6, r6 = right[idx] * 6;
        ex[o6] = ex[l6] < ex[r6] ? ex[l6] : ex[r6];
        ex[o6 + 1] = ex[l6 + 1] < ex[r6 + 1] ? ex[l6 + 1] : ex[r6 + 1];
        ex[o6 + 2] = ex[l6 + 2] < ex[r6 + 2] ? ex[l6 + 2] : ex[r6 + 2];
        ex[o6 + 3] = ex[l6 + 3] > ex[r6 + 3] ? ex[l6 + 3] : ex[r6 + 3];
        ex[o6 + 4] = ex[l6 + 4] > ex[r6 + 4] ? ex[l6 + 4] : ex[r6 + 4];
        ex[o6 + 5] = ex[l6 + 5] > ex[r6 + 5] ? ex[l6 + 5] : ex[r6 + 5];
      }
    }
    bvh.offsets = offsets;
    bvh.offsetVersion = version;
  }

  function raycastMesh(scene, origin, dir, { offsets = null, offsetVersion = 0, clip = null, hidden = null } = {}) {
    const bvh = getBVH(scene);
    if (!bvh.nodeCount) return null;
    const ids = explodeGroups(scene).ids;
    if (offsets) nodeOffsetRange(bvh, ids, offsets, offsetVersion);
    const { boxes, left, right, order, ex } = bvh;
    const pos = scene.positions;
    const fNorm = scene.normals;
    const tParts = scene.triParts;
    const hasHidden = Boolean(hidden && hidden.size > 0);
    const ox0 = origin[0], oy0 = origin[1], oz0 = origin[2];
    const rdx = dir[0], rdy = dir[1], rdz = dir[2];
    const ix = Math.abs(rdx) > 1e-12 ? 1 / rdx : 1e12;
    const iy = Math.abs(rdy) > 1e-12 ? 1 / rdy : 1e12;
    const iz = Math.abs(rdz) > 1e-12 ? 1 / rdz : 1e12;

    const rootHit = offsets
      ? rayAabbDist(boxes[0] + ex[0], boxes[1] + ex[1], boxes[2] + ex[2], boxes[3] + ex[3], boxes[4] + ex[4], boxes[5] + ex[5], ox0, oy0, oz0, ix, iy, iz, Infinity)
      : rayAabbDist(boxes[0], boxes[1], boxes[2], boxes[3], boxes[4], boxes[5], ox0, oy0, oz0, ix, iy, iz, Infinity);
    if (rootHit === Infinity) return null;

    let bestT = Infinity, bestTri = -1, bestU = 0, bestV = 0;
    const stack = BVH_RAY_STACK;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      const l = left[node];
      if (l < 0) {
        const start = -l - 1, end = right[node];
        for (let k = start; k < end; k++) {
          const i = order[k];
          if (hasHidden && hidden.has(tParts[i])) continue;
          const p9 = i * 9;
          let ox = ox0, oy = oy0, oz = oz0;
          if (offsets) {
            const g3 = ids[i] * 3;
            ox -= offsets[g3]; oy -= offsets[g3 + 1]; oz -= offsets[g3 + 2];
          }
          const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
          const e1x = pos[p9 + 3] - ax, e1y = pos[p9 + 4] - ay, e1z = pos[p9 + 5] - az;
          const e2x = pos[p9 + 6] - ax, e2y = pos[p9 + 7] - ay, e2z = pos[p9 + 8] - az;
          const hx = rdy * e2z - rdz * e2y, hy = rdz * e2x - rdx * e2z, hz = rdx * e2y - rdy * e2x;
          const det = e1x * hx + e1y * hy + e1z * hz;
          if (det > -1e-9 && det < 1e-9) continue;
          const inv = 1 / det;
          const sx = ox - ax, sy = oy - ay, sz = oz - az;
          const u = (sx * hx + sy * hy + sz * hz) * inv;
          if (u < -1e-6 || u > 1 + 1e-6) continue;
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
          const v = (rdx * qx + rdy * qy + rdz * qz) * inv;
          if (v < -1e-6 || u + v > 1 + 1e-6) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (!(t > 1e-5 && t < bestT)) continue;
          if (clip && isCutAway(clip, ox + rdx * t, oy + rdy * t, oz + rdz * t)) continue;
          bestT = t; bestTri = i; bestU = u; bestV = v;
        }
      } else {
        const r = right[node];
        const l6 = l * 6, r6 = r * 6;
        const dl = offsets
          ? rayAabbDist(boxes[l6] + ex[l6], boxes[l6 + 1] + ex[l6 + 1], boxes[l6 + 2] + ex[l6 + 2], boxes[l6 + 3] + ex[l6 + 3], boxes[l6 + 4] + ex[l6 + 4], boxes[l6 + 5] + ex[l6 + 5], ox0, oy0, oz0, ix, iy, iz, bestT)
          : rayAabbDist(boxes[l6], boxes[l6 + 1], boxes[l6 + 2], boxes[l6 + 3], boxes[l6 + 4], boxes[l6 + 5], ox0, oy0, oz0, ix, iy, iz, bestT);
        const dr = offsets
          ? rayAabbDist(boxes[r6] + ex[r6], boxes[r6 + 1] + ex[r6 + 1], boxes[r6 + 2] + ex[r6 + 2], boxes[r6 + 3] + ex[r6 + 3], boxes[r6 + 4] + ex[r6 + 4], boxes[r6 + 5] + ex[r6 + 5], ox0, oy0, oz0, ix, iy, iz, bestT)
          : rayAabbDist(boxes[r6], boxes[r6 + 1], boxes[r6 + 2], boxes[r6 + 3], boxes[r6 + 4], boxes[r6 + 5], ox0, oy0, oz0, ix, iy, iz, bestT);
        // Front-to-back traversal: push farther child first so nearer child is popped first and shrinks bestT.
        if (dl < Infinity && dr < Infinity) {
          if (dl <= dr) { if (sp + 2 <= stack.length) { stack[sp++] = r; stack[sp++] = l; } }
          else { if (sp + 2 <= stack.length) { stack[sp++] = l; stack[sp++] = r; } }
        } else if (dl < Infinity) {
          if (sp + 1 <= stack.length) stack[sp++] = l;
        } else if (dr < Infinity) {
          if (sp + 1 <= stack.length) stack[sp++] = r;
        }
      }
    }
    if (bestTri < 0) return null;
    let nx = fNorm[bestTri * 3], ny = fNorm[bestTri * 3 + 1], nz = fNorm[bestTri * 3 + 2];
    if (nx * rdx + ny * rdy + nz * rdz > 0) { nx = -nx; ny = -ny; nz = -nz; }
    const group = ids[bestTri];
    const shiftX = offsets ? offsets[group * 3] : 0;
    const shiftY = offsets ? offsets[group * 3 + 1] : 0;
    const shiftZ = offsets ? offsets[group * 3 + 2] : 0;
    return {
      t: bestT,
      triIdx: bestTri,
      part: tParts[bestTri],
      group,
      point: [ox0 - shiftX + rdx * bestT, oy0 - shiftY + rdy * bestT, oz0 - shiftZ + rdz * bestT],
      normal: [nx, ny, nz],
      u: bestU,
      v: bestV,
    };
  }

  function pickHit3D(scene, cam, lx, ly, cssW, cssH, opts) {
    const ray = screenRay(cam, lx, ly, cssW, cssH);
    return raycastMesh(scene, ray.origin, ray.dir, opts);
  }

  function detectMeshCylinder(scene, topo, seedTri) {
    const fNorm = scene.normals;
    const pos = scene.positions;
    const visited = new Set([seedTri]);
    const queue = [seedTri];
    const axisAccum = [0, 0, 0];
    let curvedPairs = 0;

    let qHead = 0;
    while (qHead < queue.length && visited.size < 2000) {
      const t = queue[qHead++];
      const nt = [fNorm[t * 3], fNorm[t * 3 + 1], fNorm[t * 3 + 2]];
      for (const nb of topo.triAdj[t]) {
        if (nb.cos < 0.72) continue;
        if (nb.cos < 0.9992) {
          const nn = [fNorm[nb.tri * 3], fNorm[nb.tri * 3 + 1], fNorm[nb.tri * 3 + 2]];
          let c = cross3(nt, nn);
          const cl = len3(c);
          if (cl > 1e-5) {
            c = scale3(c, 1 / cl);
            if (curvedPairs > 0 && dot3(c, axisAccum) < 0) c = scale3(c, -1);
            axisAccum[0] += c[0]; axisAccum[1] += c[1]; axisAccum[2] += c[2];
            curvedPairs += 1;
          }
        }
        if (!visited.has(nb.tri)) { visited.add(nb.tri); queue.push(nb.tri); }
      }
    }
    if (curvedPairs < 4 || visited.size < 8) return null;
    const axisLen = len3(axisAccum);
    if (axisLen < 1e-5) return null;
    const axisDir = scale3(axisAccum, 1 / axisLen);

    const tris = [...visited];
    for (const t of tris) {
      const d = Math.abs(fNorm[t * 3] * axisDir[0] + fNorm[t * 3 + 1] * axisDir[1] + fNorm[t * 3 + 2] * axisDir[2]);
      if (d > 0.14) return null;
    }

    const basis = orthoBasis(axisDir);
    const pts2 = [];
    let zMin = Infinity, zMax = -Infinity;
    for (const t of tris) {
      const p9 = t * 9;
      for (let c = 0; c < 3; c++) {
        const vx = pos[p9 + c * 3], vy = pos[p9 + c * 3 + 1], vz = pos[p9 + c * 3 + 2];
        pts2.push([vx * basis.x[0] + vy * basis.x[1] + vz * basis.x[2], vx * basis.y[0] + vy * basis.y[1] + vz * basis.y[2]]);
        const z = vx * axisDir[0] + vy * axisDir[1] + vz * axisDir[2];
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
      }
    }
    const fit = fitCircle2D(pts2);
    if (!fit || fit.rms > fit.r * 0.035) return null;
    const angles = pts2.map(([x, y]) => Math.atan2(y - fit.cy, x - fit.cx)).sort((a, b) => a - b);
    let maxGap = (angles[0] + Math.PI * 2) - angles[angles.length - 1];
    for (let i = 0; i + 1 < angles.length; i++) maxGap = Math.max(maxGap, angles[i + 1] - angles[i]);
    if (Math.PI * 2 - maxGap < Math.PI * 0.4) return null;

    const zMid = (zMin + zMax) * 0.5;
    const center = add3(add3(scale3(basis.x, fit.cx), scale3(basis.y, fit.cy)), scale3(axisDir, zMid));
    let inward = 0;
    for (const t of tris) {
      const p9 = t * 9;
      const mx = (pos[p9] + pos[p9 + 3] + pos[p9 + 6]) / 3;
      const my = (pos[p9 + 1] + pos[p9 + 4] + pos[p9 + 7]) / 3;
      const mz = (pos[p9 + 2] + pos[p9 + 5] + pos[p9 + 8]) / 3;
      const toC = sub3(center, [mx, my, mz]);
      const radial = sub3(toC, scale3(axisDir, dot3(toC, axisDir)));
      inward += radial[0] * fNorm[t * 3] + radial[1] * fNorm[t * 3 + 1] + radial[2] * fNorm[t * 3 + 2];
    }
    return {
      kind: 'cylinder',
      exact: false,
      axisOrigin: center,
      axisDir,
      axisX: basis.x,
      axisY: basis.y,
      center,
      radius: fit.r,
      diameter: fit.r * 2,
      isHole: inward > 0,
      triangles: tris,
    };
  }

  function detectMeshPlane(scene, topo, seedTri) {
    const fNorm = scene.normals;
    const pos = scene.positions;
    const n0 = [fNorm[seedTri * 3], fNorm[seedTri * 3 + 1], fNorm[seedTri * 3 + 2]];
    const p0 = [pos[seedTri * 9], pos[seedTri * 9 + 1], pos[seedTri * 9 + 2]];
    const tol = Math.max(1e-4, scene.bounds.radius * 0.0025);
    const visited = new Set([seedTri]);
    const queue = [seedTri];
    let qHead = 0;
    while (qHead < queue.length && visited.size < 4000) {
      const t = queue[qHead++];
      for (const nb of topo.triAdj[t]) {
        if (visited.has(nb.tri)) continue;
        const nn = [fNorm[nb.tri * 3], fNorm[nb.tri * 3 + 1], fNorm[nb.tri * 3 + 2]];
        if (dot3(n0, nn) < 0.994) continue;
        const c3 = nb.tri * 3;
        const dPlane = Math.abs(
          (topo.triCentroids[c3] - p0[0]) * n0[0] +
          (topo.triCentroids[c3 + 1] - p0[1]) * n0[1] +
          (topo.triCentroids[c3 + 2] - p0[2]) * n0[2],
        );
        if (dPlane > tol) continue;
        visited.add(nb.tri);
        queue.push(nb.tri);
      }
    }
    let areaSum = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
    const tris = [...visited];
    for (const t of tris) {
      const a = topo.triAreas[t] || 1e-6;
      areaSum += a;
      cx += topo.triCentroids[t * 3] * a;
      cy += topo.triCentroids[t * 3 + 1] * a;
      cz += topo.triCentroids[t * 3 + 2] * a;
      nx += fNorm[t * 3] * a; ny += fNorm[t * 3 + 1] * a; nz += fNorm[t * 3 + 2] * a;
    }
    const centroid = [cx / areaSum, cy / areaSum, cz / areaSum];
    const normal = norm3([nx, ny, nz]);
    return { kind: 'plane', exact: false, origin: centroid, centroid, normal, area: areaSum, triangles: tris };
  }

  function analyzeFeature(scene, hit, cam, lx, ly, cssW, cssH) {
    const feat = analyzeFeatureAt(scene, hit, cam, lx, ly, cssW, cssH);
    if (feat) feat.group = hit.group ?? -1;
    return feat;
  }

  function analyzeFeatureAt(scene, hit, cam, lx, ly, cssW, cssH) {
    const topo = buildTopology(scene);
    const cyl = detectMeshCylinder(scene, topo, hit.triIdx);
    if (cyl) {
      const d = sub3(hit.point, cyl.axisOrigin);
      const center = add3(cyl.axisOrigin, scale3(cyl.axisDir, dot3(d, cyl.axisDir)));
      return { ...cyl, center, hitPoint: hit.point };
    }

    let bestCircle = null, bestCirclePx = 14;
    for (const c of topo.circles) {
      const d = sub3(hit.point, c.center);
      const planeD = Math.abs(dot3(d, c.normal));
      const inPlane = sub3(d, scale3(c.normal, dot3(d, c.normal)));
      const rimDist = Math.abs(len3(inPlane) - c.radius);
      const totalD = Math.hypot(planeD, rimDist);
      const px = totalD / Math.max(1e-6, cam.worldPerPx);
      if (px < bestCirclePx) {
        bestCirclePx = px;
        const b = c.axisX ? { x: c.axisX, y: c.axisY, z: c.normal } : orthoBasis(c.normal);
        bestCircle = {
          kind: 'circle',
          exact: !!c.exact,
          center: c.center,
          normal: c.normal,
          axisOrigin: c.center,
          axisDir: c.normal,
          axisX: b.x,
          axisY: b.y,
          radius: c.radius,
          diameter: c.diameter,
          isHole: false,
          hitPoint: hit.point,
        };
      }
    }
    if (bestCircle) return bestCircle;

    // 2. Exact B-Rep face from STEP / IGES
    const faceId = scene.triFaces?.[hit.triIdx];
    const cadFace = faceId >= 0 ? scene.cadFeatures?.faces?.[faceId] : null;
    if (cadFace) {
      const tris = topo.faceTris.get(faceId) || [hit.triIdx];
      if (cadFace.kind === 'cylinder') {
        const d = sub3(hit.point, cadFace.axisOrigin);
        const along = dot3(d, cadFace.axisDir);
        const center = add3(cadFace.axisOrigin, scale3(cadFace.axisDir, along));
        const b = orthoBasis(cadFace.axisDir);
        return { ...cadFace, center, axisX: b.x, axisY: b.y, triangles: tris, hitPoint: hit.point };
      }
      if (cadFace.kind === 'plane') {
        let aSum = 0, cx = 0, cy = 0, cz = 0;
        for (const t of tris) {
          const a = topo.triAreas[t] || 1e-6;
          aSum += a;
          cx += topo.triCentroids[t * 3] * a;
          cy += topo.triCentroids[t * 3 + 1] * a;
          cz += topo.triCentroids[t * 3 + 2] * a;
        }
        return { ...cadFace, centroid: aSum ? [cx / aSum, cy / aSum, cz / aSum] : hit.point, triangles: tris, hitPoint: hit.point };
      }
      if (cadFace.kind === 'sphere' || cadFace.kind === 'cone' || cadFace.kind === 'torus') {
        const b = orthoBasis(cadFace.axisDir || hit.normal);
        return { ...cadFace, center: cadFace.center || cadFace.axisOrigin || hit.point, normal: cadFace.axisDir || hit.normal, axisX: b.x, axisY: b.y, triangles: tris, hitPoint: hit.point };
      }
    }

    // 3. Mesh planar face detection
    const plane = detectMeshPlane(scene, topo, hit.triIdx);
    if (plane && plane.triangles.length >= 1) {
      return { ...plane, hitPoint: hit.point };
    }

    // 5. Fallback surface point
    return { kind: 'point', exact: false, point: hit.point, normal: hit.normal, hitPoint: hit.point };
  }

  function computeSingleMeasurement(feat) {
    if (!feat) return null;
    if (feat.kind === 'circle' || feat.kind === 'cylinder' || feat.kind === 'sphere' || feat.kind === 'cone') {
      const c = feat.center || feat.axisOrigin;
      const ax = feat.axisX || orthoBasis(feat.axisDir || feat.normal || [0, 0, 1]).x;
      const r = feat.radius;
      const p0 = add3(c, scale3(ax, -r));
      const p1 = add3(c, scale3(ax, r));
      const label = feat.kind === 'sphere' ? 'Sphere' : feat.kind === 'circle' ? 'Circle' : feat.isHole ? 'Hole' : 'Cylinder';
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'diameter',
        label,
        value: feat.diameter,
        radius: r,
        exact: !!feat.exact,
        center: c,
        normal: feat.axisDir || feat.normal || [0, 0, 1],
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: feat,
      };
    }
    return null;
  }

  function computePairMeasurement(a, b) {
    if (!a || !b) return null;
    const isCyl = (f) => f.kind === 'circle' || f.kind === 'cylinder' || f.kind === 'sphere';
    const ptOf = (f) => f.center || f.hitPoint || f.centroid || f.point || f.origin;

    if (a.kind === 'plane' && b.kind === 'plane') {
      const cosA = Math.min(1, Math.max(-1, dot3(a.normal, b.normal)));
      const absCos = Math.abs(cosA);
      if (absCos > 0.995) {
        const diff = sub3(b.origin, a.origin);
        const signed = dot3(diff, a.normal);
        const dist = Math.abs(signed);
        const p0 = a.hitPoint || a.centroid;
        const p1 = add3(p0, scale3(a.normal, signed));
        return {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'distance',
          label: 'Face–Face',
          value: dist,
          exact: !!(a.exact && b.exact),
          p0,
          p1,
          delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
          featureA: a,
          featureB: b,
        };
      }
      const angle = (Math.acos(absCos) * 180) / Math.PI;
      const p0 = a.hitPoint || a.centroid;
      const p1 = b.hitPoint || b.centroid;
      const dist = dist3(p0, p1);
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'angle',
        label: 'Face Angle',
        value: dist,
        angle,
        exact: !!(a.exact && b.exact),
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: a,
        featureB: b,
      };
    }

    if (isCyl(a) && isCyl(b)) {
      const p0 = a.center, p1 = b.center;
      let dist = dist3(p0, p1);
      if (a.axisDir && b.axisDir && Math.abs(dot3(a.axisDir, b.axisDir)) > 0.995) {
        const diff = sub3(p1, p0);
        const perp = sub3(diff, scale3(a.axisDir, dot3(diff, a.axisDir)));
        dist = len3(perp);
        const p1Aligned = add3(p0, perp);
        return {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'distance',
          label: 'Center–Center',
          value: dist,
          exact: !!(a.exact && b.exact),
          p0,
          p1: p1Aligned,
          delta: [Math.abs(p1Aligned[0] - p0[0]), Math.abs(p1Aligned[1] - p0[1]), Math.abs(p1Aligned[2] - p0[2])],
          featureA: a,
          featureB: b,
        };
      }
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'distance',
        label: 'Center–Center',
        value: dist,
        exact: !!(a.exact && b.exact),
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: a,
        featureB: b,
      };
    }

    if ((isCyl(a) && b.kind === 'plane') || (isCyl(b) && a.kind === 'plane')) {
      const cyl = isCyl(a) ? a : b;
      const pl = a.kind === 'plane' ? a : b;
      const signed = dot3(sub3(cyl.center, pl.origin), pl.normal);
      const p0 = cyl.center;
      const p1 = sub3(p0, scale3(pl.normal, signed));
      return {
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: 'distance',
        label: 'Axis–Face',
        value: Math.abs(signed),
        exact: !!(a.exact && b.exact),
        p0,
        p1,
        delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
        featureA: a,
        featureB: b,
      };
    }

    const p0 = ptOf(a), p1 = ptOf(b);
    return {
      id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'distance',
      label: 'Point–Point',
      value: dist3(p0, p1),
      exact: false,
      p0,
      p1,
      delta: [Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2])],
      featureA: a,
      featureB: b,
    };
  }

  // ---------- Triangle-Clipped 3D Surface Decal Painting (Corner-Wrapping Brush) ----------
  function distPtToSeg3(p, a, b) {
    const ab = sub3(b, a);
    const l2 = dot3(ab, ab);
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / l2)) : 0;
    const q = add3(a, scale3(ab, t));
    return { dist: dist3(p, q), q };
  }

  function buildCapsule2D(ax, ay, bx, by, r, segs = 10) {
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    const poly = [];
    if (len < r * 0.08) {
      const n = Math.max(8, segs);
      for (let i = 0; i < n; i++) {
        const ang = (Math.PI * 2 * i) / n;
        poly.push([ax + Math.cos(ang) * r, ay + Math.sin(ang) * r]);
      }
      return poly;
    }
    const base = Math.atan2(dy, dx);
    const half = Math.max(4, Math.floor(segs / 2));
    for (let i = 0; i <= half; i++) {
      const ang = base - Math.PI / 2 + (Math.PI * i) / half;
      poly.push([bx + Math.cos(ang) * r, by + Math.sin(ang) * r]);
    }
    for (let i = 0; i <= half; i++) {
      const ang = base + Math.PI / 2 + (Math.PI * i) / half;
      poly.push([ax + Math.cos(ang) * r, ay + Math.sin(ang) * r]);
    }
    return poly;
  }

  function clipPolyHalfPlane2D(poly, ax, ay, bx, by) {
    if (!poly.length) return [];
    const ex = bx - ax, ey = by - ay;
    const inside = (p) => ex * (p[1] - ay) - ey * (p[0] - ax) >= -1e-7;
    const out = [];
    let s = poly[poly.length - 1];
    let sIn = inside(s);
    for (let i = 0; i < poly.length; i++) {
      const e = poly[i];
      const eIn = inside(e);
      if (eIn !== sIn) {
        const ds = ex * (s[1] - ay) - ey * (s[0] - ax);
        const de = ex * (e[1] - ay) - ey * (e[0] - ax);
        const t = Math.abs(ds - de) > 1e-12 ? ds / (ds - de) : 0;
        out.push([s[0] + (e[0] - s[0]) * t, s[1] + (e[1] - s[1]) * t]);
      }
      if (eIn) out.push(e);
      s = e; sIn = eIn;
    }
    return out;
  }

  function stampBrushSegment(scene, hitA, hitB, radius, rgb, outPos, outNorm, outAo, outCol, outGroup) {
    const groupIds = explodeGroups(scene).ids;
    const topo = buildTopology(scene);
    const gpu = prepareMeshData(scene);
    const pos = scene.positions;
    const fNorm = scene.normals;
    const pA = hitA.point, pB = hitB.point;
    const seeds = hitA.triIdx === hitB.triIdx ? [hitA.triIdx] : [hitA.triIdx, hitB.triIdx];

    // Surface-connected BFS from hit triangles wraps smoothly over chamfers and 90-deg corners without bleeding through thin walls.
    const visited = new Set(seeds);
    const queue = [...seeds];
    const reached = [];
    const maxDist = radius * 1.15;

    let qHead = 0;
    const minX = Math.min(pA[0], pB[0]) - maxDist, maxX = Math.max(pA[0], pB[0]) + maxDist;
    const minY = Math.min(pA[1], pB[1]) - maxDist, maxY = Math.max(pA[1], pB[1]) + maxDist;
    const minZ = Math.min(pA[2], pB[2]) - maxDist, maxZ = Math.max(pA[2], pB[2]) + maxDist;
    while (qHead < queue.length && visited.size < 260) {
      const t = queue[qHead++];
      const p9 = t * 9;
      const v0 = [pos[p9], pos[p9 + 1], pos[p9 + 2]];
      const v1 = [pos[p9 + 3], pos[p9 + 4], pos[p9 + 5]];
      const v2 = [pos[p9 + 6], pos[p9 + 7], pos[p9 + 8]];
      const b6 = t * 6;
      if (topo.triBounds[b6 + 3] < minX || topo.triBounds[b6] > maxX ||
          topo.triBounds[b6 + 4] < minY || topo.triBounds[b6 + 1] > maxY ||
          topo.triBounds[b6 + 5] < minZ || topo.triBounds[b6 + 2] > maxZ) continue;
      reached.push([t, v0, v1, v2]);
      for (const nb of topo.triAdj[t]) {
        if (!visited.has(nb.tri)) { visited.add(nb.tri); queue.push(nb.tri); }
      }
    }

    const eps = Math.max(1e-4, scene.bounds.radius * 0.0012);
    for (const [t, v0, v1, v2] of reached) {
      const n = [fNorm[t * 3], fNorm[t * 3 + 1], fNorm[t * 3 + 2]];
      const dA = dot3(sub3(pA, v0), n);
      const dB = dot3(sub3(pB, v0), n);
      const dMin = Math.min(Math.abs(dA), Math.abs(dB));
      if (dMin >= radius * 0.96) continue;
      // Exact 3D sphere-plane intersection radius keeps strokes flush across 90-degree corners.
      const rEff = Math.sqrt(Math.max(1e-8, radius * radius - dMin * dMin));
      const e1 = sub3(v1, v0);
      const e1Len = len3(e1);
      if (e1Len < 1e-8) continue;
      const ux = scale3(e1, 1 / e1Len);
      const uy = cross3(n, ux);
      const to2 = (p) => { const d = sub3(p, v0); return [dot3(d, ux), dot3(d, uy)]; };
      const a2 = [0, 0], b2 = [e1Len, 0], c2 = to2(v2);
      const orient = (b2[0] - a2[0]) * (c2[1] - a2[1]) - (b2[1] - a2[1]) * (c2[0] - a2[0]);
      if (Math.abs(orient) < 1e-9) continue;
      const pA2 = to2(sub3(pA, scale3(n, dA)));
      const pB2 = to2(sub3(pB, scale3(n, dB)));

      let poly = buildCapsule2D(pA2[0], pA2[1], pB2[0], pB2[1], rEff, 10);
      const triEdges = orient > 0 ? [[a2, b2], [b2, c2], [c2, a2]] : [[a2, c2], [c2, b2], [b2, a2]];
      for (const [ea, eb] of triEdges) {
        poly = clipPolyHalfPlane2D(poly, ea[0], ea[1], eb[0], eb[1]);
        if (poly.length < 3) break;
      }
      if (poly.length < 3) continue;

      const to3 = (pt2) => [
        v0[0] + ux[0] * pt2[0] + uy[0] * pt2[1] + n[0] * eps,
        v0[1] + ux[1] * pt2[0] + uy[1] * pt2[1] + n[1] * eps,
        v0[2] + ux[2] * pt2[0] + uy[2] * pt2[1] + n[2] * eps,
      ];
      const ao = (gpu.vAo[t * 3] + gpu.vAo[t * 3 + 1] + gpu.vAo[t * 3 + 2]) / 3;
      const p0 = to3(poly[0]);
      for (let i = 1; i + 1 < poly.length; i++) {
        const p1 = to3(poly[i]), p2 = to3(poly[i + 1]);
        outPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
        outNorm.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
        outAo.push(ao, ao, ao);
        outCol.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2]);
        outGroup?.push(groupIds[t], groupIds[t], groupIds[t]);
      }
    }
  }

  function smartFillTriangles(scene, seedTri, fillPaint, { angleDeg = 15, edgeDetection = true } = {}) {
    const topo = buildTopology(scene);
    const triCount = scene.triParts.length;
    if (seedTri < 0 || seedTri >= triCount) return [];

    if (edgeDetection && angleDeg <= 0.5 && scene.triFaces && scene.triFaces[seedTri] >= 0) {
      const fId = scene.triFaces[seedTri];
      const list = topo.faceTris.get(fId);
      if (list?.length) return list;
    }

    const samePaint = (tA, tB) => {
      const oA = tA * 12, oB = tB * 12;
      const aA = fillPaint[oA + 3], aB = fillPaint[oB + 3];
      if (aA < 0.5 && aB < 0.5) return true;
      if (Math.abs(aA - aB) > 0.2) return false;
      return Math.abs(fillPaint[oA] - fillPaint[oB]) < 0.04 &&
        Math.abs(fillPaint[oA + 1] - fillPaint[oB + 1]) < 0.04 &&
        Math.abs(fillPaint[oA + 2] - fillPaint[oB + 2]) < 0.04;
    };

    const cosLimit = Math.cos((Math.max(2, angleDeg) * Math.PI) / 180);
    const visited = new Set([seedTri]);
    const queue = [seedTri];
    for (let i = 0; i < queue.length; i++) {
      const t = queue[i];
      for (const nb of topo.triAdj[t]) {
        if (visited.has(nb.tri)) continue;
        if (edgeDetection) {
          if (nb.cos < cosLimit) continue;
        } else {
          if (!samePaint(seedTri, nb.tri)) continue;
        }
        visited.add(nb.tri);
        queue.push(nb.tri);
      }
    }
    return [...visited];
  }

  function paintTriangles(paint, triangles, rgb) {
    const [r, g, b] = rgb;
    for (const tri of triangles) {
      for (let i = tri * 12; i < (tri + 1) * 12; i += 4) {
        paint[i] = r;
        paint[i + 1] = g;
        paint[i + 2] = b;
        paint[i + 3] = 1;
      }
    }
  }

  // ---------- WebGL1 Studio Shader Sources ----------
  const BG_VS = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.9999, 1.0); }`;
  const BG_FS = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    varying vec2 vUv;
    uniform float uLight;
    void main() {
      if (uLight > 1.5) { gl_FragColor = vec4(0.992, 0.992, 0.988, 1.0); return; }
      vec2 d = vUv - vec2(0.5, 0.54);
      d.x *= 1.15;
      float r = length(d);
      vec3 darkInner = vec3(0.145, 0.160, 0.200);
      vec3 darkOuter = vec3(0.062, 0.070, 0.094);
      vec3 darkFloor = vec3(0.088, 0.098, 0.124);
      vec3 lightInner = vec3(0.972, 0.976, 0.986);
      vec3 lightOuter = vec3(0.875, 0.892, 0.922);
      vec3 lightFloor = vec3(0.915, 0.926, 0.946);
      vec3 inner = mix(darkInner, lightInner, uLight);
      vec3 outer = mix(darkOuter, lightOuter, uLight);
      vec3 floorCol = mix(darkFloor, lightFloor, uLight);
      vec3 col = mix(inner, outer, smoothstep(0.0, 0.92, r));
      col = mix(floorCol, col, smoothstep(0.0, 0.42, vUv.y));
      // Triangular dither (about +/-1 LSB) so the soft gradient does not step into visible rings in 8-bit output.
      float n1 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float n2 = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 17.0, vec2(0.06711056, 0.00583715))));
      col += (n1 + n2 - 1.0) / 255.0;
      gl_FragColor = vec4(col, 1.0);
    }`;

  const FLOOR_VS = `
    attribute vec3 aPos;
    uniform mat4 uVP;
    varying vec3 vWorld;
    void main() { vWorld = aPos; gl_Position = uVP * vec4(aPos, 1.0); }`;
  const FLOOR_FS = `
    precision highp float;
    varying vec3 vWorld;
    uniform vec2 uCenter;
    uniform float uRadius;
    uniform float uStep;
    uniform float uLight;
    uniform float uUpAxis;
    uniform vec4 uShadowBounds;
    uniform sampler2D uShadowTex;

    vec2 floorProj(vec3 p) {
      if (uUpAxis < 0.5) return p.yz;
      if (uUpAxis < 1.5) return p.zx;
      return p.xy;
    }

    float gridLine(vec2 p, float stepSize, float width) {
      vec2 g = abs(fract(p / stepSize - 0.5) - 0.5) * stepSize;
      float d = min(g.x, g.y);
      return 1.0 - smoothstep(width * 0.45, width * 1.45, d);
    }

    void main() {
      vec2 fp = floorProj(vWorld);
      vec2 rel = fp - uCenter;
      float dist = length(rel) / max(0.001, uRadius * 2.25);
      float fade = exp(-dist * dist * 2.4) * (1.0 - smoothstep(0.85, 1.0, dist));
      float minorW = uStep * 0.022;
      float majorW = uStep * 0.036;
      float gMinor = gridLine(rel, uStep, minorW);
      float gMajor = gridLine(rel, uStep * 5.0, majorW);
      float axisU = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.y));
      float axisV = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.x));
      vec3 colX = vec3(0.88, 0.34, 0.32);
      vec3 colY = vec3(0.28, 0.78, 0.48);
      vec3 colZ = vec3(0.31, 0.66, 1.00);
      vec3 colU = uUpAxis < 0.5 ? colY : (uUpAxis < 1.5 ? colZ : colX);
      vec3 colV = uUpAxis < 0.5 ? colZ : (uUpAxis < 1.5 ? colX : colY);
      vec3 gridCol = mix(vec3(0.75, 0.80, 0.90), vec3(0.18, 0.22, 0.30), uLight);
      float gridAlpha = (gMinor * 0.065 + gMajor * 0.115) * fade;
      vec3 lineCol = gridCol;
      if (axisU > 0.01 && abs(rel.x) < uRadius * 2.0) {
        lineCol = mix(lineCol, colU, axisU * 0.55);
        gridAlpha = max(gridAlpha, axisU * 0.16 * fade);
      }
      if (axisV > 0.01 && abs(rel.y) < uRadius * 2.0) {
        lineCol = mix(lineCol, colV, axisV * 0.55);
        gridAlpha = max(gridAlpha, axisV * 0.16 * fade);
      }
      vec2 suv = (fp - uShadowBounds.xy) / max(vec2(0.0001), uShadowBounds.zw);
      float shadow = 0.0;
      if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0) {
        vec3 sh = texture2D(uShadowTex, suv).rgb;
        shadow = 1.0 - (1.0 - sh.r * 0.62) * (1.0 - sh.g * 0.36) * (1.0 - sh.b * 0.24);
      }
      shadow = clamp(shadow, 0.0, 0.86) * mix(0.88, 0.56, uLight);
      vec3 shadowCol = mix(vec3(0.012, 0.016, 0.026), vec3(0.11, 0.14, 0.21), uLight);
      float gVis = gridAlpha * (1.0 - shadow * 0.82);
      float outAlpha = shadow + gVis * (1.0 - shadow);
      if (outAlpha < 0.003) discard;
      vec3 outCol = (shadowCol * shadow + lineCol * gVis * (1.0 - shadow)) / max(0.0001, outAlpha);
      gl_FragColor = vec4(outCol, outAlpha);
    }`;

  // Per-group explode offsets live in a float texture so 1M-triangle meshes animate without re-uploading vertices.
  const GL_OFFSET_LOOKUP = `
    uniform sampler2D uOffsets;
    uniform vec2 uOffsetShape;
    uniform float uExplodeOn;
    vec3 groupOffset(float group) {
      if (uExplodeOn < 0.5 || group < -0.5) return vec3(0.0);
      float index = floor(group + 0.5);
      vec2 texel = vec2(mod(index, uOffsetShape.x), floor(index / uOffsetShape.x));
      return texture2D(uOffsets, (texel + 0.5) / uOffsetShape).xyz;
    }`;

  const MESH_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aAo;
    attribute float aPart;
    attribute float aGroup;
    attribute vec4 aPaint;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vAo;
    varying float vPart;
    varying float vGroup;
    varying vec4 vPaint;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vec3 world = aPos + groupOffset(aGroup);
      vWorldPos = world;
      vModelPos = aPos;
      vNorm = aNorm;
      vAo = aAo;
      vPart = aPart;
      vGroup = aGroup;
      vPaint = aPaint;
      gl_Position = uVP * vec4(world, 1.0);
    }`;

  const GL_PART_LOOKUP = `
    uniform sampler2D uParts;
    uniform vec2 uPartShape;
    vec4 partInfo(float part) {
      float index = floor(part + 0.5);
      vec2 texel = vec2(mod(index, uPartShape.x), floor(index / uPartShape.x));
      return texture2D(uParts, (texel + 0.5) / uPartShape);
    }`;

  // Up to three section planes; a point is cut away only in front of all of them (quarter / corner section).
  const GL_CLIP = `
    uniform vec4 uClips[3];
    uniform float uClipCount;
    float clipAt(vec3 p) {
      float d = dot(uClips[0].xyz, p) - uClips[0].w;
      if (uClipCount > 1.5) d = min(d, dot(uClips[1].xyz, p) - uClips[1].w);
      if (uClipCount > 2.5) d = min(d, dot(uClips[2].xyz, p) - uClips[2].w);
      return d;
    }
    // Where a ray leaves the removed region (t = 0 at the eye, 1 at the fragment): that plane holds the cap.
    float capAt(vec3 eye, vec3 ray, out vec4 plane) {
      float tIn = -1e9, tOut = 1e9;
      plane = uClips[0];
      for (int i = 0; i < 3; i++) {
        if (float(i) + 0.5 > uClipCount) break;
        vec4 c = uClips[i];
        float a = dot(c.xyz, eye) - c.w, b = dot(c.xyz, ray);
        if (abs(b) < 1e-12) { if (a <= 0.0) tOut = -1.0; }
        else if (b > 0.0) tIn = max(tIn, -a / b);
        else if (-a / b < tOut) { tOut = -a / b; plane = c; }
      }
      return tIn < tOut ? tOut : -1.0;
    }`;

  const MESH_FS = `
    precision highp float;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vAo;
    varying float vPart;
    varying float vGroup;
    varying vec4 vPaint;

    uniform vec3 uEye;
    uniform float uLight;
    uniform float uMode;
    uniform float uHasSelection;
    uniform vec3 uUpInfo;
    ${GL_PART_LOOKUP}
    vec3 toDisplay(vec3 v, float upAxis) {
      if (upAxis < 0.5) return vec3(v.y, v.z, v.x);
      if (upAxis < 1.5) return vec3(v.z, v.x, v.y);
      return v;
    }
    float groundAo(vec3 pos, vec3 upInfo) {
      float f = clamp((toDisplay(pos, upInfo.x).z - upInfo.y) / max(1e-4, upInfo.z), 0.0, 1.0);
      return 0.68 + 0.32 * (f * f * (3.0 - 2.0 * f));
    }
    #ifdef SECTION
    ${GL_CLIP}
    uniform float uHatchStep;
    uniform vec4 uParallel; // orthographic: view direction × distance, w = 1
    uniform float uCapByGroup;
    // Distinct pastel per shell when one mesh holds the whole assembly.
    vec3 groupTint(float g) {
      float h = fract(floor(g + 0.5) * 0.61803398875 + 0.08);
      vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      return mix(vec3(0.74), k, 0.5);
    }
    #endif

    float D_GGX(float NdotH, float rough) {
      float a = rough * rough;
      float a2 = a * a;
      float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
      return a2 / (3.14159265 * d * d + 0.0001);
    }

    vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

    vec3 studioEnv(vec3 R, float rough, float lightTheme) {
      float up = clamp(R.z * 0.5 + 0.5, 0.0, 1.0);
      vec3 floorCol = mix(vec3(0.08, 0.09, 0.12), vec3(0.55, 0.58, 0.63), lightTheme);
      vec3 midCol = mix(vec3(0.24, 0.27, 0.34), vec3(0.76, 0.79, 0.84), lightTheme);
      vec3 zenithCol = mix(vec3(0.68, 0.72, 0.80), vec3(1.0, 1.0, 1.0), lightTheme);
      vec3 env = mix(floorCol, midCol, smoothstep(0.0, 0.52, up));
      env = mix(env, zenithCol, smoothstep(0.48, 0.96, up));
      float boxTop = smoothstep(0.56 - rough * 0.25, 0.90, R.z) * smoothstep(0.75, 0.1, abs(R.x - 0.18));
      float stripSide = smoothstep(0.45, 0.88, -R.x * 0.65 - R.y * 0.55 + R.z * 0.35);
      env += vec3(0.52, 0.50, 0.47) * boxTop * (1.0 - rough * 0.55);
      env += vec3(0.22, 0.27, 0.35) * stripSide * (1.0 - rough * 0.5);
      return env;
    }

    void main() {
      vec4 pInfo = partInfo(vPart);
      if (pInfo.a > 0.25 && pInfo.a < 0.75) discard;
      vec3 baseSrgb = pInfo.rgb;
      float isSel = step(0.75, pInfo.a);

      #ifdef SECTION
      // Derivatives first, while control flow is still uniform.
      float clipDist = clipAt(vModelPos);
      float cutWidth = fwidth(clipDist) * 1.6;
      vec3 offW = vWorldPos - vModelPos;
      vec3 eyeM = (uParallel.w > 0.5 ? vWorldPos - uParallel.xyz : uEye) - offW;
      vec3 rayM = vModelPos - eyeM;
      vec4 capPlane;
      float tCap = capAt(eyeM, rayM, capPlane);
      vec3 capM = eyeM + rayM * tCap;
      vec3 hatchX = normalize(cross(abs(capPlane.x) < 0.85 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), capPlane.xyz));
      vec3 hatchY = cross(capPlane.xyz, hatchX);
      float hatchSign = mod(floor(vGroup + 0.5), 2.0) < 0.5 ? 1.0 : -1.0;
      float hatch = (dot(capM, hatchX) + hatchSign * dot(capM, hatchY)) / uHatchStep;
      float hatchW = fwidth(hatch);
      if (clipDist > 0.0) discard;
      if (!gl_FrontFacing && (uMode < 1.5 || uMode > 3.5) && tCap > 0.0 && tCap < 1.0) {
        // Back face seen through the cut = inside of solid material: paint it as a flat hatched cap.
        // It keeps its true depth (drawn in a biased back-face pass), so nearer parts still occlude it.
        vec3 capFill, capInk;
        if (uMode > 3.5) {
          capFill = isSel > 0.5 ? vec3(0.99, 0.91, 0.85) : vec3(0.97, 0.97, 0.965);
          capInk = vec3(0.09, 0.10, 0.13);
        } else {
          vec3 capBase = uMode > 0.5 ? mix(vec3(0.84, 0.82, 0.78), vec3(0.77, 0.75, 0.71), uLight) : (uCapByGroup > 0.5 ? groupTint(vGroup) : baseSrgb);
          if (isSel > 0.5) capBase = mix(capBase, vec3(1.0, 0.43, 0.21), 0.85);
          else if (uHasSelection > 0.5) capBase = mix(vec3(dot(capBase, vec3(0.299, 0.587, 0.114))), capBase, 0.35);
          capFill = mix(capBase, vec3(1.0), 0.12) * mix(0.88, 0.96, uLight);
          capInk = capBase * mix(0.30, 0.40, uLight);
        }
        float dLine = 0.5 - abs(fract(hatch) - 0.5);
        float px = hatchW * 0.5;
        float line = 1.0 - smoothstep(px * 0.55, px * 1.45, dLine);
        gl_FragColor = vec4(mix(capFill, capInk, line * 0.92), 1.0);
        return;
      }
      #endif

      if (uMode > 3.5) {
        vec3 paper = vPaint.a > 0.5 ? vPaint.rgb : (isSel > 0.5 ? vec3(0.99, 0.90, 0.84) : vec3(1.0, 1.0, 1.0));
        if (uMode > 7.5 && vPaint.a < 0.5 && isSel < 0.5) {
          float d = dot(toDisplay(normalize(vNorm), uUpInfo.x), normalize(vec3(-0.45, 0.32, 0.83)));
          paper = d > 0.65 ? vec3(0.98, 0.98, 0.96) : d > 0.08 ? vec3(0.79, 0.85, 0.88) : d > -0.5 ? vec3(0.54, 0.64, 0.72) : vec3(0.31, 0.42, 0.53);
        }
        #ifdef SECTION
        float cutLine = 1.0 - smoothstep(cutWidth * 0.5, cutWidth, -clipDist);
        paper = mix(paper, vec3(0.08, 0.09, 0.115), cutLine * 0.92);
        #endif
        gl_FragColor = vec4(paper, 1.0);
        return;
      }

      vec3 N = normalize(vNorm);
      if (!gl_FrontFacing) N = -N;
      N = toDisplay(N, uUpInfo.x);
      vec3 V = toDisplay(normalize(uEye - vWorldPos), uUpInfo.x);
      float NdotV = max(dot(N, V), 0.001);
      float fresnel = pow(1.0 - NdotV, 3.2);

      if (uMode > 1.5) {
        vec3 tint = vPaint.a > 0.5 ? vPaint.rgb : (isSel > 0.5 ? vec3(1.0, 0.45, 0.22) : mix(vec3(0.55, 0.76, 0.98), vec3(0.18, 0.36, 0.62), uLight));
        float alpha = (isSel > 0.5 || vPaint.a > 0.5 ? 0.28 : 0.07) + fresnel * (isSel > 0.5 ? 0.65 : 0.44);
        gl_FragColor = vec4(tint * (0.72 + fresnel * 0.95), clamp(alpha, 0.05, 0.86));
        return;
      }

      vec3 claySrgb = mix(vec3(0.84, 0.82, 0.78), vec3(0.77, 0.75, 0.71), uLight);
      vec3 selSrgb = vec3(1.0, 0.43, 0.21);
      vec3 srgb = uMode > 0.5 ? claySrgb : baseSrgb;
      if (vPaint.a > 0.5) srgb = vPaint.rgb;
      if (isSel > 0.5) srgb = mix(srgb, selSrgb, vPaint.a > 0.5 ? 0.45 : 1.0);
      else if (uHasSelection > 0.5 && vPaint.a < 0.5) {
        float lum = dot(srgb, vec3(0.299, 0.587, 0.114));
        srgb = mix(vec3(lum), srgb, 0.35) * mix(0.72, 0.88, uLight);
      }
      vec3 albedo = pow(max(srgb, vec3(0.0)), vec3(2.2));

      float rough = vPaint.a > 0.5 ? 0.38 : (uMode > 0.5 ? 0.58 : (isSel > 0.5 ? 0.28 : 0.31));
      float metal = vPaint.a > 0.5 ? 0.08 : (uMode > 0.5 ? 0.05 : 0.22);
      vec3 F0 = mix(vec3(0.05), albedo, metal);

      vec3 Lkey = normalize(vec3(0.46, -0.56, 0.69));
      vec3 Lfill = normalize(vec3(-0.68, -0.28, 0.42));
      vec3 Lrim = normalize(vec3(-0.28, 0.74, 0.52));

      float wrapKey = clamp((dot(N, Lkey) + 0.22) / 1.22, 0.0, 1.0);
      float wrapFill = clamp((dot(N, Lfill) + 0.30) / 1.30, 0.0, 1.0);
      float wrapRim = clamp((dot(N, Lrim) + 0.18) / 1.18, 0.0, 1.0);
      float bounce = clamp(-N.z * 0.5 + 0.5, 0.0, 1.0);

      vec3 diffuse = albedo * (1.0 - metal * 0.65) * (
        vec3(1.08, 1.02, 0.95) * wrapKey * 0.84 +
        vec3(0.70, 0.82, 1.04) * wrapFill * 0.32 +
        vec3(0.86, 0.90, 1.00) * wrapRim * 0.18 +
        mix(vec3(0.14, 0.15, 0.18), vec3(0.32, 0.34, 0.38), uLight) * bounce * 0.28 +
        vec3(mix(0.14, 0.24, uLight))
      );

      vec3 Hkey = normalize(Lkey + V);
      float specKey = D_GGX(max(dot(N, Hkey), 0.0), rough) * max(dot(N, Lkey), 0.0) * 0.30;
      vec3 Hfill = normalize(Lfill + V);
      float specFill = D_GGX(max(dot(N, Hfill), 0.0), min(0.85, rough + 0.18)) * max(dot(N, Lfill), 0.0) * 0.09;

      vec3 R = reflect(-V, N);
      vec3 env = studioEnv(R, rough, uLight);
      vec3 F = F0 + (1.0 - F0) * fresnel;
      vec3 specular = F * env * (uMode > 0.5 ? 0.30 : 0.78) + (F0 + 0.26) * (vec3(1.04, 1.0, 0.95) * specKey + vec3(0.82, 0.90, 1.0) * specFill);
      vec3 rimCol = isSel > 0.5 ? vec3(1.0, 0.54, 0.24) : mix(vec3(0.62, 0.72, 0.88), vec3(0.95, 0.97, 1.0), uLight);
      vec3 rim = rimCol * fresnel * (isSel > 0.5 ? 0.42 : (uMode > 0.5 ? 0.14 : 0.22));

      vec3 color = (diffuse + specular) * (vAo * groundAo(vModelPos, uUpInfo)) + rim;
      color = aces(color * mix(1.06, 1.02, uLight));
      color = pow(color, vec3(1.0 / 2.2));
      #ifdef SECTION
      // Crisp outline where the outer surface meets the cut plane.
      float cutLine = 1.0 - smoothstep(cutWidth * 0.5, cutWidth, -clipDist);
      color = mix(color, mix(vec3(0.04, 0.05, 0.07), vec3(0.10, 0.12, 0.16), uLight), cutLine * 0.85);
      #endif
      gl_FragColor = vec4(color, 1.0);
    }`;

  const DECAL_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aAo;
    attribute vec3 aCol;
    attribute float aGroup;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vAo;
    varying vec3 vCol;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vec3 world = aPos + groupOffset(aGroup);
      vWorldPos = world;
      vModelPos = aPos;
      vNorm = aNorm;
      vAo = aAo;
      vCol = aCol;
      gl_Position = uVP * vec4(world, 1.0);
    }`;

  const DECAL_FS = `
    precision highp float;
    varying vec3 vWorldPos;
    varying vec3 vNorm;
    varying float vAo;
    varying vec3 vCol;
    varying vec3 vModelPos;
    uniform vec3 uEye;
    uniform float uLight;
    uniform float uSectionOn;
    ${GL_CLIP}
    uniform vec3 uUpInfo;
    vec3 toDisplay(vec3 v, float upAxis) {
      if (upAxis < 0.5) return vec3(v.y, v.z, v.x);
      if (upAxis < 1.5) return vec3(v.z, v.x, v.y);
      return v;
    }
    float groundAo(vec3 pos, vec3 upInfo) {
      float f = clamp((toDisplay(pos, upInfo.x).z - upInfo.y) / max(1e-4, upInfo.z), 0.0, 1.0);
      return 0.68 + 0.32 * (f * f * (3.0 - 2.0 * f));
    }
    vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
    void main() {
      if (uSectionOn > 0.5 && clipAt(vModelPos) > 0.0) discard;
      vec3 N = normalize(vNorm);
      if (!gl_FrontFacing) N = -N;
      N = toDisplay(N, uUpInfo.x);
      vec3 V = toDisplay(normalize(uEye - vWorldPos), uUpInfo.x);
      vec3 albedo = pow(max(vCol, vec3(0.0)), vec3(2.2));
      vec3 Lkey = normalize(vec3(0.46, -0.56, 0.69));
      vec3 Lfill = normalize(vec3(-0.68, -0.28, 0.42));
      float wrapKey = clamp((dot(N, Lkey) + 0.25) / 1.25, 0.0, 1.0);
      float wrapFill = clamp((dot(N, Lfill) + 0.35) / 1.35, 0.0, 1.0);
      vec3 H = normalize(Lkey + V);
      float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.16;
      vec3 col = albedo * (vec3(1.08, 1.02, 0.96) * wrapKey * 0.88 + vec3(0.75, 0.85, 1.02) * wrapFill * 0.34 + vec3(mix(0.22, 0.34, uLight))) * (vAo * groundAo(vModelPos, uUpInfo)) + vec3(spec);
      col = pow(aces(col * 1.04), vec3(1.0 / 2.2));
      gl_FragColor = vec4(col, 1.0);
    }`;

  const EDGE_VS = `
    attribute vec3 aPos;
    attribute float aPart;
    attribute float aGroup;
    uniform mat4 uVP;
    uniform float uEdgeBias;
    varying float vPart;
    varying vec3 vModelPos;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vPart = aPart;
      vModelPos = aPos;
      gl_Position = uVP * vec4(aPos + groupOffset(aGroup), 1.0);
      gl_Position.z -= uEdgeBias * gl_Position.w;
    }`;
  const EDGE_FS = `
    precision highp float;
    varying float vPart;
    varying vec3 vModelPos;
    uniform float uLight;
    uniform float uMode;
    uniform float uHasSelection;
    uniform float uSectionOn;
    ${GL_CLIP}
    ${GL_PART_LOOKUP}
    void main() {
      if (uSectionOn > 0.5 && clipAt(vModelPos) > 0.0) discard;
      vec4 pInfo = partInfo(vPart);
      if (pInfo.a > 0.25 && pInfo.a < 0.75) discard;
      vec3 pCol = pInfo.rgb;
      float isSel = step(0.75, pInfo.a);
      if (isSel > 0.5) { gl_FragColor = vec4(uMode > 3.5 ? vec3(0.92, 0.36, 0.14) : vec3(1.0, 0.58, 0.34), 0.95); return; }
      if (uMode > 3.5) { gl_FragColor = vec4(0.08, 0.09, 0.115, uHasSelection > 0.5 ? 0.34 : 0.88); return; }
      if (uMode > 2.5) { gl_FragColor = vec4(mix(pCol * 1.08, pCol * 0.48, uLight), uHasSelection > 0.5 ? 0.26 : 0.88); return; }
      if (uMode > 1.5) { gl_FragColor = vec4(mix(vec3(0.62, 0.82, 1.0), vec3(0.18, 0.34, 0.56), uLight), uHasSelection > 0.5 ? 0.22 : 0.58); return; }
      vec3 ink = mix(vec3(0.05, 0.06, 0.09), vec3(0.10, 0.12, 0.18), uLight);
      gl_FragColor = vec4(ink, uHasSelection > 0.5 ? 0.20 : mix(0.42, 0.32, uLight));
    }`;

  // Technical Hairline (IKEA manual) G-buffer + screen-space silhouette/crease ink shaders
  const HAIR_GBUF_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aPart;
    attribute float aGroup;
    uniform mat4 uVP;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vPart;
    varying float vGroup;
    ${GL_OFFSET_LOOKUP}
    void main() {
      vec3 world = aPos + groupOffset(aGroup);
      vWorldPos = world;
      vModelPos = aPos;
      vNorm = aNorm;
      vPart = aPart;
      vGroup = aGroup;
      gl_Position = uVP * vec4(world, 1.0);
    }`;
  const HAIR_GBUF_FS = `
    precision highp float;
    varying vec3 vWorldPos;
    varying vec3 vModelPos;
    varying vec3 vNorm;
    varying float vPart;
    varying float vGroup;
    uniform vec3 uCamRight;
    uniform vec3 uCamUp;
    uniform vec3 uCamFwd;
    uniform vec3 uCamTarget;
    uniform float uRadius;
    uniform float uCapByGroup;
    uniform float uSectionOn;
    ${GL_CLIP}
    uniform vec4 uParallel;
    uniform vec3 uEye;
    ${GL_PART_LOOKUP}
    void main() {
      vec4 pInfo = partInfo(vPart);
      if (pInfo.a > 0.25 && pInfo.a < 0.75) discard;
      if (uSectionOn > 0.5 && clipAt(vModelPos) > 0.0) discard;
      vec3 N = normalize(vNorm);
      vec3 pW = vWorldPos;
      if (!gl_FrontFacing) {
        if (uSectionOn > 0.5) {
          vec3 offW = vWorldPos - vModelPos;
          vec3 eyeM = (uParallel.w > 0.5 ? vWorldPos - uParallel.xyz : uEye) - offW;
          vec3 rayM = vModelPos - eyeM;
          vec4 capPlane;
          float tCap = capAt(eyeM, rayM, capPlane);
          if (tCap <= 0.0 || tCap >= 1.0) discard;
          pW = eyeM + rayM * tCap + offW;
          N = capPlane.xyz;
        } else {
          N = -N;
        }
      }
      vec3 Nv = normalize(vec3(dot(N, uCamRight), dot(N, uCamUp), dot(N, -uCamFwd)));
      float d = clamp(dot(pW - uCamTarget, -uCamFwd) / max(1e-4, uRadius * 2.8) * 0.5 + 0.5, 0.02, 0.98);
      float idVal = uCapByGroup > 0.5 ? vGroup : vPart;
      float idHash = 0.2 + 0.8 * fract((floor(idVal + 0.5) + 1.0) * 0.61803398875);
      gl_FragColor = vec4(Nv.x * 0.5 + 0.5, Nv.y * 0.5 + 0.5, d, idHash);
    }`;
  const HAIR_EDGE_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uHairTex;
    uniform vec2 uTexel;
    vec3 decN(vec2 rg) {
      vec2 xy = rg * 2.0 - 1.0;
      return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    }
    void main() {
      vec4 c = texture2D(uHairTex, vUv);
      if (c.a < 0.05) discard;
      vec4 l = texture2D(uHairTex, vUv - vec2(uTexel.x, 0.0));
      vec4 r = texture2D(uHairTex, vUv + vec2(uTexel.x, 0.0));
      vec4 u = texture2D(uHairTex, vUv + vec2(0.0, uTexel.y));
      vec4 d = texture2D(uHairTex, vUv - vec2(0.0, uTexel.y));
      float sil = (l.a < 0.05 || r.a < 0.05 || u.a < 0.05 || d.a < 0.05) ? 1.0 : 0.0;
      float dJump = max(
        max(l.a > 0.05 ? c.b - l.b : 0.0, r.a > 0.05 ? c.b - r.b : 0.0),
        max(u.a > 0.05 ? c.b - u.b : 0.0, d.a > 0.05 ? c.b - d.b : 0.0)
      );
      float dLap = (l.a > 0.05 && r.a > 0.05 ? abs(l.b + r.b - 2.0 * c.b) : 0.0)
                 + (u.a > 0.05 && d.a > 0.05 ? abs(u.b + d.b - 2.0 * c.b) : 0.0);
      float depthEdge = dJump > 0.014 ? smoothstep(0.022, 0.058, dLap) : 0.0;
      vec3 nc = decN(c.rg);
      float nDiff = max(r.a > 0.05 ? length(nc - decN(r.rg)) : 0.0, d.a > 0.05 ? length(nc - decN(d.rg)) : 0.0);
      float normEdge = smoothstep(0.32, 0.58, nDiff);
      float idDiff = max(r.a > 0.05 && abs(c.b - r.b) > 0.006 ? abs(c.a - r.a) : 0.0, d.a > 0.05 && abs(c.b - d.b) > 0.006 ? abs(c.a - d.a) : 0.0);
      float idEdge = step(0.025, idDiff);
      float alpha = max(max(sil * 0.94, depthEdge * 0.90), max(normEdge * 0.80, idEdge * 0.65));
      if (alpha < 0.01) discard;
      gl_FragColor = vec4(0.08, 0.09, 0.115, alpha);
    }`;

  // Exact 2-pass separable Euclidean Distance Transform for print-ready hairline & cartoon strokes.
  const INK_EDT_X_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uInkTex;
    uniform vec2 uTexel;
    uniform float uMaxR;
    void main() {
      float bestD = 24.0;
      vec3 bestCol = vec3(0.08, 0.09, 0.115);
      vec3 c0 = texture2D(uInkTex, vUv).rgb;
      float cov0 = clamp((1.0 - min(c0.r, min(c0.g, c0.b))) / 0.88, 0.0, 1.0);
      if (cov0 > 0.08) {
        bestD = (1.0 - cov0) * 0.45;
        bestCol = cov0 > 0.15 ? clamp((c0 - vec3(1.0 - cov0)) / cov0, 0.0, 1.0) : vec3(0.08, 0.09, 0.115);
      }
      for (int ix = 1; ix <= 20; ix++) {
        float fx = float(ix);
        if (fx > uMaxR || fx >= bestD) break;
        vec2 off = vec2(fx * uTexel.x, 0.0);
        vec3 cl = texture2D(uInkTex, vUv - off).rgb;
        float covL = clamp((1.0 - min(cl.r, min(cl.g, cl.b))) / 0.88, 0.0, 1.0);
        if (covL > 0.08) {
          float d = fx + (1.0 - covL) * 0.45;
          if (d < bestD) {
            bestD = d;
            bestCol = covL > 0.15 ? clamp((cl - vec3(1.0 - covL)) / covL, 0.0, 1.0) : vec3(0.08, 0.09, 0.115);
          }
        }
        vec3 cr = texture2D(uInkTex, vUv + off).rgb;
        float covR = clamp((1.0 - min(cr.r, min(cr.g, cr.b))) / 0.88, 0.0, 1.0);
        if (covR > 0.08) {
          float d = fx + (1.0 - covR) * 0.45;
          if (d < bestD) {
            bestD = d;
            bestCol = covR > 0.15 ? clamp((cr - vec3(1.0 - covR)) / covR, 0.0, 1.0) : vec3(0.08, 0.09, 0.115);
          }
        }
      }
      gl_FragColor = vec4(bestCol, clamp(bestD / 24.0, 0.0, 1.0));
    }`;
  const INK_EDT_Y_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uBaseTex;
    uniform sampler2D uEdtXTex;
    uniform vec2 uTexel;
    uniform float uMaxR;
    uniform float uRadius;
    void main() {
      vec3 base = texture2D(uBaseTex, vUv).rgb;
      float bestD = 24.0;
      vec3 bestCol = vec3(0.08, 0.09, 0.115);
      vec4 s0 = texture2D(uEdtXTex, vUv);
      float dx0 = s0.a * 24.0;
      if (dx0 < 23.5) {
        bestD = dx0;
        bestCol = s0.rgb;
      }
      for (int iy = 1; iy <= 20; iy++) {
        float fy = float(iy);
        if (fy > uMaxR || fy >= bestD) break;
        vec2 off = vec2(0.0, fy * uTexel.y);
        vec4 su = texture2D(uEdtXTex, vUv - off);
        float dxu = su.a * 24.0;
        if (dxu < 23.5) {
          float d = length(vec2(dxu, fy));
          if (d < bestD) { bestD = d; bestCol = su.rgb; }
        }
        vec4 sd = texture2D(uEdtXTex, vUv + off);
        float dxd = sd.a * 24.0;
        if (dxd < 23.5) {
          float d = length(vec2(dxd, fy));
          if (d < bestD) { bestD = d; bestCol = sd.rgb; }
        }
      }
      float alpha = 1.0 - smoothstep(max(0.0, uRadius - 0.62), uRadius + 0.62, bestD);
      gl_FragColor = vec4(mix(base, bestCol, alpha), 1.0);
    }`;
  // Outermost object-vs-background silhouette mask for Cartoon mode (strictly outer contour, ignoring internal occlusions).
  const SILHOUETTE_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uHairTex;
    uniform vec2 uTexel;
    void main() {
      float c = step(0.05, texture2D(uHairTex, vUv).a);
      if (c < 0.5) discard;
      float l = step(0.05, texture2D(uHairTex, vUv - vec2(uTexel.x, 0.0)).a);
      float r = step(0.05, texture2D(uHairTex, vUv + vec2(uTexel.x, 0.0)).a);
      float u = step(0.05, texture2D(uHairTex, vUv + vec2(0.0, uTexel.y)).a);
      float d = step(0.05, texture2D(uHairTex, vUv - vec2(0.0, uTexel.y)).a);
      if (l > 0.5 && r > 0.5 && u > 0.5 && d > 0.5) discard;
      gl_FragColor = vec4(0.08, 0.09, 0.115, 1.0);
    }`;
  // FXAA 3.11 directional edge-span anti-aliasing for stairstep-free hairline & cartoon ink lines (especially shallow slopes).
  const FXAA_FS = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uSrcTex;
    uniform vec2 uTexel;
    float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
    void main() {
      vec3 rgbM = texture2D(uSrcTex, vUv).rgb;
      float lM  = luma(rgbM);
      float lN  = luma(texture2D(uSrcTex, vUv + vec2( 0.0,  uTexel.y)).rgb);
      float lS  = luma(texture2D(uSrcTex, vUv + vec2( 0.0, -uTexel.y)).rgb);
      float lE  = luma(texture2D(uSrcTex, vUv + vec2( uTexel.x,  0.0)).rgb);
      float lW  = luma(texture2D(uSrcTex, vUv + vec2(-uTexel.x,  0.0)).rgb);
      float lMin = min(lM, min(min(lN, lS), min(lE, lW)));
      float lMax = max(lM, max(max(lN, lS), max(lE, lW)));
      float lRange = lMax - lMin;
      if (lRange < max(0.0312, lMax * 0.0625)) {
        gl_FragColor = vec4(rgbM, 1.0);
        return;
      }
      float lNW = luma(texture2D(uSrcTex, vUv + vec2(-uTexel.x,  uTexel.y)).rgb);
      float lNE = luma(texture2D(uSrcTex, vUv + vec2( uTexel.x,  uTexel.y)).rgb);
      float lSW = luma(texture2D(uSrcTex, vUv + vec2(-uTexel.x, -uTexel.y)).rgb);
      float lSE = luma(texture2D(uSrcTex, vUv + vec2( uTexel.x, -uTexel.y)).rgb);
      float lNS = lN + lS;
      float lEW = lE + lW;
      float edgeH = abs(-2.0 * lW + (lNW + lSW)) + abs(-2.0 * lM + lNS) * 2.0 + abs(-2.0 * lE + (lNE + lSE));
      float edgeV = abs(-2.0 * lN + (lNW + lNE)) + abs(-2.0 * lM + lEW) * 2.0 + abs(-2.0 * lS + (lSW + lSE));
      bool isHoriz = edgeH >= edgeV;
      float l1 = isHoriz ? lS : lW;
      float l2 = isHoriz ? lN : lE;
      float grad1 = abs(l1 - lM);
      float grad2 = abs(l2 - lM);
      bool is1Steep = grad1 >= grad2;
      float gradScaled = 0.25 * max(grad1, grad2);
      float stepLen = isHoriz ? uTexel.y : uTexel.x;
      float lLocalAvg;
      if (is1Steep) {
        stepLen = -stepLen;
        lLocalAvg = 0.5 * (l1 + lM);
      } else {
        lLocalAvg = 0.5 * (l2 + lM);
      }
      vec2 curUv = vUv;
      if (isHoriz) curUv.y += stepLen * 0.5;
      else curUv.x += stepLen * 0.5;
      vec2 off = isHoriz ? vec2(uTexel.x, 0.0) : vec2(0.0, uTexel.y);
      vec2 uv1 = curUv - off;
      vec2 uv2 = curUv + off;
      float lEnd1 = luma(texture2D(uSrcTex, uv1).rgb) - lLocalAvg;
      float lEnd2 = luma(texture2D(uSrcTex, uv2).rgb) - lLocalAvg;
      bool done1 = abs(lEnd1) >= gradScaled;
      bool done2 = abs(lEnd2) >= gradScaled;
      if (!done1) uv1 -= off;
      if (!done2) uv2 += off;
      for (int i = 0; i < 12; i++) {
        if (done1 && done2) break;
        float mult = i < 4 ? 1.0 : (i < 8 ? 1.5 : 2.0);
        if (!done1) {
          lEnd1 = luma(texture2D(uSrcTex, uv1).rgb) - lLocalAvg;
          done1 = abs(lEnd1) >= gradScaled;
          if (!done1) uv1 -= off * mult;
        }
        if (!done2) {
          lEnd2 = luma(texture2D(uSrcTex, uv2).rgb) - lLocalAvg;
          done2 = abs(lEnd2) >= gradScaled;
          if (!done2) uv2 += off * mult;
        }
      }
      float dist1 = isHoriz ? (vUv.x - uv1.x) : (vUv.y - uv1.y);
      float dist2 = isHoriz ? (uv2.x - vUv.x) : (uv2.y - vUv.y);
      bool dir1 = dist1 < dist2;
      float distFinal = min(dist1, dist2);
      float span = max(1e-5, dist1 + dist2);
      float pxOff = -distFinal / span + 0.5;
      bool lMSmaller = lM < lLocalAvg;
      bool correctVar = ((dir1 ? lEnd1 : lEnd2) < 0.0) != lMSmaller;
      float finalOff = correctVar ? pxOff : 0.0;
      float lAvg = (1.0 / 12.0) * (2.0 * (lNS + lEW) + lNW + lNE + lSW + lSE);
      float sub1 = clamp(abs(lAvg - lM) / lRange, 0.0, 1.0);
      float sub2 = (-2.0 * sub1 + 3.0) * sub1 * sub1;
      float subOff = sub2 * sub2 * 0.55;
      finalOff = max(finalOff, subOff);
      vec2 finalUv = vUv;
      if (isHoriz) finalUv.y += finalOff * stepLen;
      else finalUv.x += finalOff * stepLen;
      gl_FragColor = vec4(texture2D(uSrcTex, finalUv).rgb, 1.0);
    }`;

  // Section shaders need fwidth: core in GLSL ES 3.00 (WebGL2), an extension on WebGL1.
  function sectionShaderSources(gl, isGl2) {
    if (isGl2) {
      const vs = `#version 300 es\n${MESH_VS.replace(/\battribute\b/g, 'in').replace(/\bvarying\b/g, 'out').replace(/\btexture2D\(/g, 'texture(')}`;
      const fs = `#version 300 es\n#define SECTION 1\nout highp vec4 fragColor;\n${MESH_FS.replace(/\bvarying\b/g, 'in').replace(/\btexture2D\(/g, 'texture(').replace(/\bgl_FragColor\b/g, 'fragColor')}`;
      return { vs, fs };
    }
    if (!gl.getExtension('OES_standard_derivatives')) return null;
    return { vs: MESH_VS, fs: `#extension GL_OES_standard_derivatives : enable\n#define SECTION 1\n${MESH_FS}` };
  }

  function compileProgram(gl, vsSrc, fsSrc) {
    const mk = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error(`Shader error: ${log}`);
      }
      return sh;
    };
    const vs = mk(gl.VERTEX_SHADER, vsSrc);
    const fs = mk(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error(`Link error: ${log}`);
    }
    return prog;
  }

  // ---------- WebGPU (Dawn / Vulkan) 4x MSAA Studio Renderer ----------
  const WGSL_BG = `
    struct BgU { light: f32, _p0: f32, _p1: f32, _p2: f32 };
    @group(0) @binding(0) var<uniform> u: BgU;
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
    @vertex fn vs(@builtin(vertex_index) vid: u32) -> VOut {
      var p = array<vec2<f32>, 4>(vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, 1.0));
      var o: VOut;
      o.pos = vec4<f32>(p[vid], 0.9999, 1.0);
      o.uv = p[vid] * 0.5 + 0.5;
      return o;
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      if (u.light > 1.5) { return vec4<f32>(0.992, 0.992, 0.988, 1.0); }
      var d = i.uv - vec2<f32>(0.5, 0.54);
      d.x *= 1.15;
      let r = length(d);
      let inner = mix(vec3<f32>(0.145, 0.160, 0.200), vec3<f32>(0.972, 0.976, 0.986), u.light);
      let outer = mix(vec3<f32>(0.062, 0.070, 0.094), vec3<f32>(0.875, 0.892, 0.922), u.light);
      let floorCol = mix(vec3<f32>(0.088, 0.098, 0.124), vec3<f32>(0.915, 0.926, 0.946), u.light);
      var col = mix(inner, outer, smoothstep(0.0, 0.92, r));
      col = mix(floorCol, col, smoothstep(0.0, 0.42, i.uv.y));
      // Triangular dither (about +/-1 LSB) so the soft gradient does not step into visible rings in 8-bit output.
      let n1 = fract(52.9829189 * fract(dot(i.pos.xy, vec2<f32>(0.06711056, 0.00583715))));
      let n2 = fract(52.9829189 * fract(dot(i.pos.xy + vec2<f32>(17.0), vec2<f32>(0.06711056, 0.00583715))));
      col = col + vec3<f32>((n1 + n2 - 1.0) / 255.0);
      return vec4<f32>(col, 1.0);
    }`;

  const WGSL_FLOOR = `
    struct FloorU {
      vp: mat4x4<f32>,
      p0: vec4<f32>,
      p1: vec4<f32>,
      shadowBounds: vec4<f32>,
    };
    @group(0) @binding(0) var<uniform> u: FloorU;
    @group(0) @binding(1) var shadowSampler: sampler;
    @group(0) @binding(2) var shadowTex: texture_2d<f32>;
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) world: vec3<f32> };
    @vertex fn vs(@location(0) aPos: vec3<f32>) -> VOut {
      var o: VOut;
      o.world = aPos;
      var clip = u.vp * vec4<f32>(aPos, 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5;
      o.pos = clip;
      return o;
    }
    fn floorProj(p: vec3<f32>, upAxis: f32) -> vec2<f32> {
      if (upAxis < 0.5) { return p.yz; }
      if (upAxis < 1.5) { return p.zx; }
      return p.xy;
    }
    fn gridLine(p: vec2<f32>, stepSize: f32, width: f32) -> f32 {
      let g = abs(fract(p / stepSize - 0.5) - 0.5) * stepSize;
      return 1.0 - smoothstep(width * 0.45, width * 1.45, min(g.x, g.y));
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      let uCenter = u.p0.xy;
      let uRadius = u.p0.z;
      let uStep = u.p0.w;
      let uLight = u.p1.x;
      let uUpAxis = u.p1.z;
      let fp = floorProj(i.world, uUpAxis);
      let rel = fp - uCenter;
      let dist = length(rel) / max(0.001, uRadius * 2.25);
      let fade = exp(-dist * dist * 2.4) * (1.0 - smoothstep(0.85, 1.0, dist));
      let minorW = uStep * 0.022;
      let majorW = uStep * 0.036;
      let gMinor = gridLine(rel, uStep, minorW);
      let gMajor = gridLine(rel, uStep * 5.0, majorW);
      let axisU = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.y));
      let axisV = 1.0 - smoothstep(majorW * 0.5, majorW * 1.8, abs(rel.x));
      let colX = vec3<f32>(0.88, 0.34, 0.32);
      let colY = vec3<f32>(0.28, 0.78, 0.48);
      let colZ = vec3<f32>(0.31, 0.66, 1.00);
      let colU = select(select(colX, colZ, uUpAxis < 1.5), colY, uUpAxis < 0.5);
      let colV = select(select(colY, colX, uUpAxis < 1.5), colZ, uUpAxis < 0.5);
      let gridCol = mix(vec3<f32>(0.75, 0.80, 0.90), vec3<f32>(0.18, 0.22, 0.30), uLight);
      var gridAlpha = (gMinor * 0.065 + gMajor * 0.115) * fade;
      var lineCol = gridCol;
      if (axisU > 0.01 && abs(rel.x) < uRadius * 2.0) {
        lineCol = mix(lineCol, colU, axisU * 0.55);
        gridAlpha = max(gridAlpha, axisU * 0.16 * fade);
      }
      if (axisV > 0.01 && abs(rel.y) < uRadius * 2.0) {
        lineCol = mix(lineCol, colV, axisV * 0.55);
        gridAlpha = max(gridAlpha, axisV * 0.16 * fade);
      }
      let suv = (fp - u.shadowBounds.xy) / max(vec2<f32>(0.0001), u.shadowBounds.zw);
      let shSample = textureSample(shadowTex, shadowSampler, clamp(suv, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
      let inBounds = select(0.0, 1.0, suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0);
      let rawShadow = (1.0 - (1.0 - shSample.r * 0.62) * (1.0 - shSample.g * 0.36) * (1.0 - shSample.b * 0.24)) * inBounds;
      let shadow = clamp(rawShadow, 0.0, 0.86) * mix(0.88, 0.56, uLight);
      let shadowCol = mix(vec3<f32>(0.012, 0.016, 0.026), vec3<f32>(0.11, 0.14, 0.21), uLight);
      let gVis = gridAlpha * (1.0 - shadow * 0.82);
      let outAlpha = shadow + gVis * (1.0 - shadow);
      if (outAlpha < 0.003) { discard; }
      let outCol = (shadowCol * shadow + lineCol * gVis * (1.0 - shadow)) / max(0.0001, outAlpha);
      return vec4<f32>(outCol, outAlpha);
    }`;

  const WGSL_MESH_U = `
    struct MeshU {
      vp: mat4x4<f32>,
      eyeLight: vec4<f32>,
      modeSel: vec4<f32>,
      clip: vec4<f32>,
      hatchU: vec4<f32>,
      hatchV: vec4<f32>,
      misc: vec4<f32>,
    };
    @group(0) @binding(0) var<uniform> u: MeshU;
    @group(0) @binding(2) var<storage, read> offsets: array<vec4<f32>>;
    fn groupOffset(group: f32) -> vec3<f32> {
      let o = offsets[u32(max(group, 0.0) + 0.5)].xyz;
      return select(vec3<f32>(0.0), o, u.modeSel.w > 0.5 && group > -0.5);
    }
    fn toDisplay(v: vec3<f32>, upAxis: f32) -> vec3<f32> {
      if (upAxis < 0.5) { return vec3<f32>(v.y, v.z, v.x); }
      if (upAxis < 1.5) { return vec3<f32>(v.z, v.x, v.y); }
      return v;
    }
    fn groundAo(pos: vec3<f32>, upInfo: vec3<f32>) -> f32 {
      let f = clamp((toDisplay(pos, upInfo.x).z - upInfo.y) / max(1e-4, upInfo.z), 0.0, 1.0);
      return 0.68 + 0.32 * (f * f * (3.0 - 2.0 * f));
    }`;

  const WGSL_MESH = `
    ${WGSL_MESH_U}
    @group(0) @binding(1) var<storage, read> parts: array<vec4<f32>>;
    struct VOut {
      @builtin(position) pos: vec4<f32>,
      @location(0) worldPos: vec3<f32>,
      @location(1) norm: vec3<f32>,
      @location(2) ao: f32,
      @location(3) part: f32,
      @location(4) paint: vec4<f32>,
      @location(5) modelPos: vec3<f32>,
      @location(6) group: f32,
    };
    @vertex fn vs(
      @location(0) aPos: vec3<f32>,
      @location(1) aNorm: vec3<f32>,
      @location(2) aAo: f32,
      @location(3) aPart: f32,
      @location(4) aPaint: vec4<f32>,
      @location(5) aGroup: f32,
    ) -> VOut {
      var o: VOut;
      let pInfo = parts[u32(aPart + 0.5)];
      if (pInfo.a > 0.25 && pInfo.a < 0.75) {
        o.pos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
        return o;
      }
      let world = aPos + groupOffset(aGroup);
      o.worldPos = world;
      o.modelPos = aPos;
      o.group = aGroup;
      o.norm = aNorm;
      o.ao = aAo;
      o.part = aPart;
      o.paint = aPaint;
      var clip = u.vp * vec4<f32>(world, 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5;
      o.pos = clip;
      return o;
    }
    fn D_GGX(NdotH: f32, rough: f32) -> f32 {
      let a = rough * rough;
      let a2 = a * a;
      let d = NdotH * NdotH * (a2 - 1.0) + 1.0;
      return a2 / (3.14159265 * d * d + 0.0001);
    }
    fn aces(x: vec3<f32>) -> vec3<f32> {
      return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0));
    }
    fn studioEnv(R: vec3<f32>, rough: f32, lightTheme: f32) -> vec3<f32> {
      let up = clamp(R.z * 0.5 + 0.5, 0.0, 1.0);
      let floorCol = mix(vec3<f32>(0.08, 0.09, 0.12), vec3<f32>(0.55, 0.58, 0.63), lightTheme);
      let midCol = mix(vec3<f32>(0.24, 0.27, 0.34), vec3<f32>(0.76, 0.79, 0.84), lightTheme);
      let zenithCol = mix(vec3<f32>(0.68, 0.72, 0.80), vec3<f32>(1.0, 1.0, 1.0), lightTheme);
      var env = mix(floorCol, midCol, smoothstep(0.0, 0.52, up));
      env = mix(env, zenithCol, smoothstep(0.48, 0.96, up));
      let boxTop = smoothstep(0.56 - rough * 0.25, 0.90, R.z) * smoothstep(0.75, 0.1, abs(R.x - 0.18));
      let stripSide = smoothstep(0.45, 0.88, -R.x * 0.65 - R.y * 0.55 + R.z * 0.35);
      env += vec3<f32>(0.52, 0.50, 0.47) * boxTop * (1.0 - rough * 0.55);
      env += vec3<f32>(0.22, 0.27, 0.35) * stripSide * (1.0 - rough * 0.5);
      return env;
    }
    fn shade(i: VOut, frontFacing: bool) -> vec4<f32> {
      let pInfo = parts[u32(i.part + 0.5)];
      let baseSrgb = pInfo.rgb;
      let isSel = select(0.0, 1.0, pInfo.a > 0.75);
      let uEye = u.eyeLight.xyz;
      let uLight = u.eyeLight.w;
      let uMode = u.modeSel.x;
      let uHasSelection = u.modeSel.y;
      if (uMode > 3.5) {
        var paper = select(select(vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(0.99, 0.90, 0.84), isSel > 0.5), i.paint.rgb, i.paint.a > 0.5);
        if (uMode > 7.5 && i.paint.a < 0.5 && isSel < 0.5) {
          let d = dot(toDisplay(normalize(i.norm), u.misc.y), normalize(vec3<f32>(-0.45, 0.32, 0.83)));
          paper = select(select(select(vec3<f32>(0.31, 0.42, 0.53), vec3<f32>(0.54, 0.64, 0.72), d > -0.5), vec3<f32>(0.79, 0.85, 0.88), d > 0.08), vec3<f32>(0.98, 0.98, 0.96), d > 0.65);
        }
        return vec4<f32>(paper, 1.0);
      }
      var N = normalize(i.norm);
      if (!frontFacing) { N = -N; }
      N = toDisplay(N, u.misc.y);
      let V = toDisplay(normalize(uEye - i.worldPos), u.misc.y);
      let NdotV = max(dot(N, V), 0.001);
      let fresnel = pow(1.0 - NdotV, 3.2);
      if (uMode > 1.5) {
        let tint = select(select(mix(vec3<f32>(0.55, 0.76, 0.98), vec3<f32>(0.18, 0.36, 0.62), uLight), vec3<f32>(1.0, 0.45, 0.22), isSel > 0.5), i.paint.rgb, i.paint.a > 0.5);
        let alpha = select(0.07, 0.28, isSel > 0.5 || i.paint.a > 0.5) + fresnel * select(0.44, 0.65, isSel > 0.5);
        return vec4<f32>(tint * (0.72 + fresnel * 0.95), clamp(alpha, 0.05, 0.86));
      }
      let claySrgb = mix(vec3<f32>(0.84, 0.82, 0.78), vec3<f32>(0.77, 0.75, 0.71), uLight);
      let selSrgb = vec3<f32>(1.0, 0.43, 0.21);
      var srgb = select(baseSrgb, claySrgb, uMode > 0.5);
      if (i.paint.a > 0.5) { srgb = i.paint.rgb; }
      if (isSel > 0.5) { srgb = mix(srgb, selSrgb, select(1.0, 0.45, i.paint.a > 0.5)); }
      else if (uHasSelection > 0.5 && i.paint.a < 0.5) {
        let lum = dot(srgb, vec3<f32>(0.299, 0.587, 0.114));
        srgb = mix(vec3<f32>(lum), srgb, 0.35) * mix(0.72, 0.88, uLight);
      }
      let albedo = pow(max(srgb, vec3<f32>(0.0)), vec3<f32>(2.2));
      let rough = select(select(select(0.31, 0.28, isSel > 0.5), 0.58, uMode > 0.5), 0.38, i.paint.a > 0.5);
      let metal = select(select(0.22, 0.05, uMode > 0.5), 0.08, i.paint.a > 0.5);
      let F0 = mix(vec3<f32>(0.05), albedo, metal);
      let Lkey = normalize(vec3<f32>(0.46, -0.56, 0.69));
      let Lfill = normalize(vec3<f32>(-0.68, -0.28, 0.42));
      let Lrim = normalize(vec3<f32>(-0.28, 0.74, 0.52));
      let wrapKey = clamp((dot(N, Lkey) + 0.22) / 1.22, 0.0, 1.0);
      let wrapFill = clamp((dot(N, Lfill) + 0.30) / 1.30, 0.0, 1.0);
      let wrapRim = clamp((dot(N, Lrim) + 0.18) / 1.18, 0.0, 1.0);
      let bounce = clamp(-N.z * 0.5 + 0.5, 0.0, 1.0);
      let diffuse = albedo * (1.0 - metal * 0.65) * (
        vec3<f32>(1.08, 1.02, 0.95) * wrapKey * 0.84 +
        vec3<f32>(0.70, 0.82, 1.04) * wrapFill * 0.32 +
        vec3<f32>(0.86, 0.90, 1.00) * wrapRim * 0.18 +
        mix(vec3<f32>(0.14, 0.15, 0.18), vec3<f32>(0.32, 0.34, 0.38), uLight) * bounce * 0.28 +
        vec3<f32>(mix(0.14, 0.24, uLight))
      );
      let Hkey = normalize(Lkey + V);
      let specKey = D_GGX(max(dot(N, Hkey), 0.0), rough) * max(dot(N, Lkey), 0.0) * 0.30;
      let Hfill = normalize(Lfill + V);
      let specFill = D_GGX(max(dot(N, Hfill), 0.0), min(0.85, rough + 0.18)) * max(dot(N, Lfill), 0.0) * 0.09;
      let R = reflect(-V, N);
      let env = studioEnv(R, rough, uLight);
      let F = F0 + (1.0 - F0) * fresnel;
      let specular = F * env * select(0.78, 0.30, uMode > 0.5) + (F0 + 0.26) * (vec3<f32>(1.04, 1.0, 0.95) * specKey + vec3<f32>(0.82, 0.90, 1.0) * specFill);
      let rimCol = select(mix(vec3<f32>(0.62, 0.72, 0.88), vec3<f32>(0.95, 0.97, 1.0), uLight), vec3<f32>(1.0, 0.54, 0.24), isSel > 0.5);
      let rim = rimCol * fresnel * select(select(0.22, 0.14, uMode > 0.5), 0.42, isSel > 0.5);
      var color = (diffuse + specular) * (i.ao * groundAo(i.modelPos, u.misc.yzw)) + rim;
      color = pow(aces(color * mix(1.06, 1.02, uLight)), vec3<f32>(1.0 / 2.2));
      return vec4<f32>(color, 1.0);
    }
    @fragment fn fs(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      return shade(i, frontFacing);
    }
    fn groupTint(g: f32) -> vec3<f32> {
      let h = fract(floor(g + 0.5) * 0.61803398875 + 0.08);
      let k = clamp(abs((h * 6.0 + vec3<f32>(0.0, 4.0, 2.0)) % vec3<f32>(6.0) - 3.0) - 1.0, vec3<f32>(0.0), vec3<f32>(1.0));
      return mix(vec3<f32>(0.74), k, 0.5);
    }
    @fragment fn fs_section(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      let clipDist = dot(u.clip.xyz, i.modelPos) - u.clip.w;
      let cutWidth = fwidth(clipDist) * 1.6;
      let offW = i.worldPos - i.modelPos;
      let eyeM = u.eyeLight.xyz - offW;
      let rayM = i.modelPos - eyeM;
      let denom = dot(u.clip.xyz, rayM);
      let tCap = select(-1.0, (u.clip.w - dot(u.clip.xyz, eyeM)) / denom, abs(denom) > 1e-12);
      let capM = eyeM + rayM * tCap;
      let hatchSign = select(-1.0, 1.0, (u32(max(i.group, 0.0) + 0.5) % 2u) == 0u);
      let hatch = (dot(capM, u.hatchU.xyz) + hatchSign * dot(capM, u.hatchV.xyz)) / u.hatchU.w;
      let hatchW = fwidth(hatch);
      if (clipDist > 0.0) { discard; }
      let uMode = u.modeSel.x;
      let uLight = u.eyeLight.w;
      if (!frontFacing && (uMode < 1.5 || uMode > 3.5) && tCap > 0.0 && tCap < 1.0) {
        let pInfo = parts[u32(i.part + 0.5)];
        var capFill: vec3<f32>;
        var capInk: vec3<f32>;
        if (uMode > 3.5) {
          capFill = select(vec3<f32>(0.97, 0.97, 0.965), vec3<f32>(0.99, 0.91, 0.85), pInfo.a > 0.75);
          capInk = vec3<f32>(0.09, 0.10, 0.13);
        } else {
          var capBase = select(select(pInfo.rgb, groupTint(i.group), u.misc.x > 0.5), mix(vec3<f32>(0.84, 0.82, 0.78), vec3<f32>(0.77, 0.75, 0.71), uLight), uMode > 0.5);
          if (pInfo.a > 0.75) { capBase = mix(capBase, vec3<f32>(1.0, 0.43, 0.21), 0.85); }
          else if (u.modeSel.y > 0.5) { capBase = mix(vec3<f32>(dot(capBase, vec3<f32>(0.299, 0.587, 0.114))), capBase, 0.35); }
          capFill = mix(capBase, vec3<f32>(1.0), 0.12) * mix(0.88, 0.96, uLight);
          capInk = capBase * mix(0.30, 0.40, uLight);
        }
        let dLine = 0.5 - abs(fract(hatch) - 0.5);
        let px = hatchW * 0.5;
        let line = 1.0 - smoothstep(px * 0.55, px * 1.45, dLine);
        return vec4<f32>(mix(capFill, capInk, line * 0.92), 1.0);
      }
      var col = shade(i, frontFacing);
      if (uMode < 1.5 || uMode > 3.5) {
        let cutLine = 1.0 - smoothstep(cutWidth * 0.5, cutWidth, -clipDist);
        let ink = select(mix(vec3<f32>(0.04, 0.05, 0.07), vec3<f32>(0.10, 0.12, 0.16), uLight), vec3<f32>(0.08, 0.09, 0.115), uMode > 3.5);
        col = vec4<f32>(mix(col.rgb, ink, cutLine * select(0.85, 0.92, uMode > 3.5)), col.a);
      }
      return col;
    }`;

  const WGSL_DECAL = `
    ${WGSL_MESH_U}
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) worldPos: vec3<f32>, @location(1) norm: vec3<f32>, @location(2) ao: f32, @location(3) col: vec3<f32>, @location(4) modelPos: vec3<f32> };
    @vertex fn vs(@location(0) aPos: vec3<f32>, @location(1) aNorm: vec3<f32>, @location(2) aAo: f32, @location(3) aCol: vec3<f32>, @location(4) aGroup: f32) -> VOut {
      var o: VOut;
      let world = aPos + groupOffset(aGroup);
      o.worldPos = world; o.modelPos = aPos; o.norm = aNorm; o.ao = aAo; o.col = aCol;
      var clip = u.vp * vec4<f32>(world, 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5;
      o.pos = clip;
      return o;
    }
    fn aces(x: vec3<f32>) -> vec3<f32> { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0)); }
    @fragment fn fs(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      if (u.modeSel.z > 0.5 && dot(u.clip.xyz, i.modelPos) > u.clip.w) { discard; }
      var N = normalize(i.norm);
      if (!frontFacing) { N = -N; }
      N = toDisplay(N, u.misc.y);
      let V = toDisplay(normalize(u.eyeLight.xyz - i.worldPos), u.misc.y);
      let uLight = u.eyeLight.w;
      let albedo = pow(max(i.col, vec3<f32>(0.0)), vec3<f32>(2.2));
      let Lkey = normalize(vec3<f32>(0.46, -0.56, 0.69));
      let Lfill = normalize(vec3<f32>(-0.68, -0.28, 0.42));
      let wrapKey = clamp((dot(N, Lkey) + 0.25) / 1.25, 0.0, 1.0);
      let wrapFill = clamp((dot(N, Lfill) + 0.35) / 1.35, 0.0, 1.0);
      let H = normalize(Lkey + V);
      let spec = pow(max(dot(N, H), 0.0), 28.0) * 0.16;
      var col = albedo * (vec3<f32>(1.08, 1.02, 0.96) * wrapKey * 0.88 + vec3<f32>(0.75, 0.85, 1.02) * wrapFill * 0.34 + vec3<f32>(mix(0.22, 0.34, uLight))) * (i.ao * groundAo(i.modelPos, u.misc.yzw)) + vec3<f32>(spec);
      col = pow(aces(col * 1.04), vec3<f32>(1.0 / 2.2));
      return vec4<f32>(col, 1.0);
    }`;

  const WGSL_EDGE = `
    ${WGSL_MESH_U}
    @group(0) @binding(1) var<storage, read> parts: array<vec4<f32>>;
    struct VOut { @builtin(position) pos: vec4<f32>, @location(0) part: f32, @location(1) modelPos: vec3<f32> };
    @vertex fn vs(@location(0) aPos: vec3<f32>, @location(1) aPart: f32, @location(2) aGroup: f32) -> VOut {
      var o: VOut;
      o.part = aPart;
      o.modelPos = aPos;
      let pInfo = parts[u32(aPart + 0.5)];
      if (pInfo.a > 0.25 && pInfo.a < 0.75) {
        o.pos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
        return o;
      }
      var clip = u.vp * vec4<f32>(aPos + groupOffset(aGroup), 1.0);
      clip.z = clip.z * 0.5 + clip.w * 0.5 - u.hatchV.w * clip.w;
      o.pos = clip;
      return o;
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      if (u.modeSel.z > 0.5 && dot(u.clip.xyz, i.modelPos) > u.clip.w) { discard; }
      let pInfo = parts[u32(i.part + 0.5)];
      let pCol = pInfo.rgb;
      let isSel = select(0.0, 1.0, pInfo.a > 0.75);
      let uLight = u.eyeLight.w;
      let uMode = u.modeSel.x;
      let uHasSelection = u.modeSel.y;
      if (isSel > 0.5) { return vec4<f32>(select(vec3<f32>(1.0, 0.58, 0.34), vec3<f32>(0.92, 0.36, 0.14), uMode > 3.5), 0.95); }
      if (uMode > 3.5) { return vec4<f32>(0.08, 0.09, 0.115, select(0.88, 0.34, uHasSelection > 0.5)); }
      if (uMode > 2.5) { return vec4<f32>(mix(pCol * 1.08, pCol * 0.48, uLight), select(0.88, 0.26, uHasSelection > 0.5)); }
      if (uMode > 1.5) { return vec4<f32>(mix(vec3<f32>(0.62, 0.82, 1.0), vec3<f32>(0.18, 0.34, 0.56), uLight), select(0.58, 0.22, uHasSelection > 0.5)); }
      let ink = mix(vec3<f32>(0.05, 0.06, 0.09), vec3<f32>(0.10, 0.12, 0.18), uLight);
      return vec4<f32>(ink, select(mix(0.42, 0.32, uLight), 0.20, uHasSelection > 0.5));
    }`;

  const WGSL_HAIR_GBUF = `
    struct HairU {
      vp: mat4x4<f32>,
      camRight: vec4<f32>,
      camUp: vec4<f32>,
      camFwd: vec4<f32>,
      camTargetRad: vec4<f32>,
      eyeFlags: vec4<f32>,
      clip: vec4<f32>,
    };
    @group(0) @binding(0) var<uniform> u: HairU;
    @group(0) @binding(1) var<storage, read> offsets: array<vec4<f32>>;
    @group(0) @binding(2) var<storage, read> parts: array<vec4<f32>>;
    struct VOut {
      @builtin(position) pos: vec4<f32>,
      @location(0) worldPos: vec3<f32>,
      @location(1) modelPos: vec3<f32>,
      @location(2) norm: vec3<f32>,
      @location(3) part: f32,
      @location(4) group: f32,
    };
    @vertex fn vs(
      @location(0) aPos: vec3<f32>,
      @location(1) aNorm: vec3<f32>,
      @location(2) aPart: f32,
      @location(3) aGroup: f32,
    ) -> VOut {
      var o: VOut;
      let pInfo = parts[u32(aPart + 0.5)];
      if (pInfo.a > 0.25 && pInfo.a < 0.75) {
        o.pos = vec4<f32>(0.0, 0.0, 0.0, 0.0);
        return o;
      }
      let off = select(vec3<f32>(0.0), offsets[u32(max(aGroup, 0.0) + 0.5)].xyz, u.camFwd.w > 0.5 && aGroup > -0.5);
      let world = aPos + off;
      o.worldPos = world; o.modelPos = aPos; o.norm = aNorm; o.part = aPart; o.group = aGroup;
      var clipPos = u.vp * vec4<f32>(world, 1.0);
      clipPos.z = clipPos.z * 0.5 + clipPos.w * 0.5;
      o.pos = clipPos;
      return o;
    }
    @fragment fn fs(i: VOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
      let sectionOn = u.eyeFlags.w > 0.5;
      if (sectionOn && dot(u.clip.xyz, i.modelPos) > u.clip.w) { discard; }
      var N = normalize(i.norm);
      var pW = i.worldPos;
      if (!frontFacing) {
        if (sectionOn) {
          let offW = i.worldPos - i.modelPos;
          let eyeM = u.eyeFlags.xyz - offW;
          let rayM = i.modelPos - eyeM;
          let denom = dot(u.clip.xyz, rayM);
          let tCap = select(-1.0, (u.clip.w - dot(u.clip.xyz, eyeM)) / denom, abs(denom) > 1e-12);
          if (tCap <= 0.0 || tCap >= 1.0) { discard; }
          pW = eyeM + rayM * tCap + offW;
          N = u.clip.xyz;
        } else {
          N = -N;
        }
      }
      let Nv = normalize(vec3<f32>(dot(N, u.camRight.xyz), dot(N, u.camUp.xyz), dot(N, -u.camFwd.xyz)));
      let d = clamp(dot(pW - u.camTargetRad.xyz, -u.camFwd.xyz) / max(1e-4, u.camTargetRad.w * 2.8) * 0.5 + 0.5, 0.02, 0.98);
      let idVal = select(i.part, i.group, u.camRight.w > 0.5);
      let idHash = 0.2 + 0.8 * fract((floor(idVal + 0.5) + 1.0) * 0.61803398875);
      return vec4<f32>(Nv.x * 0.5 + 0.5, Nv.y * 0.5 + 0.5, d, idHash);
    }`;

  const WGSL_HAIR_EDGE = `
    struct EdgeU { stepPx: f32, isCartoon: f32, outerR: f32, _p2: f32 };
    @group(0) @binding(0) var<uniform> u: EdgeU;
    @group(0) @binding(1) var hairTex: texture_2d<f32>;
    struct VOut { @builtin(position) pos: vec4<f32> };
    @vertex fn vs(@builtin(vertex_index) vid: u32) -> VOut {
      var p = array<vec2<f32>, 4>(vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, 1.0));
      var o: VOut;
      o.pos = vec4<f32>(p[vid], 0.0, 1.0);
      return o;
    }
    fn decN(rg: vec2<f32>) -> vec3<f32> {
      let xy = rg * 2.0 - 1.0;
      return vec3<f32>(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
    }
    fn sampleG(px: vec2<i32>, lim: vec2<i32>) -> vec4<f32> {
      return textureLoad(hairTex, clamp(px, vec2<i32>(0), lim), 0);
    }
    @fragment fn fs(i: VOut) -> @location(0) vec4<f32> {
      let dim = vec2<i32>(textureDimensions(hairTex));
      let lim = max(vec2<i32>(0), dim - vec2<i32>(1));
      let p = vec2<i32>(i.pos.xy);
      let s = max(1, i32(u.stepPx + 0.5));
      let c = sampleG(p, lim);
      var outerAlpha = 0.0;
      if (u.isCartoon > 0.5) {
        let rMax = max(2, min(8, i32(ceil(u.outerR + 0.5))));
        var minDist2 = 9801.0;
        let inObj = c.a >= 0.05;
        for (var oy = -rMax; oy <= rMax; oy++) {
          let oy2 = f32(oy * oy);
          if (oy2 >= minDist2) { continue; }
          for (var ox = -rMax; ox <= rMax; ox++) {
            let d2 = f32(ox * ox) + oy2;
            if (d2 >= minDist2) { continue; }
            let n = sampleG(p + vec2<i32>(ox, oy), lim);
            if ((n.a >= 0.05) != inObj) {
              minDist2 = d2;
            }
          }
        }
        outerAlpha = 1.0 - smoothstep(max(0.0, u.outerR - 0.65), u.outerR + 0.65, sqrt(minDist2));
      }
      if (c.a < 0.05) {
        if (outerAlpha < 0.01) { discard; }
        return vec4<f32>(0.08, 0.09, 0.115, outerAlpha * 0.96);
      }
      let l = sampleG(p - vec2<i32>(s, 0), lim);
      let r = sampleG(p + vec2<i32>(s, 0), lim);
      let u0 = sampleG(p - vec2<i32>(0, s), lim);
      let d0 = sampleG(p + vec2<i32>(0, s), lim);
      let sil = select(0.0, 1.0, l.a < 0.05 || r.a < 0.05 || u0.a < 0.05 || d0.a < 0.05);
      let dJump = max(
        max(select(0.0, c.b - l.b, l.a > 0.05), select(0.0, c.b - r.b, r.a > 0.05)),
        max(select(0.0, c.b - u0.b, u0.a > 0.05), select(0.0, c.b - d0.b, d0.a > 0.05))
      );
      let dLap = select(0.0, abs(l.b + r.b - 2.0 * c.b), l.a > 0.05 && r.a > 0.05)
               + select(0.0, abs(u0.b + d0.b - 2.0 * c.b), u0.a > 0.05 && d0.a > 0.05);
      let depthEdge = select(0.0, smoothstep(0.022, 0.058, dLap), dJump > 0.014);
      let nc = decN(c.rg);
      let nDiff = max(select(0.0, length(nc - decN(r.rg)), r.a > 0.05), select(0.0, length(nc - decN(d0.rg)), d0.a > 0.05));
      let normEdge = smoothstep(0.32, 0.58, nDiff);
      let idDiff = max(select(0.0, abs(c.a - r.a), r.a > 0.05 && abs(c.b - r.b) > 0.006), select(0.0, abs(c.a - d0.a), d0.a > 0.05 && abs(c.b - d0.b) > 0.006));
      let idEdge = step(0.025, idDiff);
      let innerAlpha = max(max(sil * 0.94, depthEdge * 0.90), max(normEdge * 0.80, idEdge * 0.65));
      let alpha = max(innerAlpha, outerAlpha * 0.96);
      if (alpha < 0.01) { discard; }
      return vec4<f32>(0.08, 0.09, 0.115, alpha);
    }`;

  let sharedWebGPUPromise = null;
  function getSharedWebGPU() {
    if (sharedWebGPUPromise) return sharedWebGPUPromise;
    sharedWebGPUPromise = (async () => {
      try {
        if (!navigator.gpu || typeof GPUTextureUsage === 'undefined') return null;
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) return null;
        const device = await adapter.requestDevice();
        const format = navigator.gpu.getPreferredCanvasFormat();
        const vendor = adapter.info?.vendor || '';
        const backend = /linux/i.test(navigator.platform || navigator.userAgent) ? 'WebGPU · Vulkan'
          : /mac/i.test(navigator.platform || navigator.userAgent) ? 'WebGPU · Metal'
          : 'WebGPU';
        device.lost?.then(() => { sharedWebGPUPromise = null; });
        return { device, format, backend, vendor };
      } catch {
        return null;
      }
    })();
    return sharedWebGPUPromise;
  }

  function createWebGPURenderer(canvas, gpuCtx) {
    if (!gpuCtx?.device) return null;
    const { device, format, backend } = gpuCtx;
    const ctx = canvas.getContext('webgpu');
    if (!ctx) return null;
    try {
      ctx.configure({ device, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    } catch { return null; }

    const alphaBlend = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const mkMod = (code) => device.createShaderModule({ code });
    const bgMod = mkMod(WGSL_BG), flMod = mkMod(WGSL_FLOOR), meshMod = mkMod(WGSL_MESH), decMod = mkMod(WGSL_DECAL), edgeMod = mkMod(WGSL_EDGE);
    const hairGMod = mkMod(WGSL_HAIR_GBUF), hairEMod = mkMod(WGSL_HAIR_EDGE);

    const SAMPLES = 4;
    const DS_FORMAT = 'depth24plus-stencil8';
    const writeStencil = { compare: 'always', passOp: 'replace' };
    const testCaps = { compare: 'equal', passOp: 'keep' };
    let bgPipe, floorPipe, meshOpaquePipe, meshXrayPipe, meshSectionPipe, meshSectionBackPipe, meshSectionXrayPipe, decalPipe, decalSectionPipe, edgePipe, edgeSectionPipe;
    let hairGbufPipe, hairGbufFrontPipe, hairGbufBackPipe, hairEdgePipe;
    try {
      bgPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: bgMod, entryPoint: 'vs' },
        fragment: { module: bgMod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
        multisample: { count: SAMPLES },
      });
      floorPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: flMod, entryPoint: 'vs', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
        fragment: { module: flMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: SAMPLES },
      });
      const meshVertBufs = [
        { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32' }] },
        { arrayStride: 16, attributes: [{ shaderLocation: 4, offset: 0, format: 'float32x4' }] },
        { arrayStride: 4, attributes: [{ shaderLocation: 5, offset: 0, format: 'float32' }] },
      ];
      meshOpaquePipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1.0 },
        multisample: { count: SAMPLES },
      });
      meshXrayPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1.0 },
        multisample: { count: SAMPLES },
      });
      // Section: fronts (stencil 0) then backs = caps (stencil 1) pushed slightly behind coincident fronts.
      meshSectionPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs_section', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'back' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 1, depthBiasSlopeScale: 1.0, stencilFront: writeStencil, stencilBack: writeStencil },
        multisample: { count: SAMPLES },
      });
      meshSectionBackPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs_section', targets: [{ format }] },
        primitive: { topology: 'triangle-list', cullMode: 'front' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 6, depthBiasSlopeScale: 2.0, stencilFront: writeStencil, stencilBack: writeStencil },
        multisample: { count: SAMPLES },
      });
      meshSectionXrayPipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: meshMod, entryPoint: 'vs', buffers: meshVertBufs },
        fragment: { module: meshMod, entryPoint: 'fs_section', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: SAMPLES },
      });
      const decalDesc = {
        layout: 'auto',
        vertex: {
          module: decMod, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: 'float32' }] },
          ],
        },
        fragment: { module: decMod, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal', depthBias: -2, depthBiasSlopeScale: -2.5 },
        multisample: { count: SAMPLES },
      };
      decalPipe = device.createRenderPipeline(decalDesc);
      decalSectionPipe = device.createRenderPipeline({ ...decalDesc, depthStencil: { ...decalDesc.depthStencil, stencilFront: testCaps, stencilBack: testCaps } });
      const edgeDesc = {
        layout: 'auto',
        vertex: {
          module: edgeMod, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
          ],
        },
        fragment: { module: edgeMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'line-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: SAMPLES },
      };
      edgePipe = device.createRenderPipeline(edgeDesc);
      edgeSectionPipe = device.createRenderPipeline({ ...edgeDesc, depthStencil: { ...edgeDesc.depthStencil, stencilFront: testCaps, stencilBack: testCaps } });
      const hairGDesc = {
        layout: 'auto',
        vertex: {
          module: hairGMod, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32' }] },
          ],
        },
        fragment: { module: hairGMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal' },
      };
      hairGbufPipe = device.createRenderPipeline(hairGDesc);
      hairGbufFrontPipe = device.createRenderPipeline({ ...hairGDesc, primitive: { topology: 'triangle-list', cullMode: 'back' } });
      hairGbufBackPipe = device.createRenderPipeline({ ...hairGDesc, primitive: { topology: 'triangle-list', cullMode: 'front' }, depthStencil: { ...hairGDesc.depthStencil, depthBias: 6, depthBiasSlopeScale: 2.0 } });
      hairEdgePipe = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: hairEMod, entryPoint: 'vs' },
        fragment: { module: hairEMod, entryPoint: 'fs', targets: [{ format, blend: alphaBlend }] },
        primitive: { topology: 'triangle-strip' },
        depthStencil: { format: DS_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
        multisample: { count: SAMPLES },
      });
    } catch { return null; }

    const mkUniform = (size) => device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const bgU = mkUniform(16), floorU = mkUniform(112), meshU = mkUniform(160), hairU = mkUniform(160), hairEdgeU = mkUniform(16);
    const shadowTex = device.createTexture({
      size: [SHADOW_RES, SHADOW_RES, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const shadowSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    const bgBG = device.createBindGroup({ layout: bgPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: bgU } }] });
    const floorBG = device.createBindGroup({
      layout: floorPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: floorU } },
        { binding: 1, resource: shadowSampler },
        { binding: 2, resource: shadowTex.createView() },
      ],
    });
    let partWritten: Float32Array | null = null;
    let partBuffer, partData, offsetBuffer, offsetData, meshOpaqueBG, meshXrayBG, meshSectionBG, meshSectionBackBG, meshSectionXrayBG, decalBG, decalSectionBG, edgeBG, edgeSectionBG;
    let hairGbufBG, hairGbufFrontBG, hairGbufBackBG, hairEdgeBG;
    let lastOffsetVer = -1, lastShadowScene = null, lastShadowKey = '', shadowMeta = { uMin: 0, vMin: 0, uSpan: 1, vSpan: 1 };

    const bgData = new Float32Array(4);
    const floorData = new Float32Array(28);
    const meshData = new Float32Array(40);
    const hairData = new Float32Array(40);
    const hairEdgeData = new Float32Array(4);

    const makeVertexBuf = (arr) => {
      const byteLen = Math.max(16, Math.ceil(arr.byteLength / 4) * 4);
      const b = device.createBuffer({ size: byteLen, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      if (arr.byteLength > 0) device.queue.writeBuffer(b, 0, arr);
      return b;
    };

    let msaaTex = null, msaaView = null, depthTex = null, depthView = null, hairTex = null, hairView = null, hairDepthTex = null, hairDepthView = null, texW = 0, texH = 0, hairW = 0, hairH = 0;
    let uploadedScene = null, uploadedFloorAxis = '', meshBuffers = null, floorBuf = null;
    let paintBuf = null, lastPaintVer = -1, lastFillPreview = null;
    let decalBufs = null, lastDecalVer = -1, decalVertCount = 0;
    const caps = { section: true, explode: true };

    const ensureTargets = (pw, ph, needHair) => {
      if (texW !== pw || texH !== ph || !msaaTex || !depthTex) {
        msaaTex?.destroy(); depthTex?.destroy();
        texW = pw; texH = ph;
        msaaTex = device.createTexture({ size: [pw, ph], sampleCount: SAMPLES, format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
        msaaView = msaaTex.createView();
        depthTex = device.createTexture({ size: [pw, ph], sampleCount: SAMPLES, format: DS_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
        depthView = depthTex.createView();
      }
      if (needHair && (hairW !== pw || hairH !== ph || !hairTex || !hairDepthTex)) {
        hairTex?.destroy(); hairDepthTex?.destroy();
        hairW = pw; hairH = ph;
        hairTex = device.createTexture({ size: [pw, ph], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        hairView = hairTex.createView();
        hairDepthTex = device.createTexture({ size: [pw, ph], format: DS_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
        hairDepthView = hairDepthTex.createView();
        hairEdgeBG = device.createBindGroup({
          layout: hairEdgePipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: hairEdgeU } },
            { binding: 1, resource: hairView },
          ],
        });
      }
    };

    const uploadScene = (scene) => {
      if (uploadedScene === scene && meshBuffers) return meshBuffers;
      if (meshBuffers) {
        for (const b of [meshBuffers.pos, meshBuffers.norm, meshBuffers.ao, meshBuffers.part, meshBuffers.group, meshBuffers.edgePos, meshBuffers.edgePart, meshBuffers.edgeGroup]) b?.destroy();
      }
      floorBuf?.destroy();
      partBuffer?.destroy();
      offsetBuffer?.destroy();
      const gpu = prepareMeshData(scene);
      partData = new Float32Array(scene.parts.length * 4);
      partWritten = null;
      partBuffer = device.createBuffer({ size: partData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      offsetData = new Float32Array(Math.max(1, gpu.groupCount) * 4);
      offsetBuffer = device.createBuffer({ size: offsetData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      lastOffsetVer = -1;
      const entries = [
        { binding: 0, resource: { buffer: meshU } },
        { binding: 1, resource: { buffer: partBuffer } },
        { binding: 2, resource: { buffer: offsetBuffer } },
      ];
      const bindParts = pipe => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
      meshOpaqueBG = bindParts(meshOpaquePipe);
      meshXrayBG = bindParts(meshXrayPipe);
      meshSectionBG = bindParts(meshSectionPipe);
      meshSectionBackBG = bindParts(meshSectionBackPipe);
      meshSectionXrayBG = bindParts(meshSectionXrayPipe);
      edgeBG = bindParts(edgePipe);
      edgeSectionBG = bindParts(edgeSectionPipe);
      decalBG = device.createBindGroup({ layout: decalPipe.getBindGroupLayout(0), entries: [entries[0], entries[2]] });
      decalSectionBG = device.createBindGroup({ layout: decalSectionPipe.getBindGroupLayout(0), entries: [entries[0], entries[2]] });
      const hairEntries = [
        { binding: 0, resource: { buffer: hairU } },
        { binding: 1, resource: { buffer: offsetBuffer } },
        { binding: 2, resource: { buffer: partBuffer } },
      ];
      hairGbufBG = device.createBindGroup({ layout: hairGbufPipe.getBindGroupLayout(0), entries: hairEntries });
      hairGbufFrontBG = device.createBindGroup({ layout: hairGbufFrontPipe.getBindGroupLayout(0), entries: hairEntries });
      hairGbufBackBG = device.createBindGroup({ layout: hairGbufBackPipe.getBindGroupLayout(0), entries: hairEntries });
      floorBuf = makeVertexBuf(buildFloorQuad(scene, 'z'));
      uploadedFloorAxis = 'z';
      meshBuffers = {
        pos: makeVertexBuf(gpu.positions),
        norm: makeVertexBuf(gpu.vNormals),
        ao: makeVertexBuf(gpu.vAo),
        part: makeVertexBuf(gpu.vPart),
        group: makeVertexBuf(gpu.vGroup),
        edgePos: makeVertexBuf(gpu.edgePositions),
        edgePart: makeVertexBuf(gpu.edgeParts),
        edgeGroup: makeVertexBuf(gpu.edgeGroups),
        triVertCount: gpu.triCount * 3,
        edgeVertCount: gpu.edgeVertCount,
        shadows: gpu.shadows,
      };
      uploadedScene = scene;
      lastPaintVer = -1;
      lastDecalVer = -1;
      return meshBuffers;
    };

    const syncDynamic = (buf, state) => {
      const pVer = state.paintVersion || 0;
      const preview = state.tool === 'fill' ? state.fillPreview : null;
      const previewKey = preview ? (state.fillPreviewVersion || 1) : 0;
      if (pVer !== lastPaintVer || previewKey !== lastFillPreview || !paintBuf) {
        lastPaintVer = pVer;
        lastFillPreview = previewKey;
        const arr = preview || state.displayPaint || state.fillPaint || new Float32Array(Math.max(1, buf.triVertCount) * 4);
        if (paintBuf?.size === arr.byteLength) device.queue.writeBuffer(paintBuf, 0, arr);
        else { paintBuf?.destroy(); paintBuf = makeVertexBuf(arr); }
      }
      const dVer = state.decalVersion || 0;
      if (dVer !== lastDecalVer) {
        lastDecalVer = dVer;
        if (decalBufs) for (const b of decalBufs) b?.destroy();
        decalBufs = null;
        const strokes = state.brushStrokes || [];
        let total = 0;
        for (const s of strokes) total += s.pos.length;
        decalVertCount = Math.floor(total / 3);
        if (decalVertCount > 0) {
          const pAll = new Float32Array(total), nAll = new Float32Array(total), aAll = new Float32Array(decalVertCount), cAll = new Float32Array(total);
          const gAll = new Float32Array(decalVertCount).fill(-1);
          let off3 = 0, off1 = 0;
          for (const s of strokes) {
            pAll.set(s.pos, off3); nAll.set(s.norm, off3); cAll.set(s.col, off3); aAll.set(s.ao, off1);
            if (s.group?.length === s.ao.length) gAll.set(s.group, off1);
            off3 += s.pos.length; off1 += s.ao.length;
          }
          decalBufs = [makeVertexBuf(pAll), makeVertexBuf(nAll), makeVertexBuf(aAll), makeVertexBuf(cAll), makeVertexBuf(gAll)];
        }
      }
    };

    function render(scene, state, cssW, cssH, dpr, light) {
      const pw = Math.max(1, Math.round(cssW * dpr));
      const ph = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      const modeIdx = Math.max(0, RENDER_MODES.indexOf(state.renderMode));
      const isCartoon = modeIdx === 5;
      const isHairline = modeIdx === 4 || isCartoon || modeIdx === 8;
      ensureTargets(pw, ph, isHairline);

      const cam = computeCamera(scene, state, cssW, cssH);
      const buf = uploadScene(scene);
      syncDynamic(buf, state);
      const explodeOn = !!state.explodeOffsets;
      if (explodeOn && (state.explodeVersion || 0) !== lastOffsetVer) {
        lastOffsetVer = state.explodeVersion || 0;
        const src = state.explodeOffsets;
        for (let g = 0; g * 4 < offsetData.length && g * 3 + 2 < src.length; g++) {
          offsetData[g * 4] = src[g * 3]; offsetData[g * 4 + 1] = src[g * 3 + 1]; offsetData[g * 4 + 2] = src[g * 3 + 2];
        }
        device.queue.writeBuffer(offsetBuffer, 0, offsetData);
      }
      const clip = sectionPlane(scene, state);
      const lightVal = isHairline ? 2 : (light ? 1 : 0);

      bgData[0] = lightVal;
      device.queue.writeBuffer(bgU, 0, bgData);

      const upAxis = normUpAxis(state.upAxis);
      const { u, v, w } = upFrame(upAxis);
      if (uploadedFloorAxis !== upAxis) {
        uploadedFloorAxis = upAxis;
        device.queue.writeBuffer(floorBuf, 0, buildFloorQuad(scene, upAxis));
      }
      const R = Math.max(1e-4, scene.bounds.radius);
      const rawStep = R / 4.2;
      const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
      const step = (rawStep / pow10 >= 5 ? 5 : rawStep / pow10 >= 2 ? 2 : 1) * pow10;
      const sKey = shadowCacheKey(upAxis, state.hiddenParts, explodeOn, state.explodeShadowVersion ?? state.explodeVersion ?? 0);
      if (scene !== lastShadowScene || sKey !== lastShadowKey) {
        lastShadowScene = scene;
        lastShadowKey = sKey;
        const baked = bakeFloorShadow(scene, upAxis, state.hiddenParts, explodeOn ? state.explodeOffsets : null, sKey);
        shadowMeta = baked;
        device.queue.writeTexture({ texture: shadowTex }, baked.data, { bytesPerRow: baked.size * 4, rowsPerImage: baked.size }, [baked.size, baked.size, 1]);
      }
      floorData.set(cam.vp, 0);
      floorData[16] = scene.bounds.center[u]; floorData[17] = scene.bounds.center[v];
      floorData[18] = R; floorData[19] = step;
      floorData[20] = lightVal; floorData[21] = 0; floorData[22] = w; floorData[23] = 0;
      floorData[24] = shadowMeta.uMin; floorData[25] = shadowMeta.vMin;
      floorData[26] = shadowMeta.uSpan; floorData[27] = shadowMeta.vSpan;
      device.queue.writeBuffer(floorU, 0, floorData);

      meshData.set(cam.vp, 0);
      meshData[16] = cam.eye[0]; meshData[17] = cam.eye[1]; meshData[18] = cam.eye[2]; meshData[19] = lightVal;
      meshData[20] = modeIdx; meshData[21] = state.selectedParts.size > 0 ? 1 : 0;
      meshData[22] = clip ? 1 : 0; meshData[23] = explodeOn ? 1 : 0;
      if (clip) {
        const hb = orthoBasis(clip.n);
        meshData.set([clip.n[0], clip.n[1], clip.n[2], clip.d], 24);
        meshData.set([hb.x[0], hb.x[1], hb.x[2], Math.max(1e-6, cam.worldPerPx * HATCH_PX)], 28);
        meshData.set([hb.y[0], hb.y[1], hb.y[2], 0], 32);
        meshData[36] = explodeGroups(scene).byShell ? 1 : 0;
      } else {
        meshData.fill(0, 24, 40);
        meshData[31] = 1;
      }
      meshData[37] = w;
      meshData[38] = scene.bounds.min[w];
      meshData[39] = Math.max(1e-4, scene.bounds.size[w] * 0.34);
      for (const [i, part] of scene.parts.entries()) {
        const [r, g, b] = hexToRgb01(part.color);
        const o = i * 4;
        partData[o] = r; partData[o + 1] = g; partData[o + 2] = b;
        partData[o + 3] = state.hiddenParts?.has(i) ? 0.5 : (state.selectedParts.has(i) ? 1 : 0);
      }
      if (!partWritten || !floatsEqual(partWritten, partData)) {
        device.queue.writeBuffer(partBuffer, 0, partData);
        partWritten = partData.slice();
      }
      device.queue.writeBuffer(meshU, 0, meshData);


      const enc = device.createCommandEncoder();
      if (isHairline && buf.triVertCount > 0) {
        const capByGroup = explodeGroups(scene).byShell ? 1 : 0;
        hairData.set(cam.vp, 0);
        hairData.set([cam.right[0], cam.right[1], cam.right[2], capByGroup], 16);
        hairData.set([cam.up[0], cam.up[1], cam.up[2], 0], 20);
        hairData.set([cam.forward[0], cam.forward[1], cam.forward[2], explodeOn ? 1 : 0], 24);
        hairData.set([cam.target[0], cam.target[1], cam.target[2], R], 28);
        hairData.set([cam.eye[0], cam.eye[1], cam.eye[2], clip ? 1 : 0], 32);
        hairData.set(clip ? [clip.n[0], clip.n[1], clip.n[2], clip.d] : [0, 0, 0, 0], 36);
        device.queue.writeBuffer(hairU, 0, hairData);
        hairEdgeData[0] = Math.max(1, Math.round(dpr * 0.65));
        hairEdgeData[1] = isCartoon ? 1 : 0;
        hairEdgeData[2] = isCartoon ? Math.max(2.8, Math.min(8.0, 3.2 * dpr)) : 0;
        device.queue.writeBuffer(hairEdgeU, 0, hairEdgeData);
        const hPass = enc.beginRenderPass({
          colorAttachments: [{ view: hairView, clearValue: { r: 0.5, g: 0.5, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
          depthStencilAttachment: { view: hairDepthView, depthClearValue: 1.0, depthLoadOp: 'clear', depthStoreOp: 'discard', stencilClearValue: 0, stencilLoadOp: 'clear', stencilStoreOp: 'discard' },
        });
        hPass.setVertexBuffer(0, buf.pos);
        hPass.setVertexBuffer(1, buf.norm);
        hPass.setVertexBuffer(2, buf.part);
        hPass.setVertexBuffer(3, buf.group);
        if (clip) {
          hPass.setPipeline(hairGbufFrontPipe); hPass.setBindGroup(0, hairGbufFrontBG); hPass.draw(buf.triVertCount);
          hPass.setPipeline(hairGbufBackPipe); hPass.setBindGroup(0, hairGbufBackBG); hPass.draw(buf.triVertCount);
        } else {
          hPass.setPipeline(hairGbufPipe); hPass.setBindGroup(0, hairGbufBG); hPass.draw(buf.triVertCount);
        }
        hPass.end();
      }
      const pass = enc.beginRenderPass({
        colorAttachments: [{
          view: msaaView,
          resolveTarget: ctx.getCurrentTexture().createView(),
          clearValue: isHairline ? { r: 0.992, g: 0.992, b: 0.988, a: 1 } : { r: 0.08, g: 0.09, b: 0.12, a: 1 },
          loadOp: 'clear',
          storeOp: 'discard',
        }],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
          stencilClearValue: 0,
          stencilLoadOp: 'clear',
          stencilStoreOp: 'discard',
        },
      });

      pass.setPipeline(bgPipe);
      pass.setBindGroup(0, bgBG);
      pass.draw(4);

      if (!isHairline) {
        pass.setPipeline(floorPipe);
        pass.setBindGroup(0, floorBG);
        pass.setVertexBuffer(0, floorBuf);
        pass.draw(4);
      }

      if (buf.triVertCount > 0 && modeIdx !== 3) {
        const isXray = modeIdx === 2;
        const sectioned = clip && !isXray;
        if (clip) {
          pass.setPipeline(isXray ? meshSectionXrayPipe : meshSectionPipe);
          pass.setBindGroup(0, isXray ? meshSectionXrayBG : meshSectionBG);
          pass.setStencilReference(0);
        } else {
          pass.setPipeline(isXray ? meshXrayPipe : meshOpaquePipe);
          pass.setBindGroup(0, isXray ? meshXrayBG : meshOpaqueBG);
        }
        pass.setVertexBuffer(0, buf.pos);
        pass.setVertexBuffer(1, buf.norm);
        pass.setVertexBuffer(2, buf.ao);
        pass.setVertexBuffer(3, buf.part);
        pass.setVertexBuffer(4, paintBuf);
        pass.setVertexBuffer(5, buf.group);
        pass.draw(buf.triVertCount);
        if (sectioned) {
          pass.setPipeline(meshSectionBackPipe);
          pass.setBindGroup(0, meshSectionBackBG);
          pass.setStencilReference(1);
          pass.draw(buf.triVertCount);
        }
      }
      pass.setStencilReference(0);

      if (decalVertCount > 0 && decalBufs && modeIdx !== 3) {
        pass.setPipeline(clip ? decalSectionPipe : decalPipe);
        pass.setBindGroup(0, clip ? decalSectionBG : decalBG);
        pass.setVertexBuffer(0, decalBufs[0]);
        pass.setVertexBuffer(1, decalBufs[1]);
        pass.setVertexBuffer(2, decalBufs[2]);
        pass.setVertexBuffer(3, decalBufs[3]);
        pass.setVertexBuffer(4, decalBufs[4]);
        pass.draw(decalVertCount);
      }

      if (isHairline && buf.triVertCount > 0) {
        pass.setPipeline(hairEdgePipe);
        pass.setBindGroup(0, hairEdgeBG);
        pass.draw(4);
      }

      if (buf.edgeVertCount > 0) {
        pass.setPipeline(clip ? edgeSectionPipe : edgePipe);
        pass.setBindGroup(0, clip ? edgeSectionBG : edgeBG);
        pass.setVertexBuffer(0, buf.edgePos);
        pass.setVertexBuffer(1, buf.edgePart);
        pass.setVertexBuffer(2, buf.edgeGroup);
        pass.draw(buf.edgeVertCount);
      }

      pass.end();
      device.queue.submit([enc.finish()]);
      return cam;
    }

    function dispose() {
      msaaTex?.destroy(); depthTex?.destroy(); hairTex?.destroy(); hairDepthTex?.destroy(); shadowTex.destroy();
      bgU.destroy(); floorU.destroy(); meshU.destroy(); hairU.destroy(); hairEdgeU.destroy();
      partBuffer?.destroy(); offsetBuffer?.destroy();
      floorBuf?.destroy(); paintBuf?.destroy();
      if (meshBuffers) for (const b of [meshBuffers.pos, meshBuffers.norm, meshBuffers.ao, meshBuffers.part, meshBuffers.group, meshBuffers.edgePos, meshBuffers.edgePart, meshBuffers.edgeGroup]) b?.destroy();
      if (decalBufs) for (const b of decalBufs) b?.destroy();
    }

    return { render, dispose, backend, caps, isWebGPU: true };
  }

  function createWebGLRenderer(canvas) {
    const opts = { antialias: true, alpha: false, depth: true, stencil: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' };
    const gl2 = canvas.getContext('webgl2', opts);
    const gl = gl2 || canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rawRenderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
    const api = gl2 ? 'WebGL2' : 'WebGL';
    const backend = /vulkan/i.test(rawRenderer) ? `${api} · Vulkan` : api;

    // Cached uniform & attribute location lookups (eliminates 60+ GL queries per frame).
    const uCache = new Map<WebGLProgram, Record<string, WebGLUniformLocation | null>>();
    const aCache = new Map<WebGLProgram, Record<string, number>>();
    const uLoc = (prog: WebGLProgram, name: string): WebGLUniformLocation | null => {
      let map = uCache.get(prog);
      if (!map) { map = Object.create(null); uCache.set(prog, map); }
      if (!(name in map)) map[name] = gl.getUniformLocation(prog, name);
      return map[name];
    };
    const aLoc = (prog: WebGLProgram, name: string): number => {
      let map = aCache.get(prog);
      if (!map) { map = Object.create(null); aCache.set(prog, map); }
      if (!(name in map)) map[name] = gl.getAttribLocation(prog, name);
      return map[name];
    };

    // Compile only the 4 default Studio programs up front; compile mode-specific shaders lazily on first use.
    let bgProg, floorProg, meshProg, edgeProg;
    try {
      bgProg = compileProgram(gl, BG_VS, BG_FS);
      floorProg = compileProgram(gl, FLOOR_VS, FLOOR_FS);
      meshProg = compileProgram(gl, MESH_VS, MESH_FS);
      edgeProg = compileProgram(gl, EDGE_VS, EDGE_FS);
    } catch {
      return null;
    }
    let decalProg = null, decalTried = false;
    let hairGbufProg = null, hairEdgeProg = null, inkEdtXProg = null, inkEdtYProg = null, silhouetteProg = null, fxaaProg = null, hairTried = false;
    let meshSectionProg = null, sectionTried = false;
    const getDecalProg = () => {
      if (!decalTried) {
        decalTried = true;
        try { decalProg = compileProgram(gl, DECAL_VS, DECAL_FS); }
        catch (err) { console.warn('CAD decal shader unavailable:', err?.message || err); }
      }
      return decalProg;
    };
    const ensureHairProgs = () => {
      if (hairTried) return;
      hairTried = true;
      try {
        hairGbufProg = compileProgram(gl, HAIR_GBUF_VS, HAIR_GBUF_FS);
        hairEdgeProg = compileProgram(gl, BG_VS, HAIR_EDGE_FS);
        inkEdtXProg = compileProgram(gl, BG_VS, INK_EDT_X_FS);
        inkEdtYProg = compileProgram(gl, BG_VS, INK_EDT_Y_FS);
        silhouetteProg = compileProgram(gl, BG_VS, SILHOUETTE_FS);
        fxaaProg = compileProgram(gl, BG_VS, FXAA_FS);
      } catch (err) {
        console.warn('CAD hairline shader unavailable:', err?.message || err);
      }
    };
    const sectionSrc = sectionShaderSources(gl, !!gl2);
    const getMeshSectionProg = () => {
      if (!sectionTried) {
        sectionTried = true;
        try { if (sectionSrc) meshSectionProg = compileProgram(gl, sectionSrc.vs, sectionSrc.fs); }
        catch (err) { console.warn('CAD section shader unavailable:', err?.message || err); }
      }
      return meshSectionProg;
    };
    const floatTextures = !!gl2 || !!gl.getExtension('OES_texture_float');
    const caps = {
      section: !!sectionSrc,
      explode: floatTextures && gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) > 0,
    };

    let surface = null, surfaceTried = false;
    const getSurface = () => {
      if (!surfaceTried) { surfaceTried = true; surface = gl2 ? window.cadLookdev?.create(gl2) || null : null; }
      return surface;
    };
    let toolpath = null, toolpathTried = false;
    const getToolpath = () => {
      if (!toolpathTried) { toolpathTried = true; toolpath = gl2 ? window.cadToolpath?.createRenderer(gl2) || null : null; }
      return toolpath;
    };
    const bgBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bgBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const floorBuf = gl.createBuffer();
    const hairFbo = gl.createFramebuffer();
    const hairTex = gl.createTexture();
    const hairDepth = gl.createRenderbuffer();
    const inkTmpFbo = gl.createFramebuffer();
    const inkBaseTex = gl.createTexture();
    const inkRawTex = gl.createTexture();
    const inkTmpTex = gl.createTexture();
    const inkAaTex = gl.createTexture();
    let hairW = 0, hairH = 0, inkW = 0, inkH = 0;
    const initTex2D = (unit, tex, pw, ph, fmt = gl.RGBA, filter = gl.NEAREST) => {
      gl.activeTexture(unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, fmt, pw, ph, 0, fmt, gl.UNSIGNED_BYTE, null);
    };
    const ensureInkTargets = (pw, ph) => {
      if (inkW === pw && inkH === ph) return;
      inkW = pw; inkH = ph;
      // Default framebuffer has alpha:false (gl.RGB), so copyTexSubImage2D targets must use gl.RGB.
      initTex2D(gl.TEXTURE3, inkBaseTex, pw, ph, gl.RGB, gl.NEAREST);
      initTex2D(gl.TEXTURE3, inkRawTex, pw, ph, gl.RGB, gl.NEAREST);
      initTex2D(gl.TEXTURE3, inkTmpTex, pw, ph, gl.RGBA, gl.NEAREST);
      initTex2D(gl.TEXTURE3, inkAaTex, pw, ph, gl.RGB, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, inkTmpFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, inkTmpTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
    };
    const ensureHairTarget = (pw, ph) => {
      if (hairW === pw && hairH === ph) return;
      hairW = pw; hairH = ph;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, hairTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, hairDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, pw, ph);
      gl.bindFramebuffer(gl.FRAMEBUFFER, hairFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, hairTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, hairDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
    };
    const paintBuf = gl.createBuffer();
    let hasPaintBuf = false;
    const decalPosBuf = gl.createBuffer();
    const decalNormBuf = gl.createBuffer();
    const decalAoBuf = gl.createBuffer();
    const decalColBuf = gl.createBuffer();
    const decalGroupBuf = gl.createBuffer();

    let uploadedScene = null;
    let uploadedFloorAxis = '';
    let meshBuffers = null;
    let lastPaintVer = -1, lastFillPreview = null;
    let lastDecalVer = -1;
    let decalVertCount = 0;

    // WebGL2 VAO cache per scene/pass (rebuilt only on scene/pose/paint change).
    const vaos = new Map<string, WebGLVertexArrayObject>();
    const clearVaos = () => {
      if (!gl2) return;
      for (const v of vaos.values()) gl2.deleteVertexArray(v);
      vaos.clear();
    };

    const uploadScene = (scene) => {
      if (uploadedScene === scene && meshBuffers) return meshBuffers;
      clearVaos();
      if (meshBuffers) {
        for (const b of Object.values(meshBuffers)) if (b instanceof WebGLBuffer) gl.deleteBuffer(b);
      }
      const gpu = prepareMeshData(scene);
      const makeBuf = (arr) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
        return b;
      };
      gl.bindBuffer(gl.ARRAY_BUFFER, floorBuf);
      gl.bufferData(gl.ARRAY_BUFFER, buildFloorQuad(scene, 'z'), gl.STATIC_DRAW);
      uploadedFloorAxis = 'z';

      meshBuffers = {
        pos: makeBuf(gpu.positions),
        norm: makeBuf(gpu.vNormals),
        ao: makeBuf(gpu.vAo),
        part: makeBuf(gpu.vPart),
        group: makeBuf(gpu.vGroup),
        edgePos: makeBuf(gpu.edgePositions),
        edgePart: makeBuf(gpu.edgeParts),
        edgeGroup: makeBuf(gpu.edgeGroups),
        triVertCount: gpu.triCount * 3,
        edgeVertCount: gpu.edgeVertCount,
        groupCount: gpu.groupCount,
      };
      uploadedScene = scene;
      lastPaintVer = -1;
      lastDecalVer = -1;
      lastOffsetVer = -1;
      return meshBuffers;
    };

    const syncDynamicBuffers = (buf, state) => {
      const pVer = state.paintVersion || 0;
      const preview = state.tool === 'fill' ? state.fillPreview : null;
      const previewKey = preview ? (state.fillPreviewVersion || 1) : 0;
      const arr = preview || state.displayPaint || state.fillPaint || null;
      const wantPaint = Boolean(arr);
      if (pVer !== lastPaintVer || previewKey !== lastFillPreview || wantPaint !== hasPaintBuf) {
        lastPaintVer = pVer;
        lastFillPreview = previewKey;
        if (wantPaint !== hasPaintBuf) {
          hasPaintBuf = wantPaint;
          if (gl2) {
            for (const k of ['mesh:0', 'mesh:1', 'meshSec:0', 'meshSec:1']) {
              const v = vaos.get(k);
              if (v) { gl2.deleteVertexArray(v); vaos.delete(k); }
            }
          }
        }
        if (arr) {
          gl.bindBuffer(gl.ARRAY_BUFFER, paintBuf);
          gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
        }
      }
      const dVer = state.decalVersion || 0;
      if (dVer !== lastDecalVer) {
        lastDecalVer = dVer;
        const strokes = state.brushStrokes || [];
        let total = 0;
        for (const s of strokes) total += s.pos.length;
        decalVertCount = Math.floor(total / 3);
        if (decalVertCount > 0) {
          const pAll = new Float32Array(total);
          const nAll = new Float32Array(total);
          const aAll = new Float32Array(decalVertCount);
          const cAll = new Float32Array(total);
          const gAll = new Float32Array(decalVertCount).fill(-1);
          let off3 = 0, off1 = 0;
          for (const s of strokes) {
            pAll.set(s.pos, off3);
            nAll.set(s.norm, off3);
            cAll.set(s.col, off3);
            aAll.set(s.ao, off1);
            if (s.group?.length === s.ao.length) gAll.set(s.group, off1);
            off3 += s.pos.length;
            off1 += s.ao.length;
          }
          gl.bindBuffer(gl.ARRAY_BUFFER, decalGroupBuf); gl.bufferData(gl.ARRAY_BUFFER, gAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalPosBuf); gl.bufferData(gl.ARRAY_BUFFER, pAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalNormBuf); gl.bufferData(gl.ARRAY_BUFFER, nAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalAoBuf); gl.bufferData(gl.ARRAY_BUFFER, aAll, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, decalColBuf); gl.bufferData(gl.ARRAY_BUFFER, cAll, gl.DYNAMIC_DRAW);
        }
      }
    };

    // Posed (animated) geometry replaces the rest positions and normals without touching the topology buffers.
    let posePos = null, poseNorm = null, poseEdge = null, posePosBytes = 0, poseNormBytes = 0, poseEdgeBytes = 0, uploadedPose = null, shadowPose = null, poseShadowAt = 0;
    const syncPose = (state) => {
      if (!state.pose || uploadedPose === state.pose) return;
      uploadedPose = state.pose;
      posePos ||= gl.createBuffer(); poseNorm ||= gl.createBuffer();
      const posArr = state.pose.positions, normArr = state.pose.normals;
      gl.bindBuffer(gl.ARRAY_BUFFER, posePos);
      if (posePosBytes === posArr.byteLength) gl.bufferSubData(gl.ARRAY_BUFFER, 0, posArr);
      else { gl.bufferData(gl.ARRAY_BUFFER, posArr, gl.DYNAMIC_DRAW); posePosBytes = posArr.byteLength; }
      if (normArr) {
        gl.bindBuffer(gl.ARRAY_BUFFER, poseNorm);
        if (poseNormBytes === normArr.byteLength) gl.bufferSubData(gl.ARRAY_BUFFER, 0, normArr);
        else { gl.bufferData(gl.ARRAY_BUFFER, normArr, gl.DYNAMIC_DRAW); poseNormBytes = normArr.byteLength; }
      }
      const edgeArr = state.pose.edges;
      if (edgeArr) {
        poseEdge ||= gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, poseEdge);
        if (poseEdgeBytes === edgeArr.byteLength) gl.bufferSubData(gl.ARRAY_BUFFER, 0, edgeArr);
        else { gl.bufferData(gl.ARRAY_BUFFER, edgeArr, gl.DYNAMIC_DRAW); poseEdgeBytes = edgeArr.byteLength; }
      }
    };

    const partTexture = gl.createTexture();
    let partScratch: Uint8Array | null = null;
    let partUploaded: Uint8Array | null = null;
    let partUploadedW = 0;
    const maxPartWidth = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, partTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const shadowTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.activeTexture(gl.TEXTURE0);
    let lastShadowScene = null, lastShadowKey = '', shadowMeta = { uMin: 0, vMin: 0, uSpan: 1, vSpan: 1 };

    const offsetTexture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, offsetTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl2 ? gl.RGBA32F : gl.RGBA, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(4));
    gl.activeTexture(gl.TEXTURE0);
    let lastOffsetVer = -1;
    let offsetShape = [1, 1];
    let offsetScratch: Float32Array | null = null;
    const clipData = new Float32Array(12);
    const syncOffsets = (buf, state) => {
      if (!caps.explode || !state.explodeOffsets) return false;
      const ver = state.explodeVersion || 0;
      if (ver !== lastOffsetVer) {
        lastOffsetVer = ver;
        const count = Math.max(1, buf.groupCount);
        const w = Math.min(count, maxPartWidth);
        const h = Math.ceil(count / w);
        const len = w * h * 4;
        if (!offsetScratch || offsetScratch.length !== len) offsetScratch = new Float32Array(len);
        else offsetScratch.fill(0);
        const data = offsetScratch;
        const src = state.explodeOffsets;
        for (let g = 0; g < count && g * 3 + 2 < src.length; g++) {
          data[g * 4] = src[g * 3]; data[g * 4 + 1] = src[g * 3 + 1]; data[g * 4 + 2] = src[g * 3 + 2];
        }
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, offsetTexture);
        if (offsetShape[0] === w && offsetShape[1] === h) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, data);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl2 ? gl.RGBA32F : gl.RGBA, w, h, 0, gl.RGBA, gl.FLOAT, data);
          offsetShape = [w, h];
        }
        gl.activeTexture(gl.TEXTURE0);
      }
      return true;
    };
    const setOffsetUniforms = (prog, on) => {
      gl.uniform1i(uLoc(prog, 'uOffsets'), 1);
      gl.uniform2f(uLoc(prog, 'uOffsetShape'), offsetShape[0], offsetShape[1]);
      gl.uniform1f(uLoc(prog, 'uExplodeOn'), on ? 1 : 0);
    };

    function render(scene, state, cssW, cssH, dpr, light, tile = null) {
      const pw = Math.max(1, Math.round(cssW * dpr));
      const ph = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      gl.viewport(0, 0, pw, ph);

      const cam = computeCamera(scene, state, cssW, cssH, tile);
      const restBuf = uploadScene(scene);
      syncDynamicBuffers(restBuf, state);
      syncPose(state);
      const activePos = state.pose ? posePos : restBuf.pos;
      const activeNorm = state.pose && state.pose.normals ? poseNorm : restBuf.norm;
      const explodeOn = syncOffsets(restBuf, state);
      const clip = caps.section ? sectionPlane(scene, state) : null;
      const clips = clip ? [clip, ...(clip.also || [])] : [];
      clipData.fill(0);
      for (let i = 0; i < clips.length && i < 3; i++) {
        const c = clips[i];
        clipData[i * 4] = c.n[0]; clipData[i * 4 + 1] = c.n[1]; clipData[i * 4 + 2] = c.n[2]; clipData[i * 4 + 3] = c.d;
      }
      const setClips = (prog) => {
        gl.uniform4fv(uLoc(prog, 'uClips'), clipData);
        gl.uniform1f(uLoc(prog, 'uClipCount'), clips.length);
        gl.uniform4f(uLoc(prog, 'uParallel'), cam.forward[0] * cam.dist, cam.forward[1] * cam.dist, cam.forward[2] * cam.dist, cam.isOrtho ? 1 : 0);
      };
      const requestedMode = Math.max(0, RENDER_MODES.indexOf(state.renderMode));
      const wantLookdev = requestedMode === 6 || requestedMode === 7
        || Boolean(state.bedLines?.length)
        || Boolean(requestedMode === 3 && scene.wireEdges && !state.pose)
        || Boolean(state.look?.wire && !state.pose)
        || Boolean(scene.cloud)
        || Boolean(state.ghost?.length)
        || Boolean(state.healthLines?.length);
      const activeSurface = wantLookdev ? getSurface() : null;
      const modeIdx = requestedMode > 5 && requestedMode < 8 && !activeSurface ? 0 : requestedMode;
      const authoredSurface = modeIdx === 6 || modeIdx === 7;
      const isCartoon = modeIdx === 5;
      const isHairline = modeIdx === 4 || isCartoon || modeIdx === 8;
      if (isHairline) ensureHairProgs();
      const lightVal = isHairline ? 2 : (light ? 1 : 0);
      const fullMinDim = tile ? Math.min(tile.fullW, tile.fullH) : Math.min(pw, ph);
      const resScale = Math.max(1, fullMinDim / 1000);
      const requestedLineW = Number.isFinite(state.hairlineWidth) && state.hairlineWidth > 0 ? state.hairlineWidth : null;
      const effectiveLinePx = isHairline
        ? (requestedLineW != null ? requestedLineW * resScale : (fullMinDim > 1100 ? resScale : 1))
        : 1;
      const dilateInk = Boolean(isHairline && effectiveLinePx > 1.08 && inkEdtXProg && inkEdtYProg);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, offsetTexture);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, partTexture);

      const partsLen = scene.parts.length;
      const partWidth = Math.min(partsLen, maxPartWidth);
      const partHeight = Math.ceil(partsLen / partWidth);
      const partLen = partWidth * partHeight * 4;
      if (partScratch?.length !== partLen) partScratch = new Uint8Array(partLen);
      const partData = partScratch;
      let partRgb: Uint8Array = scene._partRgb;
      if (!partRgb || partRgb.length !== partsLen * 3) {
        partRgb = scene._partRgb = new Uint8Array(partsLen * 3);
        for (let i = 0; i < partsLen; i++) {
          const [r, g, b] = hexToRgb01(scene.parts[i].color);
          partRgb[i * 3] = Math.round(r * 255);
          partRgb[i * 3 + 1] = Math.round(g * 255);
          partRgb[i * 3 + 2] = Math.round(b * 255);
        }
      }
      const hiddenParts = state.hiddenParts;
      const selectedParts = state.selectedParts;
      const hasHiddenSet = Boolean(hiddenParts && hiddenParts.size > 0);
      const hasSelSet = Boolean(selectedParts && selectedParts.size > 0);
      for (let i = 0; i < partsLen; i++) {
        const o = i * 4, r3 = i * 3;
        partData[o] = partRgb[r3]; partData[o + 1] = partRgb[r3 + 1]; partData[o + 2] = partRgb[r3 + 2];
        partData[o + 3] = hasHiddenSet && hiddenParts.has(i) ? 128 : (hasSelSet && selectedParts.has(i) ? 255 : 0);
      }
      // Orbiting changes no part state: upload only when colours/hide/select differ from the texture.
      if (partUploaded?.length !== partLen || partUploadedW !== partWidth) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, partWidth, partHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, partData);
        partUploaded = partData.slice();
        partUploadedW = partWidth;
      } else if (!bytesEqual(partUploaded, partData)) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, partWidth, partHeight, gl.RGBA, gl.UNSIGNED_BYTE, partData);
        partUploaded.set(partData);
      }

      const bind = (prog, name, b, size) => {
        const loc = aLoc(prog, name);
        if (loc < 0) return -1;
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        return loc;
      };
      const withVao = (key: string, setup: () => number[], drawFn: () => void) => {
        if (gl2) {
          let vao = vaos.get(key);
          if (!vao) {
            vao = gl2.createVertexArray();
            vaos.set(key, vao);
            gl2.bindVertexArray(vao);
            setup();
          } else {
            gl2.bindVertexArray(vao);
          }
          drawFn();
          gl2.bindVertexArray(null);
        } else {
          const locs = setup();
          drawFn();
          for (const loc of locs) if (loc >= 0) gl.disableVertexAttribArray(loc);
        }
      };

      const R = Math.max(1e-4, state.frame?.radius || scene.bounds.radius);
      const runHairline = isHairline && hairGbufProg && hairEdgeProg && restBuf.triVertCount > 0;
      if (runHairline) {
        ensureHairTarget(pw, ph);
        gl.bindFramebuffer(gl.FRAMEBUFFER, hairFbo);
        gl.viewport(0, 0, pw, ph);
        gl.clearColor(0.5, 0.5, 0, 0);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.disable(gl.STENCIL_TEST);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(hairGbufProg);
        gl.uniformMatrix4fv(uLoc(hairGbufProg, 'uVP'), false, cam.vp);
        gl.uniform3f(uLoc(hairGbufProg, 'uCamRight'), cam.right[0], cam.right[1], cam.right[2]);
        gl.uniform3f(uLoc(hairGbufProg, 'uCamUp'), cam.up[0], cam.up[1], cam.up[2]);
        gl.uniform3f(uLoc(hairGbufProg, 'uCamFwd'), cam.forward[0], cam.forward[1], cam.forward[2]);
        gl.uniform3f(uLoc(hairGbufProg, 'uCamTarget'), cam.target[0], cam.target[1], cam.target[2]);
        gl.uniform1f(uLoc(hairGbufProg, 'uRadius'), R);
        gl.uniform1f(uLoc(hairGbufProg, 'uCapByGroup'), explodeGroups(scene).byShell ? 1 : 0);
        gl.uniform1f(uLoc(hairGbufProg, 'uSectionOn'), clip ? 1 : 0);
        setClips(hairGbufProg);
        gl.uniform3f(uLoc(hairGbufProg, 'uEye'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform1i(uLoc(hairGbufProg, 'uParts'), 0);
        gl.uniform2f(uLoc(hairGbufProg, 'uPartShape'), partWidth, partHeight);
        setOffsetUniforms(hairGbufProg, explodeOn);
        withVao(state.pose ? 'hair:1' : 'hair:0', () => [
          bind(hairGbufProg, 'aPos', activePos, 3),
          bind(hairGbufProg, 'aNorm', activeNorm, 3),
          bind(hairGbufProg, 'aPart', restBuf.part, 1),
          bind(hairGbufProg, 'aGroup', restBuf.group, 1),
        ], () => {
          if (clip) {
            gl.enable(gl.CULL_FACE);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.cullFace(gl.BACK);
            gl.polygonOffset(1.0, 1.0);
            gl.drawArrays(gl.TRIANGLES, 0, restBuf.triVertCount);
            gl.cullFace(gl.FRONT);
            gl.polygonOffset(2.0, 6.0);
            gl.drawArrays(gl.TRIANGLES, 0, restBuf.triVertCount);
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.disable(gl.CULL_FACE);
          } else {
            gl.drawArrays(gl.TRIANGLES, 0, restBuf.triVertCount);
          }
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, pw, ph);
      }

      gl.clearStencil(0);
      gl.stencilMask(0xff);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

      // Pass 1: Studio cyclorama / Hairline paper backdrop
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(bgProg);
      gl.uniform1f(uLoc(bgProg, 'uLight'), lightVal);
      withVao('bg', () => [bind(bgProg, 'aPos', bgBuf, 2)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));

      // Pass 2: Studio floor grid + soft contact shadows
      const upAxis = normUpAxis(state.upAxis);
      const { u, v, w } = upFrame(upAxis);
      const upGroundMin = scene.bounds.min[w];
      const upGroundSpan = Math.max(1e-4, scene.bounds.size[w] * 0.34);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      if (!isHairline) {
        if (uploadedFloorAxis !== upAxis) {
          uploadedFloorAxis = upAxis;
          gl.bindBuffer(gl.ARRAY_BUFFER, floorBuf);
          gl.bufferData(gl.ARRAY_BUFFER, buildFloorQuad(scene, upAxis), gl.STATIC_DRAW);
        }
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(floorProg);
        gl.uniformMatrix4fv(uLoc(floorProg, 'uVP'), false, cam.vp);
        gl.uniform2f(uLoc(floorProg, 'uCenter'), scene.bounds.center[u], scene.bounds.center[v]);
        const rawStep = R / 4.2;
        const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, rawStep))));
        const step = (rawStep / pow10 >= 5 ? 5 : rawStep / pow10 >= 2 ? 2 : 1) * pow10;
        gl.uniform1f(uLoc(floorProg, 'uRadius'), R);
        gl.uniform1f(uLoc(floorProg, 'uStep'), step);
        gl.uniform1f(uLoc(floorProg, 'uLight'), lightVal);
        gl.uniform1f(uLoc(floorProg, 'uUpAxis'), w);
        const sKey = shadowCacheKey(upAxis, state.hiddenParts, explodeOn, state.explodeShadowVersion ?? state.explodeVersion ?? 0);
        // An animated pose has no reusable key: bake it for every still and film frame, a few times a second while it plays.
        const poseDue = Boolean(state.pose && shadowPose !== state.pose && (!state.motion?.playing || (scene.triParts.length < 300000 && performance.now() - poseShadowAt > 90)));
        if (state.pose ? poseDue || scene !== lastShadowScene : shadowPose || scene !== lastShadowScene || sKey !== lastShadowKey) {
          lastShadowScene = scene;
          lastShadowKey = sKey;
          shadowPose = state.pose || null; poseShadowAt = performance.now();
          const spread = explodeOn ? state.explodeOffsets : null;
          const baked = state.pose ? bakePoseShadow(scene, state.pose, upAxis, state.hiddenParts, spread) : bakeFloorShadow(scene, upAxis, state.hiddenParts, spread, sKey);
          shadowMeta = baked;
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, baked.size, baked.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, baked.data);
          gl.activeTexture(gl.TEXTURE0);
        } else {
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
          gl.activeTexture(gl.TEXTURE0);
        }
        gl.uniform1i(uLoc(floorProg, 'uShadowTex'), 2);
        gl.uniform4f(uLoc(floorProg, 'uShadowBounds'), shadowMeta.uMin, shadowMeta.vMin, shadowMeta.uSpan, shadowMeta.vSpan);
        withVao('floor', () => [bind(floorProg, 'aPos', floorBuf, 3)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));
      }

      const frame = activeSurface ? {
        cam, state, width: pw, height: ph, dpr, light: Boolean(light), upInfo: [w, upGroundMin, upGroundSpan], partShape: [partWidth, partHeight], offsetShape, explodeOn, clips,
        buffers: { pos: activePos, norm: activeNorm, ao: restBuf.ao, part: restBuf.part, group: restBuf.group, paint: hasPaintBuf ? paintBuf : null, count: restBuf.triVertCount },
      } : null;
      if (activeSurface && state.bedLines?.length && !isHairline) activeSurface.drawLines('bed', state.bedLines, light ? [0.12, 0.32, 0.62, 0.6] : [0.45, 0.68, 1, 0.55], { ...frame, clips: [] });
      if (activeSurface && authoredSurface && restBuf.triVertCount > 0) activeSurface.drawMesh(scene, frame);

      // Pass 3: Physically shaded / Hairline hidden-line-removed 3D mesh
      if (restBuf.triVertCount > 0 && modeIdx !== 3 && !authoredSurface) {
        const isXray = modeIdx === 2;
        gl.depthMask(!isXray);
        if (isXray) gl.enable(gl.BLEND);
        else gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1.0, 1.0);
        const prog = clip ? (getMeshSectionProg() || meshProg) : meshProg;
        const isSecProg = prog === meshSectionProg && meshSectionProg !== null;
        gl.useProgram(prog);
        gl.uniformMatrix4fv(uLoc(prog, 'uVP'), false, cam.vp);
        gl.uniform3f(uLoc(prog, 'uEye'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform1f(uLoc(prog, 'uLight'), lightVal);
        gl.uniform1f(uLoc(prog, 'uMode'), modeIdx);
        gl.uniform1f(uLoc(prog, 'uHasSelection'), state.selectedParts.size > 0 ? 1 : 0);
        gl.uniform3f(uLoc(prog, 'uUpInfo'), w, upGroundMin, upGroundSpan);
        gl.uniform2f(uLoc(prog, 'uPartShape'), partWidth, partHeight);
        setOffsetUniforms(prog, explodeOn);
        if (clip && isSecProg) {
          const step = Math.max(1e-6, cam.worldPerPx * HATCH_PX);
          gl.uniform1f(uLoc(prog, 'uCapByGroup'), explodeGroups(scene).byShell ? 1 : 0);
          setClips(prog);
          gl.uniform1f(uLoc(prog, 'uHatchStep'), step);
        }
        const vaoKey = (isSecProg ? 'meshSec:' : 'mesh:') + (state.pose ? '1' : '0');
        withVao(vaoKey, () => {
          const locs = [
            bind(prog, 'aPos', activePos, 3),
            bind(prog, 'aNorm', activeNorm, 3),
            bind(prog, 'aAo', restBuf.ao, 1),
            bind(prog, 'aPart', restBuf.part, 1),
            bind(prog, 'aGroup', restBuf.group, 1),
          ];
          const pLoc = aLoc(prog, 'aPaint');
          if (pLoc >= 0) {
            if (hasPaintBuf) {
              gl.bindBuffer(gl.ARRAY_BUFFER, paintBuf);
              gl.enableVertexAttribArray(pLoc);
              gl.vertexAttribPointer(pLoc, 4, gl.FLOAT, false, 0, 0);
              locs.push(pLoc);
            } else {
              gl.disableVertexAttribArray(pLoc);
              gl.vertexAttrib4f(pLoc, 0, 0, 0, 0);
            }
          }
          return locs;
        }, () => {
          if (!hasPaintBuf) {
            const pLoc = aLoc(prog, 'aPaint');
            if (pLoc >= 0) gl.vertexAttrib4f(pLoc, 0, 0, 0, 0);
          }
          if (clip && !isXray) {
            // Fronts, then backs (= caps) slightly behind them; stencil 1 marks pixels where a cap won.
            gl.enable(gl.STENCIL_TEST);
            gl.enable(gl.CULL_FACE);
            gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
            gl.cullFace(gl.BACK);
            gl.stencilFunc(gl.ALWAYS, 0, 0xff);
            gl.drawArrays(gl.TRIANGLES, 0, restBuf.triVertCount);
            gl.cullFace(gl.FRONT);
            gl.stencilFunc(gl.ALWAYS, 1, 0xff);
            gl.polygonOffset(2.0, 6.0);
            gl.drawArrays(gl.TRIANGLES, 0, restBuf.triVertCount);
            gl.disable(gl.CULL_FACE);
            gl.disable(gl.STENCIL_TEST);
          } else {
            gl.drawArrays(gl.TRIANGLES, 0, restBuf.triVertCount);
          }
        });
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
      // Edges and decals never draw over a section cap.
      const maskCaps = (on) => {
        if (!on) { gl.disable(gl.STENCIL_TEST); return; }
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      };

      // Pass 3b: 3D Surface Brush painted decals (PBR-lit, depth-tested, corner-wrapping)
      const activeDecalProg = decalVertCount > 0 && modeIdx !== 3 ? getDecalProg() : null;
      if (activeDecalProg) {
        gl.depthMask(false);
        gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-2.0, -2.5);
        gl.useProgram(activeDecalProg);
        gl.uniformMatrix4fv(uLoc(activeDecalProg, 'uVP'), false, cam.vp);
        gl.uniform3f(uLoc(activeDecalProg, 'uEye'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform1f(uLoc(activeDecalProg, 'uLight'), lightVal);
        gl.uniform1f(uLoc(activeDecalProg, 'uSectionOn'), clip ? 1 : 0);
        gl.uniform3f(uLoc(activeDecalProg, 'uUpInfo'), w, upGroundMin, upGroundSpan);
        maskCaps(!!clip);
        setClips(activeDecalProg);
        setOffsetUniforms(activeDecalProg, explodeOn);
        const dLocs = [
          bind(activeDecalProg, 'aPos', decalPosBuf, 3),
          bind(activeDecalProg, 'aNorm', decalNormBuf, 3),
          bind(activeDecalProg, 'aAo', decalAoBuf, 1),
          bind(activeDecalProg, 'aCol', decalColBuf, 3),
          bind(activeDecalProg, 'aGroup', decalGroupBuf, 1),
        ];
        gl.drawArrays(gl.TRIANGLES, 0, decalVertCount);
        maskCaps(false);
        for (const loc of dLocs) if (loc >= 0) gl.disableVertexAttribArray(loc);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }

      // When hairline stroke thickening is active, snapshot the shaded base mesh and render
      // Passes 3c + 4 onto a clean white color buffer while preserving depth + stencil buffers.
      if (dilateInk) {
        ensureInkTargets(pw, ph);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, inkBaseTex);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, pw, ph);
        gl.activeTexture(gl.TEXTURE0);
        gl.clearColor(1, 1, 1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }

      // Pass 3c: Hairline screen-space silhouette, depth & crease ink pass
      if (runHairline) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, hairTex);
        gl.useProgram(hairEdgeProg);
        gl.uniform1i(uLoc(hairEdgeProg, 'uHairTex'), 2);
        const stepPx = Math.max(1, dpr * 0.65);
        gl.uniform2f(uLoc(hairEdgeProg, 'uTexel'), stepPx / pw, stepPx / ph);
        withVao('hairEdge', () => [bind(hairEdgeProg, 'aPos', bgBuf, 2)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));
        gl.activeTexture(gl.TEXTURE0);
        gl.enable(gl.DEPTH_TEST);
      }

      // Topology wires (authored quads where the file has them), then point clouds, splats, and revision ghosts.
      const authoredWire = Boolean(activeSurface && modeIdx === 3 && scene.wireEdges && !state.pose);
      if (activeSurface) {
        if ((authoredWire || state.look?.wire) && !state.pose && restBuf.triVertCount > 0) {
          activeSurface.drawLines('wire', activeSurface.wireEdges(scene), light || isHairline ? [0.05, 0.08, 0.14, authoredWire ? 0.8 : 0.42] : [0.82, 0.90, 1, authoredWire ? 0.72 : 0.34], frame);
        }
        if (scene.cloud) activeSurface.drawCloud(scene.cloud, frame);
        if (state.ghost?.length) activeSurface.drawGhost(state.ghost, frame, state.ghostTint);
        if (state.healthLines?.length) activeSurface.drawLines('health', state.healthLines, [1, 0.23, 0.2, 1], frame, { xray: true });
      }

      if (scene.toolpath) getToolpath()?.draw(scene, state, { cam, light: Boolean(light), dpr, width: pw, height: ph, fullHeight: tile ? tile.fullH : ph });

      // Pass 4: Crisp crease-only feature edges
      if (restBuf.edgeVertCount > 0 && !authoredSurface && !authoredWire && (!state.pose || state.pose.edges)) {
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(edgeProg);
        gl.uniformMatrix4fv(uLoc(edgeProg, 'uVP'), false, cam.vp);
        gl.uniform1f(uLoc(edgeProg, 'uLight'), lightVal);
        gl.uniform1f(uLoc(edgeProg, 'uMode'), modeIdx);
        gl.uniform1f(uLoc(edgeProg, 'uHasSelection'), state.selectedParts.size > 0 ? 1 : 0);
        gl.uniform2f(uLoc(edgeProg, 'uPartShape'), partWidth, partHeight);
        gl.uniform1f(uLoc(edgeProg, 'uSectionOn'), clip ? 1 : 0);
        setClips(edgeProg);
        gl.uniform1f(uLoc(edgeProg, 'uEdgeBias'), 0);
        maskCaps(!!clip);
        setOffsetUniforms(edgeProg, explodeOn);
        withVao(state.pose ? 'edge:1' : 'edge', () => [
          bind(edgeProg, 'aPos', state.pose ? poseEdge : restBuf.edgePos, 3),
          bind(edgeProg, 'aPart', restBuf.edgePart, 1),
          bind(edgeProg, 'aGroup', restBuf.edgeGroup, 1),
        ], () => gl.drawArrays(gl.LINES, 0, restBuf.edgeVertCount));
        maskCaps(false);
      }

      const runEdtComposite = (radius) => {
        const clampedR = Math.min(19.0, Math.max(0.35, radius));
        const maxR = Math.min(20, Math.ceil(clampedR + 1));
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.STENCIL_TEST);
        gl.disable(gl.BLEND);
        gl.depthMask(false);

        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, inkRawTex);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, pw, ph);

        // Horizontal EDT pass -> inkTmpFbo
        gl.bindFramebuffer(gl.FRAMEBUFFER, inkTmpFbo);
        gl.viewport(0, 0, pw, ph);
        gl.useProgram(inkEdtXProg);
        gl.uniform1i(uLoc(inkEdtXProg, 'uInkTex'), 3);
        gl.uniform2f(uLoc(inkEdtXProg, 'uTexel'), 1 / pw, 1 / ph);
        gl.uniform1f(uLoc(inkEdtXProg, 'uMaxR'), maxR);
        withVao('edtX', () => [bind(inkEdtXProg, 'aPos', bgBuf, 2)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));

        // Vertical EDT + composite over inkBaseTex -> default framebuffer
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, pw, ph);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, inkBaseTex);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, inkTmpTex);
        gl.useProgram(inkEdtYProg);
        gl.uniform1i(uLoc(inkEdtYProg, 'uBaseTex'), 2);
        gl.uniform1i(uLoc(inkEdtYProg, 'uEdtXTex'), 3);
        gl.uniform2f(uLoc(inkEdtYProg, 'uTexel'), 1 / pw, 1 / ph);
        gl.uniform1f(uLoc(inkEdtYProg, 'uMaxR'), maxR);
        gl.uniform1f(uLoc(inkEdtYProg, 'uRadius'), clampedR);
        withVao('edtY', () => [bind(inkEdtYProg, 'aPos', bgBuf, 2)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));
      };

      // Pass 4b: Exact 2-pass Euclidean circular ink dilation for print-weight hairline lines
      if (dilateInk) {
        runEdtComposite((effectiveLinePx - 0.5) * 0.55);
      }

      // Pass 4c: Cartoon mode bold outermost contour around all visible objects against the background
      if (isCartoon && runHairline && silhouetteProg && inkEdtXProg && inkEdtYProg) {
        ensureInkTargets(pw, ph);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.STENCIL_TEST);
        gl.disable(gl.BLEND);
        gl.depthMask(false);

        // Snapshot current hairline result as base, then extract outermost silhouette onto clean white
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, inkBaseTex);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, pw, ph);
        gl.clearColor(1, 1, 1, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, hairTex);
        gl.useProgram(silhouetteProg);
        gl.uniform1i(uLoc(silhouetteProg, 'uHairTex'), 2);
        gl.uniform2f(uLoc(silhouetteProg, 'uTexel'), 1 / pw, 1 / ph);
        withVao('sil', () => [bind(silhouetteProg, 'aPos', bgBuf, 2)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));

        const outerLinePx = Math.max(effectiveLinePx * 3.6, 3.8 * resScale);
        runEdtComposite((outerLinePx - 0.5) * 0.55);
      }

      // Pass 4d: FXAA 3.11 directional edge-span anti-aliasing for stairstep-free hairline & cartoon lines
      if (isHairline && fxaaProg) {
        ensureInkTargets(pw, ph);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.STENCIL_TEST);
        gl.disable(gl.BLEND);
        gl.depthMask(false);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, inkAaTex);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, pw, ph);
        gl.useProgram(fxaaProg);
        gl.uniform1i(uLoc(fxaaProg, 'uSrcTex'), 3);
        gl.uniform2f(uLoc(fxaaProg, 'uTexel'), 1 / pw, 1 / ph);
        withVao('fxaa', () => [bind(fxaaProg, 'aPos', bgBuf, 2)], () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      return cam;
    }

    function dispose() {
      clearVaos();
      surface?.dispose(); toolpath?.dispose();
      for (const b of [posePos, poseNorm]) if (b) gl.deleteBuffer(b);
      if (meshBuffers) {
        for (const b of Object.values(meshBuffers)) if (b instanceof WebGLBuffer) gl.deleteBuffer(b);
      }
      for (const b of [bgBuf, floorBuf, paintBuf, decalPosBuf, decalNormBuf, decalAoBuf, decalColBuf, decalGroupBuf]) gl.deleteBuffer(b);
      for (const p of [bgProg, floorProg, meshProg, meshSectionProg, decalProg, edgeProg, hairGbufProg, hairEdgeProg, inkEdtXProg, inkEdtYProg, silhouetteProg, fxaaProg]) if (p) gl.deleteProgram(p);
      gl.deleteTexture(partTexture);
      gl.deleteTexture(offsetTexture);
      gl.deleteTexture(shadowTexture);
      gl.deleteTexture(hairTex);
      gl.deleteRenderbuffer(hairDepth);
      gl.deleteFramebuffer(hairFbo);
      gl.deleteTexture(inkBaseTex);
      gl.deleteTexture(inkRawTex);
      gl.deleteTexture(inkTmpTex);
      gl.deleteTexture(inkAaTex);
      gl.deleteFramebuffer(inkTmpFbo);
    }

    return { render, dispose, backend, caps, isWebGPU: false };
  }

  // ---------- 2D Overlay (3D Measurements, Hover Features, Surface Brush Ring, Gizmo & Dimensions) ----------
  function drawArrowHead(ctx, from, to, size = 7) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return;
    const ux = dx / len, uy = dy / len;
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - ux * size - uy * size * 0.42, to.y - uy * size + ux * size * 0.42);
    ctx.lineTo(to.x - ux * size + uy * size * 0.42, to.y - uy * size - ux * size * 0.42);
    ctx.closePath();
    ctx.fill();
  }

  function drawCircleRing3D(ctx, center, normal, radius, cam, cssW, cssH, stroke, dash = []) {
    const b = orthoBasis(normal);
    const segs = 40;
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.8;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= segs; i++) {
      const ang = (Math.PI * 2 * i) / segs;
      const p = add3(center, add3(scale3(b.x, Math.cos(ang) * radius), scale3(b.y, Math.sin(ang) * radius)));
      const s = projectToScreen(p, cam, cssW, cssH);
      if (!s) continue;
      if (!started) { ctx.moveTo(s.x, s.y); started = true; }
      else ctx.lineTo(s.x, s.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawCalloutPill(ctx, x, y, text, light, accent = false) {
    ctx.save();
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(text).width;
    const bw = tw + 14, bh = 20;
    const rx = x - bw / 2, ry = y - bh / 2;
    ctx.fillStyle = accent
      ? 'rgba(14, 116, 144, 0.90)'
      : light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(22, 26, 36, 0.88)';
    ctx.strokeStyle = accent ? 'rgba(125, 211, 252, 0.85)' : (light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.34)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(rx, ry, bw, bh, 6); else ctx.rect(rx, ry, bw, bh);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = accent ? '#ffffff' : (light ? '#0f172a' : '#f8fafc');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function unitScale(sceneUnit, displayUnit) {
    const toMm = { mm: 1, cm: 10, dm: 100, m: 1000, in: 25.4, ft: 304.8, mil: 0.0254, 'µm': 0.001 };
    const from = toMm[sceneUnit] || 1;
    const to = toMm[displayUnit] || 1;
    return from / to;
  }

  function formatMeasureValue(m, sceneUnit, displayUnit) {
    const k = unitScale(sceneUnit, displayUnit);
    if (m.kind === 'diameter') return `Ø ${formatNum(m.value * k, 3)} ${displayUnit}`;
    if (m.kind === 'angle') return `${m.angle.toFixed(1)}° · ${formatNum(m.value * k, 2)} ${displayUnit}`;
    return `${formatNum(m.value * k, 3)} ${displayUnit}`;
  }

  /** The camera path seen from outside: its line, its keys, and where the camera is now. */
  function drawCameraPath(ctx, path, project, light) {
    ctx.save();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const [color, width] of [[light ? 'rgba(255,255,255,0.9)' : 'rgba(10,14,22,0.7)', 5], ['#ff6a38', 2.2]] as [string, number][]) {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
      let pen = false;
      for (const p of path.line) { const s = project(p); if (!s) { pen = false; continue; } if (pen) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); pen = true; }
      ctx.stroke();
    }
    const dot = (p, r, fill) => { const s = project(p); if (!s) return; ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); };
    for (const p of path.keys) dot(p, 3.6, '#ff6a38');
    if (path.now) {
      const a = project(path.now.eye), b = project(path.now.eye.map((v, i) => v + (path.now.target[i] - v) * 0.22));
      if (a && b) { ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      dot(path.now.eye, 5, '#38bdf8');
    }
    ctx.restore();
  }

  function draw3DOverlay(overlay, scene, state, cam, cssW, cssH, dpr, { light = false, hoverAxis = '', hoverHit = null, hoverFeature = null, readout = null } = {}) {
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));
    if (overlay.width !== pw || overlay.height !== ph) { overlay.width = pw; overlay.height = ph; }
    const ctx = overlay.getContext('2d');
    if (!ctx) return [];
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);
    const motion = state.motion?.frame ? state.motion : null, loadShown = Boolean(motion && motion.frame.load !== null);
    const floorH = cssH - (motion?.inset || 0); // what sits along the bottom moves up while the timeline is open

    // Highlight area boxes
    for (const box of state.regions) {
      const rx = Math.min(box.x0, box.x1) * cssW, ry = Math.min(box.y0, box.y1) * cssH;
      const rw = Math.abs(box.x1 - box.x0) * cssW, rh = Math.abs(box.y1 - box.y0) * cssH;
      if (rw < 4 || rh < 4) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 106, 56, 0.14)';
      ctx.strokeStyle = '#ff6a38';
      ctx.lineWidth = 1.75;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(rx, ry, rw, rh, 6); else ctx.rect(rx, ry, rw, rh);
      ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    // Section plane outline (only while its controls are open, like a CAD plane gizmo)
    const clip = state.panel === 'section' ? sectionPlane(scene, state) : null;
    if (clip) {
      const b = scene.bounds;
      for (const cut of [{ axis: state.section.axis, offset: state.section.offset }, ...(state.section.also || [])]) {
      const a = AXIS_INDEX[cut.axis], u = (a + 1) % 3, v = (a + 2) % 3;
      const pad = Math.max(b.size[u], b.size[v]) * 0.06;
      const corner = (su, sv) => {
        const p = [0, 0, 0];
        p[a] = cut.offset;
        p[u] = su < 0 ? b.min[u] - pad : b.max[u] + pad;
        p[v] = sv < 0 ? b.min[v] - pad : b.max[v] + pad;
        return projectToScreen(p, cam, cssW, cssH);
      };
      const quad = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      if (quad.every(Boolean)) {
        const tint = AXIS_COLORS['xyz'[a]];
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(quad[0].x, quad[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
        ctx.closePath();
        ctx.globalAlpha = 0.035;
        ctx.fillStyle = tint;
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = tint;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.restore();
      }
      }
    }

    // Floating starts found by the overhang check
    for (const spot of state.spots || []) {
      const at = projectToScreen(spot, cam, cssW, cssH);
      if (!at) continue;
      ctx.save();
      ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath(); ctx.arc(at.x, at.y, 6, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1.75; ctx.strokeStyle = '#ef4444'; ctx.stroke();
      ctx.restore();
    }

    // Centre of gravity, while the mass panel is open
    if (state.panel === 'inspect' && state.massCenter && state.profile === 'engineering') {
      const at = projectToScreen(state.massCenter, cam, cssW, cssH);
      if (at) {
        ctx.save();
        ctx.beginPath(); ctx.arc(at.x, at.y, 7, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.fillStyle = '#111827';
        for (const start of [0, Math.PI]) { ctx.beginPath(); ctx.moveTo(at.x, at.y); ctx.arc(at.x, at.y, 7, start, start + Math.PI / 2); ctx.fill(); }
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#111827';
        ctx.beginPath(); ctx.arc(at.x, at.y, 7, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
    }

    const review = state.reviewPoint;
    if (review && !state.hiddenParts.has(review.partIndex)) {
      const at = projectToScreen(toDisplay(state, review.point, review.group), cam, cssW, cssH);
      if (at) {
        // Same shape as the 2D .preview-review-pin: white ring with dark hairlines, amber core.
        ctx.save();
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(24,18,6,0.5)';
        ctx.beginPath();
        ctx.arc(at.x, at.y, 8.25, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(at.x, at.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = '#ffb938';
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(24,18,6,0.45)';
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#fff';
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Active 3D measurements (Bambu Studio / Onshape callouts); points follow exploded groups.
    const displayUnit = state.measureUnit || scene.unit || 'mm';
    const lineInk = light ? '#0f172a' : '#f8fafc';
    for (const m of state.measurements || []) {
      const gA = m.featureA?.group ?? -1;
      const gB = m.featureB?.group ?? gA;
      if (m.kind === 'diameter' && m.center && m.normal && m.radius) {
        drawCircleRing3D(ctx, toDisplay(state, m.center, gA), m.normal, m.radius, cam, cssW, cssH, '#38bdf8');
      }
      const s0 = projectToScreen(toDisplay(state, m.p0, gA), cam, cssW, cssH);
      const s1 = projectToScreen(toDisplay(state, m.p1, m.kind === 'diameter' ? gA : gB), cam, cssW, cssH);
      if (s0 && s1) {
        ctx.save();
        ctx.strokeStyle = m.kind === 'diameter' ? '#38bdf8' : lineInk;
        ctx.fillStyle = m.kind === 'diameter' ? '#38bdf8' : lineInk;
        ctx.lineWidth = 1.6;
        ctx.shadowColor = light ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.75)';
        ctx.shadowBlur = 4;
        ctx.beginPath();
        ctx.moveTo(s0.x, s0.y);
        ctx.lineTo(s1.x, s1.y);
        ctx.stroke();
        drawArrowHead(ctx, s1, s0, 7.5);
        drawArrowHead(ctx, s0, s1, 7.5);
        ctx.restore();
        const label = formatMeasureValue(m, scene.unit || 'mm', displayUnit);
        drawCalloutPill(ctx, (s0.x + s1.x) / 2, (s0.y + s1.y) / 2 - 12, label, light, m.kind === 'diameter');
      }
    }

    // Pending first measure pick marker
    if (state.tool === 'measure' && state.measurePickA) {
      const gPick = state.measurePickA.group ?? -1;
      const pA = toDisplay(state, state.measurePickA.center || state.measurePickA.hitPoint || state.measurePickA.centroid || state.measurePickA.point, gPick);
      if (state.measurePickA.radius && state.measurePickA.center) {
        drawCircleRing3D(ctx, toDisplay(state, state.measurePickA.center, gPick), state.measurePickA.axisDir || state.measurePickA.normal, state.measurePickA.radius, cam, cssW, cssH, '#38bdf8', [4, 3]);
      }
      const sA = pA ? projectToScreen(pA, cam, cssW, cssH) : null;
      if (sA) {
        ctx.save();
        ctx.fillStyle = '#38bdf8';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sA.x, sA.y, 4.5, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }

    // Live Measure hover preview
    if (state.tool === 'measure' && hoverFeature) {
      const gHover = hoverFeature.group ?? -1;
      if ((hoverFeature.kind === 'circle' || hoverFeature.kind === 'cylinder') && hoverFeature.center && hoverFeature.radius) {
        const hc = toDisplay(state, hoverFeature.center, gHover);
        drawCircleRing3D(ctx, hc, hoverFeature.axisDir || hoverFeature.normal, hoverFeature.radius, cam, cssW, cssH, '#7dd3fc', [4, 3]);
        const sc = projectToScreen(hc, cam, cssW, cssH);
        if (sc) {
          const k = unitScale(scene.unit || 'mm', displayUnit);
          drawCalloutPill(ctx, sc.x, sc.y - 16, `Ø ${formatNum(hoverFeature.diameter * k, 2)} ${displayUnit}`, light, true);
        }
      } else if (hoverFeature.hitPoint) {
        const sh = projectToScreen(toDisplay(state, hoverFeature.hitPoint, gHover), cam, cssW, cssH);
        if (sh) {
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(sh.x, sh.y, 5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Hover readout: "Hole Ø 6.6 mm"
    if (readout?.text) {
      const f = readout.feature;
      if ((f.kind === 'circle' || f.kind === 'cylinder') && f.center && f.radius && readout.full) {
        drawCircleRing3D(ctx, toDisplay(state, f.center, f.group ?? -1), f.axisDir || f.normal, f.radius, cam, cssW, cssH, '#7dd3fc', [4, 3]);
      }
      drawCalloutPill(ctx, Math.max(80, Math.min(cssW - 80, readout.x)), Math.max(16, readout.y - 22), readout.text, light);
    }

    if (motion && window.cadMotion) {
      const project = (p) => projectToScreen(p, cam, cssW, cssH);
      if (motion.path) drawCameraPath(ctx, motion.path, project, light);
      window.cadMotion.drawOverlay(ctx, scene, { w: cssW, h: floorH, light, project, pose: state.pose?.positions || null, frame: motion.frame, analysis: state.analysis, ...motion.marks });
    }

    // Heatmap legend, on the canvas so captures carry it (the open panel shows its own)
    if (state.analysis && !loadShown && !['inspect', 'compare', 'design'].includes(state.panel)) {
      const rows = state.analysis.legend, x = 12, top = floorH - 92 - rows.length * 14;
      ctx.save();
      ctx.font = '600 10.5px system-ui, sans-serif'; ctx.textBaseline = 'middle';
      const wide = Math.max(...rows.map(([, label]) => ctx.measureText(label).width)) + 28;
      ctx.fillStyle = light ? 'rgba(255,255,255,0.78)' : 'rgba(16,19,28,0.66)';
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, top - 5, wide, rows.length * 14 + 8, 8); else ctx.rect(x, top - 5, wide, rows.length * 14 + 8); ctx.fill();
      rows.forEach(([color, label], i) => {
        const y = top + 6 + i * 14;
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x + 11, y, 4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = lineInk; ctx.fillText(label, x + 20, y + 0.5);
      });
      ctx.restore();
    }

    // Scale bar for scans (true at the orbit centre)
    if (state.profile === 'spatial' && window.cadAnalysis) {
      const length = window.cadAnalysis.niceLength(cam.worldPerPx * Math.min(140, cssW * 0.24)), px = length / cam.worldPerPx, x = 98, y = floorH - 20;
      ctx.save();
      ctx.strokeStyle = lineInk; ctx.fillStyle = lineInk; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x, y); ctx.lineTo(x + px, y); ctx.lineTo(x + px, y - 5); ctx.stroke();
      ctx.font = '600 10.5px system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`${Number(length.toPrecision(3)).toLocaleString('en-US')} ${scene.unit || 'mm'}`, x + px / 2, y - 8);
      ctx.restore();
    }

    // Live 3D surface-aligned brush/eraser cursor ring
    if ((state.tool === 'brush' || state.tool === 'eraser') && hoverHit) {
      const rWorld = scene.bounds.radius * (state.brushRatio || 0.025);
      const col = state.tool === 'eraser' ? '#f87171' : state.paintColor;
      drawCircleRing3D(ctx, toDisplay(state, hoverHit.point, hoverHit.group), hoverHit.normal, rWorld, cam, cssW, cssH, col);
    }

    // Integrated 3D ViewCube + XYZ triad (bottom-left)
    const upAxis = normUpAxis(state.upAxis);
    const cx = 48, cy = floorH - 48, s = 17, camD = 6.2;
    const projCube = (p) => {
      const px = dot3(p, cam.right);
      const py = dot3(p, cam.up);
      const pz = -dot3(p, cam.forward);
      const k = (s * camD) / (camD - pz);
      return { x: cx + px * k, y: cy - py * k, z: pz };
    };
    const projDisplay = (p) => projCube(displayToModel(p, upAxis));

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 37, 0, Math.PI * 2);
    ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.56)' : 'rgba(16, 19, 28, 0.52)';
    ctx.fill();
    ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const triadOrigin = [-1.18, -1.18, -1.18];
    const pOrig = projCube(triadOrigin);
    const triadLegs = [
      { label: 'X', tip: [0.35, -1.18, -1.18], c: '#ef5350' },
      { label: 'Y', tip: [-1.18, 0.35, -1.18], c: '#4ade80' },
      { label: 'Z', tip: [-1.18, -1.18, 0.35], c: '#4fa8ff' },
    ].map((leg) => {
      const pTip = projCube(leg.tip);
      return { ...leg, pTip, zMid: (pOrig.z + pTip.z) * 0.5 };
    });

    const drawTriadLeg = (leg, alpha) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = leg.c;
      ctx.lineWidth = 1.65;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pOrig.x, pOrig.y);
      ctx.lineTo(leg.pTip.x, leg.pTip.y);
      ctx.stroke();
      const dx = leg.pTip.x - pOrig.x, dy = leg.pTip.y - pOrig.y;
      const dLen = Math.hypot(dx, dy) || 1;
      const lx = leg.pTip.x + (dx / dLen) * 5.8;
      const ly = leg.pTip.y + (dy / dLen) * 5.8;
      ctx.fillStyle = leg.c;
      ctx.font = '700 8px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(leg.label, lx, ly);
      ctx.restore();
    };

    for (const leg of triadLegs) if (leg.zMid < 0) drawTriadLeg(leg, 0.52);

    const lightDir = norm3([0.38, -0.52, 0.76]);
    const visibleFaces = VIEWCUBE_FACES.map((f) => {
      const zFace = -dot3(displayToModel(f.n, upAxis), cam.forward);
      const quad = [
        projDisplay(add3(f.n, add3(scale3(f.u, -1), scale3(f.v, 1)))),
        projDisplay(add3(f.n, add3(scale3(f.u, 1), scale3(f.v, 1)))),
        projDisplay(add3(f.n, add3(scale3(f.u, 1), scale3(f.v, -1)))),
        projDisplay(add3(f.n, add3(scale3(f.u, -1), scale3(f.v, -1)))),
      ];
      return { f, zFace, quad };
    }).filter((item) => item.zFace > 0.03).sort((a, b) => a.zFace - b.zFace);

    const gizmoHits = { cx, cy, r: 38, faces: [], corners: [] };

    for (const { f, zFace, quad } of visibleFaces) {
      const hot = hoverAxis === f.id;
      const shade = 0.5 + 0.5 * dot3(f.n, lightDir);
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
      ctx.closePath();

      if (hot) {
        ctx.fillStyle = light ? 'rgba(255, 106, 56, 0.28)' : 'rgba(255, 106, 56, 0.34)';
      } else if (light) {
        const l = Math.round(220 + shade * 30);
        ctx.fillStyle = `rgba(${l}, ${Math.min(255, l + 3)}, ${Math.min(255, l + 8)}, 0.92)`;
      } else {
        const l = Math.round(34 + shade * 28);
        ctx.fillStyle = `rgba(${l}, ${l + 4}, ${l + 12}, 0.92)`;
      }
      ctx.fill();
      ctx.strokeStyle = hot
        ? '#ff6a38'
        : (light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(255, 255, 255, 0.18)');
      ctx.lineWidth = hot ? 1.45 : 0.9;
      ctx.lineJoin = 'round';
      ctx.stroke();

      if (zFace > 0.24) {
        const p0 = projDisplay(f.n);
        const pu = projDisplay(add3(f.n, f.u));
        const pv = projDisplay(add3(f.n, f.v));
        const ux = pu.x - p0.x, uy = pu.y - p0.y;
        const vx = p0.x - pv.x, vy = p0.y - pv.y;
        ctx.save();
        ctx.transform(ux / 18, uy / 18, vx / 18, vy / 18, p0.x, p0.y);
        ctx.fillStyle = hot
          ? (light ? '#c2410c' : '#fff7ed')
          : (light ? 'rgba(15, 23, 42, 0.78)' : 'rgba(226, 232, 240, 0.86)');
        ctx.font = '700 8.2px ui-sans-serif, system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(f.label, 0, 0.4);
        ctx.restore();
      }
      gizmoHits.faces.push({ id: f.id, yaw: f.yaw, pitch: f.pitch, quad });
    }

    for (const c of VIEWCUBE_CORNERS) {
      const pt = projDisplay(c.p);
      if (pt.z < 0.28) continue;
      const hot = hoverAxis === c.id;
      gizmoHits.corners.push({ id: c.id, yaw: c.yaw, pitch: c.pitch, x: pt.x, y: pt.y, r: 6.5 });
      if (hot) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.4, 0, Math.PI * 2);
        ctx.fillStyle = '#ff6a38';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }

    for (const leg of triadLegs) if (leg.zMid >= 0) drawTriadLeg(leg, 0.92);
    ctx.restore();

    // Leave room for the compact toolbar and avoid dimensioning the exaggerated solver mesh.
    if ((cssW <= 380 && ['design', 'inspect', 'motion'].includes(state.panel)) || loadShown) { ctx.restore(); return gizmoHits; }
    const displayBounds = state.frame?.bounds || scene.bounds;
    const dimText = scene.fea ? 'Deformation ×' + (Number.isFinite(scene.fea.meta.deformation_scale) ? scene.fea.meta.deformation_scale : '?') : `${formatBounds(displayBounds, false)} ${scene.unit || 'mm'}`;
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(dimText).width;
    const compact = Boolean(overlay.closest('.cad-viewport.is-compact'));
    const bw = tw + 14;
    let bh = 18;
    let bx = cssW - bw - 8;
    let by = floorH - 28;
    let drawDim = true;
    if (compact) {
      // Dimensions + profile pill share the top-right corner. In a chat card the actions pill is there, so --cad-corner moves them a row down.
      const stageEl = overlay.parentElement;
      const style = stageEl ? getComputedStyle(stageEl) : null;
      const cadTop = parseFloat(style?.getPropertyValue('--cad-top') || '') || 0;
      const corner = parseFloat(style?.getPropertyValue('--cad-corner') || '') || 0;
      const profileEl = stageEl?.querySelector('.cad-profile:not([hidden])');
      const profileW = profileEl ? (profileEl.querySelector('.cad-profile-pill')?.offsetWidth || 28) : 0;
      const rightEdge = profileW > 0 ? (cssW - 10 - profileW - 6) : (cssW - 10);
      bh = 28;
      bx = rightEdge - bw;
      by = 10 + cadTop + corner;
      const leftGroup = stageEl?.querySelector('.cad-hud-left');
      if (corner) drawDim = !stageEl?.querySelector('.cad-tool-drawer:not([hidden])');
      else if (leftGroup && stageEl) {
        const leftRight = leftGroup.getBoundingClientRect().right - stageEl.getBoundingClientRect().left;
        if (leftRight > 0 && bx < leftRight + 8) drawDim = false;
      }
    }
    if (drawDim) {
      ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.58)' : 'rgba(18, 21, 30, 0.56)';
      ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx + 0.5, by + 0.5, bw - 1, bh - 1, Math.min(14, (bh - 1) / 2));
      else ctx.rect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = light ? 'rgba(20, 28, 44, 0.76)' : 'rgba(226, 232, 240, 0.74)';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(dimText, bx + bw / 2, by + bh / 2 + 0.5);
    }

    ctx.restore();
    return gizmoHits;
  }

  // ---------- 2D Drafting Renderer (DXF / DWG) ----------
  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  const adapt2DColorCache = new Map();
  function adapt2DColor(hex, light) {
    if (!hex) return light ? '#1e293b' : '#dbeafe';
    const key = (light ? 'L|' : 'D|') + hex;
    const cached = adapt2DColorCache.get(key);
    if (cached !== undefined) return cached;
    const [r, g, b] = hexToRgb01(hex);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const cHex = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
    let out = hex;
    if (light) {
      if (lum > 0.56) {
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (sat < 0.14) {
          // Near-white / light gray -> crisp slate ink on light paper
          const v = Math.max(0.14, 0.85 - lum * 0.72);
          out = `#${cHex(v)}${cHex(v * 1.05)}${cHex(v * 1.15)}`;
        } else {
          // Bright saturated CAD hues (yellow, cyan, mint) -> darken cleanly while preserving hue
          const k = 0.44 / Math.max(lum, 0.01);
          out = `#${cHex(r * k)}${cHex(g * k)}${cHex(b * k)}`;
        }
      }
    } else if (lum < 0.15) {
      // Very dark / black strokes -> lift onto dark drafting canvas
      const lift = 0.34;
      out = `#${cHex(r + (1 - r) * lift)}${cHex(g + (1 - g) * lift)}${cHex(b + (1 - b) * lift)}`;
    }
    if (adapt2DColorCache.size > 4096) adapt2DColorCache.clear();
    adapt2DColorCache.set(key, out);
    return out;
  }

  function lineDashFor2D(lineType) {
    if (!lineType) return null;
    if (Array.isArray(lineType)) return lineType;
    if (lineType === 'dashed') return [6, 4];
    if (lineType === 'center') return [10, 3, 2, 3];
    if (lineType === 'dashdot') return [7, 3, 1.5, 3];
    if (lineType === 'dot') return [1.5, 3.5];
    if (lineType === 'phantom') return [10, 3, 2, 3, 2, 3];
    return null;
  }

  function niceGridStep(targetWorld) {
    const safe = Math.max(1e-6, targetWorld);
    const pow = Math.pow(10, Math.floor(Math.log10(safe)));
    const norm = safe / pow;
    if (norm <= 1.4) return { major: 1 * pow, minor: 0.2 * pow };
    if (norm <= 3.2) return { major: 2 * pow, minor: 0.5 * pow };
    if (norm <= 7) return { major: 5 * pow, minor: 1 * pow };
    return { major: 10 * pow, minor: 2 * pow };
  }

  function compute2DView(scene, state, cssW, cssH) {
    const { bounds } = scene;
    const spanX = Math.max(1e-4, bounds.size[0]);
    const spanY = Math.max(1e-4, bounds.size[1]);
    const isThumb = cssW <= 180 || cssH <= 140;
    const padX = isThumb ? 10 : 28;
    const padTop = isThumb ? 10 : 46;
    const padBottom = isThumb ? 10 : 30;
    const availW = Math.max(32, cssW - padX * 2);
    const availH = Math.max(32, cssH - padTop - padBottom);
    const baseScale = Math.min(availW / spanX, availH / spanY) * state.zoom;
    const cx = cssW / 2 + state.panX;
    const cy = padTop + availH / 2 + state.panY;
    const toScreen = (x, y) => [
      cx + (x - bounds.center[0]) * baseScale,
      cy - (y - bounds.center[1]) * baseScale,
    ];
    const toWorld = (sx, sy) => [
      bounds.center[0] + (sx - cx) / baseScale,
      bounds.center[1] - (sy - cy) / baseScale,
    ];
    return { baseScale, cx, cy, padX, padTop, padBottom, toScreen, toWorld, isThumb };
  }

  // ---------- Retained 2D Scene Compiler (Origin-Centered Path2D + Spatial Chunks) ----------
  const compiled2DCache = new WeakMap();
  const spatial2DCache = new WeakMap();
  const MAX_PATH2D_VERBS = 4000;
  const MAX_2D_STROKE_PX = 4096;

  function ringSignedArea2Local(ring, ox, oy, norm) {
    const n = ring.length;
    if (n < 3) return 0;
    let sum = 0;
    let px = (ring[n - 1][0] - ox) * norm;
    let py = (ring[n - 1][1] - oy) * norm;
    for (let i = 0; i < n; i++) {
      const qx = (ring[i][0] - ox) * norm;
      const qy = (ring[i][1] - oy) * norm;
      sum += px * qy - qx * py;
      px = qx;
      py = qy;
    }
    return sum;
  }

  function appendRingLocal(path, ring, ox, oy, norm, reverse = false) {
    const n = ring.length;
    if (n < 3) return 0;
    if (reverse) {
      path.moveTo((ring[n - 1][0] - ox) * norm, (ring[n - 1][1] - oy) * norm);
      for (let i = n - 2; i >= 0; i--) {
        path.lineTo((ring[i][0] - ox) * norm, (ring[i][1] - oy) * norm);
      }
    } else {
      path.moveTo((ring[0][0] - ox) * norm, (ring[0][1] - oy) * norm);
      for (let i = 1; i < n; i++) {
        path.lineTo((ring[i][0] - ox) * norm, (ring[i][1] - oy) * norm);
      }
    }
    path.closePath();
    return n + 1;
  }

  function appendEdgeLocal(path, pts, ox, oy, norm) {
    const n = pts.length;
    if (n < 2) return 0;
    path.moveTo((pts[0][0] - ox) * norm, (pts[0][1] - oy) * norm);
    for (let i = 1; i < n; i++) {
      path.lineTo((pts[i][0] - ox) * norm, (pts[i][1] - oy) * norm);
    }
    return n;
  }

  function fillBounds(fill) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, verbs = 0;
    for (let ri = 0; ri < fill.rings.length; ri++) {
      const ring = fill.rings[ri];
      verbs += ring.length + 1;
      for (let k = 0; k < ring.length; k++) {
        const x = ring[k][0], y = ring[k][1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    return { minX, minY, maxX, maxY, verbs };
  }

  function edgeBounds(edge) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const pts = edge.points;
    for (let k = 0; k < pts.length; k++) {
      const x = pts[k][0], y = pts[k][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY, verbs: pts.length };
  }

  // Sweep-line AABB-disjoint bin packing for multi-ring evenodd fills (e.g. holed vias & DXF HATCH).
  // Collapses non-overlapping holed pads into minimal Path2D draw calls while keeping overlapping fills collision-free.
  function packEvenOddFillRecs(recs, ox, oy, norm, part, rawColor, opacity, outBatches) {
    if (!recs.length) return;
    if (recs.length === 1) {
      const p = new Path2D();
      for (const ring of recs[0].fill.rings) appendRingLocal(p, ring, ox, oy, norm, false);
      outBatches.push({ part, rawColor, opacity, fillRule: 'evenodd', path: p });
      return;
    }
    recs.sort((a, b) => a.minX - b.minX);
    const openBins = [];
    const MAX_OPEN_BINS = 8;
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      let chosen = null;
      for (let b = 0; b < openBins.length; b++) {
        const bin = openBins[b];
        if (bin.verbs + r.verbs > MAX_PATH2D_VERBS) continue;
        // Drop active boxes that end strictly before r.minX
        let w = 0;
        let overlaps = false;
        const act = bin.active;
        for (let j = 0; j < act.length; j++) {
          const bx = act[j];
          if (bx.maxX < r.minX) continue;
          act[w++] = bx;
          if (!overlaps && bx.maxY >= r.minY && bx.minY <= r.maxY) overlaps = true;
        }
        act.length = w;
        if (!overlaps) { chosen = bin; break; }
      }
      if (!chosen) {
        if (openBins.length < MAX_OPEN_BINS) {
          chosen = { path: new Path2D(), verbs: 0, active: [] };
          openBins.push(chosen);
          outBatches.push({ part, rawColor, opacity, fillRule: 'evenodd', path: chosen.path });
        } else {
          // Spillover: emit individual Path2D so overlapping multi-ring fills never XOR each other.
          const p = new Path2D();
          for (const ring of r.fill.rings) appendRingLocal(p, ring, ox, oy, norm, false);
          outBatches.push({ part, rawColor, opacity, fillRule: 'evenodd', path: p });
          continue;
        }
      }
      for (const ring of r.fill.rings) {
        chosen.verbs += appendRingLocal(chosen.path, ring, ox, oy, norm, false);
      }
      chosen.active.push({ maxX: r.maxX, minY: r.minY, maxY: r.maxY });
    }
  }

  function compileChunk2D(chunkFills, chunkEdges, ox, oy, norm) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let maxWorldWidth = 0;
    const fillBatches = [];
    const edgeBatches = [];

    // Two-track fill batching:
    // Track A (single-ring or union=true): CCW-normalized into nonzero Path2D -> exact geometric union.
    // Track B (multi-ring with holes): sweep-line AABB-disjoint evenodd bins -> zero XOR artifacts.
    const unionBuckets = new Map();
    const evenOddBuckets = new Map();
    for (let i = 0; i < chunkFills.length; i++) {
      const rec = chunkFills[i];
      const f = rec.fill;
      if (rec.minX < minX) minX = rec.minX;
      if (rec.maxX > maxX) maxX = rec.maxX;
      if (rec.minY < minY) minY = rec.minY;
      if (rec.maxY > maxY) maxY = rec.maxY;
      const op = f.opacity ?? 0.34;
      const opKey = Math.round(op * 1000);
      const rawColor = f.color || '';
      const key = `${f.part}|${rawColor}|${opKey}`;
      if (f.rings.length === 1 || f.union) {
        let cur = unionBuckets.get(key);
        if (!cur || (cur.verbs > 0 && cur.verbs + rec.verbs > MAX_PATH2D_VERBS)) {
          cur = { part: f.part, rawColor, opacity: op, fillRule: 'nonzero', path: new Path2D(), verbs: 0 };
          unionBuckets.set(key, cur);
          fillBatches.push(cur);
        }
        for (let ri = 0; ri < f.rings.length; ri++) {
          const ring = f.rings[ri];
          const area2 = ringSignedArea2Local(ring, ox, oy, norm);
          cur.verbs += appendRingLocal(cur.path, ring, ox, oy, norm, area2 < 0);
        }
      } else {
        let list = evenOddBuckets.get(key);
        if (!list) {
          list = { part: f.part, rawColor, opacity: op, recs: [] };
          evenOddBuckets.set(key, list);
        }
        list.recs.push(rec);
      }
    }
    for (const bucket of evenOddBuckets.values()) {
      packEvenOddFillRecs(bucket.recs, ox, oy, norm, bucket.part, bucket.rawColor, bucket.opacity, fillBatches);
    }

    const edgeBuckets = new Map();
    for (let i = 0; i < chunkEdges.length; i++) {
      const rec = chunkEdges[i];
      const e = rec.edge;
      if (rec.minX < minX) minX = rec.minX;
      if (rec.maxX > maxX) maxX = rec.maxX;
      if (rec.minY < minY) minY = rec.minY;
      if (rec.maxY > maxY) maxY = rec.maxY;
      const w = e.width > 0 ? e.width : 0;
      if (w > maxWorldWidth) maxWorldWidth = w;
      const dash = lineDashFor2D(e.lineType);
      const dashKey = dash ? dash.join(',') : '';
      const rawColor = e.color || '';
      const wKey = w > 0 ? Math.round(w * 1e5) : 0;
      const key = `${e.part}|${rawColor}|${wKey}|${dashKey}`;
      let cur = edgeBuckets.get(key);
      if (!cur || (cur.verbs > 0 && cur.verbs + rec.verbs > MAX_PATH2D_VERBS)) {
        cur = { part: e.part, rawColor, worldWidth: w, dash, dashKey, path: new Path2D(), verbs: 0, edgeCount: 0 };
        edgeBuckets.set(key, cur);
        edgeBatches.push(cur);
      }
      cur.verbs += appendEdgeLocal(cur.path, e.points, ox, oy, norm);
      cur.edgeCount += 1;
    }

    return { minX, minY, maxX, maxY, maxWorldWidth, fillBatches, edgeBatches };
  }

  function compileClearRuns2D(scene, ox, oy, norm) {
    const items = [];
    let order = 0;
    for (const fill of scene.fills || []) {
      const b = fillBounds(fill);
      items.push({ kind: 'fill', seq: fill.seq ?? 0, order: order++, item: fill, ...b });
    }
    for (const edge of scene.edges || []) {
      const b = edgeBounds(edge);
      items.push({ kind: 'edge', seq: edge.seq ?? 0, order: order++, item: edge, ...b });
    }
    items.sort((a, b) => (a.seq - b.seq) || (a.order - b.order));

    const runs = [];
    let cur = null;
    const flushRun = () => {
      if (cur) {
        cur.activeBoxes = null;
        runs.push(cur);
        cur = null;
      }
    };
    const expandRun = (run, entry, worldWidth = 0) => {
      if (entry.minX < run.minX) run.minX = entry.minX;
      if (entry.maxX > run.maxX) run.maxX = entry.maxX;
      if (entry.minY < run.minY) run.minY = entry.minY;
      if (entry.maxY > run.maxY) run.maxY = entry.maxY;
      if (worldWidth > run.maxWorldWidth) run.maxWorldWidth = worldWidth;
    };

    for (let i = 0; i < items.length; i++) {
      const entry = items[i];
      if (entry.kind === 'fill') {
        const fill = entry.item;
        const clear = !!fill.clear;
        const op = clear ? 1 : (fill.opacity || 0.85);
        const opKey = Math.round(op * 1000);
        const rawColor = clear ? '' : (fill.color || '');
        const part = clear ? -1 : fill.part;
        const isUnion = fill.rings.length === 1 || !!fill.union;
        const fillRule = isUnion ? 'nonzero' : 'evenodd';
        const runKey = `F|${clear ? 1 : 0}|${part}|${rawColor}|${opKey}|${fillRule}`;
        let canMerge = Boolean(cur && cur.runKey === runKey && cur.verbs + entry.verbs <= MAX_PATH2D_VERBS);
        if (canMerge && fillRule === 'evenodd') {
          // Only merge consecutive multi-ring evenodd fills when their AABBs are provably disjoint.
          const boxes = cur.activeBoxes;
          if (boxes.length >= 64) {
            canMerge = false;
          } else {
            for (let j = 0; j < boxes.length; j++) {
              const bx = boxes[j];
              if (bx.maxX >= entry.minX && bx.minX <= entry.maxX && bx.maxY >= entry.minY && bx.minY <= entry.maxY) {
                canMerge = false;
                break;
              }
            }
          }
        }
        if (!canMerge) {
          flushRun();
          cur = {
            runKey,
            kind: 'fill',
            clear,
            part,
            rawColor,
            opacity: op,
            fillRule,
            worldWidth: 0,
            dash: null,
            dashKey: '',
            path: new Path2D(),
            verbs: 0,
            minX: Infinity,
            minY: Infinity,
            maxX: -Infinity,
            maxY: -Infinity,
            maxWorldWidth: 0,
            activeBoxes: fillRule === 'evenodd' ? [] : null,
          };
        }
        for (let ri = 0; ri < fill.rings.length; ri++) {
          const ring = fill.rings[ri];
          const rev = isUnion && ringSignedArea2Local(ring, ox, oy, norm) < 0;
          cur.verbs += appendRingLocal(cur.path, ring, ox, oy, norm, rev);
        }
        if (cur.activeBoxes) cur.activeBoxes.push({ minX: entry.minX, minY: entry.minY, maxX: entry.maxX, maxY: entry.maxY });
        expandRun(cur, entry, 0);
      } else {
        const edge = entry.item;
        const clear = !!edge.clear;
        const part = clear ? -1 : edge.part;
        const rawColor = clear ? '' : (edge.color || '');
        const w = edge.width > 0 ? edge.width : 0;
        const wKey = w > 0 ? Math.round(w * 1e5) : 0;
        const dash = lineDashFor2D(edge.lineType);
        const dashKey = dash ? dash.join(',') : '';
        const runKey = `E|${clear ? 1 : 0}|${part}|${rawColor}|${wKey}|${dashKey}`;
        if (!cur || cur.runKey !== runKey || cur.verbs + entry.verbs > MAX_PATH2D_VERBS) {
          flushRun();
          cur = {
            runKey,
            kind: 'edge',
            clear,
            part,
            rawColor,
            opacity: 1,
            fillRule: '',
            worldWidth: w,
            dash,
            dashKey,
            path: new Path2D(),
            verbs: 0,
            minX: Infinity,
            minY: Infinity,
            maxX: -Infinity,
            maxY: -Infinity,
            maxWorldWidth: w,
            activeBoxes: null,
          };
        }
        cur.verbs += appendEdgeLocal(cur.path, edge.points, ox, oy, norm);
        expandRun(cur, entry, w);
      }
    }
    flushRun();
    return runs;
  }

  function compile2DScene(scene) {
    const cached = compiled2DCache.get(scene);
    if (cached) return cached;

    const { bounds } = scene;
    const ox = bounds.center[0];
    const oy = bounds.center[1];
    const maxSpan = Math.max(1e-4, bounds.size[0], bounds.size[1]);
    const norm = 1000 / maxSpan;

    const partEdgeCounts = new Int32Array(Math.max(1, scene.parts?.length || 1));
    for (const e of scene.edges || []) {
      if (!e.clear && e.part >= 0 && e.part < partEdgeCounts.length) partEdgeCounts[e.part] += 1;
    }

    let chunks = [];
    let clearRuns = null;

    if (scene.hasClear) {
      clearRuns = compileClearRuns2D(scene, ox, oy, norm);
    } else {
      const fills = scene.fills || [];
      const edges = scene.edges || [];
      const totalPrims = fills.length + edges.length;

      const fillRecs = new Array(fills.length);
      for (let i = 0; i < fills.length; i++) {
        const b = fillBounds(fills[i]);
        fillRecs[i] = { fill: fills[i], ...b };
      }
      const edgeRecs = new Array(edges.length);
      for (let i = 0; i < edges.length; i++) {
        const b = edgeBounds(edges[i]);
        edgeRecs[i] = { edge: edges[i], ...b };
      }

      if (totalPrims <= 2000) {
        if (totalPrims > 0) {
          chunks.push(compileChunk2D(fillRecs, edgeRecs, ox, oy, norm));
        }
      } else {
        const G = Math.max(2, Math.min(16, Math.ceil(Math.sqrt(totalPrims / 1500))));
        const bMinX = bounds.min[0], bMinY = bounds.min[1];
        const tileW = Math.max(1e-4, bounds.size[0]) / G;
        const tileH = Math.max(1e-4, bounds.size[1]) / G;
        const cellFills = Array.from({ length: G * G }, () => []);
        const cellEdges = Array.from({ length: G * G }, () => []);
        const overFills = [];
        const overEdges = [];

        for (let i = 0; i < fillRecs.length; i++) {
          const r = fillRecs[i];
          if ((r.maxX - r.minX) > tileW * 2 || (r.maxY - r.minY) > tileH * 2) {
            overFills.push(r);
          } else {
            const gx = Math.max(0, Math.min(G - 1, Math.floor(((r.minX + r.maxX) * 0.5 - bMinX) / tileW)));
            const gy = Math.max(0, Math.min(G - 1, Math.floor(((r.minY + r.maxY) * 0.5 - bMinY) / tileH)));
            cellFills[gy * G + gx].push(r);
          }
        }
        for (let i = 0; i < edgeRecs.length; i++) {
          const r = edgeRecs[i];
          if ((r.maxX - r.minX) > tileW * 2 || (r.maxY - r.minY) > tileH * 2) {
            overEdges.push(r);
          } else {
            const gx = Math.max(0, Math.min(G - 1, Math.floor(((r.minX + r.maxX) * 0.5 - bMinX) / tileW)));
            const gy = Math.max(0, Math.min(G - 1, Math.floor(((r.minY + r.maxY) * 0.5 - bMinY) / tileH)));
            cellEdges[gy * G + gx].push(r);
          }
        }
        if (overFills.length || overEdges.length) {
          chunks.push(compileChunk2D(overFills, overEdges, ox, oy, norm));
        }
        for (let c = 0; c < G * G; c++) {
          if (cellFills[c].length || cellEdges[c].length) {
            chunks.push(compileChunk2D(cellFills[c], cellEdges[c], ox, oy, norm));
          }
        }
      }
    }

    // Pre-group POINT entities by (part, rawColor) for batched screen-space + strokes.
    const pointGroupMap = new Map();
    for (const pt of scene.points || []) {
      const rawColor = pt.color || '';
      const key = `${pt.part}|${rawColor}`;
      let g = pointGroupMap.get(key);
      if (!g) {
        g = { part: pt.part, rawColor, list: [], minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        pointGroupMap.set(key, g);
      }
      g.list.push(pt.x, pt.y);
      if (pt.x < g.minX) g.minX = pt.x;
      if (pt.x > g.maxX) g.maxX = pt.x;
      if (pt.y < g.minY) g.minY = pt.y;
      if (pt.y > g.maxY) g.maxY = pt.y;
    }
    const pointGroups = [];
    for (const g of pointGroupMap.values()) {
      pointGroups.push({
        part: g.part,
        rawColor: g.rawColor,
        coords: Float64Array.from(g.list),
        minX: g.minX,
        minY: g.minY,
        maxX: g.maxX,
        maxY: g.maxY,
      });
    }

    // Pre-split TEXT strings once so draw frames never split or inspect strings repeatedly.
    const compiledTexts = [];
    for (const t of scene.texts || []) {
      const lines = String(t.text).split('\n');
      let maxLineLen = 0;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].length > maxLineLen) maxLineLen = lines[i].length;
      }
      compiledTexts.push({
        part: t.part,
        rawColor: t.color || '',
        x: t.x,
        y: t.y,
        height: t.height || 2.5,
        rotation: t.rotation || 0,
        widthFactor: t.widthFactor && Math.abs(t.widthFactor - 1) > 0.02 ? Math.max(0.4, Math.min(2.5, t.widthFactor)) : 0.92,
        hAlign: t.hAlign || 'left',
        vAlign: t.vAlign || 'alphabetic',
        lines,
        maxLineLen,
      });
    }

    const compiled = {
      ox,
      oy,
      norm,
      hasClear: !!scene.hasClear,
      chunks,
      clearRuns,
      partEdgeCounts,
      pointGroups,
      texts: compiledTexts,
    };
    compiled2DCache.set(scene, compiled);
    return compiled;
  }

  // ---------- Lazy World-Space 2D BVH (Picking & Snapping) ----------
  function buildBVH2D(minXs, minYs, maxXs, maxYs, count) {
    if (!count) return null;
    const order = new Int32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    const maxNodes = Math.max(1, count * 2);
    const nodeMinX = new Float64Array(maxNodes);
    const nodeMinY = new Float64Array(maxNodes);
    const nodeMaxX = new Float64Array(maxNodes);
    const nodeMaxY = new Float64Array(maxNodes);
    const nodeLeft = new Int32Array(maxNodes);
    const nodeRight = new Int32Array(maxNodes);
    let nodeCount = 0;
    const LEAF_SIZE = 12;

    const buildNode = (start, end) => {
      const idx = nodeCount++;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
      for (let i = start; i < end; i++) {
        const id = order[i];
        const x0 = minXs[id], y0 = minYs[id], x1 = maxXs[id], y1 = maxYs[id];
        if (x0 < minX) minX = x0;
        if (y0 < minY) minY = y0;
        if (x1 > maxX) maxX = x1;
        if (y1 > maxY) maxY = y1;
        const cx = (x0 + x1) * 0.5;
        const cy = (y0 + y1) * 0.5;
        if (cx < cMinX) cMinX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cx > cMaxX) cMaxX = cx;
        if (cy > cMaxY) cMaxY = cy;
      }
      nodeMinX[idx] = minX;
      nodeMinY[idx] = minY;
      nodeMaxX[idx] = maxX;
      nodeMaxY[idx] = maxY;

      const n = end - start;
      if (n <= LEAF_SIZE) {
        nodeLeft[idx] = -1 - start;
        nodeRight[idx] = n;
        return idx;
      }

      const spanX = cMaxX - cMinX;
      const spanY = cMaxY - cMinY;
      const useX = spanX >= spanY;
      let mid = (start + end) >> 1;
      if ((useX ? spanX : spanY) > 1e-12) {
        const split = useX ? (cMinX + cMaxX) * 0.5 : (cMinY + cMaxY) * 0.5;
        let l = start, r = end - 1;
        while (l <= r) {
          const id = order[l];
          const c = useX ? (minXs[id] + maxXs[id]) * 0.5 : (minYs[id] + maxYs[id]) * 0.5;
          if (c < split) l++;
          else {
            const tmp = order[l];
            order[l] = order[r];
            order[r] = tmp;
            r--;
          }
        }
        if (l > start && l < end) mid = l;
      }

      nodeLeft[idx] = buildNode(start, mid);
      nodeRight[idx] = buildNode(mid, end);
      return idx;
    };

    buildNode(0, count);
    return {
      order,
      minXs,
      minYs,
      maxXs,
      maxYs,
      nodeMinX: nodeMinX.subarray(0, nodeCount),
      nodeMinY: nodeMinY.subarray(0, nodeCount),
      nodeMaxX: nodeMaxX.subarray(0, nodeCount),
      nodeMaxY: nodeMaxY.subarray(0, nodeCount),
      nodeLeft: nodeLeft.subarray(0, nodeCount),
      nodeRight: nodeRight.subarray(0, nodeCount),
    };
  }

  function queryBVH2D(bvh, qMinX, qMinY, qMaxX, qMaxY, visit) {
    if (!bvh) return;
    const { order, minXs, minYs, maxXs, maxYs, nodeMinX, nodeMinY, nodeMaxX, nodeMaxY, nodeLeft, nodeRight } = bvh;
    const stack = [0];
    while (stack.length) {
      const n = stack.pop();
      if (nodeMaxX[n] < qMinX || nodeMinX[n] > qMaxX || nodeMaxY[n] < qMinY || nodeMinY[n] > qMaxY) continue;
      const left = nodeLeft[n];
      if (left < 0) {
        const start = -1 - left;
        const end = start + nodeRight[n];
        for (let i = start; i < end; i++) {
          const id = order[i];
          if (maxXs[id] < qMinX || minXs[id] > qMaxX || maxYs[id] < qMinY || minYs[id] > qMaxY) continue;
          visit(id);
        }
      } else {
        stack.push(nodeRight[n], left);
      }
    }
  }

  function pointInRing2D(px, py, ring) {
    let inside = false;
    const n = ring.length;
    if (n < 3) return false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function pointInFill2D(px, py, fill) {
    const rings = fill.rings;
    if (rings.length === 1 || fill.union) {
      for (let i = 0; i < rings.length; i++) {
        if (pointInRing2D(px, py, rings[i])) return true;
      }
      return false;
    }
    let inside = false;
    for (let i = 0; i < rings.length; i++) {
      if (pointInRing2D(px, py, rings[i])) inside = !inside;
    }
    return inside;
  }

  function get2DSpatialIndex(scene) {
    const cached = spatial2DCache.get(scene);
    if (cached) return cached;

    // 1. Pick BVH: edges (subdivided into chunks of <= 16 segments for tight AABBs) + fills
    const pickItems = [];
    const pMinX = [], pMinY = [], pMaxX = [], pMaxY = [];
    const SEG_CHUNK = 16;

    for (const edge of scene.edges || []) {
      if (edge.clear || !edge.points || edge.points.length < 2) continue;
      const pts = edge.points;
      const halfW = edge.width > 0 ? edge.width * 0.5 : 0;
      for (let start = 0; start < pts.length - 1; start += SEG_CHUNK) {
        const end = Math.min(pts.length - 1, start + SEG_CHUNK);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let k = start; k <= end; k++) {
          const x = pts[k][0], y = pts[k][1];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        pickItems.push({ kind: 0, part: edge.part, edge, start, end, halfW });
        pMinX.push(minX - halfW);
        pMinY.push(minY - halfW);
        pMaxX.push(maxX + halfW);
        pMaxY.push(maxY + halfW);
      }
    }

    for (const fill of scene.fills || []) {
      if (fill.clear || !fill.rings?.length) continue;
      const b = fillBounds(fill);
      if (!Number.isFinite(b.minX)) continue;
      const area = Math.max(0, (b.maxX - b.minX) * (b.maxY - b.minY));
      pickItems.push({ kind: 1, part: fill.part, fill, area });
      pMinX.push(b.minX);
      pMinY.push(b.minY);
      pMaxX.push(b.maxX);
      pMaxY.push(b.maxY);
    }

    const pickBVH = buildBVH2D(
      Float64Array.from(pMinX),
      Float64Array.from(pMinY),
      Float64Array.from(pMaxX),
      Float64Array.from(pMaxY),
      pickItems.length,
    );

    // 2. Snap BVH: circle centers, polyline vertices (including final vertex!), and POINT entities
    const snapItems = [];
    const sX = [], sY = [];
    const pushSnap = (kind, wx, wy, part) => {
      snapItems.push({ kind, wx, wy, part });
      sX.push(wx);
      sY.push(wy);
    };
    for (const c of scene.cadFeatures?.circles || []) {
      if (c?.center) pushSnap('center', c.center[0], c.center[1], c.part ?? 0);
    }
    for (const edge of scene.edges || []) {
      if (edge.clear || !edge.points?.length) continue;
      const pts = edge.points;
      const step = pts.length > 16 ? Math.floor(pts.length / 4) : 1;
      for (let k = 0; k < pts.length; k += step) {
        pushSnap('vertex', pts[k][0], pts[k][1], edge.part);
      }
      if (step > 1 && (pts.length - 1) % step !== 0) {
        const last = pts[pts.length - 1];
        pushSnap('vertex', last[0], last[1], edge.part);
      }
    }
    for (const pt of scene.points || []) {
      pushSnap('vertex', pt.x, pt.y, pt.part);
    }
    const sxArr = Float64Array.from(sX);
    const syArr = Float64Array.from(sY);
    const snapBVH = buildBVH2D(sxArr, syArr, sxArr, syArr, snapItems.length);

    const index = { pickItems, pickBVH, snapItems, snapBVH };
    spatial2DCache.set(scene, index);
    return index;
  }

  function pick2DPartAt(scene, state, view, sx, sy, radiusPx = 9) {
    if (!scene || !view) return -1;
    const { pickItems, pickBVH } = get2DSpatialIndex(scene);
    if (!pickBVH) return -1;
    const hidden = state.hiddenParts;
    const [wx, wy] = view.toWorld(sx, sy);
    const tolWorld = radiusPx / Math.max(1e-9, view.baseScale);
    let bestEdgePart = -1, bestEdgeDist = tolWorld;
    let bestFillPart = -1, bestFillArea = Infinity;
    let bestBorderPart = -1, bestBorderDist = tolWorld;

    queryBVH2D(pickBVH, wx - tolWorld, wy - tolWorld, wx + tolWorld, wy + tolWorld, (id) => {
      const item = pickItems[id];
      if (hidden?.has(item.part)) return;
      if (item.kind === 0) {
        const pts = item.edge.points;
        const halfW = item.halfW;
        for (let k = item.start; k < item.end; k++) {
          const d = Math.max(0, distToSegment(wx, wy, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]) - halfW);
          if (d < bestEdgeDist) {
            bestEdgeDist = d;
            bestEdgePart = item.part;
          }
        }
      } else {
        if (item.area < bestFillArea && pointInFill2D(wx, wy, item.fill)) {
          bestFillArea = item.area;
          bestFillPart = item.part;
        } else if (bestFillPart < 0 && bestEdgePart < 0) {
          const ring0 = item.fill.rings[0];
          if (ring0 && ring0.length >= 3) {
            for (let k = 0; k < ring0.length; k++) {
              const a = ring0[k];
              const b = ring0[(k + 1) % ring0.length];
              const d = distToSegment(wx, wy, a[0], a[1], b[0], b[1]);
              if (d < bestBorderDist) {
                bestBorderDist = d;
                bestBorderPart = item.part;
              }
            }
          }
        }
      }
    });

    if (bestEdgePart >= 0) return bestEdgePart;
    if (bestFillPart >= 0) return bestFillPart;
    return bestBorderPart;
  }

  function find2DSnap(scene, state, view, sx, sy, radiusPx = 11) {
    if (!scene || !view) return null;
    const { snapItems, snapBVH } = get2DSpatialIndex(scene);
    if (!snapBVH) return null;
    const hidden = state.hiddenParts;
    const [wx, wy] = view.toWorld(sx, sy);
    const rWorld = radiusPx / Math.max(1e-9, view.baseScale);
    let best = null;
    let bestDist2 = rWorld * rWorld;

    queryBVH2D(snapBVH, wx - rWorld, wy - rWorld, wx + rWorld, wy + rWorld, (id) => {
      const s = snapItems[id];
      if (hidden?.has(s.part)) return;
      const dx = s.wx - wx, dy = s.wy - wy;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        best = s;
      }
    });

    if (!best) return null;
    const [px, py] = view.toScreen(best.wx, best.wy);
    return { kind: best.kind, wx: best.wx, wy: best.wy, sx: px, sy: py, part: best.part };
  }

  function draw2DMeasurePill(ctx, x, y, text, light, accent = false) {
    ctx.save();
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const padX = 6, h = 18;
    const w = ctx.measureText(text).width + padX * 2;
    const rx = x - w / 2, ry = y - h / 2;
    ctx.fillStyle = accent
      ? (light ? 'rgba(255, 106, 56, 0.94)' : 'rgba(255, 106, 56, 0.92)')
      : (light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(18, 22, 32, 0.88)');
    ctx.strokeStyle = accent ? 'rgba(255, 255, 255, 0.35)' : (light ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(rx, ry, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = accent ? '#ffffff' : (light ? '#0f172a' : '#e2e8f0');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function scaledDashForCTM(dash, dashKey, s, cache) {
    if (!dash) return [];
    let scaled = cache.get(dashKey);
    if (!scaled) {
      scaled = dash.map((v) => v / s);
      cache.set(dashKey, scaled);
    }
    return scaled;
  }

  function render2DStatic(canvas, scene, state, cssW, cssH, dpr, { light = false, previewImg = null, scratch = null } = {}) {
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return { view: null, compiled: null };

    const compiled = compile2DScene(scene);
    const view = compute2DView(scene, state, cssW, cssH);
    const { baseScale, cx, cy, toScreen, toWorld, isThumb } = view;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = ctx.createRadialGradient(cssW * 0.5, cssH * 0.48, 12, cssW * 0.5, cssH * 0.5, Math.max(cssW, cssH) * 0.72);
    if (light) { bg.addColorStop(0, '#f8f9fc'); bg.addColorStop(1, '#e6e9f1'); }
    else { bg.addColorStop(0, '#181c26'); bg.addColorStop(1, '#0e1017'); }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    // World-space 1-2-5 CAD grid anchored at (0, 0)
    const { major, minor } = niceGridStep(64 / baseScale);
    const [wx0, wy1] = toWorld(0, 0);
    const [wx1, wy0] = toWorld(cssW, cssH);
    const minX = Math.min(wx0, wx1), maxX = Math.max(wx0, wx1);
    const minY = Math.min(wy0, wy1), maxY = Math.max(wy0, wy1);

    if (!isThumb && minor * baseScale >= 10) {
      ctx.strokeStyle = light ? 'rgba(20, 26, 40, 0.035)' : 'rgba(255, 255, 255, 0.024)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const xStart = Math.floor(minX / minor) * minor;
      const yStart = Math.floor(minY / minor) * minor;
      for (let x = xStart, n = 0; x <= maxX && n < 240; x += minor, n++) {
        const sx = Math.round(toScreen(x, 0)[0]) + 0.5;
        ctx.moveTo(sx, 0); ctx.lineTo(sx, cssH);
      }
      for (let y = yStart, n = 0; y <= maxY && n < 240; y += minor, n++) {
        const sy = Math.round(toScreen(0, y)[1]) + 0.5;
        ctx.moveTo(0, sy); ctx.lineTo(cssW, sy);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = light ? 'rgba(20, 26, 40, 0.075)' : 'rgba(255, 255, 255, 0.055)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const mxStart = Math.floor(minX / major) * major;
    const myStart = Math.floor(minY / major) * major;
    for (let x = mxStart, n = 0; x <= maxX && n < 120; x += major, n++) {
      const sx = Math.round(toScreen(x, 0)[0]) + 0.5;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, cssH);
    }
    for (let y = myStart, n = 0; y <= maxY && n < 120; y += major, n++) {
      const sy = Math.round(toScreen(0, y)[1]) + 0.5;
      ctx.moveTo(0, sy); ctx.lineTo(cssW, sy);
    }
    ctx.stroke();

    // Subtle origin crosshair at world (0, 0)
    if (!isThumb) {
      const [oxScr, oyScr] = toScreen(0, 0);
      if (oxScr >= -20 && oxScr <= cssW + 20 && oyScr >= -20 && oyScr <= cssH + 20) {
        ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.22)' : 'rgba(226, 232, 240, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(oxScr - 5, oyScr); ctx.lineTo(oxScr + 5, oyScr);
        ctx.moveTo(oxScr, oyScr - 5); ctx.lineTo(oxScr, oyScr + 5);
        ctx.stroke();
      }
    }

    if (previewImg && previewImg.naturalWidth > 0) {
      const imgScale = Math.min((cssW - 24) / previewImg.naturalWidth, (cssH - 24) / previewImg.naturalHeight) * state.zoom;
      const dw = previewImg.naturalWidth * imgScale, dh = previewImg.naturalHeight * imgScale;
      ctx.drawImage(previewImg, cssW / 2 + state.panX - dw / 2, cssH / 2 + state.panY - dh / 2, dw, dh);
    }

    const hidden = state.hiddenParts;
    const selected = state.selectedParts;
    const hasSel = selected.size > 0;
    const defaultLineW = isThumb ? 1.0 : Math.min(1.75, Math.max(0.85, 1.05 + Math.log2(Math.max(1, state.zoom)) * 0.14));
    const s = baseScale / compiled.norm;
    const dashCache = new Map();
    const invBaseScale16 = 16 / Math.max(1e-9, baseScale);

    if (compiled.hasClear && compiled.clearRuns?.length) {
      // RS-274X polarity compositing on a single reusable scratch canvas (or transient local scratch for exports).
      let lCanvas = scratch?.canvas || null;
      let lctx = scratch?.ctx || null;
      const isTemp = !scratch;
      if (!lCanvas) {
        lCanvas = document.createElement('canvas');
        lctx = lCanvas.getContext('2d');
        if (scratch) { scratch.canvas = lCanvas; scratch.ctx = lctx; }
      }
      if (lCanvas.width !== pw || lCanvas.height !== ph) {
        lCanvas.width = pw;
        lCanvas.height = ph;
        if (scratch) { scratch.pw = pw; scratch.ph = ph; }
      } else {
        lctx.setTransform(1, 0, 0, 1, 0, 0);
        lctx.clearRect(0, 0, pw, ph);
      }

      lctx.setTransform(s * dpr, 0, 0, -s * dpr, cx * dpr, cy * dpr);
      lctx.lineCap = 'round';
      lctx.lineJoin = 'round';
      let curDashKey = '';

      for (let i = 0; i < compiled.clearRuns.length; i++) {
        const run = compiled.clearRuns[i];
        if (!run.clear && hidden?.has(run.part)) continue;
        const pad = run.maxWorldWidth * 0.5 + invBaseScale16;
        if (run.maxX < minX - pad || run.minX > maxX + pad || run.maxY < minY - pad || run.minY > maxY + pad) continue;

        if (run.kind === 'fill') {
          if (run.clear) {
            lctx.globalCompositeOperation = 'destination-out';
            lctx.fillStyle = '#000';
            lctx.globalAlpha = 1;
          } else {
            lctx.globalCompositeOperation = 'source-over';
            const sel = selected.has(run.part);
            lctx.fillStyle = sel ? '#ff6a38' : adapt2DColor(run.rawColor, light);
            lctx.globalAlpha = sel ? 0.95 : (hasSel ? run.opacity * 0.28 : run.opacity);
          }
          lctx.fill(run.path, run.fillRule);
        } else {
          const lwCss = run.worldWidth > 0 ? Math.max(defaultLineW, Math.min(MAX_2D_STROKE_PX, run.worldWidth * baseScale)) : defaultLineW;
          lctx.lineWidth = lwCss / s;
          if (run.dashKey !== curDashKey) {
            lctx.setLineDash(scaledDashForCTM(run.dash, run.dashKey, s, dashCache));
            curDashKey = run.dashKey;
          }
          if (run.clear) {
            lctx.globalCompositeOperation = 'destination-out';
            lctx.strokeStyle = '#000';
            lctx.globalAlpha = 1;
          } else {
            lctx.globalCompositeOperation = 'source-over';
            const sel = selected.has(run.part);
            lctx.strokeStyle = sel ? '#ff6a38' : adapt2DColor(run.rawColor, light);
            lctx.globalAlpha = sel ? 1 : (hasSel ? 0.24 : 0.94);
          }
          lctx.stroke(run.path);
        }
      }
      if (curDashKey) lctx.setLineDash([]);
      lctx.globalCompositeOperation = 'source-over';
      lctx.globalAlpha = 1;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(lCanvas, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (isTemp) { lCanvas.width = 0; lCanvas.height = 0; }
    } else if (compiled.chunks.length) {
      const visibleChunks = [];
      for (let ci = 0; ci < compiled.chunks.length; ci++) {
        const ch = compiled.chunks[ci];
        const pad = ch.maxWorldWidth * 0.5 + invBaseScale16;
        if (ch.maxX < minX - pad || ch.minX > maxX + pad || ch.maxY < minY - pad || ch.minY > maxY + pad) continue;
        visibleChunks.push(ch);
      }

      if (visibleChunks.length) {
        ctx.setTransform(s * dpr, 0, 0, -s * dpr, cx * dpr, cy * dpr);

        // 1. Render 2D fills underneath vector strokes
        for (let ci = 0; ci < visibleChunks.length; ci++) {
          const batches = visibleChunks[ci].fillBatches;
          for (let bi = 0; bi < batches.length; bi++) {
            const b = batches[bi];
            if (hidden?.has(b.part)) continue;
            const sel = selected.has(b.part);
            ctx.fillStyle = sel ? '#ff6a38' : adapt2DColor(b.rawColor, light);
            ctx.globalAlpha = sel
              ? Math.min(0.95, b.opacity + 0.18)
              : (hasSel ? b.opacity * 0.25 : b.opacity);
            ctx.fill(b.path, b.fillRule);
          }
        }

        // 2. Render vector edges (non-selected first, selected on top)
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        let curDashKey = '';
        const selectedEdgeBatches = hasSel ? [] : null;
        let selectedEdgeTotal = 0;

        ctx.globalAlpha = hasSel ? 0.24 : 0.94;
        for (let ci = 0; ci < visibleChunks.length; ci++) {
          const batches = visibleChunks[ci].edgeBatches;
          for (let bi = 0; bi < batches.length; bi++) {
            const b = batches[bi];
            if (hidden?.has(b.part)) continue;
            if (hasSel && selected.has(b.part)) {
              selectedEdgeBatches.push(b);
              selectedEdgeTotal += b.edgeCount;
              continue;
            }
            const lwCss = b.worldWidth > 0 ? Math.max(defaultLineW, Math.min(MAX_2D_STROKE_PX, b.worldWidth * baseScale)) : defaultLineW;
            ctx.strokeStyle = adapt2DColor(b.rawColor, light);
            ctx.lineWidth = lwCss / s;
            if (b.dashKey !== curDashKey) {
              ctx.setLineDash(scaledDashForCTM(b.dash, b.dashKey, s, dashCache));
              curDashKey = b.dashKey;
            }
            ctx.stroke(b.path);
          }
        }

        if (selectedEdgeBatches && selectedEdgeBatches.length) {
          ctx.save();
          ctx.strokeStyle = '#ff6a38';
          // Skip expensive Gaussian shadowBlur on huge selected layers (> 2000 edges)
          if (selectedEdgeTotal <= 2000) {
            ctx.shadowColor = 'rgba(255, 106, 56, 0.5)';
            ctx.shadowBlur = 7;
          }
          ctx.globalAlpha = 1;
          for (let i = 0; i < selectedEdgeBatches.length; i++) {
            const b = selectedEdgeBatches[i];
            const lwCss = b.worldWidth > 0 ? Math.max(defaultLineW, Math.min(MAX_2D_STROKE_PX, b.worldWidth * baseScale)) : defaultLineW;
            ctx.lineWidth = Math.max(2.4, lwCss + 1.2) / s;
            if (b.dashKey !== curDashKey) {
              ctx.setLineDash(scaledDashForCTM(b.dash, b.dashKey, s, dashCache));
              curDashKey = b.dashKey;
            }
            ctx.stroke(b.path);
          }
          ctx.restore();
          curDashKey = '';
        }

        if (curDashKey) ctx.setLineDash([]);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    // 3. Render POINT entities as batched crisp + marks in screen space
    if (compiled.pointGroups.length) {
      ctx.save();
      ctx.lineWidth = 1.1;
      const padPts = 8 / Math.max(1e-9, baseScale);
      for (let gi = 0; gi < compiled.pointGroups.length; gi++) {
        const g = compiled.pointGroups[gi];
        if (hidden?.has(g.part)) continue;
        if (g.maxX < minX - padPts || g.minX > maxX + padPts || g.maxY < minY - padPts || g.minY > maxY + padPts) continue;
        const sel = selected.has(g.part);
        ctx.strokeStyle = sel ? '#ff6a38' : adapt2DColor(g.rawColor, light);
        ctx.globalAlpha = hasSel && !sel ? 0.28 : 0.92;
        ctx.beginPath();
        const coords = g.coords;
        let drawn = false;
        for (let k = 0; k < coords.length; k += 2) {
          const sx = cx + (coords[k] - compiled.ox) * baseScale;
          const sy = cy - (coords[k + 1] - compiled.oy) * baseScale;
          if (sx < -8 || sx > cssW + 8 || sy < -8 || sy > cssH + 8) continue;
          ctx.moveTo(sx - 3, sy); ctx.lineTo(sx + 3, sy);
          ctx.moveTo(sx, sy - 3); ctx.lineTo(sx, sy + 3);
          drawn = true;
        }
        if (drawn) ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Render world-scaled TEXT / MTEXT / ATTRIB with rotation, alignment, multiline, and layer color
    for (let ti = 0; ti < compiled.texts.length; ti++) {
      const t = compiled.texts[ti];
      if (hidden?.has(t.part)) continue;
      const fontPx = t.height * baseScale;
      if (fontPx < 1.8) continue;
      const sx = cx + (t.x - compiled.ox) * baseScale;
      const sy = cy - (t.y - compiled.oy) * baseScale;
      const margin = Math.max(120, fontPx * t.maxLineLen * 0.75);
      if (sx < -margin || sx > cssW + margin || sy < -margin || sy > cssH + margin) continue;
      const sel = selected.has(t.part);
      const sizeAlpha = fontPx < 5.2 ? Math.max(0.28, (fontPx - 1.8) / 3.4) : 1;
      const baseAlpha = hasSel && !sel ? 0.28 : 0.93;
      ctx.save();
      ctx.translate(sx, sy);
      if (t.rotation) ctx.rotate(-t.rotation);
      if (t.widthFactor !== 1) ctx.scale(t.widthFactor, 1);
      ctx.font = `500 ${fontPx.toFixed(2)}px 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
      ctx.textAlign = t.hAlign;
      ctx.textBaseline = t.vAlign;
      ctx.fillStyle = sel ? '#ff6a38' : adapt2DColor(t.rawColor, light);
      ctx.globalAlpha = baseAlpha * sizeAlpha;
      const lineStep = fontPx * 1.25;
      for (let li = 0; li < t.lines.length; li++) {
        ctx.fillText(t.lines[li], 0, li * lineStep);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    // 5. Minimal CAD scale bar (bottom-left)
    if (!isThumb && cssW >= 240 && cssH >= 150) {
      const barPx = major * baseScale;
      const barW = Math.max(28, Math.min(110, barPx));
      const barWorld = barW / baseScale;
      const fmtScale = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, '');
      const scaleText = `${fmtScale(barWorld)} ${scene.unit || 'mm'}`;
      const bx = 12, by = cssH - 12;
      ctx.save();
      ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.45)' : 'rgba(226, 232, 240, 0.45)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(bx, by - 4); ctx.lineTo(bx, by); ctx.lineTo(bx + barW, by); ctx.lineTo(bx + barW, by - 4);
      ctx.stroke();
      ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = light ? 'rgba(15, 23, 42, 0.62)' : 'rgba(226, 232, 240, 0.62)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(scaleText, bx + 2, by - 4);
      ctx.restore();
    }

    ctx.restore();
    return { view, compiled };
  }

  function render2DOverlay(canvas, scene, state, view, cssW, cssH, dpr, { light = false, hover2D = null, isCapture = false, clear = true } = {}) {
    if (!view) return;
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));
    if (clear) {
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    if (clear) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pw, ph);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { baseScale, cx, cy, toScreen, toWorld, isThumb } = view;
    const hoveredPart = (!isCapture && !state.dragging && hover2D && hover2D.part >= 0 && state.tool !== 'measure' && !state.selectedParts.has(hover2D.part))
      ? hover2D.part
      : -1;

    // 1. Hovered-part highlight (draws only hovered part's visible cached Path2Ds — zero static redraw)
    if (hoveredPart >= 0 && !state.hiddenParts?.has(hoveredPart)) {
      const compiled = compile2DScene(scene);
      const [wx0, wy1] = toWorld(0, 0);
      const [wx1, wy0] = toWorld(cssW, cssH);
      const minX = Math.min(wx0, wx1), maxX = Math.max(wx0, wx1);
      const minY = Math.min(wy0, wy1), maxY = Math.max(wy0, wy1);
      const defaultLineW = isThumb ? 1.0 : Math.min(1.75, Math.max(0.85, 1.05 + Math.log2(Math.max(1, state.zoom)) * 0.14));
      const s = baseScale / compiled.norm;
      const invBaseScale16 = 16 / Math.max(1e-9, baseScale);
      const dashCache = new Map();

      ctx.save();
      ctx.setTransform(s * dpr, 0, 0, -s * dpr, cx * dpr, cy * dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (compiled.hasClear && compiled.clearRuns?.length) {
        let curDashKey = '';
        for (let i = 0; i < compiled.clearRuns.length; i++) {
          const run = compiled.clearRuns[i];
          if (run.clear || run.part !== hoveredPart) continue;
          const pad = run.maxWorldWidth * 0.5 + invBaseScale16;
          if (run.maxX < minX - pad || run.minX > maxX + pad || run.maxY < minY - pad || run.minY > maxY + pad) continue;
          if (run.kind === 'fill') {
            ctx.fillStyle = adapt2DColor(run.rawColor, light);
            ctx.globalAlpha = 0.22;
            ctx.fill(run.path, run.fillRule);
          } else {
            const lwCss = run.worldWidth > 0 ? Math.max(defaultLineW, Math.min(MAX_2D_STROKE_PX, run.worldWidth * baseScale)) : defaultLineW;
            ctx.strokeStyle = adapt2DColor(run.rawColor, light);
            ctx.lineWidth = (lwCss + 0.9) / s;
            ctx.globalAlpha = 1;
            if (run.dashKey !== curDashKey) {
              ctx.setLineDash(scaledDashForCTM(run.dash, run.dashKey, s, dashCache));
              curDashKey = run.dashKey;
            }
            ctx.stroke(run.path);
          }
        }
        if (curDashKey) ctx.setLineDash([]);
      } else {
        let curDashKey = '';
        for (let ci = 0; ci < compiled.chunks.length; ci++) {
          const ch = compiled.chunks[ci];
          const pad = ch.maxWorldWidth * 0.5 + invBaseScale16;
          if (ch.maxX < minX - pad || ch.minX > maxX + pad || ch.maxY < minY - pad || ch.minY > maxY + pad) continue;
          for (let bi = 0; bi < ch.fillBatches.length; bi++) {
            const b = ch.fillBatches[bi];
            if (b.part !== hoveredPart) continue;
            ctx.fillStyle = adapt2DColor(b.rawColor, light);
            ctx.globalAlpha = 0.16;
            ctx.fill(b.path, b.fillRule);
          }
          for (let bi = 0; bi < ch.edgeBatches.length; bi++) {
            const b = ch.edgeBatches[bi];
            if (b.part !== hoveredPart) continue;
            const lwCss = b.worldWidth > 0 ? Math.max(defaultLineW, Math.min(MAX_2D_STROKE_PX, b.worldWidth * baseScale)) : defaultLineW;
            ctx.strokeStyle = adapt2DColor(b.rawColor, light);
            ctx.lineWidth = (lwCss + 0.9) / s;
            ctx.globalAlpha = 1;
            if (b.dashKey !== curDashKey) {
              ctx.setLineDash(scaledDashForCTM(b.dash, b.dashKey, s, dashCache));
              curDashKey = b.dashKey;
            }
            ctx.stroke(b.path);
          }
        }
        if (curDashKey) ctx.setLineDash([]);
      }
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
    }

    // 2. Render 2D Measurements + live measure rubber-band & snap reticle
    const displayUnit = state.measureUnit || scene.unit || 'mm';
    for (const m of state.measurements || []) {
      if (!m.p1 || !m.p2) continue;
      const [ax, ay] = toScreen(m.p1[0], m.p1[1]);
      const [bx, by] = toScreen(m.p2[0], m.p2[1]);
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * 5, ny = (dx / len) * 5;
      ctx.save();
      ctx.strokeStyle = '#ff6a38';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.moveTo(ax - nx, ay - ny); ctx.lineTo(ax + nx, ay + ny);
      ctx.moveTo(bx - nx, by - ny); ctx.lineTo(bx + nx, by + ny);
      ctx.stroke();
      ctx.fillStyle = '#ff6a38';
      ctx.beginPath(); ctx.arc(ax, ay, 2.6, 0, Math.PI * 2); ctx.arc(bx, by, 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      draw2DMeasurePill(ctx, (ax + bx) / 2, (ay + by) / 2 - 12, formatMeasureValue(m, scene.unit || 'mm', displayUnit), light, true);
    }

    if (!isCapture && state.tool === 'measure') {
      const snap = hover2D?.snap;
      if (state.measurePickA) {
        const [ax, ay] = toScreen(state.measurePickA[0], state.measurePickA[1]);
        const bx = snap ? snap.sx : (hover2D?.sx ?? ax);
        const by = snap ? snap.sy : (hover2D?.sy ?? ay);
        const wx = snap ? snap.wx : (hover2D?.wx ?? state.measurePickA[0]);
        const wy = snap ? snap.wy : (hover2D?.wy ?? state.measurePickA[1]);
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath(); ctx.arc(ax, ay, 3, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        const dist = Math.hypot(wx - state.measurePickA[0], wy - state.measurePickA[1]);
        if (dist > 1e-6) {
          draw2DMeasurePill(ctx, (ax + bx) / 2, (ay + by) / 2 - 12, formatMeasureValue({ kind: 'distance', value: dist }, scene.unit || 'mm', displayUnit), light, false);
        }
      }
      if (snap) {
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        if (snap.kind === 'center') {
          ctx.beginPath(); ctx.arc(snap.sx, snap.sy, 5.5, 0, Math.PI * 2); ctx.stroke();
        } else {
          ctx.strokeRect(snap.sx - 4.5, snap.sy - 4.5, 9, 9);
        }
        ctx.restore();
      }
    }

    // 3. Highlight region boxes
    for (const box of state.regions || []) {
      const rx = Math.min(box.x0, box.x1) * cssW, ry = Math.min(box.y0, box.y1) * cssH;
      const rw = Math.abs(box.x1 - box.x0) * cssW, rh = Math.abs(box.y1 - box.y0) * cssH;
      if (rw < 4 || rh < 4) continue;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 106, 56, 0.14)'; ctx.strokeStyle = '#ff6a38';
      ctx.lineWidth = 1.75; ctx.setLineDash([5, 3]);
      ctx.fillRect(rx, ry, rw, rh); ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }

    // 4. Hover coordinate & layer readout (bottom-right)
    if (!isThumb && !isCapture && cssW >= 240 && cssH >= 150 && hover2D && Number.isFinite(hover2D.wx)) {
      const coord = `${hover2D.wx.toFixed(2)}, ${hover2D.wy.toFixed(2)} ${scene.unit || 'mm'}`;
      const layerLabel = hover2D.part >= 0 && scene.parts[hover2D.part] ? ` · ${scene.parts[hover2D.part].name}` : '';
      const txt = `${coord}${layerLabel}`;
      ctx.save();
      ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(txt).width + 12;
      const px = cssW - tw - 10, py = cssH - 26;
      ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.84)' : 'rgba(16, 19, 28, 0.78)';
      ctx.strokeStyle = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(px, py, tw, 18, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = light ? '#1e293b' : '#cbd5e1';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, px + 6, py + 9.5);
      ctx.restore();
    }

    ctx.restore();
  }

  function render2DScene(canvas, scene, state, cssW, cssH, dpr, { light = false, previewImg = null, hover2D = null, isCapture = false } = {}) {
    const res = render2DStatic(canvas, scene, state, cssW, cssH, dpr, { light, previewImg });
    if (res.view) {
      render2DOverlay(canvas, scene, state, res.view, cssW, cssH, dpr, { light, hover2D, isCapture, clear: false });
    }
    return { view: res.view };
  }

  const BLENDER_RENDER_EXT_RE = /\.(blend|glb|gltf|stl|obj|ply|fbx|usd|usda|usdc|usdz)$/i;
  const BLENDER_STYLE_LABELS = {
    scene: 'Scene',
    daylight_editorial: 'Daylight',
    keyshot_clean: 'KeyShot',
    obsidian_macro: 'Obsidian',
    warm_tabletop: 'Tabletop',
  };

  interface CadFirstFrameDetails {
    renderer: string;
    triangles: number;
    widthCssPx: number;
    heightCssPx: number;
    devicePixelRatio: number;
  }

  type CadFirstFrameSample = CadFirstFrameDetails & {
    scenePromiseReused: boolean;
    sceneAvailableMs: number;
    viewportReadyMs: number;
    frameStartMs: number;
    firstSubmissionMs: number;
    frameWorkMs: number;
  };

  // Diagnostic clock, opt-in and read-only. Relative to loadScene, not the host's previewFile request.
  // Submission is a renderer CPU milestone; it does not wait on GPU completion or actual screen paint.
  function createCadFirstFrameTiming(now: () => number, publish: (sample: CadFirstFrameSample) => void) {
    const start = now();
    let sceneAt: number | null = null;
    let viewportAt: number | null = null;
    let sent = false;
    let reused = false;
    return {
      sceneCacheLookup(value: boolean) { reused = value; },
      sceneAvailable() { if (sceneAt === null) sceneAt = now(); },
      viewportReady() { if (sceneAt !== null && viewportAt === null) viewportAt = now(); },
      beginFrame() { return !sent && viewportAt !== null ? now() : null; },
      finishFrame(frameStart: number | null | undefined, details: CadFirstFrameDetails) {
        if (sent || sceneAt === null || viewportAt === null || frameStart == null || frameStart < viewportAt) return;
        const submittedAt = now();
        if (submittedAt < frameStart) return;
        sent = true;
        publish({
          ...details, scenePromiseReused: reused,
          sceneAvailableMs: sceneAt - start, viewportReadyMs: viewportAt - start,
          frameStartMs: frameStart - start, firstSubmissionMs: submittedAt - start,
          frameWorkMs: submittedAt - frameStart,
        });
      },
    };
  }

  // ---------- Viewport Widget ----------
  const PROFILE_ICONS = {
    engineering: cadSvg('<path d="M8 1.9l5.2 3v6.2L8 14.1l-5.2-3V4.9z"/><path d="M2.8 4.9L8 7.9l5.2-3M8 7.9v6.2"/>'),
    lookdev: CAD_ICONS.pbr,
    print: CAD_ICONS.layers,
    spatial: CAD_ICONS.points,
    machine: CAD_ICONS.program,
  };

  function createViewport({ uri, name, filePath = '', formatOverride = '', size, compact = false, autoCenter = false, initialCamera = null, sourceHint = '', meshTolerance = 0, onMarkup, onAttachView, onAnswerSelection, onBlenderRender, onOpenSlicer = null }) {
    const hooks = { onMarkup, onAttachView, onAnswerSelection, onBlenderRender, onOpenSlicer };
    const sourcePath = filePath || '';
    const storeKey = sourcePath || name || '';
    const isBlendFile = /\.blend$/i.test(sourcePath || name || '');
    const canBlenderRender = () => Boolean(hooks.onBlenderRender && sourcePath && BLENDER_RENDER_EXT_RE.test(sourcePath));
    const root = el('div', `cad-viewport is-loading${compact ? ' is-compact' : ''}`);
    const stage = el('div', 'cad-stage is-loading');
    const canvas = document.createElement('canvas');
    canvas.className = 'cad-canvas';
    canvas.setAttribute('aria-label', `Interactive CAD preview of ${name}`);
    const overlay = document.createElement('canvas');
    overlay.className = 'cad-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    // WebGL2 layer for passes the WebGPU backend does not have; the main canvas keeps all input.
    const surfaceCanvas = document.createElement('canvas');
    surfaceCanvas.className = 'cad-surface-canvas';
    surfaceCanvas.setAttribute('aria-hidden', 'true');
    surfaceCanvas.hidden = true;
    const status = el('div', 'cad-status is-loading', 'Loading CAD model…');

    const hud = el('div', 'cad-hud');
    const hudTopLeft = el('div', 'cad-hud-group cad-hud-left');
    const assemblySlot = el('div', 'cad-assembly-slot');
    const hudLeft = el('div', 'cad-hud-group cad-hud-seg');
    hudLeft.hidden = true;
    hudTopLeft.append(assemblySlot, hudLeft);
    const hudRight = el('div', 'cad-hud-group');
    hud.append(hudTopLeft, hudRight);

    const toolDrawer = el('div', 'cad-tool-drawer');
    toolDrawer.hidden = true;

    const assemblyMenu = el('div', 'cad-assembly-menu');
    assemblyMenu.hidden = true;
    assemblyMenu.setAttribute('role', 'menu');

    const noteBadge = el('div', 'cad-note-badge');
    noteBadge.hidden = true;

    const selActions = el('div', 'cad-sel-actions');
    selActions.hidden = true;
    const attachViewBtn = el('button', 'cad-attach-btn', 'Attach 3D view');
    attachViewBtn.type = 'button';
    attachViewBtn.hidden = true;
    const askBtn = el('button', 'cad-ask-btn', 'Ask about selection');
    askBtn.type = 'button';
    const clearBtn = el('button', 'cad-clear-btn', 'Clear');
    clearBtn.type = 'button';
    selActions.append(attachViewBtn, askBtn, clearBtn);

    const blenderLayer = el('div', 'cad-blender-layer');
    blenderLayer.hidden = true;
    const blenderImg = document.createElement('img');
    blenderImg.className = 'cad-blender-img';
    blenderImg.alt = `Blender Cycles render of ${name}`;
    blenderImg.draggable = false;
    const blenderDivider = el('div', 'cad-blender-divider');
    blenderDivider.hidden = true;
    blenderDivider.setAttribute('role', 'slider');
    blenderDivider.setAttribute('aria-label', 'Compare 3D viewport and Blender Cycles render');
    blenderDivider.setAttribute('aria-valuemin', '5');
    blenderDivider.setAttribute('aria-valuemax', '95');
    blenderDivider.setAttribute('aria-valuenow', '50');
    blenderDivider.tabIndex = 0;
    blenderDivider.innerHTML = '<span class="cad-blender-handle" aria-hidden="true"></span>';
    const blenderBadgeLeft = el('span', 'cad-blender-tag is-left', '3D');
    const blenderBadgeRight = el('span', 'cad-blender-tag is-right', 'Cycles');
    blenderLayer.append(blenderImg, blenderDivider, blenderBadgeLeft, blenderBadgeRight);

    // Split view against the previous revision of the file
    const compareLayer = el('div', 'cad-compare-layer');
    compareLayer.hidden = true;
    const compareCanvas = document.createElement('canvas');
    compareCanvas.className = 'cad-compare-canvas';
    const compareDivider = el('div', 'cad-compare-divider');
    compareDivider.setAttribute('role', 'slider');
    compareDivider.setAttribute('aria-label', 'Compare the previous and current version');
    compareDivider.setAttribute('aria-valuemin', '5');
    compareDivider.setAttribute('aria-valuemax', '95');
    compareDivider.tabIndex = 0;
    compareDivider.innerHTML = '<span class="cad-blender-handle" aria-hidden="true"></span>';
    const compareTags = [el('span', 'cad-compare-tag is-left', 'Before'), el('span', 'cad-compare-tag is-right', 'After')];
    compareLayer.append(compareCanvas, compareDivider, ...compareTags);

    const profileSlot = el('div', 'cad-profile');
    profileSlot.hidden = true;
    const blenderBar = el('div', 'cad-blender-bar');
    blenderBar.hidden = true;

    stage.append(canvas, surfaceCanvas, compareLayer, overlay, blenderLayer, status, hud, toolDrawer, assemblyMenu, noteBadge, selActions, profileSlot, blenderBar);
    root.tabIndex = 0;
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', `CAD preview of ${name}. Arrow keys move the view, plus and minus zoom, Home resets.`);
    root.append(stage);
    root.addEventListener('pointerdown', () => { activeKeyboardViewport = root; }, true);
    root.addEventListener('focusin', () => { activeKeyboardViewport = root; });

    const initRenderMode = typeof initialCamera?.renderMode === 'string' && initialCamera.renderMode ? initialCamera.renderMode : 'studio';
    const state = {
      yaw: Number.isFinite(initialCamera?.yaw) ? initialCamera.yaw : PRESET_VIEWS.iso.yaw,
      pitch: Number.isFinite(initialCamera?.pitch) ? initialCamera.pitch : PRESET_VIEWS.iso.pitch,
      zoom: Number.isFinite(initialCamera?.zoom) && initialCamera.zoom > 0 ? initialCamera.zoom : 1,
      panX: Number.isFinite(initialCamera?.panX) ? initialCamera.panX : 0,
      panY: Number.isFinite(initialCamera?.panY) ? initialCamera.panY : 0,
      renderMode: initRenderMode,
      projection: normProjection(initialCamera?.projection) || savedProjectionForStyle(initRenderMode),
      upAxis: initialCamera?.upAxis ? normUpAxis(initialCamera.upAxis) : defaultUpAxis(),
      orientation: { source: 'global-default', program: null, reason: '', confidence: 0 } as CadOrientationState,
      userOrbited: false,
      tool: 'orbit', // 'orbit' | 'brush' | 'fill' | 'eraser' | 'measure'
      regionTool: false,
      dragging: false,
      selectedParts: new Set<number>(),
      hiddenParts: new Set<number>(),
      regions: [] as any[],
      paintColor: PAINT_SWATCHES[0].hex,
      brushRatio: 0.028,
      smartFillAngle: 15,
      edgeDetection: true,
      fillPaint: null as any,
      fillPreview: null as any,
      fillPreviewVersion: 0,
      paintVersion: 0,
      brushStrokes: [] as any[],
      decalVersion: 0,
      filledFaces: [] as any[],
      undoStack: [] as any[],
      redoStack: [] as any[],
      measurements: [] as any[],
      measurePickA: null as any,
      measureUnit: 'mm',
      reviewPoint: null as any,
      panel: null as string | null, // 'section' | 'explode' controls drawer
      section: { on: false, axis: 'y', sign: 1, offset: 0, ready: false, plane: null } as CadSectionState,
      explode: { on: false, axis: '', amount: 1 },
      explodeOffsets: null as Float32Array | null,
      explodeVersion: 0,
      explodeShadowVersion: 0,
      explodeShadows: null as any,
      frame: null as any,
      profile: 'engineering',
      profileAuto: true,
      look: { channel: 'lit', matcap: 'clay', environment: 'studio', lightYaw: 0, exposure: 1, wire: false, ...(initialCamera?.look || {}) } as Record<string, any>,
      points: { size: 2, budget: 1, splatScale: 1, asPoints: false },
      cloudColors: null as Uint8Array | null,
      analysis: null as any, // heatmap or diff result; its colours sit under the user's own paint
      displayPaint: null as Float32Array | null,
      spots: null as number[][] | null,
      healthLines: null as Float32Array | null,
      ghost: null as Float32Array | null,
      bedLines: null as Float32Array | null,
      massCenter: null as number[] | null,
      material: '',
      pose: null as any,
      physicsActive: false,
      motion: null as any,
      turntable: false,
      sceneCamera: null as any,
      previous: null as any,
      compare: null as string | null, // 'diff' | 'split'
      compareSplit: 50,
      blender: {
        style: isBlendFile ? 'scene' : 'daylight_editorial',
        quality: 'draft',
        busy: false,
        uri: '',
        meta: null as any,
        error: '',
        view: 'render', // 'render' | 'split' | '3d'
        splitPct: 50,
        controller: null as AbortController | null,
      },
    };

    let scene = null;
    let defaultFocusFrame: any = null;
    const zoomBounds = () => {
      const focusR = Math.max(1e-4, state.frame?.radius || scene?.bounds?.radius || 1);
      const sceneR = Math.max(focusR, scene?.bounds?.radius || focusR);
      return { minZoom: Math.max(0.002, Math.min(0.2, 0.45 / Math.max(1, sceneR / focusR))), maxZoom: 120 };
    };
    let previewImg = null;
    let webGpuCtx = null;
    let glRenderer = null;
    let surfaceRenderer = null;
    let compareRenderer = null;
    let panels = null;
    let timeline = null;
    let program = null; // playback and panel of a G-code file
    let buildPanel = null;
    let physicsPanel = null;
    let displayPaintFor = null, displayPaintVersion = -1, cloudPaintVersion = 0;
    let readout = null, readoutTimer = 0;
    let lastCam = null;
    let last2DHit = { view: null };
    let last2DStaticKey = '';
    let last2DStaticDrawCount = 0;
    const scratch2D = { canvas: null, ctx: null, pw: 0, ph: 0 };
    const gesture2D = { canvas: null, ctx: null, pw: 0, ph: 0, view: null, baseKey: '', timer: 0, lastRenderMs: 0, active: false };
    let hover2D = null;
    let gizmoHits = null;
    let hoverAxis = '';
    let hoverHit = null;
    let hoverFeature = null;
    let fillPointer = null;
    let fillHover = null;
    let fillPreviewScratch = null;
    let assemblyBtn = null;
    let assemblyCountEl = null;
    let partCtxMenu = null;
    let syncPartVisibilityUi = () => {};
    let anim = null;
    let explodeAnim = null;
    let viewBtns: Record<string, HTMLButtonElement> = {};
    let disposed = false;
    let raf = 0;
    const canvasSize = { w: 0, h: 0 };

    const isLight = () => document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');

    let ensureAssemblyMenu: (() => void) | null = null;
    const setAssemblyOpen = (open) => {
      if (open && ensureAssemblyMenu) {
        const build = ensureAssemblyMenu;
        ensureAssemblyMenu = null;
        build();
      }
      assemblyMenu.hidden = !open;
      if (open) {
        const stageRect = stage.getBoundingClientRect();
        const anchorRect = (assemblyBtn || hudTopLeft).getBoundingClientRect();
        const relTop = stageRect.height > 0 && anchorRect.height > 0
          ? Math.round(anchorRect.bottom - stageRect.top + 6)
          : Math.max(44, (hud.offsetTop || 10) + 34);
        assemblyMenu.style.top = `${Math.max(40, relTop)}px`;
      }
      if (assemblyBtn) {
        assemblyBtn.setAttribute('aria-expanded', String(open));
        assemblyBtn.classList.toggle('is-open', open);
      }
    };

    const captureUndoSnapshot = (reuseList = state.undoStack) => {
      const prev = reuseList[reuseList.length - 1];
      const fillPaint = state.fillPaint
        ? (prev && prev.paintVersion === state.paintVersion && prev.fillPaint ? prev.fillPaint : new Float32Array(state.fillPaint))
        : null;
      return {
        fillPaint,
        paintVersion: state.paintVersion,
        brushStrokes: state.brushStrokes.slice(),
        filledFaces: state.filledFaces.slice(),
        measurements: state.measurements.slice(),
        measurePickA: state.measurePickA,
        regions: state.regions.map((r) => ({ ...r })),
        hiddenParts: new Set(state.hiddenParts),
      };
    };

    const pushUndo = () => {
      state.undoStack.push(captureUndoSnapshot(state.undoStack));
      if (state.undoStack.length > 40) state.undoStack.shift();
      state.redoStack.length = 0;
    };

    const ensureFillPaint = () => {
      if (!state.fillPaint && scene?.mode === '3d') {
        state.fillPaint = new Float32Array(Math.max(1, scene.triParts.length * 3) * 4);
      }
      return state.fillPaint;
    };

    const applyUndoSnapshot = (snap) => {
      if (!snap) return;
      if (snap.fillPaint) {
        if (state.fillPaint && state.fillPaint.length === snap.fillPaint.length) state.fillPaint.set(snap.fillPaint);
        else state.fillPaint = new Float32Array(snap.fillPaint);
      } else if (state.fillPaint) {
        state.fillPaint.fill(0);
      }
      state.brushStrokes = snap.brushStrokes.slice();
      state.filledFaces = snap.filledFaces.slice();
      state.measurements = snap.measurements.slice();
      state.measurePickA = snap.measurePickA;
      state.regions = snap.regions.map((r) => ({ ...r }));
      state.hiddenParts = new Set(snap.hiddenParts);
      state.paintVersion += 1;
      state.decalVersion += 1;
      fillHover = null;
      state.fillPreview = null;
      syncPartVisibilityUi();
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const performUndo = () => {
      if (!state.undoStack.length) {
        if (state.measurePickA) {
          state.measurePickA = null;
          buildToolDrawer();
          schedule();
          return true;
        }
        return false;
      }
      state.redoStack.push(captureUndoSnapshot(state.redoStack));
      if (state.redoStack.length > 40) state.redoStack.shift();
      applyUndoSnapshot(state.undoStack.pop());
      return true;
    };

    const performRedo = () => {
      if (!state.redoStack.length) return false;
      state.undoStack.push(captureUndoSnapshot(state.undoStack));
      if (state.undoStack.length > 40) state.undoStack.shift();
      applyUndoSnapshot(state.redoStack.pop());
      return true;
    };

    const hasAnnotations = () => state.brushStrokes.length > 0 || state.filledFaces.length > 0 || state.measurements.length > 0;

    const syncSelectionUi = () => {
      assemblyMenu.querySelectorAll<HTMLElement>('.cad-part-chip').forEach((chip) => {
        chip.setAttribute('aria-pressed', String(state.selectedParts.has(Number(chip.dataset.part))));
      });
      assemblyMenu.querySelectorAll<HTMLElement>('.cad-tree-group-btn').forEach((btn) => {
        const ids = (btn.dataset.parts || '').split(',').filter(Boolean).map(Number);
        const selCnt = ids.filter((id) => state.selectedParts.has(id)).length;
        btn.setAttribute('aria-pressed', String(ids.length > 0 && selCnt === ids.length));
        btn.classList.toggle('is-partial', selCnt > 0 && selCnt < ids.length);
      });
      if (assemblyBtn && assemblyCountEl && scene) {
        const total = scene.parts.length;
        const sel = state.selectedParts.size;
        assemblyCountEl.textContent = sel > 0 ? `${sel}/${total}` : String(total);
        assemblyBtn.classList.toggle('has-selection', sel > 0);
      }
      const annCount = state.brushStrokes.length + state.filledFaces.length + state.measurements.length;
      const count = state.selectedParts.size + state.regions.length + annCount;
      selActions.hidden = count === 0;
      noteBadge.hidden = !scene?.stats?.note || count > 0;
      attachViewBtn.hidden = !(hooks.onAttachView && annCount > 0);
      attachViewBtn.textContent = scene?.mode === '2d' ? 'Attach 2D view' : 'Attach 3D view';
      if (count > 0) {
        const bits = [];
        if (state.selectedParts.size) bits.push(`${state.selectedParts.size} ${scene?.mode === '2d' ? 'layer' : 'part'}${state.selectedParts.size === 1 ? '' : 's'}`);
        if (state.brushStrokes.length || state.filledFaces.length) bits.push('3D paint');
        if (state.measurements.length) bits.push(`${state.measurements.length} meas.`);
        if (state.regions.length) bits.push(`${state.regions.length} area`);
        askBtn.textContent = `Ask about ${bits.join(' + ')}`;
      }
    };

    let lastExplodeShadowAt = 0;
    const explodeChanged = (throttleShadow = false) => {
      state.explodeVersion += 1;
      const now = performance.now();
      if (!throttleShadow || now - lastExplodeShadowAt >= 90) {
        state.explodeShadowVersion = state.explodeVersion;
        lastExplodeShadowAt = now;
      }
      const o = state.explodeOffsets;
      state.frame = o ? explodedFrame(scene, o, state.hiddenParts) : defaultFocusFrame;
    };

    const profileDef = () => window.cadAnalysis?.PROFILES[state.profile] || null;
    const projectionFor = (mode) => normProjection(styleProjectionsMap()[mode]) || (isLineMode(mode) ? 'isometric' : profileDef()?.projection || defaultProjectionForStyle(mode));
    const needsWebGL = () => Boolean(window.cadLookdev?.needsSurface(scene, state) || state.bedLines || (state.section.on && state.projection === 'isometric'));

    /** Analysis colours with the user's own paint on top. */
    const syncDisplayPaint = () => {
      const base = state.analysis?.paint;
      if (!base) { state.displayPaint = null; displayPaintFor = null; return; }
      if (displayPaintFor === base && displayPaintVersion === state.paintVersion) return;
      displayPaintFor = base; displayPaintVersion = state.paintVersion;
      if (!state.filledFaces.length || !state.fillPaint) { state.displayPaint = base; return; }
      const out = new Float32Array(base), own = state.fillPaint;
      for (let o = 0; o < own.length; o += 4) if (own[o + 3] > 0.5) { out[o] = own[o]; out[o + 1] = own[o + 1]; out[o + 2] = own[o + 2]; out[o + 3] = own[o + 3]; }
      state.displayPaint = out;
    };

    // Clouds have no surface to put decals on: strokes tint the points themselves.
    const tintCloud = (a, b, radius, rgb) => {
      const { positions: P, count, colors } = scene.cloud, out = state.cloudColors || new Uint8Array(colors);
      const ab = sub3(b, a), len2 = Math.max(1e-12, dot3(ab, ab)), r2 = radius * radius, c = rgb.map((v) => Math.round(v * 255));
      for (let i = 0; i < count; i++) {
        const x = P[i * 3] - a[0], y = P[i * 3 + 1] - a[1], z = P[i * 3 + 2] - a[2];
        const t = Math.max(0, Math.min(1, (x * ab[0] + y * ab[1] + z * ab[2]) / len2)), dx = x - ab[0] * t, dy = y - ab[1] * t, dz = z - ab[2] * t;
        if (dx * dx + dy * dy + dz * dz <= r2) { out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; }
      }
      state.cloudColors = out.subarray(0); // a new view tells the renderer to upload again
    };
    const stamp = (stroke, a, b, rgb) => {
      if (a.triIdx < 0 || b.triIdx < 0) {
        if (scene.cloud) { tintCloud(a.point, b.point, stroke.radius, rgb); cloudPaintVersion = state.decalVersion + 1; }
        return;
      }
      stampBrushSegment(scene, a, b, stroke.radius, rgb, stroke.pos, stroke.norm, stroke.ao, stroke.col, stroke.group);
    };
    const syncCloudPaint = () => {
      if (!scene.cloud || cloudPaintVersion === state.decalVersion) return;
      cloudPaintVersion = state.decalVersion;
      state.cloudColors = null;
      for (const s of state.brushStrokes) if (!s.pos.length) s.points.forEach((p, i) => tintCloud(s.points[Math.max(0, i - 1)], p, s.radius, hexToRgb01(s.color)));
    };

    let lastCompareTagW = -1, lastCompareTagH = -1, compareWasOn = false;
    /** The previous revision under the current camera, for the split view. */
    const drawPrevious = (w, h, dpr, light) => {
      const on = Boolean(state.compare === 'split' && state.previous);
      compareLayer.hidden = !on;
      if (!on) { compareWasOn = false; return; }
      compareRenderer ||= createWebGLRenderer(compareCanvas);
      compareRenderer?.render(state.previous, previousState(), w, h, dpr, light);
      if (!compareWasOn || lastCompareTagW !== w || lastCompareTagH !== h) {
        compareWasOn = true; lastCompareTagW = w; lastCompareTagH = h;
        const tagTop = `${Math.max(44, (hud.offsetTop || 10) + (hud.offsetHeight || 28) + 8)}px`;
        for (const tag of compareTags) tag.style.top = tagTop;
      }
    };
    const previousState = () => ({
      ...state, frame: state.frame || { center: scene.bounds.center, radius: scene.bounds.radius }, fillPaint: null, fillPreview: null, displayPaint: null, brushStrokes: [], paintVersion: 0, decalVersion: 0,
      selectedParts: new Set(), hiddenParts: new Set(), explodeOffsets: null, explodeShadows: null, pose: null, ghost: null, healthLines: null, cloudColors: null,
      ...timeline?.previous(state.previous),
    });
    const setCompareSplit = (pct) => {
      state.compareSplit = Math.max(5, Math.min(95, Math.round(pct)));
      compareCanvas.style.clipPath = `inset(0 ${100 - state.compareSplit}% 0 0)`;
      compareDivider.style.left = `${state.compareSplit}%`;
      compareDivider.setAttribute('aria-valuenow', String(state.compareSplit));
    };

    // Perspective leans a long part towards its nearer end, which reads as off-centre in a large window. Until the user
    // pans or zooms, hold the outline in the middle. Orbiting hands the shift back so the part turns around its own centre.
    let home: { yaw: number | null; pitch: number; panX: number; panY: number; key: string; shift: number[] } | null =
      autoCenter && state.zoom === 1 && !state.panX && !state.panY ? { yaw: null, pitch: 0, panX: 0, panY: 0, key: '', shift: [0, 0] } : null;
    const centreShift = (yaw, pitch, w, h) => {
      const view = { ...state, yaw, pitch, zoom: 1, panX: 0, panY: 0, sceneCamera: null }, pos = scene.positions, count = pos ? Math.floor(pos.length / 3) : 0;
      if (!count) return [0, 0];
      const focusParts = state.frame?.focusParts?.size ? state.frame.focusParts : null;
      const triParts = scene.triParts;
      const step = Math.max(1, Math.floor(count / 20000));
      for (let pass = 0; pass < 2; pass++) { // panning moves near points more than far ones, so settle it once
        const cam = computeCamera(scene, view, w, h);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, seen = 0;
        for (let i = 0; i < count; i += step) {
          if (focusParts && triParts && !focusParts.has(triParts[Math.floor(i / 3)])) continue;
          const p = projectToScreen([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], cam, w, h);
          if (!p) { if (focusParts) continue; return [0, 0]; }
          seen++;
          if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
        }
        if (!seen) return [0, 0];
        view.panX += w / 2 - (x0 + x1) / 2; view.panY += h / 2 - (y0 + y1) / 2;
      }
      return [view.panX, view.panY];
    };
    const holdCentre = (w, h, isCompact) => {
      if (!home || anim || state.sceneCamera || scene.mode !== '3d') return;
      if (Math.abs(state.zoom - 1) > 1e-6 || Math.hypot(state.panX - home.panX, state.panY - home.panY) > 0.01) { home = null; return; }
      if (isCompact || home.yaw === null) { home.yaw = state.yaw; home.pitch = state.pitch; }
      const keep = isCompact ? 0 : Math.max(0, 1 - Math.hypot(state.yaw - home.yaw, state.pitch - home.pitch) / 0.7);
      const key = [w, h, home.yaw, home.pitch, state.projection, state.upAxis].join();
      if (keep && key !== home.key) { home.shift = centreShift(home.yaw, home.pitch, w, h); home.key = key; }
      state.panX = home.panX = home.shift[0] * keep; state.panY = home.panY = home.shift[1] * keep;
    };

    let firstFrameTiming: ReturnType<typeof createCadFirstFrameTiming> | undefined;
    const draw = () => {
      raf = 0;
      if (disposed || !scene || filming) return;
      let more = false;
      if (anim) {
        const t = Math.min(1, (performance.now() - anim.t0) / anim.dur);
        const e = 1 - Math.pow(1 - t, 3);
        state.yaw = anim.from.yaw + (anim.to.yaw - anim.from.yaw) * e;
        state.pitch = anim.from.pitch + (anim.to.pitch - anim.from.pitch) * e;
        state.zoom = anim.from.zoom + (anim.to.zoom - anim.from.zoom) * e;
        state.panX = anim.from.panX + (anim.to.panX - anim.from.panX) * e;
        state.panY = anim.from.panY + (anim.to.panY - anim.from.panY) * e;
        if (t >= 1) anim = null;
        else more = true;
      }
      if (explodeAnim) {
        const t = Math.min(1, (performance.now() - explodeAnim.t0) / explodeAnim.dur);
        // Explosions burst out and settle; collapsing eases both ends so parts click back together.
        const e = explodeAnim.collapse ? (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2) : 1 - Math.pow(1 - t, 4);
        const { from, to } = explodeAnim;
        const out = state.explodeOffsets?.length === to.length ? state.explodeOffsets : new Float32Array(to.length);
        for (let i = 0; i < to.length; i++) out[i] = from[i] + (to[i] - from[i]) * e;
        state.explodeOffsets = out;
        const finished = t >= 1;
        if (finished) {
          if (explodeAnim.collapse) state.explodeOffsets = null;
          explodeAnim = null;
        } else more = true;
        explodeChanged(!finished);
      }
      let rw = canvasSize.w, rh = canvasSize.h;
      if (rw <= 0 || rh <= 0) {
        const rect = canvas.getBoundingClientRect();
        rw = rect.width; rh = rect.height;
      }
      if (panels && rw > 0 && panels.tick(performance.now())) more = true;
      if (physicsPanel && rw > 0 && physicsPanel.tick(performance.now())) more = true;
      if (timeline && rw > 0 && timeline.tick(performance.now())) more = true;
      if (state.motion) state.motion.path = timeline?.path() || null;
      if (more && !raf) raf = requestAnimationFrame(draw);
      const isCompact = root.classList.contains('is-compact');
      const w = Math.max(160, Math.round(rw || (isCompact ? 420 : 780)));
      const h = Math.max(140, Math.round(rh || (isCompact ? 250 : 480)));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const light = isLight();

      if (scene.mode === '3d') {
        holdCentre(w, h, isCompact);
        // Use the existing layout read; do not time hidden or detached frames.
        const firstFrameStart = firstFrameTiming && root.isConnected && rw > 0 && rh > 0
          ? firstFrameTiming.beginFrame() : null;
        const surfaceNeeded = needsWebGL();
        if (!glRenderer) {
          if (surfaceNeeded) webGpuCtx = null; // no reason to start on WebGPU and stack a second canvas
          glRenderer = (webGpuCtx ? createWebGPURenderer(canvas, webGpuCtx) : null) || createWebGLRenderer(canvas);
          syncViewButtons();
        }
        if (glRenderer) {
          syncDisplayPaint();
          syncCloudPaint();
          updateFillPreview(w, h);
          const onSurface = surfaceNeeded && glRenderer.isWebGPU;
          if (onSurface) surfaceRenderer ||= createWebGLRenderer(surfaceCanvas);
          const renderer = onSurface && surfaceRenderer ? surfaceRenderer : glRenderer;
          if (surfaceCanvas.hidden === (renderer === surfaceRenderer)) { surfaceCanvas.hidden = renderer !== surfaceRenderer; syncViewButtons(); }
          lastCam = renderer.render(scene, state, w, h, dpr, light);
          drawPrevious(w, h, dpr, light);
          gizmoHits = draw3DOverlay(overlay, scene, state, lastCam, w, h, dpr, { light: light || isLineMode(state.renderMode), hoverAxis, hoverHit, hoverFeature, readout });
          overlay.hidden = false;
          if (firstFrameTiming && firstFrameStart !== null) {
            firstFrameTiming.finishFrame(firstFrameStart, {
              renderer: glRenderer.backend,
              triangles: scene.triParts.length,
              widthCssPx: w, heightCssPx: h, devicePixelRatio: dpr,
            });
            firstFrameTiming = undefined;
          }
        } else {
          status.hidden = false;
          status.textContent = '3D preview needs WebGL or WebGPU.';
        }
      } else {
        overlay.hidden = false;
        gizmoHits = null;
        const selKey = state.selectedParts.size ? [...state.selectedParts].sort((a, b) => a - b).join(',') : '';
        const hidKey = state.hiddenParts.size ? [...state.hiddenParts].sort((a, b) => a - b).join(',') : '';
        const baseKey = `${w}|${h}|${dpr}|${light ? 1 : 0}|${selKey}|${hidKey}|${previewImg?.naturalWidth || 0}`;
        const staticKey = `${baseKey}|${state.zoom}|${state.panX}|${state.panY}`;

        if (staticKey !== last2DStaticKey) {
          const nextView = compute2DView(scene, state, w, h);
          const useGestureCache =
            gesture2D.lastRenderMs > 24 &&
            (state.dragging || gesture2D.active) &&
            gesture2D.canvas &&
            gesture2D.view &&
            gesture2D.baseKey === baseKey;

          if (useGestureCache) {
            const pw = Math.max(1, Math.round(w * dpr));
            const ph = Math.max(1, Math.round(h * dpr));
            if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.save();
              ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
              const bg = ctx.createRadialGradient(w * 0.5, h * 0.48, 12, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
              if (light) { bg.addColorStop(0, '#f8f9fc'); bg.addColorStop(1, '#e6e9f1'); }
              else { bg.addColorStop(0, '#181c26'); bg.addColorStop(1, '#0e1017'); }
              ctx.fillStyle = bg;
              ctx.fillRect(0, 0, w, h);
              const gv = gesture2D.view;
              const k = nextView.baseScale / Math.max(1e-9, gv.baseScale);
              const dx = nextView.cx - gv.cx * k;
              const dy = nextView.cy - gv.cy * k;
              ctx.drawImage(gesture2D.canvas, dx, dy, w * k, h * k);
              ctx.restore();
            }
            last2DHit = { view: nextView };
            last2DStaticKey = staticKey;
            if (gesture2D.timer) clearTimeout(gesture2D.timer);
            gesture2D.timer = setTimeout(() => {
              gesture2D.timer = 0;
              gesture2D.active = false;
              last2DStaticKey = '';
              schedule();
            }, 95);
          } else {
            const t0 = performance.now();
            const res = render2DStatic(canvas, scene, state, w, h, dpr, { light, previewImg, scratch: scratch2D });
            const dt = performance.now() - t0;
            gesture2D.lastRenderMs = dt;
            last2DStaticDrawCount += 1;
            last2DStaticKey = staticKey;
            last2DHit = { view: res.view };

            if (dt > 20) {
              const pw = canvas.width, ph = canvas.height;
              if (!gesture2D.canvas) {
                gesture2D.canvas = document.createElement('canvas');
                gesture2D.ctx = gesture2D.canvas.getContext('2d');
              }
              if (gesture2D.canvas.width !== pw || gesture2D.canvas.height !== ph) {
                gesture2D.canvas.width = pw;
                gesture2D.canvas.height = ph;
                gesture2D.pw = pw;
                gesture2D.ph = ph;
              }
              gesture2D.ctx.setTransform(1, 0, 0, 1, 0, 0);
              gesture2D.ctx.clearRect(0, 0, pw, ph);
              gesture2D.ctx.drawImage(canvas, 0, 0);
              gesture2D.view = res.view;
              gesture2D.baseKey = baseKey;
            }
          }
        }
        render2DOverlay(overlay, scene, state, last2DHit.view, w, h, dpr, { light, hover2D });
      }
    };
    const schedule = () => { if (!raf && !disposed) raf = requestAnimationFrame(draw); };

    const shortestAngle = (from, to) => {
      let d = (to - from) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      return from + d;
    };

    const animateView = (targetSpec) => {
      leaveSceneCamera();
      const target = typeof targetSpec === 'string' ? PRESET_VIEWS[targetSpec] : targetSpec;
      if (!target) return;
      const toYaw = shortestAngle(state.yaw, target.yaw);
      let panX = 0, panY = 0;
      if (autoCenter && scene?.mode === '3d') {
        const { w, h } = canvasSize;
        if (w > 0 && h > 0 && !root.classList.contains('is-compact')) [panX, panY] = centreShift(toYaw, target.pitch, w, h);
        home = { yaw: toYaw, pitch: target.pitch, panX, panY, key: '', shift: [panX, panY] };
      }
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        state.yaw = toYaw; state.pitch = target.pitch; state.zoom = 1; state.panX = panX; state.panY = panY;
        schedule();
        return;
      }
      anim = {
        t0: performance.now(), dur: 240,
        from: { yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, panX: state.panX, panY: state.panY },
        to: { yaw: toYaw, pitch: target.pitch, zoom: 1, panX, panY },
      };
      schedule();
    };

    const metadata = () => {
      if (!scene) return null;
      const selectedNames = [...state.selectedParts].map((i) => scene.parts[i]?.name).filter(Boolean);
      const deg = (r) => `${Math.round((r * 180) / Math.PI)}°`;
      const displayUnit = state.measureUnit || scene.unit || 'mm';
      const section = state.section.on
        ? (state.section.plane
          ? `plane [${state.section.plane.n.map((v) => formatNum(v, 3)).join(', ')}] = ${formatNum(state.section.plane.d * unitScale(scene.unit || 'mm', displayUnit), 2)} ${displayUnit}`
          : `${state.section.axis.toUpperCase()} = ${formatNum(state.section.offset * unitScale(scene.unit || 'mm', displayUnit), 2)} ${displayUnit}, ${state.section.sign > 0 ? '+' : '−'}${state.section.axis.toUpperCase()} side removed${(state.section.also || []).map((c) => ` and ${c.axis.toUpperCase()} = ${formatNum(c.offset * unitScale(scene.unit || 'mm', displayUnit), 2)} ${displayUnit}`).join('')}${state.section.also?.length ? ` (${state.section.also.length > 1 ? 'corner' : 'quarter'} cut)` : ''}`)
        : '';
      const exploded = state.explode.on ? `along ${state.explode.axis.toUpperCase()} at ${Math.round(state.explode.amount * 100)}%` : '';
      const view = scene.mode === '3d'
        ? `yaw ${deg(state.yaw)}, pitch ${deg(state.pitch)}, zoom ${state.zoom.toFixed(1)}x (${state.renderMode})${section ? `, section ${section}` : ''}${exploded ? `, exploded ${exploded}` : ''}`
        : `2D zoom ${state.zoom.toFixed(1)}x`;
      const k = unitScale(scene.unit || 'mm', displayUnit);
      const measurements = state.measurements.map((m) => ({
        kind: m.kind,
        label: m.label,
        text: formatMeasureValue(m, scene.unit || 'mm', displayUnit),
        value: Number((m.value * k).toFixed(3)),
        unit: displayUnit,
        ...(m.radius ? { radius: Number((m.radius * k).toFixed(3)) } : {}),
        ...(m.angle != null ? { angle: Number(m.angle.toFixed(1)) } : {}),
      }));
      const paintedRegions = [];
      for (const s of state.brushStrokes) {
        const c = s.center || [0, 0, 0];
        paintedRegions.push({
          tool: 'brush',
          color: colorName(s.color),
          parts: [...s.partNames],
          center: c.map((n) => Number((n * k).toFixed(2))),
          unit: displayUnit,
        });
      }
      for (const f of state.filledFaces) {
        paintedRegions.push({
          tool: 'fill',
          color: colorName(f.color),
          parts: f.partName ? [f.partName] : [],
          triCount: f.triCount,
        });
      }
      return {
        format: scene.format,
        mode: scene.mode,
        unit: displayUnit,
        view: [view, panels?.designSummary()].filter(Boolean).join(' · '),
        selectedParts: selectedNames,
        regionCount: state.regions.length,
        bounds: `${formatBounds(scene.bounds, scene.mode === '2d')} ${scene.unit || 'mm'}`,
        partCount: scene.parts.length,
        triCount: scene.stats.triangles,
        edgeCount: scene.stats.edges,
        renderer: glRenderer?.backend || (scene.mode === '3d' ? 'WebGL' : '2D'),
        ...(scene.mode === '3d' ? { profile: state.profile } : {}),
        ...(state.renderMode === 'pbr' && state.look.channel !== 'lit' ? { channel: state.look.channel } : {}),
        ...(state.analysis ? { check: { kind: state.analysis.kind, summary: state.analysis.summary, stats: state.analysis.stats } } : {}),
        ...(scene.cloud ? { points: scene.cloud.count } : {}),
        measurements,
        paintedRegions,
        ...(section ? { section } : {}),
        ...(exploded ? { exploded } : {}),
        ...(scene.mode === '3d' && window.cadMotion ? { camera: exactCamera() } : {}),
        ...(state.hiddenParts.size && scene.mode === '3d' ? { hiddenParts: [...state.hiddenParts].slice(0, 40).map((i) => scene.parts[i]?.name).filter(Boolean) } : {}),
        ...(timeline?.describe() ? { motion: timeline.describe() } : {}),
        ...(program ? { program: program.describe() } : {}),
      };
    };
    const viewCamera = () => computeCamera(scene, state, canvasSize.w || 780, canvasSize.h || 480);
    const exactCamera = () => window.cadMotion.describeCamera(viewCamera(), scene, { upAxis: normUpAxis(state.upAxis), file: storeKey });

    const cropCanvasToContent = (srcCanvas, { padPx = 8, tolerance = 14 } = {}) => {
      const w = srcCanvas.width, h = srcCanvas.height;
      const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
      const data = ctx.getImageData(0, 0, w, h).data;
      // Sample all 4 corners to infer the backdrop color cleanly (handles light, dark, and subtle studio gradients).
      const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + (w - 1)) * 4];
      const bgR = Math.round(corners.reduce((s, i) => s + data[i], 0) / 4);
      const bgG = Math.round(corners.reduce((s, i) => s + data[i + 1], 0) / 4);
      const bgB = Math.round(corners.reduce((s, i) => s + data[i + 2], 0) / 4);
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        const row = y * w * 4;
        for (let x = 0; x < w; x++) {
          const i = row + x * 4;
          if (Math.abs(data[i] - bgR) > tolerance || Math.abs(data[i + 1] - bgG) > tolerance || Math.abs(data[i + 2] - bgB) > tolerance) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return { canvas: srcCanvas, cropped: false, contentBounds: null };
      const pad = Math.max(0, Math.round(padPx));
      const x0 = Math.max(0, minX - pad);
      const y0 = Math.max(0, minY - pad);
      const x1 = Math.min(w - 1, maxX + pad);
      const y1 = Math.min(h - 1, maxY + pad);
      const cw = Math.max(1, x1 - x0 + 1);
      const ch = Math.max(1, y1 - y0 + 1);
      const croppedCanvas = document.createElement('canvas');
      croppedCanvas.width = cw;
      croppedCanvas.height = ch;
      croppedCanvas.getContext('2d').drawImage(srcCanvas, x0, y0, cw, ch, 0, 0, cw, ch);
      return {
        canvas: croppedCanvas,
        cropped: true,
        contentBounds: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
      };
    };

    let filming = false; // the screen rests while a film is rendered
    let filmGl: { canvas: HTMLCanvasElement, renderer: any } | null = null;
    const captureView = async (reqW = 1280, reqH = 800, options: CadCaptureOptions = {}) => {
      if (!scene) return null;
      if (!options.film) program?.finish();
      const MAX_DIM = 8192;
      const MAX_SINGLE_TILE = 4096;
      const TILE_SIZE = 2048;
      const w = Math.max(160, Math.min(MAX_DIM, Math.round(Number(reqW) || 1280)));
      const h = Math.max(120, Math.min(MAX_DIM, Math.round(Number(reqH) || 800)));
      const scale = Number.isFinite(options.scale) ? Math.max(1, Math.min(4, Number(options.scale))) : 1;
      const noOverlay = Boolean(options.noOverlay);
      const cropToContent = Boolean(options.cropToContent);
      const lineWidth = Number.isFinite(options.lineWidth) && options.lineWidth > 0 ? Number(options.lineWidth) : null;
      const fitMode = options.fit === 'all' || options.fit === 'selection' ? options.fit : null;
      const margin = Number.isFinite(options.margin) ? Math.max(0, Math.min(0.45, Number(options.margin))) : null;
      const zoomOverride = Number.isFinite(options.zoom) && options.zoom > 0 ? Number(options.zoom) : null;

      let out = document.createElement('canvas');
      out.width = w; out.height = h;
      const ctx = out.getContext('2d');
      let frameInfo = null;
      if (scene.mode === '3d') {
        const tmpGl = filmGl?.canvas || document.createElement('canvas');
        const renderer = filmGl?.renderer || createWebGLRenderer(tmpGl);
        filmGl = renderer && options.keepRenderer ? { canvas: tmpGl, renderer } : null;
        if (renderer) {
          await window.cadLookdev?.prepareImages(scene);
          syncDisplayPaint();
          syncCloudPaint();
          const snapState = {
            ...state,
            dragging: false,
            tool: 'orbit',
            measurePickA: null,
            panel: null,
            ...(state.motion ? { motion: { ...state.motion, inset: 0, path: null } } : {}),
            ...(zoomOverride != null ? { zoom: zoomOverride } : {}),
            ...(lineWidth != null ? { hairlineWidth: lineWidth } : {}),
          };
          if (fitMode || margin != null) {
            const tight = computeTightFrame(scene, snapState, w, h, { fit: fitMode || 'selection', margin: margin ?? 0.08 });
            if (tight) {
              snapState.frame = tight;
              frameInfo = tight;
            }
          }
          // Auto 2x supersampling (SSAA) for crisp anti-aliased hairline & cartoon stills up to 2048px when --scale isn't overridden.
          const renderScale = (scale === 1 && isLineMode(snapState.renderMode) && Math.max(w, h) <= 2048) ? 2 : scale;
          const rw = Math.min(MAX_DIM * 2, Math.round(w * renderScale));
          const rh = Math.min(MAX_DIM * 2, Math.round(h * renderScale));
          const needsTiling = rw > MAX_SINGLE_TILE || rh > MAX_SINGLE_TILE;
          let fullCanvas = out;
          let fullCtx = ctx;
          if (renderScale > 1) {
            fullCanvas = document.createElement('canvas');
            fullCanvas.width = rw;
            fullCanvas.height = rh;
            fullCtx = fullCanvas.getContext('2d');
          }
          let cam = null;
          if (!needsTiling) {
            cam = renderer.render(scene, snapState, rw, rh, 1, isLight());
            fullCtx.drawImage(tmpGl, 0, 0, rw, rh);
          } else {
            // Render in overlapped tiles so sizes > 4096px or high --scale work cleanly without WebGL limits or seams.
            const resK = Math.max(1, Math.min(rw, rh) / 1000);
            const effLine = isLineMode(snapState.renderMode) ? ((lineWidth || 1) * resK) : 1;
            const maxLine = snapState.renderMode === 'cartoon' ? Math.max(effLine * 3.6, 3.8 * resK) : effLine;
            const pad = Math.min(96, Math.ceil(maxLine) + 14);
            cam = computeCamera(scene, snapState, rw, rh);
            for (let ty = 0; ty < rh; ty += TILE_SIZE) {
              const th = Math.min(TILE_SIZE, rh - ty);
              for (let tx = 0; tx < rw; tx += TILE_SIZE) {
                const tw = Math.min(TILE_SIZE, rw - tx);
                const px0 = Math.max(0, tx - pad);
                const py0 = Math.max(0, ty - pad);
                const px1 = Math.min(rw, tx + tw + pad);
                const py1 = Math.min(rh, ty + th + pad);
                const pw = px1 - px0;
                const ph = py1 - py0;
                renderer.render(scene, snapState, pw, ph, 1, isLight(), { x: px0, y: py0, w: pw, h: ph, fullW: rw, fullH: rh });
                fullCtx.drawImage(tmpGl, tx - px0, ty - py0, tw, th, tx, ty, tw, th);
              }
            }
          }
          if (renderScale > 1) {
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(fullCanvas, 0, 0, rw, rh, 0, 0, w, h);
          }
          if (state.compare === 'split' && state.previous && !needsTiling) {
            // Same split as on screen: previous revision on the left of the divider.
            await window.cadLookdev?.prepareImages(state.previous);
            const oldGl = document.createElement('canvas'), oldRenderer = createWebGLRenderer(oldGl);
            if (oldRenderer) {
              oldRenderer.render(state.previous, { ...previousState(), frame: snapState.frame || { center: scene.bounds.center, radius: scene.bounds.radius }, panel: null }, w, h, 1, isLight());
              const x = Math.round(w * state.compareSplit / 100);
              ctx.drawImage(oldGl, 0, 0, x, h, 0, 0, x, h);
              ctx.fillStyle = 'rgba(255,255,255,0.88)'; ctx.fillRect(x - 1, 0, 2, h);
              oldRenderer.dispose();
            }
          }
          if (!noOverlay) {
            const tmpOv = document.createElement('canvas');
            const ovCam = renderScale > 1 || needsTiling ? computeCamera(scene, snapState, w, h) : cam;
            draw3DOverlay(tmpOv, scene, snapState, ovCam, w, h, 1, { light: isLight() || isLineMode(snapState.renderMode) });
            ctx.drawImage(tmpOv, 0, 0);
          }
          if (options.film && options.labels && state.motion?.frame) {
            const filmCam = renderScale > 1 || needsTiling ? computeCamera(scene, snapState, w, h) : cam;
            window.cadMotion.drawOverlay(ctx, scene, { w, h, light: isLight() || isLineMode(snapState.renderMode), project: (p) => projectToScreen(p, filmCam, w, h), pose: state.pose?.positions || null, frame: state.motion.frame, analysis: state.analysis, ...state.motion.marks, film: true });
          }
          if (!filmGl) renderer.dispose();
        }
      } else {
        const snap2D = { ...state, dragging: false, ...(zoomOverride != null ? { zoom: zoomOverride } : {}) };
        if (noOverlay) render2DStatic(out, scene, snap2D, w, h, 1, { light: isLight(), previewImg });
        else render2DScene(out, scene, snap2D, w, h, 1, { light: isLight(), previewImg, isCapture: true });
      }
      if (options.film) return { canvas: out };
      let cropped = false;
      let contentBounds = null;
      if (cropToContent) {
        const defaultPad = margin === 0 ? 0 : Math.min(18, Math.max(4, Math.round(Math.min(out.width, out.height) * 0.012)));
        const res = cropCanvasToContent(out, { padPx: Number.isFinite(options.cropPad) ? options.cropPad : defaultPad });
        out = res.canvas;
        cropped = res.cropped;
        contentBounds = res.contentBounds;
      }
      return {
        dataUrl: out.toDataURL('image/png'),
        width: out.width,
        height: out.height,
        cropped,
        contentBounds,
        frameBounds: frameInfo?.bounds || null,
        cad: metadata(),
      };
    };

    const hudBtn = (iconSvg, title, onClick) => {
      const b = el('button', 'cad-hud-btn is-icon');
      b.type = 'button';
      b.innerHTML = iconSvg;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', (event) => { event.stopPropagation(); onClick(b); });
      return b;
    };

    // ---- Section view + exploded view + viewer settings ----
    const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const cameraDir = () => displayToModel([Math.sin(state.yaw) * Math.cos(state.pitch), -Math.cos(state.yaw) * Math.cos(state.pitch), Math.sin(state.pitch)], state.upAxis);
    const caps = () => (surfaceCanvas.hidden ? glRenderer : surfaceRenderer)?.caps || { section: true, explode: true };

    const profileModes = () => profileDef()?.modes || RENDER_MODES;
    const syncViewButtons = () => {
      viewBtns.motion?.setAttribute('aria-pressed', String(Boolean(state.motion)));
      for (const kind of ['design', 'inspect', 'build', 'physics', 'snapshots', 'look', 'layers', 'points', 'compare']) {
        const b = viewBtns[kind];
        if (b) b.setAttribute('aria-pressed', String(state.panel === kind || (kind === 'inspect' && Boolean(state.analysis) && state.analysis.kind !== 'diff') || (kind === 'compare' && Boolean(state.compare)) || (kind === 'physics' && Boolean(state.physicsActive))));
      }
      const sec = viewBtns.section, exp = viewBtns.explode, cfg = viewBtns.settings, bl = viewBtns.blender;
      if (bl) {
        const active = state.panel === 'blender' || state.blender.busy || Boolean(state.blender.uri && state.blender.view !== '3d');
        bl.setAttribute('aria-pressed', String(active));
        bl.classList.toggle('is-busy', state.blender.busy);
        const tip = state.blender.busy
          ? 'Rendering in Blender Cycles…'
          : state.blender.uri
            ? `Blender Cycles (${BLENDER_STYLE_LABELS[state.blender.style] || state.blender.style}) — click for render options`
            : 'Blender Cycles 3D render preview';
        bl.title = tip;
        bl.setAttribute('aria-label', tip);
      }
      if (sec) {
        const ok = caps().section;
        sec.disabled = !ok;
        sec.setAttribute('aria-pressed', String(state.section.on));
        const tip = !ok ? 'Section view needs WebGL2 or WebGPU' : state.section.on ? 'Section view (on) — click to edit or turn off' : 'Section view — cut the model with a hatched plane';
        sec.title = tip; sec.setAttribute('aria-label', tip);
      }
      if (exp) {
        const ok = caps().explode && (scene ? explodeGroups(scene).active > 1 : true);
        exp.disabled = !ok;
        exp.setAttribute('aria-pressed', String(state.explode.on));
        const tip = !ok ? 'Exploded view needs a model with more than one part' : state.explode.on ? 'Exploded view (on) — click to edit or collapse' : 'Exploded view — pull the parts apart along X, Y, or Z';
        exp.title = tip; exp.setAttribute('aria-label', tip);
      }
      if (cfg) {
        cfg.setAttribute('aria-pressed', String(state.panel === 'settings'));
        const projLabel = state.projection === 'isometric' ? 'Isometric' : 'Perspective';
        const tip = `Viewer settings — ${MODE_LABELS[state.renderMode] || 'Studio'} · ${projLabel} · ${state.upAxis.toUpperCase()} up`;
        cfg.title = tip; cfg.setAttribute('aria-label', tip);
      }
      if (viewBtns.renderMode) {
        const b = viewBtns.renderMode;
        const tip = `Shading: ${MODE_LABELS[state.renderMode]} (click to cycle ${profileModes().map((m) => MODE_LABELS[m]).join(' / ')})`;
        b.innerHTML = CAD_ICONS[state.renderMode];
        b.title = tip;
        b.setAttribute('aria-label', tip);
      }
      if (viewBtns.projection) {
        const b = viewBtns.projection;
        const isIso = state.projection === 'isometric';
        const tip = isIso
          ? `Projection: Isometric (${MODE_LABELS[state.renderMode] || 'Studio'}) — click for Perspective`
          : `Projection: Perspective (${MODE_LABELS[state.renderMode] || 'Studio'}) — click for Isometric`;
        b.innerHTML = isIso ? CAD_ICONS.isometric : CAD_ICONS.perspective;
        b.setAttribute('aria-pressed', String(isIso));
        b.dataset.projection = state.projection;
        b.title = tip;
        b.setAttribute('aria-label', tip);
      }
    };

    const activeProjectionStyleKey = () => (state.panel === 'blender' ? `blender:${state.blender.style}` : state.renderMode);

    const setProjection = (proj, { persist = true, styleKey = null } = {}) => {
      const next = normProjection(proj);
      if (!next) return;
      const key = String(styleKey || activeProjectionStyleKey()).toLowerCase();
      state.projection = next;
      if (persist && key) {
        window.CAD_STYLE_PROJECTIONS = { ...styleProjectionsMap(), [key]: next };
        window.dispatchEvent(new CustomEvent('cad-style-projection-save', { detail: { style: key, projection: next } }));
      }
      syncViewButtons();
      if (state.panel === 'settings' || state.panel === 'blender') buildToolDrawer();
      schedule();
    };

    const setRenderMode = (mode) => {
      if (!RENDER_MODES.includes(mode)) return;
      state.renderMode = mode;
      state.projection = projectionFor(mode);
      syncViewButtons();
      if (state.panel === 'settings' || state.panel === 'look') buildToolDrawer();
      schedule();
    };

    const setUpAxis = (axis, { keepSource = false } = {}) => {
      const next = normUpAxis(axis);
      if (!keepSource && state.orientation) {
        state.orientation = { ...state.orientation, source: 'manual', reason: 'Manual' };
      }
      if (state.upAxis === next) {
        syncViewButtons();
        if (state.panel === 'settings') buildToolDrawer();
        return;
      }
      state.upAxis = next;
      syncBed();
      if (state.analysis && ['overhang', 'draft'].includes(state.analysis.kind)) void panels?.runCheck(state.analysis.kind);
      anim = null;
      if (scene && state.explode.on) {
        explodeAnim = null;
        state.explodeOffsets = explodeOffsetsFor(scene, state.explode.axis, state.explode.amount, state.upAxis, state.hiddenParts);
        explodeChanged();
      }
      syncViewButtons();
      if (state.panel === 'settings') buildToolDrawer();
      schedule();
    };

    const applyAutoOrient = ({ animate = true } = {}) => {
      if (!scene || scene.mode !== '3d') return null;
      const program = state.orientation?.program || scene.sourceProgram || null;
      const auto = globalThis.cadParsers?.detectAutoOrientation?.(scene, {
        defaultUpAxis: defaultUpAxis(),
        programDefaultUpAxis: program?.defaultUpAxis || null,
      }) || { upAxis: defaultUpAxis(), confidence: 0, reason: 'default' };
      const nextAxis = normUpAxis(auto.upAxis);
      state.orientation = {
        source: auto.confidence >= 0.08 ? 'auto' : (program?.defaultUpAxis ? 'program-default' : 'global-default'),
        program,
        reason: auto.reason,
        confidence: auto.confidence,
      };
      state.userOrbited = false;
      setUpAxis(nextAxis, { keepSource: true });
      const av = computeAutoView(scene, state);
      if (av) {
        if (animate) animateView(av);
        else { state.yaw = av.yaw; state.pitch = av.pitch; schedule(); }
      }
      if (state.panel === 'settings') buildToolDrawer();
      return state.orientation;
    };

    const setSectionAxis = (axis) => {
      const a = AXIS_INDEX[axis], cuts = 1 + (state.section.also?.length || 0);
      state.section.plane = null;
      state.section.also = [];
      state.section.axis = axis;
      const visBounds = computeVisibleBounds(scene, { hiddenParts: state.hiddenParts }) || scene.bounds;
      state.section.offset = visBounds.center[a];
      state.section.sign = cameraDir()[a] >= 0 ? 1 : -1; // cut away the half facing the camera
      if (cuts > 1) setSectionCuts(cuts);
    };
    /** 1 = half, 2 = quarter, 3 = corner section, all through the visible middle and opening toward the camera. */
    const setSectionCuts = (cuts) => {
      const dir = cameraDir(), center = (computeVisibleBounds(scene, { hiddenParts: state.hiddenParts }) || scene.bounds).center;
      const rest = ['x', 'y', 'z'].filter((a) => a !== state.section.axis).sort((a, b) => Number(a === state.upAxis) - Number(b === state.upAxis));
      state.section.plane = null;
      state.section.also = rest.slice(0, Math.max(0, cuts - 1)).map((axis) => ({ axis, offset: center[AXIS_INDEX[axis]], sign: dir[AXIS_INDEX[axis]] >= 0 ? 1 : -1 }));
    };

    const setSection = (on: boolean, opts: CadSectionOptions = {}) => {
      if (!scene || scene.mode !== '3d') return;
      if (on && !state.section.ready && !opts.plane) {
        const stack = AXIS_INDEX[autoExplodeAxis(scene, state.hiddenParts)];
        const dir = cameraDir();
        const others = [0, 1, 2].filter((a) => a !== stack);
        setSectionAxis('xyz'[Math.abs(dir[others[0]]) >= Math.abs(dir[others[1]]) ? others[0] : others[1]]);
        state.section.ready = true;
      }
      if (opts.plane && Array.isArray(opts.plane.n) && opts.plane.n.length === 3) {
        const n = norm3(opts.plane.n);
        const absN = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
        state.section.axis = absN[0] >= absN[1] && absN[0] >= absN[2] ? 'x' : absN[1] >= absN[2] ? 'y' : 'z';
        state.section.plane = { n, d: Number(opts.plane.d) || 0 };
        state.section.also = [];
        state.section.offset = Number(opts.plane.d) || 0;
        state.section.sign = 1;
        state.section.ready = true;
      } else {
        if (opts.axis) setSectionAxis(opts.axis);
        if (Number.isFinite(opts.offset)) state.section.offset = opts.offset;
        if (opts.sign) state.section.sign = opts.sign < 0 ? -1 : 1;
        if (Number.isFinite(opts.cuts)) setSectionCuts(Math.max(1, Math.min(3, opts.cuts)));
      }
      state.section.on = !!on;
      if (!on) state.section.plane = null;
      if (!on && state.panel === 'section') state.panel = null;
      syncViewButtons();
      buildToolDrawer();
      schedule();
    };

    const animateExplode = (from, to, collapse, duration = 0) => {
      if (reducedMotion()) {
        explodeAnim = null;
        state.explodeOffsets = collapse ? null : to;
        explodeChanged();
        schedule();
        return;
      }
      explodeAnim = { t0: performance.now(), dur: duration || (collapse ? 720 : 1050), from, to, collapse };
      schedule();
    };

    const setExplode = (on: boolean, opts: CadExplodeOptions = {}) => {
      if (!scene || scene.mode !== '3d') return;
      if (opts.axis) state.explode.axis = opts.axis;
      if (!state.explode.axis || opts.recomputeAxis) state.explode.axis = autoExplodeAxis(scene, state.hiddenParts);
      if (Number.isFinite(opts.amount)) state.explode.amount = Math.max(0, Math.min(1.5, opts.amount));
      const G = explodeGroups(scene);
      const current = state.explodeOffsets ? new Float32Array(state.explodeOffsets) : new Float32Array(G.count * 3);
      state.explode.on = !!on;
      if (on) {
        const to = explodeOffsetsFor(scene, state.explode.axis, state.explode.amount, state.upAxis, state.hiddenParts);
        if (opts.instant) {
          explodeAnim = null;
          state.explodeOffsets = to;
          explodeChanged();
        } else animateExplode(opts.replay ? new Float32Array(to.length) : current, to, false, opts.duration);
      } else {
        if (state.panel === 'explode') state.panel = null;
        animateExplode(current, new Float32Array(current.length), true, opts.duration);
      }
      syncViewButtons();
      if (!opts.instant && !opts.replay) buildToolDrawer();
      schedule();
    };

    // Off → on with controls; on but hidden → show controls; on with controls → off.
    const toggleView = (kind) => {
      if (kind === 'motion') {
        physicsPanel?.reset();
        if (state.motion && state.panel === 'motion') { timeline.close(); viewBtns.motion?.focus(); return; }
        if (state.tool !== 'orbit') setTool('orbit');
        if (!timeline?.open()) return;
        state.panel = 'motion';
        syncViewButtons(); buildToolDrawer(); schedule();
        return;
      }
      // Design sliders rebuild the mesh the timeline is animating.
      if (kind === 'design') { physicsPanel?.reset(); timeline?.close(); }
      if (kind === 'physics') timeline?.close();
      if (kind === 'settings' || kind === 'blender' || panels?.has(kind)) {
        if (state.tool !== 'orbit') setTool('orbit', state.panel);
        state.panel = state.panel === kind ? null : kind;
        syncViewButtons();
        buildToolDrawer();
        schedule();
        return;
      }
      const on = kind === 'section' ? state.section.on : state.explode.on;
      if (on && state.panel !== kind) {
        state.panel = kind;
        syncViewButtons();
        buildToolDrawer();
        schedule();
        return;
      }
      if (!on) state.panel = kind;
      if (kind === 'section') setSection(!on);
      else setExplode(!on);
    };

    const drawerHead = (label) => {
      const head = el('div', 'cad-drawer-row');
      head.append(el('span', 'cad-drawer-label', label));
      const done = el('button', 'cad-drawer-mini', 'Done');
      done.type = 'button';
      done.title = 'Hide these controls and keep the view';
      done.addEventListener('click', (e) => {
        e.stopPropagation();
        const button = viewBtns[state.panel];
        state.panel = null;
        syncViewButtons();
        buildToolDrawer();
        button?.focus();
        schedule();
      });
      head.append(done);
      return head;
    };
    const drawerPill = (label, title, onClick) => {
      const b = el('button', 'cad-drawer-pill', label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      return b;
    };

    const axisPills = (current: string, onPick: (axis: string) => void, hintAxis = '', opts: CadAxisPillsOptions = {}) => {
      const row = el('div', 'cad-axis-pills');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', opts.ariaLabel || (hintAxis ? 'Explode direction' : 'Section plane normal'));
      const hintLabel = opts.hintLabel || 'auto';
      for (const axis of ['x', 'y', 'z']) {
        const b = el('button', 'cad-drawer-pill cad-axis-pill');
        b.type = 'button';
        b.dataset.axis = axis;
        b.setAttribute('aria-pressed', String(current === axis));
        const dot = el('i', 'cad-axis-dot');
        dot.style.background = AXIS_COLORS[axis];
        b.append(dot, el('span', '', axis.toUpperCase()));
        if (hintAxis === axis) {
          b.append(el('span', 'cad-axis-auto', hintLabel));
          b.title = opts.hintTitle ? opts.hintTitle(axis) : `${axis.toUpperCase()} — best fit for this assembly`;
        } else b.title = axis.toUpperCase();
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          onPick(axis);
          (toolDrawer.querySelector(`.cad-axis-pill[data-axis="${axis}"]`) as HTMLElement | null)?.focus();
        });
        row.append(b);
      }
      return row;
    };

    const cancelBlenderRender = () => {
      if (state.blender.controller) {
        try { state.blender.controller.abort(); } catch {}
        state.blender.controller = null;
      }
      state.blender.busy = false;
      syncBlenderUi();
      syncViewButtons();
      if (state.panel === 'blender') buildToolDrawer();
    };

    const setBlenderSplit = (pct) => {
      const clamped = Math.max(5, Math.min(95, Math.round(pct)));
      state.blender.splitPct = clamped;
      blenderImg.style.clipPath = state.blender.view === 'split' ? `inset(0 0 0 ${clamped}%)` : '';
      blenderDivider.style.left = `${clamped}%`;
      blenderDivider.setAttribute('aria-valuenow', String(clamped));
    };

    const syncBlenderUi = () => {
      const b = state.blender;
      const showRender = Boolean(b.uri && b.view !== '3d');
      blenderLayer.hidden = !showRender;
      blenderLayer.classList.toggle('is-split', showRender && b.view === 'split');
      stage.classList.toggle('has-blender-render', showRender);
      if (showRender) {
        if (blenderImg.src !== b.uri) blenderImg.src = b.uri;
        blenderDivider.hidden = b.view !== 'split';
        const showTags = b.view === 'split';
        blenderBadgeLeft.hidden = !showTags;
        blenderBadgeRight.hidden = !showTags;
        if (showTags) {
          const tagTop = `${Math.max(44, (hud.offsetTop || 10) + (hud.offsetHeight || 28) + 8)}px`;
          blenderBadgeLeft.style.top = tagTop;
          blenderBadgeRight.style.top = tagTop;
        }
        setBlenderSplit(b.splitPct);
      } else {
        blenderImg.style.clipPath = '';
        blenderDivider.hidden = true;
      }

      const showBar = b.busy || Boolean(b.error) || Boolean(b.uri);
      blenderBar.hidden = !showBar;
      if (!showBar) return;
      blenderBar.replaceChildren();

      if (b.busy) {
        const spin = document.createElement('dot-matrix');
        const label = el('span', 'cad-blender-status', `Rendering in Blender Cycles · ${BLENDER_STYLE_LABELS[b.style] || b.style}…`);
        const cancel = el('button', 'cad-blender-btn', 'Cancel');
        cancel.type = 'button';
        cancel.addEventListener('click', (e) => { e.stopPropagation(); cancelBlenderRender(); });
        blenderBar.append(spin, label, cancel);
        return;
      }

      if (b.error) {
        const err = el('span', 'cad-blender-status is-error', b.error);
        const retry = el('button', 'cad-blender-btn', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', (e) => { e.stopPropagation(); void runBlenderRender(); });
        const close = el('button', 'cad-blender-btn is-icon', '\u00d7');
        close.type = 'button';
        close.title = 'Dismiss';
        close.setAttribute('aria-label', 'Dismiss error');
        close.addEventListener('click', (e) => { e.stopPropagation(); b.error = ''; syncBlenderUi(); syncViewButtons(); });
        blenderBar.append(err, retry, close);
        return;
      }

      const seg = el('div', 'cad-blender-seg');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Blender render comparison mode');
      for (const [id, label] of [['render', 'Render'], ['split', 'Split'], ['3d', '3D']]) {
        const btn = el('button', 'cad-blender-seg-btn', label);
        btn.type = 'button';
        btn.dataset.blenderView = id;
        btn.setAttribute('aria-pressed', String(b.view === id));
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          b.view = id;
          syncBlenderUi();
          syncViewButtons();
        });
        seg.append(btn);
      }
      blenderBar.append(seg);

      const metaBits = [BLENDER_STYLE_LABELS[b.meta?.style || b.style] || 'Cycles'];
      if (b.meta?.samples) metaBits.push(`${b.meta.samples}s`);
      if (Number.isFinite(b.meta?.elapsedMs) && !b.meta?.cached) metaBits.push(`${(b.meta.elapsedMs / 1000).toFixed(1)}s`);
      else if (b.meta?.cached) metaBits.push('cached');
      blenderBar.append(el('span', 'cad-blender-meta', metaBits.join(' · ')));

      const makeSnap = () => ({
        dataUrl: b.uri,
        width: b.meta?.width || blenderImg.naturalWidth || 1000,
        height: b.meta?.height || blenderImg.naturalHeight || 750,
        metadata: {
          ...metadata(),
          renderMode: `blender:${b.style}`,
          blender: b.meta || undefined,
        },
      });
      if (hooks.onAttachView) {
        const attach = el('button', 'cad-blender-btn is-primary', 'Attach');
        attach.type = 'button';
        attach.title = 'Attach this Blender render to chat';
        attach.addEventListener('click', (e) => { e.stopPropagation(); hooks.onAttachView?.(makeSnap()); });
        blenderBar.append(attach);
      }
      if (hooks.onMarkup) {
        const mark = el('button', 'cad-blender-btn', 'Mark up');
        mark.type = 'button';
        mark.title = 'Annotate this Blender render';
        mark.addEventListener('click', (e) => { e.stopPropagation(); hooks.onMarkup?.(makeSnap()); });
        blenderBar.append(mark);
      }
      const close = el('button', 'cad-blender-btn is-icon', '\u00d7');
      close.type = 'button';
      close.title = 'Close Blender render overlay';
      close.setAttribute('aria-label', 'Close Blender render');
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        b.uri = '';
        b.meta = null;
        b.error = '';
        b.view = 'render';
        syncBlenderUi();
        syncViewButtons();
      });
      blenderBar.append(close);
    };

    const runBlenderRender = async () => {
      if (!canBlenderRender()) return;
      if (state.blender.controller) {
        try { state.blender.controller.abort(); } catch {}
      }
      const controller = new AbortController();
      state.blender.controller = controller;
      state.blender.busy = true;
      state.blender.error = '';
      syncBlenderUi();
      syncViewButtons();
      if (state.panel === 'blender') buildToolDrawer();
      const rect = stage.getBoundingClientRect();
      const stageW = rect.width > 40 ? rect.width : 640;
      const stageH = rect.height > 40 ? rect.height : 480;
      const aspect = stageW / stageH;
      const cam = computeCamera(scene, state, stageW, stageH);
      const rNorm = Math.max(1e-6, scene.bounds.radius);
      const bc = scene.bounds.center;
      const camera = {
        azimuthDeg: (state.yaw * 180) / Math.PI,
        elevationDeg: (state.pitch * 180) / Math.PI,
        zoom: state.zoom,
        upAxis: state.upAxis,
        projection: state.projection,
        ...(cam.isOrtho ? { orthoScale: (2 * Math.max(cam.orthoHalfW, cam.orthoHalfH)) / rNorm } : {}),
        lens: 110,
        fovDeg: (cam.fov * 180) / Math.PI,
        relEye: [
          (cam.eye[0] - bc[0]) / rNorm,
          (cam.eye[1] - bc[1]) / rNorm,
          (cam.eye[2] - bc[2]) / rNorm,
        ],
        relTarget: [
          (cam.target[0] - bc[0]) / rNorm,
          (cam.target[1] - bc[1]) / rNorm,
          (cam.target[2] - bc[2]) / rNorm,
        ],
        up: [cam.up[0], cam.up[1], cam.up[2]],
      };
      try {
        const reply = await hooks.onBlenderRender({
          path: sourcePath,
          style: state.blender.style,
          quality: state.blender.quality,
          aspect,
          camera,
          signal: controller.signal,
        });
        if (disposed || state.blender.controller !== controller) return;
        state.blender.controller = null;
        state.blender.busy = false;
        if (reply?.cancelled) {
          syncBlenderUi();
          syncViewButtons();
          if (state.panel === 'blender') buildToolDrawer();
          return;
        }
        if (reply?.error || !reply?.uri) {
          state.blender.error = reply?.error || 'Blender render failed.';
          syncBlenderUi();
          syncViewButtons();
          if (state.panel === 'blender') buildToolDrawer();
          return;
        }
        state.blender.uri = reply.uri;
        state.blender.meta = reply.meta || null;
        state.blender.error = '';
        state.blender.view = 'render';
        if (state.panel === 'blender') state.panel = null;
        syncBlenderUi();
        syncViewButtons();
        buildToolDrawer();
      } catch (err) {
        if (disposed || state.blender.controller !== controller) return;
        state.blender.controller = null;
        state.blender.busy = false;
        state.blender.error = err?.message || 'Blender render failed.';
        syncBlenderUi();
        syncViewButtons();
        if (state.panel === 'blender') buildToolDrawer();
      }
    };

    const dragDivider = (layer, setSplit) => (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = layer.getBoundingClientRect();
      if (!rect.width) return;
      const move = (ev) => {
        setSplit(((ev.clientX - rect.left) / rect.width) * 100);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    blenderDivider.addEventListener('pointerdown', dragDivider(blenderLayer, setBlenderSplit));
    compareDivider.addEventListener('pointerdown', dragDivider(compareLayer, setCompareSplit));
    compareDivider.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); e.stopPropagation();
      setCompareSplit(state.compareSplit + (e.key === 'ArrowLeft' ? -5 : 5));
    });
    setCompareSplit(50);
    blenderDivider.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); setBlenderSplit(state.blender.splitPct - 5); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setBlenderSplit(state.blender.splitPct + 5); }
    });

    const buildViewPanel = () => {
      const unit = scene.unit || 'mm';
      if (panels?.has(state.panel)) { panels.build(state.panel); return; }
      if (state.panel === 'blender') {
        toolDrawer.append(drawerHead('Blender Cycles'));
        toolDrawer.append(el('div', 'cad-drawer-label', 'Studio lighting'));
        const styles = isBlendFile
          ? [['scene', 'Scene'], ['daylight_editorial', 'Daylight'], ['keyshot_clean', 'KeyShot'], ['obsidian_macro', 'Obsidian'], ['warm_tabletop', 'Tabletop']]
          : [['daylight_editorial', 'Daylight'], ['keyshot_clean', 'KeyShot'], ['obsidian_macro', 'Obsidian'], ['warm_tabletop', 'Tabletop']];
        const styleGrid = el('div', 'cad-drawer-pills is-3');
        styleGrid.setAttribute('role', 'group');
        styleGrid.setAttribute('aria-label', 'Blender studio lighting');
        for (const [id, label] of styles) {
          const b = drawerPill(label, `${label} studio lighting`, () => {
            state.blender.style = id;
            state.projection = savedProjectionForStyle(`blender:${id}`);
            syncViewButtons();
            buildToolDrawer();
            schedule();
            (toolDrawer.querySelector(`[data-blender-style="${id}"]`) as HTMLElement | null)?.focus();
          });
          b.dataset.blenderStyle = id;
          b.setAttribute('aria-pressed', String(state.blender.style === id));
          styleGrid.append(b);
        }
        toolDrawer.append(styleGrid);
        toolDrawer.append(el('div', 'cad-drawer-label', 'Projection'));
        const blProjGrid = el('div', 'cad-drawer-pills');
        blProjGrid.setAttribute('role', 'group');
        blProjGrid.setAttribute('aria-label', 'Blender camera projection');
        const blProjKey = `blender:${state.blender.style}`;
        const blActiveProj = normProjection(styleProjectionsMap()[blProjKey]) || state.projection;
        for (const [id, label, tip] of [
          ['isometric', 'Isometric', 'Parallel orthographic camera (no perspective distortion)'],
          ['perspective', 'Perspective', 'Natural 3D perspective camera'],
        ]) {
          const b = drawerPill(label, tip, () => {
            setProjection(id, { styleKey: blProjKey });
            (toolDrawer.querySelector(`[data-projection="${id}"]`) as HTMLElement | null)?.focus();
          });
          b.dataset.projection = id;
          b.setAttribute('aria-pressed', String(blActiveProj === id));
          blProjGrid.append(b);
        }
        toolDrawer.append(blProjGrid);
        toolDrawer.append(el('div', 'cad-drawer-label', 'Quality'));
        const qGrid = el('div', 'cad-drawer-pills');
        qGrid.setAttribute('role', 'group');
        qGrid.setAttribute('aria-label', 'Render quality');
        for (const [id, label, tip] of [['draft', 'Draft (24s)', 'Fast Cycles preview (24 samples)'], ['editorial', 'Editorial (64s)', 'Higher-res Cycles render (64 samples)']]) {
          const b = drawerPill(label, tip, () => {
            state.blender.quality = id;
            buildToolDrawer();
            (toolDrawer.querySelector(`[data-blender-quality="${id}"]`) as HTMLElement | null)?.focus();
          });
          b.dataset.blenderQuality = id;
          b.setAttribute('aria-pressed', String(state.blender.quality === id));
          qGrid.append(b);
        }
        toolDrawer.append(qGrid);
        const runRow = el('div', 'cad-drawer-pills is-1');
        const go = drawerPill(
          state.blender.busy ? 'Cancel render' : (state.blender.uri ? 'Re-render view' : 'Render view'),
          state.blender.busy ? 'Stop the active Blender render' : 'Render this 3D view with Blender Cycles',
          () => { if (state.blender.busy) cancelBlenderRender(); else void runBlenderRender(); },
        );
        go.classList.add('is-primary');
        go.dataset.action = 'run-blender-render';
        runRow.append(go);
        toolDrawer.append(runRow);
        toolDrawer.append(el('div', 'cad-drawer-hint', state.blender.style === 'scene'
          ? 'Uses the .blend scene’s own camera, lights, and materials.'
          : 'Matches your current 3D orbit angle with editorial Cycles lighting.'));
        return;
      }
      if (state.panel === 'settings') {
        const saved = defaultUpAxis();
        const orient: CadOrientationState = state.orientation || {};
        const prog = orient.program || scene?.sourceProgram || null;
        const progStore = programOrientationsMap();
        const progSaved = prog ? progStore[prog.id] : null;
        const angleMatches = (entry) => {
          if (!entry) return false;
          if (!state.userOrbited) return entry.yaw == null && entry.pitch == null;
          return Number.isFinite(entry.yaw) && Number.isFinite(entry.pitch)
            && Math.abs(entry.yaw - state.yaw) < 0.03 && Math.abs(entry.pitch - state.pitch) < 0.03;
        };
        const progMatches = Boolean(progSaved && progSaved.upAxis === state.upAxis && angleMatches(progSaved));
        const saveProgramEntry = (programId, label) => {
          const entry = {
            programId,
            label,
            upAxis: state.upAxis,
            ...(state.userOrbited ? { yaw: Number(state.yaw.toFixed(4)), pitch: Number(state.pitch.toFixed(4)) } : {}),
          };
          const nextMap = { ...programOrientationsMap(), [programId]: { upAxis: entry.upAxis, label: entry.label, ...(entry.yaw != null ? { yaw: entry.yaw, pitch: entry.pitch } : {}) } };
          window.CAD_PROGRAM_ORIENTATIONS = nextMap;
          state.orientation = {
            source: 'program-saved',
            program: { id: programId, label, defaultUpAxis: prog?.defaultUpAxis || state.upAxis },
            reason: `Saved for ${label}`,
            confidence: 1,
          };
          window.dispatchEvent(new CustomEvent('cad-program-orientation-save', { detail: entry }));
          buildToolDrawer();
        };

        toolDrawer.append(drawerHead('Viewer settings'));
        if (scene.triParts.length) toolDrawer.append(el('div', 'cad-drawer-label', 'Render style'));
        const modeGrid = el('div', 'cad-drawer-pills is-3');
        modeGrid.setAttribute('role', 'group');
        modeGrid.setAttribute('aria-label', 'Render style');
        const styles = [['studio', 'Studio'], ['hairline', 'Hairline'], ['cartoon', 'Cartoon'], ['technical', 'Technical'], ['clay', 'Clay'], ['xray', 'X-Ray'], ['wireframe', 'Wire'], ['pbr', 'Materials'], ['matcap', 'MatCap']];
        for (const [id, label] of scene.triParts.length ? styles : []) {
          const b = drawerPill(label, `${MODE_LABELS[id]} rendering`, () => {
            setRenderMode(id);
            (toolDrawer.querySelector(`[data-render-mode="${id}"]`) as HTMLElement | null)?.focus();
          });
          b.dataset.renderMode = id;
          b.setAttribute('aria-pressed', String(state.renderMode === id));
          modeGrid.append(b);
        }
        toolDrawer.append(modeGrid);

        // Tools the profile keeps out of the toolbar stay one step away here.
        const shown = new Set([...hudRight.querySelectorAll<HTMLElement>('[data-action], .cad-tool-btn')].filter((b) => b.offsetParent).map((b) => b.dataset.action || b.dataset.tool));
        const extra = [['section', 'Section'], ['explode', 'Explode'], ['inspect', 'Inspect'], ['build', 'Build'], ['physics', 'Try It'], ['snapshots', 'Views'], ['layers', 'Layers'], ['look', 'Look'], ['blender', 'Cycles'], ['measure', 'Measure']]
          .filter(([id]) => !shown.has(id) && (scene.triParts.length || id === 'snapshots') && (id !== 'blender' || canBlenderRender()) && (id !== 'explode' || explodeGroups(scene).active > 1));
        if (extra.length) {
          toolDrawer.append(el('div', 'cad-drawer-label', 'More tools'));
          const more = el('div', 'cad-drawer-pills is-3');
          for (const [id, label] of extra) {
            const b = drawerPill(label, `Open ${label}`, () => (id === 'measure' ? setTool('measure') : toggleView(id)));
            b.dataset.more = id;
            more.append(b);
          }
          toolDrawer.append(more);
        }

        const projHead = el('div', 'cad-drawer-row');
        projHead.append(el('div', 'cad-drawer-label', 'Projection'));
        const projBadge = el('span', 'cad-orient-badge', MODE_LABELS[state.renderMode] || 'Studio');
        projBadge.title = `Remembered per rendering style (${MODE_LABELS[state.renderMode] || state.renderMode})`;
        projHead.append(projBadge);
        toolDrawer.append(projHead);
        const projGrid = el('div', 'cad-drawer-pills');
        projGrid.setAttribute('role', 'group');
        projGrid.setAttribute('aria-label', 'Projection');
        for (const [id, label, tip] of [
          ['isometric', 'Isometric', 'Parallel orthographic projection (remembered for this style)'],
          ['perspective', 'Perspective', '3D perspective projection (remembered for this style)'],
        ]) {
          const b = drawerPill(label, tip, () => {
            setProjection(id, { styleKey: state.renderMode });
            (toolDrawer.querySelector(`[data-projection="${id}"]`) as HTMLElement | null)?.focus();
          });
          b.dataset.projection = id;
          b.setAttribute('aria-pressed', String(state.projection === id));
          projGrid.append(b);
        }
        toolDrawer.append(projGrid);

        const axisHead = el('div', 'cad-drawer-row');
        axisHead.append(el('div', 'cad-drawer-label', 'Height axis (up)'));
        const badgeText = orient.source === 'program-saved' ? 'Saved'
          : orient.source === 'auto' ? 'Auto'
          : orient.source === 'manual' ? 'Manual'
          : orient.source === 'program-default' ? 'App std'
          : 'Default';
        const badge = el('span', 'cad-orient-badge', badgeText);
        if (orient.reason || prog) badge.title = prog ? `${prog.label} · ${orient.reason || badgeText}` : (orient.reason || badgeText);
        axisHead.append(badge);
        toolDrawer.append(axisHead);

        const hintAxis = progSaved?.upAxis || prog?.defaultUpAxis || saved;
        toolDrawer.append(axisPills(state.upAxis, (axis) => setUpAxis(axis), hintAxis, {
          ariaLabel: 'Height axis',
          hintLabel: progSaved ? 'app' : (prog?.defaultUpAxis ? 'std' : 'def'),
          hintTitle: (a) => progSaved
            ? `${a.toUpperCase()} — saved override for ${prog.label}`
            : (prog?.defaultUpAxis
              ? `${a.toUpperCase()} — ${prog.label} standard default`
              : `${a.toUpperCase()} — saved default height axis`),
        }));

        // Per-program orientation recall / save
        if (prog) {
          const progRow = el('div', progSaved ? 'cad-drawer-pills cad-prog-row' : 'cad-drawer-pills is-1');
          const progBtn = drawerPill(
            progMatches ? `Saved for ${prog.label}` : (progSaved ? `Update ${prog.label}` : `Save for ${prog.label}`),
            progMatches
              ? `Clanker Controller automatically recalls this orientation for ${prog.label} models`
              : `Remember ${state.upAxis.toUpperCase()}-up${state.userOrbited ? ' and view angle' : ''} for ${prog.label} models`,
            () => {
              saveProgramEntry(prog.id, prog.label);
              (toolDrawer.querySelector('[data-action="save-program-orientation"]') as HTMLElement | null)?.focus();
            },
          );
          progBtn.dataset.action = 'save-program-orientation';
          progBtn.disabled = progMatches;
          progRow.append(progBtn);
          if (progSaved) {
            const clearBtn = drawerPill('×', `Forget saved orientation for ${prog.label}`, () => {
              const nextMap = { ...programOrientationsMap() };
              delete nextMap[prog.id];
              window.CAD_PROGRAM_ORIENTATIONS = nextMap;
              window.dispatchEvent(new CustomEvent('cad-program-orientation-delete', { detail: { programId: prog.id } }));
              applyAutoOrient({ animate: true });
            });
            clearBtn.classList.add('cad-prog-clear');
            clearBtn.dataset.action = 'delete-program-orientation';
            clearBtn.setAttribute('aria-label', `Forget saved orientation for ${prog.label}`);
            progRow.append(clearBtn);
          }
          toolDrawer.append(progRow);
        } else {
          const sel = document.createElement('select');
          sel.className = 'cad-drawer-select';
          sel.dataset.action = 'assign-program-orientation';
          sel.setAttribute('aria-label', 'Save orientation for program');
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = `Save ${state.upAxis.toUpperCase()}-up for program…`;
          sel.append(placeholder);
          const choices = getProgramPresetChoices();
          for (const [pid, plabel, pStd] of choices) {
            const opt = document.createElement('option');
            opt.value = pid;
            const existing = progStore[pid];
            opt.textContent = existing ? `${plabel} (${existing.upAxis.toUpperCase()} custom)` : `${plabel} (${String(pStd || 'z').toUpperCase()} std)`;
            sel.append(opt);
          }
          sel.addEventListener('change', () => {
            const pid = sel.value;
            if (!pid) return;
            const entry = choices.find(([id]) => id === pid);
            if (entry) saveProgramEntry(entry[0], entry[1]);
          });
          toolDrawer.append(sel);
        }

        const isDefault = state.upAxis === saved;
        const canOpenAll = typeof window.CLANKER_OPEN_SETTINGS === 'function';
        const acts = el('div', canOpenAll ? 'cad-drawer-pills is-3' : 'cad-drawer-pills');
        const autoBtn = drawerPill('Auto', 'Auto-orient height axis and hero angle from geometry', () => {
          applyAutoOrient({ animate: true });
          (toolDrawer.querySelector('[data-action="auto-orient"]') as HTMLElement | null)?.focus();
        });
        autoBtn.dataset.action = 'auto-orient';
        acts.append(autoBtn);

        const saveBtn = drawerPill(
          isDefault ? 'Default' : 'Set default',
          isDefault ? `${state.upAxis.toUpperCase()} is already the default height axis` : `Use ${state.upAxis.toUpperCase()} as the default height axis in Clanker Controller`,
          () => {
            window.CAD_UP_AXIS = state.upAxis;
            window.dispatchEvent(new CustomEvent('cad-up-axis-save', { detail: { axis: state.upAxis } }));
            buildToolDrawer();
            (toolDrawer.querySelector('[data-action="save-up-axis"]') as HTMLElement | null)?.focus();
          },
        );
        saveBtn.dataset.action = 'save-up-axis';
        saveBtn.disabled = isDefault;
        acts.append(saveBtn);
        if (canOpenAll) {
          const allBtn = drawerPill('Settings', 'Open Clanker Controller settings', () => {
            window.CLANKER_OPEN_SETTINGS('look', '.cad-axis-picker');
          });
          allBtn.dataset.action = 'open-settings';
          acts.append(allBtn);
        }
        toolDrawer.append(acts);
        toolDrawer.append(el('div', 'cad-drawer-hint', orient.reason
          ? `${orient.reason} · turns floor, lighting, and ViewCube.`
          : 'Turns floor, lighting, and ViewCube.'));
        return;
      }
      if (state.panel === 'section') {
        const sec = state.section;
        const a = AXIS_INDEX[sec.axis];
        toolDrawer.append(drawerHead('Section view'));
        const cutRow = el('div', 'cad-drawer-pills is-3');
        cutRow.setAttribute('role', 'group');
        cutRow.setAttribute('aria-label', 'Cut shape');
        ['Half', 'Quarter', 'Corner'].forEach((label, i) => {
          const b = drawerPill(label, `${label} section`, () => { setSection(true, { cuts: i + 1 }); (toolDrawer.querySelector(`[data-cuts="${i + 1}"]`) as HTMLElement | null)?.focus(); });
          b.dataset.cuts = String(i + 1);
          b.setAttribute('aria-pressed', String((sec.also?.length || 0) === i));
          cutRow.append(b);
        });
        toolDrawer.append(cutRow);
        toolDrawer.append(axisPills(sec.axis, (axis) => setSection(true, { axis })));
        const lo = scene.bounds.min[a], hi = scene.bounds.max[a];
        const span = Math.max(1e-9, hi - lo);
        const row = el('div', 'cad-drawer-slider-row');
        const val = el('span', 'cad-drawer-val', `${formatNum(sec.offset, 1)} ${unit}`);
        const rng = document.createElement('input');
        rng.type = 'range'; rng.min = '0'; rng.max = '1000'; rng.step = '1';
        rng.className = 'cad-section-range';
        rng.setAttribute('aria-label', `Cut position along ${sec.axis.toUpperCase()}`);
        rng.value = String(Math.round(((sec.offset - lo) / span) * 1000));
        const moveCut = (offset) => {
          sec.offset = offset;
          const label = `${formatNum(offset, 1)} ${unit}`;
          val.textContent = label;
          rng.setAttribute('aria-valuetext', label);
          schedule();
        };
        rng.setAttribute('aria-valuetext', val.textContent);
        rng.addEventListener('input', () => moveCut(lo + (Number(rng.value) / 1000) * span));
        row.append(el('span', 'cad-drawer-label', sec.axis.toUpperCase()), rng, val);
        toolDrawer.append(row);
        for (const cut of sec.also || []) {
          const c = AXIS_INDEX[cut.axis], low = scene.bounds.min[c], range = Math.max(1e-9, scene.bounds.max[c] - low);
          const extraRow = el('div', 'cad-drawer-slider-row'), extraVal = el('span', 'cad-drawer-val', `${formatNum(cut.offset, 1)} ${unit}`), input = document.createElement('input');
          input.type = 'range'; input.min = '0'; input.max = '1000'; input.step = '1';
          input.setAttribute('aria-label', `Cut position along ${cut.axis.toUpperCase()}`);
          input.value = String(Math.round(((cut.offset - low) / range) * 1000));
          input.addEventListener('input', () => { cut.offset = low + (Number(input.value) / 1000) * range; extraVal.textContent = `${formatNum(cut.offset, 1)} ${unit}`; schedule(); });
          extraRow.append(el('span', 'cad-drawer-label', cut.axis.toUpperCase()), input, extraVal);
          toolDrawer.append(extraRow);
        }
        const acts = el('div', 'cad-drawer-pills is-3');
        const flip = drawerPill('Flip', 'Keep the other side of the cut', () => { sec.sign = -sec.sign; for (const c of sec.also || []) c.sign = -c.sign; schedule(); });
        flip.dataset.action = 'section-flip';
        acts.append(
          flip,
          drawerPill('Center', 'Move the cut to the middle of the model', () => {
            rng.value = '500';
            moveCut(scene.bounds.center[a]);
          }),
          drawerPill('Off', 'Remove the section cut', () => { setSection(false); viewBtns.section?.focus(); }),
        );
        toolDrawer.append(acts);
        toolDrawer.append(el('div', 'cad-drawer-hint', 'Hatched faces are cut material.'));
        return;
      }
      const ex = state.explode;
      toolDrawer.append(drawerHead('Exploded view'));
      toolDrawer.append(axisPills(ex.axis, (axis) => setExplode(true, { axis }), autoExplodeAxis(scene)));
      const row = el('div', 'cad-drawer-slider-row');
      const val = el('span', 'cad-drawer-val', `${Math.round(ex.amount * 100)}%`);
      const rng = document.createElement('input');
      rng.type = 'range'; rng.min = '0'; rng.max = '150'; rng.step = '1';
      rng.className = 'cad-explode-range';
      rng.setAttribute('aria-label', 'Explode distance');
      rng.value = String(Math.round(ex.amount * 100));
      rng.setAttribute('aria-valuetext', val.textContent);
      rng.addEventListener('input', () => {
        val.textContent = `${rng.value}%`;
        rng.setAttribute('aria-valuetext', val.textContent);
        setExplode(true, { amount: Number(rng.value) / 100, instant: true });
      });
      row.append(el('span', 'cad-drawer-label', 'Spread'), rng, val);
      toolDrawer.append(row);
      const acts = el('div', 'cad-drawer-pills');
      acts.append(
        drawerPill('Replay', 'Play the explosion again', () => setExplode(true, { replay: true })),
        drawerPill('Collapse', 'Animate back to the assembly', () => { setExplode(false); viewBtns.explode?.focus(); }),
      );
      toolDrawer.append(acts);
      const G = explodeGroups(scene);
      toolDrawer.append(el('div', 'cad-drawer-hint', `${G.active.toLocaleString('en-US')} ${G.byShell ? 'shells' : 'parts'} · measurements use assembled positions.`));
    };

    const syncDrawerTop = () => {
      // Compact .cad-hud spans the full stage (inset: 10px) to anchor its bottom pill, so let CSS position the drawer.
      if (root.classList.contains('is-compact')) toolDrawer.style.removeProperty('--cad-drawer-top');
      else toolDrawer.style.setProperty('--cad-drawer-top', `${Math.max(44, hud.offsetTop + hud.offsetHeight + 6)}px`);
    };

    const buildToolDrawer = () => {
      toolDrawer.replaceChildren();
      const allow2dMeasure = scene?.mode === '2d' && state.tool === 'measure';
      if (!scene || (!allow2dMeasure && (scene.mode !== '3d' || (state.tool === 'orbit' && !state.panel)))) {
        toolDrawer.hidden = true;
        return;
      }
      toolDrawer.hidden = false;
      syncDrawerTop();
      toolDrawer.dataset.panel = state.panel || state.tool;
      if (state.panel) {
        buildViewPanel();
        return;
      }

      if (state.tool === 'brush' || state.tool === 'fill' || state.tool === 'eraser') {
        const head = el('div', 'cad-drawer-row');
        head.append(el('span', 'cad-drawer-label', state.tool === 'brush' ? '3D Brush' : state.tool === 'fill' ? 'Smart Fill' : 'Eraser'));
        const closeD = el('button', 'cad-drawer-mini', 'Done');
        closeD.type = 'button';
        closeD.addEventListener('click', (e) => { e.stopPropagation(); setTool('orbit'); });
        head.append(closeD);
        toolDrawer.append(head);

        if (state.tool !== 'eraser') {
          const swRow = el('div', 'cad-swatches');
          for (const sw of PAINT_SWATCHES) {
            const b = el('button', 'cad-swatch');
            b.type = 'button';
            b.style.background = sw.hex;
            b.title = sw.name;
            b.setAttribute('aria-pressed', String(state.paintColor === sw.hex));
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              state.paintColor = sw.hex;
              swRow.querySelectorAll('.cad-swatch').forEach((n) => n.setAttribute('aria-pressed', String(n === b)));
              schedule();
            });
            swRow.append(b);
          }
          toolDrawer.append(swRow);
        }

        if (state.tool === 'brush' || state.tool === 'eraser') {
          const szRow = el('div', 'cad-drawer-slider-row');
          const rMm = (scene.bounds.radius * state.brushRatio).toFixed(1);
          const lbl = el('span', 'cad-drawer-label', `Size`);
          const val = el('span', 'cad-drawer-val', `${rMm} ${scene.unit || 'mm'}`);
          const rng = document.createElement('input');
          rng.type = 'range'; rng.min = '8'; rng.max = '85'; rng.step = '1';
          rng.value = String(Math.round(state.brushRatio * 1000));
          rng.addEventListener('input', () => {
            state.brushRatio = Number(rng.value) / 1000;
            val.textContent = `${(scene.bounds.radius * state.brushRatio).toFixed(1)} ${scene.unit || 'mm'}`;
            schedule();
          });
          szRow.append(lbl, rng, val);
          toolDrawer.append(szRow);
        }

        if (state.tool === 'fill') {
          const modeRow = el('div', 'cad-drawer-pills');
          const mkMode = (label, val) => {
            const b = el('button', 'cad-drawer-pill', label);
            b.type = 'button';
            b.setAttribute('aria-pressed', String(state.edgeDetection === val));
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              state.edgeDetection = val;
              buildToolDrawer();
            });
            return b;
          };
          modeRow.append(mkMode('Edge detection', true), mkMode('Same color', false));
          toolDrawer.append(modeRow);

          if (state.edgeDetection) {
            const angRow = el('div', 'cad-drawer-slider-row');
            const val = el('span', 'cad-drawer-val', `${state.smartFillAngle}°`);
            const rng = document.createElement('input');
            rng.type = 'range'; rng.min = '0'; rng.max = '80'; rng.step = '1';
            rng.value = String(state.smartFillAngle);
            rng.addEventListener('input', () => {
              state.smartFillAngle = Number(rng.value);
              val.textContent = `${state.smartFillAngle}°`;
            });
            angRow.append(el('span', 'cad-drawer-label', 'Angle'), rng, val);
            toolDrawer.append(angRow);
          }
        }

        const actRow = el('div', 'cad-drawer-actions');
        const undoBtn = el('button', 'cad-drawer-mini', 'Undo');
        undoBtn.type = 'button';
        undoBtn.title = 'Undo (Ctrl+Z)';
        undoBtn.disabled = !state.undoStack.length;
        undoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          performUndo();
        });
        const eraseAllBtn = el('button', 'cad-drawer-mini', 'Erase all');
        eraseAllBtn.type = 'button';
        eraseAllBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!state.brushStrokes.length && !state.filledFaces.length) return;
          pushUndo();
          state.fillPaint?.fill(0);
          state.brushStrokes = [];
          state.filledFaces = [];
          state.paintVersion += 1;
          state.decalVersion += 1;
          syncSelectionUi();
          buildToolDrawer();
          schedule();
        });
        actRow.append(undoBtn, eraseAllBtn);
        toolDrawer.append(actRow);
        toolDrawer.append(el('div', 'cad-drawer-hint', 'Right-drag to orbit · Scroll to zoom'));
        return;
      }

      if (state.tool === 'measure') {
        const head = el('div', 'cad-drawer-row');
        head.append(el('span', 'cad-drawer-label', 'Measure'));
        const unitBtn = el('button', 'cad-drawer-mini', state.measureUnit);
        unitBtn.type = 'button';
        unitBtn.title = 'Toggle mm / in';
        unitBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.measureUnit = state.measureUnit === 'mm' ? 'in' : 'mm';
          buildToolDrawer();
          schedule();
        });
        if (scene.unit !== 'units') head.append(unitBtn); // scans rarely say what their numbers mean
        toolDrawer.append(head);

        if (!state.measurements.length) {
          toolDrawer.append(el('div', 'cad-drawer-hint', scene.mode === '2d'
            ? (state.measurePickA ? 'Click second point (snaps to vertices & centers)…' : 'Click two points to measure distance (snaps to vertices & hole centers).')
            : (state.measurePickA ? 'Pick second face, hole, or point…' : 'Click a hole for Ø, or two faces for distance/angle.')));
        } else {
          const list = el('div', 'cad-measure-list');
          const k = unitScale(scene.unit || 'mm', state.measureUnit);
          for (const m of state.measurements) {
            const item = el('div', 'cad-measure-item');
            const info = el('div', 'cad-measure-info');
            const primary = el('strong', '', formatMeasureValue(m, scene.unit || 'mm', state.measureUnit));
            const sub = m.kind === 'diameter'
              ? `${m.label} · R ${formatNum(m.radius * k, 3)} ${state.measureUnit}${m.exact ? ' (CAD)' : ''}`
              : (scene.mode === '2d'
                ? `${m.label} · ΔX ${formatNum(m.delta[0] * k, 2)}, ΔY ${formatNum(m.delta[1] * k, 2)}`
                : `${m.label} · Δ ${formatNum(m.delta[0] * k, 1)}, ${formatNum(m.delta[1] * k, 1)}, ${formatNum(m.delta[2] * k, 1)}`);
            info.append(primary, el('span', '', sub));
            const del = el('button', 'cad-measure-del', '×');
            del.type = 'button';
            del.addEventListener('click', (e) => {
              e.stopPropagation();
              pushUndo();
              state.measurements = state.measurements.filter((x) => x.id !== m.id);
              syncSelectionUi();
              buildToolDrawer();
              schedule();
            });
            item.append(info, del);
            list.append(item);
          }
          toolDrawer.append(list);
        }
        if (state.measurements.length || state.undoStack.length || state.measurePickA) {
          const actRow = el('div', 'cad-drawer-actions');
          const undoM = el('button', 'cad-drawer-mini', 'Undo');
          undoM.type = 'button';
          undoM.title = 'Undo (Ctrl+Z)';
          undoM.disabled = !state.undoStack.length && !state.measurePickA;
          undoM.addEventListener('click', (e) => {
            e.stopPropagation();
            performUndo();
          });
          actRow.append(undoM);
          if (state.measurements.length) {
            const clearM = el('button', 'cad-drawer-mini', 'Clear all');
            clearM.type = 'button';
            clearM.title = 'Clear all measurements';
            clearM.addEventListener('click', (e) => {
              e.stopPropagation();
              pushUndo();
              state.measurements = [];
              state.measurePickA = null;
              syncSelectionUi();
              buildToolDrawer();
              schedule();
            });
            actRow.append(clearM);
          }
          toolDrawer.append(actRow);
        }
      }
    };

    const setTool = (next, panel = null) => {
      state.tool = next;
      state.panel = panel;
      clearReadout();
      if (next !== 'orbit') { panels?.stopMotion(); physicsPanel?.reset(); timeline?.close(); } // paint and measurements belong to the rest pose
      state.measurePickA = null;
      hoverHit = null;
      hoverFeature = null;
      fillPointer = null;
      stage.dataset.tool = next;
      hudRight.querySelectorAll<HTMLElement>('.cad-tool-btn').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.tool === next));
      });
      syncViewButtons();
      buildToolDrawer();
      schedule();
    };

    const clearReadout = () => { clearTimeout(readoutTimer); readoutTimer = 0; if (readout) { readout = null; schedule(); } };

    // ---- Domain profile: which looks, tools and panels the viewer opens with ----
    const syncBed = () => { state.bedLines = scene?.mode === '3d' && state.profile === 'print' && scene.triParts.length ? window.cadAnalysis.bedLines(scene, state.upAxis) : null; };
    const buildProfilePill = () => {
      const def = profileDef();
      profileSlot.hidden = !def || scene?.mode !== '3d';
      if (profileSlot.hidden) return;
      profileSlot.replaceChildren();
      const button = el('button', 'cad-profile-pill'), menu = el('div', 'cad-profile-menu');
      button.type = 'button';
      button.innerHTML = PROFILE_ICONS[state.profile];
      button.append(el('span', '', def.label));
      button.title = `${def.title} viewer${state.profileAuto ? ' (chosen from the file)' : ''} — click to change`;
      button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-label', `Viewer profile: ${def.title}`);
      menu.hidden = true; menu.setAttribute('role', 'menu');
      const auto = window.cadAnalysis.detectProfile(scene, storeKey);
      const items = [['', `Auto · ${window.cadAnalysis.PROFILES[auto].label}`, PROFILE_ICONS[auto]], ...window.cadAnalysis.PROFILE_IDS
        .filter((id) => (id === 'machine' ? scene.toolpath : id === 'spatial' ? scene.cloud : scene.triParts.length)).map((id) => [id, window.cadAnalysis.PROFILES[id].title, PROFILE_ICONS[id]])];
      for (const [id, label, icon] of items) {
        const item = el('button', 'cad-profile-item');
        item.type = 'button'; item.innerHTML = icon; item.append(el('span', '', label));
        item.dataset.profile = id || 'auto';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(id ? !state.profileAuto && state.profile === id : state.profileAuto));
        item.addEventListener('click', (e) => { e.stopPropagation(); setProfile(id); (profileSlot.querySelector('.cad-profile-pill') as HTMLElement | null)?.focus(); });
        menu.append(item);
      }
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.hidden = !menu.hidden;
        button.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) (menu.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus();
      });
      profileSlot.append(menu, button);
    };
    const closeProfileMenu = () => {
      const menu = profileSlot.querySelector<HTMLElement>('.cad-profile-menu');
      if (!menu || menu.hidden) return false;
      menu.hidden = true;
      profileSlot.querySelector('.cad-profile-pill')?.setAttribute('aria-expanded', 'false');
      return true;
    };
    /** '' or 'auto' returns to the profile detected from the file. */
    const setProfile = (id, { persist = true, keepLook = false } = {}) => {
      const A = window.cadAnalysis;
      if (!A || !scene || scene.mode !== '3d') return;
      const manual = A.PROFILE_IDS.includes(id);
      state.profileAuto = !manual;
      state.profile = manual ? id : A.detectProfile(scene, storeKey);
      if (persist) window.cadPanels.saveProfile(storeKey, manual ? id : '');
      if (!keepLook) state.renderMode = A.defaultModeFor(state.profile, scene);
      if (!keepLook || !initialCamera?.projection) state.projection = projectionFor(state.renderMode);
      if (!profileDef().tools.includes(state.tool)) state.tool = 'orbit';
      state.panel = null;
      panels?.stopMotion(); physicsPanel?.reset(); timeline?.close();
      if (state.analysis && state.analysis.kind !== 'diff') panels?.clearAnalysis();
      state.healthLines = null;
      if (scene.fea && state.profile === 'engineering') {
        state.analysis = A.simulationMap(scene, 'stress');
        state.paintVersion++;
        if (!keepLook) state.renderMode = 'hairline';
      }
      syncBed();
      buildHud();
      buildToolDrawer();
      showProgram();
      schedule();
    };
    /** Opens the player with the finished result on screen. */
    const showProgram = () => {
      if (!scene.toolpath || !timeline) return;
      timeline.close();
      if (timeline.open()) timeline.seek(Infinity);
      clearBar();
    };
    /** The player opens by itself here, so the first view moves up into the space it leaves. */
    let barCleared = false;
    const clearBar = () => {
      const inset = scene?.toolpath && !barCleared && !initialCamera ? state.motion?.inset || 0 : 0;
      if (!inset || !canvasSize.h) return;
      barCleared = true;
      state.zoom *= Math.max(0.6, 1 - inset / canvasSize.h); state.panY -= inset / 2;
    };
    const orientProgram = () => {
      const o = globalThis.cadParsers.resolveSceneOrientation(scene);
      state.orientation = o; state.upAxis = o.upAxis; state.yaw = o.yaw; state.pitch = o.pitch;
    };

    const buildHud = () => {
      hudLeft.replaceChildren();
      hudRight.replaceChildren();
      viewBtns = {};
      buildProfilePill();
      if (scene.mode === '3d') {
        hudLeft.hidden = true;
        const modeBtn = hudBtn(CAD_ICONS[state.renderMode], 'Shading', () => {
          const modes = profileModes();
          setRenderMode(modes[(modes.indexOf(state.renderMode) + 1) % modes.length]);
        });
        modeBtn.dataset.action = 'render-mode';
        viewBtns.renderMode = modeBtn;

        const projBtn = hudBtn(state.projection === 'isometric' ? CAD_ICONS.isometric : CAD_ICONS.perspective, 'Projection', () => {
          setProjection(state.projection === 'isometric' ? 'perspective' : 'isometric', { styleKey: state.renderMode });
        });
        projBtn.dataset.action = 'projection';
        viewBtns.projection = projBtn;
        const styleSeg = el('div', 'cad-hud-group cad-hud-seg');
        modeBtn.hidden = profileModes().length < 2;
        styleSeg.append(modeBtn, projBtn);
        hudRight.append(styleSeg);

        const toolSeg = el('div', 'cad-hud-group cad-hud-seg');
        for (const [id, tip] of [
          ['orbit', 'Orbit, zoom, and select parts'],
          ['brush', '3D Brush — paint directly on the surface (wraps corners)'],
          ['fill', 'Smart Fill — hover to preview, click to fill'],
          ['eraser', 'Eraser — remove 3D paint strokes or filled faces'],
          ['measure', scene.cloud || scene.toolpath ? 'Measure — distance between two points' : 'Measure — distance between faces, angles, and hole diameters'],
        ]) {
          if (profileDef() && !profileDef().tools.includes(id) && state.tool !== id) continue;
          const b = hudBtn(CAD_ICONS[id], tip, () => setTool(state.tool === id && id !== 'orbit' ? 'orbit' : id));
          b.classList.add('cad-tool-btn');
          b.dataset.tool = id;
          b.setAttribute('aria-pressed', String(state.tool === id));
          toolSeg.append(b);
        }
        hudRight.append(toolSeg);

        const viewSeg = el('div', 'cad-hud-group cad-hud-seg');
        const views = profileDef()?.views || ['section', 'explode'];
        // A multi-part print project can still be pulled apart.
        const canDesign = !scene.fea && !scene.cloud && !scene.rig && scene.triParts.length && scene.parts.every(p => p.triCount);
        const canFab = !scene.cloud && !scene.toolpath && scene.triParts.length > 0;
        const fabKinds = canFab && ['engineering', 'print'].includes(state.profile) ? ['build', 'physics'] : [];
        const kinds = [...views, ...fabKinds, ...(canDesign && ['engineering', 'print'].includes(state.profile) ? ['design'] : []), ...(state.profile === 'print' && scene.parts.length > 1 && !scene.faceRegions ? ['explode'] : []), ...(state.previous ? ['compare'] : [])];
        const VIEW_TIPS = {
          design: 'Design — dimensions, joints and assembly steps',
          build: 'Build — parts BOM, 3MF/STL/STEP export and 1:1 flat templates',
          physics: 'Try It — interactive offline Rapier3D physics sandbox',
          inspect: scene.fea ? 'Simulation — stress, displacement and yield factor' : state.profile === 'print' ? 'Pre-flight — mesh health, overhangs, plate fit' : 'Inspect — mass, parts list, wall, draft and clearance checks',
          snapshots: 'Saved views', look: 'Look — material channels, light, MatCaps, animation', layers: 'Layers — scrub through the print height', points: 'Points — size, budget, splats', program: 'Program — code, steps, checks and colours', compare: 'Compare with the previous version',
        };
        for (const kind of kinds) {
          if (kind === 'blender') continue;
          const b = hudBtn(CAD_ICONS[kind], VIEW_TIPS[kind] || kind, () => toggleView(kind));
          b.classList.add('cad-view-btn');
          b.dataset.action = kind;
          viewBtns[kind] = b;
          viewSeg.append(b);
        }
        if (timeline) {
          const b = hudBtn(CAD_ICONS.motion, 'Motion — timeline, camera paths, video and GLB export', () => toggleView('motion'));
          b.classList.add('cad-view-btn');
          b.dataset.action = 'motion';
          viewBtns.motion = b;
          viewSeg.append(b);
        }
        hudRight.append(viewSeg);
        if (canBlenderRender() && views.includes('blender')) {
          const blBtn = hudBtn(CAD_ICONS.blender, 'Blender Cycles 3D render preview', () => toggleView('blender'));
          blBtn.classList.add('cad-view-btn', 'cad-blender-toggle');
          blBtn.dataset.action = 'blender';
          viewBtns.blender = blBtn;
          hudRight.append(blBtn);
        }
        const settingsBtn = hudBtn(CAD_ICONS.settings, 'Viewer settings', () => toggleView('settings'));
        settingsBtn.classList.add('cad-view-btn');
        settingsBtn.dataset.action = 'settings';
        viewBtns.settings = settingsBtn;
        hudRight.append(settingsBtn);
        syncViewButtons();
      } else {
        hudLeft.hidden = false;
        hudLeft.append(hudBtn(CAD_ICONS.fit, 'Fit drawing to view (or double-click canvas)', () => {
          state.panX = 0; state.panY = 0; state.zoom = 1;
          schedule();
        }));
        const measureBtn = hudBtn(CAD_ICONS.measure, 'Measure distance — click two points (snaps to vertices & hole centers)', () => {
          const next = state.tool === 'measure' ? 'orbit' : 'measure';
          if (next === 'measure' && state.regionTool) {
            state.regionTool = false;
            stage.classList.remove('is-region-tool');
            hudRight.querySelector('[data-action="region"]')?.setAttribute('aria-pressed', 'false');
          }
          setTool(next);
        });
        measureBtn.classList.add('cad-tool-btn');
        measureBtn.dataset.tool = 'measure';
        measureBtn.setAttribute('aria-pressed', String(state.tool === 'measure'));
        hudRight.append(measureBtn);
        const boxBtn = hudBtn(CAD_ICONS.region, 'Highlight area — drag a box on the drawing', (btn) => {
          state.regionTool = !state.regionTool;
          if (state.regionTool && state.tool === 'measure') setTool('orbit');
          btn.setAttribute('aria-pressed', String(state.regionTool));
          stage.classList.toggle('is-region-tool', state.regionTool);
        });
        boxBtn.dataset.action = 'region';
        boxBtn.setAttribute('aria-pressed', 'false');
        hudRight.append(boxBtn);
      }

      if (hooks.onMarkup) {
        const paintBtn = hudBtn(CAD_ICONS.paint, 'Capture & annotate this view', async () => {
          const snap = await captureView();
          if (snap) hooks.onMarkup?.(snap);
        });
        paintBtn.classList.add('is-primary');
        paintBtn.dataset.action = 'markup';
        hudRight.append(paintBtn);
      }
      syncCompactHud();
    };

    const syncCompactHud = () => {
      const compactNow = root.classList.contains('is-compact');
      const buttons = [...hudRight.querySelectorAll<HTMLButtonElement>('.cad-hud-btn')];
      for (const b of buttons) b.classList.remove('cad-compact-hidden');
      if (!compactNow || !scene || scene.mode !== '3d') return;
      const keyOf = (b: HTMLButtonElement) => b.dataset.action || b.dataset.tool || '';
      const usable = buttons.filter((b) => !b.hidden);
      const find = (k: string, requireEnabled = false) => usable.find((b) => keyOf(b) === k && (!requireEnabled || !b.disabled));
      const kept = new Set<HTMLButtonElement>();
      const keep = (b?: HTMLButtonElement | null) => { if (b && kept.size < 5) kept.add(b); };
      // Compact inline preview keeps at most 5 essential controls; full tools appear when enlarged.
      keep(find('render-mode'));
      keep(find('projection'));
      const hasClips = Boolean(scene.rig?.clips?.length);
      const primaryPool = ['look', 'section', 'layers', 'points', 'program', 'inspect'];
      const secondaryPool = hasClips
        ? ['motion', 'blender', 'explode', 'inspect', 'look', 'design']
        : ['blender', 'explode', 'motion', 'inspect', 'look', 'design'];
      let primaryPicked = '';
      for (const k of primaryPool) {
        const hit = find(k, true);
        if (hit && !kept.has(hit)) { keep(hit); primaryPicked = k; break; }
      }
      if (!primaryPicked) {
        for (const k of primaryPool) {
          const hit = find(k);
          if (hit && !kept.has(hit)) { keep(hit); primaryPicked = k; break; }
        }
      }
      for (const k of secondaryPool) {
        if (kept.size >= 4) break;
        const hit = find(k, true);
        if (hit && !kept.has(hit)) keep(hit);
      }
      keep(find('settings'));
      // If fewer than 5 so far and other enabled view controls exist, fill up to 5 without adding paint/markup clutter.
      for (const k of [...secondaryPool, ...primaryPool]) {
        if (kept.size >= 5) break;
        const hit = find(k, true);
        if (hit && !kept.has(hit)) keep(hit);
      }
      for (const b of buttons) {
        if (!kept.has(b)) b.classList.add('cad-compact-hidden');
      }
    };

    const closePartContextMenu = () => {
      if (partCtxMenu) {
        partCtxMenu.remove();
        partCtxMenu = null;
      }
    };

    const togglePartHidden = (idx) => {
      pushUndo();
      if (state.hiddenParts.has(idx)) {
        state.hiddenParts.delete(idx);
      } else {
        state.hiddenParts.add(idx);
        state.selectedParts.delete(idx);
      }
      syncPartVisibilityUi();
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const isolatePart = (idx) => {
      pushUndo();
      state.hiddenParts.clear();
      for (let k = 0; k < scene.parts.length; k++) {
        if (k !== idx) {
          state.hiddenParts.add(k);
          state.selectedParts.delete(k);
        }
      }
      syncPartVisibilityUi();
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const showAllParts = () => {
      if (!state.hiddenParts.size) return;
      pushUndo();
      state.hiddenParts.clear();
      syncPartVisibilityUi();
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const openPartContextMenu = (partIdx, clientX, clientY) => {
      closePartContextMenu();
      if (!scene || !scene.parts.length) return false;
      const is2d = scene.mode === '2d';
      const noun = is2d ? 'layer' : 'part';
      const plural = is2d ? 'layers' : 'parts';
      const validPart = partIdx >= 0 && partIdx < scene.parts.length;
      const isHidden = validPart && state.hiddenParts.has(partIdx);
      const isOnlyVisible = validPart && !isHidden && scene.parts.length > 1 && state.hiddenParts.size === scene.parts.length - 1;
      const items = [];
      if (validPart) {
        if (!is2d && scene.parts[partIdx]?.bounds) {
          items.push({
            action: 'focus',
            icon: CAD_ICONS.isolate,
            label: `Focus ${noun}`,
            run: () => {
              const b = scene.parts[partIdx].bounds;
              state.sceneCamera = null;
              state.frame = { center: b.center, radius: b.radius, bounds: b, focusParts: new Set([partIdx]), source: 'manual-part' };
              state.zoom = 1; state.panX = 0; state.panY = 0;
              schedule();
            },
          });
        }
        items.push({
          action: isHidden ? 'show' : 'hide',
          icon: isHidden ? CAD_ICONS.eye : CAD_ICONS.eyeOff,
          label: isHidden ? `Show ${noun}` : `Hide ${noun}`,
          run: () => togglePartHidden(partIdx),
        });
        if (scene.parts.length > 1 && !isOnlyVisible) {
          items.push({
            action: 'isolate',
            icon: CAD_ICONS.isolate,
            label: `Isolate ${noun}`,
            run: () => isolatePart(partIdx),
          });
        }
      }
      if (!is2d && state.frame) {
        items.push({
          action: 'fit-all',
          icon: CAD_ICONS.eye,
          label: 'Fit whole scene',
          run: () => {
            state.sceneCamera = null;
            state.frame = null;
            state.zoom = 1; state.panX = 0; state.panY = 0;
            schedule();
          },
        });
      }
      if (state.hiddenParts.size > 0) {
        items.push({
          action: 'show-all',
          icon: CAD_ICONS.eye,
          label: `Show all ${plural}`,
          run: () => showAllParts(),
        });
      }
      if (!items.length) return false;

      const menu = el('div', 'image-context-menu cad-part-ctx');
      menu.setAttribute('role', 'menu');
      for (const item of items) {
        const btn = el('button', 'image-context-item');
        btn.type = 'button';
        btn.setAttribute('role', 'menuitem');
        btn.dataset.action = item.action;
        const ico = el('span', 'cad-ctx-ico');
        ico.innerHTML = item.icon;
        btn.append(ico, el('span', '', item.label));
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          item.run();
        });
        menu.append(btn);
      }
      menu.style.left = `${clientX}px`;
      menu.style.top = `${clientY}px`;
      document.body.append(menu);
      const rect = menu.getBoundingClientRect();
      const pad = 8;
      const left = Math.max(pad, Math.min(clientX, window.innerWidth - rect.width - pad));
      const top = Math.max(pad, Math.min(clientY, window.innerHeight - rect.height - pad));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      partCtxMenu = menu;
      return true;
    };

    const togglePartsGroupHidden = (partIds) => {
      if (!partIds.length) return;
      pushUndo();
      const allHidden = partIds.every((id) => state.hiddenParts.has(id));
      for (const id of partIds) {
        if (allHidden) state.hiddenParts.delete(id);
        else { state.hiddenParts.add(id); state.selectedParts.delete(id); }
      }
      syncPartVisibilityUi();
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const isolatePartsGroup = (partIds) => {
      pushUndo();
      const keep = new Set(partIds);
      state.hiddenParts.clear();
      for (let k = 0; k < scene.parts.length; k++) {
        if (!keep.has(k)) {
          state.hiddenParts.add(k);
          state.selectedParts.delete(k);
        }
      }
      syncPartVisibilityUi();
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const openGroupContextMenu = (groupName, partIds, clientX, clientY) => {
      closePartContextMenu();
      if (!scene || !partIds.length) return false;
      const allHidden = partIds.every((id) => state.hiddenParts.has(id));
      const isOnlyVisible = !allHidden && scene.parts.length > partIds.length && state.hiddenParts.size === scene.parts.length - partIds.length;
      const items = [{
        action: allHidden ? 'show' : 'hide',
        icon: allHidden ? CAD_ICONS.eye : CAD_ICONS.eyeOff,
        label: allHidden ? 'Show subassembly' : 'Hide subassembly',
        run: () => togglePartsGroupHidden(partIds),
      }];
      if (scene.parts.length > partIds.length && !isOnlyVisible) {
        items.push({
          action: 'isolate',
          icon: CAD_ICONS.isolate,
          label: 'Isolate subassembly',
          run: () => isolatePartsGroup(partIds),
        });
      }
      if (state.hiddenParts.size > 0) {
        items.push({
          action: 'show-all',
          icon: CAD_ICONS.eye,
          label: 'Show all parts',
          run: () => showAllParts(),
        });
      }
      const menu = el('div', 'image-context-menu cad-part-ctx');
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', groupName);
      for (const item of items) {
        const btn = el('button', 'image-context-item');
        btn.type = 'button';
        btn.setAttribute('role', 'menuitem');
        btn.dataset.action = item.action;
        const ico = el('span', 'cad-ctx-ico');
        ico.innerHTML = item.icon;
        btn.append(ico, el('span', '', item.label));
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          item.run();
        });
        menu.append(btn);
      }
      menu.style.left = `${clientX}px`;
      menu.style.top = `${clientY}px`;
      document.body.append(menu);
      const rect = menu.getBoundingClientRect();
      const pad = 8;
      menu.style.left = `${Math.max(pad, Math.min(clientX, window.innerWidth - rect.width - pad))}px`;
      menu.style.top = `${Math.max(pad, Math.min(clientY, window.innerHeight - rect.height - pad))}px`;
      partCtxMenu = menu;
      return true;
    };

    const collectTreeParts = (node, out = []) => {
      if (!node) return out;
      if (node.kind === 'part') out.push(node.part);
      else if (Array.isArray(node.children)) for (const ch of node.children) collectTreeParts(ch, out);
      return out;
    };

    const buildPartsBar = () => {
      closePartContextMenu();
      assemblySlot.replaceChildren();
      assemblyMenu.replaceChildren();
      ensureAssemblyMenu = null;
      assemblyBtn = null;
      assemblyCountEl = null;
      syncPartVisibilityUi = () => {};
      setAssemblyOpen(false);
      if (scene.toolpath) { if (program) assemblySlot.append(program.badge); return; }

      const is2d = scene.mode === '2d';
      const titleLabel = is2d ? 'Layers' : 'Assembly';
      const noun = is2d ? 'layer' : 'part';
      const tree = !is2d && Array.isArray(scene.assemblyTree) && scene.assemblyTree.some((n) => n.kind === 'assembly')
        ? scene.assemblyTree
        : null;

      if (scene.parts.length > 0) {
        assemblyBtn = el('button', 'cad-assembly-btn');
        assemblyBtn.type = 'button';
        assemblyBtn.setAttribute('aria-haspopup', 'menu');
        assemblyBtn.setAttribute('aria-expanded', 'false');
        assemblyBtn.title = `Show all ${scene.parts.length} ${is2d ? 'layers' : 'assembly parts'}`;

        const ico = el('span', 'cad-assembly-ico');
        ico.innerHTML = CAD_ICONS.assembly;
        const dots = el('span', 'cad-assembly-dots');
        for (const p of scene.parts.slice(0, 4)) {
          const d = el('i', 'cad-part-dot');
          d.style.background = p.color;
          dots.append(d);
        }
        const lbl = el('span', 'cad-assembly-label', titleLabel);
        assemblyCountEl = el('span', 'cad-assembly-count', String(scene.parts.length));
        const chev = el('span', 'cad-assembly-chev');
        chev.innerHTML = CAD_ICONS.chevron;
        assemblyBtn.append(ico, lbl, dots, assemblyCountEl, chev);
        assemblyBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          setAssemblyOpen(assemblyMenu.hidden);
        });
        assemblySlot.append(assemblyBtn);

        const menuHead = el('div', 'cad-assembly-head');
        const headRight = el('div', 'cad-assembly-head-right');
        const subEl = el('span', 'cad-assembly-sub', `${scene.parts.length} ${is2d ? (scene.parts.length === 1 ? 'layer' : 'layers') : (scene.parts.length === 1 ? 'part' : 'parts')}`);
        headRight.append(subEl);
        const list = el('div', 'cad-assembly-list') as HTMLDivElement & { _syncExpandAllLabel?: () => void };
        if (tree) {
          list.classList.add('is-tree');
          const expandAllBtn = el('button', 'cad-drawer-mini cad-tree-expand-all', 'Expand all');
          expandAllBtn.type = 'button';
          const syncExpandAllLabel = () => {
            const branches = [...list.querySelectorAll<HTMLElement>('.cad-tree-node')];
            const anyClosed = branches.some((n) => !n.classList.contains('is-open'));
            expandAllBtn.textContent = anyClosed ? 'Expand all' : 'Collapse';
            expandAllBtn.title = anyClosed ? 'Expand all subassemblies' : 'Collapse subassemblies';
          };
          expandAllBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            const branches = [...list.querySelectorAll<HTMLElement>('.cad-tree-node')];
            const expand = branches.some((n) => !n.classList.contains('is-open'));
            for (const branch of branches) {
              const depth = Number(branch.dataset.depth || 0);
              const open = expand || (depth === 0 && tree.length === 1);
              branch.classList.toggle('is-open', open);
              const twist = branch.querySelector(':scope > .cad-tree-row > .cad-tree-twist');
              if (twist) twist.setAttribute('aria-expanded', String(open));
              const body = branch.querySelector(':scope > .cad-tree-children') as HTMLElement | null;
              if (body) body.hidden = !open;
            }
            syncExpandAllLabel();
          });
          headRight.append(expandAllBtn);
          list._syncExpandAllLabel = syncExpandAllLabel;
        }
        const showAllBtn = el('button', 'cad-drawer-mini cad-layers-showall', 'Show all');
        showAllBtn.type = 'button';
        showAllBtn.hidden = state.hiddenParts.size === 0;
        showAllBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          closePartContextMenu();
          showAllParts();
        });
        headRight.append(showAllBtn);
        menuHead.append(el('span', 'cad-assembly-title', titleLabel), headRight);

        syncPartVisibilityUi = () => {
          showAllBtn.hidden = state.hiddenParts.size === 0;
          list.querySelectorAll<HTMLElement>('.cad-layer-row').forEach((row) => {
            const idx = Number(row.dataset.part);
            const isHidden = state.hiddenParts.has(idx);
            row.classList.toggle('is-hidden', isHidden);
            const eye = row.querySelector('.cad-layer-eye') as HTMLElement | null;
            if (eye) {
              eye.innerHTML = isHidden ? CAD_ICONS.eyeOff : CAD_ICONS.eye;
              eye.setAttribute('aria-pressed', String(isHidden));
              eye.title = isHidden ? `Show ${noun} ${scene.parts[idx]?.name || ''}` : `Hide ${noun} ${scene.parts[idx]?.name || ''}`;
            }
          });
          list.querySelectorAll<HTMLElement>('.cad-tree-row').forEach((row) => {
            const ids = (row.dataset.parts || '').split(',').filter(Boolean).map(Number);
            const hiddenCnt = ids.filter((id) => state.hiddenParts.has(id)).length;
            const allHidden = ids.length > 0 && hiddenCnt === ids.length;
            const someHidden = hiddenCnt > 0 && hiddenCnt < ids.length;
            row.classList.toggle('is-hidden', allHidden);
            row.classList.toggle('is-partial-hidden', someHidden);
            const eye = row.querySelector(':scope > .cad-layer-eye') as HTMLElement | null;
            if (eye) {
              eye.innerHTML = allHidden ? CAD_ICONS.eyeOff : CAD_ICONS.eye;
              eye.setAttribute('aria-pressed', String(allHidden));
              eye.title = allHidden ? `Show subassembly ${row.dataset.name || ''}` : `Hide subassembly ${row.dataset.name || ''}`;
            }
          });
        };

        const makePartRow = (i, stripPath = false) => {
          const p = scene.parts[i];
          const displayName = stripPath
            ? (String(p.name || '').split(/\s*(?:\/|::|\\)\s*/).filter(Boolean).at(-1) || p.name)
            : p.name;
          const chip = el('button', 'cad-part-chip');
          chip.type = 'button';
          chip.setAttribute('role', 'menuitemcheckbox');
          chip.dataset.part = String(i);
          chip.setAttribute('aria-pressed', 'false');
          chip.title = `${p.name} (right-click for hide / isolate)`;
          const dot = el('i', 'cad-part-dot');
          dot.style.background = p.color;
          const nameSpan = el('span', 'cad-part-name', displayName);
          chip.append(dot, nameSpan);
          if (p.count > 0) {
            const cnt = el('span', 'cad-part-count', p.count.toLocaleString('en-US'));
            cnt.setAttribute('aria-hidden', 'true');
            chip.append(cnt);
          }
          chip.addEventListener('click', (event) => {
            event.stopPropagation();
            closePartContextMenu();
            if (state.hiddenParts.has(i)) { state.hiddenParts.delete(i); syncPartVisibilityUi(); }
            if (state.selectedParts.has(i)) state.selectedParts.delete(i);
            else state.selectedParts.add(i);
            syncSelectionUi();
            schedule();
          });
          const row = el('div', 'cad-layer-row');
          row.dataset.part = String(i);
          row.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            event.stopPropagation();
            openPartContextMenu(i, event.clientX, event.clientY);
          });
          const eye = el('button', 'cad-layer-eye');
          eye.type = 'button';
          eye.innerHTML = state.hiddenParts.has(i) ? CAD_ICONS.eyeOff : CAD_ICONS.eye;
          eye.setAttribute('aria-pressed', String(state.hiddenParts.has(i)));
          eye.setAttribute('aria-label', `Toggle visibility of ${p.name}`);
          eye.title = state.hiddenParts.has(i) ? `Show ${noun} ${p.name}` : `Hide ${noun} ${p.name}`;
          eye.addEventListener('click', (event) => {
            event.stopPropagation();
            closePartContextMenu();
            togglePartHidden(i);
          });
          row.append(chip, eye);
          return row;
        };

        const appendTreeNodes = (container, nodes, depth) => {
          for (const node of nodes) {
            if (node.kind === 'part') {
              container.append(makePartRow(node.part, depth > 0));
              continue;
            }
            const partIds = collectTreeParts(node);
            if (!partIds.length) continue;
            const branch = el('div', 'cad-tree-node');
            branch.dataset.depth = String(depth);
            const defaultOpen = depth === 0 && tree.length === 1;
            branch.classList.toggle('is-open', defaultOpen);

            const row = el('div', 'cad-tree-row');
            row.dataset.parts = partIds.join(',');
            row.dataset.name = node.name;
            row.addEventListener('contextmenu', (event) => {
              event.preventDefault();
              event.stopPropagation();
              openGroupContextMenu(node.name, partIds, event.clientX, event.clientY);
            });

            const twist = el('button', 'cad-tree-twist');
            twist.type = 'button';
            twist.innerHTML = CAD_ICONS.chevronRight;
            twist.setAttribute('aria-expanded', String(defaultOpen));
            twist.setAttribute('aria-label', `${defaultOpen ? 'Collapse' : 'Expand'} ${node.name}`);
            twist.title = `Expand / collapse ${node.name}`;

            const childrenEl = el('div', 'cad-tree-children');
            childrenEl.hidden = !defaultOpen;
            appendTreeNodes(childrenEl, node.children, depth + 1);

            const toggleBranch = () => {
              const open = !branch.classList.contains('is-open');
              branch.classList.toggle('is-open', open);
              twist.setAttribute('aria-expanded', String(open));
              twist.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} ${node.name}`);
              childrenEl.hidden = !open;
              list._syncExpandAllLabel?.();
            };

            twist.addEventListener('click', (event) => {
              event.stopPropagation();
              closePartContextMenu();
              toggleBranch();
            });

            const groupBtn = el('button', 'cad-tree-group-btn');
            groupBtn.type = 'button';
            groupBtn.dataset.parts = partIds.join(',');
            groupBtn.setAttribute('aria-pressed', 'false');
            groupBtn.title = `${node.name} (${partIds.length} parts — click to select, double-click to expand)`;
            const gIco = el('span', 'cad-tree-ico');
            gIco.innerHTML = CAD_ICONS.subassembly;
            const gName = el('span', 'cad-part-name', node.name);
            const gCnt = el('span', 'cad-part-count', String(partIds.length));
            gCnt.setAttribute('aria-hidden', 'true');
            groupBtn.append(gIco, gName, gCnt);
            groupBtn.addEventListener('click', (event) => {
              event.stopPropagation();
              closePartContextMenu();
              const allSelected = partIds.every((id) => state.selectedParts.has(id));
              for (const id of partIds) {
                if (allSelected) state.selectedParts.delete(id);
                else { state.hiddenParts.delete(id); state.selectedParts.add(id); }
              }
              syncPartVisibilityUi();
              syncSelectionUi();
              schedule();
            });
            groupBtn.addEventListener('dblclick', (event) => {
              event.stopPropagation();
              toggleBranch();
            });

            const eye = el('button', 'cad-layer-eye');
            eye.type = 'button';
            eye.innerHTML = CAD_ICONS.eye;
            eye.setAttribute('aria-pressed', 'false');
            eye.setAttribute('aria-label', `Toggle visibility of ${node.name}`);
            eye.title = `Hide subassembly ${node.name}`;
            eye.addEventListener('click', (event) => {
              event.stopPropagation();
              closePartContextMenu();
              togglePartsGroupHidden(partIds);
            });

            row.append(twist, groupBtn, eye);
            branch.append(row, childrenEl);
            container.append(branch);
          }
        };

        if (tree) {
          ensureAssemblyMenu = () => {
            appendTreeNodes(list, tree, 0);
            list._syncExpandAllLabel?.();
            syncPartVisibilityUi();
            syncSelectionUi();
            assemblyMenu.append(menuHead, list);
          };
        } else {
          ensureAssemblyMenu = () => {
            const frag = document.createDocumentFragment();
            for (let i = 0; i < scene.parts.length; i++) frag.append(makePartRow(i, false));
            list.append(frag);
            syncPartVisibilityUi();
            syncSelectionUi();
            assemblyMenu.append(menuHead, list);
          };
        }
      }
      noteBadge.textContent = scene.stats.note || '';
      noteBadge.hidden = !scene.stats.note || !selActions.hidden;
    };

    const sendView = async () => {
      if (!hooks.onAttachView) return;
      // The picture keeps the shape of the window, so the camera numbers describe exactly what it shows.
      const { w, h } = canvasSize, k = Math.min(2, 1600 / Math.max(1, w, h));
      const snap = w > 0 && h > 0 ? await captureView(w * k, h * k) : await captureView();
      if (snap) hooks.onAttachView?.(snap);
    };
    attachViewBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      attachViewBtn.disabled = true;
      try { await sendView(); } finally { attachViewBtn.disabled = false; }
    });
    askBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const info = metadata();
      if (info && hooks.onAnswerSelection) hooks.onAnswerSelection(info);
    });
    clearBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const hasUndoable = state.regions.length || state.measurements.length || state.measurePickA || state.brushStrokes.length || state.filledFaces.length;
      if (hasUndoable) pushUndo();
      state.selectedParts.clear();
      state.regions = [];
      state.measurements = [];
      state.measurePickA = null;
      if (state.brushStrokes.length || state.filledFaces.length) {
        state.fillPaint?.fill(0);
        state.brushStrokes = [];
        state.filledFaces = [];
        state.paintVersion += 1;
        state.decalVersion += 1;
      }
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    });

    let posed = null; // pickable stand-in for the animated pose
    let posedBvhRef = null;
    const pick = (lx, ly, w, h, cam = lastCam) => {
      if (state.pose && posed?.poseRef !== state.pose) {
        if (!posed || posed._base !== scene) {
          const baseBvh = getBVH(scene);
          posedBvhRef = {
            ...baseBvh,
            boxes: new Float32Array(baseBvh.boxes),
            ex: null,
            offsets: null,
            offsetVersion: -1,
          };
          posed = {
            ...scene,
            _base: scene,
            _pickBvh: posedBvhRef,
            _bvh: null,
            _topo: null,
            _gpuData: null,
            poseRef: state.pose,
            positions: state.pose.positions,
          };
        } else {
          posed.poseRef = state.pose;
          posed.positions = state.pose.positions;
          posed._topo = null;
        }
        refitBVH(posedBvhRef, state.pose.positions);
      }
      const hit = scene.triParts.length ? pickHit3D(state.pose ? posed : scene, cam, lx, ly, w, h, {
        offsets: state.explodeOffsets,
        offsetVersion: state.explodeVersion,
        clip: caps().section ? sectionPlane(scene, state) : null,
        hidden: state.hiddenParts,
      }) : null;
      if (scene.toolpath) return pickMove(lx, ly, w, h, cam);
      if (hit || !scene.cloud) return hit;
      const i = window.cadAnalysis.pickCloud(scene.cloud, cam.vp, lx, ly, w, h);
      return i < 0 ? null : { point: [...scene.cloud.positions.subarray(i * 3, i * 3 + 3)], normal: cam.forward.map((v) => -v), part: 0, group: -1, triIdx: -1 };
    };
    /** Measuring snaps to the nearer end of a move: corners are what the drawing dimensions. */
    const pickMove = (lx, ly, w, h, cam) => {
      const i = program ? program.pick(cam.vp, lx, ly, w, h) : -1;
      if (i < 0) return null;
      const P = scene.toolpath.points, ends = [i * 3, i * 3 + 3].map((o) => [P[o], P[o + 1], P[o + 2]]);
      const off = (p) => { const s = projectToScreen(p, cam, w, h); return s ? Math.hypot(s.x - lx, s.y - ly) : Infinity; };
      return { point: off(ends[0]) < off(ends[1]) ? ends[0] : ends[1], normal: cam.forward.map((v) => -v), part: 0, group: -1, triIdx: -1 };
    };
    const featureAt = (hit, lx, ly, rect, cam = lastCam) => (hit.triIdx < 0 ? { kind: 'point', point: hit.point, hitPoint: hit.point, normal: hit.normal, group: -1 } : analyzeFeature(scene, hit, cam, lx, ly, rect.width, rect.height));

    /** After a short rest on a face, name it: hole diameter, fillet radius or face area. */
    const scheduleReadout = (lx, ly, rect) => {
      clearReadout();
      if (state.profile !== 'engineering' || state.tool !== 'orbit' || state.panel === 'settings' || scene.triParts.length > 400000 || !scene.triParts.length || !window.cadAnalysis) return;
      readoutTimer = window.setTimeout(() => {
        if (disposed || drag || !lastCam) return;
        const hit = pick(lx, ly, rect.width, rect.height);
        if (hit && 'u' in hit && scene.fea && ['stress', 'displacement'].includes(state.analysis?.kind)) {
          // Interpolate the unscaled nodal fields on the displayed surface.
          const i = hit.triIdx * 3, { u, v } = hit;
          const sample = (a: Float32Array) => Number((a[i] * (1 - u - v) + a[i + 1] * u + a[i + 2] * v).toPrecision(4));
          const level = Math.abs(state.motion?.frame?.load ?? 1), show = (a: Float32Array) => Number((sample(a) * level).toPrecision(4));
          const text = show(scene.fea.stress) + ' MPa · ' + show(scene.fea.displacement) + ' mm';
          readout = { x: lx, y: ly, text, feature: { kind: 'point' } };
          schedule();
          return;
        }
        const feature = hit && featureAt(hit, lx, ly, rect, { ...lastCam, worldPerPx: lastCam.worldPerPx / 3 }); // only name an edge when the pointer is right on it
        if (!feature) return;
        const round = feature.kind === 'cylinder' && feature.triangles?.length && feature.center;
        const basis = round ? orthoBasis(feature.axisDir || feature.normal) : null;
        const coverage = round ? window.cadAnalysis.arcCoverage(scene, feature.triangles, feature.center, basis.x, basis.y) : 360;
        const text = window.cadAnalysis.describeFeature(feature, scene, coverage);
        if (text) { readout = { x: lx, y: ly, text, feature, full: coverage >= 200 }; schedule(); }
      }, 140);
    };

    const pointInQuad = (px, py, q) => {
      let pos = 0, neg = 0;
      for (let i = 0; i < 4; i++) {
        const a = q[i], b = q[(i + 1) % 4];
        const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
        if (cross > 0) pos += 1;
        else if (cross < 0) neg += 1;
      }
      return pos === 0 || neg === 0;
    };

    const hitGizmo = (x, y) => {
      if (!gizmoHits) return null;
      for (const c of gizmoHits.corners) {
        if (Math.hypot(x - c.x, y - c.y) <= c.r) return c;
      }
      for (let i = gizmoHits.faces.length - 1; i >= 0; i--) {
        const f = gizmoHits.faces[i];
        if (pointInQuad(x, y, f.quad)) return f;
      }
      return null;
    };

    const inGizmoZone = (x, y) => Boolean(gizmoHits && Math.hypot(x - gizmoHits.cx, y - gizmoHits.cy) <= gizmoHits.r);

    const pick2DPart = (x, y) => pick2DPartAt(scene, state, last2DHit.view, x, y);

    const apply2DMeasureClick = (lx, ly) => {
      const view = last2DHit.view;
      if (!view) return;
      const snap = find2DSnap(scene, state, view, lx, ly);
      const pt = snap ? [snap.wx, snap.wy, 0] : [...view.toWorld(lx, ly), 0];
      pushUndo();
      if (!state.measurePickA) {
        state.measurePickA = pt;
      } else {
        const dx = pt[0] - state.measurePickA[0];
        const dy = pt[1] - state.measurePickA[1];
        const dist = Math.hypot(dx, dy);
        if (dist > 1e-5) {
          state.measurements.push({
            id: `m2d-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'distance',
            label: '2D Distance',
            value: dist,
            delta: [Math.abs(dx), Math.abs(dy), 0],
            p1: state.measurePickA,
            p2: pt,
          });
        }
        state.measurePickA = null;
      }
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    const fillTriangles = (seed) => smartFillTriangles(scene, seed, ensureFillPaint(), {
      angleDeg: state.smartFillAngle, edgeDetection: state.edgeDetection,
    });

    const updateFillPreview = (w, h) => {
      let hit = null;
      if (fillPointer && state.tool === 'fill' && !state.regionTool && !drag && !anim && !explodeAnim) {
        const rect = canvas.getBoundingClientRect();
        const x = fillPointer.x - rect.left, y = fillPointer.y - rect.top;
        if (x >= 0 && y >= 0 && x < rect.width && y < rect.height && !inGizmoZone(x, y) && !hitGizmo(x, y)) {
          hit = pick(x, y, w, h, computeCamera(scene, state, w, h));
        }
      }
      if (!hit) {
        fillHover = state.fillPreview = null;
        return;
      }
      const fp = ensureFillPaint();
      const { paintVersion, paintColor, smartFillAngle, edgeDetection } = state;
      if (fillHover?.paintVersion === paintVersion && fillHover.paintColor === paintColor &&
          fillHover.smartFillAngle === smartFillAngle && fillHover.edgeDetection === edgeDetection &&
          (fillHover.seed === hit.triIdx || fillHover.region?.has(hit.triIdx))) return;
      const tris = fillTriangles(hit.triIdx);
      // When edge detection uses the angle alone, every triangle in this region produces the same fill.
      const region = edgeDetection && smartFillAngle > 0.5 ? new Set(tris) : null;
      fillHover = { seed: hit.triIdx, region, paintVersion, paintColor, smartFillAngle, edgeDetection };
      if (!fillPreviewScratch || fillPreviewScratch.length !== fp.length) {
        fillPreviewScratch = new Float32Array(fp.length);
      }
      fillPreviewScratch.set(state.displayPaint || fp);
      const tint = hexToRgb01(paintColor).map((value) => value * 0.7 + 0.3);
      paintTriangles(fillPreviewScratch, tris, tint);
      state.fillPreview = fillPreviewScratch;
      state.fillPreviewVersion = (state.fillPreviewVersion || 0) + 1;
    };

    const eraseAtHit = (hit) => {
      if (!hit || !scene) return;
      const rErase = scene.bounds.radius * state.brushRatio * 1.6;
      const beforeStrokes = state.brushStrokes.length;
      state.brushStrokes = state.brushStrokes.filter((s) => !s.points.some((pt) => dist3(pt, hit.point) <= rErase));
      let changed = state.brushStrokes.length !== beforeStrokes;
      if (state.fillPaint && hit.triIdx >= 0) {
        const o = hit.triIdx * 12;
        if (state.fillPaint[o + 3] > 0.5) {
          const tris = smartFillTriangles(scene, hit.triIdx, state.fillPaint, { edgeDetection: false });
          for (const t of tris) {
            const to = t * 12;
            for (let k = 0; k < 12; k++) state.fillPaint[to + k] = 0;
          }
          state.filledFaces = state.filledFaces.filter((f) => !tris.includes(f.seedTri));
          state.paintVersion += 1;
          changed = true;
        }
      }
      if (changed) {
        state.decalVersion += 1;
        syncSelectionUi();
        schedule();
      }
    };

    const applyMeasureClick = (hit, lx, ly, rect) => {
      const feat = featureAt(hit, lx, ly, rect);
      if (!feat) return;
      pushUndo();
      if (!state.measurePickA) {
        const single = computeSingleMeasurement(feat);
        if (single) {
          state.measurements.push(single);
        }
        state.measurePickA = feat;
      } else {
        const pair = computePairMeasurement(state.measurePickA, feat);
        if (pair && pair.value > 1e-5) state.measurements.push(pair);
        else {
          const single = computeSingleMeasurement(feat);
          if (single) state.measurements.push(single);
        }
        state.measurePickA = null;
      }
      syncSelectionUi();
      buildToolDrawer();
      schedule();
    };

    /** Expresses a free camera as orbit angles, zoom and pan around the model, so taking over does not jump. */
    const adoptCamera = (cam) => {
      const old = viewCamera(), zoom = Math.max(0.1, state.zoom), center = state.frame?.center || scene.bounds.center, radius = Math.max(1e-4, state.frame?.radius || scene.bounds.radius);
      const d = window.cadMotion.toDisplay(cam.forward.map((v) => -v), normUpAxis(state.upAxis));
      state.sceneCamera = null;
      state.yaw = Math.atan2(d[0], -d[1]); state.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, Math.asin(Math.max(-1, Math.min(1, d[2])))));
      state.zoom = 1; state.panX = 0; state.panY = 0; state.userOrbited = true;
      const to = sub3(center, cam.eye), depth = dot3(to, cam.forward), base = viewCamera(), half = (c) => (c.isOrtho ? c.orthoHalfH : c.dist * Math.tan(c.fov / 2));
      // Inside or beyond the model there is no orbit view that matches; keep the direction only.
      if (!cam.ymag && depth < radius * 0.3) return;
      const seen = cam.ymag ? cam.ymag / zoom : depth * Math.tan(old.fov / 2);
      const { minZoom, maxZoom } = zoomBounds();
      state.zoom = Math.max(minZoom, Math.min(maxZoom, half(base) / Math.max(1e-9, seen)));
      const perPx = 2 * half(base) / state.zoom / Math.max(1, canvasSize.h || 480);
      state.panX = dot3(to, base.right) / perPx; state.panY = -dot3(to, base.up) / perPx;
    };
    const leaveSceneCamera = () => {
      const cam = state.sceneCamera;
      if (!cam) return;
      if (cam.live) {
        adoptCamera(cam);
        if (drag) Object.assign(drag, { yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY });
      }
      state.sceneCamera = null;
      timeline?.detach();
      if (state.panel === 'look') buildToolDrawer();
    };
    let drag = null;
    let suppressContextMenu = false;
    const touchPoints = new Map();
    const pinchPosition = () => {
      const [a, b] = touchPoints.values();
      return b ? { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) } : null;
    };
    let pinch = null;
    let pinching = false;

    function zoomAt(factor, clientX, clientY) {
      anim = null;
      if (timeline?.onWheel(factor)) return;
      if (!state.sceneCamera?.ymag || state.sceneCamera.live) leaveSceneCamera();
      clearReadout();
      if (scene.mode === '2d') {
        const rect = canvas.getBoundingClientRect();
        const width = rect.width || 420, height = rect.height || 268;
        const lx = clientX - rect.left, ly = clientY - rect.top;
        const [wx, wy] = compute2DView(scene, state, width, height).toWorld(lx, ly);
        state.zoom = Math.max(0.15, Math.min(64, state.zoom * factor));
        const [nx, ny] = compute2DView(scene, state, width, height).toScreen(wx, wy);
        state.panX += lx - nx;
        state.panY += ly - ny;
        if (gesture2D.lastRenderMs > 24) gesture2D.active = true;
      } else {
        const { minZoom, maxZoom } = zoomBounds();
        state.zoom = Math.max(minZoom, Math.min(maxZoom, state.zoom * factor));
      }
      schedule();
    }

    root.addEventListener('keydown', event => {
      // While flying, the movement keys work wherever the focus is inside the viewer, except in its form fields.
      if (timeline?.isFlying() && event.target !== root && !event.altKey && !event.ctrlKey && !event.metaKey && !/^(INPUT|SELECT|TEXTAREA)$/.test((event.target as HTMLElement).tagName) && timeline.onKey(event, true)) { event.preventDefault(); event.stopPropagation(); return; }
      if (!scene || event.target !== root || event.altKey || event.ctrlKey || event.metaKey) return;
      if (timeline?.onKey(event, true)) { event.preventDefault(); event.stopPropagation(); return; }
      const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const direction = directions[event.key];
      if (direction) {
        const [x, y] = direction;
        anim = null;
        leaveSceneCamera();
        if (scene.mode === '2d' || event.shiftKey) {
          state.panX += x * 24;
          state.panY += y * 24;
        } else {
          state.yaw -= x * 0.12;
          state.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, state.pitch + y * 0.12));
          state.userOrbited = true;
        }
      } else if (['+', '=', '-'].includes(event.key)) {
        const rect = canvas.getBoundingClientRect();
        zoomAt(event.key === '-' ? 1 / 1.14 : 1.14, rect.x + rect.width / 2, rect.y + rect.height / 2);
      } else if (event.key === 'Home') {
        state.frame = defaultFocusFrame;
        state.panX = 0; state.panY = 0; state.zoom = 1;
        if (scene.mode === '3d') {
          if (defaultFocusFrame && Number.isFinite(defaultFocusFrame.yaw) && Number.isFinite(defaultFocusFrame.pitch)) {
            animateView({ yaw: defaultFocusFrame.yaw, pitch: defaultFocusFrame.pitch });
          } else animateView('iso');
        }
      } else return;
      event.preventDefault();
      schedule();
    });

    root.addEventListener('keyup', (event) => { if (timeline?.onKey(event, false)) event.stopPropagation(); });
    root.addEventListener('focusout', (event) => { if (!root.contains(event.relatedTarget as Node | null)) timeline?.releaseKeys(); });

    canvas.addEventListener('pointerdown', (event) => {
      if (!scene || (event.button !== 0 && event.button !== 1 && event.button !== 2)) return;
      if (event.pointerType === 'touch') {
        canvas.setPointerCapture?.(event.pointerId);
        if (state.regionTool || state.tool !== 'orbit') {
          if (!event.isPrimary) return;
        } else {
          touchPoints.set(event.pointerId, event);
          if (touchPoints.size >= 2 || pinching) {
            event.preventDefault();
            drag = null;
            state.dragging = false;
            pinching = true;
            pinch = pinchPosition();
            return;
          }
        }
      }
      activeKeyboardViewport = root;
      root.focus?.({ preventScroll: true });
      if (!assemblyMenu.hidden) setAssemblyOpen(false);
      closeProfileMenu();
      clearReadout();
      if (fillPointer) { fillPointer = null; schedule(); }
      event.preventDefault();
      event.stopPropagation();
      const rect = canvas.getBoundingClientRect();
      const lx = event.clientX - rect.left, ly = event.clientY - rect.top;
      const gTarget = event.button === 0 && !state.regionTool ? hitGizmo(lx, ly) : null;
      if (gTarget || (event.button === 0 && !state.regionTool && inGizmoZone(lx, ly))) {
        anim = null;
        canvas.setPointerCapture?.(event.pointerId);
        drag = { mode: 'gizmo', gizmoTarget: gTarget, rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY };
        state.dragging = true;
        return;
      }
      anim = null;
      canvas.setPointerCapture?.(event.pointerId);

      if (state.regionTool && event.button === 0) {
        pushUndo();
        const box = { x0: lx / rect.width, y0: ly / rect.height, x1: lx / rect.width, y1: ly / rect.height };
        state.regions.push(box);
        drag = { mode: 'region', box, rect, startX: event.clientX, startY: event.clientY, moved: false };
        return;
      }

      // Right-click or Alt+click always orbits even while painting/measuring
      const forceOrbit = scene.mode === '3d' && (event.button === 2 || event.altKey);
      const forcePan = scene.mode === '2d' || event.button === 1 || event.shiftKey;

      if (scene.mode === '3d' && event.button === 0 && !forceOrbit && !forcePan && lastCam) {
        if (state.tool === 'brush') {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit) {
            pushUndo();
            const rgb = hexToRgb01(state.paintColor);
            const rWorld = scene.bounds.radius * state.brushRatio;
            const stroke = {
              color: state.paintColor,
              radius: rWorld,
              points: [hit.point],
              center: [...hit.point],
              sumX: hit.point[0], sumY: hit.point[1], sumZ: hit.point[2],
              partNames: new Set([scene.parts[hit.part]?.name].filter(Boolean)),
              pos: [], norm: [], ao: [], col: [], group: [],
            };
            stamp(stroke, hit, hit, rgb);
            state.brushStrokes.push(stroke);
            state.decalVersion += 1;
            drag = { mode: 'brush', stroke, rgb, rWorld, lastHit: hit, lastX: lx, lastY: ly, rect, startX: event.clientX, startY: event.clientY, moved: true };
            syncSelectionUi();
            buildToolDrawer();
            schedule();
            return;
          }
        } else if (state.tool === 'fill') {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit && hit.triIdx >= 0) {
            const fp = ensureFillPaint();
            pushUndo();
            const tris = fillTriangles(hit.triIdx);
            paintTriangles(fp, tris, hexToRgb01(state.paintColor));
            state.filledFaces.push({ seedTri: hit.triIdx, color: state.paintColor, triCount: tris.length, partName: scene.parts[hit.part]?.name || '' });
            state.paintVersion += 1;
            syncSelectionUi();
            buildToolDrawer();
            schedule();
            return;
          }
        } else if (state.tool === 'eraser') {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit) {
            pushUndo();
            eraseAtHit(hit);
            drag = { mode: 'eraser', rect, startX: event.clientX, startY: event.clientY, moved: true };
            buildToolDrawer();
            return;
          }
        } else if (state.tool === 'measure') {
          drag = { mode: 'measure-or-orbit', rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY };
          return;
        } else if (state.tool === 'orbit' && physicsPanel?.isInteractive()) {
          const hit = pick(lx, ly, rect.width, rect.height);
          if (hit) {
            const ray = screenRay(lastCam, lx, ly, rect.width, rect.height);
            if (physicsPanel.onPointerDown(hit, ray.origin, ray.dir, lastCam.forward)) {
              drag = { mode: 'physics', rect, startX: event.clientX, startY: event.clientY, moved: true };
              state.dragging = true;
              return;
            }
          }
        }
      }

      if (scene.mode === '2d' && event.button === 0 && !state.regionTool && state.tool === 'measure') {
        drag = { mode: 'measure-2d', button: event.button, rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, panX: state.panX, panY: state.panY };
        state.dragging = true;
        return;
      }

      const turnLight = event.shiftKey && event.button === 0 && state.profile === 'lookdev' && state.renderMode === 'pbr';
      const mode = turnLight ? 'light' : forcePan ? 'pan' : 'orbit';
      if (event.button === 2) suppressContextMenu = false;
      drag = { mode, button: event.button, rect, startX: event.clientX, startY: event.clientY, lx, ly, moved: false, yaw: state.yaw, pitch: state.pitch, panX: state.panX, panY: state.panY, lightYaw: state.look.lightYaw };
      state.dragging = true;
    });

    canvas.addEventListener('pointermove', (event) => {
      if (touchPoints.has(event.pointerId)) {
        touchPoints.set(event.pointerId, event);
        if (pinching) {
          const next = pinchPosition();
          if (pinch?.distance > 0 && next?.distance > 0) {
            zoomAt(next.distance / pinch.distance, pinch.x, pinch.y);
            state.panX += next.x - pinch.x;
            state.panY += next.y - pinch.y;
          }
          pinch = next;
          return;
        }
      }
      const rect = canvas.getBoundingClientRect();
      const lx = event.clientX - rect.left, ly = event.clientY - rect.top;

      if (!drag) {
        if (state.tool === 'fill' && event.pointerType !== 'touch') {
          fillPointer = !event.buttons && !event.altKey && !event.shiftKey ? { x: event.clientX, y: event.clientY } : null;
          schedule();
        }
        if (scene?.mode === '3d' && lastCam) {
          const gHit = hitGizmo(lx, ly);
          const nextAxis = gHit ? gHit.id : '';
          if (nextAxis !== hoverAxis) {
            hoverAxis = nextAxis;
            canvas.style.cursor = nextAxis ? 'pointer' : '';
            schedule();
          }
          if (!nextAxis && (state.tool === 'brush' || state.tool === 'eraser' || state.tool === 'measure')) {
            const hit = pick(lx, ly, rect.width, rect.height);
            hoverHit = hit;
            hoverFeature = state.tool === 'measure' && hit ? featureAt(hit, lx, ly, rect) : null;
            schedule();
          } else if (hoverHit || hoverFeature) {
            hoverHit = null; hoverFeature = null;
            schedule();
          }
          if (nextAxis || event.pointerType === 'touch') clearReadout();
          else scheduleReadout(lx, ly, rect);
        } else if (scene?.mode === '2d' && last2DHit.view) {
          const [wx, wy] = last2DHit.view.toWorld(lx, ly);
          const part = state.tool === 'measure' ? -1 : pick2DPart(lx, ly);
          const snap = state.tool === 'measure' ? find2DSnap(scene, state, last2DHit.view, lx, ly) : null;
          hover2D = { sx: lx, sy: ly, wx, wy, part, snap };
          schedule();
        }
        return;
      }

      const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > 4) {
        drag.moved = true;
        if (drag.button === 2) suppressContextMenu = true;
      }

      if (drag.mode === 'brush') {
        const distPx = Math.hypot(lx - drag.lastX, ly - drag.lastY);
        const steps = Math.max(1, Math.min(18, Math.ceil(distPx / 3.5)));
        let stamped = false;
        for (let s = 1; s <= steps; s++) {
          const sx = drag.lastX + ((lx - drag.lastX) * s) / steps;
          const sy = drag.lastY + ((ly - drag.lastY) * s) / steps;
          const hit = pick(sx, sy, drag.rect.width, drag.rect.height);
          if (!hit) continue;
          if (!drag.lastHit || dist3(hit.point, drag.lastHit.point) >= drag.rWorld * 0.22) {
            stamp(drag.stroke, drag.lastHit || hit, hit, drag.rgb);
            drag.stroke.points.push(hit.point);
            drag.stroke.sumX += hit.point[0]; drag.stroke.sumY += hit.point[1]; drag.stroke.sumZ += hit.point[2];
            if (scene.parts[hit.part]?.name) drag.stroke.partNames.add(scene.parts[hit.part].name);
            drag.lastHit = hit;
            stamped = true;
          }
          hoverHit = hit;
        }
        drag.lastX = lx; drag.lastY = ly;
        if (stamped) {
          const nPts = drag.stroke.points.length;
          drag.stroke.center = [drag.stroke.sumX / nPts, drag.stroke.sumY / nPts, drag.stroke.sumZ / nPts];
          state.decalVersion += 1;
          schedule();
        }
        return;
      }

      if (drag.mode === 'eraser') {
        const hit = pick(lx, ly, drag.rect.width, drag.rect.height);
        hoverHit = hit;
        if (hit) eraseAtHit(hit);
        return;
      }

      if (drag.mode === 'physics') {
        if (lastCam) {
          const ray = screenRay(lastCam, lx, ly, drag.rect.width, drag.rect.height);
          physicsPanel?.onPointerMove(ray.origin, ray.dir);
        }
        return;
      }

      if (drag.mode === 'region') {
        drag.box.x1 = Math.max(0, Math.min(1, (event.clientX - drag.rect.left) / drag.rect.width));
        drag.box.y1 = Math.max(0, Math.min(1, (event.clientY - drag.rect.top) / drag.rect.height));
        schedule();
        return;
      }

      if (!drag.moved) return;
      if (drag.mode === 'light') {
        const yaw = drag.lightYaw + dx * 0.0085;
        state.look.lightYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        const range = toolDrawer.querySelector('.cad-light-range') as HTMLInputElement | null;
        if (range) { range.value = String(Math.round(state.look.lightYaw * 180 / Math.PI)); range.parentElement.lastElementChild.textContent = `${range.value}°`; }
        schedule();
        return;
      }
      if (drag.mode !== 'gizmo' && timeline?.onLook(drag, dx, dy)) return;
      leaveSceneCamera();
      if (drag.mode === 'orbit' || drag.mode === 'measure-or-orbit' || drag.mode === 'gizmo') {
        state.yaw = drag.yaw - dx * 0.0085;
        state.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, drag.pitch + dy * 0.0085));
        state.userOrbited = true;
      } else {
        state.panX = drag.panX + dx;
        state.panY = drag.panY + dy;
      }
      schedule();
    });

    const endDrag = (event) => {
      if (touchPoints.delete(event.pointerId) && pinching) {
        pinch = pinchPosition();
        if (!touchPoints.size) pinching = false;
        return;
      }
      if (!drag || (event.pointerType === 'touch' && !event.isPrimary)) return;
      const d = drag;
      drag = null;
      state.dragging = false;
      if (gesture2D.timer) {
        clearTimeout(gesture2D.timer);
        gesture2D.timer = 0;
        gesture2D.active = false;
        last2DStaticKey = '';
      }
      if (d.mode === 'gizmo') {
        if (!d.moved) animateView(d.gizmoTarget || 'iso');
        else schedule();
        return;
      }
      if (d.mode === 'physics') {
        physicsPanel?.onPointerUp();
        schedule();
        return;
      }
      if (d.mode === 'brush' || d.mode === 'eraser') {
        syncSelectionUi();
        schedule();
        return;
      }
      if (d.mode === 'region') {
        if (!d.moved || (Math.abs(d.box.x1 - d.box.x0) < 0.02 && Math.abs(d.box.y1 - d.box.y0) < 0.02)) {
          state.regions.pop();
          state.undoStack.pop();
        }
        syncSelectionUi();
        schedule();
        return;
      }
      if (d.mode === 'measure-or-orbit' && !d.moved && lastCam) {
        const hit = pick(d.lx, d.ly, d.rect.width, d.rect.height);
        if (hit) applyMeasureClick(hit, d.lx, d.ly, d.rect);
        return;
      }
      if (d.mode === 'measure-2d') {
        if (!d.moved) apply2DMeasureClick(d.lx, d.ly);
        else schedule();
        return;
      }
      if (!d.moved && d.button !== 2) {
        if (scene.toolpath && program && lastCam) {
          const move = program.pick(lastCam.vp, d.lx, d.ly, d.rect.width, d.rect.height);
          if (move >= 0) program.goTo(move + 1);
          schedule();
          return;
        }
        const hitPart = scene.mode === '3d' && lastCam
          ? (pick(d.lx, d.ly, d.rect.width, d.rect.height)?.part ?? -1)
          : pick2DPart(d.lx, d.ly);
        if (hitPart >= 0) {
          if (event.shiftKey) {
            if (state.selectedParts.has(hitPart)) state.selectedParts.delete(hitPart);
            else state.selectedParts.add(hitPart);
          } else if (state.selectedParts.size === 1 && state.selectedParts.has(hitPart)) {
            state.selectedParts.clear();
          } else {
            state.selectedParts.clear();
            state.selectedParts.add(hitPart);
          }
          syncSelectionUi();
        } else if (!event.shiftKey && state.selectedParts.size) {
          state.selectedParts.clear();
          syncSelectionUi();
        }
      }
      schedule();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => {
      clearReadout();
      if (hoverAxis || hoverHit || hoverFeature || hover2D || fillPointer) {
        fillPointer = null;
        hoverAxis = '';
        hoverHit = null;
        hoverFeature = null;
        hover2D = null;
        canvas.style.cursor = '';
        schedule();
      }
    });
    canvas.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (!scene) return;
      if (scene.mode === '2d') {
        state.zoom = 1; state.panX = 0; state.panY = 0;
        schedule();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (state.tool === 'orbit' || inGizmoZone(e.clientX - rect.left, e.clientY - rect.top)) {
        state.frame = defaultFocusFrame;
        if (defaultFocusFrame && Number.isFinite(defaultFocusFrame.yaw) && Number.isFinite(defaultFocusFrame.pitch)) {
          animateView({ yaw: defaultFocusFrame.yaw, pitch: defaultFocusFrame.pitch });
        } else animateView('iso');
      }
    });
    canvas.addEventListener('contextmenu', (e) => {
      if (suppressContextMenu) { e.preventDefault(); suppressContextMenu = false; return; }
      if (!scene || !scene.parts.length) return;
      const rect = canvas.getBoundingClientRect();
      const lx = e.clientX - rect.left, ly = e.clientY - rect.top;
      const hitPart = scene.mode === '3d' && lastCam
        ? (pick(lx, ly, rect.width, rect.height)?.part ?? -1)
        : pick2DPart(lx, ly);
      if (openPartContextMenu(hitPart, e.clientX, e.clientY)) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
    const onDocPointerDown = (e) => {
      if (partCtxMenu && !partCtxMenu.contains(e.target)) closePartContextMenu();
      if (!profileSlot.contains(e.target)) closeProfileMenu();
      if (assemblyMenu.hidden) return;
      if (assemblyMenu.contains(e.target) || assemblyBtn?.contains(e.target) || partCtxMenu?.contains(e.target)) return;
      setAssemblyOpen(false);
    };
    const isEditableTarget = (target) => {
      if (!target || target.nodeType !== 1) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = String(target.type || 'text').toLowerCase();
        return !['range', 'checkbox', 'radio', 'button', 'color', 'submit', 'reset'].includes(type);
      }
      return false;
    };
    const isActiveForShortcut = () => {
      if (disposed || !scene || !root.isConnected || !root.getClientRects().length) return false;
      const blocking = document.querySelector('.fs-modal:not([hidden]), .image-lightbox.is-open, .markup-editor');
      if (blocking && !blocking.contains(root)) return false;
      if (activeKeyboardViewport === root) return true;
      if (root.contains(document.activeElement) || root.matches(':hover')) return true;
      return Boolean(blocking && blocking.contains(root));
    };
    const onDocKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (partCtxMenu) { closePartContextMenu(); return; }
        if (closeProfileMenu()) return;
        if (!assemblyMenu.hidden) setAssemblyOpen(false);
        if (state.measurePickA) { state.measurePickA = null; buildToolDrawer(); schedule(); }
        return;
      }
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = String(e.key || '').toLowerCase();
      const wantUndo = key === 'z' && !e.shiftKey;
      const wantRedo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
      if (!wantUndo && !wantRedo) return;
      if (isEditableTarget(e.target)) return;
      if (!isActiveForShortcut()) return;
      if (wantUndo ? performUndo() : performRedo()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('keydown', onDocKeyDown);
    canvas.addEventListener('wheel', (event) => {
      if (!scene) return;
      event.preventDefault();
      event.stopPropagation();
      zoomAt(event.deltaY < 0 ? 1.14 : 1 / 1.14, event.clientX, event.clientY);
    }, { passive: false });

    let lastThemeLight = isLight();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (cr) { canvasSize.w = cr.width; canvasSize.h = cr.height; }
      if (!toolDrawer.hidden) syncDrawerTop();
      timeline?.relayout();
      clearBar();
      schedule();
    }) : null;
    ro?.observe(canvas);
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(() => {
      const nextLight = isLight();
      if (nextLight !== lastThemeLight) { lastThemeLight = nextLight; schedule(); }
    }) : null;
    mo?.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    if ((window as Window & { CLANKER_CAD_FRAME_TIMING?: boolean }).CLANKER_CAD_FRAME_TIMING === true) {
      firstFrameTiming = createCadFirstFrameTiming(() => performance.now(), (detail) => {
        root.dispatchEvent(new CustomEvent('clanker:cad-first-frame-submitted', { bubbles: true, detail }));
      });
    }
    // Kick off WebGPU adapter/device init in parallel with file fetch + worker import instead of serially after.
    const gpuWarmPromise = getSharedWebGPU();
    const ready = loadScene(uri, name, formatOverride, size, firstFrameTiming?.sceneCacheLookup, meshTolerance).then(async (loaded) => {
      if (disposed) return null;
      if (loaded.mode === '3d') {
        firstFrameTiming?.sceneAvailable();
        webGpuCtx = await gpuWarmPromise;
        if (disposed) return null;
      }
      scene = loaded;
      state.measureUnit = scene.unit || 'mm';
      state.hiddenParts.clear();
      if (scene.mode === '2d') {
        scene.parts.forEach((p, idx) => { if (p.hidden) state.hiddenParts.add(idx); });
      }
      if (scene.mode === '3d' && window.cadAnalysis && window.cadPanels) {
        // Print projects carry modifier volumes; they are settings, not printed parts.
        if (scene.print) scene.parts.forEach((p, idx) => { if (p.hidden) state.hiddenParts.add(idx); });
        panels = window.cadPanels.create({
          state, name, storeKey, drawer: toolDrawer, el, schedule, scene: () => scene, head: drawerHead, pill: drawerPill, rebuild: buildToolDrawer, sync: syncViewButtons,
          exactCamera: () => { const c = state.sceneCamera; return c && c.ymag ? { ...c, ymag: c.ymag / Math.max(0.1, state.zoom) } : c; }, buildMotion: () => timeline?.build(),
          buildProgram: () => program?.build(), buildBuild: () => buildPanel?.build(), buildPhysics: () => physicsPanel?.build(), programReport: () => program?.report() || {},
          setRenderMode, setSection, setExplode, setProjection: (projection) => setProjection(projection, { persist: false }),
          previewMesh: (triList) => {
            const base = loaded;
            // New scene identity invalidates renderer buffers, picking trees and shadow caches together.
            scene = triList ? globalThis.cadParsers.finalizeScene({
              mode: '3d', format: base.format, unit: base.unit, parts: base.parts.map(p => ({ ...p })),
              triList, triGroupsList: base.triGroups, assemblyTree: base.assemblyTree, sourceProgram: base.sourceProgram,
              surface: { faceRegions: base.faceRegions, print: base.print, materials: base.materials, triMaterials: base.triMaterials,
                uvs: base.uvs, vertexColors: base.vertexColors, images: base.images },
              note: 'Design preview · source unchanged',
            }) : base;
            state.massCenter = null;
            state.compare = null;
            state.explode.on = false;
            explodeAnim = null;
            state.explodeOffsets = null;
            explodeChanged();
            if (triList) state.frame = { center: base.bounds.center, radius: base.bounds.radius };
            hoverHit = null;
            clearReadout();
            syncBed(); syncViewButtons(); syncSelectionUi(); schedule();
          },
          selectParts: (parts) => { state.selectedParts = new Set(parts); syncSelectionUi(); schedule(); },
          lookThrough: (camera) => { anim = null; state.sceneCamera = camera; if (camera) { state.zoom = 1; state.panX = 0; state.panY = 0; } schedule(); },
          moveCamera: ({ yaw, pitch, zoom, panX, panY }) => {
            state.sceneCamera = null;
            const to = { yaw: shortestAngle(state.yaw, yaw), pitch, zoom, panX, panY };
            if (reducedMotion()) Object.assign(state, to);
            else anim = { t0: performance.now(), dur: 280, from: { yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, panX: state.panX, panY: state.panY }, to };
            schedule();
          },
          slicers: () => (hooks.onOpenSlicer && sourcePath ? (id) => hooks.onOpenSlicer({ path: sourcePath, slicer: id === 'auto' ? scene.sourceProgram?.id || '' : id }) : null),
        });
      }
      if (panels && window.cadTimeline && window.cadMotion) {
        timeline = window.cadTimeline.create({
          state, name, filePath: sourcePath, storeKey, stage, drawer: toolDrawer, el, schedule, scene: () => scene, icon: (id) => CAD_ICONS[id] || '', head: drawerHead, pill: drawerPill, axisPills,
          ui: panels.ui, rebuild: buildToolDrawer, sync: syncViewButtons, camera: viewCamera, adopt: adoptCamera, size: () => ({ w: canvasSize.w || 780, h: canvasSize.h || 480 }),
          rest: (of) => { const mesh = prepareMeshData(of); return { normals: mesh.vNormals, edges: mesh.edgePositions, edgeParts: mesh.edgeParts }; },
          explodeAxis: () => autoExplodeAxis(scene),
          explodeAt: (axis, amount) => { const G = explodeGroups(scene); return { ids: G.ids, count: G.count, offsets: explodeOffsetsFor(scene, axis || autoExplodeAxis(scene), amount, state.upAxis) }; },
          cast: (origin, dir) => (scene.triParts.length ? raycastMesh(scene, origin, dir, { hidden: state.hiddenParts })?.t ?? Infinity : Infinity),
          film: async (width, height, labels) => { filming = true; return (await captureView(width, height, { film: true, keepRenderer: true, noOverlay: true, labels }))?.canvas || null; },
          filmDone: () => { filming = false; filmGl?.renderer.dispose(); filmGl = null; schedule(); },
          partColor: (part) => hexToRgb01(scene.parts[part]?.color || '#b8c0cc'),
          resetDesign: () => panels.resetDesign(), designControls: () => panels.jointControls(), saveView: (label) => panels.saveView(label),
          get sendView() { return hooks.onAttachView ? sendView : null; },
          program: () => program,
        });
      }
      if (panels && scene.toolpath && window.cadToolpath) {
        program = window.cadToolpath.create({
          state, scene: () => scene, name, drawer: toolDrawer, el, head: drawerHead, pill: drawerPill, ui: panels.ui, schedule, rebuild: buildToolDrawer,
          openPanel: () => toggleView('program'),
          sync: () => { timeline?.refresh(); syncViewButtons(); }, seekTimeline: (share) => timeline?.seekProgram(share) ?? false,
          replace: (next) => { scene = next; orientProgram(); buildPartsBar(); showProgram(); },
        });
      }
      if (panels && scene.triParts.length && (window as any).cadBuild) {
        buildPanel = (window as any).cadBuild.create({
          state, scene: () => scene, name, filePath: sourcePath, drawer: toolDrawer, el, head: drawerHead, pill: drawerPill, ui: panels.ui, rebuild: buildToolDrawer,
          selectParts: (parts) => { state.selectedParts = new Set(parts); syncSelectionUi(); schedule(); },
          slicers: () => (hooks.onOpenSlicer && sourcePath ? (id) => hooks.onOpenSlicer({ path: sourcePath, slicer: id === 'auto' ? scene.sourceProgram?.id || '' : id }) : null),
        });
      }
      if (panels && scene.triParts.length && (window as any).cadPhysics) {
        physicsPanel = (window as any).cadPhysics.create({
          state, scene: () => scene, drawer: toolDrawer, el, head: drawerHead, pill: drawerPill, ui: panels.ui,
          rest: (of) => { const mesh = prepareMeshData(of); return { normals: mesh.vNormals, edges: mesh.edgePositions, edgeParts: mesh.edgeParts }; },
          jointControls: () => panels.jointControls(),
          schedule, rebuild: buildToolDrawer, sync: syncViewButtons,
        });
      }
      if (scene.mode === '3d') {
        // Leave state.fillPaint null until Fill tool is used (saves 24-48 MB RAM+VRAM on large meshes).
        state.fillPaint = null;
        const resolved = globalThis.cadParsers?.resolveSceneOrientation?.(scene, {
          programOrientations: programOrientationsMap(),
          defaultUpAxis: defaultUpAxis(),
          autoOrient: autoOrientEnabled(),
          sourceHint,
          name: sourcePath || name,
        });
        if (resolved) {
          state.orientation = resolved;
          if (!initialCamera?.upAxis) state.upAxis = normUpAxis(resolved.upAxis);
        }
        defaultFocusFrame = globalThis.cadParsers?.resolveSceneFocus?.(scene, {
          upAxis: state.upAxis,
          focusHint: initialCamera?.focus || '',
        }) || null;
        if (defaultFocusFrame) state.frame = defaultFocusFrame;
        if (!Number.isFinite(initialCamera?.yaw) && !Number.isFinite(initialCamera?.pitch)) {
          if (defaultFocusFrame && Number.isFinite(defaultFocusFrame.yaw) && Number.isFinite(defaultFocusFrame.pitch)) {
            state.yaw = defaultFocusFrame.yaw;
            state.pitch = defaultFocusFrame.pitch;
          } else if (resolved && Number.isFinite(resolved.yaw) && Number.isFinite(resolved.pitch)) {
            state.yaw = resolved.yaw;
            state.pitch = resolved.pitch;
          } else {
            const av = computeAutoView(scene, state);
            if (av) { state.yaw = av.yaw; state.pitch = av.pitch; }
          }
        }
      }
      if (scene.previewImage) {
        previewImg = new Image();
        previewImg.src = scene.previewImage;
        await previewImg.decode().catch(() => {});
      }
      await window.cadLookdev?.prepareImages(scene);
      state.previous = sourcePath ? noteRevision(sourcePath, scene) : null;
      if (state.previous) await window.cadLookdev?.prepareImages(state.previous);
      if (disposed) return null;
      root.classList.remove('is-loading');
      stage.classList.remove('is-loading');
      status.classList.remove('is-loading');
      status.hidden = true;
      const profile = initialCamera?.profile || window.cadPanels?.savedProfile(storeKey) || '';
      if (scene.mode === '3d' && window.cadAnalysis) setProfile(profile, { persist: false, keepLook: Boolean(initialCamera?.renderMode) });
      else buildHud();
      buildPartsBar();
      syncSelectionUi();
      if (scene.mode === '3d') firstFrameTiming?.viewportReady();
      else firstFrameTiming = undefined;
      schedule();
      return scene;
    }).catch((err) => {
      firstFrameTiming = undefined;
      if (!disposed) {
        root.classList.remove('is-loading');
        stage.classList.remove('is-loading');
        status.classList.remove('is-loading');
        status.hidden = false;
        status.textContent = err?.message || 'Could not render CAD file';
      }
      return null;
    });

    const dispose = () => {
      disposed = true;
      firstFrameTiming = undefined;
      if (state.blender.controller) { try { state.blender.controller.abort(); } catch {} state.blender.controller = null; }
      fillPreviewScratch = null;
      fillHover = null;
      state.fillPreview = null;
      if (gesture2D.timer) { clearTimeout(gesture2D.timer); gesture2D.timer = 0; }
      if (scratch2D.canvas) { scratch2D.canvas.width = 0; scratch2D.canvas.height = 0; scratch2D.canvas = null; scratch2D.ctx = null; }
      if (gesture2D.canvas) { gesture2D.canvas.width = 0; gesture2D.canvas.height = 0; gesture2D.canvas = null; gesture2D.ctx = null; }
      closePartContextMenu();
      if (activeKeyboardViewport === root) activeKeyboardViewport = null;
      activeViewports.delete(api);
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(readoutTimer);
      panels?.dispose();
      buildPanel?.dispose();
      physicsPanel?.dispose();
      timeline?.dispose(); program?.dispose();
      filmGl?.renderer.dispose(); filmGl = null;
      glRenderer?.dispose();
      surfaceRenderer?.dispose();
      compareRenderer?.dispose();
      ro?.disconnect();
      mo?.disconnect();
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onDocKeyDown);
    };

    const setCompact = (flag) => {
      setAssemblyOpen(false);
      closePartContextMenu();
      root.classList.toggle('is-compact', Boolean(flag));
      syncCompactHud();
      if (!toolDrawer.hidden) syncDrawerTop();
      timeline?.relayout();
      last2DStaticKey = '';
      schedule();
    };
    const setHooks = (next = {}) => {
      const prev = { ...hooks };
      if ('onMarkup' in next) hooks.onMarkup = next.onMarkup;
      if ('onAttachView' in next) hooks.onAttachView = next.onAttachView;
      if ('onAnswerSelection' in next) hooks.onAnswerSelection = next.onAnswerSelection;
      if ('onBlenderRender' in next) hooks.onBlenderRender = next.onBlenderRender;
      if ('onOpenSlicer' in next) hooks.onOpenSlicer = next.onOpenSlicer;
      if (scene) { buildHud(); syncBlenderUi(); }
      syncSelectionUi();
      return () => {
        Object.assign(hooks, prev);
        if (!disposed) {
          if (scene) { buildHud(); syncBlenderUi(); }
          syncSelectionUi();
        }
      };
    };

    const get2DStats = () => ({ staticDraws: last2DStaticDrawCount, lastRenderMs: gesture2D.lastRenderMs });
    const getVisibleBounds = () => (scene ? computeVisibleBounds(scene, {
      hiddenParts: state.hiddenParts,
      explodeOffsets: state.explode.on ? state.explodeOffsets : null,
      clip: sectionPlane(scene, state),
    }) : null);
    const getAutoView = () => (scene && scene.mode === '3d' ? computeAutoView(scene, state) : null);
    const pickReviewPoint = (clientX, clientY) => {
      if (!scene) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      if (!(x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) || inGizmoZone(x, y)) return null;
      const unit = scene.unit || 'mm';
      if (scene.mode === '2d') {
        const view = compute2DView(scene, state, rect.width, rect.height);
        return { point: view.toWorld(x, y), unit, part: scene.parts[pick2DPartAt(scene, state, view, x, y)]?.name };
      }
      if (!lastCam) return null;
      const hit = pick(x, y, rect.width, rect.height);
      if (!hit) return null;
      state.reviewPoint = { point: hit.point, group: hit.group, partIndex: hit.part };
      schedule();
      return { point: hit.point, unit, part: scene.parts[hit.part]?.name };
    };
    const clearReviewPoint = () => {
      if (!state.reviewPoint) return;
      state.reviewPoint = null;
      schedule();
    };
    const getCamera = () => ({
      yaw: state.yaw,
      pitch: state.pitch,
      zoom: state.zoom,
      panX: state.panX - (home?.panX || 0), // the user's own pan; the centring is worked out again for the next window
      panY: state.panY - (home?.panY || 0),
      renderMode: state.renderMode,
      projection: state.projection,
      upAxis: state.upAxis,
      profile: state.profileAuto ? '' : state.profile,
      look: { ...state.look },
    });
    const syncStyleProjections = () => {
      if (!scene || scene.mode !== '3d') return;
      const next = state.panel === 'blender' ? savedProjectionForStyle(activeProjectionStyleKey()) : projectionFor(state.renderMode);
      if (state.projection !== next) {
        state.projection = next;
        syncViewButtons();
        schedule();
      }
      if (state.panel === 'settings' || state.panel === 'blender') buildToolDrawer();
    };
    const syncProgramOrientations = () => {
      if (!scene || scene.mode !== '3d') return;
      const prog = state.orientation?.program || scene.sourceProgram;
      const saved = prog ? programOrientationsMap()[prog.id] : null;
      if (saved && (saved.upAxis === 'x' || saved.upAxis === 'y' || saved.upAxis === 'z')) {
        state.orientation = {
          source: 'program-saved',
          program: prog,
          reason: `Saved for ${saved.label || prog.label}`,
          confidence: 1,
        };
        setUpAxis(saved.upAxis, { keepSource: true });
        if (Number.isFinite(saved.yaw) && Number.isFinite(saved.pitch)) {
          animateView({ yaw: saved.yaw, pitch: saved.pitch });
        }
      }
      if (state.panel === 'settings') buildToolDrawer();
    };
    const setLook = (patch) => { Object.assign(state.look, patch); syncViewButtons(); buildToolDrawer(); schedule(); };
    const setPrevious = (previous) => {
      if (!scene || scene.mode !== '3d' || !previous || previous === scene || previous.mode !== '3d' || !previous.triParts.length || !scene.triParts.length) return;
      state.previous = previous;
      void window.cadLookdev?.prepareImages(previous);
      buildHud();
    };
    const api = {
      setProfile, setLook, setPrevious, getScene: () => scene,
      loadDesign: (spec) => {
        if (!panels) throw new Error('Controls require a loaded 3D model.');
        timeline?.close();
        panels.loadDesign(spec);
      },
      runCheck: (kind, opts = {}) => panels?.runCheck(kind, opts) ?? Promise.resolve(null),
      setCompare: (mode) => panels?.setCompare(mode) ?? Promise.resolve(null),
      report: (densities = null) => panels?.report(densities) ?? null,
      setMotion: (clip, time) => {
        if (!scene?.rig?.clips?.[clip]?.duration || !timeline) return;
        const doc = timeline.doc();
        if (doc?.tracks.length !== 1 || doc.tracks[0].type !== 'clip' || doc.tracks[0].clip !== clip) timeline.preset('clip', { clip });
        timeline.seek(time);
      },
      setProgram: (choice) => { if (!program) throw new Error('This file is not a G-code program.'); program.set(choice); },
      loadMotion: (doc) => { if (!timeline) throw new Error('Motion needs a 3D model.'); timeline.load(doc); },
      presetMotion: (type, opts = {}) => { if (!timeline) throw new Error('Motion needs a 3D model.'); timeline.preset(type, opts); },
      seekMotion: (time) => timeline?.seek(time),
      motionDoc: () => timeline?.doc() ?? null,
      motionGlb: () => (timeline?.isOpen() ? timeline.glb() : null),
      checkMotion: (opts = {}) => (timeline?.isOpen() ? timeline.runCheck(opts) : Promise.resolve(null)),
      closeMotion: () => timeline?.close(),
      saveView: (label = '') => panels?.saveView(label),
      element: root, ready, captureView, metadata, dispose, isDisposed: () => disposed,
      pickReviewPoint, clearReviewPoint,
      setTool, toggleView, animateView, setSection, setExplode, setUpAxis, applyAutoOrient, syncProgramOrientations, syncStyleProjections, setRenderMode, setProjection, setCompact, setHooks, resize: schedule,
      undo: performUndo, redo: performRedo,
      getVisibleBounds, getAutoView, getCamera,
      get2DStats, state,
    };
    activeViewports.add(api);
    (root as HTMLDivElement & { _cadViewport?: CadViewportApi })._cadViewport = api;
    return api;
  }

  function setDefaultUpAxis(axis) {
    const next = normUpAxis(axis);
    window.CAD_UP_AXIS = next;
    for (const vp of activeViewports) vp.setUpAxis(next);
  }

  function setProgramOrientations(map) {
    window.CAD_PROGRAM_ORIENTATIONS = map && typeof map === 'object' ? { ...map } : {};
    for (const vp of activeViewports) vp.syncProgramOrientations?.();
  }

  function setStyleProjections(map) {
    window.CAD_STYLE_PROJECTIONS = map && typeof map === 'object' ? { ...map } : {};
    for (const vp of activeViewports) vp.syncStyleProjections?.();
  }

  function setAutoOrient(enabled) {
    window.CAD_AUTO_ORIENT = enabled !== false;
  }

  // Reuse one shared offscreen WebGL context across all thumbnails (avoids 12x shader compile per attachment).
  let sharedThumbGl: { canvas: HTMLCanvasElement; renderer: ReturnType<typeof createWebGLRenderer> } | null = null;
  let thumbQueue: Promise<any> = Promise.resolve();

  function getSharedThumbRenderer() {
    if (sharedThumbGl?.renderer) return sharedThumbGl;
    const canvas = document.createElement('canvas');
    const renderer = createWebGLRenderer(canvas);
    if (!renderer) return null;
    sharedThumbGl = { canvas, renderer };
    return sharedThumbGl;
  }

  async function thumbnail(uri, name, formatOverride = '') {
    const scene = await loadScene(uri, name, formatOverride);
    let previewImg = null;
    if (scene.previewImage) {
      previewImg = new Image();
      previewImg.src = scene.previewImage;
      await previewImg.decode().catch(() => {});
    }
    const state = {
      yaw: PRESET_VIEWS.iso.yaw, pitch: PRESET_VIEWS.iso.pitch,
      zoom: 1, panX: 0, panY: 0, renderMode: 'studio', upAxis: defaultUpAxis(), dragging: false,
      selectedParts: new Set(), hiddenParts: new Set(), regions: [],
    };
    if (scene.mode === '2d') {
      scene.parts.forEach((p, idx) => { if (p.hidden) state.hiddenParts.add(idx); });
    }
    let dataUri = '';
    if (scene.mode === '3d') {
      const resolved = globalThis.cadParsers?.resolveSceneOrientation?.(scene, {
        programOrientations: programOrientationsMap(),
        defaultUpAxis: defaultUpAxis(),
        autoOrient: autoOrientEnabled(),
        name,
      });
      if (resolved) {
        state.upAxis = normUpAxis(resolved.upAxis);
        if (Number.isFinite(resolved.yaw) && Number.isFinite(resolved.pitch)) {
          state.yaw = resolved.yaw; state.pitch = resolved.pitch;
        } else {
          const av = computeAutoView(scene, state);
          if (av) { state.yaw = av.yaw; state.pitch = av.pitch; }
        }
      }
      if (window.cadAnalysis) {
        const profile = window.cadAnalysis.detectProfile(scene, name);
        state.renderMode = window.cadAnalysis.defaultModeFor(profile, scene);
        if (scene.print) scene.parts.forEach((p, idx) => { if (p.hidden) state.hiddenParts.add(idx); });
        await window.cadLookdev?.prepareImages(scene);
      }
      // Serialize WebGL draw + toDataURL on the shared offscreen context.
      const run = thumbQueue.then(() => {
        const shared = getSharedThumbRenderer();
        if (!shared) return '';
        shared.renderer.render(scene, state, 120, 90, 1, false);
        return shared.canvas.toDataURL('image/png');
      });
      thumbQueue = run.catch(() => {});
      dataUri = await run;
    } else {
      const canvas = document.createElement('canvas');
      render2DScene(canvas, scene, state, 120, 90, 1, { light: false, previewImg, isCapture: true });
      dataUri = canvas.toDataURL('image/png');
    }
    const entityCount = scene.stats.entities || scene.stats.edges || 0;
    const countLabel = scene.toolpath
      ? `${window.cadGcode.MACHINES[scene.toolpath.machine]} · ${window.cadGcode.clock(scene.toolpath.stats.slicerSeconds || scene.toolpath.stats.seconds)}`
      : scene.cloud && !scene.stats.triangles
      ? `${scene.cloud.count.toLocaleString('en-US')} ${scene.cloud.kind === 'splat' ? 'splats' : 'points'}`
      : scene.stats.triangles
      ? `${scene.stats.triangles.toLocaleString('en-US')} tris`
      : `${entityCount.toLocaleString('en-US')} entities`;
    return { uri: dataUri, meta: `${scene.format} · ${countLabel}`, scene };
  }

  window.cadViewer = {
    createViewport, thumbnail, formatBounds, setDefaultUpAxis, setProgramOrientations, setStyleProjections, setAutoOrient, PROGRAM_PRESET_CHOICES,
    _internal: {
      buildTopology, analyzeFeature, computeSingleMeasurement, computePairMeasurement, smartFillTriangles, fitCircle2D, raycastMesh, explodeGroups, explodePlan, explodeOffsetsFor, autoExplodeAxis, upFrame, displayToModel, computeCamera, orthographic, savedProjectionForStyle,
      compile2DScene, get2DSpatialIndex, pick2DPartAt, find2DSnap, render2DStatic, render2DOverlay, render2DScene, compute2DView,
    },
  };
})();
