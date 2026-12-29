// Ambient declarations for Clanker Controller's browser webview viewer & module scripts.
// Kept separate from `../globals.d.ts` so sibling webview migrations stay conflict-free.

interface ClankerLazyAssets {
  mediaRoot?: string;
  cadParsers?: string;
  cadViewer?: string;
  cadImportWorker?: string;
  officeParsers?: string;
  githubView?: string;
  githubViewCss?: string;
  settings?: string;
  settingsCss?: string;
  apiValue?: string;
  modelPrompts?: string;
  voiceHotkey?: string;
  katex?: string;
  katexCss?: string;
  feedback?: string;
  feedbackCss?: string;
  gitTree?: string;
  gitTreeCss?: string;
  investigations?: string;
  investigationsCss?: string;
  scheduleTimer?: string;
  scheduleTimerCss?: string;
  placeMenuCss?: string;
  logViewer?: string;
  chatFind?: string;
  uiBlocks?: string;
  uiBlocksCss?: string;
  routine?: string;
  routineCss?: string;
  attachmentDocs?: string;
  attachmentDocsCss?: string;
  attachmentMarkup?: string;
  attachmentPreview?: string;
  inlineMedia?: string;
  [key: string]: string | undefined;
}

interface ClankerProviderDescriptor {
  id: string;
  name: string;
  icon?: string;
  [key: string]: any;
}

interface ClankerReducedMotionTarget extends EventTarget {
  readonly matches: boolean;
}

interface ClankerEffectsApi {
  enabled: () => boolean;
  motion: ClankerReducedMotionTarget;
}

interface ClankerToolTarget {
  type: 'image' | 'audio' | 'video' | 'file' | 'url';
  value: string;
  line?: number;
}

interface ClankerToolTargetsApi {
  cardTarget: (kind: string, command: unknown) => ClankerToolTarget | null;
  lineTarget: (line: unknown) => ClankerToolTarget | null;
  resultTargets: (text: unknown) => Array<ClankerToolTarget | null>;
  MAX_RESULT_LINES: number;
}

interface ClankerSyntaxThemeRule {
  scope?: string | string[];
  settings?: {
    foreground?: string;
    fontStyle?: string;
    [key: string]: any;
  };
  [key: string]: any;
}

interface ClankerSyntaxTheme {
  type?: string;
  bg?: string;
  fg?: string;
  tokenColors?: ClankerSyntaxThemeRule[];
  [key: string]: any;
}

interface ClankerThemePaletteApi {
  parse: (value: string | null | undefined) => number[] | null;
  palette: (values: Record<string, string>, highContrast?: boolean, lightMode?: boolean | null) => Record<string, string>;
  contrast: (a: number[], b: number[]) => number;
  tuneSyntaxTheme: <T extends ClankerSyntaxTheme | null | undefined>(theme: T, codeBgCss?: string) => T;
  fallbackSyntaxTheme: (light?: boolean) => ClankerSyntaxTheme;
}

interface ClankerLogEntry {
  id: string;
  time: number | string;
  level: 'debug' | 'info' | 'warn' | 'error';
  source: string;
  message: string;
  details?: string;
  stack?: string;
}

interface ClankerLogViewerModal {
  body: Element;
  count: Element;
}

interface ClankerLogViewerApi {
  show: (level?: string) => void;
  hide: () => void;
  handle: (message: { type?: string; entries?: ClankerLogEntry[]; entry?: ClankerLogEntry }) => boolean;
}

interface ClankerAppsHubPins {
  has: (id: string) => boolean;
  set: (id: string, on: boolean) => void;
  /** The logo the host found for an app, asked for on first use. */
  icon: (id: string) => string;
}

interface ClankerAppsHubApi {
  show: (tab?: string) => void;
  refresh: () => void;
  handle: (message: Record<string, any>) => boolean;
}

interface ClankerPeopleModal {
  el?: HTMLElement;
  body: Element;
  count: Element;
}

interface ClankerPeopleApi {
  hide: () => void;
  show: (contactId?: string, options?: { add?: boolean }) => void;
  handle: (message: Record<string, any>) => boolean;
  setSummary: (summary: Record<string, any>) => void;
}

