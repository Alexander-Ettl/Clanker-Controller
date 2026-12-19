'use strict';


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface ActiveCadTool {
  engine: string;
  stepLabel: string;
  isCadTool: boolean;
  startedAt: number;
  targetFile: string;
}

interface SeenFileRecord {
  mtimeMs: number;
  size: number;
}

interface CadLiveTracker {
  hasSession: boolean;
  engine: string;
  revision: number;
  sessionStartedAt: number;
  activeTools: Map<string, ActiveCadTool>;
  seenFiles: Map<string, SeenFileRecord>;
  lastModelPath: string;
  lastRenderPath: string;
}

interface ToolInlineImage {
  data?: string;
  mediaType?: string;
}

interface CadToolEvent {
  imageGen?: boolean;
  name?: string;
  command?: string;
  file?: string;
  toolId?: string;
  output?: string;
  error?: unknown;
  images?: ToolInlineImage[];
  [key: string]: unknown;
}

interface CadStepMatch {
  engine: string;
  stepLabel: string;
  imageOutputs?: string[];
}

interface CadActivityStart {
  active: true;
  engine: string;
  stepLabel: string;
  targetFile: string;
}

interface ScanRecentOptions {
  wantedNames?: Set<string> | null;
  sinceMs?: number;
  includeImages?: boolean;
}

interface ScannedCadFile {
  resolved: string;
  ext: string;
  stat: import('node:fs').Stats;
  isModel: boolean;
}

interface ResolvedCadCandidate {
  resolved: string;
  ext: string;
  stat: import('node:fs').Stats;
  changed: boolean;
}

interface CadArtifactDescriptor {
  kind: '3d' | 'image';
  engine: string;
  filePath: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs: number;
  revision: number;
  stepLabel: string;
  imageDataUri: string;
  staticImage?: true;
}

const LIVE_CAD_MODEL_EXTS = new Set<string>([
  '.glb', '.gltf', '.blend', '.3mf', '.step', '.stp', '.stl', '.obj', '.ply', '.iges', '.igs', '.dxf',
]);

const FORMAT_PRIORITY: readonly string[] = [
  '.glb', '.gltf', '.blend', '.3mf', '.step', '.stp', '.stl', '.obj', '.ply', '.iges', '.igs', '.dxf',
];

const LIVE_CAD_IMAGE_EXTS = new Set<string>(['.png', '.jpg', '.jpeg', '.webp']);

// Never hijack dedicated 2D AI image-generation tools (those already have their own live image-gen card).
const IMAGE_GEN_TOOL_RE = /^(?:generate_?image|image_?gen(?:erate|eration)?|create_?image|make_?image)$/i;
const IMAGE_GEN_MCP_RE = /^mcp__.*(?:image_?gen|generate_?image|nano_?banana|imagen|dalle)/i;
const IMAGE_GEN_CMD_RE = /(?:scripts[\\/])?image_gen\.py\b|\bgflow(?:-cli)?\b.*\b(?:gen|generate|create|run|batch)\b/i;

const CAD_MCP_RE = /^mcp__([^_]+(?:-[^_]+)*)__(.+)$/i;
const CAD_MCP_SERVERS_RE = /solidcraft|build123d|cad|blender|onshape|freecad|openscad|text[-_]?to[-_]?cad|3d/i;
const CAD_MODEL_EXT_RE = /\.(?:glb|gltf|blend|3mf|step|stp|stl|obj|ply|iges|igs|dxf)\b/i;
const CAD_SCRIPT_EXT_RE = /\.(?:sc|scad|fcstd|py)$/i;
const CAD_SCRIPT_NAME_RE = /(?:^|[_-])(?:cad|blender|mesh|enclosure|chassis|housing|bracket|build123d|cadquery|solidcraft|openscad|freecad)(?:[_.-]|$)/i;
const TEST_FILE_RE = /(?:^|[_.-])(?:test|spec)(?:[_.-]|$)/i;
const SHELL_HELP_ONLY_RE = /^(?:--version|-v|--help|-h|-V|version|help)$/;
const PYTHON_CAD_SNIPPET_RE = /\b(?:bpy|build123d|cadquery|trimesh|open3d|pymesh|export_stl|export_step|export_gltf|save_as_mainfile)\b/i;

