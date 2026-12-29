'use strict';

// In-panel mic recording, mirroring tools/voice-router/daemon.ps1's ffmpeg
// invocation but in plain Node (the extension host is Node, not PowerShell).
// Reads the SAME daemon.config.json so there's one place to set micDevice.
//
// P16-L: that micDevice is one workstation's DirectShow name. On any other
// machine ffmpeg exits within ~50ms, and the old start() never noticed, so
// stop() waited forever on a 'close' that had already fired and the mic
// button stayed locked in "processing". Now the device is checked against
// what this machine actually has, a startup exit rejects start(), and stop()
// settles immediately for a process that is already gone.
//
// Platforms: Windows records through DirectShow, Linux through PulseAudio/PipeWire (`-f pulse`, devices from `pactl`,
// which PipeWire answers too), macOS through AVFoundation. Only the device list and the ffmpeg input arguments differ.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MediaPause } = require('./media-pause.cts');

// "Recording" is declared when capture delivers its first audio, which is when the device is really open and the start
// cue is honest. A device that opens but never delivers rejects after this long so the UI never fakes a live mic.
const STARTUP_TIMEOUT_MS = 2500;
// macOS capture (CoreAudio or AVFoundation) may trigger the first-run TCC Microphone permission dialog; real open failures still reject on exit.
const MAC_STARTUP_TIMEOUT_MS = 12000;
const MAC_FFMPEG_FALLBACKS = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/local/bin/ffmpeg'];
const MAC_MIC_PERMISSION_RE = /permission is denied|not authorized|authorization.*(?:denied|restricted)|operation not permitted|permission denied|\btcc\b/i;
const MAC_MIC_PERMISSION_MESSAGE = 'Microphone permission is denied on macOS. Allow Visual Studio Code under System Settings > Privacy & Security > Microphone, then try again.';
// DirectShow's default device buffer is ~500 ms and delays the first sample by that much; 50 ms lets it through at once.
const DSHOW_BUFFER_MS = 50;
// The PulseAudio/PipeWire equivalent: smaller fragments reduce first-sample latency and deliver 60 Hz meter updates.
const PULSE_FRAGMENT_BYTES = '1024';
// On Windows the media pause helper may trail the device opening slightly; Linux runs MPRIS pause concurrently without stalling capture.
const MEDIA_PAUSE_GRACE_MS = 80;
// A recording is written as consecutive WAV files of this length, so there is no length limit. 16 kHz mono 16-bit is
// 32 KB/s, so 5 minutes is ~9.6 MB: well under Groq's 25 MB upload cap, and a hard crash costs at most the
// segment being written (every finished segment is a complete file).
const SEGMENT_SECONDS = 300;

function loadVoiceRouterConfig() {
  const candidates = [
    process.env.VOICE_ROUTER_DIR ? path.join(process.env.VOICE_ROUTER_DIR, 'daemon.config.json') : null,
    path.join(__dirname, '..', 'daemon.config.json'),
    path.join(os.homedir(), 'Projects', 'Portfolio', '2026', 'tools', 'voice-router', 'daemon.config.json'),
  ].filter(Boolean);
  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        return JSON.parse(fs.readFileSync(configPath, 'utf8'));
      }
    } catch {}
  }
  return { micDevice: '', ffmpegPath: 'ffmpeg' };
}

/** `"Name" (audio)` lines from `ffmpeg -list_devices true -f dshow -i dummy`. */
function parseDshowAudioDevices(output) {
  const devices = [];
  for (const match of String(output).matchAll(/"([^"]+)"\s+\(audio\)/g)) devices.push(match[1]);
  return devices;
}

