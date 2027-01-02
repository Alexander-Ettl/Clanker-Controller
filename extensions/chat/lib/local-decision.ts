'use strict';

// Optional on-device System-One decision model manager powered by llama.cpp (`llama-server` /v1/systemone).
// Serves as a 100% local, offline drop-in alternative to Cloudflare Clef for Auto-Routing and work-context icons.
// Nothing is bundled with Clanker Controller: prebuilt llama.cpp binaries and quantized GGUF weights are
// downloaded on demand into a non-synced local cache folder (outside the repo and outside Nextcloud/OneDrive).

const fs = require('node:fs') as typeof import('node:fs');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const net = require('node:net') as typeof import('node:net');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const { pipeline } = require('node:stream/promises') as typeof import('node:stream/promises');
const { matchUiBlocksIntent } = require('./ui-intent.ts') as {
  matchUiBlocksIntent: (options: {
    prompt?: string;
    skills?: Array<object | string>;
    autoMatch?: Record<string, boolean>;
    usedSkills?: Set<string> | string[] | null;
    localDecision?: LocalDecisionManager | null;
    allowLocalModel?: boolean;
    modelId?: string;
    signal?: AbortSignal | null;
    timeoutMs?: number;
  }) => Promise<unknown>;
};

type ChildProcess = import('node:child_process').ChildProcess;

interface LocalModelSpec {
  readonly id: string;
  readonly label: string;
  readonly repo: string;
  readonly file: string;
  readonly mmproj?: string;
  readonly sizeMb: number;
  readonly ramGb?: number;
  readonly vision: boolean;
  readonly license: string;
  readonly serverArgs: readonly string[];
  readonly description?: string;
  readonly revision?: string;
  readonly sha256?: string;
}

interface ResolveDirOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: string;
}

interface FindInPathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  existsSync?: (p: import('node:fs').PathLike) => boolean;
}

interface ReleaseAsset {
  name?: string;
  browser_download_url?: string;
  digest?: string;
}

interface ReleaseEntry {
  assets?: ReleaseAsset[];
}

interface SystemOneImageInput {
  base64?: string;
  content_type?: string;
}

interface RunProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  spawnImpl?: typeof spawn;
  signal?: AbortSignal;
}

interface RuntimeInfo {
  path: string;
  source: 'env' | 'managed' | 'path';
}

interface ProgressEvent {
  stage: string;
  percent: number | null;
  message: string;
}

interface DownloadProgress {
  downloadedMb: number;
  totalMb: number | null;
  percent: number | null;
}

interface DownloadFileOptions {
  label?: string;
  onProgress?: (progress: DownloadProgress) => void;
  sha256?: string;
}

interface RunningServerInfo {
  child: ChildProcess;
  port: number;
  modelId: string;
  hasVision: boolean;
  completedPrompt?: boolean;
}

interface EnsureServerResult {
  baseUrl: string;
  hasVision: boolean;
  external: boolean;
}

interface LocalDecisionManagerOptions {
  rootDir?: string;
  role?: 'decision' | 'typing';
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
  pickPortImpl?: () => Promise<number>;
  idleTimeoutMs?: number;
  startupTimeoutMs?: number;
  onChange?: () => void;
}

interface InstallResult {
  ok: boolean;
  model?: string;
  error?: string;
}

interface ModelSnapshotEntry {
  id: string;
  label: string;
  sizeMb: number;
  ramGb: number | undefined;
  vision: boolean;
  license: string;
  description: string | undefined;
  installed: boolean;
  visionInstalled: boolean;
  bytes: number;
}

interface LocalDecisionSnapshot {
  dir: string;
  externalUrl: string;
  runtime: { installed: boolean; path: string; source: string };
  running: boolean;
  runningModel: string;
  models: ModelSnapshotEntry[];
  selectedModel: string;
  ready: boolean;
  busy: boolean;
  progress: ProgressEvent | null;
  error: string;
}

interface DecidePayload {
  state?: unknown;
  questions?: unknown;
  images?: Array<string | SystemOneImageInput>;
}

interface SuggestUiBlocksOptions {
  prompt?: string;
  skills?: Array<object | string>;
  autoMatch?: Record<string, boolean>;
  usedSkills?: Set<string> | string[] | null;
  modelId?: string;
  signal?: AbortSignal | null;
  timeoutMs?: number;
}

interface NodeReadableLike extends NodeJS.ReadableStream {
  pipe: NodeJS.ReadableStream['pipe'];
}

const LLAMA_RELEASES_API = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=15';
const DEFAULT_DECISION_MODEL = 'h2o-lightning-4b';
const IDLE_STOP_MS = 5 * 60 * 1000;
const STARTUP_TIMEOUT_MS = 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 20 * 1000;