const PATH_TOKEN_RE = /(?:file:\/\/)?((?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|[A-Za-z0-9_.-]+[\\/])[^\s"'`<>()[\],;]+\.(?:glb|gltf|blend|3mf|step|stp|stl|obj|ply|iges|igs|dxf|png|jpe?g|webp))\b/gi;
const BARE_FILE_RE = /(?:^|[\s"'`(=:])([A-Za-z0-9_.-]+\.(?:glb|gltf|blend|3mf|step|stp|stl|obj|ply|iges|igs|dxf|png|jpe?g|webp))\b/gi;
const CD_DIR_RE = /\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/;

function createCadLiveTracker(): CadLiveTracker {
  return {
    hasSession: false,
    engine: '',
    revision: 0,
    sessionStartedAt: 0,
    activeTools: new Map<string, ActiveCadTool>(),
    seenFiles: new Map<string, SeenFileRecord>(),
    lastModelPath: '',
    lastRenderPath: '',
  };
}

function isImageGenEvent(event: CadToolEvent | null | undefined): boolean {
  if (!event) return false;
  if (event.imageGen === true) return true;
  const name = String(event.name || '').trim();
  if (IMAGE_GEN_TOOL_RE.test(name) || IMAGE_GEN_MCP_RE.test(name)) return true;
  const cmd = String(event.command || '');
  if (IMAGE_GEN_CMD_RE.test(cmd) && !/\bblender\b/i.test(cmd)) return true;
  return false;
}

function humanizeMcpStep(server: string, fn: string): string {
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

function splitShellSegments(command: string): string[] {
  const src = String(command || '');
  const segments: string[] = [];
  let cur = '';
  let quote = '';
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    if (ch === '&' && src[i + 1] === '&') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      if (src[i + 1] === '|') i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote = '';
  let escaped = false;
  let hasToken = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      const next = segment[i + 1];
      if (!quote || next === '"' || next === '\\' || next === '$' || next === '`' || next === '\n') {
        escaped = true;
        hasToken = true;
        continue;
      }
    }
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = '';
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(cur);
  return tokens;
}

const SHELL_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'fi', 'do', 'done', '!', '{', '}', '&']);
const SHELL_ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function unwrapCommandTokens(rawTokens: readonly string[]): string[] {
  let i = 0;
  while (i < rawTokens.length) {
    const tok = rawTokens[i];
    if (SHELL_KEYWORDS.has(tok) || SHELL_ENV_ASSIGN_RE.test(tok)) {
      i += 1;
      continue;
    }
    const base = path.basename(tok.replace(/\\/g, '/')).toLowerCase();
    if (base === 'env') {
      i += 1;
      while (i < rawTokens.length) {
        const a = rawTokens[i];
        if (a === '-u' || a === '--unset' || a === '-C' || a === '--chdir') { i += 2; continue; }
        if (a.startsWith('-') || SHELL_ENV_ASSIGN_RE.test(a)) { i += 1; continue; }
        break;
      }
      continue;
    }
    if (base === 'sudo' || base === 'nohup' || base === 'time' || base === 'ionice') {
      i += 1;
      while (i < rawTokens.length && rawTokens[i].startsWith('-')) i += 1;
      continue;
    }
    if (base === 'nice' || base === 'timeout' || base === 'stdbuf') {
      i += 1;
      while (i < rawTokens.length && rawTokens[i].startsWith('-')) {
        const flag = rawTokens[i];
        i += (flag === '-n' || flag === '-s' || flag === '-k' || flag === '-o' || flag === '-e') ? 2 : 1;
      }
      if (base === 'timeout' && i < rawTokens.length && /^\d+(?:\.\d+)?[smhd]?$/i.test(rawTokens[i])) i += 1;
      continue;
    }
    if (base === 'xvfb-run') {
      i += 1;
      while (i < rawTokens.length && rawTokens[i].startsWith('-')) {
        const flag = rawTokens[i];
        i += (flag === '-s' || flag === '-n' || flag === '-f' || flag === '-e' || flag === '-w') ? 2 : 1;
      }
      continue;
    }
    break;
  }
  return rawTokens.slice(i);
}

function isHelpOrVersionOnly(args: readonly string[]): boolean {
  return args.length > 0 && args.every((a) => SHELL_HELP_ONLY_RE.test(a));
}

const SHELL_TOOL_RE = /^(?:bash|shell|run_command|execute_command|terminal|command|exec|powershell|command_execution)$/i;
const CLI_PREVIEW_RE = /^clanker-preview(?:\.(?:cmd|exe|js|mjs|cjs|ts|mts))?$/i;
const COLLAGE_RE = /^build-collage\.(?:js|mjs|ts|mts)$/i;
const literalImagePath = (file: string): boolean =>
  !/[$`*?]/.test(file) && LIVE_CAD_IMAGE_EXTS.has(path.extname(file).toLowerCase());

function imageOutputArgs(args: readonly string[], flags: readonly string[]): string[] {
  return args.flatMap((arg, i) => {
    const eq = arg.indexOf('=');
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    const value = eq < 0 ? args[i + 1] : arg.slice(eq + 1);
    return flags.includes(flag) && value && literalImagePath(value) ? [value] : [];
  });
}

function staticShellStep(args: readonly string[], stepLabel: string, flags = ['--out', '-o']): CadStepMatch {
  return { engine: 'cad', stepLabel, imageOutputs: imageOutputArgs(args, flags) };
}

function classifyPreviewCli(args: readonly string[]): CadStepMatch {
  // clanker-preview reads its model. Even an inspect/validate command with no
  // image must keep that input out of the generic model discovery at tool_end.
  const label = args[0] === 'sheet' ? 'CAD contact sheet' : 'CAD render';
  return staticShellStep(args, label, ['--out', '-o', '--screenshot', '--sheet']);
}

function nodeScriptIndex(args: readonly string[]): number {
  let i = 0;
  while (args[i]?.startsWith('-')) {
    if (args[i] === '--') return i + 1;
    if (/^(?:--test|--eval|--print|-e|-p)(?:=|$)/.test(args[i])) return -1;
    i += /^(?:-r|--require|--import|--loader|--experimental-loader|--env-file|--env-file-if-exists)$/.test(args[i]) ? 2 : 1;
  }
  return i;
}

function classifyShellSegment(segment: string): CadStepMatch | null {
  const tokens = unwrapCommandTokens(tokenizeShellSegment(segment));
  if (!tokens.length) return null;
  const execRaw = tokens[0];
  const execBase = path.basename(execRaw.replace(/\\/g, '/')).toLowerCase();
  const args = tokens.slice(1);
  const argText = args.join(' ');

  // Direct CAD / 3D binaries at executable position only (never grep/rg/git/test filenames).
  if (execBase === 'blender' || execBase === 'blender.exe') {
    if (isHelpOrVersionOnly(args)) return null;
    const isRender = /(?:--render|-f\b|\brender\b)/i.test(argText) && !/\bsave_as_mainfile\b/i.test(argText);
    return { engine: 'blender', stepLabel: isRender ? 'Rendering in Blender' : 'Running Blender' };
  }
  if (execBase === 'blender_kit.py') {
    if (isHelpOrVersionOnly(args)) return null;
    const isRender = /(?:--render|-f\b|\brender\b)/i.test(argText) && !/\bsave_as_mainfile\b/i.test(argText);
    return { engine: 'blender', stepLabel: isRender ? 'Rendering in Blender' : 'Running Blender' };
  }
  if (execBase === 'openscad' || execBase === 'openscad.exe') {
    return isHelpOrVersionOnly(args) ? null : { engine: 'cad', stepLabel: 'Building OpenSCAD model' };
  }
  if (execBase === 'freecad' || execBase === 'freecad.exe' || execBase === 'freecadcmd' || execBase === 'freecadcmd.exe') {
    return isHelpOrVersionOnly(args) ? null : { engine: 'cad', stepLabel: 'Building FreeCAD model' };
  }
  if (execBase === 'review-shots.sh') return staticShellStep(args, 'CAD render');
  if (COLLAGE_RE.test(execBase)) return staticShellStep(args, 'Image collage');
  if (CLI_PREVIEW_RE.test(execBase)) return classifyPreviewCli(args);
  if (execBase === 'cad' || execBase === 'cad.exe') {
    const sub = String(args[0] || '').toLowerCase();
    if (/^(?:run|build|export|render|snapshot|viewer)$/.test(sub)) {
      if (/^(?:render|snapshot)$/.test(sub) && imageOutputArgs(args, ['--out', '-o']).length) {
        return staticShellStep(args, 'CAD render');
      }
      return { engine: 'cad', stepLabel: 'Building CAD model' };
    }
    return null;
  }

  if (execBase === 'node' || execBase === 'node.exe') {
    const i = nodeScriptIndex(args);
    const script = i >= 0 ? args[i] : '';
    if (!script) return null;
    const scriptBase = path.basename(script.replace(/\\/g, '/')).toLowerCase();
    if (CLI_PREVIEW_RE.test(scriptBase)) return classifyPreviewCli(args.slice(i + 1));
    if (COLLAGE_RE.test(scriptBase)) return staticShellStep(args.slice(i + 1), 'Image collage');
    return null;
  }

  const isPython = /^(?:python(?:\d+(?:\.\d+)?)?|py)(?:\.exe)?$/.test(execBase);
  const isPyRunner = (execBase === 'uv' || execBase === 'uv.exe' || execBase === 'pipx' || execBase === 'pipx.exe')
    && String(args[0] || '').toLowerCase() === 'run';
  if (isPython || isPyRunner) {
    const pyArgs = isPyRunner ? args.slice(1) : args;
    const mIdx = pyArgs.indexOf('-m');
    if (mIdx !== -1) {
      const mod = String(pyArgs[mIdx + 1] || '').toLowerCase();
      if (/^(?:pytest|unittest|pip|venv|http\.server|json\.tool)$/.test(mod)) return null;
      if (mod === 'build123d') return { engine: 'build123d', stepLabel: 'Building CAD model' };
      if (mod === 'cadquery') return { engine: 'cad', stepLabel: 'Building CadQuery model' };
    }
    const cIdx = pyArgs.indexOf('-c');
    if (cIdx !== -1) {
      const snippet = String(pyArgs[cIdx + 1] || '');
      if (/\bbuild123d\b/i.test(snippet)) return { engine: 'build123d', stepLabel: 'Building CAD model' };
      if (/\bcadquery\b/i.test(snippet)) return { engine: 'cad', stepLabel: 'Building CadQuery model' };
      if (PYTHON_CAD_SNIPPET_RE.test(snippet) && CAD_MODEL_EXT_RE.test(snippet)) {
        return { engine: 'cad', stepLabel: 'Generating 3D model' };
      }
      return null;
    }
    const script = pyArgs.find((a) => !a.startsWith('-'));
    if (!script) return null;
    const scriptBase = path.basename(script.replace(/\\/g, '/')).toLowerCase();
    if (TEST_FILE_RE.test(scriptBase)) return null;
    if (scriptBase === 'blender_kit.py') {
      const isRender = /(?:--render|-f\b|\brender\b)/i.test(argText) && !/\bsave_as_mainfile\b/i.test(argText);
      return { engine: 'blender', stepLabel: isRender ? 'Rendering in Blender' : 'Running Blender' };
    }
    if (scriptBase === 'blender' || scriptBase === 'blender.exe') {
      const isRender = /(?:--render|-f\b|\brender\b)/i.test(argText) && !/\bsave_as_mainfile\b/i.test(argText);
      return { engine: 'blender', stepLabel: isRender ? 'Rendering in Blender' : 'Running Blender' };
    }
    if (/\bbuild123d\b/i.test(scriptBase)) return { engine: 'build123d', stepLabel: 'Building CAD model' };
    if (/\bcadquery\b/i.test(scriptBase)) return { engine: 'cad', stepLabel: 'Building CadQuery model' };
    if (/\.py$/i.test(scriptBase) && CAD_MODEL_EXT_RE.test(argText)) {
      return { engine: 'cad', stepLabel: 'Generating 3D model' };
    }
  }

  return null;
}

function classifyShellSteps(command: string) {
  const segments = splitShellSegments(command).map((text) => ({ text, match: classifyShellSegment(text) }));
  return {
    live: segments.find(({ match }) => match && !match.imageOutputs)?.match,
    static: segments.findLast(({ match }) => match?.imageOutputs)?.match,
    commandWithoutStatic: segments.filter(({ match }) => !match?.imageOutputs).map(({ text }) => text).join('; '),
  };
}

function classifyCadTool(name: string): CadStepMatch | null {
  const mcp = CAD_MCP_RE.exec(name);
  if (mcp && CAD_MCP_SERVERS_RE.test(mcp[1])) {
    const srv = mcp[1].toLowerCase();
    const engine = srv.includes('solidcraft') ? 'solidcraft'
      : srv.includes('blender') ? 'blender'
      : srv.includes('build123d') ? 'build123d'
      : 'cad';
    const stepLabel = humanizeMcpStep(mcp[1], mcp[2]);
    if (/(?:^|_)(?:screenshot|snapshot|render)$/i.test(mcp[2])) return { engine, stepLabel, imageOutputs: [] };
    return { engine, stepLabel };
  }
  if (/^cad_(?:snapshot|render)$/i.test(name)) return { engine: 'cad', stepLabel: 'CAD render', imageOutputs: [] };
  if (/^cad_(?:run|build|export|open|show)$/i.test(name)) return { engine: 'cad', stepLabel: 'Building CAD model' };
  return null;
}

function detectCadActivityStart(event: CadToolEvent | null | undefined, tracker: CadLiveTracker | null = null): CadActivityStart | null {
  if (!event || isImageGenEvent(event)) return null;
  const name = String(event.name || '').trim();
  const lowName = name.toLowerCase();
  const command = String(event.command || '');
  const file = String(event.file || '');
  const toolId = String(event.toolId || '');

  let match: CadActivityStart | null = null;

  const tool = classifyCadTool(name);
  if (tool?.imageOutputs) return null;
  if (tool) match = { active: true, ...tool, targetFile: file };

  if (!match && SHELL_TOOL_RE.test(lowName)) {
    const shell = classifyShellSteps(command).live;
    if (shell) match = { active: true, ...shell, targetFile: '' };
  }

  if (!match && /^(?:edit|edit_file|write|write_file|create|create_file|patch|apply_patch|replace_file_content|multi_replace_file_content)$/i.test(lowName)) {
    const target = file || command;
    const base = path.basename(target);
    if (LIVE_CAD_MODEL_EXTS.has(path.extname(base).toLowerCase())) {
      match = { active: true, engine: path.extname(base).toLowerCase() === '.blend' ? 'blender' : 'cad', stepLabel: `Writing ${base}`, targetFile: target };
    } else if (/\.sc$|\.scad$/i.test(base)) {
      match = { active: true, engine: /\.sc$/i.test(base) ? 'solidcraft' : 'cad', stepLabel: `Editing ${base}`, targetFile: target };
    } else if (CAD_SCRIPT_EXT_RE.test(base) && !TEST_FILE_RE.test(base) && (tracker?.hasSession || CAD_SCRIPT_NAME_RE.test(base))) {
      const eng = /blender/i.test(base) ? 'blender' : (tracker?.engine || 'cad');
      match = { active: true, engine: eng, stepLabel: `Updating ${base}`, targetFile: target };
    }
  }

  if (!match) return null;
  if (tracker) {
    const now = Date.now();
    tracker.hasSession = true;
    if (!tracker.sessionStartedAt) tracker.sessionStartedAt = now;
    tracker.engine = match.engine || tracker.engine || 'cad';
    if (toolId) {
      tracker.activeTools.set(toolId, {
        engine: match.engine,
        stepLabel: match.stepLabel,
        isCadTool: true,
        startedAt: now,
        targetFile: match.targetFile || '',
      });
    }
  }
  return match;
}

const RECENT_SCAN_SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'target', 'dist', '_work']);
const RECENT_SCAN_MAX_DEPTH = 4;
const RECENT_SCAN_MAX_ENTRIES = 600;

/**
 * Blender 5.x often logs only the basename (`Info: Saved as "scene.blend"`) even when saving into a
 * subfolder, and Python scripts invoked via `blender -b --python build.py` may save `.blend`/`.glb`
 * files whose paths never appear in stdout. Walk `baseDirs` (bounded) to locate either matching
 * bare filenames or freshly written 3D/render artifacts from the current tool step.
 */
function scanRecentCadFiles(baseDirs: readonly string[], { wantedNames = null, sinceMs = 0, includeImages = false }: ScanRecentOptions = {}): ScannedCadFile[] {
  const hits: ScannedCadFile[] = [];
  const seen = new Set<string>();
  const wantedLower = wantedNames && wantedNames.size
    ? new Set([...wantedNames].map((n) => String(n || '').toLowerCase()).filter(Boolean))
    : null;
  let visited = 0;

  for (const rawDir of baseDirs) {
    if (!rawDir || visited >= RECENT_SCAN_MAX_ENTRIES) continue;
    const root = path.resolve(rawDir);
    const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
    while (queue.length && visited < RECENT_SCAN_MAX_ENTRIES) {
      const current = queue.shift()!;
      const { dir, depth } = current;
      let entries: import('node:fs').Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (visited >= RECENT_SCAN_MAX_ENTRIES) break;
        visited += 1;
        const name = entry.name;
        if (entry.isDirectory()) {
          if (depth < RECENT_SCAN_MAX_DEPTH && !RECENT_SCAN_SKIP.has(name) && !name.startsWith('.')) {
            queue.push({ dir: path.join(dir, name), depth: depth + 1 });
          }
          continue;
        }
        if (!entry.isFile()) continue;
        const ext = path.extname(name).toLowerCase();
        const isModel = LIVE_CAD_MODEL_EXTS.has(ext);
        const isImg = includeImages && LIVE_CAD_IMAGE_EXTS.has(ext);
        if (!isModel && !isImg) continue;
        if (wantedLower && !wantedLower.has(name.toLowerCase())) continue;
        const full = path.join(dir, name);
        if (seen.has(full)) continue;
        let stat: import('node:fs').Stats;
        try { stat = fs.statSync(full); } catch { continue; }
        if (!stat.isFile() || stat.size <= 0) continue;
        if (!wantedLower && sinceMs > 0 && stat.mtimeMs + 1500 < sinceMs) continue;
        seen.add(full);
        hits.push({ resolved: full, ext, stat, isModel });
      }
    }
  }
  return hits;
}

function resolveCandidatePath(raw: string | null | undefined, baseDirs: readonly string[]): string {
  if (!raw || typeof raw !== 'string') return '';
  const clean = raw.trim().replace(/^file:\/\//i, '').replace(/[.,;:)\]]+$/, '');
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
    } catch {   }
  }
  return '';
}

function extractCandidatePaths(text: string | null | undefined): string[] {
  const out: string[] = [];
  const raw = String(text || '');
  if (!raw) return out;
  PATH_TOKEN_RE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = PATH_TOKEN_RE.exec(raw));) {
    const before = raw.slice(Math.max(0, m.index - 8), m.index);
    if (/https?:\/\/$/i.test(before)) continue;
    out.push(m[1]);
  }
  BARE_FILE_RE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = BARE_FILE_RE.exec(raw));) {
    out.push(m[1]);
  }
  return out;
}

function inferCommandBaseDirs(command: string | null | undefined, workspaceDir: string): string[] {
  const dirs: string[] = [];
  const cd = CD_DIR_RE.exec(String(command || ''));
  const cdTarget = cd ? (cd[1] || cd[2] || cd[3] || '').trim() : '';
  if (cdTarget) {
    dirs.push(path.isAbsolute(cdTarget) ? cdTarget : (workspaceDir ? path.resolve(workspaceDir, cdTarget) : cdTarget));
  }
  if (workspaceDir) dirs.push(workspaceDir);
  return dirs;
}

function hasFileChanged(resolved: string, stat: import('node:fs').Stats, tracker: CadLiveTracker | null): boolean {
  if (!tracker) return true;
  const prev = tracker.seenFiles.get(resolved);
  if (!prev) return true;
  return prev.mtimeMs !== stat.mtimeMs || prev.size !== stat.size;
}

function staticOutputCandidates(event: CadToolEvent, step: CadStepMatch): string[] {
  if (step.imageOutputs?.length || step.stepLabel === 'Image collage') return step.imageOutputs || [];
  const output = String(event.output || '');
  if (output.trimStart().startsWith('{')) {
    try {
      const file = JSON.parse(output).output;
      if (typeof file === 'string') return [file];
    } catch { /* a command may print text alongside its result */ }
  }
  return [...output.matchAll(/^image:[ \t]+([^\r\n]+?)(?: +\(\d+[×x]\d+[^\r\n]*\))?[ \t]*$/gim)].map((m) => m[1].trim());
}

function detectStaticImage(event: CadToolEvent, tracker: CadLiveTracker | null, baseDirs: readonly string[], step: CadStepMatch): CadArtifactDescriptor | null {
  // Prefer the final renderer's declared output; do not scrape PNG inputs from a collage.
  const paths = staticOutputCandidates(event, step);
  for (const raw of [...paths].reverse()) {
    if (!literalImagePath(raw)) continue;
    const resolved = resolveCandidatePath(raw, baseDirs);
    if (!resolved) continue;
    let stat: import('node:fs').Stats;
    try { stat = fs.statSync(resolved); } catch { continue; }
    if (!stat.isFile() || !hasFileChanged(resolved, stat, tracker)
        || (typeof event.startedAt === 'number' && stat.mtimeMs + 1500 < event.startedAt)) continue;
    if (tracker) {
      tracker.seenFiles.set(resolved, { mtimeMs: stat.mtimeMs, size: stat.size });
      if (!tracker.hasSession) tracker.lastRenderPath = resolved;
    }
    return {
      kind: 'image', staticImage: true, engine: step.engine, filePath: resolved, name: path.basename(resolved),
      ext: path.extname(resolved).slice(1).toLowerCase(), size: stat.size, mtimeMs: stat.mtimeMs,
      revision: 1, stepLabel: step.stepLabel, imageDataUri: '',
    };
  }
  return null;
}

function inlineCadImage(event: CadToolEvent, engine: string, stepLabel: string, revision: number): CadArtifactDescriptor | null {
  const img = Array.isArray(event.images) && event.images.find(entry => typeof entry?.data === 'string' && entry.data);
  if (!img || !img.data) return null;
  const mime = img.mediaType || 'image/png';
  const ext = mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
  return {
    kind: 'image', engine, filePath: '', name: `${stepLabel}.${ext}`, ext, size: img.data.length,
    mtimeMs: Date.now(), revision, stepLabel,
    imageDataUri: img.data.startsWith('data:') ? img.data : `data:${mime};base64,${img.data}`,
  };
}

function detectCadArtifact(event: CadToolEvent | null | undefined, tracker: CadLiveTracker | null = null, workspaceDir: string = ''): CadArtifactDescriptor | null {
  if (!event || isImageGenEvent(event)) return null;
  const toolId = String(event.toolId || '');
  const started = toolId ? tracker?.activeTools?.get(toolId) : undefined;
  if (toolId && tracker?.activeTools) tracker.activeTools.delete(toolId);

  if (event.error) return null;

  const name = String(event.name || '').trim();
  const shell = SHELL_TOOL_RE.test(name) ? classifyShellSteps(String(event.command || '')) : null;
  const baseDirs = inferCommandBaseDirs(event.command, workspaceDir);
  if (shell?.static && !shell.live) return detectStaticImage(event, tracker, baseDirs, shell.static);
  const tool = shell ? null : classifyCadTool(name);
  if (tool?.imageOutputs) {
    // A screenshot can arrive while a different tool is writing a model.
    // Never scan that tool's workspace or advance its model revision.
    const inline = inlineCadImage(event, tool.engine, tool.stepLabel, 1);
    if (inline) return { ...inline, staticImage: true };
    const outputs = [event.file || '', ...extractCandidatePaths(event.output)].filter(literalImagePath);
    return detectStaticImage(event, tracker, baseDirs, { ...tool, imageOutputs: outputs });
  }
  const startFallback = started || tool || (shell ? shell.live : detectCadActivityStart(event, null));
  const isCadTool = Boolean(startFallback);
  const engine = startFallback?.engine || tracker?.engine || 'cad';
  const stepLabel = startFallback?.stepLabel || 'Updated 3D model';

  const rawCandidates = [
    ...(event.file ? [String(event.file)] : []),
    ...extractCandidatePaths(event.output),
    ...extractCandidatePaths(shell?.commandWithoutStatic ?? event.command),
  ];

  const staticPaths = new Set(shell?.static ? staticOutputCandidates(event, shell.static)
    .filter(literalImagePath).map((file) => resolveCandidatePath(file, baseDirs)) : []);
  const seenResolved = new Set<string>();
  const models: ResolvedCadCandidate[] = [];
  const images: ResolvedCadCandidate[] = [];
  const unresolvedBareNames = new Set<string>();
  const pushResolved = (resolved: string, ext: string, stat: import('node:fs').Stats): void => {
    if (!resolved || seenResolved.has(resolved)) return;
    seenResolved.add(resolved);
    if (LIVE_CAD_MODEL_EXTS.has(ext)) {
      models.push({ resolved, ext, stat, changed: hasFileChanged(resolved, stat, tracker) });
    } else if (isCadTool && LIVE_CAD_IMAGE_EXTS.has(ext) && !staticPaths.has(resolved)) {
      images.push({ resolved, ext, stat, changed: hasFileChanged(resolved, stat, tracker) });
    }
  };
  for (const raw of rawCandidates) {
    const resolved = resolveCandidatePath(raw, baseDirs);
    if (!resolved) {
      const cleanRaw = String(raw || '').trim().replace(/[.,;:)\]]+$/, '');
      if (cleanRaw && !/[\\/]/.test(cleanRaw) && (LIVE_CAD_MODEL_EXTS.has(path.extname(cleanRaw).toLowerCase()) || (isCadTool && LIVE_CAD_IMAGE_EXTS.has(path.extname(cleanRaw).toLowerCase())))) {
        unresolvedBareNames.add(cleanRaw);
      }
      continue;
    }
    const ext = path.extname(resolved).toLowerCase();
    let stat: import('node:fs').Stats;
    try { stat = fs.statSync(resolved); } catch { continue; }
    if (!stat.isFile() || stat.size <= 0) continue;
    pushResolved(resolved, ext, stat);
  }

  // Fallback 1: resolve bare filenames logged by Blender 5.x (`Info: Saved as "scene.blend"`) inside project subfolders.
  if (isCadTool && unresolvedBareNames.size && !models.some((m) => m.changed)) {
    for (const hit of scanRecentCadFiles(baseDirs, { wantedNames: unresolvedBareNames, includeImages: true })) {
      pushResolved(hit.resolved, hit.ext, hit.stat);
    }
  }
  // Fallback 2: if a CAD/Blender tool ran without printing the saved file path, pick up newly written 3D files from this step.
  const sinceMs = Number(started?.startedAt) || Number(tracker?.sessionStartedAt) || 0;
  if (isCadTool && sinceMs > 0 && !models.some((m) => m.changed) && !images.some((m) => m.changed)) {
    for (const hit of scanRecentCadFiles(baseDirs, { sinceMs, includeImages: false })) {
      pushResolved(hit.resolved, hit.ext, hit.stat);
    }
  }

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

  if (isCadTool) {
    const inline = inlineCadImage(event, engine, stepLabel, (tracker?.revision || 0) + 1);
    if (inline) {
      if (tracker) {
        tracker.hasSession = true;
        tracker.engine = engine;
        tracker.revision = inline.revision;
      }
      return inline;
    }
  }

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

  return shell?.static ? detectStaticImage(event, tracker, baseDirs, shell.static) : null;
}

module.exports = {
  LIVE_CAD_MODEL_EXTS,
  LIVE_CAD_IMAGE_EXTS,
  createCadLiveTracker,
  detectCadActivityStart,
  detectCadArtifact,
};
