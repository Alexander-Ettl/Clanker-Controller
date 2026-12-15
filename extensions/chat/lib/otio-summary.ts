'use strict';

// Dependency-free OpenTimelineIO (.otio) parser & summary builder for Clanker Controller's inline OTIO card
// and agent handoff validation (DaVinci Resolve / Premiere Pro / Remotion v4.0.544+).

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

function rationalSeconds(rt) {
  if (!rt || typeof rt !== 'object') return 0;
  const value = Number(rt.value);
  const rate = Number(rt.rate);
  if (!Number.isFinite(value) || !Number.isFinite(rate) || rate <= 0) return 0;
  return value / rate;
}

function resolveMediaUrl(rawUrl, baseDir) {
  const url = String(rawUrl || '').trim();
  if (!url) return { raw: '', localPath: '', exists: null };
  if (/^file:\/\//i.test(url)) {
    try {
      const localPath = fileURLToPath(url);
      return { raw: url, localPath, exists: fs.existsSync(localPath) };
    } catch {
      return { raw: url, localPath: '', exists: false };
    }
  }
  if (/^https?:\/\//i.test(url)) return { raw: url, localPath: '', exists: null };
  const localPath = path.isAbsolute(url) ? url : (baseDir ? path.resolve(baseDir, url) : url);
  return { raw: url, localPath, exists: fs.existsSync(localPath) };
}

function summarizeOtioText(text, { filePath = '' } = {}) {
  let doc;
  try { doc = JSON.parse(String(text || '')); } catch (err) {
    return { ok: false, error: `Invalid OTIO JSON: ${err.message}` };
  }
  if (!doc || typeof doc !== 'object' || !String(doc.OTIO_SCHEMA || '').startsWith('Timeline')) {
    return { ok: false, error: 'Not an OpenTimelineIO Timeline document.' };
  }
  const baseDir = filePath ? path.dirname(path.resolve(filePath)) : '';
  const rawTracks = Array.isArray(doc.tracks?.children) ? doc.tracks.children : [];
  const tracks = [];
  const clips = [];
  const missingMedia = [];
  const bakedEffects = [];
  let maxDuration = 0;
  let globalFps = Number(doc.global_start_time?.rate) || 0;

  for (const t of rawTracks) {
    if (!t || typeof t !== 'object') continue;
    const kind = String(t.kind || 'Video');
    const children = Array.isArray(t.children) ? t.children : [];
    let trackDur = 0;
    let trackClipCount = 0;
    for (const item of children) {
      if (!item || typeof item !== 'object') continue;
      const schema = String(item.OTIO_SCHEMA || '');
      const dur = rationalSeconds(item.source_range?.duration) || rationalSeconds(item.media_reference?.available_range?.duration);
      const rate = Number(item.source_range?.duration?.rate || item.source_range?.start_time?.rate || item.media_reference?.available_range?.duration?.rate || 0);
      if (!globalFps && rate > 0) globalFps = rate;
      if (schema.startsWith('Clip')) {
        trackClipCount += 1;
        const ref = item.media_reference || {};
        const refSchema = String(ref.OTIO_SCHEMA || '');
        const resolved = refSchema.startsWith('ExternalReference') ? resolveMediaUrl(ref.target_url, baseDir) : { raw: '', localPath: '', exists: refSchema.startsWith('MissingReference') ? false : null };
        if (resolved.exists === false) {
          missingMedia.push({ clip: item.name || 'Untitled clip', url: resolved.raw || '(missing reference)' });
        }
        const meta = item.metadata || {};
        if (meta.remotion?.prerendered || meta.baked || (Array.isArray(item.effects) && item.effects.length)) {
          bakedEffects.push({
            clip: item.name || 'Untitled clip',
            reason: meta.remotion?.prerendered ? 'Prerendered Remotion layer' : (item.effects?.map((e) => e.effect_name || e.name).filter(Boolean).join(', ') || 'Baked effect'),
          });
        }
        clips.push({
          name: String(item.name || path.basename(resolved.localPath || resolved.raw || 'Clip')),
          track: String(t.name || kind),
          kind,
          startSec: Number(trackDur.toFixed(3)),
          durationSec: Number(dur.toFixed(3)),
          sourceStartSec: Number(rationalSeconds(item.source_range?.start_time).toFixed(3)),
          fps: rate || globalFps || 0,
          mediaPath: resolved.localPath || resolved.raw,
          missing: resolved.exists === false,
        });
      }
      trackDur += dur;
    }
    if (trackDur > maxDuration) maxDuration = trackDur;
    tracks.push({
      name: String(t.name || `${kind} ${tracks.length + 1}`),
      kind,
      clipCount: trackClipCount,
      durationSec: Number(trackDur.toFixed(3)),
    });
  }

  return {
    ok: true,
    name: String(doc.name || (filePath ? path.basename(filePath, '.otio') : 'Timeline')),
    fps: globalFps ? Number(globalFps.toFixed(3)) : 0,
    durationSec: Number(maxDuration.toFixed(3)),
    trackCount: tracks.length,
    videoTracks: tracks.filter((t) => /video/i.test(t.kind)).length,
    audioTracks: tracks.filter((t) => /audio/i.test(t.kind)).length,
    clipCount: clips.length,
    tracks,
    clips: clips.slice(0, 60),
    missingMedia,
    bakedEffects,
  };
}

const MAX_OTIO_BYTES = 16 * 1024 * 1024;

function summarizeOtioFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { ok: false, error: 'OTIO path is not a regular file.' };
    if (stat.size > MAX_OTIO_BYTES) {
      return { ok: false, error: `OTIO file exceeds ${Math.round(MAX_OTIO_BYTES / 1048576)} MiB preview limit.` };
    }
    const text = fs.readFileSync(filePath, 'utf8');
    return summarizeOtioText(text, { filePath });
  } catch (err) {
    return { ok: false, error: `Could not read OTIO file: ${err.message}` };
  }
}

module.exports = { summarizeOtioText, summarizeOtioFile, rationalSeconds };