const LOCAL_DECISION_MODELS: readonly LocalModelSpec[] = Object.freeze([
  {
    id: 'h2o-lightning-4b',
    label: 'H2O-Lightning 4B · Recommended',
    repo: 'h2oai/h2o-lightning-4b-gguf',
    file: 'h2o-lightning-4b-Q4_K_M.gguf',
    mmproj: 'mmproj-lightning-f16.gguf',
    sizeMb: 3380,
    ramGb: 4.5,
    vision: true,
    license: 'Apache-2.0',
    serverArgs: Object.freeze(['-c', '16384', '-np', '1', '--no-kv-unified', '--image-max-tokens', '1600']),
    description: 'Best local alternative to Cloudflare Clef: beats Clef-Flash on JevBench and reads screenshots.',
  },
  {
    id: 'h2o-lightning-4b-q8',
    label: 'H2O-Lightning 4B · Q8 Accurate',
    repo: 'h2oai/h2o-lightning-4b-gguf',
    file: 'h2o-lightning-4b-Q8_0.gguf',
    mmproj: 'mmproj-lightning-f16.gguf',
    sizeMb: 5150,
    ramGb: 6.5,
    vision: true,
    license: 'Apache-2.0',
    serverArgs: Object.freeze(['-c', '16384', '-np', '1', '--no-kv-unified', '--image-max-tokens', '1600']),
    description: '8-bit H2O-Lightning 4B (99.9% parity with full precision) with screenshot support.',
  },
  {
    id: 'd1-2b',
    label: 'Liquid d1-2B · Fast & Light',
    repo: 'LiquidAI/d1-2B-GGUF',
    file: 'd1-2B-Q4_K_M.gguf',
    mmproj: 'mmproj-d1-2B-Q8_0.gguf',
    sizeMb: 1300,
    ramGb: 2.2,
    vision: true,
    license: 'LFM-1.0',
    serverArgs: Object.freeze(['-c', '16384', '-b', '8192', '-ub', '8192', '-np', '1']),
    description: 'Compact 2B decision model (~1.3 GB total); fastest on laptops and CPU-only machines.',
  },
  {
    id: 'clef-flash',
    label: 'Clef-Flash 9B · Local Clef',
    repo: 'ggml-org/Clef-Flash-GGUF',
    file: 'Clef-Flash-Q4_K_M.gguf',
    mmproj: 'mmproj-Clef-Flash-Q8_0.gguf',
    sizeMb: 7350,
    ramGb: 9,
    vision: true,
    license: 'Apache-2.0',
    serverArgs: Object.freeze(['-c', '16384', '-b', '8192', '-ub', '8192', '-np', '1']),
    description: 'Cloudflare’s open-weight Clef-Flash 9B running locally; needs ~9 GB free RAM or VRAM.',
  },
]);

const LOCAL_TYPING_MODELS: readonly LocalModelSpec[] = Object.freeze([
  { id: 'qwen3-0.6b', label: 'Qwen3 0.6B Base', repo: 'ss-lab/Qwen3-0.6B-Base-GGUF', file: 'Qwen3-0.6B-Base-Q4_K_M.gguf', sizeMb: 379, ramGb: 1,
    revision: '7c8cf480b5034b433a853862ef7ac314d971228b', sha256: 'cf1f5c4553bfad44e6b8e0f6ed87d2a1d9ddfa16002f814615597db7cdce612a' },
  { id: 'qwen3-1.7b', label: 'Qwen3 1.7B Base', repo: 'Antigma/Qwen3-1.7B-Base-GGUF', file: 'qwen3-1.7b-base-q4_k_m.gguf', sizeMb: 1057, ramGb: 2,
    revision: '01239806583233fab6810e44a49245608714dd5a', sha256: '97a4219d3e85be6c7912825393612737b9ec8236e5de02f93132d9c4a4ac9aa9' },
  // Raw /completion needs pretrained weights. Chat-tuned variants can answer the draft.
  { id: 'qwen3.5-2b', label: 'Qwen3.5 2B Base', repo: 'mradermacher/Qwen3.5-2B-Base-GGUF', file: 'Qwen3.5-2B-Base.Q4_K_M.gguf', sizeMb: 1215, ramGb: 3,
    revision: '85875686059c8887714b9cfbe4f091efc5484a2d', sha256: '1c42c644e4018f02ddf736e08426aa4597ba76f9de2aa649ef4cd669231743d3' },
  { id: 'qwen3.5-4b', label: 'Qwen3.5 4B Base', repo: 'mradermacher/Qwen3.5-4B-Base-GGUF', file: 'Qwen3.5-4B-Base.Q4_K_M.gguf', sizeMb: 2583, ramGb: 5,
    revision: '4fb54fe7d3a51951fddba9fab026259f83d577fc', sha256: '1be1aecf1a4df0bffa3d48e53df111714a6632b9d835115af996d7b95185eb29' },
  { id: 'qwen3.5-9b', label: 'Qwen3.5 9B Base', repo: 'mradermacher/Qwen3.5-9B-Base-GGUF', file: 'Qwen3.5-9B-Base.Q4_K_M.gguf', sizeMb: 5368, ramGb: 8,
    revision: 'a750a7d23db1f1f0915476039b5fc71ce85d85eb', sha256: '4171d5fec62a373744ca4f01ec9e2378c092a65f480c039e9c679d910351fda2' },
].map((model): LocalModelSpec => {
  const gpu = model.id.startsWith('qwen3.5-');
  return Object.freeze({
    ...model, license: 'Apache-2.0', vision: false,
    description: gpu ? 'Uses GPU acceleration when available.' : 'Runs on the CPU.',
    serverArgs: ['-c', '2048', '-np', '1', '-ngl', gpu ? 'auto' : '0'],
  });
}));