/** Capture sources from `pactl --format=json list sources`; the monitors of speakers are not microphones. */
function parsePulseSources(json) {
  let list;
  try { list = JSON.parse(String(json)); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((source) => source && source.name && !String(source.name).endsWith('.monitor') && !source.monitor_of_sink)
    .map((source) => ({ id: String(source.name), label: String(source.description || source.name) }));
}

function resolveFfmpegBinary(configured, platform = process.platform, existsSync = fs.existsSync) {
  const value = String(configured || '').trim();
  if (value && value !== 'ffmpeg') return value;
  if (platform === 'darwin') {
    for (const candidate of MAC_FFMPEG_FALLBACKS) {
      try { if (existsSync(candidate)) return candidate; } catch {}
    }
  }
  return 'ffmpeg';
}

function formatFfmpegMissingMessage(platform) {
  if (platform === 'darwin') {
    return 'ffmpeg is not installed (checked PATH, /opt/homebrew/bin/ffmpeg, /usr/local/bin/ffmpeg, /opt/local/bin/ffmpeg). Install it with "brew install ffmpeg" and try again.';
  }
  if (platform === 'win32') {
    return 'ffmpeg is not installed or not in PATH. Install it (e.g. "winget install Gyan.FFmpeg") and restart VS Code.';
  }
  return 'ffmpeg is not installed. Install it with your package manager (e.g. "sudo apt install ffmpeg") and try again.';
}

function isMacPermissionFailure(platform, text) {
  return platform === 'darwin' && MAC_MIC_PERMISSION_RE.test(String(text || ''));
}

function formatCaptureFailure({ platform, tool, device, error = null, stderr = '', code = null, timedOut = false, startupTimeoutMs = STARTUP_TIMEOUT_MS }) {
  const errText = String(error?.message || '');
  const trimmedStderr = String(stderr || '').trim();
  if (tool === 'ffmpeg' && (error?.code === 'ENOENT' || /\bENOENT\b/i.test(errText))) {
    return formatFfmpegMissingMessage(platform);
  }
  if (isMacPermissionFailure(platform, trimmedStderr) || isMacPermissionFailure(platform, errText)) {
    return MAC_MIC_PERMISSION_MESSAGE;
  }
  if (timedOut) {
    const hint = platform === 'darwin'
      ? '. Check macOS System Settings > Privacy & Security > Microphone for Visual Studio Code.'
      : '';
    return `Could not open microphone "${device}": no audio received within ${startupTimeoutMs}ms${hint}`;
  }
  const detail = errText || trimmedStderr.split(/\r?\n/).pop() || `${tool} exited with code ${code}`;
  return `Could not open microphone "${device}": ${detail}`;
}

/** Parses JSON from `clankerd audio-devices`: `{ defaultId, devices: [{ id, label }], permission }`. */
function parseNativeAudioDevices(json) {
  let parsed;
  try { parsed = JSON.parse(String(json || '')); } catch { return { defaultId: '', devices: [], permission: '' }; }
  if (!parsed || typeof parsed !== 'object') return { defaultId: '', devices: [], permission: '' };
  const devices = Array.isArray(parsed.devices)
    ? parsed.devices
      .filter((d) => d && typeof d.id === 'string' && d.id.trim())
      .map((d) => ({ id: String(d.id), label: String(d.label || d.id) }))
    : [];
  return {
    defaultId: typeof parsed.defaultId === 'string' ? parsed.defaultId : '',
    devices,
    permission: typeof parsed.permission === 'string' ? parsed.permission : '',
  };
}

/** `[1] Name` lines under "AVFoundation audio devices:" from `ffmpeg -f avfoundation -list_devices true -i ""`. */
function parseAvfoundationAudioDevices(output) {
  const devices = [];
  let audio = false;
  for (const line of String(output).split(/\r?\n/)) {
    if (/AVFoundation video devices/i.test(line)) audio = false;
    else if (/AVFoundation audio devices/i.test(line)) audio = true;
    else if (audio) { const match = line.match(/\[(\d+)\]\s+(.+?)\s*$/); if (match) devices.push({ id: match[1], label: match[2] }); }
  }
  return devices;
}

/** The name Windows gives its default input (Sound settings), or '' when it can't be read. */
function readWindowsDefaultMic() {
  if (process.platform !== 'win32') return Promise.resolve('');
  return new Promise((resolve) => {
    let output = '';
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'default-mic.ps1')], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch { resolve(''); return; }
    const timer = setTimeout(() => { child.kill(); resolve(''); }, 6000);
    child.stdout.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.once('error', () => { clearTimeout(timer); resolve(''); });
    child.once('close', () => { clearTimeout(timer); resolve(output.trim()); });
  });
}

/** P17-ZA: RMS and peak (0..1) of little-endian 16-bit mono PCM. */
function pcmLevels(buffer) {
  const samples = Math.floor(buffer.length / 2);
  if (!samples) return { rms: 0, peak: 0 };
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    const v = buffer.readInt16LE(i * 2) / 32768;
    sum += v * v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  return { rms: Math.sqrt(sum / samples), peak };
}

/**
 * Perceptually normalized speech level [0..1] with noise floor cutoff and power scaling.
 * Speech sits in 0.25..0.80; quiet room noise (< 0.0035) returns 0.
 */
function perceptualMicLevel({ rms = 0, peak = 0 } = {}) {
  const safeRms = Math.max(0, Math.min(1, Number(rms) || 0));
  const safePeak = Math.max(0, Math.min(1, Number(peak) || 0));
  const crest = Math.min(safePeak, safeRms * 4);
  const energy = safeRms * 0.78 + crest * 0.22;
  const noiseFloor = 0.0035;
  const speechCeiling = 0.095;
  if (energy <= noiseFloor) return 0;
  return Math.min(1, ((energy - noiseFloor) / (speechCeiling - noiseFloor)) ** 0.58);
}

/**
 * Adaptive per-recording microphone meter for little-endian 16-bit mono PCM (16 kHz).
 * Strips DC offset and low-frequency hum (< ~180 Hz), locks onto the microphone's true
 * ambient noise floor (so hot wireless/PipeWire mics rest at 0 in silence instead of
 * pegging at 1.0), and scales speech dynamically between the ambient gate and live peaks.
 */
