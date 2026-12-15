'use strict';

// Fast, non-spawning detection of locally installed CAD / 3D / slicer / DCC programs
// mapped to the canonical orientation catalog in `media/cad-parsers.js`.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

interface CadProgramDefault {
  id: string;
  label: string;
  category: string;
  defaultUpAxis: string;
  note: string;
}

const { listCadProgramDefaults } = require('../webview-src/scripts/cad-parsers.ts') as {
  listCadProgramDefaults: () => CadProgramDefault[];
};

interface CadProgramProbe {
  id: string;
  bins?: string[];
  linuxPaths?: string[];
  macApps?: string[];
  winDirs?: string[];
}

interface DetectedCadProgram {
  id: string;
  label: string;
  category: string;
  defaultUpAxis: 'x' | 'y' | 'z';
  note: string;
  installed: boolean;
  source?: string;
}

interface DetectCadProgramsOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

const PROBES: readonly CadProgramProbe[] = Object.freeze([
  { id: 'blender', bins: ['blender', 'blender.exe'], linuxPaths: ['/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender'], macApps: ['Blender.app'], winDirs: ['Blender Foundation'] },
  { id: 'solidcraft', bins: ['solidcraft-cli', 'solidcraft', 'solidcraft-cli.exe', 'solidcraft.exe'], macApps: ['SolidCraft.app'], winDirs: ['SolidCraft'] },
  { id: 'bambu-studio', bins: ['bambu-studio', 'BambuStudio', 'bambu-studio.exe'], macApps: ['BambuStudio.app'], winDirs: ['Bambu Studio'] },
  { id: 'orcaslicer', bins: ['orca-slicer', 'OrcaSlicer', 'orca-slicer.exe'], macApps: ['OrcaSlicer.app'], winDirs: ['OrcaSlicer'] },
  { id: 'prusaslicer', bins: ['prusa-slicer', 'PrusaSlicer', 'prusa-slicer.exe'], macApps: ['PrusaSlicer.app', 'Original Prusa Drivers/PrusaSlicer.app'], winDirs: ['Prusa3D/PrusaSlicer'] },
  { id: 'cura', bins: ['cura', 'UltiMaker-Cura', 'Cura.exe'], macApps: ['UltiMaker Cura.app', 'Ultimaker Cura.app'], winDirs: ['UltiMaker Cura'] },
  { id: 'freecad', bins: ['freecad', 'FreeCAD', 'freecadcmd', 'FreeCAD.exe'], macApps: ['FreeCAD.app'], winDirs: ['FreeCAD'] },
  { id: 'openscad', bins: ['openscad', 'OpenSCAD', 'openscad.exe'], macApps: ['OpenSCAD.app'], winDirs: ['OpenSCAD'] },
  { id: 'cadquery', bins: ['cad', 'cq-editor'], macApps: ['CQ-editor.app'] },
  { id: 'kicad', bins: ['kicad', 'kicad-cli', 'kicad.exe'], macApps: ['KiCad/KiCad.app', 'KiCad.app'], winDirs: ['KiCad'] },
  { id: 'solidworks', macApps: [], winDirs: ['SOLIDWORKS Corp'] },
  { id: 'fusion', macApps: ['Autodesk Fusion.app', 'Autodesk Fusion 360.app'], winDirs: ['Autodesk/webdeploy/production'] },
  { id: 'inventor', winDirs: ['Autodesk/Inventor'] },
  { id: 'autocad', macApps: ['Autodesk/AutoCAD'], winDirs: ['Autodesk/AutoCAD'] },
  { id: 'rhino', macApps: ['Rhino 8.app', 'Rhino 7.app', 'Rhinoceros.app'], winDirs: ['Rhino 8', 'Rhino 7'] },
  { id: 'sketchup', macApps: ['SketchUp 2025/SketchUp.app', 'SketchUp 2024/SketchUp.app', 'SketchUp.app'], winDirs: ['SketchUp'] },
  { id: 'plasticity', bins: ['plasticity', 'Plasticity'], macApps: ['Plasticity.app'], winDirs: ['Plasticity'] },
  { id: 'shapr3d', macApps: ['Shapr3D.app'], winDirs: ['Shapr3D'] },
  { id: 'maya', bins: ['maya', 'maya.exe'], macApps: ['Autodesk/maya2026/Maya.app', 'Autodesk/maya2025/Maya.app'], winDirs: ['Autodesk/Maya'] },
  { id: 'cinema4d', macApps: ['Maxon Cinema 4D 2026/Cinema 4D.app', 'Maxon Cinema 4D 2025/Cinema 4D.app'], winDirs: ['Maxon Cinema 4D'] },
  { id: '3dsmax', winDirs: ['Autodesk/3ds Max'] },
  { id: 'houdini', bins: ['houdini', 'hython'], macApps: ['Houdini/Houdini.app'], winDirs: ['Side Effects Software'] },
  { id: 'zbrush', macApps: ['Maxon ZBrush 2025/ZBrush.app', 'ZBrush/ZBrush.app'], winDirs: ['Maxon ZBrush', 'Pixologic'] },
  { id: 'unity', bins: ['unity-editor'], macApps: ['Unity Hub.app', 'Unity/Hub'], winDirs: ['Unity Hub', 'Unity'] },
  { id: 'unreal', macApps: ['Epic Games'], winDirs: ['Epic Games'] },
  { id: 'godot', bins: ['godot', 'godot4', 'godot.exe'], macApps: ['Godot.app'], winDirs: ['Godot'] },
  { id: 'meshlab', bins: ['meshlab', 'meshlabserver'], macApps: ['meshlab.app'], winDirs: ['VCG/MeshLab'] },
  { id: 'solvespace', bins: ['solvespace', 'solvespace-cli'], macApps: ['SolveSpace.app'], winDirs: ['SolveSpace'] },
  { id: 'gmsh', bins: ['gmsh'], macApps: ['Gmsh.app'] },
  { id: 'keyshot', macApps: ['KeyShot.app'], winDirs: ['KeyShot'] },
  { id: 'chitubox', bins: ['chitubox', 'CHITUBOX'], macApps: ['CHITUBOX.app'], winDirs: ['CBD-Tech/CHITUBOX'] },
  { id: 'lychee-slicer', bins: ['lycheeslicer', 'LycheeSlicer'], macApps: ['LycheeSlicer.app'], winDirs: ['LycheeSlicer'] },
]);