function modelById(id?: string): LocalModelSpec {
  return LOCAL_DECISION_MODELS.find((entry) => entry.id === id)
    || LOCAL_DECISION_MODELS.find((entry) => entry.id === DEFAULT_DECISION_MODEL)!;
}

function hfFileUrl(repo: string, file: string): string {
  return `https://huggingface.co/${repo}/resolve/main/${file}`;
}

/**
 * Local non-synced storage folder for llama-server and GGUF decision model weights.
 * Never places binaries or models inside the repository or synced Nextcloud/OneDrive folders.
 */
function resolveLocalDecisionDir({ env = process.env, platform = process.platform, homedir = os.homedir() }: ResolveDirOptions = {}): string {
  if (env.CLANKER_LOCAL_DECISION_DIR) return path.resolve(env.CLANKER_LOCAL_DECISION_DIR);
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(homedir, 'AppData', 'Local');
    return path.join(base, 'clanker-controller', 'local-decision');
  }
  const base = env.XDG_CACHE_HOME || path.join(homedir, '.cache');
  return path.join(base, 'clanker-controller', 'local-decision');
}

function executableNames(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'win32' ? ['llama-server.exe'] : ['llama-server'];
}

function findInPath(names: string[], { env = process.env, platform = process.platform, existsSync = fs.existsSync }: FindInPathOptions = {}): string {
  const pathEnv = env.PATH || env.Path || '';
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of pathEnv.split(sep).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch { /* ignore unreadable PATH entry */ }
    }
  }
  return '';
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function pickLlamaReleaseAsset(assets: ReleaseAsset[] | undefined, platform: NodeJS.Platform = process.platform, arch: string = process.arch, preferVulkan = false): ReleaseAsset | null {
  const list = Array.isArray(assets) ? assets : [];
  let patterns: RegExp[] = [];
  if (platform === 'win32') {
    patterns = arch === 'arm64'
      ? [/^llama-[^/]+-bin-win-cpu-arm64\.zip$/i, /^llama-[^/]+-bin-win-cpu-x64\.zip$/i]
      : [/^llama-[^/]+-bin-win-cpu-x64\.zip$/i];
    if (preferVulkan && arch === 'x64') patterns.unshift(/^llama-[^/]+-bin-win-vulkan-x64\.zip$/i);
  } else if (platform === 'darwin') {
    patterns = arch === 'arm64'
      ? [/^llama-[^/]+-bin-macos-arm64\.tar\.gz$/i, /^llama-[^/]+-bin-macos-arm64\.zip$/i]
      : [/^llama-[^/]+-bin-macos-x64\.tar\.gz$/i, /^llama-[^/]+-bin-macos-x64\.zip$/i];
  } else {
    patterns = arch === 'arm64'
      ? [/^llama-[^/]+-bin-ubuntu-arm64\.tar\.gz$/i, /^llama-[^/]+-bin-ubuntu-arm64\.zip$/i]
      : [/^llama-[^/]+-bin-ubuntu-x64\.tar\.gz$/i, /^llama-[^/]+-bin-ubuntu-x64\.zip$/i];
    if (preferVulkan && arch === 'x64') {
      patterns.unshift(/^llama-[^/]+-bin-ubuntu-vulkan-x64\.(?:tar\.gz|zip)$/i);
    }
  }
  for (const pattern of patterns) {
    const found = list.find((asset) => pattern.test(asset?.name || '') && asset?.browser_download_url);
    if (found) return found;
  }
  return null;
}

function validateLoopbackUrl(raw: unknown): string {
  if (!raw || typeof raw !== 'string') return '';
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('CLANKER_LOCAL_DECISION_URL must be a valid loopback http:// URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('CLANKER_LOCAL_DECISION_URL must use http or https.');
  }
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)) {
    throw new Error('Local decision server URL must point to localhost / 127.0.0.1.');
  }
  return parsed.origin;
}

function normalizeSystemOneImages(images: Array<string | SystemOneImageInput> | null | undefined): string[] {
  if (!Array.isArray(images) || !images.length) return [];
  const out: string[] = [];
  for (const item of images) {
    if (typeof item === 'string' && item.startsWith('data:')) {
      out.push(item);
    } else if (item && typeof item === 'object' && typeof item.base64 === 'string' && item.base64.trim()) {
      const mime = typeof item.content_type === 'string' && item.content_type.includes('/')
        ? item.content_type
        : 'image/jpeg';
      out.push(`data:${mime};base64,${item.base64.trim()}`);
    }
  }
  return out;
}

