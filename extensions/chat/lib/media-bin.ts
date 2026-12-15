'use strict';

// Project-scoped reference-only Media Bin: registers large local video/audio footage & folders by path
// without copying gigabytes into chat attachment storage or git worktrees. Also manages sidecar transcripts,
// shot lists, VFR-safe probe metadata, and workspace VIDEO_HARNESS.md conventions.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { probeDetailed } = require('./video-compat.ts');

const VIDEO_EXT_RE = /\.(?:mp4|m4v|mov|mkv|webm|avi|ogv|mts|m2ts|ts|mxf|prores)$/i;
const AUDIO_EXT_RE = /\.(?:wav|mp3|m4a|flac|aac|ogg|oga|opus|aiff|aif)$/i;
const TIMELINE_EXT_RE = /\.(?:otio|fcpxml|edl)$/i;
const MEDIA_EXT_RE = /\.(?:mp4|m4v|mov|mkv|webm|avi|ogv|mts|m2ts|ts|mxf|wav|mp3|m4a|flac|aac|ogg|oga|opus|otio|fcpxml|edl)$/i;

const MAX_DIR_SCAN = 200;

function mediaKindForPath(filePath) {
  const clean = String(filePath || '');
  if (VIDEO_EXT_RE.test(clean)) return 'video';
  if (AUDIO_EXT_RE.test(clean)) return 'audio';
  if (TIMELINE_EXT_RE.test(clean)) return 'timeline';
  return 'file';
}

function formatTimecode(seconds, { fps = 0, precise = true } = {}) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return precise ? '00:00.0' : '00:00';
  const totalSec = Math.floor(n);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const hh = h > 0 ? `${String(h).padStart(2, '0')}:` : '';
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  if (fps > 0 && !precise) {
    const frame = Math.min(Math.round(fps) - 1, Math.floor((n - totalSec) * fps));
    return `${hh}${mm}:${ss}:${String(frame).padStart(2, '0')}`;
  }
  if (!precise) return `${hh}${mm}:${ss}`;
  const tenths = Math.floor((n - totalSec) * 10 + 1e-6);
  return `${hh}${mm}:${ss}.${tenths}`;
}

function parseTimecode(raw, { fps = 30 } = {}) {
  const str = String(raw || '').trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?s?$/i.test(str)) {
    const val = Number(str.replace(/s$/i, ''));
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = str.split(':');
  if (parts.length === 2) {
    const [m, s] = parts.map(Number);
    if (Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0) return m * 60 + s;
  } else if (parts.length === 3) {
    const [h, m, s] = parts.map(Number);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return h * 3600 + m * 60 + s;
  } else if (parts.length === 4) {
    const [h, m, s, f] = parts.map(Number);
    const rate = fps > 0 ? fps : 30;
    if ([h, m, s, f].every(Number.isFinite)) return h * 3600 + m * 60 + s + f / rate;
  }
  return null;
}

function slugClipId(name, fullPath) {
  const stem = path.basename(String(name || fullPath || 'clip'), path.extname(String(name || fullPath || '')))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'clip';
  const hash = crypto.createHash('sha1').update(String(fullPath || name)).digest('hex').slice(0, 6);
  return `${stem}-${hash}`;
}

function projectKeyHash(projectKey) {
  return crypto.createHash('sha1').update(String(projectKey || 'default')).digest('hex').slice(0, 16);
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function scanMediaDir(dirPath, limit = MAX_DIR_SCAN) {
  const out = [];
  const walk = (dir, depth = 0) => {
    if (depth > 3 || out.length >= limit) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) break;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && MEDIA_EXT_RE.test(entry.name)) out.push(full);
    }
  };
  walk(dirPath, 0);
  return out;
}