function createMicMeter() {
  const MIN_FLOOR = 0.0035;
  const MIN_CEILING = 0.095;
  const HP_ALPHA = 0.93;
  const STEADY_WIN = 16; // ~250ms at 16ms intervals
  let hpPrevX = 0;
  let hpPrevY = 0;
  let skipWarmup = 2; // ignore initial device-open click/pop frames
  let floor = 0;
  let ceiling = MIN_CEILING;
  let displayFloor = null;
  const recent = [];
  return function push(buffer) {
    const samples = Math.floor(buffer.length / 2);
    if (!samples) return { rms: 0, peak: 0, level: 0, displayLevel: 0 };
    let rawSum = 0;
    let rawPeak = 0;
    let hpSum = 0;
    let hpPeak = 0;
    for (let i = 0; i < samples; i++) {
      const x = buffer.readInt16LE(i * 2) / 32768;
      rawSum += x * x;
      const ax = Math.abs(x);
      if (ax > rawPeak) rawPeak = ax;
      const y = HP_ALPHA * (hpPrevY + x - hpPrevX);
      hpPrevX = x;
      hpPrevY = y;
      hpSum += y * y;
      const ay = Math.abs(y);
      if (ay > hpPeak) hpPeak = ay;
    }
    const rms = Math.sqrt(rawSum / samples);
    const hpRms = Math.sqrt(hpSum / samples);
    const crest = Math.min(hpPeak, hpRms * 4);
    const energy = hpRms * 0.78 + crest * 0.22;
    if (energy > 1e-4) {
      if (skipWarmup > 0) {
        skipWarmup--;
        return { rms, peak: rawPeak, level: 0, displayLevel: 0 };
      }
      recent.push(energy);
      if (recent.length > STEADY_WIN) recent.shift();
      if (!floor) {
        floor = energy;
      } else if (energy < floor) {
        floor += (energy - floor) * 0.3;
      } else if (energy < floor * 1.6) {
        floor += (energy - floor) * 0.05;
      } else if (recent.length >= 8) {
        // Low-variance steady ambient tone (e.g. after device fade-in or fan spin-up) is not speech.
        const sorted = [...recent].sort((a, b) => a - b);
        const lo = sorted[Math.floor(sorted.length * 0.15)];
        const hi = sorted[Math.floor(sorted.length * 0.85)];
        const med = sorted[Math.floor(sorted.length * 0.5)];
        if (lo > 0 && hi / lo < 1.9 && med < Math.max(ceiling * 0.45, 0.25)) {
          floor += (med - floor) * 0.35;
        }
      }
    }
    const activeFloor = Math.max(MIN_FLOOR, floor);
    const gate = Math.max(MIN_FLOOR, activeFloor * 1.65);
    const baseCeiling = Math.max(MIN_CEILING, activeFloor * 4.5);
    if (energy > ceiling) ceiling += (energy - ceiling) * 0.28;
    else ceiling += (Math.max(baseCeiling, ceiling * 0.996) - ceiling) * 0.06;
    const span = Math.max(0.06, ceiling - gate);
    const level = energy <= gate ? 0 : Math.min(1, ((energy - gate) / span) ** 0.75);
    // Let quiet frames establish the display's floor. A sustained vowel should not become room noise.
    const dt = samples / 16; // milliseconds at 16 kHz
    displayFloor ??= Math.min(energy, 0.2);
    const tau = energy < displayFloor ? 80 : energy < displayFloor * 1.5 ? 2200 : 16000;
    displayFloor += (energy - displayFloor) * -Math.expm1(-dt / tau);
    const noise = Math.max(MIN_FLOOR, displayFloor);
    const aboveNoise = Math.max(0, energy - noise * 1.28);
    const displayLevel = aboveNoise / (aboveNoise + Math.max(0.045, noise * 1.7));
    return { rms, peak: rawPeak, level, displayLevel };
  };
}

const VOLUME_INTERVAL_MS = 16;
// Live mic-test loopback streams 40 ms frames of 16 kHz mono s16le PCM (~32 KB/s) to the webview's Web Audio player.
const MONITOR_SAMPLE_RATE = 16000;
const MONITOR_CHUNK_BYTES = 1280;
// With no device list (pactl missing) ffmpeg's own default input is still worth a try.
const SYSTEM_DEFAULT = 'default';

/** The finished-or-playable segments of a recording folder, in order. 44 bytes is a WAV header with no samples. */
function listSegments(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => /^seg-\d{3,}\.wav$/.test(name)).sort()
      .map((name) => path.join(dir, name)).filter((file) => fs.statSync(file).size > 44);
  } catch { return []; }
}

