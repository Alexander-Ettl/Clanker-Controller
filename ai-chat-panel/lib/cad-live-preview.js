'use strict';

// Detects when an AI turn is actively building or rendering a CAD / 3D model
// (Blender, SolidCraft MCP, build123d, CadQuery, OpenSCAD, FreeCAD, text-to-cad, or 3D file exports)
// and emits live progress / revision descriptors so Clanker Controller can render an interactive
// live 3D preview inline while the model is still being worked on.

const fs = require('node:fs');
const path = require('node:path');

// Interactive 3D / CAD formats supported directly by Clanker's built-in 3D viewer (plus .blend -> GLB).
const LIVE_CAD_MODEL_EXTS = new Set([
  '.glb', '.gltf', '.blend', '.3mf', '.step', '.stp', '.stl', '.obj', '.ply', '.iges', '.igs', '.dxf',
]);

// Priority order when a single tool step writes multiple 3D formats (prefer rich multi-part/material formats).
const FORMAT_PRIORITY = [
  '.glb', '.gltf', '.blend', '.3mf', '.step', '.stp', '.stl', '.obj', '.ply', '.iges', '.igs', '.dxf',
];

const LIVE_CAD_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

// Never hijack dedicated 2D AI image-generation tools (those already have their own live image-gen card).
const IMAGE_GEN_TOOL_RE = /^(?:generate_?image|image_?gen(?:erate|eration)?|create_?image|make_?image)$/i;
const IMAGE_GEN_MCP_RE = /^mcp__.*(?:image_?gen|generate_?image|nano_?banana|imagen|dalle)/i;
const IMAGE_GEN_CMD_RE = /(?:scripts[\\/])?image_gen\.py\b|\bgflow(?:-cli)?\b.*\b(?:gen|generate|create|run|batch)\b/i;

const CAD_MCP_RE = /^mcp__([^_]+(?:-[^_]+)*)__(.+)$/i;
const CAD_MCP_SERVERS_RE = /solidcraft|build123d|cad|blender|onshape|freecad|openscad|text[-_]?to[-_]?cad|3d/i;
const CAD_SHELL_CMD_RE = /\b(?:blender|openscad|freecadcmd|freecad|clanker-preview|cadquery|build123d)\b|\bblender_kit\.py\b|\bcad\s+(?:run|build|export|render|snapshot|viewer)\b|\breview-shots\.sh\b/i;
const CAD_MODEL_EXT_RE = /\.(?:glb|gltf|blend|3mf|step|stp|stl|obj|ply|iges|igs|dxf)\b/i;
const CAD_SCRIPT_EXT_RE = /\.(?:sc|scad|fcstd|py)$/i;
const CAD_SCRIPT_NAME_RE = /(?:cad|model|blender|mesh|enclosure|chassis|housing|bracket|part|assembly|build123d|cadquery|solidcraft|dial|knob|scene|render)/i;