function runProcess(
  command: string,
  args: string[],
  { cwd, env, timeoutMs = 10 * 60 * 1000, spawnImpl = spawn, signal }: RunProcessOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnImpl(command, args, { cwd, env, signal, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer | string) => { stdout = (stdout + chunk.toString('utf8')).slice(-32000); });
    child.stderr?.on('data', (chunk: Buffer | string) => { stderr = (stderr + chunk.toString('utf8')).slice(-8000); });
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
    }, timeoutMs) : null;
    child.once('error', (error: Error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code: number | null) => {
      if (timer) clearTimeout(timer);
      if (timedOut) reject(new Error(`${command} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      else if (code !== 0) reject(new Error(`${command} exited with code ${code}${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).slice(-2).join(' ')}` : ''}`));
      else resolve({ stdout, stderr });
    });
  });
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function copyRuntimeFiles(sourceDir: string, targetDir: string, platform: NodeJS.Platform): void {
  fs.mkdirSync(targetDir, { recursive: true });
  const keep: (name: string) => boolean = platform === 'win32'
    ? (name) => /^(?:llama-server\.exe|[^/]+\.dll)$/i.test(name)
    : platform === 'darwin'
      ? (name) => name === 'llama-server' || /\.dylib$/i.test(name)
      : (name) => name === 'llama-server' || /\.so(?:\.[\d.]+)*$/i.test(name);
  for (const entry of fs.readdirSync(sourceDir)) {
    if (!keep(entry)) continue;
    const src = path.join(sourceDir, entry);
    const dest = path.join(targetDir, entry);
    const stat = fs.lstatSync(src);
    fs.rmSync(dest, { force: true });
    if (stat.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(src), dest);
    } else if (stat.isFile()) {
      fs.copyFileSync(src, dest);
      if (platform !== 'win32' && entry === 'llama-server') fs.chmodSync(dest, 0o755);
    }
  }
}

class LocalDecisionManager {
  env: NodeJS.ProcessEnv;
  role: 'decision' | 'typing';
  models: readonly LocalModelSpec[];
  defaultModel: string;
  platform: NodeJS.Platform;
  arch: string;
  rootDir: string;
  binDir: string;
  preferVulkan: boolean;
  modelsDir: string;
  fetchImpl: typeof fetch;
  spawnImpl: typeof spawn;
  pickPortImpl: () => Promise<number>;
  idleTimeoutMs: number;
  startupTimeoutMs: number;
  onChange: (() => void) | undefined;
  busy: boolean;
  progress: ProgressEvent | null;
  lastError: string;
  activeInstall: Promise<InstallResult> | null;
  server: RunningServerInfo | null;
  starting: Promise<RunningServerInfo> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  startupController: AbortController | null = null;

  constructor({
    rootDir,
    role = 'decision',
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    fetchImpl = globalThis.fetch,
    spawnImpl = spawn,
    pickPortImpl = pickFreePort,
    idleTimeoutMs = IDLE_STOP_MS,
    startupTimeoutMs = STARTUP_TIMEOUT_MS,
    onChange,
  }: LocalDecisionManagerOptions = {}) {
    this.env = env;
    this.role = role;
    this.models = role === 'typing' ? LOCAL_TYPING_MODELS : LOCAL_DECISION_MODELS;
    this.defaultModel = this.models[0].id;
    this.platform = platform;
    this.arch = arch;
    this.rootDir = rootDir ? path.resolve(rootDir) : resolveLocalDecisionDir({ env, platform });
    // Keep GPU libraries separate from the shared CPU runtime used by routing.
    const hasVulkan = platform === 'win32'
      ? Boolean(env.SystemRoot && fs.existsSync(path.join(env.SystemRoot, 'System32', 'vulkan-1.dll')))
      : platform === 'linux'
        ? ['/usr/lib/x86_64-linux-gnu/libvulkan.so.1', '/usr/lib64/libvulkan.so.1', '/usr/lib/libvulkan.so.1'].some((p) => fs.existsSync(p))
        : false;
    this.preferVulkan = role === 'typing' && arch === 'x64' && hasVulkan;
    this.binDir = path.join(this.rootDir, this.preferVulkan ? 'bin-typing' : 'bin');
    this.modelsDir = path.join(this.rootDir, 'models');
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.pickPortImpl = pickPortImpl;
    this.idleTimeoutMs = idleTimeoutMs;
    this.startupTimeoutMs = startupTimeoutMs;
    this.onChange = onChange;
    this.busy = false;
    this.progress = null;
    this.lastError = '';
    this.activeInstall = null;
    this.server = null;
    this.starting = null;
    this.idleTimer = null;
  }

  modelById(id?: string): LocalModelSpec { return this.models.find(model => model.id === id) || this.models[0]; }

  externalUrl(): string {
    if (this.role === 'typing') return '';
    if (!this.env.CLANKER_LOCAL_DECISION_URL) return '';
    return validateLoopbackUrl(this.env.CLANKER_LOCAL_DECISION_URL);
  }

  modelPath(modelId?: string): string {
    const model = this.modelById(modelId);
    return path.join(this.modelsDir, model.file);
  }

  mmprojPath(modelId?: string): string {
    const model = this.modelById(modelId);
    return model.mmproj ? path.join(this.modelsDir, model.mmproj) : '';
  }