class AudioCaptureError extends Error {
  constructor(message, { device, devices = [], stderr = '' } = {}) {
    super(message);
    this.code = 'AUDIO_CAPTURE_FAILED';
    this.device = device;
    this.devices = devices;
    this.stderr = stderr;
  }
}

class VoiceCapture {
  constructor({ config, spawnImpl, onVolume, mediaControl, defaultMicImpl, nativeCaptureBin = null, existsSync = fs.existsSync, platform = process.platform, stopGraceMs = 5000, killGraceMs = 2000, startupTimeoutMs } = {}) {
    this.platform = platform;
    this.stopGraceMs = stopGraceMs; // 'q' gets this long before SIGTERM, which gets killGraceMs before SIGKILL
    this.killGraceMs = killGraceMs;
    this.customStartupTimeout = startupTimeoutMs !== undefined;
    this.startupTimeoutMs = startupTimeoutMs ?? STARTUP_TIMEOUT_MS;
    this.nativeCaptureBin = nativeCaptureBin;
    this.existsSync = existsSync;
    this.nativeMacDefaultId = '';
    this.ids = new Map(); // label shown to the user -> the id capture opens (Linux and macOS only)
    this.config = config || loadVoiceRouterConfig();
    this.spawn = spawnImpl || spawn;
    this.onVolume = onVolume || null; // ({ rms, peak }) about every 16ms while recording
    this.onPcm = null; // optional (pcmBuffer, levels) callback for live transcription streaming
    this.process = null;
    this.dir = null; // folder of the current recording
    this.ownsDir = false; // true when start() made a temp folder itself, so dispose() may delete it
    this.starting = null;
    this.monitorProcess = null;
    this.monitorStarting = null;
    this.monitorDevice = null;
    this.monitorStopping = false;
    this.monitorGen = 0;
    this.devices = null;
    this.device = null;
    this.resolving = null; // the device probe in flight, if any
    this.preferred = ''; // the microphone chosen in Settings > Voice; empty falls back to daemon.config.json, then the first device
    this.exit = null; // { code, stderr } once the current capture process has exited
    this.media = mediaControl || new MediaPause({ platform });
    this.customDefaultMic = Boolean(defaultMicImpl);
    this.readDefaultMic = defaultMicImpl || (
      platform === 'linux'
        ? () => this.readPulseDefault()
        : platform === 'darwin'
          ? () => this.readMacDefault()
          : spawnImpl ? async () => '' : readWindowsDefaultMic
    ); // pactl and clankerd go through the injected spawn; a faked ffmpeg means no real Windows to ask
  }

  resolveNativeCaptureBin() {
    if (!this.nativeCaptureBin) return null;
    try {
      const resolved = typeof this.nativeCaptureBin === 'function' ? this.nativeCaptureBin() : this.nativeCaptureBin;
      return typeof resolved === 'string' && resolved.trim() ? resolved.trim() : null;
    } catch {
      return null;
    }
  }

  usesNativeMacCapture() {
    return this.platform === 'darwin' && Boolean(this.resolveNativeCaptureBin());
  }

  effectiveStartupTimeoutMs() {
    if (this.customStartupTimeout) return this.startupTimeoutMs;
    return this.platform === 'darwin' ? MAC_STARTUP_TIMEOUT_MS : this.startupTimeoutMs;
  }

  isRecording() {
    return this.process !== null || this.starting !== null;
  }

  isMonitoring() {
    return this.monitorProcess !== null || this.monitorStarting !== null;
  }

  ffmpeg() { return resolveFfmpegBinary(this.config.ffmpegPath, this.platform, this.existsSync); }

