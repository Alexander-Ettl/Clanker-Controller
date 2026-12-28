'use strict';

// Optional on-device speech-to-text manager. Whisper models run in whisper.cpp (`whisper-cli`), NVIDIA's Parakeet
// models in sherpa-onnx (`parakeet.ts`). Nothing is bundled with Clanker Controller: programs and model weights are downloaded
// on demand into a non-synced local cache folder (outside the repo and outside Nextcloud/OneDrive).
//
// Whisper takes the personal voice dictionary through `--prompt`. Parakeet has no such input; there the
// dictionary only helps in the cleanup that follows a formatted dictation.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Parakeet } = require('./parakeet.ts');
const { extractTarGz } = require('./vendor-asset-cache.ts') as { extractTarGz: (packed: Buffer, dir: string, options: { stripPrefix: string }) => string[] };

const HF_MODEL_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';
const WHISPER_RELEASE_API = 'https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest';
const WHISPER_REPO_URL = 'https://github.com/ggml-org/whisper.cpp.git';
const VAD_MODEL = 'ggml-silero-v6.2.0.bin';
const VAD_MODEL_URL = `https://huggingface.co/ggml-org/whisper-vad/resolve/main/${VAD_MODEL}`;
const DEFAULT_LOCAL_MODEL = 'small.en';
const TRANSCRIBE_TIMEOUT_MS = 5 * 60 * 1000;

const SHERPA_VERSION = '2.0.4';
// The library with its Node.js interface, as published on npm: ready to use, so nothing has to be compiled.
const SHERPA_RUNTIMES: Record<string, [string, string]> = {
  'linux-x64': ['linux-x64', 'sha512-jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ=='],
  'linux-arm64': ['linux-arm64', 'sha512-iou2bxfwlEhQ+mx5D44dBL3RtpkZGdPmpFUrNEy2wORZRVJHZKSI4o+GyafWw/IkCpRF9eCGGZtFM0K1Nx6eMA=='],
  'win32-x64': ['win-x64', 'sha512-Lf1A2KpglbuiGpGDZYmZmsCmo52VzpKJD/3UU2ZGbva1vx2SdrOy6regSTJEJ5+qLS+eyJTYZ6O78gwWNFPR3g=='],
  'win32-arm64': ['win-arm64', 'sha512-kYLuNMj2Gl+smZhqwrxeVa1t+TyM4Q/flcQ05aAWgt9xZp82augzRZCOozrROZ+Ez/z4teI1d92KmNp5tB/lww=='],
  'darwin-x64': ['darwin-x64', 'sha512-5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q=='],
  'darwin-arm64': ['darwin-arm64', 'sha512-s4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q=='],
};
const SHERPA_VAD = {
  name: 'silero_vad.onnx',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  bytes: 643854,
  sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
};
const hfFiles = (repo, revision, files) => files.map(([name, bytes, sha256]) => (
  { name, bytes, sha256, url: `https://huggingface.co/${repo}/resolve/${revision}/${name}` }));