  findRuntime(modelId = this.defaultModel): RuntimeInfo | null {
    if (this.env.CLANKER_LLAMA_SERVER && fs.existsSync(this.env.CLANKER_LLAMA_SERVER)) {
      return { path: this.env.CLANKER_LLAMA_SERVER, source: 'env' };
    }
    const names = executableNames(this.platform);
    for (const name of names) {
      const managed = path.join(this.binDir, name);
      if (fs.existsSync(managed)) return { path: managed, source: 'managed' };
      if (this.preferVulkan && modelId.startsWith('qwen3-')) {
        const existing = path.join(this.rootDir, 'bin', name);
        if (fs.existsSync(existing)) return { path: existing, source: 'managed' };
      }
    }
    const fromPath = findInPath(names, { env: this.env, platform: this.platform });
    if (fromPath) return { path: fromPath, source: 'path' };
    return null;
  }

  isModelInstalled(modelId?: string): boolean {
    try {
      return fs.statSync(this.modelPath(modelId)).size > 0;
    } catch {
      return false;
    }
  }

  hasVisionProjector(modelId?: string): boolean {
    const file = this.mmprojPath(modelId);
    if (!file) return false;
    try {
      return fs.statSync(file).size > 0;
    } catch {
      return false;
    }
  }

  isReady(selectedModelId: string = this.defaultModel): boolean {
    try {
      if (this.externalUrl()) return true;
    } catch {
      return false;
    }
    return Boolean(this.findRuntime(selectedModelId) && this.isModelInstalled(selectedModelId));
  }

  snapshot(selectedModelId: string = this.defaultModel): LocalDecisionSnapshot {
    let externalUrl = '';
    let urlError = '';
    try {
      externalUrl = this.externalUrl();
    } catch (error) {
      urlError = error instanceof Error ? error.message : String(error);
    }
    const selected = this.modelById(selectedModelId).id;
    const runtime = this.findRuntime(selected);
    const models: ModelSnapshotEntry[] = this.models.map((entry) => {
      let bytes = 0;
      let mmprojBytes = 0;
      try { bytes = fs.statSync(path.join(this.modelsDir, entry.file)).size; } catch { bytes = 0; }
      if (entry.mmproj) {
        try { mmprojBytes = fs.statSync(path.join(this.modelsDir, entry.mmproj)).size; } catch { mmprojBytes = 0; }
      }
      return {
        id: entry.id,
        label: entry.label,
        sizeMb: entry.sizeMb,
        ramGb: entry.ramGb,
        vision: entry.vision,
        license: entry.license,
        description: entry.description,
        installed: bytes > 0,
        visionInstalled: mmprojBytes > 0,
        bytes: bytes + mmprojBytes,
      };
    });
    const selectedInfo = models.find((entry) => entry.id === selected);
    return {
      dir: this.rootDir,
      externalUrl,
      runtime: runtime ? { installed: true, path: runtime.path, source: runtime.source } : { installed: false, path: '', source: '' },
      running: Boolean(this.server && this.server.child && this.server.child.exitCode === null),
      runningModel: this.server?.modelId || '',
      models,
      selectedModel: selected,
      ready: Boolean(externalUrl || (runtime && selectedInfo?.installed)),
      busy: this.busy,
      progress: this.progress,
      error: urlError || this.lastError,
    };
  }

  emitProgress(progress: ProgressEvent | null): void {
    this.progress = progress;
    this.onChange?.();
  }