  /** Runs a command and resolves with its stdout and stderr; never rejects (a missing tool is just empty output). */
  capture(command, args) {
    return new Promise((resolve) => {
      let out = '';
      let err = '';
      let child;
      try { child = this.spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch { resolve({ out, err }); return; }
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ out, err }); }, 6000);
      child.stdout?.on('data', (chunk) => { out += chunk.toString('utf8'); });
      child.stderr?.on('data', (chunk) => { err += chunk.toString('utf8'); });
      child.once('error', () => { clearTimeout(timer); resolve({ out, err }); });
      child.once('close', () => { clearTimeout(timer); resolve({ out, err }); });
    });
  }

  /** Display names of the capture devices. On Linux and macOS this also remembers the id capture opens for each. */
  async listAudioDevices() {
    if (this.platform === 'win32') return parseDshowAudioDevices((await this.capture(this.ffmpeg(), ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'])).err);
    let found;
    this.nativeMacDefaultId = '';
    if (this.usesNativeMacCapture()) {
      const report = parseNativeAudioDevices((await this.capture(this.resolveNativeCaptureBin(), ['audio-devices'])).out);
      found = report.devices;
      this.nativeMacDefaultId = report.defaultId;
    } else if (this.platform === 'darwin') {
      found = parseAvfoundationAudioDevices((await this.capture(this.ffmpeg(), ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''])).err);
    } else {
      found = parsePulseSources((await this.capture('pactl', ['--format=json', 'list', 'sources'])).out);
    }
    this.ids = new Map();
    for (const { id, label } of found) this.ids.set(this.ids.has(label) ? `${label} (${id})` : label, id); // two identical names stay apart
    return [...this.ids.keys()];
  }

  /** Raw PulseAudio/PipeWire default source id, or '' when pactl cannot be read. */
  async readPulseDefaultRaw() {
    return (await this.capture('pactl', ['get-default-source'])).out.trim();
  }

  /** The label of the PulseAudio/PipeWire default input, or '' when it can't be read. */
  async readPulseDefault() {
    const name = await this.readPulseDefaultRaw();
    return name ? [...this.ids].find(([, id]) => id === name)?.[0] || '' : '';
  }

  /** The label of the macOS CoreAudio default input via `clankerd audio-devices`, or '' when unavailable. */
  async readMacDefault() {
    if (!this.usesNativeMacCapture()) return '';
    const report = parseNativeAudioDevices((await this.capture(this.resolveNativeCaptureBin(), ['audio-devices'])).out);
    this.nativeMacDefaultId = report.defaultId;
    return report.defaultId ? [...this.ids].find(([, id]) => id === report.defaultId)?.[0] || '' : '';
  }

  /** Choose the microphone for the next recording (empty: automatic). */
  setPreferred(name) {
    this.preferred = String(name || '');
    this.device = null;
  }

  /** The chosen mic if this machine has it. Automatic: the system default input, else the configured one, else the first capture device (cached). */
  async resolveDevice(refresh = false) {
    // Linux (pactl) and native macOS (CoreAudio) probes are cheap, so Automatic notices headsets plugged in since the last recording.
    // Windows lists devices through an ffmpeg launch, so it keeps the cached answer.
    const followsSystem = (this.platform === 'linux' || this.usesNativeMacCapture()) && !this.preferred;
    if (this.device && !refresh && !followsSystem) return this.device;
    if (this.device && !refresh && this.devices?.length) {
      // Only the default's name is asked (~5-10 ms); the full device list is refreshed only if the default is newly plugged in.
      const current = await Promise.resolve(this.readDefaultMic()).catch(() => '');
      if (current && this.devices.includes(current)) { this.device = current; return current; }
    }
    this.resolving ||= this.probe().finally(() => { this.resolving = null; }); // a warm-up and a start share one probe
    const { devices, automatic } = await this.resolving;
    this.devices = devices;
    this.device = this.preferred && devices.includes(this.preferred) ? this.preferred : automatic;
    return this.device;
  }

  /** The capture devices, and which one Automatic means: the system default, else daemon.config.json's, else the first. */
  async probe() {
    let devices;
    let defaultName;
    if (this.platform === 'linux' && !this.customDefaultMic) {
      let rawDefault;
      [devices, rawDefault] = await Promise.all([this.listAudioDevices(), this.readPulseDefaultRaw().catch(() => '')]);
      defaultName = rawDefault ? [...this.ids].find(([, id]) => id === rawDefault)?.[0] || '' : '';
    } else if (this.usesNativeMacCapture() && !this.customDefaultMic) {
      devices = await this.listAudioDevices();
      defaultName = this.nativeMacDefaultId ? [...this.ids].find(([, id]) => id === this.nativeMacDefaultId)?.[0] || '' : '';
    } else {
      devices = await this.listAudioDevices();
      defaultName = await Promise.resolve(this.readDefaultMic()).catch(() => '');
    }
    const name = String(defaultName || '').trim(); // DirectShow cuts long names, so one starting the other counts
    const system = devices.find((device) => device === name) || (name && devices.find((device) => name.startsWith(device) || device.startsWith(name)));
    if (this.platform !== 'win32') return { devices, automatic: system || devices[0] || SYSTEM_DEFAULT }; // daemon.config.json's micDevice is a Windows name
    return { devices, automatic: system || (devices.includes(this.config.micDevice) ? this.config.micDevice : devices[0] || this.config.micDevice || null) };
  }

  /** Looks the microphone up ahead of the first click, so starting does not pay for the device probe. */
  warm() {
    return this.resolveDevice().catch(() => null);
  }

  /** ffmpeg's input half of the command line for `device` (a name from listAudioDevices). */
  inputArgs(device) {
    if (this.platform === 'win32') return ['-f', 'dshow', '-audio_buffer_size', String(DSHOW_BUFFER_MS), '-i', `audio=${device}`];
    const id = this.ids.get(device);
    if (this.platform === 'darwin') return ['-f', 'avfoundation', '-i', `:${id ?? 'default'}`];
    return ['-fragment_size', PULSE_FRAGMENT_BYTES, '-f', 'pulse', '-i', id || SYSTEM_DEFAULT];
  }

  /** Resolves once ffmpeg is really recording; rejects with AudioCaptureError if it can't. */
  start({ pauseMedia = false, dir = null } = {}) {
    if (this.isRecording()) return this.starting || Promise.resolve(this.device);
    this.starting = (async () => {
      if (this.isMonitoring()) await this.stopMonitor();
      // Booting the pause helper takes as long as opening the device, so the two run side by side.
      const paused = pauseMedia ? this.media.pause() : null;
      const device = await this.doStart(dir);
      if (paused && this.platform !== 'linux') await Promise.race([paused, new Promise(resolve => setTimeout(resolve, MEDIA_PAUSE_GRACE_MS))]);
      return device;
    })().catch(error => { this.media.resume(); throw error; }).finally(() => { this.starting = null; });
    return this.starting;
  }

  /** Builds the capture binary and CLI arguments for recording or live monitoring. */
  captureCommand(device, { monitor = false } = {}) {
    if (this.usesNativeMacCapture()) {
      const bin = this.resolveNativeCaptureBin();
      const id = device && device !== SYSTEM_DEFAULT ? this.ids.get(device) : null;
      const args = monitor
        ? ['audio-capture', '--monitor', ...(id ? ['--device', id] : [])]
        : ['audio-capture', '--dir', this.dir, '--segment-seconds', String(SEGMENT_SECONDS), ...(id ? ['--device', id] : [])];
      return { cmd: bin, args, tool: 'clankerd' };
    }
    const args = monitor
      ? ['-loglevel', 'error', ...this.inputArgs(device), '-f', 's16le', '-ar', String(MONITOR_SAMPLE_RATE), '-ac', '1', '-flush_packets', '1', 'pipe:1']
      // P17-ZA: a second output taps raw PCM to stdout for the composer's level meter.
      : ['-y', '-loglevel', 'error', ...this.inputArgs(device), '-ar', '16000', '-ac', '1', '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS), '-segment_format', 'wav', path.join(this.dir, 'seg-%03d.wav'), '-f', 's16le', '-ar', '16000', '-ac', '1', '-flush_packets', '1', 'pipe:1'];
    return { cmd: this.ffmpeg(), args, tool: 'ffmpeg' };
  }

  async spawnCapture(device) {
    this.exit = null;
    let stderr = '';
    const { cmd, args, tool } = this.captureCommand(device, { monitor: false });
    const startupTimeoutMs = this.effectiveStartupTimeoutMs();
    const proc = this.spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.process = proc;
    proc.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-2000); });
    // Always drained (a full pipe would stall ffmpeg); levels go out at up to 60 Hz.
    let pending = Buffer.alloc(0);
    let pcmCarry = Buffer.alloc(0);
    let lastEmit = 0;
    let onFirstAudio = null;
    const meter = createMicMeter();
    proc.stdout?.on('data', (chunk) => {
      if (chunk && chunk.length > 0) onFirstAudio?.();
      if (!this.onVolume && !this.onPcm) return;
      if (this.onPcm) {
        const combined = pcmCarry.length ? Buffer.concat([pcmCarry, chunk]) : chunk;
        const evenLen = combined.length - (combined.length % 2);
        if (evenLen > 0) {
          const frame = combined.subarray(0, evenLen);
          const levels = meter(frame);
          this.onPcm(frame, levels);
          if (this.onVolume) {
            const now = Date.now();
            if (now - lastEmit >= VOLUME_INTERVAL_MS) {
              lastEmit = now;
              this.onVolume(levels);
            }
          }
        }
        pcmCarry = combined.subarray(evenLen);
        return;
      }
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const now = Date.now();
      if (now - lastEmit < VOLUME_INTERVAL_MS) return;
      lastEmit = now;
      const even = pending.length - (pending.length % 2);
      this.onVolume(meter(pending.subarray(0, even)));
      pending = pending.subarray(even);
    });
    proc.stdin?.on('error', () => {});

    const failure = (opts) => new AudioCaptureError(
      formatCaptureFailure({ platform: this.platform, tool, device, stderr, startupTimeoutMs, ...opts }),
      { device, devices: this.devices || [], stderr: stderr.trim() },
    );
    const killHung = () => {
      try { if (proc.exitCode === null && proc.signalCode === null) proc.kill(); } catch {}
      const hard = setTimeout(() => {
        try { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); } catch {}
      }, Math.min(500, this.killGraceMs));
      hard.unref?.();
    };
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        onFirstAudio = null;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        killHung();
        done(reject, failure({ timedOut: true }));
      }, startupTimeoutMs);
      onFirstAudio = () => done(resolve);
      proc.once('error', (error) => {
        if (this.process === proc) this.media.resume();
        done(reject, failure({ error }));
      });
      proc.once('exit', (code) => {
        if (this.process === proc) {
          this.media.resume();
          this.exit = { code, stderr: stderr.trim() };
        }
        done(reject, failure({ code }));
      });
    }).catch((error) => {
      if (this.process === proc) this.process = null;
      throw error;
    });
  }

  async doStart(dir) {
    const device = await this.resolveDevice();
    if (!device) {
      throw new AudioCaptureError('No microphone found on this workstation.', { devices: this.devices || [] });
    }
    this.ownsDir = !dir;
    this.dir = dir || path.join(os.tmpdir(), 'ai-chat-panel', `rec-${Date.now()}`);
    fs.mkdirSync(this.dir, { recursive: true });

    try {
      await this.spawnCapture(device);
      return device;
    } catch (error) {
      // On Linux or native macOS a cached or freshly disconnected mic can fail or stall; fall back once to `default`
      // unless macOS explicitly denied Microphone permission.
      const canFallbackDefault = (this.platform === 'linux' || this.usesNativeMacCapture())
        && device !== SYSTEM_DEFAULT
        && !isMacPermissionFailure(this.platform, error?.message)
        && !isMacPermissionFailure(this.platform, error?.stderr);
      if (canFallbackDefault) {
        try {
          await this.spawnCapture(SYSTEM_DEFAULT);
          this.device = SYSTEM_DEFAULT;
          return SYSTEM_DEFAULT;
        } catch { /* report the original failure */ }
      }
      this.device = null; // re-probe next time: the device may have been unplugged
      throw error;
    }
  }

  /** Stops ffmpeg gracefully (writes 'q' to its stdin) and resolves with the segment files, in order. */
  stop() {
    return new Promise((resolve, reject) => {
      const proc = this.process;
      const dir = this.dir;
      if (!proc) {
        reject(new Error('Not currently recording.'));
        return;
      }
      this.process = null;
      // FFmpeg can still capture audio while handling 'q'. Keep playback paused until it closes.
      const restoreMedia = () => {
        if (!this.process && !this.starting) this.media.resume();
      };

      const settle = () => {
        restoreMedia();
        const files = listSegments(dir);
        if (files.length) resolve(files);
        else reject(new AudioCaptureError(`Recording from "${this.device}" produced no audio.`, { device: this.device, devices: this.devices || [], stderr: this.exit?.stderr || '' }));
      };

      // Already dead (crashed mid-recording): its 'close' has fired and will not fire again.
      if (proc.exitCode !== null || proc.signalCode !== null || this.exit) { settle(); return; }

      // A capture stuck waiting for samples (a dead sound-card driver) ignores 'q' and SIGTERM, so escalate to SIGKILL.
      const killTimer = setTimeout(() => {
        if (proc.exitCode !== null) return;
        proc.kill();
        hardKill = setTimeout(() => { if (proc.exitCode === null) proc.kill('SIGKILL'); }, this.killGraceMs);
      }, this.stopGraceMs);
      let hardKill = null;
      proc.once('close', () => { clearTimeout(killTimer); clearTimeout(hardKill); settle(); });
      proc.once('error', (error) => { clearTimeout(killTimer); clearTimeout(hardKill); restoreMedia(); reject(error); });
      try {
        proc.stdin.write('q');
        proc.stdin.end();
      } catch {
        proc.kill();
      }
    });
  }

  /** Spawns capture in live PCM-only mode (no disk writes) for Settings > Voice mic loopback testing. */
  async spawnMonitor(device, { onChunk, onError } = {}) {
    let stderr = '';
    const { cmd, args, tool } = this.captureCommand(device, { monitor: true });
    const startupTimeoutMs = this.effectiveStartupTimeoutMs();
    const proc = this.spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.monitorProcess = proc;
    this.monitorStopping = false;
    proc.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-2000); });
    let pending = Buffer.alloc(0);
    let onFirstAudio = null;
    let started = false;
    const meter = createMicMeter();
    proc.stdout?.on('data', (chunk) => {
      if (!chunk || !chunk.length) return;
      onFirstAudio?.();
      if (this.monitorProcess !== proc || this.monitorStopping || !onChunk) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= MONITOR_CHUNK_BYTES) {
        const frame = pending.subarray(0, MONITOR_CHUNK_BYTES);
        pending = pending.subarray(MONITOR_CHUNK_BYTES);
        const levels = meter(frame);
        onChunk({ pcm: frame, level: levels.displayLevel, rms: levels.rms, peak: levels.peak, sampleRate: MONITOR_SAMPLE_RATE });
      }
    });
    proc.stdin?.on('error', () => {});

    const failure = (opts) => new AudioCaptureError(
      formatCaptureFailure({ platform: this.platform, tool, device, stderr, startupTimeoutMs, ...opts }),
      { device, devices: this.devices || [], stderr: stderr.trim() },
    );
    const killHung = () => {
      try { if (proc.exitCode === null && proc.signalCode === null) proc.kill(); } catch {}
      const hard = setTimeout(() => {
        try { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); } catch {}
      }, Math.min(500, this.killGraceMs));
      hard.unref?.();
    };
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        onFirstAudio = null;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        killHung();
        done(reject, failure({ timedOut: true }));
      }, startupTimeoutMs);
      onFirstAudio = () => { started = true; done(resolve); };
      proc.once('error', (error) => {
        if (this.monitorProcess === proc) {
          this.monitorProcess = null;
          this.monitorDevice = null;
          if (started && !this.monitorStopping) onError?.(failure({ error }));
        }
        done(reject, failure({ error }));
      });
      proc.once('exit', (code) => {
        const wasCurrent = this.monitorProcess === proc;
        if (wasCurrent) {
          this.monitorProcess = null;
          this.monitorDevice = null;
        }
        if (started && wasCurrent && !this.monitorStopping && code !== 0) onError?.(failure({ code }));
        done(reject, failure({ code }));
      });
    }).catch((error) => {
      if (this.monitorProcess === proc) { this.monitorProcess = null; this.monitorDevice = null; }
      throw error;
    });
  }

  /** Starts a live PCM monitor stream (no files written) on the chosen or resolved microphone. */
  async startMonitor({ device, onChunk, onError } = {}) {
    if (this.isRecording()) {
      throw new AudioCaptureError('Stop dictation before testing the microphone.', { device: this.device || '', devices: this.devices || [] });
    }
    if (this.isMonitoring()) await this.stopMonitor();
    const gen = ++this.monitorGen;
    const run = (async () => {
      let target;
      if (typeof device === 'string') {
        const { devices, automatic } = await this.probe();
        this.devices = devices;
        target = device && devices.includes(device) ? device : automatic;
      } else {
        target = await this.resolveDevice(true);
      }
      if (gen !== this.monitorGen) return null;
      if (!target) {
        throw new AudioCaptureError('No microphone found on this workstation.', { devices: this.devices || [] });
      }
      try {
        await this.spawnMonitor(target, { onChunk, onError });
        if (gen !== this.monitorGen) { await this.stopMonitor(); return null; }
        this.monitorDevice = target;
        return target;
      } catch (error) {
        if (gen !== this.monitorGen) return null;
        const canFallbackDefault = (this.platform === 'linux' || this.usesNativeMacCapture())
          && target !== SYSTEM_DEFAULT
          && !isMacPermissionFailure(this.platform, error?.message)
          && !isMacPermissionFailure(this.platform, error?.stderr);
        if (canFallbackDefault) {
          try {
            await this.spawnMonitor(SYSTEM_DEFAULT, { onChunk, onError });
            if (gen !== this.monitorGen) { await this.stopMonitor(); return null; }
            this.monitorDevice = SYSTEM_DEFAULT;
            return SYSTEM_DEFAULT;
          } catch { /* report the original failure */ }
        }
        throw error;
      }
    })();
    this.monitorStarting = run;
    try { return await run; }
    finally { if (this.monitorStarting === run) this.monitorStarting = null; }
  }

  /** Stops any active live mic monitor immediately; safe to call when idle. */
  async stopMonitor() {
    this.monitorGen++;
    this.monitorStopping = true;
    const starting = this.monitorStarting;
    if (starting) {
      if (this.monitorProcess) {
        try { this.monitorProcess.kill(); } catch {}
      }
      await starting.catch(() => {});
    }
    const proc = this.monitorProcess;
    this.monitorProcess = null;
    this.monitorDevice = null;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(hardTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        if (proc.exitCode === null) try { proc.kill(); } catch {}
      }, Math.min(600, this.stopGraceMs));
      const hardTimer = setTimeout(() => {
        if (proc.exitCode === null) try { proc.kill('SIGKILL'); } catch {}
        finish();
      }, Math.min(1100, this.stopGraceMs + this.killGraceMs));
      proc.once('close', finish);
      proc.once('error', finish);
      try {
        proc.stdin.write('q');
        proc.stdin.end();
      } catch {
        try { proc.kill(); } catch {}
      }
    });
  }

  async dispose() {
    await this.stopMonitor().catch(() => {});
    try {
      await this.starting;
      if (this.process) {
        const dir = this.dir;
        await this.stop().catch(() => {});
        if (this.ownsDir) fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); // a folder the caller gave us keeps its audio
      }
    } catch { /* failed startup has already restored playback */ }
    finally { this.media.resume(); }
  }
}

module.exports = { VoiceCapture, AudioCaptureError, SEGMENT_SECONDS, MONITOR_SAMPLE_RATE, MONITOR_CHUNK_BYTES, listSegments, parseDshowAudioDevices, parsePulseSources, parseAvfoundationAudioDevices, parseNativeAudioDevices, resolveFfmpegBinary, formatCaptureFailure, pcmLevels, perceptualMicLevel, createMicMeter };