function starterVideoHarnessDoc(projectName = 'Video Project') {
  return [
    `# VIDEO_HARNESS.md — ${projectName}`,
    '',
    'This file defines the editing, brand, and export contract for AI video harnesses (FFmpeg, Remotion, HyperFrames, OpenTimelineIO) running in Clanker Controller.',
    '',
    '## Output Specs',
    '- **Aspect ratio:** `16:9` (1920x1080) primary; `9:16` (1080x1920) for shorts',
    '- **Frame rate:** `30 fps` (rational time; convert VFR phone clips cleanly on render)',
    '- **Audio loudness target:** `-14 LUFS` integrated, `-1.0 dBTP` true peak',
    '- **Output folder:** `renders/` (gitignored; never overwrite raw source clips)',
    '',
    '## Visual & Caption Style',
    '- **Captions:** Word-level timed captions (`.srt` + burned-in optional), crisp sans-serif, high contrast, safe-area margins (`>= 8%` from edges)',
    '- **Pacing:** Cut silences > `0.6s`, keep B-roll cuts every `3–6s`, start with a narration-first outline',
    '',
    '## Handoff & Verification',
    '- **NLE handoff:** Export `.otio` (OpenTimelineIO) for DaVinci Resolve / Premiere Pro',
    '- **Pre-export gate:** Run `clanker-preview video validate <output.mp4>` and inspect a contact sheet (`clanker-preview video sheet <output.mp4>`) before final delivery',
    '',
  ].join('\n');
}

function readVideoHarnessDoc(workspaceDir, maxBytes = 8192) {
  if (!workspaceDir) return null;
  for (const name of ['VIDEO_HARNESS.md', 'video-harness.md']) {
    const file = path.join(workspaceDir, name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) continue;
      const text = fs.readFileSync(file, 'utf8').slice(0, maxBytes).trim();
      if (text) return { path: file, name, text };
    } catch { /* missing */ }
  }
  return null;
}

function compileClipSummary(clip) {
  if (!clip) return '';
  const parts = [`${clip.name} (${clip.id})`];
  if (clip.probe?.width && clip.probe?.height) parts.push(`${clip.probe.width}x${clip.probe.height}`);
  if (clip.probe?.fps) parts.push(`${clip.probe.fps}fps${clip.probe.vfr ? ' VFR' : ''}`);
  if (clip.probe?.duration) parts.push(formatTimecode(clip.probe.duration));
  const lines = [`- **${parts.join(' · ')}**`, `  - Source (read-only): \`${clip.path}\``];
  if (clip.proxyPath) lines.push(`  - Scrub proxy: \`${clip.proxyPath}\``);
  if (clip.transcriptPath) lines.push(`  - Word transcript: \`${clip.transcriptPath}\``);
  if (Array.isArray(clip.shots) && clip.shots.length) {
    lines.push(`  - Shots (${clip.shots.length}): ${clip.shots.slice(0, 6).map((s) => `${s.id} [${formatTimecode(s.start)}–${formatTimecode(s.end)}] ${s.label || ''}`.trim()).join('; ')}`);
  }
  return lines.join('\n');
}

