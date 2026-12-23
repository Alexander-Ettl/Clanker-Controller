'use strict';
// Finds an installed slicer and opens a model in it. Only runs when the user clicks "Open in slicer".
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const childProcess: typeof import('node:child_process') = require('node:child_process');

interface Slicer { id: string; label: string; command: string; args: string[]; icon: string }
interface SlicerSearch { platform?: NodeJS.Platform; home?: string; env?: NodeJS.ProcessEnv; exists?: (file: string) => boolean; list?: (dir: string) => string[] }

// Official app marks from bambulab/BambuStudio (BambuStudio.svg) and OrcaSlicer/OrcaSlicer (OrcaSlicer.svg).
const SLICER_ICONS: Record<string, string> = {
  'bambu-studio': '<svg viewBox="0 0 128 128" fill="none" aria-hidden="true"><path d="M99.7586 128H28.2414C12.6464 128 0 115.354 0 99.7586V28.2414C0 12.6464 12.6464 0 28.2414 0H99.7586C115.354 0 128 12.6464 128 28.2414V99.7586C128 115.354 115.354 128 99.7586 128Z" fill="#00AE42"/><path d="M65.7826 54.5925V101.264H92.3441V65.0528L65.7826 54.5925Z" fill="#fff"/><path d="M65.7826 26.7924V50.1337L92.3441 60.5939V26.7924H65.7826Z" fill="#fff"/><path d="M35.0999 73.4637V26.7924H61.6615V63.0147L35.0999 73.4637Z" fill="#fff"/><path d="M35.0999 101.264V77.9339L61.6615 67.4736V101.264H35.0999Z" fill="#fff"/></svg>',
  orcaslicer: '<svg viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#e9e9e9"/><path d="M13.84,50.354a19.7,19.7,0,0,0,13.883,5.79A19.944,19.944,0,0,0,41.858,22.182Z" fill="#292826"/><path d="M41.858,22.181,13.84,50.354l.061.059A220.548,220.548,0,0,0,46.378,29.277a19.964,19.964,0,0,0-4.52-7.1" fill="#009789"/><path d="M36.381,7.856A19.943,19.943,0,0,0,22.327,41.818L50.345,13.646a19.693,19.693,0,0,0-13.964-5.79" fill="#292826"/><path d="M36.381,7.856A19.636,19.636,0,0,0,26.04,10.782a22.742,22.742,0,0,0-5.91-.745,23.084,23.084,0,0,0-9.477,2.124.632.632,0,0,0,.129,1.191,13.52,13.52,0,0,1,8.069,5.137A20.06,20.06,0,0,0,17.41,33.534a19.873,19.873,0,0,1,2-3.488c1.819-2.5,3.743-3.8,6.585-5.723,2.093-1.416,5-3.077,13.359-6.512a28.421,28.421,0,0,0,6.12-2.821c1.4-.831,2.461-1.615,2.8-2.842.024-.086.045-.172.065-.256A19.655,19.655,0,0,0,36.381,7.856" fill="#262523"/><path d="M39.69,14.551c.727,1.285-.728,3.495-3.249,4.937s-5.154,1.569-5.88.284.727-3.495,3.248-4.937,5.154-1.569,5.881-.284" fill="#fff"/></svg>',
};

const SLICER_EXTS = new Set(['.stl', '.3mf', '.obj', '.amf', '.step', '.stp']);
const KNOWN = [
  {
    id: 'orcaslicer', label: 'OrcaSlicer', commands: ['orca-slicer', 'OrcaSlicer'], appImage: /^orca[-_ ]?slicer.*\.appimage$/i,
    flatpaks: ['com.orcaslicer.OrcaSlicer', 'io.github.softfever.OrcaSlicer'], windows: ['OrcaSlicer\\orca-slicer.exe'], mac: 'OrcaSlicer',
  },
  {
    id: 'prusaslicer', label: 'PrusaSlicer', commands: ['prusa-slicer', 'PrusaSlicer'], appImage: /^prusa[-_ ]?slicer.*\.appimage$/i,
    flatpaks: ['com.prusa3d.PrusaSlicer'], windows: ['Prusa3D\\PrusaSlicer\\prusa-slicer.exe'], mac: 'PrusaSlicer',
  },
  {
    id: 'bambu-studio', label: 'Bambu Studio', commands: ['bambu-studio', 'BambuStudio'], appImage: /^bambu[-_ ]?studio.*\.appimage$/i,
    flatpaks: ['com.bambulab.BambuStudio'], windows: ['Bambu Studio\\bambu-studio.exe'], mac: 'BambuStudio',
  },
];