const LOCAL_STT_MODELS = Object.freeze([
  {
    id: 'base.en',
    label: 'Base · Fast',
    group: 'english',
    language: 'en',
    file: 'ggml-base.en-q5_1.bin',
    sizeMb: 60,
    ramGb: 0.3,
    description: 'Quick English transcription with low memory use.',
  },
  {
    id: 'small.en',
    label: 'Small · Balanced',
    group: 'english',
    language: 'en',
    file: 'ggml-small.en-q5_1.bin',
    sizeMb: 190,
    ramGb: 0.5,
    description: 'Recommended English default: accurate and light on RAM.',
  },
  {
    id: 'medium.en',
    label: 'Medium · Accurate',
    group: 'english',
    language: 'en',
    file: 'ggml-medium.en-q5_0.bin',
    sizeMb: 539,
    ramGb: 1.5,
    description: 'Higher English accuracy; needs ~1.5 GB free RAM.',
  },
  {
    id: 'parakeet-unified-en-0.6b',
    label: 'NVIDIA Parakeet Unified',
    group: 'english',
    language: 'en',
    engine: 'sherpa',
    files: hfFiles('csukuangfj2/sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming', '8a99bd99ad2c56dae89215b4523bfa090521a173', [
      ['encoder.int8.onnx', 42573649, '8bc29bba33af21aabbfb181a1e256bf70af9e0865294653b6beb2623bb711e4c'],
      ['encoder.int8.weights', 611491584, 'f1cf4caab697aaa20988a590f8c85f9ad9f45858f5f80a5715e1aed758198523'],
      ['decoder.int8.onnx', 7257753, 'a5e223392c90e75f8144cdb5eb95af7625db389e39edef2bd1a9c872b3298fe6'],
      ['joiner.int8.onnx', 1735860, '869f43f7d24595c55581ad3bf249a935fb8a71389fbdaa7504b9f46f93140f8a'],
      ['tokens.txt', 8952, 'dc0b4584ab2e4ddbf888425c076c61b736e7356a015250db7d307e6f1a8188ff'],
      ['ort.config', 43, '50e7833bd35c72db4196a611dfa432ad0446a7c2fa06dbaa93b6d4ae2c864b14'],
    ]),
    sizeMb: 663,
    ramGb: 1.3,
    description: 'NVIDIA’s English model with punctuation. Your dictionary only helps with Format with LLM.',
  },
  {
    id: 'small',
    label: 'Small · Fast',
    group: 'multilingual',
    language: 'auto',
    file: 'ggml-small-q5_1.bin',
    sizeMb: 190,
    ramGb: 0.5,
    description: 'Multilingual (auto-detects 90+ languages) with modest RAM use.',
  },
  {
    id: 'large-v3-turbo',
    label: 'Large v3 Turbo · Best',
    group: 'multilingual',
    language: 'auto',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    sizeMb: 574,
    ramGb: 1.6,
    description: 'Best local multilingual quality; needs ~1.6 GB free RAM.',
  },
  {
    id: 'parakeet-tdt-0.6b-v3',
    label: 'NVIDIA Parakeet TDT v3',
    group: 'multilingual',
    language: 'auto',
    engine: 'sherpa',
    files: hfFiles('csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', '1b9656b62082e659d631466eedad15e7fa75b2e0', [
      ['encoder.int8.onnx', 653312901, '75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f'],
      ['decoder.int8.onnx', 11845274, '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5'],
      ['joiner.int8.onnx', 6355277, 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98'],
      ['tokens.txt', 93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'],
    ]),
    sizeMb: 672,
    ramGb: 1.3,
    description: 'Detects 25 European languages, with punctuation. Your dictionary only helps with Format with LLM.',
  },
]);

function modelById(id) {
  return LOCAL_STT_MODELS.find((entry) => entry.id === id) || LOCAL_STT_MODELS.find((entry) => entry.id === DEFAULT_LOCAL_MODEL);
}

/** Whether a model stays loaded between two pieces of speech, so that text can follow the voice closely. */
function staysLoaded(modelId) {
  return modelById(modelId).engine === 'sherpa';
}

/** What a model is made of. Whisper models are one file without a known size. */
function modelFiles(model) {
  return model.files || [{ name: model.file, url: modelDownloadUrl(model) }];
}

function modelDownloadUrl(model) {
  return `${HF_MODEL_BASE}/${model.file}`;
}

/** `expected`: SHA-256 as hex, or npm's `sha512-<base64>`. */
function matchesChecksum(file, expected): Promise<boolean> {
  const npm = expected.startsWith('sha512-');
  return new Promise((resolve, reject) => {
    const hash = createHash(npm ? 'sha512' : 'sha256');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(npm ? hash.digest('base64') === expected.slice(7) : hash.digest('hex') === expected));
  });
}

/**
 * Local non-synced storage folder for whisper-cli and GGML model weights.
 * Never places binaries or models inside the repository or synced Nextcloud/OneDrive folders.
 */
function resolveLocalSttDir({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  if (env.CLANKER_LOCAL_STT_DIR) return path.resolve(env.CLANKER_LOCAL_STT_DIR);
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(homedir, 'AppData', 'Local');
    return path.join(base, 'clanker-controller', 'local-stt');
  }
  const base = env.XDG_CACHE_HOME || path.join(homedir, '.cache');
  return path.join(base, 'clanker-controller', 'local-stt');
}

function executableNames(platform = process.platform) {
  return platform === 'win32'
    ? ['whisper-cli.exe', 'whisper-cpp.exe']
    : ['whisper-cli', 'whisper-cpp'];
}

function findInPath(names, { env = process.env, platform = process.platform, existsSync = fs.existsSync } = {}) {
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

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function runProcess(command, args, { cwd, env, timeoutMs = 10 * 60 * 1000, spawnImpl = spawn, onLine, signal }: Record<string, any> = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(command, args, { cwd, env, signal, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    const feed = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      if (isErr) stderr = (stderr + text).slice(-8000);
      else stdout = (stdout + text).slice(-64000);
      if (onLine) {
        const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (lines.length) onLine(lines[lines.length - 1]);
      }
    };
    child.stdout?.on('data', (chunk) => feed(chunk, false));
    child.stderr?.on('data', (chunk) => feed(chunk, true));
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
    }, timeoutMs) : null;
    child.once('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) reject(new Error(`${command} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      else if (code !== 0) reject(new Error(`${command} exited with code ${code}${stderr.trim() ? `: ${stderr.trim().split(/\r?\n/).slice(-2).join(' ')}` : ''}`));
      else resolve({ stdout, stderr });
    });
  });
}