interface ClankerRailDragSource {
  el: Element;
  key: string;
  kind?: string;
  mark?: Node;
  refind?: () => Element | null;
  [key: string]: any;
}

interface ClankerRailDragIntent {
  tone: 'into' | 'out' | 'group' | 'hold' | 'chat' | 'blocked' | 'none';
  text: string;
  note?: string;
  marks?: Array<[Element, string]>;
  commit?: () => void;
  dwell?: {
    key: string;
    hint?: boolean;
    onReady?: () => void;
  };
}

interface ClankerRailDragOptions {
  root: Element;
  scroller?: () => Element | null;
  pick: (el: any) => ClankerRailDragSource | null;
  resolve: (
    source: ClankerRailDragSource,
    at: { x: number; y: number; el: any; ready: (key: string) => boolean },
  ) => ClankerRailDragIntent | null;
}

interface ClankerCadPart {
  name: string;
  color: string;
  bounds?: { min: number[]; max: number[]; size: number[]; center?: number[] };
  [key: string]: any;
}

interface ClankerCadAssemblyNode {
  kind: 'part' | 'assembly';
  part?: number;
  name?: string;
  children?: ClankerCadAssemblyNode[];
}

interface ClankerCadScene {
  /** Moves of a G-code program; see cad-gcode.ts. */
  toolpath?: Record<string, any>;
  mode: string;
  format: string;
  unit?: string;
  parts: ClankerCadPart[];
  positions?: Float32Array;
  normals?: Float32Array;
  triParts?: Uint16Array | Uint32Array | Int32Array;
  triFaces?: Int32Array | null;
  triGroups?: Int32Array | Uint32Array | null;
  edges?: any;
  bounds: { min: number[]; max: number[]; size: number[]; center?: number[]; radius?: number };
  stats: { triangles: number; edges?: number; note?: string; [key: string]: any };
  cadFeatures?: { faces: any[]; [key: string]: any };
  assemblyTree?: ClankerCadAssemblyNode[] | null;
  sourceProgram?: any;
  previewImage?: any;
  texts?: any[];
  fills?: any[];
  points?: any[];
  [key: string]: any;
}

interface ClankerCadParsersGlobal {
  partColor: (index: number) => string;
  extractIgesProgramHints: (bytes: Uint8Array) => any;
  extractStepProgramHints: (bytes: Uint8Array) => any;
  detectSourceProgram: (hints: any, meta: { name?: string; format?: string }) => any;
  finalizeScene: (input: Record<string, any>) => ClankerCadScene;
  parseOBJStream: (body: ReadableStream<Uint8Array> | BodyInit, name?: string) => Promise<ClankerCadScene>;
  parseCad: (bytes: Uint8Array, name?: string, formatOverride?: string) => ClankerCadScene;
  encodeScene: (scene: ClankerCadScene) => Uint8Array;
  decodeScene: (bytes: Uint8Array | ArrayBuffer) => ClankerCadScene;
  buildMeshData: (scene: ClankerCadScene) => Record<string, any>;
  [key: string]: any;
}

interface ClankerOcctMesh {
  name?: string;
  color?: number[];
  attributes: { position: { array: ArrayLike<number> } };
  index: { array: ArrayLike<number> };
  brep_faces?: Array<{ first: number; last: number }>;
}

interface ClankerOcctReadResult {
  success: boolean;
  meshes: ClankerOcctMesh[];
  root?: ClankerOcctNode;
}

interface ClankerOcctNode {
  name?: string;
  meshes?: number[];
  children?: ClankerOcctNode[];
}

interface ClankerOcctModule {
  ReadStepFile: (bytes: Uint8Array, params?: Record<string, any>) => ClankerOcctReadResult;
  ReadIgesFile: (bytes: Uint8Array, params?: Record<string, any>) => ClankerOcctReadResult;
}