let cachedDefaultSlicers: { at: number; pathEnv: string; result: Slicer[] } | null = null;
const SLICER_CACHE_TTL_MS = 60_000;

/** Installed slicers in order of preference. Editors started from a desktop icon often have a short PATH, so user bins are checked too. */
function findSlicers(opts: SlicerSearch = {}): Slicer[] {
  const isDefault = opts.platform === undefined && opts.home === undefined && opts.env === undefined && opts.exists === undefined && opts.list === undefined;
  const now = Date.now();
  const pathEnv = String(process.env.PATH || '');
  if (isDefault && cachedDefaultSlicers && cachedDefaultSlicers.pathEnv === pathEnv && now - cachedDefaultSlicers.at < SLICER_CACHE_TTL_MS) {
    return cachedDefaultSlicers.result;
  }
  const {
    platform = process.platform,
    home = os.homedir(),
    env = process.env,
    exists = fs.existsSync,
    list = (dir: string) => { try { return fs.readdirSync(dir); } catch { return []; } },
  } = opts;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dirs = [...new Set([...(env.PATH || '').split(platform === 'win32' ? ';' : ':').filter(Boolean), ...(platform === 'win32' ? [] : [p.join(home, '.local/bin'), '/usr/local/bin', '/usr/bin'])])];
  const appImageDirs = platform === 'linux' || (platform !== 'win32' && platform !== 'darwin')
    ? [p.join(home, 'Applications'), p.join(home, 'AppImages'), p.join(home, '.local/bin')]
    : [];
  const listedDirs = new Map<string, string[]>();
  const listCached = (dir: string): string[] => {
    let entries = listedDirs.get(dir);
    if (!entries) { entries = list(dir); listedDirs.set(dir, entries); }
    return entries;
  };
  const result = KNOWN.flatMap((s): Slicer[] => {
    const found = (command: string, args: string[] = []): Slicer[] => [{ id: s.id, label: s.label, command, args, icon: SLICER_ICONS[s.id] || '' }];
    if (platform === 'win32') {
      const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean) as string[];
      const file = roots.flatMap((root) => s.windows.map((w) => p.join(root, w))).find(exists);
      return file ? found(file) : [];
    }
    if (platform === 'darwin') {
      const app = ['/Applications', p.join(home, 'Applications')].map((dir) => p.join(dir, `${s.mac}.app`)).find(exists);
      return app ? found('/usr/bin/open', ['-a', app]) : [];
    }
    const binary = dirs.flatMap((dir) => s.commands.map((c) => p.join(dir, c))).find(exists);
    if (binary) return found(binary);
    const flatpak = ['/var/lib/flatpak/exports/bin', p.join(home, '.local/share/flatpak/exports/bin')].flatMap((dir) => s.flatpaks.map((id) => p.join(dir, id))).find(exists);
    if (flatpak) return found(flatpak);
    for (const dir of appImageDirs) {
      const image = listCached(dir).filter((name) => s.appImage.test(name)).sort().at(-1);
      if (image) return found(p.join(dir, image));
    }
    return [];
  });
  if (isDefault) cachedDefaultSlicers = { at: now, pathEnv, result };
  return result;
}

/** Opens `file` in the slicer that made it (`prefer`), or in the first one installed. */
async function openInSlicer(file: string, prefer = '', { search, spawn = childProcess.spawn }: { search?: SlicerSearch; spawn?: typeof childProcess.spawn } = {}): Promise<{ id: string; message: string }> {
  const resolved = path.resolve(file);
  if (!SLICER_EXTS.has(path.extname(resolved).toLowerCase())) throw new Error('Slicers open STL, 3MF, OBJ, AMF and STEP files.');
  if (!(await fs.promises.stat(resolved).catch(() => null))?.isFile()) throw new Error('The file is no longer there.');
  const slicers = findSlicers(search);
  const slicer = slicers.find((s) => s.id === prefer) || slicers[0];
  if (!slicer) throw new Error('No slicer found');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(slicer.command, [...slicer.args, resolved], { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return { id: slicer.id, message: `Opened in ${slicer.label}` };
}

module.exports = { findSlicers, openInSlicer, SLICER_EXTS, SLICER_ICONS };