function cleanWhisperTranscript(raw) {
  return String(raw || '')
    .replace(/\r/g, '')
    // Strip common Whisper non-speech bracket markers when emitted alone or inline.
    .replace(/\[(?:BLANK_AUDIO|SILENCE|MUSIC|APPLAUSE|NOISE)\]/gi, ' ')
    .replace(/\((?:silence|blank audio|inaudible)\)/gi, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function pickWindowsReleaseAsset(assets, arch = process.arch) {
  const list = Array.isArray(assets) ? assets : [];
  const names = arch === 'arm64'
    ? [/whisper-bin-arm64\.zip$/i, /whisper-bin-x64\.zip$/i]
    : [/whisper-bin-x64\.zip$/i, /whisper-blas-bin-x64\.zip$/i, /whisper-bin-Win32\.zip$/i];
  for (const pattern of names) {
    const found = list.find((asset) => pattern.test(asset?.name || '') && asset?.browser_download_url);
    if (found) return found;
  }
  return null;
}

class LocalSttManager {
  env: any;
  platform: any;
  arch: any;
  rootDir: string;
  binDir: string;
  modelsDir: string;
  fetchImpl: any;
  spawnImpl: any;
  onChange: any;
  busy: boolean;
  progress: any;
  lastError: string;
  activeInstall: any;
  installingVad: boolean;
  parakeet: any;

  constructor({
    rootDir,
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    fetchImpl = globalThis.fetch,
    spawnImpl = spawn,
    onChange,
    parakeet = new Parakeet(),
  }: Record<string, any> = {}) {
    this.parakeet = parakeet;
    this.env = env;
    this.platform = platform;
    this.arch = arch;
    this.rootDir = rootDir ? path.resolve(rootDir) : resolveLocalSttDir({ env, platform });
    this.binDir = path.join(this.rootDir, 'bin');
    this.modelsDir = path.join(this.rootDir, 'models');
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.onChange = onChange;
    this.busy = false;
    this.progress = null;
    this.lastError = '';
    this.activeInstall = null;
  }

  /** The file of a Whisper model, or the folder of a Parakeet model. */
  modelPath(modelId) {
    const model = modelById(modelId);
    return path.join(this.modelsDir, model.file || model.id);
  }

  /** Every file of a model with its place on disk and whether it is complete. */
  modelParts(model) {
    return modelFiles(model).map((part) => {
      const file = model.files ? path.join(this.modelPath(model.id), part.name) : this.modelPath(model.id);
      let bytes = 0;
      try { bytes = fs.statSync(file).size; } catch { /* not there */ }
      return { ...part, file, have: bytes, complete: part.bytes ? bytes === part.bytes : bytes > 0 };
    });
  }

  sherpaDir() {
    return path.join(this.rootDir, `sherpa-onnx-${SHERPA_VERSION}`);
  }

  sherpaAddon() {
    return path.join(this.sherpaDir(), 'sherpa-onnx.node');
  }

  /** The program that runs `modelId`. Without one: whisper.cpp. */
  findRuntime(modelId = '') {
    if (modelId && modelById(modelId).engine === 'sherpa') {
      // The folder appears in one step, once everything in it is there.
      const addon = this.sherpaAddon();
      return fs.existsSync(addon) ? { path: addon, source: 'managed', name: 'sherpa-onnx' } : null;
    }
    if (this.env.CLANKER_WHISPER_CLI && fs.existsSync(this.env.CLANKER_WHISPER_CLI)) {
      return { path: this.env.CLANKER_WHISPER_CLI, source: 'env' };
    }
    const names = executableNames(this.platform);
    for (const name of names) {
      const managed = path.join(this.binDir, name);
      if (fs.existsSync(managed)) return { path: managed, source: 'managed' };
    }
    const fromPath = findInPath(names, { env: this.env, platform: this.platform });
    if (fromPath) return { path: fromPath, source: 'path' };
    return null;
  }

  findVadRuntime() {
    const suffix = this.platform === 'win32' ? '.exe' : '';
    const names = ['whisper-vad-speech-segments', 'vad-speech-segments'].map(name => name + suffix);
    const runtime = this.findRuntime();
    const dirs = runtime ? [this.binDir, path.dirname(runtime.path)] : [this.binDir];
    return dirs.flatMap(dir => names.map(name => path.join(dir, name))).find(file => fs.existsSync(file))
      || findInPath(names, { env: this.env, platform: this.platform });
  }

  /** null means unavailable or unrecognized output. Zero means the detector found no speech. */
  async speechEnd(wav, signal) {
    const tool = this.findVadRuntime();
    const model = path.join(this.modelsDir, VAD_MODEL);
    if (!tool || !fs.existsSync(model)) return null;
    const { stdout } = await runProcess(tool, [
      '-f', wav, '-vm', model, '-t', '2', '-vt', '0.40', '-vspd', '100', '-vsd', '220', '-vp', '0', '-np',
    ], { env: this.env, spawnImpl: this.spawnImpl, timeoutMs: 12000, signal });
    const count = /^Detected (\d+) speech segments:/m.exec(stdout);
    if (!count) return null;
    const ends = [...stdout.matchAll(/^Speech segment \d+: start = [\d.]+, end = ([\d.]+)\s*$/gm)].map(match => Number(match[1]) / 100);
    if (ends.length !== Number(count[1]) || ends.some(end => !Number.isFinite(end) || end <= 0)) return null;
    return ends.length ? ends.reduce((last, end) => Math.max(last, end), 0) : 0;
  }

  isModelInstalled(modelId) {
    return this.modelParts(modelById(modelId)).every((part) => part.complete);
  }

  snapshot(selectedModelId = DEFAULT_LOCAL_MODEL) {
    const selected = modelById(selectedModelId).id;
    const runtime = this.findRuntime(selected);
    const models: Record<string, any>[] = LOCAL_STT_MODELS.map(({ files, ...entry }: Record<string, any>) => {
      const parts = this.modelParts({ files, ...entry });
      return {
        ...entry,
        installed: parts.every((part) => part.complete),
        bytes: parts.reduce((sum, part) => sum + part.have, 0),
      };
    });
    const selectedInfo = models.find((entry) => entry.id === selected);
    return {
      dir: this.rootDir,
      runtime: runtime ? { installed: true, path: runtime.path, source: runtime.source, name: runtime.name || 'whisper-cli' } : { installed: false, path: '', source: '' },
      models,
      selectedModel: selected,
      ready: Boolean(runtime && selectedInfo?.installed),
      busy: this.busy,
      progress: this.progress,
      error: this.lastError,
    };
  }

  emitProgress(progress) {
    this.progress = progress;
    this.onChange?.();
  }

  async downloadFile(url, destPath, { label = 'file', checksum = '', onProgress }: Record<string, any> = {}) {
    if (typeof this.fetchImpl !== 'function') throw new Error('HTTP download is unavailable in this runtime.');
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const response = await this.fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Clanker-Controller-Local-STT' },
    });
    if (!response.ok) throw new Error(`Could not download ${label} (HTTP ${response.status}).`);
    const total = Number(response.headers?.get?.('content-length')) || 0;
    const tmpPath = `${destPath}.tmp`;
    let downloaded = 0;
    let lastEmit = 0;
    const report = (force = false) => {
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
    try {
      const writer = fs.createWriteStream(tmpPath);
      let writeError = null;
      writer.on('error', (error) => { writeError = error; });
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (writeError) throw writeError;
          downloaded += value.byteLength;
          if (!writer.write(Buffer.from(value))) {
            await new Promise<void>((resolve, reject) => {
              if (writeError) { reject(writeError); return; }
              const onErr = (err) => { writer.off('drain', onDrain); reject(err); };
              const onDrain = () => { writer.off('error', onErr); resolve(); };
              writer.once('error', onErr);
              writer.once('drain', onDrain);
            });
          }
          report(false);
        }
        await new Promise((resolve, reject) => {
          if (writeError) { reject(writeError); return; }
          writer.once('error', reject);
          writer.end(resolve);
        });
      } else if (response.body && typeof response.body.pipe === 'function') {
        response.body.on('data', (chunk) => { downloaded += chunk.length; report(false); });
        await pipeline(response.body, writer);
      } else {
        writer.destroy();
        const buf = Buffer.from(await response.arrayBuffer());
        downloaded = buf.byteLength;
        fs.writeFileSync(tmpPath, buf);
      }
      if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) {
        throw new Error(`Downloaded ${label} was empty.`);
      }
      if (checksum && !await matchesChecksum(tmpPath, checksum)) {
        throw new Error(`The download of ${label} is damaged. Try again.`);
      }
      fs.renameSync(tmpPath, destPath);
      report(true);
    } catch (error) {
      fs.rmSync(tmpPath, { force: true });
      throw error;
    }
  }

  async installRuntimeWindows() {
    this.emitProgress({ stage: 'runtime', percent: null, message: 'Checking latest whisper.cpp Windows release…' });
    const releaseRes = await this.fetchImpl(WHISPER_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Clanker-Controller-Local-STT' },
    });
    if (!releaseRes.ok) throw new Error(`Could not query whisper.cpp releases (HTTP ${releaseRes.status}).`);
    const release = await releaseRes.json();
    let asset = pickWindowsReleaseAsset(release?.assets, this.arch);
    if (!asset) {
      // Version tags may have no binaries; whisper.cpp publishes Windows builds under separate build tags.
      const builds = await this.fetchImpl(WHISPER_RELEASE_API.replace('/latest', '?per_page=12'), {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Clanker-Controller-Local-STT' },
      });
      if (builds.ok) {
        const releases = await builds.json();
        if (Array.isArray(releases)) asset = releases.map(item => pickWindowsReleaseAsset(item.assets, this.arch)).find(Boolean);
      }
    }
    if (!asset) throw new Error('No Windows whisper.cpp binary zip found in the latest release.');

    const zipPath = path.join(this.rootDir, 'whisper-runtime.zip');
    const stageDir = path.join(this.rootDir, 'runtime-stage');
    fs.rmSync(stageDir, { recursive: true, force: true });
    try {
      await this.downloadFile(asset.browser_download_url, zipPath, {
        label: asset.name,
        onProgress: ({ percent, downloadedMb, totalMb }) => {
          const detail = totalMb ? `${downloadedMb} / ${totalMb} MB` : `${downloadedMb} MB`;
          this.emitProgress({ stage: 'runtime', percent, message: `Downloading whisper.cpp runtime (${detail})…` });
        },
      });
      this.emitProgress({ stage: 'runtime', percent: 100, message: 'Extracting whisper-cli…' });
      fs.mkdirSync(stageDir, { recursive: true });
      await runProcess('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`,
      ], { spawnImpl: this.spawnImpl, env: this.env });
      const files = walkFiles(stageDir);
      const cli = files.find((file) => /^whisper-cli\.exe$/i.test(path.basename(file)));
      if (!cli) throw new Error('Downloaded whisper.cpp archive did not contain whisper-cli.exe.');
      fs.mkdirSync(this.binDir, { recursive: true });
      const cliDir = path.dirname(cli);
      for (const entry of fs.readdirSync(cliDir)) {
        if (/\.(exe|dll)$/i.test(entry)) {
          fs.copyFileSync(path.join(cliDir, entry), path.join(this.binDir, entry));
        }
      }
    } finally {
      fs.rmSync(zipPath, { force: true });
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  /** The same on every system: one archive with a fixed checksum. */
  async installRuntimeSherpa() {
    const found = SHERPA_RUNTIMES[`${this.platform}-${this.arch}`];
    if (!found) throw new Error(`Parakeet is not available for this computer (${this.platform}-${this.arch}). Choose a Whisper model.`);
    const [name, checksum] = found;
    const stageDir = path.join(this.rootDir, 'sherpa-stage');
    const archive = path.join(this.rootDir, 'sherpa-runtime.tgz');
    fs.rmSync(stageDir, { recursive: true, force: true });
    try {
      await this.downloadFile(`https://registry.npmjs.org/sherpa-onnx-${name}/-/sherpa-onnx-${name}-${SHERPA_VERSION}.tgz`, archive, {
        label: 'the Parakeet runtime',
        checksum,
        onProgress: ({ percent, downloadedMb, totalMb }) => {
          this.emitProgress({ stage: 'runtime', percent, message: `Downloading Parakeet runtime (${totalMb ? `${downloadedMb} / ${totalMb} MB` : `${downloadedMb} MB`})…` });
        },
      });
      extractTarGz(fs.readFileSync(archive), stageDir, { stripPrefix: 'package/' });
      if (!fs.existsSync(path.join(stageDir, path.basename(this.sherpaAddon())))) throw new Error('The Parakeet runtime is incomplete.');
      await this.downloadFile(SHERPA_VAD.url, path.join(stageDir, SHERPA_VAD.name), { label: SHERPA_VAD.name, checksum: SHERPA_VAD.sha256 });
      for (const entry of fs.readdirSync(this.rootDir)) {
        if (entry.startsWith('sherpa-onnx-')) fs.rmSync(path.join(this.rootDir, entry), { recursive: true, force: true });
      }
      fs.renameSync(stageDir, this.sherpaDir());
    } finally {
      fs.rmSync(archive, { force: true });
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  async installRuntimeUnix(vadOnly = false) {
    const hasTool = (names) => Boolean(findInPath(names, { env: this.env, platform: this.platform }));
    const missing = [];
    if (!hasTool(['git'])) missing.push('git');
    if (!hasTool(['cmake'])) missing.push('cmake');
    if (!hasTool(['c++', 'g++', 'clang++'])) missing.push('a C++ compiler (build-essential)');
    if (missing.length) {
      throw new Error(`Missing build tools to compile whisper-cli: ${missing.join(', ')}. Install them (e.g. sudo apt install git cmake build-essential) or place whisper-cli on PATH, then try again.`);
    }

    const buildRoot = path.join(this.rootDir, 'build');
    const srcDir = path.join(buildRoot, 'src');
    const outDir = path.join(buildRoot, 'out');
    fs.rmSync(buildRoot, { recursive: true, force: true });
    fs.mkdirSync(buildRoot, { recursive: true });

    // Strip broken inherited GIT_CONFIG_COUNT if present so git clone always succeeds.
    const cleanEnv = { ...this.env };
    delete cleanEnv.GIT_CONFIG_COUNT;
    for (const key of Object.keys(cleanEnv)) {
      if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) delete cleanEnv[key];
    }

    try {
      this.emitProgress({ stage: 'runtime', percent: null, message: 'Cloning whisper.cpp source…' });
      await runProcess('git', ['clone', '--depth', '1', WHISPER_REPO_URL, srcDir], {
        env: cleanEnv,
        spawnImpl: this.spawnImpl,
      });
      this.emitProgress({ stage: 'runtime', percent: null, message: 'Configuring whisper.cpp build…' });
      await runProcess('cmake', [
        '-S', srcDir,
        '-B', outDir,
        '-DCMAKE_BUILD_TYPE=Release',
        '-DBUILD_SHARED_LIBS=OFF',
        '-DWHISPER_BUILD_TESTS=OFF',
        '-DWHISPER_BUILD_SERVER=OFF',
      ], { env: cleanEnv, spawnImpl: this.spawnImpl });
      const jobs = String(Math.max(1, Math.min(4, (os.cpus()?.length || 2))));
      const target = vadOnly ? 'whisper-vad-speech-segments' : 'whisper-cli';
      this.emitProgress({ stage: 'runtime', percent: null, message: `Building ${target} locally…` });
      await runProcess('cmake', ['--build', outDir, '--config', 'Release', '--target', target, '-j', jobs], {
        env: cleanEnv,
        spawnImpl: this.spawnImpl,
      });
      const built = walkFiles(outDir).find((file) => path.basename(file) === target);
      if (!built) throw new Error(`${target} finished building but the binary could not be located.`);
      fs.mkdirSync(this.binDir, { recursive: true });
      const dest = path.join(this.binDir, target);
      fs.copyFileSync(built, dest);
      fs.chmodSync(dest, 0o755);
    } finally {
      fs.rmSync(buildRoot, { recursive: true, force: true });
    }
  }

  async install(modelId = DEFAULT_LOCAL_MODEL, { vadOnly = false } = {}) {
    if (this.activeInstall) {
      if (!vadOnly && !this.installingVad) return this.activeInstall;
      await this.activeInstall;
      return this.install(modelId, { vadOnly });
    }
    this.installingVad = vadOnly;
    const model = modelById(modelId);
    this.busy = true;
    this.lastError = '';
    this.emitProgress({ stage: 'starting', percent: null, message: vadOnly ? 'Preparing local speech detection…' : `Preparing ${model.label}…` });

    const job = (async () => {
      try {
        if (vadOnly ? !this.findVadRuntime() : !this.findRuntime(model.id)) {
          if (!vadOnly && model.engine === 'sherpa') await this.installRuntimeSherpa();
          else if (this.platform === 'win32') await this.installRuntimeWindows();
          else await this.installRuntimeUnix(vadOnly);
        }
        if (vadOnly && !this.findVadRuntime()) throw new Error('Speech detection binary is unavailable. Put whisper-vad-speech-segments on PATH and retry.');
        const vadFile = path.join(this.modelsDir, VAD_MODEL);
        const parts = vadOnly
          ? [{ name: VAD_MODEL, url: VAD_MODEL_URL, file: vadFile, have: 0, complete: fs.existsSync(vadFile) }]
          : this.modelParts(model);
        const all = parts.reduce((sum, part) => sum + (part.bytes || 0), 0) / (1024 * 1024);
        let before = 0;
        for (const part of parts) {
          if (!part.complete) {
            await this.downloadFile(part.url, part.file, {
              label: part.name,
              checksum: part.sha256,
              onProgress: ({ percent, downloadedMb, totalMb }) => {
                const done = all ? Math.round(before + downloadedMb) : downloadedMb;
                const total = all ? Math.round(all) : totalMb;
                this.emitProgress({
                  stage: 'model',
                  percent: all ? Math.min(100, Math.round((done / total) * 100)) : percent,
                  message: `Downloading ${model.label} (${total ? `${done} / ${total} MB` : `${done} MB`})…`,
                });
              },
            });
          }
          before += (part.bytes || 0) / (1024 * 1024);
        }
        this.busy = false;
        this.progress = null;
        this.lastError = '';
        this.onChange?.();
        return { ok: true, model: model.id };
      } catch (error) {
        this.busy = false;
        this.progress = null;
        this.lastError = error?.message || String(error);
        this.onChange?.();
        return { ok: false, error: this.lastError };
      } finally {
        this.activeInstall = null;
      }
    })();

    this.activeInstall = job;
    return job;
  }

  removeModel(modelId) {
    const model = modelById(modelId);
    const file = this.modelPath(model.id);
    if (this.parakeet.key === file) this.stop(); // Windows does not delete a file that is open
    fs.rmSync(file, { recursive: true, force: true });
    this.lastError = '';
    this.onChange?.();
    return { ok: true, model: model.id };
  }

  async ensureWavInput(audioPath, ffmpeg = 'ffmpeg') {
    if (/\.wav$/i.test(audioPath)) return { file: audioPath, temp: false };
    const out = path.join(os.tmpdir(), `clanker-local-${process.pid}-${Date.now()}.wav`);
    await runProcess(ffmpeg, ['-y', '-loglevel', 'error', '-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out], {
      spawnImpl: this.spawnImpl,
      env: this.env,
      timeoutMs: 60000,
    });
    return { file: out, temp: true };
  }

  sherpaModel(model) {
    return { addon: this.sherpaAddon(), vad: path.join(this.sherpaDir(), SHERPA_VAD.name), modelDir: this.modelPath(model.id) };
  }

  /** Loads the model ahead of the first words. Does nothing for a model that is not there or cannot stay loaded. */
  warm(modelId) {
    const model = modelById(modelId);
    if (staysLoaded(model.id) && this.findRuntime(model.id) && this.isModelInstalled(model.id)) this.parakeet.warm(this.sherpaModel(model));
  }

  stop() {
    this.parakeet.stop();
  }

  /** `audioPath`: a file, or for a model that stays loaded also the bytes of a WAV. */
  async transcribe(audioPath, { modelId = DEFAULT_LOCAL_MODEL, vocabularyPrompt = '', language = '', ffmpeg = 'ffmpeg', signal }: Record<string, any> = {}) {
    const model = modelById(modelId);
    const runtime = this.findRuntime(model.id);
    if (!runtime) {
      throw new Error(`Local transcription runtime (${model.engine === 'sherpa' ? 'sherpa-onnx' : 'whisper-cli'}) is not installed. Open Chat Settings > Voice and click Install & download.`);
    }
    const modelFile = this.modelPath(model.id);
    if (!this.isModelInstalled(model.id)) {
      throw new Error(`Local model "${model.label}" is not downloaded yet. Open Chat Settings > Voice and click Download model.`);
    }

    if (model.engine === 'sherpa') {
      if (Buffer.isBuffer(audioPath)) return this.parakeet.transcribe(this.sherpaModel(model), audioPath, signal);
      const { file, temp } = await this.ensureWavInput(audioPath, ffmpeg);
      try {
        return await this.parakeet.transcribe(this.sherpaModel(model), await fs.promises.readFile(file), signal);
      } finally {
        if (temp) fs.rm(file, { force: true }, () => {});
      }
    }

    const input = await this.ensureWavInput(audioPath, ffmpeg);
    try {
      const lang = language || model.language || 'auto';
      const args = ['-m', modelFile, '-f', input.file, '-l', lang, '-nt', '-np'];
      if (vocabularyPrompt) args.push('--prompt', vocabularyPrompt);
      const { stdout } = await runProcess(runtime.path, args, {
        env: this.env,
        spawnImpl: this.spawnImpl,
        timeoutMs: TRANSCRIBE_TIMEOUT_MS, signal,
      });
      const rawClean = cleanWhisperTranscript(stdout);
      try {
        const { scrubWhisperText } = require('../../../packages/voice-router/lib/whisper-filter.cts') as {
          scrubWhisperText: (text: string, opts?: { vocabularyPrompt?: string }) => { text: string };
        };
        return scrubWhisperText(rawClean, { vocabularyPrompt }).text;
      } catch {
        return rawClean;
      }
    } finally {
      if (input.temp) fs.rm(input.file, { force: true }, () => {});
    }
  }

  /** Word/segment-timed local Whisper transcription (`-ojf`, no `-nt`) for video captions & transcript scrubbing. */
  async transcribeTimed(audioPath, { modelId = DEFAULT_LOCAL_MODEL, vocabularyPrompt = '', language = '', ffmpeg = 'ffmpeg', signal }: Record<string, any> = {}) {
    const runtime = this.findRuntime();
    if (!runtime) {
      throw new Error('Local transcription runtime (whisper-cli) is not installed. Open Chat Settings > Voice and click Install & download.');
    }
    const model = modelById(modelId);
    if (model.engine === 'sherpa') throw new Error('Word times need a local Whisper model.');
    const modelFile = this.modelPath(model.id);
    if (!this.isModelInstalled(model.id)) {
      throw new Error(`Local model "${model.label}" is not downloaded yet. Open Chat Settings > Voice and click Download model.`);
    }
    const input = await this.ensureWavInput(audioPath, ffmpeg);
    const outBase = path.join(os.tmpdir(), `clanker-stt-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
    const jsonFile = `${outBase}.json`;
    try {
      const lang = language || model.language || 'auto';
      const args = ['-m', modelFile, '-f', input.file, '-l', lang, '-ojf', '-of', outBase, '-np'];
      if (vocabularyPrompt) args.push('--prompt', vocabularyPrompt);
      await runProcess(runtime.path, args, {
        env: this.env,
        spawnImpl: this.spawnImpl,
        timeoutMs: TRANSCRIBE_TIMEOUT_MS,
        signal,
      });
      const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      const segments = [];
      const words = [];
      for (const item of Array.isArray(raw?.transcription) ? raw.transcription : []) {
        const segText = String(item?.text || '').trim();
        const segStart = Number(item?.offsets?.from) / 1000;
        const segEnd = Number(item?.offsets?.to) / 1000;
        if (segText) {
          segments.push({
            text: segText,
            start: Number.isFinite(segStart) ? Number(segStart.toFixed(3)) : 0,
            end: Number.isFinite(segEnd) ? Number(segEnd.toFixed(3)) : 0,
          });
        }
        if (Array.isArray(item?.tokens)) {
          for (const tok of item.tokens) {
            const w = String(tok?.text || '').trim();
            if (!w || /^\[.*\]$/.test(w)) continue;
            const s = Number(tok?.offsets?.from) / 1000;
            const e = Number(tok?.offsets?.to) / 1000;
            if (Number.isFinite(s) && Number.isFinite(e)) {
              words.push({ word: w, start: Number(s.toFixed(3)), end: Number(e.toFixed(3)) });
            }
          }
        }
      }
      return { text: segments.map((s) => s.text).join(' ').trim(), words, segments };
    } finally {
      if (input.temp) fs.rm(input.file, { force: true }, () => {});
      fs.rm(jsonFile, { force: true }, () => {});
    }
  }
}

module.exports = {
  DEFAULT_LOCAL_MODEL,
  HF_MODEL_BASE,
  LOCAL_STT_MODELS,
  LocalSttManager,
  cleanWhisperTranscript,
  modelById,
  modelDownloadUrl,
  modelFiles,
  pickWindowsReleaseAsset,
  resolveLocalSttDir,
  staysLoaded,
};