interface ClankerMeshoptSimplifier {
  supported: boolean;
  ready: Promise<void>;
  generatePositionRemap: (vertices: Float32Array, stride: number) => Uint32Array;
  getScale: (vertices: Float32Array, stride: number) => number;
  simplify: (
    indices: Uint32Array,
    vertices: Float32Array,
    stride: number,
    targetIndexCount: number,
    targetError: number,
    flags?: string[],
  ) => [Uint32Array, number];
  simplifySloppy: (
    indices: Uint32Array,
    vertices: Float32Array,
    stride: number,
    attributes: Float32Array | null,
    targetIndexCount: number,
    targetError: number,
  ) => [Uint32Array, number];
}

// Worker / vendor globals injected via importScripts in cad-import-worker.ts (var so globalThis.cadParsers types cleanly)
declare var cadParsers: ClankerCadParsersGlobal;
declare const occtimportjs: (options?: {
  wasmBinary?: ArrayBuffer | Uint8Array;
  locateFile?: (file: string) => string;
  instantiateWasm?: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => object;
  print?: (...args: any[]) => void;
  printErr?: (...args: any[]) => void;
}) => Promise<ClankerOcctModule>;
declare const MeshoptSimplifier: ClankerMeshoptSimplifier;

// CommonJS dual-export guard for browser scripts that are also unit-tested in Node
declare const module: { exports: any } | undefined;

// Minimal WebGPU ambient declarations for cad-viewer.ts (not included in TS lib.dom by default)
interface Navigator {
  readonly gpu?: {
    requestAdapter: (options?: Record<string, any>) => Promise<any>;
    getPreferredCanvasFormat: () => string;
  };
}

declare const GPUTextureUsage: {
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly TEXTURE_BINDING: number;
  readonly STORAGE_BINDING: number;
  readonly RENDER_ATTACHMENT: number;
};

declare const GPUBufferUsage: {
  readonly MAP_READ: number;
  readonly MAP_WRITE: number;
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly INDEX: number;
  readonly VERTEX: number;
  readonly UNIFORM: number;
  readonly STORAGE: number;
  readonly INDIRECT: number;
  readonly QUERY_RESOLVE: number;
};

interface ClankerFastOcctManifest {
  jsSha256: string;
  wasmSha256: string;
}

interface Window {
  CLANKER_FAST_OCCT?: ClankerFastOcctManifest | null;
  CLANKER_LAZY_ASSETS?: ClankerLazyAssets;
  ClankerEffects?: ClankerEffectsApi;
  toolTargets?: ClankerToolTargetsApi;
  themePalette?: ClankerThemePaletteApi;
  AUTO_ICON_SVG?: string;
  autoIcon?: () => string;
  AGENT_ICONS?: Record<string, string>;
  BRAND_ICONS?: Record<string, string>;
  PROVIDERS?: ClankerProviderDescriptor[];
  PROVIDER_IDS?: string[];
  AGENT_NAMES?: Record<string, string>;
  syncProviders?: (providersList?: ClankerProviderDescriptor[], accentCssText?: string) => void;
  initLogViewer?: (options: { vscode: VsCodeWebviewApi; modal: ClankerLogViewerModal }) => ClankerLogViewerApi;
  initAppsHub?: (options: { vscode: VsCodeWebviewApi; modal: ClankerLogViewerModal; pins?: ClankerAppsHubPins }) => ClankerAppsHubApi;
  appBrandMark?: (...names: string[]) => { svg: string; color: string } | null;
  initPeople?: (options: { vscode: VsCodeWebviewApi; modal: ClankerPeopleModal }) => ClankerPeopleApi;
  clankerLog?: (level: string, source: string, message: unknown, stack?: string, details?: string) => void;
  shapeBubbleCard?: (card: Element) => void;
  bubbleOutline?: (w: number, h: number, tail?: number) => string;
  watchBubbleTranscript?: (el: Element | null) => () => void;
  ClankerRailDrag?: {
    create: (options: ClankerRailDragOptions) => { readonly active: boolean; cancel: () => void };
    showUndo: (text: string, onUndo: () => void) => { close: (now?: boolean) => void };
    DWELL_MS: number;
  };
}