  async downloadFile(url: string, destPath: string, { label = 'file', onProgress, sha256 }: DownloadFileOptions = {}): Promise<void> {
    if (typeof this.fetchImpl !== 'function') throw new Error('HTTP download is unavailable in this runtime.');
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const response = await this.fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Clanker-Controller-Local-Decision' },
    });
    if (!response.ok) throw new Error(`Could not download ${label} (HTTP ${response.status}).`);
    const total = Number(response.headers?.get?.('content-length')) || 0;
    const tmpPath = `${destPath}.tmp`;
    let downloaded = 0;
    let lastEmit = 0;
    const report = (force = false): void => {
      const now = Date.now();
      if (!force && now - lastEmit < 150) return;
      lastEmit = now;
      const percent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
      onProgress?.({
        downloadedMb: Number((downloaded / (1024 * 1024)).toFixed(1)),
        totalMb: total > 0 ? Number((total / (1024 * 1024)).toFixed(1)) : null,
        percent,
      });
    };
    let writer: import('node:fs').WriteStream | undefined;
    try {
      const stream = fs.createWriteStream(tmpPath);
      writer = stream;
      let writeError: Error | null = null;
      stream.on('error', (error: Error) => { writeError = error; });
      const body = response.body as unknown;
      if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
        const reader = (body as ReadableStream<Uint8Array>).getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (writeError) throw writeError;
          downloaded += value.byteLength;
          if (!stream.write(Buffer.from(value))) {
            await new Promise<void>((resolve, reject) => {
              if (writeError) { reject(writeError); return; }
              const onErr = (err: Error) => { stream.off('drain', onDrain); reject(err); };
              const onDrain = () => { stream.off('error', onErr); resolve(); };
              stream.once('error', onErr);
              stream.once('drain', onDrain);
            });
          }
          report(false);
        }
        await new Promise<void>((resolve, reject) => {
          if (writeError) { reject(writeError); return; }
          stream.once('error', reject);
          stream.end(resolve);
        });
      } else if (body && typeof (body as NodeReadableLike).pipe === 'function') {
        const nodeBody = body as NodeReadableLike;
        nodeBody.on('data', (chunk: Buffer | string) => { downloaded += chunk.length; report(false); });
        await pipeline(nodeBody, stream);
      } else {
        stream.destroy();
        const buf = Buffer.from(await response.arrayBuffer());
        downloaded = buf.byteLength;
        fs.writeFileSync(tmpPath, buf);
      }
      if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) {
        throw new Error(`Downloaded ${label} was empty.`);
      }
      if (sha256) {
        const hash = createHash('sha256');
        for await (const chunk of fs.createReadStream(tmpPath)) hash.update(chunk as Buffer);
        if (hash.digest('hex') !== sha256) throw new Error(`The download for ${label} did not match its checksum. Try again.`);
      }
      fs.renameSync(tmpPath, destPath);
      report(true);
    } catch (error) {
      if (writer && !writer.closed) {
        const w = writer;
        await new Promise<void>(resolve => { w.once('close', () => resolve()); w.destroy(); });
      }
      fs.rmSync(tmpPath, { force: true });
      throw error;
    }
  }

  async installRuntime(): Promise<void> {
    this.emitProgress({ stage: 'runtime', percent: null, message: 'Checking latest llama.cpp release…' });
    const releaseRes = await this.fetchImpl(LLAMA_RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Clanker-Controller-Local-Decision' },
    });
    if (!releaseRes.ok) throw new Error(`Could not query llama.cpp releases (HTTP ${releaseRes.status}).`);
    const releases = (await releaseRes.json()) as ReleaseEntry | ReleaseEntry[];
    const list = Array.isArray(releases) ? releases : [releases];
    const asset = list.map((rel) => pickLlamaReleaseAsset(rel?.assets, this.platform, this.arch, this.preferVulkan)).find(Boolean);
    if (!asset || !asset.name || !asset.browser_download_url) {
      throw new Error(`No prebuilt llama.cpp archive found for ${this.platform}/${this.arch}. Install llama-server on PATH and try again.`);
    }

    const isZip = /\.zip$/i.test(asset.name);
    const archivePath = path.join(this.rootDir, this.role + (isZip ? '-runtime.zip' : '-runtime.tar.gz'));
    const stageDir = path.join(this.rootDir, this.role + '-runtime-stage');
    fs.rmSync(stageDir, { recursive: true, force: true });
    try {
      await this.downloadFile(asset.browser_download_url, archivePath, {
        label: asset.name,
        sha256: asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : undefined,
        onProgress: ({ percent, downloadedMb, totalMb }) => {
          const detail = totalMb ? `${downloadedMb} / ${totalMb} MB` : `${downloadedMb} MB`;
          this.emitProgress({ stage: 'runtime', percent, message: `Downloading llama.cpp runtime (${detail})…` });
        },
      });
      this.emitProgress({ stage: 'runtime', percent: 100, message: 'Extracting llama-server…' });
      fs.mkdirSync(stageDir, { recursive: true });
      if (this.platform === 'win32') {
        await runProcess('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`,
        ], { spawnImpl: this.spawnImpl, env: this.env });
      } else if (isZip) {
        await runProcess('unzip', ['-o', '-q', archivePath, '-d', stageDir], { spawnImpl: this.spawnImpl, env: this.env });
      } else {
        await runProcess('tar', ['-xzf', archivePath, '-C', stageDir], { spawnImpl: this.spawnImpl, env: this.env });
      }
      const targetName = this.platform === 'win32' ? /^llama-server\.exe$/i : /^llama-server$/;
      const serverBin = walkFiles(stageDir).find((file) => targetName.test(path.basename(file)));
      if (!serverBin) throw new Error('Downloaded llama.cpp archive did not contain llama-server.');
      copyRuntimeFiles(path.dirname(serverBin), this.binDir, this.platform);
    } finally {
      fs.rmSync(archivePath, { force: true });
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  async install(modelId: string = this.defaultModel): Promise<InstallResult> {
    if (this.activeInstall) return this.activeInstall;
    const model = this.modelById(modelId);
    this.busy = true;
    this.lastError = '';
    this.emitProgress({ stage: 'starting', percent: null, message: `Preparing ${model.label}…` });

    const job = (async (): Promise<InstallResult> => {
      try {
        if (!this.findRuntime(model.id)) await this.installRuntime();
        if (!this.isModelInstalled(model.id)) {
          const url = model.revision ? `https://huggingface.co/${model.repo}/resolve/${model.revision}/${model.file}?download=true`
            : hfFileUrl(model.repo, model.file);
          await this.downloadFile(url, this.modelPath(model.id), {
            label: model.file, sha256: model.sha256,
            onProgress: ({ percent, downloadedMb, totalMb }) => {
              const detail = totalMb ? `${downloadedMb} / ${totalMb} MB` : `${downloadedMb} MB`;
              this.emitProgress({ stage: 'model', percent, message: `Downloading ${model.label} (${detail})…` });
            },
          });
        }
        if (model.mmproj && !this.hasVisionProjector(model.id)) {
          await this.downloadFile(hfFileUrl(model.repo, model.mmproj), this.mmprojPath(model.id), {
            label: model.mmproj,
            onProgress: ({ percent, downloadedMb, totalMb }) => {
              const detail = totalMb ? `${downloadedMb} / ${totalMb} MB` : `${downloadedMb} MB`;
              this.emitProgress({ stage: 'vision', percent, message: `Downloading screenshot support (${detail})…` });
            },
          });
        }
        this.busy = false;
        this.progress = null;
        this.lastError = '';
        this.onChange?.();
        return { ok: true, model: model.id };
      } catch (error) {
        this.busy = false;
        this.progress = null;
        this.lastError = error instanceof Error ? error.message : String(error);
        this.onChange?.();
        return { ok: false, error: this.lastError };
      } finally {
        this.activeInstall = null;
      }
    })();

    this.activeInstall = job;
    return job;
  }

  removeModel(modelId?: string): { ok: true; model: string } {
    const model = this.modelById(modelId);
    if (this.server?.modelId === model.id) this.stop();
    fs.rmSync(this.modelPath(model.id), { force: true });
    if (model.mmproj) {
      const stillNeeded = this.models.some(
        (other) => other.id !== model.id && other.mmproj === model.mmproj && this.isModelInstalled(other.id),
      );
      if (!stillNeeded) fs.rmSync(this.mmprojPath(model.id), { force: true });
    }
    this.lastError = '';
    this.onChange?.();
    return { ok: true, model: model.id };
  }

  touchIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this.idleTimeoutMs || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => { this.stop(); }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  stop(): void {
    this.startupController?.abort();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const current = this.server;
    this.server = null;
    if (current?.child && current.child.exitCode === null) {
      try { current.child.kill('SIGTERM'); } catch { /* already gone */ }
      const force = setTimeout(() => {
        try { if (current.child.exitCode === null) current.child.kill('SIGKILL'); } catch { /* ignore */ }
      }, 2000);
      force.unref?.();
    }
    this.onChange?.();
  }

  async ensureServer(modelId: string = this.defaultModel, { signal }: { signal?: AbortSignal | null } = {}): Promise<EnsureServerResult> {
    const external = this.externalUrl();
    if (external) return { baseUrl: external, hasVision: true, external: true };

    const model = this.modelById(modelId);
    if (this.server && this.server.modelId === model.id && this.server.child?.exitCode === null) {
      this.touchIdleTimer();
      return { baseUrl: `http://127.0.0.1:${this.server.port}`, hasVision: this.server.hasVision, external: false };
    }
    if (this.starting) {
      const running = await this.starting;
      if (running.modelId === model.id && this.server?.child?.exitCode === null) {
        this.touchIdleTimer();
        return { baseUrl: `http://127.0.0.1:${running.port}`, hasVision: running.hasVision, external: false };
      }
    }

    const runtime = this.findRuntime(model.id);
    if (!runtime) {
      throw new Error('Local decision runtime (llama-server) is not installed. Open Settings > Auto-Routing and click Install & download.');
    }
    const modelFile = this.modelPath(model.id);
    if (!this.isModelInstalled(model.id)) {
      throw new Error(`Local decision model "${model.label}" is not downloaded yet. Open Settings > Auto-Routing and click Download model.`);
    }
    if (this.server) this.stop();

    const startup = new AbortController();
    this.startupController = startup;
    const startSignal = signal ? AbortSignal.any([startup.signal, signal]) : startup.signal;
    const startJob = (async (): Promise<RunningServerInfo> => {
      const port = await this.pickPortImpl();
      startSignal.throwIfAborted();
      const hasVision = this.hasVisionProjector(model.id);
      const args = [
        '--host', '127.0.0.1',
        '--port', String(port),
        '-m', modelFile,
        '--alias', model.id,
        ...model.serverArgs,
      ];
      if (hasVision) args.push('--mmproj', this.mmprojPath(model.id));

      const serverEnv: NodeJS.ProcessEnv = { ...this.env };
      if (runtime.source === 'managed') {
        if (this.platform === 'linux') {
          serverEnv.LD_LIBRARY_PATH = serverEnv.LD_LIBRARY_PATH ? `${this.binDir}:${serverEnv.LD_LIBRARY_PATH}` : this.binDir;
        } else if (this.platform === 'darwin') {
          serverEnv.DYLD_LIBRARY_PATH = serverEnv.DYLD_LIBRARY_PATH ? `${this.binDir}:${serverEnv.DYLD_LIBRARY_PATH}` : this.binDir;
        }
      }

      const child = this.spawnImpl(runtime.path, args, {
        env: serverEnv,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer | string) => { stderr = (stderr + chunk.toString('utf8')).slice(-4000); });
      let exitInfo: { error?: Error; code?: number | null } | null = null;
      child.once('error', (error: Error) => { exitInfo = { error }; });
      child.once('close', (code: number | null) => {
        exitInfo = { code };
        if (this.server?.child === child) {
          this.server = null;
          if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
          this.onChange?.();
        }
      });

      const baseUrl = `http://127.0.0.1:${port}`;
      const deadline = Date.now() + this.startupTimeoutMs;
      const killStarting = (): void => { try { child.kill('SIGTERM'); } catch {} };
      startSignal.addEventListener('abort', killStarting, { once: true });
      try {
        while (Date.now() < deadline) {
          startSignal.throwIfAborted();
          if (exitInfo) {
            const info = exitInfo as { error?: Error; code?: number | null };
            const detail = info.error ? info.error.message : `exited with code ${info.code}${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).slice(-2).join(' ')}` : ''}`;
            throw new Error(`Local decision server failed to start (${detail}).`);
          }
          try {
            const res = await this.fetchImpl(`${baseUrl}/health`, {
              method: 'GET',
              redirect: 'error',
              signal: AbortSignal.any([startSignal, AbortSignal.timeout(1500)]),
            });
            if (res.ok) {
              startSignal.throwIfAborted();
              const info: RunningServerInfo = { child, port, modelId: model.id, hasVision };
              this.server = info;
              this.touchIdleTimer();
              this.onChange?.();
              return info;
            }
          } catch { /* still starting */ }
          await new Promise<void>((resolve) => setTimeout(resolve, 150));
        }
        killStarting();
        throw new Error('Local decision server timed out while loading the model.');
      } finally {
        startSignal.removeEventListener('abort', killStarting);
      }
    })();

    this.starting = startJob;
    try {
      const info = await startJob;
      return { baseUrl: `http://127.0.0.1:${info.port}`, hasVision: info.hasVision, external: false };
    } finally {
      if (this.starting === startJob) this.starting = null;
      if (this.startupController === startup) this.startupController = null;
    }
  }

  async complete(prompt: string, { modelId = this.defaultModel, signal }: { modelId?: string; signal?: AbortSignal | null } = {}): Promise<string> {
    signal?.throwIfAborted();
    const { baseUrl } = await this.ensureServer(modelId);
    signal?.throwIfAborted();
    // On the first GPU request Vulkan may still be compiling shaders. A new
    // keystroke always aborts the old request, including during warmup.
    const server = this.server;
    const timeout = AbortSignal.timeout(!server?.completedPrompt && modelId.startsWith('qwen3.5-') ? 20000 : 2500);
    const response = await this.fetchImpl(`${baseUrl}/completion`, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, n_predict: 12, temperature: 0, cache_prompt: true, stop: ['\n'] }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    this.touchIdleTimer();
    if (!response.ok) throw new Error(`Typing model returned HTTP ${response.status}.`);
    const parsed = (await response.json()) as { content?: string };
    if (server) server.completedPrompt = true;
    return parsed.content || '';
  }

  async decide(
    payload: DecidePayload,
    { modelId = this.defaultModel, signal, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS }: { modelId?: string; signal?: AbortSignal | null; timeoutMs?: number } = {},
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const { baseUrl, hasVision } = await this.ensureServer(modelId, { signal });
    const images = hasVision ? normalizeSystemOneImages(payload?.images) : [];
    const body = {
      state: payload?.state,
      questions: payload?.questions,
      ...(images.length ? { images } : {}),
    };
    const timeout = AbortSignal.timeout(Math.max(2000, Math.min(timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS, 120000)));
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.fetchImpl(`${baseUrl}/v1/systemone`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: combined,
    });
    this.touchIdleTimer();
    const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } | string };
    if (!response.ok) {
      const msg = (typeof data?.error === 'object' ? data.error?.message : data?.error) || `HTTP ${response.status}`;
      throw new Error(`Local decision server returned ${response.status}: ${msg}`);
    }
    return data;
  }

  /**
   * Suggests the `clanker-ui-blocks` skill when a prompt clearly benefits from an inline
   * interactive UI block (heuristic fast-path + optional local System-One confirmation on
   * borderline prompts when the local model is ready). Always fails open (`null`).
   */
  async suggestUiBlocks({
    prompt = '',
    skills = [],
    autoMatch = {},
    usedSkills = null,
    modelId = this.defaultModel,
    signal = null,
    timeoutMs = 3500,
  }: SuggestUiBlocksOptions = {}): Promise<unknown> {
    const selectedModel = modelId || this.defaultModel;
    const ready = this.isReady(selectedModel);
    return matchUiBlocksIntent({
      prompt,
      skills,
      autoMatch,
      usedSkills,
      localDecision: ready ? this : null,
      allowLocalModel: ready,
      modelId: selectedModel,
      signal,
      timeoutMs,
    });
  }
}

module.exports = {
  DEFAULT_DECISION_MODEL,
  IDLE_STOP_MS,
  LLAMA_RELEASES_API,
  LOCAL_DECISION_MODELS,
  LOCAL_TYPING_MODELS,
  LocalDecisionManager,
  hfFileUrl,
  modelById,
  normalizeSystemOneImages,
  pickLlamaReleaseAsset,
  resolveLocalDecisionDir,
  validateLoopbackUrl,
};