class MediaBinStore {
  storageDir: any;
  probeImpl: any;
  constructor({ storageDir = path.join(process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker'), 'media-bins'), probeImpl = probeDetailed } = {}) {
    this.storageDir = storageDir;
    this.probeImpl = probeImpl;
  }

  manifestPath(projectKey) {
    return path.join(this.storageDir, `${projectKeyHash(projectKey)}.json`);
  }

  transcriptDir(projectKey) {
    return path.join(this.storageDir, `${projectKeyHash(projectKey)}-sidecars`);
  }

  load(projectKey) {
    const file = this.manifestPath(projectKey);
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const clips = Array.isArray(raw?.clips) ? raw.clips.filter((c) => c && typeof c.path === 'string') : [];
      return { version: 1, projectKey: String(projectKey || 'default'), clips };
    } catch {
      return { version: 1, projectKey: String(projectKey || 'default'), clips: [] };
    }
  }

  save(projectKey, data) {
    atomicWriteJson(this.manifestPath(projectKey), {
      version: 1,
      projectKey: String(projectKey || 'default'),
      updatedAt: new Date().toISOString(),
      clips: Array.isArray(data.clips) ? data.clips : [],
    });
  }

  list(projectKey) {
    return this.load(projectKey).clips;
  }

  get(projectKey, idOrName) {
    const q = String(idOrName || '').trim().toLowerCase();
    if (!q) return null;
    const clips = this.list(projectKey);
    return clips.find((c) => c.id.toLowerCase() === q)
      || clips.find((c) => c.name.toLowerCase() === q)
      || clips.find((c) => c.path.toLowerCase() === q)
      || clips.find((c) => c.name.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
      || null;
  }

  /** Registers files or directories by reference (zero raw bytes copied). */
  async add(projectKey, rawPaths, { probe = true } = {}) {
    const inputs = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
    const expanded = [];
    for (const raw of inputs) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const abs = path.resolve(raw.trim());
      let stat;
      try { stat = fs.statSync(abs); } catch { continue; }
      if (stat.isDirectory()) expanded.push(...scanMediaDir(abs));
      else if (stat.isFile()) expanded.push(abs);
    }
    const state = this.load(projectKey);
    const byPath = new Map<string, any>(state.clips.map((c) => [path.resolve(c.path), c]));
    const added = [];
    for (const file of expanded) {
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      const existing = byPath.get(file);
      if (existing && existing.size === stat.size && existing.mtimeMs === stat.mtimeMs) {
        added.push(existing);
        continue;
      }
      const kind = mediaKindForPath(file);
      let probeData = existing?.probe || null;
      if (probe && (kind === 'video' || kind === 'audio') && typeof this.probeImpl === 'function') {
        try { probeData = await this.probeImpl(file); } catch { /* ffprobe optional */ }
      }
      const entry = {
        id: existing?.id || slugClipId(path.basename(file), file),
        name: path.basename(file),
        path: file,
        kind,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        probe: probeData,
        proxyPath: existing?.proxyPath || '',
        transcriptPath: existing?.transcriptPath || '',
        shots: Array.isArray(existing?.shots) ? existing.shots : [],
        addedAt: existing?.addedAt || new Date().toISOString(),
      };
      byPath.set(file, entry);
      added.push(entry);
    }
    state.clips = [...byPath.values()];
    this.save(projectKey, state);
    return { added, clips: state.clips };
  }

  update(projectKey, idOrPath, patch) {
    const state = this.load(projectKey);
    const clip = state.clips.find((c) => c.id === idOrPath || c.path === idOrPath);
    if (!clip) return null;
    Object.assign(clip, patch);
    this.save(projectKey, state);
    return clip;
  }

  remove(projectKey, idOrPath) {
    const state = this.load(projectKey);
    const before = state.clips.length;
    state.clips = state.clips.filter((c) => c.id !== idOrPath && c.path !== idOrPath);
    if (state.clips.length !== before) this.save(projectKey, state);
    return state.clips;
  }

  saveTranscript(projectKey, idOrPath, transcript) {
    const state = this.load(projectKey);
    const clip = state.clips.find((c) => c.id === idOrPath || c.path === idOrPath);
    if (!clip) return null;
    const dir = this.transcriptDir(projectKey);
    fs.mkdirSync(dir, { recursive: true });
    const transcriptPath = path.join(dir, `${clip.id}.transcript.json`);
    atomicWriteJson(transcriptPath, {
      clipId: clip.id,
      clipPath: clip.path,
      updatedAt: new Date().toISOString(),
      text: String(transcript?.text || ''),
      words: Array.isArray(transcript?.words) ? transcript.words : [],
      segments: Array.isArray(transcript?.segments) ? transcript.segments : [],
    });
    clip.transcriptPath = transcriptPath;
    this.save(projectKey, state);
    return { clip, transcriptPath };
  }

  /** Returns the common parent directory of registered clips (or manifest directory) for read-only CLANKER_MEDIA_DIR. */
  mediaRootFor(projectKey) {
    const clips = this.list(projectKey);
    if (!clips.length) return '';
    const dirs: string[] = [...new Set<string>(clips.map((c) => path.dirname(c.path)))];
    if (dirs.length === 1) return dirs[0];
    let prefix = dirs[0].split(path.sep);
    for (const dir of dirs.slice(1)) {
      const parts = dir.split(path.sep);
      let i = 0;
      while (i < prefix.length && i < parts.length && prefix[i] === parts[i]) i += 1;
      prefix = prefix.slice(0, i);
    }
    return prefix.length > 1 ? prefix.join(path.sep) : path.dirname(clips[0].path);
  }
}

module.exports = {
  MediaBinStore,
  VIDEO_EXT_RE,
  AUDIO_EXT_RE,
  TIMELINE_EXT_RE,
  MEDIA_EXT_RE,
  mediaKindForPath,
  formatTimecode,
  parseTimecode,
  slugClipId,
  starterVideoHarnessDoc,
  readVideoHarnessDoc,
  compileClipSummary,
};