function exists(target: string): boolean {
  try { return Boolean(target) && fs.existsSync(target); } catch { return false; }
}

/** Checks whether a binary exists in PATH or common user bin dirs without spawning processes. */
function findBinaryInDirs(bins: string[], searchDirs: string[]): string {
  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const bin of bins) {
      const full = path.join(dir, bin);
      if (exists(full)) return full;
    }
  }
  return '';
}

/**
 * Detects locally installed CAD / 3D modeling programs matching Clanker's standard catalog.
 * Never spawns subprocesses; uses only fast stat checks against PATH and standard install roots.
 */
function detectInstalledCadPrograms({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
}: DetectCadProgramsOptions = {}): DetectedCadProgram[] {
  const catalog = new Map(listCadProgramDefaults().map((entry) => [entry.id, entry]));
  const pathSep = platform === 'win32' ? ';' : ':';
  const pathDirs = String(env.PATH || '').split(pathSep).filter(Boolean);
  const extraDirs = platform === 'win32'
    ? [path.join(homeDir, '.local', 'bin')]
    : [path.join(homeDir, '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/opt/homebrew/bin'];
  const searchDirs = [...new Set([...pathDirs, ...extraDirs])];

  const winRoots = platform === 'win32'
    ? [...new Set([env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter((v): v is string => Boolean(v)))]
    : [];
  const macRoots = platform === 'darwin'
    ? ['/Applications', path.join(homeDir, 'Applications')]
    : [];

  const detected: DetectedCadProgram[] = [];
  for (const probe of PROBES) {
    const info = catalog.get(probe.id);
    if (!info) continue;
    let found = '';
    if (probe.bins?.length) {
      found = findBinaryInDirs(probe.bins, searchDirs);
    }
    if (!found && platform === 'linux' && probe.linuxPaths?.length) {
      for (const p of probe.linuxPaths) {
        if (exists(p)) { found = p; break; }
      }
    }
    if (!found && platform === 'darwin' && probe.macApps?.length) {
      for (const root of macRoots) {
        for (const app of probe.macApps) {
          const full = path.join(root, app);
          if (exists(full)) { found = full; break; }
        }
        if (found) break;
      }
    }
    if (!found && platform === 'win32' && probe.winDirs?.length) {
      for (const root of winRoots) {
        if (!root) continue;
        for (const rel of probe.winDirs) {
          const full = path.join(root, rel);
          if (exists(full)) { found = full; break; }
        }
        if (found) break;
      }
    }
    if (found) {
      detected.push({
        id: info.id,
        label: info.label,
        category: info.category,
        defaultUpAxis: info.defaultUpAxis as 'x' | 'y' | 'z',
        note: info.note,
        installed: true,
        source: found,
      });
    }
  }
  return detected;
}

module.exports = { detectInstalledCadPrograms, listCadProgramDefaults };