const PATH_TOKEN_RE = /(?:file:\/\/)?((?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|[A-Za-z0-9_.-]+[\\/])[^\s"'`<>()[\],;]+\.(?:glb|gltf|blend|3mf|step|stp|stl|obj|ply|iges|igs|dxf|png|jpe?g|webp))\b/gi;
const BARE_FILE_RE = /(?:^|[\s"'`(=:])([A-Za-z0-9_.-]+\.(?:glb|gltf|blend|3mf|step|stp|stl|obj|ply|iges|igs|dxf|png|jpe?g|webp))\b/gi;
const CD_DIR_RE = /\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/;

function createCadLiveTracker() {
  return {
    hasSession: false,
    engine: '',
    revision: 0,
    activeTools: new Map(), // toolId -> { engine, stepLabel, isCadTool }
    seenFiles: new Map(), // resolvedPath -> { mtimeMs, size }
    lastModelPath: '',
    lastRenderPath: '',
  };
}

function isImageGenEvent(event) {
  if (!event) return false;
  if (event.imageGen === true) return true;
  const name = String(event.name || '').trim();
  if (IMAGE_GEN_TOOL_RE.test(name) || IMAGE_GEN_MCP_RE.test(name)) return true;
  const cmd = String(event.command || '');
  if (IMAGE_GEN_CMD_RE.test(cmd) && !/\bblender\b/i.test(cmd)) return true;
  return false;
}

function humanizeMcpStep(server, fn) {
  const srv = String(server || '').toLowerCase();
  const op = String(fn || '').toLowerCase();
  const brand = srv.includes('solidcraft') ? 'SolidCraft'
    : srv.includes('blender') ? 'Blender'
    : srv.includes('build123d') ? 'build123d'
    : srv.includes('onshape') ? 'Onshape'
    : 'CAD';
  if (op.includes('screenshot') || op.includes('render') || op.includes('snapshot')) return `${brand} render`;
  if (op.includes('export')) return `${brand} export`;
  if (op.includes('batch')) return `${brand} batch`;
  if (op.includes('measure') || op.includes('check') || op.includes('validate') || op.includes('audit')) return `${brand} check`;
  if (op.includes('execute') || op.includes('run') || op.includes('build')) return `${brand} build`;
  return `${brand} ${op.replace(/[_-]+/g, ' ').trim()}`.trim();
}

function classifyShellStep(command) {
  const cmd = String(command || '');
  if (/\bblender\b|\bblender_kit\.py\b/i.test(cmd)) {
    const isRender = /(?:--render|-f\b|\brender\b)/i.test(cmd) && !/\bsave_as_mainfile\b/i.test(cmd);
    return { engine: 'blender', stepLabel: isRender ? 'Rendering in Blender' : 'Running Blender' };
  }
  if (/\bclanker-preview\b|\breview-shots\.sh\b/i.test(cmd)) {
    return { engine: 'cad', stepLabel: 'Rendering CAD preview' };
  }
  if (/\bbuild123d\b/i.test(cmd)) return { engine: 'build123d', stepLabel: 'Building CAD model' };
  if (/\bcadquery\b/i.test(cmd)) return { engine: 'cad', stepLabel: 'Building CadQuery model' };
  if (/\bopenscad\b/i.test(cmd)) return { engine: 'cad', stepLabel: 'Building OpenSCAD model' };
  if (/\bfreecad/i.test(cmd)) return { engine: 'cad', stepLabel: 'Building FreeCAD model' };
  if (/\bcad\s+(?:run|build|export|render|snapshot|viewer)\b/i.test(cmd)) {
    return { engine: 'cad', stepLabel: 'Building CAD model' };
  }
  if (CAD_MODEL_EXT_RE.test(cmd) && /\b(?:python3?|node|uv|pipx|blender)\b/i.test(cmd)) {
    return { engine: 'cad', stepLabel: 'Generating 3D model' };
  }
  return null;
}

/**
 * Inspects a `tool_start` event and returns `{ active: true, engine, stepLabel, targetFile }`
 * when the tool is actively building, editing, or rendering a CAD / 3D model.
 */
function detectCadActivityStart(event, tracker = null) {
  if (!event || isImageGenEvent(event)) return null;
  const name = String(event.name || '').trim();
  const lowName = name.toLowerCase();
  const command = String(event.command || '');
  const file = String(event.file || '');
  const toolId = String(event.toolId || '');

  let match = null;

  // 1. CAD / 3D MCP tools (SolidCraft, build123d, Blender MCP, text-to-cad, Onshape, etc.)
  const mcp = CAD_MCP_RE.exec(name);
  if (mcp && CAD_MCP_SERVERS_RE.test(mcp[1])) {
    const srv = mcp[1].toLowerCase();
    const engine = srv.includes('solidcraft') ? 'solidcraft'
      : srv.includes('blender') ? 'blender'
      : srv.includes('build123d') ? 'build123d'
      : 'cad';
    match = { active: true, engine, stepLabel: humanizeMcpStep(mcp[1], mcp[2]), targetFile: file };
  } else if (/^(?:cad_run|cad_build|cad_export|cad_snapshot|cad_render|cad_open|cad_show)$/i.test(lowName)) {
    match = { active: true, engine: 'cad', stepLabel: 'Building CAD model', targetFile: file };
  }

  // 2. Shell / bash / command execution running Blender, CAD builders, or 3D export scripts
  if (!match && /^(?:bash|shell|run_command|execute_command|terminal|command|exec)$/i.test(lowName)) {
    const shell = classifyShellStep(command);
    if (shell) match = { active: true, ...shell, targetFile: '' };
  }

  // 3. Direct edits / writes to CAD / 3D files or scripts during an active CAD session
  if (!match && /^(?:edit|edit_file|write|write_file|create|create_file|patch|apply_patch|replace_file_content|multi_replace_file_content)$/i.test(lowName)) {
    const target = file || command;
    const base = path.basename(target);
    if (LIVE_CAD_MODEL_EXTS.has(path.extname(base).toLowerCase())) {
      match = { active: true, engine: path.extname(base).toLowerCase() === '.blend' ? 'blender' : 'cad', stepLabel: `Writing ${base}`, targetFile: target };
    } else if (/\.sc$|\.scad$/i.test(base)) {
      match = { active: true, engine: /\.sc$/i.test(base) ? 'solidcraft' : 'cad', stepLabel: `Editing ${base}`, targetFile: target };
    } else if (CAD_SCRIPT_EXT_RE.test(base) && (tracker?.hasSession || CAD_SCRIPT_NAME_RE.test(base))) {
      const eng = /blender/i.test(base) ? 'blender' : (tracker?.engine || 'cad');
      match = { active: true, engine: eng, stepLabel: `Updating ${base}`, targetFile: target };
    }
  }

  if (!match) return null;
  if (tracker) {
    tracker.hasSession = true;
    tracker.engine = match.engine || tracker.engine || 'cad';
    if (toolId) tracker.activeTools.set(toolId, { engine: match.engine, stepLabel: match.stepLabel, isCadTool: true });
  }
  return match;
}

function resolveCandidatePath(raw, baseDirs) {
  if (!raw || typeof raw !== 'string') return '';
  let clean = raw.trim().replace(/^file:\/\//i, '').replace(/[.,;:)\]]+$/, '');
  if (!clean || /^https?:\/\//i.test(clean)) return '';
  if (path.isAbsolute(clean)) {
    try {
      const st = fs.statSync(clean);
      if (st.isFile() && st.size > 0) return path.resolve(clean);
    } catch { return ''; }
    return '';
  }
  for (const dir of baseDirs) {
    if (!dir) continue;
    const full = path.resolve(dir, clean);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size > 0) return full;
    } catch { /* try next */ }
  }
  return '';
}

function extractCandidatePaths(text) {
  const out = [];
  const raw = String(text || '');
  if (!raw) return out;
  PATH_TOKEN_RE.lastIndex = 0;
  for (let m; (m = PATH_TOKEN_RE.exec(raw));) {
    const before = raw.slice(Math.max(0, m.index - 8), m.index);
    if (/https?:\/\/$/i.test(before)) continue;
    out.push(m[1]);
  }
  BARE_FILE_RE.lastIndex = 0;
  for (let m; (m = BARE_FILE_RE.exec(raw));) {
    out.push(m[1]);
  }
  return out;
}

function inferCommandBaseDirs(command, workspaceDir) {
  const dirs = [];
  const cd = CD_DIR_RE.exec(String(command || ''));
  const cdTarget = cd ? (cd[1] || cd[2] || cd[3] || '').trim() : '';
  if (cdTarget) {
    dirs.push(path.isAbsolute(cdTarget) ? cdTarget : (workspaceDir ? path.resolve(workspaceDir, cdTarget) : cdTarget));
  }
  if (workspaceDir) dirs.push(workspaceDir);
  return dirs;
}

function hasFileChanged(resolved, stat, tracker) {
  if (!tracker) return true;
  const prev = tracker.seenFiles.get(resolved);
  if (!prev) return true;
  return prev.mtimeMs !== stat.mtimeMs || prev.size !== stat.size;
}

/**
 * Inspects a `tool_end` event and returns a live preview update descriptor when a 3D/CAD model file
 * was created or updated on disk, or when a CAD/3D tool produced a rendered preview image / screenshot.
 */
function detectCadArtifact(event, tracker = null, workspaceDir = '') {
  if (!event || isImageGenEvent(event)) return null;
  const toolId = String(event.toolId || '');
  const started = toolId && tracker?.activeTools?.get(toolId);
  if (toolId && tracker?.activeTools) tracker.activeTools.delete(toolId);

  if (event.error) return null;

  const startFallback = started || detectCadActivityStart(event, null);
  const isCadTool = Boolean(startFallback);
  const engine = startFallback?.engine || tracker?.engine || 'cad';
  const stepLabel = startFallback?.stepLabel || 'Updated 3D model';

  const baseDirs = inferCommandBaseDirs(event.command, workspaceDir);
  const rawCandidates = [
    ...(event.file ? [String(event.file)] : []),
    ...extractCandidatePaths(event.output),
    ...extractCandidatePaths(event.command),
  ];

  // Deduplicate resolved existing files, separating 3D models from rendered preview images.
  const seenResolved = new Set();
  const models = [];
  const images = [];
  for (const raw of rawCandidates) {
    const resolved = resolveCandidatePath(raw, baseDirs);
    if (!resolved || seenResolved.has(resolved)) continue;
    seenResolved.add(resolved);
    const ext = path.extname(resolved).toLowerCase();
    let stat;
    try { stat = fs.statSync(resolved); } catch { continue; }
    if (!stat.isFile() || stat.size <= 0) continue;
    if (LIVE_CAD_MODEL_EXTS.has(ext)) {
      models.push({ resolved, ext, stat, changed: hasFileChanged(resolved, stat, tracker) });
    } else if (isCadTool && LIVE_CAD_IMAGE_EXTS.has(ext)) {
      images.push({ resolved, ext, stat, changed: hasFileChanged(resolved, stat, tracker) });
    }
  }

  // 1. Prefer a newly created or updated interactive 3D / CAD model file.
  const changedModels = models.filter((m) => m.changed);
  if (changedModels.length) {
    changedModels.sort((a, b) => {
      // Newer mtime wins first if clearly written later (>2s); otherwise prefer richer 3D format.
      if (Math.abs(b.stat.mtimeMs - a.stat.mtimeMs) > 2000) return b.stat.mtimeMs - a.stat.mtimeMs;
      return FORMAT_PRIORITY.indexOf(a.ext) - FORMAT_PRIORITY.indexOf(b.ext);
    });
    const best = changedModels[0];
    if (tracker) {
      tracker.hasSession = true;
      tracker.engine = best.ext === '.blend' ? 'blender' : engine;
      tracker.revision += 1;
      tracker.lastModelPath = best.resolved;
      for (const m of changedModels) tracker.seenFiles.set(m.resolved, { mtimeMs: m.stat.mtimeMs, size: m.stat.size });
    }
    return {
      kind: '3d',
      engine: best.ext === '.blend' ? 'blender' : engine,
      filePath: best.resolved,
      name: path.basename(best.resolved),
      ext: best.ext.slice(1),
      size: best.stat.size,
      mtimeMs: best.stat.mtimeMs,
      revision: tracker ? tracker.revision : 1,
      stepLabel,
      imageDataUri: '',
    };
  }

  // 2. Inline image returned directly by a CAD/3D MCP tool (e.g. SolidCraft `screenshot` or build123d `render_view`).
  if (isCadTool && Array.isArray(event.images) && event.images.length) {
    const img = event.images.find((entry) => entry?.data && typeof entry.data === 'string');
    if (img) {
      const mime = img.mediaType || 'image/png';
      const dataUri = img.data.startsWith('data:') ? img.data : `data:${mime};base64,${img.data}`;
      if (tracker) {
        tracker.hasSession = true;
        tracker.engine = engine;
        tracker.revision += 1;
      }
      return {
        kind: 'image',
        engine,
        filePath: '',
        name: `${stepLabel}.png`,
        ext: mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png',
        size: img.data.length,
        mtimeMs: Date.now(),
        revision: tracker ? tracker.revision : 1,
        stepLabel,
        imageDataUri: dataUri,
      };
    }
  }

  // 3. Rendered preview PNG/JPG/WebP written by a CAD/3D tool (Blender render, clanker-preview, review-shots).
  const changedImages = images.filter((m) => m.changed);
  if (isCadTool && changedImages.length) {
    changedImages.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    const best = changedImages[0];
    if (tracker) {
      tracker.hasSession = true;
      tracker.engine = engine;
      tracker.revision += 1;
      tracker.lastRenderPath = best.resolved;
      for (const img of changedImages) tracker.seenFiles.set(img.resolved, { mtimeMs: img.stat.mtimeMs, size: img.stat.size });
    }
    return {
      kind: 'image',
      engine,
      filePath: best.resolved,
      name: path.basename(best.resolved),
      ext: best.ext.slice(1),
      size: best.stat.size,
      mtimeMs: best.stat.mtimeMs,
      revision: tracker ? tracker.revision : 1,
      stepLabel,
      imageDataUri: '',
    };
  }

  return null;
}

module.exports = {
  LIVE_CAD_MODEL_EXTS,
  LIVE_CAD_IMAGE_EXTS,
  createCadLiveTracker,
  detectCadActivityStart,
  detectCadArtifact,
};
